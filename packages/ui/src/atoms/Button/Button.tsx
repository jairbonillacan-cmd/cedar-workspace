import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cn } from '../../lib/cn';
import './Button.css';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'accent';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'children'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  pill?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  fullWidth?: boolean;
  children?: ReactNode;
}

export function Button({
  variant = 'primary',
  size = 'md',
  pill = false,
  loading = false,
  loadingLabel,
  leftIcon,
  rightIcon,
  fullWidth = false,
  disabled = false,
  type = 'button',
  className,
  children,
  ref,
  ...rest
}: ButtonProps) {
  const isDisabled = disabled || loading;

  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      data-loading={loading ? 'true' : undefined}
      data-variant={variant}
      data-size={size}
      data-pill={pill ? 'true' : undefined}
      className={cn(
        'cedar-button',
        `cedar-button--${variant}`,
        `cedar-button--${size}`,
        pill && 'cedar-button--pill',
        fullWidth && 'cedar-button--full',
        className,
      )}
      {...rest}
    >
      <span className="cedar-button__content">
        {leftIcon ? (
          <span className="cedar-button__icon" aria-hidden="true">
            {leftIcon}
          </span>
        ) : null}
        {children}
        {rightIcon ? (
          <span className="cedar-button__icon" aria-hidden="true">
            {rightIcon}
          </span>
        ) : null}
      </span>
      {loading ? (
        <span className="cedar-button__loader" aria-hidden="true">
          <svg
            className="cedar-button__spinner"
            viewBox="0 0 16 16"
            fill="none"
            focusable="false"
            aria-hidden="true"
          >
            <circle
              className="cedar-button__spinner-track"
              cx="8"
              cy="8"
              r="6"
              stroke="currentColor"
              strokeWidth="1.75"
            />
            <path
              d="M14 8a6 6 0 0 0-6-6"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
            />
          </svg>
        </span>
      ) : null}
      {loading && loadingLabel ? <span className="sr-only">{loadingLabel}</span> : null}
    </button>
  );
}
