import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { isTypingTarget } from '../useShortcut';
import { edgeScrollStep, edgeScrollStepX } from './edgeScroll';
import {
  applyTouchRange,
  findNearestItemId,
  sameSelection,
  type TouchDragMode,
} from './touchSelection';

/** 컨테이너 안쪽(스크롤 포함) 좌표라 스크롤해도 다시 잴 필요가 없다. */
type ItemRect = { id: string; left: number; top: number; right: number; bottom: number };

const TOUCH_LONG_PRESS_MS = 380;
const TOUCH_MOVE_CANCEL_PX = 10;
const TOUCH_NON_SELECT_CONTROLS =
  '.card-actions, .item-actions, .queue-item-actions, .queue-grip, .icon-button, .link-button, input, select, textarea, a, label, [contenteditable="true"]';

function vibrate(ms: number): void {
  try {
    navigator.vibrate?.(ms);
  } catch {
    // 햅틱 미지원 브라우저에서는 조용히 생략한다.
  }
}

/** Shift 클릭 범위. 기준이 목록에 없으면 undefined. */
export function rangeBetween(ids: string[], anchor: string | undefined, id: string) {
  const from = anchor === undefined ? -1 : ids.indexOf(anchor);
  const to = ids.indexOf(id);
  if (from < 0 || to < 0) return undefined;
  return ids.slice(Math.min(from, to), Math.max(from, to) + 1);
}

function isCtrl(event: KeyboardEvent, key: string): boolean {
  return event.ctrlKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === key;
}

export function isTopModalContaining(element: HTMLElement | null): boolean {
  if (!element) return false;
  const top = [...document.querySelectorAll('.modal-backdrop')].at(-1);
  return Boolean(top?.contains(element));
}

/** 항목 위에서 끌면 순서 바꾸기다(`allowOnItems`면 손잡이 외 항목 빈 공간에서도 범위 선택을 시작한다). `selectAllKey`는 본문 목록 하나에만 준다. */
export function useBoxSelection<T extends HTMLElement>(
  ids: string[],
  onDelete: (ids: string[]) => void,
  options: { selectAllKey?: () => string[]; allowOnItems?: boolean; inModal?: boolean } = {},
) {
  const ref = useRef<T>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const boxRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    pointerId: number;
    base: Set<string>;
    moved: boolean;
    startedOnItem: boolean;
    captured: boolean;
    cleanupWindow?: () => void;
    clientX: number;
    clientY: number;
    items?: ItemRect[];
    frame: number;
  } | null>(null);
  const touchDrag = useRef<{
    pointerId: number;
    anchorId: string;
    startX: number;
    startY: number;
    clientX: number;
    clientY: number;
    activated: boolean;
    mode: TouchDragMode;
    base: Set<string>;
    lastHitId: string;
    timer?: ReturnType<typeof setTimeout>;
    frame: number;
    cleanup?: () => void;
  } | null>(null);
  const suppressClick = useRef(false);
  const suppressClickUntil = useRef(0);
  const suppressContextUntil = useRef(0);
  const lastPointerType = useRef<string>('mouse');
  const anchor = useRef<string | undefined>(undefined);
  const key = ids.join('\n');

  useEffect(() => {
    const current = new Set(key.split('\n'));
    setSelected((previous) => {
      const next = new Set([...previous].filter((id) => current.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [key]);

  const onDeleteRef = useRef(onDelete);
  onDeleteRef.current = onDelete;
  const inModal = Boolean(options.inModal);
  useEffect(() => {
    if (!selected.size) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isTypingTarget(event.target)) return;
      if (
        inModal
          ? !isTopModalContaining(ref.current)
          : Boolean(document.querySelector('.modal-backdrop'))
      )
        return;
      if (event.key === 'Delete') {
        event.preventDefault();
        onDeleteRef.current([...selected]);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        setSelected(new Set());
      } else if (isCtrl(event, 'd')) {
        event.preventDefault();
        setSelected(new Set());
      }
    };
    window.addEventListener('keydown', onKey, inModal);
    return () => window.removeEventListener('keydown', onKey, inModal);
  }, [selected, inModal]);

  const selectAllKey = useRef(options.selectAllKey);
  selectAllKey.current = options.selectAllKey;
  const hasSelectAllKey = Boolean(options.selectAllKey);
  useEffect(() => {
    if (!hasSelectAllKey) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !isCtrl(event, 'a')) return;
      // 입력 칸에서는 글자 전체 선택을 둔다.
      if (isTypingTarget(event.target)) return;
      if (
        inModal
          ? !isTopModalContaining(ref.current)
          : Boolean(document.querySelector('.modal-backdrop'))
      )
        return;
      event.preventDefault();
      setSelected(new Set(selectAllKey.current?.() ?? []));
    };
    window.addEventListener('keydown', onKey, inModal);
    return () => window.removeEventListener('keydown', onKey, inModal);
  }, [hasSelectAllKey, inModal]);

  const point = (event: { clientX: number; clientY: number }) => {
    const element = ref.current!;
    const rect = element.getBoundingClientRect();
    return {
      x: event.clientX - rect.left + element.scrollLeft,
      y: event.clientY - rect.top + element.scrollTop,
    };
  };

  /** 이동마다 React로 그리면 큰 목록에서 버벅여, 상자는 DOM에 바로 그리고 고른 것이 바뀔 때만 상태를 바꾼다. */
  const extend = () => {
    const current = drag.current;
    const element = ref.current;
    if (!current || !element) return;
    const end = point({ clientX: current.clientX, clientY: current.clientY });
    if (!current.moved && Math.hypot(end.x - current.x, end.y - current.y) < 4) return;
    if (!current.moved) {
      current.moved = true;
      if (!current.captured) {
        current.captured = true;
        current.cleanupWindow?.();
        current.cleanupWindow = undefined;
        try {
          element.setPointerCapture(current.pointerId);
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
    if (box)
      Object.assign(box.style, {
        display: 'block',
        left: `${left}px`,
        top: `${top}px`,
        width: `${right - left}px`,
        height: `${bottom - top}px`,
      });
    if (!current.items) {
      const bounds = element.getBoundingClientRect();
      current.items = Array.from(element.querySelectorAll<HTMLElement>('[data-select-id]')).map(
        (item) => {
          const rect = item.getBoundingClientRect();
          const itemLeft = rect.left - bounds.left + element.scrollLeft;
          const itemTop = rect.top - bounds.top + element.scrollTop;
          return {
            id: item.dataset.selectId!,
            left: itemLeft,
            top: itemTop,
            right: itemLeft + rect.width,
            bottom: itemTop + rect.height,
          };
        },
      );
    }
    const hits = new Set(current.base);
    for (const item of current.items)
      if (item.left < right && item.right > left && item.top < bottom && item.bottom > top)
        hits.add(item.id);
    if (!sameSelection(hits, selectedRef.current)) {
      selectedRef.current = hits;
      setSelected(hits);
    }
  };

  /** 포인터가 위아래 끝에 있으면 멈춰 있어도 계속 스크롤한다. */
  const tick = () => {
    const current = drag.current;
    const element = ref.current;
    if (!current || !element) return;
    current.frame = 0;
    const scroller =
      element.scrollHeight > element.clientHeight + 1
        ? element
        : (element.closest<HTMLElement>('.modal-body') ?? element);
    const step = current.moved
      ? edgeScrollStep(scroller.getBoundingClientRect(), current.clientY)
      : 0;
    const before = scroller.scrollTop;
    if (step) scroller.scrollTop += step;
    const hStep =
      current.moved && element.scrollWidth > element.clientWidth + 1
        ? edgeScrollStepX(element.getBoundingClientRect(), current.clientX)
        : 0;
    const beforeLeft = element.scrollLeft;
    if (hStep) element.scrollLeft += hStep;
    extend();
    if (scroller.scrollTop !== before || element.scrollLeft !== beforeLeft)
      current.frame = requestAnimationFrame(tick);
  };

  const endDrag = () => {
    const current = drag.current;
    if (current?.frame) cancelAnimationFrame(current.frame);
    current?.cleanupWindow?.();
    drag.current = null;
    if (boxRef.current) boxRef.current.style.display = 'none';
  };

  const hitItemAt = (
    element: HTMLElement,
    clientX: number,
    clientY: number,
  ): string | undefined => {
    const direct = document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>('[data-select-id]');
    if (direct && element.contains(direct) && direct.dataset.selectId) {
      return direct.dataset.selectId;
    }
    const boxes = Array.from(element.querySelectorAll<HTMLElement>('[data-select-id]')).map(
      (item) => {
        const rect = item.getBoundingClientRect();
        return {
          id: item.dataset.selectId!,
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
        };
      },
    );
    return findNearestItemId(boxes, clientX, clientY);
  };

  const updateTouchRange = () => {
    const current = touchDrag.current;
    const element = ref.current;
    if (!current || !current.activated || !element) return;
    const hitId = hitItemAt(element, current.clientX, current.clientY);
    if (!hitId || hitId === current.lastHitId) return;
    current.lastHitId = hitId;
    const next = applyTouchRange(
      idsRef.current,
      current.base,
      current.anchorId,
      hitId,
      current.mode,
    );
    if (!sameSelection(next, selectedRef.current)) {
      selectedRef.current = next;
      setSelected(next);
      vibrate(6);
    }
  };

  const touchTick = () => {
    const current = touchDrag.current;
    const element = ref.current;
    if (!current || !current.activated || !element) return;
    current.frame = 0;
    const scroller =
      element.scrollHeight > element.clientHeight + 1
        ? element
        : (element.closest<HTMLElement>('.modal-body') ?? element);
    const vStep =
      scroller.scrollHeight > scroller.clientHeight + 1
        ? edgeScrollStep(scroller.getBoundingClientRect(), current.clientY)
        : 0;
    const beforeTop = scroller.scrollTop;
    if (vStep) scroller.scrollTop += vStep;

    const hStep =
      element.scrollWidth > element.clientWidth + 1
        ? edgeScrollStepX(element.getBoundingClientRect(), current.clientX)
        : 0;
    const beforeLeft = element.scrollLeft;
    if (hStep) element.scrollLeft += hStep;

    updateTouchRange();
    if (scroller.scrollTop !== beforeTop || element.scrollLeft !== beforeLeft) {
      current.frame = requestAnimationFrame(touchTick);
    }
  };

  const endTouchDrag = () => {
    const current = touchDrag.current;
    if (!current) return;
    if (current.timer) clearTimeout(current.timer);
    if (current.frame) cancelAnimationFrame(current.frame);
    current.cleanup?.();
    ref.current?.classList.remove('touch-selecting');
    if (current.activated) {
      suppressClickUntil.current = Date.now() + 350;
      suppressContextUntil.current = Date.now() + 500;
    }
    touchDrag.current = null;
  };

  useEffect(
    () => () => {
      endDrag();
      endTouchDrag();
    },
    [],
  );

  const allowOnItems = Boolean(options.allowOnItems);

  const containerProps = {
    ref,
    onContextMenuCapture: (event: MouseEvent<T>) => {
      if (touchDrag.current?.activated || Date.now() < suppressContextUntil.current) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    onPointerDown: (event: PointerEvent<T>) => {
      lastPointerType.current = event.pointerType;
      if (!ref.current) return;

      // 스마트폰 터치: 일반 스와이프는 스크롤에 양보하고, 롱프레스(380ms)로 선택 모드 진입 후 드래그 범위 선택한다.
      if (event.pointerType === 'touch') {
        if (!event.isPrimary) {
          endTouchDrag();
          return;
        }
        const target = event.target as HTMLElement;
        const itemEl = target.closest<HTMLElement>('[data-select-id]');
        const anchorId = itemEl?.dataset.selectId;
        if (!anchorId || target.closest(TOUCH_NON_SELECT_CONTROLS)) return;

        endTouchDrag();
        const state = {
          pointerId: event.pointerId,
          anchorId,
          startX: event.clientX,
          startY: event.clientY,
          clientX: event.clientX,
          clientY: event.clientY,
          activated: false,
          mode: 'add' as TouchDragMode,
          base: new Set<string>(),
          lastHitId: anchorId,
          timer: undefined as ReturnType<typeof setTimeout> | undefined,
          frame: 0,
          cleanup: undefined as (() => void) | undefined,
        };

        const onMove = (x: number, y: number) => {
          if (touchDrag.current !== state) return;
          state.clientX = x;
          state.clientY = y;
          if (!state.activated) {
            if (Math.hypot(x - state.startX, y - state.startY) > TOUCH_MOVE_CANCEL_PX) {
              endTouchDrag();
            }
            return;
          }
          if (!state.frame) state.frame = requestAnimationFrame(touchTick);
        };

        const onWindowPointerMove = (move: globalThis.PointerEvent) => {
          if (move.pointerId !== state.pointerId) return;
          onMove(move.clientX, move.clientY);
        };
        const onWindowTouchMove = (move: TouchEvent) => {
          if (touchDrag.current !== state) return;
          const touch = move.touches[0];
          if (!touch) return;
          if (state.activated) move.preventDefault();
          onMove(touch.clientX, touch.clientY);
        };
        const onWindowPointerUp = (up: globalThis.PointerEvent) => {
          if (up.pointerId !== state.pointerId) return;
          if (state.activated) {
            state.clientX = up.clientX;
            state.clientY = up.clientY;
            updateTouchRange();
          }
          endTouchDrag();
        };
        const onWindowPointerCancel = (cancel: globalThis.PointerEvent) => {
          if (cancel.pointerId !== state.pointerId) return;
          // 롱프레스 발동 전 스크롤 시작이면 타이머만 취소하고, 발동 뒤에는 touchend까지 유지한다.
          if (!state.activated) endTouchDrag();
        };
        const onWindowTouchEnd = (end: TouchEvent) => {
          if (end.touches.length === 0) endTouchDrag();
        };

        window.addEventListener('pointermove', onWindowPointerMove);
        window.addEventListener('pointerup', onWindowPointerUp);
        window.addEventListener('pointercancel', onWindowPointerCancel);
        window.addEventListener('touchmove', onWindowTouchMove, { passive: false });
        window.addEventListener('touchend', onWindowTouchEnd);
        window.addEventListener('touchcancel', onWindowTouchEnd);
        state.cleanup = () => {
          window.removeEventListener('pointermove', onWindowPointerMove);
          window.removeEventListener('pointerup', onWindowPointerUp);
          window.removeEventListener('pointercancel', onWindowPointerCancel);
          window.removeEventListener('touchmove', onWindowTouchMove);
          window.removeEventListener('touchend', onWindowTouchEnd);
          window.removeEventListener('touchcancel', onWindowTouchEnd);
        };

        state.timer = setTimeout(() => {
          if (touchDrag.current !== state || !ref.current) return;
          state.timer = undefined;
          state.activated = true;
          state.base = new Set(selectedRef.current);
          state.mode = selectedRef.current.has(anchorId) ? 'remove' : 'add';
          anchor.current = anchorId;
          suppressContextUntil.current = Date.now() + 900;
          ref.current.classList.add('touch-selecting');
          const next = applyTouchRange(idsRef.current, state.base, anchorId, anchorId, state.mode);
          selectedRef.current = next;
          setSelected(next);
          vibrate(15);
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        }, TOUCH_LONG_PRESS_MS);

        touchDrag.current = state;
        return;
      }

      if (event.button !== 0) return;
      const target = event.target as HTMLElement;
      const itemEl = target.closest('[data-select-id]');
      if (allowOnItems) {
        if (
          target.closest(
            'input, select, textarea, a, label, [contenteditable="true"], [draggable="true"]',
          )
        )
          return;
        const hitButton = target.closest('button');
        // 항목 자체가 button(예: ResultOption)이면 위에서 끌기를 허용하고, 안쪽 동작 버튼만 제외한다.
        if (hitButton && hitButton !== itemEl) return;
      } else if (
        target.closest(
          '[data-select-id], button, input, select, textarea, a, label, [contenteditable="true"]',
        )
      ) {
        return;
      }
      const startedOnItem = Boolean(itemEl);
      const start = point(event);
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
        base: event.ctrlKey || event.shiftKey ? new Set(selected) : new Set(),
        moved: false,
        startedOnItem,
        captured: !startedOnItem,
        cleanupWindow,
        clientX: event.clientX,
        clientY: event.clientY,
        frame: 0,
      };
      if (!startedOnItem) ref.current.setPointerCapture(event.pointerId);
      event.preventDefault();
      // preventDefault로 포커스가 옮겨지지 않아 검색 칸 같은 입력에 커서가 남는다.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    },
    onPointerMove: (event: PointerEvent<T>) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      current.clientX = event.clientX;
      current.clientY = event.clientY;
      if (!current.frame) current.frame = requestAnimationFrame(tick);
    },
    onPointerUp: (event: PointerEvent<T>) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      // 아직 그리지 않은 마지막 이동이 남아 있을 수 있다.
      current.clientX = event.clientX;
      current.clientY = event.clientY;
      extend();
      const wasMoved = current.moved;
      const startedOnItem = current.startedOnItem;
      endDrag();
      if (wasMoved) {
        suppressClick.current = true;
        queueMicrotask(() => {
          suppressClick.current = false;
        });
      } else if (!startedOnItem) {
        setSelected(current.base);
      }
    },
    onPointerCancel: endDrag,
  };

  /** Ctrl·Shift 클릭(또는 터치 선택 모드 중 탭)이면 선택만 바꾸고 true. 아니면 선택을 비우고 false. */
  const clickItem = useCallback((event: MouseEvent, id: string): boolean => {
    if (suppressClick.current || Date.now() < suppressClickUntil.current) return true;
    const ids = idsRef.current;
    if (event.ctrlKey || event.metaKey) {
      setSelected((previous) => {
        const next = new Set(previous);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      anchor.current = id;
      return true;
    }
    const range = event.shiftKey ? rangeBetween(ids, anchor.current, id) : undefined;
    if (range) {
      setSelected(new Set(range));
      return true;
    }
    if (lastPointerType.current === 'touch' && selectedRef.current.size > 0) {
      setSelected((previous) => {
        const next = new Set(previous);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      anchor.current = id;
      return true;
    }
    anchor.current = id;
    if (selectedRef.current.size) setSelected(new Set());
    return false;
  }, []);

  const selectAll = useCallback((only: string[]) => setSelected(new Set(only)), []);

  const boxElement = <div ref={boxRef} className="select-box" />;

  return {
    containerProps,
    selected,
    clear: () => setSelected(new Set()),
    selectAll,
    clickItem,
    boxElement,
    isSelected: (id: string) => selected.has(id),
  };
}
