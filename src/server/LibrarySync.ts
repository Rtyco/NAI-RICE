import type { Library as LibraryData } from '../core/domain/types';
import type { Library } from '../../electron/services/Library';
import type { LibrarySnapshot } from '../shared/ipc';

export class LibraryConflictError extends Error {
  constructor(
    readonly revision: number,
    readonly library: LibraryData,
  ) {
    super('다른 기기에서 라이브러리가 변경되었습니다. 최신 상태로 새로 고칩니다.');
    this.name = 'LibraryConflictError';
  }
}

export type LibraryBroadcast = {
  revision: number;
  clientId?: string;
  library: LibraryData;
};

/**
 * Serializes library writes across multiple connected browsers, detects stale
 * revisions, and broadcasts updates to other open tabs/devices.
 */
export class LibrarySync {
  private revision = 1;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly library: Library,
    private readonly onChanged: (event: LibraryBroadcast) => void,
    private readonly lockNotice?: () => string | undefined,
  ) {}

  get currentRevision(): number {
    return this.revision;
  }

  async load(): Promise<LibrarySnapshot & { revision: number }> {
    const snapshot = await this.library.load();
    const lockNotice = this.lockNotice?.();
    const notices = lockNotice ? [...snapshot.notices, lockNotice] : snapshot.notices;
    return { ...snapshot, notices, revision: this.revision };
  }

  save(data: LibraryData, baseRevision?: number, clientId?: string): Promise<{ revision: number }> {
    const task = this.chain.then(async () => {
      if (baseRevision !== undefined && baseRevision !== this.revision) {
        const latest = await this.library.readCurrent();
        throw new LibraryConflictError(this.revision, latest);
      }
      await this.library.save(data);
      const saved = await this.library.readCurrent();
      this.revision += 1;
      this.onChanged({ revision: this.revision, clientId, library: saved });
      return { revision: this.revision };
    });
    this.chain = task.catch(() => undefined);
    return task;
  }
}
