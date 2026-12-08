import {
  BottomSheet,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ToastStack,
  cn,
  useToastQueue,
} from '@cedar/ui';
import { ChevronDown, FileText, ListChecks } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../lib/auth-context';
import { useI18n } from '../../lib/i18n';
import { type RouterContextValue, useRouter } from '../../lib/router';
import { NoteEditor } from './NoteEditor';
import { NoteList } from './NoteList';
import './NotesWorkspace.css';
import { TasksSidePanel, type TasksSidePanelCounts } from './TasksSidePanel';
import { type AiSyncMode, writeAiSyncMode } from './aiNoteScheduler';
import type { CompressImageOptions, CompressedImageResult } from './compressImage';
import type { LinkedSourceQuoteItem } from './sourceQuotesExtension';
import {
  type AttachmentActionResult,
  type CreateNoteOptions,
  useNotesWorkspace,
} from './useNotesWorkspace';
import type { UseVoiceRecorderOptions, VoiceRecordingResult } from './useVoiceRecorder';
import {
  type CreateWorkspaceTaskInput,
  type WorkspaceTaskItem,
  readStoredWorkspaceTasks,
} from './useWorkspaceTasks';

export interface NotesWorkspaceProps {
  readonly defaultAiEnabled?: boolean;
  readonly defaultAiSyncMode?: AiSyncMode;
  readonly saveDebounceMs?: number;
  readonly compressImage?: (
    file: File,
    options?: CompressImageOptions,
  ) => Promise<CompressedImageResult>;
  readonly voiceRecorderOptions?: Partial<UseVoiceRecorderOptions>;
  readonly className?: string;
}

const UNDO_TOAST_DURATION_MS = 8000;
const MOBILE_BREAKPOINT_REM_QUERY = '(max-width: 59.99rem)';
const MOBILE_BREAKPOINT_PX_QUERY = '(max-width: 959px)';
const TASKS_SYNC_EVENT = 'cedar-workspace-tasks-updated';

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tagName = target.tagName;
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  const editableAttr = target.getAttribute('contenteditable');
  if (editableAttr !== null && editableAttr.toLowerCase() !== 'false') {
    return true;
  }
  if (target.closest('[contenteditable]:not([contenteditable="false"]), [role="textbox"]')) {
    return true;
  }
  return false;
}

function useIsCompactWorkspace(): boolean {
  const [isCompact, setIsCompact] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return (
      window.matchMedia(MOBILE_BREAKPOINT_REM_QUERY).matches ||
      window.matchMedia(MOBILE_BREAKPOINT_PX_QUERY).matches
    );
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mqlRem = window.matchMedia(MOBILE_BREAKPOINT_REM_QUERY);
    const mqlPx = window.matchMedia(MOBILE_BREAKPOINT_PX_QUERY);
    const sync = () => {
      setIsCompact(mqlRem.matches || mqlPx.matches);
    };
    sync();

    if (
      typeof mqlRem.addEventListener === 'function' &&
      typeof mqlPx.addEventListener === 'function'
    ) {
      mqlRem.addEventListener('change', sync);
      mqlPx.addEventListener('change', sync);
      return () => {
        mqlRem.removeEventListener('change', sync);
        mqlPx.removeEventListener('change', sync);
      };
    }
    return undefined;
  }, []);

  return isCompact;
}

function useOptionalRouter(): RouterContextValue | null {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

export function NotesWorkspace({
  defaultAiEnabled = false,
  defaultAiSyncMode = 'review',
  saveDebounceMs,
  compressImage,
  voiceRecorderOptions,
  className,
}: NotesWorkspaceProps): ReactNode {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const userId = user?.id ?? 'local';
  const router = useOptionalRouter();
  const { toasts, push: pushToast, dismiss: dismissToast } = useToastQueue({ maxQueue: 6 });
  const isCompactWorkspace = useIsCompactWorkspace();

  const workspace = useNotesWorkspace({
    defaultAiEnabled,
    saveDebounceMs,
    compressImage,
  });

  const {
    createNote,
    selectNote,
    updateNote,
    deleteNote,
    restoreNote,
    attachVoice,
    attachImages,
    attachPdf,
  } = workspace;

  const [filterQuery, setFilterQuery] = useState('');
  const [notesSwitcherOpen, setNotesSwitcherOpen] = useState(false);
  const [mobileTasksSheetOpen, setMobileTasksSheetOpen] = useState(false);
  const [panelCounts, setPanelCounts] = useState<TasksSidePanelCounts>({
    openTaskCount: 0,
    linkedTaskCount: 0,
    pendingProposalCount: 0,
  });
  const [focusSignal, setFocusSignal] = useState(0);
  const [highlightedQuote, setHighlightedQuote] = useState<string | null>(null);
  const [hoveredLinkedTaskId, setHoveredLinkedTaskId] = useState<string | null>(null);
  const [linkedQuoteItems, setLinkedQuoteItems] = useState<readonly LinkedSourceQuoteItem[]>([]);
  const [isAiAnalyzing, setIsAiAnalyzing] = useState(false);
  const [isSubmittingCaretFeedback, setIsSubmittingCaretFeedback] = useState(false);
  const [aiSyncMode, setAiSyncMode] = useState<AiSyncMode>(defaultAiSyncMode);
  const [blurFlushSignal, setBlurFlushSignal] = useState(0);
  const [focusedTaskSignal, setFocusedTaskSignal] = useState<{
    readonly taskId: string;
    readonly seq: number;
  } | null>(null);
  const feedbackHandlerRef = useRef<((instruction: string) => Promise<void>) | null>(null);
  const addTaskHandlerRef = useRef<
    ((input: CreateWorkspaceTaskInput) => WorkspaceTaskItem | null) | null
  >(null);

  const handleAiSyncModeChange = useCallback((nextMode: AiSyncMode) => {
    setAiSyncMode(nextMode);
    writeAiSyncMode(nextMode);
  }, []);

  const handleHoverLinkedItemFromEditor = useCallback((item: LinkedSourceQuoteItem | null) => {
    if (!item) {
      setHoveredLinkedTaskId(null);
      setHighlightedQuote(null);
      return;
    }
    setHoveredLinkedTaskId(item.kind === 'task' ? item.id : null);
    setHighlightedQuote(item.sourceQuote);
  }, []);

  const handleClickLinkedItemFromEditor = useCallback(
    (item: LinkedSourceQuoteItem) => {
      if (item.kind === 'task') {
        if (isCompactWorkspace) {
          setMobileTasksSheetOpen(true);
        }
        setFocusedTaskSignal((prev) => ({ taskId: item.id, seq: (prev?.seq ?? 0) + 1 }));
      }
    },
    [isCompactWorkspace],
  );

  const handleHoverLinkedTaskFromPanel = useCallback(
    (taskId: string | null, quote: string | null) => {
      setHoveredLinkedTaskId(taskId);
      setHighlightedQuote(quote);
    },
    [],
  );

  const handleSubmitCaretFeedback = useCallback(async (instruction: string) => {
    await feedbackHandlerRef.current?.(instruction);
  }, []);

  const handleQuickAddTask = useCallback((input: CreateWorkspaceTaskInput) => {
    return addTaskHandlerRef.current?.(input);
  }, []);

  const handlePanelCountsChange = useCallback((next: TasksSidePanelCounts) => {
    setPanelCounts((prev) =>
      prev.openTaskCount === next.openTaskCount &&
      prev.linkedTaskCount === next.linkedTaskCount &&
      prev.pendingProposalCount === next.pendingProposalCount
        ? prev
        : next,
    );
  }, []);

  const handleEditorBlur = useCallback(() => {
    setBlurFlushSignal((count) => count + 1);
  }, []);

  const handleOpenNotesSwitcherMobile = useCallback(() => {
    setNotesSwitcherOpen(true);
  }, []);

  const handleOpenMobileTasksSheet = useCallback(() => {
    setMobileTasksSheetOpen(true);
  }, []);

  // Close mobile Tasks BottomSheet automatically if viewport expands to desktop split view
  useEffect(() => {
    if (!isCompactWorkspace && mobileTasksSheetOpen) {
      setMobileTasksSheetOpen(false);
    }
  }, [isCompactWorkspace, mobileTasksSheetOpen]);

  // Keep mobile trigger task count accurate without mounting a hidden duplicate TasksSidePanel
  const activeNoteId = workspace.selectedNoteId;
  useEffect(() => {
    if (!isCompactWorkspace || mobileTasksSheetOpen) {
      return undefined;
    }
    const syncStoredCounts = () => {
      const stored = readStoredWorkspaceTasks(userId);
      let openTaskCount = 0;
      let linkedTaskCount = 0;
      for (const task of stored) {
        if (!task.archived && task.status !== 'done') {
          openTaskCount += 1;
          if (activeNoteId && task.noteId === activeNoteId) {
            linkedTaskCount += 1;
          }
        }
      }
      setPanelCounts((prev) =>
        prev.openTaskCount === openTaskCount && prev.linkedTaskCount === linkedTaskCount
          ? prev
          : { ...prev, openTaskCount, linkedTaskCount },
      );
    };
    syncStoredCounts();
    if (typeof window === 'undefined') {
      return undefined;
    }
    window.addEventListener('storage', syncStoredCounts);
    window.addEventListener(TASKS_SYNC_EVENT, syncStoredCounts);
    return () => {
      window.removeEventListener('storage', syncStoredCounts);
      window.removeEventListener(TASKS_SYNC_EVENT, syncStoredCounts);
    };
  }, [activeNoteId, isCompactWorkspace, mobileTasksSheetOpen, userId]);

  const prevSyncStateRef = useRef(workspace.syncSnapshot.state);
  const handledNoteQueryRef = useRef<URLSearchParams | null>(null);
  const handledNewQueryRef = useRef<URLSearchParams | null>(null);

  // Surface calm quota notice when SyncEngine transitions into quota_blocked
  useEffect(() => {
    const currentState = workspace.syncSnapshot.state;
    if (currentState === 'quota_blocked' && prevSyncStateRef.current !== 'quota_blocked') {
      pushToast({
        id: 'notes-quota-blocked',
        tone: 'warning',
        title: t('notes.quotaBlockedNotice'),
      });
    }
    prevSyncStateRef.current = currentState;
  }, [pushToast, t, workspace.syncSnapshot.state]);

  // Clear hovered quote highlight when switching notes
  useEffect(() => {
    if (activeNoteId === null || activeNoteId.length >= 0) {
      setHighlightedQuote(null);
      setHoveredLinkedTaskId(null);
    }
  }, [activeNoteId]);

  const handleCreateNote = useCallback(
    (options?: CreateNoteOptions) => {
      const created = createNote(options);
      const isExplicitBlankCreate =
        !options ||
        (options.title === undefined &&
          options.body === undefined &&
          options.aiEnabled === undefined);

      if (isExplicitBlankCreate) {
        setFilterQuery('');
        setNotesSwitcherOpen(false);
        setFocusSignal((count) => count + 1);
      }

      return created;
    },
    [createNote],
  );

  const handleSelectNote = useCallback(
    (noteId: string) => {
      selectNote(noteId);
      setNotesSwitcherOpen(false);
    },
    [selectNote],
  );

  // Honor `?note=<id>` and `?new=1` query navigation from CommandPalette when RouterProvider is mounted
  const queryNoteId = router?.query.get('note')?.trim() || null;
  const queryNewNote = router?.query.get('new') === '1';

  useEffect(() => {
    if (!router || !queryNoteId || workspace.isInitialLoading) {
      return;
    }
    if (handledNoteQueryRef.current === router.query) {
      return;
    }
    const matched = workspace.notes.find((item) => item.id === queryNoteId);
    if (matched) {
      handledNoteQueryRef.current = router.query;
      selectNote(matched.id);
    }
  }, [queryNoteId, router, selectNote, workspace.isInitialLoading, workspace.notes]);

  useEffect(() => {
    if (!router || !queryNewNote || workspace.isInitialLoading) {
      return;
    }
    if (handledNewQueryRef.current === router.query) {
      return;
    }
    handledNewQueryRef.current = router.query;
    handleCreateNote();
    router.replace('/notes');
  }, [handleCreateNote, queryNewNote, router, workspace.isInitialLoading]);

  const handleWorkspaceNotice = useCallback(
    (notice: {
      readonly title: string;
      readonly tone?: 'neutral' | 'success' | 'warning' | 'danger';
      readonly action?: { readonly label: string; readonly onClick: () => void };
    }) => {
      pushToast({
        tone: notice.tone ?? 'neutral',
        title: notice.title,
        ...(notice.action ? { action: notice.action } : {}),
      });
    },
    [pushToast],
  );

  // Global 0ms `N` shortcut for instant note creation & editor focus
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key !== 'n' && event.key !== 'N') {
        return;
      }
      if (isEditableElement(event.target) || isEditableElement(document.activeElement)) {
        return;
      }
      if (document.querySelector('dialog[open], [role="dialog"]')) {
        return;
      }

      event.preventDefault();
      handleCreateNote();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [handleCreateNote]);

  const notifyAttachmentResult = useCallback(
    (result: AttachmentActionResult) => {
      if (!result.ok) {
        switch (result.errorCode) {
          case 'IMAGE_LIMIT_EXCEEDED':
            pushToast({
              tone: 'warning',
              title: t('notes.imageLimitWarning'),
            });
            return;
          case 'PDF_LIMIT_EXCEEDED':
          case 'INVALID_PDF':
            pushToast({
              tone: 'warning',
              title: t('notes.pdfLimitWarning'),
            });
            return;
          case 'OFFLINE_ATTACHMENT_LIMIT_EXCEEDED':
            pushToast({
              tone: 'warning',
              title: t('notes.offlineAttachmentLimitWarning'),
            });
            return;
          case 'INVALID_IMAGE':
            pushToast({
              tone: 'warning',
              title:
                locale === 'en'
                  ? 'Only PNG, JPEG, or WebP images are supported'
                  : 'Solo se admiten imágenes PNG, JPEG o WebP',
            });
            return;
          case 'IMAGE_SIZE_EXCEEDED':
            pushToast({
              tone: 'warning',
              title:
                locale === 'en'
                  ? 'Image exceeds the 5 MB size limit'
                  : 'La imagen supera el límite de 5 MB',
            });
            return;
          case 'INVALID_AUDIO':
            pushToast({
              tone: 'warning',
              title:
                locale === 'en'
                  ? 'The recorded audio is not valid'
                  : 'El audio grabado no es válido',
            });
            return;
          default:
            pushToast({
              tone: 'danger',
              title:
                locale === 'en' ? 'Could not attach the file' : 'No se pudo adjuntar el archivo',
            });
            return;
        }
      }

      if (result.addedCount > 0 && result.queuedOffline) {
        pushToast({
          tone: 'neutral',
          title:
            locale === 'en' ? 'Attachment queued offline' : 'Adjunto guardado en cola sin conexión',
        });
      }
    },
    [locale, pushToast, t],
  );

  const handleDeleteNote = useCallback(
    async (noteId: string) => {
      const deletedNote = await deleteNote(noteId);
      if (!deletedNote) {
        return;
      }

      pushToast({
        tone: 'neutral',
        title: locale === 'en' ? 'Note deleted' : 'Nota eliminada',
        duration: UNDO_TOAST_DURATION_MS,
        action: {
          label: t('notes.undo'),
          onClick: () => {
            void restoreNote(deletedNote);
          },
        },
      });
    },
    [deleteNote, locale, pushToast, restoreNote, t],
  );

  const handleDeleteNoteClick = useCallback(
    (noteId: string) => {
      void handleDeleteNote(noteId);
    },
    [handleDeleteNote],
  );

  const handleCreateBlankNote = useCallback(() => {
    handleCreateNote();
  }, [handleCreateNote]);

  const handleTogglePinNote = useCallback(
    (noteId: string, nextPinned: boolean) => {
      updateNote(noteId, { pinned: nextPinned }, { immediate: true });
      pushToast({
        tone: 'neutral',
        title: nextPinned
          ? locale === 'en'
            ? 'Note pinned'
            : 'Nota fijada'
          : locale === 'en'
            ? 'Note unpinned'
            : 'Nota desfijada',
      });
    },
    [locale, pushToast, updateNote],
  );

  const handleToggleArchiveNote = useCallback(
    (noteId: string, nextArchived: boolean) => {
      updateNote(noteId, { archived: nextArchived }, { immediate: true });
      pushToast({
        tone: 'neutral',
        title: nextArchived
          ? locale === 'en'
            ? 'Note archived'
            : 'Nota archivada'
          : locale === 'en'
            ? 'Note restored'
            : 'Nota restaurada',
        duration: UNDO_TOAST_DURATION_MS,
        action: {
          label: t('notes.undo'),
          onClick: () => {
            updateNote(noteId, { archived: !nextArchived }, { immediate: true });
          },
        },
      });
    },
    [locale, pushToast, t, updateNote],
  );

  const handleAttachVoice = useCallback(
    async (noteId: string, recording: VoiceRecordingResult) => {
      const result = await attachVoice(noteId, recording);
      notifyAttachmentResult(result);
    },
    [attachVoice, notifyAttachmentResult],
  );

  const handleAttachImages = useCallback(
    async (noteId: string, files: readonly File[] | FileList) => {
      const result = await attachImages(noteId, files);
      notifyAttachmentResult(result);
    },
    [attachImages, notifyAttachmentResult],
  );

  const handleAttachPdf = useCallback(
    async (noteId: string, file: File) => {
      const result = await attachPdf(noteId, file);
      notifyAttachmentResult(result);
    },
    [attachPdf, notifyAttachmentResult],
  );

  const handleVoiceLimitWarning = useCallback(() => {
    pushToast({
      id: 'voice-limit-warning',
      tone: 'warning',
      title: t('notes.voiceLimitWarning'),
    });
  }, [pushToast, t]);

  const activeNotesCount = useMemo(
    () => workspace.notes.filter((item) => !item.archived).length,
    [workspace.notes],
  );

  const switcherTriggerLabel =
    locale === 'en'
      ? `Recent notes (${activeNotesCount})`
      : `Notas recientes (${activeNotesCount})`;

  const switcherTriggerButton = (
    <button
      type="button"
      data-testid="notes-switcher-trigger"
      aria-label={switcherTriggerLabel}
      aria-expanded={notesSwitcherOpen}
      className="cedar-note-toolbar__notes-pill cedar-pressable"
      onClick={isCompactWorkspace ? handleOpenNotesSwitcherMobile : undefined}
    >
      <FileText size={15} strokeWidth={1.5} aria-hidden="true" />
      <span>{t('nav.notes')}</span>
      <span className="cedar-note-toolbar__notes-count cedar-tabular">{activeNotesCount}</span>
      <ChevronDown size={13} strokeWidth={1.5} aria-hidden="true" />
    </button>
  );

  const noteListNode = (
    <NoteList
      notes={workspace.notes}
      selectedNoteId={workspace.selectedNoteId}
      attachmentsByNoteId={workspace.attachmentsByNoteId}
      filterQuery={filterQuery}
      isLoading={workspace.isInitialLoading}
      hideHeading={isCompactWorkspace}
      onFilterChange={setFilterQuery}
      onSelectNote={handleSelectNote}
      onCreateNote={handleCreateBlankNote}
      onTogglePinNote={handleTogglePinNote}
      onToggleArchiveNote={handleToggleArchiveNote}
      onDeleteNote={handleDeleteNoteClick}
    />
  );

  const notesSwitcher = isCompactWorkspace ? (
    <>
      {switcherTriggerButton}
      <BottomSheet
        open={notesSwitcherOpen}
        onOpenChange={setNotesSwitcherOpen}
        title={t('nav.notes')}
        closeLabel={t('common.close')}
        className="cedar-notes-switcher-sheet"
      >
        {noteListNode}
      </BottomSheet>
    </>
  ) : (
    <Popover open={notesSwitcherOpen} onOpenChange={setNotesSwitcherOpen}>
      <PopoverTrigger asChild>{switcherTriggerButton}</PopoverTrigger>
      <PopoverContent align="end" width="lg" compact className="cedar-notes-switcher-popover">
        {noteListNode}
      </PopoverContent>
    </Popover>
  );

  const mobileTasksBadgeCount =
    panelCounts.linkedTaskCount > 0 ? panelCounts.linkedTaskCount : panelCounts.openTaskCount;
  const hasPendingProposals = panelCounts.pendingProposalCount > 0;
  const mobileTasksAriaLabel =
    locale === 'en'
      ? hasPendingProposals
        ? `Tasks (${mobileTasksBadgeCount}), ${panelCounts.pendingProposalCount} AI suggestions pending`
        : `Tasks (${mobileTasksBadgeCount})`
      : hasPendingProposals
        ? `Tareas (${mobileTasksBadgeCount}), ${panelCounts.pendingProposalCount} sugerencias de IA pendientes`
        : `Tareas (${mobileTasksBadgeCount})`;

  const mobileTasksTrigger = isCompactWorkspace ? (
    <button
      type="button"
      data-testid="mobile-tasks-trigger"
      aria-label={mobileTasksAriaLabel}
      aria-expanded={mobileTasksSheetOpen}
      data-has-proposals={hasPendingProposals ? 'true' : undefined}
      className="cedar-note-toolbar__mobile-tasks-btn cedar-pressable"
      onClick={handleOpenMobileTasksSheet}
    >
      <ListChecks size={15} strokeWidth={1.5} aria-hidden="true" />
      <span>{t('nav.tasks')}</span>
      {mobileTasksBadgeCount > 0 ? (
        <span className="cedar-note-toolbar__mobile-tasks-count cedar-tabular">
          {mobileTasksBadgeCount}
        </span>
      ) : null}
      {hasPendingProposals ? (
        <span className="cedar-note-toolbar__mobile-tasks-dot" aria-hidden="true" />
      ) : null}
    </button>
  ) : null;

  const tasksSidePanelNode = (
    <TasksSidePanel
      activeNote={workspace.selectedNote}
      isOnline={workspace.isOnline}
      hideHeading={isCompactWorkspace}
      aiSyncMode={aiSyncMode}
      onAiSyncModeChange={handleAiSyncModeChange}
      hoveredLinkedTaskId={hoveredLinkedTaskId}
      focusedTaskSignal={focusedTaskSignal}
      blurFlushSignal={blurFlushSignal}
      feedbackHandlerRef={feedbackHandlerRef}
      addTaskHandlerRef={addTaskHandlerRef}
      onAiAnalyzingChange={setIsAiAnalyzing}
      onSubmittingCaretFeedbackChange={setIsSubmittingCaretFeedback}
      onLinkedItemsChange={setLinkedQuoteItems}
      onPanelCountsChange={handlePanelCountsChange}
      onFlushNoteSave={workspace.flushNoteSave}
      onSyncNow={workspace.syncNow}
      onHoverSourceQuote={setHighlightedQuote}
      onHoverLinkedTask={handleHoverLinkedTaskFromPanel}
      onNotify={handleWorkspaceNotice}
    />
  );

  return (
    <>
      <div className={cn('cedar-notes-workspace', className)} data-testid="notes-workspace">
        <h1 className="sr-only">{t('nav.notes')}</h1>

        <div className="cedar-notes-workspace__editor-pane">
          <NoteEditor
            note={workspace.selectedNote}
            attachments={workspace.selectedAttachments}
            syncSnapshot={workspace.syncSnapshot}
            isOnline={workspace.isOnline}
            isSaving={
              workspace.selectedNote ? workspace.isNoteSaving(workspace.selectedNote.id) : false
            }
            isAiAnalyzing={isAiAnalyzing}
            isInitialLoading={workspace.isInitialLoading}
            focusSignal={focusSignal}
            highlightedQuote={highlightedQuote}
            highlightedTaskId={hoveredLinkedTaskId}
            linkedQuoteItems={linkedQuoteItems}
            isSubmittingCaretFeedback={isSubmittingCaretFeedback}
            notesSwitcher={notesSwitcher}
            mobileTasksTrigger={mobileTasksTrigger}
            voiceRecorderOptions={voiceRecorderOptions}
            onCreateNote={handleCreateNote}
            onUpdateNote={workspace.updateNote}
            onFlushNoteSave={workspace.flushNoteSave}
            onSyncNow={workspace.syncNow}
            onEditorBlur={handleEditorBlur}
            onHoverLinkedItem={handleHoverLinkedItemFromEditor}
            onClickLinkedItem={handleClickLinkedItemFromEditor}
            onSubmitCaretFeedback={handleSubmitCaretFeedback}
            onTogglePinNote={handleTogglePinNote}
            onToggleArchiveNote={handleToggleArchiveNote}
            onDeleteNote={handleDeleteNoteClick}
            onAttachVoice={handleAttachVoice}
            onAttachImages={handleAttachImages}
            onAttachPdf={handleAttachPdf}
            onRemoveAttachment={workspace.removeAttachment}
            onQuickAddTask={handleQuickAddTask}
            onVoiceLimitWarning={handleVoiceLimitWarning}
            onNotify={handleWorkspaceNotice}
          />
        </div>

        {isCompactWorkspace ? (
          <BottomSheet
            open={mobileTasksSheetOpen}
            onOpenChange={setMobileTasksSheetOpen}
            title={t('nav.tasks')}
            closeLabel={t('common.close')}
            className="cedar-mobile-tasks-sheet"
          >
            {tasksSidePanelNode}
          </BottomSheet>
        ) : (
          <div className="cedar-notes-workspace__tasks-pane">{tasksSidePanelNode}</div>
        )}
      </div>

      <ToastStack
        toasts={toasts}
        onDismiss={dismissToast}
        position="top-center"
        variant="pill"
        label={locale === 'en' ? 'Notifications' : 'Notificaciones'}
        dismissLabel={locale === 'en' ? 'Dismiss notification' : 'Cerrar notificación'}
      />
    </>
  );
}

export default NotesWorkspace;
