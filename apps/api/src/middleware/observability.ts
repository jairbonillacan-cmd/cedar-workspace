import type { MiddlewareHandler } from 'hono';
import type { AppContextEnv } from '../env';

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export type StructuredLogLevel = 'info' | 'warn' | 'error';

export interface HttpRequestLogEntry {
  level: StructuredLogLevel;
  event: 'http_request';
  requestId: string | null;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  userId: string | null;
}

export interface StructuredLoggerOptions {
  /** Optional clock override for deterministic timing in tests. */
  now?: () => number;
}

/**
 * Validates and sanitizes an incoming `X-Request-Id` header value.
 * Rejects empty values, whitespace, control characters, query delimiters, or values > 128 chars.
 */
export function sanitizeRequestId(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!SAFE_REQUEST_ID_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Extracts ONLY the URL pathname, strictly stripping any query string (`?token=...`)
 * or fragment so sensitive query parameters can never appear in logs.
 */
export function extractSafePathname(rawUrl: string, fallbackPath: string): string {
  try {
    const pathname = new URL(rawUrl).pathname;
    return pathname.split(/[?#]/, 1)[0] || '/';
  } catch {
    return fallbackPath.split(/[?#]/, 1)[0] || '/';
  }
}

function resolveLogLevel(status: number): StructuredLogLevel {
  if (status >= 500) {
    return 'error';
  }
  if (status >= 400) {
    return 'warn';
  }
  return 'info';
}

function emitStructuredLog(level: StructuredLogLevel, payload: HttpRequestLogEntry): void {
  const line = JSON.stringify(payload);
  if (level === 'error') {
    console.error(line);
    return;
  }
  if (level === 'warn') {
    console.warn(line);
    return;
  }
  console.info(line);
}

/**
 * Assigns a sanitized incoming `X-Request-Id` or generates a cryptographically random UUID,
 * stores it on context as `requestId`, and echoes `X-Request-Id` on every non-101 response.
 */
export const requestIdMiddleware: MiddlewareHandler<AppContextEnv> = async (c, next) => {
  const requestId = sanitizeRequestId(c.req.header('x-request-id')) ?? crypto.randomUUID();
  c.set('requestId', requestId);

  await next();

  if (c.res.status !== 101) {
    c.header('X-Request-Id', requestId);
  }
};

/**
 * Emits one sanitized single-line JSON log entry per HTTP request.
 * Strictly strips query strings and never logs cookies, headers, tokens, or bodies.
 */
export function createStructuredLoggerMiddleware(
  options: StructuredLoggerOptions = {},
): MiddlewareHandler<AppContextEnv> {
  const getNow = options.now ?? (() => Date.now());

  return async (c, next) => {
    const startedAt = getNow();
    const method = c.req.method;
    const safePath = extractSafePathname(c.req.url, c.req.path);

    try {
      await next();
    } finally {
      const status = c.finalized ? c.res.status : 500;
      const level = resolveLogLevel(status);
      const durationMs = Math.max(0, Math.round(getNow() - startedAt));
      const requestId = c.get('requestId') ?? null;
      const userId = c.get('userId') ?? null;

      emitStructuredLog(level, {
        level,
        event: 'http_request',
        requestId,
        method,
        path: safePath,
        status,
        durationMs,
        userId,
      });
    }
  };
}

export const structuredLoggerMiddleware: MiddlewareHandler<AppContextEnv> =
  createStructuredLoggerMiddleware();
