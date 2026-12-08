import type { CalendarConnectionSummary } from '@cedar/api-client';
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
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
  MapPin,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { AnimatePresence, type Variants, motion } from 'motion/react';
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isReduceMotionPreferred, sharedAxisSlideVariants } from '../../components/morph-motion';
import { useAuth } from '../../lib/auth-context';
import { LIVE_HINT_EVENT_NAME, useOptionalClients } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import { type RouterContextValue, useRouter } from '../../lib/router';
import { CalendarPickerSurface } from '../notes/DateTimePickers';
import { useWorkspaceTasks } from '../notes/useWorkspaceTasks';
import { CalendarEventDock } from './CalendarEventDock';
import './CalendarWorkspace.css';
import { CurrentTimeIndicator } from './CurrentTimeIndicator';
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
  formatMonthYearHeading,
  formatTimeRange,
  layoutDayItems,
  parseTaskTime,
  resolveTaskDueDateIso,
} from './calendar-format';
import {
  type CalendarEventMinute,
  type WorkspaceCalendarEvent,
  addDaysToDateIso,
  clampHour,
  formatEventTime24,
  isAllDayEvent,
  parseLocalDateIso,
  toLocalDateIso,
  useWorkspaceEvents,
} from './useWorkspaceEvents';

export { resolveTaskDueDateIso, type CalendarViewMode } from './calendar-format';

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
const OPEN_OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], dialog[open], [data-radix-popper-content-wrapper]';

const viewSwitchVariants: Variants = {
  enter: () => (isReduceMotionPreferred() ? { opacity: 0 } : { opacity: 0, scale: 0.985 }),
  center: () =>
    isReduceMotionPreferred()
      ? { opacity: 1, transition: { duration: 0.14 } }
      : {
          opacity: 1,
          scale: 1,
          transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] },
        },
  exit: () =>
    isReduceMotionPreferred()
      ? { opacity: 0, transition: { duration: 0.1 } }
      : {
          opacity: 0,
          scale: 0.985,
          transition: { duration: 0.15, ease: [0.4, 0, 1, 1] },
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

function useOptionalRouter(): RouterContextValue | null {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

export function CalendarWorkspace({
  now: controlledNow,
  initialView,
  className,
}: CalendarWorkspaceProps): ReactNode {
  const { t, locale } = useI18n();
  const { user, status } = useAuth();
  const clients = useOptionalClients();
  const apiClient = clients?.apiClient ?? null;
  const router = useOptionalRouter();
  const userId = user?.id ?? 'local';
  const isNarrowViewport = useIsNarrowViewport();
  const { toasts, push: pushToast, dismiss: dismissToast } = useToastQueue({ maxQueue: 5 });

  const { events, addEvent, updateEvent, deleteEvent, reinsertEvent } = useWorkspaceEvents(userId);
  const { tasks, toggleTaskDone } = useWorkspaceTasks(userId);

  const [calendarConnections, setCalendarConnections] = useState<
    readonly CalendarConnectionSummary[]
  >([]);
  const [isSyncingGoogle, setIsSyncingGoogle] = useState(false);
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
      return;
    }

    let cancelled = false;
    void apiClient.calendar
      .listConnections()
      .then((response) => {
        if (!cancelled && mountedRef.current) {
          setCalendarConnections(response.connections);
        }
      })
      .catch(() => {
        // Silently ignore connection check failures so the calendar remains calm and usable.
      });

    return () => {
      cancelled = true;
    };
  }, [apiClient, status]);

  const activeGoogleConnection = useMemo(
    () =>
      calendarConnections.find(
        (conn) => conn.providerId === 'google' && conn.status === 'active',
      ) ?? null,
    [calendarConnections],
  );

  const needsReauthConnection = useMemo(
    () => calendarConnections.find((conn) => conn.status === 'needs_reauth') ?? null,
    [calendarConnections],
  );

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
  const [dock, setDock] = useState<DockState>(null);

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const prevWasGridRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const dockRef = useRef<DockState>(dock);
  dockRef.current = dock;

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
            googleReauthBanner: 'Your Google Calendar connection expired',
            googleReconnect: 'Reconnect',
            googleSyncErrorTitle: 'Could not sync Google Calendar',
            googleSyncErrorBody: 'Check your connection and try again.',
            eventDeleted: 'Event deleted',
            undoAction: 'Undo',
            notificationsLabel: 'Notifications',
            dismissNotification: 'Dismiss notification',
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
            googleReauthBanner: 'Tu conexión con Google Calendar venció',
            googleReconnect: 'Reconectar',
            googleSyncErrorTitle: 'No se pudo sincronizar Google Calendar',
            googleSyncErrorBody: 'Revisa tu conexión e inténtalo de nuevo.',
            eventDeleted: 'Evento eliminado',
            undoAction: 'Deshacer',
            notificationsLabel: 'Notificaciones',
            dismissNotification: 'Cerrar notificación',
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

  const { allDayEventsByDay, timedEventsByDay } = useMemo(() => {
    const allDayMap = new Map<string, WorkspaceCalendarEvent[]>();
    const timedMap = new Map<string, WorkspaceCalendarEvent[]>();
    for (const event of events) {
      const target = isAllDayEvent(event) ? allDayMap : timedMap;
      const list = target.get(event.dateIso);
      if (list) {
        list.push(event);
      } else {
        target.set(event.dateIso, [event]);
      }
    }
    return { allDayEventsByDay: allDayMap, timedEventsByDay: timedMap };
  }, [events]);

  const { undatedTasksByDay, timedTasksByDay } = useMemo(() => {
    const undatedMap = new Map<string, CalendarTaskEntry[]>();
    const timedMap = new Map<string, CalendarTaskEntry[]>();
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
  }, [calendarTasks]);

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
    const minIso = weekStartIso < todayIso ? weekStartIso : todayIso;

    type AgendaEntry =
      | {
          readonly key: string;
          readonly kind: 'event';
          readonly dateIso: string;
          readonly sortMinutes: number;
          readonly event: WorkspaceCalendarEvent;
        }
      | {
          readonly key: string;
          readonly kind: 'task';
          readonly dateIso: string;
          readonly sortMinutes: number;
          readonly taskEntry: CalendarTaskEntry;
        };

    const all: AgendaEntry[] = [];
    for (const event of events) {
      if (event.dateIso >= minIso) {
        all.push({
          key: `event:${event.id}`,
          kind: 'event',
          dateIso: event.dateIso,
          sortMinutes: isAllDayEvent(event) ? -2 : event.startHour * 60 + event.startMinute,
          event,
        });
      }
    }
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
  }, [calendarTasks, events, locale, todayIso, weekDays]);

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
    (dateIso: string, startHour: number, startMinute: CalendarEventMinute = 0) => {
      captureTriggerFocus();
      const clamped = clampHour(startHour);
      setDock({ mode: 'create', dateIso, startHour: clamped, startMinute });
    },
    [captureTriggerFocus],
  );

  const openEditDock = useCallback(
    (event: WorkspaceCalendarEvent) => {
      captureTriggerFocus();
      setDock({ mode: 'edit', eventId: event.id });
    },
    [captureTriggerFocus],
  );

  const openTaskDock = useCallback(
    (taskId: string) => {
      captureTriggerFocus();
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

  // Frame working day immediately on mount and when switching into Day/Week grid view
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
    prevWasGridRef.current = true;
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
  }, [controlledNow, viewMode]);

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

  const hasAnyScheduledItems = events.length > 0 || calendarTasks.length > 0;
  const stageKey =
    viewMode === 'agenda'
      ? `agenda-${weekDays[0]?.dateIso ?? anchorDateIso}`
      : `${viewMode}-${visibleDays[0]?.dateIso ?? anchorDateIso}`;
  const stageVariants = transitionKind === 'view' ? viewSwitchVariants : sharedAxisSlideVariants;

  return (
    <section
      className={cn('cedar-cal-layout', className)}
      data-dock-open={dock !== null ? 'true' : undefined}
      aria-label={t('nav.calendar')}
      data-testid="calendar-route"
    >
      <div className="cedar-cal-layout__main">
        {/* ── Clean Architectural Top Bar ──────────────────────── */}
        <header className="cedar-cal-topbar">
          <div className="cedar-cal-topbar__heading">
            <h1 className="cedar-cal-topbar__title">{t('nav.calendar')}</h1>
            <Popover open={periodJumpOpen} onOpenChange={setPeriodJumpOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="cedar-cal-topbar__period cedar-tabular cedar-pressable"
                  data-testid="calendar-period-label"
                  aria-label={monthHeading}
                >
                  <span>{monthHeading}</span>
                  <ChevronDown size={12} strokeWidth={1.7} aria-hidden="true" />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                sideOffset={8}
                width="auto"
                compact
                aria-label={monthHeading}
                className="cedar-date-popover"
              >
                <CalendarPickerSurface
                  key={periodJumpOpen ? `${anchorDateIso}-jump` : 'closed'}
                  selectedDate={parseLocalDateIso(anchorDateIso)}
                  today={referenceNow}
                  locale={locale}
                  onSelectDate={handleJumpToDate}
                />
              </PopoverContent>
            </Popover>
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
              size="sm"
              options={viewOptions}
              value={viewMode}
              onValueChange={handleViewModeChange}
              layoutId="cedar-calendar-workspace-view"
            />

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
            ) : null}

            <button
              type="button"
              aria-label={copy.newEvent}
              aria-expanded={dock?.mode === 'create'}
              className="cedar-cal-add-btn cedar-pressable"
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
          {viewMode === 'agenda' ? (
            <motion.div
              key={stageKey}
              className="cedar-cal-agenda"
              data-testid="calendar-agenda-view"
              custom={periodDirection}
              variants={stageVariants}
              initial="enter"
              animate="center"
            >
              {agendaGroups.length === 0 ? (
                <div className="cedar-quiet-empty cedar-quiet-empty--page cedar-flow-in">
                  <CalendarIcon size={18} strokeWidth={1.5} aria-hidden="true" />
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
                              const { event } = item;
                              const allDay = isAllDayEvent(event);
                              const isSelected = dock?.mode === 'edit' && dock.eventId === event.id;
                              return (
                                <li key={item.key} className="cedar-cal-agenda__list-item">
                                  <button
                                    type="button"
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
                                      {allDay
                                        ? copy.allDayLabel
                                        : formatTimeRange(
                                            event.startHour,
                                            event.startMinute,
                                            event.durationMinutes,
                                          )}
                                    </span>
                                    <span className="cedar-cal-agenda__copy">
                                      <span className="cedar-cal-agenda__title">{event.title}</span>
                                      {event.location ? (
                                        <span className="cedar-cal-agenda__meta">
                                          <MapPin size={12} strokeWidth={1.5} aria-hidden="true" />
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
            </motion.div>
          ) : (
            <motion.div
              key={stageKey}
              className="cedar-cal-grid-wrap"
              data-view={viewMode}
              custom={periodDirection}
              variants={stageVariants}
              initial="enter"
              animate="center"
              exit="exit"
            >
              {/* Sticky Top Stack: Day Headers + Calm All-Day & Undated Tasks Strip */}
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
                          {dayAllDayEvents.map((event) => {
                            const isSelected = dock?.mode === 'edit' && dock.eventId === event.id;
                            return (
                              <button
                                key={`allday-event:${event.id}`}
                                type="button"
                                data-item-kind="event"
                                data-all-day="true"
                                data-event-id={event.id}
                                data-tone={event.colorTone ?? 'accent'}
                                data-selected={isSelected ? 'true' : undefined}
                                className="cedar-cal-allday-chip cedar-cal-allday-chip--event cedar-pressable"
                                onClick={() => openEditDock(event)}
                              >
                                <span className="cedar-cal-allday-chip__title">{event.title}</span>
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
                              onClick={() => openCreateDock(day.dateIso, hour, 0)}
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
                          const gridStartMinutes = GRID_START_HOUR * 60;
                          const gridEndMinutes = (GRID_END_HOUR + 1) * 60;
                          const clampedStart = Math.max(
                            gridStartMinutes,
                            Math.min(gridEndMinutes - 30, item.startMinutes),
                          );
                          const clampedEnd = Math.min(
                            gridEndMinutes,
                            Math.max(clampedStart + 30, item.startMinutes + item.durationMinutes),
                          );
                          const offsetHours = (clampedStart - gridStartMinutes) / 60;
                          const heightHours = (clampedEnd - clampedStart) / 60;

                          const positionStyle: CSSProperties = {
                            insetBlockStart: `calc(${offsetHours} * var(--cedar-cal-hour-height) + 2px)`,
                            blockSize: `max(1.75rem, calc(${heightHours} * var(--cedar-cal-hour-height) - 4px))`,
                            insetInlineStart: `calc(${(item.colIndex / item.colCount) * 100}% + 3px)`,
                            inlineSize: `calc(${100 / item.colCount}% - 6px)`,
                          };

                          if (item.kind === 'event' && item.event) {
                            const { event } = item;
                            const isSelected = dock?.mode === 'edit' && dock.eventId === event.id;
                            return (
                              <button
                                key={item.key}
                                type="button"
                                style={positionStyle}
                                data-item-kind="event"
                                data-event-id={event.id}
                                data-tone={event.colorTone ?? 'accent'}
                                data-selected={isSelected ? 'true' : undefined}
                                className="cedar-cal-block cedar-cal-block--event cedar-pressable"
                                onClick={() => openEditDock(event)}
                              >
                                <span className="cedar-cal-block__time cedar-tabular">
                                  {formatEventTime24(event.startHour, event.startMinute)}
                                </span>
                                <span className="cedar-cal-block__title">{event.title}</span>
                                {event.location && event.durationMinutes >= 60 ? (
                                  <span className="cedar-cal-block__sub">{event.location}</span>
                                ) : null}
                              </button>
                            );
                          }

                          if (item.kind === 'task' && item.taskEntry) {
                            const { taskEntry } = item;
                            const isDone = taskEntry.task.status === 'done';
                            const isSelected =
                              dock?.mode === 'task' && dock.taskId === taskEntry.id;
                            return (
                              <button
                                key={item.key}
                                type="button"
                                style={positionStyle}
                                data-item-kind="task"
                                data-task-id={taskEntry.id}
                                data-done={isDone ? 'true' : undefined}
                                data-selected={isSelected ? 'true' : undefined}
                                className="cedar-cal-block cedar-cal-block--task cedar-pressable"
                                onClick={() => openTaskDock(taskEntry.id)}
                              >
                                <span className="cedar-cal-block__task-head">
                                  {isDone ? (
                                    <CheckCircle2
                                      size={11}
                                      strokeWidth={1.75}
                                      className="cedar-cal-block__task-icon"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Circle
                                      size={11}
                                      strokeWidth={1.75}
                                      className="cedar-cal-block__task-icon"
                                      aria-hidden="true"
                                    />
                                  )}
                                  <span className="cedar-cal-block__time cedar-tabular">
                                    {formatEventTime24(taskEntry.startHour, taskEntry.startMinute)}
                                  </span>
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
                            );
                          }

                          return null;
                        })}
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
            </motion.div>
          )}
        </div>
      </div>

      {/* ── Isolated Event & Task Dock (Desktop GPU Slide / Mobile BottomSheet) ── */}
      <CalendarEventDock
        dock={dock}
        editingEvent={activeDockEvent}
        activeTask={activeDockTask}
        todayIso={todayIso}
        locale={locale}
        isNarrowViewport={isNarrowViewport}
        onClose={closeDock}
        onCreateEvent={addEvent}
        onUpdateEvent={updateEvent}
        onDeleteEvent={handleDeleteEvent}
        onToggleTaskDone={toggleTaskDone}
      />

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
