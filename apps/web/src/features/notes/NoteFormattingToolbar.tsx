import { ATTACHMENT_LIMITS } from '@cedar/domain/constants';
import { IconButton, cn } from '@cedar/ui';
import { type Editor, useEditorState } from '@tiptap/react';
import {
  Bold,
  ChevronDown,
  FileText,
  Image as ImageIcon,
  Italic,
  List,
  ListOrdered,
  ListTodo,
  Mic,
  Redo2,
  Strikethrough,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react';
import {
  type ChangeEvent,
  type ComponentType,
  type FocusEvent,
  type MouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useI18n } from '../../lib/i18n';
import type { NoteBlockFormatMenuProps } from './NoteBlockFormatMenu';

let noteBlockFormatMenuPromise: Promise<{
  default: ComponentType<NoteBlockFormatMenuProps>;
}> | null = null;
const loadNoteBlockFormatMenu = () => {
  if (!noteBlockFormatMenuPromise) {
    noteBlockFormatMenuPromise = import('./NoteBlockFormatMenu').then((module) => ({
      default: module.NoteBlockFormatMenu,
    }));
  }
  return noteBlockFormatMenuPromise;
};
const LazyNoteBlockFormatMenu = lazy(loadNoteBlockFormatMenu);

const TOOLBAR_ITEM_IDS = [
  'block-format',
  'undo',
  'redo',
  'bold',
  'italic',
  'underline',
  'strike',
  'bullet-list',
  'ordered-list',
  'task-list',
  'attach-image',
  'attach-pdf',
  'voice',
] as const;

type ToolbarItemId = (typeof TOOLBAR_ITEM_IDS)[number];

function isToolbarItemId(value: string | null): value is ToolbarItemId {
  return value !== null && (TOOLBAR_ITEM_IDS as readonly string[]).includes(value);
}

export type BlockFormatKind = 'paragraph' | 'h1' | 'h2' | 'h3' | 'quote';

export interface EditorToolbarState {
  readonly activeBlock: BlockFormatKind;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strike: boolean;
  readonly bulletList: boolean;
  readonly orderedList: boolean;
  readonly taskList: boolean;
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
  taskList: false,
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
    a.taskList === b.taskList &&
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
  const itemRefs = useRef<Partial<Record<ToolbarItemId, HTMLButtonElement | null>>>({});
  const [activeItemId, setActiveItemId] = useState<ToolbarItemId>('block-format');
  const [blockMenuMounted, setBlockMenuMounted] = useState(false);
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);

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
            taskList: 'Checklist',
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
            taskList: 'Lista de tareas',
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
          taskList: activeEditor.isActive('taskList'),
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

  const supportsNativeFocusgroup =
    typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype;

  const isItemDisabled = useCallback(
    (id: ToolbarItemId): boolean => {
      if (id === 'undo') {
        return !toolbarState.canUndo;
      }
      if (id === 'redo') {
        return !toolbarState.canRedo;
      }
      return false;
    },
    [toolbarState.canRedo, toolbarState.canUndo],
  );

  // Deterministically keep exactly ONE enabled toolbar button at tabIndex={0} whenever Undo/Redo disable.
  const effectiveActiveItemId: ToolbarItemId = isItemDisabled(activeItemId)
    ? (TOOLBAR_ITEM_IDS.find((id) => !isItemDisabled(id)) ?? 'block-format')
    : activeItemId;

  useEffect(() => {
    if (effectiveActiveItemId !== activeItemId) {
      setActiveItemId(effectiveActiveItemId);
    }
  }, [activeItemId, effectiveActiveItemId]);

  // Precompute stable ref callbacks once to avoid 13x detach/re-attach ref churn per render
  const itemRefCallbacks = useMemo(() => {
    const callbacks = {} as Record<ToolbarItemId, (node: HTMLButtonElement | null) => void>;
    for (const id of TOOLBAR_ITEM_IDS) {
      callbacks[id] = (node: HTMLButtonElement | null) => {
        itemRefs.current[id] = node;
      };
    }
    return callbacks;
  }, []);

  const getItemTabIndex = (id: ToolbarItemId): number | undefined => {
    if (supportsNativeFocusgroup) {
      return undefined;
    }
    if (isItemDisabled(id)) {
      return -1;
    }
    return effectiveActiveItemId === id ? 0 : -1;
  };

  const handleToolbarFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      if (supportsNativeFocusgroup) {
        return;
      }
      const target = event.target;
      if (!(target instanceof HTMLButtonElement)) {
        return;
      }
      const id = target.getAttribute('data-toolbar-item');
      if (isToolbarItemId(id) && !isItemDisabled(id)) {
        setActiveItemId(id);
      }
    },
    [isItemDisabled, supportsNativeFocusgroup],
  );

  const handleToolbarKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (supportsNativeFocusgroup) {
        return;
      }
      if (
        event.key !== 'ArrowRight' &&
        event.key !== 'ArrowLeft' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return;
      }
      const target = event.target;
      if (!(target instanceof HTMLButtonElement)) {
        return;
      }
      const currentAttr = target.getAttribute('data-toolbar-item');
      if (!isToolbarItemId(currentAttr)) {
        return;
      }

      const enabledIds = TOOLBAR_ITEM_IDS.filter((id) => {
        if (isItemDisabled(id)) {
          return false;
        }
        const button = itemRefs.current[id];
        return button !== null && button !== undefined && !button.disabled;
      });
      if (enabledIds.length === 0) {
        return;
      }

      const currentIdx = enabledIds.indexOf(currentAttr);
      if (currentIdx === -1) {
        return;
      }

      const bar = toolbarRef.current;
      const rtl =
        bar !== null && typeof window !== 'undefined' && typeof getComputedStyle === 'function'
          ? getComputedStyle(bar).direction === 'rtl'
          : false;

      let nextIdx: number;
      if (event.key === 'ArrowRight') {
        nextIdx = (currentIdx + (rtl ? -1 : 1) + enabledIds.length) % enabledIds.length;
      } else if (event.key === 'ArrowLeft') {
        nextIdx = (currentIdx + (rtl ? 1 : -1) + enabledIds.length) % enabledIds.length;
      } else if (event.key === 'Home') {
        nextIdx = 0;
      } else {
        nextIdx = enabledIds.length - 1;
      }

      const nextId = enabledIds[nextIdx];
      if (!nextId) {
        return;
      }

      event.preventDefault();
      setActiveItemId(nextId);
      itemRefs.current[nextId]?.focus();
    },
    [isItemDisabled, supportsNativeFocusgroup],
  );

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

  const handlePrewarmBlockMenu = useCallback(() => {
    void loadNoteBlockFormatMenu();
  }, []);

  const handleActivateBlockMenu = useCallback(() => {
    setBlockMenuMounted(true);
    setBlockMenuOpen(true);
  }, []);

  const handlePlainBlockMenuKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
        event.preventDefault();
        setBlockMenuMounted(true);
        setBlockMenuOpen(true);
      }
    },
    [],
  );

  const keepEditorFocusOnMouseDown = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  }, []);

  const focusgroupAttrs = { focusgroup: 'toolbar wrap' } as Record<string, string>;
  const blockFormatTabIndex = getItemTabIndex('block-format');

  const plainBlockFormatTrigger = (
    <button
      ref={itemRefCallbacks['block-format']}
      type="button"
      tabIndex={blockFormatTabIndex}
      data-toolbar-item="block-format"
      aria-label={copy.blockMenuLabel}
      aria-haspopup="menu"
      aria-expanded={blockMenuOpen}
      title={copy.blockMenuLabel}
      className="cedar-note-toolbar__format-trigger cedar-pressable"
      onPointerEnter={handlePrewarmBlockMenu}
      onFocus={handlePrewarmBlockMenu}
      onClick={handleActivateBlockMenu}
      onKeyDown={handlePlainBlockMenuKeyDown}
    >
      <span>{copy.blockLabels[toolbarState.activeBlock]}</span>
      <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
    </button>
  );

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={copy.toolbarLabel}
      aria-controls={editorRegionId}
      className="cedar-note-toolbar__start"
      onFocus={handleToolbarFocus}
      onKeyDown={handleToolbarKeyDown}
      {...focusgroupAttrs}
    >
      {blockMenuMounted ? (
        <Suspense fallback={plainBlockFormatTrigger}>
          <LazyNoteBlockFormatMenu
            open={blockMenuOpen}
            onOpenChange={setBlockMenuOpen}
            triggerRef={itemRefCallbacks['block-format']}
            tabIndex={blockFormatTabIndex}
            activeBlock={toolbarState.activeBlock}
            blockMenuLabel={copy.blockMenuLabel}
            blockLabels={copy.blockLabels}
            onApplyBlockFormat={handleApplyBlockFormat}
          />
        </Suspense>
      ) : (
        plainBlockFormatTrigger
      )}

      <hr
        aria-orientation="vertical"
        className="cedar-note-toolbar__sep cedar-note-toolbar__sep--history"
      />

      {/* biome-ignore lint/a11y/useSemanticElements: WAI-ARIA toolbar groups use role="group" instead of legendless <fieldset> */}
      <div
        role="group"
        aria-label={copy.historyGroupLabel}
        className="cedar-note-toolbar__group cedar-note-toolbar__group--history"
      >
        <IconButton
          ref={itemRefCallbacks.undo}
          variant="ghost"
          size="sm"
          shape="squircle"
          disabled={!toolbarState.canUndo}
          tabIndex={getItemTabIndex('undo')}
          data-toolbar-item="undo"
          aria-label={copy.undoEdit}
          title={copy.undoEdit}
          icon={<Undo2 size={15} strokeWidth={1.65} />}
          onMouseDown={keepEditorFocusOnMouseDown}
          onClick={() => editor?.chain().focus().undo().run()}
        />
        <IconButton
          ref={itemRefCallbacks.redo}
          variant="ghost"
          size="sm"
          shape="squircle"
          disabled={!toolbarState.canRedo}
          tabIndex={getItemTabIndex('redo')}
          data-toolbar-item="redo"
          aria-label={copy.redoEdit}
          title={copy.redoEdit}
          icon={<Redo2 size={15} strokeWidth={1.65} />}
          onMouseDown={keepEditorFocusOnMouseDown}
          onClick={() => editor?.chain().focus().redo().run()}
        />
      </div>

      <hr aria-orientation="vertical" className="cedar-note-toolbar__sep" />

      {/* biome-ignore lint/a11y/useSemanticElements: WAI-ARIA toolbar groups use role="group" instead of legendless <fieldset> */}
      <div role="group" aria-label={copy.formatGroupLabel} className="cedar-note-toolbar__group">
        <IconButton
          ref={itemRefCallbacks.bold}
          variant="ghost"
          size="sm"
          shape="squircle"
          active={toolbarState.bold}
          aria-pressed={toolbarState.bold}
          tabIndex={getItemTabIndex('bold')}
          data-toolbar-item="bold"
          aria-label={copy.bold}
          title={copy.bold}
          icon={<Bold size={15} strokeWidth={1.75} />}
          onMouseDown={keepEditorFocusOnMouseDown}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        />
        <IconButton
          ref={itemRefCallbacks.italic}
          variant="ghost"
          size="sm"
          shape="squircle"
          active={toolbarState.italic}
          aria-pressed={toolbarState.italic}
          tabIndex={getItemTabIndex('italic')}
          data-toolbar-item="italic"
          aria-label={copy.italic}
          title={copy.italic}
          icon={<Italic size={15} strokeWidth={1.75} />}
          onMouseDown={keepEditorFocusOnMouseDown}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        />
        <IconButton
          ref={itemRefCallbacks.underline}
          variant="ghost"
          size="sm"
          shape="squircle"
          active={toolbarState.underline}
          aria-pressed={toolbarState.underline}
          tabIndex={getItemTabIndex('underline')}
          data-toolbar-item="underline"
          aria-label={copy.underline}
          title={copy.underline}
          icon={<UnderlineIcon size={15} strokeWidth={1.75} />}
          onMouseDown={keepEditorFocusOnMouseDown}
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
        />
        <IconButton
          ref={itemRefCallbacks.strike}
          variant="ghost"
          size="sm"
          shape="squircle"
          active={toolbarState.strike}
          aria-pressed={toolbarState.strike}
          tabIndex={getItemTabIndex('strike')}
          data-toolbar-item="strike"
          aria-label={copy.strike}
          title={copy.strike}
          icon={<Strikethrough size={15} strokeWidth={1.75} />}
          onMouseDown={keepEditorFocusOnMouseDown}
          onClick={() => editor?.chain().focus().toggleStrike().run()}
        />
        <IconButton
          ref={itemRefCallbacks['bullet-list']}
          variant="ghost"
          size="sm"
          shape="squircle"
          active={toolbarState.bulletList}
          aria-pressed={toolbarState.bulletList}
          tabIndex={getItemTabIndex('bullet-list')}
          data-toolbar-item="bullet-list"
          aria-label={copy.bulletList}
          title={copy.bulletList}
          icon={<List size={15} strokeWidth={1.75} />}
          onMouseDown={keepEditorFocusOnMouseDown}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
        />
        <IconButton
          ref={itemRefCallbacks['ordered-list']}
          variant="ghost"
          size="sm"
          shape="squircle"
          active={toolbarState.orderedList}
          aria-pressed={toolbarState.orderedList}
          tabIndex={getItemTabIndex('ordered-list')}
          data-toolbar-item="ordered-list"
          aria-label={copy.numberedList}
          title={copy.numberedList}
          icon={<ListOrdered size={15} strokeWidth={1.75} />}
          onMouseDown={keepEditorFocusOnMouseDown}
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
        />
        <IconButton
          ref={itemRefCallbacks['task-list']}
          variant="ghost"
          size="sm"
          shape="squircle"
          active={toolbarState.taskList}
          aria-pressed={toolbarState.taskList}
          tabIndex={getItemTabIndex('task-list')}
          data-toolbar-item="task-list"
          aria-label={copy.taskList}
          title={copy.taskList}
          icon={<ListTodo size={15} strokeWidth={1.75} />}
          onMouseDown={keepEditorFocusOnMouseDown}
          onClick={() => editor?.chain().focus().toggleTaskList().run()}
        />
      </div>

      <hr aria-orientation="vertical" className="cedar-note-toolbar__sep" />

      {/* biome-ignore lint/a11y/useSemanticElements: WAI-ARIA toolbar groups use role="group" instead of legendless <fieldset> */}
      <div role="group" aria-label={copy.captureGroupLabel} className="cedar-note-toolbar__group">
        <span className="cedar-note-toolbar__attach-wrap">
          <IconButton
            ref={itemRefCallbacks['attach-image']}
            variant="ghost"
            size="sm"
            shape="squircle"
            tabIndex={getItemTabIndex('attach-image')}
            data-toolbar-item="attach-image"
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
          ref={itemRefCallbacks['attach-pdf']}
          variant="ghost"
          size="sm"
          shape="squircle"
          tabIndex={getItemTabIndex('attach-pdf')}
          data-toolbar-item="attach-pdf"
          aria-label={t('notes.attachPdf')}
          title={t('notes.attachPdf')}
          icon={<FileText size={15} strokeWidth={1.5} />}
          onClick={() => pdfInputRef.current?.click()}
        />

        <IconButton
          ref={itemRefCallbacks.voice}
          variant={isRecordingOrPaused ? 'secondary' : 'ghost'}
          size="sm"
          shape="squircle"
          active={isRecordingOrPaused}
          aria-pressed={isRecordingOrPaused}
          tabIndex={getItemTabIndex('voice')}
          data-toolbar-item="voice"
          aria-label={isRecordingOrPaused ? t('notes.stopRecording') : t('notes.recordVoice')}
          title={isRecordingOrPaused ? t('notes.stopRecording') : t('notes.recordVoice')}
          icon={<Mic size={15} strokeWidth={1.5} />}
          className={cn(isRecordingOrPaused && 'cedar-note-toolbar__voice-btn--active')}
          onPointerEnter={onPrewarmVoiceDock}
          onFocus={onPrewarmVoiceDock}
          onClick={onToggleVoiceRecording}
        />
      </div>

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
