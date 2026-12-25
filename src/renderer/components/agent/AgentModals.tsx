import { useState } from 'react';
import type { AgentMessage, RisuCardAttachment } from '../../../core/ai/types';
import {
  addAttachedPortraitAsReference,
  regenerateAgentMessage,
  rewindAgentToMessage,
} from '../../agentStore';
import { Modal } from '../Dialogs';
import { Icon } from '../Icon';
import { countUndoableSteps } from './agentStepHelpers';

export function RisuCardDetailModal({
  card,
  close,
}: {
  card: RisuCardAttachment;
  close: () => void;
}) {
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

export function RewindConfirmModal({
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

export function RegenerateConfirmModal({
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
