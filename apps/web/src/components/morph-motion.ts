import type { Transition, Variants } from 'motion/react';
import {
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  cloneElement,
  isValidElement,
} from 'react';

/**
 * Shared liquid motion language for surfaces that bloom directly out of the
 * control that opened them (Opciones -> Apariencia, + / Filtros / Archivadas /
 * Actividad IA -> floating 32px cards, task row -> inspector).
 *
 * Kept apart from morph.tsx so that module only exports components and
 * Vite's React Fast Refresh can hot-swap it.
 */

function cubicAt(t: number, p0: number, p1: number, p2: number, p3: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function solveBezierSegment(
  x: number,
  x0: number,
  x1: number,
  x2: number,
  x3: number,
  y0: number,
  y1: number,
  y2: number,
  y3: number,
): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i += 1) {
    const mid = (lo + hi) * 0.5;
    if (cubicAt(mid, x0, x1, x2, x3) < x) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return cubicAt((lo + hi) * 0.5, y0, y1, y2, y3);
}

/**
 * Signature two-segment liquid morph ease:
 * crisp elastic launch into a velvety long deceleration tail
 * (`M0,0 C0.308,0.19 0.107,0.633 0.288,0.866 0.382,0.987 0.656,1 1,1`).
 */
export function liquidMorphEase(progress: number): number {
  if (progress <= 0) {
    return 0;
  }
  if (progress >= 1) {
    return 1;
  }
  if (progress < 0.288) {
    return solveBezierSegment(progress, 0, 0.308, 0.107, 0.288, 0, 0.19, 0.633, 0.866);
  }
  return solveBezierSegment(progress, 0.288, 0.382, 0.656, 1, 0.866, 0.987, 1, 1);
}

/** Geometry morph transition: silky 480ms liquid expansion & settle. */
export const MORPH_SPRING: Transition = {
  duration: 0.48,
  ease: liquidMorphEase,
};

export const MORPH_SURFACE_TRANSITION: Transition = {
  layout: MORPH_SPRING,
  default: { duration: 0.42, ease: liquidMorphEase },
};

/** Selection highlight gliding between options: signature 450ms silky slide. */
export const SELECTION_PILL_TRANSITION: Transition = {
  layout: { duration: 0.45, ease: liquidMorphEase },
};

/** Hover wash: glides tightly between rows and fades smoothly at list edges. */
export const HOVER_HIGHLIGHT_TRANSITION: Transition = {
  layout: { duration: 0.32, ease: liquidMorphEase },
  opacity: { duration: 0.14 },
};

/** Surface fades softly while its geometry morphs along the liquid curve. */
export const morphSurfaceMotion = {
  initial: { opacity: 0.85 },
  animate: { opacity: 1 },
  exit: { opacity: 0, transition: { duration: 0.26, ease: [0.4, 0, 1, 1] } },
  transition: MORPH_SURFACE_TRANSITION,
} as const;

/**
 * Returns true when either the in-app Reduce Motion toggle or OS
 * prefers-reduced-motion is active. Used to suppress `filter: blur(...)`
 * animations because Framer Motion's `<MotionConfig reducedMotion="always">`
 * only skips transform/layout animations, not CSS filter blur transitions.
 */
export function isReduceMotionPreferred(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true') {
    return true;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return false;
}

/**
 * Parent variants: the body blooms out of focus as one composited layer while
 * its children cascade in smoothly. Drops blur & scale under reduced motion.
 */
export const morphStaggerParent: Variants = {
  hidden: () =>
    isReduceMotionPreferred() ? { opacity: 0 } : { opacity: 0, filter: 'blur(12px)', scale: 0.95 },
  shown: () =>
    isReduceMotionPreferred()
      ? { opacity: 1, transition: { duration: 0.12 } }
      : {
          opacity: 1,
          filter: 'blur(0px)',
          scale: 1,
          transition: {
            opacity: { duration: 0.3, ease: [0.22, 1, 0.36, 1] },
            filter: { duration: 0.36, ease: liquidMorphEase },
            scale: { duration: 0.38, ease: liquidMorphEase },
            delayChildren: 0.05,
            staggerChildren: 0.032,
          },
        },
  gone: () =>
    isReduceMotionPreferred()
      ? { opacity: 0, transition: { duration: 0.1 } }
      : {
          opacity: 0,
          filter: 'blur(8px)',
          scale: 0.96,
          transition: {
            opacity: { duration: 0.16, ease: [0.4, 0, 1, 1] },
            filter: { duration: 0.16, ease: [0.4, 0, 1, 1] },
            scale: { duration: 0.16, ease: [0.4, 0, 1, 1] },
            staggerChildren: 0.012,
            staggerDirection: -1,
          },
        },
};

/** Child variants: soft fade-and-lift cascade. */
export const morphStaggerChild: Variants = {
  hidden: () => (isReduceMotionPreferred() ? { opacity: 0 } : { opacity: 0, y: 8 }),
  shown: () =>
    isReduceMotionPreferred()
      ? { opacity: 1, transition: { duration: 0.1 } }
      : {
          opacity: 1,
          y: 0,
          transition: { duration: 0.32, ease: liquidMorphEase },
        },
  gone: () =>
    isReduceMotionPreferred()
      ? { opacity: 0, transition: { duration: 0.08 } }
      : {
          opacity: 0,
          y: 4,
          transition: { duration: 0.14, ease: [0.4, 0, 1, 1] },
        },
};

export const morphStaggerProps = {
  variants: morphStaggerParent,
  initial: 'hidden',
  animate: 'shown',
  exit: 'gone',
} as const;

/**
 * For surfaces that grow upward out of their trigger (side="top"): the
 * cascade follows the growth, nearest-to-the-trigger row first, and retracts
 * top-down on close.
 */
export const morphStaggerParentRising: Variants = {
  hidden: morphStaggerParent.hidden as Variants[string],
  shown: () =>
    isReduceMotionPreferred()
      ? { opacity: 1, transition: { duration: 0.12 } }
      : {
          opacity: 1,
          filter: 'blur(0px)',
          scale: 1,
          transition: {
            opacity: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
            filter: { duration: 0.34, ease: liquidMorphEase },
            scale: { duration: 0.36, ease: liquidMorphEase },
            delayChildren: 0.04,
            staggerChildren: 0.028,
            staggerDirection: -1,
          },
        },
  gone: () =>
    isReduceMotionPreferred()
      ? { opacity: 0, transition: { duration: 0.1 } }
      : {
          opacity: 0,
          filter: 'blur(8px)',
          scale: 0.96,
          transition: {
            opacity: { duration: 0.15, ease: [0.4, 0, 1, 1] },
            filter: { duration: 0.16, ease: [0.4, 0, 1, 1] },
            staggerChildren: 0.014,
            staggerDirection: 1,
          },
        },
};

export const morphStaggerRisingProps = {
  ...morphStaggerProps,
  variants: morphStaggerParentRising,
} as const;

/**
 * List rows: entry stays on the CSS `.cedar-flow-in` stagger; removal fades
 * cleanly while siblings glide smoothly into the gap.
 */
export const morphListItemMotion = {
  layout: 'position',
  exit: {
    opacity: 0,
    scale: 0.96,
    transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] },
  },
  transition: { layout: { duration: 0.38, ease: liquidMorphEase } },
} as const;

/**
 * Shared-axis horizontal slide transition (420ms emphasized liquid curve, 28px
 * travel with smooth crossfade) for stepping calendar months, weeks, or views.
 */
export const sharedAxisSlideVariants: Variants = {
  enter: (direction: number) =>
    isReduceMotionPreferred()
      ? { opacity: 0 }
      : {
          opacity: 0,
          x: direction * 28,
          filter: 'blur(4px)',
        },
  center: () =>
    isReduceMotionPreferred()
      ? { opacity: 1, transition: { duration: 0.14 } }
      : {
          opacity: 1,
          x: 0,
          filter: 'blur(0px)',
          transition: {
            duration: 0.42,
            ease: liquidMorphEase,
            opacity: { duration: 0.22, delay: 0.03, ease: [0.22, 1, 0.36, 1] },
            filter: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
          },
        },
  exit: (direction: number) =>
    isReduceMotionPreferred()
      ? { opacity: 0, transition: { duration: 0.1 } }
      : {
          opacity: 0,
          x: direction * -28,
          filter: 'blur(4px)',
          transition: {
            duration: 0.18,
            ease: [0.4, 0, 1, 1],
          },
        },
};

/**
 * Shared-axis depth zoom transition for drilling between calendar scales
 * (`days` ↔ `months` ↔ `years`). `direction > 0` zooms out, `< 0` zooms in.
 */
export const sharedAxisZoomVariants: Variants = {
  enter: (direction: number) =>
    isReduceMotionPreferred()
      ? { opacity: 0 }
      : {
          opacity: 0,
          scale: direction >= 0 ? 0.93 : 1.06,
          filter: 'blur(5px)',
        },
  center: () =>
    isReduceMotionPreferred()
      ? { opacity: 1, transition: { duration: 0.14 } }
      : {
          opacity: 1,
          scale: 1,
          filter: 'blur(0px)',
          transition: {
            duration: 0.36,
            ease: liquidMorphEase,
            opacity: { duration: 0.2, ease: [0.22, 1, 0.36, 1] },
          },
        },
  exit: (direction: number) =>
    isReduceMotionPreferred()
      ? { opacity: 0, transition: { duration: 0.1 } }
      : {
          opacity: 0,
          scale: direction >= 0 ? 1.05 : 0.94,
          filter: 'blur(4px)',
          transition: {
            duration: 0.16,
            ease: [0.4, 0, 1, 1],
          },
        },
};

interface ToggleTriggerProps {
  readonly onClick?: (event: MouseEvent<HTMLElement>) => void;
  readonly 'aria-expanded'?: boolean;
  readonly 'aria-haspopup'?: 'menu' | 'dialog';
}

/** Wires a trigger element to toggle a MorphLayer, keeping its own onClick and adding ARIA state. */
export function withToggleTrigger(
  trigger: ReactNode,
  open: boolean,
  onOpenChange: (open: boolean) => void,
  popupKind: 'menu' | 'dialog',
): ReactNode {
  if (!isValidElement<ToggleTriggerProps>(trigger)) {
    return trigger;
  }
  const element = trigger as ReactElement<ToggleTriggerProps>;
  return cloneElement(element, {
    'aria-expanded': open,
    'aria-haspopup': popupKind,
    onClick: (event: MouseEvent<HTMLElement>) => {
      element.props.onClick?.(event);
      if (!event.defaultPrevented) {
        onOpenChange(!open);
      }
    },
  });
}
