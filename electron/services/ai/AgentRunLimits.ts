import { isDeepStrictEqual } from 'node:util';
import { formatUsd } from '../../../src/core/ai/agentMetrics';
import type { AgentCostSource, AgentSettings } from '../../../src/core/ai/types';
import type { InternalToolCall, RawProviderUsage } from './AiAgentHelpers';

const MAX_CYCLE = 8;

export function stepLimit(agent: AgentSettings) {
  return agent.unlimitedSteps ? 0 : agent.maxSteps;
}

export class AgentRunLimits {
  private readonly recent: Pick<InternalToolCall, 'name' | 'args'>[] = [];
  private tokens = 0;
  private usd = 0;
  private unknownTokens = false;
  private unknownCost = false;

  constructor(private readonly settings: AgentSettings) {}

  record(usage: RawProviderUsage, cost: { source: AgentCostSource; costUsd: number }) {
    const tokens = usage.inputTokens + usage.outputTokens;
    this.tokens += tokens;
    this.usd += cost.costUsd;
    const missingTokens = !(tokens > 0) || !Number.isFinite(tokens);
    if (missingTokens) this.unknownTokens = true;
    if (
      cost.source === 'unknown' ||
      (missingTokens && cost.source !== 'local' && cost.source !== 'exact')
    )
      this.unknownCost = true;
  }

  budgetReason(): string | undefined {
    const { maxRunTokens, maxRunCostUsd } = this.settings;
    if (maxRunTokens > 0) {
      if (this.unknownTokens) return '토큰 사용량을 확인할 수 없어 일시 중지했습니다.';
      if (this.tokens >= maxRunTokens)
        return `요청당 토큰 한도에 도달했습니다. 입력과 출력을 합쳐 ${this.tokens.toLocaleString('ko-KR')}토큰을 사용했습니다.`;
    }
    if (maxRunCostUsd > 0) {
      if (this.unknownCost)
        return 'API 비용을 확인할 수 없어 일시 중지했습니다. 모델 단가와 사용량을 확인하십시오.';
      if (this.usd >= maxRunCostUsd)
        return `요청당 비용 한도에 도달했습니다. 이번 요청의 집계 비용은 ${formatUsd(this.usd)}입니다.`;
    }
    return undefined;
  }

  repeats({ name, args }: InternalToolCall) {
    // Providers assign fresh call IDs and may reorder object keys on each attempt.
    this.recent.push({ name, args });
    if (this.recent.length > MAX_CYCLE * 3) this.recent.shift();
    const end = this.recent.length;
    for (let size = 1; size * 3 <= end; size++) {
      const last = this.recent.slice(end - size);
      if (
        isDeepStrictEqual(last, this.recent.slice(end - 2 * size, end - size)) &&
        isDeepStrictEqual(last, this.recent.slice(end - 3 * size, end - 2 * size))
      )
        return true;
    }
    return false;
  }
}
