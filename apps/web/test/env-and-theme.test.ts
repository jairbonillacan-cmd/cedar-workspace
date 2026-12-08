import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { getWebClients, resetWebClients } from '../src/lib/clients';
import { DEFAULT_API_URL, DEFAULT_APP_NAME, resolveAppEnv } from '../src/lib/env';
import { I18nProvider, LOCALE_STORAGE_KEY, useI18n } from '../src/lib/i18n';
import { Link, RouterProvider, buildPath, matchAppRoute, useRouter } from '../src/lib/router';
import {
  DEFAULT_EDITOR_WIDTH,
  DEFAULT_NAV_STYLE,
  DEFAULT_PALETTE,
  DEFAULT_TASK_DENSITY,
  DEFAULT_TEXT_SCALE,
  EDITOR_WIDTH_STORAGE_KEY,
  NAV_STYLE_STORAGE_KEY,
  PALETTE_STORAGE_KEY,
  REDUCE_MOTION_STORAGE_KEY,
  TASK_DENSITY_STORAGE_KEY,
  TEXT_SCALE_STORAGE_KEY,
  THEME_COLORS,
  THEME_STORAGE_KEY,
  ThemeProvider,
  readStoredEditorWidth,
  readStoredNavStyle,
  readStoredPalette,
  readStoredReduceMotion,
  readStoredTaskDensity,
  readStoredTextScale,
  readStoredThemeMode,
  useNavStyle,
  useReduceMotion,
  useResolvedTheme,
  useTheme,
  useThemeActions,
  useThemeMode,
} from '../src/lib/theme';

interface MockMatchMediaController {
  setMatches: (nextMatches: boolean) => void;
}

function installMatchMediaMock(initialMatches: boolean): MockMatchMediaController {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  const mockMediaQueryList: MediaQueryList = {
    get matches() {
      return matches;
    },
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === 'function') {
        listeners.add(listener as (event: MediaQueryListEvent) => void);
      }
    },
    removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === 'function') {
        listeners.delete(listener as (event: MediaQueryListEvent) => void);
      }
    },
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  };

  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn(() => mockMediaQueryList),
  });

  return {
    setMatches(nextMatches: boolean) {
      matches = nextMatches;
      const event = {
        matches: nextMatches,
        media: '(prefers-color-scheme: dark)',
      } as MediaQueryListEvent;
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

function ThemeHarness() {
  const {
    mode,
    resolvedTheme,
    setMode,
    palette,
    setPalette,
    navStyle,
    setNavStyle,
    textScale,
    setTextScale,
    editorWidth,
    setEditorWidth,
    taskDensity,
    setTaskDensity,
    reduceMotion,
    setReduceMotion,
  } = useTheme();
  return createElement(
    'div',
    null,
    createElement('span', { 'data-testid': 'theme-mode' }, mode),
    createElement('span', { 'data-testid': 'theme-resolved' }, resolvedTheme),
    createElement('span', { 'data-testid': 'theme-palette' }, palette),
    createElement('span', { 'data-testid': 'theme-nav-style' }, navStyle),
    createElement('span', { 'data-testid': 'theme-text-scale' }, textScale),
    createElement('span', { 'data-testid': 'theme-editor-width' }, editorWidth),
    createElement('span', { 'data-testid': 'theme-task-density' }, taskDensity),
    createElement('span', { 'data-testid': 'theme-reduce-motion' }, String(reduceMotion)),
    createElement('button', { type: 'button', onClick: () => setMode('dark') }, 'set-dark'),
    createElement('button', { type: 'button', onClick: () => setMode('light') }, 'set-light'),
    createElement('button', { type: 'button', onClick: () => setMode('system') }, 'set-system'),
    createElement(
      'button',
      { type: 'button', onClick: () => setPalette('emerald') },
      'set-palette-emerald',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => setNavStyle('editorial') },
      'set-nav-editorial',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => setNavStyle('compact') },
      'set-nav-compact',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => setTextScale('large') },
      'set-text-large',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => setEditorWidth('reading') },
      'set-width-reading',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => setTaskDensity('compact') },
      'set-density-compact',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => setReduceMotion(true) },
      'set-reduce-motion',
    ),
  );
}

function I18nHarness() {
  const { locale, setLocale, t } = useI18n();
  return createElement(
    'div',
    null,
    createElement('span', { 'data-testid': 'locale' }, locale),
    createElement('span', { 'data-testid': 'label' }, t('nav.notes')),
    createElement('button', { type: 'button', onClick: () => setLocale('en') }, 'switch-en'),
  );
}

function RouterHarness() {
  const { pathname, route, query, push, replace } = useRouter();
  return createElement(
    'div',
    null,
    createElement('span', { 'data-testid': 'pathname' }, pathname),
    createElement('span', { 'data-testid': 'route' }, route),
    createElement('span', { 'data-testid': 'filter' }, query.get('filter') ?? ''),
    createElement(
      'button',
      { type: 'button', onClick: () => push('/tasks', { query: { filter: 'today' } }) },
      'push-tasks',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => replace('/settings', { query: { tab: 'theme' } }) },
      'replace-settings',
    ),
    createElement(Link, { to: '/calendar', query: { view: 'week' } }, 'go-calendar'),
  );
}

describe('resolveAppEnv', () => {
  it('applies Cedar defaults when env vars are missing or blank', () => {
    const env = resolveAppEnv({
      VITE_APP_NAME: '   ',
      VITE_APP_SHORT_NAME: '',
      VITE_API_URL: ' ',
    });

    expect(env.appName).toBe(DEFAULT_APP_NAME);
    expect(env.appShortName).toBe(DEFAULT_APP_NAME);
    expect(env.apiUrl).toBe(DEFAULT_API_URL);
    expect(env.turnstileSiteKey).toBe('');
    expect(env.vapidPublicKey).toBe('');
  });

  it('normalizes custom branding and strips trailing slashes from apiUrl', () => {
    const env = resolveAppEnv({
      VITE_APP_NAME: '  Cedar Studio  ',
      VITE_API_URL: 'https://api.example.com///',
      VITE_TURNSTILE_SITE_KEY: ' 1x00000000000000000000AA ',
      VITE_VAPID_PUBLIC_KEY: ' BN-test-vapid-key ',
    });

    expect(env.appName).toBe('Cedar Studio');
    expect(env.appShortName).toBe('Cedar Studio');
    expect(env.apiUrl).toBe('https://api.example.com');
    expect(env.turnstileSiteKey).toBe('1x00000000000000000000AA');
    expect(env.vapidPublicKey).toBe('BN-test-vapid-key');
  });

  it('resolves same-origin empty apiUrl in production when VITE_API_URL is missing or blank', () => {
    expect(resolveAppEnv({ PROD: true }).apiUrl).toBe('');
    expect(resolveAppEnv({ PROD: true, VITE_API_URL: '' }).apiUrl).toBe('');
    expect(resolveAppEnv({ PROD: true, VITE_API_URL: '   ' }).apiUrl).toBe('');
  });

  it('resolves same-origin empty apiUrl when VITE_API_URL is "same-origin" case-insensitively', () => {
    expect(resolveAppEnv({ VITE_API_URL: 'same-origin' }).apiUrl).toBe('');
    expect(resolveAppEnv({ VITE_API_URL: '  SAME-ORIGIN  ', PROD: false }).apiUrl).toBe('');
    expect(resolveAppEnv({ VITE_API_URL: 'Same-Origin', PROD: true }).apiUrl).toBe('');
  });

  it('allows an explicit VITE_API_URL to override both PROD and same-origin defaults', () => {
    const env = resolveAppEnv({
      PROD: true,
      VITE_API_URL: ' https://api.example.com/// ',
    });

    expect(env.apiUrl).toBe('https://api.example.com');
  });
});

describe('ThemeProvider and useTheme', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-palette');
    document.documentElement.removeAttribute('data-nav-style');
    document.documentElement.removeAttribute('data-text-scale');
    document.documentElement.removeAttribute('data-editor-width');
    document.documentElement.removeAttribute('data-task-density');
    document.documentElement.removeAttribute('data-reduce-motion');
    document.head.innerHTML =
      '<meta name="color-scheme" content="light dark" /><meta name="theme-color" content="#faf9f7" />';
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('syncs data-theme, theme-color (#fbf9fc light / #000000 OLED dark), color-scheme, and localStorage across theme modes', () => {
    installMatchMediaMock(false);

    expect(THEME_COLORS.light).toBe('#fbf9fc');
    expect(THEME_COLORS.dark).toBe('#000000');

    render(createElement(ThemeProvider, null, createElement(ThemeHarness)));

    expect(screen.getByTestId('theme-mode')).toHaveTextContent('system');
    expect(screen.getByTestId('theme-resolved')).toHaveTextContent('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(
      THEME_COLORS.light,
    );
    expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe(
      'light dark',
    );

    fireEvent.click(screen.getByText('set-dark'));

    expect(screen.getByTestId('theme-mode')).toHaveTextContent('dark');
    expect(screen.getByTestId('theme-resolved')).toHaveTextContent('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.hasAttribute('data-theme-switching')).toBe(false);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(
      THEME_COLORS.dark,
    );
    expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe(
      'dark',
    );

    fireEvent.click(screen.getByText('set-system'));

    expect(screen.getByTestId('theme-mode')).toHaveTextContent('system');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe(
      'light dark',
    );
  });

  it('persists palette, navStyle (tasks default), and functional workspace preferences (textScale, editorWidth, taskDensity, reduceMotion)', () => {
    installMatchMediaMock(false);

    expect(DEFAULT_PALETTE).toBe('oled');
    expect(DEFAULT_NAV_STYLE).toBe('tasks');
    expect(DEFAULT_TEXT_SCALE).toBe('normal');
    expect(DEFAULT_EDITOR_WIDTH).toBe('full');
    expect(DEFAULT_TASK_DENSITY).toBe('comfortable');

    render(createElement(ThemeProvider, null, createElement(ThemeHarness)));

    expect(screen.getByTestId('theme-palette')).toHaveTextContent('oled');
    expect(document.documentElement.dataset.palette).toBe('oled');
    expect(screen.getByTestId('theme-nav-style')).toHaveTextContent('tasks');
    expect(document.documentElement.dataset.navStyle).toBe('tasks');
    expect(document.documentElement.dataset.textScale).toBe('normal');
    expect(document.documentElement.dataset.editorWidth).toBe('full');
    expect(document.documentElement.dataset.taskDensity).toBe('comfortable');

    fireEvent.click(screen.getByText('set-palette-emerald'));
    expect(screen.getByTestId('theme-palette')).toHaveTextContent('emerald');
    expect(document.documentElement.dataset.palette).toBe('emerald');
    expect(window.localStorage.getItem(PALETTE_STORAGE_KEY)).toBe('emerald');

    fireEvent.click(screen.getByText('set-nav-editorial'));
    expect(screen.getByTestId('theme-nav-style')).toHaveTextContent('editorial');
    expect(document.documentElement.dataset.navStyle).toBe('editorial');
    expect(window.localStorage.getItem(NAV_STYLE_STORAGE_KEY)).toBe('editorial');

    fireEvent.click(screen.getByText('set-nav-compact'));
    expect(screen.getByTestId('theme-nav-style')).toHaveTextContent('compact');
    expect(document.documentElement.dataset.navStyle).toBe('compact');
    expect(window.localStorage.getItem(NAV_STYLE_STORAGE_KEY)).toBe('compact');

    fireEvent.click(screen.getByText('set-text-large'));
    expect(screen.getByTestId('theme-text-scale')).toHaveTextContent('large');
    expect(document.documentElement.dataset.textScale).toBe('large');
    expect(window.localStorage.getItem(TEXT_SCALE_STORAGE_KEY)).toBe('large');

    fireEvent.click(screen.getByText('set-width-reading'));
    expect(screen.getByTestId('theme-editor-width')).toHaveTextContent('reading');
    expect(document.documentElement.dataset.editorWidth).toBe('reading');
    expect(window.localStorage.getItem(EDITOR_WIDTH_STORAGE_KEY)).toBe('reading');

    fireEvent.click(screen.getByText('set-density-compact'));
    expect(screen.getByTestId('theme-task-density')).toHaveTextContent('compact');
    expect(document.documentElement.dataset.taskDensity).toBe('compact');
    expect(window.localStorage.getItem(TASK_DENSITY_STORAGE_KEY)).toBe('compact');

    fireEvent.click(screen.getByText('set-reduce-motion'));
    expect(screen.getByTestId('theme-reduce-motion')).toHaveTextContent('true');
    expect(document.documentElement.dataset.reduceMotion).toBe('true');
    expect(window.localStorage.getItem(REDUCE_MOTION_STORAGE_KEY)).toBe('true');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: NAV_STYLE_STORAGE_KEY, newValue: 'tasks' }),
      );
      window.dispatchEvent(
        new StorageEvent('storage', { key: TEXT_SCALE_STORAGE_KEY, newValue: 'compact' }),
      );
      window.dispatchEvent(
        new StorageEvent('storage', { key: EDITOR_WIDTH_STORAGE_KEY, newValue: 'full' }),
      );
    });

    expect(screen.getByTestId('theme-nav-style')).toHaveTextContent('tasks');
    expect(document.documentElement.dataset.navStyle).toBe('tasks');
    expect(screen.getByTestId('theme-text-scale')).toHaveTextContent('compact');
    expect(document.documentElement.dataset.textScale).toBe('compact');
    expect(screen.getByTestId('theme-editor-width')).toHaveTextContent('full');
    expect(document.documentElement.dataset.editorWidth).toBe('full');
  });

  it('reacts to OS prefers-color-scheme changes in system mode while preserving explicit pins', () => {
    const media = installMatchMediaMock(false);

    render(createElement(ThemeProvider, null, createElement(ThemeHarness)));
    expect(screen.getByTestId('theme-resolved')).toHaveTextContent('light');

    act(() => {
      media.setMatches(true);
    });
    expect(screen.getByTestId('theme-resolved')).toHaveTextContent('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(
      THEME_COLORS.dark,
    );

    fireEvent.click(screen.getByText('set-light'));
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    act(() => {
      media.setMatches(false);
    });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(screen.getByTestId('theme-resolved')).toHaveTextContent('light');
  });

  it('syncs theme across browser tabs via storage events', () => {
    installMatchMediaMock(false);

    render(createElement(ThemeProvider, null, createElement(ThemeHarness)));
    expect(screen.getByTestId('theme-mode')).toHaveTextContent('system');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'dark' }),
      );
    });

    expect(screen.getByTestId('theme-mode')).toHaveTextContent('dark');
    expect(screen.getByTestId('theme-resolved')).toHaveTextContent('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('falls back safely when storage access throws', () => {
    const brokenStorage = {
      getItem: () => {
        throw new Error('Blocked');
      },
    };
    expect(readStoredThemeMode(brokenStorage)).toBe('system');
    expect(readStoredPalette(brokenStorage)).toBe('oled');
    expect(readStoredNavStyle(brokenStorage)).toBe('tasks');
    expect(readStoredTextScale(brokenStorage)).toBe('normal');
    expect(readStoredEditorWidth(brokenStorage)).toBe('full');
    expect(readStoredTaskDensity(brokenStorage)).toBe('comfortable');
    expect(readStoredReduceMotion(brokenStorage)).toBe(false);
  });

  it('isolates narrow theme selector subscribers so palette and textScale updates trigger 0 re-renders', () => {
    installMatchMediaMock(false);

    const renders = {
      navStyle: 0,
      reduceMotion: 0,
      resolvedTheme: 0,
      mode: 0,
      actions: 0,
    };

    function NavStyleProbe() {
      renders.navStyle += 1;
      const navStyle = useNavStyle();
      return createElement('span', { 'data-testid': 'probe-nav-style' }, navStyle);
    }

    function ReduceMotionProbe() {
      renders.reduceMotion += 1;
      const reduceMotion = useReduceMotion();
      return createElement('span', { 'data-testid': 'probe-reduce-motion' }, String(reduceMotion));
    }

    function ResolvedThemeProbe() {
      renders.resolvedTheme += 1;
      const resolvedTheme = useResolvedTheme();
      return createElement('span', { 'data-testid': 'probe-resolved-theme' }, resolvedTheme);
    }

    function ThemeModeProbe() {
      renders.mode += 1;
      const mode = useThemeMode();
      return createElement('span', { 'data-testid': 'probe-theme-mode' }, mode);
    }

    function ActionsProbe() {
      renders.actions += 1;
      const actions = useThemeActions();
      return createElement(
        'div',
        null,
        createElement(
          'button',
          { type: 'button', onClick: () => actions.setPalette('emerald') },
          'narrow-palette-emerald',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => actions.setTextScale('large') },
          'narrow-text-large',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => actions.setNavStyle('editorial') },
          'narrow-nav-editorial',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => actions.setReduceMotion(true) },
          'narrow-reduce-motion',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => actions.setMode('dark') },
          'narrow-mode-dark',
        ),
      );
    }

    render(
      createElement(
        ThemeProvider,
        null,
        createElement(NavStyleProbe),
        createElement(ReduceMotionProbe),
        createElement(ResolvedThemeProbe),
        createElement(ThemeModeProbe),
        createElement(ActionsProbe),
      ),
    );

    expect(renders).toEqual({
      navStyle: 1,
      reduceMotion: 1,
      resolvedTheme: 1,
      mode: 1,
      actions: 1,
    });

    fireEvent.click(screen.getByText('narrow-palette-emerald'));
    fireEvent.click(screen.getByText('narrow-text-large'));

    expect(document.documentElement.dataset.palette).toBe('emerald');
    expect(document.documentElement.dataset.textScale).toBe('large');
    expect(renders).toEqual({
      navStyle: 1,
      reduceMotion: 1,
      resolvedTheme: 1,
      mode: 1,
      actions: 1,
    });

    fireEvent.click(screen.getByText('narrow-nav-editorial'));
    expect(screen.getByTestId('probe-nav-style')).toHaveTextContent('editorial');
    expect(renders).toEqual({
      navStyle: 2,
      reduceMotion: 1,
      resolvedTheme: 1,
      mode: 1,
      actions: 1,
    });

    fireEvent.click(screen.getByText('narrow-reduce-motion'));
    expect(screen.getByTestId('probe-reduce-motion')).toHaveTextContent('true');
    expect(renders).toEqual({
      navStyle: 2,
      reduceMotion: 2,
      resolvedTheme: 1,
      mode: 1,
      actions: 1,
    });

    fireEvent.click(screen.getByText('narrow-mode-dark'));
    expect(screen.getByTestId('probe-resolved-theme')).toHaveTextContent('dark');
    expect(screen.getByTestId('probe-theme-mode')).toHaveTextContent('dark');
    expect(renders).toEqual({
      navStyle: 2,
      reduceMotion: 2,
      resolvedTheme: 2,
      mode: 2,
      actions: 1,
    });
  });
});

describe('I18nProvider, RouterProvider, and client stubs', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
  });

  it('defaults to Spanish and switches cleanly to English', () => {
    render(createElement(I18nProvider, null, createElement(I18nHarness)));

    expect(screen.getByTestId('locale')).toHaveTextContent('es');
    expect(screen.getByTestId('label')).toHaveTextContent('Notas');
    expect(document.documentElement.lang).toBe('es');

    fireEvent.click(screen.getByText('switch-en'));

    expect(screen.getByTestId('locale')).toHaveTextContent('en');
    expect(screen.getByTestId('label')).toHaveTextContent('Notes');
    expect(document.documentElement.lang).toBe('en');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
  });

  it('navigates with push, replace, and Link while parsing query parameters', () => {
    expect(matchAppRoute('/notes/abc')).toBe('/notes');
    expect(buildPath('/tasks', { query: { filter: 'today', empty: null } })).toBe(
      '/tasks?filter=today',
    );

    render(createElement(RouterProvider, { initialUrl: '/notes' }, createElement(RouterHarness)));

    expect(screen.getByTestId('route')).toHaveTextContent('/notes');

    fireEvent.click(screen.getByText('push-tasks'));
    expect(screen.getByTestId('route')).toHaveTextContent('/tasks');
    expect(screen.getByTestId('filter')).toHaveTextContent('today');
    expect(window.location.pathname).toBe('/tasks');
    expect(window.location.search).toBe('?filter=today');

    fireEvent.click(screen.getByText('replace-settings'));
    expect(screen.getByTestId('route')).toHaveTextContent('/settings');
    expect(window.location.search).toBe('?tab=theme');

    fireEvent.click(screen.getByText('go-calendar'));
    expect(screen.getByTestId('route')).toHaveTextContent('/calendar');
    expect(window.location.search).toBe('?view=week');
  });

  it('provides wired Cedar web clients targeting appEnv.apiUrl', () => {
    const clients = getWebClients();
    expect(clients.apiClient.baseUrl).toBe(DEFAULT_API_URL);
    expect(typeof clients.apiClient.auth.getSession).toBe('function');
    expect(typeof clients.apiClient.sync.push).toBe('function');
    expect(clients.syncEngine.getSnapshot().state).toBe('idle');
    expect(typeof clients.syncEngine.saveNoteLocal).toBe('function');
  });

  it('renders the App shell and switches to lazy routes', async () => {
    installMatchMediaMock(false);
    render(createElement(App, { initialUrl: '/settings' }));

    const heading = await screen.findByRole('heading', { name: 'Ajustes' });
    expect(heading).toBeInTheDocument();
  });

  it('renders a single top-level <main> landmark on auth routes and dedicated empty states on /tasks and /calendar', async () => {
    installMatchMediaMock(false);

    const loginView = render(createElement(App, { initialUrl: '/login' }));
    await screen.findByRole('heading', { level: 1, name: 'Iniciar sesión' });
    expect(loginView.container.querySelectorAll('main')).toHaveLength(1);
    expect(loginView.container.querySelector('main')?.id).toBe('main-content');
    loginView.unmount();

    const tasksView = render(createElement(App, { initialUrl: '/tasks' }));
    expect(await screen.findByText('Aún no tienes tareas')).toBeInTheDocument();
    expect(screen.queryByText('Aún no tienes notas')).not.toBeInTheDocument();
    tasksView.unmount();

    const calendarView = render(createElement(App, { initialUrl: '/calendar' }));
    expect(await screen.findByText('Tu agenda está despejada')).toBeInTheDocument();
    expect(screen.queryByText('Aún no tienes notas')).not.toBeInTheDocument();
    calendarView.unmount();
  });
});
