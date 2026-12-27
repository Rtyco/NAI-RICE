import { profileKey } from '../../../../core/ai/responseSettings';
import { CopilotConnection } from './CopilotConnection';
import { useRef, useState } from 'react';
import {
  agentKeyPreview,
  agentKeyScope,
  catalogModelsFor,
  requiresApiKey,
  validateAgentEndpointUrl,
} from '../../../../core/ai/agentSecurity';
import {
  AGENT_ENDPOINT_PRESETS,
  VERTEX_LOCATIONS,
  type AgentProviderKind,
  type AgentSettings,
  type VertexAuthMode,
} from '../../../../core/ai/types';
import {
  bindCompatibleKey,
  clearAgentKey,
  fetchAgentModels,
  importVertexServiceAccountJson,
  saveAgentKey,
  testAgentConnection,
  useAgentStore,
} from '../../../agentStore';
import { Icon } from '../../../components/Icon';
import { Card, SelectField } from '../../../components/ui';
import { openMcpAgentSettings } from '../../../mcpStore';
import { setSettingsOpen } from '../../../store';

const CUSTOM_MODEL_VALUE = '__custom__';
const CUSTOM_LOCATION_VALUE = '__custom__';

export function AgentConnectionCard({
  agent,
  layout,
  onPatch,
}: {
  agent: AgentSettings;
  layout: 'compact' | 'wide';
  onPatch: (patch: Partial<AgentSettings>) => void;
}) {
  const keyStatus = useAgentStore((state) => state.keyStatus);
  const fetchedModels = useAgentStore((state) => state.fetchedModels);
  const fetchedModelsKey = useAgentStore((state) => state.fetchedModelsKey);
  const fetchingModels = useAgentStore((state) => state.fetchingModels);
  const testing = useAgentStore((state) => state.testing);
  const testResult = useAgentStore((state) => state.testResult);
  const scope = agentKeyScope(agent);
  const [keyDraft, setKeyDraft] = useState<{ scope: string; value: string }>();
  const keyInput = keyDraft?.scope === scope ? keyDraft.value : '';
  const [showJsonPaste, setShowJsonPaste] = useState(false);
  const [jsonPasteInput, setJsonPasteInput] = useState('');
  const vertexFileInputRef = useRef<HTMLInputElement>(null);

  const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
  const needsKey = requiresApiKey(agent.provider, agent.baseUrl);
  const keyPreview = agentKeyPreview(keyStatus, agent);
  const keyStored = Boolean(keyPreview);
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
    onPatch({
      provider: preset.provider,
      baseUrl: preset.baseUrl,
      model: preset.defaultModel,
    });
  };

  const onSaveKey = () => {
    if (!keyInput.trim() || !endpoint.ok || !keyStatus.secureStorageAvailable) return;
    void saveAgentKey(agent.provider, keyInput).then((ok) => {
      if (ok) setKeyDraft((current) => (current === keyDraft ? undefined : current));
    });
  };

  const handleVertexJsonText = (rawText: string) => {
    void importVertexServiceAccountJson(rawText).then((info) => {
      if (!info) return;
      onPatch({
        vertexAuthMode: 'service-account',
        vertexProject: info.projectId,
      });
      setJsonPasteInput('');
      setShowJsonPaste(false);
    });
  };

  return (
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
          { value: 'copilot', label: 'GitHub Copilot' },
          { value: 'anthropic', label: 'Anthropic (Claude)' },
        ]}
        onChange={(provider) => {
          const preset = AGENT_ENDPOINT_PRESETS.find((item) => item.provider === provider);
          onPatch({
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
            onChange={(event) => onPatch({ baseUrl: event.target.value })}
          />
        </label>
      )}

      {keyStatus.unreadable?.includes(agent.provider) && (
        <div className="field-error">
          이 서비스에서 읽을 수 없는 인증 정보가 있습니다. 보안 저장소를 확인하거나 인증 정보를 다시
          등록하십시오.
          {agent.provider === 'copilot' && (
            <button
              type="button"
              className="danger-quiet"
              onClick={() => void clearAgentKey('copilot')}
            >
              읽을 수 없는 연결 정보 삭제
            </button>
          )}
        </div>
      )}
      {agent.provider === 'copilot' && <CopilotConnection modelCacheKey={modelCacheKey} />}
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
                  onPatch({ model: event.target.value });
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
              onChange={(event) => onPatch({ model: event.target.value })}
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
                onClick={() => onPatch({ vertexAuthMode: mode })}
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
                    onChange={(event) => onPatch({ vertexProject: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>리전</span>
                  <select
                    value={selectedLocationOption}
                    onChange={(event) => {
                      if (event.target.value !== CUSTOM_LOCATION_VALUE) {
                        onPatch({ vertexLocation: event.target.value });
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
                    onChange={(event) => onPatch({ vertexLocation: event.target.value })}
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

      {agent.provider !== 'copilot' && !isVertexServiceAccount && (
        <div className="agent-key-box">
          <div className="agent-key-head">
            <span>API 키{needsKey ? '' : ' (선택)'}</span>
            {keyStored && <code>{keyPreview}</code>}
          </div>
          {agent.provider === 'openai-compat' &&
            keyStatus.unboundKeyPreview &&
            !keyStored &&
            endpoint.ok && (
              <div>
                <p className="hint">
                  기존 키({keyStatus.unboundKeyPreview})에 연결된 주소가 없습니다.{' '}
                  <bdi>{endpoint.url}</bdi>에서 사용하는 키인지 확인하십시오.
                </p>
                <button type="button" onClick={() => void bindCompatibleKey(endpoint.url)}>
                  이 주소에 기존 키 연결
                </button>
              </div>
            )}
          <div className="agent-key-row">
            <input
              type="password"
              value={keyInput}
              autoComplete="off"
              placeholder={keyStored ? '새 API 키 입력' : 'sk-...'}
              onChange={(event) => setKeyDraft({ scope, value: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') onSaveKey();
              }}
            />
            <button
              type="button"
              className="accent"
              disabled={!keyInput.trim() || !endpoint.ok || !keyStatus.secureStorageAvailable}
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
        </div>
      )}

      {agent.provider !== 'copilot' && !keyStatus.secureStorageAvailable && (
        <p className="field-error">보안 저장소를 사용할 수 없어 인증 정보를 저장할 수 없습니다.</p>
      )}
      {testResult && testResult.profile === profileKey(agent) && (
        <p className={`hint ${testResult.ok ? 'agent-test-ok' : 'field-error'}`}>
          {testResult.message}
        </p>
      )}
    </Card>
  );
}
