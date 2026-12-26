import { describe, expect, it } from 'vitest';
import type { GenerationSummary } from '../../src/core/domain/types';
import type { ExportPick } from '../../src/renderer/exportPicks';
import {
  filterExportPicks,
  includeOnlyPick,
  invertVisibleExcluded,
  setVisibleExcluded,
  togglePickRange,
} from '../../src/renderer/exportPickSelection';

function makePick(id: string, name: string, comboName?: string): ExportPick {
  return {
    key: comboName ? `${id}\n${comboName}` : `${id}\n`,
    emotion: { id, name, prompt: '' },
    number: 1,
    record: { id: `rec-${id}` } as GenerationSummary,
    ...(comboName ? { comboName } : {}),
  };
}

describe('ExportPickSelection', () => {
  const picks = [
    makePick('1', '기쁨', '교복'),
    makePick('2', '슬픔', '교복'),
    makePick('3', '분노', '사복'),
    makePick('4', '놀람', '사복'),
  ];
  const keys = picks.map((item) => item.key);

  it('씬 이름과 조합 이름으로 필터링한다', () => {
    expect(filterExportPicks(picks, '교복').map((item) => item.emotion.name)).toEqual([
      '기쁨',
      '슬픔',
    ]);
    expect(filterExportPicks(picks, '사복 놀람').map((item) => item.emotion.name)).toEqual([
      '놀람',
    ]);
    expect(filterExportPicks(picks, '  ')).toHaveLength(4);
  });

  it('지정한 항목(표시 전체 또는 드래그 선택 묶음)만 포함·제외·반전한다', () => {
    const visible = keys.slice(0, 2);
    const cleared = setVisibleExcluded(new Set([keys[3]]), visible, true);
    expect([...cleared]).toEqual([keys[3], keys[0], keys[1]]);

    const allOn = setVisibleExcluded(cleared, visible, false);
    expect([...allOn]).toEqual([keys[3]]);

    const inverted = invertVisibleExcluded(new Set([keys[0], keys[3]]), visible);
    expect([...inverted].sort()).toEqual([keys[1], keys[3]].sort());
  });

  it('Shift+클릭으로 기준부터 대상까지 한 번에 체크·해제한다', () => {
    const afterRangeOff = togglePickRange(new Set(), keys, keys[0], keys[2], false, true);
    expect([...afterRangeOff]).toEqual([keys[0], keys[1], keys[2]]);

    const afterRangeOn = togglePickRange(afterRangeOff, keys, keys[1], keys[2], true, true);
    expect([...afterRangeOn]).toEqual([keys[0]]);
  });

  it('이 항목만 포함하면 보이는 나머지 항목은 제외하고 숨겨진 항목 상태는 유지한다', () => {
    const visible = keys.slice(0, 3);
    const base = new Set([keys[3]]);

    const onlySecond = includeOnlyPick(base, visible, keys[1]);
    expect([...onlySecond].sort()).toEqual([keys[0], keys[2], keys[3]].sort());
  });
});
