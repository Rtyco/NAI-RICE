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
