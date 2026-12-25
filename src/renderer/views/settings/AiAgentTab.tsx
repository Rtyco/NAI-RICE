import { useEffect, useRef, useState } from 'react';
import { formatCompactTokens, formatUsd, resolveModelSpec } from '../../../core/ai/agentMetrics';
import {
  AGENT_PROMPT_STYLE_OPTIONS,
  DEFAULT_AGENT_SYSTEM_PROMPT,
} from '../../../core/ai/agentPrompt';
import {
  catalogModelsFor,
  requiresApiKey,
  validateAgentEndpointUrl,
} from '../../../core/ai/agentSecurity';
import {
  AGENT_ENDPOINT_PRESETS,
  VERTEX_LOCATIONS,
  type AgentCustomPricing,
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
  const [showPricingEditor, setShowPricingEditor] = useState(false);
  const [showBasePrompt, setShowBasePrompt] = useState(false);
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
      title="API · 로컬 AI 연결"
      actions={
        layout === 'compact' ? (
          <div className="agent-card-actions">
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setSettingsOpen(false);
                void openMcpAgentSettings();
              }}
            >
              큰 화면에서 열기
            </button>
            <button
              type="button"
              className="with-icon"
              disabled={testing || !endpoint.ok}
              onClick={() => void testAgentConnection()}
            >
              <Icon name="refresh" size={13} /> {testing ? '확인 중…' : '연결 테스트'}
            </button>
          </div>
        ) : undefined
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
          { value: 'openai-compat', label: 'OpenAI 호환' },
          { value: 'gemini', label: 'Google Gemini API' },
          { value: 'vertex', label: 'Google Vertex AI' },
          { value: 'anthropic', label: 'Anthropic (Claude)' },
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
          <span>Base URL</span>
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
          <span>모델</span>
          {agent.provider !== 'vertex' && (
            <button
              type="button"
              className="link-button with-icon"
              disabled={fetchingModels || !endpoint.ok}
              onClick={() => void fetchAgentModels(modelCacheKey)}
            >
              <Icon name="refresh" size={12} />
              {fetchingModels ? '불러오는 중…' : '목록 불러오기'}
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
                <optgroup label={`서버 모델 (${liveModels.length})`}>
                  {liveModels.map((item) => (
                    <option key={`live-${item.id}`} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </optgroup>
              )}
              {mergedCatalog.length > 0 && (
                <optgroup label="주요 모델">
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
            <span>모델 ID</span>
            <input
              type="text"
              value={agent.model}
              placeholder="gemini-4-neon"
              onChange={(event) => patchAgent({ model: event.target.value })}
            />
          </label>
        </div>
      </div>

      {agent.provider === 'vertex' && (
        <div className="agent-vertex-box">
          <div className="segmented full" role="group" aria-label="Vertex AI 인증">
            {(
              [
                ['service-account', '서비스 계정 JSON'],
                ['api-key', 'Express API 키'],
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
                  <span>프로젝트 ID</span>
                  <input
                    type="text"
                    value={agent.vertexProject}
                    placeholder="my-gcp-project"
                    onChange={(event) => patchAgent({ vertexProject: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>리전</span>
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
                    placeholder="global"
                    onChange={(event) => patchAgent({ vertexLocation: event.target.value })}
                  />
                </label>
              )}

              <div className="agent-key-box">
                <div className="agent-key-head">
                  <span>서비스 계정 JSON</span>
                  {keyStatus.vertexAccount ? (
                    <code>
                      {keyStatus.vertexAccount.clientEmail} ({keyStatus.vertexAccount.projectId})
                    </code>
                  ) : (
                    keyStored && <code>{keyPreview}</code>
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
                    <Icon name="folder" size={13} /> JSON 불러오기
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setShowJsonPaste((v) => !v)}
                  >
                    {showJsonPaste ? '닫기' : '직접 붙여넣기'}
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
                        저장
                      </button>
                    </div>
                  </div>
                )}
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
              ? '로컬 실행 (학습 없음)'
              : endpoint.trust === 'cloud-paid'
                ? '유료 · 기업용 API'
                : '데이터 학습 · 정책 주의'}
          </b>
          <p>{endpoint.notice}</p>
        </div>
      )}

      {!isVertexServiceAccount && (
        <div className="agent-key-box">
          <div className="agent-key-head">
            <span>API 키{needsKey ? '' : ' (선택)'}</span>
            {keyStored && <code>{keyPreview}</code>}
          </div>
          <div className="agent-key-row">
            <input
              type="password"
              value={keyInput}
              autoComplete="off"
              placeholder={keyStored ? '새 API 키 입력' : 'sk-...'}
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
    <Card title="에이전트 권한">
      <Toggle
        label="읽기 자동 승인 (Risu 카드 제외)"
        checked={agent.autoApproveRead}
        onChange={(autoApproveRead) => patchAgent({ autoApproveRead })}
      />
      <div className="agent-perm-pair">
        <Toggle
          label="라이브러리 쓰기 허용"
          checked={agent.allowWrite}
          onChange={(allowWrite) => patchAgent({ allowWrite })}
        />
        <Toggle
          label="쓰기 자동 승인"
          checked={agent.autoApproveWrite}
          disabled={!agent.allowWrite}
          onChange={(autoApproveWrite) => patchAgent({ autoApproveWrite })}
        />
      </div>
      <div className="agent-perm-pair">
        <Toggle
          label="생성 큐 등록 허용"
          checked={agent.allowGenerate}
          onChange={(allowGenerate) => patchAgent({ allowGenerate })}
        />
        <Toggle
          label="생성 큐 자동 승인"
          checked={agent.autoApproveGenerate}
          disabled={!agent.allowGenerate}
          onChange={(autoApproveGenerate) => patchAgent({ autoApproveGenerate })}
        />
      </div>
      <div className="agent-perm-pair">
        <Toggle
          label="내보내기 허용"
          checked={agent.allowExport}
          onChange={(allowExport) => patchAgent({ allowExport })}
        />
        <Toggle
          label="내보내기 자동 승인"
          checked={agent.autoApproveExport}
          disabled={!agent.allowExport}
          onChange={(autoApproveExport) => patchAgent({ autoApproveExport })}
        />
      </div>
      <Toggle
        label="이미지 외부 전송 허용"
        checked={agent.allowImageTransfer}
        onChange={(allowImageTransfer) => patchAgent({ allowImageTransfer })}
      />
      <Toggle
        label="현재 화면 참고"
        checked={agent.includeContext}
        onChange={(includeContext) => patchAgent({ includeContext })}
      />
      <div className="two-column-fields">
        <NumberField
          label="최대 실행 단계"
          value={agent.maxSteps}
          min={1}
          max={25}
          integer
          suffix="단계"
          onChange={(maxSteps) => patchAgent({ maxSteps })}
        />
      </div>
    </Card>
  );

  const guardrailsCard = (
    <Card title="비용 제한 (MCP 공통)">
      <Toggle
        label="Opus 무료 범위만 허용"
        checked={mcp.freeOnly}
        onChange={(freeOnly) => patchMcp({ freeOnly })}
      />
      <Toggle
        label="큐 등록 시 일시 중지"
        checked={mcp.pauseOnEnqueue}
        onChange={(pauseOnEnqueue) => patchMcp({ pauseOnEnqueue })}
      />
      <div className="two-column-fields">
        <NumberField
          label="1회 최대 생성 수"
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
  const hasCustomInstructions = Boolean(agent.customInstructions.trim());

  const promptCard = (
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
          onChange={(characterPromptStyle) => patchAgent({ characterPromptStyle })}
        />
        <SelectField<AgentPromptStyle>
          label="씬 자연어"
          value={agent.scenePromptStyle}
          options={AGENT_PROMPT_STYLE_OPTIONS.map((item) => ({
            value: item.value,
            label: item.label,
          }))}
          onChange={(scenePromptStyle) => patchAgent({ scenePromptStyle })}
        />
      </div>

      <label className="field agent-prompt-field">
        <div className="agent-prompt-head">
          <span>커스텀 지침 (기본 지침 뒤에 추가)</span>
          <div className="agent-card-actions">
            <small>{agent.customInstructions.length.toLocaleString()}자</small>
            {hasCustomInstructions && (
              <button
                type="button"
                className="link-button"
                onClick={() => patchAgent({ customInstructions: '' })}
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
          onChange={(event) => patchAgent({ customInstructions: event.target.value })}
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
            onClick={() => patchAgent({ systemPrompt: '' })}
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
              patchAgent({
                systemPrompt: next.trim() === DEFAULT_AGENT_SYSTEM_PROMPT.trim() ? '' : next,
              });
            }}
          />
        </label>
      )}
    </Card>
  );

  const currentModelId = agent.model.trim();
  const liveSelectedModel = liveModels.find((item) => item.id === currentModelId);
  const resolvedSpec = resolveModelSpec({
    provider: agent.provider,
    baseUrl: agent.baseUrl,
    model: currentModelId,
    customPricing: agent.customPricing,
    liveMetadata: liveSelectedModel
      ? { contextWindow: liveSelectedModel.contextWindow, pricing: liveSelectedModel.pricing }
      : undefined,
  });
  const currentCustomPricing = currentModelId ? agent.customPricing?.[currentModelId] : undefined;

  const updateCurrentPricing = (patch: Partial<AgentCustomPricing>) => {
    if (!currentModelId) return;
    const base: AgentCustomPricing = currentCustomPricing ??
      resolvedSpec.pricing ?? {
        inputPerMillion: 0,
        outputPerMillion: 0,
      };
    patchAgent({
      customPricing: {
        ...(agent.customPricing ?? {}),
        [currentModelId]: { ...base, ...patch },
      },
    });
  };

  const clearCurrentPricing = () => {
    if (!currentModelId || !agent.customPricing?.[currentModelId]) return;
    const next = { ...agent.customPricing };
    delete next[currentModelId];
    patchAgent({ customPricing: Object.keys(next).length ? next : undefined });
  };

  const contextCostCard = (
    <Card
      title="컨텍스트 · 캐시 · 비용"
      actions={<span className="pill">기본 {formatCompactTokens(resolvedSpec.contextWindow)}</span>}
    >
      <div className="two-column-fields">
        <NumberField
          label="최대 컨텍스트 제한 (0=자동)"
          value={agent.maxContextTokens}
          min={0}
          max={10_000_000}
          step={8000}
          integer
          suffix="tok"
          onChange={(maxContextTokens) => patchAgent({ maxContextTokens })}
        />
        <NumberField
          label="세션 비용 경고 한도 (0=꺼짐)"
          value={agent.costAlertUsd}
          min={0}
          max={10_000}
          step={0.1}
          suffix="USD"
          onChange={(costAlertUsd) => patchAgent({ costAlertUsd })}
        />
      </div>

      <div className="agent-preset-row agent-ctx-presets">
        {[
          { label: '자동', value: 0 },
          { label: '32K', value: 32_000 },
          { label: '64K', value: 64_000 },
          { label: '128K', value: 128_000 },
          { label: '200K', value: 200_000 },
        ].map((opt) => (
          <button
            key={opt.value}
            type="button"
            className={agent.maxContextTokens === opt.value ? 'active' : ''}
            onClick={() => patchAgent({ maxContextTokens: opt.value })}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <Toggle
        label="프롬프트 캐싱 사용"
        checked={agent.enablePromptCaching}
        onChange={(enablePromptCaching) => patchAgent({ enablePromptCaching })}
      />
      <Toggle
        label="임계치 도달 시 자동 압축"
        checked={agent.autoCompact}
        onChange={(autoCompact) => patchAgent({ autoCompact })}
      />
      <div className="two-column-fields">
        <NumberField
          label="압축 권장 · 자동 임계치"
          value={agent.autoCompactPercent}
          min={50}
          max={95}
          integer
          suffix="%"
          onChange={(autoCompactPercent) => patchAgent({ autoCompactPercent })}
        />
      </div>

      <div className="agent-pricing-box">
        <div className="agent-pricing-head">
          <span>
            모델 단가 (USD / 1M tok)
            {resolvedSpec.isLocal
              ? ' · 로컬 무료'
              : resolvedSpec.pricing
                ? ` · 입력 ${formatUsd(resolvedSpec.pricing.inputPerMillion)} / 출력 ${formatUsd(resolvedSpec.pricing.outputPerMillion)}`
                : ' · 미등록'}
          </span>
          <div className="agent-card-actions">
            {currentCustomPricing && (
              <button type="button" className="link-button" onClick={clearCurrentPricing}>
                기본값
              </button>
            )}
            <button
              type="button"
              className="link-button"
              disabled={!currentModelId}
              onClick={() => setShowPricingEditor((v) => !v)}
            >
              {showPricingEditor ? '닫기' : '직접 지정'}
            </button>
          </div>
        </div>
        {showPricingEditor && currentModelId && (
          <div className="two-column-fields">
            <NumberField
              label="입력 (USD/1M)"
              value={
                currentCustomPricing?.inputPerMillion ?? resolvedSpec.pricing?.inputPerMillion ?? 0
              }
              min={0}
              max={10_000}
              step={0.05}
              onChange={(inputPerMillion) => updateCurrentPricing({ inputPerMillion })}
            />
            <NumberField
              label="출력 (USD/1M)"
              value={
                currentCustomPricing?.outputPerMillion ??
                resolvedSpec.pricing?.outputPerMillion ??
                0
              }
              min={0}
              max={10_000}
              step={0.1}
              onChange={(outputPerMillion) => updateCurrentPricing({ outputPerMillion })}
            />
            <NumberField
              label="캐시 읽기 (USD/1M)"
              value={
                currentCustomPricing?.cacheReadPerMillion ??
                resolvedSpec.pricing?.cacheReadPerMillion ??
                0
              }
              min={0}
              max={10_000}
              step={0.01}
              onChange={(cacheReadPerMillion) => updateCurrentPricing({ cacheReadPerMillion })}
            />
            <NumberField
              label="캐시 쓰기 (USD/1M)"
              value={
                currentCustomPricing?.cacheWritePerMillion ??
                resolvedSpec.pricing?.cacheWritePerMillion ??
                0
              }
              min={0}
              max={10_000}
              step={0.05}
              onChange={(cacheWritePerMillion) => updateCurrentPricing({ cacheWritePerMillion })}
            />
          </div>
        )}
      </div>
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
          {contextCostCard}
          {permissionsCard}
          {guardrailsCard}
        </div>
      </div>
    );
  }

  return (
    <>
      {connectionCard}
      {contextCostCard}
      {promptCard}
      {permissionsCard}
      {guardrailsCard}
    </>
  );
}

export function AiAgentTab() {
  return <AiAgentSettingsPanel layout="compact" />;
}
