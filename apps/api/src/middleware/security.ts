import type { ApiErrorResponse } from '@cedar/domain';
import type { Context, MiddlewareHandler } from 'hono';
import type { AppContextEnv } from '../env';

export const DEFAULT_ALLOWED_ORIGIN = 'http://localhost:5173';

const STATE_CHANGING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const JSON_BODY_METHODS = new Set(['POST', 'PATCH']);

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
  'X-Cedar-Export-Truncated',
] as const;

export const CORS_MAX_AGE_SECONDS = 600;

const ALLOW_METHODS_HEADER = CORS_ALLOW_METHODS.join(', ');
const ALLOW_HEADERS_HEADER = CORS_ALLOW_HEADERS.join(', ');
const EXPOSE_HEADERS_HEADER = CORS_EXPOSE_HEADERS.join(', ');

/**
 * Resolves `APP_ENV` fail-closed: missing or blank values default to `'production'`.
 */
export function resolveAppEnv(rawAppEnv?: string): string {
  const trimmed = rawAppEnv?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : 'production';
}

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
 * Falls back to `http://localhost:5173` ONLY when `APP_ENV === 'development'`.
 */
export function parseAllowedOrigins(rawWebUrl?: string, rawAppEnv?: string): Set<string> {
  const origins = new Set<string>();

  if (typeof rawWebUrl === 'string' && rawWebUrl.trim().length > 0) {
    for (const part of rawWebUrl.split(',')) {
      const normalized = normalizeOrigin(part);
      if (normalized !== null) {
        origins.add(normalized);
      }
    }
  }

  if (origins.size === 0 && resolveAppEnv(rawAppEnv) === 'development') {
    origins.add(DEFAULT_ALLOWED_ORIGIN);
  }

  return origins;
}

/**
 * Matches a request `Origin` header strictly against configured allowed origins
 * (and, when provided, the exact same origin as `requestUrl` for single-origin deployments).
 * Rejects wildcard, `null`, malformed, or non-matching origins.
 */
export function resolveAllowedOrigin(
  requestOrigin: string | undefined,
  rawWebUrl?: string,
  rawAppEnv?: string,
  requestUrl?: string,
): string | null {
  if (!requestOrigin) {
    return null;
  }
  const trimmed = requestOrigin.trim();
  const normalized = normalizeOrigin(trimmed);
  if (normalized === null || normalized !== trimmed) {
    return null;
  }

  const allowedOrigins = parseAllowedOrigins(rawWebUrl, rawAppEnv);
  if (allowedOrigins.has(normalized)) {
    return normalized;
  }

  if (requestUrl !== undefined) {
    const requestUrlOrigin = normalizeOrigin(requestUrl);
    if (requestUrlOrigin !== null && requestUrlOrigin === normalized) {
      return normalized;
    }
  }

  return null;
}

function isJsonContentType(rawContentType: string | undefined): boolean {
  if (!rawContentType) {
    return false;
  }
  const mediaType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return mediaType === 'application/json';
}

function buildCsrfForbiddenResponse(c: Context<AppContextEnv>, message: string): Response {
  const requestId = c.get('requestId');
  const body: ApiErrorResponse = {
    error: {
      code: 'FORBIDDEN',
      message,
      ...(requestId ? { requestId } : {}),
    },
  };
  return c.json(body, 403);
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
  const allowedOrigin = resolveAllowedOrigin(
    c.req.header('origin'),
    c.env.WEB_URL,
    c.env.APP_ENV,
    c.req.url,
  );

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
 * CSRF protection middleware for cookie-authenticated `/v1/*` state-changing requests.
 * Rejects untrusted `Origin` headers with `403 FORBIDDEN` and enforces
 * `Content-Type: application/json` on `POST`/`PATCH` requests with bodies to block
 * preflight-less `text/plain` simple-request CSRF.
 */
export const csrfProtectionMiddleware: MiddlewareHandler<AppContextEnv> = async (c, next) => {
  const method = c.req.method.toUpperCase();
  if (!STATE_CHANGING_METHODS.has(method)) {
    await next();
    return;
  }

  const origin = c.req.header('origin');
  if (origin !== undefined) {
    if (resolveAllowedOrigin(origin, c.env.WEB_URL, c.env.APP_ENV, c.req.url) === null) {
      return buildCsrfForbiddenResponse(c, 'Cross-origin request blocked');
    }
  } else {
    const secFetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      return buildCsrfForbiddenResponse(c, 'Cross-site request blocked');
    }
  }

  if (JSON_BODY_METHODS.has(method)) {
    const contentType = c.req.header('content-type');
    const contentLength = c.req.header('content-length')?.trim();
    const hasTransferEncoding = Boolean(c.req.header('transfer-encoding')?.trim());
    const hasBody =
      c.req.raw.body !== null ||
      (contentLength !== undefined && contentLength.length > 0 && contentLength !== '0') ||
      hasTransferEncoding;

    if ((hasBody || contentType !== undefined) && !isJsonContentType(contentType)) {
      return buildCsrfForbiddenResponse(c, 'Content-Type must be application/json');
    }
  }

  await next();
};

export const SPA_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self' wss: https://challenges.cloudflare.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-src 'self' https://challenges.cloudflare.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const API_CONTENT_SECURITY_POLICY = "default-src 'none'; frame-ancestors 'none'";
export const HSTS_HEADER_VALUE = 'max-age=31536000; includeSubDomains';
export const PERMISSIONS_POLICY_VALUE = 'camera=(), geolocation=(), payment=()';

function isHttpsRequest(requestUrl: string): boolean {
  return requestUrl.startsWith('https://');
}

/**
 * Attaches baseline defensive security headers to every non-101 HTTP response.
 * Preserves stricter response-specific `Content-Security-Policy` headers (e.g. sandboxed attachments).
 */
export const securityHeadersMiddleware: MiddlewareHandler<AppContextEnv> = async (c, next) => {
  await next();

  if (c.res.status === 101) {
    return;
  }

  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', PERMISSIONS_POLICY_VALUE);
  c.header('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  c.header('Cross-Origin-Resource-Policy', 'same-origin');

  if (!c.res.headers.has('Content-Security-Policy')) {
    c.header('Content-Security-Policy', API_CONTENT_SECURITY_POLICY);
  }

  if (isHttpsRequest(c.req.url) || resolveAppEnv(c.env?.APP_ENV) !== 'development') {
    c.header('Strict-Transport-Security', HSTS_HEADER_VALUE);
  }
};
