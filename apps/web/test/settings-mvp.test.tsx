import {
  type AuthSessionResponse,
  type AuthUser,
  type CalendarConnectionSummary,
  type FetchLike,
  type NotificationPreferences,
  type PushSubscriptionSummary,
  createCedarApiClient,
} from '@cedar/api-client';
import type { AccountExportBundle, CreditSummary } from '@cedar/domain';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarWorkspace } from '../src/features/calendar';
import { SettingsView } from '../src/features/settings';
import { AuthProvider } from '../src/lib/auth-context';
import { ClientsProvider, createWebSyncEngine, resetWebClients } from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import {
  arrayBufferToBase64Url,
  isWebPushSupported,
  subscribeBrowserWebPush,
  unsubscribeBrowserWebPush,
  urlBase64ToUint8Array,
} from '../src/lib/push-notifications';
import {
  type BeforeInstallPromptEvent,
  resetPwaInstallPromptForTests,
} from '../src/lib/pwa-install';
import { RouterProvider, useRouter } from '../src/lib/router';
import { ThemeProvider } from '../src/lib/theme';

const SAMPLE_USER: AuthUser = {
  id: 'user-elena',
  email: 'elena@example.com',
  name: 'Elena Ríos',
  emailVerified: true,
  image: null,
};

const SAMPLE_CREDITS: CreditSummary = {
  planCode: 'beta_free',
  periodYm: '2026-12',
  monthlyAllowance: 100,
  monthlyUsed: 10,
  monthlyRemaining: 90,
  topupBalance: 0,
  totalRemaining: 90,
  storageBytesUsed: 10 * 1024 * 1024,
  storageLimitBytes: 150 * 1024 * 1024,
  maxCalendars: 1,
  maxVoiceSecondsPerNote: 300,
  resetAt: '2027-01-01T00:00:00.000Z',
};

const SAMPLE_GOOGLE_CONNECTION: CalendarConnectionSummary = {
  id: 'conn-google-1',
  userId: SAMPLE_USER.id,
  providerId: 'google',
  externalAccountEmail: 'elena.calendar@example.com',
  externalCalendarId: 'primary',
  calendarName: 'Calendario principal',
  status: 'active',
  lastSyncedAt: '2026-12-07T15:30:00.000Z',
  watchExpiresAt: '2026-12-14T15:30:00.000Z',
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-07T15:30:00.000Z',
};

const SAMPLE_PREFS: NotificationPreferences = {
  locale: 'es',
  theme: 'light',
  timezone: 'America/Mexico_City',
  defaultAiEnabled: false,
  autoAcceptAi: false,
  quietHoursStart: '22:00',
  quietHoursEnd: '07:00',
  morningDigestTime: '08:00',
  morningDigestEmailEnabled: false,
  activePushSubscriptions: 0,
};

const SAMPLE_EXPORT_BUNDLE: AccountExportBundle = {
  exportedAt: '2026-12-07T17:00:00.000Z',
  schemaVersion: 1,
  user: {
    id: SAMPLE_USER.id,
    email: SAMPLE_USER.email,
    name: SAMPLE_USER.name,
    locale: 'es',
    timezone: 'America/Mexico_City',
    createdAt: '2026-11-01T08:00:00.000Z',
  },
  notes: [],
  tasks: [],
  calendarEvents: [],
  inMindItems: [],
  tags: [],
  credits: SAMPLE_CREDITS,
};

const FIXED_CALENDAR_NOW = new Date(2026, 11, 9, 10, 30, 0);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') {
    return blob.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read Blob'));
    reader.readAsText(blob, 'utf-8');
  });
}

function authSessionPayload(authenticated: boolean): AuthSessionResponse {
  if (!authenticated) {
    return null;
  }
  return {
    session: {
      id: 'sess-mvp-1',
      userId: SAMPLE_USER.id,
      expiresAt: '2026-12-20T00:00:00.000Z',
    },
    user: SAMPLE_USER,
  };
}

function installMatchMediaMock(): void {
  const mql: MediaQueryList = {
    matches: false,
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

function RouteProbe(): ReactNode {
  const { route, search } = useRouter();
  return (
    <>
      <span data-testid="current-route">{route}</span>
      <span data-testid="current-search">{search}</span>
    </>
  );
}

interface RenderProvidersOptions {
  readonly fetchImpl: FetchLike;
  readonly initialUrl?: string;
  readonly children: ReactNode;
}

function renderWithProviders({
  fetchImpl,
  initialUrl = '/settings',
  children,
}: RenderProvidersOptions) {
  const apiClient = createCedarApiClient({
    baseUrl: 'https://api.example.com',
    fetchImpl,
  });
  const storage = new InMemorySyncStorage();
  const syncEngine = createWebSyncEngine(apiClient, storage);

  const rendered = render(
    <ThemeProvider initialMode="light">
      <I18nProvider initialLocale="es">
        <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
          <AuthProvider syncWebSocket={false}>
            <RouterProvider initialUrl={initialUrl}>
              <RouteProbe />
              {children}
            </RouterProvider>
          </AuthProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>,
  );

  return { ...rendered, apiClient, syncEngine };
}

function createFakePushBrowserEnvironment(options?: {
  readonly initialPermission?: NotificationPermission;
  readonly requestResult?: NotificationPermission;
  readonly existingEndpoint?: string | null;
}) {
  const initialPermission = options?.initialPermission ?? 'default';
  const requestResult = options?.requestResult ?? 'granted';
  let currentPermission: NotificationPermission = initialPermission;

  const p256dhBytes = new Uint8Array(65);
  p256dhBytes[0] = 0x04;
  for (let i = 1; i < p256dhBytes.length; i += 1) {
    p256dhBytes[i] = i;
  }
  const authBytes = new Uint8Array(16);
  for (let i = 0; i < authBytes.length; i += 1) {
    authBytes[i] = i + 10;
  }

  let activeSubscription: PushSubscription | null = null;
  const unsubscribeSpy = vi.fn(async () => {
    activeSubscription = null;
    return true;
  });

  const makeSubscription = (endpoint: string): PushSubscription =>
    ({
      endpoint,
      expirationTime: null,
      options: { userVisibleOnly: true, applicationServerKey: null },
      getKey: (name: PushEncryptionKeyName) => {
        if (name === 'p256dh') {
          return p256dhBytes.buffer.slice(0);
        }
        if (name === 'auth') {
          return authBytes.buffer.slice(0);
        }
        return null;
      },
      toJSON: () => ({
        endpoint,
        keys: {
          p256dh: arrayBufferToBase64Url(p256dhBytes.buffer),
          auth: arrayBufferToBase64Url(authBytes.buffer),
        },
      }),
      unsubscribe: unsubscribeSpy,
    }) as unknown as PushSubscription;

  if (options?.existingEndpoint) {
    activeSubscription = makeSubscription(options.existingEndpoint);
  }

  const subscribeSpy = vi.fn(async () => {
    activeSubscription = makeSubscription('https://push.example.com/sub/browser-1');
    return activeSubscription;
  });

  const getSubscriptionSpy = vi.fn(async () => activeSubscription);

  const registration = {
    pushManager: {
      subscribe: subscribeSpy,
      getSubscription: getSubscriptionSpy,
    },
  } as unknown as ServiceWorkerRegistration;

  const requestPermissionSpy = vi.fn(async () => {
    currentPermission = requestResult;
    return currentPermission;
  });

  const MockNotification = {
    get permission(): NotificationPermission {
      return currentPermission;
    },
    requestPermission: requestPermissionSpy,
  };

  Object.defineProperty(window, 'Notification', {
    configurable: true,
    writable: true,
    value: MockNotification,
  });
  Object.defineProperty(window, 'PushManager', {
    configurable: true,
    writable: true,
    value: function PushManager() {},
  });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    writable: true,
    value: {
      ready: Promise.resolve(registration),
      getRegistration: vi.fn(async () => registration),
    },
  });

  return {
    requestPermissionSpy,
    subscribeSpy,
    getSubscriptionSpy,
    unsubscribeSpy,
    expectedP256dh: arrayBufferToBase64Url(p256dhBytes.buffer),
    expectedAuth: arrayBufferToBase64Url(authBytes.buffer),
  };
}

function clearFakePushBrowserEnvironment(): void {
  Reflect.deleteProperty(window, 'Notification');
  Reflect.deleteProperty(window, 'PushManager');
  Reflect.deleteProperty(navigator, 'serviceWorker');
}

describe('Web Push helpers (push-notifications.ts)', () => {
  afterEach(() => {
    clearFakePushBrowserEnvironment();
    vi.restoreAllMocks();
  });

  it('converts base64url VAPID public keys to Uint8Array and detects feature support cleanly', () => {
    clearFakePushBrowserEnvironment();
    expect(isWebPushSupported()).toBe(false);

    const bytes = urlBase64ToUint8Array('SGVsbG8td29ybGRfMQ');
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(bytes)).toEqual(Array.from(new TextEncoder().encode('Hello-world_1')));

    createFakePushBrowserEnvironment();
    expect(isWebPushSupported()).toBe(true);
  });

  it('subscribes and unsubscribes browser Web Push end-to-end with base64url keys', async () => {
    const pushEnv = createFakePushBrowserEnvironment();
    let registeredBody: Record<string, unknown> | null = null;
    let deletedId: string | null = null;

    const apiClient = createCedarApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/v1/notifications/vapid-public-key')) {
          return jsonResponse({
            configured: true,
            publicKey:
              'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
          });
        }
        if (url.includes('/v1/notifications/push-subscriptions') && method === 'POST') {
          registeredBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          const created: PushSubscriptionSummary = {
            id: 'sub-web-1',
            channelType: 'web_push',
            endpoint: 'https://push.example.com/sub/browser-1',
            createdAt: '2026-12-07T17:00:00.000Z',
            lastUsedAt: null,
          };
          return jsonResponse(created, 201);
        }
        if (url.includes('/v1/notifications/push-subscriptions/sub-web-1') && method === 'DELETE') {
          deletedId = 'sub-web-1';
          return jsonResponse({ id: 'sub-web-1', deleted: true });
        }
        return jsonResponse({ ok: true });
      },
    });

    const subResult = await subscribeBrowserWebPush(apiClient);
    expect(subResult.status).toBe('subscribed');
    if (subResult.status === 'subscribed') {
      expect(subResult.subscription.id).toBe('sub-web-1');
    }
    expect(pushEnv.requestPermissionSpy).toHaveBeenCalledTimes(1);
    expect(pushEnv.subscribeSpy).toHaveBeenCalledTimes(1);
    expect(registeredBody).toMatchObject({
      channelType: 'web_push',
      endpoint: 'https://push.example.com/sub/browser-1',
      p256dh: pushEnv.expectedP256dh,
      auth: pushEnv.expectedAuth,
    });

    const unsubResult = await unsubscribeBrowserWebPush(apiClient, 'sub-web-1');
    expect(unsubResult.unsubscribedBrowser).toBe(true);
    expect(unsubResult.deletedSubscriptionIds).toEqual(['sub-web-1']);
    expect(pushEnv.unsubscribeSpy).toHaveBeenCalledTimes(1);
    expect(deletedId).toBe('sub-web-1');
  });
});

describe('SettingsView MVP: Google Calendar, Notifications/Web Push, and Account Data/Deletion', () => {
  beforeEach(() => {
    window.localStorage.clear();
    installMatchMediaMock();
    clearFakePushBrowserEnvironment();
    resetPwaInstallPromptForTests();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    clearFakePushBrowserEnvironment();
    resetPwaInstallPromptForTests();
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('connects Google Calendar, shows OAuth query banner, syncs, disconnects, and handles needs_reauth', async () => {
    let connections: CalendarConnectionSummary[] = [];
    let connectReturnUrl: string | null = null;
    let syncCalls = 0;
    let disconnectCalls = 0;
    const redirectedUrls: string[] = [];

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/credits/ledger')) {
        return jsonResponse({ items: [], nextCursor: null, hasMore: false });
      }
      if (url.includes('/v1/calendar/connections/google/connect') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { returnUrl?: string };
        connectReturnUrl = body.returnUrl ?? null;
        return jsonResponse({
          url: 'https://accounts.google.com/o/oauth2/v2/auth?state=cal-state-1',
        });
      }
      if (
        url.includes(`/v1/calendar/connections/${SAMPLE_GOOGLE_CONNECTION.id}/sync`) &&
        method === 'POST'
      ) {
        syncCalls += 1;
        return jsonResponse({
          connectionId: SAMPLE_GOOGLE_CONNECTION.id,
          syncedEvents: 3,
          deletedEvents: 0,
          lastSyncedAt: '2026-12-07T17:15:00.000Z',
          status: 'active',
        });
      }
      if (
        url.includes(`/v1/calendar/connections/${SAMPLE_GOOGLE_CONNECTION.id}`) &&
        method === 'DELETE'
      ) {
        disconnectCalls += 1;
        connections = [];
        return jsonResponse({ id: SAMPLE_GOOGLE_CONNECTION.id, deleted: true });
      }
      if (url.includes('/v1/calendar/connections') && method === 'GET') {
        return jsonResponse({ connections, googleConfigured: true });
      }
      if (url.includes('/v1/notifications/preferences')) {
        return jsonResponse(SAMPLE_PREFS);
      }
      if (url.includes('/v1/notifications/push-subscriptions')) {
        return jsonResponse({ subscriptions: [] });
      }
      return jsonResponse({ ok: true });
    };

    // 1. Unconnected state -> clicks Conectar Google Calendar -> redirects to res.url
    const firstRender = renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=preferences',
      children: <SettingsView navigateToExternalUrl={(target) => redirectedUrls.push(target)} />,
    });

    const connectBtn = await screen.findByRole('button', { name: 'Conectar Google Calendar' });
    fireEvent.click(connectBtn);

    await waitFor(() => {
      expect(connectReturnUrl).toBe('/settings?tab=preferences');
      expect(redirectedUrls).toEqual([
        'https://accounts.google.com/o/oauth2/v2/auth?state=cal-state-1',
      ]);
    });

    firstRender.unmount();

    // 2. Return from OAuth with ?calendar=connected and active connection -> sync + disconnect
    connections = [SAMPLE_GOOGLE_CONNECTION];
    const secondRender = renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=preferences&calendar=connected',
      children: <SettingsView navigateToExternalUrl={(target) => redirectedUrls.push(target)} />,
    });

    const oauthBanner = await screen.findByTestId('calendar-oauth-banner');
    expect(oauthBanner).toHaveTextContent('Google Calendar conectado correctamente.');

    await waitFor(() => {
      expect(screen.getByText('Calendario principal')).toBeInTheDocument();
      expect(screen.getByText('elena.calendar@example.com')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Sincronizar ahora' }));
    await waitFor(() => {
      expect(syncCalls).toBe(1);
      expect(screen.getByText('Calendario sincronizado correctamente.')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Desconectar' }));
    await waitFor(() => {
      expect(disconnectCalls).toBe(1);
      expect(screen.getByText('Google Calendar desconectado.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Conectar Google Calendar' })).toBeInTheDocument();
    });

    secondRender.unmount();

    // 3. needs_reauth state -> shows warning badge and Reconectar button
    connections = [{ ...SAMPLE_GOOGLE_CONNECTION, status: 'needs_reauth' }];
    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=preferences&calendar=error',
      children: <SettingsView navigateToExternalUrl={(target) => redirectedUrls.push(target)} />,
    });

    expect(await screen.findByTestId('calendar-oauth-banner')).toHaveTextContent(
      'No se pudo completar la conexión con Google Calendar',
    );
    await waitFor(() => {
      expect(screen.getByText('Requiere reconexión')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Reconectar' }));
    await waitFor(() => {
      expect(redirectedUrls).toHaveLength(2);
    });
  });

  it('shows privacy notice, enables/disables Web Push, and updates Quiet Hours and morning digest preferences', async () => {
    createFakePushBrowserEnvironment();
    let currentPrefs: NotificationPreferences = { ...SAMPLE_PREFS };
    let subscriptions: PushSubscriptionSummary[] = [];
    let lastPrefsPatch: Record<string, unknown> | null = null;

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/credits/ledger')) {
        return jsonResponse({ items: [], nextCursor: null, hasMore: false });
      }
      if (url.includes('/v1/calendar/connections')) {
        return jsonResponse({ connections: [], googleConfigured: true });
      }
      if (url.includes('/v1/notifications/vapid-public-key')) {
        return jsonResponse({
          configured: true,
          publicKey:
            'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
        });
      }
      if (url.includes('/v1/notifications/push-subscriptions') && method === 'GET') {
        return jsonResponse({ subscriptions });
      }
      if (url.includes('/v1/notifications/push-subscriptions') && method === 'POST') {
        const created: PushSubscriptionSummary = {
          id: 'sub-pref-1',
          channelType: 'web_push',
          endpoint: 'https://push.example.com/sub/browser-1',
          createdAt: '2026-12-07T17:10:00.000Z',
          lastUsedAt: null,
        };
        subscriptions = [created];
        currentPrefs = { ...currentPrefs, activePushSubscriptions: 1 };
        return jsonResponse(created, 201);
      }
      if (url.includes('/v1/notifications/push-subscriptions/sub-pref-1') && method === 'DELETE') {
        subscriptions = [];
        currentPrefs = { ...currentPrefs, activePushSubscriptions: 0 };
        return jsonResponse({ id: 'sub-pref-1', deleted: true });
      }
      if (url.includes('/v1/notifications/preferences') && method === 'GET') {
        return jsonResponse(currentPrefs);
      }
      if (url.includes('/v1/notifications/preferences') && method === 'PATCH') {
        lastPrefsPatch = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        currentPrefs = {
          ...currentPrefs,
          quietHoursStart:
            (lastPrefsPatch.quietHoursStart as string | null | undefined) ??
            currentPrefs.quietHoursStart,
          quietHoursEnd:
            (lastPrefsPatch.quietHoursEnd as string | null | undefined) ??
            currentPrefs.quietHoursEnd,
          morningDigestEmailEnabled:
            (lastPrefsPatch.morningDigestEmailEnabled as boolean | undefined) ??
            currentPrefs.morningDigestEmailEnabled,
        };
        return jsonResponse(currentPrefs);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=preferences',
      children: <SettingsView />,
    });

    const notifCard = await screen.findByTestId('settings-notifications-card');
    expect(within(notifCard).getByText(/Nunca enviamos marketing/)).toBeInTheDocument();
    expect(within(notifCard).getByText('America/Mexico_City')).toBeInTheDocument();

    // Enable Web Push
    const enablePushBtn = await within(notifCard).findByRole('button', {
      name: 'Activar avisos push',
    });
    fireEvent.click(enablePushBtn);

    await waitFor(() => {
      expect(
        within(notifCard).getByRole('button', { name: 'Desactivar avisos push' }),
      ).toBeInTheDocument();
      expect(
        within(notifCard).getByText('Avisos push activados en este navegador.'),
      ).toBeInTheDocument();
    });

    // Disable Web Push
    fireEvent.click(within(notifCard).getByRole('button', { name: 'Desactivar avisos push' }));
    await waitFor(() => {
      expect(
        within(notifCard).getByRole('button', { name: 'Activar avisos push' }),
      ).toBeInTheDocument();
      expect(within(notifCard).getByText('Avisos push desactivados.')).toBeInTheDocument();
    });

    // Update Quiet Hours via Cedar TimePickerPopover spinbuttons + Morning Digest and save
    const startTrigger = within(notifCard).getByLabelText(/Inicio/);
    fireEvent.click(startTrigger);
    const startHourSpin = await screen.findByRole('spinbutton', { name: 'Hora' });
    fireEvent.keyDown(startHourSpin, { key: 'ArrowUp' }); // 22:00 -> 23:00
    fireEvent.keyDown(startHourSpin, { key: 'Enter' });
    await waitFor(() => {
      expect(screen.queryByRole('spinbutton', { name: 'Hora' })).not.toBeInTheDocument();
    });

    const endTrigger = within(notifCard).getByLabelText(/Fin/);
    fireEvent.click(endTrigger);
    const endMinuteSpin = await screen.findByRole('spinbutton', { name: 'Minuto' });
    endMinuteSpin.focus();
    fireEvent.keyDown(endMinuteSpin, { key: 'PageUp' }); // 07:00 -> 07:15
    expect(endMinuteSpin).toHaveAttribute('aria-valuenow', '15');
    fireEvent.keyDown(endMinuteSpin, { key: 'PageUp' }); // 07:15 -> 07:30
    expect(endMinuteSpin).toHaveAttribute('aria-valuenow', '30');
    fireEvent.keyDown(endMinuteSpin, { key: 'Enter' });

    const digestToggle = within(notifCard).getByRole('switch', { name: 'Resumen matutino' });
    expect(digestToggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(digestToggle);
    expect(digestToggle).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(within(notifCard).getByRole('button', { name: 'Guardar preferencias' }));

    await waitFor(() => {
      expect(lastPrefsPatch).toMatchObject({
        quietHoursStart: '23:00',
        quietHoursEnd: '07:30',
        morningDigestEmailEnabled: true,
        timezone: 'America/Mexico_City',
      });
      expect(
        within(notifCard).getByText('Preferencias de notificación guardadas.'),
      ).toBeInTheDocument();
    });
  });

  it('exports account data as JSON Blob and handles destructive account deletion ModalDialog flow', async () => {
    let exportCalls = 0;
    let deleteBody: Record<string, unknown> | null = null;
    let signOutCalls = 0;

    const createObjectUrlSpy = vi.fn(() => 'blob:cedar-export-test-url');
    const revokeObjectUrlSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectUrlSpy,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectUrlSpy,
    });

    const clickedDownloads: string[] = [];
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedDownloads.push(this.download);
      });

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/credits/ledger')) {
        return jsonResponse({ items: [], nextCursor: null, hasMore: false });
      }
      if (url.includes('/v1/account/export') && method === 'GET') {
        exportCalls += 1;
        return jsonResponse(SAMPLE_EXPORT_BUNDLE);
      }
      if (url.endsWith('/v1/account') && method === 'DELETE') {
        deleteBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonResponse({
          deleted: true,
          deletedAt: '2026-12-07T17:20:00.000Z',
          purgedR2Objects: 2,
          revokedConnections: 1,
        });
      }
      if (url.includes('/api/auth/sign-out')) {
        signOutCalls += 1;
        return jsonResponse({ success: true });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings',
      children: <SettingsView />,
    });

    const privacyCard = await screen.findByTestId('settings-account-privacy-card');

    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');

    // 1. JSON Export download + deferred ObjectURL cleanup (prevents Safari/Firefox download race)
    fireEvent.click(within(privacyCard).getByRole('button', { name: 'Exportar datos (JSON)' }));

    await waitFor(() => {
      expect(exportCalls).toBe(1);
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      expect(clickedDownloads).toHaveLength(1);
      expect(clickedDownloads[0]).toMatch(/^cedar-export-\d{4}-\d{2}-\d{2}\.json$/);
      expect(
        within(privacyCard).getByText('Copia de tus datos descargada en formato JSON.'),
      ).toBeInTheDocument();
    });

    // Verify revokeObjectURL was deferred (not called synchronously before the browser starts the download)
    const deferredRevokeCall = setTimeoutSpy.mock.calls.find((call) => call[1] === 5_000);
    expect(deferredRevokeCall).toBeDefined();
    (deferredRevokeCall?.[0] as (() => void) | undefined)?.();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:cedar-export-test-url');
    setTimeoutSpy.mockRestore();

    anchorClickSpy.mockRestore();

    // 2. Account deletion ModalDialog requires explicit confirmation checkbox
    fireEvent.click(within(privacyCard).getByRole('button', { name: 'Eliminar cuenta' }));

    const dialog = await screen.findByRole('dialog');
    const confirmDeleteBtn = within(dialog).getByRole('button', {
      name: 'Eliminar cuenta permanentemente',
    });
    expect(confirmDeleteBtn).toBeDisabled();

    const confirmCheckbox = within(dialog).getByRole('checkbox');
    fireEvent.click(confirmCheckbox);
    expect(confirmDeleteBtn).not.toBeDisabled();

    fireEvent.click(confirmDeleteBtn);

    await waitFor(() => {
      expect(deleteBody).toEqual({ confirm: true });
      expect(signOutCalls).toBe(1);
      expect(screen.getByTestId('current-route')).toHaveTextContent('/login');
    });
  });

  it('gracefully hints and disables calendar/push controls in local guest mode', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=preferences',
      children: <SettingsView />,
    });

    const calendarCard = await screen.findByTestId('settings-calendar-card');
    expect(
      await within(calendarCard).findByRole('button', { name: 'Conectar Google Calendar' }),
    ).toBeDisabled();

    const notifCard = screen.getByTestId('settings-notifications-card');
    expect(
      await within(notifCard).findByRole('button', { name: 'Activar avisos push' }),
    ).toBeDisabled();
  });

  it('uses radiogroup roles for non-panel segmented controls and avoids dangling aria-controls on inactive tabs', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/credits/ledger')) {
        return jsonResponse({ items: [], nextCursor: null, hasMore: false });
      }
      if (url.includes('/v1/calendar/connections')) {
        return jsonResponse({ connections: [], googleConfigured: true });
      }
      if (url.includes('/v1/notifications/preferences')) {
        return jsonResponse(SAMPLE_PREFS);
      }
      if (url.includes('/v1/notifications/push-subscriptions')) {
        return jsonResponse({ subscriptions: [] });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings',
      children: <SettingsView />,
    });

    const navTablist = await screen.findByRole('tablist', { name: 'Secciones de ajustes' });
    const accountTab = within(navTablist).getByRole('tab', { name: 'Cuenta' });
    const creditsTab = within(navTablist).getByRole('tab', { name: 'Uso y créditos' });
    const prefsTab = within(navTablist).getByRole('tab', { name: 'Preferencias e IA' });

    // Only the active tab emits aria-controls, referencing a mounted tabpanel
    const accountPanel = screen.getByRole('tabpanel');
    expect(accountTab).toHaveAttribute('aria-controls', accountPanel.id);
    expect(creditsTab).not.toHaveAttribute('aria-controls');
    expect(prefsTab).not.toHaveAttribute('aria-controls');

    // Switch to Preferencias e IA: active tabpanel controls swap cleanly
    fireEvent.click(prefsTab);
    const prefsPanel = screen.getByRole('tabpanel');
    expect(prefsTab).toHaveAttribute('aria-controls', prefsPanel.id);
    expect(accountTab).not.toHaveAttribute('aria-controls');
    expect(creditsTab).not.toHaveAttribute('aria-controls');

    // Non-panel SegmentedTabs expose accessible radiogroup/radio roles
    const aiSyncGroup = await screen.findByRole('radiogroup', {
      name: 'Modo de sincronización IA',
    });
    expect(within(aiSyncGroup).getByRole('radio', { name: 'Automático' })).toBeInTheDocument();
    expect(within(aiSyncGroup).getByRole('radio', { name: 'Revisar' })).toBeInTheDocument();

    const languageGroup = screen.getByRole('radiogroup', { name: 'Idioma' });
    expect(within(languageGroup).getByRole('radio', { name: 'Español' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(within(languageGroup).getByRole('radio', { name: 'English' })).toBeInTheDocument();

    const themeGroup = screen.getByRole('radiogroup', { name: 'Apariencia' });
    expect(within(themeGroup).getByRole('radio', { name: 'Claro' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(within(themeGroup).getByRole('radio', { name: 'Oscuro OLED' })).toBeInTheDocument();
    expect(within(themeGroup).getByRole('radio', { name: 'Sistema' })).toBeInTheDocument();
  });

  it('auto-saves Morning Digest toggle immediately on change and rolls back with error alert on failure', async () => {
    let currentPrefs: NotificationPreferences = { ...SAMPLE_PREFS };
    let patchCalls = 0;
    let shouldFailNextPatch = false;
    const capturedPatches: Array<Record<string, unknown>> = [];

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/credits/ledger')) {
        return jsonResponse({ items: [], nextCursor: null, hasMore: false });
      }
      if (url.includes('/v1/calendar/connections')) {
        return jsonResponse({ connections: [], googleConfigured: true });
      }
      if (url.includes('/v1/notifications/push-subscriptions')) {
        return jsonResponse({ subscriptions: [] });
      }
      if (url.includes('/v1/notifications/preferences') && method === 'GET') {
        return jsonResponse(currentPrefs);
      }
      if (url.includes('/v1/notifications/preferences') && method === 'PATCH') {
        patchCalls += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        capturedPatches.push(body);
        if (shouldFailNextPatch) {
          return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Failed' } }, 500);
        }
        currentPrefs = {
          ...currentPrefs,
          morningDigestEmailEnabled:
            (body.morningDigestEmailEnabled as boolean | undefined) ??
            currentPrefs.morningDigestEmailEnabled,
        };
        return jsonResponse(currentPrefs);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=preferences',
      children: <SettingsView />,
    });

    const notifCard = await screen.findByTestId('settings-notifications-card');
    const digestToggle = await within(notifCard).findByRole('switch', {
      name: 'Resumen matutino',
    });
    expect(digestToggle).toHaveAttribute('aria-checked', 'false');

    // Wait for initial preferences fetch to settle
    await waitFor(() => {
      expect(within(notifCard).getByText('America/Mexico_City')).toBeInTheDocument();
    });

    // Toggling Morning Digest immediately persists without clicking Save and never marks Quiet Hours unsaved
    fireEvent.click(digestToggle);
    expect(digestToggle).toHaveAttribute('aria-checked', 'true');
    expect(within(notifCard).queryByText('Cambios sin guardar')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(patchCalls).toBe(1);
      expect(capturedPatches[0]).toEqual({ morningDigestEmailEnabled: true });
      expect(within(notifCard).getByTestId('morning-digest-notice')).toHaveTextContent(
        'Resumen matutino activado.',
      );
    });

    // Failure rolls back toggle to previous confirmed value and shows inline error alert
    shouldFailNextPatch = true;
    fireEvent.click(digestToggle);
    expect(digestToggle).toHaveAttribute('aria-checked', 'false');

    await waitFor(() => {
      expect(patchCalls).toBe(2);
      expect(digestToggle).toHaveAttribute('aria-checked', 'true');
      expect(within(notifCard).getByTestId('morning-digest-error')).toBeInTheDocument();
    });
  });

  it('persists morningDigestTime changes immediately and rolls back on failure', async () => {
    let currentPrefs: NotificationPreferences = { ...SAMPLE_PREFS, morningDigestTime: '08:00' };
    let shouldFailNext = false;
    const patches: Array<Record<string, unknown>> = [];

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/calendar/connections')) {
        return jsonResponse({ connections: [], googleConfigured: true });
      }
      if (url.includes('/v1/notifications/push-subscriptions')) {
        return jsonResponse({ subscriptions: [] });
      }
      if (url.includes('/v1/notifications/preferences') && method === 'GET') {
        return jsonResponse(currentPrefs);
      }
      if (url.includes('/v1/notifications/preferences') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        patches.push(body);
        if (shouldFailNext) {
          return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Boom' } }, 500);
        }
        currentPrefs = {
          ...currentPrefs,
          morningDigestTime:
            (body.morningDigestTime as string | null | undefined) ?? currentPrefs.morningDigestTime,
        };
        return jsonResponse(currentPrefs);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=preferences',
      children: <SettingsView />,
    });

    const notifCard = await screen.findByTestId('settings-notifications-card');
    const timeInput = (await within(notifCard).findByLabelText(
      'Hora del resumen',
    )) as HTMLInputElement;

    await waitFor(() => {
      expect(timeInput.value).toBe('08:00');
    });

    fireEvent.change(timeInput, { target: { value: '07:30' } });

    await waitFor(() => {
      expect(patches[0]).toEqual({ morningDigestTime: '07:30' });
      expect(within(notifCard).getByTestId('morning-digest-notice')).toHaveTextContent(
        'Hora del resumen guardada.',
      );
      expect(timeInput.value).toBe('07:30');
    });
    expect(within(notifCard).queryByText('Cambios sin guardar')).not.toBeInTheDocument();

    shouldFailNext = true;
    fireEvent.change(timeInput, { target: { value: '09:15' } });

    await waitFor(() => {
      expect(patches[1]).toEqual({ morningDigestTime: '09:15' });
      expect(timeInput.value).toBe('07:30');
      expect(within(notifCard).getByTestId('morning-digest-error')).toBeInTheDocument();
    });
  });

  it('hydrates and syncs defaultAiEnabled, autoAcceptAi, locale, and theme with server preferences', async () => {
    const serverPrefs: NotificationPreferences = {
      ...SAMPLE_PREFS,
      locale: 'en',
      theme: 'dark',
      defaultAiEnabled: false,
      autoAcceptAi: false,
    };
    const patches: Array<Record<string, unknown>> = [];

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/calendar/connections')) {
        return jsonResponse({ connections: [], googleConfigured: true });
      }
      if (url.includes('/v1/notifications/push-subscriptions')) {
        return jsonResponse({ subscriptions: [] });
      }
      if (url.includes('/v1/notifications/preferences') && method === 'GET') {
        return jsonResponse(serverPrefs);
      }
      if (url.includes('/v1/notifications/preferences') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        patches.push(body);
        return jsonResponse({ ...serverPrefs, ...body });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=preferences',
      children: <SettingsView />,
    });

    // Server preferences hydrate locale -> en, theme -> dark, defaultAiEnabled -> false, autoAcceptAi -> review
    const defaultAiToggle = await screen.findByRole('switch', { name: 'Plan with AI by default' });
    await waitFor(() => {
      expect(defaultAiToggle).toHaveAttribute('aria-checked', 'false');
      expect(document.documentElement.dataset.theme).toBe('dark');
      const syncGroup = screen.getByRole('radiogroup', { name: 'AI sync mode' });
      expect(within(syncGroup).getByRole('radio', { name: 'Review' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
    });

    // Updating each preference persists locally and fires PATCH /v1/notifications/preferences
    fireEvent.click(defaultAiToggle);
    const syncGroup = screen.getByRole('radiogroup', { name: 'AI sync mode' });
    fireEvent.click(within(syncGroup).getByRole('radio', { name: 'Automatic' }));
    const themeGroup = screen.getByRole('radiogroup', { name: 'Appearance' });
    fireEvent.click(within(themeGroup).getByRole('radio', { name: 'Light' }));
    const langGroup = screen.getByRole('radiogroup', { name: 'Language' });
    fireEvent.click(within(langGroup).getByRole('radio', { name: 'Español' }));

    await waitFor(() => {
      expect(patches).toEqual(
        expect.arrayContaining([
          { defaultAiEnabled: true },
          { autoAcceptAi: true },
          { theme: 'light' },
          { locale: 'es' },
        ]),
      );
    });
  });

  it('shows a calm 2-step monochrome iOS Safari PWA guide when Web Push is unsupported on non-standalone iOS', async () => {
    const originalUserAgent = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
    });

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/calendar/connections')) {
        return jsonResponse({ connections: [], googleConfigured: true });
      }
      if (url.includes('/v1/notifications/push-subscriptions')) {
        return jsonResponse({ subscriptions: [] });
      }
      if (url.includes('/v1/notifications/preferences')) {
        return jsonResponse(SAMPLE_PREFS);
      }
      return jsonResponse({ ok: true });
    };

    try {
      renderWithProviders({
        fetchImpl,
        initialUrl: '/settings?tab=preferences',
        children: <SettingsView />,
      });

      const guide = await screen.findByTestId('ios-pwa-push-guide');
      expect(guide).toHaveTextContent(
        'Toca Compartir → Añadir a pantalla de inicio para activar notificaciones',
      );
      expect(
        screen.queryByText('Este navegador no admite avisos Web Push.'),
      ).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value: originalUserAgent,
      });
    }
  });

  it('lists writable Google calendars and updates the target calendar connection (PRD RF-14)', async () => {
    let activeConnection: CalendarConnectionSummary = { ...SAMPLE_GOOGLE_CONNECTION };
    let listCalendarsCalls = 0;
    let listConnectionsCalls = 0;
    let updateBody: Record<string, unknown> | null = null;

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (
        url.includes(`/v1/calendar/connections/${activeConnection.id}/calendars`) &&
        method === 'GET'
      ) {
        listCalendarsCalls += 1;
        return jsonResponse({
          calendars: [
            {
              id: 'primary',
              summary: 'Calendario principal',
              primary: true,
              accessRole: 'owner',
            },
            {
              id: 'work@group.calendar.google.com',
              summary: 'Trabajo y foco',
              primary: false,
              accessRole: 'writer',
            },
            {
              id: 'holidays@group.v.calendar.google.com',
              summary: 'Festivos solo lectura',
              primary: false,
              accessRole: 'reader',
            },
          ],
        });
      }
      if (url.endsWith(`/v1/calendar/connections/${activeConnection.id}`) && method === 'PATCH') {
        updateBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        activeConnection = {
          ...activeConnection,
          externalCalendarId: String(updateBody.externalCalendarId),
          calendarName: String(updateBody.calendarName),
        };
        return jsonResponse(activeConnection);
      }
      if (url.includes('/v1/calendar/connections') && method === 'GET') {
        listConnectionsCalls += 1;
        return jsonResponse({ connections: [activeConnection], googleConfigured: true });
      }
      if (url.includes('/v1/notifications/preferences')) {
        return jsonResponse(SAMPLE_PREFS);
      }
      if (url.includes('/v1/notifications/push-subscriptions')) {
        return jsonResponse({ subscriptions: [] });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=preferences',
      children: <SettingsView />,
    });

    const calendarSelect = (await screen.findByLabelText(
      'Calendario de destino',
    )) as HTMLSelectElement;

    expect(listCalendarsCalls).toBe(1);
    const optionTexts = Array.from(calendarSelect.options).map((opt) => opt.textContent);
    expect(optionTexts).toEqual(['Calendario principal (Principal)', 'Trabajo y foco']);
    expect(optionTexts).not.toContain('Festivos solo lectura');

    const beforeRefreshCalls = listConnectionsCalls;
    fireEvent.change(calendarSelect, {
      target: { value: 'work@group.calendar.google.com' },
    });

    await waitFor(() => {
      expect(updateBody).toEqual({
        externalCalendarId: 'work@group.calendar.google.com',
        calendarName: 'Trabajo y foco',
      });
      expect(screen.getByText('Calendario actualizado correctamente.')).toBeInTheDocument();
      expect(listConnectionsCalls).toBeGreaterThan(beforeRefreshCalls);
    });
  });

  it('exports authenticated account data as a structured UTF-8 Markdown bundle with deferred 1000ms ObjectURL revoke (PRD RF-22)', async () => {
    const richBundle: AccountExportBundle = {
      ...SAMPLE_EXPORT_BUNDLE,
      notes: [
        {
          id: 'note-md-1',
          userId: SAMPLE_USER.id,
          title: 'Plan semanal de producto',
          body: 'Revisar arquitectura y métricas de latencia.',
          transcript: 'Recordar confirmar la reunión con diseño el jueves.',
          summary: null,
          captureType: 'voice',
          aiEnabled: true,
          aiStatus: 'ready',
          aiErrorCode: null,
          conflictCopyBody: null,
          pinned: true,
          archived: false,
          tagSlugs: ['producto', 'arquitectura'],
          version: 1,
          syncSeq: 1,
          createdAt: '2026-12-06T09:00:00.000Z',
          updatedAt: '2026-12-07T14:00:00.000Z',
          deletedAt: null,
        },
      ],
      tasks: [
        {
          id: 'task-md-1',
          userId: SAMPLE_USER.id,
          title: 'Publicar versión beta',
          description: 'Verificar bundle sin Radix en Settings.',
          status: 'todo',
          priority: 'high',
          dueAt: '2026-12-10T18:00:00.000Z',
          scheduledStartAt: null,
          scheduledEndAt: null,
          estimatedMinutes: 45,
          sourceNoteId: 'note-md-1',
          sourceQuote: null,
          embeddedNote: null,
          sortOrder: 0,
          completedAt: null,
          subtasks: [
            {
              id: 'sub-1',
              taskId: 'task-md-1',
              userId: SAMPLE_USER.id,
              title: 'Ejecutar pruebas unitarias',
              completed: true,
              sortOrder: 0,
              version: 1,
              syncSeq: 1,
              createdAt: '2026-12-07T10:00:00.000Z',
              updatedAt: '2026-12-07T10:00:00.000Z',
              deletedAt: null,
            },
            {
              id: 'sub-2',
              taskId: 'task-md-1',
              userId: SAMPLE_USER.id,
              title: 'Revisar changelog',
              completed: false,
              sortOrder: 1,
              version: 1,
              syncSeq: 2,
              createdAt: '2026-12-07T10:00:00.000Z',
              updatedAt: '2026-12-07T10:00:00.000Z',
              deletedAt: null,
            },
          ],
          version: 1,
          syncSeq: 1,
          createdAt: '2026-12-07T09:00:00.000Z',
          updatedAt: '2026-12-07T09:30:00.000Z',
          deletedAt: null,
        },
        {
          id: 'task-md-2',
          userId: SAMPLE_USER.id,
          title: 'Configurar dominio',
          description: null,
          status: 'done',
          priority: 'low',
          dueAt: null,
          scheduledStartAt: null,
          scheduledEndAt: null,
          estimatedMinutes: null,
          sourceNoteId: null,
          sourceQuote: null,
          embeddedNote: null,
          sortOrder: 1,
          completedAt: '2026-12-07T12:00:00.000Z',
          subtasks: [],
          version: 1,
          syncSeq: 2,
          createdAt: '2026-12-06T09:00:00.000Z',
          updatedAt: '2026-12-07T12:00:00.000Z',
          deletedAt: null,
        },
      ],
      calendarEvents: [
        {
          id: 'evt-md-1',
          userId: SAMPLE_USER.id,
          title: 'Revisión de diseño',
          description: 'Repasar tokens de sombra y motion.',
          startAt: '2026-12-11T16:00:00.000Z',
          endAt: '2026-12-11T17:00:00.000Z',
          allDay: false,
          timezone: 'America/Mexico_City',
          location: 'Sala norte',
          status: 'confirmed',
          syncStatus: 'local_only',
          providerId: null,
          externalCalendarId: null,
          externalEventId: null,
          externalEtag: null,
          recurrenceRule: 'FREQ=WEEKLY;BYDAY=TH',
          sourceNoteId: 'note-md-1',
          sourceQuote: null,
          reminderMinutesBefore: 15,
          version: 1,
          syncSeq: 1,
          createdAt: '2026-12-07T10:00:00.000Z',
          updatedAt: '2026-12-07T10:00:00.000Z',
          deletedAt: null,
        },
      ],
      inMindItems: [
        {
          id: 'inmind-md-1',
          userId: SAMPLE_USER.id,
          title: 'Planear escapada a la montaña',
          context: 'Buscar cabaña para febrero',
          status: 'active',
          nudgeIntervalDays: 5,
          nextNudgeAt: '2026-12-12T10:00:00.000Z',
          nudgeCount: 1,
          ignoredNudgeCount: 0,
          sourceNoteId: null,
          sourceQuote: null,
          version: 1,
          syncSeq: 1,
          createdAt: '2026-12-07T08:00:00.000Z',
          updatedAt: '2026-12-07T08:00:00.000Z',
          deletedAt: null,
        },
      ],
    };

    let capturedBlob: Blob | null = null;
    const createObjectUrlSpy = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return 'blob:cedar-markdown-export-url';
    });
    const revokeObjectUrlSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectUrlSpy,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectUrlSpy,
    });

    const clickedDownloads: string[] = [];
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedDownloads.push(this.download);
      });

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/account/export') && method === 'GET') {
        return jsonResponse(richBundle);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings',
      children: <SettingsView />,
    });

    const privacyCard = await screen.findByTestId('settings-account-privacy-card');
    const mdButton = within(privacyCard).getByTestId('settings-export-markdown');
    expect(mdButton).toHaveTextContent('Exportar Markdown (.md)');

    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    fireEvent.click(mdButton);

    await waitFor(
      () => {
        expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
        expect(clickedDownloads).toHaveLength(1);
        expect(clickedDownloads[0]).toMatch(/^cedar-export-\d{4}-\d{2}-\d{2}\.md$/);
        expect(
          within(privacyCard).getByText('Copia de tus datos descargada en formato Markdown.'),
        ).toBeInTheDocument();
      },
      { timeout: 2_500 },
    );

    expect(capturedBlob).not.toBeNull();
    expect((capturedBlob as Blob | null)?.type).toBe('text/markdown;charset=utf-8');
    const markdownText = await readBlobText(capturedBlob as unknown as Blob);

    expect(markdownText).toContain('# Cedar Workspace — Export');
    expect(markdownText).toContain('America/Mexico_City');
    expect(markdownText).toContain('## Notas');
    expect(markdownText).toContain('### Plan semanal de producto');
    expect(markdownText).toContain('#producto #arquitectura');
    expect(markdownText).toContain('Revisar arquitectura y métricas de latencia.');
    expect(markdownText).toContain('#### Transcripción de voz');
    expect(markdownText).toContain('Recordar confirmar la reunión con diseño el jueves.');
    expect(markdownText).toContain('## Tareas');
    expect(markdownText).toContain('- [ ] Publicar versión beta');
    expect(markdownText).toContain('Prioridad: Alta');
    expect(markdownText).toContain('2026-12-10T18:00:00.000Z');
    expect(markdownText).toContain('  - [x] Ejecutar pruebas unitarias');
    expect(markdownText).toContain('  - [ ] Revisar changelog');
    expect(markdownText).toContain('- [x] Configurar dominio');
    expect(markdownText).toContain('## Eventos');
    expect(markdownText).toContain('- **Revisión de diseño**');
    expect(markdownText).toContain('Ubicación: Sala norte');
    expect(markdownText).toContain('Recurrencia: FREQ=WEEKLY;BYDAY=TH');
    expect(markdownText).toContain('Notas: Repasar tokens de sombra y motion.');
    expect(markdownText).toContain('## En mente');
    expect(markdownText).toContain('- **Planear escapada a la montaña** (Activo)');
    expect(markdownText).toContain('Buscar cabaña para febrero');

    const deferredRevokeCall = setTimeoutSpy.mock.calls.find((call) => call[1] === 1_000);
    expect(deferredRevokeCall).toBeDefined();
    (deferredRevokeCall?.[0] as (() => void) | undefined)?.();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:cedar-markdown-export-url');

    setTimeoutSpy.mockRestore();
    anchorClickSpy.mockRestore();
  });

  it('exports local workspace data cleanly as Markdown in guest mode without calling the API', async () => {
    window.localStorage.setItem(
      'cedar-workspace-tasks-v1:local',
      JSON.stringify([
        {
          id: 'local-task-1',
          noteId: null,
          title: 'Comprar café en grano',
          description: 'Tueste medio',
          status: 'pending',
          priority: 'medium',
          dueLabel: 'Mañana',
          dueTime: '09:00',
          subtasks: [{ id: 'local-sub-1', title: 'Revisar molino', completed: true }],
          createdAt: '2026-12-07T08:00:00.000Z',
          updatedAt: '2026-12-07T08:00:00.000Z',
        },
      ]),
    );
    window.localStorage.setItem(
      'cedar-workspace-events-v1:local',
      JSON.stringify([
        {
          id: 'local-evt-1',
          title: 'Dentista',
          dateIso: '2026-12-12',
          startHour: 11,
          startMinute: 30,
          durationMinutes: 45,
          location: 'Clínica central',
          notes: 'Llegar 10 minutos antes',
          createdAt: '2026-12-07T08:00:00.000Z',
          updatedAt: '2026-12-07T08:00:00.000Z',
        },
      ]),
    );
    window.localStorage.setItem(
      'cedar-workspace-inmind-v1:local',
      JSON.stringify([
        {
          id: 'local-inmind-1',
          title: 'Leer libro de arquitectura',
          context: 'Edición revisada',
          status: 'snoozed',
          nudgeIntervalDays: 3,
          nextNudgeAt: null,
          nudgeCount: 0,
          ignoredNudgeCount: 0,
          sourceNoteId: null,
          sourceQuote: null,
          createdAt: '2026-12-07T08:00:00.000Z',
          updatedAt: '2026-12-07T08:00:00.000Z',
        },
      ]),
    );

    let capturedBlob: Blob | null = null;
    let exportEndpointCalled = false;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn((blob: Blob) => {
        capturedBlob = blob;
        return 'blob:cedar-guest-md-url';
      }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      if (url.includes('/v1/account/export')) {
        exportEndpointCalled = true;
      }
      return jsonResponse({ ok: true });
    };

    const { syncEngine } = renderWithProviders({
      fetchImpl,
      initialUrl: '/settings',
      children: <SettingsView />,
    });

    await syncEngine.saveNoteLocal({
      id: 'local-note-1',
      title: 'Idea local offline',
      body: 'Apunte rápido sin cuenta.',
      tagSlugs: ['personal'],
    });

    const mdButton = await screen.findByTestId('settings-export-markdown');
    fireEvent.click(mdButton);

    await waitFor(() => {
      expect(capturedBlob).not.toBeNull();
    });

    expect(exportEndpointCalled).toBe(false);
    const markdownText = await readBlobText(capturedBlob as unknown as Blob);
    expect(markdownText).toContain('# Cedar Workspace — Export');
    expect(markdownText).toContain('### Idea local offline');
    expect(markdownText).toContain('#personal');
    expect(markdownText).toContain('- [ ] Comprar café en grano');
    expect(markdownText).toContain('  - [x] Revisar molino');
    expect(markdownText).toContain('- **Dentista** — 2026-12-12 11:30–12:15');
    expect(markdownText).toContain('- **Leer libro de arquitectura** (Pospuesto)');

    anchorClickSpy.mockRestore();
  });

  it('shows PWA install CTA when beforeinstallprompt fires, invokes promptInstall, and reflects dismissed/accepted states', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=preferences',
      children: <SettingsView />,
    });

    const notifCard = await screen.findByTestId('settings-notifications-card');
    expect(within(notifCard).queryByTestId('settings-pwa-install-row')).not.toBeInTheDocument();
    expect(within(notifCard).queryByTestId('settings-pwa-installed-badge')).not.toBeInTheDocument();

    // 1. Fire beforeinstallprompt -> dismissed flow
    const dismissedPromptSpy = vi.fn(async () => undefined);
    const dismissedEvent = new Event('beforeinstallprompt', {
      cancelable: true,
    }) as BeforeInstallPromptEvent;
    Object.defineProperty(dismissedEvent, 'prompt', { value: dismissedPromptSpy });
    Object.defineProperty(dismissedEvent, 'userChoice', {
      value: Promise.resolve({ outcome: 'dismissed' as const, platform: 'web' }),
    });

    act(() => {
      window.dispatchEvent(dismissedEvent);
    });

    const installRow = await within(notifCard).findByTestId('settings-pwa-install-row');
    expect(installRow).toHaveTextContent('Instalar aplicación');
    expect(installRow).toHaveTextContent('Acceso rápido offline desde tu pantalla de inicio');

    fireEvent.click(within(installRow).getByTestId('settings-pwa-install-btn'));

    await waitFor(() => {
      expect(dismissedPromptSpy).toHaveBeenCalledTimes(1);
      expect(within(notifCard).getByTestId('settings-pwa-install-feedback')).toHaveTextContent(
        'Instalación cancelada',
      );
      expect(within(notifCard).queryByTestId('settings-pwa-install-row')).not.toBeInTheDocument();
    });

    // 2. Fire second beforeinstallprompt -> accepted flow + installed badge
    const acceptedPromptSpy = vi.fn(async () => undefined);
    const acceptedEvent = new Event('beforeinstallprompt', {
      cancelable: true,
    }) as BeforeInstallPromptEvent;
    Object.defineProperty(acceptedEvent, 'prompt', { value: acceptedPromptSpy });
    Object.defineProperty(acceptedEvent, 'userChoice', {
      value: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
    });

    act(() => {
      window.dispatchEvent(acceptedEvent);
    });

    const secondInstallBtn = await within(notifCard).findByTestId('settings-pwa-install-btn');
    fireEvent.click(secondInstallBtn);

    await waitFor(() => {
      expect(acceptedPromptSpy).toHaveBeenCalledTimes(1);
      expect(within(notifCard).getByTestId('settings-pwa-installed-badge')).toHaveTextContent(
        'App instalada',
      );
      expect(within(notifCard).getByTestId('settings-pwa-install-feedback')).toHaveTextContent(
        'Aplicación instalada en este dispositivo.',
      );
    });
  });

  it('hydrates AppearancePopover and TimePickerPopover lazily on click in SettingsPreferencesTab', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/calendar/connections')) {
        return jsonResponse({ connections: [], googleConfigured: true });
      }
      if (url.includes('/v1/notifications/push-subscriptions')) {
        return jsonResponse({ subscriptions: [] });
      }
      if (url.includes('/v1/notifications/preferences')) {
        return jsonResponse(SAMPLE_PREFS);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/settings?tab=preferences',
      children: <SettingsView />,
    });

    // Initially neither popover dialog nor clock dial is mounted in the DOM
    const appearanceBtn = await screen.findByRole('button', { name: 'Personalizar apariencia' });
    expect(appearanceBtn).toHaveAttribute('aria-haspopup', 'dialog');
    expect(appearanceBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('dialog', { name: 'Apariencia' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('time-clock-dial')).not.toBeInTheDocument();

    // Pointer enter prewarms and click hydrates + opens AppearancePopover immediately
    fireEvent.pointerEnter(appearanceBtn);
    fireEvent.click(appearanceBtn);
    expect(await screen.findByRole('button', { name: 'Amplio' })).toBeInTheDocument();
    expect(appearanceBtn).toHaveAttribute('aria-expanded', 'true');

    // Close AppearancePopover before hydrating TimePickerPopover
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar apariencia' }));
    await waitFor(() => {
      expect(appearanceBtn).toHaveAttribute('aria-expanded', 'false');
    });

    // Quiet Hours trigger starts as a plain button and hydrates TimePickerPopover immediately on click
    const notifCard = screen.getByTestId('settings-notifications-card');
    const startTrigger = within(notifCard).getByLabelText(/Inicio/);
    expect(startTrigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(startTrigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.focus(startTrigger);
    fireEvent.click(startTrigger);

    const dial = await screen.findByTestId('time-clock-dial');
    expect(dial).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Hora' })).toHaveAttribute('aria-valuenow', '22');
  });
});

describe('CalendarWorkspace Google Calendar sync control & needs_reauth banner', () => {
  beforeEach(() => {
    window.localStorage.clear();
    installMatchMediaMock();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('shows quiet sync button for active Google connection, triggers syncConnection, and reloads events', async () => {
    let syncCalls = 0;
    let eventListCalls = 0;

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/calendar/connections') && method === 'GET') {
        return jsonResponse({ connections: [SAMPLE_GOOGLE_CONNECTION], googleConfigured: true });
      }
      if (
        url.includes(`/v1/calendar/connections/${SAMPLE_GOOGLE_CONNECTION.id}/sync`) &&
        method === 'POST'
      ) {
        syncCalls += 1;
        return jsonResponse({
          connectionId: SAMPLE_GOOGLE_CONNECTION.id,
          syncedEvents: 1,
          deletedEvents: 0,
          lastSyncedAt: '2026-12-09T16:40:00.000Z',
          status: 'active',
        });
      }
      if (url.includes('/v1/calendar/events') && method === 'GET') {
        eventListCalls += 1;
        const syncedEventStart = new Date(2026, 11, 9, 13, 0, 0).toISOString();
        const syncedEventEnd = new Date(2026, 11, 9, 14, 0, 0).toISOString();
        return jsonResponse({
          events:
            syncCalls > 0
              ? [
                  {
                    id: 'evt-google-synced-1',
                    userId: SAMPLE_USER.id,
                    title: 'Sincronizada desde Google',
                    description: null,
                    startAt: syncedEventStart,
                    endAt: syncedEventEnd,
                    allDay: false,
                    timezone: 'UTC',
                    location: 'Sala virtual',
                    status: 'confirmed',
                    syncStatus: 'synced',
                    providerId: 'google',
                    externalCalendarId: 'primary',
                    externalEventId: 'g-evt-1',
                    externalEtag: 'etag-1',
                    recurrenceRule: null,
                    sourceNoteId: null,
                    sourceQuote: null,
                    reminderMinutesBefore: 15,
                    version: 1,
                    syncSeq: 1,
                    createdAt: '2026-12-09T10:00:00.000Z',
                    updatedAt: '2026-12-09T10:00:00.000Z',
                    deletedAt: null,
                  },
                ]
              : [],
          nextCursor: null,
          hasMore: false,
        });
      }
      if (url.includes('/v1/tasks')) {
        return jsonResponse({ tasks: [], nextCursor: null, hasMore: false });
      }
      if (url.includes('/v1/sync/pull')) {
        return jsonResponse({
          cursor: 0,
          nextCursor: 0,
          hasMore: false,
          serverTime: '2026-12-09T16:30:00.000Z',
          changes: [],
        });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/calendar',
      children: <CalendarWorkspace now={FIXED_CALENDAR_NOW} />,
    });

    const syncButton = await screen.findByRole('button', {
      name: 'Sincronizar Google Calendar',
    });
    expect(screen.queryByTestId('calendar-reauth-banner')).not.toBeInTheDocument();

    const beforeEventCalls = eventListCalls;
    fireEvent.click(syncButton);

    await waitFor(() => {
      expect(syncCalls).toBe(1);
      expect(eventListCalls).toBeGreaterThan(beforeEventCalls);
      expect(screen.getByRole('button', { name: /Sincronizada desde Google/ })).toBeInTheDocument();
    });
  });

  it('shows compact needs_reauth inline banner above the grid and navigates to /settings?tab=preferences on Reconectar', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(authSessionPayload(true));
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/calendar/connections')) {
        return jsonResponse({
          connections: [{ ...SAMPLE_GOOGLE_CONNECTION, status: 'needs_reauth' }],
          googleConfigured: true,
        });
      }
      if (url.includes('/v1/calendar/events')) {
        return jsonResponse({ events: [], nextCursor: null, hasMore: false });
      }
      if (url.includes('/v1/tasks')) {
        return jsonResponse({ tasks: [], nextCursor: null, hasMore: false });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/calendar',
      children: <CalendarWorkspace now={FIXED_CALENDAR_NOW} />,
    });

    const banner = await screen.findByTestId('calendar-reauth-banner');
    expect(banner).toHaveTextContent('Tu conexión con Google Calendar venció');
    expect(screen.queryByTestId('calendar-google-sync-btn')).not.toBeInTheDocument();

    fireEvent.click(within(banner).getByRole('button', { name: 'Reconectar' }));

    await waitFor(() => {
      expect(screen.getByTestId('current-route')).toHaveTextContent('/settings');
      expect(screen.getByTestId('current-search')).toHaveTextContent('?tab=preferences');
    });
  });

  it('keeps calendar header completely clean in guest mode with zero Google Calendar controls', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/calendar',
      children: <CalendarWorkspace now={FIXED_CALENDAR_NOW} />,
    });

    expect(await screen.findByTestId('calendar-route')).toBeInTheDocument();
    expect(screen.queryByTestId('calendar-google-sync-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('calendar-reauth-banner')).not.toBeInTheDocument();
  });
});
