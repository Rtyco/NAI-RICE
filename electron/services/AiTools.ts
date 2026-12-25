import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp, { type Metadata } from 'sharp';
import { z } from 'zod';
import type {
  McpActivityEntry,
  McpActivityKind,
  McpSettings,
  McpToolInfo,
  McpToolTestResult,
  ToolExecutionPolicy,
} from '../../src/core/ai/types';
import {
  buildRisuDraftFromCharacter,
  buildRisuDraftFromFolder,
} from '../../src/core/risu/RisuSheetBridge';
import type {
  RisuCardSourceLink,
  RisuCardSummary,
  RisuEditableFields,
} from '../../src/core/risu/types';
import type {
  CharacterProfile,
  CharacterPromptSet,
  Emotion,
  ExportFormat,
  ExportScope,
  GenerationJobSnapshot,
  GenerationKind,
  GenerationRecord,
  JobAid,
  Library as LibraryData,
  Project,
  QueueSnapshot,
  Reference,
  RisuSheetDraft,
  SceneOption,
  SheetLoreEntry,
} from '../../src/core/domain/types';
import { buildJobs, buildTxt2ImgJobs, type JobCharacter } from '../../src/core/jobs/JobBuilder';
import { isActive } from '../../src/core/jobs/JobLifecycle';
import { toQueueView } from '../../src/core/jobs/QueueView';
import {
  aidItems,
  createCharacter,
  createEmotionSet,
  createPiece,
  createPieceSet,
  createProject,
  createPromptSet,
  DEFAULT_GENERATION_SETTINGS,
  hasScenePrompt,
  newId,
  projectAid,
  resolveProject,
} from '../../src/core/model/defaults';
import { toGenerationSummary } from '../../src/core/model/generationSummary';
import { cleanCharacterProfile, setFolderBrief } from '../../src/core/model/folders';
import { autoLineFixOn } from '../../src/core/model/lineFix';
import { projectRefineSettings } from '../../src/core/model/refine';
import { sceneCombos } from '../../src/core/model/sceneCombos';
import {
  exportFileNames,
  renderExportFilename,
  sanitizeFilenameStem,
} from '../../src/core/output/OutputFilename';
import { estimateJobAnlas, generationCostWarnings } from '../../src/core/providers/NaiCost';
import type {
  GenerationEnqueueResult,
  McpExternalLibraryChange,
  PreparedImage,
  PreparedInputs,
  RisuPackScenesRequest,
  RisuPackScenesResult,
  TokenStatus,
} from '../../src/shared/ipc';
import { atomicWrite, exists, KeyedMutex, uniquePath } from './fsUtils';
import { encodeForStorage, exportImage, makeThumbnail } from './Images';

export type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
  };
};

export type McpToolCallOutput = {
  data: unknown;
  isError?: boolean;
  images?: Array<{ data: string; mimeType: string }>;
  activity: McpActivityEntry;
};

export type AiToolsLibraryPort = {
  readonly root: string;
  readCurrent(): Promise<LibraryData>;
  save(library: LibraryData): Promise<void>;
  listGenerations(projectId: string): Promise<GenerationRecord[]>;
  resolveProjectReal(projectId: string, relative: string): Promise<string>;
  prepareInputs(projectId: string, reference: Reference): Promise<PreparedInputs>;
  prepareAidInput(
    projectId: string,
    file: string,
    kind: 'character' | 'vibe',
  ): Promise<PreparedImage>;
  projectDir?(projectId: string): string;
  emotionOutputDir?(projectId: string, kind: GenerationKind, folder: string): string;
  toProjectRelative?(projectId: string, absolute: string): string;
  addGeneration?(record: GenerationRecord): Promise<void>;
};

export type AiToolsQueuePort = {
  getSnapshot(): QueueSnapshot;
  pause(): Promise<QueueSnapshot>;
};

export type AiToolsRequestsPort = {
  estimate(request: unknown): Promise<number>;
  enqueue(request: unknown): Promise<GenerationEnqueueResult>;
};

export type AiToolsRisuPort = {
  getSummary(): RisuCardSummary | null;
  createFromDraft?(draft: {
    name: string;
    fields?: Partial<RisuEditableFields>;
    lorebookName?: string;
    loreEntries?: Array<{
      name: string;
      keys?: string[];
      content: string;
      enabled?: boolean;
      constant?: boolean;
    }>;
    source?: RisuCardSourceLink;
  }): RisuCardSummary;
  packProjectScenes?(request: RisuPackScenesRequest): Promise<RisuPackScenesResult>;
  patchFromAgent(patch: {
    fields?: Partial<RisuEditableFields>;
    upsertLoreEntries?: Array<{
      name: string;
      keys?: string[];
      content: string;
      enabled?: boolean;
      constant?: boolean;
    }>;
  }): { summary: RisuCardSummary; changes: string[] };
  addAssetFromBuffer?(input: {
    buffer: Buffer;
    assetName: string;
    format?: ExportFormat;
    quality?: number;
    conflictMode?: 'replace' | 'rename';
    setAsPortrait?: boolean;
  }): Promise<{
    summary: RisuCardSummary;
    assetId: string;
    assetName: string;
    format: ExportFormat;
    byteSize: number;
    replaced: boolean;
    isPortrait: boolean;
  }>;
};

export type AiToolsDeps = {
  library: AiToolsLibraryPort;
  queue: AiToolsQueuePort;
  requests: AiToolsRequestsPort;
  account: { readonly latest: TokenStatus | undefined };
  risu?: AiToolsRisuPort;
  onLibraryChanged?: (change: McpExternalLibraryChange) => void;
  onGenerationAdded?: (record: GenerationRecord) => void;
  onActivity?: (entry: McpActivityEntry) => void;
};

const MAX_ACTIVITIES = 100;
const MAX_SNAPSHOTS = 15;
const SUMMARY_TEXT_LIMIT = 4000;
const MAX_EXTERNAL_IMAGE_BYTES = 32 * 1024 * 1024;
const ALLOWED_IMAGE_FORMATS = new Set(['png', 'jpeg', 'webp', 'avif', 'gif']);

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

function trimSummary(value: unknown): string {
  try {
    const sanitized =
      value && typeof value === 'object' && !Array.isArray(value) && 'imageBase64' in value
        ? {
            ...(value as Record<string, unknown>),
            imageBase64:
              typeof (value as Record<string, unknown>).imageBase64 === 'string'
                ? `<base64 ${((value as Record<string, unknown>).imageBase64 as string).length}자>`
                : (value as Record<string, unknown>).imageBase64,
          }
        : value;
    const text = JSON.stringify(sanitized, null, 2);
    if (text.length <= SUMMARY_TEXT_LIMIT) return text;
    return `${text.slice(0, SUMMARY_TEXT_LIMIT)}\n…`;
  } catch {
    return String(value);
  }
}

function dateStamp(): string {
  return new Date().toISOString().slice(0, 10).replaceAll('-', '');
}

const listProjectsArgsSchema = z.object({
  query: z.string().trim().min(1).optional(),
  folder: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

const getProjectArgsSchema = z.object({
  projectId: z.string().min(1).optional(),
  projectName: z.string().min(1).optional(),
});

const listLibraryArgsSchema = z.object({
  section: z
    .enum([
      'presets',
      'characters',
      'emotionSets',
      'pieceSets',
      'characterReferences',
      'vibes',
      'references',
      'folderBriefs',
    ])
    .optional(),
  query: z.string().trim().min(1).optional(),
  folder: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

const getSceneResultsArgsSchema = z.object({
  projectId: z.string().min(1),
  emotionId: z.string().min(1).optional(),
  emotionName: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
  includeThumbnails: z.boolean().default(false),
});

const createProjectArgsSchema = z.object({
  name: z.string().trim().min(1),
  mode: z.enum(['txt2img', 'reference']).default('txt2img'),
  folder: z.string().trim().min(1).optional(),
  presetId: z.string().min(1).optional(),
  presetName: z.string().min(1).optional(),
  characterIds: z.array(z.string().min(1)).optional(),
  characterName: z.string().min(1).optional(),
  emotionSetId: z.string().min(1).optional(),
  emotionSetName: z.string().min(1).optional(),
  referenceId: z.string().min(1).optional(),
  extraPrompt: z.string().optional(),
});

const updateProjectArgsSchema = z.object({
  projectId: z.string().min(1),
  name: z.string().trim().min(1).optional(),
  mode: z.enum(['txt2img', 'reference']).optional(),
  folder: z.string().trim().nullable().optional(),
  presetId: z.string().min(1).optional(),
  characterIds: z.array(z.string().min(1)).optional(),
  emotionSetId: z.string().min(1).optional(),
  referenceId: z.string().min(1).optional(),
  extraPrompt: z.string().optional(),
  excludedEmotionIds: z.array(z.string().min(1)).optional(),
});

const sheetLoreInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(160),
  keys: z.array(z.string().max(120)).max(30).default([]),
  content: z.string().max(8000),
  enabled: z.boolean().optional(),
  constant: z.boolean().optional(),
});

const risuDraftInputSchema = z.object({
  creator: z.string().max(120).optional(),
  tags: z.array(z.string().max(80)).max(40).optional(),
  scenario: z.string().max(6000).optional(),
  firstMessage: z.string().max(12000).optional(),
  alternateGreetings: z.array(z.string().max(12000)).max(20).optional(),
  systemPrompt: z.string().max(8000).optional(),
  creatorNotes: z.string().max(4000).optional(),
  lorebookName: z.string().max(160).optional(),
  loreEntries: z.array(sheetLoreInputSchema).max(100).optional(),
});

const characterProfileInputSchema = z.object({
  summary: z.string().max(1000).optional(),
  appearance: z.string().max(4000).optional(),
  personality: z.string().max(2000).optional(),
  styleNotes: z.string().max(2000).optional(),
  preferredPresetId: z.string().max(120).optional(),
  preferredEmotionSetId: z.string().max(120).optional(),
  sourceCardName: z.string().max(200).optional(),
  risuDraft: risuDraftInputSchema.nullable().optional(),
});

const upsertCharacterArgsSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1),
  folder: z.string().trim().min(1).optional(),
  mode: z.enum(['merge', 'replace']).default('merge'),
  promptSets: z
    .array(
      z.object({
        id: z.string().min(1).optional(),
        name: z.string().trim().min(1),
        positive: z.string(),
        negative: z.string().default(''),
      }),
    )
    .optional(),
  profile: characterProfileInputSchema.nullable().optional(),
});

const upsertFolderBriefArgsSchema = z.object({
  folder: z.string().trim().min(1).max(120),
  summary: z.string().max(2000).optional(),
  styleGuide: z.string().max(4000).optional(),
  avoid: z.string().max(2000).optional(),
  preferredPresetId: z.string().max(120).optional(),
  preferredEmotionSetId: z.string().max(120).optional(),
  sourceCardName: z.string().max(200).optional(),
  risuDraft: risuDraftInputSchema.nullable().optional(),
  clear: z.boolean().default(false),
});

const buildRisuCardFromSheetArgsSchema = z.object({
  characterId: z.string().min(1).optional(),
  characterName: z.string().trim().min(1).optional(),
  folder: z.string().trim().min(1).optional(),
  projectId: z.string().min(1).optional(),
  packScenes: z.boolean().default(false),
  format: z.enum(['webp', 'png', 'avif']).default('webp'),
  quality: z.number().int().min(1).max(100).default(90),
  maxScenes: z.number().int().min(1).max(80).default(30),
});

const slotOptionInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().optional(),
  prompt: z.string(),
  characterPrompts: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
});

const emotionInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1),
  prompt: z.string(),
  negative: z.string().optional(),
  extraPrompts: z.array(z.string()).optional(),
  slots: z.array(z.array(slotOptionInputSchema)).optional(),
  seed: z.number().int().min(0).max(4_294_967_295).optional(),
  width: z.number().int().min(256).max(2048).multipleOf(64).optional(),
  height: z.number().int().min(256).max(2048).multipleOf(64).optional(),
});

const upsertEmotionSetArgsSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1),
  folder: z.string().trim().min(1).optional(),
  mode: z.enum(['create', 'append', 'replace', 'upsert']).default('upsert'),
  emotions: z.array(emotionInputSchema).min(1),
  attachToProjectId: z.string().min(1).optional(),
});

const upsertPieceSetArgsSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1),
  folder: z.string().trim().min(1).optional(),
  mode: z.enum(['merge', 'replace']).default('merge'),
  pieces: z
    .array(
      z.object({
        id: z.string().min(1).optional(),
        name: z.string().trim().min(1),
        prompt: z.string(),
        multi: z.boolean().default(false),
      }),
    )
    .min(1),
});

const setFavoriteArgsSchema = z.object({
  projectId: z.string().min(1),
  emotionId: z.string().min(1).optional(),
  emotionName: z.string().min(1).optional(),
  generationId: z.string().min(1),
  comboKey: z.string().min(1).optional(),
});

const enqueueScenesArgsSchema = z.object({
  projectId: z.string().min(1),
  emotionIds: z.array(z.string().min(1)).optional(),
  emotionNames: z.array(z.string().min(1)).optional(),
  variantsPerScene: z.number().int().min(1).max(20).optional(),
  front: z.boolean().default(false),
});

const exportProjectArgsSchema = z.object({
  projectId: z.string().min(1),
  format: z.enum(['png', 'webp', 'avif']).optional(),
  quality: z.number().int().min(1).max(100).optional(),
  target: z.enum(['favorite', 'latest']).optional(),
  scope: z.enum(['scene', 'combo', 'all']).optional(),
  filenameTemplate: z.string().min(1).optional(),
  subfolder: z.string().trim().min(1).optional(),
});

const updateOpenRisuCardArgsSchema = z.object({
  name: z.string().trim().min(1).optional(),
  creator: z.string().optional(),
  tags: z.array(z.string()).optional(),
  description: z.string().optional(),
  personality: z.string().optional(),
  scenario: z.string().optional(),
  firstMessage: z.string().optional(),
  systemPrompt: z.string().optional(),
  creatorNotes: z.string().optional(),
  upsertLoreEntries: z
    .array(
      z.object({
        name: z.string().trim().min(1),
        keys: z.array(z.string()).optional(),
        content: z.string(),
        enabled: z.boolean().optional(),
        constant: z.boolean().optional(),
      }),
    )
    .optional(),
});

const importSceneResultArgsSchema = z.object({
  projectId: z.string().min(1),
  emotionId: z.string().min(1).optional(),
  emotionName: z.string().trim().min(1).optional(),
  filePath: z.string().trim().min(1).optional(),
  imageBase64: z.string().trim().min(1).optional(),
  sourceLabel: z.string().trim().max(80).optional(),
  prompt: z.string().max(4000).optional(),
  setFavorite: z.boolean().default(false),
});

const addRisuAssetArgsSchema = z.object({
  assetName: z.string().trim().min(1).max(120),
  filePath: z.string().trim().min(1).optional(),
  imageBase64: z.string().trim().min(1).optional(),
  format: z.enum(['webp', 'png', 'avif']).default('webp'),
  quality: z.number().int().min(1).max(100).default(90),
  conflictMode: z.enum(['replace', 'rename']).default('replace'),
  setAsPortrait: z.boolean().default(false),
});

export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: 'list_projects',
    description:
      'NAI RICE의 작업(프로젝트) 목록과 각 작업의 모드, 연결된 프리셋·캐릭터·씬 모음, 씬 수 및 결과 수를 조회합니다. query·folder·limit으로 결과를 줄일 수 있습니다.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '작업 이름·캐릭터·씬 모음 이름 검색어' },
        folder: { type: 'string', description: '특정 폴더 이름 필터' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          default: 50,
          description: '최대 반환 개수',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_project',
    description:
      '특정 작업의 상세 구성(생성 설정, 캐릭터 프롬프트·캐릭터 시트, 작업 폴더 시리즈 시트, 씬 목록·조합, 참고 설정, 누락 항목)을 조회합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '작업 ID' },
        projectName: { type: 'string', description: '작업 이름 (projectId 생략 시)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_library',
    description:
      '라이브러리 항목(presets, characters, emotionSets, pieceSets, characterReferences, vibes, references, folderBriefs)의 요약을 조회합니다. section·query·folder·limit으로 필요한 항목만 좁혀 조회하십시오.',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          enum: [
            'presets',
            'characters',
            'emotionSets',
            'pieceSets',
            'characterReferences',
            'vibes',
            'references',
            'folderBriefs',
          ],
          description: '생략하면 모든 섹션 요약을 반환합니다.',
        },
        query: { type: 'string', description: '항목 이름 검색어' },
        folder: { type: 'string', description: '폴더 이름 필터' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          default: 50,
          description: '섹션당 최대 반환 개수',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_queue_status',
    description:
      '현재 생성 큐의 일시 중지 여부, 진행·대기·완료·실패 작업 수와 작업 목록을 조회합니다.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_scene_results',
    description:
      '작업의 생성 결과 메타데이터(ID, 씬, seed, 대표 여부, 파일 경로)를 조회합니다. includeThumbnails=true이면 축소 이미지를 함께 반환합니다.',
    inputSchema: {
      type: 'object',
      required: ['projectId'],
      properties: {
        projectId: { type: 'string' },
        emotionId: { type: 'string' },
        emotionName: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
        includeThumbnails: { type: 'boolean', default: false },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'create_project',
    description: '새 작업(프로젝트)을 만듭니다. 기본 모드는 txt2img(일반 생성)입니다.',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        mode: { type: 'string', enum: ['txt2img', 'reference'], default: 'txt2img' },
        folder: { type: 'string' },
        presetId: { type: 'string' },
        presetName: { type: 'string' },
        characterIds: { type: 'array', items: { type: 'string' } },
        characterName: { type: 'string' },
        emotionSetId: { type: 'string' },
        emotionSetName: { type: 'string' },
        referenceId: { type: 'string' },
        extraPrompt: { type: 'string' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'update_project',
    description:
      '기존 작업의 이름, 모드, 연결 프리셋·캐릭터·씬 모음, 제외할 씬 목록 등을 수정합니다.',
    inputSchema: {
      type: 'object',
      required: ['projectId'],
      properties: {
        projectId: { type: 'string' },
        name: { type: 'string' },
        mode: { type: 'string', enum: ['txt2img', 'reference'] },
        folder: { type: ['string', 'null'] },
        presetId: { type: 'string' },
        characterIds: { type: 'array', items: { type: 'string' } },
        emotionSetId: { type: 'string' },
        referenceId: { type: 'string' },
        extraPrompt: { type: 'string' },
        excludedEmotionIds: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'upsert_character',
    description:
      '캐릭터와 의상/버전별 프롬프트 세트 및 캐릭터 시트(profile: 성격·외형 요약·연출 규칙·권장 프리셋/씬 모음)를 새로 만들거나 수정합니다.',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        folder: { type: 'string' },
        mode: { type: 'string', enum: ['merge', 'replace'], default: 'merge' },
        promptSets: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['name', 'positive'],
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              positive: { type: 'string' },
              negative: { type: 'string' },
            },
          },
        },
        profile: {
          type: ['object', 'null'],
          description:
            '로어북·카드 분석 결과, 권장 구성, 선택적 Risu 카드 초안(risuDraft)을 보관하는 캐릭터 시트 (null이면 삭제)',
          properties: {
            summary: { type: 'string' },
            appearance: { type: 'string' },
            personality: { type: 'string' },
            styleNotes: { type: 'string' },
            preferredPresetId: { type: 'string' },
            preferredEmotionSetId: { type: 'string' },
            sourceCardName: { type: 'string' },
            risuDraft: {
              type: ['object', 'null'],
              description: 'Risu 카드 초안(시나리오·첫 대사·태그·로어북)',
              properties: {
                creator: { type: 'string' },
                tags: { type: 'array', items: { type: 'string' } },
                scenario: { type: 'string' },
                firstMessage: { type: 'string' },
                alternateGreetings: { type: 'array', items: { type: 'string' } },
                systemPrompt: { type: 'string' },
                creatorNotes: { type: 'string' },
                lorebookName: { type: 'string' },
                loreEntries: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['name', 'content'],
                    properties: {
                      id: { type: 'string' },
                      name: { type: 'string' },
                      keys: { type: 'array', items: { type: 'string' } },
                      content: { type: 'string' },
                      enabled: { type: 'boolean' },
                      constant: { type: 'boolean' },
                    },
                  },
                },
              },
              additionalProperties: false,
            },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'upsert_folder_brief',
    description:
      '작업 폴더(시리즈, 예: 라피스) 단위의 공통 시트(세계관·공통 화풍·금지 사항·권장 구성·선택적 시리즈 Risu 초안/공통 로어북)를 저장하거나 삭제합니다.',
    inputSchema: {
      type: 'object',
      required: ['folder'],
      properties: {
        folder: { type: 'string', description: '작업 폴더 이름 (예: 라피스)' },
        summary: { type: 'string', description: '시리즈·세계관 요약' },
        styleGuide: { type: 'string', description: '공통 화풍·분위기·색감 규칙' },
        avoid: { type: 'string', description: '공통 금지 요소·주의 사항' },
        preferredPresetId: { type: 'string', description: '권장 생성 설정 ID' },
        preferredEmotionSetId: { type: 'string', description: '권장 씬 모음 ID' },
        sourceCardName: { type: 'string', description: '참고한 원본 Risu 카드 이름' },
        risuDraft: {
          type: ['object', 'null'],
          description: '시리즈 Risu 카드 초안 및 공통 로어북',
          properties: {
            creator: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
            scenario: { type: 'string' },
            firstMessage: { type: 'string' },
            alternateGreetings: { type: 'array', items: { type: 'string' } },
            systemPrompt: { type: 'string' },
            creatorNotes: { type: 'string' },
            lorebookName: { type: 'string' },
            loreEntries: {
              type: 'array',
              items: {
                type: 'object',
                required: ['name', 'content'],
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  keys: { type: 'array', items: { type: 'string' } },
                  content: { type: 'string' },
                  enabled: { type: 'boolean' },
                  constant: { type: 'boolean' },
                },
              },
            },
          },
          additionalProperties: false,
        },
        clear: { type: 'boolean', default: false, description: 'true면 해당 폴더 시트 삭제' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'upsert_emotion_set',
    description:
      '씬 모음과 씬 프롬프트(네거티브·추가 캐릭터 프롬프트·조합 칸 포함)를 만들거나 갱신합니다.',
    inputSchema: {
      type: 'object',
      required: ['name', 'emotions'],
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        folder: { type: 'string' },
        mode: {
          type: 'string',
          enum: ['create', 'append', 'replace', 'upsert'],
          default: 'upsert',
        },
        attachToProjectId: {
          type: 'string',
          description: '지정하면 해당 작업에 이 씬 모음을 연결합니다.',
        },
        emotions: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['name', 'prompt'],
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              prompt: { type: 'string' },
              negative: { type: 'string' },
              extraPrompts: { type: 'array', items: { type: 'string' } },
              seed: { type: 'integer' },
              width: { type: 'integer' },
              height: { type: 'integer' },
              slots: {
                type: 'array',
                items: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['prompt'],
                    properties: {
                      id: { type: 'string' },
                      name: { type: 'string' },
                      prompt: { type: 'string' },
                      characterPrompts: { type: 'array', items: { type: 'string' } },
                      enabled: { type: 'boolean' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'upsert_piece_set',
    description: '`<세트.조각>` 문법으로 참조하는 프롬프트 조각 세트를 만들거나 갱신합니다.',
    inputSchema: {
      type: 'object',
      required: ['name', 'pieces'],
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        folder: { type: 'string' },
        mode: { type: 'string', enum: ['merge', 'replace'], default: 'merge' },
        pieces: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['name', 'prompt'],
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              prompt: { type: 'string' },
              multi: { type: 'boolean' },
            },
          },
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'set_favorite',
    description: '작업의 특정 씬(또는 조합)의 대표 이미지를 지정합니다.',
    inputSchema: {
      type: 'object',
      required: ['projectId', 'generationId'],
      properties: {
        projectId: { type: 'string' },
        emotionId: { type: 'string' },
        emotionName: { type: 'string' },
        generationId: { type: 'string' },
        comboKey: { type: 'string' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'enqueue_scenes',
    description:
      '작업의 씬 생성 작업을 큐에 등록합니다. 안전 설정(Opus 무료 범위, 최대 장수, 일시 중지 대기)이 자동으로 검사됩니다.',
    inputSchema: {
      type: 'object',
      required: ['projectId'],
      properties: {
        projectId: { type: 'string' },
        emotionIds: { type: 'array', items: { type: 'string' } },
        emotionNames: { type: 'array', items: { type: 'string' } },
        variantsPerScene: { type: 'integer', minimum: 1, maximum: 20 },
        front: { type: 'boolean', default: false },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'export_project',
    description:
      '작업의 생성 이미지를 작업 폴더의 exports/ 하위 폴더로 내보내고 파일 목록과 RisuAI용 에셋 이름 목록을 반환합니다.',
    inputSchema: {
      type: 'object',
      required: ['projectId'],
      properties: {
        projectId: { type: 'string' },
        format: { type: 'string', enum: ['png', 'webp', 'avif'] },
        quality: { type: 'integer', minimum: 1, maximum: 100 },
        target: { type: 'string', enum: ['favorite', 'latest'] },
        scope: { type: 'string', enum: ['scene', 'combo', 'all'] },
        filenameTemplate: { type: 'string' },
        subfolder: { type: 'string' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'get_open_risu_card',
    description:
      '현재 NAI RICE의 「Risu 카드」 탭에 열려 있는 캐릭터 카드(.charx/.png/.json)의 기본 정보, 로어북 항목, 이미지 에셋 이름 목록을 조회합니다.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'update_open_risu_card',
    description:
      '현재 「Risu 카드」 탭에 열려 있는 캐릭터 카드의 설명·성격·시나리오·첫 대사·태그 또는 로어북 항목을 수정·추가합니다. 원본의 Risu 확장 설정은 보존됩니다.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        creator: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        description: { type: 'string' },
        personality: { type: 'string' },
        scenario: { type: 'string' },
        firstMessage: { type: 'string' },
        systemPrompt: { type: 'string' },
        creatorNotes: { type: 'string' },
        upsertLoreEntries: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'content'],
            properties: {
              name: { type: 'string' },
              keys: { type: 'array', items: { type: 'string' } },
              content: { type: 'string' },
              enabled: { type: 'boolean' },
              constant: { type: 'boolean' },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'import_scene_result',
    description:
      '외부 모델(나노바나나·GPT Image·ComfyUI 등)이 생성·수정한 로컬 이미지(filePath 또는 imageBase64)를 작업의 특정 씬 결과로 등록하고 썸네일을 생성합니다. setFavorite=true면 대표 이미지로 바로 지정합니다.',
    inputSchema: {
      type: 'object',
      required: ['projectId'],
      properties: {
        projectId: { type: 'string', description: '대상 작업 ID' },
        emotionId: { type: 'string', description: '대상 씬 ID (emotionName 대신 사용 가능)' },
        emotionName: { type: 'string', description: '대상 씬 이름 (예: Blush, 기쁨)' },
        filePath: { type: 'string', description: '로컬 이미지 절대 경로 (PNG·JPEG·WebP·AVIF·GIF)' },
        imageBase64: {
          type: 'string',
          description: 'base64 또는 data:image/...;base64,... 문자열 (filePath와 택1)',
        },
        sourceLabel: {
          type: 'string',
          description: '출처 표시 이름 (예: Nano Banana, GPT Image)',
        },
        prompt: { type: 'string', description: '생성에 사용한 프롬프트 메모 (선택)' },
        setFavorite: { type: 'boolean', default: false, description: 'true면 해당 씬 대표로 지정' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'add_risu_asset',
    description:
      '외부 모델이 생성·수정한 이미지(filePath 또는 imageBase64)를 현재 「Risu 카드」 탭에 열려 있는 카드(.charx/.png/.json)의 이미지 에셋으로 바로 추가·교체하고 CBS 태그({{img::이름}})를 반환합니다.',
    inputSchema: {
      type: 'object',
      required: ['assetName'],
      properties: {
        assetName: { type: 'string', description: '카드 에셋 이름 (예: Blush, happy_01)' },
        filePath: { type: 'string', description: '로컬 이미지 절대 경로 (PNG·JPEG·WebP·AVIF·GIF)' },
        imageBase64: {
          type: 'string',
          description: 'base64 또는 data:image/...;base64,... 문자열 (filePath와 택1)',
        },
        format: { type: 'string', enum: ['webp', 'png', 'avif'], default: 'webp' },
        quality: { type: 'integer', minimum: 1, maximum: 100, default: 90 },
        conflictMode: {
          type: 'string',
          enum: ['replace', 'rename'],
          default: 'replace',
          description: '같은 이름 에셋이 있을 때 교체(replace) 또는 번호 추가(rename)',
        },
        setAsPortrait: {
          type: 'boolean',
          default: false,
          description: 'true면 대표 초상화로도 함께 지정',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'build_risu_card_from_sheet',
    description:
      '캐릭터 시트(characterId/characterName) 또는 시리즈 시트(folder)의 설정·로어북으로 새 Risu 카드 초안을 만들어 「Risu 카드」 탭에 엽니다. packScenes=true와 projectId를 지정하면 생성된 대표 씬 이미지도 함께 에셋으로 패킹합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        characterId: { type: 'string', description: '단일 캐릭터 카드 기준 ID' },
        characterName: { type: 'string', description: '단일 캐릭터 카드 기준 이름' },
        folder: {
          type: 'string',
          description: '다인·시리즈 카드 기준 폴더 이름 (characterId 미지정 시 사용)',
        },
        projectId: { type: 'string', description: 'packScenes=true일 때 이미지를 가져올 작업 ID' },
        packScenes: {
          type: 'boolean',
          default: false,
          description: 'true면 연결된 작업의 대표 씬 이미지를 카드 에셋으로 함께 담음',
        },
        format: { type: 'string', enum: ['webp', 'png', 'avif'], default: 'webp' },
        quality: { type: 'integer', minimum: 1, maximum: 100, default: 90 },
        maxScenes: { type: 'integer', minimum: 1, maximum: 80, default: 30 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

function toolKind(name: string): McpActivityKind {
  if (
    name === 'list_projects' ||
    name === 'get_project' ||
    name === 'list_library' ||
    name === 'get_queue_status' ||
    name === 'get_scene_results' ||
    name === 'get_open_risu_card'
  ) {
    return 'read';
  }
  if (name === 'enqueue_scenes') return 'generate';
  if (name === 'export_project') return 'export';
  return 'write';
}

function buildEmotionFromInput(
  input: z.infer<typeof emotionInputSchema>,
  existingId?: string,
): Emotion {
  const slots: SceneOption[][] | undefined = input.slots?.map((slot) =>
    slot.map((option) => ({
      id: option.id ?? newId(),
      ...(option.name ? { name: option.name } : {}),
      prompt: option.prompt,
      characterPrompts: option.characterPrompts,
      enabled: option.enabled,
    })),
  );
  return {
    id: existingId ?? input.id ?? newId(),
    name: input.name,
    prompt: input.prompt,
    ...(input.negative !== undefined ? { negative: input.negative } : {}),
    ...(input.extraPrompts?.length ? { extraPrompts: input.extraPrompts } : {}),
    ...(slots?.length ? { slots } : {}),
    ...(input.seed !== undefined ? { seed: input.seed } : {}),
    ...(input.width !== undefined && input.height !== undefined
      ? { width: input.width, height: input.height }
      : {}),
  };
}

function pickExportRecords(
  emotions: Emotion[],
  records: GenerationRecord[],
  favorites: Record<string, string>,
  comboFavorites: Record<string, Record<string, string>> | undefined,
  target: 'favorite' | 'latest',
  scope: ExportScope,
): Array<{
  emotion: Emotion;
  number: number;
  record: GenerationRecord;
  comboName?: string;
  comboNumber?: { number: number; total: number };
}> {
  return emotions.flatMap((emotion, index) => {
    const own = records
      .filter((record) => record.emotionId === emotion.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const comboKeys = new Set(sceneCombos(emotion).map((combo) => combo.key));
    for (const record of own) if (record.comboKey) comboKeys.add(record.comboKey);
    const order = [...comboKeys].filter(Boolean);
    const multiCombo =
      order.length > 1 || (order.length === 1 && own.some((record) => !record.comboKey));

    const makePick = (record: GenerationRecord) => {
      const at = multiCombo && record.comboKey ? order.indexOf(record.comboKey) : -1;
      return {
        emotion,
        number: index + 1,
        record,
        ...(multiCombo && record.comboName ? { comboName: record.comboName } : {}),
        ...(at >= 0 ? { comboNumber: { number: at + 1, total: order.length } } : {}),
      };
    };

    if (scope === 'all') return own.map(makePick);
    const groups = new Map<string, GenerationRecord[]>();
    if (scope === 'scene') {
      groups.set('', own);
    } else {
      for (const combo of sceneCombos(emotion)) groups.set(combo.key, []);
      for (const record of own) {
        const key = record.comboKey ?? '';
        groups.set(key, [...(groups.get(key) ?? []), record]);
      }
    }
    return [...groups].flatMap(([comboKey, group]) => {
      if (!group.length) return [];
      const favoriteId =
        scope === 'combo' && multiCombo && comboKey
          ? (comboFavorites?.[emotion.id]?.[comboKey] ?? favorites[emotion.id])
          : favorites[emotion.id];
      const chosen =
        target === 'favorite' && favoriteId
          ? (group.find((record) => record.id === favoriteId) ?? group[0])
          : group[0];
      return chosen ? [makePick(chosen)] : [];
    });
  });
}

export class AiTools {
  private readonly mutex = new KeyedMutex();
  private readonly activities: McpActivityEntry[] = [];
  private readonly snapshots = new Map<string, LibraryData>();

  constructor(private readonly deps: AiToolsDeps) {}

  definitions(): McpToolDefinition[] {
    return MCP_TOOL_DEFINITIONS;
  }

  getToolCatalog(): McpToolInfo[] {
    return MCP_TOOL_DEFINITIONS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      kind: toolKind(tool.name),
      readOnly: tool.annotations?.readOnlyHint === true,
      inputSchema: tool.inputSchema,
    }));
  }

  private policyFromMcp(mcp: McpSettings): ToolExecutionPolicy {
    return {
      source: 'mcp',
      allowWrite: mcp.allowWrite,
      allowGenerate: mcp.allowGenerate,
      allowExport: true,
      allowImageTransfer: true,
      allowRisuCardRead: mcp.allowRisuCardRead,
      disabledTools: mcp.disabledTools,
      freeOnly: mcp.freeOnly,
      pauseOnEnqueue: mcp.pauseOnEnqueue,
      maxBatchCount: mcp.maxBatchCount,
    };
  }

  async testReadOnlyTool(name: string, rawArgs: unknown): Promise<McpToolTestResult> {
    const def = MCP_TOOL_DEFINITIONS.find((item) => item.name === name);
    if (!def) throw new Error(`알 수 없는 MCP 도구입니다: ${name}`);
    if (def.annotations?.readOnlyHint !== true) {
      throw new Error('테스트 실행은 읽기 전용 도구에서만 사용할 수 있습니다.');
    }
    const started = Date.now();
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    try {
      const library = await this.deps.library.readCurrent();
      const execution = await this.executeTool(
        name,
        args,
        library.settings.mcp,
        this.policyFromMcp(library.settings.mcp),
      );
      return {
        ok: true,
        durationMs: Math.max(1, Date.now() - started),
        data: execution.data,
      };
    } catch (error) {
      return {
        ok: false,
        durationMs: Math.max(1, Date.now() - started),
        data: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  getActivities(): McpActivityEntry[] {
    return this.activities.map((item) => ({ ...item }));
  }

  clearActivities(): void {
    this.activities.length = 0;
    this.snapshots.clear();
  }

  private recordActivity(entry: McpActivityEntry, beforeLibrary?: LibraryData): void {
    this.activities.unshift(entry);
    if (this.activities.length > MAX_ACTIVITIES) {
      const dropped = this.activities.splice(MAX_ACTIVITIES);
      for (const old of dropped) this.snapshots.delete(old.id);
    }
    if (beforeLibrary && entry.undoable) {
      this.snapshots.set(entry.id, beforeLibrary);
      while (this.snapshots.size > MAX_SNAPSHOTS) {
        const oldest = this.snapshots.keys().next().value;
        if (!oldest) break;
        this.snapshots.delete(oldest);
        const found = this.activities.find((item) => item.id === oldest);
        if (found) found.undoable = false;
      }
    }
    this.deps.onActivity?.({ ...entry });
  }

  async undoActivity(
    activityId: string,
  ): Promise<{ message: string; activities: McpActivityEntry[] }> {
    return this.mutex.run('mutation', async () => {
      const entry = this.activities.find((item) => item.id === activityId);
      const snapshot = this.snapshots.get(activityId);
      if (!entry || !snapshot || entry.undone) {
        throw new Error('이 변경은 실행 취소할 수 없습니다.');
      }
      await this.deps.library.save(snapshot);
      this.snapshots.delete(activityId);
      entry.undone = true;
      entry.undoable = false;
      const message = `MCP 변경을 실행 취소했습니다: ${entry.summary}`;
      this.deps.onLibraryChanged?.({
        library: structuredClone(snapshot),
        message,
        activityId,
      });
      return { message, activities: this.getActivities() };
    });
  }

  async callTool(
    name: string,
    rawArgs: unknown,
    policyOverride?: ToolExecutionPolicy,
  ): Promise<McpToolCallOutput> {
    const started = Date.now();
    const id = randomUUID();
    const timestamp = new Date().toISOString();
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const kind = toolKind(name);

    try {
      const library = await this.deps.library.readCurrent();
      const mcp = library.settings.mcp;
      const policy = policyOverride ?? this.policyFromMcp(mcp);
      const channelLabel = policy.source === 'agent' ? 'AI 에이전트' : 'MCP';
      if (policy.disabledTools?.includes(name)) {
        throw new Error(
          `도구 「${name}」이(가) 차단되어 있습니다. MCP 도구 테스트 탭에서 허용하십시오.`,
        );
      }
      if (kind === 'write' && !policy.allowWrite) {
        throw new Error(
          `라이브러리 쓰기가 꺼져 있어 수정할 수 없습니다. ${channelLabel} 설정에서 허용하십시오.`,
        );
      }
      if (kind === 'generate' && !policy.allowGenerate) {
        throw new Error(`생성 큐 등록이 꺼져 있습니다. ${channelLabel} 설정에서 허용하십시오.`);
      }
      if (kind === 'export' && !policy.allowExport) {
        throw new Error(`내보내기 도구가 꺼져 있습니다. ${channelLabel} 설정에서 허용하십시오.`);
      }
      if (
        (name === 'get_open_risu_card' ||
          name === 'update_open_risu_card' ||
          name === 'add_risu_asset') &&
        !policy.allowRisuCardRead
      ) {
        throw new Error(
          '열린 Risu 카드 접근이 꺼져 있습니다. MCP 연결 · 권한에서 허용한 뒤 다시 시도하십시오.',
        );
      }

      // 비용 안전장치(freeOnly·pauseOnEnqueue·maxBatchCount)는 채널과 무관하게 항상 강제한다.
      const effectiveMcp: McpSettings = {
        ...mcp,
        freeOnly: policy.freeOnly,
        pauseOnEnqueue: policy.pauseOnEnqueue,
        maxBatchCount: policy.maxBatchCount,
      };
      const execution =
        kind === 'write'
          ? await this.mutex.run('mutation', () =>
              this.executeTool(name, args, effectiveMcp, policy),
            )
          : await this.executeTool(name, args, effectiveMcp, policy);

      const entry: McpActivityEntry = {
        id,
        timestamp,
        tool: name,
        kind,
        ok: true,
        summary: execution.summary,
        ...(execution.projectId ? { projectId: execution.projectId } : {}),
        ...(execution.projectName ? { projectName: execution.projectName } : {}),
        argsSummary: trimSummary(args),
        resultSummary: trimSummary(execution.data),
        ...(execution.beforeLibrary ? { undoable: true } : {}),
        ...(execution.enqueuedCount !== undefined
          ? { enqueuedCount: execution.enqueuedCount }
          : {}),
        ...(execution.anlasEstimate !== undefined
          ? { anlasEstimate: execution.anlasEstimate }
          : {}),
        ...(execution.exportPath ? { exportPath: execution.exportPath } : {}),
        durationMs: Date.now() - started,
      };
      this.recordActivity(entry, execution.beforeLibrary);
      if (execution.afterLibrary) {
        this.deps.onLibraryChanged?.({
          library: execution.afterLibrary,
          message: `${channelLabel}: ${execution.summary}`,
          activityId: id,
        });
      }
      return {
        data: execution.data,
        ...(execution.images?.length ? { images: execution.images } : {}),
        activity: entry,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const entry: McpActivityEntry = {
        id,
        timestamp,
        tool: name,
        kind: 'error',
        ok: false,
        summary: message,
        argsSummary: trimSummary(args),
        resultSummary: trimSummary({ error: message }),
        durationMs: Date.now() - started,
      };
      this.recordActivity(entry);
      return { data: { error: message }, isError: true, activity: entry };
    }
  }

  private async executeTool(
    name: string,
    rawArgs: unknown,
    mcp: McpSettings,
    policy: ToolExecutionPolicy,
  ): Promise<{
    data: unknown;
    summary: string;
    projectId?: string;
    projectName?: string;
    beforeLibrary?: LibraryData;
    afterLibrary?: LibraryData;
    images?: Array<{ data: string; mimeType: string }>;
    enqueuedCount?: number;
    anlasEstimate?: number;
    exportPath?: string;
  }> {
    switch (name) {
      case 'list_projects':
        return this.listProjects(listProjectsArgsSchema.parse(rawArgs));
      case 'get_project':
        return this.getProject(getProjectArgsSchema.parse(rawArgs));
      case 'list_library':
        return this.listLibrary(listLibraryArgsSchema.parse(rawArgs));
      case 'get_queue_status':
        return this.getQueueStatus();
      case 'get_scene_results':
        return this.getSceneResults(getSceneResultsArgsSchema.parse(rawArgs), policy);
      case 'create_project':
        return this.createProject(createProjectArgsSchema.parse(rawArgs));
      case 'update_project':
        return this.updateProject(updateProjectArgsSchema.parse(rawArgs));
      case 'upsert_character':
        return this.upsertCharacter(upsertCharacterArgsSchema.parse(rawArgs));
      case 'upsert_folder_brief':
        return this.upsertFolderBrief(upsertFolderBriefArgsSchema.parse(rawArgs));
      case 'upsert_emotion_set':
        return this.upsertEmotionSet(upsertEmotionSetArgsSchema.parse(rawArgs));
      case 'upsert_piece_set':
        return this.upsertPieceSet(upsertPieceSetArgsSchema.parse(rawArgs));
      case 'set_favorite':
        return this.setFavorite(setFavoriteArgsSchema.parse(rawArgs));
      case 'enqueue_scenes':
        return this.enqueueScenes(enqueueScenesArgsSchema.parse(rawArgs), mcp);
      case 'export_project':
        return this.exportProject(exportProjectArgsSchema.parse(rawArgs));
      case 'get_open_risu_card':
        return this.getOpenRisuCard();
      case 'update_open_risu_card':
        return this.updateOpenRisuCard(updateOpenRisuCardArgsSchema.parse(rawArgs));
      case 'import_scene_result':
        return this.importSceneResult(importSceneResultArgsSchema.parse(rawArgs));
      case 'add_risu_asset':
        return this.addRisuAsset(addRisuAssetArgsSchema.parse(rawArgs));
      case 'build_risu_card_from_sheet':
        return this.buildRisuCardFromSheet(buildRisuCardFromSheetArgsSchema.parse(rawArgs));
      default:
        throw new Error(`알 수 없는 MCP 도구입니다: ${name}`);
    }
  }

  private async listProjects(args: z.infer<typeof listProjectsArgsSchema>) {
    const library = await this.deps.library.readCurrent();
    const q = args.query?.toLowerCase();
    const folderFilter = args.folder?.toLowerCase();
    const allProjects = await Promise.all(
      library.projects.map(async (project) => {
        const resolved = resolveProject(library, project);
        const records = await this.deps.library.listGenerations(project.id);
        return {
          id: project.id,
          name: project.name,
          folder: project.folder,
          mode: project.mode,
          presetId: project.presetId,
          presetName: resolved.preset?.name ?? '',
          model: resolved.preset?.generation.model ?? '',
          characterNames: resolved.characters.map((entry) => entry.character.name),
          emotionSetId: project.emotionSetId,
          emotionSetName: resolved.emotionSet?.name ?? '',
          sceneCount: resolved.emotionSet?.emotions.length ?? 0,
          excludedCount: project.excludedEmotionIds.length,
          favoriteCount: Object.keys(project.favorites).length,
          resultCount: records.length,
          missing: resolved.missing,
          updatedAt: project.updatedAt,
        };
      }),
    );
    const filtered = allProjects.filter((item) => {
      if (folderFilter && (item.folder ?? '').toLowerCase() !== folderFilter) return false;
      if (!q) return true;
      const hay =
        `${item.name} ${item.folder ?? ''} ${item.presetName} ${item.characterNames.join(' ')} ${item.emotionSetName}`.toLowerCase();
      return hay.includes(q);
    });
    const projects = filtered.slice(0, args.limit);
    return {
      data: {
        projects,
        total: filtered.length,
        returned: projects.length,
        ...(filtered.length > projects.length ? { truncated: true } : {}),
      },
      summary: `작업 목록 ${projects.length}개(전체 ${filtered.length}개)를 조회했습니다.`,
    };
  }

  private async getProject(args: z.infer<typeof getProjectArgsSchema>) {
    const library = await this.deps.library.readCurrent();
    const project = args.projectId
      ? library.projects.find((item) => item.id === args.projectId)
      : args.projectName
        ? library.projects.find((item) => item.name === args.projectName)
        : undefined;
    if (!project) throw new Error('지정한 작업을 찾을 수 없습니다.');
    const resolved = resolveProject(library, project);
    const records = await this.deps.library.listGenerations(project.id);
    const countsByScene = new Map<string, number>();
    for (const record of records) {
      countsByScene.set(record.emotionId, (countsByScene.get(record.emotionId) ?? 0) + 1);
    }
    const excluded = new Set(project.excludedEmotionIds);
    const rawFolderBrief = project.folder ? library.folderBriefs?.[project.folder] : undefined;
    const folderBrief = rawFolderBrief
      ? {
          ...rawFolderBrief,
          ...(rawFolderBrief.preferredPresetId
            ? {
                preferredPresetName:
                  library.presets.find((item) => item.id === rawFolderBrief.preferredPresetId)
                    ?.name ?? '',
              }
            : {}),
          ...(rawFolderBrief.preferredEmotionSetId
            ? {
                preferredEmotionSetName:
                  library.emotionSets.find(
                    (item) => item.id === rawFolderBrief.preferredEmotionSetId,
                  )?.name ?? '',
              }
            : {}),
        }
      : null;
    return {
      projectId: project.id,
      projectName: project.name,
      data: {
        id: project.id,
        name: project.name,
        folder: project.folder,
        ...(folderBrief ? { folderBrief } : {}),
        mode: project.mode,
        extraPrompt: project.extraPrompt ?? '',
        missing: resolved.missing,
        preset: resolved.preset
          ? {
              id: resolved.preset.id,
              name: resolved.preset.name,
              commonPositive: resolved.preset.commonPositive,
              backPositive: resolved.preset.backPositive,
              commonNegative: resolved.preset.commonNegative,
              generation: {
                model: resolved.preset.generation.model,
                width: resolved.preset.generation.width,
                height: resolved.preset.generation.height,
                steps: resolved.preset.generation.steps,
                sampler: resolved.preset.generation.sampler,
                promptGuidance: resolved.preset.generation.promptGuidance,
                variantsPerEmotion: resolved.preset.generation.variantsPerEmotion,
                effort: resolved.preset.generation.effort,
              },
            }
          : null,
        characters: resolved.characters.map(({ character, promptSet }) => ({
          id: character.id,
          name: character.name,
          promptSetId: promptSet.id,
          promptSetName: promptSet.name,
          positive: promptSet.positive,
          negative: promptSet.negative,
          ...(character.profile
            ? {
                profile: {
                  ...character.profile,
                  ...(character.profile.preferredPresetId
                    ? {
                        preferredPresetName:
                          library.presets.find(
                            (item) => item.id === character.profile!.preferredPresetId,
                          )?.name ?? '',
                      }
                    : {}),
                  ...(character.profile.preferredEmotionSetId
                    ? {
                        preferredEmotionSetName:
                          library.emotionSets.find(
                            (item) => item.id === character.profile!.preferredEmotionSetId,
                          )?.name ?? '',
                      }
                    : {}),
                },
              }
            : {}),
        })),
        reference: resolved.reference
          ? {
              id: resolved.reference.id,
              name: resolved.reference.name,
              hasImage: Boolean(resolved.reference.image),
              canvasWidth: resolved.reference.image?.canvasWidth,
              canvasHeight: resolved.reference.image?.canvasHeight,
            }
          : null,
        emotionSet: resolved.emotionSet
          ? {
              id: resolved.emotionSet.id,
              name: resolved.emotionSet.name,
              emotions: resolved.emotionSet.emotions.map((emotion) => ({
                id: emotion.id,
                name: emotion.name,
                prompt: emotion.prompt,
                negative: emotion.negative ?? '',
                extraPrompts: emotion.extraPrompts ?? [],
                slots: emotion.slots,
                excluded: excluded.has(emotion.id),
                favoriteId: project.favorites[emotion.id],
                comboFavorites: project.comboFavorites?.[emotion.id],
                resultCount: countsByScene.get(emotion.id) ?? 0,
              })),
            }
          : null,
      },
      summary: `작업 「${project.name}」 상세 정보를 조회했습니다.`,
    };
  }

  private async listLibrary(args: z.infer<typeof listLibraryArgsSchema>) {
    const library = await this.deps.library.readCurrent();
    const q = args.query?.toLowerCase();
    const folderFilter = args.folder?.toLowerCase();
    const filterList = <T extends { name: string; folder?: string }>(items: T[]): T[] =>
      items
        .filter((item) => {
          if (folderFilter && (item.folder ?? '').toLowerCase() !== folderFilter) return false;
          if (!q) return true;
          return `${item.name} ${item.folder ?? ''}`.toLowerCase().includes(q);
        })
        .slice(0, args.limit);
    const all = {
      presets: filterList(
        library.presets.map((item) => ({
          id: item.id,
          name: item.name,
          folder: item.folder,
          model: item.generation.model,
          width: item.generation.width,
          height: item.generation.height,
          steps: item.generation.steps,
        })),
      ),
      characters: filterList(
        library.characters.map((item) => ({
          id: item.id,
          name: item.name,
          folder: item.folder,
          promptSets: item.promptSets.map((set) => ({ id: set.id, name: set.name })),
          hasProfile: Boolean(item.profile),
          ...(item.profile?.summary ? { summary: item.profile.summary } : {}),
        })),
      ),
      emotionSets: filterList(
        library.emotionSets.map((item) => ({
          id: item.id,
          name: item.name,
          folder: item.folder,
          sceneCount: item.emotions.length,
          sceneNames: item.emotions.slice(0, 30).map((emotion) => emotion.name),
        })),
      ),
      pieceSets: filterList(
        library.pieceSets.map((item) => ({
          id: item.id,
          name: item.name,
          folder: item.folder,
          pieces: item.pieces.slice(0, 40).map((piece) => ({
            id: piece.id,
            name: piece.name,
            multi: piece.multi,
          })),
        })),
      ),
      characterReferences: filterList(
        library.characterReferences.map((item) => ({
          id: item.id,
          name: item.name,
          folder: item.folder,
          target: item.target,
          hasImage: Boolean(item.image),
        })),
      ),
      vibes: filterList(
        library.vibes.map((item) => ({
          id: item.id,
          name: item.name,
          folder: item.folder,
          strength: item.strength,
          hasImage: Boolean(item.image),
        })),
      ),
      references: filterList(
        library.references.map((item) => ({
          id: item.id,
          name: item.name,
          folder: item.folder,
          hasImage: Boolean(item.image),
        })),
      ),
      folderBriefs: Object.entries(library.folderBriefs ?? {})
        .filter(([folder, brief]) => {
          if (folderFilter && folder.toLowerCase() !== folderFilter) return false;
          if (!q) return true;
          return `${folder} ${brief.summary ?? ''} ${brief.styleGuide ?? ''}`
            .toLowerCase()
            .includes(q);
        })
        .slice(0, args.limit)
        .map(([folder, brief]) => ({
          folder,
          ...brief,
          projectCount: library.projects.filter((project) => project.folder === folder).length,
        })),
    };
    const data = args.section ? { [args.section]: all[args.section] } : all;
    return {
      data,
      summary: args.section
        ? `라이브러리 「${args.section}」 목록을 조회했습니다.`
        : '전체 라이브러리 목록을 조회했습니다.',
    };
  }

  private async getQueueStatus() {
    const view = toQueueView(this.deps.queue.getSnapshot());
    const running = view.jobs.filter((job) => job.status === 'generating').length;
    const queued = view.jobs.filter(
      (job) => job.status === 'queued' || job.status === 'retry_wait',
    ).length;
    const completed = view.jobs.filter((job) => job.status === 'completed').length;
    const failed = view.jobs.filter(
      (job) => job.status === 'failed' || job.status === 'interrupted',
    ).length;
    return {
      data: {
        paused: view.paused,
        running,
        queued,
        completed,
        failed,
        remainingMs: view.remainingMs,
        activeJobs: view.jobs
          .filter((job) => isActive(job.status))
          .slice(0, 50)
          .map((job) => ({
            id: job.id,
            status: job.status,
            projectId: job.projectId,
            projectName: job.projectName,
            emotionId: job.emotionId,
            emotionName: job.emotionName,
            seed: job.seed,
            anlasEstimate: job.anlasEstimate,
          })),
      },
      summary: `생성 큐 상태를 조회했습니다 (대기·진행 ${running + queued}개${view.paused ? ', 일시 중지' : ''}).`,
    };
  }

  private async getSceneResults(
    args: z.infer<typeof getSceneResultsArgsSchema>,
    policy: ToolExecutionPolicy,
  ) {
    const library = await this.deps.library.readCurrent();
    const project = library.projects.find((item) => item.id === args.projectId);
    if (!project) throw new Error('지정한 작업을 찾을 수 없습니다.');
    const emotionSet = library.emotionSets.find((item) => item.id === project.emotionSetId);
    const targetEmotionId =
      args.emotionId ??
      (args.emotionName
        ? emotionSet?.emotions.find((emotion) => emotion.name === args.emotionName)?.id
        : undefined);
    const all = await this.deps.library.listGenerations(project.id);
    const filtered = all
      .filter((record) => !targetEmotionId || record.emotionId === targetEmotionId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, args.limit);
    const allowThumbnails = args.includeThumbnails && policy.allowImageTransfer;
    const thumbnailsBlocked = args.includeThumbnails && !policy.allowImageTransfer;
    const images: Array<{ data: string; mimeType: string }> = [];
    const results = [];
    for (const record of filtered) {
      const summary = toGenerationSummary(record);
      const isFavorite =
        project.favorites[record.emotionId] === record.id ||
        (Boolean(record.comboKey) &&
          project.comboFavorites?.[record.emotionId]?.[record.comboKey!] === record.id);
      if (allowThumbnails && images.length < 8) {
        try {
          const absolute = await this.deps.library.resolveProjectReal(project.id, record.file);
          const resized = await sharp(await fs.readFile(absolute))
            .resize({ width: 384, height: 384, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 75 })
            .toBuffer();
          images.push({ data: resized.toString('base64'), mimeType: 'image/webp' });
        } catch {
          // 썸네일 변환 실패는 건너뛴다.
        }
      }
      results.push({
        id: summary.id,
        emotionId: summary.emotionId,
        emotionName: summary.emotionName,
        comboKey: summary.comboKey,
        comboName: summary.comboName,
        seed: summary.seed,
        width: summary.width,
        height: summary.height,
        file: summary.file,
        favorite: isFavorite,
        createdAt: summary.createdAt,
      });
    }
    return {
      projectId: project.id,
      projectName: project.name,
      data: {
        projectId: project.id,
        total: filtered.length,
        results,
        ...(thumbnailsBlocked
          ? {
              thumbnailsSkipped:
                '이미지 외부 전송 설정이 꺼져 있어 썸네일을 제외했습니다. AI 에이전트 설정에서 켤 수 있습니다.',
            }
          : {}),
      },
      images,
      summary: `작업 「${project.name}」 결과 ${results.length}개를 조회했습니다.`,
    };
  }

  private async createProject(args: z.infer<typeof createProjectArgsSchema>) {
    const before = structuredClone(await this.deps.library.readCurrent());
    const next = structuredClone(before);
    const preset =
      (args.presetId && next.presets.find((item) => item.id === args.presetId)) ||
      (args.presetName && next.presets.find((item) => item.name === args.presetName)) ||
      next.presets[0];
    if (!preset) throw new Error('사용할 생성 설정이 없습니다.');

    let emotionSet =
      (args.emotionSetId && next.emotionSets.find((item) => item.id === args.emotionSetId)) ||
      (args.emotionSetName && next.emotionSets.find((item) => item.name === args.emotionSetName));
    if (!emotionSet) {
      emotionSet = createEmotionSet(`${args.name} 씬`);
      next.emotionSets.push(emotionSet);
    }

    const characterSlots = [];
    if (args.characterIds?.length) {
      for (const id of args.characterIds) {
        const found = next.characters.find((item) => item.id === id);
        if (!found) throw new Error(`캐릭터를 찾을 수 없습니다: ${id}`);
        characterSlots.push({ characterId: found.id, promptSetId: found.promptSets[0].id });
      }
    } else if (args.characterName) {
      let found = next.characters.find((item) => item.name === args.characterName);
      if (!found) {
        found = createCharacter(args.characterName);
        next.characters.push(found);
      }
      characterSlots.push({ characterId: found.id, promptSetId: found.promptSets[0].id });
    }

    const referenceId = args.referenceId ?? next.references[0]?.id ?? '';
    const project = createProject(args.name, {
      presetId: preset.id,
      emotionSetId: emotionSet.id,
      referenceId,
      mode: args.mode,
    });
    project.characters = characterSlots;
    if (args.folder) project.folder = args.folder;
    if (args.extraPrompt) project.extraPrompt = args.extraPrompt;
    next.projects.push(project);
    next.lastProjectId = project.id;
    await this.deps.library.save(next);
    return {
      projectId: project.id,
      projectName: project.name,
      beforeLibrary: before,
      afterLibrary: next,
      data: {
        projectId: project.id,
        name: project.name,
        mode: project.mode,
        presetId: preset.id,
        emotionSetId: emotionSet.id,
        characterIds: characterSlots.map((slot) => slot.characterId),
      },
      summary: `작업 「${project.name}」을(를) 만들었습니다.`,
    };
  }

  private async updateProject(args: z.infer<typeof updateProjectArgsSchema>) {
    const before = structuredClone(await this.deps.library.readCurrent());
    const next = structuredClone(before);
    const project = next.projects.find((item) => item.id === args.projectId);
    if (!project) throw new Error('지정한 작업을 찾을 수 없습니다.');
    if (args.name !== undefined) project.name = args.name;
    if (args.mode !== undefined) project.mode = args.mode;
    if (args.folder !== undefined) project.folder = args.folder || undefined;
    if (args.presetId !== undefined) {
      if (!next.presets.some((item) => item.id === args.presetId))
        throw new Error(`생성 설정을 찾을 수 없습니다: ${args.presetId}`);
      project.presetId = args.presetId;
    }
    if (args.emotionSetId !== undefined) {
      if (!next.emotionSets.some((item) => item.id === args.emotionSetId))
        throw new Error(`씬 모음을 찾을 수 없습니다: ${args.emotionSetId}`);
      project.emotionSetId = args.emotionSetId;
    }
    if (args.referenceId !== undefined) project.referenceId = args.referenceId;
    if (args.extraPrompt !== undefined) project.extraPrompt = args.extraPrompt;
    if (args.excludedEmotionIds !== undefined) project.excludedEmotionIds = args.excludedEmotionIds;
    if (args.characterIds !== undefined) {
      project.characters = args.characterIds.map((id) => {
        const found = next.characters.find((item) => item.id === id);
        if (!found) throw new Error(`캐릭터를 찾을 수 없습니다: ${id}`);
        const existing = project.characters.find((slot) => slot.characterId === id);
        return existing ?? { characterId: found.id, promptSetId: found.promptSets[0].id };
      });
    }
    project.updatedAt = new Date().toISOString();
    await this.deps.library.save(next);
    return {
      projectId: project.id,
      projectName: project.name,
      beforeLibrary: before,
      afterLibrary: next,
      data: { projectId: project.id, name: project.name, mode: project.mode },
      summary: `작업 「${project.name}」 설정을 수정했습니다.`,
    };
  }

  private async upsertCharacter(args: z.infer<typeof upsertCharacterArgsSchema>) {
    const before = structuredClone(await this.deps.library.readCurrent());
    const next = structuredClone(before);
    const existing =
      (args.id && next.characters.find((item) => item.id === args.id)) ||
      next.characters.find((item) => item.name === args.name);
    const incomingSets: CharacterPromptSet[] | undefined = args.promptSets?.map((item) =>
      createPromptSet(item.name, {
        ...(item.id ? { id: item.id } : {}),
        positive: item.positive,
        negative: item.negative,
      }),
    );
    if (!existing && !incomingSets?.length) {
      throw new Error('새 캐릭터를 만들 때는 promptSets가 최소 1개 필요합니다.');
    }

    const mergeRisuDraft = (
      current: RisuSheetDraft | undefined,
      incoming: z.infer<typeof risuDraftInputSchema> | null | undefined,
      replace: boolean,
    ): RisuSheetDraft | undefined => {
      if (incoming === undefined) return current;
      if (incoming === null) return undefined;
      let loreEntries: SheetLoreEntry[] | undefined = replace
        ? undefined
        : current?.loreEntries
          ? structuredClone(current.loreEntries)
          : undefined;
      if (incoming.loreEntries !== undefined) {
        const mapped: SheetLoreEntry[] = incoming.loreEntries.map((item) => ({
          id: item.id ?? newId(),
          name: item.name,
          keys: item.keys,
          content: item.content,
          ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
          ...(item.constant !== undefined ? { constant: item.constant } : {}),
        }));
        if (replace || !loreEntries?.length) {
          loreEntries = mapped;
        } else {
          for (const entry of mapped) {
            const match = loreEntries.find(
              (item) =>
                item.id === entry.id || item.name.toLowerCase() === entry.name.toLowerCase(),
            );
            if (match) {
              Object.assign(match, entry, { id: match.id });
            } else {
              loreEntries.push(entry);
            }
          }
        }
      }
      return {
        ...(replace ? {} : current),
        ...(incoming.creator !== undefined ? { creator: incoming.creator } : {}),
        ...(incoming.tags !== undefined ? { tags: incoming.tags } : {}),
        ...(incoming.scenario !== undefined ? { scenario: incoming.scenario } : {}),
        ...(incoming.firstMessage !== undefined ? { firstMessage: incoming.firstMessage } : {}),
        ...(incoming.alternateGreetings !== undefined
          ? { alternateGreetings: incoming.alternateGreetings }
          : {}),
        ...(incoming.systemPrompt !== undefined ? { systemPrompt: incoming.systemPrompt } : {}),
        ...(incoming.creatorNotes !== undefined ? { creatorNotes: incoming.creatorNotes } : {}),
        ...(incoming.lorebookName !== undefined ? { lorebookName: incoming.lorebookName } : {}),
        ...(loreEntries !== undefined ? { loreEntries } : {}),
      };
    };

    const mergeProfile = (current: CharacterProfile | undefined) => {
      if (args.profile === undefined) return current;
      if (args.profile === null) return undefined;
      const { risuDraft: incomingDraft, ...restProfile } = args.profile;
      const nextDraft = mergeRisuDraft(current?.risuDraft, incomingDraft, args.mode === 'replace');
      return cleanCharacterProfile({
        ...(args.mode === 'replace' ? {} : current),
        ...restProfile,
        ...(nextDraft !== undefined ? { risuDraft: nextDraft } : { risuDraft: undefined }),
        updatedAt: new Date().toISOString(),
      });
    };

    let characterId: string;
    let actionLabel: string;
    if (!existing) {
      const created = createCharacter(args.name, incomingSets);
      if (args.folder) created.folder = args.folder;
      const profile = mergeProfile(undefined);
      if (profile) created.profile = profile;
      next.characters.push(created);
      characterId = created.id;
      actionLabel = '추가했습니다';
    } else {
      existing.name = args.name;
      if (args.folder !== undefined) existing.folder = args.folder;
      if (incomingSets?.length) {
        if (args.mode === 'replace') {
          existing.promptSets = incomingSets;
        } else {
          for (const set of incomingSets) {
            const match = existing.promptSets.find(
              (item) => (set.id && item.id === set.id) || item.name === set.name,
            );
            if (match) {
              match.name = set.name;
              match.positive = set.positive;
              match.negative = set.negative;
            } else {
              existing.promptSets.push(set);
            }
          }
        }
      }
      const nextProfile = mergeProfile(existing.profile);
      if (nextProfile) existing.profile = nextProfile;
      else delete existing.profile;
      characterId = existing.id;
      actionLabel = '수정했습니다';
    }
    await this.deps.library.save(next);
    const saved = next.characters.find((item) => item.id === characterId)!;
    return {
      beforeLibrary: before,
      afterLibrary: next,
      data: {
        characterId: saved.id,
        name: saved.name,
        promptSets: saved.promptSets.map((item) => ({ id: item.id, name: item.name })),
        ...(saved.profile ? { profile: saved.profile } : {}),
      },
      summary: `캐릭터 「${saved.name}」(프롬프트 세트 ${saved.promptSets.length}개${saved.profile ? ' · 시트 포함' : ''})을(를) ${actionLabel}.`,
    };
  }

  private async upsertFolderBrief(args: z.infer<typeof upsertFolderBriefArgsSchema>) {
    const before = structuredClone(await this.deps.library.readCurrent());
    let next = structuredClone(before);
    const folder = args.folder;
    if (args.clear) {
      next = setFolderBrief(next, folder, undefined);
      await this.deps.library.save(next);
      return {
        beforeLibrary: before,
        afterLibrary: next,
        data: { folder, cleared: true },
        summary: `폴더 「${folder}」 시리즈 시트를 비웠습니다.`,
      };
    }
    const existing = next.folderBriefs?.[folder];
    let nextDraft = existing?.risuDraft;
    if (args.risuDraft === null) {
      nextDraft = undefined;
    } else if (args.risuDraft !== undefined) {
      const incoming = args.risuDraft;
      const mergedLore: SheetLoreEntry[] | undefined =
        incoming.loreEntries !== undefined
          ? [
              ...(existing?.risuDraft?.loreEntries ?? []).filter(
                (old) =>
                  !incoming.loreEntries!.some(
                    (inc) => inc.id === old.id || inc.name.toLowerCase() === old.name.toLowerCase(),
                  ),
              ),
              ...incoming.loreEntries.map((item) => ({
                id: item.id ?? newId(),
                name: item.name,
                keys: item.keys,
                content: item.content,
                ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
                ...(item.constant !== undefined ? { constant: item.constant } : {}),
              })),
            ]
          : existing?.risuDraft?.loreEntries;
      nextDraft = {
        ...existing?.risuDraft,
        ...(incoming.creator !== undefined ? { creator: incoming.creator } : {}),
        ...(incoming.tags !== undefined ? { tags: incoming.tags } : {}),
        ...(incoming.scenario !== undefined ? { scenario: incoming.scenario } : {}),
        ...(incoming.firstMessage !== undefined ? { firstMessage: incoming.firstMessage } : {}),
        ...(incoming.alternateGreetings !== undefined
          ? { alternateGreetings: incoming.alternateGreetings }
          : {}),
        ...(incoming.systemPrompt !== undefined ? { systemPrompt: incoming.systemPrompt } : {}),
        ...(incoming.creatorNotes !== undefined ? { creatorNotes: incoming.creatorNotes } : {}),
        ...(incoming.lorebookName !== undefined ? { lorebookName: incoming.lorebookName } : {}),
        ...(mergedLore !== undefined ? { loreEntries: mergedLore } : {}),
      };
    }
    const merged = {
      ...existing,
      ...(args.summary !== undefined ? { summary: args.summary } : {}),
      ...(args.styleGuide !== undefined ? { styleGuide: args.styleGuide } : {}),
      ...(args.avoid !== undefined ? { avoid: args.avoid } : {}),
      ...(args.preferredPresetId !== undefined
        ? { preferredPresetId: args.preferredPresetId }
        : {}),
      ...(args.preferredEmotionSetId !== undefined
        ? { preferredEmotionSetId: args.preferredEmotionSetId }
        : {}),
      ...(args.sourceCardName !== undefined ? { sourceCardName: args.sourceCardName } : {}),
      ...(args.risuDraft !== undefined ? { risuDraft: nextDraft } : {}),
      updatedAt: new Date().toISOString(),
    };
    next = setFolderBrief(next, folder, merged);
    await this.deps.library.save(next);
    const saved = next.folderBriefs?.[folder];
    return {
      beforeLibrary: before,
      afterLibrary: next,
      data: {
        folder,
        brief: saved ?? null,
        projectCount: next.projects.filter((project) => project.folder === folder).length,
      },
      summary: `폴더 「${folder}」 시리즈 시트를 저장했습니다.`,
    };
  }

  private async upsertEmotionSet(args: z.infer<typeof upsertEmotionSetArgsSchema>) {
    const before = structuredClone(await this.deps.library.readCurrent());
    const next = structuredClone(before);
    const existing =
      args.mode === 'create'
        ? undefined
        : (args.id && next.emotionSets.find((item) => item.id === args.id)) ||
          next.emotionSets.find((item) => item.name === args.name);

    let targetId: string;
    let countChange: string;
    if (!existing) {
      const created = createEmotionSet(args.name, []);
      if (args.folder) created.folder = args.folder;
      created.emotions = args.emotions.map((item) => buildEmotionFromInput(item));
      next.emotionSets.push(created);
      targetId = created.id;
      countChange = `새 씬 모음에 씬 ${created.emotions.length}개를 추가했습니다`;
    } else {
      existing.name = args.name;
      if (args.folder !== undefined) existing.folder = args.folder;
      if (args.mode === 'replace') {
        existing.emotions = args.emotions.map((item) => buildEmotionFromInput(item));
        countChange = `씬 ${existing.emotions.length}개로 교체했습니다`;
      } else if (args.mode === 'append') {
        const added = args.emotions.map((item) => buildEmotionFromInput(item));
        existing.emotions.push(...added);
        countChange = `씬 ${added.length}개를 추가했습니다`;
      } else {
        let updated = 0;
        let added = 0;
        for (const item of args.emotions) {
          const match = existing.emotions.find(
            (emotion) => (item.id && emotion.id === item.id) || emotion.name === item.name,
          );
          if (match) {
            const rebuilt = buildEmotionFromInput(item, match.id);
            Object.assign(match, rebuilt);
            updated += 1;
          } else {
            existing.emotions.push(buildEmotionFromInput(item));
            added += 1;
          }
        }
        countChange = [added && `${added}개 추가`, updated && `${updated}개 수정`]
          .filter(Boolean)
          .join(', ');
      }
      targetId = existing.id;
    }

    let project: Project | undefined;
    if (args.attachToProjectId) {
      project = next.projects.find((item) => item.id === args.attachToProjectId);
      if (!project) throw new Error(`연결할 작업을 찾을 수 없습니다: ${args.attachToProjectId}`);
      project.emotionSetId = targetId;
      project.updatedAt = new Date().toISOString();
    }

    await this.deps.library.save(next);
    const saved = next.emotionSets.find((item) => item.id === targetId)!;
    return {
      ...(project ? { projectId: project.id, projectName: project.name } : {}),
      beforeLibrary: before,
      afterLibrary: next,
      data: {
        emotionSetId: saved.id,
        name: saved.name,
        sceneCount: saved.emotions.length,
        emotions: saved.emotions.map((emotion) => ({ id: emotion.id, name: emotion.name })),
      },
      summary: `씬 모음 「${saved.name}」: ${countChange}.`,
    };
  }

  private async upsertPieceSet(args: z.infer<typeof upsertPieceSetArgsSchema>) {
    const before = structuredClone(await this.deps.library.readCurrent());
    const next = structuredClone(before);
    const existing =
      (args.id && next.pieceSets.find((item) => item.id === args.id)) ||
      next.pieceSets.find((item) => item.name === args.name);
    const incoming = args.pieces.map((item) => ({
      ...createPiece(item.name, item.prompt, item.multi),
      ...(item.id ? { id: item.id } : {}),
    }));

    let targetId: string;
    if (!existing) {
      const created = createPieceSet(args.name, []);
      if (args.folder) created.folder = args.folder;
      created.pieces = incoming;
      next.pieceSets.push(created);
      targetId = created.id;
    } else {
      existing.name = args.name;
      if (args.folder !== undefined) existing.folder = args.folder;
      if (args.mode === 'replace') {
        existing.pieces = incoming;
      } else {
        for (const piece of incoming) {
          const match = existing.pieces.find(
            (item) => (piece.id && item.id === piece.id) || item.name === piece.name,
          );
          if (match) {
            match.name = piece.name;
            match.prompt = piece.prompt;
            match.multi = piece.multi;
          } else {
            existing.pieces.push(piece);
          }
        }
      }
      targetId = existing.id;
    }
    await this.deps.library.save(next);
    const saved = next.pieceSets.find((item) => item.id === targetId)!;
    return {
      beforeLibrary: before,
      afterLibrary: next,
      data: {
        pieceSetId: saved.id,
        name: saved.name,
        pieceCount: saved.pieces.length,
      },
      summary: `프롬프트 조각 모음 「${saved.name}」(${saved.pieces.length}개)을(를) 저장했습니다.`,
    };
  }

  private async setFavorite(args: z.infer<typeof setFavoriteArgsSchema>) {
    const before = structuredClone(await this.deps.library.readCurrent());
    const next = structuredClone(before);
    const project = next.projects.find((item) => item.id === args.projectId);
    if (!project) throw new Error('지정한 작업을 찾을 수 없습니다.');
    const records = await this.deps.library.listGenerations(project.id);
    const record = records.find((item) => item.id === args.generationId);
    if (!record) throw new Error('지정한 생성 결과를 찾을 수 없습니다.');
    const emotionSet = next.emotionSets.find((item) => item.id === project.emotionSetId);
    const emotionId =
      args.emotionId ??
      (args.emotionName
        ? emotionSet?.emotions.find((emotion) => emotion.name === args.emotionName)?.id
        : undefined) ??
      record.emotionId;
    if (!emotionId) throw new Error('대표 이미지를 지정할 씬을 찾을 수 없습니다.');

    if (args.comboKey) {
      project.comboFavorites = {
        ...project.comboFavorites,
        [emotionId]: { ...project.comboFavorites?.[emotionId], [args.comboKey]: record.id },
      };
    } else {
      project.favorites = { ...project.favorites, [emotionId]: record.id };
    }
    project.updatedAt = new Date().toISOString();
    await this.deps.library.save(next);
    const emotionName =
      emotionSet?.emotions.find((emotion) => emotion.id === emotionId)?.name ?? record.emotionName;
    return {
      projectId: project.id,
      projectName: project.name,
      beforeLibrary: before,
      afterLibrary: next,
      data: { projectId: project.id, emotionId, generationId: record.id, comboKey: args.comboKey },
      summary: `「${project.name} › ${emotionName}」 대표 이미지를 지정했습니다.`,
    };
  }

  private async prepareAid(library: LibraryData, project: Project): Promise<JobAid | undefined> {
    const aid = projectAid(library, project);
    if (!aid) return undefined;
    const items = aidItems(aid);
    if (items.some((item) => !item?.image)) {
      throw new Error('선택한 캐릭터 레퍼런스 또는 바이브에 이미지가 없습니다.');
    }
    if (aid.kind === 'character') {
      return {
        kind: 'character',
        references: await Promise.all(
          aid.references.map(async ({ item }) => ({
            name: item!.name,
            ...(await this.deps.library.prepareAidInput(
              project.id,
              item!.image!.file,
              'character',
            )),
            target: item!.target,
            ...(item!.preferSameOutfit !== undefined
              ? { preferSameOutfit: item!.preferSameOutfit }
              : {}),
            strength: item!.strength,
            fidelity: item!.fidelity,
          })),
        ),
      };
    }
    return {
      kind: 'vibe',
      vibes: await Promise.all(
        aid.vibes.map(async ({ item }) => ({
          name: item!.name,
          ...(await this.deps.library.prepareAidInput(project.id, item!.image!.file, 'vibe')),
          strength: item!.strength,
          informationExtracted: item!.informationExtracted,
          ...(item!.encodingId ? { encodingId: item!.encodingId } : {}),
        })),
      ),
      normalize: project.normalizeVibes ?? true,
    };
  }

  private async enqueueScenes(args: z.infer<typeof enqueueScenesArgsSchema>, mcp: McpSettings) {
    const library = await this.deps.library.readCurrent();
    const project = library.projects.find((item) => item.id === args.projectId);
    if (!project) throw new Error('지정한 작업을 찾을 수 없습니다.');
    const resolved = resolveProject(library, project);
    if (resolved.missing.length) {
      throw new Error(`생성에 필요한 항목이 없습니다: ${resolved.missing.join(', ')}.`);
    }
    const { preset, emotionSet, reference } = resolved;
    if (!preset || !emotionSet) throw new Error('생성 설정 또는 씬 모음이 없습니다.');

    const excluded = new Set(project.excludedEmotionIds);
    const wantedIds = new Set<string>(args.emotionIds ?? []);
    if (args.emotionNames?.length) {
      const names = new Set(args.emotionNames);
      for (const emotion of emotionSet.emotions) {
        if (names.has(emotion.name)) wantedIds.add(emotion.id);
      }
    }
    const targetIds = wantedIds.size
      ? emotionSet.emotions.filter((emotion) => wantedIds.has(emotion.id)).map((e) => e.id)
      : emotionSet.emotions
          .filter((emotion) => !excluded.has(emotion.id) && hasScenePrompt(emotion))
          .map((e) => e.id);
    if (!targetIds.length) throw new Error('생성할 씬이 없습니다.');

    const characters: JobCharacter[] = resolved.characters.map(
      ({ character, promptSet, center }) => ({
        name: character.name,
        promptSet,
        center,
      }),
    );
    const aid = await this.prepareAid(library, project);
    const common = {
      project,
      preset,
      characters,
      emotionSet,
      emotionIds: targetIds,
      settings: library.settings,
      pieceSets: library.pieceSets,
      ...(args.variantsPerScene !== undefined ? { variantsOverride: args.variantsPerScene } : {}),
      aid,
    };

    let jobs: GenerationJobSnapshot[];
    if (project.mode === 'reference') {
      if (!reference?.image) throw new Error('인페인트에 참고 이미지가 없습니다.');
      const input = await this.deps.library.prepareInputs(project.id, reference);
      jobs = buildJobs({ ...common, reference, input });
    } else {
      jobs = buildTxt2ImgJobs(common);
    }

    const refine = project.autoRefine
      ? projectRefineSettings(project, preset, reference)
      : undefined;
    const lineFix = autoLineFixOn(project) ? library.settings.lineFix : undefined;
    if (refine || lineFix) {
      jobs = jobs.map((job) => ({
        ...job,
        ...(refine ? { refine } : {}),
        ...(lineFix ? { lineFix } : {}),
      }));
    }

    if (!jobs.length) throw new Error('생성할 작업이 없습니다. 씬 프롬프트를 확인하십시오.');
    if (jobs.length > mcp.maxBatchCount) {
      throw new Error(
        `1회 최대 생성 수(${mcp.maxBatchCount}장)를 넘습니다. 요청된 작업은 ${jobs.length}장입니다.`,
      );
    }

    const anlasEstimate = await this.deps.requests.estimate({ jobs });
    const perJobPaid = jobs.some((job) => estimateJobAnlas(job, this.deps.account.latest) > 0);
    if (mcp.freeOnly && (anlasEstimate > 0 || perJobPaid)) {
      const reasons = generationCostWarnings(jobs, this.deps.account.latest);
      throw new Error(
        `Opus 무료 범위만 허용이 켜져 있어 유료 생성(예상 ${anlasEstimate} Anlas)을 차단했습니다.${reasons.length ? ` ${reasons.join(' ')}` : ''}`,
      );
    }

    if (mcp.pauseOnEnqueue) await this.deps.queue.pause();
    const enqueued = await this.deps.requests.enqueue({
      jobs,
      ...(args.front ? { front: true } : {}),
    });

    return {
      projectId: project.id,
      projectName: project.name,
      enqueuedCount: jobs.length,
      anlasEstimate,
      data: {
        projectId: project.id,
        projectName: project.name,
        enqueuedCount: jobs.length,
        anlasEstimate,
        paused: enqueued.snapshot.paused,
      },
      summary: `작업 「${project.name}」 ${jobs.length}장을 큐에 등록했습니다 (예상 ${anlasEstimate} Anlas${enqueued.snapshot.paused ? ', 일시 중지 대기' : ''}).`,
    };
  }

  private async exportProject(args: z.infer<typeof exportProjectArgsSchema>) {
    const library = await this.deps.library.readCurrent();
    const project = library.projects.find((item) => item.id === args.projectId);
    if (!project) throw new Error('지정한 작업을 찾을 수 없습니다.');
    const emotionSet = library.emotionSets.find((item) => item.id === project.emotionSetId);
    if (!emotionSet) throw new Error('작업에 연결된 씬 모음이 없습니다.');

    const records = await this.deps.library.listGenerations(project.id);
    const defaults = library.settings.export;
    const format: ExportFormat = args.format ?? defaults.format;
    const quality = args.quality ?? defaults.quality;
    const target = args.target ?? defaults.target;
    const scope: ExportScope = args.scope ?? defaults.scope;
    const rawTemplate = args.filenameTemplate ?? defaults.filenameTemplate;
    const namesCombo = rawTemplate.includes('{combo}') || rawTemplate.includes('{comboNumber}');
    const template = scope === 'scene' || namesCombo ? rawTemplate : `${rawTemplate}_{combo}`;

    const picks = pickExportRecords(
      emotionSet.emotions,
      records,
      project.favorites,
      project.comboFavorites,
      target,
      scope,
    );
    if (!picks.length) throw new Error('내보낼 생성 이미지가 없습니다.');

    const stems = picks.map((pick) =>
      renderExportFilename(template, {
        emotion: pick.emotion.name,
        number: pick.number,
        total: emotionSet.emotions.length,
        character: pick.record.characterName,
        project: project.name,
        seed: pick.record.seed,
        model: pick.record.settings.model,
        createdAt: pick.record.createdAt,
        combo: scope === 'scene' ? undefined : pick.comboName,
        comboNumber: scope === 'scene' ? undefined : pick.comboNumber,
      }),
    );
    const fileNames = exportFileNames(stems, format);
    const exportsRoot = path.resolve(this.deps.library.root, 'exports');
    await fs.mkdir(exportsRoot, { recursive: true });
    const baseName = sanitizeFilenameStem(args.subfolder ?? `${project.name}_${dateStamp()}`);
    let targetDir = path.resolve(exportsRoot, baseName);
    for (let suffix = 2; await exists(targetDir); suffix += 1) {
      targetDir = path.resolve(exportsRoot, `${baseName}_${suffix}`);
    }
    if (!targetDir.startsWith(`${exportsRoot}${path.sep}`)) {
      throw new Error('내보내기 경로가 올바르지 않습니다.');
    }
    await fs.mkdir(targetDir, { recursive: true });

    for (let index = 0; index < picks.length; index += 1) {
      const source = await fs.readFile(
        await this.deps.library.resolveProjectReal(project.id, picks[index].record.file),
      );
      const converted = await exportImage(source, format, quality, defaults.processing);
      await atomicWrite(path.join(targetDir, fileNames[index]), converted);
    }

    const risuAssetNames = fileNames.map((file) =>
      file.slice(0, file.length - path.extname(file).length),
    );
    return {
      projectId: project.id,
      projectName: project.name,
      exportPath: targetDir,
      data: {
        directory: targetDir,
        count: fileNames.length,
        format,
        files: fileNames,
        risuAssetNames,
      },
      summary: `작업 「${project.name}」 이미지 ${fileNames.length}장을 내보냈습니다.`,
    };
  }

  private async getOpenRisuCard() {
    const summary = this.deps.risu?.getSummary();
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
          enabled: entry.enabled,
          constant: entry.constant,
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

  private async updateOpenRisuCard(args: z.infer<typeof updateOpenRisuCardArgsSchema>) {
    if (!this.deps.risu?.getSummary()) {
      throw new Error('현재 Risu 카드 탭에 열려 있는 카드가 없습니다. 먼저 카드를 여십시오.');
    }
    const { upsertLoreEntries, ...fields } = args;
    const { summary, changes } = this.deps.risu.patchFromAgent({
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

  private async importSceneResult(args: z.infer<typeof importSceneResultArgsSchema>) {
    if (
      !this.deps.library.projectDir ||
      !this.deps.library.emotionOutputDir ||
      !this.deps.library.toProjectRelative ||
      !this.deps.library.addGeneration
    ) {
      throw new Error('현재 환경에서는 외부 씬 이미지 반입을 지원하지 않습니다.');
    }

    const before = structuredClone(await this.deps.library.readCurrent());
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

    const existingRecords = await this.deps.library.listGenerations(project.id);
    const sameSceneCount = existingRecords.filter((item) => item.emotionId === emotion.id).length;
    const generationId = randomUUID();
    const createdAt = new Date().toISOString();
    const stem = sanitizeFilenameStem(
      `${emotion.name}_ext_${String(sameSceneCount + 1).padStart(2, '0')}`,
    );
    const kind: GenerationKind = 'txt2img';
    const outputPath = await uniquePath(
      this.deps.library.emotionOutputDir(project.id, kind, emotion.name),
      stem,
      stored.extension,
    );
    const thumbPath = path.join(
      this.deps.library.projectDir(project.id),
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
      file: this.deps.library.toProjectRelative(project.id, outputPath),
      thumbFile: this.deps.library.toProjectRelative(project.id, thumbPath),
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

    await this.deps.library.addGeneration(record);
    this.deps.onGenerationAdded?.(record);

    let afterLibrary: LibraryData | undefined;
    if (args.setFavorite) {
      project.favorites[emotion.id] = record.id;
      project.updatedAt = createdAt;
      await this.deps.library.save(next);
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

  private async addRisuAsset(args: z.infer<typeof addRisuAssetArgsSchema>) {
    if (!this.deps.risu?.getSummary() || !this.deps.risu.addAssetFromBuffer) {
      throw new Error('현재 Risu 카드 탭에 열려 있는 카드가 없습니다. 먼저 카드를 여십시오.');
    }
    const decoded = await readExternalImageBuffer({
      filePath: args.filePath,
      imageBase64: args.imageBase64,
    });
    const added = await this.deps.risu.addAssetFromBuffer({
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

  private async buildRisuCardFromSheet(args: z.infer<typeof buildRisuCardFromSheetArgsSchema>) {
    if (!this.deps.risu?.createFromDraft) {
      throw new Error('현재 환경에서는 Risu 카드 초안 생성을 지원하지 않습니다.');
    }
    const library = await this.deps.library.readCurrent();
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

    let summary = this.deps.risu.createFromDraft({
      ...draft,
      ...(Object.keys(sourceLink).length ? { source: sourceLink } : {}),
    });
    let packedScenes = 0;
    let cbsTags: string[] = [];

    if (args.packScenes && this.deps.risu.packProjectScenes && targetProject) {
      const emotionSet = library.emotionSets.find((item) => item.id === targetProject.emotionSetId);
      const records = await this.deps.library.listGenerations(targetProject.id);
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
          const packed = await this.deps.risu.packProjectScenes({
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
}
