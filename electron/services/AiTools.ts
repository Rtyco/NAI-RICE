import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { z } from 'zod';
import { AGENT_CONTEXT_TOOL_NAMES, RISU_CARD_TOOL_NAMES } from '../../src/core/ai/toolCatalog';
import type {
  AgentSessionState,
  McpActivityEntry,
  McpSettings,
  McpToolInfo,
  McpToolTestResult,
  TagValidationMode,
  ToolExecutionPolicy,
} from '../../src/core/ai/types';
import type { PromptFieldValidationEntry } from '../../src/core/prompts/TagValidator';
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
import { atomicWrite, dateStamp, exists, KeyedMutex } from './fsUtils';
import { exportImage } from './Images';
import { TagDictionaryService } from './TagDictionary';
import {
  handleAddRisuAsset,
  handleBuildRisuCardFromSheet,
  handleGetOpenRisuCard,
  handleGetRisuCardGuide,
  handleImportSceneResult,
  handleUpdateOpenRisuCard,
} from './ai/AiRisuHandlers';
import {
  addRisuAssetArgsSchema,
  buildRisuCardFromSheetArgsSchema,
  createProjectArgsSchema,
  enqueueScenesArgsSchema,
  exportProjectArgsSchema,
  getAgentContextArgsSchema,
  getProjectArgsSchema,
  getRisuCardGuideArgsSchema,
  getSceneResultsArgsSchema,
  importSceneResultArgsSchema,
  listLibraryArgsSchema,
  listProjectsArgsSchema,
  MCP_TOOL_DEFINITIONS,
  searchDanbooruTagsArgsSchema,
  setFavoriteArgsSchema,
  toolKind,
  updateOpenRisuCardArgsSchema,
  updateProjectArgsSchema,
  upsertCharacterArgsSchema,
  upsertEmotionSetArgsSchema,
  upsertFolderBriefArgsSchema,
  upsertPieceSetArgsSchema,
  validatePromptTagsArgsSchema,
  type emotionInputSchema,
  type McpToolDefinition,
  type risuDraftInputSchema,
} from './ai/AiToolSchemas';

export { MCP_TOOL_DEFINITIONS, type McpToolDefinition };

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
      secondaryKeys?: string[];
      content: string;
      enabled?: boolean;
      constant?: boolean;
      selective?: boolean;
      useRegex?: boolean;
      insertionOrder?: number;
      activationPercent?: number | null;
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
  getAgentState?: () => AgentSessionState | null;
  tagDictionary?: TagDictionaryService;
  onLibraryChanged?: (change: McpExternalLibraryChange) => void;
  onGenerationAdded?: (record: GenerationRecord) => void;
  downloadZip?: (
    name: string,
    files: string[],
    convert: (index: number) => Promise<Buffer>,
  ) => Promise<string>;
  onActivity?: (entry: McpActivityEntry) => void;
};

const MAX_ACTIVITIES = 100;
const MAX_SNAPSHOTS = 15;
const SUMMARY_TEXT_LIMIT = 4000;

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
  private readonly tagDictionary: TagDictionaryService;

  constructor(private readonly deps: AiToolsDeps) {
    this.tagDictionary = deps.tagDictionary ?? new TagDictionaryService();
  }

  dispose(): void {
    this.tagDictionary.dispose();
  }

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
      allowImageTransfer: mcp.allowImageTransfer,
      allowRisuCardRead: mcp.allowRisuCardRead,
      allowAgentContextRead: mcp.allowAgentContextRead,
      disabledTools: mcp.disabledTools,
      tagValidation: mcp.tagValidation,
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
          `도구 「${name}」이(가) 차단되어 있습니다. MCP 도구 관리 탭에서 허용하십시오.`,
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
      if (RISU_CARD_TOOL_NAMES.has(name) && !policy.allowRisuCardRead) {
        throw new Error(
          '열린 Risu 카드 접근이 꺼져 있습니다. MCP 연결 · 권한에서 허용한 뒤 다시 시도하십시오.',
        );
      }
      if (AGENT_CONTEXT_TOOL_NAMES.has(name) && !policy.allowAgentContextRead) {
        throw new Error(
          '내장 에이전트 컨텍스트 읽기가 꺼져 있습니다. MCP 연결 · 권한에서 허용한 뒤 다시 시도하십시오.',
        );
      }

      // 비용 안전장치(freeOnly·pauseOnEnqueue·maxBatchCount)와 사전 태그 검증은 채널과 무관하게 항상 강제한다.
      const effectiveMcp: McpSettings = {
        ...mcp,
        freeOnly: policy.freeOnly,
        pauseOnEnqueue: policy.pauseOnEnqueue,
        maxBatchCount: policy.maxBatchCount,
        tagValidation: policy.tagValidation ?? mcp.tagValidation,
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
      case 'get_agent_context':
        return this.getAgentContext(getAgentContextArgsSchema.parse(rawArgs));
      case 'search_danbooru_tags':
        return this.searchDanbooruTags(searchDanbooruTagsArgsSchema.parse(rawArgs));
      case 'validate_prompt_tags':
        return this.validatePromptTags(validatePromptTagsArgsSchema.parse(rawArgs));
      case 'create_project':
        return this.createProject(createProjectArgsSchema.parse(rawArgs), mcp.tagValidation);
      case 'update_project':
        return this.updateProject(updateProjectArgsSchema.parse(rawArgs), mcp.tagValidation);
      case 'upsert_character':
        return this.upsertCharacter(upsertCharacterArgsSchema.parse(rawArgs), mcp.tagValidation);
      case 'upsert_folder_brief':
        return this.upsertFolderBrief(upsertFolderBriefArgsSchema.parse(rawArgs));
      case 'upsert_emotion_set':
        return this.upsertEmotionSet(upsertEmotionSetArgsSchema.parse(rawArgs), mcp.tagValidation);
      case 'upsert_piece_set':
        return this.upsertPieceSet(upsertPieceSetArgsSchema.parse(rawArgs), mcp.tagValidation);
      case 'set_favorite':
        return this.setFavorite(setFavoriteArgsSchema.parse(rawArgs));
      case 'enqueue_scenes':
        return this.enqueueScenes(enqueueScenesArgsSchema.parse(rawArgs), mcp);
      case 'export_project':
        return this.exportProject(exportProjectArgsSchema.parse(rawArgs));
      case 'get_risu_card_guide':
        return handleGetRisuCardGuide(this.deps, getRisuCardGuideArgsSchema.parse(rawArgs));
      case 'get_open_risu_card':
        return handleGetOpenRisuCard(this.deps);
      case 'update_open_risu_card':
        return handleUpdateOpenRisuCard(this.deps, updateOpenRisuCardArgsSchema.parse(rawArgs));
      case 'import_scene_result':
        return handleImportSceneResult(this.deps, importSceneResultArgsSchema.parse(rawArgs));
      case 'add_risu_asset':
        return handleAddRisuAsset(this.deps, addRisuAssetArgsSchema.parse(rawArgs));
      case 'build_risu_card_from_sheet':
        return handleBuildRisuCardFromSheet(
          this.deps,
          buildRisuCardFromSheetArgsSchema.parse(rawArgs),
          pickExportRecords,
        );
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
                policy.source === 'mcp'
                  ? '이미지 외부 전송이 꺼져 있어 썸네일을 제외했습니다. MCP 연결 · 권한에서 허용할 수 있습니다.'
                  : '이미지 외부 전송 설정이 꺼져 있어 썸네일을 제외했습니다. AI 에이전트 설정에서 켤 수 있습니다.',
            }
          : {}),
      },
      images,
      summary: `작업 「${project.name}」 결과 ${results.length}개를 조회했습니다.`,
    };
  }

  private getAgentContext(args: z.infer<typeof getAgentContextArgsSchema>) {
    const state = this.deps.getAgentState?.();
    if (!state) {
      return {
        data: {
          available: false,
          messages: [],
          totalMessages: 0,
        },
        summary: '내장 에이전트 세션을 찾을 수 없습니다.',
      };
    }
    const recent = state.messages.slice(-args.limit).map((message) => ({
      role: message.role,
      text: message.text.length > 4000 ? `${message.text.slice(0, 4000)}…` : message.text,
      timestamp: message.timestamp,
      ...(args.includeToolSummaries && message.steps?.length
        ? {
            tools: message.steps.map((step) => ({
              tool: step.tool,
              status: step.status,
              summary: step.resultSummary ?? step.summary,
            })),
          }
        : {}),
    }));
    const title = state.sessionTitle || '새 대화';
    return {
      data: {
        available: true,
        sessionId: state.sessionId,
        sessionTitle: title,
        projectId: state.projectId,
        projectName: state.projectName,
        running: state.running,
        activeReferences: (state.activeReferences ?? []).map((ref) => ({
          source: ref.source,
          label: ref.label,
          ...(ref.detail ? { detail: ref.detail } : {}),
        })),
        totalMessages: state.messages.length,
        messages: recent,
      },
      ...(state.projectId ? { projectId: state.projectId } : {}),
      ...(state.projectName ? { projectName: state.projectName } : {}),
      summary: recent.length
        ? `내장 에이전트 대화 「${title}」 최근 ${recent.length}건 조회`
        : `내장 에이전트 대화 「${title}」 비어 있음`,
    };
  }

  private async searchDanbooruTags(args: z.infer<typeof searchDanbooruTagsArgsSchema>) {
    const dict = await this.tagDictionary.get();
    const results = dict.search(args.queries, {
      category: args.category,
      limit: args.limit,
      minCount: args.minCount,
    });
    const matchedTotal = results.reduce((sum, item) => sum + item.matches.length, 0);
    return {
      data: {
        dictionarySize: dict.size,
        results,
      },
      summary: `Danbooru 태그 사전에서 ${results.length}건 검색(${matchedTotal}개 일치)을 조회했습니다.`,
    };
  }

  private async validatePromptTags(args: z.infer<typeof validatePromptTagsArgsSchema>) {
    const dict = await this.tagDictionary.get();
    const report = dict.validatePrompt(args.prompt, {
      autoFixAliases: args.autoFixAliases,
      maxSuggestions: 5,
    });
    const unknownCount = report.unknownTags.length;
    return {
      data: {
        valid: report.valid,
        totalTags: report.totalTags,
        validCount: report.validCount,
        exemptCount: report.exemptCount,
        aliasFixCount: report.aliasFixes.length,
        aliasFixes: report.aliasFixes.slice(0, 50),
        unknownCount,
        unknownTags: report.unknownTags.slice(0, 50),
        normalizedPrompt: report.normalizedPrompt,
        changed: report.changed,
      },
      summary: report.valid
        ? `프롬프트 태그 ${report.totalTags}개를 검증했습니다 (모두 사전 등록${report.aliasFixes.length ? `, 별칭 정규화 ${report.aliasFixes.length}개` : ''}).`
        : `프롬프트 태그 ${report.totalTags}개 중 사전에 없는 토큰 ${unknownCount}개를 찾았습니다.`,
    };
  }

  private async applyPromptTagValidation(
    entries: PromptFieldValidationEntry[],
    mode: TagValidationMode,
  ): Promise<{
    normalizedByField: Map<string, string>;
    summary?: {
      mode: TagValidationMode;
      aliasFixCount: number;
      unknownCount: number;
      aliasFixes?: Array<{
        field: string;
        from: string;
        to: string;
        reason: 'alias' | 'underscore';
      }>;
      unknownTags?: Array<{ field: string; token: string; suggestions: string[] }>;
    };
  }> {
    const passthrough = new Map(entries.map((entry) => [entry.field, entry.value]));
    if (mode === 'off' || entries.every((entry) => !entry.value.trim())) {
      return { normalizedByField: passthrough };
    }
    const dict = await this.tagDictionary.get();
    const report = dict.validatePromptFields(entries, {
      autoFixAliases: true,
      maxSuggestions: 5,
    });
    if (mode === 'strict' && report.unknownTags.length > 0) {
      const preview = report.unknownTags.slice(0, 15).map((item) => {
        const sugg = item.suggestions.length ? ` (추천: ${item.suggestions.join(', ')})` : '';
        return `- [${item.field}] "${item.token}"${sugg}`;
      });
      const more =
        report.unknownTags.length > 15 ? `\n… 외 ${report.unknownTags.length - 15}개` : '';
      throw new Error(
        `사전 태그 강제 모드: 내장 Danbooru 사전에 없는 태그 ${report.unknownTags.length}개가 있어 저장을 차단했습니다.\n${preview.join('\n')}${more}\nsearch_danbooru_tags 또는 validate_prompt_tags로 정식 태그로 수정한 뒤 다시 저장하십시오.`,
      );
    }
    const summary =
      report.aliasFixes.length > 0 || report.unknownTags.length > 0
        ? {
            mode,
            aliasFixCount: report.aliasFixes.length,
            unknownCount: report.unknownTags.length,
            ...(report.aliasFixes.length ? { aliasFixes: report.aliasFixes.slice(0, 30) } : {}),
            ...(report.unknownTags.length ? { unknownTags: report.unknownTags.slice(0, 30) } : {}),
          }
        : undefined;
    return { normalizedByField: report.normalizedByField, summary };
  }

  private async createProject(
    args: z.infer<typeof createProjectArgsSchema>,
    tagValidation: TagValidationMode,
  ) {
    const validated = args.extraPrompt
      ? await this.applyPromptTagValidation(
          [{ field: 'extraPrompt', value: args.extraPrompt }],
          tagValidation,
        )
      : undefined;
    const extraPrompt = validated
      ? (validated.normalizedByField.get('extraPrompt') ?? args.extraPrompt)
      : args.extraPrompt;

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
    if (extraPrompt) project.extraPrompt = extraPrompt;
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
        ...(validated?.summary ? { tagValidation: validated.summary } : {}),
      },
      summary: `작업 「${project.name}」을(를) 만들었습니다.`,
    };
  }

  private async updateProject(
    args: z.infer<typeof updateProjectArgsSchema>,
    tagValidation: TagValidationMode,
  ) {
    const validated =
      args.extraPrompt !== undefined
        ? await this.applyPromptTagValidation(
            [{ field: 'extraPrompt', value: args.extraPrompt }],
            tagValidation,
          )
        : undefined;
    const extraPrompt = validated
      ? (validated.normalizedByField.get('extraPrompt') ?? args.extraPrompt)
      : args.extraPrompt;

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
    if (extraPrompt !== undefined) project.extraPrompt = extraPrompt;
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
      data: {
        projectId: project.id,
        name: project.name,
        mode: project.mode,
        ...(validated?.summary ? { tagValidation: validated.summary } : {}),
      },
      summary: `작업 「${project.name}」 설정을 수정했습니다.`,
    };
  }

  private async upsertCharacter(
    args: z.infer<typeof upsertCharacterArgsSchema>,
    tagValidation: TagValidationMode,
  ) {
    const promptEntries: PromptFieldValidationEntry[] = [];
    args.promptSets?.forEach((item, index) => {
      promptEntries.push({
        field: `promptSets[${index}](${item.name}).positive`,
        value: item.positive,
      });
      if (item.negative) {
        promptEntries.push({
          field: `promptSets[${index}](${item.name}).negative`,
          value: item.negative,
        });
      }
    });
    const validated = promptEntries.length
      ? await this.applyPromptTagValidation(promptEntries, tagValidation)
      : undefined;

    const before = structuredClone(await this.deps.library.readCurrent());
    const next = structuredClone(before);
    const existing =
      (args.id && next.characters.find((item) => item.id === args.id)) ||
      next.characters.find((item) => item.name === args.name);
    const incomingSets: CharacterPromptSet[] | undefined = args.promptSets?.map((item, index) =>
      createPromptSet(item.name, {
        ...(item.id ? { id: item.id } : {}),
        positive:
          validated?.normalizedByField.get(`promptSets[${index}](${item.name}).positive`) ??
          item.positive,
        negative:
          validated?.normalizedByField.get(`promptSets[${index}](${item.name}).negative`) ??
          item.negative,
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
        ...(incoming.description !== undefined ? { description: incoming.description } : {}),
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
        ...(validated?.summary ? { tagValidation: validated.summary } : {}),
      },
      summary: `캐릭터 「${saved.name}」(프롬프트 세트 ${saved.promptSets.length}개${saved.profile ? ' · 시트 포함' : ''}${validated?.summary?.unknownCount ? ` · 사전 미등록 ${validated.summary.unknownCount}개` : ''})을(를) ${actionLabel}.`,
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
        ...(incoming.description !== undefined ? { description: incoming.description } : {}),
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

  private async upsertEmotionSet(
    args: z.infer<typeof upsertEmotionSetArgsSchema>,
    tagValidation: TagValidationMode,
  ) {
    const promptEntries: PromptFieldValidationEntry[] = [];
    args.emotions.forEach((em, eIdx) => {
      const base = `emotions[${eIdx}](${em.name})`;
      promptEntries.push({ field: `${base}.prompt`, value: em.prompt });
      if (em.negative !== undefined) {
        promptEntries.push({ field: `${base}.negative`, value: em.negative });
      }
      em.extraPrompts?.forEach((text, xIdx) => {
        promptEntries.push({ field: `${base}.extraPrompts[${xIdx}]`, value: text });
      });
      em.slots?.forEach((slot, sIdx) => {
        slot.forEach((opt, oIdx) => {
          promptEntries.push({
            field: `${base}.slots[${sIdx}][${oIdx}].prompt`,
            value: opt.prompt,
          });
          opt.characterPrompts.forEach((cp, cIdx) => {
            promptEntries.push({
              field: `${base}.slots[${sIdx}][${oIdx}].characterPrompts[${cIdx}]`,
              value: cp,
            });
          });
        });
      });
    });
    const validated = await this.applyPromptTagValidation(promptEntries, tagValidation);
    const normalizedEmotions = args.emotions.map((em, eIdx) => {
      const base = `emotions[${eIdx}](${em.name})`;
      return {
        ...em,
        prompt: validated.normalizedByField.get(`${base}.prompt`) ?? em.prompt,
        ...(em.negative !== undefined
          ? { negative: validated.normalizedByField.get(`${base}.negative`) ?? em.negative }
          : {}),
        ...(em.extraPrompts
          ? {
              extraPrompts: em.extraPrompts.map(
                (text, xIdx) =>
                  validated.normalizedByField.get(`${base}.extraPrompts[${xIdx}]`) ?? text,
              ),
            }
          : {}),
        ...(em.slots
          ? {
              slots: em.slots.map((slot, sIdx) =>
                slot.map((opt, oIdx) => ({
                  ...opt,
                  prompt:
                    validated.normalizedByField.get(`${base}.slots[${sIdx}][${oIdx}].prompt`) ??
                    opt.prompt,
                  characterPrompts: opt.characterPrompts.map(
                    (cp, cIdx) =>
                      validated.normalizedByField.get(
                        `${base}.slots[${sIdx}][${oIdx}].characterPrompts[${cIdx}]`,
                      ) ?? cp,
                  ),
                })),
              ),
            }
          : {}),
      };
    });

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
      created.emotions = normalizedEmotions.map((item) => buildEmotionFromInput(item));
      next.emotionSets.push(created);
      targetId = created.id;
      countChange = `새 씬 모음에 씬 ${created.emotions.length}개를 추가했습니다`;
    } else {
      existing.name = args.name;
      if (args.folder !== undefined) existing.folder = args.folder;
      if (args.mode === 'replace') {
        existing.emotions = normalizedEmotions.map((item) => buildEmotionFromInput(item));
        countChange = `씬 ${existing.emotions.length}개로 교체했습니다`;
      } else if (args.mode === 'append') {
        const added = normalizedEmotions.map((item) => buildEmotionFromInput(item));
        existing.emotions.push(...added);
        countChange = `씬 ${added.length}개를 추가했습니다`;
      } else {
        let updated = 0;
        let added = 0;
        for (const item of normalizedEmotions) {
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
        ...(validated.summary ? { tagValidation: validated.summary } : {}),
      },
      summary: `씬 모음 「${saved.name}」: ${countChange}${validated.summary?.unknownCount ? ` (사전 미등록 ${validated.summary.unknownCount}개)` : ''}.`,
    };
  }

  private async upsertPieceSet(
    args: z.infer<typeof upsertPieceSetArgsSchema>,
    tagValidation: TagValidationMode,
  ) {
    const promptEntries: PromptFieldValidationEntry[] = args.pieces.map((item, index) => ({
      field: `pieces[${index}](${item.name}).prompt`,
      value: item.prompt,
    }));
    const validated = await this.applyPromptTagValidation(promptEntries, tagValidation);

    const before = structuredClone(await this.deps.library.readCurrent());
    const next = structuredClone(before);
    const existing =
      (args.id && next.pieceSets.find((item) => item.id === args.id)) ||
      next.pieceSets.find((item) => item.name === args.name);
    const incoming = args.pieces.map((item, index) => ({
      ...createPiece(
        item.name,
        validated.normalizedByField.get(`pieces[${index}](${item.name}).prompt`) ?? item.prompt,
        item.multi,
      ),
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
        ...(validated.summary ? { tagValidation: validated.summary } : {}),
      },
      summary: `프롬프트 조각 모음 「${saved.name}」(${saved.pieces.length}개${validated.summary?.unknownCount ? ` · 사전 미등록 ${validated.summary.unknownCount}개` : ''})을(를) 저장했습니다.`,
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
    const convert = async (index: number) => {
      const source = await fs.readFile(
        await this.deps.library.resolveProjectReal(project.id, picks[index].record.file),
      );
      return exportImage(source, format, quality, defaults.processing);
    };
    const baseName = sanitizeFilenameStem(args.subfolder ?? `${project.name}_${dateStamp()}`);
    if (this.deps.downloadZip) {
      const exportPath = await this.deps.downloadZip(baseName, fileNames, convert);
      return {
        projectId: project.id,
        projectName: project.name,
        exportPath,
        data: { count: fileNames.length, format, files: fileNames },
        summary: `작업 「${project.name}」 이미지 ${fileNames.length}장을 ZIP 파일로 내보냈습니다.`,
      };
    }
    const exportsRoot = path.resolve(this.deps.library.root, 'exports');
    await fs.mkdir(exportsRoot, { recursive: true });
    let targetDir = path.resolve(exportsRoot, baseName);
    for (let suffix = 2; await exists(targetDir); suffix += 1) {
      targetDir = path.resolve(exportsRoot, `${baseName}_${suffix}`);
    }
    if (!targetDir.startsWith(`${exportsRoot}${path.sep}`)) {
      throw new Error('내보내기 경로가 올바르지 않습니다.');
    }
    await fs.mkdir(targetDir, { recursive: true });

    for (let index = 0; index < picks.length; index += 1) {
      const converted = await convert(index);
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
}
