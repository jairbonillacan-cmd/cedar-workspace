import type { ThemeMode } from '@cedar/domain';
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'cedar-theme';
export const THEME_COLORS: Readonly<Record<ResolvedTheme, string>> = Object.freeze({
  light: '#faf9f7',
  dark: '#000000',
});

const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function readStoredThemeMode(storage?: Pick<Storage, 'getItem'> | null): ThemeMode {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    const raw = target?.getItem(THEME_STORAGE_KEY);
    return isThemeMode(raw) ? raw : 'system';
  } catch {
    return 'system';
  }
}

export function writeStoredThemeMode(
  mode: ThemeMode,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    if (!target) {
      return;
    }
    if (mode === 'system') {
      target.removeItem(THEME_STORAGE_KEY);
    } else {
      target.setItem(THEME_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage access errors (e.g. privacy mode / blocked storage).
  }
}

export function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia(DARK_MEDIA_QUERY).matches ? 'dark' : 'light';
}

export function resolveTheme(mode: ThemeMode, systemTheme: ResolvedTheme): ResolvedTheme {
  return mode === 'system' ? systemTheme : mode;
}

function upsertMetaTag(doc: Document, name: string, content: string): void {
  let meta = doc.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!meta) {
    meta = doc.createElement('meta');
    meta.name = name;
    doc.head.appendChild(meta);
  }
  meta.content = content;
}

export function applyThemeToDocument(
  mode: ThemeMode,
  resolvedTheme: ResolvedTheme,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): void {
  if (!doc) {
    return;
  }
  doc.documentElement.dataset.theme = resolvedTheme;
  upsertMetaTag(doc, 'theme-color', THEME_COLORS[resolvedTheme]);
  upsertMetaTag(doc, 'color-scheme', mode === 'system' ? 'light dark' : resolvedTheme);
}

export interface ThemeContextValue {
  readonly mode: ThemeMode;
  readonly resolvedTheme: ResolvedTheme;
  readonly setMode: (nextMode: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  readonly initialMode?: ThemeMode;
  readonly children?: ReactNode;
}

export function ThemeProvider({ initialMode, children }: ThemeProviderProps): ReactNode {
  const [mode, setModeState] = useState<ThemeMode>(() => initialMode ?? readStoredThemeMode());
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());

  const resolvedTheme = resolveTheme(mode, systemTheme);

  const setMode = useCallback((nextMode: ThemeMode) => {
    setModeState(nextMode);
    writeStoredThemeMode(nextMode);
  }, []);

  useEffect(() => {
    applyThemeToDocument(mode, resolvedTheme);
  }, [mode, resolvedTheme]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaQuery = window.matchMedia(DARK_MEDIA_QUERY);
    const syncFromSystem = (event?: MediaQueryListEvent): void => {
      const matches = event ? event.matches : mediaQuery.matches;
      setSystemTheme(matches ? 'dark' : 'light');
    };

    syncFromSystem();

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', syncFromSystem);
      return () => {
        mediaQuery.removeEventListener('change', syncFromSystem);
      };
    }

    return undefined;
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleStorage = (event: StorageEvent): void => {
      if (event.key !== THEME_STORAGE_KEY) {
        return;
      }
      setModeState(isThemeMode(event.newValue) ? event.newValue : 'system');
    };

    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      mode,
      resolvedTheme,
      setMode,
    }),
    [mode, resolvedTheme, setMode],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
