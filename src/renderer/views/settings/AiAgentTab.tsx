import { useEffect, useRef, useState } from 'react';
import {
  AGENT_PROMPT_STYLE_OPTIONS,
  DEFAULT_AGENT_SYSTEM_PROMPT,
  promptStyleOption,
} from '../../../core/ai/agentPrompt';
import {
  catalogModelsFor,
  requiresApiKey,
  validateAgentEndpointUrl,
} from '../../../core/ai/agentSecurity';
import {
  AGENT_ENDPOINT_PRESETS,
  VERTEX_LOCATIONS,
  type AgentPromptStyle,
  type AgentProviderKind,
  type VertexAuthMode,
} from '../../../core/ai/types';
import {
  clearAgentKey,
  fetchAgentModels,
  importVertexServiceAccountJson,
  refreshAgentKeyStatus,
  saveAgentKey,
  testAgentConnection,
  useAgentStore,
} from '../../agentStore';
import { Icon } from '../../components/Icon';
import { Card, NumberField, SelectField, Toggle } from '../../components/ui';
import { setAgentDrawerOpen } from '../../layout';
import { openMcpAgentSettings } from '../../mcpStore';
import { setSettingsOpen, useLibrary } from '../../store';
import { patchSettings } from './patchSettings';

const CUSTOM_MODEL_VALUE = '__custom__';
const CUSTOM_LOCATION_VALUE = '__custom__';

export function AiAgentSettingsPanel({ layout = 'compact' }: { layout?: 'compact' | 'wide' }) {
  const settings = useLibrary().settings;
  const agent = settings.agent;
  const mcp = settings.mcp;
  const keyStatus = useAgentStore((state) => state.keyStatus);
  const fetchedModels = useAgentStore((state) => state.fetchedModels);
  const fetchedModelsKey = useAgentStore((state) => state.fetchedModelsKey);
  const fetchingModels = useAgentStore((state) => state.fetchingModels);
  const testing = useAgentStore((state) => state.testing);
  const testResult = useAgentStore((state) => state.testResult);
  const [keyInput, setKeyInput] = useState('');
  const [showJsonPaste, setShowJsonPaste] = useState(false);
  const [jsonPasteInput, setJsonPasteInput] = useState('');
  const vertexFileInputRef = useRef<HTMLInputElement>(null);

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
  const isVertexServiceAccount =
    agent.provider === 'vertex' && agent.vertexAuthMode === 'service-account';

  const modelCacheKey = `${agent.provider}:${agent.baseUrl.replace(/\/+$/, '')}`;
  const catalogModels = catalogModelsFor(agent.provider, agent.baseUrl);
  const liveModels = fetchedModelsKey === modelCacheKey ? fetchedModels : [];
  const liveIds = new Set(liveModels.map((item) => item.id));
  const mergedCatalog = catalogModels.filter((item) => !liveIds.has(item.id));
  const allKnownIds = new Set([
    ...liveModels.map((item) => item.id),
    ...mergedCatalog.map((item) => item.id),
  ]);
  const selectedDropdownModel = allKnownIds.has(agent.model) ? agent.model : CUSTOM_MODEL_VALUE;

  const knownLocation = VERTEX_LOCATIONS.some((item) => item.value === agent.vertexLocation);
  const selectedLocationOption = knownLocation ? agent.vertexLocation : CUSTOM_LOCATION_VALUE;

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

  const handleVertexJsonText = (rawText: string) => {
    void importVertexServiceAccountJson(rawText).then((info) => {
      if (!info) return;
      patchAgent({
        vertexAuthMode: 'service-account',
        vertexProject: info.projectId,
      });
      setJsonPasteInput('');
      setShowJsonPaste(false);
    });
  };

  const connectionCard = (
    <Card
      title="API · Vertex AI · 로컬 AI 연결"
      subtitle="정식 API 키, Google Cloud Vertex AI 서비스 계정 JSON, 또는 로컬 AI(Ollama · LM Studio)에 연결합니다."
      actions={
        <div className="agent-card-actions">
          {layout === 'compact' && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setSettingsOpen(false);
                void openMcpAgentSettings();
              }}
            >
              큰 화면에서 설정
            </button>
          )}
          <button
            type="button"
            className="with-icon"
            disabled={testing || !endpoint.ok}
            onClick={() => void testAgentConnection()}
          >
            <Icon name="refresh" size={13} /> {testing ? '확인 중…' : '연결 테스트'}
          </button>
        </div>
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

      <SelectField<AgentProviderKind>
        label="API 형식"
        value={agent.provider}
        options={[
          {
            value: 'openai-compat',
            label: 'OpenAI 호환 (Ollama · LM Studio · OpenAI · OpenRouter · DeepSeek)',
          },
          { value: 'gemini', label: 'Google Gemini API (AI Studio)' },
          { value: 'vertex', label: 'Google Vertex AI (서비스 계정 JSON · Express API 키)' },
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

      <div className="agent-model-section">
        <div className="agent-model-head">
          <span>모델 선택 또는 직접 입력</span>
          {agent.provider !== 'vertex' && (
            <button
              type="button"
              className="link-button with-icon"
              disabled={fetchingModels || !endpoint.ok}
              onClick={() => void fetchAgentModels(modelCacheKey)}
            >
              <Icon name="refresh" size={12} />
              {fetchingModels ? '불러오는 중…' : '서버 모델 목록 불러오기'}
            </button>
          )}
        </div>
        <div className="two-column-fields">
          <label className="field">
            <span>모델 목록</span>
            <select
              value={selectedDropdownModel}
              onChange={(event) => {
                if (event.target.value !== CUSTOM_MODEL_VALUE) {
                  patchAgent({ model: event.target.value });
                }
              }}
            >
              {liveModels.length > 0 && (
                <optgroup label={`서버에서 불러온 모델 (${liveModels.length})`}>
                  {liveModels.map((item) => (
                    <option key={`live-${item.id}`} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </optgroup>
              )}
              {mergedCatalog.length > 0 && (
                <optgroup label="현재 주요 서비스 모델">
                  {mergedCatalog.map((item) => (
                    <option key={`cat-${item.id}`} value={item.id}>
                      {item.note ? `${item.label} — ${item.note}` : item.label}
                    </option>
                  ))}
                </optgroup>
              )}
              <option value={CUSTOM_MODEL_VALUE}>직접 입력…</option>
            </select>
          </label>
          <label className="field">
            <span>모델 ID 직접 입력</span>
            <input
              type="text"
              value={agent.model}
              placeholder="예: gemini-4-neon, gpt-6.2-sol, claude-sonnet-5-6"
              onChange={(event) => patchAgent({ model: event.target.value })}
            />
          </label>
        </div>
      </div>

      {agent.provider === 'vertex' && (
        <div className="agent-vertex-box">
          <div className="segmented full" role="group" aria-label="Vertex AI 인증 방식">
            {(
              [
                ['service-account', '서비스 계정 JSON (권장)'],
                ['api-key', 'Vertex Express API 키'],
              ] as Array<[VertexAuthMode, string]>
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                className={agent.vertexAuthMode === mode ? 'active' : ''}
                aria-pressed={agent.vertexAuthMode === mode}
                onClick={() => patchAgent({ vertexAuthMode: mode })}
              >
                {label}
              </button>
            ))}
          </div>

          {isVertexServiceAccount && (
            <>
              <div className="two-column-fields">
                <label className="field">
                  <span>Google Cloud 프로젝트 ID</span>
                  <input
                    type="text"
                    value={agent.vertexProject}
                    placeholder="JSON을 불러오면 자동으로 채워집니다"
                    onChange={(event) => patchAgent({ vertexProject: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>리전 (Location)</span>
                  <select
                    value={selectedLocationOption}
                    onChange={(event) => {
                      if (event.target.value !== CUSTOM_LOCATION_VALUE) {
                        patchAgent({ vertexLocation: event.target.value });
                      }
                    }}
                  >
                    {VERTEX_LOCATIONS.map((loc) => (
                      <option key={loc.value} value={loc.value}>
                        {loc.label}
                      </option>
                    ))}
                    <option value={CUSTOM_LOCATION_VALUE}>직접 입력…</option>
                  </select>
                </label>
              </div>
              {selectedLocationOption === CUSTOM_LOCATION_VALUE && (
                <label className="field">
                  <span>리전 직접 입력</span>
                  <input
                    type="text"
                    value={agent.vertexLocation}
                    placeholder="예: global, us-central1, asia-northeast3"
                    onChange={(event) => patchAgent({ vertexLocation: event.target.value })}
                  />
                </label>
              )}

              <div className="agent-key-box">
                <div className="agent-key-head">
                  <span>서비스 계정 JSON 키</span>
                  {keyStatus.vertexAccount ? (
                    <code>
                      {keyStatus.vertexAccount.clientEmail} ({keyStatus.vertexAccount.projectId})
                    </code>
                  ) : (
                    keyStored && <code>저장됨 ({keyPreview})</code>
                  )}
                </div>
                <input
                  ref={vertexFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) {
                      void file.text().then(handleVertexJsonText);
                    }
                    event.target.value = '';
                  }}
                />
                <div className="agent-vertex-actions">
                  <button
                    type="button"
                    className="accent with-icon"
                    onClick={() => vertexFileInputRef.current?.click()}
                  >
                    <Icon name="folder" size={13} /> 서비스 계정 JSON 파일 불러오기
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setShowJsonPaste((v) => !v)}
                  >
                    {showJsonPaste ? '붙여넣기 닫기' : 'JSON 직접 붙여넣기'}
                  </button>
                  {keyStored && (
                    <button
                      type="button"
                      className="danger-quiet"
                      onClick={() => void clearAgentKey('vertex')}
                    >
                      삭제
                    </button>
                  )}
                </div>
                {showJsonPaste && (
                  <div className="agent-json-paste">
                    <textarea
                      rows={5}
                      value={jsonPasteInput}
                      placeholder='{"type": "service_account", "project_id": "...", "private_key": "...", "client_email": "..."}'
                      onChange={(event) => setJsonPasteInput(event.target.value)}
                    />
                    <div>
                      <button
                        type="button"
                        className="accent"
                        disabled={!jsonPasteInput.trim()}
                        onClick={() => handleVertexJsonText(jsonPasteInput)}
                      >
                        JSON 검증 후 암호화 저장
                      </button>
                    </div>
                  </div>
                )}
                <p className="hint">
                  Google Cloud 콘솔에서 발급한 서비스 계정 JSON을 불러오면 개인 키는 OS 보안
                  저장소로 암호화 저장되고, 토큰 발급은 Google 공식 OAuth2(
                  <code>googleapis.com</code>)로만 수행됩니다.
                </p>
              </div>
            </>
          )}
        </div>
      )}

      {!endpoint.ok ? (
        <p className="field-error">{endpoint.error}</p>
      ) : (
        <div className={`agent-privacy-banner trust-${endpoint.trust}`}>
          <b>
            {endpoint.trust === 'local'
              ? '로컬 실행 (학습 위험 없음)'
              : endpoint.trust === 'cloud-paid'
                ? '유료 상용 · 기업용 API 안내'
                : '데이터 학습 · 정책 주의'}
          </b>
          <p>{endpoint.notice}</p>
        </div>
      )}

      {!isVertexServiceAccount && (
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
      )}

      {testResult && (
        <p className={`hint ${testResult.ok ? 'agent-test-ok' : 'field-error'}`}>
          {testResult.message}
        </p>
      )}
    </Card>
  );

  const permissionsCard = (
    <Card
      title="내장 에이전트 권한 (외부 MCP와 별도 제어)"
      subtitle="외부 MCP 서버 권한과 독립적으로 작동합니다. 쓰기·생성·내보내기 도구는 채팅창에서 매번 승인 후 실행됩니다."
      actions={
        layout === 'wide' ? (
          <button
            type="button"
            className="accent with-icon"
            onClick={() => setAgentDrawerOpen(true)}
          >
            <Icon name="agent" size={13} /> 채팅 패널 열기
          </button>
        ) : undefined
      }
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
  );

  const guardrailsCard = (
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
  );

  const isCustomPrompt =
    Boolean(agent.systemPrompt.trim()) &&
    agent.systemPrompt.trim() !== DEFAULT_AGENT_SYSTEM_PROMPT.trim();
  const displayedPrompt = agent.systemPrompt || DEFAULT_AGENT_SYSTEM_PROMPT;
  const charStyle = promptStyleOption(agent.characterPromptStyle);
  const sceneStyle = promptStyleOption(agent.scenePromptStyle);

  const promptCard = (
    <Card
      title="에이전트 기본 지침 · 자연어 제어"
      subtitle="NAI RICE 작업 규칙과 캐릭터·씬 프롬프트의 자연어 사용 강도를 제어합니다."
      actions={
        <div className="agent-card-actions">
          <span className={`pill ${isCustomPrompt ? 'warn' : 'safe'}`}>
            {isCustomPrompt ? '사용자 수정됨' : '기본값 사용 중'}
          </span>
          <button
            type="button"
            className="link-button with-icon"
            disabled={!isCustomPrompt}
            onClick={() => patchAgent({ systemPrompt: '' })}
          >
            <Icon name="undo" size={12} /> 기본값으로 초기화
          </button>
        </div>
      }
    >
      <div className="two-column-fields">
        <div>
          <SelectField<AgentPromptStyle>
            label="캐릭터 프롬프트 자연어 제어"
            value={agent.characterPromptStyle}
            options={AGENT_PROMPT_STYLE_OPTIONS.map((item) => ({
              value: item.value,
              label: item.label,
            }))}
            onChange={(characterPromptStyle) => patchAgent({ characterPromptStyle })}
          />
          <p className="hint">{charStyle.summary}</p>
        </div>
        <div>
          <SelectField<AgentPromptStyle>
            label="씬 프롬프트 자연어 제어"
            value={agent.scenePromptStyle}
            options={AGENT_PROMPT_STYLE_OPTIONS.map((item) => ({
              value: item.value,
              label: item.label,
            }))}
            onChange={(scenePromptStyle) => patchAgent({ scenePromptStyle })}
          />
          <p className="hint">{sceneStyle.summary}</p>
        </div>
      </div>

      <label className="field agent-prompt-field">
        <div className="agent-prompt-head">
          <span>에이전트 기본 시스템 프롬프트</span>
          <small>{displayedPrompt.length.toLocaleString()}자</small>
        </div>
        <textarea
          className="agent-prompt-textarea"
          rows={layout === 'wide' ? 12 : 9}
          value={displayedPrompt}
          onChange={(event) => {
            const next = event.target.value;
            patchAgent({
              systemPrompt: next.trim() === DEFAULT_AGENT_SYSTEM_PROMPT.trim() ? '' : next,
            });
          }}
        />
      </label>
      <p className="hint">
        프롬프트 인젝션 방어와 비용 안전장치 규칙은 보안상 별도로 고정 결합되므로, 위 지침을
        수정해도 안전 규칙은 유지됩니다.
      </p>
    </Card>
  );

  if (layout === 'wide') {
    return (
      <div className="mcp-connect-grid">
        <div className="mcp-connect-col">
          {connectionCard}
          {promptCard}
        </div>
        <div className="mcp-connect-col">
          {permissionsCard}
          {guardrailsCard}
        </div>
      </div>
    );
  }

  return (
    <>
      {connectionCard}
      {promptCard}
      {permissionsCard}
      {guardrailsCard}
    </>
  );
}

export function AiAgentTab() {
  return <AiAgentSettingsPanel layout="compact" />;
}
