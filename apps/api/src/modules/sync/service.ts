import {
  type ApiErrorCode,
  CalendarEventStatusSchema,
  CalendarProviderIdSchema,
  CalendarSyncStatusSchema,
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
  noteConflictCopies,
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
  syncStatus: CalendarSyncStatusSchema.optional(),
  providerId: CalendarProviderIdSchema.nullable().optional(),
  externalCalendarId: z.string().min(1).nullable().optional(),
  externalEventId: z.string().min(1).nullable().optional(),
  externalEtag: z.string().min(1).nullable().optional(),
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

  async function allocateSyncSeq(userId: string, nowIso: string): Promise<number> {
    const row = await d1
      .prepare(
        `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
         VALUES (?, 1, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           current_seq = user_sync_cursors.current_seq + 1,
           updated_at = excluded.updated_at
         RETURNING current_seq`,
      )
      .bind(userId, nowIso)
      .first<{ current_seq: number }>();

    if (row === null || typeof row.current_seq !== 'number') {
      throw new Error('Failed to allocate monotonic sync_seq');
    }
    return row.current_seq;
  }

  async function recordMutationLog(input: {
    userId: string;
    mutation: SyncMutation;
    clientId: string | null;
    status: SyncPushItemStatus;
    resultVersion: number | null;
    syncSeq: number;
    processedAt: string;
  }): Promise<void> {
    await db
      .insert(syncMutationsLog)
      .values({
        userId: input.userId,
        mutationId: input.mutation.mutationId,
        clientId: input.clientId,
        entityType: input.mutation.entityType,
        entityId: input.mutation.entityId,
        op: input.mutation.op,
        status: input.status,
        resultVersion: input.resultVersion,
        syncSeq: input.syncSeq,
        processedAt: input.processedAt,
      })
      .run();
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

  async function syncNoteTags(
    userId: string,
    noteId: string,
    rawTagSlugs: readonly string[],
    nowIso: string,
    clearExisting: boolean,
  ): Promise<void> {
    const normalizedSlugs = normalizeTagSlugs(rawTagSlugs);
    const statements: D1PreparedStatement[] = [];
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
    if (statements.length > 0) {
      await d1.batch(statements);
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
      const syncSeq = await allocateSyncSeq(userId, nowIso);
      const deletedAt = existing.deletedAt ?? nowIso;

      await db
        .update(notes)
        .set({
          deletedAt,
          updatedAt: nowIso,
          version: nextVersion,
          syncSeq,
        })
        .where(and(eq(notes.id, existing.id), eq(notes.userId, userId)))
        .run();

      await recordMutationLog({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: nextVersion,
        syncSeq,
        processedAt: nowIso,
      });

      return {
        mutationId: mutation.mutationId,
        entityType: 'note',
        entityId: existing.id,
        status: 'applied',
        serverVersion: nextVersion,
        syncSeq,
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

      const syncSeq = await allocateSyncSeq(userId, nowIso);
      const serverVersion = 1;

      await db
        .insert(notes)
        .values({
          id: mutation.entityId,
          userId,
          title: payload.title ?? null,
          body: payload.body ?? '',
          transcript: payload.transcript ?? null,
          summary: payload.summary ?? null,
          captureType: payload.captureType ?? 'text',
          aiEnabled,
          aiStatus,
          aiErrorCode,
          conflictCopyBody: payload.conflictCopyBody ?? null,
          pinned: payload.pinned ?? false,
          archived: payload.archived ?? false,
          version: serverVersion,
          syncSeq,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        })
        .run();

      if (payload.tagSlugs !== undefined && payload.tagSlugs.length > 0) {
        await syncNoteTags(userId, mutation.entityId, payload.tagSlugs, nowIso, false);
      }

      await recordMutationLog({
        userId,
        mutation,
        clientId,
        status: itemStatus,
        resultVersion: serverVersion,
        syncSeq,
        processedAt: nowIso,
      });

      if (itemStatus === 'quota_blocked') {
        return {
          mutationId: mutation.mutationId,
          entityType: 'note',
          entityId: mutation.entityId,
          status: 'quota_blocked',
          serverVersion,
          syncSeq,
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
        syncSeq,
      };
    }

    // Guard against stale upserts silently resurrecting remotely deleted notes.
    if (existing.deletedAt !== null) {
      const hasStaleVersion =
        mutation.baseVersion !== undefined && mutation.baseVersion < existing.version;
      const deletedAtMs = Date.parse(existing.deletedAt);
      const clientUpdatedAtMs = Date.parse(mutation.clientUpdatedAt);
      const isOlderThanDeletedAt =
        Number.isFinite(deletedAtMs) &&
        Number.isFinite(clientUpdatedAtMs) &&
        clientUpdatedAtMs < deletedAtMs;

      if (hasStaleVersion || isOlderThanDeletedAt) {
        await recordMutationLog({
          userId,
          mutation,
          clientId,
          status: 'conflict_resolved',
          resultVersion: existing.version,
          syncSeq: existing.syncSeq,
          processedAt: nowIso,
        });

        return {
          mutationId: mutation.mutationId,
          entityType: 'note',
          entityId: existing.id,
          status: 'conflict_resolved',
          serverVersion: existing.version,
          syncSeq: existing.syncSeq,
        };
      }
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
    const syncSeq = await allocateSyncSeq(userId, nowIso);
    let conflictCopyId: string | undefined;

    if (hasBodyConflict && mutation.baseVersion !== undefined) {
      conflictCopyId = generateId();
      await db
        .insert(noteConflictCopies)
        .values({
          id: conflictCopyId,
          noteId: existing.id,
          userId,
          baseVersion: mutation.baseVersion,
          serverVersion: nextVersion,
          title: existing.title,
          body: existing.body,
          clientUpdatedAt: mutation.clientUpdatedAt,
          createdAt: nowIso,
        })
        .run();
    }

    const nextConflictCopyBody = hasBodyConflict
      ? existing.body
      : payload.conflictCopyBody !== undefined
        ? payload.conflictCopyBody
        : existing.conflictCopyBody;

    await db
      .update(notes)
      .set({
        title: payload.title !== undefined ? payload.title : existing.title,
        body: payload.body !== undefined ? payload.body : existing.body,
        transcript: payload.transcript !== undefined ? payload.transcript : existing.transcript,
        summary: payload.summary !== undefined ? payload.summary : existing.summary,
        captureType: payload.captureType ?? existing.captureType,
        aiEnabled: nextAiEnabled,
        aiStatus: nextAiStatus,
        aiErrorCode: nextAiErrorCode,
        conflictCopyBody: nextConflictCopyBody,
        pinned: payload.pinned ?? existing.pinned,
        archived: payload.archived ?? existing.archived,
        version: nextVersion,
        syncSeq,
        updatedAt: nowIso,
        deletedAt: null,
      })
      .where(and(eq(notes.id, existing.id), eq(notes.userId, userId)))
      .run();

    if (payload.tagSlugs !== undefined) {
      await syncNoteTags(userId, existing.id, payload.tagSlugs, nowIso, true);
    }

    const itemStatus: SyncPushItemStatus = hasBodyConflict
      ? 'conflict_resolved'
      : isQuotaBlocked
        ? 'quota_blocked'
        : 'applied';

    await recordMutationLog({
      userId,
      mutation,
      clientId,
      status: itemStatus,
      resultVersion: nextVersion,
      syncSeq,
      processedAt: nowIso,
    });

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
      const syncSeq = await allocateSyncSeq(userId, nowIso);
      const deletedAt = existing.deletedAt ?? nowIso;

      await db
        .update(tasks)
        .set({
          deletedAt,
          updatedAt: nowIso,
          version: nextVersion,
          syncSeq,
        })
        .where(and(eq(tasks.id, existing.id), eq(tasks.userId, userId)))
        .run();

      await recordMutationLog({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: nextVersion,
        syncSeq,
        processedAt: nowIso,
      });

      return {
        mutationId: mutation.mutationId,
        entityType: 'task',
        entityId: existing.id,
        status: 'applied',
        serverVersion: nextVersion,
        syncSeq,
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
      const syncSeq = await allocateSyncSeq(userId, nowIso);
      const serverVersion = 1;

      await db
        .insert(tasks)
        .values({
          id: mutation.entityId,
          userId,
          title: payload.title,
          description: payload.description ?? null,
          status,
          priority: payload.priority ?? 'medium',
          dueAt: payload.dueAt ?? null,
          scheduledStartAt: payload.scheduledStartAt ?? null,
          scheduledEndAt: payload.scheduledEndAt ?? null,
          estimatedMinutes: payload.estimatedMinutes ?? null,
          sourceNoteId: payload.sourceNoteId ?? null,
          sourceQuote: payload.sourceQuote ?? null,
          embeddedNote: payload.embeddedNote ?? null,
          sortOrder: payload.sortOrder ?? 0,
          completedAt,
          version: serverVersion,
          syncSeq,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        })
        .run();

      await recordMutationLog({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        syncSeq,
        processedAt: nowIso,
      });

      return {
        mutationId: mutation.mutationId,
        entityType: 'task',
        entityId: mutation.entityId,
        status: 'applied',
        serverVersion,
        syncSeq,
      };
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
    const syncSeq = await allocateSyncSeq(userId, nowIso);

    await db
      .update(tasks)
      .set({
        title: payload.title ?? existing.title,
        description: payload.description !== undefined ? payload.description : existing.description,
        status: nextStatus,
        priority: payload.priority ?? existing.priority,
        dueAt: payload.dueAt !== undefined ? payload.dueAt : existing.dueAt,
        scheduledStartAt:
          payload.scheduledStartAt !== undefined
            ? payload.scheduledStartAt
            : existing.scheduledStartAt,
        scheduledEndAt:
          payload.scheduledEndAt !== undefined ? payload.scheduledEndAt : existing.scheduledEndAt,
        estimatedMinutes:
          payload.estimatedMinutes !== undefined
            ? payload.estimatedMinutes
            : existing.estimatedMinutes,
        sourceNoteId:
          payload.sourceNoteId !== undefined ? payload.sourceNoteId : existing.sourceNoteId,
        sourceQuote: payload.sourceQuote !== undefined ? payload.sourceQuote : existing.sourceQuote,
        embeddedNote:
          payload.embeddedNote !== undefined ? payload.embeddedNote : existing.embeddedNote,
        sortOrder: payload.sortOrder ?? existing.sortOrder,
        completedAt: nextCompletedAt,
        version: nextVersion,
        syncSeq,
        updatedAt: nowIso,
        deletedAt: null,
      })
      .where(and(eq(tasks.id, existing.id), eq(tasks.userId, userId)))
      .run();

    await recordMutationLog({
      userId,
      mutation,
      clientId,
      status: 'applied',
      resultVersion: nextVersion,
      syncSeq,
      processedAt: nowIso,
    });

    return {
      mutationId: mutation.mutationId,
      entityType: 'task',
      entityId: existing.id,
      status: 'applied',
      serverVersion: nextVersion,
      syncSeq,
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
      const syncSeq = await allocateSyncSeq(userId, nowIso);
      const deletedAt = existing.deletedAt ?? nowIso;

      await db
        .update(subtasks)
        .set({
          deletedAt,
          updatedAt: nowIso,
          version: nextVersion,
          syncSeq,
        })
        .where(and(eq(subtasks.id, existing.id), eq(subtasks.userId, userId)))
        .run();

      await recordMutationLog({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: nextVersion,
        syncSeq,
        processedAt: nowIso,
      });

      return {
        mutationId: mutation.mutationId,
        entityType: 'subtask',
        entityId: existing.id,
        status: 'applied',
        serverVersion: nextVersion,
        syncSeq,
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

      const syncSeq = await allocateSyncSeq(userId, nowIso);
      const serverVersion = 1;

      await db
        .insert(subtasks)
        .values({
          id: mutation.entityId,
          taskId: targetTaskId,
          userId,
          title: payload.title,
          completed: payload.completed ?? false,
          sortOrder: payload.sortOrder ?? 0,
          version: serverVersion,
          syncSeq,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        })
        .run();

      await recordMutationLog({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        syncSeq,
        processedAt: nowIso,
      });

      return {
        mutationId: mutation.mutationId,
        entityType: 'subtask',
        entityId: mutation.entityId,
        status: 'applied',
        serverVersion,
        syncSeq,
      };
    }

    const nextVersion = existing.version + 1;
    const syncSeq = await allocateSyncSeq(userId, nowIso);

    await db
      .update(subtasks)
      .set({
        taskId: targetTaskId,
        title: payload.title ?? existing.title,
        completed: payload.completed ?? existing.completed,
        sortOrder: payload.sortOrder ?? existing.sortOrder,
        version: nextVersion,
        syncSeq,
        updatedAt: nowIso,
        deletedAt: null,
      })
      .where(and(eq(subtasks.id, existing.id), eq(subtasks.userId, userId)))
      .run();

    await recordMutationLog({
      userId,
      mutation,
      clientId,
      status: 'applied',
      resultVersion: nextVersion,
      syncSeq,
      processedAt: nowIso,
    });

    return {
      mutationId: mutation.mutationId,
      entityType: 'subtask',
      entityId: existing.id,
      status: 'applied',
      serverVersion: nextVersion,
      syncSeq,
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
      const syncSeq = await allocateSyncSeq(userId, nowIso);
      const deletedAt = existing.deletedAt ?? nowIso;

      await db
        .update(calendarEvents)
        .set({
          deletedAt,
          updatedAt: nowIso,
          version: nextVersion,
          syncSeq,
        })
        .where(and(eq(calendarEvents.id, existing.id), eq(calendarEvents.userId, userId)))
        .run();

      await recordMutationLog({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: nextVersion,
        syncSeq,
        processedAt: nowIso,
      });

      return {
        mutationId: mutation.mutationId,
        entityType: 'calendar_event',
        entityId: existing.id,
        status: 'applied',
        serverVersion: nextVersion,
        syncSeq,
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

      const syncSeq = await allocateSyncSeq(userId, nowIso);
      const serverVersion = 1;

      await db
        .insert(calendarEvents)
        .values({
          id: mutation.entityId,
          userId,
          connectionId: payload.connectionId ?? null,
          title: payload.title,
          description: payload.description ?? null,
          startAt: payload.startAt,
          endAt: payload.endAt,
          allDay: payload.allDay ?? false,
          timezone: payload.timezone ?? 'UTC',
          location: payload.location ?? null,
          status: payload.status ?? 'confirmed',
          syncStatus: payload.syncStatus ?? 'local_only',
          providerId: payload.providerId ?? null,
          externalCalendarId: payload.externalCalendarId ?? null,
          externalEventId: payload.externalEventId ?? null,
          externalEtag: payload.externalEtag ?? null,
          recurrenceRule: payload.recurrenceRule ?? null,
          sourceNoteId: payload.sourceNoteId ?? null,
          sourceQuote: payload.sourceQuote ?? null,
          reminderMinutesBefore: payload.reminderMinutesBefore ?? null,
          version: serverVersion,
          syncSeq,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        })
        .run();

      await recordMutationLog({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        syncSeq,
        processedAt: nowIso,
      });

      return {
        mutationId: mutation.mutationId,
        entityType: 'calendar_event',
        entityId: mutation.entityId,
        status: 'applied',
        serverVersion,
        syncSeq,
      };
    }

    const nextVersion = existing.version + 1;
    const syncSeq = await allocateSyncSeq(userId, nowIso);

    await db
      .update(calendarEvents)
      .set({
        connectionId:
          payload.connectionId !== undefined ? payload.connectionId : existing.connectionId,
        title: payload.title ?? existing.title,
        description: payload.description !== undefined ? payload.description : existing.description,
        startAt: payload.startAt ?? existing.startAt,
        endAt: payload.endAt ?? existing.endAt,
        allDay: payload.allDay ?? existing.allDay,
        timezone: payload.timezone ?? existing.timezone,
        location: payload.location !== undefined ? payload.location : existing.location,
        status: payload.status ?? existing.status,
        syncStatus: payload.syncStatus ?? existing.syncStatus,
        providerId: payload.providerId !== undefined ? payload.providerId : existing.providerId,
        externalCalendarId:
          payload.externalCalendarId !== undefined
            ? payload.externalCalendarId
            : existing.externalCalendarId,
        externalEventId:
          payload.externalEventId !== undefined
            ? payload.externalEventId
            : existing.externalEventId,
        externalEtag:
          payload.externalEtag !== undefined ? payload.externalEtag : existing.externalEtag,
        recurrenceRule:
          payload.recurrenceRule !== undefined ? payload.recurrenceRule : existing.recurrenceRule,
        sourceNoteId:
          payload.sourceNoteId !== undefined ? payload.sourceNoteId : existing.sourceNoteId,
        sourceQuote: payload.sourceQuote !== undefined ? payload.sourceQuote : existing.sourceQuote,
        reminderMinutesBefore:
          payload.reminderMinutesBefore !== undefined
            ? payload.reminderMinutesBefore
            : existing.reminderMinutesBefore,
        version: nextVersion,
        syncSeq,
        updatedAt: nowIso,
        deletedAt: null,
      })
      .where(and(eq(calendarEvents.id, existing.id), eq(calendarEvents.userId, userId)))
      .run();

    await recordMutationLog({
      userId,
      mutation,
      clientId,
      status: 'applied',
      resultVersion: nextVersion,
      syncSeq,
      processedAt: nowIso,
    });

    return {
      mutationId: mutation.mutationId,
      entityType: 'calendar_event',
      entityId: existing.id,
      status: 'applied',
      serverVersion: nextVersion,
      syncSeq,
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
      const syncSeq = await allocateSyncSeq(userId, nowIso);
      const deletedAt = existing.deletedAt ?? nowIso;

      await db
        .update(inMindItems)
        .set({
          deletedAt,
          updatedAt: nowIso,
          version: nextVersion,
          syncSeq,
        })
        .where(and(eq(inMindItems.id, existing.id), eq(inMindItems.userId, userId)))
        .run();

      await recordMutationLog({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: nextVersion,
        syncSeq,
        processedAt: nowIso,
      });

      return {
        mutationId: mutation.mutationId,
        entityType: 'in_mind',
        entityId: existing.id,
        status: 'applied',
        serverVersion: nextVersion,
        syncSeq,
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

      const syncSeq = await allocateSyncSeq(userId, nowIso);
      const serverVersion = 1;

      await db
        .insert(inMindItems)
        .values({
          id: mutation.entityId,
          userId,
          title: payload.title,
          context: payload.context ?? null,
          status: payload.status ?? 'active',
          nudgeIntervalDays: payload.nudgeIntervalDays ?? 3,
          nextNudgeAt: payload.nextNudgeAt ?? null,
          nudgeCount: payload.nudgeCount ?? 0,
          ignoredNudgeCount: payload.ignoredNudgeCount ?? 0,
          sourceNoteId: payload.sourceNoteId ?? null,
          sourceQuote: payload.sourceQuote ?? null,
          version: serverVersion,
          syncSeq,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        })
        .run();

      await recordMutationLog({
        userId,
        mutation,
        clientId,
        status: 'applied',
        resultVersion: serverVersion,
        syncSeq,
        processedAt: nowIso,
      });

      return {
        mutationId: mutation.mutationId,
        entityType: 'in_mind',
        entityId: mutation.entityId,
        status: 'applied',
        serverVersion,
        syncSeq,
      };
    }

    const nextVersion = existing.version + 1;
    const syncSeq = await allocateSyncSeq(userId, nowIso);

    await db
      .update(inMindItems)
      .set({
        title: payload.title ?? existing.title,
        context: payload.context !== undefined ? payload.context : existing.context,
        status: payload.status ?? existing.status,
        nudgeIntervalDays: payload.nudgeIntervalDays ?? existing.nudgeIntervalDays,
        nextNudgeAt: payload.nextNudgeAt !== undefined ? payload.nextNudgeAt : existing.nextNudgeAt,
        nudgeCount: payload.nudgeCount ?? existing.nudgeCount,
        ignoredNudgeCount: payload.ignoredNudgeCount ?? existing.ignoredNudgeCount,
        sourceNoteId:
          payload.sourceNoteId !== undefined ? payload.sourceNoteId : existing.sourceNoteId,
        sourceQuote: payload.sourceQuote !== undefined ? payload.sourceQuote : existing.sourceQuote,
        version: nextVersion,
        syncSeq,
        updatedAt: nowIso,
        deletedAt: null,
      })
      .where(and(eq(inMindItems.id, existing.id), eq(inMindItems.userId, userId)))
      .run();

    await recordMutationLog({
      userId,
      mutation,
      clientId,
      status: 'applied',
      resultVersion: nextVersion,
      syncSeq,
      processedAt: nowIso,
    });

    return {
      mutationId: mutation.mutationId,
      entityType: 'in_mind',
      entityId: existing.id,
      status: 'applied',
      serverVersion: nextVersion,
      syncSeq,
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
      const existingLog = await db
        .select({
          resultVersion: syncMutationsLog.resultVersion,
          syncSeq: syncMutationsLog.syncSeq,
        })
        .from(syncMutationsLog)
        .where(
          and(
            eq(syncMutationsLog.userId, userId),
            eq(syncMutationsLog.mutationId, mutation.mutationId),
          ),
        )
        .get();

      if (existingLog !== undefined) {
        if (existingLog.syncSeq > highestSeq) {
          highestSeq = existingLog.syncSeq;
        }
        results.push({
          mutationId: mutation.mutationId,
          entityType: mutation.entityType,
          entityId: mutation.entityId,
          status: 'duplicate',
          ...(existingLog.resultVersion !== null
            ? { serverVersion: existingLog.resultVersion }
            : {}),
          syncSeq: existingLog.syncSeq,
        });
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

    merged.sort((a, b) => {
      if (a.syncSeq !== b.syncSeq) {
        return a.syncSeq - b.syncSeq;
      }
      const entityCmp = a.entityType.localeCompare(b.entityType);
      if (entityCmp !== 0) {
        return entityCmp;
      }
      return a.entityId.localeCompare(b.entityId);
    });

    const hasMore = merged.length > safeLimit;
    const changes = hasMore ? merged.slice(0, safeLimit) : merged;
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
