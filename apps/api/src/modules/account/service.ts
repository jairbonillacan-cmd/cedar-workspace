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

export const MAX_EXPORT_NOTES = 5_000;
export const MAX_EXPORT_ATTACHMENTS = 10_000;
export const MAX_EXPORT_NOTE_TAGS = 25_000;
export const MAX_EXPORT_TASKS = 10_000;
export const MAX_EXPORT_SUBTASKS = 25_000;
export const MAX_EXPORT_CALENDAR_EVENTS = 10_000;
export const MAX_EXPORT_IN_MIND_ITEMS = 5_000;
export const MAX_EXPORT_TAGS = 2_000;
export const MAX_EXPORT_BYTES = 20 * 1024 * 1024;

export interface ExportAccountDataLimits {
  notes?: number;
  attachments?: number;
  noteTags?: number;
  tasks?: number;
  subtasks?: number;
  calendarEvents?: number;
  inMindItems?: number;
  tags?: number;
  maxBytes?: number;
}

interface ResolvedExportLimits {
  notes: number;
  attachments: number;
  noteTags: number;
  tasks: number;
  subtasks: number;
  calendarEvents: number;
  inMindItems: number;
  tags: number;
  maxBytes: number;
}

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
  limits?: ExportAccountDataLimits;
}

export interface ExportAccountDataResult {
  bundle: AccountExportBundle;
  truncated: boolean;
}

export interface CalendarConnectionForRevocation {
  id: string;
  userId: string;
  providerId: 'google' | 'apple' | 'outlook';
  externalCalendarId: string;
  accessTokenEncrypted: string;
  refreshTokenEncrypted: string | null;
  tokenExpiresAt: string | null;
  watchChannelId: string | null;
  watchResourceId: string | null;
  status: 'active' | 'needs_reauth' | 'disconnected' | 'error';
}

export type RevokeCalendarTokenFn = (
  accessTokenEncrypted: string,
  refreshTokenEncrypted: string | null,
  connection?: CalendarConnectionForRevocation,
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

async function purgeUserHubBestEffort(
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
    const purgeMethod: unknown = Reflect.get(stub, 'purgeAllState');
    if (typeof purgeMethod === 'function') {
      await Promise.resolve(Reflect.apply(purgeMethod, stub, []));
      return;
    }
    const cancelMethod: unknown = Reflect.get(stub, 'cancelAllAlarms');
    if (typeof cancelMethod === 'function') {
      await Promise.resolve(Reflect.apply(cancelMethod, stub, []));
    }
    const closeSocketsMethod: unknown = Reflect.get(stub, 'closeWebSockets');
    if (typeof closeSocketsMethod === 'function') {
      await Promise.resolve(Reflect.apply(closeSocketsMethod, stub, ['Account deleted', 4401]));
    }
  } catch {
    // Best-effort DO purge & socket teardown: never block cascade account deletion if DO is unreachable.
  }
}

function resolveExportLimit(override: number | undefined, fallback: number): number {
  if (override === undefined) {
    return fallback;
  }
  if (!Number.isInteger(override) || override < 1) {
    throw new RangeError('Export limit must be a positive integer');
  }
  return override;
}

function resolveExportLimits(overrides?: ExportAccountDataLimits): ResolvedExportLimits {
  return {
    notes: resolveExportLimit(overrides?.notes, MAX_EXPORT_NOTES),
    attachments: resolveExportLimit(overrides?.attachments, MAX_EXPORT_ATTACHMENTS),
    noteTags: resolveExportLimit(overrides?.noteTags, MAX_EXPORT_NOTE_TAGS),
    tasks: resolveExportLimit(overrides?.tasks, MAX_EXPORT_TASKS),
    subtasks: resolveExportLimit(overrides?.subtasks, MAX_EXPORT_SUBTASKS),
    calendarEvents: resolveExportLimit(overrides?.calendarEvents, MAX_EXPORT_CALENDAR_EVENTS),
    inMindItems: resolveExportLimit(overrides?.inMindItems, MAX_EXPORT_IN_MIND_ITEMS),
    tags: resolveExportLimit(overrides?.tags, MAX_EXPORT_TAGS),
    maxBytes: resolveExportLimit(overrides?.maxBytes, MAX_EXPORT_BYTES),
  };
}

function sliceWithTruncation<T>(rows: T[], limit: number): { rows: T[]; truncated: boolean } {
  if (rows.length > limit) {
    return { rows: rows.slice(0, limit), truncated: true };
  }
  return { rows, truncated: false };
}

function utf8ByteLength(value: string | null | undefined): number {
  if (!value) {
    return 0;
  }
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function assertWithinByteBudget(estimatedBytes: number, maxBytes: number): void {
  if (estimatedBytes > maxBytes) {
    throw new AccountError(
      'VALIDATION_ERROR',
      413,
      'Account export exceeds maximum single-request size',
    );
  }
}

/**
 * Builds a bounded, schema-validated GDPR data portability bundle strictly scoped to `userId`,
 * returning both the v1 bundle and whether any collection hit its per-request row cap.
 * Never queries or exposes password hashes, session tokens, OAuth secrets, or push keys.
 */
export async function exportAccountDataWithMeta(
  env: AccountServiceEnv,
  userId: string,
  options: ExportAccountDataOptions = {},
): Promise<ExportAccountDataResult> {
  const db = createDb(env.DB);
  const nowDate = (options.now ?? (() => new Date()))();
  const limits = resolveExportLimits(options.limits);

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

  let truncated = false;
  let estimatedBytes =
    128 +
    utf8ByteLength(userRow.id) +
    utf8ByteLength(userRow.email) +
    utf8ByteLength(userRow.name) +
    utf8ByteLength(userRow.locale) +
    utf8ByteLength(userRow.timezone);
  assertWithinByteBudget(estimatedBytes, limits.maxBytes);

  // Wave 1: Notes + Attachments + NoteTags (processed & released before subsequent waves to bound Worker RAM)
  const tagUsageCounts = new Map<string, number>();
  const exportedNotes: Note[] = [];
  {
    const [rawNoteRows, rawAttachmentRows, rawNoteTagRows] = await Promise.all([
      db
        .select()
        .from(notes)
        .where(and(eq(notes.userId, userId), isNull(notes.deletedAt)))
        .orderBy(asc(notes.createdAt), asc(notes.id))
        .limit(limits.notes + 1),
      db
        .select()
        .from(noteAttachments)
        .where(and(eq(noteAttachments.userId, userId), isNull(noteAttachments.deletedAt)))
        .orderBy(asc(noteAttachments.createdAt), asc(noteAttachments.id))
        .limit(limits.attachments + 1),
      db
        .select({
          noteId: noteTags.noteId,
          tagId: noteTags.tagId,
          slug: tags.slug,
        })
        .from(noteTags)
        .innerJoin(tags, eq(noteTags.tagId, tags.id))
        .where(and(eq(noteTags.userId, userId), eq(tags.userId, userId), isNull(tags.deletedAt)))
        .orderBy(asc(tags.slug), asc(noteTags.noteId))
        .limit(limits.noteTags + 1),
    ]);

    const slicedNotes = sliceWithTruncation(rawNoteRows, limits.notes);
    const slicedAttachments = sliceWithTruncation(rawAttachmentRows, limits.attachments);
    const slicedNoteTags = sliceWithTruncation(rawNoteTagRows, limits.noteTags);
    truncated =
      truncated || slicedNotes.truncated || slicedAttachments.truncated || slicedNoteTags.truncated;

    const activeNoteIds = new Set(slicedNotes.rows.map((row) => row.id));

    const attachmentsByNoteId = new Map<string, NoteAttachment[]>();
    for (const attachmentRow of slicedAttachments.rows) {
      if (!activeNoteIds.has(attachmentRow.noteId)) {
        continue;
      }
      estimatedBytes +=
        160 +
        utf8ByteLength(attachmentRow.fileName) +
        utf8ByteLength(attachmentRow.r2Key) +
        utf8ByteLength(attachmentRow.mimeType) +
        utf8ByteLength(attachmentRow.extractedText);
      assertWithinByteBudget(estimatedBytes, limits.maxBytes);

      const list = attachmentsByNoteId.get(attachmentRow.noteId) ?? [];
      list.push(mapAttachmentRow(attachmentRow));
      attachmentsByNoteId.set(attachmentRow.noteId, list);
    }

    const tagSlugsByNoteId = new Map<string, string[]>();
    for (const row of slicedNoteTags.rows) {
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

    for (const row of slicedNotes.rows) {
      const noteSlugs = tagSlugsByNoteId.get(row.id) ?? [];
      estimatedBytes +=
        200 +
        utf8ByteLength(row.title) +
        utf8ByteLength(row.body) +
        utf8ByteLength(row.transcript) +
        utf8ByteLength(row.summary) +
        utf8ByteLength(row.conflictCopyBody);
      for (const slug of noteSlugs) {
        estimatedBytes += utf8ByteLength(slug) + 4;
      }
      assertWithinByteBudget(estimatedBytes, limits.maxBytes);

      exportedNotes.push(mapNoteRow(row, noteSlugs, attachmentsByNoteId.get(row.id) ?? []));
    }
  }

  // Wave 2: Tasks + Subtasks (subtasks filtered strictly against activeTaskIds)
  const exportedTasks: Task[] = [];
  {
    const [rawTaskRows, rawSubtaskRows] = await Promise.all([
      db
        .select()
        .from(tasks)
        .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
        .orderBy(asc(tasks.sortOrder), asc(tasks.createdAt), asc(tasks.id))
        .limit(limits.tasks + 1),
      db
        .select()
        .from(subtasks)
        .where(and(eq(subtasks.userId, userId), isNull(subtasks.deletedAt)))
        .orderBy(asc(subtasks.sortOrder), asc(subtasks.createdAt), asc(subtasks.id))
        .limit(limits.subtasks + 1),
    ]);

    const slicedTasks = sliceWithTruncation(rawTaskRows, limits.tasks);
    const slicedSubtasks = sliceWithTruncation(rawSubtaskRows, limits.subtasks);
    truncated = truncated || slicedTasks.truncated || slicedSubtasks.truncated;

    const activeTaskIds = new Set(slicedTasks.rows.map((row) => row.id));
    const subtasksByTaskId = new Map<string, Subtask[]>();
    for (const subtaskRow of slicedSubtasks.rows) {
      if (!activeTaskIds.has(subtaskRow.taskId)) {
        continue;
      }
      estimatedBytes += 120 + utf8ByteLength(subtaskRow.title);
      assertWithinByteBudget(estimatedBytes, limits.maxBytes);

      const list = subtasksByTaskId.get(subtaskRow.taskId) ?? [];
      list.push(mapSubtaskRow(subtaskRow));
      subtasksByTaskId.set(subtaskRow.taskId, list);
    }

    for (const row of slicedTasks.rows) {
      estimatedBytes +=
        200 +
        utf8ByteLength(row.title) +
        utf8ByteLength(row.description) +
        utf8ByteLength(row.sourceQuote) +
        utf8ByteLength(row.embeddedNote);
      assertWithinByteBudget(estimatedBytes, limits.maxBytes);

      exportedTasks.push(mapTaskRow(row, subtasksByTaskId.get(row.id) ?? []));
    }
  }

  // Wave 3: CalendarEvents + InMindItems + Tags + Credits
  const exportedEvents: CalendarEvent[] = [];
  const exportedInMind: InMindItem[] = [];
  const exportedTags: Tag[] = [];
  let credits: CreditSummary | null = null;
  {
    const [rawEventRows, rawInMindRows, rawTagRows, existingBalanceRows] = await Promise.all([
      db
        .select()
        .from(calendarEvents)
        .where(and(eq(calendarEvents.userId, userId), isNull(calendarEvents.deletedAt)))
        .orderBy(asc(calendarEvents.startAt), asc(calendarEvents.id))
        .limit(limits.calendarEvents + 1),
      db
        .select()
        .from(inMindItems)
        .where(and(eq(inMindItems.userId, userId), isNull(inMindItems.deletedAt)))
        .orderBy(asc(inMindItems.createdAt), asc(inMindItems.id))
        .limit(limits.inMindItems + 1),
      db
        .select()
        .from(tags)
        .where(and(eq(tags.userId, userId), isNull(tags.deletedAt)))
        .orderBy(asc(tags.slug), asc(tags.id))
        .limit(limits.tags + 1),
      db
        .select({ periodYm: creditBalances.periodYm })
        .from(creditBalances)
        .where(eq(creditBalances.userId, userId))
        .limit(1),
    ]);

    const slicedEvents = sliceWithTruncation(rawEventRows, limits.calendarEvents);
    const slicedInMind = sliceWithTruncation(rawInMindRows, limits.inMindItems);
    const slicedTags = sliceWithTruncation(rawTagRows, limits.tags);
    truncated =
      truncated || slicedEvents.truncated || slicedInMind.truncated || slicedTags.truncated;

    for (const row of slicedEvents.rows) {
      estimatedBytes +=
        200 +
        utf8ByteLength(row.title) +
        utf8ByteLength(row.description) +
        utf8ByteLength(row.location) +
        utf8ByteLength(row.sourceQuote) +
        utf8ByteLength(row.recurrenceRule) +
        utf8ByteLength(row.timezone);
      assertWithinByteBudget(estimatedBytes, limits.maxBytes);

      exportedEvents.push(mapCalendarEventRow(row));
    }

    for (const row of slicedInMind.rows) {
      estimatedBytes +=
        160 +
        utf8ByteLength(row.title) +
        utf8ByteLength(row.context) +
        utf8ByteLength(row.sourceQuote);
      assertWithinByteBudget(estimatedBytes, limits.maxBytes);

      exportedInMind.push(mapInMindRow(row));
    }

    for (const row of slicedTags.rows) {
      estimatedBytes += 100 + utf8ByteLength(row.name) + utf8ByteLength(row.slug);
      assertWithinByteBudget(estimatedBytes, limits.maxBytes);

      exportedTags.push({
        id: row.id,
        userId: row.userId,
        name: row.name,
        slug: row.slug,
        usageCount: tagUsageCounts.get(row.id) ?? 0,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    }

    if (existingBalanceRows.length > 0) {
      const creditsService = createCreditsService(env.DB);
      credits = await creditsService.getCreditSummary(userId, nowDate);
    }
  }

  const bundle = AccountExportBundleSchema.parse({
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

  return { bundle, truncated };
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
  const { bundle } = await exportAccountDataWithMeta(env, userId, options);
  return bundle;
}

/**
 * Executes a full GDPR cascade deletion strictly scoped to `userId`:
 * 1. Collects all R2 media keys (from `note_attachments` + `${userId}/` & `users/${userId}/`) and non-deleted calendar connections (regardless of status).
 * 2. Atomically deletes all user-scoped D1 rows in safe foreign-key order (including FTS5 & BetterAuth tables) BEFORE purging R2 media.
 * 3. Best-effort stops watch channels and revokes external calendar connections via optional `revokeCalendarToken`.
 * 4. Best-effort purges Durable Object state (`purgeAllState()` — closing WebSockets `4401`, deleting DO alarm & SQLite tables) on `env.USER_HUB`.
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

  // Step 1: Collect R2 keys and ALL non-deleted calendar connections (regardless of status) BEFORE mutating D1.
  const [attachmentRows, calendarConnectionRows] = await Promise.all([
    db
      .select({ r2Key: noteAttachments.r2Key })
      .from(noteAttachments)
      .where(eq(noteAttachments.userId, userId)),
    db
      .select({
        id: calendarConnections.id,
        userId: calendarConnections.userId,
        providerId: calendarConnections.providerId,
        externalCalendarId: calendarConnections.externalCalendarId,
        accessTokenEncrypted: calendarConnections.accessTokenEncrypted,
        refreshTokenEncrypted: calendarConnections.refreshTokenEncrypted,
        tokenExpiresAt: calendarConnections.tokenExpiresAt,
        watchChannelId: calendarConnections.watchChannelId,
        watchResourceId: calendarConnections.watchResourceId,
        status: calendarConnections.status,
      })
      .from(calendarConnections)
      .where(and(eq(calendarConnections.userId, userId), isNull(calendarConnections.deletedAt)))
      .orderBy(asc(calendarConnections.createdAt), asc(calendarConnections.id)),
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
      env.DB.prepare('DELETE FROM verification WHERE identifier = ? OR value = ?').bind(
        userRow.email,
        userId,
      ),
    );
  } else {
    deleteStatements.push(env.DB.prepare('DELETE FROM verification WHERE value = ?').bind(userId));
  }

  deleteStatements.push(env.DB.prepare('DELETE FROM user WHERE id = ?').bind(userId));

  await env.DB.batch(deleteStatements);

  // Step 3: Best-effort stop watch channels and revoke calendar OAuth tokens for all non-deleted connections.
  let revokedConnections = 0;
  if (options.revokeCalendarToken) {
    for (const connection of calendarConnectionRows) {
      if (!connection.accessTokenEncrypted && !connection.refreshTokenEncrypted) {
        continue;
      }
      try {
        await options.revokeCalendarToken(
          connection.accessTokenEncrypted,
          connection.refreshTokenEncrypted,
          connection,
        );
        revokedConnections += 1;
      } catch {
        // Best-effort revocation: upstream provider outages must not block account deletion.
      }
    }
  }

  // Step 4: Best-effort purge Durable Object state (close sockets, delete alarm & SQLite tables) for `userId`.
  await purgeUserHubBestEffort(env.USER_HUB, userId);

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
