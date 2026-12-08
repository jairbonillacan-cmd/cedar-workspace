import type { NotificationItem, NotificationKind } from '@cedar/api-client';
import type { SupportedLocale } from '@cedar/i18n';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger, Skeleton, cn } from '@cedar/ui';
import {
  AlertCircle,
  Bell,
  Calendar,
  Check,
  Clock,
  RefreshCw,
  Sun,
  WifiOff,
  X,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useInMindItems } from '../features/notes/useInMindItems';
import { useOptionalAuthState } from '../lib/auth-context';
import { LIVE_HINT_EVENT_NAME, useOptionalClients } from '../lib/clients';
import { useI18n } from '../lib/i18n';
import { type RouteTarget, matchAppRoute, useOptionalRouter } from '../lib/router';
import './NotificationsPopover.css';

const NOTIFICATIONS_LIST_LIMIT = 20;
const DEFAULT_SNOOZE_DAYS = 3;

interface NotificationsCopy {
  readonly title: string;
  readonly triggerLabel: string;
  readonly listLabel: string;
  readonly unreadCountLabel: (count: number) => string;
  readonly markAllRead: string;
  readonly emptyTitle: string;
  readonly emptyHint: string;
  readonly loadingLabel: string;
  readonly scheduleToday: string;
  readonly snoozeThreeDays: string;
  readonly done: string;
  readonly dismissLabel: (title: string) => string;
  readonly kindInMind: string;
  readonly kindExact: string;
  readonly kindDigest: string;
  readonly kindSystem: string;
  readonly snoozedBadge: string;
  readonly scheduledFeedback: string;
  readonly completedFeedback: string;
  readonly actionError: string;
  readonly loadErrorTitle: string;
  readonly loadErrorHint: string;
  readonly offlineTitle: string;
  readonly offlineHint: string;
  readonly refreshErrorBanner: string;
  readonly offlineBanner: string;
  readonly retry: string;
  readonly justNow: string;
}

const NOTIFICATIONS_COPY: Readonly<Record<SupportedLocale, NotificationsCopy>> = {
  es: {
    title: 'Notificaciones',
    triggerLabel: 'Notificaciones',
    listLabel: 'Bandeja de notificaciones',
    unreadCountLabel: (count) => (count === 1 ? '1 sin leer' : `${count} sin leer`),
    markAllRead: 'Marcar leídas',
    emptyTitle: 'Todo al día',
    emptyHint: 'Tus avisos y recordatorios suaves aparecerán aquí',
    loadingLabel: 'Cargando notificaciones',
    scheduleToday: 'Agendar hoy',
    snoozeThreeDays: 'Posponer 3 días',
    done: 'Listo',
    dismissLabel: (title) => `Descartar ${title}`,
    kindInMind: 'En mente',
    kindExact: 'Recordatorio',
    kindDigest: 'Resumen',
    kindSystem: 'Aviso',
    snoozedBadge: 'Pospuesto',
    scheduledFeedback: 'Agendado para hoy',
    completedFeedback: 'Marcado como listo',
    actionError: 'No se pudo actualizar la notificación. Inténtalo de nuevo.',
    loadErrorTitle: 'No pudimos cargar tus notificaciones',
    loadErrorHint: 'Revisa tu conexión e inténtalo de nuevo',
    offlineTitle: 'Sin conexión',
    offlineHint: 'Reconéctate para ver tus notificaciones recientes',
    refreshErrorBanner: 'No se pudieron actualizar las notificaciones.',
    offlineBanner: 'Sin conexión. Mostrando avisos recientes.',
    retry: 'Reintentar',
    justNow: 'Ahora',
  },
  en: {
    title: 'Notifications',
    triggerLabel: 'Notifications',
    listLabel: 'Notifications inbox',
    unreadCountLabel: (count) => (count === 1 ? '1 unread' : `${count} unread`),
    markAllRead: 'Mark all read',
    emptyTitle: 'All caught up',
    emptyHint: 'Your reminders and gentle check-ins will appear here',
    loadingLabel: 'Loading notifications',
    scheduleToday: 'Schedule today',
    snoozeThreeDays: 'Snooze 3 days',
    done: 'Done',
    dismissLabel: (title) => `Dismiss ${title}`,
    kindInMind: 'In mind',
    kindExact: 'Reminder',
    kindDigest: 'Digest',
    kindSystem: 'Notice',
    snoozedBadge: 'Snoozed',
    scheduledFeedback: 'Scheduled for today',
    completedFeedback: 'Marked as done',
    actionError: 'Could not update notification. Please try again.',
    loadErrorTitle: 'Could not load notifications',
    loadErrorHint: 'Check your connection and try again',
    offlineTitle: 'You are offline',
    offlineHint: 'Reconnect to check your latest notifications',
    refreshErrorBanner: 'Could not refresh notifications.',
    offlineBanner: 'Offline. Showing recent notifications.',
    retry: 'Retry',
    justNow: 'Just now',
  },
};

export interface SafeDeepLinkTarget {
  readonly to: RouteTarget;
  readonly query?: URLSearchParams;
  readonly hash?: string;
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Validates and parses a notification deep link into a safe in-app `RouteTarget`.
 * Rejects protocol-relative URLs, external origins, backslashes, control characters,
 * and unknown paths so untrusted links can never trigger an open redirect.
 */
export function parseSafeDeepLink(deepLink: string | null | undefined): SafeDeepLinkTarget | null {
  if (typeof deepLink !== 'string') {
    return null;
  }
  const trimmed = deepLink.trim();
  if (trimmed.length === 0 || !trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return null;
  }
  if (trimmed.includes('\\') || hasControlCharacters(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'http://cedar.local');
  } catch {
    return null;
  }

  if (parsed.origin !== 'http://cedar.local') {
    return null;
  }

  const normalizedPath =
    parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname;

  let to: RouteTarget | null = null;
  if (matchAppRoute(normalizedPath) !== null) {
    to = normalizedPath as RouteTarget;
  } else if (normalizedPath === '/inbox') {
    to = '/tasks';
    if (!parsed.searchParams.has('view')) {
      parsed.searchParams.set('view', 'in_mind');
    }
  }

  if (to === null) {
    return null;
  }

  const hasQuery = Array.from(parsed.searchParams.keys()).length > 0;
  return {
    to,
    query: hasQuery ? parsed.searchParams : undefined,
    hash: parsed.hash.length > 0 ? parsed.hash : undefined,
  };
}

const relativeTimeFormatters = new Map<string, Intl.RelativeTimeFormat>();
const shortDateFormatters = new Map<string, Intl.DateTimeFormat>();

function formatRelativeTimestamp(
  isoDate: string,
  locale: SupportedLocale,
  justNowLabel: string,
): string {
  const date = new Date(isoDate);
  const timestamp = date.getTime();
  if (Number.isNaN(timestamp)) {
    return '';
  }

  const diffSeconds = Math.round((timestamp - Date.now()) / 1000);
  const absSeconds = Math.abs(diffSeconds);
  if (absSeconds < 60) {
    return justNowLabel;
  }

  const intlLocale = locale === 'en' ? 'en-US' : 'es-MX';
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.RelativeTimeFormat === 'function') {
      let rtf = relativeTimeFormatters.get(intlLocale);
      if (!rtf) {
        rtf = new Intl.RelativeTimeFormat(intlLocale, { numeric: 'auto', style: 'narrow' });
        relativeTimeFormatters.set(intlLocale, rtf);
      }
      if (absSeconds < 3_600) {
        return rtf.format(Math.round(diffSeconds / 60), 'minute');
      }
      if (absSeconds < 86_400) {
        return rtf.format(Math.round(diffSeconds / 3_600), 'hour');
      }
      if (absSeconds < 604_800) {
        return rtf.format(Math.round(diffSeconds / 86_400), 'day');
      }
    }

    let dtf = shortDateFormatters.get(intlLocale);
    if (!dtf) {
      dtf = new Intl.DateTimeFormat(intlLocale, {
        day: 'numeric',
        month: 'short',
      });
      shortDateFormatters.set(intlLocale, dtf);
    }
    return dtf.format(date).replace(/\.$/, '');
  } catch {
    return '';
  }
}

function dispatchSyncHint(
  entityType: 'task' | 'in_mind',
  entityId: string,
  seq: number | undefined,
): void {
  if (typeof window === 'undefined' || typeof CustomEvent !== 'function') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent(LIVE_HINT_EVENT_NAME, {
      detail: {
        type: 'SYNC_HINT',
        seq: typeof seq === 'number' && Number.isFinite(seq) ? seq : 0,
        entityType,
        entityId,
      },
    }),
  );
}

function renderKindIcon(kind: NotificationKind): ReactNode {
  switch (kind) {
    case 'in_mind_nudge':
      return <Clock size={14} strokeWidth={1.5} aria-hidden="true" />;
    case 'exact':
      return <Calendar size={14} strokeWidth={1.5} aria-hidden="true" />;
    case 'daily_digest':
      return <Sun size={14} strokeWidth={1.5} aria-hidden="true" />;
    default:
      return <Bell size={14} strokeWidth={1.5} aria-hidden="true" />;
  }
}

function resolveKindLabel(kind: NotificationKind, copy: NotificationsCopy): string {
  switch (kind) {
    case 'in_mind_nudge':
      return copy.kindInMind;
    case 'exact':
      return copy.kindExact;
    case 'daily_digest':
      return copy.kindDigest;
    default:
      return copy.kindSystem;
  }
}

type ResolvedInMindAction = 'scheduled' | 'completed';

export interface NotificationsInboxItem {
  readonly id: string;
  readonly source: 'remote' | 'guest_in_mind';
  readonly kind: NotificationKind;
  readonly entityId: string | null;
  readonly title: string;
  readonly body: string;
  readonly deepLink: string | null;
  readonly isUnread: boolean;
  readonly isSnoozed: boolean;
  readonly createdAt: string;
  readonly resolvedAction: ResolvedInMindAction | null;
}

export type NotificationsActionError = 'mark_read' | 'mark_all_read' | 'dismiss' | 'in_mind';

export interface NotificationsRemoteSnapshot {
  readonly items: readonly NotificationItem[];
  readonly unreadCount: number;
}

function isNavigatorOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

export interface NotificationsInboxController {
  readonly items: readonly NotificationsInboxItem[];
  readonly unreadCount: number;
  readonly isLoading: boolean;
  readonly isRefreshing: boolean;
  readonly isOffline: boolean;
  readonly isMarkingAllRead: boolean;
  readonly loadError: string | null;
  readonly actionError: NotificationsActionError | null;
  readonly busyIds: ReadonlySet<string>;
  readonly clearActionError: () => void;
  readonly refresh: () => Promise<void>;
  readonly markRead: (item: NotificationsInboxItem) => Promise<void>;
  readonly markAllRead: () => Promise<void>;
  readonly dismiss: (item: NotificationsInboxItem) => Promise<void>;
  readonly scheduleInMindToday: (item: NotificationsInboxItem) => Promise<void>;
  readonly snoozeInMind: (item: NotificationsInboxItem, days?: number) => Promise<void>;
  readonly completeInMind: (item: NotificationsInboxItem) => Promise<void>;
}

export interface UseNotificationsInboxOptions {
  readonly guestUserId?: string;
  readonly initialRemoteSnapshot?: NotificationsRemoteSnapshot | null;
  readonly onUnreadCountChange?: (count: number) => void;
}

export function useNotificationsInbox(
  options: UseNotificationsInboxOptions = {},
): NotificationsInboxController {
  const auth = useOptionalAuthState();
  const clients = useOptionalClients();

  const isAuthLoading = auth?.status === 'loading';
  const isRemoteMode = Boolean(auth?.status === 'authenticated' && clients?.apiClient);
  const apiClient = isRemoteMode ? (clients?.apiClient ?? null) : null;

  // In remote mode, keep useInMindItems bound to 'local' so it never issues extra /v1/in-mind fetches.
  const guestInMindUserId = isRemoteMode ? 'local' : (options.guestUserId ?? 'local');
  const guestInMind = useInMindItems(guestInMindUserId);

  const initialSnapshot = options.initialRemoteSnapshot ?? null;
  const [remoteItems, setRemoteItems] = useState<readonly NotificationItem[]>(
    () => initialSnapshot?.items ?? [],
  );
  const [remoteUnreadCount, setRemoteUnreadCount] = useState<number>(
    () => initialSnapshot?.unreadCount ?? 0,
  );
  const [isRemoteLoading, setIsRemoteLoading] = useState<boolean>(false);
  const [hasLoadedRemote, setHasLoadedRemote] = useState<boolean>(() => initialSnapshot !== null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(() => !isNavigatorOnline());

  const [guestReadIds, setGuestReadIds] = useState<ReadonlySet<string>>(() => new Set());
  const [guestDismissedIds, setGuestDismissedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [resolvedActions, setResolvedActions] = useState<
    Readonly<Record<string, ResolvedInMindAction>>
  >({});
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [isMarkingAllRead, setIsMarkingAllRead] = useState<boolean>(false);
  const [actionError, setActionError] = useState<NotificationsActionError | null>(null);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const remoteItemsRef = useRef(remoteItems);
  remoteItemsRef.current = remoteItems;
  const remoteUnreadCountRef = useRef(remoteUnreadCount);
  remoteUnreadCountRef.current = remoteUnreadCount;
  const onUnreadCountChangeRef = useRef(options.onUnreadCountChange);
  onUnreadCountChangeRef.current = options.onUnreadCountChange;
  const skipInitialFetchRef = useRef(initialSnapshot !== null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const handleOnline = (): void => {
      setIsOffline(false);
    };
    const handleOffline = (): void => {
      setIsOffline(true);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const clearActionError = useCallback(() => {
    setActionError(null);
  }, []);

  const setItemBusy = useCallback((id: string, busy: boolean) => {
    setBusyIds((previous) => {
      const next = new Set(previous);
      if (busy) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    if (!apiClient) {
      return;
    }

    const requestSeq = ++requestSeqRef.current;
    const offlineNow = !isNavigatorOnline();
    if (mountedRef.current) {
      setIsOffline(offlineNow);
    }

    if (offlineNow) {
      if (mountedRef.current && requestSeqRef.current === requestSeq) {
        setLoadError('offline');
        setHasLoadedRemote(true);
        setIsRemoteLoading(false);
      }
      return;
    }

    if (mountedRef.current) {
      setIsRemoteLoading(true);
    }

    try {
      const response = await apiClient.notifications.list({ limit: NOTIFICATIONS_LIST_LIMIT });
      if (!mountedRef.current || requestSeqRef.current !== requestSeq) {
        return;
      }
      const visible = response.items.filter((entry) => entry.dismissedAt === null);
      setRemoteItems(visible);
      setRemoteUnreadCount(response.unreadCount);
      setActionError(null);
      setLoadError(null);
      setHasLoadedRemote(true);
    } catch (error) {
      if (mountedRef.current && requestSeqRef.current === requestSeq) {
        const isCurrentlyOffline = !isNavigatorOnline();
        setIsOffline(isCurrentlyOffline);
        const message = isCurrentlyOffline
          ? 'offline'
          : error instanceof Error && error.message.trim().length > 0
            ? error.message
            : 'fetch_failed';
        setLoadError(message);
        setHasLoadedRemote(true);
      }
    } finally {
      if (mountedRef.current && requestSeqRef.current === requestSeq) {
        setIsRemoteLoading(false);
      }
    }
  }, [apiClient]);

  // Fetch notifications on mount when authenticated; clear remote cache on sign-out.
  useEffect(() => {
    if (!isRemoteMode || !apiClient) {
      requestSeqRef.current += 1;
      setRemoteItems([]);
      setRemoteUnreadCount(0);
      setIsRemoteLoading(false);
      setHasLoadedRemote(false);
      setResolvedActions({});
      setLoadError(null);
      setActionError(null);
      return;
    }

    if (skipInitialFetchRef.current) {
      skipInitialFetchRef.current = false;
      return;
    }

    void refresh();
  }, [apiClient, isRemoteMode, refresh]);

  // Live refresh on WebSocket NOTIFICATION live hints.
  useEffect(() => {
    if (!isRemoteMode || !apiClient || typeof window === 'undefined') {
      return;
    }

    const handleLiveHint = (event: Event): void => {
      const detail = (event as CustomEvent<Record<string, unknown> | undefined>).detail;
      if (detail && detail.type === 'NOTIFICATION') {
        void refresh();
      }
    };

    window.addEventListener(LIVE_HINT_EVENT_NAME, handleLiveHint);
    return () => {
      window.removeEventListener(LIVE_HINT_EVENT_NAME, handleLiveHint);
    };
  }, [apiClient, isRemoteMode, refresh]);

  const items = useMemo<readonly NotificationsInboxItem[]>(() => {
    if (isAuthLoading) {
      return [];
    }

    if (isRemoteMode) {
      return remoteItems.map((entry) => ({
        id: entry.id,
        source: 'remote',
        kind: entry.kind,
        entityId: entry.entityId,
        title: entry.title,
        body: entry.body,
        deepLink: entry.deepLink,
        isUnread: entry.readAt === null,
        isSnoozed: false,
        createdAt: entry.createdAt,
        resolvedAction: resolvedActions[entry.id] ?? null,
      }));
    }

    return guestInMind.items
      .filter((entry) => !guestDismissedIds.has(entry.id))
      .map((entry) => ({
        id: entry.id,
        source: 'guest_in_mind',
        kind: 'in_mind_nudge',
        entityId: entry.id,
        title: entry.title,
        body: entry.context ?? entry.sourceQuote ?? '',
        deepLink: entry.sourceNoteId
          ? `/notes?note=${encodeURIComponent(entry.sourceNoteId)}`
          : null,
        isUnread: entry.status !== 'snoozed' && !guestReadIds.has(entry.id),
        isSnoozed: entry.status === 'snoozed',
        createdAt: entry.updatedAt || entry.createdAt,
        resolvedAction: null,
      }));
  }, [
    guestDismissedIds,
    guestInMind.items,
    guestReadIds,
    isAuthLoading,
    isRemoteMode,
    remoteItems,
    resolvedActions,
  ]);

  const unreadCount = useMemo(() => {
    if (isAuthLoading) {
      return 0;
    }
    if (isRemoteMode) {
      return remoteUnreadCount;
    }
    return items.reduce((count, entry) => (entry.isUnread ? count + 1 : count), 0);
  }, [isAuthLoading, isRemoteMode, items, remoteUnreadCount]);

  useEffect(() => {
    if (!isAuthLoading) {
      onUnreadCountChangeRef.current?.(unreadCount);
    }
  }, [isAuthLoading, unreadCount]);

  const markRemoteItemReadOptimistic = useCallback((notificationId: string): boolean => {
    const nowIso = new Date().toISOString();
    const wasUnread = remoteItemsRef.current.some(
      (entry) => entry.id === notificationId && entry.readAt === null,
    );
    if (!wasUnread) {
      return false;
    }
    setRemoteItems((previous) =>
      previous.map((entry) =>
        entry.id === notificationId && entry.readAt === null ? { ...entry, readAt: nowIso } : entry,
      ),
    );
    setRemoteUnreadCount((count) => Math.max(0, count - 1));
    return true;
  }, []);

  const markRead = useCallback(
    async (item: NotificationsInboxItem): Promise<void> => {
      if (item.source === 'guest_in_mind') {
        setGuestReadIds((previous) => {
          if (previous.has(item.id)) {
            return previous;
          }
          const next = new Set(previous);
          next.add(item.id);
          return next;
        });
        return;
      }

      if (!apiClient || !item.isUnread) {
        return;
      }

      setActionError(null);
      const didMarkOptimistically = markRemoteItemReadOptimistic(item.id);
      try {
        await apiClient.notifications.markRead(item.id);
      } catch {
        if (mountedRef.current) {
          if (didMarkOptimistically) {
            setRemoteItems((previous) =>
              previous.map((entry) => (entry.id === item.id ? { ...entry, readAt: null } : entry)),
            );
            setRemoteUnreadCount((count) => count + 1);
          }
          setActionError('mark_read');
        }
      }
    },
    [apiClient, markRemoteItemReadOptimistic],
  );

  const markAllRead = useCallback(async (): Promise<void> => {
    if (isMarkingAllRead || unreadCount <= 0) {
      return;
    }

    if (!isRemoteMode || !apiClient) {
      setGuestReadIds((previous) => {
        const next = new Set(previous);
        for (const entry of items) {
          next.add(entry.id);
        }
        return next;
      });
      return;
    }

    setActionError(null);
    setIsMarkingAllRead(true);
    const previousItems = remoteItemsRef.current;
    const previousUnreadCount = remoteUnreadCountRef.current;
    const nowIso = new Date().toISOString();
    setRemoteItems((previous) =>
      previous.map((entry) => (entry.readAt === null ? { ...entry, readAt: nowIso } : entry)),
    );
    setRemoteUnreadCount(0);

    try {
      await apiClient.notifications.markAllRead();
      await refresh();
    } catch {
      if (mountedRef.current) {
        setRemoteItems(previousItems);
        setRemoteUnreadCount(previousUnreadCount);
        setActionError('mark_all_read');
      }
    } finally {
      if (mountedRef.current) {
        setIsMarkingAllRead(false);
      }
    }
  }, [apiClient, isMarkingAllRead, isRemoteMode, items, refresh, unreadCount]);

  const dismiss = useCallback(
    async (item: NotificationsInboxItem): Promise<void> => {
      if (item.source === 'guest_in_mind') {
        setGuestDismissedIds((previous) => {
          const next = new Set(previous);
          next.add(item.id);
          return next;
        });
        setGuestReadIds((previous) => {
          const next = new Set(previous);
          next.add(item.id);
          return next;
        });
        return;
      }

      if (!apiClient) {
        return;
      }

      setActionError(null);
      setItemBusy(item.id, true);
      const previousItems = remoteItemsRef.current;
      const previousUnreadCount = remoteUnreadCountRef.current;
      setRemoteItems((previous) => previous.filter((entry) => entry.id !== item.id));
      if (item.isUnread) {
        setRemoteUnreadCount((count) => Math.max(0, count - 1));
      }

      try {
        await apiClient.notifications.dismiss(item.id);
        await refresh();
      } catch {
        if (mountedRef.current) {
          setRemoteItems(previousItems);
          setRemoteUnreadCount(previousUnreadCount);
          setActionError('dismiss');
        }
      } finally {
        if (mountedRef.current) {
          setItemBusy(item.id, false);
        }
      }
    },
    [apiClient, refresh, setItemBusy],
  );

  const scheduleInMindToday = useCallback(
    async (item: NotificationsInboxItem): Promise<void> => {
      if (item.source === 'guest_in_mind') {
        setItemBusy(item.id, true);
        try {
          await guestInMind.scheduleToday(item.id);
          setGuestReadIds((previous) => {
            const next = new Set(previous);
            next.add(item.id);
            return next;
          });
        } finally {
          if (mountedRef.current) {
            setItemBusy(item.id, false);
          }
        }
        return;
      }

      if (!apiClient || !item.entityId) {
        return;
      }

      setActionError(null);
      setItemBusy(item.id, true);
      try {
        const result = await apiClient.inMind.scheduleToday(item.entityId);
        dispatchSyncHint('task', result.task.id, result.task.syncSeq);
        dispatchSyncHint('in_mind', result.item.id, result.item.syncSeq);
        if (mountedRef.current) {
          setResolvedActions((previous) => ({ ...previous, [item.id]: 'scheduled' }));
          markRemoteItemReadOptimistic(item.id);
        }
        try {
          await apiClient.notifications.markRead(item.id);
        } catch {
          // Ignore markRead failure if already read or dismissed.
        }
        await refresh();
      } catch {
        if (mountedRef.current) {
          setActionError('in_mind');
        }
      } finally {
        if (mountedRef.current) {
          setItemBusy(item.id, false);
        }
      }
    },
    [apiClient, guestInMind, markRemoteItemReadOptimistic, refresh, setItemBusy],
  );

  const snoozeInMind = useCallback(
    async (item: NotificationsInboxItem, days = DEFAULT_SNOOZE_DAYS): Promise<void> => {
      if (item.source === 'guest_in_mind') {
        setItemBusy(item.id, true);
        try {
          await guestInMind.snoozeItem(item.id, days);
          setGuestReadIds((previous) => {
            const next = new Set(previous);
            next.add(item.id);
            return next;
          });
        } finally {
          if (mountedRef.current) {
            setItemBusy(item.id, false);
          }
        }
        return;
      }

      if (!apiClient || !item.entityId) {
        return;
      }

      setActionError(null);
      setItemBusy(item.id, true);
      try {
        const updated = await apiClient.inMind.snooze(item.entityId, { days });
        dispatchSyncHint('in_mind', updated.id, updated.syncSeq);
        if (mountedRef.current) {
          markRemoteItemReadOptimistic(item.id);
        }
        try {
          await apiClient.notifications.markRead(item.id);
        } catch {
          // Ignore markRead failure if already read or dismissed.
        }
        await refresh();
      } catch {
        if (mountedRef.current) {
          setActionError('in_mind');
        }
      } finally {
        if (mountedRef.current) {
          setItemBusy(item.id, false);
        }
      }
    },
    [apiClient, guestInMind, markRemoteItemReadOptimistic, refresh, setItemBusy],
  );

  const completeInMind = useCallback(
    async (item: NotificationsInboxItem): Promise<void> => {
      if (item.source === 'guest_in_mind') {
        setItemBusy(item.id, true);
        try {
          await guestInMind.completeItem(item.id);
          setGuestReadIds((previous) => {
            const next = new Set(previous);
            next.add(item.id);
            return next;
          });
        } finally {
          if (mountedRef.current) {
            setItemBusy(item.id, false);
          }
        }
        return;
      }

      if (!apiClient || !item.entityId) {
        return;
      }

      setActionError(null);
      setItemBusy(item.id, true);
      try {
        const completed = await apiClient.inMind.complete(item.entityId);
        dispatchSyncHint('in_mind', completed.id, completed.syncSeq);
        if (mountedRef.current) {
          setResolvedActions((previous) => ({ ...previous, [item.id]: 'completed' }));
          markRemoteItemReadOptimistic(item.id);
        }
        try {
          await apiClient.notifications.markRead(item.id);
        } catch {
          // Ignore markRead failure if already read or dismissed.
        }
        await refresh();
      } catch {
        if (mountedRef.current) {
          setActionError('in_mind');
        }
      } finally {
        if (mountedRef.current) {
          setItemBusy(item.id, false);
        }
      }
    },
    [apiClient, guestInMind, markRemoteItemReadOptimistic, refresh, setItemBusy],
  );

  const isLoading =
    isAuthLoading ||
    (isRemoteMode && isRemoteLoading && (!hasLoadedRemote || remoteItems.length === 0));

  return {
    items,
    unreadCount,
    isLoading,
    isRefreshing: isRemoteMode && isRemoteLoading,
    isOffline: isRemoteMode && isOffline,
    isMarkingAllRead,
    loadError: isRemoteMode ? loadError : null,
    actionError,
    busyIds,
    clearActionError,
    refresh,
    markRead,
    markAllRead,
    dismiss,
    scheduleInMindToday,
    snoozeInMind,
    completeInMind,
  };
}

export interface NotificationsPopoverProps {
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly side?: 'top' | 'right' | 'bottom' | 'left';
  readonly align?: 'start' | 'center' | 'end';
  readonly sideOffset?: number;
  readonly triggerClassName?: string;
  readonly className?: string;
  readonly iconSize?: number;
  readonly guestUserId?: string;
  /** Optional shared inbox controller (used by AppShell to share state across desktop & mobile triggers). */
  readonly inbox?: NotificationsInboxController;
  /** Optional pre-fetched remote snapshot handed off from a lightweight badge hook. */
  readonly initialRemoteSnapshot?: NotificationsRemoteSnapshot | null;
  /** Callback notified when unread count changes so external trigger badges stay synced. */
  readonly onUnreadCountChange?: (count: number) => void;
}

interface NotificationsPopoverInnerProps extends NotificationsPopoverProps {
  readonly inbox: NotificationsInboxController;
}

function NotificationsPopoverInner({
  open: controlledOpen,
  onOpenChange,
  side = 'bottom',
  align = 'start',
  sideOffset = 10,
  triggerClassName,
  className,
  iconSize = 16,
  inbox,
}: NotificationsPopoverInnerProps): ReactNode {
  const { locale } = useI18n();
  const router = useOptionalRouter();
  const copy = NOTIFICATIONS_COPY[locale];

  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;
  const unreadHintId = useId();
  const prevOpenRef = useRef(false);

  const setOpen = useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) {
        setUncontrolledOpen(nextOpen);
      }
      onOpenChange?.(nextOpen);
    },
    [isControlled, onOpenChange],
  );

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = isOpen;
    if (isOpen && !wasOpen) {
      void inbox.refresh();
    } else if (!isOpen && wasOpen) {
      inbox.clearActionError();
    }
  }, [inbox, isOpen]);

  const handleRowActivate = useCallback(
    (item: NotificationsInboxItem) => {
      void inbox.markRead(item);
      const target = parseSafeDeepLink(item.deepLink);
      if (target && router) {
        setOpen(false);
        router.push(target.to, { query: target.query, hash: target.hash });
      }
    },
    [inbox, router, setOpen],
  );

  const showOfflineTone = inbox.isOffline || inbox.loadError === 'offline';

  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn('cedar-notifications-trigger', triggerClassName)}
          aria-label={copy.triggerLabel}
          aria-describedby={inbox.unreadCount > 0 ? unreadHintId : undefined}
          data-has-unread={inbox.unreadCount > 0 ? 'true' : undefined}
          data-unread-count={inbox.unreadCount}
        >
          <span className="cedar-notifications-trigger__icon" aria-hidden="true">
            <Bell size={iconSize} strokeWidth={1.5} aria-hidden="true" />
          </span>
          {inbox.unreadCount > 0 ? (
            <span
              className="cedar-notifications-trigger__dot"
              data-testid="notifications-unread-dot"
              aria-hidden="true"
            />
          ) : null}
        </button>
      </PopoverTrigger>

      {inbox.unreadCount > 0 ? (
        <span id={unreadHintId} className="sr-only">
          {copy.unreadCountLabel(inbox.unreadCount)}
        </span>
      ) : null}

      <PopoverContent
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        compact
        width="auto"
        className={cn('cedar-notifications-popover', className)}
        aria-label={copy.title}
      >
        <header className="cedar-notifications__header">
          <div className="cedar-notifications__title-group">
            <PopoverTitle className="cedar-notifications__title">{copy.title}</PopoverTitle>
            {inbox.unreadCount > 0 ? (
              <span className="cedar-notifications__count" aria-hidden="true">
                {inbox.unreadCount}
              </span>
            ) : null}
          </div>

          {inbox.unreadCount > 0 ? (
            <button
              type="button"
              className="cedar-notifications__mark-all"
              disabled={inbox.isMarkingAllRead}
              onClick={() => {
                void inbox.markAllRead();
              }}
            >
              {copy.markAllRead}
            </button>
          ) : null}
        </header>

        <div className="cedar-notifications__body">
          {inbox.actionError !== null ? (
            <p role="alert" className="cedar-notifications__error">
              {copy.actionError}
            </p>
          ) : null}

          {inbox.loadError !== null && inbox.items.length > 0 ? (
            <div
              role="alert"
              className="cedar-notifications__load-banner"
              data-tone={showOfflineTone ? 'offline' : 'error'}
              data-testid="notifications-load-banner"
            >
              <span className="cedar-notifications__load-banner-copy">
                {showOfflineTone ? (
                  <WifiOff size={14} strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
                )}
                <span>{showOfflineTone ? copy.offlineBanner : copy.refreshErrorBanner}</span>
              </span>
              <button
                type="button"
                className="cedar-notifications__retry-inline cedar-pressable"
                disabled={inbox.isRefreshing}
                onClick={() => {
                  void inbox.refresh();
                }}
              >
                {copy.retry}
              </button>
            </div>
          ) : null}

          {inbox.isLoading && inbox.items.length === 0 ? (
            <output className="cedar-notifications__loading" aria-label={copy.loadingLabel}>
              <div className="cedar-notifications__skeleton-row">
                <Skeleton width="72%" height="0.875rem" />
                <Skeleton width="48%" height="0.75rem" />
              </div>
              <div className="cedar-notifications__skeleton-row">
                <Skeleton width="64%" height="0.875rem" />
                <Skeleton width="40%" height="0.75rem" />
              </div>
            </output>
          ) : inbox.loadError !== null && inbox.items.length === 0 ? (
            <div
              role="alert"
              className="cedar-notifications__empty cedar-notifications__state-notice"
              data-tone={showOfflineTone ? 'offline' : 'error'}
              data-testid="notifications-load-error"
            >
              <span className="cedar-notifications__empty-icon" aria-hidden="true">
                {showOfflineTone ? (
                  <WifiOff size={16} strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                )}
              </span>
              <p className="cedar-notifications__empty-title">
                {showOfflineTone ? copy.offlineTitle : copy.loadErrorTitle}
              </p>
              <p className="cedar-notifications__empty-hint">
                {showOfflineTone ? copy.offlineHint : copy.loadErrorHint}
              </p>
              <button
                type="button"
                className="cedar-notifications__pill cedar-notifications__pill--primary cedar-notifications__retry-btn cedar-pressable"
                disabled={inbox.isRefreshing}
                onClick={() => {
                  void inbox.refresh();
                }}
              >
                <RefreshCw size={13} strokeWidth={1.5} aria-hidden="true" />
                <span>{copy.retry}</span>
              </button>
            </div>
          ) : inbox.items.length === 0 ? (
            <div className="cedar-notifications__empty">
              <span className="cedar-notifications__empty-icon" aria-hidden="true">
                <Check size={16} strokeWidth={1.5} aria-hidden="true" />
              </span>
              <p className="cedar-notifications__empty-title">{copy.emptyTitle}</p>
              <p className="cedar-notifications__empty-hint">{copy.emptyHint}</p>
            </div>
          ) : (
            <ul className="cedar-notifications__list" aria-label={copy.listLabel}>
              {inbox.items.map((item) => {
                const isBusy = inbox.busyIds.has(item.id);
                const showInMindPills =
                  item.kind === 'in_mind_nudge' &&
                  item.entityId !== null &&
                  item.resolvedAction === null;
                const safeLink = parseSafeDeepLink(item.deepLink);
                const isClickable = item.isUnread || safeLink !== null;
                const relativeTime = formatRelativeTimestamp(item.createdAt, locale, copy.justNow);
                const kindLabel = resolveKindLabel(item.kind, copy);

                return (
                  <li
                    key={item.id}
                    className="cedar-notifications__item"
                    data-unread={item.isUnread ? 'true' : undefined}
                    data-kind={item.kind}
                  >
                    <div className="cedar-notifications__row">
                      {isClickable ? (
                        <button
                          type="button"
                          className="cedar-notifications__item-main"
                          onClick={() => handleRowActivate(item)}
                        >
                          <span className="cedar-notifications__lead" aria-hidden="true">
                            {renderKindIcon(item.kind)}
                            {item.isUnread ? (
                              <span className="cedar-notifications__unread-dot" />
                            ) : null}
                          </span>
                          <span className="cedar-notifications__content">
                            <span className="cedar-notifications__item-title">{item.title}</span>
                            {item.body.trim().length > 0 ? (
                              <span className="cedar-notifications__item-body">{item.body}</span>
                            ) : null}
                            <span className="cedar-notifications__meta">
                              <span>{kindLabel}</span>
                              {item.isSnoozed ? (
                                <span className="cedar-notifications__status-pill">
                                  {copy.snoozedBadge}
                                </span>
                              ) : null}
                              {relativeTime ? (
                                <>
                                  <span
                                    className="cedar-notifications__meta-sep"
                                    aria-hidden="true"
                                  >
                                    ·
                                  </span>
                                  <span className="cedar-notifications__time">{relativeTime}</span>
                                </>
                              ) : null}
                            </span>
                          </span>
                        </button>
                      ) : (
                        <div className="cedar-notifications__item-main" data-static="true">
                          <span className="cedar-notifications__lead" aria-hidden="true">
                            {renderKindIcon(item.kind)}
                          </span>
                          <span className="cedar-notifications__content">
                            <span className="cedar-notifications__item-title">{item.title}</span>
                            {item.body.trim().length > 0 ? (
                              <span className="cedar-notifications__item-body">{item.body}</span>
                            ) : null}
                            <span className="cedar-notifications__meta">
                              <span>{kindLabel}</span>
                              {item.isSnoozed ? (
                                <span className="cedar-notifications__status-pill">
                                  {copy.snoozedBadge}
                                </span>
                              ) : null}
                              {relativeTime ? (
                                <>
                                  <span
                                    className="cedar-notifications__meta-sep"
                                    aria-hidden="true"
                                  >
                                    ·
                                  </span>
                                  <span className="cedar-notifications__time">{relativeTime}</span>
                                </>
                              ) : null}
                            </span>
                          </span>
                        </div>
                      )}

                      <button
                        type="button"
                        className="cedar-notifications__dismiss"
                        aria-label={copy.dismissLabel(item.title)}
                        disabled={isBusy}
                        onClick={() => {
                          void inbox.dismiss(item);
                        }}
                      >
                        <X size={14} strokeWidth={1.5} aria-hidden="true" />
                      </button>
                    </div>

                    {showInMindPills ? (
                      <div className="cedar-notifications__actions">
                        <button
                          type="button"
                          className="cedar-notifications__pill cedar-notifications__pill--primary cedar-pressable"
                          disabled={isBusy}
                          onClick={() => {
                            void inbox.scheduleInMindToday(item);
                          }}
                        >
                          {copy.scheduleToday}
                        </button>
                        <button
                          type="button"
                          className="cedar-notifications__pill cedar-pressable"
                          disabled={isBusy}
                          onClick={() => {
                            void inbox.snoozeInMind(item, DEFAULT_SNOOZE_DAYS);
                          }}
                        >
                          {copy.snoozeThreeDays}
                        </button>
                        <button
                          type="button"
                          className="cedar-notifications__pill cedar-pressable"
                          disabled={isBusy}
                          onClick={() => {
                            void inbox.completeInMind(item);
                          }}
                        >
                          {copy.done}
                        </button>
                      </div>
                    ) : item.resolvedAction !== null ? (
                      <p className="cedar-notifications__resolved-note">
                        {item.resolvedAction === 'scheduled'
                          ? copy.scheduledFeedback
                          : copy.completedFeedback}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function StandaloneNotificationsPopover(props: NotificationsPopoverProps): ReactNode {
  const inbox = useNotificationsInbox({
    guestUserId: props.guestUserId,
    initialRemoteSnapshot: props.initialRemoteSnapshot,
    onUnreadCountChange: props.onUnreadCountChange,
  });
  return <NotificationsPopoverInner {...props} inbox={inbox} />;
}

export function NotificationsPopover(props: NotificationsPopoverProps): ReactNode {
  if (props.inbox) {
    return <NotificationsPopoverInner {...props} inbox={props.inbox} />;
  }
  return <StandaloneNotificationsPopover {...props} />;
}

export default NotificationsPopover;
