import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import { writeAppIcons } from '../../scripts/appIcons';

it('builds browser and install icons from the Windows app icon at the published paths', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nai-rice-icons-'));
  try {
    const source = 'build/icon.png';
    await writeAppIcons(source, dir);
    const html = await readFile('index.html', 'utf8');
    const manifest = JSON.parse(await readFile('public/manifest.webmanifest', 'utf8'));
    const icons = [
      ['favicon.png', 32, 'icon'],
      ['apple-touch-icon.png', 180, 'apple-touch-icon'],
      ['icon-192.png', 192, 'any'],
      ['icon-512.png', 512, 'any'],
      ['maskable-512.png', 512, 'maskable'],
    ] as const;
    for (const [file, size, purpose] of icons) {
      const src = `/app-icons/${file}`;
      const sizes = `${size}x${size}`;
      const icon = sharp(path.join(dir, file));
      const meta = await icon.metadata();
      expect(meta).toMatchObject({ width: size, height: size, format: 'png' });
      if (purpose === 'icon' || purpose === 'apple-touch-icon') {
        expect(html).toMatch(new RegExp(`<link rel="${purpose}"[^>]*href="${src}"`));
      } else {
        expect(manifest.icons).toContainEqual({ src, sizes, type: 'image/png', purpose });
      }
      if (purpose === 'maskable' || purpose === 'apple-touch-icon') {
        expect(meta.hasAlpha).toBe(false);
      } else {
        const expected = await sharp(source).resize(size, size).raw().toBuffer();
        expect((await icon.raw().toBuffer()).equals(expected)).toBe(true);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
