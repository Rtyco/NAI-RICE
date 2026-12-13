import type { Emotion, GenerationSummary, QueueJobView } from '../core/domain/types';
import { hasScenePrompt } from '../core/model/defaults';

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

export function sceneStateFor(
  emotion: Emotion,
  options: {
    records: readonly Pick<GenerationSummary, 'id'>[];
    favoriteId?: string;
    jobs: readonly Pick<QueueJobView, 'status'>[];
    excluded: boolean;
  },
): SceneFilterState {
  const hasResults = options.records.length > 0;
  const hasFavorite = Boolean(
    options.favoriteId && options.records.some((record) => record.id === options.favoriteId),
  );
  const failed = options.jobs.at(-1)?.status === 'failed';
  const included = !options.excluded && hasScenePrompt(emotion);
  return { hasResults, hasFavorite, failed, included };
}

export function sceneProgress(
  emotions: readonly Emotion[],
  recordsByEmotion: ReadonlyMap<string, readonly Pick<GenerationSummary, 'id'>[]>,
  favorites: Readonly<Record<string, string>>,
): { total: number; withResults: number; withFavorite: number } {
  let withResults = 0;
  let withFavorite = 0;
  for (const emotion of emotions) {
    const list = recordsByEmotion.get(emotion.id);
    if (!list?.length) continue;
    withResults += 1;
    const favoriteId = favorites[emotion.id];
    if (favoriteId && list.some((record) => record.id === favoriteId)) withFavorite += 1;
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
