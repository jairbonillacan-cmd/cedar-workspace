import {
  type ApiErrorCode,
  CreateTaskInputSchema,
  IdSchema,
  IsoDateTimeSchema,
  type Subtask,
  type Task,
  type TaskPriority,
  type TaskStatus,
  TaskStatusSchema,
  UpdateTaskInputSchema,
} from '@cedar/domain';
import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { type CedarDb, createDb } from '../../db/client';
import { subtasks, tasks } from '../../db/schema';
import { chunkArray } from '../../lib/d1-utils';

export class TasksError extends Error {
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
    this.name = 'TasksError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface TasksServiceDeps {
  d1: D1Database;
  now?: () => Date;
}

export type TaskRecord = Task & {
  subtasks: Subtask[];
  archived: boolean;
};

export interface ListTasksOptions {
  status?: TaskStatus;
  includeArchived?: boolean;
  noteId?: string;
  limit?: number;
}

export interface ListTasksResult {
  tasks: TaskRecord[];
}

export interface DeleteTaskResult {
  deleted: true;
  id: string;
  syncSeq: number;
}

export interface DeleteSubtaskResult {
  deleted: true;
  id: string;
  syncSeq: number;
}

export const CreateTaskPayloadSchema = CreateTaskInputSchema.extend({
  noteId: IdSchema.nullable().optional(),
});
export type CreateTaskPayload = z.infer<typeof CreateTaskPayloadSchema>;

export const UpdateTaskPayloadSchema = UpdateTaskInputSchema.extend({
  archived: z.boolean().optional(),
  sourceNoteId: IdSchema.nullable().optional(),
  sourceQuote: z.string().max(500).nullable().optional(),
});
export type UpdateTaskPayload = z.infer<typeof UpdateTaskPayloadSchema>;

export const CreateSubtaskInputSchema = z.object({
  id: IdSchema.optional(),
  title: z.string().trim().min(1).max(200),
  completed: z.boolean().optional(),
  sortOrder: z.number().int().nonnegative().optional(),
});
export type CreateSubtaskInput = z.infer<typeof CreateSubtaskInputSchema>;

export const UpdateSubtaskInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  completed: z.boolean().optional(),
  sortOrder: z.number().int().nonnegative().optional(),
  expectedVersion: z.number().int().nonnegative().optional(),
});
export type UpdateSubtaskInput = z.infer<typeof UpdateSubtaskInputSchema>;

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 100;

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

interface RawSubtaskRow {
  id: string;
  task_id: string;
  user_id: string;
  title: string;
  completed: number | boolean;
  sort_order: number;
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
    throw new TasksError('VALIDATION_ERROR', 400, 'Invalid ISO-8601 datetime value');
  }
  return new Date(parsed.data).toISOString();
}

function assertValidScheduledWindow(startAt: string | null, endAt: string | null): void {
  if (startAt !== null && endAt !== null) {
    if (new Date(endAt).getTime() <= new Date(startAt).getTime()) {
      throw new TasksError(
        'VALIDATION_ERROR',
        400,
        'scheduledEndAt must be strictly after scheduledStartAt',
      );
    }
  }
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

function mapDrizzleSubtaskRow(row: typeof subtasks.$inferSelect): Subtask {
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

function mapRawSubtaskRow(row: RawSubtaskRow): Subtask {
  return {
    id: row.id,
    taskId: row.task_id,
    userId: row.user_id,
    title: row.title,
    completed: Boolean(row.completed),
    sortOrder: Number(row.sort_order),
    version: Number(row.version),
    syncSeq: Number(row.sync_seq),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function mapDrizzleTaskRow(row: typeof tasks.$inferSelect, taskSubtasks: Subtask[]): TaskRecord {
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
    subtasks: taskSubtasks,
    archived: row.status === 'dismissed',
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function mapRawTaskRow(row: RawTaskRow, taskSubtasks: Subtask[]): TaskRecord {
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
    subtasks: taskSubtasks,
    archived: row.status === 'dismissed',
    version: Number(row.version),
    syncSeq: Number(row.sync_seq),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

export class TasksService {
  private readonly d1: D1Database;
  private readonly db: CedarDb;
  private readonly now: () => Date;

  constructor(deps: TasksServiceDeps) {
    this.d1 = deps.d1;
    this.db = createDb(deps.d1);
    this.now = deps.now ?? (() => new Date());
  }

  async listTasks(userId: string, options: ListTasksOptions = {}): Promise<ListTasksResult> {
    const includeArchived = options.includeArchived ?? false;
    const rawLimit = options.limit ?? DEFAULT_LIST_LIMIT;
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_LIST_LIMIT) {
      throw new TasksError(
        'VALIDATION_ERROR',
        400,
        `limit must be an integer between 1 and ${MAX_LIST_LIMIT}`,
      );
    }

    if (options.status !== undefined) {
      const statusCheck = TaskStatusSchema.safeParse(options.status);
      if (!statusCheck.success) {
        throw new TasksError('VALIDATION_ERROR', 400, 'Invalid task status filter');
      }
    }

    const conditions = [eq(tasks.userId, userId), isNull(tasks.deletedAt)];

    if (options.status !== undefined) {
      conditions.push(eq(tasks.status, options.status));
    } else if (!includeArchived) {
      conditions.push(ne(tasks.status, 'dismissed'));
    }

    const noteId = options.noteId?.trim();
    if (noteId && noteId.length > 0) {
      conditions.push(eq(tasks.sourceNoteId, noteId));
    }

    const taskRows = await this.db
      .select()
      .from(tasks)
      .where(and(...conditions))
      .orderBy(asc(tasks.sortOrder), desc(tasks.createdAt), desc(tasks.id))
      .limit(rawLimit);

    const subtaskMap = await this.loadSubtasksForTasks(
      userId,
      taskRows.map((row) => row.id),
    );

    return {
      tasks: taskRows.map((row) => mapDrizzleTaskRow(row, subtaskMap.get(row.id) ?? [])),
    };
  }

  async getTaskById(userId: string, taskId: string): Promise<TaskRecord | null> {
    const [row] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!row) {
      return null;
    }

    const subtaskMap = await this.loadSubtasksForTasks(userId, [taskId]);
    return mapDrizzleTaskRow(row, subtaskMap.get(taskId) ?? []);
  }

  async createTask(userId: string, rawInput: CreateTaskPayload): Promise<TaskRecord> {
    const parsed = CreateTaskPayloadSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new TasksError('VALIDATION_ERROR', 400, 'Invalid task payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;

    const dueAt = normalizeOptionalIso(input.dueAt);
    const scheduledStartAt = normalizeOptionalIso(input.scheduledStartAt);
    const scheduledEndAt = normalizeOptionalIso(input.scheduledEndAt);
    assertValidScheduledWindow(scheduledStartAt, scheduledEndAt);

    const taskId = input.id ?? crypto.randomUUID();
    let restoringSoftDeleted = false;
    if (input.id !== undefined) {
      const existing = await this.d1
        .prepare('SELECT id, user_id, deleted_at FROM tasks WHERE id = ? LIMIT 1')
        .bind(taskId)
        .first<{ id: string; user_id: string; deleted_at: string | null }>();
      if (existing) {
        if (existing.user_id === userId && existing.deleted_at !== null) {
          restoringSoftDeleted = true;
        } else {
          throw new TasksError('CONFLICT', 409, 'A task with this id already exists');
        }
      }
    }

    const sourceNoteId =
      input.sourceNoteId !== undefined ? input.sourceNoteId : (input.noteId ?? null);
    if (sourceNoteId !== null) {
      await this.assertOwnedNote(userId, sourceNoteId);
    }

    const nowIso = this.now().toISOString();
    const status: TaskStatus = input.status ?? 'todo';
    const priority: TaskPriority = input.priority ?? 'medium';
    const description = input.description ?? null;
    const estimatedMinutes = input.estimatedMinutes ?? null;
    const sourceQuote = input.sourceQuote ?? null;
    const embeddedNote = input.embeddedNote ?? null;
    const sortOrder = input.sortOrder ?? 0;
    const completedAt = status === 'done' ? nowIso : null;
    const initialSubtasks = input.subtasks ?? [];

    const taskWriteStatement = restoringSoftDeleted
      ? this.d1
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
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?,
                 deleted_at = NULL
             WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL
             RETURNING
               id, user_id, title, description, status, priority,
               due_at, scheduled_start_at, scheduled_end_at, estimated_minutes,
               source_note_id, source_quote, embedded_note, sort_order, completed_at,
               version, sync_seq, created_at, updated_at, deleted_at`,
          )
          .bind(
            input.title,
            description,
            status,
            priority,
            dueAt,
            scheduledStartAt,
            scheduledEndAt,
            estimatedMinutes,
            sourceNoteId,
            sourceQuote,
            embeddedNote,
            sortOrder,
            completedAt,
            userId,
            nowIso,
            taskId,
            userId,
          )
      : this.d1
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
            input.title,
            description,
            status,
            priority,
            dueAt,
            scheduledStartAt,
            scheduledEndAt,
            estimatedMinutes,
            sourceNoteId,
            sourceQuote,
            embeddedNote,
            sortOrder,
            completedAt,
            userId,
            nowIso,
            nowIso,
          );

    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      taskWriteStatement,
    ];

    const subtaskResultIndices: number[] = [];
    for (let index = 0; index < initialSubtasks.length; index += 1) {
      const sub = initialSubtasks[index];
      if (!sub) {
        continue;
      }
      const subtaskId = crypto.randomUUID();
      statements.push(this.prepareBumpSyncCursor(userId, nowIso));
      subtaskResultIndices.push(statements.length);
      statements.push(
        this.d1
          .prepare(
            `INSERT INTO subtasks (
               id, task_id, user_id, title, completed, sort_order,
               version, sync_seq, created_at, updated_at, deleted_at
             ) VALUES (
               ?, ?, ?, ?, ?, ?,
               1,
               (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               ?, ?, NULL
             )
             RETURNING
               id, task_id, user_id, title, completed, sort_order,
               version, sync_seq, created_at, updated_at, deleted_at`,
          )
          .bind(
            subtaskId,
            taskId,
            userId,
            sub.title,
            sub.completed ? 1 : 0,
            index,
            userId,
            nowIso,
            nowIso,
          ),
      );
    }

    this.appendTaskFtsUpsert(
      statements,
      userId,
      taskId,
      input.title,
      buildTaskFtsBody(description, embeddedNote, sourceQuote),
      initialSubtasks.map((item) => item.title).join('\n'),
    );

    const results = await this.d1.batch(statements);
    const insertedTask = results[1]?.results[0] as RawTaskRow | undefined;
    if (!insertedTask) {
      if (restoringSoftDeleted) {
        throw new TasksError('CONFLICT', 409, 'A task with this id already exists');
      }
      throw new TasksError('INTERNAL_ERROR', 500, 'Failed to create task');
    }

    const createdSubtasks: Subtask[] = [];
    for (const idx of subtaskResultIndices) {
      const row = results[idx]?.results[0] as RawSubtaskRow | undefined;
      if (row) {
        createdSubtasks.push(mapRawSubtaskRow(row));
      }
    }

    return mapRawTaskRow(insertedTask, createdSubtasks);
  }

  async updateTask(
    userId: string,
    taskId: string,
    rawInput: UpdateTaskPayload,
  ): Promise<TaskRecord> {
    const parsed = UpdateTaskPayloadSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new TasksError('VALIDATION_ERROR', 400, 'Invalid task update payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;

    const [existing] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!existing) {
      throw new TasksError('NOT_FOUND', 404, 'Task not found');
    }

    if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
      throw new TasksError('CONFLICT', 409, 'Task version conflict', {
        expectedVersion: input.expectedVersion,
        currentVersion: existing.version,
      });
    }

    const nextSourceNoteId =
      input.sourceNoteId !== undefined ? input.sourceNoteId : existing.sourceNoteId;
    if (nextSourceNoteId !== null && nextSourceNoteId !== existing.sourceNoteId) {
      await this.assertOwnedNote(userId, nextSourceNoteId);
    }

    const nowIso = this.now().toISOString();
    const nextTitle = input.title !== undefined ? input.title : existing.title;
    const nextDescription =
      input.description !== undefined ? input.description : existing.description;
    const nextPriority = input.priority !== undefined ? input.priority : existing.priority;
    const nextDueAt =
      input.dueAt !== undefined ? normalizeOptionalIso(input.dueAt) : existing.dueAt;
    const nextScheduledStartAt =
      input.scheduledStartAt !== undefined
        ? normalizeOptionalIso(input.scheduledStartAt)
        : existing.scheduledStartAt;
    const nextScheduledEndAt =
      input.scheduledEndAt !== undefined
        ? normalizeOptionalIso(input.scheduledEndAt)
        : existing.scheduledEndAt;
    assertValidScheduledWindow(nextScheduledStartAt, nextScheduledEndAt);

    const nextEstimatedMinutes =
      input.estimatedMinutes !== undefined ? input.estimatedMinutes : existing.estimatedMinutes;
    const nextSourceQuote =
      input.sourceQuote !== undefined ? input.sourceQuote : existing.sourceQuote;
    const nextEmbeddedNote =
      input.embeddedNote !== undefined ? input.embeddedNote : existing.embeddedNote;
    const nextSortOrder = input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder;

    let nextStatus: TaskStatus;
    if (input.archived === true) {
      nextStatus = 'dismissed';
    } else if (input.archived === false) {
      if (input.status !== undefined && input.status !== 'dismissed') {
        nextStatus = input.status;
      } else if (existing.status === 'dismissed') {
        nextStatus = existing.completedAt !== null ? 'done' : 'todo';
      } else {
        nextStatus = existing.status;
      }
    } else {
      nextStatus = input.status ?? existing.status;
    }

    let nextCompletedAt: string | null;
    if (nextStatus === 'done') {
      nextCompletedAt = existing.completedAt ?? nowIso;
    } else if (nextStatus === 'dismissed') {
      nextCompletedAt = existing.completedAt;
    } else {
      nextCompletedAt = null;
    }

    const currentSubtasks = (await this.loadSubtasksForTasks(userId, [taskId])).get(taskId) ?? [];

    const taskGuardSql =
      input.expectedVersion !== undefined
        ? 'EXISTS (SELECT 1 FROM tasks WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND version = ?)'
        : 'EXISTS (SELECT 1 FROM tasks WHERE id = ? AND user_id = ? AND deleted_at IS NULL)';
    const taskGuardParams: unknown[] =
      input.expectedVersion !== undefined
        ? [taskId, userId, input.expectedVersion]
        : [taskId, userId];

    const statements: D1PreparedStatement[] = [
      this.d1
        .prepare(
          `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
           SELECT ?, 1, ?
           WHERE ${taskGuardSql}
           ON CONFLICT(user_id) DO UPDATE SET
             current_seq = user_sync_cursors.current_seq + 1,
             updated_at = excluded.updated_at`,
        )
        .bind(userId, nowIso, ...taskGuardParams),
    ];

    if (input.expectedVersion !== undefined) {
      statements.push(
        this.d1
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
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND version = ?
             RETURNING
               id, user_id, title, description, status, priority,
               due_at, scheduled_start_at, scheduled_end_at, estimated_minutes,
               source_note_id, source_quote, embedded_note, sort_order, completed_at,
               version, sync_seq, created_at, updated_at, deleted_at`,
          )
          .bind(
            nextTitle,
            nextDescription,
            nextStatus,
            nextPriority,
            nextDueAt,
            nextScheduledStartAt,
            nextScheduledEndAt,
            nextEstimatedMinutes,
            nextSourceNoteId,
            nextSourceQuote,
            nextEmbeddedNote,
            nextSortOrder,
            nextCompletedAt,
            userId,
            nowIso,
            taskId,
            userId,
            input.expectedVersion,
          ),
      );
    } else {
      statements.push(
        this.d1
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
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL
             RETURNING
               id, user_id, title, description, status, priority,
               due_at, scheduled_start_at, scheduled_end_at, estimated_minutes,
               source_note_id, source_quote, embedded_note, sort_order, completed_at,
               version, sync_seq, created_at, updated_at, deleted_at`,
          )
          .bind(
            nextTitle,
            nextDescription,
            nextStatus,
            nextPriority,
            nextDueAt,
            nextScheduledStartAt,
            nextScheduledEndAt,
            nextEstimatedMinutes,
            nextSourceNoteId,
            nextSourceQuote,
            nextEmbeddedNote,
            nextSortOrder,
            nextCompletedAt,
            userId,
            nowIso,
            taskId,
            userId,
          ),
      );
    }

    const results = await this.d1.batch(statements);
    const updatedRow = results[1]?.results[0] as RawTaskRow | undefined;
    if (!updatedRow) {
      throw new TasksError(
        input.expectedVersion !== undefined ? 'CONFLICT' : 'NOT_FOUND',
        input.expectedVersion !== undefined ? 409 : 404,
        input.expectedVersion !== undefined ? 'Task version conflict' : 'Task not found',
      );
    }

    const ftsStatements: D1PreparedStatement[] = [];
    this.appendTaskFtsUpsert(
      ftsStatements,
      userId,
      taskId,
      updatedRow.title,
      buildTaskFtsBody(updatedRow.description, updatedRow.embedded_note, updatedRow.source_quote),
      currentSubtasks.map((sub) => sub.title).join('\n'),
    );
    await this.d1.batch(ftsStatements);

    return mapRawTaskRow(updatedRow, currentSubtasks);
  }

  async deleteTask(userId: string, taskId: string): Promise<DeleteTaskResult> {
    const [existing] = await this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!existing) {
      throw new TasksError('NOT_FOUND', 404, 'Task not found');
    }

    const activeSubtasks = await this.db
      .select({ id: subtasks.id })
      .from(subtasks)
      .where(
        and(eq(subtasks.taskId, taskId), eq(subtasks.userId, userId), isNull(subtasks.deletedAt)),
      )
      .orderBy(asc(subtasks.sortOrder), asc(subtasks.createdAt), asc(subtasks.id));

    const nowIso = this.now().toISOString();
    const statements: D1PreparedStatement[] = [];

    // Allocate a distinct sync_seq per deleted subtask so /v1/sync/pull pagination never sees
    // shared sync_seq collisions across parent tasks and child subtasks.
    for (const sub of activeSubtasks) {
      statements.push(
        this.d1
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
          .bind(userId, nowIso, sub.id, taskId, userId),
        this.d1
          .prepare(
            `UPDATE subtasks
             SET deleted_at = ?,
                 updated_at = ?,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
             WHERE id = ? AND task_id = ? AND user_id = ? AND deleted_at IS NULL`,
          )
          .bind(nowIso, nowIso, userId, sub.id, taskId, userId),
      );
    }

    // Safety net for any subtask inserted concurrently between the SELECT and this batch.
    statements.push(
      this.d1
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
        .bind(userId, nowIso, taskId, userId),
      this.d1
        .prepare(
          `UPDATE subtasks
           SET deleted_at = ?,
               updated_at = ?,
               version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
           WHERE task_id = ? AND user_id = ? AND deleted_at IS NULL`,
        )
        .bind(nowIso, nowIso, userId, taskId, userId),
      this.d1
        .prepare(
          `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
           SELECT ?, 1, ?
           WHERE EXISTS (
             SELECT 1 FROM tasks
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL
           )
           ON CONFLICT(user_id) DO UPDATE SET
             current_seq = user_sync_cursors.current_seq + 1,
             updated_at = excluded.updated_at`,
        )
        .bind(userId, nowIso, taskId, userId),
    );

    const taskDeleteIdx = statements.length;
    statements.push(
      this.d1
        .prepare(
          `UPDATE tasks
           SET deleted_at = ?,
               updated_at = ?,
               version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL
           RETURNING sync_seq`,
        )
        .bind(nowIso, nowIso, userId, taskId, userId),
      this.d1
        .prepare('DELETE FROM search_fts WHERE entity_id = ? AND user_id = ? AND entity_type = ?')
        .bind(taskId, userId, 'task'),
    );

    const results = await this.d1.batch(statements);
    const deletedRow = results[taskDeleteIdx]?.results[0] as { sync_seq: number } | undefined;
    if (!deletedRow) {
      throw new TasksError('NOT_FOUND', 404, 'Task not found');
    }

    return {
      deleted: true,
      id: taskId,
      syncSeq: Number(deletedRow.sync_seq),
    };
  }

  async addSubtask(userId: string, taskId: string, rawInput: CreateSubtaskInput): Promise<Subtask> {
    const parsed = CreateSubtaskInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new TasksError('VALIDATION_ERROR', 400, 'Invalid subtask payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;

    const [parentTask] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!parentTask) {
      throw new TasksError('NOT_FOUND', 404, 'Task not found');
    }

    const subtaskId = input.id ?? crypto.randomUUID();
    if (input.id !== undefined) {
      const existingSubtask = await this.d1
        .prepare('SELECT id FROM subtasks WHERE id = ? LIMIT 1')
        .bind(subtaskId)
        .first<{ id: string }>();
      if (existingSubtask) {
        throw new TasksError('CONFLICT', 409, 'A subtask with this id already exists');
      }
    }

    const existingSubtasks = (await this.loadSubtasksForTasks(userId, [taskId])).get(taskId) ?? [];
    const maxSortOrder = existingSubtasks.reduce((max, item) => Math.max(max, item.sortOrder), -1);
    const sortOrder = input.sortOrder ?? maxSortOrder + 1;
    const completed = input.completed ?? false;
    const nowIso = this.now().toISOString();

    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `INSERT INTO subtasks (
             id, task_id, user_id, title, completed, sort_order,
             version, sync_seq, created_at, updated_at, deleted_at
           ) VALUES (
             ?, ?, ?, ?, ?, ?,
             1,
             (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
             ?, ?, NULL
           )
           RETURNING
             id, task_id, user_id, title, completed, sort_order,
             version, sync_seq, created_at, updated_at, deleted_at`,
        )
        .bind(
          subtaskId,
          taskId,
          userId,
          input.title,
          completed ? 1 : 0,
          sortOrder,
          userId,
          nowIso,
          nowIso,
        ),
      this.d1
        .prepare(
          'UPDATE tasks SET updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
        )
        .bind(nowIso, taskId, userId),
    ];

    const updatedSubtaskTitles = [...existingSubtasks.map((item) => item.title), input.title];
    this.appendTaskFtsUpsert(
      statements,
      userId,
      taskId,
      parentTask.title,
      buildTaskFtsBody(parentTask.description, parentTask.embeddedNote, parentTask.sourceQuote),
      updatedSubtaskTitles.join('\n'),
    );

    const results = await this.d1.batch(statements);
    const insertedRow = results[1]?.results[0] as RawSubtaskRow | undefined;
    if (!insertedRow) {
      throw new TasksError('INTERNAL_ERROR', 500, 'Failed to create subtask');
    }

    return mapRawSubtaskRow(insertedRow);
  }

  async updateSubtask(
    userId: string,
    taskId: string,
    subtaskId: string,
    rawInput: UpdateSubtaskInput,
  ): Promise<Subtask> {
    const parsed = UpdateSubtaskInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new TasksError('VALIDATION_ERROR', 400, 'Invalid subtask update payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;

    const [parentTask] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!parentTask) {
      throw new TasksError('NOT_FOUND', 404, 'Task not found');
    }

    const [existing] = await this.db
      .select()
      .from(subtasks)
      .where(
        and(
          eq(subtasks.id, subtaskId),
          eq(subtasks.taskId, taskId),
          eq(subtasks.userId, userId),
          isNull(subtasks.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new TasksError('NOT_FOUND', 404, 'Subtask not found');
    }

    if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
      throw new TasksError('CONFLICT', 409, 'Subtask version conflict', {
        expectedVersion: input.expectedVersion,
        currentVersion: existing.version,
      });
    }

    const nextTitle = input.title !== undefined ? input.title : existing.title;
    const nextCompleted = input.completed !== undefined ? input.completed : existing.completed;
    const nextSortOrder = input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder;
    const nowIso = this.now().toISOString();

    const siblingSubtasks = (await this.loadSubtasksForTasks(userId, [taskId])).get(taskId) ?? [];
    const updatedTitles = siblingSubtasks.map((item) =>
      item.id === subtaskId ? nextTitle : item.title,
    );

    const subtaskGuardSql =
      input.expectedVersion !== undefined
        ? 'EXISTS (SELECT 1 FROM subtasks WHERE id = ? AND task_id = ? AND user_id = ? AND deleted_at IS NULL AND version = ?)'
        : 'EXISTS (SELECT 1 FROM subtasks WHERE id = ? AND task_id = ? AND user_id = ? AND deleted_at IS NULL)';
    const subtaskGuardParams: unknown[] =
      input.expectedVersion !== undefined
        ? [subtaskId, taskId, userId, input.expectedVersion]
        : [subtaskId, taskId, userId];

    const statements: D1PreparedStatement[] = [
      this.d1
        .prepare(
          `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
           SELECT ?, 1, ?
           WHERE ${subtaskGuardSql}
           ON CONFLICT(user_id) DO UPDATE SET
             current_seq = user_sync_cursors.current_seq + 1,
             updated_at = excluded.updated_at`,
        )
        .bind(userId, nowIso, ...subtaskGuardParams),
      this.d1
        .prepare(
          `UPDATE tasks
           SET updated_at = ?
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL
             AND ${subtaskGuardSql}`,
        )
        .bind(nowIso, taskId, userId, ...subtaskGuardParams),
    ];

    const updateStmtIdx = statements.length;
    if (input.expectedVersion !== undefined) {
      statements.push(
        this.d1
          .prepare(
            `UPDATE subtasks
             SET title = ?,
                 completed = ?,
                 sort_order = ?,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND task_id = ? AND user_id = ? AND deleted_at IS NULL AND version = ?
             RETURNING
               id, task_id, user_id, title, completed, sort_order,
               version, sync_seq, created_at, updated_at, deleted_at`,
          )
          .bind(
            nextTitle,
            nextCompleted ? 1 : 0,
            nextSortOrder,
            userId,
            nowIso,
            subtaskId,
            taskId,
            userId,
            input.expectedVersion,
          ),
      );
    } else {
      statements.push(
        this.d1
          .prepare(
            `UPDATE subtasks
             SET title = ?,
                 completed = ?,
                 sort_order = ?,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND task_id = ? AND user_id = ? AND deleted_at IS NULL
             RETURNING
               id, task_id, user_id, title, completed, sort_order,
               version, sync_seq, created_at, updated_at, deleted_at`,
          )
          .bind(
            nextTitle,
            nextCompleted ? 1 : 0,
            nextSortOrder,
            userId,
            nowIso,
            subtaskId,
            taskId,
            userId,
          ),
      );
    }

    const results = await this.d1.batch(statements);
    const updatedRow = results[updateStmtIdx]?.results[0] as RawSubtaskRow | undefined;
    if (!updatedRow) {
      throw new TasksError(
        input.expectedVersion !== undefined ? 'CONFLICT' : 'NOT_FOUND',
        input.expectedVersion !== undefined ? 409 : 404,
        input.expectedVersion !== undefined ? 'Subtask version conflict' : 'Subtask not found',
      );
    }

    const ftsStatements: D1PreparedStatement[] = [];
    this.appendTaskFtsUpsert(
      ftsStatements,
      userId,
      taskId,
      parentTask.title,
      buildTaskFtsBody(parentTask.description, parentTask.embeddedNote, parentTask.sourceQuote),
      updatedTitles.join('\n'),
    );
    await this.d1.batch(ftsStatements);

    return mapRawSubtaskRow(updatedRow);
  }

  async deleteSubtask(
    userId: string,
    taskId: string,
    subtaskId: string,
  ): Promise<DeleteSubtaskResult> {
    const [parentTask] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!parentTask) {
      throw new TasksError('NOT_FOUND', 404, 'Task not found');
    }

    const [existing] = await this.db
      .select({ id: subtasks.id })
      .from(subtasks)
      .where(
        and(
          eq(subtasks.id, subtaskId),
          eq(subtasks.taskId, taskId),
          eq(subtasks.userId, userId),
          isNull(subtasks.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new TasksError('NOT_FOUND', 404, 'Subtask not found');
    }

    const siblingSubtasks = (await this.loadSubtasksForTasks(userId, [taskId])).get(taskId) ?? [];
    const remainingTitles = siblingSubtasks
      .filter((item) => item.id !== subtaskId)
      .map((item) => item.title);

    const nowIso = this.now().toISOString();
    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `UPDATE subtasks
           SET deleted_at = ?,
               updated_at = ?,
               version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
           WHERE id = ? AND task_id = ? AND user_id = ? AND deleted_at IS NULL
           RETURNING sync_seq`,
        )
        .bind(nowIso, nowIso, userId, subtaskId, taskId, userId),
      this.d1
        .prepare(
          'UPDATE tasks SET updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
        )
        .bind(nowIso, taskId, userId),
    ];

    this.appendTaskFtsUpsert(
      statements,
      userId,
      taskId,
      parentTask.title,
      buildTaskFtsBody(parentTask.description, parentTask.embeddedNote, parentTask.sourceQuote),
      remainingTitles.join('\n'),
    );

    const results = await this.d1.batch(statements);
    const deletedRow = results[1]?.results[0] as { sync_seq: number } | undefined;
    if (!deletedRow) {
      throw new TasksError('NOT_FOUND', 404, 'Subtask not found');
    }

    return {
      deleted: true,
      id: subtaskId,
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

  private appendTaskFtsUpsert(
    statements: D1PreparedStatement[],
    userId: string,
    taskId: string,
    title: string,
    body: string,
    transcript: string,
  ): void {
    statements.push(
      this.d1
        .prepare('DELETE FROM search_fts WHERE entity_id = ? AND user_id = ? AND entity_type = ?')
        .bind(taskId, userId, 'task'),
      this.d1
        .prepare(
          `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
           VALUES (?, ?, 'task', ?, ?, ?)`,
        )
        .bind(taskId, userId, title, body, transcript),
    );
  }

  private async assertOwnedNote(userId: string, noteId: string): Promise<void> {
    const owned = await this.d1
      .prepare('SELECT id FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL LIMIT 1')
      .bind(noteId, userId)
      .first<{ id: string }>();

    if (!owned) {
      throw new TasksError('NOT_FOUND', 404, 'Referenced source note not found');
    }
  }

  private async loadSubtasksForTasks(
    userId: string,
    taskIds: readonly string[],
  ): Promise<Map<string, Subtask[]>> {
    const result = new Map<string, Subtask[]>();
    if (taskIds.length === 0) {
      return result;
    }

    for (const taskIdChunk of chunkArray(taskIds)) {
      const rows = await this.db
        .select()
        .from(subtasks)
        .where(
          and(
            eq(subtasks.userId, userId),
            inArray(subtasks.taskId, taskIdChunk),
            isNull(subtasks.deletedAt),
          ),
        )
        .orderBy(asc(subtasks.sortOrder), asc(subtasks.createdAt), asc(subtasks.id));

      for (const row of rows) {
        const mapped = mapDrizzleSubtaskRow(row);
        const list = result.get(row.taskId);
        if (list) {
          list.push(mapped);
        } else {
          result.set(row.taskId, [mapped]);
        }
      }
    }

    return result;
  }
}

export function createTasksService(deps: TasksServiceDeps): TasksService {
  return new TasksService(deps);
}
