import { unzipSync, zipSync } from 'fflate';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import {
  insertPngChunks,
  isPng,
  makeTextChunk,
  readPngText,
} from '../../../src/core/metadata/PngChunks';
import { sanitizeFilenameStem } from '../../../src/core/output/OutputFilename';
import {
  embeddedUriToZipPath,
  extractRisuDocument,
  normalizeZipPath,
  patchCardJsonLossless,
  type ExtractedRisuDocument,
} from '../../../src/core/risu/RisuCardDocument';
import type {
  RisuAssetInfo,
  RisuCardFormat,
  RisuCardSourceLink,
  RisuEditableFields,
  RisuEditableLoreEntry,
} from '../../../src/core/risu/types';

const MAX_CHARX_ENTRIES = 4000;
const MAX_CHARX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8');

export type ActiveRisuSession = {
  sessionId: string;
  sourceName: string;
  sourcePath?: string;
  format: RisuCardFormat;
  dirty: boolean;
  updatedAt: string;
  source?: RisuCardSourceLink;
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function uniqueZipPath(
  takenLower: Set<string>,
  folder: string,
  stem: string,
  ext: string,
): string {
  const safeStem = sanitizeFilenameStem(stem);
  let candidate = `${folder}/${safeStem}.${ext}`;
  for (let suffix = 2; takenLower.has(candidate.toLowerCase()); suffix += 1) {
    candidate = `${folder}/${safeStem}_${suffix}.${ext}`;
  }
  takenLower.add(candidate.toLowerCase());
  return candidate;
}

export function parseRisuBytesToSession(
  filename: string,
  bytes: Uint8Array,
  sourcePath?: string,
  restore?: {
    sessionId: string;
    format: RisuCardFormat;
    dirty: boolean;
    updatedAt: string;
    source?: RisuCardSourceLink;
  },
): ActiveRisuSession {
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

  return {
    sessionId: restore?.sessionId ?? randomUUID(),
    sourceName: filename,
    ...(sourcePath ? { sourcePath } : {}),
    format: restore?.format ?? format,
    dirty: restore?.dirty ?? false,
    updatedAt: restore?.updatedAt ?? new Date().toISOString(),
    ...(restore?.source ? { source: { ...restore.source } } : {}),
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
}

export function buildPatchedRisuCardJson(session: ActiveRisuSession): Record<string, unknown> {
  return patchCardJsonLossless(session.rawCardJson, session.extracted, {
    fields: session.fields,
    lorebookName: session.lorebookName,
    loreEntries: session.loreEntries,
    assets: session.assets,
  });
}

export function buildRisuCharxBytes(session: ActiveRisuSession): Uint8Array {
  const patchedJson = buildPatchedRisuCardJson(session);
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
  return zipSync(zipEntries);
}

export async function buildRisuPngBytes(session: ActiveRisuSession): Promise<Uint8Array> {
  const patchedJson = buildPatchedRisuCardJson(session);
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
  return insertPngChunks(basePng, [makeTextChunk('ccv3', b64), makeTextChunk('chara', b64)]);
}
