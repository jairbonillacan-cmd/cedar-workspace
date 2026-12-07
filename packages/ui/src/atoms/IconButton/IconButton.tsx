import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cn } from '../../lib/cn';
import './IconButton.css';

export type IconButtonVariant = 'ghost' | 'secondary' | 'danger';
export type IconButtonSize = 'sm' | 'md' | 'lg';
export type IconButtonShape = 'squircle' | 'circle';

export interface IconButtonProps
  extends Omit<ComponentPropsWithRef<'button'>, 'aria-label' | 'children'> {
  'aria-label': string;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  shape?: IconButtonShape;
  active?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  children?: ReactNode;
}

export function IconButton({
  'aria-label': ariaLabel,
  variant = 'ghost',
  size = 'md',
  shape = 'squircle',
  active = false,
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
      data-shape={shape}
      data-active={active ? 'true' : undefined}
      className={cn(
        'cedar-icon-button',
        `cedar-icon-button--${variant}`,
        `cedar-icon-button--${size}`,
        `cedar-icon-button--${shape}`,
        active && 'cedar-icon-button--active',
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
