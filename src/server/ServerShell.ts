import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { DesktopShell } from '../../electron/services/ports';
import { assertRealInside } from '../../electron/services/fsUtils';

async function directoryBytes(directory: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      total += await directoryBytes(target);
    } else if (entry.isFile()) {
      const stat = await fs.stat(target).catch(() => undefined);
      total += stat?.size ?? 0;
    }
  }
  return total;
}

/**
 * Headless/Docker replacement for Electron's `shell`.
 * Moves deleted directories into `<workspace>/.trash/` on the same filesystem.
 */
export class ServerShell implements DesktopShell {
  readonly trashDir: string;

  constructor(private readonly workspaceRoot: string) {
    this.trashDir = path.join(workspaceRoot, '.trash');
  }

  openPath(): Promise<string> {
    return Promise.resolve('웹 모드에서는 폴더를 열 수 없습니다.');
  }

  showItemInFolder(): void {
    throw new Error('웹 모드에서는 폴더에서 보기를 사용할 수 없습니다.');
  }

  async trashItem(target: string): Promise<void> {
    await assertRealInside(this.workspaceRoot, target);
    const resolved = path.resolve(target);
    if (resolved === path.resolve(this.trashDir)) return;
    await fs.mkdir(this.trashDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const suffix = randomBytes(3).toString('hex');
    const destination = path.join(this.trashDir, `${stamp}-${suffix}-${path.basename(resolved)}`);
    await fs.rename(resolved, destination);
  }

  async trashBytes(): Promise<number> {
    return directoryBytes(this.trashDir);
  }

  async emptyTrash(): Promise<number> {
    const bytes = await this.trashBytes();
    if (bytes === 0) {
      await fs.rm(this.trashDir, { recursive: true, force: true }).catch(() => undefined);
      return 0;
    }
    await assertRealInside(this.workspaceRoot, this.trashDir);
    await fs.rm(this.trashDir, { recursive: true, force: true });
    return bytes;
  }
}
