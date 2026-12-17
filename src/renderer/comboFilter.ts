import type { Emotion, GenerationSummary } from '../core/domain/types';
import { sceneCombos } from '../core/model/sceneCombos';

export type ComboFilter = 'all' | 'favorites' | 'none' | `combo:${string}`;

export type ComboGroup = {
  /** 1부터 시작하는 조합 번호 */
  index: number;
  key: string;
  name: string;
  count: number;
  hasFavorite: boolean;
};

export type ComboGroupSection = {
  /** 조합 없음 구역은 undefined */
  index?: number;
  key: string;
  filter: ComboFilter;
  name: string;
  hasFavorite: boolean;
  records: GenerationSummary[];
};

export function buildComboGroups(
  emotion: Pick<Emotion, 'slots'>,
  records: readonly GenerationSummary[],
  comboFavorites?: Record<string, string>,
): { groups: ComboGroup[]; ungroupedCount: number } {
  const counts = new Map<string, number>();
  const fallbackNames = new Map<string, string>();
  const recordIds = new Set<string>();
  let ungroupedCount = 0;

  for (const record of records) {
    recordIds.add(record.id);
    if (!record.comboKey) {
      ungroupedCount += 1;
      continue;
    }
    counts.set(record.comboKey, (counts.get(record.comboKey) ?? 0) + 1);
    if (!fallbackNames.has(record.comboKey)) {
      fallbackNames.set(record.comboKey, record.comboName || record.comboKey);
    }
  }

  if (!counts.size) return { groups: [], ungroupedCount };

  const ordered: ComboGroup[] = [];
  const seen = new Set<string>();
  const hasFav = (key: string) => {
    const id = comboFavorites?.[key];
    return Boolean(id && recordIds.has(id));
  };

  for (const combo of sceneCombos(emotion)) {
    if (!combo.key) continue;
    const count = counts.get(combo.key);
    if (!count) continue;
    seen.add(combo.key);
    ordered.push({
      index: ordered.length + 1,
      key: combo.key,
      name: combo.name || fallbackNames.get(combo.key) || combo.key,
      count,
      hasFavorite: hasFav(combo.key),
    });
  }

  for (const [key, count] of counts) {
    if (seen.has(key)) continue;
    ordered.push({
      index: ordered.length + 1,
      key,
      name: fallbackNames.get(key) || key,
      count,
      hasFavorite: hasFav(key),
    });
  }

  return { groups: ordered, ungroupedCount };
}

export function filterComboRecords(
  records: readonly GenerationSummary[],
  filter: ComboFilter,
  favoriteIds: ReadonlySet<string>,
): GenerationSummary[] {
  if (filter === 'all') return [...records];
  if (filter === 'favorites') return records.filter((record) => favoriteIds.has(record.id));
  if (filter === 'none') return records.filter((record) => !record.comboKey);
  const key = filter.slice(6);
  return records.filter((record) => record.comboKey === key);
}

export function groupRecordsByCombo(
  records: readonly GenerationSummary[],
  groups: readonly ComboGroup[],
): ComboGroupSection[] {
  const sections: ComboGroupSection[] = [];
  for (const group of groups) {
    const list = records.filter((record) => record.comboKey === group.key);
    if (list.length) {
      sections.push({
        index: group.index,
        key: group.key,
        filter: `combo:${group.key}`,
        name: group.name,
        hasFavorite: group.hasFavorite,
        records: list,
      });
    }
  }
  const ungrouped = records.filter((record) => !record.comboKey);
  if (ungrouped.length) {
    sections.push({
      key: '__none__',
      filter: 'none',
      name: '조합 없음',
      hasFavorite: false,
      records: ungrouped,
    });
  }
  return sections;
}

export function stepComboFilter(
  current: ComboFilter,
  groups: readonly ComboGroup[],
  direction: -1 | 1,
): ComboFilter {
  if (!groups.length) return 'all';
  const cycle: ComboFilter[] = ['all', ...groups.map((group): ComboFilter => `combo:${group.key}`)];
  const position = cycle.indexOf(current);
  if (position < 0) return direction > 0 ? cycle[1] : cycle[cycle.length - 1];
  return cycle[(position + direction + cycle.length) % cycle.length];
}

export function shortComboText(text: string, max = 26): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}
