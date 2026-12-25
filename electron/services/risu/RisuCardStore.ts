import { promises as fs } from 'node:fs';
import path from 'node:path';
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
  source?: RisuCardSourceLink;
};

type StoredRisuIndex = {
  schemaVersion: 1;
  activeId?: string;
  cards: StoredRisuCardEntry[];
};

function toIndexEntry(session: ActiveRisuSession): StoredRisuCardEntry {
  return {
    id: session.sessionId,
    name: session.fields.name.trim() || session.sourceName,
    sourceName: session.sourceName,
    format: session.format,
    updatedAt: session.updatedAt,
    loreCount: session.loreEntries.length,
    imageAssetCount: session.assets.filter((item) => item.isImage).length,
    dirty: session.dirty,
    ...(session.source ? { source: { ...session.source } } : {}),
  };
}

export class RisuCardStore {
  private index: StoredRisuIndex = { schemaVersion: 1, cards: [] };
  private persistChain: Promise<void> = Promise.resolve();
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
          cards: parsed.cards.filter(
            (entry): entry is StoredRisuCardEntry =>
              Boolean(entry) && typeof entry.id === 'string' && CARD_ID_RE.test(entry.id),
          ),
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
    return [...this.index.cards]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((entry) => ({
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
        .catch(() => undefined);
      return;
    }
    this.persistChain = this.persistChain
      .then(async () => {
        await atomicWrite(idxPath, indexSnapshot);
        for (const stalePath of evictedPaths) {
          await fs.rm(stalePath, { force: true }).catch(() => undefined);
        }
      })
      .catch(() => undefined);
  }

  async flush(activeSession?: ActiveRisuSession): Promise<void> {
    this.clearTimer();
    if (this.dirtyPersistSessionId && activeSession?.sessionId === this.dirtyPersistSessionId) {
      this.enqueuePersist(activeSession);
    } else {
      this.dirtyPersistSessionId = undefined;
    }
    await this.persistChain;
  }

  async waitChain(): Promise<void> {
    await this.persistChain;
  }

  recordAndSchedule(
    session: ActiveRisuSession | undefined,
    immediate: boolean,
    getActiveSession: () => ActiveRisuSession | undefined,
  ): string[] {
    if (!session) {
      this.clearTimer();
      this.dirtyPersistSessionId = undefined;
      this.index.activeId = undefined;
      if (this.cardsDir) this.enqueuePersist(undefined);
      return [];
    }

    session.updatedAt = new Date().toISOString();
    const entry = toIndexEntry(session);
    const next = [entry, ...this.index.cards.filter((item) => item.id !== entry.id)].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
    const evicted = next.slice(MAX_STORED_CARDS).map((item) => item.id);
    this.index.cards = next.slice(0, MAX_STORED_CARDS);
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
