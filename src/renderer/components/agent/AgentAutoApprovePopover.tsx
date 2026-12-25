import type { AgentSettings } from '../../../core/ai/types';

export function AgentAutoApprovePopover({
  agent,
  onPatch,
  onClose,
}: {
  agent: AgentSettings;
  onPatch: (patch: Partial<AgentSettings>, flush?: boolean) => void;
  onClose: () => void;
}) {
  return (
    <div
      className="ai-auto-approve-popover"
      role="region"
      aria-label="자동 승인 설정"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="ai-auto-head">
        <b>자동 승인</b>
        <div className="ai-auto-head-actions">
          <button
            type="button"
            className="link-button"
            onClick={() =>
              onPatch(
                {
                  autoApproveRead: true,
                  autoApproveWrite: false,
                  autoApproveGenerate: false,
                  autoApproveExport: false,
                },
                true,
              )
            }
          >
            읽기만
          </button>
          <button
            type="button"
            className="link-button"
            onClick={() =>
              onPatch(
                {
                  autoApproveRead: true,
                  autoApproveWrite: agent.allowWrite,
                  autoApproveGenerate: agent.allowGenerate,
                  autoApproveExport: agent.allowExport,
                },
                true,
              )
            }
          >
            모두 켜기
          </button>
        </div>
      </div>

      <label className="ai-auto-row">
        <input
          type="checkbox"
          checked={agent.autoApproveRead}
          onChange={(event) => onPatch({ autoApproveRead: event.target.checked }, true)}
        />
        <span>읽기 자동 승인</span>
        <small className="ai-auto-badge">Risu 카드 제외</small>
      </label>
      <label className={`ai-auto-row ${!agent.allowWrite ? 'is-disabled' : ''}`}>
        <input
          type="checkbox"
          checked={agent.autoApproveWrite}
          disabled={!agent.allowWrite}
          onChange={(event) => onPatch({ autoApproveWrite: event.target.checked }, true)}
        />
        <span>쓰기 자동 승인</span>
        {!agent.allowWrite && <small className="ai-auto-badge">권한 꺼짐</small>}
      </label>
      <label className={`ai-auto-row ${!agent.allowGenerate ? 'is-disabled' : ''}`}>
        <input
          type="checkbox"
          checked={agent.autoApproveGenerate}
          disabled={!agent.allowGenerate}
          onChange={(event) => onPatch({ autoApproveGenerate: event.target.checked }, true)}
        />
        <span>생성 큐 자동 승인</span>
        <small className="ai-auto-badge">
          {agent.allowGenerate ? '비용 제한 적용' : '권한 꺼짐'}
        </small>
      </label>
      <label className={`ai-auto-row ${!agent.allowExport ? 'is-disabled' : ''}`}>
        <input
          type="checkbox"
          checked={agent.autoApproveExport}
          disabled={!agent.allowExport}
          onChange={(event) => onPatch({ autoApproveExport: event.target.checked }, true)}
        />
        <span>내보내기 자동 승인</span>
        {!agent.allowExport && <small className="ai-auto-badge">권한 꺼짐</small>}
      </label>
    </div>
  );
}
