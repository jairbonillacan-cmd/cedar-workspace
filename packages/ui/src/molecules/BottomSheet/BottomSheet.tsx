import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import {
  type ComponentPropsWithoutRef,
  type HTMLAttributes,
  type PointerEvent,
  type ReactNode,
  type Ref,
  type TransitionEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/cn';
import { resolveDefaultUiLocale } from '../../utils/default-locale';
import './BottomSheet.css';

const DISMISS_DISTANCE_PX = 96;
const DISMISS_VELOCITY_PX_PER_MS = 0.35;
const MIN_FLICK_DISTANCE_PX = 24;
const VELOCITY_WINDOW_MS = 60;
const VELOCITY_STALE_MS = 100;
const BODY_DRAG_SLOP_PX = 6;
const DISMISS_TRANSITION_MS = 220;
const SNAP_FALLBACK_MS = 300;
const HEADER_INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [role="button"]';
const BODY_INTERACTIVE_SELECTOR =
  'input, textarea, select, [role="slider"], [contenteditable="true"]';

interface DragSample {
  y: number;
  t: number;
}

interface DragState {
  pointerId: number;
  source: 'handle' | 'header' | 'body';
  bodyEl: HTMLElement | null;
  activated: boolean;
  startX: number;
  startY: number;
  initialOffsetY: number;
  offsetY: number;
  samples: DragSample[];
}

function isReducedMotionActive(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true') {
    return true;
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return true;
  }
  return false;
}

function readCurrentTranslateY(node: HTMLElement | null): number {
  if (!node || typeof window === 'undefined') {
    return 0;
  }
  const transform = window.getComputedStyle(node).transform;
  if (!transform || transform === 'none') {
    return 0;
  }
  const matrix3dMatch = transform.match(/^matrix3d\((.+)\)$/);
  if (matrix3dMatch?.[1]) {
    const parts = matrix3dMatch[1].split(',');
    const ty = Number.parseFloat(parts[13] ?? '0');
    return Number.isFinite(ty) ? ty : 0;
  }
  const matrixMatch = transform.match(/^matrix\((.+)\)$/);
  if (matrixMatch?.[1]) {
    const parts = matrixMatch[1].split(',');
    const ty = Number.parseFloat(parts[5] ?? '0');
    return Number.isFinite(ty) ? ty : 0;
  }
  return 0;
}

function hasScrolledAncestor(target: Element, boundary: HTMLElement): boolean {
  let current: Element | null = target;
  while (current && current !== boundary) {
    if (current instanceof HTMLElement && current.scrollTop > 0) {
      return true;
    }
    current = current.parentElement;
  }
  return boundary.scrollTop > 0;
}

function computeRecentVelocity(samples: readonly DragSample[], now: number): number {
  if (samples.length < 2) {
    return 0;
  }
  const last = samples[samples.length - 1];
  if (!last || now - last.t > VELOCITY_STALE_MS) {
    return 0;
  }
  let anchor = last;
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    const candidate = samples[i];
    if (!candidate) {
      break;
    }
    if (last.t - candidate.t <= VELOCITY_WINDOW_MS) {
      anchor = candidate;
    } else {
      if (anchor === last && last.t - candidate.t <= VELOCITY_STALE_MS) {
        anchor = candidate;
      }
      break;
    }
  }
  if (anchor === last) {
    return 0;
  }
  const dt = Math.max(1, last.t - anchor.t);
  return (last.y - anchor.y) / dt;
}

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
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onTransitionEnd,
  children,
  ref,
  ...props
}: BottomSheetContentProps) {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const dismissTimerRef = useRef<number | null>(null);
  const snapTimerRef = useRef<number | null>(null);
  const dismissCommittedRef = useRef(false);
  const onSwipeDismissRef = useRef(onSwipeDismiss);
  onSwipeDismissRef.current = onSwipeDismiss;

  const [dragMode, setDragMode] = useState<'idle' | 'dragging' | 'snapping' | 'dismissing'>('idle');
  const dragModeRef = useRef(dragMode);
  dragModeRef.current = dragMode;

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

  const clearTimers = useCallback(() => {
    if (dismissTimerRef.current !== null) {
      window.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    if (snapTimerRef.current !== null) {
      window.clearTimeout(snapTimerRef.current);
      snapTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const resetInlineStyles = useCallback(() => {
    if (internalRef.current) {
      internalRef.current.style.transform = '';
      internalRef.current.style.transition = '';
    }
    if (overlayRef.current) {
      overlayRef.current.style.opacity = '';
      overlayRef.current.style.transition = '';
    }
  }, []);

  const updateOverlayOpacity = useCallback((offsetY: number) => {
    const sheetEl = internalRef.current;
    const overlayEl = overlayRef.current;
    if (!sheetEl || !overlayEl) {
      return;
    }
    const rectHeight = sheetEl.getBoundingClientRect().height;
    const sheetHeight = Math.max(1, rectHeight || sheetEl.offsetHeight || 320);
    const progress = Math.max(0, Math.min(1, offsetY / sheetHeight));
    overlayEl.style.opacity = String(1 - progress);
  }, []);

  const commitSwipeDismiss = useCallback(() => {
    if (dismissCommittedRef.current) {
      return;
    }
    dismissCommittedRef.current = true;
    if (dismissTimerRef.current !== null) {
      window.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    onSwipeDismissRef.current?.();
  }, []);

  const finishSnapBack = useCallback(() => {
    if (snapTimerRef.current !== null) {
      window.clearTimeout(snapTimerRef.current);
      snapTimerRef.current = null;
    }
    if (dragModeRef.current === 'snapping') {
      resetInlineStyles();
      setDragMode('idle');
    }
  }, [resetInlineStyles]);

  const handleContentPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    onPointerDown?.(event);
    if (!dismissible || dragStateRef.current !== null) {
      return;
    }
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }

    const target = event.target instanceof Element ? event.target : null;
    if (!target) {
      return;
    }

    const inHandle = Boolean(target.closest('.cedar-sheet-handle-zone'));
    const inHeader = !inHandle && Boolean(target.closest('.cedar-sheet-header'));
    const bodyEl = !inHandle && !inHeader ? target.closest<HTMLElement>('.cedar-sheet-body') : null;

    if (!inHandle && !inHeader && !bodyEl) {
      return;
    }

    if (inHeader && target.closest(HEADER_INTERACTIVE_SELECTOR)) {
      return;
    }

    if (bodyEl) {
      if (target.closest(BODY_INTERACTIVE_SELECTOR) || hasScrolledAncestor(target, bodyEl)) {
        return;
      }
      const pointerId = event.pointerId ?? 0;
      const now = Date.now();
      dragStateRef.current = {
        pointerId,
        source: 'body',
        bodyEl,
        activated: false,
        startX: event.clientX,
        startY: event.clientY,
        initialOffsetY: 0,
        offsetY: 0,
        samples: [{ y: 0, t: now }],
      };
      return;
    }

    // Handle or header drag: activate immediately, allowing mid-flight catch
    clearTimers();
    dismissCommittedRef.current = false;
    const currentY =
      dragModeRef.current === 'snapping' || dragModeRef.current === 'dismissing'
        ? Math.max(0, readCurrentTranslateY(internalRef.current))
        : 0;

    if (internalRef.current) {
      internalRef.current.style.transition = '';
      if (currentY > 0) {
        internalRef.current.style.transform = `translateY(${currentY}px)`;
      }
    }
    if (overlayRef.current) {
      overlayRef.current.style.transition = '';
      if (currentY > 0) {
        updateOverlayOpacity(currentY);
      }
    }

    const pointerId = event.pointerId ?? 0;
    const now = Date.now();
    dragStateRef.current = {
      pointerId,
      source: inHandle ? 'handle' : 'header',
      bodyEl: null,
      activated: true,
      startX: event.clientX,
      startY: event.clientY,
      initialOffsetY: currentY,
      offsetY: currentY,
      samples: [{ y: currentY, t: now }],
    };
    setDragMode('dragging');
    event.currentTarget.setPointerCapture?.(pointerId);
  };

  const handleContentPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    onPointerMove?.(event);
    const drag = dragStateRef.current;
    const pointerId = event.pointerId ?? 0;
    if (!drag || drag.pointerId !== pointerId || !internalRef.current) {
      return;
    }

    const now = Date.now();
    if (!drag.activated) {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (
        (drag.bodyEl && drag.bodyEl.scrollTop > 0) ||
        dy < -BODY_DRAG_SLOP_PX ||
        (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > BODY_DRAG_SLOP_PX)
      ) {
        dragStateRef.current = null;
        return;
      }
      if (dy < BODY_DRAG_SLOP_PX || dy < Math.abs(dx)) {
        return;
      }
      clearTimers();
      dismissCommittedRef.current = false;
      drag.activated = true;
      drag.startY += BODY_DRAG_SLOP_PX;
      drag.initialOffsetY = 0;
      drag.samples = [{ y: 0, t: now }];
      if (internalRef.current) {
        internalRef.current.style.transition = '';
      }
      if (overlayRef.current) {
        overlayRef.current.style.transition = '';
      }
      setDragMode('dragging');
      event.currentTarget.setPointerCapture?.(pointerId);
    }

    const rawDelta = drag.initialOffsetY + (event.clientY - drag.startY);
    const dampedOffset =
      rawDelta < 0 ? -Math.min(18, Math.sqrt(Math.abs(rawDelta)) * 2.2) : rawDelta;
    drag.offsetY = dampedOffset;
    drag.samples.push({ y: dampedOffset, t: now });
    while (drag.samples.length > 2) {
      const second = drag.samples[1];
      if (second && now - second.t > VELOCITY_WINDOW_MS) {
        drag.samples.shift();
      } else {
        break;
      }
    }

    internalRef.current.style.transform = `translateY(${dampedOffset}px)`;
    updateOverlayOpacity(dampedOffset);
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

    if (!drag.activated) {
      return;
    }

    const now = Date.now();
    const velocity = computeRecentVelocity(drag.samples, now);
    const shouldDismiss =
      !cancelled &&
      dismissible &&
      (drag.offsetY >= DISMISS_DISTANCE_PX ||
        (drag.offsetY >= MIN_FLICK_DISTANCE_PX && velocity >= DISMISS_VELOCITY_PX_PER_MS));

    if (shouldDismiss && onSwipeDismiss) {
      dismissCommittedRef.current = false;
      setDragMode('dismissing');

      if (isReducedMotionActive()) {
        // Hold current position (never snap back to 0) and dismiss calmly via opacity fade
        if (overlayRef.current) {
          overlayRef.current.style.opacity = '0';
        }
        commitSwipeDismiss();
        return;
      }

      const sheetEl = internalRef.current;
      const overlayEl = overlayRef.current;
      const exitTransition = `${DISMISS_TRANSITION_MS}ms var(--ease-smooth-out, cubic-bezier(0.22, 1, 0.36, 1))`;
      if (sheetEl) {
        sheetEl.style.transition = `transform ${exitTransition}`;
        void sheetEl.offsetHeight;
        sheetEl.style.transform = 'translateY(100%)';
      }
      if (overlayEl) {
        overlayEl.style.transition = `opacity ${exitTransition}`;
        overlayEl.style.opacity = '0';
      }
      dismissTimerRef.current = window.setTimeout(commitSwipeDismiss, DISMISS_TRANSITION_MS + 16);
      return;
    }

    if (Math.abs(drag.offsetY) < 0.5 || isReducedMotionActive()) {
      resetInlineStyles();
      setDragMode('idle');
      return;
    }

    setDragMode('snapping');
    if (internalRef.current) {
      internalRef.current.style.transition = '';
      internalRef.current.style.transform = 'translateY(0px)';
    }
    if (overlayRef.current) {
      overlayRef.current.style.transition = '';
      overlayRef.current.style.opacity = '1';
    }
    snapTimerRef.current = window.setTimeout(finishSnapBack, SNAP_FALLBACK_MS);
  };

  const handleContentTransitionEnd = (event: TransitionEvent<HTMLDivElement>) => {
    onTransitionEnd?.(event);
    if (event.target !== internalRef.current || event.propertyName !== 'transform') {
      return;
    }
    if (dragModeRef.current === 'dismissing') {
      commitSwipeDismiss();
      return;
    }
    if (dragModeRef.current === 'snapping') {
      finishSnapBack();
    }
  };

  return (
    <DialogPrimitive.Portal container={container}>
      <BottomSheetOverlay
        ref={overlayRef}
        className={cn(
          dragMode === 'dragging' && 'cedar-sheet-overlay--dragging',
          dragMode === 'snapping' && 'cedar-sheet-overlay--snapping',
          dragMode === 'dismissing' && 'cedar-sheet-overlay--dismissing',
        )}
      />
      <DialogPrimitive.Content
        ref={setMergedRef}
        data-dismissible={dismissible ? 'true' : 'false'}
        className={cn(
          'cedar-sheet-slide',
          'cedar-sheet-content',
          dragMode === 'dragging' && 'cedar-sheet-content--dragging',
          dragMode === 'snapping' && 'cedar-sheet-content--snapping',
          dragMode === 'dismissing' && 'cedar-sheet-content--dismissing',
          className,
        )}
        onPointerDown={handleContentPointerDown}
        onPointerMove={handleContentPointerMove}
        onPointerUp={(event) => {
          onPointerUp?.(event);
          finishDrag(event, false);
        }}
        onPointerCancel={(event) => {
          onPointerCancel?.(event);
          finishDrag(event, true);
        }}
        onTransitionEnd={handleContentTransitionEnd}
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
          <div className="cedar-sheet-handle-zone" aria-hidden="true">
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
  closeLabel,
  showHandle = true,
  dismissible = true,
  container,
  className,
}: BottomSheetProps) {
  const resolvedCloseLabel = closeLabel ?? (resolveDefaultUiLocale() === 'en' ? 'Close' : 'Cerrar');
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
                <button type="button" className="cedar-sheet-close" aria-label={resolvedCloseLabel}>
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
