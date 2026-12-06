import type { ApiErrorResponse } from '@cedar/domain';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import type { AppContextEnv } from '../../env';
import { createAuth } from './better-auth';
import { createInMemoryRateLimiter, getClientIp } from './rate-limit';
import { type TurnstileFetch, verifyTurnstile } from './turnstile';

const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 20;

const PROTECTED_AUTH_PATHS = [
  '/sign-up/email',
  '/sign-in/email',
  '/request-password-reset',
  '/forget-password',
  '/api/auth/sign-up/email',
  '/api/auth/sign-in/email',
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

async function forwardToBetterAuth(c: Context<AppContextEnv>): Promise<Response> {
  const auth = createAuth(c.env);
  return auth.handler(c.req.raw);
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
    const clientIp = getClientIp(c.req.raw.headers);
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

  for (const path of PROTECTED_AUTH_PATHS) {
    app.post(path, rateLimiter, requireTurnstile, forwardToBetterAuth);
  }

  app.all('*', forwardToBetterAuth);

  return app;
}
