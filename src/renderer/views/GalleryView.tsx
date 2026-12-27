import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react';
import type { Emotion, GenerationSummary, QueueJobView } from '../../core/domain/types';
import { hasScenePrompt, type ResolvedProject } from '../../core/model/defaults';
import { moveEmotions, setEmotionsExcluded } from '../../core/model/mutations';
import { generateEmotions } from '../actions';
import { showContextMenu } from '../components/contextMenuStore';
import { openDialog } from '../components/dialogStack';
import { BottomSlot } from '../components/BottomSlot';
import { ExportDialog } from '../components/ExportDialog';
import { useShortcut } from '../useShortcut';
import { useDragEdgeScroll } from '../components/useDragEdgeScroll';
import {
  chunksOf,
  useCardMorphWhilePanelsMove,
  useFreshChunkHeights,
} from '../components/useGalleryChunks';
import { EmptyState, Menu } from '../components/ui';
import { Icon } from '../components/Icon';
import { useLayout } from '../layout';
import { rangeBetween, useBoxSelection } from '../components/useBoxSelection';
import {
  dragPayload,
  readDragPayload,
  writeDragPayload,
  type DragPayload,
} from '../components/listDrag';
import {
  addEmotionTo,
  deleteEmotions,
  emotionMenu,
  emotionsMenu,
  updateEmotionSet,
} from '../emotionOps';
import {
  clearEmotionResults,
  openDirectorToolDialog,
  openImg2ImgDialog,
  openLineFixDialog,
} from '../generationOps';
import {
  coverRecord,
  GALLERY_ASPECTS,
  GALLERY_COLUMN_CHOICES,
  openEmotion,
  openLibrary,
  projectMedia,
  saveGalleryScroll,
  sceneFilterOf,
  sceneQueryOf,
  setGalleryAspect,
  setGalleryColumns,
  setSceneFilter,
  setSceneQuery,
  updateProject,
  useStore,
} from '../store';
import { StreamPreview } from '../components/StreamPreview';
import { SceneSearch } from '../components/SceneSearch';
import {
  effectiveFavoriteId,
  matchesScene,
  matchesSceneFilter,
  SCENE_FILTERS,
  sceneFilterLabel,
  sceneProgress,
  sceneStateFor,
  type SceneFilter,
} from '../sceneSearch';

function jobState(jobs: QueueJobView[]): { label: string; tone: string } | null {
  if (jobs.some((job) => job.status === 'generating')) return { label: '생성 중', tone: 'busy' };
  if (jobs.some((job) => job.status === 'retry_wait'))
    return { label: '재시도 대기', tone: 'warn' };
  const queued = jobs.filter((job) => job.status === 'queued').length;
  if (queued) return { label: `대기 ${queued}`, tone: 'muted' };
  if (jobs.at(-1)?.status === 'failed') return { label: '실패', tone: 'error' };
  return null;
}

const DRAG_TYPE = 'application/x-emotion';
// 카드 하나가 바뀌어도 격자 전체를 다시 배치한다(씬 300개에서 약 12ms). 묶으면 바뀐 묶음만 배치한다.
const CHUNK_ROWS = 4;
const NO_RECORDS: GenerationSummary[] = [];
const NO_JOBS: QueueJobView[] = [];

/** 카드가 읽는 값(`jobState`, 생성 중인 작업 ID)만 비교한다. */
function sameJobs(a: QueueJobView[], b: QueueJobView[]): boolean {
  return (
    a.length === b.length &&
    a.every((job, index) => job.id === b[index].id && job.status === b[index].status)
  );
}

/** 고르기·끌기로 목록이 자주 다시 그려지므로 바뀐 카드만 그리도록 props를 같은 값으로 유지한다. */
const EmotionCard = memo(function EmotionCard(props: {
  projectId: string;
  emotion: Emotion;
  favoriteId?: string;
  /** 일괄 생성에서 뺐는지 */
  excluded: boolean;
  /** 필요한 항목이 빠져 생성할 수 없는지 */
  blocked: boolean;
  records: GenerationSummary[];
  jobs: QueueJobView[];
  prefer: 'favorite' | 'latest';
  /** 고른 카드 중 하나를 끌면 고른 카드를 모두 옮긴다. */
  startDrag: (id: string) => DragPayload;
  endDrag: () => void;
  dropOn: (payload: DragPayload, targetId: string) => void;
  dragging: boolean;
  reorderable: boolean;
  picked: boolean;
  /** 방금 씬 상세에서 돌아온 씬 */
  returned: boolean;
  /** Ctrl·Shift 클릭이면 true */
  onPick: (event: MouseEvent, id: string) => boolean;
  onMenu: (event: MouseEvent, emotion: Emotion, excluded: boolean) => void;
  /** `range`면 앞에 누른 체크부터 이 카드까지 */
  onCheck: (id: string, include: boolean, range: boolean) => void;
}) {
  const { projectId, emotion, records, favoriteId, excluded } = props;
  const open = (event: MouseEvent) => {
    if (!props.onPick(event, emotion.id)) openEmotion(emotion.id);
  };
  const cover = coverRecord(records, favoriteId, props.prefer);
  const state = jobState(props.jobs);
  const included = !excluded && hasScenePrompt(emotion);
  const menu = (event: MouseEvent) => props.onMenu(event, emotion, excluded);
  const [over, setOver] = useState(false);

  return (
    <article
      className={`emotion-card ${included ? '' : 'disabled'} ${over ? 'drop-target' : ''} ${props.dragging ? 'dragging' : ''} ${props.picked ? 'picked' : ''} ${props.returned ? 'returned' : ''}`}
      data-select-id={emotion.id}
      draggable={props.reorderable}
      onContextMenu={menu}
      onDragStart={(event) => {
        if (!props.reorderable) return;
        writeDragPayload(event, DRAG_TYPE, props.startDrag(emotion.id));
      }}
      onDragEnd={props.endDrag}
      onDragOver={(event) => {
        if (!props.reorderable || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        const payload = readDragPayload(event, DRAG_TYPE);
        setOver(false);
        if (!props.reorderable || !payload || payload.ids.includes(emotion.id)) return;
        event.preventDefault();
        event.stopPropagation();
        props.dropOn(payload, emotion.id);
      }}
    >
      <button className="emotion-thumb" onClick={open}>
        {cover ? (
          <img
            src={projectMedia(projectId, cover.thumbFile ?? cover.file)}
            alt={emotion.name}
            loading="lazy"
            draggable={false}
          />
        ) : (
          <span className="thumb-empty">
            {hasScenePrompt(emotion) ? '아직 생성 전' : '프롬프트 없음'}
          </span>
        )}
        <StreamPreview
          jobIds={props.jobs.filter((job) => job.status === 'generating').map((job) => job.id)}
        />
        {state && <span className={`card-status ${state.tone}`}>{state.label}</span>}
        {favoriteId && cover?.id === favoriteId && (
          <span className="card-favorite" title="대표 이미지">
            ★
          </span>
        )}
      </button>
      <footer>
        <input
          type="checkbox"
          checked={included}
          disabled={!hasScenePrompt(emotion)}
          title={hasScenePrompt(emotion) ? '일괄 생성에 포함' : '프롬프트가 없습니다'}
          onChange={(event) =>
            props.onCheck(
              emotion.id,
              event.target.checked,
              // 체크 상자의 change는 click으로 오므로 Shift를 읽을 수 있다.
              (event.nativeEvent as Partial<PointerEvent>).shiftKey === true,
            )
          }
        />
        <button className="emotion-name" onClick={open}>
          <b>{emotion.name}</b>
          <small>{records.length ? `${records.length}장` : '—'}</small>
        </button>
      </footer>
      <div className="card-actions">
        <button
          className="icon-button card-generate"
          title="이 씬만 생성"
          disabled={!hasScenePrompt(emotion) || props.blocked}
          onClick={() => void generateEmotions(projectId, [emotion.id])}
        >
          ▶
        </button>
        <button className="icon-button" title="메뉴" onClick={menu}>
          ⋯
        </button>
      </div>
    </article>
  );
});

export function GalleryView({
  resolved,
  countControl,
  generate,
  onGenerate,
}: {
  resolved: ResolvedProject;
  countControl: ReactNode;
  generate: ReactNode;
  /** 생성할 수 없으면 없다. */
  onGenerate?: () => void;
}) {
  const prefer = useStore((state) => state.library!.settings.export.target);
  const { project, emotionSet } = resolved;
  const records = useStore((state) => state.generations[project.id]);
  const isPhone = useLayout((state) => state.widthClass === 'phone');
  const queue = useStore((state) => state.queue);
  const columns = useStore((state) => state.galleryColumns);
  const aspect = useStore((state) => state.galleryAspect);
  const lastEmotionId = useStore((state) => state.lastEmotionId);
  const query = useStore(sceneQueryOf(project.id));
  const filter = useStore(sceneFilterOf(project.id));
  const allEmotions = emotionSet?.emotions ?? [];
  const recordsByEmotion = useMemo(() => {
    const groups = new Map<string, GenerationSummary[]>();
    for (const record of records ?? []) {
      if (!record.emotionId) continue;
      const group = groups.get(record.emotionId);
      if (group) group.push(record);
      else groups.set(record.emotionId, [record]);
    }
    for (const group of groups.values())
      group.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return groups;
  }, [records]);
  const shownJobs = useRef(new Map<string, QueueJobView[]>());
  const jobsByEmotion = useMemo(() => {
    const groups = new Map<string, QueueJobView[]>();
    for (const job of queue.jobs) {
      if (job.projectId !== project.id || !job.emotionId) continue;
      const group = groups.get(job.emotionId);
      if (group) group.push(job);
      else groups.set(job.emotionId, [job]);
    }
    // 큐 갱신마다 작업 객체가 새로 온다. 상태가 같으면 앞 배열을 써야 카드를 다시 그리지 않는다.
    for (const [id, group] of groups) {
      const before = shownJobs.current.get(id);
      if (before && sameJobs(before, group)) groups.set(id, before);
    }
    shownJobs.current = groups;
    return groups;
  }, [queue.jobs, project.id]);
  const recordsOf = (id: string) => recordsByEmotion.get(id) ?? NO_RECORDS;
  const excluded = useMemo(() => new Set(project.excludedEmotionIds), [project.excludedEmotionIds]);
  const filtering = Boolean(query.trim()) || filter !== 'all';
  // 고르기·모두 고르기는 보이는 씬만 대상으로 한다.
  const emotions = filtering
    ? allEmotions.filter(
        (emotion) =>
          matchesScene(emotion, query) &&
          matchesSceneFilter(
            filter,
            sceneStateFor(emotion, {
              records: recordsOf(emotion.id),
              favoriteId: project.favorites[emotion.id],
              comboFavorites: project.comboFavorites?.[emotion.id],
              jobs: jobsByEmotion.get(emotion.id) ?? NO_JOBS,
              excluded: excluded.has(emotion.id),
            }),
          ),
      )
    : allEmotions;
  const removeMany = (ids: string[]) => {
    if (emotionSet)
      void deleteEmotions(
        emotionSet.id,
        emotions.filter((emotion) => ids.includes(emotion.id)),
        project.id,
      );
  };
  const selection = useBoxSelection<HTMLDivElement>(
    emotions.map((emotion) => emotion.id),
    removeMany,
    { selectAllKey: () => emotions.map((emotion) => emotion.id) },
  );
  const [dragging, setDragging] = useState<string[]>([]);
  const latest = useRef({ selection, emotions, set: emotionSet });
  latest.current = { selection, emotions, set: emotionSet };
  // 카드가 memo라 함수는 늘 같게 두고 최신 값은 ref에서 읽는다.
  const startDrag = useCallback((id: string) => {
    const { selection: current, emotions: order } = latest.current;
    const payload = dragPayload(
      id,
      current.selected,
      order.map((emotion) => emotion.id),
    );
    setDragging(payload.ids);
    return payload;
  }, []);
  const endDrag = useCallback(() => setDragging([]), []);
  const dropOn = useCallback((payload: DragPayload, targetId: string) => {
    const setId = latest.current.set?.id;
    if (setId)
      updateEmotionSet(setId, (current) =>
        moveEmotions(current, payload.ids, payload.grabbed, targetId),
      );
  }, []);
  // 고른 카드를 우클릭하면 고른 씬 모두에, 고르지 않은 카드면 고르기를 풀고 그 씬에만(탐색기와 같다).
  const menuFor = useCallback(
    (event: MouseEvent, emotion: Emotion, excluded: boolean) => {
      const { selection: current, emotions: order, set } = latest.current;
      if (!set) return;
      if (current.selected.size > 1 && current.selected.has(emotion.id)) {
        const picked = order.filter((item) => current.selected.has(item.id));
        showContextMenu(event, emotionsMenu(project.id, set, picked));
        return;
      }
      if (current.selected.size && !current.selected.has(emotion.id)) current.clear();
      showContextMenu(event, emotionMenu(project.id, set, emotion, excluded));
    },
    [project.id],
  );
  const checkAnchor = useRef<string>(undefined);
  const check = useCallback(
    (id: string, include: boolean, range: boolean) => {
      const order = latest.current.emotions.map((emotion) => emotion.id);
      const ids = (range && rangeBetween(order, checkAnchor.current, id)) || [id];
      checkAnchor.current = id;
      updateProject(project.id, (current) => setEmotionsExcluded(current, ids, !include));
    },
    [project.id],
  );
  const openExport = () =>
    void openDialog((close) => <ExportDialog resolved={resolved} close={close} />);
  useShortcut('Ctrl+E', openExport, Boolean(emotionSet));
  useShortcut('Ctrl+Enter', () => onGenerate?.(), Boolean(onGenerate), { inFields: true });

  const scroller = selection.containerProps.ref;
  useDragEdgeScroll(scroller, DRAG_TYPE);
  const grid = useRef<HTMLDivElement>(null);
  useFreshChunkHeights(grid, `${project.id} ${columns} ${aspect} ${emotions.length} ${filter}`);
  useCardMorphWhilePanelsMove(grid);
  // 씬 상세에서 PageDown으로 넘어갔으면 그 씬이 화면 밖일 수 있다.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    element.scrollTop = useStore.getState().galleryScrollTops[project.id] ?? 0;
    const last = useStore.getState().lastEmotionId;
    if (last)
      element
        .querySelector(`[data-select-id="${CSS.escape(last)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    // 레이아웃 정리는 요소를 떼기 전에 돌아 아직 scrollTop을 읽을 수 있다.
    return () => saveGalleryScroll(project.id, element.scrollTop);
  }, [project.id, scroller]);

  if (!emotionSet) {
    return (
      <EmptyState title="씬 모음이 없습니다">
        <button className="accent" onClick={() => openLibrary('emotionSets')}>
          씬 모음 관리
        </button>
      </EmptyState>
    );
  }

  const included = emotionSet.emotions.filter(
    (emotion) => !excluded.has(emotion.id) && hasScenePrompt(emotion),
  ).length;
  const progress = sceneProgress(
    allEmotions,
    recordsByEmotion,
    project.favorites,
    project.comboFavorites,
  );
  const withResults = progress.withResults;

  const addAndOpen = () => {
    const id = addEmotionTo(emotionSet.id);
    if (id) openEmotion(id);
  };

  const pickedIds = emotions
    .filter((emotion) => selection.isSelected(emotion.id))
    .map((emotion) => emotion.id);
  const setPickedExcluded = (exclude: boolean) =>
    updateProject(project.id, (current) => setEmotionsExcluded(current, pickedIds, exclude));

  const favoriteOf = (emotion: Emotion) =>
    effectiveFavoriteId(
      emotion,
      recordsOf(emotion.id),
      project.favorites[emotion.id],
      project.comboFavorites?.[emotion.id],
    );

  const cards = [
    ...emotions.map((emotion) => (
      <EmotionCard
        key={emotion.id}
        projectId={project.id}
        emotion={emotion}
        favoriteId={favoriteOf(emotion)}
        excluded={excluded.has(emotion.id)}
        blocked={resolved.missing.length > 0}
        records={recordsOf(emotion.id)}
        jobs={jobsByEmotion.get(emotion.id) ?? NO_JOBS}
        prefer={prefer}
        startDrag={startDrag}
        endDrag={endDrag}
        dropOn={dropOn}
        dragging={dragging.includes(emotion.id)}
        reorderable={!filtering && !isPhone}
        picked={selection.isSelected(emotion.id)}
        returned={emotion.id === lastEmotionId}
        onPick={selection.clickItem}
        onMenu={menuFor}
        onCheck={check}
      />
    )),
    <button key="add" className="emotion-card add-card" onClick={addAndOpen}>
      <span className="add-card-thumb">＋</span>
      <footer>씬 추가</footer>
    </button>,
  ];

  const pickedCovers = () =>
    emotions
      .filter((emotion) => selection.isSelected(emotion.id))
      .map((emotion) => coverRecord(recordsOf(emotion.id), favoriteOf(emotion)))
      .filter((record): record is GenerationSummary => Boolean(record));

  return (
    <div className="gallery-view selectable" {...selection.containerProps}>
      {/* 모든 씬의 체크(일괄 생성 대상)는 아래 큐 막대, 고른 카드에 할 일(체크 포함)은 위 막대에 둔다. */}
      <div className="toolbar gallery-toolbar">
        {selection.selected.size > 0 ? (
          <section className="toolbar-zone active" aria-label="선택한 카드">
            <b className="zone-count">카드 {selection.selected.size}개</b>
            <button
              className="with-icon"
              title="선택한 씬을 일괄 생성에 포함"
              disabled={pickedIds.every((id) => !excluded.has(id))}
              onClick={() => setPickedExcluded(false)}
            >
              <Icon name="check-square" size={14} /> 생성 포함
            </button>
            <button
              className="with-icon"
              title="선택한 씬을 일괄 생성에서 제외"
              disabled={pickedIds.every((id) => excluded.has(id))}
              onClick={() => setPickedExcluded(true)}
            >
              <Icon name="square" size={14} /> 생성 제외
            </button>
            <button
              className="with-icon"
              title="선택한 씬의 대표 이미지 다듬기 (i2i)"
              onClick={() => openImg2ImgDialog(project.id, pickedCovers())}
            >
              <Icon name="upscale" size={14} /> 다듬기
            </button>
            <button
              className="with-icon"
              title="선택한 씬의 대표 이미지 구분선 지우기"
              onClick={() => openLineFixDialog(project.id, pickedCovers())}
            >
              <Icon name="border-line" size={14} /> 구분선 지우기
            </button>
            <button
              className="with-icon"
              title="선택한 씬의 대표 이미지에 디렉터 툴 적용"
              onClick={() => openDirectorToolDialog(project.id, pickedCovers())}
            >
              <Icon name="wand" size={14} /> 디렉터 툴
            </button>
            <button
              className="with-icon"
              title="생성 결과를 휴지통으로 (씬·대표 또는 최신 이미지는 남김)"
              onClick={() =>
                void clearEmotionResults(
                  project.id,
                  emotions.filter((emotion) => selection.isSelected(emotion.id)),
                )
              }
            >
              <Icon name="eraser" size={14} /> 결과 삭제
            </button>
            <button
              className="with-icon danger-quiet"
              onClick={() => removeMany([...selection.selected])}
            >
              <Icon name="trash" size={14} /> 씬 삭제
            </button>
            <button
              className="with-icon"
              title="선택 반전"
              onClick={() =>
                selection.selectAll(
                  emotions
                    .filter((emotion) => !selection.isSelected(emotion.id))
                    .map((emotion) => emotion.id),
                )
              }
            >
              선택 반전
            </button>
            <button className="with-icon" title="선택 해제 (Esc)" onClick={selection.clear}>
              <Icon name="close" size={14} /> 선택 해제
            </button>
          </section>
        ) : (
          <section className="toolbar-zone" aria-label="카드 선택">
            <button
              className="with-icon"
              title="모두 선택 (Ctrl+A)"
              onClick={() => selection.selectAll(emotions.map((emotion) => emotion.id))}
            >
              <Icon name="select-all" size={14} /> 모두 선택
            </button>
            {isPhone && (
              <Menu
                label={`체크 ${included}/${emotionSet.emotions.length} ▾`}
                align="left"
                items={[
                  {
                    label: filtering ? '보이는 씬 모두 체크' : '모두 체크',
                    onSelect: () => {
                      const visibleIds = emotions.map((emotion) => emotion.id);
                      updateProject(project.id, (current) =>
                        filtering
                          ? setEmotionsExcluded(current, visibleIds, false)
                          : { ...current, excludedEmotionIds: [] },
                      );
                    },
                  },
                  {
                    label: filtering ? '보이는 씬 모두 해제' : '모두 해제',
                    onSelect: () => {
                      const visibleIds = emotions.map((emotion) => emotion.id);
                      updateProject(project.id, (current) =>
                        filtering
                          ? setEmotionsExcluded(current, visibleIds, true)
                          : {
                              ...current,
                              excludedEmotionIds: emotionSet.emotions.map((emotion) => emotion.id),
                            },
                      );
                    },
                  },
                  {
                    label: filtering ? '보이는 씬 체크 반전' : '체크 반전',
                    onSelect: () => {
                      const visibleIds = emotions.map((emotion) => emotion.id);
                      updateProject(project.id, (current) => {
                        const next = new Set(current.excludedEmotionIds);
                        for (const id of visibleIds) {
                          if (next.has(id)) next.delete(id);
                          else next.add(id);
                        }
                        return { ...current, excludedEmotionIds: [...next] };
                      });
                    },
                  },
                ]}
              />
            )}
          </section>
        )}

        <section className="toolbar-zone scene-search-zone" aria-label="씬 검색 및 필터">
          <SceneSearch
            value={query}
            found={emotions.length}
            total={allEmotions.length}
            onChange={(value) => setSceneQuery(project.id, value)}
          />
          <select
            className={`scene-filter ${filter !== 'all' ? 'active' : ''}`}
            aria-label="씬 상태 필터"
            title="씬 상태 필터"
            value={filter}
            onChange={(event) => setSceneFilter(project.id, event.target.value as SceneFilter)}
          >
            {SCENE_FILTERS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          {filter !== 'all' && !query.trim() && (
            <small className="scene-filter-count">
              {emotions.length}/{allEmotions.length}
            </small>
          )}
        </section>

        {allEmotions.length > 0 && (
          <span
            className="gallery-progress"
            title={`결과 있음 ${progress.withResults}개 / 대표 지정 ${progress.withFavorite}개 / 전체 ${progress.total}개`}
          >
            결과 <b>{progress.withResults}</b>/{progress.total} · 대표{' '}
            <b>{progress.withFavorite}</b>
          </span>
        )}

        <section className="toolbar-zone view-zone" aria-label="보기">
          <button
            className="with-icon"
            disabled={!withResults}
            title="이미지 내보내기 (Ctrl+E)"
            aria-label="이미지 내보내기"
            onClick={openExport}
          >
            <Icon name="export" size={14} /> <span className="toolbar-label">내보내기</span>
          </button>
          <span className="zone-divider" />
          <span className="segmented" role="group" aria-label="카드 이미지 비율">
            {GALLERY_ASPECTS.map((choice) => (
              <button
                key={choice.id}
                className={choice.id === aspect ? 'active' : ''}
                aria-pressed={choice.id === aspect}
                title={`카드 비율 ${choice.title}`}
                aria-label={choice.title}
                onClick={() => setGalleryAspect(choice.id)}
              >
                <Icon name={choice.icon} size={15} />
              </button>
            ))}
          </span>
          <span
            className="segmented gallery-columns"
            role="group"
            aria-label="한 줄에 보일 카드 수"
          >
            {GALLERY_COLUMN_CHOICES.map((choice) => (
              <button
                key={choice}
                className={choice === columns ? 'active' : ''}
                aria-pressed={choice === columns}
                title={`한 줄에 ${choice}장`}
                onClick={() => setGalleryColumns(choice)}
              >
                {choice}
              </button>
            ))}
          </span>
        </section>
      </div>
      {!isPhone && (
        <BottomSlot>
          <span className="zone-field">
            <span>
              <span className="slot-long">생성할 </span>씬 <b>{included}</b>/
              {emotionSet.emotions.length}
            </span>
          </span>
          <button
            className="slot-icon-button"
            title={filtering ? '보이는 씬 모두 체크' : '모두 체크'}
            onClick={() => {
              const visibleIds = emotions.map((emotion) => emotion.id);
              updateProject(project.id, (current) =>
                filtering
                  ? setEmotionsExcluded(current, visibleIds, false)
                  : { ...current, excludedEmotionIds: [] },
              );
            }}
          >
            <Icon name="check-square" size={15} />
            <span>모두 체크</span>
          </button>
          <button
            onClick={() => {
              const visibleIds = emotions.map((emotion) => emotion.id);
              updateProject(project.id, (current) =>
                filtering
                  ? setEmotionsExcluded(current, visibleIds, true)
                  : {
                      ...current,
                      excludedEmotionIds: emotionSet.emotions.map((emotion) => emotion.id),
                    },
              );
            }}
            className="slot-icon-button"
            title={filtering ? '보이는 씬 모두 해제' : '모두 해제'}
          >
            <Icon name="square" size={15} />
            <span>모두 해제</span>
          </button>
          <button
            className="slot-invert-button"
            title={filtering ? '보이는 씬 체크 반전' : '체크 반전'}
            onClick={() => {
              const visibleIds = emotions.map((emotion) => emotion.id);
              updateProject(project.id, (current) => {
                const next = new Set(current.excludedEmotionIds);
                for (const id of visibleIds) {
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                }
                return { ...current, excludedEmotionIds: [...next] };
              });
            }}
          >
            반전
          </button>
          {countControl}
          {generate}
        </BottomSlot>
      )}
      {!records && <p className="hint">생성 기록을 불러오는 중…</p>}
      {!emotions.length && filtering && (
        <p className="hint gallery-empty-filter">
          {query.trim() && filter !== 'all'
            ? `「${query.trim()}」 · ${sceneFilterLabel(filter)} 조건에 맞는 씬이 없습니다.`
            : query.trim()
              ? `「${query.trim()}」 검색 결과가 없습니다.`
              : `「${sceneFilterLabel(filter)}」 상태의 씬이 없습니다.`}
          <button
            className="link-button"
            onClick={() => {
              setSceneQuery(project.id, '');
              setSceneFilter(project.id, 'all');
            }}
          >
            필터 초기화
          </button>
        </p>
      )}
      <div
        ref={grid}
        className="emotion-grid"
        style={
          {
            '--gallery-columns': columns,
            '--thumb-aspect': GALLERY_ASPECTS.find((item) => item.id === aspect)?.ratio,
          } as CSSProperties
        }
      >
        {chunksOf(cards, columns * CHUNK_ROWS).map((chunk, index) => (
          <div
            key={index}
            className="emotion-chunk"
            style={{ '--chunk-items': chunk.length } as CSSProperties}
          >
            {chunk}
          </div>
        ))}
      </div>
      {selection.boxElement}
    </div>
  );
}
