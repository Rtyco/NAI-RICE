import { create } from 'zustand';
import type {
  AgentContextSummary,
  AgentKeyStatus,
  AgentProviderKind,
  AgentSessionState,
  RisuCardAttachment,
} from '../core/ai/types';
import { parseRisuCardBytes } from '../core/importers/RisuCard';
import { addAidFromImage } from './aidImport';
import { agentApi, queueApi } from './desktop';
import { setAgentDrawerOpen, useLayout } from './layout';
import { openMcpExportFolder, undoMcpActivity } from './mcpStore';
import { currentProject, errorMessage, openLibrary, run, toast, useStore } from './store';

const INITIAL_SESSION: AgentSessionState = {
  messages: [],
  running: false,
  stepCount: 0,
  maxSteps: 10,
  totalUsage: { inputTokens: 0, outputTokens: 0 },
};

const INITIAL_KEY_STATUS: AgentKeyStatus = {
  stored: { 'openai-compat': false, gemini: false, anthropic: false },
  previews: { 'openai-compat': '', gemini: '', anthropic: '' },
  secureStorageAvailable: true,
};

export type AgentStoreState = {
  session: AgentSessionState;
  keyStatus: AgentKeyStatus;
  attachedCard?: RisuCardAttachment;
  testing: boolean;
  testResult?: { ok: boolean; message: string };
};

export const useAgentStore = create<AgentStoreState>(() => ({
  session: INITIAL_SESSION,
  keyStatus: INITIAL_KEY_STATUS,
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

export async function clearAgentKey(provider: AgentProviderKind): Promise<void> {
  try {
    const keyStatus = await agentApi().agentClearKey(provider);
    set({ keyStatus, testResult: undefined });
    toast('저장된 API 키를 삭제했습니다.');
  } catch (error) {
    toast(errorMessage(error), 'error');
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
    set({ session, attachedCard: undefined });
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
