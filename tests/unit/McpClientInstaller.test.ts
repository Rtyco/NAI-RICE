import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { McpClientInstaller } from '../../electron/services/McpClientInstaller';

const tempDirs: string[] = [];

async function makeTempEnv() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nai-mcp-installer-'));
  tempDirs.push(root);
  const homeDir = path.join(root, 'home');
  const appData = path.join(root, 'appdata');
  await fs.mkdir(homeDir, { recursive: true });
  await fs.mkdir(appData, { recursive: true });
  return { root, homeDir, appData };
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('McpClientInstaller', () => {
  it('merges JSON clients safely without touching sibling servers or top-level keys, and creates backup', async () => {
    const env = await makeTempEnv();
    const installer = new McpClientInstaller({ ...env, platform: 'win32' });

    // Pre-populate Antigravity config with another MCP server.
    const agyPath = installer.pathFor('antigravity');
    await fs.mkdir(path.dirname(agyPath), { recursive: true });
    const originalAgy = JSON.stringify(
      {
        theme: 'dark',
        mcpServers: {
          other: { url: 'https://example.com/mcp' },
        },
      },
      null,
      2,
    );
    await fs.writeFile(agyPath, originalAgy, 'utf8');

    const before = await installer.inspect('antigravity', 28471, 'tok-1');
    expect(before.detected).toBe(true);
    expect(before.state).toBe('not-connected');

    const connected = await installer.connect('antigravity', 28471, 'tok-1');
    expect(connected.backedUp).toBe(true);
    expect(connected.status.state).toBe('connected');
    expect(await fs.readFile(`${agyPath}.nai-rice.bak`, 'utf8')).toBe(originalAgy);

    const written = JSON.parse(await fs.readFile(agyPath, 'utf8')) as {
      theme: string;
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(written.theme).toBe('dark');
    expect(written.mcpServers.other).toEqual({ url: 'https://example.com/mcp' });
    expect(written.mcpServers['nai-rice']).toEqual({
      url: 'http://127.0.0.1:28471/mcp',
      headers: { Authorization: 'Bearer tok-1' },
    });

    // Token rotation shows outdated state until reconnected.
    expect((await installer.inspect('antigravity', 28471, 'tok-2')).state).toBe('outdated');

    // Disconnect removes only nai-rice.
    const removed = await installer.disconnect('antigravity', 28471, 'tok-2');
    expect(removed.changed).toBe(true);
    expect(removed.status.state).toBe('not-connected');
    const afterDisconnect = JSON.parse(await fs.readFile(agyPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(afterDisconnect.mcpServers.other).toEqual({ url: 'https://example.com/mcp' });
    expect(afterDisconnect.mcpServers['nai-rice']).toBeUndefined();
  });

  it('uses distinct schemas for gemini-cli (httpUrl), claude-code (type:http), and claude-desktop (mcp-remote)', async () => {
    const env = await makeTempEnv();
    const installer = new McpClientInstaller({ ...env, platform: 'win32' });

    await installer.connect('gemini-cli', 28471, 'tok-g');
    const gemini = JSON.parse(await fs.readFile(installer.pathFor('gemini-cli'), 'utf8'));
    expect(gemini.mcpServers['nai-rice']).toEqual({
      httpUrl: 'http://127.0.0.1:28471/mcp',
      headers: { Authorization: 'Bearer tok-g' },
    });

    await installer.connect('claude-code', 28471, 'tok-c');
    const claudeCode = JSON.parse(await fs.readFile(installer.pathFor('claude-code'), 'utf8'));
    expect(claudeCode.mcpServers['nai-rice']).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:28471/mcp',
      headers: { Authorization: 'Bearer tok-c' },
    });

    await installer.connect('claude-desktop', 28471, 'tok-d');
    const desktop = JSON.parse(await fs.readFile(installer.pathFor('claude-desktop'), 'utf8'));
    expect(desktop.mcpServers['nai-rice']).toEqual({
      command: 'npx',
      args: [
        '-y',
        'mcp-remote',
        'http://127.0.0.1:28471/mcp',
        '--header',
        'Authorization:Bearer tok-d',
      ],
    });
  });

  it('handles UTF-8 BOM prefixed JSON files created on Windows', async () => {
    const env = await makeTempEnv();
    const installer = new McpClientInstaller({ ...env, platform: 'win32' });
    const cursorPath = installer.pathFor('cursor');
    await fs.mkdir(path.dirname(cursorPath), { recursive: true });
    await fs.writeFile(
      cursorPath,
      '\uFEFF{"mcpServers":{"keep":{"url":"https://a.test"}}}',
      'utf8',
    );

    const res = await installer.connect('cursor', 28471, 'tok-bom');
    expect(res.status.state).toBe('connected');
    const written = JSON.parse(await fs.readFile(cursorPath, 'utf8'));
    expect(written.mcpServers.keep).toEqual({ url: 'https://a.test' });
    expect(written.mcpServers['nai-rice'].url).toBe('http://127.0.0.1:28471/mcp');
  });

  it('refuses to overwrite corrupt JSON files', async () => {
    const env = await makeTempEnv();
    const installer = new McpClientInstaller({ ...env, platform: 'win32' });
    const cursorPath = installer.pathFor('cursor');
    await fs.mkdir(path.dirname(cursorPath), { recursive: true });
    await fs.writeFile(cursorPath, '{ // invalid jsonc comment\n  "mcpServers": {} }', 'utf8');

    const status = await installer.inspect('cursor', 28471, 'tok-1');
    expect(status.state).toBe('invalid-file');
    await expect(installer.connect('cursor', 28471, 'tok-1')).rejects.toThrow(
      '덮어쓰지 않았습니다',
    );
  });

  it('merges, updates, and removes Codex TOML section without touching other sections', async () => {
    const env = await makeTempEnv();
    const installer = new McpClientInstaller({ ...env, platform: 'win32' });
    const codexPath = installer.pathFor('codex');
    await fs.mkdir(path.dirname(codexPath), { recursive: true });
    await fs.writeFile(
      codexPath,
      'model = "o3"\n\n[mcp_servers.other]\nurl = "https://other.example/mcp"\n',
      'utf8',
    );

    const added = await installer.connect('codex', 28471, 'tok-1');
    expect(added.status.state).toBe('connected');
    let text = await fs.readFile(codexPath, 'utf8');
    expect(text).toContain('model = "o3"');
    expect(text).toContain('[mcp_servers.other]');
    expect(text).toContain('[mcp_servers.nai-rice]');

    // Update token replaces section cleanly without duplicates.
    const updated = await installer.connect('codex', 29000, 'tok-2');
    expect(updated.status.state).toBe('connected');
    text = await fs.readFile(codexPath, 'utf8');
    expect(text.match(/\[mcp_servers\.nai-rice\]/g)?.length).toBe(1);
    expect(text).toContain('http://127.0.0.1:29000/mcp');
    expect(text).toContain('Bearer tok-2');

    // Disconnect removes only nai-rice section.
    const removed = await installer.disconnect('codex', 29000, 'tok-2');
    expect(removed.changed).toBe(true);
    expect(removed.status.state).toBe('not-connected');
    text = await fs.readFile(codexPath, 'utf8');
    expect(text).not.toContain('[mcp_servers.nai-rice]');
    expect(text).toContain('[mcp_servers.other]');
  });
});
