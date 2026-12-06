import type { ApiErrorResponse } from '@cedar/domain';
import type { Context, MiddlewareHandler } from 'hono';
import type { AppContextEnv } from '../../env';
import { resolveAppEnv } from '../../middleware/security';

const DEFAULT_MAX_KEYS = 10_000;

export interface RateLimiterOptions {
  /** Sliding window duration in milliseconds. */
  windowMs: number;
  /** Maximum allowed requests per key within the sliding window. */
  maxRequests: number;
  /** Optional clock override for deterministic tests (defaults to `Date.now`). */
  now?: () => number;
  /** Optional custom key extractor (defaults to client IP). */
  keyGenerator?: (c: Context<AppContextEnv>) => string;
  /** Maximum number of distinct keys tracked before stale buckets are evicted. */
  maxKeys?: number;
}

/**
 * Extracts the client IP address from Cloudflare's `cf-connecting-ip` header.
 * Falls back to `x-forwarded-for` / `x-real-ip` ONLY in `development`.
 */
export function getClientIp(headers: Headers, rawAppEnv?: string): string {
  const cfConnectingIp = headers.get('cf-connecting-ip')?.trim();
  if (cfConnectingIp) {
    return cfConnectingIp;
  }

  if (resolveAppEnv(rawAppEnv) === 'development') {
    const forwardedFor = headers.get('x-forwarded-for');
    if (forwardedFor) {
      const firstIp = forwardedFor.split(',')[0]?.trim();
      if (firstIp) {
        return firstIp;
      }
    }

    const realIp = headers.get('x-real-ip')?.trim();
    if (realIp) {
      return realIp;
    }
  }

  return 'unknown';
}

/**
 * Per-IP sliding-window Hono rate limiter middleware for auth endpoints.
 * Rejects excess traffic with `429`, `ApiErrorResponse` (`code: 'RATE_LIMITED'`), and `Retry-After`.
 */
export function createInMemoryRateLimiter(
  options: RateLimiterOptions,
): MiddlewareHandler<AppContextEnv> {
  const { windowMs, maxRequests } = options;
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new RangeError('windowMs must be a positive finite number');
  }
  if (!Number.isInteger(maxRequests) || maxRequests <= 0) {
    throw new RangeError('maxRequests must be a positive integer');
  }

  const clock = options.now ?? Date.now;
  const keyGenerator =
    options.keyGenerator ?? ((c) => getClientIp(c.req.raw.headers, c.env?.APP_ENV));
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;

  const buckets = new Map<string, number[]>();

  function pruneExpiredBuckets(windowStart: number): void {
    for (const [bucketKey, timestamps] of buckets) {
      const fresh = timestamps.filter((ts) => ts > windowStart);
      if (fresh.length === 0) {
        buckets.delete(bucketKey);
      } else if (fresh.length !== timestamps.length) {
        buckets.set(bucketKey, fresh);
      }
    }
  }

  return async (c, next) => {
    const now = clock();
    const windowStart = now - windowMs;

    const key = keyGenerator(c);
    const existing = buckets.get(key);
    const activeTimestamps = existing ? existing.filter((ts) => ts > windowStart) : [];

    if (existing === undefined && buckets.size >= maxKeys) {
      pruneExpiredBuckets(windowStart);
      if (buckets.size >= maxKeys) {
        const lruKey = buckets.keys().next().value;
        if (lruKey !== undefined) {
          buckets.delete(lruKey);
        }
      }
    }

    if (activeTimestamps.length >= maxRequests) {
      // Refresh LRU ordering on hit so actively throttled keys are not evicted first.
      buckets.delete(key);
      buckets.set(key, activeTimestamps);
      const oldestTimestamp = activeTimestamps[0] ?? now;
      const retryAfterMs = Math.max(1, oldestTimestamp + windowMs - now);
      const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
      const requestId = c.get('requestId');

      const errorBody: ApiErrorResponse = {
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please try again later.',
          ...(requestId ? { requestId } : {}),
        },
      };

      return c.json(errorBody, 429, {
        'Retry-After': String(retryAfterSeconds),
      });
    }

    activeTimestamps.push(now);
    // Refresh LRU ordering on hit.
    buckets.delete(key);
    buckets.set(key, activeTimestamps);

    await next();
  };
}
