import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppEnv } from '../src/env';
import { HUB_SESSION_EXPIRES_AT_HEADER } from '../src/lib/sync-hint';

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

import {
  ALARM_ERROR_RETRY_DELAY_MS,
  ALARM_MAX_CONSECUTIVE_RETRIES,
  ALARM_PRUNE_RETENTION_MS,
  HUB_SESSION_ID_HEADER,
  UserHubDO,
} from '../src/do/user-hub';

interface MockHubWebSocket {
  sent: string[];
  closedWith: { code: number; reason: string } | null;
  tags: string[];
  attachment: unknown;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(attachment: unknown): void;
  deserializeAttachment(): unknown;
}

function createMockHubSocket(): MockHubWebSocket {
  const socket: MockHubWebSocket = {
    sent: [],
    closedWith: null,
    tags: [],
    attachment: null,
    send(data: string | ArrayBuffer) {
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

interface MockDoHarness {
  hub: UserHubDO;
  sqlite: DatabaseSync;
  sockets: MockHubWebSocket[];
  setAlarm: ReturnType<typeof vi.fn>;
  deleteAlarm: ReturnType<typeof vi.fn>;
  ready: Promise<void>;
}

function createMockUserHubDO(envOverrides: Partial<AppEnv> = {}): MockDoHarness {
  const sqlite = new DatabaseSync(':memory:');
  const sockets: MockHubWebSocket[] = [];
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
    acceptWebSocket(ws: WebSocket, tags?: string[]) {
      const mockSocket = ws as unknown as MockHubWebSocket;
      mockSocket.tags = tags ? [...tags] : [];
      sockets.push(mockSocket);
    },
    getWebSockets(tag?: string) {
      if (!tag) {
        return sockets as unknown as WebSocket[];
      }
      return sockets.filter((socket) => socket.tags.includes(tag)) as unknown as WebSocket[];
    },
    getTags(ws: WebSocket) {
      const mockSocket = ws as unknown as MockHubWebSocket;
      return [...mockSocket.tags];
    },
  } as unknown as DurableObjectState;

  const hub = new UserHubDO(ctx, envOverrides as AppEnv);

  return {
    hub,
    sqlite,
    sockets,
    setAlarm,
    deleteAlarm,
    ready: Promise.all(pendingInit).then(() => undefined),
  };
}

function withMockWebSocketUpgrade<T>(fn: () => Promise<T>): Promise<T> {
  const originalWebSocketPair = (globalThis as Record<string, unknown>).WebSocketPair;
  const originalResponse = globalThis.Response;

  class MockWebSocketPair {
    0: MockHubWebSocket;
    1: MockHubWebSocket;
    constructor() {
      this[0] = createMockHubSocket();
      this[1] = createMockHubSocket();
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

  return fn().finally(() => {
    (globalThis as Record<string, unknown>).WebSocketPair = originalWebSocketPair;
    (globalThis as Record<string, unknown>).Response = originalResponse;
  });
}

describe('UserHubDO GDPR purge, session-scoped WS revocation, alarm pruning, and bounded error retry', () => {
  const openSqlites: DatabaseSync[] = [];
  const openDbs: TestD1Database[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (openSqlites.length > 0) {
      openSqlites.pop()?.close();
    }
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('tracks X-Cedar-Hub-Session-Id on WS upgrade and supports session-scoped and other-session teardown', async () => {
    const harness = createMockUserHubDO();
    openSqlites.push(harness.sqlite);
    await harness.ready;

    const futureIso = new Date(Date.now() + 600_000).toISOString();

    await withMockWebSocketUpgrade(async () => {
      const res1 = await harness.hub.fetch(
        new Request('https://api.cedar.local/ws?clientId=tab-a1', {
          headers: {
            Upgrade: 'websocket',
            'X-Cedar-Hub-Session-Id': 'sess-device-a',
            [HUB_SESSION_EXPIRES_AT_HEADER]: futureIso,
          },
        }),
      );
      expect(res1.status).toBe(101);

      const res2 = await harness.hub.fetch(
        new Request('https://api.cedar.local/ws?clientId=tab-a2', {
          headers: {
            Upgrade: 'websocket',
            [HUB_SESSION_ID_HEADER]: 'sess-device-a',
            [HUB_SESSION_EXPIRES_AT_HEADER]: futureIso,
          },
        }),
      );
      expect(res2.status).toBe(101);

      const res3 = await harness.hub.fetch(
        new Request('https://api.cedar.local/ws?clientId=tab-b1', {
          headers: {
            Upgrade: 'websocket',
            'X-Cedar-Hub-Session-Id': 'sess-device-b',
            [HUB_SESSION_EXPIRES_AT_HEADER]: futureIso,
          },
        }),
      );
      expect(res3.status).toBe(101);

      const res4 = await harness.hub.fetch(
        new Request('https://api.cedar.local/ws?clientId=tab-legacy', {
          headers: {
            Upgrade: 'websocket',
            [HUB_SESSION_EXPIRES_AT_HEADER]: futureIso,
          },
        }),
      );
      expect(res4.status).toBe(101);
    });

    expect(harness.sockets).toHaveLength(4);
    const [sockA1, sockA2, sockB1, sockLegacy] = harness.sockets;
    expect(sockA1?.tags).toEqual(['sync', 'client:tab-a1', 'session:sess-device-a']);
    expect(sockA1?.attachment).toMatchObject({
      clientId: 'tab-a1',
      sessionId: 'sess-device-a',
      expiresAt: futureIso,
    });
    expect(sockB1?.tags).toEqual(['sync', 'client:tab-b1', 'session:sess-device-b']);
    expect(sockLegacy?.tags).toEqual(['sync', 'client:tab-legacy']);
    expect(sockLegacy?.attachment).toMatchObject({
      clientId: 'tab-legacy',
      sessionId: null,
    });

    // 1. closeWebSocketsForSession closes ONLY sess-device-a sockets, leaving device B & legacy open
    const closedA = await harness.hub.closeWebSocketsForSession('sess-device-a', 'Signed out');
    expect(closedA).toEqual({ closedCount: 2 });
    expect(sockA1?.closedWith).toEqual({ code: 4401, reason: 'Signed out' });
    expect(sockA2?.closedWith).toEqual({ code: 4401, reason: 'Signed out' });
    expect(sockB1?.closedWith).toBeNull();
    expect(sockLegacy?.closedWith).toBeNull();

    // 2. Reset closedWith to test closeOtherWebSockets keeping sess-device-b open
    if (sockA1) sockA1.closedWith = null;
    if (sockA2) sockA2.closedWith = null;

    const closedOthers = await harness.hub.closeOtherWebSockets(
      'sess-device-b',
      'Other sessions revoked',
    );
    expect(closedOthers).toEqual({ closedCount: 3 });
    expect(sockA1?.closedWith).toEqual({ code: 4401, reason: 'Other sessions revoked' });
    expect(sockA2?.closedWith).toEqual({ code: 4401, reason: 'Other sessions revoked' });
    expect(sockLegacy?.closedWith).toEqual({ code: 4401, reason: 'Other sessions revoked' });
    expect(sockB1?.closedWith).toBeNull();

    // 3. Empty exceptSessionId fails closed by closing all sockets
    const failClosed = await harness.hub.closeOtherWebSockets('   ', 'Fallback revoke');
    expect(failClosed).toEqual({ closedCount: 4 });
    expect(sockB1?.closedWith).toEqual({ code: 4401, reason: 'Fallback revoke' });
  });

  it('purgeAllState closes all WebSockets with (4401, account_deleted), deletes DO alarm, and wipes scheduled_alarms & hub_meta', async () => {
    const harness = createMockUserHubDO();
    openSqlites.push(harness.sqlite);
    await harness.ready;

    await withMockWebSocketUpgrade(async () => {
      await harness.hub.fetch(
        new Request('https://api.cedar.local/ws', {
          headers: { Upgrade: 'websocket', 'X-Cedar-Hub-Session-Id': 'sess-1' },
        }),
      );
      await harness.hub.fetch(
        new Request('https://api.cedar.local/ws', {
          headers: { Upgrade: 'websocket', 'X-Cedar-Hub-Session-Id': 'sess-2' },
        }),
      );
    });

    await harness.hub.notifySyncHint(42, 'note');
    await harness.hub.scheduleAlarm({
      id: 'alarm-pending',
      userId: 'user-purge',
      kind: 'exact',
      fireAtMs: Date.now() + 60_000,
    });
    await harness.hub.scheduleAlarm({
      id: 'alarm-pending-2',
      userId: 'user-purge',
      kind: 'in_mind_nudge',
      fireAtMs: Date.now() + 120_000,
    });

    const purgeResult = await harness.hub.purgeAllState();
    expect(purgeResult).toEqual({
      purged: true,
      closedWebSockets: 2,
      deletedAlarms: 2,
      deletedMeta: 2, // last_seq + hub_user_id
    });

    for (const ws of harness.sockets) {
      expect(ws.closedWith).toEqual({ code: 4401, reason: 'account_deleted' });
    }
    expect(harness.deleteAlarm).toHaveBeenCalledTimes(1);

    const remainingAlarms = harness.sqlite
      .prepare('SELECT COUNT(*) AS count FROM scheduled_alarms')
      .get() as { count: number };
    const remainingMeta = harness.sqlite
      .prepare('SELECT COUNT(*) AS count FROM hub_meta')
      .get() as {
      count: number;
    };
    expect(Number(remainingAlarms.count)).toBe(0);
    expect(Number(remainingMeta.count)).toBe(0);
    expect(await harness.hub.getLatestSyncSeq()).toBe(0);
  });

  it('prunes old fired and cancelled scheduled_alarms rows in alarm() while retaining recent and pending rows', async () => {
    const fixedNowMs = Date.parse('2026-12-08T12:00:00.000Z');
    vi.spyOn(Date, 'now').mockReturnValue(fixedNowMs);

    const harness = createMockUserHubDO();
    openSqlites.push(harness.sqlite);
    await harness.ready;

    const oldMs = fixedNowMs - ALARM_PRUNE_RETENTION_MS - 60_000;
    const recentMs = fixedNowMs - 60_000;
    const futureMs = fixedNowMs + 300_000;

    const insert = harness.sqlite.prepare(
      `INSERT INTO scheduled_alarms (id, kind, fire_at_ms, status, created_at_ms)
       VALUES (?, 'exact', ?, ?, ?)`,
    );
    insert.run('old-fired', oldMs, 'fired', oldMs);
    insert.run('old-cancelled-created', futureMs, 'cancelled', oldMs);
    insert.run('old-cancelled-fire', oldMs, 'cancelled', recentMs);
    insert.run('recent-fired', recentMs, 'fired', recentMs);
    insert.run('recent-cancelled', futureMs, 'cancelled', recentMs);
    insert.run('due-now', fixedNowMs - 1_000, 'pending', oldMs);
    insert.run('future-pending', futureMs, 'pending', recentMs);

    await harness.hub.alarm();

    const rows = harness.sqlite
      .prepare('SELECT id, status FROM scheduled_alarms ORDER BY id ASC')
      .all() as Array<{ id: string; status: string }>;

    expect(rows).toEqual([
      { id: 'due-now', status: 'fired' },
      { id: 'future-pending', status: 'pending' },
      { id: 'recent-cancelled', status: 'cancelled' },
      { id: 'recent-fired', status: 'fired' },
    ]);
    expect(harness.setAlarm).toHaveBeenCalledWith(futureMs);
  });

  it('schedules a bounded 5-minute retry alarm when D1 throws transiently in alarm(), caps retries, and resets on recovery', async () => {
    let nowMs = Date.parse('2026-12-08T12:00:00.000Z');
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const d1 = createTestD1();
    openDbs.push(d1);

    let shouldFailD1 = true;
    const flakyD1 = new Proxy(d1, {
      get(target, prop, receiver) {
        if ((prop === 'prepare' || prop === 'batch' || prop === 'exec') && shouldFailD1) {
          return () => {
            throw new Error('Transient D1 outage');
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as D1Database;

    const harness = createMockUserHubDO({ DB: flakyD1 });
    openSqlites.push(harness.sqlite);
    await harness.ready;

    // Seed hub_user_id via scheduleAlarm for an immediately due alarm
    await harness.hub.scheduleAlarm({
      id: 'due-retry-alarm',
      userId: 'user-retry',
      kind: 'exact',
      fireAtMs: nowMs - 1_000,
    });
    harness.setAlarm.mockClear();

    // Consecutive transient failures schedule retry at nowMs + 5m up to ALARM_MAX_CONSECUTIVE_RETRIES
    for (let attempt = 1; attempt <= ALARM_MAX_CONSECUTIVE_RETRIES; attempt += 1) {
      harness.setAlarm.mockClear();
      await harness.hub.alarm();
      expect(harness.setAlarm).toHaveBeenCalledTimes(1);
      expect(harness.setAlarm).toHaveBeenCalledWith(nowMs + ALARM_ERROR_RETRY_DELAY_MS);
      nowMs += ALARM_ERROR_RETRY_DELAY_MS;
    }

    // Once retry cap is exhausted, alarm() stops scheduling infinite 5-minute retries (30-min cron backstop)
    harness.setAlarm.mockClear();
    await harness.hub.alarm();
    expect(harness.setAlarm).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();

    // When D1 recovers and alarm() succeeds, retry counter resets cleanly
    shouldFailD1 = false;
    await harness.hub.alarm();

    // A future transient outage gets the full retry budget again
    shouldFailD1 = true;
    harness.setAlarm.mockClear();
    await harness.hub.alarm();
    expect(harness.setAlarm).toHaveBeenCalledTimes(1);
    expect(harness.setAlarm).toHaveBeenCalledWith(nowMs + ALARM_ERROR_RETRY_DELAY_MS);
  });
});
