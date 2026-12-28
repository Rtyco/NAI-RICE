import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../core/model/defaults';
import { toGenerationSummary } from '../core/model/generationSummary';
import { buildFollowUpJobs } from '../core/model/lineFix';
import { estimateJobAnlas } from '../core/providers/NaiCost';
import { NovelAIProvider } from '../core/providers/NovelAIProvider';
import { WebAgent } from './WebAgent';
import { WebRisu } from './WebRisu';
import { RisuWorkspace } from '../../electron/services/RisuWorkspace';
import { AccountService } from '../../electron/services/AccountService';
import { Exporter } from '../../electron/services/Exporter';
import { removeStaleTemporaryFiles } from '../../electron/services/fsUtils';
import { GenerationQueue } from '../../electron/services/GenerationQueue';
import { GenerationRequests } from '../../electron/services/GenerationRequests';
import { Library } from '../../electron/services/Library';
import type { FileDialogs } from '../../electron/services/ports';
import { TagDictionaryService } from '../../electron/services/TagDictionary';
import { TokenizerFiles } from '../../electron/services/TokenizerFiles';
import { TokenVault } from '../../electron/services/TokenVault';
import { UpdateChecker } from '../../electron/services/UpdateChecker';
import { VibeFiles } from '../../electron/services/VibeFiles';
import { WorkspaceShell } from '../../electron/services/WorkspaceShell';
import { AuthManager, type WebAuthMode } from './AuthManager';
import { WebHttpServer } from './HttpServer';
import { LibrarySync } from './LibrarySync';
import { NodeAesCipher } from './NodeAesCipher';
import { ServerShell } from './ServerShell';
import { TransferStore } from './TransferStore';
import { WorkspaceLock } from './WorkspaceLock';

const UNSUPPORTED_DIALOGS: FileDialogs = {
  showSaveDialog: () => Promise.resolve({ canceled: true, filePath: '' }),
  showOpenDialog: () => Promise.resolve({ canceled: true, filePaths: [] }),
};

function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version ?? '0.0.0';
  } catch {
    return process.env.npm_package_version ?? '0.0.0';
  }
}

export type ServerBootOptions = {
  host?: string;
  port?: number;
  workspaceDir: string;
  stateDir: string;
  rendererDir: string;
  passwordFile?: string;
  vaultKeyFile?: string;
  secureCookie?: boolean;
  trustProxy?: boolean;
  authMode?: WebAuthMode;
  allowedTailscaleUser?: string;
  proxyUserHeader?: string;
  allowedUser?: string;
  version?: string;
  webAgent?: boolean;
  githubClientId?: string;
  agentFetch?: typeof fetch;
};

export async function createWebServer(options: ServerBootOptions) {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 38471;
  const version = options.version ?? readPackageVersion();
  const provider = new NovelAIProvider();
  const library = new Library(options.workspaceDir, version);
  const workspaceLock = new WorkspaceLock(options.workspaceDir, 'web');
  const lockNotice = await workspaceLock.acquire();
  if (lockNotice) console.warn(`[workspace] ${lockNotice}`);

  const cipher = new NodeAesCipher({
    keyFile: options.vaultKeyFile ?? path.join(options.stateDir, '.vault-key'),
  });
  const vault = new TokenVault(options.stateDir, cipher);
  const settings = () => library.settings ?? DEFAULT_SETTINGS;

  const serverRef: { current?: WebHttpServer } = {};
  const broadcast = (event: string, payload: unknown) =>
    serverRef.current?.broadcast(event, payload);

  const account = new AccountService(
    vault,
    provider,
    (status) => broadcast('token:status', status),
    () => settings().accountRotation,
  );
  const queueFile = path.join(options.stateDir, 'generation-queue-v2.json');
  const queue = new GenerationQueue({
    persistencePath: queueFile,
    library,
    provider,
    token: (job) => account.tokenFor(job),
    emit: (snapshot) => broadcast('queue:update', snapshot),
    onRecord: (record) => broadcast('generation:added', toGenerationSummary(record)),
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
  const serverShell = new ServerShell(options.workspaceDir);
  const workspace = new WorkspaceShell(library, serverShell);
  const exporter = new Exporter(library, UNSUPPORTED_DIALOGS);
  const vibes = new VibeFiles(library, UNSUPPORTED_DIALOGS);
  const tokenizers = new TokenizerFiles(path.join(options.stateDir, 'Tokenizers'), (url, init) =>
    fetch(url, init),
  );
  const updates = new UpdateChecker(version, (url, init) => fetch(url, init), false);
  const auth = new AuthManager({
    stateDir: options.stateDir,
    passwordFile: options.passwordFile,
    secureCookie: options.secureCookie ?? true,
    authMode: options.authMode ?? 'password',
    allowedTailscaleUser: options.allowedTailscaleUser,
    proxyUserHeader: options.proxyUserHeader,
    allowedUser: options.allowedUser,
  });
  const transfers = new TransferStore();
  const cards = new RisuWorkspace(library, UNSUPPORTED_DIALOGS, undefined, {
    cardsDir: path.join(options.stateDir, 'risu-cards'),
  });
  await cards.initialize();
  const risu = new WebRisu(cards, transfers, (event) => broadcast('risu:changed', event));
  const librarySync = new LibrarySync(
    library,
    (event) => broadcast('library:changed', event),
    () => workspaceLock.notice,
  );

  const tagDictionary = new TagDictionaryService({
    searchDirs: [options.rendererDir, process.cwd()],
  });
  const agent = options.webAgent
    ? new WebAgent({
        stateDir: options.stateDir,
        cipher,
        settings,
        librarySync,
        tools: {
          library,
          queue,
          requests,
          account,
          risu: cards,
          tagDictionary,
          cards: risu,
          transfers,
          onGenerationAdded: (record) => broadcast('generation:added', toGenerationSummary(record)),
        },
        fetchImpl: options.agentFetch,
        githubClientId: options.githubClientId,
        notifyDraft: (sid) => serverRef.current?.broadcast('agent:draft', {}, sid),
        notify: (sid) => serverRef.current?.broadcast('agent:changed', {}, sid),
      })
    : undefined;
  await agent?.initialize();
  const httpServer = new WebHttpServer({
    host,
    port,
    rendererDir: options.rendererDir,
    trustProxy: options.trustProxy ?? true,
    services: {
      version,
      library,
      librarySync,
      agent,
      workspace,
      serverShell,
      exporter,
      account,
      queue,
      requests,
      vibes,
      tokenizers,
      updates,
      auth,
      transfers,
      risu,
      queueFile,
    },
  });
  serverRef.current = httpServer;

  await httpServer.start();
  account.startAutoRefresh(() => true);

  void removeStaleTemporaryFiles([
    options.stateDir,
    ...(await library.temporaryFileFolders().catch(() => [])),
  ]).catch(() => undefined);

  return {
    httpServer,
    auth,
    library,
    queue,
    transfers,
    stop: async () => {
      agent?.stop();
      tagDictionary.dispose();
      account.stopAutoRefresh();
      await httpServer.stop();
      await cards.flush();
      await transfers.dispose();
      await workspaceLock.release();
    },
  };
}

async function main(): Promise<void> {
  const workspaceDir = path.resolve(process.env.NAI_RICE_WORKSPACE_DIR ?? '/data/workspace');
  const stateDir = path.resolve(process.env.NAI_RICE_STATE_DIR ?? '/data/state');
  const rendererDir = path.resolve(process.env.NAI_RICE_RENDERER_DIR ?? 'dist-renderer');
  const host = process.env.NAI_RICE_HOST ?? '127.0.0.1';
  const port = Number(process.env.NAI_RICE_PORT ?? 38471);
  const insecureLoopback = process.env.NAI_RICE_INSECURE_LOOPBACK === '1';
  const rawAuthMode = process.env.NAI_RICE_AUTH_MODE?.trim().toLowerCase();
  const authMode: WebAuthMode =
    rawAuthMode === 'tailscale' ? 'tailscale' : rawAuthMode === 'proxy' ? 'proxy' : 'password';

  if (insecureLoopback && host !== '127.0.0.1' && host !== '::1') {
    throw new Error('NAI_RICE_INSECURE_LOOPBACK=1은 127.0.0.1 바인딩에서만 허용됩니다.');
  }

  const running = await createWebServer({
    host,
    port,
    workspaceDir,
    stateDir,
    rendererDir,
    passwordFile: process.env.NAI_RICE_PASSWORD_FILE || undefined,
    vaultKeyFile: process.env.NAI_RICE_VAULT_KEY_FILE || undefined,
    secureCookie: !insecureLoopback,
    trustProxy: process.env.NAI_RICE_TRUST_PROXY !== '0',
    authMode,
    webAgent: process.env.NAI_RICE_WEB_AGENT === '1',
    githubClientId: process.env.NAI_RICE_GITHUB_CLIENT_ID?.trim(),
    allowedTailscaleUser: process.env.NAI_RICE_TAILSCALE_USER || undefined,
    proxyUserHeader: process.env.NAI_RICE_PROXY_USER_HEADER || undefined,
    allowedUser:
      process.env.NAI_RICE_ALLOWED_USER || process.env.NAI_RICE_TAILSCALE_USER || undefined,
  });

  process.stdout.write(
    `NAI RICE web server listening on http://${host}:${running.httpServer.port} (workspace: ${workspaceDir})\n`,
  );

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`NAI RICE web server stopping (${signal})...\n`);
    void running.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

// Run only when executed directly (not when imported by tests).
if (typeof require !== 'undefined' && require.main === module) {
  void main().catch((error: unknown) => {
    console.error('NAI RICE web server failed to start:', error);
    process.exit(1);
  });
}
