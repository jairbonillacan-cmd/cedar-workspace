import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  ApiErrorResponseSchema,
  SyncHintEventSchema,
  SyncPullResponseSchema,
  SyncPushResponseSchema,
} from '@cedar/domain';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppContextEnv, AppEnv } from '../src/env';
import { HUB_SESSION_EXPIRES_AT_HEADER } from '../src/lib/sync-hint';
import { createSearchService } from '../src/modules/search';
import { createSyncRoutes, createSyncService } from '../src/modules/sync';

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

function currentUtcPeriodYm(date: Date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function seedUser(d1: D1Database, id: string, email: string, name = 'Test User') {
  const nowMs = Date.now();
  await d1
    .prepare(
      `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, name, email, true, nowMs, nowMs)
    .run();
}

interface MockHubBindingResult {
  binding: AppEnv['USER_HUB'];
  getByName: ReturnType<typeof vi.fn>;
  notifySyncHint: ReturnType<typeof vi.fn>;
  fetch: ReturnType<typeof vi.fn>;
}

function createMockUserHubBinding(): MockHubBindingResult {
  const notifySyncHint = vi.fn(async (seq: number) => ({ delivered: 1, seq }));
  const fetch = vi.fn(async () => new Response('ws-upgraded', { status: 200 }));
  const stub = {
    notifySyncHint,
    fetch,
  };
  const getByName = vi.fn(() => stub);
  const binding = {
    getByName,
  } as unknown as AppEnv['USER_HUB'];

  return {
    binding,
    getByName,
    notifySyncHint,
    fetch,
  };
}

function createMountedSyncApp(userId: string | null, sessionExpiresAt?: string) {
  const app = new Hono<AppContextEnv>();
  app.use('*', async (c, next) => {
    c.set('requestId', 'req-sync-test');
    if (userId !== null) {
      c.set('userId', userId);
    }
    if (sessionExpiresAt !== undefined) {
      c.set('sessionExpiresAt', sessionExpiresAt);
    }
    await next();
  });
  app.route('/v1/sync', createSyncRoutes());
  return app;
}

interface MockDoHarness {
  hub: UserHubDO;
  sqlite: DatabaseSync;
  sockets: MockHubWebSocket[];
  setAlarm: ReturnType<typeof vi.fn>;
  ready: Promise<void>;
}

interface MockHubWebSocket {
  sent: string[];
  closedWith: { code: number; reason: string } | null;
  shouldThrowOnSend: boolean;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(attachment: unknown): void;
  deserializeAttachment(): unknown;
  attachment: unknown;
}

function createMockHubSocket(shouldThrowOnSend = false): MockHubWebSocket {
  const socket: MockHubWebSocket = {
    sent: [],
    closedWith: null,
    shouldThrowOnSend,
    attachment: null,
    send(data: string | ArrayBuffer) {
      if (socket.shouldThrowOnSend) {
        throw new Error('Socket disconnected');
      }
      socket.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data));
    },
    close(code = 1000, reason = '') {
      socket.closedWith = { code, reason };
    },
    serializeAttachment(attachment: unknown) {
      socket.attachment = attachment;
    },
    deserializeAttachment() {
      return socket.attachment;
    },
  };
  return socket;
}

function createMockUserHubDO(): MockDoHarness {
  const sqlite = new DatabaseSync(':memory:');
  const sockets: MockHubWebSocket[] = [];
  const setAlarm = vi.fn(async (_time: number | Date) => undefined);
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
    },
    acceptWebSocket(ws: WebSocket) {
      sockets.push(ws as unknown as MockHubWebSocket);
    },
    getWebSockets() {
      return sockets as unknown as WebSocket[];
    },
  } as unknown as DurableObjectState;

  const hub = new UserHubDO(ctx, {} as AppEnv);

  return {
    hub,
    sqlite,
    sockets,
    setAlarm,
    ready: Promise.all(pendingInit).then(() => undefined),
  };
}

describe('Cedar Sync Service, Routes, and UserHubDO', () => {
  const openDbs: TestD1Database[] = [];
  const openSqlites: DatabaseSync[] = [];

  function openDb(): TestD1Database {
    const d1 = createTestD1();
    openDbs.push(d1);
    return d1;
  }

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
    while (openSqlites.length > 0) {
      openSqlites.pop()?.close();
    }
  });

  it('pushes create, update, and soft-delete note mutations and pulls incremental deltas with tombstones', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-a', 'alice@cedar.local', 'Alice');

    const service = createSyncService(d1);

    // 1. Create note
    const createResp = await service.pushMutations('user-a', {
      clientId: 'web-client-1',
      mutations: [
        {
          mutationId: 'mut-note-create',
          entityType: 'note',
          entityId: 'note-1',
          op: 'upsert',
          payload: {
            title: 'Plan de semana',
            body: 'Revisar presupuesto y llamar al dentista',
            captureType: 'text',
            aiEnabled: false,
            pinned: true,
          },
          clientUpdatedAt: '2026-12-06T12:00:00.000Z',
        },
      ],
    });

    expect(SyncPushResponseSchema.safeParse(createResp).success).toBe(true);
    expect(createResp.serverSeq).toBe(1);
    expect(createResp.latestSeq).toBe(1);
    expect(createResp.results).toEqual([
      {
        mutationId: 'mut-note-create',
        entityType: 'note',
        entityId: 'note-1',
        status: 'applied',
        serverVersion: 1,
        syncSeq: 1,
      },
    ]);

    // Pull from cursor 0
    const pull1 = await service.pullChanges('user-a', { cursor: 0 });
    expect(SyncPullResponseSchema.safeParse(pull1).success).toBe(true);
    expect(pull1.cursor).toBe(0);
    expect(pull1.nextCursor).toBe(1);
    expect(pull1.hasMore).toBe(false);
    expect(pull1.changes).toHaveLength(1);
    expect(pull1.changes[0]?.op).toBe('upsert');
    expect(pull1.changes[0]?.version).toBe(1);
    expect(pull1.changes[0]?.data?.title).toBe('Plan de semana');
    expect(pull1.changes[0]?.data?.pinned).toBe(true);
    expect(pull1.changes[0]?.deletedAt).toBeNull();

    // 2. Update note
    const updateResp = await service.pushMutations('user-a', {
      clientId: 'web-client-1',
      mutations: [
        {
          mutationId: 'mut-note-update',
          entityType: 'note',
          entityId: 'note-1',
          op: 'upsert',
          baseVersion: 1,
          payload: {
            title: 'Plan de semana actualizado',
            body: 'Revisar presupuesto y agendar dentista el martes',
          },
          clientUpdatedAt: '2026-12-06T12:05:00.000Z',
        },
      ],
    });

    expect(updateResp.latestSeq).toBe(2);
    expect(updateResp.results[0]).toMatchObject({
      mutationId: 'mut-note-update',
      status: 'applied',
      serverVersion: 2,
      syncSeq: 2,
    });

    // Incremental pull from cursor 1
    const pull2 = await service.pullChanges('user-a', { cursor: 1 });
    expect(pull2.changes).toHaveLength(1);
    expect(pull2.nextCursor).toBe(2);
    expect(pull2.changes[0]?.syncSeq).toBe(2);
    expect(pull2.changes[0]?.data?.body).toBe('Revisar presupuesto y agendar dentista el martes');

    // 3. Soft-delete note
    const deleteResp = await service.pushMutations('user-a', {
      clientId: 'web-client-1',
      mutations: [
        {
          mutationId: 'mut-note-delete',
          entityType: 'note',
          entityId: 'note-1',
          op: 'delete',
          baseVersion: 2,
          clientUpdatedAt: '2026-12-06T12:10:00.000Z',
        },
      ],
    });

    expect(deleteResp.latestSeq).toBe(3);
    expect(deleteResp.results[0]).toMatchObject({
      status: 'applied',
      serverVersion: 3,
      syncSeq: 3,
    });

    // Pull from cursor 2 returns soft-delete tombstone
    const pull3 = await service.pullChanges('user-a', { cursor: 2 });
    expect(SyncPullResponseSchema.safeParse(pull3).success).toBe(true);
    expect(pull3.changes).toHaveLength(1);
    expect(pull3.nextCursor).toBe(3);
    expect(pull3.changes[0]).toMatchObject({
      syncSeq: 3,
      entityType: 'note',
      entityId: 'note-1',
      op: 'delete',
      version: 3,
      data: null,
    });
    expect(pull3.changes[0]?.deletedAt).not.toBeNull();

    // FTS5 index should no longer match soft-deleted note
    const ftsRows = await d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('dentista', 'user-a')
      .all<{ entity_id: string }>();
    expect(ftsRows.results).toHaveLength(0);
  });

  it('enforces strict idempotency on duplicate mutationId across and within batches without bumping sync_seq', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-a', 'alice@cedar.local');

    const service = createSyncService(d1);

    const first = await service.pushMutations('user-a', {
      mutations: [
        {
          mutationId: 'mut-idempotent-1',
          entityType: 'note',
          entityId: 'note-idem',
          op: 'upsert',
          payload: { title: 'Original', body: 'Contenido original' },
          clientUpdatedAt: '2026-12-06T12:00:00.000Z',
        },
        {
          mutationId: 'mut-idempotent-1',
          entityType: 'note',
          entityId: 'note-idem',
          op: 'upsert',
          payload: { title: 'Overwrite attempt', body: 'No debe aplicarse' },
          clientUpdatedAt: '2026-12-06T12:00:01.000Z',
        },
      ],
    });

    expect(first.latestSeq).toBe(1);
    expect(first.results[0]).toMatchObject({
      mutationId: 'mut-idempotent-1',
      status: 'applied',
      serverVersion: 1,
      syncSeq: 1,
    });
    expect(first.results[1]).toMatchObject({
      mutationId: 'mut-idempotent-1',
      status: 'duplicate',
      serverVersion: 1,
      syncSeq: 1,
    });

    // Replay in a second request
    const replay = await service.pushMutations('user-a', {
      mutations: [
        {
          mutationId: 'mut-idempotent-1',
          entityType: 'note',
          entityId: 'note-idem',
          op: 'upsert',
          payload: { title: 'Second replay', body: 'Tampoco debe aplicarse' },
          clientUpdatedAt: '2026-12-06T12:01:00.000Z',
        },
      ],
    });

    expect(replay.latestSeq).toBe(1);
    expect(replay.results[0]).toEqual({
      mutationId: 'mut-idempotent-1',
      entityType: 'note',
      entityId: 'note-idem',
      status: 'duplicate',
      serverVersion: 1,
      syncSeq: 1,
    });

    const noteRow = await d1
      .prepare('SELECT title, body, version, sync_seq FROM notes WHERE id = ?')
      .bind('note-idem')
      .first<{ title: string; body: string; version: number; sync_seq: number }>();

    expect(noteRow).toEqual({
      title: 'Original',
      body: 'Contenido original',
      version: 1,
      sync_seq: 1,
    });
  });

  it('preserves previous note body in note_conflict_copies on LWW conflict and returns conflict_resolved', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-a', 'alice@cedar.local');

    const service = createSyncService(d1);

    // Device A creates v1 and updates to v2
    await service.pushMutations('user-a', {
      mutations: [
        {
          mutationId: 'mut-v1',
          entityType: 'note',
          entityId: 'note-conflict',
          op: 'upsert',
          payload: { title: 'Borrador', body: 'Versión inicial' },
          clientUpdatedAt: '2026-12-06T12:00:00.000Z',
        },
        {
          mutationId: 'mut-v2',
          entityType: 'note',
          entityId: 'note-conflict',
          op: 'upsert',
          baseVersion: 1,
          payload: { title: 'Borrador A', body: 'Texto escrito en dispositivo A' },
          clientUpdatedAt: '2026-12-06T12:01:00.000Z',
        },
      ],
    });

    // Device B pushes stale offline edit based on v1 with different body
    const conflictResp = await service.pushMutations('user-a', {
      clientId: 'mobile-client-b',
      mutations: [
        {
          mutationId: 'mut-v3-conflict',
          entityType: 'note',
          entityId: 'note-conflict',
          op: 'upsert',
          baseVersion: 1,
          payload: { title: 'Borrador B', body: 'Texto escrito offline en dispositivo B' },
          clientUpdatedAt: '2026-12-06T12:02:00.000Z',
        },
      ],
    });

    expect(SyncPushResponseSchema.safeParse(conflictResp).success).toBe(true);
    const result = conflictResp.results[0];
    expect(result?.status).toBe('conflict_resolved');
    expect(result?.conflictCopySaved).toBe(true);
    expect(result?.conflictCopyId).toBeTruthy();
    expect(result?.serverVersion).toBe(3);
    expect(result?.syncSeq).toBe(3);

    // Check backup persisted in note_conflict_copies
    const copyRow = await d1
      .prepare(
        `SELECT id, note_id, user_id, base_version, server_version, title, body
         FROM note_conflict_copies
         WHERE id = ?`,
      )
      .bind(result?.conflictCopyId)
      .first<{
        id: string;
        note_id: string;
        user_id: string;
        base_version: number;
        server_version: number;
        title: string | null;
        body: string;
      }>();

    expect(copyRow).toEqual({
      id: result?.conflictCopyId,
      note_id: 'note-conflict',
      user_id: 'user-a',
      base_version: 1,
      server_version: 3,
      title: 'Borrador A',
      body: 'Texto escrito en dispositivo A',
    });

    // Incoming LWW body is applied on the note row alongside conflict_copy_body
    const updatedNote = await d1
      .prepare('SELECT title, body, conflict_copy_body, version, sync_seq FROM notes WHERE id = ?')
      .bind('note-conflict')
      .first<{
        title: string;
        body: string;
        conflict_copy_body: string | null;
        version: number;
        sync_seq: number;
      }>();

    expect(updatedNote).toEqual({
      title: 'Borrador B',
      body: 'Texto escrito offline en dispositivo B',
      conflict_copy_body: 'Texto escrito en dispositivo A',
      version: 3,
      sync_seq: 3,
    });
  });

  it('applies zero-data-loss credit degradation when credits are exhausted while honoring beta_free default and topup credits', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-default', 'default@cedar.local');
    await seedUser(d1, 'user-zero', 'zero@cedar.local');
    await seedUser(d1, 'user-topup', 'topup@cedar.local');

    const periodYm = currentUtcPeriodYm();
    const nowIso = new Date().toISOString();

    // Exhaust user-zero monthly credits with 0 topup
    await d1
      .prepare(
        `INSERT INTO credit_balances (user_id, period_ym, monthly_allowance, monthly_used, topup_balance, storage_bytes_used, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind('user-zero', periodYm, 100, 100, 0, 0, nowIso)
      .run();

    // Exhaust user-topup monthly credits but grant 15 topup credits
    await d1
      .prepare(
        `INSERT INTO credit_balances (user_id, period_ym, monthly_allowance, monthly_used, topup_balance, storage_bytes_used, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind('user-topup', periodYm, 100, 100, 15, 0, nowIso)
      .run();

    const service = createSyncService(d1);

    // 1. User with no credit_balances row falls back to beta_free (100 credits) -> aiStatus = 'queued'
    const defaultResp = await service.pushMutations('user-default', {
      mutations: [
        {
          mutationId: 'mut-ai-default',
          entityType: 'note',
          entityId: 'note-ai-default',
          op: 'upsert',
          payload: { title: 'Con IA', body: 'Extraer pendientes', aiEnabled: true },
          clientUpdatedAt: nowIso,
        },
      ],
    });
    expect(defaultResp.results[0]).toMatchObject({
      status: 'applied',
      serverVersion: 1,
      syncSeq: 1,
    });
    const defaultRow = await d1
      .prepare('SELECT ai_enabled, ai_status, ai_error_code FROM notes WHERE id = ?')
      .bind('note-ai-default')
      .first<{ ai_enabled: number; ai_status: string; ai_error_code: string | null }>();
    expect(defaultRow).toEqual({ ai_enabled: 1, ai_status: 'queued', ai_error_code: null });

    // 2. Zero-credit user pushing aiEnabled: true STILL persists note with ai_status = 'quota_blocked'
    const blockedResp = await service.pushMutations('user-zero', {
      mutations: [
        {
          mutationId: 'mut-ai-blocked',
          entityType: 'note',
          entityId: 'note-ai-blocked',
          op: 'upsert',
          payload: {
            title: 'Idea importante sin créditos',
            body: 'No perder esta nota aunque se agotaron los créditos',
            aiEnabled: true,
          },
          clientUpdatedAt: nowIso,
        },
      ],
    });
    expect(SyncPushResponseSchema.safeParse(blockedResp).success).toBe(true);
    expect(blockedResp.results[0]).toMatchObject({
      mutationId: 'mut-ai-blocked',
      entityType: 'note',
      entityId: 'note-ai-blocked',
      status: 'quota_blocked',
      errorCode: 'INSUFFICIENT_CREDITS',
      serverVersion: 1,
      syncSeq: 1,
    });

    const blockedRow = await d1
      .prepare('SELECT body, ai_enabled, ai_status, ai_error_code FROM notes WHERE id = ?')
      .bind('note-ai-blocked')
      .first<{
        body: string;
        ai_enabled: number;
        ai_status: string;
        ai_error_code: string | null;
      }>();
    expect(blockedRow).toEqual({
      body: 'No perder esta nota aunque se agotaron los créditos',
      ai_enabled: 1,
      ai_status: 'quota_blocked',
      ai_error_code: 'INSUFFICIENT_CREDITS',
    });

    // 3. Zero-credit user pushing aiEnabled: false succeeds normally with ai_status = 'none'
    const manualResp = await service.pushMutations('user-zero', {
      mutations: [
        {
          mutationId: 'mut-manual-ok',
          entityType: 'note',
          entityId: 'note-manual-ok',
          op: 'upsert',
          payload: { body: 'Nota manual pura', aiEnabled: false },
          clientUpdatedAt: nowIso,
        },
      ],
    });
    expect(manualResp.results[0]).toMatchObject({
      status: 'applied',
      serverVersion: 1,
      syncSeq: 2,
    });

    // 4. User with topup balance > 0 gets ai_status = 'queued'
    const topupResp = await service.pushMutations('user-topup', {
      mutations: [
        {
          mutationId: 'mut-topup-ok',
          entityType: 'note',
          entityId: 'note-topup-ok',
          op: 'upsert',
          payload: { body: 'Usando topup', aiEnabled: true },
          clientUpdatedAt: nowIso,
        },
      ],
    });
    expect(topupResp.results[0]).toMatchObject({ status: 'applied', serverVersion: 1, syncSeq: 1 });
    const topupRow = await d1
      .prepare('SELECT ai_status FROM notes WHERE id = ?')
      .bind('note-topup-ok')
      .first<{ ai_status: string }>();
    expect(topupRow?.ai_status).toBe('queued');
  });

  it('rejects cross-user entity overwrites and deletes with FORBIDDEN and isolates pullChanges strictly by userId', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-a', 'alice@cedar.local');
    await seedUser(d1, 'user-b', 'bob@cedar.local');

    const service = createSyncService(d1);

    await service.pushMutations('user-a', {
      mutations: [
        {
          mutationId: 'mut-a-note',
          entityType: 'note',
          entityId: 'shared-note-id',
          op: 'upsert',
          payload: { title: 'Privado de Alice', body: 'Secreto de Alice' },
          clientUpdatedAt: '2026-12-06T12:00:00.000Z',
        },
        {
          mutationId: 'mut-a-task',
          entityType: 'task',
          entityId: 'alice-task-1',
          op: 'upsert',
          payload: { title: 'Tarea de Alice' },
          clientUpdatedAt: '2026-12-06T12:00:01.000Z',
        },
      ],
    });

    // User B tries to overwrite User A's note, delete User A's note, and attach a subtask to User A's task
    const attackResp = await service.pushMutations('user-b', {
      mutations: [
        {
          mutationId: 'mut-b-overwrite',
          entityType: 'note',
          entityId: 'shared-note-id',
          op: 'upsert',
          payload: { title: 'Secuestro', body: 'No permitido' },
          clientUpdatedAt: '2026-12-06T12:01:00.000Z',
        },
        {
          mutationId: 'mut-b-delete',
          entityType: 'note',
          entityId: 'shared-note-id',
          op: 'delete',
          clientUpdatedAt: '2026-12-06T12:01:01.000Z',
        },
        {
          mutationId: 'mut-b-subtask',
          entityType: 'subtask',
          entityId: 'subtask-hijack',
          op: 'upsert',
          payload: { taskId: 'alice-task-1', title: 'Subtarea ajena' },
          clientUpdatedAt: '2026-12-06T12:01:02.000Z',
        },
      ],
    });

    expect(attackResp.latestSeq).toBe(0);
    expect(attackResp.results.map((r) => ({ status: r.status, errorCode: r.errorCode }))).toEqual([
      { status: 'rejected', errorCode: 'FORBIDDEN' },
      { status: 'rejected', errorCode: 'FORBIDDEN' },
      { status: 'rejected', errorCode: 'FORBIDDEN' },
    ]);

    // User A's note remains completely untouched
    const aliceNote = await d1
      .prepare('SELECT user_id, title, body, deleted_at, version FROM notes WHERE id = ?')
      .bind('shared-note-id')
      .first<{
        user_id: string;
        title: string;
        body: string;
        deleted_at: string | null;
        version: number;
      }>();

    expect(aliceNote).toEqual({
      user_id: 'user-a',
      title: 'Privado de Alice',
      body: 'Secreto de Alice',
      deleted_at: null,
      version: 1,
    });

    // User B sees zero changes on pull
    const bobPull = await service.pullChanges('user-b', { cursor: 0 });
    expect(bobPull.changes).toHaveLength(0);
    expect(bobPull.nextCursor).toBe(0);
    expect(bobPull.hasMore).toBe(false);
  });

  it('supports all 5 entity types and accurate hasMore cursor pagination across pull pages', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-a', 'alice@cedar.local');

    const service = createSyncService(d1);

    const pushResp = await service.pushMutations('user-a', {
      mutations: [
        {
          mutationId: 'm-1',
          entityType: 'note',
          entityId: 'note-1',
          op: 'upsert',
          payload: { title: 'Nota 1', body: 'Cuerpo 1' },
          clientUpdatedAt: '2026-12-06T12:00:00.000Z',
        },
        {
          mutationId: 'm-2',
          entityType: 'task',
          entityId: 'task-1',
          op: 'upsert',
          payload: {
            title: 'Enviar propuesta',
            priority: 'high',
            sourceNoteId: 'note-1',
          },
          clientUpdatedAt: '2026-12-06T12:00:01.000Z',
        },
        {
          mutationId: 'm-3',
          entityType: 'subtask',
          entityId: 'sub-1',
          op: 'upsert',
          payload: {
            taskId: 'task-1',
            title: 'Revisar cifras',
            completed: false,
          },
          clientUpdatedAt: '2026-12-06T12:00:02.000Z',
        },
        {
          mutationId: 'm-4',
          entityType: 'calendar_event',
          entityId: 'evt-1',
          op: 'upsert',
          payload: {
            title: 'Sesión de diseño',
            startAt: '2026-12-08T16:00:00.000Z',
            endAt: '2026-12-08T17:00:00.000Z',
            timezone: 'UTC',
            sourceNoteId: 'note-1',
          },
          clientUpdatedAt: '2026-12-06T12:00:03.000Z',
        },
        {
          mutationId: 'm-5',
          entityType: 'in_mind',
          entityId: 'mind-1',
          op: 'upsert',
          payload: {
            title: 'Cotizar seguro de auto',
            context: 'Antes de fin de mes',
            nudgeIntervalDays: 5,
            sourceNoteId: 'note-1',
          },
          clientUpdatedAt: '2026-12-06T12:00:04.000Z',
        },
      ],
    });

    expect(pushResp.latestSeq).toBe(5);
    expect(pushResp.results.every((r) => r.status === 'applied')).toBe(true);

    // Page 1: limit 2 -> seq 1, 2, hasMore true
    const page1 = await service.pullChanges('user-a', { cursor: 0, limit: 2 });
    expect(SyncPullResponseSchema.safeParse(page1).success).toBe(true);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBe(2);
    expect(page1.changes.map((c) => [c.syncSeq, c.entityType])).toEqual([
      [1, 'note'],
      [2, 'task'],
    ]);

    // Page 2: cursor 2, limit 2 -> seq 3, 4, hasMore true
    const page2 = await service.pullChanges('user-a', { cursor: page1.nextCursor, limit: 2 });
    expect(page2.hasMore).toBe(true);
    expect(page2.nextCursor).toBe(4);
    expect(page2.changes.map((c) => [c.syncSeq, c.entityType])).toEqual([
      [3, 'subtask'],
      [4, 'calendar_event'],
    ]);

    // Page 3: cursor 4, limit 2 -> seq 5, hasMore false
    const page3 = await service.pullChanges('user-a', { cursor: page2.nextCursor, limit: 2 });
    expect(page3.hasMore).toBe(false);
    expect(page3.nextCursor).toBe(5);
    expect(page3.changes.map((c) => [c.syncSeq, c.entityType])).toEqual([[5, 'in_mind']]);

    // Page 4: cursor 5 -> empty
    const page4 = await service.pullChanges('user-a', { cursor: page3.nextCursor, limit: 2 });
    expect(page4.hasMore).toBe(false);
    expect(page4.nextCursor).toBe(5);
    expect(page4.changes).toHaveLength(0);
  });

  it('wires Hono /push, /pull, and /ws routes and invokes USER_HUB notifySyncHint RPC on push', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-route', 'route@cedar.local');

    const mockHub = createMockUserHubBinding();
    const env = {
      DB: d1,
      USER_HUB: mockHub.binding,
      APP_ENV: 'production',
      WEB_URL: 'https://app.cedar.local',
    } as unknown as AppEnv;

    const app = createMountedSyncApp('user-route');
    const waitUntilPromises: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {
        // no-op
      },
    } as unknown as ExecutionContext;

    // 1. POST /v1/sync/push triggers USER_HUB.getByName(userId).notifySyncHint
    const pushReq = new Request('https://api.cedar.local/v1/sync/push', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'desktop-1',
        mutations: [
          {
            mutationId: 'route-mut-1',
            entityType: 'note',
            entityId: 'route-note-1',
            op: 'upsert',
            payload: { title: 'Via HTTP', body: 'Sincronizada por Hono' },
            clientUpdatedAt: '2026-12-06T12:00:00.000Z',
          },
        ],
      }),
    });

    const pushRes = await app.fetch(pushReq, env, executionCtx);
    expect(pushRes.status).toBe(200);
    const pushJson = (await pushRes.json()) as {
      serverSeq: number;
      latestSeq: number;
      results: Array<{ status: string }>;
    };
    expect(SyncPushResponseSchema.safeParse(pushJson).success).toBe(true);
    expect(pushJson.serverSeq).toBe(1);
    expect(pushJson.latestSeq).toBe(1);
    expect(pushJson.results[0]?.status).toBe('applied');

    await Promise.all(waitUntilPromises);
    expect(mockHub.getByName).toHaveBeenCalledWith('user-route');
    expect(mockHub.notifySyncHint).toHaveBeenCalledWith(1, 'note');
    expect(waitUntilPromises).toHaveLength(1);

    // 2. Duplicate replay does NOT re-trigger notifySyncHint
    mockHub.notifySyncHint.mockClear();
    const dupRes = await app.fetch(
      new Request('https://api.cedar.local/v1/sync/push', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mutations: [
            {
              mutationId: 'route-mut-1',
              entityType: 'note',
              entityId: 'route-note-1',
              op: 'upsert',
              payload: { title: 'Via HTTP', body: 'Sincronizada por Hono' },
              clientUpdatedAt: '2026-12-06T12:00:00.000Z',
            },
          ],
        }),
      }),
      env,
    );
    expect(dupRes.status).toBe(200);
    expect(mockHub.notifySyncHint).not.toHaveBeenCalled();

    // 3. GET /v1/sync/pull works and validates query params
    const pullRes = await app.fetch(
      new Request('https://api.cedar.local/v1/sync/pull?cursor=0&limit=50'),
      env,
    );
    expect(pullRes.status).toBe(200);
    const pullJson = await pullRes.json();
    const parsedPull = SyncPullResponseSchema.parse(pullJson);
    expect(parsedPull.changes).toHaveLength(1);
    expect(parsedPull.nextCursor).toBe(1);

    const badCursorRes = await app.fetch(
      new Request('https://api.cedar.local/v1/sync/pull?cursor=-5'),
      env,
    );
    expect(badCursorRes.status).toBe(400);
    expect(ApiErrorResponseSchema.parse(await badCursorRes.json()).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // 4. GET /v1/sync/ws enforces Upgrade: websocket and forwards to USER_HUB
    const nonUpgradeWs = await app.fetch(new Request('https://api.cedar.local/v1/sync/ws'), env);
    expect(nonUpgradeWs.status).toBe(426);
    expect(nonUpgradeWs.headers.get('upgrade')).toBe('websocket');

    const upgradeWs = await app.fetch(
      new Request('https://api.cedar.local/v1/sync/ws', {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://app.cedar.local',
        },
      }),
      env,
    );
    expect(upgradeWs.status).toBe(200);
    expect(mockHub.fetch).toHaveBeenCalledTimes(1);

    // 5. Unauthenticated request returns 401 UNAUTHORIZED
    const unauthApp = createMountedSyncApp(null);
    const unauthRes = await unauthApp.fetch(
      new Request('https://api.cedar.local/v1/sync/pull'),
      env,
    );
    expect(unauthRes.status).toBe(401);
    expect(ApiErrorResponseSchema.parse(await unauthRes.json()).error.code).toBe('UNAUTHORIZED');
  });

  it('rejects untrusted or missing production browser WebSocket Origin with 403 FORBIDDEN (CSWSH guard)', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-ws', 'ws@cedar.local');

    const mockHub = createMockUserHubBinding();
    const prodEnv = {
      DB: d1,
      USER_HUB: mockHub.binding,
      APP_ENV: 'production',
      WEB_URL: 'https://app.cedar.example, https://staging.cedar.example',
    } as unknown as AppEnv;

    const app = createMountedSyncApp('user-ws');

    // Untrusted external Origin -> 403
    const evilOriginRes = await app.fetch(
      new Request('https://api.cedar.example/v1/sync/ws', {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://evil.example',
          Cookie: 'cedar.session_token=stub',
        },
      }),
      prodEnv,
    );
    expect(evilOriginRes.status).toBe(403);
    expect(ApiErrorResponseSchema.parse(await evilOriginRes.json()).error.code).toBe('FORBIDDEN');

    // Same-site sibling subdomain not listed in WEB_URL -> 403
    const siblingOriginRes = await app.fetch(
      new Request('https://api.cedar.example/v1/sync/ws', {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://docs.cedar.example',
          Cookie: 'cedar.session_token=stub',
        },
      }),
      prodEnv,
    );
    expect(siblingOriginRes.status).toBe(403);

    // Null Origin (sandboxed iframe) -> 403
    const nullOriginRes = await app.fetch(
      new Request('https://api.cedar.example/v1/sync/ws', {
        headers: {
          Upgrade: 'websocket',
          Origin: 'null',
          Cookie: 'cedar.session_token=stub',
        },
      }),
      prodEnv,
    );
    expect(nullOriginRes.status).toBe(403);

    // Missing Origin in production browser WS request -> 403
    const missingOriginProdRes = await app.fetch(
      new Request('https://api.cedar.example/v1/sync/ws', {
        headers: {
          Upgrade: 'websocket',
          Cookie: 'cedar.session_token=stub',
        },
      }),
      prodEnv,
    );
    expect(missingOriginProdRes.status).toBe(403);
    expect(ApiErrorResponseSchema.parse(await missingOriginProdRes.json()).error.code).toBe(
      'FORBIDDEN',
    );

    // Unset APP_ENV fails closed to production -> missing Origin rejected with 403
    const unsetEnvRes = await app.fetch(
      new Request('https://api.cedar.example/v1/sync/ws', {
        headers: { Upgrade: 'websocket' },
      }),
      { DB: d1, USER_HUB: mockHub.binding } as unknown as AppEnv,
    );
    expect(unsetEnvRes.status).toBe(403);

    expect(mockHub.fetch).not.toHaveBeenCalled();

    // Trusted Origin from comma-separated WEB_URL succeeds
    const trustedOriginRes = await app.fetch(
      new Request('https://api.cedar.example/v1/sync/ws', {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://staging.cedar.example',
          Cookie: 'cedar.session_token=stub',
        },
      }),
      prodEnv,
    );
    expect(trustedOriginRes.status).toBe(200);
    expect(mockHub.fetch).toHaveBeenCalledTimes(1);

    // Verify workerd entrypoint exports ONLY UserHubDO and default handler (no string constants!)
    const entryExports = await import('../src/index');
    expect(Object.keys(entryExports).sort()).toEqual(['UserHubDO', 'default']);
  });

  it('unconditionally blocks Sec-Fetch-Site: cross-site WebSocket upgrades even in development or with Authorization header and omitted Origin', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-ws-sfs', 'ws-sfs@cedar.local');

    const mockHub = createMockUserHubBinding();
    const app = createMountedSyncApp('user-ws-sfs');

    const devEnv = {
      DB: d1,
      USER_HUB: mockHub.binding,
      APP_ENV: 'development',
      WEB_URL: 'http://localhost:5173',
    } as unknown as AppEnv;

    const prodEnv = {
      DB: d1,
      USER_HUB: mockHub.binding,
      APP_ENV: 'production',
      WEB_URL: 'https://app.cedar.example',
    } as unknown as AppEnv;

    // 1. Development with omitted Origin + Sec-Fetch-Site: cross-site -> 403 FORBIDDEN
    const devCrossSiteNoOrigin = await app.fetch(
      new Request('http://localhost:8787/v1/sync/ws', {
        headers: {
          Upgrade: 'websocket',
          'Sec-Fetch-Site': 'cross-site',
        },
      }),
      devEnv,
    );
    expect(devCrossSiteNoOrigin.status).toBe(403);
    const devNoOriginBody = ApiErrorResponseSchema.parse(await devCrossSiteNoOrigin.json());
    expect(devNoOriginBody.error.code).toBe('FORBIDDEN');
    expect(devNoOriginBody.error.message).toBe('Cross-site WebSocket blocked');

    // 2. Development with localhost Origin + Sec-Fetch-Site: cross-site -> 403 FORBIDDEN
    const devCrossSiteWithOrigin = await app.fetch(
      new Request('http://localhost:8787/v1/sync/ws', {
        headers: {
          Upgrade: 'websocket',
          Origin: 'http://localhost:5173',
          'Sec-Fetch-Site': ' Cross-Site ',
        },
      }),
      devEnv,
    );
    expect(devCrossSiteWithOrigin.status).toBe(403);
    expect(ApiErrorResponseSchema.parse(await devCrossSiteWithOrigin.json()).error.code).toBe(
      'FORBIDDEN',
    );

    // 3. Production with Authorization header and omitted Origin + Sec-Fetch-Site: cross-site -> 403 FORBIDDEN
    const prodBearerCrossSite = await app.fetch(
      new Request('https://api.cedar.example/v1/sync/ws', {
        headers: {
          Upgrade: 'websocket',
          Authorization: 'Bearer stolen-or-browser-token',
          'Sec-Fetch-Site': 'cross-site',
        },
      }),
      prodEnv,
    );
    expect(prodBearerCrossSite.status).toBe(403);
    const prodBearerBody = ApiErrorResponseSchema.parse(await prodBearerCrossSite.json());
    expect(prodBearerBody.error.code).toBe('FORBIDDEN');
    expect(prodBearerBody.error.message).toBe('Cross-site WebSocket blocked');

    expect(mockHub.fetch).not.toHaveBeenCalled();

    // 4. Same-site browser request with trusted Origin continues to succeed
    const sameSiteAllowed = await app.fetch(
      new Request('https://api.cedar.example/v1/sync/ws', {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://app.cedar.example',
          'Sec-Fetch-Site': 'same-site',
        },
      }),
      prodEnv,
    );
    expect(sameSiteAllowed.status).toBe(200);
    expect(mockHub.fetch).toHaveBeenCalledTimes(1);
  });

  it('operates UserHubDO SQLite metadata, SYNC_HINT broadcast, ping/pong, close/error cleanup, and alarm hook', async () => {
    const harness = createMockUserHubDO();
    openSqlites.push(harness.sqlite);
    await harness.ready;

    // Initial state
    expect(await harness.hub.getState()).toEqual({ lastSeq: 0, connectedClients: 0 });

    // Non-websocket fetch returns 426
    const rejectedFetch = await harness.hub.fetch(new Request('https://api.cedar.local/ws'));
    expect(rejectedFetch.status).toBe(426);

    // Attach two sockets (one healthy, one broken)
    const healthySocket = createMockHubSocket(false);
    const brokenSocket = createMockHubSocket(true);
    harness.sockets.push(healthySocket, brokenSocket);

    const hintResult = await harness.hub.notifySyncHint(7, 'note');
    expect(hintResult).toEqual({ delivered: 1, seq: 7 });
    expect(healthySocket.sent).toHaveLength(1);

    const parsedEvent = SyncHintEventSchema.parse(JSON.parse(healthySocket.sent[0] ?? '{}'));
    expect(parsedEvent).toEqual({ type: 'SYNC_HINT', seq: 7, entityType: 'note' });
    expect(brokenSocket.closedWith?.code).toBe(1011);

    // Monotonic sequence never regresses
    const staleHint = await harness.hub.notifySyncHint(4);
    expect(staleHint).toEqual({ delivered: 1, seq: 7 });
    expect(await harness.hub.getState()).toEqual({ lastSeq: 7, connectedClients: 2 });

    // Hibernation ping -> pong (plain text and JSON)
    await harness.hub.webSocketMessage(healthySocket as unknown as WebSocket, 'ping');
    expect(healthySocket.sent.at(-1)).toBe('pong');

    await harness.hub.webSocketMessage(
      healthySocket as unknown as WebSocket,
      JSON.stringify({ type: 'ping' }),
    );
    const pongJson = JSON.parse(healthySocket.sent.at(-1) ?? '{}') as { type?: string };
    expect(pongJson.type).toBe('pong');

    // Safe close with reserved code (1005 -> normalized to 1000) and error cleanup
    await harness.hub.webSocketClose(
      healthySocket as unknown as WebSocket,
      1005,
      'client gone',
      false,
    );
    expect(healthySocket.closedWith).toEqual({ code: 1000, reason: 'client gone' });

    await harness.hub.webSocketError(healthySocket as unknown as WebSocket, new Error('reset'));
    expect(healthySocket.closedWith?.code).toBe(1011);

    // Alarm placeholder safely handles empty and pending scheduled_alarms
    await harness.hub.alarm();
    expect(harness.setAlarm).not.toHaveBeenCalled();

    const futureFireAt = Date.now() + 60_000;
    harness.sqlite
      .prepare(
        `INSERT INTO scheduled_alarms (id, kind, fire_at_ms, status, created_at_ms)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run('alarm-1', 'exact', futureFireAt, 'pending', Date.now());

    await harness.hub.alarm();
    expect(harness.setAlarm).toHaveBeenCalledWith(futureFireAt);
  });

  it('evicts oldest UserHubDO WebSocket above 16 concurrent sockets with 4409 and closes with 4401 by default', async () => {
    const harness = createMockUserHubDO();
    openSqlites.push(harness.sqlite);
    await harness.ready;

    // Seed 16 existing sockets
    const seededSockets: MockHubWebSocket[] = [];
    for (let index = 0; index < 16; index += 1) {
      const sock = createMockHubSocket(false);
      seededSockets.push(sock);
      harness.sockets.push(sock);
    }

    // Mock global WebSocketPair + Response(status: 101) for workerd DO upgrade path in Node Vitest
    const originalWebSocketPair = (globalThis as Record<string, unknown>).WebSocketPair;
    const originalResponse = globalThis.Response;
    class MockWebSocketPair {
      0: MockHubWebSocket;
      1: MockHubWebSocket;
      constructor() {
        this[0] = createMockHubSocket(false);
        this[1] = createMockHubSocket(false);
      }
    }
    class MockUpgradeResponse {
      readonly status: number;
      readonly webSocket: unknown;
      constructor(_body: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
        this.status = init?.status ?? 200;
        this.webSocket = init?.webSocket;
      }
    }

    (globalThis as Record<string, unknown>).WebSocketPair = MockWebSocketPair;
    (globalThis as Record<string, unknown>).Response = MockUpgradeResponse;
    try {
      const upgradeRes = await harness.hub.fetch(
        new Request('https://api.cedar.local/ws?clientId=tab-17', {
          headers: { Upgrade: 'websocket' },
        }),
      );
      expect(upgradeRes.status).toBe(101);
    } finally {
      (globalThis as Record<string, unknown>).WebSocketPair = originalWebSocketPair;
      (globalThis as Record<string, unknown>).Response = originalResponse;
    }

    // Oldest socket (index 0) was evicted with 4409, NOT 1008
    expect(seededSockets[0]?.closedWith).toEqual({
      code: 4409,
      reason: 'Too many concurrent connections',
    });
    expect(seededSockets[1]?.closedWith).toBeNull();

    // closeWebSockets defaults to 4401 (revoked/deleted session)
    const closed = await harness.hub.closeWebSockets('Account deleted');
    expect(closed.closedCount).toBe(harness.sockets.length);
    expect(seededSockets[1]?.closedWith).toEqual({
      code: 4401,
      reason: 'Account deleted',
    });
  });

  it('persists note tagSlugs on sync push/pull and prevents stale upserts from resurrecting remotely deleted notes', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-fidelity', 'fidelity@cedar.local');

    let currentIso = '2026-12-06T12:00:00.000Z';
    const service = createSyncService(d1, { now: () => new Date(currentIso) });

    // 1. Create note with tagSlugs
    const createRes = await service.pushMutations('user-fidelity', {
      mutations: [
        {
          mutationId: 'mut-tag-create',
          entityType: 'note',
          entityId: 'note-tags-1',
          op: 'upsert',
          payload: {
            title: 'Nota con etiquetas',
            body: 'Contenido inicial',
            tagSlugs: ['Trabajo', 'Finanzas', 'trabajo'],
          },
          clientUpdatedAt: '2026-12-06T12:00:00.000Z',
        },
      ],
    });
    expect(createRes.results[0]?.status).toBe('applied');

    const pull1 = await service.pullChanges('user-fidelity', { cursor: 0 });
    expect(pull1.changes[0]?.data?.tagSlugs).toEqual(['finanzas', 'trabajo']);

    // 2. Update tagSlugs replaces tags cleanly
    currentIso = '2026-12-06T12:02:00.000Z';
    const updateTagsRes = await service.pushMutations('user-fidelity', {
      mutations: [
        {
          mutationId: 'mut-tag-update',
          entityType: 'note',
          entityId: 'note-tags-1',
          op: 'upsert',
          baseVersion: 1,
          payload: {
            body: 'Contenido actualizado',
            tagSlugs: ['personal'],
          },
          clientUpdatedAt: '2026-12-06T12:02:00.000Z',
        },
      ],
    });
    expect(updateTagsRes.results[0]?.status).toBe('applied');

    const pull2 = await service.pullChanges('user-fidelity', { cursor: 1 });
    expect(pull2.changes[0]?.data?.tagSlugs).toEqual(['personal']);

    // 3. Soft-delete note (version becomes 3, deletedAt = 12:05)
    currentIso = '2026-12-06T12:05:00.000Z';
    const delRes = await service.pushMutations('user-fidelity', {
      mutations: [
        {
          mutationId: 'mut-note-del',
          entityType: 'note',
          entityId: 'note-tags-1',
          op: 'delete',
          baseVersion: 2,
          clientUpdatedAt: '2026-12-06T12:05:00.000Z',
        },
      ],
    });
    expect(delRes.results[0]).toMatchObject({ status: 'applied', serverVersion: 3, syncSeq: 3 });

    // 4a. Stale offline edit (baseVersion: 2 < 3) must NOT resurrect the deleted note
    currentIso = '2026-12-06T12:06:00.000Z';
    const staleByVersion = await service.pushMutations('user-fidelity', {
      mutations: [
        {
          mutationId: 'mut-stale-version',
          entityType: 'note',
          entityId: 'note-tags-1',
          op: 'upsert',
          baseVersion: 2,
          payload: { body: 'Edición offline obsoleta' },
          clientUpdatedAt: '2026-12-06T12:06:00.000Z',
        },
      ],
    });
    expect(SyncPushResponseSchema.safeParse(staleByVersion).success).toBe(true);
    expect(staleByVersion.results[0]).toMatchObject({
      status: 'conflict_resolved',
      serverVersion: 3,
      syncSeq: 3,
    });

    // 4b. Stale edit without baseVersion but older clientUpdatedAt (< deletedAt) also preserves tombstone
    const staleByTimestamp = await service.pushMutations('user-fidelity', {
      mutations: [
        {
          mutationId: 'mut-stale-ts',
          entityType: 'note',
          entityId: 'note-tags-1',
          op: 'upsert',
          payload: { body: 'Edición anterior al borrado' },
          clientUpdatedAt: '2026-12-06T12:04:00.000Z',
        },
      ],
    });
    expect(staleByTimestamp.results[0]).toMatchObject({
      status: 'conflict_resolved',
      serverVersion: 3,
      syncSeq: 3,
    });

    const tombstoneRow = await d1
      .prepare('SELECT deleted_at, body, version FROM notes WHERE id = ?')
      .bind('note-tags-1')
      .first<{ deleted_at: string | null; body: string; version: number }>();
    expect(tombstoneRow?.deleted_at).toBe('2026-12-06T12:05:00.000Z');
    expect(tombstoneRow?.body).toBe('Contenido actualizado');
    expect(tombstoneRow?.version).toBe(3);

    // 5. Explicit restore with current baseVersion (3) and newer clientUpdatedAt restores cleanly
    currentIso = '2026-12-06T12:10:00.000Z';
    const restoreRes = await service.pushMutations('user-fidelity', {
      mutations: [
        {
          mutationId: 'mut-explicit-restore',
          entityType: 'note',
          entityId: 'note-tags-1',
          op: 'upsert',
          baseVersion: 3,
          payload: { body: 'Nota restaurada explícitamente', tagSlugs: ['restaurada'] },
          clientUpdatedAt: '2026-12-06T12:10:00.000Z',
        },
      ],
    });
    expect(restoreRes.results[0]).toMatchObject({
      status: 'applied',
      serverVersion: 4,
      syncSeq: 4,
    });

    const restoredRow = await d1
      .prepare('SELECT deleted_at, body, version FROM notes WHERE id = ?')
      .bind('note-tags-1')
      .first<{ deleted_at: string | null; body: string; version: number }>();
    expect(restoredRow).toEqual({
      deleted_at: null,
      body: 'Nota restaurada explícitamente',
      version: 4,
    });
  });

  it('never drops co-sequenced entities across /v1/sync/pull page boundaries (trim-back and full-boundary top-up)', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-ties', 'ties@cedar.local');

    const nowIso = '2026-12-07T12:00:00.000Z';
    // Seed: seq=1 (note-1), seq=2 (task-1 + 4 subtasks sharing seq=2), seq=3 (note-2)
    await d1.batch([
      d1
        .prepare(
          `INSERT INTO notes (id, user_id, title, body, capture_type, ai_enabled, ai_status, pinned, archived, version, sync_seq, created_at, updated_at, deleted_at)
           VALUES ('note-1', 'user-ties', 'N1', 'B1', 'text', 0, 'none', 0, 0, 1, 1, ?, ?, NULL)`,
        )
        .bind(nowIso, nowIso),
      d1
        .prepare(
          `INSERT INTO tasks (id, user_id, title, status, priority, sort_order, version, sync_seq, created_at, updated_at, deleted_at)
           VALUES ('task-1', 'user-ties', 'T1', 'todo', 'medium', 0, 1, 2, ?, ?, NULL)`,
        )
        .bind(nowIso, nowIso),
      d1
        .prepare(
          `INSERT INTO subtasks (id, task_id, user_id, title, completed, sort_order, version, sync_seq, created_at, updated_at, deleted_at)
           VALUES
             ('sub-1', 'task-1', 'user-ties', 'S1', 0, 0, 1, 2, ?, ?, NULL),
             ('sub-2', 'task-1', 'user-ties', 'S2', 0, 1, 1, 2, ?, ?, NULL),
             ('sub-3', 'task-1', 'user-ties', 'S3', 0, 2, 1, 2, ?, ?, NULL),
             ('sub-4', 'task-1', 'user-ties', 'S4', 0, 3, 1, 2, ?, ?, NULL)`,
        )
        .bind(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso),
      d1
        .prepare(
          `INSERT INTO notes (id, user_id, title, body, capture_type, ai_enabled, ai_status, pinned, archived, version, sync_seq, created_at, updated_at, deleted_at)
           VALUES ('note-2', 'user-ties', 'N2', 'B2', 'text', 0, 'none', 0, 0, 1, 3, ?, ?, NULL)`,
        )
        .bind(nowIso, nowIso),
    ]);

    const service = createSyncService(d1);

    // Page 1 (limit=2): would split seq=2 across boundary, so trims back to seq=1
    const page1 = await service.pullChanges('user-ties', { cursor: 0, limit: 2 });
    expect(SyncPullResponseSchema.safeParse(page1).success).toBe(true);
    expect(page1.changes.map((c) => [c.syncSeq, c.entityId])).toEqual([[1, 'note-1']]);
    expect(page1.nextCursor).toBe(1);
    expect(page1.hasMore).toBe(true);

    // Page 2 (limit=2, cursor=1): all rows start at seq=2 (5 rows total across tasks + 4 subtasks,
    // exceeding fetchLimit=3 in subtasks) -> top-up returns ALL 5 rows at seq=2 with zero drops!
    const page2 = await service.pullChanges('user-ties', { cursor: page1.nextCursor, limit: 2 });
    expect(SyncPullResponseSchema.safeParse(page2).success).toBe(true);
    expect(page2.changes.map((c) => c.entityId).sort()).toEqual([
      'sub-1',
      'sub-2',
      'sub-3',
      'sub-4',
      'task-1',
    ]);
    expect(page2.nextCursor).toBe(2);
    expect(page2.hasMore).toBe(true);

    // Page 3 (limit=2, cursor=2): finishes cleanly with note-2 and hasMore=false
    const page3 = await service.pullChanges('user-ties', { cursor: page2.nextCursor, limit: 2 });
    expect(page3.changes.map((c) => [c.syncSeq, c.entityId])).toEqual([[3, 'note-2']]);
    expect(page3.nextCursor).toBe(3);
    expect(page3.hasMore).toBe(false);
  });

  it('handles concurrent push PK races on sync_mutations_log atomically without 500s or double writes', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-race', 'race@cedar.local');

    const service = createSyncService(d1, {
      now: () => new Date('2026-12-07T12:00:00.000Z'),
    });

    // Inject a concurrent winner right before the loser's d1.batch() executes
    // (simulating two simultaneous requests both passing the initial lookupMutationLog check).
    const originalBatch = d1.batch.bind(d1);
    let injectedWinner = false;
    vi.spyOn(d1, 'batch').mockImplementation(async (statements) => {
      if (!injectedWinner) {
        injectedWinner = true;
        // Winner commits seq=1, note version=1, and sync_mutations_log entry for mut-race-1
        d1.sqlite
          .prepare(
            `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
             VALUES ('user-race', 1, '2026-12-07T12:00:00.000Z')`,
          )
          .run();
        d1.sqlite
          .prepare(
            `INSERT INTO notes (id, user_id, title, body, capture_type, ai_enabled, ai_status, pinned, archived, version, sync_seq, created_at, updated_at, deleted_at)
             VALUES ('note-race', 'user-race', 'Winner', 'Winner body', 'text', 0, 'none', 0, 0, 1, 1, '2026-12-07T12:00:00.000Z', '2026-12-07T12:00:00.000Z', NULL)`,
          )
          .run();
        d1.sqlite
          .prepare(
            `INSERT INTO sync_mutations_log (user_id, mutation_id, client_id, entity_type, entity_id, op, status, result_version, sync_seq, processed_at)
             VALUES ('user-race', 'mut-race-1', 'c1', 'note', 'note-race', 'upsert', 'applied', 1, 1, '2026-12-07T12:00:00.000Z')`,
          )
          .run();
      }
      return originalBatch(statements);
    });

    const loserResp = await service.pushMutations('user-race', {
      clientId: 'c1',
      mutations: [
        {
          mutationId: 'mut-race-1',
          entityType: 'note',
          entityId: 'note-race',
          op: 'upsert',
          payload: { title: 'Loser', body: 'Should roll back' },
          clientUpdatedAt: '2026-12-07T12:00:00.000Z',
        },
      ],
    });

    expect(SyncPushResponseSchema.safeParse(loserResp).success).toBe(true);
    expect(loserResp.serverSeq).toBe(1);
    expect(loserResp.results).toEqual([
      {
        mutationId: 'mut-race-1',
        entityType: 'note',
        entityId: 'note-race',
        status: 'duplicate',
        serverVersion: 1,
        syncSeq: 1,
      },
    ]);

    // Cursor stayed at 1 (rolled back!) and Winner note is untouched
    const cursorRow = await d1
      .prepare('SELECT current_seq FROM user_sync_cursors WHERE user_id = ?')
      .bind('user-race')
      .first<{ current_seq: number }>();
    expect(Number(cursorRow?.current_seq)).toBe(1);

    const noteRow = await d1
      .prepare('SELECT title, body, version FROM notes WHERE id = ?')
      .bind('note-race')
      .first<{ title: string; body: string; version: number }>();
    expect(noteRow).toEqual({ title: 'Winner', body: 'Winner body', version: 1 });
  });

  it('protects tombstones across task, subtask, calendar_event, and in_mind, strips server-managed calendar fields, and validates endAt > startAt', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-tomb', 'tomb@cedar.local');

    let currentIso = '2026-12-07T12:00:00.000Z';
    const service = createSyncService(d1, { now: () => new Date(currentIso) });

    // 1. Create task, subtask, calendar_event (with tampered server fields), and in_mind
    const createResp = await service.pushMutations('user-tomb', {
      mutations: [
        {
          mutationId: 'm-t-1',
          entityType: 'task',
          entityId: 't-1',
          op: 'upsert',
          payload: { title: 'Task 1' },
          clientUpdatedAt: '2026-12-07T12:00:00.000Z',
        },
        {
          mutationId: 'm-s-1',
          entityType: 'subtask',
          entityId: 's-1',
          op: 'upsert',
          payload: { taskId: 't-1', title: 'Sub 1' },
          clientUpdatedAt: '2026-12-07T12:00:00.000Z',
        },
        {
          mutationId: 'm-e-1',
          entityType: 'calendar_event',
          entityId: 'e-1',
          op: 'upsert',
          payload: {
            title: 'Event 1',
            startAt: '2026-12-08T10:00:00.000Z',
            endAt: '2026-12-08T11:00:00.000Z',
            providerId: 'google',
            externalCalendarId: 'spoofed-cal',
            externalEventId: 'spoofed-evt',
            externalEtag: '"spoofed-etag"',
            syncStatus: 'synced',
          },
          clientUpdatedAt: '2026-12-07T12:00:00.000Z',
        },
        {
          mutationId: 'm-i-1',
          entityType: 'in_mind',
          entityId: 'i-1',
          op: 'upsert',
          payload: { title: 'Mind 1' },
          clientUpdatedAt: '2026-12-07T12:00:00.000Z',
        },
      ],
    });
    expect(createResp.results.every((r) => r.status === 'applied')).toBe(true);

    // Server-managed Google Calendar columns MUST be stripped on create
    const createdEvent = await d1
      .prepare(
        `SELECT sync_status, provider_id, external_calendar_id, external_event_id, external_etag
         FROM calendar_events WHERE id = 'e-1'`,
      )
      .first<{
        sync_status: string;
        provider_id: string | null;
        external_calendar_id: string | null;
        external_event_id: string | null;
        external_etag: string | null;
      }>();
    expect(createdEvent).toEqual({
      sync_status: 'local_only',
      provider_id: null,
      external_calendar_id: null,
      external_event_id: null,
      external_etag: null,
    });

    // Simulate server setting Google sync metadata, then verify client update cannot overwrite it
    await d1
      .prepare(
        `UPDATE calendar_events
         SET sync_status = 'synced', provider_id = 'google', external_calendar_id = 'primary',
             external_event_id = 'g-real-1', external_etag = '"etag-real"'
         WHERE id = 'e-1'`,
      )
      .run();

    const updateEvtResp = await service.pushMutations('user-tomb', {
      mutations: [
        {
          mutationId: 'm-e-tamper',
          entityType: 'calendar_event',
          entityId: 'e-1',
          op: 'upsert',
          baseVersion: 1,
          payload: {
            title: 'Event 1 renamed',
            providerId: null,
            externalCalendarId: 'evil-cal',
            externalEventId: 'evil-evt',
            externalEtag: '"evil-etag"',
            syncStatus: 'local_only',
          },
          clientUpdatedAt: '2026-12-07T12:01:00.000Z',
        },
        {
          mutationId: 'm-e-bad-create',
          entityType: 'calendar_event',
          entityId: 'e-bad-1',
          op: 'upsert',
          payload: {
            title: 'Invalid range',
            startAt: '2026-12-08T12:00:00.000Z',
            endAt: '2026-12-08T12:00:00.000Z',
          },
          clientUpdatedAt: '2026-12-07T12:01:00.000Z',
        },
        {
          mutationId: 'm-e-bad-update',
          entityType: 'calendar_event',
          entityId: 'e-1',
          op: 'upsert',
          payload: {
            endAt: '2026-12-08T09:00:00.000Z',
          },
          clientUpdatedAt: '2026-12-07T12:01:00.000Z',
        },
      ],
    });
    expect(updateEvtResp.results[0]?.status).toBe('applied');
    expect(updateEvtResp.results[1]).toMatchObject({
      status: 'rejected',
      errorCode: 'VALIDATION_ERROR',
    });
    expect(updateEvtResp.results[2]).toMatchObject({
      status: 'rejected',
      errorCode: 'VALIDATION_ERROR',
    });

    const afterTamperEvent = await d1
      .prepare(
        `SELECT title, sync_status, provider_id, external_calendar_id, external_event_id, external_etag
         FROM calendar_events WHERE id = 'e-1'`,
      )
      .first<{
        title: string;
        sync_status: string;
        provider_id: string | null;
        external_calendar_id: string | null;
        external_event_id: string | null;
        external_etag: string | null;
      }>();
    expect(afterTamperEvent).toEqual({
      title: 'Event 1 renamed',
      sync_status: 'synced',
      provider_id: 'google',
      external_calendar_id: 'primary',
      external_event_id: 'g-real-1',
      external_etag: '"etag-real"',
    });

    // 2. Soft-delete all 4 entity types at 12:05
    currentIso = '2026-12-07T12:05:00.000Z';
    const delResp = await service.pushMutations('user-tomb', {
      mutations: [
        {
          mutationId: 'm-del-t',
          entityType: 'task',
          entityId: 't-1',
          op: 'delete',
          clientUpdatedAt: currentIso,
        },
        {
          mutationId: 'm-del-s',
          entityType: 'subtask',
          entityId: 's-1',
          op: 'delete',
          clientUpdatedAt: currentIso,
        },
        {
          mutationId: 'm-del-e',
          entityType: 'calendar_event',
          entityId: 'e-1',
          op: 'delete',
          clientUpdatedAt: currentIso,
        },
        {
          mutationId: 'm-del-i',
          entityType: 'in_mind',
          entityId: 'i-1',
          op: 'delete',
          clientUpdatedAt: currentIso,
        },
      ],
    });
    expect(delResp.results.every((r) => r.status === 'applied')).toBe(true);

    // 3. Stale upserts (both stale baseVersion and older clientUpdatedAt) MUST NOT resurrect any of the 4!
    currentIso = '2026-12-07T12:06:00.000Z';
    const staleResp = await service.pushMutations('user-tomb', {
      mutations: [
        {
          mutationId: 'm-stale-t',
          entityType: 'task',
          entityId: 't-1',
          op: 'upsert',
          baseVersion: 1,
          payload: { title: 'Zombie Task' },
          clientUpdatedAt: '2026-12-07T12:06:00.000Z',
        },
        {
          mutationId: 'm-stale-s',
          entityType: 'subtask',
          entityId: 's-1',
          op: 'upsert',
          payload: { title: 'Zombie Subtask' },
          clientUpdatedAt: '2026-12-07T12:04:00.000Z',
        },
        {
          mutationId: 'm-stale-e',
          entityType: 'calendar_event',
          entityId: 'e-1',
          op: 'upsert',
          baseVersion: 2,
          payload: { title: 'Zombie Event' },
          clientUpdatedAt: '2026-12-07T12:06:00.000Z',
        },
        {
          mutationId: 'm-stale-i',
          entityType: 'in_mind',
          entityId: 'i-1',
          op: 'upsert',
          payload: { title: 'Zombie InMind' },
          clientUpdatedAt: '2026-12-07T12:04:00.000Z',
        },
      ],
    });
    expect(staleResp.results.map((r) => r.status)).toEqual([
      'conflict_resolved',
      'conflict_resolved',
      'conflict_resolved',
      'conflict_resolved',
    ]);

    const taskAfter = await d1
      .prepare('SELECT deleted_at, title FROM tasks WHERE id = ?')
      .bind('t-1')
      .first<{ deleted_at: string | null; title: string }>();
    const subtaskAfter = await d1
      .prepare('SELECT deleted_at, title FROM subtasks WHERE id = ?')
      .bind('s-1')
      .first<{ deleted_at: string | null; title: string }>();
    const eventAfter = await d1
      .prepare('SELECT deleted_at, title FROM calendar_events WHERE id = ?')
      .bind('e-1')
      .first<{ deleted_at: string | null; title: string }>();
    const inMindAfter = await d1
      .prepare('SELECT deleted_at, title FROM in_mind_items WHERE id = ?')
      .bind('i-1')
      .first<{ deleted_at: string | null; title: string }>();

    expect(taskAfter?.deleted_at).toBe('2026-12-07T12:05:00.000Z');
    expect(taskAfter?.title).toBe('Task 1');
    expect(subtaskAfter?.deleted_at).toBe('2026-12-07T12:05:00.000Z');
    expect(subtaskAfter?.title).toBe('Sub 1');
    expect(eventAfter?.deleted_at).toBe('2026-12-07T12:05:00.000Z');
    expect(eventAfter?.title).toBe('Event 1 renamed');
    expect(inMindAfter?.deleted_at).toBe('2026-12-07T12:05:00.000Z');
    expect(inMindAfter?.title).toBe('Mind 1');
  });

  it('propagates session expiresAt to UserHubDO (stripping spoofed headers) and auto-closes expired sockets on message, sync hint, and alarm', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-exp', 'exp@cedar.local');

    // 1. /v1/sync/ws overwrites client-spoofed header with context sessionExpiresAt
    const mockHub = createMockUserHubBinding();
    const realExpiresAt = new Date(Date.now() + 600_000).toISOString();
    const app = createMountedSyncApp('user-exp', realExpiresAt);
    const env = {
      DB: d1,
      USER_HUB: mockHub.binding,
      APP_ENV: 'production',
      WEB_URL: 'https://app.cedar.local',
    } as unknown as AppEnv;

    const wsRes = await app.fetch(
      new Request('https://api.cedar.local/v1/sync/ws?clientId=tab-exp', {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://app.cedar.local',
          [HUB_SESSION_EXPIRES_AT_HEADER]: '2099-01-01T00:00:00.000Z',
        },
      }),
      env,
    );
    expect(wsRes.status).toBe(200);
    const forwardedReq = mockHub.fetch.mock.calls[0]?.[0] as Request;
    expect(forwardedReq.headers.get(HUB_SESSION_EXPIRES_AT_HEADER)).toBe(realExpiresAt);

    // 2. UserHubDO.fetch stores expiresAt in attachment and rejects already-expired upgrades with 401
    const harness = createMockUserHubDO();
    openSqlites.push(harness.sqlite);
    await harness.ready;

    const expiredUpgrade = await harness.hub.fetch(
      new Request('https://api.cedar.local/ws', {
        headers: {
          Upgrade: 'websocket',
          [HUB_SESSION_EXPIRES_AT_HEADER]: new Date(Date.now() - 10_000).toISOString(),
        },
      }),
    );
    expect(expiredUpgrade.status).toBe(401);

    const originalWebSocketPair = (globalThis as Record<string, unknown>).WebSocketPair;
    const originalResponse = globalThis.Response;
    class MockWebSocketPair {
      0: MockHubWebSocket;
      1: MockHubWebSocket;
      constructor() {
        this[0] = createMockHubSocket(false);
        this[1] = createMockHubSocket(false);
      }
    }
    class MockUpgradeResponse {
      readonly status: number;
      readonly webSocket: unknown;
      constructor(_body: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
        this.status = init?.status ?? 200;
        this.webSocket = init?.webSocket;
      }
    }

    (globalThis as Record<string, unknown>).WebSocketPair = MockWebSocketPair;
    (globalThis as Record<string, unknown>).Response = MockUpgradeResponse;
    try {
      const validUpgrade = await harness.hub.fetch(
        new Request('https://api.cedar.local/ws?clientId=tab-exp', {
          headers: {
            Upgrade: 'websocket',
            [HUB_SESSION_EXPIRES_AT_HEADER]: realExpiresAt,
          },
        }),
      );
      expect(validUpgrade.status).toBe(101);
      expect(harness.sockets[0]?.attachment).toMatchObject({
        clientId: 'tab-exp',
        expiresAt: realExpiresAt,
      });
    } finally {
      (globalThis as Record<string, unknown>).WebSocketPair = originalWebSocketPair;
      (globalThis as Record<string, unknown>).Response = originalResponse;
    }

    // 3. Auto-close expired sockets during webSocketMessage, notifySyncHint, and alarm
    const pastIso = new Date(Date.now() - 1_000).toISOString();
    const futureIso = new Date(Date.now() + 60_000).toISOString();

    const expiredMsgSocket = createMockHubSocket(false);
    expiredMsgSocket.serializeAttachment({
      connectedAt: pastIso,
      clientId: 'c-msg',
      expiresAt: pastIso,
    });
    await harness.hub.webSocketMessage(expiredMsgSocket as unknown as WebSocket, 'ping');
    expect(expiredMsgSocket.closedWith).toEqual({ code: 4401, reason: 'Session expired' });
    expect(expiredMsgSocket.sent).toHaveLength(0);

    const expiredHintSocket = createMockHubSocket(false);
    expiredHintSocket.serializeAttachment({
      connectedAt: pastIso,
      clientId: 'c-hint',
      expiresAt: pastIso,
    });
    const liveHintSocket = createMockHubSocket(false);
    liveHintSocket.serializeAttachment({
      connectedAt: pastIso,
      clientId: 'c-live',
      expiresAt: futureIso,
    });
    harness.sockets.length = 0;
    harness.sockets.push(expiredHintSocket, liveHintSocket);

    const hintDelivery = await harness.hub.notifySyncHint(9, 'note');
    expect(hintDelivery).toEqual({ delivered: 1, seq: 9 });
    expect(expiredHintSocket.closedWith).toEqual({ code: 4401, reason: 'Session expired' });
    expect(expiredHintSocket.sent).toHaveLength(0);
    expect(liveHintSocket.closedWith).toBeNull();
    expect(liveHintSocket.sent).toHaveLength(1);

    const expiredAlarmSocket = createMockHubSocket(false);
    expiredAlarmSocket.serializeAttachment({
      connectedAt: pastIso,
      clientId: 'c-alarm',
      expiresAt: pastIso,
    });
    harness.sockets.length = 0;
    harness.sockets.push(expiredAlarmSocket, liveHintSocket);

    await harness.hub.alarm();
    expect(expiredAlarmSocket.closedWith).toEqual({ code: 4401, reason: 'Session expired' });
    expect(liveHintSocket.closedWith).toBeNull();
  });

  it('reclaims storage quota, soft-deletes attachments, and schedules R2 deletion via waitUntil on sync note delete', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-r2', 'r2sync@cedar.local', 'R2 Sync');

    const nowIso = '2026-12-08T10:00:00.000Z';
    const periodYm = currentUtcPeriodYm(new Date(nowIso));

    await d1
      .prepare(
        `INSERT INTO notes (id, user_id, title, body, version, sync_seq, created_at, updated_at)
         VALUES ('note-r2', 'user-r2', 'Con adjuntos', 'Texto', 1, 1, ?, ?)`,
      )
      .bind(nowIso, nowIso)
      .run();

    await d1
      .prepare(
        `INSERT INTO credit_balances (
           user_id, period_ym, monthly_allowance, monthly_used, topup_balance, storage_bytes_used, updated_at
         ) VALUES ('user-r2', ?, 100, 0, 0, 10000, ?)`,
      )
      .bind(periodYm, nowIso)
      .run();

    // Seed uploaded (4000B), processed (3000B), and pending (5000B — must NOT decrement storage_bytes_used)
    await d1
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key, upload_status, created_at, updated_at
         ) VALUES
         ('att-u', 'note-r2', 'user-r2', 'image', 'image/png', 'a.png', 4000, 'users/user-r2/notes/note-r2/a.png', 'uploaded', ?, ?),
         ('att-p', 'note-r2', 'user-r2', 'pdf', 'application/pdf', 'b.pdf', 3000, 'users/user-r2/notes/note-r2/b.pdf', 'processed', ?, ?),
         ('att-pend', 'note-r2', 'user-r2', 'audio', 'audio/webm', 'c.webm', 5000, 'users/user-r2/notes/note-r2/c.webm', 'pending', ?, ?)`,
      )
      .bind(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso)
      .run();

    const deletedKeyBatches: string[][] = [];
    const mediaBucket = {
      delete: vi.fn(async (keys: string | string[]) => {
        deletedKeyBatches.push(Array.isArray(keys) ? keys : [keys]);
      }),
    } as unknown as R2Bucket;

    const app = createMountedSyncApp('user-r2');
    const hub = createMockUserHubBinding();
    const waitUntilPromises: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;
    const env = {
      DB: d1,
      MEDIA_BUCKET: mediaBucket,
      USER_HUB: hub.binding,
    } as unknown as AppEnv;

    const delRes = await app.fetch(
      new Request('http://localhost/v1/sync/push', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mutations: [
            {
              mutationId: 'mut-del-r2-note',
              entityType: 'note',
              entityId: 'note-r2',
              op: 'delete',
              clientUpdatedAt: nowIso,
            },
          ],
        }),
      }),
      env,
      ctx,
    );
    expect(delRes.status).toBe(200);
    const delPayload = SyncPushResponseSchema.parse(await delRes.json());
    expect(delPayload.results[0]?.status).toBe('applied');

    await Promise.all(waitUntilPromises);

    // Storage reclaimed strictly by uploaded + processed (4000 + 3000 = 7000 -> 10000 - 7000 = 3000)
    const balanceRow = await d1
      .prepare('SELECT storage_bytes_used FROM credit_balances WHERE user_id = ? AND period_ym = ?')
      .bind('user-r2', periodYm)
      .first<{ storage_bytes_used: number }>();
    expect(balanceRow?.storage_bytes_used).toBe(3000);

    // All 3 attachments soft-deleted in D1
    const activeCount = await d1
      .prepare(
        'SELECT COUNT(*) AS cnt FROM note_attachments WHERE note_id = ? AND deleted_at IS NULL',
      )
      .bind('note-r2')
      .first<{ cnt: number }>();
    expect(activeCount?.cnt).toBe(0);

    // All 3 R2 keys scheduled for deletion via waitUntil
    expect(deletedKeyBatches).toHaveLength(1);
    expect(deletedKeyBatches[0]?.sort()).toEqual([
      'users/user-r2/notes/note-r2/a.png',
      'users/user-r2/notes/note-r2/b.pdf',
      'users/user-r2/notes/note-r2/c.webm',
    ]);

    // Duplicate retry of the same mutationId must NOT re-delete R2 or double-decrement quota
    deletedKeyBatches.length = 0;
    const dupRes = await app.fetch(
      new Request('http://localhost/v1/sync/push', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mutations: [
            {
              mutationId: 'mut-del-r2-note',
              entityType: 'note',
              entityId: 'note-r2',
              op: 'delete',
              clientUpdatedAt: nowIso,
            },
          ],
        }),
      }),
      env,
      ctx,
    );
    expect(dupRes.status).toBe(200);
    expect(deletedKeyBatches).toHaveLength(0);
    const balanceAfterDup = await d1
      .prepare('SELECT storage_bytes_used FROM credit_balances WHERE user_id = ? AND period_ym = ?')
      .bind('user-r2', periodYm)
      .first<{ storage_bytes_used: number }>();
    expect(balanceAfterDup?.storage_bytes_used).toBe(3000);

    // Clamping >= 0 and safe error handling when R2 delete rejects
    await d1
      .prepare(
        `INSERT INTO notes (id, user_id, title, body, version, sync_seq, created_at, updated_at)
         VALUES ('note-r2-clamp', 'user-r2', 'Clamp', 'Body', 1, 2, ?, ?)`,
      )
      .bind(nowIso, nowIso)
      .run();
    await d1
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key, upload_status, created_at, updated_at
         ) VALUES ('att-big', 'note-r2-clamp', 'user-r2', 'pdf', 'application/pdf', 'big.pdf', 99999, 'users/user-r2/notes/note-r2-clamp/big.pdf', 'uploaded', ?, ?)`,
      )
      .bind(nowIso, nowIso)
      .run();

    const failingBucket = {
      delete: vi.fn(async () => {
        throw new Error('R2 temporary outage');
      }),
    } as unknown as R2Bucket;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const clampService = createSyncService(d1, {
      mediaBucket: failingBucket,
      now: () => new Date(nowIso),
    });
    const clampResp = await clampService.pushMutations('user-r2', {
      mutations: [
        {
          mutationId: 'mut-del-r2-clamp',
          entityType: 'note',
          entityId: 'note-r2-clamp',
          op: 'delete',
          clientUpdatedAt: nowIso,
        },
      ],
    });
    errorSpy.mockRestore();
    expect(clampResp.results[0]?.status).toBe('applied');
    const clampedBalance = await d1
      .prepare('SELECT storage_bytes_used FROM credit_balances WHERE user_id = ? AND period_ym = ?')
      .bind('user-r2', periodYm)
      .first<{ storage_bytes_used: number }>();
    expect(clampedBalance?.storage_bytes_used).toBe(0);
  });

  it('signals deleted: true and deletedAt on tombstone conflict_resolved results across all entity types', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-tomb-signal', 'tombsignal@cedar.local');

    let currentIso = '2026-12-08T10:00:00.000Z';
    const service = createSyncService(d1, { now: () => new Date(currentIso) });

    await service.pushMutations('user-tomb-signal', {
      mutations: [
        {
          mutationId: 'm-c-n',
          entityType: 'note',
          entityId: 'n-sig',
          op: 'upsert',
          payload: { title: 'Note', body: 'Initial' },
          clientUpdatedAt: currentIso,
        },
        {
          mutationId: 'm-c-t',
          entityType: 'task',
          entityId: 't-sig',
          op: 'upsert',
          payload: { title: 'Task' },
          clientUpdatedAt: currentIso,
        },
        {
          mutationId: 'm-c-s',
          entityType: 'subtask',
          entityId: 's-sig',
          op: 'upsert',
          payload: { taskId: 't-sig', title: 'Sub' },
          clientUpdatedAt: currentIso,
        },
        {
          mutationId: 'm-c-e',
          entityType: 'calendar_event',
          entityId: 'e-sig',
          op: 'upsert',
          payload: {
            title: 'Event',
            startAt: '2026-12-09T10:00:00.000Z',
            endAt: '2026-12-09T11:00:00.000Z',
          },
          clientUpdatedAt: currentIso,
        },
        {
          mutationId: 'm-c-i',
          entityType: 'in_mind',
          entityId: 'i-sig',
          op: 'upsert',
          payload: { title: 'Idea' },
          clientUpdatedAt: currentIso,
        },
      ],
    });

    const deletedIso = '2026-12-08T10:05:00.000Z';
    currentIso = deletedIso;
    await service.pushMutations('user-tomb-signal', {
      mutations: [
        {
          mutationId: 'm-d-n',
          entityType: 'note',
          entityId: 'n-sig',
          op: 'delete',
          clientUpdatedAt: deletedIso,
        },
        {
          mutationId: 'm-d-t',
          entityType: 'task',
          entityId: 't-sig',
          op: 'delete',
          clientUpdatedAt: deletedIso,
        },
        {
          mutationId: 'm-d-e',
          entityType: 'calendar_event',
          entityId: 'e-sig',
          op: 'delete',
          clientUpdatedAt: deletedIso,
        },
        {
          mutationId: 'm-d-i',
          entityType: 'in_mind',
          entityId: 'i-sig',
          op: 'delete',
          clientUpdatedAt: deletedIso,
        },
      ],
    });

    const staleResp = await service.pushMutations('user-tomb-signal', {
      mutations: [
        {
          mutationId: 'm-z-n',
          entityType: 'note',
          entityId: 'n-sig',
          op: 'upsert',
          baseVersion: 1,
          payload: { body: 'Stale edit' },
          clientUpdatedAt: '2026-12-08T10:02:00.000Z',
        },
        {
          mutationId: 'm-z-t',
          entityType: 'task',
          entityId: 't-sig',
          op: 'upsert',
          baseVersion: 1,
          payload: { title: 'Stale task' },
          clientUpdatedAt: '2026-12-08T10:02:00.000Z',
        },
        {
          mutationId: 'm-z-s',
          entityType: 'subtask',
          entityId: 's-sig',
          op: 'upsert',
          baseVersion: 1,
          payload: { title: 'Stale sub' },
          clientUpdatedAt: '2026-12-08T10:02:00.000Z',
        },
        {
          mutationId: 'm-z-e',
          entityType: 'calendar_event',
          entityId: 'e-sig',
          op: 'upsert',
          baseVersion: 1,
          payload: { title: 'Stale event' },
          clientUpdatedAt: '2026-12-08T10:02:00.000Z',
        },
        {
          mutationId: 'm-z-i',
          entityType: 'in_mind',
          entityId: 'i-sig',
          op: 'upsert',
          baseVersion: 1,
          payload: { title: 'Stale idea' },
          clientUpdatedAt: '2026-12-08T10:02:00.000Z',
        },
      ],
    });

    const parsed = SyncPushResponseSchema.parse(staleResp);
    for (const item of parsed.results) {
      expect(item.status).toBe('conflict_resolved');
      expect(item.deleted).toBe(true);
      expect(item.deletedAt).toBe(deletedIso);
    }
  });

  it('maintains FTS5 parity for synced tasks, subtasks, and calendar events and cascades task soft-delete to subtasks with monotonic sync_seq', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-fts-sync', 'ftssync@cedar.local');

    const service = createSyncService(d1);
    const search = createSearchService({ d1 });

    // 1. Create task + 2 subtasks + calendar_event via sync push
    await service.pushMutations('user-fts-sync', {
      mutations: [
        {
          mutationId: 'fts-t-1',
          entityType: 'task',
          entityId: 'task-fts-1',
          op: 'upsert',
          payload: {
            title: 'Preparar arquitectura trimestral',
            description: 'Revisar presupuestos de nube',
          },
          clientUpdatedAt: '2026-12-08T10:00:00.000Z',
        },
        {
          mutationId: 'fts-s-1',
          entityType: 'subtask',
          entityId: 'sub-fts-1',
          op: 'upsert',
          payload: { taskId: 'task-fts-1', title: 'Auditar certificados TLS', sortOrder: 0 },
          clientUpdatedAt: '2026-12-08T10:00:01.000Z',
        },
        {
          mutationId: 'fts-s-2',
          entityType: 'subtask',
          entityId: 'sub-fts-2',
          op: 'upsert',
          payload: { taskId: 'task-fts-1', title: 'Validar respaldos nocturnos', sortOrder: 1 },
          clientUpdatedAt: '2026-12-08T10:00:02.000Z',
        },
        {
          mutationId: 'fts-e-1',
          entityType: 'calendar_event',
          entityId: 'evt-fts-1',
          op: 'upsert',
          payload: {
            title: 'Revisión de lanzamiento',
            location: 'Auditorio Poniente',
            startAt: '2026-12-09T15:00:00.000Z',
            endAt: '2026-12-09T16:00:00.000Z',
          },
          clientUpdatedAt: '2026-12-08T10:00:03.000Z',
        },
      ],
    });

    // Search matches task title, subtask title, and calendar event location
    const byTaskTitle = await search.search('user-fts-sync', { q: 'arquitectura', type: 'task' });
    expect(byTaskTitle.results.map((r) => r.entityId)).toEqual(['task-fts-1']);

    const bySubtaskTitle = await search.search('user-fts-sync', {
      q: 'certificados',
      type: 'task',
    });
    expect(bySubtaskTitle.results.map((r) => r.entityId)).toEqual(['task-fts-1']);

    const byEventLocation = await search.search('user-fts-sync', {
      q: 'Poniente',
      type: 'event',
    });
    expect(byEventLocation.results.map((r) => r.entityId)).toEqual(['evt-fts-1']);

    // 2. Update subtask & event -> FTS index updates cleanly
    await service.pushMutations('user-fts-sync', {
      mutations: [
        {
          mutationId: 'fts-s-1-upd',
          entityType: 'subtask',
          entityId: 'sub-fts-1',
          op: 'upsert',
          payload: { title: 'Renovar llaves criptográficas' },
          clientUpdatedAt: '2026-12-08T10:05:00.000Z',
        },
        {
          mutationId: 'fts-e-1-upd',
          entityType: 'calendar_event',
          entityId: 'evt-fts-1',
          op: 'upsert',
          payload: { location: 'Sala Cibeles' },
          clientUpdatedAt: '2026-12-08T10:05:01.000Z',
        },
      ],
    });

    expect(
      (await search.search('user-fts-sync', { q: 'certificados', type: 'task' })).results,
    ).toHaveLength(0);
    expect(
      (await search.search('user-fts-sync', { q: 'criptográficas', type: 'task' })).results.map(
        (r) => r.entityId,
      ),
    ).toEqual(['task-fts-1']);
    expect(
      (await search.search('user-fts-sync', { q: 'Poniente', type: 'event' })).results,
    ).toHaveLength(0);
    expect(
      (await search.search('user-fts-sync', { q: 'Cibeles', type: 'event' })).results.map(
        (r) => r.entityId,
      ),
    ).toEqual(['evt-fts-1']);

    // 3. Soft-delete task -> cascades to active child subtasks with distinct monotonic sync_seq & removes FTS row
    const seqBeforeDelete = await service.getCurrentSeq('user-fts-sync');
    const delTaskResp = await service.pushMutations('user-fts-sync', {
      mutations: [
        {
          mutationId: 'fts-t-1-del',
          entityType: 'task',
          entityId: 'task-fts-1',
          op: 'delete',
          clientUpdatedAt: '2026-12-08T10:10:00.000Z',
        },
        {
          mutationId: 'fts-e-1-del',
          entityType: 'calendar_event',
          entityId: 'evt-fts-1',
          op: 'delete',
          clientUpdatedAt: '2026-12-08T10:10:01.000Z',
        },
      ],
    });
    expect(delTaskResp.results.every((r) => r.status === 'applied')).toBe(true);

    // Pull deltas after seqBeforeDelete -> parent task + both cascaded subtasks + event all have unique sync_seq
    const pullAfterDelete = await service.pullChanges('user-fts-sync', { cursor: seqBeforeDelete });
    const deletedIds = pullAfterDelete.changes.map((c) => `${c.entityType}:${c.entityId}:${c.op}`);
    expect(deletedIds).toEqual([
      'task:task-fts-1:delete',
      'subtask:sub-fts-1:delete',
      'subtask:sub-fts-2:delete',
      'calendar_event:evt-fts-1:delete',
    ]);
    const deleteSeqs = pullAfterDelete.changes.map((c) => c.syncSeq);
    expect(new Set(deleteSeqs).size).toBe(4);
    expect(deleteSeqs).toEqual([...deleteSeqs].sort((a, b) => a - b));

    // FTS5 rows removed for both deleted task and deleted calendar event
    const remainingFts = await d1
      .prepare('SELECT entity_id, entity_type FROM search_fts WHERE user_id = ?')
      .bind('user-fts-sync')
      .all<{ entity_id: string; entity_type: string }>();
    expect(remainingFts.results).toHaveLength(0);
  });

  it('strips spoofed X-Cedar-Hub-Session-Id and forwards authenticated sessionId on /v1/sync/ws', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-ws-sid', 'wssid@cedar.local');
    const mockHub = createMockUserHubBinding();

    const app = new Hono<AppContextEnv>();
    app.use('*', async (c, next) => {
      c.set('requestId', 'req-ws-sid');
      c.set('userId', 'user-ws-sid');
      c.set('sessionId', 'sess-authentic-123');
      c.set('sessionExpiresAt', '2026-12-09T00:00:00.000Z');
      await next();
    });
    app.route('/v1/sync', createSyncRoutes());

    const env = {
      DB: d1,
      USER_HUB: mockHub.binding,
      APP_ENV: 'development',
      WEB_URL: 'https://app.cedar.local',
    } as unknown as AppEnv;

    const res = await app.fetch(
      new Request('https://api.cedar.local/v1/sync/ws', {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://app.cedar.local',
          'X-Cedar-Hub-Session-Id': 'spoofed-attacker-session',
        },
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(mockHub.fetch).toHaveBeenCalledTimes(1);
    const forwardedReq = mockHub.fetch.mock.calls[0]?.[0] as Request;
    expect(forwardedReq.headers.get('X-Cedar-Hub-Session-Id')).toBe('sess-authentic-123');
    expect(forwardedReq.headers.get(HUB_SESSION_EXPIRES_AT_HEADER)).toBe(
      '2026-12-09T00:00:00.000Z',
    );
  });

  it('normalizes offset ISO datetimes to UTC, schedules in_mind/calendar reminder jobs, and triggers best-effort Google push on sync push', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-sync-norm', 'syncnorm@cedar.local');

    const scheduleAlarm = vi.fn(async () => ({ scheduled: true as const, nextAlarmAtMs: null }));
    const mockHubBinding = {
      getByName: vi.fn(() => ({ scheduleAlarm })),
    } as unknown as AppEnv['USER_HUB'];

    const waitUntilPromises: Promise<unknown>[] = [];
    const fixedNow = new Date('2026-12-10T10:00:00.000Z');

    // Seed an active Google Calendar connection to verify best-effort push on synced calendar_event
    const { encryptSecretToken } = await import('../src/integrations/calendar');
    const tokenKey = 'cedar-sync-gcal-test-key-at-least-32-chars';
    const encAccess = await encryptSecretToken('sync-access-tok', tokenKey);
    const expiresLater = new Date(fixedNow.getTime() + 3_600_000).toISOString();
    await d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_calendar_id, calendar_name,
           access_token_encrypted, token_expires_at, status, created_at, updated_at
         ) VALUES (
           'conn-sync-push', 'user-sync-norm', 'google', 'primary', 'Primary',
           ?, ?, 'active', ?, ?
         )`,
      )
      .bind(encAccess, expiresLater, fixedNow.toISOString(), fixedNow.toISOString())
      .run();

    const pushedGoogleUrls: Array<{ method: string; url: string }> = [];
    const mockCalFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      pushedGoogleUrls.push({ method, url });
      if (method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      return new Response(
        JSON.stringify({
          id: 'g-sync-created-1',
          etag: '"etag-sync-1"',
          status: 'confirmed',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const service = createSyncService(d1, {
      now: () => new Date(fixedNow.getTime()),
      userHub: mockHubBinding,
      calendarEnv: {
        API_URL: 'https://api.cedar.local',
        WEB_URL: 'https://app.cedar.local',
        GOOGLE_CLIENT_ID: 'sync-google-client-id',
        GOOGLE_CLIENT_SECRET: 'sync-google-client-secret',
        TOKEN_ENCRYPTION_KEY: tokenKey,
        BETTER_AUTH_SECRET: 'sync-better-auth-secret-32-chars-min',
      },
      calendarFetch: mockCalFetch,
      waitUntil: (promise) => {
        waitUntilPromises.push(promise);
      },
    });

    // 1. Push task, calendar_event (with reminder), and in_mind with non-UTC offsets (-06:00 / +05:30)
    const pushRes = await service.pushMutations('user-sync-norm', {
      clientId: 'mobile-client',
      mutations: [
        {
          mutationId: 'norm-task-1',
          entityType: 'task',
          entityId: 'task-norm-1',
          op: 'upsert',
          payload: {
            title: 'Submit quarterly filing',
            dueAt: '2026-12-10T18:00:00-06:00',
            scheduledStartAt: '2026-12-10T10:00:00-06:00',
            scheduledEndAt: '2026-12-10T11:30:00-06:00',
          },
          clientUpdatedAt: '2026-12-10T10:00:00.000Z',
        },
        {
          mutationId: 'norm-evt-1',
          entityType: 'calendar_event',
          entityId: 'evt-norm-1',
          op: 'upsert',
          payload: {
            title: 'Board presentation',
            startAt: '2026-12-10T09:00:00-06:00', // 15:00:00.000Z
            endAt: '2026-12-10T10:00:00-06:00', // 16:00:00.000Z
            reminderMinutesBefore: 20, // 14:40:00.000Z
          },
          clientUpdatedAt: '2026-12-10T10:00:01.000Z',
        },
        {
          mutationId: 'norm-im-1',
          entityType: 'in_mind',
          entityId: 'im-norm-1',
          op: 'upsert',
          payload: {
            title: 'Renew passport',
            context: 'Check appointment slots',
            status: 'active',
            nextNudgeAt: '2026-12-13T14:30:00+05:30', // 09:00:00.000Z
          },
          clientUpdatedAt: '2026-12-10T10:00:02.000Z',
        },
      ],
    });
    expect(pushRes.results.every((r) => r.status === 'applied')).toBe(true);
    await Promise.all(waitUntilPromises);

    // Verify all timestamps were normalized to canonical UTC ISO strings in D1
    const taskRow = await d1
      .prepare('SELECT due_at, scheduled_start_at, scheduled_end_at FROM tasks WHERE id = ?')
      .bind('task-norm-1')
      .first<{ due_at: string; scheduled_start_at: string; scheduled_end_at: string }>();
    expect(taskRow).toEqual({
      due_at: '2026-12-11T00:00:00.000Z',
      scheduled_start_at: '2026-12-10T16:00:00.000Z',
      scheduled_end_at: '2026-12-10T17:30:00.000Z',
    });

    const evtRow = await d1
      .prepare(
        'SELECT start_at, end_at, external_event_id, sync_status FROM calendar_events WHERE id = ?',
      )
      .bind('evt-norm-1')
      .first<{
        start_at: string;
        end_at: string;
        external_event_id: string | null;
        sync_status: string;
      }>();
    expect(evtRow).toEqual({
      start_at: '2026-12-10T15:00:00.000Z',
      end_at: '2026-12-10T16:00:00.000Z',
      external_event_id: 'g-sync-created-1',
      sync_status: 'synced',
    });
    expect(pushedGoogleUrls.some((c) => c.method === 'POST' && c.url.includes('/events'))).toBe(
      true,
    );

    const imRow = await d1
      .prepare('SELECT next_nudge_at FROM in_mind_items WHERE id = ?')
      .bind('im-norm-1')
      .first<{ next_nudge_at: string }>();
    expect(imRow?.next_nudge_at).toBe('2026-12-13T09:00:00.000Z');

    // Both notification_jobs rows were created atomically and UserHubDO alarms scheduled
    const pendingJobs = await d1
      .prepare(
        `SELECT kind, entity_type, entity_id, scheduled_for_utc, status
         FROM notification_jobs
         WHERE user_id = 'user-sync-norm' AND status = 'pending'
         ORDER BY kind ASC`,
      )
      .all<{
        kind: string;
        entity_type: string;
        entity_id: string;
        scheduled_for_utc: string;
        status: string;
      }>();
    expect(pendingJobs.results).toEqual([
      {
        kind: 'exact',
        entity_type: 'calendar_event',
        entity_id: 'evt-norm-1',
        scheduled_for_utc: '2026-12-10T14:40:00.000Z',
        status: 'pending',
      },
      {
        kind: 'in_mind_nudge',
        entity_type: 'in_mind',
        entity_id: 'im-norm-1',
        scheduled_for_utc: '2026-12-13T09:00:00.000Z',
        status: 'pending',
      },
    ]);
    expect(scheduleAlarm).toHaveBeenCalledTimes(2);

    // 2. Completing in_mind and deleting calendar_event cancel their pending jobs and push delete to Google
    waitUntilPromises.length = 0;
    const cancelRes = await service.pushMutations('user-sync-norm', {
      clientId: 'mobile-client',
      mutations: [
        {
          mutationId: 'norm-im-done',
          entityType: 'in_mind',
          entityId: 'im-norm-1',
          op: 'upsert',
          payload: { status: 'done' },
          clientUpdatedAt: '2026-12-10T10:05:00.000Z',
        },
        {
          mutationId: 'norm-evt-del',
          entityType: 'calendar_event',
          entityId: 'evt-norm-1',
          op: 'delete',
          clientUpdatedAt: '2026-12-10T10:05:01.000Z',
        },
      ],
    });
    expect(cancelRes.results.every((r) => r.status === 'applied')).toBe(true);
    await Promise.all(waitUntilPromises);

    const remainingPending = await d1
      .prepare(
        `SELECT COUNT(*) AS count FROM notification_jobs WHERE user_id = 'user-sync-norm' AND status = 'pending'`,
      )
      .first<{ count: number }>();
    expect(Number(remainingPending?.count ?? 0)).toBe(0);
    expect(
      pushedGoogleUrls.some((c) => c.method === 'DELETE' && c.url.includes('g-sync-created-1')),
    ).toBe(true);
  });
});
