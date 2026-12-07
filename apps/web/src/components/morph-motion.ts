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

/** Surface fades while its geometry springs; content is revealed by the stagger below. */
export const morphSurfaceMotion = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0, transition: { duration: 0.16, ease: [0.4, 0, 1, 1] } },
  transition: MORPH_SURFACE_TRANSITION,
} as const;

/** Parent variants: children cascade in after the surface has mostly grown. */
export const morphStaggerParent: Variants = {
  hidden: {},
  shown: {
    transition: { delayChildren: 0.06, staggerChildren: 0.032 },
  },
  gone: {
    transition: { staggerChildren: 0.018, staggerDirection: -1 },
  },
};

/** Child variants: blur-to-sharp lift. */
export const morphStaggerChild: Variants = {
  hidden: { opacity: 0, y: 6, filter: 'blur(6px)' },
  shown: {
    opacity: 1,
    y: 0,
    filter: 'blur(0px)',
    transition: { type: 'spring', stiffness: 420, damping: 34, mass: 0.8 },
  },
  gone: {
    opacity: 0,
    y: 4,
    filter: 'blur(4px)',
    transition: { duration: 0.12, ease: [0.4, 0, 1, 1] },
  },
};

export const morphStaggerProps = {
  variants: morphStaggerParent,
  initial: 'hidden',
  animate: 'shown',
  exit: 'gone',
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
