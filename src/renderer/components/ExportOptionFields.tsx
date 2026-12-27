import type { ReactNode } from 'react';
import type { ExportResizeFit, ExportResizeMode } from '../../core/domain/types';
import { MAX_SHEET_SIDE } from '../../core/imaging/SceneSheet';
import { NumberField, SelectField, Toggle } from './ui';
import type { useExportOptions } from './useExportOptions';

export function ExportOptionFields({
  options,
  children,
}: {
  options: ReturnType<typeof useExportOptions>;
  children?: ReactNode;
}) {
  const {
    format,
    setFormat,
    quality,
    setQuality,
    mode,
    setMode,
    canOpenFolders,
    processing,
    patchProcessing,
    sheet,
    setSheet,
    sheetSize,
    sheetTooLarge,
    hasImages,
  } = options;
  return (
    <>
      <div className={children ? 'four-column-fields' : 'four-column-fields three'}>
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
        {children}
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
      {mode === 'sheet' && (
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
            hasImages && (
              <p className="hint">
                크기: {sheetSize.width.toLocaleString()} × {sheetSize.height.toLocaleString()}px
              </p>
            )
          )}
        </>
      )}
    </>
  );
}
