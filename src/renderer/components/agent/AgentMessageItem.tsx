import { useState } from 'react';
import { TARGET_KIND_LABEL } from '../../../core/ai/agentLinks';
import { formatCompactTokens, formatUsd } from '../../../core/ai/agentMetrics';
import type { AgentMessage } from '../../../core/ai/types';
import { agentTargetIcon, navigateToAgentTarget } from '../../agentNavigation';
import {
  editAgentAssistantMessage,
  editAgentUserMessage,
  forkAgentFromMessage,
  regenerateAgentMessage,
} from '../../agentStore';
import { toast } from '../../store';
import { AgentMessageText } from '../AgentMessageText';
import { openDialog } from '../dialogStack';
import { Icon } from '../Icon';
import { RegenerateConfirmModal, RewindConfirmModal } from './AgentModals';
import { countUndoableSteps } from './agentStepHelpers';
import { AgentToolStepCard } from './AgentToolStepCard';

export function AgentMessageItem({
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
            <AgentToolStepCard key={step.id} step={step} isPending={step.id === pendingStepId} />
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
