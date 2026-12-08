import { type ApiErrorCode, SyncPushRequestSchema } from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContextEnv } from '../../env';
import {
  HUB_SESSION_EXPIRES_AT_HEADER,
  safeWaitUntil,
  scheduleSyncHint,
} from '../../lib/sync-hint';
import { resolveAllowedOrigin, resolveAppEnv } from '../../middleware/security';
import { createSyncService, resolveSyncHintEntityType } from './service';

const DEFAULT_PULL_LIMIT = 100;
const MIN_PULL_LIMIT = 1;
const MAX_PULL_LIMIT = 200;

/**
 * Internal Worker -> UserHubDO request header carrying the authenticated BetterAuth session ID.
 * Always stripped/overwritten by `/v1/sync/ws` so external clients cannot spoof it.
 */
export const HUB_SESSION_ID_HEADER = 'X-Cedar-Hub-Session-Id';

function jsonError(
  c: Context<AppContextEnv>,
  status: ContentfulStatusCode,
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): Response {
  const requestId = c.get('requestId');
  const body = {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
      ...(typeof requestId === 'string' && requestId.length > 0 ? { requestId } : {}),
    },
  };
  return c.json(body, status, extraHeaders);
}

function getAuthenticatedUserId(c: Context<AppContextEnv>): string | null {
  const userId = c.get('userId');
  return typeof userId === 'string' && userId.trim().length > 0 ? userId : null;
}

function parseNonNegativeIntParam(raw: string | undefined, defaultValue: number): number | null {
  if (raw === undefined || raw.trim().length === 0) {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

function parseClampedLimitParam(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim().length === 0) {
    return DEFAULT_PULL_LIMIT;
  }
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) {
    return null;
  }
  return Math.min(MAX_PULL_LIMIT, Math.max(MIN_PULL_LIMIT, parsed));
}

export function createSyncRoutes(): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  app.post('/push', async (c) => {
    const userId = getAuthenticatedUserId(c);
    if (userId === null) {
      return jsonError(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return jsonError(c, 400, 'VALIDATION_ERROR', 'Request body must be valid JSON');
    }

    const parsed = SyncPushRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid sync push request', {
        issues: parsed.error.issues,
      });
    }

    const service = createSyncService(c.env.DB, {
      mediaBucket: c.env.MEDIA_BUCKET,
      userHub: c.env.USER_HUB,
      calendarEnv: c.env,
      waitUntil: (promise) => safeWaitUntil(c, promise),
    });
    const resp = await service.pushMutations(userId, parsed.data);

    const hasPersistedChange = resp.results.some(
      (item) =>
        item.status === 'applied' ||
        item.status === 'conflict_resolved' ||
        item.status === 'quota_blocked',
    );

    if (hasPersistedChange) {
      const hintEntityType = resolveSyncHintEntityType(resp.results);
      scheduleSyncHint(c, userId, resp.latestSeq, hintEntityType);
    }

    return c.json(resp, 200);
  });

  app.get('/pull', async (c) => {
    const userId = getAuthenticatedUserId(c);
    if (userId === null) {
      return jsonError(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const cursor = parseNonNegativeIntParam(c.req.query('cursor'), 0);
    if (cursor === null) {
      return jsonError(c, 400, 'VALIDATION_ERROR', 'cursor must be a non-negative integer');
    }

    const limit = parseClampedLimitParam(c.req.query('limit'));
    if (limit === null) {
      return jsonError(c, 400, 'VALIDATION_ERROR', 'limit must be an integer');
    }

    const service = createSyncService(c.env.DB);
    const resp = await service.pullChanges(userId, { cursor, limit });
    return c.json(resp, 200);
  });

  app.get('/ws', async (c) => {
    const userId = getAuthenticatedUserId(c);
    if (userId === null) {
      return jsonError(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const upgradeHeader = c.req.header('upgrade');
    if (upgradeHeader === undefined || upgradeHeader.toLowerCase() !== 'websocket') {
      return jsonError(
        c,
        426,
        'VALIDATION_ERROR',
        'Expected Upgrade: websocket header',
        undefined,
        { Upgrade: 'websocket' },
      );
    }

    const secFetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      return jsonError(c, 403, 'FORBIDDEN', 'Cross-site WebSocket blocked');
    }

    const origin = c.req.header('origin');
    if (origin !== undefined) {
      if (resolveAllowedOrigin(origin, c.env.WEB_URL, c.env.APP_ENV, c.req.url) === null) {
        return jsonError(c, 403, 'FORBIDDEN', 'Untrusted WebSocket origin');
      }
    } else if (resolveAppEnv(c.env.APP_ENV) !== 'development') {
      const hasCookie = Boolean(c.req.header('cookie')?.trim());
      const hasAuthorization = Boolean(c.req.header('authorization')?.trim());
      if (hasCookie || !hasAuthorization) {
        return jsonError(c, 403, 'FORBIDDEN', 'Missing WebSocket origin');
      }
    }

    if (c.env.USER_HUB === undefined) {
      return jsonError(c, 503, 'INTERNAL_ERROR', 'Live sync hub binding is unavailable');
    }

    const forwardHeaders = new Headers(c.req.raw.headers);
    forwardHeaders.delete(HUB_SESSION_EXPIRES_AT_HEADER);
    forwardHeaders.delete(HUB_SESSION_ID_HEADER);
    const sessionExpiresAt = c.get('sessionExpiresAt');
    if (typeof sessionExpiresAt === 'string' && sessionExpiresAt.length > 0) {
      forwardHeaders.set(HUB_SESSION_EXPIRES_AT_HEADER, sessionExpiresAt);
    }
    const sessionId = c.get('sessionId');
    if (typeof sessionId === 'string' && sessionId.length > 0) {
      forwardHeaders.set(HUB_SESSION_ID_HEADER, sessionId);
    }

    const forwardedRequest = new Request(c.req.raw.url, {
      method: c.req.raw.method,
      headers: forwardHeaders,
    });

    return c.env.USER_HUB.getByName(userId).fetch(forwardedRequest);
  });

  return app;
}
