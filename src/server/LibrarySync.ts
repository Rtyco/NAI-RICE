import { randomUUID } from 'node:crypto';
import type { Library as LibraryData } from '../core/domain/types';
import type { Library } from '../../electron/services/Library';
import type { LibrarySnapshot, LibraryVersion } from '../shared/ipc';

export type LibraryBroadcast = LibraryVersion & {
  clientId?: string;
  library: LibraryData;
};

export class LibraryConflictError extends Error {
  constructor(readonly conflict: LibraryBroadcast) {
    super('다른 기기에서 라이브러리가 변경되었습니다. 최신 상태로 새로 고칩니다.');
    this.name = 'LibraryConflictError';
  }
}

export class LibrarySync {
  private readonly instanceId = randomUUID();
  private revision = 1;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly library: Library,
    private readonly onChanged: (event: LibraryBroadcast) => void,
    private readonly lockNotice?: () => string | undefined,
  ) {}

  private get version(): LibraryVersion {
    return { instanceId: this.instanceId, revision: this.revision };
  }

  matches(value: unknown): value is LibraryVersion {
    return (
      typeof value === 'object' &&
      value !== null &&
      'instanceId' in value &&
      value.instanceId === this.instanceId &&
      'revision' in value &&
      value.revision === this.revision
    );
  }

  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const task = this.chain.then(action);
    this.chain = task.catch(() => undefined);
    return task;
  }

  load(): Promise<LibrarySnapshot & LibraryVersion> {
    return this.serialize(async () => {
      const snapshot = await this.library.load();
      const lockNotice = this.lockNotice?.();
      const notices = lockNotice ? [...snapshot.notices, lockNotice] : snapshot.notices;
      return { ...snapshot, notices, ...this.version };
    });
  }

  current(): Promise<LibraryBroadcast> {
    return this.serialize(async () => ({
      ...this.version,
      library: await this.library.readCurrent(),
    }));
  }

  withVersion<T>(
    expected: LibraryVersion,
    action: (save: (data: LibraryData) => Promise<LibraryVersion>) => Promise<T>,
  ): Promise<T> {
    return this.serialize(async () => {
      if (!this.matches(expected))
        throw new Error('라이브러리가 변경되었습니다. 최신 내용을 확인하십시오.');
      return action((data) => this.commit(data));
    });
  }

  private async commit(data: LibraryData, clientId?: string) {
    await this.library.save(data);
    const saved = await this.library.readCurrent();
    this.revision += 1;
    this.onChanged({ ...this.version, clientId, library: saved });
    return this.version;
  }

  save(
    data: LibraryData,
    baseRevision?: number,
    clientId?: string,
    instanceId?: string,
  ): Promise<LibraryVersion> {
    return this.serialize(async () => {
      if (baseRevision !== this.revision || instanceId !== this.instanceId) {
        throw new LibraryConflictError({
          ...this.version,
          library: await this.library.readCurrent(),
        });
      }
      return this.commit(data, clientId);
    });
  }
}
