import type { Note, NoteAttachment } from '@cedar/domain';
import type {
  ListNotesOptions,
  LocalConflictCopy,
  QueuedAttachment,
  QueuedAttachmentDelete,
  QueuedMutation,
  SyncStorageAdapter,
} from '../types';

export const DEFAULT_INDEXED_DB_NAME = 'cedar-local-v1';
export const INDEXED_DB_VERSION = 1;

export const INDEXED_DB_STORES = {
  notes: 'notes',
  attachments: 'attachments',
  outboxMutations: 'outbox_mutations',
  outboxAttachments: 'outbox_attachments',
  conflictCopies: 'conflict_copies',
  meta: 'meta',
} as const;

const ALL_STORES: readonly string[] = [
  INDEXED_DB_STORES.notes,
  INDEXED_DB_STORES.attachments,
  INDEXED_DB_STORES.outboxMutations,
  INDEXED_DB_STORES.outboxAttachments,
  INDEXED_DB_STORES.conflictCopies,
  INDEXED_DB_STORES.meta,
];

const CURSOR_META_KEY = 'cursor';
const PENDING_ATTACHMENT_DELETES_META_KEY = 'pendingAttachmentDeletes';

interface MetaRecord {
  key: string;
  value: unknown;
}

interface StoredQueuedMutation extends QueuedMutation {
  __order?: number;
}

interface StoredQueuedAttachment extends QueuedAttachment {
  __order?: number;
}

interface StoredQueuedAttachmentDelete extends QueuedAttachmentDelete {
  __order?: number;
}

export interface IndexedDbSyncStorageOptions {
  dbName?: string;
  indexedDB?: IDBFactory;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function stripMutationOrder(record: StoredQueuedMutation): QueuedMutation {
  const { __order: _order, ...clean } = record;
  return clean;
}

function stripAttachmentOrder(record: StoredQueuedAttachment): QueuedAttachment {
  const { __order: _order, ...clean } = record;
  return clean;
}

function stripAttachmentDeleteOrder(record: StoredQueuedAttachmentDelete): QueuedAttachmentDelete {
  const { __order: _order, ...clean } = record;
  return clean;
}

function parseStoredAttachmentDeletes(value: unknown): StoredQueuedAttachmentDelete[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const items: StoredQueuedAttachmentDelete[] = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) {
      continue;
    }
    const record = raw as Record<string, unknown>;
    if (
      typeof record.attachmentId !== 'string' ||
      typeof record.noteId !== 'string' ||
      typeof record.createdAt !== 'string' ||
      typeof record.attempts !== 'number' ||
      !Number.isFinite(record.attempts)
    ) {
      continue;
    }
    items.push({
      attachmentId: record.attachmentId,
      noteId: record.noteId,
      createdAt: record.createdAt,
      attempts: Math.max(0, Math.floor(record.attempts)),
      ...(typeof record.lastError === 'string' ? { lastError: record.lastError } : {}),
      ...(typeof record.__order === 'number' && Number.isFinite(record.__order)
        ? { __order: record.__order }
        : {}),
    });
  }
  return items;
}

export class IndexedDbSyncStorage implements SyncStorageAdapter {
  readonly dbName: string;
  private readonly idbFactory: IDBFactory | undefined;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private orderCounter = 0;

  constructor(options?: IndexedDbSyncStorageOptions) {
    this.dbName = options?.dbName ?? DEFAULT_INDEXED_DB_NAME;
    this.idbFactory = options?.indexedDB;
  }

  private getFactory(): IDBFactory {
    const factory = this.idbFactory ?? globalThis.indexedDB;
    if (factory === undefined) {
      throw new Error('IndexedDB is not available in this environment');
    }
    return factory;
  }

  private nextOrder(): number {
    const candidate = Date.now() * 1000;
    this.orderCounter = Math.max(this.orderCounter + 1, candidate);
    return this.orderCounter;
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise !== null) {
      return this.dbPromise;
    }

    const factory = this.getFactory();
    const promise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(this.dbName, INDEXED_DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;

        if (!db.objectStoreNames.contains(INDEXED_DB_STORES.notes)) {
          db.createObjectStore(INDEXED_DB_STORES.notes, { keyPath: 'id' });
        }

        if (!db.objectStoreNames.contains(INDEXED_DB_STORES.attachments)) {
          const store = db.createObjectStore(INDEXED_DB_STORES.attachments, { keyPath: 'id' });
          store.createIndex('by_noteId', 'noteId', { unique: false });
        }

        if (!db.objectStoreNames.contains(INDEXED_DB_STORES.outboxMutations)) {
          const store = db.createObjectStore(INDEXED_DB_STORES.outboxMutations, {
            keyPath: 'mutationId',
          });
          store.createIndex('by_enqueuedAt', 'enqueuedAt', { unique: false });
          store.createIndex('by_entityId', 'entityId', { unique: false });
        }

        if (!db.objectStoreNames.contains(INDEXED_DB_STORES.outboxAttachments)) {
          const store = db.createObjectStore(INDEXED_DB_STORES.outboxAttachments, {
            keyPath: 'id',
          });
          store.createIndex('by_noteId', 'noteId', { unique: false });
          store.createIndex('by_enqueuedAt', 'enqueuedAt', { unique: false });
        }

        if (!db.objectStoreNames.contains(INDEXED_DB_STORES.conflictCopies)) {
          const store = db.createObjectStore(INDEXED_DB_STORES.conflictCopies, { keyPath: 'id' });
          store.createIndex('by_noteId', 'noteId', { unique: false });
        }

        if (!db.objectStoreNames.contains(INDEXED_DB_STORES.meta)) {
          db.createObjectStore(INDEXED_DB_STORES.meta, { keyPath: 'key' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          if (this.dbPromise === promise) {
            this.dbPromise = null;
          }
        };
        db.onclose = () => {
          if (this.dbPromise === promise) {
            this.dbPromise = null;
          }
        };
        resolve(db);
      };

      request.onerror = () => {
        if (this.dbPromise === promise) {
          this.dbPromise = null;
        }
        reject(request.error ?? new Error(`Failed to open IndexedDB database '${this.dbName}'`));
      };

      request.onblocked = () => {
        if (this.dbPromise === promise) {
          this.dbPromise = null;
        }
        reject(new Error(`Opening IndexedDB database '${this.dbName}' was blocked`));
      };
    });

    this.dbPromise = promise;
    return promise;
  }

  private async runTransaction<T>(
    storeNames: string | readonly string[],
    mode: IDBTransactionMode,
    executor: (tx: IDBTransaction) => Promise<T>,
  ): Promise<T> {
    const db = await this.openDb();
    const names = typeof storeNames === 'string' ? [storeNames] : [...storeNames];
    const tx = db.transaction(names, mode);

    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });

    let result: T;
    try {
      result = await executor(tx);
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // Transaction may already have finished or aborted.
      }
      done.catch(() => undefined);
      throw error;
    }

    await done;
    return result;
  }

  async close(): Promise<void> {
    const pending = this.dbPromise;
    this.dbPromise = null;
    if (pending !== null) {
      const db = await pending;
      db.close();
    }
  }

  async getNote(id: string): Promise<Note | null> {
    return this.runTransaction(INDEXED_DB_STORES.notes, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.notes);
      const record = await requestToPromise<Note | undefined>(store.get(id));
      return record ?? null;
    });
  }

  async listNotes(options?: ListNotesOptions): Promise<Note[]> {
    const includeDeleted = options?.includeDeleted ?? false;
    return this.runTransaction(INDEXED_DB_STORES.notes, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.notes);
      const records = await requestToPromise<Note[]>(store.getAll());
      return records
        .filter((note) => includeDeleted || note.deletedAt === null)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }

  async putNote(note: Note): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.notes, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.notes);
      await requestToPromise(store.put(note));
    });
  }

  async deleteNote(id: string): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.notes, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.notes);
      await requestToPromise(store.delete(id));
    });
  }

  async getAttachment(id: string): Promise<NoteAttachment | null> {
    return this.runTransaction(INDEXED_DB_STORES.attachments, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.attachments);
      const record = await requestToPromise<NoteAttachment | undefined>(store.get(id));
      return record ?? null;
    });
  }

  async listAttachments(noteId?: string): Promise<NoteAttachment[]> {
    return this.runTransaction(INDEXED_DB_STORES.attachments, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.attachments);
      const records =
        noteId !== undefined
          ? await requestToPromise<NoteAttachment[]>(store.index('by_noteId').getAll(noteId))
          : await requestToPromise<NoteAttachment[]>(store.getAll());
      return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    });
  }

  async putAttachment(attachment: NoteAttachment): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.attachments, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.attachments);
      await requestToPromise(store.put(attachment));
    });
  }

  async deleteAttachment(id: string): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.attachments, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.attachments);
      await requestToPromise(store.delete(id));
    });
  }

  async getOutboxMutation(mutationId: string): Promise<QueuedMutation | null> {
    return this.runTransaction(INDEXED_DB_STORES.outboxMutations, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.outboxMutations);
      const record = await requestToPromise<StoredQueuedMutation | undefined>(
        store.get(mutationId),
      );
      return record === undefined ? null : stripMutationOrder(record);
    });
  }

  async listOutboxMutations(): Promise<QueuedMutation[]> {
    return this.runTransaction(INDEXED_DB_STORES.outboxMutations, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.outboxMutations);
      const records = await requestToPromise<StoredQueuedMutation[]>(store.getAll());
      records.sort(
        (a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt) || (a.__order ?? 0) - (b.__order ?? 0),
      );
      return records.map(stripMutationOrder);
    });
  }

  async putOutboxMutation(mutation: QueuedMutation): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.outboxMutations, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.outboxMutations);
      const existing = await requestToPromise<StoredQueuedMutation | undefined>(
        store.get(mutation.mutationId),
      );
      const stored: StoredQueuedMutation = {
        ...mutation,
        __order: existing?.__order ?? this.nextOrder(),
      };
      await requestToPromise(store.put(stored));
    });
  }

  async removeOutboxMutation(mutationId: string): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.outboxMutations, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.outboxMutations);
      await requestToPromise(store.delete(mutationId));
    });
  }

  async getOutboxAttachment(id: string): Promise<QueuedAttachment | null> {
    return this.runTransaction(INDEXED_DB_STORES.outboxAttachments, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.outboxAttachments);
      const record = await requestToPromise<StoredQueuedAttachment | undefined>(store.get(id));
      return record === undefined ? null : stripAttachmentOrder(record);
    });
  }

  async listOutboxAttachments(): Promise<QueuedAttachment[]> {
    return this.runTransaction(INDEXED_DB_STORES.outboxAttachments, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.outboxAttachments);
      const records = await requestToPromise<StoredQueuedAttachment[]>(store.getAll());
      records.sort(
        (a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt) || (a.__order ?? 0) - (b.__order ?? 0),
      );
      return records.map(stripAttachmentOrder);
    });
  }

  async putOutboxAttachment(attachment: QueuedAttachment): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.outboxAttachments, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.outboxAttachments);
      const existing = await requestToPromise<StoredQueuedAttachment | undefined>(
        store.get(attachment.id),
      );
      const stored: StoredQueuedAttachment = {
        ...attachment,
        __order: existing?.__order ?? this.nextOrder(),
      };
      await requestToPromise(store.put(stored));
    });
  }

  async removeOutboxAttachment(id: string): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.outboxAttachments, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.outboxAttachments);
      await requestToPromise(store.delete(id));
    });
  }

  async getOutboxAttachmentDelete(attachmentId: string): Promise<QueuedAttachmentDelete | null> {
    return this.runTransaction(INDEXED_DB_STORES.meta, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.meta);
      const record = await requestToPromise<MetaRecord | undefined>(
        store.get(PENDING_ATTACHMENT_DELETES_META_KEY),
      );
      const entries = parseStoredAttachmentDeletes(record?.value);
      const match = entries.find((item) => item.attachmentId === attachmentId);
      return match === undefined ? null : stripAttachmentDeleteOrder(match);
    });
  }

  async listOutboxAttachmentDeletes(): Promise<QueuedAttachmentDelete[]> {
    return this.runTransaction(INDEXED_DB_STORES.meta, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.meta);
      const record = await requestToPromise<MetaRecord | undefined>(
        store.get(PENDING_ATTACHMENT_DELETES_META_KEY),
      );
      const entries = parseStoredAttachmentDeletes(record?.value);
      entries.sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || (a.__order ?? 0) - (b.__order ?? 0),
      );
      return entries.map(stripAttachmentDeleteOrder);
    });
  }

  async putOutboxAttachmentDelete(entry: QueuedAttachmentDelete): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.meta, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.meta);
      const record = await requestToPromise<MetaRecord | undefined>(
        store.get(PENDING_ATTACHMENT_DELETES_META_KEY),
      );
      const entries = parseStoredAttachmentDeletes(record?.value);
      const existingIndex = entries.findIndex((item) => item.attachmentId === entry.attachmentId);
      const stored: StoredQueuedAttachmentDelete = {
        ...entry,
        __order: existingIndex >= 0 ? entries[existingIndex]?.__order : this.nextOrder(),
      };
      if (existingIndex >= 0) {
        entries[existingIndex] = stored;
      } else {
        entries.push(stored);
      }
      await requestToPromise(
        store.put({
          key: PENDING_ATTACHMENT_DELETES_META_KEY,
          value: entries,
        } satisfies MetaRecord),
      );
    });
  }

  async removeOutboxAttachmentDelete(attachmentId: string): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.meta, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.meta);
      const record = await requestToPromise<MetaRecord | undefined>(
        store.get(PENDING_ATTACHMENT_DELETES_META_KEY),
      );
      const entries = parseStoredAttachmentDeletes(record?.value);
      const next = entries.filter((item) => item.attachmentId !== attachmentId);
      if (next.length === entries.length) {
        return;
      }
      if (next.length === 0) {
        await requestToPromise(store.delete(PENDING_ATTACHMENT_DELETES_META_KEY));
      } else {
        await requestToPromise(
          store.put({
            key: PENDING_ATTACHMENT_DELETES_META_KEY,
            value: next,
          } satisfies MetaRecord),
        );
      }
    });
  }

  async getConflictCopy(id: string): Promise<LocalConflictCopy | null> {
    return this.runTransaction(INDEXED_DB_STORES.conflictCopies, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.conflictCopies);
      const record = await requestToPromise<LocalConflictCopy | undefined>(store.get(id));
      return record ?? null;
    });
  }

  async listConflictCopies(noteId?: string): Promise<LocalConflictCopy[]> {
    return this.runTransaction(INDEXED_DB_STORES.conflictCopies, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.conflictCopies);
      const records =
        noteId !== undefined
          ? await requestToPromise<LocalConflictCopy[]>(store.index('by_noteId').getAll(noteId))
          : await requestToPromise<LocalConflictCopy[]>(store.getAll());
      return records.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
    });
  }

  async putConflictCopy(copy: LocalConflictCopy): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.conflictCopies, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.conflictCopies);
      await requestToPromise(store.put(copy));
    });
  }

  async deleteConflictCopy(id: string): Promise<void> {
    await this.runTransaction(INDEXED_DB_STORES.conflictCopies, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.conflictCopies);
      await requestToPromise(store.delete(id));
    });
  }

  async getCursor(): Promise<number> {
    return this.runTransaction(INDEXED_DB_STORES.meta, 'readonly', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.meta);
      const record = await requestToPromise<MetaRecord | undefined>(store.get(CURSOR_META_KEY));
      if (
        record === undefined ||
        typeof record.value !== 'number' ||
        !Number.isFinite(record.value) ||
        record.value < 0
      ) {
        return 0;
      }
      return Math.floor(record.value);
    });
  }

  async setCursor(cursor: number): Promise<void> {
    const normalized = Number.isFinite(cursor) && cursor >= 0 ? Math.floor(cursor) : 0;
    await this.runTransaction(INDEXED_DB_STORES.meta, 'readwrite', async (tx) => {
      const store = tx.objectStore(INDEXED_DB_STORES.meta);
      const record: MetaRecord = { key: CURSOR_META_KEY, value: normalized };
      await requestToPromise(store.put(record));
    });
  }

  async clearAll(): Promise<void> {
    await this.runTransaction(ALL_STORES, 'readwrite', async (tx) => {
      await Promise.all(
        ALL_STORES.map((storeName) => requestToPromise(tx.objectStore(storeName).clear())),
      );
    });
    this.orderCounter = 0;
  }
}
