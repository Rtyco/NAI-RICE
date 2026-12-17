import { describe, expect, it } from 'vitest';
import type { Emotion, GenerationSummary } from '../../src/core/domain/types';
import {
  buildComboGroups,
  filterComboRecords,
  groupRecordsByCombo,
} from '../../src/renderer/comboFilter';

const rec = (id: string, extra: Partial<GenerationSummary> = {}) =>
  ({
    id,
    seed: 1,
    width: 832,
    height: 1216,
    ...extra,
  }) as GenerationSummary;

const emotion: Pick<Emotion, 'slots'> = {
  slots: [
    [
      { id: 'a1', name: '교복', prompt: 'uniform', characterPrompts: [], enabled: true },
      { id: 'a2', name: '사복', prompt: 'casual', characterPrompts: [], enabled: true },
    ],
    [
      { id: 'b1', name: '미소', prompt: 'smile', characterPrompts: [], enabled: true },
      { id: 'b2', name: '놀람', prompt: 'surprised', characterPrompts: [], enabled: true },
    ],
  ],
};

describe('comboFilter', () => {
  it('orders combo groups by scene slot order, appends historical combos, and tracks favorites', () => {
    const records = [
      rec('r1', { comboKey: 'a2+b1', comboName: '사복 · 미소' }),
      rec('r2', { comboKey: 'a1+b1', comboName: '교복 · 미소' }),
      rec('r3', { comboKey: 'a1+b1', comboName: '교복 · 미소' }),
      rec('r4', { comboKey: 'old+1', comboName: '예전 조합' }),
      rec('r5'),
    ];
    const { groups, ungroupedCount } = buildComboGroups(emotion, records, {
      'a1+b1': 'r2',
      'a2+b1': 'missing-id',
    });

    expect(ungroupedCount).toBe(1);
    expect(groups).toEqual([
      { key: 'a1+b1', name: '교복 · 미소', count: 2, hasFavorite: true },
      { key: 'a2+b1', name: '사복 · 미소', count: 1, hasFavorite: false },
      { key: 'old+1', name: '예전 조합', count: 1, hasFavorite: false },
    ]);
  });

  it('filters records by combo, favorites, or ungrouped and builds grouped sections', () => {
    const records = [
      rec('r1', { comboKey: 'a2+b1', comboName: '사복 · 미소' }),
      rec('r2', { comboKey: 'a1+b1', comboName: '교복 · 미소' }),
      rec('r3', { comboKey: 'a1+b1', comboName: '교복 · 미소' }),
      rec('r4'),
    ];
    const favs = new Set(['r1', 'r2']);
    expect(filterComboRecords(records, 'all', favs).map((r) => r.id)).toEqual([
      'r1',
      'r2',
      'r3',
      'r4',
    ]);
    expect(filterComboRecords(records, 'favorites', favs).map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(filterComboRecords(records, 'combo:a1+b1', favs).map((r) => r.id)).toEqual(['r2', 'r3']);
    expect(filterComboRecords(records, 'none', favs).map((r) => r.id)).toEqual(['r4']);

    const { groups } = buildComboGroups(emotion, records, { 'a1+b1': 'r2' });
    const sections = groupRecordsByCombo(records, groups);
    expect(sections.map((section) => [section.name, section.records.map((r) => r.id)])).toEqual([
      ['교복 · 미소', ['r2', 'r3']],
      ['사복 · 미소', ['r1']],
      ['조합 없음', ['r4']],
    ]);
  });
});
