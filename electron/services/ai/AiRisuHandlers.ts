import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp, { type Metadata } from 'sharp';
import type { z } from 'zod';
import type {
  Emotion,
  ExportScope,
  GenerationKind,
  GenerationRecord,
  Library as LibraryData,
} from '../../../src/core/domain/types';
import { DEFAULT_GENERATION_SETTINGS, resolveProject } from '../../../src/core/model/defaults';
import { sanitizeFilenameStem } from '../../../src/core/output/OutputFilename';
import { buildRisuCardGuide } from '../../../src/core/ai/risuCardGuide';
import {
  buildRisuDraftFromCharacter,
  buildRisuDraftFromFolder,
} from '../../../src/core/risu/RisuSheetBridge';
import type { RisuCardSourceLink } from '../../../src/core/risu/types';
import type { AiToolsDeps } from '../AiTools';
import { atomicWrite, uniquePath } from '../fsUtils';
import { encodeForStorage, makeThumbnail } from '../Images';
import type {
  addRisuAssetArgsSchema,
  buildRisuCardFromSheetArgsSchema,
  getRisuCardGuideArgsSchema,
  importSceneResultArgsSchema,
  updateOpenRisuCardArgsSchema,
} from './AiToolSchemas';

const MAX_EXTERNAL_IMAGE_BYTES = 32 * 1024 * 1024;
const ALLOWED_IMAGE_FORMATS = new Set(['png', 'jpeg', 'webp', 'avif', 'gif']);

export type ExportRecordPicker = (
  emotions: Emotion[],
  records: GenerationRecord[],
  favorites: Record<string, string>,
  comboFavorites: Record<string, Record<string, string>> | undefined,
  target: 'favorite' | 'latest',
  scope: ExportScope,
) => Array<{
  emotion: Emotion;
  number: number;
  record: GenerationRecord;
}>;

async function readExternalImageBuffer(input: {
  filePath?: string;
  imageBase64?: string;
}): Promise<{ buffer: Buffer; width: number; height: number; format: string }> {
  if (!input.filePath && !input.imageBase64) {
    throw new Error('filePath 또는 imageBase64 중 하나를 지정하십시오.');
  }
  if (input.filePath && input.imageBase64) {
    throw new Error('filePath와 imageBase64는 동시에 지정할 수 없습니다.');
  }

  let raw: Buffer;
  if (input.filePath) {
    if (!path.isAbsolute(input.filePath)) {
      throw new Error('filePath는 절대 경로여야 합니다.');
    }
    const stat = await fs.stat(input.filePath).catch(() => null);
    if (!stat || !stat.isFile()) {
      throw new Error(`이미지 파일을 찾을 수 없습니다: ${input.filePath}`);
    }
    if (stat.size <= 0 || stat.size > MAX_EXTERNAL_IMAGE_BYTES) {
      throw new Error('이미지 파일 크기는 1바이트 이상 32MB 이하여야 합니다.');
    }
    raw = await fs.readFile(input.filePath);
  } else {
    const cleaned = input.imageBase64!.trim().replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
    if (!cleaned) throw new Error('imageBase64 데이터가 비어 있습니다.');
    raw = Buffer.from(cleaned, 'base64');
    if (raw.length <= 0 || raw.length > MAX_EXTERNAL_IMAGE_BYTES) {
      throw new Error('이미지 데이터 크기는 1바이트 이상 32MB 이하여야 합니다.');
    }
  }

  let meta: Metadata;
  try {
    meta = await sharp(raw).metadata();
  } catch {
    throw new Error('지원하는 래스터 이미지(PNG·JPEG·WebP·AVIF·GIF)가 아닙니다.');
  }
  const format = meta.format ?? '';
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!ALLOWED_IMAGE_FORMATS.has(format)) {
    throw new Error(`지원하지 않는 이미지 형식입니다: ${format || '알 수 없음'}`);
  }
  if (width < 16 || height < 16 || width > 8192 || height > 8192) {
    throw new Error(`이미지 크기(${width}×${height})가 허용 범위(16~8192px)를 벗어납니다.`);
  }
  return { buffer: raw, width, height, format };
}

export async function handleGetRisuCardGuide(
  deps: AiToolsDeps,
  args: z.infer<typeof getRisuCardGuideArgsSchema>,
) {
  const library = await deps.library.readCurrent();
  const result = buildRisuCardGuide(library.settings.agent, args.language);
  const langLabel = result.language === 'ko' ? '한국어' : '영문';
  return {
    data: result,
    summary: `Risu 카드 작성 가이드(${langLabel}${result.hasCustom ? ' + 커스텀 지침' : ''})를 조회했습니다.`,
  };
}

export async function handleGetOpenRisuCard(deps: AiToolsDeps) {
  const summary = deps.risu?.getSummary();
  if (!summary) {
    return {
      data: { open: false, message: '현재 Risu 카드 탭에 열려 있는 카드가 없습니다.' },
      summary: '열려 있는 Risu 카드가 없습니다.',
    };
  }
  return {
    data: {
      open: true,
      sourceName: summary.sourceName,
      format: summary.format,
      dirty: summary.dirty,
      fields: summary.fields,
      lorebookName: summary.lorebookName,
      loreEntries: summary.loreEntries.slice(0, 60).map((entry) => ({
        name: entry.name,
        keys: entry.keys,
        secondaryKeys: entry.secondaryKeys,
        enabled: entry.enabled,
        constant: entry.constant,
        selective: entry.selective,
        useRegex: entry.useRegex,
        insertionOrder: entry.insertionOrder,
        ...(entry.activationPercent !== undefined
          ? { activationPercent: entry.activationPercent }
          : {}),
        content: entry.content.slice(0, 1200),
      })),
      imageAssetNames: summary.assets
        .filter((item) => item.isImage)
        .map((item) => ({ name: item.name, type: item.type, ext: item.ext })),
      preservedExtras: summary.preservedExtras,
    },
    summary: `열려 있는 Risu 카드 「${summary.fields.name || summary.sourceName}」 정보를 조회했습니다.`,
  };
}

export async function handleUpdateOpenRisuCard(
  deps: AiToolsDeps,
  args: z.infer<typeof updateOpenRisuCardArgsSchema>,
) {
  if (!deps.risu?.getSummary()) {
    throw new Error('현재 Risu 카드 탭에 열려 있는 카드가 없습니다. 먼저 카드를 여십시오.');
  }
  const { upsertLoreEntries, ...fields } = args;
  const { summary, changes } = deps.risu.patchFromAgent({
    fields,
    upsertLoreEntries,
  });
  return {
    data: {
      name: summary.fields.name,
      dirty: summary.dirty,
      changes,
      loreCount: summary.loreEntries.length,
    },
    summary: `Risu 카드 「${summary.fields.name}」을(를) 수정했습니다 (${changes.join(', ') || '변경 없음'}).`,
  };
}

export async function handleImportSceneResult(
  deps: AiToolsDeps,
  args: z.infer<typeof importSceneResultArgsSchema>,
) {
  if (
    !deps.library.projectDir ||
    !deps.library.emotionOutputDir ||
    !deps.library.toProjectRelative ||
    !deps.library.addGeneration
  ) {
    throw new Error('현재 환경에서는 외부 씬 이미지 반입을 지원하지 않습니다.');
  }

  const before = structuredClone(await deps.library.readCurrent());
  const next = structuredClone(before);
  const project = next.projects.find((item) => item.id === args.projectId);
  if (!project) throw new Error('지정한 작업을 찾을 수 없습니다.');

  const resolved = resolveProject(next, project);
  const emotionSet = resolved.emotionSet;
  if (!emotionSet) throw new Error('작업에 연결된 씬 모음이 없습니다.');

  const emotion = args.emotionId
    ? emotionSet.emotions.find((item) => item.id === args.emotionId)
    : args.emotionName
      ? (emotionSet.emotions.find((item) => item.name === args.emotionName) ??
        emotionSet.emotions.find(
          (item) => item.name.toLowerCase() === args.emotionName!.toLowerCase(),
        ))
      : undefined;
  if (!emotion) {
    throw new Error(
      `지정한 씬을 찾을 수 없습니다. 사용 가능한 씬 예: ${emotionSet.emotions
        .slice(0, 10)
        .map((item) => item.name)
        .join(', ')}`,
    );
  }

  const decoded = await readExternalImageBuffer({
    filePath: args.filePath,
    imageBase64: args.imageBase64,
  });
  const png = await sharp(decoded.buffer).png().toBuffer();
  const storageFormat = next.settings.storageFormat ?? 'png';
  const stored = await encodeForStorage(png, storageFormat);

  const existingRecords = await deps.library.listGenerations(project.id);
  const sameSceneCount = existingRecords.filter((item) => item.emotionId === emotion.id).length;
  const generationId = randomUUID();
  const createdAt = new Date().toISOString();
  const stem = sanitizeFilenameStem(
    `${emotion.name}_ext_${String(sameSceneCount + 1).padStart(2, '0')}`,
  );
  const kind: GenerationKind = 'txt2img';
  const outputPath = await uniquePath(
    deps.library.emotionOutputDir(project.id, kind, emotion.name),
    stem,
    stored.extension,
  );
  const thumbPath = path.join(
    deps.library.projectDir(project.id),
    'thumbs',
    `${generationId}.webp`,
  );
  await atomicWrite(outputPath, stored.buffer);
  await atomicWrite(thumbPath, await makeThumbnail(png));

  const firstChar = resolved.characters[0];
  const generationSettings = resolved.preset?.generation ?? DEFAULT_GENERATION_SETTINGS;
  const sourceLabel = args.sourceLabel || '외부 생성 (MCP)';
  const record: GenerationRecord = {
    id: generationId,
    kind,
    projectId: project.id,
    emotionId: emotion.id,
    emotionName: emotion.name,
    createdAt,
    file: deps.library.toProjectRelative(project.id, outputPath),
    thumbFile: deps.library.toProjectRelative(project.id, thumbPath),
    width: decoded.width,
    height: decoded.height,
    seed: 0,
    variantIndex: sameSceneCount + 1,
    presetName: sourceLabel,
    characterName: firstChar?.character.name ?? project.name,
    promptSetName: firstChar?.promptSet.name ?? '',
    emotionSetName: emotionSet.name,
    referenceName: resolved.reference?.name ?? '',
    prompt: args.prompt ?? emotion.prompt,
    negativePrompt: emotion.negative ?? '',
    characterPrompt: firstChar?.promptSet.positive ?? '',
    characterNegativePrompt: firstChar?.promptSet.negative ?? '',
    emotionPrompt: emotion.prompt,
    ...(emotion.negative ? { emotionNegative: emotion.negative } : {}),
    settings: structuredClone(generationSettings),
    anlasSpent: 0,
    anlasEstimate: 0,
  };

  await deps.library.addGeneration(record);
  deps.onGenerationAdded?.(record);

  let afterLibrary: LibraryData | undefined;
  if (args.setFavorite) {
    project.favorites[emotion.id] = record.id;
    project.updatedAt = createdAt;
    await deps.library.save(next);
    afterLibrary = next;
  }

  return {
    projectId: project.id,
    projectName: project.name,
    ...(afterLibrary ? { beforeLibrary: before, afterLibrary } : {}),
    data: {
      projectId: project.id,
      emotionId: emotion.id,
      emotionName: emotion.name,
      generationId: record.id,
      file: record.file,
      width: record.width,
      height: record.height,
      sourceLabel,
      favorite: args.setFavorite,
    },
    summary: `작업 「${project.name}」 씬 「${emotion.name}」에 외부 이미지를 등록했습니다${args.setFavorite ? ' (대표 지정)' : ''}.`,
  };
}

export async function handleAddRisuAsset(
  deps: AiToolsDeps,
  args: z.infer<typeof addRisuAssetArgsSchema>,
) {
  if (!deps.risu?.getSummary() || !deps.risu.addAssetFromBuffer) {
    throw new Error('현재 Risu 카드 탭에 열려 있는 카드가 없습니다. 먼저 카드를 여십시오.');
  }
  const decoded = await readExternalImageBuffer({
    filePath: args.filePath,
    imageBase64: args.imageBase64,
  });
  const added = await deps.risu.addAssetFromBuffer({
    buffer: decoded.buffer,
    assetName: args.assetName,
    format: args.format,
    quality: args.quality,
    conflictMode: args.conflictMode,
    setAsPortrait: args.setAsPortrait,
  });
  const totalImageAssets = added.summary.assets.filter((item) => item.isImage).length;
  return {
    data: {
      cardName: added.summary.fields.name || added.summary.sourceName,
      assetId: added.assetId,
      assetName: added.assetName,
      format: added.format,
      width: decoded.width,
      height: decoded.height,
      byteSize: added.byteSize,
      replaced: added.replaced,
      isPortrait: added.isPortrait,
      cbsTag: `{{img::${added.assetName}}}`,
      totalImageAssets,
    },
    summary: `Risu 카드 「${added.summary.fields.name || added.summary.sourceName}」에 에셋 「${added.assetName}」을(를) ${added.replaced ? '교체' : '추가'}했습니다.`,
  };
}

export async function handleBuildRisuCardFromSheet(
  deps: AiToolsDeps,
  args: z.infer<typeof buildRisuCardFromSheetArgsSchema>,
  pickExportRecords: ExportRecordPicker,
) {
  if (!deps.risu?.createFromDraft) {
    throw new Error('현재 환경에서는 Risu 카드 초안 생성을 지원하지 않습니다.');
  }
  const library = await deps.library.readCurrent();
  const character = args.characterId
    ? library.characters.find((item) => item.id === args.characterId)
    : args.characterName
      ? library.characters.find((item) => item.name === args.characterName)
      : undefined;

  if (!character && !args.folder) {
    throw new Error('characterId, characterName 또는 folder 중 하나를 지정하십시오.');
  }

  let sourceKind: 'character' | 'folder';
  let draft;
  if (character) {
    sourceKind = 'character';
    const brief = character.folder ? library.folderBriefs?.[character.folder] : undefined;
    draft = buildRisuDraftFromCharacter(character, brief);
  } else {
    sourceKind = 'folder';
    const folder = args.folder!;
    const brief = library.folderBriefs?.[folder];
    const memberCharIds = new Set<string>();
    for (const proj of library.projects) {
      if (proj.folder === folder) {
        for (const slot of proj.characters) memberCharIds.add(slot.characterId);
      }
    }
    const memberChars = library.characters.filter(
      (item) => item.folder === folder || memberCharIds.has(item.id),
    );
    if (!brief && !memberChars.length) {
      throw new Error(`폴더 「${folder}」에 시리즈 시트나 캐릭터가 없습니다.`);
    }
    draft = buildRisuDraftFromFolder(folder, brief, memberChars);
  }

  const targetProject = args.projectId
    ? library.projects.find((item) => item.id === args.projectId)
    : character
      ? library.projects.find((item) =>
          item.characters.some((slot) => slot.characterId === character.id),
        )
      : library.projects.find((item) => item.folder === args.folder);
  const sourceLink: RisuCardSourceLink = {
    ...(character ? { characterId: character.id } : {}),
    ...(character?.folder || args.folder ? { folder: character?.folder ?? args.folder } : {}),
    ...(targetProject ? { projectId: targetProject.id } : {}),
  };

  let summary = deps.risu.createFromDraft({
    ...draft,
    ...(Object.keys(sourceLink).length ? { source: sourceLink } : {}),
  });
  let packedScenes = 0;
  let cbsTags: string[] = [];

  if (args.packScenes && deps.risu.packProjectScenes && targetProject) {
    const emotionSet = library.emotionSets.find((item) => item.id === targetProject.emotionSetId);
    const records = await deps.library.listGenerations(targetProject.id);
    if (emotionSet && records.length) {
      const picks = pickExportRecords(
        emotionSet.emotions,
        records,
        targetProject.favorites,
        targetProject.comboFavorites,
        'favorite',
        'scene',
      ).slice(0, args.maxScenes);
      if (picks.length) {
        const packed = await deps.risu.packProjectScenes({
          projectId: targetProject.id,
          items: picks.map((pick) => ({
            generationId: pick.record.id,
            assetName: sanitizeFilenameStem(pick.emotion.name),
          })),
          format: args.format,
          quality: args.quality,
          conflictMode: 'replace',
          setFirstAsPortrait: true,
        });
        summary = packed.summary;
        packedScenes = packed.addedCount + packed.replacedCount;
        cbsTags = packed.assetNames.map((name) => `{{img::${name}}}`);
      }
    }
  }

  return {
    data: {
      cardName: summary.fields.name,
      sourceKind,
      loreCount: summary.loreEntries.length,
      packedScenes,
      ...(cbsTags.length ? { cbsTags } : {}),
    },
    summary: `Risu 카드 「${summary.fields.name}」 초안을 생성했습니다 (로어북 ${summary.loreEntries.length}개${packedScenes ? `, 씬 이미지 ${packedScenes}장 포함` : ''}).`,
  };
}
