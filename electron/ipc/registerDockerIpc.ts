import { ipcMain } from 'electron';
import { z } from 'zod';
import type { DockerService } from '../services/DockerService';

const saveConfigSchema = z.object({
  workspaceMode: z.enum(['shared', 'isolated', 'custom']),
  customWorkspaceDir: z.string().optional(),
  hostname: z.string(),
  authKey: z.string().optional(),
  authMode: z.enum(['tailscale', 'password']),
  allowedTailscaleUser: z.string().optional(),
  extraArgs: z.string().optional(),
});

const startOptionsSchema = z
  .object({
    quitAfterStart: z.boolean().optional(),
  })
  .optional();

export function registerDockerIpc(docker: DockerService): void {
  ipcMain.handle('docker:status', () => docker.getStatus());
  ipcMain.handle('docker:save-config', (_event, input: unknown) =>
    docker.saveConfig(saveConfigSchema.parse(input)),
  );
  ipcMain.handle('docker:pick-workspace', () => docker.pickWorkspaceDir());
  ipcMain.handle('docker:sync-bundle', () => docker.syncBundle());
  ipcMain.handle('docker:start', (_event, options?: unknown) =>
    docker.start(startOptionsSchema.parse(options)),
  );
  ipcMain.handle('docker:stop', () => docker.stop());
  ipcMain.handle('docker:rebuild', (_event, options?: unknown) =>
    docker.rebuild(startOptionsSchema.parse(options)),
  );
  ipcMain.handle('docker:reset-web-password', () => docker.resetWebPassword());
  ipcMain.handle('docker:open-folder', () => docker.openFolder());
  ipcMain.handle('docker:open-url', (_event, url: unknown) =>
    docker.openUrl(z.string().min(1).parse(url)),
  );
  ipcMain.handle('docker:export-shortcuts', (_event, target: unknown) =>
    docker.exportShortcuts(z.enum(['desktop', 'pick']).parse(target)),
  );
}
