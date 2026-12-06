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

  const transport: SyncTransport = {
    push,
    pull,
    presignAttachment,
    uploadAttachment,
    confirmAttachment,
  };

  return {
    transport,
    spies: {
      push,
      pull,
      presignAttachment,
      uploadAttachment,
      confirmAttachment,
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

afterEach(() => {
  vi.useRealTimers();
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

    // Optimistic writes while offline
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

    expect(first.mutation.mutationId).not.toBe(second.mutation.mutationId);
    expect(first.mutation.baseVersion).toBe(0);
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
      first.mutation.mutationId,
      second.mutation.mutationId,
    ]);
    expect(await storage.listOutboxMutations()).toHaveLength(0);

    // Optimistic delete soft-deletes locally and queues delete mutation
    const deleted = await engine.deleteNoteLocal('note-offline');
    expect(deleted.mutation.op).toBe('delete');
    expect(deleted.mutation.baseVersion).toBe(2);
    expect(await storage.listNotes()).toHaveLength(0);
    expect(await storage.listNotes({ includeDeleted: true })).toHaveLength(1);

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

  it('enforces strict 5-attachment offline cap and uploads attachments before pushing mutations', async () => {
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

    // Attachments upload BEFORE mutation push
    const pushIndex = callOrder.indexOf('push');
    expect(pushIndex).toBe(15);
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

  it('marks rejected mutations as failed in outbox without silently dropping them', async () => {
    const storage = new InMemorySyncStorage();
    const { transport } = createMockTransport({
      push: async (req) => ({
        serverSeq: 1,
        serverTime: '2026-12-06T12:45:00.000Z',
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          entityType: m.entityType,
          entityId: m.entityId,
          status: 'rejected',
          errorCode: 'VALIDATION_ERROR',
          errorMessage: 'Body exceeds server validation limits',
        })),
      }),
    });

    const engine = createSyncEngine({ storage, transport, isOnline: () => true });
    const { mutation } = await engine.saveNoteLocal({ id: 'note-bad', body: 'Payload' });

    const snap = await engine.syncNow();
    expect(snap.state).toBe('error');
    expect(snap.lastErrorCode).toBe('VALIDATION_ERROR');
    expect(snap.pendingMutationsCount).toBe(1);

    const failedMut = await storage.getOutboxMutation(mutation.mutationId);
    expect(failedMut?.status).toBe('failed');
    expect(failedMut?.retryCount).toBe(1);
  });
});
