import { appCapabilities } from '../../../desktop';
import { useEffect, useRef, useState } from 'react';
import type { RisuCardSummary, RisuEditableFields } from '../../../../core/risu/types';
import { Icon } from '../../../components/Icon';
import {
  replaceRisuPortrait,
  saveRisuFields,
  sendRisuAssetToAid,
  useRisuStore,
} from '../../../risuStore';

export function RisuBasicEditor({ summary }: { summary: RisuCardSummary }) {
  const portraitThumb = useRisuStore((state) =>
    summary.portraitAssetId ? state.thumbs[summary.portraitAssetId] : undefined,
  );
  const [fields, setFields] = useState<RisuEditableFields>(summary.fields);
  const [tagsText, setTagsText] = useState(() => summary.fields.tags.join(', '));
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setFields(summary.fields);
    setTagsText((current) =>
      current
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .join(', ') === summary.fields.tags.join(', ')
        ? current
        : summary.fields.tags.join(', '),
    );
  }, [summary.sessionId, summary.fields]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const commit = (next: RisuEditableFields) => {
    setFields(next);
    if (appCapabilities().runtime === 'web') return void saveRisuFields(next);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void saveRisuFields(next), 220);
  };

  const patch = (partial: Partial<RisuEditableFields>) => commit({ ...fields, ...partial });

  const moveGreeting = (from: number, to: number) => {
    if (to < 0 || to >= fields.alternateGreetings.length) return;
    const next = [...fields.alternateGreetings];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    patch({ alternateGreetings: next });
  };

  return (
    <div className="risu-basic-editor">
      <div className="risu-basic-hero">
        <div className="risu-hero-portrait">
          <div className="risu-portrait-box">
            {portraitThumb ? (
              <img src={portraitThumb} alt={fields.name} />
            ) : (
              <div className="risu-portrait-empty">
                <Icon name="portrait" size={22} />
                <small>아이콘 없음</small>
              </div>
            )}
          </div>
          <div className="risu-portrait-actions">
            <button type="button" onClick={() => void replaceRisuPortrait()}>
              캐릭터 아이콘
            </button>
            {summary.portraitAssetId && (
              <button
                type="button"
                className="link-button"
                title="캐릭터 레퍼런스로 추가"
                onClick={() =>
                  void sendRisuAssetToAid(summary.portraitAssetId!, 'characterReferences')
                }
              >
                레퍼런스
              </button>
            )}
          </div>
        </div>

        <div className="risu-hero-fields">
          <div className="risu-meta-grid">
            <label className="field">
              <span>이름</span>
              <input
                type="text"
                value={fields.name}
                onChange={(event) => patch({ name: event.target.value })}
              />
            </label>
            <label className="field">
              <span>닉네임</span>
              <input
                type="text"
                value={fields.nickname}
                placeholder="{{char}}"
                onChange={(event) => patch({ nickname: event.target.value })}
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
              <span>캐릭터 버전</span>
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
        </div>
      </div>

      <label className="field">
        <span>설명</span>
        <textarea
          rows={10}
          value={fields.description}
          onChange={(event) => patch({ description: event.target.value })}
        />
      </label>

      <label className="field">
        <span>첫 메시지</span>
        <textarea
          rows={5}
          value={fields.firstMessage}
          onChange={(event) => patch({ firstMessage: event.target.value })}
        />
      </label>

      <div className="risu-alt-greetings">
        <div className="risu-section-head">
          <b>추가 첫 메시지 ({fields.alternateGreetings.length})</b>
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
              placeholder={`추가 첫 메시지 #${idx + 1}`}
              onChange={(event) => {
                const next = [...fields.alternateGreetings];
                next[idx] = event.target.value;
                patch({ alternateGreetings: next });
              }}
            />
            <div className="risu-alt-actions">
              <button
                type="button"
                className="icon-button"
                disabled={idx === 0}
                title="위로 이동"
                aria-label="위로 이동"
                onClick={() => moveGreeting(idx, idx - 1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="icon-button"
                disabled={idx === fields.alternateGreetings.length - 1}
                title="아래로 이동"
                aria-label="아래로 이동"
                onClick={() => moveGreeting(idx, idx + 1)}
              >
                ↓
              </button>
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
          </div>
        ))}
      </div>

      <label className="field">
        <span>제작자 코멘트</span>
        <textarea
          rows={3}
          value={fields.creatorNotes}
          onChange={(event) => patch({ creatorNotes: event.target.value })}
        />
      </label>
    </div>
  );
}
