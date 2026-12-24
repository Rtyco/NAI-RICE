import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  inspectCodexToml,
  inspectJsonMcpConfig,
  mergeCodexToml,
  mergeJsonMcpConfig,
  removeCodexToml,
  removeJsonMcpConfig,
} from '../../src/core/ai/mcpClientMerge';
import {
  buildCodexTomlBlock,
  buildMcpJsonEntry,
  mcpEndpointUrl,
} from '../../src/core/ai/mcpConfig';
import {
  MCP_CLIENTS,
  type McpClientInstallStatus,
  type McpClientKind,
} from '../../src/core/ai/types';
import { atomicWrite, exists } from './fsUtils';

export type ClientPathsEnv = {
  homeDir: string;
  appData: string;
  platform: NodeJS.Platform;
};

function defaultEnv(): ClientPathsEnv {
  const homeDir = os.homedir();
  const appData =
    process.env.APPDATA ??
    (process.platform === 'darwin'
      ? path.join(homeDir, 'Library', 'Application Support')
      : path.join(homeDir, '.config'));
  return { homeDir, appData, platform: process.platform };
}

export function resolveClientConfigPath(client: McpClientKind, env: ClientPathsEnv): string {
  switch (client) {
    case 'antigravity':
      return path.join(env.homeDir, '.gemini', 'config', 'mcp_config.json');
    case 'gemini-cli':
      return path.join(env.homeDir, '.gemini', 'settings.json');
    case 'claude-code':
      return path.join(env.homeDir, '.claude.json');
    case 'cursor':
      return path.join(env.homeDir, '.cursor', 'mcp.json');
    case 'codex':
      return path.join(env.homeDir, '.codex', 'config.toml');
    case 'claude-desktop':
      return path.join(env.appData, 'Claude', 'claude_desktop_config.json');
  }
}

async function detectClient(
  client: McpClientKind,
  configPath: string,
  env: ClientPathsEnv,
): Promise<boolean> {
  if (await exists(configPath)) return true;
  if (client === 'claude-code') return exists(path.join(env.homeDir, '.claude'));
  return exists(path.dirname(configPath));
}

async function readIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export class McpClientInstaller {
  private readonly env: ClientPathsEnv;

  constructor(env?: Partial<ClientPathsEnv>) {
    this.env = { ...defaultEnv(), ...env };
  }

  pathFor(client: McpClientKind): string {
    return resolveClientConfigPath(client, this.env);
  }

  async inspect(
    client: McpClientKind,
    port: number,
    token: string | undefined,
  ): Promise<McpClientInstallStatus> {
    const meta = MCP_CLIENTS.find((item) => item.id === client) ?? MCP_CLIENTS[0];
    const configPath = this.pathFor(client);
    const [detected, raw] = await Promise.all([
      detectClient(client, configPath, this.env),
      readIfExists(configPath),
    ]);

    if (client === 'codex') {
      const check = inspectCodexToml(
        raw,
        mcpEndpointUrl(port),
        token ? `Bearer ${token}` : undefined,
      );
      return {
        client,
        label: meta.label,
        shortLabel: meta.shortLabel,
        configPath,
        detected,
        state: check.state,
        restartHint: meta.restartHint,
      };
    }

    const expected = token ? buildMcpJsonEntry(client, port, token) : undefined;
    const check = inspectJsonMcpConfig(raw, expected);
    return {
      client,
      label: meta.label,
      shortLabel: meta.shortLabel,
      configPath,
      detected,
      state: check.state,
      restartHint: meta.restartHint,
      ...(check.error ? { error: check.error } : {}),
    };
  }

  async inspectAll(port: number, token: string | undefined): Promise<McpClientInstallStatus[]> {
    return Promise.all(MCP_CLIENTS.map((client) => this.inspect(client.id, port, token)));
  }

  async connect(
    client: McpClientKind,
    port: number,
    token: string,
  ): Promise<{ status: McpClientInstallStatus; backedUp: boolean }> {
    const configPath = this.pathFor(client);
    const raw = await readIfExists(configPath);
    const nextContent =
      client === 'codex'
        ? mergeCodexToml(raw, buildCodexTomlBlock(port, token))
        : mergeJsonMcpConfig(raw, buildMcpJsonEntry(client, port, token));

    await fs.mkdir(path.dirname(configPath), { recursive: true });
    let backedUp = false;
    if (raw !== undefined) {
      await atomicWrite(`${configPath}.nai-rice.bak`, raw);
      backedUp = true;
    }
    await atomicWrite(configPath, nextContent);
    const status = await this.inspect(client, port, token);
    return { status, backedUp };
  }

  async disconnect(
    client: McpClientKind,
    port: number,
    token: string | undefined,
  ): Promise<{ status: McpClientInstallStatus; changed: boolean }> {
    const configPath = this.pathFor(client);
    const raw = await readIfExists(configPath);
    if (raw === undefined) {
      return { status: await this.inspect(client, port, token), changed: false };
    }
    const result = client === 'codex' ? removeCodexToml(raw) : removeJsonMcpConfig(raw);
    if (result.changed) {
      await atomicWrite(`${configPath}.nai-rice.bak`, raw);
      await atomicWrite(configPath, result.content);
    }
    return { status: await this.inspect(client, port, token), changed: result.changed };
  }
}
