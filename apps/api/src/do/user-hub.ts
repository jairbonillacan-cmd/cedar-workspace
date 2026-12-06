import { DurableObject } from 'cloudflare:workers';
import type { AppEnv } from '../env';

/**
 * Per-user coordination hub backed by SQLite Durable Object storage (`new_sqlite_classes`).
 * One deterministic instance per user via `env.USER_HUB.getByName(userId)`.
 *
 * Wave 1B (`api-sync`) expands this stub with WebSocket Hibernation fan-out
 * and exact notification alarm scheduling.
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
    });
  }

  async getLatestSyncSeq(): Promise<number> {
    const rows = this.ctx.storage.sql
      .exec<{ value: string }>('SELECT value FROM hub_meta WHERE key = ?', 'latest_sync_seq')
      .toArray();
    const raw = rows[0]?.value;
    if (raw === undefined) {
      return 0;
    }
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  async notifySyncHint(seq: number): Promise<void> {
    const current = await this.getLatestSyncSeq();
    if (seq > current) {
      this.ctx.storage.sql.exec(
        'INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        'latest_sync_seq',
        String(seq),
      );
    }
  }

  async fetch(_request: Request): Promise<Response> {
    return new Response(
      JSON.stringify({
        error: {
          code: 'NOT_FOUND',
          message: 'WebSocket hub endpoint not yet wired',
        },
      }),
      {
        status: 426,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      },
    );
  }
}
