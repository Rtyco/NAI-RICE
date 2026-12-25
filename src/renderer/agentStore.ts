import { create } from 'zustand';
import {
  formatContextReport,
  formatSlashHelp,
  formatStyleSummary,
  parseAgentSlashCommand,
} from '../core/ai/agentCommands';
import { promptStyleOption } from '../core/ai/agentPrompt';
import { catalogModelsFor } from '../core/ai/agentSecurity';
import type {
  AgentContextSummary,
  AgentKeyStatus,
  AgentMessage,
  AgentModelOption,
  AgentProviderKind,
  AgentSessionState,
  RisuCardAttachment,
} from '../core/ai/types';
import { parseRisuCardBytes } from '../core/importers/RisuCard';
import { addAidFromImage } from './aidImport';
import { agentApi, queueApi } from './desktop';
import { setAgentDrawerOpen, useLayout } from './layout';
import { openMcpExportFolder, undoMcpActivity } from './mcpStore';
import { confirmRisuCardAiWarning } from './risuWarning';
import { currentProject, errorMessage, openLibrary, run, toast, useStore } from './store';
import { patchSettings } from './views/settings/patchSettings';

const INITIAL_SESSION: AgentSessionState = {
  messages: [],
  running: false,
  stepCount: 0,
  maxSteps: 10,
  totalUsage: { inputTokens: 0, outputTokens: 0 },
  conversationTurns: 0,
  estimatedChars: 0,
  compactedCount: 0,
};

const INITIAL_KEY_STATUS: AgentKeyStatus = {
  stored: { 'openai-compat': false, gemini: false, vertex: false, anthropic: false },
  previews: { 'openai-compat': '', gemini: '', vertex: '', anthropic: '' },
  secureStorageAvailable: true,
};

export type AgentStoreState = {
  session: AgentSessionState;
  /** `/help`, `/context` 등 API를 호출하지 않는 로컬 명령어 결과 */
  localMessages: AgentMessage[];
  keyStatus: AgentKeyStatus;
  attachedCard?: RisuCardAttachment;
  fetchedModels: AgentModelOption[];
  fetchedModelsKey: string;
  fetchingModels: boolean;
  testing: boolean;
  testResult?: { ok: boolean; message: string };
};

export const useAgentStore = create<AgentStoreState>(() => ({
  session: INITIAL_SESSION,
  localMessages: [],
  keyStatus: INITIAL_KEY_STATUS,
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
    const [session, keyStatus] = await Promise.all([
      agentApi().agentState(),
      agentApi().agentKeyStatus(),
    ]);
    set({ session, keyStatus });
  } catch {
    // 초기화 실패는 무시하고 설정에서 다시 확인한다.
  }
}

export function subscribeAgent(): () => void {
  return agentApi().onAgentState((session) => set({ session }));
}

export async function refreshAgentKeyStatus(): Promise<void> {
  try {
    set({ keyStatus: await agentApi().agentKeyStatus() });
  } catch {
    // 무시
  }
}

export async function saveAgentKey(provider: AgentProviderKind, key: string): Promise<boolean> {
  try {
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
    const result = await agentApi().agentImportVertexJson(jsonText);
    set({ keyStatus: result.keyStatus, testResult: undefined });
    toast(`Vertex AI 서비스 계정(${result.clientEmail})을 보안 저장소에 저장했습니다.`);
    return { projectId: result.projectId, clientEmail: result.clientEmail };
  } catch (error) {
    toast(errorMessage(error), 'error');
    return null;
  }
}

export async function clearAgentKey(provider: AgentProviderKind): Promise<void> {
  try {
    const keyStatus = await agentApi().agentClearKey(provider);
    set({ keyStatus, testResult: undefined });
    toast('저장된 인증 정보를 삭제했습니다.');
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function fetchAgentModels(cacheKey: string): Promise<void> {
  set({ fetchingModels: true });
  try {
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
  set({ testing: true, testResult: undefined });
  try {
    const testResult = await agentApi().agentTestConnection();
    set({ testResult });
    toast(testResult.message, testResult.ok ? 'info' : 'error');
  } catch (error) {
    const message = errorMessage(error);
    set({ testResult: { ok: false, message } });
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

export function collectAgentContext(): AgentContextSummary {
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

function pushLocalMessage(text: string, error?: string): void {
  const msg: AgentMessage = {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    role: 'system',
    text,
    ...(error ? { error } : {}),
    timestamp: new Date().toISOString(),
  };
  set((state) => ({ localMessages: [...state.localMessages, msg] }));
}

export async function compactAgent(focus?: string): Promise<boolean> {
  try {
    const session = await agentApi().agentCompact(focus);
    set({ session });
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

/**
 * 입력이 슬래시 명령어(`/compact`, `/clear`, `/context`, `/style`, `/model`, `/help`)면 처리하고 true를 반환한다.
 */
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

export async function sendAgentMessage(text: string): Promise<boolean> {
  const card = get().attachedCard;
  const context = collectAgentContext();
  if (card) set({ attachedCard: undefined });
  try {
    const session = await agentApi().agentSend({
      text,
      context,
      ...(card ? { card } : {}),
    });
    set({ session });
    return true;
  } catch (error) {
    if (card) set({ attachedCard: card });
    toast(errorMessage(error), 'error');
    return false;
  }
}

export async function approveAgentStep(stepId: string, approved: boolean): Promise<void> {
  try {
    await agentApi().agentApprove(stepId, approved);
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

export async function resetAgent(): Promise<void> {
  try {
    const session = await agentApi().agentReset();
    set({ session, localMessages: [], attachedCard: undefined });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

export async function undoAgentStep(activityId: string): Promise<void> {
  await undoMcpActivity(activityId);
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
