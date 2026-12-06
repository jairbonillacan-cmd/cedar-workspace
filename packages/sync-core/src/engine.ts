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
  type SyncPushItemResult,
  type SyncPushRequest,
} from '@cedar/domain';
import { OfflineAttachmentLimitError, extractSyncError } from './errors';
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

type ExtendedPushItemResult = SyncPushItemResult & {
  conflictCopyId?: string;
  conflictCopyBody?: string;
};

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

function snapshotsEqual(a: SyncSnapshot, b: SyncSnapshot): boolean {
  return (
    a.state === b.state &&
    a.cursor === b.cursor &&
    a.pendingMutationsCount === b.pendingMutationsCount &&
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
  let attachmentEnqueueChain: Promise<void> = Promise.resolve();
  let hintTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingHintSeq = 0;

  let snapshot: SyncSnapshot = Object.freeze({
    state: checkOnline() ? 'idle' : 'offline',
    cursor: 0,
    pendingMutationsCount: 0,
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

  async function refreshCountsAndCursor(): Promise<SyncSnapshot> {
    const [cursor, mutations, attachments] = await Promise.all([
      storage.getCursor(),
      storage.listOutboxMutations(),
      storage.listOutboxAttachments(),
    ]);
    initialized = true;
    return setSnapshot({
      cursor,
      pendingMutationsCount: mutations.length,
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
      pendingMutationsCount: mutations.length,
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
    await ensureInitialized();
    const timestamp = now();
    const noteId = input.id ?? generateId();
    const existing = await storage.getNote(noteId);
    const baseVersion = existing?.version ?? input.version ?? 0;

    const aiEnabled = input.aiEnabled ?? existing?.aiEnabled ?? false;
    const tagSlugs = input.tagSlugs !== undefined ? input.tagSlugs : existing?.tagSlugs;
    const attachments = input.attachments !== undefined ? input.attachments : existing?.attachments;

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
      enqueuedAt: timestamp,
      retryCount: 0,
      status: 'pending',
    };

    await storage.putNote(note);
    await storage.putOutboxMutation(mutation);
    await refreshCountsAndCursor();

    return { note, mutation };
  }

  async function deleteNoteLocal(noteId: string): Promise<DeleteNoteLocalResult> {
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
    await refreshCountsAndCursor();

    return { mutation };
  }

  async function enqueueMutation(input: EnqueueMutationInput): Promise<QueuedMutation> {
    await ensureInitialized();
    const timestamp = now();
    const mutation: QueuedMutation = {
      mutationId: input.mutationId ?? generateId(),
      entityType: input.entityType,
      entityId: input.entityId,
      op: input.op,
      ...(input.baseVersion !== undefined ? { baseVersion: input.baseVersion } : {}),
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
      clientUpdatedAt: input.clientUpdatedAt ?? timestamp,
      enqueuedAt: timestamp,
      retryCount: 0,
      status: 'pending',
    };

    await storage.putOutboxMutation(mutation);
    await refreshCountsAndCursor();
    return mutation;
  }

  async function enqueueAttachment(input: EnqueueAttachmentInput): Promise<QueuedAttachment> {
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
      await refreshCountsAndCursor();
      result = attachment;
    };

    const next = attachmentEnqueueChain.then(run, run);
    attachmentEnqueueChain = next.then(
      () => undefined,
      () => undefined,
    );
    await next;
    return result;
  }

  async function retryQuotaBlocked(): Promise<SyncSnapshot> {
    await ensureInitialized();
    const queuedAttachments = await storage.listOutboxAttachments();
    for (const attachment of queuedAttachments) {
      if (attachment.status === 'quota_blocked') {
        await storage.putOutboxAttachment({
          ...attachment,
          status: 'pending',
        });
      }
    }
    return syncNow();
  }

  async function applyPullChange(change: SyncPullChange): Promise<void> {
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
    await ensureInitialized();

    if (!checkOnline()) {
      const [cursor, mutations, attachments] = await Promise.all([
        storage.getCursor(),
        storage.listOutboxMutations(),
        storage.listOutboxAttachments(),
      ]);
      return setSnapshot({
        state: 'offline',
        cursor,
        pendingMutationsCount: mutations.length,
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

    // Step 1: Upload pending outbox attachments first
    const queuedAttachments = await storage.listOutboxAttachments();
    for (const attachment of queuedAttachments) {
      if (attachment.status !== 'pending' && attachment.status !== 'uploading') {
        continue;
      }

      await storage.putOutboxAttachment({
        ...attachment,
        status: 'uploading',
      });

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

        const confirmed = await transport.confirmAttachment(presigned.attachmentId, confirmInput);
        await storage.putAttachment(confirmed);
        await storage.removeOutboxAttachment(attachment.id);
        await refreshCountsAndCursor();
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
          quotaErrorCode = info.code ?? 'STORAGE_QUOTA_EXCEEDED';
          quotaErrorMessage = info.message;
          continue;
        }

        if (!checkOnline() || info.isNetwork) {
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

        await storage.putOutboxAttachment({
          ...attachment,
          status: 'failed',
          retryCount: (attachment.retryCount ?? 0) + 1,
          lastErrorCode: info.code ?? 'UNKNOWN_ERROR',
          lastErrorMessage: info.message,
        });
        sawError = true;
        runErrorCode = info.code ?? 'UNKNOWN_ERROR';
        runErrorMessage = info.message;
      }
    }

    // Step 2: Push pending outbox mutations in FIFO batches
    const pendingMutations = (await storage.listOutboxMutations()).filter(
      (item) => item.status === 'pending',
    );

    for (let offset = 0; offset < pendingMutations.length; offset += batchSize) {
      const batch = pendingMutations.slice(offset, offset + batchSize);
      const batchById = new Map<string, QueuedMutation>();
      const wireMutations: SyncMutation[] = [];

      for (const item of batch) {
        batchById.set(item.mutationId, item);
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

      for (const result of pushResponse.results) {
        const queued = batchById.get(result.mutationId);

        switch (result.status) {
          case 'applied':
          case 'duplicate': {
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
            break;
          }

          case 'conflict_resolved': {
            await storage.removeOutboxMutation(result.mutationId);
            const extended: ExtendedPushItemResult = result;
            const providedConflictCopyId =
              typeof extended.conflictCopyId === 'string' && extended.conflictCopyId.length > 0
                ? extended.conflictCopyId
                : undefined;

            if (providedConflictCopyId !== undefined || result.conflictCopySaved === true) {
              const existingNote =
                result.entityType === 'note' ? await storage.getNote(result.entityId) : null;
              const payloadBody =
                queued?.payload !== undefined && typeof queued.payload.body === 'string'
                  ? queued.payload.body
                  : undefined;
              const conflictBody =
                typeof extended.conflictCopyBody === 'string'
                  ? extended.conflictCopyBody
                  : (payloadBody ?? existingNote?.body ?? '');

              const conflictCopy: LocalConflictCopy = {
                id: providedConflictCopyId ?? generateId(),
                noteId: result.entityId,
                body: conflictBody,
                capturedAt: pushResponse.serverTime,
                serverVersion: result.serverVersion ?? existingNote?.version ?? 0,
              };
              await storage.putConflictCopy(conflictCopy);
              onConflictCopy?.(conflictCopy);
            }
            break;
          }

          case 'quota_blocked': {
            await storage.removeOutboxMutation(result.mutationId);
            const code = result.errorCode ?? 'INSUFFICIENT_CREDITS';
            const message =
              result.errorMessage ?? 'AI quota exceeded; note was saved without AI processing.';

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

            sawQuotaBlocked = true;
            quotaErrorCode = code;
            quotaErrorMessage = message;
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
            runErrorCode = code;
            runErrorMessage = message;
            break;
          }
        }
      }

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

    const blockedAttachment = remainingAttachments.find((item) => item.status === 'quota_blocked');
    const syncedAt = now();

    if (sawError) {
      return setSnapshot({
        state: 'error',
        cursor: currentCursor,
        pendingMutationsCount: remainingMutations.length,
        pendingAttachmentsCount: remainingAttachments.length,
        lastErrorCode: runErrorCode,
        lastErrorMessage: runErrorMessage,
      });
    }

    if (sawQuotaBlocked || blockedAttachment !== undefined) {
      return setSnapshot({
        state: 'quota_blocked',
        cursor: currentCursor,
        pendingMutationsCount: remainingMutations.length,
        pendingAttachmentsCount: remainingAttachments.length,
        lastSyncedAt: syncedAt,
        lastErrorCode: quotaErrorCode ?? blockedAttachment?.lastErrorCode ?? 'INSUFFICIENT_CREDITS',
        lastErrorMessage:
          quotaErrorMessage ?? blockedAttachment?.lastErrorMessage ?? 'Quota limit reached.',
      });
    }

    return setSnapshot({
      state: 'idle',
      cursor: currentCursor,
      pendingMutationsCount: remainingMutations.length,
      pendingAttachmentsCount: remainingAttachments.length,
      lastSyncedAt: syncedAt,
      lastErrorCode: null,
      lastErrorMessage: null,
    });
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

  function syncNow(): Promise<SyncSnapshot> {
    if (inFlightSync !== null) {
      return inFlightSync;
    }

    const run = executeSync().finally(() => {
      inFlightSync = null;
      if (
        !disposed &&
        pendingHintSeq > snapshot.cursor &&
        snapshot.state !== 'offline' &&
        snapshot.state !== 'error'
      ) {
        scheduleSyncHintFlush();
      }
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
    syncNow,
    handleSyncHint,
    dispose,
  };
}
