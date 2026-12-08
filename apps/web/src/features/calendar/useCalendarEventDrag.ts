import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  ALL_DAY_DURATION_THRESHOLD_MINUTES,
  type CalendarEventMinute,
  type CalendarEventTone,
  type WorkspaceCalendarEvent,
  isAllDayEvent,
} from './calendar-date-utils';
import type { DayColumnDescriptor } from './calendar-format';

export type CalendarDragMode = 'move' | 'resize';

export interface CalendarDragPreview {
  readonly eventId: string;
  readonly mode: CalendarDragMode;
  readonly title: string;
  readonly colorTone: CalendarEventTone;
  readonly dateIso: string;
  readonly startMinutes: number;
  readonly durationMinutes: number;
}

export interface CalendarDragCommitPayload {
  readonly event: WorkspaceCalendarEvent;
  readonly mode: CalendarDragMode;
  readonly nextDateIso: string;
  readonly nextStartHour: number;
  readonly nextStartMinute: CalendarEventMinute;
  readonly nextDurationMinutes: number;
}

export interface UseCalendarEventDragOptions {
  readonly surfaceRef: RefObject<HTMLDivElement | null>;
  readonly visibleDays: readonly DayColumnDescriptor[];
  readonly enabled: boolean;
  readonly onCommit: (payload: CalendarDragCommitPayload) => void;
}

export interface UseCalendarEventDragResult {
  readonly dragPreview: CalendarDragPreview | null;
  readonly handleEventPointerDown: (
    pointerEvent: ReactPointerEvent<HTMLElement>,
    event: WorkspaceCalendarEvent,
    mode: CalendarDragMode,
  ) => void;
  readonly consumeClickSuppression: () => boolean;
  readonly clearClickSuppression: () => void;
  readonly cancelDrag: () => void;
}

const DRAG_THRESHOLD_PX = 6;
const DEFAULT_HOUR_HEIGHT_PX = 56;
const SNAP_MINUTES = 15;
const MIN_DURATION_MINUTES = 15;
const DAY_TOTAL_MINUTES = 24 * 60;
// Strictly below ALL_DAY_DURATION_THRESHOLD_MINUTES (1380) so resize never flips an event to all-day.
const MAX_TIMED_DURATION_MINUTES = ALL_DAY_DURATION_THRESHOLD_MINUTES - SNAP_MINUTES;

interface CachedColumnsRect {
  readonly left: number;
  readonly width: number;
}

interface ActiveDragSession {
  readonly event: WorkspaceCalendarEvent;
  readonly mode: CalendarDragMode;
  readonly pointerId: number;
  readonly captureTarget: HTMLElement;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly startScrollTop: number;
  hourPx: number;
  columnsRect: CachedColumnsRect | null;
  readonly origDateIso: string;
  readonly origStartMinutes: number;
  readonly origDurationMinutes: number;
  lastClientX: number;
  lastClientY: number;
  activated: boolean;
  hasCaptured: boolean;
  preview: CalendarDragPreview | null;
}

function isFinePointerDragEvent(pointerEvent: ReactPointerEvent<HTMLElement>): boolean {
  if (pointerEvent.button !== 0) {
    return false;
  }

  const pointerType: string = pointerEvent.pointerType ?? '';
  if (pointerType === 'touch') {
    return false;
  }
  if (pointerType !== '' && pointerType !== 'mouse' && pointerType !== 'pen') {
    return false;
  }

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const fineMatches =
      window.matchMedia('(pointer: fine)').matches ||
      window.matchMedia('(any-pointer: fine)').matches;
    const coarsePrimary = window.matchMedia('(pointer: coarse)').matches;
    if (coarsePrimary && !fineMatches) {
      return false;
    }
    if (!fineMatches && pointerType === '') {
      return false;
    }
  }

  return true;
}

function measureHourHeightPx(surface: HTMLDivElement | null): number {
  const firstCell = surface?.querySelector<HTMLElement>('.cedar-cal-gutter__cell');
  const measuredHeight = firstCell?.getBoundingClientRect().height ?? 0;
  if (measuredHeight > 0) {
    return measuredHeight;
  }
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const rootFontSize = Number.parseFloat(
      window.getComputedStyle(document.documentElement).fontSize,
    );
    if (Number.isFinite(rootFontSize) && rootFontSize > 0) {
      return 3.5 * rootFontSize;
    }
  }
  return DEFAULT_HOUR_HEIGHT_PX;
}

function measureColumnsRect(surface: HTMLDivElement | null): CachedColumnsRect | null {
  const columnsEl = surface?.querySelector<HTMLElement>('.cedar-cal-columns');
  const rect = columnsEl?.getBoundingClientRect();
  if (!rect || rect.width <= 0) {
    return null;
  }
  return { left: rect.left, width: rect.width };
}

function resolveTargetDateIso(
  clientX: number,
  fallbackDateIso: string,
  columnsRect: CachedColumnsRect | null,
  visibleDays: readonly DayColumnDescriptor[],
): string {
  if (visibleDays.length <= 1 || !columnsRect || columnsRect.width <= 0) {
    return fallbackDateIso;
  }
  const colWidth = columnsRect.width / visibleDays.length;
  const colIndex = Math.max(
    0,
    Math.min(visibleDays.length - 1, Math.floor((clientX - columnsRect.left) / colWidth)),
  );
  return visibleDays[colIndex]?.dateIso ?? fallbackDateIso;
}

function computeSnappedPreview(
  session: ActiveDragSession,
  clientX: number,
  clientY: number,
  surface: HTMLDivElement | null,
  visibleDays: readonly DayColumnDescriptor[],
): CalendarDragPreview {
  const currentScrollTop = surface?.scrollTop ?? session.startScrollTop;
  const totalDeltaY = clientY - session.startClientY + (currentScrollTop - session.startScrollTop);
  const deltaQuarterSteps = Math.round((totalDeltaY / session.hourPx) * 4);

  if (session.mode === 'move') {
    const maxStart =
      Math.floor(Math.max(0, DAY_TOTAL_MINUTES - session.origDurationMinutes) / SNAP_MINUTES) *
      SNAP_MINUTES;
    const nextStartMinutes = Math.max(
      0,
      Math.min(maxStart, session.origStartMinutes + deltaQuarterSteps * SNAP_MINUTES),
    );
    const nextDateIso = resolveTargetDateIso(
      clientX,
      session.origDateIso,
      session.columnsRect,
      visibleDays,
    );

    return {
      eventId: session.event.id,
      mode: 'move',
      title: session.event.title,
      colorTone: session.event.colorTone ?? 'accent',
      dateIso: nextDateIso,
      startMinutes: nextStartMinutes,
      durationMinutes: session.origDurationMinutes,
    };
  }

  const maxDuration = Math.max(
    MIN_DURATION_MINUTES,
    Math.min(DAY_TOTAL_MINUTES - session.origStartMinutes, MAX_TIMED_DURATION_MINUTES),
  );
  const snappedMaxDuration = Math.floor(maxDuration / SNAP_MINUTES) * SNAP_MINUTES;
  const rawDuration = session.origDurationMinutes + deltaQuarterSteps * SNAP_MINUTES;
  const nextDurationMinutes = Math.max(
    MIN_DURATION_MINUTES,
    Math.min(snappedMaxDuration, rawDuration),
  );

  return {
    eventId: session.event.id,
    mode: 'resize',
    title: session.event.title,
    colorTone: session.event.colorTone ?? 'accent',
    dateIso: session.origDateIso,
    startMinutes: session.origStartMinutes,
    durationMinutes: nextDurationMinutes,
  };
}

export function useCalendarEventDrag({
  surfaceRef,
  visibleDays,
  enabled,
  onCommit,
}: UseCalendarEventDragOptions): UseCalendarEventDragResult {
  const [dragPreview, setDragPreview] = useState<CalendarDragPreview | null>(null);

  const sessionRef = useRef<ActiveDragSession | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const suppressNextClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | undefined>(undefined);

  const visibleDaysRef = useRef(visibleDays);
  visibleDaysRef.current = visibleDays;

  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  const cancelPendingFrame = useCallback(() => {
    if (rafIdRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const scheduleClickSuppressionReset = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }
    if (suppressClickTimerRef.current !== undefined) {
      window.clearTimeout(suppressClickTimerRef.current);
    }
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressNextClickRef.current = false;
      suppressClickTimerRef.current = undefined;
    }, 0);
  }, []);

  const clearClickSuppression = useCallback(() => {
    suppressNextClickRef.current = false;
    if (suppressClickTimerRef.current !== undefined && typeof window !== 'undefined') {
      window.clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = undefined;
    }
  }, []);

  const consumeClickSuppression = useCallback(() => {
    if (!suppressNextClickRef.current) {
      return false;
    }
    clearClickSuppression();
    return true;
  }, [clearClickSuppression]);

  const teardownSession = useCallback(() => {
    cancelPendingFrame();
    const active = sessionRef.current;
    if (active?.hasCaptured && active.pointerId !== -1) {
      try {
        if (active.captureTarget.hasPointerCapture?.(active.pointerId)) {
          active.captureTarget.releasePointerCapture(active.pointerId);
        }
      } catch {
        // Ignore if capture was already released or unsupported in synthetic environments.
      }
    }
    sessionRef.current = null;
    if (cleanupListenersRef.current) {
      cleanupListenersRef.current();
      cleanupListenersRef.current = null;
    }
    setDragPreview(null);
  }, [cancelPendingFrame]);

  const cancelDrag = useCallback(() => {
    const wasActivated = sessionRef.current?.activated ?? false;
    teardownSession();
    if (wasActivated) {
      suppressNextClickRef.current = true;
      scheduleClickSuppressionReset();
    }
  }, [scheduleClickSuppressionReset, teardownSession]);

  useEffect(() => {
    if (!enabled && sessionRef.current !== null) {
      cancelDrag();
    }
  }, [cancelDrag, enabled]);

  useEffect(() => {
    return () => {
      teardownSession();
      if (suppressClickTimerRef.current !== undefined && typeof window !== 'undefined') {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = undefined;
      }
    };
  }, [teardownSession]);

  const handleEventPointerDown = useCallback(
    (
      pointerEvent: ReactPointerEvent<HTMLElement>,
      event: WorkspaceCalendarEvent,
      mode: CalendarDragMode,
    ) => {
      if (!enabled || typeof window === 'undefined') {
        return;
      }
      if (isAllDayEvent(event) || !isFinePointerDragEvent(pointerEvent)) {
        return;
      }

      teardownSession();

      const surface = surfaceRef.current;
      const pointerId = typeof pointerEvent.pointerId === 'number' ? pointerEvent.pointerId : -1;
      const session: ActiveDragSession = {
        event,
        mode,
        pointerId,
        captureTarget: pointerEvent.currentTarget,
        startClientX: pointerEvent.clientX,
        startClientY: pointerEvent.clientY,
        startScrollTop: surface?.scrollTop ?? 0,
        hourPx: measureHourHeightPx(surface),
        columnsRect: measureColumnsRect(surface),
        origDateIso: event.dateIso,
        origStartMinutes: event.startHour * 60 + event.startMinute,
        origDurationMinutes: event.durationMinutes,
        lastClientX: pointerEvent.clientX,
        lastClientY: pointerEvent.clientY,
        activated: false,
        hasCaptured: false,
        preview: null,
      };
      sessionRef.current = session;

      const updateSnappedPreview = (clientX: number, clientY: number) => {
        const current = sessionRef.current;
        if (!current || !current.activated) {
          return;
        }
        const nextPreview = computeSnappedPreview(
          current,
          clientX,
          clientY,
          surfaceRef.current,
          visibleDaysRef.current,
        );
        const prev = current.preview;
        if (
          prev === null ||
          prev.dateIso !== nextPreview.dateIso ||
          prev.startMinutes !== nextPreview.startMinutes ||
          prev.durationMinutes !== nextPreview.durationMinutes
        ) {
          current.preview = nextPreview;
          setDragPreview(nextPreview);
        }
      };

      const schedulePreviewUpdate = () => {
        if (rafIdRef.current !== null) {
          return;
        }
        rafIdRef.current = window.requestAnimationFrame(() => {
          rafIdRef.current = null;
          const current = sessionRef.current;
          if (!current || !current.activated) {
            return;
          }
          updateSnappedPreview(current.lastClientX, current.lastClientY);
        });
      };

      const isMatchingPointer = (incoming: PointerEvent): boolean => {
        const incomingId = typeof incoming.pointerId === 'number' ? incoming.pointerId : -1;
        return session.pointerId === -1 || incomingId === -1 || incomingId === session.pointerId;
      };

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const current = sessionRef.current;
        if (!current || !isMatchingPointer(moveEvent)) {
          return;
        }

        current.lastClientX = moveEvent.clientX;
        current.lastClientY = moveEvent.clientY;

        if (!current.activated) {
          const dx = moveEvent.clientX - current.startClientX;
          const dy = moveEvent.clientY - current.startClientY;
          if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) {
            return;
          }
          current.activated = true;
          suppressNextClickRef.current = true;
          if (
            current.pointerId !== -1 &&
            typeof current.captureTarget.setPointerCapture === 'function'
          ) {
            try {
              current.captureTarget.setPointerCapture(current.pointerId);
              current.hasCaptured = true;
            } catch {
              // Ignore synthetic pointer capture failures.
            }
          }
        }

        if (moveEvent.cancelable) {
          moveEvent.preventDefault();
        }
        schedulePreviewUpdate();
      };

      const handleSurfaceScroll = () => {
        const current = sessionRef.current;
        if (!current || !current.activated) {
          return;
        }
        schedulePreviewUpdate();
      };

      const handleWindowResize = () => {
        const current = sessionRef.current;
        if (!current) {
          return;
        }
        const currentSurface = surfaceRef.current;
        current.columnsRect = measureColumnsRect(currentSurface);
        current.hourPx = measureHourHeightPx(currentSurface);
        if (current.activated) {
          schedulePreviewUpdate();
        }
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        const current = sessionRef.current;
        if (!current || !isMatchingPointer(upEvent)) {
          return;
        }

        cancelPendingFrame();

        const wasActivated = current.activated;
        const finalPreview = wasActivated
          ? computeSnappedPreview(
              current,
              upEvent.clientX,
              upEvent.clientY,
              surfaceRef.current,
              visibleDaysRef.current,
            )
          : null;

        teardownSession();

        if (!wasActivated) {
          return;
        }

        suppressNextClickRef.current = true;
        scheduleClickSuppressionReset();

        if (!finalPreview) {
          return;
        }

        const nextStartHour = Math.floor(finalPreview.startMinutes / 60);
        const nextStartMinute = (finalPreview.startMinutes % 60) as CalendarEventMinute;
        const nextDurationMinutes = finalPreview.durationMinutes;
        const nextDateIso = finalPreview.dateIso;

        const hasChanged =
          nextDateIso !== current.origDateIso ||
          nextStartHour !== current.event.startHour ||
          nextStartMinute !== current.event.startMinute ||
          nextDurationMinutes !== current.event.durationMinutes;

        if (hasChanged) {
          onCommitRef.current({
            event: current.event,
            mode: current.mode,
            nextDateIso,
            nextStartHour,
            nextStartMinute,
            nextDurationMinutes,
          });
        }
      };

      const handlePointerCancel = (cancelEvent: PointerEvent) => {
        if (!isMatchingPointer(cancelEvent)) {
          return;
        }
        cancelDrag();
      };

      const handleWindowBlur = () => {
        cancelDrag();
      };

      const handleKeyDownCapture = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== 'Escape') {
          return;
        }
        const current = sessionRef.current;
        if (!current) {
          return;
        }
        if (current.activated) {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
        }
        cancelDrag();
      };

      window.addEventListener('pointermove', handlePointerMove, { passive: false });
      window.addEventListener('pointerup', handlePointerUp);
      window.addEventListener('pointercancel', handlePointerCancel);
      window.addEventListener('resize', handleWindowResize, { passive: true });
      window.addEventListener('blur', handleWindowBlur);
      window.addEventListener('keydown', handleKeyDownCapture, { capture: true });
      surface?.addEventListener('scroll', handleSurfaceScroll, { passive: true });

      cleanupListenersRef.current = () => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        window.removeEventListener('pointercancel', handlePointerCancel);
        window.removeEventListener('resize', handleWindowResize);
        window.removeEventListener('blur', handleWindowBlur);
        window.removeEventListener('keydown', handleKeyDownCapture, { capture: true });
        surface?.removeEventListener('scroll', handleSurfaceScroll);
      };
    },
    [
      cancelDrag,
      cancelPendingFrame,
      enabled,
      scheduleClickSuppressionReset,
      surfaceRef,
      teardownSession,
    ],
  );

  return {
    dragPreview,
    handleEventPointerDown,
    consumeClickSuppression,
    clearClickSuppression,
    cancelDrag,
  };
}
