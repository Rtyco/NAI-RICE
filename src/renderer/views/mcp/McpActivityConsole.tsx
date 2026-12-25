import { useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { MCP_ACTIVITY_KIND_LABEL, mcpToolTitle } from '../../../core/ai/toolCatalog';
import type { McpActivityEntry } from '../../../core/ai/types';
import { showContextMenu } from '../../components/contextMenuStore';
import { Icon } from '../../components/Icon';
import { PanelResizer } from '../../components/PanelResizer';
import { appCapabilities } from '../../desktop';
import { historyShownOf, toggleHistory, useLayout } from '../../layout';
import {
  clearMcpActivities,
  openInNormalMode,
  openMcpExportFolder,
  openMcpToolPlayground,
  selectMcpActivity,
  selectMcpProject,
  setMcpTab,
  startMcpServer,
  undoMcpActivity,
  useMcpStore,
} from '../../mcpStore';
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
            <Icon name="mcp" size={13} /> 도구 관리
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
        mcpToolTitle(entry.tool).toLowerCase().includes(q) ||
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

  const onRowContextMenu = (event: MouseEvent, entry: McpActivityEntry) => {
    selectMcpActivity(entry.id);
    showContextMenu(event, [
      {
        label: '상세 보기',
        accessKey: 'I',
        onSelect: () => {
          selectMcpActivity(entry.id);
          if (!inspectorOpen) toggleHistory();
        },
      },
      ...(entry.projectId
        ? [
            {
              label: '작업 열기',
              accessKey: 'O',
              onSelect: () => openInNormalMode(entry.projectId!),
            },
          ]
        : []),
      ...(entry.exportPath && appCapabilities().canOpenFolders
        ? [
            {
              label: '폴더에서 보기',
              accessKey: 'E',
              onSelect: () => void openMcpExportFolder(entry.exportPath!),
            },
          ]
        : []),
      ...(entry.undoable && !entry.undone
        ? [
            {
              label: '실행 취소',
              accessKey: 'Z',
              onSelect: () => void undoMcpActivity(entry.id),
            },
          ]
        : []),
      'divider',
      {
        label: '기록 비우기',
        accessKey: 'C',
        danger: true,
        onSelect: () => void clearMcpActivities(),
      },
    ]);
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
                  onContextMenu={(event) => onRowContextMenu(event, entry)}
                >
                  <span className={`mcp-kind-badge kind-${entry.kind}`}>
                    {KIND_LABEL[entry.kind]}
                  </span>
                  <div className="mcp-timeline-main">
                    <div className="mcp-timeline-head">
                      <b className="mcp-tool-title">{mcpToolTitle(entry.tool)}</b>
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
            <p className="hint pad">
              {query.trim() ? (
                <>
                  「{query.trim()}」 검색 결과가 없습니다.{' '}
                  <button type="button" className="link-button" onClick={() => setQuery('')}>
                    검색 지우기
                  </button>
                </>
              ) : (
                '조건에 맞는 기록이 없습니다.'
              )}
            </p>
          )}
        </div>

        <div
          className={`mcp-inspector-slot ${inspectorOpen && activeEntry ? 'open' : 'closed'}`}
          aria-hidden={!(inspectorOpen && activeEntry)}
          inert={!(inspectorOpen && activeEntry)}
        >
          {inspectorOpen && activeEntry && <PanelResizer panel="mcp-activity" />}
          {activeEntry && <McpActivityInspector entry={activeEntry} />}
        </div>
      </div>
    </div>
  );
}
