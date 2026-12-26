import { useRef } from 'react';
import { validateAgentEndpointUrl } from '../../../core/ai/agentSecurity';
import { isActive } from '../../../core/jobs/JobLifecycle';
import { confirmDialog } from '../../components/dialogStack';
import { Icon } from '../../components/Icon';
import { Menu } from '../../components/ui';
import { useAiStudioHeaderFit } from '../../components/useHeaderFit';
import { testAgentConnection, useAgentStore } from '../../agentStore';
import { appCapabilities, libraryApi } from '../../desktop';
import { historyShownOf, setAgentDrawerOpen, toggleHistory, useLayout } from '../../layout';
import {
  emergencyStopMcp,
  sectionOfTab,
  setAiStudioSection,
  setMcpTab,
  startMcpServer,
  stopMcpServer,
  useMcpStore,
} from '../../mcpStore';
import { confirmMcpRiskWarning } from '../../mcpWarning';
import {
  attachOpenRisuCardToAgent,
  closeRisuCard,
  createNewRisuCard,
  exportRisuCard,
  openRisuCardFromDialog,
  useRisuStore,
} from '../../risuStore';
import { run, setSettingsOpen, toast, useStore } from '../../store';
import { AiAgentSettingsPanel } from '../settings/AiAgentTab';
import { McpActivityConsole } from './McpActivityConsole';
import { McpApprovalBanner } from './McpApprovalBanner';
import { McpConnectPermissions } from './McpConnectPermissions';
import { McpToolsPlayground } from './McpToolsPlayground';
import { RisuCardWorkspace } from './RisuCardWorkspace';

function McpHeaderActions() {
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);
  const activeTab = useMcpStore((state) => state.activeTab);
  const mcp = useStore((state) => state.library!.settings.mcp);
  const queue = useStore((state) => state.queue);
  const inspectorOpen = useLayout(historyShownOf);

  const hasActiveQueue = queue.jobs.some((job) => isActive(job.status));

  const copyEndpoint = () =>
    void navigator.clipboard
      .writeText(status.url)
      .then(() => toast(`엔드포인트 주소를 복사했습니다: ${status.url}`));

  return (
    <div className="ai-studio-actions">
      <button
        type="button"
        className={`mcp-power-btn ${status.running ? 'running' : ''}`}
        disabled={busy}
        aria-pressed={status.running}
        title={status.running ? 'MCP 서버 중지' : 'MCP 서버 시작'}
        onClick={() => void (status.running ? stopMcpServer() : startMcpServer(mcp.port))}
      >
        <span className={`mcp-dot ${status.running ? 'running' : status.error ? 'error' : ''}`} />
        <span>{status.running ? '실행 중' : '중지됨'}</span>
        <Icon name={status.running ? 'pause' : 'play'} size={12} />
      </button>

      <button
        type="button"
        className="mcp-endpoint-pill mono"
        title="엔드포인트 복사"
        onClick={copyEndpoint}
      >
        {status.url}
      </button>

      <span className="mcp-stat-pill ai-bar-extra" title="처리한 MCP 요청 수">
        요청 <b>{status.requestCount}</b>
      </span>

      <button
        type="button"
        className={`mcp-policy-badge ai-bar-extra ${mcp.freeOnly ? 'safe' : 'warn'}`}
        title="연결 · 권한"
        onClick={() => setMcpTab('connect')}
      >
        <Icon name="shield" size={12} />
        <span>{mcp.freeOnly ? 'Opus 무료만' : '유료 허용'}</span>
      </button>

      {(status.running || hasActiveQueue) && (
        <button
          type="button"
          className="with-icon danger-quiet"
          disabled={busy}
          title="긴급 중지"
          onClick={() => void emergencyStopMcp()}
        >
          <Icon name="close" size={13} />
          <span className="ai-bar-label">긴급 중지</span>
        </button>
      )}

      <Menu
        label="⋯"
        items={[
          { label: 'MCP 서버 설정', onSelect: () => setSettingsOpen(true, 'mcp') },
          {
            label: '외부 AI 주의 사항',
            onSelect: () => void confirmMcpRiskWarning({ force: true }),
          },
          ...(appCapabilities().canOpenFolders
            ? [
                'divider' as const,
                {
                  label: '작업 폴더 열기',
                  onSelect: () =>
                    void run('폴더를 여는 중', () => libraryApi().openInExplorer({ kind: 'root' })),
                },
              ]
            : []),
        ]}
      />

      {activeTab === 'console' && (
        <button
          type="button"
          className={`icon-button ${inspectorOpen ? 'active' : ''}`}
          title={inspectorOpen ? '호출 인스펙터 닫기 (F8)' : '호출 인스펙터 열기 (F8)'}
          aria-label="호출 인스펙터"
          onClick={toggleHistory}
        >
          <Icon name="panel-right" size={16} />
        </button>
      )}
    </div>
  );
}

function AgentHeaderActions() {
  const agent = useStore((state) => state.library!.settings.agent);
  const testing = useAgentStore((state) => state.testing);
  const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);

  const trust = !endpoint.ok
    ? { label: 'URL 오류', cls: 'warn', title: endpoint.error }
    : endpoint.trust === 'local'
      ? { label: '로컬', cls: 'safe', title: endpoint.notice }
      : endpoint.trust === 'cloud-paid'
        ? {
            label: agent.provider === 'vertex' ? 'Vertex' : '유료 API',
            cls: 'safe',
            title: endpoint.notice,
          }
        : { label: '주의', cls: 'warn', title: endpoint.notice };

  return (
    <div className="ai-studio-actions">
      <span className={`pill ${trust.cls}`} title={trust.title}>
        {trust.label}
      </span>
      <button
        type="button"
        className="with-icon"
        disabled={testing || !endpoint.ok}
        onClick={() => void testAgentConnection()}
      >
        <Icon name="refresh" size={13} />
        <span>{testing ? '확인 중…' : '연결 테스트'}</span>
      </button>
      <button
        type="button"
        className="accent with-icon"
        title="AI 에이전트 열기 (Ctrl+Shift+A)"
        onClick={() => setAgentDrawerOpen(true)}
      >
        <Icon name="agent" size={13} />
        <span>채팅 열기</span>
      </button>
    </div>
  );
}

function RisuHeaderActions() {
  const summary = useRisuStore((state) => state.summary);
  const busy = useRisuStore((state) => state.busy);

  if (!summary) {
    return (
      <div className="ai-studio-actions">
        <button
          type="button"
          className="accent with-icon"
          disabled={busy}
          onClick={() => void openRisuCardFromDialog()}
        >
          <Icon name="folder" size={13} />
          <span>카드 열기</span>
        </button>
        <button
          type="button"
          className="with-icon"
          disabled={busy}
          onClick={() => void createNewRisuCard()}
        >
          <Icon name="plus" size={13} />
          <span>새 카드</span>
        </button>
      </div>
    );
  }

  const extras = summary.preservedExtras;
  const preservedParts = [
    extras.customScriptCount > 0 ? `정규식 ${extras.customScriptCount}` : '',
    extras.triggerCount > 0 ? `트리거 ${extras.triggerCount}` : '',
    extras.nonImageAssetCount > 0 ? `비이미지 에셋 ${extras.nonImageAssetCount}` : '',
    extras.otherZipFileCount > 0 ? `기타 파일 ${extras.otherZipFileCount}` : '',
  ].filter(Boolean);

  const onCloseCard = async () => {
    if (summary.dirty) {
      const ok = await confirmDialog({
        title: 'Risu 카드 닫기',
        message: <p>내보내지 않은 수정 사항이 있습니다. 저장하지 않고 닫으시겠습니까?</p>,
        confirmLabel: '닫기',
        danger: true,
      });
      if (!ok) return;
    }
    void closeRisuCard();
  };

  return (
    <div className="ai-studio-actions">
      <span className="pill">{summary.format.toUpperCase()}</span>
      {summary.dirty && <span className="pill warn">수정됨</span>}
      {(extras.hasRisuExtensions || preservedParts.length > 0) && (
        <span
          className="pill safe ai-bar-extra"
          title={
            preservedParts.length ? `원본 보존: ${preservedParts.join(' · ')}` : '원본 확장 보존'
          }
        >
          확장 보존 ✓
        </span>
      )}
      {appCapabilities().agentAvailable && (
        <button
          type="button"
          className="with-icon"
          title="에이전트에 첨부"
          onClick={() => void attachOpenRisuCardToAgent()}
        >
          <Icon name="agent" size={13} />
          <span className="ai-bar-label">에이전트 첨부</span>
        </button>
      )}
      <button
        type="button"
        className="accent with-icon"
        disabled={busy}
        onClick={() => void exportRisuCard('charx')}
      >
        <Icon name="export" size={13} />
        <span>CHARX 저장</span>
      </button>
      <Menu
        label="⋯"
        items={[
          {
            label: 'PNG 카드로 저장',
            disabled: busy,
            onSelect: () => void exportRisuCard('png'),
          },
          {
            label: 'JSON 카드로 저장',
            disabled: busy,
            onSelect: () => void exportRisuCard('json'),
          },
          'divider',
          {
            label: '새 카드',
            disabled: busy,
            onSelect: () => void createNewRisuCard(),
          },
          {
            label: '다른 카드 열기',
            disabled: busy,
            onSelect: () => void openRisuCardFromDialog(),
          },
          'divider',
          {
            label: '카드 닫기',
            danger: true,
            onSelect: () => void onCloseCard(),
          },
        ]}
      />
    </div>
  );
}

export function McpWorkspaceView() {
  const caps = appCapabilities();
  const activeTab = useMcpStore((state) => state.activeTab);
  const activities = useMcpStore((state) => state.activities);
  const tools = useMcpStore((state) => state.tools);
  const status = useMcpStore((state) => state.status);
  const risuSummary = useRisuStore((state) => state.summary);
  const risuCardCount = useRisuStore((state) => state.cards.length);
  const freeOnly = useStore((state) => state.library!.settings.mcp.freeOnly);
  const section = sectionOfTab(activeTab);
  const headerRef = useRef<HTMLElement>(null);
  useAiStudioHeaderFit(headerRef, section);

  return (
    <section className="mcp-console-view" aria-label={caps.mcpAvailable ? 'AI · MCP' : '작업 모드'}>
      <header ref={headerRef} className="ai-studio-header">
        <div className="ai-studio-sections" role="tablist" aria-label="구역">
          {caps.mcpAvailable && (
            <button
              type="button"
              role="tab"
              aria-selected={section === 'mcp'}
              className={section === 'mcp' ? 'active' : ''}
              onClick={() => setAiStudioSection('mcp')}
            >
              <span
                className={`mcp-dot ${status.running ? 'running' : status.error ? 'error' : ''}`}
              />
              <span>MCP 서버</span>
            </button>
          )}

          {caps.agentAvailable && (
            <button
              type="button"
              role="tab"
              aria-selected={section === 'agent'}
              className={section === 'agent' ? 'active' : ''}
              onClick={() => setAiStudioSection('agent')}
            >
              <Icon name="agent" size={14} />
              <span>에이전트 설정</span>
            </button>
          )}

          {caps.risuAvailable && (
            <button
              type="button"
              role="tab"
              aria-selected={section === 'risu'}
              className={section === 'risu' ? 'active' : ''}
              onClick={() => setAiStudioSection('risu')}
            >
              <Icon name="card" size={14} />
              <span>Risu 카드</span>
              {risuCardCount > 0 ? (
                <span className={risuSummary?.dirty ? 'mcp-tab-warn' : 'mcp-tab-count'}>
                  {risuCardCount}
                </span>
              ) : (
                risuSummary && (
                  <span className={risuSummary.dirty ? 'mcp-tab-warn' : 'mcp-tab-count'}>
                    {risuSummary.fields.name || risuSummary.sourceName}
                  </span>
                )
              )}
            </button>
          )}
        </div>

        <div className="header-spacer" />

        {section === 'mcp' && <McpHeaderActions />}
        {section === 'agent' && <AgentHeaderActions />}
        {section === 'risu' && <RisuHeaderActions />}
      </header>

      {section === 'mcp' && status.error && (
        <div className="missing-banner">⚠ MCP 서버 오류: {status.error}</div>
      )}

      {section === 'mcp' && (
        <div className="mcp-subtabs" role="tablist" aria-label="MCP 서버 하위 탭">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'connect'}
            className={`mcp-subtab ${activeTab === 'connect' ? 'active' : ''}`}
            onClick={() => setMcpTab('connect')}
          >
            <Icon name="shield" size={13} />
            <span>연결 · 권한</span>
            {!freeOnly && <span className="mcp-tab-warn">유료 허용</span>}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'tools'}
            className={`mcp-subtab ${activeTab === 'tools' ? 'active' : ''}`}
            onClick={() => setMcpTab('tools')}
          >
            <Icon name="mcp" size={13} />
            <span>도구 관리</span>
            <span className="mcp-tab-count">{tools.length || 19}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'console'}
            className={`mcp-subtab ${activeTab === 'console' ? 'active' : ''}`}
            onClick={() => setMcpTab('console')}
          >
            <Icon name="history" size={13} />
            <span>활동</span>
            <span className="mcp-tab-count">{activities.length}</span>
          </button>
        </div>
      )}

      {caps.mcpAvailable && <McpApprovalBanner />}

      <div className="mcp-console-body">
        {activeTab === 'console' && <McpActivityConsole />}
        {activeTab === 'connect' && <McpConnectPermissions />}
        {activeTab === 'agent' && <AiAgentSettingsPanel layout="wide" />}
        {activeTab === 'risu' && <RisuCardWorkspace />}
        {activeTab === 'tools' && <McpToolsPlayground />}
      </div>
    </section>
  );
}
