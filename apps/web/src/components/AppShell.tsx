import type { NotificationItem } from '@cedar/api-client';
import type { SupportedLocale } from '@cedar/i18n';
import { cn } from '@cedar/ui';
import {
  Bell,
  Calendar,
  Grip,
  Home,
  ListChecks,
  PanelLeft,
  RefreshCw,
  Search,
  Settings,
} from 'lucide-react';
import * as m from 'motion/react-m';
import {
  type ReactNode,
  Suspense,
  createContext,
  lazy,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useOptionalAuthState } from '../lib/auth-context';
import {
  LIVE_HINT_EVENT_NAME,
  type SyncSnapshot,
  useOptionalClients,
  useSyncEngine,
  useSyncSnapshot,
} from '../lib/clients';
import { appEnv } from '../lib/env';
import { useI18n } from '../lib/i18n';
import {
  type OfflineEntityDomain,
  type OfflineEntityQueueSnapshot,
  hasPendingOfflineEntityMutations,
  useOfflineEntityQueueSnapshot,
} from '../lib/offline-entity-queue-meta';
import { type AppRoute, Link } from '../lib/router';
import { useNavStyle } from '../lib/theme';
import { CedarMark } from './CedarMark';
import type { NotificationsRemoteSnapshot } from './NotificationsPopover';
import { MORPH_SURFACE_TRANSITION } from './morph-motion';
import './AppShell.css';

const loadCommandPalette = () =>
  import('./CommandPalette').then((module) => ({ default: module.CommandPalette }));
const loadOptionsMenu = () =>
  import('./OptionsMenu').then((module) => ({ default: module.OptionsMenu }));
const loadAppearancePopover = () =>
  import('./AppearancePopover').then((module) => ({ default: module.AppearancePopover }));
const loadNotificationsPopover = () =>
  import('./NotificationsPopover').then((module) => ({ default: module.NotificationsPopover }));
const loadKeyboardShortcutsModal = () =>
  import('./KeyboardShortcutsModal').then((module) => ({
    default: module.KeyboardShortcutsModal,
  }));

const LazyCommandPalette = lazy(loadCommandPalette);
const LazyOptionsMenu = lazy(loadOptionsMenu);
const LazyAppearancePopover = lazy(loadAppearancePopover);
const LazyNotificationsPopover = lazy(loadNotificationsPopover);
const LazyKeyboardShortcutsModal = lazy(loadKeyboardShortcutsModal);

function prewarmCommandPalette(): void {
  void loadCommandPalette();
}

function prewarmOptionsMenu(): void {
  void loadOptionsMenu();
}

function prewarmAppearancePopover(): void {
  void loadAppearancePopover();
}

function prewarmNotificationsPopover(): void {
  void loadNotificationsPopover();
}

function prewarmKeyboardShortcutsModal(): void {
  void loadKeyboardShortcutsModal();
}

const DESKTOP_MEDIA_QUERY = '(min-width: 768px)';
const NOTIFICATIONS_LIST_LIMIT = 20;
const GUEST_IN_MIND_STORAGE_KEY = 'cedar-workspace-inmind-v1:local';
const GUEST_IN_MIND_SYNC_EVENT = 'cedar-workspace-inmind-updated';

function readGuestInMindUnreadCount(): number {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return 0;
    }
    const raw = window.localStorage.getItem(GUEST_IN_MIND_STORAGE_KEY);
    if (!raw) {
      return 0;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return 0;
    }
    let count = 0;
    for (const entry of parsed) {
      if (typeof entry !== 'object' || entry === null) {
        continue;
      }
      const record = entry as Record<string, unknown>;
      const title = typeof record.title === 'string' ? record.title.trim() : '';
      if (title.length === 0) {
        continue;
      }
      const status = typeof record.status === 'string' ? record.status : 'active';
      if (status === 'proposed' || status === 'active') {
        count += 1;
      }
    }
    return count;
  } catch {
    return 0;
  }
}

interface NotificationsBadgeContextValue {
  readonly unreadCount: number;
  readonly remoteSnapshot: NotificationsRemoteSnapshot | null;
  readonly syncUnreadCount: (count: number) => void;
}

const NotificationsBadgeContext = createContext<NotificationsBadgeContextValue>({
  unreadCount: 0,
  remoteSnapshot: null,
  syncUnreadCount: () => undefined,
});

function NotificationsBadgeProvider({ children }: { readonly children: ReactNode }): ReactNode {
  const auth = useOptionalAuthState();
  const clients = useOptionalClients();

  const isAuthLoading = auth?.status === 'loading';
  const isRemoteMode = Boolean(auth?.status === 'authenticated' && clients?.apiClient);
  const apiClient = isRemoteMode ? (clients?.apiClient ?? null) : null;

  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [remoteSnapshot, setRemoteSnapshot] = useState<NotificationsRemoteSnapshot | null>(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchRemoteNotifications = useCallback(async () => {
    if (!apiClient) {
      return;
    }
    const seq = ++requestSeqRef.current;
    try {
      const response = await apiClient.notifications.list({ limit: NOTIFICATIONS_LIST_LIMIT });
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      const visible: readonly NotificationItem[] = response.items.filter(
        (entry) => entry.dismissedAt === null,
      );
      setRemoteSnapshot({ items: visible, unreadCount: response.unreadCount });
      setUnreadCount(response.unreadCount);
    } catch {
      // Quietly degrade when offline or notifications endpoint is unavailable.
    }
  }, [apiClient]);

  useEffect(() => {
    if (isAuthLoading) {
      setUnreadCount(0);
      return;
    }

    if (isRemoteMode && apiClient) {
      void fetchRemoteNotifications();
      return;
    }

    requestSeqRef.current += 1;
    setRemoteSnapshot(null);
    setUnreadCount(readGuestInMindUnreadCount());
  }, [apiClient, fetchRemoteNotifications, isAuthLoading, isRemoteMode]);

  useEffect(() => {
    if (typeof window === 'undefined' || isAuthLoading) {
      return undefined;
    }

    if (isRemoteMode && apiClient) {
      const handleLiveHint = (event: Event): void => {
        const detail = (event as CustomEvent<Record<string, unknown> | undefined>).detail;
        if (detail && detail.type === 'NOTIFICATION') {
          void fetchRemoteNotifications();
        }
      };
      window.addEventListener(LIVE_HINT_EVENT_NAME, handleLiveHint);
      return () => {
        window.removeEventListener(LIVE_HINT_EVENT_NAME, handleLiveHint);
      };
    }

    const syncGuestCount = (): void => {
      setUnreadCount(readGuestInMindUnreadCount());
    };
    const handleStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === GUEST_IN_MIND_STORAGE_KEY) {
        syncGuestCount();
      }
    };
    window.addEventListener(GUEST_IN_MIND_SYNC_EVENT, syncGuestCount);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(GUEST_IN_MIND_SYNC_EVENT, syncGuestCount);
      window.removeEventListener('storage', handleStorage);
    };
  }, [apiClient, fetchRemoteNotifications, isAuthLoading, isRemoteMode]);

  const syncUnreadCount = useCallback((nextCount: number) => {
    setUnreadCount(nextCount);
  }, []);

  const value = useMemo<NotificationsBadgeContextValue>(
    () => ({ unreadCount, remoteSnapshot, syncUnreadCount }),
    [remoteSnapshot, syncUnreadCount, unreadCount],
  );

  return (
    <NotificationsBadgeContext.Provider value={value}>
      {children}
    </NotificationsBadgeContext.Provider>
  );
}

interface ShellNotificationsControlProps {
  readonly open: boolean;
  readonly mounted: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly side: 'top' | 'bottom';
  readonly align: 'start' | 'end';
  readonly sideOffset: number;
  readonly iconSize?: number;
  readonly triggerClassName?: string;
}

function ShellNotificationsControl({
  open,
  mounted,
  onOpenChange,
  side,
  align,
  sideOffset,
  iconSize = 16,
  triggerClassName,
}: ShellNotificationsControlProps): ReactNode {
  const { locale } = useI18n();
  const { unreadCount, remoteSnapshot, syncUnreadCount } = useContext(NotificationsBadgeContext);
  const unreadHintId = useId();
  const copy = SHELL_COPY[locale];

  const triggerButton = (
    <>
      <button
        type="button"
        className={cn('cedar-notifications-trigger', triggerClassName)}
        aria-label={copy.notificationsLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-describedby={unreadCount > 0 ? unreadHintId : undefined}
        data-has-unread={unreadCount > 0 ? 'true' : undefined}
        data-unread-count={unreadCount}
        data-state={open ? 'open' : 'closed'}
        onPointerEnter={prewarmNotificationsPopover}
        onFocus={prewarmNotificationsPopover}
        onClick={() => onOpenChange(!open)}
      >
        <span className="cedar-notifications-trigger__icon" aria-hidden="true">
          <Bell size={iconSize} strokeWidth={1.5} aria-hidden="true" />
        </span>
        {unreadCount > 0 ? (
          <span
            className="cedar-notifications-trigger__dot"
            data-testid="notifications-unread-dot"
            aria-hidden="true"
          />
        ) : null}
      </button>
      {unreadCount > 0 ? (
        <span id={unreadHintId} className="sr-only">
          {copy.notificationsUnreadLabel(unreadCount)}
        </span>
      ) : null}
    </>
  );

  if (!mounted) {
    return triggerButton;
  }

  return (
    <Suspense fallback={triggerButton}>
      <LazyNotificationsPopover
        open={open}
        onOpenChange={onOpenChange}
        side={side}
        align={align}
        sideOffset={sideOffset}
        iconSize={iconSize}
        triggerClassName={triggerClassName}
        initialRemoteSnapshot={remoteSnapshot}
        onUnreadCountChange={syncUnreadCount}
      />
    </Suspense>
  );
}

function useGlobalCommandPaletteShortcut(onToggle: () => void): void {
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.shiftKey) {
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onToggle();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onToggle]);
}

function isEditableElement(target: EventTarget | Element | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  if (target.getAttribute('role') === 'textbox') {
    return true;
  }
  return Boolean(
    target.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]',
    ),
  );
}

function hasOpenDialog(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  return Boolean(document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]'));
}

function useGlobalShortcutsModalShortcut(isShortcutsOpen: boolean, onToggle: () => void): void {
  const isShortcutsOpenRef = useRef(isShortcutsOpen);
  isShortcutsOpenRef.current = isShortcutsOpen;
  const onToggleRef = useRef(onToggle);
  onToggleRef.current = onToggle;

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      if (event.key !== '?') {
        return;
      }
      if (
        isEditableElement(event.target) ||
        isEditableElement(typeof document !== 'undefined' ? document.activeElement : null)
      ) {
        return;
      }
      if (!isShortcutsOpenRef.current && hasOpenDialog()) {
        return;
      }
      event.preventDefault();
      onToggleRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);
}

function detectApplePlatform(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const source = navigator.platform || navigator.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(source);
}

interface PrimaryNavItem {
  readonly to: AppRoute;
  readonly labelKey: 'nav.notes' | 'nav.tasks' | 'nav.calendar' | 'nav.settings';
  readonly icon: typeof Home;
}

const PRIMARY_NAV_ITEMS: readonly PrimaryNavItem[] = [
  { to: '/notes', labelKey: 'nav.notes', icon: Home },
  { to: '/tasks', labelKey: 'nav.tasks', icon: ListChecks },
  { to: '/calendar', labelKey: 'nav.calendar', icon: Calendar },
  { to: '/settings', labelKey: 'nav.settings', icon: Settings },
] as const;

/**
 * One shared layoutId per trigger: the Opciones button, its menu, and the
 * Apariencia panel are the same "surface" morphing between three shapes.
 */
const DESKTOP_OPTIONS_MORPH_ID = 'cedar-options-morph-desktop';
const MOBILE_OPTIONS_MORPH_ID = 'cedar-options-morph-mobile';
const DESKTOP_OPTIONS_TITLE_MORPH_ID = 'cedar-options-title-desktop';

type SyncTone = 'saved' | 'syncing' | 'offline' | 'warning' | 'danger';
type OverlayViewportSide = 'desktop' | 'mobile';
type ActiveOverlay =
  | null
  | 'desktop-options'
  | 'desktop-appearance'
  | 'desktop-notifications'
  | 'mobile-options'
  | 'mobile-appearance'
  | 'mobile-notifications';

interface SyncPresentation {
  readonly label: string;
  readonly tone: SyncTone;
  readonly pendingCount: number;
  readonly failedCount: number;
}

interface ShellCopy {
  readonly skipToContent: string;
  readonly primaryNavLabel: string;
  readonly bottomNavLabel: string;
  readonly optionsLabel: string;
  readonly toggleSidebar: string;
  readonly searchBase: string;
  readonly notificationsLabel: string;
  readonly notificationsUnreadLabel: (count: number) => string;
  readonly syncing: string;
  readonly pending: string;
  readonly syncError: string;
  readonly retrySyncAction: string;
  readonly syncRecoveryTitle: (count: number) => string;
  readonly syncRecoveryFallback: string;
  readonly syncRecoveryRetry: string;
  readonly syncRecoveryDiscard: string;
  readonly syncRecoveryOpenLabel: string;
}

const SHELL_COPY: Readonly<Record<SupportedLocale, ShellCopy>> = {
  es: {
    skipToContent: 'Saltar al contenido',
    primaryNavLabel: 'Navegación principal',
    bottomNavLabel: 'Navegación inferior',
    optionsLabel: 'Opciones',
    toggleSidebar: 'Alternar barra lateral',
    searchBase: 'Buscar',
    notificationsLabel: 'Notificaciones',
    notificationsUnreadLabel: (count) => (count === 1 ? '1 sin leer' : `${count} sin leer`),
    syncing: 'Sincronizando',
    pending: 'Pendiente',
    syncError: 'Error al sincronizar',
    retrySyncAction: 'Reintentar sincronización',
    syncRecoveryTitle: (count) =>
      count === 1 ? '1 cambio sin sincronizar' : `${count} cambios sin sincronizar`,
    syncRecoveryFallback: 'Algunos cambios locales no se pudieron guardar en el servidor.',
    syncRecoveryRetry: 'Reintentar',
    syncRecoveryDiscard: 'Descartar cambios',
    syncRecoveryOpenLabel: 'Ver opciones de recuperación',
  },
  en: {
    skipToContent: 'Skip to content',
    primaryNavLabel: 'Primary navigation',
    bottomNavLabel: 'Bottom navigation',
    optionsLabel: 'Options',
    toggleSidebar: 'Toggle sidebar',
    searchBase: 'Search',
    notificationsLabel: 'Notifications',
    notificationsUnreadLabel: (count) => (count === 1 ? '1 unread' : `${count} unread`),
    syncing: 'Syncing',
    pending: 'Pending',
    syncError: 'Sync error',
    retrySyncAction: 'Retry sync',
    syncRecoveryTitle: (count) => (count === 1 ? '1 unsynced change' : `${count} unsynced changes`),
    syncRecoveryFallback: 'Some local changes could not be saved to the server.',
    syncRecoveryRetry: 'Retry',
    syncRecoveryDiscard: 'Discard changes',
    syncRecoveryOpenLabel: 'Open sync recovery options',
  },
};

const OFFLINE_ENTITY_DOMAINS: readonly OfflineEntityDomain[] = ['task', 'event', 'in_mind'];

function resolveSyncPresentation(
  snapshot: SyncSnapshot,
  offlineQueue: OfflineEntityQueueSnapshot,
  copy: ShellCopy,
  savedLabel: string,
  offlineLabel: string,
): SyncPresentation {
  const pendingCount =
    snapshot.pendingMutationsCount + snapshot.pendingAttachmentsCount + offlineQueue.pendingCount;
  const failedCount = (snapshot.failedMutationsCount ?? 0) + offlineQueue.failedCount;

  if (snapshot.state === 'syncing') {
    return { label: copy.syncing, tone: 'syncing', pendingCount, failedCount };
  }
  if (snapshot.state === 'offline') {
    return { label: offlineLabel, tone: 'offline', pendingCount, failedCount };
  }
  if (failedCount > 0 || snapshot.state === 'error' || snapshot.state === 'quota_blocked') {
    return {
      label: copy.syncError,
      tone: 'danger',
      pendingCount: failedCount > 0 ? failedCount : pendingCount,
      failedCount,
    };
  }
  if (pendingCount > 0) {
    return { label: copy.pending, tone: 'warning', pendingCount, failedCount: 0 };
  }
  return { label: savedLabel, tone: 'saved', pendingCount: 0, failedCount: 0 };
}

export interface AppShellProps {
  readonly children?: ReactNode;
  readonly appName?: string;
  readonly className?: string;
}

function SyncStatusControl(): ReactNode {
  const { locale, t } = useI18n();
  const auth = useOptionalAuthState();
  const clients = useOptionalClients();
  const syncEngine = useSyncEngine();
  const syncSnapshot = useSyncSnapshot();
  const userId = auth?.user?.id ?? null;
  const apiClient = clients?.apiClient ?? null;
  const offlineQueue = useOfflineEntityQueueSnapshot(userId);

  const [isRetryingSync, setIsRetryingSync] = useState(false);
  const [isDiscardingSync, setIsDiscardingSync] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);

  const recoveryDialogId = useId();
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const recoveryRef = useRef<HTMLDialogElement | null>(null);
  const retryBtnRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const isBusyRef = useRef(false);

  const copy = SHELL_COPY[locale];

  const syncPresentation = useMemo(
    () =>
      resolveSyncPresentation(
        syncSnapshot,
        offlineQueue,
        copy,
        t('notes.syncSaved'),
        t('notes.syncOffline'),
      ),
    [syncSnapshot, offlineQueue, copy, t],
  );

  const hasFailedMutations = syncPresentation.failedCount > 0;
  const isBusy = isRetryingSync || isDiscardingSync;
  isBusyRef.current = isBusy;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!hasFailedMutations && recoveryOpen) {
      const activeInsideRecovery =
        typeof document !== 'undefined' &&
        document.activeElement instanceof Node &&
        Boolean(recoveryRef.current?.contains(document.activeElement));
      setRecoveryOpen(false);
      if (activeInsideRecovery) {
        pillRef.current?.focus({ preventScroll: true });
      }
    }
  }, [hasFailedMutations, recoveryOpen]);

  useEffect(() => {
    if (!recoveryOpen || !hasFailedMutations || typeof document === 'undefined') {
      return undefined;
    }

    retryBtnRef.current?.focus({ preventScroll: true });

    const recoveryEl = recoveryRef.current;
    const pillEl = pillRef.current;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        (recoveryRef.current?.contains(target) || pillRef.current?.contains(target))
      ) {
        return;
      }
      setRecoveryOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        setRecoveryOpen(false);
        pillRef.current?.focus({ preventScroll: true });
      }
    };

    const handleFocusOut = (event: FocusEvent) => {
      if (isBusyRef.current) {
        return;
      }
      const nextTarget = event.relatedTarget;
      if (
        nextTarget instanceof Node &&
        (recoveryRef.current?.contains(nextTarget) || pillRef.current?.contains(nextTarget))
      ) {
        return;
      }
      if (nextTarget instanceof Node) {
        setRecoveryOpen(false);
        return;
      }
      queueMicrotask(() => {
        if (!mountedRef.current || isBusyRef.current) {
          return;
        }
        const active = document.activeElement;
        if (
          active instanceof Node &&
          (recoveryRef.current?.contains(active) || pillRef.current?.contains(active))
        ) {
          return;
        }
        setRecoveryOpen(false);
      });
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    recoveryEl?.addEventListener('focusout', handleFocusOut);
    pillEl?.addEventListener('focusout', handleFocusOut);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      recoveryEl?.removeEventListener('focusout', handleFocusOut);
      pillEl?.removeEventListener('focusout', handleFocusOut);
    };
  }, [hasFailedMutations, recoveryOpen]);

  const handleSyncPillClick = useCallback(() => {
    if (hasFailedMutations) {
      setRecoveryOpen((open) => !open);
      return;
    }
    if (isBusy) {
      return;
    }
    isBusyRef.current = true;
    setIsRetryingSync(true);

    const tasks: Promise<unknown>[] = [
      (syncSnapshot.state === 'quota_blocked'
        ? syncEngine.retryQuotaBlocked()
        : syncEngine.syncNow()
      ).catch(() => undefined),
    ];

    if (userId && apiClient && offlineQueue.pendingCount > 0) {
      tasks.push(
        import('../lib/offline-entity-queue')
          .then(({ replayOfflineEntityQueue }) => {
            const pendingDomains = OFFLINE_ENTITY_DOMAINS.filter((domain) =>
              hasPendingOfflineEntityMutations(userId, domain),
            );
            return Promise.allSettled(
              pendingDomains.map((domain) =>
                replayOfflineEntityQueue({ userId, domain, apiClient }),
              ),
            );
          })
          .catch(() => undefined),
      );
    }

    void Promise.all(tasks).finally(() => {
      isBusyRef.current = false;
      if (mountedRef.current) {
        setIsRetryingSync(false);
      }
    });
  }, [
    apiClient,
    hasFailedMutations,
    isBusy,
    offlineQueue.pendingCount,
    syncEngine,
    syncSnapshot.state,
    userId,
  ]);

  const handleRetryFailedMutations = useCallback(() => {
    if (isBusy) {
      return;
    }
    isBusyRef.current = true;
    setIsRetryingSync(true);

    const tasks: Promise<unknown>[] = [];
    const hasEngineFailures = (syncSnapshot.failedMutationsCount ?? 0) > 0;
    const hasQueueFailures = Boolean(userId && offlineQueue.failedCount > 0);

    if (hasEngineFailures || !hasQueueFailures) {
      tasks.push(syncEngine.retryFailedMutations().catch(() => undefined));
    }

    if (hasQueueFailures && userId) {
      tasks.push(
        import('../lib/offline-entity-queue')
          .then(({ retryFailedOfflineEntityMutations }) =>
            retryFailedOfflineEntityMutations(userId, apiClient ?? undefined),
          )
          .catch(() => undefined),
      );
    }

    void Promise.all(tasks).finally(() => {
      isBusyRef.current = false;
      if (mountedRef.current) {
        setIsRetryingSync(false);
        setRecoveryOpen(false);
        pillRef.current?.focus({ preventScroll: true });
      }
    });
  }, [
    apiClient,
    isBusy,
    offlineQueue.failedCount,
    syncEngine,
    syncSnapshot.failedMutationsCount,
    userId,
  ]);

  const handleDiscardFailedMutations = useCallback(() => {
    if (isBusy) {
      return;
    }
    isBusyRef.current = true;
    setIsDiscardingSync(true);

    const tasks: Promise<unknown>[] = [];
    const hasEngineFailures = (syncSnapshot.failedMutationsCount ?? 0) > 0;
    const hasQueueFailures = Boolean(userId && offlineQueue.failedCount > 0);

    if (hasEngineFailures || !hasQueueFailures) {
      tasks.push(syncEngine.discardFailedMutations().catch(() => undefined));
    }

    if (hasQueueFailures && userId) {
      tasks.push(
        import('../lib/offline-entity-queue')
          .then(({ discardFailedOfflineEntityMutations }) => {
            discardFailedOfflineEntityMutations(userId);
          })
          .catch(() => undefined),
      );
    }

    void Promise.all(tasks).finally(() => {
      isBusyRef.current = false;
      if (mountedRef.current) {
        setIsDiscardingSync(false);
        setRecoveryOpen(false);
        pillRef.current?.focus({ preventScroll: true });
      }
    });
  }, [isBusy, offlineQueue.failedCount, syncEngine, syncSnapshot.failedMutationsCount, userId]);

  const syncActionHint = hasFailedMutations ? copy.syncRecoveryOpenLabel : copy.retrySyncAction;
  const syncAriaLabel =
    syncPresentation.pendingCount > 0
      ? `${syncPresentation.label} (${syncPresentation.pendingCount}) · ${syncActionHint}`
      : `${syncPresentation.label} · ${syncActionHint}`;
  const recoveryErrorDetail =
    syncSnapshot.lastErrorMessage?.trim() ||
    offlineQueue.lastError?.trim() ||
    copy.syncRecoveryFallback;

  return (
    <>
      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {syncPresentation.pendingCount > 0
          ? `${syncPresentation.label} (${syncPresentation.pendingCount})`
          : syncPresentation.label}
      </output>

      <button
        ref={pillRef}
        type="button"
        className="cedar-shell__sync-pill"
        aria-label={syncAriaLabel}
        aria-haspopup={hasFailedMutations ? 'dialog' : undefined}
        aria-expanded={hasFailedMutations ? recoveryOpen : undefined}
        aria-controls={hasFailedMutations && recoveryOpen ? recoveryDialogId : undefined}
        onClick={handleSyncPillClick}
        data-sync-state={syncSnapshot.state}
        data-sync-tone={syncPresentation.tone}
        data-failed-count={hasFailedMutations ? syncPresentation.failedCount : undefined}
      >
        <span
          className="cedar-shell__sync-dot"
          data-sync-tone={syncPresentation.tone}
          aria-hidden="true"
        />
        <span className="cedar-shell__sync-text">{syncPresentation.label}</span>
        {syncPresentation.pendingCount > 0 ? (
          <span className="cedar-shell__sync-count cedar-tabular">
            {syncPresentation.pendingCount}
          </span>
        ) : null}
        {syncPresentation.tone === 'danger' || syncPresentation.tone === 'offline' ? (
          <RefreshCw size={11} strokeWidth={1.5} aria-hidden="true" />
        ) : null}
      </button>

      {hasFailedMutations && recoveryOpen ? (
        <dialog
          id={recoveryDialogId}
          ref={recoveryRef}
          open
          aria-modal="false"
          aria-label={copy.syncRecoveryTitle(syncPresentation.failedCount)}
          className="cedar-shell__sync-recovery"
        >
          <p className="cedar-shell__sync-recovery-title">
            {copy.syncRecoveryTitle(syncPresentation.failedCount)}
          </p>
          <p className="cedar-shell__sync-recovery-detail">{recoveryErrorDetail}</p>
          <div className="cedar-shell__sync-recovery-actions">
            <button
              ref={retryBtnRef}
              type="button"
              className="cedar-shell__sync-recovery-btn cedar-shell__sync-recovery-btn--primary cedar-pressable"
              disabled={isBusy}
              onClick={handleRetryFailedMutations}
            >
              {copy.syncRecoveryRetry}
            </button>
            <button
              type="button"
              className="cedar-shell__sync-recovery-btn cedar-shell__sync-recovery-btn--danger cedar-pressable"
              disabled={isBusy}
              onClick={handleDiscardFailedMutations}
            >
              {copy.syncRecoveryDiscard}
            </button>
          </div>
        </dialog>
      ) : null}
    </>
  );
}

export function AppShell({ children, appName, className }: AppShellProps): ReactNode {
  const resolvedAppName = appName?.trim() || appEnv.appName;
  const { locale, t } = useI18n();
  const navStyle = useNavStyle();

  const [activeOverlay, setActiveOverlay] = useState<ActiveOverlay>(null);
  const [overlayHostSide, setOverlayHostSide] = useState<OverlayViewportSide | null>(null);
  const [optionsMounted, setOptionsMounted] = useState(false);
  const [appearanceMounted, setAppearanceMounted] = useState(false);
  const [notificationsMounted, setNotificationsMounted] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMounted, setPaletteMounted] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcutsMounted, setShortcutsMounted] = useState(false);

  const desktopOptionsAnchorRef = useRef<HTMLDivElement | null>(null);
  const mobileOptionsAnchorRef = useRef<HTMLDivElement | null>(null);

  // When viewport crosses the 768px desktop/mobile breakpoint, dismiss & unmount inactive overlays.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mediaQuery = window.matchMedia(DESKTOP_MEDIA_QUERY);
    if (typeof mediaQuery.addEventListener !== 'function') {
      return undefined;
    }
    const handleViewportChange = () => {
      setActiveOverlay(null);
      setOverlayHostSide(null);
    };
    mediaQuery.addEventListener('change', handleViewportChange);
    return () => {
      mediaQuery.removeEventListener('change', handleViewportChange);
    };
  }, []);

  const isEditorial = navStyle === 'editorial';
  const isCompactRail = navStyle === 'compact';

  const openPalette = useCallback(() => {
    setActiveOverlay(null);
    setShortcutsOpen(false);
    setPaletteMounted(true);
    setPaletteOpen(true);
    prewarmKeyboardShortcutsModal();
  }, []);

  const togglePalette = useCallback(() => {
    setActiveOverlay(null);
    setShortcutsOpen(false);
    setPaletteMounted(true);
    setPaletteOpen((open) => !open);
  }, []);

  const openShortcuts = useCallback(() => {
    setActiveOverlay(null);
    setPaletteOpen(false);
    setShortcutsMounted(true);
    setShortcutsOpen(true);
  }, []);

  const toggleShortcuts = useCallback(() => {
    setActiveOverlay(null);
    setPaletteOpen(false);
    setShortcutsMounted(true);
    setShortcutsOpen((open) => !open);
  }, []);

  useGlobalCommandPaletteShortcut(togglePalette);
  useGlobalShortcutsModalShortcut(shortcutsOpen, toggleShortcuts);

  const copy = SHELL_COPY[locale];
  const searchShortcut = detectApplePlatform() ? '⌘K' : 'Ctrl+K';
  const searchLabel = `${copy.searchBase} · ${searchShortcut}`;

  const handleDesktopOptionsChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setOverlayHostSide('desktop');
      setOptionsMounted(true);
      prewarmAppearancePopover();
      prewarmKeyboardShortcutsModal();
    }
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'desktop-options';
      }
      return current === 'desktop-options' ? null : current;
    });
  }, []);

  const handleDesktopAppearanceChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setOverlayHostSide('desktop');
      setAppearanceMounted(true);
    }
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'desktop-appearance';
      }
      return current === 'desktop-appearance' ? null : current;
    });
  }, []);

  const handleDesktopNotificationsChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setPaletteOpen(false);
      setOverlayHostSide('desktop');
      setNotificationsMounted(true);
    }
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'desktop-notifications';
      }
      return current === 'desktop-notifications' ? null : current;
    });
  }, []);

  const handleMobileOptionsChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setOverlayHostSide('mobile');
      setOptionsMounted(true);
      prewarmAppearancePopover();
      prewarmKeyboardShortcutsModal();
    }
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'mobile-options';
      }
      return current === 'mobile-options' ? null : current;
    });
  }, []);

  const handleMobileAppearanceChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setOverlayHostSide('mobile');
      setAppearanceMounted(true);
    }
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'mobile-appearance';
      }
      return current === 'mobile-appearance' ? null : current;
    });
  }, []);

  const handleMobileNotificationsChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setPaletteOpen(false);
      setOverlayHostSide('mobile');
      setNotificationsMounted(true);
    }
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'mobile-notifications';
      }
      return current === 'mobile-notifications' ? null : current;
    });
  }, []);

  const handleToggleDesktopOptions = useCallback(() => {
    handleDesktopOptionsChange(activeOverlay !== 'desktop-options');
  }, [activeOverlay, handleDesktopOptionsChange]);

  const handleToggleMobileOptions = useCallback(() => {
    handleMobileOptionsChange(activeOverlay !== 'mobile-options');
  }, [activeOverlay, handleMobileOptionsChange]);

  const isDesktopOptionsActive =
    activeOverlay === 'desktop-options' || activeOverlay === 'desktop-appearance';
  const isMobileOptionsActive =
    activeOverlay === 'mobile-options' || activeOverlay === 'mobile-appearance';

  return (
    <NotificationsBadgeProvider>
      <div
        className={cn('cedar-shell', className)}
        data-nav-style={navStyle}
        data-sidebar-collapsed={isEditorial && sidebarCollapsed ? 'true' : undefined}
      >
        <a href="#main-content" className="cedar-shell__skip-link">
          {copy.skipToContent}
        </a>

        {/* ── Desktop Sidebar / Floating Orb Rail (>= 768px) ─────── */}
        <aside
          className="cedar-shell__rail"
          data-nav-style={navStyle}
          aria-label={copy.primaryNavLabel}
        >
          {isEditorial ? (
            <div className="cedar-shell__rail-top">
              <div className="cedar-shell__rail-utility">
                <button
                  type="button"
                  className="cedar-shell__collapse-btn"
                  aria-label={copy.toggleSidebar}
                  aria-expanded={!sidebarCollapsed}
                  data-tooltip={sidebarCollapsed ? copy.toggleSidebar : undefined}
                  onClick={() => setSidebarCollapsed((curr) => !curr)}
                >
                  <PanelLeft size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>

                <Link
                  to="/notes"
                  className="cedar-shell__brand"
                  aria-label={resolvedAppName}
                  data-tooltip={sidebarCollapsed ? resolvedAppName : undefined}
                >
                  <CedarMark size={18} />
                </Link>

                <div className="cedar-shell__utility-actions">
                  <button
                    type="button"
                    className="cedar-shell__search-btn"
                    aria-label={searchLabel}
                    data-tooltip={sidebarCollapsed ? searchLabel : undefined}
                    aria-haspopup="dialog"
                    aria-expanded={paletteOpen}
                    onPointerEnter={prewarmCommandPalette}
                    onFocus={prewarmCommandPalette}
                    onClick={openPalette}
                  >
                    <Search size={16} strokeWidth={1.5} aria-hidden="true" />
                  </button>

                  <ShellNotificationsControl
                    open={activeOverlay === 'desktop-notifications'}
                    mounted={notificationsMounted && overlayHostSide === 'desktop'}
                    onOpenChange={handleDesktopNotificationsChange}
                    side="bottom"
                    align="start"
                    sideOffset={10}
                    triggerClassName="cedar-shell__notifications-btn"
                  />
                </div>
              </div>

              <nav aria-label={copy.primaryNavLabel} className="cedar-shell__nav">
                {PRIMARY_NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const label = t(item.labelKey);
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      aria-label={label}
                      data-tooltip={sidebarCollapsed ? label : undefined}
                      className="cedar-shell__nav-link"
                    >
                      <span className="cedar-shell__nav-icon" aria-hidden="true">
                        <Icon size={18} strokeWidth={1.65} />
                      </span>
                      <span
                        className="cedar-shell__nav-label"
                        data-label={label}
                        aria-hidden={sidebarCollapsed ? true : undefined}
                      >
                        {label}
                      </span>
                    </Link>
                  );
                })}
              </nav>
            </div>
          ) : (
            /* ── Floating Orb Icon Rail ("tasks" default & "compact") ── */
            <div className="cedar-shell__orb-top">
              <Link
                to="/notes"
                className="cedar-shell__orb-brand cedar-morph-pill cedar-pressable"
                aria-label={resolvedAppName}
                data-tooltip={resolvedAppName}
              >
                <CedarMark size={isCompactRail ? 18 : 22} />
              </Link>

              <nav aria-label={copy.primaryNavLabel} className="cedar-shell__orb-nav">
                {PRIMARY_NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const label = t(item.labelKey);
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      aria-label={label}
                      data-tooltip={label}
                      className="cedar-shell__orb-link cedar-morph-pill cedar-pressable"
                    >
                      <span className="cedar-shell__orb-icon" aria-hidden="true">
                        <Icon size={isCompactRail ? 18 : 20} strokeWidth={1.65} />
                      </span>
                      <span className="sr-only">{label}</span>
                    </Link>
                  );
                })}
              </nav>
            </div>
          )}

          {/* Single persistent footer mount so switching navStyle or collapsing editorial rail never remounts overlays */}
          <div className={isEditorial ? 'cedar-shell__rail-footer' : 'cedar-shell__orb-footer'}>
            {!isEditorial ? (
              <div className="cedar-shell__utility-actions cedar-shell__utility-actions--orb">
                <button
                  type="button"
                  className="cedar-shell__orb-utility cedar-morph-pill cedar-pressable"
                  aria-label={searchLabel}
                  data-tooltip={searchLabel}
                  aria-haspopup="dialog"
                  aria-expanded={paletteOpen}
                  onPointerEnter={prewarmCommandPalette}
                  onFocus={prewarmCommandPalette}
                  onClick={openPalette}
                >
                  <Search size={17} strokeWidth={1.65} aria-hidden="true" />
                </button>

                <ShellNotificationsControl
                  open={activeOverlay === 'desktop-notifications'}
                  mounted={notificationsMounted && overlayHostSide === 'desktop'}
                  onOpenChange={handleDesktopNotificationsChange}
                  side="top"
                  align="start"
                  sideOffset={12}
                  iconSize={17}
                  triggerClassName="cedar-shell__orb-utility cedar-shell__orb-notifications cedar-morph-pill cedar-pressable"
                />
              </div>
            ) : null}

            <div ref={desktopOptionsAnchorRef} className="cedar-shell__options-anchor">
              {isEditorial ? (
                <button
                  type="button"
                  className="cedar-shell__options-btn"
                  aria-label={copy.optionsLabel}
                  aria-haspopup="menu"
                  aria-expanded={activeOverlay === 'desktop-options'}
                  data-tooltip={sidebarCollapsed ? copy.optionsLabel : undefined}
                  data-active={isDesktopOptionsActive ? 'true' : undefined}
                  onPointerEnter={prewarmOptionsMenu}
                  onFocus={prewarmOptionsMenu}
                  onClick={handleToggleDesktopOptions}
                >
                  {isDesktopOptionsActive ? null : (
                    <m.span
                      layoutId={DESKTOP_OPTIONS_MORPH_ID}
                      aria-hidden="true"
                      className="cedar-morph-ghost"
                      style={{ borderRadius: 10 }}
                      transition={MORPH_SURFACE_TRANSITION}
                    />
                  )}
                  <span className="cedar-shell__options-icon" aria-hidden="true">
                    <Grip size={17} strokeWidth={1.65} />
                  </span>
                  {isDesktopOptionsActive || sidebarCollapsed ? (
                    <span
                      className="cedar-shell__options-label"
                      style={isDesktopOptionsActive ? { visibility: 'hidden' } : undefined}
                      aria-hidden={sidebarCollapsed ? true : undefined}
                    >
                      {copy.optionsLabel}
                    </span>
                  ) : (
                    <m.span
                      layoutId={DESKTOP_OPTIONS_TITLE_MORPH_ID}
                      className="cedar-shell__options-label"
                      transition={MORPH_SURFACE_TRANSITION}
                    >
                      {copy.optionsLabel}
                    </m.span>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  className="cedar-shell__orb-options cedar-morph-pill cedar-pressable"
                  aria-label={copy.optionsLabel}
                  aria-haspopup="menu"
                  aria-expanded={activeOverlay === 'desktop-options'}
                  data-tooltip={copy.optionsLabel}
                  data-active={isDesktopOptionsActive ? 'true' : undefined}
                  onPointerEnter={prewarmOptionsMenu}
                  onFocus={prewarmOptionsMenu}
                  onClick={handleToggleDesktopOptions}
                >
                  {isDesktopOptionsActive ? null : (
                    <m.span
                      layoutId={DESKTOP_OPTIONS_MORPH_ID}
                      aria-hidden="true"
                      className="cedar-morph-ghost"
                      style={{ borderRadius: isCompactRail ? 22 : 28 }}
                      transition={MORPH_SURFACE_TRANSITION}
                    />
                  )}
                  <Grip size={isCompactRail ? 18 : 20} strokeWidth={1.65} aria-hidden="true" />
                </button>
              )}
            </div>

            {overlayHostSide === 'desktop' && optionsMounted ? (
              <Suspense fallback={null}>
                <LazyOptionsMenu
                  open={activeOverlay === 'desktop-options'}
                  onOpenChange={handleDesktopOptionsChange}
                  anchorRef={desktopOptionsAnchorRef}
                  side="top"
                  align="start"
                  sideOffset={isEditorial ? 10 : 12}
                  overlapTrigger={!isEditorial}
                  morphId={DESKTOP_OPTIONS_MORPH_ID}
                  titleMorphId={
                    isEditorial && !sidebarCollapsed ? DESKTOP_OPTIONS_TITLE_MORPH_ID : undefined
                  }
                  onOpenAppearance={() => handleDesktopAppearanceChange(true)}
                  onOpenShortcuts={openShortcuts}
                />
              </Suspense>
            ) : null}

            {overlayHostSide === 'desktop' && appearanceMounted ? (
              <Suspense fallback={null}>
                <LazyAppearancePopover
                  open={activeOverlay === 'desktop-appearance'}
                  onOpenChange={handleDesktopAppearanceChange}
                  anchorRef={desktopOptionsAnchorRef}
                  side="top"
                  align="start"
                  sideOffset={isEditorial ? 10 : 12}
                  overlapTrigger={!isEditorial}
                  morphId={DESKTOP_OPTIONS_MORPH_ID}
                  onBack={() => handleDesktopOptionsChange(true)}
                />
              </Suspense>
            ) : null}
          </div>
        </aside>

        {/* ── Main content landmark ───────────────────────────────── */}
        <main id="main-content" tabIndex={-1} className="cedar-shell__main">
          {children}
        </main>

        {/* ── Whisper-quiet bottom-right sync status caption ──────── */}
        <SyncStatusControl />

        {/* ── Mobile floating bottom pill dock + options button (< 768px) ── */}
        <div className="cedar-shell__mobile-dock-wrap">
          <nav aria-label={copy.bottomNavLabel} className="cedar-shell__mobile-dock">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const label = t(item.labelKey);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-label={label}
                  className="cedar-shell__dock-link cedar-morph-pill cedar-pressable"
                >
                  <span className="cedar-shell__dock-icon" aria-hidden="true">
                    <Icon size={20} strokeWidth={1.7} aria-hidden="true" />
                  </span>
                  <span className="sr-only">{label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="cedar-shell__mobile-notifications-anchor">
            <ShellNotificationsControl
              open={activeOverlay === 'mobile-notifications'}
              mounted={notificationsMounted && overlayHostSide === 'mobile'}
              onOpenChange={handleMobileNotificationsChange}
              side="top"
              align="end"
              sideOffset={12}
              iconSize={18}
              triggerClassName="cedar-shell__mobile-notifications-btn cedar-morph-pill cedar-pressable"
            />
          </div>

          <div ref={mobileOptionsAnchorRef} className="cedar-shell__mobile-options-anchor">
            <button
              type="button"
              className="cedar-shell__mobile-options-btn cedar-morph-pill cedar-pressable"
              aria-label={copy.optionsLabel}
              aria-haspopup="menu"
              aria-expanded={activeOverlay === 'mobile-options'}
              data-active={isMobileOptionsActive ? 'true' : undefined}
              onPointerEnter={prewarmOptionsMenu}
              onFocus={prewarmOptionsMenu}
              onClick={handleToggleMobileOptions}
            >
              {isMobileOptionsActive ? null : (
                <m.span
                  layoutId={MOBILE_OPTIONS_MORPH_ID}
                  aria-hidden="true"
                  className="cedar-morph-ghost"
                  style={{ borderRadius: 29 }}
                  transition={MORPH_SURFACE_TRANSITION}
                />
              )}
              <Grip size={20} strokeWidth={1.7} aria-hidden="true" />
            </button>
          </div>

          {overlayHostSide === 'mobile' && optionsMounted ? (
            <Suspense fallback={null}>
              <LazyOptionsMenu
                open={activeOverlay === 'mobile-options'}
                onOpenChange={handleMobileOptionsChange}
                anchorRef={mobileOptionsAnchorRef}
                side="top"
                align="end"
                overlapTrigger
                morphId={MOBILE_OPTIONS_MORPH_ID}
                onOpenAppearance={() => handleMobileAppearanceChange(true)}
                onOpenSearch={openPalette}
                onOpenShortcuts={openShortcuts}
              />
            </Suspense>
          ) : null}

          {overlayHostSide === 'mobile' && appearanceMounted ? (
            <Suspense fallback={null}>
              <LazyAppearancePopover
                open={activeOverlay === 'mobile-appearance'}
                onOpenChange={handleMobileAppearanceChange}
                anchorRef={mobileOptionsAnchorRef}
                side="top"
                align="end"
                overlapTrigger
                morphId={MOBILE_OPTIONS_MORPH_ID}
                onBack={() => handleMobileOptionsChange(true)}
              />
            </Suspense>
          ) : null}
        </div>

        {paletteMounted ? (
          <Suspense fallback={null}>
            <LazyCommandPalette
              open={paletteOpen}
              onOpenChange={setPaletteOpen}
              onOpenShortcuts={openShortcuts}
            />
          </Suspense>
        ) : null}

        {shortcutsMounted ? (
          <Suspense fallback={null}>
            <LazyKeyboardShortcutsModal open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
          </Suspense>
        ) : null}
      </div>
    </NotificationsBadgeProvider>
  );
}

export default AppShell;
