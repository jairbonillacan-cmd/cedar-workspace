export const DEFAULT_APP_NAME = 'Cedar';
export const DEFAULT_API_URL = 'http://localhost:8787';

export interface RawAppEnv {
  readonly VITE_APP_NAME?: string;
  readonly VITE_APP_SHORT_NAME?: string;
  readonly VITE_API_URL?: string;
  readonly VITE_TURNSTILE_SITE_KEY?: string;
  readonly VITE_VAPID_PUBLIC_KEY?: string;
}

export interface AppEnv {
  readonly appName: string;
  readonly appShortName: string;
  readonly apiUrl: string;
  readonly turnstileSiteKey: string;
  readonly vapidPublicKey: string;
}

function readTrimmed(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.replace(/\/+$/, '');
}

export function resolveAppEnv(raw: RawAppEnv): AppEnv {
  const appName = readTrimmed(raw.VITE_APP_NAME) || DEFAULT_APP_NAME;
  const appShortName = readTrimmed(raw.VITE_APP_SHORT_NAME) || appName;
  const apiUrl = normalizeBaseUrl(readTrimmed(raw.VITE_API_URL) || DEFAULT_API_URL);
  const turnstileSiteKey = readTrimmed(raw.VITE_TURNSTILE_SITE_KEY);
  const vapidPublicKey = readTrimmed(raw.VITE_VAPID_PUBLIC_KEY);

  return Object.freeze({
    appName,
    appShortName,
    apiUrl,
    turnstileSiteKey,
    vapidPublicKey,
  });
}

export const appEnv: AppEnv = resolveAppEnv(import.meta.env);
