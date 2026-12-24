import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { MCP_CLIENTS, type McpActivityEntry, type McpActivityKind } from '../../../core/ai/types';
import { isActive } from '../../../core/jobs/JobLifecycle';
import { Icon } from '../../components/Icon';
import { PanelResizer } from '../../components/PanelResizer';
import { StreamPreview } from '../../components/StreamPreview';
import { appCapabilities } from '../../desktop';
import { historyShownOf, useLayout } from '../../layout';
import {
  clearMcpActivities,
  connectMcpClient,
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

function OnboardingView() {
  const status = useMcpStore((state) => state.status);
  const busy = useMcpStore((state) => state.busy);
  const clientStatuses = useMcpStore((state) => state.clientStatuses);
  const port = useStore((state) => state.library!.settings.mcp.port);
  const anyConnected = clientStatuses.some((item) => item.state === 'connected');
  const quickClients = clientStatuses.length
    ? clientStatuses
    : MCP_CLIENTS.map((client) => ({
        client: client.id,
        label: client.label,
        shortLabel: client.shortLabel,
        state: 'not-connected' as const,
      }));

  return (
    <div className="mcp-onboarding">
      <div className="mcp-onboarding-card">
        <div className="mcp-onboarding-head">
          <div className="mcp-welcome-icon">
            <Icon name="mcp" size={22} />
          </div>
          <div>
            <h2>로컬 MCP 관제 콘솔</h2>
            <p className="hint">
              외부 AI 에이전트가 호출하는 모든 도구 요청, 변경 내용, 생성 승인, 실행 취소를 한눈에
              감시합니다.
            </p>
          </div>
        </div>

        <ol className="mcp-steps">
          <li className={status.running ? 'done' : ''}>
            <span className="mcp-step-num">{status.running ? '✓' : '1'}</span>
            <div className="mcp-step-body">
              <b>로컬 MCP 서버 시작</b>
              <small>
                <code>{status.url}</code> (이 PC의 <code>127.0.0.1</code>에만 열립니다)
              </small>
            </div>
            {status.running ? (
              <span className="pill safe">실행 중</span>
            ) : (
              <button
                type="button"
                className="accent with-icon"
                disabled={busy}
                onClick={() => void startMcpServer(port)}
              >
                <Icon name="play" size={13} /> 서버 시작
              </button>
            )}
          </li>

          <li className={anyConnected ? 'done' : ''}>
            <span className="mcp-step-num">{anyConnected ? '✓' : '2'}</span>
            <div className="mcp-step-body">
              <b>AI 클라이언트 1클릭 자동 연결</b>
              <small>
                사용 중인 AI 앱을 누르면 설정 파일에 자동 등록됩니다(원본은{' '}
                <code>.nai-rice.bak</code> 백업). 연결 후 해당 AI 앱을 새로고침하거나
                재시작하십시오.
              </small>
              <div className="mcp-step-buttons">
                {quickClients.slice(0, 4).map((client) => (
                  <button
                    key={client.client}
                    type="button"
                    className={client.state === 'connected' ? 'with-icon' : 'accent with-icon'}
                    disabled={busy || client.state === 'connected'}
                    onClick={() => void connectMcpClient(client.client)}
                  >
                    <Icon name={client.state === 'connected' ? 'check-square' : 'mcp'} size={12} />{' '}
                    {client.shortLabel}{' '}
                    {client.state === 'connected'
                      ? '연결됨'
                      : client.state === 'outdated'
                        ? '갱신'
                        : '자동 연결'}
                  </button>
                ))}
                <button type="button" className="link-button" onClick={() => setMcpTab('connect')}>
                  전체 클라이언트 · 주의 사항 →
                </button>
              </div>
            </div>
          </li>

          <li>
            <span className="mcp-step-num">3</span>
            <div className="mcp-step-body">
              <b>도구 동작 미리 확인</b>
              <small>외부 AI를 붙이기 전에도 읽기 전용 도구를 직접 테스트해 볼 수 있습니다.</small>
            </div>
            <button
              type="button"
              className="with-icon"
              onClick={() => openMcpToolPlayground('list_projects')}
            >
              <Icon name="play" size={13} /> 도구 테스트
            </button>
          </li>
        </ol>

        <div className="mcp-onboarding-risk">
          <Icon name="shield" size={14} />
          <span>
            로컬 AI가 아닌 외부 AI에 연결하면 프롬프트·이미지가 학습될 수 있으며, 연결한 외부 AI
            서비스·API와 NovelAI 양쪽 모두 정책 위반 시 계정·API 이용 제한(밴) 위험이 있습니다.
          </span>
          <button
            type="button"
            className="link-button"
            onClick={() => void confirmMcpRiskWarning({ force: true })}
          >
            주의 사항 보기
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
    if (entry.projectId && (entry.kind === 'generate' || entry.tool === 'get_scene_results')) {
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
    (entry.kind === 'generate' || entry.kind === 'export' || entry.tool === 'get_scene_results');

  return (
    <aside className="mcp-inspector" aria-label="호출 상세 인스펙터">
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
            <Icon name="expand" size={13} /> 일반 모드에서 열기
          </button>
        )}
        {entry.exportPath && appCapabilities().canOpenFolders && (
          <button
            type="button"
            className="with-icon"
            onClick={() => void openMcpExportFolder(entry.exportPath!)}
          >
            <Icon name="folder" size={13} /> 내보내기 폴더
          </button>
        )}
      </div>

      <div className="mcp-inspector-tabs" role="tablist" aria-label="상세 보기">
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
          입력 JSON
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'output'}
          className={tab === 'output' ? 'active' : ''}
          onClick={() => setTab('output')}
        >
          응답 JSON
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
                  <dt>대상 작업</dt>
                  <dd>
                    {project ? (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => openInNormalMode(project.id)}
                      >
                        {project.name} (일반 모드에서 열기)
                      </button>
                    ) : (
                      entry.projectName
                    )}
                  </dd>
                </>
              )}
              {entry.enqueuedCount !== undefined && (
                <>
                  <dt>등록 장수</dt>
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
                  <dt>저장 경로</dt>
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
                  <b>실시간 생성 중</b>
                  <small>{runningJobs[0].emotionName || entry.projectName}</small>
                </div>
              </div>
            )}

            {showThumbs && entry.projectId && recentThumbs.length > 0 && (
              <div className="mcp-inspector-thumbs">
                <div className="mcp-inspector-thumbs-head">
                  <small>최근 결과 미리 보기 ({recentThumbs.length}장)</small>
                  {project && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => openInNormalMode(project.id)}
                    >
                      갤러리에서 전체 보기 →
                    </button>
                  )}
                </div>
                <div className="mcp-thumb-strip">
                  {recentThumbs.map((record) => (
                    <button
                      key={record.id}
                      type="button"
                      className="mcp-mini-thumb"
                      title={`${record.emotionName || '결과'} · 일반 모드에서 열기`}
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
              <small>에이전트가 보낸 인자</small>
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
              <small>NAI RICE가 반환한 응답</small>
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

/**
 * ngrok / Langfuse / Bruno 스타일의 Master-Detail 활동 콘솔.
 * 좌측 넓은 호출 타임라인 + 우측 리사이즈 가능한 호출 상세 인스펙터(F8).
 */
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
    return <OnboardingView />;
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
        <div className="segmented compact" role="group" aria-label="호출 유형 필터">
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
            placeholder="도구 · 작업 · 내용 검색"
            aria-label="활동 로그 검색"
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
            <span>작업: {filterProject.name}</span>
            <button
              type="button"
              className="link-button"
              onClick={() => openInNormalMode(filterProject.id)}
            >
              편집
            </button>
            <button
              type="button"
              className="icon-button"
              title="작업 필터 해제"
              aria-label="작업 필터 해제"
              onClick={() => selectMcpProject(undefined)}
            >
              ×
            </button>
          </span>
        )}

        <div className="header-spacer" />

        <button
          type="button"
          className="link-button"
          title="활동 기록 모두 비우기"
          onClick={() => void clearMcpActivities()}
        >
          기록 비우기
        </button>
      </div>

      <div className={`mcp-master-detail ${inspectorOpen && activeEntry ? 'with-inspector' : ''}`}>
        <div
          className="mcp-timeline-list"
          role="listbox"
          aria-label="MCP 호출 타임라인"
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
            <p className="hint pad">조건에 맞는 MCP 활동 기록이 없습니다.</p>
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
