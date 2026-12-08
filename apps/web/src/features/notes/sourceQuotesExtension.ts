import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { Extension } from '@tiptap/react';

export interface LinkedSourceQuoteItem {
  readonly id: string;
  readonly kind: 'task' | 'event' | 'in_mind';
  readonly title: string;
  readonly sourceQuote: string;
}

export interface SourceQuotesPluginState {
  readonly items: readonly LinkedSourceQuoteItem[];
  readonly litItemId: string | null;
  readonly litQuote: string | null;
}

export interface SourceQuotesExtensionOptions {
  readonly getItems: () => readonly LinkedSourceQuoteItem[];
  readonly getLitItemId: () => string | null;
  readonly getLitQuote: () => string | null;
  readonly onHoverItem?: (item: LinkedSourceQuoteItem | null) => void;
  readonly onClickItem?: (item: LinkedSourceQuoteItem) => void;
}

export const SOURCE_QUOTES_PLUGIN_KEY = new PluginKey<DecorationSet>('cedarSourceQuotes');
export const SOURCE_QUOTES_META_KEY = 'cedarSourceQuotesRefresh';

export interface NormalizedDocIndex {
  readonly text: string;
  readonly posMap: readonly number[];
}

const normalizedDocIndexCache = new WeakMap<ProseMirrorNode, NormalizedDocIndex>();

function normalizeChar(ch: string): string {
  const code = ch.charCodeAt(0);
  if (code < 128) {
    return code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : ch;
  }
  return ch
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase();
}

export function normalizeQuoteForSearch(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  const stripped = raw
    .replace(/^[#>*\-\u2022\s]+/u, '')
    .replace(/^\d+[.)]\s+/u, '')
    .replace(/^\[[ xX]\]\s+/u, '')
    .replace(/<\/?u>/gi, '')
    .replace(/\*\*|~~|`/g, '');

  let out = '';
  let lastWasSpace = true;
  for (const ch of stripped) {
    const folded = normalizeChar(ch);
    for (const unit of folded) {
      if (/\s/u.test(unit)) {
        if (!lastWasSpace) {
          out += ' ';
          lastWasSpace = true;
        }
      } else {
        out += unit;
        lastWasSpace = false;
      }
    }
  }
  return out.trim();
}

function buildNormalizedDocIndex(doc: ProseMirrorNode): NormalizedDocIndex {
  let text = '';
  const posMap: number[] = [];
  let lastWasSpace = true;

  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      for (let i = 0; i < node.text.length; i += 1) {
        const rawChar = node.text[i] ?? '';
        const folded = normalizeChar(rawChar);
        for (const unit of folded) {
          if (/\s/u.test(unit)) {
            if (!lastWasSpace) {
              text += ' ';
              posMap.push(pos + i);
              lastWasSpace = true;
            }
          } else {
            text += unit;
            posMap.push(pos + i);
            lastWasSpace = false;
          }
        }
      }
      return false;
    }

    if (node.isBlock && text.length > 0 && !lastWasSpace) {
      text += ' ';
      posMap.push(pos);
      lastWasSpace = true;
    }
    return true;
  });

  return { text, posMap };
}

export function getNormalizedDocIndex(doc: ProseMirrorNode): NormalizedDocIndex {
  const cached = normalizedDocIndexCache.get(doc);
  if (cached) {
    return cached;
  }
  const built = buildNormalizedDocIndex(doc);
  normalizedDocIndexCache.set(doc, built);
  return built;
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[a-z0-9]/u.test(ch));
}

function findQuoteRangeInIndex(
  index: NormalizedDocIndex,
  rawQuote: string,
): { readonly from: number; readonly to: number } | null {
  return findNormalizedQuoteRangeInIndex(index, normalizeQuoteForSearch(rawQuote));
}

function findNormalizedQuoteRangeInIndex(
  index: NormalizedDocIndex,
  needle: string,
): { readonly from: number; readonly to: number } | null {
  if (needle.length < 3 || index.text.length === 0) {
    return null;
  }

  let matchStart = index.text.indexOf(needle);
  let matchLength = needle.length;

  // Fallback: match the first 48 chars if the quote had a trailing tag or punctuation trimmed
  if (matchStart === -1 && needle.length > 28) {
    const prefix = needle.slice(0, Math.min(48, needle.length)).trimEnd();
    if (prefix.length >= 12) {
      matchStart = index.text.indexOf(prefix);
      matchLength = prefix.length;
    }
  }

  if (matchStart === -1) {
    return null;
  }

  // Expand slightly to whole word boundaries so highlights never slice mid-word
  let expandedStart = matchStart;
  while (expandedStart > 0 && isWordChar(index.text[expandedStart - 1])) {
    expandedStart -= 1;
  }

  let expandedEnd = matchStart + matchLength;
  while (expandedEnd < index.text.length && isWordChar(index.text[expandedEnd])) {
    expandedEnd += 1;
  }

  const from = index.posMap[expandedStart];
  const lastPos = index.posMap[expandedEnd - 1];
  if (from === undefined || lastPos === undefined) {
    return null;
  }
  const to = lastPos + 1;
  if (to <= from) {
    return null;
  }
  return { from, to };
}

export function hasInlineQuoteMatch(doc: ProseMirrorNode, rawQuote: string | null): boolean {
  if (!rawQuote || rawQuote.trim().length === 0) {
    return false;
  }
  const index = getNormalizedDocIndex(doc);
  return findQuoteRangeInIndex(index, rawQuote) !== null;
}

function buildSourceQuoteDecorations(
  doc: ProseMirrorNode,
  state: SourceQuotesPluginState,
): DecorationSet {
  const { items, litItemId, litQuote } = state;
  const normalizedLitQuote = normalizeQuoteForSearch(litQuote);
  if (items.length === 0 && normalizedLitQuote.length === 0) {
    return DecorationSet.empty;
  }

  const index = getNormalizedDocIndex(doc);
  if (index.text.length === 0) {
    return DecorationSet.empty;
  }

  const decorations: Decoration[] = [];
  let matchedLitViaItem = false;

  for (const item of items) {
    const itemNorm = normalizeQuoteForSearch(item.sourceQuote);
    if (itemNorm.length < 3) {
      continue;
    }
    const range = findNormalizedQuoteRangeInIndex(index, itemNorm);
    if (!range) {
      continue;
    }

    const isLit =
      (litItemId !== null && item.id === litItemId) ||
      (normalizedLitQuote.length >= 3 &&
        (itemNorm === normalizedLitQuote ||
          itemNorm.includes(normalizedLitQuote) ||
          normalizedLitQuote.includes(itemNorm)));

    if (isLit) {
      matchedLitViaItem = true;
    }

    const attrs: Record<string, string> = {
      class: isLit ? 'cedar-source-quote is-lit' : 'cedar-source-quote',
      'data-linked-id': item.id,
      'data-linked-kind': item.kind,
      title: item.title,
    };
    if (isLit) {
      attrs['data-testid'] = 'highlighted-source-quote';
    }

    decorations.push(Decoration.inline(range.from, range.to, attrs));
  }

  // Ad-hoc highlight (e.g. hovering an unaccepted proposal in review tray)
  if (!matchedLitViaItem && normalizedLitQuote.length >= 3 && litQuote) {
    const adHocRange = findQuoteRangeInIndex(index, litQuote);
    if (adHocRange) {
      decorations.push(
        Decoration.inline(adHocRange.from, adHocRange.to, {
          class: 'cedar-source-quote cedar-source-quote--preview is-lit',
          'data-testid': 'highlighted-source-quote',
        }),
      );
    }
  }

  if (decorations.length === 0) {
    return DecorationSet.empty;
  }
  return DecorationSet.create(doc, decorations);
}

export const SourceQuotesExtension = Extension.create<SourceQuotesExtensionOptions>({
  name: 'cedarSourceQuotes',

  addOptions() {
    return {
      getItems: () => [],
      getLitItemId: () => null,
      getLitQuote: () => null,
      onHoverItem: undefined,
      onClickItem: undefined,
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    let activeHoveredId: string | null = null;

    const findQuoteSpan = (target: EventTarget | null): HTMLElement | null => {
      if (!(target instanceof HTMLElement)) {
        return null;
      }
      return target.closest<HTMLElement>('.cedar-source-quote[data-linked-id]');
    };

    const resolveItemById = (id: string | null): LinkedSourceQuoteItem | null => {
      if (!id) {
        return null;
      }
      return options.getItems().find((item) => item.id === id) ?? null;
    };

    return [
      new Plugin<DecorationSet>({
        key: SOURCE_QUOTES_PLUGIN_KEY,
        state: {
          init: (_config, editorState) =>
            buildSourceQuoteDecorations(editorState.doc, {
              items: options.getItems(),
              litItemId: options.getLitItemId(),
              litQuote: options.getLitQuote(),
            }),
          apply: (tr, prev, _oldState, newState) => {
            if (tr.getMeta(SOURCE_QUOTES_META_KEY)) {
              return buildSourceQuoteDecorations(newState.doc, {
                items: options.getItems(),
                litItemId: options.getLitItemId(),
                litQuote: options.getLitQuote(),
              });
            }
            if (tr.docChanged) {
              return prev.map(tr.mapping, tr.doc);
            }
            return prev;
          },
        },
        props: {
          decorations(state) {
            return SOURCE_QUOTES_PLUGIN_KEY.getState(state) ?? DecorationSet.empty;
          },
          handleDOMEvents: {
            mouseover: (_view, event) => {
              const span = findQuoteSpan(event.target);
              const nextId = span?.getAttribute('data-linked-id') ?? null;
              if (nextId === activeHoveredId) {
                return false;
              }
              activeHoveredId = nextId;
              options.onHoverItem?.(resolveItemById(nextId));
              return false;
            },
            mouseout: (_view, event) => {
              const related = findQuoteSpan(event.relatedTarget);
              const nextId = related?.getAttribute('data-linked-id') ?? null;
              if (nextId === activeHoveredId) {
                return false;
              }
              activeHoveredId = nextId;
              options.onHoverItem?.(resolveItemById(nextId));
              return false;
            },
            click: (_view, event) => {
              const span = findQuoteSpan(event.target);
              if (!span) {
                return false;
              }
              // Only jump to the linked task on Cmd/Ctrl+click or when selection is collapsed
              // and user explicitly clicks with Alt/Cmd/Ctrl, or double-check not dragging a selection
              const selection = typeof window !== 'undefined' ? window.getSelection() : null;
              if (selection && selection.toString().trim().length > 0) {
                return false;
              }
              if (event.metaKey || event.ctrlKey || event.altKey) {
                const item = resolveItemById(span.getAttribute('data-linked-id'));
                if (item) {
                  options.onClickItem?.(item);
                  return true;
                }
              }
              return false;
            },
          },
        },
      }),
    ];
  },
});
