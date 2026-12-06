import { ToastStack, cn, useToastQueue } from '@cedar/ui';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../lib/i18n';
import { NoteEditor } from './NoteEditor';
import { NoteList } from './NoteList';
import './NotesWorkspace.css';
import type { CompressImageOptions, CompressedImageResult } from './compressImage';
import { type AttachmentActionResult, useNotesWorkspace } from './useNotesWorkspace';
import type { UseVoiceRecorderOptions, VoiceRecordingResult } from './useVoiceRecorder';

export interface NotesWorkspaceProps {
  readonly defaultAiEnabled?: boolean;
  readonly saveDebounceMs?: number;
  readonly compressImage?: (
    file: File,
    options?: CompressImageOptions,
  ) => Promise<CompressedImageResult>;
  readonly voiceRecorderOptions?: Partial<UseVoiceRecorderOptions>;
  readonly className?: string;
}

const UNDO_TOAST_DURATION_MS = 8000;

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

export function NotesWorkspace({
  defaultAiEnabled = false,
  saveDebounceMs,
  compressImage,
  voiceRecorderOptions,
  className,
}: NotesWorkspaceProps): ReactNode {
  const { t, locale } = useI18n();
  const { toasts, push: pushToast, dismiss: dismissToast } = useToastQueue({ maxQueue: 6 });

  const workspace = useNotesWorkspace({
    defaultAiEnabled,
    saveDebounceMs,
    compressImage,
  });

  const {
    createNote,
    selectNote,
    deleteNote,
    restoreNote,
    attachVoice,
    attachImages,
    attachPdf,
    notes,
  } = workspace;

  const [filterQuery, setFilterQuery] = useState('');
  const [mobileView, setMobileView] = useState<'list' | 'editor'>('list');
  const [focusSignal, setFocusSignal] = useState(0);

  const prevSyncStateRef = useRef(workspace.syncSnapshot.state);
  const notesCountRef = useRef(notes.length);
  notesCountRef.current = notes.length;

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

  const handleCreateNote = useCallback(() => {
    createNote();
    setFilterQuery('');
    setMobileView('editor');
    setFocusSignal((count) => count + 1);
  }, [createNote]);

  const handleSelectNote = useCallback(
    (noteId: string) => {
      selectNote(noteId);
      setMobileView('editor');
    },
    [selectNote],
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
      if (document.querySelector('[role="dialog"]')) {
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

      if (notesCountRef.current <= 1) {
        setMobileView('list');
      }

      pushToast({
        tone: 'neutral',
        title: locale === 'en' ? 'Note deleted' : 'Nota eliminada',
        duration: UNDO_TOAST_DURATION_MS,
        action: {
          label: t('notes.undo'),
          onClick: () => {
            void restoreNote(deletedNote);
            setMobileView('editor');
          },
        },
      });
    },
    [deleteNote, locale, pushToast, restoreNote, t],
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

  return (
    <>
      <div
        className={cn('cedar-notes-workspace', className)}
        data-mobile-view={mobileView}
        data-testid="notes-workspace"
      >
        <div className="cedar-notes-workspace__list-pane">
          <NoteList
            notes={workspace.notes}
            selectedNoteId={workspace.selectedNoteId}
            attachmentsByNoteId={workspace.attachmentsByNoteId}
            filterQuery={filterQuery}
            isLoading={workspace.isInitialLoading}
            onFilterChange={setFilterQuery}
            onSelectNote={handleSelectNote}
            onCreateNote={handleCreateNote}
          />
        </div>

        <div className="cedar-notes-workspace__editor-pane">
          <NoteEditor
            note={workspace.selectedNote}
            attachments={workspace.selectedAttachments}
            syncSnapshot={workspace.syncSnapshot}
            isOnline={workspace.isOnline}
            isSaving={
              workspace.selectedNote ? workspace.isNoteSaving(workspace.selectedNote.id) : false
            }
            focusSignal={focusSignal}
            voiceRecorderOptions={voiceRecorderOptions}
            onBackMobile={() => setMobileView('list')}
            onCreateNote={handleCreateNote}
            onUpdateNote={workspace.updateNote}
            onFlushNoteSave={workspace.flushNoteSave}
            onDeleteNote={(id) => void handleDeleteNote(id)}
            onAttachVoice={handleAttachVoice}
            onAttachImages={handleAttachImages}
            onAttachPdf={handleAttachPdf}
            onRemoveAttachment={workspace.removeAttachment}
            onVoiceLimitWarning={handleVoiceLimitWarning}
          />
        </div>
      </div>

      <ToastStack
        toasts={toasts}
        onDismiss={dismissToast}
        label={locale === 'en' ? 'Notifications' : 'Notificaciones'}
        dismissLabel={locale === 'en' ? 'Dismiss notification' : 'Cerrar notificación'}
      />
    </>
  );
}

export default NotesWorkspace;
