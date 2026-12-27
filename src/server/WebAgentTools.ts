import { zipSync, type Zippable } from 'fflate';
import { AiTools, type AiToolsDeps } from '../../electron/services/AiTools';
import type { Library } from '../../electron/services/Library';
import { RISU_CARD_TOOL_NAMES } from '../core/ai/toolCatalog';
import type { LibraryVersion } from '../shared/ipc';
import type { CardTarget } from '../shared/webRisu';
import type { LibrarySync } from './LibrarySync';
import type { TransferStore } from './TransferStore';
import type { WebRisu } from './WebRisu';

export type WebToolOptions = Pick<
  AiToolsDeps,
  'queue' | 'account' | 'requests' | 'risu' | 'tagDictionary' | 'onGenerationAdded'
> & {
  library: Library;
  librarySync: LibrarySync;
  cards: WebRisu;
  transfers: TransferStore;
};

const allowed = new Set([
  'list_projects',
  'get_project',
  'list_library',
  'get_queue_status',
  'get_scene_results',
  'search_danbooru_tags',
  'validate_prompt_tags',
  'create_project',
  'update_project',
  'upsert_character',
  'upsert_folder_brief',
  'upsert_emotion_set',
  'upsert_piece_set',
  'set_favorite',
  'enqueue_scenes',
  'export_project',
  'get_risu_card_guide',
  'get_open_risu_card',
  'update_open_risu_card',
  'add_risu_asset',
  'build_risu_card_from_sheet',
  'import_scene_result',
]);

export class WebAgentTools {
  private readonly tools: AiTools;
  private version?: LibraryVersion;
  private card?: CardTarget;
  private history: string[] = [];
  private lastWrite?: LibraryVersion;
  private save?: AiToolsDeps['library']['save'];
  private active = false;

  constructor(private readonly options: WebToolOptions) {
    const { library, transfers } = options;
    this.tools = new AiTools({
      ...options,
      library: {
        root: library.root,
        readCurrent: () => library.readCurrent(),
        listGenerations: (id) => library.listGenerations(id),
        resolveProjectReal: (id, file) => library.resolveProjectReal(id, file),
        prepareInputs: (id, reference) => library.prepareInputs(id, reference),
        prepareAidInput: (id, file, kind) => library.prepareAidInput(id, file, kind),
        projectDir: (id) => library.projectDir(id),
        emotionOutputDir: (id, kind, folder) => library.emotionOutputDir(id, kind, folder),
        toProjectRelative: (id, file) => library.toProjectRelative(id, file),
        addGeneration: (record) => library.addGeneration(record),
        save: (data) => {
          if (!this.save || !this.active) throw new Error('작업이 중지되었습니다.');
          return this.save(data);
        },
      },
      async downloadZip(name, files, convert) {
        const archive: Zippable = {};
        for (const [i, file] of files.entries()) archive[file] = [await convert(i), { level: 0 }];
        const download = await transfers.registerDownloadBuffer(
          name + '.zip',
          'application/zip',
          Buffer.from(zipSync(archive)),
        );
        return download.downloadId;
      },
    });
  }

  begin(version: LibraryVersion, card?: CardTarget) {
    this.version = version;
    this.card = card;
    this.active = true;
  }
  stop() {
    this.active = false;
  }

  checkCard(value?: CardTarget) {
    if (!this.card || !value || this.card.id !== value.id || this.card.revision !== value.revision)
      throw new Error('선택한 카드가 변경되었습니다. 카드를 다시 확인하십시오.');
  }

  definitions() {
    return structuredClone(this.tools.definitions().filter((d) => allowed.has(d.name))).map((d) => {
      const props = d.inputSchema.properties as Record<string, unknown> | undefined;
      if (props?.filePath) {
        delete props.filePath;
        props.imageBase64 = { type: 'string' };
        d.description = d.description.replace('filePath 또는 ', '');
      }
      if (d.name === 'export_project' && props) {
        delete props.subfolder;
        d.description = '작업의 생성 이미지를 브라우저에서 내려받을 ZIP 파일로 내보냅니다.';
      }
      return d;
    });
  }

  private execute<T>(action: () => Promise<T>) {
    if (!this.version || !this.active) throw new Error('작업이 중지되었습니다.');
    return this.options.librarySync.withVersion(this.version, async (commit) => {
      if (!this.active) throw new Error('작업이 중지되었습니다.');
      this.save = async (data) => {
        this.version = await commit(data);
      };
      try {
        return await action();
      } finally {
        this.save = undefined;
      }
    });
  }

  async callTool(...[name, args, policy]: Parameters<AiTools['callTool']>) {
    if (
      !allowed.has(name) ||
      policy?.source !== 'agent' ||
      (typeof args === 'object' && args && ('filePath' in args || 'subfolder' in args))
    )
      throw new Error('웹에서 사용할 수 없는 도구 요청입니다.');
    const current = this.version;
    const action = () =>
      this.tools.callTool(name, args, {
        ...policy,
        freeOnly: true,
        pauseOnEnqueue: true,
        allowImageTransfer: false,
      });
    const result = await this.execute(() => {
      if (RISU_CARD_TOOL_NAMES.has(name)) {
        this.checkCard(this.card);
        return this.options.cards.run(this.card, name !== 'get_open_risu_card', action);
      }
      if (name === 'build_risu_card_from_sheet')
        return this.options.cards.run(undefined, true, action);
      return action();
    });
    if (result.activity.undoable) {
      if (
        !this.lastWrite ||
        this.lastWrite.revision !== current?.revision ||
        this.lastWrite.instanceId !== current.instanceId
      )
        this.history = [];
      this.history = [...this.history.slice(-14), result.activity.id];
      this.lastWrite = this.version;
    }
    return result;
  }

  async undoActivity(id: string) {
    if (this.history.at(-1) !== id || !this.options.librarySync.matches(this.lastWrite))
      throw new Error('이후 변경 사항이 있어 실행 취소할 수 없습니다.');
    const result = await this.execute(() => this.tools.undoActivity(id));
    this.history.pop();
    this.lastWrite = this.version;
    return result;
  }
}
