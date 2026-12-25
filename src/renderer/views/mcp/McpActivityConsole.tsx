import { useMemo, useState, type KeyboardEvent } from 'react';
import { MCP_ACTIVITY_KIND_LABEL } from '../../../core/ai/toolCatalog';
import { Icon } from '../../components/Icon';
import { PanelResizer } from '../../components/PanelResizer';
import { historyShownOf, useLayout } from '../../layout';
import {
  clearMcpActivities,
  openInNormalMode,
  openMcpToolPlayground,
  selectMcpActivity,
  selectMcpProject,
  setMcpTab,
  startMcpServer,
  undoMcpActivity,
  useMcpStore,
} from '../../mcpStore';
import { confirmMcpRiskWarning } from '../../mcpWarning';
import { useStore } from '../../store';
import { McpActivityInspector } from './McpActivityInspector';
import { formatMcpClock } from './mcpFormat';

type ActivityFilter = 'all' | 'changes' | 'errors';

const KIND_LABEL = MCP_ACTIVITY_KIND_LABEL;

function EmptyActivityState() {
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);
  const clientStatuses = useMcpStore((state) => state.clientStatuses);
  const port = useStore((state) => state.library!.settings.mcp.port);
  const connectedCount = clientStatuses.filter((item) => item.state === 'connected').length;

  return (
    <div className="mcp-empty-state">
      <div className="mcp-empty-card">
        <div className="mcp-welcome-icon">
          <Icon name="mcp" size={22} />
        </div>
        <h3>MCP 호출 기록이 없습니다</h3>
        <div className="mcp-empty-status">
          <span className={`mcp-dot ${status.running ? 'running' : status.error ? 'error' : ''}`} />
          <span>{status.running ? '실행 중' : '중지됨'}</span>
          <code>{status.url}</code>
          {connectedCount > 0 && (
            <span className="pill safe">클라이언트 {connectedCount}개 연결됨</span>
          )}
        </div>

        <div className="mcp-empty-actions">
          {!status.running && (
            <button
              type="button"
              className="accent with-icon"
              disabled={busy}
              onClick={() => void startMcpServer(port)}
            >
              <Icon name="play" size={13} /> 서버 시작
            </button>
          )}
          <button type="button" className="with-icon" onClick={() => setMcpTab('connect')}>
            <Icon name="shield" size={13} /> 연결 · 권한
          </button>
          <button
            type="button"
            className="with-icon"
            onClick={() => openMcpToolPlayground('list_projects')}
          >
            <Icon name="mcp" size={13} /> 도구 테스트
          </button>
        </div>

        <div className="mcp-empty-risk">
          <Icon name="shield" size={14} />
          <span>
            외부 AI 연결 시 데이터 학습 및 외부 API·NovelAI 계정 이용 제한 위험이 있습니다.
          </span>
          <button
            type="button"
            className="link-button"
            onClick={() => void confirmMcpRiskWarning({ force: true })}
          >
            주의 사항
          </button>
        </div>
      </div>
    </div>
  );
}

export function McpActivityConsole() {
  const activities = useMcpStore((state) => state.activities);
  const selectedProjectId = useMcpStore((state) => state.selectedProjectId);
  const selectedActivityId = useMcpStore((state) => state.selectedActivityId);
  const projects = useStore((state) => state.library!.projects);
  const inspectorOpen = useLayout(historyShownOf);

  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return activities.filter((entry) => {
      if (selectedProjectId && entry.projectId !== selectedProjectId) return false;
      if (filter === 'changes' && entry.kind === 'read') return false;
      if (filter === 'errors' && entry.ok && entry.kind !== 'error') return false;
      if (!q) return true;
      return (
        entry.tool.toLowerCase().includes(q) ||
        entry.summary.toLowerCase().includes(q) ||
        (entry.projectName?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [activities, filter, query, selectedProjectId]);

  const activeEntry =
    filtered.find((item) => item.id === selectedActivityId) ?? filtered[0] ?? undefined;
  const filterProject = selectedProjectId
    ? projects.find((item) => item.id === selectedProjectId)
    : undefined;

  if (!activities.length) {
    return <EmptyActivityState />;
  }

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!filtered.length) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const index = activeEntry ? filtered.findIndex((item) => item.id === activeEntry.id) : -1;
    const next =
      event.key === 'ArrowDown' ? Math.min(filtered.length - 1, index + 1) : Math.max(0, index - 1);
    selectMcpActivity(filtered[next].id);
  };

  return (
    <div className="mcp-console-split-wrap">
      <div className="mcp-console-toolbar">
        <div className="segmented compact" role="group" aria-label="호출 유형">
          <button
            type="button"
            className={filter === 'all' ? 'active' : ''}
            onClick={() => setFilter('all')}
          >
            전체 ({activities.length})
          </button>
          <button
            type="button"
            className={filter === 'changes' ? 'active' : ''}
            onClick={() => setFilter('changes')}
          >
            변경 · 생성
          </button>
          <button
            type="button"
            className={filter === 'errors' ? 'active' : ''}
            onClick={() => setFilter('errors')}
          >
            오류
          </button>
        </div>

        <label className="scene-search mcp-log-search">
          <Icon name="search" size={14} />
          <input
            type="search"
            value={query}
            placeholder="도구 · 작업 검색"
            aria-label="호출 기록 검색"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.stopPropagation();
                setQuery('');
              }
            }}
          />
        </label>

        {filterProject && (
          <span className="mcp-filter-pill">
            <span>{filterProject.name}</span>
            <button
              type="button"
              className="link-button"
              onClick={() => openInNormalMode(filterProject.id)}
            >
              열기
            </button>
            <button
              type="button"
              className="icon-button"
              title="필터 해제"
              aria-label="필터 해제"
              onClick={() => selectMcpProject(undefined)}
            >
              ×
            </button>
          </span>
        )}

        <div className="header-spacer" />

        <button type="button" className="link-button" onClick={() => void clearMcpActivities()}>
          기록 비우기
        </button>
      </div>

      <div className={`mcp-master-detail ${inspectorOpen && activeEntry ? 'with-inspector' : ''}`}>
        <div
          className="mcp-timeline-list"
          role="listbox"
          aria-label="MCP 호출 목록"
          tabIndex={0}
          onKeyDown={onListKeyDown}
        >
          {filtered.length ? (
            filtered.map((entry) => {
              const selected = activeEntry?.id === entry.id;
              return (
                <div
                  key={entry.id}
                  role="option"
                  aria-selected={selected}
                  className={`mcp-timeline-row kind-${entry.kind} ${selected ? 'selected' : ''}`}
                  onClick={() => selectMcpActivity(entry.id)}
                >
                  <span className={`mcp-kind-badge kind-${entry.kind}`}>
                    {KIND_LABEL[entry.kind]}
                  </span>
                  <div className="mcp-timeline-main">
                    <div className="mcp-timeline-head">
                      <code className="mcp-tool-name">{entry.tool}</code>
                      {entry.projectName && <span className="pill">{entry.projectName}</span>}
                      {entry.undone && <span className="mcp-undone-tag">취소됨</span>}
                    </div>
                    <p className="mcp-timeline-summary">{entry.summary}</p>
                  </div>
                  <div className="mcp-timeline-right">
                    {entry.undoable && !entry.undone && (
                      <button
                        type="button"
                        className="link-button"
                        onClick={(event) => {
                          event.stopPropagation();
                          void undoMcpActivity(entry.id);
                        }}
                      >
                        실행 취소
                      </button>
                    )}
                    <span className="mcp-timeline-meta">
                      <span>{entry.durationMs}ms</span>
                      <small>{formatMcpClock(entry.timestamp)}</small>
                    </span>
                  </div>
                </div>
              );
            })
          ) : (
            <p className="hint pad">조건에 맞는 기록이 없습니다.</p>
          )}
        </div>

        {inspectorOpen && activeEntry && (
          <>
            <PanelResizer panel="mcp-activity" />
            <McpActivityInspector entry={activeEntry} />
          </>
        )}
      </div>
    </div>
  );
}
