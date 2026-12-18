import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EXPORT_PROCESSING } from '../../src/core/model/defaults';
import { insertPngChunks, makeTextChunk, readPngText } from '../../src/core/metadata/PngChunks';
import { isAvif, isWebp, readImageText } from '../../src/core/metadata/WebpMetadata';
import { convertImage, exportImage, imageSize } from '../../electron/services/Images';

async function solidPng(width: number, height: number, alpha = 255): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 4);
  for (let i = 0; i < raw.length; i += 4) {
    raw[i] = 120;
    raw[i + 1] = 160;
    raw[i + 2] = 200;
    raw[i + 3] = alpha;
  }
  return sharp(raw, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
}

describe('exportImage processing', () => {
  it('resizes by max-side without enlarging smaller images', async () => {
    const large = await solidPng(400, 200);
    const resized = await exportImage(large, 'png', 90, {
      ...DEFAULT_EXPORT_PROCESSING,
      resizeMode: 'max-side',
      maxSide: 200,
    });
    expect(await imageSize(resized)).toEqual({ width: 200, height: 100 });

    const small = await solidPng(120, 80);
    const kept = await exportImage(small, 'png', 90, {
      ...DEFAULT_EXPORT_PROCESSING,
      resizeMode: 'max-side',
      maxSide: 200,
    });
    expect(await imageSize(kept)).toEqual({ width: 120, height: 80 });
  });

  it('trims transparent borders with optional padding while leaving opaque images intact', async () => {
    const raw = Buffer.alloc(100 * 100 * 4, 0);
    for (let y = 20; y < 60; y++) {
      for (let x = 30; x < 80; x++) {
        const at = (y * 100 + x) * 4;
        raw[at] = 255;
        raw[at + 1] = 80;
        raw[at + 2] = 40;
        raw[at + 3] = 255;
      }
    }
    const bordered = await sharp(raw, { raw: { width: 100, height: 100, channels: 4 } })
      .png()
      .toBuffer();

    const trimmed = await exportImage(bordered, 'png', 90, {
      ...DEFAULT_EXPORT_PROCESSING,
      trimAlpha: true,
      trimPadding: 4,
    });
    expect(await imageSize(trimmed)).toEqual({ width: 58, height: 48 });

    const opaque = await solidPng(100, 80, 250);
    const unchanged = await exportImage(opaque, 'png', 90, {
      ...DEFAULT_EXPORT_PROCESSING,
      trimAlpha: true,
    });
    expect(await imageSize(unchanged)).toEqual({ width: 100, height: 80 });
  });

  it('strips PNG text chunks and NovelAI stealth alpha while preserving real transparency', async () => {
    const stealth = await solidPng(64, 64, 251);
    const withMeta = Buffer.from(
      insertPngChunks(stealth, [makeTextChunk('Comment', '{"prompt":"secret"}')]),
    );

    const kept = await exportImage(withMeta, 'png', 90, {
      ...DEFAULT_EXPORT_PROCESSING,
      resizeMode: 'max-side',
      maxSide: 64,
      stripMetadata: false,
    });
    expect(readPngText(kept).Comment).toBe('{"prompt":"secret"}');

    const stripped = await exportImage(withMeta, 'png', 90, {
      ...DEFAULT_EXPORT_PROCESSING,
      stripMetadata: true,
    });
    expect(readPngText(stripped)).toEqual({});
    const meta = await sharp(stripped).metadata();
    expect(meta.hasAlpha).toBe(false);

    // 실제 투명 픽셀이 있으면 알파 채널은 유지하되 스텔스 값(251)은 정리한다.
    const raw = Buffer.alloc(16 * 16 * 4, 0);
    for (let y = 4; y < 12; y++) {
      for (let x = 4; x < 12; x++) {
        const at = (y * 16 + x) * 4;
        raw[at] = 200;
        raw[at + 1] = 100;
        raw[at + 2] = 50;
        raw[at + 3] = 251;
      }
    }
    const transparentStealth = await sharp(raw, { raw: { width: 16, height: 16, channels: 4 } })
      .png()
      .toBuffer();
    const cleaned = await exportImage(transparentStealth, 'png', 90, {
      ...DEFAULT_EXPORT_PROCESSING,
      stripMetadata: true,
    });
    const decoded = await sharp(cleaned).ensureAlpha().raw().toBuffer();
    expect(decoded[3]).toBe(0);
    expect(decoded[(4 * 16 + 4) * 4 + 3]).toBe(255);
  });

  it('preserves XMP and EXIF metadata on WebP and AVIF by default and strips when requested', async () => {
    const base = await solidPng(48, 48, 255);
    const withMeta = Buffer.from(
      insertPngChunks(base, [
        makeTextChunk('Software', 'NovelAI'),
        makeTextChunk('Source', 'NovelAI Diffusion V5'),
        makeTextChunk('Description', '1girl, smile'),
        makeTextChunk('Comment', '{"prompt":"1girl, smile","seed":42}'),
      ]),
    );

    const webp = await convertImage(withMeta, 'webp', 85);
    expect(isWebp(webp)).toBe(true);
    expect(readImageText(webp).Comment).toBe('{"prompt":"1girl, smile","seed":42}');
    const webpInfo = await sharp(webp).metadata();
    expect(webpInfo.exif?.toString('latin1')).toContain('NovelAI');
    expect(webpInfo.exif?.toString('utf8')).toContain('1girl, smile');

    const avif = await convertImage(withMeta, 'avif', 80);
    expect(isAvif(avif)).toBe(true);
    expect(readImageText(avif).Comment).toBe('{"prompt":"1girl, smile","seed":42}');
    const avifInfo = await sharp(avif).metadata();
    expect(avifInfo.exif?.toString('latin1')).toContain('NovelAI');
    expect(avifInfo.exif?.toString('utf8')).toContain('1girl, smile');

    const strippedWebp = await exportImage(withMeta, 'webp', 85, {
      ...DEFAULT_EXPORT_PROCESSING,
      stripMetadata: true,
    });
    expect(readImageText(strippedWebp)).toEqual({});
    expect((await sharp(strippedWebp).metadata()).exif).toBeUndefined();

    const strippedAvif = await exportImage(withMeta, 'avif', 80, {
      ...DEFAULT_EXPORT_PROCESSING,
      stripMetadata: true,
    });
    expect(readImageText(strippedAvif)).toEqual({});
    expect((await sharp(strippedAvif).metadata()).exif).toBeUndefined();
  });
});
