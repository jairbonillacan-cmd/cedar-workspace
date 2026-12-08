import type { CalendarConnectionSummary } from '@cedar/api-client/lite';
import {
  Button,
  Chip,
  type SegmentedTabOption,
  SegmentedTabs,
  ToastStack,
  cn,
  useToastQueue,
} from '@cedar/ui';
import {
  AlertCircle,
  Calendar as CalendarIcon,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Link2,
  MapPin,
  Plus,
  RefreshCw,
  Repeat,
} from 'lucide-react';
import { AnimatePresence, type Variants } from 'motion/react';
import * as m from 'motion/react-m';
import {
  type CSSProperties,
  type ComponentType,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isReduceMotionPreferred, sharedAxisSlideVariants } from '../../components/morph-motion';
import { useAuthState } from '../../lib/auth-context';
import { LIVE_HINT_EVENT_NAME, useOptionalClients } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import { useOptionalRouter } from '../../lib/router';
import { useWorkspaceTasks } from '../notes/useWorkspaceTasks';
import type { CalendarEventDockProps, TaskReschedulePatch } from './CalendarEventDock';
import type { CalendarPeriodJumpPopoverProps } from './CalendarPeriodJumpPopover';
import './CalendarWorkspace.css';
import { CurrentTimeIndicator } from './CurrentTimeIndicator';
import {
  ALL_DAY_DURATION_THRESHOLD_MINUTES,
  type CalendarEventMinute,
  type CreateWorkspaceEventInput,
  type MaterializedCalendarEvent,
  type WorkspaceCalendarEvent,
  addDaysToDateIso,
  clampHour,
  diffDateIsoDays,
  expandWorkspaceEventsForAgenda,
  expandWorkspaceEventsForWindow,
  formatEventTime24,
  isAllDayEvent,
  parseLocalDateIso,
  toLocalDateIso,
} from './calendar-date-utils';
import {
  type CalendarTaskEntry,
  type CalendarViewMode,
  type DayColumnDescriptor,
  type DockState,
  GRID_END_HOUR,
  GRID_HOURS,
  GRID_START_HOUR,
  type PositionedGridItem,
  buildSingleDayDescriptor,
  buildWeekDays,
  formatAgendaDayHeading,
  formatCompactDateLabel,
  formatDurationChip,
  formatMinutesTime24,
  formatMinutesTimeRange,
  formatMonthYearHeading,
  formatTimeRange,
  layoutDayItems,
  parseTaskTime,
  resolveTaskDueDateIso,
} from './calendar-format';
import {
  type CalendarDragCommitPayload,
  type CalendarSlotCreateCommitPayload,
  useCalendarEventDrag,
  useCalendarSlotDragCreate,
} from './useCalendarEventDrag';
import { useWorkspaceEvents } from './useWorkspaceEvents';

export { resolveTaskDueDateIso, type CalendarViewMode } from './calendar-format';

let calendarEventDockPromise: Promise<{ default: ComponentType<CalendarEventDockProps> }> | null =
  null;

const loadCalendarEventDock = () => {
  if (!calendarEventDockPromise) {
    calendarEventDockPromise = import('./CalendarEventDock').then((module) => ({
      default: module.CalendarEventDock,
    }));
  }
  return calendarEventDockPromise;
};

const LazyCalendarEventDock = lazy(loadCalendarEventDock);

let calendarPeriodJumpPopoverPromise: Promise<{
  default: ComponentType<CalendarPeriodJumpPopoverProps>;
}> | null = null;

const loadCalendarPeriodJumpPopover = () => {
  if (!calendarPeriodJumpPopoverPromise) {
    calendarPeriodJumpPopoverPromise = import('./CalendarPeriodJumpPopover').then((module) => ({
      default: module.CalendarPeriodJumpPopover,
    }));
  }
  return calendarPeriodJumpPopoverPromise;
};

const LazyCalendarPeriodJumpPopover = lazy(loadCalendarPeriodJumpPopover);

export interface CalendarWorkspaceProps {
  /** Optional reference clock for deterministic testing; defaults to live local clock. */
  readonly now?: Date;
  readonly initialView?: CalendarViewMode;
  readonly className?: string;
}

interface StaggerStyle extends CSSProperties {
  '--stagger-index'?: number;
}

const NARROW_DOCK_MEDIA_QUERY = '(max-width: 59.99rem)';
const UNDO_TOAST_DURATION_MS = 8000;
const AGENDA_RECURRENCE_HORIZON_DAYS = 35;
const KEYBOARD_SNAP_MINUTES = 15;
const KEYBOARD_MIN_DURATION_MINUTES = 15;
const DAY_TOTAL_MINUTES = 24 * 60;
const KEYBOARD_MAX_TIMED_DURATION_MINUTES =
  ALL_DAY_DURATION_THRESHOLD_MINUTES - KEYBOARD_SNAP_MINUTES;
const OPEN_OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], dialog[open], [data-radix-popper-content-wrapper]';

const viewSwitchVariants: Variants = {
  enter: () => (isReduceMotionPreferred() ? { opacity: 0 } : { opacity: 0, scale: 0.985 }),
  center: () =>
    isReduceMotionPreferred()
      ? { opacity: 1, transition: { duration: 0.12 } }
      : {
          opacity: 1,
          scale: 1,
          transition: { duration: 0.18, ease: [0.22, 1, 0.36, 1] },
        },
  exit: () =>
    isReduceMotionPreferred()
      ? { opacity: 0, transition: { duration: 0.08 } }
      : {
          opacity: 0,
          scale: 0.985,
          transition: { duration: 0.12, ease: [0.4, 0, 1, 1] },
        },
};

const periodSlideVariants: Variants = {
  ...sharedAxisSlideVariants,
  exit: (direction: number) =>
    isReduceMotionPreferred()
      ? { opacity: 0, transition: { duration: 0.08 } }
      : {
          opacity: 0,
          x: direction * -24,
          filter: 'blur(4px)',
          transition: { duration: 0.12, ease: [0.4, 0, 1, 1] },
        },
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tagName = target.tagName;
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  const editableAttr = target.getAttribute('contenteditable');
  if (editableAttr !== null && editableAttr.toLowerCase() !== 'false') {
    return true;
  }
  return Boolean(
    target.closest('[contenteditable]:not([contenteditable="false"]), [role="textbox"]'),
  );
}

function hasOpenModalOrPopover(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  return document.querySelector(OPEN_OVERLAY_SELECTOR) !== null;
}

function useIsNarrowViewport(): boolean {
  const [isNarrow, setIsNarrow] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(NARROW_DOCK_MEDIA_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mql = window.matchMedia(NARROW_DOCK_MEDIA_QUERY);
    setIsNarrow(mql.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      setIsNarrow(event.matches);
    };

    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleChange);
      return () => mql.removeEventListener('change', handleChange);
    }
    return undefined;
  }, []);

  return isNarrow;
}

function getSpanPosition(
  spanDayNumber: number,
  spanTotalDays: number,
): 'start' | 'middle' | 'end' | undefined {
  if (spanTotalDays <= 1) {
    return undefined;
  }
  if (spanDayNumber === 1) {
    return 'start';
  }
  if (spanDayNumber >= spanTotalDays) {
    return 'end';
  }
  return 'middle';
}

function buildTimedBlockPositionStyle(
  startMinutes: number,
  durationMinutes: number,
  colIndex: number,
  colCount: number,
  kind: 'event' | 'task',
): { readonly style: CSSProperties; readonly isShort: boolean } {
  const gridStartMinutes = GRID_START_HOUR * 60;
  const gridEndMinutes = (GRID_END_HOUR + 1) * 60;
  const minSlotMinutes = kind === 'event' ? 15 : 30;
  const clampedStart = Math.max(
    gridStartMinutes,
    Math.min(gridEndMinutes - minSlotMinutes, startMinutes),
  );
  const clampedEnd = Math.min(
    gridEndMinutes,
    Math.max(clampedStart + minSlotMinutes, startMinutes + durationMinutes),
  );
  const effectiveDuration = clampedEnd - clampedStart;
  const offsetHours = (clampedStart - gridStartMinutes) / 60;
  const heightHours = effectiveDuration / 60;
  const isQuarterHourEvent = kind === 'event' && effectiveDuration <= 15;
  const isShort = kind === 'event' && effectiveDuration <= 30;

  return {
    isShort,
    style: {
      insetBlockStart: isQuarterHourEvent
        ? `calc(${offsetHours} * var(--cedar-cal-hour-height) + 1px)`
        : `calc(${offsetHours} * var(--cedar-cal-hour-height) + 2px)`,
      blockSize:
        kind === 'event'
          ? isQuarterHourEvent
            ? `calc(${heightHours} * var(--cedar-cal-hour-height) - 2px)`
            : `max(1.5rem, calc(${heightHours} * var(--cedar-cal-hour-height) - 4px))`
          : `max(1.75rem, calc(${heightHours} * var(--cedar-cal-hour-height) - 4px))`,
      insetInlineStart: `calc(${(colIndex / colCount) * 100}% + 3px)`,
      inlineSize: `calc(${100 / colCount}% - 6px)`,
    },
  };
}

export function CalendarWorkspace({
  now: controlledNow,
  initialView,
  className,
}: CalendarWorkspaceProps): ReactNode {
  const { t, locale } = useI18n();
  const { user, status } = useAuthState();
  const clients = useOptionalClients();
  const apiClient = clients?.apiClient ?? null;
  const router = useOptionalRouter();
  const userId = user?.id ?? 'local';
  const isNarrowViewport = useIsNarrowViewport();
  const { toasts, push: pushToast, dismiss: dismissToast } = useToastQueue({ maxQueue: 5 });

  const { events, addEvent, updateEvent, deleteEvent, reinsertEvent } = useWorkspaceEvents(userId);
  const { tasks, toggleTaskDone, updateTask } = useWorkspaceTasks(userId);

  const [calendarConnections, setCalendarConnections] = useState<
    readonly CalendarConnectionSummary[]
  >([]);
  const [googleCalendarConfigured, setGoogleCalendarConfigured] = useState<boolean | undefined>(
    undefined,
  );
  const [hasLoadedConnections, setHasLoadedConnections] = useState(false);
  const [isSyncingGoogle, setIsSyncingGoogle] = useState(false);
  const [overdueExpanded, setOverdueExpanded] = useState(true);
  const overdueListId = useId();
  const eventShortcutsHintId = useId();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (status !== 'authenticated' || apiClient === null) {
      setCalendarConnections([]);
      setGoogleCalendarConfigured(undefined);
      setHasLoadedConnections(false);
      return;
    }

    let cancelled = false;
    void apiClient.calendar
      .listConnections()
      .then((response) => {
        if (!cancelled && mountedRef.current) {
          setCalendarConnections(response.connections);
          setGoogleCalendarConfigured(response.googleConfigured);
          setHasLoadedConnections(true);
        }
      })
      .catch(() => {
        // Silently ignore connection check failures so the calendar remains calm and usable.
      });

    return () => {
      cancelled = true;
    };
  }, [apiClient, status]);

  const googleConnections = useMemo(
    () =>
      calendarConnections.filter(
        (conn) => conn.providerId === 'google' && conn.status !== 'disconnected',
      ),
    [calendarConnections],
  );

  const activeGoogleConnection = useMemo(
    () => googleConnections.find((conn) => conn.status === 'active') ?? null,
    [googleConnections],
  );

  const needsReauthConnection = useMemo(
    () => calendarConnections.find((conn) => conn.status === 'needs_reauth') ?? null,
    [calendarConnections],
  );

  const showConnectGoogleCta =
    status === 'authenticated' &&
    hasLoadedConnections &&
    googleCalendarConfigured !== false &&
    googleConnections.length === 0;

  const handleNavigateReconnect = useCallback(() => {
    if (router) {
      router.push('/settings', { query: { tab: 'preferences' } });
    } else if (typeof window !== 'undefined') {
      window.location.assign('/settings?tab=preferences');
    }
  }, [router]);

  // Day-level reference clock (ticks only at local midnight; live 30s clock lives in CurrentTimeIndicator)
  const [dayClock, setDayClock] = useState<Date>(() => controlledNow ?? new Date());

  useEffect(() => {
    if (controlledNow) {
      setDayClock(controlledNow);
      return undefined;
    }
    let timerId: number | undefined;
    const scheduleNextMidnight = () => {
      const current = new Date();
      const nextMidnight = new Date(
        current.getFullYear(),
        current.getMonth(),
        current.getDate() + 1,
        0,
        0,
        1,
      );
      const delayMs = Math.max(1000, nextMidnight.getTime() - current.getTime());
      timerId = window.setTimeout(() => {
        setDayClock(new Date());
        scheduleNextMidnight();
      }, delayMs);
    };
    scheduleNextMidnight();
    return () => {
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
    };
  }, [controlledNow]);

  const referenceNow = controlledNow ?? dayClock;
  const todayIso = toLocalDateIso(referenceNow);

  const [viewMode, setViewMode] = useState<CalendarViewMode>(() => {
    if (initialView !== undefined) {
      return initialView;
    }
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      return 'day';
    }
    return 'week';
  });
  const [anchorDateIso, setAnchorDateIso] = useState<string>(() => todayIso);
  const [periodDirection, setPeriodDirection] = useState<-1 | 1>(1);
  const [transitionKind, setTransitionKind] = useState<'period' | 'view'>('period');
  const [periodJumpOpen, setPeriodJumpOpen] = useState(false);
  const [periodJumpMounted, setPeriodJumpMounted] = useState(false);
  const [dock, setDock] = useState<DockState>(null);
  const [dockMounted, setDockMounted] = useState(false);
  const [showEvents, setShowEvents] = useState(true);
  const [showTasks, setShowTasks] = useState(true);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const prevWasGridRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const liveAnnouncementTimerRef = useRef<number | undefined>(undefined);
  const dockRef = useRef<DockState>(dock);
  dockRef.current = dock;

  useEffect(() => {
    return () => {
      if (liveAnnouncementTimerRef.current !== undefined && typeof window !== 'undefined') {
        window.clearTimeout(liveAnnouncementTimerRef.current);
        liveAnnouncementTimerRef.current = undefined;
      }
    };
  }, []);

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            viewSwitchLabel: 'Calendar view',
            day: 'Day',
            week: 'Week',
            agenda: 'Agenda',
            prevPeriod: viewMode === 'day' ? 'Previous day' : 'Previous week',
            nextPeriod: viewMode === 'day' ? 'Next day' : 'Next week',
            goToday: t('common.today'),
            newEvent: 'New event',
            taskBadge: 'Task',
            allDayLabel: 'All day',
            anytimeLabel: 'Anytime',
            markDone: 'Mark as done',
            markPending: 'Mark as pending',
            slotLabelPrefix: 'Create event',
            dayButtonPrefix: 'Focus day',
            syncGoogleCalendar: 'Sync Google Calendar',
            connectGoogle: 'Connect Google',
            googleReauthBanner: 'Your Google Calendar connection expired',
            googleReconnect: 'Reconnect',
            googleSyncSuccessTitle: 'Calendar synced',
            googleSyncErrorTitle: 'Could not sync Google Calendar',
            googleSyncErrorBody: 'Check your connection and try again.',
            overdueLabel: (count: number) => `Overdue (${count})`,
            eventDeleted: 'Event deleted',
            eventRescheduled: 'Event rescheduled',
            durationUpdated: 'Duration updated',
            announceEventRescheduled: (title: string, dateLabel: string, range: string) =>
              `${title} rescheduled to ${dateLabel}, ${range}`,
            announceDurationUpdated: (title: string, range: string) =>
              `${title} duration updated to ${range}`,
            undoAction: 'Undo',
            notificationsLabel: 'Notifications',
            dismissNotification: 'Dismiss notification',
            eventKeyboardHint:
              'Alt plus arrow keys to move, Shift plus up or down arrows to resize',
            layersGroupLabel: 'Visible layers',
            eventsLayerLabel: 'Events',
            tasksLayerLabel: 'Tasks',
            recurringLabel: 'Recurring',
            spanDayLabel: (day: number, total: number) => `Day ${day}/${total}`,
          }
        : {
            viewSwitchLabel: 'Vista de calendario',
            day: 'Día',
            week: 'Semana',
            agenda: 'Agenda',
            prevPeriod: viewMode === 'day' ? 'Día anterior' : 'Semana anterior',
            nextPeriod: viewMode === 'day' ? 'Día siguiente' : 'Semana siguiente',
            goToday: t('common.today'),
            newEvent: 'Nuevo evento',
            taskBadge: 'Tarea',
            allDayLabel: 'Todo el día',
            anytimeLabel: 'Sin hora',
            markDone: 'Marcar como hecha',
            markPending: 'Marcar como pendiente',
            slotLabelPrefix: 'Crear evento',
            dayButtonPrefix: 'Ver día',
            syncGoogleCalendar: 'Sincronizar Google Calendar',
            connectGoogle: 'Conectar Google',
            googleReauthBanner: 'Tu conexión con Google Calendar venció',
            googleReconnect: 'Reconectar',
            googleSyncSuccessTitle: 'Calendario sincronizado',
            googleSyncErrorTitle: 'No se pudo sincronizar Google Calendar',
            googleSyncErrorBody: 'Revisa tu conexión e inténtalo de nuevo.',
            overdueLabel: (count: number) => `Vencidas (${count})`,
            eventDeleted: 'Evento eliminado',
            eventRescheduled: 'Evento reprogramado',
            durationUpdated: 'Duración actualizada',
            announceEventRescheduled: (title: string, dateLabel: string, range: string) =>
              `${title} reprogramado a ${dateLabel}, ${range}`,
            announceDurationUpdated: (title: string, range: string) =>
              `${title} duración actualizada a ${range}`,
            undoAction: 'Deshacer',
            notificationsLabel: 'Notificaciones',
            dismissNotification: 'Cerrar notificación',
            eventKeyboardHint:
              'Alt más flechas para mover, Shift más flechas arriba o abajo para cambiar duración',
            layersGroupLabel: 'Capas visibles',
            eventsLayerLabel: 'Eventos',
            tasksLayerLabel: 'Tareas',
            recurringLabel: 'Recurrente',
            spanDayLabel: (day: number, total: number) => `Día ${day}/${total}`,
          },
    [locale, t, viewMode],
  );

  const handleSyncGoogleCalendar = useCallback(async () => {
    if (!apiClient || !activeGoogleConnection || isSyncingGoogle) {
      return;
    }
    setIsSyncingGoogle(true);
    try {
      const result = await apiClient.calendar.syncConnection(activeGoogleConnection.id);
      if (!mountedRef.current) {
        return;
      }
      setCalendarConnections((prev) =>
        prev.map((conn) =>
          conn.id === activeGoogleConnection.id
            ? {
                ...conn,
                status: result.status,
                lastSyncedAt: result.lastSyncedAt ?? conn.lastSyncedAt,
              }
            : conn,
        ),
      );
      if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent(LIVE_HINT_EVENT_NAME, {
            detail: { type: 'SYNC_HINT', entityType: 'calendar_event' },
          }),
        );
      }
      pushToast({
        title: copy.googleSyncSuccessTitle,
        tone: 'success',
      });
    } catch {
      if (mountedRef.current) {
        pushToast({
          title: copy.googleSyncErrorTitle,
          description: copy.googleSyncErrorBody,
          tone: 'danger',
        });
      }
    } finally {
      if (mountedRef.current) {
        setIsSyncingGoogle(false);
      }
    }
  }, [
    activeGoogleConnection,
    apiClient,
    copy.googleSyncErrorBody,
    copy.googleSyncErrorTitle,
    copy.googleSyncSuccessTitle,
    isSyncingGoogle,
    pushToast,
  ]);

  const viewOptions = useMemo<readonly SegmentedTabOption<CalendarViewMode>[]>(
    () => [
      { value: 'day', label: copy.day },
      { value: 'week', label: copy.week },
      { value: 'agenda', label: copy.agenda },
    ],
    [copy.agenda, copy.day, copy.week],
  );

  const weekDays = useMemo(
    () => buildWeekDays(anchorDateIso, todayIso, locale),
    [anchorDateIso, locale, todayIso],
  );

  const visibleDays = useMemo<readonly DayColumnDescriptor[]>(() => {
    if (viewMode === 'day') {
      const matched = weekDays.find((day) => day.dateIso === anchorDateIso);
      return matched ? [matched] : [buildSingleDayDescriptor(anchorDateIso, todayIso, locale)];
    }
    return weekDays;
  }, [anchorDateIso, locale, todayIso, viewMode, weekDays]);

  const monthHeading = useMemo(
    () => formatMonthYearHeading(anchorDateIso, locale),
    [anchorDateIso, locale],
  );

  // Split tasks with a resolvable dueLabel into timed tasks (grid) and undated-time tasks (All-Day strip + Agenda)
  const calendarTasks = useMemo<readonly CalendarTaskEntry[]>(() => {
    const referenceDate = parseLocalDateIso(todayIso) ?? new Date();
    const entries: CalendarTaskEntry[] = [];
    for (const task of tasks) {
      if (!task.dueLabel) {
        continue;
      }
      const dateIso = resolveTaskDueDateIso(task.dueLabel, referenceDate);
      if (!dateIso) {
        continue;
      }
      const parsedTime = parseTaskTime(task.dueTime);
      if (parsedTime) {
        entries.push({
          kind: 'task',
          id: task.id,
          task,
          dateIso,
          hasTime: true,
          startHour: parsedTime.hour,
          startMinute: parsedTime.minute,
          durationMinutes: 30,
        });
      } else {
        entries.push({
          kind: 'task',
          id: task.id,
          task,
          dateIso,
          hasTime: false,
          startHour: 0,
          startMinute: 0,
          durationMinutes: 0,
        });
      }
    }
    return entries;
  }, [todayIso, tasks]);

  const overdueTasks = useMemo<readonly CalendarTaskEntry[]>(() => {
    return calendarTasks
      .filter((entry) => entry.task.status !== 'done' && entry.dateIso < todayIso)
      .sort((a, b) => {
        const dateDiff = a.dateIso.localeCompare(b.dateIso);
        if (dateDiff !== 0) {
          return dateDiff;
        }
        const aMinutes = a.hasTime ? a.startHour * 60 + a.startMinute : -1;
        const bMinutes = b.hasTime ? b.startHour * 60 + b.startMinute : -1;
        return aMinutes - bMinutes;
      });
  }, [calendarTasks, todayIso]);

  const visibleWindowStartIso = visibleDays[0]?.dateIso ?? anchorDateIso;
  const visibleWindowEndIso = visibleDays[visibleDays.length - 1]?.dateIso ?? anchorDateIso;

  const { allDayEventsByDay, timedEventsByDay } = useMemo(() => {
    const allDayMap = new Map<string, MaterializedCalendarEvent[]>();
    const timedMap = new Map<string, MaterializedCalendarEvent[]>();
    if (!showEvents) {
      return { allDayEventsByDay: allDayMap, timedEventsByDay: timedMap };
    }
    const materialized = expandWorkspaceEventsForWindow(
      events,
      visibleWindowStartIso,
      visibleWindowEndIso,
    );
    for (const occurrence of materialized) {
      const target = isAllDayEvent(occurrence.masterEvent) ? allDayMap : timedMap;
      const list = target.get(occurrence.dateIso);
      if (list) {
        list.push(occurrence);
      } else {
        target.set(occurrence.dateIso, [occurrence]);
      }
    }
    return { allDayEventsByDay: allDayMap, timedEventsByDay: timedMap };
  }, [events, showEvents, visibleWindowEndIso, visibleWindowStartIso]);

  const { undatedTasksByDay, timedTasksByDay } = useMemo(() => {
    const undatedMap = new Map<string, CalendarTaskEntry[]>();
    const timedMap = new Map<string, CalendarTaskEntry[]>();
    if (!showTasks) {
      return { undatedTasksByDay: undatedMap, timedTasksByDay: timedMap };
    }
    for (const entry of calendarTasks) {
      const target = entry.hasTime ? timedMap : undatedMap;
      const list = target.get(entry.dateIso);
      if (list) {
        list.push(entry);
      } else {
        target.set(entry.dateIso, [entry]);
      }
    }
    return { undatedTasksByDay: undatedMap, timedTasksByDay: timedMap };
  }, [calendarTasks, showTasks]);

  // Memoize overlapping lane layout per visible day so dock/popover/toast state never recalculates lanes
  const positionedItemsByDay = useMemo(() => {
    const map = new Map<string, readonly PositionedGridItem[]>();
    for (const day of visibleDays) {
      const dayEvents = timedEventsByDay.get(day.dateIso) ?? [];
      const dayTasks = timedTasksByDay.get(day.dateIso) ?? [];
      if (dayEvents.length > 0 || dayTasks.length > 0) {
        map.set(day.dateIso, layoutDayItems(dayEvents, dayTasks));
      }
    }
    return map;
  }, [timedEventsByDay, timedTasksByDay, visibleDays]);

  const hasVisibleAllDayItems = useMemo(
    () =>
      visibleDays.some(
        (day) =>
          (allDayEventsByDay.get(day.dateIso)?.length ?? 0) > 0 ||
          (undatedTasksByDay.get(day.dateIso)?.length ?? 0) > 0,
      ),
    [allDayEventsByDay, undatedTasksByDay, visibleDays],
  );

  const agendaGroups = useMemo(() => {
    const weekStartIso = weekDays[0]?.dateIso ?? todayIso;
    const weekEndIso = weekDays[weekDays.length - 1]?.dateIso ?? todayIso;
    const minIso = weekStartIso < todayIso ? weekStartIso : todayIso;
    const horizonBaseIso = weekEndIso > todayIso ? weekEndIso : todayIso;
    const recurringHorizonEndIso = addDaysToDateIso(horizonBaseIso, AGENDA_RECURRENCE_HORIZON_DAYS);

    type AgendaEntry =
      | {
          readonly key: string;
          readonly kind: 'event';
          readonly dateIso: string;
          readonly sortMinutes: number;
          readonly occurrence: MaterializedCalendarEvent;
        }
      | {
          readonly key: string;
          readonly kind: 'task';
          readonly dateIso: string;
          readonly sortMinutes: number;
          readonly taskEntry: CalendarTaskEntry;
        };

    const all: AgendaEntry[] = [];
    if (showEvents) {
      const expandedEvents = expandWorkspaceEventsForAgenda(events, minIso, recurringHorizonEndIso);
      for (const occurrence of expandedEvents) {
        const event = occurrence.masterEvent;
        all.push({
          key: `event:${occurrence.occurrenceKey}`,
          kind: 'event',
          dateIso: occurrence.dateIso,
          sortMinutes: isAllDayEvent(event) ? -2 : event.startHour * 60 + event.startMinute,
          occurrence,
        });
      }
    }
    if (showTasks) {
      for (const taskEntry of calendarTasks) {
        if (taskEntry.dateIso >= minIso) {
          all.push({
            key: `task:${taskEntry.id}`,
            kind: 'task',
            dateIso: taskEntry.dateIso,
            sortMinutes: taskEntry.hasTime ? taskEntry.startHour * 60 + taskEntry.startMinute : -1,
            taskEntry,
          });
        }
      }
    }

    all.sort((a, b) => {
      const dateDiff = a.dateIso.localeCompare(b.dateIso);
      if (dateDiff !== 0) {
        return dateDiff;
      }
      return a.sortMinutes - b.sortMinutes;
    });

    const grouped = new Map<string, AgendaEntry[]>();
    for (const entry of all) {
      const bucket = grouped.get(entry.dateIso);
      if (bucket) {
        bucket.push(entry);
      } else {
        grouped.set(entry.dateIso, [entry]);
      }
    }

    return Array.from(grouped.entries()).map(([dateIso, items]) => ({
      dateIso,
      heading: formatAgendaDayHeading(dateIso, todayIso, locale),
      isToday: dateIso === todayIso,
      items,
    }));
  }, [calendarTasks, events, locale, showEvents, showTasks, todayIso, weekDays]);

  const activeDockEvent = useMemo(() => {
    if (dock?.mode !== 'edit') {
      return null;
    }
    return events.find((item) => item.id === dock.eventId) ?? null;
  }, [dock, events]);

  const activeDockTask = useMemo(() => {
    if (dock?.mode !== 'task') {
      return null;
    }
    return calendarTasks.find((entry) => entry.id === dock.taskId) ?? null;
  }, [calendarTasks, dock]);

  const captureTriggerFocus = useCallback(() => {
    if (dockRef.current === null && typeof document !== 'undefined') {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
  }, []);

  const openCreateDock = useCallback(
    (
      dateIso: string,
      startHour: number,
      startMinute: CalendarEventMinute = 0,
      durationMinutes?: number,
    ) => {
      captureTriggerFocus();
      const clamped = clampHour(startHour);
      setDockMounted(true);
      setDock({
        mode: 'create',
        dateIso,
        startHour: clamped,
        startMinute,
        ...(durationMinutes !== undefined ? { durationMinutes } : {}),
      });
    },
    [captureTriggerFocus],
  );

  const handleCreateEvent = useCallback(
    (input: CreateWorkspaceEventInput) => {
      addEvent(input);
      setShowEvents(true);
    },
    [addEvent],
  );

  const openEditDock = useCallback(
    (event: WorkspaceCalendarEvent) => {
      captureTriggerFocus();
      setDockMounted(true);
      setDock({ mode: 'edit', eventId: event.id });
    },
    [captureTriggerFocus],
  );

  const openTaskDock = useCallback(
    (taskId: string) => {
      captureTriggerFocus();
      setDockMounted(true);
      setDock({ mode: 'task', taskId });
    },
    [captureTriggerFocus],
  );

  const closeDock = useCallback(() => {
    setDock(null);
    const triggerToRestore = previousFocusRef.current;
    previousFocusRef.current = null;
    if (triggerToRestore && typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        if (triggerToRestore.isConnected) {
          triggerToRestore.focus();
        }
      });
    }
  }, []);

  const handleRescheduleTask = useCallback(
    (taskId: string, patch: TaskReschedulePatch) => {
      updateTask(taskId, patch);
    },
    [updateTask],
  );

  // Frame working day immediately on mount and when switching into Day/Week grid view
  const scrollWorkingDayIntoView = useCallback(() => {
    const surface = surfaceRef.current;
    if (!surface) {
      return;
    }
    const currentNow = controlledNow ?? new Date();
    const currentHour = currentNow.getHours();
    const targetHour = currentHour < 6 ? 7.5 : Math.max(0, currentHour - 2);
    const firstCell = surface.querySelector<HTMLElement>('.cedar-cal-gutter__cell');
    const measuredHeight = firstCell?.getBoundingClientRect().height ?? 0;
    const rootFontSize =
      typeof window !== 'undefined'
        ? Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16
        : 16;
    const hourPx = measuredHeight > 0 ? measuredHeight : 3.5 * rootFontSize;
    surface.scrollTop = Math.round(targetHour * hourPx);
  }, [controlledNow]);

  useLayoutEffect(() => {
    const isGridView = viewMode !== 'agenda';
    const surface = surfaceRef.current;
    if (!isGridView) {
      prevWasGridRef.current = false;
      if (surface) {
        surface.scrollTop = 0;
      }
      return;
    }
    if (prevWasGridRef.current || !surface) {
      return;
    }
    if (!surface.querySelector('.cedar-cal-grid-wrap')) {
      return;
    }
    prevWasGridRef.current = true;
    scrollWorkingDayIntoView();
  }, [scrollWorkingDayIntoView, viewMode]);

  const handleGridWrapRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (node && surfaceRef.current && viewMode !== 'agenda' && !prevWasGridRef.current) {
        prevWasGridRef.current = true;
        scrollWorkingDayIntoView();
      }
    },
    [scrollWorkingDayIntoView, viewMode],
  );

  // Deep-link support: /calendar?event=<id> jumps anchor to the event's day and opens it in the dock
  const deepLinkEventId = router?.query.get('event')?.trim() || null;
  const handledDeepLinkRef = useRef<string | null>(null);

  useEffect(() => {
    if (!deepLinkEventId) {
      handledDeepLinkRef.current = null;
      return;
    }
    if (handledDeepLinkRef.current === deepLinkEventId) {
      return;
    }
    const matched = events.find((item) => item.id === deepLinkEventId);
    if (!matched) {
      return;
    }
    handledDeepLinkRef.current = deepLinkEventId;
    setTransitionKind('period');
    setAnchorDateIso(matched.dateIso);
    openEditDock(matched);

    if (router) {
      const nextQuery = new URLSearchParams(router.query);
      nextQuery.delete('event');
      const hasRemaining = Array.from(nextQuery.keys()).length > 0;
      router.replace(
        router.route === '/calendar' ? '/calendar' : router.route,
        hasRemaining ? { query: nextQuery } : undefined,
      );
    }
  }, [deepLinkEventId, events, openEditDock, router]);

  // Deep-link support: /calendar?new=1 opens the create event dock for today and clears the query param
  const deepLinkNew = router?.query.get('new') === '1';
  const handledNewParamRef = useRef(false);

  useEffect(() => {
    if (!deepLinkNew) {
      handledNewParamRef.current = false;
      return;
    }
    if (handledNewParamRef.current) {
      return;
    }
    handledNewParamRef.current = true;
    const currentNow = controlledNow ?? new Date();
    const defaultHour = Math.max(GRID_START_HOUR, Math.min(GRID_END_HOUR, currentNow.getHours()));
    setTransitionKind('period');
    setAnchorDateIso(todayIso);
    openCreateDock(todayIso, defaultHour, 0);

    if (router) {
      const nextQuery = new URLSearchParams(router.query);
      nextQuery.delete('new');
      const hasRemaining = Array.from(nextQuery.keys()).length > 0;
      router.replace(
        router.route === '/calendar' ? '/calendar' : router.route,
        hasRemaining ? { query: nextQuery } : undefined,
      );
    }
  }, [controlledNow, deepLinkNew, openCreateDock, router, todayIso]);

  const handleViewModeChange = useCallback((nextView: CalendarViewMode) => {
    setTransitionKind('view');
    setViewMode(nextView);
  }, []);

  const handleStepPeriod = useCallback(
    (direction: -1 | 1) => {
      setTransitionKind('period');
      setPeriodDirection(direction);
      const stepDays = viewMode === 'day' ? 1 : 7;
      setAnchorDateIso((current) => addDaysToDateIso(current, direction * stepDays));
    },
    [viewMode],
  );

  const handleJumpToday = useCallback(() => {
    setTransitionKind('period');
    setPeriodDirection(anchorDateIso > todayIso ? -1 : 1);
    setAnchorDateIso(todayIso);
  }, [anchorDateIso, todayIso]);

  const handleJumpToDate = useCallback(
    (date: Date) => {
      const nextIso = toLocalDateIso(date);
      setTransitionKind('period');
      setPeriodDirection(nextIso < anchorDateIso ? -1 : 1);
      setAnchorDateIso(nextIso);
      setPeriodJumpOpen(false);
    },
    [anchorDateIso],
  );

  const handleQuickAddClick = useCallback(() => {
    if (dockRef.current?.mode === 'create') {
      closeDock();
      return;
    }
    const currentNow = controlledNow ?? new Date();
    const defaultHour = Math.max(GRID_START_HOUR, Math.min(GRID_END_HOUR, currentNow.getHours()));
    openCreateDock(anchorDateIso, defaultHour, 0);
  }, [anchorDateIso, closeDock, controlledNow, openCreateDock]);

  const handleDeleteEvent = useCallback(
    (eventId: string) => {
      const snapshot = events.find((item) => item.id === eventId) ?? null;
      deleteEvent(eventId);
      closeDock();
      if (snapshot) {
        pushToast({
          title: copy.eventDeleted,
          tone: 'neutral',
          duration: UNDO_TOAST_DURATION_MS,
          action: {
            label: copy.undoAction,
            onClick: () => {
              reinsertEvent(snapshot);
            },
          },
        });
      }
    },
    [closeDock, copy.eventDeleted, copy.undoAction, deleteEvent, events, pushToast, reinsertEvent],
  );

  const handleDragCommit = useCallback(
    ({
      event,
      occurrenceDateIso,
      mode,
      nextDateIso,
      nextStartHour,
      nextStartMinute,
      nextDurationMinutes,
    }: CalendarDragCommitPayload) => {
      const previousSnapshot = {
        dateIso: event.dateIso,
        startHour: event.startHour,
        startMinute: event.startMinute,
        durationMinutes: event.durationMinutes,
        allDay: false,
      };

      const dayDelta = mode === 'move' ? diffDateIsoDays(occurrenceDateIso, nextDateIso) : 0;
      const nextMasterDateIso =
        dayDelta === 0 ? event.dateIso : addDaysToDateIso(event.dateIso, dayDelta);

      updateEvent(event.id, {
        dateIso: nextMasterDateIso,
        startHour: nextStartHour,
        startMinute: nextStartMinute,
        durationMinutes: nextDurationMinutes,
        allDay: false,
      });

      const nextRange = formatMinutesTimeRange(
        nextStartHour * 60 + nextStartMinute,
        nextDurationMinutes,
      );
      const nextDateLabel = formatCompactDateLabel(nextDateIso, todayIso, locale);
      const announcement =
        mode === 'resize'
          ? copy.announceDurationUpdated(event.title, nextRange)
          : copy.announceEventRescheduled(event.title, nextDateLabel, nextRange);

      setLiveAnnouncement(announcement);
      if (typeof window !== 'undefined') {
        if (liveAnnouncementTimerRef.current !== undefined) {
          window.clearTimeout(liveAnnouncementTimerRef.current);
        }
        liveAnnouncementTimerRef.current = window.setTimeout(() => {
          setLiveAnnouncement('');
          liveAnnouncementTimerRef.current = undefined;
        }, 4000);
      }

      pushToast({
        title: mode === 'resize' ? copy.durationUpdated : copy.eventRescheduled,
        tone: 'neutral',
        duration: UNDO_TOAST_DURATION_MS,
        action: {
          label: copy.undoAction,
          onClick: () => {
            updateEvent(event.id, previousSnapshot);
          },
        },
      });
    },
    [copy, locale, pushToast, todayIso, updateEvent],
  );

  const { dragPreview, handleEventPointerDown, consumeClickSuppression, clearClickSuppression } =
    useCalendarEventDrag({
      surfaceRef,
      visibleDays,
      enabled: viewMode !== 'agenda',
      onCommit: handleDragCommit,
    });

  const handleSlotCreateRange = useCallback(
    ({ dateIso, startHour, startMinute, durationMinutes }: CalendarSlotCreateCommitPayload) => {
      openCreateDock(dateIso, startHour, startMinute, durationMinutes);
    },
    [openCreateDock],
  );

  const { createPreview, handleSlotPointerDown, consumeSlotClickSuppression } =
    useCalendarSlotDragCreate({
      surfaceRef,
      enabled: viewMode !== 'agenda',
      onCreateRange: handleSlotCreateRange,
    });

  const handleEventBlockKeyDown = useCallback(
    (keyEvent: ReactKeyboardEvent<HTMLButtonElement>, occurrence: MaterializedCalendarEvent) => {
      const event = occurrence.masterEvent;
      if (keyEvent.key === 'Enter' || keyEvent.key === ' ') {
        clearClickSuppression();
        return;
      }

      if (keyEvent.metaKey || keyEvent.ctrlKey || isAllDayEvent(event)) {
        return;
      }

      const origStartMinutes = event.startHour * 60 + event.startMinute;
      const origDuration = event.durationMinutes;

      if (keyEvent.altKey && !keyEvent.shiftKey) {
        if (keyEvent.key === 'ArrowUp' || keyEvent.key === 'ArrowDown') {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          const delta = keyEvent.key === 'ArrowUp' ? -KEYBOARD_SNAP_MINUTES : KEYBOARD_SNAP_MINUTES;
          const maxStart =
            Math.floor(Math.max(0, DAY_TOTAL_MINUTES - origDuration) / KEYBOARD_SNAP_MINUTES) *
            KEYBOARD_SNAP_MINUTES;
          const nextStartMinutes = Math.max(0, Math.min(maxStart, origStartMinutes + delta));
          if (nextStartMinutes === origStartMinutes) {
            return;
          }
          handleDragCommit({
            event,
            occurrenceDateIso: occurrence.dateIso,
            mode: 'move',
            nextDateIso: occurrence.dateIso,
            nextStartHour: Math.floor(nextStartMinutes / 60),
            nextStartMinute: (nextStartMinutes % 60) as CalendarEventMinute,
            nextDurationMinutes: origDuration,
          });
          return;
        }

        if (keyEvent.key === 'ArrowLeft' || keyEvent.key === 'ArrowRight') {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          const deltaDays: -1 | 1 = keyEvent.key === 'ArrowLeft' ? -1 : 1;
          const nextOccurrenceDateIso = addDaysToDateIso(occurrence.dateIso, deltaDays);
          if (!visibleDays.some((day) => day.dateIso === nextOccurrenceDateIso)) {
            setTransitionKind('period');
            setPeriodDirection(deltaDays);
            setAnchorDateIso(nextOccurrenceDateIso);
          }
          handleDragCommit({
            event,
            occurrenceDateIso: occurrence.dateIso,
            mode: 'move',
            nextDateIso: nextOccurrenceDateIso,
            nextStartHour: event.startHour,
            nextStartMinute: event.startMinute,
            nextDurationMinutes: origDuration,
          });
          if (typeof window !== 'undefined') {
            window.requestAnimationFrame(() => {
              const surface = surfaceRef.current;
              if (!surface) {
                return;
              }
              const targetKey = `${event.id}::${nextOccurrenceDateIso}`;
              const movedBlock =
                Array.from(surface.querySelectorAll<HTMLElement>('[data-occurrence-key]')).find(
                  (node) => node.dataset.occurrenceKey === targetKey,
                ) ??
                Array.from(surface.querySelectorAll<HTMLElement>('[data-event-id]')).find(
                  (node) => node.dataset.eventId === event.id,
                );
              movedBlock?.focus();
            });
          }
          return;
        }
      }

      if (keyEvent.shiftKey && !keyEvent.altKey) {
        if (keyEvent.key === 'ArrowUp' || keyEvent.key === 'ArrowDown') {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          const delta = keyEvent.key === 'ArrowUp' ? -KEYBOARD_SNAP_MINUTES : KEYBOARD_SNAP_MINUTES;
          const maxDuration = Math.max(
            KEYBOARD_MIN_DURATION_MINUTES,
            Math.min(DAY_TOTAL_MINUTES - origStartMinutes, KEYBOARD_MAX_TIMED_DURATION_MINUTES),
          );
          const snappedMaxDuration =
            Math.floor(maxDuration / KEYBOARD_SNAP_MINUTES) * KEYBOARD_SNAP_MINUTES;
          const nextDurationMinutes = Math.max(
            KEYBOARD_MIN_DURATION_MINUTES,
            Math.min(snappedMaxDuration, origDuration + delta),
          );
          if (nextDurationMinutes === origDuration) {
            return;
          }
          handleDragCommit({
            event,
            occurrenceDateIso: occurrence.dateIso,
            mode: 'resize',
            nextDateIso: occurrence.dateIso,
            nextStartHour: event.startHour,
            nextStartMinute: event.startMinute,
            nextDurationMinutes,
          });
        }
      }
    },
    [clearClickSuppression, handleDragCommit, visibleDays],
  );

  // Workspace keyboard shortcuts: T (Today), D (Day), W (Week), A (Agenda), C (Create), [ / ] (Prev / Next)
  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      if (isEditableTarget(event.target) || periodJumpOpen || hasOpenModalOrPopover()) {
        return;
      }

      if (event.key === '[') {
        event.preventDefault();
        handleStepPeriod(-1);
        return;
      }
      if (event.key === ']') {
        event.preventDefault();
        handleStepPeriod(1);
        return;
      }

      const lower = event.key.toLowerCase();
      if (lower === 't') {
        event.preventDefault();
        handleJumpToday();
      } else if (lower === 'd') {
        event.preventDefault();
        handleViewModeChange('day');
      } else if (lower === 'w') {
        event.preventDefault();
        handleViewModeChange('week');
      } else if (lower === 'a') {
        event.preventDefault();
        handleViewModeChange('agenda');
      } else if (lower === 'c') {
        event.preventDefault();
        const currentNow = controlledNow ?? new Date();
        const defaultHour = Math.max(
          GRID_START_HOUR,
          Math.min(GRID_END_HOUR, currentNow.getHours()),
        );
        openCreateDock(anchorDateIso, defaultHour, 0);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    anchorDateIso,
    controlledNow,
    handleJumpToday,
    handleStepPeriod,
    handleViewModeChange,
    openCreateDock,
    periodJumpOpen,
  ]);

  const hasAnyScheduledItems =
    (showEvents && events.length > 0) || (showTasks && calendarTasks.length > 0);
  const stageKey =
    viewMode === 'agenda'
      ? `agenda-${weekDays[0]?.dateIso ?? anchorDateIso}`
      : `${viewMode}-${visibleDays[0]?.dateIso ?? anchorDateIso}`;
  const stageVariants = transitionKind === 'view' ? viewSwitchVariants : periodSlideVariants;

  const renderOverdueStrip = (): ReactNode => {
    if (!showTasks || overdueTasks.length === 0) {
      return null;
    }
    return (
      <div
        className="cedar-cal-overdue"
        data-testid="calendar-overdue-strip"
        data-expanded={overdueExpanded ? 'true' : undefined}
      >
        <button
          type="button"
          className="cedar-cal-overdue__toggle"
          aria-expanded={overdueExpanded}
          aria-controls={overdueListId}
          onClick={() => setOverdueExpanded((prev) => !prev)}
        >
          <ChevronDown
            size={14}
            strokeWidth={1.7}
            className="cedar-cal-overdue__chevron"
            aria-hidden="true"
          />
          <span className="cedar-cal-overdue__dot" aria-hidden="true" />
          <span className="cedar-cal-overdue__label">{copy.overdueLabel(overdueTasks.length)}</span>
        </button>

        <div id={overdueListId} className="cedar-cal-overdue__body" hidden={!overdueExpanded}>
          <ul className="cedar-cal-overdue__list">
            {overdueTasks.map((entry) => {
              const isSelected = dock?.mode === 'task' && dock.taskId === entry.id;
              const compactDate = formatCompactDateLabel(entry.dateIso, todayIso, locale);
              const dueMeta = entry.hasTime
                ? `${compactDate} · ${formatEventTime24(entry.startHour, entry.startMinute)}`
                : compactDate;
              return (
                <li key={`overdue:${entry.id}`} className="cedar-cal-overdue__item">
                  <button
                    type="button"
                    data-item-kind="task"
                    data-overdue="true"
                    data-task-id={entry.id}
                    data-selected={isSelected ? 'true' : undefined}
                    className="cedar-cal-overdue__task cedar-pressable"
                    onClick={() => openTaskDock(entry.id)}
                  >
                    <Circle
                      size={12}
                      strokeWidth={1.7}
                      className="cedar-cal-overdue__task-icon"
                      aria-hidden="true"
                    />
                    <span className="cedar-cal-overdue__task-title">{entry.task.title}</span>
                    <span className="cedar-cal-overdue__task-date cedar-tabular">{dueMeta}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    );
  };

  return (
    <section
      className={cn('cedar-cal-layout', className)}
      data-dock-open={dock !== null ? 'true' : undefined}
      data-dragging-mode={dragPreview ? dragPreview.mode : createPreview ? 'create' : undefined}
      aria-label={t('nav.calendar')}
      data-testid="calendar-route"
    >
      <div className="cedar-cal-layout__main">
        {/* ── Clean Architectural Top Bar ──────────────────────── */}
        <header className="cedar-cal-topbar">
          <div className="cedar-cal-topbar__heading">
            <h1 className="cedar-cal-topbar__title">{t('nav.calendar')}</h1>
            {(() => {
              const periodTriggerButton = (
                <button
                  type="button"
                  className="cedar-cal-topbar__period cedar-tabular cedar-pressable"
                  data-testid="calendar-period-label"
                  aria-label={monthHeading}
                  aria-haspopup="dialog"
                  aria-expanded={periodJumpOpen}
                  data-state={periodJumpOpen ? 'open' : 'closed'}
                  onPointerEnter={() => void loadCalendarPeriodJumpPopover()}
                  onFocus={() => void loadCalendarPeriodJumpPopover()}
                  onClick={() => {
                    setPeriodJumpMounted(true);
                    setPeriodJumpOpen(true);
                  }}
                >
                  <span>{monthHeading}</span>
                  <ChevronDown size={12} strokeWidth={1.7} aria-hidden="true" />
                </button>
              );

              if (!periodJumpMounted) {
                return periodTriggerButton;
              }

              return (
                <Suspense fallback={periodTriggerButton}>
                  <LazyCalendarPeriodJumpPopover
                    open={periodJumpOpen}
                    onOpenChange={setPeriodJumpOpen}
                    monthHeading={monthHeading}
                    anchorDateIso={anchorDateIso}
                    referenceNow={referenceNow}
                    locale={locale}
                    onSelectDate={handleJumpToDate}
                  />
                </Suspense>
              );
            })()}
          </div>

          <div className="cedar-cal-topbar__controls">
            <fieldset className="cedar-cal-stepper" aria-label={monthHeading}>
              <button
                type="button"
                aria-label={copy.prevPeriod}
                className="cedar-cal-stepper__btn cedar-pressable"
                onClick={() => handleStepPeriod(-1)}
              >
                <ChevronLeft size={15} strokeWidth={1.5} aria-hidden="true" />
              </button>
              <button
                type="button"
                data-active={anchorDateIso === todayIso ? 'true' : undefined}
                className="cedar-cal-stepper__today cedar-pressable"
                onClick={handleJumpToday}
              >
                {copy.goToday}
              </button>
              <button
                type="button"
                aria-label={copy.nextPeriod}
                className="cedar-cal-stepper__btn cedar-pressable"
                onClick={() => handleStepPeriod(1)}
              >
                <ChevronRight size={15} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </fieldset>

            <SegmentedTabs
              aria-label={copy.viewSwitchLabel}
              mode="radiogroup"
              size="sm"
              options={viewOptions}
              value={viewMode}
              onValueChange={handleViewModeChange}
              layoutId="cedar-calendar-workspace-view"
            />

            <fieldset
              className="cedar-cal-layers"
              aria-label={copy.layersGroupLabel}
              data-testid="calendar-layer-filters"
            >
              <Chip
                size="sm"
                tone="subtle"
                active={showEvents}
                icon={<CalendarIcon size={12} strokeWidth={1.5} aria-hidden="true" />}
                data-testid="calendar-layer-events"
                className="cedar-cal-layers__chip"
                onClick={() => setShowEvents((prev) => !prev)}
              >
                {copy.eventsLayerLabel}
              </Chip>
              <Chip
                size="sm"
                tone="subtle"
                active={showTasks}
                icon={<CheckCircle2 size={12} strokeWidth={1.5} aria-hidden="true" />}
                data-testid="calendar-layer-tasks"
                className="cedar-cal-layers__chip"
                onClick={() => setShowTasks((prev) => !prev)}
              >
                {copy.tasksLayerLabel}
              </Chip>
            </fieldset>

            {activeGoogleConnection !== null ? (
              <button
                type="button"
                aria-label={copy.syncGoogleCalendar}
                title={copy.syncGoogleCalendar}
                aria-busy={isSyncingGoogle || undefined}
                disabled={isSyncingGoogle}
                data-syncing={isSyncingGoogle ? 'true' : undefined}
                data-testid="calendar-google-sync-btn"
                className="cedar-cal-sync-btn cedar-pressable"
                onClick={() => void handleSyncGoogleCalendar()}
              >
                <RefreshCw
                  size={15}
                  strokeWidth={1.5}
                  className={cn(
                    'cedar-cal-sync-btn__icon',
                    isSyncingGoogle && 'cedar-cal-sync-btn__icon--spinning',
                  )}
                  aria-hidden="true"
                />
              </button>
            ) : showConnectGoogleCta ? (
              <button
                type="button"
                data-testid="calendar-google-connect-btn"
                className="cedar-cal-connect-btn cedar-pressable"
                onClick={handleNavigateReconnect}
              >
                <Link2 size={14} strokeWidth={1.5} aria-hidden="true" />
                <span>{copy.connectGoogle}</span>
              </button>
            ) : null}

            <button
              type="button"
              aria-label={copy.newEvent}
              aria-expanded={dock?.mode === 'create'}
              className="cedar-cal-add-btn cedar-pressable"
              onPointerEnter={() => void loadCalendarEventDock()}
              onFocus={() => void loadCalendarEventDock()}
              onClick={handleQuickAddClick}
            >
              <Plus size={16} strokeWidth={1.85} aria-hidden="true" />
            </button>
          </div>
        </header>

        {needsReauthConnection !== null ? (
          <output
            className="cedar-cal-reauth-banner cedar-flow-in"
            data-testid="calendar-reauth-banner"
          >
            <span className="cedar-cal-reauth-banner__copy">
              <AlertCircle size={15} strokeWidth={1.5} aria-hidden="true" />
              <span>{copy.googleReauthBanner}</span>
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              pill
              onClick={handleNavigateReconnect}
            >
              {copy.googleReconnect}
            </Button>
          </output>
        ) : null}

        {/* ── Main Schedule Surface ────────────────────────────── */}
        <div
          ref={surfaceRef}
          className="cedar-cal-surface cedar-scroll-contain"
          data-testid="calendar-surface"
          data-view={viewMode}
        >
          <AnimatePresence mode="wait" initial={false} custom={periodDirection}>
            {viewMode === 'agenda' ? (
              <m.div
                key={stageKey}
                className="cedar-cal-agenda"
                data-testid="calendar-agenda-view"
                custom={periodDirection}
                variants={stageVariants}
                initial="enter"
                animate="center"
                exit="exit"
              >
                {renderOverdueStrip()}

                {agendaGroups.length === 0 ? (
                  <div className="cedar-quiet-empty cedar-quiet-empty--page cedar-flow-in">
                    <span className="cedar-quiet-empty__icon" aria-hidden="true">
                      <CalendarIcon size={18} strokeWidth={1.5} />
                    </span>
                    <p className="cedar-quiet-empty__title">{t('calendar.emptyTitle')}</p>
                    <p className="cedar-quiet-empty__body">{t('calendar.emptyBody')}</p>
                    <button
                      type="button"
                      className="cedar-quiet-empty__cta cedar-pressable"
                      onClick={() => openCreateDock(anchorDateIso, 10, 0)}
                    >
                      <Plus size={14} strokeWidth={1.6} aria-hidden="true" />
                      <span>{copy.newEvent}</span>
                    </button>
                  </div>
                ) : (
                  <div className="cedar-cal-agenda__groups">
                    {agendaGroups.map((group, groupIndex) => {
                      const style: StaggerStyle = { '--stagger-index': Math.min(groupIndex, 6) };
                      return (
                        <section
                          key={group.dateIso}
                          style={style}
                          aria-label={group.heading}
                          className="cedar-cal-agenda__group cedar-flow-in"
                        >
                          <header className="cedar-cal-agenda__group-header">
                            <h2
                              className="cedar-cal-agenda__day-heading"
                              data-today={group.isToday ? 'true' : undefined}
                            >
                              {group.heading}
                            </h2>
                            <span className="cedar-cal-agenda__count cedar-tabular">
                              {group.items.length}
                            </span>
                          </header>

                          <ul className="cedar-cal-agenda__list">
                            {group.items.map((item) => {
                              if (item.kind === 'event') {
                                const { occurrence } = item;
                                const event = occurrence.masterEvent;
                                const allDay = isAllDayEvent(event);
                                const isSelected =
                                  dock?.mode === 'edit' && dock.eventId === event.id;
                                const timeText = allDay
                                  ? copy.allDayLabel
                                  : formatTimeRange(
                                      event.startHour,
                                      event.startMinute,
                                      event.durationMinutes,
                                    );
                                const spanLabel =
                                  occurrence.spanTotalDays > 1
                                    ? copy.spanDayLabel(
                                        occurrence.spanDayNumber,
                                        occurrence.spanTotalDays,
                                      )
                                    : null;
                                const ariaLabel = occurrence.isRecurring
                                  ? `${timeText} ${event.title}${spanLabel ? ` ${spanLabel}` : ''}${event.location ? ` ${event.location}` : ''} · ${copy.recurringLabel}`
                                  : undefined;
                                return (
                                  <li key={item.key} className="cedar-cal-agenda__list-item">
                                    <button
                                      type="button"
                                      aria-label={ariaLabel}
                                      data-event-id={event.id}
                                      data-occurrence-key={occurrence.occurrenceKey}
                                      data-recurring={occurrence.isRecurring ? 'true' : undefined}
                                      data-span-days={
                                        occurrence.spanTotalDays > 1
                                          ? String(occurrence.spanTotalDays)
                                          : undefined
                                      }
                                      data-span-day={
                                        occurrence.spanTotalDays > 1
                                          ? String(occurrence.spanDayNumber)
                                          : undefined
                                      }
                                      data-tone={event.colorTone ?? 'accent'}
                                      data-all-day={allDay ? 'true' : undefined}
                                      data-selected={isSelected ? 'true' : undefined}
                                      data-item-kind="event"
                                      className="cedar-cal-agenda__row cedar-pressable"
                                      onClick={() => openEditDock(event)}
                                    >
                                      <span
                                        className="cedar-cal-agenda__rail"
                                        data-tone={event.colorTone ?? 'accent'}
                                        aria-hidden="true"
                                      />
                                      <span className="cedar-cal-agenda__time cedar-tabular">
                                        {timeText}
                                      </span>
                                      <span className="cedar-cal-agenda__copy">
                                        <span className="cedar-cal-agenda__title-row">
                                          <span className="cedar-cal-agenda__title">
                                            {event.title}
                                          </span>
                                          {occurrence.isRecurring ? (
                                            <Repeat
                                              size={11}
                                              strokeWidth={1.65}
                                              className="cedar-cal-repeat-icon"
                                              aria-hidden="true"
                                            />
                                          ) : null}
                                          {spanLabel ? (
                                            <span className="cedar-cal-span-badge cedar-tabular">
                                              {spanLabel}
                                            </span>
                                          ) : null}
                                        </span>
                                        {event.location ? (
                                          <span className="cedar-cal-agenda__meta">
                                            <MapPin
                                              size={12}
                                              strokeWidth={1.5}
                                              aria-hidden="true"
                                            />
                                            <span>{event.location}</span>
                                          </span>
                                        ) : null}
                                      </span>
                                    </button>
                                  </li>
                                );
                              }

                              const { taskEntry } = item;
                              const isDone = taskEntry.task.status === 'done';
                              const isSelected =
                                dock?.mode === 'task' && dock.taskId === taskEntry.id;
                              return (
                                <li key={item.key} className="cedar-cal-agenda__list-item">
                                  <div
                                    data-item-kind="task"
                                    data-all-day={!taskEntry.hasTime ? 'true' : undefined}
                                    data-done={isDone ? 'true' : undefined}
                                    data-selected={isSelected ? 'true' : undefined}
                                    className="cedar-cal-agenda__row cedar-cal-agenda__row--task"
                                  >
                                    <button
                                      type="button"
                                      aria-label={
                                        isDone
                                          ? `${copy.markPending}: ${taskEntry.task.title}`
                                          : `${copy.markDone}: ${taskEntry.task.title}`
                                      }
                                      className="cedar-cal-agenda__task-toggle cedar-pressable"
                                      onClick={() => toggleTaskDone(taskEntry.id)}
                                    >
                                      {isDone ? (
                                        <CheckCircle2
                                          size={15}
                                          strokeWidth={1.6}
                                          aria-hidden="true"
                                        />
                                      ) : (
                                        <Circle size={15} strokeWidth={1.6} aria-hidden="true" />
                                      )}
                                    </button>
                                    <span className="cedar-cal-agenda__time cedar-tabular">
                                      {taskEntry.hasTime
                                        ? formatEventTime24(
                                            taskEntry.startHour,
                                            taskEntry.startMinute,
                                          )
                                        : copy.anytimeLabel}
                                    </span>
                                    <button
                                      type="button"
                                      className="cedar-cal-agenda__task-open"
                                      onClick={() => openTaskDock(taskEntry.id)}
                                    >
                                      <span
                                        className={cn(
                                          'cedar-cal-agenda__title',
                                          isDone && 'cedar-cal-agenda__title--done',
                                        )}
                                      >
                                        {taskEntry.task.title}
                                      </span>
                                      <span className="cedar-cal-agenda__task-tag">
                                        {copy.taskBadge}
                                      </span>
                                    </button>
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        </section>
                      );
                    })}
                  </div>
                )}
              </m.div>
            ) : (
              <m.div
                key={stageKey}
                ref={handleGridWrapRef}
                className="cedar-cal-grid-wrap"
                data-view={viewMode}
                custom={periodDirection}
                variants={stageVariants}
                initial="enter"
                animate="center"
                exit="exit"
              >
                {/* Sticky Top Stack: Day Headers + Overdue Tasks (Day & Week views) + Calm All-Day & Undated Tasks Strip */}
                <div className="cedar-cal-sticky-top">
                  <div className="cedar-cal-days-header" data-view={viewMode}>
                    <div className="cedar-cal-days-header__gutter" aria-hidden="true" />
                    {visibleDays.map((day) => (
                      <button
                        key={day.dateIso}
                        type="button"
                        data-date={day.dateIso}
                        data-today={day.isToday ? 'true' : undefined}
                        aria-label={`${copy.dayButtonPrefix} ${day.weekdayShort} ${day.dayNumber}`}
                        className="cedar-cal-day-header cedar-pressable"
                        onClick={() => {
                          setAnchorDateIso(day.dateIso);
                          if (viewMode === 'week') {
                            handleViewModeChange('day');
                          }
                        }}
                      >
                        <span className="cedar-cal-day-header__name">{day.weekdayShort}</span>
                        <span
                          className="cedar-cal-day-header__num cedar-tabular"
                          data-today={day.isToday ? 'true' : undefined}
                        >
                          {day.dayNumber}
                        </span>
                      </button>
                    ))}
                  </div>

                  {renderOverdueStrip()}

                  {hasVisibleAllDayItems ? (
                    <div
                      className="cedar-cal-allday-strip"
                      data-testid="calendar-allday-strip"
                      data-view={viewMode}
                    >
                      <div className="cedar-cal-allday-strip__gutter">
                        <span className="cedar-cal-allday-strip__label">{copy.allDayLabel}</span>
                      </div>
                      {visibleDays.map((day) => {
                        const dayAllDayEvents = allDayEventsByDay.get(day.dateIso) ?? [];
                        const dayUndatedTasks = undatedTasksByDay.get(day.dateIso) ?? [];
                        return (
                          <div
                            key={day.dateIso}
                            data-date={day.dateIso}
                            data-today={day.isToday ? 'true' : undefined}
                            className="cedar-cal-allday-strip__cell"
                          >
                            {dayAllDayEvents.map((occurrence) => {
                              const event = occurrence.masterEvent;
                              const isSelected = dock?.mode === 'edit' && dock.eventId === event.id;
                              const spanPosition = getSpanPosition(
                                occurrence.spanDayNumber,
                                occurrence.spanTotalDays,
                              );
                              const showSpanCue =
                                occurrence.spanTotalDays > 1 &&
                                (occurrence.spanDayNumber > 1 || viewMode === 'day');
                              const spanLabel = showSpanCue
                                ? copy.spanDayLabel(
                                    occurrence.spanDayNumber,
                                    occurrence.spanTotalDays,
                                  )
                                : null;
                              const ariaLabel = occurrence.isRecurring
                                ? `${event.title}${spanLabel ? ` ${spanLabel}` : ''} · ${copy.recurringLabel}`
                                : undefined;
                              return (
                                <button
                                  key={`allday-event:${occurrence.occurrenceKey}`}
                                  type="button"
                                  aria-label={ariaLabel}
                                  data-item-kind="event"
                                  data-all-day="true"
                                  data-event-id={event.id}
                                  data-occurrence-key={occurrence.occurrenceKey}
                                  data-recurring={occurrence.isRecurring ? 'true' : undefined}
                                  data-span-position={spanPosition}
                                  data-span-days={
                                    occurrence.spanTotalDays > 1
                                      ? String(occurrence.spanTotalDays)
                                      : undefined
                                  }
                                  data-span-day={
                                    occurrence.spanTotalDays > 1
                                      ? String(occurrence.spanDayNumber)
                                      : undefined
                                  }
                                  data-tone={event.colorTone ?? 'accent'}
                                  data-selected={isSelected ? 'true' : undefined}
                                  className="cedar-cal-allday-chip cedar-cal-allday-chip--event cedar-pressable"
                                  onClick={() => openEditDock(event)}
                                >
                                  <span className="cedar-cal-allday-chip__title">
                                    {event.title}
                                  </span>
                                  {occurrence.isRecurring ? (
                                    <Repeat
                                      size={11}
                                      strokeWidth={1.65}
                                      className="cedar-cal-repeat-icon"
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  {spanLabel ? (
                                    <span className="cedar-cal-span-badge cedar-tabular">
                                      {spanLabel}
                                    </span>
                                  ) : null}
                                </button>
                              );
                            })}

                            {dayUndatedTasks.map((taskEntry) => {
                              const isDone = taskEntry.task.status === 'done';
                              const isSelected =
                                dock?.mode === 'task' && dock.taskId === taskEntry.id;
                              return (
                                <button
                                  key={`allday-task:${taskEntry.id}`}
                                  type="button"
                                  data-item-kind="task"
                                  data-all-day="true"
                                  data-task-id={taskEntry.id}
                                  data-done={isDone ? 'true' : undefined}
                                  data-selected={isSelected ? 'true' : undefined}
                                  className="cedar-cal-allday-chip cedar-cal-allday-chip--task cedar-pressable"
                                  onClick={() => openTaskDock(taskEntry.id)}
                                >
                                  {isDone ? (
                                    <CheckCircle2
                                      size={11}
                                      strokeWidth={1.75}
                                      className="cedar-cal-allday-chip__icon"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Circle
                                      size={11}
                                      strokeWidth={1.75}
                                      className="cedar-cal-allday-chip__icon"
                                      aria-hidden="true"
                                    />
                                  )}
                                  <span
                                    className={cn(
                                      'cedar-cal-allday-chip__title',
                                      isDone && 'cedar-cal-block__title--done',
                                    )}
                                  >
                                    {taskEntry.task.title}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                {/* Full 24h Time Grid Body (00:00 - 23:00) */}
                <div className="cedar-cal-grid-body" data-view={viewMode}>
                  {/* Left Time Gutter */}
                  <div className="cedar-cal-gutter" aria-hidden="true">
                    {GRID_HOURS.map((hour) => (
                      <div key={hour} className="cedar-cal-gutter__cell">
                        <span className="cedar-cal-gutter__label cedar-tabular">
                          {formatEventTime24(hour, 0)}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Day Columns */}
                  <div className="cedar-cal-columns" data-view={viewMode}>
                    {visibleDays.map((day) => {
                      const positionedItems = positionedItemsByDay.get(day.dateIso) ?? [];

                      return (
                        <div
                          key={day.dateIso}
                          data-date={day.dateIso}
                          data-today={day.isToday ? 'true' : undefined}
                          className="cedar-cal-day-col"
                        >
                          {/* Interactive Hour Slots (00:00..23:00) */}
                          {GRID_HOURS.map((hour) => {
                            const isCreatingSlot =
                              dock?.mode === 'create' &&
                              dock.dateIso === day.dateIso &&
                              dock.startHour === hour;
                            const hourLabel = formatEventTime24(hour, 0);
                            return (
                              <button
                                key={hour}
                                type="button"
                                data-date={day.dateIso}
                                data-hour={hour}
                                data-selected={isCreatingSlot ? 'true' : undefined}
                                data-testid={`calendar-slot-${day.dateIso}-${String(hour).padStart(2, '0')}`}
                                aria-label={`${copy.slotLabelPrefix} ${day.weekdayShort} ${day.dayNumber} ${hourLabel}`}
                                className="cedar-cal-slot"
                                onPointerDown={(pointerEvent) =>
                                  handleSlotPointerDown(pointerEvent, day.dateIso, hour)
                                }
                                onClick={() => {
                                  if (consumeSlotClickSuppression()) {
                                    return;
                                  }
                                  openCreateDock(day.dateIso, hour, 0);
                                }}
                              >
                                <span className="cedar-cal-slot__hint" aria-hidden="true">
                                  <Plus size={12} strokeWidth={1.6} />
                                </span>
                              </button>
                            );
                          })}

                          {/* Isolated Live Current-Time Hairline Indicator */}
                          {day.isToday ? (
                            <CurrentTimeIndicator controlledNow={controlledNow} />
                          ) : null}

                          {/* Positioned Calendar Events & Scheduled Tasks */}
                          {positionedItems.map((item) => {
                            const { style: positionStyle, isShort } = buildTimedBlockPositionStyle(
                              item.startMinutes,
                              item.durationMinutes,
                              item.colIndex,
                              item.colCount,
                              item.kind,
                            );

                            if (item.kind === 'event' && item.event && item.occurrence) {
                              const { event, occurrence } = item;
                              const isSelected = dock?.mode === 'edit' && dock.eventId === event.id;
                              const isDraggingThis =
                                dragPreview?.occurrenceKey === occurrence.occurrenceKey;
                              const timeText = formatEventTime24(
                                event.startHour,
                                event.startMinute,
                              );
                              const ariaLabel = occurrence.isRecurring
                                ? `${timeText} ${event.title}${event.location && event.durationMinutes >= 60 ? ` ${event.location}` : ''} · ${copy.recurringLabel}`
                                : undefined;
                              return (
                                <button
                                  key={item.key}
                                  type="button"
                                  style={positionStyle}
                                  aria-label={ariaLabel}
                                  aria-describedby={eventShortcutsHintId}
                                  data-item-kind="event"
                                  data-event-id={event.id}
                                  data-occurrence-key={occurrence.occurrenceKey}
                                  data-recurring={occurrence.isRecurring ? 'true' : undefined}
                                  data-tone={event.colorTone ?? 'accent'}
                                  data-selected={isSelected ? 'true' : undefined}
                                  data-short={isShort ? 'true' : undefined}
                                  data-dragging={isDraggingThis ? 'true' : undefined}
                                  className="cedar-cal-block cedar-cal-block--event cedar-pressable"
                                  onPointerDown={(pointerEvent) =>
                                    handleEventPointerDown(
                                      pointerEvent,
                                      event,
                                      'move',
                                      occurrence.dateIso,
                                      occurrence.occurrenceKey,
                                    )
                                  }
                                  onKeyDown={(keyEvent) =>
                                    handleEventBlockKeyDown(keyEvent, occurrence)
                                  }
                                  onClick={() => {
                                    if (consumeClickSuppression()) {
                                      return;
                                    }
                                    openEditDock(event);
                                  }}
                                >
                                  <span className="cedar-cal-block__time-row">
                                    <span className="cedar-cal-block__time cedar-tabular">
                                      {timeText}
                                    </span>
                                    {occurrence.isRecurring ? (
                                      <Repeat
                                        size={11}
                                        strokeWidth={1.65}
                                        className="cedar-cal-repeat-icon"
                                        aria-hidden="true"
                                      />
                                    ) : null}
                                  </span>
                                  <span className="cedar-cal-block__title">{event.title}</span>
                                  {event.location && event.durationMinutes >= 60 ? (
                                    <span className="cedar-cal-block__sub">{event.location}</span>
                                  ) : null}
                                  <span
                                    className="cedar-cal-block__resize-handle"
                                    data-resize-handle="true"
                                    aria-hidden="true"
                                    onPointerDown={(pointerEvent) => {
                                      pointerEvent.stopPropagation();
                                      handleEventPointerDown(
                                        pointerEvent,
                                        event,
                                        'resize',
                                        occurrence.dateIso,
                                        occurrence.occurrenceKey,
                                      );
                                    }}
                                  />
                                </button>
                              );
                            }

                            if (item.kind === 'task' && item.taskEntry) {
                              const { taskEntry } = item;
                              const isDone = taskEntry.task.status === 'done';
                              const isSelected =
                                dock?.mode === 'task' && dock.taskId === taskEntry.id;
                              return (
                                <div
                                  key={item.key}
                                  style={positionStyle}
                                  data-done={isDone ? 'true' : undefined}
                                  data-selected={isSelected ? 'true' : undefined}
                                  className="cedar-cal-block cedar-cal-block--task"
                                >
                                  <label className="cedar-cal-block__task-toggle cedar-pressable">
                                    <input
                                      type="checkbox"
                                      checked={isDone}
                                      aria-label={
                                        isDone
                                          ? `${copy.markPending}: ${taskEntry.task.title}`
                                          : `${copy.markDone}: ${taskEntry.task.title}`
                                      }
                                      data-testid={`calendar-task-toggle-${taskEntry.id}`}
                                      className="cedar-cal-block__task-check-input"
                                      onClick={(clickEvent) => clickEvent.stopPropagation()}
                                      onChange={() => toggleTaskDone(taskEntry.id)}
                                    />
                                    {isDone ? (
                                      <CheckCircle2
                                        size={12}
                                        strokeWidth={1.75}
                                        className="cedar-cal-block__task-icon"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <Circle
                                        size={12}
                                        strokeWidth={1.75}
                                        className="cedar-cal-block__task-icon"
                                        aria-hidden="true"
                                      />
                                    )}
                                  </label>
                                  <button
                                    type="button"
                                    data-item-kind="task"
                                    data-task-id={taskEntry.id}
                                    data-done={isDone ? 'true' : undefined}
                                    data-selected={isSelected ? 'true' : undefined}
                                    className="cedar-cal-block__task-open"
                                    onClick={() => openTaskDock(taskEntry.id)}
                                  >
                                    <span className="cedar-cal-block__time cedar-tabular">
                                      {formatEventTime24(
                                        taskEntry.startHour,
                                        taskEntry.startMinute,
                                      )}
                                    </span>
                                    <span
                                      className={cn(
                                        'cedar-cal-block__title',
                                        isDone && 'cedar-cal-block__title--done',
                                      )}
                                    >
                                      {taskEntry.task.title}
                                    </span>
                                  </button>
                                </div>
                              );
                            }

                            return null;
                          })}

                          {/* Snapped 15-Minute Drag / Resize Live Preview */}
                          {dragPreview !== null && dragPreview.dateIso === day.dateIso
                            ? (() => {
                                const { style: previewStyle, isShort: previewShort } =
                                  buildTimedBlockPositionStyle(
                                    dragPreview.startMinutes,
                                    dragPreview.durationMinutes,
                                    0,
                                    1,
                                    'event',
                                  );
                                return (
                                  <div
                                    aria-hidden="true"
                                    style={previewStyle}
                                    data-testid="calendar-drag-preview"
                                    data-drag-mode={dragPreview.mode}
                                    data-tone={dragPreview.colorTone}
                                    data-short={previewShort ? 'true' : undefined}
                                    className="cedar-cal-block cedar-cal-block--event cedar-cal-block--drag-preview"
                                  >
                                    <span
                                      className="cedar-cal-drag-badge cedar-tabular"
                                      data-testid="calendar-drag-badge"
                                      data-edge={dragPreview.startMinutes < 45 ? 'top' : undefined}
                                    >
                                      {formatMinutesTimeRange(
                                        dragPreview.startMinutes,
                                        dragPreview.durationMinutes,
                                      )}
                                    </span>
                                    <div className="cedar-cal-block__preview-inner">
                                      <span className="cedar-cal-block__time cedar-tabular">
                                        {formatMinutesTime24(dragPreview.startMinutes)}
                                      </span>
                                      <span className="cedar-cal-block__title">
                                        {dragPreview.title}
                                      </span>
                                    </div>
                                  </div>
                                );
                              })()
                            : null}
                          {/* Monochrome 15-Minute Drag-to-Create Ghost Range */}
                          {createPreview !== null && createPreview.dateIso === day.dateIso
                            ? (() => {
                                const { style: createStyle, isShort: createShort } =
                                  buildTimedBlockPositionStyle(
                                    createPreview.startMinutes,
                                    createPreview.durationMinutes,
                                    0,
                                    1,
                                    'event',
                                  );
                                const rangeText = formatMinutesTimeRange(
                                  createPreview.startMinutes,
                                  createPreview.durationMinutes,
                                );
                                const durationText = formatDurationChip(
                                  createPreview.durationMinutes,
                                );
                                return (
                                  <div
                                    aria-hidden="true"
                                    style={createStyle}
                                    data-testid="calendar-create-preview"
                                    data-short={createShort ? 'true' : undefined}
                                    className="cedar-cal-create-preview"
                                  >
                                    <span
                                      className="cedar-cal-create-preview__badge cedar-tabular"
                                      data-testid="calendar-create-badge"
                                      data-edge={
                                        createPreview.startMinutes < 45 ? 'top' : undefined
                                      }
                                    >
                                      <span>{rangeText}</span>
                                      <span className="cedar-cal-create-preview__duration">
                                        {durationText}
                                      </span>
                                    </span>
                                    <div className="cedar-cal-create-preview__inner">
                                      <span className="cedar-cal-create-preview__time cedar-tabular">
                                        {rangeText}
                                      </span>
                                      {!createShort ? (
                                        <span className="cedar-cal-create-preview__meta cedar-tabular">
                                          {durationText}
                                        </span>
                                      ) : null}
                                    </div>
                                  </div>
                                );
                              })()
                            : null}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Whisper-quiet empty footer when schedule has no events or scheduled tasks */}
                {!hasAnyScheduledItems ? (
                  <div className="cedar-cal-empty-strip" data-testid="calendar-quiet-empty">
                    <span className="cedar-cal-empty-strip__title">{t('calendar.emptyTitle')}</span>
                    <span className="cedar-cal-empty-strip__sep" aria-hidden="true">
                      ·
                    </span>
                    <span className="cedar-cal-empty-strip__body">{t('calendar.emptyBody')}</span>
                  </div>
                ) : null}
              </m.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* ── Isolated Event & Task Dock (Desktop GPU Slide / Mobile BottomSheet) ── */}
      {dockMounted || dock !== null ? (
        <Suspense fallback={null}>
          <LazyCalendarEventDock
            dock={dock}
            editingEvent={activeDockEvent}
            activeTask={activeDockTask}
            todayIso={todayIso}
            locale={locale}
            isNarrowViewport={isNarrowViewport}
            onClose={closeDock}
            onCreateEvent={handleCreateEvent}
            onUpdateEvent={updateEvent}
            onDeleteEvent={handleDeleteEvent}
            onToggleTaskDone={toggleTaskDone}
            onRescheduleTask={handleRescheduleTask}
          />
        </Suspense>
      ) : null}

      <span id={eventShortcutsHintId} className="sr-only">
        {copy.eventKeyboardHint}
      </span>

      <output
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-testid="calendar-drag-live-region"
      >
        {liveAnnouncement}
      </output>

      <ToastStack
        toasts={toasts}
        onDismiss={dismissToast}
        position="top-center"
        variant="pill"
        label={copy.notificationsLabel}
        dismissLabel={copy.dismissNotification}
      />
    </section>
  );
}

export default CalendarWorkspace;
