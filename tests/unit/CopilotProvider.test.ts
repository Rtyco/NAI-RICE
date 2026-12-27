import { expect, it, vi } from 'vitest';
import type { CopilotClient, CreateSessionOptions } from '@microsoft/copilot-sdk';
import { callCopilot } from '../../electron/services/ai/CopilotProvider';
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
  expect(config?.enableConfigDiscovery).toBe(false);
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
