import * as PopoverPrimitive from '@radix-ui/react-popover';
import type { ComponentPropsWithoutRef, HTMLAttributes, Ref } from 'react';
import { cn } from '../../lib/cn';
import './Popover.css';

export type PopoverProps = ComponentPropsWithoutRef<typeof PopoverPrimitive.Root>;

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;
export const PopoverPortal = PopoverPrimitive.Portal;
export const PopoverClose = PopoverPrimitive.Close;

export type PopoverContentWidth = 'auto' | 'sm' | 'md' | 'lg';

export interface PopoverContentProps
  extends ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> {
  width?: PopoverContentWidth;
  compact?: boolean;
  showArrow?: boolean;
  container?: HTMLElement | null;
  ref?: Ref<HTMLDivElement>;
}

export function PopoverContent({
  className,
  align = 'center',
  sideOffset = 8,
  collisionPadding = 12,
  width = 'md',
  compact = false,
  showArrow = false,
  container,
  children,
  ref,
  ...props
}: PopoverContentProps) {
  return (
    <PopoverPrimitive.Portal container={container}>
      <PopoverPrimitive.Content
        ref={ref}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          'cedar-popover-pop',
          'cedar-popover-content',
          `cedar-popover-content--${width}`,
          compact && 'cedar-popover-content--compact',
          className,
        )}
        {...props}
      >
        {children}
        {showArrow ? (
          <PopoverPrimitive.Arrow className="cedar-popover-arrow" width={12} height={6} />
        ) : null}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}

export interface PopoverHeaderProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
}

export function PopoverHeader({ className, ref, ...props }: PopoverHeaderProps) {
  return <div ref={ref} className={cn('cedar-popover-header', className)} {...props} />;
}

export interface PopoverTitleProps extends HTMLAttributes<HTMLHeadingElement> {
  ref?: Ref<HTMLHeadingElement>;
}

export function PopoverTitle({ className, ref, ...props }: PopoverTitleProps) {
  return <h3 ref={ref} className={cn('cedar-popover-title', className)} {...props} />;
}

export interface PopoverDescriptionProps extends HTMLAttributes<HTMLParagraphElement> {
  ref?: Ref<HTMLParagraphElement>;
}

export function PopoverDescription({ className, ref, ...props }: PopoverDescriptionProps) {
  return <p ref={ref} className={cn('cedar-popover-description', className)} {...props} />;
}
