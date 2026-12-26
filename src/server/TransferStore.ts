import { randomUUID } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';

const DOWNLOAD_TTL_MS = 10 * 60 * 1000;
const UPLOAD_TTL_MS = 15 * 60 * 1000;
const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024; // 1 GiB
const MAX_PENDING_DOWNLOADS = 64;
const MAX_PENDING_UPLOADS = 32;

type DownloadEntry = {
  id: string;
  filePath: string;
  filename: string;
  contentType: string;
  expiresAt: number;
};

type UploadEntry = {
  token: string;
  filePath: string;
  name: string;
  expiresAt: number;
};

/** 웹 클라이언트가 호스트 경로를 직접 넘기지 못하도록 전용 임시 폴더의 불투명 토큰만 허용한다. */
export class TransferStore {
  private readonly root: string;
  private readonly downloadsDir: string;
  private readonly uploadsDir: string;
  private readonly downloads = new Map<string, DownloadEntry>();
  private readonly uploads = new Map<string, UploadEntry>();
  private readonly sweepTimer: ReturnType<typeof setInterval>;

  constructor(baseDir = path.join(os.tmpdir(), `nai-rice-transfers-${process.pid}`)) {
    this.root = baseDir;
    this.downloadsDir = path.join(baseDir, 'downloads');
    this.uploadsDir = path.join(baseDir, 'uploads');
    this.sweepTimer = setInterval(() => {
      void this.sweepExpired();
    }, 60_000);
    this.sweepTimer.unref?.();
  }

  async registerDownloadBuffer(
    filename: string,
    contentType: string,
    data: Buffer | Uint8Array | string,
  ): Promise<{ downloadId: string; filename: string }> {
    const reserved = await this.reserveDownloadFile(filename, contentType);
    await fs.writeFile(reserved.filePath, data);
    return { downloadId: reserved.downloadId, filename: reserved.filename };
  }

  async reserveDownloadFile(
    filename: string,
    contentType: string,
  ): Promise<{ downloadId: string; filePath: string; filename: string }> {
    await fs.mkdir(this.downloadsDir, { recursive: true });
    const id = randomUUID();
    const safeName = filename.replace(/[/\\r\n"]/g, '_');
    const filePath = path.join(this.downloadsDir, id);
    this.downloads.set(id, {
      id,
      filePath,
      filename: safeName,
      contentType,
      expiresAt: Date.now() + DOWNLOAD_TTL_MS,
    });
    this.evictOverflow(this.downloads, MAX_PENDING_DOWNLOADS);
    return { downloadId: id, filePath, filename: safeName };
  }

  setDownloadFilename(id: string, filename: string): string {
    const entry = this.downloads.get(id);
    const safeName = filename.replace(/[/\\r\n"]/g, '_');
    if (entry) entry.filename = safeName;
    return safeName;
  }

  takeDownload(id: string): DownloadEntry | undefined {
    const entry = this.downloads.get(id);
    if (!entry) return undefined;
    if (entry.expiresAt < Date.now()) {
      this.downloads.delete(id);
      void fs.rm(entry.filePath, { force: true }).catch(() => undefined);
      return undefined;
    }
    this.downloads.delete(id);
    return entry;
  }

  async removeFile(filePath: string): Promise<void> {
    await fs.rm(filePath, { force: true }).catch(() => undefined);
  }

  async saveUploadStream(
    req: IncomingMessage,
    name: string,
    maxBytes = MAX_UPLOAD_BYTES,
  ): Promise<{ uploadToken: string; name: string }> {
    await fs.mkdir(this.uploadsDir, { recursive: true });
    const id = randomUUID();
    const token = `upload:${id}`;
    const filePath = path.join(this.uploadsDir, `${id}.tar`);
    const safeName = path.basename(name || 'package.tar');

    await new Promise<void>((resolve, reject) => {
      const out = createWriteStream(filePath, { mode: 0o600 });
      let received = 0;
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        out.destroy();
        void fs.rm(filePath, { force: true }).catch(() => undefined);
        reject(error);
      };
      req.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > maxBytes) {
          req.pause();
          fail(new Error('업로드 파일 크기가 허용 한도를 초과했습니다.'));
          return;
        }
        if (!out.write(chunk)) {
          req.pause();
          out.once('drain', () => req.resume());
        }
      });
      req.on('error', (error) => fail(error));
      req.on('aborted', () => fail(new Error('파일 업로드가 중단되었습니다.')));
      out.on('error', (error) => fail(error));
      req.on('end', () => {
        if (settled) return;
        out.end(() => {
          settled = true;
          resolve();
        });
      });
    });

    this.uploads.set(token, {
      token,
      filePath,
      name: safeName,
      expiresAt: Date.now() + UPLOAD_TTL_MS,
    });
    this.evictOverflow(this.uploads, MAX_PENDING_UPLOADS);
    return { uploadToken: token, name: safeName };
  }

  async consumeUpload(token: string, maxBytes: number) {
    const filePath = this.resolveUpload(token);
    const entry = this.uploads.get(token)!;
    this.uploads.delete(token);
    try {
      if ((await fs.stat(filePath)).size > maxBytes)
        throw new Error('파일 크기가 허용 한도를 초과했습니다.');
      return { name: path.win32.basename(entry.name), bytes: await fs.readFile(filePath) };
    } finally {
      await this.removeFile(filePath);
    }
  }

  resolveUpload(token: string): string {
    if (!token.startsWith('upload:')) {
      throw new Error('웹 모드에서는 업로드된 파일만 읽을 수 있습니다.');
    }
    const entry = this.uploads.get(token);
    if (!entry || entry.expiresAt < Date.now()) {
      if (entry) {
        this.uploads.delete(token);
        void fs.rm(entry.filePath, { force: true }).catch(() => undefined);
      }
      throw new Error('업로드한 파일이 만료되었거나 찾을 수 없습니다. 다시 선택해 주십시오.');
    }
    // Extend TTL while actively importing manifest + results.
    entry.expiresAt = Date.now() + UPLOAD_TTL_MS;
    return entry.filePath;
  }

  async deleteUpload(token: string): Promise<void> {
    const entry = this.uploads.get(token);
    if (!entry) return;
    this.uploads.delete(token);
    await fs.rm(entry.filePath, { force: true }).catch(() => undefined);
  }

  async sweepExpired(): Promise<void> {
    const now = Date.now();
    for (const [id, entry] of this.downloads) {
      if (entry.expiresAt < now) {
        this.downloads.delete(id);
        await fs.rm(entry.filePath, { force: true }).catch(() => undefined);
      }
    }
    for (const [token, entry] of this.uploads) {
      if (entry.expiresAt < now) {
        this.uploads.delete(token);
        await fs.rm(entry.filePath, { force: true }).catch(() => undefined);
      }
    }
  }

  private evictOverflow<T extends { filePath: string }>(
    map: Map<string, T>,
    maxEntries: number,
  ): void {
    while (map.size > maxEntries) {
      const oldest = map.entries().next().value;
      if (!oldest) break;
      const [key, entry] = oldest;
      map.delete(key);
      void fs.rm(entry.filePath, { force: true }).catch(() => undefined);
    }
  }

  async dispose(): Promise<void> {
    clearInterval(this.sweepTimer);
    this.downloads.clear();
    this.uploads.clear();
    await fs.rm(this.root, { recursive: true, force: true }).catch(() => undefined);
  }
}
