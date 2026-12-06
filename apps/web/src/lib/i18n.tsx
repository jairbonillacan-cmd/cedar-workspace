import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  type TranslateFn,
  type Translator,
  createTranslator,
  isSupportedLocale,
} from '@cedar/i18n';
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

export const LOCALE_STORAGE_KEY = 'cedar-locale';

export function readStoredLocale(storage?: Pick<Storage, 'getItem'> | null): SupportedLocale {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    const raw = target?.getItem(LOCALE_STORAGE_KEY);
    return raw !== null && raw !== undefined && isSupportedLocale(raw) ? raw : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function writeStoredLocale(
  locale: SupportedLocale,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    target?.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage access errors.
  }
}

export interface I18nContextValue {
  readonly locale: SupportedLocale;
  readonly setLocale: (nextLocale: SupportedLocale) => void;
  readonly t: TranslateFn;
  readonly translator: Translator;
  readonly supportedLocales: readonly SupportedLocale[];
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  readonly initialLocale?: SupportedLocale;
  readonly children?: ReactNode;
}

export function I18nProvider({ initialLocale, children }: I18nProviderProps): ReactNode {
  const [locale, setLocaleState] = useState<SupportedLocale>(
    () => initialLocale ?? readStoredLocale(),
  );

  const setLocale = useCallback((nextLocale: SupportedLocale) => {
    setLocaleState(nextLocale);
    writeStoredLocale(nextLocale);
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const value = useMemo<I18nContextValue>(() => {
    const translator = createTranslator(locale);
    return {
      locale,
      setLocale,
      t: translator.t,
      translator,
      supportedLocales: SUPPORTED_LOCALES,
    };
  }, [locale, setLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return context;
}
