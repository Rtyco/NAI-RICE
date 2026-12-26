import { createReadStream, promises as fs } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { asObject } from '../core/domain/guards';
import { TOKENIZER_NAMES, type TokenizerName } from '../core/prompts/PromptTokens';
import type { AccountService } from '../../electron/services/AccountService';
import type { Exporter } from '../../electron/services/Exporter';
import { imageMime } from '../../electron/services/fsUtils';
import type { GenerationQueue } from '../../electron/services/GenerationQueue';
import type { GenerationRequests } from '../../electron/services/GenerationRequests';
import type { Library } from '../../electron/services/Library';
import type { TokenizerFiles } from '../../electron/services/TokenizerFiles';
import type { UpdateChecker } from '../../electron/services/UpdateChecker';
import type { VibeFiles } from '../../electron/services/VibeFiles';
import type { WorkspaceShell } from '../../electron/services/WorkspaceShell';
import type { AuthManager } from './AuthManager';
import { LibraryConflictError, type LibrarySync } from './LibrarySync';
import { buildWebRpcHandlers } from './rpcHandlers';
import type { ServerShell } from './ServerShell';
import type { WebAgent } from './WebAgent';
import type { WebRisu } from './WebRisu';
import type { TransferStore } from './TransferStore';

const MAX_JSON_BYTES = 50 * 1024 * 1024;
const SSE_PING_MS = 25_000;
const MAX_SSE_CLIENTS = 64;

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

export type WebServerServices = {
  version: string;
  library: Library;
  librarySync: LibrarySync;
  workspace: WorkspaceShell;
  serverShell: ServerShell;
  exporter: Exporter;
  account: AccountService;
  queue: GenerationQueue;
  requests: GenerationRequests;
  vibes: VibeFiles;
  tokenizers: TokenizerFiles;
  updates: UpdateChecker;
  auth: AuthManager;
  transfers: TransferStore;
  risu: WebRisu;
  agent?: WebAgent;
  queueFile: string;
};

export type WebHttpServerOptions = {
  host: string;
  port: number;
  rendererDir: string;
  trustProxy?: boolean;
  services: WebServerServices;
};

type SseClient = { res: ServerResponse; sid: string };

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers?: Record<string, string>,
): void {
  applySecurityHeaders(res);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (headers) {
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  }
  res.statusCode = status;
  res.end(JSON.stringify(body));
}

function readJsonBody(req: IncomingMessage, limit = MAX_JSON_BYTES): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > limit) {
        done = true;
        req.pause();
        reject(new HttpError(413, '요청 본문이 너무 큽니다.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', (error) => {
      if (done) return;
      done = true;
      reject(error);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, 'JSON 본문을 해석할 수 없습니다.'));
      }
    });
  });
}

function firstHeaderValue(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : (value ?? '');
  return raw.split(',')[0]?.trim() ?? '';
}

function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

export function isPrivateOrLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const cleaned = address.startsWith('::ffff:') ? address.slice(7) : address;
  if (cleaned === '::1') return true;
  const lower = cleaned.toLowerCase();
  if (lower.startsWith('fc') || lower.startsWith('fd') || /^fe[89ab]/.test(lower)) return true;
  const parts = cleaned.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 127 || a === 10) return true;
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true;
  return false;
}

function encodeContentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export class WebHttpServer {
  private server?: http.Server;
  private readonly sseClients = new Set<SseClient>();
  private pingTimer?: ReturnType<typeof setInterval>;
  private readonly rpcHandlers: Record<string, (body: Record<string, unknown>) => Promise<unknown>>;
  private boundPort: number;

  constructor(private readonly options: WebHttpServerOptions) {
    this.boundPort = options.port;
    this.rpcHandlers = buildWebRpcHandlers(options.services);
  }

  get port(): number {
    return this.boundPort;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.options.port, this.options.host, () => {
        server.off('error', reject);
        const address = server.address();
        if (address && typeof address === 'object') this.boundPort = address.port;
        resolve();
      });
    });
    this.server = server;
    this.pingTimer = setInterval(() => {
      const { auth, agent } = this.options.services;
      if (auth.mode === 'password') agent?.checkOwner((sid) => auth.hasSession(sid));
      for (const client of [...this.sseClients]) {
        try {
          client.res.write(': ping\n\n');
        } catch {
          this.sseClients.delete(client);
        }
      }
    }, SSE_PING_MS);
    this.pingTimer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
    for (const client of this.sseClients) {
      client.res.end();
    }
    this.sseClients.clear();
    if (!this.server) return;
    const current = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => current.close(() => resolve()));
  }

  broadcast(event: string, payload: unknown, sid?: string): void {
    if (!this.sseClients.size) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of [...this.sseClients]) {
      try {
        if (!sid || client.sid === sid) client.res.write(frame);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  private disconnectSessions(keepSid?: string): void {
    for (const client of [...this.sseClients]) {
      if (keepSid && client.sid === keepSid) continue;
      client.res.end();
      this.sseClients.delete(client);
    }
  }

  private verifyMutationOrigin(req: IncomingMessage): void {
    if (req.headers['x-nai-rice-client'] !== '1') {
      throw new HttpError(403, '허용되지 않은 요청 출처입니다.');
    }
    const origin = firstHeaderValue(req.headers.origin);
    if (!origin) return;
    const expectedHost = (
      this.options.trustProxy
        ? firstHeaderValue(req.headers['x-forwarded-host']) || firstHeaderValue(req.headers.host)
        : firstHeaderValue(req.headers.host)
    ).toLowerCase();
    let originHost = '';
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      throw new HttpError(403, '요청 출처(Origin) 형식이 올바르지 않습니다.');
    }
    if (!expectedHost || originHost !== expectedHost) {
      throw new HttpError(403, '다른 출처에서의 변경 요청은 거부됩니다.');
    }
  }

  private resolveExternalUser(
    req: IncomingMessage,
  ): { kind: 'tailscale' | 'proxy'; user: string } | undefined {
    if (!this.options.trustProxy) return undefined;
    const { auth } = this.options.services;
    if (auth.mode === 'tailscale') {
      const header = firstHeaderValue(req.headers['tailscale-user-login']);
      const user = auth.authenticateTailscaleHeader(
        header,
        isLoopbackAddress(req.socket.remoteAddress),
      );
      return user ? { kind: 'tailscale', user } : undefined;
    }
    if (auth.mode === 'proxy' && auth.proxyUserHeader) {
      const header = firstHeaderValue(req.headers[auth.proxyUserHeader]);
      const user = auth.authenticateProxyHeader(
        header,
        isPrivateOrLoopbackAddress(req.socket.remoteAddress),
      );
      return user ? { kind: 'proxy', user } : undefined;
    }
    return undefined;
  }

  private requireAuth(req: IncomingMessage): string {
    const external = this.resolveExternalUser(req);
    if (external) return `${external.kind}:${external.user}`;
    if (this.options.services.auth.mode === 'tailscale') {
      throw new HttpError(
        401,
        'Tailscale 인증 정보를 확인할 수 없습니다. Tailscale HTTPS 주소로 접속하십시오.',
      );
    }
    if (this.options.services.auth.mode === 'proxy') {
      throw new HttpError(
        401,
        '리버스 프록시 인증 헤더를 확인할 수 없습니다. 인증이 설정된 HTTPS 리버스 프록시를 통해 접속하십시오.',
      );
    }
    const sid = this.options.services.auth.validateSession(req.headers.cookie);
    if (!sid) throw new HttpError(401, '로그인이 필요합니다.');
    return sid;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const method = req.method ?? 'GET';

      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname.startsWith('/api/')) {
        if (method !== 'GET' && method !== 'HEAD') {
          this.verifyMutationOrigin(req);
        }
        await this.handleApi(req, res, method, pathname);
        return;
      }

      if (method === 'GET' || method === 'HEAD') {
        await this.serveStatic(res, pathname, method === 'HEAD');
        return;
      }

      sendJson(res, 405, { error: '지원하지 않는 요청 방식입니다.' });
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message, ...error.extra });
        return;
      }
      if (error instanceof LibraryConflictError) {
        sendJson(res, 409, {
          error: error.message,
          conflict: error.conflict,
        });
        return;
      }
      const message = error instanceof Error ? error.message : '요청 처리 중 오류가 발생했습니다.';
      sendJson(res, 400, { error: message });
    }
  }

  private async handleApi(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    pathname: string,
  ): Promise<void> {
    const { auth, library, exporter, tokenizers, transfers } = this.options.services;

    if (pathname === '/api/auth/status' && method === 'GET') {
      const status = auth.status(req.headers.cookie, this.resolveExternalUser(req));
      sendJson(
        res,
        200,
        status.authenticated
          ? {
              ...status,
              agentAvailable: Boolean(this.options.services.agent),
              risuAvailable: Object.hasOwn(this.rpcHandlers, 'risu:list-cards'),
            }
          : status,
      );
      return;
    }

    if (pathname === '/api/auth/setup' && method === 'POST') {
      if (auth.mode !== 'password') {
        throw new HttpError(
          400,
          '외부 인증(Tailscale/프록시) 모드에서는 비밀번호를 설정하지 않습니다.',
        );
      }
      const body = asObject(await readJsonBody(req, 4096));
      if (typeof body.password !== 'string') throw new HttpError(400, '비밀번호를 입력하십시오.');
      const { cookie } = await auth.setup(body.password);
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
      return;
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      if (auth.mode !== 'password') {
        throw new HttpError(
          400,
          '외부 인증(Tailscale/프록시) 모드에서는 비밀번호 로그인을 사용하지 않습니다.',
        );
      }
      const body = asObject(await readJsonBody(req, 4096));
      if (typeof body.password !== 'string') throw new HttpError(400, '비밀번호를 입력하십시오.');
      const result = await auth.login(body.password);
      if (!result.ok && result.locked) {
        sendJson(
          res,
          429,
          {
            error: `로그인 시도가 너무 많습니다. ${result.retryAfterSec}초 후에 다시 시도하십시오.`,
          },
          { 'Retry-After': String(result.retryAfterSec) },
        );
        return;
      }
      if (!result.ok) {
        sendJson(res, 401, {
          error: `비밀번호가 올바르지 않습니다. (남은 시도 ${result.remainingAttempts}회)`,
        });
        return;
      }
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': result.cookie });
      return;
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const sid = auth.validateSession(req.headers.cookie);
      const body = asObject(await readJsonBody(req, 4096));
      const all = body.all === true;
      if (!sid) throw new HttpError(401, '로그인이 필요합니다.');
      const cookie = await auth.logout(sid, all);
      this.options.services.agent?.stop(all ? undefined : sid);
      if (all) this.disconnectSessions();
      else if (sid) {
        for (const client of [...this.sseClients]) {
          if (client.sid === sid) {
            client.res.end();
            this.sseClients.delete(client);
          }
        }
      }
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
      return;
    }

    // All routes below require an authenticated session.
    const sid = this.requireAuth(req);

    if (pathname === '/api/auth/sessions' && method === 'GET') {
      const external = this.resolveExternalUser(req);
      sendJson(res, 200, {
        mode: auth.mode,
        sessions: auth.sessionCount(),
        ...(external?.kind === 'tailscale' ? { tailscaleUser: external.user } : {}),
        ...(external?.kind === 'proxy' ? { proxyUser: external.user } : {}),
      });
      return;
    }

    if (pathname === '/api/auth/password' && method === 'POST') {
      if (auth.mode !== 'password') {
        throw new HttpError(
          400,
          '외부 인증(Tailscale/프록시) 모드에서는 비밀번호를 사용하지 않습니다.',
        );
      }
      const body = asObject(await readJsonBody(req, 4096));
      if (typeof body.currentPassword !== 'string' || typeof body.newPassword !== 'string') {
        throw new HttpError(400, '현재 비밀번호와 새 비밀번호를 입력하십시오.');
      }
      await auth.changePassword(body.currentPassword, body.newPassword, sid);
      this.options.services.agent?.checkOwner((id) => auth.hasSession(id));
      this.disconnectSessions(sid);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/events' && method === 'GET') {
      applySecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': connected\n\n');
      const client: SseClient = { res, sid };
      while (this.sseClients.size >= MAX_SSE_CLIENTS) {
        const oldest = this.sseClients.values().next().value;
        if (!oldest) break;
        oldest.res.end();
        this.sseClients.delete(oldest);
      }
      this.sseClients.add(client);
      req.on('close', () => {
        this.sseClients.delete(client);
      });
      return;
    }

    if (pathname.startsWith('/api/media/') && method === 'GET') {
      const encoded = pathname.slice('/api/media/'.length);
      let relative: string;
      try {
        relative = encoded.split('/').map(decodeURIComponent).join('/');
      } catch {
        throw new HttpError(400, '미디어 경로가 올바르지 않습니다.');
      }
      let absolute: string;
      try {
        absolute = await library.verifyReal(library.resolveMedia(relative));
        const stat = await fs.stat(absolute);
        if (!stat.isFile()) throw new Error('not file');
      } catch {
        throw new HttpError(404, '미디어를 찾을 수 없습니다.');
      }
      applySecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': imageMime(absolute),
        'Cache-Control': 'private, max-age=31536000, immutable',
      });
      const stream = createReadStream(absolute);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
      return;
    }

    if (pathname.startsWith('/api/png/') && method === 'GET') {
      const parts = pathname.slice('/api/png/'.length).split('/');
      if (parts.length !== 2) throw new HttpError(400, '잘못된 이미지 요청입니다.');
      const projectId = decodeURIComponent(parts[0]);
      const generationId = decodeURIComponent(parts[1]);
      const png = await exporter.pngOf(projectId, generationId);
      applySecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store',
        'Content-Length': String(png.length),
      });
      res.end(png);
      return;
    }

    if (pathname.startsWith('/api/tokenizer/') && method === 'GET') {
      const name = decodeURIComponent(pathname.slice('/api/tokenizer/'.length)) as TokenizerName;
      if (!TOKENIZER_NAMES.includes(name)) {
        throw new HttpError(404, '알 수 없는 토크나이저입니다.');
      }
      const bytes = await tokenizers.load(name);
      applySecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'private, max-age=86400',
        'Content-Length': String(bytes.byteLength),
      });
      res.end(Buffer.from(bytes));
      return;
    }

    if (
      (pathname === '/api/upload/package' || pathname === '/api/upload/risu') &&
      method === 'POST'
    ) {
      const rawName = firstHeaderValue(req.headers['x-upload-filename']);
      let name = 'package.tar';
      if (rawName) {
        try {
          name = decodeURIComponent(rawName);
        } catch {
          name = rawName;
        }
      }
      const saved = await transfers.saveUploadStream(
        req,
        name,
        pathname === '/api/upload/risu' ? 128 * 1024 * 1024 : undefined,
      );
      sendJson(res, 200, saved);
      return;
    }

    if (pathname.startsWith('/api/download/') && method === 'GET') {
      const id = decodeURIComponent(pathname.slice('/api/download/'.length));
      const entry = transfers.takeDownload(id);
      if (!entry) throw new HttpError(404, '다운로드 파일이 만료되었거나 없습니다.');
      const stat = await fs.stat(entry.filePath).catch(() => undefined);
      if (!stat?.isFile()) {
        await transfers.removeFile(entry.filePath);
        throw new HttpError(404, '다운로드 파일을 찾을 수 없습니다.');
      }
      applySecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': entry.contentType,
        'Content-Disposition': encodeContentDisposition(entry.filename),
        'Content-Length': String(stat.size),
        'Cache-Control': 'no-store',
      });
      const stream = createReadStream(entry.filePath);
      const cleanup = () => void transfers.removeFile(entry.filePath);
      stream.on('close', cleanup);
      stream.on('error', () => {
        cleanup();
        res.destroy();
      });
      stream.pipe(res);
      return;
    }

    if (pathname.startsWith('/api/rpc/') && method === 'POST') {
      const rpcName = decodeURIComponent(pathname.slice('/api/rpc/'.length));
      const agent = this.options.services.agent;
      if (agent?.has(rpcName)) {
        const result = await agent.handle(rpcName, asObject(await readJsonBody(req)), sid);
        sendJson(res, 200, { result });
        return;
      }
      const handler = Object.prototype.hasOwnProperty.call(this.rpcHandlers, rpcName)
        ? this.rpcHandlers[rpcName]
        : undefined;
      if (!handler) throw new HttpError(404, `지원하지 않는 RPC 요청입니다: ${rpcName}`);
      const body = asObject(await readJsonBody(req));
      const result = await handler(body);
      sendJson(res, 200, { result });
      return;
    }

    throw new HttpError(404, '요청한 경로를 찾을 수 없습니다.');
  }

  private async serveStatic(
    res: ServerResponse,
    pathname: string,
    headOnly: boolean,
  ): Promise<void> {
    const root = path.resolve(this.options.rendererDir);
    const cleaned = pathname === '/' ? '/index.html' : pathname;
    if (cleaned.includes('\0')) throw new HttpError(400, '잘못된 경로입니다.');
    let decoded: string;
    try {
      decoded = decodeURIComponent(cleaned);
    } catch {
      throw new HttpError(400, '잘못된 경로입니다.');
    }
    const candidate = path.resolve(root, `.${decoded}`);
    const inside = candidate === root || candidate.startsWith(`${root}${path.sep}`);
    if (!inside) throw new HttpError(403, '접근할 수 없는 경로입니다.');

    let target = candidate;
    let stat = await fs.stat(target).catch(() => undefined);
    if (!stat?.isFile()) {
      if (path.extname(decoded)) {
        throw new HttpError(404, '파일을 찾을 수 없습니다.');
      }
      target = path.join(root, 'index.html');
      stat = await fs.stat(target).catch(() => undefined);
      if (!stat?.isFile()) throw new HttpError(404, '렌더러 빌드 파일이 없습니다.');
    }

    const realRoot = await fs.realpath(root);
    const realTarget = await fs.realpath(target);
    if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${path.sep}`)) {
      throw new HttpError(403, '접근할 수 없는 경로입니다.');
    }

    const ext = path.extname(realTarget).toLowerCase();
    const isAsset = decoded.startsWith('/assets/');
    applySecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': STATIC_MIME[ext] ?? 'application/octet-stream',
      'Content-Length': String(stat.size),
      'Cache-Control': isAsset ? 'public, max-age=31536000, immutable' : 'no-store',
    });
    if (headOnly) {
      res.end();
      return;
    }
    const stream = createReadStream(realTarget);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }
}
