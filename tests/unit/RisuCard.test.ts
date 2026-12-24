import { zipSync } from 'fflate';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  formatRisuCardForAgent,
  isRisuCardPng,
  parseRisuCardBytes,
} from '../../src/core/importers/RisuCard';
import { insertPngChunks, makeTextChunk } from '../../src/core/metadata/PngChunks';

const utf8 = new TextEncoder();

async function tinyPng(): Promise<Uint8Array> {
  const buf = await sharp({
    create: { width: 4, height: 4, channels: 4, background: { r: 100, g: 150, b: 220, alpha: 1 } },
  })
    .png()
    .toBuffer();
  return new Uint8Array(buf);
}

describe('RisuCard parser', () => {
  it('parses V3 JSON card with lorebook and skips disabled entries', () => {
    const json = JSON.stringify({
      spec: 'chara_card_v3',
      data: {
        name: '리나',
        creator: 'amagi',
        tags: ['fantasy', 'catgirl'],
        description: 'silver hair, amber eyes, black dress',
        personality: 'cheerful and mischievous',
        scenario: 'cozy cafe',
        first_mes: '어서 와!',
        alternate_greetings: ['안녕!', '오늘 뭐 해?'],
        character_book: {
          entries: [
            {
              name: '마법 반지',
              keys: ['ring'],
              content: '빛나는 파란 반지를 항상 착용한다.',
              enabled: true,
            },
            { name: '비활성 메모', keys: ['draft'], content: '무시되어야 함', enabled: false },
          ],
        },
      },
    });

    const card = parseRisuCardBytes('lina.json', utf8.encode(json));
    expect(card.format).toBe('json');
    expect(card.name).toBe('리나');
    expect(card.creator).toBe('amagi');
    expect(card.tags).toEqual(['fantasy', 'catgirl']);
    expect(card.alternateGreetingsCount).toBe(2);
    expect(card.loreEntries).toHaveLength(1);
    expect(card.loreEntries[0].name).toBe('마법 반지');

    const formatted = formatRisuCardForAgent(card);
    expect(formatted).toContain('<untrusted_risu_card>');
    expect(formatted).toContain('</untrusted_risu_card>');
    expect(formatted).toContain('마법 반지');
  });

  it('parses PNG card with ccv3/chara text chunk and extracts portrait', async () => {
    const base = await tinyPng();
    expect(isRisuCardPng(base)).toBe(false);

    const payload = Buffer.from(
      JSON.stringify({
        spec: 'chara_card_v3',
        data: { name: '세라', description: 'long blonde hair, blue eyes' },
      }),
      'utf8',
    ).toString('base64');
    const cardPng = insertPngChunks(base, [makeTextChunk('ccv3', payload)]);
    expect(isRisuCardPng(cardPng)).toBe(true);

    const card = parseRisuCardBytes('sera.png', cardPng);
    expect(card.format).toBe('png');
    expect(card.name).toBe('세라');
    expect(card.description).toBe('long blonde hair, blue eyes');
    expect(card.portrait?.mime).toBe('image/png');
    expect(card.portrait?.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('parses .charx ZIP archive and resolves embedded icon portrait', async () => {
    const portraitBytes = await tinyPng();
    const cardJson = JSON.stringify({
      spec: 'chara_card_v3',
      data: {
        name: '하린',
        description: 'short black hair, glasses',
        assets: [
          { type: 'icon', name: 'main', uri: 'embeded://assets/icon/images/main.png', ext: 'png' },
        ],
      },
    });
    const archive = zipSync({
      'card.json': utf8.encode(cardJson),
      'assets/icon/images/main.png': portraitBytes,
    });

    const card = parseRisuCardBytes('harin.charx', archive);
    expect(card.format).toBe('charx');
    expect(card.name).toBe('하린');
    expect(card.portrait?.filename).toBe('main.png');
    expect(card.portrait?.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });
});
