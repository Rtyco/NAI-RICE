import { Icon } from '../../components/Icon';
import { setMcpTab, useMcpStore } from '../../mcpStore';
import { useRisuStore } from '../../risuStore';
import { useStore } from '../../store';
import { AiAgentSettingsPanel } from '../settings/AiAgentTab';
import { McpActivityConsole } from './McpActivityConsole';
import { McpApprovalBanner } from './McpApprovalBanner';
import { McpConnectPermissions } from './McpConnectPermissions';
import { McpServerBar } from './McpServerBar';
import { McpToolsPlayground } from './McpToolsPlayground';
import { RisuCardWorkspace } from './RisuCardWorkspace';

export function McpWorkspaceView() {
  const activeTab = useMcpStore((state) => state.activeTab);
  const activities = useMcpStore((state) => state.activities);
  const tools = useMcpStore((state) => state.tools);
  const status = useMcpStore((state) => state.status);
  const risuSummary = useRisuStore((state) => state.summary);
  const freeOnly = useStore((state) => state.library!.settings.mcp.freeOnly);

  return (
    <section className="mcp-console-view" aria-label="AI · MCP 콘솔">
      <McpServerBar />

      {status.error && <div className="missing-banner">⚠ MCP 서버 오류: {status.error}</div>}

      <div className="mcp-editor-tabs" role="tablist" aria-label="AI · MCP 콘솔 탭">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'console'}
          className={`mcp-editor-tab ${activeTab === 'console' ? 'active' : ''}`}
          onClick={() => setMcpTab('console')}
        >
          <Icon name="queue" size={14} />
          <span>활동 콘솔</span>
          <span className="mcp-tab-count">{activities.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'connect'}
          className={`mcp-editor-tab ${activeTab === 'connect' ? 'active' : ''}`}
          onClick={() => setMcpTab('connect')}
        >
          <Icon name="shield" size={14} />
          <span>연결 · 권한</span>
          {!freeOnly && <span className="mcp-tab-warn">유료 허용</span>}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'agent'}
          className={`mcp-editor-tab ${activeTab === 'agent' ? 'active' : ''}`}
          onClick={() => setMcpTab('agent')}
        >
          <Icon name="agent" size={14} />
          <span>AI 에이전트</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'risu'}
          className={`mcp-editor-tab ${activeTab === 'risu' ? 'active' : ''}`}
          onClick={() => setMcpTab('risu')}
        >
          <Icon name="card" size={14} />
          <span>Risu 카드</span>
          {risuSummary && (
            <span className={risuSummary.dirty ? 'mcp-tab-warn' : 'mcp-tab-count'}>
              {risuSummary.fields.name || '열림'}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'tools'}
          className={`mcp-editor-tab ${activeTab === 'tools' ? 'active' : ''}`}
          onClick={() => setMcpTab('tools')}
        >
          <Icon name="mcp" size={14} />
          <span>도구 테스트</span>
          <span className="mcp-tab-count">{tools.length || 15}</span>
        </button>
      </div>

      <McpApprovalBanner />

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
