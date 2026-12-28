import type { AgentDraft } from '../../src/core/ai/types';
import { profileKey } from '../../src/core/ai/responseSettings';
import { randomUUID } from 'node:crypto';
import { DEFAULT_AGENT_SETTINGS } from '../../src/core/ai/types';
import { AgentRunLimits, stepLimit } from './ai/AgentRunLimits';
import { sortTargetLinks } from '../../src/core/ai/agentLinks';
import {
  calculateTurnCost,
  calibrateBreakdown,
  effectiveContextLimit,
  estimateTextTokens,
  formatSessionMarkdown,
  resolveModelSpec,
  sumBreakdown,
} from '../../src/core/ai/agentMetrics';
import { buildAgentSystemPrompt } from '../../src/core/ai/agentPrompt';
import { requiresApiKey, validateAgentEndpointUrl } from '../../src/core/ai/agentSecurity';
import type {
  AgentAutoScope,
  AgentCacheStatus,
  AgentContextRefItem,
  AgentContextSummary,
  AgentCostSource,
  AgentCustomPricing,
  AgentMentionRef,
  AgentMessage,
  AgentModelListResult,
  AgentPendingPlan,
  AgentPlanResponse,
  AgentSessionMetrics,
  AgentSessionState,
  AgentSessionSummary,
  AgentSettings,
  AgentTargetLink,
  AgentTokenUsage,
  AgentToolStep,
  McpSettings,
  RisuCardAttachment,
  ToolExecutionPolicy,
} from '../../src/core/ai/types';
import { AGENT_CONTEXT_TOOL_NAMES } from '../../src/core/ai/toolCatalog';
import { formatRisuCardForAgent } from '../../src/core/importers/RisuCard';
import { AgentSessionStore, type PersistedAgentSession } from './AgentSessionStore';
import type { AiKeyVault } from './AiKeyVault';
import type { AiTools, McpToolDefinition } from './AiTools';
import {
  addTotalUsage,
  ASK_PLAN_TOOL_DEFINITION,
  buildUserTurnRefs,
  COMPACT_SYSTEM_PROMPT,
  deriveSessionTitle,
  extractStepTargets,
  extractToolRef,
  formatContextBlock,
  parseAskPlanArgs,
  toMessageUsage,
  toolKindOf,
  truncateToolPayload,
  type InternalToolCall,
  type InternalTurn,
  type ProviderResponse,
  type RawProviderUsage,
} from './ai/AiAgentHelpers';
import {
  callAgentProvider,
  fetchProviderModels,
  testProviderConnection,
  type FetchLike,
  type VertexTokenCache,
} from './ai/AiProviderClients';

export { ASK_PLAN_TOOL_DEFINITION };

const ANTHROPIC_CACHE_TTL_SEC = 300;
const IMAGE_TOKENS_ESTIMATE = 420;
const MAX_MODEL_META_CACHE = 200;
const MAX_RECENT_IMAGE_TURNS = 2;

export type AiAgentDeps = {
  tools: Pick<AiTools, 'definitions' | 'callTool' | 'undoActivity'>;
  vault: Pick<AiKeyVault, 'readProviderKey'>;
  getSettings: () => { agent: AgentSettings; mcp: McpSettings };
  /** 지정하면 대화 세션을 디스크에 자동 저장·복원한다. */
  sessionsDir?: string;
  onDraft?: (draft: AgentDraft) => void;
  onStateChanged?: (state: AgentSessionState) => void;
  fetchImpl?: FetchLike;
};

export class AiAgentService {
  private readonly fetchImpl: FetchLike;
  private readonly sessionStore?: AgentSessionStore;
  private readonly modelMetaCache = new Map<
    string,
    { contextWindow?: number; pricing?: AgentCustomPricing; supportedParameters?: string[] }
  >();
  private sessionId: string = randomUUID();
  private sessionTitle = '새 대화';
  private sessionCreatedAt = new Date().toISOString();
  private sessionProjectId?: string;
  private sessionProjectName?: string;
  private conversation: InternalTurn[] = [];
  private state: AgentSessionState = {
    sessionId: this.sessionId,
    sessionTitle: this.sessionTitle,
    messages: [],
    running: false,
    stepCount: 0,
    maxSteps: DEFAULT_AGENT_SETTINGS.maxSteps,
    totalUsage: { inputTokens: 0, outputTokens: 0 },
    conversationTurns: 0,
    estimatedChars: 0,
    compactedCount: 0,
  };
  private totalCostUsd = 0;
  private totalCacheSavingsUsd = 0;
  private totalCacheReadTokens = 0;
  private totalCacheWriteTokens = 0;
  private totalUncachedTokens = 0;
  private lastPromptTokens?: number;
  private lastTurnCostUsd = 0;
  private lastCostSource: AgentCostSource = 'unknown';
  private lastCacheReadTokens = 0;
  private lastCacheWriteTokens = 0;
  private lastUncachedTokens = 0;
  private lastCacheEventAt?: string;

  private abortController?: AbortController;
  private pendingResolver?: {
    stepId: string;
    resolve: (approved: boolean) => void;
  };
  private pendingPlanResolver?: {
    planId: string;
    resolve: (response: AgentPlanResponse) => void;
  };
  private cacheModelMeta(
    id: string,
    meta: { contextWindow?: number; pricing?: AgentCustomPricing; supportedParameters?: string[] },
  ): void {
    this.modelMetaCache.delete(id);
    this.modelMetaCache.set(id, meta);
    while (this.modelMetaCache.size > MAX_MODEL_META_CACHE) {
      const oldest = this.modelMetaCache.keys().next().value;
      if (oldest === undefined) break;
      this.modelMetaCache.delete(oldest);
    }
  }

  /** 오래된 턴의 인라인 base64 이미지를 RAM에서 정리해 힙·전송 페이로드 비대화를 막는다. */
  private trimOldConversationImages(): void {
    let kept = 0;
    for (let i = this.conversation.length - 1; i >= 0; i -= 1) {
      const turn = this.conversation[i];
      if (turn.role !== 'user' || !turn.images?.length) continue;
      kept += 1;
      if (kept > MAX_RECENT_IMAGE_TURNS) {
        const count = turn.images.length;
        const note = `[이전 이미지 ${count}장은 메모리 절약을 위해 정리됨]`;
        this.conversation[i] = {
          ...turn,
          text: turn.text.includes(note) ? turn.text : `${turn.text}\n${note}`.trim(),
          images: undefined,
        };
      }
    }
  }

  private readonly vertexTokenCache: VertexTokenCache = {};

  constructor(private readonly deps: AiAgentDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    if (deps.sessionsDir) {
      this.sessionStore = new AgentSessionStore(deps.sessionsDir);
    }
  }

  async initialize(): Promise<void> {
    if (!this.sessionStore) return;
    await this.sessionStore.initialize();
    const activeId = this.sessionStore.getActiveId();
    if (!activeId) return;
    const loaded = await this.sessionStore.load(activeId);
    if (loaded) this.applyLoadedSession(loaded);
  }

  clearVertexTokenCache(): void {
    this.vertexTokenCache.current = undefined;
  }

  private applyLoadedSession(session: PersistedAgentSession): void {
    this.sessionId = session.id;
    this.sessionTitle = session.title;
    this.sessionCreatedAt = session.createdAt;
    this.sessionProjectId = session.projectId;
    this.sessionProjectName = session.projectName;
    this.conversation = structuredClone(session.conversation);
    this.totalCostUsd = session.totalCostUsd;
    this.totalCacheSavingsUsd = session.totalCacheSavingsUsd;
    this.totalCacheReadTokens = session.totalCacheReadTokens;
    this.totalCacheWriteTokens = session.totalCacheWriteTokens;
    this.totalUncachedTokens = session.totalUncachedTokens;
    this.lastPromptTokens = session.lastPromptTokens;
    this.lastTurnCostUsd = session.lastTurnCostUsd ?? 0;
    this.lastCacheReadTokens = session.lastCacheReadTokens ?? 0;
    this.lastCacheWriteTokens = session.lastCacheWriteTokens ?? 0;
    this.lastUncachedTokens = session.lastUncachedTokens ?? 0;
    this.lastCacheEventAt = session.lastCacheEventAt;
    this.state = {
      sessionId: session.id,
      sessionTitle: session.title,
      messages: structuredClone(session.messages),
      running: false,
      stepCount: 0,
      maxSteps: stepLimit(this.deps.getSettings().agent),
      totalUsage: structuredClone(session.totalUsage),
      conversationTurns: this.conversation.length,
      estimatedChars: this.measureConversationChars(),
      compactedCount: session.compactedCount,
    };
    this.refreshStateMetadata();
  }

  private toPersistedSession(): PersistedAgentSession {
    const { agent } = this.deps.getSettings();
    const activeRefs = this.computeActiveReferences();
    return {
      schemaVersion: 1,
      id: this.sessionId,
      title: this.sessionTitle,
      createdAt: this.sessionCreatedAt,
      updatedAt: new Date().toISOString(),
      model: agent.model,
      ...(this.sessionProjectId ? { projectId: this.sessionProjectId } : {}),
      ...(this.sessionProjectName ? { projectName: this.sessionProjectName } : {}),
      refCount: activeRefs.length,
      messages: structuredClone(this.state.messages),
      conversation: structuredClone(this.conversation),
      totalUsage: structuredClone(this.state.totalUsage),
      totalCostUsd: this.totalCostUsd,
      totalCacheSavingsUsd: this.totalCacheSavingsUsd,
      totalCacheReadTokens: this.totalCacheReadTokens,
      totalCacheWriteTokens: this.totalCacheWriteTokens,
      totalUncachedTokens: this.totalUncachedTokens,
      lastPromptTokens: this.lastPromptTokens,
      lastTurnCostUsd: this.lastTurnCostUsd,
      lastCacheReadTokens: this.lastCacheReadTokens,
      lastCacheWriteTokens: this.lastCacheWriteTokens,
      lastUncachedTokens: this.lastUncachedTokens,
      lastCacheEventAt: this.lastCacheEventAt,
      compactedCount: this.state.compactedCount ?? 0,
    };
  }

  private async persistCurrent(force = false): Promise<void> {
    if (!this.sessionStore) return;
    if (!force && this.state.messages.length === 0 && !this.sessionStore.has(this.sessionId))
      return;
    await this.sessionStore.save(this.toPersistedSession(), true).catch(() => undefined);
  }

  private computeActiveReferences(): AgentContextRefItem[] {
    const byKey = new Map<string, AgentContextRefItem>();
    for (const turn of this.conversation) {
      if (turn.role === 'user' && turn.refs?.length) {
        for (const ref of turn.refs) {
          const prev = byKey.get(ref.key);
          byKey.set(ref.key, {
            ...ref,
            approxTokens: (prev?.approxTokens ?? 0) + (ref.approxTokens ?? 0),
          });
        }
      } else if (turn.role === 'tool' && turn.ref) {
        const prev = byKey.get(turn.ref.key);
        byKey.set(turn.ref.key, {
          ...turn.ref,
          approxTokens: (prev?.approxTokens ?? 0) + (turn.ref.approxTokens ?? 0),
        });
      }
    }
    return [...byKey.values()];
  }

  private measureConversationChars(): number {
    let total = 0;
    for (const turn of this.conversation) {
      if (turn.role === 'user') {
        total += turn.text.length + (turn.images?.length ?? 0) * 1200;
      } else if (turn.role === 'assistant') {
        total += turn.text.length;
        for (const call of turn.toolCalls ?? []) {
          total += call.name.length + JSON.stringify(call.args).length;
        }
      } else {
        total += turn.content.length;
      }
    }
    return total;
  }

  private computeMetrics(): AgentSessionMetrics {
    const { agent, mcp } = this.deps.getSettings();
    const systemPrompt = buildAgentSystemPrompt(agent, mcp.tagValidation);
    const definitions = this.deps.tools
      .definitions()
      .filter((def) => !AGENT_CONTEXT_TOOL_NAMES.has(def.name));
    const liveMeta = this.modelMetaCache.get(profileKey(agent));
    const spec = resolveModelSpec({
      provider: agent.provider,
      baseUrl: agent.baseUrl,
      model: agent.model,
      customPricing: agent.customPricing,
      liveMetadata: liveMeta,
    });
    const { limit, source: limitSource } = effectiveContextLimit(agent, spec);

    const raw = {
      system: estimateTextTokens(systemPrompt),
      tools: estimateTextTokens(JSON.stringify(definitions)),
      user: 0,
      attachments: 0,
      assistant: 0,
      toolResults: 0,
      images: 0,
    };

    for (const turn of this.conversation) {
      if (turn.role === 'user') {
        if (turn.prefixBlocks) {
          raw.attachments += estimateTextTokens(turn.prefixBlocks);
          const userPart = turn.text.slice(turn.prefixBlocks.length).trim();
          raw.user += estimateTextTokens(userPart);
        } else if (turn.userTextChars !== undefined) {
          const totalTok = estimateTextTokens(turn.text);
          const ratio =
            turn.text.length > 0 ? Math.min(1, turn.userTextChars / turn.text.length) : 1;
          const userTok = Math.round(totalTok * ratio);
          raw.user += userTok;
          raw.attachments += Math.max(0, totalTok - userTok);
        } else {
          raw.user += estimateTextTokens(turn.text);
        }
        if (turn.images?.length) {
          raw.images += turn.images.length * IMAGE_TOKENS_ESTIMATE;
        }
      } else if (turn.role === 'assistant') {
        raw.assistant += estimateTextTokens(turn.text);
        for (const call of turn.toolCalls ?? []) {
          raw.assistant += estimateTextTokens(`${call.name}(${JSON.stringify(call.args)})`);
        }
      } else {
        raw.toolResults += estimateTextTokens(turn.content);
      }
    }

    const breakdown = calibrateBreakdown(raw, this.lastPromptTokens);
    const currentContextTokens = sumBreakdown(breakdown);
    const usageRatio = limit > 0 ? Math.min(1.5, currentContextTokens / limit) : 0;

    const lastInputSum =
      this.lastCacheReadTokens + this.lastCacheWriteTokens + this.lastUncachedTokens;
    const lastHitRate = lastInputSum > 0 ? this.lastCacheReadTokens / lastInputSum : 0;

    let cacheStatus: AgentCacheStatus = 'miss';
    let ttlSeconds: number | undefined;
    if (spec.isLocal) {
      cacheStatus = 'local';
    } else if (!agent.enablePromptCaching) {
      cacheStatus = 'disabled';
    } else if (this.lastCacheReadTokens > 0 || this.lastCacheWriteTokens > 0) {
      if (agent.provider === 'anthropic' && this.lastCacheEventAt) {
        const elapsedSec = Math.floor((Date.now() - Date.parse(this.lastCacheEventAt)) / 1000);
        const remaining = Math.max(0, ANTHROPIC_CACHE_TTL_SEC - elapsedSec);
        ttlSeconds = remaining;
        cacheStatus = remaining === 0 ? 'expired' : this.lastCacheReadTokens > 0 ? 'hit' : 'write';
      } else {
        cacheStatus = this.lastCacheReadTokens > 0 ? 'hit' : 'write';
      }
    }

    const costSource: AgentCostSource =
      this.lastCostSource === 'exact' ? 'exact' : spec.isLocal ? 'local' : spec.pricingSource;
    const alertLimitUsd = Math.max(0, agent.costAlertUsd ?? 0);
    const alertExceeded = alertLimitUsd > 0 && this.totalCostUsd >= alertLimitUsd;
    const autoCompactSuggested =
      this.conversation.length >= 2 && usageRatio >= (agent.autoCompactPercent || 85) / 100;

    return {
      contextWindow: limit,
      modelContextWindow: spec.contextWindow,
      contextLimitSource: limitSource,
      currentContextTokens,
      usageRatio,
      breakdown,
      cache: {
        status: cacheStatus,
        lastHitRate,
        lastReadTokens: this.lastCacheReadTokens,
        lastWriteTokens: this.lastCacheWriteTokens,
        lastUncachedTokens: this.lastUncachedTokens,
        totalReadTokens: this.totalCacheReadTokens,
        totalWriteTokens: this.totalCacheWriteTokens,
        totalUncachedTokens: this.totalUncachedTokens,
        totalSavingsUsd: this.totalCacheSavingsUsd,
        lastCacheEventAt: this.lastCacheEventAt,
        ttlSeconds,
      },
      cost: {
        totalUsd: this.totalCostUsd,
        lastTurnUsd: this.lastTurnCostUsd,
        savingsUsd: this.totalCacheSavingsUsd,
        source: costSource,
        pricing: spec.pricing,
        alertLimitUsd,
        alertExceeded,
      },
      autoCompactSuggested,
    };
  }

  private refreshStateMetadata(): void {
    this.state.sessionId = this.sessionId;
    this.state.sessionTitle = this.sessionTitle;
    this.state.projectId = this.sessionProjectId;
    this.state.projectName = this.sessionProjectName;
    this.state.activeReferences = this.computeActiveReferences();
    this.state.conversationTurns = this.conversation.length;
    this.state.estimatedChars = this.measureConversationChars();
    this.state.metrics = this.computeMetrics();
  }

  getState(): AgentSessionState {
    this.refreshStateMetadata();
    return structuredClone(this.state);
  }

  refreshMetrics(): void {
    if (this.state.running) return;
    this.emit();
  }

  async listSessions(): Promise<AgentSessionSummary[]> {
    if (!this.sessionStore) {
      return [
        {
          id: this.sessionId,
          title: this.sessionTitle,
          createdAt: this.sessionCreatedAt,
          updatedAt: new Date().toISOString(),
          messageCount: this.state.messages.length,
          model: this.deps.getSettings().agent.model,
          ...(this.sessionProjectId ? { projectId: this.sessionProjectId } : {}),
          ...(this.sessionProjectName ? { projectName: this.sessionProjectName } : {}),
          refCount: this.computeActiveReferences().length,
          totalCostUsd: this.totalCostUsd,
          totalTokens: this.state.totalUsage.inputTokens + this.state.totalUsage.outputTokens,
          active: true,
        },
      ];
    }
    await this.sessionStore.initialize();
    return this.sessionStore.list(this.sessionId);
  }

  async switchSession(id: string): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 대화를 전환할 수 없습니다.');
    }
    if (!this.sessionStore) throw new Error('대화 기록 저장소가 비활성화되어 있습니다.');
    await this.persistCurrent();
    const target = await this.sessionStore.load(id);
    if (!target) throw new Error('선택한 대화 기록을 찾을 수 없습니다.');
    this.applyLoadedSession(target);
    await this.sessionStore.setActiveId(id);
    this.emit();
    return this.getState();
  }

  async renameSession(id: string, title: string): Promise<AgentSessionSummary[]> {
    const clean = title.trim().slice(0, 80);
    if (!clean) throw new Error('대화 이름을 입력하십시오.');
    if (id === this.sessionId) {
      this.sessionTitle = clean;
      this.emit();
    }
    if (this.sessionStore) {
      await this.sessionStore.rename(id, clean);
    }
    return this.listSessions();
  }

  async deleteSession(
    id: string,
  ): Promise<{ state: AgentSessionState; sessions: AgentSessionSummary[] }> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 대화를 삭제할 수 없습니다.');
    }
    if (this.sessionStore) {
      await this.sessionStore.delete(id);
    }
    if (id === this.sessionId) {
      const nextId = this.sessionStore?.getActiveId();
      const loaded = nextId && this.sessionStore ? await this.sessionStore.load(nextId) : null;
      if (loaded) {
        this.applyLoadedSession(loaded);
        this.emit();
      } else {
        this.resetInMemory();
        this.emit();
      }
    }
    return { state: this.getState(), sessions: await this.listSessions() };
  }

  exportMarkdown(): string {
    const { agent } = this.deps.getSettings();
    return formatSessionMarkdown({
      title: this.sessionTitle,
      model: agent.model,
      state: this.getState(),
    });
  }

  private emit(): void {
    this.refreshStateMetadata();
    this.deps.onStateChanged?.(structuredClone(this.state));
  }

  stop(): void {
    this.abortController?.abort();
    if (this.pendingResolver) {
      const resolver = this.pendingResolver;
      this.pendingResolver = undefined;
      resolver.resolve(false);
    }
    if (this.pendingPlanResolver) {
      const resolver = this.pendingPlanResolver;
      this.pendingPlanResolver = undefined;
      resolver.resolve({ planId: resolver.planId, cancelled: true });
    }
    delete this.state.responseId;
    this.state.running = false;
    this.state.pendingApproval = undefined;
    this.state.pendingPlan = undefined;
    this.state.activePlan = undefined;
    this.emit();
  }

  async createSession(input?: {
    title?: string;
    projectId?: string;
    projectName?: string;
  }): Promise<{ state: AgentSessionState; sessions: AgentSessionSummary[] }> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 새 대화를 만들 수 없습니다.');
    }
    await this.persistCurrent();
    const existingList = await this.listSessions();
    const defaultTitle = input?.title?.trim()
      ? input.title.trim().slice(0, 80)
      : input?.projectName?.trim()
        ? `${input.projectName.trim()} 대화 ${existingList.filter((s) => s.projectId === input.projectId).length + 1}`
        : `새 대화 ${existingList.length + 1}`;
    this.resetInMemory();
    this.sessionTitle = defaultTitle.slice(0, 80);
    this.sessionProjectId = input?.projectId || undefined;
    this.sessionProjectName = input?.projectName || undefined;
    this.emit();
    await this.persistCurrent(true);
    return { state: this.getState(), sessions: await this.listSessions() };
  }

  async linkSessionProject(input: {
    sessionId?: string;
    projectId?: string;
    projectName?: string;
  }): Promise<{ state: AgentSessionState; sessions: AgentSessionSummary[] }> {
    const targetId = input.sessionId || this.sessionId;
    const projectId = input.projectId?.trim() || undefined;
    const projectName = projectId ? input.projectName?.trim() || undefined : undefined;
    if (targetId === this.sessionId) {
      this.sessionProjectId = projectId;
      this.sessionProjectName = projectName;
      this.emit();
      await this.persistCurrent(true);
    } else if (this.sessionStore) {
      await this.sessionStore.updateProjectLink(targetId, projectId, projectName);
    }
    return { state: this.getState(), sessions: await this.listSessions() };
  }

  private resetInMemory(): void {
    this.sessionId = randomUUID();
    this.sessionTitle = '새 대화';
    this.sessionCreatedAt = new Date().toISOString();
    this.sessionProjectId = undefined;
    this.sessionProjectName = undefined;
    this.conversation = [];
    this.totalCostUsd = 0;
    this.totalCacheSavingsUsd = 0;
    this.totalCacheReadTokens = 0;
    this.totalCacheWriteTokens = 0;
    this.totalUncachedTokens = 0;
    this.lastPromptTokens = undefined;
    this.lastTurnCostUsd = 0;
    this.lastCostSource = 'unknown';
    this.lastCacheReadTokens = 0;
    this.lastCacheWriteTokens = 0;
    this.lastUncachedTokens = 0;
    this.lastCacheEventAt = undefined;
    this.state = {
      sessionId: this.sessionId,
      sessionTitle: this.sessionTitle,
      messages: [],
      running: false,
      stepCount: 0,
      maxSteps: stepLimit(this.deps.getSettings().agent),
      totalUsage: { inputTokens: 0, outputTokens: 0 },
      conversationTurns: 0,
      estimatedChars: 0,
      compactedCount: 0,
    };
  }

  reset(): AgentSessionState {
    const hadMessages = this.state.messages.length > 0;
    this.stop();
    if (hadMessages) {
      void this.persistCurrent();
    }
    this.resetInMemory();
    if (this.sessionStore) {
      void this.sessionStore.setActiveId(undefined).catch(() => undefined);
    }
    this.emit();
    return this.getState();
  }

  private recordTurnUsage(raw: RawProviderUsage, limits?: AgentRunLimits): AgentTokenUsage {
    const { agent } = this.deps.getSettings();
    const spec = resolveModelSpec({
      provider: agent.provider,
      baseUrl: agent.baseUrl,
      model: agent.model,
      customPricing: agent.customPricing,
      liveMetadata: this.modelMetaCache.get(profileKey(agent)),
    });
    const cost = calculateTurnCost(
      {
        inputTokens: raw.inputTokens,
        outputTokens: raw.outputTokens,
        uncachedInputTokens: raw.uncachedInputTokens,
        cacheReadTokens: raw.cacheReadTokens,
        cacheWriteTokens: raw.cacheWriteTokens,
        reasoningTokens: raw.reasoningTokens,
      },
      spec,
      raw.exactCostUsd,
    );

    limits?.record(raw, cost);
    this.state.totalUsage = addTotalUsage(this.state.totalUsage, raw);
    this.totalCostUsd += cost.costUsd;
    this.totalCacheSavingsUsd += cost.cacheSavingsUsd;
    this.totalCacheReadTokens += raw.cacheReadTokens;
    this.totalCacheWriteTokens += raw.cacheWriteTokens;
    this.totalUncachedTokens += raw.uncachedInputTokens;

    if (raw.inputTokens > 0) this.lastPromptTokens = raw.inputTokens;
    this.lastTurnCostUsd = cost.costUsd;
    this.lastCostSource = cost.source;
    this.lastCacheReadTokens = raw.cacheReadTokens;
    this.lastCacheWriteTokens = raw.cacheWriteTokens;
    this.lastUncachedTokens = raw.uncachedInputTokens;
    if (raw.cacheReadTokens > 0 || raw.cacheWriteTokens > 0) {
      this.lastCacheEventAt = new Date().toISOString();
    }
    return toMessageUsage(raw, cost);
  }

  async compact(focus?: string): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('이전 에이전트 요청이 아직 실행 중입니다.');
    }
    if (!this.conversation.length) {
      throw new Error('압축할 대화가 없습니다.');
    }

    const { agent } = this.deps.getSettings();
    const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
    if (!endpoint.ok) throw new Error(endpoint.error);
    if (!agent.model.trim()) throw new Error('AI 에이전트 설정에서 모델 이름을 입력하십시오.');
    const apiKey = await this.deps.vault.readProviderKey(agent.provider, agent);
    if (requiresApiKey(agent.provider, agent.baseUrl) && !apiKey) {
      throw new Error(
        agent.provider === 'copilot'
          ? '에이전트 설정에서 GitHub에 먼저 로그인하십시오.'
          : 'AI 에이전트 설정에서 API 키를 먼저 저장하십시오.',
      );
    }

    this.state.running = true;
    this.state.stepCount = 1;
    this.state.maxSteps = 1;
    this.state.lastError = undefined;
    this.state.pendingApproval = undefined;
    this.emit();

    const controller = new AbortController();
    this.abortController = controller;
    try {
      await this.runCompactPass(agent, endpoint.url, apiKey, controller.signal, focus);
    } finally {
      if (this.abortController === controller) this.abortController = undefined;
      delete this.state.responseId;
      this.state.running = false;
      this.state.pendingApproval = undefined;
      this.emit();
      await this.persistCurrent();
    }
    return this.getState();
  }

  private async runCompactPass(
    agent: AgentSettings,
    endpointUrl: string,
    apiKey: string | undefined,
    signal: AbortSignal,
    focus?: string,
    automatic = false,
    limits?: AgentRunLimits,
  ): Promise<boolean> {
    const beforeTurns = this.conversation.length;
    const beforeChars = this.measureConversationChars();
    const focusLine = focus?.trim()
      ? `\n\n특히 다음 항목을 우선 보존하십시오: ${focus.trim()}`
      : '';
    const compactPrompt = `위 대화 전체를 이어서 작업할 수 있게 핵심 요약으로 압축하십시오.${focusLine}`;

    const savedConversation = this.conversation;
    this.conversation = [...savedConversation, { role: 'user', text: compactPrompt }];

    try {
      const reply = await this.callProvider(
        agent,
        endpointUrl,
        apiKey,
        [],
        signal,
        COMPACT_SYSTEM_PROMPT,
      );
      if (reply.failure) throw new Error(reply.failure);
      if (signal.aborted) {
        this.conversation = savedConversation;
        return false;
      }

      const summary = reply.text.trim();
      if (!summary) {
        this.conversation = savedConversation;
        throw new Error('압축 요약을 생성하지 못했습니다.');
      }

      const sysMsgId = randomUUID();
      // 다음 요청에서 Gemini/Anthropic의 role 교차 규칙을 지키기 위해 user → assistant 쌍으로 보관한다.
      this.conversation = [
        { role: 'user', messageId: sysMsgId, text: `[이전 대화 압축 요약]\n${summary}` },
        {
          role: 'assistant',
          messageId: sysMsgId,
          text: '이전 대화 요약을 확인했습니다. 이어서 진행하겠습니다.',
        },
      ];
      for (const prev of this.state.messages) {
        prev.compacted = true;
      }
      const afterChars = this.measureConversationChars();
      const usage = this.recordTurnUsage(reply.usage, limits);
      // 압축 직후 컨텍스트 크기가 줄었으므로 다음 실측 전까지 새 추정치로 표시한다.
      this.lastPromptTokens = undefined;
      this.state.compactedCount = (this.state.compactedCount ?? 0) + 1;
      this.state.messages.push({
        id: sysMsgId,
        role: 'system',
        text: `${automatic ? '컨텍스트 임계치 도달로 대화를 자동 압축했습니다' : '대화를 압축했습니다'} (${beforeTurns}턴 · 약 ${beforeChars.toLocaleString()}자 → 약 ${afterChars.toLocaleString()}자).\n\n${summary}`,
        timestamp: new Date().toISOString(),
        ...(usage.inputTokens || usage.outputTokens ? { usage } : {}),
      });
      return true;
    } catch (error) {
      this.conversation = savedConversation;
      if (!(error instanceof Error && error.name === 'AbortError')) {
        const message = error instanceof Error ? error.message : String(error);
        this.state.lastError = message;
        this.state.messages.push({
          id: randomUUID(),
          role: 'system',
          text: '',
          error: `대화 압축 실패: ${message}`,
          timestamp: new Date().toISOString(),
        });
      }
      return false;
    }
  }

  markActivityUndone(activityId: string): void {
    let changed = false;
    for (const message of this.state.messages) {
      for (const step of message.steps ?? []) {
        if (step.activityId === activityId) {
          step.undone = true;
          step.undoable = false;
          changed = true;
        }
      }
    }
    if (changed) {
      this.emit();
      void this.persistCurrent();
    }
  }

  private async undoStepsInMessages(messages: AgentMessage[]): Promise<number> {
    const ids: string[] = [];
    for (const msg of messages) {
      for (const step of msg.steps ?? []) {
        if (step.undoable && !step.undone && step.activityId) {
          ids.push(step.activityId);
        }
      }
    }
    let undoneCount = 0;
    for (let i = ids.length - 1; i >= 0; i -= 1) {
      try {
        await this.deps.tools.undoActivity(ids[i]);
        this.markActivityUndone(ids[i]);
        undoneCount += 1;
      } catch {
        // 이미 취소되었거나 스택 밖인 항목은 건너뛴다.
      }
    }
    return undoneCount;
  }

  private findFirstTurnIndex(messageId: string): number {
    return this.conversation.findIndex((turn) => turn.messageId === messageId);
  }

  private findLastTurnIndex(messageId: string): number {
    for (let i = this.conversation.length - 1; i >= 0; i -= 1) {
      if (this.conversation[i].messageId === messageId) return i;
    }
    return -1;
  }

  async editAssistantMessage(input: {
    messageId: string;
    text: string;
  }): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 메시지를 수정할 수 없습니다.');
    }
    const msg = this.state.messages.find((item) => item.id === input.messageId);
    if (!msg || msg.role !== 'assistant') {
      throw new Error('수정할 AI 응답 메시지를 찾을 수 없습니다.');
    }
    if (msg.compacted) {
      throw new Error('이미 압축된 이전 메시지는 수정할 수 없습니다.');
    }
    const nextText = input.text.trim();
    if (!nextText && !msg.steps?.length) {
      throw new Error('메시지 내용을 입력하십시오.');
    }
    const turn = this.conversation.find(
      (item) => item.role === 'assistant' && item.messageId === msg.id,
    );
    if (!turn || turn.role !== 'assistant') {
      throw new Error('현재 컨텍스트에 없는 메시지는 수정할 수 없습니다.');
    }
    msg.text = nextText;
    msg.edited = true;
    turn.text = nextText;
    delete turn.providerBlocks;
    delete turn.reasoningContent;
    for (const call of turn.toolCalls ?? []) delete call.thoughtSignature;
    this.lastPromptTokens = undefined;
    this.emit();
    await this.persistCurrent();
    return this.getState();
  }

  async editUserMessage(input: {
    messageId: string;
    text: string;
    undoActivities?: boolean;
  }): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 메시지를 수정할 수 없습니다.');
    }
    const nextText = input.text.trim();
    if (!nextText) throw new Error('메시지 내용을 입력하십시오.');

    const msgIdx = this.state.messages.findIndex((item) => item.id === input.messageId);
    if (msgIdx === -1 || this.state.messages[msgIdx].role !== 'user') {
      throw new Error('수정할 사용자 메시지를 찾을 수 없습니다.');
    }
    const targetMsg = this.state.messages[msgIdx];
    if (targetMsg.compacted) {
      throw new Error('이미 압축된 이전 메시지는 수정할 수 없습니다.');
    }
    const convIdx = this.findFirstTurnIndex(targetMsg.id);
    if (convIdx === -1) {
      throw new Error('현재 컨텍스트에 없는 메시지는 수정할 수 없습니다.');
    }

    const originalTurn = this.conversation[convIdx];
    const preservedPrefix = originalTurn.role === 'user' ? originalTurn.prefixBlocks : undefined;
    const preservedRefs = originalTurn.role === 'user' ? originalTurn.refs : undefined;

    if (input.undoActivities) {
      await this.undoStepsInMessages(this.state.messages.slice(msgIdx));
    }

    this.state.messages = this.state.messages.slice(0, msgIdx);
    this.conversation = this.conversation.slice(0, convIdx);
    this.lastPromptTokens = undefined;

    return this.sendMessageInternal({
      text: nextText,
      preservedPrefix,
      refs: preservedRefs,
      cardName: targetMsg.cardName,
      mentions: targetMsg.mentions,
      edited: true,
    });
  }

  async regenerate(input?: {
    messageId?: string;
    undoActivities?: boolean;
  }): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('이전 에이전트 요청이 아직 실행 중입니다.');
    }

    let targetIdx = -1;
    if (input?.messageId) {
      targetIdx = this.state.messages.findIndex((item) => item.id === input.messageId);
    } else {
      for (let i = this.state.messages.length - 1; i >= 0; i -= 1) {
        if (this.state.messages[i].role === 'assistant') {
          targetIdx = i;
          break;
        }
      }
    }
    if (targetIdx === -1) {
      throw new Error('재생성할 AI 응답이 없습니다.');
    }
    if (this.state.messages[targetIdx].compacted) {
      throw new Error('이미 압축된 이전 응답은 재생성할 수 없습니다.');
    }

    // 이 응답을 유발한 직전 사용자 메시지를 찾는다.
    let userIdx = -1;
    for (let i = targetIdx - 1; i >= 0; i -= 1) {
      if (this.state.messages[i].role === 'user') {
        userIdx = i;
        break;
      }
    }
    if (userIdx === -1 || this.state.messages[userIdx].compacted) {
      throw new Error('재생성 기준이 될 사용자 메시지를 찾을 수 없습니다.');
    }

    const userMsg = this.state.messages[userIdx];
    const userTurnIdx = this.findLastTurnIndex(userMsg.id);
    if (userTurnIdx === -1) {
      throw new Error('현재 컨텍스트에서 기준 메시지를 찾을 수 없습니다.');
    }

    if (input?.undoActivities) {
      await this.undoStepsInMessages(this.state.messages.slice(userIdx + 1));
    }

    this.state.messages = this.state.messages.slice(0, userIdx + 1);
    this.conversation = this.conversation.slice(0, userTurnIdx + 1);
    this.lastPromptTokens = undefined;

    return this.runAgentLoop();
  }

  async rewindTo(input: {
    messageId: string;
    includeTarget?: boolean;
    undoActivities?: boolean;
  }): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 대화를 되돌릴 수 없습니다.');
    }
    const msgIdx = this.state.messages.findIndex((item) => item.id === input.messageId);
    if (msgIdx === -1) throw new Error('대상 메시지를 찾을 수 없습니다.');
    const targetMsg = this.state.messages[msgIdx];
    if (targetMsg.compacted) {
      throw new Error('이미 압축된 이전 지점으로는 되돌릴 수 없습니다.');
    }

    const cutMsgIdx = input.includeTarget ? msgIdx : msgIdx + 1;
    const convIdx = input.includeTarget
      ? this.findFirstTurnIndex(targetMsg.id)
      : this.findLastTurnIndex(targetMsg.id) + 1;
    if (convIdx < 0) {
      throw new Error('현재 컨텍스트에서 되돌릴 지점을 찾을 수 없습니다.');
    }

    if (input.undoActivities) {
      await this.undoStepsInMessages(this.state.messages.slice(cutMsgIdx));
    }

    this.state.messages = this.state.messages.slice(0, cutMsgIdx);
    this.conversation = this.conversation.slice(0, convIdx);
    this.lastPromptTokens = undefined;
    this.state.lastError = undefined;
    this.emit();
    await this.persistCurrent();
    return this.getState();
  }

  async forkFrom(input: {
    messageId: string;
  }): Promise<{ state: AgentSessionState; sessions: AgentSessionSummary[] }> {
    if (this.state.running) {
      throw new Error('응답 실행 중에는 대화를 분기할 수 없습니다.');
    }
    const msgIdx = this.state.messages.findIndex((item) => item.id === input.messageId);
    if (msgIdx === -1) throw new Error('분기할 기준 메시지를 찾을 수 없습니다.');
    const targetMsg = this.state.messages[msgIdx];
    if (targetMsg.compacted) {
      throw new Error('이미 압축된 이전 지점에서는 분기할 수 없습니다.');
    }
    const lastTurnIdx = this.findLastTurnIndex(targetMsg.id);
    if (lastTurnIdx === -1) {
      throw new Error('현재 컨텍스트에서 분기 지점을 찾을 수 없습니다.');
    }

    await this.persistCurrent();

    const forkedMessages = structuredClone(this.state.messages.slice(0, msgIdx + 1));
    const forkedConversation = structuredClone(this.conversation.slice(0, lastTurnIdx + 1));
    const baseTitle = this.sessionTitle.replace(/\s*\(분기\)$/, '');

    this.sessionId = randomUUID();
    this.sessionTitle = `${baseTitle} (분기)`.slice(0, 80);
    this.sessionCreatedAt = new Date().toISOString();
    this.conversation = forkedConversation;
    this.totalCostUsd = 0;
    this.totalCacheSavingsUsd = 0;
    this.totalCacheReadTokens = 0;
    this.totalCacheWriteTokens = 0;
    this.totalUncachedTokens = 0;
    this.lastPromptTokens = undefined;
    this.lastTurnCostUsd = 0;
    this.lastCacheReadTokens = 0;
    this.lastCacheWriteTokens = 0;
    this.lastUncachedTokens = 0;
    this.lastCacheEventAt = undefined;
    this.state = {
      sessionId: this.sessionId,
      sessionTitle: this.sessionTitle,
      messages: forkedMessages,
      running: false,
      stepCount: 0,
      maxSteps: stepLimit(this.deps.getSettings().agent),
      totalUsage: { inputTokens: 0, outputTokens: 0 },
      conversationTurns: forkedConversation.length,
      estimatedChars: this.measureConversationChars(),
      compactedCount: this.state.compactedCount ?? 0,
    };

    this.emit();
    await this.persistCurrent(true);
    return { state: this.getState(), sessions: await this.listSessions() };
  }

  resolveApproval(stepId: string, approved: boolean): void {
    if (!this.pendingResolver || this.pendingResolver.stepId !== stepId) return;
    const resolver = this.pendingResolver;
    this.pendingResolver = undefined;
    this.state.pendingApproval = undefined;
    this.emit();
    resolver.resolve(approved);
  }

  resolvePlan(response: AgentPlanResponse): void {
    if (!this.pendingPlanResolver || this.pendingPlanResolver.planId !== response.planId) return;
    const resolver = this.pendingPlanResolver;
    this.pendingPlanResolver = undefined;
    this.state.pendingPlan = undefined;
    this.emit();
    resolver.resolve(response);
  }

  private buildPolicy(agent: AgentSettings, mcp: McpSettings): ToolExecutionPolicy {
    return {
      source: 'agent',
      allowWrite: agent.allowWrite,
      allowGenerate: agent.allowGenerate,
      allowExport: agent.allowExport,
      allowImageTransfer: agent.allowImageTransfer,
      allowRisuCardRead: true,
      tagValidation: mcp.tagValidation,
      freeOnly: mcp.freeOnly,
      pauseOnEnqueue: mcp.pauseOnEnqueue,
      maxBatchCount: mcp.maxBatchCount,
    };
  }

  async listModels(): Promise<AgentModelListResult> {
    const { agent } = this.deps.getSettings();
    const apiKey = await this.deps.vault.readProviderKey(agent.provider, agent);
    const { result, updatedMeta } = await fetchProviderModels({
      fetchImpl: this.fetchImpl,
      agent,
      apiKey,
      onModelMeta: (id, meta) => {
        const key = profileKey({ ...agent, model: id });
        this.cacheModelMeta(key, meta);
      },
    });
    if (updatedMeta) this.emit();
    return result;
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    const { agent } = this.deps.getSettings();
    const apiKey = await this.deps.vault.readProviderKey(agent.provider, agent);
    return testProviderConnection({
      fetchImpl: this.fetchImpl,
      vertexCache: this.vertexTokenCache,
      agent,
      apiKey,
    });
  }

  async sendMessage(input: {
    text: string;
    context?: AgentContextSummary;
    card?: RisuCardAttachment;
    mentions?: AgentMentionRef[];
    mentionContext?: string;
    planMode?: boolean;
  }): Promise<AgentSessionState> {
    const promptText = input.text.trim();
    if (!promptText && !input.card) {
      throw new Error('메시지를 입력하거나 Risu 카드를 첨부하십시오.');
    }
    const { agent } = this.deps.getSettings();
    const usePlan = Boolean(input.planMode ?? agent.planMode);
    const prefixParts = [
      usePlan
        ? '<plan_mode_request>쓰기·생성 도구를 실행하기 전에 먼저 ask_plan을 1회 호출하여 목표 단계와 핵심 옵션을 확인한 뒤, 선택된 단계까지 중간 중단 없이 진행하십시오.</plan_mode_request>'
        : '',
      agent.includeContext ? formatContextBlock(input.context) : '',
      input.mentionContext?.trim() || '',
      input.card ? formatRisuCardForAgent(input.card) : '',
    ].filter(Boolean);
    const refs = buildUserTurnRefs({
      includeContext: agent.includeContext,
      context: input.context,
      card: input.card,
      mentions: input.mentions,
      mentionContext: input.mentionContext,
    });

    if (!this.sessionProjectId && input.context?.projectId) {
      this.sessionProjectId = input.context.projectId;
      this.sessionProjectName = input.context.projectName;
    }

    return this.sendMessageInternal({
      text: promptText || `${input.card!.name} 카드를 분석해 주십시오.`,
      preservedPrefix: prefixParts.join('\n\n') || undefined,
      refs: refs.length ? refs : undefined,
      cardName: input.card ? `${input.card.name} (${input.card.sourceName})` : undefined,
      mentions: input.mentions?.length ? input.mentions : undefined,
    });
  }

  private async sendMessageInternal(input: {
    text: string;
    preservedPrefix?: string;
    refs?: AgentContextRefItem[];
    cardName?: string;
    mentions?: AgentMentionRef[];
    edited?: boolean;
  }): Promise<AgentSessionState> {
    if (this.state.running) {
      throw new Error('이전 에이전트 요청이 아직 실행 중입니다.');
    }

    const { agent } = this.deps.getSettings();
    const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
    if (!endpoint.ok) throw new Error(endpoint.error);
    if (!agent.model.trim()) throw new Error('AI 에이전트 설정에서 모델 이름을 입력하십시오.');
    const apiKey = await this.deps.vault.readProviderKey(agent.provider, agent);
    if (requiresApiKey(agent.provider, agent.baseUrl) && !apiKey) {
      throw new Error(
        agent.provider === 'copilot'
          ? '에이전트 설정에서 GitHub에 먼저 로그인하십시오.'
          : 'AI 에이전트 설정에서 API 키를 먼저 저장하십시오.',
      );
    }

    // 자동 압축이 켜져 있고 임계치에 도달했으면 새 요청 전 컨텍스트를 먼저 압축한다.
    const limits = new AgentRunLimits(agent);
    const preMetrics = this.computeMetrics();
    if (
      agent.autoCompact &&
      this.conversation.length >= 4 &&
      preMetrics.usageRatio >= (agent.autoCompactPercent || 85) / 100
    ) {
      this.state.running = true;
      this.state.stepCount = 1;
      this.state.maxSteps = 1;
      this.emit();
      const compactController = new AbortController();
      this.abortController = compactController;
      try {
        await this.runCompactPass(
          agent,
          endpoint.url,
          apiKey,
          compactController.signal,
          undefined,
          true,
          limits,
        );
      } finally {
        if (this.abortController === compactController) this.abortController = undefined;
        delete this.state.responseId;
        this.state.running = false;
      }
      if (compactController.signal.aborted) {
        this.emit();
        return this.getState();
      }
    }

    if (this.state.messages.length === 0 && /^새 대화(\s+\d+)?$/.test(this.sessionTitle)) {
      this.sessionTitle = deriveSessionTitle(input.text, input.cardName);
    }

    const userMsg: AgentMessage = {
      id: randomUUID(),
      role: 'user',
      text: input.text,
      timestamp: new Date().toISOString(),
      ...(input.cardName ? { cardName: input.cardName } : {}),
      ...(input.mentions?.length ? { mentions: input.mentions } : {}),
      ...(input.edited ? { edited: true } : {}),
    };
    this.state.messages.push(userMsg);

    const fullUserText = [input.preservedPrefix, userMsg.text].filter(Boolean).join('\n\n');
    this.conversation.push({
      role: 'user',
      messageId: userMsg.id,
      text: fullUserText,
      userTextChars: userMsg.text.length,
      ...(input.preservedPrefix ? { prefixBlocks: input.preservedPrefix } : {}),
      ...(input.refs?.length ? { refs: input.refs } : {}),
    });

    return this.runAgentLoop(limits);
  }

  async continueRun(messageId: string): Promise<AgentSessionState> {
    if (this.state.running) throw new Error('이전 에이전트 요청이 아직 실행 중입니다.');
    const pause = this.state.messages.at(-1);
    if (!pause?.canContinue || pause.id !== messageId || pause.compacted)
      throw new Error('이어서 진행할 수 없는 요청입니다.');
    return this.runAgentLoop(undefined, pause);
  }

  private async runAgentLoop(
    limits = new AgentRunLimits(this.deps.getSettings().agent),
    pause?: AgentMessage,
  ): Promise<AgentSessionState> {
    const { agent } = this.deps.getSettings();
    const endpoint = validateAgentEndpointUrl(agent.provider, agent.baseUrl);
    if (!endpoint.ok) throw new Error(endpoint.error);
    if (!agent.model.trim()) throw new Error('AI 에이전트 설정에서 모델 이름을 입력하십시오.');
    const apiKey = await this.deps.vault.readProviderKey(agent.provider, agent);
    if (requiresApiKey(agent.provider, agent.baseUrl) && !apiKey) {
      throw new Error(
        agent.provider === 'copilot'
          ? '에이전트 설정에서 GitHub에 먼저 로그인하십시오.'
          : 'AI 에이전트 설정에서 API 키를 먼저 저장하십시오.',
      );
    }

    if (pause) {
      if (this.state.running || this.state.messages.at(-1) !== pause || !pause.canContinue)
        throw new Error('이미 처리한 요청입니다.');
      delete pause.canContinue;
    }
    this.state.running = true;
    this.state.stepCount = 0;
    this.state.maxSteps = stepLimit(agent);
    this.state.lastError = undefined;
    this.state.pendingApproval = undefined;
    this.state.pendingPlan = undefined;
    this.state.activePlan = undefined;
    this.emit();

    const controller = new AbortController();
    this.abortController = controller;
    const definitions = [
      ...this.deps.tools.definitions().filter((def) => !AGENT_CONTEXT_TOOL_NAMES.has(def.name)),
      ASK_PLAN_TOOL_DEFINITION,
    ];
    const runAutoScopes = new Set<AgentAutoScope>();
    const mutatedLinks = new Map<string, AgentTargetLink>();
    const readLinks = new Map<string, AgentTargetLink>();
    const recordTarget = (target: AgentTargetLink, mutated: boolean) => {
      const bucket = mutated ? mutatedLinks : readLinks;
      bucket.set(`${target.kind}:${target.id}`, target);
    };
    const buildFinalLinks = (): AgentTargetLink[] | undefined => {
      const chosen = mutatedLinks.size > 0 ? [...mutatedLinks.values()] : [...readLinks.values()];
      return chosen.length ? sortTargetLinks(chosen).slice(0, 8) : undefined;
    };

    try {
      let pauseReason = limits.budgetReason();
      while (!controller.signal.aborted && !pauseReason) {
        this.state.stepCount += 1;
        this.state.responseId = randomUUID();
        this.emit();

        const reply = await this.callProvider(
          agent,
          endpoint.url,
          apiKey,
          definitions,
          controller.signal,
        );
        if (controller.signal.aborted) break;

        delete this.state.responseId;
        const messageUsage = this.recordTurnUsage(reply.usage, limits);
        if (reply.failure) throw new Error(reply.failure);

        const usedIds = new Set(
          this.conversation.flatMap((t) =>
            t.role === 'assistant' ? (t.toolCalls?.map((c) => c.id) ?? []) : [],
          ),
        );
        const remote = new Set<string>();
        for (const call of reply.toolCalls) {
          if (call.providerId && remote.has(call.providerId))
            throw new Error('모델이 같은 도구 호출 ID를 두 번 보냈습니다.');
          if (call.providerId) remote.add(call.providerId);
          if (usedIds.has(call.id)) call.id = randomUUID();
          usedIds.add(call.id);
        }
        const steps: AgentToolStep[] = reply.toolCalls.map((call) => ({
          id: call.id,
          tool: call.name,
          kind: toolKindOf(definitions.find((d) => d.name === call.name)),
          args: call.args,
          status: 'pending',
        }));

        const finalLinks = reply.toolCalls.length === 0 ? buildFinalLinks() : undefined;
        const assistantMsg: AgentMessage = {
          id: randomUUID(),
          role: 'assistant',
          text: reply.text,
          timestamp: new Date().toISOString(),
          ...(steps.length ? { steps } : {}),
          ...(finalLinks ? { links: finalLinks } : {}),
          ...(messageUsage.inputTokens || messageUsage.outputTokens ? { usage: messageUsage } : {}),
        };
        this.state.messages.push(assistantMsg);
        this.conversation.push({
          role: 'assistant',
          messageId: assistantMsg.id,
          text: reply.text,
          responseProfile: profileKey(agent),
          ...(reply.providerBlocks ? { providerBlocks: reply.providerBlocks } : {}),
          ...(reply.reasoningContent ? { reasoningContent: reply.reasoningContent } : {}),
          ...(reply.toolCalls.length ? { toolCalls: reply.toolCalls } : {}),
        });
        this.emit();

        if (!reply.toolCalls.length) break;

        const collectedImages: Array<{ data: string; mimeType: string }> = [];

        for (let i = 0; i < reply.toolCalls.length; i += 1) {
          if (controller.signal.aborted) break;
          const call = reply.toolCalls[i];
          const uiStep = steps[i];

          if (!pauseReason && limits.repeats(call)) {
            pauseReason = '같은 도구 요청이 반복되어 일시 중지했습니다.';
          }
          if (pauseReason) {
            // Every tool call in a provider batch needs a matching result for the next turn.
            uiStep.status = 'rejected';
            uiStep.summary = pauseReason;
            this.conversation.push({
              role: 'tool',
              messageId: assistantMsg.id,
              callId: call.id,
              name: call.name,
              isError: true,
              content: JSON.stringify({ error: pauseReason, rejected: true }),
            });
            continue;
          }

          if (call.name === 'ask_plan') {
            await this.handlePlanRequest(
              call,
              uiStep,
              assistantMsg.id,
              controller.signal,
              runAutoScopes,
            );
            continue;
          }

          const def = definitions.find((d) => d.name === call.name);
          const isReadOnly = def?.annotations?.readOnlyHint === true;
          // 실행 도중 사용자가 자동 승인이나 권한을 바꾸면 같은 턴의 다음 단계부터 즉시 반영한다.
          const { agent: liveAgent, mcp: liveMcp } = this.deps.getSettings();
          const livePolicy = this.buildPolicy(liveAgent, liveMcp);

          const deniedReason =
            uiStep.kind === 'write' && !livePolicy.allowWrite
              ? 'AI 에이전트 설정에서 라이브러리 쓰기 권한이 꺼져 있습니다.'
              : uiStep.kind === 'generate' && !livePolicy.allowGenerate
                ? 'AI 에이전트 설정에서 생성 큐 등록 권한이 꺼져 있습니다.'
                : uiStep.kind === 'export' && !livePolicy.allowExport
                  ? 'AI 에이전트 설정에서 내보내기 권한이 꺼져 있습니다.'
                  : undefined;

          if (deniedReason) {
            uiStep.status = 'error';
            uiStep.error = deniedReason;
            this.conversation.push({
              role: 'tool',
              messageId: assistantMsg.id,
              callId: call.id,
              name: call.name,
              content: JSON.stringify({ error: deniedReason }),
              isError: true,
            });
            this.emit();
            continue;
          }

          // 열려 있는 Risu 카드 조회는 외부 전송 위험이 있으므로 계획·자동 승인에서도 항상 확인받는다.
          const scopeKind: AgentAutoScope | undefined =
            uiStep.kind === 'read' || isReadOnly
              ? 'read'
              : uiStep.kind === 'write' || uiStep.kind === 'generate' || uiStep.kind === 'export'
                ? uiStep.kind
                : undefined;
          const autoApproved =
            call.name === 'get_open_risu_card'
              ? false
              : Boolean(scopeKind && runAutoScopes.has(scopeKind)) ||
                (scopeKind === 'read'
                  ? liveAgent.autoApproveRead
                  : scopeKind === 'write'
                    ? liveAgent.autoApproveWrite
                    : scopeKind === 'generate'
                      ? liveAgent.autoApproveGenerate
                      : scopeKind === 'export'
                        ? liveAgent.autoApproveExport
                        : false);
          if (!autoApproved) {
            const approved = await this.waitForApproval({
              stepId: uiStep.id,
              messageId: assistantMsg.id,
              tool: call.name,
              kind: uiStep.kind,
              args: call.args,
              description: def?.description ?? `${call.name} 도구를 실행합니다.`,
            });
            if (controller.signal.aborted) {
              uiStep.status = 'rejected';
              uiStep.summary = '사용자가 실행을 중지했습니다.';
              this.emit();
              break;
            }
            if (!approved) {
              uiStep.status = 'rejected';
              uiStep.summary = '사용자가 실행을 거절했습니다.';
              this.conversation.push({
                role: 'tool',
                messageId: assistantMsg.id,
                callId: call.id,
                name: call.name,
                content: JSON.stringify({
                  rejected: true,
                  message: '사용자가 이 작업 실행을 거절했습니다. 임의로 재시도하지 마십시오.',
                }),
                isError: true,
              });
              this.emit();
              continue;
            }
          }

          uiStep.status = 'running';
          this.emit();

          const output = await this.deps.tools.callTool(call.name, call.args, livePolicy);
          uiStep.activityId = output.activity.id;
          uiStep.summary = output.activity.summary;
          uiStep.resultSummary = output.activity.resultSummary;
          uiStep.undoable = output.activity.undoable;
          uiStep.enqueuedCount = output.activity.enqueuedCount;
          uiStep.anlasEstimate = output.activity.anlasEstimate;
          uiStep.exportPath = output.activity.exportPath;
          if (output.isError) {
            uiStep.status = 'error';
            uiStep.error = output.activity.summary;
          } else {
            uiStep.status = 'done';
            const extracted = extractStepTargets(
              call.name,
              call.args,
              output.activity,
              output.data,
            );
            if (extracted.primary) {
              uiStep.target = extracted.primary;
              recordTarget(extracted.primary, !isReadOnly);
            }
            for (const extraTarget of extracted.extra ?? []) {
              recordTarget(extraTarget, !isReadOnly);
            }
          }
          if (livePolicy.allowImageTransfer && output.images?.length) {
            collectedImages.push(...output.images.slice(0, 4 - collectedImages.length));
          }

          if (!this.sessionProjectId && output.activity.projectId) {
            this.sessionProjectId = output.activity.projectId;
            this.sessionProjectName = output.activity.projectName;
          }
          const payloadText = truncateToolPayload(output.data);
          const toolRef = !output.isError
            ? extractToolRef(call.name, call.args, output.activity, output.data, payloadText)
            : undefined;
          this.conversation.push({
            role: 'tool',
            messageId: assistantMsg.id,
            callId: call.id,
            name: call.name,
            content: payloadText,
            isError: output.isError,
            ...(toolRef ? { ref: toolRef } : {}),
          });
          this.emit();
        }

        const allowImg = this.deps.getSettings().agent.allowImageTransfer;
        if (collectedImages.length && allowImg) {
          this.conversation.push({
            role: 'user',
            messageId: assistantMsg.id,
            text: `방금 조회한 생성 결과 썸네일 ${collectedImages.length}장입니다. 참고하여 이어서 답변하십시오.`,
            images: collectedImages,
          });
          this.trimOldConversationImages();
        }

        pauseReason ??= limits.budgetReason();
        if (
          !pauseReason &&
          this.state.maxSteps > 0 &&
          this.state.stepCount >= this.state.maxSteps
        ) {
          pauseReason = `이번 요청의 최대 실행 단계(${this.state.maxSteps}단계)에 도달했습니다.`;
        }
      }
      if (pauseReason && !controller.signal.aborted) {
        const links = buildFinalLinks();
        this.state.messages.push({
          id: randomUUID(),
          role: 'system',
          text: pauseReason,
          canContinue: true,
          timestamp: new Date().toISOString(),
          ...(links ? { links } : {}),
        });
      }
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) {
        const message = error instanceof Error ? error.message : String(error);
        this.state.lastError = message;
        this.state.messages.push({
          id: randomUUID(),
          role: 'assistant',
          text: '',
          error: message,
          timestamp: new Date().toISOString(),
        });
      }
    } finally {
      if (this.abortController === controller) this.abortController = undefined;
      delete this.state.responseId;
      this.state.running = false;
      this.state.pendingApproval = undefined;
      this.state.pendingPlan = undefined;
      this.state.activePlan = undefined;
      this.emit();
      await this.persistCurrent();
    }

    return this.getState();
  }

  private async handlePlanRequest(
    call: InternalToolCall,
    uiStep: AgentToolStep,
    messageId: string,
    signal: AbortSignal,
    runAutoScopes: Set<AgentAutoScope>,
  ): Promise<void> {
    const parsed = parseAskPlanArgs(call.args);
    const planId = randomUUID();
    uiStep.kind = 'read';
    uiStep.summary = parsed.title;
    const response = await this.waitForPlan({
      planId,
      stepId: uiStep.id,
      messageId,
      title: parsed.title,
      stages: parsed.stages,
      questions: parsed.questions,
    });
    if (signal.aborted || response.cancelled) {
      uiStep.status = 'rejected';
      uiStep.summary = '사용자가 계획을 취소했습니다.';
      this.conversation.push({
        role: 'tool',
        messageId,
        callId: call.id,
        name: call.name,
        content: JSON.stringify({
          cancelled: true,
          message: '사용자가 계획을 취소했습니다. 추가 도구 호출 없이 종료하십시오.',
        }),
        isError: true,
      });
      this.emit();
      return;
    }
    const pickedStage =
      parsed.stages.find((s) => s.id === response.stageId) ??
      parsed.stages.find((s) => s.recommended) ??
      parsed.stages[0];
    runAutoScopes.clear();
    if (response.autoRun) {
      runAutoScopes.add('read');
      for (const sc of pickedStage.scopes) runAutoScopes.add(sc);
    }
    this.state.activePlan = {
      title: parsed.title,
      stageLabel: pickedStage.label,
      autoScopes: [...runAutoScopes],
    };
    uiStep.status = 'done';
    uiStep.summary = `목표 확정: ${pickedStage.label}${response.autoRun ? ' (자동 실행)' : ' (단계별 확인)'}`;
    const planPayload = {
      approved: true,
      selectedStage: pickedStage,
      autoRun: Boolean(response.autoRun),
      ...(response.answers && Object.keys(response.answers).length
        ? { answers: response.answers }
        : {}),
      ...(response.note?.trim() ? { note: response.note.trim() } : {}),
      instruction:
        '선택한 목표 단계까지 중간에 되묻지 말고 한 번에 완료하십시오. 선택한 단계 범위를 벗어나는 추가 작업은 실행하지 마십시오.',
    };
    uiStep.resultSummary = JSON.stringify(planPayload, null, 2);
    this.conversation.push({
      role: 'tool',
      messageId,
      callId: call.id,
      name: call.name,
      content: truncateToolPayload(planPayload),
    });
    this.emit();
  }

  private waitForApproval(
    approval: NonNullable<AgentSessionState['pendingApproval']>,
  ): Promise<boolean> {
    this.state.pendingApproval = approval;
    this.emit();
    return new Promise<boolean>((resolve) => {
      this.pendingResolver = { stepId: approval.stepId, resolve };
    });
  }

  private waitForPlan(plan: AgentPendingPlan): Promise<AgentPlanResponse> {
    this.state.pendingPlan = plan;
    this.emit();
    return new Promise<AgentPlanResponse>((resolve) => {
      this.pendingPlanResolver = { planId: plan.planId, resolve };
    });
  }

  private callProvider(
    agent: AgentSettings,
    endpointUrl: string,
    apiKey: string | undefined,
    tools: McpToolDefinition[],
    outerSignal: AbortSignal,
    systemPromptOverride?: string,
  ): Promise<ProviderResponse> {
    const responseId = this.state.responseId;
    let text = '',
      last = 0;
    const onText =
      responseId && this.deps.onDraft
        ? (value: string) => {
            if (outerSignal.aborted || this.state.responseId !== responseId) return;
            text += value;
            if (Date.now() - last < 80) return;
            last = Date.now();
            this.deps.onDraft?.({ responseId, text });
          }
        : undefined;
    return callAgentProvider({
      supportedParameters: this.modelMetaCache.get(profileKey(agent))?.supportedParameters,
      onText,
      fetchImpl: this.fetchImpl,
      vertexCache: this.vertexTokenCache,
      conversation: this.conversation,
      agent,
      tagValidation: this.deps.getSettings().mcp.tagValidation,
      endpointUrl,
      apiKey,
      tools,
      outerSignal,
      systemPromptOverride,
    });
  }
}
