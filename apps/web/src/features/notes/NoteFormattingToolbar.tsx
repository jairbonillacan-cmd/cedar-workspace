import { ATTACHMENT_LIMITS } from '@cedar/domain/constants';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  cn,
} from '@cedar/ui';
import { type Editor, useEditorState } from '@tiptap/react';
import {
  Bold,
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
  Quote,
  Redo2,
  Strikethrough,
  Type,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react';
import {
  type ChangeEvent,
  type MouseEvent,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import { useI18n } from '../../lib/i18n';

export type BlockFormatKind = 'paragraph' | 'h1' | 'h2' | 'h3' | 'quote';

export interface EditorToolbarState {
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

export const DEFAULT_TOOLBAR_STATE: EditorToolbarState = {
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

function areToolbarStatesEqual(a: EditorToolbarState, b: EditorToolbarState | null): boolean {
  if (b === null) {
    return false;
  }
  return (
    a.activeBlock === b.activeBlock &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.bulletList === b.bulletList &&
    a.orderedList === b.orderedList &&
    a.canUndo === b.canUndo &&
    a.canRedo === b.canRedo
  );
}

export interface NoteFormattingToolbarProps {
  readonly editor: Editor | null;
  readonly editorRegionId: string;
  readonly imageCount: number;
  readonly isRecordingOrPaused: boolean;
  readonly onImageFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onPdfFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onPrewarmVoiceDock: () => void;
  readonly onToggleVoiceRecording: () => void;
}

export const NoteFormattingToolbar = memo(function NoteFormattingToolbar({
  editor,
  editorRegionId,
  imageCount,
  isRecordingOrPaused,
  onImageFileChange,
  onPdfFileChange,
  onPrewarmVoiceDock,
  onToggleVoiceRecording,
}: NoteFormattingToolbarProps): ReactNode {
  const { t, locale } = useI18n();
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);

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
          },
    [locale],
  );

  const toolbarState =
    useEditorState({
      editor,
      equalityFn: areToolbarStatesEqual,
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

  const focusgroupAttrs = { focusgroup: 'toolbar wrap' } as Record<string, string>;

  return (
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
          onPointerEnter={onPrewarmVoiceDock}
          onFocus={onPrewarmVoiceDock}
          onClick={onToggleVoiceRecording}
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
        onChange={onImageFileChange}
      />

      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf"
        tabIndex={-1}
        aria-label={t('notes.attachPdf')}
        data-testid="notes-pdf-file-input"
        className="sr-only"
        onChange={onPdfFileChange}
      />
    </div>
  );
});
