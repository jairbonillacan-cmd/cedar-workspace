import { motion, useReducedMotion } from 'motion/react';
import { type HTMLAttributes, type KeyboardEvent, type ReactNode, useId, useRef } from 'react';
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

const SPRING_TRANSITION = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 30,
  mass: 0.9,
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
  const prefersReducedMotion = useReducedMotion();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const pillLayoutId = layoutId ?? `cedar-segmented-pill-${generatedId}`;
  const pillTransition = prefersReducedMotion ? INSTANT_TRANSITION : SPRING_TRANSITION;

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
