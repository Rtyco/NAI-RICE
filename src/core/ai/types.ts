import type { ResponseOptions } from './responseSettings';
export type AgentProviderKind = 'openai-compat' | 'gemini' | 'vertex' | 'anthropic' | 'copilot';

export type VertexAuthMode = 'service-account' | 'api-key';

export const WRITING_LANGUAGES = ['ko', 'en', 'ja', 'zh-Hans', 'zh-Hant'] as const;
export type WritingLanguage = (typeof WRITING_LANGUAGES)[number];

export const RISU_GUIDE_LANGUAGE_MODES = ['auto', 'ko', 'en'] as const;
export type RisuGuideLanguageMode = (typeof RISU_GUIDE_LANGUAGE_MODES)[number];
export type RisuGuideLanguage = 'ko' | 'en';

export type AgentPromptStyle = 'tags-only' | 'tags-first' | 'balanced' | 'natural-heavy';

export type TagValidationMode = 'off' | 'warn' | 'strict';

export type AgentTrustLevel = 'local' | 'cloud-paid' | 'cloud-caution';

export type AgentCustomPricing = {
  /** USD per 1M input tokens */
  inputPerMillion: number;
  /** USD per 1M output tokens */
  outputPerMillion: number;
  /** USD per 1M cached input read tokens */
  cacheReadPerMillion?: number;
  /** USD per 1M cache write tokens */
  cacheWritePerMillion?: number;
};

export type AgentSettings = {
  responseProfiles?: Array<{ key: string; options: ResponseOptions }>;
  provider: AgentProviderKind;
  /** OpenAI 호환 엔드포인트 (로컬 주소 외에는 https://만 허용) */
  baseUrl: string;
  model: string;
  vertexAuthMode: VertexAuthMode;
  vertexProject: string;
  vertexLocation: string;
  /** 빈 문자열이면 기본 지침을 사용한다. */
  systemPrompt: string;
  customInstructions: string;
  sheetLanguage: WritingLanguage;
  risuCardLanguage: WritingLanguage;
  risuGuideLanguage: RisuGuideLanguageMode;
  /** 빈 문자열이면 내장 한국어 Risu 카드 작성 가이드를 사용한다. */
  risuGuidePromptKo: string;
  /** 빈 문자열이면 내장 영문 Risu 카드 작성 가이드를 사용한다. */
  risuGuidePromptEn: string;
  /** Risu 카드 작성 가이드 뒤에 추가하는 공통 커스텀 지침. */
  risuGuideCustom: string;
  characterPromptStyle: AgentPromptStyle;
  scenePromptStyle: AgentPromptStyle;
  autoApproveRead: boolean;
  autoApproveWrite: boolean;
  autoApproveGenerate: boolean;
  autoApproveExport: boolean;
  planMode: boolean;
  allowWrite: boolean;
  allowGenerate: boolean;
  allowExport: boolean;
  allowImageTransfer: boolean;
  /** 요청당 모델 응답 횟수 (1~500) */
  maxSteps: number;
  unlimitedSteps: boolean;
  /** 요청당 입력·출력 토큰 합계, 0이면 꺼짐 */
  maxRunTokens: number;
  /** 요청당 비용 (USD), 0이면 꺼짐 */
  maxRunCostUsd: number;
  includeContext: boolean;
  /** 사용자 지정 최대 컨텍스트 토큰 상한 (0이면 모델 기본 한도 사용) */
  maxContextTokens: number;
  enablePromptCaching: boolean;
  autoCompact: boolean;
  /** 자동 압축/권장 임계 비율 (50~95%) */
  autoCompactPercent: number;
  /** 세션 누적 비용 경고 한도 (USD, 0이면 꺼짐) */
  costAlertUsd: number;
  /** 모델 ID별 사용자 지정 단가 (USD / 1M tok) */
  customPricing?: Record<string, AgentCustomPricing>;
};

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  provider: 'openai-compat',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'qwen3.5:9b',
  vertexAuthMode: 'service-account',
  vertexProject: '',
  vertexLocation: 'global',
  systemPrompt: '',
  customInstructions: '',
  sheetLanguage: 'ko',
  risuCardLanguage: 'ko',
  risuGuideLanguage: 'auto',
  risuGuidePromptKo: '',
  risuGuidePromptEn: '',
  risuGuideCustom: '',
  characterPromptStyle: 'tags-first',
  scenePromptStyle: 'tags-first',
  autoApproveRead: true,
  autoApproveWrite: false,
  autoApproveGenerate: false,
  autoApproveExport: false,
  planMode: false,
  allowWrite: true,
  allowGenerate: true,
  allowExport: true,
  allowImageTransfer: false,
  maxSteps: 100,
  unlimitedSteps: false,
  maxRunTokens: 0,
  maxRunCostUsd: 0,
  includeContext: true,
  maxContextTokens: 0,
  enablePromptCaching: true,
  autoCompact: false,
  autoCompactPercent: 85,
  costAlertUsd: 0,
};

export const VERTEX_LOCATIONS: Array<{ value: string; label: string }> = [
  { value: 'global', label: 'global (글로벌 엔드포인트 · 권장)' },
  { value: 'us-central1', label: 'us-central1 (아이오와)' },
  { value: 'asia-northeast3', label: 'asia-northeast3 (서울)' },
  { value: 'asia-northeast1', label: 'asia-northeast1 (도쿄)' },
  { value: 'europe-west4', label: 'europe-west4 (네덜란드)' },
];

export type AgentModelOption = {
  efforts?: string[];
  supportedParameters?: string[];
  id: string;
  label: string;
  note?: string;
  /** API에서 조회한 최대 컨텍스트 토큰 */
  contextWindow?: number;
  /** API에서 조회한 단가 (USD / 1M tok) */
  pricing?: AgentCustomPricing;
};

export const AGENT_ENDPOINT_PRESETS: Array<{
  id: string;
  label: string;
  provider: AgentProviderKind;
  baseUrl: string;
  defaultModel: string;
  local?: boolean;
}> = [
  {
    id: 'ollama',
    label: 'Ollama (로컬)',
    provider: 'openai-compat',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3.5:9b',
    local: true,
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (로컬)',
    provider: 'openai-compat',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'gemma4:12b',
    local: true,
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot',
    provider: 'copilot',
    baseUrl: 'https://github.com/copilot',
    defaultModel: 'auto',
  },
  {
    id: 'openai',
    label: 'OpenAI API',
    provider: 'openai-compat',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6.2-sol',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    provider: 'openai-compat',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-latest',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek API',
    provider: 'openai-compat',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-flash',
  },
  {
    id: 'gemini',
    label: 'Google Gemini API',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-3.8-flash',
  },
  {
    id: 'vertex',
    label: 'Google Vertex AI',
    provider: 'vertex',
    baseUrl: 'https://aiplatform.googleapis.com/v1',
    defaultModel: 'gemini-4-neon',
  },
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-5-6',
  },
];

export const AGENT_MODEL_CATALOG: Record<string, AgentModelOption[]> = {
  ollama: [
    { id: 'qwen3.5:9b', label: 'Qwen 3.5 9B', note: '8GB VRAM · 안정적 도구 호출' },
    { id: 'qwen3.8:27b', label: 'Qwen 3.8 27B', note: '24GB VRAM · 고성능 에이전트' },
    { id: 'gemma4:12b', label: 'Gemma 4 12B', note: '16GB · 멀티모달·도구 호출' },
    { id: 'gemma4:26b', label: 'Gemma 4 26B (MoE)', note: '24GB+ · 고급 추론' },
    { id: 'llama4:scout', label: 'Llama 4 Scout', note: '긴 컨텍스트' },
  ],
  lmstudio: [
    { id: 'gemma4:12b', label: 'Gemma 4 12B', note: '로컬 멀티모달' },
    { id: 'qwen3.5:9b', label: 'Qwen 3.5 9B', note: '경량 도구 호출' },
    { id: 'qwen3.8:27b', label: 'Qwen 3.8 27B', note: '고성능 로컬' },
  ],
  copilot: [{ id: 'auto', label: '자동 선택' }],
  openai: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', note: '에이전트·일상 균형 권장' },
    { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', note: '최상위 추론·복잡한 작업' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', note: '시각·고속 처리' },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', note: '저비용·대량 작업' },
    { id: 'gpt-5.4', label: 'GPT-5.4', note: '고컨텍스트 멀티모달' },
    { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', note: '경량·저지연' },
  ],
  openrouter: [
    { id: 'anthropic/claude-sonnet-latest', label: 'Claude Sonnet (최신)', note: '자동 최신 별칭' },
    { id: 'anthropic/claude-opus-latest', label: 'Claude Opus (최신)', note: '고난도 에이전트' },
    { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', note: '균형형' },
    { id: 'google/gemini-helium-latest', label: 'Gemini Helium (최신)', note: '초고속 멀티모달' },
    {
      id: 'deepseek/deepseek-flash-latest',
      label: 'DeepSeek Flash (최신)',
      note: '가성비 도구 호출',
    },
  ],
  deepseek: [
    { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', note: '멀티모달·도구 호출 권장' },
    { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', note: '고난도 심층 추론' },
  ],
  gemini: [
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', note: '최신 고속 에이전트 권장' },
    { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', note: '균형형 멀티모달' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', note: '초저비용·고속' },
    { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview', note: '프리뷰 고난도 추론' },
    { id: 'gemini-3-pro-preview', label: 'Gemini 3 Pro Preview', note: '프리뷰' },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', note: '이전 세대 안정판' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', note: '이전 세대 안정판' },
    { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', note: '이전 세대 경량' },
  ],
  vertex: [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', note: '최신 고속 프런티어 권장' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', note: '최상위 심층 추론' },
    { id: 'gemini-helium', label: 'Gemini Helium', note: '초고속 에이전트' },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', note: '고효율 에이전트' },
    { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', note: '균형형' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', note: '초저비용' },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', note: 'SLA 안정판' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', note: 'SLA 안정판' },
    { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', note: 'SLA 경량' },
  ],
  anthropic: [
    { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', note: '속도·지능 균형 권장' },
    { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', note: '장기 에이전트·복잡 작업' },
    { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', note: '고난도 심층 추론' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: '초고속·저비용' },
  ],
};

export type CopilotLoginAction =
  'start' | 'start-persistent' | 'poll' | 'cancel' | 'allow-temporary';
export type CopilotLoginState =
  | { kind: 'waiting'; code: string; expiresAt: number }
  | { kind: 'consent' }
  | { kind: 'complete' }
  | { kind: 'cancelled' };

export type AgentKeyStatus = {
  unreadable?: AgentProviderKind[];
  compatiblePreviews?: Record<string, string>;
  unboundKeyPreview?: string;
  vertexApiKeyPreview?: string;
  copilotAccount?: { login: string; temporary: boolean };
  copilotLoginPersistence?: boolean;
  stored: Record<AgentProviderKind, boolean>;
  previews: Record<AgentProviderKind, string>;
  vertexAccount?: {
    projectId: string;
    clientEmail: string;
  };
  secureStorageAvailable: boolean;
};

export type AgentModelListResult = {
  ok: boolean;
  models: AgentModelOption[];
  message?: string;
};

export type RisuLoreEntry = {
  name: string;
  keys: string[];
  content: string;
};

export type RisuCardAttachment = {
  sourceName: string;
  format: 'png' | 'json' | 'charx';
  name: string;
  creator: string;
  tags: string[];
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  alternateGreetingsCount: number;
  loreEntries: RisuLoreEntry[];
  portrait?: {
    dataUrl: string;
    mime: string;
    filename: string;
  };
};

export type AgentContextSummary = {
  screen: 'project' | 'free' | 'library' | 'home' | 'mcp';
  projectId?: string;
  projectName?: string;
  emotionId?: string;
  emotionName?: string;
  librarySection?: string;
  libraryItemName?: string;
};

export type AgentTargetKind =
  'project' | 'character' | 'emotionSet' | 'pieceSet' | 'folderBrief' | 'risu';

export type AgentTargetLink = {
  kind: AgentTargetKind;
  id: string;
  label: string;
  action?: string;
};

export type AgentToolStepStatus = 'pending' | 'running' | 'done' | 'rejected' | 'error';

export type AgentToolStep = {
  id: string;
  tool: string;
  kind: McpActivityKind;
  args: Record<string, unknown>;
  status: AgentToolStepStatus;
  summary?: string;
  resultSummary?: string;
  error?: string;
  activityId?: string;
  undoable?: boolean;
  undone?: boolean;
  enqueuedCount?: number;
  anlasEstimate?: number;
  exportPath?: string;
  target?: AgentTargetLink;
};

export type AgentCostSource = 'exact' | 'catalog' | 'custom' | 'local' | 'unknown';

export type AgentTokenUsage = {
  /** 총 입력 토큰 (캐시 읽기·쓰기 포함, 전 공급자 공통 기준) */
  inputTokens: number;
  /** 총 출력 토큰 (추론/사고 토큰 포함) */
  outputTokens: number;
  uncachedInputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  costUsd?: number;
  cacheSavingsUsd?: number;
  costSource?: AgentCostSource;
};

export type AgentMentionKind = 'project' | 'character' | 'emotionSet' | 'pieceSet' | 'folderBrief';

export type AgentMentionRef = {
  kind: AgentMentionKind;
  id: string;
  label: string;
};

export type AgentContextBreakdown = {
  system: number;
  tools: number;
  user: number;
  attachments: number;
  assistant: number;
  toolResults: number;
  images: number;
  /** 직전 API 실측 프롬프트 토큰에 맞춰 보정됨 */
  calibrated: boolean;
};

export type AgentCacheStatus = 'hit' | 'write' | 'miss' | 'expired' | 'disabled' | 'local';

export type AgentCacheSummary = {
  status: AgentCacheStatus;
  /** 직전 호출 캐시 적중률 (0~1) */
  lastHitRate: number;
  lastReadTokens: number;
  lastWriteTokens: number;
  lastUncachedTokens: number;
  totalReadTokens: number;
  totalWriteTokens: number;
  totalUncachedTokens: number;
  totalSavingsUsd: number;
  lastCacheEventAt?: string;
  /** Anthropic 5분 ephemeral 캐시 기준 초 단위 TTL */
  ttlSeconds?: number;
};

export type AgentCostSummary = {
  totalUsd: number;
  lastTurnUsd: number;
  savingsUsd: number;
  source: AgentCostSource;
  pricing?: AgentCustomPricing;
  alertLimitUsd: number;
  alertExceeded: boolean;
};

export type AgentSessionMetrics = {
  contextWindow: number;
  modelContextWindow: number;
  contextLimitSource: 'user' | 'api' | 'catalog' | 'default';
  currentContextTokens: number;
  usageRatio: number;
  breakdown: AgentContextBreakdown;
  cache: AgentCacheSummary;
  cost: AgentCostSummary;
  autoCompactSuggested: boolean;
};

export type AgentContextRefSource = 'screen' | 'card' | 'mention' | 'tool' | 'custom-rule';

export type AgentContextRefTargetKind = AgentTargetKind | 'settings';

export type AgentContextRefItem = {
  key: string;
  source: AgentContextRefSource;
  targetKind?: AgentContextRefTargetKind;
  targetId?: string;
  label: string;
  detail?: string;
  approxTokens?: number;
  pending?: boolean;
};

export type AgentSessionSummary = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  model: string;
  projectId?: string;
  projectName?: string;
  refCount?: number;
  totalCostUsd: number;
  totalTokens: number;
  active: boolean;
};

export type AgentMessage = {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: string;
  cardName?: string;
  mentions?: AgentMentionRef[];
  edited?: boolean;
  /** 이전 압축으로 모델 컨텍스트에서 제외된 메시지 */
  compacted?: boolean;
  canContinue?: boolean;
  steps?: AgentToolStep[];
  links?: AgentTargetLink[];
  usage?: AgentTokenUsage;
  error?: string;
};

export type AgentAutoScope = 'read' | 'write' | 'generate' | 'export';

export type AgentPlanStage = {
  id: string;
  label: string;
  summary?: string;
  scopes: AgentAutoScope[];
  recommended?: boolean;
};

export type AgentPlanQuestion = {
  id: string;
  label: string;
  options: string[];
  defaultOption?: string;
  multi?: boolean;
};

export type AgentPendingPlan = {
  planId: string;
  stepId: string;
  messageId: string;
  title: string;
  stages: AgentPlanStage[];
  questions: AgentPlanQuestion[];
};

export type AgentPlanResponse = {
  planId: string;
  cancelled?: boolean;
  stageId?: string;
  autoRun?: boolean;
  answers?: Record<string, string[]>;
  note?: string;
};

export type AgentActivePlan = {
  title: string;
  stageLabel: string;
  autoScopes: AgentAutoScope[];
};

export type AgentPendingApproval = {
  stepId: string;
  messageId: string;
  tool: string;
  kind: McpActivityKind;
  args: Record<string, unknown>;
  description: string;
};

export type AgentDraft = { responseId: string; text: string };
export type AgentSessionState = {
  responseId?: string;
  sessionId?: string;
  sessionTitle?: string;
  projectId?: string;
  projectName?: string;
  activeReferences?: AgentContextRefItem[];
  messages: AgentMessage[];
  running: boolean;
  stepCount: number;
  /** 0이면 단계 제한 없음 */
  maxSteps: number;
  pendingApproval?: AgentPendingApproval;
  pendingPlan?: AgentPendingPlan;
  activePlan?: AgentActivePlan;
  totalUsage: AgentTokenUsage;
  metrics?: AgentSessionMetrics;
  conversationTurns?: number;
  estimatedChars?: number;
  compactedCount?: number;
  lastError?: string;
};

export type ToolExecutionSource = 'mcp' | 'agent';

export type ToolExecutionPolicy = {
  source: ToolExecutionSource;
  allowWrite: boolean;
  allowGenerate: boolean;
  allowExport: boolean;
  allowImageTransfer: boolean;
  allowRisuCardRead: boolean;
  allowAgentContextRead?: boolean;
  disabledTools?: string[];
  tagValidation?: TagValidationMode;
  freeOnly: boolean;
  pauseOnEnqueue: boolean;
  maxBatchCount: number;
};

export type McpClientKind =
  'antigravity' | 'gemini-cli' | 'claude-code' | 'cursor' | 'codex' | 'claude-desktop';

export type McpSettings = {
  enabled: boolean;
  /** 1024~65535 */
  port: number;
  /** Opus 무료 범위(1024×1024 이하, 28 steps 이하, 유료 참고 없음)만 허용한다. */
  freeOnly: boolean;
  pauseOnEnqueue: boolean;
  /** 요청 한 번에 등록할 수 있는 최대 장수(1~200). */
  maxBatchCount: number;
  allowWrite: boolean;
  allowGenerate: boolean;
  allowImageTransfer: boolean;
  allowRisuCardRead: boolean;
  allowAgentContextRead: boolean;
  disabledTools: string[];
  tagValidation: TagValidationMode;
  hideRiskWarning: boolean;
};

export const DEFAULT_MCP_PORT = 28471;

export const DEFAULT_MCP_SETTINGS: McpSettings = {
  enabled: false,
  port: DEFAULT_MCP_PORT,
  freeOnly: true,
  pauseOnEnqueue: true,
  maxBatchCount: 40,
  allowWrite: true,
  allowGenerate: true,
  allowImageTransfer: false,
  allowRisuCardRead: false,
  allowAgentContextRead: false,
  disabledTools: [],
  tagValidation: 'warn',
  hideRiskWarning: false,
};

export type McpServerStatus = {
  running: boolean;
  host: string;
  port: number;
  url: string;
  tokenStored: boolean;
  tokenUnreadable?: boolean;
  tokenPreview: string;
  secureStorageAvailable: boolean;
  startedAt?: string;
  lastRequestAt?: string;
  requestCount: number;
  error?: string;
};

export type McpActivityKind = 'read' | 'write' | 'generate' | 'export' | 'error';

export type McpActivityEntry = {
  id: string;
  timestamp: string;
  tool: string;
  kind: McpActivityKind;
  ok: boolean;
  summary: string;
  projectId?: string;
  projectName?: string;
  argsSummary?: string;
  resultSummary?: string;
  undoable?: boolean;
  undone?: boolean;
  enqueuedCount?: number;
  anlasEstimate?: number;
  exportPath?: string;
  durationMs: number;
};

export type McpConfigSnippet = {
  client: McpClientKind;
  label: string;
  filename: string;
  format: 'json' | 'toml' | 'command';
  content: string;
};

export type McpToolInfo = {
  name: string;
  description: string;
  kind: McpActivityKind;
  readOnly: boolean;
  inputSchema: Record<string, unknown>;
};

export type McpToolTestResult = {
  ok: boolean;
  durationMs: number;
  data: unknown;
  error?: string;
};

export type McpClientLinkState = 'connected' | 'outdated' | 'not-connected' | 'invalid-file';

export type McpClientInstallStatus = {
  client: McpClientKind;
  label: string;
  shortLabel: string;
  configPath: string;
  detected: boolean;
  state: McpClientLinkState;
  restartHint: string;
  error?: string;
};

export const MCP_CLIENTS: Array<{
  id: McpClientKind;
  label: string;
  shortLabel: string;
  filename: string;
  restartHint: string;
}> = [
  {
    id: 'antigravity',
    label: 'Antigravity',
    shortLabel: 'Antigravity',
    filename: '~/.gemini/config/mcp_config.json',
    restartHint: 'Antigravity의 MCP Servers에서 새로고침하거나 앱을 재시작하십시오.',
  },
  {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    shortLabel: 'Gemini CLI',
    filename: '~/.gemini/settings.json',
    restartHint: '새 Gemini CLI 세션부터 반영됩니다.',
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    shortLabel: 'Claude Code',
    filename: '~/.claude.json',
    restartHint: '새 Claude Code 세션부터 반영됩니다.',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    shortLabel: 'Cursor',
    filename: '~/.cursor/mcp.json',
    restartHint: 'Cursor의 MCP 설정에서 새로고침하거나 창을 다시 불러오십시오.',
  },
  {
    id: 'codex',
    label: 'Codex',
    shortLabel: 'Codex',
    filename: '~/.codex/config.toml',
    restartHint: '새 Codex 세션부터 반영됩니다.',
  },
  {
    id: 'claude-desktop',
    label: 'Claude Desktop (mcp-remote)',
    shortLabel: 'Claude Desktop',
    filename: '%APPDATA%\\Claude\\claude_desktop_config.json',
    restartHint: 'Claude Desktop을 트레이 아이콘까지 완전 종료한 뒤 다시 실행하십시오.',
  },
];
