import { promises as fs } from 'node:fs';
import path from 'node:path';
import { extractCsvFromViteAsset, TagDictionary } from '../../src/core/prompts/TagValidator';

const IDLE_UNLOAD_MS = 10 * 60 * 1000;

export type TagDictionaryServiceOptions = {
  /** 개발용 CSV(`src/renderer/data/danbooru-tags.csv`)나 빌드 산출물(`assets/danbooru-tags-*.js`)을 찾을 기준 폴더들 */
  searchDirs?: string[];
  /** 테스트에서 CSV 문자열을 바로 주입할 때 사용 */
  csvText?: string;
  /** 미사용 해제 시간(ms, 0이면 해제하지 않음) */
  idleUnloadMs?: number;
};

async function findAssetInDir(assetsDir: string): Promise<string | undefined> {
  try {
    const entries = await fs.readdir(assetsDir);
    const hit = entries.find((name) => /^danbooru-tags-.*\.js$/i.test(name));
    return hit ? path.join(assetsDir, hit) : undefined;
  } catch {
    return undefined;
  }
}

async function loadCsvFromDirs(searchDirs: readonly string[]): Promise<string> {
  const checked: string[] = [];
  for (const rawDir of searchDirs) {
    if (!rawDir) continue;
    const dir = path.resolve(rawDir);

    const directCsv = path.join(dir, 'src', 'renderer', 'data', 'danbooru-tags.csv');
    checked.push(directCsv);
    try {
      return await fs.readFile(directCsv, 'utf8');
    } catch {
      // 다음 후보를 찾는다.
    }

    const assetDirs = [path.join(dir, 'assets'), path.join(dir, 'dist-renderer', 'assets')];
    for (const assetsDir of assetDirs) {
      checked.push(path.join(assetsDir, 'danbooru-tags-*.js'));
      const assetPath = await findAssetInDir(assetsDir);
      if (!assetPath) continue;
      const jsSource = await fs.readFile(assetPath, 'utf8');
      return extractCsvFromViteAsset(jsSource);
    }
  }
  throw new Error(
    `내장 Danbooru 태그 사전을 찾을 수 없습니다. (탐색 경로: ${checked.slice(0, 4).join(', ')})`,
  );
}

/** 메인 프로세스와 웹 서버가 번들 사전을 중복 패키징 없이 지연 로드하고 유휴 시 메모리를 비운다. */
export class TagDictionaryService {
  private readonly searchDirs: string[];
  private readonly inlineCsv?: string;
  private readonly idleUnloadMs: number;
  private cached?: TagDictionary;
  private loading?: Promise<TagDictionary>;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(options: TagDictionaryServiceOptions = {}) {
    this.searchDirs = options.searchDirs?.length ? options.searchDirs : [process.cwd()];
    this.inlineCsv = options.csvText;
    this.idleUnloadMs = options.idleUnloadMs ?? IDLE_UNLOAD_MS;
  }

  private touchIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.disposed || this.idleUnloadMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.cached = undefined;
      this.idleTimer = undefined;
    }, this.idleUnloadMs);
    this.idleTimer.unref?.();
  }

  async get(): Promise<TagDictionary> {
    if (this.cached) {
      this.touchIdleTimer();
      return this.cached;
    }
    if (!this.loading) {
      this.loading = (async () => {
        const csv = this.inlineCsv ?? (await loadCsvFromDirs(this.searchDirs));
        const dict = TagDictionary.fromCsv(csv);
        if (!this.disposed) {
          this.cached = dict;
          this.touchIdleTimer();
        }
        return dict;
      })().finally(() => {
        this.loading = undefined;
      });
    }
    return this.loading;
  }

  dispose(): void {
    this.disposed = true;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    this.cached = undefined;
  }
}
