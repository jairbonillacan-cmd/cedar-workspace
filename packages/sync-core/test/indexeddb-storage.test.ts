import 'fake-indexeddb/auto';
import type { Note, NoteAttachment } from '@cedar/domain';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_INDEXED_DB_NAME,
  INDEXED_DB_VERSION,
  InMemorySyncStorage,
  IndexedDbSyncStorage,
  type LocalConflictCopy,
  type QueuedAttachment,
  type QueuedAttachmentDelete,
  type QueuedMutation,
} from '../src/index';

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: 'note-1',
    userId: 'user-1',
    title: 'Weekly plan',
    body: 'Outline milestones for Q3',
    transcript: null,
    summary: null,
    captureType: 'text',
    aiEnabled: true,
    aiStatus: 'none',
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

function makeAttachment(overrides: Partial<NoteAttachment> = {}): NoteAttachment {
  return {
    id: 'att-1',
    noteId: 'note-1',
    userId: 'user-1',
    kind: 'audio',
    mimeType: 'audio/webm',
    fileName: 'memo.webm',
    sizeBytes: 1024,
    r2Key: 'users/user-1/att-1.webm',
    uploadStatus: 'uploaded',
    durationSeconds: 12,
    widthPx: null,
    heightPx: null,
    pageCount: null,
    extractedText: null,
    createdAt: '2026-12-06T10:01:00.000Z',
    updatedAt: '2026-12-06T10:01:00.000Z',
    ...overrides,
  };
}

function makeQueuedMutation(overrides: Partial<QueuedMutation> = {}): QueuedMutation {
  return {
    mutationId: 'mut-1',
    entityType: 'note',
    entityId: 'note-1',
    op: 'upsert',
    baseVersion: 0,
    payload: { body: 'Draft body' },
    clientUpdatedAt: '2026-12-06T10:00:00.000Z',
    enqueuedAt: '2026-12-06T10:00:00.000Z',
    retryCount: 0,
    status: 'pending',
    ...overrides,
  };
}

function makeQueuedAttachment(overrides: Partial<QueuedAttachment> = {}): QueuedAttachment {
  return {
    id: 'qatt-1',
    noteId: 'note-1',
    kind: 'audio',
    fileName: 'voice-1.webm',
    mimeType: 'audio/webm',
    sizeBytes: 4,
    durationSeconds: 5,
    blob: new Uint8Array([1, 2, 3, 4]).buffer,
    enqueuedAt: '2026-12-06T10:00:00.000Z',
    status: 'pending',
    retryCount: 0,
    ...overrides,
  };
}

const openStorages: IndexedDbSyncStorage[] = [];

function createTestIdbStorage(dbName?: string): IndexedDbSyncStorage {
  const storage = new IndexedDbSyncStorage({
    dbName: dbName ?? `cedar-test-${crypto.randomUUID()}`,
  });
  openStorages.push(storage);
  return storage;
}

afterEach(async () => {
  while (openStorages.length > 0) {
    const storage = openStorages.pop();
    if (storage !== undefined) {
      await storage.clearAll();
      await storage.close();
    }
  }
});

describe('IndexedDbSyncStorage', () => {
  it('uses cedar-local-v1 as default database name and performs notes CRUD with soft-delete filtering', async () => {
    const storage = new IndexedDbSyncStorage();
    openStorages.push(storage);
    expect(DEFAULT_INDEXED_DB_NAME).toBe('cedar-local-v1');

    const active = makeNote({
      id: 'note-active',
      updatedAt: '2026-12-06T11:00:00.000Z',
    });
    const newer = makeNote({
      id: 'note-newer',
      updatedAt: '2026-12-06T12:00:00.000Z',
    });
    const deleted = makeNote({
      id: 'note-deleted',
      updatedAt: '2026-12-06T13:00:00.000Z',
      deletedAt: '2026-12-06T13:00:00.000Z',
    });

    await storage.putNote(active);
    await storage.putNote(newer);
    await storage.putNote(deleted);

    expect(await storage.getNote('note-active')).toEqual(active);
    expect(await storage.getNote('missing')).toBeNull();

    const visibleNotes = await storage.listNotes();
    expect(visibleNotes.map((n) => n.id)).toEqual(['note-newer', 'note-active']);

    const allNotes = await storage.listNotes({ includeDeleted: true });
    expect(allNotes.map((n) => n.id)).toEqual(['note-deleted', 'note-newer', 'note-active']);

    await storage.deleteNote('note-active');
    expect(await storage.getNote('note-active')).toBeNull();
  });

  it('persists cached attachments and filters by noteId', async () => {
    const storage = createTestIdbStorage();

    const a1 = makeAttachment({
      id: 'att-1',
      noteId: 'note-1',
      createdAt: '2026-12-06T10:00:00.000Z',
    });
    const a2 = makeAttachment({
      id: 'att-2',
      noteId: 'note-1',
      createdAt: '2026-12-06T10:05:00.000Z',
    });
    const a3 = makeAttachment({
      id: 'att-3',
      noteId: 'note-2',
      createdAt: '2026-12-06T10:02:00.000Z',
    });

    await storage.putAttachment(a2);
    await storage.putAttachment(a1);
    await storage.putAttachment(a3);

    expect(await storage.getAttachment('att-1')).toEqual(a1);
    expect((await storage.listAttachments('note-1')).map((a) => a.id)).toEqual(['att-1', 'att-2']);
    expect((await storage.listAttachments()).map((a) => a.id)).toEqual(['att-1', 'att-3', 'att-2']);

    await storage.deleteAttachment('att-1');
    expect(await storage.getAttachment('att-1')).toBeNull();
  });

  it('persists outbox attachment ArrayBuffer and Blob binary payloads faithfully', async () => {
    const storage = createTestIdbStorage();

    const arrayBufferPayload = new Uint8Array([10, 20, 30, 40, 50]).buffer;
    const blobPayload = new Blob([new Uint8Array([99, 100, 101])], { type: 'image/png' });

    const audioAttachment = makeQueuedAttachment({
      id: 'qatt-buffer',
      kind: 'audio',
      sizeBytes: 5,
      blob: arrayBufferPayload,
      enqueuedAt: '2026-12-06T10:00:00.000Z',
    });
    const imageAttachment = makeQueuedAttachment({
      id: 'qatt-blob',
      kind: 'image',
      fileName: 'receipt.png',
      mimeType: 'image/png',
      sizeBytes: 3,
      durationSeconds: undefined,
      blob: blobPayload,
      enqueuedAt: '2026-12-06T10:00:01.000Z',
    });

    await storage.putOutboxAttachment(audioAttachment);
    await storage.putOutboxAttachment(imageAttachment);

    const loadedBuffer = await storage.getOutboxAttachment('qatt-buffer');
    expect(loadedBuffer).not.toBeNull();
    expect(loadedBuffer?.blob).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(loadedBuffer?.blob as ArrayBuffer))).toEqual([
      10, 20, 30, 40, 50,
    ]);

    const loadedBlob = await storage.getOutboxAttachment('qatt-blob');
    expect(loadedBlob).not.toBeNull();
    expect(loadedBlob?.blob).toBeInstanceOf(Blob);
    const blobBytes = new Uint8Array(await (loadedBlob?.blob as Blob).arrayBuffer());
    expect(Array.from(blobBytes)).toEqual([99, 100, 101]);

    const queuedList = await storage.listOutboxAttachments();
    expect(queuedList.map((a) => a.id)).toEqual(['qatt-buffer', 'qatt-blob']);
    expect('__order' in (queuedList[0] ?? {})).toBe(false);
  });

  it('maintains strict FIFO outbox mutation order even on identical timestamps and across updates', async () => {
    const storage = createTestIdbStorage();
    const sameTime = '2026-12-06T10:00:00.000Z';

    const m1 = makeQueuedMutation({ mutationId: 'zzz-first', enqueuedAt: sameTime });
    const m2 = makeQueuedMutation({ mutationId: 'aaa-second', enqueuedAt: sameTime });
    const m3 = makeQueuedMutation({ mutationId: 'mmm-third', enqueuedAt: sameTime });

    await storage.putOutboxMutation(m1);
    await storage.putOutboxMutation(m2);
    await storage.putOutboxMutation(m3);

    // Updating the first mutation (e.g. incrementing retryCount) preserves FIFO position
    await storage.putOutboxMutation({ ...m1, retryCount: 2 });

    const ordered = await storage.listOutboxMutations();
    expect(ordered.map((m) => m.mutationId)).toEqual(['zzz-first', 'aaa-second', 'mmm-third']);
    expect(ordered[0]?.retryCount).toBe(2);
    expect('__order' in (ordered[0] ?? {})).toBe(false);

    await storage.removeOutboxMutation('aaa-second');
    expect((await storage.listOutboxMutations()).map((m) => m.mutationId)).toEqual([
      'zzz-first',
      'mmm-third',
    ]);
  });

  it('persists cursor, conflict copies, and outbox across database close and reopen, then wipes cleanly on clearAll', async () => {
    const dbName = `cedar-reopen-${crypto.randomUUID()}`;
    const firstInstance = createTestIdbStorage(dbName);

    const conflict: LocalConflictCopy = {
      id: 'cc-1',
      noteId: 'note-1',
      body: 'Offline version saved before LWW',
      capturedAt: '2026-12-06T12:00:00.000Z',
      serverVersion: 4,
    };

    expect(await firstInstance.getCursor()).toBe(0);
    await firstInstance.putNote(makeNote());
    await firstInstance.putAttachment(makeAttachment());
    await firstInstance.putOutboxMutation(makeQueuedMutation());
    await firstInstance.putOutboxAttachment(makeQueuedAttachment());
    await firstInstance.putConflictCopy(conflict);
    await firstInstance.setCursor(42);
    await firstInstance.close();

    const secondInstance = createTestIdbStorage(dbName);
    expect(await secondInstance.getCursor()).toBe(42);
    expect((await secondInstance.getNote('note-1'))?.body).toBe('Outline milestones for Q3');
    expect(await secondInstance.listOutboxMutations()).toHaveLength(1);
    expect(await secondInstance.listOutboxAttachments()).toHaveLength(1);
    expect(await secondInstance.listConflictCopies('note-1')).toEqual([conflict]);

    await secondInstance.clearAll();

    expect(await secondInstance.getCursor()).toBe(0);
    expect(await secondInstance.listNotes({ includeDeleted: true })).toEqual([]);
    expect(await secondInstance.listAttachments()).toEqual([]);
    expect(await secondInstance.listOutboxMutations()).toEqual([]);
    expect(await secondInstance.listOutboxAttachments()).toEqual([]);
    expect(await secondInstance.listOutboxAttachmentDeletes()).toEqual([]);
    expect(await secondInstance.listConflictCopies()).toEqual([]);
  });

  it('persists durable outbox attachment deletes in meta without bumping schema version', async () => {
    expect(INDEXED_DB_VERSION).toBe(1);
    const dbName = `cedar-att-deletes-${crypto.randomUUID()}`;
    const storage = createTestIdbStorage(dbName);
    expect(storage.dbName).toBe(dbName);

    const sameTime = '2026-12-06T12:00:00.000Z';
    const d1: QueuedAttachmentDelete = {
      attachmentId: 'att-z',
      noteId: 'note-1',
      createdAt: sameTime,
      attempts: 0,
    };
    const d2: QueuedAttachmentDelete = {
      attachmentId: 'att-a',
      noteId: 'note-2',
      createdAt: sameTime,
      attempts: 0,
    };

    await storage.putOutboxAttachmentDelete(d1);
    await storage.putOutboxAttachmentDelete(d2);
    // In-place update preserves FIFO order and updates attempts/lastError
    await storage.putOutboxAttachmentDelete({
      ...d1,
      attempts: 2,
      lastError: 'Temporary 503',
    });

    const ordered = await storage.listOutboxAttachmentDeletes();
    expect(ordered).toEqual([{ ...d1, attempts: 2, lastError: 'Temporary 503' }, d2]);
    expect(await storage.getOutboxAttachmentDelete('att-z')).toEqual({
      ...d1,
      attempts: 2,
      lastError: 'Temporary 503',
    });
    expect(await storage.getOutboxAttachmentDelete('missing')).toBeNull();
    expect('__order' in (ordered[0] ?? {})).toBe(false);

    // Persists across close and reopen
    await storage.close();
    const reopened = createTestIdbStorage(dbName);
    expect((await reopened.listOutboxAttachmentDeletes()).map((d) => d.attachmentId)).toEqual([
      'att-z',
      'att-a',
    ]);

    await reopened.removeOutboxAttachmentDelete('att-z');
    expect((await reopened.listOutboxAttachmentDeletes()).map((d) => d.attachmentId)).toEqual([
      'att-a',
    ]);

    await reopened.clearAll();
    expect(await reopened.listOutboxAttachmentDeletes()).toEqual([]);
  });
});

describe('InMemorySyncStorage', () => {
  it('supports isolated cloning, FIFO ordering, conflict copies, attachment deletes, cursor, and clearAll', async () => {
    const storage = new InMemorySyncStorage();
    const note = makeNote({ id: 'mem-1', body: 'Initial' });
    await storage.putNote(note);
    note.body = 'Mutated externally';

    expect((await storage.getNote('mem-1'))?.body).toBe('Initial');

    await storage.putOutboxMutation(makeQueuedMutation({ mutationId: 'z-1' }));
    await storage.putOutboxMutation(makeQueuedMutation({ mutationId: 'a-2' }));
    expect((await storage.listOutboxMutations()).map((m) => m.mutationId)).toEqual(['z-1', 'a-2']);

    await storage.putOutboxAttachmentDelete({
      attachmentId: 'del-1',
      noteId: 'mem-1',
      createdAt: '2026-12-06T12:00:00.000Z',
      attempts: 0,
    });
    await storage.putOutboxAttachmentDelete({
      attachmentId: 'del-2',
      noteId: 'mem-1',
      createdAt: '2026-12-06T12:00:00.000Z',
      attempts: 1,
      lastError: 'Retry me',
    });
    expect((await storage.listOutboxAttachmentDeletes()).map((d) => d.attachmentId)).toEqual([
      'del-1',
      'del-2',
    ]);
    await storage.removeOutboxAttachmentDelete('del-1');
    expect((await storage.listOutboxAttachmentDeletes()).map((d) => d.attachmentId)).toEqual([
      'del-2',
    ]);

    await storage.setCursor(15);
    expect(await storage.getCursor()).toBe(15);

    await storage.clearAll();
    expect(await storage.getCursor()).toBe(0);
    expect(await storage.listNotes({ includeDeleted: true })).toEqual([]);
    expect(await storage.listOutboxMutations()).toEqual([]);
    expect(await storage.listOutboxAttachmentDeletes()).toEqual([]);
  });
});
