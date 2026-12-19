import type { Emotion, GenerationSummary, Project } from '../domain/types';
import { isMultiComboScene } from './sceneCombos';

type CleanableRecord = Pick<GenerationSummary, 'id' | 'emotionId' | 'createdAt' | 'comboKey'>;
type SceneHint = Pick<Emotion, 'id' | 'slots'>;

function groupByEmotion<T extends Pick<GenerationSummary, 'emotionId'>>(
  records: readonly T[],
): Map<string, T[]> {
  const byEmotion = new Map<string, T[]>();
  for (const record of records) {
    const list = byEmotion.get(record.emotionId);
    if (list) list.push(record);
    else byEmotion.set(record.emotionId, [record]);
  }
  return byEmotion;
}

/** 씬마다 씬 대표와(다중 조합이면 조합별 대표까지, 모두 없으면 createdAt 기준 최신 1장) ID를 모은다. */
export function keptCoverIds(
  records: readonly CleanableRecord[],
  favorites: Readonly<Record<string, string>>,
  comboFavorites?: Readonly<Record<string, Readonly<Record<string, string>>>>,
  emotions?: readonly SceneHint[],
): Set<string> {
  const byEmotion = groupByEmotion(records);
  const emotionById = emotions ? new Map(emotions.map((item) => [item.id, item])) : undefined;
  const kept = new Set<string>();
  for (const [emotionId, list] of byEmotion) {
    const ids = new Set(list.map((record) => record.id));
    let any = false;
    const favoriteId = favorites[emotionId];
    if (favoriteId && ids.has(favoriteId)) {
      kept.add(favoriteId);
      any = true;
    }
    const combos = comboFavorites?.[emotionId];
    if (combos) {
      if (isMultiComboScene(emotionById?.get(emotionId), list)) {
        for (const comboFavId of Object.values(combos)) {
          if (ids.has(comboFavId)) {
            kept.add(comboFavId);
            any = true;
          }
        }
      } else if (!any) {
        // 단일 조합 씬에 씬 대표가 비었을 때만 남아 있는 조합 대표 1장을 지켜 준다.
        const fallback = Object.values(combos).find((id) => ids.has(id));
        if (fallback) {
          kept.add(fallback);
          any = true;
        }
      }
    }
    if (any) continue;
    let latest = list[0];
    for (let i = 1; i < list.length; i++) {
      if (list[i].createdAt.localeCompare(latest.createdAt) > 0) latest = list[i];
    }
    kept.add(latest.id);
  }
  return kept;
}

/** 삭제 경고용 유효 대표 ID. 단일 조합 씬의 오래된 comboFavorites는 씬 대표가 있을 때 무시한다. */
export function activeFavoriteIds(
  project: Pick<Project, 'favorites' | 'comboFavorites'>,
  records: readonly Pick<GenerationSummary, 'id' | 'emotionId' | 'comboKey'>[],
  emotions?: readonly SceneHint[],
): Set<string> {
  const byEmotion = groupByEmotion(records);
  const emotionById = emotions ? new Map(emotions.map((item) => [item.id, item])) : undefined;
  const ids = new Set(Object.values(project.favorites));
  for (const [emotionId, combos] of Object.entries(project.comboFavorites ?? {})) {
    const list = byEmotion.get(emotionId) ?? [];
    if (isMultiComboScene(emotionById?.get(emotionId), list)) {
      for (const id of Object.values(combos)) ids.add(id);
      continue;
    }
    const favoriteId = project.favorites[emotionId];
    const hasFavorite = Boolean(
      favoriteId && (!list.length || list.some((record) => record.id === favoriteId)),
    );
    if (hasFavorite) continue;
    const recordIds = list.length ? new Set(list.map((record) => record.id)) : undefined;
    const fallback = Object.values(combos).find((id) => !recordIds || recordIds.has(id));
    if (fallback) ids.add(fallback);
  }
  return ids;
}

/** 작업이면 씬·조합 대표(없으면 최신 1장)를 빼고, 자유 생성(project 없음)은 모두 대상으로 잡는다. before가 있으면 그날(포함) 이전만. */
export function cleanupTargets<T extends CleanableRecord>(
  records: readonly T[],
  project: Pick<Project, 'favorites' | 'comboFavorites'> | undefined,
  before?: string,
  emotions?: readonly SceneHint[],
): T[] {
  const kept = project
    ? keptCoverIds(records, project.favorites, project.comboFavorites, emotions)
    : new Set<string>();
  const until = before ? new Date(`${before}T23:59:59.999`).toISOString() : undefined;
  return records.filter((record) => !kept.has(record.id) && (!until || record.createdAt <= until));
}
