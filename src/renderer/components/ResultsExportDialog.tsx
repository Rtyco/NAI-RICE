import { useMemo, useState } from 'react';
import type { GenerationSummary } from '../../core/domain/types';
import { FREE_PROJECT_ID } from '../../core/model/defaults';
import {
  KIND_FOLDERS,
  renderExportFilename,
  validateOutputFilenameTemplate,
} from '../../core/output/OutputFilename';
import { fileApi } from '../desktop';
import type { ExportPick } from '../exportPicks';
import { drawSceneSheet } from '../sceneSheet';
import { readUiState, run, saveUiState, toast, updateLibrary, useLibrary } from '../store';
import { Modal } from './Dialogs';
import { ExportOptionFields } from './ExportOptionFields';
import { useExportOptions } from './useExportOptions';
import { ExportPickGrid } from './ExportPickGrid';
import { TemplateField } from './ui';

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
  const [filenameTemplate, setFilenameTemplate] = useState(readFreeTemplate);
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
  const options = useExportOptions(settings.export, sheetItems);
  const { format, quality, mode, processing, sheet, sheetTooLarge } = options;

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
        options.saveSheetOptions();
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

      <ExportOptionFields options={options} />
      {mode !== 'sheet' && (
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
