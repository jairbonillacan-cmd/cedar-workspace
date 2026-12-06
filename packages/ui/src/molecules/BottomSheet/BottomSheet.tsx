import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import {
  type ComponentPropsWithoutRef,
  type HTMLAttributes,
  type PointerEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/cn';
import './BottomSheet.css';

const DISMISS_DISTANCE_PX = 96;
const DISMISS_VELOCITY_PX_PER_MS = 0.35;
const MIN_FLICK_DISTANCE_PX = 24;

export const BottomSheetRoot = DialogPrimitive.Root;
export const BottomSheetTrigger = DialogPrimitive.Trigger;
export const BottomSheetPortal = DialogPrimitive.Portal;
export const BottomSheetClose = DialogPrimitive.Close;

export interface BottomSheetOverlayProps
  extends ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay> {
  ref?: Ref<HTMLDivElement>;
}

export function BottomSheetOverlay({ className, ref, ...props }: BottomSheetOverlayProps) {
  return (
    <DialogPrimitive.Overlay
      ref={ref}
      className={cn('cedar-overlay-fade', 'cedar-sheet-overlay', className)}
      {...props}
    />
  );
}

export interface BottomSheetContentProps
  extends ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  container?: HTMLElement | null;
  dismissible?: boolean;
  showHandle?: boolean;
  onSwipeDismiss?: () => void;
  ref?: Ref<HTMLDivElement>;
}

export function BottomSheetContent({
  className,
  container,
  dismissible = true,
  showHandle = true,
  onSwipeDismiss,
  onEscapeKeyDown,
  onPointerDownOutside,
  onInteractOutside,
  children,
  ref,
  ...props
}: BottomSheetContentProps) {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startY: number;
    startTime: number;
    offsetY: number;
  } | null>(null);
  const [dragMode, setDragMode] = useState<'idle' | 'dragging' | 'snapping'>('idle');

  const setMergedRef = useCallback(
    (node: HTMLDivElement | null) => {
      internalRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref],
  );

  const resetTransform = () => {
    if (internalRef.current) {
      internalRef.current.style.transform = '';
    }
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!dismissible || dragStateRef.current !== null) {
      return;
    }
    const pointerId = event.pointerId ?? 0;
    dragStateRef.current = {
      pointerId,
      startY: event.clientY,
      startTime: Date.now(),
      offsetY: 0,
    };
    setDragMode('dragging');
    event.currentTarget.setPointerCapture?.(pointerId);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    const pointerId = event.pointerId ?? 0;
    if (!drag || drag.pointerId !== pointerId || !internalRef.current) {
      return;
    }
    const rawDelta = event.clientY - drag.startY;
    const dampedOffset =
      rawDelta < 0 ? -Math.min(18, Math.sqrt(Math.abs(rawDelta)) * 2.2) : rawDelta;
    drag.offsetY = dampedOffset;
    internalRef.current.style.transform = `translateY(${dampedOffset}px)`;
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragStateRef.current;
    const pointerId = event.pointerId ?? 0;
    if (!drag || drag.pointerId !== pointerId) {
      return;
    }
    dragStateRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(pointerId)) {
      event.currentTarget.releasePointerCapture(pointerId);
    }

    const elapsed = Math.max(1, Date.now() - drag.startTime);
    const velocity = drag.offsetY / elapsed;
    const shouldDismiss =
      !cancelled &&
      dismissible &&
      (drag.offsetY >= DISMISS_DISTANCE_PX ||
        (drag.offsetY >= MIN_FLICK_DISTANCE_PX && velocity >= DISMISS_VELOCITY_PX_PER_MS));

    if (shouldDismiss && onSwipeDismiss) {
      resetTransform();
      setDragMode('idle');
      onSwipeDismiss();
      return;
    }

    setDragMode('snapping');
    if (internalRef.current) {
      internalRef.current.style.transform = 'translateY(0px)';
    }
  };

  return (
    <DialogPrimitive.Portal container={container}>
      <BottomSheetOverlay />
      <DialogPrimitive.Content
        ref={setMergedRef}
        className={cn(
          'cedar-sheet-slide',
          'cedar-sheet-content',
          dragMode === 'dragging' && 'cedar-sheet-content--dragging',
          dragMode === 'snapping' && 'cedar-sheet-content--snapping',
          className,
        )}
        onTransitionEnd={() => {
          if (dragMode === 'snapping') {
            resetTransform();
            setDragMode('idle');
          }
        }}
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
        {showHandle ? (
          <div
            className="cedar-sheet-handle-zone"
            aria-hidden="true"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(event) => finishDrag(event, false)}
            onPointerCancel={(event) => finishDrag(event, true)}
          >
            <span className="cedar-sheet-handle" />
          </div>
        ) : null}
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export interface BottomSheetHeaderProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
}

export function BottomSheetHeader({ className, ref, ...props }: BottomSheetHeaderProps) {
  return <div ref={ref} className={cn('cedar-sheet-header', className)} {...props} />;
}

export interface BottomSheetTitleProps
  extends ComponentPropsWithoutRef<typeof DialogPrimitive.Title> {
  ref?: Ref<HTMLHeadingElement>;
}

export function BottomSheetTitle({ className, ref, ...props }: BottomSheetTitleProps) {
  return (
    <DialogPrimitive.Title ref={ref} className={cn('cedar-sheet-title', className)} {...props} />
  );
}

export interface BottomSheetDescriptionProps
  extends ComponentPropsWithoutRef<typeof DialogPrimitive.Description> {
  ref?: Ref<HTMLParagraphElement>;
}

export function BottomSheetDescription({ className, ref, ...props }: BottomSheetDescriptionProps) {
  return (
    <DialogPrimitive.Description
      ref={ref}
      className={cn('cedar-sheet-description', className)}
      {...props}
    />
  );
}

export interface BottomSheetBodyProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
}

export function BottomSheetBody({ className, ref, ...props }: BottomSheetBodyProps) {
  return <div ref={ref} className={cn('cedar-sheet-body', className)} {...props} />;
}

export interface BottomSheetFooterProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
}

export function BottomSheetFooter({ className, ref, ...props }: BottomSheetFooterProps) {
  return <div ref={ref} className={cn('cedar-sheet-footer', className)} {...props} />;
}

export interface BottomSheetProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  hideTitle?: boolean;
  footer?: ReactNode;
  children?: ReactNode;
  showCloseButton?: boolean;
  closeLabel?: string;
  showHandle?: boolean;
  dismissible?: boolean;
  container?: HTMLElement | null;
  className?: string;
}

export function BottomSheet({
  open,
  defaultOpen,
  onOpenChange,
  trigger,
  title,
  description,
  hideTitle = false,
  footer,
  children,
  showCloseButton = true,
  closeLabel = 'Cerrar',
  showHandle = true,
  dismissible = true,
  container,
  className,
}: BottomSheetProps) {
  const isControlled = open !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen ?? false);
  const resolvedOpen = isControlled ? open : uncontrolledOpen;

  const handleOpenChange = (nextOpen: boolean) => {
    if (!isControlled) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };

  return (
    <DialogPrimitive.Root open={resolvedOpen} onOpenChange={handleOpenChange}>
      {trigger ? <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger> : null}
      <BottomSheetContent
        container={container}
        dismissible={dismissible}
        showHandle={showHandle}
        onSwipeDismiss={() => handleOpenChange(false)}
        className={className}
        {...(description ? {} : { 'aria-describedby': undefined })}
      >
        {hideTitle ? (
          <BottomSheetTitle className="sr-only">{title}</BottomSheetTitle>
        ) : (
          <BottomSheetHeader>
            <div className="cedar-sheet-heading-group">
              <BottomSheetTitle>{title}</BottomSheetTitle>
              {description ? <BottomSheetDescription>{description}</BottomSheetDescription> : null}
            </div>
            {showCloseButton ? (
              <DialogPrimitive.Close asChild>
                <button type="button" className="cedar-sheet-close" aria-label={closeLabel}>
                  <X size={18} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </DialogPrimitive.Close>
            ) : null}
          </BottomSheetHeader>
        )}

        {children !== undefined ? <BottomSheetBody>{children}</BottomSheetBody> : null}
        {footer !== undefined ? <BottomSheetFooter>{footer}</BottomSheetFooter> : null}
      </BottomSheetContent>
    </DialogPrimitive.Root>
  );
}
