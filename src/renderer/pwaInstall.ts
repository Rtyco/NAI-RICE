import { create } from 'zustand';

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

type PwaState = {
  installPrompt: BeforeInstallPromptEvent | null;
  standalone: boolean;
  fullscreen: boolean;
};

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export const usePwaState = create<PwaState>(() => ({
  installPrompt: null,
  standalone: detectStandalone(),
  fullscreen: Boolean(typeof document !== 'undefined' && document.fullscreenElement),
}));

let initialized = false;

export function initWebPwa(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  if ('serviceWorker' in navigator) {
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    usePwaState.setState({ installPrompt: event as BeforeInstallPromptEvent });
  });

  window.addEventListener('appinstalled', () => {
    usePwaState.setState({ installPrompt: null, standalone: true });
  });

  document.addEventListener('fullscreenchange', () => {
    usePwaState.setState({ fullscreen: Boolean(document.fullscreenElement) });
  });

  const media = window.matchMedia?.('(display-mode: standalone)');
  media?.addEventListener?.('change', () => {
    usePwaState.setState({ standalone: detectStandalone() });
  });
}

export async function promptPwaInstall(): Promise<boolean> {
  const promptEvent = usePwaState.getState().installPrompt;
  if (!promptEvent) return false;
  await promptEvent.prompt();
  const choice = await promptEvent.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
  usePwaState.setState({ installPrompt: null });
  return choice.outcome === 'accepted';
}

export function canToggleWebFullscreen(): boolean {
  return (
    typeof document !== 'undefined' &&
    Boolean(document.fullscreenEnabled) &&
    !usePwaState.getState().standalone
  );
}

export async function toggleWebFullscreen(): Promise<void> {
  if (typeof document === 'undefined' || !document.fullscreenEnabled) return;
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen();
    }
  } catch {
    // 브라우저 정책으로 거부된 경우 무시
  }
}
