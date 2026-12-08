import type { CalendarEvent } from '@cedar/api-client/lite';
import { expandPlainDateRecurrence, parseRecurrenceRule } from '@cedar/domain/constants';
import { isRecord, resolveLocalTimezone } from '../../lib/runtime-utils';

export { resolveLocalTimezone };

export type CalendarEventMinute = 0 | 15 | 30 | 45;
export type CalendarEventTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface WorkspaceCalendarEvent {
  readonly id: string;
  readonly title: string;
  readonly dateIso: string;
  readonly startHour: number;
  readonly startMinute: CalendarEventMinute;
  readonly durationMinutes: number;
  readonly allDay?: boolean;
  readonly spanDays?: number;
  readonly notes?: string | null;
  readonly location?: string | null;
  readonly colorTone?: CalendarEventTone;
  readonly reminderMinutesBefore?: number | null;
  readonly recurrenceRule?: string | null;
  readonly sourceNoteId?: string | null;
  readonly sourceQuote?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MaterializedCalendarEvent {
  readonly occurrenceKey: string;
  readonly masterEvent: WorkspaceCalendarEvent;
  readonly dateIso: string;
  readonly occurrenceStartDateIso: string;
  readonly isRecurring: boolean;
  readonly spanDayNumber: number;
  readonly spanTotalDays: number;
}

export interface CreateWorkspaceEventInput {
  readonly title: string;
  readonly dateIso: string;
  readonly startHour: number;
  readonly startMinute?: CalendarEventMinute;
  readonly durationMinutes?: number;
  readonly allDay?: boolean;
  readonly spanDays?: number;
  readonly notes?: string | null;
  readonly location?: string | null;
  readonly colorTone?: CalendarEventTone;
  readonly reminderMinutesBefore?: number | null;
  readonly recurrenceRule?: string | null;
  readonly sourceNoteId?: string | null;
  readonly sourceQuote?: string | null;
}

export interface UpdateWorkspaceEventPatch {
  readonly title?: string;
  readonly dateIso?: string;
  readonly startHour?: number;
  readonly startMinute?: CalendarEventMinute;
  readonly durationMinutes?: number;
  readonly allDay?: boolean;
  readonly spanDays?: number;
  readonly notes?: string | null;
  readonly location?: string | null;
  readonly colorTone?: CalendarEventTone;
  readonly reminderMinutesBefore?: number | null;
  readonly recurrenceRule?: string | null;
  readonly sourceNoteId?: string | null;
  readonly sourceQuote?: string | null;
}

export const EVENTS_STORAGE_PREFIX = 'cedar-workspace-events-v1';
export const EVENTS_SYNC_EVENT = 'cedar-workspace-events-updated';
export const HYDRATION_WINDOW_DAYS = 180;
export const ALL_DAY_DURATION_THRESHOLD_MINUTES = 23 * 60;
export const MAX_ALL_DAY_SPAN_DAYS = 60;

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const UTC_MIDNIGHT_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?Z$/i;
const MAX_REMINDER_MINUTES_BEFORE = 10_080;
const MAX_RECURRENCE_RULE_LENGTH = 255;
const MAX_SOURCE_QUOTE_LENGTH = 500;
const VALID_MINUTES: readonly CalendarEventMinute[] = [0, 15, 30, 45];
const VALID_TONES: readonly CalendarEventTone[] = [
  'neutral',
  'accent',
  'success',
  'warning',
  'danger',
];

export function buildEventsStorageKey(userId: string): string {
  return `${EVENTS_STORAGE_PREFIX}:${userId || 'local'}`;
}

export function buildHydrationWindow(now = new Date()): {
  readonly from: string;
  readonly to: string;
} {
  const centerMs = now.getTime();
  return {
    from: new Date(centerMs - HYDRATION_WINDOW_DAYS * MS_PER_DAY).toISOString(),
    to: new Date(centerMs + HYDRATION_WINDOW_DAYS * MS_PER_DAY).toISOString(),
  };
}

export function generateEventId(prefix = 'evt'): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Formats a local Date into a location-agnostic YYYY-MM-DD plain date string
 * without UTC conversion drift.
 */
export function toLocalDateIso(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Parses a strict YYYY-MM-DD plain date string into a local Date at midnight,
 * rejecting impossible calendar dates like 2026-02-31.
 */
export function parseLocalDateIso(dateIso: string): Date | null {
  const match = ISO_DATE_PATTERN.exec(dateIso.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const candidate = new Date(year, month - 1, day);
  if (
    candidate.getFullYear() !== year ||
    candidate.getMonth() !== month - 1 ||
    candidate.getDate() !== day
  ) {
    return null;
  }
  return candidate;
}

export function addDaysToDateIso(dateIso: string, deltaDays: number): string {
  const parsed = parseLocalDateIso(dateIso) ?? new Date();
  const next = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate() + deltaDays);
  return toLocalDateIso(next);
}

/**
 * Computes the signed whole-day difference (`toIso - fromIso`) using UTC midnight
 * coordinates so DST transitions never cause off-by-one drift.
 */
export function diffDateIsoDays(fromIso: string, toIso: string): number {
  const from = parseLocalDateIso(fromIso);
  const to = parseLocalDateIso(toIso);
  if (!from || !to) {
    return 0;
  }
  const fromUtc = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const toUtc = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((toUtc - fromUtc) / MS_PER_DAY);
}

export function snapMinuteToQuarter(minute: number): CalendarEventMinute {
  if (!Number.isFinite(minute)) {
    return 0;
  }
  const clamped = Math.max(0, Math.min(59, Math.round(minute)));
  let best: CalendarEventMinute = 0;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const candidate of VALID_MINUTES) {
    const diff = Math.abs(clamped - candidate);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate;
    }
  }
  return best;
}

export function clampHour(hour: number): number {
  if (!Number.isFinite(hour)) {
    return 9;
  }
  return Math.max(0, Math.min(23, Math.trunc(hour)));
}

export function normalizeSpanDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 1;
  }
  return Math.max(1, Math.min(MAX_ALL_DAY_SPAN_DAYS, Math.round(value)));
}

export function isAllDayEvent(
  event: Pick<WorkspaceCalendarEvent, 'allDay' | 'durationMinutes' | 'spanDays'>,
): boolean {
  return (
    Boolean(event.allDay) ||
    (typeof event.spanDays === 'number' && event.spanDays > 1) ||
    event.durationMinutes >= ALL_DAY_DURATION_THRESHOLD_MINUTES
  );
}

export function getAllDaySpanDays(
  event: Pick<WorkspaceCalendarEvent, 'allDay' | 'durationMinutes' | 'spanDays'>,
): number {
  if (!isAllDayEvent(event)) {
    return 1;
  }
  if (typeof event.spanDays === 'number' && Number.isFinite(event.spanDays)) {
    return normalizeSpanDays(event.spanDays);
  }
  if (event.durationMinutes > 1440) {
    return normalizeSpanDays(Math.round(event.durationMinutes / 1440));
  }
  return 1;
}

export function clampDurationMinutes(duration: number): number {
  if (!Number.isFinite(duration)) {
    return 60;
  }
  return Math.max(15, Math.min(1440, Math.round(duration / 15) * 15));
}

export function formatEventTime24(hour: number, minute: number): string {
  return `${String(clampHour(hour)).padStart(2, '0')}:${String(Math.max(0, Math.min(59, Math.trunc(minute)))).padStart(2, '0')}`;
}

export function isCalendarEventTone(value: unknown): value is CalendarEventTone {
  return typeof value === 'string' && (VALID_TONES as readonly string[]).includes(value);
}

export function normalizeReminderMinutes(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  const rounded = Math.trunc(value);
  if (rounded < 0 || rounded > MAX_REMINDER_MINUTES_BEFORE) {
    return null;
  }
  return rounded;
}

export function normalizeRecurrenceRule(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, MAX_RECURRENCE_RULE_LENGTH);
}

export function normalizeSourceNoteId(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeSourceQuote(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, MAX_SOURCE_QUOTE_LENGTH);
}

/**
 * Builds canonical ISO start/end timestamps for API & Google Calendar persistence.
 * All-day events always serialize as UTC midnight (`YYYY-MM-DDT00:00:00.000Z` ->
 * `anchorDate + spanDays` `T00:00:00.000Z`, timezone `'UTC'`) so local display and
 * date-only sync land on the exact intended day(s) with zero 1-day shift.
 */
export function buildEventIsoWindow(
  dateIso: string,
  startHour: number,
  startMinute: number,
  durationMinutes: number,
  allDay = false,
  spanDays?: number,
): { readonly startAt: string; readonly endAt: string; readonly timezone: string } | null {
  const baseDate = parseLocalDateIso(dateIso);
  if (baseDate === null) {
    return null;
  }
  if (allDay) {
    const resolvedSpanDays =
      typeof spanDays === 'number' && Number.isFinite(spanDays)
        ? normalizeSpanDays(spanDays)
        : durationMinutes > 1440
          ? normalizeSpanDays(Math.round(durationMinutes / 1440))
          : 1;
    const year = baseDate.getFullYear();
    const monthIndex = baseDate.getMonth();
    const day = baseDate.getDate();
    const startUtc = new Date(Date.UTC(year, monthIndex, day, 0, 0, 0, 0));
    const endUtc = new Date(Date.UTC(year, monthIndex, day + resolvedSpanDays, 0, 0, 0, 0));
    return {
      startAt: startUtc.toISOString(),
      endAt: endUtc.toISOString(),
      timezone: 'UTC',
    };
  }
  const start = new Date(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate(),
    clampHour(startHour),
    snapMinuteToQuarter(startMinute),
    0,
    0,
  );
  const safeDuration = clampDurationMinutes(durationMinutes);
  const end = new Date(start.getTime() + safeDuration * 60_000);
  return {
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    timezone: resolveLocalTimezone(),
  };
}

export function mapApiEventToWorkspaceEvent(
  apiEvent: CalendarEvent,
  existingLocal?: WorkspaceCalendarEvent,
): WorkspaceCalendarEvent | null {
  if (
    apiEvent.deletedAt !== null ||
    apiEvent.status === 'cancelled' ||
    apiEvent.status === 'dismissed'
  ) {
    return null;
  }
  const title = apiEvent.title.trim();
  if (title.length === 0) {
    return null;
  }
  const startDate = new Date(apiEvent.startAt);
  if (Number.isNaN(startDate.getTime())) {
    return null;
  }
  const endDate = new Date(apiEvent.endAt);
  const hasValidEnd = !Number.isNaN(endDate.getTime()) && endDate.getTime() > startDate.getTime();
  const rawDurationMs = hasValidEnd ? endDate.getTime() - startDate.getTime() : 60 * 60_000;
  const rawDurationMinutes = Math.round(rawDurationMs / 60_000);
  const allDay =
    Boolean(apiEvent.allDay) || rawDurationMinutes >= ALL_DAY_DURATION_THRESHOLD_MINUTES;
  const spanDays = allDay
    ? hasValidEnd
      ? Math.max(1, Math.min(MAX_ALL_DAY_SPAN_DAYS, Math.round(rawDurationMs / MS_PER_DAY)))
      : 1
    : 1;
  const utcDatePrefix = apiEvent.startAt.slice(0, 10);
  const resolvedDateIso =
    allDay &&
    UTC_MIDNIGHT_ISO_PATTERN.test(apiEvent.startAt) &&
    parseLocalDateIso(utcDatePrefix) !== null
      ? utcDatePrefix
      : toLocalDateIso(startDate);

  return {
    id: apiEvent.id,
    title,
    dateIso: resolvedDateIso,
    startHour: allDay ? 0 : clampHour(startDate.getHours()),
    startMinute: allDay ? 0 : snapMinuteToQuarter(startDate.getMinutes()),
    durationMinutes: allDay ? spanDays * 1440 : clampDurationMinutes(rawDurationMinutes),
    ...(allDay ? { allDay: true, spanDays } : {}),
    notes:
      typeof apiEvent.description === 'string' && apiEvent.description.trim().length > 0
        ? apiEvent.description.trim()
        : null,
    location:
      typeof apiEvent.location === 'string' && apiEvent.location.trim().length > 0
        ? apiEvent.location.trim()
        : null,
    colorTone: isCalendarEventTone(existingLocal?.colorTone) ? existingLocal.colorTone : 'accent',
    reminderMinutesBefore: normalizeReminderMinutes(apiEvent.reminderMinutesBefore),
    recurrenceRule: normalizeRecurrenceRule(apiEvent.recurrenceRule),
    sourceNoteId: normalizeSourceNoteId(apiEvent.sourceNoteId),
    sourceQuote: normalizeSourceQuote(apiEvent.sourceQuote),
    createdAt: apiEvent.createdAt,
    updatedAt: apiEvent.updatedAt,
  };
}

export function sanitizeEvent(raw: unknown): WorkspaceCalendarEvent | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (typeof raw.id !== 'string' || typeof raw.title !== 'string') {
    return null;
  }
  const title = raw.title.trim();
  if (title.length === 0) {
    return null;
  }
  if (typeof raw.dateIso !== 'string' || parseLocalDateIso(raw.dateIso) === null) {
    return null;
  }
  const rawDurationMinutes =
    typeof raw.durationMinutes === 'number' && Number.isFinite(raw.durationMinutes)
      ? raw.durationMinutes
      : 60;
  const explicitSpanDays =
    typeof raw.spanDays === 'number' && Number.isFinite(raw.spanDays)
      ? normalizeSpanDays(raw.spanDays)
      : undefined;
  const allDay =
    raw.allDay === true ||
    (explicitSpanDays !== undefined && explicitSpanDays > 1) ||
    rawDurationMinutes >= ALL_DAY_DURATION_THRESHOLD_MINUTES;
  const spanDays = allDay
    ? (explicitSpanDays ??
      (rawDurationMinutes > 1440 ? normalizeSpanDays(Math.round(rawDurationMinutes / 1440)) : 1))
    : 1;
  const durationMinutes = allDay ? spanDays * 1440 : clampDurationMinutes(rawDurationMinutes);
  const startHour = allDay ? 0 : typeof raw.startHour === 'number' ? clampHour(raw.startHour) : 9;
  const startMinute = allDay
    ? 0
    : typeof raw.startMinute === 'number'
      ? snapMinuteToQuarter(raw.startMinute)
      : 0;

  const notes =
    typeof raw.notes === 'string' && raw.notes.trim().length > 0 ? raw.notes.trim() : null;
  const location =
    typeof raw.location === 'string' && raw.location.trim().length > 0 ? raw.location.trim() : null;
  const colorTone: CalendarEventTone = isCalendarEventTone(raw.colorTone)
    ? raw.colorTone
    : 'accent';

  return {
    id: raw.id,
    title,
    dateIso: raw.dateIso.trim(),
    startHour,
    startMinute,
    durationMinutes,
    ...(allDay ? { allDay: true, spanDays } : {}),
    notes,
    location,
    colorTone,
    reminderMinutesBefore: normalizeReminderMinutes(raw.reminderMinutesBefore),
    recurrenceRule: normalizeRecurrenceRule(raw.recurrenceRule),
    sourceNoteId: normalizeSourceNoteId(raw.sourceNoteId),
    sourceQuote: normalizeSourceQuote(raw.sourceQuote),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

/**
 * Materializes all calendar event occurrences (including RRULE expansion and
 * multi-day all-day spans) overlapping `[windowStartIso, windowEndIso]` (inclusive).
 */
export function expandWorkspaceEventsForWindow(
  events: readonly WorkspaceCalendarEvent[],
  windowStartIso: string,
  windowEndIso: string,
): readonly MaterializedCalendarEvent[] {
  if (windowEndIso < windowStartIso) {
    return [];
  }
  const materialized: MaterializedCalendarEvent[] = [];

  for (const event of events) {
    const allDay = isAllDayEvent(event);
    const spanTotalDays = allDay ? getAllDaySpanDays(event) : 1;
    const isRecurring = parseRecurrenceRule(event.recurrenceRule) !== null;
    const searchStartIso =
      spanTotalDays > 1 ? addDaysToDateIso(windowStartIso, -(spanTotalDays - 1)) : windowStartIso;

    const occurrenceStartDates = expandPlainDateRecurrence({
      anchorDateIso: event.dateIso,
      recurrenceRule: event.recurrenceRule,
      windowStartIso: searchStartIso,
      windowEndIso,
    });

    if (occurrenceStartDates.length === 0) {
      continue;
    }

    const seenDayIsos = spanTotalDays > 1 ? new Set<string>() : null;
    for (const occStartIso of occurrenceStartDates) {
      for (let offset = 0; offset < spanTotalDays; offset += 1) {
        const dayIso = offset === 0 ? occStartIso : addDaysToDateIso(occStartIso, offset);
        if (dayIso < windowStartIso || dayIso > windowEndIso) {
          continue;
        }
        if (seenDayIsos) {
          if (seenDayIsos.has(dayIso)) {
            continue;
          }
          seenDayIsos.add(dayIso);
        }
        materialized.push({
          occurrenceKey: `${event.id}::${dayIso}`,
          masterEvent: event,
          dateIso: dayIso,
          occurrenceStartDateIso: occStartIso,
          isRecurring,
          spanDayNumber: offset + 1,
          spanTotalDays,
        });
      }
    }
  }

  return materialized;
}

/**
 * Materializes Agenda occurrences starting at `agendaStartIso`:
 * - Recurring events expand across `[agendaStartIso, recurringHorizonEndIso]`.
 * - Non-recurring events (including multi-day all-day spans) render whenever
 *   any spanned day lands on or after `agendaStartIso` (preserving far-future one-off events).
 */
export function expandWorkspaceEventsForAgenda(
  events: readonly WorkspaceCalendarEvent[],
  agendaStartIso: string,
  recurringHorizonEndIso: string,
): readonly MaterializedCalendarEvent[] {
  const materialized: MaterializedCalendarEvent[] = [];

  for (const event of events) {
    const allDay = isAllDayEvent(event);
    const spanTotalDays = allDay ? getAllDaySpanDays(event) : 1;
    const isRecurring = parseRecurrenceRule(event.recurrenceRule) !== null;

    if (isRecurring) {
      const expanded = expandWorkspaceEventsForWindow(
        [event],
        agendaStartIso,
        recurringHorizonEndIso,
      );
      for (const entry of expanded) {
        materialized.push(entry);
      }
      continue;
    }

    const lastDayIso =
      spanTotalDays > 1 ? addDaysToDateIso(event.dateIso, spanTotalDays - 1) : event.dateIso;
    if (lastDayIso < agendaStartIso) {
      continue;
    }
    for (let offset = 0; offset < spanTotalDays; offset += 1) {
      const dayIso = offset === 0 ? event.dateIso : addDaysToDateIso(event.dateIso, offset);
      if (dayIso < agendaStartIso) {
        continue;
      }
      materialized.push({
        occurrenceKey: `${event.id}::${dayIso}`,
        masterEvent: event,
        dateIso: dayIso,
        occurrenceStartDateIso: event.dateIso,
        isRecurring: false,
        spanDayNumber: offset + 1,
        spanTotalDays,
      });
    }
  }

  return materialized;
}

export function sortEventsChronologically(
  events: readonly WorkspaceCalendarEvent[],
): WorkspaceCalendarEvent[] {
  return [...events].sort((a, b) => {
    const dateDiff = a.dateIso.localeCompare(b.dateIso);
    if (dateDiff !== 0) {
      return dateDiff;
    }
    const startDiff = a.startHour * 60 + a.startMinute - (b.startHour * 60 + b.startMinute);
    if (startDiff !== 0) {
      return startDiff;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export function dedupeAndSortEvents(
  events: readonly WorkspaceCalendarEvent[],
): WorkspaceCalendarEvent[] {
  const seen = new Set<string>();
  const deduped: WorkspaceCalendarEvent[] = [];
  for (const item of events) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      deduped.push(item);
    }
  }
  return sortEventsChronologically(deduped);
}

export function readStoredWorkspaceEvents(userId: string): WorkspaceCalendarEvent[] {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(buildEventsStorageKey(userId));
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seen = new Set<string>();
    const results: WorkspaceCalendarEvent[] = [];
    for (const entry of parsed) {
      const sanitized = sanitizeEvent(entry);
      if (sanitized && !seen.has(sanitized.id)) {
        seen.add(sanitized.id);
        results.push(sanitized);
      }
    }
    return sortEventsChronologically(results);
  } catch {
    return [];
  }
}

export function writeStoredWorkspaceEvents(
  userId: string,
  events: readonly WorkspaceCalendarEvent[],
  sourceId?: symbol,
): void {
  if (typeof window === 'undefined') {
    return;
  }
  const key = buildEventsStorageKey(userId);
  try {
    window.localStorage.setItem(key, JSON.stringify(events));
    window.dispatchEvent(
      new CustomEvent(EVENTS_SYNC_EVENT, { detail: { key, sourceId, items: events } }),
    );
  } catch {
    // Ignore storage write errors in restricted browsing modes.
  }
}
