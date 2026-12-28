import { z } from 'zod';
import { CopilotLogin } from './CopilotLogin';
import { parseVertexServiceAccountJson } from '../../../src/core/ai/agentSecurity';
import type { AiAgentService } from '../AiAgent';
import type { AiKeyVault } from '../AiKeyVault';
const agentMentionRefSchema = z.object({
  kind: z.enum(['project', 'character', 'emotionSet', 'pieceSet', 'folderBrief']),
  id: z.string().min(1),
  label: z.string().min(1),
});

const agentProviderSchema = z.enum(['openai-compat', 'gemini', 'vertex', 'anthropic', 'copilot']);

const agentSendSchema = z.object({
  text: z.string(),
  context: z
    .object({
      screen: z.enum(['project', 'free', 'library', 'home', 'mcp']),
      projectId: z.string().optional(),
      projectName: z.string().optional(),
      emotionId: z.string().optional(),
      emotionName: z.string().optional(),
      librarySection: z.string().optional(),
      libraryItemName: z.string().optional(),
    })
    .optional(),
  card: z
    .object({
      sourceName: z.string(),
      format: z.enum(['png', 'json', 'charx']),
      name: z.string(),
      creator: z.string(),
      tags: z.array(z.string()),
      description: z.string(),
      personality: z.string(),
      scenario: z.string(),
      firstMessage: z.string(),
      alternateGreetingsCount: z.number().int().min(0),
      loreEntries: z.array(
        z.object({
          name: z.string(),
          keys: z.array(z.string()),
          content: z.string(),
        }),
      ),
    })
    .optional(),
  mentions: z.array(agentMentionRefSchema).max(20).optional(),
  mentionContext: z.string().max(40_000).optional(),
  planMode: z.boolean().optional(),
});

const agentPlanResponseSchema = z.object({
  planId: z.string().min(1),
  cancelled: z.boolean().optional(),
  stageId: z.string().optional(),
  autoRun: z.boolean().optional(),
  answers: z.record(z.string(), z.array(z.string())).optional(),
  note: z.string().max(2000).optional(),
});

const agentEditUserSchema = z.object({
  messageId: z.string().min(1),
  text: z.string().min(1),
  undoActivities: z.boolean().optional(),
});

const agentEditAssistantSchema = z.object({
  messageId: z.string().min(1),
  text: z.string(),
});

const agentRegenerateSchema = z
  .object({
    messageId: z.string().min(1).optional(),
    undoActivities: z.boolean().optional(),
  })
  .optional();

const agentRewindSchema = z.object({
  messageId: z.string().min(1),
  includeTarget: z.boolean().optional(),
  undoActivities: z.boolean().optional(),
});

const agentForkSchema = z.object({
  messageId: z.string().min(1),
});

const agentCreateSessionSchema = z
  .object({
    title: z.string().max(80).optional(),
    projectId: z.string().max(120).optional(),
    projectName: z.string().max(120).optional(),
  })
  .optional();

const agentLinkSessionProjectSchema = z.object({
  sessionId: z.string().min(1).optional(),
  projectId: z.string().max(120).optional(),
  projectName: z.string().max(120).optional(),
});

export type AgentHandler = (...args: unknown[]) => unknown;
export function registerAgentHandlers(
  aiAgent: AiAgentService,
  aiVault: AiKeyVault,
  handle: (name: string, handler: AgentHandler) => void,
) {
  const login = new CopilotLogin(aiVault);
  handle('agent:copilot-login', (action, id, owner) =>
    login.handle(
      z.enum(['start', 'start-persistent', 'poll', 'cancel', 'allow-temporary']).parse(action),
      z.string().uuid().parse(id),
      z.object({ sid: z.string(), tab: z.string() }).optional().parse(owner),
    ),
  );
  if (!aiVault.web)
    handle('agent:bind-compatible-key', (url) => aiVault.bindCompatibleKey(z.string().parse(url)));
  handle('agent:key-status', () => aiVault.getProviderKeyStatus());
  handle('agent:save-key', async (provider: unknown, key: unknown) => {
    const parsedProvider = agentProviderSchema.parse(provider);
    if (parsedProvider === 'vertex') aiAgent.clearVertexTokenCache();
    return aiVault.setProviderKey(parsedProvider, z.string().parse(key));
  });
  handle('agent:import-vertex-json', async (jsonText: unknown) => {
    const raw = z.string().min(2).parse(jsonText);
    const parsed = parseVertexServiceAccountJson(raw);
    aiAgent.clearVertexTokenCache();
    const keyStatus = await aiVault.setProviderKey('vertex', raw.trim());
    return { keyStatus, projectId: parsed.projectId, clientEmail: parsed.clientEmail };
  });
  handle('agent:clear-key', async (provider: unknown) => {
    const parsedProvider = agentProviderSchema.parse(provider);
    if (parsedProvider === 'vertex') aiAgent.clearVertexTokenCache();
    return aiVault.clearProviderKey(parsedProvider);
  });
  handle('agent:list-models', () => aiAgent.listModels());
  handle('agent:test-connection', () => aiAgent.testConnection());
  handle('agent:state', () => aiAgent.getState());
  handle('agent:continue', (id: unknown) => aiAgent.continueRun(z.string().uuid().parse(id)));
  handle('agent:send', (request: unknown) => aiAgent.sendMessage(agentSendSchema.parse(request)));
  handle('agent:edit-user', (input: unknown) =>
    aiAgent.editUserMessage(agentEditUserSchema.parse(input)),
  );
  handle('agent:edit-assistant', (input: unknown) =>
    aiAgent.editAssistantMessage(agentEditAssistantSchema.parse(input)),
  );
  handle('agent:regenerate', (input?: unknown) =>
    aiAgent.regenerate(agentRegenerateSchema.parse(input)),
  );
  handle('agent:rewind', (input: unknown) => aiAgent.rewindTo(agentRewindSchema.parse(input)));
  handle('agent:fork', (input: unknown) => aiAgent.forkFrom(agentForkSchema.parse(input)));
  handle('agent:list-sessions', () => aiAgent.listSessions());
  handle('agent:create-session', (input?: unknown) =>
    aiAgent.createSession(agentCreateSessionSchema.parse(input)),
  );
  handle('agent:link-session-project', (input: unknown) =>
    aiAgent.linkSessionProject(agentLinkSessionProjectSchema.parse(input)),
  );
  handle('agent:switch-session', (id: unknown) =>
    aiAgent.switchSession(z.string().min(1).parse(id)),
  );
  handle('agent:rename-session', (id: unknown, title: unknown) =>
    aiAgent.renameSession(z.string().min(1).parse(id), z.string().min(1).max(80).parse(title)),
  );
  handle('agent:delete-session', (id: unknown) =>
    aiAgent.deleteSession(z.string().min(1).parse(id)),
  );
  handle('agent:export-markdown', () => aiAgent.exportMarkdown());
  handle('agent:compact', (focus?: unknown) =>
    aiAgent.compact(z.string().max(1000).optional().parse(focus)),
  );
  handle('agent:approve', (stepId: unknown, approved: unknown) => {
    aiAgent.resolveApproval(z.string().min(1).parse(stepId), z.boolean().parse(approved));
  });
  handle('agent:resolve-plan', (response: unknown) => {
    aiAgent.resolvePlan(agentPlanResponseSchema.parse(response));
  });
  handle('agent:stop', () => {
    aiAgent.stop();
  });
  handle('agent:reset', () => aiAgent.reset());
  return login;
}
