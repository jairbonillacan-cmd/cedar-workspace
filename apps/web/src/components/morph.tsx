import { AnimatePresence, useReducedMotionConfig } from 'motion/react';
import * as m from 'motion/react-m';
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { isEscapeOwnedByLayerAbove } from '../lib/escape-layer';
import { useInertBackground } from '../lib/modal-inert';
import {
  HOVER_HIGHLIGHT_TRANSITION,
  MORPH_SURFACE_TRANSITION,
  SELECTION_PILL_TRANSITION,
  isReduceMotionPreferred,
  liquidMorphEase,
} from './morph-motion';
import './morph.css';

/**
 * Morph components. A trigger renders an invisible <MorphGhost layoutId="x" />
 * while closed; the opened surface renders a motion element with the same
 * layoutId, so motion animates the surface from the trigger's box to its own
 * box (and back on exit). Motion constants live in ./morph-motion.
 */

export interface MorphLayerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Element the layer is anchored to; pointer-downs inside it don't dismiss. */
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly side?: 'top' | 'bottom';
  readonly align?: 'start' | 'end';
  readonly offset?: number;
  /** When true, anchors flush over the trigger's own corner so the button morphs directly into the panel. */
  readonly overlapTrigger?: boolean;
  readonly label: string;
  readonly variant?: string;
  /** Must be a motion element with `exit` so AnimatePresence can play it out. */
  readonly children: ReactNode;
}

const VIEWPORT_GUTTER = 12;

const FOCUSABLE_SELECTOR =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const RADIX_PORTAL_SELECTOR = '[data-radix-popper-content-wrapper], [role="menu"]';
const LAYER_SELECTOR =
  '[data-radix-popper-content-wrapper], [role="menu"], [role="dialog"], dialog[open], .cedar-morph-layer';

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute('hidden') && !el.closest('[hidden], [inert], [aria-hidden="true"]'),
  );
}

function isSamePositionStyle(a: CSSProperties, b: CSSProperties): boolean {
  return (
    a.top === b.top &&
    a.bottom === b.bottom &&
    a.left === b.left &&
    a.right === b.right &&
    a.maxHeight === b.maxHeight
  );
}

/**
 * Anchored, non-modal layer for morphing surfaces.
 *
 * Positions synchronously from the anchor during render so the first
 * measurement is already exact and the liquid morph blooms straight out
 * of the trigger button.
 */
export function MorphLayer({
  open,
  onOpenChange,
  anchorRef,
  side = 'top',
  align = 'start',
  offset = 10,
  overlapTrigger = false,
  label,
  variant,
  children,
}: MorphLayerProps): ReactNode {
  const layerRef = useRef<HTMLDialogElement | null>(null);
  const [positionStyle, setPositionStyle] = useState<CSSProperties>({});
  const [presenceGeneration, bumpPresenceGeneration] = useReducer((tick: number) => tick + 1, 0);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const wasOpenRef = useRef(open);

  const measureAnchorPosition = useCallback((): CSSProperties => {
    if (typeof window === 'undefined') {
      return {};
    }
    const anchorBox = anchorRef.current?.getBoundingClientRect();
    if (!anchorBox || (anchorBox.width <= 0 && anchorBox.height <= 0)) {
      return {};
    }
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    const viewportHeight = window.innerHeight;
    const measuredWidth = layerRef.current?.offsetWidth ?? 0;
    const effectiveWidth =
      measuredWidth > 0
        ? measuredWidth
        : Math.min(392, Math.max(260, viewportWidth - VIEWPORT_GUTTER * 2));
    const spaceBelow = viewportHeight - anchorBox.bottom - offset - VIEWPORT_GUTTER;
    const spaceAbove = anchorBox.top - offset - VIEWPORT_GUTTER;

    // Flip vertical side when anchored below and viewport space is tight (e.g. tall popovers in Settings).
    const resolvedSide: 'top' | 'bottom' =
      !overlapTrigger && side === 'bottom' && spaceBelow < 320 && spaceAbove > spaceBelow
        ? 'top'
        : !overlapTrigger && side === 'top' && spaceAbove < 240 && spaceBelow > spaceAbove
          ? 'bottom'
          : side;

    let style: CSSProperties = {};
    if (overlapTrigger) {
      if (resolvedSide === 'top') {
        const bottom = Math.max(VIEWPORT_GUTTER, viewportHeight - anchorBox.bottom);
        style = {
          bottom,
          maxHeight: Math.max(220, viewportHeight - bottom - VIEWPORT_GUTTER),
        };
      } else {
        const top = Math.max(VIEWPORT_GUTTER, anchorBox.top);
        style = {
          top,
          maxHeight: Math.max(220, viewportHeight - top - VIEWPORT_GUTTER),
        };
      }
    } else if (resolvedSide === 'top') {
      const bottom = Math.max(VIEWPORT_GUTTER, viewportHeight - anchorBox.top + offset);
      style = {
        bottom,
        maxHeight: Math.max(220, viewportHeight - bottom - VIEWPORT_GUTTER),
      };
    } else {
      const top = Math.max(VIEWPORT_GUTTER, anchorBox.bottom + offset);
      style = {
        top,
        maxHeight: Math.max(220, viewportHeight - top - VIEWPORT_GUTTER),
      };
    }

    if (align === 'start') {
      const maxLeft = Math.max(VIEWPORT_GUTTER, viewportWidth - effectiveWidth - VIEWPORT_GUTTER);
      style = {
        ...style,
        left: Math.min(Math.max(VIEWPORT_GUTTER, anchorBox.left), maxLeft),
      };
    } else {
      const maxRight = Math.max(VIEWPORT_GUTTER, viewportWidth - effectiveWidth - VIEWPORT_GUTTER);
      style = {
        ...style,
        right: Math.min(Math.max(VIEWPORT_GUTTER, viewportWidth - anchorBox.right), maxRight),
      };
    }

    return style;
  }, [align, anchorRef, offset, overlapTrigger, side]);

  useLayoutEffect(() => {
    if (!open) {
      return undefined;
    }
    const updatePosition = () => {
      const next = measureAnchorPosition();
      setPositionStyle((prev) => (isSamePositionStyle(prev, next) ? prev : next));
    };
    updatePosition();
    if (typeof window === 'undefined') {
      return undefined;
    }
    const frameId = window.requestAnimationFrame(updatePosition);
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [measureAnchorPosition, open]);

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      return undefined;
    }
    if (!wasOpenRef.current || typeof window === 'undefined') {
      return undefined;
    }
    wasOpenRef.current = false;
    // Safety net: if a nested layoutId/SegmentedTabs transition stalls framer-motion's
    // MeasureLayout exit completion, force-reset AnimatePresence so <dialog open> never hangs.
    const timerId = window.setTimeout(() => {
      if (layerRef.current?.isConnected) {
        bumpPresenceGeneration();
      }
    }, 280);
    return () => window.clearTimeout(timerId);
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const isInside = (target: EventTarget | null): boolean =>
      target instanceof Node &&
      (Boolean(layerRef.current?.contains(target)) || Boolean(anchorRef.current?.contains(target)));

    const handlePointerDown = (event: PointerEvent) => {
      if (!isInside(event.target)) {
        onOpenChangeRef.current(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isEscapeOwnedByLayerAbove(event, layerRef.current)) {
        event.preventDefault();
        event.stopPropagation();
        onOpenChangeRef.current(false);
        window.requestAnimationFrame(() => {
          anchorRef.current?.querySelector<HTMLElement>('button, [href]')?.focus();
        });
      }
    };
    let repositionFrame: number | null = null;
    const handleReposition = () => {
      if (repositionFrame !== null) {
        return;
      }
      repositionFrame = window.requestAnimationFrame(() => {
        repositionFrame = null;
        const next = measureAnchorPosition();
        setPositionStyle((prev) => (isSamePositionStyle(prev, next) ? prev : next));
      });
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    // Move focus into the layer once it's mounted (non-modal: no trap).
    const frame = window.requestAnimationFrame(() => {
      layerRef.current
        ?.querySelector<HTMLElement>('[role="menuitem"], button, input, [tabindex]')
        ?.focus({ preventScroll: true });
    });

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
      window.cancelAnimationFrame(frame);
      if (repositionFrame !== null) {
        window.cancelAnimationFrame(repositionFrame);
      }
    };
  }, [anchorRef, measureAnchorPosition, open]);

  if (typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <AnimatePresence key={presenceGeneration}>
      {open ? (
        <dialog
          key="morph-layer"
          ref={layerRef}
          open
          aria-modal="false"
          aria-label={label}
          data-variant={variant}
          className="cedar-morph-layer"
          style={positionStyle}
        >
          {children}
        </dialog>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

interface LiquidTriggerSnapshot {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly initialScale: number;
  readonly transformOrigin: string;
  readonly backgroundColor: string;
}

function measureTriggerSnapshot(
  triggerEl: HTMLElement | null,
  hostEl: HTMLElement | null,
  maxWidth: number,
): LiquidTriggerSnapshot | null {
  if (!triggerEl || !hostEl || typeof window === 'undefined') {
    return null;
  }
  const triggerRect = triggerEl.getBoundingClientRect();
  const hostRect = hostEl.getBoundingClientRect();
  if (triggerRect.width <= 0 || triggerRect.height <= 0 || hostRect.width <= 0) {
    return null;
  }
  const computed = window.getComputedStyle(triggerEl);
  const isRtl = window.getComputedStyle(hostEl).direction === 'rtl';
  const targetWidth = Math.min(
    maxWidth,
    Math.max(280, Math.min(hostRect.width, window.innerWidth - 32)),
  );
  const initialScale = Math.min(0.92, Math.max(0.32, triggerRect.width / targetWidth));
  const offsetX = isRtl ? triggerRect.left - hostRect.left : triggerRect.right - hostRect.right;
  const offsetY = triggerRect.top - hostRect.top;

  return {
    offsetX,
    offsetY,
    initialScale,
    transformOrigin: isRtl ? 'top left' : 'top right',
    backgroundColor: computed.backgroundColor || 'transparent',
  };
}

export interface LiquidMorphOverlayProps {
  readonly open: boolean;
  readonly morphKey: string | null;
  readonly onClose: () => void;
  /** The exact button element the overlay blooms out of (and shrinks back into). */
  readonly triggerEl: HTMLElement | null;
  /** Container with `position: relative` that anchors the top-right floating card. */
  readonly hostRef: RefObject<HTMLElement | null>;
  readonly ariaLabel?: string;
  readonly maxWidth?: number;
  readonly targetRadius?: number;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * Compositor-only trigger-to-modal liquid morph overlay:
 * - Captures the clicked button rect relative to the overlay's resting corner.
 * - Softly hides the trigger while open so it never peeks behind the modal corner.
 * - Keeps `width` and `height` static at their final resting size (zero layout reflow)
 *   and blooms purely with GPU transform (`x`, `y`, `scale`), `opacity`, and subtle blur.
 * - Reverses cleanly back toward the trigger on close and falls back to a pure
 *   opacity fade under reduced motion.
 */
export function LiquidMorphOverlay({
  open,
  morphKey,
  onClose,
  triggerEl,
  hostRef,
  ariaLabel,
  maxWidth = 400,
  targetRadius = 38,
  className,
  children,
}: LiquidMorphOverlayProps): ReactNode {
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion = Boolean(reduceMotionConfig) || isReduceMotionPreferred();

  const [snapshotEntry, setSnapshotEntry] = useState<{
    readonly key: string;
    readonly snap: LiquidTriggerSnapshot;
  } | null>(null);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const lastSnapshotRef = useRef<LiquidTriggerSnapshot | null>(null);
  const hiddenTriggerRef = useRef<HTMLElement | null>(null);
  const returnFocusElRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useInertBackground(Boolean(open && morphKey), layerRef);

  const revealDelayTimerRef = useRef<number | null>(null);
  const transitionClearTimersRef = useRef<Set<number>>(new Set());
  const restoreFocusFrameRef = useRef<number | null>(null);

  const clearPendingRevealDelay = useCallback(() => {
    if (revealDelayTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(revealDelayTimerRef.current);
      revealDelayTimerRef.current = null;
    }
  }, []);

  const revealHiddenTrigger = useCallback((el: HTMLElement | null) => {
    if (!el || typeof window === 'undefined') {
      return;
    }
    el.style.transition = 'opacity 220ms ease';
    el.style.opacity = '';
    el.style.pointerEvents = '';
    const timerId = window.setTimeout(() => {
      transitionClearTimersRef.current.delete(timerId);
      if (hiddenTriggerRef.current !== el) {
        el.style.transition = '';
      }
    }, 240);
    transitionClearTimersRef.current.add(timerId);
  }, []);

  useLayoutEffect(() => {
    clearPendingRevealDelay();

    if (!open || !morphKey) {
      if (hiddenTriggerRef.current) {
        const el = hiddenTriggerRef.current;
        hiddenTriggerRef.current = null;
        if (isReducedMotion) {
          revealHiddenTrigger(el);
        } else {
          revealDelayTimerRef.current = window.setTimeout(() => {
            revealDelayTimerRef.current = null;
            revealHiddenTrigger(el);
          }, 140);
        }
      }
      return;
    }

    const nextSnapshot = isReducedMotion
      ? null
      : measureTriggerSnapshot(triggerEl, hostRef.current, maxWidth);
    lastSnapshotRef.current = nextSnapshot;
    setSnapshotEntry(nextSnapshot ? { key: morphKey, snap: nextSnapshot } : null);

    if (triggerEl && nextSnapshot && !isReducedMotion) {
      if (hiddenTriggerRef.current && hiddenTriggerRef.current !== triggerEl) {
        revealHiddenTrigger(hiddenTriggerRef.current);
      }
      hiddenTriggerRef.current = triggerEl;
      triggerEl.style.transition = 'opacity 140ms ease';
      triggerEl.style.opacity = '0';
      triggerEl.style.pointerEvents = 'none';
    }
  }, [
    clearPendingRevealDelay,
    hostRef,
    isReducedMotion,
    maxWidth,
    morphKey,
    open,
    revealHiddenTrigger,
    triggerEl,
  ]);

  useEffect(() => {
    const isActive = Boolean(open && morphKey);
    if (!isActive) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        const focusTarget = triggerEl ?? returnFocusElRef.current;
        returnFocusElRef.current = null;
        if (focusTarget && typeof window !== 'undefined') {
          if (restoreFocusFrameRef.current !== null) {
            window.cancelAnimationFrame(restoreFocusFrameRef.current);
          }
          restoreFocusFrameRef.current = window.requestAnimationFrame(() => {
            restoreFocusFrameRef.current = null;
            if (focusTarget.isConnected) {
              focusTarget.focus({ preventScroll: true });
            }
          });
        }
      }
      return undefined;
    }

    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return undefined;
    }

    if (!wasOpenRef.current) {
      returnFocusElRef.current =
        triggerEl ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    }
    wasOpenRef.current = true;

    const initialFocusFrame = window.requestAnimationFrame(() => {
      const dialogEl = dialogRef.current;
      if (!dialogEl) {
        return;
      }
      const active = document.activeElement;
      if (active instanceof Node && dialogEl.contains(active)) {
        return;
      }
      const firstFocusable = getFocusableElements(dialogEl)[0];
      if (firstFocusable) {
        firstFocusable.focus({ preventScroll: true });
      } else {
        dialogEl.focus({ preventScroll: true });
      }
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) {
        return;
      }

      const dialogEl = dialogRef.current;
      if (!dialogEl) {
        return;
      }

      if (event.key === 'Escape') {
        const target = event.target instanceof Element ? event.target : null;
        const closestLayer = target?.closest(LAYER_SELECTOR) ?? null;
        if (
          closestLayer !== null &&
          closestLayer !== dialogEl &&
          !closestLayer.contains(dialogEl)
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key === 'Tab') {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest(RADIX_PORTAL_SELECTOR)) {
          return;
        }
        const focusables = getFocusableElements(dialogEl);
        if (focusables.length === 0) {
          event.preventDefault();
          dialogEl.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0] as HTMLElement;
        const last = focusables[focusables.length - 1] as HTMLElement;
        const active =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (event.shiftKey) {
          if (!active || active === first || !dialogEl.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !dialogEl.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    // Capture phase ensures nested Escape closes this overlay before an enclosing BottomSheet.
    document.addEventListener('keydown', handleKeyDown, true);

    return () => {
      window.cancelAnimationFrame(initialFocusFrame);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [morphKey, open, triggerEl]);

  useEffect(() => {
    const clearTimersSet = transitionClearTimersRef.current;
    return () => {
      clearPendingRevealDelay();
      if (restoreFocusFrameRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(restoreFocusFrameRef.current);
        restoreFocusFrameRef.current = null;
      }
      if (typeof window !== 'undefined') {
        for (const timerId of clearTimersSet) {
          window.clearTimeout(timerId);
        }
      }
      clearTimersSet.clear();
      if (hiddenTriggerRef.current) {
        const el = hiddenTriggerRef.current;
        hiddenTriggerRef.current = null;
        el.style.opacity = '';
        el.style.pointerEvents = '';
        el.style.transition = '';
      }
    };
  }, [clearPendingRevealDelay]);

  const activeSnap =
    open && morphKey
      ? snapshotEntry?.key === morphKey
        ? snapshotEntry.snap
        : null
      : lastSnapshotRef.current;

  const dialogStyle: CSSProperties = {
    transformOrigin: activeSnap?.transformOrigin ?? 'top right',
    ...(maxWidth !== 400 ? { width: `min(${maxWidth}px, calc(100vw - 2rem))` } : {}),
    ...(targetRadius !== 38 ? { borderRadius: targetRadius } : {}),
  };

  const hasVeilTint =
    !isReducedMotion &&
    activeSnap !== null &&
    activeSnap.backgroundColor !== 'transparent' &&
    activeSnap.backgroundColor !== 'rgba(0, 0, 0, 0)';

  return (
    <AnimatePresence
      onExitComplete={() => {
        if (!open) {
          lastSnapshotRef.current = null;
          setSnapshotEntry(null);
        }
      }}
    >
      {open && morphKey ? (
        <div ref={layerRef} key="cedar-liquid-morph-layer" className="cedar-liquid-morph-layer">
          <m.div
            key="dock-scrim"
            aria-hidden="true"
            className="cedar-dock-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: isReducedMotion ? 0.12 : 0.28, ease: [0.22, 1, 0.36, 1] }}
            onClick={onClose}
          />
          <m.div
            ref={dialogRef}
            key={`dock-${morphKey}`}
            // biome-ignore lint/a11y/useSemanticElements: LiquidMorphOverlay animates trigger-to-card geometry inside hostRef without native <dialog> UA box styling
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            tabIndex={-1}
            style={dialogStyle}
            className={
              className
                ? `cedar-dock-morph cedar-dock-morph--floating cedar-liquid-morph ${className}`
                : 'cedar-dock-morph cedar-dock-morph--floating cedar-liquid-morph'
            }
            initial={
              isReducedMotion
                ? { opacity: 0 }
                : activeSnap
                  ? {
                      x: activeSnap.offsetX,
                      y: activeSnap.offsetY,
                      scale: activeSnap.initialScale,
                      opacity: 0,
                      filter: 'blur(8px)',
                    }
                  : { opacity: 0, scale: 0.95, filter: 'blur(8px)' }
            }
            animate={
              isReducedMotion
                ? { opacity: 1, transition: { duration: 0.12 } }
                : activeSnap
                  ? {
                      x: 0,
                      y: 0,
                      scale: 1,
                      opacity: 1,
                      filter: 'blur(0px)',
                      transition: {
                        duration: 0.42,
                        ease: liquidMorphEase,
                        opacity: { duration: 0.22, ease: [0.22, 1, 0.36, 1] },
                        filter: { duration: 0.32, ease: liquidMorphEase },
                      },
                    }
                  : {
                      opacity: 1,
                      scale: 1,
                      filter: 'blur(0px)',
                      transition: {
                        duration: 0.34,
                        ease: liquidMorphEase,
                        opacity: { duration: 0.2, ease: [0.22, 1, 0.36, 1] },
                      },
                    }
            }
            exit={
              isReducedMotion
                ? { opacity: 0, transition: { duration: 0.1 } }
                : activeSnap
                  ? {
                      x: activeSnap.offsetX,
                      y: activeSnap.offsetY,
                      scale: activeSnap.initialScale,
                      opacity: 0,
                      filter: 'blur(6px)',
                      transition: {
                        duration: 0.28,
                        ease: liquidMorphEase,
                        opacity: { duration: 0.18, ease: [0.4, 0, 1, 1] },
                      },
                    }
                  : {
                      opacity: 0,
                      scale: 0.96,
                      filter: 'blur(6px)',
                      transition: { duration: 0.18, ease: [0.4, 0, 1, 1] },
                    }
            }
          >
            {hasVeilTint && activeSnap ? (
              <m.span
                aria-hidden="true"
                className="cedar-liquid-morph__veil"
                style={{ backgroundColor: activeSnap.backgroundColor }}
                initial={{ opacity: 0.55 }}
                animate={{
                  opacity: 0,
                  transition: { duration: 0.22, delay: 0.04, ease: 'easeOut' },
                }}
                exit={{
                  opacity: 0.45,
                  transition: { duration: 0.18, ease: 'easeIn' },
                }}
              />
            ) : null}

            <div className="cedar-dock-morph__content cedar-liquid-morph__body">
              {children}
              {!isReducedMotion ? <RadialReveal delay={0.08} origin="top-right" /> : null}
            </div>
          </m.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}

export interface RadialRevealProps {
  readonly delay?: number;
  readonly origin?: 'center' | 'top-right' | 'top-left' | 'bottom-center';
  readonly className?: string;
}

/**
 * Non-blocking radial wave curtain that sweeps outward from a surface origin
 * when a floating modal or picker mounts, dissolving softly without reflow.
 */
export function RadialReveal({
  delay = 0.04,
  origin = 'center',
  className,
}: RadialRevealProps): ReactNode {
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion =
    Boolean(reduceMotionConfig) ||
    (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true');
  const [done, setDone] = useState(isReducedMotion);

  useEffect(() => {
    if (isReducedMotion) {
      setDone(true);
      return undefined;
    }
    const timer = window.setTimeout(() => setDone(true), Math.round((delay + 0.4) * 1000));
    return () => window.clearTimeout(timer);
  }, [delay, isReducedMotion]);

  if (done || isReducedMotion) {
    return null;
  }

  return (
    <span
      aria-hidden="true"
      data-origin={origin}
      className={className ? `cedar-radial-reveal ${className}` : 'cedar-radial-reveal'}
      style={{ animationDelay: `${delay}s` }}
    />
  );
}

export interface SelectionPillProps {
  /** Unique per option group: the highlight glides between options sharing it. */
  readonly layoutId: string;
  /** Option corner radius in px; inline so motion keeps corners round while it stretches. */
  readonly radius: number;
  readonly className?: string;
}

/**
 * Sliding highlight for the selected option of a chip/segment group. Render it
 * inside the selected option only (parent: position relative + isolation).
 */
export function SelectionPill({ layoutId, radius, className }: SelectionPillProps): ReactNode {
  return (
    <m.span
      layoutId={layoutId}
      aria-hidden="true"
      className={className ? `cedar-selection-pill ${className}` : 'cedar-selection-pill'}
      style={{ borderRadius: radius }}
      transition={SELECTION_PILL_TRANSITION}
    />
  );
}

export interface HoverHighlightProps {
  /** Shared within one list (scope with <LayoutGroup id>): the wash glides between hovered rows. */
  readonly layoutId: string;
  readonly radius: number;
  readonly className?: string;
}

/**
 * Hover wash that follows the pointer from row to row instead of blinking on/off.
 * Render inside the hovered row only, wrapped in <AnimatePresence> so it fades
 * out when the pointer leaves the list (row: position relative + isolation).
 */
export function HoverHighlight({ layoutId, radius, className }: HoverHighlightProps): ReactNode {
  return (
    <m.span
      layoutId={layoutId}
      aria-hidden="true"
      className={className ? `cedar-hover-highlight ${className}` : 'cedar-hover-highlight'}
      style={{ borderRadius: radius }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={HOVER_HIGHLIGHT_TRANSITION}
    />
  );
}

export interface MorphGhostProps {
  readonly layoutId: string;
  /** Trigger corner radius in px; set inline so motion can interpolate it without distortion. */
  readonly radius?: number;
}

/**
 * Invisible footprint of a trigger. Absolutely fills its (position: relative)
 * parent so the morphing surface starts and ends exactly on the trigger.
 */
export function MorphGhost({ layoutId, radius = 10 }: MorphGhostProps): ReactNode {
  return (
    <m.span
      layoutId={layoutId}
      aria-hidden="true"
      className="cedar-morph-ghost"
      style={{ borderRadius: radius }}
      transition={MORPH_SURFACE_TRANSITION}
    />
  );
}
