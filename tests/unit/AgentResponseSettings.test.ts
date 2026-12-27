import { responseParameters } from '../../electron/services/ai/responseParameters';
import { describe, it, expect } from 'vitest';
import { DEFAULT_AGENT_SETTINGS as initial, AGENT_ENDPOINT_PRESETS } from '../../src/core/ai/types';
import {
  profileKey,
  updateProfiles,
  effectiveOptions,
  profilesSchema,
} from '../../src/core/ai/responseSettings';
describe('model response settings', () => {
  it('keeps zero and separates endpoints and models', () => {
    const a = {
      ...initial,
      responseProfiles: updateProfiles(initial, { temperature: 0, stream: true, seed: -1 }),
    };
    expect(effectiveOptions(a)).toEqual({ temperature: 0, stream: true });
    expect(effectiveOptions({ ...a, model: 'another' }).temperature).toBeUndefined();
    expect(effectiveOptions({ ...a, baseUrl: 'https://example.org/v1' }).stream).toBeUndefined();
    expect(profileKey({ ...a, baseUrl: initial.baseUrl + '/?ignore=secret' })).toBe(
      profileKey(initial),
    );
    expect(updateProfiles(a, {})).toEqual([]);
    expect(profilesSchema.parse(42)).toBeUndefined();
  });
  it('filters unsupported parameters again before sending', () => {
    const preset = AGENT_ENDPOINT_PRESETS.find((p) => p.id === 'vertex')!;
    const v = { ...initial, ...preset, model: preset.defaultModel };
    const a = {
      ...v,
      responseProfiles: updateProfiles(v, {
        budget: 40,
        effort: 'xhigh',
        temperature: 1,
        topK: 4,
        seed: 9,
      }),
    };
    expect(effectiveOptions(a)).toEqual({ effort: 'xhigh' });
    expect(effectiveOptions({ ...a, vertexLocation: 'us-central1' }).effort).toBeUndefined();
  });
});
it.each(AGENT_ENDPOINT_PRESETS)('maps $id to its native payload', (preset) => {
  const base = { ...initial, ...preset, model: preset.defaultModel };
  const agent = {
    ...base,
    responseProfiles: updateProfiles(base, { maxOutput: 3000, temperature: 0, effort: 'high' }),
  };
  expect(JSON.parse(JSON.stringify(responseParameters(base)))).toEqual({});
  const expected: Record<string, unknown> = {
    ollama: { temperature: 0, reasoning_effort: 'high', max_tokens: 3000 },
    lmstudio: { temperature: 0, max_tokens: 3000 },
    openai: { reasoning_effort: 'high', max_completion_tokens: 3000 },
    openrouter: { temperature: 0, reasoning: { effort: 'high' }, max_tokens: 3000 },
    deepseek: { thinking: { type: 'enabled' }, reasoning_effort: 'high', max_tokens: 3000 },
    gemini: {
      generationConfig: { maxOutputTokens: 3000, thinkingConfig: { thinkingLevel: 'HIGH' } },
    },
    vertex: {
      generationConfig: { maxOutputTokens: 3000, thinkingConfig: { thinkingLevel: 'HIGH' } },
    },
    copilot: {},
    anthropic: { output_config: { effort: 'high' }, max_tokens: 3000 },
  };
  expect(JSON.parse(JSON.stringify(responseParameters(agent)))).toEqual(expected[preset.id]);
});
it('filters options not advertised by the OpenRouter model', () => {
  const preset = AGENT_ENDPOINT_PRESETS.find((p) => p.id === 'openrouter')!;
  const base = { ...initial, ...preset, model: preset.defaultModel };
  const agent = {
    ...base,
    responseProfiles: updateProfiles(base, {
      effort: 'high',
      temperature: 0,
      topK: 5,
      maxOutput: 9000,
    }),
  };
  expect(
    JSON.parse(JSON.stringify(responseParameters(agent, ['temperature', 'max_tokens']))),
  ).toEqual({ temperature: 0, max_tokens: 9000 });
});
