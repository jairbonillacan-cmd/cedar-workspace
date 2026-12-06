import type { AppEnv } from '../../env';
import { resolveAppEnv } from '../../middleware/security';

export const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const TURNSTILE_DUMMY_ALWAYS_PASS_SECRET = '1x0000000000000000000000000000000AA';
export const TURNSTILE_DUMMY_ALWAYS_FAIL_SECRET = '2x0000000000000000000000000000000AA';

export type TurnstileFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

type TurnstileEnv = Partial<Pick<AppEnv, 'APP_ENV' | 'TURNSTILE_SECRET_KEY'>>;

function isTurnstileSuccessPayload(payload: unknown): boolean {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    'success' in payload &&
    payload.success === true
  );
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

  if (normalizedToken.length === 0) {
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
    const response = await fetchImpl(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: formBody.toString(),
    });

    if (!response.ok) {
      return false;
    }

    const payload: unknown = await response.json();
    return isTurnstileSuccessPayload(payload);
  } catch {
    return false;
  }
}
