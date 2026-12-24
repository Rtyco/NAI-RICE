import type { GenerationSummary } from '../core/domain/types';
import { confirmWithSkip } from './components/confirmWithSkip';
import { confirmDialog, openDialog } from './components/dialogStack';
import { DirectorToolDialog } from './components/DirectorToolDialog';
import { Img2ImgDialog } from './components/Img2ImgDialog';
import { LineFixDialog } from './components/LineFixDialog';
import { ResultsExportDialog } from './components/ResultsExportDialog';
import { SceneSetDialog } from './components/SceneSetDialog';
import { FREE_PROJECT_ID } from '../core/model/defaults';
import { activeFavoriteIds, cleanupTargets, keptCoverIds } from '../core/model/resultCleanup';
import { libraryApi } from './desktop';
import { deleteGenerations, emotionRecords, run, toast, useStore } from './store';
import { patchSettings } from './views/settings/patchSettings';

export function favoriteIds(projectId: string): Set<string> {
  const state = useStore.getState();
  const library = state.library;
  if (projectId === FREE_PROJECT_ID) return new Set(library?.freeGeneration.favorites ?? []);
  const project = library?.projects.find((item) => item.id === projectId);
  if (!project) return new Set();
  const setEmotions = library?.emotionSets.find(
    (item) => item.id === project.emotionSetId,
  )?.emotions;
  return activeFavoriteIds(project, state.generations[projectId] ?? [], setEmotions);
}

/** 썸네일과 진단 캔버스도 함께 휴지통으로 보낸다. */
export async function deleteResults(
  projectId: string,
  records: GenerationSummary[],
): Promise<boolean> {
  if (!records.length) return false;
  const favorites = favoriteIds(projectId);
  const pickedFavorites = records.filter((record) => favorites.has(record.id)).length;
  const ask = useStore.getState().library?.settings.confirmResultDelete ?? true;
  const ok =
    !ask ||
    (await confirmWithSkip(
      {
        title: records.length === 1 ? '생성 결과 삭제' : `생성 결과 ${records.length}장 삭제`,
        message: (
          <p>
            {records.length === 1 ? '이 결과' : `결과 ${records.length}장`}의 이미지와 전체 캔버스를
            Windows 휴지통으로 이동합니다.
            {pickedFavorites > 0 &&
              (projectId === FREE_PROJECT_ID
                ? ` 즐겨찾기 이미지 ${pickedFavorites}장이 포함되어 있습니다.`
                : ` 대표 이미지 ${pickedFavorites}장이 포함되어 있어 해당 씬의 대표 지정이 풀립니다.`)}
          </p>
        ),
        confirmLabel: '삭제',
        danger: true,
      },
      () => patchSettings((current) => ({ ...current, confirmResultDelete: false })),
    ));
  if (!ok) return false;
  await run('결과를 삭제하는 중', () =>
    deleteGenerations(
      projectId,
      records.map((record) => record.id),
    ),
  );
  return true;
}

/** 지웠으면 다음(없으면 이전) 결과를 보여 준다. */
export async function deleteShownResult(
  projectId: string,
  records: GenerationSummary[],
  record: GenerationSummary,
  show: (id: string) => void,
): Promise<void> {
  const position = records.findIndex((item) => item.id === record.id);
  const neighbor = records[position + 1] ?? records[position - 1];
  if ((await deleteResults(projectId, [record])) && neighbor) show(neighbor.id);
}

/** 씬과 대표 이미지(없으면 최신 1장)는 남긴다. */
export async function clearEmotionResults(
  projectId: string,
  emotions: Array<{ id: string; name: string }>,
): Promise<boolean> {
  const state = useStore.getState();
  const all = state.generations[projectId];
  const project = state.library?.projects.find((item) => item.id === projectId);
  const setEmotions = state.library?.emotionSets.find(
    (item) => item.id === project?.emotionSetId,
  )?.emotions;
  const records = emotions.flatMap((emotion) => emotionRecords(all, emotion.id));
  const kept = keptCoverIds(
    records,
    project?.favorites ?? {},
    project?.comboFavorites,
    setEmotions,
  );
  const targets = records.filter((record) => !kept.has(record.id));
  const keptCount = records.length - targets.length;
  if (!targets.length) {
    toast(
      keptCount
        ? '대표 이미지(없으면 최신)를 제외하면 삭제할 결과가 없습니다.'
        : '삭제할 결과가 없습니다.',
    );
    return false;
  }
  const names = emotions.slice(0, 6).map((emotion) => emotion.name);
  const ok = await confirmDialog({
    title: '결과만 삭제',
    message: (
      <p>
        {names.join(', ')}
        {emotions.length > names.length ? ` 외 ${emotions.length - names.length}개` : ''} 씬의 결과{' '}
        {targets.length}장을 Windows 휴지통으로 이동합니다(전체 캔버스 포함). 씬은 그대로 둡니다.
        {keptCount > 0 && ` 대표 이미지(없으면 최신) ${keptCount}장은 남깁니다.`}
      </p>
    ),
    confirmLabel: '삭제',
    danger: true,
  });
  if (!ok) return false;
  await run('결과를 삭제하는 중', () =>
    deleteGenerations(
      projectId,
      targets.map((record) => record.id),
    ),
  );
  return true;
}

/** 작업 전체에서 씬별 대표 이미지(없으면 최신 1장)를 제외한 결과를 모두 휴지통으로 보낸다. */
export async function clearProjectResults(projectId: string): Promise<boolean> {
  const state = useStore.getState();
  const project = state.library?.projects.find((item) => item.id === projectId);
  if (!project) return false;
  const setEmotions = state.library?.emotionSets.find(
    (item) => item.id === project.emotionSetId,
  )?.emotions;
  const records = state.generations[projectId] ?? (await libraryApi().listGenerations(projectId));
  const targets = cleanupTargets(records, project, undefined, setEmotions);
  const keptCount = records.length - targets.length;
  if (!targets.length) {
    toast(
      keptCount
        ? '대표 이미지(없으면 최신)를 제외하면 삭제할 결과가 없습니다.'
        : '삭제할 결과가 없습니다.',
    );
    return false;
  }
  const ok = await confirmDialog({
    title: '대표 외 결과 삭제',
    message: (
      <p>
        이 작업의 대표 이미지(없으면 최신) {keptCount}장을 제외한 결과 {targets.length}장을 Windows
        휴지통으로 이동합니다(전체 캔버스 포함).
      </p>
    ),
    confirmLabel: '삭제',
    danger: true,
  });
  if (!ok) return false;
  await run('결과를 삭제하는 중', () =>
    deleteGenerations(
      projectId,
      targets.map((record) => record.id),
    ),
  );
  toast(`결과 ${targets.length}장을 휴지통으로 이동했습니다.`);
  return true;
}

export function openImg2ImgDialog(projectId: string, records: GenerationSummary[]): void {
  if (!records.length) return;
  void openDialog((close) => (
    <Img2ImgDialog projectId={projectId} records={records} close={close} />
  ));
}

export function openLineFixDialog(projectId: string, records: GenerationSummary[]): void {
  if (!records.length) return;
  void openDialog((close) => (
    <LineFixDialog projectId={projectId} records={records} close={close} />
  ));
}

export function openDirectorToolDialog(projectId: string, records: GenerationSummary[]): void {
  if (!records.length) return;
  // 작업 결과 한 장이면 씬 세트 만들기 창으로 넘어갈 수 있다.
  const sceneSet =
    projectId !== FREE_PROJECT_ID && records.length === 1
      ? () => openSceneSetDialog(projectId, records[0])
      : undefined;
  void openDialog((close) => (
    <DirectorToolDialog
      projectId={projectId}
      records={records}
      onSceneSet={sceneSet}
      close={close}
    />
  ));
}

export function openSceneSetDialog(projectId: string, record: GenerationSummary): void {
  void openDialog((close) => (
    <SceneSetDialog projectId={projectId} record={record} close={close} />
  ));
}

export function openResultsExportDialog(
  projectId: string,
  records: GenerationSummary[],
  initialSelectedIds?: string[],
): void {
  if (!records.length) return;
  const library = useStore.getState().library;
  const project =
    projectId === FREE_PROJECT_ID
      ? undefined
      : library?.projects.find((item) => item.id === projectId);
  const exportName = project?.name ?? '자유 생성';
  const title =
    projectId === FREE_PROJECT_ID
      ? '자유 생성 이미지 내보내기'
      : `선택한 이미지 내보내기 · ${exportName}`;
  const favorites = favoriteIds(projectId);
  void openDialog((close) => (
    <ResultsExportDialog
      projectId={projectId}
      title={title}
      exportName={exportName}
      records={records}
      favoriteIds={favorites}
      initialSelectedIds={initialSelectedIds}
      close={close}
    />
  ));
}
