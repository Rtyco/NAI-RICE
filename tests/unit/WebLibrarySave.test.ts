import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultLibrary } from '../../src/core/model/defaults';
import type * as StoreModule from '../../src/renderer/store';
import { createWebApi } from '../../src/renderer/webApi';

let events: EventTarget;
const request = vi.fn<typeof fetch>();
const initial = createDefaultLibrary();
const remote = { ...initial, lastProjectId: 'remote' };
const snapshot = { library: remote, revision: 2, instanceId: 'one' };
const reply = (result: unknown) => Response.json({ result });
const conflict = () => Response.json({ conflict: snapshot }, { status: 409 });
let store: typeof StoreModule;
let stop: () => void;
function edit(id: string) {
  store.updateLibrary((library) => ({ ...library, lastProjectId: id }));
}
function publish(data: unknown) {
  events.dispatchEvent(new MessageEvent('library:changed', { data: JSON.stringify(data) }));
}
function current() {
  return store.useStore.getState();
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', request.mockReset());
  events = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal(
    'EventSource',
    vi.fn(function () {
      return events;
    }),
  );
  vi.stubGlobal('window', Object.assign(new EventTarget(), { referenceDesk: createWebApi() }));
  store = await import('../../src/renderer/store');
  store.resetWorkspaceSession();
  store.useStore.setState({ toasts: [], saveState: 'saved' });
  request.mockResolvedValueOnce(
    reply({ library: initial, instanceId: 'one', revision: 1, notices: [], root: '' }),
  );
  const { library } = await window.referenceDesk.loadLibrary();
  store.useStore.setState({ ready: true, library });
  stop = store.subscribeToMain();
});
afterEach(() => {
  stop();
  store.resetWorkspaceSession();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('web library saves', () => {
  it('recovers a 409 once, keeps a draft and allows an intentional new save', async () => {
    edit('local');
    request.mockResolvedValueOnce(conflict());
    expect(await store.flushSaves()).toBe(false);
    expect(current().saveState).toBe('saved');
    expect(current().library?.lastProjectId).toBe('remote');
    expect(current().toasts).toHaveLength(1);
    expect(current().toasts[0].action).toBeDefined();
    publish(snapshot);
    expect(current().toasts).toHaveLength(1);
    edit('next');
    request.mockResolvedValueOnce(reply({ revision: 3, instanceId: 'one' }));
    expect(await store.flushSaves()).toBe(true);
    expect(JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body)).baseRevision).toBe(2);
  });

  it('keeps a new draft when an SSE update wins the race with a stale 409', async () => {
    const download = vi.fn();
    window.referenceDesk.downloadDraft = download;
    current().library!.settings.notifyUndo = false;
    edit('first');
    let finish!: (value: Response) => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const saving = store.flushSaves();
    edit('second');
    publish(snapshot);
    edit('third');
    finish(conflict());
    expect(await saving).toBe(false);
    await vi.advanceTimersByTimeAsync(399);
    expect(current().toasts).toHaveLength(1);
    current().toasts[0].action?.onClick();
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ lastProjectId: 'second' }));
    expect(current().library?.lastProjectId).toBe('third');
    request.mockResolvedValueOnce(reply({ instanceId: 'one', revision: 3 }));
    expect(await store.flushSaves()).toBe(true);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('waits for an existing autosave, serializes newer edits and ignores old events', async () => {
    let finish!: (value: Response) => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    edit('one');
    await vi.advanceTimersByTimeAsync(400);
    edit('two');
    const saving = store.flushSaves();
    expect(request).toHaveBeenCalledTimes(2);
    const { clientId } = JSON.parse(String(request.mock.calls[1][1]?.body));
    publish({ ...snapshot, clientId });
    request.mockResolvedValueOnce(reply({ instanceId: 'one', revision: 3 }));
    finish(reply({ instanceId: 'one', revision: 2 }));
    expect(await saving).toBe(true);
    expect(JSON.parse(String(request.mock.calls[2][1]?.body))).toMatchObject({
      baseRevision: 2,
      library: { lastProjectId: 'two' },
    });
    publish(snapshot);
    expect(current().library?.lastProjectId).toBe('two');
    expect(current().toasts).toEqual([]);
  });

  it('keeps unrelated save errors, retries on explicit save and rejects malformed conflicts', async () => {
    const reference = vi
      .fn()
      .mockRejectedValueOnce(new Error('failed'))
      .mockResolvedValue(undefined);
    store.scheduleSave('reference:test', reference);
    edit('first');
    request.mockResolvedValueOnce(conflict());
    expect(await store.flushSaves()).toBe(false);
    expect(current().saveState).toBe('error');
    expect(await store.flushSaves(true)).toBe(true);
    expect(current().saveState).toBe('saved');
    edit('second');
    request.mockResolvedValueOnce(
      Response.json({ conflict: { revision: 3, instanceId: 'one', library: {} } }, { status: 409 }),
    );
    expect(await store.flushSaves()).toBe(false);
    expect(current().library?.lastProjectId).toBe('second');
    expect(current().saveState).toBe('error');
  });

  it('refreshes on reconnect even if the server revision reset', async () => {
    publish(snapshot);
    request.mockResolvedValueOnce(
      reply({ instanceId: 'two', revision: 1, library: { ...remote, lastProjectId: 'new' } }),
    );
    events.dispatchEvent(new Event('open'));
    await vi.advanceTimersByTimeAsync(0);
    publish({ ...snapshot, revision: 5 });
    expect(current().library?.lastProjectId).toBe('new');
    edit('next');
    request.mockResolvedValueOnce(reply({ instanceId: 'two', revision: 2 }));
    expect(await store.flushSaves()).toBe(true);
    expect(JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body))).toMatchObject({
      instanceId: 'two',
      baseRevision: 1,
    });
  });

  it('stops a generation on conflict and clears recovery data on sign-out', async () => {
    const { generateProjects } = await import('../../src/renderer/actions');
    const enqueue = vi.spyOn(window.referenceDesk, 'enqueueGeneration');
    edit('local');
    request.mockResolvedValueOnce(conflict());
    await generateProjects(['project']);
    expect(enqueue).not.toHaveBeenCalled();
    expect(current().toasts.map((t) => t.kind)).toEqual(['info']);
    store.resetWorkspaceSession();
    expect(current().toasts).toEqual([]);
  });
});
