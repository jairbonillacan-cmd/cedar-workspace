import type { ApiErrorCode, ApiErrorResponse } from '@cedar/domain';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContextEnv } from './env';
import {
  createStructuredLoggerMiddleware,
  extractSafePathname,
  requestIdMiddleware,
} from './middleware/observability';
import {
  corsMiddleware,
  csrfProtectionMiddleware,
  securityHeadersMiddleware,
} from './middleware/security';
import { type CreateAccountRoutesOptions, createAccountRoutes } from './modules/account';
import { type AiServiceDeps, createAiRoutes } from './modules/ai';
import {
  type CreateAttachmentsRoutesOptions,
  createAttachmentsRoutes,
} from './modules/attachments';
import {
  type AuthRoutesOptions,
  createAuthRoutes,
  createInMemoryRateLimiter,
  getClientIp,
  requireAuth,
} from './modules/auth';
import {
  type CreateCalendarRoutesOptions,
  type CreateGoogleCalendarPublicRoutesOptions,
  createCalendarRoutes,
  createGoogleCalendarPublicRoutes,
} from './modules/calendar';
import { createCreditsRoutes } from './modules/credits';
import { type CreateInMindRoutesOptions, createInMindRoutes } from './modules/in-mind';
import { type CreateNotesRoutesOptions, createNotesRoutes } from './modules/notes';
import {
  type CreateNotificationsRoutesOptions,
  createNotificationsRoutes,
} from './modules/notifications';
import { createSearchRoutes } from './modules/search';
import { createSyncRoutes } from './modules/sync';
import { type CreateTasksRoutesOptions, createTasksRoutes } from './modules/tasks';

export const API_SERVICE_NAME = 'cedar-api';

const PRESIGNED_UPLOAD_PATH_REGEX = /^\/v1\/attachments\/[^/]+\/upload$/;
const MAX_AUTH_BODY_BYTES = 64 * 1024;
const MAX_CALENDAR_PUBLIC_BODY_BYTES = 64 * 1024;
const MAX_API_JSON_BODY_BYTES = 2 * 1024 * 1024;
const RATE_LIMIT_WINDOW_MS = 60_000;
const ACCOUNT_EXPORT_RATE_LIMIT_WINDOW_MS = 5 * 60_000;
const ACCOUNT_DELETE_RATE_LIMIT_WINDOW_MS = 15 * 60_000;

export interface CreateAppOptions {
  auth?: AuthRoutesOptions;
  notes?: CreateNotesRoutesOptions;
  attachments?: CreateAttachmentsRoutesOptions;
  ai?: AiServiceDeps;
  tasks?: CreateTasksRoutesOptions;
  calendar?: CreateCalendarRoutesOptions;
  calendarPublic?: CreateGoogleCalendarPublicRoutesOptions;
  inMind?: CreateInMindRoutesOptions;
  notifications?: CreateNotificationsRoutesOptions;
  account?: CreateAccountRoutesOptions;
  now?: () => Date;
}

function isPresignedAttachmentUpload(method: string, path: string): boolean {
  return method === 'PUT' && PRESIGNED_UPLOAD_PATH_REGEX.test(path);
}

function buildErrorResponse(
  c: Context<AppContextEnv>,
  status: ContentfulStatusCode,
  code: ApiErrorCode,
  message: string,
): Response {
  const requestId = c.get('requestId');
  const body: ApiErrorResponse = {
    error: {
      code,
      message,
      ...(requestId ? { requestId } : {}),
    },
  };
  return c.json(body, status);
}

function mapClientStatusToErrorCode(status: number): ApiErrorCode {
  switch (status) {
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 429:
      return 'RATE_LIMITED';
    default:
      return 'VALIDATION_ERROR';
  }
}

/**
 * Builds the complete Cedar Hono API application with observability, strict CORS,
 * security headers, BetterAuth routes, and authenticated `/v1/*` domain routes
 * (exempting HMAC-signed `PUT /v1/attachments/:id/upload` from session cookies).
 */
export function createApp(options: CreateAppOptions = {}) {
  const app = new Hono<AppContextEnv>();
  const getNow = options.now ?? (() => new Date());

  // Global middleware pipeline: Request ID -> Structured JSON logger -> Security headers -> Strict CORS
  app.use('*', requestIdMiddleware);
  app.use('*', createStructuredLoggerMiddleware({ now: () => getNow().getTime() }));
  app.use('*', securityHeadersMiddleware);
  app.use('*', corsMiddleware);

  // Public health check
  app.get('/health', (c) => {
    return c.json(
      {
        status: 'ok' as const,
        service: API_SERVICE_NAME,
        timestamp: getNow().toISOString(),
      },
      200,
    );
  });

  const authBodyLimit = bodyLimit({
    maxSize: MAX_AUTH_BODY_BYTES,
    onError: (c) => buildErrorResponse(c, 413, 'VALIDATION_ERROR', 'Request payload too large'),
  });
  const publicCalendarBodyLimit = bodyLimit({
    maxSize: MAX_CALENDAR_PUBLIC_BODY_BYTES,
    onError: (c) => buildErrorResponse(c, 413, 'VALIDATION_ERROR', 'Request payload too large'),
  });
  const apiJsonBodyLimit = bodyLimit({
    maxSize: MAX_API_JSON_BODY_BYTES,
    onError: (c) => buildErrorResponse(c, 413, 'VALIDATION_ERROR', 'Request payload too large'),
  });

  // Per-isolate sliding-window rate limiters (deterministic via `options.now` in tests).
  // Cloudflare WAF Rate Limiting rules serve as the global multi-PoP backstop in production.
  const nowMs = () => getNow().getTime();
  const userRateKey = (prefix: string) => (c: Context<AppContextEnv>) =>
    `${prefix}:${c.get('userId') ?? getClientIp(c.req.raw.headers, c.env?.APP_ENV)}`;
  const aiRateLimiter = createInMemoryRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxRequests: 60,
    now: nowMs,
    keyGenerator: userRateKey('ai'),
  });
  const searchRateLimiter = createInMemoryRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxRequests: 120,
    now: nowMs,
    keyGenerator: userRateKey('search'),
  });
  const syncPushRateLimiter = createInMemoryRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxRequests: 120,
    now: nowMs,
    keyGenerator: userRateKey('sync-push'),
  });
  const syncPullRateLimiter = createInMemoryRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxRequests: 180,
    now: nowMs,
    keyGenerator: userRateKey('sync-pull'),
  });
  const syncWsRateLimiter = createInMemoryRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxRequests: 30,
    now: nowMs,
    keyGenerator: userRateKey('sync-ws'),
  });
  const presignRateLimiter = createInMemoryRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxRequests: 60,
    now: nowMs,
    keyGenerator: userRateKey('presign'),
  });
  const attachmentUploadRateLimiter = createInMemoryRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxRequests: 60,
    now: nowMs,
    keyGenerator: (c) => `att-upload:${getClientIp(c.req.raw.headers, c.env?.APP_ENV)}`,
  });
  const attachmentContentRateLimiter = createInMemoryRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxRequests: 120,
    now: nowMs,
    keyGenerator: userRateKey('att-content'),
  });
  const calendarConnectionsRateLimiter = createInMemoryRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxRequests: 20,
    now: nowMs,
    keyGenerator: userRateKey('cal-connections'),
  });
  const accountExportRateLimiter = createInMemoryRateLimiter({
    windowMs: ACCOUNT_EXPORT_RATE_LIMIT_WINDOW_MS,
    maxRequests: 5,
    now: nowMs,
    keyGenerator: userRateKey('account-export'),
  });
  const accountDeleteRateLimiter = createInMemoryRateLimiter({
    windowMs: ACCOUNT_DELETE_RATE_LIMIT_WINDOW_MS,
    maxRequests: 5,
    now: nowMs,
    keyGenerator: userRateKey('account-delete'),
  });
  const calendarWebhookRateLimiter = createInMemoryRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxRequests: 120,
    now: nowMs,
    keyGenerator: (c) => `cal-webhook:${getClientIp(c.req.raw.headers, c.env?.APP_ENV)}`,
  });
  const calendarGoogleCallbackRateLimiter = createInMemoryRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxRequests: 30,
    now: nowMs,
    keyGenerator: (c) => `cal-oauth-cb:${getClientIp(c.req.raw.headers, c.env?.APP_ENV)}`,
  });

  // BetterAuth routes mounted at `/api/auth` so BetterAuth receives full `/api/auth/*` URLs
  app.use('/api/auth/*', authBodyLimit);
  app.route('/api/auth', createAuthRoutes(options.auth));

  // Public Google Calendar OAuth callback & webhook routes (verified via HMAC state + nonce cookie / channel token)
  app.use('/api/calendar/*', publicCalendarBodyLimit);
  app.use('/api/calendar/google/callback', calendarGoogleCallbackRateLimiter);
  app.use('/api/calendar/webhooks/google-calendar', calendarWebhookRateLimiter);
  app.route(
    '/api/calendar',
    createGoogleCalendarPublicRoutes({
      ...options.calendarPublic,
      now: options.calendarPublic?.now ?? options.now,
    }),
  );

  // Protect all `/v1/*` routes behind BetterAuth session middleware + CSRF guard + body limit EXCEPT
  // `PUT /v1/attachments/:id/upload`, which is authorized via constant-time HMAC `?token=` and streams with its own limiter.
  app.use('/v1/*', async (c, next) => {
    if (isPresignedAttachmentUpload(c.req.method, c.req.path)) {
      await next();
      return;
    }
    return apiJsonBodyLimit(c, next);
  });

  app.use('/v1/*', async (c, next) => {
    if (isPresignedAttachmentUpload(c.req.method, c.req.path)) {
      await next();
      return;
    }
    return requireAuth(c, next);
  });

  app.use('/v1/*', async (c, next) => {
    if (isPresignedAttachmentUpload(c.req.method, c.req.path)) {
      await next();
      return;
    }
    return csrfProtectionMiddleware(c, next);
  });

  app.use('/v1/ai/*', aiRateLimiter);
  // In Hono, `/v1/search/*` matches `/v1/search`, `/v1/search/`, and any subpath once (no double-counting).
  app.use('/v1/search/*', searchRateLimiter);
  app.use('/v1/sync/push/*', syncPushRateLimiter);
  app.use('/v1/sync/pull/*', syncPullRateLimiter);
  app.use('/v1/sync/ws/*', syncWsRateLimiter);
  app.use('/v1/attachments/presign/*', presignRateLimiter);
  // Mounted before `app.route('/v1/attachments', ...)`: PUT /upload uses HMAC token auth, so limit by IP.
  app.put('/v1/attachments/:id/upload', attachmentUploadRateLimiter);
  app.use('/v1/attachments/:id/content', attachmentContentRateLimiter);
  app.use('/v1/calendar/connections/*', calendarConnectionsRateLimiter);
  app.use('/v1/account/export/*', accountExportRateLimiter);
  app.delete('/v1/account', accountDeleteRateLimiter);
  app.delete('/v1/account/', accountDeleteRateLimiter);

  const aiDeps: AiServiceDeps | undefined =
    options.ai || options.now
      ? {
          ...options.ai,
          now: options.ai?.now ?? options.now,
        }
      : undefined;

  app.route('/v1/credits', createCreditsRoutes());
  app.route('/v1/notes', createNotesRoutes({ now: options.notes?.now ?? options.now }));
  app.route(
    '/v1/attachments',
    createAttachmentsRoutes({
      now: options.attachments?.now ?? options.now,
      presignTtlSeconds: options.attachments?.presignTtlSeconds,
    }),
  );
  app.route('/v1/sync', createSyncRoutes());
  app.route('/v1/ai', createAiRoutes(aiDeps));
  app.route('/v1/tasks', createTasksRoutes({ now: options.tasks?.now ?? options.now }));
  app.route(
    '/v1/calendar',
    createCalendarRoutes({
      ...options.calendar,
      now: options.calendar?.now ?? options.now,
    }),
  );
  app.route('/v1/in-mind', createInMindRoutes({ now: options.inMind?.now ?? options.now }));
  app.route(
    '/v1/notifications',
    createNotificationsRoutes({
      ...options.notifications,
      now: options.notifications?.now ?? options.now,
    }),
  );
  app.route(
    '/v1/account',
    createAccountRoutes({
      ...options.account,
      now: options.account?.now ?? options.now,
    }),
  );
  app.route('/v1/search', createSearchRoutes());

  app.notFound((c) => {
    return buildErrorResponse(c, 404, 'NOT_FOUND', 'Route not found');
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException && err.status >= 400 && err.status < 500) {
      const code = mapClientStatusToErrorCode(err.status);
      const message = err.message.trim().length > 0 ? err.message : 'Request failed';
      return buildErrorResponse(c, err.status as ContentfulStatusCode, code, message);
    }

    const requestId = c.get('requestId') ?? null;
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'http_unhandled_error',
        requestId,
        method: c.req.method,
        path: extractSafePathname(c.req.url, c.req.path),
        errorName: err instanceof Error ? err.name : 'Error',
        userId: c.get('userId') ?? null,
      }),
    );

    return buildErrorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
  });

  return app;
}
