import type { Emotion, EmotionSet, GenerationSummary } from '../core/domain/types';
import { isActive } from '../core/jobs/JobLifecycle';
import { generationKindFor, hasScenePrompt, projectsUsing } from '../core/model/defaults';
import {
  addEmotion,
  duplicateEmotion,
  moveEmotion,
  patchItem,
  removeEmotion,
  setEmotionsExcluded,
  updateEmotion,
} from '../core/model/mutations';
import { confirmDialog, promptDialog } from './components/dialogStack';
import type { MenuItem } from './components/contextMenuStore';
import { generateEmotions } from './actions';
import {
  coverRecord,
  deleteGenerations,
  emotionRecords,
  openEmotion,
  run,
  toast,
  updateLibrary,
  updateProject,
  useStore,
} from './store';
import { appCapabilities, libraryApi } from './desktop';
import {
  forgetSceneImages,
  makeAidFromRecord,
  makeReferenceFromRecord,
  sendToFreeImg2Img,
  sendToSceneImg2Img,
} from './freeImageOps';
import {
  clearEmotionResults,
  openDirectorToolDialog,
  openImg2ImgDialog,
  openLineFixDialog,
  openSceneSetDialog,
} from './generationOps';

export function updateEmotionSet(id: string, recipe: (set: EmotionSet) => EmotionSet): void {
  updateLibrary((library) => patchItem(library, 'emotionSets', id, recipe));
}

export function patchEmotion(
  setId: string,
  emotionId: string,
  patch: Partial<Omit<Emotion, 'id'>>,
): void {
  updateEmotionSet(setId, (set) => updateEmotion(set, emotionId, patch));
}

export function addEmotionTo(setId: string): string | undefined {
  updateEmotionSet(setId, (set) => addEmotion(set));
  return useStore
    .getState()
    .library?.emotionSets.find((set) => set.id === setId)
    ?.emotions.at(-1)?.id;
}

export async function renameEmotion(setId: string, emotion: Emotion): Promise<void> {
  const name = await promptDialog({
    title: '씬 이름 바꾸기',
    label: '이름',
    initial: emotion.name,
    confirmLabel: '변경',
  });
  if (name) patchEmotion(setId, emotion.id, { name });
}

export function duplicateEmotionIn(setId: string, emotionId: string): string | undefined {
  let copyId: string | undefined;
  updateEmotionSet(setId, (set) => {
    const result = duplicateEmotion(set, emotionId);
    copyId = result.copy?.id;
    return result.set;
  });
  return copyId;
}

function sharedNotice(setId: string, projectId?: string): string {
  const library = useStore.getState().library!;
  const others = projectsUsing(library, 'emotionSet', setId).filter(
    (project) => project.id !== projectId,
  );
  return others.length
    ? ` 이 씬 모음은 다른 작업 ${others.length}개(${others.map((p) => p.name).join(', ')})에서도 쓰입니다.`
    : '';
}

/** 작업 화면에서 부르면 그 작업의 결과도 지운다. */
export async function deleteEmotion(
  setId: string,
  emotion: Emotion,
  projectId?: string,
): Promise<boolean> {
  const records = projectId
    ? emotionRecords(useStore.getState().generations[projectId], emotion.id)
    : [];
  const ok = await confirmDialog({
    title: '씬 삭제',
    message: (
      <p>
        <b>{emotion.name}</b> 씬을 삭제합니다.
        {records.length ? ` 이 작업의 생성 결과 ${records.length}장도 함께 삭제됩니다.` : ''}
        {sharedNotice(setId, projectId)}
      </p>
    ),
    confirmLabel: '삭제',
    danger: true,
  });
  if (!ok) return false;
  const before = useStore.getState().library!;
  const hasSceneImage = before.projects.some((project) =>
    Boolean(project.sceneImg2Img?.[emotion.id]?.image),
  );
  const canUndo = records.length === 0 && !hasSceneImage;
  await run('씬을 삭제하는 중', async () => {
    if (projectId && records.length)
      await deleteGenerations(
        projectId,
        records.map((record) => record.id),
      );
    if (useStore.getState().detailEmotionId === emotion.id) openEmotion(undefined);
    updateEmotionSet(setId, (set) => removeEmotion(set, emotion.id));
    forgetSceneImages([emotion.id]);
  });
  if (canUndo) {
    toast(`「${emotion.name}」 씬을 삭제했습니다.`, 'info', {
      label: '실행 취소',
      onClick: () => updateLibrary(() => before),
    });
  }
  return true;
}

/** 작업 화면에서 부르면 그 작업의 결과도 지운다. */
export async function deleteEmotions(
  setId: string,
  emotions: Emotion[],
  projectId?: string,
): Promise<boolean> {
  if (!emotions.length) return false;
  if (emotions.length === 1) return deleteEmotion(setId, emotions[0], projectId);
  const generations = projectId ? useStore.getState().generations[projectId] : undefined;
  const records = emotions.flatMap((emotion) => emotionRecords(generations, emotion.id));
  const ok = await confirmDialog({
    title: `씬 ${emotions.length}개 삭제`,
    message: (
      <p>
        {emotions
          .slice(0, 6)
          .map((emotion) => emotion.name)
          .join(', ')}
        {emotions.length > 6 ? ` 외 ${emotions.length - 6}개` : ''} 씬을 삭제합니다.
        {records.length ? ` 이 작업의 생성 결과 ${records.length}장도 함께 삭제됩니다.` : ''}
        {sharedNotice(setId, projectId)}
      </p>
    ),
    confirmLabel: '삭제',
    danger: true,
  });
  if (!ok) return false;
  const ids = new Set(emotions.map((emotion) => emotion.id));
  const before = useStore.getState().library!;
  const hasSceneImage = before.projects.some((project) =>
    [...ids].some((id) => Boolean(project.sceneImg2Img?.[id]?.image)),
  );
  const canUndo = records.length === 0 && !hasSceneImage;
  await run('씬을 삭제하는 중', async () => {
    if (projectId && records.length)
      await deleteGenerations(
        projectId,
        records.map((record) => record.id),
      );
    const detail = useStore.getState().detailEmotionId;
    if (detail && ids.has(detail)) openEmotion(undefined);
    updateEmotionSet(setId, (set) => ({
      ...set,
      emotions: set.emotions.filter((emotion) => !ids.has(emotion.id)),
    }));
    forgetSceneImages(ids);
  });
  if (canUndo) {
    toast(`씬 ${emotions.length}개를 삭제했습니다.`, 'info', {
      label: '실행 취소',
      onClick: () => updateLibrary(() => before),
    });
  }
  return true;
}

export function emotionMenu(
  projectId: string,
  set: EmotionSet,
  emotion: Emotion,
  excluded: boolean,
): MenuItem[] {
  const records = emotionRecords(useStore.getState().generations[projectId], emotion.id);
  const withCover = (action: (cover: GenerationSummary) => void) => {
    const favorite = useStore.getState().library?.projects.find((item) => item.id === projectId)
      ?.favorites[emotion.id];
    const cover = coverRecord(records, favorite);
    if (cover) action(cover);
  };
  const canOpenFolders = appCapabilities().canOpenFolders;
  const folder: MenuItem[] = canOpenFolders
    ? [
        {
          label: '결과 폴더 열기',
          accessKey: 'E',
          onSelect: () =>
            void run('폴더를 여는 중', () =>
              records[0]
                ? libraryApi().showGeneration(projectId, records[0].id)
                : libraryApi().openInExplorer({
                    kind: 'emotion',
                    projectId,
                    emotionName: emotion.name,
                    method: generationKindFor(
                      useStore.getState().library?.projects.find((item) => item.id === projectId)
                        ?.mode ?? 'reference',
                    ),
                  }),
            ),
        },
      ]
    : [];
  const index = set.emotions.findIndex((item) => item.id === emotion.id);
  const touchReorder =
    appCapabilities().runtime === 'web' || window.matchMedia?.('(pointer: coarse)').matches;
  const reorder: MenuItem[] =
    touchReorder && set.emotions.length > 1 && index >= 0
      ? [
          {
            label: '앞으로 이동',
            disabled: index === 0,
            onSelect: () =>
              updateEmotionSet(set.id, (item) => moveEmotion(item, emotion.id, index - 1)),
          },
          {
            label: '뒤로 이동',
            disabled: index >= set.emotions.length - 1,
            onSelect: () =>
              updateEmotionSet(set.id, (item) => moveEmotion(item, emotion.id, index + 1)),
          },
        ]
      : [];
  const hasActiveQueue = useStore.getState().queue.jobs.some((job) => isActive(job.status));
  // 보기, 생성, 씬 고치기, 대표 이미지, 지우기 순
  return [
    { label: '열기', accessKey: 'O', onSelect: () => openEmotion(emotion.id) },
    ...folder,
    'divider',
    {
      label: '이 씬만 생성',
      accessKey: 'G',
      disabled: !hasScenePrompt(emotion),
      onSelect: () => void generateEmotions(projectId, [emotion.id]),
    },
    ...(hasActiveQueue
      ? [
          {
            label: '큐 맨 앞에 생성',
            accessKey: 'Q',
            disabled: !hasScenePrompt(emotion),
            onSelect: () => void generateEmotions(projectId, [emotion.id], { front: true }),
          },
        ]
      : []),
    {
      label: excluded ? '일괄 생성에 포함' : '일괄 생성에서 제외',
      accessKey: excluded ? 'B' : 'X',
      onSelect: () =>
        updateProject(projectId, (project) =>
          setEmotionsExcluded(project, [emotion.id], !excluded),
        ),
    },
    'divider',
    { label: '이름 바꾸기', accessKey: 'M', onSelect: () => void renameEmotion(set.id, emotion) },
    {
      label: '씬 복제',
      accessKey: 'U',
      hint: '같은 프롬프트로 하나 더',
      onSelect: () => {
        duplicateEmotionIn(set.id, emotion.id);
        toast(`${emotion.name}을(를) 복제했습니다.`);
      },
    },
    {
      label: '프롬프트 복사',
      accessKey: 'C',
      disabled: !emotion.prompt,
      onSelect: () =>
        void navigator.clipboard
          .writeText(emotion.prompt)
          .then(() => toast('씬 프롬프트를 클립보드에 복사했습니다.')),
    },
    ...reorder,
    'divider',
    { heading: records.length ? '대표 이미지 (없으면 최신)' : '대표 이미지 (결과 없음)' },
    {
      label: '다듬기',
      accessKey: 'R',
      disabled: !records.length,
      onSelect: () => withCover((cover) => openImg2ImgDialog(projectId, [cover])),
    },
    {
      label: '구분선 지우기',
      accessKey: 'L',
      disabled: !records.length,
      onSelect: () => withCover((cover) => openLineFixDialog(projectId, [cover])),
    },
    {
      label: '이 이미지로 i2i',
      accessKey: 'I',
      disabled: !records.length,
      onSelect: () => withCover((cover) => void sendToSceneImg2Img(projectId, emotion.id, cover)),
    },
    {
      label: '디렉터 툴',
      accessKey: 'T',
      hint: 'Emotion·배경 제거 등',
      disabled: !records.length,
      onSelect: () => withCover((cover) => openDirectorToolDialog(projectId, [cover])),
    },
    {
      label: '이 이미지로 씬 표정 만들기',
      accessKey: 'K',
      hint: 'Emotion 툴',
      disabled: !records.length,
      onSelect: () => withCover((cover) => openSceneSetDialog(projectId, cover)),
    },
    {
      label: '자유 생성으로 보내기',
      accessKey: 'S',
      disabled: !records.length,
      onSelect: () => withCover((cover) => void sendToFreeImg2Img(projectId, cover)),
    },
    {
      label: '인페인트 만들기',
      accessKey: 'N',
      disabled: !records.length,
      onSelect: () => withCover((cover) => void makeReferenceFromRecord(projectId, cover)),
    },
    {
      label: '캐릭터 레퍼런스로 보내기',
      accessKey: 'H',
      disabled: !records.length,
      onSelect: () =>
        withCover((cover) => void makeAidFromRecord('characterReferences', projectId, cover)),
    },
    {
      label: '바이브로 보내기',
      accessKey: 'V',
      disabled: !records.length,
      onSelect: () => withCover((cover) => void makeAidFromRecord('vibes', projectId, cover)),
    },
    'divider',
    {
      label: '결과만 삭제',
      accessKey: 'W',
      hint: '대표(없으면 최신) 남김',
      disabled: !records.length,
      onSelect: () => void clearEmotionResults(projectId, [emotion]),
    },
    {
      label: '씬 삭제',
      accessKey: 'D',
      danger: true,
      onSelect: () => void deleteEmotion(set.id, emotion, projectId),
    },
  ];
}

export function emotionsMenu(projectId: string, set: EmotionSet, emotions: Emotion[]): MenuItem[] {
  const state = useStore.getState();
  const project = state.library?.projects.find((item) => item.id === projectId);
  const generations = state.generations[projectId];
  const ids = emotions.map((emotion) => emotion.id);
  const ready = emotions.filter(hasScenePrompt).map((emotion) => emotion.id);
  const excluded = new Set(project?.excludedEmotionIds);
  const covers = emotions
    .map((emotion) =>
      coverRecord(emotionRecords(generations, emotion.id), project?.favorites[emotion.id]),
    )
    .filter((record): record is GenerationSummary => Boolean(record));
  const setExcluded = (exclude: boolean) =>
    updateProject(projectId, (current) => setEmotionsExcluded(current, ids, exclude));
  const hasActiveQueue = state.queue.jobs.some((job) => isActive(job.status));
  return [
    { heading: `선택한 씬 ${emotions.length}개` },
    {
      label: '선택한 씬 생성',
      accessKey: 'G',
      disabled: !ready.length,
      onSelect: () => void generateEmotions(projectId, ready),
    },
    ...(hasActiveQueue
      ? [
          {
            label: '선택한 씬 큐 맨 앞에 생성',
            accessKey: 'Q',
            disabled: !ready.length,
            onSelect: () => void generateEmotions(projectId, ready, { front: true }),
          },
        ]
      : []),
    {
      label: '일괄 생성에 포함',
      accessKey: 'B',
      disabled: ids.every((id) => !excluded.has(id)),
      onSelect: () => setExcluded(false),
    },
    {
      label: '일괄 생성에서 제외',
      accessKey: 'X',
      disabled: ids.every((id) => excluded.has(id)),
      onSelect: () => setExcluded(true),
    },
    'divider',
    {
      label: '씬 복제',
      accessKey: 'U',
      onSelect: () => {
        for (const id of ids) duplicateEmotionIn(set.id, id);
        toast(`씬 ${ids.length}개를 복제했습니다.`);
      },
    },
    'divider',
    {
      heading: covers.length
        ? `대표 이미지 ${covers.length}장 (없으면 최신)`
        : '대표 이미지 (결과 없음)',
    },
    {
      label: '다듬기',
      accessKey: 'R',
      disabled: !covers.length,
      onSelect: () => openImg2ImgDialog(projectId, covers),
    },
    {
      label: '구분선 지우기',
      accessKey: 'L',
      disabled: !covers.length,
      onSelect: () => openLineFixDialog(projectId, covers),
    },
    {
      label: '디렉터 툴',
      accessKey: 'T',
      hint: 'Emotion·배경 제거 등',
      disabled: !covers.length,
      onSelect: () => openDirectorToolDialog(projectId, covers),
    },
    'divider',
    {
      label: '결과만 삭제',
      accessKey: 'W',
      hint: '대표(없으면 최신) 남김',
      disabled: !covers.length,
      onSelect: () => void clearEmotionResults(projectId, emotions),
    },
    {
      label: '씬 삭제',
      accessKey: 'D',
      danger: true,
      onSelect: () => void deleteEmotions(set.id, emotions, projectId),
    },
  ];
}
