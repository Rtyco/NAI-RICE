import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import {
  AGENT_SLASH_COMMANDS,
  matchSlashCommands,
  type AgentSlashCommandDef,
} from '../../core/ai/agentCommands';
import { TARGET_KIND_LABEL } from '../../core/ai/agentLinks';
import {
  extractMentionQuery,
  formatMentionBlock,
  mentionKindLabel,
  searchMentionCandidates,
  type AgentMentionCandidate,
} from '../../core/ai/agentMentions';
import { estimateTextTokens, formatCompactTokens, formatUsd } from '../../core/ai/agentMetrics';
import { AGENT_PROMPT_STYLE_OPTIONS, promptStyleOption } from '../../core/ai/agentPrompt';
import { requiresApiKey, validateAgentEndpointUrl } from '../../core/ai/agentSecurity';
import type {
  AgentAutoScope,
  AgentContextRefItem,
  AgentMessage,
  AgentPendingPlan,
  AgentPromptStyle,
  AgentSettings,
  AgentToolStep,
  McpActivityKind,
  RisuCardAttachment,
} from '../../core/ai/types';
import { agentTargetIcon, navigateToAgentTarget } from '../agentNavigation';
import {
  addAttachedMention,
  addAttachedPortraitAsReference,
  approveAgentStep,
  attachRisuCardFile,
  createAgentSession,
  detachRisuCard,
  editAgentAssistantMessage,
  editAgentUserMessage,
  forkAgentFromMessage,
  openExportFromAgent,
  refreshAgentSessions,
  regenerateAgentMessage,
  removeAttachedMention,
  resolveAgentPlan,
  resumeQueueFromAgent,
  rewindAgentToMessage,
  runAgentSlashCommand,
  sendAgentMessage,
  stopAgent,
  undoAgentStep,
  useAgentStore,
} from '../agentStore';
import { setAgentDrawerOpen, useLayout, workspaceModeOf } from '../layout';
import { openMcpAgentSettings } from '../mcpStore';
import { flushSaves, setSettingsOpen, toast, useStore } from '../store';
import { patchSettings } from '../views/settings/patchSettings';
import { AgentMessageText } from './AgentMessageText';
import { AgentMetricsBar } from './AgentMetricsBar';
import { AgentReferencesPopover } from './AgentReferencesPopover';
import { AgentSessionMenu } from './AgentSessionMenu';
import { Modal } from './Dialogs';
import { openDialog } from './dialogStack';
import { Icon } from './Icon';

const KIND_LABEL: Record<McpActivityKind, string> = {
  read: '읽기',
  write: '쓰기',
  generate: '생성',
  export: '내보내기',
  error: '오류',
};

const STEP_STATUS_LABEL: Record<AgentToolStep['status'], string> = {
  pending: '승인 대기',
  running: '실행 중…',
  done: '완료',
  rejected: '거절됨',
  error: '오류',
};

function formatArgsPreview(args: Record<string, unknown>): string {
  try {
    const raw = JSON.stringify(args, null, 2);
    return raw.length > 1600 ? `${raw.slice(0, 1600)}\n…` : raw;
  } catch {
    return String(args);
  }
}

function countUndoableSteps(messages: AgentMessage[]): number {
  let count = 0;
  for (const msg of messages) {
    for (const step of msg.steps ?? []) {
      if (step.undoable && !step.undone && step.activityId) count += 1;
    }
  }
  return count;
}

function RisuCardDetailModal({ card, close }: { card: RisuCardAttachment; close: () => void }) {
  return (
    <Modal
      title={`Risu 카드 · ${card.name}`}
      onClose={close}
      wide
      footer={
        <>
          {card.portrait && (
            <button
              type="button"
              className="with-icon"
              onClick={() => void addAttachedPortraitAsReference()}
            >
              <Icon name="portrait" size={14} /> 캐릭터 레퍼런스로 추가
            </button>
          )}
          <button type="button" className="accent" onClick={close}>
            닫기
          </button>
        </>
      }
    >
      <div className="risu-card-modal">
        {card.portrait && (
          <img src={card.portrait.dataUrl} alt={card.name} className="risu-card-modal-img" />
        )}
        <div className="risu-card-modal-meta">
          <p className="hint">
            <code>{card.sourceName}</code> · {card.format.toUpperCase()}
            {card.creator ? ` · ${card.creator}` : ''}
          </p>
          {card.tags.length > 0 && (
            <div className="risu-card-tags">
              {card.tags.map((tag) => (
                <span key={tag} className="pill">
                  {tag}
                </span>
              ))}
            </div>
          )}
          {card.description && (
            <section>
              <h4>외형 · 설명</h4>
              <pre>{card.description}</pre>
            </section>
          )}
          {card.personality && (
            <section>
              <h4>성격</h4>
              <pre>{card.personality}</pre>
            </section>
          )}
          {card.scenario && (
            <section>
              <h4>배경 · 시나리오</h4>
              <pre>{card.scenario}</pre>
            </section>
          )}
          {card.loreEntries.length > 0 && (
            <section>
              <h4>로어북 ({card.loreEntries.length})</h4>
              <ul className="risu-lore-list">
                {card.loreEntries.map((entry, idx) => (
                  <li key={`${entry.name}-${idx}`}>
                    <b>{entry.name}</b>
                    {entry.keys.length > 0 && <small> ({entry.keys.join(', ')})</small>}
                    <p>{entry.content}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </Modal>
  );
}

function RewindConfirmModal({
  message,
  messagesAfter,
  hasMessagesAfter,
  cacheActive,
  close,
}: {
  message: AgentMessage;
  messagesAfter: AgentMessage[];
  hasMessagesAfter: boolean;
  cacheActive: boolean;
  close: () => void;
}) {
  const [includeTarget, setIncludeTarget] = useState(!hasMessagesAfter);
  const targetSlice = includeTarget ? [message, ...messagesAfter] : messagesAfter;
  const undoableCount = countUndoableSteps(targetSlice);
  const [undoActivities, setUndoActivities] = useState(false);

  return (
    <Modal
      title="대화 되돌리기"
      onClose={close}
      footer={
        <>
          <button type="button" onClick={close}>
            취소
          </button>
          <button
            type="button"
            className="danger"
            onClick={() => {
              close();
              void rewindAgentToMessage(message.id, includeTarget, undoActivities);
            }}
          >
            되돌리기
          </button>
        </>
      }
    >
      <div className="ai-confirm-body">
        <p>선택한 지점 이후의 대화 기록을 삭제하고 컨텍스트를 되돌립니다.</p>
        {hasMessagesAfter && (
          <div className="ai-radio-group" role="radiogroup" aria-label="되돌리기 범위">
            <label>
              <input
                type="radio"
                name="rewind-scope"
                checked={!includeTarget}
                onChange={() => setIncludeTarget(false)}
              />
              <span>이 메시지까지 남기고 이후 대화 삭제 ({messagesAfter.length}건)</span>
            </label>
            <label>
              <input
                type="radio"
                name="rewind-scope"
                checked={includeTarget}
                onChange={() => setIncludeTarget(true)}
              />
              <span>이 메시지를 포함해 이후 대화 모두 삭제 ({messagesAfter.length + 1}건)</span>
            </label>
          </div>
        )}
        {undoableCount > 0 && (
          <label className="ai-confirm-check">
            <input
              type="checkbox"
              checked={undoActivities}
              onChange={(event) => setUndoActivities(event.target.checked)}
            />
            <span>이 구간의 라이브러리 변경 {undoableCount}건도 함께 실행 취소</span>
          </label>
        )}
        {cacheActive && (
          <p className="hint">되돌린 지점 이후의 프롬프트 캐시는 다음 요청 시 다시 생성됩니다.</p>
        )}
      </div>
    </Modal>
  );
}

function RegenerateConfirmModal({
  messageId,
  undoableCount,
  close,
}: {
  messageId: string;
  undoableCount: number;
  close: () => void;
}) {
  const [undoActivities, setUndoActivities] = useState(false);
  return (
    <Modal
      title="응답 재생성"
      onClose={close}
      footer={
        <>
          <button type="button" onClick={close}>
            취소
          </button>
          <button
            type="button"
            className="accent"
            onClick={() => {
              close();
              void regenerateAgentMessage(messageId, undoActivities);
            }}
          >
            재생성
          </button>
        </>
      }
    >
      <div className="ai-confirm-body">
        <p>이 응답과 이후 턴을 지우고 같은 요청으로 다시 응답을 생성합니다.</p>
        {undoableCount > 0 && (
          <label className="ai-confirm-check">
            <input
              type="checkbox"
              checked={undoActivities}
              onChange={(event) => setUndoActivities(event.target.checked)}
            />
            <span>이 응답에서 적용된 라이브러리 변경 {undoableCount}건도 함께 실행 취소</span>
          </label>
        )}
      </div>
    </Modal>
  );
}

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

const SCOPE_LABEL: Record<AgentAutoScope, string> = {
  read: '읽기',
  write: '쓰기',
  generate: '생성 큐',
  export: '내보내기',
};

function AgentPlanCard({ plan }: { plan: AgentPendingPlan }) {
  const defaultStage = plan.stages.find((item) => item.recommended)?.id ?? plan.stages[0]?.id ?? '';
  const [stageId, setStageId] = useState(defaultStage);
  const [answers, setAnswers] = useState<Record<string, string[]>>(() => {
    const init: Record<string, string[]> = {};
    for (const q of plan.questions) {
      if (q.defaultOption && q.options.includes(q.defaultOption)) {
        init[q.id] = [q.defaultOption];
      } else if (!q.multi && q.options[0]) {
        init[q.id] = [q.options[0]];
      }
    }
    return init;
  });
  const [note, setNote] = useState('');

  const toggleOption = (qId: string, option: string, multi?: boolean) => {
    setAnswers((prev) => {
      const current = prev[qId] ?? [];
      if (!multi) return { ...prev, [qId]: [option] };
      const exists = current.includes(option);
      const next = exists ? current.filter((item) => item !== option) : [...current, option];
      return { ...prev, [qId]: next };
    });
  };

  const submitPlan = (autoRun: boolean) => {
    void resolveAgentPlan({
      planId: plan.planId,
      stageId,
      autoRun,
      answers,
      ...(note.trim() ? { note: note.trim() } : {}),
    });
  };

  return (
    <section className="ai-plan-card" role="region" aria-label="단계 선택 계획">
      <div className="ai-plan-head">
        <span className="pill safe">계획 확인</span>
        <b>{plan.title}</b>
      </div>

      <div className="ai-plan-stages" role="radiogroup" aria-label="목표 단계">
        {plan.stages.map((stage) => {
          const picked = stageId === stage.id;
          const visibleScopes = stage.scopes.filter((sc) => sc !== 'read');
          return (
            <label key={stage.id} className={`ai-plan-stage ${picked ? 'active' : ''}`}>
              <input
                type="radio"
                name={`plan-stage-${plan.planId}`}
                checked={picked}
                onChange={() => setStageId(stage.id)}
              />
              <div className="ai-plan-stage-body">
                <div className="ai-plan-stage-title">
                  <span>{stage.label}</span>
                  {stage.recommended && <span className="pill safe">권장</span>}
                  {visibleScopes.map((sc) => (
                    <span key={sc} className={`pill kind-${sc}`}>
                      {SCOPE_LABEL[sc]}
                    </span>
                  ))}
                </div>
                {stage.summary && <small>{stage.summary}</small>}
              </div>
            </label>
          );
        })}
      </div>

      {plan.questions.length > 0 && (
        <div className="ai-plan-questions">
          {plan.questions.map((q) => {
            const selected = answers[q.id] ?? [];
            return (
              <div key={q.id} className="ai-plan-q">
                <span className="ai-plan-q-label">{q.label}</span>
                <div className="ai-plan-opts">
                  {q.options.map((opt) => {
                    const active = selected.includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        className={`ai-plan-opt ${active ? 'active' : ''}`}
                        aria-pressed={active}
                        onClick={() => toggleOption(q.id, opt, q.multi)}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <input
        type="text"
        className="ai-plan-note"
        value={note}
        placeholder="추가 조건 (선택)…"
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submitPlan(true);
          }
        }}
      />

      <div className="agent-step-actions">
        <button type="button" className="accent with-icon" onClick={() => submitPlan(true)}>
          <Icon name="check-square" size={13} /> 이 단계까지 자동 실행
        </button>
        <button type="button" onClick={() => submitPlan(false)}>
          단계마다 확인
        </button>
        <button
          type="button"
          className="danger-quiet"
          onClick={() => void resolveAgentPlan({ planId: plan.planId, cancelled: true })}
        >
          취소
        </button>
      </div>
    </section>
  );
}

function ToolStepCard({ step, isPending }: { step: AgentToolStep; isPending: boolean }) {
  const [expanded, setExpanded] = useState(isPending);
  const paused = useStore((state) => state.queue.paused);
  const autoMeta =
    step.tool === 'get_open_risu_card' ? undefined : AUTO_APPROVE_KEY_BY_KIND[step.kind];

  useEffect(() => {
    if (isPending) setExpanded(true);
  }, [isPending]);

  const approveAndAutoEnable = async () => {
    if (!autoMeta) return;
    patchSettings((current) => ({
      ...current,
      agent: { ...current.agent, [autoMeta.key]: true },
    }));
    await flushSaves();
    await approveAgentStep(step.id, true);
  };

  return (
    <div className={`agent-step-card status-${step.status}`}>
      <div className="agent-step-head">
        <span className={`pill kind-${step.kind}`}>{KIND_LABEL[step.kind]}</span>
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
              <Icon name="folder" size={12} /> 폴더 열기
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function MessageItem({
  message,
  isLocal,
  running,
  cacheActive,
  sessionMessages,
  sessionIndex,
  pendingStepId,
}: {
  message: AgentMessage;
  isLocal: boolean;
  running: boolean;
  cacheActive: boolean;
  sessionMessages: AgentMessage[];
  sessionIndex: number;
  pendingStepId?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(message.text);
  const [undoOnEdit, setUndoOnEdit] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);

  const roleLabel =
    message.role === 'user' ? '나' : message.role === 'system' ? '시스템' : 'AI 에이전트';
  const mutable = !isLocal && !running && !message.compacted && message.role !== 'system';
  const messagesAfter = sessionIndex >= 0 ? sessionMessages.slice(sessionIndex + 1) : [];
  const undoableFromHere =
    sessionIndex >= 0 ? countUndoableSteps(sessionMessages.slice(sessionIndex)) : 0;

  const startEdit = () => {
    setEditDraft(message.text);
    setUndoOnEdit(false);
    setEditing(true);
  };

  const commitEdit = () => {
    const trimmed = editDraft.trim();
    if (!trimmed && !(message.role === 'assistant' && message.steps?.length)) return;
    setEditing(false);
    if (message.role === 'user') {
      void editAgentUserMessage(message.id, trimmed, undoOnEdit);
    } else if (message.role === 'assistant') {
      void editAgentAssistantMessage(message.id, trimmed);
    }
  };

  const onCopy = () => {
    if (!message.text) return;
    void navigator.clipboard.writeText(message.text).then(
      () => toast('메시지를 복사했습니다.'),
      () => toast('복사하지 못했습니다.', 'error'),
    );
  };

  const onRegenerate = () => {
    if (sessionIndex < 0) return;
    let userIdx = -1;
    for (let i = sessionIndex - 1; i >= 0; i -= 1) {
      if (sessionMessages[i].role === 'user') {
        userIdx = i;
        break;
      }
    }
    const exchangeUndoable =
      userIdx >= 0 ? countUndoableSteps(sessionMessages.slice(userIdx + 1)) : 0;
    if (exchangeUndoable > 0) {
      void openDialog((close) => (
        <RegenerateConfirmModal
          messageId={message.id}
          undoableCount={exchangeUndoable}
          close={close}
        />
      ));
      return;
    }
    void regenerateAgentMessage(message.id, false);
  };

  const onRewind = () => {
    void openDialog((close) => (
      <RewindConfirmModal
        message={message}
        messagesAfter={messagesAfter}
        hasMessagesAfter={messagesAfter.length > 0}
        cacheActive={cacheActive}
        close={close}
      />
    ));
  };

  const usage = message.usage;

  return (
    <article
      className={`agent-msg role-${message.role} ${message.compacted ? 'is-compacted' : ''}`}
    >
      <div className="agent-msg-meta">
        <b>{roleLabel}</b>
        {message.edited && <span className="agent-msg-flag">수정됨</span>}
        {message.cardName && <span className="pill">{message.cardName}</span>}
        {message.mentions && message.mentions.length > 0 && (
          <div className="agent-msg-mentions">
            {message.mentions.map((m) => (
              <span key={`${m.kind}-${m.id}`} className="pill">
                @{m.label}
              </span>
            ))}
          </div>
        )}
        <div className="agent-msg-right">
          {usage && (
            <button
              type="button"
              className={`agent-msg-usage-btn ${usageOpen ? 'active' : ''}`}
              title="턴 토큰 · 캐시 · 비용 상세"
              onClick={() => setUsageOpen((v) => !v)}
            >
              {formatCompactTokens(usage.inputTokens)} / {formatCompactTokens(usage.outputTokens)}
              {usage.costUsd ? ` · ${formatUsd(usage.costUsd)}` : ''}
            </button>
          )}
          {!editing && (
            <div className="agent-msg-actions">
              {message.text && (
                <button
                  type="button"
                  className="icon-button"
                  title="복사"
                  aria-label="복사"
                  onClick={onCopy}
                >
                  <Icon name="copy" size={12} />
                </button>
              )}
              {mutable && (
                <>
                  <button
                    type="button"
                    className="icon-button"
                    title={message.role === 'user' ? '수정 후 재전송' : '응답 직접 수정'}
                    aria-label="수정"
                    onClick={startEdit}
                  >
                    <Icon name="edit" size={12} />
                  </button>
                  {message.role === 'assistant' && (
                    <button
                      type="button"
                      className="icon-button"
                      title="재생성"
                      aria-label="재생성"
                      onClick={onRegenerate}
                    >
                      <Icon name="refresh" size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-button"
                    title="여기서 분기"
                    aria-label="여기서 분기"
                    onClick={() => void forkAgentFromMessage(message.id)}
                  >
                    <Icon name="fork" size={12} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    title="여기까지 되돌리기"
                    aria-label="여기까지 되돌리기"
                    onClick={onRewind}
                  >
                    <Icon name="undo" size={12} />
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {usageOpen && usage && (
        <dl className="agent-turn-receipt">
          <div>
            <dt>총 입력</dt>
            <dd>{usage.inputTokens.toLocaleString()}</dd>
          </div>
          <div>
            <dt>출력</dt>
            <dd>{usage.outputTokens.toLocaleString()}</dd>
          </div>
          {usage.cacheReadTokens !== undefined && usage.cacheReadTokens > 0 && (
            <div>
              <dt>캐시 읽기</dt>
              <dd>{usage.cacheReadTokens.toLocaleString()}</dd>
            </div>
          )}
          {usage.cacheWriteTokens !== undefined && usage.cacheWriteTokens > 0 && (
            <div>
              <dt>캐시 쓰기</dt>
              <dd>{usage.cacheWriteTokens.toLocaleString()}</dd>
            </div>
          )}
          {usage.reasoningTokens !== undefined && usage.reasoningTokens > 0 && (
            <div>
              <dt>추론 토큰</dt>
              <dd>{usage.reasoningTokens.toLocaleString()}</dd>
            </div>
          )}
          {usage.costUsd !== undefined && usage.costUsd > 0 && (
            <div>
              <dt>비용</dt>
              <dd>{formatUsd(usage.costUsd)}</dd>
            </div>
          )}
          {usage.cacheSavingsUsd !== undefined && usage.cacheSavingsUsd > 0 && (
            <div>
              <dt>캐시 절감</dt>
              <dd>{formatUsd(usage.cacheSavingsUsd)}</dd>
            </div>
          )}
        </dl>
      )}

      {editing ? (
        <div className="agent-msg-editor">
          <textarea
            rows={4}
            value={editDraft}
            autoFocus
            onChange={(event) => setEditDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setEditing(false);
              }
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                commitEdit();
              }
            }}
          />
          {message.role === 'user' && undoableFromHere > 0 && (
            <label className="ai-confirm-check">
              <input
                type="checkbox"
                checked={undoOnEdit}
                onChange={(event) => setUndoOnEdit(event.target.checked)}
              />
              <span>이후 라이브러리 변경 {undoableFromHere}건 실행 취소</span>
            </label>
          )}
          {cacheActive && (
            <small className="hint">
              이전 메시지를 수정하면 이후 구간의 프롬프트 캐시가 다시 생성됩니다.
            </small>
          )}
          <div className="agent-msg-editor-actions">
            <button type="button" onClick={() => setEditing(false)}>
              취소
            </button>
            <button
              type="button"
              className="accent"
              disabled={
                !editDraft.trim() && !(message.role === 'assistant' && message.steps?.length)
              }
              onClick={commitEdit}
            >
              {message.role === 'user' ? '수정 후 재전송' : '저장'}
            </button>
          </div>
        </div>
      ) : (
        message.text && (
          <div className="agent-msg-text">
            {message.role === 'assistant' ? <AgentMessageText text={message.text} /> : message.text}
          </div>
        )
      )}

      {message.error && <div className="agent-msg-error">{message.error}</div>}
      {message.steps && message.steps.length > 0 && (
        <div className="agent-step-list">
          {message.steps.map((step) => (
            <ToolStepCard key={step.id} step={step} isPending={step.id === pendingStepId} />
          ))}
        </div>
      )}
      {message.links && message.links.length > 0 && (
        <nav className="agent-links-bar" aria-label="바로 가기">
          <span className="agent-links-title">바로 가기</span>
          <div className="agent-links-list">
            {message.links.map((link) => (
              <button
                key={`${link.kind}:${link.id}`}
                type="button"
                className="agent-link-chip"
                title={`${TARGET_KIND_LABEL[link.kind]} 열기`}
                onClick={() => navigateToAgentTarget(link)}
              >
                <Icon name={agentTargetIcon(link.kind)} size={12} />
                <span className="agent-link-kind">{TARGET_KIND_LABEL[link.kind]}</span>
                <span className="agent-link-name">{link.label}</span>
                {link.action && <small className="agent-link-act">{link.action}</small>}
              </button>
            ))}
          </div>
        </nav>
      )}
    </article>
  );
}

export function AiAgentDrawer({ open = true }: { open?: boolean }) {
  const agent = useStore((state) => state.library?.settings.agent);
  const library = useStore((state) => state.library);
  const view = useStore((state) => state.view);
  const detailEmotionId = useStore((state) => state.detailEmotionId);
  const workspaceMode = useLayout(workspaceModeOf);
  const session = useAgentStore((state) => state.session);
  const sessions = useAgentStore((state) => state.sessions);
  const localMessages = useAgentStore((state) => state.localMessages);
  const keyStatus = useAgentStore((state) => state.keyStatus);
  const attachedCard = useAgentStore((state) => state.attachedCard);
  const attachedMentions = useAgentStore((state) => state.attachedMentions);

  const [draft, setDraft] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [openPopover, setOpenPopover] = useState<
    'none' | 'style' | 'metrics' | 'history' | 'refs' | 'auto'
  >('none');
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);

  const feedRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const localIds = useMemo(() => new Set(localMessages.map((m) => m.id)), [localMessages]);
  const sessionIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    session.messages.forEach((m, idx) => map.set(m.id, idx));
    return map;
  }, [session.messages]);

  const feedMessages = useMemo(() => {
    if (!localMessages.length) return session.messages;
    return [...session.messages, ...localMessages].sort((a, b) =>
      a.timestamp.localeCompare(b.timestamp),
    );
  }, [session.messages, localMessages]);

  const slashMatches = useMemo(
    () => (slashDismissed ? [] : matchSlashCommands(draft)),
    [draft, slashDismissed],
  );
  const clampedSlashIndex = slashMatches.length ? Math.min(slashIndex, slashMatches.length - 1) : 0;

  const activeMention = useMemo(
    () =>
      mentionDismissed || slashMatches.length > 0 ? null : extractMentionQuery(draft, cursorPos),
    [draft, cursorPos, mentionDismissed, slashMatches.length],
  );
  const mentionCandidates = useMemo(
    () => (activeMention && library ? searchMentionCandidates(library, activeMention.query) : []),
    [activeMention, library],
  );
  const clampedMentionIndex = mentionCandidates.length
    ? Math.min(mentionIndex, mentionCandidates.length - 1)
    : 0;

  const draftTokensEstimate = useMemo(() => {
    const trimmed = draft.trim();
    if (!trimmed && !attachedMentions.length && !attachedCard) return 0;
    let total = estimateTextTokens(trimmed);
    if (library && attachedMentions.length) {
      total += estimateTextTokens(formatMentionBlock(library, attachedMentions));
    }
    if (attachedCard) {
      const cardChars =
        attachedCard.description.length +
        attachedCard.personality.length +
        attachedCard.scenario.length +
        attachedCard.loreEntries.reduce((sum, entry) => sum + entry.content.length, 0);
      total += Math.max(80, Math.round(cardChars / 2.6));
    }
    return total;
  }, [draft, attachedMentions, attachedCard, library]);

  const contextLabel = useMemo(() => {
    if (workspaceMode === 'mcp') return 'AI · MCP';
    if (view.kind === 'free') return '자유 생성';
    if (view.kind === 'project') {
      const project = library?.projects.find((item) => item.id === view.projectId);
      const emotion = detailEmotionId
        ? library?.emotionSets
            .find((item) => item.id === project?.emotionSetId)
            ?.emotions.find((item) => item.id === detailEmotionId)
        : undefined;
      if (project) return emotion ? `${project.name} › ${emotion.name}` : project.name;
    }
    if (view.kind === 'library') {
      const items = (library?.[view.section] ?? []) as Array<{ id: string; name: string }>;
      const item = items.find((entry) => entry.id === view.itemId);
      if (item) return item.name;
    }
    return '현재 화면';
  }, [workspaceMode, view, detailEmotionId, library]);

  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [feedMessages.length, session.pendingApproval, session.pendingPlan, session.running]);

  if (!agent) return null;

  const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
  const needsKey = requiresApiKey(agent.provider, agent.baseUrl);
  const hasKey = keyStatus.stored[agent.provider];
  const ready =
    endpoint.ok &&
    Boolean(agent.model.trim()) &&
    (!needsKey || hasKey) &&
    (agent.provider !== 'vertex' ||
      agent.vertexAuthMode === 'api-key' ||
      Boolean(agent.vertexProject.trim() || keyStatus.vertexAccount?.projectId));

  const trustBadge = !endpoint.ok
    ? { label: '오류', cls: 'warn', title: endpoint.error }
    : endpoint.trust === 'local'
      ? { label: '로컬', cls: 'safe', title: endpoint.notice }
      : endpoint.trust === 'cloud-paid'
        ? {
            label: agent.provider === 'vertex' ? 'Vertex' : '유료',
            cls: 'safe',
            title: endpoint.notice,
          }
        : { label: '주의', cls: 'warn', title: endpoint.notice };

  const patchAgent = (patch: Partial<typeof agent>, flush = false) => {
    patchSettings((current) => ({ ...current, agent: { ...current.agent, ...patch } }));
    if (flush) void flushSaves();
  };

  const togglePopover = (target: 'style' | 'metrics' | 'history' | 'refs' | 'auto') => {
    setOpenPopover((current) => {
      const next = current === target ? 'none' : target;
      if (next === 'history') void refreshAgentSessions();
      return next;
    });
  };

  const autoCategories = [
    agent.autoApproveRead ? '읽기' : null,
    agent.allowWrite && agent.autoApproveWrite ? '쓰기' : null,
    agent.allowGenerate && agent.autoApproveGenerate ? '생성' : null,
    agent.allowExport && agent.autoApproveExport ? '내보내기' : null,
  ].filter((item): item is string => Boolean(item));
  const allowedCategoryCount =
    1 + (agent.allowWrite ? 1 : 0) + (agent.allowGenerate ? 1 : 0) + (agent.allowExport ? 1 : 0);
  const autoApproveElevated =
    (agent.allowWrite && agent.autoApproveWrite) ||
    (agent.allowGenerate && agent.autoApproveGenerate) ||
    (agent.allowExport && agent.autoApproveExport);
  const autoApproveSummary =
    autoCategories.length === 0
      ? '자동: 꺼짐'
      : autoCategories.length === allowedCategoryCount && allowedCategoryCount >= 2
        ? '자동: 전체'
        : autoCategories.length <= 2
          ? `자동: ${autoCategories.join('·')}`
          : `자동: ${autoCategories.length}/${allowedCategoryCount}`;

  const pendingRefs: AgentContextRefItem[] = [];
  if (agent.includeContext) {
    const viewedProject =
      view.kind === 'project'
        ? library?.projects.find((item) => item.id === view.projectId)
        : undefined;
    pendingRefs.push({
      key: 'pending:screen',
      source: 'screen',
      ...(viewedProject ? { targetKind: 'project' as const, targetId: viewedProject.id } : {}),
      label: contextLabel,
      detail: '자동 참고',
      approxTokens: 40,
      pending: true,
    });
  }
  if (agent.customInstructions.trim()) {
    pendingRefs.push({
      key: 'pending:custom-rule',
      source: 'custom-rule',
      targetKind: 'settings',
      label: '사용자 커스텀 지침',
      approxTokens: estimateTextTokens(agent.customInstructions.trim()),
      pending: true,
    });
  }
  if (attachedCard) {
    const cardChars =
      attachedCard.description.length +
      attachedCard.personality.length +
      attachedCard.scenario.length +
      attachedCard.loreEntries.reduce((sum, entry) => sum + entry.content.length, 0);
    pendingRefs.push({
      key: `pending:card:${attachedCard.sourceName}`,
      source: 'card',
      label: attachedCard.name,
      detail: attachedCard.sourceName,
      approxTokens: Math.max(80, Math.round(cardChars / 2.6)),
      pending: true,
    });
  }
  for (const mention of attachedMentions) {
    const tok = library ? estimateTextTokens(formatMentionBlock(library, [mention])) : 60;
    pendingRefs.push({
      key: `pending:mention:${mention.kind}:${mention.id}`,
      source: 'mention',
      targetKind: mention.kind,
      targetId: mention.id,
      label: mention.label,
      detail: mentionKindLabel(mention.kind),
      approxTokens: tok,
      pending: true,
    });
  }
  const activeRefs = session.activeReferences ?? [];
  const totalRefCount = pendingRefs.length + activeRefs.length;
  const liveSessionProject = session.projectId
    ? (library?.projects.find((item) => item.id === session.projectId)?.name ?? session.projectName)
    : undefined;

  const submit = () => {
    if (session.running) return;
    const trimmed = draft.trim();
    if (!trimmed && !attachedCard) return;
    setDraft('');
    setCursorPos(0);
    setSlashDismissed(false);
    setSlashIndex(0);
    setMentionDismissed(false);
    setMentionIndex(0);
    if (trimmed.startsWith('/')) {
      void runAgentSlashCommand(trimmed, contextLabel);
      return;
    }
    if (!ready) return;
    void sendAgentMessage(draft);
  };

  const applySlashCommand = (cmd: AgentSlashCommandDef, executeImmediate: boolean) => {
    if (executeImmediate && !cmd.args) {
      setDraft('');
      setCursorPos(0);
      setSlashDismissed(false);
      setSlashIndex(0);
      void runAgentSlashCommand(cmd.name, contextLabel);
      return;
    }
    setDraft(cmd.insertText);
    setCursorPos(cmd.insertText.length);
    setSlashDismissed(true);
    setSlashIndex(0);
    composerRef.current?.focus();
  };

  const applyMentionCandidate = (candidate: AgentMentionCandidate) => {
    if (!activeMention) return;
    addAttachedMention({ kind: candidate.kind, id: candidate.id, label: candidate.label });
    const replacement = `@${candidate.label} `;
    const nextDraft =
      draft.slice(0, activeMention.start) + replacement + draft.slice(activeMention.end);
    const nextCursor = activeMention.start + replacement.length;
    setDraft(nextDraft);
    setCursorPos(nextCursor);
    setMentionDismissed(true);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionCandidates.length > 0 && !event.nativeEvent.isComposing) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMentionIndex((v) => (v + 1) % mentionCandidates.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMentionIndex((v) => (v - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMentionDismissed(true);
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault();
        applyMentionCandidate(mentionCandidates[clampedMentionIndex]);
        return;
      }
    }
    if (slashMatches.length > 0 && !event.nativeEvent.isComposing) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSlashIndex((value) => (value + 1) % slashMatches.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashIndex((value) => (value - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setSlashDismissed(true);
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        applySlashCommand(slashMatches[clampedSlashIndex], false);
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        const picked = slashMatches[clampedSlashIndex];
        const exact =
          draft.trim().toLowerCase() === picked.name ||
          (picked.aliases?.includes(draft.trim().toLowerCase()) ?? false);
        if (!exact) {
          event.preventDefault();
          applySlashCommand(picked, true);
          return;
        }
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    setDragOver(true);
  };

  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragOver(false);
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    const file = event.dataTransfer.files[0];
    if (file) void attachRisuCardFile(file);
  };

  const insertIntoComposer = (text: string) => {
    setDraft(text);
    setCursorPos(text.length);
    setSlashDismissed(true);
    setSlashIndex(0);
    setMentionDismissed(true);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(text.length, text.length);
    });
  };

  const charStyleLabel = promptStyleOption(agent.characterPromptStyle).shortLabel;
  const sceneStyleLabel = promptStyleOption(agent.scenePromptStyle).shortLabel;
  const cacheActive =
    session.metrics?.cache.status === 'hit' || session.metrics?.cache.status === 'write';
  const starterExamples = attachedCard
    ? [
        `/plan 「${attachedCard.name}」 카드로 캐릭터 시트 · 씬 모음 · 작업까지 구성해 줘`,
        `「${attachedCard.name}」의 외형 · 의상 Danbooru 태그를 정리해 줘`,
      ]
    : [
        '/plan 새 캐릭터와 씬 모음 · 작업까지 한 번에 만들어 줘',
        '/plan 새 캐릭터 + 로어북 + Risu 카드 초안까지 만들어 줘',
        '현재 작업 씬 프롬프트의 중복 · 상충 태그를 정리해 줘',
      ];

  const shownPopover = open ? openPopover : 'none';

  return (
    <aside
      className={`ai-agent-drawer ${open ? 'open' : 'closed'} ${dragOver ? 'drag-over' : ''}`}
      aria-label="AI 에이전트"
      aria-hidden={!open}
      inert={!open}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <header className="ai-drawer-head">
        <Icon name="agent" size={15} />
        <button
          type="button"
          className="ai-session-head-btn"
          title={`컨텍스트 전환 · ${session.sessionTitle || '새 대화'}${liveSessionProject ? ` (작업: ${liveSessionProject})` : ' (공통)'}`}
          onClick={() => togglePopover('history')}
        >
          <b>
            {session.sessionTitle && session.sessionTitle !== '새 대화'
              ? session.sessionTitle
              : 'AI 에이전트'}
          </b>
          {liveSessionProject && <span className="ai-head-proj">{liveSessionProject}</span>}
        </button>
        <span className={`pill ${trustBadge.cls}`} title={trustBadge.title}>
          {trustBadge.label}
        </span>
        <div className="header-spacer" />
        <button
          type="button"
          className={`icon-button ${shownPopover === 'history' ? 'active' : ''}`}
          title={`컨텍스트 목록 (${sessions.length})`}
          aria-label="컨텍스트 목록"
          aria-expanded={shownPopover === 'history'}
          onClick={() => togglePopover('history')}
        >
          <Icon name="history" size={14} />
        </button>
        <button
          type="button"
          className="icon-button"
          title="새 컨텍스트"
          aria-label="새 컨텍스트"
          disabled={session.running}
          onClick={() => void createAgentSession({ bindCurrentProject: view.kind === 'project' })}
        >
          <Icon name="plus" size={14} />
        </button>
        <button
          type="button"
          className="icon-button"
          title="AI 에이전트 설정"
          aria-label="AI 에이전트 설정"
          onClick={() => void openMcpAgentSettings()}
        >
          <Icon name="settings" size={14} />
        </button>
        <button
          type="button"
          className="icon-button"
          title="닫기 (Ctrl+Shift+A)"
          aria-label="닫기"
          onClick={() => setAgentDrawerOpen(false)}
        >
          <Icon name="close" size={14} />
        </button>
      </header>

      {shownPopover === 'history' && (
        <AgentSessionMenu
          sessions={sessions}
          running={session.running}
          hasMessages={session.messages.length > 0}
          onClose={() => setOpenPopover('none')}
        />
      )}

      <div className="ai-drawer-subbar">
        <button
          type="button"
          className="ai-model-chip"
          title="모델 설정"
          onClick={() => void openMcpAgentSettings()}
        >
          <span>{agent.model || '모델 미지정'}</span>
        </button>
        <label className="ai-context-toggle" title="현재 화면 참고">
          <input
            type="checkbox"
            checked={agent.includeContext}
            onChange={(event) => patchAgent({ includeContext: event.target.checked })}
          />
          <span>{contextLabel}</span>
        </label>
        <button
          type="button"
          className={`ai-style-trigger ${shownPopover === 'refs' ? 'active' : ''}`}
          aria-expanded={shownPopover === 'refs'}
          title="인용 중인 콘텐츠"
          onClick={() => togglePopover('refs')}
        >
          인용 {totalRefCount}
        </button>
        <button
          type="button"
          className={`ai-style-trigger ${shownPopover === 'style' ? 'active' : ''}`}
          aria-expanded={shownPopover === 'style'}
          title={`자연어 제어 · 캐릭터 ${charStyleLabel} / 씬 ${sceneStyleLabel}`}
          onClick={() => togglePopover('style')}
        >
          스타일 ▾
        </button>
      </div>

      {shownPopover === 'refs' && (
        <AgentReferencesPopover
          sessionId={session.sessionId}
          sessionProjectId={session.projectId}
          sessionProjectName={session.projectName}
          pendingRefs={pendingRefs}
          activeRefs={activeRefs}
          onToggleIncludeContext={() => patchAgent({ includeContext: !agent.includeContext })}
          onOpenAttachedCard={() => {
            if (!attachedCard) return;
            void openDialog((close) => <RisuCardDetailModal card={attachedCard} close={close} />);
          }}
          onClose={() => setOpenPopover('none')}
        />
      )}

      {shownPopover === 'style' && (
        <div className="ai-style-popover" role="group" aria-label="자연어 제어">
          <label>
            <span>캐릭터</span>
            <select
              value={agent.characterPromptStyle}
              onChange={(event) =>
                patchAgent({ characterPromptStyle: event.target.value as AgentPromptStyle })
              }
            >
              {AGENT_PROMPT_STYLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.shortLabel}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>씬</span>
            <select
              value={agent.scenePromptStyle}
              onChange={(event) =>
                patchAgent({ scenePromptStyle: event.target.value as AgentPromptStyle })
              }
            >
              {AGENT_PROMPT_STYLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.shortLabel}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      <AgentMetricsBar
        metrics={session.metrics}
        running={session.running}
        hasConversation={(session.conversationTurns ?? 0) > 0}
        open={shownPopover === 'metrics'}
        onToggle={() => togglePopover('metrics')}
      />

      {attachedCard && (
        <div className="ai-risu-card-bar">
          {attachedCard.portrait && (
            <img
              src={attachedCard.portrait.dataUrl}
              alt={attachedCard.name}
              className="ai-risu-thumb"
            />
          )}
          <div className="ai-risu-info">
            <b>{attachedCard.name}</b>
            <small>
              {attachedCard.format.toUpperCase()}
              {attachedCard.loreEntries.length > 0
                ? ` · 로어 ${attachedCard.loreEntries.length}`
                : ''}
            </small>
          </div>
          <div className="ai-risu-actions">
            {attachedCard.portrait && (
              <button
                type="button"
                className="link-button"
                title="캐릭터 레퍼런스로 추가"
                onClick={() => void addAttachedPortraitAsReference()}
              >
                레퍼런스
              </button>
            )}
            <button
              type="button"
              className="link-button"
              onClick={() =>
                void openDialog((close) => (
                  <RisuCardDetailModal card={attachedCard} close={close} />
                ))
              }
            >
              보기
            </button>
            <button
              type="button"
              className="icon-button"
              title="첨부 해제"
              aria-label="첨부 해제"
              onClick={detachRisuCard}
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        </div>
      )}

      <div ref={feedRef} className="ai-drawer-feed">
        {feedMessages.length === 0 ? (
          <div className="ai-drawer-empty">
            {!ready ? (
              <div className="ai-setup-card">
                <b>API 또는 로컬 AI를 연결하십시오.</b>
                <div className="agent-step-actions">
                  <button
                    type="button"
                    className="accent"
                    onClick={() => void openMcpAgentSettings()}
                  >
                    설정 열기
                  </button>
                  <button type="button" onClick={() => setSettingsOpen(true, 'agent')}>
                    설정 창
                  </button>
                </div>
              </div>
            ) : (
              <>
                <section className="ai-empty-section">
                  <span className="ai-empty-label">
                    {attachedCard ? `「${attachedCard.name}」 예시 요청` : '예시 요청'}
                  </span>
                  <div className="ai-starter-list">
                    {starterExamples.map((example) => (
                      <button
                        key={example}
                        type="button"
                        className="ai-starter-btn"
                        title="입력창에 채우기"
                        onClick={() => insertIntoComposer(example)}
                      >
                        {example}
                      </button>
                    ))}
                  </div>
                </section>
                <section className="ai-empty-section">
                  <span className="ai-empty-label">명령어</span>
                  <div className="ai-cmd-grid">
                    {AGENT_SLASH_COMMANDS.map((cmd) => (
                      <button
                        key={cmd.id}
                        type="button"
                        className="ai-cmd-chip"
                        title={`${cmd.name}${cmd.args ? ` ${cmd.args}` : ''} 입력`}
                        onClick={() => insertIntoComposer(cmd.insertText)}
                      >
                        <code>{cmd.name}</code>
                        <span>{cmd.label}</span>
                      </button>
                    ))}
                  </div>
                </section>
              </>
            )}
          </div>
        ) : (
          feedMessages.map((message, idx) => {
            const prev = idx > 0 ? feedMessages[idx - 1] : undefined;
            const showCutoff = Boolean(prev?.compacted && !message.compacted);
            return (
              <div key={message.id} className="agent-msg-wrap">
                {showCutoff && (
                  <div className="ai-context-cutoff" role="separator">
                    <span>이전 대화는 압축됨</span>
                  </div>
                )}
                <MessageItem
                  message={message}
                  isLocal={localIds.has(message.id)}
                  running={session.running}
                  cacheActive={cacheActive}
                  sessionMessages={session.messages}
                  sessionIndex={sessionIndexMap.get(message.id) ?? -1}
                  pendingStepId={session.pendingApproval?.stepId}
                />
              </div>
            );
          })
        )}

        {session.pendingPlan && (
          <AgentPlanCard key={session.pendingPlan.planId} plan={session.pendingPlan} />
        )}

        {session.running && !session.pendingApproval && !session.pendingPlan && (
          <div className="ai-running-indicator">
            <span className="mcp-dot running" />
            <span>
              응답 중… ({session.stepCount}/{session.maxSteps})
              {session.activePlan ? ` · ${session.activePlan.stageLabel}` : ''}
            </span>
          </div>
        )}
      </div>

      <div className="ai-drawer-composer">
        {shownPopover === 'auto' && (
          <div
            className="ai-auto-approve-popover"
            role="region"
            aria-label="자동 승인 설정"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setOpenPopover('none');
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
                    patchAgent(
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
                    patchAgent(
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
                onChange={(event) => patchAgent({ autoApproveRead: event.target.checked }, true)}
              />
              <span>읽기 자동 승인</span>
              <small className="ai-auto-badge">Risu 카드 제외</small>
            </label>
            <label className={`ai-auto-row ${!agent.allowWrite ? 'is-disabled' : ''}`}>
              <input
                type="checkbox"
                checked={agent.autoApproveWrite}
                disabled={!agent.allowWrite}
                onChange={(event) => patchAgent({ autoApproveWrite: event.target.checked }, true)}
              />
              <span>쓰기 자동 승인</span>
              {!agent.allowWrite && <small className="ai-auto-badge">권한 꺼짐</small>}
            </label>
            <label className={`ai-auto-row ${!agent.allowGenerate ? 'is-disabled' : ''}`}>
              <input
                type="checkbox"
                checked={agent.autoApproveGenerate}
                disabled={!agent.allowGenerate}
                onChange={(event) =>
                  patchAgent({ autoApproveGenerate: event.target.checked }, true)
                }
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
                onChange={(event) => patchAgent({ autoApproveExport: event.target.checked }, true)}
              />
              <span>내보내기 자동 승인</span>
              {!agent.allowExport && <small className="ai-auto-badge">권한 꺼짐</small>}
            </label>
          </div>
        )}

        {slashMatches.length > 0 && (
          <div className="ai-slash-menu" role="listbox" aria-label="슬래시 명령어">
            {slashMatches.map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={idx === clampedSlashIndex}
                className={`ai-slash-item ${idx === clampedSlashIndex ? 'active' : ''}`}
                onMouseMove={() => idx !== clampedSlashIndex && setSlashIndex(idx)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applySlashCommand(cmd, true);
                }}
              >
                <code>
                  {cmd.name}
                  {cmd.args ? ` ${cmd.args}` : ''}
                </code>
                <span>{cmd.label}</span>
              </button>
            ))}
          </div>
        )}

        {mentionCandidates.length > 0 && (
          <div className="ai-slash-menu" role="listbox" aria-label="항목 참조">
            {mentionCandidates.map((cand, idx) => (
              <button
                key={`${cand.kind}-${cand.id}`}
                type="button"
                role="option"
                aria-selected={idx === clampedMentionIndex}
                className={`ai-slash-item ${idx === clampedMentionIndex ? 'active' : ''}`}
                onMouseMove={() => idx !== clampedMentionIndex && setMentionIndex(idx)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applyMentionCandidate(cand);
                }}
              >
                <span className="ai-mention-row">
                  <span className="pill">{cand.badge}</span>
                  <b>{cand.label}</b>
                </span>
                {cand.sublabel && <span className="ai-mention-sub">{cand.sublabel}</span>}
              </button>
            ))}
          </div>
        )}

        {attachedMentions.length > 0 && (
          <div className="ai-mention-chips">
            {attachedMentions.map((ref) => (
              <span key={`${ref.kind}-${ref.id}`} className="ai-mention-chip">
                <small>{mentionKindLabel(ref.kind)}</small>
                <span>{ref.label}</span>
                <button
                  type="button"
                  title="참조 제거"
                  aria-label={`${ref.label} 참조 제거`}
                  onClick={() => removeAttachedMention(ref.kind, ref.id)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <textarea
          ref={composerRef}
          value={draft}
          rows={3}
          disabled={session.running}
          placeholder={
            ready ? '메시지, @항목, /명령어 입력…' : '설정 필요 (/help · /model 사용 가능)'
          }
          onChange={(event) => {
            setDraft(event.target.value);
            setCursorPos(event.target.selectionStart ?? event.target.value.length);
            setSlashDismissed(false);
            setSlashIndex(0);
            setMentionDismissed(false);
            setMentionIndex(0);
          }}
          onClick={(event) => setCursorPos(event.currentTarget.selectionStart ?? 0)}
          onKeyUp={(event) => setCursorPos(event.currentTarget.selectionStart ?? 0)}
          onKeyDown={onKeyDown}
        />
        <div className="ai-composer-bar">
          <input
            ref={fileInputRef}
            type="file"
            accept=".charx,.png,.json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void attachRisuCardFile(file);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            className="link-button with-icon"
            title="Risu 카드 첨부"
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="portrait" size={13} /> Risu 카드
          </button>
          <button
            type="button"
            className={`ai-auto-trigger with-icon ${shownPopover === 'auto' ? 'active' : ''} ${autoApproveElevated ? 'has-elevated' : ''}`}
            aria-expanded={shownPopover === 'auto'}
            title="자동 승인 설정"
            onClick={() => togglePopover('auto')}
          >
            <Icon name="shield" size={12} />
            <span>{autoApproveSummary}</span>
          </button>
          <button
            type="button"
            className={`ai-plan-toggle ${agent.planMode ? 'active' : ''}`}
            aria-pressed={agent.planMode}
            title="단계 선택 계획 모드 (/plan)"
            onClick={() => patchAgent({ planMode: !agent.planMode }, true)}
          >
            계획{agent.planMode ? ' 켬' : ''}
          </button>
          <div className="header-spacer" />
          {draftTokensEstimate > 0 && !session.running && (
            <small className="ai-draft-tok" title="예상 입력 토큰">
              ~{formatCompactTokens(draftTokensEstimate)} tok
            </small>
          )}
          {session.running ? (
            <button
              type="button"
              className="danger-quiet with-icon"
              onClick={() => void stopAgent()}
            >
              <Icon name="close" size={13} /> 중지
            </button>
          ) : (
            <button
              type="button"
              className="accent"
              disabled={
                !draft.trim().startsWith('/') && (!ready || (!draft.trim() && !attachedCard))
              }
              onClick={submit}
            >
              전송
            </button>
          )}
        </div>
      </div>

      {dragOver && (
        <div className="ai-drawer-drop-overlay">
          <b>Risu 카드 놓기</b>
          <span>.charx · .png · .json</span>
        </div>
      )}
    </aside>
  );
}
