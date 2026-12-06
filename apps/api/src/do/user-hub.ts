import { DurableObject } from 'cloudflare:workers';
import type { SyncEntityType, SyncHintEvent } from '@cedar/domain';
import type { AppEnv } from '../env';

const HUB_META_LAST_SEQ_KEY = 'last_seq';
const LEGACY_META_LAST_SEQ_KEY = 'latest_sync_seq';

export interface UserHubState {
  lastSeq: number;
  connectedClients: number;
}

export interface SyncHintDeliveryResult {
  delivered: number;
  seq: number;
}

interface HubSocketAttachment {
  connectedAt: string;
  clientId: string | null;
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
    const payload = JSON.stringify(event);

    const sockets = this.ctx.getWebSockets();
    let delivered = 0;

    for (const ws of sockets) {
      try {
        ws.send(payload);
        delivered += 1;
      } catch {
        try {
          ws.close(1011, 'Failed to deliver sync hint');
        } catch {
          // Socket is already closed or closing.
        }
      }
    }

    return {
      delivered,
      seq: effectiveSeq,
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

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const url = new URL(request.url);
    const rawClientId = url.searchParams.get('clientId')?.trim() ?? '';
    const clientId = rawClientId.length > 0 ? rawClientId.slice(0, 64) : null;
    const tags = clientId !== null ? ['sync', `client:${clientId}`] : ['sync'];

    this.ctx.acceptWebSocket(server, tags);

    if (typeof server.serializeAttachment === 'function') {
      const attachment: HubSocketAttachment = {
        connectedAt: new Date().toISOString(),
        clientId,
      };
      server.serializeAttachment(attachment);
    }

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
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
    // Sprint 5 exact-minute reminder dispatch hook.
    // Preserves pending scheduled_alarms durability and reschedules the next upcoming
    // alarm timestamp if any future entries exist.
    const nowMs = Date.now();
    const nextRows = this.ctx.storage.sql
      .exec<{ fire_at_ms: number }>(
        `SELECT fire_at_ms
         FROM scheduled_alarms
         WHERE status = 'pending' AND fire_at_ms > ?
         ORDER BY fire_at_ms ASC
         LIMIT 1`,
        nowMs,
      )
      .toArray();

    const nextFireAt = nextRows[0]?.fire_at_ms;
    if (typeof nextFireAt === 'number' && Number.isFinite(nextFireAt)) {
      await this.ctx.storage.setAlarm(nextFireAt);
    }
  }
}
