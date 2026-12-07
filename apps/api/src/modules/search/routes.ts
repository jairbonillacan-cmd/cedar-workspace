import type { ApiErrorCode, ApiErrorResponse } from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContextEnv } from '../../env';
import { requireAuth } from '../auth';
import { type SearchEntityType, SearchError, createSearchService } from './service';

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

function parseTypeQuery(raw: string | undefined): SearchEntityType | 'all' | undefined | 'invalid' {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  if (raw === 'all' || raw === 'note' || raw === 'task' || raw === 'event') {
    return raw;
  }
  return 'invalid';
}

function handleSearchError(c: Context<AppContextEnv>, error: unknown): Response {
  if (error instanceof SearchError) {
    return errorResponse(c, error.status, error.code, error.message, error.details);
  }
  console.error(
    JSON.stringify({
      event: 'search.unhandled_error',
      requestId: c.get('requestId') ?? null,
      userId: c.get('userId') ?? null,
      errorName: error instanceof Error ? error.name : 'Error',
    }),
  );
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
}

export function createSearchRoutes(): Hono<AppContextEnv> {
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

    const q = c.req.query('q') ?? '';
    const limit = parseLimitQuery(c.req.query('limit'));
    if (limit === 'invalid') {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        'limit must be an integer between 1 and 100',
      );
    }

    const type = parseTypeQuery(c.req.query('type'));
    if (type === 'invalid') {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        'type must be one of all, note, task, event',
      );
    }

    try {
      const service = createSearchService({ d1: c.env.DB });
      const result = await service.search(userId, { q, limit, type });
      return c.json(result, 200);
    } catch (error) {
      return handleSearchError(c, error);
    }
  });

  return app;
}
