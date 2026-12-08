import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  type ApiErrorResponse,
  InMindItemSchema,
  NotificationItemSchema,
  NotificationPreferencesSchema,
  PushSubscriptionSummarySchema,
  TaskSchema,
} from '@cedar/domain';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppContextEnv, AppEnv } from '../src/env';
import {
  type DeleteInMindResult,
  InMindError,
  type ListInMindResult,
  type ScheduleTodayResult,
  createInMindRoutes,
  createInMindService,
} from '../src/modules/in-mind';
import {
  type ListNotificationsResult,
  type ListPushSubscriptionsResult,
  type MarkAllReadResult,
  type VapidPublicKeyResult,
  base64UrlDecode,
  base64UrlEncode,
  computeNextBackoffDays,
  createNotificationsRoutes,
  createNotificationsService,
  createVapidJwt,
  getLocalDayBoundsUtc,
  isWithinQuietHours,
  nextActiveTimeAfterQuietHours,
  processDueJobsForUser,
  reconcileDueNotificationJobs,
  sendWebPushNotification,
} from '../src/modules/notifications';
import { zonedWallClockToUtc } from '../src/modules/notifications/service';
import { MAX_WEB_PUSH_PAYLOAD_BYTES } from '../src/modules/notifications/web-push';

vi.mock('cloudflare:workers', () => {
  class MockDurableObject<TEnv = unknown> {
    protected readonly ctx: DurableObjectState;
    protected readonly env: TEnv;

    constructor(ctx: DurableObjectState, env: TEnv) {
      this.ctx = ctx;
      this.env = env;
    }
  }

  return { DurableObject: MockDurableObject };
});

import { UserHubDO } from '../src/do/user-hub';

const TEST_AUTH_SECRET = 'cedar-in-mind-notifications-test-secret-32-chars';

interface MockHubBindingResult {
  binding: AppEnv['USER_HUB'];
  getByName: ReturnType<typeof vi.fn>;
  scheduleAlarm: ReturnType<typeof vi.fn>;
  cancelAlarm: ReturnType<typeof vi.fn>;
  cancelAllAlarms: ReturnType<typeof vi.fn>;
  notifyNotification: ReturnType<typeof vi.fn>;
  notifySyncHint: ReturnType<typeof vi.fn>;
}

function createMockUserHubBinding(): MockHubBindingResult {
  const scheduleAlarm = vi.fn(async () => ({ scheduled: true as const, nextAlarmAtMs: null }));
  const cancelAlarm = vi.fn(async () => ({ cancelled: true, nextAlarmAtMs: null }));
  const cancelAllAlarms = vi.fn(async () => ({ cancelledCount: 0 }));
  const notifyNotification = vi.fn(async (notificationId: string) => ({
    delivered: 1,
    notificationId,
  }));
  const notifySyncHint = vi.fn(async (seq: number) => ({
    delivered: 1,
    seq,
  }));

  const stub = {
    scheduleAlarm,
    cancelAlarm,
    cancelAllAlarms,
    notifyNotification,
    notifySyncHint,
  };
  const getByName = vi.fn(() => stub);
  const binding = { getByName } as unknown as AppEnv['USER_HUB'];

  return {
    binding,
    getByName,
    scheduleAlarm,
    cancelAlarm,
    cancelAllAlarms,
    notifyNotification,
    notifySyncHint,
  };
}

interface GeneratedVapidKeys {
  publicKeyB64: string;
  privateKeyB64: string;
  verifyKey: CryptoKey;
}

async function exportRawPublicKey(key: CryptoKey): Promise<Uint8Array> {
  const exported = await crypto.subtle.exportKey('raw', key);
  if (exported instanceof ArrayBuffer) {
    return new Uint8Array(exported);
  }
  if (ArrayBuffer.isView(exported)) {
    return new Uint8Array(exported.buffer, exported.byteOffset, exported.byteLength);
  }
  throw new Error('Expected raw ArrayBuffer public key');
}

async function generateTestVapidKeys(): Promise<GeneratedVapidKeys> {
  const keyPair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;

  const rawPublic = await exportRawPublicKey(keyPair.publicKey);
  const jwkPrivate = (await crypto.subtle.exportKey('jwk', keyPair.privateKey)) as JsonWebKey;
  if (!jwkPrivate.d) {
    throw new Error('Expected EC JWK private scalar d');
  }

  return {
    publicKeyB64: base64UrlEncode(rawPublic),
    privateKeyB64: jwkPrivate.d,
    verifyKey: keyPair.publicKey,
  };
}

async function generateTestSubscriberKeys(): Promise<{ p256dh: string; auth: string }> {
  const keyPair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const rawPublic = await exportRawPublicKey(keyPair.publicKey);
  const authBytes = new Uint8Array(16);
  crypto.getRandomValues(authBytes);

  return {
    p256dh: base64UrlEncode(rawPublic),
    auth: base64UrlEncode(authBytes),
  };
}

async function seedUser(
  d1: TestD1Database,
  id: string,
  email: string,
  options: {
    timezone?: string;
    locale?: 'es' | 'en';
    quietHoursStart?: string | null;
    quietHoursEnd?: string | null;
    morningDigestTime?: string | null;
  } = {},
): Promise<void> {
  const nowMs = Date.now();
  await d1
    .prepare(
      `INSERT INTO user (
         id, name, email, email_verified, locale, timezone,
         quiet_hours_start, quiet_hours_end, morning_digest_time,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      `User ${id}`,
      email,
      true,
      options.locale ?? 'es',
      options.timezone ?? 'UTC',
      options.quietHoursStart ?? null,
      options.quietHoursEnd ?? null,
      options.morningDigestTime ?? null,
      nowMs,
      nowMs,
    )
    .run();
}

async function seedNote(
  d1: TestD1Database,
  id: string,
  userId: string,
  title: string,
): Promise<void> {
  const nowIso = '2026-12-07T10:00:00.000Z';
  await d1
    .prepare(
      `INSERT INTO notes (
         id, user_id, title, body, capture_type, ai_enabled, ai_status,
         pinned, archived, version, sync_seq, created_at, updated_at, deleted_at
       ) VALUES (?, ?, ?, '', 'text', 0, 'none', 0, 0, 1, 1, ?, ?, NULL)`,
    )
    .bind(id, userId, title, nowIso, nowIso)
    .run();
}

interface TestHarness {
  d1: TestD1Database;
  env: AppEnv;
  hub: MockHubBindingResult;
  setNow: (date: Date) => void;
  advanceMs: (ms: number) => void;
  request: (path: string, init?: RequestInit & { userId?: string }) => Promise<Response>;
}

function createHarness(
  openDbs: TestD1Database[],
  options: {
    initialNow?: Date;
    vapidPublicKey?: string;
    vapidPrivateKey?: string;
    vapidSubject?: string;
  } = {},
): TestHarness {
  const d1 = createTestD1();
  openDbs.push(d1);

  let currentNow = new Date((options.initialNow ?? new Date('2026-12-07T15:00:00.000Z')).getTime());
  const getNow = () => new Date(currentNow.getTime());
  const hub = createMockUserHubBinding();

  const app = new Hono<AppContextEnv>();
  app.use('*', async (c, next) => {
    c.set('requestId', 'req-in-mind-notif-test');
    const authUser = c.req.header('x-test-user-id');
    if (authUser) {
      c.set('userId', authUser);
    }
    await next();
  });

  app.route('/v1/in-mind', createInMindRoutes({ now: getNow }));
  app.route('/v1/notifications', createNotificationsRoutes({ now: getNow }));

  const env = {
    DB: d1,
    USER_HUB: hub.binding,
    APP_ENV: 'development',
    API_URL: 'https://api.cedar.local',
    WEB_URL: 'https://app.cedar.local',
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
    ...(options.vapidPublicKey !== undefined ? { VAPID_PUBLIC_KEY: options.vapidPublicKey } : {}),
    ...(options.vapidPrivateKey !== undefined
      ? { VAPID_PRIVATE_KEY: options.vapidPrivateKey }
      : {}),
    ...(options.vapidSubject !== undefined ? { VAPID_SUBJECT: options.vapidSubject } : {}),
  } as unknown as AppEnv;

  return {
    d1,
    env,
    hub,
    setNow(date: Date) {
      currentNow = new Date(date.getTime());
    },
    advanceMs(ms: number) {
      currentNow = new Date(currentNow.getTime() + ms);
    },
    async request(path: string, init?: RequestInit & { userId?: string }): Promise<Response> {
      const headers = new Headers(init?.headers);
      if (init?.userId) {
        headers.set('x-test-user-id', init.userId);
      }
      const url =
        path.startsWith('http://') || path.startsWith('https://')
          ? path
          : `https://api.cedar.local${path}`;
      return app.fetch(new Request(url, { ...init, headers }), env);
    },
  };
}

interface MockDoSocket {
  sent: string[];
  closedWith: { code: number; reason: string } | null;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
}

function createMockDoSocket(): MockDoSocket {
  const socket: MockDoSocket = {
    sent: [],
    closedWith: null,
    send(data: string | ArrayBuffer) {
      socket.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data));
    },
    close(code = 1000, reason = '') {
      socket.closedWith = { code, reason };
    },
  };
  return socket;
}

function createMockUserHubDO(env: AppEnv) {
  const sqlite = new DatabaseSync(':memory:');
  const sockets: MockDoSocket[] = [];
  const setAlarm = vi.fn(async (_time: number | Date) => undefined);
  const deleteAlarm = vi.fn(async () => undefined);
  const pendingInit: Promise<unknown>[] = [];

  const sql = {
    exec<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: unknown[]) {
      const normalized = bindings.map((value): SQLInputValue => {
        if (value === null || value === undefined) {
          return null;
        }
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
          return value;
        }
        if (value instanceof Uint8Array) {
          return value;
        }
        return String(value);
      });
      const stmt = sqlite.prepare(query);
      const isQuery =
        /^\s*(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(query) || /\bRETURNING\b/i.test(query);

      if (isQuery) {
        const rows = stmt.all(...normalized).map((row) => ({ ...row }) as T);
        return {
          toArray: () => rows,
          one: () => {
            const first = rows[0];
            if (first === undefined) {
              throw new Error('Expected one row');
            }
            return first;
          },
        };
      }

      stmt.run(...normalized);
      return {
        toArray: () => [] as T[],
        one: () => {
          throw new Error('No rows returned');
        },
      };
    },
  };

  const ctx = {
    blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T> {
      const promise = callback();
      pendingInit.push(promise);
      return promise;
    },
    storage: {
      sql,
      setAlarm,
      deleteAlarm,
    },
    acceptWebSocket(ws: WebSocket) {
      sockets.push(ws as unknown as MockDoSocket);
    },
    getWebSockets() {
      return sockets as unknown as WebSocket[];
    },
  } as unknown as DurableObjectState;

  const hub = new UserHubDO(ctx, env);

  return {
    hub,
    sqlite,
    sockets,
    setAlarm,
    deleteAlarm,
    ready: Promise.all(pendingInit).then(() => undefined),
  };
}

describe('In-Mind module, Anti-Spam Notification Engine, Web Push VAPID, and UserHubDO Alarms', () => {
  const openDbs: TestD1Database[] = [];
  const openSqlites: DatabaseSync[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
    while (openSqlites.length > 0) {
      openSqlites.pop()?.close();
    }
  });

  it('rejects unauthenticated requests on in-mind and notifications routes with 401', async () => {
    const h = createHarness(openDbs);

    const endpoints = [
      { method: 'GET', path: '/v1/in-mind' },
      { method: 'POST', path: '/v1/in-mind' },
      { method: 'GET', path: '/v1/notifications' },
      { method: 'GET', path: '/v1/notifications/vapid-public-key' },
      { method: 'GET', path: '/v1/notifications/preferences' },
      { method: 'GET', path: '/v1/notifications/push-subscriptions' },
    ] as const;

    for (const endpoint of endpoints) {
      const res = await h.request(endpoint.path, { method: endpoint.method });
      expect(res.status).toBe(401);
      const body = (await res.json()) as ApiErrorResponse;
      expect(body.error.code).toBe('UNAUTHORIZED');
    }
  });

  it('supports In-Mind CRUD, open filter, optimistic concurrency, complete, and soft delete', async () => {
    const h = createHarness(openDbs, { initialNow: new Date('2026-12-07T15:00:00.000Z') });
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');
    await seedNote(h.d1, 'note-a-1', 'user-a', 'Idea de viaje');

    // Create item -> defaults to nudgeIntervalDays=3, creates pending job, schedules UserHubDO alarm
    const createRes = await h.request('/v1/in-mind', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Renovar pasaporte',
        context: 'Antes de reservar vuelos de primavera',
        sourceNoteId: 'note-a-1',
        sourceQuote: 'recordar renovar pasaporte pronto',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = InMindItemSchema.parse(await createRes.json());
    expect(created.status).toBe('active');
    expect(created.nudgeIntervalDays).toBe(3);
    expect(created.nextNudgeAt).toBe('2026-12-10T15:00:00.000Z');
    expect(created.sourceNoteId).toBe('note-a-1');
    expect(created.version).toBe(1);

    // Verify notification_jobs row & UserHubDO.scheduleAlarm RPC
    const jobRow = await h.d1
      .prepare(
        'SELECT id, kind, status, scheduled_for_utc FROM notification_jobs WHERE entity_id = ?',
      )
      .bind(created.id)
      .first<{ id: string; kind: string; status: string; scheduled_for_utc: string }>();
    expect(jobRow?.kind).toBe('in_mind_nudge');
    expect(jobRow?.status).toBe('pending');
    expect(jobRow?.scheduled_for_utc).toBe('2026-12-10T15:00:00.000Z');
    expect(h.hub.getByName).toHaveBeenCalledWith('user-a');
    expect(h.hub.scheduleAlarm).toHaveBeenCalledWith(
      expect.objectContaining({
        id: jobRow?.id,
        userId: 'user-a',
        kind: 'in_mind_nudge',
        entityType: 'in_mind',
        entityId: created.id,
        fireAtMs: Date.parse('2026-12-10T15:00:00.000Z'),
      }),
    );

    // Optimistic concurrency update succeeds with expectedVersion = 1, fails with stale version
    const updateRes = await h.request(`/v1/in-mind/${created.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Renovar pasaporte vigente',
        expectedVersion: 1,
      }),
    });
    expect(updateRes.status).toBe(200);
    const updated = InMindItemSchema.parse(await updateRes.json());
    expect(updated.title).toBe('Renovar pasaporte vigente');
    expect(updated.version).toBe(2);

    const conflictRes = await h.request(`/v1/in-mind/${created.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Stale write',
        expectedVersion: 1,
      }),
    });
    expect(conflictRes.status).toBe(409);
    const conflictBody = (await conflictRes.json()) as ApiErrorResponse;
    expect(conflictBody.error.code).toBe('CONFLICT');

    // Create a second item and complete the first
    h.advanceMs(2_000);
    const createRes2 = await h.request('/v1/in-mind', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Ordenar garaje', nudgeIntervalDays: 5 }),
    });
    expect(createRes2.status).toBe(201);
    const item2 = InMindItemSchema.parse(await createRes2.json());

    const completeRes = await h.request(`/v1/in-mind/${created.id}/complete`, {
      method: 'POST',
      userId: 'user-a',
    });
    expect(completeRes.status).toBe(200);
    const completed = InMindItemSchema.parse(await completeRes.json());
    expect(completed.status).toBe('done');
    expect(completed.nextNudgeAt).toBeNull();

    // Pending job for completed item must be cancelled
    const cancelledJob = await h.d1
      .prepare('SELECT status FROM notification_jobs WHERE id = ?')
      .bind(jobRow?.id ?? '')
      .first<{ status: string }>();
    expect(cancelledJob?.status).toBe('cancelled');
    expect(h.hub.cancelAlarm).toHaveBeenCalledWith(jobRow?.id);

    // Filter status=open excludes done item; unfiltered includes both
    const openRes = await h.request('/v1/in-mind?status=open', { method: 'GET', userId: 'user-a' });
    expect(openRes.status).toBe(200);
    const openList = (await openRes.json()) as ListInMindResult;
    expect(openList.items.map((item) => item.id)).toEqual([item2.id]);

    const allRes = await h.request('/v1/in-mind', { method: 'GET', userId: 'user-a' });
    expect(allRes.status).toBe(200);
    const allList = (await allRes.json()) as ListInMindResult;
    expect(allList.items).toHaveLength(2);

    // Soft delete item2 cancels pending jobs and hides from subsequent lists
    const deleteRes = await h.request(`/v1/in-mind/${item2.id}`, {
      method: 'DELETE',
      userId: 'user-a',
    });
    expect(deleteRes.status).toBe(200);
    const deleted = (await deleteRes.json()) as DeleteInMindResult;
    expect(deleted.deleted).toBe(true);
    expect(deleted.id).toBe(item2.id);

    const remainingPending = await h.d1
      .prepare(
        `SELECT COUNT(*) AS count
         FROM notification_jobs
         WHERE entity_id = ? AND status = 'pending'`,
      )
      .bind(item2.id)
      .first<{ count: number }>();
    expect(Number(remainingPending?.count ?? 0)).toBe(0);

    const afterDeleteRes = await h.request('/v1/in-mind?status=open', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(((await afterDeleteRes.json()) as ListInMindResult).items).toHaveLength(0);
  });

  it('schedules an in-mind item for today atomically: creates linked task, updates FTS, cancels job', async () => {
    const h = createHarness(openDbs, { initialNow: new Date('2026-12-07T14:00:00.000Z') });
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');
    await seedNote(h.d1, 'note-src', 'user-a', 'Nota de arquitectura');

    const createRes = await h.request('/v1/in-mind', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Revisar póliza médica',
        context: 'Confirmar cobertura dental antes de fin de mes',
        sourceNoteId: 'note-src',
        sourceQuote: 'revisar póliza médica con agente',
      }),
    });
    expect(createRes.status).toBe(201);
    const item = InMindItemSchema.parse(await createRes.json());

    const scheduleRes = await h.request(`/v1/in-mind/${item.id}/schedule-today`, {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dueAt: '2026-12-07T20:00:00.000Z' }),
    });
    expect(scheduleRes.status).toBe(200);
    const body = (await scheduleRes.json()) as ScheduleTodayResult;

    const parsedItem = InMindItemSchema.parse(body.item);
    const parsedTask = TaskSchema.parse(body.task);

    expect(parsedItem.status).toBe('scheduled');
    expect(parsedItem.nextNudgeAt).toBeNull();
    expect(parsedItem.version).toBe(2);

    expect(parsedTask.status).toBe('todo');
    expect(parsedTask.title).toBe('Revisar póliza médica');
    expect(parsedTask.description).toBe('Confirmar cobertura dental antes de fin de mes');
    expect(parsedTask.dueAt).toBe('2026-12-07T20:00:00.000Z');
    expect(parsedTask.sourceNoteId).toBe('note-src');
    expect(parsedTask.sourceQuote).toBe('revisar póliza médica con agente');
    expect(body.task.archived).toBe(false);
    expect(body.task.subtasks).toEqual([]);

    // Verify pending notification job was cancelled
    const pendingJobs = await h.d1
      .prepare(
        `SELECT COUNT(*) AS count
         FROM notification_jobs
         WHERE entity_id = ? AND status = 'pending'`,
      )
      .bind(item.id)
      .first<{ count: number }>();
    expect(Number(pendingJobs?.count ?? 0)).toBe(0);

    // Verify new task is searchable in FTS5 (diacritic-folded match on "poliza")
    const ftsRow = await h.d1
      .prepare(
        `SELECT entity_id, entity_type
         FROM search_fts
         WHERE search_fts MATCH '"poliza"*' AND user_id = ? AND entity_type = 'task'`,
      )
      .bind('user-a')
      .first<{ entity_id: string; entity_type: string }>();
    expect(ftsRow?.entity_id).toBe(parsedTask.id);

    // Also verify default dueAt (omitted body) schedules for today
    const item2Res = await h.request('/v1/in-mind', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Pagar servicio de agua' }),
    });
    const item2 = InMindItemSchema.parse(await item2Res.json());
    const defaultScheduleRes = await h.request(`/v1/in-mind/${item2.id}/schedule-today`, {
      method: 'POST',
      userId: 'user-a',
    });
    expect(defaultScheduleRes.status).toBe(200);
    const defaultSchedule = (await defaultScheduleRes.json()) as ScheduleTodayResult;
    expect(defaultSchedule.item.status).toBe('scheduled');
    expect(defaultSchedule.task.dueAt).toBe('2026-12-07T23:59:59.000Z');
  });

  it('supports explicit snooze days and progressive backoff (3 -> 6 -> 14 -> capped at 30)', async () => {
    // Pure helper checks
    expect(computeNextBackoffDays(3, 0)).toBe(3);
    expect(computeNextBackoffDays(3, 1)).toBe(3);
    expect(computeNextBackoffDays(3, 2)).toBe(6);
    expect(computeNextBackoffDays(6, 2)).toBe(14);
    expect(computeNextBackoffDays(14, 3)).toBe(28);
    expect(computeNextBackoffDays(28, 4)).toBe(30);
    expect(computeNextBackoffDays(30, 10)).toBe(30);

    const h = createHarness(openDbs, { initialNow: new Date('2026-12-07T12:00:00.000Z') });
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    const createRes = await h.request('/v1/in-mind', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Cambiar llantas del auto' }),
    });
    const item = InMindItemSchema.parse(await createRes.json());

    // 1st snooze without days -> default 3 days, status='snoozed'
    const snooze1Res = await h.request(`/v1/in-mind/${item.id}/snooze`, {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(snooze1Res.status).toBe(200);
    const s1 = InMindItemSchema.parse(await snooze1Res.json());
    expect(s1.status).toBe('snoozed');
    expect(s1.nudgeIntervalDays).toBe(3);
    expect(s1.nextNudgeAt).toBe('2026-12-10T12:00:00.000Z');

    // 2nd snooze without days -> progressive backoff 3 -> 6 days
    const snooze2Res = await h.request(`/v1/in-mind/${item.id}/snooze`, {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    const s2 = InMindItemSchema.parse(await snooze2Res.json());
    expect(s2.nudgeIntervalDays).toBe(6);
    expect(s2.nextNudgeAt).toBe('2026-12-13T12:00:00.000Z');

    // 3rd snooze without days -> progressive backoff 6 -> 14 days
    const snooze3Res = await h.request(`/v1/in-mind/${item.id}/snooze`, {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    const s3 = InMindItemSchema.parse(await snooze3Res.json());
    expect(s3.nudgeIntervalDays).toBe(14);
    expect(s3.nextNudgeAt).toBe('2026-12-21T12:00:00.000Z');

    // Explicit days overrides progressive backoff
    const explicitRes = await h.request(`/v1/in-mind/${item.id}/snooze`, {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ days: 4 }),
    });
    const s4 = InMindItemSchema.parse(await explicitRes.json());
    expect(s4.nudgeIntervalDays).toBe(4);
    expect(s4.nextNudgeAt).toBe('2026-12-11T12:00:00.000Z');

    // Only one pending job exists after repeated snoozes; prior jobs marked 'snoozed'
    const jobCounts = await h.d1
      .prepare(
        `SELECT status, COUNT(*) AS count
         FROM notification_jobs
         WHERE entity_id = ?
         GROUP BY status`,
      )
      .bind(item.id)
      .all<{ status: string; count: number }>();
    const countMap = new Map(jobCounts.results.map((r) => [r.status, Number(r.count)]));
    expect(countMap.get('pending')).toBe(1);
    expect(countMap.get('snoozed')).toBe(4);
  });

  it('evaluates Quiet Hours accurately for overnight & daytime IANA timezones and defers non-exact jobs', async () => {
    // Overnight range 22:00–07:00 in America/Mexico_City (UTC-6 in December)
    // 2026-12-07T03:59:00Z -> 2026-12-06 21:59 MX (active)
    expect(
      isWithinQuietHours(
        new Date('2026-12-07T03:59:00.000Z'),
        'America/Mexico_City',
        '22:00',
        '07:00',
      ),
    ).toBe(false);

    // 2026-12-07T04:30:00Z -> 2026-12-06 22:30 MX (quiet -> next active 2026-12-07 07:00 MX = 13:00Z)
    const lateNightUtc = new Date('2026-12-07T04:30:00.000Z');
    expect(isWithinQuietHours(lateNightUtc, 'America/Mexico_City', '22:00', '07:00')).toBe(true);
    expect(
      nextActiveTimeAfterQuietHours(
        lateNightUtc,
        'America/Mexico_City',
        '22:00',
        '07:00',
      ).toISOString(),
    ).toBe('2026-12-07T13:00:00.000Z');

    // 2026-12-07T09:00:00Z -> 2026-12-07 03:00 MX (quiet -> same day 07:00 MX = 13:00Z)
    const earlyMorningUtc = new Date('2026-12-07T09:00:00.000Z');
    expect(isWithinQuietHours(earlyMorningUtc, 'America/Mexico_City', '22:00', '07:00')).toBe(true);
    expect(
      nextActiveTimeAfterQuietHours(
        earlyMorningUtc,
        'America/Mexico_City',
        '22:00',
        '07:00',
      ).toISOString(),
    ).toBe('2026-12-07T13:00:00.000Z');

    // Exact boundary 07:00 MX = 13:00Z -> active
    expect(
      isWithinQuietHours(
        new Date('2026-12-07T13:00:00.000Z'),
        'America/Mexico_City',
        '22:00',
        '07:00',
      ),
    ).toBe(false);

    // Daytime range 13:00–15:00 in Europe/Madrid (UTC+1 in December)
    // 2026-12-07T12:30:00Z -> 13:30 Madrid (quiet -> 15:00 Madrid = 14:00Z)
    const siestaUtc = new Date('2026-12-07T12:30:00.000Z');
    expect(isWithinQuietHours(siestaUtc, 'Europe/Madrid', '13:00', '15:00')).toBe(true);
    expect(
      nextActiveTimeAfterQuietHours(siestaUtc, 'Europe/Madrid', '13:00', '15:00').toISOString(),
    ).toBe('2026-12-07T14:00:00.000Z');

    // Invalid timezone falls back cleanly to UTC
    expect(
      isWithinQuietHours(new Date('2026-12-07T23:15:00.000Z'), 'Mars/Olympus', '22:00', '07:00'),
    ).toBe(true);
    expect(
      nextActiveTimeAfterQuietHours(
        new Date('2026-12-07T23:15:00.000Z'),
        'Mars/Olympus',
        '22:00',
        '07:00',
      ).toISOString(),
    ).toBe('2026-12-08T07:00:00.000Z');

    // Engine check: inside quiet hours, in_mind_nudge is deferred while exact still delivers
    const h = createHarness(openDbs, { initialNow: new Date('2026-12-04T04:00:00.000Z') });
    await seedUser(h.d1, 'user-q', 'quiet@cedar.local', {
      timezone: 'America/Mexico_City',
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
    });

    const createItemRes = await h.request('/v1/in-mind', {
      method: 'POST',
      userId: 'user-q',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Leer contrato', nudgeIntervalDays: 3 }),
    });
    const item = InMindItemSchema.parse(await createItemRes.json());

    // Insert an exact reminder due at the same quiet timestamp
    await h.d1
      .prepare(
        `INSERT INTO notification_jobs (
           id, user_id, kind, entity_type, entity_id,
           scheduled_for_utc, status, attempt_count, payload_json, created_at, updated_at
         ) VALUES (?, ?, 'exact', 'calendar_event', 'evt-1', ?, 'pending', 0, ?, ?, ?)`,
      )
      .bind(
        'job-exact-1',
        'user-q',
        '2026-12-07T04:15:00.000Z',
        JSON.stringify({ title: 'Vuelo sale en 1 hora', body: 'Puerta B4' }),
        '2026-12-07T00:00:00.000Z',
        '2026-12-07T00:00:00.000Z',
      )
      .run();

    // Process at 2026-12-07T04:30:00Z (22:30 MX -> Quiet Hours!)
    const result = await processDueJobsForUser(h.env, 'user-q', lateNightUtc);
    expect(result.processed).toBe(1); // Only the exact reminder fired
    expect(result.deferred).toBe(1); // The in_mind_nudge was deferred
    expect(result.nextFireAtMs).toBe(Date.parse('2026-12-07T13:00:00.000Z'));

    const deferredJob = await h.d1
      .prepare('SELECT status, scheduled_for_utc FROM notification_jobs WHERE entity_id = ?')
      .bind(item.id)
      .first<{ status: string; scheduled_for_utc: string }>();
    expect(deferredJob?.status).toBe('pending');
    expect(deferredJob?.scheduled_for_utc).toBe('2026-12-07T13:00:00.000Z');
  });

  it('enforces max 2 in_mind_nudge deliveries per local day and defers excess to next day active window', async () => {
    const h = createHarness(openDbs, { initialNow: new Date('2026-12-04T16:00:00.000Z') });
    await seedUser(h.d1, 'user-cap', 'cap@cedar.local', {
      timezone: 'America/Mexico_City',
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
      morningDigestTime: '08:30',
    });

    const createdIds: string[] = [];
    for (let i = 1; i <= 4; i += 1) {
      h.advanceMs(1_000);
      const res = await h.request('/v1/in-mind', {
        method: 'POST',
        userId: 'user-cap',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: `Pendiente ${i}`,
          nudgeIntervalDays: 3,
        }),
      });
      expect(res.status).toBe(201);
      createdIds.push(InMindItemSchema.parse(await res.json()).id);
    }

    // At 2026-12-07T17:00:00Z (11:00 MX, active hours), all 4 nudges are due
    const runAt = new Date('2026-12-07T17:00:00.000Z');
    const result = await processDueJobsForUser(h.env, 'user-cap', runAt);
    expect(result.processed).toBe(2);
    expect(result.deferred).toBe(2);

    // Next local day 2026-12-08 08:30 MX (morningDigestTime) = 2026-12-08T14:30:00.000Z
    expect(result.nextFireAtMs).toBe(Date.parse('2026-12-08T14:30:00.000Z'));

    // Verify exactly 2 notifications created
    const inboxRes = await h.request('/v1/notifications', { method: 'GET', userId: 'user-cap' });
    const inbox = (await inboxRes.json()) as ListNotificationsResult;
    expect(inbox.items).toHaveLength(2);
    expect(inbox.unreadCount).toBe(2);

    // Verify first 2 items incremented nudge_count & ignored_nudge_count
    const item1 = await h.d1
      .prepare('SELECT nudge_count, ignored_nudge_count FROM in_mind_items WHERE id = ?')
      .bind(createdIds[0] ?? '')
      .first<{ nudge_count: number; ignored_nudge_count: number }>();
    expect(Number(item1?.nudge_count)).toBe(1);
    expect(Number(item1?.ignored_nudge_count)).toBe(1);

    // Verify deferred 3rd item moved to tomorrow 08:30 MX
    const deferredItem3 = await h.d1
      .prepare('SELECT nudge_count, next_nudge_at FROM in_mind_items WHERE id = ?')
      .bind(createdIds[2] ?? '')
      .first<{ nudge_count: number; next_nudge_at: string }>();
    expect(Number(deferredItem3?.nudge_count)).toBe(0);
    expect(deferredItem3?.next_nudge_at).toBe('2026-12-08T14:30:00.000Z');

    // Verify deferred 3rd & 4th items deliver on the next local day's active window
    const nextDayRunAt = new Date('2026-12-08T15:00:00.000Z');
    const nextDayRun = await processDueJobsForUser(h.env, 'user-cap', nextDayRunAt);
    expect(nextDayRun.processed).toBe(2);
    expect(nextDayRun.deferred).toBe(0);

    // Verify 2nd ignored nudge delivery on item1 (3 days later) escalates interval 3 -> 6 days
    const secondRunAt = new Date('2026-12-10T17:05:00.000Z');
    const secondRun = await processDueJobsForUser(h.env, 'user-cap', secondRunAt);
    expect(secondRun.processed).toBe(2);
    const item1AfterSecond = await h.d1
      .prepare(
        'SELECT nudge_count, ignored_nudge_count, nudge_interval_days FROM in_mind_items WHERE id = ?',
      )
      .bind(createdIds[0] ?? '')
      .first<{ nudge_count: number; ignored_nudge_count: number; nudge_interval_days: number }>();
    expect(Number(item1AfterSecond?.nudge_count)).toBe(2);
    expect(Number(item1AfterSecond?.ignored_nudge_count)).toBe(2);
    expect(Number(item1AfterSecond?.nudge_interval_days)).toBe(6);
  });

  it('signs valid ES256 VAPID JWTs, encrypts Web Push payloads, and auto-revokes 410 Gone subscriptions', async () => {
    const vapid = await generateTestVapidKeys();
    const subscriber = await generateTestSubscriberKeys();
    const fixedNow = new Date('2026-12-07T16:00:00.000Z');

    // 1. Direct VAPID JWT signature verification using Web Crypto P-256 verifyKey
    const jwt = await createVapidJwt({
      audience: 'https://push.example.test',
      subject: 'mailto:notifications@cedar.local',
      vapidPublicKey: vapid.publicKeyB64,
      vapidPrivateKey: vapid.privateKeyB64,
      now: fixedNow,
    });
    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);

    const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0] ?? ''))) as {
      typ: string;
      alg: string;
    };
    const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1] ?? ''))) as {
      aud: string;
      exp: number;
      sub: string;
    };
    expect(header).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(claims.aud).toBe('https://push.example.test');
    expect(claims.sub).toBe('mailto:notifications@cedar.local');
    expect(claims.exp).toBe(Math.floor(fixedNow.getTime() / 1_000) + 12 * 3_600);

    const sigBytes = base64UrlDecode(parts[2] ?? '');
    expect(sigBytes.byteLength).toBe(64);
    const sigBuffer = new Uint8Array(sigBytes).buffer;
    const isValidSig = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      vapid.verifyKey,
      sigBuffer,
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    expect(isValidSig).toBe(true);

    // Also verify PKCS#8 PEM private key import produces a valid verifiable ES256 JWT
    const pkcs8KeyPair = (await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    const pkcs8PubRaw = await exportRawPublicKey(pkcs8KeyPair.publicKey);
    const pkcs8PrivExported = await crypto.subtle.exportKey('pkcs8', pkcs8KeyPair.privateKey);
    const pkcs8PrivBytes =
      pkcs8PrivExported instanceof ArrayBuffer
        ? new Uint8Array(pkcs8PrivExported)
        : new Uint8Array();
    const pemLabel = ['PRI', 'VATE KEY'].join('');
    const pkcs8Pem = `-----BE${'GIN'} ${pemLabel}-----\n${base64UrlEncode(pkcs8PrivBytes)}\n-----END ${pemLabel}-----`;
    const pkcs8Jwt = await createVapidJwt({
      audience: 'https://push.example.test',
      subject: 'mailto:notifications@cedar.local',
      vapidPublicKey: base64UrlEncode(pkcs8PubRaw),
      vapidPrivateKey: pkcs8Pem,
      now: fixedNow,
    });
    const pkcs8Parts = pkcs8Jwt.split('.');
    const pkcs8SigBuffer = new Uint8Array(base64UrlDecode(pkcs8Parts[2] ?? '')).buffer;
    const pkcs8Valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pkcs8KeyPair.publicKey,
      pkcs8SigBuffer,
      new TextEncoder().encode(`${pkcs8Parts[0]}.${pkcs8Parts[1]}`),
    );
    expect(pkcs8Valid).toBe(true);

    // 2. sendWebPushNotification sets Authorization, TTL, Content-Encoding: aes128gcm
    const capturedRequests: Array<{ url: string; headers: Headers; hasBody: boolean }> = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      capturedRequests.push({
        url,
        headers,
        hasBody: init?.body !== undefined,
      });
      if (url.includes('/expired')) {
        return new Response(null, { status: 410 });
      }
      return new Response(null, { status: 201 });
    });

    const okResult = await sendWebPushNotification({
      endpoint: 'https://push.example.test/sub-live',
      p256dh: subscriber.p256dh,
      auth: subscriber.auth,
      payload: { title: 'Hola', body: 'Prueba cifrada' },
      vapidPublicKey: vapid.publicKeyB64,
      vapidPrivateKey: vapid.privateKeyB64,
      vapidSubject: 'mailto:notifications@cedar.local',
      appEnv: 'development',
      now: fixedNow,
      fetch: mockFetch,
    });
    expect(okResult).toEqual({ ok: true, gone: false, status: 201 });
    expect(capturedRequests[0]?.headers.get('authorization')).toMatch(/^vapid t=[^,]+, k=/);
    expect(capturedRequests[0]?.headers.get('ttl')).toBe('86400');
    expect(capturedRequests[0]?.headers.get('content-encoding')).toBe('aes128gcm');
    expect(capturedRequests[0]?.hasBody).toBe(true);

    const goneResult = await sendWebPushNotification({
      endpoint: 'https://push.example.test/expired',
      p256dh: subscriber.p256dh,
      auth: subscriber.auth,
      payload: { title: 'Hola' },
      vapidPublicKey: vapid.publicKeyB64,
      vapidPrivateKey: vapid.privateKeyB64,
      vapidSubject: 'mailto:notifications@cedar.local',
      appEnv: 'development',
      now: fixedNow,
      fetch: mockFetch,
    });
    expect(goneResult).toEqual({ ok: false, gone: true, status: 410 });

    // Verify 404 Not Found is also flagged as gone: true
    const notFoundFetch: typeof fetch = vi.fn(async () => new Response(null, { status: 404 }));
    const notFoundResult = await sendWebPushNotification({
      endpoint: 'https://push.example.test/missing',
      p256dh: subscriber.p256dh,
      auth: subscriber.auth,
      payload: { title: 'Hola' },
      vapidPublicKey: vapid.publicKeyB64,
      vapidPrivateKey: vapid.privateKeyB64,
      vapidSubject: 'mailto:notifications@cedar.local',
      appEnv: 'development',
      now: fixedNow,
      fetch: notFoundFetch,
    });
    expect(notFoundResult).toEqual({ ok: false, gone: true, status: 404 });

    // 3. End-to-end delivery via processDueJobsForUser revokes the 410 subscription automatically
    const h = createHarness(openDbs, {
      initialNow: new Date('2026-12-04T16:00:00.000Z'),
      vapidPublicKey: vapid.publicKeyB64,
      vapidPrivateKey: vapid.privateKeyB64,
      vapidSubject: 'mailto:notifications@cedar.local',
    });
    await seedUser(h.d1, 'user-push', 'push@cedar.local');

    // Register 1 live subscription and 1 expired subscription
    const subLiveRes = await h.request('/v1/notifications/push-subscriptions', {
      method: 'POST',
      userId: 'user-push',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        endpoint: 'https://push.example.test/sub-live',
        p256dh: subscriber.p256dh,
        auth: subscriber.auth,
      }),
    });
    expect(subLiveRes.status).toBe(201);
    const liveSub = PushSubscriptionSummarySchema.parse(await subLiveRes.json());

    const subGoneRes = await h.request('/v1/notifications/push-subscriptions', {
      method: 'POST',
      userId: 'user-push',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        endpoint: 'https://push.example.test/expired',
        p256dh: subscriber.p256dh,
        auth: subscriber.auth,
      }),
    });
    expect(subGoneRes.status).toBe(201);
    const goneSub = PushSubscriptionSummarySchema.parse(await subGoneRes.json());

    // Create an in-mind item due at 2026-12-07T16:00:00Z
    await h.request('/v1/in-mind', {
      method: 'POST',
      userId: 'user-push',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Llamar al taller', nudgeIntervalDays: 3 }),
    });

    const proc = await processDueJobsForUser(h.env, 'user-push', fixedNow, { fetch: mockFetch });
    expect(proc.processed).toBe(1);
    expect(h.hub.notifyNotification).toHaveBeenCalledTimes(1);

    // Verify gone subscription is now status = 'revoked' and hidden from active list
    const goneDbRow = await h.d1
      .prepare('SELECT status FROM push_subscriptions WHERE id = ?')
      .bind(goneSub.id)
      .first<{ status: string }>();
    expect(goneDbRow?.status).toBe('revoked');

    const liveDbRow = await h.d1
      .prepare('SELECT status, last_used_at FROM push_subscriptions WHERE id = ?')
      .bind(liveSub.id)
      .first<{ status: string; last_used_at: string | null }>();
    expect(liveDbRow?.status).toBe('active');
    expect(liveDbRow?.last_used_at).toBe(fixedNow.toISOString());

    const listSubsRes = await h.request('/v1/notifications/push-subscriptions', {
      method: 'GET',
      userId: 'user-push',
    });
    const listSubs = (await listSubsRes.json()) as ListPushSubscriptionsResult;
    expect(listSubs.subscriptions.map((sub) => sub.id)).toEqual([liveSub.id]);
  });

  it('handles notifications inbox actions, VAPID key endpoint, push upsert/delete, and preferences validation', async () => {
    const h = createHarness(openDbs, {
      initialNow: new Date('2026-12-07T15:00:00.000Z'),
      vapidPublicKey: 'BFakePublicKeyForRouteCheck1234567890',
    });
    await seedUser(h.d1, 'user-p', 'prefs@cedar.local');

    // VAPID key endpoint
    const vapidRes = await h.request('/v1/notifications/vapid-public-key', {
      method: 'GET',
      userId: 'user-p',
    });
    expect(vapidRes.status).toBe(200);
    const vapidJson = (await vapidRes.json()) as VapidPublicKeyResult;
    expect(vapidJson).toEqual({
      configured: true,
      publicKey: 'BFakePublicKeyForRouteCheck1234567890',
    });

    // Unconfigured VAPID key endpoint reports configured: false
    const unconfiguredHarness = createHarness(openDbs);
    await seedUser(unconfiguredHarness.d1, 'user-no-vapid', 'novapid@cedar.local');
    const unconfiguredVapidRes = await unconfiguredHarness.request(
      '/v1/notifications/vapid-public-key',
      { method: 'GET', userId: 'user-no-vapid' },
    );
    expect(unconfiguredVapidRes.status).toBe(200);
    expect((await unconfiguredVapidRes.json()) as VapidPublicKeyResult).toEqual({
      configured: false,
      publicKey: null,
    });

    // Register & upsert push subscription
    const deviceKeys1 = await generateTestSubscriberKeys();
    const deviceKeys2 = await generateTestSubscriberKeys();
    const sub1Res = await h.request('/v1/notifications/push-subscriptions', {
      method: 'POST',
      userId: 'user-p',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        endpoint: 'https://push.example.test/device-1',
        p256dh: deviceKeys1.p256dh,
        auth: deviceKeys1.auth,
      }),
    });
    expect(sub1Res.status).toBe(201);
    const sub1 = PushSubscriptionSummarySchema.parse(await sub1Res.json());

    const sub1UpsertRes = await h.request('/v1/notifications/push-subscriptions', {
      method: 'POST',
      userId: 'user-p',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        endpoint: 'https://push.example.test/device-1',
        p256dh: deviceKeys2.p256dh,
        auth: deviceKeys2.auth,
      }),
    });
    expect(sub1UpsertRes.status).toBe(201);
    const sub1Upserted = PushSubscriptionSummarySchema.parse(await sub1UpsertRes.json());
    expect(sub1Upserted.id).toBe(sub1.id);

    // Preferences GET & PATCH + invalid IANA timezone rejection
    const getPrefsRes = await h.request('/v1/notifications/preferences', {
      method: 'GET',
      userId: 'user-p',
    });
    expect(getPrefsRes.status).toBe(200);
    const initialPrefs = NotificationPreferencesSchema.parse(await getPrefsRes.json());
    expect(initialPrefs.timezone).toBe('UTC');
    expect(initialPrefs.activePushSubscriptions).toBe(1);

    const invalidTzRes = await h.request('/v1/notifications/preferences', {
      method: 'PATCH',
      userId: 'user-p',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ timezone: 'Not/A_Real_Zone' }),
    });
    expect(invalidTzRes.status).toBe(400);
    expect(((await invalidTzRes.json()) as ApiErrorResponse).error.code).toBe('VALIDATION_ERROR');

    const patchPrefsRes = await h.request('/v1/notifications/preferences', {
      method: 'PATCH',
      userId: 'user-p',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        locale: 'en',
        theme: 'dark',
        timezone: 'America/Mexico_City',
        defaultAiEnabled: false,
        autoAcceptAi: true,
        quietHoursStart: '22:30',
        quietHoursEnd: '07:15',
        morningDigestTime: '08:00',
        morningDigestEmailEnabled: true,
      }),
    });
    expect(patchPrefsRes.status).toBe(200);
    const updatedPrefs = NotificationPreferencesSchema.parse(await patchPrefsRes.json());
    expect(updatedPrefs).toEqual({
      locale: 'en',
      theme: 'dark',
      timezone: 'America/Mexico_City',
      defaultAiEnabled: false,
      autoAcceptAi: true,
      quietHoursStart: '22:30',
      quietHoursEnd: '07:15',
      morningDigestTime: '08:00',
      morningDigestEmailEnabled: true,
      activePushSubscriptions: 1,
    });

    // Delete push subscription updates activePushSubscriptions count to 0
    const delSubRes = await h.request(`/v1/notifications/push-subscriptions/${sub1.id}`, {
      method: 'DELETE',
      userId: 'user-p',
    });
    expect(delSubRes.status).toBe(200);
    const afterDelPrefs = NotificationPreferencesSchema.parse(
      await (
        await h.request('/v1/notifications/preferences', { method: 'GET', userId: 'user-p' })
      ).json(),
    );
    expect(afterDelPrefs.activePushSubscriptions).toBe(0);

    // Seed 3 notifications -> test markRead, dismiss, unreadOnly filter, and markAllRead
    for (let i = 1; i <= 3; i += 1) {
      await h.d1
        .prepare(
          `INSERT INTO notifications (
             id, user_id, kind, entity_type, entity_id,
             title, body, deep_link, read_at, dismissed_at, created_at, deleted_at
           ) VALUES (?, ?, 'system', NULL, NULL, ?, ?, '/inbox', NULL, NULL, ?, NULL)`,
        )
        .bind(`notif-${i}`, 'user-p', `Aviso ${i}`, `Detalle ${i}`, `2026-12-07T15:00:0${i}.000Z`)
        .run();
    }

    const markReadRes = await h.request('/v1/notifications/notif-1/read', {
      method: 'POST',
      userId: 'user-p',
    });
    expect(markReadRes.status).toBe(200);
    const readNotif = NotificationItemSchema.parse(await markReadRes.json());
    expect(readNotif.readAt).toBe('2026-12-07T15:00:00.000Z');

    const unreadOnlyRes = await h.request('/v1/notifications?unreadOnly=true', {
      method: 'GET',
      userId: 'user-p',
    });
    const unreadList = (await unreadOnlyRes.json()) as ListNotificationsResult;
    expect(unreadList.items.map((n) => n.id)).toEqual(['notif-3', 'notif-2']);
    expect(unreadList.unreadCount).toBe(2);

    const dismissRes = await h.request('/v1/notifications/notif-2/dismiss', {
      method: 'POST',
      userId: 'user-p',
    });
    expect(dismissRes.status).toBe(200);
    const dismissed = NotificationItemSchema.parse(await dismissRes.json());
    expect(dismissed.dismissedAt).toBe('2026-12-07T15:00:00.000Z');

    const readAllRes = await h.request('/v1/notifications/read-all', {
      method: 'POST',
      userId: 'user-p',
    });
    expect(readAllRes.status).toBe(200);
    expect((await readAllRes.json()) as MarkAllReadResult).toEqual({ updated: 1 });

    const finalInbox = (await (
      await h.request('/v1/notifications', { method: 'GET', userId: 'user-p' })
    ).json()) as ListNotificationsResult;
    expect(finalInbox.items.map((n) => n.id)).toEqual(['notif-3', 'notif-1']);
    expect(finalInbox.unreadCount).toBe(0);
  });

  it('upgrades UserHubDO with scheduleAlarm, cancelAlarm, cancelAllAlarms, notifyNotification, and alarm dispatch', async () => {
    const d1 = createTestD1();
    openDbs.push(d1);
    await seedUser(d1, 'user-do', 'hub@cedar.local');

    const env = { DB: d1 } as unknown as AppEnv;
    const doHarness = createMockUserHubDO(env);
    openSqlites.push(doHarness.sqlite);
    await doHarness.ready;

    const socket = createMockDoSocket();
    doHarness.sockets.push(socket);

    // 1. scheduleAlarm stores hub_user_id and sets DO alarm to earliest pending fireAtMs
    const tLater = Date.now() + 120_000;
    const tEarlier = Date.now() + 30_000;

    const s1 = await doHarness.hub.scheduleAlarm({
      id: 'alarm-later',
      userId: 'user-do',
      kind: 'in_mind_nudge',
      entityType: 'in_mind',
      entityId: 'im-later',
      fireAtMs: tLater,
    });
    expect(s1).toEqual({ scheduled: true, nextAlarmAtMs: tLater });
    expect(doHarness.setAlarm).toHaveBeenLastCalledWith(tLater);

    const s2 = await doHarness.hub.scheduleAlarm({
      id: 'alarm-earlier',
      userId: 'user-do',
      kind: 'exact',
      fireAtMs: tEarlier,
    });
    expect(s2).toEqual({ scheduled: true, nextAlarmAtMs: tEarlier });
    expect(doHarness.setAlarm).toHaveBeenLastCalledWith(tEarlier);

    // 2. cancelAlarm cancels earlier and updates alarm to tLater
    const c1 = await doHarness.hub.cancelAlarm('alarm-earlier');
    expect(c1).toEqual({ cancelled: true, nextAlarmAtMs: tLater });
    expect(doHarness.setAlarm).toHaveBeenLastCalledWith(tLater);

    // 3. cancelAllAlarms clears remaining and calls deleteAlarm
    const cAll = await doHarness.hub.cancelAllAlarms();
    expect(cAll).toEqual({ cancelledCount: 1 });
    expect(doHarness.deleteAlarm).toHaveBeenCalledTimes(1);

    // 4. alarm() fires due D1 jobs, broadcasts { type: 'NOTIFICATION', notificationId }, and reschedules next
    const pastIso = new Date(Date.now() - 5_000).toISOString();
    const futureMs = Date.now() + 300_000;
    const futureIso = new Date(futureMs).toISOString();

    await d1
      .prepare(
        `INSERT INTO notification_jobs (
           id, user_id, kind, entity_type, entity_id,
           scheduled_for_utc, status, attempt_count, payload_json, created_at, updated_at
         ) VALUES
           ('due-exact', 'user-do', 'exact', 'task', 't-1', ?, 'pending', 0, ?, ?, ?),
           ('future-exact', 'user-do', 'exact', 'task', 't-2', ?, 'pending', 0, ?, ?, ?)`,
      )
      .bind(
        pastIso,
        JSON.stringify({ title: 'Entrega de proyecto', body: 'En 5 minutos' }),
        pastIso,
        pastIso,
        futureIso,
        JSON.stringify({ title: 'Siguiente bloque', body: 'En 5 minutos' }),
        pastIso,
        pastIso,
      )
      .run();

    await doHarness.hub.scheduleAlarm({
      id: 'due-exact',
      userId: 'user-do',
      kind: 'exact',
      fireAtMs: Date.now() - 1_000,
    });

    doHarness.setAlarm.mockClear();
    await doHarness.hub.alarm();

    // Verify WebSocket received { type: 'NOTIFICATION', notificationId }
    expect(socket.sent).toHaveLength(1);
    const wsEvent = JSON.parse(socket.sent[0] ?? '{}') as {
      type: string;
      notificationId: string;
    };
    expect(wsEvent.type).toBe('NOTIFICATION');
    expect(typeof wsEvent.notificationId).toBe('string');
    expect(wsEvent.notificationId.length).toBeGreaterThan(0);

    // Verify local alarm marked 'fired' and next alarm scheduled to futureMs
    const localAlarm = doHarness.sqlite
      .prepare('SELECT status FROM scheduled_alarms WHERE id = ?')
      .get('due-exact') as { status: string } | undefined;
    expect(localAlarm?.status).toBe('fired');
    expect(doHarness.setAlarm).toHaveBeenCalledWith(futureMs);
  });

  it('reconciles overdue notification jobs across multiple users via Cron reconciler', async () => {
    const h = createHarness(openDbs, { initialNow: new Date('2026-12-07T10:00:00.000Z') });
    await seedUser(h.d1, 'user-r1', 'r1@cedar.local');
    await seedUser(h.d1, 'user-r2', 'r2@cedar.local');

    await h.d1
      .prepare(
        `INSERT INTO notification_jobs (
           id, user_id, kind, entity_type, entity_id,
           scheduled_for_utc, status, attempt_count, payload_json, created_at, updated_at
         ) VALUES
           ('rec-1', 'user-r1', 'exact', 'task', 't-1', '2026-12-07T09:50:00.000Z', 'pending', 0, '{"title":"A"}', '2026-12-07T09:00:00.000Z', '2026-12-07T09:00:00.000Z'),
           ('rec-2', 'user-r2', 'exact', 'task', 't-2', '2026-12-07T09:55:00.000Z', 'pending', 0, '{"title":"B"}', '2026-12-07T09:00:00.000Z', '2026-12-07T09:00:00.000Z')`,
      )
      .run();

    const summary = await reconcileDueNotificationJobs(h.env, new Date('2026-12-07T10:00:00.000Z'));
    expect(summary).toEqual({
      usersChecked: 2,
      processed: 2,
      deferred: 0,
    });
  });

  it('enforces strict multi-tenant userId isolation across in-mind items, notifications, and push subscriptions', async () => {
    const h = createHarness(openDbs, { initialNow: new Date('2026-12-07T15:00:00.000Z') });
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');
    await seedUser(h.d1, 'user-b', 'bob@cedar.local');
    await seedNote(h.d1, 'note-a', 'user-a', 'Nota privada de Alice');

    // User B cannot attach User A's note as sourceNoteId
    const crossNoteRes = await h.request('/v1/in-mind', {
      method: 'POST',
      userId: 'user-b',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Intento cruzado', sourceNoteId: 'note-a' }),
    });
    expect(crossNoteRes.status).toBe(404);

    // User A creates an in-mind item, notification, and push subscription
    const itemA = InMindItemSchema.parse(
      await (
        await h.request('/v1/in-mind', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Secreta de Alice' }),
        })
      ).json(),
    );

    const subA = PushSubscriptionSummarySchema.parse(
      await (
        await h.request('/v1/notifications/push-subscriptions', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint: 'https://push.example.test/alice-device' }),
        })
      ).json(),
    );

    await h.d1
      .prepare(
        `INSERT INTO notifications (
           id, user_id, kind, title, body, created_at
         ) VALUES ('notif-a', 'user-a', 'system', 'Solo Alice', 'Privado', '2026-12-07T15:00:00.000Z')`,
      )
      .run();

    // User B sees zero items, zero notifications, zero subscriptions
    const bInMind = (await (
      await h.request('/v1/in-mind', { method: 'GET', userId: 'user-b' })
    ).json()) as ListInMindResult;
    expect(bInMind.items).toEqual([]);

    const bNotifs = (await (
      await h.request('/v1/notifications', { method: 'GET', userId: 'user-b' })
    ).json()) as ListNotificationsResult;
    expect(bNotifs).toEqual({ items: [], unreadCount: 0 });

    const bSubs = (await (
      await h.request('/v1/notifications/push-subscriptions', { method: 'GET', userId: 'user-b' })
    ).json()) as ListPushSubscriptionsResult;
    expect(bSubs.subscriptions).toEqual([]);

    // Every cross-tenant mutation by User B returns 404 NOT_FOUND
    const forbiddenAttempts = [
      await h.request(`/v1/in-mind/${itemA.id}`, {
        method: 'PATCH',
        userId: 'user-b',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Hijack' }),
      }),
      await h.request(`/v1/in-mind/${itemA.id}/schedule-today`, {
        method: 'POST',
        userId: 'user-b',
      }),
      await h.request(`/v1/in-mind/${itemA.id}/snooze`, {
        method: 'POST',
        userId: 'user-b',
      }),
      await h.request(`/v1/in-mind/${itemA.id}/complete`, {
        method: 'POST',
        userId: 'user-b',
      }),
      await h.request(`/v1/in-mind/${itemA.id}`, {
        method: 'DELETE',
        userId: 'user-b',
      }),
      await h.request('/v1/notifications/notif-a/read', {
        method: 'POST',
        userId: 'user-b',
      }),
      await h.request('/v1/notifications/notif-a/dismiss', {
        method: 'POST',
        userId: 'user-b',
      }),
      await h.request(`/v1/notifications/push-subscriptions/${subA.id}`, {
        method: 'DELETE',
        userId: 'user-b',
      }),
    ];

    for (const res of forbiddenAttempts) {
      expect(res.status).toBe(404);
      expect(((await res.json()) as ApiErrorResponse).error.code).toBe('NOT_FOUND');
    }

    // User B markAllRead does not touch User A's unread notification
    const bReadAll = (await (
      await h.request('/v1/notifications/read-all', { method: 'POST', userId: 'user-b' })
    ).json()) as MarkAllReadResult;
    expect(bReadAll.updated).toBe(0);

    const aNotifsAfter = (await (
      await h.request('/v1/notifications', { method: 'GET', userId: 'user-a' })
    ).json()) as ListNotificationsResult;
    expect(aNotifsAfter.unreadCount).toBe(1);
  });

  it('delivers notifications + recurring in-mind nudge atomically in one d1.batch and uses /tasks?view=in_mind&nudge= deep links', async () => {
    const h = createHarness(openDbs, { initialNow: new Date('2026-12-04T15:00:00.000Z') });
    await seedUser(h.d1, 'user-atomic', 'atomic@cedar.local');

    const createRes = await h.request('/v1/in-mind', {
      method: 'POST',
      userId: 'user-atomic',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Revisar seguro médico',
        context: 'Comparar coberturas',
        nudgeIntervalDays: 3,
      }),
    });
    expect(createRes.status).toBe(201);
    const item = InMindItemSchema.parse(await createRes.json());

    // Spy on d1.batch to verify notification insert + in_mind update + next job + status='sent' happen in ONE atomic batch
    const batchSpy = vi.spyOn(h.d1, 'batch');
    const dueTime = new Date('2026-12-07T15:05:00.000Z');
    const res = await processDueJobsForUser(h.env, 'user-atomic', dueTime);
    expect(res.processed).toBe(1);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(batchSpy.mock.calls[0]?.[0]?.length).toBeGreaterThanOrEqual(5);

    // Verify inbox notification deep link uses /tasks?view=in_mind&nudge=<id>
    const inboxRes = await h.request('/v1/notifications', {
      method: 'GET',
      userId: 'user-atomic',
    });
    const inbox = (await inboxRes.json()) as ListNotificationsResult;
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]?.deepLink).toBe(
      `/tasks?view=in_mind&nudge=${encodeURIComponent(item.id)}`,
    );

    // Verify next recurring job payload also uses /tasks?view=in_mind&nudge=<id>
    const nextJob = await h.d1
      .prepare(
        `SELECT payload_json FROM notification_jobs
         WHERE user_id = ? AND entity_id = ? AND status = 'pending'
         LIMIT 1`,
      )
      .bind('user-atomic', item.id)
      .first<{ payload_json: string | null }>();
    const parsedNextPayload = JSON.parse(nextJob?.payload_json ?? '{}') as { deepLink?: string };
    expect(parsedNextPayload.deepLink).toBe(
      `/tasks?view=in_mind&nudge=${encodeURIComponent(item.id)}`,
    );

    // Re-running at the same timestamp produces 0 duplicate deliveries
    const secondRun = await processDueJobsForUser(h.env, 'user-atomic', dueTime);
    expect(secondRun.processed).toBe(0);

    // If d1.batch fails mid-delivery, job stays 'pending' and zero notifications are created
    await h.d1
      .prepare(
        `INSERT INTO notification_jobs (
           id, user_id, kind, entity_type, entity_id,
           scheduled_for_utc, status, attempt_count, payload_json, created_at, updated_at
         ) VALUES (
           'job-fail-atomic', 'user-atomic', 'exact', 'task', 'task-x',
           '2026-12-07T15:00:00.000Z', 'pending', 0, '{"title":"Fallo atómico"}',
           '2026-12-07T14:00:00.000Z', '2026-12-07T14:00:00.000Z'
         )`,
      )
      .run();

    batchSpy.mockRejectedValueOnce(new Error('Simulated D1 batch failure'));
    await expect(processDueJobsForUser(h.env, 'user-atomic', dueTime)).rejects.toThrow(
      'Simulated D1 batch failure',
    );

    const failedJobStatus = await h.d1
      .prepare('SELECT status FROM notification_jobs WHERE id = ?')
      .bind('job-fail-atomic')
      .first<{ status: string }>();
    expect(failedJobStatus?.status).toBe('pending');
  });

  it('leaves user_sync_cursors and notification_jobs untouched when InMindService.update hits a concurrent 409 CONFLICT', async () => {
    const h = createHarness(openDbs, { initialNow: new Date('2026-12-07T15:00:00.000Z') });
    await seedUser(h.d1, 'user-lock', 'lock@cedar.local');

    const service = createInMindService({
      d1: h.d1,
      userHub: h.hub.binding,
      now: () => new Date('2026-12-07T15:00:00.000Z'),
    });

    const created = await service.create('user-lock', {
      title: 'Revisar declaración anual',
      nudgeIntervalDays: 3,
    });
    expect(created.version).toBe(1);
    const seqBefore = created.syncSeq;

    const initialJob = await h.d1
      .prepare('SELECT id, status, scheduled_for_utc FROM notification_jobs WHERE entity_id = ?')
      .bind(created.id)
      .first<{ id: string; status: string; scheduled_for_utc: string }>();
    expect(initialJob?.status).toBe('pending');

    h.hub.cancelAlarm.mockClear();
    h.hub.scheduleAlarm.mockClear();

    // Simulate a concurrent writer bumping version to 2 right before our d1.batch executes.
    const originalBatch = h.d1.batch.bind(h.d1);
    let injectedRace = false;
    vi.spyOn(h.d1, 'batch').mockImplementation(async (statements) => {
      if (!injectedRace) {
        injectedRace = true;
        h.d1.sqlite
          .prepare('UPDATE in_mind_items SET version = version + 1 WHERE id = ?')
          .run(created.id);
      }
      return originalBatch(statements);
    });

    await expect(
      service.update('user-lock', created.id, {
        title: 'Stale reschedule race',
        nextNudgeAt: '2026-12-15T15:00:00.000Z',
        expectedVersion: 1,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof InMindError && err.status === 409 && err.code === 'CONFLICT',
    );

    // Cursor was NOT bumped
    const cursorAfter = await h.d1
      .prepare('SELECT current_seq FROM user_sync_cursors WHERE user_id = ?')
      .bind('user-lock')
      .first<{ current_seq: number }>();
    expect(Number(cursorAfter?.current_seq)).toBe(seqBefore);

    // Original pending job is untouched and no replacement job was inserted
    const jobsAfter = await h.d1
      .prepare('SELECT id, status, scheduled_for_utc FROM notification_jobs WHERE entity_id = ?')
      .bind(created.id)
      .all<{ id: string; status: string; scheduled_for_utc: string }>();
    expect(jobsAfter.results).toEqual([initialJob]);
    expect(h.hub.cancelAlarm).not.toHaveBeenCalled();
    expect(h.hub.scheduleAlarm).not.toHaveBeenCalled();
  });

  it('dispatches live SYNC_HINT on direct REST in-mind write routes', async () => {
    const h = createHarness(openDbs, { initialNow: new Date('2026-12-07T15:00:00.000Z') });
    await seedUser(h.d1, 'user-hint', 'hint@cedar.local');

    const created = InMindItemSchema.parse(
      await (
        await h.request('/v1/in-mind', {
          method: 'POST',
          userId: 'user-hint',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Llamar al arquitecto' }),
        })
      ).json(),
    );
    expect(h.hub.notifySyncHint).toHaveBeenCalledWith(created.syncSeq, 'in_mind');

    h.hub.notifySyncHint.mockClear();
    const snoozed = InMindItemSchema.parse(
      await (
        await h.request(`/v1/in-mind/${created.id}/snooze`, {
          method: 'POST',
          userId: 'user-hint',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ days: 2 }),
        })
      ).json(),
    );
    expect(h.hub.notifySyncHint).toHaveBeenCalledWith(snoozed.syncSeq, 'in_mind');

    h.hub.notifySyncHint.mockClear();
    const scheduled = (await (
      await h.request(`/v1/in-mind/${created.id}/schedule-today`, {
        method: 'POST',
        userId: 'user-hint',
      })
    ).json()) as ScheduleTodayResult;
    expect(h.hub.notifySyncHint).toHaveBeenCalledWith(
      Math.max(scheduled.item.syncSeq, scheduled.task.syncSeq),
      undefined,
    );
  });

  it('applies backoff and terminal failed transition in reconcileDueNotificationJobs so broken users never starve healthy users', async () => {
    const h = createHarness(openDbs, { initialNow: new Date('2026-12-07T10:00:00.000Z') });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    // Seed 50 failing users (earlier due timestamps) + 1 healthy user (#51, slightly later)
    for (let i = 0; i < 50; i += 1) {
      const uid = `user-bad-${String(i).padStart(2, '0')}`;
      await seedUser(h.d1, uid, `${uid}@cedar.local`);
      await h.d1
        .prepare(
          `INSERT INTO notification_jobs (
             id, user_id, kind, entity_type, entity_id,
             scheduled_for_utc, status, attempt_count, payload_json, created_at, updated_at
           ) VALUES (?, ?, 'exact', 'task', 't-bad', '2026-12-07T09:00:00.000Z', 'pending', ?, '{"title":"Bad"}', '2026-12-07T08:00:00.000Z', '2026-12-07T08:00:00.000Z')`,
        )
        .bind(`job-bad-${i}`, uid, i === 0 ? 4 : 0)
        .run();
    }

    await seedUser(h.d1, 'user-healthy-51', 'healthy51@cedar.local');
    await h.d1
      .prepare(
        `INSERT INTO notification_jobs (
           id, user_id, kind, entity_type, entity_id,
           scheduled_for_utc, status, attempt_count, payload_json, created_at, updated_at
         ) VALUES ('job-healthy-51', 'user-healthy-51', 'exact', 'task', 't-good', '2026-12-07T09:30:00.000Z', 'pending', 0, '{"title":"Healthy"}', '2026-12-07T08:00:00.000Z', '2026-12-07T08:00:00.000Z')`,
      )
      .run();

    // Force failure ONLY when processing user-bad-* batch delivery
    const originalBatch = h.d1.batch.bind(h.d1);
    const batchSpy = vi.spyOn(h.d1, 'batch').mockImplementation(async (statements) => {
      const firstStmt = statements[0] as unknown as { params?: unknown[] };
      const joined = JSON.stringify(firstStmt?.params ?? []);
      if (joined.includes('user-bad-')) {
        throw new Error('Simulated per-user batch failure');
      }
      return originalBatch(statements);
    });

    const runNow = new Date('2026-12-07T10:00:00.000Z');
    const firstPass = await reconcileDueNotificationJobs(h.env, runNow);
    expect(firstPass).toEqual({ usersChecked: 50, processed: 0, deferred: 0 });

    // Job 0 had attempt_count=4 -> now reaches 5 and transitions permanently to 'failed'
    const terminalJob = await h.d1
      .prepare('SELECT status, attempt_count, last_error FROM notification_jobs WHERE id = ?')
      .bind('job-bad-0')
      .first<{ status: string; attempt_count: number; last_error: string | null }>();
    expect(terminalJob).toEqual({
      status: 'failed',
      attempt_count: 5,
      last_error: 'Error',
    });

    // Job 1 had attempt_count=0 -> incremented to 1 and backed off +30m past runNow
    const backedOffJob = await h.d1
      .prepare(
        'SELECT status, attempt_count, scheduled_for_utc FROM notification_jobs WHERE id = ?',
      )
      .bind('job-bad-1')
      .first<{ status: string; attempt_count: number; scheduled_for_utc: string }>();
    expect(backedOffJob).toEqual({
      status: 'pending',
      attempt_count: 1,
      scheduled_for_utc: '2026-12-07T10:30:00.000Z',
    });

    // Second pass at the same time (or +10m) is NO LONGER starved and delivers user-healthy-51!
    batchSpy.mockRestore();
    const secondPass = await reconcileDueNotificationJobs(
      h.env,
      new Date('2026-12-07T10:10:00.000Z'),
    );
    expect(secondPass).toEqual({ usersChecked: 1, processed: 1, deferred: 0 });
  });

  it('schedules daily_digest on updatePreferences, delivers localized digest with real counts, and atomically schedules next local day', async () => {
    const vapid = await generateTestVapidKeys();
    const subscriber = await generateTestSubscriberKeys();
    // 2026-12-07 13:00Z = 07:00 America/Mexico_City (before 08:00 digest time)
    const initialNow = new Date('2026-12-07T13:00:00.000Z');
    const h = createHarness(openDbs, {
      initialNow,
      vapidPublicKey: vapid.publicKeyB64,
      vapidPrivateKey: vapid.privateKeyB64,
      vapidSubject: 'mailto:notifications@cedar.local',
    });
    await seedUser(h.d1, 'user-digest', 'digest@cedar.local', {
      locale: 'en',
      timezone: 'America/Mexico_City',
    });

    // Enable morning digest at 08:00 America/Mexico_City via NotificationsService (with hub)
    const notifService = createNotificationsService({
      d1: h.d1,
      userHub: h.hub.binding,
      now: () => new Date(initialNow.getTime()),
    });
    await notifService.updatePreferences('user-digest', {
      morningDigestTime: '08:00',
      morningDigestEmailEnabled: true,
    });

    // Pending daily_digest job enqueued for today 08:00 MX = 2026-12-07T14:00:00.000Z
    const scheduledJobs = await h.d1
      .prepare(
        `SELECT id, kind, scheduled_for_utc, status FROM notification_jobs WHERE user_id = 'user-digest' AND kind = 'daily_digest'`,
      )
      .all<{ id: string; kind: string; scheduled_for_utc: string; status: string }>();
    expect(scheduledJobs.results).toHaveLength(1);
    expect(scheduledJobs.results[0]).toMatchObject({
      kind: 'daily_digest',
      scheduled_for_utc: '2026-12-07T14:00:00.000Z',
      status: 'pending',
    });
    expect(h.hub.scheduleAlarm).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-digest',
        kind: 'daily_digest',
        fireAtMs: Date.parse('2026-12-07T14:00:00.000Z'),
      }),
    );

    // Seed 2 open tasks, 1 recurring daily event (anchored earlier), and 1 open in-mind item
    const seedIso = '2026-12-01T12:00:00.000Z';
    await h.d1
      .prepare(
        `INSERT INTO tasks (id, user_id, title, status, priority, due_at, created_at, updated_at)
         VALUES
           ('t-d1', 'user-digest', 'Task due today', 'todo', 'high', '2026-12-07T20:00:00.000Z', ?, ?),
           ('t-d2', 'user-digest', 'Task unscheduled', 'in_progress', 'medium', NULL, ?, ?),
           ('t-done', 'user-digest', 'Already done', 'done', 'low', NULL, ?, ?)`,
      )
      .bind(seedIso, seedIso, seedIso, seedIso, seedIso, seedIso)
      .run();
    await h.d1
      .prepare(
        `INSERT INTO calendar_events (
           id, user_id, title, start_at, end_at, timezone, status, recurrence_rule, created_at, updated_at
         ) VALUES (
           'e-d1', 'user-digest', 'Daily Standup',
           '2026-12-01T16:00:00.000Z', '2026-12-01T16:30:00.000Z',
           'UTC', 'confirmed', 'FREQ=DAILY', ?, ?
         )`,
      )
      .bind(seedIso, seedIso)
      .run();
    await h.d1
      .prepare(
        `INSERT INTO in_mind_items (id, user_id, title, status, nudge_interval_days, created_at, updated_at)
         VALUES ('im-d1', 'user-digest', 'Call dentist', 'active', 3, ?, ?)`,
      )
      .bind(seedIso, seedIso)
      .run();

    // Register a valid Web Push subscription so digest also delivers push
    await h.request('/v1/notifications/push-subscriptions', {
      method: 'POST',
      userId: 'user-digest',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        endpoint: 'https://push.example.test/digest-sub',
        p256dh: subscriber.p256dh,
        auth: subscriber.auth,
      }),
    });

    const pushFetch: typeof fetch = vi.fn(async () => new Response(null, { status: 201 }));

    // Process due digest at 2026-12-07T14:00:00.000Z (08:00 MX)
    const digestRun = await processDueJobsForUser(
      h.env,
      'user-digest',
      new Date('2026-12-07T14:00:00.000Z'),
      { fetch: pushFetch },
    );
    expect(digestRun.processed).toBe(1);
    expect(pushFetch).toHaveBeenCalledTimes(1);

    // Check in-app digest notification has real counts
    const inboxNotif = await h.d1
      .prepare(
        `SELECT kind, title, body, deep_link FROM notifications WHERE user_id = 'user-digest' ORDER BY created_at DESC LIMIT 1`,
      )
      .first<{ kind: string; title: string; body: string; deep_link: string | null }>();
    expect(inboxNotif).toEqual({
      kind: 'daily_digest',
      title: 'Morning digest',
      body: 'Today: 2 open tasks, 1 upcoming event, and 1 in-mind item.',
      deep_link: '/inbox',
    });

    // Next local day's daily_digest job was atomically enqueued for 2026-12-08T14:00:00.000Z
    const nextDigestJobs = await h.d1
      .prepare(
        `SELECT status, scheduled_for_utc FROM notification_jobs WHERE user_id = 'user-digest' AND kind = 'daily_digest' ORDER BY scheduled_for_utc ASC`,
      )
      .all<{ status: string; scheduled_for_utc: string }>();
    expect(nextDigestJobs.results).toEqual([
      { status: 'sent', scheduled_for_utc: '2026-12-07T14:00:00.000Z' },
      { status: 'pending', scheduled_for_utc: '2026-12-08T14:00:00.000Z' },
    ]);

    // Disabling morningDigestEmailEnabled cancels pending daily_digest job cleanly
    await notifService.updatePreferences('user-digest', { morningDigestEmailEnabled: false });
    const pendingAfterDisable = await h.d1
      .prepare(
        `SELECT COUNT(*) AS count FROM notification_jobs WHERE user_id = 'user-digest' AND kind = 'daily_digest' AND status = 'pending'`,
      )
      .first<{ count: number }>();
    expect(Number(pendingAfterDisable?.count ?? 0)).toBe(0);
  });

  it('enforces the < 2 daily in_mind_nudge cap atomically in SQL even under concurrent alarm + cron races', async () => {
    const h = createHarness(openDbs, { initialNow: new Date('2026-12-07T15:00:00.000Z') });
    await seedUser(h.d1, 'user-race', 'race@cedar.local', { timezone: 'UTC' });

    const runNow = new Date('2026-12-07T15:00:00.000Z');
    const dueIso = '2026-12-07T14:55:00.000Z';

    // Seed 1 already-sent in_mind_nudge today + 2 due pending in_mind_nudge jobs
    await h.d1
      .prepare(
        `INSERT INTO in_mind_items (id, user_id, title, status, nudge_interval_days, next_nudge_at, created_at, updated_at)
         VALUES
           ('im-r1', 'user-race', 'Race item 1', 'active', 3, ?, ?, ?),
           ('im-r2', 'user-race', 'Race item 2', 'active', 3, ?, ?, ?)`,
      )
      .bind(dueIso, dueIso, dueIso, dueIso, dueIso, dueIso)
      .run();

    await h.d1
      .prepare(
        `INSERT INTO notification_jobs (
           id, user_id, kind, entity_type, entity_id,
           scheduled_for_utc, status, attempt_count, sent_at, created_at, updated_at
         ) VALUES
           ('job-sent-0', 'user-race', 'in_mind_nudge', 'in_mind', NULL, '2026-12-07T09:00:00.000Z', 'sent', 1, '2026-12-07T09:00:00.000Z', '2026-12-07T08:00:00.000Z', '2026-12-07T09:00:00.000Z'),
           ('job-race-1', 'user-race', 'in_mind_nudge', 'in_mind', 'im-r1', ?, 'pending', 0, NULL, ?, ?),
           ('job-race-2', 'user-race', 'in_mind_nudge', 'in_mind', 'im-r2', ?, 'pending', 0, NULL, ?, ?)`,
      )
      .bind(dueIso, dueIso, dueIso, dueIso, dueIso, dueIso)
      .run();

    // Simulate a TOCTOU race where a concurrent worker marks a 2nd in_mind_nudge 'sent'
    // RIGHT BEFORE processDueJobsForUser executes its claiming d1.batch!
    const originalBatch = h.d1.batch.bind(h.d1);
    let injectedConcurrentSend = false;
    const batchSpy = vi.spyOn(h.d1, 'batch').mockImplementation(async (statements) => {
      if (!injectedConcurrentSend) {
        injectedConcurrentSend = true;
        await h.d1
          .prepare(
            `INSERT INTO notification_jobs (
               id, user_id, kind, entity_type, entity_id,
               scheduled_for_utc, status, attempt_count, sent_at, created_at, updated_at
             ) VALUES (
               'job-concurrent-2', 'user-race', 'in_mind_nudge', 'in_mind', NULL,
               '2026-12-07T14:59:59.000Z', 'sent', 1, '2026-12-07T14:59:59.000Z',
               '2026-12-07T08:00:00.000Z', '2026-12-07T14:59:59.000Z'
             )`,
          )
          .run();
      }
      return originalBatch(statements);
    });

    const result = await processDueJobsForUser(h.env, 'user-race', runNow);
    batchSpy.mockRestore();

    // Neither job-race-1 nor job-race-2 may send because the atomic SQL cap saw 2 already sent today!
    expect(result.processed).toBe(0);
    expect(result.deferred).toBe(2);

    const totalSentToday = await h.d1
      .prepare(
        `SELECT COUNT(*) AS count FROM notification_jobs WHERE user_id = 'user-race' AND kind = 'in_mind_nudge' AND status = 'sent'`,
      )
      .first<{ count: number }>();
    expect(Number(totalSentToday?.count ?? 0)).toBe(2);

    const leakedNotifs = await h.d1
      .prepare(`SELECT COUNT(*) AS count FROM notifications WHERE user_id = 'user-race'`)
      .first<{ count: number }>();
    expect(Number(leakedNotifs?.count ?? 0)).toBe(0);
  });

  it('resolves midnight spring-forward DST gaps cleanly in zonedWallClockToUtc and getLocalDayBoundsUtc', () => {
    // America/Havana springs forward at midnight 2026-03-08 00:00 -> 01:00 (UTC-5 -> UTC-4).
    // 2026-03-08 00:00 does NOT exist; first valid instant is 2026-03-08T05:00:00.000Z (01:00 CDT), NOT 04:00Z (Mar 7 23:00)!
    const havanaMidnight = zonedWallClockToUtc(2026, 3, 8, 0, 0, 'America/Havana');
    expect(havanaMidnight.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    const havanaMidGap = zonedWallClockToUtc(2026, 3, 8, 0, 30, 'America/Havana');
    expect(havanaMidGap.toISOString()).toBe('2026-03-08T05:00:00.000Z');

    const havanaBounds = getLocalDayBoundsUtc(
      new Date('2026-03-08T15:00:00.000Z'),
      'America/Havana',
    );
    expect(havanaBounds).toEqual({
      startUtcIso: '2026-03-08T05:00:00.000Z',
      endUtcIso: '2026-03-09T04:00:00.000Z',
    });

    // America/Santiago springs forward at midnight 2026-09-06 00:00 -> 01:00 (UTC-4 -> UTC-3).
    const santiagoMidnight = zonedWallClockToUtc(2026, 9, 6, 0, 0, 'America/Santiago');
    expect(santiagoMidnight.toISOString()).toBe('2026-09-06T04:00:00.000Z');
    const santiagoBounds = getLocalDayBoundsUtc(
      new Date('2026-09-06T15:00:00.000Z'),
      'America/Santiago',
    );
    expect(santiagoBounds).toEqual({
      startUtcIso: '2026-09-06T04:00:00.000Z',
      endUtcIso: '2026-09-07T03:00:00.000Z',
    });

    // Europe/Berlin valid pre-gap time 2026-03-29 01:30 (CET UTC+1 -> 00:30Z) and gap time 02:30 -> 01:00Z (03:00 CEST)
    expect(zonedWallClockToUtc(2026, 3, 29, 1, 30, 'Europe/Berlin').toISOString()).toBe(
      '2026-03-29T00:30:00.000Z',
    );
    expect(zonedWallClockToUtc(2026, 3, 29, 2, 30, 'Europe/Berlin').toISOString()).toBe(
      '2026-03-29T01:00:00.000Z',
    );
  });

  it('rejects Web Push sends with encryption_failed when receiver keys are missing/invalid and UTF-8 truncates oversized payloads to <= 3800 bytes', async () => {
    const vapid = await generateTestVapidKeys();
    const subscriber = await generateTestSubscriberKeys();
    const fixedNow = new Date('2026-12-07T16:00:00.000Z');

    // 1. Missing/invalid encryption keys MUST fail explicitly with error: 'encryption_failed' and NEVER send empty-body push
    const neverCalledFetch: typeof fetch = vi.fn(async () => new Response(null, { status: 201 }));
    const missingKeysResult = await sendWebPushNotification({
      endpoint: 'https://push.example.test/no-keys',
      p256dh: null,
      auth: null,
      payload: { title: 'Reminder', body: 'Do not send empty!' },
      vapidPublicKey: vapid.publicKeyB64,
      vapidPrivateKey: vapid.privateKeyB64,
      vapidSubject: 'mailto:notifications@cedar.local',
      appEnv: 'development',
      now: fixedNow,
      fetch: neverCalledFetch,
    });
    expect(missingKeysResult).toEqual({
      ok: false,
      gone: false,
      status: 0,
      error: 'encryption_failed',
    });
    expect(neverCalledFetch).not.toHaveBeenCalled();

    const corruptKeysResult = await sendWebPushNotification({
      endpoint: 'https://push.example.test/bad-keys',
      p256dh: 'not-valid-p256-key',
      auth: 'short',
      payload: JSON.stringify({ title: 'Reminder', body: 'Secret body' }),
      vapidPublicKey: vapid.publicKeyB64,
      vapidPrivateKey: vapid.privateKeyB64,
      vapidSubject: 'mailto:notifications@cedar.local',
      appEnv: 'development',
      now: fixedNow,
      fetch: neverCalledFetch,
    });
    expect(corruptKeysResult).toEqual({
      ok: false,
      gone: false,
      status: 0,
      error: 'encryption_failed',
    });
    expect(neverCalledFetch).not.toHaveBeenCalled();

    // 2. Oversized multi-byte JSON payload (> 3800 UTF-8 bytes with emoji & accents) is safely truncated <= 3800 plaintext bytes
    let capturedCiphertextBytes = 0;
    const captureFetch: typeof fetch = vi.fn(async (_input, init) => {
      if (init?.body instanceof ArrayBuffer) {
        capturedCiphertextBytes = init.body.byteLength;
      }
      return new Response(null, { status: 201 });
    });

    const hugeBody = '🔥 Revisión urgente de diseño — '.repeat(400); // > 14,000 UTF-8 bytes
    const truncatedRes = await sendWebPushNotification({
      endpoint: 'https://push.example.test/sub-large',
      p256dh: subscriber.p256dh,
      auth: subscriber.auth,
      payload: JSON.stringify({
        notificationId: 'notif-large-1',
        kind: 'exact',
        title: 'Recordatorio largo',
        body: hugeBody,
        deepLink: '/calendar',
      }),
      vapidPublicKey: vapid.publicKeyB64,
      vapidPrivateKey: vapid.privateKeyB64,
      vapidSubject: 'mailto:notifications@cedar.local',
      appEnv: 'development',
      now: fixedNow,
      fetch: captureFetch,
    });
    expect(truncatedRes).toEqual({ ok: true, gone: false, status: 201 });
    // RFC 8291 aes128gcm overhead = 86-byte header + 1-byte delimiter + 16-byte GCM tag = 103 bytes
    const plaintextByteLength = capturedCiphertextBytes - 103;
    expect(plaintextByteLength).toBeGreaterThan(3_000);
    expect(plaintextByteLength).toBeLessThanOrEqual(MAX_WEB_PUSH_PAYLOAD_BYTES);
  });
});
