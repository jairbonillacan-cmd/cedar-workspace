import type { Note, NoteAttachment } from '@cedar/domain';
import type {
  ListNotesOptions,
  LocalConflictCopy,
  QueuedAttachment,
  QueuedAttachmentDelete,
  QueuedMutation,
  SyncStorageAdapter,
} from '../types';

interface OrderedEntry<T> {
  item: T;
  order: number;
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

export class InMemorySyncStorage implements SyncStorageAdapter {
  readonly dbName?: string;
  private readonly notes = new Map<string, Note>();
  private readonly attachments = new Map<string, NoteAttachment>();
  private readonly outboxMutations = new Map<string, OrderedEntry<QueuedMutation>>();
  private readonly outboxAttachments = new Map<string, OrderedEntry<QueuedAttachment>>();
  private readonly outboxAttachmentDeletes = new Map<
    string,
    OrderedEntry<QueuedAttachmentDelete>
  >();
  private readonly conflictCopies = new Map<string, LocalConflictCopy>();
  private cursor = 0;
  private orderCounter = 0;

  constructor(options?: { dbName?: string }) {
    if (options?.dbName !== undefined) {
      this.dbName = options.dbName;
    }
  }

  async getNote(id: string): Promise<Note | null> {
    const note = this.notes.get(id);
    return note === undefined ? null : cloneValue(note);
  }

  async listNotes(options?: ListNotesOptions): Promise<Note[]> {
    const includeDeleted = options?.includeDeleted ?? false;
    const items: Note[] = [];
    for (const note of this.notes.values()) {
      if (includeDeleted || note.deletedAt === null) {
        items.push(cloneValue(note));
      }
    }
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return items;
  }

  async putNote(note: Note): Promise<void> {
    this.notes.set(note.id, cloneValue(note));
  }

  async deleteNote(id: string): Promise<void> {
    this.notes.delete(id);
  }

  async getAttachment(id: string): Promise<NoteAttachment | null> {
    const attachment = this.attachments.get(id);
    return attachment === undefined ? null : cloneValue(attachment);
  }

  async listAttachments(noteId?: string): Promise<NoteAttachment[]> {
    const items: NoteAttachment[] = [];
    for (const attachment of this.attachments.values()) {
      if (noteId === undefined || attachment.noteId === noteId) {
        items.push(cloneValue(attachment));
      }
    }
    items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return items;
  }

  async putAttachment(attachment: NoteAttachment): Promise<void> {
    this.attachments.set(attachment.id, cloneValue(attachment));
  }

  async deleteAttachment(id: string): Promise<void> {
    this.attachments.delete(id);
  }

  async getOutboxMutation(mutationId: string): Promise<QueuedMutation | null> {
    const entry = this.outboxMutations.get(mutationId);
    return entry === undefined ? null : cloneValue(entry.item);
  }

  async listOutboxMutations(): Promise<QueuedMutation[]> {
    return Array.from(this.outboxMutations.values())
      .sort((a, b) => a.item.enqueuedAt.localeCompare(b.item.enqueuedAt) || a.order - b.order)
      .map((entry) => cloneValue(entry.item));
  }

  async putOutboxMutation(mutation: QueuedMutation): Promise<void> {
    const existing = this.outboxMutations.get(mutation.mutationId);
    const order = existing !== undefined ? existing.order : ++this.orderCounter;
    this.outboxMutations.set(mutation.mutationId, {
      item: cloneValue(mutation),
      order,
    });
  }

  async removeOutboxMutation(mutationId: string): Promise<void> {
    this.outboxMutations.delete(mutationId);
  }

  async getOutboxAttachment(id: string): Promise<QueuedAttachment | null> {
    const entry = this.outboxAttachments.get(id);
    return entry === undefined ? null : cloneValue(entry.item);
  }

  async listOutboxAttachments(): Promise<QueuedAttachment[]> {
    return Array.from(this.outboxAttachments.values())
      .sort((a, b) => a.item.enqueuedAt.localeCompare(b.item.enqueuedAt) || a.order - b.order)
      .map((entry) => cloneValue(entry.item));
  }

  async putOutboxAttachment(attachment: QueuedAttachment): Promise<void> {
    const existing = this.outboxAttachments.get(attachment.id);
    const order = existing !== undefined ? existing.order : ++this.orderCounter;
    this.outboxAttachments.set(attachment.id, {
      item: cloneValue(attachment),
      order,
    });
  }

  async removeOutboxAttachment(id: string): Promise<void> {
    this.outboxAttachments.delete(id);
  }

  async getOutboxAttachmentDelete(attachmentId: string): Promise<QueuedAttachmentDelete | null> {
    const entry = this.outboxAttachmentDeletes.get(attachmentId);
    return entry === undefined ? null : cloneValue(entry.item);
  }

  async listOutboxAttachmentDeletes(): Promise<QueuedAttachmentDelete[]> {
    return Array.from(this.outboxAttachmentDeletes.values())
      .sort((a, b) => a.item.createdAt.localeCompare(b.item.createdAt) || a.order - b.order)
      .map((entry) => cloneValue(entry.item));
  }

  async putOutboxAttachmentDelete(entry: QueuedAttachmentDelete): Promise<void> {
    const existing = this.outboxAttachmentDeletes.get(entry.attachmentId);
    const order = existing !== undefined ? existing.order : ++this.orderCounter;
    this.outboxAttachmentDeletes.set(entry.attachmentId, {
      item: cloneValue(entry),
      order,
    });
  }

  async removeOutboxAttachmentDelete(attachmentId: string): Promise<void> {
    this.outboxAttachmentDeletes.delete(attachmentId);
  }

  async getConflictCopy(id: string): Promise<LocalConflictCopy | null> {
    const copy = this.conflictCopies.get(id);
    return copy === undefined ? null : cloneValue(copy);
  }

  async listConflictCopies(noteId?: string): Promise<LocalConflictCopy[]> {
    const items: LocalConflictCopy[] = [];
    for (const copy of this.conflictCopies.values()) {
      if (noteId === undefined || copy.noteId === noteId) {
        items.push(cloneValue(copy));
      }
    }
    items.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
    return items;
  }

  async putConflictCopy(copy: LocalConflictCopy): Promise<void> {
    this.conflictCopies.set(copy.id, cloneValue(copy));
  }

  async deleteConflictCopy(id: string): Promise<void> {
    this.conflictCopies.delete(id);
  }

  async getCursor(): Promise<number> {
    return this.cursor;
  }

  async setCursor(cursor: number): Promise<void> {
    if (!Number.isFinite(cursor) || cursor < 0) {
      this.cursor = 0;
      return;
    }
    this.cursor = Math.floor(cursor);
  }

  async clearAll(): Promise<void> {
    this.notes.clear();
    this.attachments.clear();
    this.outboxMutations.clear();
    this.outboxAttachments.clear();
    this.outboxAttachmentDeletes.clear();
    this.conflictCopies.clear();
    this.cursor = 0;
    this.orderCounter = 0;
  }
}
