import { Check } from 'lucide-react';
import type { ComponentPropsWithRef } from 'react';
import { cn } from '../../lib/cn';
import './ThinkingStatus.css';

export type ThinkingState = 'idle' | 'thinking' | 'reconciling' | 'done';

export interface ThinkingStatusProps extends Omit<ComponentPropsWithRef<'output'>, 'children'> {
  state: ThinkingState;
  label?: string;
  labels?: Partial<Record<ThinkingState, string>>;
}

const DEFAULT_THINKING_LABELS: Record<ThinkingState, string> = {
  idle: '',
  thinking: 'Analizando nota…',
  reconciling: 'Reconciliando cambios…',
  done: 'Propuestas actualizadas',
};

export function ThinkingStatus({
  state,
  label,
  labels,
  className,
  ref,
  ...rest
}: ThinkingStatusProps) {
  const resolvedLabel = label ?? labels?.[state] ?? DEFAULT_THINKING_LABELS[state];
  const isActive = state === 'thinking' || state === 'reconciling';
  const isEmptyIdle = state === 'idle' && resolvedLabel.length === 0;

  return (
    <output
      ref={ref}
      aria-live="polite"
      aria-atomic="true"
      data-state={state}
      className={cn(
        'cedar-thinking',
        `cedar-thinking--${state}`,
        isEmptyIdle && 'cedar-thinking--idle',
        className,
      )}
      {...rest}
    >
      {isActive && resolvedLabel.length > 0 ? (
        <span
          key={`${state}:${resolvedLabel}`}
          className="cedar-thinking__shimmer cedar-shimmer-text"
          data-text={resolvedLabel}
        >
          {resolvedLabel}
        </span>
      ) : null}

      {state === 'done' && resolvedLabel.length > 0 ? (
        <span key={`${state}:${resolvedLabel}`} className="cedar-thinking__done">
          <Check
            size={14}
            strokeWidth={1.5}
            aria-hidden="true"
            className="cedar-thinking__done-icon"
          />
          <span>{resolvedLabel}</span>
        </span>
      ) : null}

      {state === 'idle' && resolvedLabel.length > 0 ? (
        <span className="cedar-thinking__idle-text">{resolvedLabel}</span>
      ) : null}
    </output>
  );
}
