import type { Context, MiddlewareHandler } from 'hono';
import type { AppContextEnv } from '../env';

export const DEFAULT_ALLOWED_ORIGIN = 'http://localhost:5173';

export const CORS_ALLOW_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

export const CORS_ALLOW_HEADERS = [
  'Content-Type',
  'Authorization',
  'X-Turnstile-Token',
  'X-Request-Id',
] as const;

export const CORS_EXPOSE_HEADERS = [
  'X-Request-Id',
  'Retry-After',
  'Content-Range',
  'Accept-Ranges',
] as const;

export const CORS_MAX_AGE_SECONDS = 600;

const ALLOW_METHODS_HEADER = CORS_ALLOW_METHODS.join(', ');
const ALLOW_HEADERS_HEADER = CORS_ALLOW_HEADERS.join(', ');
const EXPOSE_HEADERS_HEADER = CORS_EXPOSE_HEADERS.join(', ');

function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === '*' || trimmed === 'null') {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Parses comma-separated `WEB_URL` origins into a normalized set of trusted origins.
 * Falls back to `http://localhost:5173` when unset or empty.
 */
export function parseAllowedOrigins(rawWebUrl?: string): Set<string> {
  const origins = new Set<string>();

  if (typeof rawWebUrl === 'string' && rawWebUrl.trim().length > 0) {
    for (const part of rawWebUrl.split(',')) {
      const normalized = normalizeOrigin(part);
      if (normalized !== null) {
        origins.add(normalized);
      }
    }
  }

  if (origins.size === 0) {
    origins.add(DEFAULT_ALLOWED_ORIGIN);
  }

  return origins;
}

/**
 * Matches a request `Origin` header strictly against configured allowed origins.
 * Rejects wildcard, `null`, malformed, or non-matching origins.
 */
export function resolveAllowedOrigin(
  requestOrigin: string | undefined,
  rawWebUrl?: string,
): string | null {
  if (!requestOrigin) {
    return null;
  }
  const trimmed = requestOrigin.trim();
  const normalized = normalizeOrigin(trimmed);
  if (normalized === null || normalized !== trimmed) {
    return null;
  }

  const allowedOrigins = parseAllowedOrigins(rawWebUrl);
  return allowedOrigins.has(normalized) ? normalized : null;
}

function appendVaryValue(c: Context<AppContextEnv>, value: string): void {
  const existing = c.res.headers.get('vary');
  if (!existing) {
    c.header('Vary', value);
    return;
  }
  const parts = existing
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  if (!parts.includes(value.toLowerCase())) {
    c.header('Vary', `${existing}, ${value}`);
  }
}

/**
 * Strict CORS middleware driven by `env.WEB_URL` (supporting comma-separated origins).
 * Never echoes untrusted origins or wildcard credentials, and preserves WebSocket 101 upgrades.
 */
export const corsMiddleware: MiddlewareHandler<AppContextEnv> = async (c, next) => {
  const allowedOrigin = resolveAllowedOrigin(c.req.header('origin'), c.env.WEB_URL);

  if (c.req.method === 'OPTIONS') {
    const headers = new Headers();
    headers.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');

    if (allowedOrigin !== null) {
      headers.set('Access-Control-Allow-Origin', allowedOrigin);
      headers.set('Access-Control-Allow-Credentials', 'true');
      headers.set('Access-Control-Allow-Methods', ALLOW_METHODS_HEADER);
      headers.set('Access-Control-Allow-Headers', ALLOW_HEADERS_HEADER);
      headers.set('Access-Control-Expose-Headers', EXPOSE_HEADERS_HEADER);
      headers.set('Access-Control-Max-Age', String(CORS_MAX_AGE_SECONDS));
    }

    return new Response(null, {
      status: 204,
      headers,
    });
  }

  await next();

  if (c.res.status === 101) {
    return;
  }

  appendVaryValue(c, 'Origin');

  if (allowedOrigin !== null) {
    c.header('Access-Control-Allow-Origin', allowedOrigin);
    c.header('Access-Control-Allow-Credentials', 'true');
    c.header('Access-Control-Expose-Headers', EXPOSE_HEADERS_HEADER);
  }
};

/**
 * Attaches baseline defensive security headers to every non-101 HTTP response.
 */
export const securityHeadersMiddleware: MiddlewareHandler<AppContextEnv> = async (c, next) => {
  await next();

  if (c.res.status === 101) {
    return;
  }

  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', 'camera=(), geolocation=(), payment=()');
};
