import {
  type AuthActionResponse,
  type AuthSessionResponse,
  type AuthUser,
  type FetchLike,
  createCedarApiClient,
} from '@cedar/api-client';
import type { CreditLedgerEntry, CreditSummary } from '@cedar/domain';
import { InMemorySyncStorage, type SyncListener, type SyncSnapshot } from '@cedar/sync-core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactNode, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readStoredAiSyncMode } from '../src/App';
import { AppShell } from '../src/components/AppShell';
import { LiquidMorphOverlay } from '../src/components/morph';
import { AuthScreen, CLOUDFLARE_TEST_SITE_KEY, TURNSTILE_TEST_TOKEN } from '../src/features/auth';
import { DEFAULT_AI_STORAGE_KEY, SettingsView } from '../src/features/settings';
import { AuthProvider } from '../src/lib/auth-context';
import { ClientsProvider, createWebSyncEngine, resetWebClients } from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import { INERT_COUNT_ATTRIBUTE } from '../src/lib/modal-inert';
import {
  OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX,
  OFFLINE_ENTITY_QUEUE_SYNC_EVENT,
} from '../src/lib/offline-entity-queue-meta';
import {
  type BeforeInstallPromptEvent,
  resetPwaInstallPromptForTests,
  usePwaInstallPrompt,
} from '../src/lib/pwa-install';
import { RouterProvider, useRouter } from '../src/lib/router';
import {
  isEditableElement,
  isRecord,
  normalizeSearchText,
  resolveLocalTimezone,
} from '../src/lib/runtime-utils';
import {
  EDITOR_WIDTH_STORAGE_KEY,
  NAV_STYLE_STORAGE_KEY,
  PALETTE_STORAGE_KEY,
  REDUCE_MOTION_STORAGE_KEY,
  TASK_DENSITY_STORAGE_KEY,
  TEXT_SCALE_STORAGE_KEY,
  ThemeProvider,
} from '../src/lib/theme';
import { useCompactViewport } from '../src/lib/use-compact-viewport';

const SAMPLE_USER: AuthUser = {
  id: 'user-elena',
  email: 'elena@example.com',
  name: 'Elena Ríos',
  emailVerified: true,
  image: null,
};

const SAMPLE_CREDITS_BETA: CreditSummary = {
  planCode: 'beta_free',
  periodYm: '2026-12',
  monthlyAllowance: 100,
  monthlyUsed: 0,
  monthlyRemaining: 100,
  topupBalance: 0,
  totalRemaining: 100,
  storageBytesUsed: 12 * 1024 * 1024,
  storageLimitBytes: 150 * 1024 * 1024,
  maxCalendars: 1,
  maxVoiceSecondsPerNote: 300,
  resetAt: '2027-01-01T00:00:00.000Z',
};

const SAMPLE_LEDGER_ENTRIES: readonly CreditLedgerEntry[] = [
  {
    id: 'led-1',
    userId: SAMPLE_USER.id,
    actionType: 'monthly_grant',
    creditsDelta: 100,
    inputTokens: null,
    outputTokens: null,
    voiceSeconds: null,
    modelId: null,
    estimatedCostUsd: null,
    noteId: null,
    status: 'settled',
    createdAt: '2026-12-01T08:00:00.000Z',
  },
  {
    id: 'led-2',
    userId: SAMPLE_USER.id,
    actionType: 'image_vision',
    creditsDelta: -2,
    inputTokens: 420,
    outputTokens: 110,
    voiceSeconds: null,
    modelId: 'cedar-vision',
    estimatedCostUsd: 0.002,
    noteId: 'note-1',
    status: 'settled',
    createdAt: '2026-12-06T12:00:00.000Z',
  },
  {
    id: 'led-3',
    userId: SAMPLE_USER.id,
    actionType: 'voice_stt',
    creditsDelta: -1,
    inputTokens: null,
    outputTokens: null,
    voiceSeconds: 54,
    modelId: 'cedar-stt',
    estimatedCostUsd: 0.001,
    noteId: 'note-2',
    status: 'reserved',
    createdAt: '2026-12-06T14:30:00.000Z',
  },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function installMatchMediaMock(prefersDark = false): void {
  const mql: MediaQueryList = {
    matches: prefersDark,
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  };

  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn(() => mql),
  });
}

function setNavigatorOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    value: online,
  });
}

function RouteProbe(): ReactNode {
  const { route, search } = useRouter();
  return (
    <>
      <span data-testid="current-route">{route}</span>
      <span data-testid="current-search">{search}</span>
    </>
  );
}

interface TestProvidersProps {
  readonly fetchImpl: FetchLike;
  readonly initialUrl?: string;
  readonly initialTheme?: 'light' | 'dark' | 'system';
  readonly navigateToExternalUrl?: (url: string) => void;
  readonly storage?: InMemorySyncStorage;
  readonly children: ReactNode;
}

function renderWithProviders({
  fetchImpl,
  initialUrl = '/notes',
  initialTheme = 'light',
  navigateToExternalUrl,
  storage = new InMemorySyncStorage(),
  children,
}: TestProvidersProps) {
  const apiClient = createCedarApiClient({
    baseUrl: 'https://api.example.com',
    fetchImpl,
  });
  const syncEngine = createWebSyncEngine(apiClient, storage);

  const result = render(
    <ThemeProvider initialMode={initialTheme}>
      <I18nProvider initialLocale="es">
        <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
          <AuthProvider syncWebSocket={false} navigateToExternalUrl={navigateToExternalUrl}>
            <RouterProvider initialUrl={initialUrl}>
              <RouteProbe />
              {children}
            </RouterProvider>
          </AuthProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>,
  );

  return { ...result, apiClient, syncEngine, storage };
}

describe('AuthScreen and TurnstileWidget', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-palette');
    installMatchMediaMock(false);
    setNavigatorOnline(true);
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('submits email login with floating inputs, close link, and automatic Turnstile fallback, then navigates to /notes', async () => {
    let signedIn = false;
    let receivedTurnstileHeader: string | null = null;
    let receivedEmail = '';

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        const payload: AuthSessionResponse = signedIn
          ? {
              session: {
                id: 'sess-1',
                userId: SAMPLE_USER.id,
                expiresAt: '2026-12-08T00:00:00.000Z',
              },
              user: SAMPLE_USER,
            }
          : null;
        return jsonResponse(payload);
      }
      if (url.includes('/api/auth/sign-in/email')) {
        const headers = new Headers(init?.headers);
        receivedTurnstileHeader = headers.get('x-turnstile-token');
        const body = JSON.parse(String(init?.body ?? '{}')) as { email?: string };
        receivedEmail = body.email ?? '';
        signedIn = true;
        const payload: AuthActionResponse = {
          user: SAMPLE_USER,
          token: 'session-token-1',
        };
        return jsonResponse(payload);
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS_BETA);
      }
      if (url.includes('/v1/sync/pull')) {
        return jsonResponse({
          cursor: 0,
          nextCursor: 0,
          hasMore: false,
          serverTime: '2026-12-06T23:00:00.000Z',
          changes: [],
        });
      }
      return jsonResponse({ ok: true });
    };

    const { container } = renderWithProviders({
      fetchImpl,
      initialUrl: '/login',
      children: (
        <AuthScreen
          mode="login"
          appName="Cedar Studio"
          turnstileSiteKey={CLOUDFLARE_TEST_SITE_KEY}
        />
      ),
    });

    expect(screen.getByText('Te damos la bienvenida a Cedar Studio')).toBeInTheDocument();
    expect(screen.getByTestId('turnstile-fallback')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Volver a notas' })).toHaveAttribute('href', '/notes');
    expect(container.querySelectorAll('.cedar-input-control--floating')).toHaveLength(2);

    const emailInput = screen.getByLabelText(/Correo electrónico/);
    const passwordInput = screen.getByLabelText(/Contraseña/);

    expect(emailInput).toHaveAttribute('autocomplete', 'email');
    expect(passwordInput).toHaveAttribute('autocomplete', 'current-password');

    fireEvent.change(emailInput, { target: { value: 'elena@example.com' } });
    fireEvent.change(passwordInput, { target: { value: 'my-secure-pass-123' } });

    const submitButton = screen.getByRole('button', { name: 'Iniciar sesión' });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(screen.getByTestId('current-route')).toHaveTextContent('/notes');
    });

    expect(receivedEmail).toBe('elena@example.com');
    expect(receivedTurnstileHeader).toBe(TURNSTILE_TEST_TOKEN);
  });

  it('validates fields, triggers shake animation on invalid input, and blocks API submission', async () => {
    const signInSpy = vi.fn();
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      if (url.includes('/api/auth/sign-in/email')) {
        signInSpy();
      }
      return jsonResponse({ ok: true });
    };

    const { container } = renderWithProviders({
      fetchImpl,
      initialUrl: '/login',
      children: <AuthScreen mode="login" turnstileSiteKey="" />,
    });

    const emailInput = screen.getByLabelText(/Correo electrónico/);
    const passwordInput = screen.getByLabelText(/Contraseña/);

    fireEvent.change(emailInput, { target: { value: 'correo-invalido' } });
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));

    await waitFor(() => {
      expect(emailInput).toHaveAttribute('aria-invalid', 'true');
      expect(passwordInput).toHaveAttribute('aria-invalid', 'true');
    });

    const shakingControls = container.querySelectorAll('.cedar-input-control.cedar-shake');
    expect(shakingControls.length).toBeGreaterThanOrEqual(2);
    expect(document.activeElement).toBe(emailInput);
    expect(signInSpy).not.toHaveBeenCalled();
  });

  it('handles register mode with floating name/email/password inputs, visibility toggle, and local verification notice', async () => {
    let signUpPayload: Record<string, unknown> | null = null;
    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      if (url.includes('/api/auth/sign-up/email')) {
        signUpPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonResponse({ user: SAMPLE_USER, token: null });
      }
      return jsonResponse({ ok: true });
    };

    const { container } = renderWithProviders({
      fetchImpl,
      initialUrl: '/register',
      children: <AuthScreen mode="register" turnstileSiteKey={CLOUDFLARE_TEST_SITE_KEY} />,
    });

    expect(container.querySelectorAll('.cedar-input-control--floating')).toHaveLength(3);

    const nameInput = screen.getByLabelText(/Nombre/);
    const emailInput = screen.getByLabelText(/Correo electrónico/);
    const passwordInput = screen.getByLabelText(/Contraseña/);

    expect(passwordInput).toHaveAttribute('autocomplete', 'new-password');
    expect(passwordInput).toHaveAttribute('type', 'password');

    const toggleBtn = screen.getByRole('button', { name: 'Mostrar contraseña' });
    fireEvent.click(toggleBtn);
    expect(passwordInput).toHaveAttribute('type', 'text');

    fireEvent.change(nameInput, { target: { value: 'Elena Ríos' } });
    fireEvent.change(emailInput, { target: { value: 'elena@example.com' } });
    fireEvent.change(passwordInput, { target: { value: 'long-password-123' } });

    fireEvent.click(screen.getByRole('button', { name: 'Crear cuenta' }));

    await waitFor(() => {
      expect(signUpPayload).not.toBeNull();
    });

    expect(signUpPayload).toMatchObject({
      name: 'Elena Ríos',
      email: 'elena@example.com',
      turnstileToken: TURNSTILE_TEST_TOKEN,
    });

    expect(screen.getByText(/Revisa tu correo para verificar tu cuenta/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: /¿Ya tienes cuenta\? Iniciar sesión/ }));
    expect(screen.getByTestId('current-route')).toHaveTextContent('/login');
  });

  it('triggers Google OAuth redirect via signInWithGoogle button', async () => {
    const redirectedUrls: string[] = [];
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      if (url.includes('/api/auth/sign-in/social')) {
        return jsonResponse({
          url: 'https://accounts.google.com/o/oauth2/v2/auth?state=cedar-state',
          redirect: true,
        });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/login',
      navigateToExternalUrl: (targetUrl) => redirectedUrls.push(targetUrl),
      children: <AuthScreen mode="login" turnstileSiteKey="" />,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Continuar con Google' }));

    await waitFor(() => {
      expect(redirectedUrls).toEqual([
        'https://accounts.google.com/o/oauth2/v2/auth?state=cedar-state',
      ]);
    });
  });

  it('maps CedarApiError codes (UNAUTHORIZED, RATE_LIMITED, TURNSTILE_FAILED) to i18n messages', async () => {
    let nextCode: 'UNAUTHORIZED' | 'RATE_LIMITED' | 'TURNSTILE_FAILED' = 'UNAUTHORIZED';
    let nextStatus = 401;

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      if (url.includes('/api/auth/sign-in/email')) {
        return jsonResponse({ error: { code: nextCode, message: 'Server error' } }, nextStatus);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/login',
      children: <AuthScreen mode="login" turnstileSiteKey={CLOUDFLARE_TEST_SITE_KEY} />,
    });

    fireEvent.change(screen.getByLabelText(/Correo electrónico/), {
      target: { value: 'elena@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Contraseña/), {
      target: { value: 'wrong-pass-123' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Tu sesión venció o no es válida. Inicia sesión nuevamente.',
      );
    });

    nextCode = 'RATE_LIMITED';
    nextStatus = 429;
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Demasiadas solicitudes en poco tiempo. Espera unos segundos y reintenta.',
      );
    });

    nextCode = 'TURNSTILE_FAILED';
    nextStatus = 403;
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'No se pudo completar la verificación de seguridad. Inténtalo de nuevo.',
      );
    });
  });

  it('mounts window.turnstile widget when global API is available and tears it down on unmount', async () => {
    const renderSpy = vi.fn((_el: HTMLElement, options: { callback?: (token: string) => void }) => {
      options.callback?.('live-turnstile-token');
      return 'widget-id-1';
    });
    const resetSpy = vi.fn();
    const removeSpy = vi.fn();

    Object.defineProperty(window, 'turnstile', {
      configurable: true,
      writable: true,
      value: {
        render: renderSpy,
        reset: resetSpy,
        remove: removeSpy,
      },
    });

    let receivedHeader: string | null = null;
    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      if (url.includes('/api/auth/sign-in/email')) {
        receivedHeader = new Headers(init?.headers).get('x-turnstile-token');
        return jsonResponse({ user: SAMPLE_USER, token: 'tok-live' });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS_BETA);
      }
      if (url.includes('/v1/sync/pull')) {
        return jsonResponse({
          cursor: 0,
          nextCursor: 0,
          hasMore: false,
          serverTime: '2026-12-06T23:00:00.000Z',
          changes: [],
        });
      }
      return jsonResponse({ ok: true });
    };

    try {
      const { unmount } = renderWithProviders({
        fetchImpl,
        initialUrl: '/login',
        children: <AuthScreen mode="login" turnstileSiteKey="0x4AAAAAAABkMYinukE_live" />,
      });

      expect(renderSpy).toHaveBeenCalledTimes(1);

      fireEvent.change(screen.getByLabelText(/Correo electrónico/), {
        target: { value: 'elena@example.com' },
      });
      fireEvent.change(screen.getByLabelText(/Contraseña/), {
        target: { value: 'password-live-123' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));

      await waitFor(() => {
        expect(receivedHeader).toBe('live-turnstile-token');
      });

      unmount();
      expect(removeSpy).toHaveBeenCalledWith('widget-id-1');
    } finally {
      Reflect.deleteProperty(window, 'turnstile');
    }
  });
});

describe('AppShell floating rail, OptionsMenu, AppearancePopover, mobile dock, and sync status', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-palette');
    document.documentElement.removeAttribute('data-nav-style');
    installMatchMediaMock(false);
    setNavigatorOnline(true);
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    setNavigatorOnline(true);
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('renders floating rail, mobile dock, skip link, frosted OptionsMenu, AppearancePopover orbs/navStyle, and live sync pill', async () => {
    let syncPullCalls = 0;
    let signOutCalls = 0;

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-shell',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-08T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse({
          ...SAMPLE_CREDITS_BETA,
          monthlyUsed: 12,
          monthlyRemaining: 88,
          totalRemaining: 88,
        });
      }
      if (url.includes('/v1/sync/push')) {
        return jsonResponse({
          serverSeq: 1,
          serverTime: '2026-12-06T23:05:00.000Z',
          results: [],
        });
      }
      if (url.includes('/v1/sync/pull')) {
        syncPullCalls += 1;
        return jsonResponse({
          cursor: 0,
          nextCursor: 1,
          hasMore: false,
          serverTime: '2026-12-06T23:05:00.000Z',
          changes: [],
        });
      }
      if (url.includes('/api/auth/sign-out')) {
        signOutCalls += 1;
        return jsonResponse({ success: true });
      }
      return jsonResponse({ ok: true });
    };

    const { container, syncEngine } = renderWithProviders({
      fetchImpl,
      initialUrl: '/notes',
      initialTheme: 'light',
      children: (
        <AppShell appName="Cedar Workspace">
          <div>Contenido principal</div>
        </AppShell>
      ),
    });

    // Skip to content link and <main id="main-content">
    const skipLink = screen.getByRole('link', { name: 'Saltar al contenido' });
    expect(skipLink).toHaveAttribute('href', '#main-content');
    const mainLandmark = screen.getByRole('main');
    expect(mainLandmark).toHaveAttribute('id', 'main-content');

    // Shell defaults to floating orb rail navigation style ("tasks")
    const shellRoot = container.querySelector('.cedar-shell');
    expect(shellRoot).toHaveAttribute('data-nav-style', 'tasks');

    // Desktop floating icon rail navigation & active aria-current="page"
    const primaryNav = screen.getByRole('navigation', { name: 'Navegación principal' });
    expect(within(primaryNav).getByRole('link', { name: 'Notas' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(primaryNav).getByRole('link', { name: 'Tareas' })).toBeInTheDocument();
    expect(within(primaryNav).getByRole('link', { name: 'Calendario' })).toBeInTheDocument();
    expect(within(primaryNav).getByRole('link', { name: 'Ajustes' })).toBeInTheDocument();

    // Mobile bottom dock navigation also has all 4 destinations
    const mobileNav = screen.getByRole('navigation', { name: 'Navegación inferior' });
    expect(within(mobileNav).getByRole('link', { name: 'Notas' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(mobileNav).getByRole('link', { name: 'Ajustes' })).toBeInTheDocument();

    // Open translucent frosted dark OptionsMenu via 9-dot Opciones button
    const optionsButtons = screen.getAllByRole('button', { name: 'Opciones' });
    expect(optionsButtons).toHaveLength(2);
    fireEvent.click(optionsButtons[0] as HTMLElement);

    // Wait for authenticated user & inline credit badge inside glass-inverted OptionsMenu
    await waitFor(() => {
      expect(screen.getByText('elena@example.com')).toBeInTheDocument();
      expect(screen.getByText('88 / 100')).toBeInTheDocument();
    });

    const optionsPopover = document.querySelector('[data-variant="glass-inverted"]');
    expect(optionsPopover).not.toBeNull();

    // Quick theme switch inside OptionsMenu: light -> dark OLED -> light
    expect(document.documentElement.dataset.theme).toBe('light');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cambiar a tema oscuro OLED' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cambiar a tema claro' }));
    expect(document.documentElement.dataset.theme).toBe('light');

    // Open AppearancePopover from OptionsMenu -> Apariencia
    fireEvent.click(screen.getByRole('menuitem', { name: 'Apariencia' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Apariencia' })).toBeInTheDocument();
    });

    // Living color palette orbs & navigation style picker + functional workspace controls
    const emeraldOrb = screen.getByRole('button', { name: 'Esmeralda' });
    fireEvent.click(emeraldOrb);
    expect(emeraldOrb).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.palette).toBe('emerald');
    expect(window.localStorage.getItem(PALETTE_STORAGE_KEY)).toBe('emerald');

    const editorialNavBtn = screen.getByRole('button', { name: 'Clásica' });
    fireEvent.click(editorialNavBtn);
    expect(editorialNavBtn).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.navStyle).toBe('editorial');
    expect(window.localStorage.getItem(NAV_STYLE_STORAGE_KEY)).toBe('editorial');
    expect(shellRoot).toHaveAttribute('data-nav-style', 'editorial');

    const orbsNavBtn = screen.getByRole('button', { name: 'Orbes' });
    fireEvent.click(orbsNavBtn);
    expect(document.documentElement.dataset.navStyle).toBe('tasks');

    const largeTextBtn = screen.getByRole('button', { name: 'Amplio' });
    fireEvent.click(largeTextBtn);
    expect(largeTextBtn).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.textScale).toBe('large');
    expect(window.localStorage.getItem(TEXT_SCALE_STORAGE_KEY)).toBe('large');

    const readingWidthBtn = screen.getByRole('button', { name: 'Lectura' });
    fireEvent.click(readingWidthBtn);
    expect(readingWidthBtn).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.editorWidth).toBe('reading');
    expect(window.localStorage.getItem(EDITOR_WIDTH_STORAGE_KEY)).toBe('reading');

    const taskDensityGroup = screen.getByRole('group', { name: 'Densidad de tareas' });
    const compactDensityBtn = within(taskDensityGroup).getByRole('button', { name: 'Compacta' });
    fireEvent.click(compactDensityBtn);
    expect(compactDensityBtn).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.taskDensity).toBe('compact');
    expect(window.localStorage.getItem(TASK_DENSITY_STORAGE_KEY)).toBe('compact');

    const reduceMotionSwitch = screen.getByRole('switch', { name: 'Reducir animaciones' });
    fireEvent.click(reduceMotionSwitch);
    expect(document.documentElement.dataset.reduceMotion).toBe('true');
    expect(window.localStorage.getItem(REDUCE_MOTION_STORAGE_KEY)).toBe('true');

    // Return to OptionsMenu and click Uso y Créditos -> /settings?tab=credits
    fireEvent.click(screen.getByRole('button', { name: 'Volver a opciones' }));
    const creditsItem = await screen.findByRole('menuitem', { name: /Uso y Créditos/ });
    fireEvent.click(creditsItem);
    expect(screen.getByTestId('current-route')).toHaveTextContent('/settings');
    expect(screen.getByTestId('current-search')).toHaveTextContent('?tab=credits');

    // Floating sync indicator shows Guardado initially, reflects offline + pending count, and retries sync on click
    expect(screen.getByRole('button', { name: /Guardado/ })).toBeInTheDocument();

    act(() => {
      setNavigatorOnline(false);
      window.dispatchEvent(new Event('offline'));
    });

    await act(async () => {
      await syncEngine.saveNoteLocal({ id: 'offline-note-1', body: 'Borrador sin conexión' });
    });

    await waitFor(() => {
      expect(screen.getByText('Sin conexión')).toBeInTheDocument();
      expect(screen.getByText('1')).toBeInTheDocument();
      const liveOutputs = document.querySelectorAll(
        '.cedar-shell > output.sr-only[aria-live="polite"]',
      );
      expect(liveOutputs).toHaveLength(1);
      expect(liveOutputs[0]).toHaveTextContent('Sin conexión (1)');
    });

    // Reconnect and click sync pill to trigger syncNow()
    setNavigatorOnline(true);
    fireEvent.click(screen.getByRole('button', { name: /Sin conexión \(1\)/ }));

    await waitFor(() => {
      expect(syncPullCalls).toBeGreaterThanOrEqual(1);
    });

    // Re-open OptionsMenu and sign out cleanly
    fireEvent.click(optionsButtons[0] as HTMLElement);
    const signOutItem = await screen.findByRole('menuitem', { name: /Cerrar sesión/ });
    fireEvent.click(signOutItem);

    await waitFor(() => {
      expect(signOutCalls).toBe(1);
      expect(screen.getByTestId('current-route')).toHaveTextContent('/login');
    });
  });

  it('shows Iniciar sesión in OptionsMenu when unauthenticated', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/notes',
      children: <AppShell />,
    });

    const optionsButtons = screen.getAllByRole('button', { name: 'Opciones' });
    fireEvent.click(optionsButtons[0] as HTMLElement);

    const signInItem = await screen.findByRole('menuitem', { name: 'Iniciar sesión' });
    fireEvent.click(signInItem);
    expect(screen.getByTestId('current-route')).toHaveTextContent('/login');
  });

  it('formats desktop orb search tooltip once without duplicate shortcut and uses radiogroup in AppearancePopover', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      return jsonResponse({ ok: true });
    };

    const { container } = renderWithProviders({
      fetchImpl,
      initialUrl: '/notes',
      children: <AppShell />,
    });

    const searchBtn = container.querySelector<HTMLButtonElement>('.cedar-shell__orb-utility');
    expect(searchBtn).not.toBeNull();
    const tooltip = searchBtn?.getAttribute('data-tooltip') ?? '';
    expect(tooltip).toMatch(/^Buscar · (Ctrl\+K|⌘K)$/);
    expect(tooltip).not.toContain('(Ctrl+K)');
    expect(tooltip).not.toContain('(Cmd+K)');

    const optionsButtons = screen.getAllByRole('button', { name: 'Opciones' });
    fireEvent.click(optionsButtons[0] as HTMLElement);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Apariencia' }));

    const themeGroup = await screen.findByRole('radiogroup', { name: 'Modo de color' });
    expect(within(themeGroup).getAllByRole('radio')).toHaveLength(3);
    expect(document.querySelectorAll('.cedar-appearance__section--desktop-only')).toHaveLength(2);
  });

  it('surfaces failed sync mutations recovery popover with Retry and Discard actions', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      return jsonResponse({ ok: true });
    };

    const storage = new InMemorySyncStorage();
    const apiClient = createCedarApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl,
    });
    const baseEngine = createWebSyncEngine(apiClient, storage);
    let snapshot: SyncSnapshot = {
      ...baseEngine.getSnapshot(),
      state: 'error',
      failedMutationsCount: 2,
      lastErrorMessage: 'Validation rejected note payload',
    };
    const listeners = new Set<SyncListener>();
    const notify = () => {
      for (const listener of listeners) {
        listener(snapshot);
      }
    };
    const retryFailedMutations = vi.fn(async () => {
      snapshot = {
        ...snapshot,
        state: 'idle',
        failedMutationsCount: 0,
        lastErrorMessage: null,
      };
      notify();
      return snapshot;
    });
    const discardFailedMutations = vi.fn(async () => {
      snapshot = {
        ...snapshot,
        state: 'idle',
        failedMutationsCount: 0,
        lastErrorMessage: null,
      };
      notify();
      return snapshot;
    });

    const mockSyncEngine = {
      ...baseEngine,
      initialize: vi.fn(async () => snapshot),
      getSnapshot: () => snapshot,
      subscribe: (listener: SyncListener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      retryFailedMutations,
      discardFailedMutations,
    };

    render(
      <ThemeProvider initialMode="light">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={mockSyncEngine}>
            <AuthProvider syncWebSocket={false}>
              <RouterProvider initialUrl="/notes">
                <AppShell />
              </RouterProvider>
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>,
    );

    const syncPill = screen.getByRole('button', { name: /Error al sincronizar \(2\)/ });
    expect(syncPill).toHaveAttribute('data-failed-count', '2');
    expect(syncPill).not.toHaveAttribute('aria-controls');
    fireEvent.click(syncPill);

    const recoveryDialog = screen.getByRole('dialog', { name: '2 cambios sin sincronizar' });
    expect(recoveryDialog.id.length).toBeGreaterThan(0);
    expect(syncPill).toHaveAttribute('aria-controls', recoveryDialog.id);
    // Recovery dialog is rendered after the pill in DOM order for natural focus traversal
    expect(
      Boolean(syncPill.compareDocumentPosition(recoveryDialog) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(
      within(recoveryDialog).getByText('Validation rejected note payload'),
    ).toBeInTheDocument();

    const retryBtn = within(recoveryDialog).getByRole('button', { name: 'Reintentar' });
    // Opening the recovery dialog moves focus to the primary Retry button
    expect(document.activeElement).toBe(retryBtn);

    // Pressing Escape closes the recovery dialog and restores focus to the sync pill
    fireEvent.keyDown(retryBtn, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: '2 cambios sin sincronizar' }),
    ).not.toBeInTheDocument();
    expect(document.activeElement).toBe(syncPill);

    // Reopen and verify focusout outside [pillRef, recoveryRef] dismisses cleanly
    fireEvent.click(syncPill);
    const reopenedDialog = screen.getByRole('dialog', { name: '2 cambios sin sincronizar' });
    const reopenedRetryBtn = within(reopenedDialog).getByRole('button', { name: 'Reintentar' });
    const outsideEl = document.createElement('button');
    document.body.append(outsideEl);
    try {
      fireEvent.focusOut(reopenedRetryBtn, { relatedTarget: outsideEl });
      expect(
        screen.queryByRole('dialog', { name: '2 cambios sin sincronizar' }),
      ).not.toBeInTheDocument();
    } finally {
      outsideEl.remove();
    }

    // Reopen and click Retry
    fireEvent.click(syncPill);
    const dialogForRetry = screen.getByRole('dialog', { name: '2 cambios sin sincronizar' });
    fireEvent.click(within(dialogForRetry).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => {
      expect(retryFailedMutations).toHaveBeenCalledTimes(1);
    });

    // Simulate failed mutations returning and test Discard changes action
    act(() => {
      snapshot = {
        ...snapshot,
        state: 'error',
        failedMutationsCount: 1,
        lastErrorMessage: 'Conflict on note-9',
      };
      notify();
    });

    fireEvent.click(screen.getByRole('button', { name: /Error al sincronizar \(1\)/ }));
    const secondDialog = screen.getByRole('dialog', { name: '1 cambio sin sincronizar' });
    fireEvent.click(within(secondDialog).getByRole('button', { name: 'Descartar cambios' }));

    await waitFor(() => {
      expect(discardFailedMutations).toHaveBeenCalledTimes(1);
    });
  });

  it('aggregates offline entity queue pending & failed mutations in AppShell SyncStatusControl and replays/discards them', async () => {
    let taskCreateCalls = 0;

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-queue',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-20T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS_BETA);
      }
      if (url.includes('/v1/tasks') && method === 'POST') {
        taskCreateCalls += 1;
        return jsonResponse(
          {
            id: 'remote-task-1',
            userId: SAMPLE_USER.id,
            title: 'Tarea offline',
            description: null,
            status: 'todo',
            priority: 'medium',
            dueAt: null,
            scheduledStartAt: null,
            scheduledEndAt: null,
            estimatedMinutes: null,
            sourceNoteId: null,
            sourceQuote: null,
            embeddedNote: null,
            sortOrder: 0,
            completedAt: null,
            subtasks: [],
            version: 1,
            syncSeq: 5,
            createdAt: '2026-12-07T12:00:00.000Z',
            updatedAt: '2026-12-07T12:00:00.000Z',
            deletedAt: null,
          },
          201,
        );
      }
      if (url.includes('/v1/sync/push')) {
        return jsonResponse({
          serverSeq: 1,
          serverTime: '2026-12-07T12:00:00.000Z',
          results: [],
        });
      }
      if (url.includes('/v1/sync/pull')) {
        return jsonResponse({
          cursor: 0,
          nextCursor: 1,
          hasMore: false,
          serverTime: '2026-12-07T12:00:00.000Z',
          changes: [],
        });
      }
      return jsonResponse({ ok: true });
    };

    const queueKey = `${OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX}${SAMPLE_USER.id}`;
    window.localStorage.setItem(
      queueKey,
      JSON.stringify([
        {
          id: 'q-pending-1',
          domain: 'task',
          op: 'create',
          entityId: 'local-task-1',
          payload: { title: 'Tarea offline' },
          createdAt: '2026-12-07T12:00:00.000Z',
          attempts: 0,
          status: 'pending',
        },
      ]),
    );

    renderWithProviders({
      fetchImpl,
      initialUrl: '/notes',
      children: (
        <AppShell>
          <div>Workspace</div>
        </AppShell>
      ),
    });

    // Pending offline entity mutation prevents showing green "Guardado"
    const pendingPill = await screen.findByRole('button', { name: /Pendiente \(1\)/ });
    expect(pendingPill).toHaveAttribute('data-sync-tone', 'warning');

    // Clicking sync pill dynamically imports offline-entity-queue and replays pending task mutation
    fireEvent.click(pendingPill);
    await waitFor(() => {
      expect(taskCreateCalls).toBe(1);
      expect(screen.getByRole('button', { name: /Guardado/ })).toHaveAttribute(
        'data-sync-tone',
        'saved',
      );
    });

    // Failed offline entity mutation surfaces danger pill + error detail + discard cleanup
    act(() => {
      window.localStorage.setItem(
        queueKey,
        JSON.stringify([
          {
            id: 'q-failed-1',
            domain: 'task',
            op: 'create',
            entityId: 'local-task-2',
            payload: { title: 'Fallida' },
            createdAt: '2026-12-07T12:05:00.000Z',
            attempts: 3,
            status: 'failed',
            lastError: 'Server rejected task payload',
          },
        ]),
      );
      window.dispatchEvent(
        new CustomEvent(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, {
          detail: { key: queueKey, userId: SAMPLE_USER.id },
        }),
      );
    });

    const failedPill = await screen.findByRole('button', { name: /Error al sincronizar \(1\)/ });
    expect(failedPill).toHaveAttribute('data-sync-tone', 'danger');
    fireEvent.click(failedPill);

    const dialog = screen.getByRole('dialog', { name: '1 cambio sin sincronizar' });
    expect(within(dialog).getByText('Server rejected task payload')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Descartar cambios' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Guardado/ })).toHaveAttribute(
        'data-sync-tone',
        'saved',
      );
    });
  });

  it('closes LiquidMorphOverlay on nested Escape without dismissing an enclosing dialog and exposes dialog role', () => {
    const onOverlayClose = vi.fn();
    const onParentEscape = vi.fn();

    function NestedHarness({ open = true }: { readonly open?: boolean }) {
      const hostRef = useRef<HTMLDialogElement | null>(null);
      return (
        <dialog open aria-label="Hoja padre" ref={hostRef}>
          <div data-testid="background-sibling">Contenido de fondo</div>
          <LiquidMorphOverlay
            open={open}
            morphKey="filters"
            ariaLabel="Filtros"
            onClose={onOverlayClose}
            triggerEl={null}
            hostRef={hostRef}
          >
            <button type="button">Aplicar</button>
          </LiquidMorphOverlay>
        </dialog>
      );
    }

    document.addEventListener('keydown', onParentEscape);
    try {
      const { rerender } = render(<NestedHarness open />);
      const innerDialog = screen.getByRole('dialog', { name: 'Filtros' });
      expect(innerDialog).toHaveAttribute('aria-modal', 'true');
      const backgroundSibling = screen.getByTestId('background-sibling');
      expect(backgroundSibling).toHaveAttribute('inert');
      expect(backgroundSibling).toHaveAttribute('aria-hidden', 'true');
      expect(backgroundSibling).toHaveAttribute(INERT_COUNT_ATTRIBUTE, '1');

      const applyBtn = within(innerDialog).getByRole('button', { name: 'Aplicar' });
      applyBtn.focus();

      fireEvent.keyDown(applyBtn, { key: 'Escape' });
      expect(onOverlayClose).toHaveBeenCalledTimes(1);
      expect(onParentEscape).not.toHaveBeenCalled();

      rerender(<NestedHarness open={false} />);
      expect(backgroundSibling).not.toHaveAttribute('inert');
      expect(backgroundSibling).not.toHaveAttribute('aria-hidden');
      expect(backgroundSibling).not.toHaveAttribute(INERT_COUNT_ATTRIBUTE);
    } finally {
      document.removeEventListener('keydown', onParentEscape);
    }
  });

  it('toggles KeyboardShortcutsModal via ? while ignoring editable fields and other open dialogs', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/notes',
      children: (
        <AppShell>
          <input aria-label="Campo de texto" type="text" />
          <textarea aria-label="Área de texto" />
          <div role="textbox" tabIndex={0} aria-label="Editor rico" contentEditable />
        </AppShell>
      ),
    });

    // Editable inputs ignore '?'
    const textInput = screen.getByLabelText('Campo de texto');
    textInput.focus();
    fireEvent.keyDown(textInput, { key: '?', shiftKey: true });
    expect(screen.queryByTestId('keyboard-shortcuts-modal')).not.toBeInTheDocument();

    const textarea = screen.getByLabelText('Área de texto');
    textarea.focus();
    fireEvent.keyDown(textarea, { key: '?', shiftKey: true });
    expect(screen.queryByTestId('keyboard-shortcuts-modal')).not.toBeInTheDocument();

    const richEditor = screen.getByLabelText('Editor rico');
    richEditor.focus();
    fireEvent.keyDown(richEditor, { key: '?', shiftKey: true });
    expect(screen.queryByTestId('keyboard-shortcuts-modal')).not.toBeInTheDocument();

    // Blur editable field and press '?' -> opens modal
    richEditor.blur();
    fireEvent.keyDown(window, { key: '?', shiftKey: true });

    const shortcutsDialog = await screen.findByRole('dialog', { name: 'Atajos de teclado' });
    expect(within(shortcutsDialog).getByRole('heading', { name: 'Global' })).toBeInTheDocument();
    expect(within(shortcutsDialog).getByRole('heading', { name: 'Notas' })).toBeInTheDocument();
    expect(
      within(shortcutsDialog).getByRole('heading', { name: 'Calendario' }),
    ).toBeInTheDocument();
    expect(within(shortcutsDialog).getByText('Buscar / Paleta de comandos')).toBeInTheDocument();
    expect(within(shortcutsDialog).getByText('Nueva nota')).toBeInTheDocument();
    expect(within(shortcutsDialog).getByText('Día / Semana / Agenda')).toBeInTheDocument();

    // Pressing '?' again toggles the shortcuts modal closed
    fireEvent.keyDown(window, { key: '?', shiftKey: true });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Atajos de teclado' })).not.toBeInTheDocument();
    });

    // When another dialog (CommandPalette) is open, '?' does not open shortcuts modal
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await screen.findByRole('dialog', { name: 'Paleta de comandos y búsqueda rápida' });
    fireEvent.keyDown(window, { key: '?', shiftKey: true });
    expect(screen.queryByRole('dialog', { name: 'Atajos de teclado' })).not.toBeInTheDocument();
  });

  it('opens KeyboardShortcutsModal from OptionsMenu and CommandPalette quick actions', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/notes',
      children: (
        <AppShell>
          <div>Contenido</div>
        </AppShell>
      ),
    });

    // 1. Open via OptionsMenu -> Atajos de teclado
    const optionsButtons = screen.getAllByRole('button', { name: 'Opciones' });
    fireEvent.click(optionsButtons[0] as HTMLElement);
    const shortcutsMenuItem = await screen.findByRole('menuitem', { name: 'Atajos de teclado' });
    fireEvent.click(shortcutsMenuItem);

    const modalFromMenu = await screen.findByRole('dialog', { name: 'Atajos de teclado' });
    expect(modalFromMenu).toBeInTheDocument();

    // Close modal via close button
    fireEvent.click(within(modalFromMenu).getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Atajos de teclado' })).not.toBeInTheDocument();
    });

    // 2. Open via CommandPalette -> Atajos de teclado
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const combobox = await screen.findByRole('combobox');
    fireEvent.change(combobox, { target: { value: 'atajos' } });
    const shortcutsOption = await screen.findByRole('option', { name: 'Atajos de teclado' });
    fireEvent.click(shortcutsOption);

    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Atajos de teclado' })).toBeInTheDocument();
    });
  });
});

describe('SettingsView two-column editorial tabs: Account, Usage & Credits, and Preferences & AI', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-palette');
    document.documentElement.removeAttribute('data-nav-style');
    installMatchMediaMock(false);
    setNavigatorOnline(true);
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('navigates vertical tabs across Account hero, detailed CreditMeter/weights/ledger, and Preferences & AI controls', async () => {
    let summaryCalls = 0;
    let ledgerCalls = 0;
    let signOutCalls = 0;

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-settings',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-08T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        summaryCalls += 1;
        return jsonResponse(SAMPLE_CREDITS_BETA);
      }
      if (url.includes('/v1/credits/ledger')) {
        ledgerCalls += 1;
        return jsonResponse({
          items: SAMPLE_LEDGER_ENTRIES,
          nextCursor: null,
          hasMore: false,
        });
      }
      if (url.includes('/api/auth/sign-out')) {
        signOutCalls += 1;
        return jsonResponse({ success: true });
      }
      return jsonResponse({ ok: true });
    };

    const { container } = renderWithProviders({
      fetchImpl,
      initialUrl: '/settings',
      initialTheme: 'light',
      children: <SettingsView />,
    });

    // Preserves <h1>Ajustes</h1> and vertical navigation SegmentedTabs
    expect(screen.getByRole('heading', { level: 1, name: 'Ajustes' })).toBeInTheDocument();
    const sectionNav = screen.getByRole('tablist', { name: 'Secciones de ajustes' });
    expect(sectionNav).toHaveAttribute('aria-orientation', 'vertical');

    // 1. Account tab (default) renders ambient hero with verified badge, name, and email
    await waitFor(() => {
      expect(screen.getByText('Elena Ríos')).toBeInTheDocument();
      expect(screen.getByText('elena@example.com')).toBeInTheDocument();
      expect(screen.getByText('Verificado')).toBeInTheDocument();
    });
    expect(container.querySelector('.cedar-ambient-card')).not.toBeNull();

    // 2. Switch to Uso y créditos tab
    fireEvent.click(within(sectionNav).getByRole('tab', { name: 'Uso y créditos' }));

    await waitFor(() => {
      expect(screen.getByText('100 / 100 créditos')).toBeInTheDocument();
      expect(screen.getByText('Beta gratuita')).toBeInTheDocument();
      expect(screen.getByText('12 MB / 150 MB')).toBeInTheDocument();
    });

    const weightsTable = screen.getByRole('table', { name: 'Consumo por acción' });
    expect(within(weightsTable).getByText('Nota de texto o actualización')).toBeInTheDocument();
    expect(within(weightsTable).getByText('1 crédito por minuto')).toBeInTheDocument();
    expect(within(weightsTable).getByText('2 créditos por imagen')).toBeInTheDocument();
    expect(within(weightsTable).getByText('PDF digital')).toBeInTheDocument();
    expect(within(weightsTable).getByText('2 créditos cada 5 páginas')).toBeInTheDocument();

    const ledgerTable = await screen.findByRole('table', { name: 'Historial de consumo' });
    expect(within(ledgerTable).getByText('Asignación mensual')).toBeInTheDocument();
    expect(within(ledgerTable).getByText('+100')).toBeInTheDocument();
    expect(within(ledgerTable).getByText('Análisis de imagen')).toBeInTheDocument();
    expect(within(ledgerTable).getByText('-2')).toBeInTheDocument();
    expect(within(ledgerTable).getByText('Transcripción de voz')).toBeInTheDocument();
    expect(within(ledgerTable).getByText('Reservado')).toBeInTheDocument();

    // Refresh button re-fetches summary and ledger
    const beforeSummary = summaryCalls;
    const beforeLedger = ledgerCalls;
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));

    await waitFor(() => {
      expect(summaryCalls).toBeGreaterThan(beforeSummary);
      expect(ledgerCalls).toBeGreaterThan(beforeLedger);
    });

    // 3. Switch to Preferencias e IA tab
    fireEvent.click(within(sectionNav).getByRole('tab', { name: 'Preferencias e IA' }));

    // Toggle Planear con IA por defecto (defaults ON for new workspaces to match App.tsx)
    const defaultAiToggle = await screen.findByRole('switch', {
      name: 'Planear con IA por defecto',
    });
    expect(defaultAiToggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(defaultAiToggle);
    expect(defaultAiToggle).toHaveAttribute('aria-checked', 'false');
    expect(window.localStorage.getItem(DEFAULT_AI_STORAGE_KEY)).toBe('false');
    fireEvent.click(defaultAiToggle);
    expect(defaultAiToggle).toHaveAttribute('aria-checked', 'true');
    expect(window.localStorage.getItem(DEFAULT_AI_STORAGE_KEY)).toBe('true');

    // Theme SegmentedTabs (radiogroup mode) switches Claro -> Oscuro OLED -> Sistema
    const themeGroup = screen.getByRole('radiogroup', { name: 'Apariencia' });
    fireEvent.click(within(themeGroup).getByRole('radio', { name: 'Oscuro OLED' }));
    expect(document.documentElement.dataset.theme).toBe('dark');

    fireEvent.click(within(themeGroup).getByRole('radio', { name: 'Sistema' }));
    expect(document.documentElement.dataset.theme).toBe('light');

    // Direct shortcut opens AppearancePopover and updates functional text scale preference
    fireEvent.click(screen.getByRole('button', { name: 'Personalizar apariencia' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Amplio' }));
    expect(document.documentElement.dataset.textScale).toBe('large');

    // Language SegmentedTabs (radiogroup mode) switches Español -> English and updates headings
    const langGroup = screen.getByRole('radiogroup', { name: 'Idioma' });
    fireEvent.click(within(langGroup).getByRole('radio', { name: 'English' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Preferences & AI' })).toBeInTheDocument();

    // Return to Account tab and sign out cleanly
    fireEvent.click(within(sectionNav).getByRole('tab', { name: 'Account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => {
      expect(signOutCalls).toBe(1);
      expect(screen.getByTestId('current-route')).toHaveTextContent('/login');
    });
  });

  it('deep-links directly to ?tab=credits and renders calm empty state when credit ledger has no entries', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-empty',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-08T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS_BETA);
      }
      if (url.includes('/v1/credits/ledger')) {
        return jsonResponse({ items: [], nextCursor: null, hasMore: false });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=credits',
      children: <SettingsView />,
    });

    await waitFor(() => {
      expect(screen.getByText('Los movimientos de créditos aparecerán aquí')).toBeInTheDocument();
    });
  });
});

describe('Core runtime utils, readStoredAiSyncMode, useCompactViewport, and usePwaInstallPrompt', () => {
  beforeEach(() => {
    window.localStorage.clear();
    installMatchMediaMock(false);
    resetPwaInstallPromptForTests();
  });

  afterEach(() => {
    cleanup();
    resetPwaInstallPromptForTests();
    vi.restoreAllMocks();
  });

  it('defaults AI sync mode to review while honoring explicit auto preference', () => {
    expect(readStoredAiSyncMode()).toBe('review');

    window.localStorage.setItem('cedar-ai-sync-mode', 'auto');
    expect(readStoredAiSyncMode()).toBe('auto');

    window.localStorage.setItem('cedar-ai-sync-mode', 'review');
    expect(readStoredAiSyncMode()).toBe('review');

    window.localStorage.setItem('cedar-ai-sync-mode', 'unexpected-value');
    expect(readStoredAiSyncMode()).toBe('review');
  });

  it('exports pure runtime-utils helpers (isRecord, resolveLocalTimezone, normalizeSearchText, isEditableElement)', () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord('text')).toBe(false);

    const tz = resolveLocalTimezone();
    expect(typeof tz).toBe('string');
    expect(tz.length).toBeGreaterThan(0);

    expect(normalizeSearchText('  Café & Reunión  ')).toBe('cafe & reunion');

    const input = document.createElement('input');
    const div = document.createElement('div');
    const textbox = document.createElement('div');
    textbox.setAttribute('role', 'textbox');
    const nested = document.createElement('span');
    textbox.append(nested);

    expect(isEditableElement(input)).toBe(true);
    expect(isEditableElement(div)).toBe(false);
    expect(isEditableElement(textbox)).toBe(true);
    expect(isEditableElement(nested)).toBe(true);
    expect(isEditableElement(null)).toBe(false);
  });

  it('tracks compact viewport changes safely via useCompactViewport', () => {
    let changeHandler: ((event: MediaQueryListEvent) => void) | null = null;
    const mql: MediaQueryList = {
      matches: true,
      media: '(max-width: 60rem)',
      onchange: null,
      addEventListener: vi.fn((_type, listener) => {
        changeHandler = listener as (event: MediaQueryListEvent) => void;
      }),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    };
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn(() => mql),
    });

    function ViewportProbe(): ReactNode {
      const compact = useCompactViewport();
      return <span data-testid="compact-probe">{compact ? 'compact' : 'wide'}</span>;
    }

    render(<ViewportProbe />);
    expect(screen.getByTestId('compact-probe')).toHaveTextContent('compact');

    act(() => {
      changeHandler?.({ matches: false } as MediaQueryListEvent);
    });
    expect(screen.getByTestId('compact-probe')).toHaveTextContent('wide');
  });

  it('captures beforeinstallprompt and appinstalled events via usePwaInstallPrompt', async () => {
    let latestOutcome: string | null = null;

    function PwaProbe(): ReactNode {
      const { canInstall, isInstalled, promptInstall } = usePwaInstallPrompt();
      return (
        <div>
          <span data-testid="pwa-can-install">{String(canInstall)}</span>
          <span data-testid="pwa-is-installed">{String(isInstalled)}</span>
          <button
            type="button"
            onClick={() => {
              void promptInstall().then((outcome) => {
                latestOutcome = outcome;
              });
            }}
          >
            Instalar
          </button>
        </div>
      );
    }

    render(<PwaProbe />);
    expect(screen.getByTestId('pwa-can-install')).toHaveTextContent('false');
    expect(screen.getByTestId('pwa-is-installed')).toHaveTextContent('false');

    // Calling promptInstall before event arrives returns unavailable
    fireEvent.click(screen.getByRole('button', { name: 'Instalar' }));
    await waitFor(() => {
      expect(latestOutcome).toBe('unavailable');
    });

    // Dispatch synthetic beforeinstallprompt (dismissed)
    const promptSpy = vi.fn(async () => undefined);
    const dismissedEvent = new Event('beforeinstallprompt', {
      cancelable: true,
    }) as BeforeInstallPromptEvent;
    Object.defineProperty(dismissedEvent, 'prompt', { value: promptSpy });
    Object.defineProperty(dismissedEvent, 'userChoice', {
      value: Promise.resolve({ outcome: 'dismissed' as const, platform: 'web' }),
    });

    act(() => {
      window.dispatchEvent(dismissedEvent);
    });
    expect(dismissedEvent.defaultPrevented).toBe(true);
    expect(screen.getByTestId('pwa-can-install')).toHaveTextContent('true');

    fireEvent.click(screen.getByRole('button', { name: 'Instalar' }));
    await waitFor(() => {
      expect(promptSpy).toHaveBeenCalledTimes(1);
      expect(latestOutcome).toBe('dismissed');
      expect(screen.getByTestId('pwa-can-install')).toHaveTextContent('false');
      expect(screen.getByTestId('pwa-is-installed')).toHaveTextContent('false');
    });

    // Dispatch second prompt (accepted) -> marks installed
    const acceptPromptSpy = vi.fn(async () => undefined);
    const acceptedEvent = new Event('beforeinstallprompt', {
      cancelable: true,
    }) as BeforeInstallPromptEvent;
    Object.defineProperty(acceptedEvent, 'prompt', { value: acceptPromptSpy });
    Object.defineProperty(acceptedEvent, 'userChoice', {
      value: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
    });

    act(() => {
      window.dispatchEvent(acceptedEvent);
    });
    expect(screen.getByTestId('pwa-can-install')).toHaveTextContent('true');

    fireEvent.click(screen.getByRole('button', { name: 'Instalar' }));
    await waitFor(() => {
      expect(acceptPromptSpy).toHaveBeenCalledTimes(1);
      expect(latestOutcome).toBe('accepted');
      expect(screen.getByTestId('pwa-is-installed')).toHaveTextContent('true');
      expect(screen.getByTestId('pwa-can-install')).toHaveTextContent('false');
    });

    // appinstalled event also marks installed
    resetPwaInstallPromptForTests();
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(screen.getByTestId('pwa-is-installed')).toHaveTextContent('true');
  });
});
