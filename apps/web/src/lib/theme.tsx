import type { ThemeMode } from '@cedar/domain';
import { type ReactNode, createContext, useContext, useEffect, useMemo, useState } from 'react';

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

export const NAV_STYLES = ['tasks', 'editorial', 'compact'] as const;
export type NavStyle = (typeof NAV_STYLES)[number];
export const DEFAULT_NAV_STYLE: NavStyle = 'tasks';

export const TEXT_SCALES = ['compact', 'normal', 'large'] as const;
export type TextScale = (typeof TEXT_SCALES)[number];
export const DEFAULT_TEXT_SCALE: TextScale = 'normal';

export const EDITOR_WIDTHS = ['reading', 'full'] as const;
export type EditorWidth = (typeof EDITOR_WIDTHS)[number];
export const DEFAULT_EDITOR_WIDTH: EditorWidth = 'full';

export const TASK_DENSITIES = ['comfortable', 'compact'] as const;
export type TaskDensity = (typeof TASK_DENSITIES)[number];
export const DEFAULT_TASK_DENSITY: TaskDensity = 'comfortable';

export const THEME_STORAGE_KEY = 'cedar-theme';
export const PALETTE_STORAGE_KEY = 'cedar-palette';
export const NAV_STYLE_STORAGE_KEY = 'cedar-nav-style';
export const TEXT_SCALE_STORAGE_KEY = 'cedar-text-scale';
export const EDITOR_WIDTH_STORAGE_KEY = 'cedar-editor-width';
export const TASK_DENSITY_STORAGE_KEY = 'cedar-task-density';
export const REDUCE_MOTION_STORAGE_KEY = 'cedar-reduce-motion';

export const THEME_COLORS: Readonly<Record<ResolvedTheme, string>> = Object.freeze({
  light: '#fbf9fc',
  dark: '#000000',
});

const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';
const PALETTE_SET: ReadonlySet<string> = new Set(CEDAR_PALETTES);
const NAV_STYLE_SET: ReadonlySet<string> = new Set(NAV_STYLES);
const TEXT_SCALE_SET: ReadonlySet<string> = new Set(TEXT_SCALES);
const EDITOR_WIDTH_SET: ReadonlySet<string> = new Set(EDITOR_WIDTHS);
const TASK_DENSITY_SET: ReadonlySet<string> = new Set(TASK_DENSITIES);

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function isCedarPalette(value: unknown): value is CedarPalette {
  return typeof value === 'string' && PALETTE_SET.has(value);
}

export function isNavStyle(value: unknown): value is NavStyle {
  return typeof value === 'string' && NAV_STYLE_SET.has(value);
}

export function isTextScale(value: unknown): value is TextScale {
  return typeof value === 'string' && TEXT_SCALE_SET.has(value);
}

export function isEditorWidth(value: unknown): value is EditorWidth {
  return typeof value === 'string' && EDITOR_WIDTH_SET.has(value);
}

export function isTaskDensity(value: unknown): value is TaskDensity {
  return typeof value === 'string' && TASK_DENSITY_SET.has(value);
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
    // Ignore storage access errors.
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
    target?.setItem(PALETTE_STORAGE_KEY, palette);
  } catch {
    // Ignore storage access errors.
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
    target?.setItem(NAV_STYLE_STORAGE_KEY, navStyle);
  } catch {
    // Ignore storage access errors.
  }
}

export function readStoredTextScale(storage?: Pick<Storage, 'getItem'> | null): TextScale {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    const raw = target?.getItem(TEXT_SCALE_STORAGE_KEY);
    return isTextScale(raw) ? raw : DEFAULT_TEXT_SCALE;
  } catch {
    return DEFAULT_TEXT_SCALE;
  }
}

export function writeStoredTextScale(
  scale: TextScale,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    target?.setItem(TEXT_SCALE_STORAGE_KEY, scale);
  } catch {
    // Ignore storage access errors.
  }
}

export function readStoredEditorWidth(storage?: Pick<Storage, 'getItem'> | null): EditorWidth {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    const raw = target?.getItem(EDITOR_WIDTH_STORAGE_KEY);
    return isEditorWidth(raw) ? raw : DEFAULT_EDITOR_WIDTH;
  } catch {
    return DEFAULT_EDITOR_WIDTH;
  }
}

export function writeStoredEditorWidth(
  width: EditorWidth,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    target?.setItem(EDITOR_WIDTH_STORAGE_KEY, width);
  } catch {
    // Ignore storage access errors.
  }
}

export function readStoredTaskDensity(storage?: Pick<Storage, 'getItem'> | null): TaskDensity {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    const raw = target?.getItem(TASK_DENSITY_STORAGE_KEY);
    return isTaskDensity(raw) ? raw : DEFAULT_TASK_DENSITY;
  } catch {
    return DEFAULT_TASK_DENSITY;
  }
}

export function writeStoredTaskDensity(
  density: TaskDensity,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    target?.setItem(TASK_DENSITY_STORAGE_KEY, density);
  } catch {
    // Ignore storage access errors.
  }
}

export function readStoredReduceMotion(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    return target?.getItem(REDUCE_MOTION_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeStoredReduceMotion(
  reduceMotion: boolean,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    if (!target) {
      return;
    }
    if (reduceMotion) {
      target.setItem(REDUCE_MOTION_STORAGE_KEY, 'true');
    } else {
      target.removeItem(REDUCE_MOTION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors.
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
    meta.content = content;
    doc.head.appendChild(meta);
    return;
  }
  if (meta.content !== content) {
    meta.content = content;
  }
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

  if (root.dataset.theme !== resolvedTheme) {
    root.dataset.theme = resolvedTheme;
  }
  upsertMetaTag(doc, 'theme-color', THEME_COLORS[resolvedTheme]);
  upsertMetaTag(doc, 'color-scheme', mode === 'system' ? 'light dark' : resolvedTheme);
  upsertMetaTag(
    doc,
    'apple-mobile-web-app-status-bar-style',
    resolvedTheme === 'dark' ? 'black-translucent' : 'default',
  );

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
  if (doc.documentElement.dataset.palette !== palette) {
    doc.documentElement.dataset.palette = palette;
  }
}

export function applyNavStyleToDocument(
  navStyle: NavStyle,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): void {
  if (!doc) {
    return;
  }
  if (doc.documentElement.dataset.navStyle !== navStyle) {
    doc.documentElement.dataset.navStyle = navStyle;
  }
}

export function applyWorkspacePrefsToDocument(
  prefs: {
    readonly textScale: TextScale;
    readonly editorWidth: EditorWidth;
    readonly taskDensity: TaskDensity;
    readonly reduceMotion: boolean;
  },
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): void {
  if (!doc) {
    return;
  }
  const root = doc.documentElement;
  if (root.dataset.textScale !== prefs.textScale) {
    root.dataset.textScale = prefs.textScale;
  }
  if (root.dataset.editorWidth !== prefs.editorWidth) {
    root.dataset.editorWidth = prefs.editorWidth;
  }
  if (root.dataset.taskDensity !== prefs.taskDensity) {
    root.dataset.taskDensity = prefs.taskDensity;
  }
  if (prefs.reduceMotion) {
    if (root.dataset.reduceMotion !== 'true') {
      root.dataset.reduceMotion = 'true';
    }
  } else if (root.dataset.reduceMotion !== undefined) {
    delete root.dataset.reduceMotion;
  }
}

export interface ThemeActions {
  readonly setMode: (nextMode: ThemeMode) => void;
  readonly setPalette: (nextPalette: CedarPalette) => void;
  readonly setNavStyle: (nextNavStyle: NavStyle) => void;
  readonly setTextScale: (nextScale: TextScale) => void;
  readonly setEditorWidth: (nextWidth: EditorWidth) => void;
  readonly setTaskDensity: (nextDensity: TaskDensity) => void;
  readonly setReduceMotion: (nextReduce: boolean) => void;
}

export interface ThemeContextValue extends ThemeActions {
  readonly mode: ThemeMode;
  readonly resolvedTheme: ResolvedTheme;
  readonly palette: CedarPalette;
  readonly navStyle: NavStyle;
  readonly textScale: TextScale;
  readonly editorWidth: EditorWidth;
  readonly taskDensity: TaskDensity;
  readonly reduceMotion: boolean;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);
const ResolvedThemeContext = createContext<ResolvedTheme | null>(null);
const ThemeModeContext = createContext<ThemeMode | null>(null);
const NavStyleContext = createContext<NavStyle | null>(null);
const ReduceMotionContext = createContext<boolean | null>(null);
const ThemeActionsContext = createContext<ThemeActions | null>(null);

export interface ThemeProviderProps {
  readonly initialMode?: ThemeMode;
  readonly initialPalette?: CedarPalette;
  readonly initialNavStyle?: NavStyle;
  readonly initialTextScale?: TextScale;
  readonly initialEditorWidth?: EditorWidth;
  readonly initialTaskDensity?: TaskDensity;
  readonly initialReduceMotion?: boolean;
  readonly children?: ReactNode;
}

export function ThemeProvider({
  initialMode,
  initialPalette,
  initialNavStyle,
  initialTextScale,
  initialEditorWidth,
  initialTaskDensity,
  initialReduceMotion,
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
  const [textScale, setTextScaleState] = useState<TextScale>(
    () => initialTextScale ?? readStoredTextScale(),
  );
  const [editorWidth, setEditorWidthState] = useState<EditorWidth>(
    () => initialEditorWidth ?? readStoredEditorWidth(),
  );
  const [taskDensity, setTaskDensityState] = useState<TaskDensity>(
    () => initialTaskDensity ?? readStoredTaskDensity(),
  );
  const [reduceMotion, setReduceMotionState] = useState<boolean>(
    () => initialReduceMotion ?? readStoredReduceMotion(),
  );

  const resolvedTheme = resolveTheme(mode, systemTheme);

  const actions = useMemo<ThemeActions>(
    () => ({
      setMode: (nextMode: ThemeMode) => {
        setModeState(nextMode);
        writeStoredThemeMode(nextMode);
      },
      setPalette: (nextPalette: CedarPalette) => {
        setPaletteState(nextPalette);
        writeStoredPalette(nextPalette);
      },
      setNavStyle: (nextNavStyle: NavStyle) => {
        setNavStyleState(nextNavStyle);
        writeStoredNavStyle(nextNavStyle);
      },
      setTextScale: (nextScale: TextScale) => {
        setTextScaleState(nextScale);
        writeStoredTextScale(nextScale);
      },
      setEditorWidth: (nextWidth: EditorWidth) => {
        setEditorWidthState(nextWidth);
        writeStoredEditorWidth(nextWidth);
      },
      setTaskDensity: (nextDensity: TaskDensity) => {
        setTaskDensityState(nextDensity);
        writeStoredTaskDensity(nextDensity);
      },
      setReduceMotion: (nextReduce: boolean) => {
        setReduceMotionState(nextReduce);
        writeStoredReduceMotion(nextReduce);
      },
    }),
    [],
  );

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
    applyWorkspacePrefsToDocument({ textScale, editorWidth, taskDensity, reduceMotion });
  }, [textScale, editorWidth, taskDensity, reduceMotion]);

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
      } else if (event.key === TEXT_SCALE_STORAGE_KEY) {
        setTextScaleState(isTextScale(event.newValue) ? event.newValue : DEFAULT_TEXT_SCALE);
      } else if (event.key === EDITOR_WIDTH_STORAGE_KEY) {
        setEditorWidthState(isEditorWidth(event.newValue) ? event.newValue : DEFAULT_EDITOR_WIDTH);
      } else if (event.key === TASK_DENSITY_STORAGE_KEY) {
        setTaskDensityState(isTaskDensity(event.newValue) ? event.newValue : DEFAULT_TASK_DENSITY);
      } else if (event.key === REDUCE_MOTION_STORAGE_KEY) {
        setReduceMotionState(event.newValue === 'true');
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
      palette,
      navStyle,
      textScale,
      editorWidth,
      taskDensity,
      reduceMotion,
      ...actions,
    }),
    [
      mode,
      resolvedTheme,
      palette,
      navStyle,
      textScale,
      editorWidth,
      taskDensity,
      reduceMotion,
      actions,
    ],
  );

  return (
    <ThemeActionsContext.Provider value={actions}>
      <ThemeModeContext.Provider value={mode}>
        <ResolvedThemeContext.Provider value={resolvedTheme}>
          <NavStyleContext.Provider value={navStyle}>
            <ReduceMotionContext.Provider value={reduceMotion}>
              <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
            </ReduceMotionContext.Provider>
          </NavStyleContext.Provider>
        </ResolvedThemeContext.Provider>
      </ThemeModeContext.Provider>
    </ThemeActionsContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}

export function useResolvedTheme(): ResolvedTheme {
  const context = useContext(ResolvedThemeContext);
  if (context === null) {
    throw new Error('useResolvedTheme must be used within a ThemeProvider');
  }
  return context;
}

export function useThemeMode(): ThemeMode {
  const context = useContext(ThemeModeContext);
  if (context === null) {
    throw new Error('useThemeMode must be used within a ThemeProvider');
  }
  return context;
}

export function useNavStyle(): NavStyle {
  const context = useContext(NavStyleContext);
  if (context === null) {
    throw new Error('useNavStyle must be used within a ThemeProvider');
  }
  return context;
}

export function useReduceMotion(): boolean {
  const context = useContext(ReduceMotionContext);
  if (context === null) {
    throw new Error('useReduceMotion must be used within a ThemeProvider');
  }
  return context;
}

export function useThemeActions(): ThemeActions {
  const context = useContext(ThemeActionsContext);
  if (context === null) {
    throw new Error('useThemeActions must be used within a ThemeProvider');
  }
  return context;
}
