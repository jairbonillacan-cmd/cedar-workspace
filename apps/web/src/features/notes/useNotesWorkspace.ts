import type { AttachmentKind, Note, NoteAttachment, NoteCaptureType } from '@cedar/domain';
import { ATTACHMENT_LIMITS, isAllowedMimeType, normalizeTagSlug } from '@cedar/domain/constants';
import type { SupportedLocale } from '@cedar/i18n';
import {
  OfflineAttachmentLimitError,
  type QueuedAttachment,
  type SyncSnapshot,
} from '@cedar/sync-core';
import type { AttachmentCardStatus } from '@cedar/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SYNC_OWNER_STORAGE_KEY, useAuthState } from '../../lib/auth-context';
import { useApiClient, useSyncEngine, useSyncSnapshot } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import type { CompressImageOptions, CompressedImageResult } from './compressImage';
import type { VoiceRecordingResult } from './useVoiceRecorder';

export interface WorkspaceAttachment {
  readonly id: string;
  readonly noteId: string;
  readonly kind: AttachmentKind;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly status: AttachmentCardStatus;
  readonly source: 'queued' | 'uploaded';
  readonly contentUrl?: string;
  readonly durationSeconds: number | null;
  readonly widthPx: number | null;
  readonly heightPx: number | null;
  readonly pageCount: number | null;
  readonly createdAt: string;
}

export interface NoteUpdatePatch {
  readonly title?: string | null;
  readonly body?: string;
  readonly transcript?: string | null;
  readonly aiEnabled?: boolean;
  readonly captureType?: NoteCaptureType;
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly tagSlugs?: readonly string[];
  readonly conflictCopyBody?: string | null;
}

const MAX_TAGS_PER_NOTE = 10;

export function normalizeNoteTagSlugs(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of tags) {
    const slug = normalizeTagSlug(raw);
    if (slug.length === 0 || seen.has(slug)) {
      continue;
    }
    seen.add(slug);
    normalized.push(slug);
    if (normalized.length >= MAX_TAGS_PER_NOTE) {
      break;
    }
  }
  return normalized;
}

export type AttachmentActionErrorCode =
  | 'NOTE_NOT_FOUND'
  | 'IMAGE_LIMIT_EXCEEDED'
  | 'PDF_LIMIT_EXCEEDED'
  | 'INVALID_PDF'
  | 'INVALID_IMAGE'
  | 'IMAGE_SIZE_EXCEEDED'
  | 'INVALID_AUDIO'
  | 'OFFLINE_ATTACHMENT_LIMIT_EXCEEDED'
  | 'COMPRESSION_FAILED'
  | 'UNKNOWN_ERROR';

export interface AttachmentActionResult {
  readonly ok: boolean;
  readonly addedCount: number;
  readonly queuedOffline: boolean;
  readonly attachmentIds: readonly string[];
  readonly errorCode?: AttachmentActionErrorCode;
  readonly errorMessage?: string;
}

export interface UseNotesWorkspaceOptions {
  readonly defaultAiEnabled?: boolean;
  readonly saveDebounceMs?: number;
  readonly locale?: SupportedLocale;
  readonly compressImage?: (
    file: File,
    options?: CompressImageOptions,
  ) => Promise<CompressedImageResult>;
}

export interface CreateNoteOptions {
  readonly title?: string | null;
  readonly body?: string;
  readonly aiEnabled?: boolean;
}

export interface UseNotesWorkspaceResult {
  readonly notes: readonly Note[];
  readonly deletedNotes: readonly Note[];
  readonly selectedNoteId: string | null;
  readonly selectedNote: Note | null;
  readonly attachmentsByNoteId: Readonly<Record<string, readonly WorkspaceAttachment[]>>;
  readonly selectedAttachments: readonly WorkspaceAttachment[];
  readonly syncSnapshot: SyncSnapshot;
  readonly isInitialLoading: boolean;
  readonly isOnline: boolean;
  readonly isNoteSaving: (noteId: string) => boolean;
  readonly selectNote: (noteId: string | null) => void;
  readonly createNote: (options?: CreateNoteOptions) => Note;
  readonly updateNote: (
    noteId: string,
    patch: NoteUpdatePatch,
    options?: { readonly immediate?: boolean },
  ) => void;
  readonly flushNoteSave: (noteId?: string) => Promise<void>;
  readonly deleteNote: (noteId: string) => Promise<Note | null>;
  readonly restoreNote: (note: Note) => Promise<Note>;
  readonly attachVoice: (
    noteId: string,
    recording: VoiceRecordingResult,
  ) => Promise<AttachmentActionResult>;
  readonly attachImages: (
    noteId: string,
    files: readonly File[] | FileList,
  ) => Promise<AttachmentActionResult>;
  readonly attachPdf: (noteId: string, file: File) => Promise<AttachmentActionResult>;
  readonly removeAttachment: (noteId: string, attachmentId: string) => Promise<void>;
  readonly refreshFromStorage: () => Promise<void>;
  readonly syncNow: () => Promise<SyncSnapshot>;
  readonly retryQuotaBlocked: () => Promise<SyncSnapshot>;
}

const DEFAULT_SAVE_DEBOUNCE_MS = 160;
const CACHED_AUTH_USER_STORAGE_KEY = 'cedar-cached-auth-user-v1';

function readCachedMatchingSyncOwnerId(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    const storedOwner = window.localStorage.getItem(SYNC_OWNER_STORAGE_KEY)?.trim() ?? '';
    if (storedOwner.length === 0) {
      return null;
    }
    const rawUser = window.localStorage.getItem(CACHED_AUTH_USER_STORAGE_KEY);
    if (!rawUser) {
      return null;
    }
    const parsed = JSON.parse(rawUser) as { readonly id?: unknown };
    return typeof parsed?.id === 'string' && parsed.id === storedOwner ? storedOwner : null;
  } catch {
    return null;
  }
}

function generateLocalId(): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID();
  }
  return `note-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function checkNavigatorOnline(): boolean {
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
}

function isOfflineAttachmentLimitError(error: unknown): error is OfflineAttachmentLimitError {
  return (
    error instanceof OfflineAttachmentLimitError ||
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'OFFLINE_ATTACHMENT_LIMIT_EXCEEDED')
  );
}

async function blobToTransferableData(blob: Blob): Promise<Blob | ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    try {
      return await blob.arrayBuffer();
    } catch {
      // Fall back to FileReader or raw Blob.
    }
  }

  if (typeof FileReader !== 'undefined') {
    try {
      return await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (reader.result instanceof ArrayBuffer) {
            resolve(reader.result);
          } else {
            resolve(new ArrayBuffer(0));
          }
        };
        reader.onerror = () => reject(reader.error ?? new Error('Failed to read file bytes'));
        reader.readAsArrayBuffer(blob);
      });
    } catch {
      // Fall back to raw Blob.
    }
  }

  return blob;
}

function mapUploadedStatus(status: NoteAttachment['uploadStatus']): AttachmentCardStatus {
  switch (status) {
    case 'pending':
      return 'pending';
    case 'uploaded':
      return 'uploaded';
    case 'processed':
      return 'processed';
    case 'failed':
      return 'failed';
  }
}

function mapQueuedStatus(status: QueuedAttachment['status']): AttachmentCardStatus {
  switch (status) {
    case 'pending':
      return 'pending';
    case 'uploading':
      return 'uploading';
    case 'failed':
      return 'failed';
    case 'quota_blocked':
      return 'quota_blocked';
  }
}

export function resolveNoteCaptureType(
  attachments: readonly Pick<WorkspaceAttachment, 'kind'>[],
): NoteCaptureType {
  if (attachments.length === 0) {
    return 'text';
  }

  const kinds = new Set<AttachmentKind>();
  for (const attachment of attachments) {
    kinds.add(attachment.kind);
  }

  if (kinds.size > 1) {
    return 'mixed';
  }
  if (kinds.has('audio')) {
    return 'voice';
  }
  if (kinds.has('image')) {
    return 'image';
  }
  return 'pdf';
}

function sortNotesDescending(items: readonly Note[]): Note[] {
  return [...items].sort((a, b) => {
    const pinnedDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinnedDiff !== 0) {
      return pinnedDiff;
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function sortDeletedNotesDescending(items: readonly Note[]): Note[] {
  return [...items].sort((a, b) =>
    (b.deletedAt ?? b.updatedAt).localeCompare(a.deletedAt ?? a.updatedAt),
  );
}

function ensurePreviewBlob(data: Blob | ArrayBuffer, mimeType: string): Blob {
  if (data instanceof Blob) {
    return data.type === mimeType ? data : new Blob([data], { type: mimeType });
  }
  return new Blob([data], { type: mimeType });
}

export function useNotesWorkspace(options: UseNotesWorkspaceOptions = {}): UseNotesWorkspaceResult {
  const defaultAiEnabled = options.defaultAiEnabled ?? false;
  const saveDebounceMs = Math.max(
    0,
    Math.floor(options.saveDebounceMs ?? DEFAULT_SAVE_DEBOUNCE_MS),
  );
  const customCompressImage = options.compressImage;

  const syncEngine = useSyncEngine();
  const apiClient = useApiClient();
  const syncSnapshot = useSyncSnapshot();
  const auth = useAuthState();
  const { locale: contextLocale } = useI18n();
  const locale = options.locale ?? contextLocale;

  const cachedMatchingOwnerId = auth.status === 'loading' ? readCachedMatchingSyncOwnerId() : null;

  const [notes, setNotes] = useState<Note[]>([]);
  const [deletedNotes, setDeletedNotes] = useState<Note[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [attachmentsByNoteId, setAttachmentsByNoteId] = useState<
    Record<string, readonly WorkspaceAttachment[]>
  >({});
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [savingNoteIds, setSavingNoteIds] = useState<ReadonlySet<string>>(() => new Set());
  const [browserOnline, setBrowserOnline] = useState<boolean>(() => checkNavigatorOnline());

  const mountedRef = useRef(true);
  const notesRef = useRef<Note[]>([]);
  notesRef.current = notes;
  const deletedNotesRef = useRef<Note[]>([]);
  deletedNotesRef.current = deletedNotes;
  const attachmentsByNoteRef = useRef<Record<string, readonly WorkspaceAttachment[]>>({});
  attachmentsByNoteRef.current = attachmentsByNoteId;

  const dirtyDraftsRef = useRef<Map<string, Note>>(new Map());
  const dirtyRevisionsRef = useRef<Map<string, number>>(new Map());
  const revisionCounterRef = useRef(0);
  const debounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const objectUrlMapRef = useRef<Map<string, string>>(new Map());
  const hasTriggeredInitialAuthSyncRef = useRef(false);
  const lastSyncRefreshKeyRef = useRef<string | null>(null);
  const prevAuthUserIdRef = useRef<string | null>(cachedMatchingOwnerId);

  const isOnline = browserOnline && syncSnapshot.state !== 'offline';
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;
  const isAuthenticatedRef = useRef(auth.isAuthenticated);
  isAuthenticatedRef.current = auth.isAuthenticated;
  const effectiveUserId = auth.user?.id ?? cachedMatchingOwnerId ?? 'local';
  const userIdRef = useRef(effectiveUserId);
  userIdRef.current = effectiveUserId;

  const markNoteSaving = useCallback((noteId: string, saving: boolean) => {
    if (!mountedRef.current) {
      return;
    }
    setSavingNoteIds((prev) => {
      const has = prev.has(noteId);
      if (saving === has) {
        return prev;
      }
      const next = new Set(prev);
      if (saving) {
        next.add(noteId);
      } else {
        next.delete(noteId);
      }
      return next;
    });
  }, []);

  const syncObjectUrls = useCallback(
    (queuedItems: readonly QueuedAttachment[]): Map<string, string> => {
      const activeIds = new Set<string>();
      const map = objectUrlMapRef.current;
      const canCreateUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
      const canRevokeUrl = typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function';

      for (const item of queuedItems) {
        activeIds.add(item.id);
        if (!map.has(item.id) && canCreateUrl) {
          try {
            const blob = ensurePreviewBlob(item.blob, item.mimeType);
            map.set(item.id, URL.createObjectURL(blob));
          } catch {
            // Ignore preview URL generation errors in restricted environments.
          }
        }
      }

      for (const [id, url] of map.entries()) {
        if (!activeIds.has(id)) {
          if (canRevokeUrl) {
            try {
              URL.revokeObjectURL(url);
            } catch {
              // Ignore revoke failures.
            }
          }
          map.delete(id);
        }
      }

      return map;
    },
    [],
  );

  const refreshFromStorage = useCallback(async (): Promise<void> => {
    const [storedNotes, uploadedAttachments, queuedAttachments] = await Promise.all([
      syncEngine.storage.listNotes({ includeDeleted: true }),
      syncEngine.storage.listAttachments(),
      syncEngine.storage.listOutboxAttachments(),
    ]);

    if (!mountedRef.current) {
      return;
    }

    const previewUrlMap = syncObjectUrls(queuedAttachments);

    // Merge stored notes with any still-unflushed local drafts so active typing is preserved.
    const mergedById = new Map<string, Note>();
    const deletedById = new Map<string, Note>();
    for (const note of storedNotes) {
      if (note.deletedAt === null) {
        mergedById.set(note.id, note);
      } else {
        deletedById.set(note.id, note);
      }
    }
    for (const [draftId, draftNote] of dirtyDraftsRef.current.entries()) {
      if (draftNote.deletedAt === null) {
        deletedById.delete(draftId);
        const stored = mergedById.get(draftId);
        mergedById.set(draftId, {
          ...(stored ?? draftNote),
          title: draftNote.title,
          body: draftNote.body,
          transcript: draftNote.transcript,
          aiEnabled: draftNote.aiEnabled,
          aiStatus: draftNote.aiStatus,
          captureType: draftNote.captureType,
          pinned: draftNote.pinned,
          archived: draftNote.archived,
          ...(draftNote.tagSlugs !== undefined ? { tagSlugs: draftNote.tagSlugs } : {}),
          conflictCopyBody: draftNote.conflictCopyBody,
          updatedAt: draftNote.updatedAt,
        });
      }
    }

    const sortedNotes = sortNotesDescending(Array.from(mergedById.values()));
    const sortedDeletedNotes = sortDeletedNotesDescending(Array.from(deletedById.values()));

    // Build unified attachments per note (uploaded + embedded note.attachments + queued offline).
    const grouped: Record<string, WorkspaceAttachment[]> = {};
    const seenByNote = new Map<string, Set<string>>();

    const pushAttachment = (noteId: string, item: WorkspaceAttachment) => {
      let seen = seenByNote.get(noteId);
      if (!seen) {
        seen = new Set<string>();
        seenByNote.set(noteId, seen);
      }
      if (seen.has(item.id)) {
        return;
      }
      seen.add(item.id);
      const list = grouped[noteId] ?? [];
      list.push(item);
      grouped[noteId] = list;
    };

    for (const att of uploadedAttachments) {
      pushAttachment(att.noteId, {
        id: att.id,
        noteId: att.noteId,
        kind: att.kind,
        fileName: att.fileName,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        status: mapUploadedStatus(att.uploadStatus),
        source: 'uploaded',
        contentUrl: apiClient.attachments.getContentUrl(att.id),
        durationSeconds: att.durationSeconds,
        widthPx: att.widthPx,
        heightPx: att.heightPx,
        pageCount: att.pageCount,
        createdAt: att.createdAt,
      });
    }

    for (const note of sortedNotes) {
      if (!note.attachments) {
        continue;
      }
      for (const att of note.attachments) {
        pushAttachment(note.id, {
          id: att.id,
          noteId: note.id,
          kind: att.kind,
          fileName: att.fileName,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          status: mapUploadedStatus(att.uploadStatus),
          source: 'uploaded',
          contentUrl: apiClient.attachments.getContentUrl(att.id),
          durationSeconds: att.durationSeconds,
          widthPx: att.widthPx,
          heightPx: att.heightPx,
          pageCount: att.pageCount,
          createdAt: att.createdAt,
        });
      }
    }

    for (const queued of queuedAttachments) {
      pushAttachment(queued.noteId, {
        id: queued.id,
        noteId: queued.noteId,
        kind: queued.kind,
        fileName: queued.fileName,
        mimeType: queued.mimeType,
        sizeBytes: queued.sizeBytes,
        status: mapQueuedStatus(queued.status),
        source: 'queued',
        contentUrl: previewUrlMap.get(queued.id),
        durationSeconds: queued.durationSeconds ?? null,
        widthPx: queued.widthPx ?? null,
        heightPx: queued.heightPx ?? null,
        pageCount: queued.pageCount ?? null,
        createdAt: queued.enqueuedAt,
      });
    }

    notesRef.current = sortedNotes;
    deletedNotesRef.current = sortedDeletedNotes;
    attachmentsByNoteRef.current = grouped;
    setNotes(sortedNotes);
    setDeletedNotes(sortedDeletedNotes);
    setAttachmentsByNoteId(grouped);
    setIsInitialLoading(false);

    setSelectedNoteId((current) => {
      if (current !== null && sortedNotes.some((n) => n.id === current)) {
        return current;
      }
      return sortedNotes[0]?.id ?? null;
    });
  }, [apiClient, syncEngine, syncObjectUrls]);

  const enqueueWrite = useCallback(<T>(task: () => Promise<T>): Promise<T> => {
    const run = writeQueueRef.current.then(task, task);
    writeQueueRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }, []);

  const triggerBackgroundSync = useCallback(() => {
    if (!isAuthenticatedRef.current || !checkNavigatorOnline()) {
      return;
    }
    void syncEngine.syncNow().catch(() => undefined);
  }, [syncEngine]);

  const persistNoteById = useCallback(
    async (noteId: string): Promise<void> => {
      const pendingTimer = debounceTimersRef.current.get(noteId);
      if (pendingTimer !== undefined) {
        clearTimeout(pendingTimer);
        debounceTimersRef.current.delete(noteId);
      }

      const draft = dirtyDraftsRef.current.get(noteId);
      if (!draft) {
        markNoteSaving(noteId, false);
        return;
      }

      const snapshotToPersist = { ...draft };
      const snapshotRevision = dirtyRevisionsRef.current.get(noteId) ?? 0;

      await enqueueWrite(async () => {
        try {
          await syncEngine.saveNoteLocal({
            id: snapshotToPersist.id,
            userId: snapshotToPersist.userId,
            title: snapshotToPersist.title,
            body: snapshotToPersist.body,
            transcript: snapshotToPersist.transcript,
            summary: snapshotToPersist.summary,
            captureType: snapshotToPersist.captureType,
            aiEnabled: snapshotToPersist.aiEnabled,
            aiStatus: snapshotToPersist.aiStatus,
            aiErrorCode: snapshotToPersist.aiErrorCode,
            conflictCopyBody: snapshotToPersist.conflictCopyBody,
            pinned: snapshotToPersist.pinned,
            archived: snapshotToPersist.archived,
            ...(snapshotToPersist.tagSlugs !== undefined
              ? { tagSlugs: snapshotToPersist.tagSlugs }
              : {}),
            ...(snapshotToPersist.attachments !== undefined
              ? { attachments: snapshotToPersist.attachments }
              : {}),
            version: snapshotToPersist.version,
            syncSeq: snapshotToPersist.syncSeq,
            createdAt: snapshotToPersist.createdAt,
            updatedAt: snapshotToPersist.updatedAt,
            deletedAt: null,
          });

          if (dirtyRevisionsRef.current.get(noteId) === snapshotRevision) {
            dirtyDraftsRef.current.delete(noteId);
            dirtyRevisionsRef.current.delete(noteId);
            markNoteSaving(noteId, false);
          }

          triggerBackgroundSync();
        } catch {
          markNoteSaving(noteId, false);
        }
      });
    },
    [enqueueWrite, markNoteSaving, syncEngine, triggerBackgroundSync],
  );

  const flushNoteSave = useCallback(
    async (noteId?: string): Promise<void> => {
      if (noteId !== undefined) {
        await persistNoteById(noteId);
        return;
      }
      const ids = Array.from(dirtyDraftsRef.current.keys());
      await Promise.all(ids.map((id) => persistNoteById(id)));
    },
    [persistNoteById],
  );

  const selectNote = useCallback(
    (noteId: string | null) => {
      void flushNoteSave();
      setSelectedNoteId(noteId);
    },
    [flushNoteSave],
  );

  const createNote = useCallback(
    (createOptions?: CreateNoteOptions): Note => {
      void flushNoteSave();
      const now = new Date().toISOString();
      const aiEnabled = createOptions?.aiEnabled ?? defaultAiEnabled;
      const newNote: Note = {
        id: generateLocalId(),
        userId: userIdRef.current,
        title: createOptions?.title ?? null,
        body: createOptions?.body ?? '',
        transcript: null,
        summary: null,
        captureType: 'text',
        aiEnabled,
        aiStatus: aiEnabled ? 'queued' : 'none',
        aiErrorCode: null,
        conflictCopyBody: null,
        pinned: false,
        archived: false,
        version: 0,
        syncSeq: 0,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };

      const nextNotes = sortNotesDescending([newNote, ...notesRef.current]);
      notesRef.current = nextNotes;
      revisionCounterRef.current += 1;
      dirtyDraftsRef.current.set(newNote.id, newNote);
      dirtyRevisionsRef.current.set(newNote.id, revisionCounterRef.current);
      setNotes(nextNotes);
      setSelectedNoteId(newNote.id);
      markNoteSaving(newNote.id, true);

      void persistNoteById(newNote.id);

      return newNote;
    },
    [defaultAiEnabled, flushNoteSave, markNoteSaving, persistNoteById],
  );

  const updateNote = useCallback(
    (noteId: string, patch: NoteUpdatePatch, updateOptions?: { readonly immediate?: boolean }) => {
      const existing =
        dirtyDraftsRef.current.get(noteId) ?? notesRef.current.find((item) => item.id === noteId);
      if (!existing) {
        return;
      }

      const now = new Date().toISOString();
      const nextAiEnabled = patch.aiEnabled ?? existing.aiEnabled;
      let nextAiStatus = existing.aiStatus;
      if (patch.aiEnabled !== undefined && existing.aiStatus !== 'quota_blocked') {
        if (patch.aiEnabled && existing.aiStatus === 'none') {
          nextAiStatus = 'queued';
        } else if (
          !patch.aiEnabled &&
          (existing.aiStatus === 'queued' || existing.aiStatus === 'ready')
        ) {
          nextAiStatus = 'none';
        }
      }

      const nextTagSlugs =
        patch.tagSlugs !== undefined ? normalizeNoteTagSlugs(patch.tagSlugs) : existing.tagSlugs;

      const updatedNote: Note = {
        ...existing,
        title: patch.title !== undefined ? patch.title : existing.title,
        body: patch.body !== undefined ? patch.body : existing.body,
        transcript: patch.transcript !== undefined ? patch.transcript : existing.transcript,
        aiEnabled: nextAiEnabled,
        aiStatus: nextAiStatus,
        captureType: patch.captureType ?? existing.captureType,
        pinned: patch.pinned ?? existing.pinned,
        archived: patch.archived ?? existing.archived,
        ...(nextTagSlugs !== undefined ? { tagSlugs: nextTagSlugs } : {}),
        conflictCopyBody:
          patch.conflictCopyBody !== undefined ? patch.conflictCopyBody : existing.conflictCopyBody,
        updatedAt: now,
      };

      revisionCounterRef.current += 1;
      dirtyDraftsRef.current.set(noteId, updatedNote);
      dirtyRevisionsRef.current.set(noteId, revisionCounterRef.current);
      const nextNotes = sortNotesDescending(
        notesRef.current.map((item) => (item.id === noteId ? updatedNote : item)),
      );
      notesRef.current = nextNotes;
      setNotes(nextNotes);
      markNoteSaving(noteId, true);

      const existingTimer = debounceTimersRef.current.get(noteId);
      if (existingTimer !== undefined) {
        clearTimeout(existingTimer);
        debounceTimersRef.current.delete(noteId);
      }

      if (updateOptions?.immediate || saveDebounceMs === 0) {
        void persistNoteById(noteId);
      } else {
        const timer = setTimeout(() => {
          debounceTimersRef.current.delete(noteId);
          void persistNoteById(noteId);
        }, saveDebounceMs);
        debounceTimersRef.current.set(noteId, timer);
      }
    },
    [markNoteSaving, persistNoteById, saveDebounceMs],
  );

  const deleteNote = useCallback(
    async (noteId: string): Promise<Note | null> => {
      const existingTimer = debounceTimersRef.current.get(noteId);
      if (existingTimer !== undefined) {
        clearTimeout(existingTimer);
        debounceTimersRef.current.delete(noteId);
      }

      const targetNote =
        dirtyDraftsRef.current.get(noteId) ??
        notesRef.current.find((item) => item.id === noteId) ??
        null;
      dirtyDraftsRef.current.delete(noteId);
      dirtyRevisionsRef.current.delete(noteId);
      markNoteSaving(noteId, false);

      if (!targetNote) {
        return null;
      }

      const deletedAt = new Date().toISOString();
      const deletedSnapshot: Note = {
        ...targetNote,
        updatedAt: deletedAt,
        deletedAt,
      };
      const remaining = notesRef.current.filter((item) => item.id !== noteId);
      const nextDeleted = sortDeletedNotesDescending([
        deletedSnapshot,
        ...deletedNotesRef.current.filter((item) => item.id !== noteId),
      ]);
      notesRef.current = remaining;
      deletedNotesRef.current = nextDeleted;
      setNotes(remaining);
      setDeletedNotes(nextDeleted);
      setSelectedNoteId((current) => (current === noteId ? (remaining[0]?.id ?? null) : current));

      await enqueueWrite(async () => {
        await syncEngine.deleteNoteLocal(noteId);
      });
      triggerBackgroundSync();

      return targetNote;
    },
    [enqueueWrite, markNoteSaving, syncEngine, triggerBackgroundSync],
  );

  const restoreNote = useCallback(
    async (note: Note): Promise<Note> => {
      const restored: Note = {
        ...note,
        updatedAt: new Date().toISOString(),
        deletedAt: null,
      };

      const nextNotes = sortNotesDescending([
        restored,
        ...notesRef.current.filter((item) => item.id !== restored.id),
      ]);
      const nextDeleted = deletedNotesRef.current.filter((item) => item.id !== restored.id);
      notesRef.current = nextNotes;
      deletedNotesRef.current = nextDeleted;
      setNotes(nextNotes);
      setDeletedNotes(nextDeleted);
      setSelectedNoteId(restored.id);

      await enqueueWrite(async () => {
        // Cancel unpushed local delete mutation for the same note if still queued.
        const outbox = await syncEngine.storage.listOutboxMutations();
        for (const mutation of outbox) {
          if (
            mutation.entityType === 'note' &&
            mutation.entityId === restored.id &&
            mutation.op === 'delete'
          ) {
            await syncEngine.storage.removeOutboxMutation(mutation.mutationId);
          }
        }

        await syncEngine.saveNoteLocal({
          id: restored.id,
          userId: restored.userId,
          title: restored.title,
          body: restored.body,
          transcript: restored.transcript,
          summary: restored.summary,
          captureType: restored.captureType,
          aiEnabled: restored.aiEnabled,
          aiStatus: restored.aiStatus,
          aiErrorCode: restored.aiErrorCode,
          conflictCopyBody: restored.conflictCopyBody,
          pinned: restored.pinned,
          archived: restored.archived,
          ...(restored.tagSlugs !== undefined ? { tagSlugs: restored.tagSlugs } : {}),
          ...(restored.attachments !== undefined ? { attachments: restored.attachments } : {}),
          version: restored.version,
          syncSeq: restored.syncSeq,
          createdAt: restored.createdAt,
          updatedAt: restored.updatedAt,
          deletedAt: null,
        });
      });

      await refreshFromStorage();
      triggerBackgroundSync();
      return restored;
    },
    [enqueueWrite, refreshFromStorage, syncEngine, triggerBackgroundSync],
  );

  const syncCaptureTypeForNote = useCallback(
    async (noteId: string): Promise<void> => {
      const [uploaded, queued] = await Promise.all([
        syncEngine.storage.listAttachments(noteId),
        syncEngine.storage.listOutboxAttachments(),
      ]);
      const noteQueued = queued.filter((item) => item.noteId === noteId);
      const allKinds: Array<{ kind: AttachmentKind }> = [
        ...uploaded.map((item) => ({ kind: item.kind })),
        ...noteQueued.map((item) => ({ kind: item.kind })),
      ];
      const nextCaptureType = resolveNoteCaptureType(allKinds);
      const current = notesRef.current.find((item) => item.id === noteId);
      if (current && current.captureType !== nextCaptureType) {
        updateNote(noteId, { captureType: nextCaptureType }, { immediate: true });
      }
    },
    [syncEngine, updateNote],
  );

  const attachVoice = useCallback(
    async (noteId: string, recording: VoiceRecordingResult): Promise<AttachmentActionResult> => {
      const note = notesRef.current.find((item) => item.id === noteId);
      if (!note) {
        return {
          ok: false,
          addedCount: 0,
          queuedOffline: false,
          attachmentIds: [],
          errorCode: 'NOTE_NOT_FOUND',
        };
      }

      if (
        recording.blob.size <= 0 ||
        recording.blob.size > ATTACHMENT_LIMITS.MAX_AUDIO_BYTES ||
        !isAllowedMimeType('audio', recording.mimeType)
      ) {
        return {
          ok: false,
          addedCount: 0,
          queuedOffline: false,
          attachmentIds: [],
          errorCode: 'INVALID_AUDIO',
          errorMessage:
            locale === 'en'
              ? 'The recorded audio is invalid or exceeds the allowed limit'
              : 'El audio grabado no es válido o supera el límite permitido',
        };
      }

      await flushNoteSave(noteId);

      const safeDuration = Math.min(
        ATTACHMENT_LIMITS.MAX_VOICE_SECONDS,
        Math.max(1, Math.round(recording.durationSeconds)),
      );

      try {
        const data = await blobToTransferableData(recording.blob);
        const queued = await syncEngine.enqueueAttachment({
          noteId,
          kind: 'audio',
          fileName: recording.fileName,
          mimeType: recording.mimeType,
          sizeBytes: recording.blob.size,
          durationSeconds: safeDuration,
          blob: data,
        });

        await refreshFromStorage();
        await syncCaptureTypeForNote(noteId);
        const online = checkNavigatorOnline();
        triggerBackgroundSync();

        return {
          ok: true,
          addedCount: 1,
          queuedOffline: !online,
          attachmentIds: [queued.id],
        };
      } catch (error) {
        if (isOfflineAttachmentLimitError(error)) {
          return {
            ok: false,
            addedCount: 0,
            queuedOffline: true,
            attachmentIds: [],
            errorCode: 'OFFLINE_ATTACHMENT_LIMIT_EXCEEDED',
            errorMessage: error.message,
          };
        }

        return {
          ok: false,
          addedCount: 0,
          queuedOffline: !checkNavigatorOnline(),
          attachmentIds: [],
          errorCode: 'UNKNOWN_ERROR',
          errorMessage:
            error instanceof Error
              ? error.message
              : locale === 'en'
                ? 'Unable to attach voice recording'
                : 'No se pudo adjuntar la grabación de voz',
        };
      }
    },
    [
      flushNoteSave,
      locale,
      refreshFromStorage,
      syncCaptureTypeForNote,
      syncEngine,
      triggerBackgroundSync,
    ],
  );

  const attachImages = useCallback(
    async (noteId: string, files: readonly File[] | FileList): Promise<AttachmentActionResult> => {
      const note = notesRef.current.find((item) => item.id === noteId);
      if (!note) {
        return {
          ok: false,
          addedCount: 0,
          queuedOffline: false,
          attachmentIds: [],
          errorCode: 'NOTE_NOT_FOUND',
        };
      }

      const incoming = Array.from(files);
      if (incoming.length === 0) {
        return { ok: true, addedCount: 0, queuedOffline: false, attachmentIds: [] };
      }

      const currentAttachments = attachmentsByNoteRef.current[noteId] ?? [];
      const existingImageCount = currentAttachments.filter((att) => att.kind === 'image').length;

      if (existingImageCount + incoming.length > ATTACHMENT_LIMITS.MAX_IMAGES_PER_NOTE) {
        return {
          ok: false,
          addedCount: 0,
          queuedOffline: false,
          attachmentIds: [],
          errorCode: 'IMAGE_LIMIT_EXCEEDED',
        };
      }

      await flushNoteSave(noteId);

      const compressModule = customCompressImage ? null : await import('./compressImage');
      const runCompress = customCompressImage ?? compressModule?.compressImageFile;
      if (!runCompress) {
        return {
          ok: false,
          addedCount: 0,
          queuedOffline: !checkNavigatorOnline(),
          attachmentIds: [],
          errorCode: 'COMPRESSION_FAILED',
        };
      }

      const addedIds: string[] = [];
      for (const file of incoming) {
        let compressed: CompressedImageResult;
        try {
          compressed = await runCompress(file);
        } catch (error) {
          const isCompressionError =
            (compressModule !== null && error instanceof compressModule.ImageCompressionError) ||
            (typeof error === 'object' &&
              error !== null &&
              'name' in error &&
              (error as { name?: unknown }).name === 'ImageCompressionError' &&
              'code' in error);
          if (isCompressionError) {
            const compressionCode = (error as { code?: string; message?: string }).code;
            const errorCode: AttachmentActionErrorCode =
              compressionCode === 'UNSUPPORTED_MIME'
                ? 'INVALID_IMAGE'
                : compressionCode === 'SIZE_EXCEEDED'
                  ? 'IMAGE_SIZE_EXCEEDED'
                  : 'COMPRESSION_FAILED';
            if (addedIds.length > 0) {
              await refreshFromStorage();
              await syncCaptureTypeForNote(noteId);
            }
            return {
              ok: false,
              addedCount: addedIds.length,
              queuedOffline: !checkNavigatorOnline(),
              attachmentIds: addedIds,
              errorCode,
              errorMessage: error instanceof Error ? error.message : undefined,
            };
          }
          return {
            ok: false,
            addedCount: addedIds.length,
            queuedOffline: !checkNavigatorOnline(),
            attachmentIds: addedIds,
            errorCode: 'COMPRESSION_FAILED',
          };
        }

        try {
          const data = await blobToTransferableData(compressed.blob);
          const queued = await syncEngine.enqueueAttachment({
            noteId,
            kind: 'image',
            fileName: compressed.fileName,
            mimeType: compressed.mimeType,
            sizeBytes: compressed.sizeBytes,
            widthPx: compressed.width,
            heightPx: compressed.height,
            blob: data,
          });
          addedIds.push(queued.id);
        } catch (error) {
          if (addedIds.length > 0) {
            await refreshFromStorage();
            await syncCaptureTypeForNote(noteId);
          }
          if (isOfflineAttachmentLimitError(error)) {
            return {
              ok: false,
              addedCount: addedIds.length,
              queuedOffline: true,
              attachmentIds: addedIds,
              errorCode: 'OFFLINE_ATTACHMENT_LIMIT_EXCEEDED',
              errorMessage: error.message,
            };
          }
          return {
            ok: false,
            addedCount: addedIds.length,
            queuedOffline: !checkNavigatorOnline(),
            attachmentIds: addedIds,
            errorCode: 'UNKNOWN_ERROR',
          };
        }
      }

      await refreshFromStorage();
      await syncCaptureTypeForNote(noteId);
      const online = checkNavigatorOnline();
      triggerBackgroundSync();

      return {
        ok: true,
        addedCount: addedIds.length,
        queuedOffline: !online,
        attachmentIds: addedIds,
      };
    },
    [
      customCompressImage,
      flushNoteSave,
      refreshFromStorage,
      syncCaptureTypeForNote,
      syncEngine,
      triggerBackgroundSync,
    ],
  );

  const attachPdf = useCallback(
    async (noteId: string, file: File): Promise<AttachmentActionResult> => {
      const note = notesRef.current.find((item) => item.id === noteId);
      if (!note) {
        return {
          ok: false,
          addedCount: 0,
          queuedOffline: false,
          attachmentIds: [],
          errorCode: 'NOTE_NOT_FOUND',
        };
      }

      const currentAttachments = attachmentsByNoteRef.current[noteId] ?? [];
      const existingPdfCount = currentAttachments.filter((att) => att.kind === 'pdf').length;
      if (existingPdfCount >= ATTACHMENT_LIMITS.MAX_PDFS_PER_NOTE) {
        return {
          ok: false,
          addedCount: 0,
          queuedOffline: false,
          attachmentIds: [],
          errorCode: 'PDF_LIMIT_EXCEEDED',
        };
      }

      const isPdfMime = isAllowedMimeType('pdf', file.type);
      const withinSize = file.size > 0 && file.size <= ATTACHMENT_LIMITS.MAX_PDF_BYTES;
      if (!isPdfMime || !withinSize) {
        return {
          ok: false,
          addedCount: 0,
          queuedOffline: false,
          attachmentIds: [],
          errorCode: 'INVALID_PDF',
        };
      }

      await flushNoteSave(noteId);

      try {
        const data = await blobToTransferableData(file);
        const queued = await syncEngine.enqueueAttachment({
          noteId,
          kind: 'pdf',
          fileName: file.name.trim() || (locale === 'en' ? 'document.pdf' : 'documento.pdf'),
          mimeType: 'application/pdf',
          sizeBytes: file.size,
          blob: data,
        });

        await refreshFromStorage();
        await syncCaptureTypeForNote(noteId);
        const online = checkNavigatorOnline();
        triggerBackgroundSync();

        return {
          ok: true,
          addedCount: 1,
          queuedOffline: !online,
          attachmentIds: [queued.id],
        };
      } catch (error) {
        if (isOfflineAttachmentLimitError(error)) {
          return {
            ok: false,
            addedCount: 0,
            queuedOffline: true,
            attachmentIds: [],
            errorCode: 'OFFLINE_ATTACHMENT_LIMIT_EXCEEDED',
            errorMessage: error.message,
          };
        }
        return {
          ok: false,
          addedCount: 0,
          queuedOffline: !checkNavigatorOnline(),
          attachmentIds: [],
          errorCode: 'UNKNOWN_ERROR',
        };
      }
    },
    [
      flushNoteSave,
      locale,
      refreshFromStorage,
      syncCaptureTypeForNote,
      syncEngine,
      triggerBackgroundSync,
    ],
  );

  const removeAttachment = useCallback(
    async (noteId: string, attachmentId: string): Promise<void> => {
      if (isAuthenticatedRef.current && typeof syncEngine.enqueueAttachmentDelete === 'function') {
        await syncEngine.enqueueAttachmentDelete(noteId, attachmentId);
      } else {
        const queued = await syncEngine.storage.getOutboxAttachment(attachmentId);
        if (queued !== null) {
          await syncEngine.storage.removeOutboxAttachment(attachmentId);
          await syncEngine.initialize();
        } else {
          await syncEngine.storage.deleteAttachment(attachmentId);
          const existingNote = await syncEngine.storage.getNote(noteId);
          if (existingNote?.attachments) {
            await syncEngine.storage.putNote({
              ...existingNote,
              attachments: existingNote.attachments.filter((item) => item.id !== attachmentId),
            });
          }
          if (isAuthenticatedRef.current && checkNavigatorOnline()) {
            void apiClient.attachments.remove(attachmentId).catch(() => undefined);
          }
        }
      }

      await refreshFromStorage();
      await syncCaptureTypeForNote(noteId);
    },
    [apiClient, refreshFromStorage, syncCaptureTypeForNote, syncEngine],
  );

  const syncNow = useCallback(async (): Promise<SyncSnapshot> => {
    await flushNoteSave();
    const next = await syncEngine.syncNow();
    await refreshFromStorage();
    return next;
  }, [flushNoteSave, refreshFromStorage, syncEngine]);

  const retryQuotaBlocked = useCallback(async (): Promise<SyncSnapshot> => {
    const next = await syncEngine.retryQuotaBlocked();
    await refreshFromStorage();
    return next;
  }, [refreshFromStorage, syncEngine]);

  // Clear in-memory drafts when switching accounts or transitioning out of an authenticated user
  useEffect(() => {
    if (auth.status === 'loading') {
      return;
    }
    const nextUserId = auth.user?.id ?? null;
    if (prevAuthUserIdRef.current !== null && prevAuthUserIdRef.current !== nextUserId) {
      for (const timer of debounceTimersRef.current.values()) {
        clearTimeout(timer);
      }
      debounceTimersRef.current.clear();
      dirtyDraftsRef.current.clear();
      dirtyRevisionsRef.current.clear();
      setSavingNoteIds(new Set());
    }
    prevAuthUserIdRef.current = nextUserId;
  }, [auth.status, auth.user?.id]);

  // Immediate cache hydration once auth session resolves (or immediately while loading if cached owner matches)
  const syncRefreshKey = `${syncSnapshot.cursor}|${auth.status}|${auth.user?.id ?? ''}`;
  useEffect(() => {
    mountedRef.current = true;
    if (auth.status === 'loading' && cachedMatchingOwnerId === null) {
      return;
    }
    const effectiveRefreshKey =
      auth.status === 'loading'
        ? `${syncSnapshot.cursor}|loading|${cachedMatchingOwnerId}`
        : syncRefreshKey;
    if (lastSyncRefreshKeyRef.current === effectiveRefreshKey) {
      return;
    }
    lastSyncRefreshKeyRef.current = effectiveRefreshKey;
    void refreshFromStorage();
  }, [auth.status, cachedMatchingOwnerId, refreshFromStorage, syncRefreshKey, syncSnapshot.cursor]);

  // Trigger background sync once authenticated and online
  useEffect(() => {
    if (!auth.isAuthenticated) {
      hasTriggeredInitialAuthSyncRef.current = false;
      return;
    }

    if (!hasTriggeredInitialAuthSyncRef.current && checkNavigatorOnline()) {
      hasTriggeredInitialAuthSyncRef.current = true;
      void syncEngine.syncNow().catch(() => undefined);
    }
  }, [auth.isAuthenticated, syncEngine]);

  // Track browser online/offline transitions locally for instant UI status badges
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleOnline = () => {
      setBrowserOnline(true);
    };
    const handleOffline = () => {
      setBrowserOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Flush debounced note drafts before pagehide / backgrounding so edits inside the 160ms window are never lost
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    const flushDirtyOnExit = () => {
      if (dirtyDraftsRef.current.size > 0) {
        void flushNoteSave();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushDirtyOnExit();
      }
    };
    window.addEventListener('pagehide', flushDirtyOnExit);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushDirtyOnExit);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [flushNoteSave]);

  // Flush pending saves & revoke all temporary object URLs on unmount
  useEffect(() => {
    return () => {
      mountedRef.current = false;
      for (const timer of debounceTimersRef.current.values()) {
        clearTimeout(timer);
      }
      debounceTimersRef.current.clear();

      for (const draft of dirtyDraftsRef.current.values()) {
        void syncEngine
          .saveNoteLocal({
            id: draft.id,
            userId: draft.userId,
            title: draft.title,
            body: draft.body,
            transcript: draft.transcript,
            summary: draft.summary,
            captureType: draft.captureType,
            aiEnabled: draft.aiEnabled,
            aiStatus: draft.aiStatus,
            aiErrorCode: draft.aiErrorCode,
            conflictCopyBody: draft.conflictCopyBody,
            pinned: draft.pinned,
            archived: draft.archived,
            ...(draft.tagSlugs !== undefined ? { tagSlugs: draft.tagSlugs } : {}),
            ...(draft.attachments !== undefined ? { attachments: draft.attachments } : {}),
            version: draft.version,
            syncSeq: draft.syncSeq,
            createdAt: draft.createdAt,
            updatedAt: draft.updatedAt,
            deletedAt: null,
          })
          .catch(() => undefined);
      }
      dirtyDraftsRef.current.clear();

      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        for (const url of objectUrlMapRef.current.values()) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore cleanup errors.
          }
        }
      }
      objectUrlMapRef.current.clear();
    };
  }, [syncEngine]);

  const selectedNote = useMemo(
    () => notes.find((item) => item.id === selectedNoteId) ?? null,
    [notes, selectedNoteId],
  );

  const selectedAttachments = useMemo(
    () => (selectedNoteId ? (attachmentsByNoteId[selectedNoteId] ?? []) : []),
    [attachmentsByNoteId, selectedNoteId],
  );

  const isNoteSaving = useCallback((noteId: string) => savingNoteIds.has(noteId), [savingNoteIds]);

  return {
    notes,
    deletedNotes,
    selectedNoteId,
    selectedNote,
    attachmentsByNoteId,
    selectedAttachments,
    syncSnapshot,
    isInitialLoading,
    isOnline,
    isNoteSaving,
    selectNote,
    createNote,
    updateNote,
    flushNoteSave,
    deleteNote,
    restoreNote,
    attachVoice,
    attachImages,
    attachPdf,
    removeAttachment,
    refreshFromStorage,
    syncNow,
    retryQuotaBlocked,
  };
}
