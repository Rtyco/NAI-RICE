import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AiKeyVault } from '../../electron/services/AiKeyVault';
import { AiTools, type AiToolsLibraryPort } from '../../electron/services/AiTools';
import { McpServer } from '../../electron/services/McpServer';
import { DEFAULT_MCP_SETTINGS } from '../../src/core/ai/types';
import { createDefaultLibrary } from '../../src/core/model/defaults';
import { toQueueView } from '../../src/core/jobs/QueueView';

const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from([...text].reverse().join('')),
  decryptString: (buffer: Buffer) => [...buffer.toString()].reverse().join(''),
};

const cleanupDirs: string[] = [];
const activeServers: McpServer[] = [];

afterEach(async () => {
  while (activeServers.length) {
    await activeServers.pop()!.stop();
  }
  while (cleanupDirs.length) {
    await rm(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

async function createServerFixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mcp-server-'));
  cleanupDirs.push(dir);
  let current = createDefaultLibrary();
  const vault = new AiKeyVault(dir, cipher);
  const library: AiToolsLibraryPort = {
    root: dir,
    readCurrent: async () => current,
    save: async (next) => {
      current = structuredClone(next);
    },
    listGenerations: async () => [],
    resolveProjectReal: async (_id, rel) => path.join(dir, rel),
    prepareInputs: async () => {
      throw new Error('unused');
    },
    prepareAidInput: async () => {
      throw new Error('unused');
    },
  };
  const queueState = { paused: false, updatedAt: new Date().toISOString(), jobs: [] };
  const tools = new AiTools({
    library,
    queue: {
      getSnapshot: () => structuredClone(queueState),
      pause: async () => {
        queueState.paused = true;
        return structuredClone(queueState);
      },
    },
    requests: {
      estimate: async () => 0,
      enqueue: async () => ({ snapshot: toQueueView(queueState) }),
    },
    account: { latest: undefined },
  });
  const server = new McpServer({
    tools,
    vault,
    getSettings: () => ({ ...DEFAULT_MCP_SETTINGS, port: 0 }),
    version: '1.2.1-test',
  });
  activeServers.push(server);
  const status = await server.start(0);
  const token = (await vault.readMcpToken())!;
  return { dir, vault, server, status, token, getLibrary: () => current };
}

describe('AiKeyVault & McpServer', () => {
  it('AiKeyVault는 토큰을 평문으로 저장하지 않고 재발급한다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-vault-'));
    cleanupDirs.push(dir);
    const vault = new AiKeyVault(dir, cipher);
    expect((await vault.getStatus()).tokenStored).toBe(false);
    const first = await vault.ensureMcpToken();
    expect(first).toHaveLength(64);
    expect(await readFile(path.join(dir, 'ai-keys.vault'), 'utf8')).not.toContain(first);
    expect(await vault.ensureMcpToken()).toBe(first);
    const second = await vault.regenerateMcpToken();
    expect(second).not.toBe(first);
    expect(await vault.readMcpToken()).toBe(second);
  });

  it('인증 토큰 오류(401), Origin 헤더(403), GET(405)을 거부한다', async () => {
    const { status, token } = await createServerFixture();
    const noAuth = await fetch(status.url, { method: 'POST', body: '{}' });
    expect(noAuth.status).toBe(401);

    const badAuth = await fetch(status.url, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
      body: '{}',
    });
    expect(badAuth.status).toBe(401);

    const withOrigin = await fetch(status.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'https://evil.example',
      },
      body: '{}',
    });
    expect(withOrigin.status).toBe(403);

    const getRes = await fetch(status.url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(getRes.status).toBe(405);
  });

  it('initialize, notifications/initialized, tools/list, tools/call을 처리한다', async () => {
    const { server, status, token, getLibrary } = await createServerFixture();
    const post = (body: unknown) =>
      fetch(status.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

    const init = await post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } },
    });
    expect(init.status).toBe(200);
    const initBody = (await init.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(initBody.result.protocolVersion).toBe('2025-03-26');
    expect(initBody.result.serverInfo.name).toBe('nai-rice');

    const notify = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notify.status).toBe(202);

    const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const listBody = (await list.json()) as { result: { tools: Array<{ name: string }> } };
    expect(listBody.result.tools.map((tool) => tool.name)).toContain('upsert_emotion_set');

    const call = await post({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'create_project',
        arguments: { name: 'MCP 테스트 작업' },
      },
    });
    expect(call.status).toBe(200);
    const callBody = (await call.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(callBody.result.isError).toBeUndefined();
    expect(getLibrary().projects.some((item) => item.name === 'MCP 테스트 작업')).toBe(true);

    const preview = await server.configPreview('antigravity');
    expect(preview.content).not.toContain(token);
    expect(preview.content).toContain(status.url);
    const real = await server.buildClientConfig('claude-code');
    expect(real.content).toContain(token);
  });
});
