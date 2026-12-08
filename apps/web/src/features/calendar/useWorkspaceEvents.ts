import type { CreateCalendarEventInput, UpdateCalendarEventInput } from '@cedar/api-client/lite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOptionalAuthState } from '../../lib/auth-context';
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
import {
  ALL_DAY_DURATION_THRESHOLD_MINUTES,
  type CalendarEventMinute,
  type CalendarEventTone,
  type CreateWorkspaceEventInput,
  EVENTS_SYNC_EVENT,
  MAX_ALL_DAY_SPAN_DAYS,
  type MaterializedCalendarEvent,
  type UpdateWorkspaceEventPatch,
  type WorkspaceCalendarEvent,
  addDaysToDateIso,
  buildEventIsoWindow,
  buildEventsStorageKey,
  buildHydrationWindow,
  clampDurationMinutes,
  clampHour,
  dedupeAndSortEvents,
  diffDateIsoDays,
  expandWorkspaceEventsForAgenda,
  expandWorkspaceEventsForWindow,
  formatEventTime24,
  generateEventId,
  getAllDaySpanDays,
  isAllDayEvent,
  isCalendarEventTone,
  mapApiEventToWorkspaceEvent,
  normalizeRecurrenceRule,
  normalizeReminderMinutes,
  normalizeSourceNoteId,
  normalizeSourceQuote,
  normalizeSpanDays,
  parseLocalDateIso,
  readStoredWorkspaceEvents,
  snapMinuteToQuarter,
  toLocalDateIso,
  writeStoredWorkspaceEvents,
} from './calendar-date-utils';

export {
  ALL_DAY_DURATION_THRESHOLD_MINUTES,
  MAX_ALL_DAY_SPAN_DAYS,
  type CalendarEventMinute,
  type CalendarEventTone,
  type CreateWorkspaceEventInput,
  type MaterializedCalendarEvent,
  type UpdateWorkspaceEventPatch,
  type WorkspaceCalendarEvent,
  addDaysToDateIso,
  buildEventIsoWindow,
  clampDurationMinutes,
  clampHour,
  diffDateIsoDays,
  expandWorkspaceEventsForAgenda,
  expandWorkspaceEventsForWindow,
  formatEventTime24,
  generateEventId,
  getAllDaySpanDays,
  isAllDayEvent,
  mapApiEventToWorkspaceEvent,
  normalizeSpanDays,
  parseLocalDateIso,
  readStoredWorkspaceEvents,
  snapMinuteToQuarter,
  toLocalDateIso,
  writeStoredWorkspaceEvents,
};

export interface UseWorkspaceEventsResult {
  readonly events: readonly WorkspaceCalendarEvent[];
  readonly addEvent: (input: CreateWorkspaceEventInput) => WorkspaceCalendarEvent | null;
  readonly updateEvent: (eventId: string, patch: UpdateWorkspaceEventPatch) => void;
  readonly deleteEvent: (eventId: string) => void;
  readonly reinsertEvent: (snapshot: WorkspaceCalendarEvent) => void;
}

export function useWorkspaceEvents(userId: string): UseWorkspaceEventsResult {
  const auth = useOptionalAuthState();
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
      const spanDays = allDay ? getAllDaySpanDays(optimisticEvent) : undefined;
      const windowSpec = buildEventIsoWindow(
        optimisticEvent.dateIso,
        optimisticEvent.startHour,
        optimisticEvent.startMinute,
        optimisticEvent.durationMinutes,
        allDay,
        spanDays,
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
        reminderMinutesBefore: optimisticEvent.reminderMinutesBefore ?? null,
        recurrenceRule: optimisticEvent.recurrenceRule ?? null,
        sourceNoteId: optimisticEvent.sourceNoteId ?? null,
        sourceQuote: optimisticEvent.sourceQuote ?? null,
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
      const rawDuration = input.durationMinutes ?? 60;
      const explicitSpanDays =
        typeof input.spanDays === 'number' && Number.isFinite(input.spanDays)
          ? normalizeSpanDays(input.spanDays)
          : undefined;
      const allDay =
        Boolean(input.allDay) ||
        (explicitSpanDays !== undefined && explicitSpanDays > 1) ||
        rawDuration >= ALL_DAY_DURATION_THRESHOLD_MINUTES;
      const resolvedSpanDays = allDay
        ? (explicitSpanDays ??
          (rawDuration > 1440 ? normalizeSpanDays(Math.round(rawDuration / 1440)) : 1))
        : 1;
      const clampedDuration = allDay ? resolvedSpanDays * 1440 : clampDurationMinutes(rawDuration);
      const nextEvent: WorkspaceCalendarEvent = {
        id: generateEventId('evt'),
        title: cleanTitle,
        dateIso: toLocalDateIso(validDate),
        startHour: allDay ? 0 : clampHour(input.startHour),
        startMinute: allDay ? 0 : snapMinuteToQuarter(input.startMinute ?? 0),
        durationMinutes: clampedDuration,
        ...(allDay ? { allDay: true, spanDays: resolvedSpanDays } : {}),
        notes: input.notes?.trim() ? input.notes.trim() : null,
        location: input.location?.trim() ? input.location.trim() : null,
        colorTone: isCalendarEventTone(input.colorTone) ? input.colorTone : 'accent',
        reminderMinutesBefore: normalizeReminderMinutes(input.reminderMinutesBefore),
        recurrenceRule: normalizeRecurrenceRule(input.recurrenceRule),
        sourceNoteId: normalizeSourceNoteId(input.sourceNoteId),
        sourceQuote: normalizeSourceQuote(input.sourceQuote),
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
          const rawPatchDuration =
            patch.durationMinutes !== undefined && Number.isFinite(patch.durationMinutes)
              ? patch.durationMinutes
              : item.durationMinutes;
          const explicitPatchSpanDays =
            patch.spanDays !== undefined && Number.isFinite(patch.spanDays)
              ? normalizeSpanDays(patch.spanDays)
              : undefined;
          const nextAllDay =
            patch.allDay !== undefined
              ? patch.allDay
              : isAllDayEvent({
                  allDay: item.allDay,
                  spanDays: explicitPatchSpanDays ?? item.spanDays,
                  durationMinutes: rawPatchDuration,
                });
          const nextSpanDays = nextAllDay
            ? (explicitPatchSpanDays ??
              (patch.durationMinutes !== undefined && patch.durationMinutes > 1440
                ? normalizeSpanDays(Math.round(patch.durationMinutes / 1440))
                : getAllDaySpanDays(item)))
            : undefined;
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
            ? (nextSpanDays ?? 1) * 1440
            : patch.durationMinutes !== undefined
              ? clampDurationMinutes(patch.durationMinutes)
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
          const nextReminderMinutesBefore =
            patch.reminderMinutesBefore !== undefined
              ? normalizeReminderMinutes(patch.reminderMinutesBefore)
              : (item.reminderMinutesBefore ?? null);
          const nextRecurrenceRule =
            patch.recurrenceRule !== undefined
              ? normalizeRecurrenceRule(patch.recurrenceRule)
              : (item.recurrenceRule ?? null);
          const nextSourceNoteId =
            patch.sourceNoteId !== undefined
              ? normalizeSourceNoteId(patch.sourceNoteId)
              : (item.sourceNoteId ?? null);
          const nextSourceQuote =
            patch.sourceQuote !== undefined
              ? normalizeSourceQuote(patch.sourceQuote)
              : (item.sourceQuote ?? null);

          const nextItem: WorkspaceCalendarEvent = {
            ...item,
            title: nextTitle,
            dateIso: nextDate,
            startHour: nextStartHour,
            startMinute: nextStartMinute,
            durationMinutes: nextDuration,
            allDay: nextAllDay ? true : undefined,
            spanDays: nextAllDay ? nextSpanDays : undefined,
            notes: nextNotes,
            location: nextLocation,
            colorTone: nextTone,
            reminderMinutesBefore: nextReminderMinutesBefore,
            recurrenceRule: nextRecurrenceRule,
            sourceNoteId: nextSourceNoteId,
            sourceQuote: nextSourceQuote,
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
      if (patch.reminderMinutesBefore !== undefined) {
        apiPatch.reminderMinutesBefore = resolvedUpdatedEvent.reminderMinutesBefore ?? null;
        hasServerField = true;
      }
      if (patch.recurrenceRule !== undefined) {
        apiPatch.recurrenceRule = resolvedUpdatedEvent.recurrenceRule ?? null;
        hasServerField = true;
      }
      if (
        patch.dateIso !== undefined ||
        patch.startHour !== undefined ||
        patch.startMinute !== undefined ||
        patch.durationMinutes !== undefined ||
        patch.allDay !== undefined ||
        patch.spanDays !== undefined
      ) {
        const allDay = isAllDayEvent(resolvedUpdatedEvent);
        const spanDays = allDay ? getAllDaySpanDays(resolvedUpdatedEvent) : undefined;
        const windowSpec = buildEventIsoWindow(
          resolvedUpdatedEvent.dateIso,
          resolvedUpdatedEvent.startHour,
          resolvedUpdatedEvent.startMinute,
          resolvedUpdatedEvent.durationMinutes,
          allDay,
          spanDays,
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
