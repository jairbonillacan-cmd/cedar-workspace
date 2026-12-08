import { isCedarApiError } from '@cedar/api-client/lite';
import type { TranslateFn, TranslationKey } from '@cedar/i18n';
import { readDefaultAiPreference, writeDefaultAiPreference } from '../../lib/default-ai';

export const DEFAULT_AI_STORAGE_KEY = 'cedar-default-ai';

export type SettingsTab = 'account' | 'credits' | 'preferences';

export function resolveSettingsTab(raw: string | null | undefined): SettingsTab {
  switch (raw) {
    case 'credits':
    case 'usage':
      return 'credits';
    case 'preferences':
    case 'appearance':
    case 'theme':
    case 'ai':
      return 'preferences';
    default:
      return 'account';
  }
}

export function readStoredDefaultAi(storage?: Pick<Storage, 'getItem'> | null): boolean {
  if (storage === undefined) {
    return readDefaultAiPreference();
  }
  try {
    return storage?.getItem(DEFAULT_AI_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function writeStoredDefaultAi(
  enabled: boolean,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  if (storage === undefined) {
    writeDefaultAiPreference(enabled);
    return;
  }
  try {
    if (!storage) {
      return;
    }
    storage.setItem(DEFAULT_AI_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage access errors.
  }
}

export function mapApiErrorMessage(error: unknown, t: TranslateFn): string {
  if (isCedarApiError(error)) {
    const key: TranslationKey = `errors.${error.code}`;
    return t(key);
  }
  return t('errors.INTERNAL_ERROR');
}

export function resolveBrowserTimezone(): string {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (typeof tz === 'string' && tz.trim().length > 0) {
        return tz.trim().slice(0, 64);
      }
    }
  } catch {
    // Fall back to UTC if browser Intl lacks timezone support.
  }
  return 'UTC';
}

export function normalizeTimeOfDayInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const hhmm = trimmed.length >= 5 ? trimmed.slice(0, 5) : trimmed;
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm) ? hhmm : null;
}

/**
 * Detects iOS Safari running in a regular browser tab (non-standalone PWA),
 * where Web Push requires installing the app to the Home Screen first.
 */
export function isIosSafariNonStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent || '';
  const isIosDevice =
    /(iPad|iPhone|iPod)/i.test(ua) ||
    (navigator.platform === 'MacIntel' &&
      typeof navigator.maxTouchPoints === 'number' &&
      navigator.maxTouchPoints > 1);
  if (!isIosDevice) {
    return false;
  }
  const navWithStandalone = navigator as Navigator & { readonly standalone?: boolean };
  const isStandalone =
    navWithStandalone.standalone === true ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches);
  return !isStandalone;
}
