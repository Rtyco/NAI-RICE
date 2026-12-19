import { useMemo } from 'react';
import type { Emotion, GenerationSummary, QueueJobView } from '../core/domain/types';
import { sceneFilterLabel, sceneOrder, sceneStateFor } from './sceneSearch';
import { sceneFilterOf, sceneQueryOf, useStore } from './store';

export function useSceneOrder(projectId: string, emotions: Emotion[], currentId: string) {
  const query = useStore(sceneQueryOf(projectId)).trim();
  const filter = useStore(sceneFilterOf(projectId));
  const project = useStore((state) =>
    state.library?.projects.find((item) => item.id === projectId),
  );
  const records = useStore((state) => state.generations[projectId]);
  const jobs = useStore((state) => state.queue.jobs);

  const order = useMemo(() => {
    if (filter === 'all') return sceneOrder(emotions, query, currentId);
    const recordsByEmotion = new Map<string, GenerationSummary[]>();
    for (const record of records ?? []) {
      if (!record.emotionId) continue;
      const list = recordsByEmotion.get(record.emotionId);
      if (list) list.push(record);
      else recordsByEmotion.set(record.emotionId, [record]);
    }
    const jobsByEmotion = new Map<string, QueueJobView[]>();
    for (const job of jobs) {
      if (job.projectId !== projectId || !job.emotionId) continue;
      const list = jobsByEmotion.get(job.emotionId);
      if (list) list.push(job);
      else jobsByEmotion.set(job.emotionId, [job]);
    }
    const excluded = new Set(project?.excludedEmotionIds ?? []);
    const favorites = project?.favorites ?? {};
    const comboFavorites = project?.comboFavorites;
    return sceneOrder(emotions, query, currentId, filter, (emotion) =>
      sceneStateFor(emotion, {
        records: recordsByEmotion.get(emotion.id) ?? [],
        favoriteId: favorites[emotion.id],
        comboFavorites: comboFavorites?.[emotion.id],
        jobs: jobsByEmotion.get(emotion.id) ?? [],
        excluded: excluded.has(emotion.id),
      }),
    );
  }, [currentId, emotions, filter, jobs, project, projectId, query, records]);

  const index = order.findIndex((emotion) => emotion.id === currentId);
  const parts = [
    query && `검색 「${query}」`,
    filter !== 'all' && `필터 「${sceneFilterLabel(filter)}」`,
  ].filter(Boolean);
  return {
    order,
    previous: order[index - 1],
    next: order[index + 1],
    title: parts.length && order !== emotions ? `씬 목록 (${parts.join(' · ')})` : '씬 목록',
  };
}
