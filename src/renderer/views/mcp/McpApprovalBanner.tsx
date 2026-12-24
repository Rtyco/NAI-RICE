import { isActive } from '../../../core/jobs/JobLifecycle';
import { Icon } from '../../components/Icon';
import { openInNormalMode, useMcpStore } from '../../mcpStore';
import { queueCommands } from '../../queueSummary';
import { useStore } from '../../store';

/**
 * Human-in-the-Loop 승인 배너: `pauseOnEnqueue` 등으로 큐가 일시 중지된 채
 * 대기 작업이 있을 때 실행 전에 대상·장수·예상 비용을 확인하고 승인/취소한다.
 */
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
          <b>생성 큐가 승인 대기 중입니다 ({pending.length}장)</b>
          <small>
            {names.length ? `대상: ${names.join(', ')}` : '대기 작업 확인 후 재개하십시오.'}
            {estimate !== undefined
              ? ` · 최근 등록 예상 ${estimate > 0 ? `약 ${estimate.toLocaleString()} Anlas` : '0 Anlas'}`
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
            작업 확인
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
          <Icon name="resume" size={13} /> 검토 완료 · 큐 재개
        </button>
      </div>
    </div>
  );
}
