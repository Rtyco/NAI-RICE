import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { ExportPick } from '../exportPicks';
import {
  filterExportPicks,
  includeOnlyPick,
  invertVisibleExcluded,
  setVisibleExcluded,
  togglePickRange,
} from '../exportPickSelection';
import { projectMedia } from '../store';
import { isTypingTarget } from '../useShortcut';
import { showContextMenu } from './contextMenuStore';
import { Icon } from './Icon';
import { isTopModalContaining, useBoxSelection } from './useBoxSelection';

export function ExportPickGrid(props: {
  projectId: string;
  picks: ExportPick[];
  excluded: Set<string>;
  onExcludedChange: (excluded: Set<string>) => void;
  showCombo: boolean;
  searchPlaceholder?: string;
}) {
  const { picks, excluded, onExcludedChange } = props;
  const [query, setQuery] = useState('');
  const visible = useMemo(() => filterExportPicks(picks, query), [picks, query]);
  const visibleKeys = useMemo(() => visible.map((item) => item.key), [visible]);
  const visibleIncluded = useMemo(
    () => visible.filter((item) => !excluded.has(item.key)).length,
    [visible, excluded],
  );
  const totalIncluded = useMemo(
    () => picks.filter((item) => !excluded.has(item.key)).length,
    [picks, excluded],
  );

  const selection = useBoxSelection<HTMLDivElement>(visibleKeys, () => undefined, {
    selectAllKey: () => visibleKeys,
    allowOnItems: true,
    inModal: true,
  });

  const pickedKeys = useMemo(
    () => visibleKeys.filter((key) => selection.isSelected(key)),
    [visibleKeys, selection],
  );

  const checkAnchorRef = useRef<string>(undefined);
  const latest = useRef({ excluded, visibleKeys, pickedKeys, onExcludedChange, selection });
  latest.current = { excluded, visibleKeys, pickedKeys, onExcludedChange, selection };

  const setKeysExcluded = useCallback((keys: readonly string[], exclude: boolean) => {
    if (!keys.length) return;
    const { excluded: cur, onExcludedChange: apply } = latest.current;
    apply(setVisibleExcluded(cur, keys, exclude));
  }, []);

  const invertKeysExcluded = useCallback((keys: readonly string[]) => {
    if (!keys.length) return;
    const { excluded: cur, onExcludedChange: apply } = latest.current;
    apply(invertVisibleExcluded(cur, keys));
  }, []);

  const toggleItem = useCallback((key: string, include: boolean, range: boolean) => {
    const { excluded: cur, visibleKeys: keys, onExcludedChange: apply } = latest.current;
    const next = togglePickRange(cur, keys, checkAnchorRef.current, key, include, range);
    checkAnchorRef.current = key;
    apply(next);
  }, []);

  const includeOnly = useCallback((key: string) => {
    const { excluded: cur, visibleKeys: keys, onExcludedChange: apply } = latest.current;
    checkAnchorRef.current = key;
    apply(includeOnlyPick(cur, keys, key));
  }, []);

  const invertSelection = useCallback(() => {
    const { visibleKeys: keys, selection: current } = latest.current;
    current.selectAll(keys.filter((key) => !current.isSelected(key)));
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isTypingTarget(event.target)) return;
      if (!isTopModalContaining(latest.current.selection.containerProps.ref.current)) return;
      const { visibleKeys: keys, pickedKeys: picked, excluded: cur } = latest.current;
      if (!keys.length) return;
      const ctrl = event.ctrlKey && !event.altKey && !event.metaKey;
      if (ctrl && event.shiftKey && event.key.toLowerCase() === 'i') {
        event.preventDefault();
        invertSelection();
      } else if (
        event.key === ' ' &&
        picked.length > 0 &&
        !(event.target instanceof HTMLElement && event.target.closest('button, a, input, select'))
      ) {
        event.preventDefault();
        const shouldInclude = picked.some((key) => cur.has(key));
        setKeysExcluded(picked, !shouldInclude);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [invertSelection, setKeysExcluded]);

  const onCardMenu = (event: MouseEvent, key: string) => {
    const picked = selection.isSelected(key);
    const multi = picked && pickedKeys.length > 1;
    const included = !excluded.has(key);
    if (!picked && selection.selected.size > 0) selection.clear();
    showContextMenu(event, [
      ...(multi
        ? [
            {
              label: `선택한 ${pickedKeys.length}개 포함`,
              accessKey: 'A',
              disabled: pickedKeys.every((item) => !excluded.has(item)),
              onSelect: () => setKeysExcluded(pickedKeys, false),
            },
            {
              label: `선택한 ${pickedKeys.length}개 제외`,
              accessKey: 'B',
              disabled: pickedKeys.every((item) => excluded.has(item)),
              onSelect: () => setKeysExcluded(pickedKeys, true),
            },
            {
              label: `선택한 ${pickedKeys.length}개 포함 반전`,
              accessKey: 'I',
              onSelect: () => invertKeysExcluded(pickedKeys),
            },
            {
              label: '선택 해제',
              hint: 'Esc',
              onSelect: selection.clear,
            },
          ]
        : [
            {
              label: included ? '이 항목 제외' : '이 항목 포함',
              accessKey: 'T',
              onSelect: () => toggleItem(key, !included, false),
            },
            {
              label: '이 항목만 포함',
              accessKey: 'O',
              onSelect: () => includeOnly(key),
            },
          ]),
      'divider',
      {
        label: query.trim() ? '표시된 항목 모두 포함' : '모두 포함',
        accessKey: 'E',
        disabled: visible.length === 0 || visibleIncluded === visible.length,
        onSelect: () => setKeysExcluded(visibleKeys, false),
      },
      {
        label: query.trim() ? '표시된 항목 모두 제외' : '모두 제외',
        accessKey: 'D',
        disabled: visibleIncluded === 0,
        onSelect: () => setKeysExcluded(visibleKeys, true),
      },
      {
        label: query.trim() ? '표시된 항목 포함 반전' : '포함 반전',
        accessKey: 'V',
        disabled: visible.length === 0,
        onSelect: () => invertKeysExcluded(visibleKeys),
      },
    ]);
  };

  if (!picks.length) return null;

  const filtering = Boolean(query.trim());
  const allPickedIncluded = pickedKeys.every((key) => !excluded.has(key));
  const allPickedExcluded = pickedKeys.every((key) => excluded.has(key));

  return (
    <section className="export-pick-section" aria-label="내보낼 이미지 선택">
      <div className={`export-pick-bar ${pickedKeys.length > 0 ? 'has-selection' : ''}`}>
        {pickedKeys.length > 0 ? (
          <>
            <span className="export-pick-count">
              <b>{pickedKeys.length}</b>개 선택
            </span>
            <button
              type="button"
              className="with-icon"
              title="선택한 항목 포함 (Space)"
              disabled={allPickedIncluded}
              onClick={() => setKeysExcluded(pickedKeys, false)}
            >
              <Icon name="check-square" size={14} /> 포함
            </button>
            <button
              type="button"
              className="with-icon"
              title="선택한 항목 제외 (Space)"
              disabled={allPickedExcluded}
              onClick={() => setKeysExcluded(pickedKeys, true)}
            >
              <Icon name="square" size={14} /> 제외
            </button>
            <button
              type="button"
              title="선택한 항목 포함 반전"
              onClick={() => invertKeysExcluded(pickedKeys)}
            >
              포함 반전
            </button>
            <button type="button" title="선택 반전 (Ctrl+Shift+I)" onClick={invertSelection}>
              선택 반전
            </button>
            <button
              type="button"
              className="with-icon export-pick-clear"
              title="선택 해제 (Esc)"
              onClick={selection.clear}
            >
              <Icon name="close" size={13} /> 선택 해제
            </button>
          </>
        ) : (
          <>
            <span className="export-pick-count">
              {filtering ? (
                <>
                  표시 <b>{visibleIncluded}</b>/{visible.length} · 전체 <b>{totalIncluded}</b>/
                  {picks.length}
                </>
              ) : (
                <>
                  포함 <b>{totalIncluded}</b>/{picks.length}
                </>
              )}
            </span>
            <button
              type="button"
              className="with-icon"
              title={filtering ? '표시된 항목 모두 포함' : '모두 포함'}
              disabled={visible.length === 0 || visibleIncluded === visible.length}
              onClick={() => setKeysExcluded(visibleKeys, false)}
            >
              <Icon name="check-square" size={14} /> 모두 포함
            </button>
            <button
              type="button"
              className="with-icon"
              title={filtering ? '표시된 항목 모두 제외' : '모두 제외'}
              disabled={visibleIncluded === 0}
              onClick={() => setKeysExcluded(visibleKeys, true)}
            >
              <Icon name="square" size={14} /> 모두 제외
            </button>
            <button
              type="button"
              title={filtering ? '표시된 항목 포함 반전' : '포함 반전'}
              disabled={visible.length === 0}
              onClick={() => invertKeysExcluded(visibleKeys)}
            >
              포함 반전
            </button>
            {picks.length > 1 && (
              <div className="export-pick-search">
                <Icon name="search" size={13} />
                <input
                  type="search"
                  value={query}
                  placeholder={
                    props.searchPlaceholder ?? (props.showCombo ? '씬·조합 검색' : '씬 검색')
                  }
                  aria-label="내보낼 이미지 검색"
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                    } else if (event.key === 'Escape' && query) {
                      event.preventDefault();
                      event.stopPropagation();
                      setQuery('');
                    }
                  }}
                />
              </div>
            )}
          </>
        )}
      </div>

      {visible.length ? (
        <div className="export-grid selectable" {...selection.containerProps}>
          {visible.map(({ key, emotion, record, comboName }) => {
            const included = !excluded.has(key);
            const picked = selection.isSelected(key);
            return (
              <article
                key={key}
                data-select-id={key}
                className={`export-item ${included ? '' : 'off'} ${picked ? 'picked' : ''}`}
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest('input')) return;
                  const hadSelection = selection.selected.size > 0;
                  if (selection.clickItem(event, key)) return;
                  if (hadSelection) return;
                  toggleItem(key, !included, false);
                }}
                onContextMenu={(event) => onCardMenu(event, key)}
              >
                <input
                  type="checkbox"
                  checked={included}
                  aria-label={comboName ? `${emotion.name} · ${comboName}` : emotion.name}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) =>
                    toggleItem(
                      key,
                      event.target.checked,
                      (event.nativeEvent as Partial<globalThis.PointerEvent>).shiftKey === true,
                    )
                  }
                />
                <img
                  src={projectMedia(props.projectId, record.thumbFile ?? record.file)}
                  alt=""
                  loading="lazy"
                  draggable={false}
                />
                <span>{emotion.name}</span>
                {props.showCombo && comboName && <small>{comboName}</small>}
              </article>
            );
          })}
          {selection.boxElement}
        </div>
      ) : (
        <p className="hint export-pick-empty">
          「{query.trim()}」 검색 결과가 없습니다.{' '}
          <button type="button" className="link-button" onClick={() => setQuery('')}>
            검색 지우기
          </button>
        </p>
      )}
    </section>
  );
}
