import { ATTACHMENT_LIMITS, type Note } from '@cedar/domain';
import { type SupportedLocale, formatStorageBytes } from '@cedar/i18n';
import type { SyncSnapshot } from '@cedar/sync-core';
import {
  AttachmentCard,
  type AttachmentCardLabels,
  Badge,
  type BadgeTone,
  Button,
  IconButton,
  ModalDialog,
  Textarea,
  ThinkingStatus,
  Toggle,
  VoiceCapsule,
  type VoiceCapsuleLabels,
  type VoiceCapsuleState,
} from '@cedar/ui';
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  FileText,
  Image as ImageIcon,
  Mic,
  Trash2,
} from 'lucide-react';
import {
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useI18n } from '../../lib/i18n';
import type { NoteUpdatePatch, WorkspaceAttachment } from './useNotesWorkspace';
import {
  type UseVoiceRecorderOptions,
  type VoiceRecordingResult,
  getVoiceRecorderErrorMessage,
  useVoiceRecorder,
} from './useVoiceRecorder';

export interface NoteEditorProps {
  readonly note: Note | null;
  readonly attachments: readonly WorkspaceAttachment[];
  readonly syncSnapshot: SyncSnapshot;
  readonly isOnline: boolean;
  readonly isSaving: boolean;
  readonly focusSignal: number;
  readonly voiceRecorderOptions?: Partial<UseVoiceRecorderOptions>;
  readonly onBackMobile?: () => void;
  readonly onCreateNote: () => void;
  readonly onUpdateNote: (
    noteId: string,
    patch: NoteUpdatePatch,
    options?: { readonly immediate?: boolean },
  ) => void;
  readonly onFlushNoteSave: (noteId?: string) => Promise<void>;
  readonly onDeleteNote: (noteId: string) => void;
  readonly onAttachVoice: (noteId: string, recording: VoiceRecordingResult) => Promise<void>;
  readonly onAttachImages: (noteId: string, files: readonly File[] | FileList) => Promise<void>;
  readonly onAttachPdf: (noteId: string, file: File) => Promise<void>;
  readonly onRemoveAttachment: (noteId: string, attachmentId: string) => Promise<void>;
  readonly onVoiceLimitWarning?: () => void;
}

interface SyncBadgeDisplay {
  readonly label: string;
  readonly tone: BadgeTone;
  readonly dot?: boolean;
}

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
  pendingAttachmentsCount: number,
  t: ReturnType<typeof useI18n>['t'],
  locale: 'es' | 'en',
): SyncBadgeDisplay {
  if (!isOnline || syncSnapshot.state === 'offline') {
    return {
      label: t('notes.syncOffline'),
      tone: 'warning',
      dot: true,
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
      dot: true,
    };
  }

  if (isSaving || syncSnapshot.state === 'syncing') {
    return {
      label: t('notes.syncSaving'),
      tone: 'neutral',
      dot: true,
    };
  }

  if (syncSnapshot.state === 'error') {
    return {
      label: locale === 'en' ? 'Sync error' : 'Error al sincronizar',
      tone: 'danger',
      dot: true,
    };
  }

  return {
    label: t('notes.syncSaved'),
    tone: 'success',
    dot: true,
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

export function NoteEditor({
  note,
  attachments,
  syncSnapshot,
  isOnline,
  isSaving,
  focusSignal,
  voiceRecorderOptions,
  onBackMobile,
  onCreateNote,
  onUpdateNote,
  onFlushNoteSave,
  onDeleteNote,
  onAttachVoice,
  onAttachImages,
  onAttachPdf,
  onRemoveAttachment,
  onVoiceLimitWarning,
}: NoteEditorProps): ReactNode {
  const { t, locale } = useI18n();
  const attachmentsHeadingId = useId();

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const noteIdRef = useRef<string | null>(note?.id ?? null);
  noteIdRef.current = note?.id ?? null;

  const [voicePanelOpen, setVoicePanelOpen] = useState(false);
  const [activeAudioId, setActiveAudioId] = useState<string | null>(null);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [playbackSeconds, setPlaybackSeconds] = useState(0);
  const [previewAttachment, setPreviewAttachment] = useState<WorkspaceAttachment | null>(null);
  const lastHandledFocusRef = useRef(0);
  const warningNotifiedRef = useRef(false);
  const pendingAutoPlayIdRef = useRef<string | null>(null);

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

  const handleRecordingComplete = useCallback(
    (recording: VoiceRecordingResult) => {
      const currentNoteId = noteIdRef.current;
      if (!currentNoteId) {
        return;
      }
      void onAttachVoice(currentNoteId, recording);
    },
    [onAttachVoice],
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

  // Reset playback and recorder state cleanly when switching notes
  const currentNoteId = note?.id ?? null;
  const previousNoteIdRef = useRef<string | null>(currentNoteId);
  useEffect(() => {
    if (previousNoteIdRef.current !== currentNoteId) {
      previousNoteIdRef.current = currentNoteId;
      pendingAutoPlayIdRef.current = null;
      safePauseAudio(audioRef.current, true);
      setIsPlayingAudio(false);
      setPlaybackSeconds(0);
      setActiveAudioId(null);
      setPreviewAttachment(null);
      if (voiceStatus === 'recording' || voiceStatus === 'paused') {
        discardVoice();
      }
      setVoicePanelOpen(false);
    }
  }, [currentNoteId, discardVoice, voiceStatus]);

  // Immediate 0ms focus when triggered via keyboard shortcut `N` or "Nueva nota"
  useLayoutEffect(() => {
    if (focusSignal > lastHandledFocusRef.current && note !== null) {
      lastHandledFocusRef.current = focusSignal;
      const target = titleInputRef.current ?? bodyTextareaRef.current;
      target?.focus({ preventScroll: true });
    }
  }, [focusSignal, note]);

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

  const handleOpenVoiceControl = useCallback(() => {
    if (voiceStatus === 'recording' || voiceStatus === 'paused') {
      void stopVoice();
      return;
    }
    setVoicePanelOpen(true);
    void startVoice();
  }, [startVoice, stopVoice, voiceStatus]);

  const handleImageFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = event.currentTarget.files;
      if (note && files && files.length > 0) {
        const picked = Array.from(files);
        void onAttachImages(note.id, picked);
      }
      event.currentTarget.value = '';
    },
    [note, onAttachImages],
  );

  const handlePdfFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0];
      if (note && file) {
        void onAttachPdf(note.id, file);
      }
      event.currentTarget.value = '';
    },
    [note, onAttachPdf],
  );

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      if (!note) {
        return;
      }
      const files = Array.from(event.clipboardData?.files ?? []);
      const imageFiles = files.filter((file) => file.type.startsWith('image/'));
      if (imageFiles.length > 0) {
        event.preventDefault();
        void onAttachImages(note.id, imageFiles);
      }
    },
    [note, onAttachImages],
  );

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      bodyTextareaRef.current?.focus();
    }
  };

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

      setPreviewAttachment(attachment);
    },
    [activeAudioAttachment?.id, discardVoice, isPlayingAudio, voiceStatus],
  );

  if (!note) {
    const emptyHeading = locale === 'en' ? 'Select or create a note' : 'Selecciona o crea una nota';
    const emptyHint =
      locale === 'en'
        ? 'Press N to start capturing text, voice, images, or PDFs'
        : 'Pulsa N para empezar a capturar texto, voz, imágenes o PDFs';

    return (
      <section className="cedar-notes-editor cedar-notes-editor--empty" aria-label={t('nav.notes')}>
        <div className="cedar-notes-editor__empty-card">
          <p className="cedar-notes-editor__empty-title">{emptyHeading}</p>
          <p className="cedar-notes-editor__empty-hint">{emptyHint}</p>
          <Button variant="primary" size="md" onClick={onCreateNote}>
            {t('notes.newNote')}
          </Button>
        </div>
      </section>
    );
  }

  const syncBadge = getSyncBadge(
    syncSnapshot,
    isOnline,
    isSaving,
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

  const quotaBannerText =
    locale === 'en'
      ? 'No credits available — your note was saved'
      : 'Sin créditos disponibles — tu nota se guardó';

  const aiStripLabel = locale === 'en' ? 'Plan with AI enabled' : 'Planear con IA activo';

  const attachmentsHeading = locale === 'en' ? 'Attachments' : 'Adjuntos';
  const transcriptHeading = locale === 'en' ? 'Transcript' : 'Transcripción';
  const openExternalLabel = locale === 'en' ? 'Open document' : 'Abrir documento';
  const isRecordingOrPaused =
    voiceRecorder.status === 'recording' || voiceRecorder.status === 'paused';

  return (
    <section
      className="cedar-notes-editor"
      aria-label={note.title?.trim() || t('nav.notes')}
      onPaste={handlePaste}
    >
      <header className="cedar-notes-editor__toolbar">
        <div className="cedar-notes-editor__toolbar-start">
          {onBackMobile ? (
            <Button
              variant="ghost"
              size="sm"
              leftIcon={<ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />}
              onClick={onBackMobile}
              className="cedar-notes-editor__back-btn"
            >
              {t('nav.notes')}
            </Button>
          ) : null}

          <Badge size="sm" tone={syncBadge.tone} dot={syncBadge.dot} data-testid="notes-sync-badge">
            {syncBadge.label}
          </Badge>
        </div>

        <div className="cedar-notes-editor__toolbar-end">
          <Toggle
            accent="cedar"
            label={t('notes.planWithAi')}
            labelPosition="start"
            checked={note.aiEnabled}
            onCheckedChange={(checked) =>
              onUpdateNote(note.id, { aiEnabled: checked }, { immediate: true })
            }
          />

          <IconButton
            variant="ghost"
            size="sm"
            aria-label={t('notes.deleteNote')}
            icon={<Trash2 size={16} strokeWidth={1.5} />}
            onClick={() => onDeleteNote(note.id)}
          />
        </div>
      </header>

      <div className="cedar-notes-editor__scroll cedar-scroll-contain">
        <div className="cedar-notes-editor__canvas">
          {note.aiStatus === 'quota_blocked' ? (
            <output
              aria-live="polite"
              data-testid="quota-blocked-banner"
              className="cedar-notes-editor__notice cedar-notes-editor__notice--warning"
            >
              <AlertCircle
                size={16}
                strokeWidth={1.5}
                aria-hidden="true"
                className="cedar-notes-editor__notice-icon"
              />
              <span>{quotaBannerText}</span>
            </output>
          ) : null}

          {note.conflictCopyBody ? (
            <output className="cedar-notes-editor__notice">
              <AlertCircle
                size={16}
                strokeWidth={1.5}
                aria-hidden="true"
                className="cedar-notes-editor__notice-icon"
              />
              <span>{t('notes.conflictBackupLabel')}</span>
            </output>
          ) : null}

          <input
            ref={titleInputRef}
            type="text"
            name="note-title"
            autoComplete="off"
            aria-label={t('notes.titlePlaceholder')}
            placeholder={t('notes.titlePlaceholder')}
            value={note.title ?? ''}
            onChange={(event) =>
              onUpdateNote(note.id, {
                title: event.currentTarget.value.length > 0 ? event.currentTarget.value : null,
              })
            }
            onKeyDown={handleTitleKeyDown}
            onBlur={() => void onFlushNoteSave(note.id)}
            className="cedar-notes-editor__title-input"
          />

          <Textarea
            ref={bodyTextareaRef}
            name="note-body"
            variant="borderless"
            autoGrow
            minRows={8}
            autoComplete="off"
            aria-label={t('notes.bodyPlaceholder')}
            placeholder={t('notes.bodyPlaceholder')}
            value={note.body}
            onChange={(event) => onUpdateNote(note.id, { body: event.currentTarget.value })}
            onBlur={() => void onFlushNoteSave(note.id)}
            className="cedar-notes-editor__body-field"
            textareaClassName="cedar-notes-editor__body-textarea"
          />

          {note.transcript ? (
            <div className="cedar-notes-editor__transcript">
              <p className="cedar-notes-editor__section-label">{transcriptHeading}</p>
              <p className="cedar-notes-editor__transcript-text">{note.transcript}</p>
            </div>
          ) : null}

          <div
            className="cedar-notes-editor__capture-bar"
            role="toolbar"
            aria-label={attachmentsHeading}
          >
            <Button
              variant={isRecordingOrPaused ? 'primary' : 'secondary'}
              size="sm"
              leftIcon={<Mic size={16} strokeWidth={1.5} aria-hidden="true" />}
              aria-pressed={isRecordingOrPaused}
              onClick={handleOpenVoiceControl}
            >
              {isRecordingOrPaused ? t('notes.stopRecording') : t('notes.recordVoice')}
            </Button>

            <Button
              variant="secondary"
              size="sm"
              leftIcon={<ImageIcon size={16} strokeWidth={1.5} aria-hidden="true" />}
              onClick={() => imageInputRef.current?.click()}
            >
              {t('notes.attachImage')}
            </Button>

            <Button
              variant="secondary"
              size="sm"
              leftIcon={<FileText size={16} strokeWidth={1.5} aria-hidden="true" />}
              onClick={() => pdfInputRef.current?.click()}
            >
              {t('notes.attachPdf')}
            </Button>

            {imageCount > 0 ? (
              <span className="cedar-notes-editor__limit-meta cedar-tabular">
                {imageCount} / {ATTACHMENT_LIMITS.MAX_IMAGES_PER_NOTE}
              </span>
            ) : null}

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

          {showVoiceCapsule ? (
            <div className="cedar-notes-editor__voice-slot">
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
                  setVoicePanelOpen(true);
                  void voiceRecorder.start();
                }}
                onPause={voiceRecorder.pause}
                onResume={voiceRecorder.resume}
                onStop={() => void voiceRecorder.stop()}
                onPlayToggle={() => void handleTogglePlayAudio()}
                onDiscard={() => {
                  if (isRecorderActive) {
                    voiceRecorder.discard();
                    if (activeAudioAttachment === null) {
                      setVoicePanelOpen(false);
                    }
                  } else if (activeAudioAttachment !== null) {
                    safePauseAudio(audioRef.current, true);
                    setIsPlayingAudio(false);
                    setPlaybackSeconds(0);
                    void onRemoveAttachment(note.id, activeAudioAttachment.id);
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
              className="cedar-notes-editor__attachments"
              aria-labelledby={attachmentsHeadingId}
            >
              <p id={attachmentsHeadingId} className="cedar-notes-editor__section-label">
                {attachmentsHeading}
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
                      if (activeAudioAttachment?.id === attachment.id) {
                        safePauseAudio(audioRef.current, true);
                        setIsPlayingAudio(false);
                      }
                      void onRemoveAttachment(note.id, attachment.id);
                    }}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {note.aiEnabled ? (
            <aside className="cedar-notes-editor__ai-strip" aria-label={t('notes.planWithAi')}>
              {note.aiStatus === 'processing' ? (
                <ThinkingStatus state="thinking" label={`${t('ai.analyzing')}…`} />
              ) : (
                <div className="cedar-notes-editor__ai-strip-content">
                  <CalendarClock
                    size={16}
                    strokeWidth={1.5}
                    aria-hidden="true"
                    className="cedar-notes-editor__ai-strip-icon"
                  />
                  <div className="cedar-notes-editor__ai-strip-copy">
                    <span className="cedar-notes-editor__ai-strip-title">{aiStripLabel}</span>
                    <span className="cedar-notes-editor__ai-strip-desc">
                      {t('ai.proposalsEmpty')}
                    </span>
                  </div>
                </div>
              )}
            </aside>
          ) : null}
        </div>
      </div>

      <ModalDialog
        open={previewAttachment !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewAttachment(null);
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
          <img
            src={previewAttachment.contentUrl}
            alt={previewAttachment.fileName}
            width={previewAttachment.widthPx ?? 800}
            height={previewAttachment.heightPx ?? 600}
            className="cedar-notes-editor__preview-img"
          />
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
              {openExternalLabel}
            </a>
          </div>
        ) : null}
      </ModalDialog>
    </section>
  );
}
