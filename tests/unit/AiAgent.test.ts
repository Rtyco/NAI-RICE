import { generateKeyPairSync } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiAgentService } from '../../electron/services/AiAgent';
import { AiKeyVault } from '../../electron/services/AiKeyVault';
import { AiTools } from '../../electron/services/AiTools';
import {
  formatContextReport,
  formatSlashHelp,
  matchSlashCommands,
  parseAgentSlashCommand,
} from '../../src/core/ai/agentCommands';
import { buildAgentSystemPrompt, DEFAULT_AGENT_SYSTEM_PROMPT } from '../../src/core/ai/agentPrompt';
import {
  buildVertexGenerateUrl,
  parseVertexServiceAccountJson,
  requiresApiKey,
  validateAgentEndpointUrl,
} from '../../src/core/ai/agentSecurity';
import {
  DEFAULT_AGENT_SETTINGS,
  DEFAULT_MCP_SETTINGS,
  type AgentSettings,
} from '../../src/core/ai/types';
import { createDefaultLibrary, createProject } from '../../src/core/model/defaults';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

function createFakeTools() {
  let library = createDefaultLibrary();
  const project = createProject('리나 작업', {
    presetId: library.presets[0].id,
    emotionSetId: library.emotionSets[0].id,
    referenceId: library.references[0]?.id ?? '',
  });
  library.projects.push(project);

  const tools = new AiTools({
    library: {
      root: os.tmpdir(),
      readCurrent: async () => structuredClone(library),
      save: async (next) => {
        library = structuredClone(next);
      },
      listGenerations: async () => [],
      resolveProjectReal: async () => {
        throw new Error('not needed');
      },
      prepareInputs: async () => {
        throw new Error('not needed');
      },
      prepareAidInput: async () => {
        throw new Error('not needed');
      },
    },
    queue: {
      getSnapshot: () => ({ paused: false, jobs: [], updatedAt: new Date().toISOString() }),
      pause: async () => ({ paused: true, jobs: [], updatedAt: new Date().toISOString() }),
    },
    requests: {
      estimate: async () => 0,
      enqueue: async () => ({
        snapshot: { paused: true, jobs: [], updatedAt: new Date().toISOString() },
        added: 0,
      }),
    },
    account: { latest: undefined },
  });

  return { tools, getLibrary: () => library };
}

describe('agentSecurity', () => {
  it('allows loopback http and blocks remote plaintext http or credentials in URL', () => {
    const ollama = validateAgentEndpointUrl('openai-compat', 'http://127.0.0.1:11434/v1');
    expect(ollama.ok).toBe(true);
    if (ollama.ok) {
      expect(ollama.isLocal).toBe(true);
      expect(ollama.trust).toBe('local');
    }
    expect(requiresApiKey('openai-compat', 'http://127.0.0.1:11434/v1')).toBe(false);

    const insecure = validateAgentEndpointUrl('openai-compat', 'http://api.example.com/v1');
    expect(insecure.ok).toBe(false);

    const withCreds = validateAgentEndpointUrl(
      'openai-compat',
      'https://user:pass@api.openai.com/v1',
    );
    expect(withCreds.ok).toBe(false);

    const openai = validateAgentEndpointUrl('openai-compat', 'https://api.openai.com/v1');
    expect(openai.ok && openai.trust).toBe('cloud-paid');

    const gemini = validateAgentEndpointUrl('gemini', '');
    expect(gemini.ok && gemini.trust).toBe('cloud-caution');
    expect(requiresApiKey('gemini', '')).toBe(true);

    const vertex = validateAgentEndpointUrl('vertex', '');
    expect(vertex.ok && vertex.trust).toBe('cloud-paid');
  });

  it('validates Vertex service account JSON, blocks non-Google token_uri, and builds global/regional URLs', () => {
    const valid = parseVertexServiceAccountJson(
      JSON.stringify({
        type: 'service_account',
        project_id: 'my-gcp-proj',
        client_email: 'bot@my-gcp-proj.iam.gserviceaccount.com',
        private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n',
      }),
    );
    expect(valid.projectId).toBe('my-gcp-proj');
    expect(valid.tokenUri).toBe('https://oauth2.googleapis.com/token');

    expect(() =>
      parseVertexServiceAccountJson(
        JSON.stringify({
          type: 'service_account',
          project_id: 'p',
          client_email: 'a@b.com',
          private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
          token_uri: 'https://evil.example.com/token',
        }),
      ),
    ).toThrow('googleapis.com');

    expect(buildVertexGenerateUrl('my-proj', 'global', 'gemini-4-neon', 'service-account')).toBe(
      'https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global/publishers/google/models/gemini-4-neon:generateContent',
    );
    expect(
      buildVertexGenerateUrl('my-proj', 'asia-northeast3', 'gemini-3.8-flash', 'service-account'),
    ).toBe(
      'https://asia-northeast3-aiplatform.googleapis.com/v1/projects/my-proj/locations/asia-northeast3/publishers/google/models/gemini-3.8-flash:generateContent',
    );
    expect(buildVertexGenerateUrl('', 'global', 'gemini-4-neon', 'api-key')).toBe(
      'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-4-neon:generateContent',
    );
  });
});

describe('AiKeyVault provider keys', () => {
  it('stores, masks, reads, and clears encrypted provider API keys', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nai-agent-vault-'));
    tempDirs.push(dir);
    const cipher = {
      isEncryptionAvailable: () => true,
      encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
      decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
    };
    const vault = new AiKeyVault(dir, cipher);

    const saved = await vault.setProviderKey('gemini', 'AIzaSyTestSecretKey1234');
    expect(saved.stored.gemini).toBe(true);
    expect(saved.stored.anthropic).toBe(false);
    expect(saved.previews.gemini).toContain('AIza');
    expect(await vault.readProviderKey('gemini')).toBe('AIzaSyTestSecretKey1234');

    const rawFile = await fs.readFile(path.join(dir, 'ai-keys.vault'), 'utf8');
    expect(rawFile).not.toContain('AIzaSyTestSecretKey1234');

    const cleared = await vault.clearProviderKey('gemini');
    expect(cleared.stored.gemini).toBe(false);
    expect(await vault.readProviderKey('gemini')).toBeUndefined();
  });
});

describe('AiAgentService Cline loop & permission isolation', () => {
  it('auto-runs read tools, pauses for write approval, enforces redirect:error, and resumes after approval', async () => {
    const { tools, getLibrary } = createFakeTools();
    let callNum = 0;
    const seenRedirects: Array<RequestRedirect | undefined> = [];

    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      seenRedirects.push(init?.redirect);
      callNum += 1;
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '먼저 작업 목록을 확인하겠습니다.',
                  tool_calls: [
                    {
                      id: 'call-read',
                      type: 'function',
                      function: { name: 'list_projects', arguments: '{"limit":10}' },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
          { status: 200 },
        );
      }
      if (callNum === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '캐릭터를 추가하겠습니다.',
                  tool_calls: [
                    {
                      id: 'call-write',
                      type: 'function',
                      function: {
                        name: 'upsert_character',
                        arguments: JSON.stringify({
                          name: '리나',
                          promptSets: [
                            { name: '기본', positive: '1girl, silver hair', negative: '' },
                          ],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 150, completion_tokens: 30 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '리나 캐릭터를 추가했습니다.' } }],
          usage: { prompt_tokens: 180, completion_tokens: 15 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    let agentSettings: AgentSettings = {
      ...DEFAULT_AGENT_SETTINGS,
      provider: 'openai-compat',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:14b',
      autoApproveRead: true,
      allowWrite: true,
    };

    const approvals: string[] = [];
    const agent = new AiAgentService({
      tools,
      vault: { readProviderKey: async () => undefined },
      getSettings: () => ({ agent: agentSettings, mcp: DEFAULT_MCP_SETTINGS }),
      fetchImpl: mockFetch,
      onStateChanged: (state) => {
        if (state.pendingApproval && !approvals.includes(state.pendingApproval.stepId)) {
          approvals.push(state.pendingApproval.stepId);
          queueMicrotask(() => agent.resolveApproval(state.pendingApproval!.stepId, true));
        }
      },
    });

    const finalState = await agent.sendMessage({ text: '리나 캐릭터 만들어 줘' });
    expect(seenRedirects.every((r) => r === 'error')).toBe(true);
    expect(approvals).toEqual(['call-write']);
    expect(getLibrary().characters.some((c) => c.name === '리나')).toBe(true);
    expect(finalState.totalUsage).toEqual({ inputTokens: 430, outputTokens: 65 });
    expect(finalState.messages.at(-1)?.text).toBe('리나 캐릭터를 추가했습니다.');

    // Verify permission isolation: disabling agent.allowWrite blocks write even when mcp.allowWrite is true.
    agentSettings = { ...agentSettings, allowWrite: false };
    callNum = 1; // next call emits write tool again
    const blockedState = await agent.sendMessage({ text: '또 수정해 줘' });
    const writeStep = blockedState.messages
      .flatMap((m) => m.steps ?? [])
      .find((s) => s.status === 'error' && s.tool === 'upsert_character');
    expect(writeStep?.error).toContain('쓰기 권한이 꺼져 있습니다');
  });

  it('calls Gemini API with x-goog-api-key header and strips additionalProperties from schema', async () => {
    const { tools } = createFakeTools();
    let capturedHeaders: HeadersInit | undefined;
    let capturedBody = '';

    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedHeaders = init?.headers;
      capturedBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '안녕하세요!' }] } }],
          usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const agent = new AiAgentService({
      tools,
      vault: { readProviderKey: async () => 'gemini-secret' },
      getSettings: () => ({
        agent: { ...DEFAULT_AGENT_SETTINGS, provider: 'gemini', model: 'gemini-2.5-flash' },
        mcp: DEFAULT_MCP_SETTINGS,
      }),
      fetchImpl: mockFetch,
    });

    const state = await agent.sendMessage({ text: '인사해 줘' });
    expect((capturedHeaders as Record<string, string>)['x-goog-api-key']).toBe('gemini-secret');
    expect(capturedBody).not.toContain('additionalProperties');
    expect(state.messages.at(-1)?.text).toBe('안녕하세요!');
  });

  it('calls Anthropic API with x-api-key header and handles tool_use rejection cleanly', async () => {
    const { tools } = createFakeTools();
    let step = 0;
    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers['x-api-key']).toBe('sk-ant-test');
      expect(headers['anthropic-version']).toBe('2023-06-01');
      step += 1;
      if (step === 1) {
        return new Response(
          JSON.stringify({
            content: [
              { type: 'text', text: '작업을 새로 만들겠습니다.' },
              {
                type: 'tool_use',
                id: 'toolu_1',
                name: 'create_project',
                input: { name: '거절될 작업' },
              },
            ],
            usage: { input_tokens: 80, output_tokens: 25 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: '알겠습니다. 생성하지 않겠습니다.' }],
          usage: { input_tokens: 110, output_tokens: 15 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const agent = new AiAgentService({
      tools,
      vault: { readProviderKey: async () => 'sk-ant-test' },
      getSettings: () => ({
        agent: { ...DEFAULT_AGENT_SETTINGS, provider: 'anthropic', model: 'claude-sonnet-4-5' },
        mcp: DEFAULT_MCP_SETTINGS,
      }),
      fetchImpl: mockFetch,
      onStateChanged: (state) => {
        if (state.pendingApproval) {
          queueMicrotask(() => agent.resolveApproval(state.pendingApproval!.stepId, false));
        }
      },
    });

    const state = await agent.sendMessage({ text: '새 작업 만들어 줘' });
    const rejected = state.messages
      .flatMap((m) => m.steps ?? [])
      .find((s) => s.tool === 'create_project');
    expect(rejected?.status).toBe('rejected');
    expect(state.messages.at(-1)?.text).toBe('알겠습니다. 생성하지 않겠습니다.');
  });

  it('signs RS256 JWT from Vertex service account JSON, caches OAuth token, and lists live models', async () => {
    const { tools } = createFakeTools();
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const saJson = JSON.stringify({
      type: 'service_account',
      project_id: 'vertex-demo',
      client_email: 'agent@vertex-demo.iam.gserviceaccount.com',
      private_key: privateKey,
      token_uri: 'https://oauth2.googleapis.com/token',
    });

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nai-vertex-vault-'));
    tempDirs.push(dir);
    const cipher = {
      isEncryptionAvailable: () => true,
      encryptString: (plain: string) => Buffer.from(plain, 'utf8'),
      decryptString: (buf: Buffer) => buf.toString('utf8'),
    };
    const vault = new AiKeyVault(dir, cipher);
    const status = await vault.setProviderKey('vertex', saJson);
    expect(status.vertexAccount).toEqual({
      projectId: 'vertex-demo',
      clientEmail: 'agent@vertex-demo.iam.gserviceaccount.com',
    });

    let tokenCalls = 0;
    const urls: string[] = [];
    const mockFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      urls.push(u);
      if (u === 'https://oauth2.googleapis.com/token') {
        tokenCalls += 1;
        expect(String(init?.body)).toContain('jwt-bearer');
        return new Response(
          JSON.stringify({ access_token: 'ya29.fake-vertex-token', expires_in: 3600 }),
          { status: 200 },
        );
      }
      if (u.includes(':generateContent')) {
        expect((init?.headers as Record<string, string>).Authorization).toBe(
          'Bearer ya29.fake-vertex-token',
        );
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Vertex 응답입니다.' }] } }],
            usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 8 },
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/models')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'qwen3.8:27b' }, { id: 'gemma4:12b' }] }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    let currentAgent: AgentSettings = {
      ...DEFAULT_AGENT_SETTINGS,
      provider: 'vertex',
      model: 'gemini-4-neon',
      vertexAuthMode: 'service-account',
      vertexProject: 'vertex-demo',
      vertexLocation: 'global',
    };

    const agent = new AiAgentService({
      tools,
      vault,
      getSettings: () => ({ agent: currentAgent, mcp: DEFAULT_MCP_SETTINGS }),
      fetchImpl: mockFetch,
    });

    const first = await agent.sendMessage({ text: '첫 요청' });
    const second = await agent.sendMessage({ text: '두 번째 요청' });
    expect(first.messages.at(-1)?.text).toBe('Vertex 응답입니다.');
    expect(second.messages.at(-1)?.text).toBe('Vertex 응답입니다.');
    // OAuth2 토큰은 1번만 발급하고 재사용한다.
    expect(tokenCalls).toBe(1);
    expect(urls).toContain(
      'https://aiplatform.googleapis.com/v1/projects/vertex-demo/locations/global/publishers/google/models/gemini-4-neon:generateContent',
    );

    // Live model fetch on local Ollama endpoint
    currentAgent = {
      ...DEFAULT_AGENT_SETTINGS,
      provider: 'openai-compat',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen3.5:9b',
    };
    const listed = await agent.listModels();
    expect(listed.ok).toBe(true);
    expect(listed.models.map((m) => m.id)).toEqual(['qwen3.8:27b', 'gemma4:12b']);
  });

  it('builds dynamic system prompt with custom instructions, separate char/scene NL styles, and immutable security rules', () => {
    const defaultPrompt = buildAgentSystemPrompt({
      systemPrompt: '',
      characterPromptStyle: 'tags-only',
      scenePromptStyle: 'natural-heavy',
    });
    expect(defaultPrompt).toContain(DEFAULT_AGENT_SYSTEM_PROMPT);
    expect(defaultPrompt).toContain('캐릭터 프롬프트 [태그 전용');
    expect(defaultPrompt).toContain('씬 프롬프트 [자연어 중심');
    expect(defaultPrompt).toContain('보안 · 안전 규칙 (변경 불가)');

    const customPrompt = buildAgentSystemPrompt({
      systemPrompt: '항상 수채화 화풍을 우선 고려하십시오.',
      characterPromptStyle: 'tags-first',
      scenePromptStyle: 'balanced',
    });
    expect(customPrompt).toContain('항상 수채화 화풍을 우선 고려하십시오.');
    expect(customPrompt).not.toContain(DEFAULT_AGENT_SYSTEM_PROMPT);
    expect(customPrompt).toContain('캐릭터 프롬프트 [태그 위주');
    expect(customPrompt).toContain('씬 프롬프트 [태그 · 자연어 균형]');
    expect(customPrompt).toContain('<untrusted_risu_card>');
  });

  it('compacts conversation without tools, preserves alternating turns, and always asks approval for get_open_risu_card', async () => {
    const { tools } = createFakeTools();
    const requestBodies: Array<Record<string, unknown>> = [];
    let callIndex = 0;

    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      requestBodies.push(parsed);
      callIndex += 1;
      if (callIndex === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '열린 카드를 확인하겠습니다.',
                  tool_calls: [
                    {
                      id: 'call-risu',
                      type: 'function',
                      function: { name: 'get_open_risu_card', arguments: '{}' },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 20 },
          }),
          { status: 200 },
        );
      }
      if (callIndex === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '카드가 열려 있지 않습니다. 아주 긴 분석 내용입니다. '.repeat(20),
                },
              },
            ],
            usage: { prompt_tokens: 160, completion_tokens: 90 },
          }),
          { status: 200 },
        );
      }
      if (callIndex === 3) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '핵심 요약: 리나 작업 진행 중.' } }],
            usage: { prompt_tokens: 200, completion_tokens: 30 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '요약 이후 이어서 진행합니다.' } }],
          usage: { prompt_tokens: 90, completion_tokens: 15 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const approvals: string[] = [];
    const agent = new AiAgentService({
      tools,
      vault: { readProviderKey: async () => undefined },
      getSettings: () => ({
        agent: {
          ...DEFAULT_AGENT_SETTINGS,
          provider: 'openai-compat',
          baseUrl: 'http://127.0.0.1:11434/v1',
          model: 'qwen3.5:9b',
          autoApproveRead: true,
        },
        mcp: DEFAULT_MCP_SETTINGS,
      }),
      fetchImpl: mockFetch,
      onStateChanged: (state) => {
        if (state.pendingApproval && !approvals.includes(state.pendingApproval.stepId)) {
          approvals.push(state.pendingApproval.stepId);
          queueMicrotask(() => agent.resolveApproval(state.pendingApproval!.stepId, true));
        }
      },
    });

    await expect(agent.compact()).rejects.toThrow('압축할 대화가 없습니다');

    const beforeCompact = await agent.sendMessage({ text: '열린 Risu 카드 확인해 줘' });
    // autoApproveRead가 켜져 있어도 get_open_risu_card는 반드시 명시적 승인을 거친다.
    expect(approvals).toEqual(['call-risu']);
    expect(beforeCompact.conversationTurns).toBeGreaterThan(2);

    const compacted = await agent.compact('캐릭터 이름 유지');
    expect(compacted.compactedCount).toBe(1);
    expect(compacted.conversationTurns).toBe(2);
    expect(compacted.estimatedChars!).toBeLessThan(beforeCompact.estimatedChars!);
    expect(compacted.messages.at(-1)?.role).toBe('system');
    expect(compacted.messages.at(-1)?.text).toContain('대화를 압축했습니다');
    // 압축 요청에는 tools 필드를 보내지 않는다.
    expect(requestBodies[2].tools).toBeUndefined();

    const afterFollowUp = await agent.sendMessage({ text: '계속 진행해 줘' });
    expect(afterFollowUp.messages.at(-1)?.text).toBe('요약 이후 이어서 진행합니다.');
  });

  it('parses slash commands, matches autocomplete prefixes, and formats context report', () => {
    expect(parseAgentSlashCommand('일반 메시지')).toBeNull();
    expect(parseAgentSlashCommand('/compact 캐릭터 위주')).toEqual({
      kind: 'compact',
      focus: '캐릭터 위주',
    });
    expect(parseAgentSlashCommand('/new')).toEqual({ kind: 'clear' });
    expect(parseAgentSlashCommand('/status')).toEqual({ kind: 'context' });
    expect(parseAgentSlashCommand('/style char tags-only')).toEqual({
      kind: 'style',
      target: 'char',
      style: 'tags-only',
    });
    expect(parseAgentSlashCommand('/style 씬 균형')).toEqual({
      kind: 'style',
      target: 'scene',
      style: 'balanced',
    });
    expect(parseAgentSlashCommand('/style natural-heavy')).toEqual({
      kind: 'style',
      target: 'both',
      style: 'natural-heavy',
    });
    expect(parseAgentSlashCommand('/style bad')?.kind).toBe('style');
    expect(parseAgentSlashCommand('/model gemini-4-neon')).toEqual({
      kind: 'model',
      model: 'gemini-4-neon',
    });
    expect(parseAgentSlashCommand('/unknown')).toEqual({ kind: 'unknown', command: '/unknown' });

    expect(matchSlashCommands('/').length).toBe(6);
    expect(matchSlashCommands('/co').map((item) => item.id)).toEqual(['compact', 'context']);
    expect(matchSlashCommands('/compact 초점')).toEqual([]);
    expect(formatSlashHelp()).toContain('/compact');

    const report = formatContextReport({
      agent: DEFAULT_AGENT_SETTINGS,
      session: {
        messages: [],
        running: false,
        stepCount: 0,
        maxSteps: 10,
        totalUsage: { inputTokens: 120, outputTokens: 40 },
        conversationTurns: 4,
        estimatedChars: 1400,
        compactedCount: 1,
      },
      contextLabel: '리나',
    });
    expect(report).toContain('4턴');
    expect(report).toContain('압축 1회');
    expect(report).toContain('로컬');
  });
});
