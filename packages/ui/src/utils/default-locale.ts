export type DefaultUiLocale = 'es' | 'en';

export function resolveDefaultUiLocale(): DefaultUiLocale {
  if (
    typeof document !== 'undefined' &&
    document.documentElement.lang?.trim().toLowerCase().startsWith('en')
  ) {
    return 'en';
  }
  return 'es';
}
