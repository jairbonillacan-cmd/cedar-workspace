import * as SwitchPrimitive from '@radix-ui/react-switch';
import { type ComponentPropsWithRef, type ReactNode, useId } from 'react';
import { cn } from '../../lib/cn';
import './Toggle.css';

export type ToggleAccent = 'neutral' | 'cedar';
export type ToggleLabelPosition = 'start' | 'end';

export interface ToggleProps
  extends Omit<ComponentPropsWithRef<typeof SwitchPrimitive.Root>, 'asChild'> {
  label?: ReactNode;
  description?: ReactNode;
  accent?: ToggleAccent;
  labelPosition?: ToggleLabelPosition;
  switchClassName?: string;
}

export function Toggle({
  id,
  label,
  description,
  accent = 'neutral',
  labelPosition = 'end',
  disabled = false,
  className,
  switchClassName,
  'aria-describedby': ariaDescribedBy,
  ...rest
}: ToggleProps) {
  const generatedId = useId();
  const toggleId = id ?? generatedId;
  const descriptionId = `${toggleId}-description`;

  const hasLabelContent = Boolean(label || description);
  const describedByIds = [ariaDescribedBy, description ? descriptionId : undefined].filter(
    (part): part is string => Boolean(part),
  );

  const labelBlock = hasLabelContent ? (
    <span className="cedar-toggle-content">
      {label ? (
        <label htmlFor={toggleId} className="cedar-toggle-label">
          {label}
        </label>
      ) : null}
      {description ? (
        <span id={descriptionId} className="cedar-toggle-description">
          {description}
        </span>
      ) : null}
    </span>
  ) : null;

  const switchControl = (
    <SwitchPrimitive.Root
      {...rest}
      id={toggleId}
      disabled={disabled}
      data-accent={accent}
      aria-describedby={describedByIds.length > 0 ? describedByIds.join(' ') : undefined}
      className={cn('cedar-toggle-switch', switchClassName)}
    >
      <SwitchPrimitive.Thumb className="cedar-toggle-thumb" />
    </SwitchPrimitive.Root>
  );

  return (
    <div
      className={cn('cedar-toggle', className)}
      data-accent={accent}
      data-label-position={labelPosition}
      data-disabled={disabled ? 'true' : undefined}
    >
      {labelPosition === 'start' ? (
        <>
          {labelBlock}
          {switchControl}
        </>
      ) : (
        <>
          {switchControl}
          {labelBlock}
        </>
      )}
    </div>
  );
}

Toggle.displayName = 'Toggle';
