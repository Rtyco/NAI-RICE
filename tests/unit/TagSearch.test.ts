import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NAI_AUTOCOMPLETE_TAGS } from '../../src/core/prompts/NaiSpecialTags';
import {
  formatTagCount,
  mergeNaiTags,
  parseTagCsv,
  separatorAfter,
  tagQueryAt,
  tagText,
  TagIndex,
} from '../../src/core/prompts/TagSearch';

const SAMPLE = [
  '1girl,0,6008644,"1girls,sole_female"',
  'long_hair,0,4350743,"/lh,longhair"',
  'breasts,0,3439214,"/b,boobs,breast"',
  'very_long_hair,0,600000,',
  'hatsune_miku,4,150000,"miku"',
  'hat,0,500000,',
  'wlop,1,9000,',
  'hado_(zzzhadozzz),1,25,',
  'broken line',
].join('\n');

describe('parseTagCsv', () => {
  it('reads names with spaces, categories, counts and aliases', () => {
    const tags = parseTagCsv(SAMPLE);
    expect(tags).toHaveLength(8);
    expect(tags[1]).toEqual({
      name: 'long hair',
      category: 0,
      count: 4350743,
      aliases: ['longhair'],
    });
    expect(tags[0].aliases).toEqual(['1girls', 'sole female']);
    expect(tags[3].aliases).toEqual([]);
    expect(tags[7].name).toBe('hado (zzzhadozzz)');
  });

  it('parses the bundled list', () => {
    const tags = parseTagCsv(readFileSync('src/renderer/data/danbooru-tags.csv', 'utf8'));
    expect(tags.length).toBeGreaterThan(100_000);
    expect(tags[0].name).toBe('1girl');
  });
});

describe('TagIndex.search', () => {
  const index = new TagIndex(parseTagCsv(SAMPLE));
  const names = (query: string) => index.search(query).map((match) => match.tag.name);

  it('puts name prefixes first, then aliases, then inner words', () => {
    expect(names('ha')).toEqual([
      'hatsune miku',
      'hat',
      'hado (zzzhadozzz)',
      'long hair',
      'very long hair',
    ]);
    expect(index.search('boo')[0]).toMatchObject({ tag: { name: 'breasts' }, alias: 'boobs' });
  });

  it('treats underscores and case like spaces', () => {
    expect(names('Long_H')).toEqual(['long hair', 'very long hair']);
  });

  it('keeps a finished word when a space or underscore follows', () => {
    expect(names('hat')).toEqual(['hatsune miku', 'hat']);
    expect(names('hatsune ')).toEqual(['hatsune miku']);
    expect(names('hatsune_')).toEqual(['hatsune miku']);
    expect(names('long ')).toEqual(['long hair', 'very long hair']);
    expect(names('artist:hado ')).toEqual(['hado (zzzhadozzz)']);
  });

  it('limits artist: queries to artists', () => {
    expect(names('artist:w')).toEqual(['wlop']);
    expect(names('artist:ha')).toEqual(['hado (zzzhadozzz)']);
  });

  it('respects the limit', () => {
    expect(index.search('h', 2)).toHaveLength(2);
  });

  it('finds the same tags as a full scan of the bundled list', () => {
    const tags = parseTagCsv(readFileSync('src/renderer/data/danbooru-tags.csv', 'utf8'));
    const bundled = new TagIndex(tags);
    const words = tags.flatMap((tag, i) =>
      i % 7919 === 0 ? [tag.name, ...tag.aliases.slice(0, 1)] : [],
    );
    const queries = words.flatMap((word) => [
      word.slice(0, 2),
      word.slice(0, 4),
      `${word.split(' ')[0]} `,
      word.split(' ').at(-1)!.slice(0, 3),
      `artist:${word.slice(0, 2)}`,
    ]);
    queries.push('xq', 'qzx', 'long h', 'blue ey', '(zz', 'artist:zzq', 'hair_');
    const shown = (matches: ReturnType<TagIndex['search']>) =>
      matches.map((match) => `${match.tag.name}|${match.alias ?? ''}`);
    const scan = scanSearch(tags);
    for (const query of queries) {
      expect(shown(bundled.search(query)), query).toEqual(shown(scan(query)));
    }
  }, 30_000);
});

/** 앞 글자로 후보를 나누기 전의 전체 탐색. 결과가 같아야 한다. */
const scanSearch = (tags: ReturnType<typeof parseTagCsv>) => {
  const keys = tags.map((tag) => tag.name.toLowerCase());
  const aliasKeys = tags.map((tag) => tag.aliases.map((alias) => alias.toLowerCase()));
  return (query: string, limit = 12) => {
    let q = query.replace(/_/g, ' ').toLowerCase().replace(/\s+/g, ' ').trim();
    if (q && /[\s_]$/.test(query)) q += ' ';
    const artistOnly = q.startsWith('artist:');
    if (artistOnly) q = q.slice('artist:'.length).trimStart();
    if (!q) return [];
    const prefix: Array<{ tag: (typeof tags)[number]; alias?: string }> = [];
    const alias: typeof prefix = [];
    const inner: typeof prefix = [];
    for (let i = 0; i < keys.length && prefix.length < limit; i++) {
      if (artistOnly && tags[i].category !== 1) continue;
      const key = keys[i];
      if (key.startsWith(q)) {
        prefix.push({ tag: tags[i] });
        continue;
      }
      if (alias.length < limit) {
        const found = aliasKeys[i].findIndex((name) => name.startsWith(q));
        if (found >= 0) {
          alias.push({ tag: tags[i], alias: tags[i].aliases[found] });
          continue;
        }
      }
      if (inner.length < limit && (key.includes(` ${q}`) || key.includes(`(${q}`))) {
        inner.push({ tag: tags[i] });
      }
    }
    return [...prefix, ...alias, ...inner].slice(0, limit);
  };
};

describe('tagQueryAt', () => {
  const at = (marked: string) => {
    const caret = marked.indexOf('|');
    return tagQueryAt(marked.replace('|', ''), caret);
  };

  it('finds the tag around the caret', () => {
    expect(at('1girl, lon|')).toEqual({ start: 7, end: 10, text: 'lon' });
    expect(at('1girl, lo|ng hair, smile')).toEqual({ start: 7, end: 16, text: 'long hair' });
    expect(at('{{blu|e eyes}}')).toEqual({ start: 2, end: 11, text: 'blue eyes' });
    expect(at('1.5::sm|')?.text).toBe('sm');
    expect(at('source#hug|')?.text).toBe('hug');
    expect(at('a\nbl|')?.text).toBe('bl');
  });

  it('stays on the tag after a space typed at its end', () => {
    expect(at('1girl, long |')).toEqual({ start: 7, end: 12, text: 'long ' });
    expect(at('1girl, long_|')).toEqual({ start: 7, end: 12, text: 'long_' });
    expect(at('long  |, smile')?.text).toBe('long  ');
  });

  it('skips weights, piece references and empty tags', () => {
    expect(at('1.|')).toBeNull();
    expect(at('<set.pi|')).toBeNull();
    expect(at('<se|')).toBeNull();
    expect(at('hat, |')).toBeNull();
  });
});

describe('inserting', () => {
  it('adds a separator unless one follows', () => {
    expect(separatorAfter('lon', 3)).toBe(', ');
    expect(separatorAfter('lon\nsmile', 3)).toBe(', ');
    expect(separatorAfter('lon, smile', 3)).toBe('');
    expect(separatorAfter('{lon}', 4)).toBe('');
    expect(separatorAfter('1.2::lon ::', 8)).toBe('');
    expect(separatorAfter('lon smile', 3)).toBe(', ');
  });

  it('prefixes artists and formats counts', () => {
    const [wlop] = parseTagCsv('wlop,1,9000,');
    expect(tagText(wlop)).toBe('artist:wlop');
    expect(formatTagCount(6008644)).toBe('6.0M');
    expect(formatTagCount(52_300)).toBe('52k');
    expect(formatTagCount(9_000)).toBe('9.0k');
    expect(formatTagCount(25)).toBe('25');
  });

  it('merges NovelAI special tags without duplicates and handles prefix separators', () => {
    const merged = mergeNaiTags(
      parseTagCsv('transparent_background,0,180725,\nwlop,1,9000,'),
      NAI_AUTOCOMPLETE_TAGS,
    );
    expect(merged.filter((tag) => tag.name === 'transparent background')).toHaveLength(1);
    const index = new TagIndex(merged);
    expect(index.search('high comp').map((match) => match.tag.name)).toContain('high complexity');
    expect(index.search('has al').map((match) => match.tag.name)).toContain('has alpha');
    expect(index.search('depth').map((match) => match.tag.name)).toContain('depthness');
    expect(index.search('meta:no').map((match) => match.tag.name)).toContain('meta:novel era');
    expect(index.search('golden').map((match) => match.tag.name)).toContain('meta:golden era');
    expect(index.search('visual novel sp').map((match) => match.tag.name)).toContain(
      'visual novel sprite',
    );
    expect(index.search('rating:g').map((match) => match.tag.name)).toContain('rating:general');
    expect(separatorAfter('source', 6, 'source#')).toBe('');
    expect(separatorAfter('Text', 4, 'Text:')).toBe(' ');
  });
});
