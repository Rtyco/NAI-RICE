import type { RisuCardListItem, RisuCardSummary } from '../core/risu/types';
import type { RisuApi } from '../shared/ipc';
import type { CardTarget, CardResult } from '../shared/webRisu';

type WebFiles = {
  rpc: <T>(method: string, body?: Record<string, unknown>) => Promise<T>;
  clientId: string;
  upload: (file: File) => Promise<string>;
  pick: (accept: string, multiple: boolean) => Promise<File[]>;
  download: (id: string, name: string) => void;
  downloadJson: (name: string, content: string, mime: string) => void;
};

export class CardDraftError extends Error {
  constructor(
    message: string,
    readonly download: () => void,
  ) {
    super(message);
  }
}

export function createWebRisu({ rpc, clientId, upload, pick, download, downloadJson }: WebFiles) {
  const changes = new Set<(summary: RisuCardSummary | null) => void>();
  const lists = new Set<(cards: RisuCardListItem[]) => void>();
  let cards: RisuCardListItem[] = [];
  let selected: CardTarget | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>) => {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };
  function updateList(next: RisuCardListItem[]) {
    cards = next;
    for (const listener of lists) listener(next);
  }
  function apply(result: CardResult, replace = false) {
    const summary = result.summary;
    const meta = result.cards.find((card) => card.id === summary?.sessionId);
    if (!meta) selected = undefined;
    else if (replace || selected?.id !== meta.id)
      selected = { id: meta.id, revision: meta.updatedAt };
    else selected.revision = meta.updatedAt;
    updateList(result.cards);
    for (const listener of changes) listener(summary);
  }
  const list = async () => rpc<RisuCardListItem[]>('risu:list-cards', { active: selected?.id });
  const request = (op: string, body: Record<string, unknown> = {}, target?: CardTarget) =>
    rpc<CardResult>('risu:card', { op, clientId, active: selected?.id, target, ...body });
  const refresh = () =>
    serial(async () => {
      const latest = await list();
      if (!selected) return updateList(latest);
      const found = latest.find((card) => card.active);
      if (!found) return apply({ cards: latest, summary: null }, true);
      if (found.updatedAt === selected.revision) return updateList(latest);
      apply(await request('select', { id: found.id }), true);
    });
  const notify = (sender?: string) => {
    if (sender === clientId || (!changes.size && !lists.size)) return;
    void refresh().catch(() => undefined);
  };

  function selectedCard(result: CardResult) {
    if (!result.summary) throw new Error('카드를 찾을 수 없습니다.');
    return result.summary;
  }
  function command(op: string, body: Record<string, unknown> = {}, target?: CardTarget) {
    return serial(async () => {
      const result = await request(op, body, target);
      apply(result, result.conflict);
      if (result.conflict)
        throw new Error('다른 기기에서 카드가 변경되었습니다. 최신 내용을 확인하십시오.');
      return result;
    });
  }
  function byId(id: string) {
    if (selected?.id === id) return selected;
    const card = cards.find((item) => item.id === id);
    if (!card) throw new Error('카드를 찾을 수 없습니다.');
    return { id, revision: card.updatedAt };
  }
  const layout = async (op: string, body: Record<string, unknown>) =>
    (await command(op, body)).cards;
  const edit = async (op: string, body: Record<string, unknown>, target = selected) => {
    if (!target) throw new Error('카드를 선택하십시오.');
    return selectedCard(await command(op, body, target));
  };

  // Queue the edit before a tab switch, merging keystrokes until the request starts.
  let pending:
    | {
        op: string;
        target: CardTarget;
        body: Record<string, unknown>;
        promise: Promise<RisuCardSummary>;
      }
    | undefined;
  function save(op: string, body: Record<string, unknown>) {
    const target = selected;
    if (!target) return Promise.reject(new Error('카드를 선택하십시오.'));
    if (pending && pending.target === target && pending.op === op) {
      pending.body = body;
      return pending.promise;
    }
    const item = {
      target,
      op,
      body,
      promise: serial(async () => {
        await new Promise((resolve) => setTimeout(resolve, 220));
        if (pending === item) pending = undefined;
        try {
          const result = await request(op, item.body, target);
          if (result.conflict) {
            apply(result, true);
            throw new Error('다른 기기에서 카드가 변경되었습니다.');
          }
          updateList(result.cards);
          if (selected === target)
            target.revision = result.cards.find((c) => c.id === target.id)!.updatedAt;
          return selectedCard(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : '카드를 저장하지 못했습니다.';
          throw new CardDraftError(message, () =>
            downloadJson(
              'Risu-draft.json',
              JSON.stringify({ cardId: target.id, ...item.body }, null, 2),
              'application/json',
            ),
          );
        }
      }),
    };
    pending = item;
    return item.promise;
  }

  async function asset(op: string, assetId: string) {
    const target = selected;
    if (!target) return null;
    const result = await request(op, { assetId }, target);
    return target === selected ? result.asset : null;
  }
  async function open(file: File) {
    return selectedCard(await command('open', { token: await upload(file) }));
  }
  const images = '.png,.jpg,.jpeg,.webp,.gif,.avif';
  const api: RisuApi = {
    risuGetSummary: async () =>
      selected ? (await request('select', { id: selected.id })).summary : null,
    risuListCards: () =>
      serial(async () => {
        cards = await list();
        return cards;
      }),
    risuSelectCard: async (id) => selectedCard(await command('select', { id })),
    risuDeleteCard: async (id) => command('delete', {}, byId(id)),
    risuRenameCard: async (id, name) => command('rename', { name }, byId(id)),
    risuDuplicateCard: async (id) => {
      const result = await command('duplicate', {}, byId(id));
      return { cards: result.cards, summary: selectedCard(result) };
    },
    risuReorderCards: (ids, grabbed, to, keep) => layout('reorder', { ids, grabbed, to, keep }),
    risuSetCardsFolder: (ids, name) => layout('folder', { ids, name }),
    risuGroupCardsIntoFolder: (ids, name) => layout('group', { ids, name }),
    risuMoveCardsIntoFolder: (ids, name) => layout('move', { ids, name }),
    risuRenameCardFolder: (from, to) => layout('rename-folder', { from, to }),
    risuUngroupCardFolder: (name) => layout('ungroup', { name }),
    risuRestoreCardLayout: (layoutData) => layout('restore', { layout: layoutData }),
    risuOpenDialog: async () => {
      const [file] = await pick('.charx,.png,.json', false);
      return file ? open(file) : null;
    },
    risuOpenPath: async () => {
      throw new Error('카드 파일을 선택하십시오.');
    },
    risuOpenBytes: (name, bytes) => open(new File([new Uint8Array(bytes)], name)),
    risuCreateNew: async (name) => selectedCard(await command('create', { name })),
    risuCreateFromDraft: async (draft) => selectedCard(await command('draft', { draft })),
    risuClose: () =>
      serial(async () =>
        apply({ summary: null, cards: cards.map((card) => ({ ...card, active: false })) }),
      ),
    risuUpdateFields: (fields) => save('fields', { fields }),
    risuUpdateLorebook: (name, entries) => save('lore', { name, entries }),
    risuAssetThumb: async (assetId) => {
      const data = await asset('thumb', assetId);
      return typeof data === 'string' ? data : null;
    },
    risuAssetFull: async (assetId) => {
      const data = await asset('full', assetId);
      return data && typeof data !== 'string' ? data : null;
    },
    risuAddAssetsDialog: async () => {
      const target = selected;
      const files = await pick(images, true);
      if (!files.length) return null;
      if (files.length > 32 || files.reduce((sum, file) => sum + file.size, 0) > 128 * 1024 * 1024)
        throw new Error('이미지는 한 번에 32개, 총 128MB까지 추가할 수 있습니다.');
      const tokens = [];
      for (const file of files) tokens.push(await upload(file));
      if (target !== selected) return null;
      return edit('add', { tokens }, target);
    },
    risuReplacePortraitDialog: async () => {
      const target = selected;
      const [file] = await pick(images, false);
      if (!file) return null;
      const token = await upload(file);
      if (target !== selected) return null;
      return edit('portrait', { token }, target);
    },
    risuSetAssetPortrait: (assetId) => edit('icon', { assetId }),
    risuRenameAsset: (assetId, name) => edit('rename-asset', { assetId, name }),
    risuDeleteAssets: (ids) => edit('delete-assets', { ids }),
    risuPackScenes: async (requestData) => {
      const result = await command('pack', { request: requestData }, selected);
      return { ...result.pack!, summary: selectedCard(result) };
    },
    risuExport: async (format) => {
      const { download: file } = await command('export', { format }, selected);
      if (!file) return null;
      download(file.downloadId, file.filename);
      return file.filename;
    },
    onRisuChanged: (listener) => {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    onRisuListChanged: (listener) => {
      lists.add(listener);
      return () => lists.delete(listener);
    },
  };
  return { api, notify, target: () => selected };
}
