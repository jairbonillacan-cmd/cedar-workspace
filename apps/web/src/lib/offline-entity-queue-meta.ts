import { useEffect, useState } from 'react';

export const OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX = 'cedar-offline-entity-queue-v1:';
export const OFFLINE_ENTITY_QUEUE_SYNC_EVENT = 'cedar-offline-entity-queue-updated';

export type OfflineEntityDomain = 'task' | 'event' | 'in_mind';

export interface OfflineEntityQueueSnapshot {
  readonly pendingCount: number;
  readonly failedCount: number;
  readonly totalCount: number;
  readonly lastError: string | null;
}

const EMPTY_OFFLINE_ENTITY_QUEUE_SNAPSHOT: OfflineEntityQueueSnapshot = Object.freeze({
  pendingCount: 0,
  failedCount: 0,
  totalCount: 0,
  lastError: null,
});

function isPersistableUserId(userId: string | null | undefined): userId is string {
  if (typeof userId !== 'string') {
    return false;
  }
  const trimmed = userId.trim();
  return trimmed.length > 0 && trimmed !== 'local';
}

function buildQueueStorageKey(userId: string): string {
  return `${OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX}${userId.trim()}`;
}

function snapshotsEqual(a: OfflineEntityQueueSnapshot, b: OfflineEntityQueueSnapshot): boolean {
  return (
    a.pendingCount === b.pendingCount &&
    a.failedCount === b.failedCount &&
    a.totalCount === b.totalCount &&
    a.lastError === b.lastError
  );
}

export function readOfflineEntityQueueSnapshot(
  userId: string | null | undefined,
  domain?: OfflineEntityDomain,
): OfflineEntityQueueSnapshot {
  if (!isPersistableUserId(userId) || typeof window === 'undefined' || !window.localStorage) {
    return EMPTY_OFFLINE_ENTITY_QUEUE_SNAPSHOT;
  }
  try {
    const raw = window.localStorage.getItem(buildQueueStorageKey(userId));
    if (!raw) {
      return EMPTY_OFFLINE_ENTITY_QUEUE_SNAPSHOT;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return EMPTY_OFFLINE_ENTITY_QUEUE_SNAPSHOT;
    }

    let pendingCount = 0;
    let failedCount = 0;
    let failedLastError: string | null = null;
    let pendingLastError: string | null = null;

    for (const item of parsed) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        continue;
      }
      const record = item as Record<string, unknown>;
      if (
        typeof record.id !== 'string' ||
        record.id.length === 0 ||
        typeof record.entityId !== 'string' ||
        record.entityId.length === 0 ||
        typeof record.op !== 'string' ||
        (record.domain !== 'task' && record.domain !== 'event' && record.domain !== 'in_mind')
      ) {
        continue;
      }
      if (domain !== undefined && record.domain !== domain) {
        continue;
      }
      const err =
        typeof record.lastError === 'string' && record.lastError.trim().length > 0
          ? record.lastError
          : null;
      if (record.status === 'failed') {
        failedCount += 1;
        if (err !== null) {
          failedLastError = err;
        }
      } else {
        pendingCount += 1;
        if (err !== null) {
          pendingLastError = err;
        }
      }
    }

    const totalCount = pendingCount + failedCount;
    if (totalCount === 0) {
      return EMPTY_OFFLINE_ENTITY_QUEUE_SNAPSHOT;
    }

    return {
      pendingCount,
      failedCount,
      totalCount,
      lastError: failedLastError ?? pendingLastError,
    };
  } catch {
    return EMPTY_OFFLINE_ENTITY_QUEUE_SNAPSHOT;
  }
}

export function hasPendingOfflineEntityMutations(
  userId: string | null | undefined,
  domain?: OfflineEntityDomain,
): boolean {
  const snapshot = readOfflineEntityQueueSnapshot(userId, domain);
  return snapshot.pendingCount > 0 || snapshot.failedCount > 0;
}

export function useOfflineEntityQueueSnapshot(
  userId: string | null | undefined,
): OfflineEntityQueueSnapshot {
  const [snapshot, setSnapshot] = useState<OfflineEntityQueueSnapshot>(() =>
    readOfflineEntityQueueSnapshot(userId),
  );

  useEffect(() => {
    const refresh = (): void => {
      const next = readOfflineEntityQueueSnapshot(userId);
      setSnapshot((prev) => (snapshotsEqual(prev, next) ? prev : next));
    };

    refresh();

    if (!isPersistableUserId(userId) || typeof window === 'undefined') {
      return;
    }

    const storageKey = buildQueueStorageKey(userId);
    const trimmedUserId = userId.trim();

    const handleSyncEvent = (event: Event): void => {
      const detail = (event as CustomEvent<{ key?: string; userId?: string } | undefined>).detail;
      if (
        detail &&
        ((typeof detail.key === 'string' && detail.key !== storageKey) ||
          (typeof detail.userId === 'string' && detail.userId.trim() !== trimmedUserId))
      ) {
        return;
      }
      refresh();
    };

    const handleStorageEvent = (event: StorageEvent): void => {
      if (event.key !== null && event.key !== storageKey) {
        return;
      }
      refresh();
    };

    window.addEventListener(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, handleSyncEvent);
    window.addEventListener('storage', handleStorageEvent);
    return () => {
      window.removeEventListener(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, handleSyncEvent);
      window.removeEventListener('storage', handleStorageEvent);
    };
  }, [userId]);

  return snapshot;
}
