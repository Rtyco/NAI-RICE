import { useState } from 'react';
import { formatCompactTokens, formatUsd, resolveModelSpec } from '../../../../core/ai/agentMetrics';
import type { AgentCustomPricing, AgentSettings } from '../../../../core/ai/types';
import { useAgentStore } from '../../../agentStore';
import { Card, NumberField, Toggle } from '../../../components/ui';

export function AgentContextCostCard({
  agent,
  onPatch,
}: {
  agent: AgentSettings;
  onPatch: (patch: Partial<AgentSettings>) => void;
}) {
  const fetchedModels = useAgentStore((state) => state.fetchedModels);
  const fetchedModelsKey = useAgentStore((state) => state.fetchedModelsKey);
  const [showPricingEditor, setShowPricingEditor] = useState(false);

  const modelCacheKey = `${agent.provider}:${agent.baseUrl.replace(/\/+$/, '')}`;
  const liveModels = fetchedModelsKey === modelCacheKey ? fetchedModels : [];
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
    onPatch({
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
    onPatch({ customPricing: Object.keys(next).length ? next : undefined });
  };

  return (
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
          onChange={(maxContextTokens) => onPatch({ maxContextTokens })}
        />
        <NumberField
          label="세션 비용 경고 한도 (0=꺼짐)"
          value={agent.costAlertUsd}
          min={0}
          max={10_000}
          step={0.1}
          suffix="USD"
          onChange={(costAlertUsd) => onPatch({ costAlertUsd })}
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
            onClick={() => onPatch({ maxContextTokens: opt.value })}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div className="two-column-fields">
        <NumberField
          label="요청당 토큰 한도 (0=꺼짐)"
          value={agent.maxRunTokens}
          min={0}
          max={1_000_000_000}
          step={1000}
          integer
          suffix="tok"
          onChange={(maxRunTokens) => onPatch({ maxRunTokens })}
        />
        <NumberField
          label="요청당 비용 한도 (0=꺼짐)"
          value={agent.maxRunCostUsd}
          min={0}
          max={10_000}
          step={0.01}
          suffix="USD"
          onChange={(maxRunCostUsd) => onPatch({ maxRunCostUsd })}
        />
      </div>
      {(agent.maxRunCostUsd > 0 || agent.maxRunTokens > 0) && (
        <p className="hint">
          응답을 받은 뒤 한도를 확인하므로 실제 사용량과 비용이 한도를 넘을 수 있습니다. 계속
          진행하면 한도가 새로 적용됩니다.
        </p>
      )}
      <Toggle
        label="프롬프트 캐싱 사용"
        checked={agent.enablePromptCaching}
        onChange={(enablePromptCaching) => onPatch({ enablePromptCaching })}
      />
      <Toggle
        label="임계치 도달 시 자동 압축"
        checked={agent.autoCompact}
        onChange={(autoCompact) => onPatch({ autoCompact })}
      />
      <div className="two-column-fields">
        <NumberField
          label="압축 권장 · 자동 임계치"
          value={agent.autoCompactPercent}
          min={50}
          max={95}
          integer
          suffix="%"
          onChange={(autoCompactPercent) => onPatch({ autoCompactPercent })}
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
}
