import { useEffect, useRef, type ReactNode } from 'react';
import { CommandPaletteHost } from './components/CommandPalette';
import { ContextMenuHost } from './components/ContextMenu';
import { ErrorBoundary } from './components/ErrorBoundary';
import { DialogHost } from './components/Dialogs';
import { openDialog } from './components/dialogStack';
import { FREE_PROJECT_ID } from '../core/model/defaults';
import { DropZone } from './components/DropImport';
import { HistoryPanel } from './components/HistoryPanel';
import { Icon, type IconName } from './components/Icon';
import { QueueBar } from './components/QueueBar';
import { NewProjectDialog, Sidebar } from './components/Sidebar';
import { TitleBar } from './components/TitleBar';
import { EmptyState } from './components/ui';
import { appCapabilities } from './desktop';
import { importFromPicker } from './importers';
import { applyAppearance } from './theme';
import {
  dismissToast,
  initialize,
  openFree,
  openLibrary,
  setSettingsOpen,
  subscribeToMain,
  useStore,
} from './store';
import {
  agentDrawerOpenOf,
  hasSidePanel,
  historyShownOf,
  sidebarStageOf,
  sidePanelShownOf,
  useLayout,
  workspaceModeOf,
} from './layout';
import { initializeAgent, subscribeAgent } from './agentStore';
import { initializeMcp, subscribeMcp, useMcpStore } from './mcpStore';
import { initializeRisu, subscribeRisu } from './risuStore';
import { AiAgentDrawer } from './components/AiAgentDrawer';
import { LibraryView } from './views/LibraryView';
import { FreeView } from './views/FreeView';
import { ProjectView } from './views/ProjectView';
import { McpWorkspaceView } from './views/mcp/McpWorkspaceView';
import { FindPanel } from './components/FindPanel';
import { EdgePeek } from './components/EdgePeek';
import { FloatingPalette } from './components/FloatingPalette';
import { MobileShell } from './components/MobileShell';
import { PanelResizer } from './components/PanelResizer';
import { FreePromptPanel, ProjectPromptPanel, PromptPanelLayout } from './components/PromptPanel';
import { SettingsModal } from './views/SettingsModal';
import { useGlobalShortcuts } from './useGlobalShortcuts';
import { useMiddleClickScroll } from './useMiddleClickScroll';
import { checkForUpdate } from './updates';
import { showWhatsNewOnce } from './whatsNew';
import { askAboutPreviousWorkspace } from './workspaceMove';

function Toasts() {
  const toasts = useStore((state) => state.toasts);
  const busy = useStore((state) => state.busy);
  const hasPanel = useStore(hasSidePanel);
  const hasHistory = useStore(
    (state) => state.view.kind === 'project' || state.view.kind === 'free',
  );
  const panelShown = useLayout(sidePanelShownOf);
  const historyShown = useLayout(historyShownOf);
  const mcpMode = useLayout(workspaceModeOf) === 'mcp';
  const mcpInspectorVisible = useMcpStore(
    (state) => state.activeTab === 'console' && state.activities.length > 0,
  );
  const besidePanel = mcpMode ? mcpInspectorVisible && historyShown : hasPanel && panelShown;
  const besideHistory = !mcpMode && besidePanel && hasHistory && historyShown;
  return (
    <div
      className={`toast-stack ${besidePanel ? 'beside-panel' : ''} ${besideHistory ? 'beside-history' : ''}`}
      role="status"
    >
      {busy && <div className="toast busy">{busy}…</div>}
      {toasts.map((item) => (
        <div key={item.id} className={`toast ${item.kind}`}>
          <span>{item.message}</span>
          {item.action && (
            <button
              className="toast-action"
              onClick={() => {
                dismissToast(item.id);
                item.action?.onClick();
              }}
            >
              {item.action.label}
            </button>
          )}
          <button className="icon-button" onClick={() => dismissToast(item.id)} aria-label="닫기">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

/** 작업 화면 설정 줄의 칩. 줄이 좁아지면 아이콘만 남아 여기서 아이콘을 익힌다. */
const CHAIN_CHIPS: Array<{ icons: IconName[]; label: string; role: string }> = [
  { icons: ['preset'], label: '생성 설정', role: '모델 · 공통 프롬프트 · Steps' },
  { icons: ['character'], label: '캐릭터', role: '외형 · 의상 프롬프트' },
  { icons: ['pin'], label: '위치', role: '캐릭터 위치 (AI · 직접 지정)' },
  { icons: ['expand'], label: '해상도', role: '이미지 크기 (일반 생성)' },
  { icons: ['reference'], label: '인페인트', role: '참고 이미지 · 캔버스 (인페인트 모드)' },
  { icons: ['portrait', 'vibe'], label: '참고', role: '캐릭터 레퍼런스 (V4.5·V5) ⇄ 바이브 (V4.5)' },
  { icons: ['emotion'], label: '씬 모음', role: '씬 프롬프트' },
  {
    icons: ['border-line', 'upscale'],
    label: '자동 후처리',
    role: '생성할 때마다 구분선 지우기 · 다듬기',
  },
];

const WELCOME_LIBRARY: Array<{
  id: 'presets' | 'characters' | 'emotionSets' | 'characterReferences';
  icon: IconName;
  label: string;
  role: string;
}> = [
  { id: 'presets', icon: 'preset', label: '생성 설정', role: '모델 · 공통 프롬프트 · Steps' },
  { id: 'characters', icon: 'character', label: '캐릭터', role: '외형 · 의상 프롬프트' },
  { id: 'emotionSets', icon: 'emotion', label: '씬 모음', role: '씬 프롬프트 · 조합' },
  {
    id: 'characterReferences',
    icon: 'portrait',
    label: '캐릭터 레퍼런스',
    role: 'V4.5 · V5 참고 이미지',
  },
];

function Welcome() {
  const tokenStored = useStore((state) => state.token.stored);
  return (
    <EmptyState title="작업을 만들어 시작하십시오">
      <div className="welcome-steps">
        <div className={`welcome-step ${tokenStored ? 'done' : 'current'}`}>
          <span className="welcome-step-badge">{tokenStored ? '✓' : '1'}</span>
          <div className="welcome-step-body">
            <b>NovelAI 토큰 연결</b>
            <small>{tokenStored ? '연결됨' : '프로그램 설정에서 API 토큰을 등록합니다.'}</small>
          </div>
          <button
            className={tokenStored ? '' : 'accent'}
            onClick={() => setSettingsOpen(true, 'account')}
          >
            {tokenStored ? '계정 설정' : '토큰 연결'}
          </button>
        </div>
        <div className={`welcome-step ${tokenStored ? 'current' : ''}`}>
          <span className="welcome-step-badge">2</span>
          <div className="welcome-step-body">
            <b>첫 작업 시작</b>
            <small>일반 생성 작업으로 바로 시작하거나 기존 이미지·프로젝트를 불러옵니다.</small>
          </div>
          <div className="welcome-step-actions">
            <button
              className={tokenStored ? 'accent' : ''}
              onClick={() => void openDialog((close) => <NewProjectDialog close={close} />)}
            >
              ＋ 새 작업
            </button>
            <button className="with-icon" onClick={openFree}>
              <Icon name="sparkle" size={14} /> 자유 생성
            </button>
            <button onClick={() => void importFromPicker()}>파일 가져오기</button>
          </div>
        </div>
      </div>
      <div className="welcome-chain">
        {WELCOME_LIBRARY.map((section) => (
          <button key={section.id} onClick={() => openLibrary(section.id)}>
            <Icon name={section.icon} size={18} />
            <b>{section.label}</b>
            <small>{section.role}</small>
          </button>
        ))}
      </div>
      <section className="welcome-chips" aria-label="설정 줄 칩">
        <h3>설정 줄 칩</h3>
        <div>
          {CHAIN_CHIPS.map((chip) => (
            <div key={chip.label} className="welcome-chip">
              <span>
                {chip.icons.map((icon) => (
                  <Icon key={icon} name={icon} size={15} />
                ))}
                <b>{chip.label}</b>
              </span>
              <small>{chip.role}</small>
            </div>
          ))}
        </div>
      </section>
    </EmptyState>
  );
}

/** 패널을 접고 펴도 안의 화면까지 다시 그리지 않게 레이아웃은 바깥 틀만 구독한다. */
function AppShell({ children }: { children: ReactNode }) {
  const sidebar = useLayout(sidebarStageOf);
  const widthClass = useLayout((state) => state.widthClass);
  const agentOpen = useLayout(agentDrawerOpenOf) && appCapabilities().agentAvailable;
  const peek = useLayout((state) => state.peek);
  const peekPart = useLayout((state) => state.peekPart);
  return (
    <main
      className={`app-shell width-${widthClass} sidebar-${sidebar} ${agentOpen ? 'agent-open' : ''} ${peek ? `peek-${peek}` : ''} ${peekPart ? `peek-only-${peekPart}` : ''}`}
    >
      {children}
    </main>
  );
}

function SidebarResizer() {
  const open = useLayout((state) => sidebarStageOf(state) === 'open');
  return open ? <PanelResizer panel="sidebar" /> : null;
}

function AgentDrawerHost({ hasLibrary }: { hasLibrary: boolean }) {
  const open = useLayout(agentDrawerOpenOf) && appCapabilities().agentAvailable;
  if (!hasLibrary || !appCapabilities().agentAvailable) return null;
  return (
    <>
      {open && <PanelResizer panel="ai-agent" />}
      <AiAgentDrawer open={open} />
    </>
  );
}

function MainWorkspace({
  ready,
  hasLibrary,
  normalContent,
}: {
  ready: boolean;
  hasLibrary: boolean;
  normalContent: ReactNode;
}) {
  const mode = useLayout(workspaceModeOf);
  if (mode === 'mcp') {
    return (
      <ErrorBoundary resetKey="mcp">
        <div className="view-transition" key="mcp">
          {!ready || !hasLibrary ? (
            <p className="hint pad">
              {ready ? '작업 폴더를 열 수 없습니다.' : '작업 폴더를 여는 중…'}
            </p>
          ) : (
            <McpWorkspaceView />
          )}
        </div>
      </ErrorBoundary>
    );
  }
  return <>{normalContent}</>;
}

export default function App() {
  const ready = useStore((state) => state.ready);
  const view = useStore((state) => state.view);
  const hasLibrary = useStore((state) => Boolean(state.library));
  const settingsOpen = useStore((state) => state.settingsOpen);
  const appearance = useStore((state) => state.library?.settings.appearance);
  const autoCheck = useStore((state) => state.library?.settings.update.autoCheck);
  const projectExists = useStore(
    (state) =>
      view.kind === 'project' &&
      Boolean(state.library?.projects.some((item) => item.id === view.projectId)),
  );

  useEffect(() => subscribeToMain(), []);
  useEffect(() => (appCapabilities().mcpAvailable ? subscribeMcp() : undefined), []);
  useEffect(() => (appCapabilities().agentAvailable ? subscribeAgent() : undefined), []);
  useEffect(() => (appCapabilities().risuAvailable ? subscribeRisu() : undefined), []);
  useEffect(() => {
    void initialize().then(() => {
      const caps = appCapabilities();
      if (caps.mcpAvailable) void initializeMcp();
      if (caps.agentAvailable) void initializeAgent();
      if (caps.risuAvailable) void initializeRisu();
    });
  }, []);
  useGlobalShortcuts();
  useMiddleClickScroll();

  const checkedUpdate = useRef(false);
  useEffect(() => {
    if (!ready || autoCheck === undefined || checkedUpdate.current) return;
    checkedUpdate.current = true;
    // 두 창이 겹치지 않게 안내를 닫은 뒤 업데이트를 확인한다.
    void askAboutPreviousWorkspace()
      .then(showWhatsNewOnce)
      .then(() => (autoCheck ? checkForUpdate() : undefined));
  }, [ready, autoCheck]);

  useEffect(() => {
    if (appearance) applyAppearance(appearance);
  }, [appearance]);

  const viewKey =
    view.kind === 'project'
      ? `project:${view.projectId}`
      : view.kind === 'library'
        ? `library:${view.section}:${view.itemId ?? ''}`
        : view.kind;
  // 라이브러리 안에서 항목만 바꿀 때는 전환 효과를 주지 않는다.
  const transitionKey = view.kind === 'library' ? `library:${view.section}` : viewKey;

  return (
    <>
      <TitleBar />
      <AppShell>
        {hasLibrary ? <Sidebar /> : <aside className="sidebar" />}
        <SidebarResizer />
        <div className="main-area">
          <MainWorkspace
            ready={ready}
            hasLibrary={hasLibrary}
            normalContent={
              <ErrorBoundary resetKey={viewKey}>
                <div className="view-transition" key={transitionKey}>
                  {!ready || !hasLibrary ? (
                    <p className="hint pad">
                      {ready ? '작업 폴더를 열 수 없습니다.' : '작업 폴더를 여는 중…'}
                    </p>
                  ) : view.kind === 'project' && projectExists ? (
                    <PromptPanelLayout
                      panel={<ProjectPromptPanel projectId={view.projectId} />}
                      history={<HistoryPanel projectId={view.projectId} />}
                    >
                      <ProjectView projectId={view.projectId} />
                    </PromptPanelLayout>
                  ) : view.kind === 'free' ? (
                    <PromptPanelLayout
                      panel={<FreePromptPanel />}
                      history={<HistoryPanel projectId={FREE_PROJECT_ID} />}
                    >
                      <FreeView />
                    </PromptPanelLayout>
                  ) : view.kind === 'library' ? (
                    <LibraryView section={view.section} itemId={view.itemId} />
                  ) : (
                    <Welcome />
                  )}
                </div>
              </ErrorBoundary>
            }
          />
        </div>
        <QueueBar />
        <MobileShell />
        <AgentDrawerHost hasLibrary={hasLibrary} />
        <EdgePeek />
        <FloatingPalette />
        <Toasts />
        {settingsOpen && hasLibrary && <SettingsModal />}
        <DialogHost />
        <CommandPaletteHost />
        <FindPanel />
        <ContextMenuHost />
        <DropZone />
      </AppShell>
    </>
  );
}
