import type { RisuCardAttachment } from '../ai/types';
import { sanitizeFilenameStem } from '../output/OutputFilename';
import type {
  RisuAssetInfo,
  RisuCardSummary,
  RisuEditableFields,
  RisuEditableLoreEntry,
  RisuPreservedExtras,
} from './types';

const IMAGE_EXTS = new Set(['png', 'webp', 'avif', 'jpg', 'jpeg', 'gif']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

export function isImageExt(ext: string): boolean {
  return IMAGE_EXTS.has(ext.trim().toLowerCase().replace(/^\./, ''));
}

export function extFromPath(filePath: string): string {
  const clean = filePath.split(/[?#]/)[0] ?? '';
  const dot = clean.lastIndexOf('.');
  if (dot < 0) return 'png';
  return clean.slice(dot + 1).toLowerCase() || 'png';
}

export function mimeFromExt(ext: string): string {
  const clean = ext.toLowerCase().replace(/^\./, '');
  if (clean === 'webp') return 'image/webp';
  if (clean === 'avif') return 'image/avif';
  if (clean === 'jpg' || clean === 'jpeg') return 'image/jpeg';
  if (clean === 'gif') return 'image/gif';
  return 'image/png';
}

export function normalizeZipPath(raw: string): string {
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.startsWith('/')) {
    throw new Error(`안전하지 않은 ZIP 내부 경로입니다: ${raw}`);
  }
  return normalized;
}

export function embeddedUriToZipPath(uri: string): string | undefined {
  if (!/^embedd?ed:\/\//i.test(uri)) return undefined;
  const rel = uri.replace(/^embedd?ed:\/\//i, '').replace(/^\/+/, '');
  if (!rel || rel.includes('..')) return undefined;
  return rel.replace(/\\/g, '/');
}

export function createBlankCardJson(name = '새 Risu 캐릭터'): Record<string, unknown> {
  return {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name,
      nickname: '',
      description: '',
      personality: '',
      scenario: '',
      first_mes: '',
      mes_example: '',
      creator_notes: '',
      system_prompt: '',
      post_history_instructions: '',
      alternate_greetings: [],
      tags: [],
      creator: '',
      character_version: '1.0',
      extensions: {},
      character_book: {
        name: `${name} 로어북`,
        entries: [],
      },
      assets: [],
    },
  };
}

export type ExtractedRisuDocument = {
  fields: RisuEditableFields;
  lorebookName: string;
  loreEntries: RisuEditableLoreEntry[];
  /** uid -> 원본 character_book entry 객체 (미인식 필드 무손실 보존용) */
  originalLoreMap: Map<string, Record<string, unknown>>;
  loreWasObjectMap: boolean;
  assets: RisuAssetInfo[];
  portraitAssetId?: string;
  preservedExtras: RisuPreservedExtras;
};

export function extractRisuDocument(
  rawCardJson: Record<string, unknown>,
  zipEntrySizes: ReadonlyMap<string, number> = new Map(),
): ExtractedRisuDocument {
  const data = isPlainObject(rawCardJson.data) ? rawCardJson.data : rawCardJson;
  const rawExtensions = isPlainObject(data.extensions) ? data.extensions : undefined;
  const rawRisuai = isPlainObject(rawExtensions?.risuai) ? rawExtensions.risuai : undefined;
  const rawDepthPrompt = isPlainObject(rawExtensions?.depth_prompt)
    ? rawExtensions.depth_prompt
    : undefined;

  const fields: RisuEditableFields = {
    name: asString(data.name) || asString(rawCardJson.name),
    nickname: asString(data.nickname),
    creator: asString(data.creator),
    characterVersion: asString(data.character_version),
    tags: asStringArray(data.tags),
    description: asString(data.description),
    personality: asString(data.personality),
    scenario: asString(data.scenario),
    firstMessage: asString(data.first_mes) || asString(rawCardJson.first_mes),
    alternateGreetings: asStringArray(data.alternate_greetings),
    exampleMessage: asString(data.mes_example),
    systemPrompt: asString(data.system_prompt),
    postHistoryInstructions: asString(data.post_history_instructions),
    creatorNotes: asString(data.creator_notes),
    additionalText: asString(rawRisuai?.additionalText),
    depthPromptDepth:
      typeof rawDepthPrompt?.depth === 'number' && Number.isFinite(rawDepthPrompt.depth)
        ? rawDepthPrompt.depth
        : 0,
    depthPromptText: asString(rawDepthPrompt?.prompt),
    backgroundHTML: asString(rawRisuai?.backgroundHTML),
    defaultVariables: asString(rawRisuai?.defaultVariables),
    customModuleToggle: typeof rawRisuai?.toggles === 'string' ? rawRisuai.toggles : '',
  };

  const book = isPlainObject(data.character_book) ? data.character_book : undefined;
  const lorebookName = asString(book?.name);
  const rawEntries = book?.entries;
  const loreWasObjectMap = isPlainObject(rawEntries);
  const entryPairs: Array<[string, Record<string, unknown>]> = Array.isArray(rawEntries)
    ? rawEntries
        .filter(isPlainObject)
        .map((entry, idx) => [`idx:${idx}`, entry] as [string, Record<string, unknown>])
    : isPlainObject(rawEntries)
      ? Object.entries(rawEntries)
          .filter((pair): pair is [string, Record<string, unknown>] => isPlainObject(pair[1]))
          .map(([key, entry]) => [`key:${key}`, entry])
      : [];

  const originalLoreMap = new Map<string, Record<string, unknown>>();
  const loreEntries: RisuEditableLoreEntry[] = entryPairs.map(([uid, entry], index) => {
    originalLoreMap.set(uid, structuredClone(entry));
    const keys = asStringArray(entry.keys);
    const secondaryKeys = asStringArray(entry.secondary_keys);
    const entryExt = isPlainObject(entry.extensions) ? entry.extensions : undefined;
    const rawPercent = entryExt?.risu_activationPercent;
    const activationPercent =
      typeof rawPercent === 'number' && Number.isFinite(rawPercent) ? rawPercent : undefined;
    return {
      uid,
      name: asString(entry.name) || asString(entry.comment) || keys[0] || `항목 ${index + 1}`,
      keys,
      secondaryKeys,
      content: asString(entry.content),
      enabled: entry.enabled !== false,
      constant: entry.constant === true,
      selective: entry.selective === true,
      useRegex: entry.use_regex === true,
      insertionOrder:
        typeof entry.insertion_order === 'number' && Number.isFinite(entry.insertion_order)
          ? entry.insertion_order
          : 100,
      ...(activationPercent !== undefined ? { activationPercent } : {}),
    };
  });

  const zipByLower = new Map<string, { path: string; size: number }>();
  for (const [entryPath, size] of zipEntrySizes) {
    zipByLower.set(entryPath.toLowerCase(), { path: entryPath, size });
  }

  const assets: RisuAssetInfo[] = [];
  const referencedZipPaths = new Set<string>();
  const rawAssets = Array.isArray(data.assets) ? data.assets.filter(isPlainObject) : [];
  let nonImageAssetCount = 0;

  rawAssets.forEach((rawAsset, idx) => {
    const uri = asString(rawAsset.uri);
    const type = asString(rawAsset.type) || 'x-risu-asset';
    const rel = embeddedUriToZipPath(uri);
    const matched = rel ? zipByLower.get(rel.toLowerCase()) : undefined;
    if (matched) referencedZipPaths.add(matched.path.toLowerCase());
    const ext = (asString(rawAsset.ext) || extFromPath(matched?.path ?? uri)).toLowerCase();
    const isImage = isImageExt(ext) && Boolean(matched || uri === 'ccdefault:');
    if (!isImage) nonImageAssetCount += 1;
    assets.push({
      id: `asset-${idx}-${sanitizeFilenameStem(asString(rawAsset.name) || `item-${idx}`)}`,
      name: asString(rawAsset.name) || `asset_${idx + 1}`,
      type,
      ext,
      uri,
      ...(matched ? { zipPath: matched.path } : {}),
      isImage,
      byteSize: matched?.size ?? 0,
      source: 'original',
    });
  });

  // card.json에 등록되지 않았지만 ZIP의 assets/ 아래에 있는 이미지도 표시한다.
  let extraIdx = assets.length;
  for (const [lower, info] of zipByLower) {
    if (lower === 'card.json' || referencedZipPaths.has(lower)) continue;
    const ext = extFromPath(info.path);
    if (lower.startsWith('assets/') && isImageExt(ext)) {
      const stem =
        info.path
          .split('/')
          .pop()
          ?.replace(/\.[^.]+$/, '') || `asset_${extraIdx + 1}`;
      assets.push({
        id: `asset-zip-${extraIdx}`,
        name: stem,
        type: lower.startsWith('assets/icon/') ? 'icon' : 'x-risu-asset',
        ext,
        uri: `embeded://${info.path}`,
        zipPath: info.path,
        isImage: true,
        byteSize: info.size,
        source: 'original',
      });
      referencedZipPaths.add(lower);
      extraIdx += 1;
    }
  }

  let otherZipFileCount = 0;
  for (const [lower] of zipByLower) {
    if (lower === 'card.json' || referencedZipPaths.has(lower)) continue;
    otherZipFileCount += 1;
  }

  const portraitAsset =
    assets.find((item) => item.type === 'icon' && item.name === 'main' && item.isImage) ??
    assets.find((item) => item.type === 'icon' && item.isImage) ??
    assets.find((item) => item.isImage);

  const extensions = isPlainObject(data.extensions) ? data.extensions : undefined;
  const risuai = isPlainObject(extensions?.risuai) ? extensions.risuai : undefined;
  const customScripts = Array.isArray(risuai?.customScripts) ? risuai.customScripts.length : 0;
  const triggers = Array.isArray(risuai?.triggerscript) ? risuai.triggerscript.length : 0;

  return {
    fields,
    lorebookName,
    loreEntries,
    originalLoreMap,
    loreWasObjectMap,
    assets,
    portraitAssetId: portraitAsset?.id,
    preservedExtras: {
      hasRisuExtensions: Boolean(risuai),
      customScriptCount: customScripts,
      triggerCount: triggers,
      nonImageAssetCount,
      otherZipFileCount,
    },
  };
}

/**
 * 원본 card.json의 미인식 필드(`extensions.risuai`, 정규식, 트리거 등)를 100% 보존하면서
 * 편집된 기본 정보·로어북·에셋 목록만 안전하게 반영한다.
 */
export function patchCardJsonLossless(
  originalRaw: Record<string, unknown>,
  extracted: Pick<ExtractedRisuDocument, 'originalLoreMap' | 'loreWasObjectMap'>,
  edits: {
    fields: RisuEditableFields;
    lorebookName: string;
    loreEntries: RisuEditableLoreEntry[];
    assets: RisuAssetInfo[];
  },
): Record<string, unknown> {
  const root = structuredClone(originalRaw);
  const hasDataEnvelope = isPlainObject(root.data);
  if (!hasDataEnvelope) {
    root.spec = root.spec ?? 'chara_card_v3';
    root.spec_version = root.spec_version ?? '3.0';
    root.data = {};
  }
  const data = root.data as Record<string, unknown>;

  data.name = edits.fields.name;
  data.nickname = edits.fields.nickname;
  data.creator = edits.fields.creator;
  data.character_version = edits.fields.characterVersion;
  data.tags = [...edits.fields.tags];
  data.description = edits.fields.description;
  data.personality = edits.fields.personality;
  data.scenario = edits.fields.scenario;
  data.first_mes = edits.fields.firstMessage;
  data.mes_example = edits.fields.exampleMessage;
  data.alternate_greetings = [...edits.fields.alternateGreetings];
  data.system_prompt = edits.fields.systemPrompt;
  data.post_history_instructions = edits.fields.postHistoryInstructions;
  data.creator_notes = edits.fields.creatorNotes;

  const hasRisuTextEdits = Boolean(
    edits.fields.additionalText ||
    edits.fields.backgroundHTML ||
    edits.fields.defaultVariables ||
    edits.fields.customModuleToggle,
  );
  const hasDepthPromptEdit = Boolean(
    edits.fields.depthPromptText.trim() || edits.fields.depthPromptDepth > 0,
  );
  if (isPlainObject(data.extensions) || hasRisuTextEdits || hasDepthPromptEdit) {
    const extensions = isPlainObject(data.extensions) ? data.extensions : {};
    data.extensions = extensions;
    if (isPlainObject(extensions.risuai) || hasRisuTextEdits) {
      const risuai = isPlainObject(extensions.risuai) ? extensions.risuai : {};
      extensions.risuai = risuai;
      if (edits.fields.additionalText || 'additionalText' in risuai) {
        risuai.additionalText = edits.fields.additionalText;
      }
      if (edits.fields.backgroundHTML || 'backgroundHTML' in risuai) {
        risuai.backgroundHTML = edits.fields.backgroundHTML;
      }
      if (edits.fields.defaultVariables || 'defaultVariables' in risuai) {
        risuai.defaultVariables = edits.fields.defaultVariables;
      }
      if (edits.fields.customModuleToggle || typeof risuai.toggles === 'string') {
        risuai.toggles = edits.fields.customModuleToggle;
      }
    }
    if (isPlainObject(extensions.depth_prompt) || hasDepthPromptEdit) {
      const existingDepth = isPlainObject(extensions.depth_prompt) ? extensions.depth_prompt : {};
      extensions.depth_prompt = {
        ...existingDepth,
        depth: edits.fields.depthPromptDepth,
        prompt: edits.fields.depthPromptText,
      };
    }
  }

  // V2 호환용 최상위 미러 필드가 원래 있었다면 같이 갱신한다.
  if (typeof root.name === 'string') root.name = edits.fields.name;
  if (typeof root.description === 'string') root.description = edits.fields.description;
  if (typeof root.personality === 'string') root.personality = edits.fields.personality;
  if (typeof root.scenario === 'string') root.scenario = edits.fields.scenario;
  if (typeof root.first_mes === 'string') root.first_mes = edits.fields.firstMessage;
  if (typeof root.mes_example === 'string') root.mes_example = edits.fields.exampleMessage;

  const builtEntries = edits.loreEntries.map((entry, idx) => {
    const base = extracted.originalLoreMap.get(entry.uid);
    const baseExt = base && isPlainObject(base.extensions) ? structuredClone(base.extensions) : {};
    if (entry.activationPercent !== undefined) {
      baseExt.risu_activationPercent = entry.activationPercent;
    } else {
      delete baseExt.risu_activationPercent;
    }
    const writeSecondary =
      entry.selective ||
      entry.secondaryKeys.length > 0 ||
      (base !== undefined && base.secondary_keys !== undefined);
    if (base) {
      return {
        ...structuredClone(base),
        name: entry.name,
        comment: entry.name,
        keys: [...entry.keys],
        ...(writeSecondary ? { secondary_keys: [...entry.secondaryKeys] } : {}),
        content: entry.content,
        enabled: entry.enabled,
        constant: entry.constant,
        selective: entry.selective,
        use_regex: entry.useRegex,
        insertion_order: entry.insertionOrder,
        extensions: baseExt,
      };
    }
    return {
      id: idx,
      name: entry.name,
      comment: entry.name,
      keys: [...entry.keys],
      ...(writeSecondary ? { secondary_keys: [...entry.secondaryKeys] } : {}),
      content: entry.content,
      enabled: entry.enabled,
      constant: entry.constant,
      selective: entry.selective,
      use_regex: entry.useRegex,
      insertion_order: entry.insertionOrder,
      extensions: baseExt,
    };
  });

  const existingBook = isPlainObject(data.character_book) ? data.character_book : {};
  if (edits.loreEntries.length > 0 || isPlainObject(data.character_book)) {
    const entriesValue = extracted.loreWasObjectMap
      ? Object.fromEntries(builtEntries.map((item, idx) => [String(idx), item]))
      : builtEntries;
    data.character_book = {
      ...existingBook,
      name: edits.lorebookName || asString(existingBook.name) || `${edits.fields.name} 로어북`,
      entries: entriesValue,
    };
  }

  if (edits.assets.length > 0 || Array.isArray(data.assets)) {
    data.assets = edits.assets.map((asset) => ({
      type: asset.type,
      uri: asset.uri,
      name: asset.name,
      ext: asset.ext,
    }));
  }

  return root;
}

export function buildRisuCbsSnippet(assets: RisuAssetInfo[]): string {
  const imageAssets = assets.filter((item) => item.isImage && item.type !== 'icon');
  const names = imageAssets.map((item) => item.name);
  if (!names.length) return '';
  return [
    '### RisuAI 에셋 목록',
    names.join(', '),
    '',
    '### RisuAI 이미지 출력 예시 (CBS)',
    ...names.map((name) => `{{img::${name}}}`),
  ].join('\n');
}

export function toRisuCardAttachment(
  summary: RisuCardSummary,
  portrait?: { dataUrl: string; mime: string; filename: string },
): RisuCardAttachment {
  return {
    sourceName: summary.sourceName,
    format: summary.format === 'new' ? 'json' : summary.format,
    name: summary.fields.name || '이름 없음',
    creator: summary.fields.creator,
    tags: summary.fields.tags.slice(0, 30),
    description: summary.fields.description.slice(0, 3000),
    personality: summary.fields.personality.slice(0, 3000),
    scenario: summary.fields.scenario.slice(0, 3000),
    firstMessage: summary.fields.firstMessage.slice(0, 1500),
    alternateGreetingsCount: summary.fields.alternateGreetings.length,
    loreEntries: summary.loreEntries
      .filter((entry) => entry.enabled && entry.content.trim())
      .slice(0, 24)
      .map((entry) => ({
        name: entry.name,
        keys: entry.keys.slice(0, 6),
        content: entry.content.slice(0, 400),
      })),
    ...(portrait ? { portrait } : {}),
  };
}
