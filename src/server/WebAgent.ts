import type { AgentDraft } from '../core/ai/types';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { WebAgentTools, type WebToolOptions } from './WebAgentTools';
import { targetSchema } from './WebRisu';
import { RISU_CARD_TOOL_NAMES } from '../core/ai/toolCatalog';
import { AiAgentService } from '../../electron/services/AiAgent';
import { AiKeyVault } from '../../electron/services/AiKeyVault';
import { CopilotOAuth } from '../../electron/services/ai/CopilotOAuth';
import { registerAgentHandlers, type AgentHandler } from '../../electron/services/ai/agentHandlers';
import type { TokenCipher } from '../../electron/services/TokenVault';
import type { AppSettings } from '../core/domain/types';
import type { LibrarySync } from './LibrarySync';

type Options = {
  stateDir: string;
  cipher: TokenCipher;
  settings: () => AppSettings;
  tools: Omit<WebToolOptions, 'librarySync'>;
  librarySync: LibrarySync;
  notify: (sid?: string) => void;
  notifyDraft?: (sid: string) => void;
  fetchImpl?: typeof fetch;
  githubClientId?: string;
};

const runActions = new Set([
  'agent:send',
  'agent:continue',
  'agent:edit-user',
  'agent:regenerate',
  'agent:compact',
]);
const controlActions = new Set(['agent:approve', 'agent:resolve-plan', 'agent:stop']);
const readOnly = new Set(['agent:key-status', 'agent:list-sessions', 'agent:export-markdown']);

export class WebAgent {
  private readonly handlers = new Map<string, AgentHandler>();
  private readonly service: AiAgentService;
  private readonly copilotLogin: ReturnType<typeof registerAgentHandlers>;
  private draft?: AgentDraft;
  private running?: { sid: string; tab: string; id: string };
  private readonly tools: WebAgentTools;
  private busy = false;
  private frozen?: AppSettings;

  constructor(private readonly options: Options) {
    const settings = () => this.frozen ?? options.settings();
    const vault = new AiKeyVault(
      options.stateDir,
      options.cipher,
      () => settings().agent,
      true,
      options.githubClientId
        ? new CopilotOAuth(options.githubClientId, options.fetchImpl)
        : undefined,
    );
    this.tools = new WebAgentTools({ ...options.tools, librarySync: options.librarySync });
    this.service = new AiAgentService({
      vault,
      tools: this.tools,
      sessionsDir: path.join(options.stateDir, 'agent-sessions'),
      fetchImpl: options.fetchImpl,
      getSettings: () => {
        const { agent, mcp } = settings();
        return {
          agent: {
            ...agent,
            autoApproveRead: false,
            autoApproveWrite: false,
            autoApproveGenerate: false,
            autoApproveExport: false,
            allowImageTransfer: false,
          },
          mcp: { ...mcp, freeOnly: true, pauseOnEnqueue: true },
        };
      },
      onDraft: (draft) => {
        if (!this.running) return;
        this.draft = draft;
        options.notifyDraft?.(this.running.sid);
      },
      onStateChanged: (state) => {
        if (this.draft?.responseId !== state.responseId) this.draft = undefined;
        options.notify(this.running?.sid);
      },
    });
    this.handlers.set('agent:undo', async (value) => {
      const id = z.string().uuid().parse(value);
      const result = await this.tools.undoActivity(id);
      this.service.markActivityUndone(id);
      return { message: result.message, activities: [] };
    });
    this.copilotLogin = registerAgentHandlers(this.service, vault, (name, handler) =>
      this.handlers.set(name, handler),
    );
  }

  initialize() {
    return this.service.initialize();
  }
  stop(sid?: string) {
    void this.copilotLogin.stopIfOwnerInvalid((current) => sid !== undefined && current !== sid);
    if (this.running && (!sid || this.running.sid === sid)) {
      this.tools.stop();
      this.service.stop();
    }
  }
  checkOwner(valid: (sid: string) => boolean) {
    void this.copilotLogin.stopIfOwnerInvalid(valid);
    if (this.running && !valid(this.running.sid)) this.stop();
  }
  has(name: string) {
    return name === 'agent:draft' || this.handlers.has(name);
  }

  async handle(name: string, body: Record<string, unknown>, sid: string) {
    if (name === 'agent:draft') {
      const run = this.running;
      if (
        !run ||
        run.sid !== sid ||
        run.tab !== body.tab ||
        run.id !== body.runId ||
        this.draft?.responseId !== body.responseId
      )
        return null;
      return this.draft ?? null;
    }
    const handler = this.handlers.get(name);
    if (!handler) throw new Error('지원하지 않는 에이전트 요청입니다.');
    const tab = z.string().min(16).max(100).parse(body.tab);
    const args = z.array(z.unknown()).max(2).parse(body.args);
    if (name === 'agent:copilot-login') {
      if (this.busy && args[0] !== 'cancel') throw new Error('다른 에이전트 작업이 진행 중입니다.');
      return handler(args[0], args[1], { sid, tab });
    }
    const owner = this.running?.sid === sid && this.running.tab === tab;
    if (name === 'agent:state') {
      const state = this.service.getState();
      if (!owner) {
        delete state.responseId;
        delete state.pendingApproval;
        delete state.pendingPlan;
      }
      return { state, runId: owner ? this.running?.id : undefined };
    }
    if (readOnly.has(name)) return handler(...args);
    if (controlActions.has(name)) {
      if (!owner || !this.running || this.running.id !== body.runId)
        throw new Error('요청을 시작한 기기에서 확인하십시오.');
      const state = this.service.getState();
      if (
        name === 'agent:approve' &&
        (!state.pendingApproval || state.pendingApproval.stepId !== args[0])
      )
        throw new Error('이미 처리한 요청입니다.');
      if (name === 'agent:stop') this.tools.stop();
      if (
        name === 'agent:approve' &&
        args[1] === true &&
        state.pendingApproval &&
        RISU_CARD_TOOL_NAMES.has(state.pendingApproval.tool)
      )
        this.tools.checkCard(targetSchema.optional().parse(body.card));
      if (name === 'agent:resolve-plan') {
        const plan = z.object({ planId: z.string() }).passthrough().parse(args[0]);
        if (plan.planId !== state.pendingPlan?.planId) throw new Error('이미 처리한 계획입니다.');
        args[0] = { ...plan, autoRun: false };
      }
      return handler(...args);
    }
    if (this.busy) throw new Error('다른 에이전트 작업이 진행 중입니다.');
    if (!this.options.librarySync.matches(body.version))
      throw new Error('라이브러리가 변경되었습니다. 최신 내용을 확인하십시오.');
    if (body.sessionId !== this.service.getState().sessionId)
      throw new Error('대화가 변경되었습니다. 다시 확인하십시오.');
    this.busy = true;
    this.frozen = structuredClone(this.options.settings());
    try {
      this.tools.begin(body.version, targetSchema.optional().parse(body.card));
      if (runActions.has(name)) this.running = { sid, tab, id: randomUUID() };
      return await handler(...args);
    } finally {
      this.tools.stop();
      this.frozen = undefined;
      this.busy = false;
      this.draft = undefined;
      this.running = undefined;
      this.options.notify();
    }
  }
}
