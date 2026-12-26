import { clipboard, ipcMain, shell } from 'electron';
import path from 'node:path';
import { z } from 'zod';
import { registerAgentHandlers } from '../services/ai/agentHandlers';
import type { AppServices } from '../ipc';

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

  registerAgentHandlers(aiAgent, aiVault, (name, handler) =>
    ipcMain.handle(name, (_event, ...args: unknown[]) => handler(...args)),
  );
}
