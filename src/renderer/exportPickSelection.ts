import { rangeBetween } from './components/useBoxSelection';
import type { ExportPick } from './exportPicks';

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
  targetKeys: readonly string[],
  exclude: boolean,
): Set<string> {
  const next = new Set(excluded);
  for (const key of targetKeys) {
    if (exclude) next.add(key);
    else next.delete(key);
  }
  return next;
}

export function invertVisibleExcluded(
  excluded: ReadonlySet<string>,
  targetKeys: readonly string[],
): Set<string> {
  const next = new Set(excluded);
  for (const key of targetKeys) {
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

/** 보이는 항목 중 지정한 항목 하나만 포함하고 나머지는 제외한다. */
export function includeOnlyPick(
  excluded: ReadonlySet<string>,
  visibleKeys: readonly string[],
  key: string,
): Set<string> {
  const next = new Set(excluded);
  for (const item of visibleKeys) {
    if (item === key) next.delete(item);
    else next.add(item);
  }
  return next;
}
