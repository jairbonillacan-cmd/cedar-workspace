import {
  ATTACHMENT_LIMITS,
  ApiErrorCodeSchema,
  type ConfirmAttachmentInput,
  type Note,
  NoteAiStatusSchema,
  type NoteAttachment,
  NoteAttachmentSchema,
  NoteCaptureTypeSchema,
  type PresignAttachmentInput,
  type SyncHintEvent,
  type SyncMutation,
  type SyncPullChange,
  type SyncPushRequest,
} from '@cedar/domain';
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
  SyncEngine,
  SyncEngineState,
  SyncListener,
  SyncSnapshot,
} from './types';

const DEFAULT_BATCH_SIZE = 50;
const MAX_BATCH_SIZE = 100;
const DEFAULT_SYNC_HINT_DEBOUNCE_MS = 150;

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
  return (
    typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 404
  );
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
    const result = NoteAttachmentSchema.safeParse(item);
    if (result.success) {
      parsed.push(result.data);
    }
  }
  return parsed;
}

function materializeNoteFromPullChange(change: SyncPullChange, localNote: Note | null): Note {
  const data = change.data;

  const parsedCaptureType =
    data !== null && 'captureType' in data
      ? NoteCaptureTypeSchema.safeParse(data.captureType)
      : null;
  const captureType = parsedCaptureType?.success
    ? parsedCaptureType.data
    : (localNote?.captureType ?? 'text');

  const parsedAiStatus =
    data !== null && 'aiStatus' in data ? NoteAiStatusSchema.safeParse(data.aiStatus) : null;
  const aiStatus = parsedAiStatus?.success ? parsedAiStatus.data : (localNote?.aiStatus ?? 'none');

  let aiErrorCode = localNote?.aiErrorCode ?? null;
  if (data !== null && 'aiErrorCode' in data) {
    if (data.aiErrorCode === null) {
      aiErrorCode = null;
    } else {
      const parsedErrorCode = ApiErrorCodeSchema.safeParse(data.aiErrorCode);
      if (parsedErrorCode.success) {
        aiErrorCode = parsedErrorCode.data;
      }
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

  const listeners = new Set<SyncListener>();
  let initialized = false;
  let disposed = false;
  let inFlightSync: Promise<SyncSnapshot> | null = null;
  let dirtyDuringSync = false;
  let lastCycleAbortedByNetworkOrStorage = false;
  let mutationWriteChain: Promise<void> = Promise.resolve();
  let attachmentEnqueueChain: Promise<void> = Promise.resolve();
  let hintTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingHintSeq = 0;
  const inFlightMutationIds = new Set<string>();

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
    const [cursor, mutations, attachments] = await Promise.all([
      storage.getCursor(),
      storage.listOutboxMutations(),
      storage.listOutboxAttachments(),
    ]);
    initialized = true;
    const { pendingMutationsCount, failedMutationsCount } = countMutations(mutations);
    return setSnapshot({
      cursor,
      pendingMutationsCount,
      failedMutationsCount,
      pendingAttachmentsCount: attachments.length,
    });
  }

  async function ensureInitialized(): Promise<void> {
    if (!initialized) {
      await refreshCountsAndCursor();
    }
  }

  async function initialize(): Promise<SyncSnapshot> {
    const [cursor, mutations, attachments] = await Promise.all([
      storage.getCursor(),
      storage.listOutboxMutations(),
      storage.listOutboxAttachments(),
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
      pendingAttachmentsCount: attachments.length,
    });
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
          ...(note.tagSlugs !== undefined ? { tagSlugs: note.tagSlugs } : {}),
        },
        clientUpdatedAt: timestamp,
        enqueuedAt: coalescable?.enqueuedAt ?? timestamp,
        retryCount: 0,
        status: 'pending',
      };

      await storage.putNote(note);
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
    return runSerializedMutationWrite(async (): Promise<SyncSnapshot> => {
      await ensureInitialized();
      const outboxMutations = await storage.listOutboxMutations();
      for (const mutation of outboxMutations) {
        if (mutation.status === 'failed') {
          await storage.removeOutboxMutation(mutation.mutationId);
        }
      }

      const [cursor, remainingMutations, remainingAttachments] = await Promise.all([
        storage.getCursor(),
        storage.listOutboxMutations(),
        storage.listOutboxAttachments(),
      ]);
      const { pendingMutationsCount, failedMutationsCount } = countMutations(remainingMutations);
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
          pendingAttachmentsCount: remainingAttachments.length,
          lastErrorCode: null,
          lastErrorMessage: null,
        });
      }

      return setSnapshot({
        cursor,
        pendingMutationsCount,
        failedMutationsCount,
        pendingAttachmentsCount: remainingAttachments.length,
      });
    });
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

  async function applyPullChange(change: SyncPullChange): Promise<void> {
    const outboxMutations = await storage.listOutboxMutations();
    const hasPendingLocalEdit = outboxMutations.some(
      (item) =>
        item.entityType === change.entityType &&
        item.entityId === change.entityId &&
        item.status === 'pending',
    );
    if (hasPendingLocalEdit) {
      return;
    }

    if (change.entityType === 'note') {
      const localNote = await storage.getNote(change.entityId);
      if (!shouldApplyServerChange(localNote, change)) {
        return;
      }

      if (change.op === 'delete') {
        if (localNote !== null) {
          await storage.putNote({
            ...localNote,
            version: change.version,
            syncSeq: change.syncSeq,
            updatedAt: change.updatedAt,
            deletedAt: change.deletedAt ?? change.updatedAt,
          });
        } else if (change.data !== null) {
          const tombstone = materializeNoteFromPullChange(change, null);
          await storage.putNote(tombstone);
        }
      } else {
        const merged = materializeNoteFromPullChange(change, localNote);
        await storage.putNote(merged);
      }
    }

    if (onRemoteChange !== undefined) {
      await onRemoteChange(change);
    }
  }

  async function executeSync(): Promise<SyncSnapshot> {
    lastCycleAbortedByNetworkOrStorage = false;

    try {
      await ensureInitialized();

      if (!checkOnline()) {
        lastCycleAbortedByNetworkOrStorage = true;
        const [cursor, mutations, attachments] = await Promise.all([
          storage.getCursor(),
          storage.listOutboxMutations(),
          storage.listOutboxAttachments(),
        ]);
        const { pendingMutationsCount, failedMutationsCount } = countMutations(mutations);
        return setSnapshot({
          state: 'offline',
          cursor,
          pendingMutationsCount,
          failedMutationsCount,
          pendingAttachmentsCount: attachments.length,
        });
      }

      setSnapshot({
        state: 'syncing',
        lastErrorCode: null,
        lastErrorMessage: null,
      });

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
                break;
              }

              case 'conflict_resolved': {
                let createdConflictCopy: LocalConflictCopy | undefined;
                await runSerializedMutationWrite(async () => {
                  await storage.removeOutboxMutation(result.mutationId);
                  const existingNote =
                    result.entityType === 'note' ? await storage.getNote(result.entityId) : null;
                  const providedConflictCopyId =
                    typeof result.conflictCopyId === 'string' && result.conflictCopyId.length > 0
                      ? result.conflictCopyId
                      : undefined;
                  const serverConflictCopyBody =
                    typeof result.conflictCopyBody === 'string'
                      ? result.conflictCopyBody
                      : undefined;

                  if (
                    existingNote !== null &&
                    (result.serverVersion !== undefined ||
                      result.syncSeq !== undefined ||
                      serverConflictCopyBody !== undefined)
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

                  if (
                    providedConflictCopyId !== undefined ||
                    result.conflictCopySaved === true ||
                    serverConflictCopyBody !== undefined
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
                });
                if (createdConflictCopy !== undefined) {
                  onConflictCopy?.(createdConflictCopy);
                }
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

      // Step 2: Upload pending outbox attachments after note mutations have been pushed
      const queuedAttachments = await storage.listOutboxAttachments();
      for (const attachment of queuedAttachments) {
        if (attachment.status !== 'pending' && attachment.status !== 'uploading') {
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

        await storage.putAttachment(confirmed);
        await storage.removeOutboxAttachment(attachment.id);
        await refreshCountsAndCursor();
      }

      // Step 3: Pull delta in a loop while hasMore is true
      let currentCursor = await storage.getCursor();
      let keepPulling = true;

      while (keepPulling) {
        let pullResponse: Awaited<ReturnType<typeof transport.pull>>;
        try {
          pullResponse = await transport.pull(currentCursor);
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

        for (const change of pullResponse.changes) {
          await applyPullChange(change);
        }

        const nextCursor = Math.max(currentCursor, pullResponse.nextCursor);
        if (nextCursor !== currentCursor) {
          await storage.setCursor(nextCursor);
        }

        const madeProgress = nextCursor > currentCursor || pullResponse.changes.length > 0;
        currentCursor = nextCursor;
        setSnapshot({ cursor: currentCursor });

        keepPulling = pullResponse.hasMore && madeProgress;
      }

      const [remainingMutations, remainingAttachments] = await Promise.all([
        storage.listOutboxMutations(),
        storage.listOutboxAttachments(),
      ]);
      const { pendingMutationsCount, failedMutationsCount } = countMutations(remainingMutations);

      const blockedAttachment = remainingAttachments.find(
        (item) => item.status === 'quota_blocked',
      );
      const syncedAt = now();

      if (sawError) {
        return setSnapshot({
          state: 'error',
          cursor: currentCursor,
          pendingMutationsCount,
          failedMutationsCount,
          pendingAttachmentsCount: remainingAttachments.length,
          lastErrorCode: runErrorCode,
          lastErrorMessage: runErrorMessage,
        });
      }

      if (sawQuotaBlocked || blockedAttachment !== undefined) {
        return setSnapshot({
          state: 'quota_blocked',
          cursor: currentCursor,
          pendingMutationsCount,
          failedMutationsCount,
          pendingAttachmentsCount: remainingAttachments.length,
          lastSyncedAt: syncedAt,
          lastErrorCode:
            quotaErrorCode ?? blockedAttachment?.lastErrorCode ?? 'INSUFFICIENT_CREDITS',
          lastErrorMessage:
            quotaErrorMessage ?? blockedAttachment?.lastErrorMessage ?? 'Quota limit reached.',
        });
      }

      return setSnapshot({
        state: 'idle',
        cursor: currentCursor,
        pendingMutationsCount,
        failedMutationsCount,
        pendingAttachmentsCount: remainingAttachments.length,
        lastSyncedAt: syncedAt,
        lastErrorCode: null,
        lastErrorMessage: null,
      });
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
    if (hintTimer !== null) {
      clearTimeout(hintTimer);
      hintTimer = null;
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
    retryQuotaBlocked,
    retryFailedMutations,
    discardFailedMutations,
    syncNow,
    handleSyncHint,
    dispose,
  };
}
