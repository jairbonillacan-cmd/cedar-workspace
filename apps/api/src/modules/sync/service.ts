import {
  type ApiErrorCode,
  type CalendarEvent,
  CalendarEventStatusSchema,
  IdSchema,
  type InMindStatus,
  InMindStatusSchema,
  IsoDateTimeSchema,
  NoteCaptureTypeSchema,
  PLAN_DEFAULTS,
  type SyncEntityType,
  type SyncMutation,
  type SyncPullChange,
  type SyncPullResponse,
  type SyncPushItemResult,
  type SyncPushItemStatus,
  type SyncPushRequest,
  type SyncPushResponse,
  TaskPrioritySchema,
  TaskStatusSchema,
  getRemainingCredits,
  normalizeTagSlug,
} from '@cedar/domain';
import { and, asc, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { type CedarDb, createDb } from '../../db/client';
import {
  calendarConnections,
  calendarEvents,
  creditBalances,
  inMindItems,
  noteAttachments,
  noteTags,
  notes,
  planDefinitions,
  subtasks,
  syncMutationsLog,
  tags,
  tasks,
  userSubscriptions,
  userSyncCursors,
} from '../../db/schema';
import type { AppEnv } from '../../env';
import type { FetchLike } from '../../integrations/calendar';
import { chunkArray } from '../../lib/d1-utils';
import {
  type CalendarConnectionsEnv,
  createCalendarConnectionsService,
  isGoogleCalendarConfigured,
} from '../calendar/connections';
import {
  buildCalendarReminderJobStatements,
  scheduleHubAlarmBestEffort,
} from '../notifications/service';

const DEFAULT_PULL_LIMIT = 100;
const MIN_PULL_LIMIT = 1;
const MAX_PULL_LIMIT = 200;
const OPEN_IN_MIND_STATUSES = new Set<InMindStatus>(['active', 'snoozed', 'proposed']);

export interface SyncServiceOptions {
  now?: () => Date;
  generateId?: () => string;
  mediaBucket?: R2Bucket;
  userHub?: AppEnv['USER_HUB'];
  calendarEnv?: CalendarConnectionsEnv;
  calendarFetch?: FetchLike;
  waitUntil?: (promise: Promise<unknown>) => void;
}

export interface PullChangesOptions {
  cursor: number;
  limit?: number;
}

export interface SyncPushServiceItemResult extends SyncPushItemResult {
  conflictCopyId?: string;
  conflictCopyBody?: string;
}

export interface SyncPushServiceResponse extends SyncPushResponse {
  latestSeq: number;
  results: SyncPushServiceItemResult[];
}

export interface SyncService {
  pushMutations(userId: string, request: SyncPushRequest): Promise<SyncPushServiceResponse>;
  pullChanges(userId: string, opts: PullChangesOptions): Promise<SyncPullResponse>;
  getCurrentSeq(userId: string): Promise<number>;
}

const NoteUpsertPayloadSchema = z.object({
  title: z.string().max(240).nullable().optional(),
  body: z.string().max(100_000).optional(),
  transcript: z.string().max(100_000).nullable().optional(),
  summary: z.string().max(2_000).nullable().optional(),
  captureType: NoteCaptureTypeSchema.optional(),
  aiEnabled: z.boolean().optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  conflictCopyBody: z.string().max(100_000).nullable().optional(),
  tagSlugs: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
});

const TaskUpsertPayloadSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4_000).nullable().optional(),
  status: TaskStatusSchema.optional(),
  priority: TaskPrioritySchema.optional(),
  dueAt: IsoDateTimeSchema.nullable().optional(),
  scheduledStartAt: IsoDateTimeSchema.nullable().optional(),
  scheduledEndAt: IsoDateTimeSchema.nullable().optional(),
  estimatedMinutes: z.number().int().positive().max(1_440).nullable().optional(),
  sourceNoteId: IdSchema.nullable().optional(),
  sourceQuote: z.string().max(500).nullable().optional(),
  embeddedNote: z.string().max(20_000).nullable().optional(),
  sortOrder: z.number().int().nonnegative().optional(),
  completedAt: IsoDateTimeSchema.nullable().optional(),
});

const SubtaskUpsertPayloadSchema = z.object({
  taskId: IdSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  completed: z.boolean().optional(),
  sortOrder: z.number().int().nonnegative().optional(),
});

const CalendarEventUpsertPayloadSchema = z.object({
  connectionId: IdSchema.nullable().optional(),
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
});

const InMindUpsertPayloadSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  context: z.string().max(2_000).nullable().optional(),
  status: InMindStatusSchema.optional(),
  nudgeIntervalDays: z.number().int().min(1).max(60).optional(),
  nextNudgeAt: IsoDateTimeSchema.nullable().optional(),
  nudgeCount: z.number().int().nonnegative().optional(),
  ignoredNudgeCount: z.number().int().nonnegative().optional(),
  sourceNoteId: IdSchema.nullable().optional(),
  sourceQuote: z.string().max(500).nullable().optional(),
});

function getCurrentPeriodYm(now: Date): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function clampPullLimit(limit?: number): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DEFAULT_PULL_LIMIT;
  }
  return Math.min(MAX_PULL_LIMIT, Math.max(MIN_PULL_LIMIT, Math.floor(limit)));
}

function normalizeCursor(cursor: number): number {
  if (!Number.isFinite(cursor) || cursor < 0) {
    return 0;
  }
  return Math.floor(cursor);
}

function makeRejectedResult(
  mutation: SyncMutation,
  errorCode: ApiErrorCode,
  errorMessage: string,
): SyncPushServiceItemResult {
  return {
    mutationId: mutation.mutationId,
    entityType: mutation.entityType,
    entityId: mutation.entityId,
    status: 'rejected',
    errorCode,
    errorMessage,
  };
}

function makeDuplicateResult(
  mutation: SyncMutation,
  existingLog: { resultVersion: number | null; syncSeq: number },
): SyncPushServiceItemResult {
  return {
    mutationId: mutation.mutationId,
    entityType: mutation.entityType,
    entityId: mutation.entityId,
    status: 'duplicate',
    ...(existingLog.resultVersion !== null ? { serverVersion: existingLog.resultVersion } : {}),
    syncSeq: existingLog.syncSeq,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    const message =
      current instanceof Error
        ? current.message
        : typeof current === 'string'
          ? current
          : typeof current === 'object' &&
              'message' in current &&
              typeof current.message === 'string'
            ? current.message
            : '';
    if (
      /UNIQUE constraint failed|PRIMARY KEY constraint failed|SQLITE_CONSTRAINT_UNIQUE|SQLITE_CONSTRAINT_PRIMARYKEY|SQLITE_CONSTRAINT/i.test(
        message,
      )
    ) {
      return true;
    }
    current =
      typeof current === 'object' && 'cause' in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

function isStaleTombstoneUpsert(
  existing: { deletedAt: string | null; version: number },
  mutation: SyncMutation,
): boolean {
  if (existing.deletedAt === null) {
    return false;
  }
  const hasStaleVersion =
    mutation.baseVersion !== undefined && mutation.baseVersion < existing.version;
  const deletedAtMs = Date.parse(existing.deletedAt);
  const clientUpdatedAtMs = Date.parse(mutation.clientUpdatedAt);
  const isOlderThanDeletedAt =
    Number.isFinite(deletedAtMs) &&
    Number.isFinite(clientUpdatedAtMs) &&
    clientUpdatedAtMs < deletedAtMs;

  return hasStaleVersion || isOlderThanDeletedAt;
}

function compareSyncPullChanges(a: SyncPullChange, b: SyncPullChange): number {
  if (a.syncSeq !== b.syncSeq) {
    return a.syncSeq - b.syncSeq;
  }
  const entityCmp = a.entityType.localeCompare(b.entityType);
  if (entityCmp !== 0) {
    return entityCmp;
  }
  return a.entityId.localeCompare(b.entityId);
}

function formatZodIssues(issues: readonly z.ZodIssue[]): string {
  const first = issues[0];
  if (first === undefined) {
    return 'Invalid mutation payload';
  }
  const path = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${path}${first.message}`;
}

async function validateOwnedSourceNote(
  db: CedarDb,
  userId: string,
  sourceNoteId: string | null | undefined,
): Promise<{ ok: true } | { ok: false; code: ApiErrorCode; message: string }> {
  if (sourceNoteId === undefined || sourceNoteId === null) {
    return { ok: true };
  }
  const noteRow = await db
    .select({ id: notes.id, userId: notes.userId })
    .from(notes)
    .where(eq(notes.id, sourceNoteId))
    .get();

  if (noteRow === undefined) {
    return { ok: false, code: 'NOT_FOUND', message: 'Referenced source note not found' };
  }
  if (noteRow.userId !== userId) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      message: 'Referenced source note belongs to another user',
    };
  }
  return { ok: true };
}

async function validateOwnedConnection(
  db: CedarDb,
  userId: string,
  connectionId: string | null | undefined,
): Promise<{ ok: true } | { ok: false; code: ApiErrorCode; message: string }> {
  if (connectionId === undefined || connectionId === null) {
    return { ok: true };
  }
  const row = await db
    .select({ id: calendarConnections.id, userId: calendarConnections.userId })
    .from(calendarConnections)
    .where(eq(calendarConnections.id, connectionId))
    .get();

  if (row === undefined) {
    return { ok: false, code: 'NOT_FOUND', message: 'Referenced calendar connection not found' };
  }
  if (row.userId !== userId) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      message: 'Referenced calendar connection belongs to another user',
    };
  }
  return { ok: true };
}

function normalizeTagSlugs(rawSlugs: readonly string[] | undefined): string[] {
  if (!rawSlugs || rawSlugs.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of rawSlugs) {
    const slug = normalizeTagSlug(raw);
    if (slug.length > 0 && !seen.has(slug)) {
      seen.add(slug);
      normalized.push(slug);
    }
  }
  return normalized;
}

function serializeNoteRow(
  row: typeof notes.$inferSelect,
  tagSlugs?: readonly string[],
): Record<string, unknown> {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    body: row.body,
    transcript: row.transcript,
    summary: row.summary,
    captureType: row.captureType,
    aiEnabled: row.aiEnabled,
    aiStatus: row.aiStatus,
    aiErrorCode: row.aiErrorCode,
    conflictCopyBody: row.conflictCopyBody,
    pinned: row.pinned,
    archived: row.archived,
    ...(tagSlugs !== undefined ? { tagSlugs: [...tagSlugs] } : {}),
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function serializeTaskRow(row: typeof tasks.$inferSelect): Record<string, unknown> {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    dueAt: row.dueAt,
    scheduledStartAt: row.scheduledStartAt,
    scheduledEndAt: row.scheduledEndAt,
    estimatedMinutes: row.estimatedMinutes,
    sourceNoteId: row.sourceNoteId,
    sourceQuote: row.sourceQuote,
    embeddedNote: row.embeddedNote,
    sortOrder: row.sortOrder,
    completedAt: row.completedAt,
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function serializeSubtaskRow(row: typeof subtasks.$inferSelect): Record<string, unknown> {
  return {
    id: row.id,
    taskId: row.taskId,
    userId: row.userId,
    title: row.title,
    completed: row.completed,
    sortOrder: row.sortOrder,
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function serializeCalendarEventRow(
  row: typeof calendarEvents.$inferSelect,
): Record<string, unknown> {
  return {
    id: row.id,
    userId: row.userId,
    connectionId: row.connectionId,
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

function serializeInMindRow(row: typeof inMindItems.$inferSelect): Record<string, unknown> {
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

function normalizeIsoUtc(value: string): string {
  return new Date(value).toISOString();
}

function normalizeNullableIsoUtc(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) {
    return value;
  }
  return new Date(value).toISOString();
}

function buildInMindNudgeJobPayload(itemId: string, title: string, context: string | null): string {
  return JSON.stringify({
    title,
    body: context ?? '',
    deepLink: `/tasks?view=in_mind&nudge=${encodeURIComponent(itemId)}`,
  });
}

function buildTaskFtsBody(
  description: string | null,
  embeddedNote: string | null,
  sourceQuote: string | null,
): string {
  return [description, embeddedNote, sourceQuote]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join('\n');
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

export function createSyncService(d1: D1Database, options: SyncServiceOptions = {}): SyncService {
  const db = createDb(d1);
  const nowFn = options.now ?? (() => new Date());
  const generateId = options.generateId ?? (() => crypto.randomUUID());
  const mediaBucket = options.mediaBucket;
  const userHub = options.userHub;
  const calendarEnv = options.calendarEnv;
  const calendarFetch = options.calendarFetch;
  const waitUntil = options.waitUntil;

  async function runBestEffortBackground(promise: Promise<unknown>): Promise<void> {
    const safePromise = promise.catch(() => undefined);
    if (waitUntil) {
      waitUntil(safePromise);
    } else {
      await safePromise;
    }
  }

  async function scheduleGoogleCalendarPush(
    userId: string,
    event: CalendarEvent,
    op: 'upsert' | 'delete',
  ): Promise<void> {
    if (!calendarEnv || !isGoogleCalendarConfigured(calendarEnv)) {
      return;
    }
    const connectionsService = createCalendarConnectionsService({
      d1,
      env: calendarEnv,
      userHub,
      waitUntil,
      fetch: calendarFetch,
      now: nowFn,
    });
    await runBestEffortBackground(
      connectionsService.pushEventToGoogleConnections(userId, event, op),
    );
  }

  async function getCurrentSeq(userId: string): Promise<number> {
    const row = await db
      .select({ currentSeq: userSyncCursors.currentSeq })
      .from(userSyncCursors)
      .where(eq(userSyncCursors.userId, userId))
      .get();
    return row?.currentSeq ?? 0;
  }

  function prepareBumpSyncCursor(userId: string, nowIso: string): D1PreparedStatement {
    return d1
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

  async function lookupMutationLog(
    userId: string,
    mutationId: string,
  ): Promise<{ resultVersion: number | null; syncSeq: number } | undefined> {
    return db
      .select({
        resultVersion: syncMutationsLog.resultVersion,
        syncSeq: syncMutationsLog.syncSeq,
      })
      .from(syncMutationsLog)
      .where(and(eq(syncMutationsLog.userId, userId), eq(syncMutationsLog.mutationId, mutationId)))
      .get();
  }

  function prepareMutationLogInsert(input: {
    userId: string;
    mutation: SyncMutation;
    clientId: string | null;
    status: SyncPushItemStatus;
    resultVersion: number | null;
    useCursorSeq: boolean;
    fixedSyncSeq?: number;
    processedAt: string;
  }): D1PreparedStatement {
    if (input.useCursorSeq) {
      return d1
        .prepare(
          `INSERT INTO sync_mutations_log (
             user_id, mutation_id, client_id, entity_type, entity_id,
             op, status, result_version, sync_seq, processed_at
           ) VALUES (
             ?, ?, ?, ?, ?,
             ?, ?, ?,
             (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
             ?
           )`,
        )
        .bind(
          input.userId,
          input.mutation.mutationId,
          input.clientId,
          input.mutation.entityType,
          input.mutation.entityId,
          input.mutation.op,
          input.status,
          input.resultVersion,
          input.userId,
          input.processedAt,
        );
    }

    return d1
      .prepare(
        `INSERT INTO sync_mutations_log (
           user_id, mutation_id, client_id, entity_type, entity_id,
           op, status, result_version, sync_seq, processed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.userId,
        input.mutation.mutationId,
        input.clientId,
        input.mutation.entityType,
        input.mutation.entityId,
        input.mutation.op,
        input.status,
        input.resultVersion,
        input.fixedSyncSeq ?? 0,
        input.processedAt,
      );
  }

  async function executeAtomicMutationBatch(input: {
    userId: string;
    mutation: SyncMutation;
    clientId: string | null;
    status: SyncPushItemStatus;
    resultVersion: number;
    nowIso: string;
    entityStatements: readonly D1PreparedStatement[];
  }): Promise<
    { duplicate: true; result: SyncPushServiceItemResult } | { duplicate: false; syncSeq: number }
  > {
    const statements: D1PreparedStatement[] = [
      prepareBumpSyncCursor(input.userId, input.nowIso),
      prepareMutationLogInsert({
        userId: input.userId,
        mutation: input.mutation,
        clientId: input.clientId,
        status: input.status,
        resultVersion: input.resultVersion,
        useCursorSeq: true,
        processedAt: input.nowIso,
      }),
      ...input.entityStatements,
    ];

    try {
      const batchResults = await d1.batch(statements);
      const cursorRow = batchResults[0]?.results[0] as { current_seq?: number } | undefined;
      const syncSeq = Number(cursorRow?.current_seq);
      if (!Number.isFinite(syncSeq) || syncSeq <= 0) {
        throw new Error('Failed to allocate monotonic sync_seq');
      }
      return { duplicate: false, syncSeq };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const existingLog = await lookupMutationLog(input.userId, input.mutation.mutationId);
        if (existingLog !== undefined) {
          return {
            duplicate: true,
            result: makeDuplicateResult(input.mutation, existingLog),
          };
        }
      }
      throw error;
    }
  }

  async function recordTombstoneConflict(input: {
    userId: string;
    mutation: SyncMutation;
    clientId: string | null;
    existingVersion: number;
    existingSyncSeq: number;
    existingDeletedAt: string | null;
    nowIso: string;
  }): Promise<SyncPushServiceItemResult> {
    try {
      await prepareMutationLogInsert({
        userId: input.userId,
        mutation: input.mutation,
        clientId: input.clientId,
        status: 'conflict_resolved',
        resultVersion: input.existingVersion,
        useCursorSeq: false,
        fixedSyncSeq: input.existingSyncSeq,
        processedAt: input.nowIso,
      }).run();
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const existingLog = await lookupMutationLog(input.userId, input.mutation.mutationId);
        if (existingLog !== undefined) {
          return makeDuplicateResult(input.mutation, existingLog);
        }
      }
      throw error;
    }

    return {
      mutationId: input.mutation.mutationId,
      entityType: input.mutation.entityType,
      entityId: input.mutation.entityId,
      status: 'conflict_resolved',
      serverVersion: input.existingVersion,
      syncSeq: input.existingSyncSeq,
      deleted: true,
      deletedAt: input.existingDeletedAt,
    };
  }

  function appendTaskFtsDelete(
    statements: D1PreparedStatement[],
    userId: string,
    taskId: string,
  ): void {
    statements.push(
      d1
        .prepare('DELETE FROM search_fts WHERE entity_id = ? AND user_id = ? AND entity_type = ?')
        .bind(taskId, userId, 'task'),
    );
  }

  function appendTaskFtsUpsert(
    statements: D1PreparedStatement[],
    userId: string,
    taskId: string,
    title: string,
    body: string,
    transcript: string,
  ): void {
    appendTaskFtsDelete(statements, userId, taskId);
    statements.push(
      d1
        .prepare(
          `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
           VALUES (?, ?, 'task', ?, ?, ?)`,
        )
        .bind(taskId, userId, title, body, transcript),
    );
  }

  function appendEventFtsDelete(
    statements: D1PreparedStatement[],
    userId: string,
    eventId: string,
  ): void {
    statements.push(
      d1
        .prepare(
          "DELETE FROM search_fts WHERE entity_id = ? AND user_id = ? AND entity_type IN ('event', 'calendar_event')",
        )
        .bind(eventId, userId),
    );
  }

  function appendEventFtsUpsert(
    statements: D1PreparedStatement[],
    userId: string,
    eventId: string,
    title: string,
    body: string,
  ): void {
    appendEventFtsDelete(statements, userId, eventId);
    statements.push(
      d1
        .prepare(
          `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
           VALUES (?, ?, 'event', ?, ?, '')`,
        )
        .bind(eventId, userId, title, body),
    );
  }

  async function findTargetCreditBalancePeriod(
    userId: string,
    currentPeriodYm: string,
  ): Promise<string | null> {
    const currentRow = await db
      .select({ periodYm: creditBalances.periodYm })
      .from(creditBalances)
      .where(and(eq(creditBalances.userId, userId), eq(creditBalances.periodYm, currentPeriodYm)))
      .get();
    if (currentRow !== undefined) {
      return currentRow.periodYm;
    }

    const latestRow = await db
      .select({ periodYm: creditBalances.periodYm })
      .from(creditBalances)
      .where(eq(creditBalances.userId, userId))
      .orderBy(desc(creditBalances.periodYm))
      .limit(1)
      .get();

    return latestRow?.periodYm ?? null;
  }

  async function loadActiveSubtasksForTask(
    userId: string,
    taskId: string,
  ): Promise<Array<{ id: string; title: string }>> {
    return db
      .select({ id: subtasks.id, title: subtasks.title })
      .from(subtasks)
      .where(
        and(eq(subtasks.taskId, taskId), eq(subtasks.userId, userId), isNull(subtasks.deletedAt)),
      )
      .orderBy(asc(subtasks.sortOrder), asc(subtasks.createdAt), asc(subtasks.id));
  }

  async function getAvailableCredits(userId: string, now: Date): Promise<number> {
    const periodYm = getCurrentPeriodYm(now);

    const balanceRow = await db
      .select({
        monthlyAllowance: creditBalances.monthlyAllowance,
        monthlyUsed: creditBalances.monthlyUsed,
        topupBalance: creditBalances.topupBalance,
      })
      .from(creditBalances)
      .where(and(eq(creditBalances.userId, userId), eq(creditBalances.periodYm, periodYm)))
      .get();

    if (balanceRow !== undefined) {
      return getRemainingCredits(balanceRow).totalRemaining;
    }

    const subRow = await db
      .select({ planCode: userSubscriptions.planCode })
      .from(userSubscriptions)
      .where(eq(userSubscriptions.userId, userId))
      .get();

    const planCode = subRow?.planCode ?? 'beta_free';
    const planRow = await db
      .select({ monthlyCredits: planDefinitions.monthlyCredits })
      .from(planDefinitions)
      .where(eq(planDefinitions.code, planCode))
      .get();

    const monthlyAllowance = planRow?.monthlyCredits ?? PLAN_DEFAULTS[planCode].monthlyCredits;

    const latestPriorBalance = await db
      .select({ topupBalance: creditBalances.topupBalance })
      .from(creditBalances)
      .where(eq(creditBalances.userId, userId))
      .orderBy(desc(creditBalances.periodYm))
      .limit(1)
      .get();

    const carriedTopup = latestPriorBalance?.topupBalance ?? 0;

    return getRemainingCredits({
      monthlyAllowance,
      monthlyUsed: 0,
      topupBalance: carriedTopup,
    }).totalRemaining;
  }

  function appendNoteTagSyncStatements(
    statements: D1PreparedStatement[],
    userId: string,
    noteId: string,
    rawTagSlugs: readonly string[],
    nowIso: string,
    clearExisting: boolean,
  ): void {
    const normalizedSlugs = normalizeTagSlugs(rawTagSlugs);
    if (clearExisting) {
      statements.push(
        d1.prepare('DELETE FROM note_tags WHERE note_id = ? AND user_id = ?').bind(noteId, userId),
      );
    }
    for (const slug of normalizedSlugs) {
      const candidateTagId = generateId();
      statements.push(
        d1
          .prepare(
            `INSERT INTO tags (id, user_id, name, slug, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, ?, ?, ?, NULL)
             ON CONFLICT(user_id, slug) DO UPDATE SET
               deleted_at = NULL,
               updated_at = excluded.updated_at`,
          )
          .bind(candidateTagId, userId, slug, slug, nowIso, nowIso),
        d1
          .prepare(
            `INSERT OR IGNORE INTO note_tags (note_id, tag_id, user_id, source, created_at)
             SELECT ?, id, ?, 'manual', ?
             FROM tags
             WHERE user_id = ? AND slug = ?`,
          )
          .bind(noteId, userId, nowIso, userId, slug),
      );
    }
  }

  async function loadTagSlugsForNotes(
    userId: string,
    noteIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (noteIds.length === 0) {
      return result;
    }

    for (const noteIdChunk of chunkArray(noteIds)) {
      const rows = await db
        .select({
          noteId: noteTags.noteId,
          slug: tags.slug,
        })
        .from(noteTags)
        .innerJoin(tags, eq(tags.id, noteTags.tagId))
        .where(
          and(
            eq(noteTags.userId, userId),
            eq(tags.userId, userId),
            inArray(noteTags.noteId, noteIdChunk),
            isNull(tags.deletedAt),
          ),
        )
        .orderBy(asc(tags.slug));

      for (const row of rows) {
        const existing = result.get(row.noteId);
        if (existing) {
          existing.push(row.slug);
        } else {
          result.set(row.noteId, [row.slug]);
        }
      }
    }
    return result;
  }

  async function handleNoteMutation(
    userId: string,
    clientId: string | null,
    mutation: SyncMutation,
    now: Date,
    nowIso: string,
  ): Promise<SyncPushServiceItemResult> {
    const existing = await db.select().from(notes).where(eq(notes.id, mutation.entityId)).get();

    if (existing !== undefined && existing.userId !== userId) {
      return makeRejectedResult(mutation, 'FORBIDDEN', 'Note belongs to another user');
    }

    if (mutation.op === 'delete') {
      if (existing === undefined) {
        return makeRejectedResult(mutation, 'NOT_FOUND', 'Note not found');
      }

      const activeAttachments = await db
        .select({
          r2Key: noteAttachments.r2Key,
          sizeBytes: noteAttachments.sizeBytes,
          uploadStatus: noteAttachments.uploadStatus,
        })
        .from(noteAttachments)
        .where(
          and(
            eq(noteAttachments.noteId, existing.id),
            eq(noteAttachments.userId, userId),
            isNull(noteAttachments.deletedAt),
          ),
        );

      const nextVersion = existing.version + 1;
      const deletedAt = existing.deletedAt ?? nowIso;
      const entityStatements: D1PreparedStatement[] = [];

      if (activeAttachments.length > 0) {
        const targetPeriodYm = await findTargetCreditBalancePeriod(userId, getCurrentPeriodYm(now));
        if (targetPeriodYm !== null) {
          entityStatements.push(
            d1
              .prepare(
                `UPDATE credit_balances
                 SET storage_bytes_used = MAX(
                       0,
                       storage_bytes_used - COALESCE((
                         SELECT SUM(size_bytes)
                         FROM note_attachments
                         WHERE note_id = ?
                           AND user_id = ?
                           AND deleted_at IS NULL
                           AND upload_status IN ('uploaded', 'processed')
                       ), 0)
                     ),
                     updated_at = ?
                 WHERE user_id = ? AND period_ym = ?`,
              )
              .bind(existing.id, userId, nowIso, userId, targetPeriodYm),
          );
        }
      }

      entityStatements.push(
        d1
          .prepare(
            `UPDATE note_attachments
             SET deleted_at = ?, updated_at = ?
             WHERE note_id = ? AND user_id = ? AND deleted_at IS NULL`,
          )
          .bind(deletedAt, nowIso, existing.id, userId),
        d1
          .prepare(
            `UPDATE notes
             SET deleted_at = ?,
                 updated_at = ?,
                 version = ?,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
             WHERE id = ? AND user_id = ?`,
          )
          .bind(deletedAt, nowIso, nextVersion, userId, existing.id, userId),
      );

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: nextVersion,
        nowIso,
        entityStatements,
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

      const r2Keys = activeAttachments.map((item) => item.r2Key);
      if (mediaBucket && r2Keys.length > 0) {
        const cleanupPromise = Promise.allSettled(
          chunkArray(r2Keys, 1000).map((keyChunk) => mediaBucket.delete(keyChunk)),
        ).then((outcomes) => {
          const failedChunks = outcomes.filter((outcome) => outcome.status === 'rejected').length;
          if (failedChunks > 0) {
            console.error(
              JSON.stringify({
                level: 'error',
                event: 'sync.note_delete.r2_cleanup_failed',
                userId,
                noteId: existing.id,
                keyCount: r2Keys.length,
                failedChunks,
              }),
            );
          }
        });
        if (waitUntil) {
          waitUntil(cleanupPromise);
        } else {
          await cleanupPromise;
        }
      }

      return {
        mutationId: mutation.mutationId,
        entityType: 'note',
        entityId: existing.id,
        status: 'applied',
        serverVersion: nextVersion,
        syncSeq: batchOutcome.syncSeq,
      };
    }

    const parsedPayload = NoteUpsertPayloadSchema.safeParse(mutation.payload);
    if (!parsedPayload.success) {
      return makeRejectedResult(
        mutation,
        'VALIDATION_ERROR',
        formatZodIssues(parsedPayload.error.issues),
      );
    }
    const payload = parsedPayload.data;

    if (existing === undefined) {
      const aiEnabled = payload.aiEnabled ?? false;
      let aiStatus: 'none' | 'queued' | 'quota_blocked' = 'none';
      let aiErrorCode: ApiErrorCode | null = null;
      let itemStatus: SyncPushItemStatus = 'applied';

      if (aiEnabled) {
        const availableCredits = await getAvailableCredits(userId, now);
        if (availableCredits <= 0) {
          aiStatus = 'quota_blocked';
          aiErrorCode = 'INSUFFICIENT_CREDITS';
          itemStatus = 'quota_blocked';
        } else {
          aiStatus = 'queued';
        }
      }

      const serverVersion = 1;
      const entityStatements: D1PreparedStatement[] = [
        d1
          .prepare(
            `INSERT INTO notes (
               id, user_id, title, body, transcript, summary, capture_type,
               ai_enabled, ai_status, ai_error_code, conflict_copy_body,
               pinned, archived, version, sync_seq, created_at, updated_at, deleted_at
             ) VALUES (
               ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?,
               (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               ?, ?, NULL
             )`,
          )
          .bind(
            mutation.entityId,
            userId,
            payload.title ?? null,
            payload.body ?? '',
            payload.transcript ?? null,
            payload.summary ?? null,
            payload.captureType ?? 'text',
            aiEnabled ? 1 : 0,
            aiStatus,
            aiErrorCode,
            payload.conflictCopyBody ?? null,
            payload.pinned ? 1 : 0,
            payload.archived ? 1 : 0,
            serverVersion,
            userId,
            nowIso,
            nowIso,
          ),
      ];

      if (payload.tagSlugs !== undefined && payload.tagSlugs.length > 0) {
        appendNoteTagSyncStatements(
          entityStatements,
          userId,
          mutation.entityId,
          payload.tagSlugs,
          nowIso,
          false,
        );
      }

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: itemStatus,
        resultVersion: serverVersion,
        nowIso,
        entityStatements,
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

      if (itemStatus === 'quota_blocked') {
        return {
          mutationId: mutation.mutationId,
          entityType: 'note',
          entityId: mutation.entityId,
          status: 'quota_blocked',
          serverVersion,
          syncSeq: batchOutcome.syncSeq,
          errorCode: 'INSUFFICIENT_CREDITS',
          errorMessage: 'Insufficient credits for AI processing; note was saved without AI.',
        };
      }

      return {
        mutationId: mutation.mutationId,
        entityType: 'note',
        entityId: mutation.entityId,
        status: 'applied',
        serverVersion,
        syncSeq: batchOutcome.syncSeq,
      };
    }

    // Guard against stale upserts silently resurrecting remotely deleted notes.
    if (isStaleTombstoneUpsert(existing, mutation)) {
      return recordTombstoneConflict({
        userId,
        mutation,
        clientId,
        existingVersion: existing.version,
        existingSyncSeq: existing.syncSeq,
        existingDeletedAt: existing.deletedAt,
        nowIso,
      });
    }

    // Existing note owned by userId -> evaluate LWW conflict and AI credits
    const hasBodyConflict =
      mutation.baseVersion !== undefined &&
      mutation.baseVersion < existing.version &&
      payload.body !== undefined &&
      payload.body !== existing.body;

    const nextAiEnabled = payload.aiEnabled ?? existing.aiEnabled;
    const contentChanged =
      (payload.body !== undefined && payload.body !== existing.body) ||
      (payload.title !== undefined && payload.title !== existing.title) ||
      (payload.transcript !== undefined && payload.transcript !== existing.transcript);

    let nextAiStatus = existing.aiStatus;
    let nextAiErrorCode: ApiErrorCode | null = existing.aiErrorCode;
    let isQuotaBlocked = false;

    if (!nextAiEnabled) {
      nextAiStatus = 'none';
      nextAiErrorCode = null;
    } else if (
      payload.aiEnabled === true ||
      contentChanged ||
      existing.aiStatus === 'quota_blocked'
    ) {
      const availableCredits = await getAvailableCredits(userId, now);
      if (availableCredits <= 0) {
        nextAiStatus = 'quota_blocked';
        nextAiErrorCode = 'INSUFFICIENT_CREDITS';
        isQuotaBlocked = true;
      } else {
        nextAiStatus = 'queued';
        nextAiErrorCode = null;
      }
    }

    const nextVersion = existing.version + 1;
    let conflictCopyId: string | undefined;
    const entityStatements: D1PreparedStatement[] = [];

    if (hasBodyConflict && mutation.baseVersion !== undefined) {
      conflictCopyId = generateId();
      entityStatements.push(
        d1
          .prepare(
            `INSERT INTO note_conflict_copies (
               id, note_id, user_id, base_version, server_version,
               title, body, client_updated_at, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            conflictCopyId,
            existing.id,
            userId,
            mutation.baseVersion,
            nextVersion,
            existing.title,
            existing.body,
            mutation.clientUpdatedAt,
            nowIso,
          ),
      );
    }

    const nextConflictCopyBody = hasBodyConflict
      ? existing.body
      : payload.conflictCopyBody !== undefined
        ? payload.conflictCopyBody
        : existing.conflictCopyBody;

    entityStatements.push(
      d1
        .prepare(
          `UPDATE notes
           SET title = ?,
               body = ?,
               transcript = ?,
               summary = ?,
               capture_type = ?,
               ai_enabled = ?,
               ai_status = ?,
               ai_error_code = ?,
               conflict_copy_body = ?,
               pinned = ?,
               archived = ?,
               version = ?,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?,
               deleted_at = NULL
           WHERE id = ? AND user_id = ?`,
        )
        .bind(
          payload.title !== undefined ? payload.title : existing.title,
          payload.body !== undefined ? payload.body : existing.body,
          payload.transcript !== undefined ? payload.transcript : existing.transcript,
          payload.summary !== undefined ? payload.summary : existing.summary,
          payload.captureType ?? existing.captureType,
          nextAiEnabled ? 1 : 0,
          nextAiStatus,
          nextAiErrorCode,
          nextConflictCopyBody,
          (payload.pinned ?? existing.pinned) ? 1 : 0,
          (payload.archived ?? existing.archived) ? 1 : 0,
          nextVersion,
          userId,
          nowIso,
          existing.id,
          userId,
        ),
    );

    if (payload.tagSlugs !== undefined) {
      appendNoteTagSyncStatements(
        entityStatements,
        userId,
        existing.id,
        payload.tagSlugs,
        nowIso,
        true,
      );
    }

    const itemStatus: SyncPushItemStatus = hasBodyConflict
      ? 'conflict_resolved'
      : isQuotaBlocked
        ? 'quota_blocked'
        : 'applied';

    const batchOutcome = await executeAtomicMutationBatch({
      userId,
      mutation,
      clientId,
      status: itemStatus,
      resultVersion: nextVersion,
      nowIso,
      entityStatements,
    });
    if (batchOutcome.duplicate) {
      return batchOutcome.result;
    }

    const syncSeq = batchOutcome.syncSeq;

    if (hasBodyConflict) {
      return {
        mutationId: mutation.mutationId,
        entityType: 'note',
        entityId: existing.id,
        status: 'conflict_resolved',
        serverVersion: nextVersion,
        syncSeq,
        conflictCopySaved: true,
        ...(conflictCopyId !== undefined ? { conflictCopyId } : {}),
        conflictCopyBody: existing.body,
        ...(isQuotaBlocked
          ? {
              errorCode: 'INSUFFICIENT_CREDITS' as const,
              errorMessage: 'Insufficient credits for AI processing; note was saved without AI.',
            }
          : {}),
      };
    }

    if (isQuotaBlocked) {
      return {
        mutationId: mutation.mutationId,
        entityType: 'note',
        entityId: existing.id,
        status: 'quota_blocked',
        serverVersion: nextVersion,
        syncSeq,
        errorCode: 'INSUFFICIENT_CREDITS',
        errorMessage: 'Insufficient credits for AI processing; note was saved without AI.',
      };
    }

    return {
      mutationId: mutation.mutationId,
      entityType: 'note',
      entityId: existing.id,
      status: 'applied',
      serverVersion: nextVersion,
      syncSeq,
    };
  }

  async function handleTaskMutation(
    userId: string,
    clientId: string | null,
    mutation: SyncMutation,
    nowIso: string,
  ): Promise<SyncPushServiceItemResult> {
    const existing = await db.select().from(tasks).where(eq(tasks.id, mutation.entityId)).get();

    if (existing !== undefined && existing.userId !== userId) {
      return makeRejectedResult(mutation, 'FORBIDDEN', 'Task belongs to another user');
    }

    if (mutation.op === 'delete') {
      if (existing === undefined) {
        return makeRejectedResult(mutation, 'NOT_FOUND', 'Task not found');
      }

      const activeSubtasks = await loadActiveSubtasksForTask(userId, existing.id);
      const nextVersion = existing.version + 1;
      const deletedAt = existing.deletedAt ?? nowIso;

      const entityStatements: D1PreparedStatement[] = [
        d1
          .prepare(
            `UPDATE tasks
             SET deleted_at = ?,
                 updated_at = ?,
                 version = ?,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
             WHERE id = ? AND user_id = ?`,
          )
          .bind(deletedAt, nowIso, nextVersion, userId, existing.id, userId),
      ];

      // Cascade soft-delete active child subtasks with distinct monotonic sync_seq values
      // so /v1/sync/pull pagination never sees shared sync_seq collisions across entities.
      for (const sub of activeSubtasks) {
        entityStatements.push(
          d1
            .prepare(
              `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
               SELECT ?, 1, ?
               WHERE EXISTS (
                 SELECT 1 FROM subtasks
                 WHERE id = ? AND task_id = ? AND user_id = ? AND deleted_at IS NULL
               )
               ON CONFLICT(user_id) DO UPDATE SET
                 current_seq = user_sync_cursors.current_seq + 1,
                 updated_at = excluded.updated_at`,
            )
            .bind(userId, nowIso, sub.id, existing.id, userId),
          d1
            .prepare(
              `UPDATE subtasks
               SET deleted_at = ?,
                   updated_at = ?,
                   version = version + 1,
                   sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
               WHERE id = ? AND task_id = ? AND user_id = ? AND deleted_at IS NULL`,
            )
            .bind(deletedAt, nowIso, userId, sub.id, existing.id, userId),
        );
      }

      // Safety net for any subtask inserted concurrently between the SELECT and this batch.
      entityStatements.push(
        d1
          .prepare(
            `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
             SELECT ?, 1, ?
             WHERE EXISTS (
               SELECT 1 FROM subtasks
               WHERE task_id = ? AND user_id = ? AND deleted_at IS NULL
             )
             ON CONFLICT(user_id) DO UPDATE SET
               current_seq = user_sync_cursors.current_seq + 1,
               updated_at = excluded.updated_at`,
          )
          .bind(userId, nowIso, existing.id, userId),
        d1
          .prepare(
            `UPDATE subtasks
             SET deleted_at = ?,
                 updated_at = ?,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
             WHERE task_id = ? AND user_id = ? AND deleted_at IS NULL`,
          )
          .bind(deletedAt, nowIso, userId, existing.id, userId),
      );

      appendTaskFtsDelete(entityStatements, userId, existing.id);

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: nextVersion,
        nowIso,
        entityStatements,
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

      return {
        mutationId: mutation.mutationId,
        entityType: 'task',
        entityId: existing.id,
        status: 'applied',
        serverVersion: nextVersion,
        syncSeq: batchOutcome.syncSeq,
      };
    }

    const parsedPayload = TaskUpsertPayloadSchema.safeParse(mutation.payload);
    if (!parsedPayload.success) {
      return makeRejectedResult(
        mutation,
        'VALIDATION_ERROR',
        formatZodIssues(parsedPayload.error.issues),
      );
    }
    const payload = parsedPayload.data;

    const sourceNoteCheck = await validateOwnedSourceNote(db, userId, payload.sourceNoteId);
    if (!sourceNoteCheck.ok) {
      return makeRejectedResult(mutation, sourceNoteCheck.code, sourceNoteCheck.message);
    }

    if (existing === undefined) {
      if (payload.title === undefined) {
        return makeRejectedResult(mutation, 'VALIDATION_ERROR', 'title is required to create task');
      }

      const status = payload.status ?? 'todo';
      const normalizedDueAt = normalizeNullableIsoUtc(payload.dueAt) ?? null;
      const normalizedScheduledStartAt = normalizeNullableIsoUtc(payload.scheduledStartAt) ?? null;
      const normalizedScheduledEndAt = normalizeNullableIsoUtc(payload.scheduledEndAt) ?? null;
      const completedAt =
        payload.completedAt !== undefined
          ? (normalizeNullableIsoUtc(payload.completedAt) ?? null)
          : status === 'done'
            ? nowIso
            : null;
      const serverVersion = 1;
      const description = payload.description ?? null;
      const sourceQuote = payload.sourceQuote ?? null;
      const embeddedNote = payload.embeddedNote ?? null;

      const entityStatements: D1PreparedStatement[] = [
        d1
          .prepare(
            `INSERT INTO tasks (
               id, user_id, title, description, status, priority,
               due_at, scheduled_start_at, scheduled_end_at, estimated_minutes,
               source_note_id, source_quote, embedded_note, sort_order, completed_at,
               version, sync_seq, created_at, updated_at, deleted_at
             ) VALUES (
               ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?, ?,
               ?,
               (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               ?, ?, NULL
             )`,
          )
          .bind(
            mutation.entityId,
            userId,
            payload.title,
            description,
            status,
            payload.priority ?? 'medium',
            normalizedDueAt,
            normalizedScheduledStartAt,
            normalizedScheduledEndAt,
            payload.estimatedMinutes ?? null,
            payload.sourceNoteId ?? null,
            sourceQuote,
            embeddedNote,
            payload.sortOrder ?? 0,
            completedAt,
            serverVersion,
            userId,
            nowIso,
            nowIso,
          ),
      ];
      appendTaskFtsUpsert(
        entityStatements,
        userId,
        mutation.entityId,
        payload.title,
        buildTaskFtsBody(description, embeddedNote, sourceQuote),
        '',
      );

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        nowIso,
        entityStatements,
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

      return {
        mutationId: mutation.mutationId,
        entityType: 'task',
        entityId: mutation.entityId,
        status: 'applied',
        serverVersion,
        syncSeq: batchOutcome.syncSeq,
      };
    }

    // Guard against stale upserts silently resurrecting remotely deleted tasks.
    if (isStaleTombstoneUpsert(existing, mutation)) {
      return recordTombstoneConflict({
        userId,
        mutation,
        clientId,
        existingVersion: existing.version,
        existingSyncSeq: existing.syncSeq,
        existingDeletedAt: existing.deletedAt,
        nowIso,
      });
    }

    const nextStatus = payload.status ?? existing.status;
    let nextCompletedAt = existing.completedAt;
    if (payload.completedAt !== undefined) {
      nextCompletedAt = normalizeNullableIsoUtc(payload.completedAt) ?? null;
    } else if (nextStatus === 'done' && existing.completedAt === null) {
      nextCompletedAt = nowIso;
    } else if (nextStatus !== 'done' && payload.status !== undefined) {
      nextCompletedAt = null;
    }

    const nextDueAt =
      payload.dueAt !== undefined
        ? (normalizeNullableIsoUtc(payload.dueAt) ?? null)
        : existing.dueAt;
    const nextScheduledStartAt =
      payload.scheduledStartAt !== undefined
        ? (normalizeNullableIsoUtc(payload.scheduledStartAt) ?? null)
        : existing.scheduledStartAt;
    const nextScheduledEndAt =
      payload.scheduledEndAt !== undefined
        ? (normalizeNullableIsoUtc(payload.scheduledEndAt) ?? null)
        : existing.scheduledEndAt;

    const nextVersion = existing.version + 1;
    const nextTitle = payload.title ?? existing.title;
    const nextDescription =
      payload.description !== undefined ? payload.description : existing.description;
    const nextSourceQuote =
      payload.sourceQuote !== undefined ? payload.sourceQuote : existing.sourceQuote;
    const nextEmbeddedNote =
      payload.embeddedNote !== undefined ? payload.embeddedNote : existing.embeddedNote;
    const activeSubtasks = await loadActiveSubtasksForTask(userId, existing.id);

    const entityStatements: D1PreparedStatement[] = [
      d1
        .prepare(
          `UPDATE tasks
           SET title = ?,
               description = ?,
               status = ?,
               priority = ?,
               due_at = ?,
               scheduled_start_at = ?,
               scheduled_end_at = ?,
               estimated_minutes = ?,
               source_note_id = ?,
               source_quote = ?,
               embedded_note = ?,
               sort_order = ?,
               completed_at = ?,
               version = ?,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?,
               deleted_at = NULL
           WHERE id = ? AND user_id = ?`,
        )
        .bind(
          nextTitle,
          nextDescription,
          nextStatus,
          payload.priority ?? existing.priority,
          nextDueAt,
          nextScheduledStartAt,
          nextScheduledEndAt,
          payload.estimatedMinutes !== undefined
            ? payload.estimatedMinutes
            : existing.estimatedMinutes,
          payload.sourceNoteId !== undefined ? payload.sourceNoteId : existing.sourceNoteId,
          nextSourceQuote,
          nextEmbeddedNote,
          payload.sortOrder ?? existing.sortOrder,
          nextCompletedAt,
          nextVersion,
          userId,
          nowIso,
          existing.id,
          userId,
        ),
    ];
    appendTaskFtsUpsert(
      entityStatements,
      userId,
      existing.id,
      nextTitle,
      buildTaskFtsBody(nextDescription, nextEmbeddedNote, nextSourceQuote),
      activeSubtasks.map((sub) => sub.title).join('\n'),
    );

    const batchOutcome = await executeAtomicMutationBatch({
      userId,
      mutation,
      clientId,
      status: 'applied',
      resultVersion: nextVersion,
      nowIso,
      entityStatements,
    });
    if (batchOutcome.duplicate) {
      return batchOutcome.result;
    }

    return {
      mutationId: mutation.mutationId,
      entityType: 'task',
      entityId: existing.id,
      status: 'applied',
      serverVersion: nextVersion,
      syncSeq: batchOutcome.syncSeq,
    };
  }

  async function handleSubtaskMutation(
    userId: string,
    clientId: string | null,
    mutation: SyncMutation,
    nowIso: string,
  ): Promise<SyncPushServiceItemResult> {
    const existing = await db
      .select()
      .from(subtasks)
      .where(eq(subtasks.id, mutation.entityId))
      .get();

    if (existing !== undefined && existing.userId !== userId) {
      return makeRejectedResult(mutation, 'FORBIDDEN', 'Subtask belongs to another user');
    }

    if (mutation.op === 'delete') {
      if (existing === undefined) {
        return makeRejectedResult(mutation, 'NOT_FOUND', 'Subtask not found');
      }

      const nextVersion = existing.version + 1;
      const deletedAt = existing.deletedAt ?? nowIso;
      const parentTask = await db
        .select({
          id: tasks.id,
          title: tasks.title,
          description: tasks.description,
          embeddedNote: tasks.embeddedNote,
          sourceQuote: tasks.sourceQuote,
          deletedAt: tasks.deletedAt,
        })
        .from(tasks)
        .where(and(eq(tasks.id, existing.taskId), eq(tasks.userId, userId)))
        .get();

      const entityStatements: D1PreparedStatement[] = [
        d1
          .prepare(
            `UPDATE subtasks
             SET deleted_at = ?,
                 updated_at = ?,
                 version = ?,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
             WHERE id = ? AND user_id = ?`,
          )
          .bind(deletedAt, nowIso, nextVersion, userId, existing.id, userId),
      ];

      if (parentTask !== undefined && parentTask.deletedAt === null) {
        const siblingSubtasks = await loadActiveSubtasksForTask(userId, parentTask.id);
        const remainingTitles = siblingSubtasks
          .filter((item) => item.id !== existing.id)
          .map((item) => item.title);
        appendTaskFtsUpsert(
          entityStatements,
          userId,
          parentTask.id,
          parentTask.title,
          buildTaskFtsBody(parentTask.description, parentTask.embeddedNote, parentTask.sourceQuote),
          remainingTitles.join('\n'),
        );
      } else {
        appendTaskFtsDelete(entityStatements, userId, existing.taskId);
      }

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: nextVersion,
        nowIso,
        entityStatements,
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

      return {
        mutationId: mutation.mutationId,
        entityType: 'subtask',
        entityId: existing.id,
        status: 'applied',
        serverVersion: nextVersion,
        syncSeq: batchOutcome.syncSeq,
      };
    }

    const parsedPayload = SubtaskUpsertPayloadSchema.safeParse(mutation.payload);
    if (!parsedPayload.success) {
      return makeRejectedResult(
        mutation,
        'VALIDATION_ERROR',
        formatZodIssues(parsedPayload.error.issues),
      );
    }
    const payload = parsedPayload.data;

    const targetTaskId = payload.taskId ?? existing?.taskId;
    if (targetTaskId === undefined) {
      return makeRejectedResult(mutation, 'VALIDATION_ERROR', 'taskId is required for subtask');
    }

    const parentTask = await db
      .select({
        id: tasks.id,
        userId: tasks.userId,
        title: tasks.title,
        description: tasks.description,
        embeddedNote: tasks.embeddedNote,
        sourceQuote: tasks.sourceQuote,
        deletedAt: tasks.deletedAt,
      })
      .from(tasks)
      .where(eq(tasks.id, targetTaskId))
      .get();

    if (parentTask === undefined) {
      return makeRejectedResult(mutation, 'NOT_FOUND', 'Parent task not found');
    }
    if (parentTask.userId !== userId) {
      return makeRejectedResult(mutation, 'FORBIDDEN', 'Parent task belongs to another user');
    }

    if (existing === undefined) {
      if (payload.title === undefined) {
        return makeRejectedResult(
          mutation,
          'VALIDATION_ERROR',
          'title is required to create subtask',
        );
      }

      const serverVersion = 1;
      const entityStatements: D1PreparedStatement[] = [
        d1
          .prepare(
            `INSERT INTO subtasks (
               id, task_id, user_id, title, completed, sort_order,
               version, sync_seq, created_at, updated_at, deleted_at
             ) VALUES (
               ?, ?, ?, ?, ?, ?,
               ?,
               (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               ?, ?, NULL
             )`,
          )
          .bind(
            mutation.entityId,
            targetTaskId,
            userId,
            payload.title,
            payload.completed ? 1 : 0,
            payload.sortOrder ?? 0,
            serverVersion,
            userId,
            nowIso,
            nowIso,
          ),
      ];

      if (parentTask.deletedAt === null) {
        const siblingSubtasks = await loadActiveSubtasksForTask(userId, targetTaskId);
        appendTaskFtsUpsert(
          entityStatements,
          userId,
          parentTask.id,
          parentTask.title,
          buildTaskFtsBody(parentTask.description, parentTask.embeddedNote, parentTask.sourceQuote),
          [...siblingSubtasks.map((item) => item.title), payload.title].join('\n'),
        );
      }

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        nowIso,
        entityStatements,
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

      return {
        mutationId: mutation.mutationId,
        entityType: 'subtask',
        entityId: mutation.entityId,
        status: 'applied',
        serverVersion,
        syncSeq: batchOutcome.syncSeq,
      };
    }

    // Guard against stale upserts silently resurrecting remotely deleted subtasks.
    if (isStaleTombstoneUpsert(existing, mutation)) {
      return recordTombstoneConflict({
        userId,
        mutation,
        clientId,
        existingVersion: existing.version,
        existingSyncSeq: existing.syncSeq,
        existingDeletedAt: existing.deletedAt,
        nowIso,
      });
    }

    const nextVersion = existing.version + 1;
    const nextTitle = payload.title ?? existing.title;
    const entityStatements: D1PreparedStatement[] = [
      d1
        .prepare(
          `UPDATE subtasks
           SET task_id = ?,
               title = ?,
               completed = ?,
               sort_order = ?,
               version = ?,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?,
               deleted_at = NULL
           WHERE id = ? AND user_id = ?`,
        )
        .bind(
          targetTaskId,
          nextTitle,
          (payload.completed ?? existing.completed) ? 1 : 0,
          payload.sortOrder ?? existing.sortOrder,
          nextVersion,
          userId,
          nowIso,
          existing.id,
          userId,
        ),
    ];

    if (parentTask.deletedAt === null) {
      const siblingSubtasks = await loadActiveSubtasksForTask(userId, targetTaskId);
      const foundExisting = siblingSubtasks.some((item) => item.id === existing.id);
      const updatedTitles = foundExisting
        ? siblingSubtasks.map((item) => (item.id === existing.id ? nextTitle : item.title))
        : [...siblingSubtasks.map((item) => item.title), nextTitle];
      appendTaskFtsUpsert(
        entityStatements,
        userId,
        parentTask.id,
        parentTask.title,
        buildTaskFtsBody(parentTask.description, parentTask.embeddedNote, parentTask.sourceQuote),
        updatedTitles.join('\n'),
      );
    }

    if (existing.taskId !== targetTaskId) {
      const previousParent = await db
        .select({
          id: tasks.id,
          title: tasks.title,
          description: tasks.description,
          embeddedNote: tasks.embeddedNote,
          sourceQuote: tasks.sourceQuote,
          deletedAt: tasks.deletedAt,
        })
        .from(tasks)
        .where(and(eq(tasks.id, existing.taskId), eq(tasks.userId, userId)))
        .get();
      if (previousParent !== undefined && previousParent.deletedAt === null) {
        const previousSiblings = await loadActiveSubtasksForTask(userId, previousParent.id);
        const remainingPreviousTitles = previousSiblings
          .filter((item) => item.id !== existing.id)
          .map((item) => item.title);
        appendTaskFtsUpsert(
          entityStatements,
          userId,
          previousParent.id,
          previousParent.title,
          buildTaskFtsBody(
            previousParent.description,
            previousParent.embeddedNote,
            previousParent.sourceQuote,
          ),
          remainingPreviousTitles.join('\n'),
        );
      }
    }

    const batchOutcome = await executeAtomicMutationBatch({
      userId,
      mutation,
      clientId,
      status: 'applied',
      resultVersion: nextVersion,
      nowIso,
      entityStatements,
    });
    if (batchOutcome.duplicate) {
      return batchOutcome.result;
    }

    return {
      mutationId: mutation.mutationId,
      entityType: 'subtask',
      entityId: existing.id,
      status: 'applied',
      serverVersion: nextVersion,
      syncSeq: batchOutcome.syncSeq,
    };
  }

  async function handleCalendarEventMutation(
    userId: string,
    clientId: string | null,
    mutation: SyncMutation,
    now: Date,
    nowIso: string,
  ): Promise<SyncPushServiceItemResult> {
    const existing = await db
      .select()
      .from(calendarEvents)
      .where(eq(calendarEvents.id, mutation.entityId))
      .get();

    if (existing !== undefined && existing.userId !== userId) {
      return makeRejectedResult(mutation, 'FORBIDDEN', 'Calendar event belongs to another user');
    }

    if (mutation.op === 'delete') {
      if (existing === undefined) {
        return makeRejectedResult(mutation, 'NOT_FOUND', 'Calendar event not found');
      }

      const nextVersion = existing.version + 1;
      const deletedAt = existing.deletedAt ?? nowIso;
      const cancelReminderPlan = buildCalendarReminderJobStatements(d1, {
        userId,
        eventId: existing.id,
        title: existing.title,
        startAt: existing.startAt,
        status: 'cancelled',
        reminderMinutesBefore: null,
        deletedAt,
        now,
        generateId,
      });
      const entityStatements: D1PreparedStatement[] = [
        d1
          .prepare(
            `UPDATE calendar_events
             SET deleted_at = ?,
                 updated_at = ?,
                 version = ?,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
             WHERE id = ? AND user_id = ?`,
          )
          .bind(deletedAt, nowIso, nextVersion, userId, existing.id, userId),
        ...cancelReminderPlan.statements,
      ];
      appendEventFtsDelete(entityStatements, userId, existing.id);

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: nextVersion,
        nowIso,
        entityStatements,
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

      await scheduleGoogleCalendarPush(
        userId,
        {
          id: existing.id,
          userId: existing.userId,
          title: existing.title,
          description: existing.description,
          startAt: existing.startAt,
          endAt: existing.endAt,
          allDay: existing.allDay,
          timezone: existing.timezone,
          location: existing.location,
          status: existing.status,
          syncStatus: existing.syncStatus,
          providerId: existing.providerId,
          externalCalendarId: existing.externalCalendarId,
          externalEventId: existing.externalEventId,
          externalEtag: existing.externalEtag,
          recurrenceRule: existing.recurrenceRule,
          sourceNoteId: existing.sourceNoteId,
          sourceQuote: existing.sourceQuote,
          reminderMinutesBefore: existing.reminderMinutesBefore,
          version: nextVersion,
          syncSeq: batchOutcome.syncSeq,
          createdAt: existing.createdAt,
          updatedAt: nowIso,
          deletedAt,
        },
        'delete',
      );

      return {
        mutationId: mutation.mutationId,
        entityType: 'calendar_event',
        entityId: existing.id,
        status: 'applied',
        serverVersion: nextVersion,
        syncSeq: batchOutcome.syncSeq,
      };
    }

    const parsedPayload = CalendarEventUpsertPayloadSchema.safeParse(mutation.payload);
    if (!parsedPayload.success) {
      return makeRejectedResult(
        mutation,
        'VALIDATION_ERROR',
        formatZodIssues(parsedPayload.error.issues),
      );
    }
    const payload = parsedPayload.data;

    const sourceNoteCheck = await validateOwnedSourceNote(db, userId, payload.sourceNoteId);
    if (!sourceNoteCheck.ok) {
      return makeRejectedResult(mutation, sourceNoteCheck.code, sourceNoteCheck.message);
    }

    const connectionCheck = await validateOwnedConnection(db, userId, payload.connectionId);
    if (!connectionCheck.ok) {
      return makeRejectedResult(mutation, connectionCheck.code, connectionCheck.message);
    }

    if (existing === undefined) {
      if (
        payload.title === undefined ||
        payload.startAt === undefined ||
        payload.endAt === undefined
      ) {
        return makeRejectedResult(
          mutation,
          'VALIDATION_ERROR',
          'title, startAt, and endAt are required to create calendar_event',
        );
      }

      const startAt = normalizeIsoUtc(payload.startAt);
      const endAt = normalizeIsoUtc(payload.endAt);
      if (Date.parse(endAt) <= Date.parse(startAt)) {
        return makeRejectedResult(
          mutation,
          'VALIDATION_ERROR',
          'endAt must be strictly after startAt',
        );
      }

      const serverVersion = 1;
      const description = payload.description ?? null;
      const allDay = payload.allDay ?? false;
      const timezone = payload.timezone ?? 'UTC';
      const location = payload.location ?? null;
      const status = payload.status ?? 'confirmed';
      const recurrenceRule = payload.recurrenceRule ?? null;
      const sourceNoteId = payload.sourceNoteId ?? null;
      const sourceQuote = payload.sourceQuote ?? null;
      const reminderMinutesBefore = payload.reminderMinutesBefore ?? null;
      const reminderPlan = buildCalendarReminderJobStatements(d1, {
        userId,
        eventId: mutation.entityId,
        title: payload.title,
        startAt,
        status,
        reminderMinutesBefore,
        deletedAt: null,
        now,
        generateId,
      });

      const entityStatements: D1PreparedStatement[] = [
        d1
          .prepare(
            `INSERT INTO calendar_events (
               id, user_id, connection_id, title, description, start_at, end_at,
               all_day, timezone, location, status, sync_status,
               provider_id, external_calendar_id, external_event_id, external_etag,
               recurrence_rule, source_note_id, source_quote, reminder_minutes_before,
               version, sync_seq, created_at, updated_at, deleted_at
             ) VALUES (
               ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, 'local_only',
               NULL, NULL, NULL, NULL,
               ?, ?, ?, ?,
               ?,
               (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               ?, ?, NULL
             )`,
          )
          .bind(
            mutation.entityId,
            userId,
            payload.connectionId ?? null,
            payload.title,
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
            serverVersion,
            userId,
            nowIso,
            nowIso,
          ),
        ...reminderPlan.statements,
      ];
      appendEventFtsUpsert(
        entityStatements,
        userId,
        mutation.entityId,
        payload.title,
        buildEventFtsBody(description, location, sourceQuote),
      );

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        nowIso,
        entityStatements,
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

      if (reminderPlan.scheduledJob !== null) {
        await runBestEffortBackground(
          scheduleHubAlarmBestEffort(userHub, {
            id: reminderPlan.scheduledJob.id,
            userId,
            kind: 'exact',
            entityType: 'calendar_event',
            entityId: mutation.entityId,
            fireAtMs: reminderPlan.scheduledJob.fireAtMs,
            payloadJson: reminderPlan.scheduledJob.payloadJson,
          }),
        );
      }

      await scheduleGoogleCalendarPush(
        userId,
        {
          id: mutation.entityId,
          userId,
          title: payload.title,
          description,
          startAt,
          endAt,
          allDay,
          timezone,
          location,
          status,
          syncStatus: 'local_only',
          providerId: null,
          externalCalendarId: null,
          externalEventId: null,
          externalEtag: null,
          recurrenceRule,
          sourceNoteId,
          sourceQuote,
          reminderMinutesBefore,
          version: serverVersion,
          syncSeq: batchOutcome.syncSeq,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        },
        'upsert',
      );

      return {
        mutationId: mutation.mutationId,
        entityType: 'calendar_event',
        entityId: mutation.entityId,
        status: 'applied',
        serverVersion,
        syncSeq: batchOutcome.syncSeq,
      };
    }

    // Guard against stale upserts silently resurrecting remotely deleted calendar events.
    if (isStaleTombstoneUpsert(existing, mutation)) {
      return recordTombstoneConflict({
        userId,
        mutation,
        clientId,
        existingVersion: existing.version,
        existingSyncSeq: existing.syncSeq,
        existingDeletedAt: existing.deletedAt,
        nowIso,
      });
    }

    const nextStartAt =
      payload.startAt !== undefined ? normalizeIsoUtc(payload.startAt) : existing.startAt;
    const nextEndAt = payload.endAt !== undefined ? normalizeIsoUtc(payload.endAt) : existing.endAt;
    if (Date.parse(nextEndAt) <= Date.parse(nextStartAt)) {
      return makeRejectedResult(
        mutation,
        'VALIDATION_ERROR',
        'endAt must be strictly after startAt',
      );
    }

    const nextVersion = existing.version + 1;
    const nextTitle = payload.title ?? existing.title;
    const nextDescription =
      payload.description !== undefined ? payload.description : existing.description;
    const nextAllDay = payload.allDay ?? existing.allDay;
    const nextTimezone = payload.timezone ?? existing.timezone;
    const nextLocation = payload.location !== undefined ? payload.location : existing.location;
    const nextStatus = payload.status ?? existing.status;
    const nextRecurrenceRule =
      payload.recurrenceRule !== undefined ? payload.recurrenceRule : existing.recurrenceRule;
    const nextSourceNoteId =
      payload.sourceNoteId !== undefined ? payload.sourceNoteId : existing.sourceNoteId;
    const nextSourceQuote =
      payload.sourceQuote !== undefined ? payload.sourceQuote : existing.sourceQuote;
    const nextReminderMinutesBefore =
      payload.reminderMinutesBefore !== undefined
        ? payload.reminderMinutesBefore
        : existing.reminderMinutesBefore;

    const reminderPlan = buildCalendarReminderJobStatements(d1, {
      userId,
      eventId: existing.id,
      title: nextTitle,
      startAt: nextStartAt,
      status: nextStatus,
      reminderMinutesBefore: nextReminderMinutesBefore,
      deletedAt: null,
      now,
      generateId,
    });

    const entityStatements: D1PreparedStatement[] = [
      d1
        .prepare(
          `UPDATE calendar_events
           SET connection_id = ?,
               title = ?,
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
               version = ?,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?,
               deleted_at = NULL
           WHERE id = ? AND user_id = ?`,
        )
        .bind(
          payload.connectionId !== undefined ? payload.connectionId : existing.connectionId,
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
          nextVersion,
          userId,
          nowIso,
          existing.id,
          userId,
        ),
      ...reminderPlan.statements,
    ];
    appendEventFtsUpsert(
      entityStatements,
      userId,
      existing.id,
      nextTitle,
      buildEventFtsBody(nextDescription, nextLocation, nextSourceQuote),
    );

    // Server-managed Google Calendar sync columns (sync_status, provider_id, external_calendar_id,
    // external_event_id, external_etag) are intentionally excluded from client sync upserts.
    const batchOutcome = await executeAtomicMutationBatch({
      userId,
      mutation,
      clientId,
      status: 'applied',
      resultVersion: nextVersion,
      nowIso,
      entityStatements,
    });
    if (batchOutcome.duplicate) {
      return batchOutcome.result;
    }

    if (reminderPlan.scheduledJob !== null) {
      await runBestEffortBackground(
        scheduleHubAlarmBestEffort(userHub, {
          id: reminderPlan.scheduledJob.id,
          userId,
          kind: 'exact',
          entityType: 'calendar_event',
          entityId: existing.id,
          fireAtMs: reminderPlan.scheduledJob.fireAtMs,
          payloadJson: reminderPlan.scheduledJob.payloadJson,
        }),
      );
    }

    await scheduleGoogleCalendarPush(
      userId,
      {
        id: existing.id,
        userId: existing.userId,
        title: nextTitle,
        description: nextDescription,
        startAt: nextStartAt,
        endAt: nextEndAt,
        allDay: nextAllDay,
        timezone: nextTimezone,
        location: nextLocation,
        status: nextStatus,
        syncStatus: existing.syncStatus,
        providerId: existing.providerId,
        externalCalendarId: existing.externalCalendarId,
        externalEventId: existing.externalEventId,
        externalEtag: existing.externalEtag,
        recurrenceRule: nextRecurrenceRule,
        sourceNoteId: nextSourceNoteId,
        sourceQuote: nextSourceQuote,
        reminderMinutesBefore: nextReminderMinutesBefore,
        version: nextVersion,
        syncSeq: batchOutcome.syncSeq,
        createdAt: existing.createdAt,
        updatedAt: nowIso,
        deletedAt: null,
      },
      'upsert',
    );

    return {
      mutationId: mutation.mutationId,
      entityType: 'calendar_event',
      entityId: existing.id,
      status: 'applied',
      serverVersion: nextVersion,
      syncSeq: batchOutcome.syncSeq,
    };
  }

  async function handleInMindMutation(
    userId: string,
    clientId: string | null,
    mutation: SyncMutation,
    nowIso: string,
  ): Promise<SyncPushServiceItemResult> {
    const existing = await db
      .select()
      .from(inMindItems)
      .where(eq(inMindItems.id, mutation.entityId))
      .get();

    if (existing !== undefined && existing.userId !== userId) {
      return makeRejectedResult(mutation, 'FORBIDDEN', 'In-mind item belongs to another user');
    }

    if (mutation.op === 'delete') {
      if (existing === undefined) {
        return makeRejectedResult(mutation, 'NOT_FOUND', 'In-mind item not found');
      }

      const nextVersion = existing.version + 1;
      const deletedAt = existing.deletedAt ?? nowIso;

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: nextVersion,
        nowIso,
        entityStatements: [
          d1
            .prepare(
              `UPDATE in_mind_items
               SET deleted_at = ?,
                   updated_at = ?,
                   version = ?,
                   sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
               WHERE id = ? AND user_id = ?`,
            )
            .bind(deletedAt, nowIso, nextVersion, userId, existing.id, userId),
          d1
            .prepare(
              `UPDATE notification_jobs
               SET status = 'cancelled', updated_at = ?
               WHERE user_id = ?
                 AND kind = 'in_mind_nudge'
                 AND entity_type = 'in_mind'
                 AND entity_id = ?
                 AND status = 'pending'`,
            )
            .bind(nowIso, userId, existing.id),
        ],
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

      return {
        mutationId: mutation.mutationId,
        entityType: 'in_mind',
        entityId: existing.id,
        status: 'applied',
        serverVersion: nextVersion,
        syncSeq: batchOutcome.syncSeq,
      };
    }

    const parsedPayload = InMindUpsertPayloadSchema.safeParse(mutation.payload);
    if (!parsedPayload.success) {
      return makeRejectedResult(
        mutation,
        'VALIDATION_ERROR',
        formatZodIssues(parsedPayload.error.issues),
      );
    }
    const payload = parsedPayload.data;

    const sourceNoteCheck = await validateOwnedSourceNote(db, userId, payload.sourceNoteId);
    if (!sourceNoteCheck.ok) {
      return makeRejectedResult(mutation, sourceNoteCheck.code, sourceNoteCheck.message);
    }

    if (existing === undefined) {
      if (payload.title === undefined) {
        return makeRejectedResult(
          mutation,
          'VALIDATION_ERROR',
          'title is required to create in_mind item',
        );
      }

      const serverVersion = 1;
      const context = payload.context ?? null;
      const status = payload.status ?? 'active';
      const nextNudgeAt = normalizeNullableIsoUtc(payload.nextNudgeAt) ?? null;

      const entityStatements: D1PreparedStatement[] = [
        d1
          .prepare(
            `INSERT INTO in_mind_items (
               id, user_id, title, context, status,
               nudge_interval_days, next_nudge_at, nudge_count, ignored_nudge_count,
               source_note_id, source_quote, version, sync_seq,
               created_at, updated_at, deleted_at
             ) VALUES (
               ?, ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?,
               (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               ?, ?, NULL
             )`,
          )
          .bind(
            mutation.entityId,
            userId,
            payload.title,
            context,
            status,
            payload.nudgeIntervalDays ?? 3,
            nextNudgeAt,
            payload.nudgeCount ?? 0,
            payload.ignoredNudgeCount ?? 0,
            payload.sourceNoteId ?? null,
            payload.sourceQuote ?? null,
            serverVersion,
            userId,
            nowIso,
            nowIso,
          ),
        d1
          .prepare(
            `UPDATE notification_jobs
             SET status = 'cancelled', updated_at = ?
             WHERE user_id = ?
               AND kind = 'in_mind_nudge'
               AND entity_type = 'in_mind'
               AND entity_id = ?
               AND status = 'pending'`,
          )
          .bind(nowIso, userId, mutation.entityId),
      ];

      let scheduledNudgeJob: { id: string; fireAtMs: number; payloadJson: string } | null = null;
      if (OPEN_IN_MIND_STATUSES.has(status) && nextNudgeAt !== null) {
        const fireAtMs = Date.parse(nextNudgeAt);
        if (Number.isFinite(fireAtMs)) {
          const jobId = generateId();
          const payloadJson = buildInMindNudgeJobPayload(mutation.entityId, payload.title, context);
          entityStatements.push(
            d1
              .prepare(
                `INSERT INTO notification_jobs (
                   id, user_id, kind, entity_type, entity_id,
                   scheduled_for_utc, status, attempt_count, payload_json,
                   last_error, sent_at, created_at, updated_at
                 ) VALUES (?, ?, 'in_mind_nudge', 'in_mind', ?, ?, 'pending', 0, ?, NULL, NULL, ?, ?)`,
              )
              .bind(jobId, userId, mutation.entityId, nextNudgeAt, payloadJson, nowIso, nowIso),
          );
          scheduledNudgeJob = { id: jobId, fireAtMs, payloadJson };
        }
      }

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        nowIso,
        entityStatements,
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

      if (scheduledNudgeJob !== null) {
        await runBestEffortBackground(
          scheduleHubAlarmBestEffort(userHub, {
            id: scheduledNudgeJob.id,
            userId,
            kind: 'in_mind_nudge',
            entityType: 'in_mind',
            entityId: mutation.entityId,
            fireAtMs: scheduledNudgeJob.fireAtMs,
            payloadJson: scheduledNudgeJob.payloadJson,
          }),
        );
      }

      return {
        mutationId: mutation.mutationId,
        entityType: 'in_mind',
        entityId: mutation.entityId,
        status: 'applied',
        serverVersion,
        syncSeq: batchOutcome.syncSeq,
      };
    }

    // Guard against stale upserts silently resurrecting remotely deleted in-mind items.
    if (isStaleTombstoneUpsert(existing, mutation)) {
      return recordTombstoneConflict({
        userId,
        mutation,
        clientId,
        existingVersion: existing.version,
        existingSyncSeq: existing.syncSeq,
        existingDeletedAt: existing.deletedAt,
        nowIso,
      });
    }

    const nextVersion = existing.version + 1;
    const nextTitle = payload.title ?? existing.title;
    const nextContext = payload.context !== undefined ? payload.context : existing.context;
    const nextStatus = payload.status ?? existing.status;
    const nextNudgeAt =
      payload.nextNudgeAt !== undefined
        ? (normalizeNullableIsoUtc(payload.nextNudgeAt) ?? null)
        : existing.nextNudgeAt;

    const entityStatements: D1PreparedStatement[] = [
      d1
        .prepare(
          `UPDATE in_mind_items
           SET title = ?,
               context = ?,
               status = ?,
               nudge_interval_days = ?,
               next_nudge_at = ?,
               nudge_count = ?,
               ignored_nudge_count = ?,
               source_note_id = ?,
               source_quote = ?,
               version = ?,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?,
               deleted_at = NULL
           WHERE id = ? AND user_id = ?`,
        )
        .bind(
          nextTitle,
          nextContext,
          nextStatus,
          payload.nudgeIntervalDays ?? existing.nudgeIntervalDays,
          nextNudgeAt,
          payload.nudgeCount ?? existing.nudgeCount,
          payload.ignoredNudgeCount ?? existing.ignoredNudgeCount,
          payload.sourceNoteId !== undefined ? payload.sourceNoteId : existing.sourceNoteId,
          payload.sourceQuote !== undefined ? payload.sourceQuote : existing.sourceQuote,
          nextVersion,
          userId,
          nowIso,
          existing.id,
          userId,
        ),
      d1
        .prepare(
          `UPDATE notification_jobs
           SET status = 'cancelled', updated_at = ?
           WHERE user_id = ?
             AND kind = 'in_mind_nudge'
             AND entity_type = 'in_mind'
             AND entity_id = ?
             AND status = 'pending'`,
        )
        .bind(nowIso, userId, existing.id),
    ];

    let scheduledNudgeJob: { id: string; fireAtMs: number; payloadJson: string } | null = null;
    if (OPEN_IN_MIND_STATUSES.has(nextStatus) && nextNudgeAt !== null) {
      const fireAtMs = Date.parse(nextNudgeAt);
      if (Number.isFinite(fireAtMs)) {
        const jobId = generateId();
        const payloadJson = buildInMindNudgeJobPayload(existing.id, nextTitle, nextContext);
        entityStatements.push(
          d1
            .prepare(
              `INSERT INTO notification_jobs (
                 id, user_id, kind, entity_type, entity_id,
                 scheduled_for_utc, status, attempt_count, payload_json,
                 last_error, sent_at, created_at, updated_at
               ) VALUES (?, ?, 'in_mind_nudge', 'in_mind', ?, ?, 'pending', 0, ?, NULL, NULL, ?, ?)`,
            )
            .bind(jobId, userId, existing.id, nextNudgeAt, payloadJson, nowIso, nowIso),
        );
        scheduledNudgeJob = { id: jobId, fireAtMs, payloadJson };
      }
    }

    const batchOutcome = await executeAtomicMutationBatch({
      userId,
      mutation,
      clientId,
      status: 'applied',
      resultVersion: nextVersion,
      nowIso,
      entityStatements,
    });
    if (batchOutcome.duplicate) {
      return batchOutcome.result;
    }

    if (scheduledNudgeJob !== null) {
      await runBestEffortBackground(
        scheduleHubAlarmBestEffort(userHub, {
          id: scheduledNudgeJob.id,
          userId,
          kind: 'in_mind_nudge',
          entityType: 'in_mind',
          entityId: existing.id,
          fireAtMs: scheduledNudgeJob.fireAtMs,
          payloadJson: scheduledNudgeJob.payloadJson,
        }),
      );
    }

    return {
      mutationId: mutation.mutationId,
      entityType: 'in_mind',
      entityId: existing.id,
      status: 'applied',
      serverVersion: nextVersion,
      syncSeq: batchOutcome.syncSeq,
    };
  }

  async function pushMutations(
    userId: string,
    request: SyncPushRequest,
  ): Promise<SyncPushServiceResponse> {
    const now = nowFn();
    const nowIso = now.toISOString();
    const clientId = request.clientId ?? null;
    const results: SyncPushServiceItemResult[] = [];
    let highestSeq = 0;

    for (const mutation of request.mutations) {
      const existingLog = await lookupMutationLog(userId, mutation.mutationId);

      if (existingLog !== undefined) {
        if (existingLog.syncSeq > highestSeq) {
          highestSeq = existingLog.syncSeq;
        }
        results.push(makeDuplicateResult(mutation, existingLog));
        continue;
      }

      let itemResult: SyncPushServiceItemResult;
      switch (mutation.entityType) {
        case 'note':
          itemResult = await handleNoteMutation(userId, clientId, mutation, now, nowIso);
          break;
        case 'task':
          itemResult = await handleTaskMutation(userId, clientId, mutation, nowIso);
          break;
        case 'subtask':
          itemResult = await handleSubtaskMutation(userId, clientId, mutation, nowIso);
          break;
        case 'calendar_event':
          itemResult = await handleCalendarEventMutation(userId, clientId, mutation, now, nowIso);
          break;
        case 'in_mind':
          itemResult = await handleInMindMutation(userId, clientId, mutation, nowIso);
          break;
      }

      if (itemResult.syncSeq !== undefined && itemResult.syncSeq > highestSeq) {
        highestSeq = itemResult.syncSeq;
      }
      results.push(itemResult);
    }

    const persistedSeq = await getCurrentSeq(userId);
    const serverSeq = Math.max(persistedSeq, highestSeq);

    return {
      serverSeq,
      latestSeq: serverSeq,
      serverTime: nowIso,
      results,
    };
  }

  async function pullChanges(userId: string, opts: PullChangesOptions): Promise<SyncPullResponse> {
    const safeCursor = normalizeCursor(opts.cursor);
    const safeLimit = clampPullLimit(opts.limit);
    const fetchLimit = safeLimit + 1;
    const serverTime = nowFn().toISOString();

    const [noteRows, taskRows, subtaskRows, eventRows, inMindRows] = await Promise.all([
      db
        .select()
        .from(notes)
        .where(and(eq(notes.userId, userId), gt(notes.syncSeq, safeCursor)))
        .orderBy(asc(notes.syncSeq))
        .limit(fetchLimit)
        .all(),
      db
        .select()
        .from(tasks)
        .where(and(eq(tasks.userId, userId), gt(tasks.syncSeq, safeCursor)))
        .orderBy(asc(tasks.syncSeq))
        .limit(fetchLimit)
        .all(),
      db
        .select()
        .from(subtasks)
        .where(and(eq(subtasks.userId, userId), gt(subtasks.syncSeq, safeCursor)))
        .orderBy(asc(subtasks.syncSeq))
        .limit(fetchLimit)
        .all(),
      db
        .select()
        .from(calendarEvents)
        .where(and(eq(calendarEvents.userId, userId), gt(calendarEvents.syncSeq, safeCursor)))
        .orderBy(asc(calendarEvents.syncSeq))
        .limit(fetchLimit)
        .all(),
      db
        .select()
        .from(inMindItems)
        .where(and(eq(inMindItems.userId, userId), gt(inMindItems.syncSeq, safeCursor)))
        .orderBy(asc(inMindItems.syncSeq))
        .limit(fetchLimit)
        .all(),
    ]);

    const activeNoteIds = noteRows.filter((row) => row.deletedAt === null).map((row) => row.id);
    const noteTagMap = await loadTagSlugsForNotes(userId, activeNoteIds);

    const merged: SyncPullChange[] = [];

    for (const row of noteRows) {
      merged.push({
        syncSeq: row.syncSeq,
        entityType: 'note',
        entityId: row.id,
        op: row.deletedAt !== null ? 'delete' : 'upsert',
        version: row.version,
        data: row.deletedAt !== null ? null : serializeNoteRow(row, noteTagMap.get(row.id) ?? []),
        updatedAt: row.updatedAt,
        deletedAt: row.deletedAt,
      });
    }

    for (const row of taskRows) {
      merged.push({
        syncSeq: row.syncSeq,
        entityType: 'task',
        entityId: row.id,
        op: row.deletedAt !== null ? 'delete' : 'upsert',
        version: row.version,
        data: row.deletedAt !== null ? null : serializeTaskRow(row),
        updatedAt: row.updatedAt,
        deletedAt: row.deletedAt,
      });
    }

    for (const row of subtaskRows) {
      merged.push({
        syncSeq: row.syncSeq,
        entityType: 'subtask',
        entityId: row.id,
        op: row.deletedAt !== null ? 'delete' : 'upsert',
        version: row.version,
        data: row.deletedAt !== null ? null : serializeSubtaskRow(row),
        updatedAt: row.updatedAt,
        deletedAt: row.deletedAt,
      });
    }

    for (const row of eventRows) {
      merged.push({
        syncSeq: row.syncSeq,
        entityType: 'calendar_event',
        entityId: row.id,
        op: row.deletedAt !== null ? 'delete' : 'upsert',
        version: row.version,
        data: row.deletedAt !== null ? null : serializeCalendarEventRow(row),
        updatedAt: row.updatedAt,
        deletedAt: row.deletedAt,
      });
    }

    for (const row of inMindRows) {
      merged.push({
        syncSeq: row.syncSeq,
        entityType: 'in_mind',
        entityId: row.id,
        op: row.deletedAt !== null ? 'delete' : 'upsert',
        version: row.version,
        data: row.deletedAt !== null ? null : serializeInMindRow(row),
        updatedAt: row.updatedAt,
        deletedAt: row.deletedAt,
      });
    }

    merged.sort(compareSyncPullChanges);

    let changes: SyncPullChange[];
    let hasMore: boolean;

    if (merged.length <= safeLimit) {
      changes = merged;
      hasMore = false;
    } else {
      const boundaryItem = merged[safeLimit - 1];
      const nextItem = merged[safeLimit];
      const boundarySeq = boundaryItem?.syncSeq ?? safeCursor;

      if (nextItem !== undefined && nextItem.syncSeq === boundarySeq) {
        const firstItem = merged[0];
        if (firstItem !== undefined && firstItem.syncSeq < boundarySeq) {
          // Trim back to the previous complete distinct syncSeq so rows sharing boundarySeq
          // are never split across cursor pages.
          const cutIndex = merged.findIndex((item) => item.syncSeq === boundarySeq);
          changes = merged.slice(0, cutIndex);
          hasMore = true;
        } else {
          // All items on this page share boundarySeq -> return every row at boundarySeq so the
          // cursor advances cleanly without dropping any co-sequenced entities.
          const notesTruncated =
            noteRows.length === fetchLimit &&
            noteRows[noteRows.length - 1]?.syncSeq === boundarySeq;
          const tasksTruncated =
            taskRows.length === fetchLimit &&
            taskRows[taskRows.length - 1]?.syncSeq === boundarySeq;
          const subtasksTruncated =
            subtaskRows.length === fetchLimit &&
            subtaskRows[subtaskRows.length - 1]?.syncSeq === boundarySeq;
          const eventsTruncated =
            eventRows.length === fetchLimit &&
            eventRows[eventRows.length - 1]?.syncSeq === boundarySeq;
          const inMindTruncated =
            inMindRows.length === fetchLimit &&
            inMindRows[inMindRows.length - 1]?.syncSeq === boundarySeq;

          if (
            !notesTruncated &&
            !tasksTruncated &&
            !subtasksTruncated &&
            !eventsTruncated &&
            !inMindTruncated
          ) {
            changes = merged.filter((item) => item.syncSeq === boundarySeq);
            hasMore = merged.some((item) => item.syncSeq > boundarySeq);
          } else {
            const [fullNotes, fullTasks, fullSubtasks, fullEvents, fullInMind] = await Promise.all([
              notesTruncated
                ? db
                    .select()
                    .from(notes)
                    .where(and(eq(notes.userId, userId), eq(notes.syncSeq, boundarySeq)))
                    .all()
                : Promise.resolve(null),
              tasksTruncated
                ? db
                    .select()
                    .from(tasks)
                    .where(and(eq(tasks.userId, userId), eq(tasks.syncSeq, boundarySeq)))
                    .all()
                : Promise.resolve(null),
              subtasksTruncated
                ? db
                    .select()
                    .from(subtasks)
                    .where(and(eq(subtasks.userId, userId), eq(subtasks.syncSeq, boundarySeq)))
                    .all()
                : Promise.resolve(null),
              eventsTruncated
                ? db
                    .select()
                    .from(calendarEvents)
                    .where(
                      and(
                        eq(calendarEvents.userId, userId),
                        eq(calendarEvents.syncSeq, boundarySeq),
                      ),
                    )
                    .all()
                : Promise.resolve(null),
              inMindTruncated
                ? db
                    .select()
                    .from(inMindItems)
                    .where(
                      and(eq(inMindItems.userId, userId), eq(inMindItems.syncSeq, boundarySeq)),
                    )
                    .all()
                : Promise.resolve(null),
            ]);

            const boundaryChanges: SyncPullChange[] = [];

            if (fullNotes !== null) {
              const fullActiveNoteIds = fullNotes
                .filter((row) => row.deletedAt === null)
                .map((row) => row.id);
              const fullNoteTagMap = await loadTagSlugsForNotes(userId, fullActiveNoteIds);
              for (const row of fullNotes) {
                boundaryChanges.push({
                  syncSeq: row.syncSeq,
                  entityType: 'note',
                  entityId: row.id,
                  op: row.deletedAt !== null ? 'delete' : 'upsert',
                  version: row.version,
                  data:
                    row.deletedAt !== null
                      ? null
                      : serializeNoteRow(row, fullNoteTagMap.get(row.id) ?? []),
                  updatedAt: row.updatedAt,
                  deletedAt: row.deletedAt,
                });
              }
            } else {
              for (const item of merged) {
                if (item.entityType === 'note' && item.syncSeq === boundarySeq) {
                  boundaryChanges.push(item);
                }
              }
            }

            if (fullTasks !== null) {
              for (const row of fullTasks) {
                boundaryChanges.push({
                  syncSeq: row.syncSeq,
                  entityType: 'task',
                  entityId: row.id,
                  op: row.deletedAt !== null ? 'delete' : 'upsert',
                  version: row.version,
                  data: row.deletedAt !== null ? null : serializeTaskRow(row),
                  updatedAt: row.updatedAt,
                  deletedAt: row.deletedAt,
                });
              }
            } else {
              for (const item of merged) {
                if (item.entityType === 'task' && item.syncSeq === boundarySeq) {
                  boundaryChanges.push(item);
                }
              }
            }

            if (fullSubtasks !== null) {
              for (const row of fullSubtasks) {
                boundaryChanges.push({
                  syncSeq: row.syncSeq,
                  entityType: 'subtask',
                  entityId: row.id,
                  op: row.deletedAt !== null ? 'delete' : 'upsert',
                  version: row.version,
                  data: row.deletedAt !== null ? null : serializeSubtaskRow(row),
                  updatedAt: row.updatedAt,
                  deletedAt: row.deletedAt,
                });
              }
            } else {
              for (const item of merged) {
                if (item.entityType === 'subtask' && item.syncSeq === boundarySeq) {
                  boundaryChanges.push(item);
                }
              }
            }

            if (fullEvents !== null) {
              for (const row of fullEvents) {
                boundaryChanges.push({
                  syncSeq: row.syncSeq,
                  entityType: 'calendar_event',
                  entityId: row.id,
                  op: row.deletedAt !== null ? 'delete' : 'upsert',
                  version: row.version,
                  data: row.deletedAt !== null ? null : serializeCalendarEventRow(row),
                  updatedAt: row.updatedAt,
                  deletedAt: row.deletedAt,
                });
              }
            } else {
              for (const item of merged) {
                if (item.entityType === 'calendar_event' && item.syncSeq === boundarySeq) {
                  boundaryChanges.push(item);
                }
              }
            }

            if (fullInMind !== null) {
              for (const row of fullInMind) {
                boundaryChanges.push({
                  syncSeq: row.syncSeq,
                  entityType: 'in_mind',
                  entityId: row.id,
                  op: row.deletedAt !== null ? 'delete' : 'upsert',
                  version: row.version,
                  data: row.deletedAt !== null ? null : serializeInMindRow(row),
                  updatedAt: row.updatedAt,
                  deletedAt: row.deletedAt,
                });
              }
            } else {
              for (const item of merged) {
                if (item.entityType === 'in_mind' && item.syncSeq === boundarySeq) {
                  boundaryChanges.push(item);
                }
              }
            }

            boundaryChanges.sort(compareSyncPullChanges);
            changes = boundaryChanges;

            hasMore = merged.some((item) => item.syncSeq > boundarySeq);
            if (!hasMore) {
              const moreChecks = await Promise.all([
                notesTruncated
                  ? db
                      .select({ id: notes.id })
                      .from(notes)
                      .where(and(eq(notes.userId, userId), gt(notes.syncSeq, boundarySeq)))
                      .limit(1)
                      .get()
                  : Promise.resolve(undefined),
                tasksTruncated
                  ? db
                      .select({ id: tasks.id })
                      .from(tasks)
                      .where(and(eq(tasks.userId, userId), gt(tasks.syncSeq, boundarySeq)))
                      .limit(1)
                      .get()
                  : Promise.resolve(undefined),
                subtasksTruncated
                  ? db
                      .select({ id: subtasks.id })
                      .from(subtasks)
                      .where(and(eq(subtasks.userId, userId), gt(subtasks.syncSeq, boundarySeq)))
                      .limit(1)
                      .get()
                  : Promise.resolve(undefined),
                eventsTruncated
                  ? db
                      .select({ id: calendarEvents.id })
                      .from(calendarEvents)
                      .where(
                        and(
                          eq(calendarEvents.userId, userId),
                          gt(calendarEvents.syncSeq, boundarySeq),
                        ),
                      )
                      .limit(1)
                      .get()
                  : Promise.resolve(undefined),
                inMindTruncated
                  ? db
                      .select({ id: inMindItems.id })
                      .from(inMindItems)
                      .where(
                        and(eq(inMindItems.userId, userId), gt(inMindItems.syncSeq, boundarySeq)),
                      )
                      .limit(1)
                      .get()
                  : Promise.resolve(undefined),
              ]);
              hasMore = moreChecks.some((row) => row !== undefined);
            }
          }
        }
      } else {
        changes = merged.slice(0, safeLimit);
        hasMore = true;
      }
    }

    const lastChange = changes[changes.length - 1];
    const nextCursor = lastChange !== undefined ? lastChange.syncSeq : safeCursor;

    return {
      cursor: safeCursor,
      nextCursor,
      hasMore,
      serverTime,
      changes,
    };
  }

  return {
    pushMutations,
    pullChanges,
    getCurrentSeq,
  };
}

export function resolveSyncHintEntityType(
  results: readonly SyncPushServiceItemResult[],
): SyncEntityType | undefined {
  let singleType: SyncEntityType | undefined;
  for (const item of results) {
    if (
      item.status !== 'applied' &&
      item.status !== 'conflict_resolved' &&
      item.status !== 'quota_blocked'
    ) {
      continue;
    }
    if (singleType === undefined) {
      singleType = item.entityType;
    } else if (singleType !== item.entityType) {
      return undefined;
    }
  }
  return singleType;
}
