import { useEffect, useMemo, useState } from 'react';
import { MCP_ACTIVITY_KIND_LABEL, mcpToolTitle } from '../../../core/ai/toolCatalog';
import type { McpActivityEntry } from '../../../core/ai/types';
import { isActive } from '../../../core/jobs/JobLifecycle';
import { Icon } from '../../components/Icon';
import { StreamPreview } from '../../components/StreamPreview';
import { appCapabilities } from '../../desktop';
import { openInNormalMode, openMcpExportFolder, undoMcpActivity } from '../../mcpStore';
import { queueCommands } from '../../queueSummary';
import { loadGenerations, projectMedia, toast, useStore } from '../../store';
import { formatMcpClock } from './mcpFormat';

type InspectorTab = 'summary' | 'input' | 'output';

function copyText(text: string, label: string): void {
  void navigator.clipboard.writeText(text).then(() => toast(`${label}을(를) 복사했습니다.`));
}

export function McpActivityInspector({
  entry,
  onClose,
}: {
  entry: McpActivityEntry;
  onClose?: () => void;
}) {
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
          <span className={`mcp-kind-badge kind-${entry.kind}`}>
            {MCP_ACTIVITY_KIND_LABEL[entry.kind]}
          </span>
          <b className="mcp-inspector-tool" title={entry.tool}>
            {mcpToolTitle(entry.tool)}
          </b>
        </div>
        <small className="mcp-inspector-meta">
          {formatMcpClock(entry.timestamp)} · {entry.durationMs}ms
        </small>
        {onClose && (
          <button
            type="button"
            className="icon-button"
            title="호출 인스펙터 닫기 (F8)"
            aria-label="호출 인스펙터 닫기"
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        )}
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
            <Icon name="project" size={13} /> 작업 열기
          </button>
        )}
        {entry.exportPath && appCapabilities().canOpenFolders && (
          <button
            type="button"
            className="with-icon"
            onClick={() => void openMcpExportFolder(entry.exportPath!)}
          >
            <Icon name="folder" size={13} /> 폴더에서 보기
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
