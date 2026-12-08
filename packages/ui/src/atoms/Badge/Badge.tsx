import { X } from 'lucide-react';
import type { CSSProperties, ComponentPropsWithRef, MouseEventHandler, ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { resolveDefaultUiLocale } from '../../utils/default-locale';
import './Badge.css';

export type BadgeTone = 'neutral' | 'subtle' | 'accent' | 'success' | 'warning' | 'danger';
export type BadgeSize = 'sm' | 'md';

export interface BadgeProps extends ComponentPropsWithRef<'span'> {
  tone?: BadgeTone;
  size?: BadgeSize;
  dot?: boolean;
  icon?: ReactNode;
  mono?: boolean;
}

export function Badge({
  tone = 'neutral',
  size = 'md',
  dot = false,
  icon,
  mono = false,
  className,
  children,
  ref,
  ...rest
}: BadgeProps) {
  return (
    <span
      ref={ref}
      data-tone={tone}
      data-size={size}
      className={cn(
        'cedar-badge',
        `cedar-badge--${tone}`,
        `cedar-badge--${size}`,
        mono && 'cedar-badge--mono',
        className,
      )}
      {...rest}
    >
      {dot ? <span className="cedar-badge__dot" aria-hidden="true" /> : null}
      {icon ? (
        <span className="cedar-badge__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="cedar-badge__label">{children}</span>
    </span>
  );
}

export type ChipTone = BadgeTone;
export type ChipSize = BadgeSize;

export interface ChipProps {
  id?: string;
  tone?: ChipTone;
  size?: ChipSize;
  active?: boolean;
  dot?: boolean;
  icon?: ReactNode;
  mono?: boolean;
  disabled?: boolean;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  onRemove?: () => void;
  removeLabel?: string;
  className?: string;
  style?: CSSProperties;
  title?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'data-testid'?: string;
  children?: ReactNode;
}

export function Chip({
  id,
  tone = 'neutral',
  size = 'md',
  active,
  dot = false,
  icon,
  mono = false,
  disabled = false,
  onClick,
  onRemove,
  removeLabel,
  className,
  style,
  title,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  'data-testid': dataTestId,
  children,
}: ChipProps) {
  const isSelectable = onClick !== undefined || active !== undefined;
  const defaultLocale = resolveDefaultUiLocale();
  const resolvedRemoveLabel =
    removeLabel ??
    (typeof children === 'string'
      ? defaultLocale === 'en'
        ? `Remove ${children}`
        : `Quitar ${children}`
      : defaultLocale === 'en'
        ? 'Remove tag'
        : 'Quitar etiqueta');

  const baseClasses = cn(
    'cedar-chip',
    `cedar-chip--${tone}`,
    `cedar-chip--${size}`,
    mono && 'cedar-chip--mono',
    disabled && 'cedar-chip--disabled',
    className,
  );

  const leadingVisual = (
    <>
      {dot ? <span className="cedar-badge__dot" aria-hidden="true" /> : null}
      {icon ? (
        <span className="cedar-badge__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
    </>
  );

  if (onRemove) {
    return (
      <span
        id={id}
        style={style}
        title={title}
        data-testid={dataTestId}
        data-tone={tone}
        data-size={size}
        data-active={active ? 'true' : undefined}
        className={cn(baseClasses, 'cedar-chip--removable')}
      >
        {isSelectable ? (
          <button
            type="button"
            className="cedar-chip__trigger"
            disabled={disabled}
            aria-pressed={active}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            aria-describedby={ariaDescribedBy}
            onClick={onClick}
          >
            {leadingVisual}
            <span className="cedar-badge__label">{children}</span>
          </button>
        ) : (
          <>
            {leadingVisual}
            <span className="cedar-badge__label">{children}</span>
          </>
        )}
        <button
          type="button"
          className="cedar-chip__remove"
          disabled={disabled}
          aria-label={resolvedRemoveLabel}
          onClick={onRemove}
        >
          <X size={12} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </span>
    );
  }

  if (isSelectable) {
    return (
      <button
        id={id}
        type="button"
        style={style}
        title={title}
        disabled={disabled}
        aria-pressed={active}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        data-testid={dataTestId}
        data-tone={tone}
        data-size={size}
        data-active={active ? 'true' : undefined}
        className={cn(baseClasses, 'cedar-chip--interactive')}
        onClick={onClick}
      >
        {leadingVisual}
        <span className="cedar-badge__label">{children}</span>
      </button>
    );
  }

  return (
    <span
      id={id}
      style={style}
      title={title}
      data-testid={dataTestId}
      data-tone={tone}
      data-size={size}
      className={baseClasses}
    >
      {leadingVisual}
      <span className="cedar-badge__label">{children}</span>
    </span>
  );
}
