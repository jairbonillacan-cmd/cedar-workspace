(() => {
  const THEME_KEY = 'cedar-theme';
  const PALETTE_KEY = 'cedar-palette';
  const NAV_STYLE_KEY = 'cedar-nav-style';
  const TEXT_SCALE_KEY = 'cedar-text-scale';
  const EDITOR_WIDTH_KEY = 'cedar-editor-width';
  const TASK_DENSITY_KEY = 'cedar-task-density';
  const REDUCE_MOTION_KEY = 'cedar-reduce-motion';

  const VALID_PALETTES = new Set([
    'oled',
    'cedar',
    'graphite',
    'crimson',
    'emerald',
    'cobalt',
    'violet',
    'rose',
  ]);
  const VALID_NAV_STYLES = new Set(['tasks', 'editorial', 'compact']);

  let mode = 'system';
  let palette = 'oled';
  let navStyle = 'tasks';
  let textScale = 'normal';
  let editorWidth = 'full';
  let taskDensity = 'comfortable';
  let reduceMotion = null;
  try {
    const storedTheme = localStorage.getItem(THEME_KEY);
    if (storedTheme === 'light' || storedTheme === 'dark' || storedTheme === 'system') {
      mode = storedTheme;
    }
    const storedPalette = localStorage.getItem(PALETTE_KEY);
    if (storedPalette && VALID_PALETTES.has(storedPalette)) {
      palette = storedPalette;
    }
    const storedNavStyle = localStorage.getItem(NAV_STYLE_KEY);
    if (storedNavStyle && VALID_NAV_STYLES.has(storedNavStyle)) {
      navStyle = storedNavStyle;
    }
    const storedScale = localStorage.getItem(TEXT_SCALE_KEY);
    if (storedScale === 'compact' || storedScale === 'normal' || storedScale === 'large') {
      textScale = storedScale;
    }
    const storedWidth = localStorage.getItem(EDITOR_WIDTH_KEY);
    if (storedWidth === 'reading' || storedWidth === 'full') {
      editorWidth = storedWidth;
    }
    const storedDensity = localStorage.getItem(TASK_DENSITY_KEY);
    if (storedDensity === 'comfortable' || storedDensity === 'compact') {
      taskDensity = storedDensity;
    }
    const storedReduceMotion = localStorage.getItem(REDUCE_MOTION_KEY);
    if (storedReduceMotion === 'true') {
      reduceMotion = true;
    } else if (storedReduceMotion === 'false') {
      reduceMotion = false;
    }
  } catch {}

  const prefersDark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const prefersReducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const resolved = mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
  const resolvedReduceMotion = reduceMotion === null ? prefersReducedMotion : reduceMotion;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.palette = palette;
  root.dataset.navStyle = navStyle;
  root.dataset.textScale = textScale;
  root.dataset.editorWidth = editorWidth;
  root.dataset.taskDensity = taskDensity;
  if (resolvedReduceMotion) {
    root.dataset.reduceMotion = 'true';
  }

  const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
  if (colorSchemeMeta) {
    colorSchemeMeta.setAttribute('content', mode === 'system' ? 'light dark' : resolved);
  }
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  if (themeColorMeta) {
    themeColorMeta.setAttribute('content', resolved === 'dark' ? '#000000' : '#fbf9fc');
  }
  const statusBarMeta = document.querySelector(
    'meta[name="apple-mobile-web-app-status-bar-style"]',
  );
  if (statusBarMeta) {
    statusBarMeta.setAttribute('content', resolved === 'dark' ? 'black-translucent' : 'default');
  }
})();
