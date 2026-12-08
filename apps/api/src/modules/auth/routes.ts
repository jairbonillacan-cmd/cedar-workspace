import type { ApiErrorResponse } from '@cedar/domain';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import type { AppContextEnv } from '../../env';
import { safeWaitUntil } from '../../lib/sync-hint';
import { createAuth } from './better-auth';
import { createInMemoryRateLimiter, getClientIp } from './rate-limit';
import { type TurnstileFetch, verifyTurnstile } from './turnstile';

const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 20;

const TURNSTILE_AUTH_PATHS = [
  '/sign-up/email',
  '/sign-in/email',
  '/send-verification-email',
  '/request-password-reset',
  '/forget-password',
  '/api/auth/sign-up/email',
  '/api/auth/sign-in/email',
  '/api/auth/send-verification-email',
  '/api/auth/request-password-reset',
  '/api/auth/forget-password',
] as const;

export interface AuthRoutesOptions {
  /** Sliding window duration in ms for auth mutation rate limiting (default: 60_000). */
  rateLimitWindowMs?: number;
  /** Maximum auth mutation requests per IP per window (default: 20). */
  rateLimitMaxRequests?: number;
  /** Optional clock override for deterministic rate-limit testing. */
  now?: () => number;
  /** Optional fetch implementation override for Turnstile verification. */
  turnstileFetch?: TurnstileFetch;
}

async function extractTurnstileToken(request: Request): Promise<string | null> {
  const headerToken = request.headers.get('x-turnstile-token')?.trim();
  if (headerToken) {
    return headerToken;
  }

  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (!contentType.includes('application/json')) {
    return null;
  }

  try {
    const cloned = request.clone();
    const parsed: unknown = await cloned.json();
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'turnstileToken' in parsed &&
      typeof parsed.turnstileToken === 'string'
    ) {
      const bodyToken = parsed.turnstileToken.trim();
      return bodyToken.length > 0 ? bodyToken : null;
    }
    return null;
  } catch {
    return null;
  }
}

const SIGN_OUT_PATHS = ['/sign-out', '/api/auth/sign-out'] as const;
const CHANGE_PASSWORD_PATHS = ['/change-password', '/api/auth/change-password'] as const;
const RESET_PASSWORD_PATHS = ['/reset-password', '/api/auth/reset-password'] as const;
const REVOKE_SESSIONS_PATHS = ['/revoke-sessions', '/api/auth/revoke-sessions'] as const;
const REVOKE_OTHER_SESSIONS_PATHS = [
  '/revoke-other-sessions',
  '/api/auth/revoke-other-sessions',
] as const;
const REVOKE_SESSION_PATHS = ['/revoke-session', '/api/auth/revoke-session'] as const;

type HubTeardownAction =
  | { mode: 'all'; reason: string }
  | { mode: 'session'; sessionId: string | null; reason: string }
  | { mode: 'other'; exceptSessionId: string | null; reason: string };

async function readClonedJsonRecord(request: Request): Promise<Record<string, unknown> | null> {
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (!contentType.includes('application/json')) {
    return null;
  }

  try {
    const parsed: unknown = await request.clone().json();
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

async function getSessionSnapshot(
  auth: ReturnType<typeof createAuth>,
  headers: Headers,
): Promise<{ userId: string | null; sessionId: string | null }> {
  try {
    const sessionData = await auth.api.getSession({ headers });
    return {
      userId: sessionData?.user?.id ?? null,
      sessionId: sessionData?.session?.id ?? null,
    };
  } catch {
    return { userId: null, sessionId: null };
  }
}

function scheduleHubTeardown(
  c: Context<AppContextEnv>,
  userId: string | null,
  action: HubTeardownAction,
): void {
  if (userId === null || c.env.USER_HUB === undefined) {
    return;
  }
  const hub = c.env.USER_HUB;
  safeWaitUntil(
    c,
    (async () => {
      try {
        if (!hub || typeof hub.getByName !== 'function') {
          return;
        }
        const stub = hub.getByName(userId);
        if (!stub) {
          return;
        }

        if (action.mode === 'session') {
          if (action.sessionId !== null && typeof stub.closeWebSocketsForSession === 'function') {
            await stub.closeWebSocketsForSession(action.sessionId, action.reason, 4401);
            return;
          }
          if (typeof stub.closeWebSockets === 'function') {
            await stub.closeWebSockets(action.reason, 4401);
          }
          return;
        }

        if (action.mode === 'other') {
          if (action.exceptSessionId !== null && typeof stub.closeOtherWebSockets === 'function') {
            await stub.closeOtherWebSockets(action.exceptSessionId, action.reason, 4401);
            return;
          }
          if (typeof stub.closeWebSockets === 'function') {
            await stub.closeWebSockets(action.reason, 4401);
          }
          return;
        }

        if (typeof stub.closeWebSockets === 'function') {
          await stub.closeWebSockets(action.reason, 4401);
        }
      } catch {
        // Best-effort live socket teardown on session/credential revocation.
      }
    })(),
  );
}

async function forwardToBetterAuth(c: Context<AppContextEnv>): Promise<Response> {
  const auth = createAuth(c.env);
  return auth.handler(c.req.raw);
}

async function handleSignOut(c: Context<AppContextEnv>): Promise<Response> {
  const auth = createAuth(c.env);
  const { userId, sessionId } = await getSessionSnapshot(auth, c.req.raw.headers);

  const response = await auth.handler(c.req.raw);

  if (response.ok && userId !== null) {
    scheduleHubTeardown(c, userId, {
      mode: 'session',
      sessionId,
      reason: 'Signed out',
    });
  }

  return response;
}

async function handleChangePassword(c: Context<AppContextEnv>): Promise<Response> {
  const auth = createAuth(c.env);
  const [{ userId, sessionId }, body] = await Promise.all([
    getSessionSnapshot(auth, c.req.raw.headers),
    readClonedJsonRecord(c.req.raw),
  ]);
  const revokeOtherSessions = body?.revokeOtherSessions;

  const response = await auth.handler(c.req.raw);

  if (response.ok && userId !== null && revokeOtherSessions !== false) {
    scheduleHubTeardown(
      c,
      userId,
      sessionId !== null
        ? { mode: 'other', exceptSessionId: sessionId, reason: 'Password changed' }
        : { mode: 'all', reason: 'Password changed' },
    );
  }

  return response;
}

async function handleResetPassword(c: Context<AppContextEnv>): Promise<Response> {
  const auth = createAuth(c.env);
  const body = await readClonedJsonRecord(c.req.raw);
  const bodyToken = typeof body?.token === 'string' ? body.token.trim() : '';
  const queryToken = c.req.query('token')?.trim() ?? '';
  const resetToken = bodyToken || queryToken;

  let userId: string | null = null;
  if (resetToken.length > 0 && c.env.DB !== undefined) {
    try {
      const row = await c.env.DB.prepare(
        'SELECT value FROM verification WHERE identifier = ? LIMIT 1',
      )
        .bind(`reset-password:${resetToken}`)
        .first<{ value?: string }>();
      const candidate = typeof row?.value === 'string' ? row.value.trim() : '';
      userId = candidate.length > 0 ? candidate : null;
    } catch {
      userId = null;
    }
  }

  if (userId === null) {
    const snapshot = await getSessionSnapshot(auth, c.req.raw.headers);
    userId = snapshot.userId;
  }

  const response = await auth.handler(c.req.raw);

  if (response.ok && userId !== null) {
    scheduleHubTeardown(c, userId, {
      mode: 'all',
      reason: 'Password reset',
    });
  }

  return response;
}

async function handleRevokeSessions(c: Context<AppContextEnv>): Promise<Response> {
  const auth = createAuth(c.env);
  const { userId } = await getSessionSnapshot(auth, c.req.raw.headers);

  const response = await auth.handler(c.req.raw);

  if (response.ok && userId !== null) {
    scheduleHubTeardown(c, userId, {
      mode: 'all',
      reason: 'Sessions revoked',
    });
  }

  return response;
}

async function handleRevokeOtherSessions(c: Context<AppContextEnv>): Promise<Response> {
  const auth = createAuth(c.env);
  const { userId, sessionId } = await getSessionSnapshot(auth, c.req.raw.headers);

  const response = await auth.handler(c.req.raw);

  if (response.ok && userId !== null) {
    scheduleHubTeardown(
      c,
      userId,
      sessionId !== null
        ? { mode: 'other', exceptSessionId: sessionId, reason: 'Other sessions revoked' }
        : { mode: 'all', reason: 'Other sessions revoked' },
    );
  }

  return response;
}

async function handleRevokeSession(c: Context<AppContextEnv>): Promise<Response> {
  const auth = createAuth(c.env);
  const [{ userId }, body] = await Promise.all([
    getSessionSnapshot(auth, c.req.raw.headers),
    readClonedJsonRecord(c.req.raw),
  ]);

  const targetToken = typeof body?.token === 'string' ? body.token.trim() : '';
  let targetSessionId: string | null = null;
  if (userId !== null && targetToken.length > 0 && c.env.DB !== undefined) {
    try {
      const row = await c.env.DB.prepare(
        'SELECT id FROM session WHERE token = ? AND user_id = ? LIMIT 1',
      )
        .bind(targetToken, userId)
        .first<{ id?: string }>();
      const candidate = typeof row?.id === 'string' ? row.id.trim() : '';
      targetSessionId = candidate.length > 0 ? candidate : null;
    } catch {
      targetSessionId = null;
    }
  }

  const response = await auth.handler(c.req.raw);

  if (response.ok && userId !== null) {
    scheduleHubTeardown(c, userId, {
      mode: 'session',
      sessionId: targetSessionId,
      reason: 'Session revoked',
    });
  }

  return response;
}

/**
 * Creates the Hono auth sub-application mounted at `/api/auth`.
 * Enforces IP rate limiting and Cloudflare Turnstile on credential mutations,
 * then delegates all `/api/auth/*` requests to BetterAuth.
 */
export function createAuthRoutes(options: AuthRoutesOptions = {}): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  const rateLimiter = createInMemoryRateLimiter({
    windowMs: options.rateLimitWindowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS,
    maxRequests: options.rateLimitMaxRequests ?? DEFAULT_RATE_LIMIT_MAX_REQUESTS,
    now: options.now,
  });

  const requireTurnstile: MiddlewareHandler<AppContextEnv> = async (c, next) => {
    const token = await extractTurnstileToken(c.req.raw);
    const clientIp = getClientIp(c.req.raw.headers, c.env.APP_ENV);
    const isHuman = await verifyTurnstile(
      token,
      c.env,
      clientIp === 'unknown' ? undefined : clientIp,
      options.turnstileFetch,
    );

    if (!isHuman) {
      const requestId = c.get('requestId');
      const errorBody: ApiErrorResponse = {
        error: {
          code: 'TURNSTILE_FAILED',
          message: 'Human verification failed. Please retry.',
          ...(requestId ? { requestId } : {}),
        },
      };
      return c.json(errorBody, 403);
    }

    await next();
  };

  // Rate limit ALL POST /api/auth/* mutation endpoints before delegating to BetterAuth.
  app.use('*', async (c, next) => {
    if (c.req.method === 'POST') {
      return rateLimiter(c, next);
    }
    await next();
  });

  for (const path of TURNSTILE_AUTH_PATHS) {
    app.post(path, requireTurnstile, forwardToBetterAuth);
  }

  for (const path of SIGN_OUT_PATHS) {
    app.post(path, handleSignOut);
  }

  for (const path of CHANGE_PASSWORD_PATHS) {
    app.post(path, handleChangePassword);
  }

  for (const path of RESET_PASSWORD_PATHS) {
    app.post(path, handleResetPassword);
  }

  for (const path of REVOKE_SESSIONS_PATHS) {
    app.post(path, handleRevokeSessions);
  }

  for (const path of REVOKE_OTHER_SESSIONS_PATHS) {
    app.post(path, handleRevokeOtherSessions);
  }

  for (const path of REVOKE_SESSION_PATHS) {
    app.post(path, handleRevokeSession);
  }

  app.all('*', forwardToBetterAuth);

  return app;
}
