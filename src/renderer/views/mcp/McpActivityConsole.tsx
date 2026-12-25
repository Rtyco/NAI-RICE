import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import type { McpActivityEntry, McpActivityKind } from '../../../core/ai/types';
import { isActive } from '../../../core/jobs/JobLifecycle';
import { Icon } from '../../components/Icon';
import { PanelResizer } from '../../components/PanelResizer';
import { StreamPreview } from '../../components/StreamPreview';
import { appCapabilities } from '../../desktop';
import { historyShownOf, useLayout } from '../../layout';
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
import { confirmMcpRiskWarning } from '../../mcpWarning';
import { queueCommands } from '../../queueSummary';
import { loadGenerations, projectMedia, toast, useStore } from '../../store';

type ActivityFilter = 'all' | 'changes' | 'errors';
type InspectorTab = 'summary' | 'input' | 'output';

const KIND_LABEL: Record<McpActivityKind, string> = {
  read: '읽기',
  write: '쓰기',
  generate: '생성',
  export: '내보내기',
  error: '오류',
};

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ko-KR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function copyText(text: string, label: string): void {
  void navigator.clipboard.writeText(text).then(() => toast(`${label}을(를) 복사했습니다.`));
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

function ActivityInspector({ entry }: { entry: McpActivityEntry }) {
  const [tab, setTab] = useState<InspectorTab>('summary');
  const queue = useStore((state) => state.queue);
  const project = useStore((state) =>
    entry.projectId
      ? state.library?.projects.find((item) => item.id === entry.projectId)
      : undefined,
  );
  const records = useStore((state) =>
    entry.projectId ? state.generations[entry.projectId] : undefined,
  );

  useEffect(() => {
    if (
      entry.projectId &&
      (entry.kind === 'generate' ||
        entry.tool === 'get_scene_results' ||
        entry.tool === 'import_scene_result')
    ) {
      void loadGenerations(entry.projectId);
    }
  }, [entry.id, entry.kind, entry.projectId, entry.tool]);

  const runningJobs = entry.projectId
    ? queue.jobs.filter((job) => job.projectId === entry.projectId && job.status === 'generating')
    : [];
  const hasActiveQueue = queue.jobs.some((job) => isActive(job.status));
  const recentThumbs = useMemo(
    () =>
      records
        ? [...records].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6)
        : [],
    [records],
  );
  const showThumbs =
    Boolean(entry.projectId) &&
    (entry.kind === 'generate' ||
      entry.kind === 'export' ||
      entry.tool === 'get_scene_results' ||
      entry.tool === 'import_scene_result');

  return (
    <aside className="mcp-inspector" aria-label="호출 인스펙터">
      <div className="mcp-inspector-head">
        <div className="mcp-inspector-title">
          <span className={`mcp-kind-badge kind-${entry.kind}`}>{KIND_LABEL[entry.kind]}</span>
          <code className="mcp-inspector-tool">{entry.tool}</code>
        </div>
        <small className="mcp-inspector-meta">
          {formatClock(entry.timestamp)} · {entry.durationMs}ms
        </small>
      </div>

      <div className="mcp-inspector-actions">
        {entry.undoable && !entry.undone && (
          <button
            type="button"
            className="with-icon"
            onClick={() => void undoMcpActivity(entry.id)}
          >
            <Icon name="undo" size={13} /> 실행 취소
          </button>
        )}
        {entry.undone && <span className="mcp-undone-tag">실행 취소됨</span>}
        {entry.kind === 'generate' && queue.paused && hasActiveQueue && (
          <button
            type="button"
            className="accent with-icon"
            onClick={() => void queueCommands.resume()}
          >
            <Icon name="resume" size={13} /> 큐 재개
          </button>
        )}
        {project && (
          <button type="button" className="with-icon" onClick={() => openInNormalMode(project.id)}>
            <Icon name="expand" size={13} /> 작업 열기
          </button>
        )}
        {entry.exportPath && appCapabilities().canOpenFolders && (
          <button
            type="button"
            className="with-icon"
            onClick={() => void openMcpExportFolder(entry.exportPath!)}
          >
            <Icon name="folder" size={13} /> 폴더 열기
          </button>
        )}
      </div>

      <div className="mcp-inspector-tabs" role="tablist" aria-label="호출 상세">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'summary'}
          className={tab === 'summary' ? 'active' : ''}
          onClick={() => setTab('summary')}
        >
          요약
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'input'}
          className={tab === 'input' ? 'active' : ''}
          onClick={() => setTab('input')}
        >
          입력
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'output'}
          className={tab === 'output' ? 'active' : ''}
          onClick={() => setTab('output')}
        >
          응답
        </button>
      </div>

      <div className="mcp-inspector-body">
        {tab === 'summary' && (
          <div className="mcp-inspector-summary">
            <p className={`mcp-summary-box ${entry.ok ? '' : 'error'}`}>{entry.summary}</p>
            <dl className="mcp-detail-kv">
              <dt>상태</dt>
              <dd>{entry.ok ? '성공' : '오류'}</dd>
              <dt>도구</dt>
              <dd>
                <code>{entry.tool}</code>
              </dd>
              <dt>소요 시간</dt>
              <dd>{entry.durationMs}ms</dd>
              {entry.projectName && (
                <>
                  <dt>작업</dt>
                  <dd>
                    {project ? (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => openInNormalMode(project.id)}
                      >
                        {project.name}
                      </button>
                    ) : (
                      entry.projectName
                    )}
                  </dd>
                </>
              )}
              {entry.enqueuedCount !== undefined && (
                <>
                  <dt>등록 수</dt>
                  <dd>{entry.enqueuedCount}장</dd>
                </>
              )}
              {entry.anlasEstimate !== undefined && (
                <>
                  <dt>예상 비용</dt>
                  <dd>{entry.anlasEstimate.toLocaleString()} Anlas</dd>
                </>
              )}
              {entry.exportPath && (
                <>
                  <dt>경로</dt>
                  <dd>
                    <code>{entry.exportPath}</code>
                  </dd>
                </>
              )}
            </dl>

            {runningJobs.length > 0 && (
              <div className="mcp-inspector-live">
                <StreamPreview
                  jobIds={runningJobs.map((job) => job.id)}
                  className="mcp-stream-thumb"
                />
                <div>
                  <b>생성 중</b>
                  <small>{runningJobs[0].emotionName || entry.projectName}</small>
                </div>
              </div>
            )}

            {showThumbs && entry.projectId && recentThumbs.length > 0 && (
              <div className="mcp-inspector-thumbs">
                <div className="mcp-inspector-thumbs-head">
                  <small>최근 결과 ({recentThumbs.length}장)</small>
                  {project && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => openInNormalMode(project.id)}
                    >
                      전체 보기
                    </button>
                  )}
                </div>
                <div className="mcp-thumb-strip">
                  {recentThumbs.map((record) => (
                    <button
                      key={record.id}
                      type="button"
                      className="mcp-mini-thumb"
                      title={record.emotionName || '결과'}
                      onClick={() => openInNormalMode(entry.projectId!, record.emotionId)}
                    >
                      <img
                        src={projectMedia(entry.projectId!, record.thumbFile ?? record.file)}
                        alt={record.emotionName}
                        loading="lazy"
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'input' && (
          <div className="mcp-json-pane">
            <div className="mcp-json-head">
              <small>입력 JSON</small>
              {entry.argsSummary && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => copyText(entry.argsSummary!, '입력 JSON')}
                >
                  복사
                </button>
              )}
            </div>
            <pre className="mcp-json-pre">{entry.argsSummary || '{}'}</pre>
          </div>
        )}

        {tab === 'output' && (
          <div className="mcp-json-pane">
            <div className="mcp-json-head">
              <small>응답 JSON</small>
              {entry.resultSummary && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => copyText(entry.resultSummary!, '응답 JSON')}
                >
                  복사
                </button>
              )}
            </div>
            <pre className="mcp-json-pre">{entry.resultSummary || '(응답 없음)'}</pre>
          </div>
        )}
      </div>
    </aside>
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
                      <small>{formatClock(entry.timestamp)}</small>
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
            <ActivityInspector entry={activeEntry} />
          </>
        )}
      </div>
    </div>
  );
}
