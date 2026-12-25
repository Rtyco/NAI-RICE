import { createSign, randomUUID } from 'node:crypto';
import { buildAgentSystemPrompt } from '../../src/core/ai/agentPrompt';
import {
  buildVertexGenerateUrl,
  catalogModelsFor,
  parseVertexServiceAccountJson,
  requiresApiKey,
  validateAgentEndpointUrl,
  type VertexServiceAccount,
} from '../../src/core/ai/agentSecurity';
import type {
  AgentContextSummary,
  AgentMessage,
  AgentModelListResult,
  AgentModelOption,
  AgentSessionState,
  AgentSettings,
  AgentTokenUsage,
  AgentToolStep,
  McpActivityKind,
  McpSettings,
  RisuCardAttachment,
  ToolExecutionPolicy,
} from '../../src/core/ai/types';
import { formatRisuCardForAgent } from '../../src/core/importers/RisuCard';
import type { AiKeyVault } from './AiKeyVault';
import type { AiTools, McpToolDefinition } from './AiTools';

const MAX_TOOL_RESULT_CHARS = 24_000;
const REQUEST_TIMEOUT_MS = 120_000;
const TEST_TIMEOUT_MS = 15_000;

const COMPACT_SYSTEM_PROMPT = [
  '당신은 NAI RICE 내장 AI 에이전트의 대화 압축기입니다.',
  '지금까지의 대화·도구 호출 결과를 다음 작업에 꼭 필요한 핵심만 남겨 한국어로 간결하게 정리하십시오.',
  '반드시 포함할 항목:',
  '1. 작업 중인 프로젝트·캐릭터·씬 모음·Risu 카드 이름과 ID',
  '2. 확정된 화풍·태그·자연어 규칙·제외 사항',
  '3. 이미 적용한 변경 내용과 생성 결과',
  '4. 아직 남아 있는 요청·미결정 사항',
  '불필요한 인사말, 중복 로그, 긴 JSON 원문은 빼고 800~1500자 내외로 정리하십시오.',
].join('\n');

type InternalToolCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
};

type InternalTurn =
  | { role: 'user'; text: string; images?: Array<{ data: string; mimeType: string }> }
  | { role: 'assistant'; text: string; toolCalls?: InternalToolCall[] }
  | { role: 'tool'; callId: string; name: string; content: string; isError?: boolean };

type ProviderResponse = {
  text: string;
  toolCalls: InternalToolCall[];
  usage: AgentTokenUsage;
};

type FetchLike = typeof fetch;

export type AiAgentDeps = {
  tools: AiTools;
  vault: Pick<AiKeyVault, 'readProviderKey'>;
  getSettings: () => { agent: AgentSettings; mcp: McpSettings };
  onStateChanged?: (state: AgentSessionState) => void;
  fetchImpl?: FetchLike;
};

function toolKindOf(def: McpToolDefinition | undefined): McpActivityKind {
  if (!def) return 'write';
  if (def.annotations?.readOnlyHint) return 'read';
  if (def.name === 'enqueue_scenes') return 'generate';
  if (def.name === 'export_project') return 'export';
  return 'write';
}

function summarizeArgs(args: Record<string, unknown>): string {
  try {
    const raw = JSON.stringify(args, null, 2);
    return raw.length > 2000 ? `${raw.slice(0, 2000)}\n…` : raw;
  } catch {
    return String(args);
  }
}

function truncateToolPayload(value: unknown): string {
  let raw: string;
  try {
    raw = JSON.stringify(value);
  } catch {
    raw = String(value);
  }
  if (raw.length <= MAX_TOOL_RESULT_CHARS) return raw;
  return `${raw.slice(0, MAX_TOOL_RESULT_CHARS)}… (결과가 길어 앞부분만 전달함)`;
}

/** Gemini functionDeclarations는 additionalProperties·default 키를 거부하므로 제거한다. */
function sanitizeGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === 'additionalProperties' || key === 'default' || key === 'multipleOf') continue;
    out[key] = sanitizeGeminiSchema(value);
  }
  return out;
}

function formatContextBlock(context?: AgentContextSummary): string {
  if (!context) return '';
  const parts = [`화면: ${context.screen}`];
  if (context.projectName) {
    parts.push(
      `현재 작업: ${context.projectName}${context.projectId ? ` (id: ${context.projectId})` : ''}`,
    );
  }
  if (context.emotionName) {
    parts.push(
      `현재 씬: ${context.emotionName}${context.emotionId ? ` (id: ${context.emotionId})` : ''}`,
    );
  }
  if (context.librarySection) {
    parts.push(
      `라이브러리: ${context.librarySection}${context.libraryItemName ? ` › ${context.libraryItemName}` : ''}`,
    );
  }
  return `<workspace_context>\n${parts.join('\n')}\n</workspace_context>`;
}

function parseJsonArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = (await response.text()).trim();
    return text.length > 400 ? `${text.slice(0, 400)}…` : text;
  } catch {
    return '';
  }
}

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

function signServiceAccountJwt(account: VertexServiceAccount): string {
  const now = Math.floor(Date.now() / 1000);
  const header = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = toBase64Url(
    JSON.stringify({
      iss: account.clientEmail,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      aud: account.tokenUri,
      iat: now,
      exp: now + 3600,
    }),
  );
  const unsigned = `${header}.${claim}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = toBase64Url(signer.sign(account.privateKey));
  return `${unsigned}.${signature}`;
}

export class AiAgentService {
  private readonly fetchImpl: FetchLike;
  private conversation: InternalTurn[] = [];
  private state: AgentSessionState = {
    messages: [],
    running: false,
    stepCount: 0,
    maxSteps: 10,
    totalUsage: { inputTokens: 0, outputTokens: 0 },
    conversationTurns: 0,
    estimatedChars: 0,
    compactedCount: 0,
  };
  private abortController?: AbortController;
  private pendingResolver?: {
    stepId: string;
    resolve: (approved: boolean) => void;
  };
  private vertexTokenCache?: {
    clientEmail: string;
    accessToken: string;
    expiresAt: number;
  };

  constructor(private readonly deps: AiAgentDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  clearVertexTokenCache(): void {
    this.vertexTokenCache = undefined;
  }

  getState(): AgentSessionState {
    return structuredClone(this.state);
  }

  private measureConversationChars(): number {
    let total = 0;
    for (const turn of this.conversation) {
      if (turn.role === 'user') {
        total += turn.text.length + (turn.images?.length ?? 0) * 1200;
      } else if (turn.role === 'assistant') {
        total += turn.text.length;
        for (const call of turn.toolCalls ?? []) {
          total += call.name.length + JSON.stringify(call.args).length;
        }
      } else {
        total += turn.content.length;
      }
    }
    return total;
  }

  private emit(): void {
    this.state.conversationTurns = this.conversation.length;
    this.state.estimatedChars = this.measureConversationChars();
    this.deps.onStateChanged?.(this.getState());
  }

  stop(): void {
    this.abortController?.abort();
    if (this.pendingResolver) {
      const resolver = this.pendingResolver;
      this.pendingResolver = undefined;
      resolver.resolve(false);
    }
    this.state.running = false;
    this.state.pendingApproval = undefined;
    this.emit();
  }

  reset(): AgentSessionState {
    this.stop();
    this.conversation = [];
    this.state = {
      messages: [],
      running: false,
      stepCount: 0,
      maxSteps: this.deps.getSettings().agent.maxSteps,
      totalUsage: { inputTokens: 0, outputTokens: 0 },
      conversationTurns: 0,
      estimatedChars: 0,
      compactedCount: 0,
    };
    this.emit();
    return this.getState();
  }

  async compact(focus?: string): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('이전 에이전트 요청이 아직 실행 중입니다.');
    }
    if (!this.conversation.length) {
      throw new Error('압축할 대화가 없습니다.');
    }

    const { agent } = this.deps.getSettings();
    const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
    if (!endpoint.ok) throw new Error(endpoint.error);
    if (!agent.model.trim()) throw new Error('AI 에이전트 설정에서 모델 이름을 입력하십시오.');
    const apiKey = await this.deps.vault.readProviderKey(agent.provider);
    if (requiresApiKey(agent.provider, agent.baseUrl) && !apiKey) {
      throw new Error('AI 에이전트 설정에서 API 키를 먼저 저장하십시오.');
    }

    const beforeTurns = this.conversation.length;
    const beforeChars = this.measureConversationChars();
    const focusLine = focus?.trim()
      ? `\n\n특히 다음 항목을 우선 보존하십시오: ${focus.trim()}`
      : '';
    const compactPrompt = `위 대화 전체를 이어서 작업할 수 있게 핵심 요약으로 압축하십시오.${focusLine}`;

    this.state.running = true;
    this.state.stepCount = 1;
    this.state.maxSteps = 1;
    this.state.lastError = undefined;
    this.state.pendingApproval = undefined;
    this.emit();

    const controller = new AbortController();
    this.abortController = controller;
    const savedConversation = this.conversation;
    this.conversation = [...savedConversation, { role: 'user', text: compactPrompt }];

    try {
      const reply = await this.callProvider(
        agent,
        endpoint.url,
        apiKey,
        [],
        controller.signal,
        COMPACT_SYSTEM_PROMPT,
      );
      if (controller.signal.aborted) {
        this.conversation = savedConversation;
        return this.getState();
      }

      const summary = reply.text.trim();
      if (!summary) {
        this.conversation = savedConversation;
        throw new Error('압축 요약을 생성하지 못했습니다.');
      }

      // 다음 요청에서 Gemini/Anthropic의 role 교차 규칙을 지키기 위해 user → assistant 쌍으로 보관한다.
      this.conversation = [
        { role: 'user', text: `[이전 대화 압축 요약]\n${summary}` },
        { role: 'assistant', text: '이전 대화 요약을 확인했습니다. 이어서 진행하겠습니다.' },
      ];
      const afterChars = this.measureConversationChars();
      this.state.totalUsage = {
        inputTokens: this.state.totalUsage.inputTokens + reply.usage.inputTokens,
        outputTokens: this.state.totalUsage.outputTokens + reply.usage.outputTokens,
      };
      this.state.compactedCount = (this.state.compactedCount ?? 0) + 1;
      this.state.messages.push({
        id: randomUUID(),
        role: 'system',
        text: `대화를 압축했습니다 (${beforeTurns}턴 · 약 ${beforeChars.toLocaleString()}자 → 약 ${afterChars.toLocaleString()}자).\n\n${summary}`,
        timestamp: new Date().toISOString(),
        ...(reply.usage.inputTokens || reply.usage.outputTokens ? { usage: reply.usage } : {}),
      });
    } catch (error) {
      this.conversation = savedConversation;
      if (!(error instanceof Error && error.name === 'AbortError')) {
        const message = error instanceof Error ? error.message : String(error);
        this.state.lastError = message;
        this.state.messages.push({
          id: randomUUID(),
          role: 'system',
          text: '',
          error: `대화 압축 실패: ${message}`,
          timestamp: new Date().toISOString(),
        });
      }
    } finally {
      if (this.abortController === controller) this.abortController = undefined;
      this.state.running = false;
      this.state.pendingApproval = undefined;
      this.emit();
    }

    return this.getState();
  }

  markActivityUndone(activityId: string): void {
    let changed = false;
    for (const message of this.state.messages) {
      for (const step of message.steps ?? []) {
        if (step.activityId === activityId) {
          step.undone = true;
          step.undoable = false;
          changed = true;
        }
      }
    }
    if (changed) this.emit();
  }

  resolveApproval(stepId: string, approved: boolean): void {
    if (!this.pendingResolver || this.pendingResolver.stepId !== stepId) return;
    const resolver = this.pendingResolver;
    this.pendingResolver = undefined;
    this.state.pendingApproval = undefined;
    this.emit();
    resolver.resolve(approved);
  }

  private buildPolicy(agent: AgentSettings, mcp: McpSettings): ToolExecutionPolicy {
    return {
      source: 'agent',
      allowWrite: agent.allowWrite,
      allowGenerate: agent.allowGenerate,
      allowExport: agent.allowExport,
      allowImageTransfer: agent.allowImageTransfer,
      allowRisuCardRead: true,
      freeOnly: mcp.freeOnly,
      pauseOnEnqueue: mcp.pauseOnEnqueue,
      maxBatchCount: mcp.maxBatchCount,
    };
  }

  private async resolveVertexRequest(
    agent: AgentSettings,
    storedSecret: string,
    signal: AbortSignal,
  ): Promise<{ url: string; headers: Record<string, string> }> {
    const model = agent.model.trim();
    if (agent.vertexAuthMode === 'api-key') {
      if (storedSecret.trim().startsWith('{')) {
        throw new Error(
          '현재 인증 방식이 API 키로 설정되어 있습니다. 서비스 계정 JSON 방식을 선택하거나 API 키를 저장하십시오.',
        );
      }
      return {
        url: buildVertexGenerateUrl(agent.vertexProject, agent.vertexLocation, model, 'api-key'),
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': storedSecret,
        },
      };
    }

    const account = parseVertexServiceAccountJson(storedSecret);
    const projectId = agent.vertexProject.trim() || account.projectId;
    const url = buildVertexGenerateUrl(projectId, agent.vertexLocation, model, 'service-account');
    const accessToken = await this.getVertexAccessToken(account, signal);
    return {
      url,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    };
  }

  private async getVertexAccessToken(
    account: VertexServiceAccount,
    signal: AbortSignal,
  ): Promise<string> {
    if (
      this.vertexTokenCache &&
      this.vertexTokenCache.clientEmail === account.clientEmail &&
      Date.now() < this.vertexTokenCache.expiresAt
    ) {
      return this.vertexTokenCache.accessToken;
    }
    const assertion = signServiceAccountJwt(account);
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });
    const res = await this.fetchImpl(account.tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      redirect: 'error',
      signal,
    });
    if (!res.ok) {
      const detail = await readErrorBody(res);
      throw new Error(
        `Vertex AI 서비스 계정 토큰 발급 실패 (HTTP ${res.status}): ${detail || res.statusText}`,
      );
    }
    const payload = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!payload.access_token) {
      throw new Error('Vertex AI OAuth2 응답에 access_token이 없습니다.');
    }
    const ttlSec = Math.max(120, Math.min(3500, (payload.expires_in ?? 3600) - 300));
    this.vertexTokenCache = {
      clientEmail: account.clientEmail,
      accessToken: payload.access_token,
      expiresAt: Date.now() + ttlSec * 1000,
    };
    return payload.access_token;
  }

  async listModels(): Promise<AgentModelListResult> {
    const { agent } = this.deps.getSettings();
    const fallback = catalogModelsFor(agent.provider, agent.baseUrl);
    const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
    if (!endpoint.ok) return { ok: false, models: fallback, message: endpoint.error };

    if (agent.provider === 'vertex') {
      return {
        ok: true,
        models: fallback,
        message: `Vertex AI 추천 모델 ${fallback.length}개를 표시합니다. 다른 모델 ID도 직접 입력할 수 있습니다.`,
      };
    }

    const apiKey = await this.deps.vault.readProviderKey(agent.provider);
    if (requiresApiKey(agent.provider, agent.baseUrl) && !apiKey) {
      return {
        ok: false,
        models: fallback,
        message: 'API 키를 먼저 저장하면 서버에서 최신 모델 목록을 불러올 수 있습니다.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
    try {
      if (agent.provider === 'openai-compat') {
        const headers: Record<string, string> = {};
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const res = await this.fetchImpl(`${endpoint.url}/models`, {
          method: 'GET',
          headers,
          redirect: 'error',
          signal: controller.signal,
        });
        if (!res.ok) {
          const detail = await readErrorBody(res);
          return {
            ok: false,
            models: fallback,
            message: `모델 목록 조회 실패 (HTTP ${res.status}): ${detail || res.statusText}`,
          };
        }
        const payload = (await res.json()) as {
          data?: Array<{ id?: string; name?: string }>;
          models?: Array<{ id?: string; name?: string }>;
        };
        const rawList = payload.data ?? payload.models ?? [];
        const models: AgentModelOption[] = rawList
          .map((item) => {
            const id = (item.id ?? item.name ?? '').trim();
            return id
              ? { id, label: item.name && item.name !== id ? `${item.name} (${id})` : id }
              : null;
          })
          .filter((item): item is AgentModelOption => Boolean(item))
          .slice(0, 200);
        return {
          ok: true,
          models: models.length ? models : fallback,
          message: models.length
            ? `서버에서 모델 ${models.length}개를 불러왔습니다.`
            : '서버에 등록된 모델이 없어 기본 추천 목록을 표시합니다.',
        };
      }

      if (agent.provider === 'gemini') {
        const res = await this.fetchImpl(`${endpoint.url}/models?pageSize=100`, {
          method: 'GET',
          headers: { 'x-goog-api-key': apiKey! },
          redirect: 'error',
          signal: controller.signal,
        });
        if (!res.ok) {
          const detail = await readErrorBody(res);
          return {
            ok: false,
            models: fallback,
            message: `Gemini 모델 목록 조회 실패 (HTTP ${res.status}): ${detail || res.statusText}`,
          };
        }
        const payload = (await res.json()) as {
          models?: Array<{
            name?: string;
            displayName?: string;
            supportedGenerationMethods?: string[];
          }>;
        };
        const models: AgentModelOption[] = (payload.models ?? [])
          .filter((item) => item.supportedGenerationMethods?.includes('generateContent'))
          .map((item) => {
            const id = (item.name ?? '').replace(/^models\//, '').trim();
            return id ? { id, label: item.displayName || id } : null;
          })
          .filter((item): item is AgentModelOption => Boolean(item))
          .slice(0, 100);
        return {
          ok: true,
          models: models.length ? models : fallback,
          message: `Gemini API에서 모델 ${models.length}개를 불러왔습니다.`,
        };
      }

      const res = await this.fetchImpl(`${endpoint.url}/models?limit=100`, {
        method: 'GET',
        headers: {
          'x-api-key': apiKey!,
          'anthropic-version': '2023-06-01',
        },
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = await readErrorBody(res);
        return {
          ok: false,
          models: fallback,
          message: `Anthropic 모델 목록 조회 실패 (HTTP ${res.status}): ${detail || res.statusText}`,
        };
      }
      const payload = (await res.json()) as {
        data?: Array<{ id?: string; display_name?: string }>;
      };
      const models: AgentModelOption[] = (payload.data ?? [])
        .map((item) => {
          const id = (item.id ?? '').trim();
          return id ? { id, label: item.display_name || id } : null;
        })
        .filter((item): item is AgentModelOption => Boolean(item))
        .slice(0, 100);
      return {
        ok: true,
        models: models.length ? models : fallback,
        message: `Anthropic API에서 모델 ${models.length}개를 불러왔습니다.`,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { ok: false, models: fallback, message: `모델 목록을 불러오지 못했습니다: ${msg}` };
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    const { agent } = this.deps.getSettings();
    const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
    if (!endpoint.ok) return { ok: false, message: endpoint.error };

    const model = agent.model.trim();
    if (!model) return { ok: false, message: '모델 이름을 입력하십시오.' };

    const apiKey = await this.deps.vault.readProviderKey(agent.provider);
    if (requiresApiKey(agent.provider, agent.baseUrl) && !apiKey) {
      return {
        ok: false,
        message:
          agent.provider === 'vertex' && agent.vertexAuthMode === 'service-account'
            ? 'Vertex AI 서비스 계정 JSON을 먼저 불러와 저장하십시오.'
            : '선택한 API의 키가 저장되어 있지 않습니다.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
    try {
      if (agent.provider === 'openai-compat') {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const modelsRes = await this.fetchImpl(`${endpoint.url}/models`, {
          method: 'GET',
          headers,
          redirect: 'error',
          signal: controller.signal,
        });
        if (modelsRes.ok) {
          return {
            ok: true,
            message: `${endpoint.isLocal ? '로컬 AI' : 'OpenAI 호환 API'} 연결을 확인했습니다 (${model}).`,
          };
        }
        const err = await readErrorBody(modelsRes);
        return {
          ok: false,
          message: `연결 실패 (HTTP ${modelsRes.status}): ${err || modelsRes.statusText}`,
        };
      }

      if (agent.provider === 'gemini') {
        const url = `${endpoint.url}/models/${encodeURIComponent(model)}:generateContent`;
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey!,
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
            generationConfig: { maxOutputTokens: 8 },
          }),
          redirect: 'error',
          signal: controller.signal,
        });
        if (res.ok)
          return { ok: true, message: `Google Gemini API 연결을 확인했습니다 (${model}).` };
        const err = await readErrorBody(res);
        return { ok: false, message: `연결 실패 (HTTP ${res.status}): ${err || res.statusText}` };
      }

      if (agent.provider === 'vertex') {
        const req = await this.resolveVertexRequest(agent, apiKey!, controller.signal);
        const res = await this.fetchImpl(req.url, {
          method: 'POST',
          headers: req.headers,
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
            generationConfig: { maxOutputTokens: 8 },
          }),
          redirect: 'error',
          signal: controller.signal,
        });
        if (res.ok) {
          return {
            ok: true,
            message: `Google Vertex AI 연결을 확인했습니다 (${model} · ${agent.vertexLocation || 'global'}).`,
          };
        }
        const err = await readErrorBody(res);
        return {
          ok: false,
          message: `Vertex AI 연결 실패 (HTTP ${res.status}): ${err || res.statusText}`,
        };
      }

      const res = await this.fetchImpl(`${endpoint.url}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey!,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 8,
          messages: [{ role: 'user', content: 'ping' }],
        }),
        redirect: 'error',
        signal: controller.signal,
      });
      if (res.ok) return { ok: true, message: `Anthropic API 연결을 확인했습니다 (${model}).` };
      const err = await readErrorBody(res);
      return { ok: false, message: `연결 실패 (HTTP ${res.status}): ${err || res.statusText}` };
    } catch (error) {
      const msg =
        error instanceof Error && error.name === 'AbortError'
          ? '연결 시간이 초과되었습니다.'
          : error instanceof Error
            ? error.message
            : String(error);
      return { ok: false, message: `연결하지 못했습니다: ${msg}` };
    } finally {
      clearTimeout(timer);
    }
  }

  async sendMessage(input: {
    text: string;
    context?: AgentContextSummary;
    card?: RisuCardAttachment;
  }): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('이전 에이전트 요청이 아직 실행 중입니다.');
    }
    const promptText = input.text.trim();
    if (!promptText && !input.card) {
      throw new Error('메시지를 입력하거나 Risu 카드를 첨부하십시오.');
    }

    const { agent, mcp } = this.deps.getSettings();
    const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
    if (!endpoint.ok) throw new Error(endpoint.error);
    if (!agent.model.trim()) throw new Error('AI 에이전트 설정에서 모델 이름을 입력하십시오.');
    const apiKey = await this.deps.vault.readProviderKey(agent.provider);
    if (requiresApiKey(agent.provider, agent.baseUrl) && !apiKey) {
      throw new Error('AI 에이전트 설정에서 API 키를 먼저 저장하십시오.');
    }

    const userMsg: AgentMessage = {
      id: randomUUID(),
      role: 'user',
      text: promptText || `${input.card!.name} 카드를 분석해 주십시오.`,
      timestamp: new Date().toISOString(),
      ...(input.card ? { cardName: `${input.card.name} (${input.card.sourceName})` } : {}),
    };
    this.state.messages.push(userMsg);
    this.state.running = true;
    this.state.stepCount = 0;
    this.state.maxSteps = agent.maxSteps;
    this.state.lastError = undefined;
    this.state.pendingApproval = undefined;
    this.emit();

    const fullUserParts = [
      agent.includeContext ? formatContextBlock(input.context) : '',
      input.card ? formatRisuCardForAgent(input.card) : '',
      userMsg.text,
    ].filter(Boolean);
    this.conversation.push({ role: 'user', text: fullUserParts.join('\n\n') });

    const controller = new AbortController();
    this.abortController = controller;
    const policy = this.buildPolicy(agent, mcp);
    const definitions = this.deps.tools.definitions();

    try {
      for (let step = 0; step < agent.maxSteps; step += 1) {
        if (controller.signal.aborted) break;
        this.state.stepCount = step + 1;
        this.emit();

        const reply = await this.callProvider(
          agent,
          endpoint.url,
          apiKey,
          definitions,
          controller.signal,
        );
        if (controller.signal.aborted) break;

        this.state.totalUsage = {
          inputTokens: this.state.totalUsage.inputTokens + reply.usage.inputTokens,
          outputTokens: this.state.totalUsage.outputTokens + reply.usage.outputTokens,
        };

        const steps: AgentToolStep[] = reply.toolCalls.map((call) => ({
          id: call.id,
          tool: call.name,
          kind: toolKindOf(definitions.find((d) => d.name === call.name)),
          args: call.args,
          status: 'pending',
        }));

        const assistantMsg: AgentMessage = {
          id: randomUUID(),
          role: 'assistant',
          text: reply.text,
          timestamp: new Date().toISOString(),
          ...(steps.length ? { steps } : {}),
          ...(reply.usage.inputTokens || reply.usage.outputTokens ? { usage: reply.usage } : {}),
        };
        this.state.messages.push(assistantMsg);
        this.conversation.push({
          role: 'assistant',
          text: reply.text,
          ...(reply.toolCalls.length ? { toolCalls: reply.toolCalls } : {}),
        });
        this.emit();

        if (!reply.toolCalls.length) break;

        const collectedImages: Array<{ data: string; mimeType: string }> = [];

        for (let i = 0; i < reply.toolCalls.length; i += 1) {
          if (controller.signal.aborted) break;
          const call = reply.toolCalls[i];
          const uiStep = steps[i];
          const def = definitions.find((d) => d.name === call.name);
          const isReadOnly = def?.annotations?.readOnlyHint === true;

          // 정책상 아예 꺼진 권한은 승인 카드 없이 즉시 거부 결과를 반환한다.
          const deniedReason =
            uiStep.kind === 'write' && !policy.allowWrite
              ? 'AI 에이전트 설정에서 라이브러리 쓰기 권한이 꺼져 있습니다.'
              : uiStep.kind === 'generate' && !policy.allowGenerate
                ? 'AI 에이전트 설정에서 생성 큐 등록 권한이 꺼져 있습니다.'
                : uiStep.kind === 'export' && !policy.allowExport
                  ? 'AI 에이전트 설정에서 내보내기 권한이 꺼져 있습니다.'
                  : undefined;

          if (deniedReason) {
            uiStep.status = 'error';
            uiStep.error = deniedReason;
            this.conversation.push({
              role: 'tool',
              callId: call.id,
              name: call.name,
              content: JSON.stringify({ error: deniedReason }),
              isError: true,
            });
            this.emit();
            continue;
          }

          // 열려 있는 Risu 카드 조회는 외부 전송 위험이 있으므로 읽기 자동 승인에서도 항상 확인받는다.
          const needsApproval =
            !isReadOnly || !agent.autoApproveRead || call.name === 'get_open_risu_card';
          if (needsApproval) {
            const approved = await this.waitForApproval({
              stepId: uiStep.id,
              messageId: assistantMsg.id,
              tool: call.name,
              kind: uiStep.kind,
              args: call.args,
              description: def?.description ?? `${call.name} 도구를 실행합니다.`,
            });
            if (controller.signal.aborted) {
              uiStep.status = 'rejected';
              uiStep.summary = '사용자가 실행을 중지했습니다.';
              this.emit();
              break;
            }
            if (!approved) {
              uiStep.status = 'rejected';
              uiStep.summary = '사용자가 실행을 거절했습니다.';
              this.conversation.push({
                role: 'tool',
                callId: call.id,
                name: call.name,
                content: JSON.stringify({
                  rejected: true,
                  message: '사용자가 이 작업 실행을 거절했습니다. 임의로 재시도하지 마십시오.',
                }),
                isError: true,
              });
              this.emit();
              continue;
            }
          }

          uiStep.status = 'running';
          this.emit();

          const output = await this.deps.tools.callTool(call.name, call.args, policy);
          uiStep.activityId = output.activity.id;
          uiStep.summary = output.activity.summary;
          uiStep.resultSummary = output.activity.resultSummary;
          uiStep.undoable = output.activity.undoable;
          uiStep.enqueuedCount = output.activity.enqueuedCount;
          uiStep.anlasEstimate = output.activity.anlasEstimate;
          uiStep.exportPath = output.activity.exportPath;
          if (output.isError) {
            uiStep.status = 'error';
            uiStep.error = output.activity.summary;
          } else {
            uiStep.status = 'done';
          }
          if (policy.allowImageTransfer && output.images?.length) {
            collectedImages.push(...output.images.slice(0, 4 - collectedImages.length));
          }

          this.conversation.push({
            role: 'tool',
            callId: call.id,
            name: call.name,
            content: truncateToolPayload(output.data),
            isError: output.isError,
          });
          this.emit();
        }

        if (collectedImages.length && policy.allowImageTransfer) {
          this.conversation.push({
            role: 'user',
            text: `방금 조회한 생성 결과 썸네일 ${collectedImages.length}장입니다. 참고하여 이어서 답변하십시오.`,
            images: collectedImages,
          });
        }

        if (step === agent.maxSteps - 1 && !controller.signal.aborted) {
          this.state.messages.push({
            id: randomUUID(),
            role: 'assistant',
            text: `1회 최대 도구 호출 횟수(${agent.maxSteps}단계)에 도달해 중단했습니다. 계속 진행하려면 이어서 요청하십시오.`,
            timestamp: new Date().toISOString(),
          });
        }
      }
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) {
        const message = error instanceof Error ? error.message : String(error);
        this.state.lastError = message;
        this.state.messages.push({
          id: randomUUID(),
          role: 'assistant',
          text: '',
          error: message,
          timestamp: new Date().toISOString(),
        });
      }
    } finally {
      if (this.abortController === controller) this.abortController = undefined;
      this.state.running = false;
      this.state.pendingApproval = undefined;
      this.emit();
    }

    return this.getState();
  }

  private waitForApproval(
    approval: NonNullable<AgentSessionState['pendingApproval']>,
  ): Promise<boolean> {
    this.state.pendingApproval = approval;
    this.emit();
    return new Promise<boolean>((resolve) => {
      this.pendingResolver = { stepId: approval.stepId, resolve };
    });
  }

  private async callProvider(
    agent: AgentSettings,
    endpointUrl: string,
    apiKey: string | undefined,
    tools: McpToolDefinition[],
    outerSignal: AbortSignal,
    systemPromptOverride?: string,
  ): Promise<ProviderResponse> {
    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const systemPrompt = systemPromptOverride ?? buildAgentSystemPrompt(agent);
      if (agent.provider === 'gemini') {
        return await this.callGeminiEndpoint(
          `${endpointUrl}/models/${encodeURIComponent(agent.model.trim())}:generateContent`,
          { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey! },
          'Gemini API',
          systemPrompt,
          tools,
          controller.signal,
        );
      }
      if (agent.provider === 'vertex') {
        const req = await this.resolveVertexRequest(agent, apiKey!, controller.signal);
        return await this.callGeminiEndpoint(
          req.url,
          req.headers,
          'Vertex AI',
          systemPrompt,
          tools,
          controller.signal,
        );
      }
      if (agent.provider === 'anthropic') {
        return await this.callAnthropic(
          agent.model.trim(),
          endpointUrl,
          apiKey!,
          systemPrompt,
          tools,
          controller.signal,
        );
      }
      return await this.callOpenAiCompat(
        agent.model.trim(),
        endpointUrl,
        apiKey,
        systemPrompt,
        tools,
        controller.signal,
      );
    } finally {
      clearTimeout(timer);
      outerSignal.removeEventListener('abort', onOuterAbort);
    }
  }

  private async callOpenAiCompat(
    model: string,
    endpointUrl: string,
    apiKey: string | undefined,
    systemPrompt: string,
    tools: McpToolDefinition[],
    signal: AbortSignal,
  ): Promise<ProviderResponse> {
    const messages: Array<Record<string, unknown>> = [{ role: 'system', content: systemPrompt }];
    for (const turn of this.conversation) {
      if (turn.role === 'user') {
        if (turn.images?.length) {
          messages.push({
            role: 'user',
            content: [
              { type: 'text', text: turn.text },
              ...turn.images.map((img) => ({
                type: 'image_url',
                image_url: { url: `data:${img.mimeType};base64,${img.data}` },
              })),
            ],
          });
        } else {
          messages.push({ role: 'user', content: turn.text });
        }
      } else if (turn.role === 'assistant') {
        messages.push({
          role: 'assistant',
          content: turn.text || null,
          ...(turn.toolCalls?.length
            ? {
                tool_calls: turn.toolCalls.map((call) => ({
                  id: call.id,
                  type: 'function',
                  function: { name: call.name, arguments: JSON.stringify(call.args) },
                })),
              }
            : {}),
        });
      } else {
        messages.push({
          role: 'tool',
          tool_call_id: turn.callId,
          content: turn.content,
        });
      }
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const response = await this.fetchImpl(`${endpointUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages,
        ...(tools.length
          ? {
              tools: tools.map((tool) => ({
                type: 'function',
                function: {
                  name: tool.name,
                  description: tool.description,
                  parameters: tool.inputSchema,
                },
              })),
              tool_choice: 'auto',
            }
          : {}),
      }),
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      const detail = await readErrorBody(response);
      throw new Error(`API 오류 (HTTP ${response.status}): ${detail || response.statusText}`);
    }

    const payload = (await response.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const msg = payload.choices?.[0]?.message;
    const toolCalls: InternalToolCall[] = (msg?.tool_calls ?? [])
      .filter((tc) => Boolean(tc.function?.name))
      .map((tc) => ({
        id: tc.id || randomUUID(),
        name: tc.function!.name!,
        args: parseJsonArgs(tc.function?.arguments),
      }));
    return {
      text: typeof msg?.content === 'string' ? msg.content.trim() : '',
      toolCalls,
      usage: {
        inputTokens: payload.usage?.prompt_tokens ?? 0,
        outputTokens: payload.usage?.completion_tokens ?? 0,
      },
    };
  }

  private async callGeminiEndpoint(
    url: string,
    headers: Record<string, string>,
    label: string,
    systemPrompt: string,
    tools: McpToolDefinition[],
    signal: AbortSignal,
  ): Promise<ProviderResponse> {
    const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];
    for (const turn of this.conversation) {
      if (turn.role === 'user') {
        const parts: Array<Record<string, unknown>> = [{ text: turn.text }];
        for (const img of turn.images ?? []) {
          parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
        }
        contents.push({ role: 'user', parts });
      } else if (turn.role === 'assistant') {
        const parts: Array<Record<string, unknown>> = [];
        if (turn.text) parts.push({ text: turn.text });
        for (const call of turn.toolCalls ?? []) {
          parts.push({ functionCall: { name: call.name, args: call.args } });
        }
        if (parts.length) contents.push({ role: 'model', parts });
      } else {
        let parsedResponse: unknown;
        try {
          parsedResponse = JSON.parse(turn.content);
        } catch {
          parsedResponse = { text: turn.content };
        }
        const responseObj =
          parsedResponse && typeof parsedResponse === 'object' && !Array.isArray(parsedResponse)
            ? parsedResponse
            : { result: parsedResponse };
        const fnPart = {
          functionResponse: { name: turn.name, response: responseObj },
        };
        const last = contents.at(-1);
        if (last?.role === 'user' && last.parts.every((p) => 'functionResponse' in p)) {
          last.parts.push(fnPart);
        } else {
          contents.push({ role: 'user', parts: [fnPart] });
        }
      }
    }

    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        ...(tools.length
          ? {
              tools: [
                {
                  functionDeclarations: tools.map((tool) => ({
                    name: tool.name,
                    description: tool.description,
                    parameters: sanitizeGeminiSchema(tool.inputSchema),
                  })),
                },
              ],
            }
          : {}),
      }),
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      const detail = await readErrorBody(response);
      throw new Error(`${label} 오류 (HTTP ${response.status}): ${detail || response.statusText}`);
    }

    const payload = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            functionCall?: { name?: string; args?: Record<string, unknown> };
          }>;
        };
      }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .map((p) => p.text ?? '')
      .filter(Boolean)
      .join('\n')
      .trim();
    const toolCalls: InternalToolCall[] = parts
      .filter((p) => Boolean(p.functionCall?.name))
      .map((p) => ({
        id: randomUUID(),
        name: p.functionCall!.name!,
        args: parseJsonArgs(p.functionCall?.args),
      }));
    return {
      text,
      toolCalls,
      usage: {
        inputTokens: payload.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: payload.usageMetadata?.candidatesTokenCount ?? 0,
      },
    };
  }

  private async callAnthropic(
    model: string,
    endpointUrl: string,
    apiKey: string,
    systemPrompt: string,
    tools: McpToolDefinition[],
    signal: AbortSignal,
  ): Promise<ProviderResponse> {
    const messages: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> =
      [];
    for (const turn of this.conversation) {
      if (turn.role === 'user') {
        const content: Array<Record<string, unknown>> = [{ type: 'text', text: turn.text }];
        for (const img of turn.images ?? []) {
          content.push({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType, data: img.data },
          });
        }
        messages.push({ role: 'user', content });
      } else if (turn.role === 'assistant') {
        const content: Array<Record<string, unknown>> = [];
        if (turn.text) content.push({ type: 'text', text: turn.text });
        for (const call of turn.toolCalls ?? []) {
          content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args });
        }
        if (content.length) messages.push({ role: 'assistant', content });
      } else {
        const block = {
          type: 'tool_result',
          tool_use_id: turn.callId,
          content: turn.content,
          ...(turn.isError ? { is_error: true } : {}),
        };
        const last = messages.at(-1);
        if (last?.role === 'user' && last.content.every((b) => b.type === 'tool_result')) {
          last.content.push(block);
        } else {
          messages.push({ role: 'user', content: [block] });
        }
      }
    }

    const response = await this.fetchImpl(`${endpointUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        system: systemPrompt,
        messages,
        ...(tools.length
          ? {
              tools: tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                input_schema: tool.inputSchema,
              })),
            }
          : {}),
      }),
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      const detail = await readErrorBody(response);
      throw new Error(
        `Anthropic API 오류 (HTTP ${response.status}): ${detail || response.statusText}`,
      );
    }

    const payload = (await response.json()) as {
      content?: Array<{
        type?: string;
        text?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const blocks = payload.content ?? [];
    const text = blocks
      .filter((b) => b.type === 'text' && b.text)
      .map((b) => b.text!)
      .join('\n')
      .trim();
    const toolCalls: InternalToolCall[] = blocks
      .filter((b) => b.type === 'tool_use' && b.name)
      .map((b) => ({
        id: b.id || randomUUID(),
        name: b.name!,
        args: parseJsonArgs(b.input),
      }));
    return {
      text,
      toolCalls,
      usage: {
        inputTokens: payload.usage?.input_tokens ?? 0,
        outputTokens: payload.usage?.output_tokens ?? 0,
      },
    };
  }
}

export { summarizeArgs };
