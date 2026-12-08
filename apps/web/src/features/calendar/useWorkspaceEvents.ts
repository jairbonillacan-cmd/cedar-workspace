import type {
  CalendarEvent,
  CreateCalendarEventInput,
  UpdateCalendarEventInput,
} from '@cedar/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOptionalAuth } from '../../lib/auth-context';
import { LIVE_HINT_EVENT_NAME, useOptionalClients } from '../../lib/clients';
import {
  OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX,
  OFFLINE_ENTITY_QUEUE_SYNC_EVENT,
  type OfflineEntityQueueEntry,
  type PendingOfflineOpSets,
  enqueueOfflineEntityMutation,
  extractPendingOfflineOpSets,
  getPendingEntitySets,
  hasPendingOfflineEntityMutations,
  isBrowserOffline,
  isRetryableEntityError,
  readOfflineEntityQueue,
  replayOfflineEntityQueue,
} from '../../lib/offline-entity-queue';

export type CalendarEventMinute = 0 | 15 | 30 | 45;
export type CalendarEventTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface WorkspaceCalendarEvent {
  readonly id: string;
  readonly title: string;
  readonly dateIso: string;
  readonly startHour: number;
  readonly startMinute: CalendarEventMinute;
  readonly durationMinutes: number;
  readonly allDay?: boolean;
  readonly notes?: string | null;
  readonly location?: string | null;
  readonly colorTone?: CalendarEventTone;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateWorkspaceEventInput {
  readonly title: string;
  readonly dateIso: string;
  readonly startHour: number;
  readonly startMinute?: CalendarEventMinute;
  readonly durationMinutes?: number;
  readonly allDay?: boolean;
  readonly notes?: string | null;
  readonly location?: string | null;
  readonly colorTone?: CalendarEventTone;
}

export interface UpdateWorkspaceEventPatch {
  readonly title?: string;
  readonly dateIso?: string;
  readonly startHour?: number;
  readonly startMinute?: CalendarEventMinute;
  readonly durationMinutes?: number;
  readonly allDay?: boolean;
  readonly notes?: string | null;
  readonly location?: string | null;
  readonly colorTone?: CalendarEventTone;
}

export interface UseWorkspaceEventsResult {
  readonly events: readonly WorkspaceCalendarEvent[];
  readonly addEvent: (input: CreateWorkspaceEventInput) => WorkspaceCalendarEvent | null;
  readonly updateEvent: (eventId: string, patch: UpdateWorkspaceEventPatch) => void;
  readonly deleteEvent: (eventId: string) => void;
  readonly reinsertEvent: (snapshot: WorkspaceCalendarEvent) => void;
}

const EVENTS_STORAGE_PREFIX = 'cedar-workspace-events-v1';
const EVENTS_SYNC_EVENT = 'cedar-workspace-events-updated';
const HYDRATION_WINDOW_DAYS = 180;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const VALID_MINUTES: readonly CalendarEventMinute[] = [0, 15, 30, 45];
const VALID_TONES: readonly CalendarEventTone[] = [
  'neutral',
  'accent',
  'success',
  'warning',
  'danger',
];

function buildEventsStorageKey(userId: string): string {
  return `${EVENTS_STORAGE_PREFIX}:${userId || 'local'}`;
}

function buildHydrationWindow(now = new Date()): { readonly from: string; readonly to: string } {
  const centerMs = now.getTime();
  return {
    from: new Date(centerMs - HYDRATION_WINDOW_DAYS * MS_PER_DAY).toISOString(),
    to: new Date(centerMs + HYDRATION_WINDOW_DAYS * MS_PER_DAY).toISOString(),
  };
}

export function generateEventId(prefix = 'evt'): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Formats a local Date into a location-agnostic YYYY-MM-DD plain date string
 * without UTC conversion drift.
 */
export function toLocalDateIso(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Parses a strict YYYY-MM-DD plain date string into a local Date at midnight,
 * rejecting impossible calendar dates like 2026-02-31.
 */
export function parseLocalDateIso(dateIso: string): Date | null {
  const match = ISO_DATE_PATTERN.exec(dateIso.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const candidate = new Date(year, month - 1, day);
  if (
    candidate.getFullYear() !== year ||
    candidate.getMonth() !== month - 1 ||
    candidate.getDate() !== day
  ) {
    return null;
  }
  return candidate;
}

export function addDaysToDateIso(dateIso: string, deltaDays: number): string {
  const parsed = parseLocalDateIso(dateIso) ?? new Date();
  const next = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate() + deltaDays);
  return toLocalDateIso(next);
}

export function snapMinuteToQuarter(minute: number): CalendarEventMinute {
  if (!Number.isFinite(minute)) {
    return 0;
  }
  const clamped = Math.max(0, Math.min(59, Math.round(minute)));
  let best: CalendarEventMinute = 0;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const candidate of VALID_MINUTES) {
    const diff = Math.abs(clamped - candidate);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate;
    }
  }
  return best;
}

export function clampHour(hour: number): number {
  if (!Number.isFinite(hour)) {
    return 9;
  }
  return Math.max(0, Math.min(23, Math.trunc(hour)));
}

export const ALL_DAY_DURATION_THRESHOLD_MINUTES = 23 * 60;

export function isAllDayEvent(
  event: Pick<WorkspaceCalendarEvent, 'allDay' | 'durationMinutes'>,
): boolean {
  return Boolean(event.allDay) || event.durationMinutes >= ALL_DAY_DURATION_THRESHOLD_MINUTES;
}

export function clampDurationMinutes(duration: number): number {
  if (!Number.isFinite(duration)) {
    return 60;
  }
  return Math.max(15, Math.min(1440, Math.round(duration / 15) * 15));
}

export function formatEventTime24(hour: number, minute: number): string {
  return `${String(clampHour(hour)).padStart(2, '0')}:${String(Math.max(0, Math.min(59, Math.trunc(minute)))).padStart(2, '0')}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCalendarEventTone(value: unknown): value is CalendarEventTone {
  return typeof value === 'string' && (VALID_TONES as readonly string[]).includes(value);
}

function resolveLocalTimezone(): string {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (typeof tz === 'string' && tz.trim().length > 0) {
        return tz.trim().slice(0, 64);
      }
    }
  } catch {
    // Fall back to UTC if environment Intl lacks timezone support.
  }
  return 'UTC';
}

function buildEventIsoWindow(
  dateIso: string,
  startHour: number,
  startMinute: number,
  durationMinutes: number,
  allDay = false,
): { readonly startAt: string; readonly endAt: string; readonly timezone: string } | null {
  const baseDate = parseLocalDateIso(dateIso);
  if (baseDate === null) {
    return null;
  }
  if (allDay) {
    const start = new Date(
      baseDate.getFullYear(),
      baseDate.getMonth(),
      baseDate.getDate(),
      0,
      0,
      0,
      0,
    );
    const end = new Date(
      baseDate.getFullYear(),
      baseDate.getMonth(),
      baseDate.getDate() + 1,
      0,
      0,
      0,
      0,
    );
    return {
      startAt: start.toISOString(),
      endAt: end.toISOString(),
      timezone: resolveLocalTimezone(),
    };
  }
  const start = new Date(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate(),
    clampHour(startHour),
    snapMinuteToQuarter(startMinute),
    0,
    0,
  );
  const safeDuration = clampDurationMinutes(durationMinutes);
  const end = new Date(start.getTime() + safeDuration * 60_000);
  return {
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    timezone: resolveLocalTimezone(),
  };
}

function mapApiEventToWorkspaceEvent(
  apiEvent: CalendarEvent,
  existingLocal?: WorkspaceCalendarEvent,
): WorkspaceCalendarEvent | null {
  if (
    apiEvent.deletedAt !== null ||
    apiEvent.status === 'cancelled' ||
    apiEvent.status === 'dismissed'
  ) {
    return null;
  }
  const title = apiEvent.title.trim();
  if (title.length === 0) {
    return null;
  }
  const startDate = new Date(apiEvent.startAt);
  if (Number.isNaN(startDate.getTime())) {
    return null;
  }
  const endDate = new Date(apiEvent.endAt);
  const rawDurationMinutes =
    !Number.isNaN(endDate.getTime()) && endDate.getTime() > startDate.getTime()
      ? Math.round((endDate.getTime() - startDate.getTime()) / 60_000)
      : 60;
  const allDay =
    Boolean(apiEvent.allDay) || rawDurationMinutes >= ALL_DAY_DURATION_THRESHOLD_MINUTES;
  const utcDatePrefix = apiEvent.startAt.slice(0, 10);
  const resolvedDateIso =
    allDay &&
    apiEvent.timezone === 'UTC' &&
    /T00:00:00(?:\.000)?Z$/i.test(apiEvent.startAt) &&
    parseLocalDateIso(utcDatePrefix) !== null
      ? utcDatePrefix
      : toLocalDateIso(startDate);

  return {
    id: apiEvent.id,
    title,
    dateIso: resolvedDateIso,
    startHour: allDay ? 0 : clampHour(startDate.getHours()),
    startMinute: allDay ? 0 : snapMinuteToQuarter(startDate.getMinutes()),
    durationMinutes: allDay ? 1440 : clampDurationMinutes(rawDurationMinutes),
    ...(allDay ? { allDay: true } : {}),
    notes:
      typeof apiEvent.description === 'string' && apiEvent.description.trim().length > 0
        ? apiEvent.description.trim()
        : null,
    location:
      typeof apiEvent.location === 'string' && apiEvent.location.trim().length > 0
        ? apiEvent.location.trim()
        : null,
    colorTone: isCalendarEventTone(existingLocal?.colorTone) ? existingLocal.colorTone : 'accent',
    createdAt: apiEvent.createdAt,
    updatedAt: apiEvent.updatedAt,
  };
}

function sanitizeEvent(raw: unknown): WorkspaceCalendarEvent | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (typeof raw.id !== 'string' || typeof raw.title !== 'string') {
    return null;
  }
  const title = raw.title.trim();
  if (title.length === 0) {
    return null;
  }
  if (typeof raw.dateIso !== 'string' || parseLocalDateIso(raw.dateIso) === null) {
    return null;
  }
  const durationMinutes =
    typeof raw.durationMinutes === 'number' ? clampDurationMinutes(raw.durationMinutes) : 60;
  const allDay = raw.allDay === true || durationMinutes >= ALL_DAY_DURATION_THRESHOLD_MINUTES;
  const startHour = allDay ? 0 : typeof raw.startHour === 'number' ? clampHour(raw.startHour) : 9;
  const startMinute = allDay
    ? 0
    : typeof raw.startMinute === 'number'
      ? snapMinuteToQuarter(raw.startMinute)
      : 0;

  const notes =
    typeof raw.notes === 'string' && raw.notes.trim().length > 0 ? raw.notes.trim() : null;
  const location =
    typeof raw.location === 'string' && raw.location.trim().length > 0 ? raw.location.trim() : null;
  const colorTone: CalendarEventTone = isCalendarEventTone(raw.colorTone)
    ? raw.colorTone
    : 'accent';

  return {
    id: raw.id,
    title,
    dateIso: raw.dateIso.trim(),
    startHour,
    startMinute,
    durationMinutes: allDay ? Math.max(durationMinutes, 1440) : durationMinutes,
    ...(allDay ? { allDay: true } : {}),
    notes,
    location,
    colorTone,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

function sortEventsChronologically(
  events: readonly WorkspaceCalendarEvent[],
): WorkspaceCalendarEvent[] {
  return [...events].sort((a, b) => {
    const dateDiff = a.dateIso.localeCompare(b.dateIso);
    if (dateDiff !== 0) {
      return dateDiff;
    }
    const startDiff = a.startHour * 60 + a.startMinute - (b.startHour * 60 + b.startMinute);
    if (startDiff !== 0) {
      return startDiff;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });
}

function dedupeAndSortEvents(events: readonly WorkspaceCalendarEvent[]): WorkspaceCalendarEvent[] {
  const seen = new Set<string>();
  const deduped: WorkspaceCalendarEvent[] = [];
  for (const item of events) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      deduped.push(item);
    }
  }
  return sortEventsChronologically(deduped);
}

export function readStoredWorkspaceEvents(userId: string): WorkspaceCalendarEvent[] {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(buildEventsStorageKey(userId));
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seen = new Set<string>();
    const results: WorkspaceCalendarEvent[] = [];
    for (const entry of parsed) {
      const sanitized = sanitizeEvent(entry);
      if (sanitized && !seen.has(sanitized.id)) {
        seen.add(sanitized.id);
        results.push(sanitized);
      }
    }
    return sortEventsChronologically(results);
  } catch {
    return [];
  }
}

export function writeStoredWorkspaceEvents(
  userId: string,
  events: readonly WorkspaceCalendarEvent[],
  sourceId?: symbol,
): void {
  if (typeof window === 'undefined') {
    return;
  }
  const key = buildEventsStorageKey(userId);
  try {
    window.localStorage.setItem(key, JSON.stringify(events));
    window.dispatchEvent(
      new CustomEvent(EVENTS_SYNC_EVENT, { detail: { key, sourceId, items: events } }),
    );
  } catch {
    // Ignore storage write errors in restricted browsing modes.
  }
}

export function useWorkspaceEvents(userId: string): UseWorkspaceEventsResult {
  const auth = useOptionalAuth();
  const clients = useOptionalClients();
  const isRemoteEnabled = Boolean(
    auth?.status === 'authenticated' &&
      auth.user?.id &&
      userId === auth.user.id &&
      clients?.apiClient,
  );
  const apiClient = isRemoteEnabled ? (clients?.apiClient ?? null) : null;

  const storageKey = buildEventsStorageKey(userId);
  const [events, setEvents] = useState<WorkspaceCalendarEvent[]>(() =>
    readStoredWorkspaceEvents(userId),
  );
  const eventsCacheRef = useRef<{
    userId: string;
    items: readonly WorkspaceCalendarEvent[];
  } | null>(null);
  if (eventsCacheRef.current === null) {
    eventsCacheRef.current = { userId, items: events };
  }

  const mountedRef = useRef(true);
  const instanceIdRef = useRef<symbol>(Symbol('useWorkspaceEvents'));
  const lastHydratedUserIdRef = useRef(userId);
  const activeUserIdRef = useRef(userId);
  activeUserIdRef.current = userId;
  const isRemoteEnabledRef = useRef(isRemoteEnabled);
  isRemoteEnabledRef.current = isRemoteEnabled;
  const mutationEpochRef = useRef(0);
  const eventIdAliasRef = useRef<Map<string, string>>(new Map());
  const deletedEventIdsRef = useRef<Set<string>>(new Set());
  const eventVersionsRef = useRef<Map<string, number>>(new Map());
  const pendingOfflineOpsRef = useRef<PendingOfflineOpSets | null>(null);
  if (pendingOfflineOpsRef.current === null) {
    pendingOfflineOpsRef.current = extractPendingOfflineOpSets(
      readOfflineEntityQueue(userId),
      'event',
    );
  }

  const enqueueEventMutation = useCallback(
    (targetUserId: string, input: Parameters<typeof enqueueOfflineEntityMutation>[1]): void => {
      const nextEntries = enqueueOfflineEntityMutation(targetUserId, input);
      if (activeUserIdRef.current === targetUserId) {
        pendingOfflineOpsRef.current = extractPendingOfflineOpSets(nextEntries, 'event');
      }
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (lastHydratedUserIdRef.current === userId) {
      return;
    }
    lastHydratedUserIdRef.current = userId;
    eventIdAliasRef.current.clear();
    deletedEventIdsRef.current.clear();
    eventVersionsRef.current.clear();
    pendingOfflineOpsRef.current = extractPendingOfflineOpSets(
      readOfflineEntityQueue(userId),
      'event',
    );
    const nextStored = readStoredWorkspaceEvents(userId);
    eventsCacheRef.current = { userId, items: nextStored };
    setEvents(nextStored);
  }, [userId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const queueStorageKey = `${OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX}${userId}`;
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey) {
        const nextStored = readStoredWorkspaceEvents(userId);
        eventsCacheRef.current = { userId, items: nextStored };
        setEvents(nextStored);
      }
      if (event.key === null || event.key === queueStorageKey) {
        pendingOfflineOpsRef.current = extractPendingOfflineOpSets(
          readOfflineEntityQueue(userId),
          'event',
        );
      }
    };
    const handleQueueSync = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          readonly key?: string;
          readonly entries?: readonly OfflineEntityQueueEntry[];
        }>
      ).detail;
      if (!detail?.key || detail.key === queueStorageKey) {
        const entries = Array.isArray(detail?.entries)
          ? detail.entries
          : readOfflineEntityQueue(userId);
        pendingOfflineOpsRef.current = extractPendingOfflineOpSets(entries, 'event');
      }
    };
    const handleInternalSync = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          readonly key?: string;
          readonly sourceId?: symbol;
          readonly items?: readonly WorkspaceCalendarEvent[];
        }>
      ).detail;
      if (detail?.sourceId === instanceIdRef.current) {
        return;
      }
      if (!detail?.key || detail.key === storageKey) {
        const nextItems = Array.isArray(detail?.items)
          ? [...detail.items]
          : readStoredWorkspaceEvents(userId);
        eventsCacheRef.current = { userId, items: nextItems };
        setEvents(nextItems);
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(EVENTS_SYNC_EVENT, handleInternalSync);
    window.addEventListener(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, handleQueueSync);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(EVENTS_SYNC_EVENT, handleInternalSync);
      window.removeEventListener(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, handleQueueSync);
    };
  }, [storageKey, userId]);

  // StrictMode-safe commit: reads from the in-memory cache ref (avoiding redundant localStorage parses),
  // deduplicates by id, updates cache & state, then persists and notifies peer instances.
  const commitEventsForUser = useCallback(
    (
      targetUserId: string,
      updater: (previous: readonly WorkspaceCalendarEvent[]) => WorkspaceCalendarEvent[],
    ): WorkspaceCalendarEvent[] => {
      const current =
        eventsCacheRef.current !== null && eventsCacheRef.current.userId === targetUserId
          ? eventsCacheRef.current.items
          : readStoredWorkspaceEvents(targetUserId);
      const sorted = dedupeAndSortEvents(updater(current));
      if (activeUserIdRef.current === targetUserId) {
        eventsCacheRef.current = { userId: targetUserId, items: sorted };
        setEvents(sorted);
      }
      writeStoredWorkspaceEvents(targetUserId, sorted, instanceIdRef.current);
      return sorted;
    },
    [],
  );

  const commitEvents = useCallback(
    (updater: (previous: readonly WorkspaceCalendarEvent[]) => WorkspaceCalendarEvent[]) => {
      return commitEventsForUser(userId, updater);
    },
    [commitEventsForUser, userId],
  );

  const hydrateFromServer = useCallback(
    async (isCancelled?: () => boolean): Promise<void> => {
      if (!apiClient) {
        return;
      }
      const targetUserId = userId;
      const requestEpoch = mutationEpochRef.current;

      try {
        if (!isBrowserOffline() && hasPendingOfflineEntityMutations(targetUserId, 'event')) {
          await replayOfflineEntityQueue({
            userId: targetUserId,
            domain: 'event',
            apiClient,
            idAliasMap: eventIdAliasRef.current,
            onEntityIdRemapped: (localId, remoteId) => {
              if (!mountedRef.current || activeUserIdRef.current !== targetUserId) {
                return;
              }
              eventIdAliasRef.current.set(localId, remoteId);
              if (deletedEventIdsRef.current.has(localId)) {
                deletedEventIdsRef.current.add(remoteId);
              }
              commitEventsForUser(targetUserId, (previous) =>
                previous.map((item) => (item.id === localId ? { ...item, id: remoteId } : item)),
              );
            },
            onEventReconciled: (localId, serverEvent, meta) => {
              if (!mountedRef.current || activeUserIdRef.current !== targetUserId) {
                return;
              }
              eventVersionsRef.current.set(serverEvent.id, serverEvent.version);
              if (serverEvent.id !== localId) {
                eventIdAliasRef.current.set(localId, serverEvent.id);
              }
              commitEventsForUser(targetUserId, (previous) =>
                previous
                  .map((item) => {
                    if (item.id !== localId && item.id !== serverEvent.id) {
                      return item;
                    }
                    if (meta.clientUpdatedAt && item.updatedAt !== meta.clientUpdatedAt) {
                      return { ...item, id: serverEvent.id };
                    }
                    return mapApiEventToWorkspaceEvent(serverEvent, item);
                  })
                  .filter((item): item is WorkspaceCalendarEvent => item !== null),
              );
            },
          });

          if (
            isCancelled?.() ||
            !mountedRef.current ||
            activeUserIdRef.current !== targetUserId ||
            !isRemoteEnabledRef.current
          ) {
            return;
          }
          if (mutationEpochRef.current !== requestEpoch) {
            return;
          }
        }

        const response = await apiClient.calendar.listEvents(buildHydrationWindow());
        if (
          isCancelled?.() ||
          !mountedRef.current ||
          activeUserIdRef.current !== targetUserId ||
          !isRemoteEnabledRef.current
        ) {
          return;
        }
        if (mutationEpochRef.current !== requestEpoch) {
          return;
        }

        const cached =
          eventsCacheRef.current !== null && eventsCacheRef.current.userId === targetUserId
            ? eventsCacheRef.current.items
            : readStoredWorkspaceEvents(targetUserId);
        const localById = new Map(cached.map((item) => [item.id, item] as const));
        const { dirtyIds, deletedIds } = getPendingEntitySets(targetUserId, 'event');

        const seenServerIds = new Set<string>();
        const mapped: WorkspaceCalendarEvent[] = [];
        for (const apiEvent of response.events) {
          if (deletedIds.has(apiEvent.id)) {
            continue;
          }
          eventVersionsRef.current.set(apiEvent.id, apiEvent.version);
          seenServerIds.add(apiEvent.id);
          const existingLocal = localById.get(apiEvent.id);
          if (existingLocal && dirtyIds.has(apiEvent.id)) {
            mapped.push(existingLocal);
          } else {
            const converted = mapApiEventToWorkspaceEvent(apiEvent, existingLocal);
            if (converted !== null) {
              mapped.push(converted);
            }
          }
        }

        for (const localEvent of cached) {
          if (
            dirtyIds.has(localEvent.id) &&
            !deletedIds.has(localEvent.id) &&
            !seenServerIds.has(localEvent.id)
          ) {
            mapped.push(localEvent);
          }
        }

        const sorted = dedupeAndSortEvents(mapped);
        eventsCacheRef.current = { userId: targetUserId, items: sorted };
        setEvents(sorted);
        writeStoredWorkspaceEvents(targetUserId, sorted, instanceIdRef.current);
      } catch {
        // Keep optimistic/cached local events intact when offline or unreachable.
      }
    },
    [apiClient, commitEventsForUser, userId],
  );

  useEffect(() => {
    if (!apiClient) {
      return;
    }
    let cancelled = false;
    void hydrateFromServer(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [apiClient, hydrateFromServer]);

  useEffect(() => {
    if (!apiClient || typeof window === 'undefined') {
      return;
    }
    const handleLiveHint = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown> | undefined>).detail;
      if (!detail || detail.type !== 'SYNC_HINT') {
        return;
      }
      if (detail.entityType === 'calendar_event' || detail.entityType === undefined) {
        void hydrateFromServer();
      }
    };

    window.addEventListener(LIVE_HINT_EVENT_NAME, handleLiveHint);
    return () => {
      window.removeEventListener(LIVE_HINT_EVENT_NAME, handleLiveHint);
    };
  }, [apiClient, hydrateFromServer]);

  useEffect(() => {
    if (!apiClient || typeof window === 'undefined') {
      return;
    }
    const handleOnline = () => {
      void hydrateFromServer();
    };
    const handleVisibilityChange = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        hasPendingOfflineEntityMutations(userId, 'event')
      ) {
        void hydrateFromServer();
      }
    };

    window.addEventListener('online', handleOnline);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    return () => {
      window.removeEventListener('online', handleOnline);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [apiClient, hydrateFromServer, userId]);

  const persistCreatedEvent = useCallback(
    (targetUserId: string, optimisticEvent: WorkspaceCalendarEvent) => {
      if (!apiClient) {
        return;
      }
      const allDay = isAllDayEvent(optimisticEvent);
      const windowSpec = buildEventIsoWindow(
        optimisticEvent.dateIso,
        optimisticEvent.startHour,
        optimisticEvent.startMinute,
        optimisticEvent.durationMinutes,
        allDay,
      );
      if (windowSpec === null) {
        return;
      }

      const payload: CreateCalendarEventInput = {
        id: optimisticEvent.id,
        title: optimisticEvent.title,
        description: optimisticEvent.notes ?? null,
        startAt: windowSpec.startAt,
        endAt: windowSpec.endAt,
        allDay,
        timezone: windowSpec.timezone,
        location: optimisticEvent.location ?? null,
        status: 'confirmed',
      };

      if (isBrowserOffline() || pendingOfflineOpsRef.current?.deleteIds.has(optimisticEvent.id)) {
        enqueueEventMutation(targetUserId, {
          domain: 'event',
          op: 'create',
          entityId: optimisticEvent.id,
          payload,
          clientUpdatedAt: optimisticEvent.updatedAt,
        });
        return;
      }

      void apiClient.calendar
        .createEvent(payload)
        .then((created) => {
          if (
            !mountedRef.current ||
            activeUserIdRef.current !== targetUserId ||
            !isRemoteEnabledRef.current
          ) {
            return;
          }
          eventVersionsRef.current.set(created.id, created.version);

          if (deletedEventIdsRef.current.has(optimisticEvent.id)) {
            void apiClient.calendar.deleteEvent(created.id).catch((error) => {
              if (isRetryableEntityError(error)) {
                enqueueEventMutation(targetUserId, {
                  domain: 'event',
                  op: 'delete',
                  entityId: created.id,
                });
              }
            });
            return;
          }

          if (created.id !== optimisticEvent.id) {
            eventIdAliasRef.current.set(optimisticEvent.id, created.id);
          }

          commitEventsForUser(targetUserId, (previous) => {
            const existing = previous.find(
              (item) => item.id === optimisticEvent.id || item.id === created.id,
            );
            if (!existing) {
              return [...previous];
            }
            if (existing.updatedAt !== optimisticEvent.updatedAt) {
              const merged: WorkspaceCalendarEvent = {
                ...existing,
                id: created.id,
              };
              return previous.map((item) => (item.id === existing.id ? merged : item));
            }
            const mapped = mapApiEventToWorkspaceEvent(created, existing);
            if (mapped === null) {
              return previous.filter((item) => item.id !== existing.id);
            }
            return previous.map((item) => (item.id === existing.id ? mapped : item));
          });
        })
        .catch((error) => {
          if (
            isRetryableEntityError(error) &&
            !deletedEventIdsRef.current.has(optimisticEvent.id)
          ) {
            enqueueEventMutation(targetUserId, {
              domain: 'event',
              op: 'create',
              entityId: optimisticEvent.id,
              payload,
              clientUpdatedAt: optimisticEvent.updatedAt,
            });
          }
        });
    },
    [apiClient, commitEventsForUser, enqueueEventMutation],
  );

  const addEvent = useCallback(
    (input: CreateWorkspaceEventInput): WorkspaceCalendarEvent | null => {
      const cleanTitle = input.title.trim();
      if (cleanTitle.length === 0) {
        return null;
      }
      const validDate = parseLocalDateIso(input.dateIso);
      if (validDate === null) {
        return null;
      }

      const now = new Date().toISOString();
      const targetUserId = userId;
      const clampedDuration = clampDurationMinutes(input.durationMinutes ?? 60);
      const allDay = Boolean(input.allDay) || clampedDuration >= ALL_DAY_DURATION_THRESHOLD_MINUTES;
      const nextEvent: WorkspaceCalendarEvent = {
        id: generateEventId('evt'),
        title: cleanTitle,
        dateIso: toLocalDateIso(validDate),
        startHour: allDay ? 0 : clampHour(input.startHour),
        startMinute: allDay ? 0 : snapMinuteToQuarter(input.startMinute ?? 0),
        durationMinutes: allDay ? 1440 : clampedDuration,
        ...(allDay ? { allDay: true } : {}),
        notes: input.notes?.trim() ? input.notes.trim() : null,
        location: input.location?.trim() ? input.location.trim() : null,
        colorTone: isCalendarEventTone(input.colorTone) ? input.colorTone : 'accent',
        createdAt: now,
        updatedAt: now,
      };

      mutationEpochRef.current += 1;
      commitEvents((previous) => [...previous, nextEvent]);
      persistCreatedEvent(targetUserId, nextEvent);

      return nextEvent;
    },
    [commitEvents, persistCreatedEvent, userId],
  );

  const updateEvent = useCallback(
    (eventId: string, patch: UpdateWorkspaceEventPatch) => {
      const now = new Date().toISOString();
      const targetUserId = userId;
      let updatedEvent: WorkspaceCalendarEvent | null = null;

      mutationEpochRef.current += 1;
      commitEvents((previous) =>
        previous.map((item) => {
          if (item.id !== eventId) {
            return item;
          }
          const nextTitle =
            patch.title !== undefined ? patch.title.trim() || item.title : item.title;
          const nextDate =
            patch.dateIso !== undefined && parseLocalDateIso(patch.dateIso) !== null
              ? toLocalDateIso(parseLocalDateIso(patch.dateIso) as Date)
              : item.dateIso;
          const nextDurationRaw =
            patch.durationMinutes !== undefined
              ? clampDurationMinutes(patch.durationMinutes)
              : item.durationMinutes;
          const nextAllDay =
            patch.allDay !== undefined
              ? patch.allDay
              : isAllDayEvent({ allDay: item.allDay, durationMinutes: nextDurationRaw });
          const nextStartHour = nextAllDay
            ? 0
            : patch.startHour !== undefined
              ? clampHour(patch.startHour)
              : item.startHour;
          const nextStartMinute = nextAllDay
            ? 0
            : patch.startMinute !== undefined
              ? snapMinuteToQuarter(patch.startMinute)
              : item.startMinute;
          const nextDuration = nextAllDay
            ? 1440
            : patch.durationMinutes !== undefined
              ? nextDurationRaw
              : item.durationMinutes >= ALL_DAY_DURATION_THRESHOLD_MINUTES
                ? 60
                : item.durationMinutes;
          const nextNotes =
            patch.notes !== undefined
              ? patch.notes?.trim()
                ? patch.notes.trim()
                : null
              : item.notes;
          const nextLocation =
            patch.location !== undefined
              ? patch.location?.trim()
                ? patch.location.trim()
                : null
              : item.location;
          const nextTone =
            patch.colorTone !== undefined && isCalendarEventTone(patch.colorTone)
              ? patch.colorTone
              : item.colorTone;

          const nextItem: WorkspaceCalendarEvent = {
            ...item,
            title: nextTitle,
            dateIso: nextDate,
            startHour: nextStartHour,
            startMinute: nextStartMinute,
            durationMinutes: nextDuration,
            allDay: nextAllDay ? true : undefined,
            notes: nextNotes,
            location: nextLocation,
            colorTone: nextTone,
            updatedAt: now,
          };
          updatedEvent = nextItem;
          return nextItem;
        }),
      );

      if (!apiClient || updatedEvent === null) {
        return;
      }

      const resolvedUpdatedEvent: WorkspaceCalendarEvent = updatedEvent;
      const apiPatch: UpdateCalendarEventInput = {
        clientUpdatedAt: now,
      };
      let hasServerField = false;

      if (patch.title !== undefined) {
        apiPatch.title = resolvedUpdatedEvent.title;
        hasServerField = true;
      }
      if (patch.notes !== undefined) {
        apiPatch.description = resolvedUpdatedEvent.notes ?? null;
        hasServerField = true;
      }
      if (patch.location !== undefined) {
        apiPatch.location = resolvedUpdatedEvent.location ?? null;
        hasServerField = true;
      }
      if (
        patch.dateIso !== undefined ||
        patch.startHour !== undefined ||
        patch.startMinute !== undefined ||
        patch.durationMinutes !== undefined ||
        patch.allDay !== undefined
      ) {
        const allDay = isAllDayEvent(resolvedUpdatedEvent);
        const windowSpec = buildEventIsoWindow(
          resolvedUpdatedEvent.dateIso,
          resolvedUpdatedEvent.startHour,
          resolvedUpdatedEvent.startMinute,
          resolvedUpdatedEvent.durationMinutes,
          allDay,
        );
        if (windowSpec !== null) {
          apiPatch.startAt = windowSpec.startAt;
          apiPatch.endAt = windowSpec.endAt;
          apiPatch.allDay = allDay;
          apiPatch.timezone = windowSpec.timezone;
          hasServerField = true;
        }
      }

      if (!hasServerField) {
        return;
      }

      const remoteId = eventIdAliasRef.current.get(eventId) ?? eventId;
      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueEventMutation(targetUserId, {
          domain: 'event',
          op: 'update',
          entityId: remoteId,
          patch: apiPatch,
        });
        return;
      }
      void apiClient.calendar
        .updateEvent(remoteId, apiPatch)
        .then((serverEvent) => {
          if (
            !mountedRef.current ||
            activeUserIdRef.current !== targetUserId ||
            !isRemoteEnabledRef.current
          ) {
            return;
          }
          eventVersionsRef.current.set(serverEvent.id, serverEvent.version);
          commitEventsForUser(targetUserId, (previous) =>
            previous
              .map((item) => {
                if (item.id !== eventId && item.id !== serverEvent.id) {
                  return item;
                }
                if (item.updatedAt !== now) {
                  return item;
                }
                return mapApiEventToWorkspaceEvent(serverEvent, item);
              })
              .filter((item): item is WorkspaceCalendarEvent => item !== null),
          );
        })
        .catch((error) => {
          if (isRetryableEntityError(error)) {
            enqueueEventMutation(targetUserId, {
              domain: 'event',
              op: 'update',
              entityId: remoteId,
              patch: apiPatch,
            });
          }
        });
    },
    [apiClient, commitEvents, commitEventsForUser, enqueueEventMutation, userId],
  );

  const deleteEvent = useCallback(
    (eventId: string) => {
      const targetUserId = userId;
      const remoteId = eventIdAliasRef.current.get(eventId) ?? eventId;
      deletedEventIdsRef.current.add(eventId);
      deletedEventIdsRef.current.add(remoteId);
      mutationEpochRef.current += 1;
      commitEvents((previous) => previous.filter((item) => item.id !== eventId));

      if (!apiClient) {
        return;
      }

      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueEventMutation(targetUserId, {
          domain: 'event',
          op: 'delete',
          entityId: remoteId,
        });
        return;
      }

      void apiClient.calendar.deleteEvent(remoteId).catch((error) => {
        if (isRetryableEntityError(error)) {
          enqueueEventMutation(targetUserId, {
            domain: 'event',
            op: 'delete',
            entityId: remoteId,
          });
        }
      });
    },
    [apiClient, commitEvents, enqueueEventMutation, userId],
  );

  /** Undo for deleteEvent: restores the exact snapshot (no-op if it already exists). */
  const reinsertEvent = useCallback(
    (snapshot: WorkspaceCalendarEvent) => {
      const remoteId = eventIdAliasRef.current.get(snapshot.id);
      deletedEventIdsRef.current.delete(snapshot.id);
      if (remoteId) {
        deletedEventIdsRef.current.delete(remoteId);
      }
      let inserted = false;

      mutationEpochRef.current += 1;
      commitEvents((previous) => {
        if (previous.some((item) => item.id === snapshot.id)) {
          return [...previous];
        }
        inserted = true;
        return [...previous, snapshot];
      });

      if (inserted) {
        persistCreatedEvent(userId, snapshot);
      }
    },
    [commitEvents, persistCreatedEvent, userId],
  );

  return {
    events,
    addEvent,
    updateEvent,
    deleteEvent,
    reinsertEvent,
  };
}
