import {
  type AccountDeleteResult,
  AccountDeleteResultSchema,
  type AccountExportBundle,
  AccountExportBundleSchema,
  type ApiErrorCode,
  type CalendarEvent,
  type CreditSummary,
  type InMindItem,
  type Note,
  type NoteAttachment,
  type Subtask,
  type Tag,
  type Task,
} from '@cedar/domain';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { createDb } from '../../db/client';
import {
  calendarConnections,
  calendarEvents,
  creditBalances,
  inMindItems,
  noteAttachments,
  noteTags,
  notes,
  subtasks,
  tags,
  tasks,
  user as userTable,
} from '../../db/schema';
import type { AppEnv } from '../../env';
import { createCreditsService } from '../credits';

const R2_DELETE_BATCH_SIZE = 1000;

export class AccountError extends Error {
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
    this.name = 'AccountError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export type AccountServiceEnv = Pick<AppEnv, 'DB'> &
  Partial<Pick<AppEnv, 'MEDIA_BUCKET' | 'USER_HUB'>>;

export interface ExportAccountDataOptions {
  now?: () => Date;
}

export type RevokeCalendarTokenFn = (
  accessTokenEncrypted: string,
  refreshTokenEncrypted: string | null,
) => Promise<void>;

export interface DeleteAccountCascadeOptions {
  revokeCalendarToken?: RevokeCalendarTokenFn;
  now?: () => Date;
}

function toIsoDateTime(value: Date | number | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new AccountError('INTERNAL_ERROR', 500, 'Invalid account timestamp');
  }
  return date.toISOString();
}

function isSafeUserPrefixSegment(userId: string): boolean {
  return (
    userId.length > 0 &&
    !userId.includes('/') &&
    !userId.includes('\\') &&
    !userId.includes('..') &&
    !userId.includes('\0')
  );
}

function mapAttachmentRow(row: typeof noteAttachments.$inferSelect): NoteAttachment {
  return {
    id: row.id,
    noteId: row.noteId,
    userId: row.userId,
    kind: row.kind,
    mimeType: row.mimeType,
    fileName: row.fileName,
    sizeBytes: row.sizeBytes,
    r2Key: row.r2Key,
    uploadStatus: row.uploadStatus,
    durationSeconds: row.durationSeconds,
    widthPx: row.widthPx,
    heightPx: row.heightPx,
    pageCount: row.pageCount,
    extractedText: row.extractedText,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapNoteRow(
  row: typeof notes.$inferSelect,
  tagSlugs: string[],
  attachments: NoteAttachment[],
): Note {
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
    tagSlugs,
    attachments,
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function mapSubtaskRow(row: typeof subtasks.$inferSelect): Subtask {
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

function mapTaskRow(row: typeof tasks.$inferSelect, nestedSubtasks: Subtask[]): Task {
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
    subtasks: nestedSubtasks,
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function mapCalendarEventRow(row: typeof calendarEvents.$inferSelect): CalendarEvent {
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

function mapInMindRow(row: typeof inMindItems.$inferSelect): InMindItem {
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

async function collectR2KeysByPrefix(
  bucket: R2Bucket,
  prefix: string,
  target: Set<string>,
): Promise<void> {
  let cursor: string | undefined;
  const seenCursors = new Set<string>();

  while (true) {
    const listOptions: R2ListOptions = cursor !== undefined ? { prefix, cursor } : { prefix };
    const page = await bucket.list(listOptions);
    for (const obj of page.objects) {
      if (obj.key.startsWith(prefix)) {
        target.add(obj.key);
      }
    }
    if (!page.truncated || !page.cursor || seenCursors.has(page.cursor)) {
      break;
    }
    seenCursors.add(page.cursor);
    cursor = page.cursor;
  }
}

async function cancelUserHubAlarmsBestEffort(
  userHub: AppEnv['USER_HUB'] | undefined,
  userId: string,
): Promise<void> {
  if (!userHub) {
    return;
  }
  try {
    const stub: object =
      typeof userHub.getByName === 'function'
        ? userHub.getByName(userId)
        : userHub.get(userHub.idFromName(userId));
    const cancelMethod: unknown = Reflect.get(stub, 'cancelAllAlarms');
    if (typeof cancelMethod === 'function') {
      await Promise.resolve(Reflect.apply(cancelMethod, stub, []));
    }
    const closeSocketsMethod: unknown = Reflect.get(stub, 'closeWebSockets');
    if (typeof closeSocketsMethod === 'function') {
      await Promise.resolve(Reflect.apply(closeSocketsMethod, stub, ['Account deleted', 4401]));
    }
  } catch {
    // Best-effort alarm & socket teardown: never block cascade account deletion if DO is unreachable.
  }
}

/**
 * Builds a complete, schema-validated GDPR data portability bundle strictly scoped to `userId`.
 * Never queries or exposes password hashes, session tokens, OAuth secrets, or push keys.
 */
export async function exportAccountData(
  env: AccountServiceEnv,
  userId: string,
  options: ExportAccountDataOptions = {},
): Promise<AccountExportBundle> {
  const db = createDb(env.DB);
  const nowDate = (options.now ?? (() => new Date()))();

  const [userRow] = await db
    .select({
      id: userTable.id,
      email: userTable.email,
      name: userTable.name,
      locale: userTable.locale,
      timezone: userTable.timezone,
      createdAt: userTable.createdAt,
    })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .limit(1);

  if (!userRow) {
    throw new AccountError('NOT_FOUND', 404, 'Account not found');
  }

  const [
    noteRows,
    attachmentRows,
    noteTagRows,
    taskRows,
    subtaskRows,
    eventRows,
    inMindRows,
    tagRows,
    existingBalanceRows,
  ] = await Promise.all([
    db
      .select()
      .from(notes)
      .where(and(eq(notes.userId, userId), isNull(notes.deletedAt)))
      .orderBy(asc(notes.createdAt), asc(notes.id)),
    db
      .select()
      .from(noteAttachments)
      .where(and(eq(noteAttachments.userId, userId), isNull(noteAttachments.deletedAt)))
      .orderBy(asc(noteAttachments.createdAt), asc(noteAttachments.id)),
    db
      .select({
        noteId: noteTags.noteId,
        tagId: noteTags.tagId,
        slug: tags.slug,
      })
      .from(noteTags)
      .innerJoin(tags, eq(noteTags.tagId, tags.id))
      .where(and(eq(noteTags.userId, userId), eq(tags.userId, userId), isNull(tags.deletedAt)))
      .orderBy(asc(tags.slug), asc(noteTags.noteId)),
    db
      .select()
      .from(tasks)
      .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .orderBy(asc(tasks.sortOrder), asc(tasks.createdAt), asc(tasks.id)),
    db
      .select()
      .from(subtasks)
      .where(and(eq(subtasks.userId, userId), isNull(subtasks.deletedAt)))
      .orderBy(asc(subtasks.sortOrder), asc(subtasks.createdAt), asc(subtasks.id)),
    db
      .select()
      .from(calendarEvents)
      .where(and(eq(calendarEvents.userId, userId), isNull(calendarEvents.deletedAt)))
      .orderBy(asc(calendarEvents.startAt), asc(calendarEvents.id)),
    db
      .select()
      .from(inMindItems)
      .where(and(eq(inMindItems.userId, userId), isNull(inMindItems.deletedAt)))
      .orderBy(asc(inMindItems.createdAt), asc(inMindItems.id)),
    db
      .select()
      .from(tags)
      .where(and(eq(tags.userId, userId), isNull(tags.deletedAt)))
      .orderBy(asc(tags.slug), asc(tags.id)),
    db
      .select({ periodYm: creditBalances.periodYm })
      .from(creditBalances)
      .where(eq(creditBalances.userId, userId))
      .limit(1),
  ]);

  const activeNoteIds = new Set(noteRows.map((row) => row.id));

  const attachmentsByNoteId = new Map<string, NoteAttachment[]>();
  for (const attachmentRow of attachmentRows) {
    if (!activeNoteIds.has(attachmentRow.noteId)) {
      continue;
    }
    const list = attachmentsByNoteId.get(attachmentRow.noteId) ?? [];
    list.push(mapAttachmentRow(attachmentRow));
    attachmentsByNoteId.set(attachmentRow.noteId, list);
  }

  const tagSlugsByNoteId = new Map<string, string[]>();
  const tagUsageCounts = new Map<string, number>();
  for (const row of noteTagRows) {
    if (!activeNoteIds.has(row.noteId)) {
      continue;
    }
    const slugs = tagSlugsByNoteId.get(row.noteId) ?? [];
    if (!slugs.includes(row.slug)) {
      slugs.push(row.slug);
      tagSlugsByNoteId.set(row.noteId, slugs);
    }
    tagUsageCounts.set(row.tagId, (tagUsageCounts.get(row.tagId) ?? 0) + 1);
  }

  const subtasksByTaskId = new Map<string, Subtask[]>();
  for (const subtaskRow of subtaskRows) {
    const list = subtasksByTaskId.get(subtaskRow.taskId) ?? [];
    list.push(mapSubtaskRow(subtaskRow));
    subtasksByTaskId.set(subtaskRow.taskId, list);
  }

  let credits: CreditSummary | null = null;
  if (existingBalanceRows.length > 0) {
    const creditsService = createCreditsService(env.DB);
    credits = await creditsService.getCreditSummary(userId, nowDate);
  }

  const exportedNotes: Note[] = noteRows.map((row) =>
    mapNoteRow(row, tagSlugsByNoteId.get(row.id) ?? [], attachmentsByNoteId.get(row.id) ?? []),
  );

  const exportedTasks: Task[] = taskRows.map((row) =>
    mapTaskRow(row, subtasksByTaskId.get(row.id) ?? []),
  );

  const exportedEvents: CalendarEvent[] = eventRows.map(mapCalendarEventRow);
  const exportedInMind: InMindItem[] = inMindRows.map(mapInMindRow);
  const exportedTags: Tag[] = tagRows.map((row) => ({
    id: row.id,
    userId: row.userId,
    name: row.name,
    slug: row.slug,
    usageCount: tagUsageCounts.get(row.id) ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));

  return AccountExportBundleSchema.parse({
    exportedAt: nowDate.toISOString(),
    schemaVersion: 1,
    user: {
      id: userRow.id,
      email: userRow.email,
      name: userRow.name,
      locale: userRow.locale,
      timezone: userRow.timezone,
      createdAt: toIsoDateTime(userRow.createdAt),
    },
    notes: exportedNotes,
    tasks: exportedTasks,
    calendarEvents: exportedEvents,
    inMindItems: exportedInMind,
    tags: exportedTags,
    credits,
  });
}

/**
 * Executes a full GDPR cascade deletion strictly scoped to `userId`:
 * 1. Collects all R2 media keys (from `note_attachments` + `${userId}/` & `users/${userId}/`) and active calendar tokens.
 * 2. Atomically deletes all user-scoped D1 rows in safe foreign-key order (including FTS5 & BetterAuth tables) BEFORE purging R2 media.
 * 3. Best-effort revokes active external calendar connections via optional `revokeCalendarToken`.
 * 4. Best-effort cancels Durable Object alarms and closes WebSockets (`4401`) on `env.USER_HUB`.
 * 5. Best-effort purges all collected R2 media objects so a transient R2 error never destroys media while the account still exists.
 */
export async function deleteAccountCascade(
  env: AccountServiceEnv,
  userId: string,
  options: DeleteAccountCascadeOptions = {},
): Promise<AccountDeleteResult> {
  if (!userId || userId.trim().length === 0) {
    throw new AccountError('VALIDATION_ERROR', 400, 'Invalid user identifier');
  }

  const db = createDb(env.DB);
  const nowDate = (options.now ?? (() => new Date()))();

  const [userRow] = await db
    .select({ email: userTable.email })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .limit(1);

  // Step 1: Collect R2 keys and active calendar connections BEFORE mutating D1.
  const [attachmentRows, activeConnections] = await Promise.all([
    db
      .select({ r2Key: noteAttachments.r2Key })
      .from(noteAttachments)
      .where(eq(noteAttachments.userId, userId)),
    db
      .select({
        accessTokenEncrypted: calendarConnections.accessTokenEncrypted,
        refreshTokenEncrypted: calendarConnections.refreshTokenEncrypted,
      })
      .from(calendarConnections)
      .where(
        and(
          eq(calendarConnections.userId, userId),
          eq(calendarConnections.status, 'active'),
          isNull(calendarConnections.deletedAt),
        ),
      ),
  ]);

  const keysToDelete = new Set<string>();
  for (const row of attachmentRows) {
    if (row.r2Key.length > 0) {
      keysToDelete.add(row.r2Key);
    }
  }

  if (env.MEDIA_BUCKET && isSafeUserPrefixSegment(userId)) {
    try {
      await collectR2KeysByPrefix(env.MEDIA_BUCKET, `${userId}/`, keysToDelete);
      await collectR2KeysByPrefix(env.MEDIA_BUCKET, `users/${userId}/`, keysToDelete);
    } catch (error) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'account.delete.r2_list_failed',
          userId,
          errorName: error instanceof Error ? error.name : 'Error',
        }),
      );
    }
  }

  // Step 2: Atomically delete all D1 records strictly scoped to `userId` in safe FK order
  // BEFORE deleting R2 objects, so a transient D1/R2 failure never destroys user media while the account still exists.
  const deleteStatements: D1PreparedStatement[] = [
    env.DB.prepare('DELETE FROM search_fts WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM sync_mutations_log WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_sync_cursors WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM notifications WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM notification_jobs WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM ai_extractions WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM credit_ledger WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM credit_balances WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_subscriptions WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM note_tags WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM tags WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM in_mind_items WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM calendar_events WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM calendar_connections WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM subtasks WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM tasks WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM note_conflict_copies WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM note_attachments WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM notes WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM session WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM account WHERE user_id = ?').bind(userId),
  ];

  if (userRow?.email) {
    deleteStatements.push(
      env.DB.prepare('DELETE FROM verification WHERE identifier = ?').bind(userRow.email),
    );
  }

  deleteStatements.push(env.DB.prepare('DELETE FROM user WHERE id = ?').bind(userId));

  await env.DB.batch(deleteStatements);

  // Step 3: Best-effort revoke active calendar OAuth tokens.
  let revokedConnections = 0;
  if (options.revokeCalendarToken) {
    for (const connection of activeConnections) {
      try {
        await options.revokeCalendarToken(
          connection.accessTokenEncrypted,
          connection.refreshTokenEncrypted,
        );
        revokedConnections += 1;
      } catch {
        // Best-effort revocation: upstream provider outages must not block account deletion.
      }
    }
  }

  // Step 4: Best-effort cancel scheduled Durable Object alarms & close WebSockets for `userId`.
  await cancelUserHubAlarmsBestEffort(env.USER_HUB, userId);

  // Step 5: Best-effort purge all collected R2 objects owned by `userId`.
  let purgedR2Objects = 0;
  const r2Keys = Array.from(keysToDelete);
  if (env.MEDIA_BUCKET && r2Keys.length > 0) {
    for (let index = 0; index < r2Keys.length; index += R2_DELETE_BATCH_SIZE) {
      const batch = r2Keys.slice(index, index + R2_DELETE_BATCH_SIZE);
      try {
        await env.MEDIA_BUCKET.delete(batch);
        purgedR2Objects += batch.length;
      } catch (error) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'account.delete.r2_purge_failed',
            userId,
            batchSize: batch.length,
            errorName: error instanceof Error ? error.name : 'Error',
          }),
        );
      }
    }
  }

  return AccountDeleteResultSchema.parse({
    deleted: true,
    deletedAt: nowDate.toISOString(),
    purgedR2Objects,
    revokedConnections,
  });
}
