export type McpClientKind = 'antigravity' | 'claude-code' | 'cursor' | 'codex' | 'claude-desktop';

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

export const MCP_CLIENTS: Array<{
  id: McpClientKind;
  label: string;
  shortLabel: string;
  filename: string;
}> = [
  {
    id: 'antigravity',
    label: 'Antigravity / Gemini CLI',
    shortLabel: 'Antigravity',
    filename: 'mcp_config.json',
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    shortLabel: 'Claude Code',
    filename: 'CLI 명령',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    shortLabel: 'Cursor',
    filename: '.cursor/mcp.json',
  },
  {
    id: 'codex',
    label: 'Codex',
    shortLabel: 'Codex',
    filename: 'config.toml',
  },
  {
    id: 'claude-desktop',
    label: 'Claude Desktop (mcp-remote)',
    shortLabel: 'Claude Desktop',
    filename: 'claude_desktop_config.json',
  },
];
