import { TAG_VALIDATION_OPTIONS } from '../../core/ai/agentPrompt';
import { AGENT_CONTEXT_TOOL_NAMES, RISU_CARD_TOOL_NAMES } from '../../core/ai/toolCatalog';
import type { McpSettings, TagValidationMode } from '../../core/ai/types';
import { setMcpTab } from '../mcpStore';
import { confirmMcpAgentContextWarning, confirmMcpImageTransferWarning } from '../mcpWarning';
import { confirmRisuCardAiWarning } from '../risuWarning';
import { NumberField, SelectField, Toggle } from './ui';

export function McpGuardrailsSection({
  mcp,
  onPatch,
  variant,
}: {
  mcp: McpSettings;
  onPatch: (patch: Partial<McpSettings>) => void;
  variant: 'console' | 'settings';
}) {
  const toggleAllowGenerate = (allowGenerate: boolean) =>
    onPatch({
      allowGenerate,
      ...(allowGenerate
        ? { disabledTools: mcp.disabledTools.filter((t) => t !== 'enqueue_scenes') }
        : {}),
    });

  const toggleAllowRisuCardRead = (allowRisuCardRead: boolean) => {
    if (!allowRisuCardRead) {
      onPatch({ allowRisuCardRead: false });
      return;
    }
    void confirmRisuCardAiWarning({ channel: 'mcp', force: true }).then((ok) => {
      if (ok) {
        onPatch({
          allowRisuCardRead: true,
          disabledTools: mcp.disabledTools.filter((t) => !RISU_CARD_TOOL_NAMES.has(t)),
        });
      }
    });
  };

  const toggleAllowImageTransfer = (allowImageTransfer: boolean) => {
    if (!allowImageTransfer) {
      onPatch({ allowImageTransfer: false });
      return;
    }
    void confirmMcpImageTransferWarning().then((ok) => {
      if (ok) onPatch({ allowImageTransfer: true });
    });
  };

  const toggleAllowAgentContextRead = (allowAgentContextRead: boolean) => {
    if (!allowAgentContextRead) {
      onPatch({ allowAgentContextRead: false });
      return;
    }
    void confirmMcpAgentContextWarning().then((ok) => {
      if (ok) {
        onPatch({
          allowAgentContextRead: true,
          disabledTools: mcp.disabledTools.filter((t) => !AGENT_CONTEXT_TOOL_NAMES.has(t)),
        });
      }
    });
  };

  if (variant === 'settings') {
    return (
      <>
        <Toggle
          label="Opus 무료 범위만 허용"
          checked={mcp.freeOnly}
          onChange={(freeOnly) => onPatch({ freeOnly })}
        />
        <Toggle
          label="큐 등록 시 일시 중지"
          checked={mcp.pauseOnEnqueue}
          onChange={(pauseOnEnqueue) => onPatch({ pauseOnEnqueue })}
        />
        <Toggle
          label="라이브러리 쓰기 허용"
          checked={mcp.allowWrite}
          onChange={(allowWrite) => onPatch({ allowWrite })}
        />
        <Toggle
          label="생성 큐 등록 허용"
          checked={mcp.allowGenerate}
          onChange={toggleAllowGenerate}
        />
        <Toggle
          label="이미지 외부 전송 허용"
          checked={mcp.allowImageTransfer}
          onChange={toggleAllowImageTransfer}
        />
        <Toggle
          label="열린 Risu 카드 읽기 허용"
          checked={mcp.allowRisuCardRead}
          onChange={toggleAllowRisuCardRead}
        />
        <Toggle
          label="내장 에이전트 컨텍스트 읽기 허용"
          checked={mcp.allowAgentContextRead}
          onChange={toggleAllowAgentContextRead}
        />
        <div className="two-column-fields">
          <NumberField
            label="1회 최대 생성 수"
            value={mcp.maxBatchCount}
            min={1}
            max={200}
            integer
            suffix="장"
            onChange={(maxBatchCount) => onPatch({ maxBatchCount })}
          />
          <SelectField<TagValidationMode>
            label="사전 태그 검증"
            value={mcp.tagValidation}
            options={TAG_VALIDATION_OPTIONS.map((item) => ({
              value: item.value,
              label: item.label,
            }))}
            onChange={(tagValidation) => onPatch({ tagValidation })}
          />
        </div>
      </>
    );
  }

  return (
    <div className="mcp-guardrail-list">
      <div className={`mcp-guardrail-row ${mcp.freeOnly ? '' : 'warn'}`}>
        <Toggle
          label="Opus 무료 범위만 허용"
          checked={mcp.freeOnly}
          onChange={(freeOnly) => onPatch({ freeOnly })}
        />
        <span className={`pill ${mcp.freeOnly ? 'safe' : 'warn'}`}>
          {mcp.freeOnly ? '≤1024 · ≤28스텝' : '유료 허용'}
        </span>
      </div>

      <div className="mcp-guardrail-row">
        <Toggle
          label="큐 등록 시 일시 중지"
          checked={mcp.pauseOnEnqueue}
          onChange={(pauseOnEnqueue) => onPatch({ pauseOnEnqueue })}
        />
        <span className="pill">{mcp.pauseOnEnqueue ? '승인 대기' : '즉시 생성'}</span>
      </div>

      <div className="mcp-guardrail-row">
        <Toggle
          label="라이브러리 쓰기 허용"
          checked={mcp.allowWrite}
          onChange={(allowWrite) => onPatch({ allowWrite })}
        />
        <span className="pill">{mcp.allowWrite ? '허용' : '차단'}</span>
      </div>

      <div className="mcp-guardrail-row">
        <Toggle
          label="생성 큐 등록 허용"
          checked={mcp.allowGenerate}
          onChange={toggleAllowGenerate}
        />
        <span className="pill">{mcp.allowGenerate ? '허용' : '차단'}</span>
      </div>

      <div className={`mcp-guardrail-row ${mcp.allowImageTransfer ? 'warn' : ''}`}>
        <Toggle
          label="이미지 외부 전송 허용"
          checked={mcp.allowImageTransfer}
          onChange={toggleAllowImageTransfer}
        />
        <span className={`pill ${mcp.allowImageTransfer ? 'warn' : ''}`}>
          {mcp.allowImageTransfer ? '허용 (주의)' : '차단'}
        </span>
      </div>

      <div className={`mcp-guardrail-row ${mcp.allowRisuCardRead ? 'warn' : ''}`}>
        <Toggle
          label="열린 Risu 카드 읽기 허용"
          checked={mcp.allowRisuCardRead}
          onChange={toggleAllowRisuCardRead}
        />
        <span className={`pill ${mcp.allowRisuCardRead ? 'warn' : ''}`}>
          {mcp.allowRisuCardRead ? '허용 (주의)' : '차단'}
        </span>
      </div>

      <div className={`mcp-guardrail-row ${mcp.allowAgentContextRead ? 'warn' : ''}`}>
        <Toggle
          label="내장 에이전트 컨텍스트 읽기 허용"
          checked={mcp.allowAgentContextRead}
          onChange={toggleAllowAgentContextRead}
        />
        <span className={`pill ${mcp.allowAgentContextRead ? 'warn' : ''}`}>
          {mcp.allowAgentContextRead ? '허용 (주의)' : '차단'}
        </span>
      </div>

      {mcp.disabledTools.length > 0 && (
        <div className="mcp-guardrail-row">
          <span className="mcp-disabled-summary">
            개별 차단된 도구 <b>{mcp.disabledTools.length}개</b>
          </span>
          <button type="button" className="link-button" onClick={() => setMcpTab('tools')}>
            도구 관리에서 보기
          </button>
        </div>
      )}

      <div className="two-column-fields mcp-guardrail-fields">
        <NumberField
          label="1회 최대 생성 수"
          value={mcp.maxBatchCount}
          min={1}
          max={200}
          integer
          suffix="장"
          disabled={!mcp.allowGenerate}
          onChange={(maxBatchCount) => onPatch({ maxBatchCount })}
        />
        <SelectField<TagValidationMode>
          label="사전 태그 검증"
          value={mcp.tagValidation}
          options={TAG_VALIDATION_OPTIONS.map((item) => ({
            value: item.value,
            label: item.label,
          }))}
          onChange={(tagValidation) => onPatch({ tagValidation })}
        />
      </div>
    </div>
  );
}
