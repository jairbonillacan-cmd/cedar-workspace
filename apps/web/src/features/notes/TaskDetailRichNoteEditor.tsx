import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
} from '@cedar/ui';
import Placeholder from '@tiptap/extension-placeholder';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  Bold,
  ChevronDown,
  Heading1,
  Heading2,
  Italic,
  List,
  ListOrdered,
  Strikethrough,
  Type,
  Underline as UnderlineIcon,
} from 'lucide-react';
import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef } from 'react';
import { editorJsonToMarkdown, markdownToEditorHtml } from './noteMarkdown';

type MiniBlockKind = 'paragraph' | 'h1' | 'h2';

export interface TaskDetailRichNoteEditorCopy {
  readonly notesPlaceholder: string;
  readonly blockLabels: Record<MiniBlockKind, string>;
  readonly bold: string;
  readonly italic: string;
  readonly underline: string;
  readonly strike: string;
  readonly bulletList: string;
  readonly orderedList: string;
  readonly toolbarLabel?: string;
  readonly textStyleLabel?: string;
}

export interface TaskDetailRichNoteEditorProps {
  readonly taskId: string;
  readonly notes: string;
  readonly copy: TaskDetailRichNoteEditorCopy;
  readonly onChangeNotes: (taskId: string, nextNotes: string | null) => void;
}

const NOTES_DEBOUNCE_MS = 250;

export default function TaskDetailRichNoteEditor({
  taskId,
  notes,
  copy,
  onChangeNotes,
}: TaskDetailRichNoteEditorProps): ReactNode {
  const taskIdRef = useRef<string>(taskId);
  taskIdRef.current = taskId;

  const onChangeNotesRef = useRef(onChangeNotes);
  onChangeNotesRef.current = onChangeNotes;

  const notesPlaceholderRef = useRef(copy.notesPlaceholder);
  notesPlaceholderRef.current = copy.notesPlaceholder;

  const lastNotesRef = useRef<{ taskId: string; notes: string }>({ taskId, notes });
  const pendingFlushRef = useRef<{ taskId: string; notes: string | null } | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  const flushPendingNotes = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const pending = pendingFlushRef.current;
    if (pending !== null) {
      pendingFlushRef.current = null;
      onChangeNotesRef.current(pending.taskId, pending.notes);
    }
  }, []);

  const miniEditor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2] },
          code: false,
          codeBlock: false,
          horizontalRule: false,
          link: false,
        }),
        Placeholder.configure({
          placeholder: () => notesPlaceholderRef.current,
          showOnlyCurrent: true,
        }),
      ],
      content: markdownToEditorHtml(notes),
      immediatelyRender: true,
      editorProps: {
        attributes: {
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': copy.notesPlaceholder,
          class: 'cedar-tiptap cedar-tiptap--mini',
        },
      },
      onUpdate({ editor: instance }) {
        const currentId = taskIdRef.current;
        if (!currentId) {
          return;
        }
        const md = editorJsonToMarkdown(instance.getJSON());
        lastNotesRef.current = { taskId: currentId, notes: md };
        pendingFlushRef.current = { taskId: currentId, notes: md || null };
        if (debounceTimerRef.current !== null) {
          window.clearTimeout(debounceTimerRef.current);
        }
        debounceTimerRef.current = window.setTimeout(() => {
          debounceTimerRef.current = null;
          const pending = pendingFlushRef.current;
          if (pending !== null) {
            pendingFlushRef.current = null;
            onChangeNotesRef.current(pending.taskId, pending.notes);
          }
        }, NOTES_DEBOUNCE_MS);
      },
      onBlur() {
        flushPendingNotes();
      },
    },
    [],
  );

  useEffect(() => {
    if (!miniEditor || miniEditor.isDestroyed) {
      return;
    }
    if (lastNotesRef.current.taskId !== taskId) {
      flushPendingNotes();
    } else if (pendingFlushRef.current?.taskId === taskId) {
      return;
    }
    if (lastNotesRef.current.taskId === taskId && lastNotesRef.current.notes === notes) {
      return;
    }
    lastNotesRef.current = { taskId, notes };
    miniEditor.commands.setContent(markdownToEditorHtml(notes), { emitUpdate: false });
  }, [flushPendingNotes, miniEditor, notes, taskId]);

  useEffect(() => {
    return () => {
      flushPendingNotes();
    };
  }, [flushPendingNotes]);

  const miniToolbarState = useEditorState({
    editor: miniEditor,
    selector: ({ editor: active }) => {
      if (!active) {
        return {
          block: 'paragraph' as MiniBlockKind,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          bulletList: false,
          orderedList: false,
        };
      }
      let block: MiniBlockKind = 'paragraph';
      if (active.isActive('heading', { level: 1 })) {
        block = 'h1';
      } else if (active.isActive('heading', { level: 2 })) {
        block = 'h2';
      }
      return {
        block,
        bold: active.isActive('bold'),
        italic: active.isActive('italic'),
        underline: active.isActive('underline'),
        strike: active.isActive('strike'),
        bulletList: active.isActive('bulletList'),
        orderedList: active.isActive('orderedList'),
      };
    },
  }) ?? {
    block: 'paragraph' as MiniBlockKind,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    bulletList: false,
    orderedList: false,
  };

  const keepFocus = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  }, []);

  return (
    <div className="cedar-task-inspector__editor">
      <div
        role="toolbar"
        aria-label={copy.toolbarLabel ?? copy.notesPlaceholder}
        className="cedar-task-inspector__editor-toolbar"
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${copy.textStyleLabel ?? copy.blockLabels.paragraph}: ${copy.blockLabels[miniToolbarState.block]}`}
              className="cedar-note-toolbar__format-trigger cedar-pressable"
            >
              <span>{copy.blockLabels[miniToolbarState.block]}</span>
              <ChevronDown size={13} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              icon={<Type size={14} strokeWidth={1.5} />}
              onSelect={() => miniEditor?.chain().focus().setParagraph().run()}
            >
              {copy.blockLabels.paragraph}
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={<Heading1 size={14} strokeWidth={1.5} />}
              onSelect={() => miniEditor?.chain().focus().setHeading({ level: 1 }).run()}
            >
              {copy.blockLabels.h1}
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={<Heading2 size={14} strokeWidth={1.5} />}
              onSelect={() => miniEditor?.chain().focus().setHeading({ level: 2 }).run()}
            >
              {copy.blockLabels.h2}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="cedar-task-inspector__editor-icons">
          <IconButton
            variant="ghost"
            size="sm"
            active={miniToolbarState.bold}
            aria-pressed={miniToolbarState.bold}
            aria-label={copy.bold}
            icon={<Bold size={14} strokeWidth={1.75} />}
            onMouseDown={keepFocus}
            onClick={() => miniEditor?.chain().focus().toggleBold().run()}
          />
          <IconButton
            variant="ghost"
            size="sm"
            active={miniToolbarState.italic}
            aria-pressed={miniToolbarState.italic}
            aria-label={copy.italic}
            icon={<Italic size={14} strokeWidth={1.75} />}
            onMouseDown={keepFocus}
            onClick={() => miniEditor?.chain().focus().toggleItalic().run()}
          />
          <IconButton
            variant="ghost"
            size="sm"
            active={miniToolbarState.underline}
            aria-pressed={miniToolbarState.underline}
            aria-label={copy.underline}
            icon={<UnderlineIcon size={14} strokeWidth={1.75} />}
            onMouseDown={keepFocus}
            onClick={() => miniEditor?.chain().focus().toggleUnderline().run()}
          />
          <IconButton
            variant="ghost"
            size="sm"
            active={miniToolbarState.strike}
            aria-pressed={miniToolbarState.strike}
            aria-label={copy.strike}
            icon={<Strikethrough size={14} strokeWidth={1.75} />}
            onMouseDown={keepFocus}
            onClick={() => miniEditor?.chain().focus().toggleStrike().run()}
          />
          <IconButton
            variant="ghost"
            size="sm"
            active={miniToolbarState.bulletList}
            aria-pressed={miniToolbarState.bulletList}
            aria-label={copy.bulletList}
            icon={<List size={14} strokeWidth={1.75} />}
            onMouseDown={keepFocus}
            onClick={() => miniEditor?.chain().focus().toggleBulletList().run()}
          />
          <IconButton
            variant="ghost"
            size="sm"
            active={miniToolbarState.orderedList}
            aria-pressed={miniToolbarState.orderedList}
            aria-label={copy.orderedList}
            icon={<ListOrdered size={14} strokeWidth={1.75} />}
            onMouseDown={keepFocus}
            onClick={() => miniEditor?.chain().focus().toggleOrderedList().run()}
          />
        </div>
      </div>

      <div className="cedar-task-inspector__editor-canvas">
        <EditorContent editor={miniEditor} />
      </div>
    </div>
  );
}
