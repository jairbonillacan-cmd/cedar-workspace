export type RecurrenceFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

export type RecurrenceWeekday = 'SU' | 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA';

export interface ParsedRecurrenceRule {
  readonly freq: RecurrenceFrequency;
  readonly interval: number;
  readonly byDay?: readonly RecurrenceWeekday[];
  readonly count?: number;
  readonly untilMs?: number;
}

export interface ExpandRecurrenceInput {
  readonly startAt: string;
  readonly endAt: string;
  readonly recurrenceRule: string | null | undefined;
  readonly windowStart: string | Date;
  readonly windowEnd: string | Date;
  readonly timezone?: string | null;
  readonly allDay?: boolean;
  readonly maxInstances?: number;
}

export interface ExpandedRecurrenceInstance {
  readonly startAt: string;
  readonly endAt: string;
  readonly occurrenceDateIso: string;
  readonly occurrenceIndex: number;
}

export interface ExpandPlainDateRecurrenceInput {
  readonly anchorDateIso: string;
  readonly recurrenceRule: string | null | undefined;
  readonly windowStartIso: string;
  readonly windowEndIso: string;
  readonly maxInstances?: number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const HARD_MAX_INSTANCES = 1000;
const DEFAULT_MAX_INSTANCES = 366;
const HARD_MAX_STEPS = 4000;
const VALID_FREQS = new Set<RecurrenceFrequency>(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
const WEEKDAY_TO_INDEX: Readonly<Record<RecurrenceWeekday, number>> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};
const INDEX_TO_WEEKDAY: readonly RecurrenceWeekday[] = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const PLAIN_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function pad4(value: number): string {
  return String(value).padStart(4, '0');
}

function formatUtcDateParts(year: number, month: number, day: number): string {
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function parsePlainDateToUtcDay(
  dateIso: string,
): { readonly year: number; readonly month: number; readonly day: number } | null {
  const match = PLAIN_DATE_PATTERN.exec(dateIso.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return null;
  }
  return { year, month, day };
}

function parseUntilTimestamp(raw: string): number | null {
  const trimmed = raw.trim().toUpperCase();
  const compactUtc = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(trimmed);
  if (compactUtc) {
    const ms = Date.UTC(
      Number(compactUtc[1]),
      Number(compactUtc[2]) - 1,
      Number(compactUtc[3]),
      Number(compactUtc[4]),
      Number(compactUtc[5]),
      Number(compactUtc[6]),
    );
    return Number.isFinite(ms) ? ms : null;
  }
  const compactDate = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (compactDate) {
    const ms = Date.UTC(
      Number(compactDate[1]),
      Number(compactDate[2]) - 1,
      Number(compactDate[3]),
      23,
      59,
      59,
      999,
    );
    return Number.isFinite(ms) ? ms : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Parses a standard RFC 5545 RRULE subset (`DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`,
 * `INTERVAL`, `BYDAY`, `COUNT`, `UNTIL`). Accepts optional `RRULE:` prefix.
 */
export function parseRecurrenceRule(raw: string | null | undefined): ParsedRecurrenceRule | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw
    .trim()
    .replace(/^RRULE:/i, '')
    .trim();
  if (!cleaned) {
    return null;
  }

  let freq: RecurrenceFrequency | null = null;
  let interval = 1;
  let byDay: RecurrenceWeekday[] | undefined;
  let count: number | undefined;
  let untilMs: number | undefined;

  for (const part of cleaned.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = part.slice(0, eqIdx).trim().toUpperCase();
    const val = part
      .slice(eqIdx + 1)
      .trim()
      .toUpperCase();
    if (!val) {
      continue;
    }

    switch (key) {
      case 'FREQ': {
        if (VALID_FREQS.has(val as RecurrenceFrequency)) {
          freq = val as RecurrenceFrequency;
        }
        break;
      }
      case 'INTERVAL': {
        const parsed = Number.parseInt(val, 10);
        if (Number.isFinite(parsed) && parsed >= 1) {
          interval = Math.min(365, parsed);
        }
        break;
      }
      case 'COUNT': {
        const parsed = Number.parseInt(val, 10);
        if (Number.isFinite(parsed) && parsed >= 1) {
          count = Math.min(HARD_MAX_INSTANCES, parsed);
        }
        break;
      }
      case 'UNTIL': {
        const parsed = parseUntilTimestamp(val);
        if (parsed !== null) {
          untilMs = parsed;
        }
        break;
      }
      case 'BYDAY': {
        const days = val
          .split(',')
          .map((token) => token.trim().replace(/^[+-]?\d+/, ''))
          .filter((token): token is RecurrenceWeekday => token in WEEKDAY_TO_INDEX);
        if (days.length > 0) {
          const unique = Array.from(new Set(days)).sort(
            (a, b) => WEEKDAY_TO_INDEX[a] - WEEKDAY_TO_INDEX[b],
          );
          byDay = unique;
        }
        break;
      }
      default:
        break;
    }
  }

  if (!freq) {
    return null;
  }

  return {
    freq,
    interval,
    ...(byDay ? { byDay } : {}),
    ...(count !== undefined ? { count } : {}),
    ...(untilMs !== undefined ? { untilMs } : {}),
  };
}

export function isRecurrenceRuleEndedBefore(
  rule: string | null | undefined,
  thresholdIso: string,
): boolean {
  const parsed = parseRecurrenceRule(rule);
  if (!parsed || parsed.untilMs === undefined) {
    return false;
  }
  const thresholdMs = Date.parse(thresholdIso);
  if (!Number.isFinite(thresholdMs)) {
    return false;
  }
  return parsed.untilMs < thresholdMs;
}

interface WallClockParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
}

const ZONED_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function getZonedFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const cached = ZONED_FORMATTER_CACHE.get(timeZone);
  if (cached) {
    return cached;
  }
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    if (ZONED_FORMATTER_CACHE.size < 64) {
      ZONED_FORMATTER_CACHE.set(timeZone, formatter);
    }
    return formatter;
  } catch {
    return null;
  }
}

function extractWallClockParts(ms: number, timeZone: string | null): WallClockParts {
  const date = new Date(ms);
  const millisecond = date.getUTCMilliseconds();
  if (!timeZone || timeZone.toUpperCase() === 'UTC') {
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
      millisecond,
    };
  }
  const formatter = getZonedFormatter(timeZone);
  if (!formatter) {
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
      millisecond,
    };
  }
  let year = date.getUTCFullYear();
  let month = date.getUTCMonth() + 1;
  let day = date.getUTCDate();
  let hour = date.getUTCHours();
  let minute = date.getUTCMinutes();
  let second = date.getUTCSeconds();
  for (const part of formatter.formatToParts(date)) {
    switch (part.type) {
      case 'year':
        year = Number(part.value);
        break;
      case 'month':
        month = Number(part.value);
        break;
      case 'day':
        day = Number(part.value);
        break;
      case 'hour':
        hour = Number(part.value) % 24;
        break;
      case 'minute':
        minute = Number(part.value);
        break;
      case 'second':
        second = Number(part.value);
        break;
      default:
        break;
    }
  }
  return { year, month, day, hour, minute, second, millisecond };
}

function wallClockToUtcMs(parts: WallClockParts, timeZone: string | null): number {
  const targetUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    parts.millisecond,
  );
  if (!timeZone || timeZone.toUpperCase() === 'UTC' || !getZonedFormatter(timeZone)) {
    return targetUtc;
  }

  let guess = targetUtc;
  for (let i = 0; i < 4; i += 1) {
    const actual = extractWallClockParts(guess, timeZone);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      parts.millisecond,
    );
    const diff = targetUtc - actualAsUtc;
    if (diff === 0) {
      return guess;
    }
    const nextGuess = guess + diff;
    // Detect DST spring-forward non-existent wall clock oscillation and step forward cleanly.
    if (i >= 1 && diff < 0) {
      const probe = extractWallClockParts(nextGuess, timeZone);
      const probeAsUtc = Date.UTC(
        probe.year,
        probe.month - 1,
        probe.day,
        probe.hour,
        probe.minute,
        probe.second,
        parts.millisecond,
      );
      if (probeAsUtc < targetUtc) {
        return guess;
      }
    }
    guess = nextGuess;
  }
  return guess;
}

interface DayCoordinate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function addDaysToCoordinate(coord: DayCoordinate, deltaDays: number): DayCoordinate {
  const d = new Date(Date.UTC(coord.year, coord.month - 1, coord.day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function coordinateToUtcMidnightMs(coord: DayCoordinate): number {
  return Date.UTC(coord.year, coord.month - 1, coord.day);
}

function coordinateWeekdayIndex(coord: DayCoordinate): number {
  return new Date(Date.UTC(coord.year, coord.month - 1, coord.day)).getUTCDay();
}

function generateOccurrenceCoordinates(
  anchor: DayCoordinate,
  rule: ParsedRecurrenceRule,
  rangeStartDayMs: number,
  rangeEndDayMs: number,
  maxInstances: number,
): readonly { readonly coord: DayCoordinate; readonly occurrenceIndex: number }[] {
  const effectiveEndMs =
    rule.untilMs !== undefined ? Math.min(rangeEndDayMs, rule.untilMs) : rangeEndDayMs;
  const anchorDayMs = coordinateToUtcMidnightMs(anchor);
  if (anchorDayMs > effectiveEndMs) {
    return [];
  }

  const results: Array<{ readonly coord: DayCoordinate; readonly occurrenceIndex: number }> = [];
  const cap = Math.max(1, Math.min(HARD_MAX_INSTANCES, maxInstances));

  const pushIfInRange = (coord: DayCoordinate, occIdx: number): boolean => {
    const dayMs = coordinateToUtcMidnightMs(coord);
    if (rule.untilMs !== undefined && dayMs > rule.untilMs) {
      return false;
    }
    if (dayMs > effectiveEndMs) {
      return false;
    }
    if (dayMs >= rangeStartDayMs) {
      results.push({ coord, occurrenceIndex: occIdx });
    }
    return results.length < cap;
  };

  if (rule.freq === 'DAILY') {
    let stepIndex = 0;
    if (rule.count === undefined && anchorDayMs < rangeStartDayMs) {
      const diffDays = Math.floor((rangeStartDayMs - anchorDayMs) / MS_PER_DAY);
      stepIndex = Math.max(0, Math.floor(diffDays / rule.interval) - 1);
    }
    for (let iter = 0; iter < HARD_MAX_STEPS; iter += 1) {
      const occIdx = stepIndex + iter;
      if (rule.count !== undefined && occIdx >= rule.count) {
        break;
      }
      const coord = addDaysToCoordinate(anchor, occIdx * rule.interval);
      if (coordinateToUtcMidnightMs(coord) > effectiveEndMs) {
        break;
      }
      if (!pushIfInRange(coord, occIdx)) {
        break;
      }
    }
    return results;
  }

  if (rule.freq === 'WEEKLY') {
    const anchorDow = coordinateWeekdayIndex(anchor);
    const activeWeekdays =
      rule.byDay && rule.byDay.length > 0
        ? rule.byDay.map((day) => WEEKDAY_TO_INDEX[day])
        : [anchorDow];

    // Anchor Sunday of week 0 (ISO-neutral week indexing so SU..SA stays monotonic)
    const week0Start = addDaysToCoordinate(anchor, -anchorDow);
    const week0StartMs = coordinateToUtcMidnightMs(week0Start);

    let startWeekIndex = 0;
    let totalEmitted = 0;
    if (rule.count === undefined && week0StartMs < rangeStartDayMs) {
      const diffWeeks = Math.floor((rangeStartDayMs - week0StartMs) / (7 * MS_PER_DAY));
      startWeekIndex = Math.max(0, Math.floor(diffWeeks / rule.interval) - 1);
      totalEmitted = startWeekIndex * activeWeekdays.length;
    }

    for (let wStep = 0; wStep < HARD_MAX_STEPS; wStep += 1) {
      const weekNumber = startWeekIndex + wStep;
      const weekStart = addDaysToCoordinate(week0Start, weekNumber * rule.interval * 7);
      if (coordinateToUtcMidnightMs(weekStart) > effectiveEndMs) {
        break;
      }
      for (const dow of activeWeekdays) {
        const coord = addDaysToCoordinate(weekStart, dow);
        const dayMs = coordinateToUtcMidnightMs(coord);
        if (dayMs < anchorDayMs) {
          continue;
        }
        if (dayMs > effectiveEndMs) {
          return results;
        }
        const occIdx = totalEmitted;
        totalEmitted += 1;
        if (rule.count !== undefined && occIdx >= rule.count) {
          return results;
        }
        if (!pushIfInRange(coord, occIdx)) {
          return results;
        }
      }
    }
    return results;
  }

  if (rule.freq === 'MONTHLY') {
    let stepIndex = 0;
    if (rule.count === undefined && anchorDayMs < rangeStartDayMs) {
      const rangeStartDate = new Date(rangeStartDayMs);
      const monthsDiff =
        (rangeStartDate.getUTCFullYear() - anchor.year) * 12 +
        (rangeStartDate.getUTCMonth() + 1 - anchor.month);
      stepIndex = Math.max(0, Math.floor(monthsDiff / rule.interval) - 1);
    }
    for (let iter = 0; iter < HARD_MAX_STEPS; iter += 1) {
      const occIdx = stepIndex + iter;
      if (rule.count !== undefined && occIdx >= rule.count) {
        break;
      }
      const totalMonths = anchor.year * 12 + (anchor.month - 1) + occIdx * rule.interval;
      const year = Math.floor(totalMonths / 12);
      const month = (totalMonths % 12) + 1;
      const day = Math.min(anchor.day, daysInMonth(year, month));
      const coord: DayCoordinate = { year, month, day };
      if (coordinateToUtcMidnightMs(coord) > effectiveEndMs) {
        break;
      }
      if (!pushIfInRange(coord, occIdx)) {
        break;
      }
    }
    return results;
  }

  // YEARLY
  let stepIndex = 0;
  if (rule.count === undefined && anchorDayMs < rangeStartDayMs) {
    const rangeStartDate = new Date(rangeStartDayMs);
    const yearsDiff = rangeStartDate.getUTCFullYear() - anchor.year;
    stepIndex = Math.max(0, Math.floor(yearsDiff / rule.interval) - 1);
  }
  for (let iter = 0; iter < HARD_MAX_STEPS; iter += 1) {
    const occIdx = stepIndex + iter;
    if (rule.count !== undefined && occIdx >= rule.count) {
      break;
    }
    const year = anchor.year + occIdx * rule.interval;
    const month = anchor.month;
    const day = Math.min(anchor.day, daysInMonth(year, month));
    const coord: DayCoordinate = { year, month, day };
    if (coordinateToUtcMidnightMs(coord) > effectiveEndMs) {
      break;
    }
    if (!pushIfInRange(coord, occIdx)) {
      break;
    }
  }
  return results;
}

/**
 * Expands a recurring calendar event into concrete UTC ISO instances overlapping
 * `[windowStart, windowEnd)`. When `recurrenceRule` is empty/unparseable, returns
 * the single anchor occurrence if it overlaps the window.
 */
export function expandRecurrenceWindow(
  input: ExpandRecurrenceInput,
): readonly ExpandedRecurrenceInstance[] {
  const anchorStartMs = Date.parse(input.startAt);
  const anchorEndMs = Date.parse(input.endAt);
  const windowStartMs =
    input.windowStart instanceof Date ? input.windowStart.getTime() : Date.parse(input.windowStart);
  const windowEndMs =
    input.windowEnd instanceof Date ? input.windowEnd.getTime() : Date.parse(input.windowEnd);

  if (
    !Number.isFinite(anchorStartMs) ||
    !Number.isFinite(anchorEndMs) ||
    !Number.isFinite(windowStartMs) ||
    !Number.isFinite(windowEndMs) ||
    windowEndMs <= windowStartMs
  ) {
    return [];
  }

  const durationMs = Math.max(60_000, anchorEndMs - anchorStartMs);
  const effectiveTz = input.allDay ? 'UTC' : input.timezone?.trim() || 'UTC';
  const anchorWall = extractWallClockParts(anchorStartMs, effectiveTz);

  const parsedRule = parseRecurrenceRule(input.recurrenceRule);
  if (!parsedRule) {
    if (anchorStartMs < windowEndMs && anchorEndMs > windowStartMs) {
      return [
        {
          startAt: new Date(anchorStartMs).toISOString(),
          endAt: new Date(anchorEndMs).toISOString(),
          occurrenceDateIso: formatUtcDateParts(anchorWall.year, anchorWall.month, anchorWall.day),
          occurrenceIndex: 0,
        },
      ];
    }
    return [];
  }

  // Pad coordinate search bounds by duration + 1 day for timezone/overnight overlap safety.
  const durationDays = Math.ceil(durationMs / MS_PER_DAY);
  const searchStartDayMs =
    Math.floor((windowStartMs - (durationDays + 1) * MS_PER_DAY) / MS_PER_DAY) * MS_PER_DAY;
  const searchEndDayMs = Math.ceil((windowEndMs + MS_PER_DAY) / MS_PER_DAY) * MS_PER_DAY;

  const cap = Math.max(
    1,
    Math.min(HARD_MAX_INSTANCES, input.maxInstances ?? DEFAULT_MAX_INSTANCES),
  );
  const candidates = generateOccurrenceCoordinates(
    { year: anchorWall.year, month: anchorWall.month, day: anchorWall.day },
    parsedRule,
    searchStartDayMs,
    searchEndDayMs,
    cap + 4,
  );

  const instances: ExpandedRecurrenceInstance[] = [];
  for (const candidate of candidates) {
    const startMs = wallClockToUtcMs(
      {
        year: candidate.coord.year,
        month: candidate.coord.month,
        day: candidate.coord.day,
        hour: anchorWall.hour,
        minute: anchorWall.minute,
        second: anchorWall.second,
        millisecond: anchorWall.millisecond,
      },
      effectiveTz,
    );
    if (parsedRule.untilMs !== undefined && startMs > parsedRule.untilMs) {
      break;
    }
    const endMs = startMs + durationMs;
    if (startMs < windowEndMs && endMs > windowStartMs) {
      instances.push({
        startAt: new Date(startMs).toISOString(),
        endAt: new Date(endMs).toISOString(),
        occurrenceDateIso: formatUtcDateParts(
          candidate.coord.year,
          candidate.coord.month,
          candidate.coord.day,
        ),
        occurrenceIndex: candidate.occurrenceIndex,
      });
      if (instances.length >= cap) {
        break;
      }
    }
  }

  return instances;
}

/**
 * Expands a plain-date anchor (`YYYY-MM-DD`) using an RRULE into all matching
 * `YYYY-MM-DD` dates within `[windowStartIso, windowEndIso]` (inclusive).
 */
export function expandPlainDateRecurrence(
  input: ExpandPlainDateRecurrenceInput,
): readonly string[] {
  const anchor = parsePlainDateToUtcDay(input.anchorDateIso);
  const winStart = parsePlainDateToUtcDay(input.windowStartIso);
  const winEnd = parsePlainDateToUtcDay(input.windowEndIso);
  if (!anchor || !winStart || !winEnd) {
    return [];
  }

  const startMs = coordinateToUtcMidnightMs(winStart);
  const endMs = coordinateToUtcMidnightMs(winEnd);
  if (endMs < startMs) {
    return [];
  }

  const parsedRule = parseRecurrenceRule(input.recurrenceRule);
  if (!parsedRule) {
    const anchorMs = coordinateToUtcMidnightMs(anchor);
    if (anchorMs >= startMs && anchorMs <= endMs) {
      return [formatUtcDateParts(anchor.year, anchor.month, anchor.day)];
    }
    return [];
  }

  const cap = Math.max(
    1,
    Math.min(HARD_MAX_INSTANCES, input.maxInstances ?? DEFAULT_MAX_INSTANCES),
  );
  const candidates = generateOccurrenceCoordinates(anchor, parsedRule, startMs, endMs, cap);
  return candidates.map((entry) =>
    formatUtcDateParts(entry.coord.year, entry.coord.month, entry.coord.day),
  );
}

export function getWeekdayCodeForDateIso(dateIso: string): RecurrenceWeekday | null {
  const parsed = parsePlainDateToUtcDay(dateIso);
  if (!parsed) {
    return null;
  }
  return INDEX_TO_WEEKDAY[coordinateWeekdayIndex(parsed)] ?? null;
}
