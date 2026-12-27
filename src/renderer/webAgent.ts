import type { CardTarget } from '../shared/webRisu';
import type { AgentDraft, AgentSessionState } from '../core/ai/types';
import type { AgentApi, LibraryVersion } from '../shared/ipc';

function sessionTab() {
  const key = 'nai-rice-agent-tab';
  const id = crypto.randomUUID();
  try {
    const previous = sessionStorage.getItem(key);
    if (previous) return previous;
    sessionStorage.setItem(key, id);
  } catch {
    return id;
  }
  return id;
}

export function createWebAgent(
  rpc: <T>(method: string, body: Record<string, unknown>) => Promise<T>,
  version: () => LibraryVersion | undefined,
  card: () => CardTarget | undefined,
) {
  let tab: string | undefined;
  let sessionId: string | undefined;
  let runId: string | undefined;
  let sequence = 0;
  let responseId: string | undefined;
  let loading = false,
    dirty = false;
  const draftListeners = new Set<(draft: AgentDraft) => void>();
  function notifyDraft() {
    if (!runId || !responseId || !draftListeners.size) return;
    if (loading) {
      dirty = true;
      return;
    }
    loading = true;
    const id = responseId,
      run = runId;
    void rpc<AgentDraft | null>('agent:draft', { tab, runId, sessionId, responseId })
      .then((draft) => {
        if (draft && draft.responseId === id && id === responseId && run === runId)
          for (const l of draftListeners) l(draft);
      })
      .catch(() => undefined)
      .finally(() => {
        loading = false;
        if (dirty) {
          dirty = false;
          notifyDraft();
        }
      });
  }
  const listeners = new Set<(session: AgentSessionState) => void>();
  const invoke = <T>(name: string, ...args: unknown[]) =>
    rpc<T>(name, {
      args: args.map((x) => x ?? null),
      version: version(),
      card: card(),
      sessionId,
      runId,
      tab: (tab ??= sessionTab()),
    });
  const state = async () => {
    const current = ++sequence;
    const data = await invoke<{ state: AgentSessionState; runId?: string }>('agent:state');
    if (current === sequence) {
      runId = data.runId;
      responseId = data.state.responseId;
      if (responseId) queueMicrotask(notifyDraft);
      sessionId = data.state.sessionId;
    }
    return data.state;
  };
  function notify() {
    if (!listeners.size) return;
    const next = sequence + 1;
    void state()
      .then((value) => {
        if (next === sequence) for (const listener of listeners) listener(value);
      })
      .catch(() => undefined);
  }
  const api: AgentApi = {
    agentCopilotLogin: (action, id) => invoke('agent:copilot-login', action, id),
    agentKeyStatus: () => invoke('agent:key-status'),
    agentSaveKey: (provider, key) => invoke('agent:save-key', provider, key),
    agentImportVertexJson: (jsonText) => invoke('agent:import-vertex-json', jsonText),
    agentClearKey: (provider) => invoke('agent:clear-key', provider),
    agentListModels: () => invoke('agent:list-models'),
    agentTestConnection: () => invoke('agent:test-connection'),
    agentState: state,
    agentContinue: (id) => invoke('agent:continue', id),
    agentSend: (request) => invoke('agent:send', request),
    agentEditUser: (input) => invoke('agent:edit-user', input),
    agentEditAssistant: (input) => invoke('agent:edit-assistant', input),
    agentRegenerate: (input) => invoke('agent:regenerate', input ?? {}),
    agentRewind: (input) => invoke('agent:rewind', input),
    agentFork: (input) => invoke('agent:fork', input),
    agentListSessions: () => invoke('agent:list-sessions'),
    agentCreateSession: (input) => invoke('agent:create-session', input ?? {}),
    agentLinkSessionProject: (input) => invoke('agent:link-session-project', input),
    agentSwitchSession: (id) => invoke('agent:switch-session', id),
    agentRenameSession: (id, title) => invoke('agent:rename-session', id, title),
    agentDeleteSession: (id) => invoke('agent:delete-session', id),
    agentExportMarkdown: () => invoke('agent:export-markdown'),
    agentCompact: (focus) => invoke('agent:compact', focus ?? ''),
    agentApprove: (stepId, approved) => invoke('agent:approve', stepId, approved),
    agentResolvePlan: (response) => invoke('agent:resolve-plan', response),
    agentStop: () => invoke('agent:stop'),
    agentReset: () => invoke('agent:reset'),

    onAgentDraft: (listener) => {
      draftListeners.add(listener);
      return () => draftListeners.delete(listener);
    },
    onAgentState: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    api,
    notify,
    notifyDraft,
    undo: (id: string) => invoke<{ message: string; activities: [] }>('agent:undo', id),
  };
}
