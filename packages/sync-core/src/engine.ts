import type {
  ApiErrorCode,
  AttachmentKind,
  AttachmentUploadStatus,
  ConfirmAttachmentInput,
  Note,
  NoteAiStatus,
  NoteAttachment,
  NoteCaptureType,
  PresignAttachmentInput,
  SyncHintEvent,
  SyncMutation,
  SyncPullChange,
  SyncPushRequest,
} from '@cedar/domain';
import {
  API_ERROR_CODES,
  ATTACHMENT_KINDS,
  ATTACHMENT_LIMITS,
  ATTACHMENT_UPLOAD_STATUSES,
  NOTE_AI_STATUSES,
  NOTE_CAPTURE_TYPES,
} from '@cedar/domain/constants';
import { type ExtractedSyncError, OfflineAttachmentLimitError, extractSyncError } from './errors';
import type {
  CreateSyncEngineOptions,
  DeleteNoteLocalResult,
  EnqueueAttachmentInput,
  EnqueueMutationInput,
  LocalConflictCopy,
  QueuedAttachment,
  QueuedMutation,
  SaveNoteLocalInput,
  SaveNoteLocalResult,
  SyncCompletedBroadcastMessage,
  SyncEngine,
  SyncEngineState,
  SyncListener,
  SyncSnapshot,
  SyncStorageAdapter,
} from './types';

const DEFAULT_BATCH_SIZE = 50;
const MAX_BATCH_SIZE = 100;
const DEFAULT_SYNC_HINT_DEBOUNCE_MS = 150;
const CROSS_TAB_LOCK_PREFIX = 'cedar-sync:';

const storageFallbackLockNames = new WeakMap<SyncStorageAdapter, string>();
let fallbackStorageLockCounter = 0;

function resolveLockName(storage: SyncStorageAdapter, explicitLockName?: string): string {
  const trimmed = explicitLockName?.trim();
  if (trimmed !== undefined && trimmed.length > 0) {
    return trimmed;
  }
  const storageDbName = storage.dbName?.trim();
  if (storageDbName !== undefined && storageDbName.length > 0) {
    return storageDbName;
  }
  const existing = storageFallbackLockNames.get(storage);
  if (existing !== undefined) {
    return existing;
  }
  fallbackStorageLockCounter += 1;
  const assigned = `memory-${fallbackStorageLockCounter}`;
  storageFallbackLockNames.set(storage, assigned);
  return assigned;
}

function createSourceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sync-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isSyncCompletedMessage(data: unknown): data is SyncCompletedBroadcastMessage {
  if (typeof data !== 'object' || data === null) {
    return false;
  }
  const record = data as Record<string, unknown>;
  return (
    record.type === 'SYNC_COMPLETED' &&
    typeof record.sourceId === 'string' &&
    record.sourceId.length > 0 &&
    typeof record.cursor === 'number' &&
    Number.isFinite(record.cursor) &&
    typeof record.syncedAt === 'string'
  );
}

function defaultIsOnline(): boolean {
  if (
    typeof globalThis.navigator !== 'undefined' &&
    typeof globalThis.navigator.onLine === 'boolean'
  ) {
    return globalThis.navigator.onLine;
  }
  return true;
}

function defaultNow(): string {
  return new Date().toISOString();
}

function defaultGenerateId(): string {
  return crypto.randomUUID();
}

function countMutations(mutations: readonly QueuedMutation[]): {
  pendingMutationsCount: number;
  failedMutationsCount: number;
} {
  let pendingMutationsCount = 0;
  let failedMutationsCount = 0;
  for (const mutation of mutations) {
    if (mutation.status === 'failed') {
      failedMutationsCount += 1;
    } else {
      pendingMutationsCount += 1;
    }
  }
  return { pendingMutationsCount, failedMutationsCount };
}

function isNotFoundSyncError(error: unknown, info: ExtractedSyncError): boolean {
  if (info.code === 'NOT_FOUND') {
    return true;
  }
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const record = error as { status?: unknown; response?: { status?: unknown } };
  return record.status === 404 || record.response?.status === 404;
}

function isQuotaExceededStorageError(error: unknown): boolean {
  if (error instanceof Error && error.name === 'QuotaExceededError') {
    return true;
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'QuotaExceededError'
  );
}

function snapshotsEqual(a: SyncSnapshot, b: SyncSnapshot): boolean {
  return (
    a.state === b.state &&
    a.cursor === b.cursor &&
    a.pendingMutationsCount === b.pendingMutationsCount &&
    a.failedMutationsCount === b.failedMutationsCount &&
    a.pendingAttachmentsCount === b.pendingAttachmentsCount &&
    a.lastSyncedAt === b.lastSyncedAt &&
    a.lastErrorCode === b.lastErrorCode &&
    a.lastErrorMessage === b.lastErrorMessage
  );
}

function shouldApplyServerChange(localNote: Note | null, change: SyncPullChange): boolean {
  if (localNote === null) {
    return true;
  }
  if (change.syncSeq !== localNote.syncSeq) {
    return change.syncSeq > localNote.syncSeq;
  }
  if (change.version !== localNote.version) {
    return change.version > localNote.version;
  }
  return true;
}

function readStringField(
  data: Record<string, unknown> | null,
  key: string,
  fallback: string,
): string {
  if (data !== null && typeof data[key] === 'string') {
    return data[key];
  }
  return fallback;
}

function readNullableStringField(
  data: Record<string, unknown> | null,
  key: string,
  fallback: string | null,
): string | null {
  if (data === null || !(key in data)) {
    return fallback;
  }
  const value = data[key];
  if (value === null) {
    return null;
  }
  return typeof value === 'string' ? value : fallback;
}

function readBooleanField(
  data: Record<string, unknown> | null,
  key: string,
  fallback: boolean,
): boolean {
  if (data !== null && typeof data[key] === 'boolean') {
    return data[key];
  }
  return fallback;
}

function readTagSlugs(
  data: Record<string, unknown> | null,
  fallback: string[] | undefined,
): string[] | undefined {
  if (data === null || !('tagSlugs' in data)) {
    return fallback;
  }
  const raw = data.tagSlugs;
  if (!Array.isArray(raw)) {
    return fallback;
  }
  const tags = raw.filter((item): item is string => typeof item === 'string');
  return tags;
}

const NOTE_CAPTURE_TYPE_SET: ReadonlySet<string> = new Set(NOTE_CAPTURE_TYPES);
const NOTE_AI_STATUS_SET: ReadonlySet<string> = new Set(NOTE_AI_STATUSES);
const API_ERROR_CODE_SET: ReadonlySet<string> = new Set(API_ERROR_CODES);
const ATTACHMENT_KIND_SET: ReadonlySet<string> = new Set(ATTACHMENT_KINDS);
const ATTACHMENT_UPLOAD_STATUS_SET: ReadonlySet<string> = new Set(ATTACHMENT_UPLOAD_STATUSES);

const ISO_DATETIME_WITH_OFFSET_REGEX =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d|[+-](?:[01]\d|2[0-3]))$/;

function isNoteCaptureType(value: unknown): value is NoteCaptureType {
  return typeof value === 'string' && NOTE_CAPTURE_TYPE_SET.has(value);
}

function isNoteAiStatus(value: unknown): value is NoteAiStatus {
  return typeof value === 'string' && NOTE_AI_STATUS_SET.has(value);
}

function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === 'string' && API_ERROR_CODE_SET.has(value);
}

function isAttachmentKind(value: unknown): value is AttachmentKind {
  return typeof value === 'string' && ATTACHMENT_KIND_SET.has(value);
}

function isAttachmentUploadStatus(value: unknown): value is AttachmentUploadStatus {
  return typeof value === 'string' && ATTACHMENT_UPLOAD_STATUS_SET.has(value);
}

function isIsoDateTimeWithOffset(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const match = ISO_DATETIME_WITH_OFFSET_REGEX.exec(value);
  if (match === null) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function parseTrimmedString(value: unknown, min: number, max: number): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    return null;
  }
  return trimmed;
}

function isNullablePositiveInt(value: unknown, max?: number): value is number | null {
  if (value === null) {
    return true;
  }
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    (max === undefined || value <= max)
  );
}

function isNullableNonNegativeInt(value: unknown, max?: number): value is number | null {
  if (value === null) {
    return true;
  }
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    (max === undefined || value <= max)
  );
}

function parseNoteAttachment(value: unknown): NoteAttachment | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const id = parseTrimmedString(record.id, 1, 128);
  const noteId = parseTrimmedString(record.noteId, 1, 128);
  const userId = parseTrimmedString(record.userId, 1, 128);
  const mimeType = parseTrimmedString(record.mimeType, 1, 128);
  const fileName = parseTrimmedString(record.fileName, 1, 255);

  if (
    id === null ||
    noteId === null ||
    userId === null ||
    mimeType === null ||
    fileName === null ||
    !isAttachmentKind(record.kind) ||
    typeof record.sizeBytes !== 'number' ||
    !Number.isInteger(record.sizeBytes) ||
    record.sizeBytes <= 0 ||
    typeof record.r2Key !== 'string' ||
    record.r2Key.length < 1 ||
    !isAttachmentUploadStatus(record.uploadStatus) ||
    !isNullableNonNegativeInt(record.durationSeconds, ATTACHMENT_LIMITS.MAX_VOICE_SECONDS) ||
    !isNullablePositiveInt(record.widthPx) ||
    !isNullablePositiveInt(record.heightPx) ||
    !isNullablePositiveInt(record.pageCount, ATTACHMENT_LIMITS.MAX_PDF_PAGES) ||
    (record.extractedText !== null && typeof record.extractedText !== 'string') ||
    !isIsoDateTimeWithOffset(record.createdAt) ||
    !isIsoDateTimeWithOffset(record.updatedAt)
  ) {
    return null;
  }

  return {
    id,
    noteId,
    userId,
    kind: record.kind,
    mimeType,
    fileName,
    sizeBytes: record.sizeBytes,
    r2Key: record.r2Key,
    uploadStatus: record.uploadStatus,
    durationSeconds: record.durationSeconds,
    widthPx: record.widthPx,
    heightPx: record.heightPx,
    pageCount: record.pageCount,
    extractedText: record.extractedText,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function readAttachments(
  data: Record<string, unknown> | null,
  fallback: NoteAttachment[] | undefined,
): NoteAttachment[] | undefined {
  if (data === null || !('attachments' in data)) {
    return fallback;
  }
  const raw = data.attachments;
  if (!Array.isArray(raw)) {
    return fallback;
  }
  const parsed: NoteAttachment[] = [];
  for (const item of raw) {
    const attachment = parseNoteAttachment(item);
    if (attachment !== null) {
      parsed.push(attachment);
    }
  }
  return parsed;
}

function filterAttachmentsNotQueuedForDelete(
  attachments: NoteAttachment[] | undefined,
  pendingDeleteIds: ReadonlySet<string>,
): NoteAttachment[] | undefined {
  if (attachments === undefined || pendingDeleteIds.size === 0) {
    return attachments;
  }
  return attachments.filter((item) => !pendingDeleteIds.has(item.id));
}

function sanitizePullChangeForPendingAttachmentDeletes(
  change: SyncPullChange,
  pendingDeleteIds: ReadonlySet<string>,
): SyncPullChange {
  if (
    pendingDeleteIds.size === 0 ||
    change.entityType !== 'note' ||
    change.data === null ||
    !Array.isArray(change.data.attachments)
  ) {
    return change;
  }
  const filtered = change.data.attachments.filter((item) => {
    if (typeof item !== 'object' || item === null) {
      return true;
    }
    const id = (item as { id?: unknown }).id;
    return typeof id !== 'string' || !pendingDeleteIds.has(id);
  });
  if (filtered.length === change.data.attachments.length) {
    return change;
  }
  return {
    ...change,
    data: {
      ...change.data,
      attachments: filtered,
    },
  };
}

function materializeNoteFromPullChange(change: SyncPullChange, localNote: Note | null): Note {
  const data = change.data;

  const captureType =
    data !== null && 'captureType' in data && isNoteCaptureType(data.captureType)
      ? data.captureType
      : (localNote?.captureType ?? 'text');

  const aiStatus =
    data !== null && 'aiStatus' in data && isNoteAiStatus(data.aiStatus)
      ? data.aiStatus
      : (localNote?.aiStatus ?? 'none');

  let aiErrorCode = localNote?.aiErrorCode ?? null;
  if (data !== null && 'aiErrorCode' in data) {
    if (data.aiErrorCode === null) {
      aiErrorCode = null;
    } else if (isApiErrorCode(data.aiErrorCode)) {
      aiErrorCode = data.aiErrorCode;
    }
  }

  const tagSlugs = readTagSlugs(data, localNote?.tagSlugs);
  const attachments = readAttachments(data, localNote?.attachments);

  return {
    id: change.entityId,
    userId: readStringField(data, 'userId', localNote?.userId ?? 'unknown'),
    title: readNullableStringField(data, 'title', localNote?.title ?? null),
    body: readStringField(data, 'body', localNote?.body ?? ''),
    transcript: readNullableStringField(data, 'transcript', localNote?.transcript ?? null),
    summary: readNullableStringField(data, 'summary', localNote?.summary ?? null),
    captureType,
    aiEnabled: readBooleanField(data, 'aiEnabled', localNote?.aiEnabled ?? false),
    aiStatus,
    aiErrorCode,
    conflictCopyBody: readNullableStringField(
      data,
      'conflictCopyBody',
      localNote?.conflictCopyBody ?? null,
    ),
    pinned: readBooleanField(data, 'pinned', localNote?.pinned ?? false),
    archived: readBooleanField(data, 'archived', localNote?.archived ?? false),
    ...(tagSlugs !== undefined ? { tagSlugs } : {}),
    ...(attachments !== undefined ? { attachments } : {}),
    version: change.version,
    syncSeq: change.syncSeq,
    createdAt: readStringField(data, 'createdAt', localNote?.createdAt ?? change.updatedAt),
    updatedAt: change.updatedAt,
    deletedAt: change.op === 'delete' ? (change.deletedAt ?? change.updatedAt) : change.deletedAt,
  };
}

export function createSyncEngine(options: CreateSyncEngineOptions): SyncEngine {
  const { storage, transport, clientId, onConflictCopy, onRemoteChange } = options;
  const maxOfflineAttachments = Math.max(
    0,
    Math.floor(options.maxOfflineAttachments ?? ATTACHMENT_LIMITS.MAX_OFFLINE_ATTACHMENTS),
  );
  const batchSize = Math.min(
    MAX_BATCH_SIZE,
    Math.max(1, Math.floor(options.batchSize ?? DEFAULT_BATCH_SIZE)),
  );
  const syncHintDebounceMs = Math.max(
    0,
    Math.floor(options.syncHintDebounceMs ?? DEFAULT_SYNC_HINT_DEBOUNCE_MS),
  );
  const checkOnline = options.isOnline ?? defaultIsOnline;
  const now = options.now ?? defaultNow;
  const generateId = options.generateId ?? defaultGenerateId;
  const lockName = resolveLockName(storage, options.lockName);
  const crossTabChannelName = `${CROSS_TAB_LOCK_PREFIX}${lockName}`;
  const sourceId = createSourceId();

  const listeners = new Set<SyncListener>();
  let initialized = false;
  let disposed = false;
  let inFlightSync: Promise<SyncSnapshot> | null = null;
  let dirtyDuringSync = false;
  let lastCycleAbortedByNetworkOrStorage = false;
  let mutationWriteChain: Promise<void> = Promise.resolve();
  let attachmentEnqueueChain: Promise<void> = Promise.resolve();
  let hintTimer: ReturnType<typeof setTimeout> | null = null;
  let scheduledSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingHintSeq = 0;
  let cursorEpoch = 0;
  const inFlightMutationIds = new Set<string>();
  const cancelledUploadingAttachmentIds = new Set<string>();
  let broadcastChannel: BroadcastChannel | null = null;

  async function clearConflictCopiesForNote(noteId: string): Promise<void> {
    const copies = await storage.listConflictCopies(noteId);
    for (const copy of copies) {
      await storage.deleteConflictCopy(copy.id);
    }
  }

  let snapshot: SyncSnapshot = Object.freeze({
    state: checkOnline() ? 'idle' : 'offline',
    cursor: 0,
    pendingMutationsCount: 0,
    failedMutationsCount: 0,
    pendingAttachmentsCount: 0,
    lastSyncedAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
  });

  function setSnapshot(patch: Partial<SyncSnapshot>): SyncSnapshot {
    const next: SyncSnapshot = Object.freeze({
      ...snapshot,
      ...patch,
    });
    if (!snapshotsEqual(snapshot, next)) {
      snapshot = next;
      for (const listener of listeners) {
        listener(snapshot);
      }
    }
    return snapshot;
  }

  function runSerializedMutationWrite<T>(work: () => Promise<T>): Promise<T> {
    const next = mutationWriteChain.then(work, work);
    mutationWriteChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function scheduleImmediateFollowUpIfRaced(startedWhileSyncing: boolean): void {
    if (
      startedWhileSyncing &&
      inFlightSync === null &&
      !disposed &&
      checkOnline() &&
      !lastCycleAbortedByNetworkOrStorage
    ) {
      dirtyDuringSync = false;
      void syncNow();
    }
  }

  async function refreshCountsAndCursor(): Promise<SyncSnapshot> {
    const [cursor, mutations, attachments, attachmentDeletes] = await Promise.all([
      storage.getCursor(),
      storage.listOutboxMutations(),
      storage.listOutboxAttachments(),
      storage.listOutboxAttachmentDeletes(),
    ]);
    initialized = true;
    const { pendingMutationsCount, failedMutationsCount } = countMutations(mutations);
    return setSnapshot({
      cursor,
      pendingMutationsCount,
      failedMutationsCount,
      pendingAttachmentsCount: attachments.length + attachmentDeletes.length,
    });
  }

  async function ensureInitialized(): Promise<void> {
    if (!initialized) {
      await refreshCountsAndCursor();
    }
  }

  async function initialize(): Promise<SyncSnapshot> {
    const [cursor, mutations, attachments, attachmentDeletes] = await Promise.all([
      storage.getCursor(),
      storage.listOutboxMutations(),
      storage.listOutboxAttachments(),
      storage.listOutboxAttachmentDeletes(),
    ]);
    initialized = true;
    const { pendingMutationsCount, failedMutationsCount } = countMutations(mutations);
    const hasQuotaBlocked = attachments.some((item) => item.status === 'quota_blocked');
    let nextState: SyncEngineState = snapshot.state;
    if (inFlightSync === null) {
      if (!checkOnline()) {
        nextState = 'offline';
      } else if (hasQuotaBlocked) {
        nextState = 'quota_blocked';
      } else if (snapshot.state === 'offline') {
        nextState = 'idle';
      }
    }
    return setSnapshot({
      state: nextState,
      cursor,
      pendingMutationsCount,
      failedMutationsCount,
      pendingAttachmentsCount: attachments.length + attachmentDeletes.length,
    });
  }

  function postSyncCompletedBroadcast(cursor: number, syncedAt: string): void {
    if (disposed || broadcastChannel === null) {
      return;
    }
    const message: SyncCompletedBroadcastMessage = {
      type: 'SYNC_COMPLETED',
      sourceId,
      cursor,
      syncedAt,
    };
    try {
      broadcastChannel.postMessage(message);
    } catch {
      // Ignore postMessage failures on closed or restricted channels.
    }
  }

  async function handlePeerSyncCompleted(message: SyncCompletedBroadcastMessage): Promise<void> {
    if (disposed || message.sourceId === sourceId) {
      return;
    }
    try {
      const [storageCursor, mutations, attachments, attachmentDeletes] = await Promise.all([
        storage.getCursor(),
        storage.listOutboxMutations(),
        storage.listOutboxAttachments(),
        storage.listOutboxAttachmentDeletes(),
      ]);
      if (disposed) {
        return;
      }
      initialized = true;
      const { pendingMutationsCount, failedMutationsCount } = countMutations(mutations);
      const pendingAttachmentsCount = attachments.length + attachmentDeletes.length;
      const hasQuotaBlocked = attachments.some((item) => item.status === 'quota_blocked');
      const hasFailedAttachment = attachments.some((item) => item.status === 'failed');

      const nextLastSyncedAt =
        snapshot.lastSyncedAt === null || message.syncedAt > snapshot.lastSyncedAt
          ? message.syncedAt
          : snapshot.lastSyncedAt;

      const patch: Partial<SyncSnapshot> = {
        cursor: storageCursor,
        pendingMutationsCount,
        failedMutationsCount,
        pendingAttachmentsCount,
        lastSyncedAt: nextLastSyncedAt,
      };

      if (inFlightSync === null) {
        if (!checkOnline()) {
          patch.state = 'offline';
        } else if (hasQuotaBlocked) {
          patch.state = 'quota_blocked';
        } else if (failedMutationsCount === 0 && !hasFailedAttachment) {
          patch.state = 'idle';
          patch.lastErrorCode = null;
          patch.lastErrorMessage = null;
        }
      }

      setSnapshot(patch);

      if (message.cursor > storageCursor && checkOnline() && !disposed) {
        handleSyncHint({ type: 'SYNC_HINT', seq: message.cursor });
      }
    } catch {
      // Ignore transient storage errors while handling peer broadcast refresh.
    }
  }

  function handleBroadcastMessage(event: MessageEvent): void {
    if (disposed || !isSyncCompletedMessage(event.data)) {
      return;
    }
    if (event.data.sourceId === sourceId) {
      return;
    }
    void handlePeerSyncCompleted(event.data);
  }

  if (typeof globalThis.BroadcastChannel === 'function') {
    try {
      const channel = new globalThis.BroadcastChannel(crossTabChannelName);
      (channel as BroadcastChannel & { unref?: () => void }).unref?.();
      if (typeof channel.addEventListener === 'function') {
        channel.addEventListener('message', handleBroadcastMessage);
      } else {
        channel.onmessage = handleBroadcastMessage;
      }
      broadcastChannel = channel;
    } catch {
      broadcastChannel = null;
    }
  }

  function getSnapshot(): SyncSnapshot {
    return snapshot;
  }

  function subscribe(listener: SyncListener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  async function saveNoteLocal(input: SaveNoteLocalInput): Promise<SaveNoteLocalResult> {
    const startedWhileSyncing = inFlightSync !== null;
    const result = await runSerializedMutationWrite(async (): Promise<SaveNoteLocalResult> => {
      await ensureInitialized();
      const timestamp = now();
      const noteId = input.id ?? generateId();
      const [existing, outboxMutations] = await Promise.all([
        storage.getNote(noteId),
        storage.listOutboxMutations(),
      ]);

      const pendingForNote = outboxMutations.filter(
        (m) => m.entityType === 'note' && m.entityId === noteId && m.status === 'pending',
      );
      const lastPending = pendingForNote[pendingForNote.length - 1];
      const coalescable =
        lastPending !== undefined &&
        lastPending.op === 'upsert' &&
        !inFlightMutationIds.has(lastPending.mutationId)
          ? lastPending
          : undefined;

      const baseVersion = coalescable?.baseVersion ?? existing?.version ?? input.version ?? 0;

      const aiEnabled = input.aiEnabled ?? existing?.aiEnabled ?? false;
      const tagSlugs = input.tagSlugs !== undefined ? input.tagSlugs : existing?.tagSlugs;
      const attachments =
        input.attachments !== undefined ? input.attachments : existing?.attachments;

      const note: Note = {
        id: noteId,
        userId: input.userId ?? existing?.userId ?? 'local',
        title: input.title !== undefined ? input.title : (existing?.title ?? null),
        body: input.body,
        transcript:
          input.transcript !== undefined ? input.transcript : (existing?.transcript ?? null),
        summary: input.summary !== undefined ? input.summary : (existing?.summary ?? null),
        captureType: input.captureType ?? existing?.captureType ?? 'text',
        aiEnabled,
        aiStatus: input.aiStatus ?? existing?.aiStatus ?? (aiEnabled ? 'queued' : 'none'),
        aiErrorCode:
          input.aiErrorCode !== undefined ? input.aiErrorCode : (existing?.aiErrorCode ?? null),
        conflictCopyBody:
          input.conflictCopyBody !== undefined
            ? input.conflictCopyBody
            : (existing?.conflictCopyBody ?? null),
        pinned: input.pinned ?? existing?.pinned ?? false,
        archived: input.archived ?? existing?.archived ?? false,
        ...(tagSlugs !== undefined ? { tagSlugs } : {}),
        ...(attachments !== undefined ? { attachments } : {}),
        version: existing?.version ?? input.version ?? 0,
        syncSeq: existing?.syncSeq ?? input.syncSeq ?? 0,
        createdAt: existing?.createdAt ?? input.createdAt ?? timestamp,
        updatedAt: input.updatedAt ?? timestamp,
        deletedAt: input.deletedAt !== undefined ? input.deletedAt : null,
      };

      const mutation: QueuedMutation = {
        mutationId: generateId(),
        entityType: 'note',
        entityId: note.id,
        op: 'upsert',
        baseVersion,
        payload: {
          id: note.id,
          title: note.title,
          body: note.body,
          transcript: note.transcript,
          captureType: note.captureType,
          aiEnabled: note.aiEnabled,
          pinned: note.pinned,
          archived: note.archived,
          ...(note.conflictCopyBody !== undefined
            ? { conflictCopyBody: note.conflictCopyBody }
            : {}),
          ...(note.tagSlugs !== undefined ? { tagSlugs: note.tagSlugs } : {}),
        },
        clientUpdatedAt: timestamp,
        enqueuedAt: coalescable?.enqueuedAt ?? timestamp,
        retryCount: 0,
        status: 'pending',
      };

      await storage.putNote(note);
      if (note.conflictCopyBody === null) {
        await clearConflictCopiesForNote(note.id);
      }
      if (coalescable !== undefined) {
        await storage.removeOutboxMutation(coalescable.mutationId);
      }
      await storage.putOutboxMutation(mutation);
      if (inFlightSync !== null) {
        dirtyDuringSync = true;
      }
      await refreshCountsAndCursor();

      return { note, mutation };
    });

    scheduleImmediateFollowUpIfRaced(startedWhileSyncing);
    return result;
  }

  async function deleteNoteLocal(noteId: string): Promise<DeleteNoteLocalResult> {
    const startedWhileSyncing = inFlightSync !== null;
    const result = await runSerializedMutationWrite(async (): Promise<DeleteNoteLocalResult> => {
      await ensureInitialized();
      const timestamp = now();
      const existing = await storage.getNote(noteId);
      const baseVersion = existing?.version ?? 0;

      if (existing !== null) {
        await storage.putNote({
          ...existing,
          updatedAt: timestamp,
          deletedAt: timestamp,
        });
      }

      const mutation: QueuedMutation = {
        mutationId: generateId(),
        entityType: 'note',
        entityId: noteId,
        op: 'delete',
        baseVersion,
        clientUpdatedAt: timestamp,
        enqueuedAt: timestamp,
        retryCount: 0,
        status: 'pending',
      };

      await storage.putOutboxMutation(mutation);
      if (inFlightSync !== null) {
        dirtyDuringSync = true;
      }
      await refreshCountsAndCursor();

      return { mutation };
    });

    scheduleImmediateFollowUpIfRaced(startedWhileSyncing);
    return result;
  }

  async function enqueueMutation(input: EnqueueMutationInput): Promise<QueuedMutation> {
    const startedWhileSyncing = inFlightSync !== null;
    const result = await runSerializedMutationWrite(async (): Promise<QueuedMutation> => {
      await ensureInitialized();
      const timestamp = now();

      let coalescable: QueuedMutation | undefined;
      if (input.entityType === 'note' && input.op === 'upsert') {
        const outboxMutations = await storage.listOutboxMutations();
        const pendingForNote = outboxMutations.filter(
          (m) => m.entityType === 'note' && m.entityId === input.entityId && m.status === 'pending',
        );
        const lastPending = pendingForNote[pendingForNote.length - 1];
        if (
          lastPending !== undefined &&
          lastPending.op === 'upsert' &&
          !inFlightMutationIds.has(lastPending.mutationId)
        ) {
          coalescable = lastPending;
        }
      }

      const nextMutationId = input.mutationId ?? generateId();
      const baseVersion = coalescable?.baseVersion ?? input.baseVersion;
      const mergedPayload =
        coalescable !== undefined
          ? coalescable.payload !== undefined || input.payload !== undefined
            ? { ...(coalescable.payload ?? {}), ...(input.payload ?? {}) }
            : undefined
          : input.payload;

      const mutation: QueuedMutation = {
        mutationId: nextMutationId,
        entityType: input.entityType,
        entityId: input.entityId,
        op: input.op,
        ...(baseVersion !== undefined ? { baseVersion } : {}),
        ...(mergedPayload !== undefined ? { payload: mergedPayload } : {}),
        clientUpdatedAt: input.clientUpdatedAt ?? timestamp,
        enqueuedAt: coalescable?.enqueuedAt ?? timestamp,
        retryCount: 0,
        status: 'pending',
      };

      if (coalescable !== undefined && coalescable.mutationId !== nextMutationId) {
        await storage.removeOutboxMutation(coalescable.mutationId);
      }
      await storage.putOutboxMutation(mutation);
      if (inFlightSync !== null) {
        dirtyDuringSync = true;
      }
      await refreshCountsAndCursor();
      return mutation;
    });

    scheduleImmediateFollowUpIfRaced(startedWhileSyncing);
    return result;
  }

  async function enqueueAttachment(input: EnqueueAttachmentInput): Promise<QueuedAttachment> {
    const startedWhileSyncing = inFlightSync !== null;
    let result!: QueuedAttachment;

    const run = async (): Promise<void> => {
      await ensureInitialized();
      const existing = await storage.listOutboxAttachments();
      if (existing.length >= maxOfflineAttachments) {
        throw new OfflineAttachmentLimitError(existing.length, maxOfflineAttachments);
      }

      const attachment: QueuedAttachment = {
        id: input.id ?? generateId(),
        noteId: input.noteId,
        kind: input.kind,
        fileName: input.fileName,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        ...(input.durationSeconds !== undefined ? { durationSeconds: input.durationSeconds } : {}),
        ...(input.widthPx !== undefined ? { widthPx: input.widthPx } : {}),
        ...(input.heightPx !== undefined ? { heightPx: input.heightPx } : {}),
        ...(input.pageCount !== undefined ? { pageCount: input.pageCount } : {}),
        blob: input.blob,
        enqueuedAt: now(),
        status: 'pending',
        retryCount: 0,
      };

      await storage.putOutboxAttachment(attachment);
      if (inFlightSync !== null) {
        dirtyDuringSync = true;
      }
      await refreshCountsAndCursor();
      result = attachment;
    };

    const next = attachmentEnqueueChain.then(run, run);
    attachmentEnqueueChain = next.then(
      () => undefined,
      () => undefined,
    );
    await next;
    scheduleImmediateFollowUpIfRaced(startedWhileSyncing);
    return result;
  }

  async function enqueueAttachmentDelete(noteId: string, attachmentId: string): Promise<void> {
    const startedWhileSyncing = inFlightSync !== null;
    let queuedRemoteDelete = false;

    const run = async (): Promise<void> => {
      await ensureInitialized();

      await storage.deleteAttachment(attachmentId);
      const existingNote = await storage.getNote(noteId);
      if (existingNote?.attachments !== undefined) {
        const filteredAttachments = existingNote.attachments.filter(
          (item) => item.id !== attachmentId,
        );
        if (filteredAttachments.length !== existingNote.attachments.length) {
          await storage.putNote({
            ...existingNote,
            attachments: filteredAttachments,
          });
        }
      }

      const pendingUpload = await storage.getOutboxAttachment(attachmentId);
      if (pendingUpload !== null) {
        if (pendingUpload.status === 'uploading') {
          cancelledUploadingAttachmentIds.add(attachmentId);
        }
        await storage.removeOutboxAttachment(attachmentId);
        await storage.removeOutboxAttachmentDelete(attachmentId);
        await refreshCountsAndCursor();
        return;
      }

      const existingDelete = await storage.getOutboxAttachmentDelete(attachmentId);
      if (existingDelete === null) {
        await storage.putOutboxAttachmentDelete({
          attachmentId,
          noteId,
          createdAt: now(),
          attempts: 0,
        });
      }

      queuedRemoteDelete = true;
      if (inFlightSync !== null) {
        dirtyDuringSync = true;
      }
      await refreshCountsAndCursor();
    };

    const next = attachmentEnqueueChain.then(run, run);
    attachmentEnqueueChain = next.then(
      () => undefined,
      () => undefined,
    );
    await next;

    if (queuedRemoteDelete) {
      if (startedWhileSyncing) {
        scheduleImmediateFollowUpIfRaced(startedWhileSyncing);
      } else {
        schedulePendingSync();
      }
    }
  }

  async function retryQuotaBlocked(): Promise<SyncSnapshot> {
    await ensureInitialized();
    const queuedAttachments = await storage.listOutboxAttachments();
    let requeued = false;
    for (const attachment of queuedAttachments) {
      if (attachment.status === 'quota_blocked') {
        await storage.putOutboxAttachment({
          ...attachment,
          status: 'pending',
        });
        requeued = true;
      }
    }
    if (requeued && inFlightSync !== null) {
      dirtyDuringSync = true;
    }
    await refreshCountsAndCursor();
    return syncNow();
  }

  async function retryFailedMutations(): Promise<SyncSnapshot> {
    await runSerializedMutationWrite(async (): Promise<void> => {
      await ensureInitialized();
      const outboxMutations = await storage.listOutboxMutations();
      let requeued = false;
      for (const mutation of outboxMutations) {
        if (mutation.status === 'failed') {
          const { lastErrorCode: _code, lastErrorMessage: _message, ...rest } = mutation;
          await storage.putOutboxMutation({
            ...rest,
            status: 'pending',
          });
          requeued = true;
        }
      }
      if (requeued && inFlightSync !== null) {
        dirtyDuringSync = true;
      }
      await refreshCountsAndCursor();
    });
    return syncNow();
  }

  async function discardFailedMutations(): Promise<SyncSnapshot> {
    let discardedCount = 0;
    const afterDiscardSnapshot = await runSerializedMutationWrite(
      async (): Promise<SyncSnapshot> => {
        await ensureInitialized();
        const outboxMutations = await storage.listOutboxMutations();
        for (const mutation of outboxMutations) {
          if (mutation.status === 'failed') {
            await storage.removeOutboxMutation(mutation.mutationId);
            discardedCount += 1;
          }
        }

        if (discardedCount > 0) {
          // Reset cursor to 0 so the follow-up sync re-fetches canonical server state/tombstones
          // for any entities whose optimistic local writes diverged or whose pull changes were skipped.
          cursorEpoch += 1;
          await storage.setCursor(0);
        }

        const [cursor, remainingMutations, remainingAttachments, remainingAttachmentDeletes] =
          await Promise.all([
            storage.getCursor(),
            storage.listOutboxMutations(),
            storage.listOutboxAttachments(),
            storage.listOutboxAttachmentDeletes(),
          ]);
        const { pendingMutationsCount, failedMutationsCount } = countMutations(remainingMutations);
        const pendingAttachmentsCount =
          remainingAttachments.length + remainingAttachmentDeletes.length;
        const hasFailedAttachment = remainingAttachments.some((item) => item.status === 'failed');
        const hasQuotaBlockedAttachment = remainingAttachments.some(
          (item) => item.status === 'quota_blocked',
        );

        if (
          snapshot.state === 'error' &&
          inFlightSync === null &&
          failedMutationsCount === 0 &&
          !hasFailedAttachment
        ) {
          const nextState: SyncEngineState = !checkOnline()
            ? 'offline'
            : hasQuotaBlockedAttachment
              ? 'quota_blocked'
              : 'idle';
          return setSnapshot({
            state: nextState,
            cursor,
            pendingMutationsCount,
            failedMutationsCount,
            pendingAttachmentsCount,
            lastErrorCode: null,
            lastErrorMessage: null,
          });
        }

        return setSnapshot({
          cursor,
          pendingMutationsCount,
          failedMutationsCount,
          pendingAttachmentsCount,
        });
      },
    );

    if (discardedCount > 0) {
      if (inFlightSync !== null) {
        dirtyDuringSync = true;
      }
      if (checkOnline() && !disposed) {
        return syncNow();
      }
    }

    return afterDiscardSnapshot;
  }

  async function advancePendingBaseVersions(
    entityType: SyncMutation['entityType'],
    entityId: string,
    previousBaseVersion: number | undefined,
    serverVersion: number | undefined,
  ): Promise<void> {
    if (previousBaseVersion === undefined || serverVersion === undefined) {
      return;
    }
    const outboxMutations = await storage.listOutboxMutations();
    for (const item of outboxMutations) {
      if (
        item.entityType === entityType &&
        item.entityId === entityId &&
        item.status === 'pending' &&
        !inFlightMutationIds.has(item.mutationId) &&
        item.baseVersion === previousBaseVersion
      ) {
        await storage.putOutboxMutation({
          ...item,
          baseVersion: Math.max(item.baseVersion, serverVersion),
        });
      }
    }
  }

  async function applyPullChange(
    change: SyncPullChange,
    deletedAttachmentIdsThisCycle: ReadonlySet<string>,
  ): Promise<boolean> {
    const [outboxMutations, pendingAttachmentDeletes] = await Promise.all([
      storage.listOutboxMutations(),
      storage.listOutboxAttachmentDeletes(),
    ]);
    const hasPendingLocalEdit = outboxMutations.some(
      (item) =>
        item.entityType === change.entityType &&
        item.entityId === change.entityId &&
        item.status === 'pending',
    );
    if (hasPendingLocalEdit) {
      return false;
    }

    const pendingDeleteIds = new Set<string>(deletedAttachmentIdsThisCycle);
    for (const item of pendingAttachmentDeletes) {
      pendingDeleteIds.add(item.attachmentId);
    }

    if (change.entityType === 'note') {
      const localNote = await storage.getNote(change.entityId);
      if (!shouldApplyServerChange(localNote, change)) {
        return true;
      }

      if (change.op === 'delete') {
        if (localNote !== null) {
          const filteredAttachments = filterAttachmentsNotQueuedForDelete(
            localNote.attachments,
            pendingDeleteIds,
          );
          await storage.putNote({
            ...localNote,
            ...(filteredAttachments !== undefined ? { attachments: filteredAttachments } : {}),
            conflictCopyBody: null,
            version: change.version,
            syncSeq: change.syncSeq,
            updatedAt: change.updatedAt,
            deletedAt: change.deletedAt ?? change.updatedAt,
          });
        } else if (change.data !== null) {
          const tombstone = materializeNoteFromPullChange(change, null);
          const filteredAttachments = filterAttachmentsNotQueuedForDelete(
            tombstone.attachments,
            pendingDeleteIds,
          );
          await storage.putNote({
            ...tombstone,
            conflictCopyBody: null,
            ...(filteredAttachments !== undefined ? { attachments: filteredAttachments } : {}),
          });
        }
        await clearConflictCopiesForNote(change.entityId);
      } else {
        const merged = materializeNoteFromPullChange(change, localNote);
        const filteredAttachments = filterAttachmentsNotQueuedForDelete(
          merged.attachments,
          pendingDeleteIds,
        );
        await storage.putNote({
          ...merged,
          ...(filteredAttachments !== undefined ? { attachments: filteredAttachments } : {}),
        });
        if (
          change.data !== null &&
          'conflictCopyBody' in change.data &&
          change.data.conflictCopyBody === null
        ) {
          await clearConflictCopiesForNote(change.entityId);
        }
      }
    }

    if (onRemoteChange !== undefined) {
      const effectiveChange = sanitizePullChangeForPendingAttachmentDeletes(
        change,
        pendingDeleteIds,
      );
      await onRemoteChange(effectiveChange);
    }

    return true;
  }

  async function withCrossTabLock<T>(work: () => Promise<T>): Promise<T> {
    const locks =
      typeof globalThis.navigator !== 'undefined' ? globalThis.navigator.locks : undefined;
    if (typeof locks?.request !== 'function') {
      return work();
    }

    let entered = false;
    try {
      return await locks.request(crossTabChannelName, async () => {
        entered = true;
        return await work();
      });
    } catch (error: unknown) {
      if (entered) {
        throw error;
      }
      return work();
    }
  }

  async function executeSyncLocked(): Promise<SyncSnapshot> {
    if (disposed) {
      return snapshot;
    }

    lastCycleAbortedByNetworkOrStorage = false;

    try {
      await ensureInitialized();

      if (!checkOnline()) {
        lastCycleAbortedByNetworkOrStorage = true;
        const [cursor, mutations, attachments, attachmentDeletes] = await Promise.all([
          storage.getCursor(),
          storage.listOutboxMutations(),
          storage.listOutboxAttachments(),
          storage.listOutboxAttachmentDeletes(),
        ]);
        const { pendingMutationsCount, failedMutationsCount } = countMutations(mutations);
        return setSnapshot({
          state: 'offline',
          cursor,
          pendingMutationsCount,
          failedMutationsCount,
          pendingAttachmentsCount: attachments.length + attachmentDeletes.length,
        });
      }

      setSnapshot({
        state: 'syncing',
        lastErrorCode: null,
        lastErrorMessage: null,
      });

      const cursorBeforeSync = await storage.getCursor();
      let drainedMutationsCount = 0;
      let drainedAttachmentDeletesCount = 0;
      let drainedAttachmentsCount = 0;
      let pulledChangesCount = 0;
      const deletedAttachmentIdsThisCycle = new Set<string>();

      let sawQuotaBlocked = false;
      let quotaErrorCode: string | null = null;
      let quotaErrorMessage: string | null = null;
      let sawError = false;
      let runErrorCode: string | null = null;
      let runErrorMessage: string | null = null;

      // Step 1: Push pending outbox mutations in FIFO batches FIRST so offline-created notes
      // exist on the server before attachments reference them in /v1/attachments/presign.
      const pendingMutations = (await storage.listOutboxMutations()).filter(
        (item) => item.status === 'pending',
      );

      for (let offset = 0; offset < pendingMutations.length; offset += batchSize) {
        const batch = pendingMutations.slice(offset, offset + batchSize);
        const batchById = new Map<string, QueuedMutation>();
        const wireMutations: SyncMutation[] = [];

        for (const item of batch) {
          batchById.set(item.mutationId, item);
          inFlightMutationIds.add(item.mutationId);
          wireMutations.push({
            mutationId: item.mutationId,
            entityType: item.entityType,
            entityId: item.entityId,
            op: item.op,
            ...(item.baseVersion !== undefined ? { baseVersion: item.baseVersion } : {}),
            ...(item.payload !== undefined ? { payload: item.payload } : {}),
            clientUpdatedAt: item.clientUpdatedAt,
          });
        }

        const pushRequest: SyncPushRequest = {
          ...(clientId !== undefined ? { clientId } : {}),
          mutations: wireMutations,
        };

        let pushResponse: Awaited<ReturnType<typeof transport.push>>;
        try {
          pushResponse = await transport.push(pushRequest);
        } catch (error: unknown) {
          for (const item of batch) {
            inFlightMutationIds.delete(item.mutationId);
          }
          lastCycleAbortedByNetworkOrStorage = true;
          const info = extractSyncError(error);
          for (const item of batch) {
            await storage.putOutboxMutation({
              ...item,
              retryCount: item.retryCount + 1,
              status: 'pending',
              lastErrorCode: info.code ?? 'NETWORK_ERROR',
              lastErrorMessage: info.message,
            });
          }
          await refreshCountsAndCursor();
          return setSnapshot({
            state: !checkOnline() ? 'offline' : 'error',
            lastErrorCode: info.code ?? 'NETWORK_ERROR',
            lastErrorMessage: info.message,
          });
        }

        try {
          for (const result of pushResponse.results) {
            const queued = batchById.get(result.mutationId);

            switch (result.status) {
              case 'applied':
              case 'duplicate': {
                await runSerializedMutationWrite(async () => {
                  await storage.removeOutboxMutation(result.mutationId);
                  if (result.entityType === 'note') {
                    const existingNote = await storage.getNote(result.entityId);
                    if (
                      existingNote !== null &&
                      (result.serverVersion !== undefined || result.syncSeq !== undefined)
                    ) {
                      await storage.putNote({
                        ...existingNote,
                        version:
                          result.serverVersion !== undefined
                            ? Math.max(existingNote.version, result.serverVersion)
                            : existingNote.version,
                        syncSeq:
                          result.syncSeq !== undefined
                            ? Math.max(existingNote.syncSeq, result.syncSeq)
                            : existingNote.syncSeq,
                      });
                    }
                  }
                  await advancePendingBaseVersions(
                    result.entityType,
                    result.entityId,
                    queued?.baseVersion,
                    result.serverVersion,
                  );
                });
                drainedMutationsCount += 1;
                break;
              }

              case 'conflict_resolved': {
                let createdConflictCopy: LocalConflictCopy | undefined;
                await runSerializedMutationWrite(async () => {
                  await storage.removeOutboxMutation(result.mutationId);
                  const existingNote =
                    result.entityType === 'note' ? await storage.getNote(result.entityId) : null;
                  const tombstoneResult = result as {
                    deleted?: boolean;
                    deletedAt?: string | null;
                  };
                  const isTombstoneDeleted =
                    tombstoneResult.deleted === true ||
                    (typeof tombstoneResult.deletedAt === 'string' &&
                      tombstoneResult.deletedAt.length > 0);
                  const resolvedDeletedAt =
                    typeof tombstoneResult.deletedAt === 'string' &&
                    tombstoneResult.deletedAt.length > 0
                      ? tombstoneResult.deletedAt
                      : now();
                  const providedConflictCopyId =
                    typeof result.conflictCopyId === 'string' && result.conflictCopyId.length > 0
                      ? result.conflictCopyId
                      : undefined;
                  const serverConflictCopyBody =
                    typeof result.conflictCopyBody === 'string'
                      ? result.conflictCopyBody
                      : undefined;

                  if (existingNote !== null) {
                    if (isTombstoneDeleted) {
                      await storage.putNote({
                        ...existingNote,
                        conflictCopyBody: null,
                        deletedAt: resolvedDeletedAt,
                        updatedAt: resolvedDeletedAt,
                        version:
                          result.serverVersion !== undefined
                            ? Math.max(existingNote.version, result.serverVersion)
                            : existingNote.version,
                        syncSeq:
                          result.syncSeq !== undefined
                            ? Math.max(existingNote.syncSeq, result.syncSeq)
                            : existingNote.syncSeq,
                      });
                      await clearConflictCopiesForNote(result.entityId);
                    } else if (
                      result.serverVersion !== undefined ||
                      result.syncSeq !== undefined ||
                      serverConflictCopyBody !== undefined
                    ) {
                      await storage.putNote({
                        ...existingNote,
                        ...(serverConflictCopyBody !== undefined
                          ? { conflictCopyBody: serverConflictCopyBody }
                          : {}),
                        version:
                          result.serverVersion !== undefined
                            ? Math.max(existingNote.version, result.serverVersion)
                            : existingNote.version,
                        syncSeq:
                          result.syncSeq !== undefined
                            ? Math.max(existingNote.syncSeq, result.syncSeq)
                            : existingNote.syncSeq,
                      });
                    }
                  } else if (isTombstoneDeleted && result.entityType === 'note') {
                    await clearConflictCopiesForNote(result.entityId);
                  }

                  if (
                    !isTombstoneDeleted &&
                    (providedConflictCopyId !== undefined ||
                      result.conflictCopySaved === true ||
                      serverConflictCopyBody !== undefined)
                  ) {
                    const payloadBody =
                      queued?.payload !== undefined && typeof queued.payload.body === 'string'
                        ? queued.payload.body
                        : undefined;
                    const conflictBody =
                      serverConflictCopyBody ??
                      existingNote?.conflictCopyBody ??
                      payloadBody ??
                      existingNote?.body ??
                      '';

                    const conflictCopy: LocalConflictCopy = {
                      id: providedConflictCopyId ?? generateId(),
                      noteId: result.entityId,
                      body: conflictBody,
                      capturedAt: pushResponse.serverTime,
                      serverVersion: result.serverVersion ?? existingNote?.version ?? 0,
                    };
                    await storage.putConflictCopy(conflictCopy);
                    createdConflictCopy = conflictCopy;
                  }

                  await advancePendingBaseVersions(
                    result.entityType,
                    result.entityId,
                    queued?.baseVersion,
                    result.serverVersion,
                  );
                });
                if (createdConflictCopy !== undefined) {
                  onConflictCopy?.(createdConflictCopy);
                }
                drainedMutationsCount += 1;
                break;
              }

              case 'quota_blocked': {
                const code = result.errorCode ?? 'INSUFFICIENT_CREDITS';
                const message =
                  result.errorMessage ?? 'AI quota exceeded; note was saved without AI processing.';

                await runSerializedMutationWrite(async () => {
                  await storage.removeOutboxMutation(result.mutationId);
                  if (result.entityType === 'note') {
                    const existingNote = await storage.getNote(result.entityId);
                    if (existingNote !== null) {
                      await storage.putNote({
                        ...existingNote,
                        aiStatus: 'quota_blocked',
                        aiErrorCode: code,
                        version:
                          result.serverVersion !== undefined
                            ? Math.max(existingNote.version, result.serverVersion)
                            : existingNote.version,
                        syncSeq:
                          result.syncSeq !== undefined
                            ? Math.max(existingNote.syncSeq, result.syncSeq)
                            : existingNote.syncSeq,
                      });
                    }
                  }
                  await advancePendingBaseVersions(
                    result.entityType,
                    result.entityId,
                    queued?.baseVersion,
                    result.serverVersion,
                  );
                });

                sawQuotaBlocked = true;
                drainedMutationsCount += 1;
                if (quotaErrorCode === null) {
                  quotaErrorCode = code;
                  quotaErrorMessage = message;
                }
                break;
              }

              case 'rejected': {
                const code = result.errorCode ?? 'VALIDATION_ERROR';
                const message = result.errorMessage ?? 'Mutation was rejected by server.';
                if (queued !== undefined) {
                  await storage.putOutboxMutation({
                    ...queued,
                    retryCount: queued.retryCount + 1,
                    status: 'failed',
                    lastErrorCode: code,
                    lastErrorMessage: message,
                  });
                }
                sawError = true;
                if (runErrorCode === null) {
                  runErrorCode = code;
                  runErrorMessage = message;
                }
                break;
              }
            }
          }
        } finally {
          for (const item of batch) {
            inFlightMutationIds.delete(item.mutationId);
          }
        }

        await refreshCountsAndCursor();
      }

      // Step 2a: Replay durable offline attachment deletions BEFORE uploading new attachments
      // so deleting remote files can free storage quota and stay deleted across pull.
      const queuedAttachmentDeletes = await storage.listOutboxAttachmentDeletes();
      if (queuedAttachmentDeletes.length > 0 && typeof transport.deleteAttachment === 'function') {
        for (const entry of queuedAttachmentDeletes) {
          try {
            await transport.deleteAttachment(entry.attachmentId);
          } catch (error: unknown) {
            const info = extractSyncError(error);
            if (isNotFoundSyncError(error, info)) {
              await storage.removeOutboxAttachmentDelete(entry.attachmentId);
              deletedAttachmentIdsThisCycle.add(entry.attachmentId);
              drainedAttachmentDeletesCount += 1;
              await refreshCountsAndCursor();
              continue;
            }

            if (!checkOnline() || info.isNetwork) {
              lastCycleAbortedByNetworkOrStorage = true;
              await storage.putOutboxAttachmentDelete({
                ...entry,
                attempts: entry.attempts + 1,
                lastError: info.message,
              });
              await refreshCountsAndCursor();
              return setSnapshot({
                state: !checkOnline() ? 'offline' : 'error',
                lastErrorCode: info.code ?? 'NETWORK_ERROR',
                lastErrorMessage: info.message,
              });
            }

            await storage.putOutboxAttachmentDelete({
              ...entry,
              attempts: entry.attempts + 1,
              lastError: info.message,
            });
            sawError = true;
            if (runErrorCode === null) {
              runErrorCode = info.code ?? 'UNKNOWN_ERROR';
              runErrorMessage = info.message;
            }
            await refreshCountsAndCursor();
            continue;
          }

          await storage.removeOutboxAttachmentDelete(entry.attachmentId);
          deletedAttachmentIdsThisCycle.add(entry.attachmentId);
          drainedAttachmentDeletesCount += 1;
          await refreshCountsAndCursor();
        }
      }

      // Step 2b: Upload pending outbox attachments after note mutations have been pushed
      const queuedAttachments = await storage.listOutboxAttachments();
      for (const attachment of queuedAttachments) {
        if (attachment.status !== 'pending' && attachment.status !== 'uploading') {
          continue;
        }
        if (cancelledUploadingAttachmentIds.delete(attachment.id)) {
          continue;
        }

        await storage.putOutboxAttachment({
          ...attachment,
          status: 'uploading',
        });

        let confirmed: NoteAttachment;
        try {
          const presignInput: PresignAttachmentInput = {
            noteId: attachment.noteId,
            kind: attachment.kind,
            fileName: attachment.fileName,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
            ...(attachment.durationSeconds !== undefined
              ? { durationSeconds: attachment.durationSeconds }
              : {}),
            ...(attachment.widthPx !== undefined ? { widthPx: attachment.widthPx } : {}),
            ...(attachment.heightPx !== undefined ? { heightPx: attachment.heightPx } : {}),
            ...(attachment.pageCount !== undefined ? { pageCount: attachment.pageCount } : {}),
          };

          const presigned = await transport.presignAttachment(presignInput);
          await transport.uploadAttachment(presigned.uploadUrl, attachment.blob, presigned.headers);

          const confirmInput: ConfirmAttachmentInput = {
            attachmentId: presigned.attachmentId,
            noteId: attachment.noteId,
            sizeBytes: attachment.sizeBytes,
            ...(attachment.durationSeconds !== undefined
              ? { durationSeconds: attachment.durationSeconds }
              : {}),
            ...(attachment.widthPx !== undefined ? { widthPx: attachment.widthPx } : {}),
            ...(attachment.heightPx !== undefined ? { heightPx: attachment.heightPx } : {}),
            ...(attachment.pageCount !== undefined ? { pageCount: attachment.pageCount } : {}),
          };

          confirmed = await transport.confirmAttachment(presigned.attachmentId, confirmInput);
        } catch (error: unknown) {
          if (cancelledUploadingAttachmentIds.delete(attachment.id)) {
            await refreshCountsAndCursor();
            continue;
          }
          const info = extractSyncError(error);
          if (info.isQuota) {
            await storage.putOutboxAttachment({
              ...attachment,
              status: 'quota_blocked',
              ...(info.code !== null ? { lastErrorCode: info.code } : {}),
              lastErrorMessage: info.message,
            });
            sawQuotaBlocked = true;
            if (quotaErrorCode === null) {
              quotaErrorCode = info.code ?? 'STORAGE_QUOTA_EXCEEDED';
              quotaErrorMessage = info.message;
            }
            continue;
          }

          if (!checkOnline() || info.isNetwork) {
            lastCycleAbortedByNetworkOrStorage = true;
            await storage.putOutboxAttachment({
              ...attachment,
              status: 'pending',
              retryCount: (attachment.retryCount ?? 0) + 1,
              lastErrorCode: info.code ?? 'NETWORK_ERROR',
              lastErrorMessage: info.message,
            });
            await refreshCountsAndCursor();
            return setSnapshot({
              state: !checkOnline() ? 'offline' : 'error',
              lastErrorCode: info.code ?? 'NETWORK_ERROR',
              lastErrorMessage: info.message,
            });
          }

          if (isNotFoundSyncError(error, info)) {
            const currentOutboxMutations = await storage.listOutboxMutations();
            const hasPendingParentNote = currentOutboxMutations.some(
              (item) =>
                item.entityType === 'note' &&
                item.entityId === attachment.noteId &&
                item.status === 'pending',
            );
            if (hasPendingParentNote) {
              await storage.putOutboxAttachment({
                ...attachment,
                status: 'pending',
                retryCount: (attachment.retryCount ?? 0) + 1,
                lastErrorCode: 'NOT_FOUND',
                lastErrorMessage: info.message,
              });
              sawError = true;
              if (runErrorCode === null) {
                runErrorCode = 'NOT_FOUND';
                runErrorMessage = info.message;
              }
              continue;
            }
          }

          await storage.putOutboxAttachment({
            ...attachment,
            status: 'failed',
            retryCount: (attachment.retryCount ?? 0) + 1,
            lastErrorCode: info.code ?? 'UNKNOWN_ERROR',
            lastErrorMessage: info.message,
          });
          sawError = true;
          if (runErrorCode === null) {
            runErrorCode = info.code ?? 'UNKNOWN_ERROR';
            runErrorMessage = info.message;
          }
          continue;
        }

        if (cancelledUploadingAttachmentIds.delete(attachment.id)) {
          await storage.deleteAttachment(confirmed.id);
          await storage.putOutboxAttachmentDelete({
            attachmentId: confirmed.id,
            noteId: attachment.noteId,
            createdAt: now(),
            attempts: 0,
          });
          dirtyDuringSync = true;
          drainedAttachmentsCount += 1;
          await refreshCountsAndCursor();
          continue;
        }

        await storage.putAttachment(confirmed);
        await storage.removeOutboxAttachment(attachment.id);
        drainedAttachmentsCount += 1;
        await refreshCountsAndCursor();
      }

      // Step 3: Pull delta in a loop while hasMore is true
      let fetchCursor = await storage.getCursor();
      let persistedCursor = fetchCursor;
      let minSkippedSeq: number | null = null;
      const pullCursorEpoch = cursorEpoch;
      let keepPulling = true;

      while (keepPulling) {
        let pullResponse: Awaited<ReturnType<typeof transport.pull>>;
        try {
          pullResponse = await transport.pull(fetchCursor);
        } catch (error: unknown) {
          lastCycleAbortedByNetworkOrStorage = true;
          const info = extractSyncError(error);
          await refreshCountsAndCursor();
          return setSnapshot({
            state: !checkOnline() ? 'offline' : 'error',
            lastErrorCode: info.code ?? 'NETWORK_ERROR',
            lastErrorMessage: info.message,
          });
        }

        pulledChangesCount += pullResponse.changes.length;
        for (const change of pullResponse.changes) {
          const applied = await applyPullChange(change, deletedAttachmentIdsThisCycle);
          if (!applied) {
            minSkippedSeq =
              minSkippedSeq === null ? change.syncSeq : Math.min(minSkippedSeq, change.syncSeq);
          }
        }

        if (cursorEpoch !== pullCursorEpoch) {
          persistedCursor = await storage.getCursor();
          setSnapshot({ cursor: persistedCursor });
          break;
        }

        const nextFetchCursor = Math.max(fetchCursor, pullResponse.nextCursor);
        const safePersistedCursor =
          minSkippedSeq === null
            ? nextFetchCursor
            : Math.max(persistedCursor, Math.min(nextFetchCursor, Math.max(0, minSkippedSeq - 1)));

        if (safePersistedCursor !== persistedCursor) {
          await storage.setCursor(safePersistedCursor);
          persistedCursor = safePersistedCursor;
        }

        const madeProgress = nextFetchCursor > fetchCursor || pullResponse.changes.length > 0;
        fetchCursor = nextFetchCursor;
        setSnapshot({ cursor: persistedCursor });

        keepPulling = pullResponse.hasMore && madeProgress;
      }

      const currentCursor = persistedCursor;

      const [remainingMutations, remainingAttachments, remainingAttachmentDeletes] =
        await Promise.all([
          storage.listOutboxMutations(),
          storage.listOutboxAttachments(),
          storage.listOutboxAttachmentDeletes(),
        ]);
      const { pendingMutationsCount, failedMutationsCount } = countMutations(remainingMutations);
      const pendingAttachmentsCount =
        remainingAttachments.length + remainingAttachmentDeletes.length;

      const blockedAttachment = remainingAttachments.find(
        (item) => item.status === 'quota_blocked',
      );
      const syncedAt = now();
      const didSyncChange =
        currentCursor > cursorBeforeSync ||
        drainedMutationsCount > 0 ||
        drainedAttachmentDeletesCount > 0 ||
        drainedAttachmentsCount > 0 ||
        pulledChangesCount > 0;

      if (sawError) {
        return setSnapshot({
          state: 'error',
          cursor: currentCursor,
          pendingMutationsCount,
          failedMutationsCount,
          pendingAttachmentsCount,
          lastErrorCode: runErrorCode,
          lastErrorMessage: runErrorMessage,
        });
      }

      if (sawQuotaBlocked || blockedAttachment !== undefined) {
        const nextSnap = setSnapshot({
          state: 'quota_blocked',
          cursor: currentCursor,
          pendingMutationsCount,
          failedMutationsCount,
          pendingAttachmentsCount,
          lastSyncedAt: syncedAt,
          lastErrorCode:
            quotaErrorCode ?? blockedAttachment?.lastErrorCode ?? 'INSUFFICIENT_CREDITS',
          lastErrorMessage:
            quotaErrorMessage ?? blockedAttachment?.lastErrorMessage ?? 'Quota limit reached.',
        });
        if (didSyncChange) {
          postSyncCompletedBroadcast(currentCursor, syncedAt);
        }
        return nextSnap;
      }

      const nextSnap = setSnapshot({
        state: 'idle',
        cursor: currentCursor,
        pendingMutationsCount,
        failedMutationsCount,
        pendingAttachmentsCount,
        lastSyncedAt: syncedAt,
        lastErrorCode: null,
        lastErrorMessage: null,
      });
      if (didSyncChange) {
        postSyncCompletedBroadcast(currentCursor, syncedAt);
      }
      return nextSnap;
    } catch (error: unknown) {
      lastCycleAbortedByNetworkOrStorage = true;
      inFlightMutationIds.clear();
      const info = extractSyncError(error);
      const errorCode =
        info.code ??
        (isQuotaExceededStorageError(error) ? 'STORAGE_QUOTA_EXCEEDED' : 'STORAGE_ERROR');
      const errorMessage = info.message || 'Local storage operation failed during sync.';

      try {
        await refreshCountsAndCursor();
      } catch {
        // Storage may still be unavailable; preserve last known counts and transition to error.
      }

      return setSnapshot({
        state: 'error',
        lastErrorCode: errorCode,
        lastErrorMessage: errorMessage,
      });
    }
  }

  async function executeSync(): Promise<SyncSnapshot> {
    return withCrossTabLock(executeSyncLocked);
  }

  function clearScheduledSyncTimer(): void {
    if (scheduledSyncTimer !== null) {
      clearTimeout(scheduledSyncTimer);
      scheduledSyncTimer = null;
    }
  }

  function schedulePendingSync(): void {
    if (disposed || !checkOnline()) {
      return;
    }
    if (inFlightSync !== null) {
      dirtyDuringSync = true;
      return;
    }
    clearScheduledSyncTimer();
    scheduledSyncTimer = setTimeout(() => {
      scheduledSyncTimer = null;
      if (disposed || inFlightSync !== null || !checkOnline()) {
        return;
      }
      void syncNow();
    }, syncHintDebounceMs);
  }

  function scheduleSyncHintFlush(): void {
    if (disposed) {
      return;
    }
    if (hintTimer !== null) {
      clearTimeout(hintTimer);
    }
    hintTimer = setTimeout(() => {
      hintTimer = null;
      void flushSyncHint();
    }, syncHintDebounceMs);
  }

  async function flushSyncHint(): Promise<void> {
    if (disposed) {
      return;
    }
    await ensureInitialized();
    if (pendingHintSeq <= snapshot.cursor) {
      return;
    }
    if (inFlightSync !== null) {
      return;
    }
    await syncNow();
  }

  function triggerFollowUpSyncIfNeeded(): void {
    if (disposed || inFlightSync !== null) {
      return;
    }

    if (dirtyDuringSync) {
      dirtyDuringSync = false;
      if (checkOnline() && !lastCycleAbortedByNetworkOrStorage) {
        void syncNow();
        return;
      }
    }

    if (
      pendingHintSeq > snapshot.cursor &&
      snapshot.state !== 'offline' &&
      snapshot.state !== 'error'
    ) {
      scheduleSyncHintFlush();
    }
  }

  function syncNow(): Promise<SyncSnapshot> {
    clearScheduledSyncTimer();
    if (inFlightSync !== null) {
      return inFlightSync;
    }

    const run = executeSync().finally(() => {
      inFlightSync = null;
      triggerFollowUpSyncIfNeeded();
    });

    inFlightSync = run;
    return run;
  }

  function handleSyncHint(event: SyncHintEvent): void {
    if (disposed || event.type !== 'SYNC_HINT' || !Number.isFinite(event.seq)) {
      return;
    }
    if (event.seq <= 0) {
      return;
    }
    if (initialized && event.seq <= snapshot.cursor) {
      return;
    }

    pendingHintSeq = Math.max(pendingHintSeq, event.seq);
    scheduleSyncHintFlush();
  }

  function dispose(): void {
    disposed = true;
    dirtyDuringSync = false;
    clearScheduledSyncTimer();
    if (hintTimer !== null) {
      clearTimeout(hintTimer);
      hintTimer = null;
    }
    if (broadcastChannel !== null) {
      if (typeof broadcastChannel.removeEventListener === 'function') {
        broadcastChannel.removeEventListener('message', handleBroadcastMessage);
      }
      if (broadcastChannel.onmessage === handleBroadcastMessage) {
        broadcastChannel.onmessage = null;
      }
      try {
        broadcastChannel.close();
      } catch {
        // Ignore close errors if channel is already closed.
      }
      broadcastChannel = null;
    }
    listeners.clear();
  }

  return {
    storage,
    initialize,
    getSnapshot,
    subscribe,
    saveNoteLocal,
    deleteNoteLocal,
    enqueueMutation,
    enqueueAttachment,
    enqueueAttachmentDelete,
    retryQuotaBlocked,
    retryFailedMutations,
    discardFailedMutations,
    syncNow,
    handleSyncHint,
    dispose,
  };
}
