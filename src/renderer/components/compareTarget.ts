import type { GenerationSummary } from '../../core/domain/types';

export type CompareChoice = { kind: 'record'; id: string } | { kind: 'reference' };
export type CompareMode = 'split' | 'slider';

export function canCompareImages(recordCount: number, hasReference: boolean): boolean {
  return recordCount >= 2 || (recordCount >= 1 && hasReference);
}

export function encodeCompareChoice(choice: CompareChoice): string {
  return choice.kind === 'reference' ? 'ref' : `rec:${choice.id}`;
}

export function decodeCompareChoice(value: string): CompareChoice | undefined {
  if (value === 'ref') return { kind: 'reference' };
  if (value.startsWith('rec:')) return { kind: 'record', id: value.slice(4) };
  return undefined;
}

/**
 * 현재 선택 결과(A)와 비교할 대상(B)을 고른다.
 * 우선순위: 2장 다중 선택 → 수동 지정 → 원본 기록(다듬기·구분선 지우기 전후) → 대표 이미지 → 인접 결과 → 인페인트 참고 이미지.
 */
export function resolveComparePartner(options: {
  selected: GenerationSummary;
  records: readonly GenerationSummary[];
  pickedIds: ReadonlySet<string>;
  favoriteId?: string;
  manual?: CompareChoice;
  hasReference: boolean;
}): CompareChoice | null {
  const { selected, records, pickedIds, favoriteId, manual, hasReference } = options;
  const hasRecord = (id: string) =>
    id !== selected.id && records.some((record) => record.id === id);

  if (pickedIds.size === 2 && pickedIds.has(selected.id)) {
    const other = [...pickedIds].find((id) => id !== selected.id);
    if (other && hasRecord(other)) return { kind: 'record', id: other };
  }

  if (manual) {
    if (manual.kind === 'reference' && hasReference) return manual;
    if (manual.kind === 'record' && hasRecord(manual.id)) return manual;
  }

  if (selected.sourceRecordId && hasRecord(selected.sourceRecordId)) {
    return { kind: 'record', id: selected.sourceRecordId };
  }

  if (favoriteId && hasRecord(favoriteId)) {
    return { kind: 'record', id: favoriteId };
  }

  const index = records.findIndex((record) => record.id === selected.id);
  const neighbor = records[index + 1] ?? records[index - 1];
  if (neighbor) return { kind: 'record', id: neighbor.id };

  if (hasReference) return { kind: 'reference' };
  return null;
}

export function compareTargetOptions(options: {
  selected: GenerationSummary;
  records: readonly GenerationSummary[];
  favoriteId?: string;
  hasReference: boolean;
}): Array<{ value: string; label: string }> {
  const { selected, records, favoriteId, hasReference } = options;
  const list: Array<{ value: string; label: string }> = [];
  if (hasReference) {
    list.push({ value: 'ref', label: '인페인트 참고 이미지' });
  }
  records.forEach((record, index) => {
    if (record.id === selected.id) return;
    const tags: string[] = [];
    if (record.id === selected.sourceRecordId) tags.push('원본');
    if (record.id === favoriteId) tags.push('대표');
    const prefix = tags.length ? `[${tags.join('·')}] ` : '';
    const combo = record.comboName ? ` · ${record.comboName}` : '';
    list.push({
      value: encodeCompareChoice({ kind: 'record', id: record.id }),
      label: `${prefix}#${index + 1} seed ${record.seed}${combo} (${record.width}×${record.height})`,
    });
  });
  return list;
}
