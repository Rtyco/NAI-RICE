export type AgentProviderKind = 'openai-compat' | 'gemini' | 'anthropic';

export type AgentTrustLevel = 'local' | 'cloud-paid' | 'cloud-caution';

export type AgentSettings = {
  provider: AgentProviderKind;
  /** OpenAI 호환 엔드포인트 (로컬 주소 외에는 https://만 허용) */
  baseUrl: string;
  model: string;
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
  model: 'qwen2.5:14b',
  autoApproveRead: true,
  allowWrite: true,
  allowGenerate: true,
  allowExport: true,
  allowImageTransfer: false,
  maxSteps: 10,
  includeContext: true,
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
    defaultModel: 'qwen2.5:14b',
    local: true,
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (로컬)',
    provider: 'openai-compat',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'local-model',
    local: true,
  },
  {
    id: 'openai',
    label: 'OpenAI API',
    provider: 'openai-compat',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    provider: 'openai-compat',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek API',
    provider: 'openai-compat',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
  },
  {
    id: 'gemini',
    label: 'Google Gemini API',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
  },
  {
    id: 'anthropic',
    label: 'Anthropic (Claude API)',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-5',
  },
];

export type AgentKeyStatus = {
  stored: Record<AgentProviderKind, boolean>;
  previews: Record<AgentProviderKind, string>;
  secureStorageAvailable: boolean;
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
  role: 'user' | 'assistant';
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
  lastError?: string;
};

export type ToolExecutionSource = 'mcp' | 'agent';

export type ToolExecutionPolicy = {
  source: ToolExecutionSource;
  allowWrite: boolean;
  allowGenerate: boolean;
  allowExport: boolean;
  allowImageTransfer: boolean;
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
