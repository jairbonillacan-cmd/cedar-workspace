import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ComponentPropsWithoutRef, HTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from '../../lib/cn';
import { resolveDefaultUiLocale } from '../../utils/default-locale';
import './ModalDialog.css';

export type ModalDialogSize = 'sm' | 'md' | 'lg';

export const ModalDialogRoot = DialogPrimitive.Root;
export const ModalDialogTrigger = DialogPrimitive.Trigger;
export const ModalDialogPortal = DialogPrimitive.Portal;
export const ModalDialogClose = DialogPrimitive.Close;

export interface ModalDialogOverlayProps
  extends ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay> {
  ref?: Ref<HTMLDivElement>;
}

export function ModalDialogOverlay({ className, ref, ...props }: ModalDialogOverlayProps) {
  return (
    <DialogPrimitive.Overlay
      ref={ref}
      className={cn('cedar-overlay-fade', 'cedar-modal-overlay', className)}
      {...props}
    />
  );
}

export interface ModalDialogContentProps
  extends ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  size?: ModalDialogSize;
  container?: HTMLElement | null;
  dismissible?: boolean;
  ref?: Ref<HTMLDivElement>;
}

export function ModalDialogContent({
  className,
  size = 'md',
  container,
  dismissible = true,
  onEscapeKeyDown,
  onPointerDownOutside,
  onInteractOutside,
  children,
  ref,
  ...props
}: ModalDialogContentProps) {
  return (
    <DialogPrimitive.Portal container={container}>
      <ModalDialogOverlay />
      <DialogPrimitive.Content
        ref={ref}
        data-size={size}
        className={cn('cedar-modal-content', `cedar-modal-content--${size}`, className)}
        onEscapeKeyDown={(event) => {
          if (!dismissible) {
            event.preventDefault();
          }
          onEscapeKeyDown?.(event);
        }}
        onPointerDownOutside={(event) => {
          if (!dismissible) {
            event.preventDefault();
          }
          onPointerDownOutside?.(event);
        }}
        onInteractOutside={(event) => {
          if (!dismissible) {
            event.preventDefault();
          }
          onInteractOutside?.(event);
        }}
        {...props}
      >
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export interface ModalDialogHeaderProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
}

export function ModalDialogHeader({ className, ref, ...props }: ModalDialogHeaderProps) {
  return <div ref={ref} className={cn('cedar-modal-header', className)} {...props} />;
}

export interface ModalDialogTitleProps
  extends ComponentPropsWithoutRef<typeof DialogPrimitive.Title> {
  ref?: Ref<HTMLHeadingElement>;
}

export function ModalDialogTitle({ className, ref, ...props }: ModalDialogTitleProps) {
  return (
    <DialogPrimitive.Title ref={ref} className={cn('cedar-modal-title', className)} {...props} />
  );
}

export interface ModalDialogDescriptionProps
  extends ComponentPropsWithoutRef<typeof DialogPrimitive.Description> {
  ref?: Ref<HTMLParagraphElement>;
}

export function ModalDialogDescription({ className, ref, ...props }: ModalDialogDescriptionProps) {
  return (
    <DialogPrimitive.Description
      ref={ref}
      className={cn('cedar-modal-description', className)}
      {...props}
    />
  );
}

export interface ModalDialogBodyProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
}

export function ModalDialogBody({ className, ref, ...props }: ModalDialogBodyProps) {
  return <div ref={ref} className={cn('cedar-modal-body', className)} {...props} />;
}

export interface ModalDialogFooterProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
}

export function ModalDialogFooter({ className, ref, ...props }: ModalDialogFooterProps) {
  return <div ref={ref} className={cn('cedar-modal-footer', className)} {...props} />;
}

export interface ModalDialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  size?: ModalDialogSize;
  footer?: ReactNode;
  children?: ReactNode;
  hideCloseButton?: boolean;
  closeLabel?: string;
  dismissible?: boolean;
  container?: HTMLElement | null;
  className?: string;
}

export function ModalDialog({
  open,
  defaultOpen,
  onOpenChange,
  trigger,
  title,
  description,
  size = 'md',
  footer,
  children,
  hideCloseButton = false,
  closeLabel,
  dismissible = true,
  container,
  className,
}: ModalDialogProps) {
  const resolvedCloseLabel = closeLabel ?? (resolveDefaultUiLocale() === 'en' ? 'Close' : 'Cerrar');

  return (
    <DialogPrimitive.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      {trigger ? <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger> : null}
      <ModalDialogContent
        size={size}
        container={container}
        dismissible={dismissible}
        className={className}
        {...(description ? {} : { 'aria-describedby': undefined })}
      >
        <ModalDialogHeader>
          <div className="cedar-modal-heading-group">
            <ModalDialogTitle>{title}</ModalDialogTitle>
            {description ? <ModalDialogDescription>{description}</ModalDialogDescription> : null}
          </div>
          {!hideCloseButton ? (
            <DialogPrimitive.Close asChild>
              <button type="button" className="cedar-modal-close" aria-label={resolvedCloseLabel}>
                <X size={18} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </DialogPrimitive.Close>
          ) : null}
        </ModalDialogHeader>

        {children !== undefined ? <ModalDialogBody>{children}</ModalDialogBody> : null}
        {footer !== undefined ? <ModalDialogFooter>{footer}</ModalDialogFooter> : null}
      </ModalDialogContent>
    </DialogPrimitive.Root>
  );
}
