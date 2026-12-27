import { useAgentStore } from '../../../agentStore';
import {
  capabilities,
  profileKey,
  responseOptions,
  updateProfiles,
  type Effort,
  type NumericSetting,
  type ResponseOptions,
} from '../../../../core/ai/responseSettings';
import type { AgentSettings } from '../../../../core/ai/types';
import { Card, Toggle } from '../../../components/ui';
const labels: Record<NumericSetting, string> = {
  temperature: '온도',
  maxOutput: '최대 출력 토큰',
  budget: '추론 토큰 예산',
  topP: 'Top P',
  topK: 'Top K',
  seed: '시드',
  repeatPenalty: '반복 페널티',
  presencePenalty: '등장 페널티',
  frequencyPenalty: '빈도 페널티',
};
const levels: Record<Effort, string> = {
  none: '끄기',
  minimal: '최소',
  low: '낮음',
  medium: '보통',
  high: '높음',
  xhigh: '매우 높음',
  max: '최대',
};

export function AgentResponseCard({
  agent,
  onPatch,
}: {
  agent: AgentSettings;
  onPatch: (patch: Partial<AgentSettings>) => void;
}) {
  const options = responseOptions(agent);
  const model = useAgentStore((s) =>
    s.fetchedModelsKey === agent.provider + ':' + agent.baseUrl.replace(/\/+$/, '')
      ? s.fetchedModels.find((m) => m.id === agent.model)
      : undefined,
  );
  const {
    route,
    fields,
    levels: choices,
  } = capabilities(agent, options, model?.supportedParameters);
  const efforts =
    route === 'copilot'
      ? choices.filter((c) => model?.efforts?.includes(c) || options.effort === c)
      : choices;
  const key = profileKey(agent);
  if (!key) return null;
  const save = (next: ResponseOptions) =>
    onPatch({ responseProfiles: updateProfiles(agent, next) });
  const patch = (change: ResponseOptions) => save({ ...options, ...change });
  const number = (name: NumericSetting) => {
    const range = fields[name];
    if (!range || range.max < range.min) return null;
    const val = options[name];
    return (
      <label key={name} className="field">
        <span>{labels[name]}</span>
        <input
          key={JSON.stringify([key, val])}
          type="number"
          min={range.min}
          max={range.max}
          step={range.integer ? 1 : 'any'}
          defaultValue={val ?? ''}
          placeholder={name === 'maxOutput' && route === 'anthropic' ? '기본 4096' : '모델 기본값'}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const el = e.currentTarget;
            if (!el.validity.valid) {
              el.value = val?.toString() ?? '';
              return;
            }
            const value = el.value === '' ? undefined : el.valueAsNumber;
            if (val === value) return;
            const change: ResponseOptions = { [name]: value };
            if (name === 'budget' && value !== undefined) {
              change.effort = undefined;
              if (route === 'anthropic') {
                change.temperature = undefined;
                change.topK = undefined;
                change.topP = undefined;
              }
            }
            if (
              name === 'maxOutput' &&
              route === 'anthropic' &&
              (options.budget ?? 0) >= (value ?? 4096)
            )
              change.budget = undefined;
            patch(change);
          }}
        />
        {name === 'temperature' && (
          <input
            type="range"
            aria-label="온도 조절"
            min={0}
            max={range.max}
            step={0.05}
            value={val ?? 1}
            onChange={(e) => patch({ temperature: e.currentTarget.valueAsNumber })}
          />
        )}
      </label>
    );
  };
  const extra = (
    ['topP', 'topK', 'frequencyPenalty', 'presencePenalty', 'repeatPenalty', 'seed'] as const
  ).filter((k) => fields[k]);
  return (
    <Card
      title="모델 응답"
      actions={
        <button
          type="button"
          className="btn small"
          disabled={!Object.values(options).some((v) => v !== undefined)}
          onClick={() => save({})}
        >
          응답 설정 초기화
        </button>
      }
    >
      <Toggle
        label="응답 스트리밍"
        checked={!!options.stream}
        onChange={(stream) => patch({ stream })}
      />
      {route === 'custom' && options.stream && (
        <Toggle
          label="스트리밍 사용량 요청"
          checked={!!options.includeUsage}
          onChange={(includeUsage) => patch({ includeUsage })}
        />
      )}
      <div className="two-column-fields">
        {efforts.length > 0 && (
          <label className="field">
            <span>추론 강도</span>
            <select
              value={options.effort ?? ''}
              onChange={(e) =>
                patch({
                  effort: (e.target.value || undefined) as Effort | undefined,
                  budget: undefined,
                })
              }
            >
              <option value="">모델 기본값</option>
              {efforts.map((level) => (
                <option key={level} value={level}>
                  {levels[level]} ({level})
                </option>
              ))}
            </select>
          </label>
        )}
        {number('budget')}
        {number('maxOutput')}
        {route === 'copilot' ? null : fields.temperature ? (
          number('temperature')
        ) : (
          <label className="field">
            <span>온도</span>
            <input disabled placeholder="현재 모델·추론 설정에서 지원하지 않음" />
          </label>
        )}
      </div>
      {extra.length > 0 && (
        <details>
          <summary className="agent-advanced-summary">고급 설정</summary>
          <div className="two-column-fields">
            {extra.map(number)}
            {route === 'custom' && (
              <label className="field">
                <span>출력 제한 형식</span>
                <select
                  value={options.limitKey ?? 'max_tokens'}
                  onChange={(e) =>
                    patch({ limitKey: e.target.value as ResponseOptions['limitKey'] })
                  }
                >
                  <option>max_tokens</option>
                  <option>max_completion_tokens</option>
                </select>
              </label>
            )}
          </div>
        </details>
      )}
    </Card>
  );
}
