import { useCallback, useEffect, useState } from 'react';

export type CalendarEventMinute = 0 | 15 | 30 | 45;
export type CalendarEventTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface WorkspaceCalendarEvent {
  readonly id: string;
  readonly title: string;
  readonly dateIso: string;
  readonly startHour: number;
  readonly startMinute: CalendarEventMinute;
  readonly durationMinutes: number;
  readonly notes?: string | null;
  readonly location?: string | null;
  readonly colorTone?: CalendarEventTone;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateWorkspaceEventInput {
  readonly title: string;
  readonly dateIso: string;
  readonly startHour: number;
  readonly startMinute?: CalendarEventMinute;
  readonly durationMinutes?: number;
  readonly notes?: string | null;
  readonly location?: string | null;
  readonly colorTone?: CalendarEventTone;
}

export interface UpdateWorkspaceEventPatch {
  readonly title?: string;
  readonly dateIso?: string;
  readonly startHour?: number;
  readonly startMinute?: CalendarEventMinute;
  readonly durationMinutes?: number;
  readonly notes?: string | null;
  readonly location?: string | null;
  readonly colorTone?: CalendarEventTone;
}

export interface UseWorkspaceEventsResult {
  readonly events: readonly WorkspaceCalendarEvent[];
  readonly addEvent: (input: CreateWorkspaceEventInput) => WorkspaceCalendarEvent | null;
  readonly updateEvent: (eventId: string, patch: UpdateWorkspaceEventPatch) => void;
  readonly deleteEvent: (eventId: string) => void;
}

const EVENTS_STORAGE_PREFIX = 'cedar-workspace-events-v1';
const EVENTS_SYNC_EVENT = 'cedar-workspace-events-updated';
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const VALID_MINUTES: readonly CalendarEventMinute[] = [0, 15, 30, 45];
const VALID_TONES: readonly CalendarEventTone[] = [
  'neutral',
  'accent',
  'success',
  'warning',
  'danger',
];

function buildEventsStorageKey(userId: string): string {
  return `${EVENTS_STORAGE_PREFIX}:${userId || 'local'}`;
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

export function clampDurationMinutes(duration: number): number {
  if (!Number.isFinite(duration)) {
    return 60;
  }
  return Math.max(15, Math.min(720, Math.round(duration / 15) * 15));
}

export function formatEventTime24(hour: number, minute: number): string {
  return `${String(clampHour(hour)).padStart(2, '0')}:${String(Math.max(0, Math.min(59, Math.trunc(minute)))).padStart(2, '0')}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCalendarEventTone(value: unknown): value is CalendarEventTone {
  return typeof value === 'string' && (VALID_TONES as readonly string[]).includes(value);
}

function sanitizeEvent(raw: unknown): WorkspaceCalendarEvent | null {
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
  const startHour = typeof raw.startHour === 'number' ? clampHour(raw.startHour) : 9;
  const startMinute =
    typeof raw.startMinute === 'number' ? snapMinuteToQuarter(raw.startMinute) : 0;
  const durationMinutes =
    typeof raw.durationMinutes === 'number' ? clampDurationMinutes(raw.durationMinutes) : 60;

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
    notes,
    location,
    colorTone,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

function sortEventsChronologically(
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
): void {
  if (typeof window === 'undefined') {
    return;
  }
  const key = buildEventsStorageKey(userId);
  try {
    window.localStorage.setItem(key, JSON.stringify(events));
    window.dispatchEvent(new CustomEvent(EVENTS_SYNC_EVENT, { detail: { key } }));
  } catch {
    // Ignore storage write errors in restricted browsing modes.
  }
}

export function useWorkspaceEvents(userId: string): UseWorkspaceEventsResult {
  const storageKey = buildEventsStorageKey(userId);
  const [events, setEvents] = useState<WorkspaceCalendarEvent[]>(() =>
    readStoredWorkspaceEvents(userId),
  );

  useEffect(() => {
    setEvents(readStoredWorkspaceEvents(userId));
  }, [userId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey) {
        setEvents(readStoredWorkspaceEvents(userId));
      }
    };
    const handleInternalSync = (event: Event) => {
      const detail = (event as CustomEvent<{ readonly key?: string }>).detail;
      if (!detail?.key || detail.key === storageKey) {
        setEvents(readStoredWorkspaceEvents(userId));
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(EVENTS_SYNC_EVENT, handleInternalSync);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(EVENTS_SYNC_EVENT, handleInternalSync);
    };
  }, [storageKey, userId]);

  // StrictMode-safe commit: reads latest storage snapshot outside setState, deduplicates by id, then writes.
  const commitEvents = useCallback(
    (updater: (previous: readonly WorkspaceCalendarEvent[]) => WorkspaceCalendarEvent[]) => {
      const current = readStoredWorkspaceEvents(userId);
      const next = updater(current);
      const seen = new Set<string>();
      const deduped: WorkspaceCalendarEvent[] = [];
      for (const item of next) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          deduped.push(item);
        }
      }
      const sorted = sortEventsChronologically(deduped);
      setEvents(sorted);
      writeStoredWorkspaceEvents(userId, sorted);
    },
    [userId],
  );

  const addEvent = useCallback(
    (input: CreateWorkspaceEventInput): WorkspaceCalendarEvent | null => {
      const cleanTitle = input.title.trim();
      if (cleanTitle.length === 0) {
        return null;
      }
      const validDate = parseLocalDateIso(input.dateIso);
      if (validDate === null) {
        return null;
      }

      const now = new Date().toISOString();
      const nextEvent: WorkspaceCalendarEvent = {
        id: generateEventId('evt'),
        title: cleanTitle,
        dateIso: toLocalDateIso(validDate),
        startHour: clampHour(input.startHour),
        startMinute: snapMinuteToQuarter(input.startMinute ?? 0),
        durationMinutes: clampDurationMinutes(input.durationMinutes ?? 60),
        notes: input.notes?.trim() ? input.notes.trim() : null,
        location: input.location?.trim() ? input.location.trim() : null,
        colorTone: isCalendarEventTone(input.colorTone) ? input.colorTone : 'accent',
        createdAt: now,
        updatedAt: now,
      };

      commitEvents((previous) => [...previous, nextEvent]);
      return nextEvent;
    },
    [commitEvents],
  );

  const updateEvent = useCallback(
    (eventId: string, patch: UpdateWorkspaceEventPatch) => {
      const now = new Date().toISOString();
      commitEvents((previous) =>
        previous.map((item) => {
          if (item.id !== eventId) {
            return item;
          }
          const nextTitle =
            patch.title !== undefined ? patch.title.trim() || item.title : item.title;
          const nextDate =
            patch.dateIso !== undefined && parseLocalDateIso(patch.dateIso) !== null
              ? toLocalDateIso(parseLocalDateIso(patch.dateIso) as Date)
              : item.dateIso;
          const nextStartHour =
            patch.startHour !== undefined ? clampHour(patch.startHour) : item.startHour;
          const nextStartMinute =
            patch.startMinute !== undefined
              ? snapMinuteToQuarter(patch.startMinute)
              : item.startMinute;
          const nextDuration =
            patch.durationMinutes !== undefined
              ? clampDurationMinutes(patch.durationMinutes)
              : item.durationMinutes;
          const nextNotes =
            patch.notes !== undefined
              ? patch.notes?.trim()
                ? patch.notes.trim()
                : null
              : item.notes;
          const nextLocation =
            patch.location !== undefined
              ? patch.location?.trim()
                ? patch.location.trim()
                : null
              : item.location;
          const nextTone =
            patch.colorTone !== undefined && isCalendarEventTone(patch.colorTone)
              ? patch.colorTone
              : item.colorTone;

          return {
            ...item,
            title: nextTitle,
            dateIso: nextDate,
            startHour: nextStartHour,
            startMinute: nextStartMinute,
            durationMinutes: nextDuration,
            notes: nextNotes,
            location: nextLocation,
            colorTone: nextTone,
            updatedAt: now,
          };
        }),
      );
    },
    [commitEvents],
  );

  const deleteEvent = useCallback(
    (eventId: string) => {
      commitEvents((previous) => previous.filter((item) => item.id !== eventId));
    },
    [commitEvents],
  );

  return {
    events,
    addEvent,
    updateEvent,
    deleteEvent,
  };
}
