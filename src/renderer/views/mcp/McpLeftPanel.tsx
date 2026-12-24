import { useEffect, useState } from 'react';
import { MCP_CLIENTS, type McpConfigSnippet } from '../../../core/ai/types';
import { Icon } from '../../components/Icon';
import { mcpApi } from '../../desktop';
import {
  copyMcpConfig,
  openInNormalMode,
  regenerateMcpToken,
  selectMcpClient,
  selectMcpProject,
  useMcpStore,
} from '../../mcpStore';
import { projectAvatarUrl } from '../../projectOps';
import { useStore } from '../../store';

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

export function McpLeftPanel({ activeProjectId }: { activeProjectId?: string }) {
  const library = useStore((state) => state.library!);
  const generations = useStore((state) => state.generations);
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);
  const selectedClient = useMcpStore((state) => state.selectedClient);
  const touchedProjects = useMcpStore((state) => state.touchedProjects);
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

  const emotionSetCounts = new Map(library.emotionSets.map((set) => [set.id, set.emotions.length]));

  return (
    <aside className="mcp-left">
      <section className="mcp-panel-card mcp-projects-card">
        <header className="mcp-panel-head">
          <span className="mcp-panel-title">
            <Icon name="project" size={14} />
            <b>작업 목록</b>
            <span className="mcp-count">{library.projects.length}</span>
          </span>
        </header>
        <div className="mcp-project-list">
          {library.projects.length ? (
            library.projects.map((project) => {
              const active = project.id === activeProjectId;
              const avatar = projectAvatarUrl(library, project);
              const scenes = emotionSetCounts.get(project.emotionSetId) ?? 0;
              const results = generations[project.id]?.length;
              const touched = touchedProjects[project.id];
              return (
                <div key={project.id} className={`mcp-project-row ${active ? 'active' : ''}`}>
                  <button
                    type="button"
                    className="mcp-project-select"
                    onClick={() => selectMcpProject(project.id)}
                  >
                    <span className="avatar">
                      {avatar ? (
                        <img src={avatar} alt="" draggable={false} />
                      ) : (
                        project.name.slice(0, 1)
                      )}
                    </span>
                    <span className="mcp-project-meta">
                      <span className="mcp-project-name-row">
                        <b>{project.name}</b>
                        {touched && (
                          <span
                            className="mcp-touched-dot"
                            title={`MCP 최근 변경 · ${formatClock(touched)}`}
                          />
                        )}
                      </span>
                      <small>
                        {project.mode === 'reference' ? '인페인트' : '일반 생성'} · 씬 {scenes}개
                        {results !== undefined ? ` · 결과 ${results}` : ''}
                      </small>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="icon-button mcp-jump-btn"
                    title="일반 모드에서 열기"
                    aria-label="일반 모드에서 열기"
                    onClick={() => openInNormalMode(project.id)}
                  >
                    <Icon name="expand" size={13} />
                  </button>
                </div>
              );
            })
          ) : (
            <p className="hint pad-x">아직 작업이 없습니다.</p>
          )}
        </div>
      </section>

      <section className="mcp-panel-card mcp-connect-card">
        <header className="mcp-panel-head">
          <span className="mcp-panel-title">
            <Icon name="mcp" size={14} />
            <b>에이전트 연결</b>
          </span>
          <small className="mcp-stat-mini">
            요청 {status.requestCount}회
            {status.lastRequestAt ? ` · ${formatClock(status.lastRequestAt)}` : ''}
          </small>
        </header>
        <div className="mcp-connect-body">
          <select
            aria-label="클라이언트 선택"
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
        </div>
      </section>
    </aside>
  );
}
