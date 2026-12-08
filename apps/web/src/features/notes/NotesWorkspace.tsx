import type { Note } from '@cedar/domain';
import { ToastStack, cn, useToastQueue } from '@cedar/ui';
import { ChevronDown, FileText, ListChecks } from 'lucide-react';
import {
  type ComponentType,
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useI18n } from '../../lib/i18n';
import { useOptionalRouter } from '../../lib/router';
import { isEditableElement } from '../../lib/runtime-utils';
import { useCompactViewport } from '../../lib/use-compact-viewport';
import { NoteEditor } from './NoteEditor';
import type { NoteListProps } from './NoteList';
import type { NotesMobileBottomSheetProps } from './NotesMobileBottomSheet';
import type { NotesSwitcherOverlayProps } from './NotesSwitcherOverlay';
import './NotesWorkspace.css';
import type { TaskDetailModalProps } from './TaskDetailModal';
import { TasksSidePanel } from './TasksSidePanel';
import { type AiSyncMode, writeAiSyncMode } from './aiNoteScheduler';
import type { CompressImageOptions, CompressedImageResult } from './compressImage';
import { createNoteQuoteHoverStore } from './noteQuoteHoverStore';
import type { LinkedSourceQuoteItem } from './sourceQuotesExtension';
import { useNoteAiOrchestrator } from './useNoteAiOrchestrator';
import {
  type AttachmentActionResult,
  type CreateNoteOptions,
  useNotesWorkspace,
} from './useNotesWorkspace';
import type { UseVoiceRecorderOptions, VoiceRecordingResult } from './useVoiceRecorder';

type ExtendedTaskDetailModalProps = TaskDetailModalProps & {
  readonly onUpdateSubtask?: (taskId: string, subtaskId: string, title: string) => void;
  readonly onDeleteSubtask?: (taskId: string, subtaskId: string) => void;
};

const LazyTaskDetailModal = lazy(() =>
  import('./TaskDetailModal').then((module) => ({
    default: module.TaskDetailModal as ComponentType<ExtendedTaskDetailModalProps>,
  })),
);

let notesSwitcherOverlayPromise: Promise<{
  default: ComponentType<NotesSwitcherOverlayProps>;
}> | null = null;
const loadNotesSwitcherOverlay = () => {
  if (!notesSwitcherOverlayPromise) {
    notesSwitcherOverlayPromise = import('./NotesSwitcherOverlay').then((module) => ({
      default: module.NotesSwitcherOverlay,
    }));
  }
  return notesSwitcherOverlayPromise;
};
const LazyNotesSwitcherOverlay = lazy(loadNotesSwitcherOverlay);

let notesMobileBottomSheetPromise: Promise<{
  default: ComponentType<NotesMobileBottomSheetProps>;
}> | null = null;
const loadNotesMobileBottomSheet = () => {
  if (!notesMobileBottomSheetPromise) {
    notesMobileBottomSheetPromise = import('./NotesMobileBottomSheet').then((module) => ({
      default: module.NotesMobileBottomSheet,
    }));
  }
  return notesMobileBottomSheetPromise;
};
const LazyNotesMobileBottomSheet = lazy(loadNotesMobileBottomSheet);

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

export function NotesWorkspace({
  defaultAiEnabled = false,
  defaultAiSyncMode = 'review',
  saveDebounceMs,
  compressImage,
  voiceRecorderOptions,
  className,
}: NotesWorkspaceProps): ReactNode {
  const { t, locale } = useI18n();
  const router = useOptionalRouter();
  const { toasts, push: pushToast, dismiss: dismissToast } = useToastQueue({ maxQueue: 6 });
  const isCompactWorkspace = useCompactViewport(59.99);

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
  const [selectedTagFilter, setSelectedTagFilter] = useState<string | null>(null);
  const [notesSwitcherOpen, setNotesSwitcherOpen] = useState(false);
  const [notesSwitcherMounted, setNotesSwitcherMounted] = useState(false);
  const [mobileTasksSheetOpen, setMobileTasksSheetOpen] = useState(false);
  const [mobileTasksSheetMounted, setMobileTasksSheetMounted] = useState(false);
  const [inspectedTaskId, setInspectedTaskId] = useState<string | null>(null);
  const [taskModalMounted, setTaskModalMounted] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const [quoteHoverStore] = useState(createNoteQuoteHoverStore);
  const [aiSyncMode, setAiSyncMode] = useState<AiSyncMode>(defaultAiSyncMode);
  const [blurFlushSignal, setBlurFlushSignal] = useState(0);
  const restoreTasksSheetOnDetailCloseRef = useRef(false);

  const handleWorkspaceNotice = useCallback(
    (notice: {
      readonly title: string;
      readonly tone?: 'neutral' | 'success' | 'warning' | 'danger';
      readonly action?: { readonly label: string; readonly onClick: () => void };
    }) => {
      pushToast({
        tone: notice.tone ?? 'neutral',
        title: notice.title,
        ...(notice.action ? { duration: UNDO_TOAST_DURATION_MS, action: notice.action } : {}),
      });
    },
    [pushToast],
  );

  // Headless AI + tasks orchestrator stays mounted even when the mobile Tasks BottomSheet is closed.
  const noteAi = useNoteAiOrchestrator({
    activeNote: workspace.selectedNote,
    attachments: workspace.selectedAttachments,
    isOnline: workspace.isOnline,
    aiSyncMode,
    blurFlushSignal,
    onUpdateNote: updateNote,
    onFlushNoteSave: workspace.flushNoteSave,
    onSyncNow: workspace.syncNow,
    onNotify: handleWorkspaceNotice,
  });

  const inspectedTask = useMemo(
    () =>
      inspectedTaskId ? (noteAi.tasks.find((item) => item.id === inspectedTaskId) ?? null) : null,
    [inspectedTaskId, noteAi.tasks],
  );

  const handleAiSyncModeChange = useCallback((nextMode: AiSyncMode) => {
    setAiSyncMode(nextMode);
    writeAiSyncMode(nextMode);
  }, []);

  const handleClickLinkedItemFromEditor = useCallback(
    (item: LinkedSourceQuoteItem) => {
      if (item.kind === 'task') {
        restoreTasksSheetOnDetailCloseRef.current = false;
        if (isCompactWorkspace && mobileTasksSheetOpen) {
          setMobileTasksSheetOpen(false);
        }
        setTaskModalMounted(true);
        setInspectedTaskId(item.id);
        return;
      }
      if (item.kind === 'event') {
        router?.push('/calendar', { query: { event: item.id } });
        return;
      }
      if (item.kind === 'in_mind') {
        router?.push('/tasks', { query: { view: 'in_mind', nudge: item.id } });
      }
    },
    [isCompactWorkspace, mobileTasksSheetOpen, router],
  );

  const handleInspectTaskFromPanel = useCallback(
    (taskId: string) => {
      if (isCompactWorkspace) {
        restoreTasksSheetOnDetailCloseRef.current = mobileTasksSheetOpen;
        if (mobileTasksSheetOpen) {
          setMobileTasksSheetOpen(false);
        }
      } else {
        restoreTasksSheetOnDetailCloseRef.current = false;
      }
      setTaskModalMounted(true);
      setInspectedTaskId(taskId);
    },
    [isCompactWorkspace, mobileTasksSheetOpen],
  );

  const handleCloseTaskInspector = useCallback(() => {
    setInspectedTaskId(null);
    if (isCompactWorkspace && restoreTasksSheetOnDetailCloseRef.current) {
      restoreTasksSheetOnDetailCloseRef.current = false;
      setMobileTasksSheetOpen(true);
      return;
    }
    restoreTasksSheetOnDetailCloseRef.current = false;
  }, [isCompactWorkspace]);

  const handleEditorBlur = useCallback(() => {
    setBlurFlushSignal((count) => count + 1);
  }, []);

  const handlePrewarmNotesSwitcher = useCallback(() => {
    void loadNotesSwitcherOverlay();
  }, []);

  const handleOpenNotesSwitcher = useCallback(() => {
    setNotesSwitcherMounted(true);
    setNotesSwitcherOpen(true);
  }, []);

  const handlePrewarmMobileTasksSheet = useCallback(() => {
    void loadNotesMobileBottomSheet();
  }, []);

  const handleOpenMobileTasksSheet = useCallback(() => {
    restoreTasksSheetOnDetailCloseRef.current = false;
    setInspectedTaskId(null);
    setMobileTasksSheetMounted(true);
    setMobileTasksSheetOpen(true);
  }, []);

  // Close mobile Tasks BottomSheet automatically if viewport expands to desktop split view
  useEffect(() => {
    if (!isCompactWorkspace) {
      restoreTasksSheetOnDetailCloseRef.current = false;
      if (mobileTasksSheetOpen) {
        setMobileTasksSheetOpen(false);
      }
    }
  }, [isCompactWorkspace, mobileTasksSheetOpen]);

  const activeNoteId = workspace.selectedNoteId;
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
      quoteHoverStore.clear();
    }
  }, [activeNoteId, quoteHoverStore]);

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
        setSelectedTagFilter(null);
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

  const handleRestoreDeletedNote = useCallback(
    (note: Note) => {
      void restoreNote(note).then(() => {
        setNotesSwitcherOpen(false);
        pushToast({
          tone: 'success',
          title: locale === 'en' ? 'Note restored' : 'Nota restaurada',
        });
      });
    },
    [locale, pushToast, restoreNote],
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

  const noteListProps = useMemo<NoteListProps>(
    () => ({
      notes: workspace.notes,
      deletedNotes: workspace.deletedNotes,
      selectedNoteId: workspace.selectedNoteId,
      attachmentsByNoteId: workspace.attachmentsByNoteId,
      filterQuery,
      selectedTag: selectedTagFilter,
      isLoading: workspace.isInitialLoading,
      hideHeading: isCompactWorkspace,
      onFilterChange: setFilterQuery,
      onSelectTag: setSelectedTagFilter,
      onSelectNote: handleSelectNote,
      onCreateNote: handleCreateBlankNote,
      onTogglePinNote: handleTogglePinNote,
      onToggleArchiveNote: handleToggleArchiveNote,
      onDeleteNote: handleDeleteNoteClick,
      onRestoreNote: handleRestoreDeletedNote,
    }),
    [
      filterQuery,
      handleCreateBlankNote,
      handleDeleteNoteClick,
      handleRestoreDeletedNote,
      handleSelectNote,
      handleToggleArchiveNote,
      handleTogglePinNote,
      isCompactWorkspace,
      selectedTagFilter,
      workspace.attachmentsByNoteId,
      workspace.deletedNotes,
      workspace.isInitialLoading,
      workspace.notes,
      workspace.selectedNoteId,
    ],
  );

  const notesSwitcher = useMemo(() => {
    const switcherTriggerLabel =
      locale === 'en'
        ? `Recent notes (${activeNotesCount})`
        : `Notas recientes (${activeNotesCount})`;

    const standaloneTriggerButton = (
      <button
        type="button"
        data-testid="notes-switcher-trigger"
        aria-label={switcherTriggerLabel}
        aria-haspopup="dialog"
        aria-expanded={notesSwitcherOpen}
        className="cedar-note-toolbar__notes-pill cedar-pressable"
        onPointerEnter={handlePrewarmNotesSwitcher}
        onFocus={handlePrewarmNotesSwitcher}
        onClick={handleOpenNotesSwitcher}
      >
        <FileText size={15} strokeWidth={1.5} aria-hidden="true" />
        <span>{t('nav.notes')}</span>
        <span className="cedar-note-toolbar__notes-count cedar-tabular">{activeNotesCount}</span>
        <ChevronDown size={13} strokeWidth={1.5} aria-hidden="true" />
      </button>
    );

    if (!notesSwitcherMounted) {
      return standaloneTriggerButton;
    }

    const overlayTriggerButton = (
      <button
        type="button"
        data-testid="notes-switcher-trigger"
        aria-label={switcherTriggerLabel}
        aria-expanded={notesSwitcherOpen}
        className="cedar-note-toolbar__notes-pill cedar-pressable"
        onClick={isCompactWorkspace ? handleOpenNotesSwitcher : undefined}
      >
        <FileText size={15} strokeWidth={1.5} aria-hidden="true" />
        <span>{t('nav.notes')}</span>
        <span className="cedar-note-toolbar__notes-count cedar-tabular">{activeNotesCount}</span>
        <ChevronDown size={13} strokeWidth={1.5} aria-hidden="true" />
      </button>
    );

    return (
      <Suspense fallback={standaloneTriggerButton}>
        <LazyNotesSwitcherOverlay
          open={notesSwitcherOpen}
          onOpenChange={setNotesSwitcherOpen}
          isCompactWorkspace={isCompactWorkspace}
          triggerButton={overlayTriggerButton}
          title={t('nav.notes')}
          closeLabel={t('common.close')}
          noteListProps={noteListProps}
        />
      </Suspense>
    );
  }, [
    activeNotesCount,
    handleOpenNotesSwitcher,
    handlePrewarmNotesSwitcher,
    isCompactWorkspace,
    locale,
    noteListProps,
    notesSwitcherMounted,
    notesSwitcherOpen,
    t,
  ]);

  const { panelCounts } = noteAi;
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

  const mobileTasksTrigger = useMemo(
    () =>
      isCompactWorkspace ? (
        <button
          type="button"
          data-testid="mobile-tasks-trigger"
          aria-label={mobileTasksAriaLabel}
          aria-expanded={mobileTasksSheetOpen}
          data-has-proposals={hasPendingProposals ? 'true' : undefined}
          className="cedar-note-toolbar__mobile-tasks-btn cedar-pressable"
          onPointerEnter={handlePrewarmMobileTasksSheet}
          onFocus={handlePrewarmMobileTasksSheet}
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
      ) : null,
    [
      handleOpenMobileTasksSheet,
      handlePrewarmMobileTasksSheet,
      hasPendingProposals,
      isCompactWorkspace,
      mobileTasksAriaLabel,
      mobileTasksBadgeCount,
      mobileTasksSheetOpen,
      t,
    ],
  );

  const tasksSidePanelNode = (
    <TasksSidePanel
      activeNote={workspace.selectedNote}
      activeAttachments={workspace.selectedAttachments}
      controller={noteAi}
      isOnline={workspace.isOnline}
      hideHeading={isCompactWorkspace}
      aiSyncMode={aiSyncMode}
      onAiSyncModeChange={handleAiSyncModeChange}
      quoteHoverStore={quoteHoverStore}
      onInspectTask={handleInspectTaskFromPanel}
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
            syncState={workspace.syncSnapshot.state}
            isOnline={workspace.isOnline}
            isSaving={
              workspace.selectedNote ? workspace.isNoteSaving(workspace.selectedNote.id) : false
            }
            isAiAnalyzing={noteAi.isAnalyzing}
            isInitialLoading={workspace.isInitialLoading}
            focusSignal={focusSignal}
            quoteHoverStore={quoteHoverStore}
            linkedQuoteItems={noteAi.linkedQuoteItems}
            isSubmittingCaretFeedback={noteAi.isSubmittingCaretFeedback}
            notesSwitcher={notesSwitcher}
            mobileTasksTrigger={mobileTasksTrigger}
            voiceRecorderOptions={voiceRecorderOptions}
            onCreateNote={handleCreateNote}
            onUpdateNote={workspace.updateNote}
            onFlushNoteSave={workspace.flushNoteSave}
            onSyncNow={workspace.syncNow}
            onEditorBlur={handleEditorBlur}
            onClickLinkedItem={handleClickLinkedItemFromEditor}
            onSubmitCaretFeedback={noteAi.handleNoteFeedbackInstruction}
            onReanalyzeNote={noteAi.reanalyzeNote}
            onTogglePinNote={handleTogglePinNote}
            onToggleArchiveNote={handleToggleArchiveNote}
            onDeleteNote={handleDeleteNoteClick}
            onAttachVoice={handleAttachVoice}
            onAttachImages={handleAttachImages}
            onAttachPdf={handleAttachPdf}
            onRemoveAttachment={workspace.removeAttachment}
            onQuickAddTask={noteAi.addTask}
            onVoiceLimitWarning={handleVoiceLimitWarning}
            onNotify={handleWorkspaceNotice}
          />
        </div>

        {isCompactWorkspace ? (
          mobileTasksSheetMounted ? (
            <Suspense fallback={null}>
              <LazyNotesMobileBottomSheet
                open={mobileTasksSheetOpen}
                onOpenChange={setMobileTasksSheetOpen}
                title={t('nav.tasks')}
                closeLabel={t('common.close')}
              >
                {tasksSidePanelNode}
              </LazyNotesMobileBottomSheet>
            </Suspense>
          ) : null
        ) : (
          <div className="cedar-notes-workspace__tasks-pane">{tasksSidePanelNode}</div>
        )}
      </div>

      {/* Sibling Task Inspector eliminates BottomSheet-in-BottomSheet nesting on compact viewports */}
      {taskModalMounted ? (
        <Suspense fallback={null}>
          <LazyTaskDetailModal
            task={inspectedTask}
            locale={locale}
            onClose={handleCloseTaskInspector}
            onUpdateTask={noteAi.updateTask}
            onToggleSubtask={noteAi.toggleSubtask}
            onAddSubtask={noteAi.addSubtask}
            onUpdateSubtask={noteAi.updateSubtask}
            onDeleteSubtask={noteAi.deleteSubtask}
            onArchiveTask={noteAi.archiveTask}
            onDeleteTask={noteAi.deleteTask}
          />
        </Suspense>
      ) : null}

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
