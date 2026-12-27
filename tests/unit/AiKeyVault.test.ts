import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AiKeyVault } from '../../electron/services/AiKeyVault';
import { NodeAesCipher } from '../../src/server/NodeAesCipher';
import { DEFAULT_AGENT_SETTINGS } from '../../src/core/ai/types';
import { agentKeyPreview, agentKeyScope } from '../../src/core/ai/agentSecurity';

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

const json = JSON.stringify({
  type: 'service_account',
  project_id: 'test',
  client_email: 'test@example.org',
  private_key: '-----BEGIN PRIVATE KEY-----',
});
it.each([false, true])(
  'keeps both Vertex credentials through restarts and selective deletion, web=%s',
  async (web) => {
    const agent = { ...DEFAULT_AGENT_SETTINGS, provider: 'vertex' as const };
    const open = () => new AiKeyVault(dir, cipher, () => agent, web);
    const saved = await open().setProviderKey('vertex', json);
    agent.vertexAuthMode = 'api-key';
    expect(agentKeyPreview(saved, agent)).toBe('');
    expect(await open().readProviderKey('vertex')).toBeUndefined();
    await open().setProviderKey('vertex', 'express-key');
    expect(await open().readProviderKey('vertex')).toBe('express-key');
    agent.vertexAuthMode = 'service-account';
    expect(await open().readProviderKey('vertex')).toBe(json);
    const cleared = await open().clearProviderKey('vertex');
    expect(cleared.vertexAccount).toBeUndefined();
    expect(agentKeyPreview(cleared, agent)).toBe('');
    agent.vertexAuthMode = 'api-key';
    expect(agentKeyPreview(cleared, agent)).toBeTruthy();
    expect(await open().readProviderKey('vertex')).toBe('express-key');
  },
);
it.each([true, false])(
  'retains legacy Vertex secret while adding the other method, JSON=%s',
  async (service) => {
    const agent = { ...DEFAULT_AGENT_SETTINGS, provider: 'vertex' as const };
    const original = service ? json : 'express';
    await legacy('vertex', original);
    const vault = new AiKeyVault(dir, cipher, () => agent);
    agent.vertexAuthMode = service ? 'api-key' : 'service-account';
    expect(await vault.readProviderKey('vertex')).toBeUndefined();
    await vault.setProviderKey('vertex', service ? 'express' : json);
    agent.vertexAuthMode = service ? 'service-account' : 'api-key';
    expect(await vault.readProviderKey('vertex')).toBe(original);
    await vault.clearProviderKey('vertex');
    expect(await vault.readProviderKey('vertex')).toBeUndefined();
  },
);

it('serializes read-modify-write across services and keeps the caller’s address', async () => {
  let agent = settings(first);
  const a = new AiKeyVault(dir, cipher, () => agent);
  const b = new AiKeyVault(dir, cipher, () => agent);
  const original = a.setProviderKey('openai-compat', 'first');
  agent = settings(second);
  const [, token, again] = await Promise.all([
    original,
    b.ensureMcpToken(),
    a.ensureMcpToken(),
    a.setProviderKey('openai-compat', 'second'),
    b.setProviderKey('gemini', 'g'),
    a.setProviderKey('anthropic', 'a'),
  ]);
  expect(token).toBe(again);
  expect(await b.readMcpToken()).toBe(token);
  expect(await a.readProviderKey('openai-compat', settings(first))).toBe('first');
  expect(await b.readProviderKey('openai-compat')).toBe('second');
  expect(await a.readProviderKey('gemini')).toBe('g');
  expect(await b.readProviderKey('anthropic')).toBe('a');
  const rejected = a.setProviderKey('copilot', 'invalid');
  const cleared = b.clearProviderKey('gemini');
  await expect(rejected).rejects.toThrow();
  await cleared;
  expect(await a.readProviderKey('gemini')).toBeUndefined();
  expect(await b.readProviderKey('anthropic')).toBe('a');
});
it('distinguishes unreadable keys and preserves the MCP token until explicit replacement', async () => {
  const agent = settings(first);
  const original = new AiKeyVault(dir, cipher, () => agent);
  const token = await original.ensureMcpToken();
  await original.setProviderKey('openai-compat', 'original-key');
  await original.setProviderKey('vertex', json);
  await original.setProviderKey('gemini', 'original-gemini');
  const other = new AiKeyVault(dir, new NodeAesCipher({ key: Buffer.alloc(32, 2) }), () => agent);
  expect((await other.getStatus()).tokenUnreadable).toBe(true);
  await expect(other.ensureMcpToken()).rejects.toThrow('읽을 수 없습니다');
  expect(await original.readMcpToken()).toBe(token);
  const status = await other.setProviderKey('anthropic', 'other-key');
  expect(status.stored.anthropic).toBe(true);
  expect(status.stored.gemini).toBe(false);
  expect(status.unreadable?.sort()).toEqual(['gemini', 'openai-compat', 'vertex']);
  await expect(other.readProviderKey('gemini')).rejects.toThrow('읽을 수 없습니다');
  await other.setProviderKey('gemini', 'replacement');
  expect((await other.getProviderKeyStatus()).unreadable).not.toContain('gemini');
  expect(await other.regenerateMcpToken()).not.toBe(token);
  expect((await other.getStatus()).tokenStored).toBe(true);
});
it('separates drafts and saved keys by address, path, port and Vertex method', async () => {
  const agent = settings(first);
  const vault = new AiKeyVault(dir, cipher, () => agent);
  const status = await vault.setProviderKey('openai-compat', 'example-value-for-test');
  expect(agentKeyScope(settings('https://ONE.example.org:443/v1/'))).toBe(agentKeyScope(agent));
  for (const target of [
    first + '/other',
    'https://one.example.org:9443/v1',
    'http://127.0.0.1:11434/v1',
  ]) {
    expect(agentKeyScope(settings(target))).not.toBe(agentKeyScope(agent));
    expect(agentKeyPreview(status, settings(target))).toBe('');
    expect(await vault.readProviderKey('openai-compat', settings(target))).toBeUndefined();
  }
  const vertex = { ...agent, provider: 'vertex' as const };
  expect(agentKeyScope({ ...vertex, vertexAuthMode: 'api-key' })).not.toBe(
    agentKeyScope({ ...vertex, vertexAuthMode: 'service-account' }),
  );
});
it('preserves the desktop key until explicitly assigned and never overwrites a new one', async () => {
  await legacy('openai-compat', 'original-credential');
  let agent = settings(first);
  const vault = new AiKeyVault(dir, cipher, () => agent);
  await vault.setProviderKey('openai-compat', 'new-credential');
  await expect(vault.bindCompatibleKey(first)).rejects.toThrow();
  expect(await vault.readProviderKey('openai-compat')).toBe('new-credential');
  agent = settings(second);
  await vault.bindCompatibleKey(second);
  expect(await vault.readProviderKey('openai-compat')).toBe('original-credential');
  await expect(vault.bindCompatibleKey(second)).rejects.toThrow();
});
it('keeps keys out of previews and vault plaintext and blocks JSON in Express mode', async () => {
  const agent = {
    ...settings(first),
    provider: 'vertex' as const,
    vertexAuthMode: 'api-key' as const,
  };
  const vault = new AiKeyVault(dir, cipher, () => agent);
  const key = 'synthetic-test-credential';
  await vault.setProviderKey('vertex', key);
  await expect(vault.setProviderKey('vertex', json)).rejects.toThrow('서비스 계정');
  expect(await vault.readProviderKey('vertex')).toBe(key);
  const status = await vault.setProviderKey('openai-compat', key);
  expect(JSON.stringify(status)).not.toContain(key);
  expect(await readFile(path.join(dir, 'ai-keys.vault'), 'utf8')).not.toContain(key);
});
it('reports an unavailable storage backend separately from a missing API key', async () => {
  const agent = settings(first);
  const vault = new AiKeyVault(dir, cipher, () => agent);
  await vault.setProviderKey('gemini', 'original');
  const unavailable = new AiKeyVault(
    dir,
    {
      encryptString: cipher.encryptString.bind(cipher),
      decryptString: cipher.decryptString.bind(cipher),
      isEncryptionAvailable: () => false,
    },
    () => agent,
  );
  expect((await unavailable.getProviderKeyStatus()).secureStorageAvailable).toBe(false);
  await expect(unavailable.readProviderKey('gemini')).rejects.toThrow('보안 저장소');
  await expect(unavailable.setProviderKey('gemini', 'replacement')).rejects.toThrow('보안 저장소');
  expect(await vault.readProviderKey('gemini')).toBe('original');
});
