import type {
  CreateInMindInput,
  InMindItem,
  InMindStatus,
  UpdateInMindInput,
} from '@cedar/api-client/lite';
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
import { isRecord } from '../../lib/runtime-utils';

export interface WorkspaceInMindItem {
  readonly id: string;
  readonly title: string;
  readonly context: string | null;
  readonly status: InMindStatus;
  readonly nudgeIntervalDays: number;
  readonly nextNudgeAt: string | null;
  readonly nudgeCount: number;
  readonly ignoredNudgeCount: number;
  readonly sourceNoteId: string | null;
  readonly sourceQuote: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateWorkspaceInMindInput {
  readonly title: string;
  readonly context?: string | null;
  readonly nudgeIntervalDays?: number;
  readonly sourceNoteId?: string | null;
  readonly sourceQuote?: string | null;
}

export interface UpdateWorkspaceInMindPatch {
  readonly title?: string;
  readonly context?: string | null;
  readonly nudgeIntervalDays?: number;
}

export interface UseInMindItemsResult {
  readonly items: readonly WorkspaceInMindItem[];
  readonly isLoading: boolean;
  readonly refresh: () => Promise<void>;
  readonly addItem: (input: CreateWorkspaceInMindInput) => WorkspaceInMindItem | null;
  readonly updateItem: (itemId: string, patch: UpdateWorkspaceInMindPatch) => Promise<void>;
  readonly scheduleToday: (itemId: string, dueAt?: string) => Promise<string | null>;
  readonly snoozeItem: (itemId: string, days?: number) => Promise<void>;
  readonly completeItem: (itemId: string) => Promise<void>;
  readonly deleteItem: (itemId: string) => Promise<void>;
}

export const IN_MIND_STORAGE_PREFIX = 'cedar-workspace-inmind-v1';
export const IN_MIND_SYNC_EVENT = 'cedar-workspace-inmind-updated';

const DEFAULT_NUDGE_INTERVAL_DAYS = 3;
const MS_PER_DAY = 86_400_000;
const VALID_IN_MIND_STATUSES: readonly InMindStatus[] = [
  'proposed',
  'active',
  'snoozed',
  'scheduled',
  'done',
  'archived',
  'dismissed',
];

function buildInMindStorageKey(userId: string): string {
  return `${IN_MIND_STORAGE_PREFIX}:${userId || 'local'}`;
}

export function generateInMindId(prefix = 'inmind'): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function isInMindStatus(value: unknown): value is InMindStatus {
  return typeof value === 'string' && (VALID_IN_MIND_STATUSES as readonly string[]).includes(value);
}

function isOpenInMindStatus(status: InMindStatus): boolean {
  return status === 'proposed' || status === 'active' || status === 'snoozed';
}

function clampNudgeIntervalDays(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_NUDGE_INTERVAL_DAYS;
  }
  return Math.max(1, Math.min(60, Math.round(value)));
}

function sanitizeInMindItem(raw: unknown): WorkspaceInMindItem | null {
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

  const status: InMindStatus = isInMindStatus(raw.status) ? raw.status : 'active';
  const now = new Date().toISOString();

  return {
    id: raw.id,
    title,
    context: typeof raw.context === 'string' && raw.context.trim().length > 0 ? raw.context : null,
    status,
    nudgeIntervalDays: clampNudgeIntervalDays(
      typeof raw.nudgeIntervalDays === 'number' ? raw.nudgeIntervalDays : undefined,
    ),
    nextNudgeAt:
      typeof raw.nextNudgeAt === 'string' && raw.nextNudgeAt.trim().length > 0
        ? raw.nextNudgeAt
        : null,
    nudgeCount:
      typeof raw.nudgeCount === 'number' && Number.isFinite(raw.nudgeCount) && raw.nudgeCount >= 0
        ? Math.trunc(raw.nudgeCount)
        : 0,
    ignoredNudgeCount:
      typeof raw.ignoredNudgeCount === 'number' &&
      Number.isFinite(raw.ignoredNudgeCount) &&
      raw.ignoredNudgeCount >= 0
        ? Math.trunc(raw.ignoredNudgeCount)
        : 0,
    sourceNoteId: typeof raw.sourceNoteId === 'string' ? raw.sourceNoteId : null,
    sourceQuote:
      typeof raw.sourceQuote === 'string' && raw.sourceQuote.trim().length > 0
        ? raw.sourceQuote.trim()
        : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
  };
}

function dedupeInMindItems(items: readonly WorkspaceInMindItem[]): WorkspaceInMindItem[] {
  const seen = new Set<string>();
  const deduped: WorkspaceInMindItem[] = [];
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      deduped.push(item);
    }
  }
  return deduped;
}

function mapApiInMindToWorkspace(item: InMindItem): WorkspaceInMindItem {
  return {
    id: item.id,
    title: item.title.trim(),
    context:
      typeof item.context === 'string' && item.context.trim().length > 0 ? item.context : null,
    status: item.status,
    nudgeIntervalDays: clampNudgeIntervalDays(item.nudgeIntervalDays),
    nextNudgeAt: item.nextNudgeAt ?? null,
    nudgeCount: item.nudgeCount,
    ignoredNudgeCount: item.ignoredNudgeCount,
    sourceNoteId: item.sourceNoteId ?? null,
    sourceQuote:
      typeof item.sourceQuote === 'string' && item.sourceQuote.trim().length > 0
        ? item.sourceQuote.trim()
        : null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function readStoredInMindItems(userId: string): WorkspaceInMindItem[] {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(buildInMindStorageKey(userId));
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seen = new Set<string>();
    const results: WorkspaceInMindItem[] = [];
    for (const entry of parsed) {
      const sanitized = sanitizeInMindItem(entry);
      if (sanitized && isOpenInMindStatus(sanitized.status) && !seen.has(sanitized.id)) {
        seen.add(sanitized.id);
        results.push(sanitized);
      }
    }
    return results;
  } catch {
    return [];
  }
}

export function writeStoredInMindItems(
  userId: string,
  items: readonly WorkspaceInMindItem[],
  sourceId?: symbol,
): void {
  if (typeof window === 'undefined') {
    return;
  }
  const key = buildInMindStorageKey(userId);
  try {
    window.localStorage.setItem(key, JSON.stringify(items));
    window.dispatchEvent(new CustomEvent(IN_MIND_SYNC_EVENT, { detail: { key, sourceId, items } }));
  } catch {
    // Ignore storage write errors in restricted browsing modes.
  }
}

export function useInMindItems(userId: string): UseInMindItemsResult {
  const auth = useOptionalAuthState();
  const clients = useOptionalClients();
  const isRemoteEnabled = Boolean(
    auth?.status === 'authenticated' &&
      auth.user?.id &&
      userId === auth.user.id &&
      clients?.apiClient,
  );
  const apiClient = isRemoteEnabled ? (clients?.apiClient ?? null) : null;

  const storageKey = buildInMindStorageKey(userId);
  const [items, setItems] = useState<WorkspaceInMindItem[]>(() => readStoredInMindItems(userId));
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const mountedRef = useRef(true);
  const itemsCacheRef = useRef<Map<string, WorkspaceInMindItem[]>>(new Map([[userId, items]]));
  const instanceIdRef = useRef<symbol>(Symbol('useInMindItems'));
  const lastHydratedUserIdRef = useRef(userId);
  const activeUserIdRef = useRef(userId);
  activeUserIdRef.current = userId;
  const isRemoteEnabledRef = useRef(isRemoteEnabled);
  isRemoteEnabledRef.current = isRemoteEnabled;
  const mutationEpochRef = useRef(0);
  const itemIdAliasRef = useRef<Map<string, string>>(new Map());
  const closedItemIdsRef = useRef<Set<string>>(new Set());
  const deletedItemIdsRef = useRef<Set<string>>(new Set());
  const pendingOfflineOpsRef = useRef<PendingOfflineOpSets | null>(null);
  if (pendingOfflineOpsRef.current === null) {
    pendingOfflineOpsRef.current = extractPendingOfflineOpSets(
      readOfflineEntityQueue(userId),
      'in_mind',
    );
  }

  const enqueueInMindMutation = useCallback(
    (targetUserId: string, input: Parameters<typeof enqueueOfflineEntityMutation>[1]): void => {
      const nextEntries = enqueueOfflineEntityMutation(targetUserId, input);
      if (activeUserIdRef.current === targetUserId) {
        pendingOfflineOpsRef.current = extractPendingOfflineOpSets(nextEntries, 'in_mind');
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
    itemIdAliasRef.current.clear();
    closedItemIdsRef.current.clear();
    deletedItemIdsRef.current.clear();
    pendingOfflineOpsRef.current = extractPendingOfflineOpSets(
      readOfflineEntityQueue(userId),
      'in_mind',
    );
    const hydrated = readStoredInMindItems(userId);
    itemsCacheRef.current.set(userId, hydrated);
    setItems(hydrated);
  }, [userId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const queueStorageKey = `${OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX}${userId}`;
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey) {
        const next = readStoredInMindItems(userId);
        itemsCacheRef.current.set(userId, next);
        setItems(next);
      }
      if (event.key === null || event.key === queueStorageKey) {
        pendingOfflineOpsRef.current = extractPendingOfflineOpSets(
          readOfflineEntityQueue(userId),
          'in_mind',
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
        pendingOfflineOpsRef.current = extractPendingOfflineOpSets(entries, 'in_mind');
      }
    };
    const handleInternalSync = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          readonly key?: string;
          readonly sourceId?: symbol;
          readonly items?: readonly WorkspaceInMindItem[];
        }>
      ).detail;
      if (detail?.sourceId === instanceIdRef.current) {
        return;
      }
      if (!detail?.key || detail.key === storageKey) {
        const next = Array.isArray(detail?.items)
          ? [...detail.items]
          : readStoredInMindItems(userId);
        itemsCacheRef.current.set(userId, next);
        setItems(next);
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(IN_MIND_SYNC_EVENT, handleInternalSync);
    window.addEventListener(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, handleQueueSync);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(IN_MIND_SYNC_EVENT, handleInternalSync);
      window.removeEventListener(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, handleQueueSync);
    };
  }, [storageKey, userId]);

  // StrictMode-safe commit: computes next state from in-memory cache without re-parsing storage.
  const commitItemsForUser = useCallback(
    (
      targetUserId: string,
      updater: (previous: readonly WorkspaceInMindItem[]) => WorkspaceInMindItem[],
    ): WorkspaceInMindItem[] => {
      const current =
        itemsCacheRef.current.get(targetUserId) ?? readStoredInMindItems(targetUserId);
      const deduped = dedupeInMindItems(updater(current)).filter((item) =>
        isOpenInMindStatus(item.status),
      );
      itemsCacheRef.current.set(targetUserId, deduped);
      setItems(deduped);
      writeStoredInMindItems(targetUserId, deduped, instanceIdRef.current);
      return deduped;
    },
    [],
  );

  const commitItems = useCallback(
    (updater: (previous: readonly WorkspaceInMindItem[]) => WorkspaceInMindItem[]) => {
      return commitItemsForUser(userId, updater);
    },
    [commitItemsForUser, userId],
  );

  const refreshInternal = useCallback(
    async (isCancelled?: () => boolean): Promise<void> => {
      if (!apiClient) {
        setItems(readStoredInMindItems(userId));
        return;
      }

      const targetUserId = userId;
      const requestEpoch = mutationEpochRef.current;
      if (mountedRef.current) {
        setIsLoading(true);
      }

      try {
        if (!isBrowserOffline() && hasPendingOfflineEntityMutations(targetUserId, 'in_mind')) {
          await replayOfflineEntityQueue({
            userId: targetUserId,
            domain: 'in_mind',
            apiClient,
            idAliasMap: itemIdAliasRef.current,
            onEntityIdRemapped: (localId, remoteId) => {
              if (!mountedRef.current || activeUserIdRef.current !== targetUserId) {
                return;
              }
              itemIdAliasRef.current.set(localId, remoteId);
              if (closedItemIdsRef.current.has(localId)) {
                closedItemIdsRef.current.add(remoteId);
              }
              if (deletedItemIdsRef.current.has(localId)) {
                deletedItemIdsRef.current.add(remoteId);
              }
              commitItemsForUser(targetUserId, (previous) =>
                previous.map((entry) =>
                  entry.id === localId ? { ...entry, id: remoteId } : entry,
                ),
              );
            },
            onInMindReconciled: (localId, serverItem, meta) => {
              if (!mountedRef.current || activeUserIdRef.current !== targetUserId) {
                return;
              }
              if (serverItem.id !== localId) {
                itemIdAliasRef.current.set(localId, serverItem.id);
              }
              commitItemsForUser(targetUserId, (previous) =>
                previous.map((entry) => {
                  if (entry.id !== localId && entry.id !== serverItem.id) {
                    return entry;
                  }
                  if (meta.clientUpdatedAt && entry.updatedAt !== meta.clientUpdatedAt) {
                    return { ...entry, id: serverItem.id };
                  }
                  return mapApiInMindToWorkspace(serverItem);
                }),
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

        const response = await apiClient.inMind.list({ status: 'open' });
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

        const localItems =
          itemsCacheRef.current.get(targetUserId) ?? readStoredInMindItems(targetUserId);
        const localById = new Map(localItems.map((entry) => [entry.id, entry] as const));
        const { dirtyIds, deletedIds } = getPendingEntitySets(targetUserId, 'in_mind');

        const seenServerIds = new Set<string>();
        const serverMapped: WorkspaceInMindItem[] = [];
        for (const entry of response.items) {
          if (
            entry.deletedAt !== null ||
            !isOpenInMindStatus(entry.status) ||
            deletedIds.has(entry.id)
          ) {
            continue;
          }
          seenServerIds.add(entry.id);
          const existingLocal = localById.get(entry.id);
          if (existingLocal && dirtyIds.has(entry.id)) {
            serverMapped.push(existingLocal);
          } else {
            serverMapped.push(mapApiInMindToWorkspace(entry));
          }
        }

        const unsyncedLocalCreates = localItems.filter(
          (entry) =>
            !seenServerIds.has(entry.id) &&
            !deletedIds.has(entry.id) &&
            dirtyIds.has(entry.id) &&
            isOpenInMindStatus(entry.status),
        );

        const mapped = dedupeInMindItems([...unsyncedLocalCreates, ...serverMapped]);
        itemsCacheRef.current.set(targetUserId, mapped);
        setItems(mapped);
        writeStoredInMindItems(targetUserId, mapped, instanceIdRef.current);
      } catch {
        // Keep optimistic/cached local items intact when offline or unreachable.
      } finally {
        if (!isCancelled?.() && mountedRef.current && activeUserIdRef.current === targetUserId) {
          setIsLoading(false);
        }
      }
    },
    [apiClient, commitItemsForUser, userId],
  );

  const refresh = useCallback(async (): Promise<void> => {
    await refreshInternal();
  }, [refreshInternal]);

  useEffect(() => {
    if (!apiClient) {
      setIsLoading(false);
      return;
    }
    let cancelled = false;
    void refreshInternal(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [apiClient, refreshInternal]);

  useEffect(() => {
    if (!apiClient || typeof window === 'undefined') {
      return;
    }
    const handleLiveHint = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown> | undefined>).detail;
      if (!detail || detail.type !== 'SYNC_HINT') {
        return;
      }
      if (detail.entityType === 'in_mind' || detail.entityType === undefined) {
        void refreshInternal();
      }
    };

    window.addEventListener(LIVE_HINT_EVENT_NAME, handleLiveHint);
    return () => {
      window.removeEventListener(LIVE_HINT_EVENT_NAME, handleLiveHint);
    };
  }, [apiClient, refreshInternal]);

  useEffect(() => {
    if (!apiClient || typeof window === 'undefined') {
      return;
    }
    const handleOnline = () => {
      void refreshInternal();
    };
    const handleVisibilityChange = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        hasPendingOfflineEntityMutations(userId, 'in_mind')
      ) {
        void refreshInternal();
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
  }, [apiClient, refreshInternal, userId]);

  const addItem = useCallback(
    (input: CreateWorkspaceInMindInput): WorkspaceInMindItem | null => {
      const cleanTitle = input.title.trim();
      if (cleanTitle.length === 0) {
        return null;
      }

      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      const targetUserId = userId;
      const nudgeIntervalDays = clampNudgeIntervalDays(input.nudgeIntervalDays);
      const nextItem: WorkspaceInMindItem = {
        id: generateInMindId('inmind'),
        title: cleanTitle,
        context: input.context?.trim() ? input.context.trim() : null,
        status: 'active',
        nudgeIntervalDays,
        nextNudgeAt: new Date(nowMs + nudgeIntervalDays * MS_PER_DAY).toISOString(),
        nudgeCount: 0,
        ignoredNudgeCount: 0,
        sourceNoteId: input.sourceNoteId ?? null,
        sourceQuote: input.sourceQuote?.trim() ? input.sourceQuote.trim() : null,
        createdAt: now,
        updatedAt: now,
      };

      mutationEpochRef.current += 1;
      commitItems((previous) => [nextItem, ...previous]);

      if (apiClient) {
        const payload: CreateInMindInput = {
          id: nextItem.id,
          title: nextItem.title,
          context: nextItem.context,
          nudgeIntervalDays: nextItem.nudgeIntervalDays,
          sourceNoteId: nextItem.sourceNoteId,
          sourceQuote: nextItem.sourceQuote,
        };

        if (isBrowserOffline() || pendingOfflineOpsRef.current?.deleteIds.has(nextItem.id)) {
          enqueueInMindMutation(targetUserId, {
            domain: 'in_mind',
            op: 'create',
            entityId: nextItem.id,
            payload,
            clientUpdatedAt: nextItem.updatedAt,
          });
        } else {
          void apiClient.inMind
            .create(payload)
            .then((created) => {
              if (
                !mountedRef.current ||
                activeUserIdRef.current !== targetUserId ||
                !isRemoteEnabledRef.current
              ) {
                return;
              }
              if (deletedItemIdsRef.current.has(nextItem.id)) {
                void apiClient.inMind.delete(created.id).catch((error) => {
                  if (isRetryableEntityError(error)) {
                    enqueueInMindMutation(targetUserId, {
                      domain: 'in_mind',
                      op: 'delete',
                      entityId: created.id,
                    });
                  }
                });
                return;
              }
              if (created.id !== nextItem.id) {
                itemIdAliasRef.current.set(nextItem.id, created.id);
              }
              if (closedItemIdsRef.current.has(nextItem.id)) {
                return;
              }

              commitItemsForUser(targetUserId, (previous) => {
                const existing = previous.find(
                  (entry) => entry.id === nextItem.id || entry.id === created.id,
                );
                if (!existing) {
                  return [...previous];
                }
                if (existing.updatedAt !== nextItem.updatedAt) {
                  const merged: WorkspaceInMindItem = { ...existing, id: created.id };
                  return previous.map((entry) => (entry.id === existing.id ? merged : entry));
                }
                const mapped = mapApiInMindToWorkspace(created);
                return previous.map((entry) => (entry.id === existing.id ? mapped : entry));
              });
            })
            .catch((error) => {
              if (isRetryableEntityError(error) && !deletedItemIdsRef.current.has(nextItem.id)) {
                enqueueInMindMutation(targetUserId, {
                  domain: 'in_mind',
                  op: 'create',
                  entityId: nextItem.id,
                  payload,
                  clientUpdatedAt: nextItem.updatedAt,
                });
              }
            });
        }
      }

      return nextItem;
    },
    [apiClient, commitItems, commitItemsForUser, enqueueInMindMutation, userId],
  );

  const updateItem = useCallback(
    async (itemId: string, patch: UpdateWorkspaceInMindPatch): Promise<void> => {
      const now = new Date().toISOString();
      const targetUserId = userId;
      let updatedItem: WorkspaceInMindItem | null = null;

      mutationEpochRef.current += 1;
      commitItems((previous) =>
        previous.map((entry) => {
          if (entry.id !== itemId) {
            return entry;
          }
          const nextTitle =
            patch.title !== undefined ? patch.title.trim() || entry.title : entry.title;
          const nextContext =
            patch.context !== undefined
              ? patch.context?.trim()
                ? patch.context.trim()
                : null
              : entry.context;
          const nextInterval =
            patch.nudgeIntervalDays !== undefined
              ? clampNudgeIntervalDays(patch.nudgeIntervalDays)
              : entry.nudgeIntervalDays;
          const nextItem: WorkspaceInMindItem = {
            ...entry,
            title: nextTitle,
            context: nextContext,
            nudgeIntervalDays: nextInterval,
            updatedAt: now,
          };
          updatedItem = nextItem;
          return nextItem;
        }),
      );

      if (!apiClient || updatedItem === null) {
        return;
      }

      const resolved: WorkspaceInMindItem = updatedItem;
      const remoteId = itemIdAliasRef.current.get(itemId) ?? itemId;
      if (pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueInMindMutation(targetUserId, {
          domain: 'in_mind',
          op: 'create',
          entityId: remoteId,
          payload: {
            id: remoteId,
            title: resolved.title,
            context: resolved.context,
            nudgeIntervalDays: resolved.nudgeIntervalDays,
            sourceNoteId: resolved.sourceNoteId,
            sourceQuote: resolved.sourceQuote,
          },
          clientUpdatedAt: now,
        });
        return;
      }

      if (isBrowserOffline()) {
        return;
      }

      const apiPatch: UpdateInMindInput = {
        ...(patch.title !== undefined ? { title: resolved.title } : {}),
        ...(patch.context !== undefined ? { context: resolved.context } : {}),
        ...(patch.nudgeIntervalDays !== undefined
          ? { nudgeIntervalDays: resolved.nudgeIntervalDays }
          : {}),
      };
      if (Object.keys(apiPatch).length === 0) {
        return;
      }

      try {
        const updated = await apiClient.inMind.update(remoteId, apiPatch);
        if (
          !mountedRef.current ||
          activeUserIdRef.current !== targetUserId ||
          !isRemoteEnabledRef.current
        ) {
          return;
        }
        commitItemsForUser(targetUserId, (previous) =>
          previous.map((entry) => {
            if (entry.id !== itemId && entry.id !== updated.id) {
              return entry;
            }
            if (entry.updatedAt !== now) {
              return entry;
            }
            return mapApiInMindToWorkspace(updated);
          }),
        );
      } catch {
        // Keep optimistic local edit intact when offline or unreachable.
      }
    },
    [apiClient, commitItems, commitItemsForUser, enqueueInMindMutation, userId],
  );

  const scheduleToday = useCallback(
    async (itemId: string, dueAt?: string): Promise<string | null> => {
      const targetUserId = userId;
      const remoteId = itemIdAliasRef.current.get(itemId) ?? itemId;
      closedItemIdsRef.current.add(itemId);
      closedItemIdsRef.current.add(remoteId);
      mutationEpochRef.current += 1;
      commitItems((previous) => previous.filter((entry) => entry.id !== itemId));

      if (!apiClient) {
        return null;
      }

      const payload = dueAt !== undefined ? { dueAt } : undefined;
      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueInMindMutation(targetUserId, {
          domain: 'in_mind',
          op: 'scheduleToday',
          entityId: remoteId,
          ...(payload ? { payload } : {}),
        });
        return null;
      }

      try {
        const response = await apiClient.inMind.scheduleToday(remoteId, payload);
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
          window.dispatchEvent(
            new CustomEvent(LIVE_HINT_EVENT_NAME, {
              detail: {
                type: 'SYNC_HINT',
                seq: response.task.syncSeq,
                entityType: 'task',
                entityId: response.task.id,
              },
            }),
          );
        }
        return response.task.id;
      } catch (error) {
        if (isRetryableEntityError(error)) {
          enqueueInMindMutation(targetUserId, {
            domain: 'in_mind',
            op: 'scheduleToday',
            entityId: remoteId,
            ...(payload ? { payload } : {}),
          });
        }
        return null;
      }
    },
    [apiClient, commitItems, enqueueInMindMutation, userId],
  );

  const snoozeItem = useCallback(
    async (itemId: string, days?: number): Promise<void> => {
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      const targetUserId = userId;
      const current =
        itemsCacheRef.current.get(targetUserId) ?? readStoredInMindItems(targetUserId);
      const existing = current.find((entry) => entry.id === itemId);
      const effectiveDays = clampNudgeIntervalDays(days ?? existing?.nudgeIntervalDays);
      const nextNudgeAt = new Date(nowMs + effectiveDays * MS_PER_DAY).toISOString();

      mutationEpochRef.current += 1;
      commitItems((previous) =>
        previous.map((entry) =>
          entry.id === itemId
            ? {
                ...entry,
                status: 'snoozed',
                nudgeIntervalDays: effectiveDays,
                nextNudgeAt,
                updatedAt: now,
              }
            : entry,
        ),
      );

      if (!apiClient) {
        return;
      }

      const remoteId = itemIdAliasRef.current.get(itemId) ?? itemId;
      const payload = days !== undefined ? { days: effectiveDays } : undefined;
      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueInMindMutation(targetUserId, {
          domain: 'in_mind',
          op: 'snooze',
          entityId: remoteId,
          ...(payload ? { payload } : {}),
          clientUpdatedAt: now,
        });
        return;
      }

      try {
        const updated = await apiClient.inMind.snooze(remoteId, payload);
        if (
          !mountedRef.current ||
          activeUserIdRef.current !== targetUserId ||
          !isRemoteEnabledRef.current
        ) {
          return;
        }
        commitItemsForUser(targetUserId, (previous) =>
          previous.map((entry) => {
            if (entry.id !== itemId && entry.id !== updated.id) {
              return entry;
            }
            if (entry.updatedAt !== now) {
              return entry;
            }
            return mapApiInMindToWorkspace(updated);
          }),
        );
      } catch (error) {
        if (isRetryableEntityError(error)) {
          enqueueInMindMutation(targetUserId, {
            domain: 'in_mind',
            op: 'snooze',
            entityId: remoteId,
            ...(payload ? { payload } : {}),
            clientUpdatedAt: now,
          });
        }
      }
    },
    [apiClient, commitItems, commitItemsForUser, enqueueInMindMutation, userId],
  );

  const completeItem = useCallback(
    async (itemId: string): Promise<void> => {
      const targetUserId = userId;
      const remoteId = itemIdAliasRef.current.get(itemId) ?? itemId;
      closedItemIdsRef.current.add(itemId);
      closedItemIdsRef.current.add(remoteId);
      mutationEpochRef.current += 1;
      commitItems((previous) => previous.filter((entry) => entry.id !== itemId));

      if (!apiClient) {
        return;
      }

      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueInMindMutation(targetUserId, {
          domain: 'in_mind',
          op: 'complete',
          entityId: remoteId,
        });
        return;
      }

      try {
        await apiClient.inMind.complete(remoteId);
      } catch (error) {
        if (isRetryableEntityError(error)) {
          enqueueInMindMutation(targetUserId, {
            domain: 'in_mind',
            op: 'complete',
            entityId: remoteId,
          });
        }
      }
    },
    [apiClient, commitItems, enqueueInMindMutation, userId],
  );

  const deleteItem = useCallback(
    async (itemId: string): Promise<void> => {
      const targetUserId = userId;
      const remoteId = itemIdAliasRef.current.get(itemId) ?? itemId;
      closedItemIdsRef.current.add(itemId);
      closedItemIdsRef.current.add(remoteId);
      deletedItemIdsRef.current.add(itemId);
      deletedItemIdsRef.current.add(remoteId);
      mutationEpochRef.current += 1;
      commitItems((previous) => previous.filter((entry) => entry.id !== itemId));

      if (!apiClient) {
        return;
      }

      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueInMindMutation(targetUserId, {
          domain: 'in_mind',
          op: 'delete',
          entityId: remoteId,
        });
        return;
      }

      try {
        await apiClient.inMind.delete(remoteId);
      } catch (error) {
        if (isRetryableEntityError(error)) {
          enqueueInMindMutation(targetUserId, {
            domain: 'in_mind',
            op: 'delete',
            entityId: remoteId,
          });
        }
      }
    },
    [apiClient, commitItems, enqueueInMindMutation, userId],
  );

  return {
    items,
    isLoading,
    refresh,
    addItem,
    updateItem,
    scheduleToday,
    snoozeItem,
    completeItem,
    deleteItem,
  };
}
