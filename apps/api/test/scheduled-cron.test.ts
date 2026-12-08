import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppEnv } from '../src/env';
import { createCreditsService } from '../src/modules/credits';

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

import worker from '../src/index';

describe('Worker scheduled() cron maintenance', () => {
  const openDbs: TestD1Database[] = [];

  function openDb(): TestD1Database {
    const d1 = createTestD1();
    openDbs.push(d1);
    return d1;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('cleans expired pending attachments and refunds stale reserved credit entries (>5m) with stuck note rollback', async () => {
    const d1 = openDb();
    const nowMs = Date.now();
    const oldIso = '2026-12-08T10:00:00.000Z';
    const recentIso = '2026-12-08T10:25:00.000Z';
    const cronNow = new Date('2026-12-08T10:28:00.000Z');

    await d1
      .prepare(
        `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
         VALUES ('user-cron', 'Cron User', 'cron@cedar.local', 1, ?, ?)`,
      )
      .bind(nowMs, nowMs)
      .run();

    await d1
      .prepare(
        `INSERT INTO notes (id, user_id, title, body, ai_status, created_at, updated_at)
         VALUES ('note-cron-stuck', 'user-cron', 'Stuck note', 'Body', 'processing', ?, ?)`,
      )
      .bind(oldIso, oldIso)
      .run();

    // Seed 1 expired pending attachment (28m old > 20m TTL) and 1 fresh pending attachment (3m old)
    await d1
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key, upload_status, created_at, updated_at
         ) VALUES
         ('att-expired', 'note-cron-stuck', 'user-cron', 'image', 'image/png', 'old.png', 2048, 'users/user-cron/notes/note-cron-stuck/old.png', 'pending', ?, ?),
         ('att-fresh', 'note-cron-stuck', 'user-cron', 'image', 'image/png', 'fresh.png', 2048, 'users/user-cron/notes/note-cron-stuck/fresh.png', 'pending', ?, ?)`,
      )
      .bind(oldIso, oldIso, recentIso, recentIso)
      .run();

    // Seed 1 stale reserved credit reservation (28m old > 5m) and 1 fresh reservation (3m old)
    const creditsService = createCreditsService(d1);
    const staleRes = await creditsService.reserveCredits({
      userId: 'user-cron',
      actionType: 'text_extract',
      requiredCredits: 5,
      noteId: 'note-cron-stuck',
      now: new Date(oldIso),
    });
    const freshRes = await creditsService.reserveCredits({
      userId: 'user-cron',
      actionType: 'text_extract',
      requiredCredits: 2,
      now: new Date(recentIso),
    });
    expect(staleRes.ok && freshRes.ok).toBe(true);

    const deletedKeys: string[] = [];
    const mediaBucket = {
      delete: vi.fn(async (keys: string | string[]) => {
        deletedKeys.push(...(Array.isArray(keys) ? keys : [keys]));
      }),
    } as unknown as R2Bucket;

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const waitUntilPromises: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    const controller = {
      cron: '*/5 * * * *',
      scheduledTime: cronNow.getTime(),
      noRetry() {},
    } as unknown as ScheduledController;

    const env = {
      DB: d1,
      MEDIA_BUCKET: mediaBucket,
      APP_ENV: 'development',
      API_URL: 'http://localhost:8787',
      WEB_URL: 'http://localhost:5173',
      AI_PRIMARY_MODEL: 'deepseek/deepseek-v4.1-flash',
      AI_FALLBACK_MODEL: 'anthropic/claude-haiku-5.5',
      BETTER_AUTH_SECRET: 'test-secret-012345678901234567890123456789',
      TOKEN_ENCRYPTION_KEY: '',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      OPENROUTER_API_KEY: '',
      TURNSTILE_SECRET_KEY: '',
      VAPID_PUBLIC_KEY: '',
      VAPID_PRIVATE_KEY: '',
      VAPID_SUBJECT: '',
    } as unknown as AppEnv;

    await worker.scheduled(controller, env, ctx);
    await Promise.all(waitUntilPromises);

    expect(deletedKeys).toEqual(['users/user-cron/notes/note-cron-stuck/old.png']);

    const expiredAtt = await d1
      .prepare('SELECT upload_status, deleted_at FROM note_attachments WHERE id = ?')
      .bind('att-expired')
      .first<{ upload_status: string; deleted_at: string | null }>();
    expect(expiredAtt?.upload_status).toBe('failed');
    expect(expiredAtt?.deleted_at).not.toBeNull();

    const freshAtt = await d1
      .prepare('SELECT upload_status, deleted_at FROM note_attachments WHERE id = ?')
      .bind('att-fresh')
      .first<{ upload_status: string; deleted_at: string | null }>();
    expect(freshAtt?.upload_status).toBe('pending');
    expect(freshAtt?.deleted_at).toBeNull();

    // Stale 5 credits refunded; fresh 2 credits remain reserved -> 98 remaining
    const summaryAfter = await creditsService.getCreditSummary('user-cron', cronNow);
    expect(summaryAfter.totalRemaining).toBe(98);

    // Stuck processing note reset to failed
    const noteAfter = await d1
      .prepare('SELECT ai_status, ai_error_code FROM notes WHERE id = ?')
      .bind('note-cron-stuck')
      .first<{ ai_status: string; ai_error_code: string | null }>();
    expect(noteAfter).toEqual({ ai_status: 'failed', ai_error_code: 'INTERNAL_ERROR' });

    // Structured cron summary logged both maintenance sweeps
    const loggedJson = JSON.parse(String(infoSpy.mock.calls[0]?.[0] ?? '{}')) as {
      pendingAttachments?: { cleaned: number; r2Deleted: number };
      staleCreditReservations?: { refunded: number; notesReset: number };
    };
    expect(loggedJson.pendingAttachments).toMatchObject({ cleaned: 1, r2Deleted: 1 });
    expect(loggedJson.staleCreditReservations).toMatchObject({ refunded: 1, notesReset: 1 });
  });
});
