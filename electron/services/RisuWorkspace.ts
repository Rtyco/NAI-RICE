import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { RisuCardAttachment } from '../../src/core/ai/types';
import type { ExportFormat, ExportProcessing } from '../../src/core/domain/types';
import { uniqueName } from '../../src/core/model/mutations';
import { sanitizeFilenameStem } from '../../src/core/output/OutputFilename';
import {
  createBlankCardJson,
  extractRisuDocument,
  extFromPath,
  isImageExt,
  mimeFromExt,
  toRisuCardAttachment,
} from '../../src/core/risu/RisuCardDocument';
import type {
  RisuAssetInfo,
  RisuCardListItem,
  RisuCardSourceLink,
  RisuCardSummary,
  RisuEditableFields,
  RisuEditableLoreEntry,
} from '../../src/core/risu/types';
import { atomicWrite } from './fsUtils';
import { exportImage } from './Images';
import type { ExportSource, FileDialogs } from './ports';
import {
  buildPatchedRisuCardJson,
  buildRisuCharxBytes,
  buildRisuPngBytes,
  parseRisuBytesToSession,
  uniqueZipPath,
  type ActiveRisuSession,
} from './risu/RisuCardArchive';
import { RisuCardStore } from './risu/RisuCardStore';

const MAX_IN_MEMORY_SESSIONS_WITHOUT_DISK = 4;
const MAX_THUMB_CACHE = 120;

export type RisuPackScenesRequest = {
  projectId: string;
  items: Array<{ generationId: string; assetName: string }>;
  format: ExportFormat;
  quality: number;
  processing?: ExportProcessing;
  conflictMode: 'replace' | 'rename';
  setFirstAsPortrait?: boolean;
};

export type RisuPackScenesResult = {
  summary: RisuCardSummary;
  addedCount: number;
  replacedCount: number;
  assetNames: string[];
};

export class RisuWorkspace {
  private session?: ActiveRisuSession;
  private readonly sessions = new Map<string, ActiveRisuSession>();
  private readonly store: RisuCardStore;
  private initialized = false;

  constructor(
    private readonly library: ExportSource,
    private readonly dialog: FileDialogs,
    private readonly onChanged?: (summary: RisuCardSummary | null) => void,
    private readonly options?: {
      cardsDir?: string;
      onListChanged?: (cards: RisuCardListItem[]) => void;
    },
  ) {
    this.store = new RisuCardStore(options?.cardsDir);
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const activeId = await this.store.loadIndex();
    if (activeId) {
      await this.selectCard(activeId).catch(() => undefined);
    }
  }

  private toSummary(session: ActiveRisuSession): RisuCardSummary {
    return {
      sessionId: session.sessionId,
      sourceName: session.sourceName,
      ...(session.sourcePath ? { sourcePath: session.sourcePath } : {}),
      format: session.format,
      dirty: session.dirty,
      fields: structuredClone(session.fields),
      lorebookName: session.lorebookName,
      loreEntries: structuredClone(session.loreEntries),
      assets: structuredClone(session.assets),
      ...(session.portraitAssetId ? { portraitAssetId: session.portraitAssetId } : {}),
      preservedExtras: { ...session.extracted.preservedExtras },
      ...(session.source ? { source: { ...session.source } } : {}),
    };
  }

  listCards(): RisuCardListItem[] {
    return this.store.listCards(this.session?.sessionId);
  }

  cachedSessionCount(): number {
    return this.sessions.size;
  }

  hasPendingWrite(): boolean {
    return this.store.hasPendingWrite();
  }

  private releaseSessionMemory(session: ActiveRisuSession): void {
    this.sessions.delete(session.sessionId);
    session.originalZipEntries.clear();
    session.assetBytes.clear();
    session.removedZipPaths.clear();
    session.thumbCache.clear();
  }

  /** 대기 중인 디바운스 저장을 즉시 기록하고 진행 중인 디스크 쓰기가 끝날 때까지 기다린다. */
  async flush(): Promise<void> {
    await this.store.flush(this.session);
  }

  private activateSession(next: ActiveRisuSession): void {
    const previous = this.session;
    if (previous && previous.sessionId !== next.sessionId) {
      this.store.clearTimer();
      if (this.store.hasDisk) {
        if (this.store.isPendingFor(previous.sessionId)) {
          this.store.enqueuePersist(previous);
        }
        // 디스크 영구 저장소가 있으면 비활성 카드의 바이너리 버퍼를 RAM에서 즉시 해제한다.
        this.releaseSessionMemory(previous);
      } else {
        while (this.sessions.size >= MAX_IN_MEMORY_SESSIONS_WITHOUT_DISK) {
          const oldest = this.sessions.keys().next().value;
          if (!oldest) break;
          const stale = this.sessions.get(oldest);
          if (stale) this.releaseSessionMemory(stale);
          else this.sessions.delete(oldest);
        }
      }
    }
    this.session = next;
    this.sessions.delete(next.sessionId);
    this.sessions.set(next.sessionId, next);
  }

  private syncIndexAndPersist(
    session?: ActiveRisuSession,
    immediate = false,
    insertOptions?: { afterId?: string; folder?: string },
  ): void {
    if (session) {
      this.sessions.delete(session.sessionId);
      this.sessions.set(session.sessionId, session);
    }
    const evictedIds = this.store.recordAndSchedule(
      session,
      immediate,
      () => this.session,
      insertOptions,
    );
    for (const staleId of evictedIds) {
      const cached = this.sessions.get(staleId);
      if (cached) this.releaseSessionMemory(cached);
      else this.sessions.delete(staleId);
    }
  }

  private emit(
    persist = true,
    immediate = false,
    insertOptions?: { afterId?: string; folder?: string },
  ): void {
    if (persist) this.syncIndexAndPersist(this.session, immediate, insertOptions);
    this.onChanged?.(this.getSummary());
    this.options?.onListChanged?.(this.listCards());
  }

  private requireSession(): ActiveRisuSession {
    if (!this.session) throw new Error('열려 있는 Risu 카드가 없습니다.');
    return this.session;
  }

  getSummary(): RisuCardSummary | null {
    return this.session ? this.toSummary(this.session) : null;
  }

  close(): void {
    const previous = this.session;
    this.store.clearTimer();
    if (previous && this.store.hasDisk) {
      if (this.store.isPendingFor(previous.sessionId)) {
        this.store.enqueuePersist(previous);
      }
      this.releaseSessionMemory(previous);
    }
    this.session = undefined;
    this.emit(true, true);
  }

  async selectCard(id: string): Promise<RisuCardSummary> {
    await this.flush();
    if (this.session?.sessionId === id) {
      return this.toSummary(this.session);
    }
    const cached = this.sessions.get(id);
    if (cached) {
      this.activateSession(cached);
      this.store.setActiveId(cached.sessionId);
      this.emit(false);
      if (this.store.hasDisk) {
        this.store.enqueuePersist(undefined);
        await this.store.waitChain();
      }
      return this.toSummary(cached);
    }

    const meta = this.store.findMeta(id);
    if (!meta || !this.store.hasDisk) {
      throw new Error('선택한 Risu 카드를 찾을 수 없습니다.');
    }
    const bytes = await this.store.readCardBytes(id);
    const loaded = parseRisuBytesToSession(meta.sourceName, bytes, undefined, {
      sessionId: meta.id,
      format: meta.format,
      dirty: meta.dirty,
      updatedAt: meta.updatedAt,
      source: meta.source,
    });
    this.activateSession(loaded);
    this.store.setActiveId(loaded.sessionId);
    this.emit(false);
    this.store.enqueuePersist(undefined);
    await this.store.waitChain();
    return this.toSummary(loaded);
  }

  async deleteCard(
    id: string,
  ): Promise<{ summary: RisuCardSummary | null; cards: RisuCardListItem[] }> {
    this.store.clearPendingIf(id);
    await this.flush();
    const cached = this.sessions.get(id);
    if (cached) this.releaseSessionMemory(cached);
    else this.sessions.delete(id);
    const deletingActive = this.session?.sessionId === id;
    await this.store.removeCard(id, !deletingActive);
    if (deletingActive) {
      this.session = undefined;
      const nextId = this.store.mostRecentId();
      if (nextId) {
        await this.selectCard(nextId).catch(() => undefined);
      } else {
        this.store.setActiveId(undefined);
        this.emit(true, true);
      }
    } else {
      this.emit(false);
    }
    return { summary: this.getSummary(), cards: this.listCards() };
  }

  async renameCard(
    id: string,
    rawName: string,
  ): Promise<{ summary: RisuCardSummary | null; cards: RisuCardListItem[] }> {
    const name = rawName.trim();
    if (!name) throw new Error('카드 이름을 입력하십시오.');
    if (this.session?.sessionId === id) {
      this.session.fields.name = name;
      this.session.dirty = true;
      this.emit(true, false);
      return { summary: this.getSummary(), cards: this.listCards() };
    }
    await this.flush();
    const now = new Date().toISOString();
    const cached = this.sessions.get(id);
    if (cached) {
      cached.fields.name = name;
      cached.dirty = true;
      cached.updatedAt = now;
      this.store.updateCardMeta(id, { name, dirty: true, updatedAt: now });
      if (this.store.hasDisk) {
        this.store.enqueuePersist(cached);
        await this.store.waitChain();
      }
      this.options?.onListChanged?.(this.listCards());
      return { summary: this.getSummary(), cards: this.listCards() };
    }
    const meta = this.store.findMeta(id);
    if (!meta || !this.store.hasDisk) {
      throw new Error('이름을 바꿀 Risu 카드를 찾을 수 없습니다.');
    }
    const bytes = await this.store.readCardBytes(id);
    const loaded = parseRisuBytesToSession(meta.sourceName, bytes, undefined, {
      sessionId: meta.id,
      format: meta.format,
      dirty: true,
      updatedAt: now,
      source: meta.source,
    });
    loaded.fields.name = name;
    this.store.updateCardMeta(id, { name, dirty: true, updatedAt: now });
    this.store.enqueuePersist(loaded);
    await this.store.waitChain();
    this.releaseSessionMemory(loaded);
    this.options?.onListChanged?.(this.listCards());
    return { summary: this.getSummary(), cards: this.listCards() };
  }

  async duplicateCard(
    id: string,
  ): Promise<{ summary: RisuCardSummary; cards: RisuCardListItem[] }> {
    await this.flush();
    const meta = this.store.findMeta(id);
    const cached = this.session?.sessionId === id ? this.session : this.sessions.get(id);
    let sourceBytes: Uint8Array;
    let sourceLabel: string;
    let sourceFormat: RisuCardListItem['format'];
    let sourceLink: RisuCardSourceLink | undefined;

    if (cached) {
      sourceBytes = buildRisuCharxBytes(cached);
      sourceLabel = cached.fields.name.trim() || cached.sourceName;
      sourceFormat = cached.format;
      sourceLink = cached.source;
    } else if (meta && this.store.hasDisk) {
      sourceBytes = await this.store.readCardBytes(id);
      sourceLabel = meta.name;
      sourceFormat = meta.format;
      sourceLink = meta.source;
    } else {
      throw new Error('복제할 Risu 카드를 찾을 수 없습니다.');
    }

    const copyName = uniqueName(
      `${sourceLabel} 복사본`,
      this.store.listCards().map((item) => item.name),
    );
    const copyFile = `${sanitizeFilenameStem(copyName)}.charx`;
    const duplicated = parseRisuBytesToSession(copyFile, sourceBytes, undefined, {
      sessionId: randomUUID(),
      format: sourceFormat,
      dirty: true,
      updatedAt: new Date().toISOString(),
      source: sourceLink,
    });
    duplicated.fields.name = copyName;
    duplicated.sourceName = copyFile;
    this.activateSession(duplicated);
    this.emit(true, true, { afterId: id, folder: meta?.folder });
    return { summary: this.toSummary(duplicated), cards: this.listCards() };
  }

  reorderCards(
    ids: string[],
    grabbedId: string,
    targetId: string,
    keepFolder = false,
  ): RisuCardListItem[] {
    if (this.store.reorderCards(ids, grabbedId, targetId, keepFolder)) {
      this.options?.onListChanged?.(this.listCards());
    }
    return this.listCards();
  }

  setCardsFolder(ids: string[], folder?: string): RisuCardListItem[] {
    this.store.setCardsFolder(ids, folder);
    this.options?.onListChanged?.(this.listCards());
    return this.listCards();
  }

  groupCardsIntoFolder(ids: string[], name: string): RisuCardListItem[] {
    this.store.groupCardsIntoFolder(ids, name);
    this.options?.onListChanged?.(this.listCards());
    return this.listCards();
  }

  moveCardsIntoFolder(ids: string[], name: string): RisuCardListItem[] {
    this.store.moveCardsIntoFolder(ids, name);
    this.options?.onListChanged?.(this.listCards());
    return this.listCards();
  }

  renameCardFolder(from: string, to: string): RisuCardListItem[] {
    this.store.renameCardFolder(from, to);
    this.options?.onListChanged?.(this.listCards());
    return this.listCards();
  }

  ungroupCardFolder(name: string): RisuCardListItem[] {
    this.store.ungroupCardFolder(name);
    this.options?.onListChanged?.(this.listCards());
    return this.listCards();
  }

  restoreCardLayout(layout: Array<{ id: string; folder?: string }>): RisuCardListItem[] {
    this.store.restoreCardLayout(layout);
    this.options?.onListChanged?.(this.listCards());
    return this.listCards();
  }

  createNew(name = '새 Risu 캐릭터'): RisuCardSummary {
    const rawCardJson = createBlankCardJson(name.trim() || '새 Risu 캐릭터');
    const extracted = extractRisuDocument(rawCardJson);
    const session: ActiveRisuSession = {
      sessionId: randomUUID(),
      sourceName: `${sanitizeFilenameStem(extracted.fields.name)}.charx`,
      format: 'new',
      dirty: false,
      updatedAt: new Date().toISOString(),
      rawCardJson,
      extracted,
      fields: structuredClone(extracted.fields),
      lorebookName: extracted.lorebookName,
      loreEntries: structuredClone(extracted.loreEntries),
      assets: [],
      originalZipEntries: new Map(),
      assetBytes: new Map(),
      removedZipPaths: new Set(),
      thumbCache: new Map(),
    };
    this.activateSession(session);
    this.emit(true, true);
    return this.toSummary(session);
  }

  createFromDraft(draft: {
    name: string;
    fields?: Partial<RisuEditableFields>;
    lorebookName?: string;
    loreEntries?: Array<{
      name: string;
      keys?: string[];
      content: string;
      enabled?: boolean;
      constant?: boolean;
    }>;
    source?: RisuCardSourceLink;
  }): RisuCardSummary {
    const cleanName = draft.name.trim() || draft.fields?.name?.trim() || '새 Risu 캐릭터';
    const rawCardJson = createBlankCardJson(cleanName);
    const extracted = extractRisuDocument(rawCardJson);
    const session: ActiveRisuSession = {
      sessionId: randomUUID(),
      sourceName: `${sanitizeFilenameStem(cleanName)}.charx`,
      format: 'new',
      dirty: true,
      updatedAt: new Date().toISOString(),
      ...(draft.source ? { source: { ...draft.source } } : {}),
      rawCardJson,
      extracted,
      fields: {
        ...structuredClone(extracted.fields),
        ...(draft.fields ? structuredClone(draft.fields) : {}),
        name: draft.fields?.name?.trim() || cleanName,
      },
      lorebookName: draft.lorebookName?.trim() || extracted.lorebookName,
      loreEntries: draft.loreEntries?.length
        ? draft.loreEntries.map((entry, idx) => ({
            uid: `draft:${idx}:${randomUUID()}`,
            name: entry.name.trim() || `항목 ${idx + 1}`,
            keys: entry.keys?.length
              ? [...entry.keys]
              : entry.name.trim()
                ? [entry.name.trim()]
                : [],
            secondaryKeys: [],
            content: entry.content,
            enabled: entry.enabled !== false,
            constant: entry.constant === true,
            selective: false,
            useRegex: false,
            insertionOrder: 100,
          }))
        : [],
      assets: [],
      originalZipEntries: new Map(),
      assetBytes: new Map(),
      removedZipPaths: new Set(),
      thumbCache: new Map(),
    };
    this.activateSession(session);
    this.emit(true, true);
    return this.toSummary(session);
  }

  async openFromDialog(): Promise<RisuCardSummary | null> {
    const picked = await this.dialog.showOpenDialog({
      title: 'Risu 캐릭터 카드 열기',
      properties: ['openFile'],
      filters: [
        { name: 'Risu 캐릭터 카드 (.charx · .png · .json)', extensions: ['charx', 'png', 'json'] },
      ],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    return this.openFromPath(picked.filePaths[0]);
  }

  async openFromPath(filePath: string): Promise<RisuCardSummary> {
    const bytes = new Uint8Array(await fs.readFile(filePath));
    return this.openFromBytes(path.basename(filePath), bytes, filePath);
  }

  openFromBytes(filename: string, bytes: Uint8Array, sourcePath?: string): RisuCardSummary {
    const session = parseRisuBytesToSession(filename, bytes, sourcePath);
    this.activateSession(session);
    this.emit(true, true);
    return this.toSummary(session);
  }

  updateFields(fields: RisuEditableFields): RisuCardSummary {
    const session = this.requireSession();
    session.fields = structuredClone(fields);
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  updateLorebook(lorebookName: string, loreEntries: RisuEditableLoreEntry[]): RisuCardSummary {
    const session = this.requireSession();
    session.lorebookName = lorebookName;
    session.loreEntries = structuredClone(loreEntries);
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  /** 에이전트 도구용 부분 패치 (기존 값을 보존하면서 요청된 필드/로어만 갱신) */
  patchFromAgent(patch: {
    fields?: Partial<RisuEditableFields>;
    upsertLoreEntries?: Array<{
      name: string;
      keys?: string[];
      secondaryKeys?: string[];
      content: string;
      enabled?: boolean;
      constant?: boolean;
      selective?: boolean;
      useRegex?: boolean;
      insertionOrder?: number;
      activationPercent?: number | null;
    }>;
  }): { summary: RisuCardSummary; changes: string[] } {
    const session = this.requireSession();
    const changes: string[] = [];
    if (patch.fields) {
      const f = patch.fields;
      if (f.name !== undefined) {
        session.fields.name = f.name;
        changes.push('이름');
      }
      if (f.nickname !== undefined) {
        session.fields.nickname = f.nickname;
        changes.push('닉네임');
      }
      if (f.creator !== undefined) {
        session.fields.creator = f.creator;
        changes.push('제작자');
      }
      if (f.characterVersion !== undefined) {
        session.fields.characterVersion = f.characterVersion;
        changes.push('캐릭터 버전');
      }
      if (f.tags !== undefined) {
        session.fields.tags = [...f.tags];
        changes.push('태그');
      }
      if (f.description !== undefined) {
        session.fields.description = f.description;
        changes.push('설명');
      }
      if (f.personality !== undefined) {
        session.fields.personality = f.personality;
        changes.push('성격');
      }
      if (f.scenario !== undefined) {
        session.fields.scenario = f.scenario;
        changes.push('시나리오');
      }
      if (f.firstMessage !== undefined) {
        session.fields.firstMessage = f.firstMessage;
        changes.push('첫 메시지');
      }
      if (f.alternateGreetings !== undefined) {
        session.fields.alternateGreetings = [...f.alternateGreetings];
        changes.push('추가 첫 메시지');
      }
      if (f.exampleMessage !== undefined) {
        session.fields.exampleMessage = f.exampleMessage;
        changes.push('예시 대화');
      }
      if (f.systemPrompt !== undefined) {
        session.fields.systemPrompt = f.systemPrompt;
        changes.push('시스템 프롬프트');
      }
      if (f.postHistoryInstructions !== undefined) {
        session.fields.postHistoryInstructions = f.postHistoryInstructions;
        changes.push('글로벌 노트 덮어쓰기');
      }
      if (f.creatorNotes !== undefined) {
        session.fields.creatorNotes = f.creatorNotes;
        changes.push('제작자 코멘트');
      }
      if (f.additionalText !== undefined) {
        session.fields.additionalText = f.additionalText;
        changes.push('추가 디스크립션');
      }
      if (f.depthPromptDepth !== undefined) {
        session.fields.depthPromptDepth = f.depthPromptDepth;
        changes.push('깊이 프롬프트');
      }
      if (f.depthPromptText !== undefined) {
        session.fields.depthPromptText = f.depthPromptText;
        if (!changes.includes('깊이 프롬프트')) changes.push('깊이 프롬프트');
      }
      if (f.backgroundHTML !== undefined) {
        session.fields.backgroundHTML = f.backgroundHTML;
        changes.push('백그라운드 임베딩');
      }
      if (f.defaultVariables !== undefined) {
        session.fields.defaultVariables = f.defaultVariables;
        changes.push('기본 변수');
      }
      if (f.customModuleToggle !== undefined) {
        session.fields.customModuleToggle = f.customModuleToggle;
        changes.push('커스텀 토글');
      }
    }
    if (patch.upsertLoreEntries?.length) {
      for (const incoming of patch.upsertLoreEntries) {
        const existing = session.loreEntries.find(
          (entry) => entry.name.toLowerCase() === incoming.name.trim().toLowerCase(),
        );
        const clampedOrder =
          incoming.insertionOrder !== undefined
            ? Math.max(0, Math.min(1000, Math.round(incoming.insertionOrder)))
            : undefined;
        const normalizedPercent =
          incoming.activationPercent === null
            ? undefined
            : incoming.activationPercent !== undefined
              ? Math.max(0, Math.min(100, Math.round(incoming.activationPercent)))
              : undefined;
        if (existing) {
          existing.content = incoming.content;
          if (incoming.keys) existing.keys = [...incoming.keys];
          if (incoming.secondaryKeys) existing.secondaryKeys = [...incoming.secondaryKeys];
          if (incoming.enabled !== undefined) existing.enabled = incoming.enabled;
          if (incoming.constant !== undefined) existing.constant = incoming.constant;
          if (incoming.useRegex !== undefined) existing.useRegex = incoming.useRegex;
          if (incoming.selective !== undefined) {
            existing.selective = existing.useRegex ? false : incoming.selective;
          } else if (existing.useRegex) {
            existing.selective = false;
          }
          if (clampedOrder !== undefined) existing.insertionOrder = clampedOrder;
          if (incoming.activationPercent !== undefined) {
            if (normalizedPercent === undefined) delete existing.activationPercent;
            else existing.activationPercent = normalizedPercent;
          }
        } else {
          const useRegex = incoming.useRegex ?? false;
          const selective = useRegex ? false : (incoming.selective ?? false);
          session.loreEntries.push({
            uid: `new:${randomUUID()}`,
            name: incoming.name.trim(),
            keys: incoming.keys ? [...incoming.keys] : [incoming.name.trim()],
            secondaryKeys: incoming.secondaryKeys ? [...incoming.secondaryKeys] : [],
            content: incoming.content,
            enabled: incoming.enabled ?? true,
            constant: incoming.constant ?? false,
            selective,
            useRegex,
            insertionOrder: clampedOrder ?? 100,
            ...(normalizedPercent !== undefined ? { activationPercent: normalizedPercent } : {}),
          });
        }
      }
      changes.push(`로어북 ${patch.upsertLoreEntries.length}개 항목`);
    }
    session.dirty = true;
    this.emit();
    return { summary: this.toSummary(session), changes };
  }

  async getAssetThumbnail(assetId: string): Promise<string | null> {
    const session = this.requireSession();
    const cached = session.thumbCache.get(assetId);
    if (cached) return cached;
    const bytes = session.assetBytes.get(assetId);
    if (!bytes) return null;
    try {
      const thumb = await sharp(Buffer.from(bytes))
        .resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
      const dataUrl = `data:image/webp;base64,${thumb.toString('base64')}`;
      if (session.thumbCache.size >= MAX_THUMB_CACHE) {
        const oldest = session.thumbCache.keys().next().value;
        if (oldest !== undefined) session.thumbCache.delete(oldest);
      }
      session.thumbCache.set(assetId, dataUrl);
      return dataUrl;
    } catch {
      const asset = session.assets.find((item) => item.id === assetId);
      const mime = mimeFromExt(asset?.ext ?? 'png');
      return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
    }
  }

  getAssetFullDataUrl(
    assetId: string,
  ): { dataUrl: string; filename: string; name: string; mime: string } | null {
    const session = this.requireSession();
    const asset = session.assets.find((item) => item.id === assetId);
    const bytes = session.assetBytes.get(assetId);
    if (!asset || !bytes) return null;
    const mime = mimeFromExt(asset.ext);
    return {
      dataUrl: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`,
      filename: `${sanitizeFilenameStem(asset.name)}.${asset.ext}`,
      name: asset.name,
      mime,
    };
  }

  getAgentAttachment(): RisuCardAttachment | undefined {
    if (!this.session) return undefined;
    const summary = this.toSummary(this.session);
    const portrait = summary.portraitAssetId
      ? (this.getAssetFullDataUrl(summary.portraitAssetId) ?? undefined)
      : undefined;
    return toRisuCardAttachment(summary, portrait);
  }

  private takenZipPaths(session: ActiveRisuSession): Set<string> {
    const set = new Set<string>(['card.json']);
    for (const p of session.originalZipEntries.keys()) {
      if (!session.removedZipPaths.has(p.toLowerCase())) set.add(p.toLowerCase());
    }
    for (const asset of session.assets) {
      if (asset.zipPath) set.add(asset.zipPath.toLowerCase());
    }
    return set;
  }

  async addAssetsFromDialog(): Promise<RisuCardSummary | null> {
    this.requireSession();
    const picked = await this.dialog.showOpenDialog({
      title: '카드 에셋 이미지 추가',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '이미지', extensions: ['png', 'webp', 'avif', 'jpg', 'jpeg', 'gif'] }],
    });
    if (picked.canceled || !picked.filePaths.length) return null;

    const files = [];
    for (const filePath of picked.filePaths)
      files.push({ name: path.basename(filePath), bytes: await fs.readFile(filePath) });
    return this.addAssetFiles(files);
  }

  addAssetFiles(files: Array<{ name: string; bytes: Uint8Array }>): RisuCardSummary {
    const session = this.requireSession();
    const taken = this.takenZipPaths(session);
    for (const { name: filePath, bytes } of files) {
      const ext = extFromPath(filePath);
      if (!isImageExt(ext)) continue;
      const stem = path.basename(filePath, path.extname(filePath));
      const zipPath = uniqueZipPath(taken, 'assets/other/images', stem, ext);
      const id = `asset-add-${randomUUID()}`;
      session.assets.push({
        id,
        name: stem,
        type: 'x-risu-asset',
        ext,
        uri: `embeded://${zipPath}`,
        zipPath,
        isImage: true,
        byteSize: bytes.length,
        source: 'added',
      });
      session.assetBytes.set(id, bytes);
    }
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  async addAssetFromBuffer(input: {
    buffer: Buffer;
    assetName: string;
    format?: ExportFormat;
    quality?: number;
    conflictMode?: 'replace' | 'rename';
    setAsPortrait?: boolean;
  }): Promise<{
    summary: RisuCardSummary;
    assetId: string;
    assetName: string;
    format: ExportFormat;
    byteSize: number;
    replaced: boolean;
    isPortrait: boolean;
  }> {
    const session = this.requireSession();
    const format: ExportFormat = input.format ?? 'webp';
    const quality = input.quality ?? 90;
    const conflictMode = input.conflictMode ?? 'replace';
    const converted = new Uint8Array(await exportImage(input.buffer, format, quality));
    const cleanName = sanitizeFilenameStem(input.assetName);
    const taken = this.takenZipPaths(session);

    if (input.setAsPortrait) {
      this.setPortraitBytes(converted, format);
    }

    const existing = session.assets.find(
      (asset) => asset.type !== 'icon' && asset.name.toLowerCase() === cleanName.toLowerCase(),
    );
    if (existing && conflictMode === 'replace') {
      if (existing.zipPath) session.removedZipPaths.add(existing.zipPath.toLowerCase());
      const nextPath = uniqueZipPath(taken, 'assets/other/images', cleanName, format);
      session.removedZipPaths.delete(nextPath.toLowerCase());
      existing.ext = format;
      existing.zipPath = nextPath;
      existing.uri = `embeded://${nextPath}`;
      existing.isImage = true;
      existing.byteSize = converted.length;
      existing.source = 'replaced';
      session.assetBytes.set(existing.id, converted);
      session.thumbCache.delete(existing.id);
      session.dirty = true;
      this.emit();
      return {
        summary: this.toSummary(session),
        assetId: existing.id,
        assetName: existing.name,
        format,
        byteSize: converted.length,
        replaced: true,
        isPortrait: Boolean(input.setAsPortrait),
      };
    }

    const existingNames = new Set(session.assets.map((item) => item.name.toLowerCase()));
    let finalName = cleanName;
    for (let suffix = 2; existingNames.has(finalName.toLowerCase()); suffix += 1) {
      finalName = `${cleanName}_${suffix}`;
    }
    const zipPath = uniqueZipPath(taken, 'assets/other/images', finalName, format);
    const id = `asset-ext-${randomUUID()}`;
    session.assets.push({
      id,
      name: finalName,
      type: 'x-risu-asset',
      ext: format,
      uri: `embeded://${zipPath}`,
      zipPath,
      isImage: true,
      byteSize: converted.length,
      source: 'added',
    });
    session.assetBytes.set(id, converted);
    session.dirty = true;
    this.emit();
    return {
      summary: this.toSummary(session),
      assetId: id,
      assetName: finalName,
      format,
      byteSize: converted.length,
      replaced: false,
      isPortrait: Boolean(input.setAsPortrait),
    };
  }

  async replacePortraitFromDialog(): Promise<RisuCardSummary | null> {
    this.requireSession();
    const picked = await this.dialog.showOpenDialog({
      title: '캐릭터 아이콘 이미지 선택',
      properties: ['openFile'],
      filters: [{ name: '이미지', extensions: ['png', 'webp', 'avif', 'jpg', 'jpeg'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const filePath = picked.filePaths[0];
    const bytes = new Uint8Array(await fs.readFile(filePath));
    const ext = extFromPath(filePath);
    return this.setPortraitBytes(bytes, ext);
  }

  setPortraitBytes(bytes: Uint8Array, ext: string): RisuCardSummary {
    const session = this.requireSession();
    const existing = session.portraitAssetId
      ? session.assets.find((item) => item.id === session.portraitAssetId)
      : session.assets.find((item) => item.type === 'icon' && item.name === 'main');

    if (existing) {
      if (existing.zipPath) session.removedZipPaths.add(existing.zipPath.toLowerCase());
      const nextPath = `assets/icon/images/main.${ext}`;
      session.removedZipPaths.delete(nextPath.toLowerCase());
      existing.ext = ext;
      existing.zipPath = nextPath;
      existing.uri = `embeded://${nextPath}`;
      existing.isImage = true;
      existing.byteSize = bytes.length;
      existing.source = 'replaced';
      session.assetBytes.set(existing.id, bytes);
      session.thumbCache.delete(existing.id);
      session.portraitAssetId = existing.id;
    } else {
      const nextPath = `assets/icon/images/main.${ext}`;
      const id = `asset-portrait-${randomUUID()}`;
      session.assets.unshift({
        id,
        name: 'main',
        type: 'icon',
        ext,
        uri: `embeded://${nextPath}`,
        zipPath: nextPath,
        isImage: true,
        byteSize: bytes.length,
        source: 'added',
      });
      session.assetBytes.set(id, bytes);
      session.portraitAssetId = id;
    }
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  setAssetAsPortrait(assetId: string): RisuCardSummary {
    const session = this.requireSession();
    const asset = session.assets.find((item) => item.id === assetId);
    const bytes = session.assetBytes.get(assetId);
    if (!asset || !bytes || !asset.isImage) {
      throw new Error('초상화로 지정할 이미지 에셋을 찾을 수 없습니다.');
    }
    return this.setPortraitBytes(bytes, asset.ext);
  }

  renameAsset(assetId: string, rawName: string): RisuCardSummary {
    const session = this.requireSession();
    const name = rawName.trim();
    if (!name) throw new Error('에셋 이름을 입력하십시오.');
    const asset = session.assets.find((item) => item.id === assetId);
    if (!asset) throw new Error('에셋을 찾을 수 없습니다.');
    asset.name = name;
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  deleteAssets(assetIds: string[]): RisuCardSummary {
    const session = this.requireSession();
    const targets = new Set(assetIds);
    const kept: RisuAssetInfo[] = [];
    for (const asset of session.assets) {
      if (targets.has(asset.id)) {
        if (asset.zipPath) session.removedZipPaths.add(asset.zipPath.toLowerCase());
        session.assetBytes.delete(asset.id);
        session.thumbCache.delete(asset.id);
        if (session.portraitAssetId === asset.id) session.portraitAssetId = undefined;
      } else {
        kept.push(asset);
      }
    }
    session.assets = kept;
    if (!session.portraitAssetId) {
      session.portraitAssetId =
        session.assets.find((item) => item.type === 'icon' && item.isImage)?.id ??
        session.assets.find((item) => item.isImage)?.id;
    }
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  async packProjectScenes(request: RisuPackScenesRequest): Promise<RisuPackScenesResult> {
    const session = this.requireSession();
    if (!request.items.length) throw new Error('카드에 담을 이미지가 없습니다.');
    const records = await this.library.listGenerations(request.projectId);
    const byId = new Map(records.map((record) => [record.id, record]));
    const taken = this.takenZipPaths(session);
    const existingNames = new Set(session.assets.map((item) => item.name.toLowerCase()));

    let addedCount = 0;
    let replacedCount = 0;
    const assetNames: string[] = [];

    for (let i = 0; i < request.items.length; i += 1) {
      const item = request.items[i];
      const record = byId.get(item.generationId);
      if (!record) continue;
      const source = await fs.readFile(
        await this.library.resolveProjectReal(request.projectId, record.file),
      );
      const converted = new Uint8Array(
        await exportImage(source, request.format, request.quality, request.processing),
      );
      const cleanName = sanitizeFilenameStem(item.assetName);

      if (i === 0 && request.setFirstAsPortrait && !session.portraitAssetId) {
        this.setPortraitBytes(converted, request.format);
      }

      const existing = session.assets.find(
        (asset) => asset.type !== 'icon' && asset.name.toLowerCase() === cleanName.toLowerCase(),
      );
      if (existing && request.conflictMode === 'replace') {
        if (existing.zipPath) session.removedZipPaths.add(existing.zipPath.toLowerCase());
        const nextPath = uniqueZipPath(taken, 'assets/other/images', cleanName, request.format);
        session.removedZipPaths.delete(nextPath.toLowerCase());
        existing.ext = request.format;
        existing.zipPath = nextPath;
        existing.uri = `embeded://${nextPath}`;
        existing.isImage = true;
        existing.byteSize = converted.length;
        existing.source = 'replaced';
        session.assetBytes.set(existing.id, converted);
        session.thumbCache.delete(existing.id);
        replacedCount += 1;
        assetNames.push(existing.name);
        continue;
      }

      let finalName = cleanName;
      for (let suffix = 2; existingNames.has(finalName.toLowerCase()); suffix += 1) {
        finalName = `${cleanName}_${suffix}`;
      }
      existingNames.add(finalName.toLowerCase());
      const zipPath = uniqueZipPath(taken, 'assets/other/images', finalName, request.format);
      const id = `asset-scene-${randomUUID()}`;
      session.assets.push({
        id,
        name: finalName,
        type: 'x-risu-asset',
        ext: request.format,
        uri: `embeded://${zipPath}`,
        zipPath,
        isImage: true,
        byteSize: converted.length,
        source: 'added',
      });
      session.assetBytes.set(id, converted);
      addedCount += 1;
      assetNames.push(finalName);
    }

    session.dirty = true;
    this.emit();
    return {
      summary: this.toSummary(session),
      addedCount,
      replacedCount,
      assetNames,
    };
  }

  async buildCardBytes(targetFormat: 'charx' | 'png' | 'json') {
    const session = this.requireSession();
    if (targetFormat === 'png') return buildRisuPngBytes(session);
    if (targetFormat === 'json')
      return Buffer.from(JSON.stringify(buildPatchedRisuCardJson(session), null, 2) + '\n');
    return buildRisuCharxBytes(session);
  }

  markExported() {
    this.requireSession().dirty = false;
    this.emit();
  }

  async exportCard(targetFormat: 'charx' | 'png' | 'json'): Promise<string | null> {
    const session = this.requireSession();
    const exportsDir = path.join(this.library.root, 'exports');
    await fs.mkdir(exportsDir, { recursive: true });
    const stem = sanitizeFilenameStem(session.fields.name || 'risu-character');
    const filterMap = {
      charx: { title: 'Risu CHARX 카드 저장', ext: 'charx', label: 'Risu CHARX' },
      png: { title: 'Risu PNG 카드 저장', ext: 'png', label: 'PNG 캐릭터 카드' },
      json: { title: 'Risu JSON 카드 저장', ext: 'json', label: 'JSON 캐릭터 카드' },
    }[targetFormat];

    const picked = await this.dialog.showSaveDialog({
      title: filterMap.title,
      defaultPath: path.join(exportsDir, `${stem}.${filterMap.ext}`),
      filters: [{ name: filterMap.label, extensions: [filterMap.ext] }],
    });
    if (picked.canceled || !picked.filePath) return null;

    await atomicWrite(picked.filePath, await this.buildCardBytes(targetFormat));
    this.markExported();
    return picked.filePath;
  }
}
