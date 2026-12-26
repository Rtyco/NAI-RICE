import { create } from 'zustand';
import {
  DEFAULT_MCP_PORT,
  MCP_CLIENTS,
  type McpActivityEntry,
  type McpClientInstallStatus,
  type McpClientKind,
  type McpServerStatus,
  type McpToolInfo,
} from '../core/ai/types';
import { mcpEndpointUrl } from '../core/ai/mcpConfig';
import { appCapabilities, studioMode, mcpApi, queueApi } from './desktop';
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

export type McpConsoleTab = 'console' | 'connect' | 'agent' | 'risu' | 'tools';
export type McpSubTab = 'console' | 'connect' | 'tools';
export type AiStudioSection = 'mcp' | 'agent' | 'risu';

export function sectionOfTab(tab: McpConsoleTab): AiStudioSection {
  if (tab === 'agent') return 'agent';
  if (tab === 'risu') return 'risu';
  return 'mcp';
}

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
  tools: McpToolInfo[];
  clientStatuses: McpClientInstallStatus[];
  unreadCount: number;
  activeTab: McpConsoleTab;
  lastMcpTab: McpSubTab;
  /** 설정하면 활동 콘솔을 해당 작업으로만 필터링한다. undefined면 전체 작업. */
  selectedProjectId?: string;
  selectedActivityId?: string;
  selectedToolName?: string;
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
  tools: [],
  clientStatuses: [],
  unreadCount: 0,
  activeTab: 'connect',
  lastMcpTab: 'connect',
  selectedClient: readSelectedClient(),
  busy: false,
  touchedProjects: {},
}));

const set = useMcpStore.setState;
const get = useMcpStore.getState;

let mcpInitialized = false;
let userPickedMcpTab = false;

export async function initializeMcp(): Promise<void> {
  if (mcpInitialized) return;
  mcpInitialized = true;
  try {
    const [status, activities, tools, clientStatuses] = await Promise.all([
      mcpApi().mcpStatus(),
      mcpApi().mcpActivities(),
      mcpApi().mcpTools(),
      mcpApi().mcpClientStatuses(),
    ]);
    const defaultSubTab: McpSubTab = activities.length > 0 ? 'console' : 'connect';
    set((state) => ({
      status,
      activities,
      tools,
      clientStatuses,
      selectedActivityId: activities[0]?.id,
      selectedToolName: tools[0]?.name,
      ...(!userPickedMcpTab && (state.activeTab === 'connect' || state.activeTab === 'console')
        ? { activeTab: defaultSubTab, lastMcpTab: defaultSubTab }
        : {}),
    }));
  } catch {
    // 초기화 실패는 무시하고 필요 시 수동 시작에서 알린다.
  }
}

export async function refreshMcpClients(): Promise<void> {
  try {
    const clientStatuses = await mcpApi().mcpClientStatuses();
    set({ clientStatuses });
  } catch {
    // 무시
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
        selectedActivityId: state.selectedActivityId ?? entry.id,
        unreadCount: !inMcp && entry.kind !== 'read' ? state.unreadCount + 1 : state.unreadCount,
        ...(entry.projectId
          ? {
              touchedProjects: { ...state.touchedProjects, [entry.projectId]: entry.timestamp },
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

export function setMcpTab(activeTab: McpConsoleTab): void {
  userPickedMcpTab = true;
  if (activeTab === 'console' || activeTab === 'connect' || activeTab === 'tools') {
    set({ activeTab, lastMcpTab: activeTab });
  } else {
    set({ activeTab });
  }
}

export function setAiStudioSection(section: AiStudioSection): void {
  userPickedMcpTab = true;
  if (section === 'mcp') {
    set({ activeTab: get().lastMcpTab });
  } else {
    set({ activeTab: section });
  }
}

export function selectMcpProject(projectId: string | undefined): void {
  set({ selectedProjectId: projectId });
  if (projectId) void loadGenerations(projectId);
}

/** 사이드바에서 작업을 다시 누르면 필터를 해제한다. */
export function toggleMcpProjectFilter(projectId: string): void {
  const next = get().selectedProjectId === projectId ? undefined : projectId;
  set({ selectedProjectId: next, activeTab: 'console' });
  if (next) void loadGenerations(next);
}

export function selectMcpActivity(selectedActivityId: string | undefined): void {
  set({ selectedActivityId });
}

export function openMcpToolPlayground(toolName?: string): void {
  set((state) => ({
    activeTab: 'tools',
    selectedToolName: toolName ?? state.selectedToolName ?? state.tools[0]?.name,
  }));
}

export async function openMcpAgentSettings(): Promise<void> {
  setWorkspaceMode('mcp');
  set({ activeTab: 'agent' });
}

export function selectMcpClient(client: McpClientKind): void {
  set({ selectedClient: client });
  saveUiState(MCP_CLIENT_KEY, client);
}

export async function enterMcpMode(): Promise<boolean> {
  const caps = appCapabilities();
  if (!studioMode(caps)) return false;
  if (useLayout.getState().workspaceMode === 'mcp') return true;
  if (caps.mcpAvailable && !(await confirmMcpRiskWarning())) return false;
  if (!caps.mcpAvailable) {
    const current = get().activeTab;
    if (!(
      (current === 'agent' && caps.agentAvailable) ||
      (current === 'risu' && caps.risuAvailable)
    ))
      setMcpTab(caps.risuAvailable ? 'risu' : 'agent');
  }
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
    void refreshMcpClients();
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

/** 긴급 중지: MCP 서버 중지 + 생성 큐 일시 중지를 한 번에 실행한다. */
export async function emergencyStopMcp(): Promise<void> {
  set({ busy: true });
  try {
    const [status] = await Promise.all([
      mcpApi().mcpStop(),
      queueApi()
        .pauseQueue()
        .catch(() => undefined),
    ]);
    set({ status });
    toast('긴급 중지: MCP 서버를 중지하고 생성 큐를 일시 중지했습니다.');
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
    await refreshMcpClients();
    toast('MCP 인증 토큰을 재발급했습니다. 연결된 클라이언트의 설정을 갱신하십시오.');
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

/** 1클릭 자동 연결: 주의 사항 확인 → 필요 시 서버 시작 → 클라이언트 설정 파일 안전 병합 */
export async function connectMcpClient(client: McpClientKind): Promise<boolean> {
  if (!(await confirmMcpRiskWarning())) return false;
  set({ busy: true });
  try {
    const port = useStore.getState().library?.settings.mcp.port ?? DEFAULT_MCP_PORT;
    if (!get().status.running) {
      const started = await mcpApi().mcpStart(port);
      set({ status: started });
    }
    const { status } = await mcpApi().mcpConnectClient(client);
    const [serverStatus, clientStatuses] = await Promise.all([
      mcpApi().mcpStatus(),
      mcpApi().mcpClientStatuses(),
    ]);
    set({ status: serverStatus, clientStatuses });
    toast(`${status.label}에 연결했습니다. ${status.restartHint}`);
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  } finally {
    set({ busy: false });
  }
}

export async function disconnectMcpClient(client: McpClientKind): Promise<void> {
  set({ busy: true });
  try {
    const { status, changed } = await mcpApi().mcpDisconnectClient(client);
    const clientStatuses = await mcpApi().mcpClientStatuses();
    set({ clientStatuses });
    toast(
      changed
        ? `${status.label} 연결을 해제했습니다. ${status.restartHint}`
        : `${status.label}에 등록된 NAI RICE 설정이 없습니다.`,
    );
  } catch (error) {
    toast(errorMessage(error), 'error');
  } finally {
    set({ busy: false });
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
    set({ activities: [], selectedActivityId: undefined, unreadCount: 0 });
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

/** MCP 모드에서 단축키(F5 등)가 참조할 작업 ID. */
export function resolveMcpProjectId(): string | undefined {
  const library = useStore.getState().library;
  if (!library?.projects.length) return undefined;
  const picked = get().selectedProjectId;
  if (picked && library.projects.some((item) => item.id === picked)) return picked;
  return undefined;
}
