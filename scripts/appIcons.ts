import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import type { Plugin } from 'vite';

export async function writeAppIcons(source: string, output: string): Promise<void> {
  await mkdir(output, { recursive: true });
  const icon = sharp(source);
  const { dominant: background } = await icon.stats();
  const resized = (size: number) => icon.clone().resize(size, size);
  // Extend the gradient from inside the rounded corners so OS masks don't reveal a second frame.
  const opaque = (size: number, padding = 0) => {
    const inset = Math.ceil(size * 0.025);
    const width = size - inset * 2;
    const edge = padding + inset;
    return resized(size)
      .extract({ left: inset, top: inset, width, height: width })
      .flatten({ background })
      .extend({ top: edge, bottom: edge, left: edge, right: edge, extendWith: 'copy' });
  };
  await Promise.all([
    resized(32).toFile(path.join(output, 'favicon.png')),
    opaque(180).toFile(path.join(output, 'apple-touch-icon.png')),
    resized(192).toFile(path.join(output, 'icon-192.png')),
    resized(512).toFile(path.join(output, 'icon-512.png')),
    // Keep the tips inside Android's centered safe circle (80% of the icon width).
    opaque(400, 56).toFile(path.join(output, 'maskable-512.png')),
  ]);
}

export function appIcons(): Plugin {
  const source = path.resolve('build/icon.png');
  const generate = () => writeAppIcons(source, path.resolve('public/app-icons'));
  return {
    name: 'app-icons',
    config: generate,
    async handleHotUpdate({ file }) {
      if (path.resolve(file) === source) await generate();
    },
  };
}
