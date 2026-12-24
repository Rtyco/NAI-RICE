import { useState } from 'react';
import type { McpActivityEntry, McpActivityKind } from '../../../core/ai/types';
import { isActive } from '../../../core/jobs/JobLifecycle';
import { Icon } from '../../components/Icon';
import {
  clearMcpActivities,
  openMcpExportFolder,
  selectMcpProject,
  undoMcpActivity,
  useMcpStore,
} from '../../mcpStore';
import { queueCommands } from '../../queueSummary';
import { useStore } from '../../store';

const KIND_LABEL: Record<McpActivityKind, string> = {
  read: '읽기',
  write: '쓰기',
  generate: '생성',
  export: '내보내기',
  error: '오류',
};

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ko-KR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function McpActivityFeed() {
  const activities = useMcpStore((state) => state.activities);
  const queue = useStore((state) => state.queue);
  const [filter, setFilter] = useState<'all' | 'changes'>('all');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const visible =
    filter === 'all' ? activities : activities.filter((entry) => entry.kind !== 'read');
  const hasActiveQueue = queue.jobs.some((job) => isActive(job.status));

  const toggleDetail = (id: string) =>
    setExpanded((current) => ({ ...current, [id]: !current[id] }));

  return (
    <aside className="mcp-activity">
      <header className="mcp-panel-head">
        <span className="mcp-panel-title">
          <b>MCP 활동</b>
          <span className="mcp-count">{visible.length}</span>
        </span>
        <div className="mcp-activity-controls">
          <div className="segmented compact" role="group" aria-label="활동 필터">
            <button
              type="button"
              className={filter === 'all' ? 'active' : ''}
              onClick={() => setFilter('all')}
            >
              전체
            </button>
            <button
              type="button"
              className={filter === 'changes' ? 'active' : ''}
              onClick={() => setFilter('changes')}
            >
              변경·생성
            </button>
          </div>
          {activities.length > 0 && (
            <button
              type="button"
              className="icon-button"
              title="활동 기록 비우기"
              aria-label="활동 기록 비우기"
              onClick={() => void clearMcpActivities()}
            >
              <Icon name="clear-list" size={14} />
            </button>
          )}
        </div>
      </header>

      <div className="mcp-activity-list">
        {visible.length ? (
          visible.map((entry: McpActivityEntry) => {
            const isOpen = Boolean(expanded[entry.id]);
            return (
              <article key={entry.id} className={`mcp-activity-item kind-${entry.kind}`}>
                <div className="mcp-activity-top">
                  <span className={`mcp-kind-badge kind-${entry.kind}`}>
                    {KIND_LABEL[entry.kind]}
                  </span>
                  <code className="mcp-tool-name">{entry.tool}</code>
                  <span className="mcp-activity-time">
                    {formatTime(entry.timestamp)} · {entry.durationMs}ms
                  </span>
                </div>
                <p className="mcp-activity-summary">{entry.summary}</p>
                <div className="mcp-activity-actions">
                  {entry.projectId && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => selectMcpProject(entry.projectId)}
                    >
                      작업 보기
                    </button>
                  )}
                  {entry.undoable && !entry.undone && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => void undoMcpActivity(entry.id)}
                    >
                      실행 취소
                    </button>
                  )}
                  {entry.undone && <span className="mcp-undone-tag">실행 취소됨</span>}
                  {entry.kind === 'generate' && queue.paused && hasActiveQueue && (
                    <button
                      type="button"
                      className="link-button accent-link"
                      onClick={() => void queueCommands.resume()}
                    >
                      ▶ 큐 재개
                    </button>
                  )}
                  {entry.exportPath && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => void openMcpExportFolder(entry.exportPath!)}
                    >
                      폴더 열기
                    </button>
                  )}
                  {(entry.argsSummary || entry.resultSummary) && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => toggleDetail(entry.id)}
                    >
                      {isOpen ? '상세 접기' : '상세'}
                    </button>
                  )}
                </div>
                {isOpen && (
                  <div className="mcp-activity-detail">
                    {entry.argsSummary && (
                      <>
                        <small>입력</small>
                        <pre>{entry.argsSummary}</pre>
                      </>
                    )}
                    {entry.resultSummary && (
                      <>
                        <small>응답</small>
                        <pre>{entry.resultSummary}</pre>
                      </>
                    )}
                  </div>
                )}
              </article>
            );
          })
        ) : (
          <p className="hint pad">아직 MCP 요청이 없습니다.</p>
        )}
      </div>
    </aside>
  );
}
