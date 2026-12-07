import { AnimatePresence, motion, useReducedMotionConfig } from 'motion/react';
import { type ReactNode, useRef } from 'react';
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
 */
export function RollingNumber({
  value,
  formatted,
  className,
  'aria-label': ariaLabel,
}: RollingNumberProps): ReactNode {
  const reduceMotion = useReducedMotionConfig();
  const prevValueRef = useRef(value);
  const direction = value >= prevValueRef.current ? 1 : -1;
  prevValueRef.current = value;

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
        <motion.span
          key={display}
          custom={direction}
          className="cedar-rolling-num__digit"
          initial={{ y: direction * 10, opacity: 0, filter: 'blur(4px)' }}
          animate={{ y: 0, opacity: 1, filter: 'blur(0px)' }}
          exit={{ y: direction * -10, opacity: 0, filter: 'blur(4px)' }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
        >
          {display}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
