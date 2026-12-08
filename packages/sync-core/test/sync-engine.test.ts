import 'fake-indexeddb/auto';
import type {
  ConfirmAttachmentInput,
  Note,
  NoteAttachment,
  PresignAttachmentInput,
  PresignAttachmentResponse,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
} from '@cedar/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  InMemorySyncStorage,
  IndexedDbSyncStorage,
  OfflineAttachmentLimitError,
  type SyncCompletedBroadcastMessage,
  type SyncSnapshot,
  type SyncTransport,
  createSyncEngine,
} from '../src/index';

interface MockTransportOverrides {
  push?: (req: SyncPushRequest) => Promise<SyncPushResponse>;
  pull?: (cursor: number) => Promise<SyncPullResponse>;
  presignAttachment?: (input: PresignAttachmentInput) => Promise<PresignAttachmentResponse>;
  uploadAttachment?: (
    url: string,
    data: Blob | ArrayBuffer,
    headers: Record<string, string>,
  ) => Promise<void>;
  confirmAttachment?: (id: string, input: ConfirmAttachmentInput) => Promise<NoteAttachment>;
  deleteAttachment?: (id: string) => Promise<unknown>;
}

function createMockTransport(overrides: MockTransportOverrides = {}) {
  const push = vi.fn(
    overrides.push ??
      (async (req: SyncPushRequest): Promise<SyncPushResponse> => ({
        serverSeq: req.mutations.length,
        serverTime: '2026-12-06T12:00:00.000Z',
        results: req.mutations.map((m, idx) => ({
          mutationId: m.mutationId,
          entityType: m.entityType,
          entityId: m.entityId,
          status: 'applied',
          serverVersion: (m.baseVersion ?? 0) + 1,
          syncSeq: idx + 1,
        })),
      })),
  );

  const pull = vi.fn(
    overrides.pull ??
      (async (cursor: number): Promise<SyncPullResponse> => ({
        cursor,
        nextCursor: cursor,
        hasMore: false,
        serverTime: '2026-12-06T12:00:00.000Z',
        changes: [],
      })),
  );

  const presignAttachment = vi.fn(
    overrides.presignAttachment ??
      (async (input: PresignAttachmentInput): Promise<PresignAttachmentResponse> => ({
        attachmentId: `srv-${input.fileName}`,
        r2Key: `users/user-1/${input.fileName}`,
        uploadUrl: `https://r2.cedar.local/upload/${input.fileName}`,
        method: 'PUT',
        headers: { 'content-type': input.mimeType },
        expiresAt: '2026-12-06T12:15:00.000Z',
      })),
  );

  const uploadAttachment = vi.fn(
    overrides.uploadAttachment ?? (async (): Promise<void> => undefined),
  );

  const confirmAttachment = vi.fn(
    overrides.confirmAttachment ??
      (async (id: string, input: ConfirmAttachmentInput): Promise<NoteAttachment> => ({
        id,
        noteId: input.noteId,
        userId: 'user-1',
        kind: 'audio',
        mimeType: 'audio/webm',
        fileName: `${id}.webm`,
        sizeBytes: input.sizeBytes ?? 128,
        r2Key: `users/user-1/${id}.webm`,
        uploadStatus: 'uploaded',
        durationSeconds: input.durationSeconds ?? 10,
        widthPx: null,
        heightPx: null,
        pageCount: null,
        extractedText: null,
        createdAt: '2026-12-06T12:00:00.000Z',
        updatedAt: '2026-12-06T12:00:00.000Z',
      })),
  );

  const deleteAttachment = vi.fn(
    overrides.deleteAttachment ?? (async (id: string): Promise<unknown> => ({ id, deleted: true })),
  );

  const transport: SyncTransport = {
    push,
    pull,
    presignAttachment,
    uploadAttachment,
    confirmAttachment,
    deleteAttachment,
  };

  return {
    transport,
    spies: {
      push,
      pull,
      presignAttachment,
      uploadAttachment,
      confirmAttachment,
      deleteAttachment,
    },
  };
}

function makeServerNote(overrides: Partial<Note> = {}): Note {
  return {
    id: 'note-1',
    userId: 'user-1',
    title: 'Server title',
    body: 'Server body',
    transcript: null,
    summary: null,
    captureType: 'text',
    aiEnabled: true,
    aiStatus: 'ready',
    aiErrorCode: null,
    conflictCopyBody: null,
    pinned: false,
    archived: false,
    version: 1,
    syncSeq: 1,
    createdAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-06T10:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

function makeServerAttachment(overrides: Partial<NoteAttachment> = {}): NoteAttachment {
  return {
    id: 'att-1',
    noteId: 'note-1',
    userId: 'user-1',
    kind: 'audio',
    mimeType: 'audio/webm',
    fileName: 'memo.webm',
    sizeBytes: 256,
    r2Key: 'users/user-1/att-1.webm',
    uploadStatus: 'uploaded',
    durationSeconds: 12,
    widthPx: null,
    heightPx: null,
    pageCount: null,
    extractedText: null,
    createdAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('createSyncEngine', () => {
  it('performs optimistic offline writes, transitions cleanly to offline, then pushes and handles duplicates on reconnection', async () => {
    const storage = new IndexedDbSyncStorage({
      dbName: `cedar-engine-e2e-${crypto.randomUUID()}`,
    });
    let online = false;
    let pushCall = 0;

    const { transport, spies } = createMockTransport({
      push: async (req) => {
        pushCall += 1;
        return {
          serverSeq: 2,
          serverTime: '2026-12-06T12:01:00.000Z',
          results: req.mutations.map((m, index) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: pushCall === 1 && index === 1 ? 'duplicate' : 'applied',
            serverVersion: index + 1,
            syncSeq: index + 1,
          })),
        };
      },
      pull: async (cursor) => ({
        cursor,
        nextCursor: 2,
        hasMore: false,
        serverTime: '2026-12-06T12:01:00.000Z',
        changes: [
          {
            syncSeq: 2,
            entityType: 'note',
            entityId: 'note-offline',
            op: 'upsert',
            version: 2,
            data: {
              ...makeServerNote({
                id: 'note-offline',
                title: 'Offline idea',
                body: 'Updated offline body',
                version: 2,
                syncSeq: 2,
              }),
            },
            updatedAt: '2026-12-06T12:01:00.000Z',
            deletedAt: null,
          },
        ],
      }),
    });

    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => online,
      now: () => '2026-12-06T12:00:00.000Z',
    });

    // Optimistic writes while offline: repeated edits to the same note coalesce into 1 mutation
    const first = await engine.saveNoteLocal({
      id: 'note-offline',
      userId: 'user-1',
      title: 'Offline idea',
      body: 'First offline draft',
    });
    const second = await engine.saveNoteLocal({
      id: 'note-offline',
      body: 'Updated offline body',
    });
    const secondNote = await engine.saveNoteLocal({
      id: 'note-offline-dup',
      userId: 'user-1',
      title: 'Second offline note',
      body: 'Already delivered once',
    });

    expect(first.mutation.mutationId).not.toBe(second.mutation.mutationId);
    expect(first.mutation.baseVersion).toBe(0);
    expect(second.mutation.baseVersion).toBe(0);
    expect((await storage.getNote('note-offline'))?.body).toBe('Updated offline body');
    expect(engine.getSnapshot().pendingMutationsCount).toBe(2);

    // Attempting sync while offline preserves queued mutations
    const offlineSnap = await engine.syncNow();
    expect(offlineSnap.state).toBe('offline');
    expect(offlineSnap.pendingMutationsCount).toBe(2);
    expect(spies.push).not.toHaveBeenCalled();
    expect(spies.pull).not.toHaveBeenCalled();

    // Reconnect and sync
    online = true;
    const syncedSnap = await engine.syncNow();
    expect(syncedSnap.state).toBe('idle');
    expect(syncedSnap.pendingMutationsCount).toBe(0);
    expect(syncedSnap.cursor).toBe(2);
    expect(syncedSnap.lastSyncedAt).toBe('2026-12-06T12:00:00.000Z');
    expect(spies.push).toHaveBeenCalledTimes(1);
    expect(spies.push.mock.calls[0]?.[0].mutations.map((m) => m.mutationId)).toEqual([
      second.mutation.mutationId,
      secondNote.mutation.mutationId,
    ]);
    expect(await storage.listOutboxMutations()).toHaveLength(0);

    // Optimistic delete soft-deletes locally and queues delete mutation
    const deleted = await engine.deleteNoteLocal('note-offline');
    expect(deleted.mutation.op).toBe('delete');
    expect(deleted.mutation.baseVersion).toBe(2);
    expect((await storage.listNotes()).map((n) => n.id)).toEqual(['note-offline-dup']);
    expect(await storage.listNotes({ includeDeleted: true })).toHaveLength(2);

    engine.dispose();
    await storage.clearAll();
    await storage.close();
  });

  it('keeps mutations in outbox and increments retryCount on network error, then succeeds on retry', async () => {
    const storage = new InMemorySyncStorage();
    let shouldFail = true;

    const { transport, spies } = createMockTransport({
      push: async (req) => {
        if (shouldFail) {
          throw new TypeError('Failed to fetch');
        }
        return {
          serverSeq: 1,
          serverTime: '2026-12-06T12:05:00.000Z',
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: 'applied',
            serverVersion: 1,
            syncSeq: 1,
          })),
        };
      },
    });

    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => true,
    });

    const { mutation } = await engine.saveNoteLocal({ id: 'n-retry', body: 'Persist me' });

    const failedSnap = await engine.syncNow();
    expect(failedSnap.state).toBe('error');
    expect(failedSnap.pendingMutationsCount).toBe(1);
    expect(failedSnap.lastErrorMessage).toContain('Failed to fetch');

    const queued = await storage.getOutboxMutation(mutation.mutationId);
    expect(queued?.retryCount).toBe(1);
    expect(queued?.status).toBe('pending');

    shouldFail = false;
    const recoveredSnap = await engine.syncNow();
    expect(recoveredSnap.state).toBe('idle');
    expect(recoveredSnap.pendingMutationsCount).toBe(0);
    expect(spies.push).toHaveBeenCalledTimes(2);
    expect(spies.push.mock.calls[1]?.[0].mutations[0]?.mutationId).toBe(mutation.mutationId);
  });

  it('coalesces concurrent syncNow() calls with a single-flight lock to avoid double-pushing', async () => {
    const storage = new InMemorySyncStorage();
    let resolvePush!: (value: SyncPushResponse) => void;
    const pushPromise = new Promise<SyncPushResponse>((resolve) => {
      resolvePush = resolve;
    });

    const { transport, spies } = createMockTransport({
      push: async () => pushPromise,
    });

    const engine = createSyncEngine({ storage, transport, isOnline: () => true });
    const { mutation } = await engine.saveNoteLocal({ id: 'n-lock', body: 'Single flight' });

    const p1 = engine.syncNow();
    const p2 = engine.syncNow();
    const p3 = engine.syncNow();

    expect(p1).toBe(p2);
    expect(p2).toBe(p3);

    resolvePush({
      serverSeq: 1,
      serverTime: '2026-12-06T12:00:00.000Z',
      results: [
        {
          mutationId: mutation.mutationId,
          entityType: 'note',
          entityId: 'n-lock',
          status: 'applied',
          serverVersion: 1,
          syncSeq: 1,
        },
      ],
    });

    const [s1, s2, s3] = await Promise.all([p1, p2, p3]);
    expect(spies.push).toHaveBeenCalledTimes(1);
    expect(spies.pull).toHaveBeenCalledTimes(1);
    expect(s1.state).toBe('idle');
    expect(s2.state).toBe('idle');
    expect(s3.state).toBe('idle');
  });

  it('enforces strict 5-attachment offline cap and pushes mutations before uploading attachments', async () => {
    const storage = new InMemorySyncStorage();
    const callOrder: string[] = [];

    const { transport, spies } = createMockTransport({
      presignAttachment: async (input) => {
        callOrder.push(`presign:${input.fileName}`);
        return {
          attachmentId: `att-${input.fileName}`,
          r2Key: `users/u1/${input.fileName}`,
          uploadUrl: `https://r2.cedar.local/${input.fileName}`,
          method: 'PUT',
          headers: { 'content-type': input.mimeType },
          expiresAt: '2026-12-06T12:10:00.000Z',
        };
      },
      uploadAttachment: async (url) => {
        callOrder.push(`upload:${url}`);
      },
      confirmAttachment: async (id, input) => {
        callOrder.push(`confirm:${id}`);
        return {
          id,
          noteId: input.noteId,
          userId: 'user-1',
          kind: 'audio',
          mimeType: 'audio/webm',
          fileName: `${id}.webm`,
          sizeBytes: input.sizeBytes ?? 16,
          r2Key: `users/u1/${id}.webm`,
          uploadStatus: 'uploaded',
          durationSeconds: input.durationSeconds ?? 5,
          widthPx: null,
          heightPx: null,
          pageCount: null,
          extractedText: null,
          createdAt: '2026-12-06T12:00:00.000Z',
          updatedAt: '2026-12-06T12:00:00.000Z',
        };
      },
      push: async (req) => {
        callOrder.push('push');
        return {
          serverSeq: 1,
          serverTime: '2026-12-06T12:00:00.000Z',
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: 'applied',
            serverVersion: 1,
            syncSeq: 1,
          })),
        };
      },
    });

    const engine = createSyncEngine({ storage, transport, isOnline: () => true });
    await engine.saveNoteLocal({
      id: 'note-voice',
      body: 'Voice capture note',
      captureType: 'voice',
    });

    for (let i = 1; i <= 5; i += 1) {
      await engine.enqueueAttachment({
        noteId: 'note-voice',
        kind: 'audio',
        fileName: `voice-${i}.webm`,
        mimeType: 'audio/webm',
        sizeBytes: 16,
        durationSeconds: 10,
        blob: new Uint8Array([i, i + 1]).buffer,
      });
    }

    expect(engine.getSnapshot().pendingAttachmentsCount).toBe(5);

    // 6th attachment must throw OfflineAttachmentLimitError
    await expect(
      engine.enqueueAttachment({
        noteId: 'note-voice',
        kind: 'audio',
        fileName: 'voice-6.webm',
        mimeType: 'audio/webm',
        sizeBytes: 16,
        durationSeconds: 10,
        blob: new Uint8Array([6]).buffer,
      }),
    ).rejects.toThrow(OfflineAttachmentLimitError);

    try {
      await engine.enqueueAttachment({
        noteId: 'note-voice',
        kind: 'audio',
        fileName: 'voice-6.webm',
        mimeType: 'audio/webm',
        sizeBytes: 16,
        blob: new Uint8Array([6]).buffer,
      });
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(OfflineAttachmentLimitError);
      if (error instanceof OfflineAttachmentLimitError) {
        expect(error.code).toBe('OFFLINE_ATTACHMENT_LIMIT_EXCEEDED');
        expect(error.currentCount).toBe(5);
        expect(error.limit).toBe(5);
      }
    }

    expect(engine.getSnapshot().pendingAttachmentsCount).toBe(5);

    const snap = await engine.syncNow();
    expect(snap.state).toBe('idle');
    expect(snap.pendingAttachmentsCount).toBe(0);
    expect(snap.pendingMutationsCount).toBe(0);
    expect(spies.presignAttachment).toHaveBeenCalledTimes(5);
    expect(spies.uploadAttachment).toHaveBeenCalledTimes(5);
    expect(spies.confirmAttachment).toHaveBeenCalledTimes(5);
    expect(await storage.listAttachments('note-voice')).toHaveLength(5);

    // Mutation push runs BEFORE attachments presign/upload so offline notes exist on server first
    const pushIndex = callOrder.indexOf('push');
    expect(pushIndex).toBe(0);
    expect(callOrder[1]).toBe('presign:voice-1.webm');
  });

  it('handles LWW conflict resolution with conflict copy preservation, stale pull rejection, and paginated pull', async () => {
    const storage = new InMemorySyncStorage();
    const initialNote = makeServerNote({
      id: 'note-conflict',
      body: 'Base synced text',
      version: 1,
      syncSeq: 2,
    });
    const toBeDeleted = makeServerNote({
      id: 'note-remote-delete',
      body: 'Will be soft-deleted from another device',
      version: 1,
      syncSeq: 3,
    });
    await storage.putNote(initialNote);
    await storage.putNote(toBeDeleted);
    await storage.setCursor(3);

    const recordedCopies: string[] = [];

    const { transport, spies } = createMockTransport({
      push: async (req) => ({
        serverSeq: 10,
        serverTime: '2026-12-06T12:10:00.000Z',
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          entityType: m.entityType,
          entityId: m.entityId,
          status: 'conflict_resolved',
          serverVersion: 3,
          syncSeq: 10,
          conflictCopySaved: true,
          ...({ conflictCopyId: 'conflict-copy-42' } as Record<string, unknown>),
        })),
      }),
      pull: async (cursor) => {
        if (cursor === 3) {
          return {
            cursor: 3,
            nextCursor: 10,
            hasMore: true,
            serverTime: '2026-12-06T12:10:00.000Z',
            changes: [
              {
                syncSeq: 10,
                entityType: 'note',
                entityId: 'note-conflict',
                op: 'upsert',
                version: 3,
                data: {
                  ...makeServerNote({
                    id: 'note-conflict',
                    body: 'Authoritative server body',
                    conflictCopyBody: 'My offline divergent edit',
                    version: 3,
                    syncSeq: 10,
                  }),
                },
                updatedAt: '2026-12-06T12:10:00.000Z',
                deletedAt: null,
              },
              // Stale change with lower syncSeq must be ignored by LWW
              {
                syncSeq: 5,
                entityType: 'note',
                entityId: 'note-conflict',
                op: 'upsert',
                version: 2,
                data: {
                  ...makeServerNote({
                    id: 'note-conflict',
                    body: 'Stale older body that must NOT overwrite',
                    version: 2,
                    syncSeq: 5,
                  }),
                },
                updatedAt: '2026-12-06T12:05:00.000Z',
                deletedAt: null,
              },
            ],
          };
        }

        return {
          cursor: 10,
          nextCursor: 12,
          hasMore: false,
          serverTime: '2026-12-06T12:11:00.000Z',
          changes: [
            {
              syncSeq: 11,
              entityType: 'note',
              entityId: 'note-remote-delete',
              op: 'delete',
              version: 2,
              data: null,
              updatedAt: '2026-12-06T12:11:00.000Z',
              deletedAt: '2026-12-06T12:11:00.000Z',
            },
            {
              syncSeq: 12,
              entityType: 'note',
              entityId: 'note-from-other-device',
              op: 'upsert',
              version: 1,
              data: {
                ...makeServerNote({
                  id: 'note-from-other-device',
                  body: 'Created on phone',
                  version: 1,
                  syncSeq: 12,
                }),
              },
              updatedAt: '2026-12-06T12:11:00.000Z',
              deletedAt: null,
            },
          ],
        };
      },
    });

    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => true,
      onConflictCopy: (copy) => recordedCopies.push(copy.id),
    });

    await engine.saveNoteLocal({
      id: 'note-conflict',
      body: 'My offline divergent edit',
    });

    const snap = await engine.syncNow();
    expect(snap.state).toBe('idle');
    expect(snap.cursor).toBe(12);
    expect(snap.pendingMutationsCount).toBe(0);
    expect(spies.pull).toHaveBeenCalledTimes(2);
    expect(spies.pull).toHaveBeenNthCalledWith(1, 3);
    expect(spies.pull).toHaveBeenNthCalledWith(2, 10);

    // Authoritative server version won, stale seq=5 ignored
    const resolved = await storage.getNote('note-conflict');
    expect(resolved?.body).toBe('Authoritative server body');
    expect(resolved?.conflictCopyBody).toBe('My offline divergent edit');
    expect(resolved?.version).toBe(3);
    expect(resolved?.syncSeq).toBe(10);

    // Conflict copy preserved locally with server conflictCopyId
    const copies = await storage.listConflictCopies('note-conflict');
    expect(copies).toEqual([
      {
        id: 'conflict-copy-42',
        noteId: 'note-conflict',
        body: 'My offline divergent edit',
        capturedAt: '2026-12-06T12:10:00.000Z',
        serverVersion: 3,
      },
    ]);
    expect(recordedCopies).toEqual(['conflict-copy-42']);

    // Soft-deleted note is hidden from active notes, new remote note is present
    const activeNotes = await storage.listNotes();
    expect(activeNotes.map((n) => n.id).sort()).toEqual([
      'note-conflict',
      'note-from-other-device',
    ]);
  });

  it('degrades gracefully on quota_blocked note mutations and attachment quota errors without losing user note text', async () => {
    const storage = new InMemorySyncStorage();
    let attachmentQuotaBlocked = true;

    const { transport } = createMockTransport({
      presignAttachment: async (input) => {
        if (attachmentQuotaBlocked) {
          throw {
            code: 'STORAGE_QUOTA_EXCEEDED',
            message: 'Storage quota reached for current plan',
          };
        }
        return {
          attachmentId: `srv-${input.fileName}`,
          r2Key: `users/u1/${input.fileName}`,
          uploadUrl: `https://r2.cedar.local/${input.fileName}`,
          method: 'PUT',
          headers: { 'content-type': input.mimeType },
          expiresAt: '2026-12-06T12:30:00.000Z',
        };
      },
      push: async (req) => ({
        serverSeq: 5,
        serverTime: '2026-12-06T12:20:00.000Z',
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          entityType: m.entityType,
          entityId: m.entityId,
          status: 'quota_blocked',
          serverVersion: 1,
          syncSeq: 5,
          errorCode: 'INSUFFICIENT_CREDITS',
          errorMessage: 'AI credits exhausted; note saved without AI extraction',
        })),
      }),
      pull: async (cursor) => ({
        cursor,
        nextCursor: 5,
        hasMore: false,
        serverTime: '2026-12-06T12:20:00.000Z',
        changes: [
          {
            syncSeq: 5,
            entityType: 'note',
            entityId: 'note-quota',
            op: 'upsert',
            version: 1,
            data: {
              ...makeServerNote({
                id: 'note-quota',
                title: 'Customer call',
                body: 'Never lose this important note text',
                aiEnabled: true,
                aiStatus: 'quota_blocked',
                aiErrorCode: 'INSUFFICIENT_CREDITS',
                version: 1,
                syncSeq: 5,
              }),
            },
            updatedAt: '2026-12-06T12:20:00.000Z',
            deletedAt: null,
          },
        ],
      }),
    });

    const engine = createSyncEngine({ storage, transport, isOnline: () => true });

    await engine.saveNoteLocal({
      id: 'note-quota',
      title: 'Customer call',
      body: 'Never lose this important note text',
      aiEnabled: true,
    });
    const queuedAtt = await engine.enqueueAttachment({
      noteId: 'note-quota',
      kind: 'audio',
      fileName: 'call.webm',
      mimeType: 'audio/webm',
      sizeBytes: 32,
      durationSeconds: 8,
      blob: new Uint8Array([7, 8, 9]).buffer,
    });

    const quotaSnap = await engine.syncNow();
    expect(quotaSnap.state).toBe('quota_blocked');
    expect(quotaSnap.pendingMutationsCount).toBe(0);
    expect(quotaSnap.pendingAttachmentsCount).toBe(1);
    expect(quotaSnap.lastErrorCode).toBe('INSUFFICIENT_CREDITS');
    expect(quotaSnap.lastSyncedAt).not.toBeNull();

    // User note text is 100% preserved with quota_blocked AI status
    const savedNote = await storage.getNote('note-quota');
    expect(savedNote?.body).toBe('Never lose this important note text');
    expect(savedNote?.aiStatus).toBe('quota_blocked');
    expect(savedNote?.aiErrorCode).toBe('INSUFFICIENT_CREDITS');

    // Queued attachment stays safely marked quota_blocked in outbox
    const blockedAtt = await storage.getOutboxAttachment(queuedAtt.id);
    expect(blockedAtt?.status).toBe('quota_blocked');
    expect(blockedAtt?.lastErrorCode).toBe('STORAGE_QUOTA_EXCEEDED');

    // Once user frees space / upgrades, retryQuotaBlocked uploads the attachment cleanly
    attachmentQuotaBlocked = false;
    const recoveredSnap = await engine.retryQuotaBlocked();
    expect(recoveredSnap.state).toBe('idle');
    expect(recoveredSnap.pendingAttachmentsCount).toBe(0);
    expect(await storage.listAttachments('note-quota')).toHaveLength(1);
  });

  it('triggers debounced pull from handleSyncHint only when seq > cursor and notifies subscribers', async () => {
    vi.useFakeTimers();

    const storage = new InMemorySyncStorage();
    await storage.setCursor(10);

    const { transport, spies } = createMockTransport({
      pull: async (cursor) => ({
        cursor,
        nextCursor: 15,
        hasMore: false,
        serverTime: '2026-12-06T12:30:00.000Z',
        changes: [],
      }),
    });

    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => true,
      syncHintDebounceMs: 100,
    });

    await engine.initialize();
    const initialRef = engine.getSnapshot();
    expect(engine.getSnapshot()).toBe(initialRef);

    const snapshots: SyncSnapshot[] = [];
    const unsubscribe = engine.subscribe((snap) => snapshots.push(snap));

    // seq <= current cursor (10) must NOT trigger pull
    engine.handleSyncHint({ type: 'SYNC_HINT', seq: 8 });
    engine.handleSyncHint({ type: 'SYNC_HINT', seq: 10 });
    await vi.advanceTimersByTimeAsync(250);
    expect(spies.pull).not.toHaveBeenCalled();

    // Burst of hints > cursor (10) coalesces into a single debounced pull
    engine.handleSyncHint({ type: 'SYNC_HINT', seq: 11 });
    await vi.advanceTimersByTimeAsync(50);
    engine.handleSyncHint({ type: 'SYNC_HINT', seq: 15 });
    await vi.advanceTimersByTimeAsync(99);
    expect(spies.pull).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(spies.pull).toHaveBeenCalledTimes(1);
    expect(spies.pull).toHaveBeenCalledWith(10);
    expect(engine.getSnapshot().cursor).toBe(15);
    expect(snapshots.some((s) => s.state === 'syncing')).toBe(true);
    expect(snapshots[snapshots.length - 1]?.state).toBe('idle');

    // Unsubscribe stops further notifications
    const countBeforeUnsub = snapshots.length;
    unsubscribe();
    await engine.saveNoteLocal({ id: 'after-unsub', body: 'Quiet update' });
    expect(snapshots.length).toBe(countBeforeUnsub);

    engine.dispose();
  });

  it('pushes outbox mutations in bounded FIFO batches and preserves remaining batches if a later batch fails', async () => {
    const storage = new InMemorySyncStorage();
    const pushedBatches: string[][] = [];
    let attempt = 0;

    const { transport } = createMockTransport({
      push: async (req) => {
        attempt += 1;
        const ids = req.mutations.map((m) => m.entityId);
        pushedBatches.push(ids);
        if (attempt === 2) {
          throw new Error('Network timeout on second batch');
        }
        return {
          serverSeq: attempt * 2,
          serverTime: '2026-12-06T12:40:00.000Z',
          results: req.mutations.map((m, idx) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: 'applied',
            serverVersion: 1,
            syncSeq: attempt * 2 + idx,
          })),
        };
      },
    });

    const engine = createSyncEngine({
      storage,
      transport,
      batchSize: 2,
      isOnline: () => true,
      now: () => '2026-12-06T12:40:00.000Z',
    });

    for (let i = 1; i <= 5; i += 1) {
      await engine.saveNoteLocal({ id: `batch-note-${i}`, body: `Body ${i}` });
    }

    const failedSnap = await engine.syncNow();
    expect(failedSnap.state).toBe('error');
    // Batch 1 (2 items) succeeded and cleared; 3 items remain in outbox
    expect(failedSnap.pendingMutationsCount).toBe(3);
    expect(pushedBatches).toEqual([
      ['batch-note-1', 'batch-note-2'],
      ['batch-note-3', 'batch-note-4'],
    ]);

    const remainingBeforeRetry = await storage.listOutboxMutations();
    expect(remainingBeforeRetry.map((m) => m.entityId)).toEqual([
      'batch-note-3',
      'batch-note-4',
      'batch-note-5',
    ]);
    expect(remainingBeforeRetry[0]?.retryCount).toBe(1);
    expect(remainingBeforeRetry[1]?.retryCount).toBe(1);
    expect(remainingBeforeRetry[2]?.retryCount).toBe(0);

    // Retry pushes remaining 3 items in 2 FIFO batches without re-sending batch 1
    const recoveredSnap = await engine.syncNow();
    expect(recoveredSnap.state).toBe('idle');
    expect(recoveredSnap.pendingMutationsCount).toBe(0);
    expect(pushedBatches).toEqual([
      ['batch-note-1', 'batch-note-2'],
      ['batch-note-3', 'batch-note-4'],
      ['batch-note-3', 'batch-note-4'],
      ['batch-note-5'],
    ]);
  });

  it('prevents concurrent enqueueAttachment calls from exceeding the 5-attachment cap', async () => {
    const storage = new InMemorySyncStorage();
    const { transport } = createMockTransport();
    const engine = createSyncEngine({ storage, transport, isOnline: () => false });

    for (let i = 1; i <= 4; i += 1) {
      await engine.enqueueAttachment({
        noteId: 'note-race',
        kind: 'audio',
        fileName: `race-${i}.webm`,
        mimeType: 'audio/webm',
        sizeBytes: 8,
        blob: new Uint8Array([i]).buffer,
      });
    }

    const results = await Promise.allSettled([
      engine.enqueueAttachment({
        noteId: 'note-race',
        kind: 'audio',
        fileName: 'race-5a.webm',
        mimeType: 'audio/webm',
        sizeBytes: 8,
        blob: new Uint8Array([5]).buffer,
      }),
      engine.enqueueAttachment({
        noteId: 'note-race',
        kind: 'audio',
        fileName: 'race-5b.webm',
        mimeType: 'audio/webm',
        sizeBytes: 8,
        blob: new Uint8Array([6]).buffer,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(OfflineAttachmentLimitError);
    expect(engine.getSnapshot().pendingAttachmentsCount).toBe(5);
  });

  it('marks rejected mutations as failed in outbox, separates failedMutationsCount, and supports retry/discard', async () => {
    const storage = new InMemorySyncStorage();
    let shouldReject = true;
    const { transport, spies } = createMockTransport({
      push: async (req) => ({
        serverSeq: 1,
        serverTime: '2026-12-06T12:45:00.000Z',
        results: req.mutations.map((m) =>
          shouldReject
            ? {
                mutationId: m.mutationId,
                entityType: m.entityType,
                entityId: m.entityId,
                status: 'rejected' as const,
                errorCode: 'VALIDATION_ERROR' as const,
                errorMessage: 'Body exceeds server validation limits',
              }
            : {
                mutationId: m.mutationId,
                entityType: m.entityType,
                entityId: m.entityId,
                status: 'applied' as const,
                serverVersion: 1,
                syncSeq: 1,
              },
        ),
      }),
    });

    const engine = createSyncEngine({ storage, transport, isOnline: () => true });
    const { mutation } = await engine.saveNoteLocal({ id: 'note-bad', body: 'Payload' });

    const snap = await engine.syncNow();
    expect(snap.state).toBe('error');
    expect(snap.lastErrorCode).toBe('VALIDATION_ERROR');
    expect(snap.pendingMutationsCount).toBe(0);
    expect(snap.failedMutationsCount).toBe(1);

    const failedMut = await storage.getOutboxMutation(mutation.mutationId);
    expect(failedMut?.status).toBe('failed');
    expect(failedMut?.retryCount).toBe(1);

    // Retry failed mutations succeeds once rejection condition is resolved
    shouldReject = false;
    const retriedSnap = await engine.retryFailedMutations();
    expect(retriedSnap.state).toBe('idle');
    expect(retriedSnap.pendingMutationsCount).toBe(0);
    expect(retriedSnap.failedMutationsCount).toBe(0);
    expect(spies.push).toHaveBeenCalledTimes(2);
    expect(await storage.listOutboxMutations()).toHaveLength(0);

    // Discard failed mutations removes dead-letter entries and clears error state
    shouldReject = true;
    const { mutation: bad2 } = await engine.saveNoteLocal({ id: 'note-bad-2', body: 'Bad 2' });
    const failedAgain = await engine.syncNow();
    expect(failedAgain.state).toBe('error');
    expect(failedAgain.failedMutationsCount).toBe(1);
    expect(failedAgain.pendingMutationsCount).toBe(0);

    const discardedSnap = await engine.discardFailedMutations();
    expect(discardedSnap.state).toBe('idle');
    expect(discardedSnap.failedMutationsCount).toBe(0);
    expect(discardedSnap.pendingMutationsCount).toBe(0);
    expect(discardedSnap.lastErrorCode).toBeNull();
    expect(discardedSnap.lastErrorMessage).toBeNull();
    expect(await storage.getOutboxMutation(bad2.mutationId)).toBeNull();
  });

  it('pushes offline-created note before presigning its attachment and keeps NOT_FOUND attachments retryable while parent note mutation is pending', async () => {
    const storage = new InMemorySyncStorage();
    const serverNotes = new Set<string>();
    const order: string[] = [];

    const { transport } = createMockTransport({
      push: async (req) => {
        order.push('push');
        for (const m of req.mutations) {
          if (m.entityType === 'note' && m.op === 'upsert') {
            serverNotes.add(m.entityId);
          }
        }
        return {
          serverSeq: 1,
          serverTime: '2026-12-06T13:00:00.000Z',
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: 'applied',
            serverVersion: 1,
            syncSeq: 1,
          })),
        };
      },
      presignAttachment: async (input) => {
        order.push(`presign:${input.noteId}`);
        if (!serverNotes.has(input.noteId)) {
          throw { code: 'NOT_FOUND', status: 404, message: 'Note not found' };
        }
        return {
          attachmentId: 'srv-att-offline-1',
          r2Key: `users/u1/${input.fileName}`,
          uploadUrl: `https://r2.cedar.local/${input.fileName}`,
          method: 'PUT',
          headers: { 'content-type': input.mimeType },
          expiresAt: '2026-12-06T13:15:00.000Z',
        };
      },
    });

    const engine = createSyncEngine({ storage, transport, isOnline: () => true });
    await engine.saveNoteLocal({ id: 'offline-note-with-att', body: 'Created offline' });
    await engine.enqueueAttachment({
      id: 'qatt-offline-1',
      noteId: 'offline-note-with-att',
      kind: 'image',
      fileName: 'photo.png',
      mimeType: 'image/png',
      sizeBytes: 12,
      blob: new Uint8Array([1, 2, 3]).buffer,
    });

    const snap = await engine.syncNow();
    expect(snap.state).toBe('idle');
    expect(order).toEqual(['push', 'presign:offline-note-with-att']);
    expect(await storage.listAttachments('offline-note-with-att')).toHaveLength(1);

    // Now test NOT_FOUND while parent note mutation is still pending -> stays 'pending' (retryable)
    const storage2 = new InMemorySyncStorage();
    let dropPushResults = true;
    const { transport: transport2 } = createMockTransport({
      push: async (req) => ({
        serverSeq: 1,
        serverTime: '2026-12-06T13:05:00.000Z',
        results: dropPushResults
          ? []
          : req.mutations.map((m) => ({
              mutationId: m.mutationId,
              entityType: m.entityType,
              entityId: m.entityId,
              status: 'applied',
              serverVersion: 1,
              syncSeq: 1,
            })),
      }),
      presignAttachment: async (input) => {
        if (dropPushResults) {
          throw { code: 'NOT_FOUND', status: 404, message: 'Parent note not yet on server' };
        }
        return {
          attachmentId: 'srv-att-retryable',
          r2Key: `users/u1/${input.fileName}`,
          uploadUrl: `https://r2.cedar.local/${input.fileName}`,
          method: 'PUT',
          headers: { 'content-type': input.mimeType },
          expiresAt: '2026-12-06T13:15:00.000Z',
        };
      },
    });

    const engine2 = createSyncEngine({
      storage: storage2,
      transport: transport2,
      isOnline: () => true,
    });
    await engine2.saveNoteLocal({ id: 'pending-parent-note', body: 'Still pending' });
    await engine2.enqueueAttachment({
      id: 'qatt-waiting',
      noteId: 'pending-parent-note',
      kind: 'audio',
      fileName: 'clip.webm',
      mimeType: 'audio/webm',
      sizeBytes: 8,
      blob: new Uint8Array([4, 5]).buffer,
    });

    const firstAttempt = await engine2.syncNow();
    expect(firstAttempt.state).toBe('error');
    const waitingAtt = await storage2.getOutboxAttachment('qatt-waiting');
    expect(waitingAtt?.status).toBe('pending');
    expect(waitingAtt?.retryCount).toBe(1);
    expect(waitingAtt?.lastErrorCode).toBe('NOT_FOUND');

    // On next sync, once parent note lands, attachment retries and uploads cleanly
    dropPushResults = false;
    const secondAttempt = await engine2.syncNow();
    expect(secondAttempt.state).toBe('idle');
    expect(secondAttempt.pendingAttachmentsCount).toBe(0);
    expect(await storage2.listAttachments('pending-parent-note')).toHaveLength(1);
  });

  it('coalesces 2+ offline edits to the same note into a single outbox mutation preserving earliest baseVersion', async () => {
    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeServerNote({
        id: 'note-coalesce',
        title: 'Original title',
        body: 'Synced body v4',
        version: 4,
        syncSeq: 20,
      }),
    );

    let tick = 0;
    const timestamps = [
      '2026-12-06T14:00:00.000Z',
      '2026-12-06T14:00:05.000Z',
      '2026-12-06T14:00:10.000Z',
      '2026-12-06T14:00:15.000Z',
    ];
    let online = false;

    const { transport, spies } = createMockTransport({
      push: async (req) => ({
        serverSeq: 21,
        serverTime: '2026-12-06T14:00:15.000Z',
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          entityType: m.entityType,
          entityId: m.entityId,
          status: 'applied',
          serverVersion: (m.baseVersion ?? 0) + 1,
          syncSeq: 21,
        })),
      }),
    });

    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => online,
      now: () => timestamps[Math.min(tick++, timestamps.length - 1)] ?? '2026-12-06T14:00:15.000Z',
    });

    const edit1 = await engine.saveNoteLocal({
      id: 'note-coalesce',
      title: 'Draft title 1',
      body: 'Offline edit 1',
    });
    const edit2 = await engine.saveNoteLocal({
      id: 'note-coalesce',
      body: 'Offline edit 2',
    });
    const edit3 = await engine.saveNoteLocal({
      id: 'note-coalesce',
      title: 'Final title 3',
      body: 'Offline edit 3',
    });

    expect(edit1.mutation.mutationId).not.toBe(edit2.mutation.mutationId);
    expect(edit2.mutation.mutationId).not.toBe(edit3.mutation.mutationId);

    const outbox = await storage.listOutboxMutations();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.mutationId).toBe(edit3.mutation.mutationId);
    expect(outbox[0]?.baseVersion).toBe(4);
    expect(outbox[0]?.enqueuedAt).toBe('2026-12-06T14:00:00.000Z');
    expect(outbox[0]?.clientUpdatedAt).toBe('2026-12-06T14:00:10.000Z');
    expect(outbox[0]?.payload).toMatchObject({
      title: 'Final title 3',
      body: 'Offline edit 3',
    });
    expect(engine.getSnapshot().pendingMutationsCount).toBe(1);

    online = true;
    const snap = await engine.syncNow();
    expect(snap.state).toBe('idle');
    expect(spies.push).toHaveBeenCalledTimes(1);
    expect(spies.push.mock.calls[0]?.[0].mutations).toHaveLength(1);
    expect(spies.push.mock.calls[0]?.[0].mutations[0]?.baseVersion).toBe(4);
    expect((await storage.getNote('note-coalesce'))?.version).toBe(5);
  });

  it('stores server conflictCopyBody and updates local version and syncSeq on conflict_resolved', async () => {
    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeServerNote({
        id: 'note-lww',
        body: 'Base v1 body',
        version: 1,
        syncSeq: 5,
      }),
    );

    const conflictCopies: string[] = [];
    const { transport } = createMockTransport({
      push: async (req) => ({
        serverSeq: 25,
        serverTime: '2026-12-06T15:00:00.000Z',
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          entityType: m.entityType,
          entityId: m.entityId,
          status: 'conflict_resolved',
          serverVersion: 4,
          syncSeq: 25,
          conflictCopySaved: true,
          conflictCopyId: 'srv-conflict-copy-99',
          conflictCopyBody: 'Displaced server text from other device',
        })),
      }),
      // Return empty pull to prove push result itself updates local note version/syncSeq/conflictCopyBody
      pull: async (cursor) => ({
        cursor,
        nextCursor: 25,
        hasMore: false,
        serverTime: '2026-12-06T15:00:00.000Z',
        changes: [],
      }),
    });

    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => true,
      onConflictCopy: (copy) => conflictCopies.push(`${copy.id}:${copy.body}`),
    });

    await engine.saveNoteLocal({
      id: 'note-lww',
      body: 'Winning local client edit',
    });

    const snap = await engine.syncNow();
    expect(snap.state).toBe('idle');
    expect(snap.pendingMutationsCount).toBe(0);

    // Conflict copy must contain server's displaced conflictCopyBody, NOT local payloadBody
    const copies = await storage.listConflictCopies('note-lww');
    expect(copies).toEqual([
      {
        id: 'srv-conflict-copy-99',
        noteId: 'note-lww',
        body: 'Displaced server text from other device',
        capturedAt: '2026-12-06T15:00:00.000Z',
        serverVersion: 4,
      },
    ]);
    expect(conflictCopies).toEqual([
      'srv-conflict-copy-99:Displaced server text from other device',
    ]);

    // Local note version, syncSeq, and conflictCopyBody are updated immediately
    const localNote = await storage.getNote('note-lww');
    expect(localNote?.body).toBe('Winning local client edit');
    expect(localNote?.conflictCopyBody).toBe('Displaced server text from other device');
    expect(localNote?.version).toBe(4);
    expect(localNote?.syncSeq).toBe(25);

    // Subsequent edit must use updated serverVersion (4) as its baseVersion
    const followUp = await engine.saveNoteLocal({
      id: 'note-lww',
      body: 'Follow-up edit after conflict',
    });
    expect(followUp.mutation.baseVersion).toBe(4);
  });

  it('skips overwriting entities with pending outbox mutations during /v1/sync/pull', async () => {
    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeServerNote({
        id: 'note-dirty',
        body: 'Unsynced local edits that must survive pull',
        version: 2,
        syncSeq: 10,
      }),
    );
    await storage.putNote(
      makeServerNote({
        id: 'note-clean',
        body: 'Clean note before pull',
        version: 1,
        syncSeq: 5,
      }),
    );

    const remoteChanges: string[] = [];
    const pullCursors: number[] = [];
    const engineRef: { current?: ReturnType<typeof createSyncEngine> } = {};
    let enqueuedDuringPull = false;
    let pushedDirtyEntities = false;

    const { transport } = createMockTransport({
      push: async (req) => {
        pushedDirtyEntities = true;
        return {
          serverSeq: 32,
          serverTime: '2026-12-06T16:00:05.000Z',
          results: req.mutations.map((m, idx) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: 'applied',
            serverVersion: Math.max((m.baseVersion ?? 0) + 1, 6),
            syncSeq: 31 + idx,
          })),
        };
      },
      pull: async (cursor) => {
        pullCursors.push(cursor);
        if (pushedDirtyEntities) {
          return {
            cursor,
            nextCursor: 32,
            hasMore: false,
            serverTime: '2026-12-06T16:01:00.000Z',
            changes: [],
          };
        }
        // Simulate a local edit to note-dirty & task-dirty arriving right before pull applies
        if (!enqueuedDuringPull && engineRef.current !== undefined) {
          enqueuedDuringPull = true;
          await engineRef.current.saveNoteLocal({
            id: 'note-dirty',
            body: 'Unsynced local edits that must survive pull',
          });
          await engineRef.current.enqueueMutation({
            entityType: 'task',
            entityId: 'task-dirty',
            op: 'upsert',
            baseVersion: 1,
            payload: { title: 'Local pending task edit' },
          });
        }
        return {
          cursor,
          nextCursor: 30,
          hasMore: false,
          serverTime: '2026-12-06T16:00:00.000Z',
          changes: [
            {
              syncSeq: 28,
              entityType: 'note',
              entityId: 'note-dirty',
              op: 'upsert',
              version: 5,
              data: {
                ...makeServerNote({
                  id: 'note-dirty',
                  body: 'Server body that must NOT clobber pending local note',
                  version: 5,
                  syncSeq: 28,
                }),
              },
              updatedAt: '2026-12-06T16:00:00.000Z',
              deletedAt: null,
            },
            {
              syncSeq: 29,
              entityType: 'task',
              entityId: 'task-dirty',
              op: 'upsert',
              version: 3,
              data: { title: 'Server task that must NOT clobber pending local task' },
              updatedAt: '2026-12-06T16:00:00.000Z',
              deletedAt: null,
            },
            {
              syncSeq: 30,
              entityType: 'note',
              entityId: 'note-clean',
              op: 'upsert',
              version: 2,
              data: {
                ...makeServerNote({
                  id: 'note-clean',
                  body: 'Clean note updated from server',
                  version: 2,
                  syncSeq: 30,
                }),
              },
              updatedAt: '2026-12-06T16:00:00.000Z',
              deletedAt: null,
            },
          ],
        };
      },
    });

    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => true,
      onRemoteChange: (change) => {
        remoteChanges.push(`${change.entityType}:${change.entityId}`);
      },
    });
    engineRef.current = engine;

    await engine.syncNow();
    // Wait for follow-up sync triggered by dirtyDuringSync to finish pushing pending edits
    await vi.waitFor(() => {
      expect(engine.getSnapshot().state).toBe('idle');
      expect(engine.getSnapshot().pendingMutationsCount).toBe(0);
    });

    // Cursor was held at minSkippedSeq - 1 (27) after the first pull and then re-pulled from 27
    expect(pullCursors).toEqual([0, 27]);
    expect(engine.getSnapshot().cursor).toBe(32);

    // note-dirty kept its local edit (never clobbered by pull's "Server body that must NOT clobber...")
    const dirtyNote = await storage.getNote('note-dirty');
    expect(dirtyNote?.body).toBe('Unsynced local edits that must survive pull');

    // note-clean WAS updated from pull
    const cleanNote = await storage.getNote('note-clean');
    expect(cleanNote?.body).toBe('Clean note updated from server');

    // Only note-clean was delivered to onRemoteChange (pending note-dirty and task-dirty were skipped!)
    expect(remoteChanges).toEqual(['note:note-clean']);
  });

  it('triggers an immediate follow-up sync pass when a local save is enqueued during inFlightSync', async () => {
    const storage = new InMemorySyncStorage();
    let resolveFirstPush!: (value: SyncPushResponse) => void;
    const firstPushBlocked = new Promise<SyncPushResponse>((resolve) => {
      resolveFirstPush = resolve;
    });

    const pushedPayloads: Array<Array<{ entityId: string; body: unknown; baseVersion?: number }>> =
      [];
    let pushCount = 0;

    const { transport, spies } = createMockTransport({
      push: async (req) => {
        pushCount += 1;
        pushedPayloads.push(
          req.mutations.map((m) => ({
            entityId: m.entityId,
            body: m.payload?.body,
            baseVersion: m.baseVersion,
          })),
        );
        if (pushCount === 1) {
          return firstPushBlocked;
        }
        return {
          serverSeq: pushCount,
          serverTime: '2026-12-06T17:00:01.000Z',
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: 'applied',
            serverVersion: (m.baseVersion ?? 0) + 1,
            syncSeq: pushCount,
          })),
        };
      },
    });

    const engine = createSyncEngine({ storage, transport, isOnline: () => true });
    const first = await engine.saveNoteLocal({ id: 'note-mid', body: 'First draft' });

    const firstSyncPromise = engine.syncNow();
    // Wait a microtask so push #1 is actively in flight
    await vi.waitFor(() => {
      expect(spies.push).toHaveBeenCalledTimes(1);
    });

    // Enqueue a mid-sync edit to the same note AND a second note while first sync is in flight
    await engine.saveNoteLocal({ id: 'note-mid', body: 'Second draft mid-sync' });
    await engine.saveNoteLocal({ id: 'note-other-mid', body: 'Another mid-sync note' });

    // Unblock first push
    resolveFirstPush({
      serverSeq: 1,
      serverTime: '2026-12-06T17:00:00.000Z',
      results: [
        {
          mutationId: first.mutation.mutationId,
          entityType: 'note',
          entityId: 'note-mid',
          status: 'applied',
          serverVersion: 1,
          syncSeq: 1,
        },
      ],
    });

    await firstSyncPromise;

    // Follow-up sync pass must trigger automatically without another manual syncNow() call
    await vi.waitFor(() => {
      expect(spies.push).toHaveBeenCalledTimes(2);
      expect(engine.getSnapshot().state).toBe('idle');
      expect(engine.getSnapshot().pendingMutationsCount).toBe(0);
    });

    expect(pushedPayloads[0]).toEqual([
      { entityId: 'note-mid', body: 'First draft', baseVersion: 0 },
    ]);
    expect(pushedPayloads[1]).toEqual([
      { entityId: 'note-mid', body: 'Second draft mid-sync', baseVersion: 1 },
      { entityId: 'note-other-mid', body: 'Another mid-sync note', baseVersion: 0 },
    ]);
    expect((await storage.getNote('note-mid'))?.body).toBe('Second draft mid-sync');
    expect((await storage.getNote('note-mid'))?.version).toBe(2);
  });

  it('recovers cleanly from syncing to error when storage throws QuotaExceededError during a sync cycle', async () => {
    const storage = new InMemorySyncStorage();
    let failPutNote = true;
    const originalPutNote = storage.putNote.bind(storage);
    storage.putNote = async (note) => {
      if (failPutNote && note.id === 'note-from-pull') {
        throw new DOMException('IndexedDB storage quota exceeded', 'QuotaExceededError');
      }
      return originalPutNote(note);
    };

    const { transport } = createMockTransport({
      pull: async (cursor) => ({
        cursor,
        nextCursor: 7,
        hasMore: false,
        serverTime: '2026-12-06T18:00:00.000Z',
        changes: [
          {
            syncSeq: 7,
            entityType: 'note',
            entityId: 'note-from-pull',
            op: 'upsert',
            version: 1,
            data: {
              ...makeServerNote({
                id: 'note-from-pull',
                body: 'Large synced note',
                version: 1,
                syncSeq: 7,
              }),
            },
            updatedAt: '2026-12-06T18:00:00.000Z',
            deletedAt: null,
          },
        ],
      }),
    });

    const engine = createSyncEngine({ storage, transport, isOnline: () => true });

    const errorSnap = await engine.syncNow();
    expect(errorSnap.state).toBe('error');
    expect(errorSnap.lastErrorCode).toBe('STORAGE_QUOTA_EXCEEDED');
    expect(errorSnap.lastErrorMessage).toContain('quota exceeded');
    expect(engine.getSnapshot().state).toBe('error');

    // Once storage frees space, a follow-up sync recovers cleanly to idle
    failPutNote = false;
    const recoveredSnap = await engine.syncNow();
    expect(recoveredSnap.state).toBe('idle');
    expect(recoveredSnap.cursor).toBe(7);
    expect((await storage.getNote('note-from-pull'))?.body).toBe('Large synced note');
  });

  it('serializes concurrent cross-tab syncNow() calls via navigator.locks to prevent duplicate pushes and uploads', async () => {
    const dbName = `cedar-lock-test-${crypto.randomUUID()}`;
    const lockChains = new Map<string, Promise<void>>();
    const activeByName = new Map<string, number>();
    const requestedLockNames: string[] = [];
    let maxConcurrentHolders = 0;

    const mockLocks = {
      request: vi.fn(
        async <T>(name: string, callback: (lock: Lock | null) => Promise<T> | T): Promise<T> => {
          requestedLockNames.push(name);
          const previous = lockChains.get(name) ?? Promise.resolve();
          let releaseCurrent!: () => void;
          const current = new Promise<void>((resolve) => {
            releaseCurrent = resolve;
          });
          lockChains.set(
            name,
            previous.then(() => current),
          );

          await previous;
          const active = (activeByName.get(name) ?? 0) + 1;
          activeByName.set(name, active);
          maxConcurrentHolders = Math.max(maxConcurrentHolders, active);

          try {
            return await callback({ name, mode: 'exclusive' } as Lock);
          } finally {
            activeByName.set(name, Math.max(0, (activeByName.get(name) ?? 1) - 1));
            releaseCurrent();
          }
        },
      ),
    };

    vi.stubGlobal('navigator', { onLine: true, locks: mockLocks });

    const tabAStorage = new IndexedDbSyncStorage({ dbName });
    const tabBStorage = new IndexedDbSyncStorage({ dbName });

    let resolveFirstPush!: (value: SyncPushResponse) => void;
    const firstPushDeferred = new Promise<SyncPushResponse>((resolve) => {
      resolveFirstPush = resolve;
    });

    const pushedMutationIds: string[] = [];
    const uploadedFileNames: string[] = [];

    const makeTabTransport = (delayFirstPush: boolean) =>
      createMockTransport({
        push: async (req) => {
          for (const m of req.mutations) {
            pushedMutationIds.push(m.mutationId);
          }
          if (delayFirstPush) {
            return firstPushDeferred;
          }
          return {
            serverSeq: 4,
            serverTime: '2026-12-06T19:00:00.000Z',
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              entityType: m.entityType,
              entityId: m.entityId,
              status: 'applied',
              serverVersion: 1,
              syncSeq: 4,
            })),
          };
        },
        presignAttachment: async (input) => {
          uploadedFileNames.push(input.fileName);
          return {
            attachmentId: `srv-${input.fileName}`,
            r2Key: `users/u1/${input.fileName}`,
            uploadUrl: `https://r2.cedar.local/${input.fileName}`,
            method: 'PUT',
            headers: { 'content-type': input.mimeType },
            expiresAt: '2026-12-06T19:15:00.000Z',
          };
        },
        pull: async (cursor) => ({
          cursor,
          nextCursor: Math.max(cursor, 4),
          hasMore: false,
          serverTime: '2026-12-06T19:00:00.000Z',
          changes: [],
        }),
      });

    const tabATransport = makeTabTransport(true);
    const tabBTransport = makeTabTransport(false);

    const tabA = createSyncEngine({
      storage: tabAStorage,
      transport: tabATransport.transport,
      isOnline: () => true,
      now: () => '2026-12-06T19:00:00.000Z',
    });
    const tabB = createSyncEngine({
      storage: tabBStorage,
      transport: tabBTransport.transport,
      isOnline: () => true,
      now: () => '2026-12-06T19:00:01.000Z',
    });

    const saved = await tabA.saveNoteLocal({ id: 'shared-note', body: 'Written once' });
    await tabA.enqueueAttachment({
      id: 'shared-att',
      noteId: 'shared-note',
      kind: 'audio',
      fileName: 'shared-clip.webm',
      mimeType: 'audio/webm',
      sizeBytes: 12,
      durationSeconds: 4,
      blob: new Uint8Array([1, 2, 3]).buffer,
    });

    // Both tabs trigger syncNow() at the same time against the same IndexedDB outbox
    const syncAPromise = tabA.syncNow();
    const syncBPromise = tabB.syncNow();

    await vi.waitFor(() => {
      expect(tabATransport.spies.push).toHaveBeenCalledTimes(1);
    });
    // Tab B must still be waiting on the cross-tab lock
    expect(tabBTransport.spies.push).not.toHaveBeenCalled();
    expect(tabBTransport.spies.presignAttachment).not.toHaveBeenCalled();

    resolveFirstPush({
      serverSeq: 4,
      serverTime: '2026-12-06T19:00:00.000Z',
      results: [
        {
          mutationId: saved.mutation.mutationId,
          entityType: 'note',
          entityId: 'shared-note',
          status: 'applied',
          serverVersion: 1,
          syncSeq: 4,
        },
      ],
    });

    const [snapA, snapB] = await Promise.all([syncAPromise, syncBPromise]);

    expect(requestedLockNames).toEqual([`cedar-sync:${dbName}`, `cedar-sync:${dbName}`]);
    expect(maxConcurrentHolders).toBe(1);
    // Outbox mutation & attachment were pushed/uploaded EXACTLY ONCE across both tabs
    expect(pushedMutationIds).toEqual([saved.mutation.mutationId]);
    expect(uploadedFileNames).toEqual(['shared-clip.webm']);
    expect(tabBTransport.spies.push).not.toHaveBeenCalled();
    expect(tabBTransport.spies.presignAttachment).not.toHaveBeenCalled();
    expect(snapA.state).toBe('idle');
    expect(snapA.cursor).toBe(4);
    expect(snapB.state).toBe('idle');
    expect(snapB.cursor).toBe(4);
    expect(snapB.pendingMutationsCount).toBe(0);
    expect(snapB.pendingAttachmentsCount).toBe(0);

    tabA.dispose();
    tabB.dispose();
    await tabAStorage.clearAll();
    await tabAStorage.close();
    await tabBStorage.close();
  });

  it('coordinates peer tabs via BroadcastChannel on SYNC_COMPLETED, ignores own messages, and closes channel on dispose()', async () => {
    const dbName = `cedar-bc-test-${crypto.randomUUID()}`;
    const channelsByName = new Map<string, Set<MockBroadcastChannel>>();
    const allChannels: MockBroadcastChannel[] = [];
    const postedMessages: Array<{ name: string; data: unknown }> = [];

    class MockBroadcastChannel {
      readonly name: string;
      onmessage: ((event: MessageEvent) => void) | null = null;
      closed = false;
      private readonly listeners = new Set<(event: MessageEvent) => void>();

      constructor(name: string) {
        this.name = name;
        let peers = channelsByName.get(name);
        if (peers === undefined) {
          peers = new Set();
          channelsByName.set(name, peers);
        }
        peers.add(this);
        allChannels.push(this);
      }

      addEventListener(type: string, listener: (event: MessageEvent) => void): void {
        if (type === 'message') {
          this.listeners.add(listener);
        }
      }

      removeEventListener(type: string, listener: (event: MessageEvent) => void): void {
        if (type === 'message') {
          this.listeners.delete(listener);
        }
      }

      postMessage(data: unknown): void {
        if (this.closed) {
          throw new Error('Channel is closed');
        }
        postedMessages.push({ name: this.name, data });
        const peers = channelsByName.get(this.name);
        if (peers === undefined) {
          return;
        }
        for (const peer of peers) {
          if (peer === this || peer.closed) {
            continue;
          }
          peer.deliver(structuredClone(data));
        }
      }

      deliver(data: unknown): void {
        const event = { data } as MessageEvent;
        for (const listener of this.listeners) {
          listener(event);
        }
        this.onmessage?.(event);
      }

      close(): void {
        this.closed = true;
        channelsByName.get(this.name)?.delete(this);
      }
    }

    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);

    const storageA = new IndexedDbSyncStorage({ dbName });
    const storageB = new IndexedDbSyncStorage({ dbName });
    const { transport: transportA } = createMockTransport({
      pull: async (cursor) => ({
        cursor,
        nextCursor: 9,
        hasMore: false,
        serverTime: '2026-12-06T20:00:00.000Z',
        changes: [
          {
            syncSeq: 9,
            entityType: 'note',
            entityId: 'note-synced-by-a',
            op: 'upsert',
            version: 1,
            data: {
              ...makeServerNote({
                id: 'note-synced-by-a',
                body: 'Synced in Tab A',
                version: 1,
                syncSeq: 9,
              }),
            },
            updatedAt: '2026-12-06T20:00:00.000Z',
            deletedAt: null,
          },
        ],
      }),
    });
    const { transport: transportB, spies: spiesB } = createMockTransport();

    const tabA = createSyncEngine({
      storage: storageA,
      transport: transportA,
      isOnline: () => true,
      now: () => '2026-12-06T20:00:00.000Z',
    });
    const tabB = createSyncEngine({
      storage: storageB,
      transport: transportB,
      isOnline: () => true,
      now: () => '2026-12-06T20:00:00.000Z',
    });

    expect(allChannels.map((ch) => ch.name)).toEqual([
      `cedar-sync:${dbName}`,
      `cedar-sync:${dbName}`,
    ]);

    await tabA.saveNoteLocal({ id: 'note-synced-by-a', body: 'Synced in Tab A' });
    await tabB.initialize();
    expect(tabB.getSnapshot().pendingMutationsCount).toBe(1);
    expect(tabB.getSnapshot().cursor).toBe(0);

    const tabBSnapshots: SyncSnapshot[] = [];
    tabB.subscribe((snap) => tabBSnapshots.push(snap));

    // Tab A syncs -> drains mutation, updates cursor to 9, broadcasts SYNC_COMPLETED
    await tabA.syncNow();

    expect(postedMessages).toHaveLength(1);
    const broadcast = postedMessages[0]?.data as SyncCompletedBroadcastMessage;
    expect(postedMessages[0]?.name).toBe(`cedar-sync:${dbName}`);
    expect(broadcast.type).toBe('SYNC_COMPLETED');
    expect(broadcast.cursor).toBe(9);
    expect(broadcast.syncedAt).toBe('2026-12-06T20:00:00.000Z');
    expect(broadcast.sourceId.length).toBeGreaterThan(0);

    // Tab B refreshes immediately from IndexedDB and notifies subscribers without double-pushing/pulling
    await vi.waitFor(() => {
      expect(tabB.getSnapshot().cursor).toBe(9);
      expect(tabB.getSnapshot().pendingMutationsCount).toBe(0);
      expect(tabB.getSnapshot().lastSyncedAt).toBe('2026-12-06T20:00:00.000Z');
    });
    expect(tabBSnapshots.some((s) => s.cursor === 9 && s.pendingMutationsCount === 0)).toBe(true);
    expect(spiesB.push).not.toHaveBeenCalled();
    expect(spiesB.pull).not.toHaveBeenCalled();

    // Echoing Tab A's own sourceId back to Tab A must be ignored
    const tabASnaps: SyncSnapshot[] = [];
    tabA.subscribe((snap) => tabASnaps.push(snap));
    allChannels[0]?.deliver({
      type: 'SYNC_COMPLETED',
      sourceId: broadcast.sourceId,
      cursor: 99,
      syncedAt: '2026-12-06T21:00:00.000Z',
    });
    await Promise.resolve();
    expect(tabASnaps).toHaveLength(0);

    // Peer reporting a cursor ahead of Tab B's storage schedules a lightweight pull
    const isolatedStorage = new InMemorySyncStorage();
    const { transport: isolatedTransport, spies: isolatedSpies } = createMockTransport({
      pull: async (cursor) => ({
        cursor,
        nextCursor: 25,
        hasMore: false,
        serverTime: '2026-12-06T20:05:00.000Z',
        changes: [],
      }),
    });
    const tabC = createSyncEngine({
      storage: isolatedStorage,
      transport: isolatedTransport,
      lockName: 'isolated-peer-pull',
      syncHintDebounceMs: 0,
      isOnline: () => true,
    });
    const tabCChannel = allChannels[allChannels.length - 1];
    tabCChannel?.deliver({
      type: 'SYNC_COMPLETED',
      sourceId: 'remote-peer-id',
      cursor: 25,
      syncedAt: '2026-12-06T20:05:00.000Z',
    });
    await vi.waitFor(() => {
      expect(isolatedSpies.pull).toHaveBeenCalledTimes(1);
      expect(tabC.getSnapshot().cursor).toBe(25);
    });

    // dispose() cleanly closes all BroadcastChannels
    tabA.dispose();
    tabB.dispose();
    tabC.dispose();
    expect(allChannels.every((ch) => ch.closed)).toBe(true);

    await storageA.clearAll();
    await storageA.close();
    await storageB.close();
  });

  it('queues offline attachment deletes durably, updates UI optimistically, prevents pull resurrection, and replays via deleteAttachment', async () => {
    const dbName = `cedar-att-del-engine-${crypto.randomUUID()}`;
    const storage = new IndexedDbSyncStorage({ dbName });
    const attToDelete = makeServerAttachment({
      id: 'att-delete-me',
      noteId: 'note-1',
      fileName: 'old-photo.png',
    });
    const attToKeep = makeServerAttachment({
      id: 'att-keep-me',
      noteId: 'note-1',
      fileName: 'keep-photo.png',
    });
    const baseNote = makeServerNote({
      id: 'note-1',
      body: 'Note with attachments',
      attachments: [attToDelete, attToKeep],
      version: 1,
      syncSeq: 2,
    });

    await storage.putNote(baseNote);
    await storage.putAttachment(attToDelete);
    await storage.putAttachment(attToKeep);
    await storage.setCursor(2);

    let online = false;
    let failRemoteDelete = true;
    const remoteChangeAttachments: string[][] = [];

    const { transport, spies } = createMockTransport({
      deleteAttachment: async (id) => {
        if (failRemoteDelete) {
          throw { status: 500, code: 'INTERNAL_ERROR', message: 'Temporary R2 delete outage' };
        }
        return { id, deleted: true };
      },
      pull: async (cursor) => ({
        cursor,
        nextCursor: Math.max(cursor, 5),
        hasMore: false,
        serverTime: '2026-12-06T22:00:00.000Z',
        changes: [
          {
            syncSeq: 5,
            entityType: 'note',
            entityId: 'note-1',
            op: 'upsert',
            version: 2,
            data: {
              ...makeServerNote({
                id: 'note-1',
                body: 'Note updated on another device',
                // Server pull still includes att-delete-me; sync engine must NOT resurrect it!
                attachments: [attToDelete, attToKeep],
                version: 2,
                syncSeq: 5,
              }),
            },
            updatedAt: '2026-12-06T22:00:00.000Z',
            deletedAt: null,
          },
        ],
      }),
    });

    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => online,
      now: () => '2026-12-06T21:55:00.000Z',
      onRemoteChange: (change) => {
        const atts = Array.isArray(change.data?.attachments)
          ? (change.data.attachments as Array<{ id: string }>).map((a) => a.id)
          : [];
        remoteChangeAttachments.push(atts);
      },
    });

    await engine.initialize();
    await engine.enqueueAttachmentDelete('note-1', 'att-delete-me');

    // Optimistic local removal + durable outbox entry
    expect(await storage.getAttachment('att-delete-me')).toBeNull();
    expect(await storage.getAttachment('att-keep-me')).not.toBeNull();
    expect((await storage.getNote('note-1'))?.attachments?.map((a) => a.id)).toEqual([
      'att-keep-me',
    ]);
    expect(await storage.listOutboxAttachmentDeletes()).toEqual([
      {
        attachmentId: 'att-delete-me',
        noteId: 'note-1',
        createdAt: '2026-12-06T21:55:00.000Z',
        attempts: 0,
      },
    ]);
    expect(engine.getSnapshot().pendingAttachmentsCount).toBe(1);
    expect(spies.deleteAttachment).not.toHaveBeenCalled();

    // Calling enqueueAttachmentDelete twice is idempotent
    await engine.enqueueAttachmentDelete('note-1', 'att-delete-me');
    expect(await storage.listOutboxAttachmentDeletes()).toHaveLength(1);

    // Reconnect: remote delete fails once (500) -> entry stays queued with attempts=1,
    // AND pull MUST NOT resurrect att-delete-me on the note or in onRemoteChange!
    online = true;
    const failedSnap = await engine.syncNow();
    expect(failedSnap.state).toBe('error');
    expect(failedSnap.pendingAttachmentsCount).toBe(1);
    expect(spies.deleteAttachment).toHaveBeenCalledTimes(1);
    expect(spies.deleteAttachment).toHaveBeenCalledWith('att-delete-me');

    const queuedAfterFailure = await storage.getOutboxAttachmentDelete('att-delete-me');
    expect(queuedAfterFailure?.attempts).toBe(1);
    expect(queuedAfterFailure?.lastError).toContain('Temporary R2 delete outage');
    expect((await storage.getNote('note-1'))?.body).toBe('Note updated on another device');
    expect((await storage.getNote('note-1'))?.attachments?.map((a) => a.id)).toEqual([
      'att-keep-me',
    ]);
    expect(await storage.getAttachment('att-delete-me')).toBeNull();
    expect(remoteChangeAttachments).toEqual([['att-keep-me']]);

    // Next sync: remote delete succeeds -> entry removed, pendingAttachmentsCount=0, still not resurrected
    failRemoteDelete = false;
    const recoveredSnap = await engine.syncNow();
    expect(recoveredSnap.state).toBe('idle');
    expect(recoveredSnap.pendingAttachmentsCount).toBe(0);
    expect(await storage.listOutboxAttachmentDeletes()).toEqual([]);
    expect(spies.deleteAttachment).toHaveBeenCalledTimes(2);
    expect((await storage.getNote('note-1'))?.attachments?.map((a) => a.id)).toEqual([
      'att-keep-me',
    ]);

    engine.dispose();
    await storage.clearAll();
    await storage.close();
  });

  it('treats 404 NOT_FOUND on attachment delete replay as already-deleted idempotent success', async () => {
    const storage = new InMemorySyncStorage();
    let online = false;

    const { transport, spies } = createMockTransport({
      deleteAttachment: async (id) => {
        if (id === 'att-404-code') {
          throw { code: 'NOT_FOUND', status: 404, message: 'Attachment not found' };
        }
        throw { status: 404, message: 'Not Found' };
      },
    });

    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => online,
    });

    await engine.enqueueAttachmentDelete('note-1', 'att-404-code');
    await engine.enqueueAttachmentDelete('note-1', 'att-404-status');
    expect(engine.getSnapshot().pendingAttachmentsCount).toBe(2);

    online = true;
    const snap = await engine.syncNow();
    expect(snap.state).toBe('idle');
    expect(snap.pendingAttachmentsCount).toBe(0);
    expect(snap.lastErrorCode).toBeNull();
    expect(await storage.listOutboxAttachmentDeletes()).toEqual([]);
    expect(spies.deleteAttachment).toHaveBeenCalledTimes(2);
    expect(spies.deleteAttachment).toHaveBeenNthCalledWith(1, 'att-404-code');
    expect(spies.deleteAttachment).toHaveBeenNthCalledWith(2, 'att-404-status');

    engine.dispose();
  });

  it('cancels a pending offline attachment upload without queueing or calling remote deleteAttachment', async () => {
    const storage = new InMemorySyncStorage();
    let online = false;

    const { transport, spies } = createMockTransport();
    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => online,
    });

    await engine.enqueueAttachment({
      id: 'local-pending-att',
      noteId: 'note-1',
      kind: 'audio',
      fileName: 'cancel-me.webm',
      mimeType: 'audio/webm',
      sizeBytes: 16,
      durationSeconds: 3,
      blob: new Uint8Array([1, 2, 3, 4]).buffer,
    });
    expect(engine.getSnapshot().pendingAttachmentsCount).toBe(1);

    await engine.enqueueAttachmentDelete('note-1', 'local-pending-att');
    expect(engine.getSnapshot().pendingAttachmentsCount).toBe(0);
    expect(await storage.listOutboxAttachments()).toEqual([]);
    expect(await storage.listOutboxAttachmentDeletes()).toEqual([]);

    online = true;
    const snap = await engine.syncNow();
    expect(snap.state).toBe('idle');
    expect(spies.presignAttachment).not.toHaveBeenCalled();
    expect(spies.uploadAttachment).not.toHaveBeenCalled();
    expect(spies.confirmAttachment).not.toHaveBeenCalled();
    expect(spies.deleteAttachment).not.toHaveBeenCalled();

    engine.dispose();
  });

  it('schedules a debounced sync automatically when enqueueAttachmentDelete is called while online', async () => {
    vi.useFakeTimers();
    const storage = new InMemorySyncStorage();
    const { transport, spies } = createMockTransport();

    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => true,
      syncHintDebounceMs: 100,
    });

    await engine.enqueueAttachmentDelete('note-1', 'att-online-delete');
    expect(engine.getSnapshot().pendingAttachmentsCount).toBe(1);
    expect(spies.deleteAttachment).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(99);
    expect(spies.deleteAttachment).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(spies.deleteAttachment).toHaveBeenCalledTimes(1);
    expect(spies.deleteAttachment).toHaveBeenCalledWith('att-online-delete');
    expect(engine.getSnapshot().pendingAttachmentsCount).toBe(0);
    expect(engine.getSnapshot().state).toBe('idle');

    engine.dispose();
  });

  it('includes conflictCopyBody in saveNoteLocal outbox payload and clears local conflict_copies when dismissed to null', async () => {
    const storage = new IndexedDbSyncStorage({
      dbName: `cedar-conflict-dismiss-${crypto.randomUUID()}`,
    });
    await storage.putNote(
      makeServerNote({
        id: 'note-dismiss',
        body: 'Resolved body draft',
        conflictCopyBody: 'Displaced remote body',
        version: 3,
        syncSeq: 10,
      }),
    );
    await storage.putConflictCopy({
      id: 'cc-1',
      noteId: 'note-dismiss',
      body: 'Displaced remote body',
      capturedAt: '2026-12-06T11:00:00.000Z',
      serverVersion: 3,
    });
    await storage.putConflictCopy({
      id: 'cc-other',
      noteId: 'note-other',
      body: 'Other note conflict',
      capturedAt: '2026-12-06T11:00:00.000Z',
      serverVersion: 2,
    });

    const pushedPayloads: Array<Record<string, unknown> | undefined> = [];
    const { transport } = createMockTransport({
      push: async (req) => {
        for (const m of req.mutations) {
          pushedPayloads.push(m.payload);
        }
        return {
          serverSeq: 11,
          serverTime: '2026-12-06T12:00:00.000Z',
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: 'applied',
            serverVersion: 4,
            syncSeq: 11,
          })),
        };
      },
      pull: async (cursor) => ({
        cursor,
        nextCursor: 11,
        hasMore: false,
        serverTime: '2026-12-06T12:00:01.000Z',
        changes: [
          {
            syncSeq: 11,
            entityType: 'note',
            entityId: 'note-dismiss',
            op: 'upsert',
            version: 4,
            data: {
              ...makeServerNote({
                id: 'note-dismiss',
                body: 'Resolved body draft + follow-up edit',
                conflictCopyBody: null,
                version: 4,
                syncSeq: 11,
              }),
            },
            updatedAt: '2026-12-06T12:00:00.000Z',
            deletedAt: null,
          },
        ],
      }),
    });

    const engine = createSyncEngine({ storage, transport, isOnline: () => true });

    // Dismiss the conflict copy locally
    const dismissed = await engine.saveNoteLocal({
      id: 'note-dismiss',
      body: 'Resolved body draft',
      conflictCopyBody: null,
    });
    expect(dismissed.mutation.payload?.conflictCopyBody).toBeNull();
    expect(await storage.listConflictCopies('note-dismiss')).toEqual([]);
    // Unrelated note's conflict copy remains intact
    expect(await storage.listConflictCopies('note-other')).toHaveLength(1);

    // Subsequent coalesced edit without explicit conflictCopyBody preserves conflictCopyBody: null
    const coalesced = await engine.saveNoteLocal({
      id: 'note-dismiss',
      body: 'Resolved body draft + follow-up edit',
    });
    expect(coalesced.mutation.payload?.conflictCopyBody).toBeNull();

    await engine.syncNow();

    expect(pushedPayloads).toHaveLength(1);
    expect(pushedPayloads[0]?.conflictCopyBody).toBeNull();

    const storedAfterPull = await storage.getNote('note-dismiss');
    expect(storedAfterPull?.conflictCopyBody).toBeNull();
    expect(await storage.listConflictCopies('note-dismiss')).toEqual([]);

    engine.dispose();
  });

  it('advances pending follow-up baseVersions on conflict_resolved and tombstones deleted conflict results without leaving zombies', async () => {
    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeServerNote({
        id: 'note-cascade',
        body: 'Initial body',
        version: 1,
        syncSeq: 5,
      }),
    );

    let resolveFirstPush!: (value: SyncPushResponse) => void;
    const firstPushBlocked = new Promise<SyncPushResponse>((resolve) => {
      resolveFirstPush = resolve;
    });
    const pushedVersions: Array<{ entityId: string; baseVersion?: number; body: unknown }> = [];
    let pushCount = 0;

    const { transport } = createMockTransport({
      push: async (req) => {
        pushCount += 1;
        for (const m of req.mutations) {
          pushedVersions.push({
            entityId: m.entityId,
            baseVersion: m.baseVersion,
            body: m.payload?.body,
          });
        }
        if (pushCount === 1) {
          return firstPushBlocked;
        }
        return {
          serverSeq: 22,
          serverTime: '2026-12-06T18:01:00.000Z',
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: 'applied',
            serverVersion: (m.baseVersion ?? 0) + 1,
            syncSeq: 22,
          })),
        };
      },
      pull: async (cursor) => ({
        cursor,
        nextCursor: Math.max(cursor, 22),
        hasMore: false,
        serverTime: '2026-12-06T18:01:00.000Z',
        changes: [],
      }),
    });

    const engine = createSyncEngine({
      storage,
      transport,
      isOnline: () => true,
      now: () => '2026-12-06T18:00:30.000Z',
    });

    // Part 1: Edit #1 is in-flight when edit #2 is typed; conflict_resolved must advance edit #2's baseVersion to serverVersion (4)
    const edit1 = await engine.saveNoteLocal({ id: 'note-cascade', body: 'Edit 1 while stale' });
    const syncPromise = engine.syncNow();
    await vi.waitFor(() => {
      expect(pushCount).toBe(1);
    });

    await engine.saveNoteLocal({ id: 'note-cascade', body: 'Edit 2 typed during in-flight push' });

    resolveFirstPush({
      serverSeq: 20,
      serverTime: '2026-12-06T18:00:00.000Z',
      results: [
        {
          mutationId: edit1.mutation.mutationId,
          entityType: 'note',
          entityId: 'note-cascade',
          status: 'conflict_resolved',
          serverVersion: 4,
          syncSeq: 20,
          conflictCopySaved: true,
          conflictCopyId: 'cc-cascade',
          conflictCopyBody: 'Remote text from other tab',
        },
      ],
    });

    await syncPromise;
    await vi.waitFor(() => {
      expect(pushCount).toBe(2);
      expect(engine.getSnapshot().pendingMutationsCount).toBe(0);
    });

    expect(pushedVersions).toEqual([
      { entityId: 'note-cascade', baseVersion: 1, body: 'Edit 1 while stale' },
      { entityId: 'note-cascade', baseVersion: 4, body: 'Edit 2 typed during in-flight push' },
    ]);

    // Part 2: Tombstone conflict_resolved with deleted/deletedAt marks note deleted locally & removes it from active notes
    await storage.putNote(
      makeServerNote({
        id: 'note-tombstone',
        body: 'Edited offline after remote delete',
        conflictCopyBody: 'Old stale conflict',
        version: 2,
        syncSeq: 10,
      }),
    );
    await storage.putConflictCopy({
      id: 'cc-stale-tombstone',
      noteId: 'note-tombstone',
      body: 'Old stale conflict',
      capturedAt: '2026-12-06T17:00:00.000Z',
      serverVersion: 2,
    });

    const tombstoneEngine = createSyncEngine({
      storage,
      transport: createMockTransport({
        push: async (req) => ({
          serverSeq: 25,
          serverTime: '2026-12-06T18:05:00.000Z',
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: 'conflict_resolved' as const,
            serverVersion: 5,
            syncSeq: 25,
            ...({ deleted: true, deletedAt: '2026-12-06T18:04:00.000Z' } as Record<
              string,
              unknown
            >),
          })),
        }),
        pull: async (cursor) => ({
          cursor,
          nextCursor: Math.max(cursor, 25),
          hasMore: false,
          serverTime: '2026-12-06T18:05:00.000Z',
          changes: [],
        }),
      }).transport,
      isOnline: () => true,
      now: () => '2026-12-06T18:05:00.000Z',
    });

    await tombstoneEngine.saveNoteLocal({
      id: 'note-tombstone',
      body: 'Stale local edit on remotely deleted note',
    });
    await tombstoneEngine.syncNow();

    const activeNotes = await storage.listNotes();
    expect(activeNotes.find((n) => n.id === 'note-tombstone')).toBeUndefined();

    const storedTombstone = await storage.getNote('note-tombstone');
    expect(storedTombstone?.deletedAt).toBe('2026-12-06T18:04:00.000Z');
    expect(storedTombstone?.conflictCopyBody).toBeNull();
    expect(storedTombstone?.version).toBe(5);
    expect(storedTombstone?.syncSeq).toBe(25);
    expect(await storage.listConflictCopies('note-tombstone')).toEqual([]);

    engine.dispose();
    tombstoneEngine.dispose();
  });

  it('holds cursor at minSkippedSeq - 1 when pull skips pending entities and re-fetches canonical state/tombstones on discardFailedMutations', async () => {
    const storage = new InMemorySyncStorage();
    await storage.setCursor(5);
    await storage.putNote(
      makeServerNote({
        id: 'note-blocked',
        body: 'Original server body',
        version: 2,
        syncSeq: 4,
      }),
    );

    const pullCursors: number[] = [];
    let injectPendingDuringFirstPull = true;
    let rejectNoteBlocked = true;

    const { transport } = createMockTransport({
      push: async (req) => ({
        serverSeq: 9,
        serverTime: '2026-12-06T19:00:00.000Z',
        results: req.mutations.map((m) =>
          rejectNoteBlocked && m.entityId === 'note-blocked'
            ? {
                mutationId: m.mutationId,
                entityType: m.entityType,
                entityId: m.entityId,
                status: 'rejected' as const,
                errorCode: 'VALIDATION_ERROR' as const,
                errorMessage: 'Rejected by server',
              }
            : {
                mutationId: m.mutationId,
                entityType: m.entityType,
                entityId: m.entityId,
                status: 'applied' as const,
                serverVersion: (m.baseVersion ?? 0) + 1,
                syncSeq: 10,
              },
        ),
      }),
      pull: async (cursor) => {
        pullCursors.push(cursor);
        if (injectPendingDuringFirstPull) {
          injectPendingDuringFirstPull = false;
          // Write a pending mutation directly so pull skips seq 8 without triggering follow-up yet
          await storage.putOutboxMutation({
            mutationId: 'mut-blocked-1',
            entityType: 'note',
            entityId: 'note-blocked',
            op: 'upsert',
            baseVersion: 2,
            payload: { body: 'Invalid local edit' },
            clientUpdatedAt: '2026-12-06T19:00:00.000Z',
            enqueuedAt: '2026-12-06T19:00:00.000Z',
            retryCount: 0,
            status: 'pending',
          });
          await storage.putNote(
            makeServerNote({
              id: 'note-blocked',
              body: 'Invalid local edit',
              version: 2,
              syncSeq: 4,
            }),
          );
        }

        const allChanges = [
          {
            syncSeq: 6,
            entityType: 'note' as const,
            entityId: 'note-earlier-clean',
            op: 'upsert' as const,
            version: 1,
            data: {
              ...makeServerNote({
                id: 'note-earlier-clean',
                body: 'Earlier clean note',
                version: 1,
                syncSeq: 6,
              }),
            },
            updatedAt: '2026-12-06T19:00:00.000Z',
            deletedAt: null,
          },
          {
            syncSeq: 8,
            entityType: 'note' as const,
            entityId: 'note-blocked',
            op: 'delete' as const,
            version: 3,
            data: null,
            updatedAt: '2026-12-06T19:00:01.000Z',
            deletedAt: '2026-12-06T19:00:01.000Z',
          },
          {
            syncSeq: 9,
            entityType: 'note' as const,
            entityId: 'note-later-clean',
            op: 'upsert' as const,
            version: 1,
            data: {
              ...makeServerNote({
                id: 'note-later-clean',
                body: 'Later clean note',
                version: 1,
                syncSeq: 9,
              }),
            },
            updatedAt: '2026-12-06T19:00:02.000Z',
            deletedAt: null,
          },
        ];

        return {
          cursor,
          nextCursor: 9,
          hasMore: false,
          serverTime: '2026-12-06T19:00:05.000Z',
          changes: allChanges.filter((c) => c.syncSeq > cursor),
        };
      },
    });

    const engine = createSyncEngine({ storage, transport, isOnline: () => true });

    // First sync: seq 6 & 9 applied, seq 8 skipped => cursor advances past seq 6 to 7 (minSkippedSeq - 1), NOT 9!
    const snap1 = await engine.syncNow();
    expect(snap1.cursor).toBe(7);
    expect(await storage.getCursor()).toBe(7);
    expect((await storage.getNote('note-earlier-clean'))?.body).toBe('Earlier clean note');
    expect((await storage.getNote('note-later-clean'))?.body).toBe('Later clean note');
    expect((await storage.getNote('note-blocked'))?.deletedAt).toBeNull();

    // Second sync: mut-blocked-1 is rejected (status='failed'), while pull from 7 applies the tombstone
    // Now also seed another rejected note whose canonical server state was at an earlier seq (seq 4)
    await storage.putNote(
      makeServerNote({
        id: 'note-diverged',
        body: 'Server canonical body',
        version: 2,
        syncSeq: 4,
      }),
    );
    await engine.saveNoteLocal({ id: 'note-diverged', body: 'Bad local edit' });
    rejectNoteBlocked = true;

    // Mark mut-diverged as rejected too by pushing
    const rejectEngine = createSyncEngine({
      storage,
      transport: createMockTransport({
        push: async (req) => ({
          serverSeq: 9,
          serverTime: '2026-12-06T19:01:00.000Z',
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: 'rejected' as const,
            errorCode: 'VALIDATION_ERROR' as const,
            errorMessage: 'Rejected edit',
          })),
        }),
        pull: async (cursor) => {
          pullCursors.push(cursor);
          const serverChanges = [
            {
              syncSeq: 4,
              entityType: 'note' as const,
              entityId: 'note-diverged',
              op: 'upsert' as const,
              version: 2,
              data: {
                ...makeServerNote({
                  id: 'note-diverged',
                  body: 'Server canonical body',
                  version: 2,
                  syncSeq: 4,
                }),
              },
              updatedAt: '2026-12-06T18:00:00.000Z',
              deletedAt: null,
            },
            {
              syncSeq: 8,
              entityType: 'note' as const,
              entityId: 'note-blocked',
              op: 'delete' as const,
              version: 3,
              data: null,
              updatedAt: '2026-12-06T19:00:01.000Z',
              deletedAt: '2026-12-06T19:00:01.000Z',
            },
          ];
          return {
            cursor,
            nextCursor: 9,
            hasMore: false,
            serverTime: '2026-12-06T19:01:05.000Z',
            changes: serverChanges.filter((c) => c.syncSeq > cursor),
          };
        },
      }).transport,
      isOnline: () => true,
    });

    const failedSnap = await rejectEngine.syncNow();
    expect(failedSnap.state).toBe('error');
    expect(failedSnap.failedMutationsCount).toBe(2);
    expect((await storage.getNote('note-diverged'))?.body).toBe('Bad local edit');

    // discardFailedMutations resets cursor to 0, runs syncNow(), and restores both server canonical body & tombstone!
    const healedSnap = await rejectEngine.discardFailedMutations();
    expect(healedSnap.state).toBe('idle');
    expect(healedSnap.failedMutationsCount).toBe(0);
    expect(healedSnap.cursor).toBe(9);
    expect(pullCursors).toContain(0);
    expect((await storage.getNote('note-diverged'))?.body).toBe('Server canonical body');
    expect((await storage.getNote('note-blocked'))?.deletedAt).toBe('2026-12-06T19:00:01.000Z');

    engine.dispose();
    rejectEngine.dispose();
  });
});
