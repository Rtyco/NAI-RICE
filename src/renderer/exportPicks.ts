import type { Emotion, ExportScope, GenerationSummary } from '../core/domain/types';
import { sceneCombos } from '../core/model/sceneCombos';
import { coverRecord, emotionRecords } from './store';

export const EXPORT_SCOPES: Array<{ id: ExportScope; label: string }> = [
  { id: 'scene', label: '씬마다 한 장' },
  { id: 'combo', label: '조합마다 한 장' },
  { id: 'all', label: '모든 생성 이미지' },
];

export const EXPORT_TARGETS: Array<{ value: 'favorite' | 'latest'; label: string }> = [
  { value: 'favorite', label: '대표 (없으면 최신)' },
  { value: 'latest', label: '최신 생성본' },
];

export type ExportPick = {
  /** 고르기 해제를 기억하는 키. 대표 이미지를 바꿔도 같은 자리면 같다. */
  key: string;
  emotion: Emotion;
  /** 씬 모음 안 순서, 1부터 */
  number: number;
  record: GenerationSummary;
  /** 조합이 둘 이상(또는 조합 없는 결과와 섞인 씬)일 때만 채운다. */
  comboName?: string;
  /** 조합이 둘 이상일 때 지금 조합 순서(후보를 지운 조합은 그 뒤). 조합이 하나뿐이면 비운다. */
  comboNumber?: { number: number; total: number };
};

function comboOrder(emotion: Emotion, records: GenerationSummary[]): string[] {
  const keys = new Set(sceneCombos(emotion).map((combo) => combo.key));
  for (const record of records) keys.add(record.comboKey ?? '');
  return [...keys].filter(Boolean);
}

export function exportPicks(
  emotions: Emotion[],
  records: GenerationSummary[] | undefined,
  favorites: Record<string, string>,
  target: 'favorite' | 'latest',
  scope: ExportScope,
  comboFavorites?: Record<string, Record<string, string>>,
): ExportPick[] {
  return emotions.flatMap((emotion, index) => {
    const own = emotionRecords(records, emotion.id);
    const order = comboOrder(emotion, own);
    // SD Studio에서 가져온 일반 씬은 후보 하나짜리 칸을 갖는다. 조합이 하나뿐이면 이름을 붙이지 않는다.
    const multiCombo =
      order.length > 1 || (order.length === 1 && own.some((record) => !record.comboKey));
    const pick = (key: string, record: GenerationSummary): ExportPick => {
      const at = multiCombo && record.comboKey ? order.indexOf(record.comboKey) : -1;
      return {
        key,
        emotion,
        number: index + 1,
        record,
        ...(multiCombo && record.comboName ? { comboName: record.comboName } : {}),
        ...(at >= 0 && { comboNumber: { number: at + 1, total: order.length } }),
      };
    };
    if (scope === 'all') return own.map((record) => pick(record.id, record));
    const groups = new Map<string, GenerationSummary[]>();
    if (scope === 'scene') groups.set('', own);
    else {
      // 지금 조합 순서대로, 후보를 지운 조합의 결과는 뒤에
      for (const combo of sceneCombos(emotion)) groups.set(combo.key, []);
      for (const record of own) {
        const key = record.comboKey ?? '';
        groups.set(key, [...(groups.get(key) ?? []), record]);
      }
    }
    return [...groups].flatMap(([comboKey, group]) => {
      const favoriteId =
        scope === 'combo' && multiCombo && comboKey
          ? (comboFavorites?.[emotion.id]?.[comboKey] ?? favorites[emotion.id])
          : favorites[emotion.id];
      const record = coverRecord(group, favoriteId, target);
      return record ? [pick(`${emotion.id}\n${comboKey}`, record)] : [];
    });
  });
}

export function exportPicksByScope(
  emotions: Emotion[],
  records: GenerationSummary[] | undefined,
  favorites: Record<string, string>,
  target: 'favorite' | 'latest',
  comboFavorites?: Record<string, Record<string, string>>,
): Record<ExportScope, ExportPick[]> {
  return {
    scene: exportPicks(emotions, records, favorites, target, 'scene', comboFavorites),
    combo: exportPicks(emotions, records, favorites, target, 'combo', comboFavorites),
    all: exportPicks(emotions, records, favorites, target, 'all', comboFavorites),
  };
}
