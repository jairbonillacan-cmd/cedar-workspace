import {
  type ApiErrorCode,
  type ApiErrorResponse,
  PushSubscriptionInputSchema,
  UpdateNotificationPreferencesInputSchema,
} from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContextEnv } from '../../env';
import { requireAuth } from '../auth';
import { NotificationsError, createNotificationsService } from './service';

export interface CreateNotificationsRoutesOptions {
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

function parseBooleanQuery(raw: string | undefined): boolean | 'invalid' {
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

async function parseJsonBody(c: Context<AppContextEnv>): Promise<unknown | 'invalid_json'> {
  try {
    return await c.req.json<unknown>();
  } catch {
    return 'invalid_json';
  }
}

function handleNotificationsError(c: Context<AppContextEnv>, error: unknown): Response {
  if (error instanceof NotificationsError) {
    return errorResponse(c, error.status, error.code, error.message, error.details);
  }
  console.error(
    JSON.stringify({
      event: 'notifications.unhandled_error',
      requestId: c.get('requestId') ?? null,
      userId: c.get('userId') ?? null,
      errorName: error instanceof Error ? error.name : 'Error',
    }),
  );
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
}

function buildService(c: Context<AppContextEnv>, options: CreateNotificationsRoutesOptions) {
  return createNotificationsService({
    d1: c.env.DB,
    vapidPublicKey: c.env.VAPID_PUBLIC_KEY,
    vapidPrivateKey: c.env.VAPID_PRIVATE_KEY,
    vapidSubject: c.env.VAPID_SUBJECT,
    appEnv: c.env.APP_ENV,
    apiUrl: c.env.API_URL,
    webUrl: c.env.WEB_URL,
    now: options.now,
  });
}

export function createNotificationsRoutes(
  options: CreateNotificationsRoutesOptions = {},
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

  app.get('/', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const unreadOnly = parseBooleanQuery(c.req.query('unreadOnly'));
    if (unreadOnly === 'invalid') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'unreadOnly must be a boolean (true/false)');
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
      const result = await buildService(c, options).listNotifications(userId, {
        unreadOnly,
        limit,
      });
      return c.json(result, 200);
    } catch (error) {
      return handleNotificationsError(c, error);
    }
  });

  app.post('/read-all', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    try {
      const result = await buildService(c, options).markAllRead(userId);
      return c.json(result, 200);
    } catch (error) {
      return handleNotificationsError(c, error);
    }
  });

  app.get('/vapid-public-key', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    try {
      const result = buildService(c, options).getVapidPublicKey();
      return c.json(result, 200);
    } catch (error) {
      return handleNotificationsError(c, error);
    }
  });

  app.get('/push-subscriptions', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    try {
      const result = await buildService(c, options).listPushSubscriptions(userId);
      return c.json(result, 200);
    } catch (error) {
      return handleNotificationsError(c, error);
    }
  });

  app.post('/push-subscriptions', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = PushSubscriptionInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid push subscription payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const created = await buildService(c, options).registerPushSubscription(userId, parsed.data);
      return c.json(created, 201);
    } catch (error) {
      return handleNotificationsError(c, error);
    }
  });

  app.delete('/push-subscriptions/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const subscriptionId = c.req.param('id').trim();
    if (subscriptionId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Push subscription id is required');
    }

    try {
      const deleted = await buildService(c, options).deletePushSubscription(userId, subscriptionId);
      return c.json(deleted, 200);
    } catch (error) {
      return handleNotificationsError(c, error);
    }
  });

  app.get('/preferences', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    try {
      const prefs = await buildService(c, options).getPreferences(userId);
      return c.json(prefs, 200);
    } catch (error) {
      return handleNotificationsError(c, error);
    }
  });

  app.patch('/preferences', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = UpdateNotificationPreferencesInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid preferences payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const prefs = await buildService(c, options).updatePreferences(userId, parsed.data);
      return c.json(prefs, 200);
    } catch (error) {
      return handleNotificationsError(c, error);
    }
  });

  app.post('/:id/read', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const notificationId = c.req.param('id').trim();
    if (notificationId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Notification id is required');
    }

    try {
      const updated = await buildService(c, options).markRead(userId, notificationId);
      return c.json(updated, 200);
    } catch (error) {
      return handleNotificationsError(c, error);
    }
  });

  app.post('/:id/dismiss', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const notificationId = c.req.param('id').trim();
    if (notificationId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Notification id is required');
    }

    try {
      const updated = await buildService(c, options).dismiss(userId, notificationId);
      return c.json(updated, 200);
    } catch (error) {
      return handleNotificationsError(c, error);
    }
  });

  return app;
}
