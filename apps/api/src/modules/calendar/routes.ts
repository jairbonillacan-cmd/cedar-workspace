import type { ApiErrorCode, ApiErrorResponse, CalendarEvent } from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContextEnv } from '../../env';
import { safeWaitUntil, scheduleSyncHint } from '../../lib/sync-hint';
import { requireAuth } from '../auth';
import { createCalendarConnectionsService } from './connections';
import {
  type CreateCalendarConnectionRoutesOptions,
  createCalendarConnectionRoutes,
} from './connections-routes';
import {
  CalendarError,
  CreateCalendarEventInputSchema,
  MAX_LIST_EVENTS_LIMIT,
  UpdateCalendarEventInputSchema,
  createCalendarService,
} from './service';

export interface CreateCalendarRoutesOptions {
  now?: () => Date;
  connections?: CreateCalendarConnectionRoutesOptions;
}

function parseEventsLimitQuery(raw: string | undefined): number | undefined | 'invalid' {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  if (!/^\d+$/.test(raw)) {
    return 'invalid';
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_LIST_EVENTS_LIMIT) {
    return 'invalid';
  }
  return parsed;
}

function scheduleGooglePush(
  c: Context<AppContextEnv>,
  options: CreateCalendarRoutesOptions,
  userId: string,
  event: CalendarEvent,
  op: 'upsert' | 'delete',
): void {
  if (!c.env.TOKEN_ENCRYPTION_KEY?.trim() || !c.env.GOOGLE_CLIENT_ID?.trim()) {
    return;
  }
  const connectionsService = createCalendarConnectionsService({
    d1: c.env.DB,
    env: c.env,
    fetch: options.connections?.fetch,
    googleAdapter: options.connections?.googleAdapter,
    now: options.connections?.now ?? options.now,
    callbackPath: options.connections?.callbackPath,
    webhookPath: options.connections?.webhookPath,
    googleRedirectUri: options.connections?.googleRedirectUri,
    googleWebhookUrl: options.connections?.googleWebhookUrl,
  });
  safeWaitUntil(c, connectionsService.pushEventToGoogleConnections(userId, event, op));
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

async function parseJsonBody(c: Context<AppContextEnv>): Promise<unknown | 'invalid_json'> {
  try {
    return await c.req.json<unknown>();
  } catch {
    return 'invalid_json';
  }
}

function handleCalendarError(c: Context<AppContextEnv>, error: unknown): Response {
  if (error instanceof CalendarError) {
    return errorResponse(c, error.status, error.code, error.message, error.details);
  }
  console.error(
    JSON.stringify({
      event: 'calendar.unhandled_error',
      requestId: c.get('requestId') ?? null,
      userId: c.get('userId') ?? null,
      errorName: error instanceof Error ? error.name : 'Error',
    }),
  );
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
}

export function createCalendarRoutes(
  options: CreateCalendarRoutesOptions = {},
): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  app.use('*', async (c, next) => {
    const existingUserId = requireUserId(c);
    if (existingUserId !== null) {
      await next();
      return;
    }
    return requireAuth(c, next);
  });

  app.get('/events', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const from = c.req.query('from')?.trim() || undefined;
    const to = c.req.query('to')?.trim() || undefined;
    const limit = parseEventsLimitQuery(c.req.query('limit'));
    if (limit === 'invalid') {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        `limit must be an integer between 1 and ${MAX_LIST_EVENTS_LIMIT}`,
      );
    }

    try {
      const service = createCalendarService({
        d1: c.env.DB,
        now: options.now,
      });
      const result = await service.listEvents(userId, { from, to, limit });
      return c.json(result, 200);
    } catch (error) {
      return handleCalendarError(c, error);
    }
  });

  app.get('/events/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const eventId = c.req.param('id').trim();
    if (eventId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Calendar event id is required');
    }

    try {
      const service = createCalendarService({
        d1: c.env.DB,
        now: options.now,
      });
      const event = await service.getEventById(userId, eventId);
      if (!event) {
        return errorResponse(c, 404, 'NOT_FOUND', 'Calendar event not found');
      }
      return c.json(event, 200);
    } catch (error) {
      return handleCalendarError(c, error);
    }
  });

  app.post('/events', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = CreateCalendarEventInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid calendar event payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const service = createCalendarService({
        d1: c.env.DB,
        now: options.now,
      });
      const created = await service.createEvent(userId, parsed.data);
      scheduleSyncHint(c, userId, created.syncSeq, 'calendar_event');
      scheduleGooglePush(c, options, userId, created, 'upsert');
      return c.json(created, 201);
    } catch (error) {
      return handleCalendarError(c, error);
    }
  });

  app.patch('/events/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const eventId = c.req.param('id').trim();
    if (eventId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Calendar event id is required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = UpdateCalendarEventInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid calendar event update payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const service = createCalendarService({
        d1: c.env.DB,
        now: options.now,
      });
      const updated = await service.updateEvent(userId, eventId, parsed.data);
      scheduleSyncHint(c, userId, updated.syncSeq, 'calendar_event');
      scheduleGooglePush(c, options, userId, updated, 'upsert');
      return c.json(updated, 200);
    } catch (error) {
      return handleCalendarError(c, error);
    }
  });

  app.delete('/events/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const eventId = c.req.param('id').trim();
    if (eventId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Calendar event id is required');
    }

    try {
      const service = createCalendarService({
        d1: c.env.DB,
        now: options.now,
      });
      const existingBeforeDelete = await service.getEventById(userId, eventId);
      const deleted = await service.deleteEvent(userId, eventId);
      scheduleSyncHint(c, userId, deleted.syncSeq, 'calendar_event');
      if (existingBeforeDelete) {
        scheduleGooglePush(c, options, userId, existingBeforeDelete, 'delete');
      }
      return c.json(deleted, 200);
    } catch (error) {
      return handleCalendarError(c, error);
    }
  });

  app.get('/free-busy', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const from = c.req.query('from')?.trim();
    const to = c.req.query('to')?.trim();
    if (!from || !to) {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        'Both from and to ISO-8601 query parameters are required',
      );
    }

    try {
      const service = createCalendarService({
        d1: c.env.DB,
        now: options.now,
      });
      const result = await service.getFreeBusy(userId, { from, to });
      return c.json(result, 200);
    } catch (error) {
      return handleCalendarError(c, error);
    }
  });

  app.route(
    '/connections',
    createCalendarConnectionRoutes({
      ...options.connections,
      now: options.connections?.now ?? options.now,
    }),
  );

  return app;
}
