import {
  AiActivityEntrySchema,
  AiExtractionOutputSchema,
  ApiErrorResponseSchema,
  CalendarEventSchema,
  CreditSummarySchema,
  FreeBusySlotSchema,
  NoteSchema,
  TaskSchema,
} from '@cedar/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppEnv } from '../src/env';
import {
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_PRIMARY_MODEL,
  type ExtractNoteWithAiResult,
  LOCAL_HEURISTIC_MODEL_ID,
  QuickActionOutputSchema,
  type RunQuickActionResult,
} from '../src/modules/ai';
import type { FreeBusyResult, ListEventsResult } from '../src/modules/calendar';
import type { SearchResponse } from '../src/modules/search';
import type { ListTasksResult, TaskRecord } from '../src/modules/tasks';

const TEST_AUTH_SECRET = 'cedar-app-wiring-auth-secret-key-at-least-32-chars';
const TEST_SIGNING_SECRET = 'cedar-app-wiring-signing-secret-key-2026-test';
const TRUSTED_ORIGIN = 'http://localhost:5173';

function createNoopR2Bucket(): R2Bucket {
  return {
    get: async () => null,
    head: async () => null,
    put: async () => null,
    delete: async () => {},
    list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
    createMultipartUpload: () => {
      throw new Error('Multipart upload not implemented in test R2 bucket');
    },
    resumeMultipartUpload: () => {
      throw new Error('Multipart upload not implemented in test R2 bucket');
    },
  } as unknown as R2Bucket;
}

function createMockUserHub(): AppEnv['USER_HUB'] {
  const stub = {
    notifySyncHint: vi.fn(async (seq: number) => ({ delivered: 1, seq })),
    fetch: vi.fn(async () => new Response('ws-ok', { status: 200 })),
  };
  return {
    getByName: vi.fn(() => stub),
  } as unknown as AppEnv['USER_HUB'];
}

function createMockExecutionContext(): ExecutionContext {
  return {
    waitUntil(_promise: Promise<unknown>) {},
    passThroughOnException() {},
  } as unknown as ExecutionContext;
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

interface AppWiringHarness {
  app: ReturnType<typeof createApp>;
  db: TestD1Database;
  env: AppEnv;
  request: (pathOrUrl: string, init?: RequestInit) => Promise<Response>;
}

function createHarness(
  openDbs: TestD1Database[],
  options: { now?: () => Date; envOverrides?: Partial<AppEnv> } = {},
): AppWiringHarness {
  const db = createTestD1();
  openDbs.push(db);

  const app = createApp({ now: options.now });
  const ctx = createMockExecutionContext();

  const env: AppEnv = {
    DB: db,
    MEDIA_BUCKET: createNoopR2Bucket(),
    USER_HUB: createMockUserHub(),
    APP_ENV: 'development',
    API_URL: 'http://localhost:8787',
    WEB_URL: TRUSTED_ORIGIN,
    AI_PRIMARY_MODEL: DEFAULT_PRIMARY_MODEL,
    AI_FALLBACK_MODEL: DEFAULT_FALLBACK_MODEL,
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
    TOKEN_ENCRYPTION_KEY: TEST_SIGNING_SECRET,
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    OPENROUTER_API_KEY: '',
    TURNSTILE_SECRET_KEY: '',
    VAPID_PUBLIC_KEY: '',
    VAPID_PRIVATE_KEY: '',
    VAPID_SUBJECT: '',
    ...options.envOverrides,
  };

  return {
    app,
    db,
    env,
    request(pathOrUrl: string, init?: RequestInit): Promise<Response> {
      const targetUrl = /^https?:\/\//i.test(pathOrUrl)
        ? pathOrUrl
        : `http://localhost:8787${pathOrUrl}`;
      return Promise.resolve(app.fetch(new Request(targetUrl, init), env, ctx));
    },
  };
}

async function signUp(
  h: AppWiringHarness,
  input: { name: string; email: string; password: string },
): Promise<{ userId: string; cookie: string }> {
  const res = await h.request('/api/auth/sign-up/email', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: TRUSTED_ORIGIN,
    },
    body: JSON.stringify(input),
  });
  expect(res.status).toBe(200);
  const payload = (await res.json()) as { user: { id: string } };
  const cookie = toCookieHeader(extractSetCookies(res));
  expect(cookie).toContain('cedar.session_token=');
  return { userId: payload.user.id, cookie };
}

describe('Cedar API Wave 1 route wiring through createApp()', () => {
  const openDbs: TestD1Database[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('rejects unauthenticated requests across /v1/ai, /v1/tasks, /v1/calendar, and /v1/search with 401 UNAUTHORIZED', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = createHarness(openDbs);

    const unauthenticatedTargets: Array<{ method: string; path: string; body?: string }> = [
      { method: 'GET', path: '/v1/ai/activity' },
      {
        method: 'POST',
        path: '/v1/ai/extract',
        body: JSON.stringify({ noteId: 'note-1' }),
      },
      {
        method: 'POST',
        path: '/v1/ai/quick-action',
        body: JSON.stringify({ action: 'summarize', text: 'Resumen breve' }),
      },
      { method: 'GET', path: '/v1/tasks' },
      {
        method: 'POST',
        path: '/v1/tasks',
        body: JSON.stringify({ title: 'Tarea sin sesión' }),
      },
      { method: 'GET', path: '/v1/calendar/events' },
      {
        method: 'POST',
        path: '/v1/calendar/events',
        body: JSON.stringify({
          title: 'Evento sin sesión',
          startAt: '2026-12-07T10:00:00.000Z',
          endAt: '2026-12-07T11:00:00.000Z',
        }),
      },
      {
        method: 'GET',
        path: '/v1/calendar/free-busy?from=2026-12-07T00:00:00.000Z&to=2026-12-08T00:00:00.000Z',
      },
      { method: 'GET', path: '/v1/search?q=lanzamiento' },
    ];

    for (const target of unauthenticatedTargets) {
      const res = await h.request(target.path, {
        method: target.method,
        headers: {
          ...(target.body ? { 'content-type': 'application/json' } : {}),
          origin: TRUSTED_ORIGIN,
          'x-request-id': 'req-wave1-unauth',
        },
        body: target.body,
      });

      expect(res.status, `${target.method} ${target.path}`).toBe(401);
      const body = ApiErrorResponseSchema.parse(await res.json());
      expect(body.error.code).toBe('UNAUTHORIZED');
      expect(body.error.requestId).toBe('req-wave1-unauth');
      expect(res.headers.get('x-request-id')).toBe('req-wave1-unauth');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('access-control-allow-origin')).toBe(TRUSTED_ORIGIN);
    }
  });

  it('runs note creation -> heuristic AI extraction -> task -> calendar event -> FTS5 search end-to-end through createApp()', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const fixedNow = new Date('2026-12-06T12:00:00.000Z');
    const h = createHarness(openDbs, { now: () => new Date(fixedNow.getTime()) });

    const { userId, cookie } = await signUp(h, {
      name: 'Elena Prado',
      email: 'elena@cedar.local',
      password: 'CedarWiringPassword123!',
    });

    // 1. Create a note via POST /v1/notes
    const createNoteRes = await h.request('/v1/notes', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: TRUSTED_ORIGIN,
        cookie,
      },
      body: JSON.stringify({
        title: 'Plan de lanzamiento Q4',
        body: [
          '- [ ] Preparar propuesta de lanzamiento urgente #producto',
          'Reunión de lanzamiento mañana a las 10:00',
          'Tal vez revisar métricas de lanzamiento luego',
        ].join('\n'),
        aiEnabled: true,
      }),
    });
    expect(createNoteRes.status).toBe(201);
    const note = NoteSchema.parse(await createNoteRes.json());
    expect(note.userId).toBe(userId);

    // 2. Run heuristic AI extraction via POST /v1/ai/extract (no OPENROUTER_API_KEY configured)
    const extractRes = await h.request('/v1/ai/extract', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: TRUSTED_ORIGIN,
        cookie,
      },
      body: JSON.stringify({
        noteId: note.id,
        timezone: 'UTC',
        locale: 'es',
      }),
    });
    expect(extractRes.status).toBe(200);
    expect(extractRes.headers.get('cache-control')).toBe('no-store');
    expect(extractRes.headers.get('access-control-allow-origin')).toBe(TRUSTED_ORIGIN);

    const extractBody = (await extractRes.json()) as ExtractNoteWithAiResult;
    const extraction = AiActivityEntrySchema.parse(extractBody.extraction);
    const aiOutput = AiExtractionOutputSchema.parse(extractBody.output);

    expect(extraction.noteId).toBe(note.id);
    expect(extraction.userId).toBe(userId);
    expect(extraction.status).toBe('completed');
    expect(extraction.modelId).toBe(LOCAL_HEURISTIC_MODEL_ID);
    expect(extraction.creditsCharged).toBe(1);
    expect(extractBody.creditsRemaining).toBe(99);
    expect(aiOutput.tasks.length).toBeGreaterThanOrEqual(1);
    expect(aiOutput.events.length).toBeGreaterThanOrEqual(1);

    const proposedTask = aiOutput.tasks[0];
    const proposedEvent = aiOutput.events[0];
    expect(proposedTask).toBeDefined();
    expect(proposedEvent).toBeDefined();
    if (!proposedTask || !proposedEvent) {
      throw new Error('Expected heuristic extraction to propose at least one task and one event');
    }

    // Verify AI activity log via GET /v1/ai/activity
    const activityRes = await h.request(`/v1/ai/activity?noteId=${encodeURIComponent(note.id)}`, {
      method: 'GET',
      headers: { cookie, origin: TRUSTED_ORIGIN },
    });
    expect(activityRes.status).toBe(200);
    const activityBody = (await activityRes.json()) as { items: unknown[] };
    expect(activityBody.items).toHaveLength(1);
    const firstActivity = AiActivityEntrySchema.parse(activityBody.items[0]);
    expect(firstActivity.id).toBe(extraction.id);

    // Verify quick-action route is also wired through createApp()
    const quickActionRes = await h.request('/v1/ai/quick-action', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: TRUSTED_ORIGIN,
        cookie,
      },
      body: JSON.stringify({
        action: 'summarize',
        text: 'Coordinar lanzamiento trimestral con diseño y operaciones.',
        noteId: note.id,
        locale: 'es',
      }),
    });
    expect(quickActionRes.status).toBe(200);
    const quickActionBody = (await quickActionRes.json()) as RunQuickActionResult;
    expect(QuickActionOutputSchema.parse(quickActionBody.output).action).toBe('summarize');
    expect(quickActionBody.modelId).toBe(LOCAL_HEURISTIC_MODEL_ID);
    expect(quickActionBody.creditsRemaining).toBe(98);

    const creditsSummaryRes = await h.request('/v1/credits/summary', {
      method: 'GET',
      headers: { cookie },
    });
    expect(creditsSummaryRes.status).toBe(200);
    const creditsSummary = CreditSummarySchema.parse(await creditsSummaryRes.json());
    expect(creditsSummary.totalRemaining).toBe(98);

    // 3. Create a task from the AI proposal via POST /v1/tasks
    const createTaskRes = await h.request('/v1/tasks', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: TRUSTED_ORIGIN,
        cookie,
      },
      body: JSON.stringify({
        title: proposedTask.title,
        priority: proposedTask.priority,
        dueAt: proposedTask.dueAt,
        sourceNoteId: note.id,
        sourceQuote: proposedTask.sourceQuote,
        subtasks: [{ title: 'Validar checklist de lanzamiento' }],
      }),
    });
    expect(createTaskRes.status).toBe(201);
    const createdTask = (await createTaskRes.json()) as TaskRecord;
    TaskSchema.parse(createdTask);
    expect(createdTask.sourceNoteId).toBe(note.id);
    expect(createdTask.subtasks).toHaveLength(1);

    const listTasksRes = await h.request(`/v1/tasks?noteId=${encodeURIComponent(note.id)}`, {
      method: 'GET',
      headers: { cookie },
    });
    expect(listTasksRes.status).toBe(200);
    const listedTasks = (await listTasksRes.json()) as ListTasksResult;
    expect(listedTasks.tasks.map((task) => task.id)).toEqual([createdTask.id]);

    // 4. Create a calendar event from the AI proposal via POST /v1/calendar/events
    const createEventRes = await h.request('/v1/calendar/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: TRUSTED_ORIGIN,
        cookie,
      },
      body: JSON.stringify({
        title: proposedEvent.title,
        startAt: proposedEvent.startAt,
        endAt: proposedEvent.endAt,
        allDay: proposedEvent.allDay,
        timezone: 'UTC',
        sourceNoteId: note.id,
        sourceQuote: proposedEvent.sourceQuote,
      }),
    });
    expect(createEventRes.status).toBe(201);
    const createdEvent = CalendarEventSchema.parse(await createEventRes.json());
    expect(createdEvent.sourceNoteId).toBe(note.id);

    const listEventsRes = await h.request(
      '/v1/calendar/events?from=2026-12-06T00:00:00.000Z&to=2026-12-09T00:00:00.000Z',
      {
        method: 'GET',
        headers: { cookie },
      },
    );
    expect(listEventsRes.status).toBe(200);
    const listedEvents = (await listEventsRes.json()) as ListEventsResult;
    expect(listedEvents.events.map((event) => event.id)).toEqual([createdEvent.id]);

    const freeBusyRes = await h.request(
      '/v1/calendar/free-busy?from=2026-12-06T00:00:00.000Z&to=2026-12-09T00:00:00.000Z',
      {
        method: 'GET',
        headers: { cookie },
      },
    );
    expect(freeBusyRes.status).toBe(200);
    const freeBusy = (await freeBusyRes.json()) as FreeBusyResult;
    expect(freeBusy.slots).toHaveLength(1);
    expect(FreeBusySlotSchema.parse(freeBusy.slots[0])).toEqual({
      startAt: createdEvent.startAt,
      endAt: createdEvent.endAt,
      source: 'internal',
    });

    // 5. Find the note, task, and calendar event together via GET /v1/search?q=lanzamiento
    const searchRes = await h.request('/v1/search?q=lanzamiento', {
      method: 'GET',
      headers: { cookie, origin: TRUSTED_ORIGIN },
    });
    expect(searchRes.status).toBe(200);
    expect(searchRes.headers.get('access-control-allow-origin')).toBe(TRUSTED_ORIGIN);
    const searchBody = (await searchRes.json()) as SearchResponse;
    expect(searchBody.query).toBe('lanzamiento');

    const resultIdsByType = new Map(
      searchBody.results.map((item) => [item.entityType, item.entityId]),
    );
    expect(resultIdsByType.get('note')).toBe(note.id);
    expect(resultIdsByType.get('task')).toBe(createdTask.id);
    expect(resultIdsByType.get('event')).toBe(createdEvent.id);

    // 6. Verify CSRF protection and strict cross-user isolation across the wired routes
    const csrfBlockedTask = await h.request('/v1/tasks', {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        origin: TRUSTED_ORIGIN,
        cookie,
      },
      body: JSON.stringify({ title: 'Bloqueada por CSRF' }),
    });
    expect(csrfBlockedTask.status).toBe(403);
    expect(ApiErrorResponseSchema.parse(await csrfBlockedTask.json()).error.code).toBe('FORBIDDEN');

    const crossOriginExtract = await h.request('/v1/ai/extract', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://untrusted.example',
        cookie,
      },
      body: JSON.stringify({ noteId: note.id }),
    });
    expect(crossOriginExtract.status).toBe(403);
    expect(ApiErrorResponseSchema.parse(await crossOriginExtract.json()).error.code).toBe(
      'FORBIDDEN',
    );

    const otherUser = await signUp(h, {
      name: 'Marco Solis',
      email: 'marco@cedar.local',
      password: 'MarcoWiringPassword123!',
    });

    const otherUserSearch = (await (
      await h.request('/v1/search?q=lanzamiento', {
        method: 'GET',
        headers: { cookie: otherUser.cookie },
      })
    ).json()) as SearchResponse;
    expect(otherUserSearch.results).toEqual([]);

    const otherUserExtract = await h.request('/v1/ai/extract', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: TRUSTED_ORIGIN,
        cookie: otherUser.cookie,
      },
      body: JSON.stringify({ noteId: note.id }),
    });
    expect(otherUserExtract.status).toBe(404);
  });

  it('mounts Sprint 4/5 routes (/v1/calendar/connections, /v1/in-mind, /v1/notifications, /v1/account, /api/calendar) behind auth & same-origin guards', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = createHarness(openDbs);
    const { cookie } = await signUp(h, {
      name: 'Clara Mendez',
      email: 'clara@cedar.local',
      password: 'ClaraWiringPassword123!',
    });

    // 1. Unauthenticated requests blocked on new /v1 routes
    const unauthChecks = await Promise.all([
      h.request('/v1/calendar/connections', { method: 'GET' }),
      h.request('/v1/in-mind', { method: 'GET' }),
      h.request('/v1/notifications', { method: 'GET' }),
      h.request('/v1/account/export', { method: 'GET' }),
    ]);
    for (const res of unauthChecks) {
      expect(res.status).toBe(401);
    }

    // 2. Public Google webhook verifies channel token and rejects missing headers with 401
    const badWebhook = await h.request('/api/calendar/webhooks/google-calendar', {
      method: 'POST',
    });
    expect(badWebhook.status).toBe(401);

    // 3. Authenticated calendar connections listing works
    const connRes = await h.request('/v1/calendar/connections', {
      method: 'GET',
      headers: { cookie },
    });
    expect(connRes.status).toBe(200);
    const connBody = (await connRes.json()) as {
      connections: unknown[];
      googleConfigured: boolean;
    };
    expect(connBody.connections).toEqual([]);

    // 4. In-Mind create + schedule-today end-to-end (including same-origin single-domain Origin header)
    const createImRes = await h.request('/v1/in-mind', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:8787',
        cookie,
      },
      body: JSON.stringify({ title: 'Renovar licencia anual', nudgeIntervalDays: 3 }),
    });
    expect(createImRes.status).toBe(201);
    const createdIm = (await createImRes.json()) as { id: string; title: string };

    const scheduleRes = await h.request(`/v1/in-mind/${createdIm.id}/schedule-today`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: TRUSTED_ORIGIN,
        cookie,
      },
      body: JSON.stringify({}),
    });
    expect(scheduleRes.status).toBe(200);

    // 5. Notifications inbox + preferences
    const notifRes = await h.request('/v1/notifications', {
      method: 'GET',
      headers: { cookie },
    });
    expect(notifRes.status).toBe(200);

    const prefsRes = await h.request('/v1/notifications/preferences', {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        origin: TRUSTED_ORIGIN,
        cookie,
      },
      body: JSON.stringify({
        timezone: 'America/Mexico_City',
        quietHoursStart: '22:00',
        quietHoursEnd: '07:00',
      }),
    });
    expect(prefsRes.status).toBe(200);

    // 6. Account export + cascade deletion
    const exportRes = await h.request('/v1/account/export', {
      method: 'GET',
      headers: { cookie },
    });
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as { inMindItems: unknown[]; tasks: unknown[] };
    expect(exported.inMindItems).toHaveLength(1);
    expect(exported.tasks).toHaveLength(1);

    const deleteRes = await h.request('/v1/account', {
      method: 'DELETE',
      headers: {
        'content-type': 'application/json',
        origin: TRUSTED_ORIGIN,
        cookie,
      },
      body: JSON.stringify({ confirm: true }),
    });
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.headers.get('clear-site-data')).toContain('cookies');
  });

  it('enforces per-user rate limiters on /v1/calendar/connections/* (20/min) and /v1/attachments/:id/content (120/min) and per-IP rate limiter on /api/calendar/google/callback (30/min)', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    let nowMs = Date.parse('2026-12-08T15:00:00.000Z');
    const h = createHarness(openDbs, { now: () => new Date(nowMs) });

    const user1 = await signUp(h, {
      name: 'Rate One',
      email: 'rate1@cedar.local',
      password: 'CedarRatePassword123!',
    });
    const user2 = await signUp(h, {
      name: 'Rate Two',
      email: 'rate2@cedar.local',
      password: 'CedarRatePassword123!',
    });

    // 1. /v1/calendar/connections/* — 20 req/min per user
    for (let i = 0; i < 20; i += 1) {
      const res = await h.request('/v1/calendar/connections', {
        method: 'GET',
        headers: { cookie: user1.cookie },
      });
      expect(res.status, `cal conn #${i + 1}`).toBe(200);
    }
    const throttledCalConn = await h.request('/v1/calendar/connections', {
      method: 'GET',
      headers: { cookie: user1.cookie },
    });
    expect(throttledCalConn.status).toBe(429);
    expect(Number(throttledCalConn.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(ApiErrorResponseSchema.parse(await throttledCalConn.json()).error.code).toBe(
      'RATE_LIMITED',
    );

    // Different user is NOT throttled on /v1/calendar/connections/*
    const user2CalConn = await h.request('/v1/calendar/connections', {
      method: 'GET',
      headers: { cookie: user2.cookie },
    });
    expect(user2CalConn.status).toBe(200);

    // 2. /v1/attachments/:id/content — 120 req/min per user
    for (let i = 0; i < 120; i += 1) {
      const res = await h.request('/v1/attachments/missing-att/content', {
        method: 'GET',
        headers: { cookie: user1.cookie },
      });
      expect(res.status, `att content #${i + 1}`).toBe(404);
    }
    const throttledContent = await h.request('/v1/attachments/missing-att/content', {
      method: 'GET',
      headers: { cookie: user1.cookie },
    });
    expect(throttledContent.status).toBe(429);
    expect(Number(throttledContent.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(ApiErrorResponseSchema.parse(await throttledContent.json()).error.code).toBe(
      'RATE_LIMITED',
    );

    // Different user is NOT throttled on /v1/attachments/:id/content
    const user2Content = await h.request('/v1/attachments/missing-att/content', {
      method: 'GET',
      headers: { cookie: user2.cookie },
    });
    expect(user2Content.status).toBe(404);

    // 3. Public /api/calendar/google/callback — 30 req/min per IP
    for (let i = 0; i < 30; i += 1) {
      const res = await h.request('/api/calendar/google/callback?error=access_denied', {
        method: 'GET',
        headers: { 'cf-connecting-ip': '203.0.113.44' },
      });
      expect(res.status, `oauth cb #${i + 1}`).toBe(302);
    }
    const throttledCallback = await h.request('/api/calendar/google/callback?error=access_denied', {
      method: 'GET',
      headers: { 'cf-connecting-ip': '203.0.113.44' },
    });
    expect(throttledCallback.status).toBe(429);
    expect(Number(throttledCallback.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(ApiErrorResponseSchema.parse(await throttledCallback.json()).error.code).toBe(
      'RATE_LIMITED',
    );

    // Different IP is unaffected
    const otherIpCallback = await h.request('/api/calendar/google/callback?error=access_denied', {
      method: 'GET',
      headers: { 'cf-connecting-ip': '203.0.113.55' },
    });
    expect(otherIpCallback.status).toBe(302);

    // Advancing clock beyond 60s clears all three windows
    nowMs += 61_000;
    expect(
      (
        await h.request('/v1/calendar/connections', {
          method: 'GET',
          headers: { cookie: user1.cookie },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.request('/api/calendar/google/callback?error=access_denied', {
          method: 'GET',
          headers: { 'cf-connecting-ip': '203.0.113.44' },
        })
      ).status,
    ).toBe(302);
  });
});
