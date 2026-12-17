import { useEffect, useMemo, useState } from 'react';
import type { Emotion, GenerationRecord, GenerationSummary } from '../../core/domain/types';
import { isActive } from '../../core/jobs/JobLifecycle';
import { hasScenePrompt, img2imgMissing, type ResolvedProject } from '../../core/model/defaults';
import {
  comboCount,
  findCombo,
  recordedScenePrompts,
  sameScenePrompts,
} from '../../core/model/sceneCombos';
import { autoLineFixOn } from '../../core/model/lineFix';
import { autoRefineCount, generateCountLabel } from '../../core/model/refine';
import { keptCoverIds } from '../../core/model/resultCleanup';
import { supportsInpaint } from '../../core/providers/NaiModels';
import { generateEmotions, generateSceneImg2Img, type GenerateOptions } from '../actions';
import { Filmstrip } from '../components/Filmstrip';
import { PaletteButton } from '../components/FloatingPalette';
import { SidePanelLayout } from '../components/SidePanel';
import { ResultBar } from '../components/ResultActions';
import { ResultGrid } from '../components/ResultGrid';
import { CompareStage } from '../components/CompareStage';
import { useCompare } from '../components/useCompare';
import { showResultMenu, type ResultAction } from '../components/resultMenu';
import { useResultBrowser } from '../components/useResultBrowser';
import { useResultGrid } from '../components/useResultGrid';
import { Menu } from '../components/ui';
import { deleteEmotion, duplicateEmotionIn, patchEmotion } from '../emotionOps';
import { clearEmotionResults, openDirectorToolDialog } from '../generationOps';
import { sendToFreeImg2Img, sendToSceneImg2Img, type ImageTarget } from '../freeImageOps';
import {
  emotionRecords,
  openEmotion,
  projectMedia,
  referenceMedia,
  run,
  toast,
  updateProject,
  useStore,
} from '../store';
import { commonResultActions } from '../resultActions';
import { topBarShownOf, useLayout } from '../layout';
import { fileApi, libraryApi } from '../desktop';
import { useSceneOrder } from '../useSceneOrder';
import { isTypingTarget, useShortcut } from '../useShortcut';
import { ScenePicker } from '../components/ScenePicker';
import { DetailSidePanel } from './detail/DetailSidePanel';
import { FreeSourceStage, InpaintModelBanner, ResultStage } from './free/FreeSourceStage';
import { FreeStageTabs, type FreeStage } from './free/FreeStageTabs';

export function EmotionDetail({
  resolved,
  emotion,
}: {
  resolved: ResolvedProject;
  emotion: Emotion;
}) {
  const { project } = resolved;
  const set = resolved.emotionSet!;
  const exportQuality = useStore((state) => state.library!.settings.export.quality);
  const lineFixCount = useStore((state) => state.library!.settings.lineFix.count);
  const allRecords = useStore((state) => state.generations[project.id]);
  const queue = useStore((state) => state.queue);
  const records = useMemo(() => emotionRecords(allRecords, emotion.id), [allRecords, emotion.id]);
  const [variants, setVariants] = useState(resolved.preset?.generation.variantsPerEmotion ?? 1);
  const topShown = useLayout(topBarShownOf);
  const favoriteId = project.favorites[emotion.id];
  const hasSlots = Boolean(emotion.slots?.length);
  const comboFavorites = project.comboFavorites?.[emotion.id];
  const comboFavoriteIds = useMemo(
    () => new Set(Object.values(comboFavorites ?? {})),
    [comboFavorites],
  );
  const saveAs = (record: GenerationSummary) =>
    void run('이미지를 저장하는 중', async () => {
      const saved = await fileApi().saveImageAs(project.id, record.id, emotion.name, exportQuality);
      if (saved) toast(`저장했습니다: ${saved}`);
    });

  const img2img = project.sceneImg2Img?.[emotion.id];
  const img2imgOn = Boolean(img2img?.on);
  const image = img2imgOn ? img2img?.image : undefined;
  const inpainting = img2imgOn && Boolean(img2img?.inpaint);
  const img2imgTarget = useMemo<ImageTarget>(
    () => ({ kind: 'scene', projectId: project.id, emotionId: emotion.id }),
    [project.id, emotion.id],
  );
  const [stage, setStage] = useState<FreeStage>('source');
  const drawing = img2imgOn && stage === 'draw';
  const showSource = Boolean(image) && stage === 'source';
  const { showGrid, toggleGrid } = useResultGrid({
    scope: 'detail',
    hasRecords: records.length > 0,
    visible: !showSource && !drawing,
    shortcutEnabled: !drawing,
    onShowResult: () => setStage('result'),
  });

  const browser = useResultBrowser(project.id, records, {
    preferredId: favoriteId,
    saveAs,
    onNewResult: () => setStage('result'),
    onRequested: () => setStage('result'),
    canDeleteShown: !showSource && !drawing,
  });
  const { selected, setSelectedId, picking } = browser;
  const { order, previous, next, title } = useSceneOrder(project.id, set.emotions, emotion.id);
  const sceneJobs = queue.jobs.filter(
    (job) => job.projectId === project.id && job.emotionId === emotion.id,
  );
  const pending = sceneJobs.filter((job) => isActive(job.status)).length;
  const running = sceneJobs.filter((job) => job.status === 'generating').map((job) => job.id);

  const pickedCount = picking.selected.size;

  const [selectedRecord, setSelectedRecord] = useState<GenerationRecord>();
  const selectedId = selected?.id;
  useEffect(() => {
    if (!selectedId) return;
    let current = true;
    libraryApi()
      .getGeneration(project.id, selectedId)
      .then(
        (record) => current && setSelectedRecord(record),
        () => undefined,
      );
    return () => {
      current = false;
    };
  }, [project.id, selectedId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      // 여러 장을 고른 동안의 Esc는 useBoxSelection이 처리한다.
      if (event.key === 'Escape' && !pickedCount) {
        if (compare.active) compare.close();
        else openEmotion(undefined);
      }
      const plain = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
      const dialogOpen = Boolean(document.querySelector('.modal-backdrop'));
      if (plain && event.key.toLowerCase() === 'f' && selected && !dialogOpen)
        toggleFavorite(selected);
      if (event.key === 'PageDown' && next) openEmotion(next.id);
      if (event.key === 'PageUp' && previous) openEmotion(previous.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const inpaintModelMissing =
    inpainting && resolved.preset && !supportsInpaint(resolved.preset.generation.model);
  const canGenerate =
    hasScenePrompt(emotion) &&
    (img2imgOn
      ? !img2imgMissing(resolved.missing).length && Boolean(image) && !inpaintModelMissing
      : !resolved.missing.length);
  const generateWith = (options: GenerateOptions) =>
    void (img2imgOn
      ? generateSceneImg2Img(project.id, emotion.id, options)
      : generateEmotions(project.id, [emotion.id], options));
  const generate = () => generateWith({ variants });
  useShortcut('Ctrl+Enter', generate, canGenerate, { inFields: true });
  const images = variants * comboCount(emotion);
  const imagesLabel = generateCountLabel(
    images,
    autoRefineCount(images, project, resolved.preset, resolved.reference),
    autoLineFixOn(project) ? images * lineFixCount : 0,
  );

  const setSceneFavorite = (generationId?: string) =>
    updateProject(project.id, (current) => {
      const favorites = { ...current.favorites };
      if (generationId) favorites[emotion.id] = generationId;
      else delete favorites[emotion.id];
      return { ...current, favorites };
    });

  const isComboFavorite = (record: GenerationSummary) =>
    Boolean(record.comboKey && comboFavorites?.[record.comboKey] === record.id);

  const toggleFavorite = (record: GenerationSummary) => {
    if (!hasSlots || !record.comboKey) {
      setSceneFavorite(favoriteId === record.id ? undefined : record.id);
      return;
    }
    const comboKey = record.comboKey;
    updateProject(project.id, (current) => {
      const nextAll = { ...(current.comboFavorites ?? {}) };
      const nextEmotion = { ...(nextAll[emotion.id] ?? {}) };
      const favorites = { ...current.favorites };
      const removing = nextEmotion[comboKey] === record.id;
      if (removing) {
        delete nextEmotion[comboKey];
        if (favorites[emotion.id] === record.id) delete favorites[emotion.id];
      } else {
        nextEmotion[comboKey] = record.id;
        // 씬 전체 대표가 비어 있을 때만 씬 카드 대표로도 함께 지정한다.
        if (!favorites[emotion.id]) favorites[emotion.id] = record.id;
      }
      if (Object.keys(nextEmotion).length) nextAll[emotion.id] = nextEmotion;
      else delete nextAll[emotion.id];
      return {
        ...current,
        favorites,
        comboFavorites: Object.keys(nextAll).length ? nextAll : undefined,
      };
    });
  };

  const referenceSrc =
    resolved.reference?.image &&
    referenceMedia(
      resolved.reference.id,
      resolved.reference.image.originalFile,
      resolved.reference.updatedAt,
    );
  const allFavoriteIds = useMemo(() => {
    const ids = new Set(comboFavoriteIds);
    if (favoriteId) ids.add(favoriteId);
    return ids;
  }, [comboFavoriteIds, favoriteId]);

  const compare = useCompare({
    projectId: project.id,
    scopeKey: emotion.id,
    selected,
    records,
    pickedIds: picking.selected,
    favoriteId,
    favoriteIds: allFavoriteIds,
    favoriteLabel: '대표',
    referenceSrc,
    referenceLabel: resolved.reference?.name
      ? `참고 · ${resolved.reference.name}`
      : '인페인트 참고 이미지',
    enabled: !showSource && !drawing,
    onEnter: () => {
      setStage('result');
      if (showGrid) toggleGrid();
    },
    onSelectRecord: setSelectedId,
    isFavorite: (record) =>
      hasSlots && record.comboKey ? isComboFavorite(record) : favoriteId === record.id,
    onToggleFavorite: toggleFavorite,
  });

  const resultActions = (record: GenerationSummary): ResultAction[] => {
    const common = commonResultActions(project.id, record, {
      records,
      saveAs,
      show: setSelectedId,
    });
    const comboScoped = hasSlots && Boolean(record.comboKey);
    const activeFavorite = comboScoped ? isComboFavorite(record) : favoriteId === record.id;
    const favoriteLabel = comboScoped
      ? activeFavorite
        ? '조합 대표 해제'
        : '조합 대표로 지정'
      : activeFavorite
        ? '대표 해제'
        : '대표로 지정';
    return [
      {
        label: favoriteLabel,
        title: `${favoriteLabel} (F)`,
        icon: 'star',
        group: 'main',
        accessKey: 'F',
        active: activeFavorite,
        onSelect: () => toggleFavorite(record),
      },
      ...(comboScoped && favoriteId !== record.id
        ? [
            {
              label: '씬 대표로 지정',
              icon: 'star' as const,
              group: 'main' as const,
              menuOnly: true,
              onSelect: () => setSceneFavorite(record.id),
            },
          ]
        : []),
      ...(compare.available
        ? [
            {
              label: '비교 기준으로 고정',
              icon: 'tack' as const,
              group: 'main' as const,
              menuOnly: true,
              onSelect: () => compare.pinRecord(record.id),
            },
          ]
        : []),
      ...(selected && record.id !== selected.id
        ? [
            {
              label: '현재 결과와 비교',
              icon: 'compare' as const,
              group: 'main' as const,
              menuOnly: true,
              onSelect: () => compare.compareWith({ kind: 'record', id: record.id }),
            },
          ]
        : []),
      {
        label: '이 seed로 다시',
        icon: 'refresh',
        group: 'main',
        accessKey: 'G',
        title: '현재 프롬프트와 이 결과의 seed로 다시 생성',
        disabled: record.comboKey !== undefined && !findCombo(emotion, record.comboKey),
        onSelect: () => generateWith({ seed: record.seed, variants: 1, comboKey: record.comboKey }),
      },
      {
        label: '프롬프트 복원',
        icon: 'undo',
        group: 'main',
        accessKey: 'P',
        keepLabel: true,
        fold: 6,
        // 고른 후보 내용은 요약에 없어, 보고 있는 결과만 미리 받아 비교한다.
        disabled:
          selectedRecord?.id === record.id &&
          sameScenePrompts(emotion, recordedScenePrompts(emotion, selectedRecord)),
        onSelect: () =>
          void run('프롬프트를 복원하는 중', async () => {
            const full = await libraryApi().getGeneration(project.id, record.id);
            patchEmotion(set.id, emotion.id, recordedScenePrompts(emotion, full));
          }),
      },
      common.refine,
      common.lineFix,
      {
        label: '디렉터 툴',
        icon: 'wand',
        group: 'send',
        accessKey: 'T',
        keepLabel: true,
        fold: 4,
        onSelect: () => openDirectorToolDialog(project.id, [record]),
      },
      {
        label: '이 결과로 i2i',
        icon: 'i2i',
        group: 'send',
        accessKey: 'I',
        keepLabel: true,
        fold: 7,
        onSelect: () =>
          void sendToSceneImg2Img(project.id, emotion.id, record).then(() => setStage('source')),
      },
      {
        label: '자유 생성으로 보내기',
        icon: 'sparkle',
        group: 'send',
        accessKey: 'S',
        keepLabel: true,
        fold: 1,
        onSelect: () => void sendToFreeImg2Img(project.id, record),
      },
      common.makeReference,
      ...common.aid,
      ...common.file,
    ];
  };

  const sidePanel = (
    <DetailSidePanel
      resolved={resolved}
      emotion={emotion}
      img2img={img2img}
      img2imgTarget={img2imgTarget}
      variants={variants}
      setVariants={setVariants}
      imagesLabel={imagesLabel}
      canGenerate={canGenerate}
      generate={generate}
    />
  );

  const resultStage = (
    <ResultStage
      src={selected && projectMedia(project.id, selected.file)}
      alt={emotion.name}
      filmstrip={records.length > 0}
      labelled={Boolean(image)}
      running={running}
      pending={pending}
      onGrid={() => {
        compare.close();
        toggleGrid();
      }}
      onCompare={compare.available ? compare.toggle : undefined}
      onContextMenu={selected && ((event) => showResultMenu(event, resultActions(selected)))}
    />
  );

  return (
    <div className="emotion-detail">
      {inpaintModelMissing && <InpaintModelBanner model={resolved.preset!.generation.model} />}
      <div className={`detail-nav ${topShown ? '' : 'top-hidden'}`}>
        <button onClick={() => openEmotion(undefined)}>← 갤러리</button>
        {/* 결과 막대의 결과 삭제와 헷갈리지 않게 메뉴 안에 둔다. */}
        <Menu
          label="씬 ⋯"
          align="left"
          items={[
            {
              label: '씬 복제',
              onSelect: () => {
                const copy = duplicateEmotionIn(set.id, emotion.id);
                if (copy) openEmotion(copy);
              },
            },
            'divider',
            {
              label: '결과만 삭제',
              disabled: !records.length,
              onSelect: () => void clearEmotionResults(project.id, [emotion]),
            },
            {
              label: '씬 삭제',
              danger: true,
              onSelect: () => void deleteEmotion(set.id, emotion, project.id),
            },
          ]}
        />
        <div className="header-spacer" />
        <button
          disabled={!previous}
          onClick={() => previous && openEmotion(previous.id)}
          title="PageUp"
        >
          ‹ {previous?.name ?? '이전'}
        </button>
        <ScenePicker emotions={order} current={emotion.id} title={title} />
        <button disabled={!next} onClick={() => next && openEmotion(next.id)} title="PageDown">
          {next?.name ?? '다음'} ›
        </button>
      </div>

      <SidePanelLayout
        className="detail-body"
        panelClassName="detail-side"
        panel={sidePanel}
        palette={
          <PaletteButton
            className="generate-button"
            icon="play"
            label={`이 씬 ${imagesLabel}`}
            badge={images}
            disabled={!canGenerate}
            onClick={generate}
          />
        }
      >
        <section className="detail-stage">
          {img2imgOn && (
            <FreeStageTabs
              stage={stage}
              onStage={setStage}
              hasImage={Boolean(image)}
              source={{
                label: inpainting ? '마스크 칠하기' : 'i2i 이미지',
                icon: inpainting ? 'brush' : 'i2i',
              }}
              drawable
            />
          )}
          {compare.active && compare.left && compare.right ? (
            <CompareStage
              left={compare.left}
              right={compare.right}
              targetValue={compare.targetValue}
              targetOptions={compare.targetOptions}
              onTargetChange={compare.onTargetChange}
              pinned={compare.pinned}
              onTogglePin={compare.onTogglePin}
              pinnedFavorite={compare.pinnedFavorite}
              favoritePinTitle={compare.favoritePinTitle}
              onPinFavorite={compare.onPinFavorite}
              onSwap={compare.onSwap}
              onClose={compare.close}
              onGrid={() => {
                compare.close();
                toggleGrid();
              }}
              filmstrip={records.length > 0}
            />
          ) : showGrid ? (
            <ResultGrid
              projectId={project.id}
              records={records}
              browser={browser}
              menu={resultActions}
              favoriteId={favoriteId}
              comboFavoriteIds={comboFavoriteIds}
              running={running}
              pending={pending}
              onSingle={toggleGrid}
              onCompare={compare.available ? compare.toggle : undefined}
            />
          ) : (
            <FreeSourceStage
              target={img2imgTarget}
              image={image}
              drawing={drawing}
              showSource={showSource}
              inpainting={inpainting}
              sourceLabel="i2i 이미지"
              filmstrip={records.length > 0}
              preset={resolved.preset}
              result={resultStage}
            />
          )}
          {!showSource && !drawing && selected && (
            <ResultBar projectId={project.id} record={selected} actions={resultActions(selected)} />
          )}
          <Filmstrip
            projectId={project.id}
            records={records}
            browser={browser}
            menu={resultActions}
            favoriteId={favoriteId}
            comboFavoriteIds={comboFavoriteIds}
            strip={!showGrid}
            onOpen={() => setStage('result')}
            tools={
              <>
                <div className="header-spacer" />
                <button
                  className="link-button"
                  onClick={() => {
                    const kept = keptCoverIds(records, project.favorites, project.comboFavorites);
                    picking.selectAll(
                      records.filter((record) => !kept.has(record.id)).map((record) => record.id),
                    );
                  }}
                >
                  {(favoriteId && records.some((record) => record.id === favoriteId)) ||
                  records.some((record) => comboFavoriteIds.has(record.id))
                    ? '대표 제외 모두 선택'
                    : '최신 제외 모두 선택'}
                </button>
              </>
            }
          />
        </section>
      </SidePanelLayout>
    </div>
  );
}
