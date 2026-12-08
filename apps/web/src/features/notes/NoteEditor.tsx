import { ATTACHMENT_LIMITS, type Note } from '@cedar/domain';
import { type SupportedLocale, formatStorageBytes } from '@cedar/i18n';
import type { SyncSnapshot } from '@cedar/sync-core';
import {
  AttachmentCard,
  type AttachmentCardLabels,
  Badge,
  type BadgeTone,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  ModalDialog,
  Skeleton,
  ThinkingStatus,
  VoiceCapsule,
  type VoiceCapsuleLabels,
  type VoiceCapsuleState,
  cn,
} from '@cedar/ui';
import Placeholder from '@tiptap/extension-placeholder';
import { type Editor, EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Bold,
  ChevronDown,
  Copy,
  FilePlus2,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  List,
  ListOrdered,
  Mic,
  Pin,
  PinOff,
  Plus,
  Quote,
  Redo2,
  Sparkles,
  Strikethrough,
  Trash2,
  Type,
  Underline as UnderlineIcon,
  Undo2,
  Upload,
} from 'lucide-react';
import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAuth } from '../../lib/auth-context';
import { useApiClient } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import { addDaysToDateIso, toLocalDateIso } from '../calendar/useWorkspaceEvents';
import { AiSelectionBar, type SelectionAnchorRect } from './AiSelectionBar';
import { NoteCaretFeedback } from './NoteCaretFeedback';
import {
  type SelectionQuickActionType,
  appendLocalAiActivity,
  isAiQuotaError,
  isAiRemoteError,
  runSelectionQuickAction,
} from './aiLocalExtractor';
import {
  composeInitialNoteMarkdown,
  deriveNoteTitle,
  editorJsonToMarkdown,
  markdownToEditorHtml,
} from './noteMarkdown';
import {
  type LinkedSourceQuoteItem,
  SOURCE_QUOTES_META_KEY,
  SourceQuotesExtension,
  hasInlineQuoteMatch,
} from './sourceQuotesExtension';
import type { CreateNoteOptions, NoteUpdatePatch, WorkspaceAttachment } from './useNotesWorkspace';
import {
  type UseVoiceRecorderOptions,
  type VoiceRecordingResult,
  getVoiceRecorderErrorMessage,
  useVoiceRecorder,
} from './useVoiceRecorder';
import {
  type CreateWorkspaceTaskInput,
  type WorkspaceTaskItem,
  readStoredWorkspaceTasks,
  writeStoredWorkspaceTasks,
} from './useWorkspaceTasks';

export interface NoteEditorNotice {
  readonly title: string;
  readonly tone?: 'neutral' | 'success' | 'warning' | 'danger';
  readonly action?: {
    readonly label: string;
    readonly onClick: () => void;
  };
}

export interface NoteEditorProps {
  readonly note: Note | null;
  readonly attachments: readonly WorkspaceAttachment[];
  readonly syncSnapshot: SyncSnapshot;
  readonly isOnline: boolean;
  readonly isSaving: boolean;
  readonly isAiAnalyzing?: boolean;
  readonly isInitialLoading?: boolean;
  readonly focusSignal: number;
  readonly highlightedQuote?: string | null;
  readonly highlightedTaskId?: string | null;
  readonly linkedQuoteItems?: readonly LinkedSourceQuoteItem[];
  readonly isSubmittingCaretFeedback?: boolean;
  readonly notesSwitcher?: ReactNode;
  readonly mobileTasksTrigger?: ReactNode;
  readonly voiceRecorderOptions?: Partial<UseVoiceRecorderOptions>;
  readonly onCreateNote: (options?: CreateNoteOptions) => Note;
  readonly onUpdateNote: (
    noteId: string,
    patch: NoteUpdatePatch,
    options?: { readonly immediate?: boolean },
  ) => void;
  readonly onFlushNoteSave: (noteId?: string) => Promise<void>;
  readonly onSyncNow?: () => Promise<SyncSnapshot>;
  readonly onEditorBlur?: () => void;
  readonly onHoverLinkedItem?: (item: LinkedSourceQuoteItem | null) => void;
  readonly onClickLinkedItem?: (item: LinkedSourceQuoteItem) => void;
  readonly onSubmitCaretFeedback?: (instruction: string) => Promise<void> | void;
  readonly onTogglePinNote?: (noteId: string, pinned: boolean) => void;
  readonly onToggleArchiveNote?: (noteId: string, archived: boolean) => void;
  readonly onDeleteNote: (noteId: string) => void;
  readonly onAttachVoice: (noteId: string, recording: VoiceRecordingResult) => Promise<void>;
  readonly onAttachImages: (noteId: string, files: readonly File[] | FileList) => Promise<void>;
  readonly onAttachPdf: (noteId: string, file: File) => Promise<void>;
  readonly onRemoveAttachment: (noteId: string, attachmentId: string) => Promise<void>;
  readonly onQuickAddTask?: (
    input: CreateWorkspaceTaskInput,
  ) => WorkspaceTaskItem | null | undefined;
  readonly onVoiceLimitWarning?: () => void;
  readonly onNotify?: (notice: NoteEditorNotice) => void;
}

const EDITOR_SERIALIZE_DEBOUNCE_MS = 140;

const shortDateFormatters: Partial<Record<'es' | 'en', Intl.DateTimeFormat>> = {};

function getShortDateFormatter(locale: 'es' | 'en'): Intl.DateTimeFormat {
  let formatter = shortDateFormatters[locale];
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
      day: 'numeric',
      month: 'short',
    });
    shortDateFormatters[locale] = formatter;
  }
  return formatter;
}

type BlockFormatKind = 'paragraph' | 'h1' | 'h2' | 'h3' | 'quote';

interface SyncBadgeDisplay {
  readonly label: string;
  readonly tone: BadgeTone;
  readonly state: 'saved' | 'saving' | 'processing' | 'offline' | 'pending' | 'error';
}

interface EditorToolbarState {
  readonly activeBlock: BlockFormatKind;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strike: boolean;
  readonly bulletList: boolean;
  readonly orderedList: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

const DEFAULT_TOOLBAR_STATE: EditorToolbarState = {
  activeBlock: 'paragraph',
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  bulletList: false,
  orderedList: false,
  canUndo: false,
  canRedo: false,
};

const VOICE_CAPSULE_LABELS: Readonly<Record<SupportedLocale, VoiceCapsuleLabels>> = {
  es: {
    regionLabel: 'Cápsula de voz',
    startRecording: 'Grabar nota de voz',
    pauseRecording: 'Pausar grabación',
    resumeRecording: 'Reanudar grabación',
    stopRecording: 'Detener grabación',
    playRecording: 'Reproducir grabación',
    pausePlayback: 'Pausar reproducción',
    discardRecording: 'Descartar grabación',
    retryRecording: 'Reintentar grabación',
    seekLabel: 'Posición de reproducción',
    playbackRateLabel: (rate) => `Velocidad ${rate}x`,
    idleLabel: 'Nota de voz',
    recordingStatus: 'Grabando',
    pausedStatus: 'En pausa',
    recordedStatus: 'Grabación lista',
    playingStatus: 'Reproduciendo',
    uploadingStatus: 'Subiendo…',
    errorStatus: 'No se pudo procesar el audio',
    warningRemaining: (remainingSeconds) => `Quedan ${remainingSeconds} s`,
    limitReached: 'Límite de 5 minutos alcanzado',
  },
  en: {
    regionLabel: 'Voice capsule',
    startRecording: 'Record voice note',
    pauseRecording: 'Pause recording',
    resumeRecording: 'Resume recording',
    stopRecording: 'Stop recording',
    playRecording: 'Play recording',
    pausePlayback: 'Pause playback',
    discardRecording: 'Discard recording',
    retryRecording: 'Retry recording',
    seekLabel: 'Playback position',
    playbackRateLabel: (rate) => `Playback speed ${rate}x`,
    idleLabel: 'Voice note',
    recordingStatus: 'Recording',
    pausedStatus: 'Paused',
    recordedStatus: 'Recording ready',
    playingStatus: 'Playing',
    uploadingStatus: 'Uploading…',
    errorStatus: 'Could not process audio',
    warningRemaining: (remainingSeconds) => `${remainingSeconds} s remaining`,
    limitReached: '5-minute limit reached',
  },
};

const ATTACHMENT_CARD_LABELS: Readonly<Record<SupportedLocale, AttachmentCardLabels>> = {
  es: {
    openLabel: (fileName) => `Abrir ${fileName}`,
    removeLabel: (fileName) => `Eliminar ${fileName}`,
    imagePreviewAlt: (fileName) => `Vista previa de ${fileName}`,
    pagesLabel: (pageCount) => (pageCount === 1 ? '1 página' : `${pageCount} páginas`),
    kindLabels: {
      audio: 'Audio',
      image: 'Imagen',
      pdf: 'PDF',
    },
    statusLabels: {
      pending: 'Pendiente',
      uploading: 'Subiendo…',
      uploaded: 'Subido',
      processed: 'Procesado',
      failed: 'Error al subir',
      quota_blocked: 'Sin créditos IA',
    },
  },
  en: {
    openLabel: (fileName) => `Open ${fileName}`,
    removeLabel: (fileName) => `Remove ${fileName}`,
    imagePreviewAlt: (fileName) => `Preview of ${fileName}`,
    pagesLabel: (pageCount) => (pageCount === 1 ? '1 page' : `${pageCount} pages`),
    kindLabels: {
      audio: 'Audio',
      image: 'Image',
      pdf: 'PDF',
    },
    statusLabels: {
      pending: 'Pending',
      uploading: 'Uploading…',
      uploaded: 'Uploaded',
      processed: 'Processed',
      failed: 'Upload failed',
      quota_blocked: 'No AI credits',
    },
  },
};

function getSyncBadge(
  syncSnapshot: SyncSnapshot,
  isOnline: boolean,
  isSaving: boolean,
  isAiAnalyzing: boolean,
  pendingAttachmentsCount: number,
  t: ReturnType<typeof useI18n>['t'],
  locale: 'es' | 'en',
): SyncBadgeDisplay {
  if (!isOnline || syncSnapshot.state === 'offline') {
    return {
      label: t('notes.syncOffline'),
      tone: 'warning',
      state: 'offline',
    };
  }

  if (isAiAnalyzing) {
    return {
      label: locale === 'en' ? 'Organizing tasks…' : 'Organizando tareas…',
      tone: 'subtle',
      state: 'processing',
    };
  }

  if (pendingAttachmentsCount > 0) {
    return {
      label:
        pendingAttachmentsCount === 1
          ? locale === 'en'
            ? 'Pending upload'
            : 'Pendiente de subir'
          : t('notes.syncPendingUploads', { count: pendingAttachmentsCount }),
      tone: 'subtle',
      state: 'pending',
    };
  }

  if (isSaving || syncSnapshot.state === 'syncing') {
    return {
      label: t('notes.syncSaving'),
      tone: 'neutral',
      state: 'saving',
    };
  }

  if (syncSnapshot.state === 'error') {
    return {
      label: locale === 'en' ? 'Sync error' : 'Error al sincronizar',
      tone: 'danger',
      state: 'error',
    };
  }

  return {
    label: t('notes.syncSaved'),
    tone: 'success',
    state: 'saved',
  };
}

function safePauseAudio(audioEl: HTMLAudioElement | null, resetTime = false): void {
  if (!audioEl) {
    return;
  }
  try {
    if (!audioEl.paused) {
      audioEl.pause();
    }
    if (resetTime && audioEl.currentTime !== 0) {
      audioEl.currentTime = 0;
    }
  } catch {
    // Ignore unsupported HTMLMediaElement methods in non-media test environments.
  }
}

function formatQuickTaskDue(
  dueAt: string | null | undefined,
  locale: 'es' | 'en',
): { readonly dueLabel: string | null; readonly dueTime: string | null } {
  if (!dueAt) {
    return { dueLabel: null, dueTime: null };
  }
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) {
    return { dueLabel: null, dueTime: null };
  }
  const now = new Date();
  const dateIso = toLocalDateIso(date);
  const todayIso = toLocalDateIso(now);
  const tomorrowIso = addDaysToDateIso(todayIso, 1);

  let dueLabel: string;
  if (dateIso === todayIso) {
    dueLabel = locale === 'en' ? 'Today' : 'Hoy';
  } else if (dateIso === tomorrowIso) {
    dueLabel = locale === 'en' ? 'Tomorrow' : 'Mañana';
  } else {
    dueLabel = getShortDateFormatter(locale).format(date).replace(/\.$/, '');
  }

  const hours = date.getHours();
  const minutes = date.getMinutes();
  const dueTime =
    hours === 0 && minutes === 0
      ? null
      : `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;

  return { dueLabel, dueTime };
}

function hasDraggedFiles(event: DragEvent<HTMLElement>): boolean {
  const types = event.dataTransfer?.types;
  if (!types) {
    return false;
  }
  return Array.from(types).includes('Files');
}

function computeDomSelectionRect(editorDom: HTMLElement): SelectionAnchorRect | null {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') {
    return null;
  }
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  try {
    const range = selection.getRangeAt(0);
    if (!editorDom.contains(range.commonAncestorContainer)) {
      return null;
    }
    const rect = range.getBoundingClientRect();
    if (rect && (rect.width > 0 || rect.height > 0)) {
      return {
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
      };
    }
  } catch {
    // Ignore Range geometry errors in non-layout test environments.
  }
  return null;
}

export const NoteEditor = memo(function NoteEditor({
  note,
  attachments,
  syncSnapshot,
  isOnline,
  isSaving,
  isAiAnalyzing = false,
  isInitialLoading = false,
  focusSignal,
  highlightedQuote = null,
  highlightedTaskId = null,
  linkedQuoteItems = [],
  isSubmittingCaretFeedback = false,
  notesSwitcher,
  mobileTasksTrigger,
  voiceRecorderOptions,
  onCreateNote,
  onUpdateNote,
  onFlushNoteSave,
  onSyncNow,
  onEditorBlur,
  onHoverLinkedItem,
  onClickLinkedItem,
  onSubmitCaretFeedback,
  onTogglePinNote,
  onToggleArchiveNote,
  onDeleteNote,
  onAttachVoice,
  onAttachImages,
  onAttachPdf,
  onRemoveAttachment,
  onQuickAddTask,
  onVoiceLimitWarning,
  onNotify,
}: NoteEditorProps): ReactNode {
  const { t, locale } = useI18n();
  const { user, isAuthenticated, refreshCredits } = useAuth();
  const apiClient = useApiClient();
  const userId = user?.id ?? 'local';
  const addTask = useCallback(
    (input: CreateWorkspaceTaskInput): void => {
      if (onQuickAddTask) {
        onQuickAddTask(input);
        return;
      }
      const now = new Date().toISOString();
      const fallbackTask: WorkspaceTaskItem = {
        id:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        title: input.title.trim(),
        description: input.description?.trim() ? input.description.trim() : null,
        notes: input.notes?.trim() ? input.notes.trim() : null,
        noteId: input.noteId ?? null,
        status: input.status ?? 'pending',
        priority: input.priority ?? null,
        dueLabel: input.dueLabel ?? null,
        dueTime: input.dueTime ?? null,
        tag: input.tag ?? null,
        sourceQuote: input.sourceQuote ?? null,
        archived: false,
        subtasks: (input.subtaskTitles ?? [])
          .map((sub) => sub.trim())
          .filter(Boolean)
          .map((subTitle, idx) => ({
            id: `sub-${Date.now()}-${idx}`,
            title: subTitle,
            completed: false,
          })),
        createdAt: now,
        updatedAt: now,
      };
      const existing = readStoredWorkspaceTasks(userId);
      writeStoredWorkspaceTasks(userId, [fallbackTask, ...existing]);
    },
    [onQuickAddTask, userId],
  );
  const attachmentsHeadingId = useId();
  const editorRegionId = useId();

  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const noteIdRef = useRef<string | null>(note?.id ?? null);
  noteIdRef.current = note?.id ?? null;

  const linkedQuoteItemsRef = useRef<readonly LinkedSourceQuoteItem[]>(linkedQuoteItems);
  linkedQuoteItemsRef.current = linkedQuoteItems;
  const highlightedTaskIdRef = useRef<string | null>(highlightedTaskId);
  highlightedTaskIdRef.current = highlightedTaskId;
  const highlightedQuoteRef = useRef<string | null>(highlightedQuote);
  highlightedQuoteRef.current = highlightedQuote;
  const onHoverLinkedItemRef = useRef(onHoverLinkedItem);
  onHoverLinkedItemRef.current = onHoverLinkedItem;
  const onClickLinkedItemRef = useRef(onClickLinkedItem);
  onClickLinkedItemRef.current = onClickLinkedItem;
  const onEditorBlurRef = useRef(onEditorBlur);
  onEditorBlurRef.current = onEditorBlur;

  const [voicePanelOpen, setVoicePanelOpen] = useState(false);
  const [activeAudioId, setActiveAudioId] = useState<string | null>(null);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [playbackSeconds, setPlaybackSeconds] = useState(0);
  const [previewAttachment, setPreviewAttachment] = useState<WorkspaceAttachment | null>(null);
  const [previewImageError, setPreviewImageError] = useState(false);
  const [conflictDialogOpen, setConflictDialogOpen] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const lastRecordedVoiceRef = useRef<{
    readonly noteId: string;
    readonly recording: VoiceRecordingResult;
  } | null>(null);
  const recentAttachedFilesRef = useRef<
    Map<string, { readonly kind: 'image' | 'pdf'; readonly file: File }>
  >(new Map());
  const [selectionState, setSelectionState] = useState<{
    readonly text: string;
    readonly anchorRect: SelectionAnchorRect | null;
  } | null>(null);
  const [pendingQuickAction, setPendingQuickAction] = useState<SelectionQuickActionType | null>(
    null,
  );
  const [selectionStatusMessage, setSelectionStatusMessage] = useState<string | null>(null);

  const pendingQuickActionRef = useRef<SelectionQuickActionType | null>(null);
  const selectionStateRef = useRef(selectionState);
  selectionStateRef.current = selectionState;
  const scrollSyncRafRef = useRef<number | null>(null);
  const isRefreshingDecorationsRef = useRef(false);
  const syncSelectionRef = useRef<() => void>(() => undefined);

  const lastHandledFocusRef = useRef(0);
  const warningNotifiedRef = useRef(false);
  const pendingAutoPlayIdRef = useRef<string | null>(null);
  const lastEmittedRef = useRef<{ readonly noteId: string | null; readonly markdown: string }>({
    noteId: note?.id ?? null,
    markdown: composeInitialNoteMarkdown(note),
  });
  const editorRef = useRef<Editor | null>(null);
  const pendingSerializeTimerRef = useRef<number | null>(null);
  const pendingSerializeNoteIdRef = useRef<string | null>(null);
  const hasPendingSerializeRef = useRef(false);

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            toolbarLabel: 'Note formatting and capture',
            formatGroupLabel: 'Text formatting',
            historyGroupLabel: 'History',
            captureGroupLabel: 'Attachments and voice',
            blockMenuLabel: 'Block format',
            blockLabels: {
              paragraph: 'Text',
              h1: 'Title',
              h2: 'Heading',
              h3: 'Subheading',
              quote: 'Quote',
            } as const,
            undoEdit: 'Undo edit',
            redoEdit: 'Redo edit',
            bold: 'Bold',
            italic: 'Italic',
            underline: 'Underline',
            strike: 'Strikethrough',
            bulletList: 'Bullet list',
            numberedList: 'Numbered list',
            pinNote: 'Pin note',
            unpinNote: 'Unpin note',
            archiveNote: 'Archive note',
            unarchiveNote: 'Unarchive note',
            bodyPlaceholder: 'Start writing…',
            aiShortLabel: 'AI',
            quotaBannerText: 'No credits available — your note was saved',
            noCreditsChip: 'No credits',
            aiStripLabel: 'Plan with AI enabled',
            aiStripActiveDesc: 'Suggestions appear in the right panel as you edit or re-analyze.',
            attachmentsHeading: 'Attachments',
            transcriptHeading: 'Transcript',
            openExternalLabel: 'Open document',
            linkedQuoteLabel: 'Linked passage',
            dropFilesHint: 'Drop images or a PDF to attach',
            unsupportedDropWarning: 'Only PNG, JPEG, WebP images and PDF files are supported',
            viewConflictCopy: 'View copy',
            conflictDialogTitle: 'Conflict backup copy',
            conflictDialogDesc:
              'A simultaneous edit was preserved so you can copy or append anything missing.',
            copyConflictAction: 'Copy to clipboard',
            appendConflictAction: 'Append to end of note',
            dismissConflictAction: 'Dismiss notice',
            conflictCopiedNotice: 'Conflict copy copied to clipboard',
            conflictAppendedNotice: 'Conflict copy appended to note',
            conflictDismissedNotice: 'Conflict notice dismissed',
            voiceDiscardedNotice: 'Voice recording removed',
            recordingCancelledNotice: 'Recording discarded',
            attachmentRemovedNotice: (name: string) => `Removed ${name}`,
            imagePreviewErrorTitle: 'Could not load image preview',
            imagePreviewRetry: 'Retry',
          }
        : {
            toolbarLabel: 'Formato y captura de nota',
            formatGroupLabel: 'Formato de texto',
            historyGroupLabel: 'Historial',
            captureGroupLabel: 'Adjuntos y voz',
            blockMenuLabel: 'Formato de bloque',
            blockLabels: {
              paragraph: 'Texto',
              h1: 'Título',
              h2: 'Encabezado',
              h3: 'Subencabezado',
              quote: 'Cita',
            } as const,
            undoEdit: 'Deshacer edición',
            redoEdit: 'Rehacer edición',
            bold: 'Negrita',
            italic: 'Cursiva',
            underline: 'Subrayado',
            strike: 'Tachado',
            bulletList: 'Lista con viñetas',
            numberedList: 'Lista numerada',
            pinNote: 'Fijar nota',
            unpinNote: 'Desfijar nota',
            archiveNote: 'Archivar nota',
            unarchiveNote: 'Restaurar nota',
            bodyPlaceholder: 'Empieza a escribir…',
            aiShortLabel: 'IA',
            quotaBannerText: 'Sin créditos disponibles — tu nota se guardó',
            noCreditsChip: 'Sin créditos',
            aiStripLabel: 'Planear con IA activo',
            aiStripActiveDesc:
              'Las sugerencias aparecen en el panel derecho al editar o re-analizar.',
            attachmentsHeading: 'Adjuntos',
            transcriptHeading: 'Transcripción',
            openExternalLabel: 'Abrir documento',
            linkedQuoteLabel: 'Fragmento vinculado',
            dropFilesHint: 'Suelta imágenes o un PDF para adjuntar',
            unsupportedDropWarning: 'Solo se admiten imágenes PNG, JPEG, WebP y archivos PDF',
            viewConflictCopy: 'Ver copia',
            conflictDialogTitle: 'Copia de respaldo por conflicto',
            conflictDialogDesc:
              'Se conservó una edición simultánea para que puedas copiarla o integrarla sin perder nada.',
            copyConflictAction: 'Copiar al portapapeles',
            appendConflictAction: 'Agregar al final de la nota',
            dismissConflictAction: 'Descartar aviso',
            conflictCopiedNotice: 'Copia guardada en el portapapeles',
            conflictAppendedNotice: 'Copia agregada al final de la nota',
            conflictDismissedNotice: 'Aviso de conflicto descartado',
            voiceDiscardedNotice: 'Nota de voz eliminada',
            recordingCancelledNotice: 'Grabación descartada',
            attachmentRemovedNotice: (name: string) => `Se eliminó ${name}`,
            imagePreviewErrorTitle: 'No se pudo cargar la vista previa de la imagen',
            imagePreviewRetry: 'Reintentar',
          },
    [locale],
  );

  const placeholderRef = useRef(copy.bodyPlaceholder);
  placeholderRef.current = copy.bodyPlaceholder;

  const commitMarkdownForNote = useCallback(
    (targetNoteId: string | null, nextMarkdown: string) => {
      const derivedTitle = deriveNoteTitle(nextMarkdown);
      if (!targetNoteId) {
        const created = onCreateNote({ title: derivedTitle, body: nextMarkdown });
        noteIdRef.current = created.id;
        lastEmittedRef.current = { noteId: created.id, markdown: nextMarkdown };
        return;
      }
      if (targetNoteId === noteIdRef.current) {
        lastEmittedRef.current = { noteId: targetNoteId, markdown: nextMarkdown };
      }
      onUpdateNote(targetNoteId, { title: derivedTitle, body: nextMarkdown });
    },
    [onCreateNote, onUpdateNote],
  );

  const commitMarkdownRef = useRef(commitMarkdownForNote);
  commitMarkdownRef.current = commitMarkdownForNote;

  const flushPendingSerialization = useCallback((instance?: Editor | null) => {
    if (pendingSerializeTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(pendingSerializeTimerRef.current);
      pendingSerializeTimerRef.current = null;
    }
    if (!hasPendingSerializeRef.current) {
      return;
    }
    hasPendingSerializeRef.current = false;
    const activeEditor = instance ?? editorRef.current;
    const targetNoteId = pendingSerializeNoteIdRef.current;
    pendingSerializeNoteIdRef.current = null;
    if (!activeEditor || activeEditor.isDestroyed) {
      return;
    }
    const nextMarkdown = editorJsonToMarkdown(activeEditor.getJSON());
    commitMarkdownRef.current(targetNoteId, nextMarkdown);
  }, []);

  const flushPendingSerializationRef = useRef(flushPendingSerialization);
  flushPendingSerializationRef.current = flushPendingSerialization;

  const scheduleSerialization = useCallback((instance: Editor) => {
    hasPendingSerializeRef.current = true;
    pendingSerializeNoteIdRef.current = noteIdRef.current;
    if (pendingSerializeTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(pendingSerializeTimerRef.current);
      pendingSerializeTimerRef.current = null;
    }
    if (typeof window === 'undefined') {
      flushPendingSerializationRef.current(instance);
      return;
    }
    pendingSerializeTimerRef.current = window.setTimeout(() => {
      pendingSerializeTimerRef.current = null;
      flushPendingSerializationRef.current(instance);
    }, EDITOR_SERIALIZE_DEBOUNCE_MS);
  }, []);

  const scheduleSerializationRef = useRef(scheduleSerialization);
  scheduleSerializationRef.current = scheduleSerialization;

  const onFlushNoteSaveRef = useRef(onFlushNoteSave);
  onFlushNoteSaveRef.current = onFlushNoteSave;
  const onSyncNowRef = useRef(onSyncNow);
  onSyncNowRef.current = onSyncNow;

  const initialHtmlRef = useRef<string | null>(null);
  if (initialHtmlRef.current === null) {
    initialHtmlRef.current = markdownToEditorHtml(composeInitialNoteMarkdown(note));
  }

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2, 3] },
          code: false,
          codeBlock: false,
          horizontalRule: false,
          link: false,
        }),
        Placeholder.configure({
          placeholder: () => placeholderRef.current,
          showOnlyCurrent: true,
        }),
        SourceQuotesExtension.configure({
          getItems: () => linkedQuoteItemsRef.current,
          getLitItemId: () => highlightedTaskIdRef.current,
          getLitQuote: () => highlightedQuoteRef.current,
          onHoverItem: (item) => onHoverLinkedItemRef.current?.(item),
          onClickItem: (item) => onClickLinkedItemRef.current?.(item),
        }),
      ],
      content: initialHtmlRef.current,
      immediatelyRender: true,
      editorProps: {
        attributes: {
          id: editorRegionId,
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': t('notes.bodyPlaceholder'),
          'data-testid': 'note-rich-editor',
          class: 'cedar-tiptap',
        },
      },
      onUpdate({ editor: instance }) {
        scheduleSerializationRef.current(instance);
      },
      onSelectionUpdate() {
        syncSelectionRef.current();
      },
      onBlur({ editor: instance }) {
        flushPendingSerializationRef.current(instance);
        if (noteIdRef.current) {
          void onFlushNoteSaveRef.current(noteIdRef.current);
        }
        onEditorBlurRef.current?.();
      },
    },
    [],
  );

  editorRef.current = editor;

  useEffect(() => {
    return () => {
      flushPendingSerializationRef.current();
    };
  }, []);

  // Refresh ProseMirror inline source-quote decorations only when linked quotes or lit state change.
  // Defer cosmetic re-wrapping while the user has an active text selection / AiSelectionBar open
  // so background AI updates never mutate DOM nodes under an active selection.
  const hasActiveTextSelection = selectionState !== null;
  const lastQuoteDecorationSigRef = useRef<string>('');
  useEffect(() => {
    if (!editor || editor.isDestroyed || hasActiveTextSelection || !editor.state.selection.empty) {
      return;
    }
    const domSel = typeof window !== 'undefined' ? window.getSelection() : null;
    const editorDom = editor.view.dom as HTMLElement;
    const hasLiveDomSelection = Boolean(
      domSel &&
        !domSel.isCollapsed &&
        domSel.rangeCount > 0 &&
        editorDom.contains(domSel.getRangeAt(0).commonAncestorContainer),
    );
    if (hasLiveDomSelection) {
      return;
    }
    const signature = `${note?.id ?? ''}|${highlightedTaskId ?? ''}|${highlightedQuote ?? ''}|${linkedQuoteItems
      .map((item) => `${item.id}:${item.sourceQuote}`)
      .join(';')}`;
    if (signature === lastQuoteDecorationSigRef.current) {
      return;
    }
    lastQuoteDecorationSigRef.current = signature;
    const { state, view } = editor;
    isRefreshingDecorationsRef.current = true;
    try {
      view.dispatch(state.tr.setMeta(SOURCE_QUOTES_META_KEY, true).setMeta('addToHistory', false));
    } finally {
      queueMicrotask(() => {
        isRefreshingDecorationsRef.current = false;
      });
    }
  }, [
    editor,
    hasActiveTextSelection,
    linkedQuoteItems,
    highlightedTaskId,
    highlightedQuote,
    note?.id,
  ]);

  const editorDoc = editor !== null && !editor.isDestroyed ? editor.state.doc : null;
  const inlineQuoteMatched = useMemo(
    () =>
      highlightedQuote !== null && editorDoc !== null
        ? hasInlineQuoteMatch(editorDoc, highlightedQuote)
        : false,
    [editorDoc, highlightedQuote],
  );

  // Keep aria-label synced when locale changes
  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    editor.view.dom.setAttribute('aria-label', t('notes.bodyPlaceholder'));
  }, [editor, t]);

  // Track non-empty text selections inside TipTap to position the floating AiSelectionBar
  const syncEditorSelection = useCallback(() => {
    if (
      !editor ||
      editor.isDestroyed ||
      pendingQuickActionRef.current !== null ||
      isRefreshingDecorationsRef.current
    ) {
      return;
    }

    const { from, to, empty } = editor.state.selection;
    const domSel =
      typeof window !== 'undefined' && typeof window.getSelection === 'function'
        ? window.getSelection()
        : null;
    if (empty && selectionStateRef.current === null && (!domSel || domSel.isCollapsed)) {
      return;
    }

    const editorDom = editor.view.dom as HTMLElement;
    let selectedText = '';
    let anchorRect: SelectionAnchorRect | null = null;

    if (!empty && to > from) {
      selectedText = editor.state.doc.textBetween(from, to, '\n').trim();
      anchorRect = computeDomSelectionRect(editorDom);
      if (!anchorRect) {
        try {
          const startCoords = editor.view.coordsAtPos(from);
          const endCoords = editor.view.coordsAtPos(to);
          const left = Math.min(startCoords.left, endCoords.left);
          const right = Math.max(startCoords.right, endCoords.right);
          const top = Math.min(startCoords.top, endCoords.top);
          const bottom = Math.max(startCoords.bottom, endCoords.bottom);
          if (Number.isFinite(top) && Number.isFinite(left) && (right > left || bottom > top)) {
            anchorRect = {
              top,
              left,
              width: Math.max(24, right - left),
              height: Math.max(20, bottom - top),
            };
          }
        } catch {
          // Ignore coordsAtPos failures when layout boxes are unavailable.
        }
      }
    } else if (domSel && !domSel.isCollapsed && domSel.rangeCount > 0) {
      try {
        const range = domSel.getRangeAt(0);
        if (editorDom.contains(range.commonAncestorContainer)) {
          selectedText = domSel.toString().trim();
          anchorRect = computeDomSelectionRect(editorDom);
        }
      } catch {
        // Ignore range access errors.
      }
    }

    if (selectedText.length === 0) {
      if (
        typeof document !== 'undefined' &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement.closest('[data-testid="ai-selection-bar"]')
      ) {
        return;
      }
      setSelectionState((prev) => (prev === null ? prev : null));
      return;
    }

    if (!anchorRect) {
      const fallbackRect = editorDom.getBoundingClientRect();
      if (fallbackRect.width > 0 || fallbackRect.height > 0) {
        anchorRect = {
          top: fallbackRect.top + 32,
          left: fallbackRect.left + fallbackRect.width / 2,
          width: 0,
          height: 24,
        };
      }
    }

    setSelectionState((prev) => {
      if (
        prev &&
        prev.text === selectedText &&
        prev.anchorRect?.top === anchorRect?.top &&
        prev.anchorRect?.left === anchorRect?.left &&
        prev.anchorRect?.width === anchorRect?.width &&
        prev.anchorRect?.height === anchorRect?.height
      ) {
        return prev;
      }
      return { text: selectedText, anchorRect };
    });
  }, [editor]);

  const handleCanvasScroll = useCallback(() => {
    if (selectionStateRef.current === null) {
      return;
    }
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      syncEditorSelection();
      return;
    }
    if (scrollSyncRafRef.current !== null) {
      return;
    }
    scrollSyncRafRef.current = window.requestAnimationFrame(() => {
      scrollSyncRafRef.current = null;
      syncEditorSelection();
    });
  }, [syncEditorSelection]);

  useEffect(() => {
    return () => {
      if (scrollSyncRafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(scrollSyncRafRef.current);
        scrollSyncRafRef.current = null;
      }
    };
  }, []);

  syncSelectionRef.current = syncEditorSelection;

  useEffect(() => {
    if (typeof document === 'undefined' || !editor || editor.isDestroyed) {
      return undefined;
    }
    const handleSelectionChange = () => {
      if (
        selectionStateRef.current === null &&
        typeof window !== 'undefined' &&
        typeof window.getSelection === 'function' &&
        (window.getSelection()?.isCollapsed ?? true)
      ) {
        return;
      }
      syncEditorSelection();
    };
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [editor, syncEditorSelection]);

  // Hydrate TipTap content when switching notes or receiving external/remote sync updates
  const composedNoteMarkdown = useMemo(
    () => composeInitialNoteMarkdown(note),
    [note?.body, note?.title, note],
  );
  const currentNoteId = note?.id ?? null;

  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      return;
    }

    // Flush unsaved edits belonging to the previous note BEFORE switching TipTap's content
    if (hasPendingSerializeRef.current && pendingSerializeNoteIdRef.current !== currentNoteId) {
      flushPendingSerializationRef.current(editor);
    }

    const last = lastEmittedRef.current;
    if (last.noteId === currentNoteId && last.markdown === composedNoteMarkdown) {
      return;
    }

    const currentEditorMarkdown = editorJsonToMarkdown(editor.getJSON());
    lastEmittedRef.current = { noteId: currentNoteId, markdown: composedNoteMarkdown };

    if (currentEditorMarkdown === composedNoteMarkdown) {
      return;
    }

    editor.commands.setContent(markdownToEditorHtml(composedNoteMarkdown), {
      emitUpdate: false,
    });
  }, [composedNoteMarkdown, currentNoteId, editor]);

  const toolbarState =
    useEditorState({
      editor,
      selector: ({ editor: activeEditor }): EditorToolbarState => {
        if (!activeEditor) {
          return DEFAULT_TOOLBAR_STATE;
        }
        let activeBlock: BlockFormatKind = 'paragraph';
        if (activeEditor.isActive('heading', { level: 1 })) {
          activeBlock = 'h1';
        } else if (activeEditor.isActive('heading', { level: 2 })) {
          activeBlock = 'h2';
        } else if (activeEditor.isActive('heading', { level: 3 })) {
          activeBlock = 'h3';
        } else if (activeEditor.isActive('blockquote')) {
          activeBlock = 'quote';
        }

        return {
          activeBlock,
          bold: activeEditor.isActive('bold'),
          italic: activeEditor.isActive('italic'),
          underline: activeEditor.isActive('underline'),
          strike: activeEditor.isActive('strike'),
          bulletList: activeEditor.isActive('bulletList'),
          orderedList: activeEditor.isActive('orderedList'),
          canUndo: activeEditor.can().undo(),
          canRedo: activeEditor.can().redo(),
        };
      },
    }) ?? DEFAULT_TOOLBAR_STATE;

  const audioAttachments = useMemo(
    () => attachments.filter((item) => item.kind === 'audio'),
    [attachments],
  );
  const imageCount = useMemo(
    () => attachments.filter((item) => item.kind === 'image').length,
    [attachments],
  );
  const pendingNoteAttachments = useMemo(
    () =>
      attachments.filter(
        (item) =>
          item.source === 'queued' &&
          (item.status === 'pending' ||
            item.status === 'uploading' ||
            item.status === 'quota_blocked'),
      ).length,
    [attachments],
  );

  const activeAudioAttachment = useMemo(() => {
    if (audioAttachments.length === 0) {
      return null;
    }
    if (activeAudioId !== null) {
      const found = audioAttachments.find((item) => item.id === activeAudioId);
      if (found) {
        return found;
      }
    }
    return audioAttachments[audioAttachments.length - 1] ?? null;
  }, [activeAudioId, audioAttachments]);

  const ensureNoteId = useCallback(
    (initial?: CreateNoteOptions): string => {
      flushPendingSerialization();
      if (noteIdRef.current) {
        return noteIdRef.current;
      }
      const created = onCreateNote(initial);
      noteIdRef.current = created.id;
      return created.id;
    },
    [flushPendingSerialization, onCreateNote],
  );

  const rememberRecentFiles = useCallback(
    (noteId: string, kind: 'image' | 'pdf', files: readonly File[]) => {
      const store = recentAttachedFilesRef.current;
      for (const file of files) {
        const key = `${noteId}:${file.name.toLowerCase()}`;
        store.set(key, { kind, file });
        if (kind === 'image') {
          const webpKey = `${noteId}:${file.name.replace(/\.[^/.]+$/, '.webp').toLowerCase()}`;
          store.set(webpKey, { kind, file });
        }
      }
      while (store.size > 12) {
        const firstKey = store.keys().next().value;
        if (firstKey === undefined) {
          break;
        }
        store.delete(firstKey);
      }
    },
    [],
  );

  const handleRecordingComplete = useCallback(
    (recording: VoiceRecordingResult) => {
      const targetNoteId = ensureNoteId();
      lastRecordedVoiceRef.current = { noteId: targetNoteId, recording };
      void onAttachVoice(targetNoteId, recording);
    },
    [ensureNoteId, onAttachVoice],
  );

  const voiceRecorder = useVoiceRecorder({
    ...voiceRecorderOptions,
    locale,
    onComplete: (result) => {
      voiceRecorderOptions?.onComplete?.(result);
      handleRecordingComplete(result);
    },
  });
  const {
    status: voiceStatus,
    isWarning: voiceIsWarning,
    start: startVoice,
    stop: stopVoice,
    discard: discardVoice,
  } = voiceRecorder;

  // Notify caller once when recording crosses 4:30 warning threshold
  useEffect(() => {
    if (voiceIsWarning && !warningNotifiedRef.current) {
      warningNotifiedRef.current = true;
      onVoiceLimitWarning?.();
    } else if (!voiceIsWarning && voiceStatus === 'idle') {
      warningNotifiedRef.current = false;
    }
  }, [onVoiceLimitWarning, voiceIsWarning, voiceStatus]);

  // Reset playback and recorder state only when switching away from an existing note
  const previousNoteIdRef = useRef<string | null>(currentNoteId);
  useEffect(() => {
    const prevId = previousNoteIdRef.current;
    if (prevId !== currentNoteId) {
      previousNoteIdRef.current = currentNoteId;
      if (prevId !== null) {
        pendingAutoPlayIdRef.current = null;
        safePauseAudio(audioRef.current, true);
        setIsPlayingAudio(false);
        setPlaybackSeconds(0);
        setActiveAudioId(null);
        setPreviewAttachment(null);
        setPreviewImageError(false);
        setConflictDialogOpen(false);
        setSelectionState(null);
        setSelectionStatusMessage(null);
        dragDepthRef.current = 0;
        setIsDragOver(false);
        if (voiceStatus === 'recording' || voiceStatus === 'paused') {
          discardVoice();
        }
        setVoicePanelOpen(false);
      }
    }
  }, [currentNoteId, discardVoice, voiceStatus]);

  // Progressive IntersectionObserver fallback for toolbar horizontal scroll-fade hints
  // when CSS scroll-driven animations (`animation-timeline: scroll()`) are unavailable.
  useEffect(() => {
    const scroller = toolbarRef.current;
    if (
      !scroller ||
      typeof window === 'undefined' ||
      typeof IntersectionObserver !== 'function' ||
      (typeof CSS !== 'undefined' &&
        typeof CSS.supports === 'function' &&
        CSS.supports('animation-timeline', 'scroll()'))
    ) {
      return undefined;
    }

    const firstChild = scroller.firstElementChild;
    const lastChild = scroller.lastElementChild;
    if (!firstChild || !lastChild) {
      return undefined;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === firstChild) {
            scroller.classList.toggle(
              'cedar-note-toolbar__start--more-start',
              entry.intersectionRatio < 1,
            );
          } else if (entry.target === lastChild) {
            scroller.classList.toggle(
              'cedar-note-toolbar__start--more-end',
              entry.intersectionRatio < 1,
            );
          }
        }
      },
      { root: scroller, threshold: 1, rootMargin: '1px' },
    );

    observer.observe(firstChild);
    observer.observe(lastChild);
    return () => {
      observer.disconnect();
      scroller.classList.remove(
        'cedar-note-toolbar__start--more-start',
        'cedar-note-toolbar__start--more-end',
      );
    };
  }, []);

  // Immediate 0ms focus when triggered via keyboard shortcut `N` or "Nueva nota"
  useLayoutEffect(() => {
    if (focusSignal > lastHandledFocusRef.current && editor && !editor.isDestroyed) {
      lastHandledFocusRef.current = focusSignal;
      (editor.view.dom as HTMLElement).focus({ preventScroll: true });
      editor.commands.focus('start');
    }
  }, [editor, focusSignal]);

  // Fallback roving-tabindex keyboard nav for toolbar when native focusgroup is unsupported
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar || typeof HTMLElement === 'undefined' || 'focusGroup' in HTMLElement.prototype) {
      return;
    }

    const getItems = (): HTMLButtonElement[] =>
      Array.from(bar.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));

    const syncInitial = () => {
      const items = getItems();
      const hasZero = items.some((btn) => btn.tabIndex === 0);
      if (!hasZero && items.length > 0) {
        items.forEach((btn, idx) => {
          btn.tabIndex = idx === 0 ? 0 : -1;
        });
      }
    };
    syncInitial();

    const handleFocusIn = (event: FocusEvent) => {
      const items = getItems();
      const target = event.target;
      if (target instanceof HTMLButtonElement && items.includes(target)) {
        for (const btn of items) {
          btn.tabIndex = btn === target ? 0 : -1;
        }
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      const items = getItems();
      if (items.length === 0) {
        return;
      }
      const target = event.target;
      if (!(target instanceof HTMLButtonElement)) {
        return;
      }
      const currentIdx = items.indexOf(target);
      if (currentIdx === -1) {
        return;
      }

      const rtl = getComputedStyle(bar).direction === 'rtl';
      let nextIdx: number | null = null;
      if (event.key === 'ArrowRight') {
        nextIdx = (currentIdx + (rtl ? -1 : 1) + items.length) % items.length;
      } else if (event.key === 'ArrowLeft') {
        nextIdx = (currentIdx + (rtl ? 1 : -1) + items.length) % items.length;
      } else if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = items.length - 1;
      }

      if (nextIdx !== null) {
        event.preventDefault();
        items[nextIdx]?.focus();
      }
    };

    bar.addEventListener('focusin', handleFocusIn);
    bar.addEventListener('keydown', handleKeyDown);
    return () => {
      bar.removeEventListener('focusin', handleFocusIn);
      bar.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Wire audio playback events cleanly
  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl) {
      return;
    }

    const handleTimeUpdate = () => {
      setPlaybackSeconds(Math.floor(audioEl.currentTime || 0));
    };
    const handleEnded = () => {
      setIsPlayingAudio(false);
      setPlaybackSeconds(0);
    };
    const handlePause = () => {
      setIsPlayingAudio(false);
    };
    const handlePlay = () => {
      setIsPlayingAudio(true);
    };

    audioEl.addEventListener('timeupdate', handleTimeUpdate);
    audioEl.addEventListener('ended', handleEnded);
    audioEl.addEventListener('pause', handlePause);
    audioEl.addEventListener('play', handlePlay);

    if (
      activeAudioAttachment !== null &&
      pendingAutoPlayIdRef.current === activeAudioAttachment.id &&
      activeAudioAttachment.contentUrl
    ) {
      pendingAutoPlayIdRef.current = null;
      void audioEl
        .play()
        .then(() => setIsPlayingAudio(true))
        .catch(() => setIsPlayingAudio(false));
    }

    return () => {
      audioEl.removeEventListener('timeupdate', handleTimeUpdate);
      audioEl.removeEventListener('ended', handleEnded);
      audioEl.removeEventListener('pause', handlePause);
      audioEl.removeEventListener('play', handlePlay);
    };
  }, [activeAudioAttachment]);

  const handleTogglePlayAudio = useCallback(async () => {
    const audioEl = audioRef.current;
    if (!audioEl || !activeAudioAttachment?.contentUrl) {
      return;
    }

    if (isPlayingAudio) {
      safePauseAudio(audioEl);
      setIsPlayingAudio(false);
      return;
    }

    try {
      await audioEl.play();
      setIsPlayingAudio(true);
    } catch {
      setIsPlayingAudio(false);
    }
  }, [activeAudioAttachment?.contentUrl, isPlayingAudio]);

  const handleApplyBlockFormat = useCallback(
    (kind: BlockFormatKind) => {
      if (!editor || editor.isDestroyed) {
        return;
      }
      const chain = editor.chain().focus();
      switch (kind) {
        case 'h1':
          chain.setHeading({ level: 1 }).run();
          break;
        case 'h2':
          chain.setHeading({ level: 2 }).run();
          break;
        case 'h3':
          chain.setHeading({ level: 3 }).run();
          break;
        case 'quote':
          chain.toggleBlockquote().run();
          break;
        default:
          chain.setParagraph().run();
          break;
      }
    },
    [editor],
  );

  const keepEditorFocusOnMouseDown = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  }, []);

  const handleCanvasSurfaceClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!editor || editor.isDestroyed) {
        return;
      }
      if (event.target === event.currentTarget) {
        editor.commands.focus('end');
      }
    },
    [editor],
  );

  const handleOpenVoiceControl = useCallback(() => {
    if (voiceStatus === 'recording' || voiceStatus === 'paused') {
      void stopVoice();
      return;
    }
    ensureNoteId();
    setVoicePanelOpen(true);
    void startVoice();
  }, [ensureNoteId, startVoice, stopVoice, voiceStatus]);

  const handleImageFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = event.currentTarget.files;
      if (files && files.length > 0) {
        const picked = Array.from(files);
        const targetId = ensureNoteId();
        rememberRecentFiles(targetId, 'image', picked);
        void onAttachImages(targetId, picked);
      }
      event.currentTarget.value = '';
    },
    [ensureNoteId, onAttachImages, rememberRecentFiles],
  );

  const handlePdfFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0];
      if (file) {
        const targetId = ensureNoteId();
        rememberRecentFiles(targetId, 'pdf', [file]);
        void onAttachPdf(targetId, file);
      }
      event.currentTarget.value = '';
    },
    [ensureNoteId, onAttachPdf, rememberRecentFiles],
  );

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLElement>) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      const imageFiles = files.filter((file) => file.type.startsWith('image/'));
      if (imageFiles.length > 0) {
        event.preventDefault();
        const targetId = ensureNoteId();
        rememberRecentFiles(targetId, 'image', imageFiles);
        void onAttachImages(targetId, imageFiles);
      }
    },
    [ensureNoteId, onAttachImages, rememberRecentFiles],
  );

  const handleCanvasDragEnter = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) {
      return;
    }
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  }, []);

  const handleCanvasDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    setIsDragOver(true);
  }, []);

  const handleCanvasDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event) && dragDepthRef.current === 0) {
      return;
    }
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  }, []);

  const handleCanvasDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      dragDepthRef.current = 0;
      setIsDragOver(false);
      const droppedFiles = Array.from(event.dataTransfer?.files ?? []);
      if (droppedFiles.length === 0) {
        return;
      }
      event.preventDefault();

      const imageFiles = droppedFiles.filter((file) => file.type.startsWith('image/'));
      const pdfFiles = droppedFiles.filter(
        (file) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'),
      );

      if (imageFiles.length === 0 && pdfFiles.length === 0) {
        onNotify?.({
          tone: 'warning',
          title: copy.unsupportedDropWarning,
        });
        return;
      }

      const targetId = ensureNoteId();
      if (imageFiles.length > 0) {
        rememberRecentFiles(targetId, 'image', imageFiles);
        void onAttachImages(targetId, imageFiles);
      }
      if (pdfFiles[0]) {
        rememberRecentFiles(targetId, 'pdf', [pdfFiles[0]]);
        void onAttachPdf(targetId, pdfFiles[0]);
      }
    },
    [
      copy.unsupportedDropWarning,
      ensureNoteId,
      onAttachImages,
      onAttachPdf,
      onNotify,
      rememberRecentFiles,
    ],
  );

  const handleRemoveAttachmentWithUndo = useCallback(
    (attachment: WorkspaceAttachment) => {
      if (!note) {
        return;
      }
      const targetNoteId = note.id;
      if (activeAudioAttachment?.id === attachment.id) {
        safePauseAudio(audioRef.current, true);
        setIsPlayingAudio(false);
        setPlaybackSeconds(0);
      }
      void onRemoveAttachment(targetNoteId, attachment.id);

      if (attachment.kind === 'audio') {
        const snapshot = lastRecordedVoiceRef.current;
        if (snapshot && snapshot.noteId === targetNoteId) {
          onNotify?.({
            tone: 'neutral',
            title: copy.voiceDiscardedNotice,
            action: {
              label: t('notes.undo'),
              onClick: () => {
                setVoicePanelOpen(true);
                void onAttachVoice(snapshot.noteId, snapshot.recording);
              },
            },
          });
          return;
        }
        onNotify?.({
          tone: 'neutral',
          title: copy.voiceDiscardedNotice,
        });
        return;
      }

      const fileKey = `${targetNoteId}:${attachment.fileName.toLowerCase()}`;
      const cached = recentAttachedFilesRef.current.get(fileKey);
      if (cached) {
        onNotify?.({
          tone: 'neutral',
          title: copy.attachmentRemovedNotice(attachment.fileName),
          action: {
            label: t('notes.undo'),
            onClick: () => {
              if (cached.kind === 'image') {
                void onAttachImages(targetNoteId, [cached.file]);
              } else {
                void onAttachPdf(targetNoteId, cached.file);
              }
            },
          },
        });
        return;
      }

      onNotify?.({
        tone: 'neutral',
        title: copy.attachmentRemovedNotice(attachment.fileName),
      });
    },
    [
      activeAudioAttachment?.id,
      copy,
      note,
      onAttachImages,
      onAttachPdf,
      onAttachVoice,
      onNotify,
      onRemoveAttachment,
      t,
    ],
  );

  const handleCopyConflictText = useCallback(async () => {
    const conflictText = note?.conflictCopyBody;
    if (!conflictText) {
      return;
    }
    try {
      await navigator.clipboard?.writeText(conflictText);
      onNotify?.({ tone: 'success', title: copy.conflictCopiedNotice });
    } catch {
      onNotify?.({
        tone: 'warning',
        title:
          locale === 'en'
            ? 'Could not copy automatically — select the text to copy'
            : 'No se pudo copiar automáticamente — selecciona el texto manualmente',
      });
    }
  }, [copy.conflictCopiedNotice, locale, note?.conflictCopyBody, onNotify]);

  const handleAppendConflictToNote = useCallback(() => {
    if (!note?.conflictCopyBody) {
      return;
    }
    flushPendingSerialization();
    const conflictText = note.conflictCopyBody.trim();
    const currentMarkdown =
      editor && !editor.isDestroyed
        ? editorJsonToMarkdown(editor.getJSON())
        : composeInitialNoteMarkdown(note);
    const nextMarkdown =
      currentMarkdown.trim().length > 0
        ? `${currentMarkdown.trimEnd()}\n\n---\n\n${conflictText}`
        : conflictText;

    if (editor && !editor.isDestroyed) {
      lastEmittedRef.current = { noteId: note.id, markdown: nextMarkdown };
      editor.commands.setContent(markdownToEditorHtml(nextMarkdown), { emitUpdate: false });
    }
    onUpdateNote(
      note.id,
      {
        title: deriveNoteTitle(nextMarkdown),
        body: nextMarkdown,
        conflictCopyBody: null,
      },
      { immediate: true },
    );
    setConflictDialogOpen(false);
    onNotify?.({ tone: 'success', title: copy.conflictAppendedNotice });
  }, [
    copy.conflictAppendedNotice,
    editor,
    flushPendingSerialization,
    note,
    onNotify,
    onUpdateNote,
  ]);

  const handleDismissConflictNotice = useCallback(() => {
    if (!note) {
      return;
    }
    onUpdateNote(note.id, { conflictCopyBody: null }, { immediate: true });
    setConflictDialogOpen(false);
    onNotify?.({ tone: 'neutral', title: copy.conflictDismissedNotice });
  }, [copy.conflictDismissedNotice, note, onNotify, onUpdateNote]);

  const handleSelectionQuickAction = useCallback(
    async (action: SelectionQuickActionType, selectedText: string) => {
      const cleanSelection = selectedText.trim();
      if (cleanSelection.length === 0 || pendingQuickActionRef.current !== null) {
        return;
      }

      // Synchronously lock ref before awaiting to prevent double-click duplicate paid requests
      pendingQuickActionRef.current = action;
      setPendingQuickAction(action);
      flushPendingSerialization();

      const targetNoteId = noteIdRef.current ?? ensureNoteId();
      const targetNoteMarkdownSnapshot =
        editor && !editor.isDestroyed
          ? editorJsonToMarkdown(editor.getJSON())
          : composeInitialNoteMarkdown(note);

      try {
        if (isAuthenticated && isOnline) {
          await onFlushNoteSaveRef.current(targetNoteId);
          const firstSyncSnapshot = await onSyncNowRef.current?.();
          if (
            firstSyncSnapshot &&
            firstSyncSnapshot.pendingMutationsCount > 0 &&
            firstSyncSnapshot.state !== 'offline' &&
            firstSyncSnapshot.state !== 'error'
          ) {
            await onSyncNowRef.current?.();
          }
        }
        const result = await runSelectionQuickAction({
          action,
          selectedText: cleanSelection,
          noteId: targetNoteId,
          locale,
          apiBaseUrl: apiClient.baseUrl,
          isAuthenticated,
          isOnline,
        });

        if (action === 'make_task') {
          const taskDraft = result.task;
          const title = taskDraft?.title?.trim() || cleanSelection.slice(0, 140);
          const { dueLabel, dueTime } = formatQuickTaskDue(taskDraft?.dueAt, locale);
          addTask({
            title,
            description: taskDraft?.description ?? null,
            noteId: targetNoteId,
            priority: taskDraft?.priority ?? null,
            dueLabel,
            dueTime,
            sourceQuote: result.sourceQuote,
            subtaskTitles: taskDraft?.subtasks ?? [],
          });
          appendLocalAiActivity(userId, {
            noteId: targetNoteId,
            userId,
            actionType: 'text_extract',
            status: 'completed',
            creditsCharged: result.creditsCharged,
            modelId: result.modelId,
            itemsCreated: 1,
            itemsAccepted: 1,
            summary: title,
            mode: result.source,
            quickAction: 'make_task',
          });
          const message = locale === 'en' ? `Task created: ${title}` : `Tarea creada: ${title}`;
          setSelectionStatusMessage(message);
          onNotify?.({ tone: 'success', title: message });
        } else if (action === 'extract_subtasks') {
          const taskDraft = result.task;
          const subtasks =
            result.subtasks && result.subtasks.length > 0
              ? result.subtasks
              : (taskDraft?.subtasks ?? []);
          const title = taskDraft?.title?.trim() || cleanSelection.slice(0, 140);
          const { dueLabel, dueTime } = formatQuickTaskDue(taskDraft?.dueAt, locale);
          addTask({
            title,
            description: taskDraft?.description ?? null,
            noteId: targetNoteId,
            priority: taskDraft?.priority ?? null,
            dueLabel,
            dueTime,
            sourceQuote: result.sourceQuote,
            subtaskTitles: subtasks,
          });
          appendLocalAiActivity(userId, {
            noteId: targetNoteId,
            userId,
            actionType: 'text_extract',
            status: 'completed',
            creditsCharged: result.creditsCharged,
            modelId: result.modelId,
            itemsCreated: 1 + subtasks.length,
            itemsAccepted: 1,
            summary:
              locale === 'en'
                ? `${title} (${subtasks.length} subtasks)`
                : `${title} (${subtasks.length} subtareas)`,
            mode: result.source,
            quickAction: 'extract_subtasks',
          });
          const message =
            locale === 'en'
              ? `Task created with ${subtasks.length} subtasks`
              : `Tarea creada con ${subtasks.length} subtareas`;
          setSelectionStatusMessage(message);
          onNotify?.({ tone: 'success', title: message });
        } else if (action === 'summarize') {
          const summaryText = (result.summary ?? result.text ?? '').trim();
          if (summaryText.length > 0) {
            const prefix = locale === 'en' ? 'Summary' : 'Resumen';
            const summaryBlockquote = `> ${prefix}: ${summaryText}`;
            const isSameActiveNote = noteIdRef.current === targetNoteId;
            const baseMarkdown =
              isSameActiveNote && editor && !editor.isDestroyed
                ? editorJsonToMarkdown(editor.getJSON())
                : targetNoteMarkdownSnapshot;
            const nextMarkdown =
              baseMarkdown.trim().length > 0
                ? `${baseMarkdown.trimEnd()}\n\n${summaryBlockquote}`
                : summaryBlockquote;

            if (isSameActiveNote && editor && !editor.isDestroyed) {
              lastEmittedRef.current = { noteId: targetNoteId, markdown: nextMarkdown };
              editor.commands.setContent(markdownToEditorHtml(nextMarkdown), {
                emitUpdate: false,
              });
            }

            onUpdateNote(
              targetNoteId,
              {
                title: deriveNoteTitle(nextMarkdown),
                body: nextMarkdown,
              },
              { immediate: true },
            );

            appendLocalAiActivity(userId, {
              noteId: targetNoteId,
              userId,
              actionType: 'text_extract',
              status: 'completed',
              creditsCharged: result.creditsCharged,
              modelId: result.modelId,
              itemsCreated: 1,
              itemsAccepted: 1,
              summary: summaryText,
              mode: result.source,
              quickAction: 'summarize',
            });

            const message = locale === 'en' ? 'Summary added to note' : 'Resumen añadido a la nota';
            setSelectionStatusMessage(message);
            onNotify?.({ tone: 'success', title: message });
          }
        }

        if (result.source === 'remote' && result.creditsCharged > 0) {
          void refreshCredits().catch(() => undefined);
        }

        if (noteIdRef.current === targetNoteId) {
          setSelectionState(null);
        }
      } catch (error) {
        if (isAiQuotaError(error)) {
          appendLocalAiActivity(userId, {
            noteId: targetNoteId,
            userId,
            actionType: 'text_extract',
            status: 'failed',
            creditsCharged: 0,
            modelId: null,
            itemsCreated: 0,
            summary: null,
            errorCode: 'INSUFFICIENT_CREDITS',
            mode: 'remote',
            quickAction: action,
          });
          const message =
            locale === 'en'
              ? 'No AI credits available — your note was saved'
              : 'Sin créditos de IA disponibles — tu nota se guardó';
          setSelectionStatusMessage(message);
          onNotify?.({ tone: 'warning', title: message });
        } else {
          const errorCode = isAiRemoteError(error) ? error.code : 'INTERNAL_ERROR';
          const message = isAiRemoteError(error)
            ? error.message
            : locale === 'en'
              ? 'AI action failed on the server. Please try again.'
              : 'No se pudo completar la acción de IA en el servidor. Intenta de nuevo.';
          appendLocalAiActivity(userId, {
            noteId: targetNoteId,
            userId,
            actionType: 'text_extract',
            status: 'failed',
            creditsCharged: 0,
            modelId: null,
            itemsCreated: 0,
            summary: message,
            errorCode,
            mode: 'remote',
            quickAction: action,
          });
          setSelectionStatusMessage(message);
          onNotify?.({ tone: 'danger', title: message });
        }
      } finally {
        pendingQuickActionRef.current = null;
        setPendingQuickAction(null);
      }
    },
    [
      addTask,
      apiClient.baseUrl,
      editor,
      ensureNoteId,
      flushPendingSerialization,
      isAuthenticated,
      isOnline,
      locale,
      note,
      onNotify,
      onUpdateNote,
      refreshCredits,
      userId,
    ],
  );

  const handleToggleAi = useCallback(() => {
    flushPendingSerialization();
    const nextChecked = !(note?.aiEnabled ?? false);
    if (!noteIdRef.current) {
      const created = onCreateNote({ aiEnabled: nextChecked });
      noteIdRef.current = created.id;
      return;
    }
    onUpdateNote(noteIdRef.current, { aiEnabled: nextChecked }, { immediate: true });
  }, [flushPendingSerialization, note?.aiEnabled, onCreateNote, onUpdateNote]);

  const handleTogglePin = useCallback(() => {
    if (!note) {
      return;
    }
    const nextPinned = !note.pinned;
    if (onTogglePinNote) {
      onTogglePinNote(note.id, nextPinned);
    } else {
      onUpdateNote(note.id, { pinned: nextPinned }, { immediate: true });
    }
  }, [note, onTogglePinNote, onUpdateNote]);

  const handleToggleArchive = useCallback(() => {
    if (!note) {
      return;
    }
    const nextArchived = !note.archived;
    if (onToggleArchiveNote) {
      onToggleArchiveNote(note.id, nextArchived);
    } else {
      onUpdateNote(note.id, { archived: nextArchived }, { immediate: true });
    }
  }, [note, onToggleArchiveNote, onUpdateNote]);

  const handleOpenAttachment = useCallback(
    (attachment: WorkspaceAttachment) => {
      if (attachment.kind === 'audio') {
        const isSameAudio = activeAudioAttachment?.id === attachment.id;
        setActiveAudioId(attachment.id);
        setVoicePanelOpen(true);
        if (voiceStatus === 'recorded') {
          discardVoice();
        }
        const audioEl = audioRef.current;
        if (audioEl && isSameAudio && attachment.contentUrl) {
          if (isPlayingAudio) {
            safePauseAudio(audioEl);
            setIsPlayingAudio(false);
          } else {
            void audioEl
              .play()
              .then(() => setIsPlayingAudio(true))
              .catch(() => setIsPlayingAudio(false));
          }
        } else {
          pendingAutoPlayIdRef.current = attachment.id;
        }
        return;
      }

      setPreviewImageError(false);
      setPreviewAttachment(attachment);
    },
    [activeAudioAttachment?.id, discardVoice, isPlayingAudio, voiceStatus],
  );

  const syncBadge = getSyncBadge(
    syncSnapshot,
    isOnline,
    isSaving,
    isAiAnalyzing,
    pendingNoteAttachments,
    t,
    locale,
  );

  const isRecorderActive =
    voiceRecorder.status === 'recording' ||
    voiceRecorder.status === 'paused' ||
    voiceRecorder.status === 'error';

  const showVoiceCapsule = voicePanelOpen || isRecorderActive || activeAudioAttachment !== null;

  let capsuleState: VoiceCapsuleState = 'idle';
  let capsuleDuration = voiceRecorder.durationSeconds;
  let capsuleAudioUrl: string | undefined;

  if (voiceRecorder.status === 'recording') {
    capsuleState = 'recording';
  } else if (voiceRecorder.status === 'paused') {
    capsuleState = 'paused';
  } else if (voiceRecorder.status === 'error') {
    capsuleState = 'error';
  } else if (activeAudioAttachment !== null) {
    capsuleAudioUrl = activeAudioAttachment.contentUrl;
    capsuleDuration = activeAudioAttachment.durationSeconds ?? voiceRecorder.durationSeconds;
    if (activeAudioAttachment.status === 'uploading') {
      capsuleState = 'uploading';
    } else {
      capsuleState = isPlayingAudio ? 'playing' : 'recorded';
    }
  } else if (voiceRecorder.status === 'recorded') {
    capsuleState = 'recorded';
  }

  const isRecordingOrPaused =
    voiceRecorder.status === 'recording' || voiceRecorder.status === 'paused';
  const aiEnabled = note?.aiEnabled ?? false;
  const focusgroupAttrs = { focusgroup: 'toolbar wrap' } as Record<string, string>;

  return (
    <section
      className="cedar-notes-editor"
      aria-label={note?.title?.trim() || t('nav.notes')}
      onPaste={handlePaste}
    >
      {/* ── Seamless borderless floating toolbar above the unified matte note surface ── */}
      <header className="cedar-note-toolbar">
        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label={copy.toolbarLabel}
          aria-controls={editorRegionId}
          className="cedar-note-toolbar__start"
          {...focusgroupAttrs}
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={copy.blockMenuLabel}
                title={copy.blockMenuLabel}
                className="cedar-note-toolbar__format-trigger cedar-pressable"
              >
                <span>{copy.blockLabels[toolbarState.activeBlock]}</span>
                <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>

            <DropdownMenuContent align="start">
              <DropdownMenuItem
                icon={<Type size={16} strokeWidth={1.5} />}
                onSelect={() => handleApplyBlockFormat('paragraph')}
              >
                {copy.blockLabels.paragraph}
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<Heading1 size={16} strokeWidth={1.5} />}
                shortcut="#"
                onSelect={() => handleApplyBlockFormat('h1')}
              >
                {copy.blockLabels.h1}
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<Heading2 size={16} strokeWidth={1.5} />}
                shortcut="##"
                onSelect={() => handleApplyBlockFormat('h2')}
              >
                {copy.blockLabels.h2}
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<Heading3 size={16} strokeWidth={1.5} />}
                shortcut="###"
                onSelect={() => handleApplyBlockFormat('h3')}
              >
                {copy.blockLabels.h3}
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<Quote size={16} strokeWidth={1.5} />}
                shortcut=">"
                onSelect={() => handleApplyBlockFormat('quote')}
              >
                {copy.blockLabels.quote}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <hr
            aria-orientation="vertical"
            className="cedar-note-toolbar__sep cedar-note-toolbar__sep--history"
          />

          <fieldset
            aria-label={copy.historyGroupLabel}
            className="cedar-note-toolbar__group cedar-note-toolbar__group--history"
          >
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              disabled={!toolbarState.canUndo}
              aria-label={copy.undoEdit}
              title={copy.undoEdit}
              icon={<Undo2 size={15} strokeWidth={1.65} />}
              onMouseDown={keepEditorFocusOnMouseDown}
              onClick={() => editor?.chain().focus().undo().run()}
            />
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              disabled={!toolbarState.canRedo}
              aria-label={copy.redoEdit}
              title={copy.redoEdit}
              icon={<Redo2 size={15} strokeWidth={1.65} />}
              onMouseDown={keepEditorFocusOnMouseDown}
              onClick={() => editor?.chain().focus().redo().run()}
            />
          </fieldset>

          <hr aria-orientation="vertical" className="cedar-note-toolbar__sep" />

          <fieldset aria-label={copy.formatGroupLabel} className="cedar-note-toolbar__group">
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              active={toolbarState.bold}
              aria-pressed={toolbarState.bold}
              aria-label={copy.bold}
              title={copy.bold}
              icon={<Bold size={15} strokeWidth={1.75} />}
              onMouseDown={keepEditorFocusOnMouseDown}
              onClick={() => editor?.chain().focus().toggleBold().run()}
            />
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              active={toolbarState.italic}
              aria-pressed={toolbarState.italic}
              aria-label={copy.italic}
              title={copy.italic}
              icon={<Italic size={15} strokeWidth={1.75} />}
              onMouseDown={keepEditorFocusOnMouseDown}
              onClick={() => editor?.chain().focus().toggleItalic().run()}
            />
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              active={toolbarState.underline}
              aria-pressed={toolbarState.underline}
              aria-label={copy.underline}
              title={copy.underline}
              icon={<UnderlineIcon size={15} strokeWidth={1.75} />}
              onMouseDown={keepEditorFocusOnMouseDown}
              onClick={() => editor?.chain().focus().toggleUnderline().run()}
            />
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              active={toolbarState.strike}
              aria-pressed={toolbarState.strike}
              aria-label={copy.strike}
              title={copy.strike}
              icon={<Strikethrough size={15} strokeWidth={1.75} />}
              onMouseDown={keepEditorFocusOnMouseDown}
              onClick={() => editor?.chain().focus().toggleStrike().run()}
            />
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              active={toolbarState.bulletList}
              aria-pressed={toolbarState.bulletList}
              aria-label={copy.bulletList}
              title={copy.bulletList}
              icon={<List size={15} strokeWidth={1.75} />}
              onMouseDown={keepEditorFocusOnMouseDown}
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
            />
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              active={toolbarState.orderedList}
              aria-pressed={toolbarState.orderedList}
              aria-label={copy.numberedList}
              title={copy.numberedList}
              icon={<ListOrdered size={15} strokeWidth={1.75} />}
              onMouseDown={keepEditorFocusOnMouseDown}
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            />
          </fieldset>

          <hr aria-orientation="vertical" className="cedar-note-toolbar__sep" />

          <fieldset aria-label={copy.captureGroupLabel} className="cedar-note-toolbar__group">
            <span className="cedar-note-toolbar__attach-wrap">
              <IconButton
                variant="ghost"
                size="sm"
                shape="squircle"
                aria-label={t('notes.attachImage')}
                title={t('notes.attachImage')}
                icon={<ImageIcon size={15} strokeWidth={1.5} />}
                onClick={() => imageInputRef.current?.click()}
              />
              {imageCount > 0 ? (
                <span className="cedar-note-toolbar__attach-count cedar-tabular" aria-hidden="true">
                  {imageCount}/{ATTACHMENT_LIMITS.MAX_IMAGES_PER_NOTE}
                </span>
              ) : null}
            </span>

            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              aria-label={t('notes.attachPdf')}
              title={t('notes.attachPdf')}
              icon={<FileText size={15} strokeWidth={1.5} />}
              onClick={() => pdfInputRef.current?.click()}
            />

            <IconButton
              variant={isRecordingOrPaused ? 'secondary' : 'ghost'}
              size="sm"
              shape="squircle"
              active={isRecordingOrPaused}
              aria-pressed={isRecordingOrPaused}
              aria-label={isRecordingOrPaused ? t('notes.stopRecording') : t('notes.recordVoice')}
              title={isRecordingOrPaused ? t('notes.stopRecording') : t('notes.recordVoice')}
              icon={<Mic size={15} strokeWidth={1.5} />}
              className={cn(isRecordingOrPaused && 'cedar-note-toolbar__voice-btn--active')}
              onClick={handleOpenVoiceControl}
            />
          </fieldset>

          <input
            ref={imageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            tabIndex={-1}
            aria-label={t('notes.attachImage')}
            data-testid="notes-image-file-input"
            className="sr-only"
            onChange={handleImageFileChange}
          />

          <input
            ref={pdfInputRef}
            type="file"
            accept="application/pdf"
            tabIndex={-1}
            aria-label={t('notes.attachPdf')}
            data-testid="notes-pdf-file-input"
            className="sr-only"
            onChange={handlePdfFileChange}
          />
        </div>

        <div className="cedar-note-toolbar__end">
          <output
            data-testid="notes-sync-badge"
            data-sync-state={syncBadge.state}
            title={syncBadge.label}
            className="cedar-note-toolbar__sync"
          >
            <span
              className="cedar-note-toolbar__sync-dot"
              data-sync-state={syncBadge.state}
              aria-hidden="true"
            />
            <span
              className={cn(
                'cedar-note-toolbar__sync-label',
                syncBadge.state === 'saved' && 'sr-only',
              )}
            >
              {syncBadge.label}
            </span>
          </output>

          {notesSwitcher}

          {mobileTasksTrigger}

          <IconButton
            variant="ghost"
            size="sm"
            shape="squircle"
            aria-label={t('notes.newNote')}
            title={`${t('notes.newNote')} (N)`}
            icon={<Plus size={15} strokeWidth={1.65} />}
            className="cedar-no-motion"
            onClick={() => onCreateNote()}
          />

          <button
            type="button"
            role="switch"
            aria-checked={aiEnabled}
            aria-label={t('notes.planWithAi')}
            title={t('notes.planWithAi')}
            data-active={aiEnabled ? 'true' : undefined}
            className="cedar-note-toolbar__ai-toggle cedar-pressable"
            onClick={handleToggleAi}
          >
            <Sparkles size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="cedar-note-toolbar__ai-label">{copy.aiShortLabel}</span>
            {aiEnabled ? <span className="cedar-note-toolbar__ai-dot" aria-hidden="true" /> : null}
          </button>

          <IconButton
            variant="ghost"
            size="sm"
            shape="squircle"
            disabled={note === null}
            active={Boolean(note?.pinned)}
            aria-pressed={Boolean(note?.pinned)}
            aria-label={note?.pinned ? copy.unpinNote : copy.pinNote}
            title={note?.pinned ? copy.unpinNote : copy.pinNote}
            icon={
              note?.pinned ? (
                <PinOff size={15} strokeWidth={1.5} />
              ) : (
                <Pin size={15} strokeWidth={1.5} />
              )
            }
            onClick={handleTogglePin}
          />

          <IconButton
            variant="ghost"
            size="sm"
            shape="squircle"
            disabled={note === null}
            active={Boolean(note?.archived)}
            aria-pressed={Boolean(note?.archived)}
            aria-label={note?.archived ? copy.unarchiveNote : copy.archiveNote}
            title={note?.archived ? copy.unarchiveNote : copy.archiveNote}
            icon={
              note?.archived ? (
                <ArchiveRestore size={15} strokeWidth={1.5} />
              ) : (
                <Archive size={15} strokeWidth={1.5} />
              )
            }
            onClick={handleToggleArchive}
          />

          <IconButton
            variant="ghost"
            size="sm"
            shape="squircle"
            disabled={note === null}
            aria-label={t('notes.deleteNote')}
            title={t('notes.deleteNote')}
            icon={<Trash2 size={15} strokeWidth={1.5} />}
            onClick={() => {
              if (note) {
                onDeleteNote(note.id);
              }
            }}
          />
        </div>
      </header>

      {/* ── Unified full-height matte rich-text document canvas (NO separate Title box) ── */}
      <div
        ref={canvasRef}
        className={cn(
          'cedar-note-canvas cedar-scroll-contain',
          isDragOver && 'cedar-note-canvas--drag-over',
        )}
        data-testid="note-canvas"
        onMouseDown={handleCanvasSurfaceClick}
        onScroll={handleCanvasScroll}
        onDragEnter={handleCanvasDragEnter}
        onDragOver={handleCanvasDragOver}
        onDragLeave={handleCanvasDragLeave}
        onDrop={handleCanvasDrop}
      >
        {isDragOver ? (
          <div className="cedar-note-canvas__drop-hint" aria-live="polite">
            <Upload size={16} strokeWidth={1.5} aria-hidden="true" />
            <span>{copy.dropFilesHint}</span>
          </div>
        ) : null}
        {isInitialLoading ? (
          <div
            className="cedar-note-canvas__loading"
            aria-busy="true"
            aria-label={t('common.loading')}
          >
            <Skeleton variant="text" width="42%" height={24} />
            <Skeleton variant="text" width="88%" height={16} />
            <Skeleton variant="text" width="76%" height={16} />
            <Skeleton variant="text" width="60%" height={16} />
          </div>
        ) : (
          <div className="cedar-note-canvas__inner">
            {note?.aiStatus === 'quota_blocked' ? (
              <output
                aria-live="polite"
                data-testid="quota-blocked-banner"
                className="cedar-notes-editor__notice cedar-notes-editor__notice--warning cedar-flow-in"
              >
                <AlertCircle
                  size={16}
                  strokeWidth={1.5}
                  aria-hidden="true"
                  className="cedar-notes-editor__notice-icon"
                />
                <span className="cedar-notes-editor__notice-text">{copy.quotaBannerText}</span>
                <Badge size="sm" tone="warning">
                  {copy.noCreditsChip}
                </Badge>
              </output>
            ) : null}

            {note?.conflictCopyBody ? (
              <output
                data-testid="conflict-backup-banner"
                className="cedar-notes-editor__notice cedar-flow-in"
              >
                <AlertCircle
                  size={16}
                  strokeWidth={1.5}
                  aria-hidden="true"
                  className="cedar-notes-editor__notice-icon"
                />
                <span className="cedar-notes-editor__notice-text">
                  {t('notes.conflictBackupLabel')}
                </span>
                <Button variant="secondary" size="sm" onClick={() => setConflictDialogOpen(true)}>
                  {copy.viewConflictCopy}
                </Button>
              </output>
            ) : null}

            {highlightedQuote && !inlineQuoteMatched ? (
              <output
                data-testid="highlighted-source-quote"
                className="cedar-note-canvas__quote-highlight cedar-flow-in"
              >
                <Quote size={14} strokeWidth={1.5} aria-hidden="true" />
                <span className="sr-only">{copy.linkedQuoteLabel}: </span>
                <span className="cedar-note-canvas__quote-text">“{highlightedQuote}”</span>
              </output>
            ) : null}

            <div className="cedar-tiptap-wrap">
              <EditorContent editor={editor} />
            </div>

            {onSubmitCaretFeedback ? (
              <NoteCaretFeedback
                editor={editor}
                containerRef={canvasRef}
                enabled={Boolean(note?.aiEnabled)}
                hasContent={Boolean(
                  note && (note.body.trim().length > 0 || (note.title?.trim().length ?? 0) > 0),
                )}
                isSubmitting={isSubmittingCaretFeedback}
                locale={locale}
                onSubmitInstruction={onSubmitCaretFeedback}
              />
            ) : null}

            {note?.transcript ? (
              <div className="cedar-notes-editor__transcript cedar-flow-in">
                <p className="cedar-notes-editor__section-label">{copy.transcriptHeading}</p>
                <p className="cedar-notes-editor__transcript-text">{note.transcript}</p>
              </div>
            ) : null}

            {showVoiceCapsule ? (
              <div className="cedar-notes-editor__voice-slot cedar-flow-in">
                <VoiceCapsule
                  state={capsuleState}
                  durationSeconds={capsuleDuration}
                  playbackSeconds={
                    capsuleState === 'playing' || capsuleState === 'recorded'
                      ? playbackSeconds
                      : undefined
                  }
                  maxDurationSeconds={ATTACHMENT_LIMITS.MAX_VOICE_SECONDS}
                  levels={voiceRecorder.levels}
                  audioUrl={undefined}
                  data-has-audio={capsuleAudioUrl ? 'true' : undefined}
                  labels={VOICE_CAPSULE_LABELS[locale]}
                  errorMessage={
                    voiceRecorder.error
                      ? getVoiceRecorderErrorMessage(voiceRecorder.error.code, locale)
                      : undefined
                  }
                  onStart={() => {
                    ensureNoteId();
                    setVoicePanelOpen(true);
                    void voiceRecorder.start();
                  }}
                  onPause={voiceRecorder.pause}
                  onResume={voiceRecorder.resume}
                  onStop={() => void voiceRecorder.stop()}
                  onPlayToggle={() => void handleTogglePlayAudio()}
                  onDiscard={() => {
                    if (isRecorderActive) {
                      const hadAudioDuration = voiceRecorder.durationSeconds > 0;
                      voiceRecorder.discard();
                      if (hadAudioDuration) {
                        onNotify?.({
                          tone: 'neutral',
                          title: copy.recordingCancelledNotice,
                        });
                      }
                      if (activeAudioAttachment === null) {
                        setVoicePanelOpen(false);
                      }
                    } else if (activeAudioAttachment !== null && note) {
                      handleRemoveAttachmentWithUndo(activeAudioAttachment);
                      if (audioAttachments.length <= 1) {
                        setVoicePanelOpen(false);
                      }
                    } else {
                      setVoicePanelOpen(false);
                    }
                  }}
                />
                {capsuleAudioUrl ? (
                  <audio ref={audioRef} src={capsuleAudioUrl} preload="metadata" hidden>
                    <track kind="captions" />
                  </audio>
                ) : null}
              </div>
            ) : null}

            {attachments.length > 0 ? (
              <section
                className="cedar-notes-editor__attachments cedar-flow-in"
                aria-labelledby={attachmentsHeadingId}
              >
                <p id={attachmentsHeadingId} className="cedar-notes-editor__section-label">
                  {copy.attachmentsHeading}
                </p>
                <div className="cedar-notes-editor__attachments-grid">
                  {attachments.map((attachment) => (
                    <AttachmentCard
                      key={attachment.id}
                      kind={attachment.kind}
                      fileName={attachment.fileName}
                      sizeBytes={attachment.sizeBytes}
                      status={attachment.status}
                      previewUrl={attachment.kind === 'image' ? attachment.contentUrl : undefined}
                      pageCount={attachment.pageCount}
                      durationSeconds={attachment.durationSeconds}
                      locale={locale}
                      labels={ATTACHMENT_CARD_LABELS[locale]}
                      onOpen={() => handleOpenAttachment(attachment)}
                      onRemove={() => {
                        handleRemoveAttachmentWithUndo(attachment);
                      }}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {note?.aiEnabled ? (
              note.aiStatus === 'processing' ? (
                <div
                  className="cedar-notes-editor__ai-processing cedar-flow-in"
                  aria-label={t('notes.planWithAi')}
                >
                  <ThinkingStatus state="thinking" label={`${t('ai.analyzing')}…`} />
                </div>
              ) : (
                <output className="sr-only" aria-live="polite">
                  {copy.aiStripLabel}
                </output>
              )
            ) : null}
          </div>
        )}
      </div>

      <AiSelectionBar
        selectedText={selectionState?.text ?? ''}
        anchorRect={selectionState?.anchorRect ?? null}
        visible={selectionState !== null}
        locale={locale}
        pendingAction={pendingQuickAction}
        statusAnnouncement={selectionStatusMessage}
        onSelectAction={(action, text) => void handleSelectionQuickAction(action, text)}
        onDismiss={() => setSelectionState(null)}
      />

      <ModalDialog
        open={previewAttachment !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewAttachment(null);
            setPreviewImageError(false);
          }
        }}
        size="lg"
        title={previewAttachment?.fileName ?? ''}
        description={
          previewAttachment ? formatStorageBytes(previewAttachment.sizeBytes, locale) : undefined
        }
        closeLabel={t('common.close')}
      >
        {previewAttachment?.kind === 'image' && previewAttachment.contentUrl ? (
          previewImageError ? (
            <output className="cedar-notes-editor__preview-fallback">
              <ImageIcon size={24} strokeWidth={1.5} aria-hidden="true" />
              <p className="cedar-notes-editor__preview-fallback-title">
                {copy.imagePreviewErrorTitle}
              </p>
              <p className="cedar-notes-editor__preview-pdf-meta">
                {previewAttachment.fileName} ·{' '}
                {formatStorageBytes(previewAttachment.sizeBytes, locale)}
              </p>
              <Button variant="secondary" size="sm" onClick={() => setPreviewImageError(false)}>
                {copy.imagePreviewRetry}
              </Button>
            </output>
          ) : (
            <img
              src={previewAttachment.contentUrl}
              alt={previewAttachment.fileName}
              width={previewAttachment.widthPx ?? 800}
              height={previewAttachment.heightPx ?? 600}
              className="cedar-notes-editor__preview-img"
              onError={() => setPreviewImageError(true)}
            />
          )
        ) : previewAttachment?.kind === 'pdf' && previewAttachment.contentUrl ? (
          <div className="cedar-notes-editor__preview-pdf">
            <p className="cedar-notes-editor__preview-pdf-meta">
              {previewAttachment.fileName} ·{' '}
              {formatStorageBytes(previewAttachment.sizeBytes, locale)}
            </p>
            <a
              href={previewAttachment.contentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="cedar-notes-editor__preview-link"
            >
              {copy.openExternalLabel}
            </a>
          </div>
        ) : null}
      </ModalDialog>

      <ModalDialog
        open={conflictDialogOpen && Boolean(note?.conflictCopyBody)}
        onOpenChange={setConflictDialogOpen}
        size="lg"
        title={copy.conflictDialogTitle}
        description={copy.conflictDialogDesc}
        closeLabel={t('common.close')}
      >
        <div className="cedar-conflict-dialog">
          <pre className="cedar-conflict-dialog__body cedar-scroll-contain">
            {note?.conflictCopyBody ?? ''}
          </pre>
          <div className="cedar-conflict-dialog__actions">
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Copy size={14} strokeWidth={1.5} aria-hidden="true" />}
              onClick={() => void handleCopyConflictText()}
            >
              {copy.copyConflictAction}
            </Button>
            <Button
              variant="primary"
              size="sm"
              leftIcon={<FilePlus2 size={14} strokeWidth={1.5} aria-hidden="true" />}
              onClick={handleAppendConflictToNote}
            >
              {copy.appendConflictAction}
            </Button>
            <Button variant="ghost" size="sm" onClick={handleDismissConflictNotice}>
              {copy.dismissConflictAction}
            </Button>
          </div>
        </div>
      </ModalDialog>
    </section>
  );
});
