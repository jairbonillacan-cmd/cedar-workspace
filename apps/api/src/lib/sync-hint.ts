import type { SyncEntityType } from '@cedar/domain';
import type { Context } from 'hono';
import type { AppContextEnv, AppEnv } from '../env';

/**
 * Internal Worker -> UserHubDO request header used to attach the authenticated session's
 * expiration timestamp onto the WebSocket upgrade request. Always stripped/overwritten by
 * `/v1/sync/ws` so external clients cannot spoof it.
 */
export const HUB_SESSION_EXPIRES_AT_HEADER = 'x-cedar-session-expires-at';

/**
 * Schedules a non-blocking background promise via Workers `executionCtx.waitUntil(...)`
 * while degrading gracefully in unit test harnesses where `c.executionCtx` is absent.
 */
export function safeWaitUntil(c: Context<AppContextEnv>, promise: Promise<unknown>): void {
  const swallowed = promise.catch(() => undefined);
  try {
    const executionCtx = c.executionCtx;
    if (executionCtx && typeof executionCtx.waitUntil === 'function') {
      executionCtx.waitUntil(swallowed);
      return;
    }
  } catch {
    // Hono throws when accessing c.executionCtx outside Workers runtime (e.g., unit tests).
  }
  void swallowed;
}

/**
 * Dispatches a best-effort live `SYNC_HINT` RPC to the user's `UserHubDO`.
 * Never throws so persisted D1 writes succeed even if the Durable Object is unavailable or omitted in tests.
 */
export async function dispatchSyncHintToHub(
  userHub: AppEnv['USER_HUB'] | undefined,
  userId: string,
  syncSeq: number,
  entityType?: SyncEntityType,
): Promise<void> {
  if (!userHub || !Number.isFinite(syncSeq) || syncSeq <= 0) {
    return;
  }
  try {
    if (typeof userHub.getByName !== 'function') {
      return;
    }
    const stub = userHub.getByName(userId);
    if (stub && typeof stub.notifySyncHint === 'function') {
      await stub.notifySyncHint(syncSeq, entityType);
    }
  } catch {
    // Best-effort live sync hint; clients still catch up via /v1/sync/pull.
  }
}

/**
 * Fires a live `SYNC_HINT` to `c.env.USER_HUB` via `c.executionCtx.waitUntil(...)`.
 */
export function scheduleSyncHint(
  c: Context<AppContextEnv>,
  userId: string,
  syncSeq: number,
  entityType?: SyncEntityType,
): void {
  if (c.env.USER_HUB === undefined || !Number.isFinite(syncSeq) || syncSeq <= 0) {
    return;
  }
  safeWaitUntil(c, dispatchSyncHintToHub(c.env.USER_HUB, userId, syncSeq, entityType));
}
