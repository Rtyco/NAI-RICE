import { isActive } from '../../../core/jobs/JobLifecycle';
import { Icon } from '../../components/Icon';
import { openInNormalMode, useMcpStore } from '../../mcpStore';
import { queueCommands } from '../../queueSummary';
import { useStore } from '../../store';

export function McpApprovalBanner() {
  const queue = useStore((state) => state.queue);
  const projects = useStore((state) => state.library!.projects);
  const lastGen = useMcpStore((state) =>
    state.activities.find((entry) => entry.kind === 'generate' && entry.ok),
  );

  const pending = queue.jobs.filter((job) => isActive(job.status));
  if (!queue.paused || !pending.length) return null;

  const projectIds = [...new Set(pending.map((job) => job.projectId))];
  const names = projectIds
    .map((id) => projects.find((project) => project.id === id)?.name)
    .filter((name): name is string => Boolean(name));
  const estimate = lastGen?.anlasEstimate;

  return (
    <div className="mcp-approval-banner" role="region" aria-label="생성 큐 승인 대기">
      <div className="mcp-approval-info">
        <Icon name="shield" size={15} />
        <div>
          <b>생성 큐 승인 대기 ({pending.length}장)</b>
          <small>
            {names.length ? names.join(', ') : '대기 작업'}
            {estimate !== undefined
              ? ` · 예상 ${estimate > 0 ? `약 ${estimate.toLocaleString()} Anlas` : '0 Anlas'}`
              : ''}
          </small>
        </div>
      </div>
      <div className="mcp-approval-actions">
        {projectIds.length === 1 && names.length === 1 && (
          <button
            type="button"
            className="link-button"
            onClick={() => openInNormalMode(projectIds[0])}
          >
            작업 열기
          </button>
        )}
        <button
          type="button"
          className="danger-quiet"
          onClick={() => void queueCommands.cancelAll()}
        >
          모두 취소
        </button>
        <button
          type="button"
          className="accent with-icon"
          onClick={() => void queueCommands.resume()}
        >
          <Icon name="resume" size={13} /> 큐 재개
        </button>
      </div>
    </div>
  );
}
