import { promises as fs } from 'node:fs';
import path from 'node:path';
import { moveNextToTarget } from '../../../src/core/model/mutations';
import type {
  RisuCardFormat,
  RisuCardListItem,
  RisuCardSourceLink,
} from '../../../src/core/risu/types';
import { atomicWrite } from '../fsUtils';
import { buildRisuCharxBytes, type ActiveRisuSession } from './RisuCardArchive';

const MAX_STORED_CARDS = 60;
const PERSIST_DEBOUNCE_MS = 450;
const CARD_ID_RE = /^[a-z0-9-]+$/i;

export type StoredRisuCardEntry = {
  id: string;
  name: string;
  sourceName: string;
  format: RisuCardFormat;
  updatedAt: string;
  loreCount: number;
  imageAssetCount: number;
  dirty: boolean;
  folder?: string;
  source?: RisuCardSourceLink;
};

type StoredRisuIndex = {
  schemaVersion: 1;
  activeId?: string;
  cards: StoredRisuCardEntry[];
};

function cleanFolder(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function toIndexEntry(session: ActiveRisuSession, folder?: string): StoredRisuCardEntry {
  const clean = cleanFolder(folder);
  return {
    id: session.sessionId,
    name: session.fields.name.trim() || session.sourceName,
    sourceName: session.sourceName,
    format: session.format,
    updatedAt: session.updatedAt,
    loreCount: session.loreEntries.length,
    imageAssetCount: session.assets.filter((item) => item.isImage).length,
    dirty: session.dirty,
    ...(clean ? { folder: clean } : {}),
    ...(session.source ? { source: { ...session.source } } : {}),
  };
}

function gatherAfter<T extends { id: string }>(list: T[], anchorId: string, rest: T[]): T[] {
  if (!rest.length) return list;
  const moving = new Set(rest.map((item) => item.id));
  const others = list.filter((item) => !moving.has(item.id));
  const at = others.findIndex((item) => item.id === anchorId);
  if (at < 0) return list;
  others.splice(at + 1, 0, ...rest);
  return others;
}

export class RisuCardStore {
  private index: StoredRisuIndex = { schemaVersion: 1, cards: [] };
  private persistChain: Promise<void> = Promise.resolve();
  private writeFailure?: Error;
  private persistTimer?: ReturnType<typeof setTimeout>;
  private dirtyPersistSessionId?: string;

  constructor(private readonly cardsDir?: string) {}

  get hasDisk(): boolean {
    return Boolean(this.cardsDir);
  }

  get activeId(): string | undefined {
    return this.index.activeId;
  }

  private cardFilePath(id: string): string {
    if (!CARD_ID_RE.test(id)) throw new Error('올바르지 않은 Risu 카드 ID입니다.');
    return path.join(this.cardsDir!, `${id}.charx`);
  }

  private indexFilePath(): string {
    return path.join(this.cardsDir!, 'index.json');
  }

  async loadIndex(): Promise<string | undefined> {
    if (!this.cardsDir) return undefined;
    try {
      const raw = await fs.readFile(this.indexFilePath(), 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredRisuIndex>;
      if (Array.isArray(parsed.cards)) {
        this.index = {
          schemaVersion: 1,
          activeId: typeof parsed.activeId === 'string' ? parsed.activeId : undefined,
          cards: parsed.cards
            .filter(
              (entry): entry is StoredRisuCardEntry =>
                Boolean(entry) && typeof entry.id === 'string' && CARD_ID_RE.test(entry.id),
            )
            .map((entry) => {
              const folder = cleanFolder(entry.folder);
              const next = { ...entry };
              delete next.folder;
              return folder ? { ...next, folder } : next;
            }),
        };
      }
    } catch {
      this.index = { schemaVersion: 1, cards: [] };
    }
    return this.index.activeId && this.index.cards.some((c) => c.id === this.index.activeId)
      ? this.index.activeId
      : undefined;
  }

  listCards(activeId?: string): RisuCardListItem[] {
    return this.index.cards.map((entry) => ({
      ...entry,
      active: entry.id === activeId,
    }));
  }

  findMeta(id: string): StoredRisuCardEntry | undefined {
    return this.index.cards.find((item) => item.id === id);
  }

  mostRecentId(): string | undefined {
    return [...this.index.cards].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.id;
  }

  hasPendingWrite(): boolean {
    return Boolean(this.persistTimer || this.dirtyPersistSessionId);
  }

  clearTimer(): void {
    if (!this.persistTimer) return;
    clearTimeout(this.persistTimer);
    this.persistTimer = undefined;
  }

  clearPendingIf(id: string): void {
    if (this.dirtyPersistSessionId !== id) return;
    this.clearTimer();
    this.dirtyPersistSessionId = undefined;
  }

  isPendingFor(id: string): boolean {
    return this.dirtyPersistSessionId === id;
  }

  enqueuePersist(session?: ActiveRisuSession, evictedIds: string[] = []): void {
    if (!this.cardsDir) return;
    const indexSnapshot = JSON.stringify(this.index, null, 2);
    const idxPath = this.indexFilePath();
    const evictedPaths = evictedIds.map((id) => this.cardFilePath(id));
    if (session) {
      const snapshotBytes = buildRisuCharxBytes(session);
      const cardPath = this.cardFilePath(session.sessionId);
      if (this.dirtyPersistSessionId === session.sessionId) {
        this.dirtyPersistSessionId = undefined;
      }
      this.persistChain = this.persistChain
        .then(async () => {
          await atomicWrite(cardPath, snapshotBytes);
          await atomicWrite(idxPath, indexSnapshot);
          for (const stalePath of evictedPaths) {
            await fs.rm(stalePath, { force: true }).catch(() => undefined);
          }
        })
        .catch((error: unknown) => {
          this.writeFailure =
            error instanceof Error ? error : new Error('카드를 저장하지 못했습니다.');
        });
      return;
    }
    this.persistChain = this.persistChain
      .then(async () => {
        await atomicWrite(idxPath, indexSnapshot);
        for (const stalePath of evictedPaths) {
          await fs.rm(stalePath, { force: true }).catch(() => undefined);
        }
      })
      .catch((error: unknown) => {
        this.writeFailure =
          error instanceof Error ? error : new Error('카드를 저장하지 못했습니다.');
      });
  }

  async flush(activeSession?: ActiveRisuSession): Promise<void> {
    this.clearTimer();
    if (this.dirtyPersistSessionId && activeSession?.sessionId === this.dirtyPersistSessionId) {
      this.enqueuePersist(activeSession);
    } else {
      this.dirtyPersistSessionId = undefined;
    }
    await this.waitChain();
  }

  async waitChain(): Promise<void> {
    await this.persistChain;
    const failure = this.writeFailure;
    this.writeFailure = undefined;
    if (failure) throw failure;
  }

  recordAndSchedule(
    session: ActiveRisuSession | undefined,
    immediate: boolean,
    getActiveSession: () => ActiveRisuSession | undefined,
    insertOptions?: { afterId?: string; folder?: string },
  ): string[] {
    if (!session) {
      this.clearTimer();
      this.dirtyPersistSessionId = undefined;
      this.index.activeId = undefined;
      if (this.cardsDir) this.enqueuePersist(undefined);
      return [];
    }

    const previous = Date.parse(session.updatedAt);
    session.updatedAt = new Date(
      Math.max(Date.now(), Number.isFinite(previous) ? previous + 1 : 0),
    ).toISOString();
    const existingIndex = this.index.cards.findIndex((item) => item.id === session.sessionId);
    const existingFolder =
      existingIndex >= 0 ? this.index.cards[existingIndex].folder : insertOptions?.folder;
    const entry = toIndexEntry(session, existingFolder);

    let next: StoredRisuCardEntry[];
    if (existingIndex >= 0) {
      // 편집 중에는 사용자가 배치한 목록 순서를 유지한다.
      next = this.index.cards.map((item, idx) => (idx === existingIndex ? entry : item));
    } else if (insertOptions?.afterId) {
      const afterIndex = this.index.cards.findIndex((item) => item.id === insertOptions.afterId);
      next = [...this.index.cards];
      if (afterIndex >= 0) next.splice(afterIndex + 1, 0, entry);
      else next.unshift(entry);
    } else {
      next = [entry, ...this.index.cards];
    }

    const evicted: string[] = [];
    if (next.length > MAX_STORED_CARDS) {
      for (let idx = next.length - 1; idx >= 0 && next.length > MAX_STORED_CARDS; idx -= 1) {
        if (next[idx].id === session.sessionId) continue;
        evicted.push(next[idx].id);
        next.splice(idx, 1);
      }
    }

    this.index.cards = next;
    this.index.activeId = session.sessionId;

    if (this.cardsDir) {
      this.clearTimer();
      if (immediate || evicted.length > 0) {
        this.enqueuePersist(session, evicted);
      } else {
        this.dirtyPersistSessionId = session.sessionId;
        this.persistTimer = setTimeout(() => {
          this.persistTimer = undefined;
          const current = getActiveSession();
          if (current && this.dirtyPersistSessionId === current.sessionId) {
            this.enqueuePersist(current);
          }
        }, PERSIST_DEBOUNCE_MS);
        this.persistTimer.unref?.();
      }
    }
    return evicted;
  }

  updateCardMeta(
    id: string,
    patch: Partial<Pick<StoredRisuCardEntry, 'name' | 'dirty' | 'updatedAt'>>,
  ): void {
    this.index.cards = this.index.cards.map((item) =>
      item.id === id ? { ...item, ...patch } : item,
    );
  }

  reorderCards(ids: string[], grabbedId: string, targetId: string, keepFolder = false): boolean {
    const moved = moveNextToTarget(this.index.cards, ids, grabbedId, targetId);
    if (!moved) return false;
    if (keepFolder) {
      this.index.cards = moved;
    } else {
      const target = moved.find((item) => item.id === targetId);
      const moving = new Set(ids);
      const targetFolder = cleanFolder(target?.folder);
      this.index.cards = moved.map((item) => {
        if (!moving.has(item.id)) return item;
        const next = { ...item };
        delete next.folder;
        return targetFolder ? { ...next, folder: targetFolder } : next;
      });
    }
    this.enqueuePersist(undefined);
    return true;
  }

  setCardsFolder(ids: string[], folder: string | undefined): void {
    const moving = new Set(ids);
    const clean = cleanFolder(folder);
    this.index.cards = this.index.cards.map((item) => {
      if (!moving.has(item.id)) return item;
      const next = { ...item };
      delete next.folder;
      return clean ? { ...next, folder: clean } : next;
    });
    this.enqueuePersist(undefined);
  }

  groupCardsIntoFolder(ids: string[], name: string): void {
    const clean = cleanFolder(name);
    if (!clean) return;
    const chosen = this.index.cards.filter((item) => ids.includes(item.id));
    if (!chosen.length) return;
    const [first, ...rest] = chosen;
    this.index.cards = gatherAfter(this.index.cards, first.id, rest);
    this.setCardsFolder(ids, clean);
  }

  moveCardsIntoFolder(ids: string[], name: string): void {
    const clean = cleanFolder(name);
    if (!clean) return;
    const moving = new Set(ids);
    const members = this.index.cards.filter(
      (item) => item.folder === clean && !moving.has(item.id),
    );
    if (members.length) {
      this.index.cards = gatherAfter(
        this.index.cards,
        members[members.length - 1].id,
        this.index.cards.filter((item) => moving.has(item.id)),
      );
    }
    this.setCardsFolder(ids, clean);
  }

  renameCardFolder(from: string, to: string): void {
    const clean = cleanFolder(to);
    if (!clean || clean === from) return;
    const ids = this.index.cards.filter((item) => item.folder === from).map((item) => item.id);
    if (!ids.length) return;
    this.setCardsFolder(ids, clean);
  }

  ungroupCardFolder(name: string): void {
    const ids = this.index.cards.filter((item) => item.folder === name).map((item) => item.id);
    if (!ids.length) return;
    this.setCardsFolder(ids, undefined);
  }

  restoreCardLayout(layout: Array<{ id: string; folder?: string }>): void {
    const byId = new Map(this.index.cards.map((item) => [item.id, item]));
    const placed = new Set<string>();
    const restored: StoredRisuCardEntry[] = [];
    for (const spec of layout) {
      const existing = byId.get(spec.id);
      if (!existing || placed.has(spec.id)) continue;
      placed.add(spec.id);
      const next = { ...existing };
      delete next.folder;
      const folder = cleanFolder(spec.folder);
      restored.push(folder ? { ...next, folder } : next);
    }
    for (const item of this.index.cards) {
      if (!placed.has(item.id)) restored.push(item);
    }
    this.index.cards = restored;
    this.enqueuePersist(undefined);
  }

  setActiveId(id: string | undefined): void {
    this.index.activeId = id;
  }

  async readCardBytes(id: string): Promise<Uint8Array> {
    return new Uint8Array(await fs.readFile(this.cardFilePath(id)));
  }

  async removeCard(id: string, writeIndexNow: boolean): Promise<void> {
    this.index.cards = this.index.cards.filter((item) => item.id !== id);
    if (this.cardsDir && CARD_ID_RE.test(id)) {
      await fs.rm(this.cardFilePath(id), { force: true }).catch(() => undefined);
    }
    if (writeIndexNow && this.cardsDir) {
      await atomicWrite(this.indexFilePath(), JSON.stringify(this.index, null, 2)).catch(
        () => undefined,
      );
    }
  }
}
