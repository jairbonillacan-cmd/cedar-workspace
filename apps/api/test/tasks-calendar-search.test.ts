import {
  type ApiErrorResponse,
  type CalendarEvent,
  CalendarEventSchema,
  FreeBusySlotSchema,
  type Note,
  NoteSchema,
  type Subtask,
  SubtaskSchema,
  TaskSchema,
} from '@cedar/domain';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppContextEnv, AppEnv } from '../src/env';
import {
  DEFAULT_LIST_EVENTS_LIMIT,
  type FreeBusyResult,
  type ListEventsResult,
  MAX_LIST_EVENTS_LIMIT,
  createCalendarRoutes,
  createCalendarService,
  mergeBusySlots,
} from '../src/modules/calendar';
import { createNotesRoutes } from '../src/modules/notes';
import { type SearchResponse, createSearchRoutes, sanitizeFts5Query } from '../src/modules/search';
import { type ListTasksResult, type TaskRecord, createTasksRoutes } from '../src/modules/tasks';

const TEST_AUTH_SECRET = 'cedar-tasks-calendar-search-test-secret-32-chars';

interface TestHarness {
  d1: TestD1Database;
  env: AppEnv;
  app: Hono<AppContextEnv>;
  setNow: (date: Date) => void;
  advanceMs: (ms: number) => void;
  request: (path: string, init?: RequestInit & { userId?: string }) => Promise<Response>;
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

function createHarness(openDbs: TestD1Database[]): TestHarness {
  const d1 = createTestD1();
  openDbs.push(d1);

  let currentNow = new Date('2026-12-06T12:00:00.000Z');
  const getNow = () => new Date(currentNow.getTime());

  const app = new Hono<AppContextEnv>();
  app.use('*', async (c, next) => {
    c.set('requestId', 'req-test-tcs-1');
    const authUser = c.req.header('x-test-user-id');
    if (authUser) {
      c.set('userId', authUser);
    }
    await next();
  });

  app.route('/v1/notes', createNotesRoutes({ now: getNow }));
  app.route('/v1/tasks', createTasksRoutes({ now: getNow }));
  app.route('/v1/calendar', createCalendarRoutes({ now: getNow }));
  app.route('/v1/search', createSearchRoutes());

  const env = {
    DB: d1,
    API_URL: 'https://api.cedar.local',
    WEB_URL: 'https://app.cedar.local',
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
  } as unknown as AppEnv;

  return {
    d1,
    env,
    app,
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
      const req = new Request(url, {
        ...init,
        headers,
      });
      return app.fetch(req, env);
    },
  };
}

describe('Tasks, Calendar, and FTS5 Search backend modules', () => {
  const openDbs: TestD1Database[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('rejects unauthenticated requests across tasks, calendar, and search via requireAuth', async () => {
    const h = createHarness(openDbs);

    const endpoints = [
      { method: 'GET', path: '/v1/tasks' },
      { method: 'POST', path: '/v1/tasks' },
      { method: 'GET', path: '/v1/calendar/events' },
      {
        method: 'GET',
        path: '/v1/calendar/free-busy?from=2026-12-07T08:00:00Z&to=2026-12-07T18:00:00Z',
      },
      { method: 'GET', path: '/v1/search?q=reunion' },
    ] as const;

    for (const endpoint of endpoints) {
      const res = await h.request(endpoint.path, { method: endpoint.method });
      expect(res.status).toBe(401);
      const body = (await res.json()) as ApiErrorResponse;
      expect(body.error.code).toBe('UNAUTHORIZED');
    }
  });

  it('supports Tasks CRUD, nested subtasks, archive/restore, filters, and soft delete', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    // Create a note so we can test ?noteId= filtering
    const noteRes = await h.request('/v1/notes', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Sprint planning',
        body: 'Definir entregables de diciembre',
      }),
    });
    expect(noteRes.status).toBe(201);
    const note = NoteSchema.parse(await noteRes.json()) as Note;

    // Create task 1 with initial subtasks linked to the note
    h.advanceMs(1000);
    const createRes1 = await h.request('/v1/tasks', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Preparar demo semanal',
        description: 'Revisar flujo de tareas y calendario',
        priority: 'high',
        dueAt: '2026-12-08T15:00:00-06:00',
        sourceNoteId: note.id,
        subtasks: [
          { title: 'Actualizar capturas' },
          { title: 'Verificar pruebas', completed: true },
        ],
      }),
    });
    expect(createRes1.status).toBe(201);
    const task1 = (await createRes1.json()) as TaskRecord;
    TaskSchema.parse(task1);
    expect(task1.title).toBe('Preparar demo semanal');
    expect(task1.priority).toBe('high');
    expect(task1.status).toBe('todo');
    expect(task1.archived).toBe(false);
    expect(task1.dueAt).toBe('2026-12-08T21:00:00.000Z');
    expect(task1.sourceNoteId).toBe(note.id);
    expect(task1.version).toBe(1);
    expect(task1.subtasks).toHaveLength(2);
    expect(task1.subtasks[0]?.title).toBe('Actualizar capturas');
    expect(task1.subtasks[0]?.completed).toBe(false);
    expect(task1.subtasks[1]?.completed).toBe(true);

    // Create task 2 (unlinked, in_progress)
    h.advanceMs(1000);
    const createRes2 = await h.request('/v1/tasks', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Comprar café de grano',
        status: 'in_progress',
        priority: 'low',
      }),
    });
    expect(createRes2.status).toBe(201);
    const task2 = (await createRes2.json()) as TaskRecord;
    expect(task2.status).toBe('in_progress');
    expect(task2.subtasks).toEqual([]);

    // List all active tasks -> both returned with nested subtasks
    const listAllRes = await h.request('/v1/tasks', { method: 'GET', userId: 'user-a' });
    expect(listAllRes.status).toBe(200);
    const listAll = (await listAllRes.json()) as ListTasksResult;
    expect(listAll.tasks).toHaveLength(2);
    const foundTask1 = listAll.tasks.find((item) => item.id === task1.id);
    expect(foundTask1?.subtasks).toHaveLength(2);

    // Filter by status & noteId & limit
    const byStatusRes = await h.request('/v1/tasks?status=in_progress', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(byStatusRes.status).toBe(200);
    const byStatus = (await byStatusRes.json()) as ListTasksResult;
    expect(byStatus.tasks.map((item) => item.id)).toEqual([task2.id]);

    const byNoteRes = await h.request(`/v1/tasks?noteId=${encodeURIComponent(note.id)}`, {
      method: 'GET',
      userId: 'user-a',
    });
    expect(byNoteRes.status).toBe(200);
    const byNote = (await byNoteRes.json()) as ListTasksResult;
    expect(byNote.tasks.map((item) => item.id)).toEqual([task1.id]);

    const limitedRes = await h.request('/v1/tasks?limit=1', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(limitedRes.status).toBe(200);
    const limited = (await limitedRes.json()) as ListTasksResult;
    expect(limited.tasks).toHaveLength(1);

    // Add subtask via POST /:id/subtasks
    h.advanceMs(1000);
    const addSubRes = await h.request(`/v1/tasks/${task1.id}/subtasks`, {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Enviar minuta al equipo' }),
    });
    expect(addSubRes.status).toBe(201);
    const addedSub = SubtaskSchema.parse(await addSubRes.json()) as Subtask;
    expect(addedSub.taskId).toBe(task1.id);
    expect(addedSub.sortOrder).toBe(2);
    expect(addedSub.completed).toBe(false);

    // Toggle & rename subtask via PATCH /:id/subtasks/:subtaskId
    h.advanceMs(1000);
    const patchSubRes = await h.request(`/v1/tasks/${task1.id}/subtasks/${addedSub.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Enviar resumen final al equipo',
        completed: true,
        expectedVersion: 1,
      }),
    });
    expect(patchSubRes.status).toBe(200);
    const patchedSub = SubtaskSchema.parse(await patchSubRes.json()) as Subtask;
    expect(patchedSub.title).toBe('Enviar resumen final al equipo');
    expect(patchedSub.completed).toBe(true);
    expect(patchedSub.version).toBe(2);

    // Stale expectedVersion on subtask returns 409 CONFLICT
    const conflictSubRes = await h.request(`/v1/tasks/${task1.id}/subtasks/${addedSub.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ completed: false, expectedVersion: 1 }),
    });
    expect(conflictSubRes.status).toBe(409);

    // PATCH task -> mark done (sets completedAt)
    h.advanceMs(1000);
    const doneRes = await h.request(`/v1/tasks/${task1.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Preparar demo semanal v2',
        status: 'done',
        expectedVersion: 1,
      }),
    });
    expect(doneRes.status).toBe(200);
    const doneTask = (await doneRes.json()) as TaskRecord;
    expect(doneTask.status).toBe('done');
    expect(doneTask.completedAt).not.toBeNull();
    expect(doneTask.version).toBe(2);
    expect(doneTask.subtasks).toHaveLength(3);

    // Archive task via PATCH { archived: true }
    h.advanceMs(1000);
    const archiveRes = await h.request(`/v1/tasks/${task1.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archived: true }),
    });
    expect(archiveRes.status).toBe(200);
    const archivedTask = (await archiveRes.json()) as TaskRecord;
    expect(archivedTask.archived).toBe(true);
    expect(archivedTask.status).toBe('dismissed');
    expect(archivedTask.version).toBe(3);

    // Default GET /v1/tasks hides archived task; ?includeArchived=true returns it
    const activeOnly = (await (
      await h.request('/v1/tasks', { method: 'GET', userId: 'user-a' })
    ).json()) as ListTasksResult;
    expect(activeOnly.tasks.map((item) => item.id)).toEqual([task2.id]);

    const withArchived = (await (
      await h.request('/v1/tasks?includeArchived=true', { method: 'GET', userId: 'user-a' })
    ).json()) as ListTasksResult;
    expect(withArchived.tasks.map((item) => item.id)).toContain(task1.id);

    // Restore task via PATCH { archived: false } -> restores 'done' because completedAt was preserved
    h.advanceMs(1000);
    const restoreRes = await h.request(`/v1/tasks/${task1.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archived: false }),
    });
    expect(restoreRes.status).toBe(200);
    const restoredTask = (await restoreRes.json()) as TaskRecord;
    expect(restoredTask.archived).toBe(false);
    expect(restoredTask.status).toBe('done');
    expect(restoredTask.completedAt).not.toBeNull();

    // Soft-delete task 1 -> disappears from active & archived lists and GET /:id returns 404
    const deleteRes = await h.request(`/v1/tasks/${task1.id}`, {
      method: 'DELETE',
      userId: 'user-a',
    });
    expect(deleteRes.status).toBe(200);
    const deleteBody = (await deleteRes.json()) as {
      deleted: boolean;
      id: string;
      syncSeq: number;
    };
    expect(deleteBody.deleted).toBe(true);
    expect(deleteBody.id).toBe(task1.id);
    expect(deleteBody.syncSeq).toBeGreaterThan(0);

    const getDeletedRes = await h.request(`/v1/tasks/${task1.id}`, {
      method: 'GET',
      userId: 'user-a',
    });
    expect(getDeletedRes.status).toBe(404);

    const listAfterDelete = (await (
      await h.request('/v1/tasks?includeArchived=true', { method: 'GET', userId: 'user-a' })
    ).json()) as ListTasksResult;
    expect(listAfterDelete.tasks.map((item) => item.id)).toEqual([task2.id]);
  });

  it('supports Calendar event CRUD, rejects endAt <= startAt, and merges overlapping free/busy slots', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    // Reject endAt === startAt and endAt < startAt on POST
    const equalTimeRes = await h.request('/v1/calendar/events', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Cita inválida',
        startAt: '2026-12-07T10:00:00.000Z',
        endAt: '2026-12-07T10:00:00.000Z',
      }),
    });
    expect(equalTimeRes.status).toBe(400);
    expect(((await equalTimeRes.json()) as ApiErrorResponse).error.code).toBe('VALIDATION_ERROR');

    const reverseTimeRes = await h.request('/v1/calendar/events', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Cita invertida',
        startAt: '2026-12-07T11:00:00.000Z',
        endAt: '2026-12-07T10:30:00.000Z',
      }),
    });
    expect(reverseTimeRes.status).toBe(400);

    // Create overlapping & contiguous confirmed events plus a cancelled and proposed event
    const createEvent = async (payload: Record<string, unknown>): Promise<CalendarEvent> => {
      const res = await h.request('/v1/calendar/events', {
        method: 'POST',
        userId: 'user-a',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(201);
      return CalendarEventSchema.parse(await res.json());
    };

    // Boundary-spanning early event: 08:30 - 09:30 (should clamp to 09:00 - 09:30 and merge with next)
    const ev1 = await createEvent({
      title: 'Desayuno de equipo',
      startAt: '2026-12-07T08:30:00.000Z',
      endAt: '2026-12-07T09:30:00.000Z',
      location: 'Sala Norte',
    });

    // Overlapping event: 09:15 - 10:30
    const ev2 = await createEvent({
      title: 'Revisión de arquitectura',
      startAt: '2026-12-07T09:15:00.000Z',
      endAt: '2026-12-07T10:30:00.000Z',
    });

    // Contiguous touching event: 10:30 - 11:00 (merges into 09:00 - 11:00)
    await createEvent({
      title: 'Llamada con cliente',
      startAt: '2026-12-07T10:30:00.000Z',
      endAt: '2026-12-07T11:00:00.000Z',
    });

    // Separate afternoon event: 14:00 - 15:00
    const ev4 = await createEvent({
      title: 'Taller de diseño',
      startAt: '2026-12-07T14:00:00.000Z',
      endAt: '2026-12-07T15:00:00.000Z',
    });

    // Cancelled event in free gap 12:00 - 13:00 (must NOT block free/busy)
    await createEvent({
      title: 'Sesión cancelada',
      startAt: '2026-12-07T12:00:00.000Z',
      endAt: '2026-12-07T13:00:00.000Z',
      status: 'cancelled',
    });

    // Proposed event in free gap 12:30 - 13:30 (must NOT block free/busy)
    await createEvent({
      title: 'Propuesta tentativa',
      startAt: '2026-12-07T12:30:00.000Z',
      endAt: '2026-12-07T13:30:00.000Z',
      status: 'proposed',
    });

    // Event outside queried window: next day
    const evNextDay = await createEvent({
      title: 'Evento de mañana',
      startAt: '2026-12-08T10:00:00.000Z',
      endAt: '2026-12-08T11:00:00.000Z',
    });

    // GET /events with range filter returns only overlapping events in chronological order
    const rangeRes = await h.request(
      '/v1/calendar/events?from=2026-12-07T09:00:00.000Z&to=2026-12-07T18:00:00.000Z',
      { method: 'GET', userId: 'user-a' },
    );
    expect(rangeRes.status).toBe(200);
    const rangeData = (await rangeRes.json()) as ListEventsResult;
    expect(rangeData.events.map((item) => item.id)).toContain(ev1.id);
    expect(rangeData.events.map((item) => item.id)).toContain(ev4.id);
    expect(rangeData.events.map((item) => item.id)).not.toContain(evNextDay.id);

    // GET /free-busy merges overlapping + touching confirmed intervals and clamps to window
    const fbRes = await h.request(
      '/v1/calendar/free-busy?from=2026-12-07T09:00:00.000Z&to=2026-12-07T17:00:00.000Z',
      { method: 'GET', userId: 'user-a' },
    );
    expect(fbRes.status).toBe(200);
    const fb = (await fbRes.json()) as FreeBusyResult;
    expect(fb.slots).toHaveLength(2);
    for (const slot of fb.slots) {
      FreeBusySlotSchema.parse(slot);
    }
    expect(fb.slots[0]?.startAt).toBe('2026-12-07T09:00:00.000Z');
    expect(fb.slots[0]?.endAt).toBe('2026-12-07T11:00:00.000Z');
    expect(fb.slots[1]?.startAt).toBe('2026-12-07T14:00:00.000Z');
    expect(fb.slots[1]?.endAt).toBe('2026-12-07T15:00:00.000Z');

    // PATCH event rejecting partial update that produces endAt <= startAt
    const badPatchRes = await h.request(`/v1/calendar/events/${ev2.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endAt: '2026-12-07T09:00:00.000Z' }),
    });
    expect(badPatchRes.status).toBe(400);

    // Valid PATCH event
    const goodPatchRes = await h.request(`/v1/calendar/events/${ev4.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Taller de diseño UX',
        endAt: '2026-12-07T16:00:00.000Z',
        expectedVersion: 1,
      }),
    });
    expect(goodPatchRes.status).toBe(200);
    const updatedEv4 = CalendarEventSchema.parse(await goodPatchRes.json());
    expect(updatedEv4.title).toBe('Taller de diseño UX');
    expect(updatedEv4.endAt).toBe('2026-12-07T16:00:00.000Z');
    expect(updatedEv4.version).toBe(2);

    // DELETE event -> disappears from list and free/busy
    const delRes = await h.request(`/v1/calendar/events/${ev4.id}`, {
      method: 'DELETE',
      userId: 'user-a',
    });
    expect(delRes.status).toBe(200);

    const fbAfterDelete = (await (
      await h.request(
        '/v1/calendar/free-busy?from=2026-12-07T09:00:00.000Z&to=2026-12-07T17:00:00.000Z',
        { method: 'GET', userId: 'user-a' },
      )
    ).json()) as FreeBusyResult;
    expect(fbAfterDelete.slots).toHaveLength(1);
    expect(fbAfterDelete.slots[0]?.endAt).toBe('2026-12-07T11:00:00.000Z');

    // Free/busy validation: missing params or inverted range -> 400
    const missingFbRes = await h.request('/v1/calendar/free-busy?from=2026-12-07T09:00:00.000Z', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(missingFbRes.status).toBe(400);

    const invertedFbRes = await h.request(
      '/v1/calendar/free-busy?from=2026-12-07T17:00:00.000Z&to=2026-12-07T09:00:00.000Z',
      { method: 'GET', userId: 'user-a' },
    );
    expect(invertedFbRes.status).toBe(400);
  });

  it('supports Spanish diacritic-insensitive FTS5 search across notes/tasks/events and neutralizes FTS5 syntax injection', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    // Create a note, task, and event with Spanish accents + a note with "foo"
    const noteRes = await h.request('/v1/notes', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Reunión médica trimestral',
        body: 'Llevar análisis clínicos y preguntar por nutrición',
      }),
    });
    expect(noteRes.status).toBe(201);
    const note = NoteSchema.parse(await noteRes.json());

    const fooNoteRes = await h.request('/v1/notes', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Borrador foo',
        body: 'Contenido técnico sobre foo y pruebas de búsqueda',
      }),
    });
    expect(fooNoteRes.status).toBe(201);
    const fooNote = NoteSchema.parse(await fooNoteRes.json());

    const taskRes = await h.request('/v1/tasks', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Preparar reunión de producto',
        description: 'Confirmar agenda y presentación final',
      }),
    });
    expect(taskRes.status).toBe(201);
    const task = (await taskRes.json()) as TaskRecord;

    const eventRes = await h.request('/v1/calendar/events', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Reunión con diseño',
        description: 'Revisar tipografía y espaciado',
        startAt: '2026-12-08T16:00:00.000Z',
        endAt: '2026-12-08T17:00:00.000Z',
      }),
    });
    expect(eventRes.status).toBe(201);
    const event = CalendarEventSchema.parse(await eventRes.json());

    // Diacritic-insensitive search: "reunion" matches "Reunión" across note, task, and event
    const searchRes = await h.request('/v1/search?q=reunion', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as SearchResponse;
    expect(searchBody.query).toBe('reunion');
    expect(searchBody.results).toHaveLength(3);

    const entityTypes = new Set(searchBody.results.map((item) => item.entityType));
    expect(entityTypes).toEqual(new Set(['note', 'task', 'event']));

    const entityIds = new Set(searchBody.results.map((item) => item.entityId));
    expect(entityIds).toEqual(new Set([note.id, task.id, event.id]));

    for (const item of searchBody.results) {
      expect(item.title.length).toBeGreaterThan(0);
      expect(item.snippet.length).toBeGreaterThan(0);
      expect(item.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }

    // Type-scoped search & limit
    const taskOnlyRes = await h.request('/v1/search?q=presentacion&type=task', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(taskOnlyRes.status).toBe(200);
    const taskOnly = (await taskOnlyRes.json()) as SearchResponse;
    expect(taskOnly.results).toHaveLength(1);
    expect(taskOnly.results[0]?.entityId).toBe(task.id);
    expect(taskOnly.results[0]?.entityType).toBe('task');

    // FTS5 special-character & syntax injection safety
    expect(sanitizeFts5Query('"foo" OR *')).toBe('"foo"*');
    expect(sanitizeFts5Query('*** """ () ^ +-:')).toBeNull();

    const hostileQueries = [
      '"foo" OR *',
      '*** """ () ^ +-:',
      'title:Reunión OR user_id:user-b',
      'NOT',
      'AND OR NEAR/2 *',
      '   ',
    ];

    for (const rawQuery of hostileQueries) {
      const res = await h.request(`/v1/search?q=${encodeURIComponent(rawQuery)}`, {
        method: 'GET',
        userId: 'user-a',
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as SearchResponse;
      expect(Array.isArray(body.results)).toBe(true);
      if (rawQuery === '"foo" OR *') {
        expect(body.results.map((item) => item.entityId)).toEqual([fooNote.id]);
      }
    }

    // Soft-deleted task & event are immediately removed from search results
    await h.request(`/v1/tasks/${task.id}`, { method: 'DELETE', userId: 'user-a' });
    await h.request(`/v1/calendar/events/${event.id}`, { method: 'DELETE', userId: 'user-a' });

    const afterDeleteRes = await h.request('/v1/search?q=reunion', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(afterDeleteRes.status).toBe(200);
    const afterDelete = (await afterDeleteRes.json()) as SearchResponse;
    expect(afterDelete.results.map((item) => item.entityId)).toEqual([note.id]);
  });

  it('enforces strict User A vs User B isolation across tasks, calendar, and search', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');
    await seedUser(h.d1, 'user-b', 'bob@cedar.local');

    // User A creates a note, a task with subtask, and a calendar event
    const noteA = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: 'Secreto confidencial alfa',
            body: 'Información privada de presupuesto alfa',
          }),
        })
      ).json(),
    );

    const taskA = (await (
      await h.request('/v1/tasks', {
        method: 'POST',
        userId: 'user-a',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Tarea confidencial alfa',
          sourceNoteId: noteA.id,
          subtasks: [{ title: 'Subtarea privada alfa' }],
        }),
      })
    ).json()) as TaskRecord;
    const subtaskA = taskA.subtasks[0];
    expect(subtaskA).toBeDefined();

    const eventA = CalendarEventSchema.parse(
      await (
        await h.request('/v1/calendar/events', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: 'Evento confidencial alfa',
            startAt: '2026-12-09T10:00:00.000Z',
            endAt: '2026-12-09T11:30:00.000Z',
          }),
        })
      ).json(),
    );

    // --- Tasks isolation ---
    const listTasksB = (await (
      await h.request('/v1/tasks?includeArchived=true', { method: 'GET', userId: 'user-b' })
    ).json()) as ListTasksResult;
    expect(listTasksB.tasks).toEqual([]);

    expect(
      (await h.request(`/v1/tasks/${taskA.id}`, { method: 'GET', userId: 'user-b' })).status,
    ).toBe(404);
    expect(
      (
        await h.request(`/v1/tasks/${taskA.id}`, {
          method: 'PATCH',
          userId: 'user-b',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Intento externo' }),
        })
      ).status,
    ).toBe(404);
    expect(
      (await h.request(`/v1/tasks/${taskA.id}`, { method: 'DELETE', userId: 'user-b' })).status,
    ).toBe(404);
    expect(
      (
        await h.request(`/v1/tasks/${taskA.id}/subtasks`, {
          method: 'POST',
          userId: 'user-b',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Inyectada' }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await h.request(`/v1/tasks/${taskA.id}/subtasks/${subtaskA?.id}`, {
          method: 'PATCH',
          userId: 'user-b',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ completed: true }),
        })
      ).status,
    ).toBe(404);

    // User B cannot link User A's note as sourceNoteId on a new task or event
    expect(
      (
        await h.request('/v1/tasks', {
          method: 'POST',
          userId: 'user-b',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Task B', sourceNoteId: noteA.id }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await h.request('/v1/calendar/events', {
          method: 'POST',
          userId: 'user-b',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: 'Event B',
            startAt: '2026-12-09T12:00:00.000Z',
            endAt: '2026-12-09T13:00:00.000Z',
            sourceNoteId: noteA.id,
          }),
        })
      ).status,
    ).toBe(404);

    // --- Calendar isolation ---
    const listEventsB = (await (
      await h.request(
        '/v1/calendar/events?from=2026-12-09T00:00:00.000Z&to=2026-12-10T00:00:00.000Z',
        { method: 'GET', userId: 'user-b' },
      )
    ).json()) as ListEventsResult;
    expect(listEventsB.events).toEqual([]);

    const freeBusyB = (await (
      await h.request(
        '/v1/calendar/free-busy?from=2026-12-09T00:00:00.000Z&to=2026-12-10T00:00:00.000Z',
        { method: 'GET', userId: 'user-b' },
      )
    ).json()) as FreeBusyResult;
    expect(freeBusyB.slots).toEqual([]);

    expect(
      (await h.request(`/v1/calendar/events/${eventA.id}`, { method: 'GET', userId: 'user-b' }))
        .status,
    ).toBe(404);
    expect(
      (
        await h.request(`/v1/calendar/events/${eventA.id}`, {
          method: 'PATCH',
          userId: 'user-b',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Robado' }),
        })
      ).status,
    ).toBe(404);
    expect(
      (await h.request(`/v1/calendar/events/${eventA.id}`, { method: 'DELETE', userId: 'user-b' }))
        .status,
    ).toBe(404);

    // --- Search isolation ---
    const searchB = (await (
      await h.request('/v1/search?q=confidencial', { method: 'GET', userId: 'user-b' })
    ).json()) as SearchResponse;
    expect(searchB.results).toEqual([]);

    const searchInjectB = (await (
      await h.request(`/v1/search?q=${encodeURIComponent('alfa OR user_id:user-a')}`, {
        method: 'GET',
        userId: 'user-b',
      })
    ).json()) as SearchResponse;
    expect(searchInjectB.results).toEqual([]);

    // Sanity: User A still sees all 3 entities intact
    const searchA = (await (
      await h.request('/v1/search?q=confidencial', { method: 'GET', userId: 'user-a' })
    ).json()) as SearchResponse;
    expect(searchA.results).toHaveLength(3);
  });

  it('validates edge cases for tasks, subtasks, and archive/restore of non-done tasks', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    // Invalid query parameters return 400 VALIDATION_ERROR
    expect(
      (await h.request('/v1/tasks?status=unknown', { method: 'GET', userId: 'user-a' })).status,
    ).toBe(400);
    expect(
      (await h.request('/v1/tasks?includeArchived=maybe', { method: 'GET', userId: 'user-a' }))
        .status,
    ).toBe(400);
    expect((await h.request('/v1/tasks?limit=0', { method: 'GET', userId: 'user-a' })).status).toBe(
      400,
    );

    // Invalid scheduled window rejected on POST
    const badScheduleRes = await h.request('/v1/tasks', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Bloque inválido',
        scheduledStartAt: '2026-12-08T12:00:00.000Z',
        scheduledEndAt: '2026-12-08T11:00:00.000Z',
      }),
    });
    expect(badScheduleRes.status).toBe(400);

    // Create two tasks to test todo archive/restore, version conflict, subtask FTS, and cross-task subtask isolation
    const task1 = (await (
      await h.request('/v1/tasks', {
        method: 'POST',
        userId: 'user-a',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Revisar póliza anual' }),
      })
    ).json()) as TaskRecord;

    const task2 = (await (
      await h.request('/v1/tasks', {
        method: 'POST',
        userId: 'user-a',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Ordenar escritorio' }),
      })
    ).json()) as TaskRecord;

    // Add subtask with Spanish accent and verify parent task becomes searchable by subtask text
    const sub = SubtaskSchema.parse(
      await (
        await h.request(`/v1/tasks/${task1.id}/subtasks`, {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Solicitar cotización actualizada' }),
        })
      ).json(),
    );

    const searchBySubtask = (await (
      await h.request('/v1/search?q=cotizacion', { method: 'GET', userId: 'user-a' })
    ).json()) as SearchResponse;
    expect(searchBySubtask.results.map((item) => item.entityId)).toEqual([task1.id]);

    // Cannot update task1's subtask using task2's route
    expect(
      (
        await h.request(`/v1/tasks/${task2.id}/subtasks/${sub.id}`, {
          method: 'PATCH',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ completed: true }),
        })
      ).status,
    ).toBe(404);

    // Delete subtask removes it from parent task and search index
    expect(
      (
        await h.request(`/v1/tasks/${task1.id}/subtasks/${sub.id}`, {
          method: 'DELETE',
          userId: 'user-a',
        })
      ).status,
    ).toBe(200);

    const afterSubDelete = (await (
      await h.request(`/v1/tasks/${task1.id}`, { method: 'GET', userId: 'user-a' })
    ).json()) as TaskRecord;
    expect(afterSubDelete.subtasks).toEqual([]);

    const searchAfterSubDelete = (await (
      await h.request('/v1/search?q=cotizacion', { method: 'GET', userId: 'user-a' })
    ).json()) as SearchResponse;
    expect(searchAfterSubDelete.results).toEqual([]);

    // Archive a 'todo' task and restore it -> comes back as 'todo' with null completedAt
    const archivedTodo = (await (
      await h.request(`/v1/tasks/${task1.id}`, {
        method: 'PATCH',
        userId: 'user-a',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ archived: true, expectedVersion: 1 }),
      })
    ).json()) as TaskRecord;
    expect(archivedTodo.archived).toBe(true);
    expect(archivedTodo.status).toBe('dismissed');
    expect(archivedTodo.version).toBe(2);

    // Stale expectedVersion returns 409 CONFLICT
    expect(
      (
        await h.request(`/v1/tasks/${task1.id}`, {
          method: 'PATCH',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Conflicto', expectedVersion: 1 }),
        })
      ).status,
    ).toBe(409);

    const restoredTodo = (await (
      await h.request(`/v1/tasks/${task1.id}`, {
        method: 'PATCH',
        userId: 'user-a',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ archived: false, expectedVersion: 2 }),
      })
    ).json()) as TaskRecord;
    expect(restoredTodo.archived).toBe(false);
    expect(restoredTodo.status).toBe('todo');
    expect(restoredTodo.completedAt).toBeNull();
  });

  it('normalizes timezone offsets, excludes boundary-touching events, and merges internal/external busy slots', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    // Event ending right at 15:00Z (08:00-09:00 -06:00 -> 14:00-15:00Z)
    const beforeBoundary = CalendarEventSchema.parse(
      await (
        await h.request('/v1/calendar/events', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: 'Antes del rango',
            startAt: '2026-12-10T08:00:00-06:00',
            endAt: '2026-12-10T09:00:00-06:00',
            timezone: 'America/Mexico_City',
          }),
        })
      ).json(),
    );
    expect(beforeBoundary.startAt).toBe('2026-12-10T14:00:00.000Z');
    expect(beforeBoundary.endAt).toBe('2026-12-10T15:00:00.000Z');

    // Event inside 15:00Z - 17:00Z (09:30-10:30 -06:00 -> 15:30-16:30Z)
    const inside = CalendarEventSchema.parse(
      await (
        await h.request('/v1/calendar/events', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: 'Dentro del rango',
            startAt: '2026-12-10T09:30:00-06:00',
            endAt: '2026-12-10T10:30:00-06:00',
            timezone: 'America/Mexico_City',
          }),
        })
      ).json(),
    );

    // Event starting right at 17:00Z (must NOT overlap half-open [15:00Z, 17:00Z))
    await h.request('/v1/calendar/events', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Después del rango',
        startAt: '2026-12-10T17:00:00.000Z',
        endAt: '2026-12-10T18:00:00.000Z',
      }),
    });

    const listRes = await h.request(
      '/v1/calendar/events?from=2026-12-10T15:00:00.000Z&to=2026-12-10T17:00:00.000Z',
      { method: 'GET', userId: 'user-a' },
    );
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as ListEventsResult;
    expect(listData.events.map((item) => item.id)).toEqual([inside.id]);

    // Pure mergeBusySlots edge cases
    const merged = mergeBusySlots([
      {
        startMs: Date.parse('2026-12-10T14:00:00.000Z'),
        endMs: Date.parse('2026-12-10T15:00:00.000Z'),
        source: 'external',
      },
      {
        startMs: Date.parse('2026-12-10T09:00:00.000Z'),
        endMs: Date.parse('2026-12-10T10:00:00.000Z'),
        source: 'internal',
      },
      {
        startMs: Date.parse('2026-12-10T09:30:00.000Z'),
        endMs: Date.parse('2026-12-10T11:00:00.000Z'),
        source: 'internal',
      },
      {
        startMs: Date.parse('2026-12-10T12:00:00.000Z'),
        endMs: Date.parse('2026-12-10T12:00:00.000Z'),
        source: 'internal',
      },
    ]);
    expect(merged).toEqual([
      {
        startAt: '2026-12-10T09:00:00.000Z',
        endAt: '2026-12-10T11:00:00.000Z',
        source: 'internal',
      },
      {
        startAt: '2026-12-10T14:00:00.000Z',
        endAt: '2026-12-10T15:00:00.000Z',
        source: 'external',
      },
    ]);
  });

  it('enforces defense-in-depth D1 hydration and BM25 title ranking in search', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');
    await seedUser(h.d1, 'user-b', 'bob@cedar.local');

    // Note 1 mentions "arquitectura" only in body
    const bodyMatchNote = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: 'Resumen general del trimestre',
            body: 'Notas varias del equipo sobre procesos y una mención breve de arquitectura al final.',
          }),
        })
      ).json(),
    );

    // Note 2 has "Arquitectura" directly in title -> should rank first via bm25 title weight 4.0
    const titleMatchNote = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: 'Arquitectura del sistema',
            body: 'Decisiones técnicas clave.',
          }),
        })
      ).json(),
    );

    const rankedRes = await h.request('/v1/search?q=arquitectura', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(rankedRes.status).toBe(200);
    const ranked = (await rankedRes.json()) as SearchResponse;
    expect(ranked.results.map((item) => item.entityId)).toEqual([
      titleMatchNote.id,
      bodyMatchNote.id,
    ]);

    // Defense-in-depth: even if a poisoned FTS5 row tagged user-b pointed at user-a's entity_id,
    // D1 hydration strictly filters by user_id = 'user-b' AND deleted_at IS NULL and blocks it!
    await h.d1
      .prepare(
        `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
         VALUES (?, ?, 'note', ?, ?, '')`,
      )
      .bind(titleMatchNote.id, 'user-b', 'Arquitectura envenenada', 'Intento cruzado')
      .run();

    const poisonedSearchB = (await (
      await h.request('/v1/search?q=arquitectura', { method: 'GET', userId: 'user-b' })
    ).json()) as SearchResponse;
    expect(poisonedSearchB.results).toEqual([]);

    // Invalid search query parameters return 400
    expect(
      (await h.request('/v1/search?q=test&limit=0', { method: 'GET', userId: 'user-a' })).status,
    ).toBe(400);
    expect(
      (await h.request('/v1/search?q=test&type=invalid', { method: 'GET', userId: 'user-a' }))
        .status,
    ).toBe(400);
  });

  it('restores a soft-deleted task cleanly via POST /v1/tasks with same id + userId (Undo Delete) while preserving 409 on active or cross-tenant ids', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');
    await seedUser(h.d1, 'user-b', 'bob@cedar.local');

    // 1. Create task with explicit client id
    const createRes = await h.request('/v1/tasks', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'task-undo-1',
        title: 'Enviar factura mensual',
        description: 'Incluye desglose fiscal',
        priority: 'high',
        subtasks: [{ title: 'Adjuntar PDF', completed: false }],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as TaskRecord;
    expect(created.id).toBe('task-undo-1');
    expect(created.version).toBe(1);

    // 2. Duplicate POST with same id while task is still active returns 409 CONFLICT
    const activeConflict = await h.request('/v1/tasks', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'task-undo-1', title: 'Duplicado activo' }),
    });
    expect(activeConflict.status).toBe(409);

    // 3. Soft-delete the task (version becomes 2, removed from FTS)
    h.advanceMs(1_000);
    const delRes = await h.request('/v1/tasks/task-undo-1', {
      method: 'DELETE',
      userId: 'user-a',
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { deleted: boolean; syncSeq: number };
    expect(delBody.deleted).toBe(true);

    // 4. Another user attempting to recreate the soft-deleted id still gets 409 CONFLICT
    const crossUserAttempt = await h.request('/v1/tasks', {
      method: 'POST',
      userId: 'user-b',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'task-undo-1', title: 'Robo de id' }),
    });
    expect(crossUserAttempt.status).toBe(409);

    // 5. Same user posting same id restores the soft-deleted task (Undo Delete) with bumped version & syncSeq + FTS restored
    h.advanceMs(1_000);
    const restoreRes = await h.request('/v1/tasks', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'task-undo-1',
        title: 'Enviar factura mensual restaurada',
        description: 'Incluye desglose fiscal actualizado',
        priority: 'high',
        subtasks: [{ title: 'Adjuntar PDF', completed: true }],
      }),
    });
    expect(restoreRes.status).toBe(201);
    const restored = (await restoreRes.json()) as TaskRecord;
    expect(restored.id).toBe('task-undo-1');
    expect(restored.title).toBe('Enviar factura mensual restaurada');
    expect(restored.deletedAt).toBeNull();
    expect(restored.version).toBe(3);
    expect(restored.syncSeq).toBeGreaterThan(delBody.syncSeq);
    expect(restored.subtasks).toHaveLength(1);
    expect(restored.subtasks[0]?.completed).toBe(true);

    // Restored task is visible in GET and searchable via FTS5
    const fetched = await h.request('/v1/tasks/task-undo-1', { method: 'GET', userId: 'user-a' });
    expect(fetched.status).toBe(200);

    const searchRes = await h.request('/v1/search?q=restaurada&type=task', {
      method: 'GET',
      userId: 'user-a',
    });
    const searchBody = (await searchRes.json()) as SearchResponse;
    expect(searchBody.results.map((item) => item.entityId)).toContain('task-undo-1');
  });

  it('allocates distinct sync_seq values across parent tasks and subtasks on createTask and deleteTask', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-seq', 'seq@cedar.local');

    const createRes = await h.request('/v1/tasks', {
      method: 'POST',
      userId: 'user-seq',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Planificar lanzamiento',
        subtasks: [
          { title: 'Revisar QA', completed: false },
          { title: 'Actualizar changelog', completed: false },
          { title: 'Publicar release', completed: false },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as TaskRecord;
    const createSeqs = [created.syncSeq, ...created.subtasks.map((s) => s.syncSeq)];
    expect(new Set(createSeqs).size).toBe(4);
    expect(createSeqs).toEqual([1, 2, 3, 4]);

    const delRes = await h.request(`/v1/tasks/${created.id}`, {
      method: 'DELETE',
      userId: 'user-seq',
    });
    expect(delRes.status).toBe(200);
    const deleted = (await delRes.json()) as { deleted: boolean; syncSeq: number };

    const deletedSubtasks = await h.d1
      .prepare('SELECT sync_seq FROM subtasks WHERE task_id = ? ORDER BY sync_seq ASC')
      .bind(created.id)
      .all<{ sync_seq: number }>();
    const deletedTaskRow = await h.d1
      .prepare('SELECT sync_seq FROM tasks WHERE id = ?')
      .bind(created.id)
      .first<{ sync_seq: number }>();

    const deleteSeqs = [
      ...deletedSubtasks.results.map((r) => Number(r.sync_seq)),
      Number(deletedTaskRow?.sync_seq),
    ];
    expect(new Set(deleteSeqs).size).toBe(4);
    expect(deleted.syncSeq).toBe(Math.max(...deleteSeqs));
  });

  it('restores soft-deleted calendar events on undo-delete POST with same id and bounds listEvents', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-cal-a', 'cala@cedar.local');
    await seedUser(h.d1, 'user-cal-b', 'calb@cedar.local');

    // 1. Create event with explicit client id
    const createRes = await h.request('/v1/calendar/events', {
      method: 'POST',
      userId: 'user-cal-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'evt-undo-1',
        title: 'Reunión de arquitectura',
        startAt: '2026-12-10T15:00:00.000Z',
        endAt: '2026-12-10T16:00:00.000Z',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = CalendarEventSchema.parse(await createRes.json());
    expect(created.version).toBe(1);

    // 2. Duplicate while active still returns 409 CONFLICT
    const dupRes = await h.request('/v1/calendar/events', {
      method: 'POST',
      userId: 'user-cal-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'evt-undo-1',
        title: 'Duplicado activo',
        startAt: '2026-12-10T15:00:00.000Z',
        endAt: '2026-12-10T16:00:00.000Z',
      }),
    });
    expect(dupRes.status).toBe(409);

    // 3. Soft-delete the event
    h.advanceMs(1_000);
    const delRes = await h.request('/v1/calendar/events/evt-undo-1', {
      method: 'DELETE',
      userId: 'user-cal-a',
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { deleted: boolean; syncSeq: number };

    // 4. Another user cannot hijack the soft-deleted id
    const crossUserRes = await h.request('/v1/calendar/events', {
      method: 'POST',
      userId: 'user-cal-b',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'evt-undo-1',
        title: 'Intento ajeno',
        startAt: '2026-12-10T15:00:00.000Z',
        endAt: '2026-12-10T16:00:00.000Z',
      }),
    });
    expect(crossUserRes.status).toBe(409);

    // 5. Same user posting the same id restores cleanly (Undo Delete)
    h.advanceMs(1_000);
    const restoreRes = await h.request('/v1/calendar/events', {
      method: 'POST',
      userId: 'user-cal-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'evt-undo-1',
        title: 'Reunión restaurada',
        description: 'Agenda recuperada',
        startAt: '2026-12-10T17:00:00.000Z',
        endAt: '2026-12-10T18:00:00.000Z',
      }),
    });
    expect(restoreRes.status).toBe(201);
    const restored = CalendarEventSchema.parse(await restoreRes.json());
    expect(restored.id).toBe('evt-undo-1');
    expect(restored.title).toBe('Reunión restaurada');
    expect(restored.deletedAt).toBeNull();
    expect(restored.version).toBe(3);
    expect(restored.syncSeq).toBeGreaterThan(delBody.syncSeq);

    // Restored event is searchable again via FTS5
    const searchRes = await h.request('/v1/search?q=restaurada&type=event', {
      method: 'GET',
      userId: 'user-cal-a',
    });
    const searchBody = (await searchRes.json()) as SearchResponse;
    expect(searchBody.results.map((item) => item.entityId)).toContain('evt-undo-1');

    // 6. listEvents applies default 500 cap and rejects limit > 1000
    const seedStatements: D1PreparedStatement[] = [];
    const baseMs = Date.parse('2026-01-01T00:00:00.000Z');
    for (let i = 0; i < DEFAULT_LIST_EVENTS_LIMIT + 15; i += 1) {
      const startIso = new Date(baseMs + i * 3_600_000).toISOString();
      const endIso = new Date(baseMs + i * 3_600_000 + 1_800_000).toISOString();
      seedStatements.push(
        h.d1
          .prepare(
            `INSERT INTO calendar_events (
               id, user_id, title, start_at, end_at, status, sync_status,
               version, sync_seq, created_at, updated_at, deleted_at
             ) VALUES (?, 'user-cal-b', ?, ?, ?, 'confirmed', 'local_only', 1, ?, ?, ?, NULL)`,
          )
          .bind(`bulk-evt-${i}`, `Event ${i}`, startIso, endIso, i + 1, startIso, startIso),
      );
    }
    await h.d1.batch(seedStatements);

    const calService = createCalendarService({ d1: h.d1 });
    const defaultBounded = await calService.listEvents('user-cal-b');
    expect(defaultBounded.events).toHaveLength(DEFAULT_LIST_EVENTS_LIMIT);

    const explicitBounded = await calService.listEvents('user-cal-b', {
      limit: DEFAULT_LIST_EVENTS_LIMIT + 15,
    });
    expect(explicitBounded.events).toHaveLength(DEFAULT_LIST_EVENTS_LIMIT + 15);

    const overMaxRes = await h.request(`/v1/calendar/events?limit=${MAX_LIST_EVENTS_LIMIT + 1}`, {
      method: 'GET',
      userId: 'user-cal-b',
    });
    expect(overMaxRes.status).toBe(400);
    expect(((await overMaxRes.json()) as ApiErrorResponse).error.code).toBe('VALIDATION_ERROR');
  });

  it('dispatches live SYNC_HINT on direct REST task, subtask, and calendar event write routes', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-live', 'live@cedar.local');

    const notifySyncHint = vi.fn(async (seq: number, _entityType?: string) => ({
      delivered: 1,
      seq,
    }));
    const getByName = vi.fn(() => ({ notifySyncHint }));
    const envWithHub: AppEnv = {
      ...h.env,
      USER_HUB: { getByName } as unknown as AppEnv['USER_HUB'],
    };

    const waitUntilPromises: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    const taskRes = await h.app.fetch(
      new Request('https://api.cedar.local/v1/tasks', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-user-id': 'user-live' },
        body: JSON.stringify({ title: 'Live task' }),
      }),
      envWithHub,
      ctx,
    );
    const task = (await taskRes.json()) as TaskRecord;
    await Promise.all(waitUntilPromises);
    expect(notifySyncHint).toHaveBeenCalledWith(task.syncSeq, 'task');

    notifySyncHint.mockClear();
    waitUntilPromises.length = 0;

    const subRes = await h.app.fetch(
      new Request(`https://api.cedar.local/v1/tasks/${task.id}/subtasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-user-id': 'user-live' },
        body: JSON.stringify({ title: 'Live subtask' }),
      }),
      envWithHub,
      ctx,
    );
    const sub = SubtaskSchema.parse(await subRes.json());
    await Promise.all(waitUntilPromises);
    expect(notifySyncHint).toHaveBeenCalledWith(sub.syncSeq, 'subtask');

    notifySyncHint.mockClear();
    waitUntilPromises.length = 0;

    const evtRes = await h.app.fetch(
      new Request('https://api.cedar.local/v1/calendar/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-user-id': 'user-live' },
        body: JSON.stringify({
          title: 'Live event',
          startAt: '2026-12-10T10:00:00.000Z',
          endAt: '2026-12-10T11:00:00.000Z',
        }),
      }),
      envWithHub,
      ctx,
    );
    const evt = CalendarEventSchema.parse(await evtRes.json());
    await Promise.all(waitUntilPromises);
    expect(notifySyncHint).toHaveBeenCalledWith(evt.syncSeq, 'calendar_event');
  });

  it('includes recurring masters anchored before range in listEvents, filters ended UNTIL rules, and expands recurrences in getFreeBusy', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-recur', 'recur@cedar.local');
    const calService = createCalendarService({
      d1: h.d1,
      now: () => new Date('2026-12-01T08:00:00.000Z'),
    });

    // Weekly Tuesday standup starting 2026-12-01 10:00..11:00Z, ongoing
    const weeklyActive = await calService.createEvent('user-recur', {
      title: 'Weekly Tuesday Standup',
      startAt: '2026-12-01T10:00:00.000Z',
      endAt: '2026-12-01T11:00:00.000Z',
      timezone: 'UTC',
      recurrenceRule: 'FREQ=WEEKLY;BYDAY=TU',
    });

    // Weekly Tuesday series that ENDED on Dec 8 -> must be excluded from Dec 14..21
    const weeklyEnded = await calService.createEvent('user-recur', {
      title: 'Ended Tuesday Sync',
      startAt: '2026-12-01T14:00:00.000Z',
      endAt: '2026-12-01T15:00:00.000Z',
      timezone: 'UTC',
      recurrenceRule: 'FREQ=WEEKLY;BYDAY=TU;UNTIL=20261208T235959Z',
    });

    // Single overlapping event on Dec 15 10:30..11:30Z to test free-busy merge with expanded recurrence
    await calService.createEvent('user-recur', {
      title: 'Client Follow-up',
      startAt: '2026-12-15T10:30:00.000Z',
      endAt: '2026-12-15T11:30:00.000Z',
      timezone: 'UTC',
    });

    // Future week Dec 14..21 includes canonical master weeklyActive, excludes weeklyEnded
    const futureWeek = await calService.listEvents('user-recur', {
      from: '2026-12-14T00:00:00.000Z',
      to: '2026-12-21T00:00:00.000Z',
    });
    expect(futureWeek.events.map((e) => e.id)).toContain(weeklyActive.id);
    expect(futureWeek.events.map((e) => e.id)).not.toContain(weeklyEnded.id);
    const masterRow = futureWeek.events.find((e) => e.id === weeklyActive.id);
    expect(masterRow?.recurrenceRule).toBe('FREQ=WEEKLY;BYDAY=TU');
    expect(masterRow?.startAt).toBe('2026-12-01T10:00:00.000Z');

    // Window Wed-Thu (no Tuesday occurrence) excludes weeklyActive too
    const wedThuOnly = await calService.listEvents('user-recur', {
      from: '2026-12-16T00:00:00.000Z',
      to: '2026-12-18T00:00:00.000Z',
    });
    expect(wedThuOnly.events.map((e) => e.id)).not.toContain(weeklyActive.id);

    // getFreeBusy over two future weeks (Dec 14..28) expands Dec 15 (merged with 10:30..11:30 -> 10:00..11:30) and Dec 22 (10:00..11:00)
    const freeBusy = await calService.getFreeBusy('user-recur', {
      from: '2026-12-14T00:00:00.000Z',
      to: '2026-12-28T00:00:00.000Z',
    });
    expect(freeBusy.slots).toEqual([
      {
        startAt: '2026-12-15T10:00:00.000Z',
        endAt: '2026-12-15T11:30:00.000Z',
        source: 'internal',
      },
      {
        startAt: '2026-12-22T10:00:00.000Z',
        endAt: '2026-12-22T11:00:00.000Z',
        source: 'internal',
      },
    ]);
  });

  it('schedules, replaces, cancels, and restores exact notification_jobs for calendar event reminders with UserHubDO alarms', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-rem', 'rem@cedar.local');

    const scheduleAlarm = vi.fn(async () => ({ scheduled: true as const, nextAlarmAtMs: null }));
    const userHub = {
      getByName: vi.fn(() => ({ scheduleAlarm })),
    } as unknown as AppEnv['USER_HUB'];

    const fixedNow = new Date('2026-12-10T09:00:00.000Z');
    const calService = createCalendarService({
      d1: h.d1,
      userHub,
      now: () => new Date(fixedNow.getTime()),
    });

    // 1. Create event starting at 10:00Z with 15 min reminder -> exact job at 09:45Z
    const created = await calService.createEvent('user-rem', {
      id: 'evt-rem-1',
      title: 'Design review',
      startAt: '2026-12-10T10:00:00.000Z',
      endAt: '2026-12-10T11:00:00.000Z',
      reminderMinutesBefore: 15,
    });

    const jobsAfterCreate = await h.d1
      .prepare(
        `SELECT id, kind, entity_type, entity_id, scheduled_for_utc, status, payload_json
         FROM notification_jobs
         WHERE user_id = 'user-rem' AND entity_id = 'evt-rem-1'
         ORDER BY created_at ASC`,
      )
      .all<{
        id: string;
        kind: string;
        entity_type: string;
        entity_id: string;
        scheduled_for_utc: string;
        status: string;
        payload_json: string;
      }>();
    expect(jobsAfterCreate.results).toHaveLength(1);
    expect(jobsAfterCreate.results[0]).toMatchObject({
      kind: 'exact',
      entity_type: 'calendar_event',
      entity_id: 'evt-rem-1',
      scheduled_for_utc: '2026-12-10T09:45:00.000Z',
      status: 'pending',
    });
    const parsedPayload = JSON.parse(jobsAfterCreate.results[0]?.payload_json ?? '{}') as {
      eventId?: string;
      title?: string;
      startAt?: string;
    };
    expect(parsedPayload.eventId).toBe('evt-rem-1');
    expect(parsedPayload.title).toBe('Design review');
    expect(parsedPayload.startAt).toBe('2026-12-10T10:00:00.000Z');
    expect(scheduleAlarm).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-rem',
        kind: 'exact',
        entityType: 'calendar_event',
        entityId: 'evt-rem-1',
        fireAtMs: Date.parse('2026-12-10T09:45:00.000Z'),
      }),
    );

    // 2. Update event time + reminder -> old job cancelled, new job created
    await calService.updateEvent('user-rem', created.id, {
      title: 'Design review v2',
      startAt: '2026-12-10T12:00:00.000Z',
      endAt: '2026-12-10T13:00:00.000Z',
      reminderMinutesBefore: 30,
      expectedVersion: 1,
    });

    const jobsAfterUpdate = await h.d1
      .prepare(
        `SELECT status, scheduled_for_utc
         FROM notification_jobs
         WHERE user_id = 'user-rem' AND entity_id = 'evt-rem-1'`,
      )
      .all<{ status: string; scheduled_for_utc: string }>();
    expect(jobsAfterUpdate.results.filter((j) => j.status === 'cancelled')).toHaveLength(1);
    expect(jobsAfterUpdate.results.filter((j) => j.status === 'pending')).toEqual([
      { status: 'pending', scheduled_for_utc: '2026-12-10T11:30:00.000Z' },
    ]);

    // 3. Stale expectedVersion conflict leaves pending reminder untouched
    await expect(
      calService.updateEvent('user-rem', created.id, {
        reminderMinutesBefore: null,
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    const pendingAfterConflict = await h.d1
      .prepare(
        `SELECT COUNT(*) AS count FROM notification_jobs WHERE user_id = 'user-rem' AND entity_id = 'evt-rem-1' AND status = 'pending'`,
      )
      .first<{ count: number }>();
    expect(Number(pendingAfterConflict?.count ?? 0)).toBe(1);

    // 4. Delete event -> cancels pending reminder
    await calService.deleteEvent('user-rem', created.id);
    const pendingAfterDelete = await h.d1
      .prepare(
        `SELECT COUNT(*) AS count FROM notification_jobs WHERE user_id = 'user-rem' AND entity_id = 'evt-rem-1' AND status = 'pending'`,
      )
      .first<{ count: number }>();
    expect(Number(pendingAfterDelete?.count ?? 0)).toBe(0);

    // 5. Undo-delete restore re-enqueues exact reminder job
    await calService.createEvent('user-rem', {
      id: 'evt-rem-1',
      title: 'Design review restored',
      startAt: '2026-12-10T14:00:00.000Z',
      endAt: '2026-12-10T15:00:00.000Z',
      reminderMinutesBefore: 10,
    });
    const pendingAfterRestore = await h.d1
      .prepare(
        `SELECT scheduled_for_utc FROM notification_jobs WHERE user_id = 'user-rem' AND entity_id = 'evt-rem-1' AND status = 'pending'`,
      )
      .all<{ scheduled_for_utc: string }>();
    expect(pendingAfterRestore.results).toEqual([
      { scheduled_for_utc: '2026-12-10T13:50:00.000Z' },
    ]);

    // 6. Past reminder time or cancelled status does not create pending job
    await calService.createEvent('user-rem', {
      id: 'evt-rem-past',
      title: 'Already started',
      startAt: '2026-12-10T09:05:00.000Z',
      endAt: '2026-12-10T10:00:00.000Z',
      reminderMinutesBefore: 15, // 08:50Z < 09:00Z now
    });
    const pastJobs = await h.d1
      .prepare(
        `SELECT COUNT(*) AS count FROM notification_jobs WHERE user_id = 'user-rem' AND entity_id = 'evt-rem-past' AND status = 'pending'`,
      )
      .first<{ count: number }>();
    expect(Number(pastJobs?.count ?? 0)).toBe(0);
  });
});
