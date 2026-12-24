import { useEffect, useState } from 'react';
import { requiresApiKey, validateAgentEndpointUrl } from '../../../core/ai/agentSecurity';
import { AGENT_ENDPOINT_PRESETS, type AgentProviderKind } from '../../../core/ai/types';
import {
  clearAgentKey,
  refreshAgentKeyStatus,
  saveAgentKey,
  testAgentConnection,
  useAgentStore,
} from '../../agentStore';
import { Icon } from '../../components/Icon';
import { Card, NumberField, SelectField, Toggle } from '../../components/ui';
import { useLibrary } from '../../store';
import { patchSettings } from './patchSettings';

export function AiAgentTab() {
  const settings = useLibrary().settings;
  const agent = settings.agent;
  const mcp = settings.mcp;
  const keyStatus = useAgentStore((state) => state.keyStatus);
  const testing = useAgentStore((state) => state.testing);
  const testResult = useAgentStore((state) => state.testResult);
  const [keyInput, setKeyInput] = useState('');

  useEffect(() => {
    void refreshAgentKeyStatus();
  }, []);

  const patchAgent = (patch: Partial<typeof agent>) =>
    patchSettings((current) => ({ ...current, agent: { ...current.agent, ...patch } }));

  const patchMcp = (patch: Partial<typeof mcp>) =>
    patchSettings((current) => ({ ...current, mcp: { ...current.mcp, ...patch } }));

  const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
  const needsKey = requiresApiKey(agent.provider, agent.baseUrl);
  const keyStored = keyStatus.stored[agent.provider];
  const keyPreview = keyStatus.previews[agent.provider];

  const applyPreset = (presetId: string) => {
    const preset = AGENT_ENDPOINT_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    patchAgent({
      provider: preset.provider,
      baseUrl: preset.baseUrl,
      model: preset.defaultModel,
    });
  };

  const onSaveKey = () => {
    if (!keyInput.trim()) return;
    void saveAgentKey(agent.provider, keyInput).then((ok) => {
      if (ok) setKeyInput('');
    });
  };

  return (
    <>
      <Card
        title="API · 로컬 AI 연결"
        subtitle="정식 API 키 또는 이 PC의 로컬 AI(Ollama · LM Studio)에 직접 연결합니다."
        actions={
          <button
            type="button"
            className="with-icon"
            disabled={testing || !endpoint.ok}
            onClick={() => void testAgentConnection()}
          >
            <Icon name="refresh" size={13} /> {testing ? '확인 중…' : '연결 테스트'}
          </button>
        }
      >
        <div className="agent-preset-row">
          {AGENT_ENDPOINT_PRESETS.map((preset) => {
            const active =
              agent.provider === preset.provider &&
              (preset.provider !== 'openai-compat' ||
                agent.baseUrl.replace(/\/+$/, '') === preset.baseUrl);
            return (
              <button
                key={preset.id}
                type="button"
                className={active ? 'active' : ''}
                onClick={() => applyPreset(preset.id)}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <div className="two-column-fields">
          <SelectField<AgentProviderKind>
            label="API 형식"
            value={agent.provider}
            options={[
              {
                value: 'openai-compat',
                label: 'OpenAI 호환 (Ollama · LM Studio · OpenAI · OpenRouter)',
              },
              { value: 'gemini', label: 'Google Gemini API' },
              { value: 'anthropic', label: 'Anthropic (Claude API)' },
            ]}
            onChange={(provider) => {
              const preset = AGENT_ENDPOINT_PRESETS.find((item) => item.provider === provider);
              patchAgent({
                provider,
                ...(preset ? { baseUrl: preset.baseUrl, model: preset.defaultModel } : {}),
              });
            }}
          />
          <label className="field">
            <span>모델 이름</span>
            <input
              type="text"
              value={agent.model}
              placeholder="예: qwen2.5:14b, gpt-4.1-mini, gemini-2.5-flash"
              onChange={(event) => patchAgent({ model: event.target.value })}
            />
          </label>
        </div>

        {agent.provider === 'openai-compat' && (
          <label className="field">
            <span>Base URL (로컬 주소 외에는 https://만 허용)</span>
            <input
              type="url"
              value={agent.baseUrl}
              placeholder="http://127.0.0.1:11434/v1"
              onChange={(event) => patchAgent({ baseUrl: event.target.value })}
            />
          </label>
        )}

        {!endpoint.ok ? (
          <p className="field-error">{endpoint.error}</p>
        ) : (
          <div className={`agent-privacy-banner trust-${endpoint.trust}`}>
            <b>
              {endpoint.trust === 'local'
                ? '로컬 실행 (학습 위험 없음)'
                : endpoint.trust === 'cloud-paid'
                  ? '유료 상용 API 안내'
                  : '데이터 학습 · 정책 주의'}
            </b>
            <p>{endpoint.notice}</p>
          </div>
        )}

        <div className="agent-key-box">
          <div className="agent-key-head">
            <span>API 키 {needsKey ? '(필수)' : '(로컬 AI는 비워 두어도 됩니다)'}</span>
            {keyStored && <code>저장됨: {keyPreview}</code>}
          </div>
          <div className="agent-key-row">
            <input
              type="password"
              value={keyInput}
              autoComplete="off"
              placeholder={
                keyStored
                  ? '새 API 키를 입력해 덮어쓰기'
                  : 'API 키를 입력하십시오 (OS 보안 저장소에 암호화)'
              }
              onChange={(event) => setKeyInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') onSaveKey();
              }}
            />
            <button
              type="button"
              className="accent"
              disabled={!keyInput.trim()}
              onClick={onSaveKey}
            >
              저장
            </button>
            {keyStored && (
              <button
                type="button"
                className="danger-quiet"
                onClick={() => void clearAgentKey(agent.provider)}
              >
                삭제
              </button>
            )}
          </div>
          {!keyStatus.secureStorageAvailable && (
            <p className="field-error">
              운영체제 보안 저장소(safeStorage)를 사용할 수 없어 API 키를 저장할 수 없습니다.
            </p>
          )}
          <p className="hint">
            API 키는 Windows 보안 저장소로 암호화되어 별도 보관되며, 라이브러리 파일·백업·렌더러에
            노출되지 않습니다. 리다이렉트를 통한 키 유출을 막기 위해 모든 요청에서 리다이렉트를
            차단합니다.
          </p>
        </div>

        {testResult && (
          <p className={`hint ${testResult.ok ? 'agent-test-ok' : 'field-error'}`}>
            {testResult.message}
          </p>
        )}
      </Card>

      <Card
        title="내장 에이전트 권한 (외부 MCP와 별도 제어)"
        subtitle="외부 MCP 서버 권한과 독립적으로 작동합니다. 쓰기·생성·내보내기 도구는 채팅창에서 매번 승인 후 실행됩니다."
      >
        <Toggle
          label="읽기 전용 도구 자동 승인 (작업·라이브러리·큐 조회)"
          checked={agent.autoApproveRead}
          onChange={(autoApproveRead) => patchAgent({ autoApproveRead })}
        />
        <Toggle
          label="라이브러리 쓰기 도구 허용 (캐릭터·씬 모음·작업·조각 수정)"
          checked={agent.allowWrite}
          onChange={(allowWrite) => patchAgent({ allowWrite })}
        />
        <Toggle
          label="생성 큐 등록 도구 허용 (enqueue_scenes)"
          checked={agent.allowGenerate}
          onChange={(allowGenerate) => patchAgent({ allowGenerate })}
        />
        <Toggle
          label="내보내기 도구 허용 (export_project)"
          checked={agent.allowExport}
          onChange={(allowExport) => patchAgent({ allowExport })}
        />
        <Toggle
          label="이미지 썸네일(Vision) 외부 전송 허용 (기본 꺼짐)"
          checked={agent.allowImageTransfer}
          onChange={(allowImageTransfer) => patchAgent({ allowImageTransfer })}
        />
        <Toggle
          label="현재 보고 있는 작업·씬 정보 자동 첨부"
          checked={agent.includeContext}
          onChange={(includeContext) => patchAgent({ includeContext })}
        />
        <div className="two-column-fields">
          <NumberField
            label="1회 요청 최대 단계 수 (무한 루프 방지)"
            value={agent.maxSteps}
            min={1}
            max={25}
            integer
            suffix="단계"
            onChange={(maxSteps) => patchAgent({ maxSteps })}
          />
        </div>
        <p className="hint">
          보안 격리를 위해 외부 MCP 클라이언트는 내장 에이전트와 저장된 API 키를 호출할 수 없습니다.
        </p>
      </Card>

      <Card
        title="공통 비용 안전장치 (MCP · 내장 에이전트 공통)"
        subtitle="어느 AI도 끌 수 없는 메인 프로세스 강제 제한입니다."
      >
        <Toggle
          label="Opus 무료 범위만 허용 (≤1024×1024, ≤28 steps)"
          checked={mcp.freeOnly}
          onChange={(freeOnly) => patchMcp({ freeOnly })}
        />
        <Toggle
          label="생성 큐 등록 시 일시 중지 상태로 대기"
          checked={mcp.pauseOnEnqueue}
          onChange={(pauseOnEnqueue) => patchMcp({ pauseOnEnqueue })}
        />
        <div className="two-column-fields">
          <NumberField
            label="요청 1회 최대 생성 장수"
            value={mcp.maxBatchCount}
            min={1}
            max={200}
            integer
            suffix="장"
            onChange={(maxBatchCount) => patchMcp({ maxBatchCount })}
          />
        </div>
      </Card>
    </>
  );
}
