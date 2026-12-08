import {
  type ComponentPropsWithRef,
  type MouseEvent,
  type ReactNode,
  useId,
  useState,
} from 'react';
import { cn } from '../../lib/cn';
import './Toggle.css';

export type ToggleAccent = 'neutral' | 'cedar';
export type ToggleLabelPosition = 'start' | 'end';

export interface ToggleProps
  extends Omit<ComponentPropsWithRef<'button'>, 'type' | 'role' | 'value' | 'defaultChecked'> {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  required?: boolean;
  name?: string;
  value?: string;
  label?: ReactNode;
  description?: ReactNode;
  accent?: ToggleAccent;
  labelPosition?: ToggleLabelPosition;
  switchClassName?: string;
}

export function Toggle({
  id,
  checked,
  defaultChecked = false,
  onCheckedChange,
  onClick,
  required = false,
  name,
  value = 'on',
  label,
  description,
  accent = 'neutral',
  labelPosition = 'end',
  disabled = false,
  className,
  switchClassName,
  ref,
  'aria-describedby': ariaDescribedBy,
  'aria-required': ariaRequired,
  ...rest
}: ToggleProps) {
  const generatedId = useId();
  const toggleId = id ?? generatedId;
  const descriptionId = `${toggleId}-description`;

  const isControlled = checked !== undefined;
  const [uncontrolledChecked, setUncontrolledChecked] = useState<boolean>(defaultChecked);
  const isChecked = isControlled ? checked : uncontrolledChecked;
  const state = isChecked ? 'checked' : 'unchecked';

  const hasLabelContent = Boolean(label || description);
  const describedByIds = [ariaDescribedBy, description ? descriptionId : undefined].filter(
    (part): part is string => Boolean(part),
  );

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (disabled || event.defaultPrevented) {
      return;
    }
    const nextChecked = !isChecked;
    if (!isControlled) {
      setUncontrolledChecked(nextChecked);
    }
    onCheckedChange?.(nextChecked);
  };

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
    <button
      {...rest}
      ref={ref}
      id={toggleId}
      type="button"
      role="switch"
      value={value}
      disabled={disabled}
      aria-checked={isChecked}
      aria-required={ariaRequired ?? (required ? true : undefined)}
      aria-describedby={describedByIds.length > 0 ? describedByIds.join(' ') : undefined}
      data-state={state}
      data-disabled={disabled ? '' : undefined}
      data-accent={accent}
      onClick={handleClick}
      className={cn('cedar-toggle-switch', switchClassName)}
    >
      <span
        className="cedar-toggle-thumb"
        data-state={state}
        data-disabled={disabled ? '' : undefined}
        aria-hidden="true"
      />
    </button>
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
      {name ? (
        <input
          type="checkbox"
          aria-hidden="true"
          tabIndex={-1}
          name={name}
          value={value}
          checked={isChecked}
          required={required}
          disabled={disabled}
          onChange={() => undefined}
          className="cedar-toggle-input"
        />
      ) : null}
    </div>
  );
}

Toggle.displayName = 'Toggle';
