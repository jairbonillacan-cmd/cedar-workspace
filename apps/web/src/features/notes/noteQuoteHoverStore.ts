export interface NoteQuoteHoverSnapshot {
  readonly taskId: string | null;
  readonly quote: string | null;
}

export interface NoteQuoteHoverStore {
  readonly getSnapshot: () => NoteQuoteHoverSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly setHover: (taskId: string | null, quote: string | null) => void;
  readonly setQuote: (quote: string | null) => void;
  readonly clear: () => void;
}

const EMPTY_SNAPSHOT: NoteQuoteHoverSnapshot = Object.freeze({
  taskId: null,
  quote: null,
});

/**
 * Instance-scoped pub/sub store for bidirectional note-quote <-> task-row hover highlighting.
 * Keeping hover state out of React parent state prevents `NotesWorkspace` and `NoteEditor`
 * from re-rendering on pointer movement.
 */
export function createNoteQuoteHoverStore(): NoteQuoteHoverStore {
  let snapshot: NoteQuoteHoverSnapshot = EMPTY_SNAPSHOT;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setHover: (taskId, quote) => {
      if (snapshot.taskId === taskId && snapshot.quote === quote) {
        return;
      }
      snapshot = taskId === null && quote === null ? EMPTY_SNAPSHOT : { taskId, quote };
      emit();
    },
    setQuote: (quote) => {
      if (snapshot.taskId === null && snapshot.quote === quote) {
        return;
      }
      snapshot = quote === null ? EMPTY_SNAPSHOT : { taskId: null, quote };
      emit();
    },
    clear: () => {
      if (snapshot.taskId === null && snapshot.quote === null) {
        return;
      }
      snapshot = EMPTY_SNAPSHOT;
      emit();
    },
  };
}
