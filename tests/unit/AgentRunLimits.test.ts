import { describe, it, expect, vi } from 'vitest';
import { AiAgentService } from '../../electron/services/AiAgent';
import { AgentRunLimits } from '../../electron/services/ai/AgentRunLimits';
import {
  DEFAULT_AGENT_SETTINGS,
  DEFAULT_MCP_SETTINGS,
  type AgentSettings,
} from '../../src/core/ai/types';
import { agentSettingsSchema } from '../../src/core/validation/schemas';

function setup(
  settings: Partial<AgentSettings>,
  replies: Array<Record<string, unknown>[]>,
  usage: Record<string, number> = { prompt_tokens: 9, completion_tokens: 1, cost: 0.02 },
) {
  const calls: { role: string; tool_call_id?: string }[][] = [];
  const callTool = vi.fn(async () => ({
    data: { ok: true },
    activity: {
      id: 'test',
      timestamp: '',
      tool: 'list_projects',
      kind: 'read' as const,
      ok: true,
      summary: 'done',
      argsSummary: '',
      resultSummary: '',
      durationMs: 0,
    },
  }));
  const agent = new AiAgentService({
    getSettings: () => ({
      agent: { ...DEFAULT_AGENT_SETTINGS, ...settings },
      mcp: DEFAULT_MCP_SETTINGS,
    }),
    vault: { readProviderKey: async () => undefined },
    tools: {
      definitions: () => [
        {
          name: 'list_projects',
          description: 'test',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: true },
        },
      ],
      callTool,
      undoActivity: vi.fn(),
    },
    fetchImpl: async (_url, init) => {
      const args = replies[calls.length];
      calls.push(JSON.parse(String(init?.body)).messages);
      const message = args
        ? {
            content: '',
            tool_calls: args.map((arg, i) => ({
              id: `id-${calls.length}-${i}`,
              type: 'function',
              function: { name: 'list_projects', arguments: JSON.stringify(arg) },
            })),
          }
        : { content: 'done' };
      return Response.json({ choices: [{ message }], usage });
    },
  });
  return { agent, callTool, calls };
}

describe('agent execution limits', () => {
  it('migrates the old default once, preserving other limits and a new explicit 10', () => {
    expect(agentSettingsSchema.parse({})).toMatchObject({
      maxSteps: 100,
      unlimitedSteps: false,
      maxRunCostUsd: 0,
      maxRunTokens: 0,
    });
    expect(agentSettingsSchema.parse({ maxSteps: 10 }).maxSteps).toBe(100);
    for (const maxSteps of [1, 11, 25, 500])
      expect(agentSettingsSchema.parse({ maxSteps }).maxSteps).toBe(maxSteps);
    expect(agentSettingsSchema.parse({ ...DEFAULT_AGENT_SETTINGS, maxSteps: 10 }).maxSteps).toBe(
      10,
    );
    expect(agentSettingsSchema.parse({ maxSteps: 501, unlimitedSteps: 'false' })).toMatchObject({
      maxSteps: 100,
      unlimitedSteps: false,
    });
  });
  it('counts model turns, then continues once without replaying a batched tool call', async () => {
    const { agent, callTool, calls } = setup({ maxSteps: 1 }, [[{ limit: 1 }, { limit: 2 }]]);
    const first = await agent.sendMessage({ text: 'test' });
    expect(first.stepCount).toBe(1);
    const pause = first.messages.at(-1)!;
    expect(pause.canContinue).toBe(true);
    expect(pause.text).toContain('1단계');
    await expect(agent.continueRun('wrong')).rejects.toThrow();
    const results = await Promise.allSettled([
      agent.continueRun(pause.id),
      agent.continueRun(pause.id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(calls).toHaveLength(2);
    expect(calls[1].filter((t) => t.role === 'user')).toHaveLength(1);
    expect(calls[1].filter((t) => t.role === 'tool').map((t) => t.tool_call_id)).toEqual([
      'id-1-0',
      'id-1-1',
    ]);
    expect(callTool).toHaveBeenCalledTimes(2);
    expect(agent.getState().messages.at(-1)?.text).toBe('done');
    await expect(agent.continueRun(pause.id)).rejects.toThrow();
  });
  it('ignores the configured step count only while unlimited and stops on a final reply', async () => {
    const { agent, calls } = setup(
      { maxSteps: 1, unlimitedSteps: true },
      Array.from({ length: 26 }, (_, limit) => [{ limit }]),
    );
    const state = await agent.sendMessage({ text: 'test' });
    expect(calls).toHaveLength(27);
    expect(state).toMatchObject({ stepCount: 27, maxSteps: 0, running: false });
    expect(state.messages.at(-1)?.canContinue).toBeUndefined();
  });
  it('blocks the third repeated call even with different IDs and reordered keys, completing the provider batch', async () => {
    const { agent, callTool, calls } = setup({ unlimitedSteps: true }, [
      [{ a: 1, b: 2 }],
      [{ b: 2, a: 1 }],
      [{ a: 1, b: 2 }, { a: 3 }],
    ]);
    const state = await agent.sendMessage({ text: 'test' });
    expect(callTool).toHaveBeenCalledTimes(2);
    expect(state.messages.at(-1)?.text).toContain('반복');
    expect(state.messages.at(-2)?.steps?.map((s) => s.status)).toEqual(['rejected', 'rejected']);
    await agent.continueRun(state.messages.at(-1)!.id);
    expect(calls.at(-1)?.filter((t) => t.role === 'tool')).toHaveLength(4);
    expect(callTool).toHaveBeenCalledTimes(2);
  });
  it('detects short cycles while allowing distinct arguments', () => {
    const limits = new AgentRunLimits(DEFAULT_AGENT_SETTINGS);
    expect(
      [1, 2, 1, 2, 1, 2].map((i) => limits.repeats({ id: 'x', name: 'test', args: { i } })),
    ).toEqual([false, false, false, false, false, true]);
  });
  it.each([
    [{ maxRunTokens: 20 }, '토큰'],
    [{ maxRunCostUsd: 0.04 }, '비용'],
  ] as const)('checks %o separately per continuation', async (settings, label) => {
    const { agent, calls } = setup({ ...settings, unlimitedSteps: true }, [
      [{ i: 1 }],
      [{ i: 2 }],
      [{ i: 3 }],
    ]);
    const state = await agent.sendMessage({ text: 'test' });
    expect(calls).toHaveLength(2);
    expect(state.messages.at(-1)?.text).toContain(label);
    const next = await agent.continueRun(state.messages.at(-1)!.id);
    expect(next.messages.at(-1)?.text).toBe('done');
    expect(calls).toHaveLength(4);
    expect(next.totalUsage).toMatchObject({ inputTokens: 36, outputTokens: 4 });
  });
  it('pauses when the provider omits usage needed for a token cap', async () => {
    const { agent, calls } = setup({ maxRunTokens: 100 }, [[{}]], {});
    const state = await agent.sendMessage({ text: 'test' });
    expect(calls).toHaveLength(1);
    expect(state.messages.at(-1)?.text).toContain('사용량을 확인');
  });
});
