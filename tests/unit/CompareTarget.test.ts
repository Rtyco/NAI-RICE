import { describe, expect, it } from 'vitest';
import type { GenerationSummary } from '../../src/core/domain/types';
import {
  canCompareImages,
  compareTargetOptions,
  decodeCompareChoice,
  encodeCompareChoice,
  resolveComparePartner,
  sameCompareChoice,
} from '../../src/renderer/components/compareTarget';

const rec = (id: string, extra: Partial<GenerationSummary> = {}) =>
  ({
    id,
    seed: 100,
    width: 832,
    height: 1216,
    ...extra,
  }) as GenerationSummary;

describe('compareTarget', () => {
  it('detects when comparison is available', () => {
    expect(canCompareImages(0, false)).toBe(false);
    expect(canCompareImages(1, false)).toBe(false);
    expect(canCompareImages(1, true)).toBe(true);
    expect(canCompareImages(2, false)).toBe(true);
  });

  it('prefers pinned target first, then 2-item pick, sourceRecordId, favorite, neighbor, reference', () => {
    const r1 = rec('r1');
    const r2 = rec('r2', { sourceRecordId: 'r1' });
    const r3 = rec('r3');
    const records = [r3, r2, r1];

    expect(
      resolveComparePartner({
        selected: r2,
        records,
        pickedIds: new Set(['r2', 'r3']),
        favoriteId: 'r1',
        pinned: { kind: 'reference' },
        hasReference: true,
      }),
    ).toEqual({ kind: 'reference' });

    expect(
      resolveComparePartner({
        selected: r2,
        records,
        pickedIds: new Set(['r2', 'r3']),
        favoriteId: 'r1',
        hasReference: true,
      }),
    ).toEqual({ kind: 'record', id: 'r3' });

    expect(
      resolveComparePartner({
        selected: r2,
        records,
        pickedIds: new Set(),
        favoriteId: 'r3',
        hasReference: true,
      }),
    ).toEqual({ kind: 'record', id: 'r1' });

    expect(
      resolveComparePartner({
        selected: r1,
        records,
        pickedIds: new Set(),
        favoriteId: 'r3',
        hasReference: true,
      }),
    ).toEqual({ kind: 'record', id: 'r3' });

    expect(
      resolveComparePartner({
        selected: r1,
        records,
        pickedIds: new Set(),
        favoriteIds: new Set(['r3']),
        hasReference: false,
      }),
    ).toEqual({ kind: 'record', id: 'r3' });

    expect(
      resolveComparePartner({
        selected: r1,
        records: [r1],
        pickedIds: new Set(),
        hasReference: true,
      }),
    ).toEqual({ kind: 'reference' });
  });

  it('encodes/decodes choices and puts favorites before regular records', () => {
    expect(decodeCompareChoice(encodeCompareChoice({ kind: 'reference' }))).toEqual({
      kind: 'reference',
    });
    expect(decodeCompareChoice(encodeCompareChoice({ kind: 'record', id: 'abc' }))).toEqual({
      kind: 'record',
      id: 'abc',
    });
    expect(sameCompareChoice({ kind: 'record', id: 'a' }, { kind: 'record', id: 'a' })).toBe(true);
    expect(sameCompareChoice({ kind: 'record', id: 'a' }, { kind: 'reference' })).toBe(false);

    const r1 = rec('r1', { seed: 11 });
    const r2 = rec('r2', { seed: 22, sourceRecordId: 'r1' });
    const r3 = rec('r3', { seed: 33 });
    const options = compareTargetOptions({
      selected: r2,
      records: [r3, r2, r1],
      favoriteIds: new Set(['r1']),
      favoriteLabel: '즐겨찾기',
      hasReference: true,
    });
    expect(options[0]).toEqual({ value: 'ref', label: '인페인트 참고 이미지' });
    expect(options[1].value).toBe('rec:r1');
    expect(options[1].label).toContain('★ [원본·즐겨찾기]');
    expect(options[2].value).toBe('rec:r3');
  });

  it('omits comboName when all compared records share a single combo and includes it across multiple combos', () => {
    const s1 = rec('s1', { seed: 1, comboKey: 'only', comboName: 'angry, furrowed brow' });
    const s2 = rec('s2', { seed: 2, comboKey: 'only', comboName: 'angry, furrowed brow' });
    const singleOpts = compareTargetOptions({
      selected: s1,
      records: [s1, s2],
      hasReference: false,
    });
    expect(singleOpts[0].label).not.toContain('angry, furrowed brow');

    const m2 = rec('m2', { seed: 3, comboKey: 'other', comboName: 'smirk' });
    const multiOpts = compareTargetOptions({
      selected: s1,
      records: [s1, m2],
      hasReference: false,
    });
    expect(multiOpts[0].label).toContain('smirk');
  });
});
