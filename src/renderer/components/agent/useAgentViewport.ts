import { useEffect, useRef } from 'react';

export function useAgentViewport(overlay: boolean) {
  const drawer = useRef<HTMLElement>(null);

  useEffect(() => {
    const element = drawer.current;
    const viewport = window.visualViewport;
    if (!overlay || !element || !viewport) return;
    // Some phone keyboards shrink only the visual viewport and pan the page on focus.
    const resize = () => {
      const inset =
        viewport.scale === 1
          ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
          : 0;
      element.style.setProperty('--agent-keyboard-inset', inset + 'px');
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
      element.style.removeProperty('--agent-keyboard-inset');
    };
  }, [overlay]);

  return drawer;
}
