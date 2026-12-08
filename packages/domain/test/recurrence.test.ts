import { describe, expect, it } from 'vitest';
import {
  expandPlainDateRecurrence,
  expandRecurrenceWindow,
  getWeekdayCodeForDateIso,
  isRecurrenceRuleEndedBefore,
  parseRecurrenceRule,
} from '../src';

function formatLocalWallClock(isoUtc: string, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(new Date(isoUtc)).map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

describe('domain recurrence rule parsing and expansion', () => {
  describe('parseRecurrenceRule', () => {
    it('parses DAILY, WEEKLY, MONTHLY, and YEARLY rules with optional RRULE: prefix', () => {
      expect(parseRecurrenceRule('FREQ=DAILY')).toEqual({ freq: 'DAILY', interval: 1 });
      expect(parseRecurrenceRule('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=FR,MO,WE,MO')).toEqual({
        freq: 'WEEKLY',
        interval: 2,
        byDay: ['MO', 'WE', 'FR'],
      });
      expect(parseRecurrenceRule('rrule:freq=monthly;interval=3;count=12')).toEqual({
        freq: 'MONTHLY',
        interval: 3,
        count: 12,
      });
      expect(parseRecurrenceRule('FREQ=YEARLY;UNTIL=20281231T235959Z')).toEqual({
        freq: 'YEARLY',
        interval: 1,
        untilMs: Date.UTC(2028, 11, 31, 23, 59, 59),
      });
    });

    it('parses compact date UNTIL (YYYYMMDD) as end of UTC day and strips BYDAY ordinals', () => {
      const parsed = parseRecurrenceRule('FREQ=WEEKLY;BYDAY=2TU,-1TH,SA;UNTIL=20261231');
      expect(parsed).toEqual({
        freq: 'WEEKLY',
        interval: 1,
        byDay: ['TU', 'TH', 'SA'],
        untilMs: Date.UTC(2026, 11, 31, 23, 59, 59, 999),
      });
    });

    it('clamps extreme INTERVAL and COUNT values and ignores invalid parameters', () => {
      const parsed = parseRecurrenceRule(
        'FREQ=DAILY;INTERVAL=9999;COUNT=99999;UNKNOWN=FOO;MALFORMED',
      );
      expect(parsed).toEqual({
        freq: 'DAILY',
        interval: 365,
        count: 1000,
      });

      expect(parseRecurrenceRule('FREQ=DAILY;INTERVAL=0;COUNT=-5')).toEqual({
        freq: 'DAILY',
        interval: 1,
      });
    });

    it('returns null for null, empty, missing FREQ, or unsupported FREQ', () => {
      expect(parseRecurrenceRule(null)).toBeNull();
      expect(parseRecurrenceRule(undefined)).toBeNull();
      expect(parseRecurrenceRule('   ')).toBeNull();
      expect(parseRecurrenceRule('RRULE:')).toBeNull();
      expect(parseRecurrenceRule('INTERVAL=2;COUNT=5')).toBeNull();
      expect(parseRecurrenceRule('FREQ=HOURLY')).toBeNull();
    });

    it('evaluates isRecurrenceRuleEndedBefore and getWeekdayCodeForDateIso accurately', () => {
      expect(
        isRecurrenceRuleEndedBefore(
          'FREQ=DAILY;UNTIL=20260301T000000Z',
          '2026-03-02T00:00:00.000Z',
        ),
      ).toBe(true);
      expect(
        isRecurrenceRuleEndedBefore(
          'FREQ=DAILY;UNTIL=20260301T000000Z',
          '2026-03-01T00:00:00.000Z',
        ),
      ).toBe(false);
      expect(isRecurrenceRuleEndedBefore('FREQ=DAILY', '2026-03-02T00:00:00.000Z')).toBe(false);
      expect(isRecurrenceRuleEndedBefore('FREQ=DAILY;UNTIL=20260301T000000Z', 'not-a-date')).toBe(
        false,
      );

      // 2026-03-08 is Sunday
      expect(getWeekdayCodeForDateIso('2026-03-08')).toBe('SU');
      expect(getWeekdayCodeForDateIso('2026-03-09')).toBe('MO');
      expect(getWeekdayCodeForDateIso('2026-03-14')).toBe('SA');
      expect(getWeekdayCodeForDateIso('2026-02-30')).toBeNull();
      expect(getWeekdayCodeForDateIso('invalid')).toBeNull();
    });
  });

  describe('expandRecurrenceWindow', () => {
    it('falls back to the single anchor occurrence when recurrenceRule is empty or unparseable', () => {
      const inWindow = expandRecurrenceWindow({
        startAt: '2026-06-10T10:00:00.000Z',
        endAt: '2026-06-10T11:00:00.000Z',
        recurrenceRule: null,
        windowStart: '2026-06-01T00:00:00.000Z',
        windowEnd: '2026-06-30T00:00:00.000Z',
      });
      expect(inWindow).toEqual([
        {
          startAt: '2026-06-10T10:00:00.000Z',
          endAt: '2026-06-10T11:00:00.000Z',
          occurrenceDateIso: '2026-06-10',
          occurrenceIndex: 0,
        },
      ]);

      const outsideWindow = expandRecurrenceWindow({
        startAt: '2026-06-10T10:00:00.000Z',
        endAt: '2026-06-10T11:00:00.000Z',
        recurrenceRule: 'INVALID',
        windowStart: '2026-07-01T00:00:00.000Z',
        windowEnd: '2026-07-31T00:00:00.000Z',
      });
      expect(outsideWindow).toEqual([]);

      // Invalid/reversed bounds return []
      expect(
        expandRecurrenceWindow({
          startAt: '2026-06-10T10:00:00.000Z',
          endAt: '2026-06-10T11:00:00.000Z',
          recurrenceRule: 'FREQ=DAILY',
          windowStart: '2026-06-20T00:00:00.000Z',
          windowEnd: '2026-06-10T00:00:00.000Z',
        }),
      ).toEqual([]);
    });

    it('expands DAILY rules with INTERVAL, COUNT, UNTIL, and fast-forwarding from distant anchors', () => {
      const intervalDaily = expandRecurrenceWindow({
        startAt: '2026-01-01T09:00:00.000Z',
        endAt: '2026-01-01T09:30:00.000Z',
        recurrenceRule: 'FREQ=DAILY;INTERVAL=3',
        windowStart: '2026-01-01T00:00:00.000Z',
        windowEnd: '2026-01-12T00:00:00.000Z',
      });
      expect(intervalDaily.map((item) => item.occurrenceDateIso)).toEqual([
        '2026-01-01',
        '2026-01-04',
        '2026-01-07',
        '2026-01-10',
      ]);

      // COUNT stops after exactly 3 total occurrences from anchor
      const countDaily = expandRecurrenceWindow({
        startAt: '2026-01-01T09:00:00.000Z',
        endAt: '2026-01-01T10:00:00.000Z',
        recurrenceRule: 'FREQ=DAILY;COUNT=3',
        windowStart: '2026-01-02T00:00:00.000Z',
        windowEnd: '2026-01-15T00:00:00.000Z',
      });
      expect(countDaily.map((item) => item.occurrenceDateIso)).toEqual([
        '2026-01-02',
        '2026-01-03',
      ]);
      expect(countDaily.map((item) => item.occurrenceIndex)).toEqual([1, 2]);

      // UNTIL is inclusive of exact timestamp and excludes strictly after
      const untilDaily = expandRecurrenceWindow({
        startAt: '2026-01-01T09:00:00.000Z',
        endAt: '2026-01-01T10:00:00.000Z',
        recurrenceRule: 'FREQ=DAILY;UNTIL=20260103T090000Z',
        windowStart: '2026-01-01T00:00:00.000Z',
        windowEnd: '2026-01-10T00:00:00.000Z',
      });
      expect(untilDaily.map((item) => item.occurrenceDateIso)).toEqual([
        '2026-01-01',
        '2026-01-02',
        '2026-01-03',
      ]);

      // Anchor years before windowStart fast-forwards accurately without hitting step cap
      const distantDaily = expandRecurrenceWindow({
        startAt: '2010-01-01T08:00:00.000Z',
        endAt: '2010-01-01T08:30:00.000Z',
        recurrenceRule: 'FREQ=DAILY;INTERVAL=2',
        windowStart: '2026-05-01T00:00:00.000Z',
        windowEnd: '2026-05-06T00:00:00.000Z',
      });
      expect(distantDaily.length).toBeGreaterThanOrEqual(2);
      expect(distantDaily.length).toBeLessThanOrEqual(3);
      for (let i = 1; i < distantDaily.length; i += 1) {
        const prevMs = Date.parse(distantDaily[i - 1]?.startAt ?? '');
        const currMs = Date.parse(distantDaily[i]?.startAt ?? '');
        expect(currMs - prevMs).toBe(2 * 24 * 60 * 60 * 1000);
      }
    });

    it('expands WEEKLY rules with BYDAY and INTERVAL without emitting dates before anchor', () => {
      // 2026-03-04 is Wednesday; BYDAY=MO,WE,FR with INTERVAL=2
      // Week 0 (Mar 1..7): skips Monday Mar 2 (before anchor), emits Wed Mar 4, Fri Mar 6
      // Week 2 (Mar 15..21): emits Mon Mar 16, Wed Mar 18, Fri Mar 20
      const biWeekly = expandRecurrenceWindow({
        startAt: '2026-03-04T15:00:00.000Z',
        endAt: '2026-03-04T16:00:00.000Z',
        recurrenceRule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR',
        windowStart: '2026-03-01T00:00:00.000Z',
        windowEnd: '2026-03-25T00:00:00.000Z',
      });
      expect(biWeekly.map((item) => item.occurrenceDateIso)).toEqual([
        '2026-03-04',
        '2026-03-06',
        '2026-03-16',
        '2026-03-18',
        '2026-03-20',
      ]);
    });

    it('expands MONTHLY rules with end-of-month clamping for non-leap Feb 28 and leap Feb 29', () => {
      const nonLeap = expandRecurrenceWindow({
        startAt: '2025-01-31T10:00:00.000Z',
        endAt: '2025-01-31T11:00:00.000Z',
        recurrenceRule: 'FREQ=MONTHLY',
        windowStart: '2025-01-01T00:00:00.000Z',
        windowEnd: '2025-05-05T00:00:00.000Z',
      });
      expect(nonLeap.map((item) => item.occurrenceDateIso)).toEqual([
        '2025-01-31',
        '2025-02-28',
        '2025-03-31',
        '2025-04-30',
      ]);

      const leapYear = expandRecurrenceWindow({
        startAt: '2024-01-31T10:00:00.000Z',
        endAt: '2024-01-31T11:00:00.000Z',
        recurrenceRule: 'FREQ=MONTHLY',
        windowStart: '2024-01-01T00:00:00.000Z',
        windowEnd: '2024-05-05T00:00:00.000Z',
      });
      expect(leapYear.map((item) => item.occurrenceDateIso)).toEqual([
        '2024-01-31',
        '2024-02-29',
        '2024-03-31',
        '2024-04-30',
      ]);
    });

    it('preserves local wall-clock time across DST spring-forward and fall-back transitions', () => {
      // America/New_York springs forward on 2026-03-08 (EST UTC-5 -> EDT UTC-4).
      // 09:00 local must be 14:00Z on Mar 7 and 13:00Z on Mar 8 & Mar 9.
      const springForward = expandRecurrenceWindow({
        startAt: '2026-03-07T14:00:00.000Z',
        endAt: '2026-03-07T15:00:00.000Z',
        recurrenceRule: 'FREQ=DAILY',
        timezone: 'America/New_York',
        windowStart: '2026-03-07T00:00:00.000Z',
        windowEnd: '2026-03-10T00:00:00.000Z',
      });
      expect(springForward.map((item) => item.startAt)).toEqual([
        '2026-03-07T14:00:00.000Z',
        '2026-03-08T13:00:00.000Z',
        '2026-03-09T13:00:00.000Z',
      ]);
      for (const item of springForward) {
        expect(formatLocalWallClock(item.startAt, 'America/New_York')).toMatch(/ 09:00$/);
      }

      // America/New_York falls back on 2026-11-01 (EDT UTC-4 -> EST UTC-5).
      // 09:00 local must be 13:00Z on Oct 31 and 14:00Z on Nov 1 & Nov 2.
      const fallBack = expandRecurrenceWindow({
        startAt: '2026-10-31T13:00:00.000Z',
        endAt: '2026-10-31T14:00:00.000Z',
        recurrenceRule: 'FREQ=DAILY',
        timezone: 'America/New_York',
        windowStart: '2026-10-31T00:00:00.000Z',
        windowEnd: '2026-11-03T00:00:00.000Z',
      });
      expect(fallBack.map((item) => item.startAt)).toEqual([
        '2026-10-31T13:00:00.000Z',
        '2026-11-01T14:00:00.000Z',
        '2026-11-02T14:00:00.000Z',
      ]);
      for (const item of fallBack) {
        expect(formatLocalWallClock(item.startAt, 'America/New_York')).toMatch(/ 09:00$/);
      }

      // Non-existent local wall-clock time during spring-forward (02:30 America/New_York) settles cleanly
      const gapTime = expandRecurrenceWindow({
        startAt: '2026-03-07T07:30:00.000Z',
        endAt: '2026-03-07T08:00:00.000Z',
        recurrenceRule: 'FREQ=DAILY',
        timezone: 'America/New_York',
        windowStart: '2026-03-07T00:00:00.000Z',
        windowEnd: '2026-03-10T00:00:00.000Z',
      });
      expect(gapTime).toHaveLength(3);
      expect(gapTime[2]?.startAt).toBe('2026-03-09T06:30:00.000Z');
    });

    it('keeps all-day recurring events anchored in UTC regardless of timezone', () => {
      const allDay = expandRecurrenceWindow({
        startAt: '2026-03-07T00:00:00.000Z',
        endAt: '2026-03-08T00:00:00.000Z',
        recurrenceRule: 'FREQ=DAILY',
        timezone: 'America/New_York',
        allDay: true,
        windowStart: '2026-03-07T00:00:00.000Z',
        windowEnd: '2026-03-10T00:00:00.000Z',
      });
      expect(allDay.map((item) => [item.startAt, item.endAt])).toEqual([
        ['2026-03-07T00:00:00.000Z', '2026-03-08T00:00:00.000Z'],
        ['2026-03-08T00:00:00.000Z', '2026-03-09T00:00:00.000Z'],
        ['2026-03-09T00:00:00.000Z', '2026-03-10T00:00:00.000Z'],
      ]);
    });

    it('enforces maxInstances and hard iteration/instance caps safely over multi-year windows', () => {
      const explicitCap = expandRecurrenceWindow({
        startAt: '2026-01-01T10:00:00.000Z',
        endAt: '2026-01-01T10:30:00.000Z',
        recurrenceRule: 'FREQ=DAILY',
        windowStart: '2026-01-01T00:00:00.000Z',
        windowEnd: '2027-01-01T00:00:00.000Z',
        maxInstances: 10,
      });
      expect(explicitCap).toHaveLength(10);

      // Even when caller requests maxInstances above HARD_MAX_INSTANCES (1000), output is capped at 1000
      const hardCap = expandRecurrenceWindow({
        startAt: '2020-01-01T10:00:00.000Z',
        endAt: '2020-01-01T10:30:00.000Z',
        recurrenceRule: 'FREQ=DAILY',
        windowStart: '2020-01-01T00:00:00.000Z',
        windowEnd: '2040-01-01T00:00:00.000Z',
        maxInstances: 5000,
      });
      expect(hardCap).toHaveLength(1000);

      // With COUNT set and window far beyond HARD_MAX_STEPS (4000 days > 10.9 years), iteration stops safely
      const distantCount = expandRecurrenceWindow({
        startAt: '2000-01-01T10:00:00.000Z',
        endAt: '2000-01-01T10:30:00.000Z',
        recurrenceRule: 'FREQ=DAILY;COUNT=1000',
        windowStart: '2025-01-01T00:00:00.000Z',
        windowEnd: '2026-01-01T00:00:00.000Z',
      });
      expect(distantCount).toEqual([]);
    });

    it('includes overnight occurrences that started before windowStart and overlap into the window', () => {
      const overnight = expandRecurrenceWindow({
        startAt: '2026-06-01T23:00:00.000Z',
        endAt: '2026-06-02T01:00:00.000Z',
        recurrenceRule: 'FREQ=DAILY',
        windowStart: '2026-06-02T00:00:00.000Z',
        windowEnd: '2026-06-03T00:00:00.000Z',
      });
      expect(overnight.map((item) => item.startAt)).toEqual([
        '2026-06-01T23:00:00.000Z',
        '2026-06-02T23:00:00.000Z',
      ]);
    });
  });

  describe('expandPlainDateRecurrence', () => {
    it('expands DAILY, WEEKLY+BYDAY, MONTHLY clamping, YEARLY leap clamping, COUNT, and UNTIL', () => {
      expect(
        expandPlainDateRecurrence({
          anchorDateIso: '2026-03-02',
          recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO,TH;COUNT=4',
          windowStartIso: '2026-03-01',
          windowEndIso: '2026-03-31',
        }),
      ).toEqual(['2026-03-02', '2026-03-05', '2026-03-09', '2026-03-12']);

      expect(
        expandPlainDateRecurrence({
          anchorDateIso: '2025-01-31',
          recurrenceRule: 'FREQ=MONTHLY;UNTIL=20250430',
          windowStartIso: '2025-01-01',
          windowEndIso: '2025-12-31',
        }),
      ).toEqual(['2025-01-31', '2025-02-28', '2025-03-31', '2025-04-30']);

      expect(
        expandPlainDateRecurrence({
          anchorDateIso: '2024-02-29',
          recurrenceRule: 'FREQ=YEARLY',
          windowStartIso: '2024-01-01',
          windowEndIso: '2028-12-31',
        }),
      ).toEqual(['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']);
    });

    it('handles non-recurring fallback, inclusive window bounds, invalid dates, and maxInstances', () => {
      expect(
        expandPlainDateRecurrence({
          anchorDateIso: '2026-06-15',
          recurrenceRule: null,
          windowStartIso: '2026-06-15',
          windowEndIso: '2026-06-15',
        }),
      ).toEqual(['2026-06-15']);

      expect(
        expandPlainDateRecurrence({
          anchorDateIso: '2026-06-15',
          recurrenceRule: null,
          windowStartIso: '2026-06-16',
          windowEndIso: '2026-06-20',
        }),
      ).toEqual([]);

      expect(
        expandPlainDateRecurrence({
          anchorDateIso: '2026-02-30',
          recurrenceRule: 'FREQ=DAILY',
          windowStartIso: '2026-02-01',
          windowEndIso: '2026-03-01',
        }),
      ).toEqual([]);

      expect(
        expandPlainDateRecurrence({
          anchorDateIso: '2026-06-01',
          recurrenceRule: 'FREQ=DAILY',
          windowStartIso: '2026-06-10',
          windowEndIso: '2026-06-01',
        }),
      ).toEqual([]);

      const capped = expandPlainDateRecurrence({
        anchorDateIso: '2026-01-01',
        recurrenceRule: 'FREQ=DAILY',
        windowStartIso: '2026-01-01',
        windowEndIso: '2026-12-31',
        maxInstances: 5,
      });
      expect(capped).toEqual([
        '2026-01-01',
        '2026-01-02',
        '2026-01-03',
        '2026-01-04',
        '2026-01-05',
      ]);
    });
  });
});
