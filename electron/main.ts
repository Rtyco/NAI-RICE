import { app, BrowserWindow, dialog, Menu, net, safeStorage, session, shell } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { toGenerationSummary } from '../src/core/model/generationSummary';
import { DEFAULT_SETTINGS } from '../src/core/model/defaults';
import { buildFollowUpJobs } from '../src/core/model/lineFix';
import { estimateJobAnlas } from '../src/core/providers/NaiCost';
import { NovelAIProvider } from '../src/core/providers/NovelAIProvider';
import { registerIpc, type AppServices } from './ipc';
import { AccountService } from './services/AccountService';
import { AiAgentService } from './services/AiAgent';
import { AiKeyVault } from './services/AiKeyVault';
import { AiTools } from './services/AiTools';
import { AppCache } from './services/AppCache';
import { DockerService } from './services/DockerService';
import { McpClientInstaller } from './services/McpClientInstaller';
import { McpServer } from './services/McpServer';
import { RisuWorkspace } from './services/RisuWorkspace';
import { TagDictionaryService } from './services/TagDictionary';
import { TokenizerFiles } from './services/TokenizerFiles';
import { Exporter } from './services/Exporter';
import { createFreshRoot, removeFreshRoot } from './services/freshData';
import { FilePicker } from './services/FilePicker';
import { removeStaleTemporaryFiles, renamedFolder } from './services/fsUtils';
import { GenerationQueue } from './services/GenerationQueue';
import { GenerationRequests } from './services/GenerationRequests';
import { Library } from './services/Library';
import { QueueNotifier } from './services/QueueNotifier';
import { TokenVault } from './services/TokenVault';
import { UpdateChecker } from './services/UpdateChecker';
import { VibeFiles } from './services/VibeFiles';
import { WorkspaceLock } from '../src/server/WorkspaceLock';
import { readLocation, writeLocation } from './services/WorkspaceLocation';
import { WorkspaceMover } from './services/WorkspaceMover';
import { WorkspaceShell } from './services/WorkspaceShell';
import {
  anyWindowVisible,
  broadcast,
  createWindow,
  handleMediaProtocol,
  notifyQueueDone,
  registerMediaScheme,
  rememberZoom,
  showQueueProgress,
} from './window';

const APP_NAME = 'NAI RICE';
const APP_VERSION = app.isPackaged ? app.getVersion() : `${app.getVersion()}-dev`;
// electron-builder.yml의 appId. 없으면 Windows 알림이 뜨지 않는다.
// dev가 같은 ID를 쓰면 작업 표시줄·알림이 electron.exe 아이콘을 기억해 패키징본에도 보인다.
const APP_ID = app.isPackaged ? 'io.nairice.app' : 'io.nairice.app.dev';
const freshRoot = !app.isPackaged && process.env.NAI_RICE_FRESH ? createFreshRoot() : undefined;

// 토큰·큐·화면 설정이 든 폴더. Chromium이 쓰기 시작하기 전에 옮겨야 한다.
app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
app.setPath(
  'userData',
  freshRoot
    ? path.join(freshRoot, 'userData')
    : renamedFolder(app.getPath('appData'), APP_NAME, 'reference-inpaint-desk'),
);
const moduleDirectory = __dirname;
registerMediaScheme();

const defaultRoot = (): string => path.join(app.getPath('documents'), APP_NAME);

/** 고른 위치를 찾을 수 없으면(빼 둔 외장 드라이브 등) 다시 찾거나 기본 위치로 연다. */
async function workspaceRoot(userData: string): Promise<string> {
  if (freshRoot) return path.join(freshRoot, 'library');
  const saved = readLocation(userData);
  while (saved.root && !existsSync(saved.root)) {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: APP_NAME,
      message: '작업 폴더를 찾을 수 없습니다.',
      detail: saved.root,
      buttons: ['다시 찾기', '기본 위치로 열기', '끝내기'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (response === 2) {
      app.exit(0);
      throw new Error('작업 폴더 없이 끝냈습니다.');
    }
    if (response === 1) {
      await writeLocation(userData, {});
      saved.root = undefined;
    }
  }
  return saved.root ?? renamedFolder(app.getPath('documents'), APP_NAME, 'Reference Inpaint Desk');
}

async function createServices(): Promise<AppServices> {
  const userData = app.getPath('userData');
  const provider = new NovelAIProvider();
  const library = new Library(await workspaceRoot(userData), app.getVersion());
  const workspaceLock = new WorkspaceLock(library.root, 'electron');
  await workspaceLock.acquire();
  const settings = () => library.settings ?? DEFAULT_SETTINGS;
  const account = new AccountService(
    new TokenVault(userData, safeStorage),
    provider,
    (status) => broadcast('token:status', status),
    () => settings().accountRotation,
  );
  const queueFile = path.join(userData, 'generation-queue-v2.json');
  const notifier = new QueueNotifier({
    progress: (value, paused) =>
      showQueueProgress(settings().taskbarProgress ? value : null, paused),
    finished: (done) =>
      notifyQueueDone(APP_NAME, done, {
        notice: settings().notifyWhenDone,
        flash: settings().flashWhenDone,
      }),
  });
  const queue = new GenerationQueue({
    persistencePath: queueFile,
    library,
    provider,
    token: (job) => account.tokenFor(job),
    emit: (snapshot) => {
      broadcast('generation:queue-update', snapshot);
      notifier.update(snapshot);
    },
    onRecord: (record) => broadcast('generation:record-added', toGenerationSummary(record)),
    anlas: async (token) => (await account.refresh(token))?.anlas,
    requestDelayMs: () => {
      const current = settings();
      return {
        baseMs: current.requestDelayMs,
        random: current.requestDelayRandom,
        jitterMs: current.requestDelayJitterMs,
      };
    },
    streaming: () => library.settings?.streaming ?? false,
    finishedKept: () => settings().keepFinishedJobs,
    maxAttempts: () => settings().requestRetries + 1,
    requestTimeoutMs: () => settings().requestTimeoutSec * 1000,
    onPreview: (preview) => broadcast('generation:preview', preview),
    followUps: async (job, records) => {
      const jobs = await buildFollowUpJobs(job, records, {
        prepareImageInput: (request) => library.prepareImageInput(request),
        prepareBorderLineInput: (request) => library.prepareBorderLineInput(request),
      });
      return { jobs, estimates: jobs.map((item) => estimateJobAnlas(item, account.latest)) };
    },
  });
  await queue.initialize();
  const requests = new GenerationRequests(queue, account, library);
  const aiVault = new AiKeyVault(userData, safeStorage, () => settings().agent);
  const risu = new RisuWorkspace(library, dialog, (summary) => broadcast('risu:changed', summary), {
    cardsDir: path.join(userData, 'risu-cards'),
    onListChanged: (cards) => broadcast('risu:list-changed', cards),
  });
  await risu.initialize();
  const tagDictionary = new TagDictionaryService({
    searchDirs: [app.getAppPath(), path.join(app.getAppPath(), 'dist-renderer')],
  });
  const agentRef: { current?: AiAgentService } = {};
  const aiTools = new AiTools({
    library,
    queue,
    requests,
    account,
    risu,
    getAgentState: () => agentRef.current?.getState() ?? null,
    tagDictionary,
    onLibraryChanged: (change) => broadcast('mcp:library-changed', change),
    onGenerationAdded: (record) =>
      broadcast('generation:record-added', toGenerationSummary(record)),
    onActivity: (entry) => broadcast('mcp:activity', entry),
  });
  const mcp = new McpServer({
    tools: aiTools,
    vault: aiVault,
    getSettings: () => settings().mcp,
    version: APP_VERSION,
    onStatusChanged: (status) => broadcast('mcp:status', status),
  });
  const aiAgent = new AiAgentService({
    tools: aiTools,
    vault: aiVault,
    sessionsDir: path.join(userData, 'agent-sessions'),
    getSettings: () => {
      const current = settings();
      return { agent: current.agent, mcp: current.mcp };
    },
    onDraft: (draft) => broadcast('agent:draft', draft),
    onStateChanged: (state) => broadcast('agent:state', state),
  });
  agentRef.current = aiAgent;
  await aiAgent.initialize();
  const docker = new DockerService({
    appDir: app.getAppPath(),
    userData,
    appVersion: APP_VERSION,
    libraryRoot: library.root,
    desktopDir: app.getPath('desktop'),
    dialog,
    shell,
    onStatusChanged: (status) => broadcast('docker:status', status),
    releaseWorkspaceLock: () => workspaceLock.release(),
    acquireWorkspaceLock: () => workspaceLock.acquire(),
    quitApp: () => app.quit(),
  });
  void docker.syncBundleIfConfigured();
  return {
    version: APP_VERSION,
    library,
    workspaceLock,
    workspace: new WorkspaceShell(library, shell),
    exporter: new Exporter(library, dialog),
    files: new FilePicker(dialog),
    account,
    queue,
    requests,
    aiVault,
    aiTools,
    aiAgent,
    risu,
    mcp,
    mcpClients: new McpClientInstaller(),
    docker,
    appCache: new AppCache(userData, queueFile, () => session.defaultSession),
    vibes: new VibeFiles(library, dialog),
    mover: new WorkspaceMover({
      userData,
      root: library.root,
      defaultRoot: defaultRoot(),
      movable: !freshRoot,
      queue,
      dialog,
      shell,
      progress: (progress) => broadcast('storage:move-progress', progress),
      restart: () => {
        app.relaunch();
        app.exit(0);
      },
    }),
    tokenizers: new TokenizerFiles(path.join(userData, 'Tokenizers'), (url, init) =>
      net.fetch(url, init),
    ),
    // electron-builder가 포터블 실행 파일에 넣어 준다.
    updates: new UpdateChecker(
      app.getVersion(),
      (url, init) => net.fetch(url, init),
      Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
    ),
  };
}

/** 실패해도 시작을 막지 않는다. */
async function cleanUpLeftovers(services: AppServices): Promise<void> {
  try {
    await removeStaleTemporaryFiles([
      app.getPath('userData'),
      ...(await services.library.temporaryFileFolders()),
    ]);
    await services.workspace.retryLeftoverTrash();
    await services.appCache.removeDictionaries();
  } catch (error) {
    console.warn('남은 임시 파일을 정리하지 못했습니다.', error);
  }
}

/** 켜 두면 시스템 언어 사전(한국어 약 11MB)을 받아 계속 열어 둔다. 화면의 spellcheck만으로는 막지 못해 언어 목록도 비운다. */
function disableSpellChecker(): void {
  session.defaultSession.setSpellCheckerEnabled(false);
  try {
    session.defaultSession.setSpellCheckerLanguages([]);
  } catch {
    // macOS는 언어 목록을 바꿀 수 없지만 끄기만 해도 받지 않는다.
  }
}

/** 처리기가 없으면 Electron은 모든 권한 요청을 허락한다. 화면은 프롬프트 복사의 클립보드 쓰기만 쓴다. */
function allowOnlyClipboardWrite(): void {
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permission === 'clipboard-sanitized-write'),
  );
}

app
  .whenReady()
  .then(async () => {
    disableSpellChecker();
    allowOnlyClipboardWrite();
    const services = await createServices();
    handleMediaProtocol(services.library);
    registerIpc(services);
    // 입력란의 복사·붙여넣기 단축키는 메뉴 없이도 동작한다.
    Menu.setApplicationMenu(null);
    rememberZoom(app.getPath('userData'));
    createWindow(APP_NAME, moduleDirectory);
    services.account.startAutoRefresh(anyWindowVisible);
    let flushingQuit = false;
    app.on('before-quit', (event) => {
      services.account.stopAutoRefresh();
      services.aiAgent.stop();
      services.aiTools.dispose();
      services.docker.dispose();
      void services.mcp.stop();
      void services.workspaceLock.release();
      if (!flushingQuit && services.risu.hasPendingWrite()) {
        event.preventDefault();
        flushingQuit = true;
        void services.risu.flush().finally(() => app.quit());
      } else {
        void services.risu.flush();
      }
    });
    void cleanUpLeftovers(services);
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(APP_NAME, moduleDirectory);
    });
  })
  // 창을 열기 전에 실패하면 보이지 않는 프로세스만 남는다.
  .catch((error: unknown) => {
    dialog.showErrorBox(
      `${APP_NAME}를 시작할 수 없습니다`,
      error instanceof Error ? error.message : String(error),
    );
    app.quit();
  });

if (freshRoot) app.on('will-quit', () => removeFreshRoot(freshRoot));

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
