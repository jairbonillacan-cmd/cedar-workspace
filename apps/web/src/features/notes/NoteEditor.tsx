import { ATTACHMENT_LIMITS, type Note } from '@cedar/domain';
import { type SupportedLocale, formatStorageBytes } from '@cedar/i18n';
import type { SyncSnapshot } from '@cedar/sync-core';
import {
  AttachmentCard,
  type AttachmentCardLabels,
  Badge,
  type BadgeTone,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  ModalDialog,
  Skeleton,
  Textarea,
  ThinkingStatus,
  VoiceCapsule,
  type VoiceCapsuleLabels,
  type VoiceCapsuleState,
  cn,
} from '@cedar/ui';
import {
  AlertCircle,
  Bold,
  CalendarClock,
  ChevronDown,
  FileText,
  Heading1,
  Heading2,
  Image as ImageIcon,
  Italic,
  List,
  ListOrdered,
  Mic,
  Plus,
  Quote,
  Sparkles,
  Trash2,
  Type,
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
import type { CreateNoteOptions, NoteUpdatePatch, WorkspaceAttachment } from './useNotesWorkspace';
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
  readonly isInitialLoading?: boolean;
  readonly focusSignal: number;
  readonly highlightedQuote?: string | null;
  readonly notesSwitcher?: ReactNode;
  readonly voiceRecorderOptions?: Partial<UseVoiceRecorderOptions>;
  readonly onCreateNote: (options?: CreateNoteOptions) => Note;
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

type BlockFormatKind = 'paragraph' | 'h1' | 'h2' | 'bullet' | 'quote';

interface SyncBadgeDisplay {
  readonly label: string;
  readonly tone: BadgeTone;
  readonly state: 'saved' | 'saving' | 'offline' | 'pending' | 'error';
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
      state: 'offline',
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

function detectBlockFormat(text: string, caretPos: number): BlockFormatKind {
  const safeCaret = Math.max(0, Math.min(caretPos, text.length));
  const lineStart = text.lastIndexOf('\n', Math.max(0, safeCaret - 1)) + 1;
  const lineEndIndex = text.indexOf('\n', safeCaret);
  const line = text.slice(lineStart, lineEndIndex === -1 ? text.length : lineEndIndex);

  if (line.startsWith('## ')) {
    return 'h2';
  }
  if (line.startsWith('# ')) {
    return 'h1';
  }
  if (line.startsWith('- ') || line.startsWith('* ')) {
    return 'bullet';
  }
  if (line.startsWith('> ')) {
    return 'quote';
  }
  return 'paragraph';
}

function applyInlineWrap(
  text: string,
  start: number,
  end: number,
  marker: string,
  placeholder: string,
): { readonly nextText: string; readonly nextStart: number; readonly nextEnd: number } {
  const selected = text.slice(start, end);
  if (selected.length > 0) {
    const alreadyWrapped =
      selected.startsWith(marker) &&
      selected.endsWith(marker) &&
      selected.length >= marker.length * 2;
    if (alreadyWrapped) {
      const unwrapped = selected.slice(marker.length, selected.length - marker.length);
      const nextText = `${text.slice(0, start)}${unwrapped}${text.slice(end)}`;
      return {
        nextText,
        nextStart: start,
        nextEnd: start + unwrapped.length,
      };
    }
    const wrapped = `${marker}${selected}${marker}`;
    const nextText = `${text.slice(0, start)}${wrapped}${text.slice(end)}`;
    return {
      nextText,
      nextStart: start + marker.length,
      nextEnd: start + marker.length + selected.length,
    };
  }

  const inserted = `${marker}${placeholder}${marker}`;
  const nextText = `${text.slice(0, start)}${inserted}${text.slice(end)}`;
  return {
    nextText,
    nextStart: start + marker.length,
    nextEnd: start + marker.length + placeholder.length,
  };
}

function applyLinePrefix(
  text: string,
  start: number,
  end: number,
  prefix: string,
  numbered = false,
): { readonly nextText: string; readonly nextStart: number; readonly nextEnd: number } {
  const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  const rawLineEnd = text.indexOf('\n', end);
  const lineEnd = rawLineEnd === -1 ? text.length : rawLineEnd;
  const slice = text.slice(lineStart, lineEnd);
  const lines = slice.split('\n');

  const transformed = lines.map((line, idx) => {
    const cleaned = line.replace(/^(#{1,3}\s+|[-*]\s+|\d+\.\s+|>\s+)/, '');
    if (!numbered && prefix.length === 0) {
      return cleaned;
    }
    const targetPrefix = numbered ? `${idx + 1}. ` : prefix;
    if (!numbered && line.startsWith(prefix)) {
      return line.slice(prefix.length);
    }
    return `${targetPrefix}${cleaned}`;
  });

  const replacement = transformed.join('\n');
  const nextText = `${text.slice(0, lineStart)}${replacement}${text.slice(lineEnd)}`;
  const cursorPos = lineStart + replacement.length;
  return {
    nextText,
    nextStart: cursorPos,
    nextEnd: cursorPos,
  };
}

export function NoteEditor({
  note,
  attachments,
  syncSnapshot,
  isOnline,
  isSaving,
  isInitialLoading = false,
  focusSignal,
  highlightedQuote = null,
  notesSwitcher,
  voiceRecorderOptions,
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
  const bodyFieldId = useId();

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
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
  const [activeBlockFormat, setActiveBlockFormat] = useState<BlockFormatKind>('paragraph');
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

  const ensureNoteId = useCallback(
    (initial?: CreateNoteOptions): string => {
      if (noteIdRef.current) {
        return noteIdRef.current;
      }
      const created = onCreateNote(initial);
      noteIdRef.current = created.id;
      return created.id;
    },
    [onCreateNote],
  );

  const handleRecordingComplete = useCallback(
    (recording: VoiceRecordingResult) => {
      const targetNoteId = ensureNoteId();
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
  const currentNoteId = note?.id ?? null;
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
        if (voiceStatus === 'recording' || voiceStatus === 'paused') {
          discardVoice();
        }
        setVoicePanelOpen(false);
      }
      setActiveBlockFormat('paragraph');
    }
  }, [currentNoteId, discardVoice, voiceStatus]);

  // Immediate 0ms focus when triggered via keyboard shortcut `N` or "Nueva nota"
  useLayoutEffect(() => {
    if (focusSignal > lastHandledFocusRef.current) {
      lastHandledFocusRef.current = focusSignal;
      const target = titleInputRef.current ?? bodyTextareaRef.current;
      target?.focus({ preventScroll: true });
    }
  }, [focusSignal]);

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

  const handleTitleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const value = event.currentTarget.value;
      const nextTitle = value.length > 0 ? value : null;
      if (!noteIdRef.current) {
        const created = onCreateNote({ title: nextTitle });
        noteIdRef.current = created.id;
        return;
      }
      onUpdateNote(noteIdRef.current, { title: nextTitle });
    },
    [onCreateNote, onUpdateNote],
  );

  const commitBodyValue = useCallback(
    (nextBody: string) => {
      if (!noteIdRef.current) {
        const created = onCreateNote({ body: nextBody });
        noteIdRef.current = created.id;
        return;
      }
      onUpdateNote(noteIdRef.current, { body: nextBody });
    },
    [onCreateNote, onUpdateNote],
  );

  const handleBodyChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const nextBody = event.currentTarget.value;
      const caret = event.currentTarget.selectionStart ?? nextBody.length;
      setActiveBlockFormat(detectBlockFormat(nextBody, caret));
      commitBodyValue(nextBody);
    },
    [commitBodyValue],
  );

  const handleSyncCaretFormat = useCallback(() => {
    const el = bodyTextareaRef.current;
    if (!el) {
      return;
    }
    setActiveBlockFormat(detectBlockFormat(el.value, el.selectionStart ?? 0));
  }, []);

  const applyBodyFormat = useCallback(
    (
      transform: (
        text: string,
        start: number,
        end: number,
      ) => { readonly nextText: string; readonly nextStart: number; readonly nextEnd: number },
    ) => {
      const el = bodyTextareaRef.current;
      const currentText = note?.body ?? el?.value ?? '';
      const start = el?.selectionStart ?? currentText.length;
      const end = el?.selectionEnd ?? currentText.length;
      const result = transform(currentText, start, end);
      commitBodyValue(result.nextText);
      setActiveBlockFormat(detectBlockFormat(result.nextText, result.nextEnd));

      const restoreSelection = () => {
        const node = bodyTextareaRef.current;
        if (!node) {
          return;
        }
        node.focus({ preventScroll: true });
        try {
          node.setSelectionRange(result.nextStart, result.nextEnd);
        } catch {
          // Ignore selection errors in restricted environments.
        }
      };

      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(restoreSelection);
      } else {
        restoreSelection();
      }
    },
    [commitBodyValue, note?.body],
  );

  const handleApplyBlockFormat = useCallback(
    (kind: BlockFormatKind) => {
      const prefixMap: Readonly<Record<BlockFormatKind, string>> = {
        paragraph: '',
        h1: '# ',
        h2: '## ',
        bullet: '- ',
        quote: '> ',
      };
      applyBodyFormat((text, start, end) => applyLinePrefix(text, start, end, prefixMap[kind]));
    },
    [applyBodyFormat],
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
        void onAttachImages(targetId, picked);
      }
      event.currentTarget.value = '';
    },
    [ensureNoteId, onAttachImages],
  );

  const handlePdfFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0];
      if (file) {
        const targetId = ensureNoteId();
        void onAttachPdf(targetId, file);
      }
      event.currentTarget.value = '';
    },
    [ensureNoteId, onAttachPdf],
  );

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLElement>) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      const imageFiles = files.filter((file) => file.type.startsWith('image/'));
      if (imageFiles.length > 0) {
        event.preventDefault();
        const targetId = ensureNoteId();
        void onAttachImages(targetId, imageFiles);
      }
    },
    [ensureNoteId, onAttachImages],
  );

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      bodyTextareaRef.current?.focus();
    }
  };

  const handleToggleAi = useCallback(() => {
    const nextChecked = !(note?.aiEnabled ?? false);
    if (!noteIdRef.current) {
      const created = onCreateNote({ aiEnabled: nextChecked });
      noteIdRef.current = created.id;
      return;
    }
    onUpdateNote(noteIdRef.current, { aiEnabled: nextChecked }, { immediate: true });
  }, [note?.aiEnabled, onCreateNote, onUpdateNote]);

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

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            toolbarLabel: 'Note formatting and capture',
            formatGroupLabel: 'Text formatting',
            captureGroupLabel: 'Attachments and voice',
            blockMenuLabel: 'Block format',
            blockLabels: {
              paragraph: 'Text',
              h1: 'Title',
              h2: 'Heading',
              bullet: 'List',
              quote: 'Quote',
            } as const,
            bold: 'Bold',
            italic: 'Italic',
            bulletList: 'Bullet list',
            numberedList: 'Numbered list',
            quote: 'Quote',
            boldPlaceholder: 'bold',
            italicPlaceholder: 'italic',
            bodyPlaceholder: 'Start writing an idea, task, or voice note…',
            quotaBannerText: 'No credits available — your note was saved',
            noCreditsChip: 'No credits',
            aiStripLabel: 'Plan with AI enabled',
            attachmentsHeading: 'Attachments',
            transcriptHeading: 'Transcript',
            openExternalLabel: 'Open document',
            linkedQuoteLabel: 'Linked passage',
          }
        : {
            toolbarLabel: 'Formato y captura de nota',
            formatGroupLabel: 'Formato de texto',
            captureGroupLabel: 'Adjuntos y voz',
            blockMenuLabel: 'Formato de bloque',
            blockLabels: {
              paragraph: 'Texto',
              h1: 'Título',
              h2: 'Encabezado',
              bullet: 'Lista',
              quote: 'Cita',
            } as const,
            bold: 'Negrita',
            italic: 'Cursiva',
            bulletList: 'Lista con viñetas',
            numberedList: 'Lista numerada',
            quote: 'Cita',
            boldPlaceholder: 'negrita',
            italicPlaceholder: 'cursiva',
            bodyPlaceholder: 'Empieza a escribir una idea, pendiente o nota de voz…',
            quotaBannerText: 'Sin créditos disponibles — tu nota se guardó',
            noCreditsChip: 'Sin créditos',
            aiStripLabel: 'Planear con IA activo',
            attachmentsHeading: 'Adjuntos',
            transcriptHeading: 'Transcripción',
            openExternalLabel: 'Abrir documento',
            linkedQuoteLabel: 'Fragmento vinculado',
          },
    [locale],
  );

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
      {/* ── Floating clean toolbar directly above the 28px rounded note canvas ── */}
      <header className="cedar-note-toolbar">
        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label={copy.toolbarLabel}
          aria-controls={bodyFieldId}
          className="cedar-note-toolbar__start"
          {...focusgroupAttrs}
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={copy.blockMenuLabel}
                title={copy.blockMenuLabel}
                className="cedar-note-toolbar__format-pill cedar-pressable"
              >
                <span>{copy.blockLabels[activeBlockFormat]}</span>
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
                icon={<List size={16} strokeWidth={1.5} />}
                shortcut="-"
                onSelect={() => handleApplyBlockFormat('bullet')}
              >
                {copy.blockLabels.bullet}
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

          <fieldset aria-label={copy.formatGroupLabel} className="cedar-note-toolbar__group">
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              aria-label={copy.bold}
              title={copy.bold}
              icon={<Bold size={16} strokeWidth={1.5} />}
              onClick={() =>
                applyBodyFormat((text, start, end) =>
                  applyInlineWrap(text, start, end, '**', copy.boldPlaceholder),
                )
              }
            />
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              aria-label={copy.italic}
              title={copy.italic}
              icon={<Italic size={16} strokeWidth={1.5} />}
              onClick={() =>
                applyBodyFormat((text, start, end) =>
                  applyInlineWrap(text, start, end, '*', copy.italicPlaceholder),
                )
              }
            />
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              aria-label={copy.bulletList}
              title={copy.bulletList}
              icon={<List size={16} strokeWidth={1.5} />}
              onClick={() =>
                applyBodyFormat((text, start, end) => applyLinePrefix(text, start, end, '- '))
              }
            />
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              aria-label={copy.numberedList}
              title={copy.numberedList}
              icon={<ListOrdered size={16} strokeWidth={1.5} />}
              onClick={() =>
                applyBodyFormat((text, start, end) =>
                  applyLinePrefix(text, start, end, '1. ', true),
                )
              }
            />
            <IconButton
              variant="ghost"
              size="sm"
              shape="squircle"
              aria-label={copy.quote}
              title={copy.quote}
              icon={<Quote size={16} strokeWidth={1.5} />}
              onClick={() =>
                applyBodyFormat((text, start, end) => applyLinePrefix(text, start, end, '> '))
              }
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
                icon={<ImageIcon size={16} strokeWidth={1.5} />}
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
              icon={<FileText size={16} strokeWidth={1.5} />}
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
              icon={<Mic size={16} strokeWidth={1.5} />}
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

          <IconButton
            variant="ghost"
            size="sm"
            shape="squircle"
            aria-label={t('notes.newNote')}
            title={`${t('notes.newNote')} (N)`}
            icon={<Plus size={16} strokeWidth={1.5} />}
            className="cedar-no-motion"
            onClick={() => onCreateNote()}
          />

          <button
            type="button"
            role="switch"
            aria-checked={aiEnabled}
            data-active={aiEnabled ? 'true' : undefined}
            className="cedar-note-toolbar__ai-toggle cedar-pressable"
            onClick={handleToggleAi}
          >
            <Sparkles size={15} strokeWidth={1.5} aria-hidden="true" />
            <span className="cedar-note-toolbar__ai-label">{t('notes.planWithAi')}</span>
            {aiEnabled ? <span className="cedar-note-toolbar__ai-dot" aria-hidden="true" /> : null}
          </button>

          <IconButton
            variant="ghost"
            size="sm"
            shape="squircle"
            disabled={note === null}
            aria-label={t('notes.deleteNote')}
            title={t('notes.deleteNote')}
            icon={<Trash2 size={16} strokeWidth={1.5} />}
            onClick={() => {
              if (note) {
                onDeleteNote(note.id);
              }
            }}
          />
        </div>
      </header>

      {/* ── Giant 28px rounded soft matte note surface (ZERO outer borders) ── */}
      <div className="cedar-note-canvas cedar-scroll-contain" data-testid="note-canvas">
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
              <output className="cedar-notes-editor__notice cedar-flow-in">
                <AlertCircle
                  size={16}
                  strokeWidth={1.5}
                  aria-hidden="true"
                  className="cedar-notes-editor__notice-icon"
                />
                <span>{t('notes.conflictBackupLabel')}</span>
              </output>
            ) : null}

            {highlightedQuote ? (
              <output
                data-testid="highlighted-source-quote"
                className="cedar-note-canvas__quote-highlight cedar-flow-in"
              >
                <Quote size={14} strokeWidth={1.5} aria-hidden="true" />
                <span className="sr-only">{copy.linkedQuoteLabel}: </span>
                <span className="cedar-note-canvas__quote-text">“{highlightedQuote}”</span>
              </output>
            ) : null}

            <input
              ref={titleInputRef}
              type="text"
              name="note-title"
              autoComplete="off"
              aria-label={t('notes.titlePlaceholder')}
              placeholder={t('notes.titlePlaceholder')}
              value={note?.title ?? ''}
              onChange={handleTitleChange}
              onKeyDown={handleTitleKeyDown}
              onBlur={() => {
                if (noteIdRef.current) {
                  void onFlushNoteSave(noteIdRef.current);
                }
              }}
              className="cedar-notes-editor__title-input"
            />

            <Textarea
              id={bodyFieldId}
              ref={bodyTextareaRef}
              name="note-body"
              variant="borderless"
              autoGrow
              minRows={10}
              autoComplete="off"
              aria-label={t('notes.bodyPlaceholder')}
              placeholder={copy.bodyPlaceholder}
              value={note?.body ?? ''}
              onChange={handleBodyChange}
              onSelect={handleSyncCaretFormat}
              onClick={handleSyncCaretFormat}
              onKeyUp={handleSyncCaretFormat}
              onBlur={() => {
                if (noteIdRef.current) {
                  void onFlushNoteSave(noteIdRef.current);
                }
              }}
              className="cedar-notes-editor__body-field"
              textareaClassName="cedar-notes-editor__body-textarea"
            />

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
                      voiceRecorder.discard();
                      if (activeAudioAttachment === null) {
                        setVoicePanelOpen(false);
                      }
                    } else if (activeAudioAttachment !== null && note) {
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
                        if (activeAudioAttachment?.id === attachment.id) {
                          safePauseAudio(audioRef.current, true);
                          setIsPlayingAudio(false);
                        }
                        if (note) {
                          void onRemoveAttachment(note.id, attachment.id);
                        }
                      }}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {note?.aiEnabled ? (
              <aside
                className="cedar-notes-editor__ai-strip cedar-flow-in"
                aria-label={t('notes.planWithAi')}
              >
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
                      <span className="cedar-notes-editor__ai-strip-title">
                        {copy.aiStripLabel}
                      </span>
                      <span className="cedar-notes-editor__ai-strip-desc">
                        {t('ai.proposalsEmpty')}
                      </span>
                    </div>
                  </div>
                )}
              </aside>
            ) : null}
          </div>
        )}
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
              {copy.openExternalLabel}
            </a>
          </div>
        ) : null}
      </ModalDialog>
    </section>
  );
}
