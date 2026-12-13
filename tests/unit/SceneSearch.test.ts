import { describe, expect, it } from 'vitest';
import type { Emotion } from '../../src/core/domain/types';
import {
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
});
