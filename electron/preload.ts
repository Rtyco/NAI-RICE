import type { AgentDraft } from '../src/core/ai/types';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AgentSessionState, McpActivityEntry, McpServerStatus } from '../src/core/ai/types';
import type { RisuCardListItem, RisuCardSummary } from '../src/core/risu/types';
import type { GenerationSummary, QueueView } from '../src/core/domain/types';
import type {
  AppCapabilities,
  DesktopApi,
  DockerStatus,
  GenerationPreview,
  McpExternalLibraryChange,
  TokenStatus,
  WindowState,
  WorkspaceMoveProgress,
} from '../src/shared/ipc';

// sandbox: true preload은 상대 경로 청크를 require할 수 없어 상수를 직접 둔다.
const DESKTOP_CAPABILITIES: AppCapabilities = {
  runtime: 'electron',
  canOpenFolders: true,
  canMoveWorkspace: true,
  canControlWindow: true,
  agentAvailable: true,
  risuAvailable: true,
  mcpAvailable: true,
  dockerAvailable: true,
  hasAuth: false,
};

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: DesktopApi = {
  loadLibrary: () => ipcRenderer.invoke('library:load'),
  saveLibrary: (library) => ipcRenderer.invoke('library:save', library),
  saveReferenceImages: (request) => ipcRenderer.invoke('reference:save-images', request),
  readReferenceImages: (reference) => ipcRenderer.invoke('reference:read-images', reference),
  copyReferenceFiles: (fromId, toId) => ipcRenderer.invoke('reference:copy-files', fromId, toId),
  deleteReferenceFiles: (id) => ipcRenderer.invoke('reference:delete-files', id),
  prepareAidInput: (projectId, file, kind) =>
    ipcRenderer.invoke('project:prepare-aid-input', projectId, file, kind),
  addPicture: (dataUrl) => ipcRenderer.invoke('picture:add', dataUrl),
  importVibeFile: (text, name) => ipcRenderer.invoke('vibe:import-file', text, name),
  importMetadataVibes: (request) => ipcRenderer.invoke('vibe:import-metadata', request),
  vibeEncodings: (vibe) => ipcRenderer.invoke('vibe:encodings', vibe),
  prepareInputs: (projectId, reference) =>
    ipcRenderer.invoke('project:prepare-inputs', projectId, reference),
  prepareImageInput: (request) => ipcRenderer.invoke('project:prepare-image-input', request),
  addSourceImage: (request) => ipcRenderer.invoke('source:add', request),
  addSourceMask: (dataUrl) => ipcRenderer.invoke('source:add-mask', dataUrl),
  addBorderLineMask: (request) => ipcRenderer.invoke('source:add-border-line-mask', request),
  addSourceFromReference: (reference) => ipcRenderer.invoke('source:add-reference', reference),
  deleteSourceImage: (file) => ipcRenderer.invoke('source:delete', file),
  prepareSourceInput: (request) => ipcRenderer.invoke('source:prepare-input', request),
  prepareBorderLineInput: (request) => ipcRenderer.invoke('source:prepare-border-line', request),
  readImageDataUrl: (source) => ipcRenderer.invoke('image:read-data-url', source),
  deleteProjectFiles: (id) => ipcRenderer.invoke('project:delete-files', id),
  listGenerations: (id) => ipcRenderer.invoke('generations:list', id),
  getGeneration: (id, generationId) => ipcRenderer.invoke('generations:get', id, generationId),
  findGenerations: (request) => ipcRenderer.invoke('generations:find', request),
  deleteGenerations: (id, generationIds, options) =>
    ipcRenderer.invoke('generations:delete', id, generationIds, options),
  mediaUrl: (owner, relative) =>
    `desk-media://local/${[
      ...(owner.kind === 'source'
        ? ['sources']
        : owner.kind === 'picture'
          ? ['pictures']
          : [owner.kind === 'project' ? 'projects' : 'references', owner.id]),
      ...relative.split('/'),
    ]
      .map(encodeURIComponent)
      .join('/')}`,
  openInExplorer: (target) => ipcRenderer.invoke('library:open', target),
  showGeneration: (id, generationId) =>
    ipcRenderer.invoke('library:show-generation', id, generationId),

  saveJsonFile: (data, name, title) => ipcRenderer.invoke('file:save-json', data, name, title),
  saveTextFile: (text, name, title) => ipcRenderer.invoke('file:save-text', text, name, title),
  openImageFile: () => ipcRenderer.invoke('file:open-image'),
  saveImageAs: (id, generationId, name, quality) =>
    ipcRenderer.invoke('file:save-image-as', id, generationId, name, quality),
  copyImage: (id, generationId) => ipcRenderer.invoke('file:copy-image', id, generationId),
  exportImages: (request) => ipcRenderer.invoke('file:export-images', request),
  exportSheet: (request) => ipcRenderer.invoke('file:export-sheet', request),
  exportProjectPackage: (request) => ipcRenderer.invoke('file:export-project-package', request),
  exportSDStudioPackage: (request) => ipcRenderer.invoke('file:export-sdstudio-package', request),
  pickImportFile: (title) => ipcRenderer.invoke('file:pick-import', title),
  pathForFile: (file) => webUtils.getPathForFile(file),
  readPackage: (filePath) => ipcRenderer.invoke('file:read-package', filePath),
  importSDStudioResults: (request) => ipcRenderer.invoke('file:import-sdstudio-results', request),
  importPackageResults: (request) => ipcRenderer.invoke('file:import-package-results', request),
  exportReference: (reference) => ipcRenderer.invoke('file:export-reference', reference),
  exportLibrary: (library) => ipcRenderer.invoke('file:export-library', library),
  exportProject: (library, projectId) =>
    ipcRenderer.invoke('file:export-project', library, projectId),
  openVibeFile: () => ipcRenderer.invoke('file:open-vibe'),
  exportVibes: (vibes) => ipcRenderer.invoke('file:export-vibes', vibes),

  tokenStatus: () => ipcRenderer.invoke('token:status'),
  addAccount: (name, token) => ipcRenderer.invoke('token:add', name, token),
  validateStoredToken: () => ipcRenderer.invoke('token:validate'),
  renameAccount: (id, name) => ipcRenderer.invoke('token:rename', id, name),
  setActiveAccount: (id) => ipcRenderer.invoke('token:set-active', id),
  removeAccount: (id) => ipcRenderer.invoke('token:remove', id),

  queueSnapshot: () => ipcRenderer.invoke('generation:snapshot'),
  enqueueGeneration: (request) => ipcRenderer.invoke('generation:enqueue', request),
  estimateGeneration: (request) => ipcRenderer.invoke('generation:estimate', request),
  pauseQueue: () => ipcRenderer.invoke('generation:pause'),
  resumeQueue: () => ipcRenderer.invoke('generation:resume'),
  cancelQueue: (jobId) => ipcRenderer.invoke('generation:cancel', jobId),
  cancelJobs: (jobIds) => ipcRenderer.invoke('generation:cancel-many', jobIds),
  reorderQueue: (jobIds, beforeJobId) =>
    ipcRenderer.invoke('generation:reorder', { jobIds, beforeJobId }),
  prioritizeQueue: (jobIds) => ipcRenderer.invoke('generation:prioritize', jobIds),
  retryFailed: () => ipcRenderer.invoke('generation:retry-failed'),
  retryJobs: (jobIds) => ipcRenderer.invoke('generation:retry-jobs', jobIds),
  clearFinished: () => ipcRenderer.invoke('generation:clear-finished'),
  storageUsage: () => ipcRenderer.invoke('storage:usage'),
  measureGenerations: (id, generationIds) =>
    ipcRenderer.invoke('storage:measure', id, generationIds),
  inspectProject: (id) => ipcRenderer.invoke('storage:inspect', id),
  repairProject: (id) => ipcRenderer.invoke('storage:repair', id),
  clearAppCache: () => ipcRenderer.invoke('storage:clear-cache'),
  workspaceLocation: () => ipcRenderer.invoke('storage:location'),
  pickWorkspaceFolder: () => ipcRenderer.invoke('storage:pick-folder'),
  planWorkspaceMove: (folder) => ipcRenderer.invoke('storage:plan-move', folder),
  moveWorkspace: (folder) => ipcRenderer.invoke('storage:move', folder),
  onWorkspaceMoveProgress: (listener) =>
    subscribe<WorkspaceMoveProgress>('storage:move-progress', listener),
  movedWorkspace: () => ipcRenderer.invoke('storage:moved'),
  finishWorkspaceMove: (trash) => ipcRenderer.invoke('storage:finish-move', trash),
  onQueueUpdate: (listener) => subscribe<QueueView>('generation:queue-update', listener),
  onGenerationAdded: (listener) =>
    subscribe<GenerationSummary>('generation:record-added', listener),
  onGenerationPreview: (listener) => subscribe<GenerationPreview>('generation:preview', listener),
  onWindowState: (listener) => subscribe<WindowState>('app:window-state', listener),
  onTokenStatus: (listener) => subscribe<TokenStatus>('token:status', listener),

  capabilities: () => DESKTOP_CAPABILITIES,
  appVersion: () => ipcRenderer.invoke('app:version'),
  checkForUpdate: () => ipcRenderer.invoke('app:check-update'),
  loadTokenizer: (name) => ipcRenderer.invoke('app:load-tokenizer', name),
  openReleasePage: (url) => ipcRenderer.invoke('app:open-release', url),
  setTitleBarColors: (colors) => ipcRenderer.send('app:titlebar', colors),
  zoomWindow: (direction) => ipcRenderer.send('app:zoom', direction),
  setZoomLevel: (level) => ipcRenderer.send('app:set-zoom', level),
  windowState: () => ipcRenderer.invoke('app:window-state'),

  mcpStatus: () => ipcRenderer.invoke('mcp:status'),
  mcpStart: (port) => ipcRenderer.invoke('mcp:start', port),
  mcpStop: () => ipcRenderer.invoke('mcp:stop'),
  mcpRegenerateToken: () => ipcRenderer.invoke('mcp:regenerate-token'),
  mcpConfigPreview: (client) => ipcRenderer.invoke('mcp:config-preview', client),
  mcpCopyConfig: (client) => ipcRenderer.invoke('mcp:copy-config', client),
  mcpClientStatuses: () => ipcRenderer.invoke('mcp:client-statuses'),
  mcpConnectClient: (client) => ipcRenderer.invoke('mcp:connect-client', client),
  mcpDisconnectClient: (client) => ipcRenderer.invoke('mcp:disconnect-client', client),
  mcpActivities: () => ipcRenderer.invoke('mcp:activities'),
  mcpTools: () => ipcRenderer.invoke('mcp:tools'),
  mcpTestTool: (name, args) => ipcRenderer.invoke('mcp:test-tool', name, args),
  mcpUndoActivity: (activityId) => ipcRenderer.invoke('mcp:undo-activity', activityId),
  mcpClearActivities: () => ipcRenderer.invoke('mcp:clear-activities'),
  mcpOpenExportFolder: (directory) => ipcRenderer.invoke('mcp:open-export-folder', directory),
  onMcpStatus: (listener) => subscribe<McpServerStatus>('mcp:status', listener),
  onMcpActivity: (listener) => subscribe<McpActivityEntry>('mcp:activity', listener),
  onMcpLibraryChanged: (listener) =>
    subscribe<McpExternalLibraryChange>('mcp:library-changed', listener),

  agentCopilotLogin: (action, id) => ipcRenderer.invoke('agent:copilot-login', action, id),
  agentBindCompatibleKey: (baseUrl) => ipcRenderer.invoke('agent:bind-compatible-key', baseUrl),
  agentKeyStatus: () => ipcRenderer.invoke('agent:key-status'),
  agentSaveKey: (provider, key) => ipcRenderer.invoke('agent:save-key', provider, key),
  agentImportVertexJson: (jsonText) => ipcRenderer.invoke('agent:import-vertex-json', jsonText),
  agentClearKey: (provider) => ipcRenderer.invoke('agent:clear-key', provider),
  agentListModels: () => ipcRenderer.invoke('agent:list-models'),
  agentTestConnection: () => ipcRenderer.invoke('agent:test-connection'),
  agentState: () => ipcRenderer.invoke('agent:state'),
  agentContinue: (id) => ipcRenderer.invoke('agent:continue', id),
  agentSend: (request) => ipcRenderer.invoke('agent:send', request),
  agentEditUser: (input) => ipcRenderer.invoke('agent:edit-user', input),
  agentEditAssistant: (input) => ipcRenderer.invoke('agent:edit-assistant', input),
  agentRegenerate: (input) => ipcRenderer.invoke('agent:regenerate', input),
  agentRewind: (input) => ipcRenderer.invoke('agent:rewind', input),
  agentFork: (input) => ipcRenderer.invoke('agent:fork', input),
  agentListSessions: () => ipcRenderer.invoke('agent:list-sessions'),
  agentCreateSession: (input) => ipcRenderer.invoke('agent:create-session', input),
  agentLinkSessionProject: (input) => ipcRenderer.invoke('agent:link-session-project', input),
  agentSwitchSession: (id) => ipcRenderer.invoke('agent:switch-session', id),
  agentRenameSession: (id, title) => ipcRenderer.invoke('agent:rename-session', id, title),
  agentDeleteSession: (id) => ipcRenderer.invoke('agent:delete-session', id),
  agentExportMarkdown: () => ipcRenderer.invoke('agent:export-markdown'),
  agentCompact: (focus) => ipcRenderer.invoke('agent:compact', focus),
  agentApprove: (stepId, approved) => ipcRenderer.invoke('agent:approve', stepId, approved),
  agentResolvePlan: (response) => ipcRenderer.invoke('agent:resolve-plan', response),
  agentStop: () => ipcRenderer.invoke('agent:stop'),
  agentReset: () => ipcRenderer.invoke('agent:reset'),
  onAgentDraft: (listener) => subscribe<AgentDraft>('agent:draft', listener),
  onAgentState: (listener) => subscribe<AgentSessionState>('agent:state', listener),

  risuGetSummary: () => ipcRenderer.invoke('risu:summary'),
  risuListCards: () => ipcRenderer.invoke('risu:list-cards'),
  risuSelectCard: (id) => ipcRenderer.invoke('risu:select-card', id),
  risuDeleteCard: (id) => ipcRenderer.invoke('risu:delete-card', id),
  risuRenameCard: (id, name) => ipcRenderer.invoke('risu:rename-card', id, name),
  risuDuplicateCard: (id) => ipcRenderer.invoke('risu:duplicate-card', id),
  risuReorderCards: (ids, grabbedId, targetId, keepFolder) =>
    ipcRenderer.invoke('risu:reorder-cards', ids, grabbedId, targetId, keepFolder),
  risuSetCardsFolder: (ids, folder) => ipcRenderer.invoke('risu:set-cards-folder', ids, folder),
  risuGroupCardsIntoFolder: (ids, name) => ipcRenderer.invoke('risu:group-cards-folder', ids, name),
  risuMoveCardsIntoFolder: (ids, name) => ipcRenderer.invoke('risu:move-cards-folder', ids, name),
  risuRenameCardFolder: (from, to) => ipcRenderer.invoke('risu:rename-card-folder', from, to),
  risuUngroupCardFolder: (name) => ipcRenderer.invoke('risu:ungroup-card-folder', name),
  risuRestoreCardLayout: (layout) => ipcRenderer.invoke('risu:restore-card-layout', layout),
  risuOpenDialog: () => ipcRenderer.invoke('risu:open-dialog'),
  risuOpenPath: (filePath) => ipcRenderer.invoke('risu:open-path', filePath),
  risuOpenBytes: (filename, bytes) => ipcRenderer.invoke('risu:open-bytes', filename, bytes),
  risuCreateNew: (name) => ipcRenderer.invoke('risu:create-new', name),
  risuCreateFromDraft: (draft) => ipcRenderer.invoke('risu:create-from-draft', draft),
  risuClose: () => ipcRenderer.invoke('risu:close'),
  risuUpdateFields: (fields) => ipcRenderer.invoke('risu:update-fields', fields),
  risuUpdateLorebook: (lorebookName, loreEntries) =>
    ipcRenderer.invoke('risu:update-lorebook', lorebookName, loreEntries),
  risuAssetThumb: (assetId) => ipcRenderer.invoke('risu:asset-thumb', assetId),
  risuAssetFull: (assetId) => ipcRenderer.invoke('risu:asset-full', assetId),
  risuAddAssetsDialog: () => ipcRenderer.invoke('risu:add-assets-dialog'),
  risuReplacePortraitDialog: () => ipcRenderer.invoke('risu:replace-portrait-dialog'),
  risuSetAssetPortrait: (assetId) => ipcRenderer.invoke('risu:set-asset-portrait', assetId),
  risuRenameAsset: (assetId, name) => ipcRenderer.invoke('risu:rename-asset', assetId, name),
  risuDeleteAssets: (assetIds) => ipcRenderer.invoke('risu:delete-assets', assetIds),
  risuPackScenes: (request) => ipcRenderer.invoke('risu:pack-scenes', request),
  risuExport: (format) => ipcRenderer.invoke('risu:export', format),
  onRisuChanged: (listener) => subscribe<RisuCardSummary | null>('risu:changed', listener),
  onRisuListChanged: (listener) => subscribe<RisuCardListItem[]>('risu:list-changed', listener),

  dockerStatus: () => ipcRenderer.invoke('docker:status'),
  dockerSaveConfig: (input) => ipcRenderer.invoke('docker:save-config', input),
  dockerPickWorkspaceDir: () => ipcRenderer.invoke('docker:pick-workspace'),
  dockerSyncBundle: () => ipcRenderer.invoke('docker:sync-bundle'),
  dockerStart: (options) => ipcRenderer.invoke('docker:start', options),
  dockerStop: () => ipcRenderer.invoke('docker:stop'),
  dockerRebuild: (options) => ipcRenderer.invoke('docker:rebuild', options),
  dockerResetWebPassword: () => ipcRenderer.invoke('docker:reset-web-password'),
  dockerOpenFolder: () => ipcRenderer.invoke('docker:open-folder'),
  dockerOpenUrl: (url) => ipcRenderer.invoke('docker:open-url', url),
  dockerExportShortcuts: (target) => ipcRenderer.invoke('docker:export-shortcuts', target),
  onDockerStatus: (listener) => subscribe<DockerStatus>('docker:status', listener),
};

contextBridge.exposeInMainWorld('referenceDesk', api);
