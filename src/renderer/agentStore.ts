import { profileKey } from '../core/ai/responseSettings';
import { DEFAULT_AGENT_SETTINGS } from '../core/ai/types';
import { create } from 'zustand';
import {
  formatContextReport,
  formatSlashHelp,
  formatStyleSummary,
  parseAgentSlashCommand,
} from '../core/ai/agentCommands';
import { formatMentionBlock } from '../core/ai/agentMentions';
import { promptStyleOption } from '../core/ai/agentPrompt';
import { agentKeyScope, catalogModelsFor } from '../core/ai/agentSecurity';
import type {
  AgentContextSummary,
  AgentKeyStatus,
  AgentMentionRef,
  AgentMessage,
  AgentModelOption,
  AgentPlanResponse,
  AgentProviderKind,
  AgentSessionState,
  AgentSessionSummary,
  RisuCardAttachment,
} from '../core/ai/types';
import { parseRisuCardBytes } from '../core/importers/RisuCard';
import { addAidFromImage } from './aidImport';
import { agentApi, fileApi, queueApi } from './desktop';
import { setAgentDrawerOpen, useLayout } from './layout';
import { openMcpExportFolder, undoMcpActivity } from './mcpStore';
import { confirmRisuCardAiWarning } from './risuWarning';
import {
  currentProject,
  errorMessage,
  flushSaves,
  openLibrary,
  run,
  toast,
  useStore,
} from './store';
import { patchSettings } from './views/settings/patchSettings';

const INITIAL_SESSION: AgentSessionState = {
  messages: [],
  running: false,
  stepCount: 0,
  maxSteps: DEFAULT_AGENT_SETTINGS.maxSteps,
  totalUsage: { inputTokens: 0, outputTokens: 0 },
  conversationTurns: 0,
  estimatedChars: 0,
  compactedCount: 0,
};

const INITIAL_KEY_STATUS: AgentKeyStatus = {
  stored: {
    'openai-compat': false,
    gemini: false,
    vertex: false,
    copilot: false,
    anthropic: false,
  },
  previews: { 'openai-compat': '', gemini: '', vertex: '', copilot: '', anthropic: '' },
  secureStorageAvailable: true,
};

export type AgentStoreState = {
  draft?: string;
  session: AgentSessionState;
  sessions: AgentSessionSummary[];
  /** `/help`, `/context` 등 API를 호출하지 않는 로컬 명령어 결과 */
  localMessages: AgentMessage[];
  keyStatus: AgentKeyStatus;
  attachedCard?: RisuCardAttachment;
  attachedMentions: AgentMentionRef[];
  fetchedModels: AgentModelOption[];
  fetchedModelsKey: string;
  fetchingModels: boolean;
  testing: boolean;
  testResult?: { ok: boolean; message: string; profile: string };
};

export const useAgentStore = create<AgentStoreState>(() => ({
  session: INITIAL_SESSION,
  sessions: [],
  localMessages: [],
  keyStatus: INITIAL_KEY_STATUS,
  attachedMentions: [],
  fetchedModels: [],
  fetchedModelsKey: '',
  fetchingModels: false,
  testing: false,
}));

const set = useAgentStore.setState;
const get = useAgentStore.getState;

let agentInitialized = false;

export async function initializeAgent(): Promise<void> {
  if (agentInitialized) return;
  agentInitialized = true;
  try {
    const [session, keyStatus, sessions] = await Promise.all([
      agentApi().agentState(),
      agentApi().agentKeyStatus(),
      agentApi().agentListSessions(),
    ]);
    set({ session, keyStatus, sessions });
  } catch {
    // 초기화 실패는 무시하고 설정에서 다시 확인한다.
  }
}

export function subscribeAgent(): () => void {
  const state = agentApi().onAgentState((session) =>
    set({
      session,
      draft:
        session.responseId && session.responseId === useAgentStore.getState().session.responseId
          ? useAgentStore.getState().draft
          : undefined,
    }),
  );
  const draft = agentApi().onAgentDraft?.((value) => {
    if (value.responseId === useAgentStore.getState().session.responseId)
      set({ draft: value.text });
  });
  return () => {
    state();
    draft?.();
  };
}

export async function refreshAgentSessions(): Promise<void> {
  try {
    set({ sessions: await agentApi().agentListSessions() });
  } catch {
    // 무시
  }
}

export async function refreshAgentKeyStatus(): Promise<void> {
  try {
    set({ keyStatus: await agentApi().agentKeyStatus() });
  } catch {
    // 무시
  }
}

async function flushKeySettings(provider: AgentProviderKind) {
  const agent = useStore.getState().library?.settings.agent;
  if (!agent || agent.provider !== provider) return false;
  const scope = agentKeyScope(agent);
  if (!(await flushSaves())) return false;
  const current = useStore.getState().library?.settings.agent;
  if (!current || scope !== agentKeyScope(current))
    throw new Error(
      '연결 설정이 변경되었습니다. 서비스와 인증 방식을 확인한 뒤 다시 시도하십시오.',
    );
  return true;
}

export async function saveAgentKey(provider: AgentProviderKind, key: string): Promise<boolean> {
  try {
    if (!(await flushKeySettings(provider))) return false;
    const keyStatus = await agentApi().agentSaveKey(provider, key);
    set({ keyStatus, testResult: undefined });
    toast('API 키를 보안 저장소에 저장했습니다.');
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function importVertexServiceAccountJson(
  jsonText: string,
): Promise<{ projectId: string; clientEmail: string } | null> {
  try {
    if (!(await flushKeySettings('vertex'))) return null;
    const result = await agentApi().agentImportVertexJson(jsonText);
    set({ keyStatus: result.keyStatus, testResult: undefined });
    toast(`Vertex AI 서비스 계정(${result.clientEmail})을 보안 저장소에 저장했습니다.`);
    return { projectId: result.projectId, clientEmail: result.clientEmail };
  } catch (error) {
    toast(errorMessage(error), 'error');
    return null;
  }
}

export async function bindCompatibleKey(baseUrl: string) {
  try {
    const bind = agentApi().agentBindCompatibleKey;
    if (!bind || !(await flushSaves())) return;
    const keyStatus = await bind(baseUrl);
    set({ keyStatus, testResult: undefined });
    toast('기존 API 키를 연결했습니다.');
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function clearAgentKey(provider: AgentProviderKind): Promise<void> {
  try {
    if (!(await flushKeySettings(provider))) return;
    const keyStatus = await agentApi().agentClearKey(provider);
    set({ keyStatus, testResult: undefined });
    if (provider === 'copilot') set({ fetchedModels: [], fetchedModelsKey: '' });
    toast('저장된 인증 정보를 삭제했습니다.');
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function fetchAgentModels(cacheKey: string): Promise<void> {
  set({ fetchingModels: true });
  try {
    if (!(await flushSaves())) return;
    const result = await agentApi().agentListModels();
    set({
      fetchedModels: result.models,
      fetchedModelsKey: cacheKey,
    });
    if (result.message) toast(result.message, result.ok ? 'info' : 'error');
  } catch (error) {
    toast(errorMessage(error), 'error');
  } finally {
    set({ fetchingModels: false });
  }
}

export async function testAgentConnection(): Promise<void> {
  const agent = useStore.getState().library?.settings.agent;
  if (!agent) return;
  const profile = profileKey(agent);
  set({ testing: true, testResult: undefined });
  try {
    if (!(await flushSaves())) return;
    const testResult = await agentApi().agentTestConnection();
    set({ testResult: { ...testResult, profile } });
    toast(testResult.message, testResult.ok ? 'info' : 'error');
  } catch (error) {
    const message = errorMessage(error);
    set({ testResult: { ok: false, message, profile } });
    toast(message, 'error');
  } finally {
    set({ testing: false });
  }
}

export async function attachRisuCardFile(file: File): Promise<boolean> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const card = parseRisuCardBytes(file.name, bytes);
    const ok = await confirmRisuCardAiWarning({
      channel: 'agent',
      cardName: card.name,
      sourceName: card.sourceName,
    });
    if (!ok) return false;
    set({ attachedCard: card });
    setAgentDrawerOpen(true);
    toast(`Risu 카드 「${card.name}」을(를) 첨부했습니다.`);
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export function detachRisuCard(): void {
  set({ attachedCard: undefined });
}

export function addAttachedMention(ref: AgentMentionRef): void {
  set((state) => {
    if (state.attachedMentions.some((item) => item.kind === ref.kind && item.id === ref.id)) {
      return state;
    }
    return { attachedMentions: [...state.attachedMentions, ref].slice(0, 12) };
  });
}

export function removeAttachedMention(kind: AgentMentionRef['kind'], id: string): void {
  set((state) => ({
    attachedMentions: state.attachedMentions.filter(
      (item) => !(item.kind === kind && item.id === id),
    ),
  }));
}

export async function addAttachedPortraitAsReference(): Promise<void> {
  const card = get().attachedCard;
  if (!card?.portrait) return;
  const project = currentProject();
  await run('캐릭터 레퍼런스를 추가하는 중', async () => {
    const id = await addAidFromImage(
      'characterReferences',
      { name: card.portrait!.filename, dataUrl: card.portrait!.dataUrl },
      card.name,
      project?.id,
    );
    if (project) {
      toast(
        `「${card.name}」 이미지를 캐릭터 레퍼런스로 만들어 작업 "${project.name}"에 연결했습니다.`,
      );
    } else {
      toast(`「${card.name}」 이미지를 캐릭터 레퍼런스로 추가했습니다.`);
      openLibrary('characterReferences', id);
    }
  });
}

function collectAgentContext(): AgentContextSummary {
  const layoutMode = useLayout.getState().workspaceMode;
  if (layoutMode === 'mcp') return { screen: 'mcp' };
  const { library, view, detailEmotionId } = useStore.getState();
  if (view.kind === 'free') return { screen: 'free' };
  if (view.kind === 'project') {
    const project = library?.projects.find((item) => item.id === view.projectId);
    const emotion = detailEmotionId
      ? library?.emotionSets
          .find((item) => item.id === project?.emotionSetId)
          ?.emotions.find((item) => item.id === detailEmotionId)
      : undefined;
    return {
      screen: 'project',
      ...(project ? { projectId: project.id, projectName: project.name } : {}),
      ...(emotion ? { emotionId: emotion.id, emotionName: emotion.name } : {}),
    };
  }
  if (view.kind === 'library') {
    const items = (library?.[view.section] ?? []) as Array<{ id: string; name: string }>;
    const item = items.find((entry) => entry.id === view.itemId);
    return {
      screen: 'library',
      librarySection: view.section,
      ...(item ? { libraryItemName: item.name } : {}),
    };
  }
  return { screen: 'home' };
}

const MAX_LOCAL_MESSAGES = 50;

function pushLocalMessage(text: string, error?: string): void {
  const msg: AgentMessage = {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    role: 'system',
    text,
    ...(error ? { error } : {}),
    timestamp: new Date().toISOString(),
  };
  set((state) => ({
    localMessages: [...state.localMessages, msg].slice(-MAX_LOCAL_MESSAGES),
  }));
}

export async function compactAgent(focus?: string): Promise<boolean> {
  try {
    const session = await agentApi().agentCompact(focus);
    set({ session });
    void refreshAgentSessions();
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function runAgentSlashCommand(
  rawInput: string,
  contextLabel: string,
): Promise<boolean> {
  const parsed = parseAgentSlashCommand(rawInput);
  if (!parsed) return false;

  if (parsed.kind === 'clear') {
    await resetAgent();
    toast('새 대화를 시작했습니다.');
    return true;
  }

  if (parsed.kind === 'compact') {
    await compactAgent(parsed.focus);
    return true;
  }

  if (parsed.kind === 'help') {
    pushLocalMessage(formatSlashHelp());
    return true;
  }

  const agent = useStore.getState().library?.settings.agent;
  if (!agent) return true;

  if (parsed.kind === 'plan') {
    if (parsed.request) {
      await sendAgentMessage(parsed.request, { planMode: true });
      return true;
    }
    const nextPlanMode = !agent.planMode;
    patchSettings((current) => ({
      ...current,
      agent: { ...current.agent, planMode: nextPlanMode },
    }));
    if (!(await flushSaves())) return true;
    pushLocalMessage(
      nextPlanMode
        ? '단계 선택 계획 모드(/plan)를 켰습니다. 넓은 요청 시 목표 단계를 먼저 선택합니다.'
        : '단계 선택 계획 모드(/plan)를 껐습니다.',
    );
    return true;
  }

  if (parsed.kind === 'context') {
    pushLocalMessage(
      formatContextReport({
        agent,
        session: get().session,
        contextLabel,
        attachedCard: get().attachedCard,
      }),
    );
    return true;
  }

  if (parsed.kind === 'style') {
    if (parsed.error) {
      pushLocalMessage('', parsed.error);
      return true;
    }
    if (!parsed.style || !parsed.target) {
      pushLocalMessage(formatStyleSummary(agent));
      return true;
    }
    const patch =
      parsed.target === 'char'
        ? { characterPromptStyle: parsed.style }
        : parsed.target === 'scene'
          ? { scenePromptStyle: parsed.style }
          : { characterPromptStyle: parsed.style, scenePromptStyle: parsed.style };
    patchSettings((current) => ({ ...current, agent: { ...current.agent, ...patch } }));
    const label = promptStyleOption(parsed.style).shortLabel;
    const scopeLabel =
      parsed.target === 'char' ? '캐릭터' : parsed.target === 'scene' ? '씬' : '캐릭터 · 씬';
    pushLocalMessage(`${scopeLabel} 자연어 제어를 「${label}」로 변경했습니다.`);
    return true;
  }

  if (parsed.kind === 'model') {
    if (!parsed.model) {
      const catalog = catalogModelsFor(agent.provider, agent.baseUrl)
        .slice(0, 6)
        .map((item) => item.id)
        .join(', ');
      pushLocalMessage(
        [
          `현재 모델: ${agent.model || '(미지정)'}`,
          catalog ? `추천 모델: ${catalog}` : '',
          '변경 예: /model gemini-4-neon',
        ]
          .filter(Boolean)
          .join('\n'),
      );
      return true;
    }
    patchSettings((current) => ({ ...current, agent: { ...current.agent, model: parsed.model! } }));
    pushLocalMessage(`모델을 「${parsed.model}」로 변경했습니다.`);
    return true;
  }

  pushLocalMessage('', `알 수 없는 명령어입니다: ${parsed.command} (/help로 목록을 확인하십시오.)`);
  return true;
}

export async function continueAgentRun(id: string): Promise<void> {
  if (get().session.running || !(await flushSaves())) return;
  try {
    const session = await agentApi().agentContinue(id);
    set({ session });
    void refreshAgentSessions();
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function sendAgentMessage(
  text: string,
  options?: { planMode?: boolean },
): Promise<boolean> {
  if (!(await flushSaves())) return false;
  const card = get().attachedCard;
  const mentions = get().attachedMentions;
  const library = useStore.getState().library;
  const mentionContext =
    library && mentions.length > 0 ? formatMentionBlock(library, mentions) : undefined;
  const context = collectAgentContext();
  if (card) set({ attachedCard: undefined });
  if (mentions.length) set({ attachedMentions: [] });
  try {
    const session = await agentApi().agentSend({
      text,
      context,
      ...(card ? { card } : {}),
      ...(mentions.length ? { mentions } : {}),
      ...(mentionContext ? { mentionContext } : {}),
      ...(options?.planMode !== undefined ? { planMode: options.planMode } : {}),
    });
    set({ session });
    void refreshAgentSessions();
    return true;
  } catch (error) {
    if (card) set({ attachedCard: card });
    if (mentions.length) set({ attachedMentions: mentions });
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function editAgentUserMessage(
  messageId: string,
  text: string,
  undoActivities = false,
): Promise<boolean> {
  try {
    const session = await agentApi().agentEditUser({ messageId, text, undoActivities });
    set({ session });
    void refreshAgentSessions();
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function editAgentAssistantMessage(messageId: string, text: string): Promise<boolean> {
  try {
    const session = await agentApi().agentEditAssistant({ messageId, text });
    set({ session });
    toast('응답 내용을 수정했습니다.');
    void refreshAgentSessions();
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function regenerateAgentMessage(
  messageId?: string,
  undoActivities = false,
): Promise<boolean> {
  try {
    const session = await agentApi().agentRegenerate({ messageId, undoActivities });
    set({ session });
    void refreshAgentSessions();
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function rewindAgentToMessage(
  messageId: string,
  includeTarget = false,
  undoActivities = false,
): Promise<boolean> {
  try {
    const session = await agentApi().agentRewind({ messageId, includeTarget, undoActivities });
    set({ session });
    toast('선택한 지점으로 대화를 되돌렸습니다.');
    void refreshAgentSessions();
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function forkAgentFromMessage(messageId: string): Promise<boolean> {
  try {
    const result = await agentApi().agentFork({ messageId });
    set({ session: result.state, sessions: result.sessions, localMessages: [] });
    toast('선택한 지점에서 새 대화로 분기했습니다.');
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function createAgentSession(options?: {
  title?: string;
  bindCurrentProject?: boolean;
}): Promise<boolean> {
  try {
    const project = options?.bindCurrentProject !== false ? currentProject() : undefined;
    const result = await agentApi().agentCreateSession({
      ...(options?.title ? { title: options.title } : {}),
      ...(project ? { projectId: project.id, projectName: project.name } : {}),
    });
    set({
      session: result.state,
      sessions: result.sessions,
      localMessages: [],
      attachedCard: undefined,
      attachedMentions: [],
    });
    toast(`새 컨텍스트 「${result.state.sessionTitle ?? '새 대화'}」을(를) 만들었습니다.`);
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function linkAgentSessionProject(
  sessionId: string | undefined,
  project?: { id: string; name: string },
): Promise<boolean> {
  try {
    const result = await agentApi().agentLinkSessionProject({
      ...(sessionId ? { sessionId } : {}),
      ...(project ? { projectId: project.id, projectName: project.name } : {}),
    });
    set({ session: result.state, sessions: result.sessions });
    toast(
      project
        ? `컨텍스트를 작업 「${project.name}」에 연결했습니다.`
        : '컨텍스트의 작업 연결을 해제했습니다.',
    );
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function switchAgentSession(id: string): Promise<boolean> {
  try {
    const session = await agentApi().agentSwitchSession(id);
    set({ session, localMessages: [], attachedCard: undefined, attachedMentions: [] });
    void refreshAgentSessions();
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function renameAgentSession(id: string, title: string): Promise<boolean> {
  try {
    const sessions = await agentApi().agentRenameSession(id, title);
    set({ sessions });
    toast('대화 이름을 바꿨습니다.');
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function deleteAgentSession(id: string): Promise<boolean> {
  try {
    const result = await agentApi().agentDeleteSession(id);
    set({ session: result.state, sessions: result.sessions, localMessages: [] });
    toast('대화를 삭제했습니다.');
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function deleteAgentSessions(ids: string[]): Promise<boolean> {
  if (!ids.length) return false;
  if (ids.length === 1) return deleteAgentSession(ids[0]);
  try {
    let lastState = get().session;
    let lastSessions = get().sessions;
    for (const id of ids) {
      const result = await agentApi().agentDeleteSession(id);
      lastState = result.state;
      lastSessions = result.sessions;
    }
    set({ session: lastState, sessions: lastSessions, localMessages: [] });
    toast(`컨텍스트 ${ids.length}개를 삭제했습니다.`);
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function exportAgentMarkdown(): Promise<void> {
  try {
    const markdown = await agentApi().agentExportMarkdown();
    const rawTitle = (get().session.sessionTitle || 'ai-agent-chat').replace(/[\\/:*?"<>|]/g, '_');
    const saved = await fileApi().saveTextFile(markdown, `${rawTitle}.md`, '대화 내보내기');
    if (saved) toast('대화를 Markdown 파일로 내보냈습니다.');
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function approveAgentStep(stepId: string, approved: boolean): Promise<void> {
  try {
    await agentApi().agentApprove(stepId, approved);
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function resolveAgentPlan(response: AgentPlanResponse): Promise<void> {
  try {
    await agentApi().agentResolvePlan(response);
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function stopAgent(): Promise<void> {
  try {
    await agentApi().agentStop();
    toast('AI 에이전트 실행을 중지했습니다.');
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

async function resetAgent(): Promise<void> {
  try {
    const session = await agentApi().agentReset();
    set({ session, localMessages: [], attachedCard: undefined, attachedMentions: [] });
    void refreshAgentSessions();
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function undoAgentStep(activityId: string): Promise<void> {
  if (await flushSaves()) await undoMcpActivity(activityId);
}

export async function resumeQueueFromAgent(): Promise<void> {
  try {
    await queueApi().resumeQueue();
    toast('생성 큐를 재개했습니다.');
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function openExportFromAgent(directory: string): Promise<void> {
  await openMcpExportFolder(directory);
}
