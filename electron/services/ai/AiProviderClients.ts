import { copilotModels, callCopilot } from './CopilotProvider';
import { googleStream, anthropicStream, openAiStream, type StreamSink } from './AgentStream';
import { effectiveOptions, capabilities, profileKey } from '../../../src/core/ai/responseSettings';
import { responseParameters } from './responseParameters';
import { createSign, randomUUID } from 'node:crypto';
import { buildAgentSystemPrompt } from '../../../src/core/ai/agentPrompt';
import {
  buildVertexGenerateUrl,
  catalogModelsFor,
  parseVertexServiceAccountJson,
  requiresApiKey,
  validateAgentEndpointUrl,
  type VertexServiceAccount,
} from '../../../src/core/ai/agentSecurity';
import { toAnthropicSchema, toGeminiSchema, toOpenAiSchema } from '../../../src/core/ai/toolSchema';
import type {
  AgentCustomPricing,
  AgentModelListResult,
  AgentModelOption,
  AgentSettings,
  TagValidationMode,
} from '../../../src/core/ai/types';
import type { McpToolDefinition } from '../AiTools';
import {
  parseJsonArgs,
  parsePerTokenUsd,
  readErrorBody,
  type InternalToolCall,
  type InternalTurn,
  type ProviderResponse,
} from './AiAgentHelpers';

export type FetchLike = typeof fetch;

const REQUEST_TIMEOUT_MS = 120_000;
const TEST_TIMEOUT_MS = 15_000;

export type VertexTokenCache = {
  current?: {
    clientEmail: string;
    accessToken: string;
    expiresAt: number;
  };
};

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

async function getVertexAccessToken(
  fetchImpl: FetchLike,
  cache: VertexTokenCache,
  account: VertexServiceAccount,
  signal: AbortSignal,
): Promise<string> {
  if (
    cache.current &&
    cache.current.clientEmail === account.clientEmail &&
    Date.now() < cache.current.expiresAt
  ) {
    return cache.current.accessToken;
  }
  const assertion = signServiceAccountJwt(account);
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });
  const res = await fetchImpl(account.tokenUri, {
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
  cache.current = {
    clientEmail: account.clientEmail,
    accessToken: payload.access_token,
    expiresAt: Date.now() + ttlSec * 1000,
  };
  return payload.access_token;
}

async function resolveVertexRequest(
  fetchImpl: FetchLike,
  cache: VertexTokenCache,
  agent: AgentSettings,
  storedSecret: string,
  signal: AbortSignal,
  stream = false,
): Promise<{ url: string; headers: Record<string, string> }> {
  const model = agent.model.trim();
  if (agent.vertexAuthMode === 'api-key') {
    if (storedSecret.trim().startsWith('{')) {
      throw new Error(
        '현재 인증 방식이 API 키로 설정되어 있습니다. 서비스 계정 JSON 방식을 선택하거나 API 키를 저장하십시오.',
      );
    }
    return {
      url: buildVertexGenerateUrl(
        agent.vertexProject,
        agent.vertexLocation,
        model,
        'api-key',
        stream,
      ),
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': storedSecret,
      },
    };
  }

  const account = parseVertexServiceAccountJson(storedSecret);
  const projectId = agent.vertexProject.trim() || account.projectId;
  const url = buildVertexGenerateUrl(
    projectId,
    agent.vertexLocation,
    model,
    'service-account',
    stream,
  );
  const accessToken = await getVertexAccessToken(fetchImpl, cache, account, signal);
  return {
    url,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
  };
}

export async function fetchProviderModels(input: {
  fetchImpl: FetchLike;
  agent: AgentSettings;
  apiKey?: string;
  onModelMeta: (
    id: string,
    meta: { contextWindow?: number; pricing?: AgentCustomPricing; supportedParameters?: string[] },
  ) => void;
}): Promise<{ result: AgentModelListResult; updatedMeta: boolean }> {
  const { fetchImpl, agent, apiKey, onModelMeta } = input;
  const fallback = catalogModelsFor(agent.provider, agent.baseUrl);
  const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
  if (!endpoint.ok) {
    return { result: { ok: false, models: fallback, message: endpoint.error }, updatedMeta: false };
  }

  if (agent.provider === 'copilot') {
    try {
      const models = await copilotModels(apiKey);
      for (const m of models) onModelMeta(m.id, { contextWindow: m.contextWindow });
      return { result: { ok: true, models }, updatedMeta: models.length > 0 };
    } catch (e) {
      return {
        result: {
          ok: false,
          models: fallback,
          message: e instanceof Error ? e.message : 'Copilot 모델 목록을 불러오지 못했습니다.',
        },
        updatedMeta: false,
      };
    }
  }
  if (agent.provider === 'vertex') {
    return {
      result: {
        ok: true,
        models: fallback,
        message: `Vertex AI 추천 모델 ${fallback.length}개를 표시합니다. 다른 모델 ID도 직접 입력할 수 있습니다.`,
      },
      updatedMeta: false,
    };
  }

  if (requiresApiKey(agent.provider, agent.baseUrl) && !apiKey) {
    return {
      result: {
        ok: false,
        models: fallback,
        message: 'API 키를 먼저 저장하면 서버에서 최신 모델 목록을 불러올 수 있습니다.',
      },
      updatedMeta: false,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
  try {
    if (agent.provider === 'openai-compat') {
      const headers: Record<string, string> = {};
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const res = await fetchImpl(`${endpoint.url}/models`, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = await readErrorBody(res);
        return {
          result: {
            ok: false,
            models: fallback,
            message: `모델 목록 조회 실패 (HTTP ${res.status}): ${detail || res.statusText}`,
          },
          updatedMeta: false,
        };
      }
      type RawModelEntry = {
        supported_parameters?: unknown;
        id?: string;
        name?: string;
        context_length?: number;
        pricing?: {
          prompt?: string | number;
          completion?: string | number;
          input_cache_read?: string | number;
          input_cache_write?: string | number;
        };
      };
      const payload = (await res.json()) as {
        data?: RawModelEntry[];
        models?: RawModelEntry[];
      };
      const rawList: RawModelEntry[] = payload.data ?? payload.models ?? [];
      const models: AgentModelOption[] = rawList
        .map((item) => {
          const id = (item.id ?? item.name ?? '').trim();
          if (!id) return null;
          const contextWindow =
            typeof item.context_length === 'number' && item.context_length > 0
              ? item.context_length
              : undefined;
          const rawPricing = item.pricing;
          const inPerM = parsePerTokenUsd(rawPricing?.prompt);
          const outPerM = parsePerTokenUsd(rawPricing?.completion);
          const cacheReadPerM = parsePerTokenUsd(rawPricing?.input_cache_read);
          const cacheWritePerM = parsePerTokenUsd(rawPricing?.input_cache_write);
          const pricing: AgentCustomPricing | undefined =
            inPerM !== undefined && outPerM !== undefined
              ? {
                  inputPerMillion: inPerM,
                  outputPerMillion: outPerM,
                  ...(cacheReadPerM !== undefined ? { cacheReadPerMillion: cacheReadPerM } : {}),
                  ...(cacheWritePerM !== undefined ? { cacheWritePerMillion: cacheWritePerM } : {}),
                }
              : undefined;
          const supportedParameters = Array.isArray(item.supported_parameters)
            ? item.supported_parameters
                .filter((v): v is string => typeof v === 'string')
                .slice(0, 128)
            : undefined;
          if (contextWindow || pricing || supportedParameters) {
            onModelMeta(id, { contextWindow, pricing, supportedParameters });
          }
          const opt: AgentModelOption = {
            ...(supportedParameters ? { supportedParameters } : {}),
            id,
            label: item.name && item.name !== id ? `${item.name} (${id})` : id,
            ...(contextWindow ? { contextWindow } : {}),
            ...(pricing ? { pricing } : {}),
          };
          return opt;
        })
        .filter((item): item is AgentModelOption => Boolean(item))
        .slice(0, 200);
      return {
        result: {
          ok: true,
          models: models.length ? models : fallback,
          message: models.length
            ? `서버에서 모델 ${models.length}개를 불러왔습니다.`
            : '서버에 등록된 모델이 없어 기본 추천 목록을 표시합니다.',
        },
        updatedMeta: true,
      };
    }

    if (agent.provider === 'gemini') {
      const res = await fetchImpl(`${endpoint.url}/models?pageSize=100`, {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey! },
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = await readErrorBody(res);
        return {
          result: {
            ok: false,
            models: fallback,
            message: `Gemini 모델 목록 조회 실패 (HTTP ${res.status}): ${detail || res.statusText}`,
          },
          updatedMeta: false,
        };
      }
      const payload = (await res.json()) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          inputTokenLimit?: number;
          supportedGenerationMethods?: string[];
        }>;
      };
      const models: AgentModelOption[] = (payload.models ?? [])
        .filter((item) => item.supportedGenerationMethods?.includes('generateContent'))
        .map((item) => {
          const id = (item.name ?? '').replace(/^models\//, '').trim();
          if (!id) return null;
          const contextWindow =
            typeof item.inputTokenLimit === 'number' && item.inputTokenLimit > 0
              ? item.inputTokenLimit
              : undefined;
          if (contextWindow) {
            onModelMeta(id, { contextWindow });
          }
          return {
            id,
            label: item.displayName || id,
            ...(contextWindow ? { contextWindow } : {}),
          };
        })
        .filter((item): item is AgentModelOption => Boolean(item))
        .slice(0, 100);
      return {
        result: {
          ok: true,
          models: models.length ? models : fallback,
          message: `Gemini API에서 모델 ${models.length}개를 불러왔습니다.`,
        },
        updatedMeta: true,
      };
    }

    const res = await fetchImpl(`${endpoint.url}/models?limit=100`, {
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
        result: {
          ok: false,
          models: fallback,
          message: `Anthropic 모델 목록 조회 실패 (HTTP ${res.status}): ${detail || res.statusText}`,
        },
        updatedMeta: false,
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
      result: {
        ok: true,
        models: models.length ? models : fallback,
        message: `Anthropic API에서 모델 ${models.length}개를 불러왔습니다.`,
      },
      updatedMeta: false,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      result: { ok: false, models: fallback, message: `모델 목록을 불러오지 못했습니다: ${msg}` },
      updatedMeta: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testProviderConnection(input: {
  fetchImpl: FetchLike;
  vertexCache: VertexTokenCache;
  agent: AgentSettings;
  apiKey?: string;
}): Promise<{ ok: boolean; message: string }> {
  const { fetchImpl, vertexCache, agent, apiKey } = input;
  const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
  if (!endpoint.ok) return { ok: false, message: endpoint.error };

  if (agent.provider === 'copilot') {
    try {
      const models = await copilotModels(apiKey);
      if (
        !models.length ||
        (agent.model !== 'auto' && !models.some((m) => m.id === agent.model.trim()))
      )
        return {
          ok: false,
          message: '선택한 모델을 사용할 수 없습니다. 모델 목록을 새로 고치십시오.',
        };
      return { ok: true, message: 'GitHub Copilot 연결 성공 · 모델 ' + models.length + '개' };
    } catch (e) {
      return {
        ok: false,
        message: e instanceof Error ? e.message : 'GitHub Copilot에 연결하지 못했습니다.',
      };
    }
  }
  const model = agent.model.trim();
  if (!model) return { ok: false, message: '모델 이름을 입력하십시오.' };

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
      const modelsRes = await fetchImpl(`${endpoint.url}/models`, {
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
      const res = await fetchImpl(url, {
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
      if (res.ok) {
        return { ok: true, message: `Google Gemini API 연결을 확인했습니다 (${model}).` };
      }
      const err = await readErrorBody(res);
      return { ok: false, message: `연결 실패 (HTTP ${res.status}): ${err || res.statusText}` };
    }

    if (agent.provider === 'vertex') {
      const req = await resolveVertexRequest(
        fetchImpl,
        vertexCache,
        agent,
        apiKey!,
        controller.signal,
      );
      const res = await fetchImpl(req.url, {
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

    const res = await fetchImpl(`${endpoint.url}/messages`, {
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

function incomplete(reason: string | undefined) {
  if (
    !reason ||
    ['STOP', 'stop', 'end_turn', 'tool_use', 'tool_calls', 'stop_sequence'].includes(reason)
  )
    return;
  return ['MAX_TOKENS', 'max_tokens', 'length'].includes(reason)
    ? '출력 토큰 한도에 도달했습니다. 한도를 늘리거나 요청을 나누십시오.'
    : '모델 응답이 완료되지 않아 도구 실행을 중단했습니다.';
}

function scopedHistory(turns: InternalTurn[], key: string) {
  const ids = new Map<string, string>();
  return turns.map((turn): InternalTurn => {
    if (turn.role === 'user') return turn;
    if (turn.role === 'tool') return { ...turn, callId: ids.get(turn.callId) ?? turn.callId };
    if (turn.responseProfile !== key) {
      return {
        role: 'assistant',
        text: turn.text,
        toolCalls: turn.toolCalls?.map(({ id, name, args }) => ({ id, name, args })),
      };
    }
    const toolCalls = turn.toolCalls?.map((call) => {
      const id = call.providerId ?? call.id;
      ids.set(call.id, id);
      return { ...call, id };
    });
    return { ...turn, toolCalls };
  });
}

async function callOpenAiCompat(
  fetchImpl: FetchLike,
  conversation: InternalTurn[],
  model: string,
  endpointUrl: string,
  apiKey: string | undefined,
  systemPrompt: string,
  tools: McpToolDefinition[],
  signal: AbortSignal,
  parameters: Record<string, unknown>,
  sink?: StreamSink,
): Promise<ProviderResponse> {
  const messages: Array<Record<string, unknown>> = [{ role: 'system', content: systemPrompt }];
  for (const turn of conversation) {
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
        ...(turn.providerBlocks ? { reasoning_details: turn.providerBlocks } : {}),
        ...(turn.reasoningContent ? { reasoning_content: turn.reasoningContent } : {}),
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

  const response = await fetchImpl(`${endpointUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      ...parameters,
      messages,
      ...(tools.length
        ? {
            tools: tools.map((tool) => ({
              type: 'function',
              function: {
                name: tool.name,
                description: tool.description,
                parameters: toOpenAiSchema(tool.inputSchema),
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

  const payload = (await (sink ? openAiStream(response, sink) : response.json())) as {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        reasoning_details?: Record<string, unknown>[];
        refusal?: string;
        content?: string | null;
        reasoning_content?: string | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      prompt_cache_hit_tokens?: number;
      prompt_cache_miss_tokens?: number;
      cost?: number;
      prompt_tokens_details?: {
        cached_tokens?: number;
        cache_write_tokens?: number;
      };
      completion_tokens_details?: {
        reasoning_tokens?: number;
      };
    };
  };
  const msg = payload.choices?.[0]?.message;
  const failure =
    incomplete(payload.choices?.[0]?.finish_reason) ??
    (msg?.refusal
      ? '모델이 요청을 거절했습니다.'
      : !msg
        ? '모델 응답이 비어 있습니다.'
        : undefined);
  const toolCalls: InternalToolCall[] = (failure ? [] : (msg?.tool_calls ?? []))
    .filter((tc) => Boolean(tc.function?.name))
    .map((tc) => ({
      id: tc.id || randomUUID(),
      providerId: tc.id,
      name: tc.function!.name!,
      args: parseJsonArgs(tc.function?.arguments),
    }));

  const promptTokens = payload.usage?.prompt_tokens ?? 0;
  const cacheRead =
    payload.usage?.prompt_tokens_details?.cached_tokens ??
    payload.usage?.prompt_cache_hit_tokens ??
    0;
  const cacheWrite = payload.usage?.prompt_tokens_details?.cache_write_tokens ?? 0;
  const uncached =
    payload.usage?.prompt_cache_miss_tokens ?? Math.max(0, promptTokens - cacheRead - cacheWrite);
  const outputTokens = payload.usage?.completion_tokens ?? 0;
  const reasoningTokens = payload.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
  const exactCostUsd =
    typeof payload.usage?.cost === 'number' && Number.isFinite(payload.usage.cost)
      ? payload.usage.cost
      : undefined;

  return {
    failure,
    ...(msg?.reasoning_details ? { providerBlocks: msg.reasoning_details } : {}),
    text: typeof msg?.content === 'string' ? msg.content.trim() : '',
    ...(typeof msg?.reasoning_content === 'string' && msg.reasoning_content
      ? { reasoningContent: msg.reasoning_content }
      : {}),
    toolCalls,
    usage: {
      inputTokens: promptTokens,
      outputTokens,
      uncachedInputTokens: uncached,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      reasoningTokens,
      exactCostUsd,
    },
  };
}

async function callGeminiEndpoint(
  fetchImpl: FetchLike,
  conversation: InternalTurn[],
  url: string,
  headers: Record<string, string>,
  label: string,
  systemPrompt: string,
  tools: McpToolDefinition[],
  signal: AbortSignal,
  parameters: Record<string, unknown>,
  sink?: StreamSink,
): Promise<ProviderResponse> {
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];
  const pushContent = (role: 'user' | 'model', parts: Array<Record<string, unknown>>) => {
    if (!parts.length) return;
    const last = contents.at(-1);
    if (last?.role === role) {
      last.parts.push(...parts);
    } else {
      contents.push({ role, parts });
    }
  };

  const callIds = new Set<string>();
  for (const turn of conversation) {
    if (turn.role === 'user') {
      const parts: Array<Record<string, unknown>> = [{ text: turn.text }];
      for (const img of turn.images ?? []) {
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
      }
      pushContent('user', parts);
    } else if (turn.role === 'assistant') {
      for (const call of turn.toolCalls ?? []) if (call.providerId) callIds.add(call.providerId);
      if (turn.providerBlocks?.length) {
        pushContent('model', [...turn.providerBlocks]);
        continue;
      }
      const parts: Array<Record<string, unknown>> = [];
      if (turn.text) parts.push({ text: turn.text });
      for (const call of turn.toolCalls ?? []) {
        parts.push({
          functionCall: {
            ...(call.providerId ? { id: call.providerId } : {}),
            name: call.name,
            args: call.args,
          },
          ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}),
        });
      }
      pushContent('model', parts);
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
      pushContent('user', [
        {
          functionResponse: {
            ...(callIds.has(turn.callId) ? { id: turn.callId } : {}),
            name: turn.name,
            response: responseObj,
          },
        },
      ]);
    }
  }

  const response = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...parameters,
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      ...(tools.length
        ? {
            tools: [
              {
                functionDeclarations: tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  parameters: toGeminiSchema(tool.inputSchema),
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

  const payload = (await (sink ? googleStream(response, sink) : response.json())) as {
    candidates?: Array<{
      finishReason?: string;
      content?: {
        parts?: Array<{
          text?: string;
          thought?: boolean;
          thoughtSignature?: string;
          thought_signature?: string;
          functionCall?: { id?: string; name?: string; args?: Record<string, unknown> };
        }>;
      };
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      cachedContentTokenCount?: number;
      thoughtsTokenCount?: number;
    };
  };
  const candidate = payload.candidates?.[0];
  const failure = candidate
    ? incomplete(candidate.finishReason)
    : 'Google에서 응답을 반환하지 않았습니다.';
  const parts = failure ? [] : (candidate?.content?.parts ?? []);
  const text = parts
    .filter((p) => !p.thought && Boolean(p.text))
    .map((p) => p.text!)
    .join('\n')
    .trim();
  const toolCalls: InternalToolCall[] = parts
    .filter((p) => Boolean(p.functionCall?.name))
    .map((p) => {
      const sig = p.thoughtSignature ?? p.thought_signature;
      return {
        id: randomUUID(),
        providerId: p.functionCall?.id,
        name: p.functionCall!.name!,
        args: parseJsonArgs(p.functionCall?.args),
        ...(sig ? { thoughtSignature: sig } : {}),
      };
    });

  const promptTokens = payload.usageMetadata?.promptTokenCount ?? 0;
  const cacheRead = payload.usageMetadata?.cachedContentTokenCount ?? 0;
  const reasoningTokens = payload.usageMetadata?.thoughtsTokenCount ?? 0;
  const candidatesTokens = payload.usageMetadata?.candidatesTokenCount ?? 0;
  return {
    failure,
    providerBlocks: parts.filter(
      (p) => p.functionCall || p.thoughtSignature || p.thought_signature || (!p.thought && p.text),
    ),
    text,
    toolCalls,
    usage: {
      inputTokens: promptTokens,
      outputTokens: candidatesTokens + reasoningTokens,
      uncachedInputTokens: Math.max(0, promptTokens - cacheRead),
      cacheReadTokens: cacheRead,
      cacheWriteTokens: 0,
      reasoningTokens,
    },
  };
}

async function callAnthropic(
  fetchImpl: FetchLike,
  conversation: InternalTurn[],
  model: string,
  endpointUrl: string,
  apiKey: string,
  systemPrompt: string,
  tools: McpToolDefinition[],
  enablePromptCaching: boolean,
  signal: AbortSignal,
  parameters: Record<string, unknown>,
  sink?: StreamSink,
): Promise<ProviderResponse> {
  const messages: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> =
    [];
  const pushMessage = (role: 'user' | 'assistant', blocks: Array<Record<string, unknown>>) => {
    if (!blocks.length) return;
    const last = messages.at(-1);
    if (last?.role === role) {
      last.content.push(...blocks);
    } else {
      messages.push({ role, content: blocks });
    }
  };

  for (const turn of conversation) {
    if (turn.role === 'user') {
      const content: Array<Record<string, unknown>> = [{ type: 'text', text: turn.text }];
      for (const img of turn.images ?? []) {
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: img.mimeType, data: img.data },
        });
      }
      pushMessage('user', content);
    } else if (turn.role === 'assistant') {
      if (turn.providerBlocks?.length) {
        pushMessage('assistant', [...turn.providerBlocks]);
        continue;
      }
      const content: Array<Record<string, unknown>> = [];
      if (turn.text) content.push({ type: 'text', text: turn.text });
      for (const call of turn.toolCalls ?? []) {
        content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args });
      }
      pushMessage('assistant', content);
    } else {
      const block = {
        type: 'tool_result',
        tool_use_id: turn.callId,
        content: turn.content,
        ...(turn.isError ? { is_error: true } : {}),
      };
      pushMessage('user', [block]);
    }
  }

  // Anthropic은 최대 4개 브레이크포인트(도구 + 시스템 + 최근 사용자 턴 2개)를 지원한다.
  if (enablePromptCaching) {
    const userIndices: number[] = [];
    for (let i = messages.length - 1; i >= 0 && userIndices.length < 2; i -= 1) {
      if (messages[i].role === 'user' && messages[i].content.length > 0) {
        userIndices.push(i);
      }
    }
    for (const idx of userIndices) {
      const lastBlock = messages[idx].content.at(-1);
      if (lastBlock) lastBlock.cache_control = { type: 'ephemeral' };
    }
  }

  const anthropicTools = tools.length
    ? tools.map((tool, idx) => ({
        name: tool.name,
        description: tool.description,
        input_schema: toAnthropicSchema(tool.inputSchema),
        ...(enablePromptCaching && idx === tools.length - 1
          ? { cache_control: { type: 'ephemeral' } }
          : {}),
      }))
    : undefined;

  const systemPayload = enablePromptCaching
    ? [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }]
    : systemPrompt;

  const response = await fetchImpl(`${endpointUrl}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      ...parameters,
      system: systemPayload,
      messages,
      ...(anthropicTools ? { tools: anthropicTools } : {}),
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

  const payload = (await (sink ? anthropicStream(response, sink) : response.json())) as {
    stop_reason?: string;
    content?: Array<{
      type?: string;
      text?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
    }>;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    };
  };
  const failure = incomplete(payload.stop_reason);
  const blocks = failure ? [] : (payload.content ?? []);
  const text = blocks
    .filter((b) => b.type === 'text' && b.text)
    .map((b) => b.text!)
    .join('\n')
    .trim();
  const toolCalls: InternalToolCall[] = blocks
    .filter((b) => b.type === 'tool_use' && b.name)
    .map((b) => ({
      id: b.id || randomUUID(),
      providerId: b.id,
      name: b.name!,
      args: parseJsonArgs(b.input),
    }));

  // Anthropic의 input_tokens는 미적중 토큰만이므로 캐시 읽기·쓰기를 더해 총입력으로 맞춘다.
  const uncached = payload.usage?.input_tokens ?? 0;
  const cacheWrite = payload.usage?.cache_creation_input_tokens ?? 0;
  const cacheRead = payload.usage?.cache_read_input_tokens ?? 0;
  return {
    failure,
    providerBlocks: blocks.filter(
      (b) => b.type && ['text', 'tool_use', 'thinking', 'redacted_thinking'].includes(b.type),
    ),
    text,
    toolCalls,
    usage: {
      inputTokens: uncached + cacheWrite + cacheRead,
      outputTokens: payload.usage?.output_tokens ?? 0,
      uncachedInputTokens: uncached,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      reasoningTokens: 0,
    },
  };
}

export async function callAgentProvider(input: {
  fetchImpl: FetchLike;
  vertexCache: VertexTokenCache;
  conversation: InternalTurn[];
  agent: AgentSettings;
  tagValidation?: TagValidationMode;
  endpointUrl: string;
  apiKey: string | undefined;
  tools: McpToolDefinition[];
  outerSignal: AbortSignal;
  systemPromptOverride?: string;
  onText?: (text: string) => void;
  supportedParameters?: string[];
}): Promise<ProviderResponse> {
  const {
    fetchImpl,
    vertexCache,
    conversation: history,
    agent,
    tagValidation,
    endpointUrl,
    apiKey,
    tools,
    outerSignal,
    systemPromptOverride,
  } = input;
  const conversation = scopedHistory(history, profileKey(agent));
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  const opts = effectiveOptions(agent);
  const streaming = systemPromptOverride === undefined && opts.stream && input.onText;
  const timer = setTimeout(() => controller.abort(), streaming ? 600_000 : REQUEST_TIMEOUT_MS);
  let idle: ReturnType<typeof setTimeout> | undefined;
  const sink: StreamSink | undefined = streaming
    ? {
        text: streaming,
        heartbeat: () => {
          clearTimeout(idle);
          idle = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        },
      }
    : undefined;
  sink?.heartbeat();
  try {
    const parameters: Record<string, unknown> =
      systemPromptOverride === undefined
        ? responseParameters(agent, input.supportedParameters)
        : {};
    if (sink && agent.provider === 'anthropic') parameters.stream = true;
    if (sink && agent.provider === 'openai-compat') {
      parameters.stream = true;
      if (
        opts.includeUsage ??
        ['openai', 'ollama', 'openrouter', 'deepseek'].includes(capabilities(agent).route)
      )
        parameters.stream_options = { include_usage: true };
    }
    const systemPrompt = systemPromptOverride ?? buildAgentSystemPrompt(agent, tagValidation);
    if (agent.provider === 'copilot')
      return await callCopilot({
        agent,
        apiKey,
        conversation,
        systemPrompt,
        tools,
        signal: controller.signal,
        sink,
        compact: systemPromptOverride !== undefined,
      });
    if (agent.provider === 'gemini') {
      return await callGeminiEndpoint(
        fetchImpl,
        conversation,
        `${endpointUrl}/models/${encodeURIComponent(agent.model.trim())}:${sink ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
        { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey! },
        'Gemini API',
        systemPrompt,
        tools,
        controller.signal,
        parameters,
        sink,
      );
    }
    if (agent.provider === 'vertex') {
      const req = await resolveVertexRequest(
        fetchImpl,
        vertexCache,
        agent,
        apiKey!,
        controller.signal,
        !!sink,
      );
      return await callGeminiEndpoint(
        fetchImpl,
        conversation,
        req.url,
        req.headers,
        'Vertex AI',
        systemPrompt,
        tools,
        controller.signal,
        parameters,
        sink,
      );
    }
    if (agent.provider === 'anthropic') {
      return await callAnthropic(
        fetchImpl,
        conversation,
        agent.model.trim(),
        endpointUrl,
        apiKey!,
        systemPrompt,
        tools,
        agent.enablePromptCaching,
        controller.signal,
        parameters,
        sink,
      );
    }
    return await callOpenAiCompat(
      fetchImpl,
      conversation,
      agent.model.trim(),
      endpointUrl,
      apiKey,
      systemPrompt,
      tools,
      controller.signal,
      parameters,
      sink,
    );
  } catch (error) {
    if (controller.signal.aborted && !outerSignal.aborted)
      throw new Error('모델 응답 시간이 초과되었습니다. 사용량이 청구될 수 있습니다.');
    throw error;
  } finally {
    clearTimeout(idle);
    clearTimeout(timer);
    outerSignal.removeEventListener('abort', onOuterAbort);
  }
}
