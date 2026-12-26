import { useMemo, useRef, useState } from 'react';
import type { GenerationSummary } from '../../core/domain/types';
import { isActive } from '../../core/jobs/JobLifecycle';
import {
  DEFAULT_GENERATION_SETTINGS,
  effectiveGenerationSettings,
  FREE_PROJECT_ID,
  projectAid,
} from '../../core/model/defaults';
import {
  freeAutoRefine,
  freeRefineSource,
  generateCountLabel,
  refineCostJob,
} from '../../core/model/refine';
import { DEFAULT_AUGMENT_SETTINGS } from '../../core/providers/NaiAugment';
import { estimateJobAnlas, generationCostWarnings } from '../../core/providers/NaiCost';
import { supportsInpaint } from '../../core/providers/NaiModels';
import { directorToolSize, generateFree, runFreeDirectorTool } from '../actions';
import { AccountMeter } from '../components/AccountMeter';
import { useHeaderFit } from '../components/useHeaderFit';
import { BgRemovalWarning, DirectorToolFields } from '../components/DirectorToolFields';
import { Filmstrip } from '../components/Filmstrip';
import { HistoryToggle } from '../components/HistoryPanel';
import { PaletteButton } from '../components/FloatingPalette';
import { SidePanelLayout, SidePanelToggle } from '../components/SidePanel';
import { PromptPanelToggle } from '../components/PromptPanel';
import { AutoRefineToggle } from '../components/RefineChip';
import { ResultBar } from '../components/ResultActions';
import { ResultGrid } from '../components/ResultGrid';
import { CompareStage } from '../components/CompareStage';
import { useCompare } from '../components/useCompare';
import { showResultMenu, type ResultAction } from '../components/resultMenu';
import { Icon } from '../components/Icon';
import { NumberField, Toggle } from '../components/ui';
import { useResultBrowser } from '../components/useResultBrowser';
import { useResultGrid } from '../components/useResultGrid';
import { appCapabilities, fileApi, libraryApi } from '../desktop';
import { FREE_TARGET, sendToFreeDirector, sendToFreeImg2Img } from '../freeImageOps';
import { openResultsExportDialog } from '../generationOps';
import {
  projectMedia,
  resolveFreeGeneration,
  run,
  toast,
  updateFreeGeneration,
  useLibrary,
  useStore,
} from '../store';
import { freeRefineTarget } from '../refineTargets';
import { commonResultActions } from '../resultActions';
import { topBarShownOf, useLayout } from '../layout';
import { useShortcut } from '../useShortcut';
import { FreeChainBar } from './free/FreeChainBar';
import { FreeImagePanel } from './free/FreeImagePanel';
import { FreeModeSwitch } from './free/FreeModeSwitch';
import { FreePromptFields } from './free/FreePromptFields';
import { FreeSourceStage, InpaintModelBanner, ResultStage } from './free/FreeSourceStage';
import { FreeStageTabs, type FreeStage } from './free/FreeStageTabs';

const NO_RECORDS: GenerationSummary[] = [];

/** 결과는 `projects/free/`에 쌓인다. */
export function FreeView() {
  const library = useLibrary();
  const { free, preset, promptSet } = resolveFreeGeneration(library);
  const director = free.mode === 'augment';
  const augment = free.augment ?? DEFAULT_AUGMENT_SETTINGS;
  const image = free.mode === 'txt2img' ? undefined : free.image;
  const [shrink, setShrink] = useState(true);
  const headerRef = useRef<HTMLElement>(null);
  useHeaderFit(headerRef);
  const allRecords = useStore((state) => state.generations[FREE_PROJECT_ID]) ?? NO_RECORDS;
  const queue = useStore((state) => state.queue);
  const token = useStore((state) => state.token);
  const busy = useStore((state) => state.busy);
  const topShown = useLayout(topBarShownOf);
  const isPhone = useLayout((state) => state.widthClass === 'phone');
  const [mobileChipsOpen, setMobileChipsOpen] = useState(false);
  const records = useMemo(
    () => [...allRecords].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [allRecords],
  );
  const [stage, setStage] = useState<FreeStage>('source');
  const drawing = free.mode === 'img2img' && stage === 'draw';
  const showSource = Boolean(image) && stage === 'source';
  const { showGrid, toggleGrid } = useResultGrid({
    scope: 'free',
    hasRecords: records.length > 0,
    visible: !showSource && !drawing,
    shortcutEnabled: !drawing,
    onShowResult: () => setStage('result'),
  });
  const saveAs = (record: GenerationSummary) =>
    void run('이미지를 저장하는 중', async () => {
      const saved = await fileApi().saveImageAs(
        FREE_PROJECT_ID,
        record.id,
        `자유 생성 ${record.seed}`,
        library.settings.export.quality,
      );
      if (saved) toast(`저장했습니다: ${saved}`);
    });

  const browser = useResultBrowser(FREE_PROJECT_ID, records, {
    onNewResult: () => setStage('result'),
    onRequested: () => setStage('result'),
    saveAs,
    canDeleteShown: !showSource && !drawing,
  });
  const { selected, setSelectedId } = browser;
  const freeFavoriteIds = useMemo(() => new Set(free.favorites ?? []), [free.favorites]);
  const toggleFavorite = (record: GenerationSummary) => {
    const current = free.favorites ?? [];
    const next = current.includes(record.id)
      ? current.filter((id) => id !== record.id)
      : [record.id, ...current];
    updateFreeGeneration({ favorites: next.length ? next : undefined });
  };
  useShortcut(
    'F',
    () => selected && toggleFavorite(selected),
    Boolean(selected && !showSource && !drawing),
  );
  const compare = useCompare({
    projectId: FREE_PROJECT_ID,
    scopeKey: FREE_PROJECT_ID,
    selected,
    records,
    pickedIds: browser.picking.selected,
    favoriteIds: freeFavoriteIds,
    favoriteLabel: '즐겨찾기',
    enabled: !showSource && !drawing,
    onEnter: () => {
      setStage('result');
      if (showGrid) toggleGrid();
    },
    onSelectRecord: setSelectedId,
    isFavorite: (record) => freeFavoriteIds.has(record.id),
    onToggleFavorite: toggleFavorite,
  });
  const pending = queue.jobs.filter(
    (job) => job.projectId === FREE_PROJECT_ID && isActive(job.status),
  ).length;
  const running = queue.jobs
    .filter((job) => job.projectId === FREE_PROJECT_ID && job.status === 'generating')
    .map((job) => job.id);

  const inpainting = free.mode === 'img2img' && free.inpaint;
  const generation = preset && effectiveGenerationSettings(preset.generation);
  const directorSize = image && directorToolSize(image.outputRect, shrink);
  const oversized = Boolean(
    image && image.outputRect.width * image.outputRect.height > 1024 * 1024,
  );
  const costJob = director
    ? directorSize && {
        kind: 'augment' as const,
        tool: augment.tool,
        settings: DEFAULT_GENERATION_SETTINGS,
        canvasWidth: directorSize.width,
        canvasHeight: directorSize.height,
      }
    : generation && {
        kind: inpainting ? ('inpaint' as const) : free.mode,
        strength: generation.img2imgStrength,
        settings: generation,
        canvasWidth: image?.width ?? generation.width,
        canvasHeight: image?.height ?? generation.height,
        aid: projectAid(library, free),
      };
  const refine = freeAutoRefine(free, preset);
  const refineCost =
    refine && generation && refineCostJob(refine, generation, freeRefineSource(free, preset));
  const runs = director ? augment.count : free.count;
  const sourceLabel = director ? '디렉터 툴 이미지' : 'i2i 이미지';
  const estimate = costJob
    ? estimateJobAnlas(costJob, token) * runs +
      (refineCost ? estimateJobAnlas(refineCost, token) * runs * refine.count : 0)
    : undefined;
  const costReasons = costJob
    ? generationCostWarnings(refineCost ? [costJob, refineCost] : [costJob], token)
    : [];
  const inpaintModelMissing = inpainting && preset && !supportsInpaint(preset.generation.model);
  const canGenerate = director
    ? Boolean(image)
    : Boolean(preset) && (free.mode === 'txt2img' || (Boolean(image) && !inpaintModelMissing));
  const generateLabel = director
    ? `${runs}번 적용`
    : generateCountLabel(free.count, refine ? free.count * refine.count : 0);
  const generate = () => void (director ? runFreeDirectorTool(shrink) : generateFree());
  useShortcut('Ctrl+Enter', generate, canGenerate && !busy, { inFields: true });

  // 디렉터 툴 결과에는 프롬프트와 seed가 없다.
  const promptActions = (record: GenerationSummary): ResultAction[] =>
    record.kind === 'augment'
      ? []
      : [
          {
            label: '이 seed로 다시',
            icon: 'refresh',
            group: 'main',
            accessKey: 'G',
            title: '현재 프롬프트와 이 결과의 seed로 다시 생성',
            onSelect: () => void generateFree({ seed: record.seed, count: 1 }),
          },
          {
            label: '프롬프트 복원',
            icon: 'undo',
            group: 'main',
            accessKey: 'P',
            keepLabel: true,
            fold: 6,
            disabled:
              record.emotionPrompt === free.prompt &&
              (record.emotionNegative ?? '') === free.negative,
            onSelect: () => {
              const previous = { prompt: free.prompt, negative: free.negative };
              updateFreeGeneration({
                prompt: record.emotionPrompt,
                negative: record.emotionNegative ?? '',
              });
              toast('프롬프트를 복원했습니다.', 'info', {
                label: '실행 취소',
                onClick: () => updateFreeGeneration(previous),
              });
            },
          },
        ];

  const resultActions = (record: GenerationSummary): ResultAction[] => {
    const common = commonResultActions(FREE_PROJECT_ID, record, {
      records,
      saveAs,
      show: setSelectedId,
    });
    const isFav = freeFavoriteIds.has(record.id);
    const favoriteLabel = isFav ? '즐겨찾기 해제' : '즐겨찾기';
    return [
      {
        label: favoriteLabel,
        title: `${favoriteLabel} (F)`,
        icon: 'star',
        group: 'main',
        accessKey: 'F',
        active: isFav,
        onSelect: () => toggleFavorite(record),
      },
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
      ...promptActions(record),
      common.refine,
      common.lineFix,
      {
        label: '이 결과로 디렉터 툴',
        icon: 'wand',
        group: 'send',
        accessKey: 'T',
        inSendMenu: true,
        onSelect: () =>
          void sendToFreeDirector(FREE_PROJECT_ID, record).then(() => setStage('source')),
      },
      {
        label: '이 결과로 i2i',
        icon: 'i2i',
        group: 'send',
        accessKey: 'I',
        inSendMenu: true,
        onSelect: () =>
          void sendToFreeImg2Img(FREE_PROJECT_ID, record).then(() => setStage('source')),
      },
      common.makeReference,
      ...common.aid,
      ...common.file,
    ];
  };

  const resultStage = (
    <ResultStage
      src={selected && projectMedia(FREE_PROJECT_ID, selected.file)}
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

  const sidePanel = (
    <>
      {free.mode !== 'txt2img' && (
        <FreeImagePanel
          target={FREE_TARGET}
          image={free.image}
          inpaint={free.inpaint}
          director={director}
          preset={preset}
        />
      )}
      {director ? (
        <section className="detail-card">
          <div className="detail-card-head">
            <b>디렉터 툴</b>
          </div>
          <DirectorToolFields
            value={augment}
            onChange={(patch) => updateFreeGeneration({ augment: { ...augment, ...patch } })}
          />
          {oversized && (
            <Toggle
              label="비율을 유지해 무료 면적(1024×1024) 안으로 축소"
              checked={shrink}
              onChange={setShrink}
            />
          )}
          {augment.tool === 'bg-removal' && <BgRemovalWarning results={augment.count * 3} />}
        </section>
      ) : (
        <FreePromptFields
          free={free}
          preset={preset}
          firstCharacterPositive={promptSet?.positive}
        />
      )}

      <div className="generate-dock">
        {!director && <AutoRefineToggle target={freeRefineTarget(free, preset)} />}
        {!director && (
          <NumberField
            label="장수"
            value={free.count}
            min={1}
            max={20}
            integer
            onChange={(count) => updateFreeGeneration({ count })}
          />
        )}
        <button
          className="generate-button"
          title={`${director ? '적용' : '생성'} (Ctrl+Enter)`}
          disabled={!canGenerate || Boolean(busy)}
          onClick={generate}
        >
          ▶ {generateLabel}
        </button>
        {estimate !== undefined && (
          <p
            className="hint"
            title={[...costReasons, '예상값이며 실제 차감량과 다를 수 있습니다.'].join('\n')}
          >
            {estimate ? `예상 약 ${estimate.toLocaleString()} Anlas` : '예상 0 Anlas'}
          </p>
        )}
      </div>
    </>
  );

  const chainBar = (
    <FreeChainBar
      free={free}
      preset={preset}
      presets={library.presets}
      compact={!isPhone && !topShown}
      mobileStrip={isPhone}
      onCollapseMobile={isPhone ? () => setMobileChipsOpen(false) : undefined}
    />
  );

  return (
    <section className="project-view">
      <header ref={headerRef} className="project-header">
        {!isPhone && <PromptPanelToggle />}
        {!isPhone && <h1 className="free-title">자유 생성</h1>}
        <FreeModeSwitch mode={free.mode} />
        {!isPhone && !director && !topShown && chainBar}
        <div className="header-spacer" />
        {isPhone && !director && !mobileChipsOpen && (
          <button
            type="button"
            className={`mobile-config-trigger ${!preset ? 'missing' : ''}`}
            aria-expanded={false}
            title="작업 구성 펼치기"
            onClick={() => setMobileChipsOpen(true)}
          >
            <Icon name="preset" size={14} />
            <span>구성</span>
            <Icon name="chevron" size={12} className="rotate-down" />
          </button>
        )}
        {!isPhone && <AccountMeter />}
        <button
          className="with-icon"
          title="자유 생성 이미지 내보내기"
          disabled={!records.length}
          onClick={() =>
            openResultsExportDialog(
              FREE_PROJECT_ID,
              records,
              browser.picking.selected.size ? [...browser.picking.selected] : undefined,
            )
          }
        >
          <Icon name="export" size={14} /> <span className="header-label">내보내기</span>
        </button>
        {appCapabilities().canOpenFolders && (
          <button
            className="with-icon"
            title="자유 생성 결과 폴더 열기"
            onClick={() =>
              void run('폴더를 여는 중', () =>
                libraryApi().openInExplorer({ kind: 'outputs', projectId: FREE_PROJECT_ID }),
              )
            }
          >
            <Icon name="folder" size={14} /> <span className="header-label">폴더</span>
          </button>
        )}
        {!isPhone && <SidePanelToggle />}
        {!isPhone && <HistoryToggle />}
      </header>
      {!director && (isPhone ? mobileChipsOpen && chainBar : topShown && chainBar)}
      {inpaintModelMissing && <InpaintModelBanner model={preset.generation.model} />}

      <div className="project-body animate-in">
        <div className="emotion-detail">
          <SidePanelLayout
            className="detail-body"
            panelClassName="detail-side"
            panel={sidePanel}
            palette={
              <PaletteButton
                className="generate-button"
                icon={director ? 'wand' : 'play'}
                label={generateLabel}
                badge={runs}
                disabled={!canGenerate || Boolean(busy)}
                onClick={generate}
              />
            }
          >
            <section className="detail-stage">
              {(image || free.mode === 'img2img') && (
                <FreeStageTabs
                  stage={stage}
                  onStage={setStage}
                  hasImage={Boolean(image)}
                  source={{
                    label: inpainting ? '마스크 칠하기' : sourceLabel,
                    icon: inpainting ? 'brush' : director ? 'wand' : 'i2i',
                  }}
                  drawable={free.mode === 'img2img'}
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
                  projectId={FREE_PROJECT_ID}
                  records={records}
                  browser={browser}
                  menu={resultActions}
                  favoriteIds={freeFavoriteIds}
                  favoriteTitle="즐겨찾기"
                  running={running}
                  pending={pending}
                  scope="free"
                  onSingle={toggleGrid}
                  onCompare={compare.available ? compare.toggle : undefined}
                />
              ) : (
                <FreeSourceStage
                  target={FREE_TARGET}
                  image={image}
                  drawing={drawing}
                  showSource={showSource}
                  inpainting={inpainting}
                  sourceLabel={sourceLabel}
                  filmstrip={records.length > 0}
                  preset={preset}
                  result={resultStage}
                />
              )}
              {!showSource && !drawing && selected && (
                <ResultBar
                  projectId={FREE_PROJECT_ID}
                  record={selected}
                  actions={resultActions(selected)}
                />
              )}
              <Filmstrip
                projectId={FREE_PROJECT_ID}
                records={records}
                browser={browser}
                menu={resultActions}
                favoriteIds={freeFavoriteIds}
                favoriteTitle="즐겨찾기"
                strip={!showGrid}
                onOpen={() => setStage('result')}
                tools={
                  records.length > 1 && (
                    <>
                      <div className="header-spacer" />
                      <button
                        className="link-button"
                        onClick={() => {
                          const hasFav = records.some((record) => freeFavoriteIds.has(record.id));
                          browser.picking.selectAll(
                            records
                              .filter((record, index) =>
                                hasFav ? !freeFavoriteIds.has(record.id) : index > 0,
                              )
                              .map((record) => record.id),
                          );
                        }}
                      >
                        {records.some((record) => freeFavoriteIds.has(record.id))
                          ? '즐겨찾기 제외 모두 선택'
                          : '최신 제외 모두 선택'}
                      </button>
                    </>
                  )
                }
              />
            </section>
          </SidePanelLayout>
        </div>
      </div>
    </section>
  );
}
