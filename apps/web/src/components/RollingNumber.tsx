import { AnimatePresence, useReducedMotionConfig } from 'motion/react';
import * as m from 'motion/react-m';
import { type ReactNode, useState } from 'react';
import './RollingNumber.css';

export interface RollingNumberProps {
  readonly value: number;
  readonly formatted?: string;
  readonly className?: string;
  readonly 'aria-label'?: string;
}

/**
 * Vertically rolling numeric counter with subtle directional blur
 * (rolls upward when increasing, downward when decreasing).
 * Tracks previous value in state rather than a render-mutated ref so
 * React StrictMode double-invocations preserve decrement direction.
 */
export function RollingNumber({
  value,
  formatted,
  className,
  'aria-label': ariaLabel,
}: RollingNumberProps): ReactNode {
  const reduceMotion = useReducedMotionConfig();
  const [tracker, setTracker] = useState<{ prev: number; direction: 1 | -1 }>({
    prev: value,
    direction: 1,
  });

  if (tracker.prev !== value) {
    setTracker({
      prev: value,
      direction: value >= tracker.prev ? 1 : -1,
    });
  }
  const direction = tracker.direction;

  const display = formatted ?? String(value);

  if (reduceMotion) {
    return (
      <span
        className={
          className
            ? `cedar-rolling-num cedar-tabular ${className}`
            : 'cedar-rolling-num cedar-tabular'
        }
        aria-label={ariaLabel}
      >
        {display}
      </span>
    );
  }

  return (
    <span
      className={
        className
          ? `cedar-rolling-num cedar-tabular ${className}`
          : 'cedar-rolling-num cedar-tabular'
      }
      aria-label={ariaLabel}
    >
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        <m.span
          key={display}
          custom={direction}
          className="cedar-rolling-num__digit"
          initial={{ y: direction * 10, opacity: 0, filter: 'blur(4px)' }}
          animate={{ y: 0, opacity: 1, filter: 'blur(0px)' }}
          exit={{ y: direction * -10, opacity: 0, filter: 'blur(4px)' }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
        >
          {display}
        </m.span>
      </AnimatePresence>
    </span>
  );
}
