import { it, expect, vi } from 'vitest';
import { createWebAgent } from '../../src/renderer/webAgent';
it('fetches a scoped draft without refetching history and discards a late response', async () => {
  let finish!: (value: unknown) => void;
  const pending = {
    promise: new Promise((resolve) => {
      finish = resolve;
    }),
  };
  let active = true;
  const rpc = vi.fn(async (name: string) =>
    name === 'agent:state'
      ? active
        ? { runId: 'r', state: { sessionId: 'a', responseId: 't' } }
        : { state: { sessionId: 'b' } }
      : pending.promise,
  );
  const agent = createWebAgent(
    rpc as Parameters<typeof createWebAgent>[0],
    () => undefined,
    () => undefined,
  );
  const listener = vi.fn();
  agent.api.onAgentDraft?.(listener);
  await agent.api.agentState();
  agent.notifyDraft();
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenLastCalledWith(
    'agent:draft',
    expect.objectContaining({
      runId: 'r',
      sessionId: 'a',
      responseId: 't',
      tab: expect.any(String),
    }),
  );
  active = false;
  await agent.api.agentState();
  finish({ responseId: 't', text: 'late' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(listener).not.toHaveBeenCalled();
});
