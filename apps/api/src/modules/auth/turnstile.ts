import type { AppEnv } from '../../env';
import { parseAllowedOrigins, resolveAppEnv } from '../../middleware/security';

export const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const TURNSTILE_DUMMY_ALWAYS_PASS_SECRET = '1x0000000000000000000000000000000AA';
export const TURNSTILE_DUMMY_ALWAYS_FAIL_SECRET = '2x0000000000000000000000000000000AA';
export const TURNSTILE_MAX_TOKEN_LENGTH = 2_048;
const TURNSTILE_FETCH_TIMEOUT_MS = 10_000;

export type TurnstileFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

type TurnstileEnv = Partial<
  Pick<AppEnv, 'APP_ENV' | 'TURNSTILE_SECRET_KEY' | 'WEB_URL' | 'API_URL'>
>;

function extractAllowedTurnstileHostnames(env: TurnstileEnv): Set<string> {
  const hostnames = new Set<string>();
  const origins = parseAllowedOrigins(env.WEB_URL, env.APP_ENV);
  for (const origin of origins) {
    try {
      hostnames.add(new URL(origin).hostname.toLowerCase());
    } catch {
      // Ignore invalid origin entries.
    }
  }
  const apiUrl = env.API_URL?.trim();
  if (apiUrl) {
    try {
      hostnames.add(new URL(apiUrl).hostname.toLowerCase());
    } catch {
      // Ignore invalid API_URL.
    }
  }
  return hostnames;
}

function isTurnstileSuccessPayload(
  payload: unknown,
  allowedHostnames: ReadonlySet<string>,
  enforceHostname: boolean,
): boolean {
  if (typeof payload !== 'object' || payload === null || !('success' in payload)) {
    return false;
  }
  if (payload.success !== true) {
    return false;
  }
  if (enforceHostname && allowedHostnames.size > 0) {
    const rawHostname =
      'hostname' in payload && typeof payload.hostname === 'string'
        ? payload.hostname.trim().toLowerCase()
        : '';
    if (rawHostname.length === 0 || !allowedHostnames.has(rawHostname)) {
      return false;
    }
  }
  return true;
}

/**
 * Validates a Cloudflare Turnstile response token against Cloudflare's siteverify endpoint.
 * In `development`, supports Cloudflare's dummy test secrets and allows unset secrets in local tests.
 * Always fails closed in non-development environments or when verification cannot be completed.
 */
export async function verifyTurnstile(
  token: string | null | undefined,
  env: TurnstileEnv,
  remoteIp?: string | null,
  fetchImpl: TurnstileFetch = fetch,
): Promise<boolean> {
  const appEnv = resolveAppEnv(env.APP_ENV);
  const secretKey = env.TURNSTILE_SECRET_KEY?.trim() ?? '';
  const normalizedToken = token?.trim() ?? '';

  if (secretKey.length === 0) {
    return appEnv === 'development';
  }

  if (normalizedToken.length === 0 || normalizedToken.length > TURNSTILE_MAX_TOKEN_LENGTH) {
    return false;
  }

  if (appEnv === 'development') {
    if (secretKey === TURNSTILE_DUMMY_ALWAYS_FAIL_SECRET) {
      return false;
    }
    if (secretKey === TURNSTILE_DUMMY_ALWAYS_PASS_SECRET) {
      return true;
    }
  }

  const formBody = new URLSearchParams();
  formBody.set('secret', secretKey);
  formBody.set('response', normalizedToken);
  const trimmedIp = remoteIp?.trim();
  if (trimmedIp) {
    formBody.set('remoteip', trimmedIp);
  }

  try {
    const signal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(TURNSTILE_FETCH_TIMEOUT_MS)
        : undefined;
    const response = await fetchImpl(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: formBody.toString(),
      ...(signal !== undefined ? { signal } : {}),
    });

    if (!response.ok) {
      return false;
    }

    const payload: unknown = await response.json();
    const allowedHostnames = extractAllowedTurnstileHostnames(env);
    const enforceHostname =
      appEnv === 'production' ||
      (appEnv !== 'development' && secretKey !== TURNSTILE_DUMMY_ALWAYS_PASS_SECRET);
    return isTurnstileSuccessPayload(payload, allowedHostnames, enforceHostname);
  } catch {
    return false;
  }
}
