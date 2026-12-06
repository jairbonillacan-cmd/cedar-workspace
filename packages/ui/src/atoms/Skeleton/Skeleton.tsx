import type { CSSProperties, ComponentPropsWithRef } from 'react';
import { cn } from '../../lib/cn';
import './Skeleton.css';

export type SkeletonVariant = 'text' | 'rect' | 'circle';

export interface SkeletonProps extends Omit<ComponentPropsWithRef<'div'>, 'children'> {
  variant?: SkeletonVariant;
  lines?: number;
  width?: string | number;
  height?: string | number;
  animated?: boolean;
}

function toCssDimension(value: string | number | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return typeof value === 'number' ? `${value}px` : value;
}

export function Skeleton({
  variant = 'text',
  lines = 1,
  width,
  height,
  animated = true,
  'aria-hidden': ariaHidden = true,
  className,
  style,
  ref,
  ...rest
}: SkeletonProps) {
  const safeLines = Math.max(1, Math.floor(lines));
  const resolvedWidth = toCssDimension(width ?? (variant === 'circle' ? height : undefined));
  const resolvedHeight = toCssDimension(height ?? (variant === 'circle' ? width : undefined));

  if (variant === 'text' && safeLines > 1) {
    const lineIds = Array.from({ length: safeLines }, (_, idx) => `skeleton-line-${idx + 1}`);
    const containerStyle: CSSProperties = {
      ...style,
      ...(resolvedWidth !== undefined ? { inlineSize: resolvedWidth } : {}),
    };
    const lineStyle: CSSProperties | undefined =
      resolvedHeight !== undefined ? { blockSize: resolvedHeight } : undefined;

    return (
      <div
        ref={ref}
        aria-hidden={ariaHidden}
        data-variant={variant}
        data-lines={safeLines}
        className={cn('cedar-skeleton-stack', className)}
        style={containerStyle}
        {...rest}
      >
        {lineIds.map((lineId) => (
          <span
            key={lineId}
            className={cn('cedar-skeleton', 'cedar-skeleton--text', animated && 'cedar-shimmer')}
            style={lineStyle}
          />
        ))}
      </div>
    );
  }

  const inlineStyle: CSSProperties = {
    ...style,
    ...(resolvedWidth !== undefined ? { inlineSize: resolvedWidth } : {}),
    ...(resolvedHeight !== undefined ? { blockSize: resolvedHeight } : {}),
  };

  return (
    <div
      ref={ref}
      aria-hidden={ariaHidden}
      data-variant={variant}
      className={cn(
        'cedar-skeleton',
        `cedar-skeleton--${variant}`,
        animated && 'cedar-shimmer',
        className,
      )}
      style={inlineStyle}
      {...rest}
    />
  );
}
