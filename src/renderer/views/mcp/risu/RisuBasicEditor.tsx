import { useEffect, useRef, useState } from 'react';
import type { RisuCardSummary, RisuEditableFields } from '../../../../core/risu/types';
import { Icon } from '../../../components/Icon';
import { saveRisuFields } from '../../../risuStore';

export function RisuBasicEditor({ summary }: { summary: RisuCardSummary }) {
  const [fields, setFields] = useState<RisuEditableFields>(summary.fields);
  const [tagsText, setTagsText] = useState(() => summary.fields.tags.join(', '));
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setFields(summary.fields);
    setTagsText(summary.fields.tags.join(', '));
  }, [summary.sessionId, summary.fields]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const commit = (next: RisuEditableFields) => {
    setFields(next);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void saveRisuFields(next), 220);
  };

  const patch = (partial: Partial<RisuEditableFields>) => commit({ ...fields, ...partial });

  return (
    <div className="risu-basic-editor">
      <div className="three-column-fields">
        <label className="field">
          <span>이름</span>
          <input
            type="text"
            value={fields.name}
            onChange={(event) => patch({ name: event.target.value })}
          />
        </label>
        <label className="field">
          <span>제작자</span>
          <input
            type="text"
            value={fields.creator}
            onChange={(event) => patch({ creator: event.target.value })}
          />
        </label>
        <label className="field">
          <span>버전</span>
          <input
            type="text"
            value={fields.characterVersion}
            placeholder="1.0"
            onChange={(event) => patch({ characterVersion: event.target.value })}
          />
        </label>
      </div>

      <label className="field">
        <span>태그</span>
        <input
          type="text"
          value={tagsText}
          placeholder="fantasy, catgirl"
          onChange={(event) => {
            const raw = event.target.value;
            setTagsText(raw);
            patch({
              tags: raw
                .split(',')
                .map((tag) => tag.trim())
                .filter(Boolean),
            });
          }}
        />
      </label>

      <label className="field">
        <span>설명 · 외형</span>
        <textarea
          rows={7}
          value={fields.description}
          onChange={(event) => patch({ description: event.target.value })}
        />
      </label>

      <div className="two-column-fields">
        <label className="field">
          <span>성격</span>
          <textarea
            rows={4}
            value={fields.personality}
            onChange={(event) => patch({ personality: event.target.value })}
          />
        </label>
        <label className="field">
          <span>배경 · 시나리오</span>
          <textarea
            rows={4}
            value={fields.scenario}
            onChange={(event) => patch({ scenario: event.target.value })}
          />
        </label>
      </div>

      <label className="field">
        <span>첫 대사</span>
        <textarea
          rows={4}
          value={fields.firstMessage}
          onChange={(event) => patch({ firstMessage: event.target.value })}
        />
      </label>

      <div className="risu-alt-greetings">
        <div className="risu-section-head">
          <b>대체 첫 대사 ({fields.alternateGreetings.length})</b>
          <button
            type="button"
            className="link-button with-icon"
            onClick={() => patch({ alternateGreetings: [...fields.alternateGreetings, ''] })}
          >
            <Icon name="plus" size={12} /> 추가
          </button>
        </div>
        {fields.alternateGreetings.map((text, idx) => (
          <div key={idx} className="risu-alt-row">
            <textarea
              rows={2}
              value={text}
              placeholder={`대체 첫 대사 #${idx + 1}`}
              onChange={(event) => {
                const next = [...fields.alternateGreetings];
                next[idx] = event.target.value;
                patch({ alternateGreetings: next });
              }}
            />
            <button
              type="button"
              className="icon-button danger-quiet"
              title="삭제"
              aria-label="삭제"
              onClick={() =>
                patch({
                  alternateGreetings: fields.alternateGreetings.filter((_, i) => i !== idx),
                })
              }
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
        ))}
      </div>

      <div className="two-column-fields">
        <label className="field">
          <span>시스템 프롬프트</span>
          <textarea
            rows={4}
            value={fields.systemPrompt}
            onChange={(event) => patch({ systemPrompt: event.target.value })}
          />
        </label>
        <label className="field">
          <span>대화 후 지침</span>
          <textarea
            rows={4}
            value={fields.postHistoryInstructions}
            onChange={(event) => patch({ postHistoryInstructions: event.target.value })}
          />
        </label>
      </div>

      <label className="field">
        <span>제작자 메모</span>
        <textarea
          rows={3}
          value={fields.creatorNotes}
          onChange={(event) => patch({ creatorNotes: event.target.value })}
        />
      </label>
    </div>
  );
}
