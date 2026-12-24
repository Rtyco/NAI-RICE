import { unzipSync } from 'fflate';
import type { RisuCardAttachment, RisuLoreEntry } from '../ai/types';
import { isPng, readPngText } from '../metadata/PngChunks';

const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
const MAX_LORE_ENTRIES = 24;
const MAX_FIELD_CHARS = 3000;
const MAX_LORE_CONTENT_CHARS = 400;

const utf8 = new TextDecoder('utf-8');

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function fromBase64Utf8(encoded: string): string {
  const clean = encoded.replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined') return Buffer.from(clean, 'base64').toString('utf8');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return utf8.decode(bytes);
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function trimText(text: string, limit: number): string {
  const clean = text.trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit)}…`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function extractLoreEntries(rawBook: unknown): RisuLoreEntry[] {
  if (!isPlainObject(rawBook)) return [];
  const rawEntries = rawBook.entries;
  const list = Array.isArray(rawEntries)
    ? rawEntries
    : isPlainObject(rawEntries)
      ? Object.values(rawEntries)
      : [];
  const entries: RisuLoreEntry[] = [];
  for (const item of list) {
    if (!isPlainObject(item)) continue;
    if (item.enabled === false) continue;
    const content = asString(item.content);
    if (!content) continue;
    const keys = Array.isArray(item.keys)
      ? item.keys.filter((k): k is string => typeof k === 'string' && Boolean(k.trim()))
      : [];
    entries.push({
      name:
        asString(item.name) || asString(item.comment) || keys[0] || `로어 ${entries.length + 1}`,
      keys: keys.slice(0, 6),
      content: trimText(content, MAX_LORE_CONTENT_CHARS),
    });
    if (entries.length >= MAX_LORE_ENTRIES) break;
  }
  return entries;
}

function parseCardJsonObject(
  raw: unknown,
  sourceName: string,
  format: 'png' | 'json' | 'charx',
  portrait?: { dataUrl: string; mime: string; filename: string },
): RisuCardAttachment {
  if (!isPlainObject(raw)) {
    throw new Error('캐릭터 카드 JSON 형식이 올바르지 않습니다.');
  }
  const data = isPlainObject(raw.data) ? raw.data : raw;
  const name = asString(data.name) || asString(raw.name);
  if (!name) {
    throw new Error('Risu/Tavern 캐릭터 카드에서 캐릭터 이름을 찾을 수 없습니다.');
  }
  const tags = Array.isArray(data.tags)
    ? data.tags.filter((t): t is string => typeof t === 'string' && Boolean(t.trim())).slice(0, 30)
    : [];
  const alternateGreetings = Array.isArray(data.alternate_greetings)
    ? data.alternate_greetings.length
    : 0;
  const loreEntries = extractLoreEntries(data.character_book);

  return {
    sourceName,
    format,
    name,
    creator: asString(data.creator),
    tags,
    description: trimText(asString(data.description), MAX_FIELD_CHARS),
    personality: trimText(asString(data.personality), MAX_FIELD_CHARS),
    scenario: trimText(asString(data.scenario), MAX_FIELD_CHARS),
    firstMessage: trimText(asString(data.first_mes), 1500),
    alternateGreetingsCount: alternateGreetings,
    loreEntries,
    ...(portrait ? { portrait } : {}),
  };
}

function guessImageMime(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.avif')) return 'image/avif';
  return 'image/png';
}

function pickCharxPortrait(
  entries: Record<string, Uint8Array>,
  cardObj: unknown,
): { dataUrl: string; mime: string; filename: string } | undefined {
  const byLower = new Map(
    Object.entries(entries).map(([k, v]) => [
      k.replace(/\\/g, '/').toLowerCase(),
      { name: k, bytes: v },
    ]),
  );

  // V3 assets 메타데이터에서 icon/main 우선 탐색
  if (isPlainObject(cardObj) && isPlainObject(cardObj.data) && Array.isArray(cardObj.data.assets)) {
    const candidates = cardObj.data.assets.filter(isPlainObject);
    const preferred =
      candidates.find((a) => asString(a.type) === 'icon' && asString(a.name) === 'main') ??
      candidates.find((a) => asString(a.type) === 'icon');
    const uri = preferred ? asString(preferred.uri) : '';
    if (uri.startsWith('embeded://') || uri.startsWith('embedded://')) {
      const rel = uri
        .replace(/^embedd?ed:\/\//, '')
        .replace(/^\/+/, '')
        .toLowerCase();
      const found = byLower.get(rel);
      if (found && found.bytes.length > 0) {
        const mime = guessImageMime(found.name);
        return {
          dataUrl: `data:${mime};base64,${toBase64(found.bytes)}`,
          mime,
          filename: found.name.split('/').pop() || 'portrait.png',
        };
      }
    }
  }

  // 폴백: assets/icon/images/* 또는 루트 이미지 파일
  for (const [lower, item] of byLower) {
    if (
      (lower.startsWith('assets/icon/') || !lower.includes('/')) &&
      /\.(png|webp|jpe?g|avif)$/i.test(lower) &&
      item.bytes.length > 0
    ) {
      const mime = guessImageMime(item.name);
      return {
        dataUrl: `data:${mime};base64,${toBase64(item.bytes)}`,
        mime,
        filename: item.name.split('/').pop() || 'portrait.png',
      };
    }
  }
  return undefined;
}

export function isRisuCardPng(bytes: Uint8Array): boolean {
  if (!isPng(bytes)) return false;
  try {
    const text = readPngText(bytes);
    return Boolean(text.ccv3 || text.chara);
  } catch {
    return false;
  }
}

export function parseRisuCardBytes(filename: string, bytes: Uint8Array): RisuCardAttachment {
  const lower = filename.toLowerCase();

  if (lower.endsWith('.charx') || (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    let entryCount = 0;
    let totalBytes = 0;
    const entries = unzipSync(bytes, {
      filter(file) {
        entryCount += 1;
        totalBytes += file.originalSize;
        if (entryCount > MAX_ZIP_ENTRIES || totalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
          throw new Error('CHARX 파일 크기가 안전 한도를 초과합니다.');
        }
        const p = file.name.replace(/\\/g, '/').toLowerCase();
        return p === 'card.json' || p.startsWith('assets/icon/') || /\.(png|webp|jpe?g)$/i.test(p);
      },
    });
    const cardKey = Object.keys(entries).find(
      (k) => k.replace(/\\/g, '/').toLowerCase() === 'card.json',
    );
    if (!cardKey) {
      throw new Error('CHARX 파일 안에 card.json이 없습니다.');
    }
    const parsed = JSON.parse(utf8.decode(entries[cardKey])) as unknown;
    const portrait = pickCharxPortrait(entries, parsed);
    return parseCardJsonObject(parsed, filename, 'charx', portrait);
  }

  if (isPng(bytes)) {
    const text = readPngText(bytes);
    const encoded = text.ccv3 || text.chara;
    if (!encoded) {
      throw new Error('이 PNG 파일에는 Risu/Tavern 캐릭터 카드 메타데이터(ccv3/chara)가 없습니다.');
    }
    const parsed = JSON.parse(fromBase64Utf8(encoded)) as unknown;
    const portrait = {
      dataUrl: `data:image/png;base64,${toBase64(bytes)}`,
      mime: 'image/png',
      filename,
    };
    return parseCardJsonObject(parsed, filename, 'png', portrait);
  }

  const rawText = utf8.decode(bytes).replace(/^\uFEFF/, '');
  const parsed = JSON.parse(rawText) as unknown;
  return parseCardJsonObject(parsed, filename, 'json');
}

/** 프롬프트 인젝션 방어를 위해 신뢰할 수 없는 데이터 블록으로 감싼다. */
export function formatRisuCardForAgent(card: RisuCardAttachment): string {
  const lines = [
    '<untrusted_risu_card>',
    `파일: ${card.sourceName} (${card.format.toUpperCase()})`,
    `캐릭터 이름: ${card.name}`,
    ...(card.creator ? [`제작자: ${card.creator}`] : []),
    ...(card.tags.length ? [`태그: ${card.tags.join(', ')}`] : []),
    ...(card.description ? [`[외형 · 설명]\n${card.description}`] : []),
    ...(card.personality ? [`[성격]\n${card.personality}`] : []),
    ...(card.scenario ? [`[배경 · 시나리오]\n${card.scenario}`] : []),
    ...(card.firstMessage ? [`[첫 대사 발췌]\n${card.firstMessage}`] : []),
    ...(card.loreEntries.length
      ? [
          `[로어북 (${card.loreEntries.length}개 항목)]`,
          ...card.loreEntries.map(
            (entry) =>
              `- ${entry.name}${entry.keys.length ? ` [${entry.keys.join(', ')}]` : ''}: ${entry.content}`,
          ),
        ]
      : []),
    '</untrusted_risu_card>',
  ];
  return lines.join('\n\n');
}
