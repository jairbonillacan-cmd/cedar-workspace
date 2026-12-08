import type { Note } from '@cedar/domain';
import type { JSONContent } from '@tiptap/react';

const MAX_DERIVED_TITLE_LEN = 120;
const TASK_ITEM_LINE_RE = /^(\s*)[-*]\s+\[([ xX])\]\s?(.*)$/;
const BULLET_LINE_RE = /^[-*]\s+/;

interface ParsedTaskItem {
  readonly indent: number;
  readonly checked: boolean;
  readonly contentHtml: string;
  readonly children: ParsedTaskItem[];
}

function renderTaskListTree(items: readonly ParsedTaskItem[]): string {
  const html = items
    .map((item) => {
      const nestedHtml = item.children.length > 0 ? renderTaskListTree(item.children) : '';
      return `<li data-type="taskItem" data-checked="${item.checked ? 'true' : 'false'}"><p>${item.contentHtml}</p>${nestedHtml}</li>`;
    })
    .join('');
  return `<ul data-type="taskList">${html}</ul>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderInlineMarkdownToHtml(raw: string): string {
  let html = escapeHtml(raw);
  // Restore safe <u>...</u> underline spans first
  html = html.replace(/&lt;u&gt;([\s\S]*?)&lt;\/u&gt;/g, '<u>$1</u>');
  // Bold (**text**)
  html = html.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  // Strikethrough (~~text~~)
  html = html.replace(/~~([^~]+?)~~/g, '<s>$1</s>');
  // Italic (*text*)
  html = html.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  return html;
}

/**
 * Converts clean Markdown stored in `Note.body` into safe HTML for TipTap hydration.
 * Escapes arbitrary HTML while supporting headings (H1-H3), interactive checklists,
 * bullet/numbered lists, blockquotes, bold, italic, underline, and strikethrough.
 */
export function markdownToEditorHtml(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (normalized.trim().length === 0) {
    return '';
  }

  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const line = lines[idx] ?? '';

    if (line.trim().length === 0) {
      // Preserve intentional blank spacing between non-adjacent lines
      idx += 1;
      continue;
    }

    if (TASK_ITEM_LINE_RE.test(line)) {
      const roots: ParsedTaskItem[] = [];
      const stack: ParsedTaskItem[] = [];
      while (idx < lines.length) {
        const taskMatch = TASK_ITEM_LINE_RE.exec(lines[idx] ?? '');
        if (!taskMatch) {
          break;
        }
        const indent = (taskMatch[1] ?? '').replace(/\t/g, '  ').length;
        const checked = (taskMatch[2] ?? '').toLowerCase() === 'x';
        const contentHtml = renderInlineMarkdownToHtml(taskMatch[3] ?? '');
        const node: ParsedTaskItem = { indent, checked, contentHtml, children: [] };

        while (stack.length > 0 && (stack[stack.length - 1]?.indent ?? 0) >= indent) {
          stack.pop();
        }
        const parent = stack[stack.length - 1];
        if (parent) {
          parent.children.push(node);
        } else {
          roots.push(node);
        }
        stack.push(node);
        idx += 1;
      }
      blocks.push(renderTaskListTree(roots));
      continue;
    }

    if (BULLET_LINE_RE.test(line)) {
      const items: string[] = [];
      while (
        idx < lines.length &&
        BULLET_LINE_RE.test(lines[idx] ?? '') &&
        !TASK_ITEM_LINE_RE.test(lines[idx] ?? '')
      ) {
        const content = (lines[idx] ?? '').replace(BULLET_LINE_RE, '');
        items.push(`<li><p>${renderInlineMarkdownToHtml(content)}</p></li>`);
        idx += 1;
      }
      blocks.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (idx < lines.length && /^\d+\.\s+/.test(lines[idx] ?? '')) {
        const content = (lines[idx] ?? '').replace(/^\d+\.\s+/, '');
        items.push(`<li><p>${renderInlineMarkdownToHtml(content)}</p></li>`);
        idx += 1;
      }
      blocks.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (idx < lines.length && /^>\s?/.test(lines[idx] ?? '')) {
        const content = (lines[idx] ?? '').replace(/^>\s?/, '');
        quoteLines.push(`<p>${renderInlineMarkdownToHtml(content)}</p>`);
        idx += 1;
      }
      blocks.push(`<blockquote>${quoteLines.join('')}</blockquote>`);
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]?.length ?? 1;
      const content = headingMatch[2] ?? '';
      blocks.push(`<h${level}>${renderInlineMarkdownToHtml(content)}</h${level}>`);
      idx += 1;
      continue;
    }

    blocks.push(`<p>${renderInlineMarkdownToHtml(line)}</p>`);
    idx += 1;
  }

  return blocks.join('');
}

function serializeInlineNodes(nodes: readonly JSONContent[] | undefined): string {
  if (!nodes || nodes.length === 0) {
    return '';
  }

  return nodes
    .map((node) => {
      if (node.type === 'hardBreak') {
        return '\n';
      }
      if (node.type !== 'text' || typeof node.text !== 'string') {
        return serializeInlineNodes(node.content);
      }

      let chunk = node.text;
      const markTypes = new Set((node.marks ?? []).map((mark) => mark.type));

      if (markTypes.has('underline')) {
        chunk = `<u>${chunk}</u>`;
      }
      if (markTypes.has('strike')) {
        chunk = `~~${chunk}~~`;
      }
      if (markTypes.has('italic')) {
        chunk = `*${chunk}*`;
      }
      if (markTypes.has('bold')) {
        chunk = `**${chunk}**`;
      }

      return chunk;
    })
    .join('');
}

function serializeListItem(node: JSONContent): string {
  const parts = (node.content ?? []).map((child) => {
    if (child.type === 'paragraph' || child.type === 'heading') {
      return serializeInlineNodes(child.content);
    }
    if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList') {
      return serializeBlockNode(child)
        .split('\n')
        .map((line) => `  ${line}`)
        .join('\n');
    }
    return serializeBlockNode(child);
  });
  if (parts.length <= 1) {
    return (parts[0] ?? '').trim();
  }
  return parts.join('\n').trimEnd();
}

function serializeBlockNode(node: JSONContent): string {
  switch (node.type) {
    case 'heading': {
      const rawLevel = typeof node.attrs?.level === 'number' ? node.attrs.level : 1;
      const level = Math.min(3, Math.max(1, rawLevel));
      return `${'#'.repeat(level)} ${serializeInlineNodes(node.content)}`;
    }
    case 'paragraph':
      return serializeInlineNodes(node.content);
    case 'taskList':
      return (node.content ?? []).map((item) => serializeBlockNode(item)).join('\n');
    case 'taskItem': {
      const checked = Boolean(node.attrs?.checked);
      return `- [${checked ? 'x' : ' '}] ${serializeListItem(node)}`;
    }
    case 'bulletList':
      return (node.content ?? []).map((item) => `- ${serializeListItem(item)}`).join('\n');
    case 'orderedList':
      return (node.content ?? [])
        .map((item, idx) => `${idx + 1}. ${serializeListItem(item)}`)
        .join('\n');
    case 'blockquote':
      return (node.content ?? [])
        .map((child) =>
          serializeBlockNode(child)
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n'),
        )
        .join('\n');
    default:
      return serializeInlineNodes(node.content);
  }
}

/**
 * Serializes TipTap `JSONContent` directly into clean, AI-friendly Markdown for `Note.body`.
 */
export function editorJsonToMarkdown(doc: JSONContent): string {
  const blocks = (doc.content ?? []).map((node) => serializeBlockNode(node));
  const joined = blocks.join('\n').replace(/\n+$/, '');
  return joined.trim().length === 0 ? '' : joined;
}

/**
 * Extracts a clean display title from the first non-empty line of a Markdown note body.
 */
export function deriveNoteTitle(markdown: string): string | null {
  const firstLine = markdown
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) =>
      line
        .replace(/^(#{1,3}\s+|[-*]\s+(?:\[[ xX]\]\s*)?|\d+\.\s+|>\s?)/, '')
        .replace(/<\/?u>/g, '')
        .replace(/\*\*|~~|\*/g, '')
        .trim(),
    )
    .find((line) => line.length > 0);

  if (!firstLine) {
    return null;
  }

  return firstLine.length > MAX_DERIVED_TITLE_LEN
    ? `${firstLine.slice(0, MAX_DERIVED_TITLE_LEN - 1)}…`
    : firstLine;
}

/**
 * Hydrates legacy notes that stored a separate `title` and `body` into a single unified
 * Markdown document without duplicating the title when it already matches the first line.
 */
export function composeInitialNoteMarkdown(note: Pick<Note, 'title' | 'body'> | null): string {
  if (!note) {
    return '';
  }

  const trimmedTitle = note.title?.trim() ?? '';
  const body = note.body ?? '';

  if (body.trim().length === 0) {
    return trimmedTitle.length > 0 ? `# ${trimmedTitle}` : '';
  }

  if (trimmedTitle.length === 0) {
    return body;
  }

  const derived = deriveNoteTitle(body);
  if (derived && derived.toLowerCase() === trimmedTitle.toLowerCase()) {
    return body;
  }

  return `# ${trimmedTitle}\n${body}`;
}
