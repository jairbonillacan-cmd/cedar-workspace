import {
  AccountDeleteResultSchema,
  AccountExportBundleSchema,
  type ApiErrorResponse,
} from '@cedar/domain';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppContextEnv, AppEnv } from '../src/env';
import { type GoogleCalendarAdapter, encryptSecretToken } from '../src/integrations/calendar';
import {
  AccountError,
  type ExportAccountDataLimits,
  MAX_EXPORT_ATTACHMENTS,
  MAX_EXPORT_BYTES,
  MAX_EXPORT_CALENDAR_EVENTS,
  MAX_EXPORT_IN_MIND_ITEMS,
  MAX_EXPORT_NOTES,
  MAX_EXPORT_NOTE_TAGS,
  MAX_EXPORT_SUBTASKS,
  MAX_EXPORT_TAGS,
  MAX_EXPORT_TASKS,
  type RevokeCalendarTokenFn,
  createAccountRoutes,
  deleteAccountCascade,
  exportAccountDataWithMeta,
} from '../src/modules/account';

const TEST_AUTH_SECRET = 'cedar-account-privacy-test-secret-key-32-chars';

interface StoredR2Object {
  key: string;
  body: Uint8Array;
  uploaded: Date;
}

interface MockR2Options {
  listPageSize?: number;
}

function createPaginatedMockR2Bucket(options: MockR2Options = {}): {
  bucket: R2Bucket;
  store: Map<string, StoredR2Object>;
  listCalls: R2ListOptions[];
  deleteCalls: string[][];
} {
  const store = new Map<string, StoredR2Object>();
  const listCalls: R2ListOptions[] = [];
  const deleteCalls: string[][] = [];
  const defaultPageSize = options.listPageSize ?? 1000;

  function toR2Object(entry: StoredR2Object): R2Object {
    return {
      key: entry.key,
      version: 'v1',
      size: entry.body.byteLength,
      etag: `etag-${entry.key}`,
      httpEtag: `"etag-${entry.key}"`,
      checksums: { toJSON: () => ({}) },
      uploaded: entry.uploaded,
      storageClass: 'Standard',
      writeHttpMetadata() {
        // noop
      },
    };
  }

  const bucket = {
    async head(key: string): Promise<R2Object | null> {
      const entry = store.get(key);
      return entry ? toR2Object(entry) : null;
    },
    async get(): Promise<R2ObjectBody | null> {
      return null;
    },
    async put(key: string, value: string | Uint8Array | null): Promise<R2Object> {
      const body =
        value === null
          ? new Uint8Array(0)
          : typeof value === 'string'
            ? new TextEncoder().encode(value)
            : value;
      const entry: StoredR2Object = { key, body, uploaded: new Date() };
      store.set(key, entry);
      return toR2Object(entry);
    },
    async delete(keys: string | string[]): Promise<void> {
      const list = Array.isArray(keys) ? keys : [keys];
      deleteCalls.push([...list]);
      for (const key of list) {
        store.delete(key);
      }
    },
    async list(listOptions?: R2ListOptions): Promise<R2Objects> {
      listCalls.push({ ...(listOptions ?? {}) });
      const prefix = listOptions?.prefix ?? '';
      const limit = listOptions?.limit ?? defaultPageSize;
      const startIndex = listOptions?.cursor ? Number.parseInt(listOptions.cursor, 10) : 0;

      const matching = Array.from(store.values())
        .filter((entry) => entry.key.startsWith(prefix))
        .sort((a, b) => a.key.localeCompare(b.key));

      const slice = matching.slice(startIndex, startIndex + limit);
      const nextIndex = startIndex + slice.length;
      const truncated = nextIndex < matching.length;

      if (truncated) {
        return {
          objects: slice.map(toR2Object),
          delimitedPrefixes: [],
          truncated: true,
          cursor: String(nextIndex),
        };
      }

      return {
        objects: slice.map(toR2Object),
        delimitedPrefixes: [],
        truncated: false,
      };
    },
    createMultipartUpload(): Promise<R2MultipartUpload> {
      throw new Error('Multipart upload not implemented in mock R2Bucket');
    },
    resumeMultipartUpload(): R2MultipartUpload {
      throw new Error('Multipart upload not implemented in mock R2Bucket');
    },
  } as unknown as R2Bucket;

  return { bucket, store, listCalls, deleteCalls };
}

interface MockUserHubHandle {
  binding: AppEnv['USER_HUB'];
  getByName: ReturnType<typeof vi.fn>;
  purgeAllState: ReturnType<typeof vi.fn>;
  cancelAllAlarms: ReturnType<typeof vi.fn>;
}

function createMockUserHub(opts?: {
  exposePurgeAllState?: boolean;
  exposeCancelAllAlarms?: boolean;
  cancelError?: Error;
}): MockUserHubHandle {
  const exposePurge = opts?.exposePurgeAllState ?? true;
  const exposeCancel = opts?.exposeCancelAllAlarms ?? true;
  const purgeAllState = vi.fn(async () => {
    if (opts?.cancelError) {
      throw opts.cancelError;
    }
    return { purged: true as const, closedWebSockets: 2, deletedAlarms: 2, deletedMeta: 2 };
  });
  const cancelAllAlarms = vi.fn(async () => {
    if (opts?.cancelError) {
      throw opts.cancelError;
    }
    return { cancelled: 2 };
  });

  const getByName = vi.fn((_name: string) => {
    return {
      notifySyncHint: vi.fn(async () => ({ delivered: 0, seq: 0 })),
      ...(exposePurge ? { purgeAllState } : {}),
      ...(exposeCancel ? { cancelAllAlarms } : {}),
    };
  });

  const binding = {
    getByName,
  } as unknown as AppEnv['USER_HUB'];

  return { binding, getByName, purgeAllState, cancelAllAlarms };
}

async function seedFullUserData(
  d1: TestD1Database,
  params: {
    userId: string;
    email: string;
    name: string;
    locale?: 'es' | 'en';
    timezone?: string;
    includeDeletedItems?: boolean;
    includeMultipleConnections?: boolean;
  },
): Promise<{
  noteId: string;
  archivedNoteId: string;
  deletedNoteId: string;
  taskId: string;
  subtaskId: string;
  eventId: string;
  inMindId: string;
  tagId: string;
  attachmentR2Key: string;
}> {
  const {
    userId,
    email,
    name,
    locale = 'es',
    timezone = 'America/Mexico_City',
    includeDeletedItems = true,
    includeMultipleConnections = true,
  } = params;

  const createdMs = Date.parse('2026-12-01T09:00:00.000Z');
  const iso = '2026-12-06T12:00:00.000Z';
  const isoLater = '2026-12-06T13:00:00.000Z';

  // 1. User, session, account (with sensitive secrets), verification
  await d1
    .prepare(
      `INSERT INTO user (id, name, email, email_verified, locale, theme, timezone, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, 'dark', ?, ?, ?)`,
    )
    .bind(userId, name, email, locale, timezone, createdMs, createdMs)
    .run();

  await d1
    .prepare(
      `INSERT INTO session (id, expires_at, token, created_at, updated_at, ip_address, user_agent, user_id)
       VALUES (?, ?, ?, ?, ?, '192.0.2.10', 'CedarTest/1.0', ?)`,
    )
    .bind(
      `sess-${userId}`,
      createdMs + 86_400_000,
      `secret-session-token-${userId}`,
      createdMs,
      createdMs,
      userId,
    )
    .run();

  await d1
    .prepare(
      `INSERT INTO account (
         id, account_id, provider_id, user_id,
         access_token, refresh_token, id_token, password,
         created_at, updated_at
       ) VALUES (?, ?, 'credential', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      `acct-${userId}`,
      `provider-acct-${userId}`,
      userId,
      `secret-oauth-access-${userId}`,
      `secret-oauth-refresh-${userId}`,
      `secret-oauth-id-${userId}`,
      `secret-password-hash-${userId}`,
      createdMs,
      createdMs,
    )
    .run();

  await d1
    .prepare(
      `INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      `verif-${userId}`,
      email,
      `secret-verification-token-${userId}`,
      createdMs + 3_600_000,
      createdMs,
      createdMs,
    )
    .run();

  // 2. Subscription, credits balance & ledger
  await d1
    .prepare(
      `INSERT INTO user_subscriptions (
         user_id, plan_code, status, current_period_start, current_period_end,
         external_provider, external_customer_id, external_subscription_id, created_at, updated_at
       ) VALUES (?, 'beta_free', 'active', '2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z',
         'billing_sandbox', ?, ?, ?, ?)`,
    )
    .bind(userId, `secret-ext-cust-${userId}`, `secret-ext-sub-${userId}`, iso, iso)
    .run();

  await d1
    .prepare(
      `INSERT INTO credit_balances (
         user_id, period_ym, monthly_allowance, monthly_used, topup_balance, storage_bytes_used, updated_at
       ) VALUES (?, '2026-12', 100, 12, 25, 4096, ?)`,
    )
    .bind(userId, iso)
    .run();

  // 3. Notes (active, archived, and soft-deleted) + attachment + conflict copy + ledger + AI extraction
  const noteId = `note-active-${userId}`;
  const archivedNoteId = `note-archived-${userId}`;
  const deletedNoteId = `note-deleted-${userId}`;
  const attachmentR2Key = `users/${userId}/notes/${noteId}/att-${userId}.png`;

  await d1
    .prepare(
      `INSERT INTO notes (
         id, user_id, title, body, transcript, summary, capture_type,
         ai_enabled, ai_status, pinned, archived, version, sync_seq,
         created_at, updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, NULL, ?, 'text', 1, 'ready', 1, 0, 2, 10, ?, ?, NULL)`,
    )
    .bind(
      noteId,
      userId,
      `Weekly plan ${userId}`,
      `Body content for ${userId}`,
      `Summary for ${userId}`,
      iso,
      isoLater,
    )
    .run();

  await d1
    .prepare(
      `INSERT INTO notes (
         id, user_id, title, body, capture_type, ai_enabled, ai_status,
         pinned, archived, version, sync_seq, created_at, updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, 'text', 1, 'none', 0, 1, 1, 11, ?, ?, NULL)`,
    )
    .bind(archivedNoteId, userId, `Archived note ${userId}`, 'Still exportable', iso, isoLater)
    .run();

  if (includeDeletedItems) {
    await d1
      .prepare(
        `INSERT INTO notes (
           id, user_id, title, body, capture_type, ai_enabled, ai_status,
           pinned, archived, version, sync_seq, created_at, updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, 'text', 1, 'none', 0, 0, 1, 12, ?, ?, ?)`,
      )
      .bind(deletedNoteId, userId, `Deleted note ${userId}`, 'Should not export', iso, iso, iso)
      .run();
  }

  await d1
    .prepare(
      `INSERT INTO note_attachments (
         id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key,
         upload_status, width_px, height_px, created_at, updated_at, deleted_at
       ) VALUES (?, ?, ?, 'image', 'image/png', 'diagram.png', 2048, ?, 'uploaded', 800, 600, ?, ?, NULL)`,
    )
    .bind(`att-${userId}`, noteId, userId, attachmentR2Key, iso, iso)
    .run();

  await d1
    .prepare(
      `INSERT INTO note_conflict_copies (
         id, note_id, user_id, base_version, server_version, title, body, created_at
       ) VALUES (?, ?, ?, 1, 2, 'Old title', 'Old body', ?)`,
    )
    .bind(`conflict-${userId}`, noteId, userId, iso)
    .run();

  await d1
    .prepare(
      `INSERT INTO credit_ledger (
         id, user_id, action_type, credits_delta, monthly_delta, topup_delta,
         note_id, status, idempotency_key, created_at
       ) VALUES (?, ?, 'text_extract', -1, -1, 0, ?, 'settled', ?, ?)`,
    )
    .bind(`ledger-${userId}`, userId, noteId, `idem-${userId}`, iso)
    .run();

  await d1
    .prepare(
      `INSERT INTO ai_extractions (
         id, note_id, user_id, action_type, status, credits_charged, ledger_id, created_at, completed_at
       ) VALUES (?, ?, ?, 'text_extract', 'completed', 1, ?, ?, ?)`,
    )
    .bind(`extract-${userId}`, noteId, userId, `ledger-${userId}`, iso, iso)
    .run();

  // 4. Tags & note_tags
  const tagId = `tag-work-${userId}`;
  await d1
    .prepare(
      `INSERT INTO tags (id, user_id, name, slug, created_at, updated_at, deleted_at)
       VALUES (?, ?, 'Work', 'work', ?, ?, NULL)`,
    )
    .bind(tagId, userId, iso, iso)
    .run();

  if (includeDeletedItems) {
    await d1
      .prepare(
        `INSERT INTO tags (id, user_id, name, slug, created_at, updated_at, deleted_at)
         VALUES (?, ?, 'Obsolete', 'obsolete', ?, ?, ?)`,
      )
      .bind(`tag-deleted-${userId}`, userId, iso, iso, iso)
      .run();
  }

  await d1
    .prepare(
      `INSERT INTO note_tags (note_id, tag_id, user_id, source, created_at)
       VALUES (?, ?, ?, 'manual', ?)`,
    )
    .bind(noteId, tagId, userId, iso)
    .run();

  // 5. Tasks & nested subtasks
  const taskId = `task-active-${userId}`;
  const subtaskId = `subtask-active-${userId}`;

  await d1
    .prepare(
      `INSERT INTO tasks (
         id, user_id, title, description, status, priority, due_at,
         source_note_id, sort_order, version, sync_seq, created_at, updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, 'todo', 'high', '2026-12-10T18:00:00.000Z', ?, 0, 1, 13, ?, ?, NULL)`,
    )
    .bind(taskId, userId, `Ship release ${userId}`, 'Checklist', noteId, iso, iso)
    .run();

  await d1
    .prepare(
      `INSERT INTO subtasks (
         id, task_id, user_id, title, completed, sort_order, version, sync_seq,
         created_at, updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, 1, 0, 1, 14, ?, ?, NULL)`,
    )
    .bind(subtaskId, taskId, userId, `Verify export ${userId}`, iso, iso)
    .run();

  if (includeDeletedItems) {
    await d1
      .prepare(
        `INSERT INTO subtasks (
           id, task_id, user_id, title, completed, sort_order, version, sync_seq,
           created_at, updated_at, deleted_at
         ) VALUES (?, ?, ?, 'Deleted subtask', 0, 1, 1, 15, ?, ?, ?)`,
      )
      .bind(`subtask-deleted-${userId}`, taskId, userId, iso, iso, iso)
      .run();

    await d1
      .prepare(
        `INSERT INTO tasks (
           id, user_id, title, status, priority, sort_order, version, sync_seq,
           created_at, updated_at, deleted_at
         ) VALUES (?, ?, 'Deleted task', 'todo', 'low', 1, 1, 16, ?, ?, ?)`,
      )
      .bind(`task-deleted-${userId}`, userId, iso, iso, iso)
      .run();
  }

  // 6. Calendar connections & events
  const connId1 = `conn-active-1-${userId}`;
  await d1
    .prepare(
      `INSERT INTO calendar_connections (
         id, user_id, provider_id, external_account_email, external_calendar_id, calendar_name,
         access_token_encrypted, refresh_token_encrypted, watch_channel_token_hash,
         status, created_at, updated_at, deleted_at
       ) VALUES (?, ?, 'google', ?, 'primary', 'Primary', ?, ?, ?, 'active', ?, ?, NULL)`,
    )
    .bind(
      connId1,
      userId,
      email,
      `enc-cal-access-1-${userId}`,
      `enc-cal-refresh-1-${userId}`,
      `secret-watch-hash-${userId}`,
      iso,
      iso,
    )
    .run();

  if (includeMultipleConnections) {
    await d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id, calendar_name,
           access_token_encrypted, refresh_token_encrypted, status, created_at, updated_at, deleted_at
         ) VALUES (?, ?, 'outlook', ?, 'work', 'Work Calendar', ?, NULL, 'active', ?, ?, NULL)`,
      )
      .bind(`conn-active-2-${userId}`, userId, email, `enc-cal-access-2-${userId}`, iso, iso)
      .run();

    await d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_account_email, external_calendar_id, calendar_name,
           access_token_encrypted, refresh_token_encrypted, status, created_at, updated_at, deleted_at
         ) VALUES (?, ?, 'apple', ?, 'old', 'Disconnected', ?, NULL, 'disconnected', ?, ?, NULL)`,
      )
      .bind(
        `conn-disconnected-${userId}`,
        userId,
        email,
        `enc-cal-disconnected-${userId}`,
        iso,
        iso,
      )
      .run();
  }

  const eventId = `event-active-${userId}`;
  await d1
    .prepare(
      `INSERT INTO calendar_events (
         id, user_id, connection_id, title, description, start_at, end_at, all_day,
         timezone, location, status, sync_status, provider_id, source_note_id,
         version, sync_seq, created_at, updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, 'Quarterly sync', '2026-12-09T15:00:00.000Z', '2026-12-09T16:00:00.000Z',
         0, 'UTC', 'Room A', 'confirmed', 'local_only', NULL, ?, 1, 17, ?, ?, NULL)`,
    )
    .bind(eventId, userId, connId1, `Team review ${userId}`, noteId, iso, iso)
    .run();

  if (includeDeletedItems) {
    await d1
      .prepare(
        `INSERT INTO calendar_events (
           id, user_id, title, start_at, end_at, all_day, timezone, status, sync_status,
           version, sync_seq, created_at, updated_at, deleted_at
         ) VALUES (?, ?, 'Deleted event', '2026-12-09T17:00:00.000Z', '2026-12-09T18:00:00.000Z',
           0, 'UTC', 'cancelled', 'local_only', 1, 18, ?, ?, ?)`,
      )
      .bind(`event-deleted-${userId}`, userId, iso, iso, iso)
      .run();
  }

  // 7. In Mind items
  const inMindId = `inmind-active-${userId}`;
  await d1
    .prepare(
      `INSERT INTO in_mind_items (
         id, user_id, title, context, status, nudge_interval_days, next_nudge_at,
         nudge_count, ignored_nudge_count, source_note_id, version, sync_seq,
         created_at, updated_at, deleted_at
       ) VALUES (?, ?, ?, 'Check next week', 'active', 3, '2026-12-10T09:00:00.000Z',
         1, 0, ?, 1, 19, ?, ?, NULL)`,
    )
    .bind(inMindId, userId, `Renew passport ${userId}`, noteId, iso, iso)
    .run();

  if (includeDeletedItems) {
    await d1
      .prepare(
        `INSERT INTO in_mind_items (
           id, user_id, title, status, nudge_interval_days, nudge_count, ignored_nudge_count,
           version, sync_seq, created_at, updated_at, deleted_at
         ) VALUES (?, ?, 'Deleted idea', 'archived', 5, 0, 0, 1, 20, ?, ?, ?)`,
      )
      .bind(`inmind-deleted-${userId}`, userId, iso, iso, iso)
      .run();
  }

  // 8. Notifications, notification jobs, push subscriptions (with push secrets)
  await d1
    .prepare(
      `INSERT INTO notifications (id, user_id, kind, entity_type, entity_id, title, body, created_at)
       VALUES (?, ?, 'exact', 'task', ?, 'Reminder', 'Due soon', ?)`,
    )
    .bind(`notif-${userId}`, userId, taskId, iso)
    .run();

  await d1
    .prepare(
      `INSERT INTO notification_jobs (
         id, user_id, kind, entity_type, entity_id, scheduled_for_utc, status, created_at, updated_at
       ) VALUES (?, ?, 'exact', 'task', ?, '2026-12-10T17:30:00.000Z', 'pending', ?, ?)`,
    )
    .bind(`job-${userId}`, userId, taskId, iso, iso)
    .run();

  await d1
    .prepare(
      `INSERT INTO push_subscriptions (
         id, user_id, channel_type, endpoint, p256dh_key, auth_key, status, created_at, updated_at
       ) VALUES (?, ?, 'web_push', ?, ?, ?, 'active', ?, ?)`,
    )
    .bind(
      `push-${userId}`,
      userId,
      `https://push.cedar.local/sub/${userId}`,
      `secret-p256dh-key-${userId}`,
      `secret-push-auth-${userId}`,
      iso,
      iso,
    )
    .run();

  // 9. Offline sync log, sync cursor & manual FTS5 entries for task/event
  await d1
    .prepare(
      `INSERT INTO sync_mutations_log (
         user_id, mutation_id, client_id, entity_type, entity_id, op, status, result_version, sync_seq, processed_at
       ) VALUES (?, ?, 'client-1', 'note', ?, 'upsert', 'applied', 2, 10, ?)`,
    )
    .bind(userId, `mut-${userId}`, noteId, iso)
    .run();

  await d1
    .prepare(
      `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
       VALUES (?, 20, ?)`,
    )
    .bind(userId, iso)
    .run();

  await d1
    .prepare(
      `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
       VALUES (?, ?, 'task', ?, 'Checklist', '')`,
    )
    .bind(taskId, userId, `Ship release ${userId}`)
    .run();

  await d1
    .prepare(
      `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
       VALUES (?, ?, 'calendar_event', ?, 'Quarterly sync', '')`,
    )
    .bind(eventId, userId, `Team review ${userId}`)
    .run();

  return {
    noteId,
    archivedNoteId,
    deletedNoteId,
    taskId,
    subtaskId,
    eventId,
    inMindId,
    tagId,
    attachmentR2Key,
  };
}

async function countUserRows(d1: TestD1Database, table: string, userId: string): Promise<number> {
  const column = table === 'user' ? 'id' : 'user_id';
  const row = await d1
    .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${column} = ?`)
    .bind(userId)
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}

interface AccountTestHarness {
  d1: TestD1Database;
  r2: ReturnType<typeof createPaginatedMockR2Bucket>;
  hub: MockUserHubHandle;
  env: AppEnv;
  request: (path: string, init?: RequestInit & { userId?: string }) => Promise<Response>;
}

function createHarness(
  openDbs: TestD1Database[],
  options?: {
    fixedNow?: Date;
    revokeCalendarToken?: RevokeCalendarTokenFn;
    exportLimits?: ExportAccountDataLimits;
    listPageSize?: number;
    exposePurgeAllState?: boolean;
    exposeCancelAllAlarms?: boolean;
    cancelError?: Error;
    googleAdapter?: GoogleCalendarAdapter;
    fetch?: typeof fetch;
    envOverrides?: Partial<AppEnv>;
  },
): AccountTestHarness {
  const d1 = createTestD1();
  openDbs.push(d1);
  const r2 = createPaginatedMockR2Bucket({ listPageSize: options?.listPageSize });
  const hub = createMockUserHub({
    exposePurgeAllState: options?.exposePurgeAllState,
    exposeCancelAllAlarms: options?.exposeCancelAllAlarms,
    cancelError: options?.cancelError,
  });

  const fixedNow = options?.fixedNow ?? new Date('2026-12-07T15:30:00.000Z');
  const getNow = () => new Date(fixedNow.getTime());

  const app = new Hono<AppContextEnv>();
  app.use('*', async (c, next) => {
    c.set('requestId', 'req-account-test');
    const authUser = c.req.header('x-test-user-id');
    if (authUser) {
      c.set('userId', authUser);
    }
    await next();
  });

  app.route(
    '/v1/account',
    createAccountRoutes({
      now: getNow,
      revokeCalendarToken: options?.revokeCalendarToken,
      exportLimits: options?.exportLimits,
      googleAdapter: options?.googleAdapter,
      fetch: options?.fetch,
    }),
  );

  const env = {
    DB: d1,
    MEDIA_BUCKET: r2.bucket,
    USER_HUB: hub.binding,
    API_URL: 'https://api.cedar.local',
    WEB_URL: 'https://app.cedar.local',
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
    ...options?.envOverrides,
  } as unknown as AppEnv;

  return {
    d1,
    r2,
    hub,
    env,
    async request(path: string, init?: RequestInit & { userId?: string }): Promise<Response> {
      const headers = new Headers(init?.headers);
      if (init?.userId) {
        headers.set('x-test-user-id', init.userId);
      }
      const req = new Request(`https://api.cedar.local${path}`, {
        ...init,
        headers,
      });
      return app.fetch(req, env);
    },
  };
}

const USER_SCOPED_TABLES = [
  'search_fts',
  'sync_mutations_log',
  'user_sync_cursors',
  'notifications',
  'notification_jobs',
  'push_subscriptions',
  'ai_extractions',
  'credit_ledger',
  'credit_balances',
  'user_subscriptions',
  'note_tags',
  'tags',
  'in_mind_items',
  'calendar_events',
  'calendar_connections',
  'subtasks',
  'tasks',
  'note_conflict_copies',
  'note_attachments',
  'notes',
  'session',
  'account',
  'user',
] as const;

describe('Account Data Export & Cascade Account Deletion (ADR-005)', () => {
  const openDbs: TestD1Database[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('rejects unauthenticated requests to export and delete endpoints with 401 UNAUTHORIZED', async () => {
    const h = createHarness(openDbs);

    const exportRes = await h.request('/v1/account/export', { method: 'GET' });
    expect(exportRes.status).toBe(401);
    expect(((await exportRes.json()) as ApiErrorResponse).error.code).toBe('UNAUTHORIZED');

    const deleteRes = await h.request('/v1/account', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    expect(deleteRes.status).toBe(401);
    expect(((await deleteRes.json()) as ApiErrorResponse).error.code).toBe('UNAUTHORIZED');
  });

  it('exports complete user-scoped data (notes, tasks+subtasks, events, in-mind, tags, credits) with zero leaked secrets', async () => {
    const h = createHarness(openDbs, {
      fixedNow: new Date('2026-12-07T15:30:00.000Z'),
    });

    const seededA = await seedFullUserData(h.d1, {
      userId: 'user-a',
      email: 'alice@cedar.local',
      name: 'Alice Cedar',
      locale: 'es',
      timezone: 'America/Mexico_City',
    });
    await seedFullUserData(h.d1, {
      userId: 'user-b',
      email: 'bob@cedar.local',
      name: 'Bob Cedar',
      locale: 'en',
      timezone: 'UTC',
    });

    const res = await h.request('/v1/account/export', {
      method: 'GET',
      userId: 'user-a',
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="cedar-export.json"');

    const rawText = await res.text();
    const rawJson: unknown = JSON.parse(rawText);
    const bundle = AccountExportBundleSchema.parse(rawJson);

    expect(bundle.schemaVersion).toBe(1);
    expect(bundle.exportedAt).toBe('2026-12-07T15:30:00.000Z');
    expect(Object.keys(bundle.user).sort()).toEqual([
      'createdAt',
      'email',
      'id',
      'locale',
      'name',
      'timezone',
    ]);
    expect(bundle.user).toEqual({
      id: 'user-a',
      email: 'alice@cedar.local',
      name: 'Alice Cedar',
      locale: 'es',
      timezone: 'America/Mexico_City',
      createdAt: '2026-12-01T09:00:00.000Z',
    });

    // Notes: includes active & archived, excludes soft-deleted, includes tags & attachment metadata
    expect(bundle.notes.map((n) => n.id)).toEqual([seededA.noteId, seededA.archivedNoteId]);
    const activeNote = bundle.notes.find((n) => n.id === seededA.noteId);
    expect(activeNote?.tagSlugs).toEqual(['work']);
    expect(activeNote?.attachments).toHaveLength(1);
    expect(activeNote?.attachments?.[0]?.r2Key).toBe(seededA.attachmentR2Key);

    // Tasks with nested non-deleted subtasks
    expect(bundle.tasks).toHaveLength(1);
    expect(bundle.tasks[0]?.id).toBe(seededA.taskId);
    expect(bundle.tasks[0]?.subtasks).toHaveLength(1);
    expect(bundle.tasks[0]?.subtasks?.[0]?.id).toBe(seededA.subtaskId);

    // Calendar events, in-mind items, and tags (non-deleted only)
    expect(bundle.calendarEvents).toHaveLength(1);
    expect(bundle.calendarEvents[0]?.id).toBe(seededA.eventId);

    expect(bundle.inMindItems).toHaveLength(1);
    expect(bundle.inMindItems[0]?.id).toBe(seededA.inMindId);

    expect(bundle.tags).toHaveLength(1);
    expect(bundle.tags[0]?.id).toBe(seededA.tagId);
    expect(bundle.tags[0]?.slug).toBe('work');
    expect(bundle.tags[0]?.usageCount).toBe(1);

    // Credits summary populated accurately
    expect(bundle.credits).not.toBeNull();
    expect(bundle.credits?.planCode).toBe('beta_free');
    expect(bundle.credits?.periodYm).toBe('2026-12');
    expect(bundle.credits?.monthlyAllowance).toBe(100);
    expect(bundle.credits?.monthlyUsed).toBe(12);
    expect(bundle.credits?.monthlyRemaining).toBe(88);
    expect(bundle.credits?.topupBalance).toBe(25);
    expect(bundle.credits?.totalRemaining).toBe(113);
    expect(bundle.credits?.storageBytesUsed).toBe(4096);

    // Zero secrets/tokens and zero cross-user data leaked anywhere in serialized export
    const forbiddenSubstrings = [
      'secret-session-token',
      'secret-oauth-access',
      'secret-oauth-refresh',
      'secret-oauth-id',
      'secret-password-hash',
      'secret-verification-token',
      'secret-ext-cust',
      'secret-ext-sub',
      'enc-cal-access',
      'enc-cal-refresh',
      'enc-cal-disconnected',
      'secret-watch-hash',
      'secret-p256dh-key',
      'secret-push-auth',
      'password',
      'accessToken',
      'refreshToken',
      'idToken',
      'p256dh',
      'authKey',
      'user-b',
      'bob@cedar.local',
      seededA.deletedNoteId,
    ];
    for (const forbidden of forbiddenSubstrings) {
      expect(rawText).not.toContain(forbidden);
    }
  });

  it('returns credits: null without mutating billing tables when no credit balance exists, and 404 when account is missing', async () => {
    const h = createHarness(openDbs);
    const createdMs = Date.parse('2026-12-02T10:00:00.000Z');
    await h.d1
      .prepare(
        `INSERT INTO user (id, name, email, email_verified, locale, timezone, created_at, updated_at)
         VALUES ('user-fresh', 'Fresh User', 'fresh@cedar.local', 1, 'en', 'UTC', ?, ?)`,
      )
      .bind(createdMs, createdMs)
      .run();

    const freshRes = await h.request('/v1/account/export', {
      method: 'GET',
      userId: 'user-fresh',
    });
    expect(freshRes.status).toBe(200);
    const bundle = AccountExportBundleSchema.parse(await freshRes.json());
    expect(bundle.credits).toBeNull();
    expect(bundle.notes).toEqual([]);
    expect(bundle.tasks).toEqual([]);
    expect(bundle.calendarEvents).toEqual([]);
    expect(bundle.inMindItems).toEqual([]);
    expect(bundle.tags).toEqual([]);

    // Confirm GET /export did not lazily write billing rows
    expect(await countUserRows(h.d1, 'credit_balances', 'user-fresh')).toBe(0);
    expect(await countUserRows(h.d1, 'user_subscriptions', 'user-fresh')).toBe(0);

    // Non-existent account returns 404 NOT_FOUND
    const missingRes = await h.request('/v1/account/export', {
      method: 'GET',
      userId: 'missing-user',
    });
    expect(missingRes.status).toBe(404);
    expect(((await missingRes.json()) as ApiErrorResponse).error.code).toBe('NOT_FOUND');
  });

  it('rejects DELETE / when confirm is missing, false, wrong type, or body is invalid JSON', async () => {
    const h = createHarness(openDbs);
    await seedFullUserData(h.d1, {
      userId: 'user-safe',
      email: 'safe@cedar.local',
      name: 'Safe User',
    });

    const invalidPayloads: Array<{ body?: string; label: string }> = [
      { label: 'empty body' },
      { label: 'malformed JSON', body: '{not-json' },
      { label: 'empty object', body: JSON.stringify({}) },
      { label: 'confirm false', body: JSON.stringify({ confirm: false }) },
      { label: 'confirm string true', body: JSON.stringify({ confirm: 'true' }) },
      { label: 'confirm number 1', body: JSON.stringify({ confirm: 1 }) },
    ];

    for (const testCase of invalidPayloads) {
      const res = await h.request('/v1/account', {
        method: 'DELETE',
        userId: 'user-safe',
        headers: { 'content-type': 'application/json' },
        ...(testCase.body !== undefined ? { body: testCase.body } : {}),
      });
      expect(res.status, testCase.label).toBe(400);
      const err = (await res.json()) as ApiErrorResponse;
      expect(err.error.code, testCase.label).toBe('VALIDATION_ERROR');
    }

    // Account and data remain completely untouched
    expect(await countUserRows(h.d1, 'user', 'user-safe')).toBe(1);
    expect(await countUserRows(h.d1, 'notes', 'user-safe')).toBe(3);
  });

  it('cascades DELETE / across all D1 tables, paginated R2 objects, calendar tokens, and DO alarms while leaving other users untouched', async () => {
    const revokedCalls: Array<{ access: string; refresh: string | null }> = [];
    const revokeCalendarToken = vi.fn<RevokeCalendarTokenFn>(async (access, refresh) => {
      revokedCalls.push({ access, refresh });
    });

    const h = createHarness(openDbs, {
      fixedNow: new Date('2026-12-07T18:00:00.000Z'),
      revokeCalendarToken,
      listPageSize: 2, // Forces multi-page truncated R2 listing
    });

    const seededA = await seedFullUserData(h.d1, {
      userId: 'user-a',
      email: 'alice@cedar.local',
      name: 'Alice Cedar',
    });
    const seededB = await seedFullUserData(h.d1, {
      userId: 'user-b',
      email: 'bob@cedar.local',
      name: 'Bob Cedar',
    });
    const seededNeighbor = await seedFullUserData(h.d1, {
      userId: 'user-a-2',
      email: 'neighbor@cedar.local',
      name: 'Neighbor Cedar',
    });

    // Seed R2 objects for user-a (attachment + orphaned users/user-a/ + 3 paginated user-a/ keys)
    await h.r2.bucket.put(seededA.attachmentR2Key, 'png-bytes-a');
    await h.r2.bucket.put('users/user-a/notes/orphan/pending.webm', 'orphan-audio-a');
    await h.r2.bucket.put('user-a/legacy-1.bin', 'legacy-1');
    await h.r2.bucket.put('user-a/legacy-2.bin', 'legacy-2');
    await h.r2.bucket.put('user-a/legacy-3.bin', 'legacy-3');

    // Seed R2 objects for user-b and prefix-neighbor user-a-2 (must NOT be touched!)
    await h.r2.bucket.put(seededB.attachmentR2Key, 'png-bytes-b');
    await h.r2.bucket.put('user-b/keep.bin', 'keep-b');
    await h.r2.bucket.put(seededNeighbor.attachmentR2Key, 'png-bytes-neighbor');
    await h.r2.bucket.put('user-a-2/prefix-neighbor.bin', 'keep-neighbor');

    // Snapshot user-b and user-a-2 D1 counts before deletion
    const userBCountsBefore = new Map<string, number>();
    const neighborCountsBefore = new Map<string, number>();
    for (const table of USER_SCOPED_TABLES) {
      userBCountsBefore.set(table, await countUserRows(h.d1, table, 'user-b'));
      neighborCountsBefore.set(table, await countUserRows(h.d1, table, 'user-a-2'));
    }

    const res = await h.request('/v1/account', {
      method: 'DELETE',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('clear-site-data')).toBe('"cookies", "storage"');
    expect(res.headers.get('cache-control')).toBe('no-store');

    const result = AccountDeleteResultSchema.parse(await res.json());
    expect(result).toEqual({
      deleted: true,
      deletedAt: '2026-12-07T18:00:00.000Z',
      purgedR2Objects: 5,
      revokedConnections: 3,
    });

    // Verified multi-page pagination occurred for prefix `user-a/`
    const userAPrefixCalls = h.r2.listCalls.filter((call) => call.prefix === 'user-a/');
    expect(userAPrefixCalls.length).toBeGreaterThanOrEqual(2);
    expect(userAPrefixCalls[1]?.cursor).toBeDefined();

    // Verified calendar revocation called for ALL non-deleted connections regardless of status
    expect(revokeCalendarToken).toHaveBeenCalledTimes(3);
    expect(revokedCalls).toEqual([
      { access: 'enc-cal-access-1-user-a', refresh: 'enc-cal-refresh-1-user-a' },
      { access: 'enc-cal-access-2-user-a', refresh: null },
      { access: 'enc-cal-disconnected-user-a', refresh: null },
    ]);

    // Verified Durable Object full purgeAllState invoked for user-a
    expect(h.hub.getByName).toHaveBeenCalledWith('user-a');
    expect(h.hub.purgeAllState).toHaveBeenCalledTimes(1);

    // Verified ALL 23 user-scoped D1 tables + verification have 0 rows for user-a
    for (const table of USER_SCOPED_TABLES) {
      expect(await countUserRows(h.d1, table, 'user-a'), `table ${table}`).toBe(0);
    }
    const verifA = await h.d1
      .prepare('SELECT COUNT(*) AS count FROM verification WHERE identifier = ?')
      .bind('alice@cedar.local')
      .first<{ count: number }>();
    expect(Number(verifA?.count ?? 0)).toBe(0);

    // Verified ALL R2 keys for user-a were purged
    expect(h.r2.store.has(seededA.attachmentR2Key)).toBe(false);
    expect(h.r2.store.has('users/user-a/notes/orphan/pending.webm')).toBe(false);
    expect(h.r2.store.has('user-a/legacy-1.bin')).toBe(false);
    expect(h.r2.store.has('user-a/legacy-2.bin')).toBe(false);
    expect(h.r2.store.has('user-a/legacy-3.bin')).toBe(false);

    // Verified user-b and prefix-neighbor user-a-2 D1 rows are 100% untouched
    for (const table of USER_SCOPED_TABLES) {
      expect(await countUserRows(h.d1, table, 'user-b'), `user-b ${table}`).toBe(
        userBCountsBefore.get(table),
      );
      expect(await countUserRows(h.d1, table, 'user-a-2'), `user-a-2 ${table}`).toBe(
        neighborCountsBefore.get(table),
      );
    }
    const verifB = await h.d1
      .prepare('SELECT COUNT(*) AS count FROM verification WHERE identifier = ?')
      .bind('bob@cedar.local')
      .first<{ count: number }>();
    expect(Number(verifB?.count ?? 0)).toBe(1);

    // Verified user-b and prefix-neighbor user-a-2 R2 objects are 100% untouched
    expect(h.r2.store.has(seededB.attachmentR2Key)).toBe(true);
    expect(h.r2.store.has('user-b/keep.bin')).toBe(true);
    expect(h.r2.store.has(seededNeighbor.attachmentR2Key)).toBe(true);
    expect(h.r2.store.has('user-a-2/prefix-neighbor.bin')).toBe(true);

    // Global plan definitions remain intact
    const planCount = await h.d1
      .prepare('SELECT COUNT(*) AS count FROM plan_definitions')
      .first<{ count: number }>();
    expect(Number(planCount?.count ?? 0)).toBe(2);

    // Subsequent export for deleted account returns 404 NOT_FOUND
    const exportAfterDelete = await h.request('/v1/account/export', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(exportAfterDelete.status).toBe(404);
  });

  it('continues cascade deletion best-effort when calendar revocation or DO alarm cancellation fails or is absent', async () => {
    let callIndex = 0;
    const flakyRevoke: RevokeCalendarTokenFn = async () => {
      callIndex += 1;
      if (callIndex === 1) {
        throw new Error('Upstream OAuth revoke timeout');
      }
    };

    const h = createHarness(openDbs, {
      fixedNow: new Date('2026-12-07T19:00:00.000Z'),
      cancelError: new Error('Durable Object temporarily unavailable'),
    });

    await seedFullUserData(h.d1, {
      userId: 'user-flaky',
      email: 'flaky@cedar.local',
      name: 'Flaky Test User',
    });
    await h.r2.bucket.put('user-flaky/temp.bin', 'temp');

    const result = await deleteAccountCascade(h.env, 'user-flaky', {
      revokeCalendarToken: flakyRevoke,
      now: () => new Date('2026-12-07T19:00:00.000Z'),
    });

    // First revocation threw, remaining 2 non-deleted connections succeeded -> count is 2, and full purge completed!
    expect(result.deleted).toBe(true);
    expect(result.revokedConnections).toBe(2);
    expect(result.purgedR2Objects).toBe(2); // 1 from note_attachments + 1 under user-flaky/
    expect(await countUserRows(h.d1, 'user', 'user-flaky')).toBe(0);
    expect(h.r2.store.size).toBe(0);

    // Also works cleanly when USER_HUB lacks purgeAllState & cancelAllAlarms and revokeCalendarToken is omitted
    const hMinimal = createHarness(openDbs, {
      exposePurgeAllState: false,
      exposeCancelAllAlarms: false,
    });
    await seedFullUserData(hMinimal.d1, {
      userId: 'user-minimal',
      email: 'minimal@cedar.local',
      name: 'Minimal Test User',
    });

    const minimalResult = await deleteAccountCascade(hMinimal.env, 'user-minimal');
    expect(minimalResult.deleted).toBe(true);
    expect(minimalResult.revokedConnections).toBe(0);
    expect(await countUserRows(hMinimal.d1, 'user', 'user-minimal')).toBe(0);
  });

  it('executes D1 cascade deletion BEFORE R2 purge, preserves R2 on D1 failure, and closes UserHub sockets with 4401', async () => {
    const h = createHarness(openDbs, {
      fixedNow: new Date('2026-12-07T20:00:00.000Z'),
    });
    const seeded = await seedFullUserData(h.d1, {
      userId: 'user-order',
      email: 'order@cedar.local',
      name: 'Order User',
    });
    await h.r2.bucket.put(seeded.attachmentR2Key, 'media-bytes');
    await h.r2.bucket.put('user-order/extra.bin', 'extra-bytes');

    const callOrder: string[] = [];
    const closeWebSockets = vi.fn(async (_reason?: string, _code?: number) => ({ closedCount: 2 }));
    const cancelAllAlarms = vi.fn(async () => ({ cancelledCount: 1 }));
    const hubBinding = {
      getByName: vi.fn(() => ({
        cancelAllAlarms,
        closeWebSockets,
      })),
    } as unknown as AppEnv['USER_HUB'];

    const originalBatch = h.d1.batch.bind(h.d1);
    const wrappedD1 = new Proxy(h.d1, {
      get(target, prop, receiver) {
        if (prop === 'batch') {
          return async (statements: D1PreparedStatement[]) => {
            callOrder.push('d1.batch');
            return originalBatch(statements);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as D1Database;

    const originalDelete = h.r2.bucket.delete.bind(h.r2.bucket);
    const wrappedR2 = new Proxy(h.r2.bucket, {
      get(target, prop, receiver) {
        if (prop === 'delete') {
          return async (keys: string | string[]) => {
            callOrder.push('r2.delete');
            return originalDelete(keys);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as R2Bucket;

    const result = await deleteAccountCascade(
      {
        DB: wrappedD1,
        MEDIA_BUCKET: wrappedR2,
        USER_HUB: hubBinding,
      },
      'user-order',
    );

    expect(result.deleted).toBe(true);
    expect(result.purgedR2Objects).toBe(2);
    expect(callOrder).toEqual(['d1.batch', 'r2.delete']);
    expect(closeWebSockets).toHaveBeenCalledWith('Account deleted', 4401);

    // If D1 batch fails, R2 objects MUST NOT be deleted while the account still exists
    const hFail = createHarness(openDbs);
    const seededFail = await seedFullUserData(hFail.d1, {
      userId: 'user-d1-fail',
      email: 'd1fail@cedar.local',
      name: 'D1 Fail User',
    });
    await hFail.r2.bucket.put(seededFail.attachmentR2Key, 'must-survive');

    const failingD1 = new Proxy(hFail.d1, {
      get(target, prop, receiver) {
        if (prop === 'batch') {
          return async () => {
            throw new Error('D1 outage during cascade delete');
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as D1Database;

    await expect(
      deleteAccountCascade(
        {
          DB: failingD1,
          MEDIA_BUCKET: hFail.r2.bucket,
          USER_HUB: hFail.hub.binding,
        },
        'user-d1-fail',
      ),
    ).rejects.toThrow('D1 outage during cascade delete');

    expect(hFail.r2.deleteCalls).toHaveLength(0);
    expect(hFail.r2.store.has(seededFail.attachmentR2Key)).toBe(true);
    expect(await countUserRows(hFail.d1, 'user', 'user-d1-fail')).toBe(1);
  });

  it('bounds export rows & bytes (X-Cedar-Export-Truncated, 413 on maxBytes) and excludes subtasks of soft-deleted tasks', async () => {
    expect(MAX_EXPORT_NOTES).toBe(5_000);
    expect(MAX_EXPORT_ATTACHMENTS).toBe(10_000);
    expect(MAX_EXPORT_NOTE_TAGS).toBe(25_000);
    expect(MAX_EXPORT_TASKS).toBe(10_000);
    expect(MAX_EXPORT_SUBTASKS).toBe(25_000);
    expect(MAX_EXPORT_CALENDAR_EVENTS).toBe(10_000);
    expect(MAX_EXPORT_IN_MIND_ITEMS).toBe(5_000);
    expect(MAX_EXPORT_TAGS).toBe(2_000);
    expect(MAX_EXPORT_BYTES).toBe(20 * 1024 * 1024);

    // 1. Custom limits: { notes: 2 } triggers truncation + X-Cedar-Export-Truncated: true
    const hTruncated = createHarness(openDbs, {
      fixedNow: new Date('2026-12-08T10:00:00.000Z'),
      exportLimits: { notes: 2 },
    });
    const seeded = await seedFullUserData(hTruncated.d1, {
      userId: 'user-bounds',
      email: 'bounds@cedar.local',
      name: 'Bounds User',
    });

    // Add a 3rd active note (seedFullUserData creates 2 active notes + 1 deleted note)
    const iso = '2026-12-06T14:00:00.000Z';
    await hTruncated.d1
      .prepare(
        `INSERT INTO notes (
           id, user_id, title, body, capture_type, ai_enabled, ai_status,
           pinned, archived, version, sync_seq, created_at, updated_at, deleted_at
         ) VALUES ('note-extra-3', 'user-bounds', 'Third active note', 'Third note body', 'text', 0, 'none', 0, 0, 1, 21, ?, ?, NULL)`,
      )
      .bind(iso, iso)
      .run();

    // Seed an active (deleted_at IS NULL) subtask belonging to the soft-deleted task `task-deleted-user-bounds`
    await hTruncated.d1
      .prepare(
        `INSERT INTO subtasks (
           id, task_id, user_id, title, completed, sort_order, version, sync_seq,
           created_at, updated_at, deleted_at
         ) VALUES ('subtask-orphan-deleted-parent', 'task-deleted-user-bounds', 'user-bounds', 'Orphan subtask from deleted task', 0, 0, 1, 22, ?, ?, NULL)`,
      )
      .bind(iso, iso)
      .run();

    const truncatedRes = await hTruncated.request('/v1/account/export', {
      method: 'GET',
      userId: 'user-bounds',
    });
    expect(truncatedRes.status).toBe(200);
    expect(truncatedRes.headers.get('x-cedar-export-truncated')).toBe('true');

    const truncatedText = await truncatedRes.text();
    const truncatedBundle = AccountExportBundleSchema.parse(JSON.parse(truncatedText));
    expect(truncatedBundle.schemaVersion).toBe(1);
    expect(truncatedBundle.notes).toHaveLength(2);
    expect(truncatedBundle.notes.map((n) => n.id)).toEqual([seeded.noteId, seeded.archivedNoteId]);

    // Subtask whose parent task is soft-deleted MUST be excluded from export
    expect(truncatedBundle.tasks).toHaveLength(1);
    expect(truncatedBundle.tasks[0]?.subtasks?.map((s) => s.id)).toEqual([seeded.subtaskId]);
    expect(truncatedText).not.toContain('subtask-orphan-deleted-parent');
    expect(truncatedText).not.toContain('Orphan subtask from deleted task');

    // Without exceeding limits, X-Cedar-Export-Truncated is NOT set and all 3 active notes export cleanly
    const fullMeta = await exportAccountDataWithMeta(hTruncated.env, 'user-bounds', {
      now: () => new Date('2026-12-08T10:00:00.000Z'),
    });
    expect(fullMeta.truncated).toBe(false);
    expect(fullMeta.bundle.notes).toHaveLength(3);

    const hUntruncated = createHarness(openDbs, {
      fixedNow: new Date('2026-12-08T10:00:00.000Z'),
    });
    await seedFullUserData(hUntruncated.d1, {
      userId: 'user-clean',
      email: 'clean@cedar.local',
      name: 'Clean User',
    });
    const untruncatedRes = await hUntruncated.request('/v1/account/export', {
      method: 'GET',
      userId: 'user-clean',
    });
    expect(untruncatedRes.status).toBe(200);
    expect(untruncatedRes.headers.get('x-cedar-export-truncated')).toBeNull();

    // 2. Exceeding maxBytes throws 413 VALIDATION_ERROR in service and returns 413 on HTTP route
    const tooLargePromise = exportAccountDataWithMeta(hTruncated.env, 'user-bounds', {
      limits: { maxBytes: 512 },
    });
    await expect(tooLargePromise).rejects.toBeInstanceOf(AccountError);
    await expect(tooLargePromise).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 413,
      message: 'Account export exceeds maximum single-request size',
    });

    const hTooLarge = createHarness(openDbs, {
      fixedNow: new Date('2026-12-08T10:00:00.000Z'),
      exportLimits: { maxBytes: 512 },
    });
    await seedFullUserData(hTooLarge.d1, {
      userId: 'user-large',
      email: 'large@cedar.local',
      name: 'Large User',
    });
    await hTooLarge.d1
      .prepare('UPDATE notes SET body = ? WHERE id = ?')
      .bind('x'.repeat(2_048), 'note-active-user-large')
      .run();

    const tooLargeRes = await hTooLarge.request('/v1/account/export', {
      method: 'GET',
      userId: 'user-large',
    });
    expect(tooLargeRes.status).toBe(413);
    const tooLargeErr = (await tooLargeRes.json()) as ApiErrorResponse;
    expect(tooLargeErr.error.code).toBe('VALIDATION_ERROR');
    expect(tooLargeErr.error.message).toBe('Account export exceeds maximum single-request size');

    // Also verify orphan subtask of soft-deleted task does not inflate byte budget into a false 413
    const hOrphanBudget = createHarness(openDbs, {
      fixedNow: new Date('2026-12-08T10:00:00.000Z'),
    });
    await seedFullUserData(hOrphanBudget.d1, {
      userId: 'user-orphan-budget',
      email: 'orphan-budget@cedar.local',
      name: 'Orphan Budget User',
    });
    await hOrphanBudget.d1
      .prepare(
        `INSERT INTO subtasks (
           id, task_id, user_id, title, completed, sort_order, version, sync_seq,
           created_at, updated_at, deleted_at
         ) VALUES ('subtask-huge-orphan', 'task-deleted-user-orphan-budget', 'user-orphan-budget', ?, 0, 0, 1, 25, ?, ?, NULL)`,
      )
      .bind('z'.repeat(10_000), iso, iso)
      .run();

    const orphanBudgetResult = await exportAccountDataWithMeta(
      hOrphanBudget.env,
      'user-orphan-budget',
      { limits: { maxBytes: 4_096 } },
    );
    expect(orphanBudgetResult.truncated).toBe(false);
    expect(JSON.stringify(orphanBudgetResult.bundle)).not.toContain('subtask-huge-orphan');
  });

  it('wipes verification rows by value = userId (reset-password / delete-account tokens) and stops Google watch channels (including needs_reauth/error & expired tokens) BEFORE revoking tokens', async () => {
    const tokenKey = 'cedar-account-watch-test-encryption-key-32-chars';
    const fixedNow = new Date('2026-12-08T12:00:00.000Z');
    const callOrder: string[] = [];

    const stopWatch = vi.fn(
      async (
        conn: { id: string; accessToken: string },
        input: { channelId: string; resourceId: string },
      ) => {
        callOrder.push(`stopWatch:${conn.id}:${conn.accessToken}:${input.channelId}`);
        if (conn.id === 'conn-error-watch') {
          throw new Error('Google watch endpoint 500');
        }
      },
    );
    const revokeToken = vi.fn(async (token: string) => {
      callOrder.push(`revokeToken:${token}`);
    });
    const mockGoogleAdapter = {
      providerId: 'google' as const,
      stopWatch,
      revokeToken,
    } as unknown as GoogleCalendarAdapter;

    const refreshFetch = vi.fn(async () => {
      callOrder.push('refreshToken');
      return new Response(
        JSON.stringify({
          access_token: 'fresh-access-for-watch',
          expires_in: 3600,
          token_type: 'Bearer',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const h = createHarness(openDbs, {
      fixedNow,
      googleAdapter: mockGoogleAdapter,
      fetch: refreshFetch,
      envOverrides: {
        TOKEN_ENCRYPTION_KEY: tokenKey,
        GOOGLE_CLIENT_ID: 'google-client-id',
        GOOGLE_CLIENT_SECRET: 'google-client-secret',
      },
    });

    await seedFullUserData(h.d1, {
      userId: 'user-gdpr',
      email: 'gdpr@cedar.local',
      name: 'GDPR User',
      includeMultipleConnections: false,
    });
    await seedFullUserData(h.d1, {
      userId: 'user-other',
      email: 'other@cedar.local',
      name: 'Other User',
      includeMultipleConnections: false,
    });

    // Clear seeded default connection for user-gdpr and insert real AES-GCM encrypted Google connections
    await h.d1
      .prepare('DELETE FROM calendar_connections WHERE user_id = ?')
      .bind('user-gdpr')
      .run();

    const iso = '2026-12-08T10:00:00.000Z';
    const isoSecond = '2026-12-08T10:01:00.000Z';
    const expiredIso = '2026-12-08T11:00:00.000Z';
    const validIso = '2026-12-08T14:00:00.000Z';

    const encExpiredAccess = await encryptSecretToken('stale-access-1', tokenKey);
    const encRefresh1 = await encryptSecretToken('refresh-token-1', tokenKey);
    const encValidAccess = await encryptSecretToken('valid-access-2', tokenKey);
    const encRefresh2 = await encryptSecretToken('refresh-token-2', tokenKey);
    const encSoftDeletedAccess = await encryptSecretToken('soft-deleted-access', tokenKey);

    // 1. needs_reauth connection with expired access token + active watch channel -> refreshes token, stops watch, then revokes refresh token
    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_calendar_id,
           access_token_encrypted, refresh_token_encrypted, token_expires_at,
           watch_channel_id, watch_resource_id, status, created_at, updated_at, deleted_at
         ) VALUES ('conn-reauth-watch', 'user-gdpr', 'google', 'primary', ?, ?, ?, 'chan-reauth', 'res-reauth', 'needs_reauth', ?, ?, NULL)`,
      )
      .bind(encExpiredAccess, encRefresh1, expiredIso, iso, iso)
      .run();

    // 2. error connection with valid access token + active watch channel where stopWatch throws -> STILL revokes token!
    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_calendar_id,
           access_token_encrypted, refresh_token_encrypted, token_expires_at,
           watch_channel_id, watch_resource_id, status, created_at, updated_at, deleted_at
         ) VALUES ('conn-error-watch', 'user-gdpr', 'google', 'work', ?, ?, ?, 'chan-error', 'res-error', 'error', ?, ?, NULL)`,
      )
      .bind(encValidAccess, encRefresh2, validIso, isoSecond, isoSecond)
      .run();

    // 3. Soft-deleted connection should NOT be revoked again
    await h.d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, external_calendar_id,
           access_token_encrypted, status, created_at, updated_at, deleted_at
         ) VALUES ('conn-soft-del', 'user-gdpr', 'google', 'old', ?, 'disconnected', ?, ?, ?)`,
      )
      .bind(encSoftDeletedAccess, iso, iso, iso)
      .run();

    // Seed password-reset and delete-account verification rows keyed by value = userId (identifier != email)
    const nowMs = fixedNow.getTime();
    await h.d1
      .prepare(
        `INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at)
         VALUES
           ('verif-reset-gdpr', 'reset-password:tok-1', 'user-gdpr', ?, ?, ?),
           ('verif-del-gdpr', 'delete-account:tok-2', 'user-gdpr', ?, ?, ?),
           ('verif-reset-other', 'reset-password:tok-3', 'user-other', ?, ?, ?)`,
      )
      .bind(
        nowMs + 3_600_000,
        nowMs,
        nowMs,
        nowMs + 3_600_000,
        nowMs,
        nowMs,
        nowMs + 3_600_000,
        nowMs,
        nowMs,
      )
      .run();

    const res = await h.request('/v1/account', {
      method: 'DELETE',
      userId: 'user-gdpr',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    expect(res.status).toBe(200);
    const result = AccountDeleteResultSchema.parse(await res.json());
    expect(result.revokedConnections).toBe(2);

    // Watch teardown occurred BEFORE token revocation for BOTH needs_reauth (with token refresh) and error connections
    expect(callOrder).toEqual([
      'refreshToken',
      'stopWatch:conn-reauth-watch:fresh-access-for-watch:chan-reauth',
      'revokeToken:refresh-token-1',
      'stopWatch:conn-error-watch:valid-access-2:chan-error',
      'revokeToken:refresh-token-2',
    ]);
    expect(h.hub.purgeAllState).toHaveBeenCalledTimes(1);

    // ALL verification rows for user-gdpr (both identifier=email AND value=userId) were wiped
    const gdprVerifs = await h.d1
      .prepare('SELECT COUNT(*) AS count FROM verification WHERE identifier = ? OR value = ?')
      .bind('gdpr@cedar.local', 'user-gdpr')
      .first<{ count: number }>();
    expect(Number(gdprVerifs?.count ?? 0)).toBe(0);

    // Other user's verification rows (both email and value=user-other) remain intact
    const otherVerifs = await h.d1
      .prepare('SELECT COUNT(*) AS count FROM verification WHERE identifier = ? OR value = ?')
      .bind('other@cedar.local', 'user-other')
      .first<{ count: number }>();
    expect(Number(otherVerifs?.count ?? 0)).toBe(2);
  });
});
