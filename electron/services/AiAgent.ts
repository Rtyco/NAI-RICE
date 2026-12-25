import { createSign, randomUUID } from 'node:crypto';
import { sortTargetLinks } from '../../src/core/ai/agentLinks';
import {
  calculateTurnCost,
  calibrateBreakdown,
  effectiveContextLimit,
  estimateTextTokens,
  formatSessionMarkdown,
  resolveModelSpec,
  sumBreakdown,
} from '../../src/core/ai/agentMetrics';
import { buildAgentSystemPrompt } from '../../src/core/ai/agentPrompt';
import {
  buildVertexGenerateUrl,
  catalogModelsFor,
  parseVertexServiceAccountJson,
  requiresApiKey,
  validateAgentEndpointUrl,
  type VertexServiceAccount,
} from '../../src/core/ai/agentSecurity';
import { toAnthropicSchema, toGeminiSchema, toOpenAiSchema } from '../../src/core/ai/toolSchema';
import type {
  AgentAutoScope,
  AgentCacheStatus,
  AgentContextRefItem,
  AgentContextSummary,
  AgentCostSource,
  AgentCustomPricing,
  AgentMentionRef,
  AgentMessage,
  AgentModelListResult,
  AgentModelOption,
  AgentPendingPlan,
  AgentPlanQuestion,
  AgentPlanResponse,
  AgentPlanStage,
  AgentSessionMetrics,
  AgentSessionState,
  AgentSessionSummary,
  AgentSettings,
  AgentTargetLink,
  AgentTokenUsage,
  AgentToolStep,
  McpActivityEntry,
  McpActivityKind,
  McpSettings,
  RisuCardAttachment,
  ToolExecutionPolicy,
} from '../../src/core/ai/types';
import { formatRisuCardForAgent } from '../../src/core/importers/RisuCard';
import {
  AgentSessionStore,
  type PersistedAgentSession,
  type PersistedToolCall,
  type PersistedTurn,
} from './AgentSessionStore';
import type { AiKeyVault } from './AiKeyVault';
import type { AiTools, McpToolDefinition } from './AiTools';

const MAX_TOOL_RESULT_CHARS = 24_000;
const REQUEST_TIMEOUT_MS = 120_000;
const TEST_TIMEOUT_MS = 15_000;
const ANTHROPIC_CACHE_TTL_SEC = 300;
const IMAGE_TOKENS_ESTIMATE = 420;
const MAX_MODEL_META_CACHE = 200;
const MAX_RECENT_IMAGE_TURNS = 2;

export const ASK_PLAN_TOOL_DEFINITION: McpToolDefinition = {
  name: 'ask_plan',
  description:
    '작업 범위가 넓거나 여러 단계(캐릭터 시트 → 씬 모음·작업 → 생성 큐 → Risu 카드 초안)에 걸칠 때, 실행 전 사용자에게 목표 단계와 핵심 선택지를 한 번에 묻습니다. 사용자가 단계를 고르면 선택한 단계까지 중간 확인 없이 자동 실행할 수 있습니다.',
  inputSchema: {
    type: 'object',
    required: ['title', 'stages'],
    properties: {
      title: { type: 'string', description: '계획 카드 제목 (예: 루나 캐릭터 작업 범위 선택)' },
      stages: {
        type: 'array',
        minItems: 1,
        maxItems: 5,
        description: '사용자가 고를 목표 단계 목록 (최대 5개)',
        items: {
          type: 'object',
          required: ['id', 'label', 'scopes'],
          properties: {
            id: { type: 'string', description: '단계 식별자 (예: stage-1)' },
            label: { type: 'string', description: '단계 이름 (예: 캐릭터 + 씬 모음 + 작업 연결)' },
            summary: { type: 'string', description: '해당 단계에서 만들 항목 요약' },
            scopes: {
              type: 'array',
              items: { type: 'string', enum: ['read', 'write', 'generate', 'export'] },
              description: '이 단계를 자동 실행할 때 필요한 도구 범주',
            },
            recommended: { type: 'boolean', description: '권장 기본 단계 여부' },
          },
          additionalProperties: false,
        },
      },
      questions: {
        type: 'array',
        maxItems: 4,
        description: '필요할 때만 추가하는 짧은 객관식 질문 (0~3개 권장)',
        items: {
          type: 'object',
          required: ['id', 'label', 'options'],
          properties: {
            id: { type: 'string' },
            label: { type: 'string', description: '질문 제목 (예: 화풍 · 씬 개수)' },
            options: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'string' } },
            defaultOption: { type: 'string' },
            multi: { type: 'boolean', description: '복수 선택 허용 여부' },
          },
          additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

const VALID_AUTO_SCOPES = new Set<AgentAutoScope>(['read', 'write', 'generate', 'export']);

function parseAskPlanArgs(args: Record<string, unknown>): {
  title: string;
  stages: AgentPlanStage[];
  questions: AgentPlanQuestion[];
} {
  const title =
    typeof args.title === 'string' && args.title.trim() ? args.title.trim() : '작업 범위 선택';
  const rawStages = Array.isArray(args.stages) ? args.stages : [];
  const stages: AgentPlanStage[] = [];
  for (let idx = 0; idx < rawStages.length && stages.length < 5; idx += 1) {
    const item = rawStages[idx];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === 'string' ? rec.label.trim() : '';
    if (!label) continue;
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `stage-${idx + 1}`;
    const rawScopes = Array.isArray(rec.scopes) ? rec.scopes : ['read', 'write'];
    const scopes = rawScopes.filter(
      (s): s is AgentAutoScope =>
        typeof s === 'string' && VALID_AUTO_SCOPES.has(s as AgentAutoScope),
    );
    stages.push({
      id,
      label,
      ...(typeof rec.summary === 'string' && rec.summary.trim()
        ? { summary: rec.summary.trim() }
        : {}),
      scopes: scopes.length ? scopes : ['read', 'write'],
      ...(rec.recommended === true ? { recommended: true } : {}),
    });
  }
  if (!stages.length) {
    stages.push(
      {
        id: 'stage-write',
        label: '캐릭터 · 씬 · 작업 구성까지 준비',
        scopes: ['read', 'write'],
        recommended: true,
      },
      {
        id: 'stage-generate',
        label: '생성 큐 등록까지 진행',
        scopes: ['read', 'write', 'generate'],
      },
    );
  }

  const rawQuestions = Array.isArray(args.questions) ? args.questions : [];
  const questions: AgentPlanQuestion[] = [];
  for (let idx = 0; idx < rawQuestions.length && questions.length < 4; idx += 1) {
    const item = rawQuestions[idx];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === 'string' ? rec.label.trim() : '';
    const options = Array.isArray(rec.options)
      ? rec.options
          .filter((opt): opt is string => typeof opt === 'string' && Boolean(opt.trim()))
          .map((opt) => opt.trim())
          .slice(0, 6)
      : [];
    if (!label || options.length < 2) continue;
    questions.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `q-${idx + 1}`,
      label,
      options,
      ...(typeof rec.defaultOption === 'string' && options.includes(rec.defaultOption.trim())
        ? { defaultOption: rec.defaultOption.trim() }
        : {}),
      ...(rec.multi === true ? { multi: true } : {}),
    });
  }

  return { title, stages, questions };
}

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

type InternalToolCall = PersistedToolCall;
type InternalTurn = PersistedTurn;

type RawProviderUsage = {
  inputTokens: number;
  outputTokens: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  exactCostUsd?: number;
};

type ProviderResponse = {
  text: string;
  reasoningContent?: string;
  toolCalls: InternalToolCall[];
  usage: RawProviderUsage;
};

type FetchLike = typeof fetch;

export type AiAgentDeps = {
  tools: AiTools;
  vault: Pick<AiKeyVault, 'readProviderKey'>;
  getSettings: () => { agent: AgentSettings; mcp: McpSettings };
  /** 지정하면 대화 세션을 디스크에 자동 저장·복원한다. */
  sessionsDir?: string;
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

function extractStepTargets(
  toolName: string,
  args: Record<string, unknown>,
  activity: McpActivityEntry,
  data: unknown,
): { primary?: AgentTargetLink; extra?: AgentTargetLink[] } {
  const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined;
  const str = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined;

  if (toolName === 'upsert_character') {
    const id = str(obj?.characterId);
    const label = str(obj?.name) ?? str(args.name) ?? '캐릭터';
    return id ? { primary: { kind: 'character', id, label, action: '저장' } } : {};
  }
  if (toolName === 'upsert_emotion_set') {
    const id = str(obj?.emotionSetId);
    const label = str(obj?.name) ?? str(args.name) ?? '씬 모음';
    const primary: AgentTargetLink | undefined = id
      ? { kind: 'emotionSet', id, label, action: '저장' }
      : undefined;
    const extra: AgentTargetLink[] = [];
    if (activity.projectId) {
      extra.push({
        kind: 'project',
        id: activity.projectId,
        label: activity.projectName || activity.projectId,
        action: '씬 연결',
      });
    }
    return { primary, ...(extra.length ? { extra } : {}) };
  }
  if (toolName === 'upsert_piece_set') {
    const id = str(obj?.pieceSetId);
    const label = str(obj?.name) ?? str(args.name) ?? '조각 모음';
    return id ? { primary: { kind: 'pieceSet', id, label, action: '저장' } } : {};
  }
  if (toolName === 'upsert_folder_brief') {
    if (obj?.cleared === true) return {};
    const folder = str(obj?.folder) ?? str(args.folder);
    return folder
      ? { primary: { kind: 'folderBrief', id: folder, label: folder, action: '시리즈 시트' } }
      : {};
  }
  if (toolName === 'get_open_risu_card') {
    if (obj?.open !== true) return {};
    const fields =
      obj.fields && typeof obj.fields === 'object'
        ? (obj.fields as Record<string, unknown>)
        : undefined;
    const label = str(fields?.name) ?? str(obj.sourceName) ?? 'Risu 카드';
    return { primary: { kind: 'risu', id: 'open', label } };
  }
  if (toolName === 'update_open_risu_card') {
    const label = str(obj?.name) ?? 'Risu 카드';
    return { primary: { kind: 'risu', id: 'open', label, action: '수정' } };
  }
  if (toolName === 'add_risu_asset') {
    const label = str(obj?.cardName) ?? 'Risu 카드';
    return { primary: { kind: 'risu', id: 'open', label, action: '에셋 추가' } };
  }
  if (toolName === 'build_risu_card_from_sheet') {
    const label = str(obj?.cardName) ?? 'Risu 카드';
    return { primary: { kind: 'risu', id: 'open', label, action: '카드 생성' } };
  }

  const projectId = activity.projectId ?? str(obj?.projectId) ?? str(obj?.id);
  if (projectId) {
    const label =
      activity.projectName ??
      str(obj?.projectName) ??
      str(obj?.name) ??
      str(args.name) ??
      projectId;
    const actionMap: Record<string, string | undefined> = {
      create_project: '새 작업',
      update_project: '수정',
      set_favorite: '대표 지정',
      enqueue_scenes: '큐 등록',
      export_project: '내보내기',
      import_scene_result: '이미지 등록',
    };
    return {
      primary: {
        kind: 'project',
        id: projectId,
        label,
        ...(actionMap[toolName] ? { action: actionMap[toolName] } : {}),
      },
    };
  }
  return {};
}

function extractToolRef(
  toolName: string,
  args: Record<string, unknown>,
  activity: McpActivityEntry,
  data: unknown,
  payloadText: string,
): AgentContextRefItem | undefined {
  const approxTokens = estimateTextTokens(payloadText);
  if (activity.projectId || activity.projectName) {
    return {
      key: `tool:project:${activity.projectId ?? activity.projectName}`,
      source: 'tool',
      targetKind: 'project',
      targetId: activity.projectId,
      label: activity.projectName || activity.projectId || '작업',
      detail: toolName,
      approxTokens,
    };
  }
  if (
    toolName === 'get_open_risu_card' ||
    toolName === 'update_open_risu_card' ||
    toolName === 'add_risu_asset' ||
    toolName === 'build_risu_card_from_sheet'
  ) {
    const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined;
    const cardName =
      (typeof obj?.cardName === 'string' && obj.cardName) ||
      (typeof obj?.name === 'string' && obj.name) ||
      '열린 Risu 카드';
    return {
      key: `tool:risu:${cardName}`,
      source: 'tool',
      targetKind: 'risu',
      label: cardName,
      detail: toolName,
      approxTokens,
    };
  }
  if (toolName === 'upsert_character') {
    const name = typeof args.name === 'string' ? args.name : '캐릭터';
    const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined;
    const id = typeof obj?.characterId === 'string' ? obj.characterId : undefined;
    return {
      key: `tool:character:${id ?? name}`,
      source: 'tool',
      targetKind: 'character',
      targetId: id,
      label: name,
      detail: toolName,
      approxTokens,
    };
  }
  if (toolName === 'upsert_emotion_set') {
    const name = typeof args.name === 'string' ? args.name : '씬 모음';
    const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined;
    const id = typeof obj?.emotionSetId === 'string' ? obj.emotionSetId : undefined;
    return {
      key: `tool:emotionSet:${id ?? name}`,
      source: 'tool',
      targetKind: 'emotionSet',
      targetId: id,
      label: name,
      detail: toolName,
      approxTokens,
    };
  }
  if (toolName === 'upsert_piece_set') {
    const name = typeof args.name === 'string' ? args.name : '프롬프트 조각';
    const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined;
    const id = typeof obj?.pieceSetId === 'string' ? obj.pieceSetId : undefined;
    return {
      key: `tool:pieceSet:${id ?? name}`,
      source: 'tool',
      targetKind: 'pieceSet',
      targetId: id,
      label: name,
      detail: toolName,
      approxTokens,
    };
  }
  if (toolName === 'upsert_folder_brief') {
    const folder = typeof args.folder === 'string' ? args.folder : '시리즈';
    return {
      key: `tool:folderBrief:${folder}`,
      source: 'tool',
      targetKind: 'folderBrief',
      targetId: folder,
      label: `${folder} (시리즈 시트)`,
      detail: toolName,
      approxTokens,
    };
  }
  if (toolName === 'list_library') {
    const section = typeof args.section === 'string' && args.section ? args.section : '전체';
    return {
      key: `tool:list_library:${section}`,
      source: 'tool',
      label: `라이브러리 (${section})`,
      detail: toolName,
      approxTokens,
    };
  }
  if (toolName === 'list_projects') {
    return {
      key: 'tool:list_projects',
      source: 'tool',
      label: '작업 목록',
      detail: toolName,
      approxTokens,
    };
  }
  return undefined;
}

function buildUserTurnRefs(input: {
  includeContext: boolean;
  context?: AgentContextSummary;
  card?: RisuCardAttachment;
  mentions?: AgentMentionRef[];
  mentionContext?: string;
}): AgentContextRefItem[] {
  const refs: AgentContextRefItem[] = [];
  if (input.includeContext && input.context) {
    const ctx = input.context;
    if (ctx.projectId || ctx.projectName) {
      refs.push({
        key: `screen:project:${ctx.projectId ?? ctx.projectName}`,
        source: 'screen',
        targetKind: 'project',
        targetId: ctx.projectId,
        label: ctx.emotionName
          ? `${ctx.projectName || '작업'} › ${ctx.emotionName}`
          : ctx.projectName || '현재 작업',
        detail: '화면 참고',
        approxTokens: 40,
      });
    } else if (ctx.librarySection && ctx.libraryItemName) {
      refs.push({
        key: `screen:lib:${ctx.librarySection}:${ctx.libraryItemName}`,
        source: 'screen',
        label: ctx.libraryItemName,
        detail: '화면 참고',
        approxTokens: 35,
      });
    }
  }
  if (input.card) {
    const cardText = formatRisuCardForAgent(input.card);
    refs.push({
      key: `card:${input.card.name}:${input.card.sourceName}`,
      source: 'card',
      label: input.card.name,
      detail: input.card.sourceName,
      approxTokens: estimateTextTokens(cardText),
    });
  }
  if (input.mentions?.length) {
    const perMention = input.mentionContext
      ? Math.max(20, Math.round(estimateTextTokens(input.mentionContext) / input.mentions.length))
      : 60;
    for (const m of input.mentions) {
      refs.push({
        key: `mention:${m.kind}:${m.id}`,
        source: 'mention',
        targetKind: m.kind,
        targetId: m.id,
        label: m.label,
        detail: '@멘션',
        approxTokens: perMention,
      });
    }
  }
  return refs;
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

function parsePerTokenUsd(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value * 1_000_000;
  }
  if (typeof value === 'string' && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num) && num >= 0) return num * 1_000_000;
  }
  return undefined;
}

function deriveSessionTitle(text: string, cardName?: string): string {
  const base = text.replace(/\s+/g, ' ').trim() || cardName?.trim() || '새 대화';
  return base.length > 36 ? `${base.slice(0, 36)}…` : base;
}

function toMessageUsage(
  raw: RawProviderUsage,
  cost: { costUsd: number; cacheSavingsUsd: number; source: AgentCostSource },
): AgentTokenUsage {
  const out: AgentTokenUsage = {
    inputTokens: raw.inputTokens,
    outputTokens: raw.outputTokens,
  };
  if (raw.cacheReadTokens > 0) out.cacheReadTokens = raw.cacheReadTokens;
  if (raw.cacheWriteTokens > 0) out.cacheWriteTokens = raw.cacheWriteTokens;
  if (raw.cacheReadTokens > 0 || raw.cacheWriteTokens > 0) {
    out.uncachedInputTokens = raw.uncachedInputTokens;
  }
  if (raw.reasoningTokens > 0) out.reasoningTokens = raw.reasoningTokens;
  if (cost.costUsd > 0) out.costUsd = cost.costUsd;
  if (cost.cacheSavingsUsd > 0) out.cacheSavingsUsd = cost.cacheSavingsUsd;
  if (cost.source !== 'local' && cost.source !== 'unknown') out.costSource = cost.source;
  return out;
}

function addTotalUsage(total: AgentTokenUsage, raw: RawProviderUsage): AgentTokenUsage {
  const next: AgentTokenUsage = {
    inputTokens: total.inputTokens + raw.inputTokens,
    outputTokens: total.outputTokens + raw.outputTokens,
  };
  const cacheRead = (total.cacheReadTokens ?? 0) + raw.cacheReadTokens;
  const cacheWrite = (total.cacheWriteTokens ?? 0) + raw.cacheWriteTokens;
  const reasoning = (total.reasoningTokens ?? 0) + raw.reasoningTokens;
  if (cacheRead > 0) next.cacheReadTokens = cacheRead;
  if (cacheWrite > 0) next.cacheWriteTokens = cacheWrite;
  if (reasoning > 0) next.reasoningTokens = reasoning;
  return next;
}

export class AiAgentService {
  private readonly fetchImpl: FetchLike;
  private readonly sessionStore?: AgentSessionStore;
  private readonly modelMetaCache = new Map<
    string,
    { contextWindow?: number; pricing?: AgentCustomPricing }
  >();
  private sessionId: string = randomUUID();
  private sessionTitle = '새 대화';
  private sessionCreatedAt = new Date().toISOString();
  private sessionProjectId?: string;
  private sessionProjectName?: string;
  private conversation: InternalTurn[] = [];
  private state: AgentSessionState = {
    sessionId: this.sessionId,
    sessionTitle: this.sessionTitle,
    messages: [],
    running: false,
    stepCount: 0,
    maxSteps: 10,
    totalUsage: { inputTokens: 0, outputTokens: 0 },
    conversationTurns: 0,
    estimatedChars: 0,
    compactedCount: 0,
  };
  private totalCostUsd = 0;
  private totalCacheSavingsUsd = 0;
  private totalCacheReadTokens = 0;
  private totalCacheWriteTokens = 0;
  private totalUncachedTokens = 0;
  private lastPromptTokens?: number;
  private lastTurnCostUsd = 0;
  private lastCostSource: AgentCostSource = 'unknown';
  private lastCacheReadTokens = 0;
  private lastCacheWriteTokens = 0;
  private lastUncachedTokens = 0;
  private lastCacheEventAt?: string;

  private abortController?: AbortController;
  private pendingResolver?: {
    stepId: string;
    resolve: (approved: boolean) => void;
  };
  private pendingPlanResolver?: {
    planId: string;
    resolve: (response: AgentPlanResponse) => void;
  };
  private cacheModelMeta(
    id: string,
    meta: { contextWindow?: number; pricing?: AgentCustomPricing },
  ): void {
    this.modelMetaCache.delete(id);
    this.modelMetaCache.set(id, meta);
    while (this.modelMetaCache.size > MAX_MODEL_META_CACHE) {
      const oldest = this.modelMetaCache.keys().next().value;
      if (oldest === undefined) break;
      this.modelMetaCache.delete(oldest);
    }
  }

  /** 오래된 턴의 인라인 base64 이미지를 RAM에서 정리해 힙·전송 페이로드 비대화를 막는다. */
  private trimOldConversationImages(): void {
    let kept = 0;
    for (let i = this.conversation.length - 1; i >= 0; i -= 1) {
      const turn = this.conversation[i];
      if (turn.role !== 'user' || !turn.images?.length) continue;
      kept += 1;
      if (kept > MAX_RECENT_IMAGE_TURNS) {
        const count = turn.images.length;
        const note = `[이전 이미지 ${count}장은 메모리 절약을 위해 정리됨]`;
        this.conversation[i] = {
          ...turn,
          text: turn.text.includes(note) ? turn.text : `${turn.text}\n${note}`.trim(),
          images: undefined,
        };
      }
    }
  }

  private vertexTokenCache?: {
    clientEmail: string;
    accessToken: string;
    expiresAt: number;
  };

  constructor(private readonly deps: AiAgentDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    if (deps.sessionsDir) {
      this.sessionStore = new AgentSessionStore(deps.sessionsDir);
    }
  }

  async initialize(): Promise<void> {
    if (!this.sessionStore) return;
    await this.sessionStore.initialize();
    const activeId = this.sessionStore.getActiveId();
    if (!activeId) return;
    const loaded = await this.sessionStore.load(activeId);
    if (loaded) this.applyLoadedSession(loaded);
  }

  clearVertexTokenCache(): void {
    this.vertexTokenCache = undefined;
  }

  private applyLoadedSession(session: PersistedAgentSession): void {
    this.sessionId = session.id;
    this.sessionTitle = session.title;
    this.sessionCreatedAt = session.createdAt;
    this.sessionProjectId = session.projectId;
    this.sessionProjectName = session.projectName;
    this.conversation = structuredClone(session.conversation);
    this.totalCostUsd = session.totalCostUsd;
    this.totalCacheSavingsUsd = session.totalCacheSavingsUsd;
    this.totalCacheReadTokens = session.totalCacheReadTokens;
    this.totalCacheWriteTokens = session.totalCacheWriteTokens;
    this.totalUncachedTokens = session.totalUncachedTokens;
    this.lastPromptTokens = session.lastPromptTokens;
    this.lastTurnCostUsd = session.lastTurnCostUsd ?? 0;
    this.lastCacheReadTokens = session.lastCacheReadTokens ?? 0;
    this.lastCacheWriteTokens = session.lastCacheWriteTokens ?? 0;
    this.lastUncachedTokens = session.lastUncachedTokens ?? 0;
    this.lastCacheEventAt = session.lastCacheEventAt;
    this.state = {
      sessionId: session.id,
      sessionTitle: session.title,
      messages: structuredClone(session.messages),
      running: false,
      stepCount: 0,
      maxSteps: this.deps.getSettings().agent.maxSteps,
      totalUsage: structuredClone(session.totalUsage),
      conversationTurns: this.conversation.length,
      estimatedChars: this.measureConversationChars(),
      compactedCount: session.compactedCount,
    };
    this.refreshStateMetadata();
  }

  private toPersistedSession(): PersistedAgentSession {
    const { agent } = this.deps.getSettings();
    const activeRefs = this.computeActiveReferences();
    return {
      schemaVersion: 1,
      id: this.sessionId,
      title: this.sessionTitle,
      createdAt: this.sessionCreatedAt,
      updatedAt: new Date().toISOString(),
      model: agent.model,
      ...(this.sessionProjectId ? { projectId: this.sessionProjectId } : {}),
      ...(this.sessionProjectName ? { projectName: this.sessionProjectName } : {}),
      refCount: activeRefs.length,
      messages: structuredClone(this.state.messages),
      conversation: structuredClone(this.conversation),
      totalUsage: structuredClone(this.state.totalUsage),
      totalCostUsd: this.totalCostUsd,
      totalCacheSavingsUsd: this.totalCacheSavingsUsd,
      totalCacheReadTokens: this.totalCacheReadTokens,
      totalCacheWriteTokens: this.totalCacheWriteTokens,
      totalUncachedTokens: this.totalUncachedTokens,
      lastPromptTokens: this.lastPromptTokens,
      lastTurnCostUsd: this.lastTurnCostUsd,
      lastCacheReadTokens: this.lastCacheReadTokens,
      lastCacheWriteTokens: this.lastCacheWriteTokens,
      lastUncachedTokens: this.lastUncachedTokens,
      lastCacheEventAt: this.lastCacheEventAt,
      compactedCount: this.state.compactedCount ?? 0,
    };
  }

  private async persistCurrent(force = false): Promise<void> {
    if (!this.sessionStore) return;
    if (!force && this.state.messages.length === 0 && !this.sessionStore.has(this.sessionId))
      return;
    await this.sessionStore.save(this.toPersistedSession(), true).catch(() => undefined);
  }

  private computeActiveReferences(): AgentContextRefItem[] {
    const byKey = new Map<string, AgentContextRefItem>();
    for (const turn of this.conversation) {
      if (turn.role === 'user' && turn.refs?.length) {
        for (const ref of turn.refs) {
          const prev = byKey.get(ref.key);
          byKey.set(ref.key, {
            ...ref,
            approxTokens: (prev?.approxTokens ?? 0) + (ref.approxTokens ?? 0),
          });
        }
      } else if (turn.role === 'tool' && turn.ref) {
        const prev = byKey.get(turn.ref.key);
        byKey.set(turn.ref.key, {
          ...turn.ref,
          approxTokens: (prev?.approxTokens ?? 0) + (turn.ref.approxTokens ?? 0),
        });
      }
    }
    return [...byKey.values()];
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

  private computeMetrics(): AgentSessionMetrics {
    const { agent } = this.deps.getSettings();
    const systemPrompt = buildAgentSystemPrompt(agent);
    const definitions = this.deps.tools.definitions();
    const liveMeta = this.modelMetaCache.get(agent.model.trim());
    const spec = resolveModelSpec({
      provider: agent.provider,
      baseUrl: agent.baseUrl,
      model: agent.model,
      customPricing: agent.customPricing,
      liveMetadata: liveMeta,
    });
    const { limit, source: limitSource } = effectiveContextLimit(agent, spec);

    const raw = {
      system: estimateTextTokens(systemPrompt),
      tools: estimateTextTokens(JSON.stringify(definitions)),
      user: 0,
      attachments: 0,
      assistant: 0,
      toolResults: 0,
      images: 0,
    };

    for (const turn of this.conversation) {
      if (turn.role === 'user') {
        if (turn.prefixBlocks) {
          raw.attachments += estimateTextTokens(turn.prefixBlocks);
          const userPart = turn.text.slice(turn.prefixBlocks.length).trim();
          raw.user += estimateTextTokens(userPart);
        } else if (turn.userTextChars !== undefined) {
          const totalTok = estimateTextTokens(turn.text);
          const ratio =
            turn.text.length > 0 ? Math.min(1, turn.userTextChars / turn.text.length) : 1;
          const userTok = Math.round(totalTok * ratio);
          raw.user += userTok;
          raw.attachments += Math.max(0, totalTok - userTok);
        } else {
          raw.user += estimateTextTokens(turn.text);
        }
        if (turn.images?.length) {
          raw.images += turn.images.length * IMAGE_TOKENS_ESTIMATE;
        }
      } else if (turn.role === 'assistant') {
        raw.assistant += estimateTextTokens(turn.text);
        for (const call of turn.toolCalls ?? []) {
          raw.assistant += estimateTextTokens(`${call.name}(${JSON.stringify(call.args)})`);
        }
      } else {
        raw.toolResults += estimateTextTokens(turn.content);
      }
    }

    const breakdown = calibrateBreakdown(raw, this.lastPromptTokens);
    const currentContextTokens = sumBreakdown(breakdown);
    const usageRatio = limit > 0 ? Math.min(1.5, currentContextTokens / limit) : 0;

    const lastInputSum =
      this.lastCacheReadTokens + this.lastCacheWriteTokens + this.lastUncachedTokens;
    const lastHitRate = lastInputSum > 0 ? this.lastCacheReadTokens / lastInputSum : 0;

    let cacheStatus: AgentCacheStatus = 'miss';
    let ttlSeconds: number | undefined;
    if (spec.isLocal) {
      cacheStatus = 'local';
    } else if (!agent.enablePromptCaching) {
      cacheStatus = 'disabled';
    } else if (this.lastCacheReadTokens > 0 || this.lastCacheWriteTokens > 0) {
      if (agent.provider === 'anthropic' && this.lastCacheEventAt) {
        const elapsedSec = Math.floor((Date.now() - Date.parse(this.lastCacheEventAt)) / 1000);
        const remaining = Math.max(0, ANTHROPIC_CACHE_TTL_SEC - elapsedSec);
        ttlSeconds = remaining;
        cacheStatus = remaining === 0 ? 'expired' : this.lastCacheReadTokens > 0 ? 'hit' : 'write';
      } else {
        cacheStatus = this.lastCacheReadTokens > 0 ? 'hit' : 'write';
      }
    }

    const costSource: AgentCostSource =
      this.lastCostSource === 'exact' ? 'exact' : spec.isLocal ? 'local' : spec.pricingSource;
    const alertLimitUsd = Math.max(0, agent.costAlertUsd ?? 0);
    const alertExceeded = alertLimitUsd > 0 && this.totalCostUsd >= alertLimitUsd;
    const autoCompactSuggested =
      this.conversation.length >= 2 && usageRatio >= (agent.autoCompactPercent || 85) / 100;

    return {
      contextWindow: limit,
      modelContextWindow: spec.contextWindow,
      contextLimitSource: limitSource,
      currentContextTokens,
      usageRatio,
      breakdown,
      cache: {
        status: cacheStatus,
        lastHitRate,
        lastReadTokens: this.lastCacheReadTokens,
        lastWriteTokens: this.lastCacheWriteTokens,
        lastUncachedTokens: this.lastUncachedTokens,
        totalReadTokens: this.totalCacheReadTokens,
        totalWriteTokens: this.totalCacheWriteTokens,
        totalUncachedTokens: this.totalUncachedTokens,
        totalSavingsUsd: this.totalCacheSavingsUsd,
        lastCacheEventAt: this.lastCacheEventAt,
        ttlSeconds,
      },
      cost: {
        totalUsd: this.totalCostUsd,
        lastTurnUsd: this.lastTurnCostUsd,
        savingsUsd: this.totalCacheSavingsUsd,
        source: costSource,
        pricing: spec.pricing,
        alertLimitUsd,
        alertExceeded,
      },
      autoCompactSuggested,
    };
  }

  private refreshStateMetadata(): void {
    this.state.sessionId = this.sessionId;
    this.state.sessionTitle = this.sessionTitle;
    this.state.projectId = this.sessionProjectId;
    this.state.projectName = this.sessionProjectName;
    this.state.activeReferences = this.computeActiveReferences();
    this.state.conversationTurns = this.conversation.length;
    this.state.estimatedChars = this.measureConversationChars();
    this.state.metrics = this.computeMetrics();
  }

  getState(): AgentSessionState {
    this.refreshStateMetadata();
    return structuredClone(this.state);
  }

  refreshMetrics(): void {
    if (this.state.running) return;
    this.emit();
  }

  async listSessions(): Promise<AgentSessionSummary[]> {
    if (!this.sessionStore) {
      return [
        {
          id: this.sessionId,
          title: this.sessionTitle,
          createdAt: this.sessionCreatedAt,
          updatedAt: new Date().toISOString(),
          messageCount: this.state.messages.length,
          model: this.deps.getSettings().agent.model,
          ...(this.sessionProjectId ? { projectId: this.sessionProjectId } : {}),
          ...(this.sessionProjectName ? { projectName: this.sessionProjectName } : {}),
          refCount: this.computeActiveReferences().length,
          totalCostUsd: this.totalCostUsd,
          totalTokens: this.state.totalUsage.inputTokens + this.state.totalUsage.outputTokens,
          active: true,
        },
      ];
    }
    await this.sessionStore.initialize();
    return this.sessionStore.list(this.sessionId);
  }

  async switchSession(id: string): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 대화를 전환할 수 없습니다.');
    }
    if (!this.sessionStore) throw new Error('대화 기록 저장소가 비활성화되어 있습니다.');
    await this.persistCurrent();
    const target = await this.sessionStore.load(id);
    if (!target) throw new Error('선택한 대화 기록을 찾을 수 없습니다.');
    this.applyLoadedSession(target);
    await this.sessionStore.setActiveId(id);
    this.emit();
    return this.getState();
  }

  async renameSession(id: string, title: string): Promise<AgentSessionSummary[]> {
    const clean = title.trim().slice(0, 80);
    if (!clean) throw new Error('대화 이름을 입력하십시오.');
    if (id === this.sessionId) {
      this.sessionTitle = clean;
      this.emit();
    }
    if (this.sessionStore) {
      await this.sessionStore.rename(id, clean);
    }
    return this.listSessions();
  }

  async deleteSession(
    id: string,
  ): Promise<{ state: AgentSessionState; sessions: AgentSessionSummary[] }> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 대화를 삭제할 수 없습니다.');
    }
    if (this.sessionStore) {
      await this.sessionStore.delete(id);
    }
    if (id === this.sessionId) {
      const nextId = this.sessionStore?.getActiveId();
      const loaded = nextId && this.sessionStore ? await this.sessionStore.load(nextId) : null;
      if (loaded) {
        this.applyLoadedSession(loaded);
        this.emit();
      } else {
        this.resetInMemory();
        this.emit();
      }
    }
    return { state: this.getState(), sessions: await this.listSessions() };
  }

  exportMarkdown(): string {
    const { agent } = this.deps.getSettings();
    return formatSessionMarkdown({
      title: this.sessionTitle,
      model: agent.model,
      state: this.getState(),
    });
  }

  private emit(): void {
    this.refreshStateMetadata();
    this.deps.onStateChanged?.(structuredClone(this.state));
  }

  stop(): void {
    this.abortController?.abort();
    if (this.pendingResolver) {
      const resolver = this.pendingResolver;
      this.pendingResolver = undefined;
      resolver.resolve(false);
    }
    if (this.pendingPlanResolver) {
      const resolver = this.pendingPlanResolver;
      this.pendingPlanResolver = undefined;
      resolver.resolve({ planId: resolver.planId, cancelled: true });
    }
    this.state.running = false;
    this.state.pendingApproval = undefined;
    this.state.pendingPlan = undefined;
    this.state.activePlan = undefined;
    this.emit();
  }

  async createSession(input?: {
    title?: string;
    projectId?: string;
    projectName?: string;
  }): Promise<{ state: AgentSessionState; sessions: AgentSessionSummary[] }> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 새 대화를 만들 수 없습니다.');
    }
    await this.persistCurrent();
    const existingList = await this.listSessions();
    const defaultTitle = input?.title?.trim()
      ? input.title.trim().slice(0, 80)
      : input?.projectName?.trim()
        ? `${input.projectName.trim()} 대화 ${existingList.filter((s) => s.projectId === input.projectId).length + 1}`
        : `새 대화 ${existingList.length + 1}`;
    this.resetInMemory();
    this.sessionTitle = defaultTitle.slice(0, 80);
    this.sessionProjectId = input?.projectId || undefined;
    this.sessionProjectName = input?.projectName || undefined;
    this.emit();
    await this.persistCurrent(true);
    return { state: this.getState(), sessions: await this.listSessions() };
  }

  async linkSessionProject(input: {
    sessionId?: string;
    projectId?: string;
    projectName?: string;
  }): Promise<{ state: AgentSessionState; sessions: AgentSessionSummary[] }> {
    const targetId = input.sessionId || this.sessionId;
    const projectId = input.projectId?.trim() || undefined;
    const projectName = projectId ? input.projectName?.trim() || undefined : undefined;
    if (targetId === this.sessionId) {
      this.sessionProjectId = projectId;
      this.sessionProjectName = projectName;
      this.emit();
      await this.persistCurrent(true);
    } else if (this.sessionStore) {
      await this.sessionStore.updateProjectLink(targetId, projectId, projectName);
    }
    return { state: this.getState(), sessions: await this.listSessions() };
  }

  private resetInMemory(): void {
    this.sessionId = randomUUID();
    this.sessionTitle = '새 대화';
    this.sessionCreatedAt = new Date().toISOString();
    this.sessionProjectId = undefined;
    this.sessionProjectName = undefined;
    this.conversation = [];
    this.totalCostUsd = 0;
    this.totalCacheSavingsUsd = 0;
    this.totalCacheReadTokens = 0;
    this.totalCacheWriteTokens = 0;
    this.totalUncachedTokens = 0;
    this.lastPromptTokens = undefined;
    this.lastTurnCostUsd = 0;
    this.lastCostSource = 'unknown';
    this.lastCacheReadTokens = 0;
    this.lastCacheWriteTokens = 0;
    this.lastUncachedTokens = 0;
    this.lastCacheEventAt = undefined;
    this.state = {
      sessionId: this.sessionId,
      sessionTitle: this.sessionTitle,
      messages: [],
      running: false,
      stepCount: 0,
      maxSteps: this.deps.getSettings().agent.maxSteps,
      totalUsage: { inputTokens: 0, outputTokens: 0 },
      conversationTurns: 0,
      estimatedChars: 0,
      compactedCount: 0,
    };
  }

  reset(): AgentSessionState {
    const hadMessages = this.state.messages.length > 0;
    this.stop();
    if (hadMessages) {
      void this.persistCurrent();
    }
    this.resetInMemory();
    if (this.sessionStore) {
      void this.sessionStore.setActiveId(undefined).catch(() => undefined);
    }
    this.emit();
    return this.getState();
  }

  private recordTurnUsage(raw: RawProviderUsage): AgentTokenUsage {
    const { agent } = this.deps.getSettings();
    const spec = resolveModelSpec({
      provider: agent.provider,
      baseUrl: agent.baseUrl,
      model: agent.model,
      customPricing: agent.customPricing,
      liveMetadata: this.modelMetaCache.get(agent.model.trim()),
    });
    const cost = calculateTurnCost(
      {
        inputTokens: raw.inputTokens,
        outputTokens: raw.outputTokens,
        uncachedInputTokens: raw.uncachedInputTokens,
        cacheReadTokens: raw.cacheReadTokens,
        cacheWriteTokens: raw.cacheWriteTokens,
        reasoningTokens: raw.reasoningTokens,
      },
      spec,
      raw.exactCostUsd,
    );

    this.state.totalUsage = addTotalUsage(this.state.totalUsage, raw);
    this.totalCostUsd += cost.costUsd;
    this.totalCacheSavingsUsd += cost.cacheSavingsUsd;
    this.totalCacheReadTokens += raw.cacheReadTokens;
    this.totalCacheWriteTokens += raw.cacheWriteTokens;
    this.totalUncachedTokens += raw.uncachedInputTokens;

    if (raw.inputTokens > 0) this.lastPromptTokens = raw.inputTokens;
    this.lastTurnCostUsd = cost.costUsd;
    this.lastCostSource = cost.source;
    this.lastCacheReadTokens = raw.cacheReadTokens;
    this.lastCacheWriteTokens = raw.cacheWriteTokens;
    this.lastUncachedTokens = raw.uncachedInputTokens;
    if (raw.cacheReadTokens > 0 || raw.cacheWriteTokens > 0) {
      this.lastCacheEventAt = new Date().toISOString();
    }
    return toMessageUsage(raw, cost);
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

    this.state.running = true;
    this.state.stepCount = 1;
    this.state.maxSteps = 1;
    this.state.lastError = undefined;
    this.state.pendingApproval = undefined;
    this.emit();

    const controller = new AbortController();
    this.abortController = controller;
    try {
      await this.runCompactPass(agent, endpoint.url, apiKey, controller.signal, focus);
    } finally {
      if (this.abortController === controller) this.abortController = undefined;
      this.state.running = false;
      this.state.pendingApproval = undefined;
      this.emit();
      await this.persistCurrent();
    }
    return this.getState();
  }

  private async runCompactPass(
    agent: AgentSettings,
    endpointUrl: string,
    apiKey: string | undefined,
    signal: AbortSignal,
    focus?: string,
    automatic = false,
  ): Promise<boolean> {
    const beforeTurns = this.conversation.length;
    const beforeChars = this.measureConversationChars();
    const focusLine = focus?.trim()
      ? `\n\n특히 다음 항목을 우선 보존하십시오: ${focus.trim()}`
      : '';
    const compactPrompt = `위 대화 전체를 이어서 작업할 수 있게 핵심 요약으로 압축하십시오.${focusLine}`;

    const savedConversation = this.conversation;
    this.conversation = [...savedConversation, { role: 'user', text: compactPrompt }];

    try {
      const reply = await this.callProvider(
        agent,
        endpointUrl,
        apiKey,
        [],
        signal,
        COMPACT_SYSTEM_PROMPT,
      );
      if (signal.aborted) {
        this.conversation = savedConversation;
        return false;
      }

      const summary = reply.text.trim();
      if (!summary) {
        this.conversation = savedConversation;
        throw new Error('압축 요약을 생성하지 못했습니다.');
      }

      const sysMsgId = randomUUID();
      // 다음 요청에서 Gemini/Anthropic의 role 교차 규칙을 지키기 위해 user → assistant 쌍으로 보관한다.
      this.conversation = [
        { role: 'user', messageId: sysMsgId, text: `[이전 대화 압축 요약]\n${summary}` },
        {
          role: 'assistant',
          messageId: sysMsgId,
          text: '이전 대화 요약을 확인했습니다. 이어서 진행하겠습니다.',
        },
      ];
      for (const prev of this.state.messages) {
        prev.compacted = true;
      }
      const afterChars = this.measureConversationChars();
      const usage = this.recordTurnUsage(reply.usage);
      // 압축 직후 컨텍스트 크기가 줄었으므로 다음 실측 전까지 새 추정치로 표시한다.
      this.lastPromptTokens = undefined;
      this.state.compactedCount = (this.state.compactedCount ?? 0) + 1;
      this.state.messages.push({
        id: sysMsgId,
        role: 'system',
        text: `${automatic ? '컨텍스트 임계치 도달로 대화를 자동 압축했습니다' : '대화를 압축했습니다'} (${beforeTurns}턴 · 약 ${beforeChars.toLocaleString()}자 → 약 ${afterChars.toLocaleString()}자).\n\n${summary}`,
        timestamp: new Date().toISOString(),
        ...(usage.inputTokens || usage.outputTokens ? { usage } : {}),
      });
      return true;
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
      return false;
    }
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
    if (changed) {
      this.emit();
      void this.persistCurrent();
    }
  }

  private async undoStepsInMessages(messages: AgentMessage[]): Promise<number> {
    const ids: string[] = [];
    for (const msg of messages) {
      for (const step of msg.steps ?? []) {
        if (step.undoable && !step.undone && step.activityId) {
          ids.push(step.activityId);
        }
      }
    }
    let undoneCount = 0;
    for (let i = ids.length - 1; i >= 0; i -= 1) {
      try {
        await this.deps.tools.undoActivity(ids[i]);
        this.markActivityUndone(ids[i]);
        undoneCount += 1;
      } catch {
        // 이미 취소되었거나 스택 밖인 항목은 건너뛴다.
      }
    }
    return undoneCount;
  }

  private findFirstTurnIndex(messageId: string): number {
    return this.conversation.findIndex((turn) => turn.messageId === messageId);
  }

  private findLastTurnIndex(messageId: string): number {
    for (let i = this.conversation.length - 1; i >= 0; i -= 1) {
      if (this.conversation[i].messageId === messageId) return i;
    }
    return -1;
  }

  async editAssistantMessage(input: {
    messageId: string;
    text: string;
  }): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 메시지를 수정할 수 없습니다.');
    }
    const msg = this.state.messages.find((item) => item.id === input.messageId);
    if (!msg || msg.role !== 'assistant') {
      throw new Error('수정할 AI 응답 메시지를 찾을 수 없습니다.');
    }
    if (msg.compacted) {
      throw new Error('이미 압축된 이전 메시지는 수정할 수 없습니다.');
    }
    const nextText = input.text.trim();
    if (!nextText && !msg.steps?.length) {
      throw new Error('메시지 내용을 입력하십시오.');
    }
    const turn = this.conversation.find(
      (item) => item.role === 'assistant' && item.messageId === msg.id,
    );
    if (!turn || turn.role !== 'assistant') {
      throw new Error('현재 컨텍스트에 없는 메시지는 수정할 수 없습니다.');
    }
    msg.text = nextText;
    msg.edited = true;
    turn.text = nextText;
    this.lastPromptTokens = undefined;
    this.emit();
    await this.persistCurrent();
    return this.getState();
  }

  async editUserMessage(input: {
    messageId: string;
    text: string;
    undoActivities?: boolean;
  }): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 메시지를 수정할 수 없습니다.');
    }
    const nextText = input.text.trim();
    if (!nextText) throw new Error('메시지 내용을 입력하십시오.');

    const msgIdx = this.state.messages.findIndex((item) => item.id === input.messageId);
    if (msgIdx === -1 || this.state.messages[msgIdx].role !== 'user') {
      throw new Error('수정할 사용자 메시지를 찾을 수 없습니다.');
    }
    const targetMsg = this.state.messages[msgIdx];
    if (targetMsg.compacted) {
      throw new Error('이미 압축된 이전 메시지는 수정할 수 없습니다.');
    }
    const convIdx = this.findFirstTurnIndex(targetMsg.id);
    if (convIdx === -1) {
      throw new Error('현재 컨텍스트에 없는 메시지는 수정할 수 없습니다.');
    }

    const originalTurn = this.conversation[convIdx];
    const preservedPrefix = originalTurn.role === 'user' ? originalTurn.prefixBlocks : undefined;
    const preservedRefs = originalTurn.role === 'user' ? originalTurn.refs : undefined;

    if (input.undoActivities) {
      await this.undoStepsInMessages(this.state.messages.slice(msgIdx));
    }

    this.state.messages = this.state.messages.slice(0, msgIdx);
    this.conversation = this.conversation.slice(0, convIdx);
    this.lastPromptTokens = undefined;

    return this.sendMessageInternal({
      text: nextText,
      preservedPrefix,
      refs: preservedRefs,
      cardName: targetMsg.cardName,
      mentions: targetMsg.mentions,
      edited: true,
    });
  }

  async regenerate(input?: {
    messageId?: string;
    undoActivities?: boolean;
  }): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('이전 에이전트 요청이 아직 실행 중입니다.');
    }

    let targetIdx = -1;
    if (input?.messageId) {
      targetIdx = this.state.messages.findIndex((item) => item.id === input.messageId);
    } else {
      for (let i = this.state.messages.length - 1; i >= 0; i -= 1) {
        if (this.state.messages[i].role === 'assistant') {
          targetIdx = i;
          break;
        }
      }
    }
    if (targetIdx === -1) {
      throw new Error('재생성할 AI 응답이 없습니다.');
    }
    if (this.state.messages[targetIdx].compacted) {
      throw new Error('이미 압축된 이전 응답은 재생성할 수 없습니다.');
    }

    // 이 응답을 유발한 직전 사용자 메시지를 찾는다.
    let userIdx = -1;
    for (let i = targetIdx - 1; i >= 0; i -= 1) {
      if (this.state.messages[i].role === 'user') {
        userIdx = i;
        break;
      }
    }
    if (userIdx === -1 || this.state.messages[userIdx].compacted) {
      throw new Error('재생성 기준이 될 사용자 메시지를 찾을 수 없습니다.');
    }

    const userMsg = this.state.messages[userIdx];
    const userTurnIdx = this.findLastTurnIndex(userMsg.id);
    if (userTurnIdx === -1) {
      throw new Error('현재 컨텍스트에서 기준 메시지를 찾을 수 없습니다.');
    }

    if (input?.undoActivities) {
      await this.undoStepsInMessages(this.state.messages.slice(userIdx + 1));
    }

    this.state.messages = this.state.messages.slice(0, userIdx + 1);
    this.conversation = this.conversation.slice(0, userTurnIdx + 1);
    this.lastPromptTokens = undefined;

    return this.runAgentLoop();
  }

  async rewindTo(input: {
    messageId: string;
    includeTarget?: boolean;
    undoActivities?: boolean;
  }): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 대화를 되돌릴 수 없습니다.');
    }
    const msgIdx = this.state.messages.findIndex((item) => item.id === input.messageId);
    if (msgIdx === -1) throw new Error('대상 메시지를 찾을 수 없습니다.');
    const targetMsg = this.state.messages[msgIdx];
    if (targetMsg.compacted) {
      throw new Error('이미 압축된 이전 지점으로는 되돌릴 수 없습니다.');
    }

    const cutMsgIdx = input.includeTarget ? msgIdx : msgIdx + 1;
    const convIdx = input.includeTarget
      ? this.findFirstTurnIndex(targetMsg.id)
      : this.findLastTurnIndex(targetMsg.id) + 1;
    if (convIdx < 0) {
      throw new Error('현재 컨텍스트에서 되돌릴 지점을 찾을 수 없습니다.');
    }

    if (input.undoActivities) {
      await this.undoStepsInMessages(this.state.messages.slice(cutMsgIdx));
    }

    this.state.messages = this.state.messages.slice(0, cutMsgIdx);
    this.conversation = this.conversation.slice(0, convIdx);
    this.lastPromptTokens = undefined;
    this.state.lastError = undefined;
    this.emit();
    await this.persistCurrent();
    return this.getState();
  }

  async forkFrom(input: {
    messageId: string;
  }): Promise<{ state: AgentSessionState; sessions: AgentSessionSummary[] }> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 대화를 분기할 수 없습니다.');
    }
    const msgIdx = this.state.messages.findIndex((item) => item.id === input.messageId);
    if (msgIdx === -1) throw new Error('분기할 기준 메시지를 찾을 수 없습니다.');
    const targetMsg = this.state.messages[msgIdx];
    if (targetMsg.compacted) {
      throw new Error('이미 압축된 이전 지점에서는 분기할 수 없습니다.');
    }
    const lastTurnIdx = this.findLastTurnIndex(targetMsg.id);
    if (lastTurnIdx === -1) {
      throw new Error('현재 컨텍스트에서 분기 지점을 찾을 수 없습니다.');
    }

    await this.persistCurrent();

    const forkedMessages = structuredClone(this.state.messages.slice(0, msgIdx + 1));
    const forkedConversation = structuredClone(this.conversation.slice(0, lastTurnIdx + 1));
    const baseTitle = this.sessionTitle.replace(/\s*\(분기\)$/, '');

    this.sessionId = randomUUID();
    this.sessionTitle = `${baseTitle} (분기)`.slice(0, 80);
    this.sessionCreatedAt = new Date().toISOString();
    this.conversation = forkedConversation;
    this.totalCostUsd = 0;
    this.totalCacheSavingsUsd = 0;
    this.totalCacheReadTokens = 0;
    this.totalCacheWriteTokens = 0;
    this.totalUncachedTokens = 0;
    this.lastPromptTokens = undefined;
    this.lastTurnCostUsd = 0;
    this.lastCacheReadTokens = 0;
    this.lastCacheWriteTokens = 0;
    this.lastUncachedTokens = 0;
    this.lastCacheEventAt = undefined;
    this.state = {
      sessionId: this.sessionId,
      sessionTitle: this.sessionTitle,
      messages: forkedMessages,
      running: false,
      stepCount: 0,
      maxSteps: this.deps.getSettings().agent.maxSteps,
      totalUsage: { inputTokens: 0, outputTokens: 0 },
      conversationTurns: forkedConversation.length,
      estimatedChars: this.measureConversationChars(),
      compactedCount: this.state.compactedCount ?? 0,
    };

    this.emit();
    await this.persistCurrent(true);
    return { state: this.getState(), sessions: await this.listSessions() };
  }

  resolveApproval(stepId: string, approved: boolean): void {
    if (!this.pendingResolver || this.pendingResolver.stepId !== stepId) return;
    const resolver = this.pendingResolver;
    this.pendingResolver = undefined;
    this.state.pendingApproval = undefined;
    this.emit();
    resolver.resolve(approved);
  }

  resolvePlan(response: AgentPlanResponse): void {
    if (!this.pendingPlanResolver || this.pendingPlanResolver.planId !== response.planId) return;
    const resolver = this.pendingPlanResolver;
    this.pendingPlanResolver = undefined;
    this.state.pendingPlan = undefined;
    this.emit();
    resolver.resolve(response);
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
        type RawModelEntry = {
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
                    ...(cacheWritePerM !== undefined
                      ? { cacheWritePerMillion: cacheWritePerM }
                      : {}),
                  }
                : undefined;
            if (contextWindow || pricing) {
              this.cacheModelMeta(id, { contextWindow, pricing });
            }
            const opt: AgentModelOption = {
              id,
              label: item.name && item.name !== id ? `${item.name} (${id})` : id,
              ...(contextWindow ? { contextWindow } : {}),
              ...(pricing ? { pricing } : {}),
            };
            return opt;
          })
          .filter((item): item is AgentModelOption => Boolean(item))
          .slice(0, 200);
        this.emit();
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
              const existing = this.modelMetaCache.get(id);
              this.cacheModelMeta(id, { ...existing, contextWindow });
            }
            return {
              id,
              label: item.displayName || id,
              ...(contextWindow ? { contextWindow } : {}),
            };
          })
          .filter((item): item is AgentModelOption => Boolean(item))
          .slice(0, 100);
        this.emit();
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
    mentions?: AgentMentionRef[];
    mentionContext?: string;
    planMode?: boolean;
  }): Promise<AgentSessionState> {
    const promptText = input.text.trim();
    if (!promptText && !input.card) {
      throw new Error('메시지를 입력하거나 Risu 카드를 첨부하십시오.');
    }
    const { agent } = this.deps.getSettings();
    const usePlan = Boolean(input.planMode ?? agent.planMode);
    const prefixParts = [
      usePlan
        ? '<plan_mode_request>쓰기·생성 도구를 실행하기 전에 먼저 ask_plan을 1회 호출하여 목표 단계와 핵심 옵션을 확인한 뒤, 선택된 단계까지 중간 중단 없이 진행하십시오.</plan_mode_request>'
        : '',
      agent.includeContext ? formatContextBlock(input.context) : '',
      input.mentionContext?.trim() || '',
      input.card ? formatRisuCardForAgent(input.card) : '',
    ].filter(Boolean);
    const refs = buildUserTurnRefs({
      includeContext: agent.includeContext,
      context: input.context,
      card: input.card,
      mentions: input.mentions,
      mentionContext: input.mentionContext,
    });

    if (!this.sessionProjectId && input.context?.projectId) {
      this.sessionProjectId = input.context.projectId;
      this.sessionProjectName = input.context.projectName;
    }

    return this.sendMessageInternal({
      text: promptText || `${input.card!.name} 카드를 분석해 주십시오.`,
      preservedPrefix: prefixParts.join('\n\n') || undefined,
      refs: refs.length ? refs : undefined,
      cardName: input.card ? `${input.card.name} (${input.card.sourceName})` : undefined,
      mentions: input.mentions?.length ? input.mentions : undefined,
    });
  }

  private async sendMessageInternal(input: {
    text: string;
    preservedPrefix?: string;
    refs?: AgentContextRefItem[];
    cardName?: string;
    mentions?: AgentMentionRef[];
    edited?: boolean;
  }): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('이전 에이전트 요청이 아직 실행 중입니다.');
    }

    const { agent } = this.deps.getSettings();
    const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
    if (!endpoint.ok) throw new Error(endpoint.error);
    if (!agent.model.trim()) throw new Error('AI 에이전트 설정에서 모델 이름을 입력하십시오.');
    const apiKey = await this.deps.vault.readProviderKey(agent.provider);
    if (requiresApiKey(agent.provider, agent.baseUrl) && !apiKey) {
      throw new Error('AI 에이전트 설정에서 API 키를 먼저 저장하십시오.');
    }

    // 자동 압축이 켜져 있고 임계치에 도달했으면 새 요청 전 컨텍스트를 먼저 압축한다.
    const preMetrics = this.computeMetrics();
    if (
      agent.autoCompact &&
      this.conversation.length >= 4 &&
      preMetrics.usageRatio >= (agent.autoCompactPercent || 85) / 100
    ) {
      this.state.running = true;
      this.state.stepCount = 1;
      this.state.maxSteps = 1;
      this.emit();
      const compactController = new AbortController();
      this.abortController = compactController;
      try {
        await this.runCompactPass(
          agent,
          endpoint.url,
          apiKey,
          compactController.signal,
          undefined,
          true,
        );
      } finally {
        if (this.abortController === compactController) this.abortController = undefined;
        this.state.running = false;
      }
      if (compactController.signal.aborted) {
        this.emit();
        return this.getState();
      }
    }

    if (this.state.messages.length === 0 && /^새 대화(\s+\d+)?$/.test(this.sessionTitle)) {
      this.sessionTitle = deriveSessionTitle(input.text, input.cardName);
    }

    const userMsg: AgentMessage = {
      id: randomUUID(),
      role: 'user',
      text: input.text,
      timestamp: new Date().toISOString(),
      ...(input.cardName ? { cardName: input.cardName } : {}),
      ...(input.mentions?.length ? { mentions: input.mentions } : {}),
      ...(input.edited ? { edited: true } : {}),
    };
    this.state.messages.push(userMsg);

    const fullUserText = [input.preservedPrefix, userMsg.text].filter(Boolean).join('\n\n');
    this.conversation.push({
      role: 'user',
      messageId: userMsg.id,
      text: fullUserText,
      userTextChars: userMsg.text.length,
      ...(input.preservedPrefix ? { prefixBlocks: input.preservedPrefix } : {}),
      ...(input.refs?.length ? { refs: input.refs } : {}),
    });

    return this.runAgentLoop();
  }

  private async runAgentLoop(): Promise<AgentSessionState> {
    const { agent } = this.deps.getSettings();
    const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
    if (!endpoint.ok) throw new Error(endpoint.error);
    if (!agent.model.trim()) throw new Error('AI 에이전트 설정에서 모델 이름을 입력하십시오.');
    const apiKey = await this.deps.vault.readProviderKey(agent.provider);
    if (requiresApiKey(agent.provider, agent.baseUrl) && !apiKey) {
      throw new Error('AI 에이전트 설정에서 API 키를 먼저 저장하십시오.');
    }

    this.state.running = true;
    this.state.stepCount = 0;
    this.state.maxSteps = agent.maxSteps;
    this.state.lastError = undefined;
    this.state.pendingApproval = undefined;
    this.state.pendingPlan = undefined;
    this.state.activePlan = undefined;
    this.emit();

    const controller = new AbortController();
    this.abortController = controller;
    const definitions = [...this.deps.tools.definitions(), ASK_PLAN_TOOL_DEFINITION];
    const runAutoScopes = new Set<AgentAutoScope>();
    const mutatedLinks = new Map<string, AgentTargetLink>();
    const readLinks = new Map<string, AgentTargetLink>();
    const recordTarget = (target: AgentTargetLink, mutated: boolean) => {
      const bucket = mutated ? mutatedLinks : readLinks;
      bucket.set(`${target.kind}:${target.id}`, target);
    };
    const buildFinalLinks = (): AgentTargetLink[] | undefined => {
      const chosen = mutatedLinks.size > 0 ? [...mutatedLinks.values()] : [...readLinks.values()];
      return chosen.length ? sortTargetLinks(chosen).slice(0, 8) : undefined;
    };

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

        const messageUsage = this.recordTurnUsage(reply.usage);

        const steps: AgentToolStep[] = reply.toolCalls.map((call) => ({
          id: call.id,
          tool: call.name,
          kind: toolKindOf(definitions.find((d) => d.name === call.name)),
          args: call.args,
          status: 'pending',
        }));

        const finalLinks = reply.toolCalls.length === 0 ? buildFinalLinks() : undefined;
        const assistantMsg: AgentMessage = {
          id: randomUUID(),
          role: 'assistant',
          text: reply.text,
          timestamp: new Date().toISOString(),
          ...(steps.length ? { steps } : {}),
          ...(finalLinks ? { links: finalLinks } : {}),
          ...(messageUsage.inputTokens || messageUsage.outputTokens ? { usage: messageUsage } : {}),
        };
        this.state.messages.push(assistantMsg);
        this.conversation.push({
          role: 'assistant',
          messageId: assistantMsg.id,
          text: reply.text,
          ...(reply.reasoningContent ? { reasoningContent: reply.reasoningContent } : {}),
          ...(reply.toolCalls.length ? { toolCalls: reply.toolCalls } : {}),
        });
        this.emit();

        if (!reply.toolCalls.length) break;

        const collectedImages: Array<{ data: string; mimeType: string }> = [];

        for (let i = 0; i < reply.toolCalls.length; i += 1) {
          if (controller.signal.aborted) break;
          const call = reply.toolCalls[i];
          const uiStep = steps[i];

          if (call.name === 'ask_plan') {
            const parsed = parseAskPlanArgs(call.args);
            const planId = randomUUID();
            uiStep.kind = 'read';
            uiStep.summary = parsed.title;
            const response = await this.waitForPlan({
              planId,
              stepId: uiStep.id,
              messageId: assistantMsg.id,
              title: parsed.title,
              stages: parsed.stages,
              questions: parsed.questions,
            });
            if (controller.signal.aborted || response.cancelled) {
              uiStep.status = 'rejected';
              uiStep.summary = '사용자가 계획을 취소했습니다.';
              this.conversation.push({
                role: 'tool',
                messageId: assistantMsg.id,
                callId: call.id,
                name: call.name,
                content: JSON.stringify({
                  cancelled: true,
                  message: '사용자가 계획을 취소했습니다. 추가 도구 호출 없이 종료하십시오.',
                }),
                isError: true,
              });
              this.emit();
              continue;
            }
            const pickedStage =
              parsed.stages.find((s) => s.id === response.stageId) ??
              parsed.stages.find((s) => s.recommended) ??
              parsed.stages[0];
            runAutoScopes.clear();
            if (response.autoRun) {
              runAutoScopes.add('read');
              for (const sc of pickedStage.scopes) runAutoScopes.add(sc);
              this.state.activePlan = {
                title: parsed.title,
                stageLabel: pickedStage.label,
                autoScopes: [...runAutoScopes],
              };
            } else {
              this.state.activePlan = {
                title: parsed.title,
                stageLabel: pickedStage.label,
                autoScopes: [],
              };
            }
            uiStep.status = 'done';
            uiStep.summary = `목표 확정: ${pickedStage.label}${response.autoRun ? ' (자동 실행)' : ' (단계별 확인)'}`;
            const planPayload = {
              approved: true,
              selectedStage: pickedStage,
              autoRun: Boolean(response.autoRun),
              ...(response.answers && Object.keys(response.answers).length
                ? { answers: response.answers }
                : {}),
              ...(response.note?.trim() ? { note: response.note.trim() } : {}),
              instruction:
                '선택한 목표 단계까지 중간에 되묻지 말고 한 번에 완료하십시오. 선택한 단계 범위를 벗어나는 추가 작업은 실행하지 마십시오.',
            };
            uiStep.resultSummary = JSON.stringify(planPayload, null, 2);
            this.conversation.push({
              role: 'tool',
              messageId: assistantMsg.id,
              callId: call.id,
              name: call.name,
              content: truncateToolPayload(planPayload),
            });
            this.emit();
            continue;
          }

          const def = definitions.find((d) => d.name === call.name);
          const isReadOnly = def?.annotations?.readOnlyHint === true;
          // 실행 도중 사용자가 자동 승인이나 권한을 바꾸면 같은 턴의 다음 단계부터 즉시 반영한다.
          const { agent: liveAgent, mcp: liveMcp } = this.deps.getSettings();
          const livePolicy = this.buildPolicy(liveAgent, liveMcp);

          const deniedReason =
            uiStep.kind === 'write' && !livePolicy.allowWrite
              ? 'AI 에이전트 설정에서 라이브러리 쓰기 권한이 꺼져 있습니다.'
              : uiStep.kind === 'generate' && !livePolicy.allowGenerate
                ? 'AI 에이전트 설정에서 생성 큐 등록 권한이 꺼져 있습니다.'
                : uiStep.kind === 'export' && !livePolicy.allowExport
                  ? 'AI 에이전트 설정에서 내보내기 권한이 꺼져 있습니다.'
                  : undefined;

          if (deniedReason) {
            uiStep.status = 'error';
            uiStep.error = deniedReason;
            this.conversation.push({
              role: 'tool',
              messageId: assistantMsg.id,
              callId: call.id,
              name: call.name,
              content: JSON.stringify({ error: deniedReason }),
              isError: true,
            });
            this.emit();
            continue;
          }

          // 열려 있는 Risu 카드 조회는 외부 전송 위험이 있으므로 계획·자동 승인에서도 항상 확인받는다.
          const scopeKind: AgentAutoScope | undefined =
            uiStep.kind === 'read' || isReadOnly
              ? 'read'
              : uiStep.kind === 'write' || uiStep.kind === 'generate' || uiStep.kind === 'export'
                ? uiStep.kind
                : undefined;
          const autoApproved =
            call.name === 'get_open_risu_card'
              ? false
              : Boolean(scopeKind && runAutoScopes.has(scopeKind)) ||
                (scopeKind === 'read'
                  ? liveAgent.autoApproveRead
                  : scopeKind === 'write'
                    ? liveAgent.autoApproveWrite
                    : scopeKind === 'generate'
                      ? liveAgent.autoApproveGenerate
                      : scopeKind === 'export'
                        ? liveAgent.autoApproveExport
                        : false);
          if (!autoApproved) {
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
                messageId: assistantMsg.id,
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

          const output = await this.deps.tools.callTool(call.name, call.args, livePolicy);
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
            const extracted = extractStepTargets(
              call.name,
              call.args,
              output.activity,
              output.data,
            );
            if (extracted.primary) {
              uiStep.target = extracted.primary;
              recordTarget(extracted.primary, !isReadOnly);
            }
            for (const extraTarget of extracted.extra ?? []) {
              recordTarget(extraTarget, !isReadOnly);
            }
          }
          if (livePolicy.allowImageTransfer && output.images?.length) {
            collectedImages.push(...output.images.slice(0, 4 - collectedImages.length));
          }

          if (!this.sessionProjectId && output.activity.projectId) {
            this.sessionProjectId = output.activity.projectId;
            this.sessionProjectName = output.activity.projectName;
          }
          const payloadText = truncateToolPayload(output.data);
          const toolRef = !output.isError
            ? extractToolRef(call.name, call.args, output.activity, output.data, payloadText)
            : undefined;
          this.conversation.push({
            role: 'tool',
            messageId: assistantMsg.id,
            callId: call.id,
            name: call.name,
            content: payloadText,
            isError: output.isError,
            ...(toolRef ? { ref: toolRef } : {}),
          });
          this.emit();
        }

        const allowImg = this.deps.getSettings().agent.allowImageTransfer;
        if (collectedImages.length && allowImg) {
          this.conversation.push({
            role: 'user',
            messageId: assistantMsg.id,
            text: `방금 조회한 생성 결과 썸네일 ${collectedImages.length}장입니다. 참고하여 이어서 답변하십시오.`,
            images: collectedImages,
          });
          this.trimOldConversationImages();
        }

        if (step === agent.maxSteps - 1 && !controller.signal.aborted) {
          const overflowLinks = buildFinalLinks();
          this.state.messages.push({
            id: randomUUID(),
            role: 'assistant',
            text: `1회 최대 도구 호출 횟수(${agent.maxSteps}단계)에 도달해 중단했습니다. 계속 진행하려면 이어서 요청하십시오.`,
            timestamp: new Date().toISOString(),
            ...(overflowLinks ? { links: overflowLinks } : {}),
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
      this.state.pendingPlan = undefined;
      this.state.activePlan = undefined;
      this.emit();
      await this.persistCurrent();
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

  private waitForPlan(plan: AgentPendingPlan): Promise<AgentPlanResponse> {
    this.state.pendingPlan = plan;
    this.emit();
    return new Promise<AgentPlanResponse>((resolve) => {
      this.pendingPlanResolver = { planId: plan.planId, resolve };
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
          agent.enablePromptCaching,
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

    const payload = (await response.json()) as {
      choices?: Array<{
        message?: {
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
    const toolCalls: InternalToolCall[] = (msg?.tool_calls ?? [])
      .filter((tc) => Boolean(tc.function?.name))
      .map((tc) => ({
        id: tc.id || randomUUID(),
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

  private async callGeminiEndpoint(
    url: string,
    headers: Record<string, string>,
    label: string,
    systemPrompt: string,
    tools: McpToolDefinition[],
    signal: AbortSignal,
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

    for (const turn of this.conversation) {
      if (turn.role === 'user') {
        const parts: Array<Record<string, unknown>> = [{ text: turn.text }];
        for (const img of turn.images ?? []) {
          parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
        }
        pushContent('user', parts);
      } else if (turn.role === 'assistant') {
        const parts: Array<Record<string, unknown>> = [];
        if (turn.text) parts.push({ text: turn.text });
        for (const call of turn.toolCalls ?? []) {
          parts.push({
            functionCall: { name: call.name, args: call.args },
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
        pushContent('user', [{ functionResponse: { name: turn.name, response: responseObj } }]);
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

    const payload = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            thought?: boolean;
            thoughtSignature?: string;
            thought_signature?: string;
            functionCall?: { name?: string; args?: Record<string, unknown> };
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
    const parts = payload.candidates?.[0]?.content?.parts ?? [];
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

  private async callAnthropic(
    model: string,
    endpointUrl: string,
    apiKey: string,
    systemPrompt: string,
    tools: McpToolDefinition[],
    enablePromptCaching: boolean,
    signal: AbortSignal,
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

    for (const turn of this.conversation) {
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

    const payload = (await response.json()) as {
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

    // Anthropic의 input_tokens는 미적중 토큰만이므로 캐시 읽기·쓰기를 더해 총입력으로 맞춘다.
    const uncached = payload.usage?.input_tokens ?? 0;
    const cacheWrite = payload.usage?.cache_creation_input_tokens ?? 0;
    const cacheRead = payload.usage?.cache_read_input_tokens ?? 0;
    return {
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
}

export { summarizeArgs };
