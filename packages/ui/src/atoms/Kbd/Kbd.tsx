import type { ComponentPropsWithRef, ReactNode } from 'react';
import { Fragment } from 'react';
import { cn } from '../../lib/cn';
import './Kbd.css';

export type KbdSize = 'sm' | 'md';

export interface KbdProps extends ComponentPropsWithRef<'kbd'> {
  keys?: readonly string[];
  size?: KbdSize;
  separator?: ReactNode;
}

export function Kbd({ keys, size = 'md', separator, className, children, ref, ...rest }: KbdProps) {
  if (keys !== undefined) {
    const cleaned = keys.filter((key) => key.length > 0);
    if (cleaned.length === 0) {
      return null;
    }

    if (cleaned.length === 1) {
      return (
        <kbd
          ref={ref}
          translate="no"
          data-size={size}
          className={cn('cedar-kbd', `cedar-kbd--${size}`, className)}
          {...rest}
        >
          {cleaned[0]}
        </kbd>
      );
    }

    const counts = new Map<string, number>();
    const entries = cleaned.map((label) => {
      const nextCount = (counts.get(label) ?? 0) + 1;
      counts.set(label, nextCount);
      return { id: `${label}#${nextCount}`, label };
    });

    return (
      <kbd
        ref={ref}
        translate="no"
        data-size={size}
        className={cn('cedar-kbd-chord', className)}
        {...rest}
      >
        {entries.map((entry, idx) => (
          <Fragment key={entry.id}>
            {idx > 0 && separator !== undefined ? (
              <span className="cedar-kbd-separator" aria-hidden="true">
                {separator}
              </span>
            ) : null}
            <kbd className={cn('cedar-kbd', `cedar-kbd--${size}`)}>{entry.label}</kbd>
          </Fragment>
        ))}
      </kbd>
    );
  }

  if (children === undefined || children === null || children === '') {
    return null;
  }

  return (
    <kbd
      ref={ref}
      translate="no"
      data-size={size}
      className={cn('cedar-kbd', `cedar-kbd--${size}`, className)}
      {...rest}
    >
      {children}
    </kbd>
  );
}
