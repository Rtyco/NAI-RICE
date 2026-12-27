import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CopilotClient, CreateSessionOptions } from '@microsoft/copilot-sdk';
import {
  buildCopilotEnv,
  callCopilot,
  createCopilotClient,
} from '../../electron/services/ai/CopilotProvider';
import { DEFAULT_AGENT_SETTINGS } from '../../src/core/ai/types';
import { validateAgentEndpointUrl } from '../../src/core/ai/agentSecurity';

const agent = { ...DEFAULT_AGENT_SETTINGS, provider: 'copilot' as const, model: 'auto' };
const makeRequest = () => ({
  agent,
  apiKey: 'test',
  conversation: [{ role: 'user' as const, text: 'test' }],
  tools: [
    { name: 'read_example', description: 'Read', inputSchema: { type: 'object', properties: {} } },
  ],
  systemPrompt: 'test',
  signal: new AbortController().signal,
  compact: false,
});

it('refuses to run a request under another GitHub identity', async () => {
  const createSession = vi.fn();
  const client = {
    start: async () => {},
    stop: async () => [],
    getAuthStatus: async () => ({ isAuthenticated: true, login: 'another' }),
    createSession,
  };
  const apiKey = JSON.stringify({ login: 'connected', directory: 'unused', accountId: 'app-user' });
  await expect(
    callCopilot({ ...makeRequest(), apiKey }, async () => client as unknown as CopilotClient),
  ).rejects.toThrow('연결한 GitHub 계정');
  expect(createSession).not.toHaveBeenCalled();
});
it('uses only declared tools and defers execution to the host', async () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const stop = vi.fn(async () => []);
  const del = vi.fn(async () => undefined);
  const text = vi.fn();
  let config: CreateSessionOptions | undefined;
  const client = {
    start: async () => {},
    stop,
    deleteSession: del,
    getAuthStatus: async () => ({ isAuthenticated: true }),
    createSession: async (options: CreateSessionOptions) => {
      config = options;
      return {
        sessionId: 'test-id',
        disconnect: async () => {},
        on: (name: string, fn: (event: unknown) => void) => listeners.set(name, fn),
        sendAndWait: async () => {
          listeners.get('assistant.message_delta')?.({ data: { deltaContent: 'ok' } });
          listeners.get('assistant.usage')?.({ data: { inputTokens: 10, outputTokens: 3 } });
          const tool = options.tools?.definitions?.[0];
          if (!tool?.handler) throw new Error('Tool missing');
          await tool.handler({ id: 1 }, {} as never);
          return { data: { content: 'ok' } };
        },
      };
    },
  };
  const req = makeRequest();
  const res = await callCopilot(
    { ...req, sink: { text, heartbeat: vi.fn() } },
    async () => client as unknown as CopilotClient,
  );
  expect(config?.tools?.availableTools).toEqual(['read_example']);
  expect(config?.tools?.definitions?.[0].isTerminal).toBe(true);
  expect(config).toMatchObject({
    enableConfigDiscovery: false,
    hooks: { enableRepositoryHooks: false },
    git: { enableHostGitOperations: false },
    tools: { excludedTools: ['builtin:*', 'mcp:*'], manageScheduleEnabled: false },
    skills: { enabled: false },
    state: { enableCrossSessionStore: false, memory: { enabled: false } },
  });
  expect(res.toolCalls).toMatchObject([{ name: 'read_example', args: { id: 1 } }]);
  expect(res.usage.outputTokens).toBe(3);
  expect(text).toHaveBeenCalledWith('ok');
  expect(stop).toHaveBeenCalledTimes(1);
  expect(del).toHaveBeenCalledWith('test-id');
});
it('ignores custom base URLs and rejects unconfigured or stopped requests before SDK startup', async () => {
  expect(validateAgentEndpointUrl('copilot', 'https://example.org')).toMatchObject({
    url: 'https://github.com/copilot',
  });
  const create = vi.fn();
  await expect(callCopilot({ ...makeRequest(), apiKey: undefined }, create)).rejects.toThrow(
    '토큰',
  );
  await expect(
    callCopilot({ ...makeRequest(), signal: AbortSignal.abort() }, create),
  ).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
});

vi.mock('@microsoft/copilot-sdk', () => ({
  CopilotClient: class {
    constructor(readonly options: unknown) {}
  },
  RuntimeConnection: { forSpawnedStdio: (options: unknown) => options },
}));

it('enables OS credential storage only for Windows desktop OAuth', async () => {
  const directory = 'profile';
  for (const temporary of [false, true]) {
    const client = await createCopilotClient({ directory, temporary }, 'work');
    expect(client).toMatchObject({
      options: {
        mode: !temporary && process.platform === 'win32' ? 'coding-agent' : 'empty',
        github: { useLoggedInUser: true },
        runtime: { baseDirectory: directory, workingDirectory: 'work' },
      },
    });
  }
  expect(await createCopilotClient('github_pat_example', 'work')).toMatchObject({
    options: {
      mode: 'empty',
      github: { useLoggedInUser: false, token: 'github_pat_example' },
      runtime: { baseDirectory: 'work', workingDirectory: 'work' },
    },
  });
});

it('isolates HOME/XDG dirs on Linux, strips undefined vars, and injects fallback SSL_CERT_FILE', () => {
  const linuxEnv = buildCopilotEnv('/tmp/nai-rice-github-abc', {
    platform: 'linux',
    sourceEnv: { PATH: '/usr/bin', HOME: '/home/node', SSL_CERT_FILE: undefined },
    caCertFile: '/tmp/nai-rice-github-abc/ca-certificates.pem',
  });
  expect(linuxEnv.HOME).toBe('/tmp/nai-rice-github-abc');
  expect(linuxEnv.XDG_CONFIG_HOME).toBe(path.join('/tmp/nai-rice-github-abc', 'config'));
  expect(linuxEnv.XDG_CACHE_HOME).toBe(path.join('/tmp/nai-rice-github-abc', 'cache'));
  expect(linuxEnv.SSL_CERT_FILE).toBe('/tmp/nai-rice-github-abc/ca-certificates.pem');
  expect(Object.values(linuxEnv).every((v) => typeof v === 'string')).toBe(true);

  const customCertEnv = buildCopilotEnv('/tmp/nai-rice-github-abc', {
    platform: 'linux',
    sourceEnv: { PATH: '/usr/bin', SSL_CERT_FILE: '/custom/ca.pem' },
    caCertFile: '/tmp/nai-rice-github-abc/ca-certificates.pem',
  });
  expect(customCertEnv.SSL_CERT_FILE).toBe('/custom/ca.pem');
});
