import { NAI_AUTOCOMPLETE_TAGS } from './NaiSpecialTags';
import {
  mergeNaiTags,
  normalizeTagQuery,
  parseTagCsv,
  TagIndex,
  tagText,
  type Tag,
  type TagCategory,
} from './TagSearch';

export type TagCategoryName = 'general' | 'artist' | 'copyright' | 'character' | 'meta' | 'nai';

export const TAG_CATEGORY_TO_NAME: Record<TagCategory, TagCategoryName> = {
  0: 'general',
  1: 'artist',
  3: 'copyright',
  4: 'character',
  5: 'meta',
  6: 'nai',
};

export const TAG_NAME_TO_CATEGORY: Record<TagCategoryName, TagCategory> = {
  general: 0,
  artist: 1,
  copyright: 3,
  character: 4,
  meta: 5,
  nai: 6,
};

export type TagSearchItem = {
  tag: string;
  category: TagCategoryName;
  count: number;
  matchedAlias?: string;
};

export type TagSearchQueryResult = {
  query: string;
  matches: TagSearchItem[];
};

export type TagSearchOptions = {
  category?: TagCategoryName;
  limit?: number;
  minCount?: number;
};

export type PromptTagAliasFix = {
  from: string;
  to: string;
  reason: 'alias' | 'underscore';
};

export type PromptUnknownTag = {
  token: string;
  suggestions: string[];
};

export type PromptTagValidation = {
  valid: boolean;
  totalTags: number;
  validCount: number;
  exemptCount: number;
  aliasFixes: PromptTagAliasFix[];
  unknownTags: PromptUnknownTag[];
  normalizedPrompt: string;
  changed: boolean;
};

export type PromptFieldValidationEntry = {
  field: string;
  value: string;
};

export type PromptFieldValidationReport = {
  valid: boolean;
  normalizedByField: Map<string, string>;
  aliasFixes: Array<PromptTagAliasFix & { field: string }>;
  unknownTags: Array<PromptUnknownTag & { field: string }>;
};

const WEIGHT_PREFIX = /^-?(?:\d+(?:\.\d*)?|\.\d+)::/;
const PIECE_REF = /^<[^<>.\n]+\.[^<>\n]+>$/;
const ARTIST_TAG = /^artist:\s*\S/i;
const YEAR_TAG = /^year\s+\d{4}$/i;
const RATING_TAG = /^rating:(?:general|sensitive|questionable|explicit)$/i;
const META_ERA_TAG = /^meta:(?:novel|golden) era$/i;
const TEXT_COMMAND = /^Text:/;
const INTERACTION_PREFIX = /^(?:source|target|mutual)#/i;
const EXTRA_EXEMPT_TAGS = new Set(['reference inset']);
const PLACEHOLDER_NAI_TAGS = new Set(['source#', 'target#', 'mutual#', 'text:']);
const STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'of',
  'in',
  'on',
  'at',
  'to',
  'for',
  'with',
  'by',
  'from',
  'and',
  'or',
  'is',
  'are',
  'was',
  'were',
  'her',
  'his',
  'she',
  'he',
  'their',
  'very',
]);

/** Vite의 `?raw` 번들 JS(`const n=\`...\`;export{n as default};`)에서 CSV 원문을 복원한다. */
export function extractCsvFromViteAsset(jsSource: string): string {
  const first = jsSource.indexOf('`');
  const last = jsSource.lastIndexOf('`');
  if (first < 0 || last <= first) {
    throw new Error('번들된 태그 사전 파일 형식을 읽을 수 없습니다.');
  }
  return jsSource.slice(first + 1, last).replace(/\\([\\`$])/g, '$1');
}

function isExemptToken(token: string): boolean {
  if (!token) return true;
  if (PIECE_REF.test(token)) return true;
  if (ARTIST_TAG.test(token)) return true;
  if (YEAR_TAG.test(token)) return true;
  if (RATING_TAG.test(token)) return true;
  if (META_ERA_TAG.test(token)) return true;
  if (TEXT_COMMAND.test(token)) return true;
  if (EXTRA_EXEMPT_TAGS.has(token.toLowerCase())) return true;
  return false;
}

type TokenSpan = {
  start: number;
  end: number;
};

/** 주석(`##...##`)은 건너뛰고 `,`·줄바꿈·`|` 경계와 가중치·괄호 바깥 문법을 벗겨 태그 구간만 뽑는다. */
function extractPromptTokenSpans(prompt: string): TokenSpan[] {
  const spans: TokenSpan[] = [];
  let segStart = 0;

  const pushSegment = (rawStart: number, rawEnd: number) => {
    let start = rawStart;
    let end = rawEnd;
    while (start < end) {
      while (start < end && /\s/.test(prompt[start])) start += 1;
      while (end > start && /\s/.test(prompt[end - 1])) end -= 1;
      if (start >= end) return;

      const slice = prompt.slice(start, end);
      const weight = WEIGHT_PREFIX.exec(slice);
      if (weight) {
        start += weight[0].length;
        continue;
      }
      if (prompt[start] === '{' || prompt[start] === '[') {
        start += 1;
        continue;
      }
      if (slice.endsWith('::')) {
        end -= 2;
        continue;
      }
      if (prompt[end - 1] === '}' || prompt[end - 1] === ']') {
        end -= 1;
        continue;
      }
      break;
    }
    if (start < end) spans.push({ start, end });
  };

  for (let i = 0; i < prompt.length;) {
    const ch = prompt[i];
    if (ch === '#' && prompt[i + 1] === '#') {
      const close = prompt.indexOf('##', i + 2);
      if (close >= 0) {
        pushSegment(segStart, i);
        i = close + 2;
        segStart = i;
        continue;
      }
    }
    if (ch === ',' || ch === '\n' || ch === '\r' || ch === '|') {
      pushSegment(segStart, i);
      i += 1;
      segStart = i;
      continue;
    }
    i += 1;
  }
  pushSegment(segStart, prompt.length);
  return spans;
}

export class TagDictionary {
  readonly index: TagIndex;
  private readonly canonicalMap = new Map<string, Tag>();
  private readonly aliasMap = new Map<string, Tag>();

  constructor(readonly tags: Tag[]) {
    this.index = new TagIndex(tags);
    for (const tag of tags) {
      const key = tag.name.toLowerCase();
      const prev = this.canonicalMap.get(key);
      if (!prev || tag.count > prev.count) {
        this.canonicalMap.set(key, tag);
      }
    }
    // category 6(NAI 전용)의 aliases는 자동완성 검색 키워드(`complexity` 등)이므로 자동 치환 대상에서 제외한다.
    for (const tag of tags) {
      if (tag.category === 6) continue;
      for (const alias of tag.aliases) {
        const key = alias.toLowerCase();
        if (!key || this.canonicalMap.has(key)) continue;
        const prev = this.aliasMap.get(key);
        if (!prev || tag.count > prev.count) {
          this.aliasMap.set(key, tag);
        }
      }
    }
  }

  static fromCsv(csvText: string): TagDictionary {
    const parsed = mergeNaiTags(parseTagCsv(csvText), NAI_AUTOCOMPLETE_TAGS);
    return new TagDictionary(parsed);
  }

  get size(): number {
    return this.tags.length;
  }

  private filterMatches(
    query: string,
    limit: number,
    category?: TagCategory,
    minCount = 0,
  ): TagSearchItem[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const effectiveQuery =
      category === 1 && !trimmed.toLowerCase().startsWith('artist:')
        ? `artist:${trimmed}`
        : trimmed;
    const fetchLimit =
      category !== undefined || minCount > 0 ? Math.min(500, Math.max(limit * 15, 150)) : limit;
    const raw = this.index.search(effectiveQuery, fetchLimit);
    const items: TagSearchItem[] = [];
    for (const match of raw) {
      if (category !== undefined && match.tag.category !== category) continue;
      if (minCount > 0 && match.tag.category !== 6 && match.tag.count < minCount) continue;
      items.push({
        tag: tagText(match.tag),
        category: TAG_CATEGORY_TO_NAME[match.tag.category],
        count: match.tag.count,
        ...(match.alias ? { matchedAlias: match.alias } : {}),
      });
      if (items.length >= limit) break;
    }
    return items;
  }

  private fallbackSubQueries(query: string): string[] {
    const norm = normalizeTagQuery(query);
    if (!norm) return [];
    const candidates: string[] = [];
    const words = norm.split(' ').filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
    if (norm.length >= 4 && norm.endsWith('s') && !norm.endsWith('ss')) {
      candidates.push(norm.slice(0, -1));
    }
    if (words.length >= 2) {
      // 영어 태그 구문은 뒤쪽 명사가 핵심인 경우가 많다(예: `silver twin tails` -> `twin tails`, `tails`).
      for (let i = words.length - 2; i >= 0; i -= 1) {
        candidates.push(`${words[i]} ${words[i + 1]}`);
      }
      for (let i = words.length - 1; i >= 0; i -= 1) {
        candidates.push(words[i]);
        if (words[i].length >= 4 && words[i].endsWith('s') && !words[i].endsWith('ss')) {
          candidates.push(words[i].slice(0, -1));
        }
      }
    }
    return [...new Set(candidates.filter((c) => c && c !== norm))];
  }

  searchOne(query: string, options?: TagSearchOptions): TagSearchItem[] {
    const limit = Math.max(1, Math.min(50, options?.limit ?? 10));
    const category = options?.category ? TAG_NAME_TO_CATEGORY[options.category] : undefined;
    const minCount = Math.max(0, options?.minCount ?? 0);

    const direct = this.filterMatches(query, limit, category, minCount);
    if (direct.length > 0) return direct;
    // minCount 조건 때문에만 걸러진 경우에는 관련 없는 하위 단어로 폴백하지 않는다.
    if (minCount > 0 && this.filterMatches(query, 1, category, 0).length > 0) return [];

    const seen = new Set<string>();
    const fallback: TagSearchItem[] = [];
    for (const sub of this.fallbackSubQueries(query)) {
      for (const item of this.filterMatches(sub, Math.min(4, limit), category, minCount)) {
        if (seen.has(item.tag)) continue;
        seen.add(item.tag);
        fallback.push(item);
        if (fallback.length >= limit) return fallback;
      }
    }
    return fallback;
  }

  search(queries: string[], options?: TagSearchOptions): TagSearchQueryResult[] {
    return queries
      .map((query) => query.trim())
      .filter(Boolean)
      .map((query) => ({
        query,
        matches: this.searchOne(query, options),
      }));
  }

  suggestForUnknown(token: string, limit = 5): string[] {
    const seen = new Set<string>();
    const results: string[] = [];
    const add = (items: TagSearchItem[]) => {
      for (const item of items) {
        if (PLACEHOLDER_NAI_TAGS.has(item.tag.toLowerCase())) continue;
        if (seen.has(item.tag)) continue;
        seen.add(item.tag);
        results.push(item.tag);
        if (results.length >= limit) return true;
      }
      return false;
    };

    if (add(this.filterMatches(token, limit))) return results;
    for (const sub of this.fallbackSubQueries(token)) {
      if (add(this.filterMatches(sub, Math.max(3, limit)))) break;
    }
    return results;
  }

  validatePrompt(
    prompt: string,
    options?: { autoFixAliases?: boolean; maxSuggestions?: number },
  ): PromptTagValidation {
    const autoFix = options?.autoFixAliases ?? true;
    const maxSuggestions = Math.max(1, Math.min(10, options?.maxSuggestions ?? 5));
    const spans = extractPromptTokenSpans(prompt);

    let totalTags = 0;
    let validCount = 0;
    let exemptCount = 0;
    const aliasFixes: PromptTagAliasFix[] = [];
    const unknownTags: PromptUnknownTag[] = [];
    const seenUnknown = new Set<string>();
    const replacements: Array<{ start: number; end: number; to: string }> = [];

    for (const span of spans) {
      let innerStart = span.start;
      const innerEnd = span.end;
      const rawFull = prompt.slice(innerStart, innerEnd);
      if (isExemptToken(rawFull)) {
        exemptCount += 1;
        continue;
      }

      const interaction = INTERACTION_PREFIX.exec(rawFull);
      if (interaction) {
        innerStart += interaction[0].length;
        if (innerStart >= innerEnd) {
          exemptCount += 1;
          continue;
        }
      }

      const rawToken = prompt.slice(innerStart, innerEnd);
      const key = normalizeTagQuery(rawToken);
      if (!key) continue;
      totalTags += 1;

      const canonical = this.canonicalMap.get(key);
      if (canonical) {
        validCount += 1;
        if (rawToken.includes('_')) {
          const target = canonical.name;
          if (target !== rawToken) {
            if (autoFix) {
              replacements.push({ start: innerStart, end: innerEnd, to: target });
            }
            aliasFixes.push({ from: rawToken, to: target, reason: 'underscore' });
          }
        }
        continue;
      }

      const aliased = this.aliasMap.get(key);
      if (aliased) {
        validCount += 1;
        const target = tagText(aliased);
        if (autoFix && target !== rawToken) {
          replacements.push({ start: innerStart, end: innerEnd, to: target });
        }
        aliasFixes.push({ from: rawToken, to: target, reason: 'alias' });
        continue;
      }

      if (!seenUnknown.has(key)) {
        seenUnknown.add(key);
        unknownTags.push({
          token: rawToken,
          suggestions: this.suggestForUnknown(key, maxSuggestions),
        });
      }
    }

    let normalizedPrompt = prompt;
    if (autoFix && replacements.length > 0) {
      const ordered = [...replacements].sort((a, b) => b.start - a.start);
      for (const rep of ordered) {
        normalizedPrompt =
          normalizedPrompt.slice(0, rep.start) + rep.to + normalizedPrompt.slice(rep.end);
      }
    }

    return {
      valid: unknownTags.length === 0,
      totalTags,
      validCount,
      exemptCount,
      aliasFixes,
      unknownTags,
      normalizedPrompt,
      changed: normalizedPrompt !== prompt,
    };
  }

  validatePromptFields(
    entries: PromptFieldValidationEntry[],
    options?: { autoFixAliases?: boolean; maxSuggestions?: number },
  ): PromptFieldValidationReport {
    const normalizedByField = new Map<string, string>();
    const aliasFixes: Array<PromptTagAliasFix & { field: string }> = [];
    const unknownTags: Array<PromptUnknownTag & { field: string }> = [];

    for (const entry of entries) {
      if (!entry.value.trim()) {
        normalizedByField.set(entry.field, entry.value);
        continue;
      }
      const res = this.validatePrompt(entry.value, options);
      normalizedByField.set(entry.field, res.normalizedPrompt);
      for (const fix of res.aliasFixes) {
        aliasFixes.push({ field: entry.field, ...fix });
      }
      for (const unknown of res.unknownTags) {
        unknownTags.push({ field: entry.field, ...unknown });
      }
    }

    return {
      valid: unknownTags.length === 0,
      normalizedByField,
      aliasFixes,
      unknownTags,
    };
  }
}
