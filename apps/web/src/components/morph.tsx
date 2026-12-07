import { AnimatePresence, motion } from 'motion/react';
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useReducer,
  useRef,
} from 'react';
import { createPortal } from 'react-dom';
import {
  HOVER_HIGHLIGHT_TRANSITION,
  MORPH_SURFACE_TRANSITION,
  SELECTION_PILL_TRANSITION,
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
  readonly label: string;
  readonly variant?: string;
  /** Must be a motion element with `exit` so AnimatePresence can play it out. */
  readonly children: ReactNode;
}

const VIEWPORT_GUTTER = 8;

/**
 * Anchored, non-modal layer for morphing surfaces.
 *
 * Why not Radix Popover: Radix positions asynchronously (floating-ui), so on the
 * first frame the content sits off-screen. motion measures that frame for the
 * layoutId morph and the surface flies in from ~1000px away. Here the position
 * is computed synchronously from the anchor during render, so the first
 * measurement is already correct.
 */
export function MorphLayer({
  open,
  onOpenChange,
  anchorRef,
  side = 'top',
  align = 'start',
  offset = 10,
  label,
  variant,
  children,
}: MorphLayerProps): ReactNode {
  const layerRef = useRef<HTMLDialogElement | null>(null);
  const [, forceReposition] = useReducer((tick: number) => tick + 1, 0);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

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
      if (event.key === 'Escape') {
        event.stopPropagation();
        onOpenChangeRef.current(false);
        anchorRef.current?.querySelector<HTMLElement>('button, [href]')?.focus();
      }
    };
    const handleResize = () => forceReposition();

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);

    // Move focus into the layer once it's mounted (non-modal: no trap).
    const frame = window.requestAnimationFrame(() => {
      layerRef.current
        ?.querySelector<HTMLElement>('[role="menuitem"], button, input, [tabindex]')
        ?.focus({ preventScroll: true });
    });

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
      window.cancelAnimationFrame(frame);
    };
  }, [anchorRef, open]);

  if (typeof document === 'undefined') {
    return null;
  }

  let positionStyle: CSSProperties = {};
  const anchorBox = open ? anchorRef.current?.getBoundingClientRect() : undefined;
  if (anchorBox) {
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    positionStyle =
      side === 'top'
        ? { bottom: Math.max(VIEWPORT_GUTTER, viewportHeight - anchorBox.top + offset) }
        : { top: anchorBox.bottom + offset };
    positionStyle =
      align === 'start'
        ? { ...positionStyle, left: Math.max(VIEWPORT_GUTTER, anchorBox.left) }
        : {
            ...positionStyle,
            right: Math.max(VIEWPORT_GUTTER, viewportWidth - anchorBox.right),
          };
  }

  return createPortal(
    <AnimatePresence>
      {open ? (
        <dialog
          key="morph-layer"
          ref={layerRef}
          open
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
