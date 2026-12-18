import sharp, { type Exif, type Sharp } from 'sharp';
import type {
  ExportFormat,
  ExportProcessing,
  Rect,
  StorageFormat,
} from '../../src/core/domain/types';
import { borderLineMask, detectBorderLines } from '../../src/core/imaging/BorderLines';
import { DESK_METADATA_KEY } from '../../src/core/metadata/NaiMetadata';
import {
  copyTextChunks,
  insertPngChunks,
  isPng,
  makeITextChunk,
  makeTextChunk,
  readPngText,
} from '../../src/core/metadata/PngChunks';
import { isAvif, isWebp, readImageText, textToXmp } from '../../src/core/metadata/WebpMetadata';

export function integerCrop(rect: Rect, width: number, height: number): Rect {
  const x = Math.max(0, Math.min(width - 1, Math.round(rect.x)));
  const y = Math.max(0, Math.min(height - 1, Math.round(rect.y)));
  const right = Math.max(x + 1, Math.min(width, Math.round(rect.x + rect.width)));
  const bottom = Math.max(y + 1, Math.min(height, Math.round(rect.y + rect.height)));
  return { x, y, width: right - x, height: bottom - y };
}

/** 웹 스트리밍은 `image_format: "webp"`로 받아 최종 그림이 PNG가 아닐 수 있다. 바꾸면 원본 NovelAI 메타데이터는 남지 않는다. */
export async function ensurePng(buffer: Buffer): Promise<Buffer> {
  return isPng(buffer) ? buffer : sharp(buffer).png().toBuffer();
}

export async function imageSize(buffer: Buffer): Promise<{ width: number; height: number }> {
  const meta = await sharp(buffer).metadata();
  if (!meta.width || !meta.height) throw new Error('이미지 크기를 읽을 수 없습니다.');
  return { width: meta.width, height: meta.height };
}

/** 128 이상(화면의 마스크 해석과 같다) */
export async function maskHasGeneratePixels(png: Buffer): Promise<boolean> {
  const red = await sharp(png).extractChannel(0).raw().toBuffer();
  return red.some((value) => value >= 128);
}

function textChunks(extraText: Record<string, string>): Uint8Array[] {
  return Object.entries(extraText).map(([key, value]) => makeITextChunk(key, value));
}

/** NovelAI 텍스트 청크와 앱 메타데이터를 남겨 결과를 다시 끌어 놓으면 설정을 불러올 수 있다. */
export async function cropWithMetadata(
  generated: Buffer,
  rect: Rect,
  extraText: Record<string, string>,
): Promise<{ png: Buffer; crop: Rect; canvas: { width: number; height: number } }> {
  const canvas = await imageSize(generated);
  const crop = integerCrop(rect, canvas.width, canvas.height);
  const cropped = await sharp(generated)
    .extract({ left: crop.x, top: crop.y, width: crop.width, height: crop.height })
    .png()
    .toBuffer();
  const extra = textChunks(extraText);
  let png: Buffer;
  try {
    png = Buffer.from(copyTextChunks(generated, cropped, extra));
  } catch {
    png = cropped;
  }
  return { png, crop, canvas };
}

/** 다시 인코딩하지 않는다. */
export async function withMetadata(
  generated: Buffer,
  extraText: Record<string, string>,
): Promise<{ png: Buffer; width: number; height: number }> {
  const size = await imageSize(generated);
  return { png: Buffer.from(insertPngChunks(generated, textChunks(extraText))), ...size };
}

/** 투명한 곳은 흰색으로 채운다. 0단계는 불투명 입력만 확인했다. */
export async function fitImage(
  buffer: Buffer,
  width: number,
  height: number,
  fit: 'crop' | 'pad',
): Promise<Buffer> {
  return sharp(buffer)
    .rotate()
    .resize({
      width,
      height,
      fit: fit === 'crop' ? 'cover' : 'contain',
      position: fit === 'crop' ? 'north' : 'centre',
      background: '#ffffff',
    })
    .flatten({ background: '#ffffff' })
    .png()
    .toBuffer();
}

/** NovelAI 웹의 캔버스(1024×1536, 1536×1024, 1472×1472) 중 비율이 가장 가까운 것에 검은 여백으로 맞춘다(0단계 확인). */
export async function fitCharacterReference(buffer: Buffer): Promise<Buffer> {
  const rotated = await sharp(buffer).rotate().png().toBuffer();
  const { width, height } = await imageSize(rotated);
  const canvases: Array<[number, number]> = [
    [1024, 1536],
    [1536, 1024],
    [1472, 1472],
  ];
  const ratio = width / height;
  const [canvasWidth, canvasHeight] = canvases.reduce((best, canvas) =>
    Math.abs(Math.log(canvas[0] / canvas[1] / ratio)) <
    Math.abs(Math.log(best[0] / best[1] / ratio))
      ? canvas
      : best,
  );
  return sharp(rotated)
    .resize(canvasWidth, canvasHeight, { fit: 'contain', background: '#000000' })
    .flatten({ background: '#000000' })
    .png()
    .toBuffer();
}

/** NovelAI는 64 배수 크기만 받는다. 원래 이미지는 왼쪽 위에 그대로 남는다. */
export async function padToMultiple(
  buffer: Buffer,
  unit = 64,
): Promise<{ png: Buffer; width: number; height: number; content: Rect }> {
  const rotated = await sharp(buffer).rotate().png().toBuffer();
  const { width, height } = await imageSize(rotated);
  const padded = (side: number) => Math.ceil(side / unit) * unit;
  const png = await sharp(rotated)
    .extend({
      right: padded(width) - width,
      bottom: padded(height) - height,
      background: '#ffffff',
    })
    .flatten({ background: '#ffffff' })
    .png()
    .toBuffer();
  return {
    png,
    width: padded(width),
    height: padded(height),
    content: { x: 0, y: 0, width, height },
  };
}

export async function makeThumbnail(buffer: Buffer, size = 384): Promise<Buffer> {
  return sharp(buffer)
    .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer();
}

/** WebP는 무손실(투명 픽셀의 색까지)이고 텍스트는 XMP로 옮긴다. */
export async function encodeForStorage(
  png: Buffer,
  format: StorageFormat,
): Promise<{ buffer: Buffer; extension: '.png' | '.webp' }> {
  if (format === 'png') return { buffer: png, extension: '.png' };
  const buffer = await sharp(png)
    .webp({ lossless: true, exact: true, effort: 4 })
    .withXmp(textToXmp(readPngText(png)))
    .toBuffer();
  return { buffer, extension: '.webp' };
}

export async function toPngWithText(buffer: Buffer): Promise<Buffer> {
  if (isPng(buffer) || (!isWebp(buffer) && !isAvif(buffer))) return buffer;
  const png = await sharp(buffer).png().toBuffer();
  const chunks = Object.entries(readImageText(buffer)).map(([key, text]) =>
    key === DESK_METADATA_KEY ? makeITextChunk(key, text) : makeTextChunk(key, text),
  );
  return Buffer.from(insertPngChunks(png, chunks));
}

/** EXIF 태그 상한(64KB)을 넘지 않도록 잘라 표준 EXIF(Software·ImageDescription·UserComment)로 옮긴다. */
const EXIF_MAX_CHARS = 24_000;
const trimExif = (value: string) =>
  value.length > EXIF_MAX_CHARS ? value.slice(0, EXIF_MAX_CHARS) : value;

function textToExif(text: Record<string, string>): Exif | undefined {
  const ifd0: Record<string, string> = {};
  const ifd2: Record<string, string> = {};
  if (text.Software) ifd0.Software = trimExif(text.Software);
  if (text.Source) ifd0.Model = trimExif(text.Source);
  if (text.Description) ifd0.ImageDescription = trimExif(text.Description);
  if (text.Comment) ifd2.UserComment = trimExif(text.Comment);
  const exif: Exif = {};
  if (Object.keys(ifd0).length) exif.IFD0 = ifd0;
  if (Object.keys(ifd2).length) exif.IFD2 = ifd2;
  return Object.keys(exif).length ? exif : undefined;
}

function attachLossyMetadata(pipeline: Sharp, meta: Record<string, string> | null): Sharp {
  if (!meta || !Object.keys(meta).length) return pipeline;
  const exif = textToExif(meta);
  const withXmp = pipeline.withXmp(textToXmp(meta));
  return exif ? withXmp.withExif(exif) : withXmp;
}

function alphaBounds(
  data: Buffer,
  width: number,
  height: number,
): { left: number; top: number; width: number; height: number } | null {
  let hasTransparent = false;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha === 0) {
        hasTransparent = true;
      } else {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (!hasTransparent || maxX < minX || maxY < minY) return null;
  if (minX === 0 && minY === 0 && maxX === width - 1 && maxY === height - 1) return null;
  return { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** NovelAI 스텔스 메타데이터는 알파 채널(불투명 이미지의 243~254 값·LSB)에 숨긴다. */
async function scrubStealthAlpha(buffer: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(buffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let hasRealTransparency = false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 240) {
      hasRealTransparency = true;
      break;
    }
  }
  if (!hasRealTransparency) {
    return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .removeAlpha()
      .png()
      .toBuffer();
  }
  const cleaned = Buffer.from(data);
  for (let i = 3; i < cleaned.length; i += 4) {
    const a = cleaned[i];
    cleaned[i] = a >= 250 ? 255 : a & 0xfe;
  }
  return sharp(cleaned, { raw: { width: info.width, height: info.height, channels: 4 } })
    .png()
    .toBuffer();
}

export async function exportImage(
  buffer: Buffer,
  format: ExportFormat,
  quality: number,
  processing?: ExportProcessing,
): Promise<Buffer> {
  const active =
    processing &&
    (processing.resizeMode !== 'none' || processing.trimAlpha || processing.stripMetadata);
  if (!active) return convertImage(buffer, format, quality);

  const savedMeta = !processing.stripMetadata ? readImageText(buffer) : null;
  let current = buffer;

  if (processing.trimAlpha) {
    const { data, info } = await sharp(current)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const bounds = alphaBounds(data, info.width, info.height);
    if (bounds) {
      let trimmed = sharp(current).extract(bounds);
      const pad = Math.max(0, Math.min(64, Math.round(processing.trimPadding)));
      if (pad > 0) {
        trimmed = trimmed.extend({
          top: pad,
          bottom: pad,
          left: pad,
          right: pad,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        });
      }
      current = await trimmed.png().toBuffer();
    }
  }

  if (processing.resizeMode === 'max-side') {
    const side = Math.max(64, Math.round(processing.maxSide));
    current = await sharp(current)
      .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
  } else if (processing.resizeMode === 'exact') {
    current = await sharp(current)
      .resize({
        width: Math.max(64, Math.round(processing.width)),
        height: Math.max(64, Math.round(processing.height)),
        fit: processing.fit === 'cover' ? 'cover' : 'inside',
        position: 'centre',
      })
      .png()
      .toBuffer();
  }

  if (processing.stripMetadata) current = await scrubStealthAlpha(current);

  if (format === 'png') {
    const png = await sharp(current).png().toBuffer();
    if (!savedMeta || !Object.keys(savedMeta).length) return png;
    const chunks = Object.entries(savedMeta).map(([key, text]) =>
      key === DESK_METADATA_KEY ? makeITextChunk(key, text) : makeTextChunk(key, text),
    );
    return Buffer.from(insertPngChunks(png, chunks));
  }
  if (format === 'webp')
    return attachLossyMetadata(sharp(current).webp({ quality }), savedMeta).toBuffer();
  return attachLossyMetadata(sharp(current).avif({ quality }), savedMeta).toBuffer();
}

export async function convertImage(
  buffer: Buffer,
  format: ExportFormat,
  quality: number,
): Promise<Buffer> {
  // 메타데이터 보존을 위해 원본 바이트(PNG)나 XMP·EXIF(WebP·AVIF)를 함께 쓴다.
  if (format === 'png') return toPngWithText(buffer);
  const meta = readImageText(buffer);
  const pipeline = sharp(buffer);
  if (format === 'webp') return attachLossyMetadata(pipeline.webp({ quality }), meta).toBuffer();
  return attachLossyMetadata(pipeline.avif({ quality }), meta).toBuffer();
}

export function formatFromExtension(filePath: string): ExportFormat {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.webp')) return 'webp';
  if (lower.endsWith('.avif')) return 'avif';
  return 'png';
}

/** `area`는 64 배수 여백을 뺀 결과 영역. 선이 없으면 undefined. 마스크(화면과 같은 흰·검정)는 `base`에 더한다. */
export async function findBorderLineMask(
  png: Buffer,
  area: Rect,
  marginPx: number,
  base?: Buffer,
): Promise<{ mask: Buffer; lines: number } | undefined> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const lines = detectBorderLines(
    { width, height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) },
    area,
  );
  if (!lines.length) return undefined;
  const mask = borderLineMask(
    width,
    height,
    area,
    lines,
    Math.min(32, Math.max(0, Math.round(marginPx))),
  );
  if (base) {
    const red = await sharp(base).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
    if (red.info.width !== width || red.info.height !== height)
      throw new Error('마스크 크기가 이미지와 다릅니다. 마스크를 다시 칠하십시오.');
    for (let pixel = 0; pixel < mask.length; pixel += 1)
      if (red.data[pixel] >= 128) mask[pixel] = 1;
  }
  const rgba = Buffer.alloc(width * height * 4, 255);
  for (let pixel = 0; pixel < mask.length; pixel += 1)
    if (!mask[pixel]) rgba.fill(0, pixel * 4, pixel * 4 + 3);
  return {
    mask: await sharp(rgba, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer(),
    lines: lines.length,
  };
}
