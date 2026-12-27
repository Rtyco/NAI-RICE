import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  AgentContextRefItem,
  AgentMessage,
  AgentSessionSummary,
  AgentTokenUsage,
} from '../../src/core/ai/types';
import { atomicWrite } from './fsUtils';

const MAX_SESSIONS = 50;
const SESSION_ID_RE = /^[a-z0-9-]+$/i;

export type PersistedToolCall = {
  providerId?: string;
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Gemini 3/4 · Vertex AI 멀티턴 도구 호출 시 반드시 되돌려 보내야 하는 서명 */
  thoughtSignature?: string;
};

export type PersistedTurn =
  | {
      role: 'user';
      messageId?: string;
      text: string;
      userTextChars?: number;
      prefixBlocks?: string;
      refs?: AgentContextRefItem[];
      images?: Array<{ data: string; mimeType: string }>;
    }
  | {
      role: 'assistant';
      messageId?: string;
      text: string;
      reasoningContent?: string;
      responseProfile?: string;
      providerBlocks?: Record<string, unknown>[];
      toolCalls?: PersistedToolCall[];
    }
  | {
      role: 'tool';
      messageId?: string;
      callId: string;
      name: string;
      content: string;
      isError?: boolean;
      ref?: AgentContextRefItem;
    };

export type PersistedAgentSession = {
  schemaVersion: 1;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  model: string;
  projectId?: string;
  projectName?: string;
  refCount?: number;
  messages: AgentMessage[];
  conversation: PersistedTurn[];
  totalUsage: AgentTokenUsage;
  totalCostUsd: number;
  totalCacheSavingsUsd: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalUncachedTokens: number;
  lastPromptTokens?: number;
  lastTurnCostUsd?: number;
  lastCacheReadTokens?: number;
  lastCacheWriteTokens?: number;
  lastUncachedTokens?: number;
  lastCacheEventAt?: string;
  compactedCount: number;
};

type SessionIndexEntry = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  model: string;
  projectId?: string;
  projectName?: string;
  refCount?: number;
  totalCostUsd: number;
  totalTokens: number;
};

type SessionIndexFile = {
  schemaVersion: 1;
  activeId?: string;
  sessions: SessionIndexEntry[];
};

function sanitizeTurnForDisk(turn: PersistedTurn): PersistedTurn {
  if (turn.role !== 'user' || !turn.images?.length) return turn;
  // 대용량 썸네일 base64는 디스크 비대화를 막기 위해 생략한다.
  return { ...turn, images: undefined };
}

export class AgentSessionStore {
  private readonly indexPath: string;
  private index: SessionIndexFile = { schemaVersion: 1, sessions: [] };
  private loaded = false;

  constructor(private readonly dir: string) {
    this.indexPath = path.join(dir, 'index.json');
  }

  private sessionFilePath(id: string): string {
    if (!SESSION_ID_RE.test(id)) throw new Error('올바르지 않은 대화 세션 ID입니다.');
    return path.join(this.dir, `${id}.json`);
  }

  async initialize(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await fs.readFile(this.indexPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<SessionIndexFile>;
      if (Array.isArray(parsed.sessions)) {
        this.index = {
          schemaVersion: 1,
          activeId: typeof parsed.activeId === 'string' ? parsed.activeId : undefined,
          sessions: parsed.sessions.filter(
            (entry): entry is SessionIndexEntry =>
              Boolean(entry) && typeof entry.id === 'string' && SESSION_ID_RE.test(entry.id),
          ),
        };
      }
    } catch {
      this.index = { schemaVersion: 1, sessions: [] };
    }
  }

  getActiveId(): string | undefined {
    return this.index.activeId;
  }

  has(id: string): boolean {
    return this.index.sessions.some((entry) => entry.id === id);
  }

  list(activeId?: string): AgentSessionSummary[] {
    const current = activeId ?? this.index.activeId;
    return [...this.index.sessions]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((entry) => ({
        ...entry,
        active: entry.id === current,
      }));
  }

  async load(id: string): Promise<PersistedAgentSession | null> {
    await this.initialize();
    try {
      const raw = await fs.readFile(this.sessionFilePath(id), 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedAgentSession>;
      if (!parsed || typeof parsed.id !== 'string' || !Array.isArray(parsed.messages)) return null;
      return {
        schemaVersion: 1,
        id: parsed.id,
        title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : '새 대화',
        createdAt:
          typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
        updatedAt:
          typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        model: typeof parsed.model === 'string' ? parsed.model : '',
        ...(typeof parsed.projectId === 'string' && parsed.projectId
          ? { projectId: parsed.projectId }
          : {}),
        ...(typeof parsed.projectName === 'string' && parsed.projectName
          ? { projectName: parsed.projectName }
          : {}),
        ...(typeof parsed.refCount === 'number' ? { refCount: parsed.refCount } : {}),
        messages: parsed.messages,
        conversation: Array.isArray(parsed.conversation) ? parsed.conversation : [],
        totalUsage: parsed.totalUsage ?? { inputTokens: 0, outputTokens: 0 },
        totalCostUsd: typeof parsed.totalCostUsd === 'number' ? parsed.totalCostUsd : 0,
        totalCacheSavingsUsd:
          typeof parsed.totalCacheSavingsUsd === 'number' ? parsed.totalCacheSavingsUsd : 0,
        totalCacheReadTokens:
          typeof parsed.totalCacheReadTokens === 'number' ? parsed.totalCacheReadTokens : 0,
        totalCacheWriteTokens:
          typeof parsed.totalCacheWriteTokens === 'number' ? parsed.totalCacheWriteTokens : 0,
        totalUncachedTokens:
          typeof parsed.totalUncachedTokens === 'number' ? parsed.totalUncachedTokens : 0,
        lastPromptTokens:
          typeof parsed.lastPromptTokens === 'number' ? parsed.lastPromptTokens : undefined,
        lastTurnCostUsd:
          typeof parsed.lastTurnCostUsd === 'number' ? parsed.lastTurnCostUsd : undefined,
        lastCacheReadTokens:
          typeof parsed.lastCacheReadTokens === 'number' ? parsed.lastCacheReadTokens : undefined,
        lastCacheWriteTokens:
          typeof parsed.lastCacheWriteTokens === 'number' ? parsed.lastCacheWriteTokens : undefined,
        lastUncachedTokens:
          typeof parsed.lastUncachedTokens === 'number' ? parsed.lastUncachedTokens : undefined,
        lastCacheEventAt:
          typeof parsed.lastCacheEventAt === 'string' ? parsed.lastCacheEventAt : undefined,
        compactedCount: typeof parsed.compactedCount === 'number' ? parsed.compactedCount : 0,
      };
    } catch {
      return null;
    }
  }

  async save(session: PersistedAgentSession, setActive = true): Promise<void> {
    await this.initialize();
    const cleaned: PersistedAgentSession = {
      ...session,
      conversation: session.conversation.map(sanitizeTurnForDisk),
    };
    await atomicWrite(this.sessionFilePath(session.id), JSON.stringify(cleaned, null, 2));

    const entry: SessionIndexEntry = {
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      messageCount: session.messages.length,
      model: session.model,
      ...(session.projectId ? { projectId: session.projectId } : {}),
      ...(session.projectName ? { projectName: session.projectName } : {}),
      ...(session.refCount !== undefined ? { refCount: session.refCount } : {}),
      totalCostUsd: session.totalCostUsd,
      totalTokens: session.totalUsage.inputTokens + session.totalUsage.outputTokens,
    };

    const next = [entry, ...this.index.sessions.filter((item) => item.id !== session.id)].sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt),
    );
    const evicted = next.slice(MAX_SESSIONS);
    this.index.sessions = next.slice(0, MAX_SESSIONS);
    if (setActive) this.index.activeId = session.id;

    await atomicWrite(this.indexPath, JSON.stringify(this.index, null, 2));
    for (const stale of evicted) {
      await fs.rm(this.sessionFilePath(stale.id), { force: true }).catch(() => undefined);
    }
  }

  async setActiveId(id: string | undefined): Promise<void> {
    await this.initialize();
    this.index.activeId = id;
    await atomicWrite(this.indexPath, JSON.stringify(this.index, null, 2));
  }

  async rename(id: string, title: string): Promise<void> {
    await this.initialize();
    const clean = title.trim().slice(0, 80);
    if (!clean) throw new Error('대화 이름을 입력하십시오.');
    const existing = await this.load(id);
    if (existing) {
      existing.title = clean;
      await atomicWrite(this.sessionFilePath(id), JSON.stringify(existing, null, 2));
    }
    this.index.sessions = this.index.sessions.map((entry) =>
      entry.id === id ? { ...entry, title: clean } : entry,
    );
    await atomicWrite(this.indexPath, JSON.stringify(this.index, null, 2));
  }

  async updateProjectLink(id: string, projectId?: string, projectName?: string): Promise<void> {
    await this.initialize();
    const existing = await this.load(id);
    if (existing) {
      existing.projectId = projectId || undefined;
      existing.projectName = projectName || undefined;
      await atomicWrite(this.sessionFilePath(id), JSON.stringify(existing, null, 2));
    }
    this.index.sessions = this.index.sessions.map((entry) =>
      entry.id === id
        ? {
            ...entry,
            projectId: projectId || undefined,
            projectName: projectName || undefined,
          }
        : entry,
    );
    await atomicWrite(this.indexPath, JSON.stringify(this.index, null, 2));
  }

  async delete(id: string): Promise<void> {
    await this.initialize();
    this.index.sessions = this.index.sessions.filter((entry) => entry.id !== id);
    if (this.index.activeId === id) {
      this.index.activeId = this.index.sessions[0]?.id;
    }
    await fs.rm(this.sessionFilePath(id), { force: true }).catch(() => undefined);
    await atomicWrite(this.indexPath, JSON.stringify(this.index, null, 2));
  }
}
