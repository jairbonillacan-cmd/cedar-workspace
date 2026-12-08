import { Blockquote } from '@tiptap/extension-blockquote';
import { Bold } from '@tiptap/extension-bold';
import { Document } from '@tiptap/extension-document';
import { HardBreak } from '@tiptap/extension-hard-break';
import { Heading } from '@tiptap/extension-heading';
import { Italic } from '@tiptap/extension-italic';
import { BulletList } from '@tiptap/extension-list/bullet-list';
import { ListItem } from '@tiptap/extension-list/item';
import { ListKeymap } from '@tiptap/extension-list/keymap';
import { OrderedList } from '@tiptap/extension-list/ordered-list';
import { TaskItem } from '@tiptap/extension-list/task-item';
import { TaskList } from '@tiptap/extension-list/task-list';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Strike } from '@tiptap/extension-strike';
import { Text } from '@tiptap/extension-text';
import { Underline } from '@tiptap/extension-underline';
import { Placeholder } from '@tiptap/extensions/placeholder';
import { UndoRedo } from '@tiptap/extensions/undo-redo';
import type { AnyExtension } from '@tiptap/react';

export type CedarHeadingLevel = 1 | 2 | 3;

export interface CedarEditorExtensionsOptions {
  readonly headingLevels?: readonly CedarHeadingLevel[];
  readonly includeBlockquote?: boolean;
  readonly includeTaskList?: boolean;
  readonly placeholder?: string | (() => string);
}

/**
 * Explicit, lean TipTap extension composition replacing `@tiptap/starter-kit`.
 * Excludes `Link` (`linkifyjs`), `Code`, `CodeBlock`, `HorizontalRule`,
 * `Gapcursor`, and `Dropcursor` to keep `vendor-editor` lean while enabling
 * interactive `- [ ]` / `- [x]` checklists in notes.
 */
export function createCedarEditorExtensions(
  options: CedarEditorExtensionsOptions = {},
): AnyExtension[] {
  const {
    headingLevels = [1, 2, 3],
    includeBlockquote = true,
    includeTaskList = true,
    placeholder,
  } = options;

  const extensions: AnyExtension[] = [
    Document,
    Paragraph,
    Text,
    Heading.configure({ levels: [...headingLevels] }),
    HardBreak,
    Bold,
    Italic,
    Strike,
    Underline,
    BulletList,
    OrderedList,
    ListItem,
    ListKeymap,
    UndoRedo,
  ];

  if (includeBlockquote) {
    extensions.push(Blockquote);
  }

  if (includeTaskList) {
    extensions.push(TaskList, TaskItem.configure({ nested: true }));
  }

  if (placeholder !== undefined) {
    extensions.push(
      Placeholder.configure({
        placeholder: typeof placeholder === 'function' ? () => placeholder() : placeholder,
        showOnlyCurrent: true,
      }),
    );
  }

  return extensions;
}
