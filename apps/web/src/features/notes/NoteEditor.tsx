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
  ThinkingStatus,
  VoiceCapsule,
  type VoiceCapsuleLabels,
  type VoiceCapsuleState,
  cn,
} from '@cedar/ui';
import Placeholder from '@tiptap/extension-placeholder';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  AlertCircle,
  Bold,
  CalendarClock,
  ChevronDown,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  List,
  ListOrdered,
  Mic,
  Plus,
  Quote,
  Sparkles,
  Strikethrough,
  Trash2,
  Type,
  Underline as UnderlineIcon,
} from 'lucide-react';
import {
  type ChangeEvent,
  type ClipboardEvent,
  type MouseEvent,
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
import {
  composeInitialNoteMarkdown,
  deriveNoteTitle,
  editorJsonToMarkdown,
  markdownToEditorHtml,
} from './noteMarkdown';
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

type BlockFormatKind = 'paragraph' | 'h1' | 'h2' | 'h3' | 'quote';

interface SyncBadgeDisplay {
  readonly label: string;
  readonly tone: BadgeTone;
  readonly state: 'saved' | 'saving' | 'offline' | 'pending' | 'error';
}

interface EditorToolbarState {
  readonly activeBlock: BlockFormatKind;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strike: boolean;
  readonly bulletList: boolean;
  readonly orderedList: boolean;
}

const DEFAULT_TOOLBAR_STATE: EditorToolbarState = {
  activeBlock: 'paragraph',
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  bulletList: false,
  orderedList: false,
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
  const editorRegionId = useId();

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

  const lastHandledFocusRef = useRef(0);
  const warningNotifiedRef = useRef(false);
  const pendingAutoPlayIdRef = useRef<string | null>(null);
  const lastEmittedRef = useRef<{ readonly noteId: string | null; readonly markdown: string }>({
    noteId: note?.id ?? null,
    markdown: composeInitialNoteMarkdown(note),
  });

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
              h3: 'Subheading',
              quote: 'Quote',
            } as const,
            bold: 'Bold',
            italic: 'Italic',
            underline: 'Underline',
            strike: 'Strikethrough',
            bulletList: 'Bullet list',
            numberedList: 'Numbered list',
            bodyPlaceholder: 'Start writing…',
            aiShortLabel: 'AI',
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
              h3: 'Subencabezado',
              quote: 'Cita',
            } as const,
            bold: 'Negrita',
            italic: 'Cursiva',
            underline: 'Subrayado',
            strike: 'Tachado',
            bulletList: 'Lista con viñetas',
            numberedList: 'Lista numerada',
            bodyPlaceholder: 'Empieza a escribir…',
            aiShortLabel: 'IA',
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

  const placeholderRef = useRef(copy.bodyPlaceholder);
  placeholderRef.current = copy.bodyPlaceholder;

  const commitMarkdownValue = useCallback(
    (nextMarkdown: string) => {
      const derivedTitle = deriveNoteTitle(nextMarkdown);
      if (!noteIdRef.current) {
        const created = onCreateNote({ title: derivedTitle, body: nextMarkdown });
        noteIdRef.current = created.id;
        lastEmittedRef.current = { noteId: created.id, markdown: nextMarkdown };
        return;
      }
      lastEmittedRef.current = { noteId: noteIdRef.current, markdown: nextMarkdown };
      onUpdateNote(noteIdRef.current, { title: derivedTitle, body: nextMarkdown });
    },
    [onCreateNote, onUpdateNote],
  );

  const commitMarkdownRef = useRef(commitMarkdownValue);
  commitMarkdownRef.current = commitMarkdownValue;

  const onFlushNoteSaveRef = useRef(onFlushNoteSave);
  onFlushNoteSaveRef.current = onFlushNoteSave;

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
        const nextMarkdown = editorJsonToMarkdown(instance.getJSON());
        commitMarkdownRef.current(nextMarkdown);
      },
      onBlur() {
        if (noteIdRef.current) {
          void onFlushNoteSaveRef.current(noteIdRef.current);
        }
      },
    },
    [],
  );

  // Keep aria-label synced when locale changes
  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    editor.view.dom.setAttribute('aria-label', t('notes.bodyPlaceholder'));
  }, [editor, t]);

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
    }
  }, [currentNoteId, discardVoice, voiceStatus]);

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
        className="cedar-note-canvas cedar-scroll-contain"
        data-testid="note-canvas"
        onMouseDown={handleCanvasSurfaceClick}
      >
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

            <div className="cedar-tiptap-wrap">
              <EditorContent editor={editor} />
            </div>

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
