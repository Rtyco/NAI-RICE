import { describe, expect, it } from 'vitest';
import type { GenerationSummary } from '../../src/core/domain/types';
import {
  canCompareImages,
  compareTargetOptions,
  decodeCompareChoice,
  encodeCompareChoice,
  resolveComparePartner,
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

  it('prefers 2-item multi-select, then manual, then sourceRecordId, then favorite, then neighbor, then reference', () => {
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
        hasReference: true,
      }),
    ).toEqual({ kind: 'record', id: 'r3' });

    expect(
      resolveComparePartner({
        selected: r2,
        records,
        pickedIds: new Set(),
        favoriteId: 'r3',
        manual: { kind: 'reference' },
        hasReference: true,
      }),
    ).toEqual({ kind: 'reference' });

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
        records: [r1],
        pickedIds: new Set(),
        hasReference: true,
      }),
    ).toEqual({ kind: 'reference' });
  });

  it('encodes/decodes choices and labels source and favorite in target options', () => {
    expect(decodeCompareChoice(encodeCompareChoice({ kind: 'reference' }))).toEqual({
      kind: 'reference',
    });
    expect(decodeCompareChoice(encodeCompareChoice({ kind: 'record', id: 'abc' }))).toEqual({
      kind: 'record',
      id: 'abc',
    });

    const r1 = rec('r1', { seed: 11 });
    const r2 = rec('r2', { seed: 22, sourceRecordId: 'r1' });
    const options = compareTargetOptions({
      selected: r2,
      records: [r2, r1],
      favoriteId: 'r1',
      hasReference: true,
    });
    expect(options[0]).toEqual({ value: 'ref', label: '인페인트 참고 이미지' });
    expect(options[1].label).toContain('[원본·대표]');
  });
});
