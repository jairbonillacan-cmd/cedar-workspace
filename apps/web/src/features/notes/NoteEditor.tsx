import type { Note } from '@cedar/domain';
import { TAG_SLUG_MAX_LENGTH, normalizeTagSlug } from '@cedar/domain/constants';
import type { SyncSnapshot } from '@cedar/sync-core';
import { Badge, type BadgeTone, Button, IconButton, Skeleton, ThinkingStatus, cn } from '@cedar/ui';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { type Editor, EditorContent, useEditor, useEditorState } from '@tiptap/react';
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  Quote,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  type ChangeEvent,
  type ClipboardEvent,
  type ComponentType,
  type DragEvent,
  type MouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useAuthState, useCredits } from '../../lib/auth-context';
import { useApiClient } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import { useOptionalRouter } from '../../lib/router';
import { addDaysToDateIso, toLocalDateIso } from '../calendar/calendar-date-utils';
import type { AiSelectionBarProps, SelectionAnchorRect } from './AiSelectionBar';
import type { NoteAttachmentsSectionProps } from './NoteAttachmentsSection';
import type { NoteCaretFeedbackProps } from './NoteCaretFeedback';
import type { NoteEditorDialogsProps } from './NoteEditorDialogs';
import { NoteFormattingToolbar } from './NoteFormattingToolbar';
import type { NoteMoreActionsMenuProps } from './NoteMoreActionsMenu';
import type { NoteTranscriptSectionProps } from './NoteTranscriptSection';
import type { NoteVoiceDockProps, VoicePlayRequest } from './NoteVoiceDock';
import { appendLocalAiActivity } from './aiActivityStorage';
import { type SelectionQuickActionType, isAiQuotaError, isAiRemoteError } from './aiErrors';
import { createCedarEditorExtensions } from './editorExtensions';
import {
  composeInitialNoteMarkdown,
  deriveNoteTitle,
  editorJsonToMarkdown,
  markdownToEditorHtml,
} from './noteMarkdown';
import type { NoteQuoteHoverStore } from './noteQuoteHoverStore';
import {
  type LinkedSourceQuoteItem,
  SOURCE_QUOTES_META_KEY,
  SourceQuotesExtension,
  hasInlineQuoteMatch,
} from './sourceQuotesExtension';
import {
  type CreateNoteOptions,
  type NoteUpdatePatch,
  type WorkspaceAttachment,
  normalizeNoteTagSlugs,
} from './useNotesWorkspace';
import type { UseVoiceRecorderOptions, VoiceRecordingResult } from './useVoiceRecorder';
import {
  type CreateWorkspaceTaskInput,
  type WorkspaceTaskItem,
  readStoredWorkspaceTasks,
  writeStoredWorkspaceTasks,
} from './useWorkspaceTasks';

let noteVoiceDockPromise: Promise<{ default: ComponentType<NoteVoiceDockProps> }> | null = null;
const loadNoteVoiceDock = () => {
  if (!noteVoiceDockPromise) {
    noteVoiceDockPromise = import('./NoteVoiceDock').then((module) => ({
      default: module.NoteVoiceDock,
    }));
  }
  return noteVoiceDockPromise;
};
const LazyNoteVoiceDock = lazy(loadNoteVoiceDock);

const LazyAiSelectionBar = lazy(() =>
  import('./AiSelectionBar').then((module) => ({
    default: module.AiSelectionBar as ComponentType<AiSelectionBarProps>,
  })),
);

let noteCaretFeedbackPromise: Promise<{ default: ComponentType<NoteCaretFeedbackProps> }> | null =
  null;
const loadNoteCaretFeedback = () => {
  if (!noteCaretFeedbackPromise) {
    noteCaretFeedbackPromise = Promise.all([
      import('./NoteCaretFeedback'),
      import('./AiFeatures.css'),
    ]).then(([module]) => ({
      default: module.NoteCaretFeedback as ComponentType<NoteCaretFeedbackProps>,
    }));
  }
  return noteCaretFeedbackPromise;
};
const LazyNoteCaretFeedback = lazy(loadNoteCaretFeedback);

let aiExtractionEnginePromise: Promise<typeof import('./aiExtractionEngine')> | null = null;
const loadAiExtractionEngine = () => {
  if (!aiExtractionEnginePromise) {
    aiExtractionEnginePromise = import('./aiExtractionEngine');
  }
  return aiExtractionEnginePromise;
};

let noteMoreActionsMenuPromise: Promise<{
  default: ComponentType<NoteMoreActionsMenuProps>;
}> | null = null;
const loadNoteMoreActionsMenu = () => {
  if (!noteMoreActionsMenuPromise) {
    noteMoreActionsMenuPromise = import('./NoteMoreActionsMenu').then((module) => ({
      default: module.NoteMoreActionsMenu,
    }));
  }
  return noteMoreActionsMenuPromise;
};
const LazyNoteMoreActionsMenu = lazy(loadNoteMoreActionsMenu);

const LazyNoteEditorDialogs = lazy(() =>
  import('./NoteEditorDialogs').then((module) => ({
    default: module.NoteEditorDialogs as ComponentType<NoteEditorDialogsProps>,
  })),
);

const LazyNoteTranscriptSection = lazy(() =>
  import('./NoteTranscriptSection').then((module) => ({
    default: module.NoteTranscriptSection as ComponentType<NoteTranscriptSectionProps>,
  })),
);

const LazyNoteAttachmentsSection = lazy(() =>
  import('./NoteAttachmentsSection').then((module) => ({
    default: module.NoteAttachmentsSection as ComponentType<NoteAttachmentsSectionProps>,
  })),
);

const docWordCountCache = new WeakMap<ProseMirrorNode, number>();

function getDocWordCount(doc: ProseMirrorNode): number {
  const cached = docWordCountCache.get(doc);
  if (cached !== undefined) {
    return cached;
  }
  const plain = doc.textBetween(0, doc.content.size, ' ', ' ');
  const count = countWordsFromText(plain);
  docWordCountCache.set(doc, count);
  return count;
}

function formatQuotaResetHint(
  resetAt: string | null | undefined,
  locale: 'es' | 'en',
): string | null {
  if (!resetAt) {
    return null;
  }
  const date = new Date(resetAt);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const formatted = getShortDateFormatter(locale).format(date).replace(/\.$/, '');
  return locale === 'en' ? `Resets ${formatted}` : `Se renuevan el ${formatted}`;
}

const NoteQuotaBlockedBanner = memo(function NoteQuotaBlockedBanner({
  locale,
  bannerText,
  noCreditsChip,
  viewCreditsLabel,
}: {
  readonly locale: 'es' | 'en';
  readonly bannerText: string;
  readonly noCreditsChip: string;
  readonly viewCreditsLabel: string;
}): ReactNode {
  const credits = useCredits();
  const router = useOptionalRouter();
  const resetHint = formatQuotaResetHint(credits?.resetAt, locale);

  return (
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
      <span className="cedar-notes-editor__notice-text">
        <span>{bannerText}</span>
        {resetHint ? (
          <span className="cedar-notes-editor__notice-reset" data-testid="quota-reset-hint">
            {resetHint}
          </span>
        ) : null}
      </span>
      <span className="cedar-notes-editor__quota-actions">
        <Badge size="sm" tone="warning">
          {noCreditsChip}
        </Badge>
        <button
          type="button"
          data-testid="quota-view-credits-btn"
          className="cedar-notes-editor__quota-cta cedar-pressable"
          onClick={() => router?.push('/settings', { query: { tab: 'credits' } })}
        >
          {viewCreditsLabel}
        </button>
      </span>
    </output>
  );
});

const NOOP_HOVER_SUBSCRIBE = () => () => undefined;

const NoteHighlightedQuoteBanner = memo(function NoteHighlightedQuoteBanner({
  quoteHoverStore,
  highlightedQuote,
  editor,
  label,
}: {
  readonly quoteHoverStore?: NoteQuoteHoverStore;
  readonly highlightedQuote: string | null;
  readonly editor: Editor | null;
  readonly label: string;
}): ReactNode {
  const subscribe = quoteHoverStore ? quoteHoverStore.subscribe : NOOP_HOVER_SUBSCRIBE;
  const getStoreQuote = useCallback(
    () => quoteHoverStore?.getSnapshot().quote ?? null,
    [quoteHoverStore],
  );
  const storeQuote = useSyncExternalStore(subscribe, getStoreQuote, getStoreQuote);
  const activeQuote = highlightedQuote ?? storeQuote;
  const editorDoc = editor !== null && !editor.isDestroyed ? editor.state.doc : null;
  const inlineQuoteMatched = useMemo(
    () =>
      activeQuote !== null && editorDoc !== null
        ? hasInlineQuoteMatch(editorDoc, activeQuote)
        : false,
    [editorDoc, activeQuote],
  );

  if (!activeQuote || inlineQuoteMatched) {
    return null;
  }

  return (
    <output
      data-testid="highlighted-source-quote"
      className="cedar-note-canvas__quote-highlight cedar-flow-in"
    >
      <Quote size={14} strokeWidth={1.5} aria-hidden="true" />
      <span className="sr-only">{label}: </span>
      <span className="cedar-note-canvas__quote-text">“{activeQuote}”</span>
    </output>
  );
});

function CaretFeedbackMountSignal({
  onMounted,
  onUnmounted,
}: {
  readonly onMounted: () => void;
  readonly onUnmounted: () => void;
}): null {
  useEffect(() => {
    onMounted();
    return onUnmounted;
  }, [onMounted, onUnmounted]);
  return null;
}

function countWordsFromText(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function buildNoteExportMarkdown(note: Note | null, editorMarkdown: string): string {
  const cleanBody = editorMarkdown.trim();
  const explicitTitle = note?.title?.trim() ?? '';
  if (cleanBody.length === 0) {
    return explicitTitle.length > 0 ? `# ${explicitTitle}` : '';
  }
  if (explicitTitle.length === 0) {
    return editorMarkdown;
  }
  const derived = deriveNoteTitle(editorMarkdown);
  if (derived && derived.toLowerCase() === explicitTitle.toLowerCase()) {
    return editorMarkdown;
  }
  return `# ${explicitTitle}\n\n${editorMarkdown}`;
}

function sanitizeMarkdownFilename(rawTitle: string | null | undefined, fallback: string): string {
  const base = (rawTitle ?? '')
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return `${base.length > 0 ? base : fallback}.md`;
}

const NoteStatsFooter = memo(function NoteStatsFooter({
  editor,
  fallbackText,
  locale,
}: {
  readonly editor: Editor | null;
  readonly fallbackText: string;
  readonly locale: 'es' | 'en';
}): ReactNode {
  const wordCount =
    useEditorState({
      editor,
      selector: ({ editor: activeEditor }) => {
        if (!activeEditor || activeEditor.isDestroyed) {
          return countWordsFromText(fallbackText);
        }
        return getDocWordCount(activeEditor.state.doc);
      },
    }) ?? countWordsFromText(fallbackText);

  if (wordCount <= 0) {
    return null;
  }

  const readingMinutes = Math.max(1, Math.ceil(wordCount / 200));
  const statsText =
    locale === 'en'
      ? `${wordCount} ${wordCount === 1 ? 'word' : 'words'} · ${readingMinutes} min`
      : `${wordCount} ${wordCount === 1 ? 'palabra' : 'palabras'} · ${readingMinutes} min`;

  return (
    <footer className="cedar-note-canvas__stats cedar-tabular" data-testid="note-word-stats">
      {statsText}
    </footer>
  );
});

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
  readonly syncState?: SyncSnapshot['state'];
  readonly syncSnapshot?: SyncSnapshot;
  readonly isOnline: boolean;
  readonly isSaving: boolean;
  readonly isAiAnalyzing?: boolean;
  readonly isInitialLoading?: boolean;
  readonly focusSignal: number;
  readonly quoteHoverStore?: NoteQuoteHoverStore;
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
  readonly onReanalyzeNote?: (
    overrides?: Partial<Pick<Note, 'title' | 'body' | 'transcript'>>,
  ) => void;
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

interface SyncBadgeDisplay {
  readonly label: string;
  readonly tone: BadgeTone;
  readonly state: 'saved' | 'saving' | 'processing' | 'offline' | 'pending' | 'error';
}

function getSyncBadge(
  syncState: SyncSnapshot['state'],
  isOnline: boolean,
  isSaving: boolean,
  isAiAnalyzing: boolean,
  pendingAttachmentsCount: number,
  t: ReturnType<typeof useI18n>['t'],
  locale: 'es' | 'en',
): SyncBadgeDisplay {
  if (!isOnline || syncState === 'offline') {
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

  if (isSaving || syncState === 'syncing') {
    return {
      label: t('notes.syncSaving'),
      tone: 'neutral',
      state: 'saving',
    };
  }

  if (syncState === 'error') {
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
  syncState,
  syncSnapshot,
  isOnline,
  isSaving,
  isAiAnalyzing = false,
  isInitialLoading = false,
  focusSignal,
  quoteHoverStore,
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
  onReanalyzeNote,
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
  const { user, isAuthenticated, refreshCredits } = useAuthState();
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
  const transcriptBodyId = useId();
  const resolvedSyncState: SyncSnapshot['state'] = syncState ?? syncSnapshot?.state ?? 'idle';

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const noteIdRef = useRef<string | null>(note?.id ?? null);
  noteIdRef.current = note?.id ?? null;

  const linkedQuoteItemsRef = useRef<readonly LinkedSourceQuoteItem[]>(linkedQuoteItems);
  linkedQuoteItemsRef.current = linkedQuoteItems;
  const quoteHoverStoreRef = useRef<NoteQuoteHoverStore | undefined>(quoteHoverStore);
  quoteHoverStoreRef.current = quoteHoverStore;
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
  const [isRecordingOrPaused, setIsRecordingOrPaused] = useState(false);
  const [voiceAutoStartSeq, setVoiceAutoStartSeq] = useState(0);
  const [voiceStopSeq, setVoiceStopSeq] = useState(0);
  const [voicePlayRequest, setVoicePlayRequest] = useState<VoicePlayRequest | null>(null);
  const [voiceResetPlaybackSeq, setVoiceResetPlaybackSeq] = useState(0);
  const [caretFeedbackActive, setCaretFeedbackActive] = useState(false);
  const caretFeedbackMountedRef = useRef(false);
  const pendingCaretHotkeyRef = useRef(false);
  const [previewAttachment, setPreviewAttachment] = useState<WorkspaceAttachment | null>(null);
  const [previewImageError, setPreviewImageError] = useState(false);
  const [conflictDialogOpen, setConflictDialogOpen] = useState(false);
  const [dialogsMounted, setDialogsMounted] = useState(false);
  const [moreActionsMounted, setMoreActionsMounted] = useState(false);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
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
  const [exportStatusAnnouncement, setExportStatusAnnouncement] = useState('');
  const [isAddingTag, setIsAddingTag] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const tagInputRef = useRef<HTMLInputElement | null>(null);
  const addTagTriggerRef = useRef<HTMLButtonElement | null>(null);
  const cancelTagBlurCommitRef = useRef(false);
  const pendingTagTriggerFocusRef = useRef(false);

  const [transcriptDraft, setTranscriptDraft] = useState<string>(note?.transcript ?? '');
  const [transcriptCollapsed, setTranscriptCollapsed] = useState(false);
  const [transcriptFocused, setTranscriptFocused] = useState(false);
  const transcriptDraftRef = useRef(transcriptDraft);
  transcriptDraftRef.current = transcriptDraft;
  const transcriptSaveTimerRef = useRef<number | null>(null);
  const pendingTranscriptNoteIdRef = useRef<string | null>(null);
  const hasPendingTranscriptRef = useRef(false);
  const lastEmittedTranscriptRef = useRef<{
    readonly noteId: string | null;
    readonly transcript: string | null;
  }>({
    noteId: note?.id ?? null,
    transcript: note?.transcript ?? null,
  });

  const pendingQuickActionRef = useRef<SelectionQuickActionType | null>(null);
  const selectionStateRef = useRef(selectionState);
  selectionStateRef.current = selectionState;
  const scrollSyncRafRef = useRef<number | null>(null);
  const isRefreshingDecorationsRef = useRef(false);
  const syncSelectionRef = useRef<() => void>(() => undefined);

  const lastHandledFocusRef = useRef(0);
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
            pinNote: 'Pin note',
            unpinNote: 'Unpin note',
            archiveNote: 'Archive note',
            unarchiveNote: 'Unarchive note',
            bodyPlaceholder: 'Start writing…',
            aiShortLabel: 'AI',
            quotaBannerText: 'No credits available — your note was saved',
            noCreditsChip: 'No credits',
            viewCreditsAction: 'View credits',
            conflictAppendHeading: 'Conflict backup copy',
            aiStripLabel: 'Plan with AI enabled',
            aiStripActiveDesc: 'Suggestions appear in the right panel as you edit or re-analyze.',
            attachmentsHeading: 'Attachments',
            transcriptHeading: 'Transcript',
            insertTranscriptAction: 'Insert into note',
            reanalyzeWithAiAction: 'Re-analyze with AI',
            transcriptInsertedNotice: 'Transcript inserted into note',
            transcriptPlaceholder: 'Edit voice transcript…',
            tagsGroupLabel: 'Note tags',
            addTagLabel: 'Tag',
            addTagInputLabel: 'Add tag',
            tagPlaceholder: 'Tag…',
            removeTag: (slug: string) => `Remove tag ${slug}`,
            moreActionsLabel: 'Note actions',
            copyMarkdownAction: 'Copy Markdown',
            exportMarkdownAction: 'Export .md',
            markdownCopiedNotice: 'Markdown copied',
            markdownCopyFailedNotice: 'Could not copy Markdown',
            markdownExportedNotice: (fileName: string) => `Exported ${fileName}`,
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
            pinNote: 'Fijar nota',
            unpinNote: 'Desfijar nota',
            archiveNote: 'Archivar nota',
            unarchiveNote: 'Restaurar nota',
            bodyPlaceholder: 'Empieza a escribir…',
            aiShortLabel: 'IA',
            quotaBannerText: 'Sin créditos disponibles — tu nota se guardó',
            noCreditsChip: 'Sin créditos',
            viewCreditsAction: 'Ver créditos',
            conflictAppendHeading: 'Copia de conflicto',
            aiStripLabel: 'Planear con IA activo',
            aiStripActiveDesc:
              'Las sugerencias aparecen en el panel derecho al editar o re-analizar.',
            attachmentsHeading: 'Adjuntos',
            transcriptHeading: 'Transcripción',
            insertTranscriptAction: 'Insertar en la nota',
            reanalyzeWithAiAction: 'Re-analizar con IA',
            transcriptInsertedNotice: 'Transcripción insertada en la nota',
            transcriptPlaceholder: 'Editar transcripción de voz…',
            tagsGroupLabel: 'Etiquetas de la nota',
            addTagLabel: 'Etiqueta',
            addTagInputLabel: 'Añadir etiqueta',
            tagPlaceholder: 'Etiqueta…',
            removeTag: (slug: string) => `Eliminar etiqueta ${slug}`,
            moreActionsLabel: 'Más acciones de la nota',
            copyMarkdownAction: 'Copiar Markdown',
            exportMarkdownAction: 'Exportar .md',
            markdownCopiedNotice: 'Markdown copiado',
            markdownCopyFailedNotice: 'No se pudo copiar el Markdown',
            markdownExportedNotice: (fileName: string) => `Exportado ${fileName}`,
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
        ...createCedarEditorExtensions({
          headingLevels: [1, 2, 3],
          includeBlockquote: true,
          includeTaskList: true,
          placeholder: () => placeholderRef.current,
        }),
        SourceQuotesExtension.configure({
          getItems: () => linkedQuoteItemsRef.current,
          getLitItemId: () =>
            highlightedTaskIdRef.current ??
            quoteHoverStoreRef.current?.getSnapshot().taskId ??
            null,
          getLitQuote: () =>
            highlightedQuoteRef.current ?? quoteHoverStoreRef.current?.getSnapshot().quote ?? null,
          onHoverItem: (item) => {
            if (quoteHoverStoreRef.current) {
              if (item) {
                quoteHoverStoreRef.current.setHover(
                  item.kind === 'task' ? item.id : null,
                  item.sourceQuote,
                );
              } else {
                quoteHoverStoreRef.current.clear();
              }
            }
            onHoverLinkedItemRef.current?.(item);
          },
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
  const hasActiveTextSelectionRef = useRef(hasActiveTextSelection);
  hasActiveTextSelectionRef.current = hasActiveTextSelection;

  // Prewarm async AI extraction chunk once the user selects text for quick actions
  useEffect(() => {
    if (hasActiveTextSelection) {
      void loadAiExtractionEngine();
    }
  }, [hasActiveTextSelection]);

  const linkedQuotesKey = useMemo(
    () => linkedQuoteItems.map((item) => `${item.id}:${item.sourceQuote}`).join(';'),
    [linkedQuoteItems],
  );
  const linkedQuotesKeyRef = useRef(linkedQuotesKey);
  linkedQuotesKeyRef.current = linkedQuotesKey;

  const lastQuoteDecorationSigRef = useRef<string>('');
  const refreshQuoteDecorations = useCallback(
    (params?: {
      readonly targetEditor?: Editor | null;
      readonly noteId?: string | null;
      readonly litTaskId?: string | null;
      readonly litQuote?: string | null;
      readonly quotesKey?: string;
    }) => {
      const activeEditor = params?.targetEditor ?? editorRef.current;
      if (
        !activeEditor ||
        activeEditor.isDestroyed ||
        hasActiveTextSelectionRef.current ||
        !activeEditor.state.selection.empty
      ) {
        return;
      }
      const domSel = typeof window !== 'undefined' ? window.getSelection() : null;
      const editorDom = activeEditor.view.dom as HTMLElement;
      const hasLiveDomSelection = Boolean(
        domSel &&
          !domSel.isCollapsed &&
          domSel.rangeCount > 0 &&
          editorDom.contains(domSel.getRangeAt(0).commonAncestorContainer),
      );
      if (hasLiveDomSelection) {
        return;
      }
      const currentNoteId = params?.noteId !== undefined ? params.noteId : noteIdRef.current;
      const litTaskId =
        params?.litTaskId !== undefined
          ? params.litTaskId
          : (highlightedTaskIdRef.current ??
            quoteHoverStoreRef.current?.getSnapshot().taskId ??
            null);
      const litQuote =
        params?.litQuote !== undefined
          ? params.litQuote
          : (highlightedQuoteRef.current ??
            quoteHoverStoreRef.current?.getSnapshot().quote ??
            null);
      const quotesKey = params?.quotesKey ?? linkedQuotesKeyRef.current;
      const signature = `${currentNoteId ?? ''}|${litTaskId ?? ''}|${litQuote ?? ''}|${quotesKey}`;
      if (signature === lastQuoteDecorationSigRef.current) {
        return;
      }
      lastQuoteDecorationSigRef.current = signature;
      const { state, view } = activeEditor;
      isRefreshingDecorationsRef.current = true;
      try {
        view.dispatch(
          state.tr.setMeta(SOURCE_QUOTES_META_KEY, true).setMeta('addToHistory', false),
        );
      } finally {
        queueMicrotask(() => {
          isRefreshingDecorationsRef.current = false;
        });
      }
    },
    [],
  );

  useEffect(() => {
    if (!hasActiveTextSelection) {
      refreshQuoteDecorations({
        targetEditor: editor,
        noteId: note?.id ?? null,
        litTaskId: highlightedTaskId ?? quoteHoverStore?.getSnapshot().taskId ?? null,
        litQuote: highlightedQuote ?? quoteHoverStore?.getSnapshot().quote ?? null,
        quotesKey: linkedQuotesKey,
      });
    }
  }, [
    editor,
    hasActiveTextSelection,
    highlightedQuote,
    highlightedTaskId,
    linkedQuotesKey,
    note?.id,
    quoteHoverStore,
    refreshQuoteDecorations,
  ]);

  useEffect(() => {
    if (!quoteHoverStore) {
      return undefined;
    }
    return quoteHoverStore.subscribe(() => {
      refreshQuoteDecorations();
    });
  }, [quoteHoverStore, refreshQuoteDecorations]);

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
    if (!editor.isDestroyed) {
      lastQuoteDecorationSigRef.current = '';
      const { state, view } = editor;
      isRefreshingDecorationsRef.current = true;
      try {
        view.dispatch(
          state.tr.setMeta(SOURCE_QUOTES_META_KEY, true).setMeta('addToHistory', false),
        );
      } finally {
        queueMicrotask(() => {
          isRefreshingDecorationsRef.current = false;
        });
      }
    }
  }, [composedNoteMarkdown, currentNoteId, editor]);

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

  const handleVoiceDockClose = useCallback(() => {
    setVoicePanelOpen(false);
  }, []);

  // Reset transient overlays and voice state only when switching away from an existing note
  const previousNoteIdRef = useRef<string | null>(currentNoteId);
  useEffect(() => {
    const prevId = previousNoteIdRef.current;
    if (prevId !== currentNoteId) {
      previousNoteIdRef.current = currentNoteId;
      if (prevId !== null) {
        setActiveAudioId(null);
        setVoicePlayRequest(null);
        setIsRecordingOrPaused(false);
        setPreviewAttachment(null);
        setPreviewImageError(false);
        setConflictDialogOpen(false);
        setSelectionState(null);
        setSelectionStatusMessage(null);
        pendingTagTriggerFocusRef.current = false;
        setIsAddingTag(false);
        setTagDraft('');
        setTranscriptCollapsed(false);
        setTranscriptFocused(false);
        dragDepthRef.current = 0;
        setIsDragOver(false);
        setVoicePanelOpen(false);
      }
    }
  }, [currentNoteId]);

  const flushPendingTranscript = useCallback(
    (overrideNoteId?: string | null) => {
      if (transcriptSaveTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(transcriptSaveTimerRef.current);
        transcriptSaveTimerRef.current = null;
      }
      if (!hasPendingTranscriptRef.current) {
        return;
      }
      hasPendingTranscriptRef.current = false;
      const targetNoteId = overrideNoteId ?? pendingTranscriptNoteIdRef.current;
      pendingTranscriptNoteIdRef.current = null;
      if (!targetNoteId) {
        return;
      }
      const nextTranscript = transcriptDraftRef.current;
      lastEmittedTranscriptRef.current = { noteId: targetNoteId, transcript: nextTranscript };
      onUpdateNote(targetNoteId, { transcript: nextTranscript }, { immediate: true });
    },
    [onUpdateNote],
  );

  const flushPendingTranscriptRef = useRef(flushPendingTranscript);
  flushPendingTranscriptRef.current = flushPendingTranscript;

  // Hydrate transcript draft when switching notes or receiving external transcription updates
  const noteTranscriptValue = note?.transcript ?? null;
  useEffect(() => {
    if (hasPendingTranscriptRef.current && pendingTranscriptNoteIdRef.current !== currentNoteId) {
      flushPendingTranscriptRef.current(pendingTranscriptNoteIdRef.current);
    }

    const last = lastEmittedTranscriptRef.current;
    if (last.noteId === currentNoteId && last.transcript === noteTranscriptValue) {
      return;
    }

    lastEmittedTranscriptRef.current = {
      noteId: currentNoteId,
      transcript: noteTranscriptValue,
    };
    setTranscriptDraft(noteTranscriptValue ?? '');
  }, [currentNoteId, noteTranscriptValue]);

  useEffect(() => {
    return () => {
      flushPendingTranscriptRef.current();
    };
  }, []);

  const handleTranscriptChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const nextValue = event.currentTarget.value;
      setTranscriptDraft(nextValue);
      transcriptDraftRef.current = nextValue;
      const targetNoteId = noteIdRef.current;
      if (!targetNoteId) {
        return;
      }
      hasPendingTranscriptRef.current = true;
      pendingTranscriptNoteIdRef.current = targetNoteId;
      if (transcriptSaveTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(transcriptSaveTimerRef.current);
        transcriptSaveTimerRef.current = null;
      }
      if (typeof window === 'undefined') {
        flushPendingTranscript(targetNoteId);
        return;
      }
      transcriptSaveTimerRef.current = window.setTimeout(() => {
        transcriptSaveTimerRef.current = null;
        if (!hasPendingTranscriptRef.current) {
          return;
        }
        hasPendingTranscriptRef.current = false;
        const flushedId = pendingTranscriptNoteIdRef.current;
        pendingTranscriptNoteIdRef.current = null;
        if (!flushedId) {
          return;
        }
        const valueToSave = transcriptDraftRef.current;
        lastEmittedTranscriptRef.current = { noteId: flushedId, transcript: valueToSave };
        onUpdateNote(flushedId, { transcript: valueToSave });
      }, 220);
    },
    [flushPendingTranscript, onUpdateNote],
  );

  const handleTranscriptBlur = useCallback(() => {
    setTranscriptFocused(false);
    flushPendingTranscript();
  }, [flushPendingTranscript]);

  const handleInsertTranscriptIntoNote = useCallback(() => {
    flushPendingTranscript();
    flushPendingSerialization();
    const cleanTranscript = transcriptDraftRef.current.trim();
    if (cleanTranscript.length === 0) {
      return;
    }
    const targetNoteId = ensureNoteId();
    const currentMarkdown =
      editor && !editor.isDestroyed
        ? editorJsonToMarkdown(editor.getJSON())
        : composeInitialNoteMarkdown(note);
    const nextMarkdown =
      currentMarkdown.trim().length > 0
        ? `${currentMarkdown.trimEnd()}\n\n${cleanTranscript}`
        : cleanTranscript;

    if (editor && !editor.isDestroyed) {
      const insertHtml = markdownToEditorHtml(cleanTranscript);
      const insertTarget =
        currentMarkdown.trim().length === 0
          ? { from: 0, to: editor.state.doc.content.size }
          : editor.state.doc.content.size;
      editor.chain().insertContentAt(insertTarget, insertHtml).focus('end').run();
      if (pendingSerializeTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(pendingSerializeTimerRef.current);
        pendingSerializeTimerRef.current = null;
      }
      hasPendingSerializeRef.current = false;
      pendingSerializeNoteIdRef.current = null;
      const serialized = editorJsonToMarkdown(editor.getJSON());
      lastEmittedRef.current = { noteId: targetNoteId, markdown: serialized };
      onUpdateNote(
        targetNoteId,
        { title: deriveNoteTitle(serialized), body: serialized },
        { immediate: true },
      );
    } else {
      onUpdateNote(
        targetNoteId,
        { title: deriveNoteTitle(nextMarkdown), body: nextMarkdown },
        { immediate: true },
      );
    }

    onNotify?.({ tone: 'success', title: copy.transcriptInsertedNotice });
  }, [
    copy.transcriptInsertedNotice,
    editor,
    ensureNoteId,
    flushPendingSerialization,
    flushPendingTranscript,
    note,
    onNotify,
    onUpdateNote,
  ]);

  const handleReanalyzeTranscript = useCallback(() => {
    flushPendingTranscript();
    flushPendingSerialization();
    if (!note) {
      return;
    }
    const latestTranscript = transcriptDraftRef.current;
    lastEmittedTranscriptRef.current = { noteId: note.id, transcript: latestTranscript };
    onUpdateNote(
      note.id,
      {
        transcript: latestTranscript,
        ...(note.aiEnabled ? {} : { aiEnabled: true }),
      },
      { immediate: true },
    );
    void onFlushNoteSaveRef.current(note.id);
    onReanalyzeNote?.({ transcript: latestTranscript });
  }, [flushPendingSerialization, flushPendingTranscript, note, onReanalyzeNote, onUpdateNote]);

  const noteTags = useMemo(() => normalizeNoteTagSlugs(note?.tagSlugs ?? []), [note?.tagSlugs]);

  const commitTagsFromRawInput = useCallback(
    (rawValues: readonly string[]) => {
      const cleaned = rawValues
        .map((item) => normalizeTagSlug(item))
        .filter((slug) => slug.length > 0);
      if (cleaned.length === 0) {
        return;
      }
      const targetNoteId = ensureNoteId();
      const nextTags = normalizeNoteTagSlugs([...noteTags, ...cleaned]);
      onUpdateNote(targetNoteId, { tagSlugs: nextTags }, { immediate: true });
    },
    [ensureNoteId, noteTags, onUpdateNote],
  );

  const handleRemoveTag = useCallback(
    (slugToRemove: string) => {
      if (!note) {
        return;
      }
      const nextTags = noteTags.filter((slug) => slug !== slugToRemove);
      onUpdateNote(note.id, { tagSlugs: nextTags }, { immediate: true });
    },
    [note, noteTags, onUpdateNote],
  );

  const handleOpenTagInput = useCallback(() => {
    cancelTagBlurCommitRef.current = false;
    setTagDraft('');
    setIsAddingTag(true);
  }, []);

  useEffect(() => {
    if (isAddingTag) {
      tagInputRef.current?.focus();
    } else if (pendingTagTriggerFocusRef.current) {
      pendingTagTriggerFocusRef.current = false;
      addTagTriggerRef.current?.focus();
    }
  }, [isAddingTag]);

  const handleTagInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const value = event.currentTarget.value;
      if (value.includes(',')) {
        const parts = value.split(',');
        const trailing = parts.pop() ?? '';
        commitTagsFromRawInput(parts);
        setTagDraft(trailing);
        return;
      }
      setTagDraft(value);
    },
    [commitTagsFromRawInput],
  );

  const handleTagInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === 'Enter' || event.key === ',') {
        event.preventDefault();
        const trimmed = tagDraft.trim();
        if (trimmed.length > 0) {
          commitTagsFromRawInput(trimmed.split(','));
          setTagDraft('');
          if (noteTags.length + 1 >= 10) {
            setIsAddingTag(false);
          }
        } else if (event.key === 'Enter') {
          pendingTagTriggerFocusRef.current = true;
          setIsAddingTag(false);
        }
        return;
      }
      if (event.key === 'Backspace' && tagDraft.length === 0 && noteTags.length > 0) {
        event.preventDefault();
        const lastTag = noteTags[noteTags.length - 1];
        if (lastTag) {
          handleRemoveTag(lastTag);
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelTagBlurCommitRef.current = true;
        pendingTagTriggerFocusRef.current = true;
        setTagDraft('');
        setIsAddingTag(false);
      }
    },
    [commitTagsFromRawInput, handleRemoveTag, noteTags, tagDraft],
  );

  const handleTagInputBlur = useCallback(() => {
    if (cancelTagBlurCommitRef.current) {
      cancelTagBlurCommitRef.current = false;
      return;
    }
    if (tagDraft.trim().length > 0) {
      commitTagsFromRawInput(tagDraft.split(','));
    }
    setTagDraft('');
    setIsAddingTag(false);
  }, [commitTagsFromRawInput, tagDraft]);

  const getCurrentExportMarkdown = useCallback((): string => {
    const editorMarkdown =
      editor && !editor.isDestroyed
        ? editorJsonToMarkdown(editor.getJSON())
        : composeInitialNoteMarkdown(note);
    return buildNoteExportMarkdown(note, editorMarkdown);
  }, [editor, note]);

  const handleCopyMarkdown = useCallback(async () => {
    flushPendingSerialization();
    const markdown = getCurrentExportMarkdown();
    if (markdown.trim().length === 0) {
      return;
    }
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(markdown);
      setExportStatusAnnouncement(copy.markdownCopiedNotice);
      onNotify?.({ tone: 'success', title: copy.markdownCopiedNotice });
    } catch {
      setExportStatusAnnouncement(copy.markdownCopyFailedNotice);
      onNotify?.({ tone: 'warning', title: copy.markdownCopyFailedNotice });
    }
  }, [
    copy.markdownCopiedNotice,
    copy.markdownCopyFailedNotice,
    flushPendingSerialization,
    getCurrentExportMarkdown,
    onNotify,
  ]);

  const handleExportMarkdown = useCallback(() => {
    flushPendingSerialization();
    const markdown = getCurrentExportMarkdown();
    if (markdown.trim().length === 0 || typeof document === 'undefined') {
      return;
    }
    const fallbackName = locale === 'en' ? 'note' : 'nota';
    const fileName = sanitizeMarkdownFilename(
      deriveNoteTitle(markdown) ?? note?.title,
      fallbackName,
    );
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      // Defer revocation so Safari/WebKit can start reading the blob download cleanly
      if (typeof window !== 'undefined') {
        window.setTimeout(() => {
          URL.revokeObjectURL(url);
        }, 1000);
      } else {
        URL.revokeObjectURL(url);
      }
    }
    const exportedMsg = copy.markdownExportedNotice(fileName);
    setExportStatusAnnouncement(exportedMsg);
    onNotify?.({ tone: 'success', title: exportedMsg });
  }, [copy, flushPendingSerialization, getCurrentExportMarkdown, locale, note?.title, onNotify]);

  const hasCaretFeedbackContent = Boolean(
    note && (note.body.trim().length > 0 || (note.title?.trim().length ?? 0) > 0),
  );
  const canUseCaretFeedback = Boolean(
    onSubmitCaretFeedback && note?.aiEnabled && hasCaretFeedbackContent,
  );

  // Lazy-activate NoteCaretFeedback on focus or Alt+J when AI is enabled on a non-empty note
  useEffect(() => {
    if (!canUseCaretFeedback || !editor || editor.isDestroyed) {
      pendingCaretHotkeyRef.current = false;
      setCaretFeedbackActive(false);
      return undefined;
    }

    const activateOnFocus = () => {
      setCaretFeedbackActive(true);
      void loadNoteCaretFeedback();
    };

    if (editor.isFocused) {
      activateOnFocus();
    }
    editor.on('focus', activateOnFocus);

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (
        caretFeedbackMountedRef.current ||
        event.isComposing ||
        event.repeat ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.key.toLowerCase() !== 'j'
      ) {
        return;
      }
      if (!editor.isFocused) {
        return;
      }
      event.preventDefault();
      pendingCaretHotkeyRef.current = true;
      setCaretFeedbackActive(true);
      void loadNoteCaretFeedback();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', handleKeyDown);
    }

    return () => {
      editor.off('focus', activateOnFocus);
      if (typeof window !== 'undefined') {
        window.removeEventListener('keydown', handleKeyDown);
      }
    };
  }, [canUseCaretFeedback, editor]);

  const handleCaretFeedbackMounted = useCallback(() => {
    caretFeedbackMountedRef.current = true;
    if (pendingCaretHotkeyRef.current && typeof window !== 'undefined') {
      pendingCaretHotkeyRef.current = false;
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'j', altKey: true, bubbles: true, cancelable: true }),
      );
    }
  }, []);

  const handleCaretFeedbackUnmounted = useCallback(() => {
    caretFeedbackMountedRef.current = false;
  }, []);

  // Immediate 0ms focus when triggered via keyboard shortcut `N` or "Nueva nota"
  useLayoutEffect(() => {
    if (focusSignal > lastHandledFocusRef.current && editor && !editor.isDestroyed) {
      lastHandledFocusRef.current = focusSignal;
      (editor.view.dom as HTMLElement).focus({ preventScroll: true });
      editor.commands.focus('start');
    }
  }, [editor, focusSignal]);

  const handlePrewarmVoiceDock = useCallback(() => {
    void loadNoteVoiceDock();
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
    if (isRecordingOrPaused) {
      setVoiceStopSeq((count) => count + 1);
      return;
    }
    ensureNoteId();
    setVoicePanelOpen(true);
    setVoiceAutoStartSeq((count) => count + 1);
  }, [ensureNoteId, isRecordingOrPaused]);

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
        setVoiceResetPlaybackSeq((count) => count + 1);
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
        ? `${currentMarkdown.trimEnd()}\n\n### ${copy.conflictAppendHeading}\n${conflictText}`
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
    copy.conflictAppendHeading,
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
        const { runSelectionQuickAction } = await loadAiExtractionEngine();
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
            const summaryLines = summaryText
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean);
            const summaryBlockquote = summaryLines
              .map((line, index) => (index === 0 ? `> ${prefix}: ${line}` : `> ${line}`))
              .join('\n');
            const isSameActiveNote = noteIdRef.current === targetNoteId;
            const baseMarkdown =
              isSameActiveNote && editor && !editor.isDestroyed
                ? editorJsonToMarkdown(editor.getJSON())
                : targetNoteMarkdownSnapshot;
            const previousMarkdown = baseMarkdown;
            let nextMarkdown =
              baseMarkdown.trim().length > 0
                ? `${baseMarkdown.trimEnd()}\n\n${summaryBlockquote}`
                : summaryBlockquote;

            if (isSameActiveNote && editor && !editor.isDestroyed) {
              const summaryHtml = markdownToEditorHtml(summaryBlockquote);
              const insertTarget =
                baseMarkdown.trim().length === 0
                  ? { from: 0, to: editor.state.doc.content.size }
                  : editor.state.doc.content.size;
              editor.chain().insertContentAt(insertTarget, summaryHtml).run();
              if (pendingSerializeTimerRef.current !== null && typeof window !== 'undefined') {
                window.clearTimeout(pendingSerializeTimerRef.current);
                pendingSerializeTimerRef.current = null;
              }
              hasPendingSerializeRef.current = false;
              pendingSerializeNoteIdRef.current = null;
              nextMarkdown = editorJsonToMarkdown(editor.getJSON());
              lastEmittedRef.current = { noteId: targetNoteId, markdown: nextMarkdown };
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

            const committedMarkdown = nextMarkdown;
            const handleUndoSummary = () => {
              const activeEditor = editorRef.current;
              const stillActive = noteIdRef.current === targetNoteId;

              if (stillActive && activeEditor && !activeEditor.isDestroyed) {
                if (pendingSerializeTimerRef.current !== null && typeof window !== 'undefined') {
                  window.clearTimeout(pendingSerializeTimerRef.current);
                  pendingSerializeTimerRef.current = null;
                }
                hasPendingSerializeRef.current = false;
                pendingSerializeNoteIdRef.current = null;

                const currentMarkdown = editorJsonToMarkdown(activeEditor.getJSON());
                if (currentMarkdown === committedMarkdown && activeEditor.can().undo()) {
                  activeEditor.commands.undo();
                }
                if (editorJsonToMarkdown(activeEditor.getJSON()) !== previousMarkdown) {
                  activeEditor.commands.setContent(markdownToEditorHtml(previousMarkdown), {
                    emitUpdate: false,
                  });
                }

                if (pendingSerializeTimerRef.current !== null && typeof window !== 'undefined') {
                  window.clearTimeout(pendingSerializeTimerRef.current);
                  pendingSerializeTimerRef.current = null;
                }
                hasPendingSerializeRef.current = false;
                pendingSerializeNoteIdRef.current = null;
                lastEmittedRef.current = { noteId: targetNoteId, markdown: previousMarkdown };
              }

              onUpdateNote(
                targetNoteId,
                {
                  title: deriveNoteTitle(previousMarkdown),
                  body: previousMarkdown,
                },
                { immediate: true },
              );
            };

            const message = locale === 'en' ? 'Summary added to note' : 'Resumen añadido a la nota';
            setSelectionStatusMessage(message);
            onNotify?.({
              tone: 'success',
              title: message,
              action: {
                label: t('notes.undo'),
                onClick: handleUndoSummary,
              },
            });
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
      t,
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

  const handleOpenAttachment = useCallback((attachment: WorkspaceAttachment) => {
    if (attachment.kind === 'audio') {
      setActiveAudioId(attachment.id);
      setVoicePanelOpen(true);
      setVoicePlayRequest((prev) => ({
        attachmentId: attachment.id,
        seq: (prev?.seq ?? 0) + 1,
      }));
      return;
    }

    setPreviewImageError(false);
    setDialogsMounted(true);
    setPreviewAttachment(attachment);
  }, []);

  const handleClosePreviewDialog = useCallback(() => {
    setPreviewAttachment(null);
    setPreviewImageError(false);
  }, []);

  const handleOpenConflictDialog = useCallback(() => {
    setDialogsMounted(true);
    setConflictDialogOpen(true);
  }, []);

  const handlePrewarmMoreActions = useCallback(() => {
    void loadNoteMoreActionsMenu();
  }, []);

  const handleActivateMoreActions = useCallback(() => {
    setMoreActionsMounted(true);
    setMoreActionsOpen(true);
  }, []);

  const handleMoreActionsPlainKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
        event.preventDefault();
        setMoreActionsMounted(true);
        setMoreActionsOpen(true);
      }
    },
    [],
  );

  const handleCopyMarkdownSelect = useCallback(() => {
    void handleCopyMarkdown();
  }, [handleCopyMarkdown]);

  const handleCopyConflictSelect = useCallback(() => {
    void handleCopyConflictText();
  }, [handleCopyConflictText]);

  const handleToggleTranscriptCollapsed = useCallback(() => {
    setTranscriptCollapsed((prev) => !prev);
  }, []);

  const handleTranscriptFocus = useCallback(() => {
    setTranscriptFocused(true);
  }, []);

  const hasConfirmedAttachments = useMemo(
    () =>
      attachments.some(
        (item) =>
          item.source === 'uploaded' && (item.status === 'uploaded' || item.status === 'processed'),
      ),
    [attachments],
  );

  const shouldMountDialogs = dialogsMounted || previewAttachment !== null || conflictDialogOpen;

  const syncBadge = getSyncBadge(
    resolvedSyncState,
    isOnline,
    isSaving,
    isAiAnalyzing,
    pendingNoteAttachments,
    t,
    locale,
  );

  const showVoiceCapsule = voicePanelOpen || isRecordingOrPaused || activeAudioAttachment !== null;
  const aiEnabled = note?.aiEnabled ?? false;
  const hasExportableContent =
    (note?.body?.trim().length ?? 0) > 0 || (note?.title?.trim().length ?? 0) > 0;
  const showTranscriptSection = Boolean(
    note &&
      ((note.transcript && note.transcript.length > 0) ||
        transcriptDraft.length > 0 ||
        transcriptFocused),
  );

  return (
    <section
      className="cedar-notes-editor"
      aria-label={note?.title?.trim() || t('nav.notes')}
      onPaste={handlePaste}
    >
      {/* ── Seamless borderless floating toolbar above the unified matte note surface ── */}
      <header className="cedar-note-toolbar">
        <NoteFormattingToolbar
          editor={editor}
          editorRegionId={editorRegionId}
          imageCount={imageCount}
          isRecordingOrPaused={isRecordingOrPaused}
          onImageFileChange={handleImageFileChange}
          onPdfFileChange={handlePdfFileChange}
          onPrewarmVoiceDock={handlePrewarmVoiceDock}
          onToggleVoiceRecording={handleOpenVoiceControl}
        />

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

          {moreActionsMounted ? (
            <Suspense
              fallback={
                <IconButton
                  variant="ghost"
                  size="sm"
                  shape="squircle"
                  disabled={note === null}
                  data-testid="note-more-actions-trigger"
                  aria-label={copy.moreActionsLabel}
                  aria-haspopup="menu"
                  aria-expanded={moreActionsOpen}
                  title={copy.moreActionsLabel}
                  icon={<MoreHorizontal size={15} strokeWidth={1.5} />}
                />
              }
            >
              <LazyNoteMoreActionsMenu
                open={moreActionsOpen}
                onOpenChange={setMoreActionsOpen}
                disabled={note === null}
                hasExportableContent={hasExportableContent}
                moreActionsLabel={copy.moreActionsLabel}
                copyMarkdownLabel={copy.copyMarkdownAction}
                exportMarkdownLabel={copy.exportMarkdownAction}
                onCopyMarkdown={handleCopyMarkdownSelect}
                onExportMarkdown={handleExportMarkdown}
              />
            </Suspense>
          ) : (
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              disabled={note === null}
              data-testid="note-more-actions-trigger"
              aria-label={copy.moreActionsLabel}
              aria-haspopup="menu"
              aria-expanded={false}
              title={copy.moreActionsLabel}
              icon={<MoreHorizontal size={15} strokeWidth={1.5} />}
              onPointerEnter={handlePrewarmMoreActions}
              onFocus={handlePrewarmMoreActions}
              onClick={handleActivateMoreActions}
              onKeyDown={handleMoreActionsPlainKeyDown}
            />
          )}
        </div>
      </header>

      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {exportStatusAnnouncement}
      </output>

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
              <NoteQuotaBlockedBanner
                locale={locale}
                bannerText={copy.quotaBannerText}
                noCreditsChip={copy.noCreditsChip}
                viewCreditsLabel={copy.viewCreditsAction}
              />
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
                <Button variant="secondary" size="sm" onClick={handleOpenConflictDialog}>
                  {copy.viewConflictCopy}
                </Button>
              </output>
            ) : null}

            <NoteHighlightedQuoteBanner
              quoteHoverStore={quoteHoverStore}
              highlightedQuote={highlightedQuote}
              editor={editor}
              label={copy.linkedQuoteLabel}
            />

            {/* biome-ignore lint/a11y/useSemanticElements: inline note tag chips use role="group" instead of legendless <fieldset> */}
            <div
              role="group"
              aria-label={copy.tagsGroupLabel}
              data-testid="note-tags-bar"
              data-empty={noteTags.length === 0 && !isAddingTag ? 'true' : undefined}
              className="cedar-note-tags"
            >
              {noteTags.map((slug) => (
                <span key={slug} className="cedar-note-tag" data-testid={`note-tag-chip-${slug}`}>
                  <span className="cedar-note-tag__label">
                    <span className="cedar-note-tag__hash" aria-hidden="true">
                      #
                    </span>
                    {slug}
                  </span>
                  <button
                    type="button"
                    className="cedar-note-tag__remove"
                    aria-label={copy.removeTag(slug)}
                    onClick={() => handleRemoveTag(slug)}
                  >
                    <X size={11} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </span>
              ))}

              {isAddingTag ? (
                <input
                  ref={tagInputRef}
                  type="text"
                  autoComplete="off"
                  maxLength={TAG_SLUG_MAX_LENGTH}
                  data-testid="note-tag-input"
                  aria-label={copy.addTagInputLabel}
                  placeholder={copy.tagPlaceholder}
                  value={tagDraft}
                  onChange={handleTagInputChange}
                  onKeyDown={handleTagInputKeyDown}
                  onBlur={handleTagInputBlur}
                  className="cedar-note-tag-input"
                />
              ) : noteTags.length < 10 ? (
                <button
                  ref={addTagTriggerRef}
                  type="button"
                  data-testid="note-add-tag-trigger"
                  className="cedar-note-tag-trigger cedar-pressable"
                  onClick={handleOpenTagInput}
                >
                  <Plus size={12} strokeWidth={1.65} aria-hidden="true" />
                  <span>{copy.addTagLabel}</span>
                </button>
              ) : null}
            </div>

            <div className="cedar-tiptap-wrap">
              <EditorContent editor={editor} />
            </div>

            {onSubmitCaretFeedback && canUseCaretFeedback && caretFeedbackActive ? (
              <Suspense fallback={null}>
                <LazyNoteCaretFeedback
                  editor={editor}
                  containerRef={canvasRef}
                  enabled={Boolean(note?.aiEnabled)}
                  hasContent={hasCaretFeedbackContent}
                  isSubmitting={isSubmittingCaretFeedback}
                  locale={locale}
                  onSubmitInstruction={onSubmitCaretFeedback}
                />
                <CaretFeedbackMountSignal
                  onMounted={handleCaretFeedbackMounted}
                  onUnmounted={handleCaretFeedbackUnmounted}
                />
              </Suspense>
            ) : null}

            {showTranscriptSection ? (
              <Suspense fallback={null}>
                <LazyNoteTranscriptSection
                  transcriptBodyId={transcriptBodyId}
                  transcriptDraft={transcriptDraft}
                  transcriptCollapsed={transcriptCollapsed}
                  isAiAnalyzing={isAiAnalyzing}
                  canReanalyze={
                    transcriptDraft.trim().length > 0 ||
                    hasExportableContent ||
                    hasConfirmedAttachments
                  }
                  hasReanalyzeHandler={Boolean(onReanalyzeNote)}
                  copy={copy}
                  onToggleCollapsed={handleToggleTranscriptCollapsed}
                  onFocus={handleTranscriptFocus}
                  onChange={handleTranscriptChange}
                  onBlur={handleTranscriptBlur}
                  onInsertIntoNote={handleInsertTranscriptIntoNote}
                  onReanalyze={handleReanalyzeTranscript}
                />
              </Suspense>
            ) : null}

            {showVoiceCapsule ? (
              <Suspense fallback={null}>
                <LazyNoteVoiceDock
                  noteId={currentNoteId}
                  locale={locale}
                  activeAudioAttachment={activeAudioAttachment}
                  audioAttachmentCount={audioAttachments.length}
                  voiceRecorderOptions={voiceRecorderOptions}
                  autoStartSeq={voiceAutoStartSeq}
                  stopRequestSeq={voiceStopSeq}
                  playRequest={voicePlayRequest}
                  resetPlaybackSeq={voiceResetPlaybackSeq}
                  recordingCancelledNotice={copy.recordingCancelledNotice}
                  onEnsureNoteId={ensureNoteId}
                  onRecordingComplete={handleRecordingComplete}
                  onRecordingActiveChange={setIsRecordingOrPaused}
                  onRemoveAudioAttachment={handleRemoveAttachmentWithUndo}
                  onVoiceLimitWarning={onVoiceLimitWarning}
                  onNotify={onNotify}
                  onClose={handleVoiceDockClose}
                />
              </Suspense>
            ) : null}

            {attachments.length > 0 ? (
              <Suspense fallback={null}>
                <LazyNoteAttachmentsSection
                  headingId={attachmentsHeadingId}
                  headingLabel={copy.attachmentsHeading}
                  attachments={attachments}
                  locale={locale}
                  onOpenAttachment={handleOpenAttachment}
                  onRemoveAttachment={handleRemoveAttachmentWithUndo}
                />
              </Suspense>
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

            <NoteStatsFooter editor={editor} fallbackText={composedNoteMarkdown} locale={locale} />
          </div>
        )}
      </div>

      {selectionState !== null ? (
        <Suspense fallback={null}>
          <LazyAiSelectionBar
            selectedText={selectionState.text}
            anchorRect={selectionState.anchorRect}
            visible
            locale={locale}
            pendingAction={pendingQuickAction}
            statusAnnouncement={selectionStatusMessage}
            onSelectAction={(action, text) => void handleSelectionQuickAction(action, text)}
            onDismiss={() => setSelectionState(null)}
          />
        </Suspense>
      ) : null}

      {shouldMountDialogs ? (
        <Suspense fallback={null}>
          <LazyNoteEditorDialogs
            locale={locale}
            closeLabel={t('common.close')}
            previewAttachment={previewAttachment}
            previewImageError={previewImageError}
            onClosePreview={handleClosePreviewDialog}
            onPreviewImageError={setPreviewImageError}
            conflictDialogOpen={conflictDialogOpen}
            conflictCopyBody={note?.conflictCopyBody ?? null}
            onConflictOpenChange={setConflictDialogOpen}
            onCopyConflict={handleCopyConflictSelect}
            onAppendConflict={handleAppendConflictToNote}
            onDismissConflict={handleDismissConflictNotice}
            copy={copy}
          />
        </Suspense>
      ) : null}
    </section>
  );
});
