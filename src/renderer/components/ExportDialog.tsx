import { useMemo, useState } from 'react';
import type { ExportScope } from '../../core/domain/types';
import { type ResolvedProject } from '../../core/model/defaults';
import {
  DEFAULT_EXPORT_FILENAME_TEMPLATE,
  EXPORT_FILENAME_TOKENS,
  renderExportFilename,
  validateOutputFilenameTemplate,
} from '../../core/output/OutputFilename';
import { EXPORT_SCOPES, EXPORT_TARGETS, exportPicksByScope, type ExportPick } from '../exportPicks';
import { drawSceneSheet } from '../sceneSheet';
import { run, toast, updateLibrary, useLibrary, useStore } from '../store';
import { Modal } from './Dialogs';
import { ExportOptionFields } from './ExportOptionFields';
import { useExportOptions } from './useExportOptions';
import { ExportPickGrid } from './ExportPickGrid';
import { SelectField, TemplateField } from './ui';
import { fileApi } from '../desktop';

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
  const [target, setTarget] = useState(settings.export.target);
  const [scope, setScope] = useState<ExportScope>(settings.export.scope);
  const [filenameTemplate, setFilenameTemplate] = useState(settings.export.filenameTemplate);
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
  const options = useExportOptions(settings.export, sheetItems);
  const { format, quality, mode, processing, sheet, sheetTooLarge } = options;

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
        options.saveSheetOptions();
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
      <ExportOptionFields options={options}>
        <SelectField
          label="사용할 이미지"
          value={target}
          disabled={scope === 'all'}
          options={EXPORT_TARGETS}
          onChange={setTarget}
        />
      </ExportOptionFields>
      {mode !== 'sheet' && (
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
