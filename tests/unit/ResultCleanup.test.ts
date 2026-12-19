import { describe, expect, it } from 'vitest';
import {
  activeFavoriteIds,
  cleanupTargets,
  keptCoverIds,
} from '../../src/core/model/resultCleanup';

function summary(id: string, emotionId: string, createdAt: string) {
  return { id, emotionId, createdAt };
}

describe('resultCleanup', () => {
  const records = [
    summary('a1', 'joy', '2026-11-01T10:00:00.000Z'),
    summary('a2', 'joy', '2026-11-02T10:00:00.000Z'),
    summary('a3', 'joy', '2026-11-03T10:00:00.000Z'),
    summary('b1', 'sad', '2026-11-01T10:00:00.000Z'),
    summary('b2', 'sad', '2026-11-04T10:00:00.000Z'),
    summary('c1', 'angry', '2026-11-01T10:00:00.000Z'),
  ];

  it('keeps the favorite when present and falls back to the latest per scene', () => {
    const kept = keptCoverIds(records, { joy: 'a1', sad: 'missing-id' });
    expect([...kept].sort()).toEqual(['a1', 'b2', 'c1']);
  });

  it('returns only non-cover records for a project and respects the date filter', () => {
    const all = cleanupTargets(records, { favorites: { joy: 'a1' } });
    expect(all.map((item) => item.id)).toEqual(['a2', 'a3', 'b1']);

    const older = cleanupTargets(records, { favorites: { joy: 'a1' } }, '2026-11-02');
    expect(older.map((item) => item.id)).toEqual(['a2', 'b1']);
  });

  it('targets all records for free generation (no project)', () => {
    const free = [
      summary('f1', '', '2026-11-01T10:00:00.000Z'),
      summary('f2', '', '2026-11-02T10:00:00.000Z'),
    ];
    expect(cleanupTargets(free, undefined).map((item) => item.id)).toEqual(['f1', 'f2']);
  });

  it('ignores stale comboFavorites on single-combo scenes when scene favorite exists, but falls back if missing', () => {
    const singleEmotion = {
      id: 'joy',
      slots: [[{ id: 'c1', prompt: '', characterPrompts: ['smile'], enabled: true }]],
    };
    const singleRecords = [
      { ...summary('a1', 'joy', '2026-11-01T10:00:00.000Z'), comboKey: 'c1' },
      { ...summary('a2', 'joy', '2026-11-02T10:00:00.000Z'), comboKey: 'c1' },
    ];
    const staleProject = {
      favorites: { joy: 'a2' },
      comboFavorites: { joy: { c1: 'a1' } },
    };
    expect([
      ...keptCoverIds(singleRecords, staleProject.favorites, staleProject.comboFavorites, [
        singleEmotion,
      ]),
    ]).toEqual(['a2']);
    expect(
      cleanupTargets(singleRecords, staleProject, undefined, [singleEmotion]).map(
        (item) => item.id,
      ),
    ).toEqual(['a1']);
    expect([...activeFavoriteIds(staleProject, singleRecords, [singleEmotion])]).toEqual(['a2']);

    // When scene favorite is missing, keep the sole combo favorite so it is not accidentally deleted.
    const missingSceneFav = {
      favorites: {},
      comboFavorites: { joy: { c1: 'a1' } },
    };
    expect([
      ...keptCoverIds(singleRecords, missingSceneFav.favorites, missingSceneFav.comboFavorites, [
        singleEmotion,
      ]),
    ]).toEqual(['a1']);
    expect([...activeFavoriteIds(missingSceneFav, singleRecords, [singleEmotion])]).toEqual(['a1']);
  });
});
