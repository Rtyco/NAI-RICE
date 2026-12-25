import { useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { MCP_ACTIVITY_KIND_LABEL, mcpToolTitle } from '../../../core/ai/toolCatalog';
import type { McpActivityEntry } from '../../../core/ai/types';
import { showContextMenu } from '../../components/contextMenuStore';
import { Icon } from '../../components/Icon';
import { PanelResizer } from '../../components/PanelResizer';
import { useBoxSelection } from '../../components/useBoxSelection';
import { appCapabilities } from '../../desktop';
import { historyShownOf, setPeek, toggleHistory, useLayout } from '../../layout';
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
import { toast, useStore } from '../../store';
import { useShortcut } from '../../useShortcut';
import { McpActivityInspector } from './McpActivityInspector';
import { formatMcpClock } from './mcpFormat';

type ActivityFilter = 'all' | 'changes' | 'errors';

const KIND_LABEL = MCP_ACTIVITY_KIND_LABEL;

function copyActivitiesSummary(entries: McpActivityEntry[]): void {
  const text = entries
    .map(
      (entry) =>
        `[${formatMcpClock(entry.timestamp)}] ${KIND_LABEL[entry.kind]} ${entry.tool} (${entry.durationMs}ms) — ${entry.summary}`,
    )
    .join('\n');
  void navigator.clipboard
    .writeText(text)
    .then(() =>
      toast(
        entries.length > 1
          ? `호출 요약 ${entries.length}건을 복사했습니다.`
          : '호출 요약을 복사했습니다.',
      ),
    );
}

function copyActivitiesJson(entries: McpActivityEntry[]): void {
  const payload = entries.length === 1 ? entries[0] : entries;
  void navigator.clipboard
    .writeText(JSON.stringify(payload, null, 2))
    .then(() =>
      toast(
        entries.length > 1
          ? `호출 JSON ${entries.length}건을 복사했습니다.`
          : '호출 JSON을 복사했습니다.',
      ),
    );
}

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
  const peek = useLayout((state) => state.peek);
  const peekPart = useLayout((state) => state.peekPart);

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

  const visibleIds = useMemo(() => filtered.map((item) => item.id), [filtered]);
  const selection = useBoxSelection<HTMLDivElement>(visibleIds, () => undefined, {
    selectAllKey: () => visibleIds,
    allowOnItems: true,
  });

  useShortcut(
    'Ctrl+Shift+I',
    () => selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id))),
    visibleIds.length > 0,
  );

  const activeEntry =
    filtered.find((item) => item.id === selectedActivityId) ?? filtered[0] ?? undefined;
  const filterProject = selectedProjectId
    ? projects.find((item) => item.id === selectedProjectId)
    : undefined;

  if (!activities.length) {
    return <EmptyActivityState />;
  }

  const pickedEntries = filtered.filter((entry) => selection.isSelected(entry.id));
  const inspectorPeeked = peek === 'right' && (!peekPart || peekPart === 'history');
  const inspectorVisible = Boolean(activeEntry && (inspectorOpen || inspectorPeeked));

  const closeInspector = () => {
    if (inspectorPeeked) setPeek(undefined);
    else if (inspectorOpen) toggleHistory();
  };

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
    const picked = selection.isSelected(entry.id);
    const targets = picked && pickedEntries.length > 1 ? pickedEntries : [entry];
    const multi = targets.length > 1;
    if (!picked) selectMcpActivity(entry.id);

    showContextMenu(event, [
      ...(!multi
        ? [
            {
              label: '상세 보기',
              accessKey: 'I',
              onSelect: () => {
                selectMcpActivity(entry.id);
                if (!inspectorVisible) toggleHistory();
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
            'divider' as const,
          ]
        : []),
      {
        label: multi ? `선택한 ${targets.length}건 요약 복사` : '요약 복사',
        accessKey: 'C',
        onSelect: () => copyActivitiesSummary(targets),
      },
      {
        label: multi ? `선택한 ${targets.length}건 JSON 복사` : 'JSON 복사',
        accessKey: 'J',
        onSelect: () => copyActivitiesJson(targets),
      },
      'divider',
      {
        label: '기록 비우기',
        accessKey: 'D',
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

      {selection.selected.size > 0 && (
        <div className="selection-bar mcp-timeline-selection">
          <span className="selection-count">
            {selection.selected.size}건<span className="bar-label"> 선택</span>
          </span>
          <button
            type="button"
            className="with-icon"
            title="선택한 호출 요약 복사"
            onClick={() => copyActivitiesSummary(pickedEntries)}
          >
            <Icon name="copy" size={13} />
            <span className="bar-label">요약 복사</span>
          </button>
          <button
            type="button"
            className="link-button"
            title="선택한 호출 JSON 복사"
            onClick={() => copyActivitiesJson(pickedEntries)}
          >
            JSON 복사
          </button>
          <button
            type="button"
            className="link-button"
            title="선택 반전 (Ctrl+Shift+I)"
            onClick={() =>
              selection.selectAll(visibleIds.filter((id) => !selection.selected.has(id)))
            }
          >
            반전
          </button>
          <button
            type="button"
            className="link-button with-icon"
            title="선택 해제 (Esc)"
            onClick={selection.clear}
          >
            <Icon name="close" size={13} />
            <span className="bar-label">선택 해제</span>
          </button>
        </div>
      )}

      <div className={`mcp-master-detail ${inspectorOpen && activeEntry ? 'with-inspector' : ''}`}>
        <div
          className="mcp-timeline-list selectable"
          role="listbox"
          aria-label="MCP 호출 목록"
          tabIndex={0}
          {...selection.containerProps}
          onKeyDown={onListKeyDown}
        >
          {filtered.length ? (
            filtered.map((entry) => {
              const selected = activeEntry?.id === entry.id;
              const picked = selection.isSelected(entry.id);
              return (
                <div
                  key={entry.id}
                  role="option"
                  data-select-id={entry.id}
                  aria-selected={selected}
                  className={`mcp-timeline-row kind-${entry.kind} ${selected ? 'selected' : ''} ${picked ? 'picked' : ''}`}
                  onClick={(event) => {
                    if (!selection.clickItem(event, entry.id)) {
                      selectMcpActivity(entry.id);
                    }
                  }}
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
          {selection.boxElement}
        </div>

        {inspectorOpen && activeEntry && <PanelResizer panel="mcp-activity" />}

        <div
          className={`mcp-inspector-slot ${inspectorOpen && activeEntry ? 'open' : 'closed'}`}
          aria-hidden={!inspectorVisible}
          inert={!inspectorVisible ? true : undefined}
        >
          {activeEntry && <McpActivityInspector entry={activeEntry} onClose={closeInspector} />}
        </div>
      </div>
    </div>
  );
}
