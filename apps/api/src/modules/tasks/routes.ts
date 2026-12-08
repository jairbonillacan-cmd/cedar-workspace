import type { ApiErrorCode, ApiErrorResponse, TaskStatus } from '@cedar/domain';
import { TaskStatusSchema } from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContextEnv } from '../../env';
import { scheduleSyncHint } from '../../lib/sync-hint';
import { requireAuth } from '../auth';
import {
  CreateSubtaskInputSchema,
  CreateTaskPayloadSchema,
  TasksError,
  UpdateSubtaskInputSchema,
  UpdateTaskPayloadSchema,
  createTasksService,
} from './service';

export interface CreateTasksRoutesOptions {
  now?: () => Date;
}

function errorResponse(
  c: Context<AppContextEnv>,
  status: ContentfulStatusCode,
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>,
): Response {
  const requestId = c.get('requestId');
  const payload: ApiErrorResponse = {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
      ...(requestId ? { requestId } : {}),
    },
  };
  return c.json(payload, status);
}

function requireUserId(c: Context<AppContextEnv>): string | null {
  const userId = c.get('userId');
  if (!userId || userId.trim().length === 0) {
    return null;
  }
  return userId;
}

function parseIncludeArchivedQuery(raw: string | undefined): boolean | 'invalid' {
  if (raw === undefined || raw === '' || raw === 'false' || raw === '0') {
    return false;
  }
  if (raw === 'true' || raw === '1') {
    return true;
  }
  return 'invalid';
}

function parseLimitQuery(raw: string | undefined): number | undefined | 'invalid' {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  if (!/^\d+$/.test(raw)) {
    return 'invalid';
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
    return 'invalid';
  }
  return parsed;
}

function parseStatusQuery(raw: string | undefined): TaskStatus | undefined | 'invalid' {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  const parsed = TaskStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'invalid';
}

async function parseJsonBody(c: Context<AppContextEnv>): Promise<unknown | 'invalid_json'> {
  try {
    return await c.req.json<unknown>();
  } catch {
    return 'invalid_json';
  }
}

function handleTasksError(c: Context<AppContextEnv>, error: unknown): Response {
  if (error instanceof TasksError) {
    return errorResponse(c, error.status, error.code, error.message, error.details);
  }
  console.error(
    JSON.stringify({
      event: 'tasks.unhandled_error',
      requestId: c.get('requestId') ?? null,
      userId: c.get('userId') ?? null,
      errorName: error instanceof Error ? error.name : 'Error',
    }),
  );
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
}

export function createTasksRoutes(options: CreateTasksRoutesOptions = {}): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  app.use('*', async (c, next) => {
    const existingUserId = requireUserId(c);
    if (existingUserId !== null) {
      await next();
      return;
    }
    return requireAuth(c, next);
  });

  app.get('/', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const status = parseStatusQuery(c.req.query('status'));
    if (status === 'invalid') {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        'status must be one of proposed, todo, in_progress, done, dismissed',
      );
    }

    const includeArchived = parseIncludeArchivedQuery(c.req.query('includeArchived'));
    if (includeArchived === 'invalid') {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        'includeArchived must be a boolean (true/false)',
      );
    }

    const limit = parseLimitQuery(c.req.query('limit'));
    if (limit === 'invalid') {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        'limit must be an integer between 1 and 100',
      );
    }

    const noteId = c.req.query('noteId')?.trim() || undefined;

    try {
      const service = createTasksService({
        d1: c.env.DB,
        now: options.now,
      });
      const result = await service.listTasks(userId, {
        status,
        includeArchived,
        noteId,
        limit,
      });
      return c.json(result, 200);
    } catch (error) {
      return handleTasksError(c, error);
    }
  });

  app.get('/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const taskId = c.req.param('id').trim();
    if (taskId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Task id is required');
    }

    try {
      const service = createTasksService({
        d1: c.env.DB,
        now: options.now,
      });
      const task = await service.getTaskById(userId, taskId);
      if (!task) {
        return errorResponse(c, 404, 'NOT_FOUND', 'Task not found');
      }
      return c.json(task, 200);
    } catch (error) {
      return handleTasksError(c, error);
    }
  });

  app.post('/', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = CreateTaskPayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid task payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const service = createTasksService({
        d1: c.env.DB,
        now: options.now,
      });
      const created = await service.createTask(userId, parsed.data);
      const maxSeq = created.subtasks.reduce(
        (max, sub) => Math.max(max, sub.syncSeq),
        created.syncSeq,
      );
      scheduleSyncHint(c, userId, maxSeq, created.subtasks.length > 0 ? undefined : 'task');
      return c.json(created, 201);
    } catch (error) {
      return handleTasksError(c, error);
    }
  });

  app.patch('/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const taskId = c.req.param('id').trim();
    if (taskId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Task id is required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = UpdateTaskPayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid task update payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const service = createTasksService({
        d1: c.env.DB,
        now: options.now,
      });
      const updated = await service.updateTask(userId, taskId, parsed.data);
      scheduleSyncHint(c, userId, updated.syncSeq, 'task');
      return c.json(updated, 200);
    } catch (error) {
      return handleTasksError(c, error);
    }
  });

  app.delete('/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const taskId = c.req.param('id').trim();
    if (taskId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Task id is required');
    }

    try {
      const service = createTasksService({
        d1: c.env.DB,
        now: options.now,
      });
      const deleted = await service.deleteTask(userId, taskId);
      scheduleSyncHint(c, userId, deleted.syncSeq, 'task');
      return c.json(deleted, 200);
    } catch (error) {
      return handleTasksError(c, error);
    }
  });

  app.post('/:id/subtasks', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const taskId = c.req.param('id').trim();
    if (taskId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Task id is required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = CreateSubtaskInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid subtask payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const service = createTasksService({
        d1: c.env.DB,
        now: options.now,
      });
      const created = await service.addSubtask(userId, taskId, parsed.data);
      scheduleSyncHint(c, userId, created.syncSeq, 'subtask');
      return c.json(created, 201);
    } catch (error) {
      return handleTasksError(c, error);
    }
  });

  app.patch('/:id/subtasks/:subtaskId', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const taskId = c.req.param('id').trim();
    const subtaskId = c.req.param('subtaskId').trim();
    if (taskId.length === 0 || subtaskId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Task id and subtask id are required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = UpdateSubtaskInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid subtask update payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const service = createTasksService({
        d1: c.env.DB,
        now: options.now,
      });
      const updated = await service.updateSubtask(userId, taskId, subtaskId, parsed.data);
      scheduleSyncHint(c, userId, updated.syncSeq, 'subtask');
      return c.json(updated, 200);
    } catch (error) {
      return handleTasksError(c, error);
    }
  });

  app.delete('/:id/subtasks/:subtaskId', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const taskId = c.req.param('id').trim();
    const subtaskId = c.req.param('subtaskId').trim();
    if (taskId.length === 0 || subtaskId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Task id and subtask id are required');
    }

    try {
      const service = createTasksService({
        d1: c.env.DB,
        now: options.now,
      });
      const deleted = await service.deleteSubtask(userId, taskId, subtaskId);
      scheduleSyncHint(c, userId, deleted.syncSeq, 'subtask');
      return c.json(deleted, 200);
    } catch (error) {
      return handleTasksError(c, error);
    }
  });

  return app;
}
