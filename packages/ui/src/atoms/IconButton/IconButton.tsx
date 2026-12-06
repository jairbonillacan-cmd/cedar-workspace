import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cn } from '../../lib/cn';
import './IconButton.css';

export type IconButtonVariant = 'ghost' | 'secondary' | 'danger';
export type IconButtonSize = 'sm' | 'md' | 'lg';

export interface IconButtonProps
  extends Omit<ComponentPropsWithRef<'button'>, 'aria-label' | 'children'> {
  'aria-label': string;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  loading?: boolean;
  icon?: ReactNode;
  children?: ReactNode;
}

export function IconButton({
  'aria-label': ariaLabel,
  variant = 'ghost',
  size = 'md',
  loading = false,
  disabled = false,
  type = 'button',
  icon,
  children,
  className,
  ref,
  ...rest
}: IconButtonProps) {
  const isDisabled = disabled || loading;

  return (
    <button
      ref={ref}
      type={type}
      aria-label={ariaLabel}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      data-loading={loading ? 'true' : undefined}
      data-variant={variant}
      data-size={size}
      className={cn(
        'cedar-icon-button',
        `cedar-icon-button--${variant}`,
        `cedar-icon-button--${size}`,
        className,
      )}
      {...rest}
    >
      <span className="cedar-icon-button__icon" aria-hidden="true">
        {icon ?? children}
      </span>
      {loading ? (
        <span className="cedar-icon-button__loader" aria-hidden="true">
          <svg
            className="cedar-icon-button__spinner"
            viewBox="0 0 16 16"
            fill="none"
            focusable="false"
            aria-hidden="true"
          >
            <circle
              className="cedar-icon-button__spinner-track"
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
    </button>
  );
}
