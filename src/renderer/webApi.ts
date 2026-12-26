import { z } from 'zod';
import { exportLibrary } from '../core/backup/Backups';
import { librarySchema } from '../core/validation/schemas';
import type { McpServerStatus } from '../core/ai/types';
import { DEFAULT_MCP_PORT } from '../core/ai/types';
import type { GenerationRecord, GenerationSummary, QueueView } from '../core/domain/types';
import type {
  AppCapabilities,
  DesktopApi,
  ExportResult,
  ExternalLibraryChange,
  GenerationEnqueueResult,
  GenerationFindResult,
  GenerationMeasure,
  GenerationPreview,
  ImportedVibe,
  ImportFilePick,
  LibrarySnapshot,
  LibraryVersion,
  MediaOwner,
  OpenImageResult,
  OpenTextFileResult,
  PackageResultsImport,
  PreparedImage,
  PreparedInputs,
  PreparedSourceInput,
  ProjectInspection,
  ReferenceImages,
  ReferenceSource,
  SDStudioResultsImport,
  StorageUsage,
  StoredSource,
  TokenStatus,
  VibeEncodingInfo,
  WorkspaceLocationInfo,
} from '../shared/ipc';
import type { UpdateCheckResult } from '../core/update/UpdateCheck';

const WEB_CAPABILITIES: AppCapabilities = {
  runtime: 'web',
  canOpenFolders: false,
  canMoveWorkspace: false,
  canControlWindow: false,
  agentAvailable: false,
  risuAvailable: false,
  mcpAvailable: false,
  dockerAvailable: false,
  hasAuth: true,
};

const DISABLED_MCP: McpServerStatus = {
  running: false,
  host: '127.0.0.1',
  port: DEFAULT_MCP_PORT,
  url: '',
  tokenStored: false,
  tokenPreview: '',
  secureStorageAvailable: false,
  requestCount: 0,
};

type DownloadResponse = { downloadId: string; filename: string; count?: number };

type ApiErrorPayload = {
  error?: string;
  conflict?: unknown;
};

const versionSchema = z.object({
  revision: z.number().int().positive(),
  instanceId: z.string().min(1),
});
const changeSchema = versionSchema.extend({
  library: librarySchema,
  clientId: z.string().optional(),
});
class SaveConflict extends Error {
  constructor(readonly change: z.infer<typeof changeSchema>) {
    super('라이브러리 변경 사항이 충돌했습니다.');
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function triggerBlobDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function triggerServerDownload(downloadId: string, filename: string): void {
  const link = document.createElement('a');
  link.href = `/api/download/${encodeURIComponent(downloadId)}`;
  link.download = filename;
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
}

function pickLocalFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    let settled = false;
    const finish = (file: File | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('focus', onFocus);
      input.remove();
      resolve(file);
    };
    const onFocus = () => {
      // Safari/older browsers do not always fire `cancel`; settle shortly after focus returns.
      setTimeout(() => {
        if (!settled && !input.files?.length) finish(null);
      }, 400);
    };
    input.addEventListener('change', () => finish(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => finish(null));
    window.addEventListener('focus', onFocus, { once: true });
    document.body.append(input);
    input.click();
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('파일을 읽지 못했습니다.'));
    reader.readAsDataURL(file);
  });
}

function mediaPath(owner: MediaOwner, relative: string): string {
  const segments = [
    ...(owner.kind === 'source'
      ? ['sources']
      : owner.kind === 'picture'
        ? ['pictures']
        : [owner.kind === 'project' ? 'projects' : 'references', owner.id]),
    ...relative.split('/'),
  ];
  return `/api/media/${segments.map(encodeURIComponent).join('/')}`;
}

export function createWebApi(
  options: {
    agentAvailable?: boolean;
    risuAvailable?: boolean;
    onUnauthorized?: () => void;
    authMode?: 'tailscale' | 'password' | 'proxy';
  } = {},
): DesktopApi {
  const capabilities: AppCapabilities = options.authMode
    ? {
        ...WEB_CAPABILITIES,
        authMode: options.authMode,
        agentAvailable: options.agentAvailable === true,
        risuAvailable: options.risuAvailable === true,
      }
    : WEB_CAPABILITIES;
  const clientId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  let version: LibraryVersion | undefined;
  const retiredServers = new Set<string>();
  let eventSource: EventSource | undefined;

  const queueListeners = new Set<(snapshot: QueueView) => void>();
  const addedListeners = new Set<(record: GenerationSummary) => void>();
  const previewListeners = new Set<(preview: GenerationPreview) => void>();
  const tokenListeners = new Set<(status: TokenStatus) => void>();
  const libraryListeners = new Set<(change: ExternalLibraryChange) => void>();

  const advanceVersion = (next: LibraryVersion) => {
    if (retiredServers.has(next.instanceId)) return false;
    if (version) {
      if (next.instanceId === version.instanceId && next.revision <= version.revision) return false;
      if (next.instanceId !== version.instanceId) retiredServers.add(version.instanceId);
    }
    version = { instanceId: next.instanceId, revision: next.revision };
    return true;
  };

  const receiveLibrary = (change: z.infer<typeof changeSchema>) => {
    if (!advanceVersion(change) || change.clientId === clientId) return;
    for (const listener of libraryListeners) listener({ library: change.library });
  };

  const ensureEvents = () => {
    if (eventSource) return;
    const source = new EventSource('/api/events', { withCredentials: true });
    source.addEventListener('queue:update', (event) => {
      const payload = JSON.parse((event as MessageEvent<string>).data) as QueueView;
      for (const listener of queueListeners) listener(payload);
    });
    source.addEventListener('generation:added', (event) => {
      const payload = JSON.parse((event as MessageEvent<string>).data) as GenerationSummary;
      for (const listener of addedListeners) listener(payload);
    });
    source.addEventListener('generation:preview', (event) => {
      const payload = JSON.parse((event as MessageEvent<string>).data) as GenerationPreview;
      for (const listener of previewListeners) listener(payload);
    });
    source.addEventListener('token:status', (event) => {
      const payload = JSON.parse((event as MessageEvent<string>).data) as TokenStatus;
      for (const listener of tokenListeners) listener(payload);
    });
    source.addEventListener('library:changed', (event) => {
      if (eventSource !== source) return;
      const change = changeSchema.safeParse(JSON.parse((event as MessageEvent<string>).data));
      if (change.success) receiveLibrary(change.data);
    });
    source.addEventListener('open', () => {
      if (!version || eventSource !== source) return;
      void rpc<unknown>('library:current')
        .then((data) => {
          if (eventSource === source) receiveLibrary(changeSchema.parse(data));
        })
        .catch(() => {
          if (eventSource === source)
            for (const listener of libraryListeners) listener({ syncFailed: true });
        });
    });
    eventSource = source;
  };

  const closeEvents = () => {
    eventSource?.close();
    eventSource = undefined;
  };

  const maybeCloseEvents = () => {
    const activeCount =
      queueListeners.size +
      addedListeners.size +
      previewListeners.size +
      tokenListeners.size +
      libraryListeners.size;
    if (activeCount === 0) closeEvents();
  };

  const subscribeSet = <T>(
    set: Set<(payload: T) => void>,
    listener: (payload: T) => void,
  ): (() => void) => {
    ensureEvents();
    set.add(listener);
    return () => {
      set.delete(listener);
      maybeCloseEvents();
    };
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', closeEvents);
  }

  const rpc = async <T>(method: string, body: Record<string, unknown> = {}): Promise<T> => {
    const response = await fetch(`/api/rpc/${encodeURIComponent(method)}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-NAI-RICE-Client': '1',
      },
      body: JSON.stringify(body),
    });
    if (response.status === 401) {
      closeEvents();
      options.onUnauthorized?.();
      throw new Error('세션이 만료되었습니다. 다시 로그인하십시오.');
    }
    const parsed = (await response.json().catch(() => ({}))) as { result?: T } & ApiErrorPayload;
    if (method === 'library:save' && response.status === 409) {
      const result = changeSchema.safeParse(parsed.conflict);
      if (result.success) throw new SaveConflict(result.data);
    }
    if (!response.ok) {
      throw new Error(parsed.error ?? `서버 요청 실패 (${response.status})`);
    }
    return parsed.result as T;
  };

  const authPost = async (pathname: string, body: Record<string, unknown> = {}) => {
    const response = await fetch(pathname, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-NAI-RICE-Client': '1',
      },
      body: JSON.stringify(body),
    });
    const parsed = (await response.json().catch(() => ({}))) as ApiErrorPayload;
    if (!response.ok) throw new Error(parsed.error ?? `요청 실패 (${response.status})`);
  };

  const unsupported = async (label: string): Promise<never> => {
    throw new Error(`웹 모드에서는 ${label} 기능을 사용할 수 없습니다.`);
  };

  const noopUnsub = () => () => undefined;

  return {
    loadLibrary: async () => {
      const snapshot = await rpc<LibrarySnapshot & LibraryVersion>('library:load');
      advanceVersion(versionSchema.parse(snapshot));
      return { root: snapshot.root, library: snapshot.library, notices: snapshot.notices };
    },
    downloadDraft: (library) =>
      triggerBlobDownload(
        'NAI-RICE-draft.json',
        JSON.stringify(exportLibrary(library, {}), null, 2),
        'application/json',
      ),
    saveLibrary: async (library) => {
      if (!version) throw new Error('라이브러리를 다시 불러오십시오.');
      try {
        const saved = await rpc<LibraryVersion>('library:save', {
          library,
          baseRevision: version.revision,
          instanceId: version.instanceId,
          clientId,
        });
        advanceVersion(versionSchema.parse(saved));
        return;
      } catch (error) {
        if (!(error instanceof SaveConflict)) throw error;
        receiveLibrary(error.change);
        return 'conflict';
      }
    },
    saveReferenceImages: (request) => rpc('reference:save-images', { request }),
    readReferenceImages: (reference) =>
      rpc<ReferenceImages | null>('reference:read-images', { reference }),
    copyReferenceFiles: (fromId, toId) => rpc('reference:copy-files', { fromId, toId }),
    deleteReferenceFiles: (id) => rpc('reference:delete-files', { id }),
    prepareInputs: (projectId, reference) =>
      rpc<PreparedInputs>('project:prepare-inputs', { projectId, reference }),
    prepareAidInput: (projectId, file, kind) =>
      rpc<PreparedImage>('project:prepare-aid-input', { projectId, file, kind }),
    addPicture: (dataUrl) => rpc('picture:add', { dataUrl }),
    importVibeFile: (text, name) => rpc<ImportedVibe[]>('vibe:import-file', { text, name }),
    importMetadataVibes: (request) => rpc<ImportedVibe[]>('vibe:import-metadata', { request }),
    vibeEncodings: (vibe) => rpc<VibeEncodingInfo[]>('vibe:encodings', { vibe }),
    prepareImageInput: (request) => rpc<PreparedImage>('project:prepare-image-input', { request }),
    addSourceImage: (request) => rpc<StoredSource>('source:add', { request }),
    addSourceMask: (dataUrl) => rpc<string>('source:add-mask', { dataUrl }),
    addBorderLineMask: (request) => rpc('source:add-border-line-mask', { request }),
    addSourceFromReference: (reference) =>
      rpc<ReferenceSource>('source:add-reference', { reference }),
    deleteSourceImage: (file) => rpc('source:delete', { file }),
    prepareSourceInput: (request) => rpc<PreparedSourceInput>('source:prepare-input', { request }),
    prepareBorderLineInput: (request) => rpc('source:prepare-border-line', { request }),
    readImageDataUrl: (source) => rpc<string>('image:read-data-url', { source }),
    deleteProjectFiles: (id) => rpc('project:delete-files', { id }),
    listGenerations: (id) => rpc<GenerationSummary[]>('generations:list', { id }),
    getGeneration: (id, generationId) =>
      rpc<GenerationRecord>('generations:get', { id, generationId }),
    findGenerations: (request) => rpc<GenerationFindResult>('generations:find', { request }),
    deleteGenerations: (id, generationIds, opts) =>
      rpc('generations:delete', { id, generationIds, options: opts }),
    mediaUrl: mediaPath,
    openInExplorer: () => unsupported('폴더 열기'),
    showGeneration: () => unsupported('폴더에서 보기'),
    onLibraryChanged: (listener) => subscribeSet(libraryListeners, listener),

    saveJsonFile: async (data, suggestedName) => {
      const filename = suggestedName.endsWith('.json') ? suggestedName : `${suggestedName}.json`;
      triggerBlobDownload(filename, `${JSON.stringify(data, null, 2)}\n`, 'application/json');
      return filename;
    },
    saveTextFile: async (text, suggestedName) => {
      const filename = suggestedName.endsWith('.txt') ? suggestedName : `${suggestedName}.txt`;
      triggerBlobDownload(filename, `${text}\n`, 'text/plain; charset=utf-8');
      return filename;
    },
    openImageFile: async (): Promise<OpenImageResult | null> => {
      const file = await pickLocalFile(
        'image/png,image/jpeg,image/webp,image/avif,.png,.jpg,.jpeg,.webp,.avif',
      );
      if (!file) return null;
      const dataUrl = await readFileAsDataUrl(file);
      return {
        path: file.name,
        name: file.name,
        mimeType: file.type || 'image/png',
        dataUrl,
      };
    },
    saveImageAs: async (projectId, generationId, suggestedName, quality) => {
      const download = await rpc<DownloadResponse>('file:save-image-as', {
        projectId,
        generationId,
        suggestedName,
        quality,
      });
      triggerServerDownload(download.downloadId, download.filename);
      return download.filename;
    },
    copyImage: async (projectId, generationId) => {
      if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
        throw new Error('현재 브라우저 환경(HTTPS 필요)에서는 이미지 복사를 지원하지 않습니다.');
      }
      const response = await fetch(
        `/api/png/${encodeURIComponent(projectId)}/${encodeURIComponent(generationId)}`,
        { credentials: 'same-origin' },
      );
      if (response.status === 401) {
        closeEvents();
        options.onUnauthorized?.();
        throw new Error('세션이 만료되었습니다. 다시 로그인하십시오.');
      }
      if (!response.ok) throw new Error('이미지를 불러오지 못했습니다.');
      const blob = await response.blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    },
    exportImages: async (request): Promise<ExportResult> => {
      const download = await rpc<DownloadResponse>('file:export-images', {
        request: { ...request, mode: 'zip' },
      });
      triggerServerDownload(download.downloadId, download.filename);
      return { path: download.filename, count: download.count ?? request.items.length };
    },
    exportSheet: async (request) => {
      const download = await rpc<DownloadResponse>('file:export-sheet', {
        name: request.name,
        format: request.format,
        quality: request.quality,
        pngBase64: uint8ToBase64(request.png),
      });
      triggerServerDownload(download.downloadId, download.filename);
      return download.filename;
    },
    exportProjectPackage: async (request) => {
      const download = await rpc<DownloadResponse>('file:export-project-package', { request });
      triggerServerDownload(download.downloadId, download.filename);
      return download.filename;
    },
    exportSDStudioPackage: async (request) => {
      const download = await rpc<DownloadResponse>('file:export-sdstudio-package', { request });
      triggerServerDownload(download.downloadId, download.filename);
      return download.filename;
    },
    pickImportFile: async (): Promise<ImportFilePick | null> => {
      const file = await pickLocalFile('.json,.tar,application/json,application/x-tar');
      if (!file) return null;
      if (/\.tar$/i.test(file.name)) {
        const response = await fetch('/api/upload/package', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-NAI-RICE-Client': '1',
            'X-Upload-Filename': encodeURIComponent(file.name),
          },
          body: file,
        });
        if (response.status === 401) {
          closeEvents();
          options.onUnauthorized?.();
          throw new Error('세션이 만료되었습니다. 다시 로그인하십시오.');
        }
        const uploaded = (await response.json().catch(() => ({}))) as {
          uploadToken?: string;
          name?: string;
        } & ApiErrorPayload;
        if (!response.ok || !uploaded.uploadToken) {
          throw new Error(uploaded.error ?? '묶음 파일 업로드에 실패했습니다.');
        }
        return { path: uploaded.uploadToken, name: uploaded.name ?? file.name };
      }
      return { path: file.name, name: file.name, text: await file.text() };
    },
    pathForFile: () => '',
    readPackage: (filePath) => rpc<string>('file:read-package', { path: filePath }),
    importPackageResults: (request) =>
      rpc<PackageResultsImport>('file:import-package-results', { request }),
    importSDStudioResults: (request) =>
      rpc<SDStudioResultsImport>('file:import-sdstudio-results', { request }),
    exportReference: async (reference) => {
      const download = await rpc<DownloadResponse>('file:export-reference', { reference });
      triggerServerDownload(download.downloadId, download.filename);
      return download.filename;
    },
    exportLibrary: async (library) => {
      const download = await rpc<DownloadResponse>('file:export-library', { library });
      triggerServerDownload(download.downloadId, download.filename);
      return download.filename;
    },
    exportProject: async (library, projectId) => {
      const download = await rpc<DownloadResponse>('file:export-project', { library, projectId });
      triggerServerDownload(download.downloadId, download.filename);
      return download.filename;
    },
    openVibeFile: async (): Promise<OpenTextFileResult | null> => {
      const file = await pickLocalFile('.naiv4vibe,.naiv4vibeBundle,.naiv4vibebundle');
      if (!file) return null;
      return { path: file.name, name: file.name, text: await file.text() };
    },
    exportVibes: async (vibes) => {
      const download = await rpc<DownloadResponse | null>('file:export-vibes', { vibes });
      if (!download) return null;
      triggerServerDownload(download.downloadId, download.filename);
      return download.filename;
    },

    tokenStatus: () => rpc<TokenStatus>('token:status'),
    addAccount: (name, token) => rpc<TokenStatus>('token:add', { name, token }),
    validateStoredToken: () => rpc<TokenStatus>('token:validate'),
    renameAccount: (id, name) => rpc<TokenStatus>('token:rename', { id, name }),
    setActiveAccount: (id) => rpc<TokenStatus>('token:set-active', { id }),
    removeAccount: (id) => rpc<TokenStatus>('token:remove', { id }),
    onTokenStatus: (listener) => subscribeSet(tokenListeners, listener),

    queueSnapshot: () => rpc<QueueView>('generation:snapshot'),
    enqueueGeneration: (request) => rpc<GenerationEnqueueResult>('generation:enqueue', { request }),
    estimateGeneration: (request) => rpc<number>('generation:estimate', { request }),
    pauseQueue: () => rpc<QueueView>('generation:pause'),
    resumeQueue: () => rpc<QueueView>('generation:resume'),
    cancelQueue: (jobId) => rpc<QueueView>('generation:cancel', { jobId }),
    cancelJobs: (jobIds) => rpc<QueueView>('generation:cancel-many', { jobIds }),
    reorderQueue: (jobIds, beforeJobId) =>
      rpc<QueueView>('generation:reorder', { request: { jobIds, beforeJobId } }),
    prioritizeQueue: (jobIds) => rpc<QueueView>('generation:prioritize', { jobIds }),
    retryFailed: () => rpc<QueueView>('generation:retry-failed'),
    retryJobs: (jobIds) => rpc<QueueView>('generation:retry-jobs', { jobIds }),
    clearFinished: () => rpc<QueueView>('generation:clear-finished'),
    onQueueUpdate: (listener) => subscribeSet(queueListeners, listener),
    onGenerationAdded: (listener) => subscribeSet(addedListeners, listener),
    onGenerationPreview: (listener) => subscribeSet(previewListeners, listener),

    storageUsage: () => rpc<StorageUsage>('storage:usage'),
    measureGenerations: (id, generationIds) =>
      rpc<GenerationMeasure>('storage:measure', { id, generationIds }),
    inspectProject: (id) => rpc<ProjectInspection>('storage:inspect', { id }),
    repairProject: (id) => rpc<ProjectInspection>('storage:repair', { id }),
    clearAppCache: async () => 0,
    emptyTrash: () => rpc<number>('storage:empty-trash'),
    workspaceLocation: () => rpc<WorkspaceLocationInfo>('storage:location'),
    pickWorkspaceFolder: async () => null,
    planWorkspaceMove: () => unsupported('작업 폴더 옮기기'),
    moveWorkspace: () => unsupported('작업 폴더 옮기기'),
    onWorkspaceMoveProgress: noopUnsub,
    movedWorkspace: async () => null,
    finishWorkspaceMove: async () => undefined,

    capabilities: () => capabilities,
    appVersion: () => rpc<string>('app:version'),
    checkForUpdate: () => rpc<UpdateCheckResult>('app:check-update'),
    loadTokenizer: async (name) => {
      const response = await fetch(`/api/tokenizer/${encodeURIComponent(name)}`, {
        credentials: 'same-origin',
      });
      if (response.status === 401) {
        closeEvents();
        options.onUnauthorized?.();
        throw new Error('세션이 만료되었습니다. 다시 로그인하십시오.');
      }
      if (!response.ok) throw new Error(`토크나이저를 불러오지 못했습니다 (${response.status})`);
      return new Uint8Array(await response.arrayBuffer());
    },
    openReleasePage: async (url) => {
      if (url.startsWith('https://github.com/')) window.open(url, '_blank', 'noopener,noreferrer');
    },
    setTitleBarColors: () => undefined,
    zoomWindow: () => undefined,
    setZoomLevel: () => undefined,
    windowState: async () => ({ fullScreen: false, zoomLevel: 0, zoomPercent: 100 }),
    onWindowState: noopUnsub,
    authSessionInfo: async () => {
      const response = await fetch('/api/auth/sessions', { credentials: 'same-origin' });
      if (!response.ok) throw new Error('접속 정보를 불러오지 못했습니다.');
      return (await response.json()) as {
        mode?: 'tailscale' | 'password' | 'proxy';
        sessions: number;
        tailscaleUser?: string;
        proxyUser?: string;
      };
    },
    changePassword: (currentPassword, newPassword) =>
      authPost('/api/auth/password', { currentPassword, newPassword }),
    logout: async (all = false) => {
      closeEvents();
      await authPost('/api/auth/logout', { all });
      options.onUnauthorized?.();
    },

    mcpStatus: async () => DISABLED_MCP,
    mcpStart: () => unsupported('MCP 서버'),
    mcpStop: async () => DISABLED_MCP,
    mcpRegenerateToken: () => unsupported('MCP 서버'),
    mcpConfigPreview: () => unsupported('MCP 서버'),
    mcpCopyConfig: () => unsupported('MCP 서버'),
    mcpClientStatuses: async () => [],
    mcpConnectClient: () => unsupported('MCP 서버'),
    mcpDisconnectClient: () => unsupported('MCP 서버'),
    mcpActivities: async () => [],
    mcpTools: async () => [],
    mcpTestTool: () => unsupported('MCP 서버'),
    mcpUndoActivity: () => unsupported('MCP 서버'),
    mcpClearActivities: async () => undefined,
    mcpOpenExportFolder: () => unsupported('폴더 열기'),
    onMcpStatus: noopUnsub,
    onMcpActivity: noopUnsub,
    onMcpLibraryChanged: noopUnsub,

    agentKeyStatus: async () => ({
      stored: { 'openai-compat': false, gemini: false, vertex: false, anthropic: false },
      previews: { 'openai-compat': '', gemini: '', vertex: '', anthropic: '' },
      secureStorageAvailable: false,
    }),
    agentSaveKey: () => unsupported('AI 에이전트'),
    agentImportVertexJson: () => unsupported('AI 에이전트'),
    agentClearKey: () => unsupported('AI 에이전트'),
    agentListModels: () => unsupported('AI 에이전트'),
    agentTestConnection: () => unsupported('AI 에이전트'),
    agentState: async () => ({
      messages: [],
      running: false,
      stepCount: 0,
      maxSteps: 10,
      totalUsage: { inputTokens: 0, outputTokens: 0 },
    }),
    agentSend: () => unsupported('AI 에이전트'),
    agentEditUser: () => unsupported('AI 에이전트'),
    agentEditAssistant: () => unsupported('AI 에이전트'),
    agentRegenerate: () => unsupported('AI 에이전트'),
    agentRewind: () => unsupported('AI 에이전트'),
    agentFork: () => unsupported('AI 에이전트'),
    agentListSessions: async () => [],
    agentCreateSession: () => unsupported('AI 에이전트'),
    agentLinkSessionProject: () => unsupported('AI 에이전트'),
    agentSwitchSession: () => unsupported('AI 에이전트'),
    agentRenameSession: () => unsupported('AI 에이전트'),
    agentDeleteSession: () => unsupported('AI 에이전트'),
    agentExportMarkdown: () => unsupported('AI 에이전트'),
    agentCompact: () => unsupported('AI 에이전트'),
    agentApprove: () => unsupported('AI 에이전트'),
    agentResolvePlan: () => unsupported('AI 에이전트'),
    agentStop: async () => undefined,
    agentReset: () => unsupported('AI 에이전트'),
    onAgentState: noopUnsub,

    risuGetSummary: async () => null,
    risuListCards: async () => [],
    risuSelectCard: () => unsupported('Risu 카드 편집기'),
    risuDeleteCard: () => unsupported('Risu 카드 편집기'),
    risuRenameCard: () => unsupported('Risu 카드 편집기'),
    risuDuplicateCard: () => unsupported('Risu 카드 편집기'),
    risuReorderCards: () => unsupported('Risu 카드 편집기'),
    risuSetCardsFolder: () => unsupported('Risu 카드 편집기'),
    risuGroupCardsIntoFolder: () => unsupported('Risu 카드 편집기'),
    risuMoveCardsIntoFolder: () => unsupported('Risu 카드 편집기'),
    risuRenameCardFolder: () => unsupported('Risu 카드 편집기'),
    risuUngroupCardFolder: () => unsupported('Risu 카드 편집기'),
    risuRestoreCardLayout: () => unsupported('Risu 카드 편집기'),
    risuOpenDialog: () => unsupported('Risu 카드 편집기'),
    risuOpenPath: () => unsupported('Risu 카드 편집기'),
    risuOpenBytes: () => unsupported('Risu 카드 편집기'),
    risuCreateNew: () => unsupported('Risu 카드 편집기'),
    risuCreateFromDraft: () => unsupported('Risu 카드 편집기'),
    risuClose: async () => undefined,
    risuUpdateFields: () => unsupported('Risu 카드 편집기'),
    risuUpdateLorebook: () => unsupported('Risu 카드 편집기'),
    risuAssetThumb: async () => null,
    risuAssetFull: async () => null,
    risuAddAssetsDialog: () => unsupported('Risu 카드 편집기'),
    risuReplacePortraitDialog: () => unsupported('Risu 카드 편집기'),
    risuSetAssetPortrait: () => unsupported('Risu 카드 편집기'),
    risuRenameAsset: () => unsupported('Risu 카드 편집기'),
    risuDeleteAssets: () => unsupported('Risu 카드 편집기'),
    risuPackScenes: () => unsupported('Risu 카드 편집기'),
    risuExport: () => unsupported('Risu 카드 편집기'),
    onRisuChanged: noopUnsub,
    onRisuListChanged: noopUnsub,

    dockerStatus: () => unsupported('Docker 관리'),
    dockerSaveConfig: () => unsupported('Docker 관리'),
    dockerPickWorkspaceDir: async () => null,
    dockerSyncBundle: () => unsupported('Docker 관리'),
    dockerStart: () => unsupported('Docker 관리'),
    dockerStop: () => unsupported('Docker 관리'),
    dockerRebuild: () => unsupported('Docker 관리'),
    dockerResetWebPassword: () => unsupported('Docker 관리'),
    dockerOpenFolder: () => unsupported('Docker 관리'),
    dockerOpenUrl: () => unsupported('Docker 관리'),
    dockerExportShortcuts: () => unsupported('Docker 관리'),
    onDockerStatus: noopUnsub,
  };
}
