import { appCapabilities } from '../../../desktop';
import type { AgentSettings, McpSettings } from '../../../../core/ai/types';
import { Card, NumberField, Toggle } from '../../../components/ui';

export function AgentPermissionsCard({
  agent,
  onPatch,
}: {
  agent: AgentSettings;
  onPatch: (patch: Partial<AgentSettings>) => void;
}) {
  const web = appCapabilities().runtime === 'web';
  return (
    <Card title="에이전트 권한">
      {!web && (
        <Toggle
          label="읽기 자동 승인 (Risu 카드 제외)"
          checked={agent.autoApproveRead}
          onChange={(autoApproveRead) => onPatch({ autoApproveRead })}
        />
      )}
      <div className="agent-perm-pair">
        <Toggle
          label="라이브러리 쓰기 허용"
          checked={agent.allowWrite}
          onChange={(allowWrite) => onPatch({ allowWrite })}
        />
        {!web && (
          <Toggle
            label="쓰기 자동 승인"
            checked={agent.autoApproveWrite}
            disabled={!agent.allowWrite}
            onChange={(autoApproveWrite) => onPatch({ autoApproveWrite })}
          />
        )}
      </div>
      <div className="agent-perm-pair">
        <Toggle
          label="생성 큐 등록 허용"
          checked={agent.allowGenerate}
          onChange={(allowGenerate) => onPatch({ allowGenerate })}
        />
        {!web && (
          <Toggle
            label="생성 큐 자동 승인"
            checked={agent.autoApproveGenerate}
            disabled={!agent.allowGenerate}
            onChange={(autoApproveGenerate) => onPatch({ autoApproveGenerate })}
          />
        )}
      </div>
      <div className="agent-perm-pair">
        <Toggle
          label="내보내기 허용"
          checked={agent.allowExport}
          onChange={(allowExport) => onPatch({ allowExport })}
        />
        {!web && (
          <Toggle
            label="내보내기 자동 승인"
            checked={agent.autoApproveExport}
            disabled={!agent.allowExport}
            onChange={(autoApproveExport) => onPatch({ autoApproveExport })}
          />
        )}
      </div>
      {!web && (
        <Toggle
          label="이미지 외부 전송 허용"
          checked={agent.allowImageTransfer}
          onChange={(allowImageTransfer) => onPatch({ allowImageTransfer })}
        />
      )}
      <Toggle
        label="현재 화면 참고"
        checked={agent.includeContext}
        onChange={(includeContext) => onPatch({ includeContext })}
      />
      <div className="two-column-fields">
        <NumberField
          label="최대 실행 단계"
          value={agent.maxSteps}
          min={1}
          max={500}
          disabled={agent.unlimitedSteps}
          integer
          suffix="단계"
          onChange={(maxSteps) => onPatch({ maxSteps })}
        />
        <Toggle
          label="단계 제한 없음"
          checked={agent.unlimitedSteps}
          onChange={(unlimitedSteps) => onPatch({ unlimitedSteps })}
        />
      </div>
      {agent.unlimitedSteps && (
        <p className="hint">장시간 실행하면 API 비용이 계속 발생할 수 있습니다.</p>
      )}
    </Card>
  );
}

export function AgentGuardrailsCard({
  mcp,
  onPatch,
}: {
  mcp: McpSettings;
  onPatch: (patch: Partial<McpSettings>) => void;
}) {
  const web = appCapabilities().runtime === 'web';
  return (
    <Card title={web ? '비용 제한' : '비용 제한 (MCP 공통)'}>
      <Toggle
        label="Opus 무료 범위만 허용"
        disabled={web}
        checked={web || mcp.freeOnly}
        onChange={(freeOnly) => onPatch({ freeOnly })}
      />
      <Toggle
        label="큐 등록 시 일시 중지"
        disabled={web}
        checked={web || mcp.pauseOnEnqueue}
        onChange={(pauseOnEnqueue) => onPatch({ pauseOnEnqueue })}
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
      </div>
    </Card>
  );
}
