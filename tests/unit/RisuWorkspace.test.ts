import { unzipSync, zipSync } from 'fflate';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { RisuWorkspace } from '../../electron/services/RisuWorkspace';
import type { GenerationRecord } from '../../src/core/domain/types';
import { readPngText } from '../../src/core/metadata/PngChunks';
import { buildRisuCbsSnippet } from '../../src/core/risu/RisuCardDocument';

const utf8 = new TextEncoder();
const utf8Dec = new TextDecoder('utf-8');
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function makePng(r: number, g: number, b: number): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r, g, b, alpha: 1 } },
    })
      .png()
      .toBuffer(),
  );
}

describe('RisuWorkspace lossless editor & scene asset packager', () => {
  it('preserves Risu extensions, lorebook extra fields, and module.risum verbatim across CHARX edit & export', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nai-risu-ws-'));
    tempDirs.push(dir);
    const outCharx = path.join(dir, 'edited.charx');
    const outPng = path.join(dir, 'edited.png');

    const iconBytes = await makePng(120, 80, 200);
    const risumBytes = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const originalCard = {
      spec: 'chara_card_v3',
      spec_version: '3.0',
      custom_top_flag: 'keep-me',
      data: {
        name: '리나',
        creator: 'amagi',
        description: 'silver hair',
        personality: 'bright',
        scenario: 'cafe',
        first_mes: '안녕!',
        alternate_greetings: ['반가워!'],
        tags: ['catgirl'],
        extensions: {
          risuai: {
            customScripts: [{ name: 'img-regex', in: 'foo', out: 'bar' }],
            triggerscript: [{ comment: 't1', type: 'start' }],
            backgroundHTML: '<div>bg</div>',
          },
        },
        character_book: {
          name: '리나 로어북',
          entries: [
            {
              id: 0,
              name: '마법 반지',
              keys: ['ring'],
              secondary_keys: ['blue'],
              selective: true,
              content: '파란 반지를 낀다.',
              enabled: true,
              constant: false,
              insertion_order: 10,
              extensions: { risu_case_sensitive: true },
            },
          ],
        },
        assets: [
          { type: 'icon', uri: 'embeded://assets/icon/images/main.png', name: 'main', ext: 'png' },
        ],
      },
    };
    const originalArchive = zipSync({
      'card.json': utf8.encode(JSON.stringify(originalCard)),
      'assets/icon/images/main.png': iconBytes,
      'module.risum': risumBytes,
    });

    let saveTarget = outCharx;
    const ws = new RisuWorkspace(
      {
        root: dir,
        listGenerations: async () => [],
        findGeneration: async () => {
          throw new Error('unused');
        },
        resolveProjectReal: async () => {
          throw new Error('unused');
        },
        readReferenceImages: async () => null,
        readImageDataUrl: async () => '',
      },
      {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        showSaveDialog: async () => ({ canceled: false, filePath: saveTarget }),
      },
    );

    const opened = ws.openFromBytes('lina.charx', originalArchive);
    expect(opened.fields.name).toBe('리나');
    expect(opened.preservedExtras.hasRisuExtensions).toBe(true);
    expect(opened.preservedExtras.customScriptCount).toBe(1);
    expect(opened.preservedExtras.triggerCount).toBe(1);
    expect(opened.preservedExtras.otherZipFileCount).toBe(1);

    ws.updateFields({ ...opened.fields, name: '리나 V2', description: 'silver hair, golden eyes' });
    ws.updateLorebook('리나 로어북', [
      { ...opened.loreEntries[0], content: '빛나는 파란 반지를 항상 착용한다.' },
    ]);

    const savedPath = await ws.exportCard('charx');
    expect(savedPath).toBe(outCharx);

    const repacked = unzipSync(new Uint8Array(await fs.readFile(outCharx)));
    expect(Array.from(repacked['module.risum'])).toEqual(Array.from(risumBytes));
    const parsedCard = JSON.parse(utf8Dec.decode(repacked['card.json'])) as {
      custom_top_flag: string;
      data: {
        name: string;
        description: string;
        extensions: { risuai: { customScripts: unknown[]; backgroundHTML: string } };
        character_book: {
          entries: Array<{
            content: string;
            secondary_keys: string[];
            selective: boolean;
            extensions: { risu_case_sensitive: boolean };
          }>;
        };
      };
    };
    expect(parsedCard.custom_top_flag).toBe('keep-me');
    expect(parsedCard.data.name).toBe('리나 V2');
    expect(parsedCard.data.description).toBe('silver hair, golden eyes');
    expect(parsedCard.data.extensions.risuai.customScripts).toHaveLength(1);
    expect(parsedCard.data.extensions.risuai.backgroundHTML).toBe('<div>bg</div>');
    expect(parsedCard.data.character_book.entries[0].content).toBe(
      '빛나는 파란 반지를 항상 착용한다.',
    );
    expect(parsedCard.data.character_book.entries[0].secondary_keys).toEqual(['blue']);
    expect(parsedCard.data.character_book.entries[0].selective).toBe(true);
    expect(parsedCard.data.character_book.entries[0].extensions.risu_case_sensitive).toBe(true);

    // PNG export embeds ccv3 and chara text chunks cleanly.
    saveTarget = outPng;
    await ws.exportCard('png');
    const pngText = readPngText(new Uint8Array(await fs.readFile(outPng)));
    expect(pngText.ccv3).toBeTruthy();
    expect(pngText.chara).toBeTruthy();
    const decodedPngCard = JSON.parse(Buffer.from(pngText.ccv3, 'base64').toString('utf8'));
    expect(decodedPngCard.data.name).toBe('리나 V2');
  });

  it('packs NAI RICE project scene images into CHARX assets with replace/rename conflict modes and CBS snippet', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nai-risu-pack-'));
    tempDirs.push(dir);
    const joyFile = path.join(dir, 'joy.png');
    const angryFile = path.join(dir, 'angry.png');
    await fs.writeFile(joyFile, await makePng(255, 220, 90));
    await fs.writeFile(angryFile, await makePng(240, 80, 80));

    const records = [
      { id: 'gen-1', file: 'joy.png' },
      { id: 'gen-2', file: 'angry.png' },
    ] as unknown as GenerationRecord[];

    const ws = new RisuWorkspace(
      {
        root: dir,
        listGenerations: async () => records,
        findGeneration: async (_pid, id) => records.find((r) => r.id === id)!,
        resolveProjectReal: async (_pid, rel) => path.join(dir, rel),
        readReferenceImages: async () => null,
        readImageDataUrl: async () => '',
      },
      {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        showSaveDialog: async () => ({ canceled: true, filePath: '' }),
      },
    );

    ws.createNew('세라');
    const firstPack = await ws.packProjectScenes({
      projectId: 'proj-1',
      items: [
        { generationId: 'gen-1', assetName: 'joy' },
        { generationId: 'gen-2', assetName: 'angry' },
      ],
      format: 'webp',
      quality: 85,
      conflictMode: 'replace',
      setFirstAsPortrait: true,
    });
    expect(firstPack.addedCount).toBe(2);
    expect(firstPack.replacedCount).toBe(0);
    expect(firstPack.summary.portraitAssetId).toBeTruthy();

    // Re-packing joy with replace replaces existing asset in place.
    const replaced = await ws.packProjectScenes({
      projectId: 'proj-1',
      items: [{ generationId: 'gen-1', assetName: 'joy' }],
      format: 'webp',
      quality: 85,
      conflictMode: 'replace',
    });
    expect(replaced.replacedCount).toBe(1);
    expect(replaced.addedCount).toBe(0);

    // Re-packing joy with rename adds joy_2.
    const renamed = await ws.packProjectScenes({
      projectId: 'proj-1',
      items: [{ generationId: 'gen-1', assetName: 'joy' }],
      format: 'webp',
      quality: 85,
      conflictMode: 'rename',
    });
    expect(renamed.addedCount).toBe(1);
    expect(renamed.assetNames).toEqual(['joy_2']);

    const cbs = buildRisuCbsSnippet(renamed.summary.assets);
    expect(cbs).toContain('{{img::joy}}');
    expect(cbs).toContain('{{img::angry}}');
    expect(cbs).toContain('{{img::joy_2}}');

    // Agent patch updates fields & lorebook live.
    const patched = ws.patchFromAgent({
      fields: {
        personality: 'cheerful',
        alternateGreetings: ['두 번째 인사입니다.', '세 번째 인사입니다.'],
      },
      upsertLoreEntries: [
        {
          name: '감정 안내',
          keys: ['emotion'],
          secondaryKeys: ['mood'],
          content: cbs,
          constant: false,
          selective: true,
          insertionOrder: 250,
          activationPercent: 80,
        },
        {
          name: '정규식 규칙',
          keys: ['/검(술|사)/i'],
          content: '검술 설정',
          useRegex: true,
          selective: true,
        },
      ],
    });
    expect(patched.summary.fields.personality).toBe('cheerful');
    expect(patched.summary.fields.alternateGreetings).toEqual([
      '두 번째 인사입니다.',
      '세 번째 인사입니다.',
    ]);
    const emoLore = patched.summary.loreEntries.find((e) => e.name === '감정 안내')!;
    expect(emoLore.secondaryKeys).toEqual(['mood']);
    expect(emoLore.selective).toBe(true);
    expect(emoLore.insertionOrder).toBe(250);
    expect(emoLore.activationPercent).toBe(80);
    const regexLore = patched.summary.loreEntries.find((e) => e.name === '정규식 규칙')!;
    expect(regexLore.useRegex).toBe(true);
    expect(regexLore.selective).toBe(false);

    // activationPercent: null resets back to default (undefined / 100%).
    const clearedPercent = ws.patchFromAgent({
      upsertLoreEntries: [
        {
          name: '감정 안내',
          content: cbs,
          activationPercent: null,
        },
      ],
    });
    expect(
      clearedPercent.summary.loreEntries.find((e) => e.name === '감정 안내')?.activationPercent,
    ).toBeUndefined();
  });

  it('persists multiple cards with source links across restarts, supports switching and deletion', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'risu-cards-persist-'));
    tempDirs.push(dir);
    const cardsDir = path.join(dir, 'risu-cards');

    const makeWs = () =>
      new RisuWorkspace(
        {
          root: dir,
          listGenerations: async () => [],
          findGeneration: async () => {
            throw new Error('unused');
          },
          resolveProjectReal: async () => {
            throw new Error('unused');
          },
          readReferenceImages: async () => null,
          readImageDataUrl: async () => '',
        },
        {
          showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
          showSaveDialog: async () => ({ canceled: true, filePath: '' }),
        },
        undefined,
        { cardsDir },
      );

    const ws1 = makeWs();
    await ws1.initialize();
    const cardA = ws1.createFromDraft({
      name: '루나',
      fields: { description: '은발 아이돌', firstMessage: '안녕!' },
      loreEntries: [{ name: '무대', keys: ['무대'], content: '빛나는 공연장' }],
      source: { characterId: 'char-luna', folder: '라피스', projectId: 'proj-luna' },
    });
    const cardB = ws1.createNew('세라');
    expect(ws1.listCards().map((c) => c.id)).toEqual(
      expect.arrayContaining([cardA.sessionId, cardB.sessionId]),
    );

    // 카드 전환 후 디스크 플러시까지 완료
    const switched = await ws1.selectCard(cardA.sessionId);
    expect(switched.fields.name).toBe('루나');
    expect(switched.source?.characterId).toBe('char-luna');

    // 새 인스턴스로 재시작 복원 검증
    const ws2 = makeWs();
    await ws2.initialize();
    expect(ws2.listCards().length).toBe(2);
    expect(ws2.getSummary()?.sessionId).toBe(cardA.sessionId);
    expect(ws2.getSummary()?.fields.firstMessage).toBe('안녕!');
    expect(ws2.getSummary()?.loreEntries[0]?.name).toBe('무대');
    expect(ws2.getSummary()?.source?.folder).toBe('라피스');

    // 활성 카드 삭제 시 남은 카드로 자동 전환 + 디스크 파일 제거
    const afterDelete = await ws2.deleteCard(cardA.sessionId);
    expect(afterDelete.cards.length).toBe(1);
    expect(afterDelete.summary?.sessionId).toBe(cardB.sessionId);
    expect(afterDelete.summary?.fields.name).toBe('세라');
  });

  it('evicts inactive card sessions from RAM, debounces rapid edits, and reloads losslessly on switch', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'risu-cards-mem-'));
    tempDirs.push(dir);
    const cardsDir = path.join(dir, 'risu-cards');

    const ws = new RisuWorkspace(
      {
        root: dir,
        listGenerations: async () => [],
        findGeneration: async () => {
          throw new Error('unused');
        },
        resolveProjectReal: async () => {
          throw new Error('unused');
        },
        readReferenceImages: async () => null,
        readImageDataUrl: async () => '',
      },
      {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        showSaveDialog: async () => ({ canceled: true, filePath: '' }),
      },
      undefined,
      { cardsDir },
    );
    await ws.initialize();

    const a = ws.createNew('카드A');
    ws.updateFields({ ...a.fields, description: '첫 번째 메모' });
    ws.updateFields({ ...a.fields, description: '최종 메모' });
    expect(ws.hasPendingWrite()).toBe(true);
    expect(ws.cachedSessionCount()).toBe(1);

    const b = ws.createNew('카드B');
    ws.createNew('카드C');
    // 디스크 보관소가 있으면 비활성 카드 바이너리를 RAM에 남기지 않고 활성 카드 1개만 유지한다.
    expect(ws.cachedSessionCount()).toBe(1);

    const reloadedA = await ws.selectCard(a.sessionId);
    expect(reloadedA.fields.description).toBe('최종 메모');
    expect(ws.cachedSessionCount()).toBe(1);
    expect(ws.hasPendingWrite()).toBe(false);

    ws.close();
    expect(ws.cachedSessionCount()).toBe(0);
    await ws.flush();

    const reloadedB = await ws.selectCard(b.sessionId);
    expect(reloadedB.fields.name).toBe('카드B');
    expect(ws.cachedSessionCount()).toBe(1);
  });

  it('supports folders, custom card ordering, inline rename, duplicate, and layout undo across restarts', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'risu-cards-folders-'));
    tempDirs.push(dir);
    const cardsDir = path.join(dir, 'risu-cards');

    const makeWs = () =>
      new RisuWorkspace(
        {
          root: dir,
          listGenerations: async () => [],
          findGeneration: async () => {
            throw new Error('unused');
          },
          resolveProjectReal: async () => {
            throw new Error('unused');
          },
          readReferenceImages: async () => null,
          readImageDataUrl: async () => '',
        },
        {
          showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
          showSaveDialog: async () => ({ canceled: true, filePath: '' }),
        },
        undefined,
        { cardsDir },
      );

    const ws1 = makeWs();
    await ws1.initialize();
    const a = ws1.createNew('알파');
    const b = ws1.createNew('베타');
    const c = ws1.createNew('감마');
    // 새 카드는 맨 앞에 추가된다.
    expect(ws1.listCards().map((item) => item.id)).toEqual([c.sessionId, b.sessionId, a.sessionId]);

    // 순서 변경 후 활성 카드를 편집해도 사용자 순서가 뒤바뀌지 않는다.
    ws1.reorderCards([a.sessionId], a.sessionId, c.sessionId, false);
    expect(ws1.listCards().map((item) => item.id)).toEqual([a.sessionId, c.sessionId, b.sessionId]);
    ws1.updateFields({ ...c.fields, description: '수정됨' });
    expect(ws1.listCards().map((item) => item.id)).toEqual([a.sessionId, c.sessionId, b.sessionId]);

    // 폴더로 묶기 · 폴더 이름 변경 · 폴더에 끌어 넣기
    ws1.groupCardsIntoFolder([a.sessionId, b.sessionId], '시리즈 1');
    expect(ws1.listCards().map((item) => [item.id, item.folder])).toEqual([
      [a.sessionId, '시리즈 1'],
      [b.sessionId, '시리즈 1'],
      [c.sessionId, undefined],
    ]);
    ws1.renameCardFolder('시리즈 1', '메인 시리즈');
    ws1.moveCardsIntoFolder([c.sessionId], '메인 시리즈');
    expect(ws1.listCards().map((item) => item.folder)).toEqual([
      '메인 시리즈',
      '메인 시리즈',
      '메인 시리즈',
    ]);

    // 폴더 해제 후 실행 취소(레이아웃 복원)
    const beforeUngroup = ws1.listCards().map((item) => ({ id: item.id, folder: item.folder }));
    ws1.ungroupCardFolder('메인 시리즈');
    expect(ws1.listCards().every((item) => item.folder === undefined)).toBe(true);
    ws1.restoreCardLayout(beforeUngroup);
    expect(ws1.listCards().every((item) => item.folder === '메인 시리즈')).toBe(true);

    // 비활성 카드 이름 변경 + 복제(같은 폴더 상속, 원본 바로 아래 배치)
    await ws1.renameCard(a.sessionId, '알파 리뉴얼');
    const duplicated = await ws1.duplicateCard(a.sessionId);
    expect(duplicated.summary.fields.name).toBe('알파 리뉴얼 복사본');
    expect(duplicated.cards[0].id).toBe(a.sessionId);
    expect(duplicated.cards[1].id).toBe(duplicated.summary.sessionId);
    expect(duplicated.cards[1].folder).toBe('메인 시리즈');

    await ws1.flush();

    // 재시작 후 폴더·순서·이름 변경·복제 카드가 그대로 복원된다.
    const ws2 = makeWs();
    await ws2.initialize();
    expect(ws2.listCards().map((item) => [item.name, item.folder])).toEqual([
      ['알파 리뉴얼', '메인 시리즈'],
      ['알파 리뉴얼 복사본', '메인 시리즈'],
      ['베타', '메인 시리즈'],
      ['감마', '메인 시리즈'],
    ]);
    const loadedA = await ws2.selectCard(a.sessionId);
    expect(loadedA.fields.name).toBe('알파 리뉴얼');
  });

  it('round-trips modern RisuAI V3 fields and lorebook options cleanly in CHARX', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nai-risu-v3-'));
    tempDirs.push(dir);
    const outCharx = path.join(dir, 'v3-out.charx');

    const ws = new RisuWorkspace(
      {
        root: dir,
        listGenerations: async () => [],
        findGeneration: async () => {
          throw new Error('unused');
        },
        resolveProjectReal: async () => {
          throw new Error('unused');
        },
        readReferenceImages: async () => null,
        readImageDataUrl: async () => '',
      },
      {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        showSaveDialog: async () => ({ canceled: false, filePath: outCharx }),
      },
    );

    const created = ws.createNew('루나');
    ws.updateFields({
      ...created.fields,
      nickname: '루나짱',
      creator: 'amagi',
      characterVersion: '2.0',
      tags: ['idol', 'ocean'],
      description: '바다 아이돌 캐릭터 설명',
      firstMessage: '안녕, 오늘 공연 보러 왔어?',
      alternateGreetings: ['백스테이지에서 만났다.'],
      exampleMessage: '<START>\n{{user}}: 안녕\n{{char}}: 반가워!',
      systemPrompt: 'Maintain ocean idol tone.',
      postHistoryInstructions: '글로벌 노트 덮어쓰기 내용',
      creatorNotes: '제작자 코멘트',
      additionalText: '추가 디스크립션 단락',
      depthPromptDepth: 4,
      depthPromptText: '깊이 프롬프트 지시',
      backgroundHTML: '<style>.bg { color: #fff; }</style>',
      defaultVariables: 'affection=10',
      customModuleToggle: 'cot=COT 토글',
    });
    ws.updateLorebook('루나 로어북', [
      {
        uid: 'new:1',
        name: '공연장',
        keys: ['무대', 'stage'],
        secondaryKeys: ['공연'],
        content: '해변 야외 공연장',
        enabled: true,
        constant: false,
        selective: true,
        useRegex: false,
        insertionOrder: 100,
        activationPercent: 75,
      },
      {
        uid: 'new:2',
        name: '정규식 규칙',
        keys: ['/노래(해|불러)/i'],
        secondaryKeys: [],
        content: '노래 가사 스타일 규칙',
        enabled: true,
        constant: false,
        selective: false,
        useRegex: true,
        insertionOrder: 120,
      },
    ]);

    const exportedPath = await ws.exportCard('charx');
    expect(exportedPath).toBe(outCharx);

    const repacked = unzipSync(new Uint8Array(await fs.readFile(outCharx)));
    const parsedCard = JSON.parse(utf8Dec.decode(repacked['card.json'])) as {
      data: {
        nickname: string;
        mes_example: string;
        post_history_instructions: string;
        extensions: {
          risuai: {
            additionalText: string;
            backgroundHTML: string;
            defaultVariables: string;
            toggles: string;
          };
          depth_prompt: { depth: number; prompt: string };
        };
        character_book: {
          entries: Array<{
            name: string;
            comment: string;
            secondary_keys?: string[];
            selective: boolean;
            use_regex: boolean;
            insertion_order: number;
            extensions: { risu_activationPercent?: number };
          }>;
        };
      };
    };

    expect(parsedCard.data.nickname).toBe('루나짱');
    expect(parsedCard.data.mes_example).toContain('<START>');
    expect(parsedCard.data.post_history_instructions).toBe('글로벌 노트 덮어쓰기 내용');
    expect(parsedCard.data.extensions.risuai.additionalText).toBe('추가 디스크립션 단락');
    expect(parsedCard.data.extensions.risuai.backgroundHTML).toBe(
      '<style>.bg { color: #fff; }</style>',
    );
    expect(parsedCard.data.extensions.risuai.defaultVariables).toBe('affection=10');
    expect(parsedCard.data.extensions.risuai.toggles).toBe('cot=COT 토글');
    expect(parsedCard.data.extensions.depth_prompt).toEqual({
      depth: 4,
      prompt: '깊이 프롬프트 지시',
    });

    const [e1, e2] = parsedCard.data.character_book.entries;
    expect(e1.comment).toBe('공연장');
    expect(e1.selective).toBe(true);
    expect(e1.secondary_keys).toEqual(['공연']);
    expect(e1.extensions.risu_activationPercent).toBe(75);
    expect(e2.use_regex).toBe(true);
    expect(e2.insertion_order).toBe(120);

    // 다시 열었을 때도 모든 필드가 그대로 복원된다.
    const reloaded = ws.openFromBytes('v3-out.charx', new Uint8Array(await fs.readFile(outCharx)));
    expect(reloaded.fields.nickname).toBe('루나짱');
    expect(reloaded.fields.exampleMessage).toContain('<START>');
    expect(reloaded.fields.postHistoryInstructions).toBe('글로벌 노트 덮어쓰기 내용');
    expect(reloaded.fields.additionalText).toBe('추가 디스크립션 단락');
    expect(reloaded.fields.depthPromptDepth).toBe(4);
    expect(reloaded.fields.depthPromptText).toBe('깊이 프롬프트 지시');
    expect(reloaded.fields.backgroundHTML).toBe('<style>.bg { color: #fff; }</style>');
    expect(reloaded.fields.defaultVariables).toBe('affection=10');
    expect(reloaded.fields.customModuleToggle).toBe('cot=COT 토글');
    expect(reloaded.loreEntries[0].selective).toBe(true);
    expect(reloaded.loreEntries[0].secondaryKeys).toEqual(['공연']);
    expect(reloaded.loreEntries[0].activationPercent).toBe(75);
    expect(reloaded.loreEntries[1].useRegex).toBe(true);
  });
});
