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
