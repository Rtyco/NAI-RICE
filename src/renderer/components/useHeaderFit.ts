import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useUiOption } from '../uiOptions';

const clipped = (element: Element | null) =>
  Boolean(element && element.scrollWidth > element.clientWidth);

/**
 * `start`까지는 늘 붙이고, 넘치는 동안 그다음부터 `.fit-{levels}`까지 하나씩 붙인다. 덜 중요한 것부터
 * 줄이는 규칙은 CSS에 있다. 항목 수·글자 길이에 따라 필요한 폭이 달라 컨테이너 쿼리의 고정 폭으로는 맞출 수 없다.
 */
function useFitLevels(
  ref: RefObject<HTMLElement | null>,
  levels: number,
  overflowing: (container: HTMLElement) => boolean,
  start = 0,
  /** 바뀌면 다시 맞춘다. 컨테이너의 className을 React가 다시 쓰는 값이면 넣는다. */
  mode = '',
): void {
  const check = useRef(overflowing);
  useLayoutEffect(() => {
    check.current = overflowing;
  });
  // 렌더마다 다시 맞추면 키 입력마다 단계를 지웠다 붙이며 레이아웃을 여러 번 한다(갤러리 키 +2.5ms).
  useLayoutEffect(() => {
    const container = ref.current;
    if (!container) return;
    const show = (level: number) => {
      for (let next = 1; next <= levels; next++)
        container.classList.toggle(`fit-${next}`, next <= level);
    };
    // 0단계부터 다시 붙이면 패널을 여닫는 동안 프레임마다 단계 수만큼 강제 배치가 생긴다.
    const fit = () => {
      let level = Math.min(levels, Math.max(start, fitLevel(container)));
      show(level);
      if (check.current(container)) {
        while (level < levels) {
          show(++level);
          if (!check.current(container)) break;
        }
        return;
      }
      while (level > start) {
        show(level - 1);
        if (check.current(container)) {
          show(level);
          break;
        }
        level -= 1;
      }
    };
    let frame = 0;
    // 콜백 안에서 클래스를 바꾸면 Chromium이 ResizeObserver loop 오류를 낸다.
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    const observeChildren = () => {
      for (const child of container.children) observer.observe(child);
    };
    observer.observe(container);
    observeChildren();
    const children = new MutationObserver(observeChildren);
    children.observe(container, { childList: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      children.disconnect();
    };
  }, [ref, levels, start, mode]);
}

/** 지금 붙은 `.fit-n` 단계 수 */
export function fitLevel(element: Element | null): number {
  return [...(element?.classList ?? [])].filter((name) => name.startsWith('fit-')).length;
}

const useSimpleUi = () => useUiOption('simpleUi');

/** 머리줄에 접어 둔 설정 줄의 칩이 잘리지 않게 한다(chips.css의 .fit-1 … .fit-6). */
export function useHeaderFit(ref: RefObject<HTMLElement | null>): void {
  const simple = useSimpleUi();
  useFitLevels(
    ref,
    6,
    (header) => {
      const bar = header.querySelector('.chain-bar.compact');
      return (
        Boolean(bar) &&
        (clipped(bar) || clipped(header.querySelector(':is(.account-meter, .token-missing)')))
      );
    },
    simple ? 1 : 0,
  );
}

/** 하단 큐 막대를 한 줄로 둔다(queue.css의 .fit-1 … .fit-9). */
export function useQueueBarFit(ref: RefObject<HTMLElement | null>): void {
  useFitLevels(ref, 9, clipped, useSimpleUi() ? 2 : 0);
}

/** 결과 막대를 한 줄로 둔다(scene-detail.css의 .fit-1 … .fit-12). */
export function useResultBarFit(ref: RefObject<HTMLElement | null>): void {
  useFitLevels(ref, 12, clipped);
}

/** 캔버스 도구 막대를 한 줄로 둔다(canvas.css의 .fit-1 … .fit-8). */
export function useCanvasToolbarFit(ref: RefObject<HTMLElement | null>): void {
  useFitLevels(ref, 8, clipped);
}

/** AI · MCP 통합 머리줄을 한 줄로 단계 압축한다(mcp.css의 .fit-1 … .fit-4). */
export function useAiStudioHeaderFit(ref: RefObject<HTMLElement | null>, mode: string): void {
  useFitLevels(
    ref,
    4,
    (header) => clipped(header) || clipped(header.querySelector('.mcp-endpoint-pill')),
    0,
    mode,
  );
}

/**
 * 펼친 설정 줄을 한 줄로 둔다(chips.css의 .fit-1 … .fit-6). 머리줄에 접은 칩은 useHeaderFit이 맡는다.
 * 줄바꿈을 고른 사용자(.wrap)나 모바일 가로 스크롤 스트립(.mobile-strip)이면 줄이지 않는다.
 */
export function useChainBarFit(
  ref: RefObject<HTMLElement | null>,
  compact: boolean,
  mobileStrip = false,
): string {
  const wrap = useUiOption('chipWrap') && !compact && !mobileStrip;
  const className = `chain-bar ${compact ? 'compact' : ''} ${wrap ? 'wrap' : ''} ${mobileStrip ? 'mobile-strip' : ''}`;
  useFitLevels(
    ref,
    6,
    (bar) => !compact && !wrap && !mobileStrip && clipped(bar),
    useSimpleUi() && !compact && !mobileStrip ? 5 : 0,
    className,
  );
  return className;
}
