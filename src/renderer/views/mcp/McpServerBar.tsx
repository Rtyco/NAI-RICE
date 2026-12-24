import { MCP_CLIENTS } from '../../../core/ai/types';
import { isActive } from '../../../core/jobs/JobLifecycle';
import { Icon } from '../../components/Icon';
import { Menu } from '../../components/ui';
import { appCapabilities, libraryApi } from '../../desktop';
import { historyShownOf, toggleHistory, useLayout } from '../../layout';
import {
  connectMcpClient,
  copyMcpConfig,
  emergencyStopMcp,
  selectMcpClient,
  setMcpTab,
  startMcpServer,
  stopMcpServer,
  useMcpStore,
} from '../../mcpStore';
import { confirmMcpRiskWarning } from '../../mcpWarning';
import { run, setSettingsOpen, toast, useStore } from '../../store';

/**
 * LM Studio / Docker Desktop 스타일의 전역 로컬 MCP 서버 제어 바.
 * 일반 모드의 프로젝트 헤더·생성 칩(ChainBar)과 시각적으로 완전히 구분된다.
 */
export function McpServerBar() {
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);
  const activeTab = useMcpStore((state) => state.activeTab);
  const selectedClient = useMcpStore((state) => state.selectedClient);
  const mcp = useStore((state) => state.library!.settings.mcp);
  const queue = useStore((state) => state.queue);
  const inspectorOpen = useLayout(historyShownOf);

  const hasActiveQueue = queue.jobs.some((job) => isActive(job.status));
  const clientInfo = MCP_CLIENTS.find((item) => item.id === selectedClient) ?? MCP_CLIENTS[0];

  const copyEndpoint = () =>
    void navigator.clipboard
      .writeText(status.url)
      .then(() => toast(`엔드포인트 주소를 복사했습니다: ${status.url}`));

  return (
    <header className="mcp-server-bar">
      <button
        type="button"
        className={`mcp-power-btn ${status.running ? 'running' : ''}`}
        disabled={busy}
        aria-pressed={status.running}
        title={status.running ? 'MCP 서버 중지' : 'MCP 서버 시작'}
        onClick={() => void (status.running ? stopMcpServer() : startMcpServer(mcp.port))}
      >
        <span className={`mcp-dot ${status.running ? 'running' : status.error ? 'error' : ''}`} />
        <span>{status.running ? '서버 실행 중' : '서버 중지됨'}</span>
        <Icon name={status.running ? 'pause' : 'play'} size={12} />
      </button>

      <button
        type="button"
        className="mcp-endpoint-pill mono"
        title="엔드포인트 주소 복사"
        onClick={copyEndpoint}
      >
        {status.url}
      </button>

      <span className="mcp-stat-pill" title="이번 실행 동안 처리한 MCP 요청 수">
        요청 <b>{status.requestCount}</b>
      </span>

      <div className="mcp-policy-summary">
        <button
          type="button"
          className={`mcp-policy-badge ${mcp.freeOnly ? 'safe' : 'warn'}`}
          title="권한 · 안전장치 열기"
          onClick={() => setMcpTab('connect')}
        >
          <Icon name="shield" size={12} />
          <span>{mcp.freeOnly ? 'Opus 무료만' : '유료 허용'}</span>
        </button>
        {mcp.pauseOnEnqueue && (
          <button
            type="button"
            className="mcp-policy-badge"
            title="권한 · 안전장치 열기"
            onClick={() => setMcpTab('connect')}
          >
            승인 후 생성
          </button>
        )}
        {!mcp.allowWrite && (
          <button
            type="button"
            className="mcp-policy-badge"
            title="권한 · 안전장치 열기"
            onClick={() => setMcpTab('connect')}
          >
            읽기 전용
          </button>
        )}
      </div>

      <div className="header-spacer" />

      <div className="mcp-server-actions">
        <button
          type="button"
          className="with-icon"
          title={`${clientInfo.label} 설정 복사`}
          onClick={() => void copyMcpConfig(selectedClient)}
        >
          <Icon name="copy" size={13} />
          <span className="mcp-bar-label">{clientInfo.shortLabel} 설정 복사</span>
        </button>
        <Menu
          label="▾"
          items={[
            ...MCP_CLIENTS.map((client) => ({
              label: `${client.label} 자동 연결`,
              onSelect: () => {
                selectMcpClient(client.id);
                void connectMcpClient(client.id);
              },
            })),
            'divider' as const,
            ...MCP_CLIENTS.map((client) => ({
              label: `${client.label} 수동 설정 복사`,
              onSelect: () => {
                selectMcpClient(client.id);
                void copyMcpConfig(client.id);
              },
            })),
          ]}
        />
        {(status.running || hasActiveQueue) && (
          <button
            type="button"
            className="with-icon danger-quiet"
            disabled={busy}
            title="MCP 서버를 중지하고 생성 큐를 즉시 일시 중지"
            onClick={() => void emergencyStopMcp()}
          >
            <Icon name="close" size={13} />
            <span className="mcp-bar-label">긴급 중지</span>
          </button>
        )}
        <Menu
          label="⋯"
          items={[
            { label: 'MCP 서버 설정', onSelect: () => setSettingsOpen(true, 'mcp') },
            {
              label: '외부 AI 주의 사항 다시 보기',
              onSelect: () => void confirmMcpRiskWarning({ force: true }),
            },
            ...(appCapabilities().canOpenFolders
              ? [
                  'divider' as const,
                  {
                    label: '작업 폴더 열기',
                    onSelect: () =>
                      void run('폴더를 여는 중', () =>
                        libraryApi().openInExplorer({ kind: 'root' }),
                      ),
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
            aria-label="호출 인스펙터 토글"
            onClick={toggleHistory}
          >
            <Icon name="panel-right" size={16} />
          </button>
        )}
      </div>
    </header>
  );
}
