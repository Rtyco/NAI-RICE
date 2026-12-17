import { useEffect, type CSSProperties, type ReactNode } from 'react';
import type { GenerationSummary } from '../../core/domain/types';
import type { ComboFilter, ComboGroupSection } from '../comboFilter';
import {
  projectMedia,
  RESULT_GRID_COLUMN_CHOICES,
  setFreeResultGridColumns,
  setResultGridColumns,
  useStore,
} from '../store';
import { isTypingTarget } from '../useShortcut';
import { Icon } from './Icon';
import { ResultOption } from './Filmstrip';
import type { ResultAction } from './resultMenu';
import { StreamPreview } from './StreamPreview';
import type { ResultBrowser } from './useResultBrowser';

/** 썸네일 대신 원본 파일을 잘리지 않게 띄운다. 칸 비율은 최신 결과를 따른다. */
export function ResultGrid(props: {
  projectId: string;
  records: GenerationSummary[];
  browser: ResultBrowser;
  menu: (record: GenerationSummary) => ResultAction[];
  favoriteId?: string;
  favoriteIds?: ReadonlySet<string>;
  favoriteTitle?: string;
  comboFavoriteIds?: ReadonlySet<string>;
  comboNumbers?: ReadonlyMap<string, number>;
  groups?: ComboGroupSection[];
  leftTools?: ReactNode;
  onFilterGroup?: (filter: ComboFilter) => void;
  onCompareGroup?: (section: ComboGroupSection) => void;
  running: string[];
  pending: number;
  scope?: 'detail' | 'free';
  onSingle: () => void;
  onCompare?: () => void;
}) {
  const scope = props.scope ?? 'detail';
  const columns = useStore((state) =>
    scope === 'free' ? state.freeResultGridColumns : state.resultGridColumns,
  );
  const setColumns = scope === 'free' ? setFreeResultGridColumns : setResultGridColumns;
  const { records, browser, onSingle } = props;
  const { selected, picking } = browser;
  const selectedId = selected?.id;
  const gridRef = picking.containerProps.ref;

  useEffect(() => {
    if (!selectedId) return;
    gridRef.current
      ?.querySelector(`[data-select-id="${CSS.escape(selectedId)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selectedId, gridRef]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.shiftKey) return;
      const target = event.target as HTMLElement;
      if (isTypingTarget(target)) return;
      if (document.querySelector('.modal-backdrop')) return;
      const position = records.findIndex((record) => record.id === selectedId);
      const step = event.key === 'ArrowDown' ? columns : event.key === 'ArrowUp' ? -columns : 0;
      if (step && position >= 0 && records[position + step]) {
        event.preventDefault();
        browser.setSelectedId(records[position + step].id);
      }
      if (event.key === 'Enter' && selectedId && !target.closest('button:not([data-select-id])')) {
        event.preventDefault();
        onSingle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const newest = records[0];
  const grouped = Boolean(props.groups && props.groups.length > 0);
  const renderCard = (record: GenerationSummary, showNumber: boolean) => {
    const comboNum =
      showNumber && record.comboKey ? props.comboNumbers?.get(record.comboKey) : undefined;
    return (
      <ResultOption
        key={record.id}
        record={record}
        browser={browser}
        menu={props.menu}
        favorite={record.id === props.favoriteId || Boolean(props.favoriteIds?.has(record.id))}
        favoriteTitle={props.favoriteTitle}
        comboFavorite={Boolean(props.comboFavoriteIds?.has(record.id))}
        onDoubleClick={() => {
          browser.setSelectedId(record.id);
          onSingle();
        }}
      >
        <img
          src={projectMedia(props.projectId, record.file)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
        />
        {comboNum !== undefined && (
          <span
            className="result-combo-num"
            title={record.comboName ? `조합 ${comboNum} · ${record.comboName}` : `조합 ${comboNum}`}
          >
            #{comboNum}
          </span>
        )}
      </ResultOption>
    );
  };

  return (
    <div className="result-grid-stage">
      <div className="result-grid-bar">
        {props.leftTools}
        <div className="header-spacer" />
        <div className="result-grid-controls">
          <span className="segmented" role="group" aria-label="한 줄에 보일 이미지 수">
            {RESULT_GRID_COLUMN_CHOICES.map((choice) => (
              <button
                key={choice}
                className={choice === columns ? 'active' : ''}
                aria-pressed={choice === columns}
                title={`한 줄에 ${choice}장`}
                onClick={() => setColumns(choice)}
              >
                {choice}
              </button>
            ))}
          </span>
          {props.onCompare && (
            <button
              className="icon-button"
              title="비교 보기 (C)"
              aria-pressed={false}
              onClick={props.onCompare}
            >
              <Icon name="compare" size={16} />
            </button>
          )}
          <button
            className="icon-button active"
            title="한 장씩 보기 (G)"
            aria-pressed
            onClick={onSingle}
          >
            <Icon name="grid" size={16} />
          </button>
        </div>
      </div>
      <div
        className={`result-grid selectable ${grouped ? 'grouped' : ''}`}
        role="listbox"
        aria-label="생성 기록"
        aria-multiselectable
        style={
          {
            '--result-columns': columns,
            '--result-aspect': newest && `${newest.width} / ${newest.height}`,
          } as CSSProperties
        }
        {...picking.containerProps}
      >
        {grouped ? (
          <>
            {props.pending > 0 && (
              <div className="result-combo-cards">
                <div className="result-grid-pending">
                  <StreamPreview jobIds={props.running} />
                  <span className="card-status busy stage-status">생성 대기 {props.pending}</span>
                </div>
              </div>
            )}
            {props.groups!.map((section) => (
              <section key={section.key} className="result-combo-group">
                <header className="result-combo-head">
                  <button
                    className="result-combo-title"
                    title={
                      section.index !== undefined
                        ? `조합 ${section.index} · ${section.name}`
                        : section.name
                    }
                    onClick={() => props.onFilterGroup?.(section.filter)}
                  >
                    {section.index !== undefined ? (
                      <>
                        <b>조합 {section.index}</b>
                        <span className="result-combo-preview">{section.name}</span>
                      </>
                    ) : (
                      <b>{section.name}</b>
                    )}
                    <small>{section.records.length}</small>
                    {section.hasFavorite && (
                      <span className="combo-fav-mark" title="조합 대표 지정됨">
                        ★
                      </span>
                    )}
                  </button>
                  {props.onCompareGroup && section.records.length >= 2 && (
                    <button
                      className="link-button with-icon"
                      onClick={() => props.onCompareGroup?.(section)}
                    >
                      <Icon name="compare" size={13} /> 비교
                    </button>
                  )}
                </header>
                <div className="result-combo-cards">
                  {section.records.map((record) => renderCard(record, false))}
                </div>
              </section>
            ))}
          </>
        ) : (
          <>
            {props.pending > 0 && (
              <div className="result-grid-pending">
                <StreamPreview jobIds={props.running} />
                <span className="card-status busy stage-status">생성 대기 {props.pending}</span>
              </div>
            )}
            {records.map((record) => renderCard(record, true))}
          </>
        )}
        {picking.boxElement}
      </div>
    </div>
  );
}
