import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiTools, type AiToolsLibraryPort } from '../../electron/services/AiTools';
import { RisuWorkspace } from '../../electron/services/RisuWorkspace';
import { TagDictionaryService } from '../../electron/services/TagDictionary';
import type { AgentSessionState } from '../../src/core/ai/types';
import type {
  GenerationJobSnapshot,
  GenerationRecord,
  Library,
  QueueSnapshot,
} from '../../src/core/domain/types';
import {
  createDefaultLibrary,
  createEmotionSet,
  createProject,
} from '../../src/core/model/defaults';
import { estimateJobAnlas } from '../../src/core/providers/NaiCost';
import { toQueueView } from '../../src/core/jobs/QueueView';

const tempDirs: string[] = [];
const sharedTagDictionary = new TagDictionaryService({
  searchDirs: [process.cwd()],
  idleUnloadMs: 0,
});

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeFixture(
  initial?: (lib: Library) => void,
  options?: { getAgentState?: () => AgentSessionState | null },
) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ai-tools-'));
  tempDirs.push(root);
  let current = createDefaultLibrary();
  const project = createProject('리나', {
    presetId: current.presets[0].id,
    emotionSetId: current.emotionSets[0].id,
    referenceId: '',
    mode: 'txt2img',
  });
  current.projects.push(project);
  initial?.(current);

  const records = new Map<string, GenerationRecord[]>();
  const events: string[] = [];
  const queueState: QueueSnapshot = {
    paused: false,
    updatedAt: new Date().toISOString(),
    jobs: [],
  };
  const enqueuedJobs: GenerationJobSnapshot[] = [];

  const library: AiToolsLibraryPort = {
    root,
    readCurrent: async () => current,
    save: async (next) => {
      current = structuredClone(next);
    },
    listGenerations: async (projectId) => records.get(projectId) ?? [],
    resolveProjectReal: async (projectId, relative) =>
      path.join(root, 'projects', projectId, relative),
    projectDir: (projectId) => path.join(root, 'projects', projectId),
    emotionOutputDir: (projectId, kind, folder) =>
      path.join(root, 'projects', projectId, 'outputs', kind, folder),
    toProjectRelative: (projectId, absolute) =>
      path.relative(path.join(root, 'projects', projectId), absolute).replaceAll('\\', '/'),
    addGeneration: async (record) => {
      records.set(record.projectId, [...(records.get(record.projectId) ?? []), record]);
    },
    prepareInputs: async () => {
      throw new Error('unused');
    },
    prepareAidInput: async () => {
      throw new Error('unused');
    },
  };

  const queue = {
    getSnapshot: () => structuredClone(queueState),
    pause: vi.fn(async () => {
      events.push('pause');
      queueState.paused = true;
      return structuredClone(queueState);
    }),
  };

  const account = {
    latest: {
      stored: true,
      secureStorageAvailable: true,
      tier: 3,
      anlas: 1000,
    },
  };

  const requests = {
    estimate: vi.fn(async (request: unknown) => {
      const { jobs } = request as { jobs: GenerationJobSnapshot[] };
      return jobs.reduce((sum, job) => sum + estimateJobAnlas(job, account.latest), 0);
    }),
    enqueue: vi.fn(async (request: unknown) => {
      events.push('enqueue');
      const { jobs } = request as { jobs: GenerationJobSnapshot[] };
      enqueuedJobs.push(...jobs);
      return { snapshot: toQueueView(queueState) };
    }),
  };

  const risu = new RisuWorkspace(
    {
      root,
      findGeneration: async (projectId, generationId) => {
        const found = (records.get(projectId) ?? []).find((r) => r.id === generationId);
        if (!found) throw new Error('missing');
        return found;
      },
      listGenerations: library.listGenerations,
      resolveProjectReal: library.resolveProjectReal,
      readReferenceImages: async () => null,
      readImageDataUrl: async () => '',
    },
    {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true, filePath: '' }),
    },
  );

  const onLibraryChanged = vi.fn();
  const onGenerationAdded = vi.fn();
  const tools = new AiTools({
    library,
    queue,
    requests,
    account,
    risu,
    getAgentState: options?.getAgentState,
    tagDictionary: sharedTagDictionary,
    onLibraryChanged,
    onGenerationAdded,
  });

  return {
    root,
    project,
    tools,
    risu,
    getLibrary: () => current,
    records,
    queue,
    requests,
    events,
    enqueuedJobs,
    onLibraryChanged,
    onGenerationAdded,
  };
}

describe('AiTools', () => {
  it('작업·라이브러리 조회 및 캐릭터·씬 모음 쓰기와 실행 취소가 동작한다', async () => {
    const fixture = await makeFixture();
    const list = await fixture.tools.callTool('list_projects', {});
    expect(list.isError).toBeUndefined();
    expect((list.data as { total: number }).total).toBe(1);

    const charResult = await fixture.tools.callTool('upsert_character', {
      name: '리나',
      promptSets: [{ name: '교복', positive: '1girl, silver hair, school uniform', negative: '' }],
    });
    expect(charResult.isError).toBeUndefined();
    expect(fixture.getLibrary().characters).toHaveLength(1);
    expect(charResult.activity.undoable).toBe(true);

    const sceneResult = await fixture.tools.callTool('upsert_emotion_set', {
      name: '리나 씬 모음',
      mode: 'create',
      attachToProjectId: fixture.project.id,
      emotions: [
        { name: '기쁨', prompt: 'smile, happy' },
        { name: '슬픔', prompt: 'sad, teary eyes' },
      ],
    });
    expect(sceneResult.isError).toBeUndefined();
    expect(fixture.onLibraryChanged).toHaveBeenCalledTimes(2);
    const attachedId = (sceneResult.data as { emotionSetId: string }).emotionSetId;
    expect(fixture.getLibrary().projects[0].emotionSetId).toBe(attachedId);

    await fixture.tools.undoActivity(sceneResult.activity.id);
    expect(fixture.getLibrary().projects[0].emotionSetId).toBe(fixture.project.emotionSetId);
  });

  it('allowWrite가 꺼지면 쓰기 도구를 차단한다', async () => {
    const fixture = await makeFixture((lib) => {
      lib.settings.mcp.allowWrite = false;
    });
    const result = await fixture.tools.callTool('create_project', { name: '막힌 작업' });
    expect(result.isError).toBe(true);
    expect(fixture.getLibrary().projects).toHaveLength(1);
  });

  it('freeOnly는 유료 해상도·스텝을 차단하고, 무료 범위는 일시 중지 후 큐에 넣는다', async () => {
    const paidFixture = await makeFixture((lib) => {
      lib.presets[0].generation.steps = 35;
      lib.settings.mcp.freeOnly = true;
    });
    const blocked = await paidFixture.tools.callTool('enqueue_scenes', {
      projectId: paidFixture.project.id,
      emotionNames: ['기쁨'],
    });
    expect(blocked.isError).toBe(true);
    expect(String((blocked.data as { error: string }).error)).toContain('Opus 무료 범위만 허용');
    expect(paidFixture.requests.enqueue).not.toHaveBeenCalled();

    const freeFixture = await makeFixture((lib) => {
      lib.settings.mcp.freeOnly = true;
      lib.settings.mcp.pauseOnEnqueue = true;
    });
    const ok = await freeFixture.tools.callTool('enqueue_scenes', {
      projectId: freeFixture.project.id,
      emotionNames: ['기쁨', '슬픔'],
    });
    expect(ok.isError).toBeUndefined();
    expect(freeFixture.events).toEqual(['pause', 'enqueue']);
    expect(freeFixture.enqueuedJobs).toHaveLength(2);
  });

  it('maxBatchCount를 넘으면 큐 등록을 차단한다', async () => {
    const fixture = await makeFixture((lib) => {
      lib.settings.mcp.maxBatchCount = 3;
      const set = createEmotionSet(
        '많은 씬',
        Array.from({ length: 5 }, (_, index) => ({
          name: `씬${index + 1}`,
          prompt: `expr ${index + 1}`,
        })),
      );
      lib.emotionSets.push(set);
      lib.projects[0].emotionSetId = set.id;
    });
    const result = await fixture.tools.callTool('enqueue_scenes', {
      projectId: fixture.project.id,
    });
    expect(result.isError).toBe(true);
    expect(String((result.data as { error: string }).error)).toContain('1회 최대 생성 수');
  });

  it('export_project는 exports 폴더에 이미지를 저장하고 Risu 에셋 이름을 돌려준다', async () => {
    const fixture = await makeFixture();
    const emotion = fixture.getLibrary().emotionSets[0].emotions[0];
    const rel = path.join('outputs', 'txt2img', '중립', 'sample.png');
    const abs = path.join(fixture.root, 'projects', fixture.project.id, rel);
    const { mkdir, writeFile } = await import('node:fs/promises');
    await mkdir(path.dirname(abs), { recursive: true });
    const png = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 4,
        background: { r: 80, g: 140, b: 220, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    await writeFile(abs, png);

    fixture.records.set(fixture.project.id, [
      {
        id: 'rec-1',
        kind: 'txt2img',
        projectId: fixture.project.id,
        emotionId: emotion.id,
        emotionName: emotion.name,
        createdAt: new Date().toISOString(),
        file: rel,
        width: 16,
        height: 16,
        seed: 42,
        variantIndex: 1,
        presetName: '기본',
        characterName: '리나',
        promptSetName: '기본',
        emotionSetName: '기본 씬 6종',
        referenceName: '',
        prompt: 'test',
        negativePrompt: '',
        characterPrompt: '',
        characterNegativePrompt: '',
        emotionPrompt: emotion.prompt,
        settings: fixture.getLibrary().presets[0].generation,
      },
    ]);

    const exported = await fixture.tools.callTool('export_project', {
      projectId: fixture.project.id,
      format: 'webp',
      subfolder: 'rina-pack',
    });
    expect(exported.isError).toBeUndefined();
    const data = exported.data as {
      directory: string;
      count: number;
      files: string[];
      risuAssetNames: string[];
    };
    expect(data.count).toBe(1);
    expect(data.files[0]).toMatch(/\.webp$/);
    expect(data.risuAssetNames).toHaveLength(1);
    const written = await readdir(data.directory);
    expect(written).toEqual(data.files);
  });

  it('도구 카탈로그와 읽기 전용 도구 테스트 실행기를 안전하게 제공한다', async () => {
    const fixture = await makeFixture();
    const catalog = fixture.tools.getToolCatalog();
    expect(catalog.length).toBe(23);
    expect(catalog.filter((tool) => tool.readOnly).length).toBe(10);

    const res = await fixture.tools.testReadOnlyTool('list_projects', {});
    expect(res.ok).toBe(true);
    expect(fixture.tools.getActivities()).toHaveLength(0);

    await expect(
      fixture.tools.testReadOnlyTool('create_project', { name: '차단 테스트' }),
    ).rejects.toThrow('읽기 전용 도구');
  });

  it('기본 MCP 정책(allowRisuCardRead=false)에서는 열린 Risu 카드 접근을 차단하고 허용 시에만 연다', async () => {
    const blockedFixture = await makeFixture();
    const blockedRead = await blockedFixture.tools.callTool('get_open_risu_card', {});
    expect(blockedRead.isError).toBe(true);
    expect(String((blockedRead.data as { error: string }).error)).toContain('열린 Risu 카드 접근');

    const blockedWrite = await blockedFixture.tools.callTool('update_open_risu_card', {
      name: '변경 시도',
    });
    expect(blockedWrite.isError).toBe(true);

    const blockedAsset = await blockedFixture.tools.callTool('add_risu_asset', {
      assetName: 'Blush',
      imageBase64: 'AAAA',
    });
    expect(blockedAsset.isError).toBe(true);

    const allowedFixture = await makeFixture((lib) => {
      lib.settings.mcp.allowRisuCardRead = true;
    });
    const allowedRead = await allowedFixture.tools.callTool('get_open_risu_card', {});
    expect(allowedRead.isError).toBeUndefined();
    expect((allowedRead.data as { open: boolean }).open).toBe(false);
  });

  it('get_risu_card_guide는 allowRisuCardRead와 무관하게 조회되고 언어 설정·기본/커스텀 지침과 강조 자제 규칙을 반영한다', async () => {
    const fixture = await makeFixture((lib) => {
      lib.settings.mcp.allowRisuCardRead = false;
      lib.settings.agent.risuCardLanguage = 'ko';
      lib.settings.agent.risuGuideLanguage = 'auto';
    });

    const koRes = await fixture.tools.callTool('get_risu_card_guide', {});
    expect(koRes.isError).toBeUndefined();
    const koData = koRes.data as {
      language: string;
      isCustomBase: boolean;
      hasCustom: boolean;
      guide: string;
    };
    expect(koData.language).toBe('ko');
    expect(koData.isCustomBase).toBe(false);
    expect(koData.hasCustom).toBe(false);
    expect(koData.guide).toContain('단일봇 기초 템플릿');
    expect(koData.guide).toContain('시뮬봇 기초 템플릿');
    expect(koData.guide).not.toMatch(/\*\*|`/);

    // 영문 카드 설정 시 auto 모드는 영문 기본 가이드를 반환한다.
    const enAutoFixture = await makeFixture((lib) => {
      lib.settings.agent.risuCardLanguage = 'en';
      lib.settings.agent.risuGuideLanguage = 'auto';
      lib.settings.agent.risuGuideCustom = '모든 대사는 간결하게 유지하십시오.';
    });
    const enRes = await enAutoFixture.tools.callTool('get_risu_card_guide', {});
    expect(enRes.isError).toBeUndefined();
    const enData = enRes.data as {
      language: string;
      isCustomBase: boolean;
      hasCustom: boolean;
      guide: string;
    };
    expect(enData.language).toBe('en');
    expect(enData.isCustomBase).toBe(false);
    expect(enData.hasCustom).toBe(true);
    expect(enData.guide).toContain('Single-Character Bot Base Template');
    expect(enData.guide).toContain('Simulation Bot Base Template');
    expect(enData.guide).toContain('## Custom Instructions\n모든 대사는 간결하게 유지하십시오.');
    expect(enData.guide).not.toMatch(/\*\*|`/);

    // 기본 가이드 수정본과 명시적 language 파라미터를 우선 적용한다.
    const customBaseFixture = await makeFixture((lib) => {
      lib.settings.agent.risuGuideLanguage = 'en';
      lib.settings.agent.risuGuidePromptKo = '# 내 한국어 가이드\n- 3인칭 평문 유지';
      lib.settings.agent.risuGuideCustom = '- 상태창 생략';
    });
    const overrideRes = await customBaseFixture.tools.callTool('get_risu_card_guide', {
      language: 'ko',
    });
    expect(overrideRes.isError).toBeUndefined();
    const overrideData = overrideRes.data as {
      language: string;
      isCustomBase: boolean;
      hasCustom: boolean;
      guide: string;
    };
    expect(overrideData.language).toBe('ko');
    expect(overrideData.isCustomBase).toBe(true);
    expect(overrideData.hasCustom).toBe(true);
    expect(overrideData.guide).toContain('# 내 한국어 가이드');
    expect(overrideData.guide).toContain('## 사용자 커스텀 지침\n- 상태창 생략');
  });

  it('import_scene_result로 외부 이미지를 씬 결과·썸네일·대표로 등록하고 비이미지·상대 경로를 차단한다', async () => {
    const fixture = await makeFixture();
    const emotion = fixture.getLibrary().emotionSets[0].emotions[0];
    const sampleJpg = await sharp({
      create: {
        width: 128,
        height: 192,
        channels: 3,
        background: { r: 220, g: 130, b: 170 },
      },
    })
      .jpeg({ quality: 90 })
      .toBuffer();
    const externalPath = path.join(fixture.root, 'nano-banana-out.jpg');
    await writeFile(externalPath, sampleJpg);

    const imported = await fixture.tools.callTool('import_scene_result', {
      projectId: fixture.project.id,
      emotionName: emotion.name,
      filePath: externalPath,
      sourceLabel: 'Nano Banana',
      prompt: 'blush, flustered',
      setFavorite: true,
    });
    expect(imported.isError).toBeUndefined();
    const data = imported.data as {
      generationId: string;
      file: string;
      width: number;
      height: number;
      favorite: boolean;
    };
    expect(data.width).toBe(128);
    expect(data.height).toBe(192);
    expect(data.favorite).toBe(true);
    expect(fixture.onGenerationAdded).toHaveBeenCalledTimes(1);
    expect(fixture.getLibrary().projects[0].favorites[emotion.id]).toBe(data.generationId);
    const savedRecords = fixture.records.get(fixture.project.id) ?? [];
    expect(savedRecords).toHaveLength(1);
    expect(savedRecords[0].presetName).toBe('Nano Banana');
    expect(
      (await stat(path.join(fixture.root, 'projects', fixture.project.id, data.file))).size,
    ).toBeGreaterThan(0);
    expect(
      (
        await stat(
          path.join(fixture.root, 'projects', fixture.project.id, savedRecords[0].thumbFile!),
        )
      ).size,
    ).toBeGreaterThan(0);

    // base64 반입 및 argsSummary 마스킹 검증
    const importedB64 = await fixture.tools.callTool('import_scene_result', {
      projectId: fixture.project.id,
      emotionId: emotion.id,
      imageBase64: `data:image/jpeg;base64,${sampleJpg.toString('base64')}`,
    });
    expect(importedB64.isError).toBeUndefined();
    expect(importedB64.activity.argsSummary).toContain('<base64');

    // 상대 경로 및 비이미지 파일 차단
    const relErr = await fixture.tools.callTool('import_scene_result', {
      projectId: fixture.project.id,
      emotionId: emotion.id,
      filePath: 'relative/file.png',
    });
    expect(relErr.isError).toBe(true);

    const badFile = path.join(fixture.root, 'not-an-image.txt');
    await writeFile(badFile, 'hello world');
    const badErr = await fixture.tools.callTool('import_scene_result', {
      projectId: fixture.project.id,
      emotionId: emotion.id,
      filePath: badFile,
    });
    expect(badErr.isError).toBe(true);
  });

  it('add_risu_asset으로 열린 Risu 카드에 외부 이미지를 추가·교체·이름 변경·초상화 지정할 수 있다', async () => {
    const fixture = await makeFixture((lib) => {
      lib.settings.mcp.allowRisuCardRead = true;
    });
    fixture.risu.createNew('루나 라피스');
    const samplePng = await sharp({
      create: {
        width: 96,
        height: 96,
        channels: 4,
        background: { r: 70, g: 160, b: 230, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    const imgPath = path.join(fixture.root, 'blush.png');
    await writeFile(imgPath, samplePng);

    const first = await fixture.tools.callTool('add_risu_asset', {
      assetName: 'Blush',
      filePath: imgPath,
      format: 'webp',
      setAsPortrait: true,
    });
    expect(first.isError).toBeUndefined();
    const firstData = first.data as {
      assetName: string;
      cbsTag: string;
      replaced: boolean;
      isPortrait: boolean;
      totalImageAssets: number;
    };
    expect(firstData.assetName).toBe('Blush');
    expect(firstData.cbsTag).toBe('{{img::Blush}}');
    expect(firstData.replaced).toBe(false);
    expect(firstData.isPortrait).toBe(true);

    const replaced = await fixture.tools.callTool('add_risu_asset', {
      assetName: 'Blush',
      filePath: imgPath,
      conflictMode: 'replace',
    });
    expect((replaced.data as { replaced: boolean }).replaced).toBe(true);

    const renamed = await fixture.tools.callTool('add_risu_asset', {
      assetName: 'Blush',
      filePath: imgPath,
      conflictMode: 'rename',
    });
    expect((renamed.data as { assetName: string }).assetName).toBe('Blush_2');
  });

  it('캐릭터 시트(profile)와 작업 폴더 시리즈 시트(upsert_folder_brief)가 get_project · list_library에 단일 원본으로 연동된다', async () => {
    const fixture = await makeFixture((lib) => {
      lib.projects[0].folder = '라피스';
    });
    const presetId = fixture.getLibrary().presets[0].id;
    const emotionSetId = fixture.getLibrary().emotionSets[0].id;

    // 1. 캐릭터 + 시트 생성
    const createdChar = await fixture.tools.callTool('upsert_character', {
      name: '리나',
      folder: '라피스',
      promptSets: [{ name: '기본', positive: '1girl, navy hair, aqua eyes', negative: '' }],
      profile: {
        summary: '차분한 마린 콘셉트 아이돌',
        appearance: '남색 업두 머리, 청록색 눈, 닻 장식 목걸이',
        personality: '부드럽게 웃지만 칭찬받으면 쉽게 당황함',
        preferredPresetId: presetId,
        preferredEmotionSetId: emotionSetId,
        sourceCardName: 'luna_lapis.charx',
      },
    });
    expect(createdChar.isError).toBeUndefined();
    const charId = (createdChar.data as { characterId: string }).characterId;

    // promptSets 없이 profile만 부분 갱신 가능
    const updatedProfile = await fixture.tools.callTool('upsert_character', {
      id: charId,
      name: '리나',
      profile: { styleNotes: '과한 웃음 대신 수줍은 표정 위주' },
    });
    expect(updatedProfile.isError).toBeUndefined();
    expect(fixture.getLibrary().characters[0].promptSets).toHaveLength(1);
    expect(fixture.getLibrary().characters[0].profile?.summary).toBe('차분한 마린 콘셉트 아이돌');
    expect(fixture.getLibrary().characters[0].profile?.styleNotes).toBe(
      '과한 웃음 대신 수줍은 표정 위주',
    );

    // 작업에 캐릭터 연결
    await fixture.tools.callTool('update_project', {
      projectId: fixture.project.id,
      characterIds: [charId],
    });

    // 2. 시리즈 시트 저장
    const savedBrief = await fixture.tools.callTool('upsert_folder_brief', {
      folder: '라피스',
      summary: '아이돌 유닛 루나 라피스 세계관',
      styleGuide: '청록/골드 무대 조명, 선명한 물광 채색',
      avoid: '어두운 호러 분위기 금지',
      preferredPresetId: presetId,
      preferredEmotionSetId: emotionSetId,
    });
    expect(savedBrief.isError).toBeUndefined();

    // 3. get_project · list_library에서 한 번에 조회
    const proj = await fixture.tools.callTool('get_project', { projectId: fixture.project.id });
    const projData = proj.data as {
      folderBrief?: { summary?: string; preferredPresetName?: string };
      characters: Array<{
        profile?: { summary?: string; styleNotes?: string; preferredEmotionSetName?: string };
      }>;
    };
    expect(projData.folderBrief?.summary).toBe('아이돌 유닛 루나 라피스 세계관');
    expect(projData.folderBrief?.preferredPresetName).toBe(fixture.getLibrary().presets[0].name);
    expect(projData.characters[0].profile?.summary).toBe('차분한 마린 콘셉트 아이돌');
    expect(projData.characters[0].profile?.styleNotes).toBe('과한 웃음 대신 수줍은 표정 위주');
    expect(projData.characters[0].profile?.preferredEmotionSetName).toBe(
      fixture.getLibrary().emotionSets[0].name,
    );

    const briefs = await fixture.tools.callTool('list_library', { section: 'folderBriefs' });
    const listData = briefs.data as {
      folderBriefs: Array<{ folder: string; projectCount: number; summary?: string }>;
    };
    expect(listData.folderBriefs).toHaveLength(1);
    expect(listData.folderBriefs[0]).toMatchObject({
      folder: '라피스',
      projectCount: 1,
      summary: '아이돌 유닛 루나 라피스 세계관',
    });

    // 4. 시리즈 시트 삭제 및 실행 취소
    const cleared = await fixture.tools.callTool('upsert_folder_brief', {
      folder: '라피스',
      clear: true,
    });
    expect(cleared.isError).toBeUndefined();
    expect(fixture.getLibrary().folderBriefs).toBeUndefined();
    await fixture.tools.undoActivity(cleared.activity.id);
    expect(fixture.getLibrary().folderBriefs?.['라피스']?.summary).toBe(
      '아이돌 유닛 루나 라피스 세계관',
    );
  });

  it('mcp.disabledTools에 지정한 개별 도구만 MCP 채널에서 차단하고 다른 도구·내장 에이전트는 유지한다', async () => {
    const fixture = await makeFixture((lib) => {
      lib.settings.mcp.disabledTools = ['create_project', 'get_queue_status'];
    });

    const blockedRead = await fixture.tools.callTool('get_queue_status', {});
    expect(blockedRead.isError).toBe(true);
    expect(String((blockedRead.data as { error: string }).error)).toContain('차단되어 있습니다');

    const blockedWrite = await fixture.tools.callTool('create_project', { name: '차단 작업' });
    expect(blockedWrite.isError).toBe(true);

    // 차단 목록에 없는 도구는 정상 동작
    const allowedRead = await fixture.tools.callTool('list_projects', {});
    expect(allowedRead.isError).toBeUndefined();

    // 내장 AI 에이전트 채널은 MCP 개별 차단 목록의 영향을 받지 않는다.
    const agentCall = await fixture.tools.callTool(
      'get_queue_status',
      {},
      {
        source: 'agent',
        allowWrite: true,
        allowGenerate: true,
        allowExport: true,
        allowImageTransfer: false,
        allowRisuCardRead: true,
        freeOnly: true,
        pauseOnEnqueue: true,
        maxBatchCount: 40,
      },
    );
    expect(agentCall.isError).toBeUndefined();
  });

  it('search_danbooru_tags · validate_prompt_tags 도구와 저장 시 사전 태그 검증(off/warn/strict)이 MCP·에이전트 공통으로 동작한다', async () => {
    const fixture = await makeFixture((lib) => {
      lib.settings.mcp.tagValidation = 'warn';
    });

    const searched = await fixture.tools.testReadOnlyTool('search_danbooru_tags', {
      queries: ['gray hair', 'twin tails'],
      limit: 5,
    });
    expect(searched.ok).toBe(true);
    const searchData = searched.data as {
      dictionarySize: number;
      results: Array<{ query: string; matches: Array<{ tag: string; matchedAlias?: string }> }>;
    };
    expect(searchData.dictionarySize).toBeGreaterThan(200_000);
    expect(
      searchData.results[0].matches.some(
        (m) => m.tag === 'grey hair' && m.matchedAlias === 'gray hair',
      ),
    ).toBe(true);
    expect(
      searchData.results[1].matches.some(
        (m) => m.tag === 'twintails' && m.matchedAlias === 'twin tails',
      ),
    ).toBe(true);

    const validated = await fixture.tools.callTool('validate_prompt_tags', {
      prompt: '1girl, long_hair, 1.2::smiling::, zzz_nonexistent_xyz_tag',
    });
    expect(validated.isError).toBeUndefined();
    const valData = validated.data as {
      valid: boolean;
      normalizedPrompt: string;
      unknownCount: number;
      aliasFixCount: number;
    };
    expect(valData.valid).toBe(false);
    expect(valData.unknownCount).toBe(1);
    expect(valData.aliasFixCount).toBeGreaterThanOrEqual(2);
    expect(valData.normalizedPrompt).toBe(
      '1girl, long hair, 1.2::smile::, zzz_nonexistent_xyz_tag',
    );

    // warn 모드: 별칭·밑줄 자동 정규화 + 저장 성공 + 경고 반환
    const warnSaved = await fixture.tools.callTool('upsert_character', {
      name: '태그테스트',
      promptSets: [
        {
          name: '기본',
          positive: '1girl, long_hair, 1.2::smiling::, zzz_nonexistent_xyz_tag',
          negative: '',
        },
      ],
    });
    expect(warnSaved.isError).toBeUndefined();
    expect(fixture.getLibrary().characters[0].promptSets[0].positive).toBe(
      '1girl, long hair, 1.2::smile::, zzz_nonexistent_xyz_tag',
    );
    const warnTagVal = (
      warnSaved.data as { tagValidation?: { unknownCount: number; aliasFixCount: number } }
    ).tagValidation;
    expect(warnTagVal?.unknownCount).toBe(1);
    expect(warnTagVal?.aliasFixCount).toBeGreaterThanOrEqual(2);

    // strict 모드: 미등록 태그가 있으면 MCP·내장 에이전트 모두 저장을 차단한다.
    const strictFixture = await makeFixture((lib) => {
      lib.settings.mcp.tagValidation = 'strict';
    });
    const strictBlockedMcp = await strictFixture.tools.callTool('upsert_emotion_set', {
      name: '엄격 테스트',
      emotions: [
        {
          name: '기쁨',
          prompt: 'smile, zzz_nonexistent_xyz_tag',
          slots: [[{ prompt: 'blush', characterPrompts: ['zzz_slot_unknown_tag'], enabled: true }]],
        },
      ],
    });
    expect(strictBlockedMcp.isError).toBe(true);
    expect(String((strictBlockedMcp.data as { error: string }).error)).toContain(
      '사전 태그 강제 모드',
    );
    expect(strictFixture.getLibrary().emotionSets).toHaveLength(1);

    const strictBlockedAgent = await strictFixture.tools.callTool(
      'upsert_piece_set',
      {
        name: '조각 엄격',
        pieces: [{ name: '의상', prompt: 'school uniform, zzz_nonexistent_xyz_tag', multi: false }],
      },
      {
        source: 'agent',
        allowWrite: true,
        allowGenerate: true,
        allowExport: true,
        allowImageTransfer: false,
        allowRisuCardRead: true,
        tagValidation: 'strict',
        freeOnly: true,
        pauseOnEnqueue: true,
        maxBatchCount: 40,
      },
    );
    expect(strictBlockedAgent.isError).toBe(true);
    expect(strictFixture.getLibrary().pieceSets).toHaveLength(0);

    // strict 모드라도 정식·별칭·예외 문법만 있으면 자동 정규화 후 저장된다.
    const strictOk = await strictFixture.tools.callTool('upsert_piece_set', {
      name: '조각 엄격',
      pieces: [
        {
          name: '의상',
          prompt: '1.15::smiling::, long_hair, <base.light>, year 2025, very aesthetic',
          multi: false,
        },
      ],
    });
    expect(strictOk.isError).toBeUndefined();
    expect(strictFixture.getLibrary().pieceSets[0].pieces[0].prompt).toBe(
      '1.15::smile::, long hair, <base.light>, year 2025, very aesthetic',
    );

    // off 모드: 정규화·차단 없이 원문 그대로 저장한다.
    const offFixture = await makeFixture((lib) => {
      lib.settings.mcp.tagValidation = 'off';
    });
    const offSaved = await offFixture.tools.callTool('upsert_character', {
      name: '끄기테스트',
      promptSets: [{ name: '기본', positive: 'long_hair, zzz_nonexistent_xyz_tag', negative: '' }],
    });
    expect(offSaved.isError).toBeUndefined();
    expect(offFixture.getLibrary().characters[0].promptSets[0].positive).toBe(
      'long_hair, zzz_nonexistent_xyz_tag',
    );
    expect((offSaved.data as { tagValidation?: unknown }).tagValidation).toBeUndefined();
  });

  it('외부 MCP는 이미지 외부 전송과 내장 에이전트 컨텍스트 읽기를 기본 차단하고 허용 시에만 반환한다', async () => {
    const agentState: AgentSessionState = {
      sessionId: 'session-1',
      sessionTitle: '리나 표정 정리',
      projectId: 'proj-1',
      projectName: '리나',
      running: false,
      stepCount: 1,
      maxSteps: 100,
      activeReferences: [
        { key: 'screen', source: 'screen', label: '리나 › 기쁨', detail: '자동 참고' },
      ],
      totalUsage: { inputTokens: 10, outputTokens: 5 },
      messages: [
        {
          id: 'm1',
          role: 'user',
          text: '기쁨 표정을 좀 더 밝게 다듬어 줘',
          timestamp: '2026-12-28T00:00:00Z',
        },
        {
          id: 'm2',
          role: 'assistant',
          text: 'smile 가중치를 1.1로 조정했습니다.',
          timestamp: '2026-12-28T00:00:05Z',
          steps: [
            {
              id: 's1',
              tool: 'upsert_emotion_set',
              kind: 'write',
              args: {},
              status: 'done',
              resultSummary: '씬 모음 저장 완료',
            },
          ],
        },
      ],
    };

    const { root, project, tools, records, getLibrary } = await makeFixture(undefined, {
      getAgentState: () => agentState,
    });

    // 1. 기본 MCP 정책에서는 get_agent_context 차단
    const blockedContext = await tools.callTool('get_agent_context', {});
    expect(blockedContext.isError).toBe(true);
    expect(String((blockedContext.data as { error: string }).error)).toContain(
      '내장 에이전트 컨텍스트 읽기',
    );

    // 2. 기본 MCP 정책에서는 get_scene_results의 이미지 외부 전송 차단
    const imageDir = path.join(root, 'projects', project.id);
    await mkdir(imageDir, { recursive: true });
    const imageFile = path.join(imageDir, 'sample.png');
    await writeFile(
      imageFile,
      await sharp({
        create: {
          width: 64,
          height: 64,
          channels: 4,
          background: { r: 120, g: 80, b: 200, alpha: 1 },
        },
      })
        .png()
        .toBuffer(),
    );
    records.set(project.id, [
      {
        id: 'rec-1',
        kind: 'txt2img',
        projectId: project.id,
        emotionId: 'e1',
        emotionName: '기쁨',
        createdAt: '2026-12-28T00:00:00Z',
        file: 'sample.png',
        width: 64,
        height: 64,
        seed: 123,
        variantIndex: 1,
        presetName: '기본',
        characterName: '리나',
        promptSetName: '기본',
        emotionSetName: '기본 씬 6종',
        referenceName: '',
        prompt: '1girl, smile',
        negativePrompt: '',
        characterPrompt: '',
        characterNegativePrompt: '',
        emotionPrompt: 'smile',
        settings: getLibrary().presets[0].generation,
      },
    ]);
    const blockedThumb = await tools.callTool('get_scene_results', {
      projectId: project.id,
      includeThumbnails: true,
    });
    expect(blockedThumb.isError).toBeUndefined();
    expect(blockedThumb.images).toBeUndefined();
    expect(
      String((blockedThumb.data as { thumbnailsSkipped?: string }).thumbnailsSkipped),
    ).toContain('MCP 연결 · 권한');

    // 3. 명시적으로 허용하면 이미지 썸네일과 내장 에이전트 컨텍스트를 반환
    getLibrary().settings.mcp.allowImageTransfer = true;
    getLibrary().settings.mcp.allowAgentContextRead = true;

    const allowedThumb = await tools.callTool('get_scene_results', {
      projectId: project.id,
      includeThumbnails: true,
    });
    expect(allowedThumb.images).toHaveLength(1);

    const allowedContext = await tools.callTool('get_agent_context', {
      limit: 5,
      includeToolSummaries: true,
    });
    expect(allowedContext.isError).toBeUndefined();
    expect(allowedContext.data).toMatchObject({
      available: true,
      sessionId: 'session-1',
      sessionTitle: '리나 표정 정리',
      projectName: '리나',
      totalMessages: 2,
      activeReferences: [{ source: 'screen', label: '리나 › 기쁨', detail: '자동 참고' }],
    });
    const ctxMessages = (
      allowedContext.data as { messages: Array<{ role: string; tools?: unknown[] }> }
    ).messages;
    expect(ctxMessages).toHaveLength(2);
    expect(ctxMessages[1].tools).toHaveLength(1);
  });
});
