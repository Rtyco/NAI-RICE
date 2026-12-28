import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  DockerActionResult,
  DockerAuthMode,
  DockerConfig,
  DockerConfigSaveInput,
  DockerExportShortcutsResult,
  DockerNetworkMode,
  DockerOperationKind,
  DockerStatus,
  DockerTailscaleState,
  DockerWorkspaceMode,
} from '../../src/shared/docker';
import {
  buildRuntimeDepsLockfile,
  checkBundleSources,
  clearEnvAuthKey,
  computeSourceFingerprint,
  copyDirNoMaps,
  DEFAULT_DOCKER_PROXY_PORT,
  DOCKER_REBUILD_BAT_NAME,
  DOCKER_TOGGLE_BAT_NAME,
  formatEnvFile,
  isValidTailscaleUrl,
  maskAuthKey,
  normalizeDockerPath,
  parseEnvFile,
  parseTailscaleStatusJson,
  readRuntimeDependencies,
  renderBundleComposeYml,
  renderDepsPackageJson,
  renderManagedRebuildBat,
  renderManagedToggleBat,
  renderRuntimeDockerfile,
  renderRuntimePackageJson,
  renderTailscaleServeJson,
  sameDirectory,
  validateCustomWorkspaceDir,
  validateHostname,
  validateProxyPort,
  validateProxyUserHeader,
  validateSingleLine,
  validateTailscaleExtraArgs,
  type BundleMeta,
} from './docker/DockerBundle';

const execFileAsync = promisify(execFile);
const MAX_LOG_LINES = 180;
const CHECK_TIMEOUT_MS = 6_000;

type DialogPort = {
  showOpenDialog: (options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>;
};

type ShellPort = {
  openPath: (target: string) => Promise<string>;
  openExternal: (url: string) => Promise<void>;
};

export type DockerServiceOptions = {
  appDir: string;
  userData: string;
  appVersion: string;
  libraryRoot: string;
  desktopDir: string;
  dialog: DialogPort;
  shell: ShellPort;
  onStatusChanged?: (status: DockerStatus) => void;
  releaseWorkspaceLock?: () => Promise<void>;
  acquireWorkspaceLock?: () => Promise<string | undefined>;
  quitApp?: () => void;
};

export class DockerService {
  readonly dockerDir: string;
  private readonly envPath: string;
  private readonly metaPath: string;
  private readonly bundleDir: string;
  private readonly isolatedWorkspaceDir: string;
  private readonly stateDir: string;
  private readonly approvedWorkspaceDirs = new Set<string>();
  private readonly logs: string[] = [];
  private lastStatus?: DockerStatus;
  private logEmitTimer?: ReturnType<typeof setTimeout>;
  private busyOperation?: DockerOperationKind;
  private activeChild?: ChildProcess;

  constructor(private readonly options: DockerServiceOptions) {
    this.dockerDir = path.join(options.userData, 'docker');
    this.envPath = path.join(this.dockerDir, '.env');
    this.metaPath = path.join(this.dockerDir, 'bundle-state.json');
    this.bundleDir = path.join(this.dockerDir, 'bundle');
    this.isolatedWorkspaceDir = path.join(this.dockerDir, 'workspace');
    this.stateDir = path.join(this.dockerDir, 'state');
  }

  /** 이미 Docker가 설정된 PC에서 앱이 업그레이드되면 새 번들 파일을 백그라운드 동기화한다. */
  async syncBundleIfConfigured(): Promise<void> {
    if (!existsSync(this.envPath)) return;
    if (!checkBundleSources(this.options.appDir).available) return;
    try {
      const fingerprint = await computeSourceFingerprint(
        this.options.appDir,
        this.options.appVersion,
      );
      const meta = await this.readMeta();
      if (
        meta.syncedFingerprint === fingerprint &&
        existsSync(path.join(this.bundleDir, 'Dockerfile'))
      ) {
        return;
      }
      await this.writeBundleFiles(fingerprint, meta);
    } catch {
      // Non-fatal background sync on startup.
    }
  }

  dispose(): void {
    if (this.logEmitTimer) {
      clearTimeout(this.logEmitTimer);
      this.logEmitTimer = undefined;
    }
    if (this.activeChild && !this.activeChild.killed) {
      this.activeChild.kill();
    }
    this.activeChild = undefined;
  }

  async getStatus(): Promise<DockerStatus> {
    const env = await this.readEnv();
    const meta = await this.readMeta();
    const sources = checkBundleSources(this.options.appDir);
    const currentFingerprint = sources.available
      ? await computeSourceFingerprint(this.options.appDir, this.options.appVersion).catch(
          () => undefined,
        )
      : undefined;

    const { config, resolvedWorkspaceDir } = this.resolveConfig(env, meta);
    const sharesWorkspace = sameDirectory(resolvedWorkspaceDir, this.options.libraryRoot);
    const configured = existsSync(this.envPath);

    const probe = await this.probeDocker(configured, config.networkMode);
    if (configured && config.networkMode === 'tailscale' && probe.tailscaleState === 'running') {
      if (!meta.tailscaleAuthenticated) {
        await this.writeMeta({ ...meta, tailscaleAuthenticated: true }).catch(() => undefined);
      }
      if (env.TS_AUTHKEY?.trim()) {
        const cleared = await this.clearStoredAuthKey();
        if (cleared) {
          config.hasAuthKey = false;
          config.authKeyPreview = '';
          this.appendLog(
            '[NAI RICE] Tailscale 인증 완료 — 보안을 위해 .env의 Auth Key를 자동으로 비웠습니다.',
          );
        }
      }
    }
    const needsRebuild = Boolean(
      sources.available &&
      currentFingerprint &&
      meta.builtFingerprint &&
      meta.builtFingerprint !== currentFingerprint,
    );

    const status: DockerStatus = {
      dockerInstalled: probe.installed,
      daemonRunning: probe.daemonRunning,
      dockerError: probe.error,
      dockerDir: this.dockerDir,
      appWorkspaceDir: this.options.libraryRoot,
      resolvedWorkspaceDir,
      sharesWorkspace,
      bundleAvailable: sources.available,
      bundleMissingReason: sources.reason,
      appVersion: this.options.appVersion,
      syncedVersion: meta.syncedVersion,
      builtVersion: meta.builtVersion,
      builtAt: meta.builtAt,
      needsRebuild,
      hasWebPassword: existsSync(path.join(this.stateDir, 'auth.json')),
      configured,
      running: probe.running,
      tailscaleRunning: probe.tailscaleRunning,
      tailscaleState: probe.tailscaleState,
      tailscaleUrl: probe.tailscaleUrl,
      proxyUrl: config.networkMode === 'proxy' ? `http://127.0.0.1:${config.proxyPort}` : undefined,
      busyOperation: this.busyOperation,
      config,
      logs: [...this.logs],
    };
    this.lastStatus = status;
    return status;
  }

  async saveConfig(input: DockerConfigSaveInput): Promise<DockerStatus> {
    this.ensureNotBusy();
    const existingEnv = await this.readEnv();
    const meta = await this.readMeta();

    const networkMode: DockerNetworkMode = input.networkMode === 'proxy' ? 'proxy' : 'tailscale';
    const hostname = validateHostname(input.hostname ?? existingEnv.TS_HOSTNAME ?? 'nai-rice');
    const authMode: DockerAuthMode =
      networkMode === 'proxy'
        ? input.authMode === 'proxy'
          ? 'proxy'
          : 'password'
        : input.authMode === 'password'
          ? 'password'
          : 'tailscale';
    const allowedUser = validateSingleLine('허용 사용자', input.allowedUser ?? '');
    const proxyPort = validateProxyPort(input.proxyPort);
    const proxyUserHeader = validateProxyUserHeader(input.proxyUserHeader);
    if (networkMode === 'proxy' && authMode === 'proxy' && !proxyUserHeader) {
      throw new Error(
        '프록시 인증 헤더 모드를 쓰려면 사용자 헤더 이름(예: Remote-User)을 입력하십시오.',
      );
    }
    const extraArgs = validateTailscaleExtraArgs(input.extraArgs ?? '');
    const nextAuthKey =
      input.authKey === undefined
        ? (existingEnv.TS_AUTHKEY ?? '')
        : validateSingleLine('Tailscale Auth Key', input.authKey);

    let customWorkspaceDir = (input.customWorkspaceDir ?? meta.customWorkspaceDir ?? '').trim();
    if (input.workspaceMode === 'custom') {
      customWorkspaceDir = validateCustomWorkspaceDir(customWorkspaceDir, {
        homeDir: os.homedir(),
        userData: this.options.userData,
      });
      const existingWorkspaceResolved = existingEnv.WORKSPACE_DIR?.trim()
        ? path.isAbsolute(existingEnv.WORKSPACE_DIR.trim())
          ? existingEnv.WORKSPACE_DIR.trim()
          : path.resolve(this.dockerDir, existingEnv.WORKSPACE_DIR.trim())
        : undefined;
      const isApproved =
        this.approvedWorkspaceDirs.has(this.normalizeApprovedKey(customWorkspaceDir)) ||
        Boolean(
          meta.customWorkspaceDir && sameDirectory(customWorkspaceDir, meta.customWorkspaceDir),
        ) ||
        Boolean(
          existingWorkspaceResolved && sameDirectory(customWorkspaceDir, existingWorkspaceResolved),
        ) ||
        sameDirectory(customWorkspaceDir, this.options.libraryRoot) ||
        sameDirectory(customWorkspaceDir, this.isolatedWorkspaceDir);
      if (!isApproved) {
        throw new Error(
          '폴더 직접 지정은 「폴더 찾기…」 대화상자로 선택한 경로만 사용할 수 있습니다.',
        );
      }
    }

    const resolvedWorkspace = this.workspaceDirForMode(input.workspaceMode, customWorkspaceDir);

    await this.ensureScaffold(networkMode, resolvedWorkspace);
    await fs.writeFile(
      this.envPath,
      formatEnvFile({
        WORKSPACE_DIR: normalizeDockerPath(resolvedWorkspace),
        STATE_DIR: './state',
        TS_HOSTNAME: hostname,
        TS_AUTHKEY: nextAuthKey,
        NAI_RICE_AUTH_MODE: authMode,
        NAI_RICE_WEB_AGENT: input.webAgent ? '1' : '0',
        NAI_RICE_GITHUB_CLIENT_ID: existingEnv.NAI_RICE_GITHUB_CLIENT_ID,
        NAI_RICE_TAILSCALE_USER: networkMode === 'tailscale' ? allowedUser : '',
        NAI_RICE_ALLOWED_USER: allowedUser,
        NAI_RICE_PROXY_PORT: proxyPort,
        NAI_RICE_PROXY_USER_HEADER: proxyUserHeader,
        TS_EXTRA_ARGS: extraArgs,
      }),
      { encoding: 'utf8', mode: 0o600 },
    );

    const nextMeta: BundleMeta = {
      ...meta,
      networkMode,
      workspaceMode: input.workspaceMode,
      customWorkspaceDir: customWorkspaceDir || undefined,
    };

    if (checkBundleSources(this.options.appDir).available) {
      const fingerprint = await computeSourceFingerprint(
        this.options.appDir,
        this.options.appVersion,
      );
      await this.writeBundleFiles(fingerprint, nextMeta);
    } else {
      await this.writeMeta(nextMeta);
    }

    await this.writeManagedBatScripts(this.dockerDir);
    const status = await this.getStatus();
    this.emit(status);
    return status;
  }

  async pickWorkspaceDir(): Promise<string | null> {
    const result = await this.options.dialog.showOpenDialog({
      title: 'Docker 작업 폴더 선택',
      defaultPath: this.options.libraryRoot,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const picked = validateCustomWorkspaceDir(result.filePaths[0], {
      homeDir: os.homedir(),
      userData: this.options.userData,
    });
    this.approvedWorkspaceDirs.add(this.normalizeApprovedKey(picked));
    return picked;
  }

  async syncBundle(): Promise<DockerActionResult> {
    this.ensureNotBusy();
    const sources = checkBundleSources(this.options.appDir);
    if (!sources.available) {
      throw new Error(sources.reason ?? '서버 번들을 찾을 수 없습니다.');
    }
    this.busyOperation = 'sync';
    await this.emitCurrent();
    try {
      const meta = await this.readMeta();
      await this.ensureScaffold(meta.networkMode ?? 'tailscale');
      const fingerprint = await computeSourceFingerprint(
        this.options.appDir,
        this.options.appVersion,
      );
      await this.writeBundleFiles(fingerprint, meta);
      await this.writeManagedBatScripts(this.dockerDir);
      this.appendLog(`[NAI RICE] 번들 동기화 완료 (v${this.options.appVersion})`);
      this.busyOperation = undefined;
      const status = await this.getStatus();
      this.emit(status);
      return { status, message: `앱 번들(v${this.options.appVersion})을 동기화했습니다.` };
    } finally {
      this.busyOperation = undefined;
    }
  }

  async start(options?: { quitAfterStart?: boolean }): Promise<DockerActionResult> {
    this.ensureNotBusy();
    await this.assertReadyToRun();
    const meta = await this.readMeta();
    const needsInitialBuild =
      !meta.builtFingerprint ||
      !(await this.hasBuiltImage()) ||
      !existsSync(path.join(this.bundleDir, 'Dockerfile'));
    if (needsInitialBuild) {
      return this.runComposeBuild('start', options);
    }

    this.busyOperation = 'start';
    this.clearLogs();
    this.appendLog('[NAI RICE] Docker 서버를 시작합니다...');
    await this.emitCurrent();

    const releaseFirst = Boolean(options?.quitAfterStart);
    if (releaseFirst) await this.options.releaseWorkspaceLock?.();

    try {
      // 디스크의 docker-compose.yml / tailscale-serve.json 변조를 막기 위해 실행 직전 원본 템플릿으로 다시 쓴다.
      const env = await this.readEnv();
      const { config, resolvedWorkspaceDir } = this.resolveConfig(env, meta);
      await this.ensureScaffold(config.networkMode, resolvedWorkspaceDir);
      await this.runDockerCommand(['compose', 'up', '-d', '--remove-orphans']);
      this.busyOperation = undefined;
      const status = await this.getStatus();
      this.emit(status);
      if (releaseFirst) {
        setTimeout(() => this.options.quitApp?.(), 350);
      }
      return { status, message: 'Docker 서버를 시작했습니다.' };
    } catch (error) {
      if (releaseFirst) await this.options.acquireWorkspaceLock?.().catch(() => undefined);
      this.busyOperation = undefined;
      await this.emitCurrent();
      throw error;
    }
  }

  async rebuild(options?: { quitAfterStart?: boolean }): Promise<DockerActionResult> {
    this.ensureNotBusy();
    await this.assertReadyToRun();
    return this.runComposeBuild('rebuild', options);
  }

  async resetWebPassword(): Promise<DockerActionResult> {
    this.ensureNotBusy();
    await fs.rm(path.join(this.stateDir, 'auth.json'), { force: true });
    await fs.rm(path.join(this.stateDir, 'sessions.json'), { force: true });
    const status = await this.getStatus();
    this.emit(status);
    return {
      status,
      message: '웹 접속 비밀번호와 로그인 세션을 초기화했습니다.',
    };
  }

  async stop(): Promise<DockerActionResult> {
    this.ensureNotBusy();
    const meta = await this.readMeta();
    const probe = await this.probeDocker(existsSync(this.envPath), meta.networkMode ?? 'tailscale');
    if (!probe.installed) {
      throw new Error('Docker 명령을 찾을 수 없습니다. Docker Desktop을 설치하십시오.');
    }
    if (!probe.daemonRunning) {
      throw new Error('Docker Desktop이 실행 중이지 않습니다.');
    }
    this.busyOperation = 'stop';
    this.appendLog('[NAI RICE] Docker 서버를 중지합니다...');
    await this.emitCurrent();
    try {
      await this.runDockerCommand(['compose', 'stop']);
      this.busyOperation = undefined;
      const status = await this.getStatus();
      this.emit(status);
      return { status, message: 'Docker 서버를 중지했습니다.' };
    } catch (error) {
      this.busyOperation = undefined;
      await this.emitCurrent();
      throw error;
    }
  }

  async openFolder(): Promise<void> {
    await fs.mkdir(this.dockerDir, { recursive: true });
    const message = await this.options.shell.openPath(this.dockerDir);
    if (message) throw new Error(message);
  }

  async openUrl(url: string): Promise<void> {
    if (!isValidTailscaleUrl(url)) {
      throw new Error('Tailscale HTTPS 주소(*.ts.net)만 열 수 있습니다.');
    }
    await this.options.shell.openExternal(url.trim());
  }

  async exportShortcuts(target: 'desktop' | 'pick'): Promise<DockerExportShortcutsResult> {
    let destDir: string;
    if (target === 'desktop') {
      destDir = this.options.desktopDir;
    } else {
      const picked = await this.options.dialog.showOpenDialog({
        title: 'Docker 바로가기(.bat)를 저장할 폴더 선택',
        defaultPath: this.options.desktopDir,
        properties: ['openDirectory', 'createDirectory'],
      });
      if (picked.canceled || !picked.filePaths[0]) return null;
      destDir = picked.filePaths[0];
    }
    await fs.mkdir(this.dockerDir, { recursive: true });
    await this.writeManagedBatScripts(destDir);
    return {
      directory: destDir,
      files: [DOCKER_TOGGLE_BAT_NAME, DOCKER_REBUILD_BAT_NAME],
    };
  }

  private async runComposeBuild(
    operation: 'start' | 'rebuild',
    options?: { quitAfterStart?: boolean },
  ): Promise<DockerActionResult> {
    const sources = checkBundleSources(this.options.appDir);
    if (!sources.available) {
      throw new Error(sources.reason ?? '서버 번들을 찾을 수 없습니다.');
    }

    this.busyOperation = operation;
    this.clearLogs();
    this.appendLog(`[NAI RICE] 최신 번들(v${this.options.appVersion})을 동기화하고 빌드합니다...`);
    await this.emitCurrent();

    const releaseFirst = Boolean(options?.quitAfterStart);
    if (releaseFirst) await this.options.releaseWorkspaceLock?.();

    try {
      const meta = await this.readMeta();
      await this.ensureScaffold(meta.networkMode ?? 'tailscale');
      const fingerprint = await computeSourceFingerprint(
        this.options.appDir,
        this.options.appVersion,
      );
      await this.writeBundleFiles(fingerprint, meta);
      await this.writeManagedBatScripts(this.dockerDir);
      await this.runDockerCommand(['compose', 'up', '-d', '--build', '--remove-orphans']);

      const updatedMeta: BundleMeta = {
        ...(await this.readMeta()),
        syncedVersion: this.options.appVersion,
        syncedFingerprint: fingerprint,
        builtVersion: this.options.appVersion,
        builtFingerprint: fingerprint,
        builtAt: new Date().toISOString(),
      };
      await this.writeMeta(updatedMeta);

      this.busyOperation = undefined;
      const status = await this.getStatus();
      this.emit(status);
      if (releaseFirst) {
        setTimeout(() => this.options.quitApp?.(), 350);
      }
      return {
        status,
        message:
          operation === 'rebuild'
            ? `Docker 이미지를 v${this.options.appVersion}로 업데이트 빌드했습니다.`
            : `Docker 이미지를 빌드하고 서버를 시작했습니다.`,
      };
    } catch (error) {
      if (releaseFirst) await this.options.acquireWorkspaceLock?.().catch(() => undefined);
      this.busyOperation = undefined;
      await this.emitCurrent();
      throw error;
    }
  }

  private async assertReadyToRun(): Promise<void> {
    if (!existsSync(this.envPath)) {
      throw new Error('먼저 연결 설정을 저장하십시오.');
    }
    const env = await this.readEnv();
    const meta = await this.readMeta();
    const networkMode: DockerNetworkMode = meta.networkMode === 'proxy' ? 'proxy' : 'tailscale';
    const probe = await this.probeDocker(true, networkMode);
    if (!probe.installed) {
      throw new Error('Docker 명령을 찾을 수 없습니다. Docker Desktop을 먼저 설치하십시오.');
    }
    if (!probe.daemonRunning) {
      throw new Error('Docker Desktop이 실행 중이지 않습니다. Docker Desktop을 실행하십시오.');
    }
    if (
      networkMode === 'tailscale' &&
      !env.TS_AUTHKEY &&
      !meta.builtVersion &&
      !meta.tailscaleAuthenticated
    ) {
      throw new Error('첫 연결에는 Tailscale Auth Key가 필요합니다.');
    }
    if (
      networkMode === 'proxy' &&
      env.NAI_RICE_AUTH_MODE === 'proxy' &&
      !env.NAI_RICE_PROXY_USER_HEADER?.trim()
    ) {
      throw new Error(
        '프록시 인증 헤더 모드를 쓰려면 사용자 헤더 이름(예: Remote-User)을 설정하십시오.',
      );
    }
  }

  private ensureNotBusy(): void {
    if (this.busyOperation) {
      throw new Error('다른 Docker 작업이 진행 중입니다. 완료된 뒤 다시 시도하십시오.');
    }
  }

  private async ensureScaffold(
    networkMode: DockerNetworkMode,
    workspaceDir?: string,
  ): Promise<void> {
    await fs.mkdir(this.dockerDir, { recursive: true });
    await fs.mkdir(this.stateDir, { recursive: true });
    await fs.mkdir(this.isolatedWorkspaceDir, { recursive: true });
    if (workspaceDir) {
      await fs.mkdir(workspaceDir, { recursive: true }).catch(() => undefined);
    }
    await fs.writeFile(
      path.join(this.dockerDir, 'docker-compose.yml'),
      renderBundleComposeYml(networkMode),
      'utf8',
    );
    if (networkMode === 'tailscale') {
      await fs.writeFile(
        path.join(this.dockerDir, 'tailscale-serve.json'),
        renderTailscaleServeJson(),
        'utf8',
      );
    }
  }

  private async writeBundleFiles(fingerprint: string, meta: BundleMeta): Promise<void> {
    const deps = await readRuntimeDependencies(this.options.appDir);
    await fs.mkdir(this.bundleDir, { recursive: true });

    let depsPkgText = renderDepsPackageJson(deps);
    let depsLockText: string | undefined;

    const prebuiltPkg = path.join(this.options.appDir, 'dist-server', 'deps-package.json');
    const prebuiltLock = path.join(this.options.appDir, 'dist-server', 'deps-package-lock.json');
    if (existsSync(prebuiltLock)) {
      depsLockText = await fs.readFile(prebuiltLock, 'utf8');
      if (existsSync(prebuiltPkg)) {
        depsPkgText = await fs.readFile(prebuiltPkg, 'utf8');
      }
    } else {
      const rootPkgPath = path.join(this.options.appDir, 'package.json');
      const rootLockPath = path.join(this.options.appDir, 'package-lock.json');
      if (existsSync(rootPkgPath) && existsSync(rootLockPath)) {
        const [pkgRaw, lockRaw] = await Promise.all([
          fs.readFile(rootPkgPath, 'utf8'),
          fs.readFile(rootLockPath, 'utf8'),
        ]);
        const built = buildRuntimeDepsLockfile(
          JSON.parse(pkgRaw) as Parameters<typeof buildRuntimeDepsLockfile>[0],
          JSON.parse(lockRaw) as Parameters<typeof buildRuntimeDepsLockfile>[1],
        );
        depsPkgText = built.depsPackageJson;
        depsLockText = built.depsPackageLockJson;
      }
    }

    const lockDest = path.join(this.bundleDir, 'deps-package-lock.json');
    await fs.writeFile(
      path.join(this.bundleDir, 'Dockerfile'),
      renderRuntimeDockerfile(Boolean(depsLockText)),
      'utf8',
    );
    await fs.writeFile(path.join(this.bundleDir, 'deps-package.json'), depsPkgText, 'utf8');
    if (depsLockText) {
      await fs.writeFile(lockDest, depsLockText, 'utf8');
    } else {
      await fs.rm(lockDest, { force: true }).catch(() => undefined);
    }
    await fs.writeFile(
      path.join(this.bundleDir, 'package.json'),
      renderRuntimePackageJson(this.options.appVersion, deps),
      'utf8',
    );

    const nextServer = path.join(this.bundleDir, 'dist-server');
    const nextRenderer = path.join(this.bundleDir, 'dist-renderer');
    await fs.rm(nextServer, { recursive: true, force: true });
    await fs.rm(nextRenderer, { recursive: true, force: true });
    await copyDirNoMaps(
      path.join(this.options.appDir, 'dist-server'),
      nextServer,
      new Set(['deps-package.json', 'deps-package-lock.json']),
    );
    await copyDirNoMaps(path.join(this.options.appDir, 'dist-renderer'), nextRenderer);

    await this.writeMeta({
      ...meta,
      syncedVersion: this.options.appVersion,
      syncedFingerprint: fingerprint,
    });
  }

  private normalizeApprovedKey(dirPath: string): string {
    const resolved = path.resolve(dirPath).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  private async clearStoredAuthKey(): Promise<boolean> {
    try {
      const raw = await fs.readFile(this.envPath, 'utf8');
      const { next, cleared } = clearEnvAuthKey(raw);
      if (!cleared) return false;
      await fs.writeFile(this.envPath, next, { encoding: 'utf8', mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  }

  private async writeManagedBatScripts(destDir: string): Promise<void> {
    await fs.mkdir(destDir, { recursive: true });
    await fs.writeFile(
      path.join(destDir, DOCKER_TOGGLE_BAT_NAME),
      renderManagedToggleBat(this.dockerDir),
      'utf8',
    );
    await fs.writeFile(
      path.join(destDir, DOCKER_REBUILD_BAT_NAME),
      renderManagedRebuildBat(this.dockerDir),
      'utf8',
    );
  }

  private async hasBuiltImage(): Promise<boolean> {
    if (!existsSync(path.join(this.dockerDir, 'docker-compose.yml'))) return false;
    try {
      const { stdout } = await execFileAsync('docker', ['compose', 'images', '-q', 'nai-rice'], {
        cwd: this.dockerDir,
        windowsHide: true,
        timeout: CHECK_TIMEOUT_MS,
      });
      return stdout.trim().length > 0;
    } catch {
      return false;
    }
  }

  private async probeDocker(
    configured: boolean,
    networkMode: DockerNetworkMode,
  ): Promise<{
    installed: boolean;
    daemonRunning: boolean;
    error?: string;
    running: boolean;
    tailscaleRunning: boolean;
    tailscaleState: DockerTailscaleState;
    tailscaleUrl?: string;
  }> {
    try {
      await execFileAsync('docker', ['--version'], {
        windowsHide: true,
        timeout: CHECK_TIMEOUT_MS,
      });
    } catch {
      return {
        installed: false,
        daemonRunning: false,
        error: 'Docker Desktop이 설치되어 있지 않습니다.',
        running: false,
        tailscaleRunning: false,
        tailscaleState: 'unknown',
      };
    }

    try {
      await execFileAsync('docker', ['info', '--format', '{{.ServerVersion}}'], {
        windowsHide: true,
        timeout: CHECK_TIMEOUT_MS,
      });
    } catch {
      return {
        installed: true,
        daemonRunning: false,
        error: 'Docker Desktop이 실행 중이지 않습니다. 실행한 뒤 새로 고침하십시오.',
        running: false,
        tailscaleRunning: false,
        tailscaleState: 'unknown',
      };
    }

    if (!configured || !existsSync(path.join(this.dockerDir, 'docker-compose.yml'))) {
      return {
        installed: true,
        daemonRunning: true,
        running: false,
        tailscaleRunning: false,
        tailscaleState: 'unknown',
      };
    }

    let running = false;
    let tailscaleRunning = false;
    try {
      const { stdout } = await execFileAsync(
        'docker',
        ['compose', 'ps', '--status', 'running', '--services'],
        {
          cwd: this.dockerDir,
          windowsHide: true,
          timeout: CHECK_TIMEOUT_MS,
        },
      );
      const services = new Set(
        stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      );
      running = services.has('nai-rice');
      tailscaleRunning = services.has('tailscale');
    } catch {
      // Compose stack has not been created yet.
    }

    let tailscaleState: DockerTailscaleState = 'unknown';
    let tailscaleUrl: string | undefined;
    if (networkMode === 'tailscale' && tailscaleRunning) {
      try {
        const { stdout } = await execFileAsync(
          'docker',
          ['compose', 'exec', '-T', 'tailscale', 'tailscale', 'status', '--json'],
          {
            cwd: this.dockerDir,
            windowsHide: true,
            timeout: 4_000,
          },
        );
        const parsed = parseTailscaleStatusJson(stdout);
        tailscaleState = parsed.state;
        tailscaleUrl = parsed.url;
      } catch {
        tailscaleState = 'starting';
      }
    }

    return {
      installed: true,
      daemonRunning: true,
      running,
      tailscaleRunning,
      tailscaleState,
      tailscaleUrl,
    };
  }

  private async runDockerCommand(args: string[]): Promise<void> {
    const env = await this.readEnv();
    const secret = env.TS_AUTHKEY?.trim();
    await new Promise<void>((resolve, reject) => {
      const child = spawn('docker', args, {
        cwd: this.dockerDir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.activeChild = child;

      const handleChunk = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        for (const rawLine of text.split(/\r?\n/)) {
          const cleaned = rawLine.trimEnd();
          if (!cleaned) continue;
          const redacted = secret ? cleaned.split(secret).join('tskey-••••') : cleaned;
          this.appendLog(redacted);
        }
        this.scheduleLogEmit();
      };

      child.stdout.on('data', handleChunk);
      child.stderr.on('data', handleChunk);
      child.on('error', (error) => {
        this.activeChild = undefined;
        reject(error);
      });
      child.on('close', (code) => {
        this.activeChild = undefined;
        if (code === 0) {
          resolve();
        } else {
          const tail = this.logs.slice(-4).join('\n');
          reject(
            new Error(
              tail
                ? `Docker 명령이 실패했습니다 (종료 코드 ${code ?? -1}).\n${tail}`
                : `Docker 명령이 실패했습니다 (종료 코드 ${code ?? -1}).`,
            ),
          );
        }
      });
    });
  }

  private resolveConfig(
    env: Record<string, string>,
    meta: BundleMeta,
  ): { config: DockerConfig; resolvedWorkspaceDir: string } {
    const rawWorkspace = env.WORKSPACE_DIR?.trim();
    let workspaceMode: DockerWorkspaceMode = meta.workspaceMode ?? 'shared';
    let customWorkspaceDir = meta.customWorkspaceDir ?? '';

    if (!meta.workspaceMode && rawWorkspace) {
      const resolved = path.isAbsolute(rawWorkspace)
        ? rawWorkspace
        : path.resolve(this.dockerDir, rawWorkspace);
      if (sameDirectory(resolved, this.options.libraryRoot)) {
        workspaceMode = 'shared';
      } else if (sameDirectory(resolved, this.isolatedWorkspaceDir)) {
        workspaceMode = 'isolated';
      } else {
        workspaceMode = 'custom';
        customWorkspaceDir = resolved;
      }
    }

    const networkMode: DockerNetworkMode = meta.networkMode === 'proxy' ? 'proxy' : 'tailscale';
    const resolvedWorkspaceDir = this.workspaceDirForMode(workspaceMode, customWorkspaceDir);
    const authKey = env.TS_AUTHKEY?.trim() ?? '';
    const parsedPort = Number(env.NAI_RICE_PROXY_PORT);
    const proxyPort =
      Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535
        ? parsedPort
        : DEFAULT_DOCKER_PROXY_PORT;
    const rawAuthMode = env.NAI_RICE_AUTH_MODE?.trim().toLowerCase();
    const authMode: DockerAuthMode =
      networkMode === 'proxy'
        ? rawAuthMode === 'proxy'
          ? 'proxy'
          : 'password'
        : rawAuthMode === 'password'
          ? 'password'
          : 'tailscale';
    return {
      resolvedWorkspaceDir,
      config: {
        networkMode,
        workspaceMode,
        customWorkspaceDir: customWorkspaceDir || this.options.libraryRoot,
        hostname: env.TS_HOSTNAME?.trim() || 'nai-rice',
        hasAuthKey: authKey.length > 0,
        authKeyPreview: maskAuthKey(authKey),
        authMode,
        allowedUser: (env.NAI_RICE_ALLOWED_USER || env.NAI_RICE_TAILSCALE_USER || '').trim(),
        proxyPort,
        proxyUserHeader: env.NAI_RICE_PROXY_USER_HEADER?.trim() ?? '',
        extraArgs: env.TS_EXTRA_ARGS?.trim() ?? '',
        webAgent: env.NAI_RICE_WEB_AGENT === '1',
      },
    };
  }

  private workspaceDirForMode(mode: DockerWorkspaceMode, customDir: string): string {
    if (mode === 'isolated') return this.isolatedWorkspaceDir;
    if (mode === 'custom' && customDir.trim()) return path.resolve(customDir.trim());
    return this.options.libraryRoot;
  }

  private async readEnv(): Promise<Record<string, string>> {
    try {
      return parseEnvFile(await fs.readFile(this.envPath, 'utf8'));
    } catch {
      return {};
    }
  }

  private async readMeta(): Promise<BundleMeta> {
    try {
      const raw = await fs.readFile(this.metaPath, 'utf8');
      return JSON.parse(raw) as BundleMeta;
    } catch {
      return {};
    }
  }

  private async writeMeta(meta: BundleMeta): Promise<void> {
    await fs.mkdir(this.dockerDir, { recursive: true });
    await fs.writeFile(this.metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  }

  private clearLogs(): void {
    this.logs.length = 0;
  }

  private appendLog(line: string): void {
    this.logs.push(line);
    if (this.logs.length > MAX_LOG_LINES) {
      this.logs.splice(0, this.logs.length - MAX_LOG_LINES);
    }
  }

  private scheduleLogEmit(): void {
    if (!this.options.onStatusChanged || !this.lastStatus || this.logEmitTimer) return;
    this.logEmitTimer = setTimeout(() => {
      this.logEmitTimer = undefined;
      if (!this.lastStatus) return;
      this.emit({
        ...this.lastStatus,
        busyOperation: this.busyOperation,
        logs: [...this.logs],
      });
    }, 120);
  }

  private async emitCurrent(): Promise<void> {
    if (!this.options.onStatusChanged) return;
    if (this.logEmitTimer) {
      clearTimeout(this.logEmitTimer);
      this.logEmitTimer = undefined;
    }
    try {
      const status = await this.getStatus();
      this.emit(status);
    } catch {
      // Ignore transient probe errors during live streaming.
    }
  }

  private emit(status: DockerStatus): void {
    if (this.logEmitTimer) {
      clearTimeout(this.logEmitTimer);
      this.logEmitTimer = undefined;
    }
    this.lastStatus = status;
    this.options.onStatusChanged?.(status);
  }
}
