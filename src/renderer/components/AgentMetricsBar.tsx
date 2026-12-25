import { useEffect, useState } from 'react';
import { cacheStatusLabel, formatCompactTokens, formatUsd } from '../../core/ai/agentMetrics';
import type { AgentSessionMetrics } from '../../core/ai/types';
import { compactAgent } from '../agentStore';
import { openMcpAgentSettings } from '../mcpStore';
import { Icon } from './Icon';

const BREAKDOWN_ROWS: Array<{
  key: 'system' | 'tools' | 'user' | 'attachments' | 'assistant' | 'toolResults' | 'images';
  label: string;
  colorClass: string;
}> = [
  { key: 'system', label: '기본 지침', colorClass: 'seg-system' },
  { key: 'tools', label: '도구 정의', colorClass: 'seg-tools' },
  { key: 'user', label: '사용자 대화', colorClass: 'seg-user' },
  { key: 'attachments', label: '카드 · 참고', colorClass: 'seg-attachments' },
  { key: 'assistant', label: 'AI 응답', colorClass: 'seg-assistant' },
  { key: 'toolResults', label: '도구 결과', colorClass: 'seg-tool-results' },
  { key: 'images', label: '이미지', colorClass: 'seg-images' },
];

const LIMIT_SOURCE_LABEL: Record<AgentSessionMetrics['contextLimitSource'], string> = {
  user: '사용자 상한',
  api: 'API 정보',
  catalog: '모델 기본',
  default: '기본값',
};

const COST_SOURCE_LABEL: Record<AgentSessionMetrics['cost']['source'], string> = {
  exact: '실측',
  catalog: '추정',
  custom: '사용자 단가',
  local: '로컬',
  unknown: '단가 미지정',
};

function formatTtl(seconds: number): string {
  if (seconds <= 0) return '만료';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}분 ${s}초` : `${s}초`;
}

export function AgentMetricsBar({
  metrics,
  running,
  hasConversation,
  open,
  onToggle,
}: {
  metrics?: AgentSessionMetrics;
  running: boolean;
  hasConversation: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Anthropic 5분 TTL 카운트다운은 팝오버가 열려 있을 때만 갱신한다.
  useEffect(() => {
    if (!open || !metrics?.cache.lastCacheEventAt || metrics.cache.ttlSeconds === undefined) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, [open, metrics?.cache.lastCacheEventAt, metrics?.cache.ttlSeconds]);

  if (!metrics) return null;

  const pct = Math.min(100, Math.round(metrics.usageRatio * 100));
  const barState =
    metrics.usageRatio >= 0.9 ? 'danger' : metrics.autoCompactSuggested ? 'warn' : 'ok';

  const liveTtl =
    metrics.cache.ttlSeconds !== undefined && metrics.cache.lastCacheEventAt
      ? Math.max(0, 300 - Math.floor((nowMs - Date.parse(metrics.cache.lastCacheEventAt)) / 1000))
      : undefined;
  const effectiveCacheStatus =
    liveTtl === 0 && (metrics.cache.status === 'hit' || metrics.cache.status === 'write')
      ? 'expired'
      : metrics.cache.status;
  const cacheText = cacheStatusLabel(effectiveCacheStatus, metrics.cache.lastHitRate);
  const cacheCls =
    effectiveCacheStatus === 'hit'
      ? 'hit'
      : effectiveCacheStatus === 'write'
        ? 'write'
        : effectiveCacheStatus === 'expired' || effectiveCacheStatus === 'disabled'
          ? 'muted'
          : 'idle';

  const showUsd = metrics.cost.source !== 'local' && metrics.cost.source !== 'unknown';
  const costText =
    metrics.cost.source === 'local'
      ? '무료'
      : metrics.cost.source === 'unknown'
        ? '단가 없음'
        : formatUsd(metrics.cost.totalUsd);

  const freeTokens = Math.max(0, metrics.contextWindow - metrics.currentContextTokens);

  return (
    <div className="ai-metrics-wrap">
      <button
        type="button"
        className={`ai-metrics-bar ${open ? 'active' : ''}`}
        aria-expanded={open}
        title="컨텍스트 · 캐시 · 비용 상세"
        onClick={onToggle}
      >
        <span className="ai-ctx-track" aria-hidden="true">
          <span
            className={`ai-ctx-fill state-${barState}`}
            style={{ width: `${Math.max(pct, metrics.currentContextTokens > 0 ? 2 : 0)}%` }}
          />
        </span>
        <span className={`ai-ctx-text state-${barState}`}>
          {formatCompactTokens(metrics.currentContextTokens)} /{' '}
          {formatCompactTokens(metrics.contextWindow)} ({pct}%)
        </span>
        <span className={`ai-cache-chip ${cacheCls}`}>{cacheText}</span>
        <span
          className={`ai-cost-chip ${metrics.cost.alertExceeded ? 'alert' : ''}`}
          title={
            metrics.cost.alertExceeded
              ? `비용 경고 한도(${formatUsd(metrics.cost.alertLimitUsd)}) 초과`
              : COST_SOURCE_LABEL[metrics.cost.source]
          }
        >
          {costText}
        </span>
      </button>

      {open && (
        <div className="ai-metrics-popover" role="region" aria-label="컨텍스트 · 캐시 · 비용 상세">
          <section className="ai-metrics-section">
            <div className="ai-metrics-sec-head">
              <b>컨텍스트 점유율</b>
              <small>
                {LIMIT_SOURCE_LABEL[metrics.contextLimitSource]} ·{' '}
                {metrics.breakdown.calibrated ? '실측 보정' : '추정'}
              </small>
            </div>
            <div className="ai-ctx-stacked" aria-hidden="true">
              {BREAKDOWN_ROWS.map((row) => {
                const value = metrics.breakdown[row.key];
                const widthPct =
                  metrics.contextWindow > 0 ? (value / metrics.contextWindow) * 100 : 0;
                if (widthPct <= 0) return null;
                return (
                  <span
                    key={row.key}
                    className={`ai-ctx-seg ${row.colorClass}`}
                    style={{ width: `${Math.min(100, widthPct)}%` }}
                    title={`${row.label}: ${value.toLocaleString()} tok`}
                  />
                );
              })}
            </div>
            <dl className="ai-breakdown-list">
              {BREAKDOWN_ROWS.map((row) => {
                const value = metrics.breakdown[row.key];
                const share = metrics.contextWindow > 0 ? (value / metrics.contextWindow) * 100 : 0;
                if (value === 0 && row.key !== 'system' && row.key !== 'tools') return null;
                return (
                  <div key={row.key} className="ai-breakdown-row">
                    <dt>
                      <span className={`ai-seg-dot ${row.colorClass}`} />
                      {row.label}
                    </dt>
                    <dd>
                      {value.toLocaleString()} <small>({share.toFixed(1)}%)</small>
                    </dd>
                  </div>
                );
              })}
              <div className="ai-breakdown-row free">
                <dt>
                  <span className="ai-seg-dot seg-free" />
                  여유 공간
                </dt>
                <dd>
                  {freeTokens.toLocaleString()}{' '}
                  <small>
                    (
                    {metrics.contextWindow > 0
                      ? ((freeTokens / metrics.contextWindow) * 100).toFixed(1)
                      : '0.0'}
                    %)
                  </small>
                </dd>
              </div>
            </dl>
          </section>

          <section className="ai-metrics-section">
            <div className="ai-metrics-sec-head">
              <b>프롬프트 캐시</b>
              <small>
                {cacheText}
                {liveTtl !== undefined ? ` · TTL ${formatTtl(liveTtl)}` : ''}
              </small>
            </div>
            <dl className="ai-kv-grid">
              <div>
                <dt>직전 읽기</dt>
                <dd>{metrics.cache.lastReadTokens.toLocaleString()}</dd>
              </div>
              <div>
                <dt>직전 쓰기</dt>
                <dd>{metrics.cache.lastWriteTokens.toLocaleString()}</dd>
              </div>
              <div>
                <dt>누적 읽기</dt>
                <dd>{metrics.cache.totalReadTokens.toLocaleString()}</dd>
              </div>
              <div>
                <dt>캐시 절감</dt>
                <dd>{formatUsd(metrics.cache.totalSavingsUsd)}</dd>
              </div>
            </dl>
          </section>

          <section className="ai-metrics-section">
            <div className="ai-metrics-sec-head">
              <b>종량제 비용 (USD)</b>
              <small>{COST_SOURCE_LABEL[metrics.cost.source]}</small>
            </div>
            {showUsd ? (
              <dl className="ai-kv-grid">
                <div>
                  <dt>세션 누적</dt>
                  <dd className={metrics.cost.alertExceeded ? 'alert' : ''}>
                    {formatUsd(metrics.cost.totalUsd)}
                  </dd>
                </div>
                <div>
                  <dt>직전 턴</dt>
                  <dd>{formatUsd(metrics.cost.lastTurnUsd)}</dd>
                </div>
                {metrics.cost.pricing && (
                  <>
                    <div>
                      <dt>입력 / 1M</dt>
                      <dd>{formatUsd(metrics.cost.pricing.inputPerMillion)}</dd>
                    </div>
                    <div>
                      <dt>출력 / 1M</dt>
                      <dd>{formatUsd(metrics.cost.pricing.outputPerMillion)}</dd>
                    </div>
                  </>
                )}
              </dl>
            ) : (
              <p className="hint ai-metrics-note">
                {metrics.cost.source === 'local'
                  ? '로컬 엔드포인트는 API 요금이 발생하지 않습니다.'
                  : '미등록 모델입니다. 설정에서 1M 토큰당 USD 단가를 직접 지정할 수 있습니다.'}
              </p>
            )}
            {metrics.cost.alertExceeded && (
              <p className="ai-metrics-alert">
                설정한 비용 경고 한도({formatUsd(metrics.cost.alertLimitUsd)})를 넘었습니다.
              </p>
            )}
          </section>

          <div className="ai-metrics-actions">
            <button
              type="button"
              className={`with-icon ${metrics.autoCompactSuggested ? 'accent' : ''}`}
              disabled={running || !hasConversation}
              title="대화 압축 (/compact)"
              onClick={() => {
                onToggle();
                void compactAgent();
              }}
            >
              <Icon name="compact" size={13} /> 대화 압축
            </button>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                onToggle();
                void openMcpAgentSettings();
              }}
            >
              한도 · 단가 설정
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
