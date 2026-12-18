import { isPng, readPngText } from './PngChunks';

/** WebP·AVIF에는 PNG 텍스트 청크가 없어 텍스트(NovelAI Comment 등과 앱 메타데이터)를 JSON으로 XMP에 넣는다. */
const NAMESPACE = 'https://github.com/Rtyco/NAI-RICE/ns/png-text/1.0/';
const OPEN = '<nairice:pngText>';
const CLOSE = '</nairice:pngText>';
const XMP_START = new TextEncoder().encode('<x:xmpmeta');
const XMP_END = new TextEncoder().encode('</x:xmpmeta>');

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let i = from; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

export function isWebp(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && asciiAt(bytes, 0, 4) === 'RIFF' && asciiAt(bytes, 8, 4) === 'WEBP';
}

export function isAvif(bytes: Uint8Array): boolean {
  if (bytes.length < 16 || asciiAt(bytes, 4, 4) !== 'ftyp') return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxEnd = Math.min(bytes.length, Math.max(16, view.getUint32(0, false)));
  const major = asciiAt(bytes, 8, 4);
  if (major === 'avif' || major === 'avis') return true;
  for (let offset = 16; offset + 4 <= boxEnd; offset += 4) {
    const brand = asciiAt(bytes, offset, 4);
    if (brand === 'avif' || brand === 'avis') return true;
  }
  return false;
}

/** UTF-8. 없으면 undefined. */
export function readWebpXmp(bytes: Uint8Array): string | undefined {
  if (!isWebp(bytes)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = asciiAt(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + size > bytes.length) return undefined;
    if (type === 'XMP ') return new TextDecoder().decode(bytes.subarray(start, start + size));
    // RIFF: 홀수 크기는 1바이트를 채운다.
    offset = start + size + (size % 2);
  }
  return undefined;
}

/** AVIF(ISO BMFF) 안에 들어 있는 비압축 XMP 패킷을 읽는다. */
export function readAvifXmp(bytes: Uint8Array): string | undefined {
  if (!isAvif(bytes)) return undefined;
  const start = indexOfBytes(bytes, XMP_START);
  if (start < 0) return undefined;
  const end = indexOfBytes(bytes, XMP_END, start + XMP_START.length);
  if (end < 0) return undefined;
  return new TextDecoder().decode(bytes.subarray(start, end + XMP_END.length));
}

const escapeXml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const unescapeXml = (text: string) =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

export function textToXmp(text: Record<string, string>): string {
  return [
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    `<rdf:Description rdf:about="" xmlns:nairice="${NAMESPACE}">`,
    `${OPEN}${escapeXml(JSON.stringify(text))}${CLOSE}`,
    '</rdf:Description>',
    '</rdf:RDF>',
    '</x:xmpmeta>',
  ].join('');
}

export function xmpToText(xmp: string): Record<string, string> | undefined {
  const start = xmp.indexOf(OPEN);
  const end = xmp.indexOf(CLOSE, start);
  if (start < 0 || end < 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(unescapeXml(xmp.slice(start + OPEN.length, end)));
    if (!parsed || typeof parsed !== 'object') return undefined;
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return undefined;
  }
}

export function readImageText(bytes: Uint8Array): Record<string, string> {
  if (isPng(bytes)) return readPngText(bytes);
  const xmp = isWebp(bytes) ? readWebpXmp(bytes) : isAvif(bytes) ? readAvifXmp(bytes) : undefined;
  return (xmp && xmpToText(xmp)) || {};
}
