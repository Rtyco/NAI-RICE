import { appCapabilities } from '../../desktop';
import { useEffect, useState } from 'react';
import { TARGET_KIND_LABEL } from '../../../core/ai/agentLinks';
import { MCP_ACTIVITY_KIND_LABEL } from '../../../core/ai/toolCatalog';
import type { AgentSettings, AgentToolStep, McpActivityKind } from '../../../core/ai/types';
import { agentTargetIcon, navigateToAgentTarget } from '../../agentNavigation';
import {
  approveAgentStep,
  openExportFromAgent,
  resumeQueueFromAgent,
  undoAgentStep,
} from '../../agentStore';
import { flushSaves, useStore } from '../../store';
import { patchSettings } from '../../views/settings/patchSettings';
import { Icon } from '../Icon';

const STEP_STATUS_LABEL: Record<AgentToolStep['status'], string> = {
  pending: '승인 대기',
  running: '실행 중…',
  done: '완료',
  rejected: '거절됨',
  error: '오류',
};

const AUTO_APPROVE_KEY_BY_KIND: Partial<
  Record<
    McpActivityKind,
    {
      key: keyof Pick<
        AgentSettings,
        'autoApproveRead' | 'autoApproveWrite' | 'autoApproveGenerate' | 'autoApproveExport'
      >;
      label: string;
    }
  >
> = {
  read: { key: 'autoApproveRead', label: '읽기 자동 승인' },
  write: { key: 'autoApproveWrite', label: '쓰기 자동 승인' },
  generate: { key: 'autoApproveGenerate', label: '생성 자동 승인' },
  export: { key: 'autoApproveExport', label: '내보내기 자동 승인' },
};

function formatArgsPreview(args: Record<string, unknown>): string {
  try {
    const raw = JSON.stringify(args, null, 2);
    return raw.length > 1600 ? `${raw.slice(0, 1600)}\n…` : raw;
  } catch {
    return String(args);
  }
}

export function AgentToolStepCard({
  step,
  isPending,
}: {
  step: AgentToolStep;
  isPending: boolean;
}) {
  const [expanded, setExpanded] = useState(isPending);
  const paused = useStore((state) => state.queue.paused);
  const web = appCapabilities().runtime === 'web';
  const autoMeta =
    web || step.tool === 'get_open_risu_card' ? undefined : AUTO_APPROVE_KEY_BY_KIND[step.kind];

  useEffect(() => {
    if (isPending) setExpanded(true);
  }, [isPending]);

  const approveAndAutoEnable = async () => {
    if (!autoMeta) return;
    patchSettings((current) => ({
      ...current,
      agent: { ...current.agent, [autoMeta.key]: true },
    }));
    if (!(await flushSaves())) return;
    await approveAgentStep(step.id, true);
  };

  return (
    <div className={`agent-step-card status-${step.status}`}>
      <div className="agent-step-head">
        <span className={`pill kind-${step.kind}`}>{MCP_ACTIVITY_KIND_LABEL[step.kind]}</span>
        <code className="agent-step-tool">{step.tool}</code>
        <span className={`agent-step-status status-${step.status}`}>
          {STEP_STATUS_LABEL[step.status]}
        </span>
        <button
          type="button"
          className="link-button agent-step-toggle"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? '접기' : '상세'}
        </button>
      </div>

      {step.summary && <p className="agent-step-summary">{step.summary}</p>}
      {step.error && <p className="agent-step-error">{step.error}</p>}

      {expanded && (
        <div className="agent-step-details">
          <div className="agent-step-json">
            <small>입력</small>
            <pre>{formatArgsPreview(step.args)}</pre>
          </div>
          {step.resultSummary && (
            <div className="agent-step-json">
              <small>결과</small>
              <pre>{step.resultSummary}</pre>
            </div>
          )}
        </div>
      )}

      {isPending && step.status === 'pending' && step.tool === 'get_open_risu_card' && (
        <p className="agent-step-warn">
          열린 Risu 카드의 설정·로어북이 연결된 AI로 전송됩니다. 본인 제작 카드이거나 제작자 허락을
          확인한 경우에만 승인하십시오.
        </p>
      )}

      {isPending && step.status === 'pending' && (
        <div className="agent-step-actions">
          <button
            type="button"
            className="accent with-icon"
            onClick={() => void approveAgentStep(step.id, true)}
          >
            <Icon name="check-square" size={13} /> 승인
          </button>
          {autoMeta && (
            <button
              type="button"
              className="link-button"
              title={`${autoMeta.label} 켜고 실행`}
              onClick={() => void approveAndAutoEnable()}
            >
              {autoMeta.label}
            </button>
          )}
          <button
            type="button"
            className="danger-quiet"
            onClick={() => void approveAgentStep(step.id, false)}
          >
            거절
          </button>
        </div>
      )}

      {step.status === 'done' && (
        <div className="agent-step-actions">
          {step.target && (
            <button
              type="button"
              className="agent-step-jump with-icon"
              title={`${TARGET_KIND_LABEL[step.target.kind]} 열기`}
              onClick={() => navigateToAgentTarget(step.target!)}
            >
              <Icon name={agentTargetIcon(step.target.kind)} size={12} />
              <span>{step.target.label} 열기</span>
            </button>
          )}
          {step.undoable && step.activityId && !step.undone && (
            <button
              type="button"
              className="link-button with-icon"
              onClick={() => void undoAgentStep(step.activityId!)}
            >
              <Icon name="undo" size={12} /> 실행 취소
            </button>
          )}
          {step.undone && <span className="hint">취소됨</span>}
          {step.enqueuedCount !== undefined && step.enqueuedCount > 0 && paused && (
            <button
              type="button"
              className="accent with-icon"
              onClick={() => void resumeQueueFromAgent()}
            >
              <Icon name="resume" size={12} /> 큐 재개 ({step.enqueuedCount}장)
            </button>
          )}
          {step.exportPath && (
            <button
              type="button"
              className="link-button with-icon"
              onClick={() => void openExportFromAgent(step.exportPath!)}
            >
              {web ? (
                'ZIP 다운로드'
              ) : (
                <>
                  <Icon name="folder" size={12} /> 폴더에서 보기
                </>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
