import {
  type ApiErrorCode,
  type CalendarEvent,
  type CalendarEventStatus,
  CalendarEventStatusSchema,
  type CalendarProviderId,
  type CalendarSyncStatus,
  type FreeBusySlot,
  IdSchema,
  IsoDateTimeSchema,
  expandRecurrenceWindow,
  isRecurrenceRuleEndedBefore,
  parseRecurrenceRule,
} from '@cedar/domain';
import { and, asc, eq, gt, isNotNull, isNull, lt, or } from 'drizzle-orm';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { type CedarDb, createDb } from '../../db/client';
import { calendarEvents } from '../../db/schema';
import type { AppEnv } from '../../env';
import {
  buildCalendarReminderJobStatements,
  scheduleHubAlarmBestEffort,
} from '../notifications/service';

export class CalendarError extends Error {
  readonly code: ApiErrorCode;
  readonly status: ContentfulStatusCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ApiErrorCode,
    status: ContentfulStatusCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CalendarError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface CalendarServiceDeps {
  d1: D1Database;
  userHub?: AppEnv['USER_HUB'];
  now?: () => Date;
}

export const DEFAULT_LIST_EVENTS_LIMIT = 500;
export const MAX_LIST_EVENTS_LIMIT = 1000;

export interface ListEventsOptions {
  from?: string;
  to?: string;
  limit?: number;
}

export interface ListEventsResult {
  events: CalendarEvent[];
}

export interface FreeBusyOptions {
  from: string;
  to: string;
}

export interface FreeBusyResult {
  from: string;
  to: string;
  slots: FreeBusySlot[];
}

export interface DeleteCalendarEventResult {
  deleted: true;
  id: string;
  syncSeq: number;
}

export interface BusyIntervalInput {
  startMs: number;
  endMs: number;
  source: 'internal' | 'external';
}

export const CreateCalendarEventInputSchema = z
  .object({
    id: IdSchema.optional(),
    title: z.string().trim().min(1).max(200),
    description: z.string().max(4_000).nullable().optional(),
    startAt: IsoDateTimeSchema,
    endAt: IsoDateTimeSchema,
    allDay: z.boolean().optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    location: z.string().max(240).nullable().optional(),
    status: CalendarEventStatusSchema.optional(),
    recurrenceRule: z.string().max(255).nullable().optional(),
    sourceNoteId: IdSchema.nullable().optional(),
    sourceQuote: z.string().max(500).nullable().optional(),
    reminderMinutesBefore: z.number().int().nonnegative().max(10_080).nullable().optional(),
  })
  .refine((data) => new Date(data.endAt).getTime() > new Date(data.startAt).getTime(), {
    message: 'endAt must be strictly after startAt',
    path: ['endAt'],
  });
export type CreateCalendarEventInput = z.infer<typeof CreateCalendarEventInputSchema>;

export const UpdateCalendarEventInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(4_000).nullable().optional(),
    startAt: IsoDateTimeSchema.optional(),
    endAt: IsoDateTimeSchema.optional(),
    allDay: z.boolean().optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    location: z.string().max(240).nullable().optional(),
    status: CalendarEventStatusSchema.optional(),
    recurrenceRule: z.string().max(255).nullable().optional(),
    sourceNoteId: IdSchema.nullable().optional(),
    sourceQuote: z.string().max(500).nullable().optional(),
    reminderMinutesBefore: z.number().int().nonnegative().max(10_080).nullable().optional(),
    expectedVersion: z.number().int().nonnegative().optional(),
  })
  .refine(
    (data) => {
      if (data.startAt !== undefined && data.endAt !== undefined) {
        return new Date(data.endAt).getTime() > new Date(data.startAt).getTime();
      }
      return true;
    },
    {
      message: 'endAt must be strictly after startAt',
      path: ['endAt'],
    },
  );
export type UpdateCalendarEventInput = z.infer<typeof UpdateCalendarEventInputSchema>;

interface RawCalendarEventRow {
  id: string;
  user_id: string;
  connection_id: string | null;
  title: string;
  description: string | null;
  start_at: string;
  end_at: string;
  all_day: number | boolean;
  timezone: string;
  location: string | null;
  status: CalendarEventStatus;
  sync_status: CalendarSyncStatus;
  provider_id: CalendarProviderId | null;
  external_calendar_id: string | null;
  external_event_id: string | null;
  external_etag: string | null;
  recurrence_rule: string | null;
  source_note_id: string | null;
  source_quote: string | null;
  reminder_minutes_before: number | null;
  version: number;
  sync_seq: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

function normalizeIsoDateTime(value: string, fieldName: string): string {
  const parsed = IsoDateTimeSchema.safeParse(value);
  if (!parsed.success) {
    throw new CalendarError(
      'VALIDATION_ERROR',
      400,
      `${fieldName} must be a valid ISO-8601 datetime with timezone offset`,
    );
  }
  return new Date(parsed.data).toISOString();
}

function buildEventFtsBody(
  description: string | null,
  location: string | null,
  sourceQuote: string | null,
): string {
  return [description, location, sourceQuote]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join('\n');
}

function mapDrizzleEventRow(row: typeof calendarEvents.$inferSelect): CalendarEvent {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    description: row.description,
    startAt: row.startAt,
    endAt: row.endAt,
    allDay: row.allDay,
    timezone: row.timezone,
    location: row.location,
    status: row.status,
    syncStatus: row.syncStatus,
    providerId: row.providerId,
    externalCalendarId: row.externalCalendarId,
    externalEventId: row.externalEventId,
    externalEtag: row.externalEtag,
    recurrenceRule: row.recurrenceRule,
    sourceNoteId: row.sourceNoteId,
    sourceQuote: row.sourceQuote,
    reminderMinutesBefore: row.reminderMinutesBefore,
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function mapRawEventRow(row: RawCalendarEventRow): CalendarEvent {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    description: row.description,
    startAt: row.start_at,
    endAt: row.end_at,
    allDay: Boolean(row.all_day),
    timezone: row.timezone,
    location: row.location,
    status: row.status,
    syncStatus: row.sync_status,
    providerId: row.provider_id,
    externalCalendarId: row.external_calendar_id,
    externalEventId: row.external_event_id,
    externalEtag: row.external_etag,
    recurrenceRule: row.recurrence_rule,
    sourceNoteId: row.source_note_id,
    sourceQuote: row.source_quote,
    reminderMinutesBefore:
      row.reminder_minutes_before !== null ? Number(row.reminder_minutes_before) : null,
    version: Number(row.version),
    syncSeq: Number(row.sync_seq),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

/**
 * Merges overlapping or contiguous busy intervals into sorted non-overlapping `FreeBusySlot[]`.
 */
export function mergeBusySlots(intervals: readonly BusyIntervalInput[]): FreeBusySlot[] {
  const valid = intervals
    .filter(
      (item) =>
        Number.isFinite(item.startMs) && Number.isFinite(item.endMs) && item.endMs > item.startMs,
    )
    .sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : a.endMs - b.endMs));

  if (valid.length === 0) {
    return [];
  }

  const merged: Array<{ startMs: number; endMs: number; source: 'internal' | 'external' }> = [];
  for (const item of valid) {
    const previous = merged[merged.length - 1];
    if (!previous || item.startMs > previous.endMs) {
      merged.push({
        startMs: item.startMs,
        endMs: item.endMs,
        source: item.source,
      });
    } else {
      previous.endMs = Math.max(previous.endMs, item.endMs);
      if (previous.source !== item.source) {
        previous.source = 'internal';
      }
    }
  }

  return merged.map((slot) => ({
    startAt: new Date(slot.startMs).toISOString(),
    endAt: new Date(slot.endMs).toISOString(),
    source: slot.source,
  }));
}

export class CalendarService {
  private readonly d1: D1Database;
  private readonly db: CedarDb;
  private readonly userHub: AppEnv['USER_HUB'] | undefined;
  private readonly now: () => Date;

  constructor(deps: CalendarServiceDeps) {
    this.d1 = deps.d1;
    this.db = createDb(deps.d1);
    this.userHub = deps.userHub;
    this.now = deps.now ?? (() => new Date());
  }

  async listEvents(userId: string, options: ListEventsOptions = {}): Promise<ListEventsResult> {
    const rawLimit = options.limit ?? DEFAULT_LIST_EVENTS_LIMIT;
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_LIST_EVENTS_LIMIT) {
      throw new CalendarError(
        'VALIDATION_ERROR',
        400,
        `limit must be an integer between 1 and ${MAX_LIST_EVENTS_LIMIT}`,
      );
    }

    const fromUtc =
      options.from !== undefined && options.from.trim().length > 0
        ? normalizeIsoDateTime(options.from.trim(), 'from')
        : undefined;
    const toUtc =
      options.to !== undefined && options.to.trim().length > 0
        ? normalizeIsoDateTime(options.to.trim(), 'to')
        : undefined;

    if (fromUtc !== undefined && toUtc !== undefined) {
      if (new Date(toUtc).getTime() <= new Date(fromUtc).getTime()) {
        throw new CalendarError('VALIDATION_ERROR', 400, 'to must be strictly after from');
      }
    }

    const conditions = [eq(calendarEvents.userId, userId), isNull(calendarEvents.deletedAt)];
    if (fromUtc !== undefined) {
      const fromFilter = or(
        gt(calendarEvents.endAt, fromUtc),
        isNotNull(calendarEvents.recurrenceRule),
      );
      if (fromFilter) {
        conditions.push(fromFilter);
      }
    }
    if (toUtc !== undefined) {
      conditions.push(lt(calendarEvents.startAt, toUtc));
    }

    const queryLimit =
      fromUtc !== undefined ? Math.max(rawLimit, MAX_LIST_EVENTS_LIMIT * 2) : rawLimit;

    const rows = await this.db
      .select()
      .from(calendarEvents)
      .where(and(...conditions))
      .orderBy(asc(calendarEvents.startAt), asc(calendarEvents.endAt), asc(calendarEvents.id))
      .limit(queryLimit);

    if (fromUtc === undefined) {
      return {
        events: rows.map(mapDrizzleEventRow),
      };
    }

    const fromMs = Date.parse(fromUtc);
    const filtered: CalendarEvent[] = [];
    for (const row of rows) {
      if (row.endAt > fromUtc) {
        filtered.push(mapDrizzleEventRow(row));
      } else if (row.recurrenceRule !== null && row.recurrenceRule.trim().length > 0) {
        const durationMs = Math.max(0, Date.parse(row.endAt) - Date.parse(row.startAt));
        const endedThresholdIso = new Date(fromMs - durationMs).toISOString();
        if (isRecurrenceRuleEndedBefore(row.recurrenceRule, endedThresholdIso)) {
          continue;
        }
        if (toUtc !== undefined) {
          const instances = expandRecurrenceWindow({
            startAt: row.startAt,
            endAt: row.endAt,
            recurrenceRule: row.recurrenceRule,
            windowStart: fromUtc,
            windowEnd: toUtc,
            timezone: row.timezone,
            allDay: row.allDay,
            maxInstances: 1,
          });
          if (instances.length === 0) {
            continue;
          }
          filtered.push(mapDrizzleEventRow(row));
        } else {
          const parsedRule = parseRecurrenceRule(row.recurrenceRule);
          if (!parsedRule) {
            continue;
          }
          if (parsedRule.untilMs !== undefined || parsedRule.count !== undefined) {
            const probeEndMs =
              parsedRule.untilMs !== undefined
                ? Math.max(fromMs + 86_400_000, parsedRule.untilMs + 2 * 86_400_000)
                : fromMs + 10 * 366 * 86_400_000;
            const instances = expandRecurrenceWindow({
              startAt: row.startAt,
              endAt: row.endAt,
              recurrenceRule: row.recurrenceRule,
              windowStart: fromUtc,
              windowEnd: new Date(probeEndMs).toISOString(),
              timezone: row.timezone,
              allDay: row.allDay,
              maxInstances: 1,
            });
            if (instances.length === 0) {
              continue;
            }
          }
          filtered.push(mapDrizzleEventRow(row));
        }
      }

      if (filtered.length >= rawLimit) {
        break;
      }
    }

    return {
      events: filtered,
    };
  }

  async getEventById(userId: string, eventId: string): Promise<CalendarEvent | null> {
    const [row] = await this.db
      .select()
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.id, eventId),
          eq(calendarEvents.userId, userId),
          isNull(calendarEvents.deletedAt),
        ),
      )
      .limit(1);

    return row ? mapDrizzleEventRow(row) : null;
  }

  async createEvent(userId: string, rawInput: CreateCalendarEventInput): Promise<CalendarEvent> {
    const parsed = CreateCalendarEventInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new CalendarError('VALIDATION_ERROR', 400, 'Invalid calendar event payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;

    const startAt = normalizeIsoDateTime(input.startAt, 'startAt');
    const endAt = normalizeIsoDateTime(input.endAt, 'endAt');
    if (new Date(endAt).getTime() <= new Date(startAt).getTime()) {
      throw new CalendarError('VALIDATION_ERROR', 400, 'endAt must be strictly after startAt');
    }

    const eventId = input.id ?? crypto.randomUUID();
    let restoringSoftDeleted = false;
    if (input.id !== undefined) {
      const existing = await this.d1
        .prepare('SELECT id, user_id, deleted_at FROM calendar_events WHERE id = ? LIMIT 1')
        .bind(eventId)
        .first<{ id: string; user_id: string; deleted_at: string | null }>();
      if (existing) {
        if (existing.user_id === userId && existing.deleted_at !== null) {
          restoringSoftDeleted = true;
        } else {
          throw new CalendarError('CONFLICT', 409, 'A calendar event with this id already exists');
        }
      }
    }

    const sourceNoteId = input.sourceNoteId ?? null;
    if (sourceNoteId !== null) {
      await this.assertOwnedNote(userId, sourceNoteId);
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const description = input.description ?? null;
    const allDay = input.allDay ?? false;
    const timezone = input.timezone ?? 'UTC';
    const location = input.location ?? null;
    const status: CalendarEventStatus = input.status ?? 'confirmed';
    const recurrenceRule = input.recurrenceRule ?? null;
    const sourceQuote = input.sourceQuote ?? null;
    const reminderMinutesBefore = input.reminderMinutesBefore ?? null;

    if (restoringSoftDeleted) {
      const restoreGuardSql =
        'EXISTS (SELECT 1 FROM calendar_events WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL)';
      const restoreGuardParams = [eventId, userId] as const;
      const reminderPlan = buildCalendarReminderJobStatements(
        this.d1,
        {
          userId,
          eventId,
          title: input.title,
          startAt,
          status,
          reminderMinutesBefore,
          deletedAt: null,
          now: nowDate,
        },
        { sql: restoreGuardSql, params: restoreGuardParams },
      );

      const restoreStatements: D1PreparedStatement[] = [
        this.d1
          .prepare(
            `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
             SELECT ?, 1, ?
             WHERE ${restoreGuardSql}
             ON CONFLICT(user_id) DO UPDATE SET
               current_seq = user_sync_cursors.current_seq + 1,
               updated_at = excluded.updated_at`,
          )
          .bind(userId, nowIso, ...restoreGuardParams),
        ...reminderPlan.statements,
      ];
      const restoreUpdateIndex = restoreStatements.length;
      restoreStatements.push(
        this.d1
          .prepare(
            `UPDATE calendar_events
             SET title = ?,
                 description = ?,
                 start_at = ?,
                 end_at = ?,
                 all_day = ?,
                 timezone = ?,
                 location = ?,
                 status = ?,
                 recurrence_rule = ?,
                 source_note_id = ?,
                 source_quote = ?,
                 reminder_minutes_before = ?,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?,
                 deleted_at = NULL
             WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL
             RETURNING
               id, user_id, connection_id, title, description, start_at, end_at,
               all_day, timezone, location, status, sync_status,
               provider_id, external_calendar_id, external_event_id, external_etag,
               recurrence_rule, source_note_id, source_quote, reminder_minutes_before,
               version, sync_seq, created_at, updated_at, deleted_at`,
          )
          .bind(
            input.title,
            description,
            startAt,
            endAt,
            allDay ? 1 : 0,
            timezone,
            location,
            status,
            recurrenceRule,
            sourceNoteId,
            sourceQuote,
            reminderMinutesBefore,
            userId,
            nowIso,
            eventId,
            userId,
          ),
      );

      const restoreResults = await this.d1.batch(restoreStatements);
      const restoredRow = restoreResults[restoreUpdateIndex]?.results[0] as
        | RawCalendarEventRow
        | undefined;
      if (!restoredRow) {
        throw new CalendarError('CONFLICT', 409, 'A calendar event with this id already exists');
      }

      const ftsStatements: D1PreparedStatement[] = [];
      this.appendEventFtsUpsert(
        ftsStatements,
        userId,
        eventId,
        restoredRow.title,
        buildEventFtsBody(restoredRow.description, restoredRow.location, restoredRow.source_quote),
      );
      await this.d1.batch(ftsStatements);

      if (reminderPlan.scheduledJob !== null) {
        await scheduleHubAlarmBestEffort(this.userHub, {
          id: reminderPlan.scheduledJob.id,
          userId,
          kind: 'exact',
          entityType: 'calendar_event',
          entityId: eventId,
          fireAtMs: reminderPlan.scheduledJob.fireAtMs,
          payloadJson: reminderPlan.scheduledJob.payloadJson,
        });
      }

      return mapRawEventRow(restoredRow);
    }

    const reminderPlan = buildCalendarReminderJobStatements(this.d1, {
      userId,
      eventId,
      title: input.title,
      startAt,
      status,
      reminderMinutesBefore,
      deletedAt: null,
      now: nowDate,
    });

    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `INSERT INTO calendar_events (
             id, user_id, connection_id, title, description, start_at, end_at,
             all_day, timezone, location, status, sync_status,
             provider_id, external_calendar_id, external_event_id, external_etag,
             recurrence_rule, source_note_id, source_quote, reminder_minutes_before,
             version, sync_seq, created_at, updated_at, deleted_at
           ) VALUES (
             ?, ?, NULL, ?, ?, ?, ?,
             ?, ?, ?, ?, 'local_only',
             NULL, NULL, NULL, NULL,
             ?, ?, ?, ?,
             1,
             (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
             ?, ?, NULL
           )
           RETURNING
             id, user_id, connection_id, title, description, start_at, end_at,
             all_day, timezone, location, status, sync_status,
             provider_id, external_calendar_id, external_event_id, external_etag,
             recurrence_rule, source_note_id, source_quote, reminder_minutes_before,
             version, sync_seq, created_at, updated_at, deleted_at`,
        )
        .bind(
          eventId,
          userId,
          input.title,
          description,
          startAt,
          endAt,
          allDay ? 1 : 0,
          timezone,
          location,
          status,
          recurrenceRule,
          sourceNoteId,
          sourceQuote,
          reminderMinutesBefore,
          userId,
          nowIso,
          nowIso,
        ),
    ];

    this.appendEventFtsUpsert(
      statements,
      userId,
      eventId,
      input.title,
      buildEventFtsBody(description, location, sourceQuote),
    );
    statements.push(...reminderPlan.statements);

    const results = await this.d1.batch(statements);
    const insertedRow = results[1]?.results[0] as RawCalendarEventRow | undefined;
    if (!insertedRow) {
      throw new CalendarError('INTERNAL_ERROR', 500, 'Failed to create calendar event');
    }

    if (reminderPlan.scheduledJob !== null) {
      await scheduleHubAlarmBestEffort(this.userHub, {
        id: reminderPlan.scheduledJob.id,
        userId,
        kind: 'exact',
        entityType: 'calendar_event',
        entityId: eventId,
        fireAtMs: reminderPlan.scheduledJob.fireAtMs,
        payloadJson: reminderPlan.scheduledJob.payloadJson,
      });
    }

    return mapRawEventRow(insertedRow);
  }

  async updateEvent(
    userId: string,
    eventId: string,
    rawInput: UpdateCalendarEventInput,
  ): Promise<CalendarEvent> {
    const parsed = UpdateCalendarEventInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new CalendarError('VALIDATION_ERROR', 400, 'Invalid calendar event update payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;

    const [existing] = await this.db
      .select()
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.id, eventId),
          eq(calendarEvents.userId, userId),
          isNull(calendarEvents.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new CalendarError('NOT_FOUND', 404, 'Calendar event not found');
    }

    if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
      throw new CalendarError('CONFLICT', 409, 'Calendar event version conflict', {
        expectedVersion: input.expectedVersion,
        currentVersion: existing.version,
      });
    }

    const nextStartAt =
      input.startAt !== undefined
        ? normalizeIsoDateTime(input.startAt, 'startAt')
        : existing.startAt;
    const nextEndAt =
      input.endAt !== undefined ? normalizeIsoDateTime(input.endAt, 'endAt') : existing.endAt;

    if (new Date(nextEndAt).getTime() <= new Date(nextStartAt).getTime()) {
      throw new CalendarError('VALIDATION_ERROR', 400, 'endAt must be strictly after startAt');
    }

    const nextSourceNoteId =
      input.sourceNoteId !== undefined ? input.sourceNoteId : existing.sourceNoteId;
    if (nextSourceNoteId !== null && nextSourceNoteId !== existing.sourceNoteId) {
      await this.assertOwnedNote(userId, nextSourceNoteId);
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const nextTitle = input.title !== undefined ? input.title : existing.title;
    const nextDescription =
      input.description !== undefined ? input.description : existing.description;
    const nextAllDay = input.allDay !== undefined ? input.allDay : existing.allDay;
    const nextTimezone = input.timezone !== undefined ? input.timezone : existing.timezone;
    const nextLocation = input.location !== undefined ? input.location : existing.location;
    const nextStatus = input.status !== undefined ? input.status : existing.status;
    const nextRecurrenceRule =
      input.recurrenceRule !== undefined ? input.recurrenceRule : existing.recurrenceRule;
    const nextSourceQuote =
      input.sourceQuote !== undefined ? input.sourceQuote : existing.sourceQuote;
    const nextReminderMinutesBefore =
      input.reminderMinutesBefore !== undefined
        ? input.reminderMinutesBefore
        : existing.reminderMinutesBefore;

    const eventGuardSql =
      input.expectedVersion !== undefined
        ? 'EXISTS (SELECT 1 FROM calendar_events WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND version = ?)'
        : 'EXISTS (SELECT 1 FROM calendar_events WHERE id = ? AND user_id = ? AND deleted_at IS NULL)';
    const eventGuardParams: unknown[] =
      input.expectedVersion !== undefined
        ? [eventId, userId, input.expectedVersion]
        : [eventId, userId];

    const reminderPlan = buildCalendarReminderJobStatements(
      this.d1,
      {
        userId,
        eventId,
        title: nextTitle,
        startAt: nextStartAt,
        status: nextStatus,
        reminderMinutesBefore: nextReminderMinutesBefore,
        deletedAt: null,
        now: nowDate,
      },
      { sql: eventGuardSql, params: eventGuardParams },
    );

    const statements: D1PreparedStatement[] = [
      this.d1
        .prepare(
          `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
           SELECT ?, 1, ?
           WHERE ${eventGuardSql}
           ON CONFLICT(user_id) DO UPDATE SET
             current_seq = user_sync_cursors.current_seq + 1,
             updated_at = excluded.updated_at`,
        )
        .bind(userId, nowIso, ...eventGuardParams),
      ...reminderPlan.statements,
    ];

    const updateResultIndex = statements.length;
    if (input.expectedVersion !== undefined) {
      statements.push(
        this.d1
          .prepare(
            `UPDATE calendar_events
             SET title = ?,
                 description = ?,
                 start_at = ?,
                 end_at = ?,
                 all_day = ?,
                 timezone = ?,
                 location = ?,
                 status = ?,
                 recurrence_rule = ?,
                 source_note_id = ?,
                 source_quote = ?,
                 reminder_minutes_before = ?,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND version = ?
             RETURNING
               id, user_id, connection_id, title, description, start_at, end_at,
               all_day, timezone, location, status, sync_status,
               provider_id, external_calendar_id, external_event_id, external_etag,
               recurrence_rule, source_note_id, source_quote, reminder_minutes_before,
               version, sync_seq, created_at, updated_at, deleted_at`,
          )
          .bind(
            nextTitle,
            nextDescription,
            nextStartAt,
            nextEndAt,
            nextAllDay ? 1 : 0,
            nextTimezone,
            nextLocation,
            nextStatus,
            nextRecurrenceRule,
            nextSourceNoteId,
            nextSourceQuote,
            nextReminderMinutesBefore,
            userId,
            nowIso,
            eventId,
            userId,
            input.expectedVersion,
          ),
      );
    } else {
      statements.push(
        this.d1
          .prepare(
            `UPDATE calendar_events
             SET title = ?,
                 description = ?,
                 start_at = ?,
                 end_at = ?,
                 all_day = ?,
                 timezone = ?,
                 location = ?,
                 status = ?,
                 recurrence_rule = ?,
                 source_note_id = ?,
                 source_quote = ?,
                 reminder_minutes_before = ?,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL
             RETURNING
               id, user_id, connection_id, title, description, start_at, end_at,
               all_day, timezone, location, status, sync_status,
               provider_id, external_calendar_id, external_event_id, external_etag,
               recurrence_rule, source_note_id, source_quote, reminder_minutes_before,
               version, sync_seq, created_at, updated_at, deleted_at`,
          )
          .bind(
            nextTitle,
            nextDescription,
            nextStartAt,
            nextEndAt,
            nextAllDay ? 1 : 0,
            nextTimezone,
            nextLocation,
            nextStatus,
            nextRecurrenceRule,
            nextSourceNoteId,
            nextSourceQuote,
            nextReminderMinutesBefore,
            userId,
            nowIso,
            eventId,
            userId,
          ),
      );
    }

    const results = await this.d1.batch(statements);
    const updatedRow = results[updateResultIndex]?.results[0] as RawCalendarEventRow | undefined;
    if (!updatedRow) {
      throw new CalendarError(
        input.expectedVersion !== undefined ? 'CONFLICT' : 'NOT_FOUND',
        input.expectedVersion !== undefined ? 409 : 404,
        input.expectedVersion !== undefined
          ? 'Calendar event version conflict'
          : 'Calendar event not found',
      );
    }

    const ftsStatements: D1PreparedStatement[] = [];
    this.appendEventFtsUpsert(
      ftsStatements,
      userId,
      eventId,
      updatedRow.title,
      buildEventFtsBody(updatedRow.description, updatedRow.location, updatedRow.source_quote),
    );
    await this.d1.batch(ftsStatements);

    if (reminderPlan.scheduledJob !== null) {
      await scheduleHubAlarmBestEffort(this.userHub, {
        id: reminderPlan.scheduledJob.id,
        userId,
        kind: 'exact',
        entityType: 'calendar_event',
        entityId: eventId,
        fireAtMs: reminderPlan.scheduledJob.fireAtMs,
        payloadJson: reminderPlan.scheduledJob.payloadJson,
      });
    }

    return mapRawEventRow(updatedRow);
  }

  async deleteEvent(userId: string, eventId: string): Promise<DeleteCalendarEventResult> {
    const [existing] = await this.db
      .select({ id: calendarEvents.id })
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.id, eventId),
          eq(calendarEvents.userId, userId),
          isNull(calendarEvents.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new CalendarError('NOT_FOUND', 404, 'Calendar event not found');
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const cancelReminderPlan = buildCalendarReminderJobStatements(this.d1, {
      userId,
      eventId,
      title: '',
      startAt: nowIso,
      status: 'cancelled',
      reminderMinutesBefore: null,
      deletedAt: nowIso,
      now: nowDate,
    });
    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `UPDATE calendar_events
           SET deleted_at = ?,
               updated_at = ?,
               version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL
           RETURNING sync_seq`,
        )
        .bind(nowIso, nowIso, userId, eventId, userId),
      this.d1
        .prepare('DELETE FROM search_fts WHERE entity_id = ? AND user_id = ? AND entity_type = ?')
        .bind(eventId, userId, 'event'),
      ...cancelReminderPlan.statements,
    ];

    const results = await this.d1.batch(statements);
    const deletedRow = results[1]?.results[0] as { sync_seq: number } | undefined;
    if (!deletedRow) {
      throw new CalendarError('NOT_FOUND', 404, 'Calendar event not found');
    }

    return {
      deleted: true,
      id: eventId,
      syncSeq: Number(deletedRow.sync_seq),
    };
  }

  async getFreeBusy(userId: string, options: FreeBusyOptions): Promise<FreeBusyResult> {
    const fromUtc = normalizeIsoDateTime(options.from.trim(), 'from');
    const toUtc = normalizeIsoDateTime(options.to.trim(), 'to');
    const fromMs = new Date(fromUtc).getTime();
    const toMs = new Date(toUtc).getTime();

    if (toMs <= fromMs) {
      throw new CalendarError('VALIDATION_ERROR', 400, 'to must be strictly after from');
    }

    const rows = await this.db
      .select({
        startAt: calendarEvents.startAt,
        endAt: calendarEvents.endAt,
        providerId: calendarEvents.providerId,
        connectionId: calendarEvents.connectionId,
        recurrenceRule: calendarEvents.recurrenceRule,
        timezone: calendarEvents.timezone,
        allDay: calendarEvents.allDay,
      })
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.userId, userId),
          isNull(calendarEvents.deletedAt),
          eq(calendarEvents.status, 'confirmed'),
          lt(calendarEvents.startAt, toUtc),
          or(gt(calendarEvents.endAt, fromUtc), isNotNull(calendarEvents.recurrenceRule)),
        ),
      )
      .orderBy(asc(calendarEvents.startAt), asc(calendarEvents.endAt));

    const clampedIntervals: BusyIntervalInput[] = [];
    for (const row of rows) {
      const source: 'internal' | 'external' =
        row.providerId !== null || row.connectionId !== null ? 'external' : 'internal';

      if (row.recurrenceRule !== null && row.recurrenceRule.trim().length > 0) {
        const durationMs = Math.max(0, Date.parse(row.endAt) - Date.parse(row.startAt));
        const endedThresholdIso = new Date(fromMs - durationMs).toISOString();
        if (isRecurrenceRuleEndedBefore(row.recurrenceRule, endedThresholdIso)) {
          continue;
        }
        const instances = expandRecurrenceWindow({
          startAt: row.startAt,
          endAt: row.endAt,
          recurrenceRule: row.recurrenceRule,
          windowStart: fromUtc,
          windowEnd: toUtc,
          timezone: row.timezone,
          allDay: row.allDay,
        });
        for (const inst of instances) {
          const clampedStart = Math.max(fromMs, Date.parse(inst.startAt));
          const clampedEnd = Math.min(toMs, Date.parse(inst.endAt));
          if (clampedEnd > clampedStart) {
            clampedIntervals.push({
              startMs: clampedStart,
              endMs: clampedEnd,
              source,
            });
          }
        }
      } else {
        const clampedStart = Math.max(fromMs, new Date(row.startAt).getTime());
        const clampedEnd = Math.min(toMs, new Date(row.endAt).getTime());
        if (clampedEnd > clampedStart) {
          clampedIntervals.push({
            startMs: clampedStart,
            endMs: clampedEnd,
            source,
          });
        }
      }
    }

    return {
      from: fromUtc,
      to: toUtc,
      slots: mergeBusySlots(clampedIntervals),
    };
  }

  private prepareBumpSyncCursor(userId: string, nowIso: string): D1PreparedStatement {
    return this.d1
      .prepare(
        `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
         VALUES (?, 1, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           current_seq = user_sync_cursors.current_seq + 1,
           updated_at = excluded.updated_at
         RETURNING current_seq`,
      )
      .bind(userId, nowIso);
  }

  private appendEventFtsUpsert(
    statements: D1PreparedStatement[],
    userId: string,
    eventId: string,
    title: string,
    body: string,
  ): void {
    statements.push(
      this.d1
        .prepare('DELETE FROM search_fts WHERE entity_id = ? AND user_id = ? AND entity_type = ?')
        .bind(eventId, userId, 'event'),
      this.d1
        .prepare(
          `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
           VALUES (?, ?, 'event', ?, ?, '')`,
        )
        .bind(eventId, userId, title, body),
    );
  }

  private async assertOwnedNote(userId: string, noteId: string): Promise<void> {
    const owned = await this.d1
      .prepare('SELECT id FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL LIMIT 1')
      .bind(noteId, userId)
      .first<{ id: string }>();

    if (!owned) {
      throw new CalendarError('NOT_FOUND', 404, 'Referenced source note not found');
    }
  }
}

export function createCalendarService(deps: CalendarServiceDeps): CalendarService {
  return new CalendarService(deps);
}
