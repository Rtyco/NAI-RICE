import { validateAgentEndpointUrl } from './agentSecurity';
import type {
  AgentCacheStatus,
  AgentContextBreakdown,
  AgentCostSource,
  AgentCustomPricing,
  AgentProviderKind,
  AgentSessionState,
  AgentSettings,
  AgentTokenUsage,
} from './types';

export type ModelSpec = {
  contextWindow: number;
  contextSource: 'api' | 'catalog' | 'default';
  pricing?: AgentCustomPricing;
  pricingSource: AgentCostSource;
  isLocal: boolean;
  /** 이 토큰 수를 넘기면 장문 과금 구간 단가를 적용한다. */
  longContextThreshold?: number;
  longContextPricing?: AgentCustomPricing;
};

type CatalogSpecEntry = {
  match: RegExp;
  contextWindow: number;
  pricing?: AgentCustomPricing;
  longContextThreshold?: number;
  longContextPricing?: AgentCustomPricing;
};

// 대표 모델별 컨텍스트 창 및 추정 단가(USD / 1M tok). 사용자가 설정에서 덮어쓸 수 있다.
const MODEL_SPECS: CatalogSpecEntry[] = [
  // Anthropic Claude
  {
    match: /claude[-_.]?(opus|fable)/i,
    contextWindow: 200_000,
    pricing: {
      inputPerMillion: 15,
      outputPerMillion: 75,
      cacheReadPerMillion: 1.5,
      cacheWritePerMillion: 18.75,
    },
  },
  {
    match: /claude[-_.]?sonnet/i,
    contextWindow: 200_000,
    pricing: {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
    },
    longContextThreshold: 200_000,
    longContextPricing: {
      inputPerMillion: 6,
      outputPerMillion: 22.5,
      cacheReadPerMillion: 0.6,
      cacheWritePerMillion: 7.5,
    },
  },
  {
    match: /claude[-_.]?haiku/i,
    contextWindow: 200_000,
    pricing: {
      inputPerMillion: 0.8,
      outputPerMillion: 4,
      cacheReadPerMillion: 0.08,
      cacheWritePerMillion: 1,
    },
  },
  // Google Gemini & Vertex
  {
    match: /gemini[-_.]?(4[-_.]?carbon|3(\.\d+)?[-_.]?pro|2\.5[-_.]?pro)/i,
    contextWindow: 1_048_576,
    pricing: {
      inputPerMillion: 1.25,
      outputPerMillion: 10,
      cacheReadPerMillion: 0.125,
      cacheWritePerMillion: 1.25,
    },
    longContextThreshold: 200_000,
    longContextPricing: {
      inputPerMillion: 2.5,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.25,
      cacheWritePerMillion: 2.5,
    },
  },
  {
    match: /gemini[-_.]?(4[-_.]?neon|helium)/i,
    contextWindow: 1_048_576,
    pricing: {
      inputPerMillion: 0.5,
      outputPerMillion: 3,
      cacheReadPerMillion: 0.05,
      cacheWritePerMillion: 0.5,
    },
  },
  {
    match: /gemini[-_.]?[\d.]+[-_.]?flash[-_.]?lite/i,
    contextWindow: 1_048_576,
    pricing: {
      inputPerMillion: 0.1,
      outputPerMillion: 0.4,
      cacheReadPerMillion: 0.01,
      cacheWritePerMillion: 0.1,
    },
  },
  {
    match: /gemini[-_.]?[\d.]+[-_.]?flash/i,
    contextWindow: 1_048_576,
    pricing: {
      inputPerMillion: 0.3,
      outputPerMillion: 2.5,
      cacheReadPerMillion: 0.03,
      cacheWritePerMillion: 0.3,
    },
  },
  // OpenAI
  {
    match: /gpt[-_.]?(6\.3|6[-_.]?pro|5\.4[-_.]?pro|o[34])/i,
    contextWindow: 400_000,
    pricing: {
      inputPerMillion: 10,
      outputPerMillion: 40,
      cacheReadPerMillion: 1,
      cacheWritePerMillion: 10,
    },
  },
  {
    match: /gpt[-_.]?(6\.2|6\.1|5\.4|5|4\.1|4o)(?!.*(mini|nano|luna))/i,
    contextWindow: 256_000,
    pricing: {
      inputPerMillion: 2.5,
      outputPerMillion: 10,
      cacheReadPerMillion: 0.25,
      cacheWritePerMillion: 2.5,
    },
  },
  {
    match: /gpt[-_.]?.*(mini|nano|luna)/i,
    contextWindow: 256_000,
    pricing: {
      inputPerMillion: 0.4,
      outputPerMillion: 1.6,
      cacheReadPerMillion: 0.04,
      cacheWritePerMillion: 0.4,
    },
  },
  // DeepSeek
  {
    match: /deepseek[-_.]?(v4[-_.]?pro|reasoner|r1)/i,
    contextWindow: 131_072,
    pricing: {
      inputPerMillion: 0.55,
      outputPerMillion: 2.19,
      cacheReadPerMillion: 0.14,
      cacheWritePerMillion: 0.55,
    },
  },
  {
    match: /deepseek/i,
    contextWindow: 131_072,
    pricing: {
      inputPerMillion: 0.27,
      outputPerMillion: 1.1,
      cacheReadPerMillion: 0.07,
      cacheWritePerMillion: 0.27,
    },
  },
  // Local open-weight families
  { match: /llama4.*scout/i, contextWindow: 1_000_000 },
  { match: /(qwen|gemma|llama|mistral|deepseek-r1:)/i, contextWindow: 131_072 },
];

const DEFAULT_CONTEXT_WINDOW = 128_000;

/** 영문·JSON(~4자/tok)과 한글·CJK(~1.6자/tok) 차이를 반영한 가벼운 토큰 추정기. */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0x3130 && code <= 0x318f) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3040 && code <= 0x30ff)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.max(1, Math.ceil(cjk / 1.6 + other / 3.8));
}

export function resolveModelSpec(input: {
  provider: AgentProviderKind;
  baseUrl: string;
  model: string;
  customPricing?: Record<string, AgentCustomPricing>;
  liveMetadata?: { contextWindow?: number; pricing?: AgentCustomPricing };
}): ModelSpec {
  const endpoint = validateAgentEndpointUrl(input.provider, input.baseUrl);
  const isLocal = endpoint.ok ? endpoint.isLocal : false;
  const cleanModel = input.model.trim();
  const normalized = cleanModel.includes('/')
    ? cleanModel.split('/').slice(1).join('/')
    : cleanModel;
  const catalogMatch = MODEL_SPECS.find(
    (entry) => entry.match.test(cleanModel) || entry.match.test(normalized),
  );

  const liveCtx =
    input.liveMetadata?.contextWindow && input.liveMetadata.contextWindow > 0
      ? input.liveMetadata.contextWindow
      : undefined;
  const contextWindow = liveCtx ?? catalogMatch?.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const contextSource: ModelSpec['contextSource'] = liveCtx
    ? 'api'
    : catalogMatch
      ? 'catalog'
      : 'default';

  const userOverride = input.customPricing?.[cleanModel] ?? input.customPricing?.[normalized];
  if (userOverride) {
    return {
      contextWindow,
      contextSource,
      pricing: userOverride,
      pricingSource: 'custom',
      isLocal,
    };
  }
  if (isLocal || cleanModel.endsWith(':free')) {
    return {
      contextWindow,
      contextSource,
      pricing: {
        inputPerMillion: 0,
        outputPerMillion: 0,
        cacheReadPerMillion: 0,
        cacheWritePerMillion: 0,
      },
      pricingSource: 'local',
      isLocal: true,
    };
  }
  if (input.liveMetadata?.pricing) {
    return {
      contextWindow,
      contextSource,
      pricing: input.liveMetadata.pricing,
      pricingSource: 'catalog',
      isLocal: false,
    };
  }
  if (input.provider !== 'copilot' && catalogMatch?.pricing) {
    return {
      contextWindow,
      contextSource,
      pricing: catalogMatch.pricing,
      pricingSource: 'catalog',
      isLocal: false,
      longContextThreshold: catalogMatch.longContextThreshold,
      longContextPricing: catalogMatch.longContextPricing,
    };
  }
  return {
    contextWindow,
    contextSource,
    pricingSource: 'unknown',
    isLocal: false,
  };
}

export function effectiveContextLimit(
  agent: Pick<AgentSettings, 'maxContextTokens'>,
  spec: ModelSpec,
): { limit: number; source: 'user' | 'api' | 'catalog' | 'default' } {
  if (agent.maxContextTokens > 0) {
    return { limit: agent.maxContextTokens, source: 'user' };
  }
  return { limit: spec.contextWindow, source: spec.contextSource };
}

export function calculateTurnCost(
  usage: AgentTokenUsage,
  spec: ModelSpec,
  exactCostUsd?: number,
): { costUsd: number; cacheSavingsUsd: number; source: AgentCostSource } {
  const pricing =
    spec.longContextThreshold &&
    spec.longContextPricing &&
    usage.inputTokens > spec.longContextThreshold
      ? spec.longContextPricing
      : spec.pricing;

  const cacheRead = Math.max(0, usage.cacheReadTokens ?? 0);
  const cacheWrite = Math.max(0, usage.cacheWriteTokens ?? 0);
  const uncachedInput =
    usage.uncachedInputTokens !== undefined
      ? Math.max(0, usage.uncachedInputTokens)
      : Math.max(0, usage.inputTokens - cacheRead - cacheWrite);

  if (typeof exactCostUsd === 'number' && Number.isFinite(exactCostUsd) && exactCostUsd >= 0) {
    const readRate = pricing?.cacheReadPerMillion ?? (pricing ? pricing.inputPerMillion * 0.1 : 0);
    const inputRate = pricing?.inputPerMillion ?? 0;
    const savings =
      cacheRead > 0 && inputRate > readRate ? (cacheRead * (inputRate - readRate)) / 1_000_000 : 0;
    return { costUsd: exactCostUsd, cacheSavingsUsd: savings, source: 'exact' };
  }

  if (spec.isLocal) {
    return { costUsd: 0, cacheSavingsUsd: 0, source: 'local' };
  }
  if (!pricing) {
    return { costUsd: 0, cacheSavingsUsd: 0, source: 'unknown' };
  }

  const inputRate = pricing.inputPerMillion;
  const outputRate = pricing.outputPerMillion;
  const cacheReadRate = pricing.cacheReadPerMillion ?? inputRate * 0.1;
  const cacheWriteRate = pricing.cacheWritePerMillion ?? inputRate * 1.25;

  const costUsd =
    (uncachedInput * inputRate +
      cacheRead * cacheReadRate +
      cacheWrite * cacheWriteRate +
      usage.outputTokens * outputRate) /
    1_000_000;
  const cacheSavingsUsd =
    cacheRead > 0 && inputRate > cacheReadRate
      ? (cacheRead * (inputRate - cacheReadRate)) / 1_000_000
      : 0;

  return {
    costUsd: Math.max(0, costUsd),
    cacheSavingsUsd: Math.max(0, cacheSavingsUsd),
    source: spec.pricingSource,
  };
}

/** 각 항목의 추정 토큰을 직전 API 실측 총입력에 맞춰 비례 보정한다. */
export function calibrateBreakdown(
  raw: Omit<AgentContextBreakdown, 'calibrated'>,
  actualPromptTokens?: number,
): AgentContextBreakdown {
  const keys = [
    'system',
    'tools',
    'user',
    'attachments',
    'assistant',
    'toolResults',
    'images',
  ] as const;
  const rawTotal = keys.reduce((sum, key) => sum + Math.max(0, raw[key]), 0);
  if (!actualPromptTokens || actualPromptTokens <= 0 || rawTotal <= 0) {
    return { ...raw, calibrated: false };
  }
  const scale = actualPromptTokens / rawTotal;
  const scaled: AgentContextBreakdown = {
    system: Math.round(raw.system * scale),
    tools: Math.round(raw.tools * scale),
    user: Math.round(raw.user * scale),
    attachments: Math.round(raw.attachments * scale),
    assistant: Math.round(raw.assistant * scale),
    toolResults: Math.round(raw.toolResults * scale),
    images: Math.round(raw.images * scale),
    calibrated: true,
  };
  const scaledTotal = keys.reduce((sum, key) => sum + scaled[key], 0);
  const diff = actualPromptTokens - scaledTotal;
  if (diff !== 0) {
    let largestKey: (typeof keys)[number] = 'system';
    for (const key of keys) {
      if (scaled[key] > scaled[largestKey]) largestKey = key;
    }
    scaled[largestKey] = Math.max(0, scaled[largestKey] + diff);
  }
  return scaled;
}

export function sumBreakdown(breakdown: AgentContextBreakdown): number {
  return (
    breakdown.system +
    breakdown.tools +
    breakdown.user +
    breakdown.attachments +
    breakdown.assistant +
    breakdown.toolResults +
    breakdown.images
  );
}

export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  if (usd < 0.0001) return '<$0.0001';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatCompactTokens(tokens: number): string {
  const value = Math.max(0, Math.round(tokens));
  if (value < 1_000) return `${value}`;
  if (value < 100_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  if (value < 1_000_000) return `${Math.round(value / 1_000)}K`;
  return `${(value / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
}

export function cacheStatusLabel(status: AgentCacheStatus, hitRate: number): string {
  if (status === 'local') return '로컬';
  if (status === 'disabled') return '캐시 꺼짐';
  if (status === 'hit') return `캐시 ${Math.round(hitRate * 100)}%`;
  if (status === 'write') return '캐시 생성';
  if (status === 'expired') return '캐시 만료';
  return '캐시 대기';
}

export function formatSessionMarkdown(input: {
  title: string;
  model: string;
  state: AgentSessionState;
}): string {
  const { title, model, state } = input;
  const totalTok = state.totalUsage.inputTokens + state.totalUsage.outputTokens;
  const cost = state.metrics?.cost;
  const headerLines = [
    `# ${title || 'AI 에이전트 대화'}`,
    '',
    `- 내보낸 시각: ${new Date().toISOString()}`,
    `- 모델: \`${model || '(미지정)'}\``,
    `- 누적 토큰: 입력 ${state.totalUsage.inputTokens.toLocaleString()} / 출력 ${state.totalUsage.outputTokens.toLocaleString()} (합계 ${totalTok.toLocaleString()})`,
    ...(cost && cost.source !== 'local' && cost.source !== 'unknown'
      ? [
          `- 누적 비용: ${formatUsd(cost.totalUsd)}${cost.source === 'exact' ? ' (실측)' : ' (추정)'}${cost.savingsUsd > 0 ? ` · 캐시 절감 ${formatUsd(cost.savingsUsd)}` : ''}`,
        ]
      : []),
    '',
    '---',
    '',
  ];

  const bodyLines: string[] = [];
  for (const msg of state.messages) {
    const who = msg.role === 'user' ? '사용자' : msg.role === 'system' ? '시스템' : 'AI 에이전트';
    const flags = [
      msg.cardName ? `카드: ${msg.cardName}` : '',
      msg.mentions?.length ? `멘션: ${msg.mentions.map((m) => `@${m.label}`).join(', ')}` : '',
      msg.edited ? '수정됨' : '',
      msg.usage
        ? `${msg.usage.inputTokens.toLocaleString()} / ${msg.usage.outputTokens.toLocaleString()} tok${msg.usage.costUsd ? ` · ${formatUsd(msg.usage.costUsd)}` : ''}`
        : '',
    ]
      .filter(Boolean)
      .join(' · ');
    bodyLines.push(`## ${who}${flags ? ` (${flags})` : ''}`);
    bodyLines.push('');
    if (msg.text) {
      bodyLines.push(msg.text);
      bodyLines.push('');
    }
    if (msg.error) {
      bodyLines.push(`> 오류: ${msg.error}`);
      bodyLines.push('');
    }
    for (const step of msg.steps ?? []) {
      bodyLines.push(
        `- 도구 \`${step.tool}\` [${step.status}]${step.summary ? ` — ${step.summary}` : ''}`,
      );
    }
    if (msg.steps?.length) bodyLines.push('');
  }

  return [...headerLines, ...bodyLines].join('\n').trimEnd() + '\n';
}
