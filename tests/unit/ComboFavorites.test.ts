import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Emotion, GenerationSummary } from '../../src/core/domain/types';
import { cleanupTargets, keptCoverIds } from '../../src/core/model/resultCleanup';
import type * as PicksModule from '../../src/renderer/exportPicks';

let picks: typeof PicksModule;

beforeAll(async () => {
  vi.stubGlobal('window', { addEventListener: () => undefined });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
  picks = await import('../../src/renderer/exportPicks');
});

const makeRecord = (id: string, emotionId: string, createdAt: string, comboKey?: string) =>
  ({
    id,
    emotionId,
    createdAt,
    ...(comboKey ? { comboKey, comboName: comboKey } : {}),
  }) as GenerationSummary;

describe('comboFavorites', () => {
  it('picks per-combo favorites on combo export while keeping scene favorite for scene export', () => {
    const emotion: Emotion = {
      id: 'e1',
      name: '기쁨',
      prompt: 'smile',
      slots: [
        [
          { id: 'c1', name: '교복', prompt: 'uniform', characterPrompts: [], enabled: true },
          { id: 'c2', name: '사복', prompt: 'casual', characterPrompts: [], enabled: true },
        ],
      ],
    };
    const records = [
      makeRecord('r1', 'e1', '2026-12-14T01:00:00Z', 'c1'),
      makeRecord('r2', 'e1', '2026-12-14T02:00:00Z', 'c1'),
      makeRecord('r3', 'e1', '2026-12-14T03:00:00Z', 'c2'),
      makeRecord('r4', 'e1', '2026-12-14T04:00:00Z', 'c2'),
    ];
    const favorites = { e1: 'r1' };
    const comboFavorites = { e1: { c1: 'r1', c2: 'r3' } };

    const comboPicks = picks.exportPicks(
      [emotion],
      records,
      favorites,
      'favorite',
      'combo',
      comboFavorites,
    );
    expect(comboPicks.map((item) => item.record.id)).toEqual(['r1', 'r3']);

    const scenePicks = picks.exportPicks(
      [emotion],
      records,
      favorites,
      'favorite',
      'scene',
      comboFavorites,
    );
    expect(scenePicks.map((item) => item.record.id)).toEqual(['r1']);
  });

  it('keeps both scene favorite and all combo favorites during result cleanup', () => {
    const records = [
      makeRecord('r1', 'e1', '2026-12-14T01:00:00Z', 'c1'),
      makeRecord('r2', 'e1', '2026-12-14T02:00:00Z', 'c1'),
      makeRecord('r3', 'e1', '2026-12-14T03:00:00Z', 'c2'),
      makeRecord('r4', 'e1', '2026-12-14T04:00:00Z', 'c2'),
    ];
    const project = { favorites: { e1: 'r1' }, comboFavorites: { e1: { c1: 'r1', c2: 'r3' } } };

    expect([...keptCoverIds(records, project.favorites, project.comboFavorites)].sort()).toEqual([
      'r1',
      'r3',
    ]);
    expect(cleanupTargets(records, project).map((item) => item.id)).toEqual(['r2', 'r4']);
  });
});
