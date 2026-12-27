import { estimateTextTokens } from '../../../src/core/ai/agentMetrics';
import type {
  AgentAutoScope,
  AgentContextRefItem,
  AgentContextSummary,
  AgentCostSource,
  AgentMentionRef,
  AgentPlanQuestion,
  AgentPlanStage,
  AgentTargetLink,
  AgentTokenUsage,
  McpActivityEntry,
  McpActivityKind,
  RisuCardAttachment,
} from '../../../src/core/ai/types';
import { formatRisuCardForAgent } from '../../../src/core/importers/RisuCard';
import type { PersistedToolCall, PersistedTurn } from '../AgentSessionStore';
import type { McpToolDefinition } from '../AiTools';

const MAX_TOOL_RESULT_CHARS = 24_000;

export type InternalToolCall = PersistedToolCall;
export type InternalTurn = PersistedTurn;

export type RawProviderUsage = {
  inputTokens: number;
  outputTokens: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  exactCostUsd?: number;
};

export type ProviderResponse = {
  providerBlocks?: Record<string, unknown>[];
  failure?: string;
  text: string;
  reasoningContent?: string;
  toolCalls: InternalToolCall[];
  usage: RawProviderUsage;
};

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

export function parseAskPlanArgs(args: Record<string, unknown>): {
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

export const COMPACT_SYSTEM_PROMPT = [
  '당신은 NAI RICE 내장 AI 에이전트의 대화 압축기입니다.',
  '지금까지의 대화·도구 호출 결과를 다음 작업에 꼭 필요한 핵심만 남겨 한국어로 간결하게 정리하십시오.',
  '반드시 포함할 항목:',
  '1. 작업 중인 프로젝트·캐릭터·씬 모음·Risu 카드 이름과 ID',
  '2. 확정된 화풍·태그·자연어 규칙·제외 사항',
  '3. 이미 적용한 변경 내용과 생성 결과',
  '4. 아직 남아 있는 요청·미결정 사항',
  '불필요한 인사말, 중복 로그, 긴 JSON 원문은 빼고 800~1500자 내외로 정리하십시오.',
].join('\n');

export function toolKindOf(def: McpToolDefinition | undefined): McpActivityKind {
  if (!def) return 'write';
  if (def.annotations?.readOnlyHint) return 'read';
  if (def.name === 'enqueue_scenes') return 'generate';
  if (def.name === 'export_project') return 'export';
  return 'write';
}

export function truncateToolPayload(value: unknown): string {
  let raw: string;
  try {
    raw = JSON.stringify(value);
  } catch {
    raw = String(value);
  }
  if (raw.length <= MAX_TOOL_RESULT_CHARS) return raw;
  return `${raw.slice(0, MAX_TOOL_RESULT_CHARS)}… (결과가 길어 앞부분만 전달함)`;
}

export function extractStepTargets(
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

export function extractToolRef(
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
  if (toolName === 'get_risu_card_guide') {
    const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined;
    const lang = obj?.language === 'en' ? '영문' : '한국어';
    return {
      key: `tool:risu_guide:${lang}`,
      source: 'tool',
      targetKind: 'settings',
      label: `Risu 카드 작성 가이드 (${lang})`,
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

export function buildUserTurnRefs(input: {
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

export function formatContextBlock(context?: AgentContextSummary): string {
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

export function parseJsonArgs(raw: unknown): Record<string, unknown> {
  if (raw === undefined) return {};
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error('도구 인자를 읽지 못해 실행을 중단했습니다.');
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value))
    return value as Record<string, unknown>;
  throw new Error('도구 인자 형식이 올바르지 않습니다.');
}

export async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = (await response.text()).trim();
    return text.length > 400 ? `${text.slice(0, 400)}…` : text;
  } catch {
    return '';
  }
}

export function parsePerTokenUsd(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value * 1_000_000;
  }
  if (typeof value === 'string' && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num) && num >= 0) return num * 1_000_000;
  }
  return undefined;
}

export function deriveSessionTitle(text: string, cardName?: string): string {
  const base = text.replace(/\s+/g, ' ').trim() || cardName?.trim() || '새 대화';
  return base.length > 36 ? `${base.slice(0, 36)}…` : base;
}

export function toMessageUsage(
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

export function addTotalUsage(total: AgentTokenUsage, raw: RawProviderUsage): AgentTokenUsage {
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
