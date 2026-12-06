import {
  type ChangeEvent,
  type ComponentPropsWithRef,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/cn';
import './Checkbox.css';

export interface CheckboxProps
  extends Omit<
    ComponentPropsWithRef<'input'>,
    'type' | 'checked' | 'defaultChecked' | 'size' | 'onChange'
  > {
  checked?: boolean;
  defaultChecked?: boolean;
  indeterminate?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
  label?: ReactNode;
  description?: ReactNode;
  strikethroughOnChecked?: boolean;
  inputClassName?: string;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') {
    ref(value);
  } else if (ref !== undefined && ref !== null) {
    ref.current = value;
  }
}

export function Checkbox({
  id,
  checked,
  defaultChecked = false,
  indeterminate = false,
  onCheckedChange,
  onChange,
  label,
  description,
  strikethroughOnChecked = false,
  disabled = false,
  className,
  inputClassName,
  ref,
  'aria-describedby': ariaDescribedBy,
  ...rest
}: CheckboxProps) {
  const generatedId = useId();
  const checkboxId = id ?? generatedId;
  const descriptionId = `${checkboxId}-description`;

  const isControlled = checked !== undefined;
  const [uncontrolledChecked, setUncontrolledChecked] = useState(defaultChecked);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const checkPathRef = useRef<SVGPathElement | null>(null);
  const dashPathRef = useRef<SVGPathElement | null>(null);

  const isChecked = isControlled ? checked : uncontrolledChecked;
  const visualState = indeterminate ? 'indeterminate' : isChecked ? 'checked' : 'unchecked';
  const isStrikethroughActive = strikethroughOnChecked && isChecked && !indeterminate;
  const hasLabelContent = Boolean(label || description);

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  useEffect(() => {
    const checkPath = checkPathRef.current;
    if (checkPath && typeof checkPath.getTotalLength === 'function') {
      const length = Math.ceil(checkPath.getTotalLength()) + 1;
      checkPath.style.setProperty('--cedar-check-len', String(length));
    }

    const dashPath = dashPathRef.current;
    if (dashPath && typeof dashPath.getTotalLength === 'function') {
      const length = Math.ceil(dashPath.getTotalLength()) + 1;
      dashPath.style.setProperty('--cedar-dash-len', String(length));
    }
  }, []);

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextChecked = event.currentTarget.checked;
    if (!isControlled) {
      setUncontrolledChecked(nextChecked);
    }
    onCheckedChange?.(nextChecked);
    onChange?.(event);
  };

  const describedByIds = [ariaDescribedBy, description ? descriptionId : undefined].filter(
    (part): part is string => Boolean(part),
  );

  return (
    <label
      htmlFor={checkboxId}
      className={cn('cedar-checkbox', className)}
      data-state={visualState}
      data-disabled={disabled ? 'true' : undefined}
      data-has-label={hasLabelContent ? 'true' : 'false'}
      data-strikethrough-active={isStrikethroughActive ? 'true' : undefined}
    >
      <input
        {...rest}
        ref={(node) => {
          inputRef.current = node;
          assignRef(ref, node);
        }}
        id={checkboxId}
        type="checkbox"
        className={cn('cedar-checkbox-input', inputClassName)}
        checked={isControlled ? checked : undefined}
        defaultChecked={isControlled ? undefined : defaultChecked}
        disabled={disabled}
        onChange={handleChange}
        aria-checked={indeterminate ? 'mixed' : undefined}
        aria-describedby={describedByIds.length > 0 ? describedByIds.join(' ') : undefined}
      />

      <span className="cedar-checkbox-box" data-state={visualState} aria-hidden="true">
        <svg
          className="cedar-checkbox-svg"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
          focusable="false"
        >
          <path
            ref={checkPathRef}
            d="M2.2 6.3L4.9 9L9.8 3.2"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="cedar-check-draw cedar-checkbox-mark"
          />
          <path
            ref={dashPathRef}
            d="M2.75 6H9.25"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            className="cedar-checkbox-dash"
          />
        </svg>
      </span>

      {hasLabelContent ? (
        <span className="cedar-checkbox-content">
          {label ? (
            <span
              className="cedar-checkbox-label"
              data-strikethrough={isStrikethroughActive ? 'true' : undefined}
            >
              {label}
            </span>
          ) : null}
          {description ? (
            <span id={descriptionId} className="cedar-checkbox-description">
              {description}
            </span>
          ) : null}
        </span>
      ) : null}
    </label>
  );
}

Checkbox.displayName = 'Checkbox';
