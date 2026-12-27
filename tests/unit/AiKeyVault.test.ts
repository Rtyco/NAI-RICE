import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AiKeyVault } from '../../electron/services/AiKeyVault';
import { NodeAesCipher } from '../../src/server/NodeAesCipher';
import { DEFAULT_AGENT_SETTINGS } from '../../src/core/ai/types';
import { agentKeyPreview } from '../../src/core/ai/agentSecurity';

let dir: string;
const cipher = new NodeAesCipher({ key: Buffer.alloc(32, 1) });
const first = 'https://one.example.org/v1';
const second = 'https://two.example.org/v1';
const settings = (baseUrl: string) => ({
  ...DEFAULT_AGENT_SETTINGS,
  provider: 'openai-compat' as const,
  baseUrl,
});
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rice-keys-'));
});
afterEach(async () => rm(dir, { recursive: true, force: true }));
async function legacy(provider: string, value: string) {
  await writeFile(
    path.join(dir, 'ai-keys.vault'),
    JSON.stringify({
      providerKeys: { [provider]: cipher.encryptString(value).toString('base64') },
    }),
  );
}

it.each([false, true])('keeps compatible keys scoped to the address, web=%s', async (web) => {
  let agent = settings(first);
  const open = () => new AiKeyVault(dir, cipher, () => agent, web);
  const vault = open();
  const status = await vault.setProviderKey('openai-compat', 'first-key');
  expect(agentKeyPreview(status, settings(second))).toBe('');
  expect(agentKeyPreview(status, settings(first + '/'))).toBeTruthy();
  agent = settings(second);
  expect(await vault.readProviderKey('openai-compat')).toBeUndefined();
  await vault.setProviderKey('openai-compat', 'second-key');
  expect(await open().readProviderKey('openai-compat')).toBe('second-key');
  expect(await open().readProviderKey('openai-compat', settings(first))).toBe('first-key');
  await vault.clearProviderKey('openai-compat');
  expect(await open().readProviderKey('openai-compat')).toBeUndefined();
  agent = settings(first + '/');
  expect(await open().readProviderKey('openai-compat')).toBe('first-key');
});
it('requires an explicit address for a legacy desktop key', async () => {
  await legacy('openai-compat', 'old-key');
  const vault = new AiKeyVault(dir, cipher, () => settings(first));
  expect(await vault.readProviderKey('openai-compat')).toBeUndefined();
  await expect(vault.bindCompatibleKey(second)).rejects.toThrow();
  expect((await vault.getProviderKeyStatus()).unboundKeyPreview).toBeTruthy();
  expect((await vault.bindCompatibleKey(first)).unboundKeyPreview).toBeUndefined();
  expect(await vault.readProviderKey('openai-compat')).toBe('old-key');
});
it('keeps the original web binding until it is removed', async () => {
  await legacy('openai-compat', JSON.stringify({ endpoint: first, key: 'old-key' }));
  let agent = settings(second);
  const vault = new AiKeyVault(dir, cipher, () => agent, true);
  await vault.setProviderKey('openai-compat', 'key-2');
  agent = settings(first);
  expect(await vault.readProviderKey('openai-compat')).toBe('old-key');
  await vault.clearProviderKey('openai-compat');
  expect(await vault.readProviderKey('openai-compat')).toBeUndefined();
});
