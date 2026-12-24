import { useEffect, useState, type ReactNode } from 'react';
import { MCP_CLIENTS, type McpConfigSnippet } from '../../../core/ai/types';
import { Icon, type IconName } from '../../components/Icon';
import { mcpApi } from '../../desktop';
import { cyclePromptPanel, promptPanelStageOf, stageTitle, useLayout } from '../../layout';
import { copyMcpConfig, regenerateMcpToken, selectMcpClient, useMcpStore } from '../../mcpStore';
import { confirmMcpRiskWarning } from '../../mcpWarning';
import { setSettingsOpen } from '../../store';

const TOOL_GROUPS: Array<{ label: string; tools: string[] }> = [
  {
    label: '읽기',
    tools: [
      'list_projects',
      'get_project',
      'list_library',
      'get_queue_status',
      'get_scene_results',
    ],
  },
  {
    label: '쓰기',
    tools: [
      'create_project',
      'update_project',
      'upsert_character',
      'upsert_emotion_set',
      'upsert_piece_set',
      'set_favorite',
    ],
  },
  { label: '생성 · 내보내기', tools: ['enqueue_scenes', 'export_project'] },
];

function formatClock(iso?: string): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleTimeString('ko-KR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function McpCard(props: {
  icon: IconName;
  title: string;
  peek?: string;
  defaultFolded?: boolean;
  action?: { title: string; icon: IconName; onClick: () => void };
  children: ReactNode;
}) {
  const [folded, setFolded] = useState(Boolean(props.defaultFolded));
  return (
    <section className={`prompt-card ${folded ? 'folded' : ''}`}>
      <div className="prompt-card-head">
        <button
          type="button"
          className="prompt-card-toggle"
          aria-expanded={!folded}
          title={folded ? '펼치기' : '접기'}
          onClick={() => setFolded((value) => !value)}
        >
          <Icon name="chevron" size={12} className="section-chevron" />
          <Icon name={props.icon} size={14} />
          <span className="prompt-card-title">
            <b>{props.title}</b>
            {folded && props.peek && <small>{props.peek}</small>}
          </span>
        </button>
        {props.action && (
          <button
            type="button"
            className="icon-button"
            title={props.action.title}
            aria-label={props.action.title}
            onClick={props.action.onClick}
          >
            <Icon name={props.action.icon} size={14} />
          </button>
        )}
      </div>
      {!folded && <div className="prompt-card-body">{props.children}</div>}
    </section>
  );
}

/** 왼쪽 패널(F7). 일반 모드의 프롬프트 패널과 같은 폭·접기·가장자리 보기 규칙을 쓴다. */
export function McpLeftPanel() {
  const stage = useLayout(promptPanelStageOf);
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);
  const selectedClient = useMcpStore((state) => state.selectedClient);
  const [preview, setPreview] = useState<McpConfigSnippet>();

  useEffect(() => {
    let active = true;
    void mcpApi()
      .mcpConfigPreview(selectedClient)
      .then((snippet) => {
        if (active) setPreview(snippet);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [selectedClient, status.port, status.tokenPreview, status.tokenStored]);

  return (
    <aside
      className={`library-list prompt-panel ${stage === 'hidden' ? 'stage-hidden' : ''}`}
      aria-label="MCP 연결"
    >
      <div className="library-list-head">
        <button
          type="button"
          className="icon-button library-list-toggle"
          title={stageTitle('MCP 연결 패널', 'promptPanelStage', stage, 'F7')}
          aria-label={stageTitle('MCP 연결 패널', 'promptPanelStage', stage)}
          onClick={cyclePromptPanel}
        >
          <Icon name="chevron-left" size={18} />
        </button>
        <div className="library-list-title">
          <b>MCP 연결</b>
        </div>
      </div>

      <div className="prompt-panel-body">
        <McpCard
          icon="mcp"
          title="에이전트 연결"
          peek={status.url}
          action={{
            title: 'MCP 서버 설정',
            icon: 'settings',
            onClick: () => setSettingsOpen(true, 'mcp'),
          }}
        >
          <div className="mcp-kv-row">
            <span>상태</span>
            <span className="mcp-kv-status">
              <span
                className={`mcp-dot ${status.running ? 'running' : status.error ? 'error' : ''}`}
              />
              <b>{status.running ? '실행 중' : '중지됨'}</b>
            </span>
          </div>
          <div className="mcp-kv-row">
            <span>요청</span>
            <small>
              {status.requestCount}회
              {status.lastRequestAt ? ` · ${formatClock(status.lastRequestAt)}` : ''}
            </small>
          </div>
          <label className="stack-field mcp-client-select">
            클라이언트
            <select
              value={selectedClient}
              onChange={(event) =>
                selectMcpClient(event.target.value as (typeof MCP_CLIENTS)[number]['id'])
              }
            >
              {MCP_CLIENTS.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.label}
                </option>
              ))}
            </select>
          </label>
          {preview && (
            <pre className="mcp-snippet-box" title={preview.filename}>
              {preview.content}
            </pre>
          )}
          <div className="mcp-connect-actions">
            <button
              type="button"
              className="accent with-icon"
              onClick={() => void copyMcpConfig(selectedClient)}
            >
              <Icon name="copy" size={13} />
              <span>설정 복사</span>
            </button>
            <button
              type="button"
              className="with-icon"
              disabled={busy}
              title="인증 토큰 재발급"
              onClick={() => void regenerateMcpToken()}
            >
              <Icon name="refresh" size={13} />
              <span>토큰 재발급</span>
            </button>
          </div>
        </McpCard>

        <McpCard icon="shield" title="주의 사항" peek="외부 AI 학습 · 계정 제한 주의">
          <p className="hint">
            로컬 AI가 아닌 외부 AI에 연결하면 프롬프트·이미지가 학습될 수 있으며, 자동화 정책에 따라
            계정 이용 제한(밴) 위험이 있습니다.
          </p>
          <button
            type="button"
            className="link-button mcp-inline-link"
            onClick={() => void confirmMcpRiskWarning({ force: true })}
          >
            주의 사항 전문 보기
          </button>
        </McpCard>

        <McpCard
          icon="queue"
          title="제공 도구 (13)"
          peek="읽기 5 · 쓰기 6 · 생성 1 · 내보내기 1"
          defaultFolded
        >
          <div className="mcp-tool-groups">
            {TOOL_GROUPS.map((group) => (
              <div key={group.label} className="mcp-tool-group">
                <small>{group.label}</small>
                <div className="mcp-tool-list">
                  {group.tools.map((tool) => (
                    <code key={tool}>{tool}</code>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </McpCard>
      </div>
    </aside>
  );
}
