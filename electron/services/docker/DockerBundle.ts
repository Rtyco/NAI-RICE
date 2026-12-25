import { createHash } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { normalizeProxyUserHeader } from '../../../src/server/AuthManager';
import type {
  DockerAuthMode,
  DockerNetworkMode,
  DockerTailscaleState,
  DockerWorkspaceMode,
} from '../../../src/shared/docker';

const RUNTIME_DEP_NAMES = ['fflate', 'sharp', 'zod'] as const;
export const DEFAULT_DOCKER_PROXY_PORT = 38471;

export type BundleMeta = {
  syncedVersion?: string;
  syncedFingerprint?: string;
  builtVersion?: string;
  builtFingerprint?: string;
  builtAt?: string;
  networkMode?: DockerNetworkMode;
  workspaceMode?: DockerWorkspaceMode;
  customWorkspaceDir?: string;
};

export type EnvRecord = {
  WORKSPACE_DIR: string;
  STATE_DIR: string;
  TS_HOSTNAME: string;
  TS_AUTHKEY: string;
  NAI_RICE_AUTH_MODE: DockerAuthMode;
  NAI_RICE_TAILSCALE_USER: string;
  NAI_RICE_ALLOWED_USER: string;
  NAI_RICE_PROXY_PORT: number;
  NAI_RICE_PROXY_USER_HEADER: string;
  TS_EXTRA_ARGS: string;
};

export const DOCKER_TOGGLE_BAT_NAME = 'NAI-RICE-도커-켜기-끄기.bat';
export const DOCKER_REBUILD_BAT_NAME = 'NAI-RICE-도커-업데이트-빌드.bat';

const HOSTNAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function normalizeDockerPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

export function sameDirectory(a: string, b: string, platform = process.platform): boolean {
  const clean = (value: string) => {
    const resolved = path.resolve(value).replace(/[\\/]+$/, '');
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return clean(a) === clean(b);
}

export function validateSingleLine(label: string, value: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`${label}에 줄바꿈 문자를 넣을 수 없습니다.`);
  }
  return value.trim();
}

export function validateHostname(value: string): string {
  const trimmed = validateSingleLine('Tailscale 기기 이름', value) || 'nai-rice';
  if (!HOSTNAME_PATTERN.test(trimmed)) {
    throw new Error('Tailscale 기기 이름은 영문, 숫자, 하이픈(-)만 사용할 수 있습니다.');
  }
  return trimmed;
}

export function validateProxyPort(port: number | undefined): number {
  const value = port ?? DEFAULT_DOCKER_PROXY_PORT;
  if (!Number.isInteger(value) || value < 1024 || value > 65535) {
    throw new Error('로컬 프록시 포트는 1024~65535 사이의 정수여야 합니다.');
  }
  return value;
}

export function validateProxyUserHeader(header: string | undefined): string {
  const cleaned = validateSingleLine('프록시 인증 헤더', header ?? '');
  if (!cleaned) return '';
  // AuthManager의 금지 헤더 검사를 재사용하되 사용자 입력 대소문자는 그대로 유지한다.
  normalizeProxyUserHeader(cleaned);
  return cleaned;
}

export function maskAuthKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('tskey-auth-') && trimmed.length > 15) {
    return `${trimmed.slice(0, 15)}••••`;
  }
  if (trimmed.length <= 6) return '••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-2)}`;
}

export function parseEnvFile(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\').replace(/\$\$/g, '$');
    } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function encodeEnvValue(value: string): string {
  if (!value) return '';
  if (/[\s#"'$]/.test(value)) {
    const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '$$');
    return `"${escaped}"`;
  }
  return value;
}

export function formatEnvFile(record: EnvRecord): string {
  const authMode: DockerAuthMode =
    record.NAI_RICE_AUTH_MODE === 'password'
      ? 'password'
      : record.NAI_RICE_AUTH_MODE === 'proxy'
        ? 'proxy'
        : 'tailscale';
  const proxyPort = validateProxyPort(record.NAI_RICE_PROXY_PORT);
  const proxyHeader = validateProxyUserHeader(record.NAI_RICE_PROXY_USER_HEADER);
  const entries: Array<[string, string]> = [
    ['WORKSPACE_DIR', validateSingleLine('작업 폴더 경로', record.WORKSPACE_DIR)],
    ['STATE_DIR', validateSingleLine('상태 폴더 경로', record.STATE_DIR)],
    ['TS_HOSTNAME', validateHostname(record.TS_HOSTNAME)],
    ['TS_AUTHKEY', validateSingleLine('Tailscale Auth Key', record.TS_AUTHKEY)],
    ['NAI_RICE_AUTH_MODE', authMode],
    [
      'NAI_RICE_TAILSCALE_USER',
      validateSingleLine('허용 Tailscale 계정', record.NAI_RICE_TAILSCALE_USER),
    ],
    ['NAI_RICE_ALLOWED_USER', validateSingleLine('허용 사용자', record.NAI_RICE_ALLOWED_USER)],
    ['NAI_RICE_PROXY_PORT', String(proxyPort)],
    ['NAI_RICE_PROXY_USER_HEADER', proxyHeader],
    ['TS_EXTRA_ARGS', validateSingleLine('추가 옵션', record.TS_EXTRA_ARGS)],
  ];
  const lines = [
    '# NAI RICE 앱이 관리하는 Docker · Tailscale 환경 파일입니다.',
    ...entries.map(([key, value]) => `${key}=${encodeEnvValue(value)}`),
    '',
  ];
  return lines.join('\n');
}

export function renderTailscaleServeJson(): string {
  return `${JSON.stringify(
    {
      TCP: { '443': { HTTPS: true } },
      Web: {
        '${TS_CERT_DOMAIN}:443': {
          Handlers: {
            '/': { Proxy: 'http://127.0.0.1:38471' },
          },
        },
      },
    },
    null,
    2,
  )}\n`;
}

export function renderBundleComposeYml(networkMode: DockerNetworkMode = 'tailscale'): string {
  if (networkMode === 'proxy') {
    return [
      '# NAI RICE 내장 Docker + 자체 HTTPS 리버스 프록시 구성 (호스트 127.0.0.1 전용)',
      'name: nai-rice',
      '',
      'services:',
      '  nai-rice:',
      '    build: ./bundle',
      '    restart: unless-stopped',
      '    ports:',
      "      - '127.0.0.1:${NAI_RICE_PROXY_PORT:-38471}:38471'",
      "    user: '1000:1000'",
      '    read_only: true',
      '    cap_drop:',
      '      - ALL',
      '    security_opt:',
      '      - no-new-privileges:true',
      '    pids_limit: 256',
      '    mem_limit: 2g',
      '    tmpfs:',
      '      - /tmp:size=512m,noexec,nosuid,nodev',
      '    environment:',
      '      - NAI_RICE_HOST=0.0.0.0',
      '      - NAI_RICE_PORT=38471',
      '      - NAI_RICE_TRUST_PROXY=1',
      '      - NAI_RICE_WORKSPACE_DIR=/data/workspace',
      '      - NAI_RICE_STATE_DIR=/data/state',
      '      - NAI_RICE_RENDERER_DIR=/app/dist-renderer',
      '      - NAI_RICE_AUTH_MODE=${NAI_RICE_AUTH_MODE:-password}',
      '      - NAI_RICE_PROXY_USER_HEADER=${NAI_RICE_PROXY_USER_HEADER:-}',
      '      - NAI_RICE_ALLOWED_USER=${NAI_RICE_ALLOWED_USER:-}',
      '    volumes:',
      '      - ${WORKSPACE_DIR:-./workspace}:/data/workspace',
      '      - ${STATE_DIR:-./state}:/data/state',
      '',
    ].join('\n');
  }
  return [
    '# NAI RICE 내장 Docker + Tailscale 구성 (열린 포트 0개)',
    'name: nai-rice',
    '',
    'services:',
    '  tailscale:',
    '    image: tailscale/tailscale:stable',
    '    restart: unless-stopped',
    '    hostname: ${TS_HOSTNAME:-nai-rice}',
    '    environment:',
    '      - TS_AUTHKEY=${TS_AUTHKEY:-}',
    '      - TS_STATE_DIR=/var/lib/tailscale',
    '      - TS_USERSPACE=true',
    '      - TS_SERVE_CONFIG=/config/serve.json',
    '      - TS_EXTRA_ARGS=${TS_EXTRA_ARGS:-}',
    '    volumes:',
    '      - tailscale-state:/var/lib/tailscale',
    '      - ./tailscale-serve.json:/config/serve.json:ro',
    '    cap_drop:',
    '      - ALL',
    '    security_opt:',
    '      - no-new-privileges:true',
    '',
    '  nai-rice:',
    '    build: ./bundle',
    '    restart: unless-stopped',
    '    network_mode: service:tailscale',
    '    depends_on:',
    '      - tailscale',
    "    user: '1000:1000'",
    '    read_only: true',
    '    cap_drop:',
    '      - ALL',
    '    security_opt:',
    '      - no-new-privileges:true',
    '    pids_limit: 256',
    '    mem_limit: 2g',
    '    tmpfs:',
    '      - /tmp:size=512m,noexec,nosuid,nodev',
    '    environment:',
    '      - NAI_RICE_HOST=127.0.0.1',
    '      - NAI_RICE_PORT=38471',
    '      - NAI_RICE_WORKSPACE_DIR=/data/workspace',
    '      - NAI_RICE_STATE_DIR=/data/state',
    '      - NAI_RICE_RENDERER_DIR=/app/dist-renderer',
    '      - NAI_RICE_AUTH_MODE=${NAI_RICE_AUTH_MODE:-tailscale}',
    '      - NAI_RICE_TAILSCALE_USER=${NAI_RICE_TAILSCALE_USER:-}',
    '    volumes:',
    '      - ${WORKSPACE_DIR:-./workspace}:/data/workspace',
    '      - ${STATE_DIR:-./state}:/data/state',
    '',
    'volumes:',
    '  tailscale-state:',
    '',
  ].join('\n');
}

/**
 * Runtime-only Dockerfile: installs only the 3 server runtime deps using a version-less
 * deps-package.json so NAI RICE upgrades reuse the cached node_modules layer in ~1-2s.
 */
export function renderRuntimeDockerfile(): string {
  return [
    '# syntax=docker/dockerfile:1',
    '',
    'FROM node:22-bookworm-slim AS prod-deps',
    'WORKDIR /app',
    'COPY deps-package.json ./package.json',
    'RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force',
    '',
    'FROM node:22-bookworm-slim AS runtime',
    'WORKDIR /app',
    '',
    'ENV NODE_ENV=production \\',
    '    NAI_RICE_HOST=127.0.0.1 \\',
    '    NAI_RICE_PORT=38471 \\',
    '    NAI_RICE_WORKSPACE_DIR=/data/workspace \\',
    '    NAI_RICE_STATE_DIR=/data/state \\',
    '    NAI_RICE_RENDERER_DIR=/app/dist-renderer',
    '',
    'COPY --from=prod-deps /app/node_modules ./node_modules',
    'COPY package.json ./',
    'COPY dist-renderer ./dist-renderer',
    'COPY dist-server ./dist-server',
    '',
    'RUN mkdir -p /data/workspace /data/state && chown -R node:node /app /data',
    '',
    'USER node',
    '',
    'HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \\',
    '  CMD node -e "fetch(\'http://127.0.0.1:38471/api/health\').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"',
    '',
    'CMD ["node", "dist-server/index.cjs"]',
    '',
  ].join('\n');
}

export async function readRuntimeDependencies(appDir: string): Promise<Record<string, string>> {
  const fallback: Record<string, string> = {
    fflate: '^0.8.2',
    sharp: '^0.35.5',
    zod: '^4.1.5',
  };
  try {
    const raw = await fs.readFile(path.join(appDir, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { dependencies?: Record<string, string> };
    const result: Record<string, string> = {};
    for (const name of RUNTIME_DEP_NAMES) {
      result[name] = parsed.dependencies?.[name] ?? fallback[name];
    }
    return result;
  } catch {
    return fallback;
  }
}

export function renderDepsPackageJson(dependencies: Record<string, string>): string {
  return `${JSON.stringify({ name: 'nai-rice-runtime-deps', private: true, dependencies }, null, 2)}\n`;
}

export function renderRuntimePackageJson(
  version: string,
  dependencies: Record<string, string>,
): string {
  return `${JSON.stringify({ name: 'nai-rice-runtime', private: true, version, dependencies }, null, 2)}\n`;
}

function escapeBatchPath(filePath: string): string {
  return filePath.replace(/%/g, '%%').replace(/"/g, '');
}

export function renderManagedToggleBat(dockerDir: string): string {
  const safeDir = escapeBatchPath(dockerDir);
  return [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal EnableExtensions',
    'title NAI RICE Docker 켜기 / 끄기',
    `cd /d "${safeDir}"`,
    'if errorlevel 1 goto :no_dir',
    '',
    'where docker >nul 2>&1',
    'if errorlevel 1 goto :no_docker',
    '',
    'docker info >nul 2>&1',
    'if errorlevel 1 goto :docker_stopped',
    '',
    'if not exist ".env" goto :no_env',
    '',
    'set "RUNNING="',
    'for /f "usebackq delims=" %%S in (`docker compose ps --status running --services 2^>nul`) do (',
    '  if /i "%%S"=="nai-rice" set "RUNNING=1"',
    ')',
    '',
    'if defined RUNNING goto :do_stop',
    '',
    'set "IMAGE_ID="',
    'for /f "usebackq delims=" %%I in (`docker compose images -q nai-rice 2^>nul`) do (',
    '  set "IMAGE_ID=%%I"',
    ')',
    '',
    'if defined IMAGE_ID goto :do_start',
    '',
    'echo [NAI RICE] 첫 실행입니다. 이미지를 빌드하고 서버를 시작합니다...',
    'docker compose up -d --build --remove-orphans',
    'if errorlevel 1 goto :failed',
    'goto :started',
    '',
    ':do_start',
    'echo [NAI RICE] Docker 서버를 시작합니다...',
    'docker compose up -d --remove-orphans',
    'if errorlevel 1 goto :failed',
    'goto :started',
    '',
    ':started',
    'echo.',
    'echo [NAI RICE] 서버를 시작했습니다.',
    'echo 평소 작업 폴더를 공유 중이라면 NAI RICE 데스크톱 앱은 종료해 두십시오.',
    'echo.',
    'docker compose exec -T tailscale tailscale serve status 2>nul',
    'echo.',
    'pause',
    'exit /b 0',
    '',
    ':do_stop',
    'echo [NAI RICE] Docker 서버를 중지합니다...',
    'docker compose stop',
    'if errorlevel 1 goto :failed',
    'echo.',
    'echo [NAI RICE] 서버를 중지했습니다.',
    'echo.',
    'pause',
    'exit /b 0',
    '',
    ':no_dir',
    'echo [오류] Docker 설정 폴더를 찾을 수 없습니다. NAI RICE 설정에서 먼저 저장하십시오.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':no_docker',
    'echo [오류] Docker 명령을 찾을 수 없습니다. Docker Desktop을 먼저 설치하십시오.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':docker_stopped',
    'echo [오류] Docker Desktop이 실행 중이지 않습니다. Docker Desktop을 먼저 실행하십시오.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':no_env',
    'echo [오류] 환경 설정이 없습니다. NAI RICE 프로그램 설정 ^> 모바일 · Docker에서 설정을 저장하십시오.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':failed',
    'echo.',
    'echo [오류] Docker 명령 실행에 실패했습니다. 위 메시지를 확인하십시오.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
  ].join('\r\n');
}

export function renderManagedRebuildBat(dockerDir: string): string {
  const safeDir = escapeBatchPath(dockerDir);
  return [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal EnableExtensions',
    'title NAI RICE Docker 업데이트 빌드',
    `cd /d "${safeDir}"`,
    'if errorlevel 1 goto :no_dir',
    '',
    'where docker >nul 2>&1',
    'if errorlevel 1 goto :no_docker',
    '',
    'docker info >nul 2>&1',
    'if errorlevel 1 goto :docker_stopped',
    '',
    'if not exist ".env" goto :no_env',
    'if not exist "bundle\\dist-server\\index.cjs" goto :no_bundle',
    '',
    'echo [NAI RICE] 최신 동기화 번들로 Docker 이미지를 다시 빌드합니다...',
    'echo (새 포터블/설치판으로 업데이트했다면 NAI RICE 앱을 한 번 연 뒤 실행하십시오.)',
    'echo.',
    'docker compose up -d --build --remove-orphans',
    'if errorlevel 1 goto :failed',
    '',
    'echo.',
    'echo [NAI RICE] 업데이트 빌드를 완료했습니다.',
    'docker compose ps',
    'echo.',
    'docker compose exec -T tailscale tailscale serve status 2>nul',
    'echo.',
    'pause',
    'exit /b 0',
    '',
    ':no_dir',
    'echo [오류] Docker 설정 폴더를 찾을 수 없습니다. NAI RICE 설정에서 먼저 저장하십시오.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':no_docker',
    'echo [오류] Docker 명령을 찾을 수 없습니다. Docker Desktop을 먼저 설치하십시오.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':docker_stopped',
    'echo [오류] Docker Desktop이 실행 중이지 않습니다. Docker Desktop을 먼저 실행하십시오.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':no_env',
    'echo [오류] 환경 설정이 없습니다. NAI RICE 프로그램 설정 ^> 모바일 · Docker에서 설정을 저장하십시오.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':no_bundle',
    'echo [오류] 동기화된 서버 번들이 없습니다. NAI RICE 프로그램 설정 ^> 모바일 · Docker에서 먼저 동기화하십시오.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':failed',
    'echo.',
    'echo [오류] Docker 업데이트 빌드에 실패했습니다. 위 메시지를 확인하십시오.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
  ].join('\r\n');
}

export function checkBundleSources(appDir: string): { available: boolean; reason?: string } {
  const serverEntry = path.join(appDir, 'dist-server', 'index.cjs');
  const rendererEntry = path.join(appDir, 'dist-renderer', 'index.html');
  if (!existsSync(serverEntry)) {
    return {
      available: false,
      reason:
        '서버 번들(dist-server)이 없습니다. 개발 환경에서는 npm run build:server를 먼저 실행하십시오.',
    };
  }
  if (!existsSync(rendererEntry)) {
    return {
      available: false,
      reason:
        '화면 번들(dist-renderer)이 없습니다. 개발 환경에서는 npm run build를 먼저 실행하십시오.',
    };
  }
  return { available: true };
}

/** Manual recursive copy works identically on real directories and Electron app.asar archives. */
export async function copyDirNoMaps(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.endsWith('.map')) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDirNoMaps(from, to);
    } else if (entry.isFile()) {
      const content = await fs.readFile(from);
      await fs.writeFile(to, content);
    }
  }
}

export async function computeSourceFingerprint(
  appDir: string,
  appVersion: string,
): Promise<string> {
  const hash = createHash('sha256');
  hash.update(`v:${appVersion}\n`);
  const deps = await readRuntimeDependencies(appDir);
  hash.update(`deps:${JSON.stringify(deps)}\n`);

  const serverEntry = path.join(appDir, 'dist-server', 'index.cjs');
  const serverStat = await fs.stat(serverEntry);
  hash.update(`server:${serverStat.size}:${Math.trunc(serverStat.mtimeMs)}\n`);

  const rendererDir = path.join(appDir, 'dist-renderer');
  const collect = async (dir: string, prefix: string): Promise<string[]> => {
    const items = await fs.readdir(dir, { withFileTypes: true });
    const rows: string[] = [];
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.name.endsWith('.map')) continue;
      const full = path.join(dir, item.name);
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        rows.push(...(await collect(full, rel)));
      } else if (item.isFile()) {
        const st = await fs.stat(full);
        rows.push(`${rel}:${st.size}:${Math.trunc(st.mtimeMs)}`);
      }
    }
    return rows;
  };
  for (const row of await collect(rendererDir, '')) {
    hash.update(`${row}\n`);
  }
  return hash.digest('hex').slice(0, 16);
}

export function parseTailscaleStatusJson(raw: string): {
  state: DockerTailscaleState;
  url?: string;
} {
  try {
    const parsed = JSON.parse(raw) as {
      BackendState?: string;
      Self?: { DNSName?: string };
    };
    const dns = parsed.Self?.DNSName?.trim().replace(/\.$/, '');
    const url = dns && dns.endsWith('.ts.net') ? `https://${dns}` : undefined;
    switch (parsed.BackendState) {
      case 'Running':
        return { state: 'running', url };
      case 'NeedsLogin':
        return { state: 'needs-login', url };
      case 'NeedsMachineAuth':
        return { state: 'needs-approval', url };
      case 'Starting':
        return { state: 'starting', url };
      default:
        return { state: 'unknown', url };
    }
  } catch {
    return { state: 'unknown' };
  }
}

export function isValidTailscaleUrl(url: string): boolean {
  return /^https:\/\/[a-z0-9.-]+\.ts\.net(?:\/.*)?$/i.test(url.trim());
}
