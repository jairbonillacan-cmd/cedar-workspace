import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import {
  type FocusEvent,
  type HTMLAttributes,
  type PointerEvent,
  type Ref,
  type TransitionEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/cn';
import { resolveDefaultUiLocale } from '../../utils/default-locale';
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
const SWIPE_SLOP_PX = 6;
const SWIPE_X_DISMISS_PX = 72;
const SWIPE_X_FLICK_MIN_PX = 24;
const SWIPE_Y_DISMISS_PX = 48;
const SWIPE_Y_FLICK_MIN_PX = 18;
const SWIPE_VELOCITY_PX_PER_MS = 0.35;
const SWIPE_VELOCITY_WINDOW_MS = 60;
const SWIPE_VELOCITY_STALE_MS = 100;
const SWIPE_SNAP_FALLBACK_MS = 240;
const TOAST_INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [role="button"]';

interface RenderedToastEntry {
  toast: ToastItem;
  state: 'open' | 'closed';
}

interface SwipeSample {
  v: number;
  t: number;
}

interface ToastSwipeState {
  pointerId: number;
  startX: number;
  startY: number;
  axis: 'x' | 'y' | null;
  offset: number;
  samples: SwipeSample[];
}

function isReducedMotionActive(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true') {
    return true;
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return true;
  }
  return false;
}

function getExitDurationMs(): number {
  return isReducedMotionActive() ? TOAST_REDUCED_EXIT_MS : TOAST_EXIT_DURATION_MS;
}

function computeSwipeVelocity(samples: readonly SwipeSample[], now: number): number {
  if (samples.length < 2) {
    return 0;
  }
  const last = samples[samples.length - 1];
  if (!last || now - last.t > SWIPE_VELOCITY_STALE_MS) {
    return 0;
  }
  let anchor = last;
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    const candidate = samples[i];
    if (!candidate) {
      break;
    }
    if (last.t - candidate.t <= SWIPE_VELOCITY_WINDOW_MS) {
      anchor = candidate;
    } else {
      if (anchor === last && last.t - candidate.t <= SWIPE_VELOCITY_STALE_MS) {
        anchor = candidate;
      }
      break;
    }
  }
  if (anchor === last) {
    return 0;
  }
  return (last.v - anchor.v) / Math.max(1, last.t - anchor.t);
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
  position: ToastPosition;
  defaultDuration: number;
  paused: boolean;
  dismissLabel: string;
  onDismiss: (id: string, manual: boolean) => void;
  registerCloseButton: (id: string, node: HTMLButtonElement | null) => void;
}

function ToastRow({
  toast,
  state,
  position,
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

  const rowRef = useRef<HTMLLIElement | null>(null);
  const swipeRef = useRef<ToastSwipeState | null>(null);
  const snapTimerRef = useRef<number | null>(null);
  const remainingRef = useRef<number>(isAutoDismissable ? rawDuration : 0);
  const startedAtRef = useRef<number | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const [itemHovered, setItemHovered] = useState(false);
  const [itemFocused, setItemFocused] = useState(false);
  const [itemSwiping, setItemSwiping] = useState(false);

  const clearSnapTimer = useCallback(() => {
    if (snapTimerRef.current !== null) {
      window.clearTimeout(snapTimerRef.current);
      snapTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearSnapTimer, [clearSnapTimer]);

  const clearSnapStyles = useCallback(() => {
    clearSnapTimer();
    const node = rowRef.current;
    if (!node) {
      return;
    }
    delete node.dataset.snapping;
    node.style.transform = '';
    node.style.opacity = '';
  }, [clearSnapTimer]);

  useEffect(() => {
    if (typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0) {
      remainingRef.current = rawDuration;
    } else {
      remainingRef.current = 0;
    }
  }, [rawDuration]);

  const effectivePaused = paused || itemHovered || itemFocused || itemSwiping;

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

  const handlePointerDown = (event: PointerEvent<HTMLLIElement>) => {
    if (isClosing || swipeRef.current !== null) {
      return;
    }
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    if (event.target instanceof Element && event.target.closest(TOAST_INTERACTIVE_SELECTOR)) {
      return;
    }
    const pointerId = event.pointerId ?? 0;
    swipeRef.current = {
      pointerId,
      startX: event.clientX,
      startY: event.clientY,
      axis: null,
      offset: 0,
      samples: [{ v: 0, t: Date.now() }],
    };
  };

  const handlePointerMove = (event: PointerEvent<HTMLLIElement>) => {
    const swipe = swipeRef.current;
    const node = rowRef.current;
    const pointerId = event.pointerId ?? 0;
    if (!swipe || swipe.pointerId !== pointerId || !node) {
      return;
    }

    const dx = event.clientX - swipe.startX;
    const dy = event.clientY - swipe.startY;
    const now = Date.now();

    if (swipe.axis === null) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_SLOP_PX) {
        return;
      }
      swipe.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      clearSnapTimer();
      delete node.dataset.snapping;
      node.dataset.swiping = 'true';
      setItemSwiping(true);
      event.currentTarget.setPointerCapture?.(pointerId);
    }

    let offset = 0;
    if (swipe.axis === 'x') {
      offset = dx;
      const width = Math.max(160, node.getBoundingClientRect().width || node.offsetWidth || 280);
      const progress = Math.min(1, Math.abs(offset) / (width * 0.6));
      node.style.transform = `translateX(${offset}px)`;
      node.style.opacity = String(Math.max(0.15, 1 - progress * 0.85));
    } else if (position === 'top-center') {
      offset = dy > 0 ? Math.min(14, Math.sqrt(dy) * 2) : dy;
      const progress = Math.min(1, Math.max(0, -offset) / 72);
      node.style.transform = `translateY(${offset}px)`;
      node.style.opacity = String(Math.max(0.15, 1 - progress * 0.85));
    } else {
      offset = dy < 0 ? -Math.min(14, Math.sqrt(Math.abs(dy)) * 2) : dy;
      const progress = Math.min(1, Math.max(0, offset) / 72);
      node.style.transform = `translateY(${offset}px)`;
      node.style.opacity = String(Math.max(0.15, 1 - progress * 0.85));
    }

    swipe.offset = offset;
    swipe.samples.push({ v: offset, t: now });
    while (swipe.samples.length > 2) {
      const second = swipe.samples[1];
      if (second && now - second.t > SWIPE_VELOCITY_WINDOW_MS) {
        swipe.samples.shift();
      } else {
        break;
      }
    }
  };

  const finishSwipe = (event: PointerEvent<HTMLLIElement>, cancelled: boolean) => {
    const swipe = swipeRef.current;
    const pointerId = event.pointerId ?? 0;
    if (!swipe || swipe.pointerId !== pointerId) {
      return;
    }
    swipeRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(pointerId)) {
      event.currentTarget.releasePointerCapture(pointerId);
    }

    if (swipe.axis === null) {
      return;
    }

    setItemSwiping(false);
    const node = rowRef.current;
    const now = Date.now();
    const velocity = computeSwipeVelocity(swipe.samples, now);

    let shouldDismiss = false;
    if (!cancelled) {
      if (swipe.axis === 'x') {
        const absDist = Math.abs(swipe.offset);
        const sameDirection = velocity === 0 || Math.sign(velocity) === Math.sign(swipe.offset);
        shouldDismiss =
          absDist >= SWIPE_X_DISMISS_PX ||
          (absDist >= SWIPE_X_FLICK_MIN_PX &&
            sameDirection &&
            Math.abs(velocity) >= SWIPE_VELOCITY_PX_PER_MS);
      } else {
        const directedDist = position === 'top-center' ? -swipe.offset : swipe.offset;
        const directedVel = position === 'top-center' ? -velocity : velocity;
        shouldDismiss =
          directedDist >= SWIPE_Y_DISMISS_PX ||
          (directedDist >= SWIPE_Y_FLICK_MIN_PX && directedVel >= SWIPE_VELOCITY_PX_PER_MS);
      }
    }

    if (shouldDismiss) {
      if (node) {
        node.dataset.swiping = 'dismissed';
        if (isReducedMotionActive()) {
          node.style.opacity = '0';
        } else if (swipe.axis === 'x') {
          const sign = swipe.offset < 0 ? -1 : 1;
          node.style.transform = `translateX(${sign * 115}%)`;
          node.style.opacity = '0';
        } else {
          const dir = position === 'top-center' ? -1 : 1;
          node.style.transform = `translateY(${dir * 120}%)`;
          node.style.opacity = '0';
        }
      }
      onDismiss(toast.id, true);
      return;
    }

    if (!node || isReducedMotionActive()) {
      if (node) {
        delete node.dataset.swiping;
        delete node.dataset.snapping;
        node.style.transform = '';
        node.style.opacity = '';
      }
      return;
    }

    delete node.dataset.swiping;
    node.dataset.snapping = 'true';
    node.style.transform = 'translate3d(0, 0, 0)';
    node.style.opacity = '1';
    snapTimerRef.current = window.setTimeout(clearSnapStyles, SWIPE_SNAP_FALLBACK_MS);
  };

  const handleTransitionEnd = (event: TransitionEvent<HTMLLIElement>) => {
    if (event.target !== rowRef.current || event.propertyName !== 'transform') {
      return;
    }
    if (rowRef.current?.dataset.snapping === 'true') {
      clearSnapStyles();
    }
  };

  return (
    <li
      ref={rowRef}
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
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => finishSwipe(event, false)}
      onPointerCancel={(event) => finishSwipe(event, true)}
      onTransitionEnd={handleTransitionEnd}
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
  label,
  dismissLabel,
  className,
  ref,
  ...rest
}: ToastStackProps) {
  const defaultLocale = resolveDefaultUiLocale();
  const resolvedLabel = label ?? (defaultLocale === 'en' ? 'Notifications' : 'Notificaciones');
  const resolvedDismissLabel =
    dismissLabel ?? (defaultLocale === 'en' ? 'Dismiss notification' : 'Cerrar notificación');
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
      aria-label={resolvedLabel}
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
            position={position}
            defaultDuration={defaultDuration}
            paused={stackPaused}
            dismissLabel={resolvedDismissLabel}
            onDismiss={handleDismiss}
            registerCloseButton={registerCloseButton}
          />
        ))}
      </ol>
    </section>
  );
}
