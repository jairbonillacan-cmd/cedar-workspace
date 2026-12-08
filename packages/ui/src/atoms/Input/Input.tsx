import { AlertCircle, X } from 'lucide-react';
import {
  type AnimationEvent,
  type ChangeEvent,
  type ComponentPropsWithRef,
  type MouseEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/cn';
import { resolveDefaultUiLocale } from '../../utils/default-locale';
import './Input.css';

export type InputSize = 'sm' | 'md' | 'lg';
export type InputVariant = 'default' | 'floating';

export interface InputProps extends Omit<ComponentPropsWithRef<'input'>, 'size'> {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  errorShakeKey?: number;
  leftElement?: ReactNode;
  rightElement?: ReactNode;
  clearable?: boolean;
  onClear?: () => void;
  clearLabel?: string;
  size?: InputSize;
  variant?: InputVariant;
  inputClassName?: string;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') {
    ref(value);
  } else if (ref !== undefined && ref !== null) {
    ref.current = value;
  }
}

function normalizeValue(value: ComponentPropsWithRef<'input'>['value']): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (Array.isArray(value)) {
    return value.join(',');
  }
  return String(value);
}

export function Input({
  id,
  label,
  hint,
  error,
  errorShakeKey,
  leftElement,
  rightElement,
  clearable = false,
  onClear,
  clearLabel,
  size = 'md',
  variant = 'default',
  className,
  inputClassName,
  disabled = false,
  readOnly = false,
  required = false,
  value,
  defaultValue,
  onChange,
  ref,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  ...rest
}: InputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;

  const isControlled = value !== undefined;
  const [uncontrolledValue, setUncontrolledValue] = useState<string>(() =>
    normalizeValue(defaultValue),
  );
  const [isShaking, setIsShaking] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const controlRef = useRef<HTMLDivElement | null>(null);
  const hasMountedRef = useRef(false);
  const prevHasErrorRef = useRef(false);
  const prevShakeKeyRef = useRef<number | undefined>(errorShakeKey);

  const hasError = Boolean(error);
  const currentValue = isControlled ? normalizeValue(value) : uncontrolledValue;
  const showClear = clearable && !disabled && !readOnly && currentValue.length > 0;

  useEffect(() => {
    const errorAppeared = hasError && !prevHasErrorRef.current;
    const shakeKeyChanged =
      errorShakeKey !== undefined &&
      prevShakeKeyRef.current !== undefined &&
      errorShakeKey !== prevShakeKeyRef.current;
    const initialPositiveKey =
      !hasMountedRef.current && errorShakeKey !== undefined && errorShakeKey > 0;

    hasMountedRef.current = true;
    prevHasErrorRef.current = hasError;
    prevShakeKeyRef.current = errorShakeKey;

    if (errorAppeared || shakeKeyChanged || initialPositiveKey) {
      const controlEl = controlRef.current;
      if (controlEl) {
        controlEl.classList.remove('cedar-shake');
        void controlEl.offsetWidth;
        controlEl.classList.add('cedar-shake');
      }
      setIsShaking(true);
    } else if (!hasError) {
      setIsShaking(false);
    }
  }, [hasError, errorShakeKey]);

  const handleControlAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) {
      setIsShaking(false);
    }
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (!isControlled) {
      setUncontrolledValue(event.currentTarget.value);
    }
    onChange?.(event);
  };

  const handleClearMouseDown = (event: MouseEvent<HTMLButtonElement>) => {
    if (document.activeElement === inputRef.current) {
      event.preventDefault();
    }
  };

  const handleClearClick = () => {
    const inputEl = inputRef.current;

    if (!isControlled) {
      setUncontrolledValue('');
    }

    if (inputEl && (!isControlled || (onChange !== undefined && onClear === undefined))) {
      const nativeValueSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set;
      if (nativeValueSetter) {
        nativeValueSetter.call(inputEl, '');
      } else {
        inputEl.value = '';
      }
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    }

    onClear?.();
    inputEl?.focus({ preventScroll: true });
  };

  const describedByIds = [
    ariaDescribedBy,
    hasError ? errorId : undefined,
    hint ? hintId : undefined,
  ].filter((part): part is string => Boolean(part));

  const resolvedAriaInvalid = ariaInvalid ?? hasError;
  const resolvedClearLabel =
    clearLabel ?? (resolveDefaultUiLocale() === 'en' ? 'Clear field' : 'Limpiar campo');
  const isFloating = variant === 'floating';
  const hasLabel = Boolean(label);

  const nativeInput = (
    <input
      {...rest}
      ref={(node) => {
        inputRef.current = node;
        assignRef(ref, node);
      }}
      id={inputId}
      className={cn('cedar-input-native', inputClassName)}
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      value={isControlled ? value : undefined}
      defaultValue={isControlled ? undefined : defaultValue}
      onChange={handleChange}
      aria-invalid={resolvedAriaInvalid}
      aria-describedby={describedByIds.length > 0 ? describedByIds.join(' ') : undefined}
    />
  );

  return (
    <div
      className={cn('cedar-input-field', isFloating && 'cedar-input-field--floating', className)}
      data-size={size}
      data-variant={variant}
      data-has-label={hasLabel ? 'true' : 'false'}
      data-disabled={disabled ? 'true' : undefined}
      data-invalid={hasError ? 'true' : undefined}
      data-clearable={clearable ? 'true' : undefined}
    >
      {!isFloating && label ? (
        <label className="cedar-input-label" htmlFor={inputId}>
          <span>{label}</span>
          {required ? (
            <span className="cedar-input-required" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      ) : null}

      <div
        ref={controlRef}
        className={cn(
          'cedar-input-control',
          isFloating && 'cedar-input-control--floating',
          isShaking && 'cedar-shake',
        )}
        data-variant={variant}
        data-invalid={hasError ? 'true' : undefined}
        data-disabled={disabled ? 'true' : undefined}
        onAnimationEnd={handleControlAnimationEnd}
      >
        {leftElement ? (
          <span className="cedar-input-slot" aria-hidden="true">
            {leftElement}
          </span>
        ) : null}

        {isFloating ? (
          <div className="cedar-input-floating-stack">
            {label ? (
              <label className="cedar-input-label cedar-input-label--floating" htmlFor={inputId}>
                <span>{label}</span>
                {required ? (
                  <span className="cedar-input-required" aria-hidden="true">
                    *
                  </span>
                ) : null}
              </label>
            ) : null}
            {nativeInput}
          </div>
        ) : (
          nativeInput
        )}

        {clearable ? (
          <button
            type="button"
            className="cedar-input-clear"
            aria-label={resolvedClearLabel}
            data-visible={showClear ? 'true' : 'false'}
            disabled={!showClear}
            tabIndex={showClear ? 0 : -1}
            onMouseDown={handleClearMouseDown}
            onClick={handleClearClick}
          >
            <X size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        ) : null}

        {rightElement ? <span className="cedar-input-slot">{rightElement}</span> : null}
      </div>

      {hasError ? (
        <p id={errorId} role="alert" className="cedar-input-message cedar-input-error">
          <AlertCircle
            size={14}
            strokeWidth={1.5}
            className="cedar-input-error-icon"
            aria-hidden="true"
          />
          <span>{error}</span>
        </p>
      ) : null}

      {hint ? (
        <p id={hintId} className="cedar-input-message cedar-input-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

Input.displayName = 'Input';
