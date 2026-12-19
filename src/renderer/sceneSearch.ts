import type { Emotion, GenerationSummary, QueueJobView } from '../core/domain/types';
import { hasScenePrompt } from '../core/model/defaults';
import { isMultiComboScene } from '../core/model/sceneCombos';

export type SceneFilter = 'all' | 'empty' | 'no-favorite' | 'failed' | 'included' | 'excluded';

export const SCENE_FILTERS: Array<{ id: SceneFilter; label: string }> = [
  { id: 'all', label: '전체' },
  { id: 'empty', label: '미생성' },
  { id: 'no-favorite', label: '대표 미지정' },
  { id: 'failed', label: '실패' },
  { id: 'included', label: '생성 포함' },
  { id: 'excluded', label: '생성 제외' },
];

export type SceneFilterState = {
  hasResults: boolean;
  hasFavorite: boolean;
  failed: boolean;
  included: boolean;
};

export function sceneFilterLabel(filter: SceneFilter): string {
  return SCENE_FILTERS.find((item) => item.id === filter)?.label ?? '전체';
}

export function matchesScene(emotion: Emotion, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return !needle || emotion.name.toLowerCase().includes(needle);
}

export function matchesSceneFilter(filter: SceneFilter, state: SceneFilterState): boolean {
  if (filter === 'all') return true;
  if (filter === 'empty') return !state.hasResults;
  if (filter === 'no-favorite') return !state.hasFavorite;
  if (filter === 'failed') return state.failed;
  if (filter === 'included') return state.included;
  return !state.included;
}

/** 씬 대표가 유효하면 그 ID, 없으면 조합별 대표 중 유효한 첫 ID를 돌려준다. */
export function effectiveFavoriteId(
  emotion: Pick<Emotion, 'slots'>,
  records: readonly Pick<GenerationSummary, 'id' | 'comboKey'>[],
  favoriteId?: string,
  comboFavorites?: Readonly<Record<string, string>>,
): string | undefined {
  if (favoriteId && records.some((record) => record.id === favoriteId)) return favoriteId;
  if (!comboFavorites) return undefined;
  // 단일 조합 씬에서는 기존 프로젝트에서 씬 대표가 아예 비었을 때만 조합 대표로 이어받는다.
  if (isMultiComboScene(emotion, records) || !favoriteId) {
    const ids = new Set(records.map((record) => record.id));
    return Object.values(comboFavorites).find((id) => ids.has(id));
  }
  return undefined;
}

export function sceneStateFor(
  emotion: Emotion,
  options: {
    records: readonly Pick<GenerationSummary, 'id' | 'comboKey'>[];
    favoriteId?: string;
    comboFavorites?: Readonly<Record<string, string>>;
    jobs: readonly Pick<QueueJobView, 'status'>[];
    excluded: boolean;
  },
): SceneFilterState {
  const hasResults = options.records.length > 0;
  const hasFavorite = Boolean(
    effectiveFavoriteId(emotion, options.records, options.favoriteId, options.comboFavorites),
  );
  const failed = options.jobs.at(-1)?.status === 'failed';
  const included = !options.excluded && hasScenePrompt(emotion);
  return { hasResults, hasFavorite, failed, included };
}

export function sceneProgress(
  emotions: readonly Emotion[],
  recordsByEmotion: ReadonlyMap<string, readonly Pick<GenerationSummary, 'id' | 'comboKey'>[]>,
  favorites: Readonly<Record<string, string>>,
  comboFavorites?: Readonly<Record<string, Readonly<Record<string, string>>>>,
): { total: number; withResults: number; withFavorite: number } {
  let withResults = 0;
  let withFavorite = 0;
  for (const emotion of emotions) {
    const list = recordsByEmotion.get(emotion.id);
    if (!list?.length) continue;
    withResults += 1;
    if (effectiveFavoriteId(emotion, list, favorites[emotion.id], comboFavorites?.[emotion.id]))
      withFavorite += 1;
  }
  return { total: emotions.length, withResults, withFavorite };
}

/** 씬 상세의 이전·다음 순서. 지금 씬이 검색·필터에서 빠졌으면 모든 씬을 따른다. */
export function sceneOrder(
  emotions: Emotion[],
  query: string,
  currentId: string,
  filter: SceneFilter = 'all',
  stateOf?: (emotion: Emotion) => SceneFilterState,
): Emotion[] {
  const found = emotions.filter(
    (emotion) =>
      matchesScene(emotion, query) &&
      (filter === 'all' || !stateOf || matchesSceneFilter(filter, stateOf(emotion))),
  );
  return found.some((emotion) => emotion.id === currentId) ? found : emotions;
}
