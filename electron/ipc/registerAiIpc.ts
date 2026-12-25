import { clipboard, ipcMain, shell } from 'electron';
import path from 'node:path';
import { z } from 'zod';
import { parseVertexServiceAccountJson } from '../../src/core/ai/agentSecurity';
import type { AppServices } from '../ipc';

const agentMentionRefSchema = z.object({
  kind: z.enum(['project', 'character', 'emotionSet', 'pieceSet', 'folderBrief']),
  id: z.string().min(1),
  label: z.string().min(1),
});

const agentProviderSchema = z.enum(['openai-compat', 'gemini', 'vertex', 'anthropic']);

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

const mcpClientSchema = z.enum([
  'antigravity',
  'gemini-cli',
  'claude-code',
  'cursor',
  'codex',
  'claude-desktop',
]);
const mcpPortSchema = z.number().int().min(1024).max(65535).optional();

export function registerAiIpc(
  services: Pick<AppServices, 'library' | 'aiVault' | 'aiTools' | 'aiAgent' | 'mcp' | 'mcpClients'>,
): void {
  const { library, aiVault, aiTools, aiAgent, mcp, mcpClients } = services;

  ipcMain.handle('mcp:status', () => mcp.status());
  ipcMain.handle('mcp:start', (_event, port?: unknown) => mcp.start(mcpPortSchema.parse(port)));
  ipcMain.handle('mcp:stop', () => mcp.stop());
  ipcMain.handle('mcp:regenerate-token', () => mcp.regenerateToken());
  ipcMain.handle('mcp:config-preview', (_event, client: unknown) =>
    mcp.configPreview(mcpClientSchema.parse(client)),
  );
  ipcMain.handle('mcp:copy-config', async (_event, client: unknown) => {
    const snippet = await mcp.buildClientConfig(mcpClientSchema.parse(client));
    await clipboard.writeText(snippet.content);
    return { label: snippet.label };
  });
  ipcMain.handle('mcp:client-statuses', async () =>
    mcpClients.inspectAll(mcp.activePort, await mcp.readToken()),
  );
  ipcMain.handle('mcp:connect-client', async (_event, client: unknown) => {
    const token = await mcp.ensureToken();
    return mcpClients.connect(mcpClientSchema.parse(client), mcp.activePort, token);
  });
  ipcMain.handle('mcp:disconnect-client', async (_event, client: unknown) =>
    mcpClients.disconnect(mcpClientSchema.parse(client), mcp.activePort, await mcp.readToken()),
  );
  ipcMain.handle('mcp:activities', () => aiTools.getActivities());
  ipcMain.handle('mcp:tools', () => aiTools.getToolCatalog());
  ipcMain.handle('mcp:test-tool', (_event, name: unknown, args?: unknown) =>
    aiTools.testReadOnlyTool(z.string().min(1).parse(name), args),
  );
  ipcMain.handle('mcp:undo-activity', async (_event, activityId: unknown) => {
    const id = z.string().min(1).parse(activityId);
    const result = await aiTools.undoActivity(id);
    aiAgent.markActivityUndone(id);
    return result;
  });
  ipcMain.handle('mcp:clear-activities', () => {
    aiTools.clearActivities();
  });
  ipcMain.handle('mcp:open-export-folder', async (_event, directory: unknown) => {
    const requested = path.resolve(z.string().min(1).parse(directory));
    const exportsRoot = path.resolve(library.root, 'exports');
    if (requested !== exportsRoot && !requested.startsWith(`${exportsRoot}${path.sep}`)) {
      throw new Error('작업 폴더의 exports 경로만 열 수 있습니다.');
    }
    const verified = await library.verifyReal(requested);
    const error = await shell.openPath(verified);
    if (error) throw new Error(error);
  });

  ipcMain.handle('agent:key-status', () => aiVault.getProviderKeyStatus());
  ipcMain.handle('agent:save-key', async (_event, provider: unknown, key: unknown) => {
    const parsedProvider = agentProviderSchema.parse(provider);
    if (parsedProvider === 'vertex') aiAgent.clearVertexTokenCache();
    return aiVault.setProviderKey(parsedProvider, z.string().parse(key));
  });
  ipcMain.handle('agent:import-vertex-json', async (_event, jsonText: unknown) => {
    const raw = z.string().min(2).parse(jsonText);
    const parsed = parseVertexServiceAccountJson(raw);
    aiAgent.clearVertexTokenCache();
    const keyStatus = await aiVault.setProviderKey('vertex', raw.trim());
    return { keyStatus, projectId: parsed.projectId, clientEmail: parsed.clientEmail };
  });
  ipcMain.handle('agent:clear-key', async (_event, provider: unknown) => {
    const parsedProvider = agentProviderSchema.parse(provider);
    if (parsedProvider === 'vertex') aiAgent.clearVertexTokenCache();
    return aiVault.clearProviderKey(parsedProvider);
  });
  ipcMain.handle('agent:list-models', () => aiAgent.listModels());
  ipcMain.handle('agent:test-connection', () => aiAgent.testConnection());
  ipcMain.handle('agent:state', () => aiAgent.getState());
  ipcMain.handle('agent:send', (_event, request: unknown) =>
    aiAgent.sendMessage(agentSendSchema.parse(request)),
  );
  ipcMain.handle('agent:edit-user', (_event, input: unknown) =>
    aiAgent.editUserMessage(agentEditUserSchema.parse(input)),
  );
  ipcMain.handle('agent:edit-assistant', (_event, input: unknown) =>
    aiAgent.editAssistantMessage(agentEditAssistantSchema.parse(input)),
  );
  ipcMain.handle('agent:regenerate', (_event, input?: unknown) =>
    aiAgent.regenerate(agentRegenerateSchema.parse(input)),
  );
  ipcMain.handle('agent:rewind', (_event, input: unknown) =>
    aiAgent.rewindTo(agentRewindSchema.parse(input)),
  );
  ipcMain.handle('agent:fork', (_event, input: unknown) =>
    aiAgent.forkFrom(agentForkSchema.parse(input)),
  );
  ipcMain.handle('agent:list-sessions', () => aiAgent.listSessions());
  ipcMain.handle('agent:create-session', (_event, input?: unknown) =>
    aiAgent.createSession(agentCreateSessionSchema.parse(input)),
  );
  ipcMain.handle('agent:link-session-project', (_event, input: unknown) =>
    aiAgent.linkSessionProject(agentLinkSessionProjectSchema.parse(input)),
  );
  ipcMain.handle('agent:switch-session', (_event, id: unknown) =>
    aiAgent.switchSession(z.string().min(1).parse(id)),
  );
  ipcMain.handle('agent:rename-session', (_event, id: unknown, title: unknown) =>
    aiAgent.renameSession(z.string().min(1).parse(id), z.string().min(1).max(80).parse(title)),
  );
  ipcMain.handle('agent:delete-session', (_event, id: unknown) =>
    aiAgent.deleteSession(z.string().min(1).parse(id)),
  );
  ipcMain.handle('agent:export-markdown', () => aiAgent.exportMarkdown());
  ipcMain.handle('agent:compact', (_event, focus?: unknown) =>
    aiAgent.compact(z.string().max(1000).optional().parse(focus)),
  );
  ipcMain.handle('agent:approve', (_event, stepId: unknown, approved: unknown) => {
    aiAgent.resolveApproval(z.string().min(1).parse(stepId), z.boolean().parse(approved));
  });
  ipcMain.handle('agent:resolve-plan', (_event, response: unknown) => {
    aiAgent.resolvePlan(agentPlanResponseSchema.parse(response));
  });
  ipcMain.handle('agent:stop', () => {
    aiAgent.stop();
  });
  ipcMain.handle('agent:reset', () => aiAgent.reset());
}
