import {
  type ApiErrorCode,
  type ApiErrorResponse,
  UpdateCalendarConnectionInputSchema,
} from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { AppContextEnv } from '../../env';
import {
  type FetchLike,
  type GoogleCalendarAdapter,
  verifyOAuthState,
} from '../../integrations/calendar';
import { safeWaitUntil } from '../../lib/sync-hint';
import { parseAllowedOrigins, resolveAppEnv } from '../../middleware/security';
import { createAuth, requireAuth } from '../auth';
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

const GOOGLE_OAUTH_NONCE_COOKIE = 'cedar_gcal_oauth_nonce';
const GOOGLE_OAUTH_NONCE_TTL_SECONDS = 600;

function isSecureCookieContext(requestUrl: string, appEnv?: string): boolean {
  return requestUrl.startsWith('https://') || resolveAppEnv(appEnv) !== 'development';
}

function buildOAuthNonceCookieHeader(
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  const parts = [
    `${GOOGLE_OAUTH_NONCE_COOKIE}=${encodeURIComponent(value)}`,
    'Path=/api/calendar/google/callback',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function readCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }
  const targetPrefix = `${name}=`;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(targetPrefix)) {
      try {
        return decodeURIComponent(trimmed.slice(targetPrefix.length).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function buildWebCalendarRedirectUrl(
  webUrl: string | undefined,
  appEnv: string | undefined,
  rawReturnUrl: string | undefined | null,
  status: 'connected' | 'error',
): string {
  const allowedOrigins = parseAllowedOrigins(webUrl, appEnv);
  const firstOrigin = allowedOrigins.values().next().value;
  const baseOrigin = (firstOrigin ?? 'http://localhost:5173').replace(/\/+$/, '');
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
 * - `GET /:id/calendars` — list writable Google Calendars for an owned connection
 * - `PATCH /:id` — switch selected calendar, clear sync_token, and re-sync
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
      const tokenKey = c.env.TOKEN_ENCRYPTION_KEY?.trim();
      if (tokenKey) {
        const nowMs = (options.now ? options.now() : new Date()).getTime();
        const verified = await verifyOAuthState(result.state, tokenKey, nowMs);
        if (verified.valid) {
          c.header(
            'Set-Cookie',
            buildOAuthNonceCookieHeader(
              verified.payload.nonce,
              GOOGLE_OAUTH_NONCE_TTL_SECONDS,
              isSecureCookieContext(c.req.url, c.env.APP_ENV),
            ),
          );
        }
      }
      return c.json(result, 200);
    } catch (error) {
      return handleCalendarConnectionError(c, error);
    }
  });

  app.get('/:id/calendars', async (c) => {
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
      const result = await service.listConnectionCalendars(userId, connectionId);
      return c.json(result, 200);
    } catch (error) {
      return handleCalendarConnectionError(c, error);
    }
  });

  app.patch('/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const connectionId = c.req.param('id').trim();
    if (connectionId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Calendar connection id is required');
    }

    const rawBody = await parseOptionalJsonBody(c);
    if (rawBody === 'invalid_json' || rawBody === 'empty') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = UpdateCalendarConnectionInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        'Invalid calendar connection update payload',
        {
          issues: parsed.error.flatten(),
        },
      );
    }

    try {
      const service = createCalendarConnectionsService({
        d1: c.env.DB,
        env: c.env,
        userHub: c.env.USER_HUB,
        waitUntil: (promise) => safeWaitUntil(c, promise),
        fetch: options.fetch,
        googleAdapter: options.googleAdapter,
        now: options.now,
        callbackPath: options.callbackPath,
        webhookPath: options.webhookPath,
        googleRedirectUri: options.googleRedirectUri,
        googleWebhookUrl: options.googleWebhookUrl,
      });
      const updated = await service.updateConnection(userId, connectionId, parsed.data);
      return c.json(updated, 200);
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
        userHub: c.env.USER_HUB,
        waitUntil: (promise) => safeWaitUntil(c, promise),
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
    const secureCookie = isSecureCookieContext(c.req.url, c.env.APP_ENV);
    const clearNonceCookie = () => {
      c.header('Set-Cookie', buildOAuthNonceCookieHeader('', 0, secureCookie));
    };

    let safeReturnUrl = DEFAULT_CALENDAR_RETURN_URL;
    let verifiedStatePayload: { userId: string; returnUrl: string; nonce: string } | null = null;
    const tokenKey = c.env.TOKEN_ENCRYPTION_KEY?.trim();
    if (state.length > 0 && tokenKey) {
      const nowMs = (options.now ? options.now() : new Date()).getTime();
      const verified = await verifyOAuthState(state, tokenKey, nowMs);
      if (verified.valid) {
        verifiedStatePayload = verified.payload;
        safeReturnUrl = sanitizeReturnUrl(verified.payload.returnUrl, DEFAULT_CALENDAR_RETURN_URL);
      }
    }

    clearNonceCookie();

    if (
      oauthError.length > 0 ||
      code.length === 0 ||
      state.length === 0 ||
      verifiedStatePayload === null
    ) {
      return c.redirect(
        buildWebCalendarRedirectUrl(c.env.WEB_URL, c.env.APP_ENV, safeReturnUrl, 'error'),
        302,
      );
    }

    // Bind callback to the browser that initiated OAuth via HttpOnly SameSite=Lax nonce cookie
    // AND verify the active authenticated user matches the signed state userId (anti-CSRF / anti-account-hijack).
    const cookieNonce = readCookieValue(c.req.header('cookie'), GOOGLE_OAUTH_NONCE_COOKIE);
    if (!cookieNonce || !constantTimeEqualStrings(cookieNonce, verifiedStatePayload.nonce)) {
      console.warn(
        JSON.stringify({
          event: 'calendar.google.callback_csrf_blocked',
          reason: 'nonce_mismatch',
          requestId: c.get('requestId') ?? null,
        }),
      );
      return c.redirect(
        buildWebCalendarRedirectUrl(c.env.WEB_URL, c.env.APP_ENV, safeReturnUrl, 'error'),
        302,
      );
    }

    let authenticatedUserId = requireUserId(c);
    if (!authenticatedUserId) {
      try {
        const auth = createAuth(c.env);
        const sessionData = await auth.api.getSession({
          headers: c.req.raw.headers,
        });
        authenticatedUserId = sessionData?.user?.id ?? null;
      } catch {
        authenticatedUserId = null;
      }
    }

    if (!authenticatedUserId || authenticatedUserId !== verifiedStatePayload.userId) {
      console.warn(
        JSON.stringify({
          event: 'calendar.google.callback_csrf_blocked',
          reason: 'session_user_mismatch',
          requestId: c.get('requestId') ?? null,
        }),
      );
      return c.redirect(
        buildWebCalendarRedirectUrl(c.env.WEB_URL, c.env.APP_ENV, safeReturnUrl, 'error'),
        302,
      );
    }

    try {
      const service = createCalendarConnectionsService({
        d1: c.env.DB,
        env: c.env,
        userHub: c.env.USER_HUB,
        waitUntil: (promise) => safeWaitUntil(c, promise),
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
        buildWebCalendarRedirectUrl(c.env.WEB_URL, c.env.APP_ENV, result.returnUrl, 'connected'),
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
      return c.redirect(
        buildWebCalendarRedirectUrl(c.env.WEB_URL, c.env.APP_ENV, safeReturnUrl, 'error'),
        302,
      );
    }
  });

  app.post('/webhooks/google-calendar', async (c) => {
    const channelId = c.req.header('X-Goog-Channel-Id')?.trim() ?? '';
    const channelToken = c.req.header('X-Goog-Channel-Token')?.trim() ?? '';
    const resourceState = c.req.header('X-Goog-Resource-State')?.trim() || undefined;
    const resourceId = c.req.header('X-Goog-Resource-Id')?.trim() || undefined;

    if (channelId.length === 0 || channelToken.length === 0) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Invalid webhook channel credentials');
    }

    try {
      const service = createCalendarConnectionsService({
        d1: c.env.DB,
        env: c.env,
        userHub: c.env.USER_HUB,
        waitUntil: (promise) => safeWaitUntil(c, promise),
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
        resourceId,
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
