import type { SupportedLocale } from '@cedar/i18n';
import { cn } from '@cedar/ui';
import type { Editor } from '@tiptap/react';
import { ArrowUp, Loader2, MessageSquarePlus, X } from 'lucide-react';
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

export const CARET_FEEDBACK_IDLE_MS = 1200;

export interface NoteCaretFeedbackProps {
  readonly editor: Editor | null;
  readonly containerRef: React.RefObject<HTMLElement | null>;
  readonly enabled: boolean;
  readonly hasContent: boolean;
  readonly isSubmitting?: boolean;
  readonly locale?: SupportedLocale;
  readonly onSubmitInstruction: (instruction: string) => Promise<void> | void;
}

interface CaretAnchor {
  readonly top: number;
  readonly left: number;
}

/**
 * Floating inline caret feedback bubble ("¿Qué quieres ajustar?").
 * Appears quietly below the caret after 1.2s idle at the end of a non-empty paragraph
 * and morphs into a compact pill input without moving the user out of the editor.
 */
export function NoteCaretFeedback({
  editor,
  containerRef,
  enabled,
  hasContent,
  isSubmitting = false,
  locale = 'es',
  onSubmitInstruction,
}: NoteCaretFeedbackProps): ReactNode {
  const inputId = useId();
  const [anchor, setAnchor] = useState<CaretAnchor | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [instruction, setInstruction] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const savedSelectionRef = useRef<{ from: number; to: number } | null>(null);
  const idleTimerRef = useRef<number | null>(null);

  const copy =
    locale === 'en'
      ? {
          triggerLabel: 'Tell the organizer something',
          placeholder: 'What would you like to adjust?',
          submitLabel: 'Apply adjustment',
          closeLabel: 'Close adjustment',
        }
      : {
          triggerLabel: 'Decirle algo al organizador',
          placeholder: '¿Qué quieres ajustar?',
          submitLabel: 'Aplicar ajuste',
          closeLabel: 'Cerrar ajuste',
        };

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const computeAnchorFromCaret = useCallback((): CaretAnchor | null => {
    if (!editor || editor.isDestroyed || !containerRef.current) {
      return null;
    }
    const { state, view } = editor;
    const { selection } = state;
    if (!selection.empty) {
      return null;
    }
    const $head = selection.$head;
    const parentText = $head.parent.textContent.trim();
    if (parentText.length < 3) {
      return null;
    }
    // Only appear when resting at the end of the current paragraph/item
    if ($head.parentOffset < $head.parent.content.size) {
      return null;
    }

    try {
      const coords = view.coordsAtPos(selection.head);
      const containerRect = containerRef.current.getBoundingClientRect();
      const scrollTop = containerRef.current.scrollTop ?? 0;
      const top = Math.max(8, coords.bottom - containerRect.top + scrollTop + 6);
      const maxLeft = Math.max(12, containerRect.width - 344);
      const left = Math.min(Math.max(12, coords.left - containerRect.left), maxLeft);
      return { top, left };
    } catch {
      return null;
    }
  }, [containerRef, editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !enabled || !hasContent) {
      clearIdleTimer();
      setAnchor(null);
      setIsOpen(false);
      return undefined;
    }

    const scheduleCheck = () => {
      if (isOpen) {
        return;
      }
      clearIdleTimer();
      setAnchor(null);

      if (!editor.isFocused) {
        return;
      }
      if (typeof window === 'undefined') {
        return;
      }
      idleTimerRef.current = window.setTimeout(() => {
        idleTimerRef.current = null;
        if (!editor.isDestroyed && editor.isFocused) {
          setAnchor(computeAnchorFromCaret());
        }
      }, CARET_FEEDBACK_IDLE_MS);
    };

    let blurTimer: number | null = null;
    const clearBlurTimer = () => {
      if (blurTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(blurTimer);
        blurTimer = null;
      }
    };

    const handleBlur = () => {
      clearIdleTimer();
      clearBlurTimer();
      // Keep visible briefly if user clicked the trigger button itself
      if (typeof window !== 'undefined') {
        blurTimer = window.setTimeout(() => {
          blurTimer = null;
          if (!isOpen && document.activeElement !== inputRef.current) {
            setAnchor(null);
          }
        }, 180);
      }
    };

    editor.on('selectionUpdate', scheduleCheck);
    editor.on('update', scheduleCheck);
    editor.on('focus', scheduleCheck);
    editor.on('blur', handleBlur);

    return () => {
      clearIdleTimer();
      clearBlurTimer();
      editor.off('selectionUpdate', scheduleCheck);
      editor.off('update', scheduleCheck);
      editor.off('focus', scheduleCheck);
      editor.off('blur', handleBlur);
    };
  }, [clearIdleTimer, computeAnchorFromCaret, editor, enabled, hasContent, isOpen]);

  // Global keyboard shortcut (Alt+J) inside the editor to open caret feedback immediately
  useEffect(() => {
    if (!editor || editor.isDestroyed || !enabled || !hasContent || typeof window === 'undefined') {
      return undefined;
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.repeat) {
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'j') {
        if (!editor.isFocused) {
          return;
        }
        event.preventDefault();
        clearIdleTimer();
        savedSelectionRef.current = {
          from: editor.state.selection.from,
          to: editor.state.selection.to,
        };
        const coords = computeAnchorFromCaret() ?? { top: 48, left: 20 };
        setAnchor(coords);
        setIsOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [clearIdleTimer, computeAnchorFromCaret, editor, enabled, hasContent]);

  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus();
    }
  }, [isOpen]);

  const closeAndRestoreFocus = useCallback(() => {
    setIsOpen(false);
    setInstruction('');
    setAnchor(null);
    if (editor && !editor.isDestroyed) {
      const saved = savedSelectionRef.current;
      if (saved) {
        const maxPos = editor.state.doc.content.size;
        const clampedFrom = Math.min(saved.from, maxPos);
        const clampedTo = Math.min(saved.to, maxPos);
        editor.chain().focus().setTextSelection({ from: clampedFrom, to: clampedTo }).run();
      } else {
        editor.commands.focus();
      }
    }
  }, [editor]);

  const handleOpen = useCallback(() => {
    clearIdleTimer();
    if (editor && !editor.isDestroyed) {
      savedSelectionRef.current = {
        from: editor.state.selection.from,
        to: editor.state.selection.to,
      };
    }
    setIsOpen(true);
  }, [clearIdleTimer, editor]);

  const submitCurrent = useCallback(async () => {
    const clean = instruction.trim();
    if (clean.length === 0 || isSubmitting) {
      return;
    }
    try {
      await onSubmitInstruction(clean);
      closeAndRestoreFocus();
    } catch {
      // Preserve the user's instruction draft when submission fails so they can retry.
    }
  }, [closeAndRestoreFocus, instruction, isSubmitting, onSubmitInstruction]);

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitCurrent();
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      // IME-safe enter submission (including Safari WebKit keyCode 229)
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      void submitCurrent();
    }
  };

  if (!enabled || !hasContent || (!anchor && !isOpen)) {
    return null;
  }

  const resolvedAnchor = anchor ?? { top: 48, left: 20 };

  return (
    <div
      className={cn('cedar-caret-feedback', isOpen && 'cedar-caret-feedback--open')}
      style={{
        top: `${resolvedAnchor.top}px`,
        left: `${resolvedAnchor.left}px`,
      }}
      data-testid="note-caret-feedback"
    >
      {isOpen ? (
        <form
          className="cedar-caret-feedback__pill cedar-spring-pop"
          onSubmit={handleFormSubmit}
          aria-label={copy.triggerLabel}
        >
          <label htmlFor={inputId} className="sr-only">
            {copy.placeholder}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            enterKeyHint="send"
            className="cedar-caret-feedback__input"
            placeholder={copy.placeholder}
            value={instruction}
            disabled={isSubmitting}
            onChange={(event) => setInstruction(event.currentTarget.value)}
            onKeyDown={handleInputKeyDown}
            autoComplete="off"
          />
          <button
            type="submit"
            className="cedar-caret-feedback__send cedar-pressable"
            aria-label={copy.submitLabel}
            disabled={isSubmitting || instruction.trim().length === 0}
          >
            {isSubmitting ? (
              <Loader2 size={14} strokeWidth={1.75} className="cedar-spin" aria-hidden="true" />
            ) : (
              <ArrowUp size={14} strokeWidth={2} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className="cedar-caret-feedback__close cedar-pressable"
            aria-label={copy.closeLabel}
            disabled={isSubmitting}
            onClick={closeAndRestoreFocus}
          >
            <X size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </form>
      ) : (
        <button
          type="button"
          className="cedar-caret-feedback__trigger cedar-spring-pop cedar-pressable"
          aria-label={copy.triggerLabel}
          title={copy.triggerLabel}
          data-testid="note-caret-feedback-trigger"
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={handleOpen}
        >
          <MessageSquarePlus size={14} strokeWidth={1.6} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
