import {
  type ApiErrorResponse,
  type CalendarConnectionSummary,
  CalendarConnectionSummarySchema,
  CalendarEventSchema,
  ExternalCalendarListItemSchema,
} from '@cedar/domain';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppContextEnv, AppEnv } from '../src/env';
import {
  CalendarCryptoError,
  CalendarProviderApiError,
  type FetchLike,
  GOOGLE_CALENDAR_SCOPES,
  OAUTH_STATE_TTL_MS,
  buildGoogleEventBody,
  createGoogleCalendarAdapter,
  decryptSecretToken,
  encryptSecretToken,
  hashChannelToken,
  listCalendars,
  signOAuthState,
  verifyChannelTokenHash,
  verifyOAuthState,
} from '../src/integrations/calendar';
import {
  type DisconnectConnectionResult,
  type ListCalendarConnectionsResult,
  type ListConnectionCalendarsResult,
  type StartGoogleConnectResult,
  type SyncConnectionResult,
  createCalendarConnectionRoutes,
  createCalendarConnectionsService,
  createCalendarService,
  createGoogleCalendarPublicRoutes,
  sanitizeReturnUrl,
} from '../src/modules/calendar';

const TEST_TOKEN_KEY = 'cedar-test-token-encryption-key-32-bytes-minimum';
const TEST_AUTH_SECRET = 'cedar-test-auth-secret-32-bytes-minimum';
const TEST_GOOGLE_CLIENT_ID = 'cedar-test-google-client-id.apps.googleusercontent.test';
const TEST_GOOGLE_CLIENT_SECRET = 'cedar-test-google-client-secret';

interface RecordedFetchCall {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
}

type MockFetchHandler = (call: RecordedFetchCall) => Response | Promise<Response>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function seedUser(d1: TestD1Database, id: string, email: string): Promise<void> {
  const nowMs = Date.now();
  await d1
    .prepare(
      `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, `User ${id}`, email, true, nowMs, nowMs)
    .run();
}

interface TestHarness {
  d1: TestD1Database;
  env: AppEnv;
  app: Hono<AppContextEnv>;
  calls: RecordedFetchCall[];
  setFetchHandler: (handler: MockFetchHandler) => void;
  setNow: (date: Date) => void;
  advanceMs: (ms: number) => void;
  getNow: () => Date;
  request: (path: string, init?: RequestInit & { userId?: string }) => Promise<Response>;
  createService: () => ReturnType<typeof createCalendarConnectionsService>;
}

function createHarness(openDbs: TestD1Database[], envOverrides: Partial<AppEnv> = {}): TestHarness {
  const d1 = createTestD1();
  openDbs.push(d1);

  let currentNow = new Date('2026-12-07T12:00:00.000Z');
  const getNow = () => new Date(currentNow.getTime());

  const calls: RecordedFetchCall[] = [];
  let fetchHandler: MockFetchHandler = () => jsonResponse({ error: 'unexpected_mock_fetch' }, 500);

  const mockFetch: FetchLike = async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : null;
    const call: RecordedFetchCall = { url, method, headers, body };
    calls.push(call);
    return fetchHandler(call);
  };

  const app = new Hono<AppContextEnv>();
  app.use('*', async (c, next) => {
    c.set('requestId', 'req-test-gcal-1');
    const authUser = c.req.header('x-test-user-id');
    if (authUser) {
      c.set('userId', authUser);
    }
    await next();
  });

  app.route(
    '/v1/calendar/connections',
    createCalendarConnectionRoutes({
      now: getNow,
      fetch: mockFetch,
    }),
  );
  app.route(
    '/api/calendar',
    createGoogleCalendarPublicRoutes({
      now: getNow,
      fetch: mockFetch,
    }),
  );

  const env = {
    DB: d1,
    API_URL: 'https://api.cedar.local',
    WEB_URL: 'https://app.cedar.local',
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
    TOKEN_ENCRYPTION_KEY: TEST_TOKEN_KEY,
    GOOGLE_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: TEST_GOOGLE_CLIENT_SECRET,
    ...envOverrides,
  } as unknown as AppEnv;

  return {
    d1,
    env,
    app,
    calls,
    setFetchHandler(handler: MockFetchHandler) {
      fetchHandler = handler;
    },
    setNow(date: Date) {
      currentNow = new Date(date.getTime());
    },
    advanceMs(ms: number) {
      currentNow = new Date(currentNow.getTime() + ms);
    },
    getNow,
    async request(path: string, init?: RequestInit & { userId?: string }): Promise<Response> {
      const headers = new Headers(init?.headers);
      if (init?.userId) {
        headers.set('x-test-user-id', init.userId);
      }
      const url =
        path.startsWith('http://') || path.startsWith('https://')
          ? path
          : `https://api.cedar.local${path}`;
      const req = new Request(url, {
        ...init,
        headers,
      });
      return app.fetch(req, env);
    },
    createService() {
      return createCalendarConnectionsService({
        d1,
        env,
        fetch: mockFetch,
        now: getNow,
      });
    },
  };
}

describe('Google Calendar crypto primitives', () => {
  it('round-trips AES-256-GCM secret tokens with random IVs and rejects tampered payloads', async () => {
    const plaintext = 'ya29.test-access-token-sample-value';
    const cipher1 = await encryptSecretToken(plaintext, TEST_TOKEN_KEY);
    const cipher2 = await encryptSecretToken(plaintext, TEST_TOKEN_KEY);

    expect(cipher1).toMatch(/^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(cipher2).toMatch(/^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    // Random 12-byte IV guarantees distinct ciphertexts
    expect(cipher1).not.toBe(cipher2);
    expect(cipher1).not.toContain(plaintext);

    expect(await decryptSecretToken(cipher1, TEST_TOKEN_KEY)).toBe(plaintext);
    expect(await decryptSecretToken(cipher2, TEST_TOKEN_KEY)).toBe(plaintext);

    // Wrong key fails authentication
    await expect(decryptSecretToken(cipher1, 'different-key-material')).rejects.toBeInstanceOf(
      CalendarCryptoError,
    );

    // Tampered ciphertext fails AES-GCM authentication tag check
    const [ver, ivPart, ctPart] = cipher1.split(':');
    const tamperedChar = ctPart?.[0] === 'A' ? 'B' : 'A';
    const tamperedCiphertext = `${ver}:${ivPart}:${tamperedChar}${ctPart?.slice(1) ?? ''}`;
    await expect(decryptSecretToken(tamperedCiphertext, TEST_TOKEN_KEY)).rejects.toBeInstanceOf(
      CalendarCryptoError,
    );

    // Tampered IV fails authentication
    const tamperedIvChar = ivPart?.[0] === 'A' ? 'B' : 'A';
    const tamperedIv = `${ver}:${tamperedIvChar}${ivPart?.slice(1) ?? ''}:${ctPart}`;
    await expect(decryptSecretToken(tamperedIv, TEST_TOKEN_KEY)).rejects.toBeInstanceOf(
      CalendarCryptoError,
    );

    // Unsupported version prefix or malformed segments fail
    await expect(
      decryptSecretToken(`v2:${ivPart}:${ctPart}`, TEST_TOKEN_KEY),
    ).rejects.toBeInstanceOf(CalendarCryptoError);
    await expect(decryptSecretToken('malformed-token', TEST_TOKEN_KEY)).rejects.toBeInstanceOf(
      CalendarCryptoError,
    );
  });

  it('verifies HMAC-SHA256 OAuth state, enforces 10-minute expiry, and rejects tampering', async () => {
    const baseMs = Date.parse('2026-12-07T12:00:00.000Z');
    const state = await signOAuthState(
      {
        userId: 'user-alpha',
        returnUrl: '/calendar?view=week',
        nowMs: baseMs,
      },
      TEST_TOKEN_KEY,
    );

    // Valid before expiry
    const ok = await verifyOAuthState(state, TEST_TOKEN_KEY, baseMs + OAUTH_STATE_TTL_MS - 1);
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      expect(ok.payload.userId).toBe('user-alpha');
      expect(ok.payload.returnUrl).toBe('/calendar?view=week');
      expect(ok.payload.exp).toBe(baseMs + OAUTH_STATE_TTL_MS);
      expect(ok.payload.nonce.length).toBeGreaterThanOrEqual(16);
    }

    // Expired at exact exp boundary
    const atBoundary = await verifyOAuthState(state, TEST_TOKEN_KEY, baseMs + OAUTH_STATE_TTL_MS);
    expect(atBoundary).toEqual({ valid: false, reason: 'expired' });

    // Expired after TTL
    const afterTtl = await verifyOAuthState(
      state,
      TEST_TOKEN_KEY,
      baseMs + OAUTH_STATE_TTL_MS + 5_000,
    );
    expect(afterTtl).toEqual({ valid: false, reason: 'expired' });

    // Wrong secret rejected
    const wrongSecret = await verifyOAuthState(state, 'other-secret-key', baseMs + 1000);
    expect(wrongSecret).toEqual({ valid: false, reason: 'invalid_signature' });

    // Tampered payload rejected
    const [ver, payloadPart, sigPart] = state.split('.');
    const flipped = `${ver}.${payloadPart?.slice(0, -1) ?? ''}${payloadPart?.endsWith('A') ? 'B' : 'A'}.${sigPart}`;
    const tampered = await verifyOAuthState(flipped, TEST_TOKEN_KEY, baseMs + 1000);
    expect(tampered).toEqual({ valid: false, reason: 'invalid_signature' });
  });

  it('verifies webhook channel tokens via constant-time HMAC-SHA256 hash', async () => {
    const rawToken = 'channel-secret-token-value-123456';
    const hash = await hashChannelToken(rawToken, TEST_TOKEN_KEY);

    expect(hash).not.toBe(rawToken);
    expect(await verifyChannelTokenHash(rawToken, hash, TEST_TOKEN_KEY)).toBe(true);
    expect(await verifyChannelTokenHash('wrong-token', hash, TEST_TOKEN_KEY)).toBe(false);
    expect(await verifyChannelTokenHash(`${rawToken}x`, hash, TEST_TOKEN_KEY)).toBe(false);
    expect(await verifyChannelTokenHash(rawToken, hash, 'wrong-secret')).toBe(false);
    expect(await verifyChannelTokenHash('', hash, TEST_TOKEN_KEY)).toBe(false);
  });

  it('sanitizes returnUrl to prevent open redirects', () => {
    expect(sanitizeReturnUrl('/settings')).toBe('/settings');
    expect(sanitizeReturnUrl('/calendar?view=week')).toBe('/calendar?view=week');
    expect(sanitizeReturnUrl(undefined)).toBe('/settings');
    expect(sanitizeReturnUrl('')).toBe('/settings');
    expect(sanitizeReturnUrl('https://evil.example/phish')).toBe('/settings');
    expect(sanitizeReturnUrl('http://evil.example')).toBe('/settings');
    expect(sanitizeReturnUrl('//evil.example/steal')).toBe('/settings');
    expect(sanitizeReturnUrl('///evil.example')).toBe('/settings');
    expect(sanitizeReturnUrl('/\\evil.example')).toBe('/settings');
    expect(sanitizeReturnUrl('javascript:alert(1)')).toBe('/settings');
    expect(sanitizeReturnUrl('/settings\r\nLocation: https://evil.example')).toBe('/settings');
  });
});

describe('Google Calendar bidirectional adapter & connection management', () => {
  const openDbs: TestD1Database[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('rejects unauthenticated requests and reports unconfigured Google status cleanly', async () => {
    const hUnauth = createHarness(openDbs);
    const unauthEndpoints = [
      { method: 'GET', path: '/v1/calendar/connections' },
      { method: 'POST', path: '/v1/calendar/connections/google/connect' },
      { method: 'GET', path: '/v1/calendar/connections/conn-1/calendars' },
      { method: 'PATCH', path: '/v1/calendar/connections/conn-1' },
      { method: 'POST', path: '/v1/calendar/connections/conn-1/sync' },
      { method: 'DELETE', path: '/v1/calendar/connections/conn-1' },
    ] as const;

    for (const ep of unauthEndpoints) {
      const res = await hUnauth.request(ep.path, { method: ep.method });
      expect(res.status).toBe(401);
      const body = (await res.json()) as ApiErrorResponse;
      expect(body.error.code).toBe('UNAUTHORIZED');
    }

    const hUnconfigured = createHarness(openDbs, {
      GOOGLE_CLIENT_ID: undefined,
      GOOGLE_CLIENT_SECRET: undefined,
    });
    await seedUser(hUnconfigured.d1, 'user-1', 'alex@cedar.local');

    const listRes = await hUnconfigured.request('/v1/calendar/connections', {
      method: 'GET',
      userId: 'user-1',
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as ListCalendarConnectionsResult;
    expect(listBody).toEqual({ connections: [], googleConfigured: false });

    const connectRes = await hUnconfigured.request('/v1/calendar/connections/google/connect', {
      method: 'POST',
      userId: 'user-1',
    });
    expect(connectRes.status).toBe(503);
  });

  it('completes OAuth connect + callback, encrypts tokens at rest, prevents open redirect, and hides secrets in listConnections', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alex@cedar.local');

    // Attempt open redirect via returnUrl -> must be sanitized to /settings
    const evilConnectRes = await h.request('/v1/calendar/connections/google/connect', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ returnUrl: 'https://evil.example/takeover' }),
    });
    expect(evilConnectRes.status).toBe(200);
    const evilConnect = (await evilConnectRes.json()) as StartGoogleConnectResult;
    const verifiedEvilState = await verifyOAuthState(
      evilConnect.state,
      TEST_TOKEN_KEY,
      h.getNow().getTime(),
    );
    expect(verifiedEvilState.valid).toBe(true);
    if (verifiedEvilState.valid) {
      expect(verifiedEvilState.payload.returnUrl).toBe('/settings');
    }

    // Valid relative returnUrl
    const connectRes = await h.request('/v1/calendar/connections/google/connect', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ returnUrl: '/calendar?view=week' }),
    });
    expect(connectRes.status).toBe(200);
    const oauthNonceSetCookie = connectRes.headers.get('set-cookie') ?? '';
    expect(oauthNonceSetCookie).toContain('cedar_gcal_oauth_nonce=');
    expect(oauthNonceSetCookie).toMatch(/HttpOnly/i);
    expect(oauthNonceSetCookie).toMatch(/SameSite=Lax/i);
    const oauthNonceCookiePair = oauthNonceSetCookie.split(';')[0]?.trim() ?? '';
    const connectBody = (await connectRes.json()) as StartGoogleConnectResult;
    const authUrl = new URL(connectBody.url);
    expect(authUrl.origin).toBe('https://accounts.google.com');
    expect(authUrl.searchParams.get('client_id')).toBe(TEST_GOOGLE_CLIENT_ID);
    expect(authUrl.searchParams.get('redirect_uri')).toBe(
      'https://api.cedar.local/api/calendar/google/callback',
    );
    expect(authUrl.searchParams.get('scope')).toBe(GOOGLE_CALENDAR_SCOPES.join(' '));
    expect(authUrl.searchParams.get('access_type')).toBe('offline');
    expect(authUrl.searchParams.get('prompt')).toBe('consent');
    expect(authUrl.searchParams.get('include_granted_scopes')).toBe('true');
    expect(authUrl.searchParams.get('state')).toBe(connectBody.state);

    // Mock Google OAuth token exchange + calendarList + watch + initial events sync
    let registeredChannelToken = '';
    h.setFetchHandler((call) => {
      if (call.url === 'https://oauth2.googleapis.com/token') {
        return jsonResponse({
          access_token: 'g-access-initial-secret',
          refresh_token: 'g-refresh-initial-secret',
          expires_in: 3600,
          token_type: 'Bearer',
          scope: GOOGLE_CALENDAR_SCOPES.join(' '),
        });
      }
      if (call.url.endsWith('/users/me/calendarList')) {
        return jsonResponse({
          items: [
            {
              id: 'alex@cedar.local',
              summary: 'Alex Primary',
              primary: true,
              timeZone: 'America/Mexico_City',
            },
          ],
        });
      }
      if (call.url.includes('/events/watch')) {
        const parsed = JSON.parse(call.body ?? '{}') as { id: string; token: string };
        registeredChannelToken = parsed.token;
        return jsonResponse({
          id: parsed.id,
          resourceId: 'res-watch-1',
          expiration: String(h.getNow().getTime() + 7 * 24 * 60 * 60 * 1000),
        });
      }
      if (call.url.includes('/calendars/') && call.url.includes('/events')) {
        return jsonResponse({
          timeZone: 'America/Mexico_City',
          nextSyncToken: 'sync-token-initial-1',
          items: [
            {
              id: 'g-evt-100',
              etag: '"etag-100-v1"',
              status: 'confirmed',
              summary: 'Product sync',
              description: 'Review milestones',
              location: 'Room A',
              start: { dateTime: '2026-12-08T16:00:00Z', timeZone: 'UTC' },
              end: { dateTime: '2026-12-08T17:00:00Z', timeZone: 'UTC' },
            },
            {
              id: 'g-evt-allday',
              etag: '"etag-allday-v1"',
              status: 'confirmed',
              summary: 'Company offsite',
              start: { date: '2026-12-10' },
              end: { date: '2026-12-11' },
            },
          ],
        });
      }
      return jsonResponse({ error: 'unexpected_url' }, 404);
    });

    // Cross-account / CSRF callback without matching nonce cookie or wrong user must fail closed
    const csrfMissingCookieRes = await h.request(
      `/api/calendar/google/callback?code=auth-code-123&state=${encodeURIComponent(connectBody.state)}`,
      { method: 'GET', userId: 'user-a' },
    );
    expect(csrfMissingCookieRes.status).toBe(302);
    expect(csrfMissingCookieRes.headers.get('location')).toBe(
      'https://app.cedar.local/calendar?view=week&calendar=error',
    );

    const csrfWrongUserRes = await h.request(
      `/api/calendar/google/callback?code=auth-code-123&state=${encodeURIComponent(connectBody.state)}`,
      {
        method: 'GET',
        userId: 'user-b',
        headers: { cookie: oauthNonceCookiePair },
      },
    );
    expect(csrfWrongUserRes.status).toBe(302);
    expect(csrfWrongUserRes.headers.get('location')).toBe(
      'https://app.cedar.local/calendar?view=week&calendar=error',
    );

    const callbackRes = await h.request(
      `/api/calendar/google/callback?code=auth-code-123&state=${encodeURIComponent(connectBody.state)}`,
      {
        method: 'GET',
        userId: 'user-a',
        headers: { cookie: oauthNonceCookiePair },
      },
    );
    expect(callbackRes.status).toBe(302);
    expect(callbackRes.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(callbackRes.headers.get('location')).toBe(
      'https://app.cedar.local/calendar?view=week&calendar=connected',
    );

    // Inspect raw D1 row: tokens must be AES-256-GCM encrypted, channel token hashed
    const rawConn = await h.d1
      .prepare('SELECT * FROM calendar_connections WHERE user_id = ?')
      .bind('user-a')
      .first<Record<string, unknown>>();
    expect(rawConn).not.toBeNull();
    expect(String(rawConn?.access_token_encrypted)).toMatch(/^v1:/);
    expect(String(rawConn?.access_token_encrypted)).not.toContain('g-access-initial-secret');
    expect(String(rawConn?.refresh_token_encrypted)).toMatch(/^v1:/);
    expect(String(rawConn?.refresh_token_encrypted)).not.toContain('g-refresh-initial-secret');
    expect(await decryptSecretToken(String(rawConn?.access_token_encrypted), TEST_TOKEN_KEY)).toBe(
      'g-access-initial-secret',
    );
    expect(await decryptSecretToken(String(rawConn?.refresh_token_encrypted), TEST_TOKEN_KEY)).toBe(
      'g-refresh-initial-secret',
    );
    expect(rawConn?.sync_token).toBe('sync-token-initial-1');
    expect(rawConn?.watch_resource_id).toBe('res-watch-1');
    expect(rawConn?.watch_channel_token_hash).not.toBe(registeredChannelToken);
    expect(
      await verifyChannelTokenHash(
        registeredChannelToken,
        String(rawConn?.watch_channel_token_hash),
        TEST_TOKEN_KEY,
      ),
    ).toBe(true);

    // GET /v1/calendar/connections must NEVER expose tokens or hashes
    const listRes = await h.request('/v1/calendar/connections', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(listRes.status).toBe(200);
    const listRawText = await listRes.text();
    expect(listRawText).not.toContain('g-access-initial-secret');
    expect(listRawText).not.toContain('g-refresh-initial-secret');
    expect(listRawText).not.toContain('accessTokenEncrypted');
    expect(listRawText).not.toContain('refreshTokenEncrypted');
    expect(listRawText).not.toContain('watchChannelTokenHash');
    expect(listRawText).not.toContain('sync-token-initial-1');

    const listBody = JSON.parse(listRawText) as ListCalendarConnectionsResult;
    expect(listBody.googleConfigured).toBe(true);
    expect(listBody.connections).toHaveLength(1);
    const summary: CalendarConnectionSummary = CalendarConnectionSummarySchema.parse(
      listBody.connections[0],
    );
    expect(summary.externalAccountEmail).toBe('alex@cedar.local');
    expect(summary.calendarName).toBe('Alex Primary');
    expect(summary.status).toBe('active');

    // Synced events exist in D1 and pass domain schema validation
    const calService = createCalendarService({ d1: h.d1, now: h.getNow });
    const { events } = await calService.listEvents('user-a');
    expect(events).toHaveLength(2);
    for (const evt of events) {
      CalendarEventSchema.parse(evt);
      expect(evt.syncStatus).toBe('synced');
      expect(evt.providerId).toBe('google');
    }

    // Invalid state on callback redirects to ?calendar=error
    const badCallback = await h.request(
      '/api/calendar/google/callback?code=abc&state=v1.tampered.sig',
      { method: 'GET' },
    );
    expect(badCallback.status).toBe(302);
    expect(badCallback.headers.get('location')).toBe(
      'https://app.cedar.local/settings?calendar=error',
    );

    // OAuth error query param (e.g. access_denied) preserves sanitized returnUrl with ?calendar=error
    const deniedCallback = await h.request(
      `/api/calendar/google/callback?error=access_denied&state=${encodeURIComponent(connectBody.state)}`,
      { method: 'GET' },
    );
    expect(deniedCallback.status).toBe(302);
    expect(deniedCallback.headers.get('location')).toBe(
      'https://app.cedar.local/calendar?view=week&calendar=error',
    );
  });

  it('handles incremental sync, 410 Gone bounded fallback, etag loop prevention, and proactive token refresh', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-sync', 'sam@cedar.local');

    const encryptedAccess = await encryptSecretToken('stale-access-token', TEST_TOKEN_KEY);
    const encryptedRefresh = await encryptSecretToken('valid-refresh-token', TEST_TOKEN_KEY);
    const createdAt = h.getNow().toISOString();
    // Expires in 30 seconds -> within 60s buffer so syncConnection must refresh proactively
    const expiringSoon = new Date(h.getNow().getTime() + 30_000).toISOString();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id,
           calendar_name, access_token_encrypted, refresh_token_encrypted, token_expires_at,
           sync_token, status, created_at, updated_at
         ) VALUES (?, ?, 'google', ?, 'primary', 'Primary', ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .bind(
        'conn-sync-1',
        'user-sync',
        'sam@cedar.local',
        encryptedAccess,
        encryptedRefresh,
        expiringSoon,
        'expired-sync-token',
        createdAt,
        createdAt,
      )
      .run();

    // Seed an existing local event that will match via extendedProperties.private.cedarEventId
    const calService = createCalendarService({ d1: h.d1, now: h.getNow });
    const localEvent = await calService.createEvent('user-sync', {
      title: 'Local Cedar Event',
      startAt: '2026-12-09T14:00:00Z',
      endAt: '2026-12-09T15:00:00Z',
    });

    // Simulate it already synced with etag '"etag-loop-1"'
    await h.d1
      .prepare(
        `UPDATE calendar_events
         SET connection_id = 'conn-sync-1', provider_id = 'google',
             external_calendar_id = 'primary', external_event_id = 'g-loop-1',
             external_etag = '"etag-loop-1"', sync_status = 'synced'
         WHERE id = ? AND user_id = ?`,
      )
      .bind(localEvent.id, 'user-sync')
      .run();

    // Also seed an event that will be cancelled by Google
    await h.d1
      .prepare(
        `INSERT INTO calendar_events (
           id, user_id, connection_id, title, start_at, end_at, all_day, timezone,
           status, sync_status, provider_id, external_calendar_id, external_event_id,
           external_etag, version, sync_seq, created_at, updated_at
         ) VALUES (
           'evt-to-cancel', 'user-sync', 'conn-sync-1', 'Cancelled Meeting',
           '2026-12-11T10:00:00.000Z', '2026-12-11T11:00:00.000Z', 0, 'UTC',
           'confirmed', 'synced', 'google', 'primary', 'g-cancel-1',
           '"etag-cancel-old"', 1, 2, ?, ?
         )`,
      )
      .bind(createdAt, createdAt)
      .run();

    let refreshCalled = false;
    let saw410Fallback = false;
    h.setFetchHandler((call) => {
      if (call.url === 'https://oauth2.googleapis.com/token') {
        refreshCalled = true;
        return jsonResponse({
          access_token: 'fresh-access-token',
          expires_in: 3600,
          token_type: 'Bearer',
        });
      }
      if (call.url.includes('/events') && call.url.includes('syncToken=expired-sync-token')) {
        expect(call.headers.get('authorization')).toBe('Bearer fresh-access-token');
        return jsonResponse(
          { error: { code: 410, message: 'Sync token is no longer valid' } },
          410,
        );
      }
      if (call.url.includes('/events') && call.url.includes('singleEvents=true')) {
        saw410Fallback = true;
        const parsedUrl = new URL(call.url);
        const timeMinMs = Date.parse(parsedUrl.searchParams.get('timeMin') ?? '');
        const timeMaxMs = Date.parse(parsedUrl.searchParams.get('timeMax') ?? '');
        const nowMs = h.getNow().getTime();
        // Verify -30d to +180d bounded window
        expect(Math.round((nowMs - timeMinMs) / 86_400_000)).toBe(30);
        expect(Math.round((timeMaxMs - nowMs) / 86_400_000)).toBe(180);

        return jsonResponse({
          nextSyncToken: 'fresh-sync-token-after-410',
          items: [
            // Same etag + cedarEventId -> MUST be skipped (loop prevention!)
            {
              id: 'g-loop-1',
              etag: '"etag-loop-1"',
              status: 'confirmed',
              summary: 'Local Cedar Event',
              start: { dateTime: '2026-12-09T14:00:00Z' },
              end: { dateTime: '2026-12-09T15:00:00Z' },
              extendedProperties: { private: { cedarEventId: localEvent.id } },
            },
            // Cancelled event -> soft-deleted & status = 'cancelled'
            {
              id: 'g-cancel-1',
              etag: '"etag-cancel-new"',
              status: 'cancelled',
            },
            // Brand new external event -> created
            {
              id: 'g-new-1',
              etag: '"etag-new-1"',
              status: 'confirmed',
              summary: 'Design review',
              start: { dateTime: '2026-12-12T09:00:00Z' },
              end: { dateTime: '2026-12-12T10:00:00Z' },
            },
          ],
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const syncRes = await h.request('/v1/calendar/connections/conn-sync-1/sync', {
      method: 'POST',
      userId: 'user-sync',
    });
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as SyncConnectionResult;
    expect(refreshCalled).toBe(true);
    expect(saw410Fallback).toBe(true);
    expect(syncBody.status).toBe('active');
    expect(syncBody.fullResyncPerformed).toBe(true);
    expect(syncBody.created).toBe(1);
    expect(syncBody.updated).toBe(0);
    expect(syncBody.cancelled).toBe(1);
    expect(syncBody.skipped).toBe(1);

    // Re-encrypted fresh access token + fresh sync token persisted in D1
    const updatedConn = await h.d1
      .prepare('SELECT access_token_encrypted, sync_token FROM calendar_connections WHERE id = ?')
      .bind('conn-sync-1')
      .first<{ access_token_encrypted: string; sync_token: string }>();
    expect(
      await decryptSecretToken(updatedConn?.access_token_encrypted ?? '', TEST_TOKEN_KEY),
    ).toBe('fresh-access-token');
    expect(updatedConn?.sync_token).toBe('fresh-sync-token-after-410');

    // Skipped event preserved exact version (no spurious write or duplicate)
    const unchangedEvent = await calService.getEventById('user-sync', localEvent.id);
    expect(unchangedEvent?.version).toBe(localEvent.version);

    // Cancelled event is marked cancelled and soft-deleted
    const cancelledRow = await h.d1
      .prepare('SELECT status, deleted_at FROM calendar_events WHERE id = ?')
      .bind('evt-to-cancel')
      .first<{ status: string; deleted_at: string | null }>();
    expect(cancelledRow?.status).toBe('cancelled');
    expect(cancelledRow?.deleted_at).not.toBeNull();
  });

  it('pushes Cedar events to Google with cedarEventId + If-Match and prevents sync loops', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-push', 'jordan@cedar.local');

    const encryptedAccess = await encryptSecretToken('push-access-token', TEST_TOKEN_KEY);
    const encryptedRefresh = await encryptSecretToken('push-refresh-token', TEST_TOKEN_KEY);
    const nowIso = h.getNow().toISOString();
    const expiresLater = new Date(h.getNow().getTime() + 3_600_000).toISOString();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id,
           calendar_name, access_token_encrypted, refresh_token_encrypted, token_expires_at,
           status, created_at, updated_at
         ) VALUES ('conn-push', 'user-push', 'google', 'jordan@cedar.local', 'primary', 'Primary', ?, ?, ?, 'active', ?, ?)`,
      )
      .bind(encryptedAccess, encryptedRefresh, expiresLater, nowIso, nowIso)
      .run();

    const calService = createCalendarService({ d1: h.d1, now: h.getNow });
    const created = await calService.createEvent('user-push', {
      title: 'Deep work block',
      description: 'Focus session',
      startAt: '2026-12-10T15:00:00Z',
      endAt: '2026-12-10T16:30:00Z',
      timezone: 'UTC',
    });

    const connService = h.createService();

    // 1. Push create (POST)
    let postedBody: Record<string, unknown> | null = null;
    h.setFetchHandler((call) => {
      if (call.method === 'POST' && call.url.endsWith('/calendars/primary/events')) {
        postedBody = JSON.parse(call.body ?? '{}') as Record<string, unknown>;
        return jsonResponse({
          id: 'g-created-77',
          etag: '"etag-77-v1"',
          status: 'confirmed',
          updated: nowIso,
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const pushCreate = await connService.pushEventToGoogleConnections(
      'user-push',
      created,
      'upsert',
    );
    expect(pushCreate).toEqual({
      pushed: true,
      status: 'synced',
      connectionId: 'conn-push',
      externalEventId: 'g-created-77',
      externalEtag: '"etag-77-v1"',
    });
    expect(postedBody).toMatchObject({
      summary: 'Deep work block',
      extendedProperties: { private: { cedarEventId: created.id } },
    });

    // 2. Push update (PATCH with If-Match)
    const syncedEvent = await calService.getEventById('user-push', created.id);
    expect(syncedEvent?.externalEventId).toBe('g-created-77');
    expect(syncedEvent?.externalEtag).toBe('"etag-77-v1"');

    let receivedIfMatch: string | null = null;
    h.setFetchHandler((call) => {
      if (call.method === 'PATCH' && call.url.endsWith('/calendars/primary/events/g-created-77')) {
        receivedIfMatch = call.headers.get('if-match');
        return jsonResponse({
          id: 'g-created-77',
          etag: '"etag-77-v2"',
          status: 'confirmed',
          updated: nowIso,
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const updatedEvent = await calService.updateEvent('user-push', created.id, {
      title: 'Deep work block (updated)',
    });
    const pushUpdate = await connService.pushEventToGoogleConnections(
      'user-push',
      updatedEvent,
      'upsert',
    );
    expect(receivedIfMatch).toBe('"etag-77-v1"');
    expect(pushUpdate.pushed).toBe(true);
    expect(pushUpdate.externalEtag).toBe('"etag-77-v2"');

    // 3. Push delete (DELETE)
    let deleteCalled = false;
    h.setFetchHandler((call) => {
      if (call.method === 'DELETE' && call.url.endsWith('/calendars/primary/events/g-created-77')) {
        deleteCalled = true;
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });
    const refreshedBeforeDelete = await calService.getEventById('user-push', created.id);
    expect(refreshedBeforeDelete).not.toBeNull();
    if (!refreshedBeforeDelete) {
      throw new Error('Expected synced event before delete push');
    }
    const pushDelete = await connService.pushEventToGoogleConnections(
      'user-push',
      refreshedBeforeDelete,
      'delete',
    );
    expect(deleteCalled).toBe(true);
    expect(pushDelete.pushed).toBe(true);
    expect(pushDelete.status).toBe('synced');

    // 3b. 412 Precondition Failed marks sync_status = 'conflict' cleanly without throwing
    const conflictEvent = await calService.createEvent('user-push', {
      title: 'ETag conflict event',
      startAt: '2026-12-10T18:00:00Z',
      endAt: '2026-12-10T19:00:00Z',
    });
    await h.d1
      .prepare(
        `UPDATE calendar_events
         SET connection_id = 'conn-push', provider_id = 'google',
             external_calendar_id = 'primary', external_event_id = 'g-conflict-1',
             external_etag = '"etag-stale"', sync_status = 'synced'
         WHERE id = ? AND user_id = ?`,
      )
      .bind(conflictEvent.id, 'user-push')
      .run();
    const conflictTarget = await calService.getEventById('user-push', conflictEvent.id);
    if (!conflictTarget) {
      throw new Error('Expected conflict target event');
    }
    h.setFetchHandler(() =>
      jsonResponse({ error: { code: 412, message: 'Precondition Failed' } }, 412),
    );
    const conflictPush = await connService.pushEventToGoogleConnections(
      'user-push',
      conflictTarget,
      'upsert',
    );
    expect(conflictPush.pushed).toBe(false);
    expect(conflictPush.status).toBe('conflict');
    expect((await calService.getEventById('user-push', conflictEvent.id))?.syncStatus).toBe(
      'conflict',
    );

    // 4. Provider 500 error during push marks sync_status = 'failed' without throwing
    const anotherEvent = await calService.createEvent('user-push', {
      title: 'Resilient local event',
      startAt: '2026-12-11T15:00:00Z',
      endAt: '2026-12-11T16:00:00Z',
    });
    h.setFetchHandler(() => jsonResponse({ error: { code: 500, message: 'Backend down' } }, 500));
    const failedPush = await connService.pushEventToGoogleConnections(
      'user-push',
      anotherEvent,
      'upsert',
    );
    expect(failedPush.pushed).toBe(false);
    expect(failedPush.status).toBe('failed');

    const storedFailed = await calService.getEventById('user-push', anotherEvent.id);
    expect(storedFailed?.syncStatus).toBe('failed');
  });

  it('marks connection needs_reauth cleanly when Google returns invalid_grant', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-reauth', 'taylor@cedar.local');

    const encryptedAccess = await encryptSecretToken('revoked-access', TEST_TOKEN_KEY);
    const encryptedRefresh = await encryptSecretToken('revoked-refresh', TEST_TOKEN_KEY);
    const nowIso = h.getNow().toISOString();
    const expiredAt = new Date(h.getNow().getTime() - 10_000).toISOString();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id,
           calendar_name, access_token_encrypted, refresh_token_encrypted, token_expires_at,
           status, created_at, updated_at
         ) VALUES ('conn-reauth', 'user-reauth', 'google', 'taylor@cedar.local', 'primary', 'Primary', ?, ?, ?, 'active', ?, ?)`,
      )
      .bind(encryptedAccess, encryptedRefresh, expiredAt, nowIso, nowIso)
      .run();

    h.setFetchHandler((call) => {
      if (call.url === 'https://oauth2.googleapis.com/token') {
        return jsonResponse(
          { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
          400,
        );
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const syncRes = await h.request('/v1/calendar/connections/conn-reauth/sync', {
      method: 'POST',
      userId: 'user-reauth',
    });
    expect(syncRes.status).toBe(200);
    const body = (await syncRes.json()) as SyncConnectionResult;
    expect(body.status).toBe('needs_reauth');
    expect(body.created).toBe(0);

    const row = await h.d1
      .prepare('SELECT status FROM calendar_connections WHERE id = ? AND user_id = ?')
      .bind('conn-reauth', 'user-reauth')
      .first<{ status: string }>();
    expect(row?.status).toBe('needs_reauth');

    // Also verify pushEventToGoogleConnections handles invalid_grant cleanly without breaking local write
    await h.d1
      .prepare(`UPDATE calendar_connections SET status = 'active' WHERE id = 'conn-reauth'`)
      .run();
    const calService = createCalendarService({ d1: h.d1, now: h.getNow });
    const evt = await calService.createEvent('user-reauth', {
      title: 'Push while revoked',
      startAt: '2026-12-15T10:00:00Z',
      endAt: '2026-12-15T11:00:00Z',
    });
    const pushRes = await h
      .createService()
      .pushEventToGoogleConnections('user-reauth', evt, 'upsert');
    expect(pushRes).toEqual({
      pushed: false,
      status: 'needs_reauth',
      connectionId: 'conn-reauth',
    });
    const rowAfterPush = await h.d1
      .prepare('SELECT status FROM calendar_connections WHERE id = ? AND user_id = ?')
      .bind('conn-reauth', 'user-reauth')
      .first<{ status: string }>();
    expect(rowAfterPush?.status).toBe('needs_reauth');
    expect((await calService.getEventById('user-reauth', evt.id))?.syncStatus).toBe('failed');
  });

  it('verifies Google webhook channel tokens constant-time, skips sync state, triggers sync on exists, and renews expiring watches', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-hook', 'casey@cedar.local');

    const channelSecret = 'webhook-channel-token-secret-999';
    const channelHash = await hashChannelToken(channelSecret, TEST_TOKEN_KEY);
    const encryptedAccess = await encryptSecretToken('hook-access-token', TEST_TOKEN_KEY);
    const encryptedRefresh = await encryptSecretToken('hook-refresh-token', TEST_TOKEN_KEY);
    const nowIso = h.getNow().toISOString();
    const tokenExpiresAt = new Date(h.getNow().getTime() + 3_600_000).toISOString();
    const watchExpiringSoon = new Date(h.getNow().getTime() + 6 * 3_600_000).toISOString(); // 6h (<24h)
    const watchFresh = new Date(h.getNow().getTime() + 72 * 3_600_000).toISOString(); // 72h (>24h)

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id,
           calendar_name, access_token_encrypted, refresh_token_encrypted, token_expires_at,
           sync_token, watch_channel_id, watch_resource_id, watch_channel_token_hash,
           watch_expires_at, status, created_at, updated_at
         ) VALUES (
           'conn-hook-1', 'user-hook', 'google', 'casey@cedar.local', 'primary',
           'Primary', ?, ?, ?, 'hook-sync-tok', 'chan-1', 'res-1', ?, ?, 'active', ?, ?
         )`,
      )
      .bind(
        encryptedAccess,
        encryptedRefresh,
        tokenExpiresAt,
        channelHash,
        watchExpiringSoon,
        nowIso,
        nowIso,
      )
      .run();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id,
           calendar_name, access_token_encrypted, refresh_token_encrypted, token_expires_at,
           watch_channel_id, watch_resource_id, watch_channel_token_hash,
           watch_expires_at, status, created_at, updated_at
         ) VALUES (
           'conn-hook-fresh', 'user-hook', 'google', 'casey@cedar.local', 'work',
           'Work', ?, ?, ?, 'chan-fresh', 'res-fresh', ?, ?, 'active', ?, ?
         )`,
      )
      .bind(
        encryptedAccess,
        encryptedRefresh,
        tokenExpiresAt,
        channelHash,
        watchFresh,
        nowIso,
        nowIso,
      )
      .run();

    // Missing headers -> 401
    const missingHeaders = await h.request('/api/calendar/webhooks/google-calendar', {
      method: 'POST',
    });
    expect(missingHeaders.status).toBe(401);

    // Wrong channel token -> 401
    const wrongToken = await h.request('/api/calendar/webhooks/google-calendar', {
      method: 'POST',
      headers: {
        'X-Goog-Channel-Id': 'chan-1',
        'X-Goog-Channel-Token': 'wrong-token',
        'X-Goog-Resource-State': 'exists',
      },
    });
    expect(wrongToken.status).toBe(401);

    // Valid token with resourceState='sync' -> 200 without triggering incremental sync
    let eventsSyncCount = 0;
    h.setFetchHandler((call) => {
      if (call.url.includes('/events/watch')) {
        const parsed = JSON.parse(call.body ?? '{}') as { id: string };
        return jsonResponse({
          id: parsed.id,
          resourceId: 'res-renewed-1',
          expiration: String(h.getNow().getTime() + 7 * 24 * 60 * 60 * 1000),
        });
      }
      if (call.url.includes('/events')) {
        eventsSyncCount += 1;
        return jsonResponse({
          nextSyncToken: 'hook-sync-tok-2',
          items: [
            {
              id: 'g-webhook-evt-1',
              etag: '"etag-wh-1"',
              status: 'confirmed',
              summary: 'Webhook pushed meeting',
              start: { dateTime: '2026-12-13T18:00:00Z' },
              end: { dateTime: '2026-12-13T19:00:00Z' },
            },
          ],
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const syncHandshake = await h.request('/api/calendar/webhooks/google-calendar', {
      method: 'POST',
      headers: {
        'X-Goog-Channel-Id': 'chan-1',
        'X-Goog-Channel-Token': channelSecret,
        'X-Goog-Resource-State': 'sync',
      },
    });
    expect(syncHandshake.status).toBe(200);
    expect(await syncHandshake.json()).toMatchObject({
      received: true,
      synced: false,
      connectionId: 'conn-hook-1',
      resourceState: 'sync',
    });
    expect(eventsSyncCount).toBe(0);

    // Valid token with resourceState='exists' -> triggers incremental sync
    const existsNotification = await h.request('/api/calendar/webhooks/google-calendar', {
      method: 'POST',
      headers: {
        'X-Goog-Channel-Id': 'chan-1',
        'X-Goog-Channel-Token': channelSecret,
        'X-Goog-Resource-State': 'exists',
      },
    });
    expect(existsNotification.status).toBe(200);
    expect(await existsNotification.json()).toMatchObject({
      received: true,
      synced: true,
      connectionId: 'conn-hook-1',
    });
    expect(eventsSyncCount).toBe(1);

    const calService = createCalendarService({ d1: h.d1, now: h.getNow });
    const { events } = await calService.listEvents('user-hook');
    expect(events.map((e) => e.title)).toContain('Webhook pushed meeting');

    // Cron renewal renews only the channel expiring within 24h (conn-hook-1), leaving conn-hook-fresh untouched
    const service = h.createService();
    const renewResult = await service.renewExpiringWatchChannels(h.getNow());
    expect(renewResult).toEqual({
      checked: 1,
      renewed: 1,
      needsReauth: 0,
      failed: 0,
    });

    const renewedRow = await h.d1
      .prepare('SELECT watch_resource_id, watch_channel_id FROM calendar_connections WHERE id = ?')
      .bind('conn-hook-1')
      .first<{ watch_resource_id: string; watch_channel_id: string }>();
    expect(renewedRow?.watch_resource_id).toBe('res-renewed-1');
    expect(renewedRow?.watch_channel_id).not.toBe('chan-1');
  });

  it('revokes token best-effort on disconnect, soft-deletes connection, and enforces strict userId isolation', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-owner', 'owner@cedar.local');
    await seedUser(h.d1, 'user-other', 'other@cedar.local');

    const encryptedAccess = await encryptSecretToken('owner-access', TEST_TOKEN_KEY);
    const encryptedRefresh = await encryptSecretToken('owner-refresh-to-revoke', TEST_TOKEN_KEY);
    const nowIso = h.getNow().toISOString();
    const expiresAt = new Date(h.getNow().getTime() + 3_600_000).toISOString();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id,
           calendar_name, access_token_encrypted, refresh_token_encrypted, token_expires_at,
           status, created_at, updated_at
         ) VALUES ('conn-owner', 'user-owner', 'google', 'owner@cedar.local', 'primary', 'Owner', ?, ?, ?, 'active', ?, ?)`,
      )
      .bind(encryptedAccess, encryptedRefresh, expiresAt, nowIso, nowIso)
      .run();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id,
           calendar_name, access_token_encrypted, refresh_token_encrypted, token_expires_at,
           status, created_at, updated_at
         ) VALUES ('conn-other', 'user-other', 'google', 'other@cedar.local', 'primary', 'Other', ?, ?, ?, 'active', ?, ?)`,
      )
      .bind(encryptedAccess, encryptedRefresh, expiresAt, nowIso, nowIso)
      .run();

    // User B cannot see, sync, or delete User A's connection
    const otherListRes = await h.request('/v1/calendar/connections', {
      method: 'GET',
      userId: 'user-other',
    });
    const otherList = (await otherListRes.json()) as ListCalendarConnectionsResult;
    expect(otherList.connections.map((c) => c.id)).toEqual(['conn-other']);

    const crossSync = await h.request('/v1/calendar/connections/conn-owner/sync', {
      method: 'POST',
      userId: 'user-other',
    });
    expect(crossSync.status).toBe(404);

    const crossDelete = await h.request('/v1/calendar/connections/conn-owner', {
      method: 'DELETE',
      userId: 'user-other',
    });
    expect(crossDelete.status).toBe(404);

    // Syncing User B with an external event carrying User A's cedarEventId MUST NOT modify User A's event
    const calService = createCalendarService({ d1: h.d1, now: h.getNow });
    const ownerEvent = await calService.createEvent('user-owner', {
      title: 'Private Owner Event',
      startAt: '2026-12-14T10:00:00Z',
      endAt: '2026-12-14T11:00:00Z',
    });

    h.setFetchHandler((call) => {
      if (call.url.includes('/events')) {
        return jsonResponse({
          nextSyncToken: 'other-sync-1',
          items: [
            {
              id: 'g-spoof-1',
              etag: '"etag-spoof-1"',
              status: 'confirmed',
              summary: 'Hijacked Title Attempt',
              start: { dateTime: '2026-12-14T10:00:00Z' },
              end: { dateTime: '2026-12-14T11:00:00Z' },
              extendedProperties: { private: { cedarEventId: ownerEvent.id } },
            },
          ],
        });
      }
      if (call.url === 'https://oauth2.googleapis.com/revoke') {
        return new Response('', { status: 200 });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const otherSyncRes = await h.request('/v1/calendar/connections/conn-other/sync', {
      method: 'POST',
      userId: 'user-other',
    });
    expect(otherSyncRes.status).toBe(200);

    // Owner's event remains completely untouched
    const ownerEventAfter = await calService.getEventById('user-owner', ownerEvent.id);
    expect(ownerEventAfter?.title).toBe('Private Owner Event');

    // Disconnect revokes refresh token and soft-deletes connection + scrubs tokens
    let revokedBody: string | null = null;
    h.setFetchHandler((call) => {
      if (call.url === 'https://oauth2.googleapis.com/revoke') {
        revokedBody = call.body;
        return new Response('', { status: 200 });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const disconnectRes = await h.request('/v1/calendar/connections/conn-owner', {
      method: 'DELETE',
      userId: 'user-owner',
    });
    expect(disconnectRes.status).toBe(200);
    const disconnectBody = (await disconnectRes.json()) as DisconnectConnectionResult;
    expect(disconnectBody).toEqual({
      disconnected: true,
      deleted: true,
      id: 'conn-owner',
      revoked: true,
    });
    expect(revokedBody).toBe('token=owner-refresh-to-revoke');

    const afterDisconnect = await h.d1
      .prepare(
        'SELECT status, deleted_at, access_token_encrypted, refresh_token_encrypted FROM calendar_connections WHERE id = ?',
      )
      .bind('conn-owner')
      .first<{
        status: string;
        deleted_at: string | null;
        access_token_encrypted: string;
        refresh_token_encrypted: string | null;
      }>();
    expect(afterDisconnect?.status).toBe('disconnected');
    expect(afterDisconnect?.deleted_at).not.toBeNull();
    expect(afterDisconnect?.access_token_encrypted).toBe('');
    expect(afterDisconnect?.refresh_token_encrypted).toBeNull();

    // Disconnected connection no longer appears in listConnections
    const ownerListAfterRes = await h.request('/v1/calendar/connections', {
      method: 'GET',
      userId: 'user-owner',
    });
    const ownerListAfter = (await ownerListAfterRes.json()) as ListCalendarConnectionsResult;
    expect(ownerListAfter.connections).toHaveLength(0);

    // Best-effort disconnect still succeeds even if Google revoke endpoint returns 400
    h.setFetchHandler(() => jsonResponse({ error: 'invalid_token' }, 400));
    const bestEffortRes = await h.request('/v1/calendar/connections/conn-other', {
      method: 'DELETE',
      userId: 'user-other',
    });
    expect(bestEffortRes.status).toBe(200);
    expect(await bestEffortRes.json()).toEqual({
      disconnected: true,
      deleted: true,
      id: 'conn-other',
      revoked: false,
    });
  });

  it('queries Google freeBusy through GoogleCalendarAdapter', async () => {
    const adapter = createGoogleCalendarAdapter({
      fetch: async (input, init) => {
        expect(String(input)).toBe('https://www.googleapis.com/calendar/v3/freeBusy');
        expect(init?.method).toBe('POST');
        return jsonResponse({
          calendars: {
            primary: {
              busy: [
                { start: '2026-12-08T10:00:00Z', end: '2026-12-08T11:30:00Z' },
                { start: '2026-12-08T14:00:00Z', end: '2026-12-08T15:00:00Z' },
              ],
            },
          },
        });
      },
    });

    const slots = await adapter.getFreeBusy(
      {
        id: 'conn-fb',
        userId: 'user-fb',
        providerId: 'google',
        externalCalendarId: 'primary',
        accessToken: 'fb-access-token',
      },
      '2026-12-08T08:00:00Z',
      '2026-12-08T18:00:00Z',
    );

    expect(slots).toEqual([
      { startAt: '2026-12-08T10:00:00.000Z', endAt: '2026-12-08T11:30:00.000Z' },
      { startAt: '2026-12-08T14:00:00.000Z', endAt: '2026-12-08T15:00:00.000Z' },
    ]);
  });

  it('attaches 15s timeout AbortSignal, enforces maxCalendars plan quota, stops old watch channels, and caps renewal batches at 50', async () => {
    // 1. Outbound Google Calendar fetches attach an AbortSignal timeout
    let observedSignal: AbortSignal | undefined;
    const timeoutAdapter = createGoogleCalendarAdapter({
      fetch: async (_input, init) => {
        observedSignal = init?.signal ?? undefined;
        return jsonResponse({ items: [] });
      },
    });
    await timeoutAdapter.listCalendars({
      id: 'conn-sig',
      userId: 'user-sig',
      providerId: 'google',
      externalCalendarId: 'primary',
      accessToken: 'tok-sig',
    });
    expect(observedSignal).toBeDefined();
    expect(observedSignal?.aborted).toBe(false);

    // 2. Enforce maxCalendars (beta_free = 1) on connect, allow reauth when needs_reauth, and allow up to 5 on pro
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-quota', 'quota@cedar.local');

    const encryptedAccess = await encryptSecretToken('quota-access', TEST_TOKEN_KEY);
    const encryptedRefresh = await encryptSecretToken('quota-refresh', TEST_TOKEN_KEY);
    const nowIso = h.getNow().toISOString();
    const expiresLater = new Date(h.getNow().getTime() + 3_600_000).toISOString();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id,
           calendar_name, access_token_encrypted, refresh_token_encrypted, token_expires_at,
           watch_channel_id, watch_resource_id, status, created_at, updated_at
         ) VALUES (
           'conn-q1', 'user-quota', 'google', 'quota@cedar.local', 'primary',
           'Primary', ?, ?, ?, 'old-chan-1', 'old-res-1', 'active', ?, ?
         )`,
      )
      .bind(encryptedAccess, encryptedRefresh, expiresLater, nowIso, nowIso)
      .run();

    // beta_free has maxCalendars = 1 -> attempting to start another connect returns 403 FORBIDDEN
    const blockedConnect = await h.request('/v1/calendar/connections/google/connect', {
      method: 'POST',
      userId: 'user-quota',
    });
    expect(blockedConnect.status).toBe(403);
    const blockedBody = (await blockedConnect.json()) as ApiErrorResponse;
    expect(blockedBody.error.code).toBe('FORBIDDEN');

    // Marking existing connection needs_reauth allows starting OAuth again to re-authenticate
    await h.d1
      .prepare(`UPDATE calendar_connections SET status = 'needs_reauth' WHERE id = 'conn-q1'`)
      .run();
    const reauthConnect = await h.request('/v1/calendar/connections/google/connect', {
      method: 'POST',
      userId: 'user-quota',
    });
    expect(reauthConnect.status).toBe(200);

    // Upgrading user to pro (maxCalendars = 5) allows connecting another calendar while active
    await h.d1
      .prepare(`UPDATE calendar_connections SET status = 'active' WHERE id = 'conn-q1'`)
      .run();
    await h.d1
      .prepare(
        `INSERT INTO user_subscriptions (
           user_id, plan_code, status, current_period_start, current_period_end, created_at, updated_at
         ) VALUES ('user-quota', 'pro', 'active', ?, ?, ?, ?)`,
      )
      .bind(nowIso, expiresLater, nowIso, nowIso)
      .run();
    const proConnect = await h.request('/v1/calendar/connections/google/connect', {
      method: 'POST',
      userId: 'user-quota',
    });
    expect(proConnect.status).toBe(200);

    // 3. registerWatchChannel calls best-effort channels/stop on old watch channel before creating new one
    const stoppedChannels: Array<{ id: string; resourceId: string }> = [];
    h.setFetchHandler((call) => {
      if (call.url.endsWith('/channels/stop')) {
        const parsed = JSON.parse(call.body ?? '{}') as { id: string; resourceId: string };
        stoppedChannels.push(parsed);
        return new Response(null, { status: 204 });
      }
      if (call.url.includes('/events/watch')) {
        const parsed = JSON.parse(call.body ?? '{}') as { id: string };
        return jsonResponse({
          id: parsed.id,
          resourceId: 'new-res-2',
          expiration: String(h.getNow().getTime() + 7 * 24 * 60 * 60 * 1000),
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const connService = h.createService();
    const watchRes = await connService.registerWatchChannel('user-quota', 'conn-q1');
    expect(watchRes.status).toBe('active');
    expect(watchRes.resourceId).toBe('new-res-2');
    expect(stoppedChannels).toEqual([{ id: 'old-chan-1', resourceId: 'old-res-1' }]);

    // 4. renewExpiringWatchChannels caps each cron batch at 50 connections
    const hCap = createHarness(openDbs);
    await seedUser(hCap.d1, 'user-cap', 'cap@cedar.local');
    const capStatements: D1PreparedStatement[] = [];
    const expiringIso = new Date(hCap.getNow().getTime() + 3_600_000).toISOString();
    for (let i = 0; i < 55; i += 1) {
      capStatements.push(
        hCap.d1
          .prepare(
            `INSERT INTO calendar_connections (
               id, user_id, provider_id, external_calendar_id,
               access_token_encrypted, refresh_token_encrypted, token_expires_at,
               watch_expires_at, status, created_at, updated_at
             ) VALUES (?, 'user-cap', 'google', ?, ?, ?, ?, ?, 'active', ?, ?)`,
          )
          .bind(
            `conn-cap-${String(i).padStart(2, '0')}`,
            `cal-${i}@cedar.local`,
            encryptedAccess,
            encryptedRefresh,
            expiresLater,
            expiringIso,
            nowIso,
            nowIso,
          ),
      );
    }
    await hCap.d1.batch(capStatements);

    hCap.setFetchHandler((call) => {
      if (call.url.includes('/events/watch')) {
        const parsed = JSON.parse(call.body ?? '{}') as { id: string };
        return jsonResponse({
          id: parsed.id,
          resourceId: 'res-cap',
          expiration: String(hCap.getNow().getTime() + 7 * 24 * 60 * 60 * 1000),
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const renewSummary = await hCap.createService().renewExpiringWatchChannels(hCap.getNow());
    expect(renewSummary).toEqual({
      checked: 50,
      renewed: 50,
      needsReauth: 0,
      failed: 0,
    });
  });

  it('dispatches live SYNC_HINT on Google Calendar webhook sync writes and applies watch renewal backoff against starvation', async () => {
    const notifySyncHint = vi.fn(async (seq: number, _entityType?: string) => ({
      delivered: 1,
      seq,
    }));
    const getByName = vi.fn(() => ({ notifySyncHint }));
    const h = createHarness(openDbs, {
      USER_HUB: { getByName } as unknown as AppEnv['USER_HUB'],
    });
    await seedUser(h.d1, 'user-wh-hint', 'whhint@cedar.local');

    const encryptedAccess = await encryptSecretToken('wh-access', TEST_TOKEN_KEY);
    const encryptedRefresh = await encryptSecretToken('wh-refresh', TEST_TOKEN_KEY);
    const channelSecret = 'wh-secret-token-hint';
    const tokenHash = await hashChannelToken(channelSecret, TEST_TOKEN_KEY);
    const nowIso = h.getNow().toISOString();
    const tokenExpiresAt = new Date(h.getNow().getTime() + 3_600_000).toISOString();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_calendar_id,
           access_token_encrypted, refresh_token_encrypted, token_expires_at,
           watch_channel_id, watch_resource_id, watch_channel_token_hash, watch_expires_at,
           status, created_at, updated_at
         ) VALUES (
           'conn-wh-hint', 'user-wh-hint', 'google', 'primary',
           ?, ?, ?, 'chan-wh-hint', 'res-wh-hint', ?, ?, 'active', ?, ?
         )`,
      )
      .bind(
        encryptedAccess,
        encryptedRefresh,
        tokenExpiresAt,
        tokenHash,
        new Date(h.getNow().getTime() + 5 * 24 * 60 * 60 * 1000).toISOString(),
        nowIso,
        nowIso,
      )
      .run();

    h.setFetchHandler((call) => {
      if (call.url.includes('/events')) {
        return jsonResponse({
          nextSyncToken: 'sync-hint-tok-1',
          items: [
            {
              id: 'g-live-1',
              etag: '"etag-live-1"',
              status: 'confirmed',
              summary: 'Evento live desde Google',
              start: { dateTime: '2026-12-12T10:00:00Z' },
              end: { dateTime: '2026-12-12T11:00:00Z' },
            },
          ],
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const waitUntilPromises: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    const webhookRes = await h.app.fetch(
      new Request('https://api.cedar.local/api/calendar/webhooks/google-calendar', {
        method: 'POST',
        headers: {
          'X-Goog-Channel-Id': 'chan-wh-hint',
          'X-Goog-Channel-Token': channelSecret,
          'X-Goog-Resource-State': 'exists',
        },
      }),
      h.env,
      ctx,
    );
    expect(webhookRes.status).toBe(200);
    await Promise.all(waitUntilPromises);
    expect(getByName).toHaveBeenCalledWith('user-wh-hint');
    expect(notifySyncHint).toHaveBeenCalledWith(1, 'calendar_event');

    // Starvation protection: 50 failing connections (first permanent 400, rest transient 500)
    // must NOT starve healthy connection #51 on the next cron tick.
    const hStarve = createHarness(openDbs);
    await seedUser(hStarve.d1, 'user-starve', 'starve@cedar.local');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const stmts: D1PreparedStatement[] = [];
    const expiredEarlier = new Date(hStarve.getNow().getTime() + 60_000).toISOString();
    const expiredLater = new Date(hStarve.getNow().getTime() + 3_600_000).toISOString();
    for (let i = 0; i < 50; i += 1) {
      stmts.push(
        hStarve.d1
          .prepare(
            `INSERT INTO calendar_connections (
               id, user_id, provider_id, external_calendar_id,
               access_token_encrypted, refresh_token_encrypted, token_expires_at,
               watch_expires_at, status, created_at, updated_at
             ) VALUES (?, 'user-starve', 'google', ?, ?, ?, ?, ?, 'active', ?, ?)`,
          )
          .bind(
            `conn-fail-${String(i).padStart(2, '0')}`,
            i === 0 ? 'perm-bad@cedar.local' : `temp-bad-${i}@cedar.local`,
            encryptedAccess,
            encryptedRefresh,
            tokenExpiresAt,
            expiredEarlier,
            nowIso,
            nowIso,
          ),
      );
    }
    stmts.push(
      hStarve.d1
        .prepare(
          `INSERT INTO calendar_connections (
             id, user_id, provider_id, external_calendar_id,
             access_token_encrypted, refresh_token_encrypted, token_expires_at,
             watch_expires_at, status, created_at, updated_at
           ) VALUES ('conn-healthy-51', 'user-starve', 'google', 'healthy@cedar.local', ?, ?, ?, ?, 'active', ?, ?)`,
        )
        .bind(encryptedAccess, encryptedRefresh, tokenExpiresAt, expiredLater, nowIso, nowIso),
    );
    await hStarve.d1.batch(stmts);

    let inFlight = 0;
    let maxInFlight = 0;
    hStarve.setFetchHandler(async (call) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (call.url.includes('perm-bad')) {
          return jsonResponse({ error: { code: 400, message: 'Invalid webhook address' } }, 400);
        }
        if (call.url.includes('temp-bad')) {
          return jsonResponse({ error: { code: 500, message: 'Upstream temporary error' } }, 500);
        }
        const parsed = JSON.parse(call.body ?? '{}') as { id: string };
        return jsonResponse({
          id: parsed.id,
          resourceId: 'res-healthy-51',
          expiration: String(hStarve.getNow().getTime() + 7 * 24 * 60 * 60 * 1000),
        });
      } finally {
        inFlight -= 1;
      }
    });

    const firstRun = await hStarve.createService().renewExpiringWatchChannels(hStarve.getNow());
    expect(firstRun).toEqual({
      checked: 50,
      renewed: 0,
      needsReauth: 0,
      failed: 50,
    });
    // Bounded concurrency chunks of 5 ran concurrently (>1 and <=5)
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(5);

    // Permanent 400 row transitioned to status='error'
    const permRow = await hStarve.d1
      .prepare('SELECT status FROM calendar_connections WHERE id = ?')
      .bind('conn-fail-00')
      .first<{ status: string }>();
    expect(permRow?.status).toBe('error');

    // Second run 30 minutes later is no longer blocked and renews healthy connection #51!
    hStarve.advanceMs(30 * 60 * 1000);
    const secondRun = await hStarve.createService().renewExpiringWatchChannels(hStarve.getNow());
    expect(secondRun).toEqual({
      checked: 1,
      renewed: 1,
      needsReauth: 0,
      failed: 0,
    });

    const healthyRow = await hStarve.d1
      .prepare('SELECT watch_resource_id FROM calendar_connections WHERE id = ?')
      .bind('conn-healthy-51')
      .first<{ watch_resource_id: string | null }>();
    expect(healthyRow?.watch_resource_id).toBe('res-healthy-51');
  });

  it('passes singleEvents=true on incremental sync and falls back to bounded_full on HTTP 400 invalid syncToken', async () => {
    const observedUrls: string[] = [];
    const adapter = createGoogleCalendarAdapter({
      now: () => new Date('2026-12-07T12:00:00.000Z'),
      fetch: async (input) => {
        const url = String(input);
        observedUrls.push(url);
        const parsed = new URL(url);
        if (parsed.searchParams.get('syncToken') === 'valid-tok') {
          expect(parsed.searchParams.get('singleEvents')).toBe('true');
          expect(parsed.searchParams.get('showDeleted')).toBe('true');
          expect(parsed.searchParams.has('timeMin')).toBe(false);
          expect(parsed.searchParams.has('timeMax')).toBe(false);
          return jsonResponse({
            nextSyncToken: 'valid-tok-2',
            items: [],
          });
        }
        if (parsed.searchParams.get('syncToken') === 'mismatched-tok') {
          expect(parsed.searchParams.get('singleEvents')).toBe('true');
          return jsonResponse(
            {
              error: {
                code: 400,
                message: 'Invalid sync token value.',
                errors: [{ reason: 'invalid', location: 'syncToken' }],
              },
            },
            400,
          );
        }
        if (parsed.searchParams.get('syncToken') === 'other-400-tok') {
          return jsonResponse(
            {
              error: {
                code: 400,
                message: 'Invalid calendar identifier',
                errors: [{ reason: 'badRequest' }],
              },
            },
            400,
          );
        }
        // bounded_full fallback
        expect(parsed.searchParams.get('singleEvents')).toBe('true');
        expect(parsed.searchParams.get('timeMin')).toBe('2026-11-07T12:00:00.000Z');
        expect(parsed.searchParams.get('timeMax')).toBe('2027-06-05T12:00:00.000Z');
        return jsonResponse({
          nextSyncToken: 'recovered-sync-tok',
          items: [
            {
              id: 'g-recovered-1',
              etag: '"etag-rec-1"',
              status: 'confirmed',
              summary: 'Recovered meeting',
              start: { dateTime: '2026-12-09T10:00:00Z' },
              end: { dateTime: '2026-12-09T11:00:00Z' },
            },
          ],
        });
      },
    });

    const conn = {
      id: 'conn-inc',
      userId: 'user-inc',
      providerId: 'google' as const,
      externalCalendarId: 'primary',
      accessToken: 'tok-inc',
    };

    const incResult = await adapter.incrementalSync(conn, 'valid-tok');
    expect(incResult.fullResyncPerformed).toBe(false);
    expect(incResult.nextSyncToken).toBe('valid-tok-2');

    const recoveredResult = await adapter.incrementalSync(conn, 'mismatched-tok');
    expect(recoveredResult.fullResyncPerformed).toBe(true);
    expect(recoveredResult.nextSyncToken).toBe('recovered-sync-tok');
    expect(recoveredResult.timeMin).toBe('2026-11-07T12:00:00.000Z');
    expect(recoveredResult.timeMax).toBe('2027-06-05T12:00:00.000Z');
    expect(recoveredResult.events).toHaveLength(1);
    expect(observedUrls).toHaveLength(3);

    // Non-syncToken 400 must NOT silently swallow the error
    await expect(adapter.incrementalSync(conn, 'other-400-tok')).rejects.toBeInstanceOf(
      CalendarProviderApiError,
    );
  });

  it('builds Google all-day event payloads without 1-day shift across UTC+ and UTC- timezones', () => {
    const baseEvent = {
      id: 'evt-allday-1',
      title: 'Team retreat',
      description: null,
      allDay: true,
      location: null,
      status: 'confirmed' as const,
      recurrenceRule: null,
      externalEventId: null,
      externalEtag: null,
    };

    // UTC+9 (Asia/Tokyo): Dec 10 00:00 JST = Dec 9 15:00Z -> must stay 2026-12-10..2026-12-11
    const tokyoSingle = buildGoogleEventBody({
      ...baseEvent,
      startAt: '2026-12-09T15:00:00.000Z',
      endAt: '2026-12-10T15:00:00.000Z',
      timezone: 'Asia/Tokyo',
    });
    expect(tokyoSingle.start).toEqual({ date: '2026-12-10' });
    expect(tokyoSingle.end).toEqual({ date: '2026-12-11' });

    // UTC+9 with same-local-day 23:59:59.999 end -> exclusive end.date must be next day
    const tokyoInclusive = buildGoogleEventBody({
      ...baseEvent,
      startAt: '2026-12-09T15:00:00.000Z',
      endAt: '2026-12-10T14:59:59.999Z',
      timezone: 'Asia/Tokyo',
    });
    expect(tokyoInclusive.start).toEqual({ date: '2026-12-10' });
    expect(tokyoInclusive.end).toEqual({ date: '2026-12-11' });

    // UTC+2 (Europe/Madrid summer): Jul 10..13 CEST
    const madridMulti = buildGoogleEventBody({
      ...baseEvent,
      startAt: '2026-07-09T22:00:00.000Z',
      endAt: '2026-07-12T22:00:00.000Z',
      timezone: 'Europe/Madrid',
    });
    expect(madridMulti.start).toEqual({ date: '2026-07-10' });
    expect(madridMulti.end).toEqual({ date: '2026-07-13' });

    // Already UTC midnight with UTC-6 timezone -> preserves YYYY-MM-DD without shifting back a day
    const utcMidnightMexico = buildGoogleEventBody({
      ...baseEvent,
      startAt: '2026-12-10T00:00:00.000Z',
      endAt: '2026-12-11T00:00:00.000Z',
      timezone: 'America/Mexico_City',
    });
    expect(utcMidnightMexico.start).toEqual({ date: '2026-12-10' });
    expect(utcMidnightMexico.end).toEqual({ date: '2026-12-11' });

    // UTC midnight start + same-day end -> exclusive end.date bumped +1 day
    const utcSameDay = buildGoogleEventBody({
      ...baseEvent,
      startAt: '2026-12-10T00:00:00Z',
      endAt: '2026-12-10T23:59:59.999Z',
      timezone: 'America/Mexico_City',
    });
    expect(utcSameDay.start).toEqual({ date: '2026-12-10' });
    expect(utcSameDay.end).toEqual({ date: '2026-12-11' });

    // Invalid timezone falls back safely to UTC without throwing
    const invalidTz = buildGoogleEventBody({
      ...baseEvent,
      startAt: '2026-12-09T15:00:00.000Z',
      endAt: '2026-12-10T15:00:00.000Z',
      timezone: 'Mars/Olympus_Mons',
    });
    expect(invalidTz.start).toEqual({ date: '2026-12-09' });
    expect(invalidTz.end).toEqual({ date: '2026-12-10' });
  });

  it('reconciles remote deletions on bounded_full while preserving local, other-connection, and out-of-window events, and batches D1 writes', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-reconcile', 'reconcile@cedar.local');

    const encryptedAccess = await encryptSecretToken('rec-access', TEST_TOKEN_KEY);
    const encryptedRefresh = await encryptSecretToken('rec-refresh', TEST_TOKEN_KEY);
    const nowIso = h.getNow().toISOString();
    const expiresLater = new Date(h.getNow().getTime() + 3_600_000).toISOString();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id,
           calendar_name, access_token_encrypted, refresh_token_encrypted, token_expires_at,
           status, created_at, updated_at
         ) VALUES
           ('conn-rec-a', 'user-reconcile', 'google', 'reconcile@cedar.local', 'primary', 'Primary', ?, ?, ?, 'active', ?, ?),
           ('conn-rec-b', 'user-reconcile', 'google', 'reconcile@cedar.local', 'secondary@group.calendar.google.com', 'Secondary', ?, ?, ?, 'active', ?, ?)`,
      )
      .bind(
        encryptedAccess,
        encryptedRefresh,
        expiresLater,
        nowIso,
        nowIso,
        encryptedAccess,
        encryptedRefresh,
        expiresLater,
        nowIso,
        nowIso,
      )
      .run();

    // Seed events:
    // 1. In-window Google event on conn-rec-a MISSING from remote -> MUST be soft-deleted + removed from FTS5
    // 2. In-window Google event on conn-rec-a PRESENT in remote -> preserved
    // 3. Out-of-window PAST Google event on conn-rec-a (< now - 30d) -> preserved
    // 4. Out-of-window FUTURE Google event on conn-rec-a (> now + 180d) -> preserved
    // 5. Local-only non-Google event inside window -> preserved
    // 6. In-window Google event on DIFFERENT connection conn-rec-b -> preserved
    await h.d1
      .prepare(
        `INSERT INTO calendar_events (
           id, user_id, connection_id, title, start_at, end_at, all_day, timezone,
           status, sync_status, provider_id, external_calendar_id, external_event_id,
           external_etag, version, sync_seq, created_at, updated_at
         ) VALUES
           ('evt-missing', 'user-reconcile', 'conn-rec-a', 'Ghost Remote Meeting', '2026-12-10T10:00:00.000Z', '2026-12-10T11:00:00.000Z', 0, 'UTC', 'confirmed', 'synced', 'google', 'primary', 'g-missing-1', '"e1"', 1, 1, ?, ?),
           ('evt-kept', 'user-reconcile', 'conn-rec-a', 'Still Here Meeting', '2026-12-11T10:00:00.000Z', '2026-12-11T11:00:00.000Z', 0, 'UTC', 'confirmed', 'synced', 'google', 'primary', 'g-kept-1', '"e-kept"', 1, 2, ?, ?),
           ('evt-past-window', 'user-reconcile', 'conn-rec-a', 'Old Historical Event', '2026-09-01T10:00:00.000Z', '2026-09-01T11:00:00.000Z', 0, 'UTC', 'confirmed', 'synced', 'google', 'primary', 'g-past-1', '"e-past"', 1, 3, ?, ?),
           ('evt-future-window', 'user-reconcile', 'conn-rec-a', 'Far Future Event', '2027-09-01T10:00:00.000Z', '2027-09-01T11:00:00.000Z', 0, 'UTC', 'confirmed', 'synced', 'google', 'primary', 'g-future-1', '"e-future"', 1, 4, ?, ?),
           ('evt-local-only', 'user-reconcile', NULL, 'Cedar Native Block', '2026-12-12T10:00:00.000Z', '2026-12-12T11:00:00.000Z', 0, 'UTC', 'confirmed', 'local_only', NULL, NULL, NULL, NULL, 1, 5, ?, ?),
           ('evt-other-conn', 'user-reconcile', 'conn-rec-b', 'Secondary Calendar Event', '2026-12-12T14:00:00.000Z', '2026-12-12T15:00:00.000Z', 0, 'UTC', 'confirmed', 'synced', 'google', 'secondary@group.calendar.google.com', 'g-sec-1', '"e-sec"', 1, 6, ?, ?)`,
      )
      .bind(
        nowIso,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
      )
      .run();

    await h.d1
      .prepare(
        `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
         VALUES ('evt-missing', 'user-reconcile', 'event', 'Ghost Remote Meeting', '', '')`,
      )
      .run();

    await h.d1
      .prepare(
        `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
         VALUES ('user-reconcile', 6, ?)`,
      )
      .bind(nowIso)
      .run();

    // Return g-kept-1 plus 20 brand-new events (total > 50 D1 statements) to verify chunked d1.batch
    const remoteItems: Array<Record<string, unknown>> = [
      {
        id: 'g-kept-1',
        etag: '"e-kept"',
        status: 'confirmed',
        summary: 'Still Here Meeting',
        start: { dateTime: '2026-12-11T10:00:00Z' },
        end: { dateTime: '2026-12-11T11:00:00Z' },
      },
    ];
    for (let i = 0; i < 20; i += 1) {
      remoteItems.push({
        id: `g-batch-${i}`,
        etag: `"e-batch-${i}"`,
        status: 'confirmed',
        summary: `Batch Event ${i}`,
        start: { dateTime: `2026-12-15T${String(8 + (i % 10)).padStart(2, '0')}:00:00Z` },
        end: { dateTime: `2026-12-15T${String(9 + (i % 10)).padStart(2, '0')}:00:00Z` },
      });
    }

    h.setFetchHandler((call) => {
      if (call.url.includes('/calendars/primary/events')) {
        return jsonResponse({
          nextSyncToken: 'rec-tok-2',
          items: remoteItems,
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const batchSizes: number[] = [];
    const originalBatch = h.d1.batch.bind(h.d1);
    const batchSpy = vi.spyOn(h.d1, 'batch').mockImplementation(async (stmts) => {
      batchSizes.push(stmts.length);
      return originalBatch(stmts);
    });

    const result = await h.createService().syncConnection('user-reconcile', 'conn-rec-a');
    batchSpy.mockRestore();

    expect(result.fullResyncPerformed).toBe(true);
    expect(result.created).toBe(20);
    expect(result.cancelled).toBe(1);
    expect(result.skipped).toBe(1);

    // 20 creates (80 stmts) + 1 reconciled delete (3 stmts) = 83 stmts -> 2 chunks, each <= 50
    expect(batchSizes.length).toBe(2);
    for (const size of batchSizes) {
      expect(size).toBeLessThanOrEqual(50);
    }

    // Missing in-window event was soft-deleted, sync_seq bumped, and removed from FTS5
    const missingRow = await h.d1
      .prepare('SELECT status, deleted_at, sync_seq FROM calendar_events WHERE id = ?')
      .bind('evt-missing')
      .first<{ status: string; deleted_at: string | null; sync_seq: number }>();
    expect(missingRow?.status).toBe('cancelled');
    expect(missingRow?.deleted_at).not.toBeNull();
    expect(missingRow?.sync_seq).toBeGreaterThan(6);

    const missingFts = await h.d1
      .prepare(
        `SELECT entity_id FROM search_fts WHERE entity_id = 'evt-missing' AND user_id = 'user-reconcile'`,
      )
      .first();
    expect(missingFts).toBeNull();

    // All preserved events remain active (deleted_at IS NULL)
    for (const preservedId of [
      'evt-kept',
      'evt-past-window',
      'evt-future-window',
      'evt-local-only',
      'evt-other-conn',
    ]) {
      const row = await h.d1
        .prepare('SELECT status, deleted_at FROM calendar_events WHERE id = ?')
        .bind(preservedId)
        .first<{ status: string; deleted_at: string | null }>();
      expect(row?.status).toBe('confirmed');
      expect(row?.deleted_at).toBeNull();
    }

    // Every newly created + reconciled row has a strictly unique monotonic sync_seq
    const mutatedSeqRows = await h.d1
      .prepare(
        `SELECT sync_seq FROM calendar_events WHERE user_id = 'user-reconcile' AND sync_seq > 6 ORDER BY sync_seq ASC`,
      )
      .all<{ sync_seq: number }>();
    const seqs = mutatedSeqRows.results.map((r) => r.sync_seq);
    expect(seqs).toHaveLength(21);
    expect(new Set(seqs).size).toBe(21);
    expect(seqs[0]).toBe(7);
    expect(seqs[seqs.length - 1]).toBe(27);
  });

  it('guards markConnectionNeedsReauth and resolveActiveAccessToken with optimistic concurrency against concurrent refresh races', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-race', 'race@cedar.local');

    const staleAccess = await encryptSecretToken('race-stale-access', TEST_TOKEN_KEY);
    const staleRefresh = await encryptSecretToken('race-stale-refresh', TEST_TOKEN_KEY);
    const freshAccess = await encryptSecretToken('race-fresh-access', TEST_TOKEN_KEY);
    const freshRefresh = await encryptSecretToken('race-fresh-refresh', TEST_TOKEN_KEY);
    const t0 = h.getNow().toISOString();
    const expiredAt = new Date(h.getNow().getTime() - 5_000).toISOString();
    const t1 = new Date(h.getNow().getTime() + 500).toISOString();
    const futureExpiry = new Date(h.getNow().getTime() + 3_600_000).toISOString();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id,
           calendar_name, access_token_encrypted, refresh_token_encrypted, token_expires_at,
           status, created_at, updated_at
         ) VALUES ('conn-race-1', 'user-race', 'google', 'race@cedar.local', 'primary', 'Primary', ?, ?, ?, 'active', ?, ?)`,
      )
      .bind(staleAccess, staleRefresh, expiredAt, t0, t0)
      .run();

    // Case 1: Worker A tries to refresh, but while Google responds invalid_grant to the stale token,
    // concurrent Worker B already refreshed the row in D1 (updated_at changed to t1 & status='active').
    h.setFetchHandler(async (call) => {
      if (call.url === 'https://oauth2.googleapis.com/token') {
        await h.d1
          .prepare(
            `UPDATE calendar_connections
             SET access_token_encrypted = ?,
                 refresh_token_encrypted = ?,
                 token_expires_at = ?,
                 status = 'active',
                 updated_at = ?
             WHERE id = 'conn-race-1' AND user_id = 'user-race'`,
          )
          .bind(freshAccess, freshRefresh, futureExpiry, t1)
          .run();

        return jsonResponse(
          { error: 'invalid_grant', error_description: 'Token has been revoked.' },
          400,
        );
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const raceResult = await h.createService().syncConnection('user-race', 'conn-race-1');
    expect(raceResult.status).toBe('active');

    const rowAfterRace = await h.d1
      .prepare(
        'SELECT status, updated_at, access_token_encrypted FROM calendar_connections WHERE id = ?',
      )
      .bind('conn-race-1')
      .first<{ status: string; updated_at: string; access_token_encrypted: string }>();
    expect(rowAfterRace?.status).toBe('active');
    expect(rowAfterRace?.updated_at).toBe(t1);
    expect(
      await decryptSecretToken(rowAfterRace?.access_token_encrypted ?? '', TEST_TOKEN_KEY),
    ).toBe('race-fresh-access');

    // Case 2: Two workers both succeed at refreshing; Worker B's stale UPDATE sees 0 rows affected
    // and re-reads Worker A's persisted token instead of clobbering it.
    await h.d1
      .prepare(
        `UPDATE calendar_connections
         SET access_token_encrypted = ?, token_expires_at = ?, updated_at = ?
         WHERE id = 'conn-race-1'`,
      )
      .bind(staleAccess, expiredAt, t0)
      .run();

    let observedEventsAuthHeader: string | null = null;
    h.setFetchHandler(async (call) => {
      if (call.url === 'https://oauth2.googleapis.com/token') {
        // Simulate Worker A committing freshAccess right before Worker B writes its refresh result
        await h.d1
          .prepare(
            `UPDATE calendar_connections
             SET access_token_encrypted = ?,
                 refresh_token_encrypted = ?,
                 token_expires_at = ?,
                 status = 'active',
                 updated_at = ?
             WHERE id = 'conn-race-1'`,
          )
          .bind(freshAccess, freshRefresh, futureExpiry, t1)
          .run();

        return jsonResponse({
          access_token: 'worker-b-stale-access',
          expires_in: 3600,
          token_type: 'Bearer',
        });
      }
      if (call.url.includes('/events')) {
        observedEventsAuthHeader = call.headers.get('authorization');
        return jsonResponse({ nextSyncToken: 'race-sync-ok', items: [] });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const syncAfterConcurrentRefresh = await h
      .createService()
      .syncConnection('user-race', 'conn-race-1');
    expect(syncAfterConcurrentRefresh.status).toBe('active');
    expect(observedEventsAuthHeader).toBe('Bearer race-fresh-access');

    const finalTokenRow = await h.d1
      .prepare('SELECT access_token_encrypted FROM calendar_connections WHERE id = ?')
      .bind('conn-race-1')
      .first<{ access_token_encrypted: string }>();
    expect(
      await decryptSecretToken(finalTokenRow?.access_token_encrypted ?? '', TEST_TOKEN_KEY),
    ).toBe('race-fresh-access');
  });

  it('lists writable Google calendars and updates selected calendar via GET /:id/calendars and PATCH /:id', async () => {
    // 1. Standalone listCalendars helper queries ?minAccessRole=writer and returns backgroundColor
    let helperObservedUrl = '';
    const helperCalendars = await listCalendars('direct-access-token', {
      fetch: async (input, init) => {
        helperObservedUrl = String(input);
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer direct-access-token');
        return jsonResponse({
          items: [
            {
              id: 'work@group.calendar.google.com',
              summary: 'Work Schedule',
              primary: false,
              accessRole: 'writer',
              timeZone: 'America/Mexico_City',
              backgroundColor: '#16a765',
            },
          ],
        });
      },
    });
    expect(helperObservedUrl).toBe(
      'https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=writer',
    );
    expect(helperCalendars).toEqual([
      {
        id: 'work@group.calendar.google.com',
        summary: 'Work Schedule',
        description: null,
        timeZone: 'America/Mexico_City',
        primary: false,
        accessRole: 'writer',
        backgroundColor: '#16a765',
      },
    ]);

    // 2. Full route integration for GET /v1/calendar/connections/:id/calendars & PATCH /v1/calendar/connections/:id
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-picker', 'picker@cedar.local');
    await seedUser(h.d1, 'user-stranger', 'stranger@cedar.local');

    const staleAccess = await encryptSecretToken('picker-stale-access', TEST_TOKEN_KEY);
    const validRefresh = await encryptSecretToken('picker-refresh', TEST_TOKEN_KEY);
    const nowIso = h.getNow().toISOString();
    const expiringSoon = new Date(h.getNow().getTime() + 15_000).toISOString();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id,
           calendar_name, access_token_encrypted, refresh_token_encrypted, token_expires_at,
           sync_token, watch_channel_id, watch_resource_id, status, created_at, updated_at
         ) VALUES (
           'conn-picker-1', 'user-picker', 'google', 'picker@cedar.local', 'primary',
           'Personal', ?, ?, ?, 'old-primary-sync-token', 'old-chan', 'old-res', 'active', ?, ?
         )`,
      )
      .bind(staleAccess, validRefresh, expiringSoon, nowIso, nowIso)
      .run();

    // Seed an event synced from the old primary calendar
    await h.d1
      .prepare(
        `INSERT INTO calendar_events (
           id, user_id, connection_id, title, start_at, end_at, all_day, timezone,
           status, sync_status, provider_id, external_calendar_id, external_event_id,
           external_etag, version, sync_seq, created_at, updated_at
         ) VALUES (
           'evt-old-primary', 'user-picker', 'conn-picker-1', 'Old Primary Event',
           '2026-12-10T10:00:00.000Z', '2026-12-10T11:00:00.000Z', 0, 'UTC',
           'confirmed', 'synced', 'google', 'primary', 'g-old-primary-1',
           '"e-old"', 1, 1, ?, ?
         )`,
      )
      .bind(nowIso, nowIso)
      .run();

    await h.d1
      .prepare(
        `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
         VALUES ('evt-old-primary', 'user-picker', 'event', 'Old Primary Event', '', '')`,
      )
      .run();

    // Cross-user isolation on GET /:id/calendars and PATCH /:id
    const strangerList = await h.request('/v1/calendar/connections/conn-picker-1/calendars', {
      method: 'GET',
      userId: 'user-stranger',
    });
    expect(strangerList.status).toBe(404);

    const strangerPatch = await h.request('/v1/calendar/connections/conn-picker-1', {
      method: 'PATCH',
      userId: 'user-stranger',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        externalCalendarId: 'work@group.calendar.google.com',
        calendarName: 'Work',
      }),
    });
    expect(strangerPatch.status).toBe(404);

    // Invalid PATCH payload -> 400 VALIDATION_ERROR
    const invalidPatch = await h.request('/v1/calendar/connections/conn-picker-1', {
      method: 'PATCH',
      userId: 'user-picker',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ externalCalendarId: '', calendarName: '' }),
    });
    expect(invalidPatch.status).toBe(400);

    // GET /:id/calendars proactively refreshes expiring token and requests minAccessRole=writer
    let refreshedForList = false;
    let listedUrl = '';
    h.setFetchHandler((call) => {
      if (call.url === 'https://oauth2.googleapis.com/token') {
        refreshedForList = true;
        return jsonResponse({
          access_token: 'picker-fresh-access',
          expires_in: 3600,
          token_type: 'Bearer',
        });
      }
      if (call.url.includes('/users/me/calendarList')) {
        listedUrl = call.url;
        expect(call.headers.get('authorization')).toBe('Bearer picker-fresh-access');
        return jsonResponse({
          items: [
            {
              id: 'work@group.calendar.google.com',
              summary: 'Work Calendar',
              primary: false,
              accessRole: 'writer',
              timeZone: 'America/Mexico_City',
              backgroundColor: '#4986e7',
            },
            {
              id: 'picker@cedar.local',
              summary: 'Personal',
              primary: true,
              accessRole: 'owner',
              timeZone: 'America/Mexico_City',
              backgroundColor: '#9fe1e7',
            },
          ],
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const calendarsRes = await h.request('/v1/calendar/connections/conn-picker-1/calendars', {
      method: 'GET',
      userId: 'user-picker',
    });
    expect(calendarsRes.status).toBe(200);
    expect(refreshedForList).toBe(true);
    expect(listedUrl).toContain('minAccessRole=writer');

    const calendarsBody = (await calendarsRes.json()) as ListConnectionCalendarsResult;
    expect(calendarsBody.calendars).toHaveLength(2);
    for (const cal of calendarsBody.calendars) {
      ExternalCalendarListItemSchema.parse(cal);
    }
    // Primary sorted first
    expect(calendarsBody.calendars[0]?.primary).toBe(true);
    expect(calendarsBody.calendars[1]).toEqual({
      id: 'work@group.calendar.google.com',
      summary: 'Work Calendar',
      primary: false,
      accessRole: 'writer',
      timeZone: 'America/Mexico_City',
      backgroundColor: '#4986e7',
    });

    // PATCH /:id switches calendar, stops old watch, soft-deletes old events, clears sync_token,
    // registers new watch, and triggers bounded_full sync for the new calendar
    let stoppedOldWatch = false;
    let syncedNewCalendarWithFullWindow = false;
    h.setFetchHandler((call) => {
      if (call.url.endsWith('/channels/stop')) {
        stoppedOldWatch = true;
        return new Response(null, { status: 204 });
      }
      if (call.url.includes('/events/watch')) {
        const parsed = JSON.parse(call.body ?? '{}') as { id: string };
        return jsonResponse({
          id: parsed.id,
          resourceId: 'new-work-watch-res',
          expiration: String(h.getNow().getTime() + 7 * 24 * 60 * 60 * 1000),
        });
      }
      if (
        call.url.includes(
          `/calendars/${encodeURIComponent('work@group.calendar.google.com')}/events`,
        )
      ) {
        const parsedUrl = new URL(call.url);
        expect(parsedUrl.searchParams.has('syncToken')).toBe(false);
        expect(parsedUrl.searchParams.get('singleEvents')).toBe('true');
        expect(parsedUrl.searchParams.has('timeMin')).toBe(true);
        expect(parsedUrl.searchParams.has('timeMax')).toBe(true);
        syncedNewCalendarWithFullWindow = true;
        return jsonResponse({
          nextSyncToken: 'work-sync-token-1',
          items: [
            {
              id: 'g-work-evt-1',
              etag: '"e-work-1"',
              status: 'confirmed',
              summary: 'Sprint Planning',
              start: { dateTime: '2026-12-12T16:00:00Z' },
              end: { dateTime: '2026-12-12T17:00:00Z' },
            },
          ],
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const patchRes = await h.request('/v1/calendar/connections/conn-picker-1', {
      method: 'PATCH',
      userId: 'user-picker',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        externalCalendarId: 'work@group.calendar.google.com',
        calendarName: 'Work Calendar',
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(stoppedOldWatch).toBe(true);
    expect(syncedNewCalendarWithFullWindow).toBe(true);

    const updatedConn = CalendarConnectionSummarySchema.parse(await patchRes.json());
    expect(updatedConn.externalCalendarId).toBe('work@group.calendar.google.com');
    expect(updatedConn.calendarName).toBe('Work Calendar');
    expect(updatedConn.lastSyncedAt).not.toBeNull();

    // Old primary calendar event was soft-deleted and removed from FTS5
    const oldEventRow = await h.d1
      .prepare('SELECT status, deleted_at FROM calendar_events WHERE id = ?')
      .bind('evt-old-primary')
      .first<{ status: string; deleted_at: string | null }>();
    expect(oldEventRow?.status).toBe('cancelled');
    expect(oldEventRow?.deleted_at).not.toBeNull();

    const oldFtsRow = await h.d1
      .prepare(`SELECT entity_id FROM search_fts WHERE entity_id = 'evt-old-primary'`)
      .first();
    expect(oldFtsRow).toBeNull();

    // New secondary calendar event is synced and active
    const calService = createCalendarService({ d1: h.d1, now: h.getNow });
    const { events } = await calService.listEvents('user-picker');
    expect(events.map((e) => e.title)).toEqual(['Sprint Planning']);
    expect(events[0]?.externalCalendarId).toBe('work@group.calendar.google.com');
  });

  it('validates X-Goog-Resource-Id on webhooks, flushes failed local deletes/upserts before pull, and guards syncToken persistence with optimistic updated_at', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-hardening', 'hardening@cedar.local');

    const channelSecret = 'wh-resource-secret-987';
    const tokenHash = await hashChannelToken(channelSecret, TEST_TOKEN_KEY);
    const encAccess = await encryptSecretToken('access-hardening', TEST_TOKEN_KEY);
    const encRefresh = await encryptSecretToken('refresh-hardening', TEST_TOKEN_KEY);
    const nowIso = h.getNow().toISOString();
    const expiresLater = new Date(h.getNow().getTime() + 3_600_000).toISOString();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_calendar_id, calendar_name,
           access_token_encrypted, refresh_token_encrypted, token_expires_at,
           sync_token, watch_channel_id, watch_resource_id, watch_channel_token_hash,
           watch_expires_at, status, created_at, updated_at
         ) VALUES (
           'conn-hard-1', 'user-hardening', 'google', 'primary', 'Primary',
           ?, ?, ?, 'tok-initial', 'chan-hard-1', 'res-expected-1', ?, ?, 'active', ?, ?
         )`,
      )
      .bind(encAccess, encRefresh, expiresLater, tokenHash, expiresLater, nowIso, nowIso)
      .run();

    // Seed a locally deleted event whose remote delete failed previously ('failed')
    // AND a locally created event with sync_status = 'pending_push'
    await h.d1
      .prepare(
        `INSERT INTO calendar_events (
           id, user_id, connection_id, title, start_at, end_at, all_day, timezone,
           status, sync_status, provider_id, external_calendar_id, external_event_id,
           external_etag, version, sync_seq, created_at, updated_at, deleted_at
         ) VALUES
           ('evt-del-retry', 'user-hardening', 'conn-hard-1', 'Deleted Locally',
            '2026-12-12T10:00:00.000Z', '2026-12-12T11:00:00.000Z', 0, 'UTC',
            'confirmed', 'failed', 'google', 'primary', 'g-del-1', '"e-del-1"', 2, 1, ?, ?, ?),
           ('evt-upsert-retry', 'user-hardening', 'conn-hard-1', 'Pending Push Event',
            '2026-12-12T12:00:00.000Z', '2026-12-12T13:00:00.000Z', 0, 'UTC',
            'confirmed', 'pending_push', NULL, NULL, NULL, NULL, 1, 2, ?, ?, NULL)`,
      )
      .bind(nowIso, nowIso, nowIso, nowIso, nowIso)
      .run();

    const callOrder: string[] = [];
    h.setFetchHandler((call) => {
      if (call.method === 'DELETE' && call.url.includes('/events/g-del-1')) {
        callOrder.push('DELETE:g-del-1');
        return new Response(null, { status: 204 });
      }
      if (call.method === 'POST' && call.url.includes('/calendars/primary/events')) {
        callOrder.push('POST:upsert-retry');
        return jsonResponse({ id: 'g-upsert-1', etag: '"e-up-1"', status: 'confirmed' });
      }
      if (call.method === 'GET' && call.url.includes('/calendars/primary/events')) {
        callOrder.push('GET:pull');
        return jsonResponse({
          nextSyncToken: 'tok-after-flush',
          items: [],
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    // 1. Mismatched X-Goog-Resource-Id is ignored safely with 200 OK and synced: false
    const mismatchRes = await h.request('/api/calendar/webhooks/google-calendar', {
      method: 'POST',
      headers: {
        'X-Goog-Channel-Id': 'chan-hard-1',
        'X-Goog-Channel-Token': channelSecret,
        'X-Goog-Resource-State': 'exists',
        'X-Goog-Resource-Id': 'res-stale-wrong',
      },
    });
    expect(mismatchRes.status).toBe(200);
    expect(await mismatchRes.json()).toMatchObject({
      received: true,
      synced: false,
      connectionId: 'conn-hard-1',
    });
    expect(callOrder).toHaveLength(0);

    // 2. Matching X-Goog-Resource-Id triggers sync: flushes failed delete & pending_push BEFORE GET pull!
    const matchRes = await h.request('/api/calendar/webhooks/google-calendar', {
      method: 'POST',
      headers: {
        'X-Goog-Channel-Id': 'chan-hard-1',
        'X-Goog-Channel-Token': channelSecret,
        'X-Goog-Resource-State': 'exists',
        'X-Goog-Resource-Id': 'res-expected-1',
      },
    });
    expect(matchRes.status).toBe(200);
    expect(await matchRes.json()).toMatchObject({
      received: true,
      synced: true,
      connectionId: 'conn-hard-1',
    });
    expect(callOrder.indexOf('DELETE:g-del-1')).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf('POST:upsert-retry')).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf('GET:pull')).toBeGreaterThan(callOrder.indexOf('DELETE:g-del-1'));
    expect(callOrder.indexOf('GET:pull')).toBeGreaterThan(callOrder.indexOf('POST:upsert-retry'));

    // Deleted tombstone remains deleted with sync_status='synced', pending_push is now synced
    const delRow = await h.d1
      .prepare('SELECT deleted_at, sync_status FROM calendar_events WHERE id = ?')
      .bind('evt-del-retry')
      .first<{ deleted_at: string | null; sync_status: string }>();
    expect(delRow?.deleted_at).not.toBeNull();
    expect(delRow?.sync_status).toBe('synced');

    const upRow = await h.d1
      .prepare('SELECT external_event_id, sync_status FROM calendar_events WHERE id = ?')
      .bind('evt-upsert-retry')
      .first<{ external_event_id: string | null; sync_status: string }>();
    expect(upRow).toEqual({ external_event_id: 'g-upsert-1', sync_status: 'synced' });

    // 3. Optimistic updated_at guard prevents stale syncToken overwrite when connection row changes concurrently
    h.setFetchHandler(async (call) => {
      if (call.method === 'GET' && call.url.includes('/events')) {
        // Simulate concurrent calendar switch / token update advancing updated_at & clearing sync_token
        await h.d1
          .prepare(
            `UPDATE calendar_connections
             SET sync_token = NULL, updated_at = '2026-12-07T12:59:59.000Z'
             WHERE id = 'conn-hard-1'`,
          )
          .run();
        return jsonResponse({ nextSyncToken: 'stale-sync-token-must-not-win', items: [] });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    await h.createService().syncConnection('user-hardening', 'conn-hard-1');
    const connAfterRace = await h.d1
      .prepare('SELECT sync_token, updated_at FROM calendar_connections WHERE id = ?')
      .bind('conn-hard-1')
      .first<{ sync_token: string | null; updated_at: string }>();
    expect(connAfterRace?.sync_token).toBeNull();
    expect(connAfterRace?.updated_at).toBe('2026-12-07T12:59:59.000Z');
  });

  it('prevents duplicate rows on concurrent webhook pulls across both unique-indexed and non-unique schemas, refreshes expired token before stopWatch, and registers new watch before stopping old watch', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-watch-safe', 'watchsafe@cedar.local');

    const encExpiredAccess = await encryptSecretToken('expired-access-tok', TEST_TOKEN_KEY);
    const encRefresh = await encryptSecretToken('valid-refresh-tok', TEST_TOKEN_KEY);
    const nowIso = h.getNow().toISOString();
    const expiredAt = new Date(h.getNow().getTime() - 60_000).toISOString();
    const watchLater = new Date(h.getNow().getTime() + 5 * 24 * 60 * 60 * 1000).toISOString();

    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_calendar_id, calendar_name,
           access_token_encrypted, refresh_token_encrypted, token_expires_at,
           watch_channel_id, watch_resource_id, watch_expires_at,
           status, created_at, updated_at
         ) VALUES (
           'conn-ws-1', 'user-watch-safe', 'google', 'primary', 'Primary',
           ?, ?, ?, 'old-chan-safe', 'old-res-safe', ?, 'active', ?, ?
         )`,
      )
      .bind(encExpiredAccess, encRefresh, expiredAt, watchLater, nowIso, nowIso)
      .run();

    // 1. Concurrent duplicate webhook pull on unique-indexed schema -> single row, zero errors
    let firstPullYielded = false;
    h.setFetchHandler(async (call) => {
      if (call.url.includes('oauth2.googleapis.com/token')) {
        return jsonResponse({ access_token: 'fresh-access-tok', expires_in: 3600 });
      }
      if (call.method === 'GET' && call.url.includes('/events')) {
        if (!firstPullYielded) {
          firstPullYielded = true;
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        return jsonResponse({
          nextSyncToken: 'tok-dedup-1',
          items: [
            {
              id: 'g-concurrent-evt-1',
              etag: '"etag-c1"',
              status: 'confirmed',
              summary: 'Concurrent Webhook Event',
              start: { dateTime: '2026-12-14T10:00:00Z' },
              end: { dateTime: '2026-12-14T11:00:00Z' },
            },
          ],
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const svc = h.createService();
    await Promise.all([
      svc.syncConnection('user-watch-safe', 'conn-ws-1'),
      svc.syncConnection('user-watch-safe', 'conn-ws-1'),
    ]);

    const countUnique = await h.d1
      .prepare(
        `SELECT COUNT(*) AS count FROM calendar_events WHERE user_id = 'user-watch-safe' AND external_event_id = 'g-concurrent-evt-1'`,
      )
      .first<{ count: number }>();
    expect(Number(countUnique?.count ?? 0)).toBe(1);

    // Also verify compatibility when the partial unique index does NOT exist (pre-existing D1 schema)
    await h.d1.prepare('DROP INDEX IF EXISTS idx_calendar_events_user_conn_external_unique').run();
    firstPullYielded = false;
    h.setFetchHandler(async (call) => {
      if (call.method === 'GET' && call.url.includes('/events')) {
        if (!firstPullYielded) {
          firstPullYielded = true;
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        return jsonResponse({
          nextSyncToken: 'tok-dedup-2',
          items: [
            {
              id: 'g-concurrent-evt-2',
              etag: '"etag-c2"',
              status: 'confirmed',
              summary: 'Pre-existing Schema Event',
              start: { dateTime: '2026-12-15T10:00:00Z' },
              end: { dateTime: '2026-12-15T11:00:00Z' },
            },
          ],
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });
    await Promise.all([
      svc.syncConnection('user-watch-safe', 'conn-ws-1'),
      svc.syncConnection('user-watch-safe', 'conn-ws-1'),
    ]);
    const countPreExisting = await h.d1
      .prepare(
        `SELECT COUNT(*) AS count FROM calendar_events WHERE user_id = 'user-watch-safe' AND external_event_id = 'g-concurrent-evt-2'`,
      )
      .first<{ count: number }>();
    expect(Number(countPreExisting?.count ?? 0)).toBe(1);

    // 2. registerWatchChannel registers NEW watch FIRST; if /events/watch fails transiently, old watch is NOT stopped!
    const watchEvents: string[] = [];
    h.setFetchHandler((call) => {
      if (call.url.includes('/events/watch')) {
        watchEvents.push('registerWatch:fail');
        return jsonResponse({ error: { code: 500, message: 'transient' } }, 500);
      }
      if (call.url.endsWith('/channels/stop')) {
        watchEvents.push('stopWatch');
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });
    await expect(svc.registerWatchChannel('user-watch-safe', 'conn-ws-1')).rejects.toThrow();
    expect(watchEvents).toEqual(['registerWatch:fail']);
    const unchangedWatch = await h.d1
      .prepare('SELECT watch_channel_id, watch_resource_id FROM calendar_connections WHERE id = ?')
      .bind('conn-ws-1')
      .first<{ watch_channel_id: string; watch_resource_id: string }>();
    expect(unchangedWatch).toEqual({
      watch_channel_id: 'old-chan-safe',
      watch_resource_id: 'old-res-safe',
    });

    // When /events/watch succeeds, registerWatch happens BEFORE stopWatch!
    watchEvents.length = 0;
    h.setFetchHandler((call) => {
      if (call.url.includes('/events/watch')) {
        watchEvents.push('registerWatch:ok');
        const parsed = JSON.parse(call.body ?? '{}') as { id: string };
        return jsonResponse({
          id: parsed.id,
          resourceId: 'new-res-safe',
          expiration: String(h.getNow().getTime() + 7 * 24 * 60 * 60 * 1000),
        });
      }
      if (call.url.endsWith('/channels/stop')) {
        watchEvents.push('stopWatch:old');
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });
    const regOk = await svc.registerWatchChannel('user-watch-safe', 'conn-ws-1');
    expect(regOk.status).toBe('active');
    expect(watchEvents).toEqual(['registerWatch:ok', 'stopWatch:old']);

    // 3. disconnectConnection resolves a fresh access token before calling stopWatch when token is expired
    await h.d1
      .prepare(`UPDATE calendar_connections SET token_expires_at = ? WHERE id = 'conn-ws-1'`)
      .bind(expiredAt)
      .run();
    const disconnectCalls: Array<{ step: string; authHeader: string | null }> = [];
    h.setFetchHandler((call) => {
      if (call.url.includes('oauth2.googleapis.com/token')) {
        disconnectCalls.push({ step: 'refresh', authHeader: null });
        return jsonResponse({ access_token: 'fresh-disconnect-access', expires_in: 3600 });
      }
      if (call.url.endsWith('/channels/stop')) {
        disconnectCalls.push({
          step: 'stopWatch',
          authHeader: call.headers.get('authorization'),
        });
        return new Response(null, { status: 204 });
      }
      if (call.url.includes('oauth2.googleapis.com/revoke')) {
        disconnectCalls.push({ step: 'revoke', authHeader: null });
        return new Response(null, { status: 200 });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    });

    const disconnected = await svc.disconnectConnection('user-watch-safe', 'conn-ws-1');
    expect(disconnected).toEqual({ disconnected: true, id: 'conn-ws-1', revoked: true });
    expect(disconnectCalls[0]?.step).toBe('refresh');
    expect(disconnectCalls[1]).toEqual({
      step: 'stopWatch',
      authHeader: 'Bearer fresh-disconnect-access',
    });
    expect(disconnectCalls[2]?.step).toBe('revoke');
  });
});
