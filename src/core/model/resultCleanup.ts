import type { GenerationSummary, Project } from '../domain/types';

type CleanableRecord = Pick<GenerationSummary, 'id' | 'emotionId' | 'createdAt'>;

/** 씬마다 씬 대표와 조합별 대표(모두 없으면 createdAt 기준 최신 1장)의 ID를 모은다. */
export function keptCoverIds(
  records: readonly CleanableRecord[],
  favorites: Readonly<Record<string, string>>,
  comboFavorites?: Readonly<Record<string, Readonly<Record<string, string>>>>,
): Set<string> {
  const byEmotion = new Map<string, CleanableRecord[]>();
  for (const record of records) {
    const list = byEmotion.get(record.emotionId);
    if (list) list.push(record);
    else byEmotion.set(record.emotionId, [record]);
  }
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
      for (const comboFavId of Object.values(combos)) {
        if (ids.has(comboFavId)) {
          kept.add(comboFavId);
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

/** 작업이면 씬·조합 대표(없으면 최신 1장)를 빼고, 자유 생성(project 없음)은 모두 대상으로 잡는다. before가 있으면 그날(포함) 이전만. */
export function cleanupTargets<T extends CleanableRecord>(
  records: readonly T[],
  project: Pick<Project, 'favorites' | 'comboFavorites'> | undefined,
  before?: string,
): T[] {
  const kept = project
    ? keptCoverIds(records, project.favorites, project.comboFavorites)
    : new Set<string>();
  const until = before ? new Date(`${before}T23:59:59.999`).toISOString() : undefined;
  return records.filter((record) => !kept.has(record.id) && (!until || record.createdAt <= until));
}
