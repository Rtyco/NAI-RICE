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

export function sameCompareChoice(a?: CompareChoice, b?: CompareChoice): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  return a.kind === 'reference' || (b.kind === 'record' && a.id === b.id);
}

function isFavoriteRecord(
  id: string,
  favoriteId?: string,
  favoriteIds?: ReadonlySet<string>,
): boolean {
  return id === favoriteId || Boolean(favoriteIds?.has(id));
}

/**
 * 현재 선택 결과(A)와 비교할 대상(B)을 고른다.
 * 우선순위: 고정된 대상 → 2장 다중 선택 → 원본 기록(다듬기·구분선 지우기 전후) → 대표·즐겨찾기 → 인접 결과 → 인페인트 참고 이미지.
 */
export function resolveComparePartner(options: {
  selected: GenerationSummary;
  records: readonly GenerationSummary[];
  pickedIds: ReadonlySet<string>;
  favoriteId?: string;
  favoriteIds?: ReadonlySet<string>;
  pinned?: CompareChoice;
  hasReference: boolean;
}): CompareChoice | null {
  const { selected, records, pickedIds, favoriteId, favoriteIds, pinned, hasReference } = options;
  const hasRecord = (id: string) =>
    id !== selected.id && records.some((record) => record.id === id);

  if (pinned) {
    if (pinned.kind === 'reference' && hasReference) return pinned;
    if (pinned.kind === 'record' && hasRecord(pinned.id)) return pinned;
  }

  if (pickedIds.size === 2 && pickedIds.has(selected.id)) {
    const other = [...pickedIds].find((id) => id !== selected.id);
    if (other && hasRecord(other)) return { kind: 'record', id: other };
  }

  if (selected.sourceRecordId && hasRecord(selected.sourceRecordId)) {
    return { kind: 'record', id: selected.sourceRecordId };
  }

  if (favoriteId && hasRecord(favoriteId)) {
    return { kind: 'record', id: favoriteId };
  }

  if (favoriteIds?.size) {
    const favored = records.find(
      (record) => record.id !== selected.id && favoriteIds.has(record.id),
    );
    if (favored) return { kind: 'record', id: favored.id };
  }

  const index = records.findIndex((record) => record.id === selected.id);
  const neighbor = records[index + 1] ?? records[index - 1];
  if (neighbor) return { kind: 'record', id: neighbor.id };

  if (hasReference) return { kind: 'reference' };
  return null;
}

/** 즐겨찾기·대표와 원본 기록을 목록 앞쪽에 모아 고르기 쉽게 한다. */
export function compareTargetOptions(options: {
  selected: GenerationSummary;
  records: readonly GenerationSummary[];
  favoriteId?: string;
  favoriteIds?: ReadonlySet<string>;
  favoriteLabel?: string;
  hasReference: boolean;
  excludeId?: string;
}): Array<{ value: string; label: string }> {
  const { selected, records, favoriteId, favoriteIds, hasReference } = options;
  const excludeId = options.excludeId ?? selected.id;
  const favoriteLabel = options.favoriteLabel ?? '대표';
  const refItems: Array<{ value: string; label: string }> = [];
  if (hasReference) {
    refItems.push({ value: 'ref', label: '인페인트 참고 이미지' });
  }
  const favoriteItems: Array<{ value: string; label: string }> = [];
  const sourceItems: Array<{ value: string; label: string }> = [];
  const regularItems: Array<{ value: string; label: string }> = [];

  const showCombo = new Set(records.map((record) => record.comboKey ?? '')).size > 1;
  records.forEach((record, index) => {
    if (record.id === excludeId) return;
    const isFav = isFavoriteRecord(record.id, favoriteId, favoriteIds);
    const isSource = record.id === selected.sourceRecordId;
    const tags: string[] = [];
    if (isSource) tags.push('원본');
    if (isFav) tags.push(favoriteLabel);
    const star = isFav ? '★ ' : '';
    const prefix = tags.length ? `[${tags.join('·')}] ` : '';
    const combo = showCombo && record.comboName ? ` · ${record.comboName}` : '';
    const item = {
      value: encodeCompareChoice({ kind: 'record', id: record.id }),
      label: `${star}${prefix}#${index + 1} seed ${record.seed}${combo} (${record.width}×${record.height})`,
    };
    if (isFav) favoriteItems.push(item);
    else if (isSource) sourceItems.push(item);
    else regularItems.push(item);
  });

  return [...refItems, ...favoriteItems, ...sourceItems, ...regularItems];
}
