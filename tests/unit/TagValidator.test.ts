import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TagDictionaryService } from '../../electron/services/TagDictionary';
import { extractCsvFromViteAsset, TagDictionary } from '../../src/core/prompts/TagValidator';

const SAMPLE_CSV = [
  '1girl,0,5000000,"solo_female"',
  'solo,0,4000000,"alone"',
  'long_hair,0,3500000,"longhair"',
  'smile,0,3200000,"smiling,grin_soft"',
  'blush,0,2800000,"blushing,flushed"',
  'silver_hair,0,400000,"greyish_silver"',
  'twintails,0,900000,"twin_tails,pigtails"',
  'hug,0,250000,"hugging"',
  'holding_hands,0,180000,"hand_holding"',
  'ribbon,0,600000,"ribbons"',
  'wlop,1,12000,""',
  'touhou,3,1500000,""',
  'hakurei_reimu,4,90000,""',
  'highres,5,4500000,""',
].join('\n');

describe('TagValidator', () => {
  it('searches Danbooru and NAI tags with category, minCount, and multi-word fallback', () => {
    const dict = TagDictionary.fromCsv(SAMPLE_CSV);

    const basic = dict.search(['twintails', 'wlop', 'low complexity']);
    expect(basic).toHaveLength(3);
    expect(basic[0].matches[0]).toMatchObject({ tag: 'twintails', category: 'general' });
    expect(basic[1].matches[0]).toMatchObject({ tag: 'artist:wlop', category: 'artist' });
    expect(basic[2].matches[0]).toMatchObject({ tag: 'low complexity', category: 'nai' });

    const artistOnly = dict.search(['wlop', 'smile'], { category: 'artist' });
    expect(artistOnly[0].matches).toHaveLength(1);
    expect(artistOnly[1].matches).toHaveLength(0);

    const highCount = dict.search(['silver hair', 'long hair'], { minCount: 1_000_000 });
    expect(highCount[0].matches).toHaveLength(0);
    expect(highCount[1].matches[0]?.tag).toBe('long hair');

    // 다단어·복수형 폴백
    const fallback = dict.search(['glowing silver hair', 'ribbons']);
    expect(fallback[0].matches.some((m) => m.tag === 'silver hair')).toBe(true);
    expect(fallback[1].matches[0]?.tag).toBe('ribbon');
  });

  it('validates prompts while preserving NovelAI syntax, weights, comments, pieces, and interaction prefixes', () => {
    const dict = TagDictionary.fromCsv(SAMPLE_CSV);
    const input = [
      '##얼굴 표정##',
      '1girl, solo, long_hair, 1.2::smiling::, {flushed}, [twin_tails]',
      '||blushing|smile||, {silver_hair|ribbon}',
      '<style.lighting>, artist:wlop, year 2025, rating:general, meta:golden era, reference inset, no text',
      'source#hugging, target#blushing, mutual#holding_hands',
      'Text: HELLO WORLD',
    ].join('\n');

    const result = dict.validatePrompt(input);
    expect(result.valid).toBe(true);
    expect(result.unknownTags).toEqual([]);
    expect(result.changed).toBe(true);
    expect(result.normalizedPrompt).toContain('##얼굴 표정##');
    expect(result.normalizedPrompt).toContain('long hair');
    expect(result.normalizedPrompt).toContain('1.2::smile::');
    expect(result.normalizedPrompt).toContain('{blush}');
    expect(result.normalizedPrompt).toContain('[twintails]');
    expect(result.normalizedPrompt).toContain('||blush|smile||');
    expect(result.normalizedPrompt).toContain('{silver hair|ribbon}');
    expect(result.normalizedPrompt).toContain('<style.lighting>');
    expect(result.normalizedPrompt).toContain('artist:wlop');
    expect(result.normalizedPrompt).toContain('year 2025');
    expect(result.normalizedPrompt).toContain('source#hug');
    expect(result.normalizedPrompt).toContain('target#blush');
    expect(result.normalizedPrompt).toContain('mutual#holding hands');
    expect(result.normalizedPrompt).toContain('Text: HELLO WORLD');

    // autoFixAliases=false면 원문을 바꾸지 않고 수정 목록만 보고한다.
    const dryRun = dict.validatePrompt('long_hair, smiling', { autoFixAliases: false });
    expect(dryRun.valid).toBe(true);
    expect(dryRun.changed).toBe(false);
    expect(dryRun.normalizedPrompt).toBe('long_hair, smiling');
    expect(dryRun.aliasFixes).toHaveLength(2);
  });

  it('reports unknown tokens with canonical suggestions and does not auto-rewrite NAI autocomplete keywords', () => {
    const dict = TagDictionary.fromCsv(SAMPLE_CSV);
    const result = dict.validatePrompt('1girl, glowing silver hair, complexity, totally made up');
    expect(result.valid).toBe(false);
    expect(result.unknownTags.map((u) => u.token)).toEqual([
      'glowing silver hair',
      'complexity',
      'totally made up',
    ]);
    expect(result.unknownTags[0].suggestions).toContain('silver hair');
    expect(result.unknownTags[1].suggestions).toContain('low complexity');
  });

  it('extracts Vite raw JS template literal CSV accurately and loads bundled dictionary lazily', async () => {
    const fakeBundle = 'const n=`a\\`b,0,10,"c\\\\d,$e"\n1girl,0,5000,""`;export{n as default};';
    expect(extractCsvFromViteAsset(fakeBundle)).toBe('a`b,0,10,"c\\d,$e"\n1girl,0,5000,""');

    const bundledPath = path.resolve('src/renderer/data/danbooru-tags.csv');
    const rawCsv = await readFile(bundledPath, 'utf8');
    const service = new TagDictionaryService({ searchDirs: [process.cwd()], idleUnloadMs: 0 });
    const dict = await service.get();
    expect(dict.size).toBeGreaterThan(200_000);
    expect(rawCsv.length).toBeGreaterThan(5_000_000);

    const checked = dict.validatePrompt('1girl, solo, long_hair, 1.15::smiling::, very aesthetic');
    expect(checked.valid).toBe(true);
    expect(checked.normalizedPrompt).toBe('1girl, solo, long hair, 1.15::smile::, very aesthetic');
    service.dispose();
  });
});
