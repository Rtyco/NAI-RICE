import { describe, expect, it } from 'vitest';
import type { Emotion } from '../../src/core/domain/types';
import {
  effectiveFavoriteId,
  matchesSceneFilter,
  sceneOrder,
  sceneProgress,
  sceneStateFor,
  type SceneFilterState,
} from '../../src/renderer/sceneSearch';

const scene = (id: string, name: string, prompt = 'smile'): Emotion => ({ id, name, prompt });

describe('sceneSearch', () => {
  it('filters scenes by status', () => {
    const empty: SceneFilterState = {
      hasResults: false,
      hasFavorite: false,
      failed: false,
      included: true,
    };
    const done: SceneFilterState = {
      hasResults: true,
      hasFavorite: true,
      failed: false,
      included: true,
    };
    const failedExcluded: SceneFilterState = {
      hasResults: true,
      hasFavorite: false,
      failed: true,
      included: false,
    };

    expect(matchesSceneFilter('all', empty)).toBe(true);
    expect(matchesSceneFilter('empty', empty)).toBe(true);
    expect(matchesSceneFilter('empty', done)).toBe(false);
    expect(matchesSceneFilter('no-favorite', done)).toBe(false);
    expect(matchesSceneFilter('no-favorite', failedExcluded)).toBe(true);
    expect(matchesSceneFilter('failed', failedExcluded)).toBe(true);
    expect(matchesSceneFilter('failed', done)).toBe(false);
    expect(matchesSceneFilter('included', done)).toBe(true);
    expect(matchesSceneFilter('included', failedExcluded)).toBe(false);
    expect(matchesSceneFilter('excluded', failedExcluded)).toBe(true);
  });

  it('ignores stale favorite IDs in sceneStateFor and sceneProgress', () => {
    const emotions = [scene('a', '기쁨'), scene('b', '슬픔'), scene('c', '분노', '')];
    const records = new Map([
      ['a', [{ id: 'r1' }]],
      ['b', [{ id: 'r2' }]],
    ]);
    const favorites = { a: 'r1', b: 'deleted-id' };

    expect(sceneProgress(emotions, records, favorites)).toEqual({
      total: 3,
      withResults: 2,
      withFavorite: 1,
    });

    const stateB = sceneStateFor(emotions[1], {
      records: records.get('b')!,
      favoriteId: favorites.b,
      jobs: [{ status: 'failed' }],
      excluded: false,
    });
    expect(stateB).toEqual({
      hasResults: true,
      hasFavorite: false,
      failed: true,
      included: true,
    });

    const stateC = sceneStateFor(emotions[2], {
      records: [],
      jobs: [],
      excluded: false,
    });
    expect(stateC.included).toBe(false);
  });

  it('combines text query and status filter in sceneOrder with fallback when current is excluded', () => {
    const emotions = [scene('a', '기쁨 1'), scene('b', '기쁨 2'), scene('c', '슬픔')];
    const stateOf = (emotion: Emotion): SceneFilterState => ({
      hasResults: emotion.id === 'a',
      hasFavorite: emotion.id === 'a',
      failed: false,
      included: true,
    });

    expect(sceneOrder(emotions, '기쁨', 'b', 'empty', stateOf).map((item) => item.id)).toEqual([
      'b',
    ]);
    expect(sceneOrder(emotions, '기쁨', 'a', 'empty', stateOf).map((item) => item.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('recognizes remaining comboFavorites when scene favorite is unset on multi-combo scenes', () => {
    const multi: Emotion = {
      id: 'm',
      name: '다중',
      prompt: 'smile',
      slots: [
        [
          { id: 'c1', prompt: 'a', characterPrompts: [], enabled: true },
          { id: 'c2', prompt: 'b', characterPrompts: [], enabled: true },
        ],
      ],
    };
    const single: Emotion = {
      id: 's',
      name: '단일',
      prompt: '',
      slots: [[{ id: 'only', prompt: '', characterPrompts: ['smile'], enabled: true }]],
    };
    const records = new Map([
      [
        'm',
        [
          { id: 'r1', comboKey: 'c1' },
          { id: 'r2', comboKey: 'c2' },
        ],
      ],
      [
        's',
        [
          { id: 's1', comboKey: 'only' },
          { id: 's2', comboKey: 'only' },
        ],
      ],
    ]);

    expect(effectiveFavoriteId(multi, records.get('m')!, undefined, { c2: 'r2' })).toBe('r2');
    expect(effectiveFavoriteId(multi, records.get('m')!, 'deleted', { c2: 'r2' })).toBe('r2');
    expect(effectiveFavoriteId(multi, records.get('m')!, undefined, { c2: 'deleted' })).toBe(
      undefined,
    );

    // Single-combo scene ignores stale comboFavorites when scene favorite is set or was deleted
    expect(effectiveFavoriteId(single, records.get('s')!, 's2', { only: 's1' })).toBe('s2');
    expect(effectiveFavoriteId(single, records.get('s')!, 'deleted', { only: 's1' })).toBe(
      undefined,
    );
    // Single-combo scene still falls back when scene favorite was never set
    expect(effectiveFavoriteId(single, records.get('s')!, undefined, { only: 's1' })).toBe('s1');

    const stateMulti = sceneStateFor(multi, {
      records: records.get('m')!,
      favoriteId: undefined,
      comboFavorites: { c2: 'r2' },
      jobs: [],
      excluded: false,
    });
    expect(stateMulti.hasFavorite).toBe(true);
    expect(matchesSceneFilter('no-favorite', stateMulti)).toBe(false);

    expect(
      sceneProgress([multi, single], records, { s: 's2' }, { m: { c2: 'r2' }, s: { only: 's1' } }),
    ).toEqual({
      total: 2,
      withResults: 2,
      withFavorite: 2,
    });
  });
});
