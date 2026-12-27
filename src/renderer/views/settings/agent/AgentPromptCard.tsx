import { useState } from 'react';
import {
  AGENT_PROMPT_STYLE_OPTIONS,
  DEFAULT_AGENT_SYSTEM_PROMPT,
  TAG_VALIDATION_OPTIONS,
  WRITING_LANGUAGE_OPTIONS,
} from '../../../../core/ai/agentPrompt';
import type { AgentPromptStyle, AgentSettings, TagValidationMode } from '../../../../core/ai/types';
import { Icon } from '../../../components/Icon';
import { Card, SelectField } from '../../../components/ui';
import { appCapabilities } from '../../../desktop';

export function AgentPromptCard({
  agent,
  tagValidation,
  layout,
  onPatch,
  onChangeTagValidation,
}: {
  agent: AgentSettings;
  tagValidation: TagValidationMode;
  layout: 'compact' | 'wide';
  onPatch: (patch: Partial<AgentSettings>) => void;
  onChangeTagValidation: (mode: TagValidationMode) => void;
}) {
  const [showBasePrompt, setShowBasePrompt] = useState(false);
  const web = appCapabilities().runtime === 'web';

  const isCustomPrompt =
    Boolean(agent.systemPrompt.trim()) &&
    agent.systemPrompt.trim() !== DEFAULT_AGENT_SYSTEM_PROMPT.trim();
  const displayedPrompt = agent.systemPrompt || DEFAULT_AGENT_SYSTEM_PROMPT;
  const hasCustomInstructions = Boolean(agent.customInstructions.trim());

  return (
    <Card
      title="지침 · 자연어"
      actions={
        <div className="agent-card-actions">
          {hasCustomInstructions && <span className="pill safe">커스텀 활성</span>}
          <span className={`pill ${isCustomPrompt ? 'warn' : ''}`}>
            기본 지침 {isCustomPrompt ? '수정됨' : '기본값'}
          </span>
        </div>
      }
    >
      <div className="two-column-fields">
        <SelectField<AgentPromptStyle>
          label="캐릭터 자연어"
          value={agent.characterPromptStyle}
          options={AGENT_PROMPT_STYLE_OPTIONS.map((item) => ({
            value: item.value,
            label: item.label,
          }))}
          onChange={(characterPromptStyle) => onPatch({ characterPromptStyle })}
        />
        <SelectField<AgentPromptStyle>
          label="씬 자연어"
          value={agent.scenePromptStyle}
          options={AGENT_PROMPT_STYLE_OPTIONS.map((item) => ({
            value: item.value,
            label: item.label,
          }))}
          onChange={(scenePromptStyle) => onPatch({ scenePromptStyle })}
        />
      </div>

      <div className="two-column-fields">
        <SelectField
          label="캐릭터 시트 언어"
          value={agent.sheetLanguage}
          options={WRITING_LANGUAGE_OPTIONS}
          onChange={(sheetLanguage) => onPatch({ sheetLanguage })}
        />
        <SelectField
          label="Risu 카드 언어"
          value={agent.risuCardLanguage}
          options={WRITING_LANGUAGE_OPTIONS}
          onChange={(risuCardLanguage) => onPatch({ risuCardLanguage })}
        />
      </div>

      <SelectField<TagValidationMode>
        label={web ? '사전 태그 검증' : '사전 태그 검증 (MCP 공통)'}
        value={tagValidation}
        options={TAG_VALIDATION_OPTIONS.map((item) => ({
          value: item.value,
          label: item.label,
        }))}
        onChange={onChangeTagValidation}
      />

      <label className="field agent-prompt-field">
        <div className="agent-prompt-head">
          <span>커스텀 지침 (기본 지침 뒤에 추가)</span>
          <div className="agent-card-actions">
            <small>{agent.customInstructions.length.toLocaleString()}자</small>
            {hasCustomInstructions && (
              <button
                type="button"
                className="link-button"
                onClick={() => onPatch({ customInstructions: '' })}
              >
                지우기
              </button>
            )}
          </div>
        </div>
        <textarea
          className="agent-prompt-textarea"
          rows={layout === 'wide' ? 6 : 5}
          value={agent.customInstructions}
          placeholder="예: 수채화 톤을 우선하고, 씬 프롬프트는 핵심 태그 위주로 간결하게 작성하십시오."
          onChange={(event) => onPatch({ customInstructions: event.target.value })}
        />
      </label>

      <div className="agent-base-prompt-toggle">
        <button type="button" className="link-button" onClick={() => setShowBasePrompt((v) => !v)}>
          {showBasePrompt ? '기본 지침 접기 ▴' : '기본 지침 보기 · 수정 ▾'}
        </button>
        {isCustomPrompt && (
          <button
            type="button"
            className="link-button with-icon"
            onClick={() => onPatch({ systemPrompt: '' })}
          >
            <Icon name="undo" size={12} /> 기본값 초기화
          </button>
        )}
      </div>

      {showBasePrompt && (
        <label className="field agent-prompt-field">
          <div className="agent-prompt-head">
            <span>기본 지침 (앱 내장)</span>
            <small>{displayedPrompt.length.toLocaleString()}자</small>
          </div>
          <textarea
            className="agent-prompt-textarea"
            rows={layout === 'wide' ? 10 : 8}
            value={displayedPrompt}
            onChange={(event) => {
              const next = event.target.value;
              onPatch({
                systemPrompt: next.trim() === DEFAULT_AGENT_SYSTEM_PROMPT.trim() ? '' : next,
              });
            }}
          />
        </label>
      )}
    </Card>
  );
}
