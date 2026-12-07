import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { Check } from 'lucide-react';
import type { ComponentPropsWithoutRef, HTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from '../../lib/cn';
import './DropdownMenu.css';

export type DropdownMenuProps = ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Root>;

export const DropdownMenu = DropdownMenuPrimitive.Root;
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
export const DropdownMenuGroup = DropdownMenuPrimitive.Group;
export const DropdownMenuPortal = DropdownMenuPrimitive.Portal;

export type DropdownMenuContentVariant = 'default' | 'glass-inverted';

export interface DropdownMenuContentProps
  extends ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content> {
  variant?: DropdownMenuContentVariant;
  container?: HTMLElement | null;
  ref?: Ref<HTMLDivElement>;
}

export function DropdownMenuContent({
  className,
  variant = 'default',
  sideOffset = 6,
  collisionPadding = 12,
  container,
  ref,
  ...props
}: DropdownMenuContentProps) {
  return (
    <DropdownMenuPrimitive.Portal container={container}>
      <DropdownMenuPrimitive.Content
        ref={ref}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        data-variant={variant}
        className={cn(
          'cedar-dropdown-content',
          variant === 'glass-inverted' && 'cedar-dropdown-content--glass-inverted',
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  );
}

export type DropdownMenuItemVariant = 'default' | 'destructive';

export interface DropdownMenuItemProps
  extends ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> {
  variant?: DropdownMenuItemVariant;
  selected?: boolean;
  icon?: ReactNode;
  shortcut?: string;
  ref?: Ref<HTMLDivElement>;
}

export function DropdownMenuItem({
  className,
  variant = 'default',
  selected = false,
  icon,
  shortcut,
  children,
  ref,
  ...props
}: DropdownMenuItemProps) {
  return (
    <DropdownMenuPrimitive.Item
      ref={ref}
      data-variant={variant}
      data-selected={selected ? 'true' : undefined}
      className={cn(
        'cedar-dropdown-item',
        variant === 'destructive' && 'cedar-dropdown-item--destructive',
        className,
      )}
      {...props}
    >
      {icon ? (
        <span className="cedar-dropdown-item__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="cedar-dropdown-item__label">{children}</span>
      {shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null}
    </DropdownMenuPrimitive.Item>
  );
}

export interface DropdownMenuCheckboxItemProps
  extends ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.CheckboxItem> {
  shortcut?: string;
  ref?: Ref<HTMLDivElement>;
}

export function DropdownMenuCheckboxItem({
  className,
  children,
  shortcut,
  checked,
  ref,
  ...props
}: DropdownMenuCheckboxItemProps) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      ref={ref}
      checked={checked}
      className={cn('cedar-dropdown-item', className)}
      {...props}
    >
      <span className="cedar-dropdown-item__indicator" aria-hidden="true">
        <DropdownMenuPrimitive.ItemIndicator>
          <Check size={16} strokeWidth={1.5} />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      <span className="cedar-dropdown-item__label">{children}</span>
      {shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

export interface DropdownMenuLabelProps
  extends ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label> {
  ref?: Ref<HTMLDivElement>;
}

export function DropdownMenuLabel({ className, ref, ...props }: DropdownMenuLabelProps) {
  return (
    <DropdownMenuPrimitive.Label
      ref={ref}
      className={cn('cedar-dropdown-label', className)}
      {...props}
    />
  );
}

export interface DropdownMenuSeparatorProps
  extends ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Separator> {
  ref?: Ref<HTMLDivElement>;
}

export function DropdownMenuSeparator({ className, ref, ...props }: DropdownMenuSeparatorProps) {
  return (
    <DropdownMenuPrimitive.Separator
      ref={ref}
      className={cn('cedar-dropdown-separator', className)}
      {...props}
    />
  );
}

export interface DropdownMenuShortcutProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
}

export function DropdownMenuShortcut({ className, ref, ...props }: DropdownMenuShortcutProps) {
  return <span ref={ref} className={cn('cedar-dropdown-shortcut', className)} {...props} />;
}
