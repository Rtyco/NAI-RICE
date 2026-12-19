import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Emotion, GenerationSummary, SceneOption } from '../../src/core/domain/types';
import { renderExportFilename } from '../../src/core/output/OutputFilename';
import type * as PicksModule from '../../src/renderer/exportPicks';

let picks: typeof PicksModule;

beforeAll(async () => {
  // store는 창이 닫힐 때 저장하려고 처음부터 window에 귀를 기울인다.
  vi.stubGlobal('window', { addEventListener: () => undefined });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
  picks = await import('../../src/renderer/exportPicks');
});

const option = (id: string): SceneOption => ({
  id,
  prompt: id,
  characterPrompts: [],
  enabled: true,
});
const emotions: Emotion[] = [
  { id: 'a', name: '기쁨', prompt: '', slots: [[option('day'), option('night')]] },
  { id: 'b', name: '슬픔', prompt: '' },
];
const record = (id: string, emotionId: string, minute: number, comboKey?: string) =>
  ({
    id,
    emotionId,
    comboKey,
    comboName: comboKey,
    createdAt: `2026-10-24T00:${String(minute).padStart(2, '0')}:00.000Z`,
  }) as GenerationSummary;
const records = [
  record('a-day-1', 'a', 1, 'day'),
  record('a-day-2', 'a', 2, 'day'),
  record('a-night', 'a', 3, 'night'),
  record('b-1', 'b', 4),
];
const ids = (scope: 'scene' | 'combo' | 'all', favorites: Record<string, string> = {}) =>
  picks.exportPicks(emotions, records, favorites, 'favorite', scope).map((item) => item.record.id);

describe('exportPicks', () => {
  it('씬마다 한 장은 대표, 없으면 최신', () => {
    expect(ids('scene')).toEqual(['a-night', 'b-1']);
    expect(ids('scene', { a: 'a-day-1' })).toEqual(['a-day-1', 'b-1']);
  });

  it('조합마다 한 장은 조합 순서대로, 대표가 그 조합에 있을 때만 대표', () => {
    expect(ids('combo')).toEqual(['a-day-2', 'a-night', 'b-1']);
    expect(ids('combo', { a: 'a-day-1' })).toEqual(['a-day-1', 'a-night', 'b-1']);
  });

  it('모든 생성 이미지', () => {
    expect(ids('all')).toEqual(['a-night', 'a-day-2', 'a-day-1', 'b-1']);
  });

  it('조합 번호는 지금 조합 순서이고, 지운 조합은 그 뒤, 조합 칸이 없는 씬은 없다', () => {
    const withGone = [...records, record('a-gone', 'a', 5, 'gone')];
    const numbers = picks
      .exportPicks(emotions, withGone, {}, 'favorite', 'all')
      .map((item) => [item.record.id, item.comboNumber]);
    expect(numbers).toEqual([
      ['a-gone', { number: 3, total: 3 }],
      ['a-night', { number: 2, total: 3 }],
      ['a-day-2', { number: 1, total: 3 }],
      ['a-day-1', { number: 1, total: 3 }],
      ['b-1', undefined],
    ]);
  });

  it('조합이 하나뿐인 씬(SD Studio 단일 슬롯 등)은 조합 이름과 번호를 비워 파일명에 붙지 않게 해', () => {
    const singleComboEmotion: Emotion = {
      id: 's',
      name: '화남',
      prompt: '',
      slots: [[option('only')]],
    };
    const singleRecords = [record('s-1', 's', 1, 'only'), record('s-2', 's', 2, 'only')];
    const [comboPick] = picks.exportPicks(
      [singleComboEmotion],
      singleRecords,
      { s: 's-1' },
      'favorite',
      'combo',
      { s: { only: 's-2' } },
    );
    expect(comboPick.record.id).toBe('s-1');
    expect(comboPick.comboName).toBeUndefined();
    expect(comboPick.comboNumber).toBeUndefined();
    expect(
      renderExportFilename('{emotion}_{combo}', {
        emotion: comboPick.emotion.name,
        number: 1,
        total: 1,
        character: '',
        project: '',
        seed: 1,
        model: '',
        createdAt: comboPick.record.createdAt,
        combo: comboPick.comboName,
        comboNumber: comboPick.comboNumber,
      }),
    ).toBe('화남');

    const allPicks = picks.exportPicks([singleComboEmotion], singleRecords, {}, 'favorite', 'all');
    expect(allPicks.every((item) => item.comboName === undefined && !item.comboNumber)).toBe(true);

    // 이전 기록의 다른 조합이 섞여 있으면 둘을 구분하려고 조합 이름을 유지한다.
    const mixed = picks.exportPicks(
      [singleComboEmotion],
      [...singleRecords, record('s-old', 's', 3, 'old')],
      {},
      'favorite',
      'combo',
    );
    expect(mixed.map((item) => [item.record.id, item.comboName, item.comboNumber])).toEqual([
      ['s-2', 'only', { number: 1, total: 2 }],
      ['s-old', 'old', { number: 2, total: 2 }],
    ]);
  });
});

describe('조합 이름 토큰', () => {
  const scene = {
    emotion: '기쁨',
    number: 1,
    total: 2,
    character: '',
    project: '',
    seed: 1,
    model: '',
    createdAt: '2026-10-24T00:00:00.000Z',
  };

  it('조합이 없으면 앞의 구분 글자와 함께 빠진다', () => {
    expect(renderExportFilename('{emotion}_{combo}', { ...scene, combo: 'day · smile' })).toBe(
      '기쁨_day · smile',
    );
    expect(renderExportFilename('{emotion}_{combo}_{seed}', scene)).toBe('기쁨_1');
  });

  it('조합 번호는 조합 수 자릿수만큼 0을 채우고, 없으면 같이 빠진다', () => {
    const comboNumber = { number: 3, total: 12 };
    expect(renderExportFilename('{emotion}_{comboNumber}', { ...scene, comboNumber })).toBe(
      '기쁨_03',
    );
    expect(renderExportFilename('{emotion}_{comboNumber}_{seed}', scene)).toBe('기쁨_1');
  });
});
