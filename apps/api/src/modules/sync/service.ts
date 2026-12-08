import {
  type ApiErrorCode,
  CalendarEventStatusSchema,
  IdSchema,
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
import { chunkArray } from '../../lib/d1-utils';

const DEFAULT_PULL_LIMIT = 100;
const MIN_PULL_LIMIT = 1;
const MAX_PULL_LIMIT = 200;

export interface SyncServiceOptions {
  now?: () => Date;
  generateId?: () => string;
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

export function createSyncService(d1: D1Database, options: SyncServiceOptions = {}): SyncService {
  const db = createDb(d1);
  const nowFn = options.now ?? (() => new Date());
  const generateId = options.generateId ?? (() => crypto.randomUUID());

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
    };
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
              `UPDATE notes
               SET deleted_at = ?,
                   updated_at = ?,
                   version = ?,
                   sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
               WHERE id = ? AND user_id = ?`,
            )
            .bind(deletedAt, nowIso, nextVersion, userId, existing.id, userId),
        ],
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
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
              `UPDATE tasks
               SET deleted_at = ?,
                   updated_at = ?,
                   version = ?,
                   sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
               WHERE id = ? AND user_id = ?`,
            )
            .bind(deletedAt, nowIso, nextVersion, userId, existing.id, userId),
        ],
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
      const completedAt =
        payload.completedAt !== undefined ? payload.completedAt : status === 'done' ? nowIso : null;
      const serverVersion = 1;

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        nowIso,
        entityStatements: [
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
              payload.description ?? null,
              status,
              payload.priority ?? 'medium',
              payload.dueAt ?? null,
              payload.scheduledStartAt ?? null,
              payload.scheduledEndAt ?? null,
              payload.estimatedMinutes ?? null,
              payload.sourceNoteId ?? null,
              payload.sourceQuote ?? null,
              payload.embeddedNote ?? null,
              payload.sortOrder ?? 0,
              completedAt,
              serverVersion,
              userId,
              nowIso,
              nowIso,
            ),
        ],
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
        nowIso,
      });
    }

    const nextStatus = payload.status ?? existing.status;
    let nextCompletedAt = existing.completedAt;
    if (payload.completedAt !== undefined) {
      nextCompletedAt = payload.completedAt;
    } else if (nextStatus === 'done' && existing.completedAt === null) {
      nextCompletedAt = nowIso;
    } else if (nextStatus !== 'done' && payload.status !== undefined) {
      nextCompletedAt = null;
    }

    const nextVersion = existing.version + 1;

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
            payload.title ?? existing.title,
            payload.description !== undefined ? payload.description : existing.description,
            nextStatus,
            payload.priority ?? existing.priority,
            payload.dueAt !== undefined ? payload.dueAt : existing.dueAt,
            payload.scheduledStartAt !== undefined
              ? payload.scheduledStartAt
              : existing.scheduledStartAt,
            payload.scheduledEndAt !== undefined ? payload.scheduledEndAt : existing.scheduledEndAt,
            payload.estimatedMinutes !== undefined
              ? payload.estimatedMinutes
              : existing.estimatedMinutes,
            payload.sourceNoteId !== undefined ? payload.sourceNoteId : existing.sourceNoteId,
            payload.sourceQuote !== undefined ? payload.sourceQuote : existing.sourceQuote,
            payload.embeddedNote !== undefined ? payload.embeddedNote : existing.embeddedNote,
            payload.sortOrder ?? existing.sortOrder,
            nextCompletedAt,
            nextVersion,
            userId,
            nowIso,
            existing.id,
            userId,
          ),
      ],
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
              `UPDATE subtasks
               SET deleted_at = ?,
                   updated_at = ?,
                   version = ?,
                   sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
               WHERE id = ? AND user_id = ?`,
            )
            .bind(deletedAt, nowIso, nextVersion, userId, existing.id, userId),
        ],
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
      .select({ id: tasks.id, userId: tasks.userId })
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

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        nowIso,
        entityStatements: [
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
        ],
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
        nowIso,
      });
    }

    const nextVersion = existing.version + 1;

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
            payload.title ?? existing.title,
            (payload.completed ?? existing.completed) ? 1 : 0,
            payload.sortOrder ?? existing.sortOrder,
            nextVersion,
            userId,
            nowIso,
            existing.id,
            userId,
          ),
      ],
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
              `UPDATE calendar_events
               SET deleted_at = ?,
                   updated_at = ?,
                   version = ?,
                   sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
               WHERE id = ? AND user_id = ?`,
            )
            .bind(deletedAt, nowIso, nextVersion, userId, existing.id, userId),
        ],
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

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

      if (Date.parse(payload.endAt) <= Date.parse(payload.startAt)) {
        return makeRejectedResult(
          mutation,
          'VALIDATION_ERROR',
          'endAt must be strictly after startAt',
        );
      }

      const serverVersion = 1;

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        nowIso,
        entityStatements: [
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
              payload.description ?? null,
              payload.startAt,
              payload.endAt,
              payload.allDay ? 1 : 0,
              payload.timezone ?? 'UTC',
              payload.location ?? null,
              payload.status ?? 'confirmed',
              payload.recurrenceRule ?? null,
              payload.sourceNoteId ?? null,
              payload.sourceQuote ?? null,
              payload.reminderMinutesBefore ?? null,
              serverVersion,
              userId,
              nowIso,
              nowIso,
            ),
        ],
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
      }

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
        nowIso,
      });
    }

    const nextStartAt = payload.startAt ?? existing.startAt;
    const nextEndAt = payload.endAt ?? existing.endAt;
    if (Date.parse(nextEndAt) <= Date.parse(nextStartAt)) {
      return makeRejectedResult(
        mutation,
        'VALIDATION_ERROR',
        'endAt must be strictly after startAt',
      );
    }

    const nextVersion = existing.version + 1;

    // Server-managed Google Calendar sync columns (sync_status, provider_id, external_calendar_id,
    // external_event_id, external_etag) are intentionally excluded from client sync upserts.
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
            payload.title ?? existing.title,
            payload.description !== undefined ? payload.description : existing.description,
            nextStartAt,
            nextEndAt,
            (payload.allDay ?? existing.allDay) ? 1 : 0,
            payload.timezone ?? existing.timezone,
            payload.location !== undefined ? payload.location : existing.location,
            payload.status ?? existing.status,
            payload.recurrenceRule !== undefined ? payload.recurrenceRule : existing.recurrenceRule,
            payload.sourceNoteId !== undefined ? payload.sourceNoteId : existing.sourceNoteId,
            payload.sourceQuote !== undefined ? payload.sourceQuote : existing.sourceQuote,
            payload.reminderMinutesBefore !== undefined
              ? payload.reminderMinutesBefore
              : existing.reminderMinutesBefore,
            nextVersion,
            userId,
            nowIso,
            existing.id,
            userId,
          ),
      ],
    });
    if (batchOutcome.duplicate) {
      return batchOutcome.result;
    }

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

      const batchOutcome = await executeAtomicMutationBatch({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        nowIso,
        entityStatements: [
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
              payload.context ?? null,
              payload.status ?? 'active',
              payload.nudgeIntervalDays ?? 3,
              payload.nextNudgeAt ?? null,
              payload.nudgeCount ?? 0,
              payload.ignoredNudgeCount ?? 0,
              payload.sourceNoteId ?? null,
              payload.sourceQuote ?? null,
              serverVersion,
              userId,
              nowIso,
              nowIso,
            ),
        ],
      });
      if (batchOutcome.duplicate) {
        return batchOutcome.result;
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
        nowIso,
      });
    }

    const nextVersion = existing.version + 1;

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
            payload.title ?? existing.title,
            payload.context !== undefined ? payload.context : existing.context,
            payload.status ?? existing.status,
            payload.nudgeIntervalDays ?? existing.nudgeIntervalDays,
            payload.nextNudgeAt !== undefined ? payload.nextNudgeAt : existing.nextNudgeAt,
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
          itemResult = await handleCalendarEventMutation(userId, clientId, mutation, nowIso);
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
