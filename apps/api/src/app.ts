import type { ApiErrorCode, ApiErrorResponse } from '@cedar/domain';
import { type Context, Hono } from 'hono';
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
import { type AiServiceDeps, createAiRoutes } from './modules/ai';
import {
  type CreateAttachmentsRoutesOptions,
  createAttachmentsRoutes,
} from './modules/attachments';
import { type AuthRoutesOptions, createAuthRoutes, requireAuth } from './modules/auth';
import { type CreateCalendarRoutesOptions, createCalendarRoutes } from './modules/calendar';
import { createCreditsRoutes } from './modules/credits';
import { type CreateNotesRoutesOptions, createNotesRoutes } from './modules/notes';
import { createSearchRoutes } from './modules/search';
import { createSyncRoutes } from './modules/sync';
import { type CreateTasksRoutesOptions, createTasksRoutes } from './modules/tasks';

export const API_SERVICE_NAME = 'cedar-api';

const PRESIGNED_UPLOAD_PATH_REGEX = /^\/v1\/attachments\/[^/]+\/upload$/;

export interface CreateAppOptions {
  auth?: AuthRoutesOptions;
  notes?: CreateNotesRoutesOptions;
  attachments?: CreateAttachmentsRoutesOptions;
  ai?: AiServiceDeps;
  tasks?: CreateTasksRoutesOptions;
  calendar?: CreateCalendarRoutesOptions;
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

  // BetterAuth routes mounted at `/api/auth` so BetterAuth receives full `/api/auth/*` URLs
  app.route('/api/auth', createAuthRoutes(options.auth));

  // Protect all `/v1/*` routes behind BetterAuth session middleware + CSRF guard EXCEPT
  // `PUT /v1/attachments/:id/upload`, which is authorized via constant-time HMAC `?token=`.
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
  app.route('/v1/calendar', createCalendarRoutes({ now: options.calendar?.now ?? options.now }));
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
