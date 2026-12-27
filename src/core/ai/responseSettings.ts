import { z } from 'zod';
import { validateAgentEndpointUrl } from './agentSecurity';
import { AGENT_ENDPOINT_PRESETS, type AgentSettings } from './types';

const numeric = (min: number, max: number, integer = false) => ({ min, max, integer });
export const ranges = {
  temperature: numeric(0, 2),
  topP: numeric(0, 1),
  topK: numeric(1, 1000, true),
  maxOutput: numeric(1, 2_000_000, true),
  budget: numeric(0, 2_000_000, true),
  presencePenalty: numeric(-2, 2),
  frequencyPenalty: numeric(-2, 2),
  repeatPenalty: numeric(0, 10),
  seed: numeric(0, 2147483647, true),
};
export type NumericSetting = keyof typeof ranges;
const field = (key: NumericSetting) => {
  const { min, max, integer } = ranges[key];
  return (integer ? z.number().int() : z.number()).min(min).max(max).optional().catch(undefined);
};
export const responseSchema = z.object({
  temperature: field('temperature'),
  topP: field('topP'),
  topK: field('topK'),
  maxOutput: field('maxOutput'),
  budget: field('budget'),
  presencePenalty: field('presencePenalty'),
  frequencyPenalty: field('frequencyPenalty'),
  repeatPenalty: field('repeatPenalty'),
  seed: field('seed'),
  effort: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    .optional()
    .catch(undefined),
  stream: z.boolean().optional().catch(undefined),
  limitKey: z.enum(['max_tokens', 'max_completion_tokens']).optional().catch(undefined),
  includeUsage: z.boolean().optional().catch(undefined),
});
export type ResponseOptions = z.infer<typeof responseSchema>;
export type Effort = NonNullable<ResponseOptions['effort']>;
export const profilesSchema = z
  .array(z.object({ key: z.string().min(1).max(2048), options: responseSchema }))
  .max(100)
  .optional()
  .catch(undefined);

function endpoint(agent: AgentSettings) {
  const validated = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
  if (!validated.ok) return '';
  const url = new URL(validated.url);
  return url.origin + url.pathname.replace(/\/+$/, '');
}

export function profileKey(agent: AgentSettings) {
  const url = endpoint(agent);
  if (!url || !agent.model.trim()) return '';
  return JSON.stringify([
    agent.provider,
    url,
    agent.model.trim(),
    ...(agent.provider === 'vertex'
      ? [agent.vertexAuthMode, agent.vertexLocation, agent.vertexProject.trim()]
      : []),
  ]);
}

export function responseOptions(agent: AgentSettings) {
  const key = profileKey(agent);
  return responseSchema.parse(agent.responseProfiles?.find((p) => p.key === key)?.options ?? {});
}

export function updateProfiles(agent: AgentSettings, options: ResponseOptions) {
  const key = profileKey(agent);
  const profiles = (agent.responseProfiles ?? []).filter((p) => p.key !== key);
  const clean = responseSchema.parse(options);
  if (key && key.length <= 2048 && Object.values(clean).some((v) => v !== undefined))
    profiles.unshift({ key, options: clean });
  return profiles.slice(0, 100);
}

export function capabilities(
  agent: AgentSettings,
  options = responseOptions(agent),
  supported?: readonly string[],
) {
  const route =
    AGENT_ENDPOINT_PRESETS.find(
      (p) => p.provider === agent.provider && p.baseUrl === endpoint(agent),
    )?.id ?? 'custom';
  const model = agent.model.trim().toLowerCase();
  const fields: Partial<typeof ranges> = { maxOutput: ranges.maxOutput };
  let levels: Effort[] = [];
  const common: Effort[] = ['low', 'medium', 'high'];
  const sample = (topK = false, penalties = false) => {
    fields.temperature = ranges.temperature;
    fields.topP = ranges.topP;
    if (topK) fields.topK = ranges.topK;
    if (penalties) {
      fields.presencePenalty = ranges.presencePenalty;
      fields.frequencyPenalty = ranges.frequencyPenalty;
    }
  };
  if (route === 'copilot') {
    delete fields.maxOutput;
    if (model !== 'auto') levels = ['minimal', ...common, 'xhigh', 'max'];
  } else if (route === 'vertex' || route === 'gemini') {
    if (/^gemini-2\.5/.test(model)) {
      sample(true, true);
      fields.budget = model.includes('pro') ? numeric(128, 32768, true) : numeric(0, 24576, true);
    } else if (/^gemini-4/.test(model)) levels = [...common, 'xhigh'];
    else if (/^gemini-3/.test(model)) {
      levels = model.includes('3-pro')
        ? ['low', 'high']
        : model.includes('pro')
          ? common
          : ['minimal', ...common];
      if (/^gemini-3(?:\.1)?-/.test(model)) sample(true);
    }
  } else if (route === 'anthropic') {
    if (/-(?:opus|sonnet)-4-6/.test(model))
      levels = model.includes('opus') ? [...common, 'max'] : common;
    else if (/-5[-.]|-(?:opus|sonnet)-4-[789]/.test(model))
      levels = model.includes('haiku') ? common : [...common, 'xhigh', 'max'];
    else if (/-4-[015]/.test(model)) {
      fields.budget = numeric(1024, Math.max(0, (options.maxOutput ?? 4096) - 1), true);
      if (!options.budget) {
        sample(true);
        fields.temperature = numeric(0, 1);
      }
    }
  } else if (route === 'openai') {
    if (/^gpt-[56]/.test(model)) {
      levels = /^gpt-5(?:-|$)/.test(model) ? ['minimal', ...common] : ['none', ...common, 'xhigh'];
      if (options.effort === 'none' && levels.includes('none')) sample(false, true);
    } else if (/^o[134]/.test(model)) levels = common;
    else if (/^gpt-4/.test(model)) sample(false, true);
  } else if (route === 'deepseek') {
    levels = ['none', 'low', 'high', 'max'];
    if (options.effort === 'none') sample(false, true);
  } else if (route === 'openrouter') {
    levels = ['none', 'minimal', ...common, 'xhigh', 'max'];
    if (!options.effort) fields.budget = numeric(1, 2_000_000, true);
    sample(true, true);
    if (supported) {
      const keys: Partial<Record<NumericSetting, string>> = {
        temperature: 'temperature',
        topP: 'top_p',
        topK: 'top_k',
        maxOutput: 'max_tokens',
        frequencyPenalty: 'frequency_penalty',
        presencePenalty: 'presence_penalty',
        budget: 'reasoning',
      };
      for (const [key, param] of Object.entries(keys))
        if (!supported.includes(param)) delete fields[key as NumericSetting];
      if (!supported.includes('reasoning')) levels = [];
    }
  } else if (route === 'lmstudio') {
    sample(true, true);
    fields.repeatPenalty = ranges.repeatPenalty;
    fields.seed = ranges.seed;
  } else {
    sample();
    if (route === 'ollama' || route === 'custom') levels = ['none', ...common];
  }
  return { route, fields, levels };
}

export function effectiveOptions(agent: AgentSettings, supported?: readonly string[]) {
  const opts = responseOptions(agent);
  const { fields, levels, route } = capabilities(agent, opts, supported);
  const clean: ResponseOptions = { stream: opts.stream };
  if (opts.effort && levels.includes(opts.effort)) clean.effort = opts.effort;
  for (const key of Object.keys(fields) as NumericSetting[]) {
    const value = opts[key],
      range = fields[key];
    if (range && value !== undefined && value >= range.min && value <= range.max)
      clean[key] = value;
  }
  if (route === 'custom') {
    clean.limitKey = opts.limitKey;
    clean.includeUsage = opts.includeUsage;
  }
  return clean;
}
