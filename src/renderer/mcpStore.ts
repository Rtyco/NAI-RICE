import { create } from 'zustand';
import {
  DEFAULT_MCP_PORT,
  MCP_CLIENTS,
  type McpActivityEntry,
  type McpClientKind,
  type McpServerStatus,
} from '../core/ai/types';
import { mcpEndpointUrl } from '../core/ai/mcpConfig';
import { mcpApi } from './desktop';
import { setWorkspaceMode, useLayout } from './layout';
import { confirmMcpRiskWarning } from './mcpWarning';
import {
  applyExternalLibrary,
  errorMessage,
  loadGenerations,
  openEmotion,
  openProject,
  readUiState,
  saveUiState,
  toast,
  useStore,
} from './store';

const MCP_CLIENT_KEY = 'mcp-client-kind';

function readSelectedClient(): McpClientKind {
  return readUiState<McpClientKind>(
    MCP_CLIENT_KEY,
    (raw) =>
      MCP_CLIENTS.some((client) => client.id === raw) ? (raw as McpClientKind) : 'antigravity',
    'antigravity',
  );
}

export type McpStoreState = {
  status: McpServerStatus;
  activities: McpActivityEntry[];
  unreadCount: number;
  selectedProjectId?: string;
  selectedClient: McpClientKind;
  busy: boolean;
  /** MCP가 최근에 건드린 작업 ID → 시각 */
  touchedProjects: Record<string, string>;
};

const INITIAL_STATUS: McpServerStatus = {
  running: false,
  host: '127.0.0.1',
  port: DEFAULT_MCP_PORT,
  url: mcpEndpointUrl(DEFAULT_MCP_PORT),
  tokenStored: false,
  tokenPreview: '',
  secureStorageAvailable: true,
  requestCount: 0,
};

export const useMcpStore = create<McpStoreState>(() => ({
  status: INITIAL_STATUS,
  activities: [],
  unreadCount: 0,
  selectedClient: readSelectedClient(),
  busy: false,
  touchedProjects: {},
}));

const set = useMcpStore.setState;
const get = useMcpStore.getState;

let mcpInitialized = false;

export async function initializeMcp(): Promise<void> {
  if (mcpInitialized) return;
  mcpInitialized = true;
  try {
    const [status, activities] = await Promise.all([
      mcpApi().mcpStatus(),
      mcpApi().mcpActivities(),
    ]);
    set({ status, activities });
  } catch {
    // 초기화 실패는 무시하고 필요 시 수동 시작에서 알린다.
  }
}

export function subscribeMcp(): () => void {
  const stops = [
    mcpApi().onMcpStatus((status) => set({ status })),
    mcpApi().onMcpActivity((entry) => {
      const inMcp = useLayout.getState().workspaceMode === 'mcp';
      set((state) => ({
        activities: [entry, ...state.activities.filter((item) => item.id !== entry.id)].slice(
          0,
          100,
        ),
        unreadCount: !inMcp && entry.kind !== 'read' ? state.unreadCount + 1 : state.unreadCount,
        ...(entry.projectId
          ? {
              touchedProjects: { ...state.touchedProjects, [entry.projectId]: entry.timestamp },
              ...(!state.selectedProjectId ? { selectedProjectId: entry.projectId } : {}),
            }
          : {}),
      }));
      if (entry.projectId) void loadGenerations(entry.projectId);
    }),
    mcpApi().onMcpLibraryChanged((change) => {
      applyExternalLibrary(change.library);
      toast(change.message);
    }),
    useLayout.subscribe((state) => {
      if (state.workspaceMode === 'mcp' && get().unreadCount > 0) {
        set({ unreadCount: 0 });
      }
    }),
  ];
  return () => stops.forEach((stop) => stop());
}

export function selectMcpProject(projectId: string | undefined): void {
  set({ selectedProjectId: projectId });
  if (projectId) void loadGenerations(projectId);
}

export function selectMcpClient(client: McpClientKind): void {
  set({ selectedClient: client });
  saveUiState(MCP_CLIENT_KEY, client);
}

export async function enterMcpMode(): Promise<boolean> {
  if (useLayout.getState().workspaceMode === 'mcp') return true;
  if (!(await confirmMcpRiskWarning())) return false;
  setWorkspaceMode('mcp');
  return true;
}

export async function toggleMcpWorkspaceMode(): Promise<void> {
  if (useLayout.getState().workspaceMode === 'mcp') {
    setWorkspaceMode('normal');
    return;
  }
  await enterMcpMode();
}

export async function startMcpServer(port?: number): Promise<boolean> {
  if (!(await confirmMcpRiskWarning())) return false;
  set({ busy: true });
  try {
    const status = await mcpApi().mcpStart(port);
    set({ status });
    toast(`MCP 서버를 시작했습니다 (${status.url}).`);
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  } finally {
    set({ busy: false });
  }
}

export async function stopMcpServer(): Promise<void> {
  set({ busy: true });
  try {
    const status = await mcpApi().mcpStop();
    set({ status });
    toast('MCP 서버를 중지했습니다.');
  } catch (error) {
    toast(errorMessage(error), 'error');
  } finally {
    set({ busy: false });
  }
}

export async function regenerateMcpToken(): Promise<void> {
  set({ busy: true });
  try {
    const status = await mcpApi().mcpRegenerateToken();
    set({ status });
    toast('MCP 인증 토큰을 재발급했습니다. 연결된 클라이언트의 설정을 다시 복사하십시오.');
  } catch (error) {
    toast(errorMessage(error), 'error');
  } finally {
    set({ busy: false });
  }
}

export async function copyMcpConfig(client: McpClientKind): Promise<void> {
  try {
    const { label } = await mcpApi().mcpCopyConfig(client);
    toast(`${label} 연결 설정을 복사했습니다.`);
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function undoMcpActivity(activityId: string): Promise<void> {
  try {
    const result = await mcpApi().mcpUndoActivity(activityId);
    set({ activities: result.activities });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function clearMcpActivities(): Promise<void> {
  try {
    await mcpApi().mcpClearActivities();
    set({ activities: [], unreadCount: 0 });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function openMcpExportFolder(directory: string): Promise<void> {
  try {
    await mcpApi().mcpOpenExportFolder(directory);
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export function openInNormalMode(projectId: string, emotionId?: string): void {
  setWorkspaceMode('normal');
  openProject(projectId);
  if (emotionId) openEmotion(emotionId);
}

/** MCP 모드에서 보여 줄 작업 ID(고른 작업 → 마지막 작업 → 첫 작업). */
export function resolveMcpProjectId(): string | undefined {
  const library = useStore.getState().library;
  if (!library?.projects.length) return undefined;
  const picked = get().selectedProjectId;
  if (picked && library.projects.some((item) => item.id === picked)) return picked;
  const view = useStore.getState().view;
  if (view.kind === 'project' && library.projects.some((item) => item.id === view.projectId))
    return view.projectId;
  return (
    library.projects.find((item) => item.id === library.lastProjectId)?.id ?? library.projects[0].id
  );
}
