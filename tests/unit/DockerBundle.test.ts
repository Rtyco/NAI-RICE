import type * as ChildProcess from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildRuntimeDepsLockfile,
  checkBundleSources,
  clearEnvAuthKey,
  computeSourceFingerprint,
  copyDirNoMaps,
  DOCKER_REBUILD_BAT_NAME,
  DOCKER_TOGGLE_BAT_NAME,
  formatEnvFile,
  isValidTailscaleUrl,
  maskAuthKey,
  parseEnvFile,
  parseTailscaleStatusJson,
  renderBundleComposeYml,
  renderDepsPackageJson,
  renderManagedRebuildBat,
  renderManagedToggleBat,
  renderRuntimeDockerfile,
  renderRuntimePackageJson,
  sameDirectory,
  validateCustomWorkspaceDir,
  validateHostname,
  validateTailscaleExtraArgs,
} from '../../electron/services/docker/DockerBundle';
import { DockerService } from '../../electron/services/DockerService';

// 실제 Tailscale이 연결돼 있으면 상태 조회만으로 테스트용 키가 지워진다.
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  execFile: (_file: string, _args: string[], _options: unknown, done: (error: Error) => void) =>
    done(new Error('Docker unavailable')),
}));

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nai-rice-docker-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('DockerBundle helpers', () => {
  it('round-trips .env values with spaces and special characters', () => {
    const formatted = formatEnvFile({
      WORKSPACE_DIR: 'C:/Users/test user/Documents/NAI RICE',
      STATE_DIR: './state',
      TS_HOSTNAME: 'nai-rice-home',
      TS_AUTHKEY: 'tskey-auth-k123456-abcdef$1',
      NAI_RICE_AUTH_MODE: 'tailscale',
      NAI_RICE_WEB_AGENT: '1',
      NAI_RICE_GITHUB_CLIENT_ID: 'client',
      NAI_RICE_TAILSCALE_USER: 'me@example.com',
      NAI_RICE_ALLOWED_USER: 'me@example.com',
      NAI_RICE_PROXY_PORT: 38471,
      NAI_RICE_PROXY_USER_HEADER: 'Remote-User',
      TS_EXTRA_ARGS: '--advertise-tags=tag:nai-rice',
    });
    const parsed = parseEnvFile(formatted);
    expect(parsed.WORKSPACE_DIR).toBe('C:/Users/test user/Documents/NAI RICE');
    expect(parsed.STATE_DIR).toBe('./state');
    expect(parsed.TS_HOSTNAME).toBe('nai-rice-home');
    expect(parsed.TS_AUTHKEY).toBe('tskey-auth-k123456-abcdef$1');
    expect(parsed.NAI_RICE_AUTH_MODE).toBe('tailscale');
    expect(parsed.NAI_RICE_WEB_AGENT).toBe('1');
    expect(parsed.NAI_RICE_GITHUB_CLIENT_ID).toBe('client');
    expect(parsed.NAI_RICE_TAILSCALE_USER).toBe('me@example.com');
    expect(parsed.NAI_RICE_ALLOWED_USER).toBe('me@example.com');
    expect(parsed.NAI_RICE_PROXY_PORT).toBe('38471');
    expect(parsed.NAI_RICE_PROXY_USER_HEADER).toBe('Remote-User');
    expect(parsed.TS_EXTRA_ARGS).toBe('--advertise-tags=tag:nai-rice');
  });

  it('rejects multiline injection and invalid hostnames', () => {
    expect(() =>
      formatEnvFile({
        WORKSPACE_DIR: 'C:/data\nBAD=1',
        STATE_DIR: './state',
        TS_HOSTNAME: 'nai-rice',
        TS_AUTHKEY: '',
        NAI_RICE_AUTH_MODE: 'tailscale',
        NAI_RICE_TAILSCALE_USER: '',
        NAI_RICE_ALLOWED_USER: '',
        NAI_RICE_PROXY_PORT: 38471,
        NAI_RICE_PROXY_USER_HEADER: '',
        TS_EXTRA_ARGS: '',
      }),
    ).toThrow();
    expect(() => validateHostname('bad host!')).toThrow();
    expect(validateHostname('')).toBe('nai-rice');
  });

  it('masks Tailscale auth keys without exposing secret suffix', () => {
    expect(maskAuthKey('')).toBe('');
    expect(maskAuthKey('tskey-auth-k9X2a1-secretsecret')).toBe('tskey-auth-k9X2••••');
  });

  it('compares Windows directories case-insensitively', () => {
    expect(
      sameDirectory(
        'C:\\Users\\Bobo\\Documents\\NAI RICE\\',
        'c:\\users\\bobo\\documents\\nai rice',
        'win32',
      ),
    ).toBe(true);
    expect(sameDirectory('C:\\Users\\Bobo\\A', 'C:\\Users\\Bobo\\B', 'win32')).toBe(false);
  });

  it('keeps prod-deps layer version-less while runtime package.json tracks app version', () => {
    const dockerfile = renderRuntimeDockerfile(true);
    expect(dockerfile).toContain('COPY deps-package.json ./package.json');
    expect(dockerfile).toContain('COPY deps-package-lock.json ./package-lock.json');
    expect(dockerfile).toContain('npm ci --omit=dev --ignore-scripts');
    expect(dockerfile).toContain('ca-certificates');
    expect(dockerfile).toContain('libssl3');
    expect(dockerfile).toContain('COPY package.json ./');

    const fallbackDockerfile = renderRuntimeDockerfile(false);
    expect(fallbackDockerfile).toContain('npm install --omit=dev --ignore-scripts');

    const depsJson = JSON.parse(renderDepsPackageJson({ sharp: '^0.35.5' })) as Record<
      string,
      unknown
    >;
    expect(depsJson.version).toBeUndefined();

    const runtimeJson = JSON.parse(
      renderRuntimePackageJson('1.2.1', { sharp: '^0.35.5' }),
    ) as Record<string, unknown>;
    expect(runtimeJson.version).toBe('1.2.1');
  });

  it('extracts a minimal lockfile v3 with SHA-512 integrity hashes for server runtime deps', async () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const [pkgRaw, lockRaw] = await Promise.all([
      fs.readFile(path.join(repoRoot, 'package.json'), 'utf8'),
      fs.readFile(path.join(repoRoot, 'package-lock.json'), 'utf8'),
    ]);
    const { depsPackageJson, depsPackageLockJson } = buildRuntimeDepsLockfile(
      JSON.parse(pkgRaw) as Parameters<typeof buildRuntimeDepsLockfile>[0],
      JSON.parse(lockRaw) as Parameters<typeof buildRuntimeDepsLockfile>[1],
    );
    const depsPkg = JSON.parse(depsPackageJson) as { dependencies: Record<string, string> };
    const depsLock = JSON.parse(depsPackageLockJson) as {
      lockfileVersion: number;
      packages: Record<string, { integrity?: string }>;
    };
    expect(depsLock.lockfileVersion).toBe(3);
    expect(Object.keys(depsPkg.dependencies).sort()).toEqual([
      '@microsoft/copilot-sdk',
      'fflate',
      'sharp',
      'zod',
    ]);
    expect(depsLock.packages['node_modules/@microsoft/copilot-sdk-linux-x64']?.integrity).toMatch(
      /^sha512-/,
    );
    expect(depsLock.packages['node_modules/sharp']?.integrity).toMatch(/^sha512-/);
    expect(depsLock.packages['node_modules/@img/sharp-linux-x64']?.integrity).toMatch(/^sha512-/);
    expect(depsLock.packages['node_modules/electron']).toBeUndefined();
  });

  it('blocks dangerous Tailscale flags, shell metacharacters, and unsafe custom workspace paths', () => {
    expect(validateTailscaleExtraArgs('--advertise-tags=tag:nai-rice --accept-dns=false')).toBe(
      '--advertise-tags=tag:nai-rice --accept-dns=false',
    );
    expect(() => validateTailscaleExtraArgs('--ssh')).toThrow();
    expect(() => validateTailscaleExtraArgs('--advertise-routes=192.168.0.0/24')).toThrow();
    expect(() => validateTailscaleExtraArgs('--advertise-exit-node')).toThrow();
    expect(() => validateTailscaleExtraArgs('--accept-routes')).toThrow();
    expect(() => validateTailscaleExtraArgs('--advertise-tags=tag:a; rm -rf /')).toThrow();

    const winOpts = {
      platform: 'win32' as const,
      homeDir: 'C:\\Users\\alice',
      userData: 'C:\\Users\\alice\\AppData\\Roaming\\NAI RICE',
    };
    expect(() => validateCustomWorkspaceDir('C:\\', winOpts)).toThrow();
    expect(() => validateCustomWorkspaceDir('C:\\Windows\\Temp', winOpts)).toThrow();
    expect(() => validateCustomWorkspaceDir('C:\\Program Files\\App', winOpts)).toThrow();
    expect(() => validateCustomWorkspaceDir('C:\\Users\\alice', winOpts)).toThrow();
    expect(() =>
      validateCustomWorkspaceDir('C:\\Users\\alice\\AppData\\Roaming', winOpts),
    ).toThrow();
    expect(() =>
      validateCustomWorkspaceDir('C:\\Users\\alice\\AppData\\Roaming\\NAI RICE\\docker', winOpts),
    ).toThrow();
    expect(validateCustomWorkspaceDir('C:\\Users\\alice\\Documents\\NAI RICE', winOpts)).toBe(
      'C:\\Users\\alice\\Documents\\NAI RICE',
    );
    expect(validateCustomWorkspaceDir('D:\\rice-data', winOpts)).toBe('D:\\rice-data');
  });

  it('clears TS_AUTHKEY from .env without disturbing other settings', () => {
    const raw = formatEnvFile({
      WORKSPACE_DIR: 'D:/rice',
      STATE_DIR: './state',
      TS_HOSTNAME: 'nai-rice',
      TS_AUTHKEY: 'tskey-auth-k123456-secret',
      NAI_RICE_AUTH_MODE: 'tailscale',
      NAI_RICE_TAILSCALE_USER: 'me@example.com',
      NAI_RICE_ALLOWED_USER: 'me@example.com',
      NAI_RICE_PROXY_PORT: 38471,
      NAI_RICE_PROXY_USER_HEADER: '',
      TS_EXTRA_ARGS: '--advertise-tags=tag:app',
    });
    const first = clearEnvAuthKey(raw);
    expect(first.cleared).toBe(true);
    const parsed = parseEnvFile(first.next);
    expect(parsed.TS_AUTHKEY).toBe('');
    expect(parsed.TS_HOSTNAME).toBe('nai-rice');
    expect(parsed.NAI_RICE_TAILSCALE_USER).toBe('me@example.com');
    expect(parsed.TS_EXTRA_ARGS).toBe('--advertise-tags=tag:app');

    const second = clearEnvAuthKey(first.next);
    expect(second.cleared).toBe(false);
  });

  it('generates CRLF batch scripts with UTF-8 codepage and escaped percent signs', () => {
    const toggle = renderManagedToggleBat(
      'C:\\Users\\100%user\\AppData\\Roaming\\NAI RICE\\docker',
    );
    const rebuild = renderManagedRebuildBat(
      'C:\\Users\\100%user\\AppData\\Roaming\\NAI RICE\\docker',
    );
    expect(toggle).toContain('\r\n');
    expect(toggle).toContain('chcp 65001 >nul');
    expect(toggle).toContain('cd /d "C:\\Users\\100%%user\\AppData\\Roaming\\NAI RICE\\docker"');
    expect(rebuild).toContain('docker compose up -d --build --remove-orphans');
    expect(renderBundleComposeYml('tailscale')).toContain('tailscale/tailscale:stable');
    expect(renderBundleComposeYml('tailscale')).toContain('NAI_RICE_GITHUB_CLIENT_ID');
    const proxyCompose = renderBundleComposeYml('proxy');
    expect(proxyCompose).toContain('NAI_RICE_GITHUB_CLIENT_ID');
    expect(proxyCompose).not.toContain('tailscale/tailscale');
    expect(proxyCompose).toContain('127.0.0.1:${NAI_RICE_PROXY_PORT:-38471}:38471');
    expect(proxyCompose).toContain('NAI_RICE_PROXY_USER_HEADER');
  });

  it('parses Tailscale status JSON and validates ts.net URLs', () => {
    expect(
      parseTailscaleStatusJson(
        JSON.stringify({
          BackendState: 'Running',
          Self: { DNSName: 'nai-rice.tail1234.ts.net.' },
        }),
      ),
    ).toEqual({
      state: 'running',
      url: 'https://nai-rice.tail1234.ts.net',
    });
    expect(parseTailscaleStatusJson(JSON.stringify({ BackendState: 'NeedsMachineAuth' }))).toEqual({
      state: 'needs-approval',
      url: undefined,
    });
    expect(isValidTailscaleUrl('https://nai-rice.tail1234.ts.net')).toBe(true);
    expect(isValidTailscaleUrl('http://nai-rice.tail1234.ts.net')).toBe(false);
    expect(isValidTailscaleUrl('https://evil.example.com')).toBe(false);
  });

  it('copies bundle directories without sourcemaps and detects fingerprint changes', async () => {
    const root = await makeTempDir();
    const appDir = path.join(root, 'app');
    const destDir = path.join(root, 'dest');

    await fs.mkdir(path.join(appDir, 'dist-server'), { recursive: true });
    await fs.mkdir(path.join(appDir, 'dist-renderer', 'assets'), { recursive: true });
    await fs.writeFile(
      path.join(appDir, 'package.json'),
      JSON.stringify({
        version: '1.2.1',
        dependencies: { sharp: '^0.35.5', fflate: '^0.8.2', zod: '^4.1.5' },
      }),
    );
    await fs.writeFile(path.join(appDir, 'dist-server', 'index.cjs'), 'console.log(1);');
    await fs.writeFile(path.join(appDir, 'dist-server', 'index.cjs.map'), '{}');
    await fs.writeFile(path.join(appDir, 'dist-renderer', 'index.html'), '<html></html>');
    await fs.writeFile(path.join(appDir, 'dist-renderer', 'assets', 'app.js'), '1');
    await fs.writeFile(path.join(appDir, 'dist-renderer', 'assets', 'app.js.map'), '{}');

    expect(checkBundleSources(appDir).available).toBe(true);

    await copyDirNoMaps(path.join(appDir, 'dist-renderer'), destDir);
    const copiedAssets = await fs.readdir(path.join(destDir, 'assets'));
    expect(copiedAssets).toEqual(['app.js']);

    const fp1 = await computeSourceFingerprint(appDir, '1.2.1');
    const fp2 = await computeSourceFingerprint(appDir, '1.2.2');
    expect(fp1).not.toBe(fp2);
  });
});

describe('DockerService staging & shortcuts', () => {
  it('stages bundle, saves config preserving auth key, exports .bat files, and guards openUrl', async () => {
    const root = await makeTempDir();
    const appDir = path.join(root, 'app');
    const userData = path.join(root, 'userData');
    const libraryRoot = path.join(root, 'library');
    const desktopDir = path.join(root, 'desktop');

    await fs.mkdir(path.join(appDir, 'dist-server'), { recursive: true });
    await fs.mkdir(path.join(appDir, 'dist-renderer'), { recursive: true });
    await fs.mkdir(libraryRoot, { recursive: true });
    await fs.mkdir(desktopDir, { recursive: true });
    await fs.writeFile(
      path.join(appDir, 'package.json'),
      JSON.stringify({
        version: '1.2.1',
        dependencies: { sharp: '^0.35.5', fflate: '^0.8.2', zod: '^4.1.5' },
      }),
    );
    await fs.writeFile(path.join(appDir, 'dist-server', 'index.cjs'), 'module.exports = {};');
    await fs.writeFile(path.join(appDir, 'dist-renderer', 'index.html'), '<!doctype html>');

    const openExternal = vi.fn().mockResolvedValue(undefined);
    const openPath = vi.fn().mockResolvedValue('');
    const service = new DockerService({
      appDir,
      userData,
      appVersion: '1.2.1',
      libraryRoot,
      desktopDir,
      dialog: {
        showOpenDialog: vi.fn().mockResolvedValue({ canceled: true, filePaths: [] }),
      },
      shell: { openExternal, openPath },
    });

    const saved = await service.saveConfig({
      networkMode: 'tailscale',
      workspaceMode: 'shared',
      hostname: 'my-rice',
      authKey: 'tskey-auth-k123456-secret',
      authMode: 'tailscale',
      allowedUser: 'me@example.com',
      extraArgs: '',
    });
    expect(saved.configured).toBe(true);
    expect(saved.dockerInstalled).toBe(false);
    expect(saved.sharesWorkspace).toBe(true);
    expect(saved.config.networkMode).toBe('tailscale');
    expect(saved.config.hasAuthKey).toBe(true);
    expect(saved.config.authKeyPreview).toBe('tskey-auth-k123••••');
    expect(saved.config.authMode).toBe('tailscale');
    expect(saved.config.allowedUser).toBe('me@example.com');
    expect(saved.syncedVersion).toBe('1.2.1');

    // Switching to reverse proxy mode writes standalone 127.0.0.1 compose without tailscale sidecar.
    const savedProxy = await service.saveConfig({
      networkMode: 'proxy',
      workspaceMode: 'isolated',
      authMode: 'proxy',
      proxyPort: 39100,
      proxyUserHeader: 'Remote-User',
      allowedUser: 'admin@example.com',
      extraArgs: '',
    });
    expect(savedProxy.sharesWorkspace).toBe(false);
    expect(savedProxy.config.networkMode).toBe('proxy');
    expect(savedProxy.config.authMode).toBe('proxy');
    expect(savedProxy.config.proxyPort).toBe(39100);
    expect(savedProxy.config.proxyUserHeader).toBe('Remote-User');
    expect(savedProxy.proxyUrl).toBe('http://127.0.0.1:39100');
    const composeRaw = await fs.readFile(
      path.join(service.dockerDir, 'docker-compose.yml'),
      'utf8',
    );
    expect(composeRaw).not.toContain('tailscale/tailscale');
    expect(composeRaw).toContain('127.0.0.1:${NAI_RICE_PROXY_PORT:-38471}:38471');

    // Saving again with authKey undefined preserves the stored key.
    const savedAgain = await service.saveConfig({
      networkMode: 'tailscale',
      workspaceMode: 'isolated',
      hostname: 'my-rice-2',
      authMode: 'password',
      extraArgs: '--advertise-tags=tag:app',
    });
    expect(savedAgain.sharesWorkspace).toBe(false);
    expect(savedAgain.config.hasAuthKey).toBe(true);
    expect(savedAgain.config.hostname).toBe('my-rice-2');
    expect(savedAgain.config.authMode).toBe('password');

    // Rejects proxy header auth mode without a header name.
    await expect(
      service.saveConfig({
        networkMode: 'proxy',
        workspaceMode: 'isolated',
        authMode: 'proxy',
        proxyPort: 38471,
        proxyUserHeader: '',
      }),
    ).rejects.toThrow();

    // Resetting web password removes auth.json and sessions.json cleanly.
    const stateDir = path.join(service.dockerDir, 'state');
    await fs.writeFile(path.join(stateDir, 'auth.json'), '{"salt":"a","hash":"b"}');
    await fs.writeFile(path.join(stateDir, 'sessions.json'), '[]');
    expect((await service.getStatus()).hasWebPassword).toBe(true);
    const resetResult = await service.resetWebPassword();
    expect(resetResult.status.hasWebPassword).toBe(false);
    expect(await fs.stat(path.join(stateDir, 'sessions.json')).catch(() => null)).toBeNull();

    const envRaw = await fs.readFile(path.join(service.dockerDir, '.env'), 'utf8');
    expect(envRaw).toContain('TS_AUTHKEY=tskey-auth-k123456-secret');

    const exported = await service.exportShortcuts('desktop');
    expect(exported?.files).toEqual([DOCKER_TOGGLE_BAT_NAME, DOCKER_REBUILD_BAT_NAME]);
    const batText = await fs.readFile(path.join(desktopDir, DOCKER_TOGGLE_BAT_NAME), 'utf8');
    expect(batText).toContain(service.dockerDir);

    await expect(service.openUrl('https://evil.example.com')).rejects.toThrow();
    await service.openUrl('https://my-rice.tail1234.ts.net');
    expect(openExternal).toHaveBeenCalledWith('https://my-rice.tail1234.ts.net');

    // Rejects arbitrary customWorkspaceDir not chosen via the native pickWorkspaceDir dialog.
    const unpickedDir = path.join(root, 'unpicked-workspace');
    await fs.mkdir(unpickedDir, { recursive: true });
    await expect(
      service.saveConfig({
        networkMode: 'tailscale',
        workspaceMode: 'custom',
        customWorkspaceDir: unpickedDir,
        hostname: 'my-rice',
        authMode: 'tailscale',
      }),
    ).rejects.toThrow(/폴더 찾기/);

    // Once approved through native dialog, customWorkspaceDir is accepted.
    const approvedDir = path.join(root, 'approved-workspace');
    await fs.mkdir(approvedDir, { recursive: true });
    const serviceWithPicker = new DockerService({
      appDir,
      userData,
      appVersion: '1.2.1',
      libraryRoot,
      desktopDir,
      dialog: {
        showOpenDialog: vi.fn().mockResolvedValue({ canceled: false, filePaths: [approvedDir] }),
      },
      shell: { openExternal, openPath },
    });
    const picked = await serviceWithPicker.pickWorkspaceDir();
    expect(picked).toBe(path.resolve(approvedDir));
    const savedCustom = await serviceWithPicker.saveConfig({
      networkMode: 'tailscale',
      workspaceMode: 'custom',
      customWorkspaceDir: picked!,
      hostname: 'my-rice',
      authMode: 'tailscale',
    });
    expect(savedCustom.config.workspaceMode).toBe('custom');
    expect(sameDirectory(savedCustom.resolvedWorkspaceDir, approvedDir)).toBe(true);
  });
});
