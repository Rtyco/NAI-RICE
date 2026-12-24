import { rangeBetween } from './components/useBoxSelection';
import type { ExportPick } from './exportPicks';

export type MarqueeMode = 'replace' | 'add' | 'remove';

export function filterExportPicks(picks: ExportPick[], query: string): ExportPick[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return picks;
  return picks.filter((pick) => {
    const haystack = `${pick.emotion.name} ${pick.comboName ?? ''}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export function setVisibleExcluded(
  excluded: ReadonlySet<string>,
  visibleKeys: readonly string[],
  exclude: boolean,
): Set<string> {
  const next = new Set(excluded);
  for (const key of visibleKeys) {
    if (exclude) next.add(key);
    else next.delete(key);
  }
  return next;
}

export function invertVisibleExcluded(
  excluded: ReadonlySet<string>,
  visibleKeys: readonly string[],
): Set<string> {
  const next = new Set(excluded);
  for (const key of visibleKeys) {
    if (next.has(key)) next.delete(key);
    else next.add(key);
  }
  return next;
}

export function togglePickRange(
  excluded: ReadonlySet<string>,
  visibleKeys: string[],
  anchor: string | undefined,
  key: string,
  include: boolean,
  range: boolean,
): Set<string> {
  const keys = (range && rangeBetween(visibleKeys, anchor, key)) || [key];
  return setVisibleExcluded(excluded, keys, !include);
}

/**
 * 마퀴 드래그 결과를 반영한다.
 * - `replace`: 보이는 항목 중 상자에 닿은 항목만 선택
 * - `add`: 기존 선택에 상자에 닿은 항목 추가(Ctrl/Shift+드래그)
 * - `remove`: 기존 선택에서 상자에 닿은 항목 해제(Alt+드래그)
 */
export function applyMarqueeExcluded(
  baseExcluded: ReadonlySet<string>,
  visibleKeys: readonly string[],
  hitKeys: ReadonlySet<string>,
  mode: MarqueeMode,
): Set<string> {
  const next = new Set(baseExcluded);
  if (mode === 'replace') {
    for (const key of visibleKeys) {
      if (hitKeys.has(key)) next.delete(key);
      else next.add(key);
    }
    return next;
  }
  for (const key of hitKeys) {
    if (mode === 'add') next.delete(key);
    else next.add(key);
  }
  return next;
}

export function sameKeySet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}
