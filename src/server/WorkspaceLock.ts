import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { RuntimeKind } from '../shared/ipc';

const LOCK_NAME = '.nai-rice.lock';
const STALE_MS = 1000 * 60 * 10;

type LockPayload = {
  runtime: RuntimeKind;
  pid: number;
  startedAt: string;
  heartbeatAt: string;
};

/**
 * Advisory workspace lock so running Windows Electron and Docker against the
 * same workspace folder simultaneously produces a clear warning.
 */
export class WorkspaceLock {
  private readonly filePath: string;
  private timer?: ReturnType<typeof setInterval>;
  private activeNotice?: string;

  constructor(
    workspaceRoot: string,
    private readonly runtime: RuntimeKind,
  ) {
    this.filePath = path.join(workspaceRoot, LOCK_NAME);
  }

  get notice(): string | undefined {
    return this.activeNotice;
  }

  async acquire(): Promise<string | undefined> {
    this.activeNotice = undefined;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const existing = JSON.parse(raw) as Partial<LockPayload>;
      const touched = Date.parse(existing.heartbeatAt ?? existing.startedAt ?? '');
      const recent = Number.isFinite(touched) && Date.now() - touched < STALE_MS;
      if (recent && existing.runtime && existing.runtime !== this.runtime) {
        const other = existing.runtime === 'web' ? 'Docker 웹 서버' : 'Windows 데스크톱 앱';
        this.activeNotice = `이 작업 폴더가 ${other}에서 최근에 열려 있습니다. 데이터 충돌을 막으려면 한쪽을 종료하고 사용하십시오.`;
      }
    } catch {
      // No lock file or unreadable lock file; continue safely.
    }
    await this.writeHeartbeat();
    this.timer = setInterval(() => {
      void this.writeHeartbeat();
    }, 60_000);
    this.timer.unref?.();
    return this.activeNotice;
  }

  async release(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const existing = JSON.parse(raw) as Partial<LockPayload>;
      if (existing.runtime === this.runtime && existing.pid === process.pid) {
        await fs.rm(this.filePath, { force: true });
      }
    } catch {
      // Ignore cleanup failures during shutdown.
    }
  }

  private async writeHeartbeat(): Promise<void> {
    const now = new Date().toISOString();
    const payload: LockPayload = {
      runtime: this.runtime,
      pid: process.pid,
      startedAt: now,
      heartbeatAt: now,
    };
    try {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      await fs.writeFile(this.filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    } catch {
      // Non-fatal; workspace may be read-only or unavailable.
    }
  }
}
