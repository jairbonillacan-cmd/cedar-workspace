import { useMemo, useSyncExternalStore } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: readonly string[];
  readonly userChoice: Promise<{
    readonly outcome: 'accepted' | 'dismissed';
    readonly platform: string;
  }>;
  prompt: () => Promise<void>;
}

export type PwaInstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

export interface PwaInstallPromptState {
  readonly canInstall: boolean;
  readonly isInstalled: boolean;
  readonly promptInstall: () => Promise<PwaInstallOutcome>;
}

interface InternalSnapshot {
  readonly canInstall: boolean;
  readonly isInstalled: boolean;
}

const SERVER_SNAPSHOT: InternalSnapshot = {
  canInstall: false,
  isInstalled: false,
};

function detectStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches
    ) {
      return true;
    }
    const nav = window.navigator as Navigator & { readonly standalone?: boolean };
    if (nav.standalone === true) {
      return true;
    }
  } catch {
    // Ignore restricted matchMedia / navigator implementations.
  }
  return false;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let isInstalledState = detectStandaloneDisplayMode();
let currentSnapshot: InternalSnapshot = {
  canInstall: false,
  isInstalled: isInstalledState,
};

const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function updateSnapshot(): void {
  const nextCanInstall = deferredPrompt !== null && !isInstalledState;
  const nextIsInstalled = isInstalledState;
  if (
    currentSnapshot.canInstall === nextCanInstall &&
    currentSnapshot.isInstalled === nextIsInstalled
  ) {
    return;
  }
  currentSnapshot = {
    canInstall: nextCanInstall,
    isInstalled: nextIsInstalled,
  };
  notifyListeners();
}

function handleBeforeInstallPrompt(event: Event): void {
  event.preventDefault();
  deferredPrompt = event as BeforeInstallPromptEvent;
  updateSnapshot();
}

function handleAppInstalled(): void {
  deferredPrompt = null;
  isInstalledState = true;
  updateSnapshot();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  window.addEventListener('appinstalled', handleAppInstalled);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): InternalSnapshot {
  return currentSnapshot;
}

function getServerSnapshot(): InternalSnapshot {
  return SERVER_SNAPSHOT;
}

async function promptInstall(): Promise<PwaInstallOutcome> {
  const promptEvent = deferredPrompt;
  if (!promptEvent || isInstalledState) {
    return 'unavailable';
  }
  deferredPrompt = null;
  updateSnapshot();
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice.outcome === 'accepted') {
      isInstalledState = true;
      updateSnapshot();
      return 'accepted';
    }
    return 'dismissed';
  } catch {
    return 'unavailable';
  }
}

/**
 * Resets module-level PWA install prompt state in unit tests.
 */
export function resetPwaInstallPromptForTests(): void {
  deferredPrompt = null;
  isInstalledState = detectStandaloneDisplayMode();
  updateSnapshot();
}

/**
 * Exposes the deferred browser PWA install prompt captured at module load without adding UI bloat.
 */
export function usePwaInstallPrompt(): PwaInstallPromptState {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return useMemo(
    () => ({
      canInstall: snapshot.canInstall,
      isInstalled: snapshot.isInstalled,
      promptInstall,
    }),
    [snapshot.canInstall, snapshot.isInstalled],
  );
}
