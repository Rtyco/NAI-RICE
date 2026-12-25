export type AgentProviderKind = 'openai-compat' | 'gemini' | 'vertex' | 'anthropic';

export type VertexAuthMode = 'service-account' | 'api-key';

export type AgentPromptStyle = 'tags-only' | 'tags-first' | 'balanced' | 'natural-heavy';

export type AgentTrustLevel = 'local' | 'cloud-paid' | 'cloud-caution';

export type AgentSettings = {
  provider: AgentProviderKind;
  /** OpenAI 호환 엔드포인트 (로컬 주소 외에는 https://만 허용) */
  baseUrl: string;
  model: string;
  /** Vertex AI 인증 방식 (서비스 계정 JSON 또는 Express API 키) */
  vertexAuthMode: VertexAuthMode;
  /** Google Cloud 프로젝트 ID (서비스 계정 JSON 불러오기 시 자동 입력) */
  vertexProject: string;
  /** Vertex AI 리전 (기본 global) */
  vertexLocation: string;
  /** 비어 있으면 앱 기본 지침(DEFAULT_AGENT_SYSTEM_PROMPT)을 사용한다. */
  systemPrompt: string;
  /** 캐릭터 프롬프트 작성 시 자연어 사용 강도 */
  characterPromptStyle: AgentPromptStyle;
  /** 씬 프롬프트 작성 시 자연어 사용 강도 */
  scenePromptStyle: AgentPromptStyle;
  /** 읽기 전용 도구 자동 승인 */
  autoApproveRead: boolean;
  /** 라이브러리 쓰기 도구 허용 (외부 MCP와 별도 제어) */
  allowWrite: boolean;
  /** 생성 큐 등록 도구 허용 (외부 MCP와 별도 제어) */
  allowGenerate: boolean;
  /** 내보내기 도구 허용 (외부 MCP와 별도 제어) */
  allowExport: boolean;
  /** 이미지 썸네일(Vision) 외부 전송 허용 (기본 꺼짐) */
  allowImageTransfer: boolean;
  /** 1회 요청당 최대 도구 호출 횟수 (1~25) */
  maxSteps: number;
  /** 현재 보고 있는 작업·씬 컨텍스트 자동 첨부 */
  includeContext: boolean;
};

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  provider: 'openai-compat',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'qwen3.5:9b',
  vertexAuthMode: 'service-account',
  vertexProject: '',
  vertexLocation: 'global',
  systemPrompt: '',
  characterPromptStyle: 'tags-first',
  scenePromptStyle: 'tags-first',
  autoApproveRead: true,
  allowWrite: true,
  allowGenerate: true,
  allowExport: true,
  allowImageTransfer: false,
  maxSteps: 10,
  includeContext: true,
};

export const VERTEX_LOCATIONS: Array<{ value: string; label: string }> = [
  { value: 'global', label: 'global (글로벌 엔드포인트 · 권장)' },
  { value: 'us-central1', label: 'us-central1 (아이오와)' },
  { value: 'asia-northeast3', label: 'asia-northeast3 (서울)' },
  { value: 'asia-northeast1', label: 'asia-northeast1 (도쿄)' },
  { value: 'europe-west4', label: 'europe-west4 (네덜란드)' },
];

export type AgentModelOption = {
  id: string;
  label: string;
  note?: string;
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

export type AgentKeyStatus = {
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
};

export type AgentTokenUsage = {
  inputTokens: number;
  outputTokens: number;
};

export type AgentMessage = {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: string;
  cardName?: string;
  steps?: AgentToolStep[];
  usage?: AgentTokenUsage;
  error?: string;
};

export type AgentPendingApproval = {
  stepId: string;
  messageId: string;
  tool: string;
  kind: McpActivityKind;
  args: Record<string, unknown>;
  description: string;
};

export type AgentSessionState = {
  messages: AgentMessage[];
  running: boolean;
  stepCount: number;
  maxSteps: number;
  pendingApproval?: AgentPendingApproval;
  totalUsage: AgentTokenUsage;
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
  /** 개별 차단된 도구 이름 목록 (MCP 채널 전용) */
  disabledTools?: string[];
  freeOnly: boolean;
  pauseOnEnqueue: boolean;
  maxBatchCount: number;
};

export type McpClientKind =
  'antigravity' | 'gemini-cli' | 'claude-code' | 'cursor' | 'codex' | 'claude-desktop';

export type McpSettings = {
  /** 앱을 열 때 로컬 MCP 서버를 자동으로 켠다. */
  enabled: boolean;
  /** 1024~65535 */
  port: number;
  /** Opus 무료 범위(1024×1024 이하, 28 steps 이하, 유료 참고 없음)만 허용한다. */
  freeOnly: boolean;
  /** MCP가 생성 큐에 넣기 전에 큐를 일시 중지해 두고 사용자가 확인 후 재개한다. */
  pauseOnEnqueue: boolean;
  /** 요청 한 번에 등록할 수 있는 최대 장수(1~200). */
  maxBatchCount: number;
  /** 끄면 읽기 도구만 허용한다. */
  allowWrite: boolean;
  /** 끄면 생성 큐 등록 도구를 막는다. */
  allowGenerate: boolean;
  /** 켜야 외부 MCP 클라이언트가 Risu 카드 탭에 열려 있는 카드를 읽고 수정할 수 있다(기본 꺼짐). */
  allowRisuCardRead: boolean;
  /** 개별 차단된 MCP 도구 이름 목록 */
  disabledTools: string[];
  /** 켜면 MCP 모드 진입·서버 시작 시 학습·계정 제한 경고 창을 건너뛴다. */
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
  allowRisuCardRead: false,
  disabledTools: [],
  hideRiskWarning: false,
};

export type McpServerStatus = {
  running: boolean;
  host: string;
  port: number;
  url: string;
  tokenStored: boolean;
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
