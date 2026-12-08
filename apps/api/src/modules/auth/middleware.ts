import type { ApiErrorResponse } from '@cedar/domain';
import type { MiddlewareHandler } from 'hono';
import type { AppContextEnv } from '../../env';
import { type CedarAuth, createAuth } from './better-auth';

type SessionResult = Awaited<ReturnType<CedarAuth['api']['getSession']>>;

function buildUnauthorizedError(requestId: string | undefined): ApiErrorResponse {
  return {
    error: {
      code: 'UNAUTHORIZED',
      message: 'Authentication required',
      ...(requestId ? { requestId } : {}),
    },
  };
}

function buildServiceUnavailableError(requestId: string | undefined): ApiErrorResponse {
  return {
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Service temporarily unavailable',
      ...(requestId ? { requestId } : {}),
    },
  };
}

/**
 * Hono authentication middleware backed by BetterAuth sessions on D1.
 * Sets `userId`, `userEmail`, and `sessionId` on the request context, returns `401 UNAUTHORIZED`
 * for missing/invalid sessions, and returns `503` on transient session-lookup failures so outages
 * do not force client logouts.
 */
export const requireAuth: MiddlewareHandler<AppContextEnv> = async (c, next) => {
  const requestId = c.get('requestId');

  let sessionData: SessionResult;
  try {
    const auth = createAuth(c.env);
    sessionData = await auth.api.getSession({
      headers: c.req.raw.headers,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'auth.require_auth.session_check_failed',
        requestId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      }),
    );
    return c.json(buildServiceUnavailableError(requestId), 503);
  }

  if (!sessionData?.user?.id || !sessionData.session?.id) {
    return c.json(buildUnauthorizedError(requestId), 401);
  }

  c.set('userId', sessionData.user.id);
  c.set('userEmail', sessionData.user.email);
  c.set('sessionId', sessionData.session.id);

  await next();
};
