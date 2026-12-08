import { DurableObject } from 'cloudflare:workers';
import type { SyncEntityType, SyncHintEvent } from '@cedar/domain';
import type { AppEnv } from '../env';
import { HUB_SESSION_EXPIRES_AT_HEADER } from '../lib/sync-hint';
import { processDueJobsForUser } from '../modules/notifications/service';

const HUB_META_LAST_SEQ_KEY = 'last_seq';
const LEGACY_META_LAST_SEQ_KEY = 'latest_sync_seq';
const HUB_META_USER_ID_KEY = 'hub_user_id';
const HUB_META_ALARM_RETRY_COUNT_KEY = 'alarm_retry_count';
const MAX_CONCURRENT_WEBSOCKETS = 16;
const MAX_WS_MESSAGE_BYTES = 4_096;

export const HUB_SESSION_ID_HEADER = 'x-cedar-hub-session-id';
export const ALARM_PRUNE_RETENTION_MS = 24 * 60 * 60 * 1000;
export const ALARM_ERROR_RETRY_DELAY_MS = 5 * 60_000;
export const ALARM_MAX_CONSECUTIVE_RETRIES = 6;

function getIncomingMessageByteLength(message: string | ArrayBuffer): number {
  if (typeof message === 'string') {
    return message.length * 2;
  }
  return message.byteLength;
}

export interface UserHubState {
  lastSeq: number;
  connectedClients: number;
}

export interface SyncHintDeliveryResult {
  delivered: number;
  seq: number;
}

export interface NotificationDeliveryResult {
  delivered: number;
  notificationId: string;
}

export interface ScheduleAlarmEntry {
  id: string;
  userId: string;
  kind: string;
  entityType?: string | null;
  entityId?: string | null;
  fireAtMs: number;
  payloadJson?: string | null;
}

export interface ScheduleAlarmResult {
  scheduled: true;
  nextAlarmAtMs: number | null;
}

export interface CancelAlarmResult {
  cancelled: boolean;
  nextAlarmAtMs: number | null;
}

export interface CancelAllAlarmsResult {
  cancelledCount: number;
}

export interface PurgeAllStateResult {
  purged: true;
  closedWebSockets: number;
  deletedAlarms: number;
  deletedMeta: number;
}

export interface HubSocketAttachment {
  connectedAt: string;
  clientId: string | null;
  expiresAt: string | null;
  sessionId?: string | null;
}

function parseSessionIdHeader(request: Request): string | null {
  const raw = request.headers.get(HUB_SESSION_ID_HEADER)?.trim();
  if (!raw) {
    return null;
  }
  return raw.slice(0, 128);
}

function parseSessionExpiresAtHeader(request: Request): string | null {
  const raw = request.headers.get(HUB_SESSION_EXPIRES_AT_HEADER)?.trim();
  if (!raw) {
    return null;
  }
  const parsedMs = Date.parse(raw);
  if (!Number.isFinite(parsedMs)) {
    return null;
  }
  return new Date(parsedMs).toISOString();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeCloseCode(code: number): number {
  if (code === 1000 || (code >= 3000 && code <= 4999)) {
    return code;
  }
  return 1000;
}

function decodeIncomingMessage(message: string | ArrayBuffer): string | null {
  if (typeof message === 'string') {
    return message;
  }
  try {
    return new TextDecoder().decode(message);
  } catch {
    return null;
  }
}

/**
 * Per-user coordination hub backed by SQLite Durable Object storage (`new_sqlite_classes`).
 * One deterministic instance per user via `env.USER_HUB.getByName(userId)`.
 *
 * Responsibilities:
 * - WebSocket Hibernation fan-out for compact `{ type: 'SYNC_HINT', seq, entityType? }` events
 * - Persistent `hub_meta.last_seq` monotonic sequence tracking in DO SQLite
 * - `scheduled_alarms` table & `alarm()` hook ready for Sprint 5 exact-minute reminders
 */
export class UserHubDO extends DurableObject<AppEnv> {
  constructor(ctx: DurableObjectState, env: AppEnv) {
    super(ctx, env);

    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS hub_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        )
      `);

      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS scheduled_alarms (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          entity_type TEXT,
          entity_id TEXT,
          fire_at_ms INTEGER NOT NULL,
          payload_json TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at_ms INTEGER NOT NULL
        )
      `);

      this.ctx.storage.sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_scheduled_alarms_status_fire
        ON scheduled_alarms (status, fire_at_ms)
      `);
    });

    if (
      typeof this.ctx.setWebSocketAutoResponse === 'function' &&
      typeof WebSocketRequestResponsePair === 'function'
    ) {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    }
  }

  private readLastSeq(): number {
    const rows = this.ctx.storage.sql
      .exec<{ key: string; value: string }>(
        'SELECT key, value FROM hub_meta WHERE key IN (?, ?)',
        HUB_META_LAST_SEQ_KEY,
        LEGACY_META_LAST_SEQ_KEY,
      )
      .toArray();

    let best = 0;
    for (const row of rows) {
      const parsed = Number.parseInt(row.value, 10);
      if (Number.isFinite(parsed) && parsed > best) {
        best = parsed;
      }
    }
    return best;
  }

  private persistLastSeq(seq: number): void {
    this.ctx.storage.sql.exec(
      'INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      HUB_META_LAST_SEQ_KEY,
      String(seq),
    );
  }

  private readHubUserId(): string | null {
    const rows = this.ctx.storage.sql
      .exec<{ value: string }>(
        'SELECT value FROM hub_meta WHERE key = ? LIMIT 1',
        HUB_META_USER_ID_KEY,
      )
      .toArray();
    const raw = rows[0]?.value?.trim() ?? '';
    return raw.length > 0 ? raw : null;
  }

  private persistHubUserId(userId: string): void {
    const trimmed = userId.trim();
    if (trimmed.length === 0) {
      return;
    }
    this.ctx.storage.sql.exec(
      'INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      HUB_META_USER_ID_KEY,
      trimmed,
    );
  }

  private readAlarmRetryCount(): number {
    const rows = this.ctx.storage.sql
      .exec<{ value: string }>(
        'SELECT value FROM hub_meta WHERE key = ? LIMIT 1',
        HUB_META_ALARM_RETRY_COUNT_KEY,
      )
      .toArray();
    const parsed = Number.parseInt(rows[0]?.value ?? '0', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  private persistAlarmRetryCount(count: number): void {
    if (count <= 0) {
      this.ctx.storage.sql.exec(
        'DELETE FROM hub_meta WHERE key = ?',
        HUB_META_ALARM_RETRY_COUNT_KEY,
      );
      return;
    }
    this.ctx.storage.sql.exec(
      'INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      HUB_META_ALARM_RETRY_COUNT_KEY,
      String(count),
    );
  }

  private findMinPendingFireAtMs(afterMs?: number): number | null {
    const rows =
      afterMs !== undefined
        ? this.ctx.storage.sql
            .exec<{ fire_at_ms: number }>(
              `SELECT fire_at_ms
               FROM scheduled_alarms
               WHERE status = 'pending' AND fire_at_ms > ?
               ORDER BY fire_at_ms ASC
               LIMIT 1`,
              afterMs,
            )
            .toArray()
        : this.ctx.storage.sql
            .exec<{ fire_at_ms: number }>(
              `SELECT fire_at_ms
               FROM scheduled_alarms
               WHERE status = 'pending'
               ORDER BY fire_at_ms ASC
               LIMIT 1`,
            )
            .toArray();

    const value = rows[0]?.fire_at_ms;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  private async syncAlarmSchedule(): Promise<number | null> {
    const minFireAtMs = this.findMinPendingFireAtMs();
    if (minFireAtMs !== null) {
      await this.ctx.storage.setAlarm(minFireAtMs);
      return minFireAtMs;
    }
    if (typeof this.ctx.storage.deleteAlarm === 'function') {
      await this.ctx.storage.deleteAlarm();
    }
    return null;
  }

  private readSocketAttachment(ws: WebSocket): Partial<HubSocketAttachment> | null {
    if (typeof ws.deserializeAttachment !== 'function') {
      return null;
    }
    try {
      const raw: unknown = ws.deserializeAttachment();
      return isPlainRecord(raw) ? (raw as Partial<HubSocketAttachment>) : null;
    } catch {
      return null;
    }
  }

  private getSocketSessionId(ws: WebSocket): string | null {
    const attachment = this.readSocketAttachment(ws);
    if (typeof attachment?.sessionId === 'string') {
      const trimmed = attachment.sessionId.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
    if (typeof this.ctx.getTags === 'function') {
      try {
        const tags = this.ctx.getTags(ws);
        for (const tag of tags) {
          if (tag.startsWith('session:') && tag.length > 'session:'.length) {
            return tag.slice('session:'.length);
          }
        }
      } catch {
        // Ignore tag lookup failures on closed sockets.
      }
    }
    return null;
  }

  private closeSocketIfExpired(ws: WebSocket, nowMs: number = Date.now()): boolean {
    const attachment = this.readSocketAttachment(ws);
    if (typeof attachment?.expiresAt !== 'string' || attachment.expiresAt.length === 0) {
      return false;
    }
    const expiresAtMs = Date.parse(attachment.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs > nowMs) {
      return false;
    }
    try {
      ws.close(4401, 'Session expired');
    } catch {
      // Socket is already closed or closing.
    }
    return true;
  }

  private pruneExpiredSockets(nowMs: number = Date.now()): number {
    const sockets = this.ctx.getWebSockets();
    let closedCount = 0;
    for (const ws of sockets) {
      if (this.closeSocketIfExpired(ws, nowMs)) {
        closedCount += 1;
      }
    }
    return closedCount;
  }

  private broadcastPayload(payload: string, closeReason: string): number {
    const nowMs = Date.now();
    const sockets = this.ctx.getWebSockets();
    let delivered = 0;

    for (const ws of sockets) {
      if (this.closeSocketIfExpired(ws, nowMs)) {
        continue;
      }
      try {
        ws.send(payload);
        delivered += 1;
      } catch {
        try {
          ws.close(1011, closeReason);
        } catch {
          // Socket is already closed or closing.
        }
      }
    }

    return delivered;
  }

  async getLatestSyncSeq(): Promise<number> {
    return this.readLastSeq();
  }

  async getState(): Promise<UserHubState> {
    return {
      lastSeq: this.readLastSeq(),
      connectedClients: this.ctx.getWebSockets().length,
    };
  }

  async notifySyncHint(seq: number, entityType?: SyncEntityType): Promise<SyncHintDeliveryResult> {
    const normalizedSeq = Number.isFinite(seq) && seq > 0 ? Math.floor(seq) : 0;
    const currentSeq = this.readLastSeq();
    const effectiveSeq = Math.max(currentSeq, normalizedSeq);

    if (effectiveSeq > currentSeq) {
      this.persistLastSeq(effectiveSeq);
    }

    const event: SyncHintEvent = {
      type: 'SYNC_HINT',
      seq: effectiveSeq,
      ...(entityType !== undefined ? { entityType } : {}),
    };
    const delivered = this.broadcastPayload(JSON.stringify(event), 'Failed to deliver sync hint');

    return {
      delivered,
      seq: effectiveSeq,
    };
  }

  async notifyNotification(notificationId: string): Promise<NotificationDeliveryResult> {
    const payload = JSON.stringify({
      type: 'NOTIFICATION',
      notificationId,
    });
    const delivered = this.broadcastPayload(payload, 'Failed to deliver notification event');

    return {
      delivered,
      notificationId,
    };
  }

  async scheduleAlarm(entry: ScheduleAlarmEntry): Promise<ScheduleAlarmResult> {
    if (!Number.isFinite(entry.fireAtMs)) {
      throw new Error('fireAtMs must be a finite timestamp');
    }

    this.persistHubUserId(entry.userId);
    this.persistAlarmRetryCount(0);
    const normalizedFireAtMs = Math.floor(entry.fireAtMs);
    const nowMs = Date.now();

    this.ctx.storage.sql.exec(
      `INSERT INTO scheduled_alarms (
         id, kind, entity_type, entity_id, fire_at_ms, payload_json, status, created_at_ms
       ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
       ON CONFLICT(id) DO UPDATE SET
         kind = excluded.kind,
         entity_type = excluded.entity_type,
         entity_id = excluded.entity_id,
         fire_at_ms = excluded.fire_at_ms,
         payload_json = excluded.payload_json,
         status = 'pending'`,
      entry.id,
      entry.kind,
      entry.entityType ?? null,
      entry.entityId ?? null,
      normalizedFireAtMs,
      entry.payloadJson ?? null,
      nowMs,
    );

    const nextAlarmAtMs = await this.syncAlarmSchedule();
    return {
      scheduled: true,
      nextAlarmAtMs,
    };
  }

  async cancelAlarm(id: string): Promise<CancelAlarmResult> {
    const updated = this.ctx.storage.sql
      .exec<{ id: string }>(
        `UPDATE scheduled_alarms
         SET status = 'cancelled'
         WHERE id = ? AND status = 'pending'
         RETURNING id`,
        id,
      )
      .toArray();

    const nextAlarmAtMs = await this.syncAlarmSchedule();
    return {
      cancelled: updated.length > 0,
      nextAlarmAtMs,
    };
  }

  async cancelAllAlarms(): Promise<CancelAllAlarmsResult> {
    const updated = this.ctx.storage.sql
      .exec<{ id: string }>(
        `UPDATE scheduled_alarms
         SET status = 'cancelled'
         WHERE status = 'pending'
         RETURNING id`,
      )
      .toArray();

    if (typeof this.ctx.storage.deleteAlarm === 'function') {
      await this.ctx.storage.deleteAlarm();
    }

    return {
      cancelledCount: updated.length,
    };
  }

  async closeWebSockets(reason = 'Session closed', code = 4401): Promise<{ closedCount: number }> {
    const closeCode = normalizeCloseCode(code);
    const sockets = this.ctx.getWebSockets('sync');
    let closedCount = 0;
    for (const socket of sockets) {
      try {
        socket.close(closeCode, reason);
        closedCount += 1;
      } catch {
        // Ignore already-closed sockets.
      }
    }
    return { closedCount };
  }

  async closeWebSocketsForSession(
    sessionId: string,
    reason = 'Session closed',
    code = 4401,
  ): Promise<{ closedCount: number }> {
    const targetSessionId = sessionId.trim();
    if (targetSessionId.length === 0) {
      return { closedCount: 0 };
    }

    const closeCode = normalizeCloseCode(code);
    const taggedSockets = this.ctx.getWebSockets(`session:${targetSessionId}`);
    const candidates = taggedSockets.length > 0 ? taggedSockets : this.ctx.getWebSockets('sync');

    let closedCount = 0;
    for (const socket of candidates) {
      if (this.getSocketSessionId(socket) !== targetSessionId) {
        continue;
      }
      try {
        socket.close(closeCode, reason);
        closedCount += 1;
      } catch {
        // Ignore already-closed sockets.
      }
    }
    return { closedCount };
  }

  async closeOtherWebSockets(
    exceptSessionId: string,
    reason = 'Session revoked',
    code = 4401,
  ): Promise<{ closedCount: number }> {
    const keepSessionId = exceptSessionId.trim();
    if (keepSessionId.length === 0) {
      return this.closeWebSockets(reason, code);
    }

    const closeCode = normalizeCloseCode(code);
    const sockets = this.ctx.getWebSockets('sync');
    let closedCount = 0;
    for (const socket of sockets) {
      if (this.getSocketSessionId(socket) === keepSessionId) {
        continue;
      }
      try {
        socket.close(closeCode, reason);
        closedCount += 1;
      } catch {
        // Ignore already-closed sockets.
      }
    }
    return { closedCount };
  }

  async purgeAllState(): Promise<PurgeAllStateResult> {
    const sockets = this.ctx.getWebSockets();
    let closedWebSockets = 0;
    for (const socket of sockets) {
      try {
        socket.close(4401, 'account_deleted');
        closedWebSockets += 1;
      } catch {
        // Ignore already-closed sockets.
      }
    }

    const deletedAlarms = this.ctx.storage.sql
      .exec<{ id: string }>('DELETE FROM scheduled_alarms RETURNING id')
      .toArray().length;
    const deletedMeta = this.ctx.storage.sql
      .exec<{ key: string }>('DELETE FROM hub_meta RETURNING key')
      .toArray().length;

    if (typeof this.ctx.storage.deleteAlarm === 'function') {
      await this.ctx.storage.deleteAlarm();
    }

    return {
      purged: true,
      closedWebSockets,
      deletedAlarms,
      deletedMeta,
    };
  }

  async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get('Upgrade');
    if (upgradeHeader === null || upgradeHeader.toLowerCase() !== 'websocket') {
      return new Response(
        JSON.stringify({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Expected WebSocket upgrade request',
          },
        }),
        {
          status: 426,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            Upgrade: 'websocket',
          },
        },
      );
    }

    const nowMs = Date.now();
    const expiresAt = parseSessionExpiresAtHeader(request);
    if (expiresAt !== null && Date.parse(expiresAt) <= nowMs) {
      return new Response(
        JSON.stringify({
          error: {
            code: 'UNAUTHORIZED',
            message: 'Session expired',
          },
        }),
        {
          status: 401,
          headers: {
            'content-type': 'application/json; charset=utf-8',
          },
        },
      );
    }

    const existingSockets = this.ctx.getWebSockets('sync');
    const activeSockets = existingSockets.filter((ws) => !this.closeSocketIfExpired(ws, nowMs));
    if (activeSockets.length >= MAX_CONCURRENT_WEBSOCKETS) {
      const overflowCount = activeSockets.length - MAX_CONCURRENT_WEBSOCKETS + 1;
      for (const staleSocket of activeSockets.slice(0, overflowCount)) {
        try {
          staleSocket.close(4409, 'Too many concurrent connections');
        } catch {
          // Ignore already-closed sockets.
        }
      }
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const url = new URL(request.url);
    const rawClientId = url.searchParams.get('clientId')?.trim() ?? '';
    const clientId = rawClientId.length > 0 ? rawClientId.slice(0, 64) : null;
    const sessionId = parseSessionIdHeader(request);
    const tags = ['sync'];
    if (clientId !== null) {
      tags.push(`client:${clientId}`);
    }
    if (sessionId !== null) {
      tags.push(`session:${sessionId}`);
    }

    this.ctx.acceptWebSocket(server, tags);

    if (typeof server.serializeAttachment === 'function') {
      const attachment: HubSocketAttachment = {
        connectedAt: new Date(nowMs).toISOString(),
        clientId,
        expiresAt,
        sessionId,
      };
      server.serializeAttachment(attachment);
    }

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (this.closeSocketIfExpired(ws)) {
      return;
    }

    if (getIncomingMessageByteLength(message) > MAX_WS_MESSAGE_BYTES) {
      return;
    }

    const decoded = decodeIncomingMessage(message);
    if (decoded === null) {
      return;
    }

    const trimmed = decoded.trim();
    if (trimmed === 'ping') {
      try {
        ws.send('pong');
      } catch {
        // Ignore send errors on closing sockets.
      }
      return;
    }

    if (trimmed.startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isPlainRecord(parsed) && parsed.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
        }
      } catch {
        // Ignore malformed client payloads without terminating hibernation session.
      }
    }
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    try {
      ws.close(normalizeCloseCode(code), reason);
    } catch {
      // Socket already closed.
    }
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    try {
      ws.close(1011, 'WebSocket error');
    } catch {
      // Socket already closed.
    }
  }

  async alarm(): Promise<void> {
    const nowMs = Date.now();
    this.pruneExpiredSockets(nowMs);

    this.ctx.storage.sql.exec(
      `UPDATE scheduled_alarms
       SET status = 'fired'
       WHERE status = 'pending' AND fire_at_ms <= ?`,
      nowMs,
    );

    const pruneCutoffMs = nowMs - ALARM_PRUNE_RETENTION_MS;
    this.ctx.storage.sql.exec(
      `DELETE FROM scheduled_alarms
       WHERE (status = 'fired' AND fire_at_ms < ?)
          OR (status = 'cancelled' AND (fire_at_ms < ? OR created_at_ms < ?))`,
      pruneCutoffMs,
      pruneCutoffMs,
      pruneCutoffMs,
    );

    const storedUserId = this.readHubUserId();
    let d1NextFireAtMs: number | null = null;
    let retryFireAtMs: number | null = null;

    if (storedUserId !== null && this.env?.DB !== undefined) {
      try {
        const result = await processDueJobsForUser(this.env, storedUserId, new Date(nowMs), {
          notifyLive: async (notificationId) => {
            await this.notifyNotification(notificationId);
          },
        });
        d1NextFireAtMs = result.nextFireAtMs;
        this.persistAlarmRetryCount(0);
      } catch (error) {
        const currentRetries = this.readAlarmRetryCount();
        if (currentRetries < ALARM_MAX_CONSECUTIVE_RETRIES) {
          this.persistAlarmRetryCount(currentRetries + 1);
          retryFireAtMs = nowMs + ALARM_ERROR_RETRY_DELAY_MS;
        }
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'user_hub.alarm_dispatch_failed',
            userId: storedUserId,
            retryAttempt: currentRetries + 1,
            retryAtMs: retryFireAtMs,
            errorName: error instanceof Error ? error.name : 'Error',
          }),
        );
      }
    }

    const localNextFireAt = this.findMinPendingFireAtMs(nowMs);
    const upcomingCandidates = [localNextFireAt, d1NextFireAtMs, retryFireAtMs].filter(
      (candidate): candidate is number =>
        typeof candidate === 'number' && Number.isFinite(candidate),
    );

    if (upcomingCandidates.length > 0) {
      await this.ctx.storage.setAlarm(Math.min(...upcomingCandidates));
    }
  }
}
