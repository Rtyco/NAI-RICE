import { useMemo, useState } from 'react';
import type {
  ExportFormat,
  ExportProcessing,
  ExportResizeFit,
  ExportResizeMode,
  GenerationSummary,
} from '../../core/domain/types';
import { MAX_SHEET_SIDE, sheetLayout } from '../../core/imaging/SceneSheet';
import { DEFAULT_EXPORT_PROCESSING, FREE_PROJECT_ID } from '../../core/model/defaults';
import {
  KIND_FOLDERS,
  renderExportFilename,
  validateOutputFilenameTemplate,
} from '../../core/output/OutputFilename';
import { appCapabilities, fileApi } from '../desktop';
import type { ExportPick } from '../exportPicks';
import { drawSceneSheet, sheetAspect, type SheetOptions } from '../sceneSheet';
import { readUiState, run, saveUiState, toast, updateLibrary, useLibrary } from '../store';
import { Modal } from './Dialogs';
import { ExportPickGrid } from './ExportPickGrid';
import { NumberField, SelectField, TemplateField, Toggle } from './ui';

const SHEET_KEY = 'export-sheet';
const SHEET_DEFAULT: SheetOptions = { columns: 5, cellWidth: 384, dark: false };
const FREE_TEMPLATE_KEY = 'free-export-filename';
const DEFAULT_FREE_TEMPLATE = '{project}_{number}_{seed}';

const RESULT_FILENAME_TOKENS: Record<string, string> = {
  '{project}': '작업 이름',
  '{number}': '순서',
  '{seed}': 'Seed',
  '{emotion}': '종류 · 씬',
  '{character}': '캐릭터',
  '{model}': '모델',
  '{date}': '생성 날짜',
  '{time}': '생성 시각',
};

type BatchScope = 'picked' | 'favorites' | 'all';

const readSheetOptions = () =>
  readUiState(
    SHEET_KEY,
    (raw) => {
      const saved = JSON.parse(raw ?? 'null') as Partial<SheetOptions> | null;
      return {
        columns: Number(saved?.columns) || SHEET_DEFAULT.columns,
        cellWidth: Number(saved?.cellWidth) || SHEET_DEFAULT.cellWidth,
        dark: saved?.dark === true,
      };
    },
    SHEET_DEFAULT,
  );

const readFreeTemplate = () =>
  readUiState(
    FREE_TEMPLATE_KEY,
    (raw) => (raw && raw.trim() ? raw : DEFAULT_FREE_TEMPLATE),
    DEFAULT_FREE_TEMPLATE,
  );

function recordLabel(record: GenerationSummary, index: number, isFree: boolean): string {
  if (!isFree && record.emotionName) {
    return record.kind === 'augment'
      ? `${record.emotionName} · 디렉터 툴`
      : `${record.emotionName} · ${record.seed}`;
  }
  return record.kind === 'augment' ? `디렉터 툴 #${index + 1}` : `#${index + 1} · ${record.seed}`;
}

function recordSubtitle(record: GenerationSummary): string {
  const prompt = record.emotionPrompt.replace(/\s+/g, ' ').trim();
  if (!prompt) return KIND_FOLDERS[record.kind];
  return prompt.length > 48 ? `${prompt.slice(0, 48)}…` : prompt;
}

function toExportPicks(records: GenerationSummary[], isFree: boolean): ExportPick[] {
  return records.map((record, index) => ({
    key: record.id,
    number: index + 1,
    record,
    emotion: {
      id: record.emotionId || record.id,
      name: recordLabel(record, index, isFree),
      prompt: record.emotionPrompt,
    },
    comboName: recordSubtitle(record),
  }));
}

export function ResultsExportDialog({
  projectId,
  title,
  exportName,
  records,
  favoriteIds,
  initialSelectedIds,
  close,
}: {
  projectId: string;
  title: string;
  exportName: string;
  records: GenerationSummary[];
  favoriteIds?: ReadonlySet<string>;
  initialSelectedIds?: string[];
  close: () => void;
}) {
  const isFree = projectId === FREE_PROJECT_ID;
  const settings = useLibrary().settings;
  const [format, setFormat] = useState<ExportFormat>(settings.export.format);
  const [quality, setQuality] = useState(settings.export.quality);
  const canOpenFolders = appCapabilities().canOpenFolders;
  const [mode, setMode] = useState<'folder' | 'zip' | 'sheet'>(canOpenFolders ? 'folder' : 'zip');
  const [sheet, setSheet] = useState(readSheetOptions);
  const [filenameTemplate, setFilenameTemplate] = useState(readFreeTemplate);
  const [processing, setProcessing] = useState<ExportProcessing>(() => ({
    ...DEFAULT_EXPORT_PROCESSING,
    ...settings.export.processing,
  }));
  const patchProcessing = (patch: Partial<ExportProcessing>) =>
    setProcessing((current) => ({ ...current, ...patch }));
  const templateError = validateOutputFilenameTemplate(
    filenameTemplate,
    Object.keys(RESULT_FILENAME_TOKENS),
  );

  const pickedSet = useMemo(() => new Set(initialSelectedIds ?? []), [initialSelectedIds]);
  const pickedRecords = useMemo(
    () => (pickedSet.size ? records.filter((record) => pickedSet.has(record.id)) : []),
    [records, pickedSet],
  );
  const favoriteRecords = useMemo(
    () => (favoriteIds?.size ? records.filter((record) => favoriteIds.has(record.id)) : []),
    [records, favoriteIds],
  );

  const [scope, setScope] = useState<BatchScope>(() => (pickedRecords.length ? 'picked' : 'all'));
  const scopeChoices = useMemo<Array<{ id: BatchScope; label: string; count: number }>>(() => {
    const list: Array<{ id: BatchScope; label: string; count: number }> = [];
    if (pickedRecords.length) {
      list.push({ id: 'picked', label: '선택한 이미지', count: pickedRecords.length });
    }
    if (isFree || favoriteRecords.length > 0) {
      list.push({
        id: 'favorites',
        label: isFree ? '즐겨찾기' : '대표 이미지',
        count: favoriteRecords.length,
      });
    }
    list.push({ id: 'all', label: '모든 이미지', count: records.length });
    return list;
  }, [favoriteRecords.length, isFree, pickedRecords.length, records.length]);

  const candidates = useMemo(() => {
    const source =
      scope === 'picked' ? pickedRecords : scope === 'favorites' ? favoriteRecords : records;
    return toExportPicks(source, isFree);
  }, [favoriteRecords, isFree, pickedRecords, records, scope]);

  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const selected = useMemo(
    () => candidates.filter((item) => !excluded.has(item.key)),
    [candidates, excluded],
  );

  const fileName = (item: ExportPick, index: number) =>
    renderExportFilename(filenameTemplate, {
      emotion: item.record.emotionName || KIND_FOLDERS[item.record.kind],
      number: index + 1,
      total: selected.length,
      character: item.record.characterName,
      project: exportName,
      seed: item.record.seed,
      model: item.record.model,
      createdAt: item.record.createdAt,
    });

  const sheetItems = useMemo(
    () =>
      selected.map(({ record, emotion }) => ({
        record,
        label: emotion.name,
      })),
    [selected],
  );
  const sheetSize = sheetLayout(
    sheetItems.length,
    sheet.columns,
    sheet.cellWidth,
    sheetAspect(sheetItems),
  );
  const sheetTooLarge =
    mode === 'sheet' && Math.max(sheetSize.width, sheetSize.height) > MAX_SHEET_SIDE;

  const submit = () =>
    void run('이미지를 내보내는 중', async () => {
      updateLibrary((current) => ({
        ...current,
        settings: {
          ...current.settings,
          export: { ...current.settings.export, format, quality, processing },
        },
      }));
      saveUiState(FREE_TEMPLATE_KEY, filenameTemplate);
      if (mode === 'sheet') {
        saveUiState(SHEET_KEY, JSON.stringify(sheet));
        const filePath = await fileApi().exportSheet({
          name: exportName,
          png: await drawSceneSheet(projectId, sheetItems, sheet),
          format,
          quality,
        });
        if (filePath) {
          toast(`${sheetItems.length}개 이미지를 한 장으로 내보냈습니다: ${filePath}`);
          close();
        }
        return;
      }
      const result = await fileApi().exportImages({
        projectId,
        name: exportName,
        items: selected.map((item, index) => ({
          generationId: item.record.id,
          name: fileName(item, index),
        })),
        format,
        quality,
        mode,
        processing,
      });
      if (result) {
        toast(`${result.count}개 이미지를 내보냈습니다: ${result.path}`);
        close();
      }
    });

  return (
    <Modal
      title={title}
      onClose={close}
      wide
      footer={
        <>
          <button onClick={close}>취소</button>
          <button
            className="accent"
            disabled={!selected.length || (mode === 'sheet' ? sheetTooLarge : !!templateError)}
            onClick={submit}
          >
            {selected.length}개 내보내기
          </button>
        </>
      }
    >
      {scopeChoices.length > 1 && (
        <div className="segmented full" role="group" aria-label="내보낼 이미지">
          {scopeChoices.map((choice) => (
            <button
              key={choice.id}
              className={choice.id === scope ? 'active' : ''}
              aria-pressed={choice.id === scope}
              onClick={() => setScope(choice.id)}
            >
              {choice.label} <small>{choice.count}</small>
            </button>
          ))}
        </div>
      )}

      <div className="four-column-fields three">
        <SelectField
          label="형식"
          value={format}
          options={[
            { value: 'png', label: 'PNG' },
            { value: 'webp', label: 'WebP' },
            { value: 'avif', label: 'AVIF' },
          ]}
          onChange={setFormat}
        />
        <NumberField label="품질" value={quality} min={1} max={100} integer onChange={setQuality} />
        <SelectField
          label="저장 방식"
          value={mode}
          options={
            canOpenFolders
              ? [
                  { value: 'folder', label: '폴더' },
                  { value: 'zip', label: 'ZIP 파일' },
                  { value: 'sheet', label: '한 장으로 모으기' },
                ]
              : [
                  { value: 'zip', label: 'ZIP 다운로드' },
                  { value: 'sheet', label: '한 장으로 모으기' },
                ]
          }
          onChange={setMode}
        />
      </div>

      {mode === 'sheet' ? (
        <p className="hint">메타데이터 없음</p>
      ) : (
        <section className="export-processing" aria-label="크기 · 여백 · 메타데이터">
          <div className="four-column-fields">
            <SelectField<ExportResizeMode>
              label="크기 조절"
              value={processing.resizeMode}
              options={[
                { value: 'none', label: '원본 그대로' },
                { value: 'max-side', label: '긴 변 제한' },
                { value: 'exact', label: '크기 지정' },
              ]}
              onChange={(resizeMode) => patchProcessing({ resizeMode })}
            />
            {processing.resizeMode === 'max-side' && (
              <NumberField
                label="최대 길이"
                value={processing.maxSide}
                min={64}
                max={8192}
                integer
                suffix="px"
                onChange={(maxSide) => patchProcessing({ maxSide })}
              />
            )}
            {processing.resizeMode === 'exact' && (
              <>
                <NumberField
                  label="폭"
                  value={processing.width}
                  min={64}
                  max={8192}
                  integer
                  suffix="px"
                  onChange={(width) => patchProcessing({ width })}
                />
                <NumberField
                  label="높이"
                  value={processing.height}
                  min={64}
                  max={8192}
                  integer
                  suffix="px"
                  onChange={(height) => patchProcessing({ height })}
                />
                <SelectField<ExportResizeFit>
                  label="맞춤"
                  value={processing.fit}
                  options={[
                    { value: 'inside', label: '비율 유지' },
                    { value: 'cover', label: '채워 자르기' },
                  ]}
                  onChange={(fit) => patchProcessing({ fit })}
                />
              </>
            )}
          </div>
          <div className="export-processing-toggles">
            <Toggle
              label="투명 여백 자르기"
              checked={processing.trimAlpha}
              onChange={(trimAlpha) => patchProcessing({ trimAlpha })}
            />
            {processing.trimAlpha && (
              <div className="export-trim-padding">
                <NumberField
                  label="바깥 여백"
                  value={processing.trimPadding}
                  min={0}
                  max={64}
                  integer
                  suffix="px"
                  onChange={(trimPadding) => patchProcessing({ trimPadding })}
                />
              </div>
            )}
            <Toggle
              label="메타데이터 제거 (스텔스 알파 포함)"
              checked={processing.stripMetadata}
              onChange={(stripMetadata) => patchProcessing({ stripMetadata })}
            />
            <span className="export-meta-state">
              {processing.stripMetadata
                ? '메타데이터·스텔스 알파 제거'
                : format === 'png'
                  ? '메타데이터 포함'
                  : '메타데이터 포함 (EXIF·XMP)'}
            </span>
          </div>
        </section>
      )}

      {mode === 'sheet' ? (
        <>
          <div className="four-column-fields three">
            <NumberField
              label="열 수"
              value={sheet.columns}
              min={1}
              max={12}
              integer
              onChange={(columns) => setSheet((current) => ({ ...current, columns }))}
            />
            <NumberField
              label="칸 폭"
              value={sheet.cellWidth}
              min={128}
              max={1024}
              integer
              suffix="px"
              onChange={(cellWidth) => setSheet((current) => ({ ...current, cellWidth }))}
            />
            <SelectField
              label="배경"
              value={sheet.dark ? 'dark' : 'light'}
              options={[
                { value: 'light', label: '밝게' },
                { value: 'dark', label: '어둡게' },
              ]}
              onChange={(value) => setSheet((current) => ({ ...current, dark: value === 'dark' }))}
            />
          </div>
          {sheetTooLarge ? (
            <p className="field-error">
              한 변은 {MAX_SHEET_SIDE.toLocaleString()}px까지입니다. 열 수나 칸 폭을 줄이십시오.
            </p>
          ) : (
            selected.length > 0 && (
              <p className="hint">
                크기: {sheetSize.width.toLocaleString()} × {sheetSize.height.toLocaleString()}px
              </p>
            )
          )}
        </>
      ) : (
        <>
          <TemplateField
            label="파일 이름"
            value={filenameTemplate}
            tokens={Object.entries(RESULT_FILENAME_TOKENS)}
            initial={DEFAULT_FREE_TEMPLATE}
            onChange={setFilenameTemplate}
          />
          {templateError ? (
            <p className="field-error">{templateError}</p>
          ) : (
            selected[0] && (
              <p className="hint">
                미리 보기:{' '}
                <code>
                  {fileName(selected[0], 0)}.{format}
                </code>
                {selected.length > 1 && ` 외 ${selected.length - 1}개`}
              </p>
            )
          )}
        </>
      )}

      {candidates.length === 0 ? (
        <p className="hint">선택한 범위에 내보낼 이미지가 없습니다.</p>
      ) : (
        <ExportPickGrid
          projectId={projectId}
          picks={candidates}
          excluded={excluded}
          onExcludedChange={setExcluded}
          showCombo
          searchPlaceholder="Seed·프롬프트 검색"
        />
      )}
    </Modal>
  );
}
