import type { Transition, Variants } from 'motion/react';
import {
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  cloneElement,
  isValidElement,
} from 'react';

/**
 * Shared motion language for surfaces that grow out of the control that
 * opened them (Opciones → menu → Apariencia, task row → inspector, + → dock).
 *
 * Kept apart from morph.tsx so that module only exports components and
 * Vite's React Fast Refresh can hot-swap it.
 */

/** Geometry spring: quick to settle, a whisper of overshoot. */
export const MORPH_SPRING: Transition = {
  type: 'spring',
  stiffness: 520,
  damping: 40,
  mass: 0.9,
};

export const MORPH_SURFACE_TRANSITION: Transition = {
  layout: MORPH_SPRING,
  default: { duration: 0.18, ease: [0.22, 1, 0.36, 1] },
};

/** Selection highlight gliding between options: snappier, slight overshoot. */
export const SELECTION_PILL_TRANSITION: Transition = {
  layout: { type: 'spring', stiffness: 560, damping: 36, mass: 0.7 },
};

/** Hover wash: tracks the pointer tightly, fades quickly at the list edges. */
export const HOVER_HIGHLIGHT_TRANSITION: Transition = {
  layout: { type: 'spring', stiffness: 700, damping: 46, mass: 0.6 },
  opacity: { duration: 0.12 },
};

/** Surface fades while its geometry springs; content is revealed by the stagger below. */
export const morphSurfaceMotion = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0, transition: { duration: 0.16, ease: [0.4, 0, 1, 1] } },
  transition: MORPH_SURFACE_TRANSITION,
} as const;

/**
 * Parent variants: the body comes into focus as one layer while its children
 * cascade in. Blurring a single layer (not every child) keeps the reveal to one
 * offscreen render pass — per-child blur measured ~50 ms first-frame stalls on
 * the Opciones → Apariencia morph.
 */
export const morphStaggerParent: Variants = {
  hidden: { filter: 'blur(12px)', scale: 0.97 },
  shown: {
    filter: 'blur(0px)',
    scale: 1,
    transition: {
      filter: { duration: 0.34, ease: [0.23, 1, 0.32, 1] },
      scale: { duration: 0.34, ease: [0.23, 1, 0.32, 1] },
      delayChildren: 0.05,
      staggerChildren: 0.035,
    },
  },
  gone: {
    filter: 'blur(6px)',
    scale: 0.98,
    transition: {
      filter: { duration: 0.16, ease: [0.4, 0, 1, 1] },
      scale: { duration: 0.16, ease: [0.4, 0, 1, 1] },
      staggerChildren: 0.018,
      staggerDirection: -1,
    },
  },
};

/** Child variants: fade-and-lift cascade (focus comes from the parent's blur). */
export const morphStaggerChild: Variants = {
  hidden: { opacity: 0, y: 6 },
  shown: {
    opacity: 1,
    y: 0,
    transition: { type: 'spring', stiffness: 420, damping: 34, mass: 0.8 },
  },
  gone: {
    opacity: 0,
    y: 4,
    transition: { duration: 0.12, ease: [0.4, 0, 1, 1] },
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
  shown: {
    filter: 'blur(0px)',
    transition: {
      filter: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
      delayChildren: 0.04,
      staggerChildren: 0.03,
      staggerDirection: -1,
    },
  },
  gone: {
    filter: 'blur(4px)',
    transition: {
      filter: { duration: 0.14, ease: [0.4, 0, 1, 1] },
      staggerChildren: 0.018,
      staggerDirection: 1,
    },
  },
};

export const morphStaggerRisingProps = {
  ...morphStaggerProps,
  variants: morphStaggerParentRising,
} as const;

/**
 * List rows: entry stays on the CSS `.cedar-flow-in` stagger; removal blurs the
 * row out while its siblings spring into the gap (wrap the list in
 * <AnimatePresence initial={false}>). `layout="position"` avoids text
 * distortion when a row changes height (subtasks expanding).
 */
export const morphListItemMotion = {
  layout: 'position',
  exit: {
    opacity: 0,
    scale: 0.96,
    filter: 'blur(6px)',
    transition: { duration: 0.18, ease: [0.4, 0, 1, 1] },
  },
  transition: { layout: { type: 'spring', stiffness: 420, damping: 38, mass: 0.9 } },
} as const;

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
