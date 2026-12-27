import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CopilotClient } from '@microsoft/copilot-sdk';
import { AiKeyVault } from '../../electron/services/AiKeyVault';
import { CopilotLogin } from '../../electron/services/ai/CopilotLogin';
import { savedCopilotAccount } from '../../electron/services/ai/CopilotProvider';

const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s),
  decryptString: (b: Buffer) => b.toString(),
};
const dirs: string[] = [];
const owner = { sid: 'a', tab: 'first' };
const code = {
  kind: 'device-code',
  verificationUri: 'https://github.com/login/device',
  userCode: 'TEST-CODE',
  interval: 5,
  expiresIn: 900,
};
const complete = {
  kind: 'completed',
  account: { kind: 'gitHub', login: 'example', accountId: 'account-id', supportsInference: true },
};
const consent = { kind: 'plaintext-consent-required' };
afterEach(async () => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function setup(steps: unknown[], web = false, memory = true) {
  const dir = await mkdtemp(path.join(tmpdir(), 'rice-oauth-test-'));
  dirs.push(dir);
  const vault = new AiKeyVault(dir, cipher, undefined, web);
  const auth = {
    begin: vi.fn(async () => ({ flowId: 'private-flow' })),
    advance: vi.fn(async () => steps.shift()),
    cancel: vi.fn(async () => {}),
  };
  const stop = vi.fn(async () => []);
  const create = vi.fn(async (_auth: unknown, directory: string) => {
    if (web) dirs.push(directory);
    return {
      start: async () => {},
      stop,
      rpc: { account: { authenticate: auth } },
    } as unknown as CopilotClient;
  });
  const login = new CopilotLogin(vault, create, async () => memory);
  const start = () => login.handle('start', 'id', owner);
  const poll = () => login.handle('poll', 'id', owner);
  return { auth, create, stop, vault, dir, login, start, poll };
}

it('uses SDK device flow, sends only the user code and binds the result to the initiating tab', async () => {
  const { auth, dir, vault, start, login, poll, stop, create } = await setup([code, complete]);
  const result = await start();
  expect(create).toHaveBeenCalledWith(
    { directory: create.mock.calls[0][1], temporary: false },
    expect.any(String),
  );
  expect(result).toEqual({ kind: 'waiting', code: code.userCode, expiresAt: expect.any(Number) });
  expect(auth.begin).toHaveBeenCalledWith({ kind: 'gitHub', method: 'device-code' });
  await expect(login.handle('poll', 'id', { ...owner, tab: 'other' })).rejects.toThrow();
  await expect(login.handle('poll', 'id', { ...owner, sid: 'other' })).rejects.toThrow();
  expect(await vault.readProviderKey('copilot')).toBeUndefined();
  expect(await poll()).toEqual({ kind: 'complete' });
  expect(stop).toHaveBeenCalledOnce();
  const reopened = new AiKeyVault(dir, cipher);
  const status = await reopened.getProviderKeyStatus();
  expect(status.copilotAccount).toEqual({ login: 'example', temporary: false });
  expect(JSON.stringify(status)).not.toContain('account-id');
  expect(savedCopilotAccount(await reopened.readProviderKey('copilot'))?.accountId).toBe(
    'account-id',
  );
  expect(
    await new AiKeyVault(dir, cipher, undefined, true).readProviderKey('copilot'),
  ).toBeUndefined();
  await expect(reopened.setProviderKey('copilot', 'github_pat_test')).rejects.toThrow('해제');
});

it('accepts temporary Docker storage only after consent and does not persist it across restarts', async () => {
  const { auth, dir, login, start, poll, vault, create } = await setup(
    [code, consent, complete],
    true,
  );
  await start();
  expect(create).toHaveBeenCalledWith(
    { directory: create.mock.calls[0][1], temporary: true },
    expect.any(String),
  );
  await vi.waitFor(async () => expect(await poll()).toEqual({ kind: 'consent' }));
  expect(auth.advance).toHaveBeenCalledTimes(2);
  await login.handle('allow-temporary', 'id', owner);
  expect(auth.advance).toHaveBeenLastCalledWith({ flowId: 'private-flow', allowPlaintext: true });
  expect(await poll()).toEqual({ kind: 'complete' });
  expect((await vault.getProviderKeyStatus()).copilotAccount?.temporary).toBe(true);
  expect(
    await new AiKeyVault(dir, cipher, undefined, true).readProviderKey('copilot'),
  ).toBeUndefined();
});

it.each([false, true])('refuses plaintext on disk, web=%s', async (web) => {
  const { start, poll, auth, vault } = await setup([code, consent], web, false);
  await start();
  await vi.waitFor(async () =>
    expect(poll()).rejects.toThrow(web ? 'Docker' : 'Windows 자격 증명 관리자'),
  );
  expect(auth.advance).toHaveBeenCalledTimes(2);
  expect(await vault.readProviderKey('copilot')).toBeUndefined();
});

it('cancels an abandoned flow and removes its isolated directory', async () => {
  const { start, login, create, poll, auth } = await setup([code, new Promise(() => {})]);
  await start();
  await expect(start()).rejects.toThrow('진행 중');
  await login.stopIfOwnerInvalid(() => false);
  expect(auth.cancel).toHaveBeenCalledOnce();
  await expect(access(create.mock.calls[0][1])).rejects.toThrow();
  await expect(poll()).rejects.toThrow('만료');
});

it('times out and ignores late completion', async () => {
  const { start, login, poll, auth, vault } = await setup([code, new Promise(() => {})]);
  vi.useFakeTimers();
  await start();
  await vi.advanceTimersByTimeAsync(901000);
  expect(auth.cancel).toHaveBeenCalledOnce();
  await expect(poll()).rejects.toThrow('만료');
  await login.handle('cancel', 'id', owner);
  expect(await vault.readProviderKey('copilot')).toBeUndefined();
});

it('rejects an unexpected verification URL and preserves the PAT alternative', async () => {
  const { start, vault } = await setup([{ ...code, verificationUri: 'https://example.org' }]);
  await expect(start()).rejects.toThrow('로그인');
  await vault.setProviderKey('copilot', 'github_pat_test');
  expect(await vault.readProviderKey('copilot')).toBe('github_pat_test');
  expect((await vault.getProviderKeyStatus()).copilotAccount).toBeUndefined();
});
