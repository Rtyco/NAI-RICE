import { z } from 'zod';
import { KeyedMutex } from '../../electron/services/fsUtils';
import type { RisuWorkspace } from '../../electron/services/RisuWorkspace';
import { sanitizeFilenameStem } from '../core/output/OutputFilename';
import { extFromPath, isImageExt } from '../core/risu/RisuCardDocument';
import {
  risuFieldsSchema,
  risuLoreEntrySchema,
  risuCardDraftSchema,
  risuPackScenesSchema,
} from '../core/risu/schemas';
import type { RisuCardSummary } from '../core/risu/types';
import type { CardResult, CardTarget } from '../shared/webRisu';
import type { TransferStore } from './TransferStore';

const text = z.string().min(1);
const ids = z.array(text).min(1);
export const targetSchema = z.object({ id: text, revision: text });
const MAX_BYTES = 128 * 1024 * 1024;

// Asset IDs are regenerated when an evicted CHARX is reopened.
function mapAssets(summary: RisuCardSummary) {
  const mapping = new Map<string, string>();
  const assets = summary.assets.map((asset) => {
    let suffix = 0;
    let id = `asset:${asset.uri}`;
    while (mapping.has(id)) id = `asset:${++suffix}:${asset.uri}`;
    mapping.set(id, asset.id);
    return { ...asset, id };
  });
  const portraitAssetId = assets.find(
    (_, i) => summary.assets[i].id === summary.portraitAssetId,
  )?.id;
  return { summary: { ...summary, assets, portraitAssetId }, mapping };
}

export class WebRisu {
  private readonly mutex = new KeyedMutex();
  constructor(
    private readonly workspace: RisuWorkspace,
    private readonly transfers: TransferStore,
    private readonly changed: (event: { clientId?: string; id?: string }) => void,
  ) {}

  list(id?: string) {
    return this.workspace.listCards().map((card) => ({ ...card, active: card.id === id }));
  }

  private matches(target: CardTarget) {
    return this.list().some((item) => item.id === target.id && item.updatedAt === target.revision);
  }

  async run<T>(target: CardTarget | undefined, write: boolean, action: () => Promise<T>) {
    return this.mutex.run('cards', async () => {
      if (target) {
        if (!this.matches(target)) throw new Error('카드가 변경되었습니다. 다시 확인하십시오.');
        await this.workspace.selectCard(target.id);
      }
      const result = await action();
      if (write) {
        const id = this.workspace.getSummary()?.sessionId;
        const revision = this.list().find((card) => card.id === id)?.updatedAt;
        if (id && revision && (!target || revision !== target.revision)) {
          await this.publish(id);
          if (target) target.revision = revision;
        }
      }
      return result;
    });
  }

  private async publish(id?: string, clientId?: string) {
    await this.workspace.flush();
    this.changed({ id, clientId });
  }

  private async readImage(token: string, limit: number) {
    const file = await this.transfers.consumeUpload(token, limit);
    if (!isImageExt(extFromPath(file.name))) throw new Error('지원하지 않는 이미지 형식입니다.');
    return file;
  }

  handle(body: Record<string, unknown>): Promise<CardResult> {
    return this.mutex.run('cards', async () => {
      const ws = this.workspace;
      const op = text.parse(body.op);
      const clientId = text.parse(body.clientId);
      const target = targetSchema.optional().parse(body.target);
      let active = z.string().optional().parse(body.active);
      const result: Partial<CardResult> = {};
      const finish = async (): Promise<CardResult> => {
        const cards = this.list(active);
        const summary =
          active && cards.some((c) => c.active)
            ? mapAssets(await ws.selectCard(active)).summary
            : null;
        return { cards, summary, ...result };
      };
      if (op === 'select') {
        active = text.parse(body.id);
        return finish();
      }
      if (target && !this.matches(target)) {
        result.conflict = true;
        return finish();
      }
      let changedId = target?.id;
      switch (op) {
        case 'create':
          active = ws.createNew(z.string().optional().parse(body.name)).sessionId;
          break;
        case 'draft':
          active = ws.createFromDraft(risuCardDraftSchema.parse(body.draft)).sessionId;
          break;
        case 'open': {
          const file = await this.transfers.consumeUpload(text.parse(body.token), MAX_BYTES);
          active = ws.openFromBytes(file.name, file.bytes).sessionId;
          break;
        }
        case 'reorder':
          ws.reorderCards(
            ids.parse(body.ids),
            text.parse(body.grabbed),
            text.parse(body.to),
            z.boolean().optional().parse(body.keep),
          );
          break;
        case 'folder':
          ws.setCardsFolder(ids.parse(body.ids), text.optional().parse(body.name));
          break;
        case 'group':
          ws.groupCardsIntoFolder(ids.parse(body.ids), text.parse(body.name));
          break;
        case 'move':
          ws.moveCardsIntoFolder(ids.parse(body.ids), text.parse(body.name));
          break;
        case 'rename-folder':
          ws.renameCardFolder(text.parse(body.from), text.parse(body.to));
          break;
        case 'ungroup':
          ws.ungroupCardFolder(text.parse(body.name));
          break;
        case 'restore':
          ws.restoreCardLayout(
            z.array(z.object({ id: text, folder: z.string().optional() })).parse(body.layout),
          );
          break;
        default: {
          if (!target) throw new Error('카드를 선택하십시오.');
          const selected = await ws.selectCard(target.id);
          const { mapping } = mapAssets(selected);
          const asset = (value: unknown) => {
            const id = mapping.get(text.parse(value));
            if (!id) throw new Error('에셋을 찾을 수 없습니다.');
            return id;
          };
          switch (op) {
            case 'delete':
              await ws.deleteCard(target.id);
              if (active === target.id) active = undefined;
              break;
            case 'rename':
              await ws.renameCard(target.id, text.parse(body.name));
              break;
            case 'duplicate':
              active = (await ws.duplicateCard(target.id)).summary.sessionId;
              changedId = active;
              break;
            case 'fields':
              ws.updateFields(risuFieldsSchema.parse(body.fields));
              break;
            case 'lore':
              ws.updateLorebook(
                z.string().parse(body.name),
                z.array(risuLoreEntrySchema).parse(body.entries),
              );
              break;
            case 'thumb':
            case 'full': {
              const id = asset(body.assetId);
              return {
                cards: [],
                summary: null,
                asset: op === 'thumb' ? await ws.getAssetThumbnail(id) : ws.getAssetFullDataUrl(id),
              };
            }
            case 'add': {
              const files = [];
              let remaining = MAX_BYTES;
              for (const token of ids.max(32).parse(body.tokens)) {
                const file = await this.readImage(token, remaining);
                remaining -= file.bytes.length;
                files.push(file);
              }
              ws.addAssetFiles(files);
              break;
            }
            case 'portrait': {
              const file = await this.readImage(text.parse(body.token), MAX_BYTES);
              ws.setPortraitBytes(file.bytes, extFromPath(file.name));
              break;
            }
            case 'icon':
              ws.setAssetAsPortrait(asset(body.assetId));
              break;
            case 'rename-asset':
              ws.renameAsset(asset(body.assetId), text.parse(body.name));
              break;
            case 'delete-assets':
              ws.deleteAssets(ids.parse(body.ids).map(asset));
              break;
            case 'pack': {
              const { addedCount, replacedCount, assetNames } = await ws.packProjectScenes(
                risuPackScenesSchema.parse(body.request),
              );
              result.pack = { addedCount, replacedCount, assetNames };
              break;
            }
            case 'export': {
              const format = z.enum(['charx', 'png', 'json']).parse(body.format);
              const stem = sanitizeFilenameStem(selected.fields.name || 'risu-character');
              const bytes = await ws.buildCardBytes(format);
              result.download = await this.transfers.registerDownloadBuffer(
                stem + '.' + format,
                'application/octet-stream',
                bytes,
              );
              ws.markExported();
              break;
            }
            default:
              throw new Error('지원하지 않는 카드 작업입니다.');
          }
        }
      }
      await this.publish(changedId ?? active, clientId);
      return finish();
    });
  }
}
