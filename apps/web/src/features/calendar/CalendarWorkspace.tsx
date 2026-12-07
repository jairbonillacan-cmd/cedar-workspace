import type { CalendarConnectionSummary } from '@cedar/api-client';
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  type SegmentedTabOption,
  SegmentedTabs,
  cn,
} from '@cedar/ui';
import {
  AlertCircle,
  Calendar as CalendarIcon,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  MapPin,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAuth } from '../../lib/auth-context';
import { LIVE_HINT_EVENT_NAME, useOptionalClients } from '../../lib/clients';
import { isEscapeOwnedByLayerAbove } from '../../lib/escape-layer';
import { useI18n } from '../../lib/i18n';
import { type RouterContextValue, useRouter } from '../../lib/router';
import { TimePickerPopover } from '../notes/DateTimePickers';
import '../notes/NotesWorkspace.css';
import { type WorkspaceTaskItem, useWorkspaceTasks } from '../notes/useWorkspaceTasks';
import './CalendarWorkspace.css';
import {
  type CalendarEventMinute,
  type CalendarEventTone,
  type WorkspaceCalendarEvent,
  addDaysToDateIso,
  clampHour,
  formatEventTime24,
  parseLocalDateIso,
  snapMinuteToQuarter,
  toLocalDateIso,
  useWorkspaceEvents,
} from './useWorkspaceEvents';

export type CalendarViewMode = 'day' | 'week' | 'agenda';

export interface CalendarWorkspaceProps {
  /** Optional reference clock for deterministic testing; defaults to live local clock. */
  readonly now?: Date;
  readonly initialView?: CalendarViewMode;
  readonly className?: string;
}

const GRID_START_HOUR = 7;
const GRID_END_HOUR = 21;
const GRID_HOURS = Array.from(
  { length: GRID_END_HOUR - GRID_START_HOUR + 1 },
  (_, index) => GRID_START_HOUR + index,
);

const DURATION_OPTIONS = [30, 45, 60, 90, 120] as const;

const EVENT_TONES: readonly CalendarEventTone[] = [
  'accent',
  'neutral',
  'success',
  'warning',
  'danger',
];

const SHORT_MONTH_MAP: Readonly<Record<string, number>> = {
  // Spanish
  ene: 0,
  feb: 1,
  mar: 2,
  abr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  ago: 7,
  sep: 8,
  sept: 8,
  oct: 9,
  nov: 10,
  dic: 11,
  // English
  jan: 0,
  apr: 3,
  aug: 7,
  dec: 11,
};

const POPOVER_WEEKDAYS: Readonly<
  Record<'es' | 'en', readonly { readonly id: string; readonly label: string }[]>
> = {
  es: [
    { id: 'mon', label: 'Lu' },
    { id: 'tue', label: 'Ma' },
    { id: 'wed', label: 'Mi' },
    { id: 'thu', label: 'Ju' },
    { id: 'fri', label: 'Vi' },
    { id: 'sat', label: 'Sá' },
    { id: 'sun', label: 'Do' },
  ],
  en: [
    { id: 'mon', label: 'Mo' },
    { id: 'tue', label: 'Tu' },
    { id: 'wed', label: 'We' },
    { id: 'thu', label: 'Th' },
    { id: 'fri', label: 'Fr' },
    { id: 'sat', label: 'Sa' },
    { id: 'sun', label: 'Su' },
  ],
};

interface DayColumnDescriptor {
  readonly dateIso: string;
  readonly date: Date;
  readonly weekdayShort: string;
  readonly dayNumber: number;
  readonly isToday: boolean;
}

interface ScheduledTaskEntry {
  readonly kind: 'task';
  readonly id: string;
  readonly task: WorkspaceTaskItem;
  readonly dateIso: string;
  readonly startHour: number;
  readonly startMinute: number;
  readonly durationMinutes: number;
}

interface PositionedGridItem {
  readonly key: string;
  readonly kind: 'event' | 'task';
  readonly event?: WorkspaceCalendarEvent;
  readonly taskEntry?: ScheduledTaskEntry;
  readonly startMinutes: number;
  readonly durationMinutes: number;
  readonly colIndex: number;
  readonly colCount: number;
}

type DockState =
  | null
  | {
      readonly mode: 'create';
      readonly dateIso: string;
      readonly startHour: number;
      readonly startMinute: CalendarEventMinute;
    }
  | {
      readonly mode: 'edit';
      readonly eventId: string;
    }
  | {
      readonly mode: 'task';
      readonly taskId: string;
    };

interface EventDraft {
  readonly title: string;
  readonly dateIso: string;
  readonly startHour: number;
  readonly startMinute: CalendarEventMinute;
  readonly durationMinutes: number;
  readonly location: string;
  readonly notes: string;
  readonly colorTone: CalendarEventTone;
}

interface StaggerStyle extends CSSProperties {
  '--stagger-index'?: number;
}

function capitalize(value: string): string {
  if (!value) {
    return value;
  }
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function getMondayOfWeek(date: Date): Date {
  const dayOfWeek = date.getDay();
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + diffToMonday);
}

function buildWeekDays(
  anchorDateIso: string,
  todayIso: string,
  locale: 'es' | 'en',
): readonly DayColumnDescriptor[] {
  const anchor = parseLocalDateIso(anchorDateIso) ?? new Date();
  const monday = getMondayOfWeek(anchor);
  const weekdayFmt = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
    weekday: 'short',
  });

  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index);
    const dateIso = toLocalDateIso(date);
    const rawName = weekdayFmt.format(date).replace(/\.$/, '');
    return {
      dateIso,
      date,
      weekdayShort: capitalize(rawName),
      dayNumber: date.getDate(),
      isToday: dateIso === todayIso,
    };
  });
}

function formatMonthYearHeading(dateIso: string, locale: 'es' | 'en'): string {
  const date = parseLocalDateIso(dateIso) ?? new Date();
  const raw = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
    month: 'long',
    year: 'numeric',
  }).format(date);
  return capitalize(raw.replace(/\s+de\s+/i, ' '));
}

function formatCompactDateLabel(dateIso: string, todayIso: string, locale: 'es' | 'en'): string {
  if (dateIso === todayIso) {
    return locale === 'en' ? 'Today' : 'Hoy';
  }
  if (dateIso === addDaysToDateIso(todayIso, 1)) {
    return locale === 'en' ? 'Tomorrow' : 'Mañana';
  }
  if (dateIso === addDaysToDateIso(todayIso, -1)) {
    return locale === 'en' ? 'Yesterday' : 'Ayer';
  }
  const date = parseLocalDateIso(dateIso);
  if (!date) {
    return dateIso;
  }
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
    day: 'numeric',
    month: 'short',
  }).format(date);
}

function formatAgendaDayHeading(dateIso: string, todayIso: string, locale: 'es' | 'en'): string {
  const date = parseLocalDateIso(dateIso);
  if (!date) {
    return dateIso;
  }
  const formatted = capitalize(
    new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    })
      .format(date)
      .replace(/\.$/, ''),
  );

  if (dateIso === todayIso) {
    return `${locale === 'en' ? 'Today' : 'Hoy'} · ${formatted}`;
  }
  if (dateIso === addDaysToDateIso(todayIso, 1)) {
    return `${locale === 'en' ? 'Tomorrow' : 'Mañana'} · ${formatted}`;
  }
  return formatted;
}

function formatDurationChip(minutes: number): string {
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours}h` : `${hours}h`;
}

function formatTimeRange(startHour: number, startMinute: number, durationMinutes: number): string {
  const startTotal = startHour * 60 + startMinute;
  const endTotal = Math.min(24 * 60 - 1, startTotal + durationMinutes);
  const endHour = Math.floor(endTotal / 60);
  const endMinute = endTotal % 60;
  return `${formatEventTime24(startHour, startMinute)} – ${formatEventTime24(endHour, endMinute)}`;
}

/**
 * Resolves a WorkspaceTaskItem's dueLabel (e.g., "Hoy", "Mañana", "Today",
 * "YYYY-MM-DD", "7 dic", "Dec 7") into a strict local YYYY-MM-DD date.
 */
export function resolveTaskDueDateIso(dueLabel: string, now: Date): string | null {
  const normalized = dueLabel
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');
  if (!normalized) {
    return null;
  }

  const todayIso = toLocalDateIso(now);
  if (normalized === 'hoy' || normalized === 'today') {
    return todayIso;
  }
  if (normalized === 'manana' || normalized === 'tomorrow') {
    return addDaysToDateIso(todayIso, 1);
  }
  if (normalized === 'ayer' || normalized === 'yesterday') {
    return addDaysToDateIso(todayIso, -1);
  }

  const directIso = parseLocalDateIso(normalized);
  if (directIso !== null) {
    return toLocalDateIso(directIso);
  }

  const cleaned = normalized.replace(/\./g, '').replace(/\s+de\s+/g, ' ');
  const dayFirst = /^(\d{1,2})\s+([a-z]{3,4})$/.exec(cleaned);
  const monthFirst = /^([a-z]{3,4})\s+(\d{1,2})$/.exec(cleaned);

  const monthToken = dayFirst ? dayFirst[2] : monthFirst ? monthFirst[1] : null;
  const dayToken = dayFirst ? Number(dayFirst[1]) : monthFirst ? Number(monthFirst[2]) : null;
  if (!monthToken || dayToken === null) {
    return null;
  }

  const monthIndex = SHORT_MONTH_MAP[monthToken];
  if (monthIndex === undefined || dayToken < 1 || dayToken > 31) {
    return null;
  }

  const currentYear = now.getFullYear();
  const candidates = [currentYear - 1, currentYear, currentYear + 1]
    .map((year) => {
      const candidate = new Date(year, monthIndex, dayToken);
      if (candidate.getMonth() !== monthIndex || candidate.getDate() !== dayToken) {
        return null;
      }
      return candidate;
    })
    .filter((entry): entry is Date => entry !== null);

  if (candidates.length === 0) {
    return null;
  }

  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  let best = candidates[0] as Date;
  let bestDelta = Math.abs(best.getTime() - todayMidnight);
  for (const candidate of candidates.slice(1)) {
    const delta = Math.abs(candidate.getTime() - todayMidnight);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = candidate;
    }
  }
  return toLocalDateIso(best);
}

function parseTaskTime(
  dueTime: string | null | undefined,
): { hour: number; minute: number } | null {
  if (!dueTime) {
    return null;
  }
  const match = /^(\d{1,2}):(\d{2})$/.exec(dueTime.trim());
  if (!match) {
    return null;
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return { hour, minute };
}

function layoutDayItems(
  dayEvents: readonly WorkspaceCalendarEvent[],
  dayTasks: readonly ScheduledTaskEntry[],
): readonly PositionedGridItem[] {
  const raw: Array<{
    readonly key: string;
    readonly kind: 'event' | 'task';
    readonly event?: WorkspaceCalendarEvent;
    readonly taskEntry?: ScheduledTaskEntry;
    readonly startMinutes: number;
    readonly durationMinutes: number;
  }> = [];

  for (const event of dayEvents) {
    raw.push({
      key: `event:${event.id}`,
      kind: 'event',
      event,
      startMinutes: event.startHour * 60 + event.startMinute,
      durationMinutes: event.durationMinutes,
    });
  }
  for (const taskEntry of dayTasks) {
    raw.push({
      key: `task:${taskEntry.id}`,
      kind: 'task',
      taskEntry,
      startMinutes: taskEntry.startHour * 60 + taskEntry.startMinute,
      durationMinutes: taskEntry.durationMinutes,
    });
  }

  raw.sort((a, b) => {
    if (a.startMinutes !== b.startMinutes) {
      return a.startMinutes - b.startMinutes;
    }
    return b.durationMinutes - a.durationMinutes;
  });

  const positioned: PositionedGridItem[] = [];
  let cluster: typeof raw = [];
  let clusterMaxEnd = -1;

  const flushCluster = () => {
    if (cluster.length === 0) {
      return;
    }
    const laneEnds: number[] = [];
    const assigned: Array<{ item: (typeof raw)[number]; lane: number }> = [];

    for (const item of cluster) {
      let chosenLane = laneEnds.findIndex((end) => end <= item.startMinutes);
      if (chosenLane === -1) {
        chosenLane = laneEnds.length;
        laneEnds.push(item.startMinutes + item.durationMinutes);
      } else {
        laneEnds[chosenLane] = item.startMinutes + item.durationMinutes;
      }
      assigned.push({ item, lane: chosenLane });
    }

    const colCount = Math.max(1, laneEnds.length);
    for (const entry of assigned) {
      positioned.push({
        ...entry.item,
        colIndex: entry.lane,
        colCount,
      });
    }
    cluster = [];
    clusterMaxEnd = -1;
  };

  for (const item of raw) {
    const end = item.startMinutes + Math.max(30, item.durationMinutes);
    if (cluster.length > 0 && item.startMinutes >= clusterMaxEnd) {
      flushCluster();
    }
    cluster.push(item);
    clusterMaxEnd = Math.max(clusterMaxEnd, end);
  }
  flushCluster();

  return positioned;
}

interface IsoDatePickerPopoverProps {
  readonly value: string;
  readonly todayIso: string;
  readonly locale: 'es' | 'en';
  readonly onChange: (nextDateIso: string) => void;
}

function IsoDatePickerPopover({
  value,
  todayIso,
  locale,
  onChange,
}: IsoDatePickerPopoverProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState<Date>(() => {
    const parsed = parseLocalDateIso(value) ?? new Date();
    return new Date(parsed.getFullYear(), parsed.getMonth(), 1);
  });

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      const parsed = parseLocalDateIso(value) ?? new Date();
      setViewMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
    }
    setOpen(nextOpen);
  };

  const monthHeading = useMemo(() => {
    const raw = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
      month: 'long',
      year: 'numeric',
    }).format(viewMonth);
    return capitalize(raw.replace(/\s+de\s+/i, ' '));
  }, [locale, viewMonth]);

  const cells = useMemo(() => {
    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth();
    const firstDay = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthLast = new Date(year, month, 0).getDate();
    const leading = (firstDay.getDay() + 6) % 7;

    const result: Array<{
      readonly dateIso: string;
      readonly day: number;
      readonly outside: boolean;
    }> = [];

    for (let i = leading - 1; i >= 0; i -= 1) {
      const date = new Date(year, month - 1, prevMonthLast - i);
      result.push({ dateIso: toLocalDateIso(date), day: date.getDate(), outside: true });
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = new Date(year, month, day);
      result.push({ dateIso: toLocalDateIso(date), day, outside: false });
    }
    const totalCells = Math.ceil(result.length / 7) * 7;
    let nextDay = 1;
    while (result.length < totalCells) {
      const date = new Date(year, month + 1, nextDay);
      result.push({ dateIso: toLocalDateIso(date), day: nextDay, outside: true });
      nextDay += 1;
    }
    return result;
  }, [viewMonth]);

  const labels =
    locale === 'en'
      ? {
          dateLabel: 'Date',
          prevMonth: 'Previous month',
          nextMonth: 'Next month',
          dialogLabel: 'Select date',
        }
      : {
          dateLabel: 'Fecha',
          prevMonth: 'Mes anterior',
          nextMonth: 'Mes siguiente',
          dialogLabel: 'Seleccionar fecha',
        };

  const friendlyValue = formatCompactDateLabel(value, todayIso, locale);

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-selected="true"
          data-date={value}
          aria-label={`${labels.dateLabel}: ${friendlyValue}`}
          className="cedar-cal-dock__tile cedar-pressable"
        >
          <CalendarIcon size={14} strokeWidth={1.5} aria-hidden="true" />
          <span className="cedar-tabular">{friendlyValue}</span>
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        sideOffset={8}
        width="auto"
        compact
        aria-label={labels.dialogLabel}
        className="cedar-date-popover"
      >
        <div className="cedar-date-popover__header">
          <span className="cedar-date-popover__month">{monthHeading}</span>
          <div className="cedar-date-popover__nav-group">
            <button
              type="button"
              aria-label={labels.prevMonth}
              className="cedar-date-popover__nav cedar-pressable"
              onClick={() =>
                setViewMonth((prev) => new Date(prev.getFullYear(), prev.getMonth() - 1, 1))
              }
            >
              <ChevronLeft size={15} strokeWidth={1.6} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={labels.nextMonth}
              className="cedar-date-popover__nav cedar-pressable"
              onClick={() =>
                setViewMonth((prev) => new Date(prev.getFullYear(), prev.getMonth() + 1, 1))
              }
            >
              <ChevronRight size={15} strokeWidth={1.6} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="cedar-date-popover__weekdays" aria-hidden="true">
          {POPOVER_WEEKDAYS[locale].map((day) => (
            <span key={day.id} className="cedar-date-popover__weekday">
              {day.label}
            </span>
          ))}
        </div>

        <div className="cedar-date-popover__grid">
          {cells.map((cell) => {
            const isSelected = cell.dateIso === value;
            const isToday = cell.dateIso === todayIso;
            const cellLabel = formatCompactDateLabel(cell.dateIso, todayIso, locale);
            return (
              <button
                key={cell.dateIso}
                type="button"
                data-date={cell.dateIso}
                data-today={isToday ? 'true' : undefined}
                data-selected={isSelected ? 'true' : undefined}
                data-outside={cell.outside ? 'true' : undefined}
                aria-pressed={isSelected}
                aria-label={cellLabel}
                className="cedar-date-popover__day cedar-tabular cedar-pressable"
                onClick={() => {
                  onChange(cell.dateIso);
                  setOpen(false);
                }}
              >
                {cell.day}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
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
  initialView = 'week',
  className,
}: CalendarWorkspaceProps): ReactNode {
  const { t, locale } = useI18n();
  const { user, status } = useAuth();
  const clients = useOptionalClients();
  const apiClient = clients?.apiClient ?? null;
  const router = useOptionalRouter();
  const userId = user?.id ?? 'local';

  const { events, addEvent, updateEvent, deleteEvent } = useWorkspaceEvents(userId);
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
      // Keep calendar surface uninterrupted on transient sync failures.
    } finally {
      if (mountedRef.current) {
        setIsSyncingGoogle(false);
      }
    }
  }, [activeGoogleConnection, apiClient, isSyncingGoogle]);

  const handleNavigateReconnect = useCallback(() => {
    if (router) {
      router.push('/settings', { query: { tab: 'preferences' } });
    } else if (typeof window !== 'undefined') {
      window.location.assign('/settings?tab=preferences');
    }
  }, [router]);

  const [liveClock, setLiveClock] = useState<Date>(() => controlledNow ?? new Date());

  useEffect(() => {
    if (controlledNow) {
      setLiveClock(controlledNow);
      return undefined;
    }
    const timerId = window.setInterval(() => {
      setLiveClock(new Date());
    }, 30_000);
    return () => window.clearInterval(timerId);
  }, [controlledNow]);

  const now = controlledNow ?? liveClock;
  const todayIso = toLocalDateIso(now);

  const [viewMode, setViewMode] = useState<CalendarViewMode>(initialView);
  const [anchorDateIso, setAnchorDateIso] = useState<string>(() => todayIso);
  const [dock, setDock] = useState<DockState>(null);

  const [draft, setDraft] = useState<EventDraft>(() => ({
    title: '',
    dateIso: todayIso,
    startHour: Math.max(GRID_START_HOUR, Math.min(GRID_END_HOUR, now.getHours())),
    startMinute: 0,
    durationMinutes: 60,
    location: '',
    notes: '',
    colorTone: 'accent',
  }));

  const titleInputRef = useRef<HTMLInputElement | null>(null);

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
            createHeading: 'Create event',
            editHeading: 'Edit event',
            taskHeading: 'Scheduled task',
            close: t('common.close'),
            titlePlaceholder: 'Title',
            locationPlaceholder: 'Location',
            notesPlaceholder: 'Notes',
            scheduleCaption: 'Schedule',
            durationCaption: 'Duration',
            toneCaption: 'Color',
            createAction: 'Create',
            saveAction: t('common.save'),
            deleteEvent: 'Delete event',
            taskBadge: 'Task',
            markDone: 'Mark as done',
            markPending: 'Mark as pending',
            doneLabel: 'Done',
            pendingLabel: 'Pending',
            slotLabelPrefix: 'Create event',
            dayButtonPrefix: 'Focus day',
            syncGoogleCalendar: 'Sync Google Calendar',
            googleReauthBanner: 'Your Google Calendar connection expired',
            googleReconnect: 'Reconnect',
            toneLabels: {
              accent: 'Accent',
              neutral: 'Graphite',
              success: 'Emerald',
              warning: 'Amber',
              danger: 'Crimson',
            } as Record<CalendarEventTone, string>,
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
            createHeading: 'Crear evento',
            editHeading: 'Editar evento',
            taskHeading: 'Tarea programada',
            close: t('common.close'),
            titlePlaceholder: 'Título',
            locationPlaceholder: 'Ubicación',
            notesPlaceholder: 'Notas',
            scheduleCaption: 'Horario',
            durationCaption: 'Duración',
            toneCaption: 'Tono',
            createAction: 'Crear',
            saveAction: t('common.save'),
            deleteEvent: 'Eliminar evento',
            taskBadge: 'Tarea',
            markDone: 'Marcar como hecha',
            markPending: 'Marcar como pendiente',
            doneLabel: 'Hecha',
            pendingLabel: 'Pendiente',
            slotLabelPrefix: 'Crear evento',
            dayButtonPrefix: 'Ver día',
            syncGoogleCalendar: 'Sincronizar Google Calendar',
            googleReauthBanner: 'Tu conexión con Google Calendar venció',
            googleReconnect: 'Reconectar',
            toneLabels: {
              accent: 'Acento',
              neutral: 'Grafito',
              success: 'Esmeralda',
              warning: 'Ámbar',
              danger: 'Carmesí',
            } as Record<CalendarEventTone, string>,
          },
    [locale, t, viewMode],
  );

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
      if (matched) {
        return [matched];
      }
      const date = parseLocalDateIso(anchorDateIso) ?? new Date();
      const weekdayFmt = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
        weekday: 'short',
      });
      return [
        {
          dateIso: anchorDateIso,
          date,
          weekdayShort: capitalize(weekdayFmt.format(date).replace(/\.$/, '')),
          dayNumber: date.getDate(),
          isToday: anchorDateIso === todayIso,
        },
      ];
    }
    return weekDays;
  }, [anchorDateIso, locale, todayIso, viewMode, weekDays]);

  const monthHeading = useMemo(
    () => formatMonthYearHeading(anchorDateIso, locale),
    [anchorDateIso, locale],
  );

  const scheduledTasks = useMemo<readonly ScheduledTaskEntry[]>(() => {
    const entries: ScheduledTaskEntry[] = [];
    for (const task of tasks) {
      if (!task.dueLabel || !task.dueTime) {
        continue;
      }
      const dateIso = resolveTaskDueDateIso(task.dueLabel, now);
      const parsedTime = parseTaskTime(task.dueTime);
      if (!dateIso || !parsedTime) {
        continue;
      }
      entries.push({
        kind: 'task',
        id: task.id,
        task,
        dateIso,
        startHour: parsedTime.hour,
        startMinute: parsedTime.minute,
        durationMinutes: 30,
      });
    }
    return entries;
  }, [now, tasks]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, WorkspaceCalendarEvent[]>();
    for (const event of events) {
      const list = map.get(event.dateIso);
      if (list) {
        list.push(event);
      } else {
        map.set(event.dateIso, [event]);
      }
    }
    return map;
  }, [events]);

  const tasksByDay = useMemo(() => {
    const map = new Map<string, ScheduledTaskEntry[]>();
    for (const entry of scheduledTasks) {
      const list = map.get(entry.dateIso);
      if (list) {
        list.push(entry);
      } else {
        map.set(entry.dateIso, [entry]);
      }
    }
    return map;
  }, [scheduledTasks]);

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
          readonly taskEntry: ScheduledTaskEntry;
        };

    const all: AgendaEntry[] = [];
    for (const event of events) {
      if (event.dateIso >= minIso) {
        all.push({
          key: `event:${event.id}`,
          kind: 'event',
          dateIso: event.dateIso,
          sortMinutes: event.startHour * 60 + event.startMinute,
          event,
        });
      }
    }
    for (const taskEntry of scheduledTasks) {
      if (taskEntry.dateIso >= minIso) {
        all.push({
          key: `task:${taskEntry.id}`,
          kind: 'task',
          dateIso: taskEntry.dateIso,
          sortMinutes: taskEntry.startHour * 60 + taskEntry.startMinute,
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
  }, [events, locale, scheduledTasks, todayIso, weekDays]);

  const activeDockTask = useMemo(() => {
    if (dock?.mode !== 'task') {
      return null;
    }
    return scheduledTasks.find((entry) => entry.id === dock.taskId) ?? null;
  }, [dock, scheduledTasks]);

  const openCreateDock = useCallback(
    (dateIso: string, startHour: number, startMinute: CalendarEventMinute = 0) => {
      const clamped = clampHour(startHour);
      setDraft({
        title: '',
        dateIso,
        startHour: clamped,
        startMinute,
        durationMinutes: 60,
        location: '',
        notes: '',
        colorTone: 'accent',
      });
      setDock({ mode: 'create', dateIso, startHour: clamped, startMinute });
    },
    [],
  );

  const openEditDock = useCallback((event: WorkspaceCalendarEvent) => {
    setDraft({
      title: event.title,
      dateIso: event.dateIso,
      startHour: event.startHour,
      startMinute: event.startMinute,
      durationMinutes: event.durationMinutes,
      location: event.location ?? '',
      notes: event.notes ?? '',
      colorTone: event.colorTone ?? 'accent',
    });
    setDock({ mode: 'edit', eventId: event.id });
  }, []);

  const closeDock = useCallback(() => {
    setDock(null);
  }, []);

  // Focus title field cleanly when opening the create or edit dock
  useEffect(() => {
    if (dock?.mode === 'create' || dock?.mode === 'edit') {
      const frameId = window.requestAnimationFrame(() => {
        titleInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(frameId);
    }
    return undefined;
  }, [dock]);

  // Escape closes inline right dock
  useEffect(() => {
    if (dock === null || typeof window === 'undefined') {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isEscapeOwnedByLayerAbove(event)) {
          return;
        }
        event.stopPropagation();
        closeDock();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [closeDock, dock]);

  const handleStepPeriod = useCallback(
    (direction: -1 | 1) => {
      const stepDays = viewMode === 'day' ? 1 : 7;
      setAnchorDateIso((current) => addDaysToDateIso(current, direction * stepDays));
    },
    [viewMode],
  );

  const handleJumpToday = useCallback(() => {
    setAnchorDateIso(todayIso);
  }, [todayIso]);

  const handleQuickAddClick = useCallback(() => {
    if (dock?.mode === 'create') {
      closeDock();
      return;
    }
    const defaultHour = Math.max(GRID_START_HOUR, Math.min(GRID_END_HOUR, now.getHours()));
    openCreateDock(anchorDateIso, defaultHour, 0);
  }, [anchorDateIso, closeDock, dock?.mode, now, openCreateDock]);

  const handleSubmitEvent = useCallback(
    (formEvent: FormEvent<HTMLFormElement>) => {
      formEvent.preventDefault();
      const cleanTitle = draft.title.trim();
      if (!cleanTitle) {
        return;
      }

      if (dock?.mode === 'edit') {
        updateEvent(dock.eventId, {
          title: cleanTitle,
          dateIso: draft.dateIso,
          startHour: draft.startHour,
          startMinute: draft.startMinute,
          durationMinutes: draft.durationMinutes,
          location: draft.location.trim() || null,
          notes: draft.notes.trim() || null,
          colorTone: draft.colorTone,
        });
      } else {
        addEvent({
          title: cleanTitle,
          dateIso: draft.dateIso,
          startHour: draft.startHour,
          startMinute: draft.startMinute,
          durationMinutes: draft.durationMinutes,
          location: draft.location.trim() || null,
          notes: draft.notes.trim() || null,
          colorTone: draft.colorTone,
        });
      }

      closeDock();
    },
    [addEvent, closeDock, dock, draft, updateEvent],
  );

  const handleDeleteCurrentEvent = useCallback(() => {
    if (dock?.mode !== 'edit') {
      return;
    }
    deleteEvent(dock.eventId);
    closeDock();
  }, [closeDock, deleteEvent, dock]);

  const handleTimePickerChange = useCallback((nextTime: string) => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(nextTime.trim());
    if (!match) {
      return;
    }
    const nextHour = clampHour(Number(match[1]));
    const nextMinute = snapMinuteToQuarter(Number(match[2]));
    setDraft((prev) => ({ ...prev, startHour: nextHour, startMinute: nextMinute }));
  }, []);

  const nowHour = now.getHours();
  const nowMinute = now.getMinutes();
  const showNowLine = nowHour >= GRID_START_HOUR && nowHour <= GRID_END_HOUR;
  const nowOffsetHours = nowHour - GRID_START_HOUR + nowMinute / 60;
  const hasAnyScheduledItems = events.length > 0 || scheduledTasks.length > 0;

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
            <span
              className="cedar-cal-topbar__period cedar-tabular"
              data-testid="calendar-period-label"
            >
              {monthHeading}
            </span>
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
              onValueChange={setViewMode}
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
          className="cedar-cal-surface cedar-scroll-contain"
          data-testid="calendar-surface"
          data-view={viewMode}
        >
          {viewMode === 'agenda' ? (
            <div className="cedar-cal-agenda" data-testid="calendar-agenda-view">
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
                              const isSelected = dock?.mode === 'edit' && dock.eventId === event.id;
                              return (
                                <li key={item.key} className="cedar-cal-agenda__list-item">
                                  <button
                                    type="button"
                                    data-tone={event.colorTone ?? 'accent'}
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
                                      {formatTimeRange(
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
                                    {formatEventTime24(taskEntry.startHour, taskEntry.startMinute)}
                                  </span>
                                  <button
                                    type="button"
                                    className="cedar-cal-agenda__task-open"
                                    onClick={() => setDock({ mode: 'task', taskId: taskEntry.id })}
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
            </div>
          ) : (
            <div className="cedar-cal-grid-wrap" data-view={viewMode}>
              {/* Sticky Day Columns Header */}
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
                        setViewMode('day');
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

              {/* Time Grid Body (07:00 - 21:00) */}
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
                    const dayEvents = eventsByDay.get(day.dateIso) ?? [];
                    const dayTasks = tasksByDay.get(day.dateIso) ?? [];
                    const positionedItems = layoutDayItems(dayEvents, dayTasks);

                    return (
                      <div
                        key={day.dateIso}
                        data-date={day.dateIso}
                        data-today={day.isToday ? 'true' : undefined}
                        className="cedar-cal-day-col"
                      >
                        {/* Interactive Hour Slots (07:00..21:00) */}
                        {GRID_HOURS.map((hour) => {
                          const isCreatingSlot =
                            dock?.mode === 'create' &&
                            draft.dateIso === day.dateIso &&
                            draft.startHour === hour;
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

                        {/* Live Current-Time Hairline Indicator */}
                        {day.isToday && showNowLine ? (
                          <div
                            className="cedar-cal-now-line"
                            data-testid="calendar-now-indicator"
                            data-time={formatEventTime24(nowHour, nowMinute)}
                            style={{
                              insetBlockStart: `calc(${nowOffsetHours} * var(--cedar-cal-hour-height))`,
                            }}
                            aria-hidden="true"
                          />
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
                                onClick={() => setDock({ mode: 'task', taskId: taskEntry.id })}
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
            </div>
          )}
        </div>
      </div>

      {/* ── Smooth Inline Right-Hand Docked Panel (Zero Backdrop!) ── */}
      <div
        className="cedar-cal-layout__dock"
        data-open={dock !== null ? 'true' : undefined}
        aria-hidden={dock === null ? 'true' : undefined}
      >
        {dock !== null ? (
          <div
            key={dock.mode === 'edit' ? `edit-${dock.eventId}` : dock.mode}
            className="cedar-cal-dock cedar-dock-reveal"
            data-testid="calendar-event-dock"
          >
            {dock.mode === 'task' && activeDockTask ? (
              <section aria-label={copy.taskHeading} className="cedar-cal-dock__panel">
                <header className="cedar-cal-dock__header">
                  <div className="cedar-cal-dock__heading-wrap">
                    <span className="cedar-cal-dock__task-pill">{copy.taskBadge}</span>
                    <h2 className="cedar-cal-dock__title">{copy.taskHeading}</h2>
                  </div>
                  <button
                    type="button"
                    aria-label={copy.close}
                    className="cedar-cal-dock__close cedar-pressable"
                    onClick={closeDock}
                  >
                    <X size={16} strokeWidth={1.6} aria-hidden="true" />
                  </button>
                </header>

                <div className="cedar-cal-dock__body cedar-scroll-contain">
                  <p className="cedar-cal-dock__task-title">{activeDockTask.task.title}</p>
                  {activeDockTask.task.description ? (
                    <p className="cedar-cal-dock__task-desc">{activeDockTask.task.description}</p>
                  ) : null}

                  <div className="cedar-cal-dock__task-meta cedar-tabular">
                    <span className="cedar-cal-dock__meta-chip">
                      <CalendarIcon size={13} strokeWidth={1.5} aria-hidden="true" />
                      <span>
                        {formatCompactDateLabel(activeDockTask.dateIso, todayIso, locale)}
                      </span>
                    </span>
                    <span className="cedar-cal-dock__meta-chip">
                      <Clock size={13} strokeWidth={1.5} aria-hidden="true" />
                      <span>
                        {formatEventTime24(activeDockTask.startHour, activeDockTask.startMinute)}
                      </span>
                    </span>
                  </div>

                  <div className="cedar-cal-dock__footer">
                    <button
                      type="button"
                      className="cedar-cal-dock__submit cedar-pressable"
                      onClick={() => toggleTaskDone(activeDockTask.id)}
                    >
                      {activeDockTask.task.status === 'done' ? copy.markPending : copy.markDone}
                    </button>
                  </div>
                </div>
              </section>
            ) : (
              <section
                aria-label={dock.mode === 'edit' ? copy.editHeading : copy.createHeading}
                className="cedar-cal-dock__panel"
              >
                <header className="cedar-cal-dock__header">
                  <h2 className="cedar-cal-dock__title">
                    {dock.mode === 'edit' ? copy.editHeading : copy.createHeading}
                  </h2>
                  <button
                    type="button"
                    aria-label={copy.close}
                    className="cedar-cal-dock__close cedar-pressable"
                    onClick={closeDock}
                  >
                    <X size={16} strokeWidth={1.6} aria-hidden="true" />
                  </button>
                </header>

                <form className="cedar-cal-dock__form" onSubmit={handleSubmitEvent}>
                  <div className="cedar-cal-dock__body cedar-scroll-contain">
                    <div className="cedar-cal-dock__stack">
                      <input
                        ref={titleInputRef}
                        type="text"
                        autoComplete="off"
                        aria-label={copy.titlePlaceholder}
                        placeholder={copy.titlePlaceholder}
                        value={draft.title}
                        onChange={(event) => {
                          const nextVal = event.currentTarget.value;
                          setDraft((prev) => ({ ...prev, title: nextVal }));
                        }}
                        className="cedar-cal-dock__input cedar-cal-dock__input--title"
                      />

                      <div className="cedar-cal-dock__inline-row">
                        <MapPin size={14} strokeWidth={1.5} aria-hidden="true" />
                        <input
                          type="text"
                          autoComplete="off"
                          aria-label={copy.locationPlaceholder}
                          placeholder={copy.locationPlaceholder}
                          value={draft.location}
                          onChange={(event) => {
                            const nextVal = event.currentTarget.value;
                            setDraft((prev) => ({ ...prev, location: nextVal }));
                          }}
                          className="cedar-cal-dock__inline-input"
                        />
                      </div>
                    </div>

                    <div className="cedar-cal-dock__section">
                      <span className="cedar-cal-dock__caption">{copy.scheduleCaption}</span>
                      <div className="cedar-cal-dock__tile-grid">
                        <IsoDatePickerPopover
                          value={draft.dateIso}
                          todayIso={todayIso}
                          locale={locale}
                          onChange={(nextIso) =>
                            setDraft((prev) => ({ ...prev, dateIso: nextIso }))
                          }
                        />
                        <TimePickerPopover
                          value={formatEventTime24(draft.startHour, draft.startMinute)}
                          onChange={handleTimePickerChange}
                          locale={locale}
                          align="end"
                          className="cedar-cal-dock__tile"
                        />
                      </div>
                    </div>

                    <div className="cedar-cal-dock__section">
                      <span className="cedar-cal-dock__caption">{copy.durationCaption}</span>
                      <div className="cedar-cal-dock__chips">
                        {DURATION_OPTIONS.map((minutes) => {
                          const active = draft.durationMinutes === minutes;
                          return (
                            <button
                              key={minutes}
                              type="button"
                              aria-pressed={active}
                              data-selected={active ? 'true' : undefined}
                              className="cedar-cal-dock__chip cedar-tabular cedar-pressable"
                              onClick={() =>
                                setDraft((prev) => ({ ...prev, durationMinutes: minutes }))
                              }
                            >
                              {formatDurationChip(minutes)}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="cedar-cal-dock__section">
                      <span className="cedar-cal-dock__caption">{copy.toneCaption}</span>
                      <fieldset className="cedar-cal-dock__tones" aria-label={copy.toneCaption}>
                        {EVENT_TONES.map((tone) => {
                          const active = draft.colorTone === tone;
                          return (
                            <button
                              key={tone}
                              type="button"
                              aria-label={copy.toneLabels[tone]}
                              aria-pressed={active}
                              data-tone={tone}
                              data-selected={active ? 'true' : undefined}
                              className="cedar-cal-dock__tone-btn cedar-pressable"
                              onClick={() => setDraft((prev) => ({ ...prev, colorTone: tone }))}
                            >
                              <span
                                className="cedar-cal-dock__tone-dot"
                                data-tone={tone}
                                aria-hidden="true"
                              >
                                {active ? <Check size={10} strokeWidth={2.2} /> : null}
                              </span>
                            </button>
                          );
                        })}
                      </fieldset>
                    </div>

                    <textarea
                      rows={3}
                      autoComplete="off"
                      aria-label={copy.notesPlaceholder}
                      placeholder={copy.notesPlaceholder}
                      value={draft.notes}
                      onChange={(event) => {
                        const nextVal = event.currentTarget.value;
                        setDraft((prev) => ({ ...prev, notes: nextVal }));
                      }}
                      className="cedar-cal-dock__input cedar-cal-dock__input--notes"
                    />
                  </div>

                  <div className="cedar-cal-dock__footer">
                    {dock.mode === 'edit' ? (
                      <button
                        type="button"
                        aria-label={copy.deleteEvent}
                        className="cedar-cal-dock__delete cedar-pressable"
                        onClick={handleDeleteCurrentEvent}
                      >
                        <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
                        <span>{t('common.delete')}</span>
                      </button>
                    ) : (
                      <span />
                    )}

                    <button
                      type="submit"
                      disabled={!draft.title.trim()}
                      className="cedar-cal-dock__submit cedar-pressable"
                    >
                      {dock.mode === 'edit' ? copy.saveAction : copy.createAction}
                    </button>
                  </div>
                </form>
              </section>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export default CalendarWorkspace;
