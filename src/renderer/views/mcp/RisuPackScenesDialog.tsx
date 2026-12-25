import { useEffect, useMemo, useState } from 'react';
import type {
  ExportFormat,
  ExportProcessing,
  ExportResizeFit,
  ExportResizeMode,
  ExportScope,
} from '../../../core/domain/types';
import { DEFAULT_EXPORT_PROCESSING, resolveProject } from '../../../core/model/defaults';
import { renderExportFilename } from '../../../core/output/OutputFilename';
import { Modal } from '../../components/Dialogs';
import { ExportPickGrid } from '../../components/ExportPickGrid';
import { NumberField, SelectField, Toggle } from '../../components/ui';
import {
  EXPORT_SCOPES,
  EXPORT_TARGETS,
  exportPicksByScope,
  type ExportPick,
} from '../../exportPicks';
import { packScenesIntoRisuCard } from '../../risuStore';
import { loadGenerations, useLibrary, useStore } from '../../store';

export function RisuPackScenesDialog({
  hasPortrait,
  close,
}: {
  hasPortrait: boolean;
  close: () => void;
}) {
  const library = useLibrary();
  const projects = library.projects;
  const [projectId, setProjectId] = useState(() => library.lastProjectId || projects[0]?.id || '');
  const project = projects.find((item) => item.id === projectId) ?? projects[0];
  const resolved = useMemo(
    () => (project ? resolveProject(library, project) : undefined),
    [library, project],
  );
  const emotions = useMemo(() => resolved?.emotionSet?.emotions ?? [], [resolved]);
  const records = useStore((state) => (project ? state.generations[project.id] : undefined));

  const [format, setFormat] = useState<ExportFormat>('webp');
  const [quality, setQuality] = useState(library.settings.export.quality);
  const [target, setTarget] = useState<'favorite' | 'latest'>('favorite');
  const [scope, setScope] = useState<ExportScope>('scene');
  const [conflictMode, setConflictMode] = useState<'replace' | 'rename'>('replace');
  const [setFirstAsPortrait, setSetFirstAsPortrait] = useState(!hasPortrait);
  const [processing, setProcessing] = useState<ExportProcessing>(() => ({
    ...DEFAULT_EXPORT_PROCESSING,
    ...library.settings.export.processing,
  }));
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (project) void loadGenerations(project.id);
  }, [project]);

  const counts = useMemo(
    () =>
      project
        ? exportPicksByScope(emotions, records, project.favorites, target, project.comboFavorites)
        : { scene: [], combo: [], all: [] },
    [emotions, project, records, target],
  );

  const candidates = counts[scope];
  const selected = useMemo(
    () => candidates.filter((item) => !excluded.has(item.key)),
    [candidates, excluded],
  );

  const assetNameFor = (item: ExportPick) =>
    renderExportFilename(scope === 'scene' ? '{emotion}' : '{emotion}_{combo}', {
      emotion: item.emotion.name,
      number: item.number,
      total: emotions.length,
      character: item.record.characterName,
      project: project?.name ?? '',
      seed: item.record.seed,
      model: item.record.model,
      createdAt: item.record.createdAt,
      combo: scope === 'scene' ? undefined : item.comboName,
      comboNumber: scope === 'scene' ? undefined : item.comboNumber,
    });

  const patchProcessing = (patch: Partial<ExportProcessing>) =>
    setProcessing((current) => ({ ...current, ...patch }));

  const submit = () => {
    if (!project || !selected.length) return;
    setSubmitting(true);
    void packScenesIntoRisuCard({
      projectId: project.id,
      items: selected.map((item) => ({
        generationId: item.record.id,
        assetName: assetNameFor(item),
      })),
      format,
      quality,
      processing,
      conflictMode,
      setFirstAsPortrait,
    })
      .then((ok) => {
        if (ok) close();
      })
      .finally(() => setSubmitting(false));
  };

  return (
    <Modal
      title="작업 씬 이미지를 Risu 카드 에셋에 담기"
      onClose={close}
      wide
      footer={
        <>
          <button type="button" onClick={close}>
            취소
          </button>
          <button
            type="button"
            className="accent"
            disabled={!project || !selected.length || submitting}
            onClick={submit}
          >
            {submitting ? '변환 중…' : `${selected.length}장 카드 에셋에 담기`}
          </button>
        </>
      }
    >
      {projects.length === 0 ? (
        <p className="hint">가져올 작업이 없습니다. 먼저 일반 모드에서 작업을 만드십시오.</p>
      ) : (
        <>
          <div className="two-column-fields">
            <SelectField
              label="가져올 작업"
              value={project?.id ?? ''}
              options={projects.map((item) => ({
                value: item.id,
                label: item.folder ? `${item.folder} / ${item.name}` : item.name,
              }))}
              onChange={(nextId) => {
                setProjectId(nextId);
                setExcluded(new Set());
              }}
            />
            <SelectField<'replace' | 'rename'>
              label="같은 이름 에셋 처리"
              value={conflictMode}
              options={[
                { value: 'replace', label: '같은 이름 에셋 교체' },
                { value: 'rename', label: '번호 붙여 새로 추가 (_2)' },
              ]}
              onChange={setConflictMode}
            />
          </div>

          <div className="segmented full" role="group" aria-label="가져올 범위">
            {EXPORT_SCOPES.map((choice) => (
              <button
                key={choice.id}
                type="button"
                className={choice.id === scope ? 'active' : ''}
                aria-pressed={choice.id === scope}
                onClick={() => setScope(choice.id)}
              >
                {choice.label} <small>{counts[choice.id].length}</small>
              </button>
            ))}
          </div>

          <div className="four-column-fields three">
            <SelectField<ExportFormat>
              label="에셋 형식 (WebP 권장)"
              value={format}
              options={[
                { value: 'webp', label: 'WebP (용량 절약)' },
                { value: 'png', label: 'PNG' },
                { value: 'avif', label: 'AVIF' },
              ]}
              onChange={setFormat}
            />
            <NumberField
              label="품질"
              value={quality}
              min={1}
              max={100}
              integer
              onChange={setQuality}
            />
            <SelectField<'favorite' | 'latest'>
              label="사용할 이미지"
              value={target}
              disabled={scope === 'all'}
              options={EXPORT_TARGETS}
              onChange={setTarget}
            />
          </div>

          <section className="export-processing" aria-label="에셋 후처리">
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
                  max={4096}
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
                    max={4096}
                    integer
                    suffix="px"
                    onChange={(width) => patchProcessing({ width })}
                  />
                  <NumberField
                    label="높이"
                    value={processing.height}
                    min={64}
                    max={4096}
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
              <Toggle
                label="메타데이터 제거 (스텔스 알파 포함)"
                checked={processing.stripMetadata}
                onChange={(stripMetadata) => patchProcessing({ stripMetadata })}
              />
              {!hasPortrait && (
                <Toggle
                  label="첫 이미지를 대표 초상화로 지정"
                  checked={setFirstAsPortrait}
                  onChange={setSetFirstAsPortrait}
                />
              )}
            </div>
          </section>

          {project && candidates.length > 0 ? (
            <ExportPickGrid
              projectId={project.id}
              picks={candidates}
              excluded={excluded}
              onExcludedChange={setExcluded}
              showCombo={scope !== 'scene'}
            />
          ) : (
            <p className="hint">이 작업에 내보낼 생성 이미지가 없습니다.</p>
          )}
        </>
      )}
    </Modal>
  );
}
