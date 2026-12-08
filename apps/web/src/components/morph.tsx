import { AnimatePresence, motion, useReducedMotionConfig } from 'motion/react';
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
import {
  HOVER_HIGHLIGHT_TRANSITION,
  MORPH_SURFACE_TRANSITION,
  SELECTION_PILL_TRANSITION,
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
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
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
      const maxLeft = Math.max(VIEWPORT_GUTTER, viewportWidth - 260 - VIEWPORT_GUTTER);
      style = {
        ...style,
        left: Math.min(Math.max(VIEWPORT_GUTTER, anchorBox.left), maxLeft),
      };
    } else {
      const maxRight = Math.max(VIEWPORT_GUTTER, viewportWidth - 260 - VIEWPORT_GUTTER);
      style = {
        ...style,
        right: Math.min(Math.max(VIEWPORT_GUTTER, viewportWidth - anchorBox.right), maxRight),
      };
    }

    return style;
  }, [align, anchorRef, offset, overlapTrigger, side]);

  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    setPositionStyle(measureAnchorPosition());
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
    const handleReposition = () => {
      setPositionStyle(measureAnchorPosition());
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
  readonly offsetRight: number;
  readonly offsetTop: number;
  readonly width: number;
  readonly height: number;
  readonly borderRadius: number;
  readonly backgroundColor: string;
  readonly targetWidth: number;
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
  const borderRadius = Number.parseFloat(computed.borderRadius) || 12;
  const targetWidth = Math.min(maxWidth, Math.max(280, window.innerWidth - 32));
  return {
    offsetRight: Math.max(0, hostRect.right - triggerRect.right),
    offsetTop: triggerRect.top - hostRect.top,
    width: triggerRect.width,
    height: triggerRect.height,
    borderRadius,
    backgroundColor: computed.backgroundColor || 'transparent',
    targetWidth,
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
  readonly maxWidth?: number;
  readonly targetRadius?: number;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * True trigger-to-modal liquid morph overlay:
 * - Captures the exact clicked button rect, radius, and fill color.
 * - Softly hides the trigger while open so it never peeks behind the modal corner.
 * - Expands along the signature 480ms liquid curve while keeping inner body width
 *   locked (zero mid-flight text reflow) and blooming content out of blur(18px).
 * - Reverses smoothly right back into the exact button on close.
 * - Uses a crisp non-blurred subtle tint scrim so background content stays sharp.
 */
export function LiquidMorphOverlay({
  open,
  morphKey,
  onClose,
  triggerEl,
  hostRef,
  maxWidth = 400,
  targetRadius = 38,
  className,
  children,
}: LiquidMorphOverlayProps): ReactNode {
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion =
    Boolean(reduceMotionConfig) ||
    (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true');

  const [snapshotEntry, setSnapshotEntry] = useState<{
    readonly key: string;
    readonly snap: LiquidTriggerSnapshot;
  } | null>(null);
  const lastSnapshotRef = useRef<LiquidTriggerSnapshot | null>(null);
  const hiddenTriggerRef = useRef<HTMLElement | null>(null);

  const revealHiddenTrigger = useCallback((el: HTMLElement | null) => {
    if (!el) {
      return;
    }
    el.style.transition = 'opacity 220ms ease';
    el.style.opacity = '';
    el.style.pointerEvents = '';
    window.setTimeout(() => {
      if (hiddenTriggerRef.current !== el) {
        el.style.transition = '';
      }
    }, 240);
  }, []);

  useLayoutEffect(() => {
    if (!open || !morphKey) {
      if (hiddenTriggerRef.current) {
        const el = hiddenTriggerRef.current;
        hiddenTriggerRef.current = null;
        if (isReducedMotion) {
          revealHiddenTrigger(el);
        } else {
          window.setTimeout(() => revealHiddenTrigger(el), 220);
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
  }, [hostRef, isReducedMotion, maxWidth, morphKey, open, revealHiddenTrigger, triggerEl]);

  useEffect(() => {
    return () => {
      if (hiddenTriggerRef.current) {
        const el = hiddenTriggerRef.current;
        hiddenTriggerRef.current = null;
        el.style.opacity = '';
        el.style.pointerEvents = '';
        el.style.transition = '';
      }
    };
  }, []);

  const activeSnap =
    open && morphKey
      ? snapshotEntry?.key === morphKey
        ? snapshotEntry.snap
        : null
      : lastSnapshotRef.current;
  const bodyWidthStyle: CSSProperties | undefined = activeSnap
    ? { width: `${activeSnap.targetWidth}px` }
    : undefined;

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
        <div key="cedar-liquid-morph-layer" className="cedar-liquid-morph-layer">
          <motion.div
            key="dock-scrim"
            aria-hidden="true"
            className="cedar-dock-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: isReducedMotion ? 0.12 : 0.34, ease: [0.22, 1, 0.36, 1] }}
            onClick={onClose}
          />
          <motion.div
            key={`dock-${morphKey}`}
            className={
              className
                ? `cedar-dock-morph cedar-dock-morph--floating cedar-liquid-morph ${className}`
                : 'cedar-dock-morph cedar-dock-morph--floating cedar-liquid-morph'
            }
            initial={
              activeSnap
                ? {
                    x: -activeSnap.offsetRight,
                    y: activeSnap.offsetTop,
                    width: activeSnap.width,
                    height: activeSnap.height,
                    borderRadius: activeSnap.borderRadius,
                    opacity: 1,
                  }
                : { opacity: 0, scale: isReducedMotion ? 1 : 0.96, borderRadius: targetRadius }
            }
            animate={
              activeSnap
                ? {
                    x: 0,
                    y: 0,
                    width: activeSnap.targetWidth,
                    height: 'auto',
                    borderRadius: targetRadius,
                    opacity: 1,
                    transition: { duration: 0.48, ease: liquidMorphEase },
                  }
                : {
                    opacity: 1,
                    scale: 1,
                    borderRadius: targetRadius,
                    transition: { duration: isReducedMotion ? 0.12 : 0.36, ease: liquidMorphEase },
                  }
            }
            exit={
              activeSnap
                ? {
                    x: -activeSnap.offsetRight,
                    y: activeSnap.offsetTop,
                    width: activeSnap.width,
                    height: activeSnap.height,
                    borderRadius: activeSnap.borderRadius,
                    opacity: 0.94,
                    transition: { duration: 0.4, ease: liquidMorphEase },
                  }
                : {
                    opacity: 0,
                    scale: isReducedMotion ? 1 : 0.96,
                    transition: { duration: isReducedMotion ? 0.1 : 0.2 },
                  }
            }
          >
            {activeSnap ? (
              <motion.span
                aria-hidden="true"
                className="cedar-liquid-morph__veil"
                style={{ backgroundColor: activeSnap.backgroundColor }}
                initial={{ opacity: 1 }}
                animate={{
                  opacity: 0,
                  transition: { duration: 0.26, delay: 0.06, ease: 'easeOut' },
                }}
                exit={{
                  opacity: 1,
                  transition: { duration: 0.24, delay: 0.08, ease: 'easeIn' },
                }}
              />
            ) : null}

            <motion.div
              className="cedar-dock-morph__content cedar-liquid-morph__body"
              style={bodyWidthStyle}
              initial={
                isReducedMotion ? { opacity: 0 } : { opacity: 0, filter: 'blur(16px)', scale: 0.93 }
              }
              animate={
                isReducedMotion
                  ? { opacity: 1, transition: { duration: 0.12 } }
                  : {
                      opacity: 1,
                      filter: 'blur(0px)',
                      scale: 1,
                      transition: { delay: 0.07, duration: 0.38, ease: liquidMorphEase },
                    }
              }
              exit={
                isReducedMotion
                  ? { opacity: 0, transition: { duration: 0.1 } }
                  : {
                      opacity: 0,
                      filter: 'blur(16px)',
                      scale: 0.94,
                      transition: { duration: 0.18, ease: [0.4, 0, 1, 1] },
                    }
              }
            >
              {children}
              {!isReducedMotion ? <RadialReveal delay={0.08} origin="top-right" /> : null}
            </motion.div>
          </motion.div>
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
    <motion.span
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
    <motion.span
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
    <motion.span
      layoutId={layoutId}
      aria-hidden="true"
      className="cedar-morph-ghost"
      style={{ borderRadius: radius }}
      transition={MORPH_SURFACE_TRANSITION}
    />
  );
}
