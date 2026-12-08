import { motion, useReducedMotionConfig } from 'motion/react';
import {
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/cn';
import './SegmentedTabs.css';

export interface SegmentedTabOption<T extends string = string> {
  value: T;
  label: string;
  icon?: ReactNode;
  count?: number;
  disabled?: boolean;
  panelId?: string;
}

export type SegmentedTabsSize = 'sm' | 'md';
export type SegmentedTabsOrientation = 'horizontal' | 'vertical';

export interface SegmentedTabsProps<T extends string = string>
  extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  options: readonly SegmentedTabOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  size?: SegmentedTabsSize;
  orientation?: SegmentedTabsOrientation;
  fullWidth?: boolean;
  layoutId?: string;
  idPrefix?: string;
}

/**
 * Evaluates the signature two-segment liquid ease curve:
 * fast elastic launch into a velvety long deceleration tail.
 */
function cubicAt(t: number, p0: number, p1: number, p2: number, p3: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function solveSegment(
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

function liquidTabSlideEase(progress: number): number {
  if (progress <= 0) {
    return 0;
  }
  if (progress >= 1) {
    return 1;
  }
  if (progress < 0.288) {
    return solveSegment(progress, 0, 0.308, 0.107, 0.288, 0, 0.19, 0.633, 0.866);
  }
  return solveSegment(progress, 0.288, 0.382, 0.656, 1, 0.866, 0.987, 1, 1);
}

const LIQUID_TAB_TRANSITION = {
  duration: 0.45,
  ease: liquidTabSlideEase,
};

const INSTANT_TRANSITION = {
  duration: 0,
};

export function SegmentedTabs<T extends string = string>({
  options,
  value,
  onValueChange,
  size = 'md',
  orientation = 'horizontal',
  fullWidth = false,
  layoutId,
  idPrefix,
  className,
  ...rest
}: SegmentedTabsProps<T>) {
  const generatedId = useId();
  const prefersReducedMotion = useReducedMotionConfig();
  const [appReducedMotion, setAppReducedMotion] = useState<boolean>(() =>
    typeof document !== 'undefined'
      ? document.documentElement.dataset.reduceMotion === 'true'
      : false,
  );
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return;
    }
    const root = document.documentElement;
    const sync = () => setAppReducedMotion(root.dataset.reduceMotion === 'true');
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-reduce-motion'] });
    return () => observer.disconnect();
  }, []);

  const pillLayoutId = layoutId ?? `cedar-segmented-pill-${generatedId}`;
  const pillTransition =
    prefersReducedMotion || appReducedMotion ? INSTANT_TRANSITION : LIQUID_TAB_TRANSITION;

  const enabledIndices: number[] = [];
  for (let index = 0; index < options.length; index += 1) {
    if (!options[index]?.disabled) {
      enabledIndices.push(index);
    }
  }

  const activeEnabledIndex = options.findIndex(
    (option) => option.value === value && !option.disabled,
  );
  const fallbackFocusIndex = enabledIndices[0] ?? -1;
  const focusableIndex = activeEnabledIndex >= 0 ? activeEnabledIndex : fallbackFocusIndex;

  const moveFocusAndSelect = (targetIndex: number) => {
    const targetOption = options[targetIndex];
    if (!targetOption || targetOption.disabled) {
      return;
    }
    tabRefs.current[targetIndex]?.focus();
    if (targetOption.value !== value) {
      onValueChange(targetOption.value);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    if (enabledIndices.length === 0) {
      return;
    }

    const currentEnabledPos = enabledIndices.indexOf(currentIndex);
    if (currentEnabledPos === -1) {
      return;
    }

    let nextIndex: number | undefined;
    const nextKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
    const prevKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';

    switch (event.key) {
      case nextKey: {
        nextIndex = enabledIndices[(currentEnabledPos + 1) % enabledIndices.length];
        break;
      }
      case prevKey: {
        nextIndex =
          enabledIndices[(currentEnabledPos - 1 + enabledIndices.length) % enabledIndices.length];
        break;
      }
      case 'Home': {
        nextIndex = enabledIndices[0];
        break;
      }
      case 'End': {
        nextIndex = enabledIndices[enabledIndices.length - 1];
        break;
      }
      default:
        return;
    }

    if (nextIndex !== undefined) {
      event.preventDefault();
      moveFocusAndSelect(nextIndex);
    }
  };

  return (
    <div
      role="tablist"
      aria-orientation={orientation}
      data-orientation={orientation}
      className={cn(
        'cedar-segmented-tabs',
        `cedar-segmented-tabs--${size}`,
        `cedar-segmented-tabs--${orientation}`,
        fullWidth && 'cedar-segmented-tabs--full',
        className,
      )}
      {...rest}
    >
      {options.map((option, index) => {
        const isSelected = option.value === value;
        const tabId = idPrefix ? `${idPrefix}-tab-${option.value}` : undefined;

        return (
          <button
            key={option.value}
            ref={(node) => {
              tabRefs.current[index] = node;
            }}
            id={tabId}
            type="button"
            role="tab"
            aria-selected={isSelected}
            aria-controls={option.panelId}
            disabled={option.disabled}
            tabIndex={index === focusableIndex ? 0 : -1}
            className="cedar-segmented-tabs__tab"
            onClick={() => {
              if (!option.disabled && option.value !== value) {
                onValueChange(option.value);
              }
            }}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {isSelected ? (
              <motion.span
                layoutId={pillLayoutId}
                className="cedar-segmented-tabs__pill"
                transition={pillTransition}
                aria-hidden="true"
              />
            ) : null}
            <span className="cedar-segmented-tabs__content">
              {option.icon ? (
                <span className="cedar-segmented-tabs__icon" aria-hidden="true">
                  {option.icon}
                </span>
              ) : null}
              <span className="cedar-segmented-tabs__label">{option.label}</span>
              {option.count !== undefined ? (
                <span className="cedar-segmented-tabs__count tabular-nums">{option.count}</span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
