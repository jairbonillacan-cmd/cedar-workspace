import { ApiErrorResponseSchema } from '@cedar/domain';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppContextEnv, AppEnv } from '../src/env';
import { parseAllowedOrigins } from '../src/middleware/security';
import {
  type AuthRoutesOptions,
  BETTER_AUTH_PUBLIC_DEFAULT_SECRET,
  GOOGLE_AUTH_SCOPES,
  TURNSTILE_DUMMY_ALWAYS_FAIL_SECRET,
  TURNSTILE_DUMMY_ALWAYS_PASS_SECRET,
  TURNSTILE_SITEVERIFY_URL,
  type TurnstileFetch,
  createAuth,
  createAuthRoutes,
  createInMemoryRateLimiter,
  getClientIp,
  requireAuth,
  verifyTurnstile,
} from '../src/modules/auth';

const TEST_AUTH_SECRET = 'cedar-test-secret-key-for-unit-tests-at-least-32-chars';

function createUnusedBinding<T extends object>(bindingName: string): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      throw new Error(`Unexpected access to unused binding ${bindingName}.${String(prop)}`);
    },
  });
}

function createTestEnv(db: D1Database, overrides: Partial<AppEnv> = {}): AppEnv {
  return {
    DB: db,
    MEDIA_BUCKET: createUnusedBinding<R2Bucket>('MEDIA_BUCKET'),
    USER_HUB: createUnusedBinding<AppEnv['USER_HUB']>('USER_HUB'),
    APP_ENV: 'development',
    API_URL: 'http://localhost:8787',
    WEB_URL: 'http://localhost:5173',
    AI_PRIMARY_MODEL: 'deepseek/deepseek-v4.1-flash',
    AI_FALLBACK_MODEL: 'anthropic/claude-haiku-5.5',
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
    TOKEN_ENCRYPTION_KEY: '',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    OPENROUTER_API_KEY: '',
    TURNSTILE_SECRET_KEY: '',
    VAPID_PUBLIC_KEY: '',
    VAPID_PRIVATE_KEY: '',
    VAPID_SUBJECT: '',
    ...overrides,
  };
}

function createTestApp(authRoutesOptions?: AuthRoutesOptions): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  app.use('*', async (c, next) => {
    c.set('requestId', c.req.header('x-request-id') ?? 'req-test-001');
    await next();
  });

  app.route('/api/auth', createAuthRoutes(authRoutesOptions));

  app.get('/v1/me', requireAuth, (c) => {
    return c.json({
      userId: c.get('userId'),
      userEmail: c.get('userEmail'),
      sessionId: c.get('sessionId'),
    });
  });

  return app;
}

function extractSetCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = response.headers.get('set-cookie');
  return single ? [single] : [];
}

function toCookieHeader(setCookieHeaders: readonly string[]): string {
  return setCookieHeaders
    .map((cookie) => cookie.split(';')[0]?.trim() ?? '')
    .filter((pair) => pair.length > 0)
    .join('; ');
}

interface MePayload {
  userId: string;
  userEmail: string;
  sessionId: string;
}

interface AuthSignUpPayload {
  token: string | null;
  user: {
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
  };
}

describe('Cedar BetterAuth D1 module, Turnstile, rate limiter, and requireAuth', () => {
  const openDbs: TestD1Database[] = [];

  function openDb(): TestD1Database {
    const d1 = createTestD1();
    openDbs.push(d1);
    return d1;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('signs up via email, returns HttpOnly SameSite=Lax cookie, logs dev verification link, and authenticates requireAuth', async () => {
    const db = openDb();
    const env = createTestEnv(db);
    const app = createTestApp();
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const signUpRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          name: 'Ada Cedar',
          email: 'ada@cedar.local',
          password: 'CedarPassword123!',
        }),
      }),
      env,
    );

    expect(signUpRes.status).toBe(200);
    const signUpData = (await signUpRes.json()) as AuthSignUpPayload;
    expect(signUpData.user.email).toBe('ada@cedar.local');
    expect(signUpData.user.emailVerified).toBe(false);
    expect(signUpData.user.id.length).toBeGreaterThan(0);

    const setCookies = extractSetCookies(signUpRes);
    const sessionCookie = setCookies.find((cookie) => cookie.includes('cedar.session_token='));
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toMatch(/HttpOnly/i);
    expect(sessionCookie).toMatch(/SameSite=Lax/i);
    expect(sessionCookie).not.toMatch(/;\s*Secure\b/i);

    const devVerificationLogs = infoSpy.mock.calls
      .map((args) => String(args[0] ?? ''))
      .filter((entry) => entry.includes('auth.email_verification.dev_link'));
    expect(devVerificationLogs).toHaveLength(1);
    const parsedDevLog = JSON.parse(devVerificationLogs[0] ?? '{}') as {
      event?: string;
      userId?: string;
      verificationUrl?: string;
    };
    expect(parsedDevLog.event).toBe('auth.email_verification.dev_link');
    expect(parsedDevLog.userId).toBe(signUpData.user.id);
    expect(parsedDevLog.verificationUrl).toContain('/api/auth/verify-email');
    expect(devVerificationLogs[0]).not.toContain('CedarPassword123!');

    const meRes = await app.fetch(
      new Request('http://localhost:8787/v1/me', {
        method: 'GET',
        headers: {
          cookie: toCookieHeader(setCookies),
        },
      }),
      env,
    );

    expect(meRes.status).toBe(200);
    const meData = (await meRes.json()) as MePayload;
    expect(meData.userId).toBe(signUpData.user.id);
    expect(meData.userEmail).toBe('ada@cedar.local');
    expect(meData.sessionId.length).toBeGreaterThan(0);

    // Following the logged dev verification link marks emailVerified = true in D1
    const verifyRes = await app.fetch(
      new Request(parsedDevLog.verificationUrl ?? '', {
        method: 'GET',
        headers: { origin: 'http://localhost:5173' },
      }),
      env,
    );
    expect(verifyRes.status).toBe(302);
    const verifiedRow = await db
      .prepare('SELECT email_verified FROM user WHERE id = ?')
      .bind(signUpData.user.id)
      .first<{ email_verified: number }>();
    expect(verifiedRow?.email_verified).toBe(1);
  });

  it('sets Secure cookie attribute when API_URL uses HTTPS', async () => {
    const db = openDb();
    const env = createTestEnv(db, {
      APP_ENV: 'production',
      API_URL: 'https://api.cedar.example',
      WEB_URL: 'https://app.cedar.example',
      TURNSTILE_SECRET_KEY: 'live-secret-stub',
    });

    const mockTurnstileFetch: TurnstileFetch = async () =>
      new Response(JSON.stringify({ success: true, hostname: 'app.cedar.example' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const app = createTestApp({ turnstileFetch: mockTurnstileFetch });
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const signUpRes = await app.fetch(
      new Request('https://api.cedar.example/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://app.cedar.example',
          'x-turnstile-token': 'valid-prod-token',
        },
        body: JSON.stringify({
          name: 'Secure User',
          email: 'secure@example.com',
          password: 'CedarPassword123!',
        }),
      }),
      env,
    );

    expect(signUpRes.status).toBe(200);
    const setCookies = extractSetCookies(signUpRes);
    const sessionCookie = setCookies.find((cookie) =>
      cookie.includes('__Secure-cedar.session_token='),
    );
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toMatch(/HttpOnly/i);
    expect(sessionCookie).toMatch(/SameSite=Lax/i);
    expect(sessionCookie).toMatch(/;\s*Secure\b/i);

    // Non-development environments must never emit dev verification links to console
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('returns 401 UNAUTHORIZED matching ApiErrorResponseSchema for missing or invalid session cookies', async () => {
    const db = openDb();
    const env = createTestEnv(db);
    const app = createTestApp();

    const unauthRes = await app.fetch(
      new Request('http://localhost:8787/v1/me', {
        method: 'GET',
        headers: { 'x-request-id': 'req-unauth-42' },
      }),
      env,
    );

    expect(unauthRes.status).toBe(401);
    const unauthBody = ApiErrorResponseSchema.parse(await unauthRes.json());
    expect(unauthBody).toEqual({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required',
        requestId: 'req-unauth-42',
      },
    });

    const invalidCookieRes = await app.fetch(
      new Request('http://localhost:8787/v1/me', {
        method: 'GET',
        headers: {
          cookie: 'cedar.session_token=invalid.tampered.token',
          'x-request-id': 'req-tampered-99',
        },
      }),
      env,
    );

    expect(invalidCookieRes.status).toBe(401);
    const invalidBody = ApiErrorResponseSchema.parse(await invalidCookieRes.json());
    expect(invalidBody.error.code).toBe('UNAUTHORIZED');
    expect(invalidBody.error.requestId).toBe('req-tampered-99');
  });

  it('invalidates the session on sign-out and issues a new session on subsequent sign-in', async () => {
    const db = openDb();
    const env = createTestEnv(db);
    const app = createTestApp();
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const signUpRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          name: 'SignOut User',
          email: 'signout@cedar.local',
          password: 'CedarPassword123!',
        }),
      }),
      env,
    );
    expect(signUpRes.status).toBe(200);
    const initialCookieHeader = toCookieHeader(extractSetCookies(signUpRes));

    const firstMeRes = await app.fetch(
      new Request('http://localhost:8787/v1/me', {
        method: 'GET',
        headers: { cookie: initialCookieHeader },
      }),
      env,
    );
    expect(firstMeRes.status).toBe(200);
    const firstMe = (await firstMeRes.json()) as MePayload;

    const signOutRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-out', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          cookie: initialCookieHeader,
        },
        body: JSON.stringify({}),
      }),
      env,
    );
    expect(signOutRes.status).toBe(200);

    const afterSignOutMeRes = await app.fetch(
      new Request('http://localhost:8787/v1/me', {
        method: 'GET',
        headers: { cookie: initialCookieHeader },
      }),
      env,
    );
    expect(afterSignOutMeRes.status).toBe(401);
    const afterSignOutBody = ApiErrorResponseSchema.parse(await afterSignOutMeRes.json());
    expect(afterSignOutBody.error.code).toBe('UNAUTHORIZED');

    const signInRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          email: 'signout@cedar.local',
          password: 'CedarPassword123!',
        }),
      }),
      env,
    );
    expect(signInRes.status).toBe(200);
    const freshCookieHeader = toCookieHeader(extractSetCookies(signInRes));

    const secondMeRes = await app.fetch(
      new Request('http://localhost:8787/v1/me', {
        method: 'GET',
        headers: { cookie: freshCookieHeader },
      }),
      env,
    );
    expect(secondMeRes.status).toBe(200);
    const secondMe = (await secondMeRes.json()) as MePayload;
    expect(secondMe.userId).toBe(firstMe.userId);
    expect(secondMe.sessionId).not.toBe(firstMe.sessionId);
  });

  it('strictly isolates userIds and sessions across two distinct users', async () => {
    const db = openDb();
    const env = createTestEnv(db);
    const app = createTestApp();
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const aliceSignUp = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          name: 'Alice Cedar',
          email: 'alice@cedar.local',
          password: 'AlicePassword123!',
        }),
      }),
      env,
    );
    expect(aliceSignUp.status).toBe(200);
    const aliceCookie = toCookieHeader(extractSetCookies(aliceSignUp));

    const bobSignUp = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          name: 'Bob Example',
          email: 'bob@example.com',
          password: 'BobPassword123!',
        }),
      }),
      env,
    );
    expect(bobSignUp.status).toBe(200);
    const bobCookie = toCookieHeader(extractSetCookies(bobSignUp));

    const [aliceMeRes, bobMeRes] = await Promise.all([
      app.fetch(
        new Request('http://localhost:8787/v1/me', {
          headers: { cookie: aliceCookie },
        }),
        env,
      ),
      app.fetch(
        new Request('http://localhost:8787/v1/me', {
          headers: { cookie: bobCookie },
        }),
        env,
      ),
    ]);

    expect(aliceMeRes.status).toBe(200);
    expect(bobMeRes.status).toBe(200);

    const aliceMe = (await aliceMeRes.json()) as MePayload;
    const bobMe = (await bobMeRes.json()) as MePayload;

    expect(aliceMe.userId).not.toBe(bobMe.userId);
    expect(aliceMe.sessionId).not.toBe(bobMe.sessionId);
    expect(aliceMe.userEmail).toBe('alice@cedar.local');
    expect(bobMe.userEmail).toBe('bob@example.com');

    // Signing out Alice must not affect Bob's session
    const aliceSignOut = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-out', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          cookie: aliceCookie,
        },
        body: JSON.stringify({}),
      }),
      env,
    );
    expect(aliceSignOut.status).toBe(200);

    const bobStillValid = await app.fetch(
      new Request('http://localhost:8787/v1/me', {
        headers: { cookie: bobCookie },
      }),
      env,
    );
    expect(bobStillValid.status).toBe(200);
    const bobStillData = (await bobStillValid.json()) as MePayload;
    expect(bobStillData.userId).toBe(bobMe.userId);
  });

  it('enforces Turnstile on sign-up and sign-in via X-Turnstile-Token header or cloned JSON body without consuming stream', async () => {
    const db = openDb();
    const passEnv = createTestEnv(db, {
      TURNSTILE_SECRET_KEY: TURNSTILE_DUMMY_ALWAYS_PASS_SECRET,
    });
    const failEnv = createTestEnv(db, {
      TURNSTILE_SECRET_KEY: TURNSTILE_DUMMY_ALWAYS_FAIL_SECRET,
    });
    const app = createTestApp();
    vi.spyOn(console, 'info').mockImplementation(() => {});

    // Missing token on sign-up -> 403 TURNSTILE_FAILED
    const missingTokenSignUp = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          name: 'Blocked User',
          email: 'blocked@cedar.local',
          password: 'CedarPassword123!',
        }),
      }),
      passEnv,
    );
    expect(missingTokenSignUp.status).toBe(403);
    const missingBody = ApiErrorResponseSchema.parse(await missingTokenSignUp.json());
    expect(missingBody.error.code).toBe('TURNSTILE_FAILED');

    // Always-fail dummy secret rejects even with non-empty token -> 403 TURNSTILE_FAILED
    const failingSecretSignUp = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          'x-turnstile-token': 'dummy-token',
        },
        body: JSON.stringify({
          name: 'Failing User',
          email: 'failing@cedar.local',
          password: 'CedarPassword123!',
        }),
      }),
      failEnv,
    );
    expect(failingSecretSignUp.status).toBe(403);
    const failBody = ApiErrorResponseSchema.parse(await failingSecretSignUp.json());
    expect(failBody.error.code).toBe('TURNSTILE_FAILED');

    // Valid token in X-Turnstile-Token header allows sign-up
    const headerTokenSignUp = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          'x-turnstile-token': 'turnstile-pass-token',
        },
        body: JSON.stringify({
          name: 'Verified Human',
          email: 'human@cedar.local',
          password: 'CedarPassword123!',
        }),
      }),
      passEnv,
    );
    expect(headerTokenSignUp.status).toBe(200);

    // Missing token on sign-in -> 403 TURNSTILE_FAILED
    const missingTokenSignIn = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          email: 'human@cedar.local',
          password: 'CedarPassword123!',
        }),
      }),
      passEnv,
    );
    expect(missingTokenSignIn.status).toBe(403);
    expect(ApiErrorResponseSchema.parse(await missingTokenSignIn.json()).error.code).toBe(
      'TURNSTILE_FAILED',
    );

    // Valid token inside JSON body (cloned without consuming original stream) allows sign-in
    const bodyTokenSignIn = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          email: 'human@cedar.local',
          password: 'CedarPassword123!',
          turnstileToken: 'turnstile-body-token',
        }),
      }),
      passEnv,
    );
    expect(bodyTokenSignIn.status).toBe(200);
    expect(toCookieHeader(extractSetCookies(bodyTokenSignIn))).toContain('cedar.session_token=');
  });

  it('verifies Turnstile siteverify POST payload and fails closed on errors', async () => {
    // Development with unset secret allows gracefully
    expect(await verifyTurnstile(undefined, { APP_ENV: 'development' })).toBe(true);

    // Production with unset secret fails closed
    expect(await verifyTurnstile('any-token', { APP_ENV: 'production' })).toBe(false);

    // Empty token when secret is set fails closed even in development
    expect(
      await verifyTurnstile('', {
        APP_ENV: 'development',
        TURNSTILE_SECRET_KEY: TURNSTILE_DUMMY_ALWAYS_PASS_SECRET,
      }),
    ).toBe(false);

    // Production / custom secret POSTs form data to siteverify
    const capturedCalls: Array<{ url: string; method?: string; body?: string }> = [];
    const successFetch: TurnstileFetch = async (input, init) => {
      capturedCalls.push({
        url: String(input),
        method: init?.method,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const verified = await verifyTurnstile(
      'cf-token-xyz',
      { APP_ENV: 'production', TURNSTILE_SECRET_KEY: 'custom-prod-secret' },
      '198.51.100.7',
      successFetch,
    );
    expect(verified).toBe(true);
    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0]?.url).toBe(TURNSTILE_SITEVERIFY_URL);
    expect(capturedCalls[0]?.method).toBe('POST');
    const params = new URLSearchParams(capturedCalls[0]?.body ?? '');
    expect(params.get('secret')).toBe('custom-prod-secret');
    expect(params.get('response')).toBe('cf-token-xyz');
    expect(params.get('remoteip')).toBe('198.51.100.7');

    // Non-200 or success:false or network exception all fail closed
    const rejectFetch: TurnstileFetch = async () =>
      new Response(JSON.stringify({ success: false }), { status: 200 });
    expect(
      await verifyTurnstile(
        'bad-token',
        { APP_ENV: 'production', TURNSTILE_SECRET_KEY: 'custom-prod-secret' },
        undefined,
        rejectFetch,
      ),
    ).toBe(false);

    const serverErrorFetch: TurnstileFetch = async () => new Response('error', { status: 500 });
    expect(
      await verifyTurnstile(
        'any-token',
        { APP_ENV: 'production', TURNSTILE_SECRET_KEY: 'custom-prod-secret' },
        undefined,
        serverErrorFetch,
      ),
    ).toBe(false);

    const throwingFetch: TurnstileFetch = async () => {
      throw new Error('network unreachable');
    };
    expect(
      await verifyTurnstile(
        'any-token',
        { APP_ENV: 'production', TURNSTILE_SECRET_KEY: 'custom-prod-secret' },
        undefined,
        throwingFetch,
      ),
    ).toBe(false);
  });

  it('rate limits auth mutations per IP with 429 RATE_LIMITED, Retry-After header, and sliding window reset', async () => {
    const db = openDb();
    const env = createTestEnv(db);
    let nowMs = 1_700_000_000_000;
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const app = createTestApp({
      rateLimitWindowMs: 60_000,
      rateLimitMaxRequests: 3,
      now: () => nowMs,
    });

    const makeSignInAttempt = (ip: string) =>
      app.fetch(
        new Request('http://localhost:8787/api/auth/sign-in/email', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:5173',
            'cf-connecting-ip': ip,
            'x-request-id': 'req-rl-check',
          },
          body: JSON.stringify({
            email: 'missing@cedar.local',
            password: 'WrongPassword123!',
          }),
        }),
        env,
      );

    // First 3 requests pass the rate limiter (BetterAuth responds 401 for unknown user)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await makeSignInAttempt('203.0.113.10');
      expect(res.status).not.toBe(429);
      nowMs += 1_000;
    }

    // 4th request within the 60s window hits 429 RATE_LIMITED
    const limitedRes = await makeSignInAttempt('203.0.113.10');
    expect(limitedRes.status).toBe(429);
    const retryAfter = limitedRes.headers.get('retry-after');
    expect(retryAfter).not.toBeNull();
    expect(Number(retryAfter)).toBeGreaterThan(0);
    expect(Number(retryAfter)).toBeLessThanOrEqual(60);

    const limitedBody = ApiErrorResponseSchema.parse(await limitedRes.json());
    expect(limitedBody.error.code).toBe('RATE_LIMITED');
    expect(limitedBody.error.requestId).toBe('req-rl-check');

    // Different IP is unaffected
    const otherIpRes = await makeSignInAttempt('203.0.113.99');
    expect(otherIpRes.status).not.toBe(429);

    // Advancing clock beyond sliding window clears old timestamps
    nowMs += 60_001;
    const afterWindowRes = await makeSignInAttempt('203.0.113.10');
    expect(afterWindowRes.status).not.toBe(429);
  });

  it('supports standalone createInMemoryRateLimiter middleware directly', async () => {
    const db = openDb();
    const env = createTestEnv(db);
    let nowMs = 5_000;

    const app = new Hono<AppContextEnv>();
    app.use('*', async (c, next) => {
      c.set('requestId', 'req-standalone-rl');
      await next();
    });
    app.post(
      '/limited',
      createInMemoryRateLimiter({ windowMs: 10_000, maxRequests: 2, now: () => nowMs }),
      (c) => c.json({ ok: true }),
    );

    const hit = () =>
      app.fetch(
        new Request('http://localhost:8787/limited', {
          method: 'POST',
          headers: { 'x-forwarded-for': '198.51.100.2, 10.0.0.1' },
        }),
        env,
      );

    expect((await hit()).status).toBe(200);
    expect((await hit()).status).toBe(200);

    const blocked = await hit();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('10');
    expect(ApiErrorResponseSchema.parse(await blocked.json()).error.code).toBe('RATE_LIMITED');

    nowMs += 10_001;
    expect((await hit()).status).toBe(200);
  });

  it('configures Google social provider with ONLY minimal auth scopes (no calendar scopes)', async () => {
    const db = openDb();
    const env = createTestEnv(db, {
      GOOGLE_CLIENT_ID: 'cedar-test-google-client-id',
      GOOGLE_CLIENT_SECRET: 'cedar-test-google-client-secret',
    });
    const app = createTestApp();

    const socialRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-in/social', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          provider: 'google',
          disableRedirect: true,
        }),
      }),
      env,
    );

    expect(socialRes.status).toBe(200);
    const payload = (await socialRes.json()) as { url?: string };
    expect(payload.url).toBeDefined();

    const authUrl = new URL(payload.url ?? '');
    expect(authUrl.origin).toBe('https://accounts.google.com');
    const requestedScopes = (authUrl.searchParams.get('scope') ?? '')
      .split(/\s+/)
      .filter((scope) => scope.length > 0)
      .sort();
    expect(requestedScopes).toEqual([...GOOGLE_AUTH_SCOPES].sort());
    expect(requestedScopes.some((scope) => scope.includes('calendar'))).toBe(false);
    expect(authUrl.searchParams.get('include_granted_scopes')).toBeNull();
  });

  it('throws a fatal configuration error when BETTER_AUTH_SECRET is missing, < 32 chars, or the public default secret', () => {
    const db = openDb();

    for (const invalidSecret of [
      undefined,
      '',
      '   ',
      'too-short-secret-only-31-chars!',
      BETTER_AUTH_PUBLIC_DEFAULT_SECRET,
    ]) {
      const env = createTestEnv(db, {
        BETTER_AUTH_SECRET: invalidSecret,
      });
      expect(() => createAuth(env)).toThrow(/BETTER_AUTH_SECRET/);
    }

    // Valid 32+ char non-default secret succeeds
    const validEnv = createTestEnv(db, {
      BETTER_AUTH_SECRET: 'cedar-valid-32-character-nondefault-secret!!',
    });
    expect(() => createAuth(validEnv)).not.toThrow();
  });

  it('fails closed when APP_ENV is unset or production (Turnstile, dev email logging, and localhost origin fallback)', async () => {
    const db = openDb();

    // 1. Turnstile fails closed when APP_ENV is unset and secret is missing
    expect(await verifyTurnstile(undefined, {})).toBe(false);
    expect(await verifyTurnstile('any-token', {})).toBe(false);

    // Unset APP_ENV does NOT treat Cloudflare dummy always-pass secret as a local bypass
    let siteverifyCalls = 0;
    const rejectingFetch: TurnstileFetch = async () => {
      siteverifyCalls += 1;
      return new Response(JSON.stringify({ success: false }), { status: 200 });
    };
    expect(
      await verifyTurnstile(
        'dummy-token',
        { TURNSTILE_SECRET_KEY: TURNSTILE_DUMMY_ALWAYS_PASS_SECRET },
        undefined,
        rejectingFetch,
      ),
    ).toBe(false);
    expect(siteverifyCalls).toBe(1);

    // 2. parseAllowedOrigins disallows localhost fallback when APP_ENV is unset or production
    expect(Array.from(parseAllowedOrigins(undefined, undefined))).toEqual([]);
    expect(Array.from(parseAllowedOrigins(undefined, 'production'))).toEqual([]);
    expect(Array.from(parseAllowedOrigins('', 'staging'))).toEqual([]);
    expect(Array.from(parseAllowedOrigins(undefined, 'development'))).toEqual([
      'http://localhost:5173',
    ]);

    // Comma-separated WEB_URL origins are split and normalized for BetterAuth + CORS
    const multiOrigins = Array.from(
      parseAllowedOrigins('https://app.cedar.example, https://preview.cedar.example', 'production'),
    );
    expect(multiOrigins).toEqual(['https://app.cedar.example', 'https://preview.cedar.example']);

    // 3. Unset APP_ENV in createAuth does NOT emit dev verification links and trusts comma-separated origins
    const envUnsetAppEnv = createTestEnv(db, {
      APP_ENV: undefined,
      API_URL: 'https://api.cedar.example',
      WEB_URL: 'https://app.cedar.example, https://preview.cedar.example',
      TURNSTILE_SECRET_KEY: 'live-secret-stub',
    });
    const okTurnstileFetch: TurnstileFetch = async () =>
      new Response(JSON.stringify({ success: true, hostname: 'preview.cedar.example' }), {
        status: 200,
      });
    const app = createTestApp({ turnstileFetch: okTurnstileFetch });
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const signUpRes = await app.fetch(
      new Request('https://api.cedar.example/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://preview.cedar.example',
          'x-turnstile-token': 'valid-token',
        },
        body: JSON.stringify({
          name: 'Multi Origin User',
          email: 'multi@example.com',
          password: 'CedarPassword123!',
        }),
      }),
      envUnsetAppEnv,
    );
    expect(signUpRes.status).toBe(200);
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('rate limits ALL POST /api/auth/* routes, requires Turnstile on send-verification-email, restricts IP fallback to dev, and refreshes LRU order', async () => {
    const db = openDb();
    const nowMs = 1_700_000_000_000;

    // 1. getClientIp ignores x-forwarded-for / x-real-ip outside development
    const spoofedHeaders = new Headers({
      'x-forwarded-for': '203.0.113.55',
      'x-real-ip': '203.0.113.66',
    });
    expect(getClientIp(spoofedHeaders, 'production')).toBe('unknown');
    expect(getClientIp(spoofedHeaders, undefined)).toBe('unknown');
    expect(getClientIp(spoofedHeaders, 'development')).toBe('203.0.113.55');

    const cfHeaders = new Headers({
      'cf-connecting-ip': '198.51.100.42',
      'x-forwarded-for': '203.0.113.55',
    });
    expect(getClientIp(cfHeaders, 'production')).toBe('198.51.100.42');

    // 2. POST /api/auth/sign-in/social is rate-limited
    const socialEnv = createTestEnv(db, {
      GOOGLE_CLIENT_ID: 'cedar-test-google-client-id',
      GOOGLE_CLIENT_SECRET: 'cedar-test-google-client-secret',
    });
    const app = createTestApp({
      rateLimitWindowMs: 60_000,
      rateLimitMaxRequests: 2,
      now: () => nowMs,
    });

    const hitSocial = () =>
      app.fetch(
        new Request('http://localhost:8787/api/auth/sign-in/social', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:5173',
            'cf-connecting-ip': '198.51.100.88',
          },
          body: JSON.stringify({ provider: 'google', disableRedirect: true }),
        }),
        socialEnv,
      );

    expect((await hitSocial()).status).toBe(200);
    expect((await hitSocial()).status).toBe(200);
    const limitedSocial = await hitSocial();
    expect(limitedSocial.status).toBe(429);
    expect(ApiErrorResponseSchema.parse(await limitedSocial.json()).error.code).toBe(
      'RATE_LIMITED',
    );

    // 3. POST /api/auth/send-verification-email requires Turnstile
    const turnstileEnv = createTestEnv(db, {
      TURNSTILE_SECRET_KEY: TURNSTILE_DUMMY_ALWAYS_PASS_SECRET,
    });
    const sendVerifyNoToken = await app.fetch(
      new Request('http://localhost:8787/api/auth/send-verification-email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          'cf-connecting-ip': '198.51.100.99',
        },
        body: JSON.stringify({ email: 'ada@cedar.local' }),
      }),
      turnstileEnv,
    );
    expect(sendVerifyNoToken.status).toBe(403);
    expect(ApiErrorResponseSchema.parse(await sendVerifyNoToken.json()).error.code).toBe(
      'TURNSTILE_FAILED',
    );

    // 4. LRU eviction keeps actively throttled keys instead of evicting them FIFO
    const lruApp = new Hono<AppContextEnv>();
    lruApp.use('*', async (c, next) => {
      c.set('requestId', 'req-lru');
      await next();
    });
    lruApp.post(
      '/limited',
      createInMemoryRateLimiter({
        windowMs: 60_000,
        maxRequests: 1,
        maxKeys: 2,
        now: () => nowMs,
      }),
      (c) => c.json({ ok: true }),
    );

    const envProd = createTestEnv(db, { APP_ENV: 'production' });
    const hitIp = (ip: string) =>
      lruApp.fetch(
        new Request('http://localhost:8787/limited', {
          method: 'POST',
          headers: { 'cf-connecting-ip': ip },
        }),
        envProd,
      );

    // Fill cache with IP A (oldest) and IP B (newer)
    expect((await hitIp('198.51.100.1')).status).toBe(200);
    expect((await hitIp('198.51.100.2')).status).toBe(200);

    // Hit IP A again -> 429 AND refreshes IP A to most-recently-used (making IP B the LRU key!)
    expect((await hitIp('198.51.100.1')).status).toBe(429);

    // Introduce IP C -> must evict IP B (LRU), NOT actively throttled IP A!
    expect((await hitIp('198.51.100.3')).status).toBe(200);

    // IP A must STILL be rate-limited (429)!
    expect((await hitIp('198.51.100.1')).status).toBe(429);
  });

  it('returns 503 Service temporarily unavailable on transient getSession failure without logging user out (401)', async () => {
    const db = openDb();
    const healthyEnv = createTestEnv(db);
    const app = createTestApp();
    vi.spyOn(console, 'info').mockImplementation(() => {});

    // Sign up first to obtain a valid signed session cookie
    const signUpRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          name: 'Outage User',
          email: 'outage@cedar.local',
          password: 'CedarPassword123!',
        }),
      }),
      healthyEnv,
    );
    expect(signUpRes.status).toBe(200);
    const validCookieHeader = toCookieHeader(extractSetCookies(signUpRes));

    // Now simulate a transient D1 outage during session lookup
    const brokenD1 = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'prepare' || prop === 'batch' || prop === 'exec') {
          return () => {
            throw new Error('D1 transient network outage');
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as D1Database;

    const brokenEnv = createTestEnv(brokenD1);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await app.fetch(
      new Request('http://localhost:8787/v1/me', {
        method: 'GET',
        headers: {
          cookie: validCookieHeader,
          'x-request-id': 'req-transient-503',
        },
      }),
      brokenEnv,
    );

    expect(res.status).toBe(503);
    const body = ApiErrorResponseSchema.parse(await res.json());
    expect(body).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Service temporarily unavailable',
        requestId: 'req-transient-503',
      },
    });
    expect(errorSpy).toHaveBeenCalled();
  });

  it('closes active UserHubDO WebSockets with code 4401 on POST /api/auth/sign-out', async () => {
    const db = openDb();
    const closeWebSockets = vi.fn(async (_reason?: string, _code?: number) => ({ closedCount: 2 }));
    const getByName = vi.fn(() => ({ closeWebSockets }));
    const env = createTestEnv(db, {
      USER_HUB: { getByName } as unknown as AppEnv['USER_HUB'],
    });
    const app = createTestApp();
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const signUpRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          name: 'Ws SignOut User',
          email: 'wssignout@cedar.local',
          password: 'CedarPassword123!',
        }),
      }),
      env,
    );
    expect(signUpRes.status).toBe(200);
    const signUpData = (await signUpRes.json()) as AuthSignUpPayload;
    const cookieHeader = toCookieHeader(extractSetCookies(signUpRes));

    const waitUntilPromises: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    const signOutRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-out', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          cookie: cookieHeader,
        },
        body: JSON.stringify({}),
      }),
      env,
      executionCtx,
    );
    expect(signOutRes.status).toBe(200);

    await Promise.all(waitUntilPromises);
    expect(waitUntilPromises).toHaveLength(1);
    expect(getByName).toHaveBeenCalledWith(signUpData.user.id);
    expect(closeWebSockets).toHaveBeenCalledWith('Signed out', 4401);
  });

  it('tears down ONLY the signed-out session WebSockets on POST /api/auth/sign-out when closeWebSocketsForSession is available', async () => {
    const db = openDb();
    const closeWebSockets = vi.fn(async (_reason?: string, _code?: number) => ({ closedCount: 0 }));
    const closeWebSocketsForSession = vi.fn(
      async (_sessionId: string, _reason?: string, _code?: number) => ({ closedCount: 1 }),
    );
    const getByName = vi.fn(() => ({ closeWebSockets, closeWebSocketsForSession }));
    const env = createTestEnv(db, {
      USER_HUB: { getByName } as unknown as AppEnv['USER_HUB'],
    });
    const app = createTestApp();
    vi.spyOn(console, 'info').mockImplementation(() => {});

    // Create user (Device 1 session)
    const signUpRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
        body: JSON.stringify({
          name: 'Multi Device User',
          email: 'multidevice@cedar.local',
          password: 'CedarPassword123!',
        }),
      }),
      env,
    );
    expect(signUpRes.status).toBe(200);
    const device1Cookie = toCookieHeader(extractSetCookies(signUpRes));
    const device1Me = (await (
      await app.fetch(
        new Request('http://localhost:8787/v1/me', { headers: { cookie: device1Cookie } }),
        env,
      )
    ).json()) as MePayload;

    // Sign in from Device 2 (second concurrent session)
    const signInRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
        body: JSON.stringify({
          email: 'multidevice@cedar.local',
          password: 'CedarPassword123!',
        }),
      }),
      env,
    );
    expect(signInRes.status).toBe(200);
    const device2Cookie = toCookieHeader(extractSetCookies(signInRes));

    const waitUntilPromises: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    // Device 1 signs out -> ONLY device1Me.sessionId WS is closed; Device 2 remains signed in
    const signOutRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-out', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          cookie: device1Cookie,
        },
        body: JSON.stringify({}),
      }),
      env,
      executionCtx,
    );
    expect(signOutRes.status).toBe(200);
    await Promise.all(waitUntilPromises);

    expect(getByName).toHaveBeenCalledWith(device1Me.userId);
    expect(closeWebSocketsForSession).toHaveBeenCalledWith(device1Me.sessionId, 'Signed out', 4401);
    expect(closeWebSockets).not.toHaveBeenCalled();

    const device2MeRes = await app.fetch(
      new Request('http://localhost:8787/v1/me', { headers: { cookie: device2Cookie } }),
      env,
    );
    expect(device2MeRes.status).toBe(200);
  });

  it('revokes sessions on password reset and tears down affected WebSockets on reset-password, change-password, revoke-sessions, revoke-other-sessions, and revoke-session', async () => {
    const db = openDb();
    const closeWebSockets = vi.fn(async (_reason?: string, _code?: number) => ({ closedCount: 2 }));
    const closeWebSocketsForSession = vi.fn(
      async (_sessionId: string, _reason?: string, _code?: number) => ({ closedCount: 1 }),
    );
    const closeOtherWebSockets = vi.fn(
      async (_exceptSessionId: string, _reason?: string, _code?: number) => ({ closedCount: 1 }),
    );
    const getByName = vi.fn(() => ({
      closeWebSockets,
      closeWebSocketsForSession,
      closeOtherWebSockets,
    }));
    const env = createTestEnv(db, {
      USER_HUB: { getByName } as unknown as AppEnv['USER_HUB'],
    });
    const app = createTestApp({ rateLimitMaxRequests: 100 });
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const waitUntilPromises: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    const flushWaitUntil = async () => {
      await Promise.all(waitUntilPromises.splice(0, waitUntilPromises.length));
    };

    const signUpRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
        body: JSON.stringify({
          name: 'Session Control User',
          email: 'sessions@cedar.local',
          password: 'InitialPassword123!',
        }),
      }),
      env,
    );
    expect(signUpRes.status).toBe(200);
    const session1Cookie = toCookieHeader(extractSetCookies(signUpRes));
    const session1Me = (await (
      await app.fetch(
        new Request('http://localhost:8787/v1/me', { headers: { cookie: session1Cookie } }),
        env,
      )
    ).json()) as MePayload;

    const signIn2 = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
        body: JSON.stringify({
          email: 'sessions@cedar.local',
          password: 'InitialPassword123!',
        }),
      }),
      env,
    );
    expect(signIn2.status).toBe(200);
    const session2Cookie = toCookieHeader(extractSetCookies(signIn2));
    const session2Me = (await (
      await app.fetch(
        new Request('http://localhost:8787/v1/me', { headers: { cookie: session2Cookie } }),
        env,
      )
    ).json()) as MePayload;

    // 1. POST /api/auth/revoke-session maps token -> target sessionId and closes ONLY that session
    const session2Row = await db
      .prepare('SELECT token FROM session WHERE id = ?')
      .bind(session2Me.sessionId)
      .first<{ token: string }>();
    expect(session2Row?.token).toBeTruthy();

    const revokeOneRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/revoke-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          cookie: session1Cookie,
        },
        body: JSON.stringify({ token: session2Row?.token }),
      }),
      env,
      executionCtx,
    );
    expect(revokeOneRes.status).toBe(200);
    await flushWaitUntil();
    expect(closeWebSocketsForSession).toHaveBeenCalledWith(
      session2Me.sessionId,
      'Session revoked',
      4401,
    );
    expect(closeWebSockets).not.toHaveBeenCalled();

    // Unknown token on /revoke-session falls back to closeWebSockets()
    closeWebSocketsForSession.mockClear();
    closeWebSockets.mockClear();
    const revokeUnknownRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/revoke-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          cookie: session1Cookie,
        },
        body: JSON.stringify({ token: 'unmapped-token-xyz' }),
      }),
      env,
      executionCtx,
    );
    expect(revokeUnknownRes.status).toBe(200);
    await flushWaitUntil();
    expect(closeWebSockets).toHaveBeenCalledWith('Session revoked', 4401);

    // 2. POST /api/auth/revoke-other-sessions calls closeOtherWebSockets(currentSessionId)
    closeOtherWebSockets.mockClear();
    closeWebSockets.mockClear();
    const revokeOtherRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/revoke-other-sessions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          cookie: session1Cookie,
        },
        body: JSON.stringify({}),
      }),
      env,
      executionCtx,
    );
    expect(revokeOtherRes.status).toBe(200);
    await flushWaitUntil();
    expect(closeOtherWebSockets).toHaveBeenCalledWith(
      session1Me.sessionId,
      'Other sessions revoked',
      4401,
    );
    expect(closeWebSockets).not.toHaveBeenCalled();

    // 3. POST /api/auth/change-password with revokeOtherSessions: false skips WS teardown
    closeOtherWebSockets.mockClear();
    closeWebSockets.mockClear();
    const changePwKeepRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/change-password', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          cookie: session1Cookie,
        },
        body: JSON.stringify({
          currentPassword: 'InitialPassword123!',
          newPassword: 'UpdatedPassword123!',
          revokeOtherSessions: false,
        }),
      }),
      env,
      executionCtx,
    );
    expect(changePwKeepRes.status).toBe(200);
    await flushWaitUntil();
    expect(closeOtherWebSockets).not.toHaveBeenCalled();
    expect(closeWebSockets).not.toHaveBeenCalled();

    // POST /api/auth/change-password with revokeOtherSessions: true calls closeOtherWebSockets(currentSessionId)
    const changePwRevokeRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/change-password', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          cookie: session1Cookie,
        },
        body: JSON.stringify({
          currentPassword: 'UpdatedPassword123!',
          newPassword: 'RotatedPassword123!',
          revokeOtherSessions: true,
        }),
      }),
      env,
      executionCtx,
    );
    expect(changePwRevokeRes.status).toBe(200);
    const rotatedCookie = toCookieHeader(extractSetCookies(changePwRevokeRes));
    await flushWaitUntil();
    expect(closeOtherWebSockets).toHaveBeenCalledWith(
      session1Me.sessionId,
      'Password changed',
      4401,
    );

    // 4. POST /api/auth/revoke-sessions calls closeWebSockets('Sessions revoked', 4401)
    closeWebSockets.mockClear();
    const revokeAllRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/revoke-sessions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          cookie: rotatedCookie,
        },
        body: JSON.stringify({}),
      }),
      env,
      executionCtx,
    );
    expect(revokeAllRes.status).toBe(200);
    await flushWaitUntil();
    expect(closeWebSockets).toHaveBeenCalledWith('Sessions revoked', 4401);

    // 5. POST /api/auth/reset-password revokes ALL active D1 sessions (revokeSessionsOnPasswordReset: true)
    // AND closes ALL WebSockets via verification token lookup even when caller has NO session cookie!
    const freshSignIn = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
        body: JSON.stringify({
          email: 'sessions@cedar.local',
          password: 'RotatedPassword123!',
        }),
      }),
      env,
    );
    expect(freshSignIn.status).toBe(200);
    const activeBeforeResetCookie = toCookieHeader(extractSetCookies(freshSignIn));

    const resetToken = 'reset-tok-verify-ws-revocation';
    const nowMs = Date.now();
    await db
      .prepare(
        `INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at)
         VALUES ('verif-reset-1', ?, ?, ?, ?, ?)`,
      )
      .bind(`reset-password:${resetToken}`, session1Me.userId, nowMs + 3_600_000, nowMs, nowMs)
      .run();

    closeWebSockets.mockClear();
    getByName.mockClear();

    const resetPwRes = await app.fetch(
      new Request('http://localhost:8787/api/auth/reset-password', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: JSON.stringify({
          token: resetToken,
          newPassword: 'BrandNewPassword123!',
        }),
      }),
      env,
      executionCtx,
    );
    expect(resetPwRes.status).toBe(200);
    await flushWaitUntil();

    expect(getByName).toHaveBeenCalledWith(session1Me.userId);
    expect(closeWebSockets).toHaveBeenCalledWith('Password reset', 4401);

    // Existing session cookie must now be invalid (401) because revokeSessionsOnPasswordReset is enabled
    const afterResetMe = await app.fetch(
      new Request('http://localhost:8787/v1/me', { headers: { cookie: activeBeforeResetCookie } }),
      env,
    );
    expect(afterResetMe.status).toBe(401);
  });
});
