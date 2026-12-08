import {
  type ApiErrorCode,
  type CreateInMindInput,
  CreateInMindInputSchema,
  type InMindItem,
  type InMindStatus,
  InMindStatusSchema,
  IsoDateTimeSchema,
  type SnoozeInMindInput,
  SnoozeInMindInputSchema,
  type Subtask,
  type Task,
  type TaskPriority,
  type TaskStatus,
  type UpdateInMindInput,
  UpdateInMindInputSchema,
} from '@cedar/domain';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { type CedarDb, createDb } from '../../db/client';
import { inMindItems } from '../../db/schema';
import type { AppEnv } from '../../env';
import { computeNextBackoffDays } from '../notifications/service';

const MS_PER_DAY = 86_400_000;
const DEFAULT_NUDGE_INTERVAL_DAYS = 3;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 100;

const OPEN_IN_MIND_STATUSES: readonly InMindStatus[] = ['active', 'snoozed', 'proposed'];
const TERMINAL_IN_MIND_STATUSES = new Set<InMindStatus>([
  'scheduled',
  'done',
  'archived',
  'dismissed',
]);

export class InMindError extends Error {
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
    this.name = 'InMindError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const ScheduleInMindTodayInputSchema = z.object({
  dueAt: IsoDateTimeSchema.optional(),
});
export type ScheduleInMindTodayInput = z.infer<typeof ScheduleInMindTodayInputSchema>;

export interface InMindServiceDeps {
  d1: D1Database;
  userHub?: AppEnv['USER_HUB'];
  now?: () => Date;
}

export interface ListInMindOptions {
  status?: InMindStatus | 'open';
  limit?: number;
}

export interface ListInMindResult {
  items: InMindItem[];
}

export type ScheduledTaskRecord = Task & {
  subtasks: Subtask[];
  archived: boolean;
};

export interface ScheduleTodayResult {
  item: InMindItem;
  task: ScheduledTaskRecord;
}

export interface DeleteInMindResult {
  id: string;
  deleted: true;
  deletedAt: string;
  syncSeq: number;
}

interface RawInMindRow {
  id: string;
  user_id: string;
  title: string;
  context: string | null;
  status: InMindStatus;
  nudge_interval_days: number;
  next_nudge_at: string | null;
  nudge_count: number;
  ignored_nudge_count: number;
  source_note_id: string | null;
  source_quote: string | null;
  version: number;
  sync_seq: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface RawTaskRow {
  id: string;
  user_id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  due_at: string | null;
  scheduled_start_at: string | null;
  scheduled_end_at: string | null;
  estimated_minutes: number | null;
  source_note_id: string | null;
  source_quote: string | null;
  embedded_note: string | null;
  sort_order: number;
  completed_at: string | null;
  version: number;
  sync_seq: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

function normalizeOptionalIso(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const parsed = IsoDateTimeSchema.safeParse(value);
  if (!parsed.success) {
    throw new InMindError('VALIDATION_ERROR', 400, 'Invalid ISO-8601 datetime value');
  }
  return new Date(parsed.data).toISOString();
}

function buildDefaultTodayDueAtIso(now: Date): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 0),
  ).toISOString();
}

function buildTaskFtsBody(description: string | null, sourceQuote: string | null): string {
  return [description, sourceQuote]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join('\n');
}

function mapDrizzleInMindRow(row: typeof inMindItems.$inferSelect): InMindItem {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    context: row.context,
    status: row.status,
    nudgeIntervalDays: row.nudgeIntervalDays,
    nextNudgeAt: row.nextNudgeAt,
    nudgeCount: row.nudgeCount,
    ignoredNudgeCount: row.ignoredNudgeCount,
    sourceNoteId: row.sourceNoteId,
    sourceQuote: row.sourceQuote,
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function mapRawInMindRow(row: RawInMindRow): InMindItem {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    context: row.context,
    status: row.status,
    nudgeIntervalDays: Number(row.nudge_interval_days),
    nextNudgeAt: row.next_nudge_at,
    nudgeCount: Number(row.nudge_count),
    ignoredNudgeCount: Number(row.ignored_nudge_count),
    sourceNoteId: row.source_note_id,
    sourceQuote: row.source_quote,
    version: Number(row.version),
    syncSeq: Number(row.sync_seq),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function mapRawTaskRow(row: RawTaskRow): ScheduledTaskRecord {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    dueAt: row.due_at,
    scheduledStartAt: row.scheduled_start_at,
    scheduledEndAt: row.scheduled_end_at,
    estimatedMinutes: row.estimated_minutes !== null ? Number(row.estimated_minutes) : null,
    sourceNoteId: row.source_note_id,
    sourceQuote: row.source_quote,
    embeddedNote: row.embedded_note,
    sortOrder: Number(row.sort_order),
    completedAt: row.completed_at,
    subtasks: [],
    archived: row.status === 'dismissed',
    version: Number(row.version),
    syncSeq: Number(row.sync_seq),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function buildNudgeJobPayload(itemId: string, title: string, context: string | null): string {
  return JSON.stringify({
    title,
    body: context ?? '',
    deepLink: `/tasks?view=in_mind&nudge=${encodeURIComponent(itemId)}`,
  });
}

export class InMindService {
  private readonly d1: D1Database;
  private readonly db: CedarDb;
  private readonly userHub?: AppEnv['USER_HUB'];
  private readonly now: () => Date;

  constructor(deps: InMindServiceDeps) {
    this.d1 = deps.d1;
    this.db = createDb(deps.d1);
    this.userHub = deps.userHub;
    this.now = deps.now ?? (() => new Date());
  }

  async list(userId: string, options: ListInMindOptions = {}): Promise<ListInMindResult> {
    const rawLimit = options.limit ?? DEFAULT_LIST_LIMIT;
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_LIST_LIMIT) {
      throw new InMindError(
        'VALIDATION_ERROR',
        400,
        `limit must be an integer between 1 and ${MAX_LIST_LIMIT}`,
      );
    }

    const conditions = [eq(inMindItems.userId, userId), isNull(inMindItems.deletedAt)];

    if (options.status === 'open') {
      conditions.push(inArray(inMindItems.status, [...OPEN_IN_MIND_STATUSES]));
    } else if (options.status !== undefined) {
      const statusCheck = InMindStatusSchema.safeParse(options.status);
      if (!statusCheck.success) {
        throw new InMindError('VALIDATION_ERROR', 400, 'Invalid in-mind status filter');
      }
      conditions.push(eq(inMindItems.status, statusCheck.data));
    }

    const rows = await this.db
      .select()
      .from(inMindItems)
      .where(and(...conditions))
      .orderBy(desc(inMindItems.createdAt), desc(inMindItems.id))
      .limit(rawLimit);

    return {
      items: rows.map(mapDrizzleInMindRow),
    };
  }

  async create(userId: string, rawInput: CreateInMindInput): Promise<InMindItem> {
    const parsed = CreateInMindInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new InMindError('VALIDATION_ERROR', 400, 'Invalid in-mind item payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;

    const itemId = input.id ?? crypto.randomUUID();
    if (input.id !== undefined) {
      const existing = await this.d1
        .prepare('SELECT id FROM in_mind_items WHERE id = ? LIMIT 1')
        .bind(itemId)
        .first<{ id: string }>();
      if (existing) {
        throw new InMindError('CONFLICT', 409, 'An in-mind item with this id already exists');
      }
    }

    const sourceNoteId = input.sourceNoteId ?? null;
    if (sourceNoteId !== null) {
      await this.assertOwnedNote(userId, sourceNoteId);
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const nudgeIntervalDays = input.nudgeIntervalDays ?? DEFAULT_NUDGE_INTERVAL_DAYS;
    const nextNudgeDate = new Date(nowDate.getTime() + nudgeIntervalDays * MS_PER_DAY);
    const nextNudgeIso = nextNudgeDate.toISOString();
    const context = input.context ?? null;
    const sourceQuote = input.sourceQuote ?? null;
    const jobId = crypto.randomUUID();
    const payloadJson = buildNudgeJobPayload(itemId, input.title, context);

    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `INSERT INTO in_mind_items (
             id, user_id, title, context, status,
             nudge_interval_days, next_nudge_at, nudge_count, ignored_nudge_count,
             source_note_id, source_quote, version, sync_seq,
             created_at, updated_at, deleted_at
           ) VALUES (
             ?, ?, ?, ?, 'active',
             ?, ?, 0, 0,
             ?, ?, 1,
             (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
             ?, ?, NULL
           )
           RETURNING
             id, user_id, title, context, status,
             nudge_interval_days, next_nudge_at, nudge_count, ignored_nudge_count,
             source_note_id, source_quote, version, sync_seq,
             created_at, updated_at, deleted_at`,
        )
        .bind(
          itemId,
          userId,
          input.title,
          context,
          nudgeIntervalDays,
          nextNudgeIso,
          sourceNoteId,
          sourceQuote,
          userId,
          nowIso,
          nowIso,
        ),
      this.d1
        .prepare(
          `INSERT INTO notification_jobs (
             id, user_id, kind, entity_type, entity_id,
             scheduled_for_utc, status, attempt_count, payload_json,
             last_error, sent_at, created_at, updated_at
           ) VALUES (?, ?, 'in_mind_nudge', 'in_mind', ?, ?, 'pending', 0, ?, NULL, NULL, ?, ?)`,
        )
        .bind(jobId, userId, itemId, nextNudgeIso, payloadJson, nowIso, nowIso),
    ];

    const results = await this.d1.batch(statements);
    const inserted = results[1]?.results[0] as RawInMindRow | undefined;
    if (!inserted) {
      throw new InMindError('INTERNAL_ERROR', 500, 'Failed to create in-mind item');
    }

    await this.scheduleHubAlarm(userId, {
      id: jobId,
      userId,
      kind: 'in_mind_nudge',
      entityType: 'in_mind',
      entityId: itemId,
      fireAtMs: nextNudgeDate.getTime(),
      payloadJson,
    });

    return mapRawInMindRow(inserted);
  }

  async update(userId: string, itemId: string, rawPatch: UpdateInMindInput): Promise<InMindItem> {
    const parsed = UpdateInMindInputSchema.safeParse(rawPatch);
    if (!parsed.success) {
      throw new InMindError('VALIDATION_ERROR', 400, 'Invalid in-mind update payload', {
        issues: parsed.error.flatten(),
      });
    }
    const patch = parsed.data;

    const [existing] = await this.db
      .select()
      .from(inMindItems)
      .where(
        and(
          eq(inMindItems.id, itemId),
          eq(inMindItems.userId, userId),
          isNull(inMindItems.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new InMindError('NOT_FOUND', 404, 'In-mind item not found');
    }

    if (patch.expectedVersion !== undefined && patch.expectedVersion !== existing.version) {
      throw new InMindError('CONFLICT', 409, 'In-mind item version conflict', {
        expectedVersion: patch.expectedVersion,
        currentVersion: existing.version,
      });
    }

    const nowIso = this.now().toISOString();
    const nextTitle = patch.title !== undefined ? patch.title : existing.title;
    const nextContext = patch.context !== undefined ? patch.context : existing.context;
    const nextStatus: InMindStatus = patch.status !== undefined ? patch.status : existing.status;
    const nextNudgeIntervalDays =
      patch.nudgeIntervalDays !== undefined ? patch.nudgeIntervalDays : existing.nudgeIntervalDays;
    const nextNudgeAt =
      patch.nextNudgeAt !== undefined
        ? normalizeOptionalIso(patch.nextNudgeAt)
        : TERMINAL_IN_MIND_STATUSES.has(nextStatus)
          ? null
          : existing.nextNudgeAt;

    const shouldCancelJobs =
      TERMINAL_IN_MIND_STATUSES.has(nextStatus) ||
      (patch.nextNudgeAt !== undefined && nextNudgeAt !== existing.nextNudgeAt);
    const shouldRescheduleJob =
      !TERMINAL_IN_MIND_STATUSES.has(nextStatus) &&
      patch.nextNudgeAt !== undefined &&
      nextNudgeAt !== null;

    const pendingJobIds = shouldCancelJobs ? await this.loadPendingJobIds(userId, itemId) : [];

    const itemGuardSql =
      patch.expectedVersion !== undefined
        ? 'EXISTS (SELECT 1 FROM in_mind_items WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND version = ?)'
        : 'EXISTS (SELECT 1 FROM in_mind_items WHERE id = ? AND user_id = ? AND deleted_at IS NULL)';
    const itemGuardParams: unknown[] =
      patch.expectedVersion !== undefined
        ? [itemId, userId, patch.expectedVersion]
        : [itemId, userId];

    // Gate cursor bump and notification_jobs mutations on the optimistic-lock predicate BEFORE
    // bumping `in_mind_items.version` so a 409 CONFLICT / 404 NOT_FOUND race leaves D1 untouched.
    const statements: D1PreparedStatement[] = [
      this.d1
        .prepare(
          `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
           SELECT ?, 1, ?
           WHERE ${itemGuardSql}
           ON CONFLICT(user_id) DO UPDATE SET
             current_seq = user_sync_cursors.current_seq + 1,
             updated_at = excluded.updated_at`,
        )
        .bind(userId, nowIso, ...itemGuardParams),
    ];

    if (shouldCancelJobs) {
      statements.push(
        this.d1
          .prepare(
            `UPDATE notification_jobs
             SET status = ?, updated_at = ?
             WHERE user_id = ? AND entity_type = 'in_mind' AND entity_id = ? AND status = 'pending'
               AND ${itemGuardSql}`,
          )
          .bind('cancelled', nowIso, userId, itemId, ...itemGuardParams),
      );
    }

    let replacementJobId: string | null = null;
    let replacementPayloadJson: string | null = null;
    if (shouldRescheduleJob && nextNudgeAt !== null) {
      replacementJobId = crypto.randomUUID();
      replacementPayloadJson = buildNudgeJobPayload(itemId, nextTitle, nextContext);
      statements.push(
        this.d1
          .prepare(
            `INSERT INTO notification_jobs (
               id, user_id, kind, entity_type, entity_id,
               scheduled_for_utc, status, attempt_count, payload_json,
               last_error, sent_at, created_at, updated_at
             )
             SELECT ?, ?, 'in_mind_nudge', 'in_mind', ?, ?, 'pending', 0, ?, NULL, NULL, ?, ?
             WHERE ${itemGuardSql}`,
          )
          .bind(
            replacementJobId,
            userId,
            itemId,
            nextNudgeAt,
            replacementPayloadJson,
            nowIso,
            nowIso,
            ...itemGuardParams,
          ),
      );
    }

    const updateStmtIdx = statements.length;
    if (patch.expectedVersion !== undefined) {
      statements.push(
        this.d1
          .prepare(
            `UPDATE in_mind_items
             SET title = ?,
                 context = ?,
                 status = ?,
                 nudge_interval_days = ?,
                 next_nudge_at = ?,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND version = ?
             RETURNING
               id, user_id, title, context, status,
               nudge_interval_days, next_nudge_at, nudge_count, ignored_nudge_count,
               source_note_id, source_quote, version, sync_seq,
               created_at, updated_at, deleted_at`,
          )
          .bind(
            nextTitle,
            nextContext,
            nextStatus,
            nextNudgeIntervalDays,
            nextNudgeAt,
            userId,
            nowIso,
            itemId,
            userId,
            patch.expectedVersion,
          ),
      );
    } else {
      statements.push(
        this.d1
          .prepare(
            `UPDATE in_mind_items
             SET title = ?,
                 context = ?,
                 status = ?,
                 nudge_interval_days = ?,
                 next_nudge_at = ?,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL
             RETURNING
               id, user_id, title, context, status,
               nudge_interval_days, next_nudge_at, nudge_count, ignored_nudge_count,
               source_note_id, source_quote, version, sync_seq,
               created_at, updated_at, deleted_at`,
          )
          .bind(
            nextTitle,
            nextContext,
            nextStatus,
            nextNudgeIntervalDays,
            nextNudgeAt,
            userId,
            nowIso,
            itemId,
            userId,
          ),
      );
    }

    const results = await this.d1.batch(statements);
    const updatedRow = results[updateStmtIdx]?.results[0] as RawInMindRow | undefined;
    if (!updatedRow) {
      throw new InMindError(
        patch.expectedVersion !== undefined ? 'CONFLICT' : 'NOT_FOUND',
        patch.expectedVersion !== undefined ? 409 : 404,
        patch.expectedVersion !== undefined
          ? 'In-mind item version conflict'
          : 'In-mind item not found',
      );
    }

    if (pendingJobIds.length > 0) {
      await this.cancelHubAlarms(userId, pendingJobIds);
    }
    if (replacementJobId !== null && nextNudgeAt !== null) {
      const fireAtMs = Date.parse(nextNudgeAt);
      if (Number.isFinite(fireAtMs)) {
        await this.scheduleHubAlarm(userId, {
          id: replacementJobId,
          userId,
          kind: 'in_mind_nudge',
          entityType: 'in_mind',
          entityId: itemId,
          fireAtMs,
          payloadJson: replacementPayloadJson,
        });
      }
    }

    return mapRawInMindRow(updatedRow);
  }

  async scheduleToday(
    userId: string,
    itemId: string,
    rawInput: ScheduleInMindTodayInput = {},
  ): Promise<ScheduleTodayResult> {
    const parsed = ScheduleInMindTodayInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new InMindError('VALIDATION_ERROR', 400, 'Invalid schedule-today payload', {
        issues: parsed.error.flatten(),
      });
    }

    const [existing] = await this.db
      .select()
      .from(inMindItems)
      .where(
        and(
          eq(inMindItems.id, itemId),
          eq(inMindItems.userId, userId),
          isNull(inMindItems.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new InMindError('NOT_FOUND', 404, 'In-mind item not found');
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const dueAt =
      parsed.data.dueAt !== undefined
        ? new Date(parsed.data.dueAt).toISOString()
        : buildDefaultTodayDueAtIso(nowDate);

    const pendingJobIds = await this.loadPendingJobIds(userId, itemId);
    const taskId = crypto.randomUUID();
    const taskFtsBody = buildTaskFtsBody(existing.context, existing.sourceQuote);

    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `UPDATE in_mind_items
           SET status = 'scheduled',
               next_nudge_at = NULL,
               version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL
           RETURNING
             id, user_id, title, context, status,
             nudge_interval_days, next_nudge_at, nudge_count, ignored_nudge_count,
             source_note_id, source_quote, version, sync_seq,
             created_at, updated_at, deleted_at`,
        )
        .bind(userId, nowIso, itemId, userId),
      this.prepareCancelPendingJobs(userId, itemId, 'cancelled', nowIso),
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `INSERT INTO tasks (
             id, user_id, title, description, status, priority,
             due_at, scheduled_start_at, scheduled_end_at, estimated_minutes,
             source_note_id, source_quote, embedded_note, sort_order, completed_at,
             version, sync_seq, created_at, updated_at, deleted_at
           ) VALUES (
             ?, ?, ?, ?, 'todo', 'medium',
             ?, NULL, NULL, NULL,
             ?, ?, NULL, 0, NULL,
             1,
             (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
             ?, ?, NULL
           )
           RETURNING
             id, user_id, title, description, status, priority,
             due_at, scheduled_start_at, scheduled_end_at, estimated_minutes,
             source_note_id, source_quote, embedded_note, sort_order, completed_at,
             version, sync_seq, created_at, updated_at, deleted_at`,
        )
        .bind(
          taskId,
          userId,
          existing.title,
          existing.context,
          dueAt,
          existing.sourceNoteId,
          existing.sourceQuote,
          userId,
          nowIso,
          nowIso,
        ),
      this.d1
        .prepare('DELETE FROM search_fts WHERE entity_id = ? AND user_id = ? AND entity_type = ?')
        .bind(taskId, userId, 'task'),
      this.d1
        .prepare(
          `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
           VALUES (?, ?, 'task', ?, ?, '')`,
        )
        .bind(taskId, userId, existing.title, taskFtsBody),
    ];

    const results = await this.d1.batch(statements);
    const updatedItemRow = results[1]?.results[0] as RawInMindRow | undefined;
    const insertedTaskRow = results[4]?.results[0] as RawTaskRow | undefined;

    if (!updatedItemRow || !insertedTaskRow) {
      throw new InMindError('INTERNAL_ERROR', 500, 'Failed to schedule in-mind item as task');
    }

    if (pendingJobIds.length > 0) {
      await this.cancelHubAlarms(userId, pendingJobIds);
    }

    return {
      item: mapRawInMindRow(updatedItemRow),
      task: mapRawTaskRow(insertedTaskRow),
    };
  }

  async snooze(
    userId: string,
    itemId: string,
    rawInput: SnoozeInMindInput = {},
  ): Promise<InMindItem> {
    const parsed = SnoozeInMindInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new InMindError('VALIDATION_ERROR', 400, 'Invalid snooze payload', {
        issues: parsed.error.flatten(),
      });
    }

    const [existing] = await this.db
      .select()
      .from(inMindItems)
      .where(
        and(
          eq(inMindItems.id, itemId),
          eq(inMindItems.userId, userId),
          isNull(inMindItems.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new InMindError('NOT_FOUND', 404, 'In-mind item not found');
    }

    const nextDays =
      parsed.data.days !== undefined
        ? parsed.data.days
        : existing.status === 'snoozed' || existing.nudgeCount > 0 || existing.ignoredNudgeCount > 0
          ? computeNextBackoffDays(
              existing.nudgeIntervalDays,
              Math.max(2, existing.ignoredNudgeCount),
            )
          : DEFAULT_NUDGE_INTERVAL_DAYS;

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const nextNudgeDate = new Date(nowDate.getTime() + nextDays * MS_PER_DAY);
    const nextNudgeIso = nextNudgeDate.toISOString();

    const pendingJobIds = await this.loadPendingJobIds(userId, itemId);
    const newJobId = crypto.randomUUID();
    const payloadJson = buildNudgeJobPayload(itemId, existing.title, existing.context);

    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `UPDATE in_mind_items
           SET status = 'snoozed',
               nudge_interval_days = ?,
               next_nudge_at = ?,
               version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL
           RETURNING
             id, user_id, title, context, status,
             nudge_interval_days, next_nudge_at, nudge_count, ignored_nudge_count,
             source_note_id, source_quote, version, sync_seq,
             created_at, updated_at, deleted_at`,
        )
        .bind(nextDays, nextNudgeIso, userId, nowIso, itemId, userId),
      this.prepareCancelPendingJobs(userId, itemId, 'snoozed', nowIso),
      this.d1
        .prepare(
          `INSERT INTO notification_jobs (
             id, user_id, kind, entity_type, entity_id,
             scheduled_for_utc, status, attempt_count, payload_json,
             last_error, sent_at, created_at, updated_at
           ) VALUES (?, ?, 'in_mind_nudge', 'in_mind', ?, ?, 'pending', 0, ?, NULL, NULL, ?, ?)`,
        )
        .bind(newJobId, userId, itemId, nextNudgeIso, payloadJson, nowIso, nowIso),
    ];

    const results = await this.d1.batch(statements);
    const updatedRow = results[1]?.results[0] as RawInMindRow | undefined;
    if (!updatedRow) {
      throw new InMindError('NOT_FOUND', 404, 'In-mind item not found');
    }

    if (pendingJobIds.length > 0) {
      await this.cancelHubAlarms(userId, pendingJobIds);
    }

    await this.scheduleHubAlarm(userId, {
      id: newJobId,
      userId,
      kind: 'in_mind_nudge',
      entityType: 'in_mind',
      entityId: itemId,
      fireAtMs: nextNudgeDate.getTime(),
      payloadJson,
    });

    return mapRawInMindRow(updatedRow);
  }

  async complete(userId: string, itemId: string): Promise<InMindItem> {
    const [existing] = await this.db
      .select({ id: inMindItems.id })
      .from(inMindItems)
      .where(
        and(
          eq(inMindItems.id, itemId),
          eq(inMindItems.userId, userId),
          isNull(inMindItems.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new InMindError('NOT_FOUND', 404, 'In-mind item not found');
    }

    const nowIso = this.now().toISOString();
    const pendingJobIds = await this.loadPendingJobIds(userId, itemId);

    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `UPDATE in_mind_items
           SET status = 'done',
               next_nudge_at = NULL,
               version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL
           RETURNING
             id, user_id, title, context, status,
             nudge_interval_days, next_nudge_at, nudge_count, ignored_nudge_count,
             source_note_id, source_quote, version, sync_seq,
             created_at, updated_at, deleted_at`,
        )
        .bind(userId, nowIso, itemId, userId),
      this.prepareCancelPendingJobs(userId, itemId, 'cancelled', nowIso),
    ];

    const results = await this.d1.batch(statements);
    const updatedRow = results[1]?.results[0] as RawInMindRow | undefined;
    if (!updatedRow) {
      throw new InMindError('NOT_FOUND', 404, 'In-mind item not found');
    }

    if (pendingJobIds.length > 0) {
      await this.cancelHubAlarms(userId, pendingJobIds);
    }

    return mapRawInMindRow(updatedRow);
  }

  async delete(userId: string, itemId: string): Promise<DeleteInMindResult> {
    const [existing] = await this.db
      .select({ id: inMindItems.id })
      .from(inMindItems)
      .where(
        and(
          eq(inMindItems.id, itemId),
          eq(inMindItems.userId, userId),
          isNull(inMindItems.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new InMindError('NOT_FOUND', 404, 'In-mind item not found');
    }

    const nowIso = this.now().toISOString();
    const pendingJobIds = await this.loadPendingJobIds(userId, itemId);

    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `UPDATE in_mind_items
           SET deleted_at = ?,
               next_nudge_at = NULL,
               version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL
           RETURNING sync_seq`,
        )
        .bind(nowIso, userId, nowIso, itemId, userId),
      this.prepareCancelPendingJobs(userId, itemId, 'cancelled', nowIso),
    ];

    const results = await this.d1.batch(statements);
    const deletedRow = results[1]?.results[0] as { sync_seq: number } | undefined;
    if (!deletedRow) {
      throw new InMindError('NOT_FOUND', 404, 'In-mind item not found');
    }

    if (pendingJobIds.length > 0) {
      await this.cancelHubAlarms(userId, pendingJobIds);
    }

    return {
      id: itemId,
      deleted: true,
      deletedAt: nowIso,
      syncSeq: Number(deletedRow.sync_seq),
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

  private prepareCancelPendingJobs(
    userId: string,
    itemId: string,
    nextStatus: 'cancelled' | 'snoozed',
    nowIso: string,
  ): D1PreparedStatement {
    return this.d1
      .prepare(
        `UPDATE notification_jobs
         SET status = ?, updated_at = ?
         WHERE user_id = ? AND entity_type = 'in_mind' AND entity_id = ? AND status = 'pending'`,
      )
      .bind(nextStatus, nowIso, userId, itemId);
  }

  private async loadPendingJobIds(userId: string, itemId: string): Promise<string[]> {
    const rows = await this.d1
      .prepare(
        `SELECT id
         FROM notification_jobs
         WHERE user_id = ? AND entity_type = 'in_mind' AND entity_id = ? AND status = 'pending'`,
      )
      .bind(userId, itemId)
      .all<{ id: string }>();

    return rows.results.map((row) => row.id);
  }

  private async assertOwnedNote(userId: string, noteId: string): Promise<void> {
    const owned = await this.d1
      .prepare('SELECT id FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL LIMIT 1')
      .bind(noteId, userId)
      .first<{ id: string }>();

    if (!owned) {
      throw new InMindError('NOT_FOUND', 404, 'Referenced source note not found');
    }
  }

  private async scheduleHubAlarm(
    userId: string,
    entry: {
      id: string;
      userId: string;
      kind: string;
      entityType?: string | null;
      entityId?: string | null;
      fireAtMs: number;
      payloadJson?: string | null;
    },
  ): Promise<void> {
    if (!this.userHub || typeof this.userHub.getByName !== 'function') {
      return;
    }
    try {
      const stub = this.userHub.getByName(userId);
      if (typeof stub.scheduleAlarm === 'function') {
        await stub.scheduleAlarm(entry);
      }
    } catch {
      // Best-effort alarm scheduling; Cron reconciler guarantees eventual dispatch.
    }
  }

  private async cancelHubAlarms(userId: string, jobIds: readonly string[]): Promise<void> {
    if (!this.userHub || typeof this.userHub.getByName !== 'function' || jobIds.length === 0) {
      return;
    }
    try {
      const stub = this.userHub.getByName(userId);
      if (typeof stub.cancelAlarm !== 'function') {
        return;
      }
      for (const id of jobIds) {
        await stub.cancelAlarm(id);
      }
    } catch {
      // Best-effort alarm cancellation; D1 job status is already updated.
    }
  }
}

export function createInMindService(deps: InMindServiceDeps): InMindService {
  return new InMindService(deps);
}
