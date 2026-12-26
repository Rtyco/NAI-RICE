import { useRef } from 'react';
import { create } from 'zustand';
import type {
  EmotionSet,
  FreeGeneration,
  GenerationSettings,
  GenerationSummary,
  Library,
  LibrarySection,
  Project,
  QueueView,
} from '../core/domain/types';
import type { UpdateCheckResult } from '../core/update/UpdateCheck';
import {
  FREE_PROJECT_ID,
  normalizeGenerationSettings,
  resolveCharacters,
  resolveProject,
  type ResolvedCharacter,
  type ResolvedProject,
} from '../core/model/defaults';
import type { GenerationPreview, TokenStatus } from '../shared/ipc';
import { accountApi, appApi, libraryApi, queueApi } from './desktop';
import { SaveQueue } from './saveQueue';
import type { SceneFilter } from './sceneSearch';

export type { LibrarySection };

export type LibraryViewSection = 'projects' | LibrarySection;

export type View =
  | { kind: 'home' }
  | { kind: 'project'; projectId: string }
  | { kind: 'free' }
  | { kind: 'library'; section: LibraryViewSection; itemId?: string };

export type ToastAction = { label: string; onClick: () => void };
export type Toast = {
  id: number;
  kind: 'info' | 'error';
  message: string;
  action?: ToastAction;
  persistent?: boolean;
};

export type PendingReference = { referenceId: string; dataUrl: string; name: string };

export type SidebarSection = 'projects' | 'library';

export type ResultRef = { projectId: string; id: string };

export type DetailSideView = 'scene' | 'combos';

export type StoreState = {
  ready: boolean;
  root: string;
  version: string;
  library: Library | null;
  view: View;
  detailEmotionId?: string;
  /** 갤러리로 돌아왔을 때 보여 줄 씬. 작업·화면을 바꾸면 비운다. */
  lastEmotionId?: string;
  settingsOpen: boolean;
  settingsTab?: string;
  /** 사이드바 전체 접기(Ctrl+B)와 따로 기억한다. */
  sidebarSections: Record<SidebarSection, boolean>;
  galleryColumns: number;
  galleryAspect: GalleryAspect;
  resultGrid: boolean;
  resultGridColumns: number;
  freeResultGrid: boolean;
  freeResultGridColumns: number;
  /** 작업 ID → 갤러리 씬 이름 검색어. 씬 상세의 이전·다음도 따른다. 이번 실행 동안만. */
  sceneQueries: Record<string, string>;
  /** 작업 ID → 갤러리 상태 필터. 씬 상세의 이전·다음도 따른다. 이번 실행 동안만. */
  sceneFilters: Record<string, SceneFilter>;
  /** 씬 상세 오른쪽 패널이 보여 주는 쪽. 씬을 넘겨도 유지한다(이번 실행 동안). */
  detailSideView: DetailSideView;
  /** 작업 ID → 갤러리 scrollTop. 씬 상세를 열면 갤러리가 내려가 위치가 버려진다. */
  galleryScrollTops: Record<string, number>;
  /** 히스토리에서 고른 결과. 그 결과를 가진 결과 화면이 보여 주고 지운다. */
  resultRequest?: ResultRef;
  /** 결과 화면(씬 상세·자유 생성)이 지금 보여 주는 결과 */
  shownResult?: ResultRef;
  /** `<작업|라이브러리 칸>/<폴더 이름>` */
  foldedFolders: string[];
  /** `preset` 또는 `character:<ID>` */
  foldedPromptGroups: string[];
  generations: Record<string, GenerationSummary[] | undefined>;
  queue: QueueView;
  /** 작업 ID → 스트리밍 중간 그림 */
  previews: Record<string, GenerationPreview>;
  token: TokenStatus;
  toasts: Toast[];
  saveState: 'saved' | 'saving' | 'error';
  busy: string;
  pendingReference?: PendingReference;
  update?: UpdateCheckResult;
};

export function readUiState<T>(key: string, parse: (raw: string | null) => T, fallback: T): T {
  try {
    return parse(localStorage.getItem(key));
  } catch {
    return fallback;
  }
}

export function saveUiState(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 이번 실행에서는 그대로 동작한다.
  }
}

export function removeUiState(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // 이번 실행에서는 그대로 동작한다.
  }
}

const SIDEBAR_SECTIONS_KEY = 'sidebar-sections-collapsed';

export const GALLERY_COLUMN_CHOICES = [3, 4, 5, 6, 7, 8] as const;
const GALLERY_COLUMNS_KEY = 'gallery-columns';

/** NovelAI 웹 기본 해상도의 비율(832×1216, 1216×832, 1024×1024). */
export const GALLERY_ASPECTS = [
  { id: 'portrait', icon: 'ratio-portrait', title: '세로 832×1216', ratio: '832 / 1216' },
  { id: 'landscape', icon: 'ratio-landscape', title: '가로 1216×832', ratio: '1216 / 832' },
  { id: 'square', icon: 'ratio-square', title: '정사각 1024×1024', ratio: '1 / 1' },
] as const;
export type GalleryAspect = (typeof GALLERY_ASPECTS)[number]['id'];
const GALLERY_ASPECT_KEY = 'gallery-aspect';

export const RESULT_GRID_COLUMN_CHOICES = [2, 3, 4, 5, 6] as const;
const RESULT_GRID_KEY = 'result-grid';
const RESULT_GRID_COLUMNS_KEY = 'result-grid-columns';
const FREE_RESULT_GRID_KEY = 'free-result-grid';
const FREE_RESULT_GRID_COLUMNS_KEY = 'free-result-grid-columns';

const readGalleryColumns = () =>
  readUiState(
    GALLERY_COLUMNS_KEY,
    (raw) => {
      const value = Number(raw);
      return (GALLERY_COLUMN_CHOICES as readonly number[]).includes(value) ? value : 6;
    },
    6,
  );

const FOLDED_FOLDERS_KEY = 'folded-folders';
const FOLDED_PROMPT_GROUPS_KEY = 'folded-prompt-groups';

const readStringList = (key: string) =>
  readUiState(
    key,
    (raw) => {
      const value: unknown = JSON.parse(raw ?? '[]');
      return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
    },
    [] as string[],
  );

const readSidebarSections = (): Record<SidebarSection, boolean> =>
  readUiState(
    SIDEBAR_SECTIONS_KEY,
    (raw) => {
      const saved = JSON.parse(raw ?? '{}');
      return { projects: saved?.projects === true, library: saved?.library === true };
    },
    { projects: false, library: false },
  );

export const useStore = create<StoreState>(() => ({
  ready: false,
  root: '',
  version: '',
  library: null,
  view: { kind: 'home' },
  settingsOpen: false,
  sidebarSections: readSidebarSections(),
  galleryColumns: readGalleryColumns(),
  galleryAspect: readUiState(
    GALLERY_ASPECT_KEY,
    (raw) => GALLERY_ASPECTS.find((item) => item.id === raw)?.id ?? 'portrait',
    'portrait',
  ),
  resultGrid: readUiState(RESULT_GRID_KEY, (raw) => raw === '1', false),
  resultGridColumns: readUiState(
    RESULT_GRID_COLUMNS_KEY,
    (raw) => {
      const value = Number(raw);
      return (RESULT_GRID_COLUMN_CHOICES as readonly number[]).includes(value) ? value : 4;
    },
    4,
  ),
  freeResultGrid: readUiState(FREE_RESULT_GRID_KEY, (raw) => raw === '1', false),
  freeResultGridColumns: readUiState(
    FREE_RESULT_GRID_COLUMNS_KEY,
    (raw) => {
      const value = Number(raw);
      return (RESULT_GRID_COLUMN_CHOICES as readonly number[]).includes(value) ? value : 4;
    },
    4,
  ),
  sceneQueries: {},
  sceneFilters: {},
  detailSideView: 'scene',
  galleryScrollTops: {},
  foldedFolders: readStringList(FOLDED_FOLDERS_KEY),
  foldedPromptGroups: readStringList(FOLDED_PROMPT_GROUPS_KEY),
  generations: {},
  queue: { paused: false, updatedAt: new Date(0).toISOString(), jobs: [] },
  previews: {},
  token: { stored: false, secureStorageAvailable: false },
  toasts: [],
  saveState: 'saved',
  busy: '',
}));

const set = useStore.setState;
const get = useStore.getState;

let toastSeed = 0;

export function toast(message: string, kind: Toast['kind'] = 'info', action?: ToastAction): void {
  if (action && get().library?.settings.notifyUndo === false) return;
  const id = (toastSeed += 1);
  set((state) => ({
    toasts: [
      ...state.toasts.filter((item, index) => item.persistent || index >= state.toasts.length - 4),
      { id, kind, message, action },
    ],
  }));
  if (kind === 'info') setTimeout(() => dismissToast(id), action ? 6_000 : 4_000);
}

export function dismissToast(id: number): void {
  set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) }));
}

export function errorMessage(error: unknown): string {
  const details = (error as { details?: unknown })?.details;
  const base = error instanceof Error ? error.message : String(error);
  const cleaned = base.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  return Array.isArray(details) ? [cleaned, ...details].join('\n') : cleaned;
}

export async function run<T>(label: string, task: () => Promise<T>): Promise<T | undefined> {
  set({ busy: label });
  try {
    return await task();
  } catch (error) {
    toast(errorMessage(error), 'error');
    return undefined;
  } finally {
    set({ busy: '' });
  }
}

const saves = new SaveQueue(
  (saveState) => set({ saveState }),
  (error) => toast(`자동 저장 실패: ${errorMessage(error)}`, 'error'),
);

export function scheduleSave(key: string, task: () => Promise<void>, delay = 400) {
  saves.schedule(key, task, delay);
}

export function flushSaves(retry = false): Promise<boolean> {
  return saves.flush(retry);
}

window.addEventListener('beforeunload', () => {
  void flushSaves();
});

let initializing: Promise<void> | undefined;

/** 개발 모드 StrictMode에서 두 번 불려도 한 번만 연다. */
export function initialize(): Promise<void> {
  initializing ??= openWorkspace();
  return initializing;
}

export function resetWorkspaceSession(): void {
  initializing = undefined;
  saves.reset();
  set({ ready: false, library: null, toasts: [], generations: {}, previews: {}, busy: '' });
}

async function openWorkspace(): Promise<void> {
  try {
    const [snapshot, token, queue, version] = await Promise.all([
      libraryApi().loadLibrary(),
      accountApi().tokenStatus(),
      queueApi().queueSnapshot(),
      appApi().appVersion(),
    ]);
    const library = get().library ?? snapshot.library;
    const projectId =
      library.projects.find((item) => item.id === library.lastProjectId)?.id ??
      library.projects[0]?.id;
    set({
      ready: true,
      root: snapshot.root,
      version,
      library,
      token,
      queue,
      view: projectId ? { kind: 'project', projectId } : { kind: 'home' },
    });
    for (const notice of snapshot.notices) toast(notice);
    if (projectId) void loadGenerations(projectId);
    if (token.stored) {
      accountApi()
        .validateStoredToken()
        .then((status) => set({ token: status }))
        .catch((error) =>
          set((state) => ({
            token: { ...state.token, message: `자동 계정 조회 실패: ${errorMessage(error)}` },
          })),
        );
    }
  } catch (error) {
    set({ ready: true });
    toast(`작업 폴더를 열 수 없습니다: ${errorMessage(error)}`, 'error');
  }
}

export function subscribeToMain(): () => void {
  const stops = [
    queueApi().onQueueUpdate((queue) =>
      set((state) => {
        const running = new Set(
          queue.jobs.filter((job) => job.status === 'generating').map((job) => job.id),
        );
        const previews = Object.fromEntries(
          Object.entries(state.previews).filter(([id]) => running.has(id)),
        );
        return { queue, previews };
      }),
    ),
    queueApi().onGenerationPreview((preview) =>
      set((state) => ({ previews: { ...state.previews, [preview.jobId]: preview } })),
    ),
    accountApi().onTokenStatus((token) => set({ token })),
    queueApi().onGenerationAdded((record) =>
      set((state) => {
        const current = state.generations[record.projectId];
        // 목록을 다시 읽은 직후면 이미 들어 있다.
        if (!current || current.some((item) => item.id === record.id)) return {};
        return { generations: { ...state.generations, [record.projectId]: [...current, record] } };
      }),
    ),
    ...(libraryApi().onLibraryChanged
      ? [
          libraryApi().onLibraryChanged!((change) => {
            if ('syncFailed' in change) {
              toast('라이브러리를 동기화하지 못했습니다. 다시 연결하십시오.', 'error');
              return;
            }
            const draft = get().library;
            const download = libraryApi().downloadDraft;
            const displaced = applyExternalLibrary(change.library);
            if (displaced && draft && download) {
              const id = ++toastSeed;
              set((state) => ({
                toasts: [
                  ...state.toasts,
                  {
                    id,
                    kind: 'info',
                    persistent: true,
                    message:
                      '다른 기기의 변경 사항을 불러왔습니다. 이 기기의 변경 사항은 저장되지 않았습니다.',
                    action: { label: '편집본 저장', onClick: () => download(draft) },
                  },
                ],
              }));
            }
            if (change.message) toast(change.message);
          }),
        ]
      : []),
  ];
  return () => stops.forEach((stop) => stop());
}

export function updateLibrary(recipe: (library: Library) => Library): void {
  const current = get().library;
  if (!current) return;
  const library = recipe(current);
  set({ library });
  saves.schedule('library', () => libraryApi().saveLibrary(library));
}

export function applyExternalLibrary(library: Library): boolean {
  const displaced = saves.discard('library');
  set({ library });
  return displaced;
}

/** 한 글자만 고쳐도 바뀐다. 자주 그려지는 곳에서는 selector로 필요한 부분만 고른다. */
export function useLibrary(): Library {
  return useStore((state) => state.library)!;
}

/** selector가 새 값을 만들어도 `same`이면 앞 값을 돌려줘 다시 그리지 않는다. */
export function useStoreMemo<T>(
  selector: (state: StoreState) => T,
  same: (a: T, b: T) => boolean,
): T {
  const last = useRef<{ value: T }>(undefined);
  return useStore((state) => {
    const value = selector(state);
    if (last.current && same(last.current.value, value)) return last.current.value;
    last.current = { value };
    return value;
  });
}

function sameList<T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean = Object.is) {
  return a.length === b.length && a.every((item, index) => same(item, b[index]));
}

export function sameCharacters(a: ResolvedCharacter[], b: ResolvedCharacter[]): boolean {
  return sameList(
    a,
    b,
    (x, y) => x.character === y.character && x.promptSet === y.promptSet && x.center === y.center,
  );
}

function sameResolved(a: ResolvedProject | undefined, b: ResolvedProject | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    a.project === b.project &&
    a.preset === b.preset &&
    a.emotionSet === b.emotionSet &&
    a.reference === b.reference &&
    sameCharacters(a.characters, b.characters) &&
    sameList(a.missing, b.missing)
  );
}

export function updateProject(id: string, recipe: (project: Project) => Project): void {
  updateLibrary((library) => ({
    ...library,
    projects: library.projects.map((project) =>
      project.id === id ? { ...recipe(project), updatedAt: new Date().toISOString() } : project,
    ),
  }));
}

export function useResolvedProject(projectId: string): ResolvedProject | undefined {
  return useStoreMemo((state) => {
    const project = state.library?.projects.find((item) => item.id === projectId);
    return project && resolveProject(state.library!, project);
  }, sameResolved);
}

export function currentProject(): Project | undefined {
  const state = get();
  if (state.view.kind !== 'project' || !state.library) return undefined;
  const id = state.view.projectId;
  return state.library.projects.find((project) => project.id === id);
}

export function openProject(projectId: string): void {
  set({
    view: { kind: 'project', projectId },
    detailEmotionId: undefined,
    lastEmotionId: undefined,
  });
  updateLibrary((library) => ({ ...library, lastProjectId: projectId }));
  if (!get().generations[projectId]) void loadGenerations(projectId);
}

export function openFree(): void {
  set({ view: { kind: 'free' }, detailEmotionId: undefined, lastEmotionId: undefined });
  if (!get().generations[FREE_PROJECT_ID]) void loadGenerations(FREE_PROJECT_ID);
}

export function updateFreeGeneration(patch: Partial<FreeGeneration>): void {
  updateLibrary((library) => ({
    ...library,
    freeGeneration: { ...library.freeGeneration, ...patch },
  }));
}

/** 지워진 항목은 첫 생성 설정·캐릭터 없음으로 본다. */
export function resolveFreeGeneration(library: Library) {
  const free = library.freeGeneration;
  const preset = library.presets.find((item) => item.id === free.presetId) ?? library.presets[0];
  const characters = resolveCharacters(library, free.characters);
  return {
    free,
    preset,
    characters,
    character: characters[0]?.character,
    promptSet: characters[0]?.promptSet,
  };
}

/** 생성 설정이 지워졌으면 첫 생성 설정. */
export function resultGeneration(library: Library, projectId: string): GenerationSettings {
  const preset =
    projectId === FREE_PROJECT_ID
      ? resolveFreeGeneration(library).preset
      : library.presets.find(
          (item) =>
            item.id === library.projects.find((project) => project.id === projectId)?.presetId,
        );
  return normalizeGenerationSettings((preset ?? library.presets[0]).generation);
}

export function openLibrary(section: LibraryViewSection, itemId?: string): void {
  set({
    view: { kind: 'library', section, itemId },
    detailEmotionId: undefined,
    lastEmotionId: undefined,
  });
}

export function openEmotion(emotionId?: string): void {
  set(
    emotionId
      ? { detailEmotionId: emotionId, lastEmotionId: emotionId }
      : { detailEmotionId: undefined },
  );
}

export function setSettingsOpen(open: boolean, tab?: string): void {
  set({ settingsOpen: open, settingsTab: tab });
}

export function toggleSidebarSection(section: SidebarSection): void {
  const sections = { ...get().sidebarSections, [section]: !get().sidebarSections[section] };
  set({ sidebarSections: sections });
  saveUiState(SIDEBAR_SECTIONS_KEY, JSON.stringify(sections));
}

export function resetSidebarSections(): void {
  set({ sidebarSections: { projects: false, library: false } });
  removeUiState(SIDEBAR_SECTIONS_KEY);
}

export function setGalleryColumns(columns: number): void {
  set({ galleryColumns: columns });
  saveUiState(GALLERY_COLUMNS_KEY, String(columns));
}

export function setGalleryAspect(aspect: GalleryAspect): void {
  set({ galleryAspect: aspect });
  saveUiState(GALLERY_ASPECT_KEY, aspect);
}

export function setResultGrid(on: boolean): void {
  set({ resultGrid: on });
  saveUiState(RESULT_GRID_KEY, on ? '1' : '0');
}

export function setResultGridColumns(columns: number): void {
  set({ resultGridColumns: columns });
  saveUiState(RESULT_GRID_COLUMNS_KEY, String(columns));
}

export function setFreeResultGrid(on: boolean): void {
  set({ freeResultGrid: on });
  saveUiState(FREE_RESULT_GRID_KEY, on ? '1' : '0');
}

export function setFreeResultGridColumns(columns: number): void {
  set({ freeResultGridColumns: columns });
  saveUiState(FREE_RESULT_GRID_COLUMNS_KEY, String(columns));
}

export function setSceneQuery(projectId: string, query: string): void {
  set((state) => ({ sceneQueries: { ...state.sceneQueries, [projectId]: query } }));
}

export const sceneQueryOf = (projectId: string) => (state: StoreState) =>
  state.sceneQueries[projectId] ?? '';

export function setSceneFilter(projectId: string, filter: SceneFilter): void {
  set((state) => ({ sceneFilters: { ...state.sceneFilters, [projectId]: filter } }));
}

export const sceneFilterOf = (projectId: string) => (state: StoreState) =>
  state.sceneFilters[projectId] ?? 'all';

export function setDetailSideView(view: DetailSideView): void {
  set({ detailSideView: view });
}

export function saveGalleryScroll(projectId: string, top: number): void {
  set((state) => ({ galleryScrollTops: { ...state.galleryScrollTops, [projectId]: top } }));
}

export function pruneProjectState(projectIds: Iterable<string>): void {
  const removed = new Set(projectIds);
  if (!removed.size) return;
  const omit = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).filter(([id]) => !removed.has(id)));
  set((state) => ({
    generations: omit(state.generations),
    sceneQueries: omit(state.sceneQueries),
    sceneFilters: omit(state.sceneFilters),
    galleryScrollTops: omit(state.galleryScrollTops),
  }));
}

export function requestResult(request: ResultRef | undefined): void {
  set({ resultRequest: request });
}

/** 다른 씬 모음의 씬이면 작업의 씬 모음을 그쪽으로 바꾼다. */
export function showResult(
  record: ResultRef & Pick<GenerationSummary, 'emotionId' | 'emotionName'>,
): void {
  const { library, view } = get();
  if (record.projectId === FREE_PROJECT_ID) {
    if (view.kind !== 'free') openFree();
  } else {
    const project = library?.projects.find((item) => item.id === record.projectId);
    if (!project) return;
    const has = (set: EmotionSet) => set.emotions.some((item) => item.id === record.emotionId);
    const current = library!.emotionSets.find((item) => item.id === project.emotionSetId);
    const owner = current && has(current) ? current : library!.emotionSets.find(has);
    if (!owner) {
      toast(`「${record.emotionName}」 씬이 지워져 결과를 열 수 없습니다.`);
      return;
    }
    if (owner.id !== project.emotionSetId)
      updateProject(project.id, (current) => ({ ...current, emotionSetId: owner.id }));
    if (view.kind !== 'project' || view.projectId !== project.id) openProject(project.id);
    if (get().detailEmotionId !== record.emotionId) openEmotion(record.emotionId);
  }
  requestResult({ projectId: record.projectId, id: record.id });
}

export function setShownResult(shown: ResultRef | undefined): void {
  set({ shownResult: shown });
}

function toggleIn(list: string[], value: string, folded?: boolean): string[] {
  const next = folded ?? !list.includes(value);
  return next ? [...new Set([...list, value])] : list.filter((item) => item !== value);
}

export function toggleFolder(key: string, folded?: boolean): void {
  const foldedFolders = toggleIn(get().foldedFolders, key, folded);
  set({ foldedFolders });
  saveUiState(FOLDED_FOLDERS_KEY, JSON.stringify(foldedFolders));
}

export function togglePromptGroup(key: string, folded?: boolean): void {
  const foldedPromptGroups = toggleIn(get().foldedPromptGroups, key, folded);
  set({ foldedPromptGroups });
  saveUiState(FOLDED_PROMPT_GROUPS_KEY, JSON.stringify(foldedPromptGroups));
}

export async function refreshAccount(): Promise<void> {
  if (!get().token.stored) return;
  set({ token: await accountApi().validateStoredToken() });
}

export function setPendingReference(reference: PendingReference | undefined): void {
  set({ pendingReference: reference });
}

export async function loadGenerations(projectId: string): Promise<void> {
  try {
    const records = await libraryApi().listGenerations(projectId);
    set((state) => ({ generations: { ...state.generations, [projectId]: records } }));
  } catch (error) {
    toast(`생성 기록을 읽을 수 없습니다: ${errorMessage(error)}`, 'error');
  }
}

/** 기본은 휴지통. permanent는 저장 공간 화면에서만. */
export async function deleteGenerations(
  projectId: string,
  ids: string[],
  options?: { permanent?: boolean },
): Promise<void> {
  await libraryApi().deleteGenerations(projectId, ids, options);
  const removed = new Set(ids);
  set((state) => ({
    generations: {
      ...state.generations,
      [projectId]: state.generations[projectId]?.filter((record) => !removed.has(record.id)),
    },
  }));
  if (projectId === FREE_PROJECT_ID) {
    const current = get().library?.freeGeneration.favorites;
    if (current?.some((id) => removed.has(id))) {
      const next = current.filter((id) => !removed.has(id));
      updateFreeGeneration({ favorites: next.length ? next : undefined });
    }
    return;
  }
  updateProject(projectId, (project) => {
    const comboFavorites = project.comboFavorites
      ? Object.fromEntries(
          Object.entries(project.comboFavorites)
            .map(([emotionId, combos]) => [
              emotionId,
              Object.fromEntries(Object.entries(combos).filter(([, value]) => !removed.has(value))),
            ])
            .filter(([, combos]) => Object.keys(combos).length > 0),
        )
      : undefined;
    return {
      ...project,
      favorites: Object.fromEntries(
        Object.entries(project.favorites).filter(([, value]) => !removed.has(value)),
      ),
      comboFavorites:
        comboFavorites && Object.keys(comboFavorites).length ? comboFavorites : undefined,
    };
  });
}

/** 최신순 */
export function emotionRecords(
  records: GenerationSummary[] | undefined,
  emotionId: string,
): GenerationSummary[] {
  return (records ?? [])
    .filter((record) => record.emotionId === emotionId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function coverRecord(
  records: GenerationSummary[],
  favoriteId: string | undefined,
  prefer: 'favorite' | 'latest' = 'favorite',
): GenerationSummary | undefined {
  if (prefer === 'favorite' && favoriteId) {
    const favorite = records.find((record) => record.id === favoriteId);
    if (favorite) return favorite;
  }
  return records[0];
}

export function projectMedia(projectId: string, relative: string): string {
  return libraryApi().mediaUrl({ kind: 'project', id: projectId }, relative);
}

/** 내용 해시 이름이라 바뀌면 이름도 바뀐다. */
export function pictureMedia(file: string): string {
  return libraryApi().mediaUrl({ kind: 'picture' }, file);
}

export function referenceMedia(referenceId: string, relative: string, version?: string): string {
  const url = libraryApi().mediaUrl({ kind: 'reference', id: referenceId }, relative);
  return version ? `${url}?v=${encodeURIComponent(version)}` : url;
}
