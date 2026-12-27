import { useState } from 'react';
import {
  DEFAULT_RISU_CARD_GUIDE_EN,
  DEFAULT_RISU_CARD_GUIDE_KO,
  RISU_GUIDE_LANGUAGE_OPTIONS,
  defaultRisuCardGuide,
  resolveRisuGuideLanguage,
} from '../../../../core/ai/risuCardGuide';
import type {
  AgentSettings,
  RisuGuideLanguage,
  RisuGuideLanguageMode,
} from '../../../../core/ai/types';
import { Icon } from '../../../components/Icon';
import { Card, SelectField } from '../../../components/ui';

export function AgentRisuGuideCard({
  agent,
  layout,
  onPatch,
}: {
  agent: AgentSettings;
  layout: 'compact' | 'wide';
  onPatch: (patch: Partial<AgentSettings>) => void;
}) {
  const [showBaseGuide, setShowBaseGuide] = useState(false);
  const [editLang, setEditLang] = useState<RisuGuideLanguage>(() =>
    resolveRisuGuideLanguage(agent),
  );

  const isKoCustom =
    Boolean(agent.risuGuidePromptKo.trim()) &&
    agent.risuGuidePromptKo.trim() !== DEFAULT_RISU_CARD_GUIDE_KO.trim();
  const isEnCustom =
    Boolean(agent.risuGuidePromptEn.trim()) &&
    agent.risuGuidePromptEn.trim() !== DEFAULT_RISU_CARD_GUIDE_EN.trim();
  const anyBaseCustom = isKoCustom || isEnCustom;
  const hasCustom = Boolean(agent.risuGuideCustom.trim());

  const defaultBase = defaultRisuCardGuide(editLang);
  const storedBase = editLang === 'ko' ? agent.risuGuidePromptKo : agent.risuGuidePromptEn;
  const displayedBase = storedBase || defaultBase;
  const isCurrentBaseCustom = editLang === 'ko' ? isKoCustom : isEnCustom;

  return (
    <Card
      title="Risu 카드 작성 가이드"
      actions={
        <div className="agent-card-actions">
          {hasCustom && <span className="pill safe">커스텀 활성</span>}
          <span className={`pill ${anyBaseCustom ? 'warn' : ''}`}>
            기본 가이드 {anyBaseCustom ? '수정됨' : '기본값'}
          </span>
        </div>
      }
    >
      <SelectField<RisuGuideLanguageMode>
        label="가이드 언어"
        value={agent.risuGuideLanguage}
        options={RISU_GUIDE_LANGUAGE_OPTIONS}
        onChange={(risuGuideLanguage) => {
          onPatch({ risuGuideLanguage });
          setEditLang(resolveRisuGuideLanguage({ ...agent, risuGuideLanguage }));
        }}
      />

      <label className="field agent-prompt-field">
        <div className="agent-prompt-head">
          <span>커스텀 지침 (기본 가이드 뒤에 추가)</span>
          <div className="agent-card-actions">
            <small>{agent.risuGuideCustom.length.toLocaleString()}자</small>
            {hasCustom && (
              <button
                type="button"
                className="link-button"
                onClick={() => onPatch({ risuGuideCustom: '' })}
              >
                지우기
              </button>
            )}
          </div>
        </div>
        <textarea
          className="agent-prompt-textarea"
          rows={layout === 'wide' ? 5 : 4}
          value={agent.risuGuideCustom}
          placeholder="예: 선호하는 섹션 구성, 시뮬봇 상태 규칙, 금지 표현 등을 적으십시오."
          onChange={(event) => onPatch({ risuGuideCustom: event.target.value })}
        />
      </label>

      <div className="agent-base-prompt-toggle">
        <button type="button" className="link-button" onClick={() => setShowBaseGuide((v) => !v)}>
          {showBaseGuide ? '기본 가이드 접기 ▴' : '기본 가이드 보기 · 수정 ▾'}
        </button>
        {showBaseGuide && isCurrentBaseCustom && (
          <button
            type="button"
            className="link-button with-icon"
            onClick={() =>
              onPatch(editLang === 'ko' ? { risuGuidePromptKo: '' } : { risuGuidePromptEn: '' })
            }
          >
            <Icon name="undo" size={12} /> 기본값 초기화
          </button>
        )}
      </div>

      {showBaseGuide && (
        <>
          <div className="agent-base-prompt-toggle">
            <div className="segmented compact" role="tablist" aria-label="기본 가이드 언어">
              <button
                type="button"
                role="tab"
                aria-selected={editLang === 'ko'}
                className={editLang === 'ko' ? 'active' : ''}
                onClick={() => setEditLang('ko')}
              >
                한국어{isKoCustom ? ' · 수정됨' : ''}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editLang === 'en'}
                className={editLang === 'en' ? 'active' : ''}
                onClick={() => setEditLang('en')}
              >
                영문{isEnCustom ? ' · 수정됨' : ''}
              </button>
            </div>
            <small>{displayedBase.length.toLocaleString()}자</small>
          </div>

          <label className="field agent-prompt-field">
            <textarea
              className="agent-prompt-textarea"
              aria-label={editLang === 'ko' ? '한국어 기본 가이드' : '영문 기본 가이드'}
              rows={layout === 'wide' ? 12 : 10}
              value={displayedBase}
              onChange={(event) => {
                const next = event.target.value;
                const isDefault = next.trim() === defaultBase.trim();
                onPatch(
                  editLang === 'ko'
                    ? { risuGuidePromptKo: isDefault ? '' : next }
                    : { risuGuidePromptEn: isDefault ? '' : next },
                );
              }}
            />
          </label>
        </>
      )}
    </Card>
  );
}
