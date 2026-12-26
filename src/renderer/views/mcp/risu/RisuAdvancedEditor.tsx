import { appCapabilities } from '../../../desktop';
import { useEffect, useRef, useState } from 'react';
import type { RisuCardSummary, RisuEditableFields } from '../../../../core/risu/types';
import { saveRisuFields } from '../../../risuStore';

export function RisuAdvancedEditor({ summary }: { summary: RisuCardSummary }) {
  const [fields, setFields] = useState<RisuEditableFields>(summary.fields);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setFields(summary.fields);
  }, [summary.sessionId, summary.fields]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const patch = (partial: Partial<RisuEditableFields>) => {
    const next = { ...fields, ...partial };
    setFields(next);
    if (appCapabilities().runtime === 'web') return void saveRisuFields(next);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void saveRisuFields(next), 220);
  };

  return (
    <div className="risu-basic-editor">
      <div className="two-column-fields">
        <label className="field">
          <span>시스템 프롬프트</span>
          <textarea
            rows={5}
            value={fields.systemPrompt}
            onChange={(event) => patch({ systemPrompt: event.target.value })}
          />
        </label>
        <label className="field">
          <span>글로벌 노트 덮어쓰기</span>
          <textarea
            rows={5}
            value={fields.postHistoryInstructions}
            onChange={(event) => patch({ postHistoryInstructions: event.target.value })}
          />
        </label>
      </div>

      <label className="field">
        <span>추가 디스크립션</span>
        <textarea
          rows={5}
          value={fields.additionalText}
          onChange={(event) => patch({ additionalText: event.target.value })}
        />
      </label>

      <label className="field">
        <span>예시 대화</span>
        <textarea
          rows={5}
          value={fields.exampleMessage}
          placeholder={'<START>\n{{user}}: 안녕\n{{char}}: 안녕하세요'}
          onChange={(event) => patch({ exampleMessage: event.target.value })}
        />
      </label>

      <div className="field">
        <span>깊이 프롬프트</span>
        <div className="risu-depth-row">
          <input
            type="number"
            min={0}
            max={1000}
            value={fields.depthPromptDepth}
            aria-label="깊이"
            title="깊이"
            onChange={(event) => {
              const raw = Number(event.target.value);
              patch({
                depthPromptDepth: Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0,
              });
            }}
          />
          <input
            type="text"
            value={fields.depthPromptText}
            aria-label="깊이 프롬프트 내용"
            placeholder="프롬프트"
            onChange={(event) => patch({ depthPromptText: event.target.value })}
          />
        </div>
      </div>

      <label className="field">
        <span>백그라운드 임베딩</span>
        <textarea
          className="risu-code-textarea"
          rows={5}
          value={fields.backgroundHTML}
          placeholder="<style>…</style>"
          onChange={(event) => patch({ backgroundHTML: event.target.value })}
        />
      </label>

      <div className="two-column-fields">
        <label className="field">
          <span>기본 변수</span>
          <textarea
            className="risu-code-textarea"
            rows={4}
            value={fields.defaultVariables}
            placeholder="변수=값"
            onChange={(event) => patch({ defaultVariables: event.target.value })}
          />
        </label>
        <label className="field">
          <span>커스텀 토글</span>
          <textarea
            className="risu-code-textarea"
            rows={4}
            value={fields.customModuleToggle}
            placeholder="cot=COT 토글"
            onChange={(event) => patch({ customModuleToggle: event.target.value })}
          />
        </label>
      </div>
    </div>
  );
}
