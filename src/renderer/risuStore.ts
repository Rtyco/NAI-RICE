import { create } from 'zustand';
import type { Character, FolderBrief } from '../core/domain/types';
import { createReference } from '../core/model/defaults';
import { patchItem } from '../core/model/mutations';
import { toRisuCardAttachment } from '../core/risu/RisuCardDocument';
import {
  buildRisuDraftFromCharacter,
  buildRisuDraftFromFolder,
} from '../core/risu/RisuSheetBridge';
import type {
  RisuCardListItem,
  RisuCardSummary,
  RisuEditableFields,
  RisuEditableLoreEntry,
} from '../core/risu/types';
import type { RisuCardLayoutEntry, RisuPackScenesRequest } from '../shared/ipc';
import { useAgentStore } from './agentStore';
import { addAidFromImage, type AidSection } from './aidImport';
import { confirmDialog } from './components/dialogStack';
import { appCapabilities, risuApi } from './desktop';
import { CardDraftError } from './webRisu';
import { setAgentDrawerOpen, setWorkspaceMode } from './layout';
import { setMcpTab } from './mcpStore';
import { confirmRisuCardAiWarning, confirmRisuWorkspaceOpen } from './risuWarning';
import {
  currentProject,
  draftNotice,
  errorMessage,
  openLibrary,
  run,
  setPendingReference,
  toast,
  updateLibrary,
  useStore,
} from './store';

export type RisuStoreState = {
  summary: RisuCardSummary | null;
  cards: RisuCardListItem[];
  thumbs: Record<string, string>;
  /** 한 장씩 보기 · 비교 보기용 원본 데이터 URL 캐시(최대 12장 LRU). */
  fullImages: Record<string, string>;
  /** 카드별 대표 초상화 썸네일 캐시(목록 아바타 표시용, 최대 60건). */
  cardAvatars: Record<string, string>;
  busy: boolean;
};

export const useRisuStore = create<RisuStoreState>(() => ({
  summary: null,
  cards: [],
  thumbs: {},
  fullImages: {},
  cardAvatars: {},
  busy: false,
}));

const set = useRisuStore.setState;
const get = useRisuStore.getState;

let risuInitialized = false;

export async function initializeRisu(): Promise<void> {
  if (risuInitialized) return;
  risuInitialized = true;
  try {
    const [summary, cards] = await Promise.all([
      risuApi().risuGetSummary(),
      risuApi().risuListCards(),
    ]);
    set({ summary, cards });
  } catch {
    // 무시
  }
}

export function subscribeRisu(): () => void {
  const unsubSummary = risuApi().onRisuChanged((summary) => {
    set((state) => {
      const sameSession =
        appCapabilities().runtime !== 'web' &&
        Boolean(summary && state.summary?.sessionId === summary.sessionId);
      return {
        summary,
        thumbs: sameSession ? state.thumbs : {},
        fullImages: sameSession ? state.fullImages : {},
      };
    });
  });
  const unsubList = risuApi().onRisuListChanged((cards) => {
    set({ cards });
  });
  return () => {
    unsubSummary();
    unsubList();
  };
}

export async function selectRisuCard(id: string, openTab = false): Promise<boolean> {
  set({ busy: true });
  try {
    const summary = await risuApi().risuSelectCard(id);
    set({ summary, thumbs: {}, fullImages: {} });
    if (openTab) openRisuCardTab();
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  } finally {
    set({ busy: false });
  }
}

export async function deleteRisuCard(id: string): Promise<boolean> {
  set({ busy: true });
  try {
    const res = await risuApi().risuDeleteCard(id);
    set((state) => {
      const nextAvatars = { ...state.cardAvatars };
      delete nextAvatars[id];
      return {
        summary: res.summary,
        cards: res.cards,
        thumbs: {},
        fullImages: {},
        cardAvatars: nextAvatars,
      };
    });
    toast('Risu 카드를 목록에서 제거했습니다.');
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  } finally {
    set({ busy: false });
  }
}

export async function deleteRisuCards(ids: string[]): Promise<boolean> {
  if (!ids.length) return false;
  set({ busy: true });
  try {
    let lastSummary = get().summary;
    let lastCards = get().cards;
    for (const id of ids) {
      const res = await risuApi().risuDeleteCard(id);
      lastSummary = res.summary;
      lastCards = res.cards;
    }
    set((state) => {
      const nextAvatars = { ...state.cardAvatars };
      for (const id of ids) delete nextAvatars[id];
      return {
        summary: lastSummary,
        cards: lastCards,
        thumbs: {},
        fullImages: {},
        cardAvatars: nextAvatars,
      };
    });
    toast(`Risu 카드 ${ids.length}개를 목록에서 제거했습니다.`);
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  } finally {
    set({ busy: false });
  }
}

export async function renameRisuCard(id: string, name: string): Promise<boolean> {
  const trimmed = name.trim();
  if (!trimmed) return false;
  try {
    const res = await risuApi().risuRenameCard(id, trimmed);
    set({ summary: res.summary, cards: res.cards });
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function duplicateRisuCard(id: string): Promise<boolean> {
  set({ busy: true });
  try {
    const res = await risuApi().risuDuplicateCard(id);
    set((state) => {
      const nextAvatars = { ...state.cardAvatars };
      if (state.cardAvatars[id]) nextAvatars[res.summary.sessionId] = state.cardAvatars[id];
      return {
        summary: res.summary,
        cards: res.cards,
        thumbs: {},
        fullImages: {},
        cardAvatars: nextAvatars,
      };
    });
    toast(`「${res.summary.fields.name || res.summary.sourceName}」 카드를 복제했습니다.`);
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  } finally {
    set({ busy: false });
  }
}

export async function reorderRisuCards(
  ids: string[],
  grabbedId: string,
  targetId: string,
  keepFolder = false,
): Promise<void> {
  try {
    const cards = await risuApi().risuReorderCards(ids, grabbedId, targetId, keepFolder);
    set({ cards });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function setRisuCardsFolder(ids: string[], folder?: string): Promise<void> {
  try {
    const cards = await risuApi().risuSetCardsFolder(ids, folder);
    set({ cards });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function groupRisuCardsIntoFolder(ids: string[], name: string): Promise<void> {
  try {
    const cards = await risuApi().risuGroupCardsIntoFolder(ids, name);
    set({ cards });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function moveRisuCardsIntoFolder(ids: string[], name: string): Promise<void> {
  try {
    const cards = await risuApi().risuMoveCardsIntoFolder(ids, name);
    set({ cards });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function renameRisuCardFolder(from: string, to: string): Promise<void> {
  try {
    const cards = await risuApi().risuRenameCardFolder(from, to);
    set({ cards });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function ungroupRisuCardFolder(name: string): Promise<void> {
  try {
    const cards = await risuApi().risuUngroupCardFolder(name);
    set({ cards });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function restoreRisuCardLayout(layout: RisuCardLayoutEntry[]): Promise<void> {
  try {
    const cards = await risuApi().risuRestoreCardLayout(layout);
    set({ cards });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export function openRisuCardTab(): void {
  setWorkspaceMode('mcp');
  setMcpTab('risu');
}

export async function openRisuCardFromDialog(): Promise<boolean> {
  if (!(await confirmRisuWorkspaceOpen())) return false;
  set({ busy: true });
  try {
    const summary = await risuApi().risuOpenDialog();
    if (!summary) return false;
    set({ summary, thumbs: {}, fullImages: {} });
    toast(`Risu 카드 「${summary.fields.name || summary.sourceName}」을(를) 열었습니다.`);
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  } finally {
    set({ busy: false });
  }
}

export async function openRisuCardFromFile(file: File): Promise<boolean> {
  if (!(await confirmRisuWorkspaceOpen(file.name))) return false;
  set({ busy: true });
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const summary = await risuApi().risuOpenBytes(file.name, bytes);
    set({ summary, thumbs: {}, fullImages: {} });
    openRisuCardTab();
    toast(`Risu 카드 「${summary.fields.name || summary.sourceName}」을(를) 열었습니다.`);
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  } finally {
    set({ busy: false });
  }
}

export async function createNewRisuCard(name?: string): Promise<void> {
  set({ busy: true });
  try {
    const summary = await risuApi().risuCreateNew(name);
    set({ summary, thumbs: {}, fullImages: {} });
    toast(`새 Risu 카드 「${summary.fields.name}」을(를) 만들었습니다.`);
  } catch (error) {
    toast(errorMessage(error), 'error');
  } finally {
    set({ busy: false });
  }
}

export async function createRisuCardFromCharacter(
  character: Character,
  folderBrief?: FolderBrief,
): Promise<boolean> {
  set({ busy: true });
  try {
    const library = useStore.getState().library;
    const matchedProject = library?.projects.find((proj) =>
      proj.characters.some((slot) => slot.characterId === character.id),
    );
    const draft = buildRisuDraftFromCharacter(character, folderBrief);
    const summary = await risuApi().risuCreateFromDraft({
      ...draft,
      source: {
        characterId: character.id,
        ...(character.folder ? { folder: character.folder } : {}),
        ...(matchedProject ? { projectId: matchedProject.id } : {}),
      },
    });
    set({ summary, thumbs: {}, fullImages: {} });
    openRisuCardTab();
    toast(
      `「${character.name}」 시트로 Risu 카드를 만들었습니다 (로어북 ${summary.loreEntries.length}개).`,
    );
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  } finally {
    set({ busy: false });
  }
}

export async function createRisuCardFromFolder(
  folderName: string,
  brief: FolderBrief | undefined,
  characters: Character[],
): Promise<boolean> {
  set({ busy: true });
  try {
    const library = useStore.getState().library;
    const matchedProject = library?.projects.find((proj) => proj.folder === folderName);
    const draft = buildRisuDraftFromFolder(folderName, brief, characters);
    const summary = await risuApi().risuCreateFromDraft({
      ...draft,
      source: {
        folder: folderName,
        ...(matchedProject ? { projectId: matchedProject.id } : {}),
      },
    });
    set({ summary, thumbs: {}, fullImages: {} });
    openRisuCardTab();
    toast(
      `「${folderName}」 시리즈로 Risu 카드를 만들었습니다 (로어북 ${summary.loreEntries.length}개).`,
    );
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  } finally {
    set({ busy: false });
  }
}

export async function closeRisuCard(): Promise<void> {
  await risuApi().risuClose();
  set({ summary: null, thumbs: {}, fullImages: {} });
}

let editSequence = 0;
const draftErrors = new WeakSet<CardDraftError>();
async function saveCardEdit(
  edit: Partial<Pick<RisuCardSummary, 'fields' | 'lorebookName' | 'loreEntries'>>,
  save: () => Promise<RisuCardSummary>,
) {
  const previous = get().summary;
  if (!previous) return;
  const seq = ++editSequence;
  if (appCapabilities().runtime === 'web') set({ summary: { ...previous, ...edit, dirty: true } });
  try {
    const summary = await save();
    if (seq === editSequence && get().summary?.sessionId === summary.sessionId) set({ summary });
  } catch (error) {
    if (error instanceof CardDraftError) {
      if (!draftErrors.has(error)) draftNotice(error.message, error.download);
      draftErrors.add(error);
    } else toast(errorMessage(error), 'error');
  }
}

export function saveRisuFields(fields: RisuEditableFields) {
  return saveCardEdit({ fields }, () => risuApi().risuUpdateFields(fields));
}

export function saveRisuLorebook(lorebookName: string, loreEntries: RisuEditableLoreEntry[]) {
  return saveCardEdit({ lorebookName, loreEntries }, () =>
    risuApi().risuUpdateLorebook(lorebookName, loreEntries),
  );
}

const pendingThumbs = new Set<string>();
const pendingFullImages = new Set<string>();
const MAX_THUMB_CACHE = 200;
const MAX_FULL_CACHE = 12;

function trimCache(cache: Record<string, string>, maxSize: number, keepKey: string): void {
  const keys = Object.keys(cache);
  while (keys.length > maxSize) {
    const oldest = keys.shift();
    if (oldest && oldest !== keepKey) delete cache[oldest];
  }
}

export async function ensureRisuThumb(assetId: string): Promise<void> {
  const sessionId = get().summary?.sessionId;
  if (!sessionId) return;
  const pendingKey = `${sessionId}:${assetId}`;
  if (get().thumbs[assetId] || pendingThumbs.has(pendingKey)) return;
  pendingThumbs.add(pendingKey);
  try {
    const dataUrl = await risuApi().risuAssetThumb(assetId);
    if (dataUrl) {
      set((state) => {
        if (state.summary?.sessionId !== sessionId) return {};
        const nextThumbs = { ...state.thumbs, [assetId]: dataUrl };
        trimCache(nextThumbs, MAX_THUMB_CACHE, assetId);
        if (state.summary.portraitAssetId === assetId) {
          const nextAvatars = { ...state.cardAvatars, [sessionId]: dataUrl };
          trimCache(nextAvatars, 60, sessionId);
          return { thumbs: nextThumbs, cardAvatars: nextAvatars };
        }
        return { thumbs: nextThumbs };
      });
    }
  } catch {
    // 썸네일 실패 무시
  } finally {
    pendingThumbs.delete(pendingKey);
  }
}

export async function ensureRisuFullImage(assetId: string): Promise<string | null> {
  const sessionId = get().summary?.sessionId;
  if (!sessionId) return null;
  const cached = get().fullImages[assetId];
  if (cached) return cached;
  const pendingKey = `${sessionId}:${assetId}`;
  if (pendingFullImages.has(pendingKey)) return null;
  pendingFullImages.add(pendingKey);
  try {
    const res = await risuApi().risuAssetFull(assetId);
    if (!res?.dataUrl) return null;
    if (get().summary?.sessionId !== sessionId) return null;
    set((state) => {
      if (state.summary?.sessionId !== sessionId) return {};
      const next = { ...state.fullImages, [assetId]: res.dataUrl };
      trimCache(next, MAX_FULL_CACHE, assetId);
      return { fullImages: next };
    });
    return res.dataUrl;
  } catch {
    return null;
  } finally {
    pendingFullImages.delete(pendingKey);
  }
}

export async function replaceRisuPortrait(): Promise<void> {
  set({ busy: true });
  try {
    const summary = await risuApi().risuReplacePortraitDialog();
    if (!summary) return;
    set((state) => {
      const nextThumbs = { ...state.thumbs };
      const nextFull = { ...state.fullImages };
      const nextAvatars = { ...state.cardAvatars };
      if (summary.portraitAssetId) {
        delete nextThumbs[summary.portraitAssetId];
        delete nextFull[summary.portraitAssetId];
      }
      delete nextAvatars[summary.sessionId];
      return { summary, thumbs: nextThumbs, fullImages: nextFull, cardAvatars: nextAvatars };
    });
    toast('대표 초상화를 변경했습니다.');
  } catch (error) {
    toast(errorMessage(error), 'error');
  } finally {
    set({ busy: false });
  }
}

export async function addRisuAssetsFromDialog(): Promise<void> {
  set({ busy: true });
  try {
    const summary = await risuApi().risuAddAssetsDialog();
    if (!summary) return;
    set({ summary });
    toast('이미지 에셋을 추가했습니다.');
  } catch (error) {
    toast(errorMessage(error), 'error');
  } finally {
    set({ busy: false });
  }
}

export async function setRisuAssetAsPortrait(assetId: string, silentUndo = false): Promise<void> {
  const prevSummary = get().summary;
  const previousPortraitId = prevSummary?.portraitAssetId;
  const targetName = prevSummary?.assets.find((item) => item.id === assetId)?.name;
  try {
    const summary = await risuApi().risuSetAssetPortrait(assetId);
    set((state) => {
      const nextThumbs = { ...state.thumbs };
      const nextFull = { ...state.fullImages };
      const nextAvatars = { ...state.cardAvatars };
      if (summary.portraitAssetId) {
        delete nextThumbs[summary.portraitAssetId];
        delete nextFull[summary.portraitAssetId];
      }
      delete nextAvatars[summary.sessionId];
      return { summary, thumbs: nextThumbs, fullImages: nextFull, cardAvatars: nextAvatars };
    });
    const label = targetName ? `「${targetName}」을(를)` : '선택한 이미지를';
    const undoAction =
      !silentUndo && previousPortraitId && previousPortraitId !== assetId
        ? {
            label: '실행 취소',
            onClick: () => void setRisuAssetAsPortrait(previousPortraitId, true),
          }
        : undefined;
    toast(`${label} 캐릭터 아이콘으로 지정했습니다.`, 'info', undoAction);
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function renameRisuAsset(assetId: string, name: string): Promise<void> {
  try {
    const summary = await risuApi().risuRenameAsset(assetId, name);
    set({ summary });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function deleteRisuAssets(assetIds: string[]): Promise<void> {
  if (!assetIds.length) return;
  try {
    const summary = await risuApi().risuDeleteAssets(assetIds);
    set((state) => {
      const nextThumbs = { ...state.thumbs };
      const nextFull = { ...state.fullImages };
      for (const id of assetIds) {
        delete nextThumbs[id];
        delete nextFull[id];
      }
      return { summary, thumbs: nextThumbs, fullImages: nextFull };
    });
    toast(`에셋 ${assetIds.length}개를 제거했습니다.`);
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function packScenesIntoRisuCard(request: RisuPackScenesRequest): Promise<boolean> {
  set({ busy: true });
  try {
    const res = await risuApi().risuPackScenes(request);
    set({ summary: res.summary, thumbs: {}, fullImages: {} });
    toast(
      `씬 이미지 ${res.addedCount + res.replacedCount}장을 카드 에셋에 담았습니다 (추가 ${res.addedCount} · 교체 ${res.replacedCount}).`,
    );
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  } finally {
    set({ busy: false });
  }
}

export async function exportRisuCard(format: 'charx' | 'png' | 'json'): Promise<void> {
  set({ busy: true });
  try {
    const filePath = await risuApi().risuExport(format);
    if (filePath) toast(`Risu 카드를 저장했습니다: ${filePath}`);
  } catch (error) {
    toast(errorMessage(error), 'error');
  } finally {
    set({ busy: false });
  }
}

export async function sendRisuAssetToAid(assetId: string, section: AidSection): Promise<void> {
  await sendRisuAssetsToAid([assetId], section);
}

export async function sendRisuAssetsToAid(assetIds: string[], section: AidSection): Promise<void> {
  if (!assetIds.length) return;
  const project = currentProject();
  const prevProject = project
    ? {
        id: project.id,
        aidMode: project.aidMode,
        characterReferenceIds: [...project.characterReferenceIds],
        vibeIds: [...project.vibeIds],
      }
    : undefined;
  const label = section === 'characterReferences' ? '캐릭터 레퍼런스' : '바이브';
  await run('라이브러리에 추가하는 중', async () => {
    const addedIds: string[] = [];
    let lastId: string | undefined;
    let lastName = '';
    for (const assetId of assetIds) {
      const full = await risuApi().risuAssetFull(assetId);
      if (!full) continue;
      lastId = await addAidFromImage(
        section,
        { name: full.filename, dataUrl: full.dataUrl },
        full.name,
        project?.id,
      );
      addedIds.push(lastId);
      lastName = full.name;
    }
    if (!addedIds.length) {
      toast('이미지 데이터를 읽을 수 없습니다.', 'error');
      return;
    }
    const undo = {
      label: '실행 취소',
      onClick: () => {
        const addedSet = new Set(addedIds);
        updateLibrary((current) => {
          let next = {
            ...current,
            [section]: (current[section] as Array<{ id: string }>).filter(
              (item) => !addedSet.has(item.id),
            ),
          };
          if (prevProject) {
            next = patchItem(next, 'projects', prevProject.id, (item) => ({
              ...item,
              aidMode: prevProject.aidMode,
              characterReferenceIds: prevProject.characterReferenceIds,
              vibeIds: prevProject.vibeIds,
            }));
          }
          return next;
        });
        toast(`${label} 추가를 되돌렸습니다.`);
      },
    };
    if (addedIds.length === 1) {
      if (project) {
        toast(
          `「${lastName}」을(를) ${label}로 추가해 작업 "${project.name}"에 연결했습니다.`,
          'info',
          undo,
        );
      } else if (lastId) {
        toast(`「${lastName}」을(를) 새 ${label}로 추가했습니다.`, 'info', undo);
        setWorkspaceMode('normal');
        openLibrary(section, lastId);
      }
      return;
    }
    if (project) {
      toast(
        `에셋 ${addedIds.length}개를 ${label}로 추가해 작업 "${project.name}"에 연결했습니다.`,
        'info',
        undo,
      );
    } else if (lastId) {
      toast(`에셋 ${addedIds.length}개를 새 ${label}로 추가했습니다.`, 'info', undo);
      setWorkspaceMode('normal');
      openLibrary(section, lastId);
    }
  });
}

export async function sendRisuAssetToInpaint(assetId: string): Promise<void> {
  const full = await risuApi().risuAssetFull(assetId);
  if (!full) {
    toast('이미지 데이터를 읽을 수 없습니다.', 'error');
    return;
  }
  const project = currentProject();
  const ok = await confirmDialog({
    title: '인페인트로 열기',
    message: project
      ? `「${full.name}」을(를) 새 인페인트 참고로 만들고 일반 모드로 이동하시겠습니까? 현재 작업 「${project.name}」의 인페인트 참고가 이 이미지로 바뀝니다.`
      : `「${full.name}」을(를) 새 인페인트 참고로 만들고 일반 모드로 이동하시겠습니까?`,
    confirmLabel: '열기',
  });
  if (!ok) return;
  const created = createReference(full.name);
  updateLibrary((current) => {
    let next = { ...current, references: [...current.references, created] };
    if (project) {
      next = patchItem(next, 'projects', project.id, (item) => ({
        ...item,
        referenceId: created.id,
      }));
    }
    return next;
  });
  setPendingReference({ referenceId: created.id, dataUrl: full.dataUrl, name: full.filename });
  setWorkspaceMode('normal');
  openLibrary('references', created.id);
  toast(`「${full.name}」을(를) 새 인페인트 참고로 열었습니다.`);
}

export async function attachOpenRisuCardToAgent(): Promise<void> {
  const summary = get().summary;
  if (!summary) return;
  const ok = await confirmRisuCardAiWarning({
    channel: 'agent',
    cardName: summary.fields.name || summary.sourceName,
    sourceName: summary.sourceName,
  });
  if (!ok) return;
  const portrait = summary.portraitAssetId
    ? await risuApi()
        .risuAssetFull(summary.portraitAssetId)
        .catch(() => null)
    : null;
  const attachment = toRisuCardAttachment(summary, portrait ?? undefined);
  useAgentStore.setState({ attachedCard: attachment });
  setAgentDrawerOpen(true);
  toast(`Risu 카드 「${attachment.name}」을(를) AI 에이전트에 첨부했습니다.`);
}
