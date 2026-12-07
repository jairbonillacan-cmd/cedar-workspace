import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { getWebClients, resetWebClients } from '../src/lib/clients';
import { DEFAULT_API_URL, DEFAULT_APP_NAME, resolveAppEnv } from '../src/lib/env';
import { I18nProvider, LOCALE_STORAGE_KEY, useI18n } from '../src/lib/i18n';
import { Link, RouterProvider, buildPath, matchAppRoute, useRouter } from '../src/lib/router';
import {
  CEDAR_PALETTES,
  DEFAULT_NAV_STYLE,
  DEFAULT_PALETTE,
  NAV_STYLE_STORAGE_KEY,
  PALETTE_STORAGE_KEY,
  THEME_COLORS,
  THEME_STORAGE_KEY,
  ThemeProvider,
  readStoredNavStyle,
  readStoredPalette,
  readStoredThemeMode,
  useTheme,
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
  const { mode, resolvedTheme, setMode, palette, setPalette, navStyle, setNavStyle } = useTheme();
  return createElement(
    'div',
    null,
    createElement('span', { 'data-testid': 'theme-mode' }, mode),
    createElement('span', { 'data-testid': 'theme-resolved' }, resolvedTheme),
    createElement('span', { 'data-testid': 'theme-palette' }, palette),
    createElement('span', { 'data-testid': 'theme-nav-style' }, navStyle),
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
      { type: 'button', onClick: () => setPalette('cobalt') },
      'set-palette-cobalt',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => setNavStyle('classic') },
      'set-nav-classic',
    ),
    createElement('button', { type: 'button', onClick: () => setNavStyle('pill') }, 'set-nav-pill'),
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
});

describe('ThemeProvider and useTheme', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-palette');
    document.documentElement.removeAttribute('data-nav-style');
    document.head.innerHTML =
      '<meta name="color-scheme" content="light dark" /><meta name="theme-color" content="#fbf9fc" />';
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('syncs data-theme, theme-color (#fbf9fc light / #000000 dark), color-scheme, and localStorage across theme modes', () => {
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

  it('persists palette and navStyle, updates document dataset, and syncs across browser tabs', () => {
    installMatchMediaMock(false);

    expect(CEDAR_PALETTES).toHaveLength(8);
    expect(DEFAULT_PALETTE).toBe('oled');
    expect(DEFAULT_NAV_STYLE).toBe('editorial');

    render(createElement(ThemeProvider, null, createElement(ThemeHarness)));

    expect(screen.getByTestId('theme-palette')).toHaveTextContent('oled');
    expect(document.documentElement.dataset.palette).toBe('oled');
    expect(screen.getByTestId('theme-nav-style')).toHaveTextContent('editorial');
    expect(document.documentElement.dataset.navStyle).toBe('editorial');

    fireEvent.click(screen.getByText('set-palette-emerald'));
    expect(screen.getByTestId('theme-palette')).toHaveTextContent('emerald');
    expect(document.documentElement.dataset.palette).toBe('emerald');
    expect(window.localStorage.getItem(PALETTE_STORAGE_KEY)).toBe('emerald');

    fireEvent.click(screen.getByText('set-nav-classic'));
    expect(screen.getByTestId('theme-nav-style')).toHaveTextContent('classic');
    expect(document.documentElement.dataset.navStyle).toBe('classic');
    expect(window.localStorage.getItem(NAV_STYLE_STORAGE_KEY)).toBe('classic');

    fireEvent.click(screen.getByText('set-nav-pill'));
    expect(screen.getByTestId('theme-nav-style')).toHaveTextContent('pill');
    expect(window.localStorage.getItem(NAV_STYLE_STORAGE_KEY)).toBe('pill');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: PALETTE_STORAGE_KEY, newValue: 'rose' }),
      );
      window.dispatchEvent(
        new StorageEvent('storage', { key: NAV_STYLE_STORAGE_KEY, newValue: 'rail' }),
      );
    });

    expect(screen.getByTestId('theme-palette')).toHaveTextContent('rose');
    expect(document.documentElement.dataset.palette).toBe('rose');
    expect(screen.getByTestId('theme-nav-style')).toHaveTextContent('rail');
    expect(document.documentElement.dataset.navStyle).toBe('rail');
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
    expect(readStoredNavStyle(brokenStorage)).toBe('editorial');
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
