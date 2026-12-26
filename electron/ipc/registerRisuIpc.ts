import { ipcMain } from 'electron';
import { z } from 'zod';
import { exportQualitySchema, exportRequestSchema } from '../../src/core/validation/schemas';
import type { RisuWorkspace } from '../services/RisuWorkspace';

const risuFieldsSchema = z.object({
  name: z.string(),
  nickname: z.string().default(''),
  creator: z.string(),
  characterVersion: z.string(),
  tags: z.array(z.string()),
  description: z.string(),
  personality: z.string(),
  scenario: z.string(),
  firstMessage: z.string(),
  alternateGreetings: z.array(z.string()),
  exampleMessage: z.string().default(''),
  systemPrompt: z.string(),
  postHistoryInstructions: z.string(),
  creatorNotes: z.string(),
  additionalText: z.string().default(''),
  depthPromptDepth: z.number().int().min(0).max(1000).default(0),
  depthPromptText: z.string().default(''),
  backgroundHTML: z.string().default(''),
  defaultVariables: z.string().default(''),
  customModuleToggle: z.string().default(''),
});

const risuLoreEntrySchema = z.object({
  uid: z.string().min(1),
  name: z.string(),
  keys: z.array(z.string()),
  secondaryKeys: z.array(z.string()).default([]),
  content: z.string(),
  enabled: z.boolean(),
  constant: z.boolean(),
  selective: z.boolean().default(false),
  useRegex: z.boolean().default(false),
  insertionOrder: z.number(),
  activationPercent: z.number().min(0).max(100).optional(),
});

const risuPackScenesSchema = z.object({
  projectId: z.string().min(1),
  items: z
    .array(
      z.object({
        generationId: z.string().min(1),
        assetName: z.string().min(1),
      }),
    )
    .min(1),
  format: z.enum(['png', 'webp', 'avif']),
  quality: exportQualitySchema,
  processing: exportRequestSchema.shape.processing,
  conflictMode: z.enum(['replace', 'rename']),
  setFirstAsPortrait: z.boolean().optional(),
});

const risuCardDraftSchema = z.object({
  name: z.string(),
  fields: risuFieldsSchema.partial().optional(),
  lorebookName: z.string().optional(),
  loreEntries: z
    .array(
      z.object({
        name: z.string(),
        keys: z.array(z.string()).optional(),
        content: z.string(),
        enabled: z.boolean().optional(),
        constant: z.boolean().optional(),
      }),
    )
    .optional(),
  source: z
    .object({
      characterId: z.string().min(1).optional(),
      folder: z.string().min(1).optional(),
      projectId: z.string().min(1).optional(),
    })
    .optional(),
});

export function registerRisuIpc(risu: RisuWorkspace): void {
  ipcMain.handle('risu:summary', () => risu.getSummary());
  ipcMain.handle('risu:list-cards', () => risu.listCards());
  ipcMain.handle('risu:select-card', (_event, id: unknown) =>
    risu.selectCard(z.string().min(1).parse(id)),
  );
  ipcMain.handle('risu:delete-card', (_event, id: unknown) =>
    risu.deleteCard(z.string().min(1).parse(id)),
  );
  ipcMain.handle('risu:rename-card', (_event, id: unknown, name: unknown) =>
    risu.renameCard(z.string().min(1).parse(id), z.string().min(1).parse(name)),
  );
  ipcMain.handle('risu:duplicate-card', (_event, id: unknown) =>
    risu.duplicateCard(z.string().min(1).parse(id)),
  );
  ipcMain.handle(
    'risu:reorder-cards',
    (_event, ids: unknown, grabbedId: unknown, targetId: unknown, keepFolder?: unknown) =>
      risu.reorderCards(
        z.array(z.string().min(1)).min(1).parse(ids),
        z.string().min(1).parse(grabbedId),
        z.string().min(1).parse(targetId),
        z.boolean().optional().parse(keepFolder),
      ),
  );
  ipcMain.handle('risu:set-cards-folder', (_event, ids: unknown, folder?: unknown) =>
    risu.setCardsFolder(
      z.array(z.string().min(1)).min(1).parse(ids),
      z.string().optional().parse(folder),
    ),
  );
  ipcMain.handle('risu:group-cards-folder', (_event, ids: unknown, name: unknown) =>
    risu.groupCardsIntoFolder(
      z.array(z.string().min(1)).min(1).parse(ids),
      z.string().min(1).parse(name),
    ),
  );
  ipcMain.handle('risu:move-cards-folder', (_event, ids: unknown, name: unknown) =>
    risu.moveCardsIntoFolder(
      z.array(z.string().min(1)).min(1).parse(ids),
      z.string().min(1).parse(name),
    ),
  );
  ipcMain.handle('risu:rename-card-folder', (_event, from: unknown, to: unknown) =>
    risu.renameCardFolder(z.string().min(1).parse(from), z.string().min(1).parse(to)),
  );
  ipcMain.handle('risu:ungroup-card-folder', (_event, name: unknown) =>
    risu.ungroupCardFolder(z.string().min(1).parse(name)),
  );
  ipcMain.handle('risu:restore-card-layout', (_event, layout: unknown) =>
    risu.restoreCardLayout(
      z
        .array(
          z.object({
            id: z.string().min(1),
            folder: z.string().optional(),
          }),
        )
        .parse(layout),
    ),
  );
  ipcMain.handle('risu:open-dialog', () => risu.openFromDialog());
  ipcMain.handle('risu:open-path', (_event, filePath: unknown) =>
    risu.openFromPath(z.string().min(1).parse(filePath)),
  );
  ipcMain.handle('risu:open-bytes', (_event, filename: unknown, bytes: unknown) => {
    const data =
      bytes instanceof Uint8Array
        ? bytes
        : ArrayBuffer.isView(bytes)
          ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
          : null;
    if (!data) throw new Error('올바른 파일 데이터가 아닙니다.');
    return risu.openFromBytes(z.string().min(1).parse(filename), data);
  });
  ipcMain.handle('risu:create-new', (_event, name?: unknown) =>
    risu.createNew(z.string().optional().parse(name)),
  );
  ipcMain.handle('risu:create-from-draft', (_event, draft: unknown) =>
    risu.createFromDraft(risuCardDraftSchema.parse(draft)),
  );
  ipcMain.handle('risu:close', () => {
    risu.close();
  });
  ipcMain.handle('risu:update-fields', (_event, fields: unknown) =>
    risu.updateFields(risuFieldsSchema.parse(fields)),
  );
  ipcMain.handle('risu:update-lorebook', (_event, lorebookName: unknown, loreEntries: unknown) =>
    risu.updateLorebook(
      z.string().parse(lorebookName),
      z.array(risuLoreEntrySchema).parse(loreEntries),
    ),
  );
  ipcMain.handle('risu:asset-thumb', (_event, assetId: unknown) =>
    risu.getAssetThumbnail(z.string().min(1).parse(assetId)),
  );
  ipcMain.handle('risu:asset-full', (_event, assetId: unknown) =>
    risu.getAssetFullDataUrl(z.string().min(1).parse(assetId)),
  );
  ipcMain.handle('risu:add-assets-dialog', () => risu.addAssetsFromDialog());
  ipcMain.handle('risu:replace-portrait-dialog', () => risu.replacePortraitFromDialog());
  ipcMain.handle('risu:set-asset-portrait', (_event, assetId: unknown) =>
    risu.setAssetAsPortrait(z.string().min(1).parse(assetId)),
  );
  ipcMain.handle('risu:rename-asset', (_event, assetId: unknown, name: unknown) =>
    risu.renameAsset(z.string().min(1).parse(assetId), z.string().min(1).parse(name)),
  );
  ipcMain.handle('risu:delete-assets', (_event, assetIds: unknown) =>
    risu.deleteAssets(z.array(z.string().min(1)).parse(assetIds)),
  );
  ipcMain.handle('risu:pack-scenes', (_event, request: unknown) =>
    risu.packProjectScenes(risuPackScenesSchema.parse(request)),
  );
  ipcMain.handle('risu:export', (_event, format: unknown) =>
    risu.exportCard(z.enum(['charx', 'png', 'json']).parse(format)),
  );
}
