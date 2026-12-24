import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import type { ExportPick } from '../exportPicks';
import {
  applyMarqueeExcluded,
  filterExportPicks,
  invertVisibleExcluded,
  sameKeySet,
  setVisibleExcluded,
  togglePickRange,
  type MarqueeMode,
} from '../exportPickSelection';
import { projectMedia } from '../store';
import { isTypingTarget } from '../useShortcut';
import { showContextMenu } from './contextMenuStore';
import { edgeScrollStep } from './edgeScroll';
import { Icon } from './Icon';

type ItemRect = { key: string; left: number; top: number; right: number; bottom: number };

const DRAG_THRESHOLD = 5;

function isTopModalContaining(element: HTMLElement | null): boolean {
  if (!element) return false;
  const top = [...document.querySelectorAll('.modal-backdrop')].at(-1);
  return Boolean(top?.contains(element));
}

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

  const gridRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<string>(undefined);
  const suppressClick = useRef(false);
  const latest = useRef({ excluded, visibleKeys, onExcludedChange });
  latest.current = { excluded, visibleKeys, onExcludedChange };

  const drag = useRef<{
    x: number;
    y: number;
    pointerId: number;
    base: Set<string>;
    mode: MarqueeMode;
    moved: boolean;
    captured: boolean;
    cleanupWindow?: () => void;
    clientX: number;
    clientY: number;
    items?: ItemRect[];
    frame: number;
  } | null>(null);

  const selectAllVisible = useCallback(() => {
    const { excluded: cur, visibleKeys: keys, onExcludedChange: apply } = latest.current;
    apply(setVisibleExcluded(cur, keys, false));
  }, []);

  const clearAllVisible = useCallback(() => {
    const { excluded: cur, visibleKeys: keys, onExcludedChange: apply } = latest.current;
    apply(setVisibleExcluded(cur, keys, true));
  }, []);

  const invertVisible = useCallback(() => {
    const { excluded: cur, visibleKeys: keys, onExcludedChange: apply } = latest.current;
    apply(invertVisibleExcluded(cur, keys));
  }, []);

  const toggleItem = useCallback((key: string, include: boolean, range: boolean) => {
    const { excluded: cur, visibleKeys: keys, onExcludedChange: apply } = latest.current;
    const next = togglePickRange(cur, keys, anchorRef.current, key, include, range);
    anchorRef.current = key;
    apply(next);
  }, []);

  const selectOnly = useCallback((key: string) => {
    const { excluded: cur, visibleKeys: keys, onExcludedChange: apply } = latest.current;
    anchorRef.current = key;
    apply(applyMarqueeExcluded(cur, keys, new Set([key]), 'replace'));
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isTypingTarget(event.target)) return;
      if (!isTopModalContaining(gridRef.current)) return;
      if (!latest.current.visibleKeys.length) return;
      const ctrl = event.ctrlKey && !event.altKey && !event.metaKey;
      const key = event.key.toLowerCase();
      if (ctrl && !event.shiftKey && key === 'a') {
        event.preventDefault();
        selectAllVisible();
      } else if (ctrl && !event.shiftKey && key === 'd') {
        event.preventDefault();
        clearAllVisible();
      } else if (ctrl && event.shiftKey && key === 'i') {
        event.preventDefault();
        invertVisible();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clearAllVisible, invertVisible, selectAllVisible]);

  const pointInGrid = (clientX: number, clientY: number) => {
    const rect = gridRef.current!.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const endDrag = () => {
    const current = drag.current;
    if (current?.frame) cancelAnimationFrame(current.frame);
    current?.cleanupWindow?.();
    drag.current = null;
    if (boxRef.current) boxRef.current.style.display = 'none';
  };

  const extend = () => {
    const current = drag.current;
    const grid = gridRef.current;
    if (!current || !grid) return;
    const end = pointInGrid(current.clientX, current.clientY);
    if (!current.moved && Math.hypot(end.x - current.x, end.y - current.y) < DRAG_THRESHOLD) return;
    if (!current.moved) {
      current.moved = true;
      if (!current.captured) {
        current.captured = true;
        current.cleanupWindow?.();
        current.cleanupWindow = undefined;
        try {
          grid.setPointerCapture(current.pointerId);
        } catch {
          // 포인터가 이미 끝났으면 무시한다.
        }
      }
    }
    const left = Math.min(current.x, end.x);
    const top = Math.min(current.y, end.y);
    const right = Math.max(current.x, end.x);
    const bottom = Math.max(current.y, end.y);
    const box = boxRef.current;
    if (box) {
      Object.assign(box.style, {
        display: 'block',
        left: `${left}px`,
        top: `${top}px`,
        width: `${right - left}px`,
        height: `${bottom - top}px`,
      });
    }
    if (!current.items) {
      const bounds = grid.getBoundingClientRect();
      current.items = Array.from(grid.querySelectorAll<HTMLElement>('[data-select-id]')).map(
        (item) => {
          const rect = item.getBoundingClientRect();
          const itemLeft = rect.left - bounds.left;
          const itemTop = rect.top - bounds.top;
          return {
            key: item.dataset.selectId!,
            left: itemLeft,
            top: itemTop,
            right: itemLeft + rect.width,
            bottom: itemTop + rect.height,
          };
        },
      );
    }
    const hits = new Set<string>();
    for (const item of current.items) {
      if (item.left < right && item.right > left && item.top < bottom && item.bottom > top) {
        hits.add(item.key);
      }
    }
    const { excluded: prev, visibleKeys: keys, onExcludedChange: apply } = latest.current;
    const next = applyMarqueeExcluded(current.base, keys, hits, current.mode);
    if (!sameKeySet(prev, next)) apply(next);
  };

  const tick = () => {
    const current = drag.current;
    const grid = gridRef.current;
    if (!current || !grid) return;
    current.frame = 0;
    const scroller = grid.closest<HTMLElement>('.modal-body') ?? grid;
    const step = current.moved
      ? edgeScrollStep(scroller.getBoundingClientRect(), current.clientY)
      : 0;
    const before = scroller.scrollTop;
    if (step) scroller.scrollTop += step;
    extend();
    if (scroller.scrollTop !== before) current.frame = requestAnimationFrame(tick);
  };

  useEffect(() => endDrag, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !gridRef.current) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, button, select, textarea, a')) return;
    const startedOnItem = Boolean(target.closest('[data-select-id]'));
    const start = pointInGrid(event.clientX, event.clientY);
    const mode: MarqueeMode = event.altKey
      ? 'remove'
      : event.ctrlKey || event.metaKey || event.shiftKey
        ? 'add'
        : 'replace';
    let cleanupWindow: (() => void) | undefined;
    if (startedOnItem) {
      const cancelUnmoved = (up: globalThis.PointerEvent) => {
        if (drag.current?.pointerId === up.pointerId && !drag.current.captured) endDrag();
      };
      window.addEventListener('pointerup', cancelUnmoved);
      window.addEventListener('pointercancel', cancelUnmoved);
      cleanupWindow = () => {
        window.removeEventListener('pointerup', cancelUnmoved);
        window.removeEventListener('pointercancel', cancelUnmoved);
      };
    }
    drag.current = {
      ...start,
      pointerId: event.pointerId,
      base: new Set(latest.current.excluded),
      mode,
      moved: false,
      captured: !startedOnItem,
      cleanupWindow,
      clientX: event.clientX,
      clientY: event.clientY,
      frame: 0,
    };
    if (!startedOnItem) gridRef.current.setPointerCapture(event.pointerId);
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.clientX = event.clientX;
    current.clientY = event.clientY;
    if (!current.frame) current.frame = requestAnimationFrame(tick);
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.clientX = event.clientX;
    current.clientY = event.clientY;
    extend();
    const wasMoved = current.moved;
    endDrag();
    if (wasMoved) {
      suppressClick.current = true;
      queueMicrotask(() => {
        suppressClick.current = false;
      });
    }
  };

  const onCardMenu = (event: MouseEvent, key: string) => {
    showContextMenu(event, [
      { label: '이 항목만 선택', accessKey: 'O', onSelect: () => selectOnly(key) },
      'divider',
      {
        label: '모두 선택',
        hint: 'Ctrl+A',
        accessKey: 'A',
        disabled: visibleIncluded === visible.length,
        onSelect: selectAllVisible,
      },
      {
        label: '모두 해제',
        hint: 'Ctrl+D',
        accessKey: 'D',
        disabled: visibleIncluded === 0,
        onSelect: clearAllVisible,
      },
      {
        label: '선택 반전',
        hint: 'Ctrl+Shift+I',
        accessKey: 'I',
        disabled: visible.length === 0,
        onSelect: invertVisible,
      },
    ]);
  };

  if (!picks.length) return null;

  const filtering = Boolean(query.trim());

  return (
    <section className="export-pick-section" aria-label="내보낼 이미지 선택">
      <div className="export-pick-bar">
        <span className="export-pick-count">
          {filtering ? (
            <>
              표시 <b>{visibleIncluded}</b>/{visible.length} · 전체 <b>{totalIncluded}</b>/
              {picks.length}
            </>
          ) : (
            <>
              선택 <b>{totalIncluded}</b>/{picks.length}
            </>
          )}
        </span>
        <button
          type="button"
          className="with-icon"
          title="모두 선택 (Ctrl+A)"
          disabled={visible.length === 0 || visibleIncluded === visible.length}
          onClick={selectAllVisible}
        >
          <Icon name="check-square" size={14} /> 모두 선택
        </button>
        <button
          type="button"
          className="with-icon"
          title="모두 해제 (Ctrl+D)"
          disabled={visibleIncluded === 0}
          onClick={clearAllVisible}
        >
          <Icon name="square" size={14} /> 모두 해제
        </button>
        <button
          type="button"
          title="선택 반전 (Ctrl+Shift+I)"
          disabled={visible.length === 0}
          onClick={invertVisible}
        >
          선택 반전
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
      </div>

      {visible.length ? (
        <div
          ref={gridRef}
          className="export-grid selectable"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={endDrag}
        >
          {visible.map(({ key, emotion, record, comboName }) => {
            const included = !excluded.has(key);
            return (
              <article
                key={key}
                data-select-id={key}
                className={`export-item ${included ? '' : 'off'}`}
                onClick={(event) => {
                  if (suppressClick.current) return;
                  if ((event.target as HTMLElement).closest('input')) return;
                  toggleItem(key, !included, event.shiftKey);
                }}
                onContextMenu={(event) => onCardMenu(event, key)}
              >
                <input
                  type="checkbox"
                  checked={included}
                  aria-label={comboName ? `${emotion.name} · ${comboName}` : emotion.name}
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
          <div ref={boxRef} className="select-box" />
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
