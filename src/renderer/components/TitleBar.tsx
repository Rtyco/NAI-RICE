import { useEffect } from 'react';
import { appCapabilities, libraryApi, studioMode } from '../desktop';
import { sectionInfo } from '../sections';
import {
  agentDrawerOpenOf,
  cycleSidebar,
  focusingOf,
  setWorkspaceMode,
  sidebarStageOf,
  stageTitle,
  toggleAgentDrawer,
  toggleFocusMode,
  useLayout,
  workspaceModeOf,
} from '../layout';
import { useAgentStore } from '../agentStore';
import { enterMcpMode, useMcpStore } from '../mcpStore';
import { canToggleWebFullscreen, toggleWebFullscreen, usePwaState } from '../pwaInstall';
import { run, setSettingsOpen, useStore, type StoreState } from '../store';
import { openCommandPalette } from './commandPaletteStore';
import { Icon } from './Icon';

/** 예: 작업 › 리나 › 기쁨 */
function locationOf({ library, view, detailEmotionId }: StoreState): string {
  if (!library) return '';
  if (view.kind === 'free') return '자유 생성';
  if (view.kind === 'project') {
    const project = library.projects.find((item) => item.id === view.projectId);
    if (!project) return '';
    const emotion = detailEmotionId
      ? library.emotionSets
          .find((item) => item.id === project.emotionSetId)
          ?.emotions.find((item) => item.id === detailEmotionId)
      : undefined;
    return ['작업', project.name, emotion?.name].filter(Boolean).join(' › ');
  }
  if (view.kind === 'library') {
    const items = library[view.section] as Array<{ id: string; name: string }>;
    const item = items.find((entry) => entry.id === view.itemId) ?? items[0];
    return ['라이브러리', sectionInfo(view.section).label, item?.name].filter(Boolean).join(' › ');
  }
  return '';
}

const MCP_TAB_LABELS = {
  console: 'MCP 서버 › 활동',
  connect: 'MCP 서버 › 연결 · 권한',
  tools: 'MCP 서버 › 도구 관리',
  agent: '에이전트 설정',
  risu: 'Risu 카드',
} as const;

/** 오른쪽 끝에는 Windows 창 버튼이 겹친다(`titleBarOverlay`). */
export function TitleBar() {
  const caps = appCapabilities();
  const studio = studioMode(caps);
  const workspaceMode = useLayout(workspaceModeOf);
  const isPhone = useLayout((state) => state.widthClass === 'phone');
  const sidebar = useLayout(sidebarStageOf);
  const focusing = useLayout(focusingOf);
  const pwaStandalone = usePwaState((state) => state.standalone);
  const pwaFullscreen = usePwaState((state) => state.fullscreen);
  const showWebFullscreen = caps.runtime === 'web' && !pwaStandalone && canToggleWebFullscreen();
  const agentOpen = useLayout(agentDrawerOpenOf);
  const agentRunning = useAgentStore((state) => state.session.running);
  const agentApproval = useAgentStore((state) => Boolean(state.session.pendingApproval));
  const saveState = useStore((state) => state.saveState);
  const location = useStore(locationOf);
  const version = useStore((state) => state.version);
  useEffect(() => {
    document.title = /-(dev|test)$/.test(version) ? `NAI RICE v${version}` : 'NAI RICE';
  }, [version]);
  const update = useStore((state) => state.update);
  const mcpRunning = useMcpStore((state) => state.status.running);
  const mcpPort = useMcpStore((state) => state.status.port);
  const mcpError = useMcpStore((state) => state.status.error);
  const unreadMcp = useMcpStore((state) => state.unreadCount);
  const mcpTab = useMcpStore((state) => state.activeTab);
  const mcpProjectId = useMcpStore((state) => state.selectedProjectId);
  const mcpProjectName = useStore(
    (state) => state.library?.projects.find((item) => item.id === mcpProjectId)?.name,
  );
  const displayLocation =
    workspaceMode === 'mcp'
      ? [
          caps.mcpAvailable ? 'AI · MCP' : undefined,
          MCP_TAB_LABELS[mcpTab],
          mcpTab === 'console' ? mcpProjectName : undefined,
        ]
          .filter(Boolean)
          .join(' › ')
      : location;
  return (
    <div className="titlebar">
      {!isPhone && (
        <button
          className="icon-button titlebar-toggle"
          title={stageTitle('사이드바', 'sidebarStage', sidebar, 'Ctrl+B')}
          aria-label={stageTitle('사이드바', 'sidebarStage', sidebar)}
          data-panel-toggle
          onClick={cycleSidebar}
        >
          <Icon name="sidebar" size={16} />
        </button>
      )}
      <strong className={`titlebar-brand ${studio ? 'has-mode-switch' : ''}`}>NAI RICE</strong>
      {update?.newer ? (
        <button
          className="update-badge"
          title="새 버전 보기"
          onClick={() => setSettingsOpen(true, 'info')}
        >
          새 버전 {update.latest}
        </button>
      ) : (
        version && <small className="titlebar-version">v{version}</small>
      )}
      {studio && (
        <div className="workspace-mode-switch" role="group" aria-label="작업 모드">
          <button
            type="button"
            className={workspaceMode === 'normal' ? 'active' : ''}
            aria-pressed={workspaceMode === 'normal'}
            title="일반 모드 (Ctrl+Shift+M)"
            onClick={() => setWorkspaceMode('normal')}
          >
            일반
          </button>
          <button
            type="button"
            className={workspaceMode === 'mcp' ? 'active' : ''}
            aria-pressed={workspaceMode === 'mcp'}
            title={
              !caps.mcpAvailable
                ? `${studio.label} (Ctrl+Shift+M)`
                : `AI · MCP 모드 · ${mcpRunning ? `MCP 실행 중 (:${mcpPort})` : 'MCP 중지됨'} (Ctrl+Shift+M)`
            }
            onClick={() => void enterMcpMode()}
          >
            {caps.mcpAvailable && (
              <span className={`mcp-dot ${mcpRunning ? 'running' : mcpError ? 'error' : ''}`} />
            )}
            <span>{studio.label}</span>
            {unreadMcp > 0 && workspaceMode !== 'mcp' && (
              <span className="mcp-unread-badge">{unreadMcp > 99 ? '99+' : unreadMcp}</span>
            )}
          </button>
        </div>
      )}
      {saveState === 'error' && (
        <span className="save-indicator error" title="작업 폴더에 저장하지 못했습니다">
          저장 실패
        </span>
      )}
      <button
        className="titlebar-command"
        title={displayLocation ? `${displayLocation} · 빠른 실행 (Ctrl+K)` : '빠른 실행 (Ctrl+K)'}
        aria-label="빠른 실행"
        onClick={openCommandPalette}
      >
        <Icon name="search" size={14} />
        <span className="titlebar-command-text">
          {displayLocation ? (
            <>
              <span className="titlebar-command-loc">{displayLocation}</span>
              <span className="titlebar-command-hint"> · 검색</span>
            </>
          ) : (
            <span className="titlebar-command-hint">명령, 작업, 씬 검색…</span>
          )}
        </span>
        <kbd className="titlebar-kbd">Ctrl+K</kbd>
      </button>
      <div className="titlebar-actions">
        {caps.agentAvailable && (
          <button
            className={`titlebar-action titlebar-agent-btn ${agentOpen ? 'active' : ''} ${agentRunning ? 'agent-running' : ''} ${agentApproval ? 'agent-approval' : ''}`}
            title={
              agentApproval
                ? 'AI 채팅 · 승인 대기 (Ctrl+Shift+A)'
                : agentOpen
                  ? 'AI 채팅 닫기 (Ctrl+Shift+A)'
                  : 'AI 채팅 열기 (Ctrl+Shift+A)'
            }
            aria-label="AI 채팅"
            aria-pressed={agentOpen}
            onClick={toggleAgentDrawer}
          >
            <Icon name="agent" size={16} />
            <span className="titlebar-agent-label">AI 채팅</span>
          </button>
        )}
        <button
          className={`titlebar-action titlebar-desktop-only ${focusing ? 'active' : ''}`}
          title={focusing ? '집중 모드 끝내기 (Tab)' : '집중 모드 (Tab)'}
          aria-label="집중 모드"
          aria-pressed={focusing}
          onClick={toggleFocusMode}
        >
          <Icon name={focusing ? 'focus-exit' : 'focus'} size={16} />
        </button>
        {caps.canOpenFolders && (
          <button
            className="titlebar-action titlebar-desktop-only"
            title="작업 폴더 열기"
            aria-label="작업 폴더 열기"
            onClick={() =>
              void run('폴더를 여는 중', () => libraryApi().openInExplorer({ kind: 'root' }))
            }
          >
            <Icon name="folder" size={16} />
          </button>
        )}
        {showWebFullscreen && (
          <button
            className={`titlebar-action ${pwaFullscreen ? 'active' : ''}`}
            title={pwaFullscreen ? '전체 화면 끝내기' : '전체 화면'}
            aria-label={pwaFullscreen ? '전체 화면 끝내기' : '전체 화면'}
            aria-pressed={pwaFullscreen}
            onClick={() => void toggleWebFullscreen()}
          >
            <Icon name={pwaFullscreen ? 'focus-exit' : 'expand'} size={16} />
          </button>
        )}
        <button
          className="titlebar-action"
          title="프로그램 설정 (Ctrl+,)"
          aria-label="프로그램 설정"
          onClick={() => setSettingsOpen(true)}
        >
          <Icon name="settings" size={16} />
        </button>
      </div>
    </div>
  );
}
