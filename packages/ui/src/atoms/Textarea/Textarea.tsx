import { AlertCircle } from 'lucide-react';
import {
  type AnimationEvent,
  type CSSProperties,
  type ChangeEvent,
  type ComponentPropsWithRef,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/cn';
import './Textarea.css';

export type TextareaVariant = 'default' | 'borderless';

export interface TextareaProps extends ComponentPropsWithRef<'textarea'> {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  errorShakeKey?: number;
  variant?: TextareaVariant;
  autoGrow?: boolean;
  minRows?: number;
  maxRows?: number;
  textareaClassName?: string;
}

interface TextareaCSSVariables extends CSSProperties {
  '--cedar-textarea-min-rows'?: number;
  '--cedar-textarea-max-rows'?: number;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') {
    ref(value);
  } else if (ref !== undefined && ref !== null) {
    ref.current = value;
  }
}

function supportsCssFieldSizing(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('field-sizing', 'content')
  );
}

export function Textarea({
  id,
  label,
  hint,
  error,
  errorShakeKey,
  variant = 'default',
  autoGrow = false,
  minRows,
  maxRows,
  rows,
  className,
  textareaClassName,
  style,
  disabled = false,
  required = false,
  value,
  defaultValue,
  onChange,
  ref,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  ...rest
}: TextareaProps) {
  const generatedId = useId();
  const textareaId = id ?? generatedId;
  const hintId = `${textareaId}-hint`;
  const errorId = `${textareaId}-error`;

  const [isShaking, setIsShaking] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const controlRef = useRef<HTMLDivElement | null>(null);
  const hasMountedRef = useRef(false);
  const prevHasErrorRef = useRef(false);
  const prevShakeKeyRef = useRef<number | undefined>(errorShakeKey);
  const lastLayoutSignatureRef = useRef<string | null>(null);

  const hasError = Boolean(error);
  const effectiveMinRows = minRows ?? rows ?? 3;
  const layoutSignature = `${String(value ?? defaultValue ?? '')}|${effectiveMinRows}|${String(maxRows ?? '')}`;

  const syncAutoGrowHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }

    if (!autoGrow || supportsCssFieldSizing()) {
      el.style.height = '';
      return;
    }

    el.style.height = 'auto';
    if (el.scrollHeight > 0) {
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [autoGrow]);

  useEffect(() => {
    lastLayoutSignatureRef.current = layoutSignature;
    syncAutoGrowHeight();
  }, [layoutSignature, syncAutoGrowHeight]);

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

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    syncAutoGrowHeight();
    onChange?.(event);
  };

  const describedByIds = [
    ariaDescribedBy,
    hasError ? errorId : undefined,
    hint ? hintId : undefined,
  ].filter((part): part is string => Boolean(part));

  const resolvedAriaInvalid = ariaInvalid ?? hasError;

  const fieldVars: TextareaCSSVariables = {
    '--cedar-textarea-min-rows': effectiveMinRows,
    ...(maxRows !== undefined ? { '--cedar-textarea-max-rows': maxRows } : {}),
  };

  return (
    <div
      className={cn('cedar-textarea-field', className)}
      style={fieldVars}
      data-variant={variant}
      data-autogrow={autoGrow ? 'true' : undefined}
      data-has-max-rows={maxRows !== undefined ? 'true' : undefined}
      data-disabled={disabled ? 'true' : undefined}
      data-invalid={hasError ? 'true' : undefined}
    >
      {label ? (
        <label className="cedar-textarea-label" htmlFor={textareaId}>
          <span>{label}</span>
          {required ? (
            <span className="cedar-textarea-required" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      ) : null}

      <div
        ref={controlRef}
        className={cn('cedar-textarea-control', isShaking && 'cedar-shake')}
        data-variant={variant}
        data-invalid={hasError ? 'true' : undefined}
        data-disabled={disabled ? 'true' : undefined}
        onAnimationEnd={handleControlAnimationEnd}
      >
        <textarea
          {...rest}
          ref={(node) => {
            textareaRef.current = node;
            assignRef(ref, node);
          }}
          id={textareaId}
          rows={effectiveMinRows}
          className={cn('cedar-textarea-native', textareaClassName)}
          style={style}
          disabled={disabled}
          required={required}
          value={value}
          defaultValue={defaultValue}
          onChange={handleChange}
          aria-invalid={resolvedAriaInvalid}
          aria-describedby={describedByIds.length > 0 ? describedByIds.join(' ') : undefined}
        />
      </div>

      {hasError ? (
        <p id={errorId} role="alert" className="cedar-textarea-message cedar-textarea-error">
          <AlertCircle
            size={14}
            strokeWidth={1.5}
            className="cedar-textarea-error-icon"
            aria-hidden="true"
          />
          <span>{error}</span>
        </p>
      ) : null}

      {hint ? (
        <p id={hintId} className="cedar-textarea-message cedar-textarea-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

Textarea.displayName = 'Textarea';
