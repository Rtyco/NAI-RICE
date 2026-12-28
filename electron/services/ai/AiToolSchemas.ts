import { z } from 'zod';
import type { McpActivityKind } from '../../../src/core/ai/types';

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
export const listProjectsArgsSchema = z.object({
  query: z.string().trim().min(1).optional(),
  folder: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

export const getProjectArgsSchema = z.object({
  projectId: z.string().min(1).optional(),
  projectName: z.string().min(1).optional(),
});

export const listLibraryArgsSchema = z.object({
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

export const getSceneResultsArgsSchema = z.object({
  projectId: z.string().min(1),
  emotionId: z.string().min(1).optional(),
  emotionName: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
  includeThumbnails: z.boolean().default(false),
});

export const getAgentContextArgsSchema = z.object({
  limit: z.number().int().min(1).max(50).default(20),
  includeToolSummaries: z.boolean().default(false),
});

export const searchDanbooruTagsArgsSchema = z.object({
  queries: z.array(z.string().trim().min(1).max(120)).min(1).max(20),
  category: z.enum(['general', 'artist', 'copyright', 'character', 'meta', 'nai']).optional(),
  limit: z.number().int().min(1).max(30).default(10),
  minCount: z.number().int().min(0).max(10_000_000).default(0),
});

export const validatePromptTagsArgsSchema = z.object({
  prompt: z.string().max(16_000),
  autoFixAliases: z.boolean().default(true),
});

export const createProjectArgsSchema = z.object({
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

export const updateProjectArgsSchema = z.object({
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

export const risuDraftInputSchema = z.object({
  description: z.string().max(24000).optional(),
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

export const upsertCharacterArgsSchema = z.object({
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

export const upsertFolderBriefArgsSchema = z.object({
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

export const buildRisuCardFromSheetArgsSchema = z.object({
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

export const emotionInputSchema = z.object({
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

export const upsertEmotionSetArgsSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1),
  folder: z.string().trim().min(1).optional(),
  mode: z.enum(['create', 'append', 'replace', 'upsert']).default('upsert'),
  emotions: z.array(emotionInputSchema).min(1),
  attachToProjectId: z.string().min(1).optional(),
});

export const upsertPieceSetArgsSchema = z.object({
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

export const setFavoriteArgsSchema = z.object({
  projectId: z.string().min(1),
  emotionId: z.string().min(1).optional(),
  emotionName: z.string().min(1).optional(),
  generationId: z.string().min(1),
  comboKey: z.string().min(1).optional(),
});

export const enqueueScenesArgsSchema = z.object({
  projectId: z.string().min(1),
  emotionIds: z.array(z.string().min(1)).optional(),
  emotionNames: z.array(z.string().min(1)).optional(),
  variantsPerScene: z.number().int().min(1).max(20).optional(),
  front: z.boolean().default(false),
});

export const exportProjectArgsSchema = z.object({
  projectId: z.string().min(1),
  format: z.enum(['png', 'webp', 'avif']).optional(),
  quality: z.number().int().min(1).max(100).optional(),
  target: z.enum(['favorite', 'latest']).optional(),
  scope: z.enum(['scene', 'combo', 'all']).optional(),
  filenameTemplate: z.string().min(1).optional(),
  subfolder: z.string().trim().min(1).optional(),
});

export const getRisuCardGuideArgsSchema = z.object({
  language: z.enum(['ko', 'en']).optional(),
});

export const updateOpenRisuCardArgsSchema = z.object({
  name: z.string().trim().min(1).optional(),
  nickname: z.string().optional(),
  creator: z.string().optional(),
  characterVersion: z.string().optional(),
  tags: z.array(z.string()).optional(),
  description: z.string().optional(),
  personality: z.string().optional(),
  scenario: z.string().optional(),
  firstMessage: z.string().optional(),
  alternateGreetings: z.array(z.string()).optional(),
  exampleMessage: z.string().optional(),
  systemPrompt: z.string().optional(),
  postHistoryInstructions: z.string().optional(),
  creatorNotes: z.string().optional(),
  additionalText: z.string().optional(),
  depthPromptDepth: z.number().int().min(0).max(1000).optional(),
  depthPromptText: z.string().optional(),
  backgroundHTML: z.string().optional(),
  defaultVariables: z.string().optional(),
  customModuleToggle: z.string().optional(),
  upsertLoreEntries: z
    .array(
      z.object({
        name: z.string().trim().min(1),
        keys: z.array(z.string()).optional(),
        secondaryKeys: z.array(z.string()).optional(),
        content: z.string(),
        enabled: z.boolean().optional(),
        constant: z.boolean().optional(),
        selective: z.boolean().optional(),
        useRegex: z.boolean().optional(),
        insertionOrder: z.number().int().min(0).max(1000).optional(),
        activationPercent: z.number().int().min(0).max(100).nullable().optional(),
      }),
    )
    .optional(),
});

export const importSceneResultArgsSchema = z.object({
  projectId: z.string().min(1),
  emotionId: z.string().min(1).optional(),
  emotionName: z.string().trim().min(1).optional(),
  filePath: z.string().trim().min(1).optional(),
  imageBase64: z.string().trim().min(1).optional(),
  sourceLabel: z.string().trim().max(80).optional(),
  prompt: z.string().max(4000).optional(),
  setFavorite: z.boolean().default(false),
});

export const addRisuAssetArgsSchema = z.object({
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
    name: 'get_agent_context',
    description:
      '내장 AI 에이전트의 현재 대화 세션(제목, 연결 작업, 인용 항목, 최근 메시지)을 조회합니다. MCP 연결 · 권한에서 내장 에이전트 컨텍스트 읽기를 허용한 경우에만 동작합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 20,
          description: '최근 메시지 최대 개수 (1~50)',
        },
        includeToolSummaries: {
          type: 'boolean',
          default: false,
          description: 'true면 각 응답에서 실행한 도구 이름과 결과 요약을 함께 반환',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'search_danbooru_tags',
    description:
      'NAI RICE에 내장된 Danbooru·NovelAI 태그 사전(약 22만 개)에서 정식 태그명·분류·게시물 수를 검색합니다. 한 번에 최대 20개 검색어를 묶어 조회할 수 있습니다.',
    inputSchema: {
      type: 'object',
      required: ['queries'],
      properties: {
        queries: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: { type: 'string' },
          description:
            '조회할 영어 키워드 또는 태그 목록 (예: ["silver hair", "twin tails", "blush"])',
        },
        category: {
          type: 'string',
          enum: ['general', 'artist', 'copyright', 'character', 'meta', 'nai'],
          description: '특정 태그 분류만 필터링 (생략 시 전체)',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 30,
          default: 10,
          description: '검색어당 최대 반환 개수',
        },
        minCount: {
          type: 'integer',
          minimum: 0,
          default: 0,
          description: '최소 게시물 수 필터 (희귀 태그 제외용)',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'validate_prompt_tags',
    description:
      '프롬프트 문자열의 각 토큰이 내장 Danbooru·NovelAI 사전에 있는지 검사하고, 가중치·괄호·`<세트.조각>`·`##주석##`·`artist:`·`year`·`rating:`·`source#` 문법은 보존한 채 별칭·밑줄을 정식 태그로 정규화하며 미등록 토큰의 추천 태그를 반환합니다.',
    inputSchema: {
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', description: '검사할 영어 프롬프트 문자열' },
        autoFixAliases: {
          type: 'boolean',
          default: true,
          description:
            'true면 별칭과 밑줄(`_`)을 NovelAI 정식 태그로 자동 치환한 normalizedPrompt를 반환',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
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
      '캐릭터와 의상/버전별 프롬프트 세트 및 캐릭터 시트(profile: 성격·외형 요약·연출 규칙·권장 프리셋/씬 모음)를 새로 만들거나 수정합니다. profile.risuDraft를 작성할 때는 먼저 get_risu_card_guide로 작성 규칙을 확인하십시오.',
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
              description: 'Risu 카드 초안(첫 메시지·태그·로어북)',
              properties: {
                description: {
                  type: 'string',
                  description: '카드 전용 설명. 생략하면 시트 본문으로 구성합니다.',
                },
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
      '작업 폴더(시리즈, 예: 라피스) 단위의 공통 시트(세계관·공통 화풍·금지 사항·권장 구성·선택적 시리즈 Risu 초안/공통 로어북)를 저장하거나 삭제합니다. risuDraft를 작성할 때는 먼저 get_risu_card_guide로 작성 규칙을 확인하십시오.',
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
            description: {
              type: 'string',
              description: '카드 전용 설명. 생략하면 시트 본문으로 구성합니다.',
            },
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
              prompt: {
                type: 'string',
                description:
                  '씬 프롬프트. 핵심 표정·동작 강조에는 숫자 가중치(예: 1.2::blush, embarrassed::, looking away)를 선별적으로 활용할 수 있습니다.',
              },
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
    name: 'get_risu_card_guide',
    description:
      'RisuAI 캐릭터 카드(단일봇·시뮬봇)와 시트 risuDraft를 작성·수정하기 전에 참조하는 공식 문법 가이드(마크다운 서식, 필드 역할, 기초 템플릿, 로어북·데코레이터, CBS·토글·CSS 규칙 및 사용자 커스텀 지침)를 조회합니다. Risu 카드를 작성하거나 수정하기 전에 먼저 호출하십시오.',
    inputSchema: {
      type: 'object',
      properties: {
        language: {
          type: 'string',
          enum: ['ko', 'en'],
          description: '가이드 언어 지정 (생략 시 현재 Risu 카드 언어 및 가이드 언어 설정을 따름)',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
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
      '현재 「Risu 카드」 탭에 열려 있는 캐릭터 카드의 기본 정보(설명·첫 메시지·추가 첫 메시지·제작자 코멘트·닉네임·태그), 고급 설정(시스템 프롬프트·글로벌 노트 덮어쓰기·추가 디스크립션·예시 대화·깊이 프롬프트·백그라운드 임베딩·기본 변수·커스텀 토글) 또는 로어북을 수정·추가합니다. 작성 전 get_risu_card_guide로 문법과 기초 템플릿을 확인하십시오. 현행 RisuAI 기준에 맞춰 성격·배경 설정은 설명(description)이나 로어북에 작성하며, 원본의 Risu 확장 설정은 보존됩니다.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        nickname: { type: 'string' },
        creator: { type: 'string' },
        characterVersion: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        description: { type: 'string' },
        personality: {
          type: 'string',
          description:
            '레거시 호환 전용. 현행 RisuAI에서는 비워 두고 description이나 로어북을 사용하십시오.',
        },
        scenario: {
          type: 'string',
          description:
            '레거시 호환 전용. 현행 RisuAI에서는 비워 두고 description이나 로어북을 사용하십시오.',
        },
        firstMessage: { type: 'string' },
        alternateGreetings: {
          type: 'array',
          items: { type: 'string' },
          description: '추가 첫 메시지 목록',
        },
        exampleMessage: { type: 'string' },
        systemPrompt: { type: 'string' },
        postHistoryInstructions: { type: 'string' },
        creatorNotes: { type: 'string' },
        additionalText: { type: 'string' },
        depthPromptDepth: { type: 'integer', minimum: 0, maximum: 1000 },
        depthPromptText: { type: 'string' },
        backgroundHTML: { type: 'string' },
        defaultVariables: { type: 'string' },
        customModuleToggle: { type: 'string' },
        upsertLoreEntries: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'content'],
            properties: {
              name: { type: 'string' },
              keys: { type: 'array', items: { type: 'string' } },
              secondaryKeys: {
                type: 'array',
                items: { type: 'string' },
                description: '멀티플 키(selective=true)일 때 함께 매칭할 두번째 키 목록',
              },
              content: { type: 'string' },
              enabled: { type: 'boolean' },
              constant: { type: 'boolean' },
              selective: {
                type: 'boolean',
                description: 'true면 keys와 secondaryKeys 모두 매칭 시 활성화',
              },
              useRegex: {
                type: 'boolean',
                description: 'true면 keys를 /패턴/플래그 정규식으로 해석',
              },
              insertionOrder: {
                type: 'integer',
                minimum: 0,
                maximum: 1000,
                description: '배치 순서 (기본 100)',
              },
              activationPercent: {
                type: ['integer', 'null'],
                minimum: 0,
                maximum: 100,
                description: '발동 확률 (0~100, null이면 100% 기본값)',
              },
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
      '캐릭터 시트(characterId/characterName) 또는 시리즈 시트(folder)의 설정·로어북으로 새 Risu 카드 초안을 만들어 「Risu 카드」 탭에 엽니다. packScenes=true와 projectId를 지정하면 생성된 대표 씬 이미지도 함께 에셋으로 패킹합니다. 카드 본문을 다듬기 전에는 get_risu_card_guide로 작성 규칙을 확인하십시오.',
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

export function toolKind(name: string): McpActivityKind {
  if (
    name === 'list_projects' ||
    name === 'get_project' ||
    name === 'list_library' ||
    name === 'get_queue_status' ||
    name === 'get_scene_results' ||
    name === 'get_agent_context' ||
    name === 'get_open_risu_card' ||
    name === 'get_risu_card_guide' ||
    name === 'search_danbooru_tags' ||
    name === 'validate_prompt_tags'
  ) {
    return 'read';
  }
  if (name === 'enqueue_scenes') return 'generate';
  if (name === 'export_project') return 'export';
  return 'write';
}
