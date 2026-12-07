import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import {
  type FocusEvent,
  type HTMLAttributes,
  type Ref,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/cn';
import './ToastStack.css';

export type ToastTone = 'neutral' | 'success' | 'warning' | 'danger';
export type ToastPosition = 'bottom-right' | 'bottom-center' | 'top-center';
/** `card`: stacked cards. `pill`: compact capsule that drops in (pairs with `top-center`). */
export type ToastVariant = 'card' | 'pill';

export interface ToastAction {
  label: string;
  onClick: () => void;
  keepOpen?: boolean;
}

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone?: ToastTone;
  duration?: number | null;
  action?: ToastAction;
}

export type ToastInput = Omit<ToastItem, 'id'> & { id?: string };

export interface UseToastQueueOptions {
  maxQueue?: number;
  defaultDuration?: number;
}

export interface UseToastQueueResult {
  toasts: readonly ToastItem[];
  push: (toast: ToastInput) => string;
  dismiss: (id: string) => void;
  clear: () => void;
}

export const DEFAULT_TOAST_DURATION_MS = 5000;
const TOAST_EXIT_DURATION_MS = 160;
const TOAST_REDUCED_EXIT_MS = 120;

interface RenderedToastEntry {
  toast: ToastItem;
  state: 'open' | 'closed';
}

function getExitDurationMs(): number {
  if (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true') {
    return TOAST_REDUCED_EXIT_MS;
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return TOAST_REDUCED_EXIT_MS;
  }
  return TOAST_EXIT_DURATION_MS;
}

export function useToastQueue(options: UseToastQueueOptions = {}): UseToastQueueResult {
  const { maxQueue = 10, defaultDuration = DEFAULT_TOAST_DURATION_MS } = options;
  const counterRef = useRef(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const push = useCallback(
    (input: ToastInput): string => {
      counterRef.current += 1;
      const id = input.id ?? `cedar-toast-${counterRef.current}`;
      const nextItem: ToastItem = {
        ...input,
        id,
        tone: input.tone ?? 'neutral',
        duration: input.duration === undefined ? defaultDuration : input.duration,
      };

      setToasts((prev) => {
        const filtered = prev.filter((item) => item.id !== id);
        const appended = [...filtered, nextItem];
        if (appended.length > maxQueue) {
          return appended.slice(appended.length - maxQueue);
        }
        return appended;
      });

      return id;
    },
    [defaultDuration, maxQueue],
  );

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clear = useCallback(() => {
    setToasts([]);
  }, []);

  return { toasts, push, dismiss, clear };
}

function ToastToneIcon({ tone }: { tone: ToastTone }) {
  switch (tone) {
    case 'success':
      return <CheckCircle2 size={16} strokeWidth={1.5} aria-hidden="true" />;
    case 'warning':
      return <AlertTriangle size={16} strokeWidth={1.5} aria-hidden="true" />;
    case 'danger':
      return <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />;
    default:
      return <Info size={16} strokeWidth={1.5} aria-hidden="true" />;
  }
}

interface ToastRowProps {
  toast: ToastItem;
  state: 'open' | 'closed';
  defaultDuration: number;
  paused: boolean;
  dismissLabel: string;
  onDismiss: (id: string, manual: boolean) => void;
  registerCloseButton: (id: string, node: HTMLButtonElement | null) => void;
}

function ToastRow({
  toast,
  state,
  defaultDuration,
  paused,
  dismissLabel,
  onDismiss,
  registerCloseButton,
}: ToastRowProps) {
  const tone = toast.tone ?? 'neutral';
  const isDanger = tone === 'danger';
  const isClosing = state === 'closed';
  const rawDuration = toast.duration === undefined ? defaultDuration : toast.duration;
  const isAutoDismissable =
    !isClosing &&
    typeof rawDuration === 'number' &&
    Number.isFinite(rawDuration) &&
    rawDuration > 0;

  const remainingRef = useRef<number>(isAutoDismissable ? rawDuration : 0);
  const startedAtRef = useRef<number | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const [itemHovered, setItemHovered] = useState(false);
  const [itemFocused, setItemFocused] = useState(false);

  useEffect(() => {
    if (typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0) {
      remainingRef.current = rawDuration;
    } else {
      remainingRef.current = 0;
    }
  }, [rawDuration]);

  const effectivePaused = paused || itemHovered || itemFocused;

  useEffect(() => {
    if (!isAutoDismissable) {
      return;
    }

    if (effectivePaused) {
      if (startedAtRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingRef.current = Math.max(0, remainingRef.current - elapsed);
        startedAtRef.current = null;
      }
      return;
    }

    const delay = Math.max(0, remainingRef.current);
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      startedAtRef.current = null;
      remainingRef.current = 0;
      onDismissRef.current(toast.id, false);
    }, delay);

    return () => {
      window.clearTimeout(timer);
      if (startedAtRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingRef.current = Math.max(0, remainingRef.current - elapsed);
        startedAtRef.current = null;
      }
    };
  }, [effectivePaused, isAutoDismissable, toast.id]);

  const handleBlur = (event: FocusEvent<HTMLLIElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setItemFocused(false);
    }
  };

  return (
    <li
      role={isClosing ? undefined : isDanger ? 'alert' : 'status'}
      aria-live={isClosing ? undefined : isDanger ? 'assertive' : 'polite'}
      aria-atomic={isClosing ? undefined : 'true'}
      aria-hidden={isClosing ? 'true' : undefined}
      data-state={state}
      data-tone={tone}
      className={cn('cedar-toast-item', `cedar-toast-item--${tone}`)}
      onMouseEnter={() => setItemHovered(true)}
      onMouseLeave={() => setItemHovered(false)}
      onFocus={() => setItemFocused(true)}
      onBlur={handleBlur}
    >
      <span className="cedar-toast-item__icon" aria-hidden="true">
        <ToastToneIcon tone={tone} />
      </span>

      <div className="cedar-toast-item__body">
        <p className="cedar-toast-item__title">{toast.title}</p>
        {toast.description ? (
          <p className="cedar-toast-item__description">{toast.description}</p>
        ) : null}
      </div>

      <div className="cedar-toast-item__controls">
        {toast.action ? (
          <button
            type="button"
            tabIndex={isClosing ? -1 : undefined}
            className="cedar-toast-item__action"
            onClick={() => {
              if (isClosing) {
                return;
              }
              toast.action?.onClick();
              if (!toast.action?.keepOpen) {
                onDismiss(toast.id, true);
              }
            }}
          >
            {toast.action.label}
          </button>
        ) : null}

        <button
          ref={(node) => registerCloseButton(toast.id, isClosing ? null : node)}
          type="button"
          tabIndex={isClosing ? -1 : undefined}
          className="cedar-toast-item__close"
          aria-label={dismissLabel}
          onClick={() => {
            if (!isClosing) {
              onDismiss(toast.id, true);
            }
          }}
        >
          <X size={16} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}

export interface ToastStackProps extends Omit<HTMLAttributes<HTMLElement>, 'children'> {
  toasts: readonly ToastItem[];
  onDismiss: (id: string) => void;
  maxVisible?: number;
  defaultDuration?: number;
  position?: ToastPosition;
  variant?: ToastVariant;
  label?: string;
  dismissLabel?: string;
  ref?: Ref<HTMLElement>;
}

export function ToastStack({
  toasts,
  onDismiss,
  maxVisible = 3,
  defaultDuration = DEFAULT_TOAST_DURATION_MS,
  position = 'bottom-right',
  variant = 'card',
  label = 'Notificaciones',
  dismissLabel = 'Cerrar notificación',
  className,
  ref,
  ...rest
}: ToastStackProps) {
  const [stackHovered, setStackHovered] = useState(false);
  const [stackFocused, setStackFocused] = useState(false);
  const [documentHidden, setDocumentHidden] = useState(
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false,
  );
  const closeButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const exitTimersRef = useRef<Map<string, number>>(new Map());

  const visibleToasts = useMemo(
    () =>
      maxVisible > 0 && toasts.length > maxVisible
        ? toasts.slice(toasts.length - maxVisible)
        : toasts,
    [maxVisible, toasts],
  );

  const [entries, setEntries] = useState<RenderedToastEntry[]>(() =>
    visibleToasts.map((toast) => ({ toast, state: 'open' })),
  );
  const prevVisibleRef = useRef<readonly ToastItem[]>(visibleToasts);

  useEffect(() => {
    const incomingIds = new Set(visibleToasts.map((toast) => toast.id));
    const newlyClosingIds = prevVisibleRef.current
      .filter((toast) => !incomingIds.has(toast.id))
      .map((toast) => toast.id);
    prevVisibleRef.current = visibleToasts;

    for (const id of incomingIds) {
      const pendingTimer = exitTimersRef.current.get(id);
      if (pendingTimer !== undefined) {
        window.clearTimeout(pendingTimer);
        exitTimersRef.current.delete(id);
      }
    }

    setEntries((prev) => {
      const next: RenderedToastEntry[] = [];

      for (const entry of prev) {
        if (!incomingIds.has(entry.toast.id)) {
          next.push({ toast: entry.toast, state: 'closed' });
        }
      }

      for (const toast of visibleToasts) {
        next.push({ toast, state: 'open' });
      }

      return next;
    });

    const exitDuration = getExitDurationMs();
    for (const closingId of newlyClosingIds) {
      const existingTimer = exitTimersRef.current.get(closingId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      const timer = window.setTimeout(() => {
        exitTimersRef.current.delete(closingId);
        setEntries((prev) => prev.filter((entry) => entry.toast.id !== closingId));
      }, exitDuration);
      exitTimersRef.current.set(closingId, timer);
    }
  }, [visibleToasts]);

  useEffect(() => {
    return () => {
      for (const timer of exitTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      exitTimersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const handleVisibilityChange = () => {
      setDocumentHidden(document.visibilityState === 'hidden');
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const registerCloseButton = useCallback((id: string, node: HTMLButtonElement | null) => {
    if (node) {
      closeButtonRefs.current.set(id, node);
    } else {
      closeButtonRefs.current.delete(id);
    }
  }, []);

  const handleDismiss = useCallback(
    (id: string, manual: boolean) => {
      if (manual) {
        const index = visibleToasts.findIndex((item) => item.id === id);
        if (index !== -1) {
          const nextToast = visibleToasts[index + 1] ?? visibleToasts[index - 1];
          if (nextToast) {
            closeButtonRefs.current.get(nextToast.id)?.focus();
          }
        }
      }
      onDismiss(id);
    },
    [onDismiss, visibleToasts],
  );

  const handleStackBlur = (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setStackFocused(false);
    }
  };

  const stackPaused = stackHovered || stackFocused || documentHidden;

  return (
    <section
      ref={ref}
      aria-label={label}
      data-variant={variant}
      className={cn(
        'cedar-toast-region',
        `cedar-toast-region--${position}`,
        variant === 'pill' && 'cedar-toast-region--pill',
        className,
      )}
      onMouseEnter={() => setStackHovered(true)}
      onMouseLeave={() => setStackHovered(false)}
      onFocus={() => setStackFocused(true)}
      onBlur={handleStackBlur}
      {...rest}
    >
      <ol className="cedar-toast-list">
        {entries.map((entry) => (
          <ToastRow
            key={entry.toast.id}
            toast={entry.toast}
            state={entry.state}
            defaultDuration={defaultDuration}
            paused={stackPaused}
            dismissLabel={dismissLabel}
            onDismiss={handleDismiss}
            registerCloseButton={registerCloseButton}
          />
        ))}
      </ol>
    </section>
  );
}
