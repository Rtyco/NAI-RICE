import { createReadStream, promises as fs } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { Library as LibraryData, Reference, Vibe } from '../core/domain/types';
import { toQueueView } from '../core/jobs/QueueView';
import { toGenerationSummary } from '../core/model/generationSummary';
import type { BorderLineRequest } from '../core/model/lineFix';
import { findInRecord, type GenerationFindHit } from '../core/model/promptFields';
import { TOKENIZER_NAMES, type TokenizerName } from '../core/prompts/PromptTokens';
import {
  exportQualitySchema,
  exportRequestSchema,
  generationFindRequestSchema,
  packageResultsRequestSchema,
  projectPackageRequestSchema,
  queueJobIdsSchema,
  queueReorderRequestSchema,
  sdStudioPackageRequestSchema,
  sdStudioResultsRequestSchema,
} from '../core/validation/schemas';
import {
  GENERATION_FIND_LIMIT,
  type BorderLineMaskRequest,
  type ImageDataSource,
  type ImageInputRequest,
  type MetadataVibeImport,
  type ReferenceImageSave,
  type SourceImageAdd,
  type SourceInputRequest,
} from '../shared/ipc';
import type { AccountService } from '../../electron/services/AccountService';
import type { Exporter } from '../../electron/services/Exporter';
import { imageMime } from '../../electron/services/fsUtils';
import type { GenerationQueue } from '../../electron/services/GenerationQueue';
import type { GenerationRequests } from '../../electron/services/GenerationRequests';
import type { Library } from '../../electron/services/Library';
import {
  importPackageResults,
  importSDStudioResults,
  readPackageManifest,
} from '../../electron/services/PackageImport';
import type { TokenizerFiles } from '../../electron/services/TokenizerFiles';
import type { UpdateChecker } from '../../electron/services/UpdateChecker';
import type { VibeFiles } from '../../electron/services/VibeFiles';
import type { WorkspaceShell } from '../../electron/services/WorkspaceShell';
import type { AuthManager } from './AuthManager';
import { LibraryConflictError, type LibrarySync } from './LibrarySync';
import type { ServerShell } from './ServerShell';
import type { TransferStore } from './TransferStore';

const MAX_JSON_BYTES = 50 * 1024 * 1024;
const SSE_PING_MS = 25_000;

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

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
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
    this.rpcHandlers = this.buildRpcHandlers();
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
      for (const client of this.sseClients) {
        client.res.write(': ping\n\n');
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

  broadcast(event: string, payload: unknown): void {
    if (!this.sseClients.size) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of [...this.sseClients]) {
      try {
        client.res.write(frame);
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

  private requireAuth(req: IncomingMessage): string {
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
          conflict: { revision: error.revision, library: error.library },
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
      sendJson(res, 200, auth.status(req.headers.cookie));
      return;
    }

    if (pathname === '/api/auth/setup' && method === 'POST') {
      const body = asObject(await readJsonBody(req, 4096));
      if (typeof body.password !== 'string') throw new HttpError(400, '비밀번호를 입력하십시오.');
      const { cookie } = await auth.setup(body.password);
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
      return;
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = asObject(await readJsonBody(req, 4096));
      if (typeof body.password !== 'string') throw new HttpError(400, '비밀번호를 입력하십시오.');
      const result = auth.login(body.password);
      if (result && 'locked' in result) {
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
      if (!result) {
        sendJson(res, 401, { error: '비밀번호가 올바르지 않습니다.' });
        return;
      }
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': result.cookie });
      return;
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const sid = auth.validateSession(req.headers.cookie);
      const body = asObject(await readJsonBody(req, 4096));
      const all = body.all === true;
      const cookie = auth.logout(sid, all);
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
      sendJson(res, 200, { sessions: auth.sessionCount() });
      return;
    }

    if (pathname === '/api/auth/password' && method === 'POST') {
      const body = asObject(await readJsonBody(req, 4096));
      if (typeof body.currentPassword !== 'string' || typeof body.newPassword !== 'string') {
        throw new HttpError(400, '현재 비밀번호와 새 비밀번호를 입력하십시오.');
      }
      await auth.changePassword(body.currentPassword, body.newPassword, sid);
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

    if (pathname === '/api/upload/package' && method === 'POST') {
      const rawName = firstHeaderValue(req.headers['x-upload-filename']);
      let name = 'package.tar';
      if (rawName) {
        try {
          name = decodeURIComponent(rawName);
        } catch {
          name = rawName;
        }
      }
      const saved = await transfers.saveUploadStream(req, name);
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

  private buildRpcHandlers(): Record<string, (body: Record<string, unknown>) => Promise<unknown>> {
    const {
      library,
      librarySync,
      workspace,
      serverShell,
      exporter,
      account,
      queue,
      requests,
      vibes,
      updates,
      transfers,
      queueFile,
      version,
    } = this.options.services;

    return {
      'library:load': () => librarySync.load(),
      'library:save': (body) =>
        librarySync.save(
          body.library as LibraryData,
          typeof body.baseRevision === 'number' ? body.baseRevision : undefined,
          typeof body.clientId === 'string' ? body.clientId : undefined,
        ),
      'reference:save-images': (body) => {
        const request = body.request as ReferenceImageSave;
        return library.saveReferenceImages(request.referenceId, request);
      },
      'reference:read-images': (body) => library.readReferenceImages(body.reference as Reference),
      'reference:copy-files': (body) =>
        library.copyReferenceFiles(String(body.fromId), String(body.toId)),
      'reference:delete-files': (body) => workspace.trashReference(String(body.id)),
      'project:prepare-inputs': (body) =>
        library.prepareInputs(String(body.projectId), body.reference as Reference),
      'project:prepare-aid-input': (body) => {
        if (body.kind !== 'character' && body.kind !== 'vibe') {
          throw new Error('참고 방식이 올바르지 않습니다.');
        }
        return library.prepareAidInput(String(body.projectId), String(body.file), body.kind);
      },
      'picture:add': (body) => library.addPicture(String(body.dataUrl)),
      'vibe:import-file': (body) => vibes.importText(String(body.text), String(body.name)),
      'vibe:import-metadata': (body) => vibes.importMetadata(body.request as MetadataVibeImport),
      'vibe:encodings': (body) => vibes.encodings(body.vibe as Pick<Vibe, 'image' | 'encodingId'>),
      'project:prepare-image-input': (body) =>
        library.prepareImageInput(body.request as ImageInputRequest),
      'source:add': (body) => library.addSourceImage(body.request as SourceImageAdd),
      'source:add-mask': (body) => library.addSourceMask(String(body.dataUrl)),
      'source:add-border-line-mask': (body) =>
        library.addBorderLineMask(body.request as BorderLineMaskRequest),
      'source:add-reference': (body) => library.addSourceFromReference(body.reference as Reference),
      'source:delete': (body) => library.deleteSource(String(body.file)),
      'image:read-data-url': (body) => library.readImageDataUrl(body.source as ImageDataSource),
      'source:prepare-input': (body) =>
        library.prepareSourceInput(body.request as SourceInputRequest),
      'source:prepare-border-line': (body) =>
        library.prepareBorderLineInput(body.request as BorderLineRequest),
      'project:delete-files': async (body) => {
        const id = String(body.id);
        await queue.cancelProject(id);
        await workspace.trashProject(id);
      },
      'generations:list': async (body) =>
        (await library.listGenerations(String(body.id))).map(toGenerationSummary),
      'generations:get': (body) =>
        library.findGeneration(String(body.id), String(body.generationId)),
      'generations:find': async (body) => {
        const { projectIds, query } = generationFindRequestSchema.parse(body.request);
        const hits: GenerationFindHit[] = [];
        for (const id of projectIds) {
          for (const record of await library.listGenerations(id)) {
            const hit = findInRecord(record, query);
            if (hit) hits.push(hit);
          }
        }
        hits.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return { hits: hits.slice(0, GENERATION_FIND_LIMIT), total: hits.length };
      },
      'generations:delete': (body) =>
        workspace.deleteGenerations(
          String(body.id),
          Array.isArray(body.generationIds) ? body.generationIds.map(String) : [],
          (body.options as { permanent?: boolean } | undefined)?.permanent === true,
        ),

      // Web downloads (built server-side, delivered via authenticated one-time URL)
      'file:save-image-as': async (body) => {
        const quality = exportQualitySchema.parse(body.quality);
        const format = body.format ? exportRequestSchema.shape.format.parse(body.format) : 'png';
        const built = await exporter.buildImageAs(
          String(body.projectId),
          String(body.generationId),
          String(body.suggestedName),
          quality,
          format,
        );
        return transfers.registerDownloadBuffer(
          built.filename,
          imageMime(built.filename),
          built.data,
        );
      },
      'file:export-images': async (body) => {
        const parsed = exportRequestSchema.parse({ ...asObject(body.request), mode: 'zip' });
        const built = await exporter.buildImagesZip(parsed);
        const download = await transfers.registerDownloadBuffer(
          built.filename,
          'application/zip',
          built.data,
        );
        return { ...download, count: built.count };
      },
      'file:export-sheet': async (body) => {
        const format = exportRequestSchema.shape.format.parse(body.format);
        const quality = exportQualitySchema.parse(body.quality);
        const name = String(body.name ?? 'sheet');
        const pngBase64 = String(body.pngBase64 ?? '');
        const built = await exporter.buildSheet({
          name,
          png: new Uint8Array(Buffer.from(pngBase64, 'base64')),
          format,
          quality,
        });
        return transfers.registerDownloadBuffer(
          built.filename,
          imageMime(built.filename),
          built.data,
        );
      },
      'file:export-project-package': async (body) => {
        const parsed = projectPackageRequestSchema.parse(body.request);
        const reserved = await transfers.reserveDownloadFile('project.tar', 'application/x-tar');
        try {
          const { filename } = await exporter.writeProjectPackageTo(
            { ...parsed, library: parsed.library as LibraryData },
            reserved.filePath,
          );
          return {
            downloadId: reserved.downloadId,
            filename: transfers.setDownloadFilename(reserved.downloadId, filename),
          };
        } catch (error) {
          transfers.takeDownload(reserved.downloadId);
          await transfers.removeFile(reserved.filePath);
          throw error;
        }
      },
      'file:export-sdstudio-package': async (body) => {
        const parsed = sdStudioPackageRequestSchema.parse(body.request);
        const reserved = await transfers.reserveDownloadFile('sdstudio.tar', 'application/x-tar');
        try {
          const { filename } = await exporter.writeSDStudioPackageTo(parsed, reserved.filePath);
          return {
            downloadId: reserved.downloadId,
            filename: transfers.setDownloadFilename(reserved.downloadId, filename),
          };
        } catch (error) {
          transfers.takeDownload(reserved.downloadId);
          await transfers.removeFile(reserved.filePath);
          throw error;
        }
      },
      'file:export-reference': async (body) => {
        const built = await exporter.buildReferenceJson(body.reference as Reference);
        return transfers.registerDownloadBuffer(
          built.filename,
          'application/json; charset=utf-8',
          `${JSON.stringify(built.data, null, 2)}\n`,
        );
      },
      'file:export-library': async (body) => {
        const built = await exporter.buildLibraryJson(body.library as LibraryData);
        return transfers.registerDownloadBuffer(
          built.filename,
          'application/json; charset=utf-8',
          `${JSON.stringify(built.data, null, 2)}\n`,
        );
      },
      'file:export-project': async (body) => {
        const built = await exporter.buildProjectJson(
          body.library as LibraryData,
          String(body.projectId),
        );
        return transfers.registerDownloadBuffer(
          built.filename,
          'application/json; charset=utf-8',
          `${JSON.stringify(built.data, null, 2)}\n`,
        );
      },
      'file:export-vibes': async (body) => {
        const built = await vibes.buildExport(body.vibes as Vibe[]);
        if (!built) return null;
        return transfers.registerDownloadBuffer(
          built.filename,
          'application/json; charset=utf-8',
          built.content,
        );
      },
      'file:read-package': (body) => {
        const filePath = transfers.resolveUpload(String(body.path));
        return readPackageManifest(filePath);
      },
      'file:import-package-results': async (body) => {
        const parsed = packageResultsRequestSchema.parse(body.request);
        const filePath = transfers.resolveUpload(parsed.path);
        try {
          return await importPackageResults(library, { ...parsed, path: filePath });
        } finally {
          await transfers.deleteUpload(parsed.path);
        }
      },
      'file:import-sdstudio-results': async (body) => {
        const parsed = sdStudioResultsRequestSchema.parse(body.request);
        const filePath = transfers.resolveUpload(parsed.path);
        try {
          return await importSDStudioResults(library, { ...parsed, path: filePath });
        } finally {
          await transfers.deleteUpload(parsed.path);
        }
      },

      // Account & tokens (tokens never leave the server)
      'token:status': () => account.status(),
      'token:add': (body) => account.addAccount(String(body.name ?? ''), String(body.token ?? '')),
      'token:validate': () => account.validateStored(),
      'token:rename': (body) => account.renameAccount(String(body.id), String(body.name ?? '')),
      'token:set-active': (body) => account.setActive(String(body.id)),
      'token:remove': (body) => account.removeAccount(String(body.id)),

      // Queue
      'generation:snapshot': () => Promise.resolve(toQueueView(queue.getSnapshot())),
      'generation:enqueue': (body) => requests.enqueue(body.request),
      'generation:estimate': (body) => requests.estimate(body.request),
      'generation:pause': async () => toQueueView(await queue.pause()),
      'generation:resume': async () => toQueueView(await queue.resume()),
      'generation:cancel': async (body) =>
        toQueueView(await queue.cancel(typeof body.jobId === 'string' ? body.jobId : undefined)),
      'generation:cancel-many': async (body) =>
        toQueueView(await queue.cancelMany(queueJobIdsSchema.parse(body.jobIds))),
      'generation:reorder': async (body) => {
        const { jobIds, beforeJobId } = queueReorderRequestSchema.parse(body.request);
        return toQueueView(await queue.reorder(jobIds, beforeJobId));
      },
      'generation:prioritize': async (body) =>
        toQueueView(await queue.prioritize(queueJobIdsSchema.parse(body.jobIds))),
      'generation:retry-failed': async () => toQueueView(await queue.retryFailed()),
      'generation:retry-jobs': async (body) =>
        toQueueView(await queue.retryJobs(queueJobIdsSchema.parse(body.jobIds))),
      'generation:clear-finished': async () => toQueueView(await queue.clearFinished()),

      // Storage
      'storage:usage': async () => {
        const queueSize = (await fs.stat(queueFile).catch(() => undefined))?.size ?? 0;
        return {
          ...(await library.usage()),
          app: {
            cache: 0,
            queue: queueSize,
            trash: await serverShell.trashBytes(),
          },
        };
      },
      'storage:measure': (body) =>
        library.measureGenerations(
          String(body.id),
          Array.isArray(body.generationIds) ? body.generationIds.map(String) : [],
        ),
      'storage:inspect': async (body) => {
        const { orphanFiles, orphanBytes, missingRecords } = await library.inspectProject(
          String(body.id),
        );
        return { orphanFiles, orphanBytes, missingRecords };
      },
      'storage:repair': (body) => workspace.repairProject(String(body.id)),
      'storage:empty-trash': () => serverShell.emptyTrash(),
      'storage:location': () =>
        Promise.resolve({ root: library.root, defaultRoot: library.root, movable: false }),

      // App
      'app:version': () => Promise.resolve(version),
      'app:check-update': () => updates.check(),
    };
  }
}
