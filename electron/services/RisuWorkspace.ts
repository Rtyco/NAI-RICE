import { unzipSync, zipSync } from 'fflate';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { RisuCardAttachment } from '../../src/core/ai/types';
import type { ExportFormat, ExportProcessing } from '../../src/core/domain/types';
import {
  insertPngChunks,
  isPng,
  makeTextChunk,
  readPngText,
} from '../../src/core/metadata/PngChunks';
import { sanitizeFilenameStem } from '../../src/core/output/OutputFilename';
import {
  createBlankCardJson,
  embeddedUriToZipPath,
  extractRisuDocument,
  extFromPath,
  isImageExt,
  mimeFromExt,
  normalizeZipPath,
  patchCardJsonLossless,
  toRisuCardAttachment,
  type ExtractedRisuDocument,
} from '../../src/core/risu/RisuCardDocument';
import type {
  RisuAssetInfo,
  RisuCardFormat,
  RisuCardSummary,
  RisuEditableFields,
  RisuEditableLoreEntry,
} from '../../src/core/risu/types';
import { atomicWrite } from './fsUtils';
import { exportImage } from './Images';
import type { ExportSource, FileDialogs } from './ports';

const MAX_CHARX_ENTRIES = 4000;
const MAX_CHARX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;

export type RisuPackScenesRequest = {
  projectId: string;
  items: Array<{ generationId: string; assetName: string }>;
  format: ExportFormat;
  quality: number;
  processing?: ExportProcessing;
  conflictMode: 'replace' | 'rename';
  setFirstAsPortrait?: boolean;
};

export type RisuPackScenesResult = {
  summary: RisuCardSummary;
  addedCount: number;
  replacedCount: number;
  assetNames: string[];
};

type ActiveRisuSession = {
  sessionId: string;
  sourceName: string;
  sourcePath?: string;
  format: RisuCardFormat;
  dirty: boolean;
  rawCardJson: Record<string, unknown>;
  extracted: ExtractedRisuDocument;
  fields: RisuEditableFields;
  lorebookName: string;
  loreEntries: RisuEditableLoreEntry[];
  assets: RisuAssetInfo[];
  portraitAssetId?: string;
  /** 원본 ZIP 내 모든 엔트리(미인식 파일·모듈 등 무손실 보존) */
  originalZipEntries: Map<string, Uint8Array>;
  /** 현재 활성 에셋 ID -> 바이트 */
  assetBytes: Map<string, Uint8Array>;
  /** 삭제된 원본 에셋 ZIP 경로(내보내기 시 제외) */
  removedZipPaths: Set<string>;
  thumbCache: Map<string, string>;
};

const utf8 = new TextDecoder('utf-8');

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function uniqueZipPath(takenLower: Set<string>, folder: string, stem: string, ext: string): string {
  const safeStem = sanitizeFilenameStem(stem);
  let candidate = `${folder}/${safeStem}.${ext}`;
  for (let suffix = 2; takenLower.has(candidate.toLowerCase()); suffix += 1) {
    candidate = `${folder}/${safeStem}_${suffix}.${ext}`;
  }
  takenLower.add(candidate.toLowerCase());
  return candidate;
}

export class RisuWorkspace {
  private session?: ActiveRisuSession;

  constructor(
    private readonly library: ExportSource,
    private readonly dialog: FileDialogs,
    private readonly onChanged?: (summary: RisuCardSummary | null) => void,
  ) {}

  private toSummary(session: ActiveRisuSession): RisuCardSummary {
    return {
      sessionId: session.sessionId,
      sourceName: session.sourceName,
      ...(session.sourcePath ? { sourcePath: session.sourcePath } : {}),
      format: session.format,
      dirty: session.dirty,
      fields: structuredClone(session.fields),
      lorebookName: session.lorebookName,
      loreEntries: structuredClone(session.loreEntries),
      assets: structuredClone(session.assets),
      ...(session.portraitAssetId ? { portraitAssetId: session.portraitAssetId } : {}),
      preservedExtras: { ...session.extracted.preservedExtras },
    };
  }

  private emit(): void {
    this.onChanged?.(this.getSummary());
  }

  private requireSession(): ActiveRisuSession {
    if (!this.session) throw new Error('열려 있는 Risu 카드가 없습니다.');
    return this.session;
  }

  getSummary(): RisuCardSummary | null {
    return this.session ? this.toSummary(this.session) : null;
  }

  close(): void {
    this.session = undefined;
    this.emit();
  }

  createNew(name = '새 Risu 캐릭터'): RisuCardSummary {
    const rawCardJson = createBlankCardJson(name.trim() || '새 Risu 캐릭터');
    const extracted = extractRisuDocument(rawCardJson);
    this.session = {
      sessionId: randomUUID(),
      sourceName: `${sanitizeFilenameStem(extracted.fields.name)}.charx`,
      format: 'new',
      dirty: false,
      rawCardJson,
      extracted,
      fields: structuredClone(extracted.fields),
      lorebookName: extracted.lorebookName,
      loreEntries: structuredClone(extracted.loreEntries),
      assets: [],
      originalZipEntries: new Map(),
      assetBytes: new Map(),
      removedZipPaths: new Set(),
      thumbCache: new Map(),
    };
    this.emit();
    return this.toSummary(this.session);
  }

  createFromDraft(draft: {
    name: string;
    fields?: Partial<RisuEditableFields>;
    lorebookName?: string;
    loreEntries?: Array<{
      name: string;
      keys?: string[];
      content: string;
      enabled?: boolean;
      constant?: boolean;
    }>;
  }): RisuCardSummary {
    const cleanName = draft.name.trim() || draft.fields?.name?.trim() || '새 Risu 캐릭터';
    this.createNew(cleanName);
    const session = this.requireSession();
    if (draft.fields) {
      session.fields = {
        ...session.fields,
        ...structuredClone(draft.fields),
        name: draft.fields.name?.trim() || cleanName,
      };
    }
    if (draft.lorebookName?.trim()) {
      session.lorebookName = draft.lorebookName.trim();
    }
    if (draft.loreEntries?.length) {
      session.loreEntries = draft.loreEntries.map((entry, idx) => ({
        uid: `draft:${idx}:${randomUUID()}`,
        name: entry.name.trim() || `항목 ${idx + 1}`,
        keys: entry.keys?.length ? [...entry.keys] : entry.name.trim() ? [entry.name.trim()] : [],
        content: entry.content,
        enabled: entry.enabled !== false,
        constant: entry.constant === true,
        insertionOrder: (idx + 1) * 10,
      }));
    }
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  async openFromDialog(): Promise<RisuCardSummary | null> {
    const picked = await this.dialog.showOpenDialog({
      title: 'Risu 캐릭터 카드 열기',
      properties: ['openFile'],
      filters: [
        { name: 'Risu 캐릭터 카드 (.charx · .png · .json)', extensions: ['charx', 'png', 'json'] },
      ],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    return this.openFromPath(picked.filePaths[0]);
  }

  async openFromPath(filePath: string): Promise<RisuCardSummary> {
    const bytes = new Uint8Array(await fs.readFile(filePath));
    return this.openFromBytes(path.basename(filePath), bytes, filePath);
  }

  openFromBytes(filename: string, bytes: Uint8Array, sourcePath?: string): RisuCardSummary {
    const lower = filename.toLowerCase();
    const originalZipEntries = new Map<string, Uint8Array>();
    const assetBytes = new Map<string, Uint8Array>();
    let rawCardJson: Record<string, unknown>;
    let format: RisuCardFormat;
    const zipEntrySizes = new Map<string, number>();

    if (lower.endsWith('.charx') || (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b)) {
      let count = 0;
      let totalSize = 0;
      const entries = unzipSync(bytes, {
        filter(file) {
          count += 1;
          totalSize += file.originalSize;
          if (count > MAX_CHARX_ENTRIES || totalSize > MAX_CHARX_UNCOMPRESSED_BYTES) {
            throw new Error('CHARX 아카이브 크기가 허용 한도(512MB / 4,000개)를 초과합니다.');
          }
          return true;
        },
      });
      let cardBytes: Uint8Array | undefined;
      for (const [entryName, data] of Object.entries(entries)) {
        if (!entryName || entryName.endsWith('/')) continue;
        const clean = normalizeZipPath(entryName);
        originalZipEntries.set(clean, data);
        zipEntrySizes.set(clean, data.length);
        if (clean.toLowerCase() === 'card.json') cardBytes = data;
      }
      if (!cardBytes) throw new Error('CHARX 파일 안에 card.json이 없습니다.');
      const parsed = JSON.parse(utf8.decode(cardBytes).replace(/^\uFEFF/, '')) as unknown;
      if (!isPlainObject(parsed)) throw new Error('card.json 형식이 올바르지 않습니다.');
      rawCardJson = parsed;
      format = 'charx';
    } else if (isPng(bytes)) {
      const text = readPngText(bytes);
      const encoded = text.ccv3 || text.chara;
      if (!encoded) {
        throw new Error('이 PNG에는 Risu/Tavern 캐릭터 카드 메타데이터(ccv3/chara)가 없습니다.');
      }
      const parsed = JSON.parse(
        Buffer.from(encoded.replace(/\s+/g, ''), 'base64').toString('utf8'),
      ) as unknown;
      if (!isPlainObject(parsed)) throw new Error('캐릭터 카드 JSON 형식이 올바르지 않습니다.');
      rawCardJson = parsed;
      format = 'png';
      // PNG 카드 자체를 대표 아이콘 에셋으로 보관해 .charx/.png 어디로든 무손실 내보내기 가능하게 한다.
      const portraitZipPath = 'assets/icon/images/main.png';
      originalZipEntries.set(portraitZipPath, bytes);
      zipEntrySizes.set(portraitZipPath, bytes.length);
    } else {
      const parsed = JSON.parse(utf8.decode(bytes).replace(/^\uFEFF/, '')) as unknown;
      if (!isPlainObject(parsed)) throw new Error('캐릭터 카드 JSON 형식이 올바르지 않습니다.');
      rawCardJson = parsed;
      format = 'json';
    }

    const extracted = extractRisuDocument(rawCardJson, zipEntrySizes);
    const zipByLower = new Map<string, Uint8Array>();
    for (const [zipPath, data] of originalZipEntries) {
      zipByLower.set(zipPath.toLowerCase(), data);
    }

    const assets = structuredClone(extracted.assets);
    for (const asset of assets) {
      const key = (asset.zipPath ?? embeddedUriToZipPath(asset.uri) ?? '').toLowerCase();
      const found = key ? zipByLower.get(key) : undefined;
      if (found) assetBytes.set(asset.id, found);
    }

    // PNG 카드인데 card.json에 icon 에셋이 없었다면 PNG 자체를 main 아이콘으로 연결한다.
    let portraitAssetId = extracted.portraitAssetId;
    if (format === 'png' && !portraitAssetId) {
      const pngBytes = originalZipEntries.get('assets/icon/images/main.png');
      if (pngBytes) {
        const mainAsset: RisuAssetInfo = {
          id: 'asset-main-png',
          name: 'main',
          type: 'icon',
          ext: 'png',
          uri: 'embeded://assets/icon/images/main.png',
          zipPath: 'assets/icon/images/main.png',
          isImage: true,
          byteSize: pngBytes.length,
          source: 'original',
        };
        assets.unshift(mainAsset);
        assetBytes.set(mainAsset.id, pngBytes);
        portraitAssetId = mainAsset.id;
      }
    }

    this.session = {
      sessionId: randomUUID(),
      sourceName: filename,
      ...(sourcePath ? { sourcePath } : {}),
      format,
      dirty: false,
      rawCardJson,
      extracted,
      fields: structuredClone(extracted.fields),
      lorebookName: extracted.lorebookName,
      loreEntries: structuredClone(extracted.loreEntries),
      assets,
      portraitAssetId,
      originalZipEntries,
      assetBytes,
      removedZipPaths: new Set(),
      thumbCache: new Map(),
    };
    this.emit();
    return this.toSummary(this.session);
  }

  updateFields(fields: RisuEditableFields): RisuCardSummary {
    const session = this.requireSession();
    session.fields = structuredClone(fields);
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  updateLorebook(lorebookName: string, loreEntries: RisuEditableLoreEntry[]): RisuCardSummary {
    const session = this.requireSession();
    session.lorebookName = lorebookName;
    session.loreEntries = structuredClone(loreEntries);
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  /** 에이전트 도구용 부분 패치 (기존 값을 보존하면서 요청된 필드/로어만 갱신) */
  patchFromAgent(patch: {
    fields?: Partial<RisuEditableFields>;
    upsertLoreEntries?: Array<{
      name: string;
      keys?: string[];
      content: string;
      enabled?: boolean;
      constant?: boolean;
    }>;
  }): { summary: RisuCardSummary; changes: string[] } {
    const session = this.requireSession();
    const changes: string[] = [];
    if (patch.fields) {
      const f = patch.fields;
      if (f.name !== undefined) {
        session.fields.name = f.name;
        changes.push('이름');
      }
      if (f.creator !== undefined) {
        session.fields.creator = f.creator;
        changes.push('제작자');
      }
      if (f.tags !== undefined) {
        session.fields.tags = [...f.tags];
        changes.push('태그');
      }
      if (f.description !== undefined) {
        session.fields.description = f.description;
        changes.push('외형·설명');
      }
      if (f.personality !== undefined) {
        session.fields.personality = f.personality;
        changes.push('성격');
      }
      if (f.scenario !== undefined) {
        session.fields.scenario = f.scenario;
        changes.push('시나리오');
      }
      if (f.firstMessage !== undefined) {
        session.fields.firstMessage = f.firstMessage;
        changes.push('첫 대사');
      }
      if (f.systemPrompt !== undefined) {
        session.fields.systemPrompt = f.systemPrompt;
        changes.push('시스템 프롬프트');
      }
      if (f.creatorNotes !== undefined) {
        session.fields.creatorNotes = f.creatorNotes;
        changes.push('제작자 메모');
      }
    }
    if (patch.upsertLoreEntries?.length) {
      for (const incoming of patch.upsertLoreEntries) {
        const existing = session.loreEntries.find(
          (entry) => entry.name.toLowerCase() === incoming.name.trim().toLowerCase(),
        );
        if (existing) {
          existing.content = incoming.content;
          if (incoming.keys) existing.keys = [...incoming.keys];
          if (incoming.enabled !== undefined) existing.enabled = incoming.enabled;
          if (incoming.constant !== undefined) existing.constant = incoming.constant;
        } else {
          session.loreEntries.push({
            uid: `new:${randomUUID()}`,
            name: incoming.name.trim(),
            keys: incoming.keys ? [...incoming.keys] : [incoming.name.trim()],
            content: incoming.content,
            enabled: incoming.enabled ?? true,
            constant: incoming.constant ?? false,
            insertionOrder: (session.loreEntries.length + 1) * 10,
          });
        }
      }
      changes.push(`로어북 ${patch.upsertLoreEntries.length}개 항목`);
    }
    session.dirty = true;
    this.emit();
    return { summary: this.toSummary(session), changes };
  }

  async getAssetThumbnail(assetId: string): Promise<string | null> {
    const session = this.requireSession();
    const cached = session.thumbCache.get(assetId);
    if (cached) return cached;
    const bytes = session.assetBytes.get(assetId);
    if (!bytes) return null;
    try {
      const thumb = await sharp(Buffer.from(bytes))
        .resize({ width: 240, height: 240, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 75 })
        .toBuffer();
      const dataUrl = `data:image/webp;base64,${thumb.toString('base64')}`;
      session.thumbCache.set(assetId, dataUrl);
      return dataUrl;
    } catch {
      const asset = session.assets.find((item) => item.id === assetId);
      const mime = mimeFromExt(asset?.ext ?? 'png');
      return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
    }
  }

  getAssetFullDataUrl(
    assetId: string,
  ): { dataUrl: string; filename: string; name: string; mime: string } | null {
    const session = this.requireSession();
    const asset = session.assets.find((item) => item.id === assetId);
    const bytes = session.assetBytes.get(assetId);
    if (!asset || !bytes) return null;
    const mime = mimeFromExt(asset.ext);
    return {
      dataUrl: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`,
      filename: `${sanitizeFilenameStem(asset.name)}.${asset.ext}`,
      name: asset.name,
      mime,
    };
  }

  getAgentAttachment(): RisuCardAttachment | undefined {
    if (!this.session) return undefined;
    const summary = this.toSummary(this.session);
    const portrait = summary.portraitAssetId
      ? (this.getAssetFullDataUrl(summary.portraitAssetId) ?? undefined)
      : undefined;
    return toRisuCardAttachment(summary, portrait);
  }

  private takenZipPaths(session: ActiveRisuSession): Set<string> {
    const set = new Set<string>(['card.json']);
    for (const p of session.originalZipEntries.keys()) {
      if (!session.removedZipPaths.has(p.toLowerCase())) set.add(p.toLowerCase());
    }
    for (const asset of session.assets) {
      if (asset.zipPath) set.add(asset.zipPath.toLowerCase());
    }
    return set;
  }

  async addAssetsFromDialog(): Promise<RisuCardSummary | null> {
    const session = this.requireSession();
    const picked = await this.dialog.showOpenDialog({
      title: '카드 에셋 이미지 추가',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '이미지', extensions: ['png', 'webp', 'avif', 'jpg', 'jpeg', 'gif'] }],
    });
    if (picked.canceled || !picked.filePaths.length) return null;

    const taken = this.takenZipPaths(session);
    for (const filePath of picked.filePaths) {
      const bytes = new Uint8Array(await fs.readFile(filePath));
      const ext = extFromPath(filePath);
      if (!isImageExt(ext)) continue;
      const stem = path.basename(filePath, path.extname(filePath));
      const zipPath = uniqueZipPath(taken, 'assets/other/images', stem, ext);
      const id = `asset-add-${randomUUID()}`;
      session.assets.push({
        id,
        name: stem,
        type: 'x-risu-asset',
        ext,
        uri: `embeded://${zipPath}`,
        zipPath,
        isImage: true,
        byteSize: bytes.length,
        source: 'added',
      });
      session.assetBytes.set(id, bytes);
    }
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  async addAssetFromBuffer(input: {
    buffer: Buffer;
    assetName: string;
    format?: ExportFormat;
    quality?: number;
    conflictMode?: 'replace' | 'rename';
    setAsPortrait?: boolean;
  }): Promise<{
    summary: RisuCardSummary;
    assetId: string;
    assetName: string;
    format: ExportFormat;
    byteSize: number;
    replaced: boolean;
    isPortrait: boolean;
  }> {
    const session = this.requireSession();
    const format: ExportFormat = input.format ?? 'webp';
    const quality = input.quality ?? 90;
    const conflictMode = input.conflictMode ?? 'replace';
    const converted = new Uint8Array(await exportImage(input.buffer, format, quality));
    const cleanName = sanitizeFilenameStem(input.assetName);
    const taken = this.takenZipPaths(session);

    if (input.setAsPortrait) {
      this.setPortraitBytes(converted, format);
    }

    const existing = session.assets.find(
      (asset) => asset.type !== 'icon' && asset.name.toLowerCase() === cleanName.toLowerCase(),
    );
    if (existing && conflictMode === 'replace') {
      if (existing.zipPath) session.removedZipPaths.add(existing.zipPath.toLowerCase());
      const nextPath = uniqueZipPath(taken, 'assets/other/images', cleanName, format);
      session.removedZipPaths.delete(nextPath.toLowerCase());
      existing.ext = format;
      existing.zipPath = nextPath;
      existing.uri = `embeded://${nextPath}`;
      existing.isImage = true;
      existing.byteSize = converted.length;
      existing.source = 'replaced';
      session.assetBytes.set(existing.id, converted);
      session.thumbCache.delete(existing.id);
      session.dirty = true;
      this.emit();
      return {
        summary: this.toSummary(session),
        assetId: existing.id,
        assetName: existing.name,
        format,
        byteSize: converted.length,
        replaced: true,
        isPortrait: Boolean(input.setAsPortrait),
      };
    }

    const existingNames = new Set(session.assets.map((item) => item.name.toLowerCase()));
    let finalName = cleanName;
    for (let suffix = 2; existingNames.has(finalName.toLowerCase()); suffix += 1) {
      finalName = `${cleanName}_${suffix}`;
    }
    const zipPath = uniqueZipPath(taken, 'assets/other/images', finalName, format);
    const id = `asset-ext-${randomUUID()}`;
    session.assets.push({
      id,
      name: finalName,
      type: 'x-risu-asset',
      ext: format,
      uri: `embeded://${zipPath}`,
      zipPath,
      isImage: true,
      byteSize: converted.length,
      source: 'added',
    });
    session.assetBytes.set(id, converted);
    session.dirty = true;
    this.emit();
    return {
      summary: this.toSummary(session),
      assetId: id,
      assetName: finalName,
      format,
      byteSize: converted.length,
      replaced: false,
      isPortrait: Boolean(input.setAsPortrait),
    };
  }

  async replacePortraitFromDialog(): Promise<RisuCardSummary | null> {
    this.requireSession();
    const picked = await this.dialog.showOpenDialog({
      title: '대표 초상화 이미지 선택',
      properties: ['openFile'],
      filters: [{ name: '이미지', extensions: ['png', 'webp', 'avif', 'jpg', 'jpeg'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const filePath = picked.filePaths[0];
    const bytes = new Uint8Array(await fs.readFile(filePath));
    const ext = extFromPath(filePath);
    return this.setPortraitBytes(bytes, ext);
  }

  private setPortraitBytes(bytes: Uint8Array, ext: string): RisuCardSummary {
    const session = this.requireSession();
    const existing = session.portraitAssetId
      ? session.assets.find((item) => item.id === session.portraitAssetId)
      : session.assets.find((item) => item.type === 'icon' && item.name === 'main');

    if (existing) {
      if (existing.zipPath) session.removedZipPaths.add(existing.zipPath.toLowerCase());
      const nextPath = `assets/icon/images/main.${ext}`;
      session.removedZipPaths.delete(nextPath.toLowerCase());
      existing.ext = ext;
      existing.zipPath = nextPath;
      existing.uri = `embeded://${nextPath}`;
      existing.isImage = true;
      existing.byteSize = bytes.length;
      existing.source = 'replaced';
      session.assetBytes.set(existing.id, bytes);
      session.thumbCache.delete(existing.id);
      session.portraitAssetId = existing.id;
    } else {
      const nextPath = `assets/icon/images/main.${ext}`;
      const id = `asset-portrait-${randomUUID()}`;
      session.assets.unshift({
        id,
        name: 'main',
        type: 'icon',
        ext,
        uri: `embeded://${nextPath}`,
        zipPath: nextPath,
        isImage: true,
        byteSize: bytes.length,
        source: 'added',
      });
      session.assetBytes.set(id, bytes);
      session.portraitAssetId = id;
    }
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  setAssetAsPortrait(assetId: string): RisuCardSummary {
    const session = this.requireSession();
    const asset = session.assets.find((item) => item.id === assetId);
    const bytes = session.assetBytes.get(assetId);
    if (!asset || !bytes || !asset.isImage) {
      throw new Error('초상화로 지정할 이미지 에셋을 찾을 수 없습니다.');
    }
    return this.setPortraitBytes(bytes, asset.ext);
  }

  renameAsset(assetId: string, rawName: string): RisuCardSummary {
    const session = this.requireSession();
    const name = rawName.trim();
    if (!name) throw new Error('에셋 이름을 입력하십시오.');
    const asset = session.assets.find((item) => item.id === assetId);
    if (!asset) throw new Error('에셋을 찾을 수 없습니다.');
    asset.name = name;
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  deleteAssets(assetIds: string[]): RisuCardSummary {
    const session = this.requireSession();
    const targets = new Set(assetIds);
    const kept: RisuAssetInfo[] = [];
    for (const asset of session.assets) {
      if (targets.has(asset.id)) {
        if (asset.zipPath) session.removedZipPaths.add(asset.zipPath.toLowerCase());
        session.assetBytes.delete(asset.id);
        session.thumbCache.delete(asset.id);
        if (session.portraitAssetId === asset.id) session.portraitAssetId = undefined;
      } else {
        kept.push(asset);
      }
    }
    session.assets = kept;
    if (!session.portraitAssetId) {
      session.portraitAssetId =
        session.assets.find((item) => item.type === 'icon' && item.isImage)?.id ??
        session.assets.find((item) => item.isImage)?.id;
    }
    session.dirty = true;
    this.emit();
    return this.toSummary(session);
  }

  async packProjectScenes(request: RisuPackScenesRequest): Promise<RisuPackScenesResult> {
    const session = this.requireSession();
    if (!request.items.length) throw new Error('카드에 담을 이미지가 없습니다.');
    const records = await this.library.listGenerations(request.projectId);
    const byId = new Map(records.map((record) => [record.id, record]));
    const taken = this.takenZipPaths(session);
    const existingNames = new Set(session.assets.map((item) => item.name.toLowerCase()));

    let addedCount = 0;
    let replacedCount = 0;
    const assetNames: string[] = [];

    for (let i = 0; i < request.items.length; i += 1) {
      const item = request.items[i];
      const record = byId.get(item.generationId);
      if (!record) continue;
      const source = await fs.readFile(
        await this.library.resolveProjectReal(request.projectId, record.file),
      );
      const converted = new Uint8Array(
        await exportImage(source, request.format, request.quality, request.processing),
      );
      const cleanName = sanitizeFilenameStem(item.assetName);

      if (i === 0 && request.setFirstAsPortrait && !session.portraitAssetId) {
        this.setPortraitBytes(converted, request.format);
      }

      const existing = session.assets.find(
        (asset) => asset.type !== 'icon' && asset.name.toLowerCase() === cleanName.toLowerCase(),
      );
      if (existing && request.conflictMode === 'replace') {
        if (existing.zipPath) session.removedZipPaths.add(existing.zipPath.toLowerCase());
        const nextPath = uniqueZipPath(taken, 'assets/other/images', cleanName, request.format);
        session.removedZipPaths.delete(nextPath.toLowerCase());
        existing.ext = request.format;
        existing.zipPath = nextPath;
        existing.uri = `embeded://${nextPath}`;
        existing.isImage = true;
        existing.byteSize = converted.length;
        existing.source = 'replaced';
        session.assetBytes.set(existing.id, converted);
        session.thumbCache.delete(existing.id);
        replacedCount += 1;
        assetNames.push(existing.name);
        continue;
      }

      let finalName = cleanName;
      for (let suffix = 2; existingNames.has(finalName.toLowerCase()); suffix += 1) {
        finalName = `${cleanName}_${suffix}`;
      }
      existingNames.add(finalName.toLowerCase());
      const zipPath = uniqueZipPath(taken, 'assets/other/images', finalName, request.format);
      const id = `asset-scene-${randomUUID()}`;
      session.assets.push({
        id,
        name: finalName,
        type: 'x-risu-asset',
        ext: request.format,
        uri: `embeded://${zipPath}`,
        zipPath,
        isImage: true,
        byteSize: converted.length,
        source: 'added',
      });
      session.assetBytes.set(id, converted);
      addedCount += 1;
      assetNames.push(finalName);
    }

    session.dirty = true;
    this.emit();
    return {
      summary: this.toSummary(session),
      addedCount,
      replacedCount,
      assetNames,
    };
  }

  private buildPatchedCardJson(session: ActiveRisuSession): Record<string, unknown> {
    return patchCardJsonLossless(session.rawCardJson, session.extracted, {
      fields: session.fields,
      lorebookName: session.lorebookName,
      loreEntries: session.loreEntries,
      assets: session.assets,
    });
  }

  async exportCard(targetFormat: 'charx' | 'png' | 'json'): Promise<string | null> {
    const session = this.requireSession();
    const exportsDir = path.join(this.library.root, 'exports');
    await fs.mkdir(exportsDir, { recursive: true });
    const stem = sanitizeFilenameStem(session.fields.name || 'risu-character');
    const filterMap = {
      charx: { title: 'Risu CHARX 카드 저장', ext: 'charx', label: 'Risu CHARX' },
      png: { title: 'Risu PNG 카드 저장', ext: 'png', label: 'PNG 캐릭터 카드' },
      json: { title: 'Risu JSON 카드 저장', ext: 'json', label: 'JSON 캐릭터 카드' },
    }[targetFormat];

    const picked = await this.dialog.showSaveDialog({
      title: filterMap.title,
      defaultPath: path.join(exportsDir, `${stem}.${filterMap.ext}`),
      filters: [{ name: filterMap.label, extensions: [filterMap.ext] }],
    });
    if (picked.canceled || !picked.filePath) return null;

    const patchedJson = this.buildPatchedCardJson(session);

    if (targetFormat === 'json') {
      await atomicWrite(picked.filePath, `${JSON.stringify(patchedJson, null, 2)}\n`);
      session.dirty = false;
      this.emit();
      return picked.filePath;
    }

    if (targetFormat === 'png') {
      const portraitBytes = session.portraitAssetId
        ? session.assetBytes.get(session.portraitAssetId)
        : undefined;
      const basePng = portraitBytes
        ? new Uint8Array(await sharp(Buffer.from(portraitBytes)).png().toBuffer())
        : new Uint8Array(
            await sharp({
              create: {
                width: 512,
                height: 512,
                channels: 4,
                background: { r: 30, g: 34, b: 44, alpha: 1 },
              },
            })
              .png()
              .toBuffer(),
          );
      const b64 = Buffer.from(JSON.stringify(patchedJson), 'utf8').toString('base64');
      const withChunks = insertPngChunks(basePng, [
        makeTextChunk('ccv3', b64),
        makeTextChunk('chara', b64),
      ]);
      await atomicWrite(picked.filePath, withChunks);
      session.dirty = false;
      this.emit();
      return picked.filePath;
    }

    // CHARX 무손실 패키징: 삭제되지 않은 원본 파일 전부 + 현재 에셋 + 새 card.json
    const zipEntries: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
    for (const [entryPath, data] of session.originalZipEntries) {
      const lower = entryPath.toLowerCase();
      if (lower === 'card.json' || session.removedZipPaths.has(lower)) continue;
      zipEntries[entryPath] = [data, { level: 0 }];
    }
    for (const asset of session.assets) {
      if (!asset.zipPath) continue;
      const bytes = session.assetBytes.get(asset.id);
      if (bytes) zipEntries[asset.zipPath] = [bytes, { level: 0 }];
    }
    zipEntries['card.json'] = [
      Buffer.from(`${JSON.stringify(patchedJson, null, 2)}\n`, 'utf8'),
      { level: 6 },
    ];

    await atomicWrite(picked.filePath, zipSync(zipEntries));
    session.dirty = false;
    this.emit();
    return picked.filePath;
  }
}
