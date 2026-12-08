import type { WorkspaceTaskItem } from '../notes/useWorkspaceTasks';
import {
  type CalendarEventMinute,
  type CalendarEventTone,
  type MaterializedCalendarEvent,
  type WorkspaceCalendarEvent,
  addDaysToDateIso,
  formatEventTime24,
  parseLocalDateIso,
  toLocalDateIso,
} from './calendar-date-utils';

export type CalendarViewMode = 'day' | 'week' | 'agenda';

export const GRID_START_HOUR = 0;
export const GRID_END_HOUR = 23;
export const GRID_HOURS: readonly number[] = Array.from(
  { length: GRID_END_HOUR - GRID_START_HOUR + 1 },
  (_, index) => GRID_START_HOUR + index,
);

export const DURATION_OPTIONS = [30, 45, 60, 90, 120] as const;

export const REMINDER_PRESETS = [5, 15, 30, 60, 1440] as const;
export type ReminderPresetMinutes = (typeof REMINDER_PRESETS)[number];

export const RECURRENCE_PRESETS = [
  'RRULE:FREQ=DAILY',
  'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
  'RRULE:FREQ=WEEKLY',
  'RRULE:FREQ=MONTHLY',
] as const;
export type RecurrencePresetRule = (typeof RECURRENCE_PRESETS)[number];

export const EVENT_TONES: readonly CalendarEventTone[] = [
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

export interface DayColumnDescriptor {
  readonly dateIso: string;
  readonly date: Date;
  readonly weekdayShort: string;
  readonly dayNumber: number;
  readonly isToday: boolean;
}

export interface CalendarTaskEntry {
  readonly kind: 'task';
  readonly id: string;
  readonly task: WorkspaceTaskItem;
  readonly dateIso: string;
  readonly hasTime: boolean;
  readonly startHour: number;
  readonly startMinute: number;
  readonly durationMinutes: number;
}

export interface PositionedGridItem {
  readonly key: string;
  readonly kind: 'event' | 'task';
  readonly event?: WorkspaceCalendarEvent;
  readonly occurrence?: MaterializedCalendarEvent;
  readonly taskEntry?: CalendarTaskEntry;
  readonly startMinutes: number;
  readonly durationMinutes: number;
  readonly colIndex: number;
  readonly colCount: number;
}

export type DockState =
  | null
  | {
      readonly mode: 'create';
      readonly dateIso: string;
      readonly startHour: number;
      readonly startMinute: CalendarEventMinute;
      readonly durationMinutes?: number;
    }
  | {
      readonly mode: 'edit';
      readonly eventId: string;
    }
  | {
      readonly mode: 'task';
      readonly taskId: string;
    };

export interface EventDraft {
  readonly title: string;
  readonly dateIso: string;
  readonly startHour: number;
  readonly startMinute: CalendarEventMinute;
  readonly durationMinutes: number;
  readonly allDay: boolean;
  readonly spanDays: number;
  readonly location: string;
  readonly notes: string;
  readonly colorTone: CalendarEventTone;
  readonly reminderMinutesBefore: number | null;
  readonly recurrenceRule: string | null;
}

// ── Module-level Intl.DateTimeFormat caches per locale ───────────────
const weekdayFormatters = new Map<string, Intl.DateTimeFormat>();
const monthYearFormatters = new Map<string, Intl.DateTimeFormat>();
const compactDateFormatters = new Map<string, Intl.DateTimeFormat>();
const agendaDayFormatters = new Map<string, Intl.DateTimeFormat>();

function getCachedFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  locale: 'es' | 'en',
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const tag = locale === 'en' ? 'en-US' : 'es-MX';
  let formatter = cache.get(tag);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(tag, options);
    cache.set(tag, formatter);
  }
  return formatter;
}

export function capitalize(value: string): string {
  if (!value) {
    return value;
  }
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function getMondayOfWeek(date: Date): Date {
  const dayOfWeek = date.getDay();
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + diffToMonday);
}

export function buildSingleDayDescriptor(
  dateIso: string,
  todayIso: string,
  locale: 'es' | 'en',
): DayColumnDescriptor {
  const date = parseLocalDateIso(dateIso) ?? new Date();
  const weekdayFmt = getCachedFormatter(weekdayFormatters, locale, { weekday: 'short' });
  return {
    dateIso,
    date,
    weekdayShort: capitalize(weekdayFmt.format(date).replace(/\.$/, '')),
    dayNumber: date.getDate(),
    isToday: dateIso === todayIso,
  };
}

export function buildWeekDays(
  anchorDateIso: string,
  todayIso: string,
  locale: 'es' | 'en',
): readonly DayColumnDescriptor[] {
  const anchor = parseLocalDateIso(anchorDateIso) ?? new Date();
  const monday = getMondayOfWeek(anchor);
  const weekdayFmt = getCachedFormatter(weekdayFormatters, locale, { weekday: 'short' });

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

export function formatMonthYearHeading(dateIso: string, locale: 'es' | 'en'): string {
  const date = parseLocalDateIso(dateIso) ?? new Date();
  const raw = getCachedFormatter(monthYearFormatters, locale, {
    month: 'long',
    year: 'numeric',
  }).format(date);
  return capitalize(raw.replace(/\s+de\s+/i, ' '));
}

export function formatCompactDateLabel(
  dateIso: string,
  todayIso: string,
  locale: 'es' | 'en',
): string {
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
  return getCachedFormatter(compactDateFormatters, locale, {
    day: 'numeric',
    month: 'short',
  }).format(date);
}

export function formatAgendaDayHeading(
  dateIso: string,
  todayIso: string,
  locale: 'es' | 'en',
): string {
  const date = parseLocalDateIso(dateIso);
  if (!date) {
    return dateIso;
  }
  const formatted = capitalize(
    getCachedFormatter(agendaDayFormatters, locale, {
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

export function formatDurationChip(minutes: number): string {
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const remainder = minutes % 60;
  if (remainder === 0 || remainder === 30) {
    const hours = minutes / 60;
    return `${hours}h`;
  }
  const wholeHours = Math.floor(minutes / 60);
  return `${wholeHours}h ${remainder}m`;
}

export function formatMinutesTime24(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(totalMinutes)));
  if (clamped === 24 * 60) {
    return '24:00';
  }
  const hour = Math.floor(clamped / 60);
  const minute = clamped % 60;
  return formatEventTime24(hour, minute);
}

export function formatMinutesTimeRange(startMinutes: number, durationMinutes: number): string {
  const clampedStart = Math.max(0, Math.min(24 * 60 - 15, Math.round(startMinutes)));
  const endMinutes = Math.min(24 * 60, clampedStart + Math.max(15, Math.round(durationMinutes)));
  return `${formatMinutesTime24(clampedStart)} – ${formatMinutesTime24(endMinutes)}`;
}

export function formatTimeRange(
  startHour: number,
  startMinute: number,
  durationMinutes: number,
): string {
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

export function parseTaskTime(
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

export function layoutDayItems(
  dayOccurrences: readonly MaterializedCalendarEvent[],
  dayTasks: readonly CalendarTaskEntry[],
): readonly PositionedGridItem[] {
  const raw: Array<{
    readonly key: string;
    readonly kind: 'event' | 'task';
    readonly event?: WorkspaceCalendarEvent;
    readonly occurrence?: MaterializedCalendarEvent;
    readonly taskEntry?: CalendarTaskEntry;
    readonly startMinutes: number;
    readonly durationMinutes: number;
  }> = [];

  for (const occurrence of dayOccurrences) {
    const event = occurrence.masterEvent;
    raw.push({
      key: `event:${occurrence.occurrenceKey}`,
      kind: 'event',
      event,
      occurrence,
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
      const minSpan = item.kind === 'event' ? 15 : 30;
      const effectiveEnd = item.startMinutes + Math.max(minSpan, item.durationMinutes);
      let chosenLane = laneEnds.findIndex((end) => end <= item.startMinutes);
      if (chosenLane === -1) {
        chosenLane = laneEnds.length;
        laneEnds.push(effectiveEnd);
      } else {
        laneEnds[chosenLane] = effectiveEnd;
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
    const minSpan = item.kind === 'event' ? 15 : 30;
    const end = item.startMinutes + Math.max(minSpan, item.durationMinutes);
    if (cluster.length > 0 && item.startMinutes >= clusterMaxEnd) {
      flushCluster();
    }
    cluster.push(item);
    clusterMaxEnd = Math.max(clusterMaxEnd, end);
  }
  flushCluster();

  return positioned;
}
