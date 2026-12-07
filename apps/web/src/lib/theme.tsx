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

export const CEDAR_PALETTES = [
  'oled',
  'cedar',
  'graphite',
  'crimson',
  'emerald',
  'cobalt',
  'violet',
  'rose',
] as const;

export type CedarPalette = (typeof CEDAR_PALETTES)[number];
export const DEFAULT_PALETTE: CedarPalette = 'oled';

export const NAV_STYLES = ['editorial', 'rail', 'classic', 'pill'] as const;
export type NavStyle = (typeof NAV_STYLES)[number];
export const DEFAULT_NAV_STYLE: NavStyle = 'editorial';

export const THEME_STORAGE_KEY = 'cedar-theme';
export const PALETTE_STORAGE_KEY = 'cedar-palette';
export const NAV_STYLE_STORAGE_KEY = 'cedar-nav-style';

export const THEME_COLORS: Readonly<Record<ResolvedTheme, string>> = Object.freeze({
  light: '#fbf9fc',
  dark: '#000000',
});

const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';
const PALETTE_SET: ReadonlySet<string> = new Set(CEDAR_PALETTES);
const NAV_STYLE_SET: ReadonlySet<string> = new Set(NAV_STYLES);

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function isCedarPalette(value: unknown): value is CedarPalette {
  return typeof value === 'string' && PALETTE_SET.has(value);
}

export function isNavStyle(value: unknown): value is NavStyle {
  return typeof value === 'string' && NAV_STYLE_SET.has(value);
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

export function readStoredPalette(storage?: Pick<Storage, 'getItem'> | null): CedarPalette {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    const raw = target?.getItem(PALETTE_STORAGE_KEY);
    return isCedarPalette(raw) ? raw : DEFAULT_PALETTE;
  } catch {
    return DEFAULT_PALETTE;
  }
}

export function writeStoredPalette(
  palette: CedarPalette,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    if (!target) {
      return;
    }
    target.setItem(PALETTE_STORAGE_KEY, palette);
  } catch {
    // Ignore storage access errors (e.g. privacy mode / blocked storage).
  }
}

export function readStoredNavStyle(storage?: Pick<Storage, 'getItem'> | null): NavStyle {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    const raw = target?.getItem(NAV_STYLE_STORAGE_KEY);
    return isNavStyle(raw) ? raw : DEFAULT_NAV_STYLE;
  } catch {
    return DEFAULT_NAV_STYLE;
  }
}

export function writeStoredNavStyle(
  navStyle: NavStyle,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    if (!target) {
      return;
    }
    target.setItem(NAV_STYLE_STORAGE_KEY, navStyle);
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
  const root = doc.documentElement;
  const previousTheme = root.dataset.theme;
  const isSwitching = previousTheme !== undefined && previousTheme !== resolvedTheme;

  if (isSwitching) {
    root.setAttribute('data-theme-switching', '');
  }

  root.dataset.theme = resolvedTheme;
  upsertMetaTag(doc, 'theme-color', THEME_COLORS[resolvedTheme]);
  upsertMetaTag(doc, 'color-scheme', mode === 'system' ? 'light dark' : resolvedTheme);

  if (isSwitching) {
    // Force a synchronous style recalc while transitions are frozen so every surface flips atomically.
    void (doc.body ?? root).offsetHeight;
    root.removeAttribute('data-theme-switching');
  }
}

export function applyPaletteToDocument(
  palette: CedarPalette,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): void {
  if (!doc) {
    return;
  }
  doc.documentElement.dataset.palette = palette;
}

export function applyNavStyleToDocument(
  navStyle: NavStyle,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): void {
  if (!doc) {
    return;
  }
  doc.documentElement.dataset.navStyle = navStyle;
}

export interface ThemeContextValue {
  readonly mode: ThemeMode;
  readonly resolvedTheme: ResolvedTheme;
  readonly setMode: (nextMode: ThemeMode) => void;
  readonly palette: CedarPalette;
  readonly setPalette: (nextPalette: CedarPalette) => void;
  readonly navStyle: NavStyle;
  readonly setNavStyle: (nextNavStyle: NavStyle) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  readonly initialMode?: ThemeMode;
  readonly initialPalette?: CedarPalette;
  readonly initialNavStyle?: NavStyle;
  readonly children?: ReactNode;
}

export function ThemeProvider({
  initialMode,
  initialPalette,
  initialNavStyle,
  children,
}: ThemeProviderProps): ReactNode {
  const [mode, setModeState] = useState<ThemeMode>(() => initialMode ?? readStoredThemeMode());
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());
  const [palette, setPaletteState] = useState<CedarPalette>(
    () => initialPalette ?? readStoredPalette(),
  );
  const [navStyle, setNavStyleState] = useState<NavStyle>(
    () => initialNavStyle ?? readStoredNavStyle(),
  );

  const resolvedTheme = resolveTheme(mode, systemTheme);

  const setMode = useCallback((nextMode: ThemeMode) => {
    setModeState(nextMode);
    writeStoredThemeMode(nextMode);
  }, []);

  const setPalette = useCallback((nextPalette: CedarPalette) => {
    setPaletteState(nextPalette);
    writeStoredPalette(nextPalette);
  }, []);

  const setNavStyle = useCallback((nextNavStyle: NavStyle) => {
    setNavStyleState(nextNavStyle);
    writeStoredNavStyle(nextNavStyle);
  }, []);

  useEffect(() => {
    applyThemeToDocument(mode, resolvedTheme);
  }, [mode, resolvedTheme]);

  useEffect(() => {
    applyPaletteToDocument(palette);
  }, [palette]);

  useEffect(() => {
    applyNavStyleToDocument(navStyle);
  }, [navStyle]);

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
      if (event.key === THEME_STORAGE_KEY) {
        setModeState(isThemeMode(event.newValue) ? event.newValue : 'system');
      } else if (event.key === PALETTE_STORAGE_KEY) {
        setPaletteState(isCedarPalette(event.newValue) ? event.newValue : DEFAULT_PALETTE);
      } else if (event.key === NAV_STYLE_STORAGE_KEY) {
        setNavStyleState(isNavStyle(event.newValue) ? event.newValue : DEFAULT_NAV_STYLE);
      }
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
      palette,
      setPalette,
      navStyle,
      setNavStyle,
    }),
    [mode, resolvedTheme, setMode, palette, setPalette, navStyle, setNavStyle],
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
