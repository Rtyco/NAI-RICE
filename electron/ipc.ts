import { BrowserWindow, clipboard, ClipboardItem, ipcMain, shell } from 'electron';
import path from 'node:path';
import { z } from 'zod';
import type { Library as LibraryData, Reference, Vibe } from '../src/core/domain/types';
import { parseVertexServiceAccountJson } from '../src/core/ai/agentSecurity';
import {
  exportQualitySchema,
  exportRequestSchema,
  packageResultsRequestSchema,
  projectPackageRequestSchema,
  queueJobIdsSchema,
  queueReorderRequestSchema,
  sdStudioPackageRequestSchema,
  sdStudioResultsRequestSchema,
  sheetExportRequestSchema,
  generationFindRequestSchema,
} from '../src/core/validation/schemas';
import type {
  BorderLineMaskRequest,
  ImageDataSource,
  ImageInputRequest,
  MetadataVibeImport,
  OpenTarget,
  ReferenceImageSave,
  SourceImageAdd,
  SourceInputRequest,
} from '../src/shared/ipc';
import type { AccountService } from './services/AccountService';
import type { AiAgentService } from './services/AiAgent';
import type { AiKeyVault } from './services/AiKeyVault';
import type { AiTools } from './services/AiTools';
import type { Exporter } from './services/Exporter';
import type { McpClientInstaller } from './services/McpClientInstaller';
import type { McpServer } from './services/McpServer';
import type { RisuWorkspace } from './services/RisuWorkspace';
import {
  importPackageResults,
  importSDStudioResults,
  readPackageManifest,
} from './services/PackageImport';
import type { FilePicker } from './services/FilePicker';
import type { GenerationQueue } from './services/GenerationQueue';
import type { GenerationRequests } from './services/GenerationRequests';
import { toQueueView } from '../src/core/jobs/QueueView';
import type { TokenizerName } from '../src/core/prompts/PromptTokens';
import { toGenerationSummary } from '../src/core/model/generationSummary';
import type { BorderLineRequest } from '../src/core/model/lineFix';
import { findInRecord, type GenerationFindHit } from '../src/core/model/promptFields';
import { GENERATION_FIND_LIMIT } from '../src/shared/ipc';
import { setWindowZoom, windowState, ZOOM_STEP, zoomWindow } from './window';
import type { AppCache } from './services/AppCache';
import type { TokenizerFiles } from './services/TokenizerFiles';
import type { Library } from './services/Library';
import type { UpdateChecker } from './services/UpdateChecker';
import type { VibeFiles } from './services/VibeFiles';
import type { WorkspaceLock } from '../src/server/WorkspaceLock';
import type { WorkspaceMover } from './services/WorkspaceMover';
import type { WorkspaceShell } from './services/WorkspaceShell';

export type AppServices = {
  version: string;
  library: Library;
  workspaceLock: WorkspaceLock;
  workspace: WorkspaceShell;
  exporter: Exporter;
  files: FilePicker;
  account: AccountService;
  queue: GenerationQueue;
  requests: GenerationRequests;
  appCache: AppCache;
  updates: UpdateChecker;
  vibes: VibeFiles;
  tokenizers: TokenizerFiles;
  mover: WorkspaceMover;
  aiVault: AiKeyVault;
  aiTools: AiTools;
  aiAgent: AiAgentService;
  risu: RisuWorkspace;
  mcp: McpServer;
  mcpClients: McpClientInstaller;
};

const risuFieldsSchema = z.object({
  name: z.string(),
  creator: z.string(),
  characterVersion: z.string(),
  tags: z.array(z.string()),
  description: z.string(),
  personality: z.string(),
  scenario: z.string(),
  firstMessage: z.string(),
  alternateGreetings: z.array(z.string()),
  systemPrompt: z.string(),
  postHistoryInstructions: z.string(),
  creatorNotes: z.string(),
});

const risuLoreEntrySchema = z.object({
  uid: z.string().min(1),
  name: z.string(),
  keys: z.array(z.string()),
  content: z.string(),
  enabled: z.boolean(),
  constant: z.boolean(),
  insertionOrder: z.number(),
});

const risuPackScenesSchema = z.object({
  projectId: z.string().min(1),
  items: z
    .array(
      z.object({
        generationId: z.string().min(1),
        assetName: z.string().min(1),
      }),
    )
    .min(1),
  format: z.enum(['png', 'webp', 'avif']),
  quality: exportQualitySchema,
  processing: exportRequestSchema.shape.processing,
  conflictMode: z.enum(['replace', 'rename']),
  setFirstAsPortrait: z.boolean().optional(),
});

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

const risuCardDraftSchema = z.object({
  name: z.string(),
  fields: risuFieldsSchema.partial().optional(),
  lorebookName: z.string().optional(),
  loreEntries: z
    .array(
      z.object({
        name: z.string(),
        keys: z.array(z.string()).optional(),
        content: z.string(),
        enabled: z.boolean().optional(),
        constant: z.boolean().optional(),
      }),
    )
    .optional(),
  source: z
    .object({
      characterId: z.string().min(1).optional(),
      folder: z.string().min(1).optional(),
      projectId: z.string().min(1).optional(),
    })
    .optional(),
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

export function registerIpc(services: AppServices): void {
  const {
    library,
    workspace,
    exporter,
    files,
    account,
    queue,
    requests,
    appCache,
    updates,
    vibes,
    tokenizers,
    mover,
    aiVault,
    aiTools,
    aiAgent,
    risu,
    mcp,
    mcpClients,
  } = services;

  let mcpBooted = false;
  ipcMain.handle('library:load', async () => {
    const snapshot = await library.load();
    if (!mcpBooted) {
      mcpBooted = true;
      if (snapshot.library.settings.mcp.enabled) {
        void mcp.start(snapshot.library.settings.mcp.port).catch(() => undefined);
      }
    }
    const lockNotice = services.workspaceLock.notice;
    return lockNotice ? { ...snapshot, notices: [...snapshot.notices, lockNotice] } : snapshot;
  });
  ipcMain.handle('library:save', async (_event, data: LibraryData) => {
    await library.save(data);
    aiAgent.refreshMetrics();
  });
  ipcMain.handle('reference:save-images', (_event, request: ReferenceImageSave) =>
    library.saveReferenceImages(request.referenceId, request),
  );
  ipcMain.handle('reference:read-images', (_event, reference: Reference) =>
    library.readReferenceImages(reference),
  );
  ipcMain.handle('reference:copy-files', (_event, fromId: string, toId: string) =>
    library.copyReferenceFiles(fromId, toId),
  );
  ipcMain.handle('reference:delete-files', (_event, id: string) => workspace.trashReference(id));
  ipcMain.handle('project:prepare-inputs', (_event, projectId: string, reference: Reference) =>
    library.prepareInputs(projectId, reference),
  );
  ipcMain.handle(
    'project:prepare-aid-input',
    (_event, projectId: string, file: string, kind: unknown) => {
      if (kind !== 'character' && kind !== 'vibe')
        throw new Error('참고 방식이 올바르지 않습니다.');
      return library.prepareAidInput(projectId, file, kind);
    },
  );
  ipcMain.handle('picture:add', (_event, dataUrl: string) => library.addPicture(dataUrl));
  ipcMain.handle('vibe:import-file', (_event, text: string, name: string) =>
    vibes.importText(text, name),
  );
  ipcMain.handle('vibe:import-metadata', (_event, request: MetadataVibeImport) =>
    vibes.importMetadata(request),
  );
  ipcMain.handle('vibe:encodings', (_event, vibe: Pick<Vibe, 'image' | 'encodingId'>) =>
    vibes.encodings(vibe),
  );
  ipcMain.handle('project:prepare-image-input', (_event, request: ImageInputRequest) =>
    library.prepareImageInput(request),
  );
  ipcMain.handle('source:add', (_event, request: SourceImageAdd) =>
    library.addSourceImage(request),
  );
  ipcMain.handle('source:add-mask', (_event, dataUrl: string) => library.addSourceMask(dataUrl));
  ipcMain.handle('source:add-border-line-mask', (_event, request: BorderLineMaskRequest) =>
    library.addBorderLineMask(request),
  );
  ipcMain.handle('source:add-reference', (_event, reference: Reference) =>
    library.addSourceFromReference(reference),
  );
  ipcMain.handle('source:delete', (_event, file: string) => library.deleteSource(file));
  ipcMain.handle('image:read-data-url', (_event, source: ImageDataSource) =>
    library.readImageDataUrl(source),
  );
  ipcMain.handle('source:prepare-input', (_event, request: SourceInputRequest) =>
    library.prepareSourceInput(request),
  );
  ipcMain.handle('source:prepare-border-line', (_event, request: BorderLineRequest) =>
    library.prepareBorderLineInput(request),
  );
  ipcMain.handle('project:delete-files', async (_event, id: string) => {
    await queue.cancelProject(id);
    await workspace.trashProject(id);
  });
  // 목록은 요약만. 정보 패널이 열 때 기록 하나를 통째로 받는다.
  ipcMain.handle('generations:list', async (_event, id: string) =>
    (await library.listGenerations(id)).map(toGenerationSummary),
  );
  ipcMain.handle('generations:get', (_event, id: string, generationId: string) =>
    library.findGeneration(id, generationId),
  );
  ipcMain.handle('generations:find', async (_event, request: unknown) => {
    const { projectIds, query } = generationFindRequestSchema.parse(request);
    const hits: GenerationFindHit[] = [];
    for (const id of projectIds)
      for (const record of await library.listGenerations(id)) {
        const hit = findInRecord(record, query);
        if (hit) hits.push(hit);
      }
    hits.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { hits: hits.slice(0, GENERATION_FIND_LIMIT), total: hits.length };
  });
  ipcMain.handle(
    'generations:delete',
    (_event, id: string, generationIds: string[], options?: { permanent?: boolean }) =>
      workspace.deleteGenerations(id, generationIds, options?.permanent === true),
  );
  ipcMain.handle('library:open', (_event, target: OpenTarget) => workspace.open(target));
  ipcMain.handle('library:show-generation', (_event, id: string, generationId: string) =>
    workspace.showGeneration(id, generationId),
  );

  ipcMain.handle('file:save-json', (_event, data: unknown, name: string, title: string) =>
    exporter.saveJson(data, name, title || 'JSON 파일 저장'),
  );
  ipcMain.handle('file:save-text', (_event, text: string, name: string, title: string) =>
    exporter.saveText(String(text), name, title || '텍스트 파일 저장'),
  );
  ipcMain.handle('file:open-image', () => files.pickImage());
  ipcMain.handle('file:open-vibe', () => files.pickVibe());
  ipcMain.handle('file:export-vibes', (_event, list: Vibe[]) => vibes.export(list));
  ipcMain.handle(
    'file:save-image-as',
    (_event, id: string, generationId: string, name: string, quality: unknown) =>
      exporter.saveImageAs(id, generationId, name, exportQualitySchema.parse(quality)),
  );
  ipcMain.handle('file:copy-image', async (_event, id: string, generationId: string) => {
    const png = new Uint8Array(await exporter.pngOf(id, generationId));
    await clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) }),
    ]);
  });
  ipcMain.handle('file:export-images', (_event, request: unknown) =>
    exporter.exportImages(exportRequestSchema.parse(request)),
  );
  ipcMain.handle('file:export-project-package', (_event, request: unknown) => {
    const parsed = projectPackageRequestSchema.parse(request);
    return exporter.exportProjectPackage({ ...parsed, library: parsed.library as LibraryData });
  });
  ipcMain.handle('file:export-sdstudio-package', (_event, request: unknown) =>
    exporter.exportSDStudioPackage(sdStudioPackageRequestSchema.parse(request)),
  );
  ipcMain.handle('file:pick-import', (_event, title: string) =>
    files.pickImport(title || '가져올 파일 선택'),
  );
  ipcMain.handle('file:read-package', (_event, filePath: unknown) =>
    readPackageManifest(packageResultsRequestSchema.shape.path.parse(filePath)),
  );
  ipcMain.handle('file:import-package-results', (_event, request: unknown) => {
    return importPackageResults(library, packageResultsRequestSchema.parse(request));
  });
  ipcMain.handle('file:import-sdstudio-results', (_event, request: unknown) =>
    importSDStudioResults(library, sdStudioResultsRequestSchema.parse(request)),
  );
  ipcMain.handle('file:export-sheet', (_event, request: unknown) =>
    exporter.exportSheet(sheetExportRequestSchema.parse(request)),
  );
  ipcMain.handle('file:export-reference', (_event, reference: Reference) =>
    exporter.exportReference(reference),
  );
  ipcMain.handle('file:export-library', (_event, data: LibraryData) =>
    exporter.exportLibrary(data),
  );
  ipcMain.handle('file:export-project', (_event, data: LibraryData, projectId: string) =>
    exporter.exportProject(data, projectId),
  );

  ipcMain.handle('token:status', () => account.status());
  ipcMain.handle('token:add', (_event, name: string, token: string) =>
    account.addAccount(name, token),
  );
  ipcMain.handle('token:validate', () => account.validateStored());
  ipcMain.handle('token:rename', (_event, id: string, name: string) =>
    account.renameAccount(id, name),
  );
  ipcMain.handle('token:set-active', (_event, id: string) => account.setActive(id));
  ipcMain.handle('token:remove', (_event, id: string) => account.removeAccount(id));

  ipcMain.handle('generation:snapshot', () => toQueueView(queue.getSnapshot()));
  ipcMain.handle('generation:enqueue', (_event, request: unknown) => requests.enqueue(request));
  ipcMain.handle('generation:estimate', (_event, request: unknown) => requests.estimate(request));
  ipcMain.handle('generation:pause', async () => toQueueView(await queue.pause()));
  ipcMain.handle('generation:resume', async () => toQueueView(await queue.resume()));
  ipcMain.handle('generation:cancel', async (_event, jobId?: string) =>
    toQueueView(await queue.cancel(jobId)),
  );
  ipcMain.handle('generation:cancel-many', async (_event, jobIds: unknown) =>
    toQueueView(await queue.cancelMany(queueJobIdsSchema.parse(jobIds))),
  );
  ipcMain.handle('generation:reorder', async (_event, request: unknown) => {
    const { jobIds, beforeJobId } = queueReorderRequestSchema.parse(request);
    return toQueueView(await queue.reorder(jobIds, beforeJobId));
  });
  ipcMain.handle('generation:prioritize', async (_event, jobIds: unknown) =>
    toQueueView(await queue.prioritize(queueJobIdsSchema.parse(jobIds))),
  );
  ipcMain.handle('generation:retry-failed', async () => toQueueView(await queue.retryFailed()));
  ipcMain.handle('generation:retry-jobs', async (_event, jobIds: unknown) =>
    toQueueView(await queue.retryJobs(queueJobIdsSchema.parse(jobIds))),
  );
  ipcMain.handle('generation:clear-finished', async () => toQueueView(await queue.clearFinished()));

  ipcMain.handle('storage:usage', async () => ({
    ...(await library.usage()),
    app: await appCache.usage(),
  }));
  ipcMain.handle('storage:measure', (_event, id: string, generationIds: string[]) =>
    library.measureGenerations(id, generationIds),
  );
  ipcMain.handle('storage:inspect', async (_event, id: string) => {
    const { orphanFiles, orphanBytes, missingRecords } = await library.inspectProject(id);
    return { orphanFiles, orphanBytes, missingRecords };
  });
  ipcMain.handle('storage:repair', (_event, id: string) => workspace.repairProject(id));
  ipcMain.handle('storage:clear-cache', () => appCache.clear());
  ipcMain.handle('storage:location', () => mover.info());
  ipcMain.handle('storage:pick-folder', () => mover.pickFolder());
  ipcMain.handle('storage:plan-move', (_event, folder: string) => mover.plan(folder));
  ipcMain.handle('storage:move', (_event, folder: string) => mover.move(folder));
  ipcMain.handle('storage:moved', () => mover.moved());
  ipcMain.handle('storage:finish-move', (_event, trash: boolean) => mover.finishMove(trash));

  ipcMain.handle('app:version', () => services.version);
  ipcMain.handle('app:check-update', () => updates.check());
  ipcMain.handle('app:load-tokenizer', (_event, name: TokenizerName) => tokenizers.load(name));
  // 화면이 보낸 주소는 GitHub 것만 연다.
  ipcMain.handle('app:open-release', async (_event, url: unknown) => {
    if (typeof url !== 'string' || !url.startsWith('https://github.com/'))
      throw new Error('GitHub 주소만 열 수 있습니다.');
    await shell.openExternal(url);
  });
  ipcMain.on('app:zoom', (event, direction: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window && (direction === 'in' || direction === 'out'))
      zoomWindow(window, direction === 'in' ? ZOOM_STEP : -ZOOM_STEP);
  });
  ipcMain.on('app:set-zoom', (event, level: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window && typeof level === 'number' && Number.isFinite(level)) setWindowZoom(window, level);
  });
  ipcMain.handle('app:window-state', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) throw new Error('창을 찾을 수 없습니다.');
    return windowState(window);
  });
  ipcMain.on('app:titlebar', (event, colors: unknown) => {
    const hex = /^#[0-9a-f]{6}$/i;
    const { color, symbolColor } = (colors ?? {}) as Record<string, unknown>;
    if (typeof color !== 'string' || typeof symbolColor !== 'string') return;
    if (!hex.test(color) || !hex.test(symbolColor)) return;
    const window = BrowserWindow.fromWebContents(event.sender);
    window?.setTitleBarOverlay({ color, symbolColor });
    window?.setBackgroundColor(color);
  });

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

  ipcMain.handle('risu:summary', () => risu.getSummary());
  ipcMain.handle('risu:list-cards', () => risu.listCards());
  ipcMain.handle('risu:select-card', (_event, id: unknown) =>
    risu.selectCard(z.string().min(1).parse(id)),
  );
  ipcMain.handle('risu:delete-card', (_event, id: unknown) =>
    risu.deleteCard(z.string().min(1).parse(id)),
  );
  ipcMain.handle('risu:open-dialog', () => risu.openFromDialog());
  ipcMain.handle('risu:open-path', (_event, filePath: unknown) =>
    risu.openFromPath(z.string().min(1).parse(filePath)),
  );
  ipcMain.handle('risu:open-bytes', (_event, filename: unknown, bytes: unknown) => {
    const data =
      bytes instanceof Uint8Array
        ? bytes
        : ArrayBuffer.isView(bytes)
          ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
          : null;
    if (!data) throw new Error('올바른 파일 데이터가 아닙니다.');
    return risu.openFromBytes(z.string().min(1).parse(filename), data);
  });
  ipcMain.handle('risu:create-new', (_event, name?: unknown) =>
    risu.createNew(z.string().optional().parse(name)),
  );
  ipcMain.handle('risu:create-from-draft', (_event, draft: unknown) =>
    risu.createFromDraft(risuCardDraftSchema.parse(draft)),
  );
  ipcMain.handle('risu:close', () => {
    risu.close();
  });
  ipcMain.handle('risu:update-fields', (_event, fields: unknown) =>
    risu.updateFields(risuFieldsSchema.parse(fields)),
  );
  ipcMain.handle('risu:update-lorebook', (_event, lorebookName: unknown, loreEntries: unknown) =>
    risu.updateLorebook(
      z.string().parse(lorebookName),
      z.array(risuLoreEntrySchema).parse(loreEntries),
    ),
  );
  ipcMain.handle('risu:asset-thumb', (_event, assetId: unknown) =>
    risu.getAssetThumbnail(z.string().min(1).parse(assetId)),
  );
  ipcMain.handle('risu:asset-full', (_event, assetId: unknown) =>
    risu.getAssetFullDataUrl(z.string().min(1).parse(assetId)),
  );
  ipcMain.handle('risu:add-assets-dialog', () => risu.addAssetsFromDialog());
  ipcMain.handle('risu:replace-portrait-dialog', () => risu.replacePortraitFromDialog());
  ipcMain.handle('risu:set-asset-portrait', (_event, assetId: unknown) =>
    risu.setAssetAsPortrait(z.string().min(1).parse(assetId)),
  );
  ipcMain.handle('risu:rename-asset', (_event, assetId: unknown, name: unknown) =>
    risu.renameAsset(z.string().min(1).parse(assetId), z.string().min(1).parse(name)),
  );
  ipcMain.handle('risu:delete-assets', (_event, assetIds: unknown) =>
    risu.deleteAssets(z.array(z.string().min(1)).parse(assetIds)),
  );
  ipcMain.handle('risu:pack-scenes', (_event, request: unknown) =>
    risu.packProjectScenes(risuPackScenesSchema.parse(request)),
  );
  ipcMain.handle('risu:export', (_event, format: unknown) =>
    risu.exportCard(z.enum(['charx', 'png', 'json']).parse(format)),
  );
}
