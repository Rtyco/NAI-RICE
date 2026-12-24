import { useMemo, useState } from 'react';
import type {
  ExportFormat,
  ExportProcessing,
  ExportResizeFit,
  ExportResizeMode,
  ExportScope,
} from '../../core/domain/types';
import { DEFAULT_EXPORT_PROCESSING, type ResolvedProject } from '../../core/model/defaults';
import {
  DEFAULT_EXPORT_FILENAME_TEMPLATE,
  EXPORT_FILENAME_TOKENS,
  renderExportFilename,
  validateOutputFilenameTemplate,
} from '../../core/output/OutputFilename';
import { MAX_SHEET_SIDE, sheetLayout } from '../../core/imaging/SceneSheet';
import { EXPORT_SCOPES, EXPORT_TARGETS, exportPicksByScope, type ExportPick } from '../exportPicks';
import { drawSceneSheet, sheetAspect, type SheetOptions } from '../sceneSheet';
import {
  readUiState,
  run,
  saveUiState,
  toast,
  updateLibrary,
  useLibrary,
  useStore,
} from '../store';
import { Modal } from './Dialogs';
import { ExportPickGrid } from './ExportPickGrid';
import { NumberField, SelectField, TemplateField, Toggle } from './ui';
import { appCapabilities, fileApi } from '../desktop';

const SHEET_KEY = 'export-sheet';
const SHEET_DEFAULT: SheetOptions = { columns: 5, cellWidth: 384, dark: false };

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

/** 씬마다 한 장은 RisuAI 감정 이미지 업로드용이다. */
export function ExportDialog({
  resolved,
  close,
}: {
  resolved: ResolvedProject;
  close: () => void;
}) {
  const { project } = resolved;
  const emotions = useMemo(() => resolved.emotionSet?.emotions ?? [], [resolved.emotionSet]);
  const settings = useLibrary().settings;
  const records = useStore((state) => state.generations[project.id]);
  const [format, setFormat] = useState<ExportFormat>(settings.export.format);
  const [quality, setQuality] = useState(settings.export.quality);
  const [target, setTarget] = useState(settings.export.target);
  const [scope, setScope] = useState<ExportScope>(settings.export.scope);
  const canOpenFolders = appCapabilities().canOpenFolders;
  const [mode, setMode] = useState<'folder' | 'zip' | 'sheet'>(canOpenFolders ? 'folder' : 'zip');
  const [sheet, setSheet] = useState(readSheetOptions);
  const [filenameTemplate, setFilenameTemplate] = useState(settings.export.filenameTemplate);
  const [processing, setProcessing] = useState<ExportProcessing>(() => ({
    ...DEFAULT_EXPORT_PROCESSING,
    ...settings.export.processing,
  }));
  const patchProcessing = (patch: Partial<ExportProcessing>) =>
    setProcessing((current) => ({ ...current, ...patch }));
  const templateError = validateOutputFilenameTemplate(
    filenameTemplate,
    Object.keys(EXPORT_FILENAME_TOKENS),
  );

  const counts = useMemo(
    () => exportPicksByScope(emotions, records, project.favorites, target, project.comboFavorites),
    [emotions, project.comboFavorites, project.favorites, records, target],
  );
  const candidates = counts[scope];
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const selected = candidates.filter((item) => !excluded.has(item.key));
  const missing = emotions.filter(
    (emotion) => !candidates.some((item) => item.emotion.id === emotion.id),
  ).length;
  const namesCombo =
    filenameTemplate.includes('{combo}') || filenameTemplate.includes('{comboNumber}');
  // 씬 하나에서 여러 장이 나가면 이름이 겹치지 않게 조합 이름을 붙인다.
  const template =
    scope === 'scene' || namesCombo ? filenameTemplate : `${filenameTemplate}_{combo}`;
  const fileName = (item: ExportPick) =>
    renderExportFilename(template, {
      emotion: item.emotion.name,
      number: item.number,
      total: emotions.length,
      character: item.record.characterName,
      project: project.name,
      seed: item.record.seed,
      model: item.record.model,
      createdAt: item.record.createdAt,
      combo: scope === 'scene' ? undefined : item.comboName,
      comboNumber: scope === 'scene' ? undefined : item.comboNumber,
    });

  const sheetItems = selected.map(({ emotion, record, comboName }) => ({
    record,
    label: scope !== 'scene' && comboName ? `${emotion.name} · ${comboName}` : emotion.name,
  }));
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
          export: { format, quality, target, scope, filenameTemplate, processing },
        },
      }));
      if (mode === 'sheet') {
        saveUiState(SHEET_KEY, JSON.stringify(sheet));
        const path = await fileApi().exportSheet({
          name: project.name,
          png: await drawSceneSheet(project.id, sheetItems, sheet),
          format,
          quality,
        });
        if (path) {
          toast(`${sheetItems.length}개 이미지를 한 장으로 내보냈습니다: ${path}`);
          close();
        }
        return;
      }
      const result = await fileApi().exportImages({
        projectId: project.id,
        name: project.name,
        items: selected.map((item) => ({ generationId: item.record.id, name: fileName(item) })),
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
      title={`씬 이미지 내보내기 · ${project.name}`}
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
      <div className="segmented full" role="group" aria-label="내보낼 이미지">
        {EXPORT_SCOPES.map((choice) => (
          <button
            key={choice.id}
            className={choice.id === scope ? 'active' : ''}
            aria-pressed={choice.id === scope}
            onClick={() => setScope(choice.id)}
          >
            {choice.label} <small>{counts[choice.id].length}</small>
          </button>
        ))}
      </div>
      <div className="four-column-fields">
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
          label="사용할 이미지"
          value={target}
          disabled={scope === 'all'}
          options={EXPORT_TARGETS}
          onChange={setTarget}
        />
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
            tokens={Object.entries(EXPORT_FILENAME_TOKENS)}
            initial={DEFAULT_EXPORT_FILENAME_TEMPLATE}
            onChange={setFilenameTemplate}
          />
          {scope !== 'scene' && !namesCombo && candidates.some((item) => item.comboName) && (
            <p className="hint">조합이 둘 이상인 씬은 파일 이름 뒤에 조합 이름을 붙입니다.</p>
          )}
          {templateError ? (
            <p className="field-error">{templateError}</p>
          ) : (
            selected[0] && (
              <p className="hint">
                미리 보기:{' '}
                <code>
                  {fileName(selected[0])}.{format}
                </code>
                {selected.length > 1 && ` 외 ${selected.length - 1}개`}
              </p>
            )
          )}
        </>
      )}
      {missing > 0 && <p className="hint">결과 없는 씬 {missing}개 제외</p>}
      <ExportPickGrid
        projectId={project.id}
        picks={candidates}
        excluded={excluded}
        onExcludedChange={setExcluded}
        showCombo={scope !== 'scene'}
      />
    </Modal>
  );
}
