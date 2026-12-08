import {
  type ApiErrorCode,
  type ApiErrorResponse,
  CreateInMindInputSchema,
  type InMindStatus,
  InMindStatusSchema,
  SnoozeInMindInputSchema,
  UpdateInMindInputSchema,
} from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContextEnv } from '../../env';
import { scheduleSyncHint } from '../../lib/sync-hint';
import { requireAuth } from '../auth';
import { InMindError, ScheduleInMindTodayInputSchema, createInMindService } from './service';

export interface CreateInMindRoutesOptions {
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

function parseStatusQuery(raw: string | undefined): InMindStatus | 'open' | undefined | 'invalid' {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  if (raw === 'open') {
    return 'open';
  }
  const parsed = InMindStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'invalid';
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

async function parseJsonBody(c: Context<AppContextEnv>): Promise<unknown | 'invalid_json'> {
  try {
    return await c.req.json<unknown>();
  } catch {
    return 'invalid_json';
  }
}

async function parseOptionalJsonBody(
  c: Context<AppContextEnv>,
): Promise<Record<string, unknown> | 'invalid_json'> {
  try {
    const rawText = await c.req.text();
    if (rawText.trim().length === 0) {
      return {};
    }
    const parsed: unknown = JSON.parse(rawText);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return 'invalid_json';
    }
    return parsed as Record<string, unknown>;
  } catch {
    return 'invalid_json';
  }
}

function handleInMindError(c: Context<AppContextEnv>, error: unknown): Response {
  if (error instanceof InMindError) {
    return errorResponse(c, error.status, error.code, error.message, error.details);
  }
  console.error(
    JSON.stringify({
      event: 'in_mind.unhandled_error',
      requestId: c.get('requestId') ?? null,
      userId: c.get('userId') ?? null,
      errorName: error instanceof Error ? error.name : 'Error',
    }),
  );
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
}

function buildService(c: Context<AppContextEnv>, options: CreateInMindRoutesOptions) {
  return createInMindService({
    d1: c.env.DB,
    userHub: c.env.USER_HUB,
    now: options.now,
  });
}

export function createInMindRoutes(options: CreateInMindRoutesOptions = {}): Hono<AppContextEnv> {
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
        'status must be open or one of proposed, active, snoozed, scheduled, done, archived, dismissed',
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

    try {
      const result = await buildService(c, options).list(userId, { status, limit });
      return c.json(result, 200);
    } catch (error) {
      return handleInMindError(c, error);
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

    const parsed = CreateInMindInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid in-mind item payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const created = await buildService(c, options).create(userId, parsed.data);
      scheduleSyncHint(c, userId, created.syncSeq, 'in_mind');
      return c.json(created, 201);
    } catch (error) {
      return handleInMindError(c, error);
    }
  });

  app.patch('/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const itemId = c.req.param('id').trim();
    if (itemId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'In-mind item id is required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = UpdateInMindInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid in-mind update payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const updated = await buildService(c, options).update(userId, itemId, parsed.data);
      scheduleSyncHint(c, userId, updated.syncSeq, 'in_mind');
      return c.json(updated, 200);
    } catch (error) {
      return handleInMindError(c, error);
    }
  });

  app.post('/:id/schedule-today', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const itemId = c.req.param('id').trim();
    if (itemId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'In-mind item id is required');
    }

    const rawBody = await parseOptionalJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = ScheduleInMindTodayInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid schedule-today payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const result = await buildService(c, options).scheduleToday(userId, itemId, parsed.data);
      scheduleSyncHint(c, userId, Math.max(result.item.syncSeq, result.task.syncSeq));
      return c.json(result, 200);
    } catch (error) {
      return handleInMindError(c, error);
    }
  });

  app.post('/:id/snooze', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const itemId = c.req.param('id').trim();
    if (itemId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'In-mind item id is required');
    }

    const rawBody = await parseOptionalJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = SnoozeInMindInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid snooze payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const updated = await buildService(c, options).snooze(userId, itemId, parsed.data);
      scheduleSyncHint(c, userId, updated.syncSeq, 'in_mind');
      return c.json(updated, 200);
    } catch (error) {
      return handleInMindError(c, error);
    }
  });

  app.post('/:id/complete', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const itemId = c.req.param('id').trim();
    if (itemId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'In-mind item id is required');
    }

    try {
      const updated = await buildService(c, options).complete(userId, itemId);
      scheduleSyncHint(c, userId, updated.syncSeq, 'in_mind');
      return c.json(updated, 200);
    } catch (error) {
      return handleInMindError(c, error);
    }
  });

  app.delete('/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const itemId = c.req.param('id').trim();
    if (itemId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'In-mind item id is required');
    }

    try {
      const deleted = await buildService(c, options).delete(userId, itemId);
      scheduleSyncHint(c, userId, deleted.syncSeq, 'in_mind');
      return c.json(deleted, 200);
    } catch (error) {
      return handleInMindError(c, error);
    }
  });

  return app;
}
