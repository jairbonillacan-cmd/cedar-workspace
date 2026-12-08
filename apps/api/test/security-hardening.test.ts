import {
  ATTACHMENT_LIMITS,
  canonicalizeAllowedMimeType,
  isAllowedMimeType,
  isSafeWebPushEndpoint,
} from '@cedar/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppEnv } from '../src/env';
import { D1_SAFE_IN_CHUNK_SIZE, chunkArray } from '../src/lib/d1-utils';
import { verifyTurnstile } from '../src/modules/auth';
import { createNotesService } from '../src/modules/notes';
import {
  MAX_PUSH_SUBSCRIPTIONS_PER_USER,
  createNotificationsService,
  isAllowedProductionPushHost,
  sendWebPushNotification,
} from '../src/modules/notifications';
import { createTasksService } from '../src/modules/tasks';

const TEST_AUTH_SECRET = 'cedar-security-hardening-auth-secret-key-32-chars';
const TEST_SIGNING_SECRET = 'cedar-security-hardening-signing-secret-key-2026';

async function seedUser(d1: TestD1Database, userId: string, email: string): Promise<void> {
  const nowIso = new Date().toISOString();
  await d1
    .prepare(
      `INSERT INTO user (id, name, email, email_verified, locale, theme, timezone, default_ai_enabled, auto_accept_ai, created_at, updated_at)
       VALUES (?, ?, ?, 1, 'es', 'system', 'UTC', 1, 0, ?, ?)`,
    )
    .bind(userId, 'Security User', email, nowIso, nowIso)
    .run();
}

describe('API Security & Workers Production Hardening Regressions', () => {
  const openDbs: TestD1Database[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('attaches strict CSP, HSTS, COOP, CORP, and baseline headers on HTTPS responses', async () => {
    const db = createTestD1();
    openDbs.push(db);
    const app = createApp();
    const env = {
      DB: db,
      APP_ENV: 'production',
      API_URL: 'https://tasks.devand.net',
      WEB_URL: 'https://tasks.devand.net',
      BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
      TOKEN_ENCRYPTION_KEY: TEST_SIGNING_SECRET,
    } as unknown as AppEnv;

    const res = await app.fetch(new Request('https://tasks.devand.net/health'), env);
    expect(res.status).toBe(200);
    expect(res.headers.get('strict-transport-security')).toBe(
      'max-age=31536000; includeSubDomains',
    );
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin-allow-popups');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('rejects oversized auth JSON payloads with 413 before reaching BetterAuth', async () => {
    const db = createTestD1();
    openDbs.push(db);
    const app = createApp();
    const env = {
      DB: db,
      APP_ENV: 'development',
      API_URL: 'http://localhost:8787',
      WEB_URL: 'http://localhost:5173',
      BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
      TOKEN_ENCRYPTION_KEY: TEST_SIGNING_SECRET,
    } as unknown as AppEnv;

    const oversizedBody = JSON.stringify({
      email: 'huge@cedar.local',
      password: 'CedarPassword123!',
      padding: 'x'.repeat(70_000),
    });

    const res = await app.fetch(
      new Request('http://localhost:8787/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
        },
        body: oversizedBody,
      }),
      env,
    );
    expect(res.status).toBe(413);
  });

  it('blocks SSRF, plaintext HTTP, IP literals, own origins, non-allowlisted prod hosts, and excess Web Push subscriptions', async () => {
    const unsafeEndpoints = [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://127.0.0.1/push',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/push',
      'https://localhost/push',
      'https://internal.local/push',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://user:pass@fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com:8443/fcm/send/abc',
      'https://intranet/push',
    ];

    for (const url of unsafeEndpoints) {
      expect(isSafeWebPushEndpoint(url), `expected unsafe: ${url}`).toBe(false);
    }
    expect(isSafeWebPushEndpoint('https://fcm.googleapis.com/fcm/send/valid-token')).toBe(true);
    expect(isSafeWebPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(
      true,
    );

    // sendWebPushNotification refuses plaintext HTTP without invoking fetch
    const mockFetch = vi.fn();
    const pushResult = await sendWebPushNotification({
      endpoint: 'http://127.0.0.1/internal',
      payload: '{}',
      vapidPublicKey: 'test-pub',
      vapidPrivateKey: 'test-priv',
      vapidSubject: 'mailto:test@cedar.local',
      fetch: mockFetch,
    });
    expect(pushResult.ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();

    // Production service allowlist + own origin rejection + 15-subscription cap
    const db = createTestD1();
    openDbs.push(db);
    await seedUser(db, 'user-push-sec', 'push-sec@cedar.local');

    const prodService = createNotificationsService({
      d1: db,
      appEnv: 'production',
      apiUrl: 'https://tasks.devand.net',
      webUrl: 'https://tasks.devand.net',
    });

    await expect(
      prodService.registerPushSubscription('user-push-sec', {
        channelType: 'web_push',
        endpoint: 'https://tasks.devand.net/v1/notes',
      }),
    ).rejects.toThrow(/application origin/i);

    await expect(
      prodService.registerPushSubscription('user-push-sec', {
        channelType: 'web_push',
        endpoint: 'https://attacker-tarpit.example/hook',
      }),
    ).rejects.toThrow(/supported Web Push provider/i);

    for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS_PER_USER; i += 1) {
      await prodService.registerPushSubscription('user-push-sec', {
        channelType: 'web_push',
        endpoint: `https://fcm.googleapis.com/fcm/send/device-${i}`,
      });
    }

    await expect(
      prodService.registerPushSubscription('user-push-sec', {
        channelType: 'web_push',
        endpoint: 'https://fcm.googleapis.com/fcm/send/device-overflow',
      }),
    ).rejects.toThrow(/Maximum of 15 active push subscriptions/i);

    // Unset APP_ENV and non-development APP_ENV must fail CLOSED on both registration & delivery
    expect(isAllowedProductionPushHost('fcm.googleapis.com')).toBe(true);
    expect(isAllowedProductionPushHost('push.services.mozilla.com')).toBe(true);
    expect(isAllowedProductionPushHost('updates.push.services.mozilla.com')).toBe(true);
    expect(isAllowedProductionPushHost('web.push.apple.com')).toBe(true);
    expect(isAllowedProductionPushHost('wns2-bl2p.notify.windows.com')).toBe(true);
    expect(isAllowedProductionPushHost('attacker-tarpit.example')).toBe(false);

    const unsetEnvService = createNotificationsService({
      d1: db,
      apiUrl: 'https://tasks.devand.net',
      webUrl: 'https://tasks.devand.net',
    });
    await expect(
      unsetEnvService.registerPushSubscription('user-push-sec', {
        channelType: 'web_push',
        endpoint: 'https://attacker-tarpit.example/hook',
      }),
    ).rejects.toThrow(/supported Web Push provider/i);

    const stagingService = createNotificationsService({
      d1: db,
      appEnv: 'staging',
      apiUrl: 'https://tasks.devand.net',
      webUrl: 'https://tasks.devand.net',
    });
    await expect(
      stagingService.registerPushSubscription('user-push-sec', {
        channelType: 'web_push',
        endpoint: 'https://attacker-tarpit.example/hook',
      }),
    ).rejects.toThrow(/supported Web Push provider/i);

    // Defense-in-depth: sendWebPushNotification also blocks non-allowlisted hosts when appEnv is unset or non-dev
    const blockedSendFetch = vi.fn();
    const blockedUnsetEnvSend = await sendWebPushNotification({
      endpoint: 'https://attacker-tarpit.example/hook',
      payload: '{}',
      vapidPublicKey: 'test-pub',
      vapidPrivateKey: 'test-priv',
      vapidSubject: 'mailto:test@cedar.local',
      fetch: blockedSendFetch,
    });
    expect(blockedUnsetEnvSend.ok).toBe(false);
    expect(blockedUnsetEnvSend.error).toMatch(/supported Web Push provider/i);
    expect(blockedSendFetch).not.toHaveBeenCalled();

    const blockedStagingSend = await sendWebPushNotification({
      endpoint: 'https://attacker-tarpit.example/hook',
      payload: '{}',
      vapidPublicKey: 'test-pub',
      vapidPrivateKey: 'test-priv',
      vapidSubject: 'mailto:test@cedar.local',
      appEnv: 'staging',
      fetch: blockedSendFetch,
    });
    expect(blockedStagingSend.ok).toBe(false);
    expect(blockedStagingSend.error).toMatch(/supported Web Push provider/i);
    expect(blockedSendFetch).not.toHaveBeenCalled();
  });

  it('validates canonical MIME types and rejects arbitrary parameters on images/PDFs', () => {
    expect(canonicalizeAllowedMimeType('image', 'image/png')).toBe('image/png');
    expect(canonicalizeAllowedMimeType('audio', 'audio/webm; codecs=opus')).toBe(
      'audio/webm;codecs=opus',
    );
    expect(isAllowedMimeType('image', 'image/png; evil=1')).toBe(false);
    expect(isAllowedMimeType('pdf', 'application/pdf; filename=evil.html')).toBe(false);
    expect(isAllowedMimeType('audio', 'audio/webm; x=1; y=2')).toBe(false);
    expect(ATTACHMENT_LIMITS.MAX_AUDIO_PER_NOTE).toBe(2);
    expect(ATTACHMENT_LIMITS.MAX_PDFS_PER_NOTE).toBe(3);
  });

  it('enforces Turnstile token length cap and production hostname validation', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, hostname: 'evil.example' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );

    // Oversized token (>2048 chars) fails closed before calling fetch
    expect(
      await verifyTurnstile(
        'a'.repeat(2_049),
        {
          APP_ENV: 'production',
          TURNSTILE_SECRET_KEY: 'live-secret',
          WEB_URL: 'https://tasks.devand.net',
        },
        undefined,
        fetchSpy,
      ),
    ).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Mismatched hostname fails closed in production
    expect(
      await verifyTurnstile(
        'valid-looking-token',
        {
          APP_ENV: 'production',
          TURNSTILE_SECRET_KEY: 'live-secret',
          WEB_URL: 'https://tasks.devand.net',
        },
        undefined,
        fetchSpy,
      ),
    ).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Matching hostname succeeds in production
    const matchingFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, hostname: 'tasks.devand.net' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    expect(
      await verifyTurnstile(
        'valid-looking-token',
        {
          APP_ENV: 'production',
          TURNSTILE_SECRET_KEY: 'live-secret',
          WEB_URL: 'https://tasks.devand.net',
        },
        undefined,
        matchingFetch,
      ),
    ).toBe(true);
  });

  it('chunks D1 inArray hydration safely for 100+ notes and tasks without exceeding SQL variable limits', async () => {
    expect(chunkArray(Array.from({ length: 155 }, (_, i) => i))).toHaveLength(
      Math.ceil(155 / D1_SAFE_IN_CHUNK_SIZE),
    );

    const db = createTestD1();
    openDbs.push(db);
    await seedUser(db, 'user-d1-chunk', 'chunk@cedar.local');

    const notesService = createNotesService({ d1: db });
    const tasksService = createTasksService({ d1: db });
    const nowIso = '2026-12-07T10:00:00.000Z';

    // Seed 100 notes + 100 tasks directly in D1 and list limit=100
    for (let i = 0; i < 100; i += 1) {
      await db
        .prepare(
          `INSERT INTO notes (id, user_id, title, body, capture_type, ai_enabled, ai_status, pinned, archived, version, sync_seq, created_at, updated_at, deleted_at)
           VALUES (?, 'user-d1-chunk', ?, 'Body', 'text', 0, 'none', 0, 0, 1, ?, ?, ?, NULL)`,
        )
        .bind(`note-${i}`, `Note ${i}`, i + 1, nowIso, nowIso)
        .run();

      await db
        .prepare(
          `INSERT INTO tasks (id, user_id, title, status, priority, version, sync_seq, created_at, updated_at, deleted_at)
           VALUES (?, 'user-d1-chunk', ?, 'pending', 'medium', 1, ?, ?, ?, NULL)`,
        )
        .bind(`task-${i}`, `Task ${i}`, i + 101, nowIso, nowIso)
        .run();
    }

    const listedNotes = await notesService.listNotes('user-d1-chunk', { limit: 100 });
    expect(listedNotes.notes).toHaveLength(100);

    const listedTasks = await tasksService.listTasks('user-d1-chunk', { limit: 100 });
    expect(listedTasks.tasks).toHaveLength(100);
  });
});
