import type {
  ApiErrorCode,
  AttachmentKind,
  ConfirmAttachmentInput,
  Note,
  NoteAiStatus,
  NoteAttachment,
  NoteCaptureType,
  PresignAttachmentInput,
  PresignAttachmentResponse,
  SyncEntityType,
  SyncHintEvent,
  SyncMutation,
  SyncOp,
  SyncPullChange,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
} from '@cedar/domain';

export type SyncEngineState = 'idle' | 'syncing' | 'offline' | 'error' | 'quota_blocked';

export interface SyncSnapshot {
  state: SyncEngineState;
  cursor: number;
  pendingMutationsCount: number;
  failedMutationsCount?: number;
  pendingAttachmentsCount: number;
  lastSyncedAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
}

export type SyncListener = (snapshot: SyncSnapshot) => void;

export type QueuedMutationStatus = 'pending' | 'failed' | 'quota_blocked';

export interface QueuedMutation extends SyncMutation {
  enqueuedAt: string;
  retryCount: number;
  status: QueuedMutationStatus;
  lastErrorCode?: string;
  lastErrorMessage?: string;
}

export type QueuedAttachmentStatus = 'pending' | 'uploading' | 'failed' | 'quota_blocked';

export interface QueuedAttachment {
  id: string;
  noteId: string;
  kind: AttachmentKind;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationSeconds?: number;
  widthPx?: number;
  heightPx?: number;
  pageCount?: number;
  blob: Blob | ArrayBuffer;
  enqueuedAt: string;
  status: QueuedAttachmentStatus;
  retryCount?: number;
  lastErrorCode?: string;
  lastErrorMessage?: string;
}

export interface QueuedAttachmentDelete {
  attachmentId: string;
  noteId: string;
  createdAt: string;
  attempts: number;
  lastError?: string;
}

export interface SyncCompletedBroadcastMessage {
  type: 'SYNC_COMPLETED';
  sourceId: string;
  cursor: number;
  syncedAt: string;
}

export interface LocalConflictCopy {
  id: string;
  noteId: string;
  body: string;
  capturedAt: string;
  serverVersion: number;
}

export interface ListNotesOptions {
  includeDeleted?: boolean;
}

export interface SyncStorageAdapter {
  readonly dbName?: string;

  getNote(id: string): Promise<Note | null>;
  listNotes(options?: ListNotesOptions): Promise<Note[]>;
  putNote(note: Note): Promise<void>;
  deleteNote(id: string): Promise<void>;

  getAttachment(id: string): Promise<NoteAttachment | null>;
  listAttachments(noteId?: string): Promise<NoteAttachment[]>;
  putAttachment(attachment: NoteAttachment): Promise<void>;
  deleteAttachment(id: string): Promise<void>;

  getOutboxMutation(mutationId: string): Promise<QueuedMutation | null>;
  listOutboxMutations(): Promise<QueuedMutation[]>;
  putOutboxMutation(mutation: QueuedMutation): Promise<void>;
  removeOutboxMutation(mutationId: string): Promise<void>;

  getOutboxAttachment(id: string): Promise<QueuedAttachment | null>;
  listOutboxAttachments(): Promise<QueuedAttachment[]>;
  putOutboxAttachment(attachment: QueuedAttachment): Promise<void>;
  removeOutboxAttachment(id: string): Promise<void>;

  getOutboxAttachmentDelete(attachmentId: string): Promise<QueuedAttachmentDelete | null>;
  listOutboxAttachmentDeletes(): Promise<QueuedAttachmentDelete[]>;
  putOutboxAttachmentDelete(entry: QueuedAttachmentDelete): Promise<void>;
  removeOutboxAttachmentDelete(attachmentId: string): Promise<void>;

  getConflictCopy(id: string): Promise<LocalConflictCopy | null>;
  listConflictCopies(noteId?: string): Promise<LocalConflictCopy[]>;
  putConflictCopy(copy: LocalConflictCopy): Promise<void>;
  deleteConflictCopy(id: string): Promise<void>;

  getCursor(): Promise<number>;
  setCursor(cursor: number): Promise<void>;
  clearAll(): Promise<void>;
}

export interface SyncTransport {
  push(req: SyncPushRequest): Promise<SyncPushResponse>;
  pull(cursor: number): Promise<SyncPullResponse>;
  presignAttachment(input: PresignAttachmentInput): Promise<PresignAttachmentResponse>;
  uploadAttachment(
    url: string,
    data: Blob | ArrayBuffer,
    headers: Record<string, string>,
  ): Promise<void>;
  confirmAttachment(id: string, input: ConfirmAttachmentInput): Promise<NoteAttachment>;
  deleteAttachment?(id: string): Promise<unknown>;
}

export interface SaveNoteLocalInput {
  id?: string;
  userId?: string;
  title?: string | null;
  body: string;
  transcript?: string | null;
  summary?: string | null;
  captureType?: NoteCaptureType;
  aiEnabled?: boolean;
  aiStatus?: NoteAiStatus;
  aiErrorCode?: ApiErrorCode | null;
  conflictCopyBody?: string | null;
  pinned?: boolean;
  archived?: boolean;
  tagSlugs?: string[];
  attachments?: NoteAttachment[];
  version?: number;
  syncSeq?: number;
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string | null;
}

export interface SaveNoteLocalResult {
  note: Note;
  mutation: QueuedMutation;
}

export interface DeleteNoteLocalResult {
  mutation: QueuedMutation;
}

export interface EnqueueMutationInput {
  mutationId?: string;
  entityType: SyncEntityType;
  entityId: string;
  op: SyncOp;
  baseVersion?: number;
  payload?: Record<string, unknown>;
  clientUpdatedAt?: string;
}

export interface EnqueueAttachmentInput {
  id?: string;
  noteId: string;
  kind: AttachmentKind;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationSeconds?: number;
  widthPx?: number;
  heightPx?: number;
  pageCount?: number;
  blob: Blob | ArrayBuffer;
}

export interface CreateSyncEngineOptions {
  storage: SyncStorageAdapter;
  transport: SyncTransport;
  clientId?: string;
  lockName?: string;
  maxOfflineAttachments?: number;
  batchSize?: number;
  syncHintDebounceMs?: number;
  isOnline?: () => boolean;
  now?: () => string;
  generateId?: () => string;
  onConflictCopy?: (copy: LocalConflictCopy) => void;
  onRemoteChange?: (change: SyncPullChange) => void | Promise<void>;
}

export interface SyncEngine {
  readonly storage: SyncStorageAdapter;
  initialize(): Promise<SyncSnapshot>;
  getSnapshot(): SyncSnapshot;
  subscribe(listener: SyncListener): () => void;
  saveNoteLocal(input: SaveNoteLocalInput): Promise<SaveNoteLocalResult>;
  deleteNoteLocal(noteId: string): Promise<DeleteNoteLocalResult>;
  enqueueMutation(input: EnqueueMutationInput): Promise<QueuedMutation>;
  enqueueAttachment(input: EnqueueAttachmentInput): Promise<QueuedAttachment>;
  enqueueAttachmentDelete(noteId: string, attachmentId: string): Promise<void>;
  retryQuotaBlocked(): Promise<SyncSnapshot>;
  retryFailedMutations(): Promise<SyncSnapshot>;
  discardFailedMutations(): Promise<SyncSnapshot>;
  syncNow(): Promise<SyncSnapshot>;
  handleSyncHint(event: SyncHintEvent): void;
  dispose(): void;
}
