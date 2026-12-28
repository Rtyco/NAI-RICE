import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AiKeyVault } from '../../electron/services/AiKeyVault';
import { CopilotLogin } from '../../electron/services/ai/CopilotLogin';
import { CopilotOAuth } from '../../electron/services/ai/CopilotOAuth';
import { NodeAesCipher } from '../../src/server/NodeAesCipher';

const owner = { sid: 'session', tab: 'tab' };
const device = {
  device_code: 'private-device',
  user_code: 'TEST-CODE',
  verification_uri: 'https://github.com/login/device',
  expires_in: 900,
  interval: 5,
};
const tokens = {
  access_token: 'gho_first',
  expires_in: 3600,
  refresh_token: 'ghr_first',
  refresh_token_expires_in: 7200,
};
const profile = { login: 'example' };
let dir: string;

afterEach(async () => {
  vi.restoreAllMocks();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function setup(...steps: unknown[]) {
  dir = await mkdtemp(path.join(tmpdir(), 'rice-copilot-oauth-'));
  let now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const request = vi.fn<typeof fetch>(async () => {
    const step = steps.shift();
    if (step instanceof Error) throw step;
    if (step instanceof Response) return step;
    return Response.json(step);
  });
  const reopen = (id = 'client') =>
    new AiKeyVault(
      dir,
      new NodeAesCipher({ keyFile: path.join(dir, '.vault-key') }),
      undefined,
      true,
      new CopilotOAuth(id, request),
    );
  const vault = reopen();
  const login = new CopilotLogin(vault);
  const start = () => login.handle('start-persistent', 'id', owner);
  const poll = (ms = 5000) => {
    now += ms;
    return login.handle('poll', 'id', owner);
  };
  const advance = (ms: number) => {
    now += ms;
  };
  return { request, reopen, vault, login, start, poll, advance };
}

it('keeps OAuth tokens off the wire to the UI, reopens the encrypted vault and rotates only once', async () => {
  const { request, reopen, vault, login, start, poll, advance } = await setup(
    device,
    { error: 'authorization_pending' },
    { error: 'slow_down', interval: 12 },
    tokens,
    profile,
    profile,
    { ...tokens, access_token: 'gho_next', refresh_token: 'ghr_next' },
    profile,
    profile,
  );
  await vault.setProviderKey('gemini', 'another-key');
  expect((await vault.getProviderKeyStatus()).copilotLoginPersistence).toBe(true);
  const waiting = await start();
  expect(waiting).toEqual({ kind: 'waiting', code: 'TEST-CODE', expiresAt: expect.any(Number) });
  await expect(login.handle('poll', 'id', { ...owner, tab: 'other' })).rejects.toThrow();
  await expect(login.handle('start', 'other', owner)).rejects.toThrow('진행 중');
  expect(await poll(0)).toEqual(waiting);
  expect(request).toHaveBeenCalledTimes(1);
  expect(await poll()).toEqual(waiting);
  expect(await poll()).toEqual(waiting);
  expect(await poll(11999)).toEqual(waiting);
  expect(request).toHaveBeenCalledTimes(3);
  expect(await poll(1)).toEqual({ kind: 'complete' });
  const status = await vault.getProviderKeyStatus();
  expect(status.copilotAccount).toEqual({ login: 'example', temporary: false });
  expect(status.previews.copilot).toBe('example');
  const disk = await readFile(path.join(dir, 'ai-keys.vault'), 'utf8');
  expect(disk).not.toContain('example');
  expect(disk + JSON.stringify(status)).not.toMatch(/gho_first|ghr_first|private-device/);
  const restored = reopen();
  expect(await restored.readProviderKey('copilot')).toBe(tokens.access_token);
  await expect(restored.setProviderKey('copilot', 'github_pat_test')).rejects.toThrow('해제');
  await expect(reopen('other').readProviderKey('copilot')).rejects.toThrow('Client ID');
  advance(3580000);
  expect(
    await Promise.all([restored.readProviderKey('copilot'), restored.readProviderKey('copilot')]),
  ).toEqual(['gho_next', 'gho_next']);
  const refresh = request.mock.calls.filter(([, init]) =>
    String(init?.body).includes('grant_type=refresh_token'),
  );
  expect(refresh).toHaveLength(1);
  expect(String(refresh[0][1]?.body)).toContain('refresh_token=ghr_first');
  expect(
    request.mock.calls.every(
      ([, init]) => init?.redirect === 'error' && !String(init.body).includes('client_secret'),
    ),
  ).toBe(true);
  expect(await reopen().readProviderKey('copilot')).toBe('gho_next');
  await restored.clearProviderKey('copilot');
  expect(await reopen().readProviderKey('copilot')).toBeUndefined();
  expect(await reopen().readProviderKey('gemini')).toBe('another-key');
});

it('cancels a pending approval on logout and rejects an expired device code', async () => {
  const { login, start, poll, request, vault } = await setup(device, device);
  await start();
  await login.stopIfOwnerInvalid(() => false);
  await expect(poll()).rejects.toThrow('만료');
  await start();
  await expect(poll(901000)).rejects.toThrow('만료');
  expect(request).toHaveBeenCalledTimes(2);
  expect(await vault.readProviderKey('copilot')).toBeUndefined();
});

it('preserves a rotated token if the subsequent account check is temporarily unavailable', async () => {
  const { start, poll, vault, advance, reopen } = await setup(
    device,
    tokens,
    profile,
    { ...tokens, access_token: 'gho_next', refresh_token: 'ghr_next' },
    new Error('gho_next'),
    profile,
  );
  await start();
  await poll();
  advance(3600000);
  await expect(vault.readProviderKey('copilot')).rejects.toThrow('잠시 후');
  expect(await reopen().readProviderKey('copilot')).toBe('gho_next');
});

it('does not overwrite a PAT saved while waiting for GitHub approval', async () => {
  const { start, poll, vault } = await setup(device, tokens, profile);
  await start();
  await vault.setProviderKey('copilot', 'github_pat_test');
  await expect(poll()).rejects.toThrow('해제');
  expect(await vault.readProviderKey('copilot')).toBe('github_pat_test');
});

it('handles non-expiring grants and reports revocation without returning the GitHub response body', async () => {
  const { start, poll, reopen } = await setup(
    device,
    { access_token: 'gho_example' },
    profile,
    new Response('private error', { status: 401 }),
  );
  await start();
  await poll();
  await expect(reopen().readProviderKey('copilot')).rejects.toThrow('권한이 취소');
});

it('refuses a different verification URL and does not expose raw OAuth errors', async () => {
  const { start, poll } = await setup(
    { ...device, verification_uri: 'https://example.org' },
    device,
    { error: 'access_denied', error_description: 'private info' },
  );
  await expect(start()).rejects.toThrow('인증 응답');
  await start();
  await expect(poll()).rejects.toThrow(new Error('GitHub 로그인을 취소했습니다.'));
});
