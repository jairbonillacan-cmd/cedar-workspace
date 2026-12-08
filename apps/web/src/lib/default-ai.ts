const DEFAULT_AI_STORAGE_KEY = 'cedar-default-ai';

/**
 * Single source of truth for the default AI auto-extraction preference.
 * Defaults to `true` for new workspaces unless explicitly turned off (`'false'`).
 */
export function readDefaultAiPreference(): boolean {
  try {
    if (typeof window === 'undefined') {
      return true;
    }
    return window.localStorage?.getItem(DEFAULT_AI_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function writeDefaultAiPreference(enabled: boolean): void {
  try {
    if (typeof window === 'undefined') {
      return;
    }
    window.localStorage?.setItem(DEFAULT_AI_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}
