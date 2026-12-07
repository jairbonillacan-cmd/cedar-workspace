import type { ApiErrorCode, ApiErrorResponse } from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { AppContextEnv } from '../../env';
import {
  type FetchLike,
  type GoogleCalendarAdapter,
  verifyOAuthState,
} from '../../integrations/calendar';
import { requireAuth } from '../auth';
import {
  DEFAULT_CALENDAR_RETURN_URL,
  createCalendarConnectionsService,
  sanitizeReturnUrl,
} from './connections';
import { CalendarError } from './service';

export interface CreateCalendarConnectionRoutesOptions {
  now?: () => Date;
  fetch?: FetchLike;
  googleAdapter?: GoogleCalendarAdapter;
  callbackPath?: string;
  webhookPath?: string;
  googleRedirectUri?: string;
  googleWebhookUrl?: string;
}

export type CreateGoogleCalendarPublicRoutesOptions = CreateCalendarConnectionRoutesOptions;

const StartGoogleConnectBodySchema = z
  .object({
    returnUrl: z.string().max(512).optional(),
  })
  .optional();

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

function handleCalendarConnectionError(c: Context<AppContextEnv>, error: unknown): Response {
  if (error instanceof CalendarError) {
    return errorResponse(c, error.status, error.code, error.message, error.details);
  }
  console.error(
    JSON.stringify({
      event: 'calendar.connections.unhandled_error',
      requestId: c.get('requestId') ?? null,
      userId: c.get('userId') ?? null,
      errorName: error instanceof Error ? error.name : 'Error',
    }),
  );
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
}

function buildWebCalendarRedirectUrl(
  webUrl: string | undefined,
  rawReturnUrl: string | undefined | null,
  status: 'connected' | 'error',
): string {
  const baseRaw = webUrl?.trim() || 'http://localhost:5173';
  const baseOrigin = baseRaw.replace(/\/+$/, '');
  const safePath = sanitizeReturnUrl(rawReturnUrl, DEFAULT_CALENDAR_RETURN_URL);
  const baseUrl = new URL(`${baseOrigin}/`);
  const target = new URL(safePath, baseUrl);
  if (target.origin !== baseUrl.origin) {
    const fallback = new URL(DEFAULT_CALENDAR_RETURN_URL, baseUrl);
    fallback.searchParams.set('calendar', status);
    return fallback.toString();
  }
  target.searchParams.set('calendar', status);
  return target.toString();
}

const MAX_CONNECT_BODY_BYTES = 4_096;

async function parseOptionalJsonBody(
  c: Context<AppContextEnv>,
): Promise<unknown | 'empty' | 'invalid_json'> {
  const contentLengthHeader = c.req.header('content-length');
  if (contentLengthHeader !== undefined) {
    const parsedLength = Number(contentLengthHeader);
    if (Number.isFinite(parsedLength) && parsedLength === 0) {
      return 'empty';
    }
    if (Number.isFinite(parsedLength) && parsedLength > MAX_CONNECT_BODY_BYTES) {
      return 'invalid_json';
    }
  }
  if (!c.req.raw.body) {
    return 'empty';
  }
  const rawText = await c.req.text();
  if (rawText.trim().length === 0) {
    return 'empty';
  }
  if (rawText.length > MAX_CONNECT_BODY_BYTES) {
    return 'invalid_json';
  }
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    return 'invalid_json';
  }
}

/**
 * Authenticated sub-router intended to be mounted at `/v1/calendar/connections`.
 * Routes:
 * - `GET /` — list connections without exposing encrypted or plaintext tokens
 * - `POST /google/connect` — create HMAC-signed Google OAuth incremental-consent URL
 * - `POST /:id/sync` — run incremental sync for an owned connection
 * - `DELETE /:id` — revoke token best-effort and soft-delete an owned connection
 */
export function createCalendarConnectionRoutes(
  options: CreateCalendarConnectionRoutesOptions = {},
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

    try {
      const service = createCalendarConnectionsService({
        d1: c.env.DB,
        env: c.env,
        fetch: options.fetch,
        googleAdapter: options.googleAdapter,
        now: options.now,
        callbackPath: options.callbackPath,
        webhookPath: options.webhookPath,
        googleRedirectUri: options.googleRedirectUri,
        googleWebhookUrl: options.googleWebhookUrl,
      });
      const result = await service.listConnections(userId);
      return c.json(result, 200);
    } catch (error) {
      return handleCalendarConnectionError(c, error);
    }
  });

  app.post('/google/connect', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawBody = await parseOptionalJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = StartGoogleConnectBodySchema.safeParse(
      rawBody === 'empty' ? undefined : rawBody,
    );
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid connect payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const service = createCalendarConnectionsService({
        d1: c.env.DB,
        env: c.env,
        fetch: options.fetch,
        googleAdapter: options.googleAdapter,
        now: options.now,
        callbackPath: options.callbackPath,
        webhookPath: options.webhookPath,
        googleRedirectUri: options.googleRedirectUri,
        googleWebhookUrl: options.googleWebhookUrl,
      });
      const result = await service.startGoogleConnect(userId, parsed.data?.returnUrl);
      return c.json(result, 200);
    } catch (error) {
      return handleCalendarConnectionError(c, error);
    }
  });

  app.post('/:id/sync', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const connectionId = c.req.param('id').trim();
    if (connectionId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Calendar connection id is required');
    }

    try {
      const service = createCalendarConnectionsService({
        d1: c.env.DB,
        env: c.env,
        fetch: options.fetch,
        googleAdapter: options.googleAdapter,
        now: options.now,
        callbackPath: options.callbackPath,
        webhookPath: options.webhookPath,
        googleRedirectUri: options.googleRedirectUri,
        googleWebhookUrl: options.googleWebhookUrl,
      });
      const result = await service.syncConnection(userId, connectionId);
      return c.json(
        {
          ...result,
          syncedEvents: result.created + result.updated,
          deletedEvents: result.cancelled,
        },
        200,
      );
    } catch (error) {
      return handleCalendarConnectionError(c, error);
    }
  });

  app.delete('/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const connectionId = c.req.param('id').trim();
    if (connectionId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Calendar connection id is required');
    }

    try {
      const service = createCalendarConnectionsService({
        d1: c.env.DB,
        env: c.env,
        fetch: options.fetch,
        googleAdapter: options.googleAdapter,
        now: options.now,
        callbackPath: options.callbackPath,
        webhookPath: options.webhookPath,
        googleRedirectUri: options.googleRedirectUri,
        googleWebhookUrl: options.googleWebhookUrl,
      });
      const result = await service.disconnectConnection(userId, connectionId);
      return c.json({ ...result, deleted: true }, 200);
    } catch (error) {
      return handleCalendarConnectionError(c, error);
    }
  });

  return app;
}

/**
 * Public sub-router for Google OAuth callbacks and Google Calendar webhook notifications.
 * Routes:
 * - `GET /google/callback` — verifies HMAC state, completes OAuth exchange + initial sync, redirects 302
 * - `POST /webhooks/google-calendar` — verifies `X-Goog-Channel-Id` + `X-Goog-Channel-Token`, returns 200/401
 */
export function createGoogleCalendarPublicRoutes(
  options: CreateGoogleCalendarPublicRoutesOptions = {},
): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  app.get('/google/callback', async (c) => {
    const code = c.req.query('code')?.trim() ?? '';
    const state = c.req.query('state')?.trim() ?? '';
    const oauthError = c.req.query('error')?.trim() ?? '';

    let safeReturnUrl = DEFAULT_CALENDAR_RETURN_URL;
    const tokenKey = c.env.TOKEN_ENCRYPTION_KEY?.trim();
    if (state.length > 0 && tokenKey) {
      const nowMs = (options.now ? options.now() : new Date()).getTime();
      const verified = await verifyOAuthState(state, tokenKey, nowMs);
      if (verified.valid) {
        safeReturnUrl = sanitizeReturnUrl(verified.payload.returnUrl, DEFAULT_CALENDAR_RETURN_URL);
      }
    }

    if (oauthError.length > 0 || code.length === 0 || state.length === 0) {
      return c.redirect(buildWebCalendarRedirectUrl(c.env.WEB_URL, safeReturnUrl, 'error'), 302);
    }

    try {
      const service = createCalendarConnectionsService({
        d1: c.env.DB,
        env: c.env,
        fetch: options.fetch,
        googleAdapter: options.googleAdapter,
        now: options.now,
        callbackPath: options.callbackPath,
        webhookPath: options.webhookPath,
        googleRedirectUri: options.googleRedirectUri,
        googleWebhookUrl: options.googleWebhookUrl,
      });
      const result = await service.handleGoogleCallback({ code, state });
      return c.redirect(
        buildWebCalendarRedirectUrl(c.env.WEB_URL, result.returnUrl, 'connected'),
        302,
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'calendar.google.callback_failed',
          requestId: c.get('requestId') ?? null,
          errorName: error instanceof Error ? error.name : 'Error',
        }),
      );
      return c.redirect(buildWebCalendarRedirectUrl(c.env.WEB_URL, safeReturnUrl, 'error'), 302);
    }
  });

  app.post('/webhooks/google-calendar', async (c) => {
    const channelId = c.req.header('X-Goog-Channel-Id')?.trim() ?? '';
    const channelToken = c.req.header('X-Goog-Channel-Token')?.trim() ?? '';
    const resourceState = c.req.header('X-Goog-Resource-State')?.trim() || undefined;

    if (channelId.length === 0 || channelToken.length === 0) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Invalid webhook channel credentials');
    }

    try {
      const service = createCalendarConnectionsService({
        d1: c.env.DB,
        env: c.env,
        fetch: options.fetch,
        googleAdapter: options.googleAdapter,
        now: options.now,
        callbackPath: options.callbackPath,
        webhookPath: options.webhookPath,
        googleRedirectUri: options.googleRedirectUri,
        googleWebhookUrl: options.googleWebhookUrl,
      });
      const result = await service.handleGoogleWebhook({
        channelId,
        channelToken,
        resourceState,
      });

      if (!result.accepted) {
        return errorResponse(c, 401, 'UNAUTHORIZED', 'Invalid webhook channel credentials');
      }

      return c.json(
        {
          received: true as const,
          synced: result.synced,
          connectionId: result.connectionId,
          resourceState: result.resourceState,
        },
        200,
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'calendar.google.webhook_failed',
          requestId: c.get('requestId') ?? null,
          errorName: error instanceof Error ? error.name : 'Error',
        }),
      );
      return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
    }
  });

  return app;
}
