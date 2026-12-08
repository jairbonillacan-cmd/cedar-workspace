import {
  type ApiTask,
  type CalendarEvent,
  type CedarApiClient,
  type CreateCalendarEventInput,
  type CreateInMindInput,
  type CreateSubtaskInput,
  type CreateTaskInput,
  type InMindItem,
  type ScheduleInMindTodayInput,
  type SnoozeInMindInput,
  type Subtask,
  type UpdateCalendarEventInput,
  type UpdateSubtaskInput,
  type UpdateTaskPatch,
  isCedarApiError,
} from '@cedar/api-client/lite';
import {
  OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX,
  OFFLINE_ENTITY_QUEUE_SYNC_EVENT,
  type OfflineEntityDomain,
  type OfflineEntityQueueSnapshot,
  hasPendingOfflineEntityMutations,
  readOfflineEntityQueueSnapshot,
  useOfflineEntityQueueSnapshot,
} from './offline-entity-queue-meta';

export {
  OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX,
  OFFLINE_ENTITY_QUEUE_SYNC_EVENT,
  type OfflineEntityDomain,
  type OfflineEntityQueueSnapshot,
  hasPendingOfflineEntityMutations,
  readOfflineEntityQueueSnapshot,
  useOfflineEntityQueueSnapshot,
};

const LIVE_HINT_EVENT_NAME = 'cedar-live-hint';
const MAX_QUEUE_ENTRIES = 200;
const MAX_SERVER_ERROR_ATTEMPTS = 10;

export type OfflineEntityQueueStatus = 'pending' | 'failed';

interface OfflineQueueEntryBase {
  readonly id: string;
  readonly entityId: string;
  readonly createdAt: string;
  readonly attempts: number;
  readonly retryCount?: number;
  readonly status?: OfflineEntityQueueStatus;
  readonly revision?: number;
  readonly lastError?: string;
}

export interface OfflineTaskCreateEntry extends OfflineQueueEntryBase {
  readonly domain: 'task';
  readonly op: 'create';
  readonly payload: CreateTaskInput;
  readonly localSubtaskIds?: readonly string[];
  readonly clientUpdatedAt?: string;
}

export interface OfflineTaskUpdateEntry extends OfflineQueueEntryBase {
  readonly domain: 'task';
  readonly op: 'update';
  readonly patch: UpdateTaskPatch;
}

export interface OfflineTaskDeleteEntry extends OfflineQueueEntryBase {
  readonly domain: 'task';
  readonly op: 'delete';
  readonly supersededEntries?: readonly OfflineEntityQueueEntry[];
}

export interface OfflineTaskAddSubtaskEntry extends OfflineQueueEntryBase {
  readonly domain: 'task';
  readonly op: 'addSubtask';
  readonly subtaskId: string;
  readonly payload: CreateSubtaskInput;
}

export interface OfflineTaskUpdateSubtaskEntry extends OfflineQueueEntryBase {
  readonly domain: 'task';
  readonly op: 'updateSubtask';
  readonly subtaskId: string;
  readonly patch: UpdateSubtaskInput;
}

export interface OfflineTaskDeleteSubtaskEntry extends OfflineQueueEntryBase {
  readonly domain: 'task';
  readonly op: 'deleteSubtask';
  readonly subtaskId: string;
  readonly clientUpdatedAt: string;
}

export interface OfflineEventCreateEntry extends OfflineQueueEntryBase {
  readonly domain: 'event';
  readonly op: 'create';
  readonly payload: CreateCalendarEventInput;
  readonly clientUpdatedAt?: string;
}

export interface OfflineEventUpdateEntry extends OfflineQueueEntryBase {
  readonly domain: 'event';
  readonly op: 'update';
  readonly patch: UpdateCalendarEventInput;
}

export interface OfflineEventDeleteEntry extends OfflineQueueEntryBase {
  readonly domain: 'event';
  readonly op: 'delete';
  readonly supersededEntries?: readonly OfflineEntityQueueEntry[];
}

export interface OfflineInMindCreateEntry extends OfflineQueueEntryBase {
  readonly domain: 'in_mind';
  readonly op: 'create';
  readonly payload: CreateInMindInput;
  readonly clientUpdatedAt?: string;
}

export interface OfflineInMindSnoozeEntry extends OfflineQueueEntryBase {
  readonly domain: 'in_mind';
  readonly op: 'snooze';
  readonly payload?: SnoozeInMindInput;
  readonly clientUpdatedAt?: string;
}

export interface OfflineInMindScheduleTodayEntry extends OfflineQueueEntryBase {
  readonly domain: 'in_mind';
  readonly op: 'scheduleToday';
  readonly payload?: ScheduleInMindTodayInput;
}

export interface OfflineInMindCompleteEntry extends OfflineQueueEntryBase {
  readonly domain: 'in_mind';
  readonly op: 'complete';
}

export interface OfflineInMindDeleteEntry extends OfflineQueueEntryBase {
  readonly domain: 'in_mind';
  readonly op: 'delete';
  readonly supersededEntries?: readonly OfflineEntityQueueEntry[];
}

export type OfflineEntityQueueEntry =
  | OfflineTaskCreateEntry
  | OfflineTaskUpdateEntry
  | OfflineTaskDeleteEntry
  | OfflineTaskAddSubtaskEntry
  | OfflineTaskUpdateSubtaskEntry
  | OfflineTaskDeleteSubtaskEntry
  | OfflineEventCreateEntry
  | OfflineEventUpdateEntry
  | OfflineEventDeleteEntry
  | OfflineInMindCreateEntry
  | OfflineInMindSnoozeEntry
  | OfflineInMindScheduleTodayEntry
  | OfflineInMindCompleteEntry
  | OfflineInMindDeleteEntry;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type EnqueueOfflineEntityMutationInput = DistributiveOmit<
  OfflineEntityQueueEntry,
  | 'id'
  | 'createdAt'
  | 'attempts'
  | 'retryCount'
  | 'status'
  | 'revision'
  | 'lastError'
  | 'supersededEntries'
>;

export interface PendingEntitySets {
  readonly dirtyIds: ReadonlySet<string>;
  readonly deletedIds: ReadonlySet<string>;
}

export interface PendingOfflineOpSets {
  readonly createIds: Set<string>;
  readonly deleteIds: Set<string>;
  readonly subtaskCreateKeys: Set<string>;
}

export function buildSubtaskCreateKey(taskId: string, subtaskId: string): string {
  return `${taskId}\u0000${subtaskId}`;
}

export function extractPendingOfflineOpSets(
  entries: readonly OfflineEntityQueueEntry[],
  domain: OfflineEntityDomain,
): PendingOfflineOpSets {
  const createIds = new Set<string>();
  const deleteIds = new Set<string>();
  const subtaskCreateKeys = new Set<string>();
  for (const entry of entries) {
    if (entry.domain !== domain) {
      continue;
    }
    if (entry.op === 'create') {
      createIds.add(entry.entityId);
    } else if (entry.op === 'delete') {
      deleteIds.add(entry.entityId);
    } else if (entry.domain === 'task' && entry.op === 'addSubtask') {
      subtaskCreateKeys.add(buildSubtaskCreateKey(entry.entityId, entry.subtaskId));
    }
  }
  return { createIds, deleteIds, subtaskCreateKeys };
}

export interface ReplayOfflineEntityQueueOptions {
  readonly userId: string;
  readonly domain: OfflineEntityDomain;
  readonly apiClient: CedarApiClient;
  readonly idAliasMap?: Map<string, string>;
  readonly subtaskIdAliasMap?: Map<string, string>;
  readonly onEntityIdRemapped?: (localId: string, remoteId: string) => void;
  readonly onSubtaskIdRemapped?: (
    taskId: string,
    localSubtaskId: string,
    remoteSubtaskId: string,
  ) => void;
  readonly onTaskReconciled?: (
    localId: string,
    serverTask: ApiTask,
    meta: { readonly op: 'create' | 'update'; readonly clientUpdatedAt?: string },
  ) => void;
  readonly onSubtaskReconciled?: (
    taskId: string,
    localSubtaskId: string,
    serverSubtask: Subtask,
  ) => void;
  readonly onEventReconciled?: (
    localId: string,
    serverEvent: CalendarEvent,
    meta: { readonly op: 'create' | 'update'; readonly clientUpdatedAt?: string },
  ) => void;
  readonly onInMindReconciled?: (
    localId: string,
    serverItem: InMindItem,
    meta: { readonly op: 'create' | 'snooze'; readonly clientUpdatedAt?: string },
  ) => void;
}

export interface ReplayOfflineEntityQueueResult {
  readonly replayedCount: number;
  readonly droppedCount: number;
  readonly remainingCount: number;
  readonly hadRetryableFailure: boolean;
}

const inFlightReplays = new Map<string, Promise<ReplayOfflineEntityQueueResult>>();
const inFlightEntryIds = new Set<string>();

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

function generateQueueId(prefix = 'oeq'): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function sanitizeQueueEntry(raw: unknown, depth = 0): OfflineEntityQueueEntry | null {
  if (!isRecord(raw) || depth > 2) {
    return null;
  }
  const id = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : null;
  const entityId =
    typeof raw.entityId === 'string' && raw.entityId.length > 0 ? raw.entityId : null;
  const domain = raw.domain;
  const op = raw.op;
  if (!id || !entityId) {
    return null;
  }

  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString();
  const attempts =
    typeof raw.attempts === 'number' && Number.isFinite(raw.attempts) && raw.attempts >= 0
      ? Math.trunc(raw.attempts)
      : 0;
  const retryCount =
    typeof raw.retryCount === 'number' && Number.isFinite(raw.retryCount) && raw.retryCount >= 0
      ? Math.trunc(raw.retryCount)
      : attempts;
  const status: OfflineEntityQueueStatus = raw.status === 'failed' ? 'failed' : 'pending';
  const revision =
    typeof raw.revision === 'number' && Number.isFinite(raw.revision) && raw.revision >= 1
      ? Math.trunc(raw.revision)
      : 1;
  const lastError = typeof raw.lastError === 'string' ? raw.lastError : undefined;

  const base: OfflineQueueEntryBase = {
    id,
    entityId,
    createdAt,
    attempts,
    retryCount,
    status,
    revision,
    ...(lastError !== undefined ? { lastError } : {}),
  };

  const sanitizeSuperseded = (): OfflineEntityQueueEntry[] | undefined => {
    if (!Array.isArray(raw.supersededEntries) || depth >= 2) {
      return undefined;
    }
    const entries = raw.supersededEntries
      .map((item) => sanitizeQueueEntry(item, depth + 1))
      .filter((item): item is OfflineEntityQueueEntry => item !== null);
    return entries.length > 0 ? entries : undefined;
  };

  if (domain === 'task') {
    if (op === 'create' && isRecord(raw.payload) && typeof raw.payload.title === 'string') {
      const localSubtaskIds = Array.isArray(raw.localSubtaskIds)
        ? raw.localSubtaskIds.filter((item): item is string => typeof item === 'string')
        : undefined;
      return {
        ...base,
        domain: 'task',
        op: 'create',
        payload: raw.payload as unknown as CreateTaskInput,
        ...(localSubtaskIds && localSubtaskIds.length > 0 ? { localSubtaskIds } : {}),
        ...(typeof raw.clientUpdatedAt === 'string'
          ? { clientUpdatedAt: raw.clientUpdatedAt }
          : {}),
      };
    }
    if (op === 'update' && isRecord(raw.patch)) {
      return {
        ...base,
        domain: 'task',
        op: 'update',
        patch: raw.patch as unknown as UpdateTaskPatch,
      };
    }
    if (op === 'delete') {
      const supersededEntries = sanitizeSuperseded();
      return {
        ...base,
        domain: 'task',
        op: 'delete',
        ...(supersededEntries ? { supersededEntries } : {}),
      };
    }
    if (
      op === 'addSubtask' &&
      typeof raw.subtaskId === 'string' &&
      raw.subtaskId.length > 0 &&
      isRecord(raw.payload) &&
      typeof raw.payload.title === 'string'
    ) {
      return {
        ...base,
        domain: 'task',
        op: 'addSubtask',
        subtaskId: raw.subtaskId,
        payload: raw.payload as unknown as CreateSubtaskInput,
      };
    }
    if (
      op === 'updateSubtask' &&
      typeof raw.subtaskId === 'string' &&
      raw.subtaskId.length > 0 &&
      isRecord(raw.patch)
    ) {
      return {
        ...base,
        domain: 'task',
        op: 'updateSubtask',
        subtaskId: raw.subtaskId,
        patch: raw.patch as unknown as UpdateSubtaskInput,
      };
    }
    if (op === 'deleteSubtask' && typeof raw.subtaskId === 'string' && raw.subtaskId.length > 0) {
      return {
        ...base,
        domain: 'task',
        op: 'deleteSubtask',
        subtaskId: raw.subtaskId,
        clientUpdatedAt: typeof raw.clientUpdatedAt === 'string' ? raw.clientUpdatedAt : createdAt,
      };
    }
    return null;
  }

  if (domain === 'event') {
    if (
      op === 'create' &&
      isRecord(raw.payload) &&
      typeof raw.payload.title === 'string' &&
      typeof raw.payload.startAt === 'string' &&
      typeof raw.payload.endAt === 'string'
    ) {
      return {
        ...base,
        domain: 'event',
        op: 'create',
        payload: raw.payload as unknown as CreateCalendarEventInput,
        ...(typeof raw.clientUpdatedAt === 'string'
          ? { clientUpdatedAt: raw.clientUpdatedAt }
          : {}),
      };
    }
    if (op === 'update' && isRecord(raw.patch)) {
      return {
        ...base,
        domain: 'event',
        op: 'update',
        patch: raw.patch as unknown as UpdateCalendarEventInput,
      };
    }
    if (op === 'delete') {
      const supersededEntries = sanitizeSuperseded();
      return {
        ...base,
        domain: 'event',
        op: 'delete',
        ...(supersededEntries ? { supersededEntries } : {}),
      };
    }
    return null;
  }

  if (domain === 'in_mind') {
    if (op === 'create' && isRecord(raw.payload) && typeof raw.payload.title === 'string') {
      return {
        ...base,
        domain: 'in_mind',
        op: 'create',
        payload: raw.payload as unknown as CreateInMindInput,
        ...(typeof raw.clientUpdatedAt === 'string'
          ? { clientUpdatedAt: raw.clientUpdatedAt }
          : {}),
      };
    }
    if (op === 'snooze') {
      return {
        ...base,
        domain: 'in_mind',
        op: 'snooze',
        ...(isRecord(raw.payload) ? { payload: raw.payload as unknown as SnoozeInMindInput } : {}),
        ...(typeof raw.clientUpdatedAt === 'string'
          ? { clientUpdatedAt: raw.clientUpdatedAt }
          : {}),
      };
    }
    if (op === 'scheduleToday') {
      return {
        ...base,
        domain: 'in_mind',
        op: 'scheduleToday',
        ...(isRecord(raw.payload)
          ? { payload: raw.payload as unknown as ScheduleInMindTodayInput }
          : {}),
      };
    }
    if (op === 'complete') {
      return {
        ...base,
        domain: 'in_mind',
        op: 'complete',
      };
    }
    if (op === 'delete') {
      const supersededEntries = sanitizeSuperseded();
      return {
        ...base,
        domain: 'in_mind',
        op: 'delete',
        ...(supersededEntries ? { supersededEntries } : {}),
      };
    }
    return null;
  }

  return null;
}

export function readOfflineEntityQueue(
  userId: string | null | undefined,
): OfflineEntityQueueEntry[] {
  if (!isPersistableUserId(userId) || typeof window === 'undefined' || !window.localStorage) {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(buildQueueStorageKey(userId));
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const results: OfflineEntityQueueEntry[] = [];
    for (const item of parsed) {
      const sanitized = sanitizeQueueEntry(item);
      if (sanitized !== null) {
        results.push(sanitized);
      }
    }
    return results;
  } catch {
    return [];
  }
}

function writeOfflineEntityQueue(
  userId: string,
  entries: readonly OfflineEntityQueueEntry[],
): void {
  if (!isPersistableUserId(userId) || typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  const key = buildQueueStorageKey(userId);
  const bounded =
    entries.length > MAX_QUEUE_ENTRIES
      ? entries.slice(entries.length - MAX_QUEUE_ENTRIES)
      : entries;

  try {
    if (bounded.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(bounded));
    }
    if (typeof CustomEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, {
          detail: { key, userId, count: bounded.length, entries: bounded },
        }),
      );
    }
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

export function hasPendingOfflineEntityCreate(
  userId: string | null | undefined,
  domain: OfflineEntityDomain,
  entityId: string,
): boolean {
  const queue = readOfflineEntityQueue(userId);
  return queue.some(
    (entry) => entry.domain === domain && entry.op === 'create' && entry.entityId === entityId,
  );
}

export function hasPendingOfflineEntityDelete(
  userId: string | null | undefined,
  domain: OfflineEntityDomain,
  entityId: string,
): boolean {
  const queue = readOfflineEntityQueue(userId);
  return queue.some(
    (entry) => entry.domain === domain && entry.op === 'delete' && entry.entityId === entityId,
  );
}

export function hasPendingOfflineSubtaskCreate(
  userId: string | null | undefined,
  taskId: string,
  subtaskId: string,
): boolean {
  const queue = readOfflineEntityQueue(userId);
  return queue.some(
    (entry) =>
      entry.domain === 'task' &&
      entry.op === 'addSubtask' &&
      entry.entityId === taskId &&
      entry.subtaskId === subtaskId,
  );
}

export function getPendingEntitySets(
  userId: string | null | undefined,
  domain: OfflineEntityDomain,
): PendingEntitySets {
  const dirtyIds = new Set<string>();
  const deletedIds = new Set<string>();
  const queue = readOfflineEntityQueue(userId);

  for (const entry of queue) {
    if (entry.domain !== domain) {
      continue;
    }
    if (
      entry.op === 'delete' ||
      (entry.domain === 'in_mind' && (entry.op === 'complete' || entry.op === 'scheduleToday'))
    ) {
      deletedIds.add(entry.entityId);
      dirtyIds.delete(entry.entityId);
    } else if (!deletedIds.has(entry.entityId)) {
      dirtyIds.add(entry.entityId);
    }
  }

  return { dirtyIds, deletedIds };
}

function createEntryWithMeta(
  input: EnqueueOfflineEntityMutationInput,
  now: string,
): OfflineEntityQueueEntry {
  return {
    ...input,
    id: generateQueueId('oeq'),
    createdAt: now,
    attempts: 0,
    retryCount: 0,
    status: 'pending',
    revision: 1,
  } as OfflineEntityQueueEntry;
}

function isCoalescableEntry(entry: OfflineEntityQueueEntry): boolean {
  return !inFlightEntryIds.has(entry.id) && entry.status !== 'failed';
}

export function enqueueOfflineEntityMutation(
  userId: string | null | undefined,
  input: EnqueueOfflineEntityMutationInput,
): OfflineEntityQueueEntry[] {
  if (!isPersistableUserId(userId)) {
    return [];
  }

  const now = new Date().toISOString();
  const current = readOfflineEntityQueue(userId);
  const nextEntry = createEntryWithMeta(input, now);

  // Rule 1 & Rule 2: delete coalescing
  if (nextEntry.op === 'delete') {
    const hasInFlightForEntity = current.some(
      (entry) =>
        entry.domain === nextEntry.domain &&
        entry.entityId === nextEntry.entityId &&
        inFlightEntryIds.has(entry.id),
    );
    const hasPendingCreate = current.some(
      (entry) =>
        entry.domain === nextEntry.domain &&
        entry.entityId === nextEntry.entityId &&
        entry.op === 'create' &&
        !inFlightEntryIds.has(entry.id),
    );
    if (hasPendingCreate && !hasInFlightForEntity) {
      // Rule 1: unsent create + delete => remove all ops for this entity (net zero)
      const filtered = current.filter(
        (entry) => !(entry.domain === nextEntry.domain && entry.entityId === nextEntry.entityId),
      );
      writeOfflineEntityQueue(userId, filtered);
      return filtered;
    }

    // Rule 2: existing server entity (or in-flight create/op) => keep in-flight entries untouched,
    // strip non-in-flight prior updates/snoozes/subtasks, and append delete.
    const superseded: OfflineEntityQueueEntry[] = [];
    const remaining: OfflineEntityQueueEntry[] = [];
    for (const entry of current) {
      if (
        entry.domain === nextEntry.domain &&
        entry.entityId === nextEntry.entityId &&
        !inFlightEntryIds.has(entry.id)
      ) {
        if (entry.op !== 'delete') {
          superseded.push(entry);
        } else if (entry.supersededEntries && entry.supersededEntries.length > 0) {
          superseded.push(...entry.supersededEntries);
        }
      } else {
        remaining.push(entry);
      }
    }

    const deleteEntry: OfflineEntityQueueEntry =
      superseded.length > 0
        ? ({ ...nextEntry, supersededEntries: superseded } as OfflineEntityQueueEntry)
        : nextEntry;
    const next = [...remaining, deleteEntry];
    writeOfflineEntityQueue(userId, next);
    return next;
  }

  // Rule 6: create after pending delete on same entityId (undo reinsert while offline)
  if (nextEntry.op === 'create') {
    const pendingDeleteIndex = current.findIndex(
      (entry) =>
        entry.domain === nextEntry.domain &&
        entry.entityId === nextEntry.entityId &&
        entry.op === 'delete' &&
        isCoalescableEntry(entry),
    );
    if (pendingDeleteIndex >= 0) {
      const pendingDelete = current[pendingDeleteIndex] as
        | OfflineTaskDeleteEntry
        | OfflineEventDeleteEntry
        | OfflineInMindDeleteEntry;
      const withoutDelete = current.filter((_, index) => index !== pendingDeleteIndex);
      const restored = pendingDelete.supersededEntries ? [...pendingDelete.supersededEntries] : [];
      const next = [...withoutDelete, ...restored];
      writeOfflineEntityQueue(userId, next);
      return next;
    }

    // Deduplicate repeated create for the same entityId (only when not in-flight)
    const existingCreateIdx = current.findIndex(
      (entry) =>
        entry.domain === nextEntry.domain &&
        entry.entityId === nextEntry.entityId &&
        entry.op === 'create' &&
        isCoalescableEntry(entry),
    );
    if (existingCreateIdx >= 0) {
      const prev = current[existingCreateIdx];
      const replacement: OfflineEntityQueueEntry = {
        ...nextEntry,
        revision: (prev?.revision ?? 1) + 1,
      };
      const next = current.map((entry, idx) => (idx === existingCreateIdx ? replacement : entry));
      writeOfflineEntityQueue(userId, next);
      return next;
    }

    const next = [...current, nextEntry];
    writeOfflineEntityQueue(userId, next);
    return next;
  }

  // Rule 3: merge update after pending update on same entityId (never coalesce into in-flight entry)
  if (nextEntry.op === 'update') {
    const existingUpdateIdx = current.findIndex(
      (entry) =>
        entry.domain === nextEntry.domain &&
        entry.entityId === nextEntry.entityId &&
        entry.op === 'update' &&
        isCoalescableEntry(entry),
    );
    if (existingUpdateIdx >= 0) {
      const prev = current[existingUpdateIdx];
      if (prev && prev.domain === 'task' && prev.op === 'update' && nextEntry.domain === 'task') {
        const merged: OfflineTaskUpdateEntry = {
          ...prev,
          patch: { ...prev.patch, ...nextEntry.patch },
          createdAt: now,
          attempts: 0,
          retryCount: 0,
          status: 'pending',
          revision: (prev.revision ?? 1) + 1,
        };
        const next = current.map((entry, idx) => (idx === existingUpdateIdx ? merged : entry));
        writeOfflineEntityQueue(userId, next);
        return next;
      }
      if (prev && prev.domain === 'event' && prev.op === 'update' && nextEntry.domain === 'event') {
        const merged: OfflineEventUpdateEntry = {
          ...prev,
          patch: { ...prev.patch, ...nextEntry.patch },
          createdAt: now,
          attempts: 0,
          retryCount: 0,
          status: 'pending',
          revision: (prev.revision ?? 1) + 1,
        };
        const next = current.map((entry, idx) => (idx === existingUpdateIdx ? merged : entry));
        writeOfflineEntityQueue(userId, next);
        return next;
      }
    }

    const next = [...current, nextEntry];
    writeOfflineEntityQueue(userId, next);
    return next;
  }

  // Rule 4: merge updateSubtask after pending updateSubtask on same (entityId, subtaskId)
  // Never coalesce into an entry that is currently in-flight.
  if (nextEntry.domain === 'task' && nextEntry.op === 'updateSubtask') {
    const existingIdx = current.findIndex(
      (entry) =>
        entry.domain === 'task' &&
        entry.op === 'updateSubtask' &&
        entry.entityId === nextEntry.entityId &&
        entry.subtaskId === nextEntry.subtaskId &&
        isCoalescableEntry(entry),
    );
    if (existingIdx >= 0) {
      const prev = current[existingIdx] as OfflineTaskUpdateSubtaskEntry;
      const merged: OfflineTaskUpdateSubtaskEntry = {
        ...prev,
        patch: { ...prev.patch, ...nextEntry.patch },
        createdAt: now,
        attempts: 0,
        retryCount: 0,
        status: 'pending',
        revision: (prev.revision ?? 1) + 1,
      };
      const next = current.map((entry, idx) => (idx === existingIdx ? merged : entry));
      writeOfflineEntityQueue(userId, next);
      return next;
    }

    const next = [...current, nextEntry];
    writeOfflineEntityQueue(userId, next);
    return next;
  }

  // Rule 5: deleteSubtask after pending addSubtask on same (entityId, subtaskId) => cancel both
  if (nextEntry.domain === 'task' && nextEntry.op === 'deleteSubtask') {
    const hasInFlightForSubtask = current.some(
      (entry) =>
        entry.domain === 'task' &&
        entry.entityId === nextEntry.entityId &&
        (entry.op === 'addSubtask' ||
          entry.op === 'updateSubtask' ||
          entry.op === 'deleteSubtask') &&
        entry.subtaskId === nextEntry.subtaskId &&
        inFlightEntryIds.has(entry.id),
    );
    const hasPendingSubCreate = current.some(
      (entry) =>
        entry.domain === 'task' &&
        entry.op === 'addSubtask' &&
        entry.entityId === nextEntry.entityId &&
        entry.subtaskId === nextEntry.subtaskId &&
        !inFlightEntryIds.has(entry.id),
    );
    if (hasPendingSubCreate && !hasInFlightForSubtask) {
      const filtered = current.filter(
        (entry) =>
          !(
            entry.domain === 'task' &&
            entry.entityId === nextEntry.entityId &&
            (entry.op === 'addSubtask' ||
              entry.op === 'updateSubtask' ||
              entry.op === 'deleteSubtask') &&
            entry.subtaskId === nextEntry.subtaskId
          ),
      );
      writeOfflineEntityQueue(userId, filtered);
      return filtered;
    }

    const filtered = current.filter(
      (entry) =>
        !(
          entry.domain === 'task' &&
          entry.entityId === nextEntry.entityId &&
          (entry.op === 'updateSubtask' || entry.op === 'deleteSubtask') &&
          entry.subtaskId === nextEntry.subtaskId &&
          !inFlightEntryIds.has(entry.id)
        ),
    );
    const next = [...filtered, nextEntry];
    writeOfflineEntityQueue(userId, next);
    return next;
  }

  // Deduplicate addSubtask on same (entityId, subtaskId)
  if (nextEntry.domain === 'task' && nextEntry.op === 'addSubtask') {
    const existingIdx = current.findIndex(
      (entry) =>
        entry.domain === 'task' &&
        entry.op === 'addSubtask' &&
        entry.entityId === nextEntry.entityId &&
        entry.subtaskId === nextEntry.subtaskId &&
        isCoalescableEntry(entry),
    );
    if (existingIdx >= 0) {
      const prev = current[existingIdx];
      const replacement: OfflineEntityQueueEntry = {
        ...nextEntry,
        revision: (prev?.revision ?? 1) + 1,
      };
      const next = current.map((entry, idx) => (idx === existingIdx ? replacement : entry));
      writeOfflineEntityQueue(userId, next);
      return next;
    }
    const next = [...current, nextEntry];
    writeOfflineEntityQueue(userId, next);
    return next;
  }

  // In-mind coalescing: snooze replaces prior snooze; complete/scheduleToday supersede prior snooze
  if (nextEntry.domain === 'in_mind') {
    if (nextEntry.op === 'snooze') {
      const existingIdx = current.findIndex(
        (entry) =>
          entry.domain === 'in_mind' &&
          entry.entityId === nextEntry.entityId &&
          entry.op === 'snooze' &&
          isCoalescableEntry(entry),
      );
      if (existingIdx >= 0) {
        const prev = current[existingIdx];
        const replacement: OfflineEntityQueueEntry = {
          ...nextEntry,
          revision: (prev?.revision ?? 1) + 1,
        };
        const next = current.map((entry, idx) => (idx === existingIdx ? replacement : entry));
        writeOfflineEntityQueue(userId, next);
        return next;
      }
      const next = [...current, nextEntry];
      writeOfflineEntityQueue(userId, next);
      return next;
    }

    if (nextEntry.op === 'complete' || nextEntry.op === 'scheduleToday') {
      const filtered = current.filter(
        (entry) =>
          !(
            entry.domain === 'in_mind' &&
            entry.entityId === nextEntry.entityId &&
            (entry.op === 'snooze' || entry.op === nextEntry.op) &&
            !inFlightEntryIds.has(entry.id)
          ),
      );
      const next = [...filtered, nextEntry];
      writeOfflineEntityQueue(userId, next);
      return next;
    }
  }

  const next = [...current, nextEntry];
  writeOfflineEntityQueue(userId, next);
  return next;
}

export function isRetryableEntityError(error: unknown): boolean {
  if (isCedarApiError(error)) {
    if (error.isNetworkError || error.isTimeout) {
      return true;
    }
    if (
      error.status === 0 ||
      error.status === 401 ||
      error.status === 408 ||
      error.status === 429 ||
      error.status >= 500
    ) {
      return true;
    }
    return false;
  }

  if (isBrowserOffline()) {
    return true;
  }

  if (error instanceof TypeError) {
    return true;
  }

  if (error instanceof Error && error.name === 'AbortError') {
    return true;
  }

  return false;
}

function isNotFoundError(error: unknown): boolean {
  return isCedarApiError(error) && (error.status === 404 || error.code === 'NOT_FOUND');
}

function isServerError(error: unknown): boolean {
  return isCedarApiError(error) && error.status >= 500;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.slice(0, 200);
  }
  return 'Unknown sync error';
}

function rewriteQueuedIds(
  entries: readonly OfflineEntityQueueEntry[],
  domain: OfflineEntityDomain,
  entityRemap?: { readonly from: string; readonly to: string },
  subtaskRemaps?: ReadonlyMap<string, string>,
): OfflineEntityQueueEntry[] {
  return entries.map((entry) => {
    if (entry.domain !== domain) {
      return entry;
    }
    let updated: OfflineEntityQueueEntry = entry;
    if (entityRemap && updated.entityId === entityRemap.from) {
      updated = { ...updated, entityId: entityRemap.to };
    }
    if (
      subtaskRemaps &&
      subtaskRemaps.size > 0 &&
      updated.domain === 'task' &&
      (updated.op === 'addSubtask' ||
        updated.op === 'updateSubtask' ||
        updated.op === 'deleteSubtask')
    ) {
      const remappedSub = subtaskRemaps.get(updated.subtaskId);
      if (remappedSub && remappedSub !== updated.subtaskId) {
        updated = { ...updated, subtaskId: remappedSub };
      }
    }
    if (
      updated.op === 'delete' &&
      updated.supersededEntries &&
      updated.supersededEntries.length > 0
    ) {
      const rewrittenSuperseded = rewriteQueuedIds(
        updated.supersededEntries,
        domain,
        entityRemap,
        subtaskRemaps,
      );
      updated = { ...updated, supersededEntries: rewrittenSuperseded };
    }
    return updated;
  });
}

function removeEntryAndPersistRemaps(
  userId: string,
  entryId: string,
  domain: OfflineEntityDomain,
  expectedRevision: number,
  entityRemap?: { readonly from: string; readonly to: string },
  subtaskRemaps?: ReadonlyMap<string, string>,
): boolean {
  const fresh = readOfflineEntityQueue(userId);
  const existing = fresh.find((item) => item.id === entryId);
  const revisionMatches = existing !== undefined && (existing.revision ?? 1) === expectedRevision;
  const withoutCurrent = revisionMatches ? fresh.filter((item) => item.id !== entryId) : fresh;
  const rewritten =
    entityRemap || (subtaskRemaps && subtaskRemaps.size > 0)
      ? rewriteQueuedIds(withoutCurrent, domain, entityRemap, subtaskRemaps)
      : withoutCurrent;
  writeOfflineEntityQueue(userId, rewritten);
  return revisionMatches;
}

function recordEntryRetryAttempt(userId: string, entryId: string, lastError: string): void {
  const fresh = readOfflineEntityQueue(userId);
  const updated = fresh.map((item) =>
    item.id === entryId
      ? {
          ...item,
          attempts: item.attempts + 1,
          retryCount: (item.retryCount ?? item.attempts) + 1,
          lastError,
        }
      : item,
  );
  writeOfflineEntityQueue(userId, updated);
}

function isDependentOfFailedEntry(
  candidate: OfflineEntityQueueEntry,
  failedEntry: OfflineEntityQueueEntry,
): boolean {
  if (candidate.id === failedEntry.id || candidate.domain !== failedEntry.domain) {
    return false;
  }
  if (failedEntry.op === 'create' && candidate.entityId === failedEntry.entityId) {
    return true;
  }
  if (
    failedEntry.domain === 'task' &&
    failedEntry.op === 'addSubtask' &&
    candidate.domain === 'task' &&
    candidate.entityId === failedEntry.entityId &&
    (candidate.op === 'updateSubtask' || candidate.op === 'deleteSubtask') &&
    candidate.subtaskId === failedEntry.subtaskId
  ) {
    return true;
  }
  return false;
}

function markEntryFailedAndCascade(
  userId: string,
  failedEntry: OfflineEntityQueueEntry,
  lastError: string,
): number {
  const fresh = readOfflineEntityQueue(userId);
  let newlyFailedCount = 0;

  const updated = fresh.map((item) => {
    if (item.id === failedEntry.id) {
      if (item.status !== 'failed') {
        newlyFailedCount += 1;
      }
      return {
        ...item,
        status: 'failed' as const,
        attempts: item.attempts + 1,
        retryCount: (item.retryCount ?? item.attempts) + 1,
        lastError,
      };
    }

    if (item.status !== 'failed' && isDependentOfFailedEntry(item, failedEntry)) {
      newlyFailedCount += 1;
      return {
        ...item,
        status: 'failed' as const,
        lastError: `Blocked by failed parent mutation: ${lastError}`,
      };
    }

    return item;
  });

  writeOfflineEntityQueue(userId, updated);
  return newlyFailedCount;
}

function dispatchDomainSyncHint(domain: OfflineEntityDomain): void {
  if (typeof window === 'undefined' || typeof CustomEvent !== 'function') {
    return;
  }
  const entityType = domain === 'task' ? 'task' : domain === 'event' ? 'calendar_event' : 'in_mind';
  window.dispatchEvent(
    new CustomEvent(LIVE_HINT_EVENT_NAME, {
      detail: {
        type: 'SYNC_HINT',
        entityType,
      },
    }),
  );
}

function dispatchLiveTaskHint(seq: number | undefined, taskId: string): void {
  if (typeof window === 'undefined' || typeof CustomEvent !== 'function') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent(LIVE_HINT_EVENT_NAME, {
      detail: {
        type: 'SYNC_HINT',
        ...(seq !== undefined ? { seq } : {}),
        entityType: 'task',
        entityId: taskId,
      },
    }),
  );
}

async function withOptionalCrossTabLock<T>(lockName: string, fn: () => Promise<T>): Promise<T> {
  const locks =
    typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
      ? navigator.locks
      : null;
  if (!locks) {
    return fn();
  }
  try {
    return await locks.request(lockName, () => fn());
  } catch {
    return fn();
  }
}

async function runReplayPass(
  options: ReplayOfflineEntityQueueOptions,
): Promise<ReplayOfflineEntityQueueResult> {
  const { userId, domain, apiClient } = options;
  const idAliasMap = options.idAliasMap ?? new Map<string, string>();
  const subtaskIdAliasMap = options.subtaskIdAliasMap ?? new Map<string, string>();

  let replayedCount = 0;
  let droppedCount = 0;
  let hadRetryableFailure = false;

  while (true) {
    const currentQueue = readOfflineEntityQueue(userId);
    const entry = currentQueue.find((item) => item.domain === domain && item.status !== 'failed');
    if (!entry) {
      break;
    }

    const effectiveEntityId = idAliasMap.get(entry.entityId) ?? entry.entityId;
    const sentRevision = entry.revision ?? 1;
    inFlightEntryIds.add(entry.id);

    try {
      if (entry.domain === 'task') {
        if (entry.op === 'create') {
          const created = await apiClient.tasks.create(entry.payload);
          const entityRemap =
            created.id !== entry.entityId ? { from: entry.entityId, to: created.id } : undefined;
          if (entityRemap) {
            idAliasMap.set(entry.entityId, created.id);
          }

          const subtaskRemaps = new Map<string, string>();
          if (
            entry.localSubtaskIds &&
            Array.isArray(created.subtasks) &&
            created.subtasks.length === entry.localSubtaskIds.length
          ) {
            const sortedServerSubs = [...created.subtasks].sort(
              (a, b) => a.sortOrder - b.sortOrder,
            );
            entry.localSubtaskIds.forEach((localSubId, index) => {
              const serverSub = sortedServerSubs[index];
              if (serverSub && serverSub.id !== localSubId) {
                subtaskIdAliasMap.set(localSubId, serverSub.id);
                subtaskRemaps.set(localSubId, serverSub.id);
              }
            });
          }

          removeEntryAndPersistRemaps(
            userId,
            entry.id,
            domain,
            sentRevision,
            entityRemap,
            subtaskRemaps,
          );

          if (entityRemap) {
            options.onEntityIdRemapped?.(entry.entityId, created.id);
          }
          for (const [localSubId, remoteSubId] of subtaskRemaps) {
            options.onSubtaskIdRemapped?.(created.id, localSubId, remoteSubId);
          }
          options.onTaskReconciled?.(entry.entityId, created, {
            op: 'create',
            ...(entry.clientUpdatedAt !== undefined
              ? { clientUpdatedAt: entry.clientUpdatedAt }
              : {}),
          });
        } else if (entry.op === 'update') {
          const updated = await apiClient.tasks.update(effectiveEntityId, entry.patch);
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision);
          options.onTaskReconciled?.(effectiveEntityId, updated, {
            op: 'update',
            ...(entry.patch.clientUpdatedAt !== undefined
              ? { clientUpdatedAt: entry.patch.clientUpdatedAt }
              : {}),
          });
        } else if (entry.op === 'delete') {
          await apiClient.tasks.delete(effectiveEntityId);
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision);
        } else if (entry.op === 'addSubtask') {
          const createdSub = await apiClient.tasks.addSubtask(effectiveEntityId, entry.payload);
          const subtaskRemaps = new Map<string, string>();
          if (createdSub.id !== entry.subtaskId) {
            subtaskIdAliasMap.set(entry.subtaskId, createdSub.id);
            subtaskRemaps.set(entry.subtaskId, createdSub.id);
          }
          removeEntryAndPersistRemaps(
            userId,
            entry.id,
            domain,
            sentRevision,
            undefined,
            subtaskRemaps,
          );
          if (createdSub.id !== entry.subtaskId) {
            options.onSubtaskIdRemapped?.(effectiveEntityId, entry.subtaskId, createdSub.id);
          }
          options.onSubtaskReconciled?.(effectiveEntityId, entry.subtaskId, createdSub);
        } else if (entry.op === 'updateSubtask') {
          const effectiveSubId = subtaskIdAliasMap.get(entry.subtaskId) ?? entry.subtaskId;
          await apiClient.tasks.updateSubtask(effectiveEntityId, effectiveSubId, entry.patch);
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision);
        } else if (entry.op === 'deleteSubtask') {
          const effectiveSubId = subtaskIdAliasMap.get(entry.subtaskId) ?? entry.subtaskId;
          await apiClient.sync.push({
            mutations: [
              {
                mutationId: generateQueueId('mut'),
                entityType: 'subtask',
                entityId: effectiveSubId,
                op: 'delete',
                clientUpdatedAt: entry.clientUpdatedAt,
              },
            ],
          });
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision);
        }
      } else if (entry.domain === 'event') {
        if (entry.op === 'create') {
          const created = await apiClient.calendar.createEvent(entry.payload);
          const entityRemap =
            created.id !== entry.entityId ? { from: entry.entityId, to: created.id } : undefined;
          if (entityRemap) {
            idAliasMap.set(entry.entityId, created.id);
          }
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision, entityRemap);
          if (entityRemap) {
            options.onEntityIdRemapped?.(entry.entityId, created.id);
          }
          options.onEventReconciled?.(entry.entityId, created, {
            op: 'create',
            ...(entry.clientUpdatedAt !== undefined
              ? { clientUpdatedAt: entry.clientUpdatedAt }
              : {}),
          });
        } else if (entry.op === 'update') {
          const updated = await apiClient.calendar.updateEvent(effectiveEntityId, entry.patch);
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision);
          options.onEventReconciled?.(effectiveEntityId, updated, {
            op: 'update',
            ...(entry.patch.clientUpdatedAt !== undefined
              ? { clientUpdatedAt: entry.patch.clientUpdatedAt }
              : {}),
          });
        } else if (entry.op === 'delete') {
          await apiClient.calendar.deleteEvent(effectiveEntityId);
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision);
        }
      } else if (entry.domain === 'in_mind') {
        if (entry.op === 'create') {
          const created = await apiClient.inMind.create(entry.payload);
          const entityRemap =
            created.id !== entry.entityId ? { from: entry.entityId, to: created.id } : undefined;
          if (entityRemap) {
            idAliasMap.set(entry.entityId, created.id);
          }
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision, entityRemap);
          if (entityRemap) {
            options.onEntityIdRemapped?.(entry.entityId, created.id);
          }
          options.onInMindReconciled?.(entry.entityId, created, {
            op: 'create',
            ...(entry.clientUpdatedAt !== undefined
              ? { clientUpdatedAt: entry.clientUpdatedAt }
              : {}),
          });
        } else if (entry.op === 'snooze') {
          const updated = await apiClient.inMind.snooze(effectiveEntityId, entry.payload);
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision);
          options.onInMindReconciled?.(effectiveEntityId, updated, {
            op: 'snooze',
            ...(entry.clientUpdatedAt !== undefined
              ? { clientUpdatedAt: entry.clientUpdatedAt }
              : {}),
          });
        } else if (entry.op === 'scheduleToday') {
          const response = await apiClient.inMind.scheduleToday(effectiveEntityId, entry.payload);
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision);
          dispatchLiveTaskHint(response.task.syncSeq, response.task.id);
        } else if (entry.op === 'complete') {
          await apiClient.inMind.complete(effectiveEntityId);
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision);
        } else if (entry.op === 'delete') {
          await apiClient.inMind.delete(effectiveEntityId);
          removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision);
        }
      }

      replayedCount += 1;
    } catch (error) {
      const isIdempotentDeleteLike =
        entry.op === 'delete' || entry.op === 'complete' || entry.op === 'deleteSubtask';

      if (isIdempotentDeleteLike && isNotFoundError(error)) {
        // 404 on delete/complete/deleteSubtask means the resource is already gone -> idempotent success.
        removeEntryAndPersistRemaps(userId, entry.id, domain, sentRevision);
        replayedCount += 1;
        continue;
      }

      const nextAttempts = entry.attempts + 1;
      const exhaustedServerRetries =
        isServerError(error) && nextAttempts >= MAX_SERVER_ERROR_ATTEMPTS;

      if (!isRetryableEntityError(error) || exhaustedServerRetries) {
        // Terminal error (400/403/404/409/422 or >=10 repeated 5xx): mark failed (plus dependent
        // child mutations referencing a failed create's localId) so recovery UI can retry or discard
        // without deadlocking other queued mutations.
        const newlyFailed = markEntryFailedAndCascade(userId, entry, formatErrorMessage(error));
        droppedCount += newlyFailed;
        continue;
      }

      // Retryable error: record attempt and pause replay until next reconnect/visibility/hydrate trigger.
      recordEntryRetryAttempt(userId, entry.id, formatErrorMessage(error));
      hadRetryableFailure = true;
      break;
    } finally {
      inFlightEntryIds.delete(entry.id);
    }
  }

  const remainingCount = readOfflineEntityQueue(userId).filter(
    (item) => item.domain === domain && item.status !== 'failed',
  ).length;

  return {
    replayedCount,
    droppedCount,
    remainingCount,
    hadRetryableFailure,
  };
}

export async function retryFailedOfflineEntityMutations(
  userId: string | null | undefined,
  apiClient?: CedarApiClient,
): Promise<number> {
  if (!isPersistableUserId(userId)) {
    return 0;
  }

  const current = readOfflineEntityQueue(userId);
  const retriedDomains = new Set<OfflineEntityDomain>();
  let retriedCount = 0;

  const updated = current.map((entry) => {
    if (entry.status !== 'failed') {
      return entry;
    }
    retriedCount += 1;
    retriedDomains.add(entry.domain);
    const { lastError: _clearedError, ...rest } = entry;
    return {
      ...rest,
      status: 'pending' as const,
      attempts: 0,
      retryCount: 0,
      revision: (entry.revision ?? 1) + 1,
    } as OfflineEntityQueueEntry;
  });

  if (retriedCount === 0) {
    return 0;
  }

  writeOfflineEntityQueue(userId, updated);

  if (apiClient && !isBrowserOffline()) {
    for (const domain of retriedDomains) {
      await replayOfflineEntityQueue({ userId, domain, apiClient });
    }
  }

  for (const domain of retriedDomains) {
    dispatchDomainSyncHint(domain);
  }

  return retriedCount;
}

export function discardFailedOfflineEntityMutations(userId: string | null | undefined): number {
  if (!isPersistableUserId(userId)) {
    return 0;
  }

  const current = readOfflineEntityQueue(userId);
  const affectedDomains = new Set<OfflineEntityDomain>();
  const remaining: OfflineEntityQueueEntry[] = [];
  let discardedCount = 0;

  for (const entry of current) {
    if (entry.status === 'failed') {
      discardedCount += 1;
      affectedDomains.add(entry.domain);
    } else {
      remaining.push(entry);
    }
  }

  if (discardedCount === 0) {
    return 0;
  }

  writeOfflineEntityQueue(userId, remaining);
  for (const domain of affectedDomains) {
    dispatchDomainSyncHint(domain);
  }

  return discardedCount;
}

export function replayOfflineEntityQueue(
  options: ReplayOfflineEntityQueueOptions,
): Promise<ReplayOfflineEntityQueueResult> {
  if (!isPersistableUserId(options.userId)) {
    return Promise.resolve({
      replayedCount: 0,
      droppedCount: 0,
      remainingCount: 0,
      hadRetryableFailure: false,
    });
  }

  const lockKey = `${options.userId.trim()}:${options.domain}`;
  const existing = inFlightReplays.get(lockKey);
  if (existing) {
    return existing;
  }

  const promise = withOptionalCrossTabLock(`cedar-offline-entity-replay:${lockKey}`, () =>
    runReplayPass(options),
  ).finally(() => {
    if (inFlightReplays.get(lockKey) === promise) {
      inFlightReplays.delete(lockKey);
    }
  });

  inFlightReplays.set(lockKey, promise);
  return promise;
}
