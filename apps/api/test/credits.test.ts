import {
  ApiErrorResponseSchema,
  CreditLedgerEntrySchema,
  CreditSummarySchema,
  PLAN_DEFAULTS,
} from '@cedar/domain';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppContextEnv, AppEnv } from '../src/env';
import {
  InvalidLedgerCursorError,
  createCreditsRoutes,
  createCreditsService,
  getCurrentPeriodYm,
} from '../src/modules/credits';
import { sweepStaleCreditReservations } from '../src/modules/credits/service';

const BYTES_PER_MB = 1024 * 1024;
const BETA_FREE_STORAGE_LIMIT = PLAN_DEFAULTS.beta_free.maxStorageMb * BYTES_PER_MB;

describe('Cedar server-side credits engine and Hono routes', () => {
  const openDbs: TestD1Database[] = [];

  function openDb(): TestD1Database {
    const d1 = createTestD1();
    openDbs.push(d1);
    return d1;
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

  async function seedNote(d1: TestD1Database, noteId: string, userId: string): Promise<void> {
    const nowIso = '2026-12-06T12:00:00.000Z';
    await d1
      .prepare(
        `INSERT INTO notes (id, user_id, title, body, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(noteId, userId, 'Sample note', 'Plan weekly priorities', nowIso, nowIso)
      .run();
  }

  function createMountedApp(d1: TestD1Database, authenticatedUserId?: string) {
    const app = new Hono<AppContextEnv>();
    app.use('*', async (c, next) => {
      c.set('requestId', 'req-credits-test');
      if (authenticatedUserId !== undefined) {
        c.set('userId', authenticatedUserId);
      }
      await next();
    });
    app.route('/v1/credits', createCreditsRoutes());

    const env = { DB: d1 } as unknown as AppEnv;
    return {
      request: (path: string, init?: RequestInit) =>
        app.fetch(new Request(`http://localhost${path}`, init), env),
    };
  }

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('formats UTC billing periods as YYYY-MM', () => {
    expect(getCurrentPeriodYm(new Date('2026-01-01T00:00:00.000Z'))).toBe('2026-01');
    expect(getCurrentPeriodYm(new Date('2026-12-31T23:59:59.999Z'))).toBe('2026-12');
    expect(getCurrentPeriodYm(new Date('2027-07-15T18:30:00.000Z'))).toBe('2027-07');
  });

  it('auto-provisions beta_free (100 credits, 150 MB) idempotently and carries over topup and storage across months', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-provision', 'provision@cedar.local');

    // Even if plan_definitions were cleared, ensureUserBillingState seeds defaults idempotently.
    await d1.prepare('DELETE FROM plan_definitions').run();

    const service = createCreditsService(d1);
    const decDate = new Date('2026-12-15T10:00:00.000Z');

    const state1 = await service.ensureUserBillingState('user-provision', decDate);
    const state2 = await service.ensureUserBillingState('user-provision', decDate);

    expect(state1.plan).toEqual(PLAN_DEFAULTS.beta_free);
    expect(state1.subscription.planCode).toBe('beta_free');
    expect(state1.subscription.status).toBe('active');
    expect(state1.balance.periodYm).toBe('2026-12');
    expect(state1.balance.monthlyAllowance).toBe(100);
    expect(state1.balance.monthlyUsed).toBe(0);
    expect(state1.balance.topupBalance).toBe(0);
    expect(state1.balance.storageBytesUsed).toBe(0);
    expect(state2.balance.monthlyAllowance).toBe(100);

    const summaryDec = CreditSummarySchema.parse(
      await service.getCreditSummary('user-provision', decDate),
    );
    expect(summaryDec).toEqual({
      planCode: 'beta_free',
      periodYm: '2026-12',
      monthlyAllowance: 100,
      monthlyUsed: 0,
      monthlyRemaining: 100,
      topupBalance: 0,
      totalRemaining: 100,
      storageBytesUsed: 0,
      storageLimitBytes: BETA_FREE_STORAGE_LIMIT,
      maxCalendars: 1,
      maxVoiceSecondsPerNote: 300,
      resetAt: '2027-01-01T00:00:00.000Z',
    });

    // Consume monthly credits, grant topup credits, and record storage usage in December
    await d1
      .prepare(
        `UPDATE credit_balances
         SET monthly_used = 70, topup_balance = 45, storage_bytes_used = 12345678
         WHERE user_id = ? AND period_ym = ?`,
      )
      .bind('user-provision', '2026-12')
      .run();

    // Roll into January 2027: monthly allowance resets to 100/0, while topup & storage carry over
    const janDate = new Date('2027-01-02T08:00:00.000Z');
    const summaryJan = CreditSummarySchema.parse(
      await service.getCreditSummary('user-provision', janDate),
    );
    expect(summaryJan).toEqual({
      planCode: 'beta_free',
      periodYm: '2027-01',
      monthlyAllowance: 100,
      monthlyUsed: 0,
      monthlyRemaining: 100,
      topupBalance: 45,
      totalRemaining: 145,
      storageBytesUsed: 12345678,
      storageLimitBytes: BETA_FREE_STORAGE_LIMIT,
      maxCalendars: 1,
      maxVoiceSecondsPerNote: 300,
      resetAt: '2027-02-01T00:00:00.000Z',
    });
  });

  it('provisions pro plan entitlements (2000 credits, 5120 MB) when user subscription is pro', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-pro', 'pro@cedar.local');

    const now = new Date('2026-12-06T12:00:00.000Z');
    await d1
      .prepare(
        `INSERT INTO user_subscriptions (
           user_id, plan_code, status, current_period_start, current_period_end, created_at, updated_at
         ) VALUES (?, 'pro', 'active', ?, ?, ?, ?)`,
      )
      .bind(
        'user-pro',
        '2026-12-01T00:00:00.000Z',
        '2027-01-01T00:00:00.000Z',
        now.toISOString(),
        now.toISOString(),
      )
      .run();

    const service = createCreditsService(d1);
    const summary = CreditSummarySchema.parse(await service.getCreditSummary('user-pro', now));
    expect(summary.planCode).toBe('pro');
    expect(summary.monthlyAllowance).toBe(2000);
    expect(summary.totalRemaining).toBe(2000);
    expect(summary.storageLimitBytes).toBe(5120 * BYTES_PER_MB);
    expect(summary.maxCalendars).toBe(5);
  });

  it('reserves monthly credits first, spills remainder into topup_balance, and rejects overspend without negative balance', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-spend', 'spend@cedar.local');
    await seedNote(d1, 'note-1', 'user-spend');

    const service = createCreditsService(d1);
    const now = new Date('2026-12-06T12:00:00.000Z');
    await service.ensureUserBillingState('user-spend', now);

    // Seed 95 monthly used (5 monthly remaining) + 12 topup credits = 17 total remaining
    await d1
      .prepare(
        `UPDATE credit_balances
         SET monthly_used = 95, topup_balance = 12
         WHERE user_id = ? AND period_ym = ?`,
      )
      .bind('user-spend', '2026-12')
      .run();

    // 1. Reserve 3 credits purely from monthly allowance
    const r1 = await service.reserveCredits({
      userId: 'user-spend',
      actionType: 'voice_stt',
      requiredCredits: 3,
      noteId: 'note-1',
      modelId: 'whisper-v3-turbo',
      now,
    });
    expect(r1).toMatchObject({
      ok: true,
      periodYm: '2026-12',
      deductedFromMonthly: 3,
      deductedFromTopup: 0,
      remainingCredits: 14,
      monthlyRemaining: 2,
      topupBalance: 12,
    });

    // 2. Reserve 6 credits via reserveActionCredits (3 images = 6 credits): spills 2 monthly + 4 topup
    const r2 = await service.reserveActionCredits({
      userId: 'user-spend',
      calculation: { actionType: 'image_vision', imageCount: 3 },
      noteId: 'note-1',
      modelId: 'vision-fast',
      now: new Date('2026-12-06T12:01:00.000Z'),
    });
    expect(r2).toMatchObject({
      ok: true,
      periodYm: '2026-12',
      deductedFromMonthly: 2,
      deductedFromTopup: 4,
      remainingCredits: 8,
      monthlyRemaining: 0,
      topupBalance: 8,
    });

    // 3. Reserve 8 credits purely from topup_balance -> drains balance to exact 0
    const r3 = await service.reserveCredits({
      userId: 'user-spend',
      actionType: 'pdf_scanned',
      requiredCredits: 8,
      now: new Date('2026-12-06T12:02:00.000Z'),
    });
    expect(r3).toMatchObject({
      ok: true,
      deductedFromMonthly: 0,
      deductedFromTopup: 8,
      remainingCredits: 0,
      monthlyRemaining: 0,
      topupBalance: 0,
    });

    // 4. Attempting to reserve 1 more credit fails cleanly with INSUFFICIENT_CREDITS
    const r4 = await service.reserveCredits({
      userId: 'user-spend',
      actionType: 'text_extract',
      requiredCredits: 1,
      now: new Date('2026-12-06T12:03:00.000Z'),
    });
    expect(r4).toEqual({
      ok: false,
      code: 'INSUFFICIENT_CREDITS',
      periodYm: '2026-12',
      remainingCredits: 0,
      monthlyRemaining: 0,
      topupBalance: 0,
    });

    // Verify DB row never went negative and only the 3 successful ledger entries exist
    const summary = await service.getCreditSummary('user-spend', now);
    expect(summary.monthlyUsed).toBe(100);
    expect(summary.monthlyRemaining).toBe(0);
    expect(summary.topupBalance).toBe(0);
    expect(summary.totalRemaining).toBe(0);

    const ledger = await service.getCreditLedger('user-spend');
    expect(ledger.items).toHaveLength(3);
    expect(ledger.items.every((entry) => entry.status === 'reserved')).toBe(true);
    expect(ledger.items.map((entry) => entry.creditsDelta)).toEqual([-8, -6, -3]);
  });

  it('prevents overspend under concurrency burst (15 x 10-credit parallel reservations against 100 credits)', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-burst', 'burst@cedar.local');

    const service = createCreditsService(d1);
    const now = new Date('2026-12-06T12:00:00.000Z');

    const results = await Promise.all(
      Array.from({ length: 15 }, () =>
        service.reserveCredits({
          userId: 'user-burst',
          actionType: 'text_extract',
          requiredCredits: 10,
          now,
        }),
      ),
    );

    const succeeded = results.filter((result) => result.ok);
    const failed = results.filter((result) => !result.ok);

    expect(succeeded).toHaveLength(10);
    expect(failed).toHaveLength(5);
    expect(failed.every((result) => result.code === 'INSUFFICIENT_CREDITS')).toBe(true);

    const summary = await service.getCreditSummary('user-burst', now);
    expect(summary.monthlyAllowance).toBe(100);
    expect(summary.monthlyUsed).toBe(100);
    expect(summary.monthlyRemaining).toBe(0);
    expect(summary.topupBalance).toBe(0);
    expect(summary.totalRemaining).toBe(0);

    const ledger = await service.getCreditLedger('user-burst', { limit: 50 });
    expect(ledger.items).toHaveLength(10);
    expect(ledger.items.reduce((sum, entry) => sum + entry.creditsDelta, 0)).toBe(-100);
  });

  it('handles concurrency burst across monthly + topup boundary with exact split accounting', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-split-burst', 'split-burst@cedar.local');

    const service = createCreditsService(d1);
    const now = new Date('2026-12-06T12:00:00.000Z');
    await service.ensureUserBillingState('user-split-burst', now);

    // 25 monthly remaining + 15 topup = 40 total credits
    await d1
      .prepare(
        `UPDATE credit_balances
         SET monthly_used = 75, topup_balance = 15
         WHERE user_id = ? AND period_ym = ?`,
      )
      .bind('user-split-burst', '2026-12')
      .run();

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        service.reserveCredits({
          userId: 'user-split-burst',
          actionType: 'pdf_scanned',
          requiredCredits: 10,
          now,
        }),
      ),
    );

    const succeeded = results.filter(
      (result): result is Extract<typeof result, { ok: true }> => result.ok,
    );
    const failed = results.filter((result) => !result.ok);

    expect(succeeded).toHaveLength(4);
    expect(failed).toHaveLength(4);
    expect(succeeded.reduce((sum, item) => sum + item.deductedFromMonthly, 0)).toBe(25);
    expect(succeeded.reduce((sum, item) => sum + item.deductedFromTopup, 0)).toBe(15);

    const summary = await service.getCreditSummary('user-split-burst', now);
    expect(summary.monthlyUsed).toBe(100);
    expect(summary.topupBalance).toBe(0);
    expect(summary.totalRemaining).toBe(0);
  });

  it('honors idempotencyKey on reserveCredits sequentially and under parallel concurrency', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-idem', 'idem@cedar.local');

    const service = createCreditsService(d1);
    const now = new Date('2026-12-06T12:00:00.000Z');

    const parallelResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        service.reserveCredits({
          userId: 'user-idem',
          actionType: 'text_extract',
          requiredCredits: 5,
          idempotencyKey: 'job-001',
          now,
        }),
      ),
    );

    expect(parallelResults.every((result) => result.ok)).toBe(true);
    const ledgerIds = new Set(
      parallelResults
        .filter((result): result is Extract<typeof result, { ok: true }> => result.ok)
        .map((result) => result.ledgerId),
    );
    expect(ledgerIds.size).toBe(1);

    const summary = await service.getCreditSummary('user-idem', now);
    expect(summary.monthlyUsed).toBe(5);
    expect(summary.totalRemaining).toBe(95);
    const ledger = await service.getCreditLedger('user-idem');
    expect(ledger.items).toHaveLength(1);
  });

  it('rejects non-positive or non-integer credit reservation amounts before mutating D1', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-invalid', 'invalid@cedar.local');
    const service = createCreditsService(d1);

    for (const invalidAmount of [0, -1, 1.5, Number.NaN]) {
      await expect(
        service.reserveCredits({
          userId: 'user-invalid',
          actionType: 'text_extract',
          requiredCredits: invalidAmount,
        }),
      ).rejects.toThrow(RangeError);
    }
  });

  it('handles refunds of legacy debit rows without split deltas by restoring monthly_used to 0 and overflowing to topup', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-legacy-refund', 'legacy-refund@cedar.local');

    const service = createCreditsService(d1);
    const now = new Date('2026-12-06T12:00:00.000Z');
    await service.ensureUserBillingState('user-legacy-refund', now);

    // Monthly used is only 10, while legacy debit row charged 15 with 0 split deltas
    await d1
      .prepare(
        `UPDATE credit_balances
         SET monthly_used = 10, topup_balance = 0
         WHERE user_id = ? AND period_ym = ?`,
      )
      .bind('user-legacy-refund', '2026-12')
      .run();

    await d1
      .prepare(
        `INSERT INTO credit_ledger (
           id, user_id, action_type, credits_delta, monthly_delta, topup_delta, status, created_at
         ) VALUES (?, ?, 'text_extract', -15, 0, 0, 'reserved', ?)`,
      )
      .bind('legacy-led-1', 'user-legacy-refund', now.toISOString())
      .run();

    const refund = await service.refundCredits({
      userId: 'user-legacy-refund',
      ledgerId: 'legacy-led-1',
      now,
    });
    expect(refund).toMatchObject({
      ok: true,
      refundedCredits: 15,
      restoredToMonthly: 10,
      restoredToTopup: 5,
      monthlyRemaining: 100,
      topupBalance: 5,
      remainingCredits: 105,
    });
  });

  it('settles reserved ledger entries with token/voice/cost telemetry idempotently and enforces ownership', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-settle', 'settle@cedar.local');
    await seedUser(d1, 'user-other', 'other@cedar.local');

    const service = createCreditsService(d1);
    const now = new Date('2026-12-06T12:00:00.000Z');

    const reservation = await service.reserveCredits({
      userId: 'user-settle',
      actionType: 'voice_stt',
      requiredCredits: 2,
      modelId: 'deepseek/deepseek-v4.1-flash',
      now,
    });
    expect(reservation.ok).toBe(true);
    if (!reservation.ok) {
      throw new Error('Expected reservation to succeed');
    }

    // Another user cannot settle this ledger entry
    const crossUserAttempt = await service.settleCredits({
      userId: 'user-other',
      ledgerId: reservation.ledgerId,
      inputTokens: 100,
    });
    expect(crossUserAttempt).toEqual({
      ok: false,
      code: 'NOT_FOUND',
      ledgerId: reservation.ledgerId,
    });

    // First settle transitions reserved -> settled and writes telemetry
    const settled = await service.settleCredits({
      userId: 'user-settle',
      ledgerId: reservation.ledgerId,
      inputTokens: 480,
      outputTokens: 215,
      voiceSeconds: 94,
      estimatedCostUsd: 0.0014,
    });
    expect(settled).toEqual({
      ok: true,
      ledgerId: reservation.ledgerId,
      status: 'settled',
      alreadySettled: false,
    });

    // Second settle is idempotent and preserves original telemetry
    const settledAgain = await service.settleCredits({
      userId: 'user-settle',
      ledgerId: reservation.ledgerId,
      inputTokens: 9999,
      outputTokens: 9999,
    });
    expect(settledAgain).toEqual({
      ok: true,
      ledgerId: reservation.ledgerId,
      status: 'settled',
      alreadySettled: true,
    });

    const ledger = await service.getCreditLedger('user-settle');
    expect(ledger.items).toHaveLength(1);
    const entry = CreditLedgerEntrySchema.parse(ledger.items[0]);
    expect(entry).toMatchObject({
      id: reservation.ledgerId,
      userId: 'user-settle',
      actionType: 'voice_stt',
      creditsDelta: -2,
      inputTokens: 480,
      outputTokens: 215,
      voiceSeconds: 94,
      modelId: 'deepseek/deepseek-v4.1-flash',
      estimatedCostUsd: 0.0014,
      status: 'settled',
    });
  });

  it('refunds once atomically (rejecting double and concurrent refunds), restores mixed balances, and inserts compensating audit row', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-refund', 'refund@cedar.local');
    await seedUser(d1, 'user-intruder', 'intruder@cedar.local');

    const service = createCreditsService(d1);
    const now = new Date('2026-12-06T12:00:00.000Z');
    await service.ensureUserBillingState('user-refund', now);

    // 4 monthly remaining + 20 topup = 24 total credits
    await d1
      .prepare(
        `UPDATE credit_balances
         SET monthly_used = 96, topup_balance = 20
         WHERE user_id = ? AND period_ym = ?`,
      )
      .bind('user-refund', '2026-12')
      .run();

    // Reserve 10 credits -> 4 monthly + 6 topup (leaving monthly_used=100, topup=14)
    const reserved = await service.reserveCredits({
      userId: 'user-refund',
      actionType: 'image_vision',
      requiredCredits: 10,
      modelId: 'vision-v1',
      now,
    });
    expect(reserved.ok).toBe(true);
    if (!reserved.ok) {
      throw new Error('Expected reservation to succeed');
    }
    expect(reserved.deductedFromMonthly).toBe(4);
    expect(reserved.deductedFromTopup).toBe(6);

    // Cross-user refund attempt rejected
    const intruderRefund = await service.refundCredits({
      userId: 'user-intruder',
      ledgerId: reserved.ledgerId,
      now,
    });
    expect(intruderRefund).toEqual({
      ok: false,
      code: 'NOT_FOUND',
      ledgerId: reserved.ledgerId,
    });

    // Concurrency burst of 5 parallel refund attempts -> strictly 1 succeeds, 4 fail with ALREADY_REFUNDED
    const refundBurst = await Promise.all(
      Array.from({ length: 5 }, () =>
        service.refundCredits({
          userId: 'user-refund',
          ledgerId: reserved.ledgerId,
          reason: 'provider_timeout',
          now: new Date('2026-12-06T12:05:00.000Z'),
        }),
      ),
    );

    const succeededRefunds = refundBurst.filter(
      (result): result is Extract<typeof result, { ok: true }> => result.ok,
    );
    const rejectedRefunds = refundBurst.filter((result) => !result.ok);

    expect(succeededRefunds).toHaveLength(1);
    expect(rejectedRefunds).toHaveLength(4);
    expect(rejectedRefunds.every((result) => result.code === 'ALREADY_REFUNDED')).toBe(true);

    const winner = succeededRefunds[0];
    expect(winner).toMatchObject({
      ok: true,
      ledgerId: reserved.ledgerId,
      refundedCredits: 10,
      restoredToMonthly: 4,
      restoredToTopup: 6,
      remainingCredits: 24,
      monthlyRemaining: 4,
      topupBalance: 20,
      reason: 'provider_timeout',
    });

    // Settling an already refunded entry returns CONFLICT
    const settleAfterRefund = await service.settleCredits({
      userId: 'user-refund',
      ledgerId: reserved.ledgerId,
    });
    expect(settleAfterRefund).toEqual({
      ok: false,
      code: 'CONFLICT',
      ledgerId: reserved.ledgerId,
      currentStatus: 'refunded',
    });

    // Refunding the compensating refund entry itself is rejected as NOT_REFUNDABLE
    if (winner) {
      const refundAuditEntry = await service.refundCredits({
        userId: 'user-refund',
        ledgerId: winner.refundLedgerId,
        now: new Date('2026-12-06T12:06:00.000Z'),
      });
      expect(refundAuditEntry).toMatchObject({
        ok: false,
        code: 'NOT_REFUNDABLE',
      });
    }

    // Ledger must contain original row ('refunded', -10) + exactly 1 compensating row ('refund', +10)
    const ledger = await service.getCreditLedger('user-refund');
    expect(ledger.items).toHaveLength(2);
    expect(ledger.items[0]).toMatchObject({
      actionType: 'refund',
      creditsDelta: 10,
      status: 'settled',
    });
    expect(ledger.items[1]).toMatchObject({
      id: reserved.ledgerId,
      actionType: 'image_vision',
      creditsDelta: -10,
      status: 'refunded',
    });
  });

  it('does not convert expired monthly allowance into topup_balance across month rollover, and restores only -topup_delta', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-rollover-refund', 'rollover-refund@cedar.local');
    await seedUser(d1, 'user-rollover-mixed', 'rollover-mixed@cedar.local');

    const service = createCreditsService(d1);
    const decDate = new Date('2026-12-31T23:59:50.000Z');
    const janDate = new Date('2027-01-01T00:00:10.000Z');

    // Case 1: Pure monthly debit in Dec refunded in Jan -> never converted into permanent topup_balance
    const res = await service.reserveCredits({
      userId: 'user-rollover-refund',
      actionType: 'pdf_scanned',
      requiredCredits: 6,
      now: decDate,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) {
      throw new Error('Expected reservation to succeed');
    }

    await service.settleCredits({
      userId: 'user-rollover-refund',
      ledgerId: res.ledgerId,
      inputTokens: 200,
    });

    const refund = await service.refundCredits({
      userId: 'user-rollover-refund',
      ledgerId: res.ledgerId,
      now: janDate,
    });
    expect(refund).toMatchObject({
      ok: true,
      refundedCredits: 0,
      restoredToMonthly: 0,
      restoredToTopup: 0,
      monthlyRemaining: 100,
      topupBalance: 0,
      remainingCredits: 100,
    });

    const summary = await service.getCreditSummary('user-rollover-refund', janDate);
    expect(summary.monthlyUsed).toBe(0);
    expect(summary.topupBalance).toBe(0);

    // Case 2: Mixed monthly (4) + topup (6) debit in Dec refunded in Jan after Jan already used 5 monthly
    await service.ensureUserBillingState('user-rollover-mixed', decDate);
    await d1
      .prepare(
        `UPDATE credit_balances
         SET monthly_used = 96, topup_balance = 20
         WHERE user_id = ? AND period_ym = '2026-12'`,
      )
      .bind('user-rollover-mixed')
      .run();

    const mixedRes = await service.reserveCredits({
      userId: 'user-rollover-mixed',
      actionType: 'image_vision',
      requiredCredits: 10,
      now: decDate,
    });
    expect(mixedRes.ok).toBe(true);
    if (!mixedRes.ok) {
      throw new Error('Expected mixed reservation to succeed');
    }
    expect(mixedRes.deductedFromMonthly).toBe(4);
    expect(mixedRes.deductedFromTopup).toBe(6);

    // User spends 5 credits in January before the stale December reservation is refunded
    const janSpend = await service.reserveCredits({
      userId: 'user-rollover-mixed',
      actionType: 'text_extract',
      requiredCredits: 5,
      now: new Date('2027-01-01T00:00:02.000Z'),
    });
    expect(janSpend.ok).toBe(true);

    const mixedRefund = await service.refundCredits({
      userId: 'user-rollover-mixed',
      ledgerId: mixedRes.ledgerId,
      now: janDate,
    });
    expect(mixedRefund).toMatchObject({
      ok: true,
      refundedCredits: 6,
      restoredToMonthly: 0,
      restoredToTopup: 6,
      monthlyRemaining: 95,
      topupBalance: 20,
      remainingCredits: 115,
    });

    const mixedJanSummary = await service.getCreditSummary('user-rollover-mixed', janDate);
    expect(mixedJanSummary.monthlyUsed).toBe(5);
    expect(mixedJanSummary.topupBalance).toBe(20);
  });

  it('enforces 150 MB beta_free storage quota atomically and clamps deletions at 0', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-storage', 'storage@cedar.local');

    const service = createCreditsService(d1);
    const now = new Date('2026-12-06T12:00:00.000Z');

    const checkWithin = await service.checkStorageQuota(
      'user-storage',
      BETA_FREE_STORAGE_LIMIT,
      now,
    );
    expect(checkWithin).toEqual({
      ok: true,
      storageBytesUsed: 0,
      storageLimitBytes: BETA_FREE_STORAGE_LIMIT,
      remainingBytes: BETA_FREE_STORAGE_LIMIT,
      projectedBytes: BETA_FREE_STORAGE_LIMIT,
    });

    const checkOver = await service.checkStorageQuota(
      'user-storage',
      BETA_FREE_STORAGE_LIMIT + 1,
      now,
    );
    expect(checkOver).toEqual({
      ok: false,
      code: 'STORAGE_QUOTA_EXCEEDED',
      storageBytesUsed: 0,
      storageLimitBytes: BETA_FREE_STORAGE_LIMIT,
      remainingBytes: BETA_FREE_STORAGE_LIMIT,
      projectedBytes: BETA_FREE_STORAGE_LIMIT + 1,
    });

    // Add 100 MB
    const added100 = await service.adjustStorageBytes('user-storage', 100 * BYTES_PER_MB, now);
    expect(added100).toMatchObject({
      ok: true,
      storageBytesUsed: 100 * BYTES_PER_MB,
      remainingBytes: 50 * BYTES_PER_MB,
    });

    // Concurrent burst of 3 x 25 MB uploads against 50 MB remaining -> strictly 2 succeed, 1 fails
    const uploadBurst = await Promise.all(
      Array.from({ length: 3 }, () =>
        service.adjustStorageBytes('user-storage', 25 * BYTES_PER_MB, now),
      ),
    );
    expect(uploadBurst.filter((result) => result.ok)).toHaveLength(2);
    const quotaFail = uploadBurst.find((result) => !result.ok);
    expect(quotaFail).toMatchObject({
      ok: false,
      code: 'STORAGE_QUOTA_EXCEEDED',
      storageBytesUsed: BETA_FREE_STORAGE_LIMIT,
      remainingBytes: 0,
    });

    // Adding even 1 byte over 150 MB fails
    const oneByteOver = await service.adjustStorageBytes('user-storage', 1, now);
    expect(oneByteOver).toMatchObject({
      ok: false,
      code: 'STORAGE_QUOTA_EXCEEDED',
      storageBytesUsed: BETA_FREE_STORAGE_LIMIT,
    });

    // Deleting more bytes than currently stored clamps cleanly at 0
    const cleared = await service.adjustStorageBytes(
      'user-storage',
      -(BETA_FREE_STORAGE_LIMIT + 50_000),
      now,
    );
    expect(cleared).toEqual({
      ok: true,
      storageBytesUsed: 0,
      storageLimitBytes: BETA_FREE_STORAGE_LIMIT,
      remainingBytes: BETA_FREE_STORAGE_LIMIT,
      projectedBytes: 0,
    });
  });

  it('serves GET /summary and paginated GET /ledger via Hono with strict 401 guard, validation, and cross-user isolation', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-a', 'alice@cedar.local');
    await seedUser(d1, 'user-b', 'bob@cedar.local');

    // 1. Unauthenticated requests return 401 UNAUTHORIZED
    const unauthClient = createMountedApp(d1);
    const unauthSummary = await unauthClient.request('/v1/credits/summary');
    expect(unauthSummary.status).toBe(401);
    expect(ApiErrorResponseSchema.parse(await unauthSummary.json()).error.code).toBe(
      'UNAUTHORIZED',
    );

    const unauthLedger = await unauthClient.request('/v1/credits/ledger');
    expect(unauthLedger.status).toBe(401);
    expect(ApiErrorResponseSchema.parse(await unauthLedger.json()).error.code).toBe('UNAUTHORIZED');

    // 2. Seed distinct activity in the current UTC month for user-a (5 entries, 5 credits) and user-b (2 entries, 4 credits)
    const service = createCreditsService(d1);
    const currentNow = new Date();
    const monthYear = currentNow.getUTCFullYear();
    const monthIndex = currentNow.getUTCMonth();

    for (let i = 0; i < 5; i += 1) {
      await service.reserveCredits({
        userId: 'user-a',
        actionType: 'text_extract',
        requiredCredits: 1,
        now: new Date(Date.UTC(monthYear, monthIndex, 1, 12, 0, i)),
      });
    }
    for (let i = 0; i < 2; i += 1) {
      await service.reserveCredits({
        userId: 'user-b',
        actionType: 'image_vision',
        requiredCredits: 2,
        now: new Date(Date.UTC(monthYear, monthIndex, 1, 12, 5, i)),
      });
    }

    // 3. GET /summary for user-a and user-b are strictly isolated
    const clientA = createMountedApp(d1, 'user-a');
    const clientB = createMountedApp(d1, 'user-b');

    const summaryResA = await clientA.request('/v1/credits/summary');
    expect(summaryResA.status).toBe(200);
    const summaryA = CreditSummarySchema.parse(await summaryResA.json());
    expect(summaryA.planCode).toBe('beta_free');
    expect(summaryA.monthlyUsed).toBe(5);
    expect(summaryA.monthlyRemaining).toBe(95);
    expect(summaryA.totalRemaining).toBe(95);
    expect(summaryA.storageLimitBytes).toBe(BETA_FREE_STORAGE_LIMIT);

    const summaryResB = await clientB.request('/v1/credits/summary');
    expect(summaryResB.status).toBe(200);
    const summaryB = CreditSummarySchema.parse(await summaryResB.json());
    expect(summaryB.monthlyUsed).toBe(4);
    expect(summaryB.monthlyRemaining).toBe(96);
    expect(summaryB.totalRemaining).toBe(96);

    // 4. GET /ledger paginates descending across all 5 user-a entries with zero overlap and zero user-b leakage
    const collectedIdsA: string[] = [];
    let cursor: string | null = null;
    let pageCount = 0;

    do {
      const qs = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2';
      const res = await clientA.request(`/v1/credits/ledger${qs}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: unknown[]; nextCursor: string | null };
      const parsedItems = body.items.map((item) => CreditLedgerEntrySchema.parse(item));
      expect(parsedItems.every((item) => item.userId === 'user-a')).toBe(true);
      collectedIdsA.push(...parsedItems.map((item) => item.id));
      cursor = body.nextCursor;
      pageCount += 1;
    } while (cursor !== null);

    expect(pageCount).toBe(3);
    expect(collectedIdsA).toHaveLength(5);
    expect(new Set(collectedIdsA).size).toBe(5);

    // User B only sees its own 2 entries
    const ledgerResB = await clientB.request('/v1/credits/ledger');
    expect(ledgerResB.status).toBe(200);
    const ledgerB = (await ledgerResB.json()) as { items: unknown[]; nextCursor: string | null };
    const parsedItemsB = ledgerB.items.map((item) => CreditLedgerEntrySchema.parse(item));
    expect(parsedItemsB).toHaveLength(2);
    expect(parsedItemsB.every((item) => item.userId === 'user-b')).toBe(true);
    expect(ledgerB.nextCursor).toBeNull();

    // 5. Invalid query parameters return 400 VALIDATION_ERROR
    for (const badQuery of ['?limit=0', '?limit=101', '?limit=abc', '?cursor=not-a-valid-cursor']) {
      const badRes = await clientA.request(`/v1/credits/ledger${badQuery}`);
      expect(badRes.status, `expected 400 for ${badQuery}`).toBe(400);
      expect(ApiErrorResponseSchema.parse(await badRes.json()).error.code).toBe('VALIDATION_ERROR');
    }

    // Service throws typed error on malformed cursor too
    await expect(service.getCreditLedger('user-a', { cursor: 'not-valid' })).rejects.toBeInstanceOf(
      InvalidLedgerCursorError,
    );
  });

  it('downgrades canceled and past_due pro subscriptions to beta_free entitlements while preserving trialing pro', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-canceled', 'canceled@cedar.local');
    await seedUser(d1, 'user-past-due', 'past-due@cedar.local');
    await seedUser(d1, 'user-trialing', 'trialing@cedar.local');

    const now = new Date('2026-12-06T12:00:00.000Z');
    const nowIso = now.toISOString();

    for (const [userId, status] of [
      ['user-canceled', 'canceled'],
      ['user-past-due', 'past_due'],
      ['user-trialing', 'trialing'],
    ] as const) {
      await d1
        .prepare(
          `INSERT INTO user_subscriptions (
             user_id, plan_code, status, current_period_start, current_period_end,
             created_at, updated_at
           ) VALUES (?, 'pro', ?, ?, ?, ?, ?)`,
        )
        .bind(
          userId,
          status,
          '2026-12-01T00:00:00.000Z',
          '2027-01-01T00:00:00.000Z',
          nowIso,
          nowIso,
        )
        .run();
    }

    const service = createCreditsService(d1);

    const canceledSummary = CreditSummarySchema.parse(
      await service.getCreditSummary('user-canceled', now),
    );
    expect(canceledSummary.planCode).toBe('beta_free');
    expect(canceledSummary.monthlyAllowance).toBe(PLAN_DEFAULTS.beta_free.monthlyCredits);
    expect(canceledSummary.totalRemaining).toBe(100);
    expect(canceledSummary.storageLimitBytes).toBe(BETA_FREE_STORAGE_LIMIT);
    expect(canceledSummary.maxCalendars).toBe(1);

    const pastDueSummary = CreditSummarySchema.parse(
      await service.getCreditSummary('user-past-due', now),
    );
    expect(pastDueSummary.planCode).toBe('beta_free');
    expect(pastDueSummary.monthlyAllowance).toBe(100);
    expect(pastDueSummary.storageLimitBytes).toBe(BETA_FREE_STORAGE_LIMIT);

    const trialingSummary = CreditSummarySchema.parse(
      await service.getCreditSummary('user-trialing', now),
    );
    expect(trialingSummary.planCode).toBe('pro');
    expect(trialingSummary.monthlyAllowance).toBe(PLAN_DEFAULTS.pro.monthlyCredits);
    expect(trialingSummary.storageLimitBytes).toBe(PLAN_DEFAULTS.pro.maxStorageMb * BYTES_PER_MB);
    expect(trialingSummary.maxCalendars).toBe(5);
  });

  it('sweeps stale reserved credit ledger entries (>5m) and resets stuck processing notes without touching fresh or settled entries', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-sweep', 'sweep@cedar.local');
    await seedNote(d1, 'note-stale', 'user-sweep');
    await seedNote(d1, 'note-fresh', 'user-sweep');

    const service = createCreditsService(d1);
    const t0 = new Date('2026-12-08T10:00:00.000Z');
    const tFresh = new Date('2026-12-08T10:04:00.000Z');
    const tSweep = new Date('2026-12-08T10:06:00.000Z');

    const staleRes = await service.reserveCredits({
      userId: 'user-sweep',
      actionType: 'text_extract',
      requiredCredits: 3,
      noteId: 'note-stale',
      now: t0,
    });
    const settledRes = await service.reserveCredits({
      userId: 'user-sweep',
      actionType: 'text_extract',
      requiredCredits: 2,
      now: t0,
    });
    const freshRes = await service.reserveCredits({
      userId: 'user-sweep',
      actionType: 'text_extract',
      requiredCredits: 4,
      noteId: 'note-fresh',
      now: tFresh,
    });
    expect(staleRes.ok && settledRes.ok && freshRes.ok).toBe(true);
    if (!staleRes.ok || !settledRes.ok || !freshRes.ok) {
      throw new Error('Expected reservations to succeed');
    }

    await service.settleCredits({ userId: 'user-sweep', ledgerId: settledRes.ledgerId });

    // Mark both notes as stuck/in-flight processing and insert linked ai_extractions row
    await d1
      .prepare("UPDATE notes SET ai_status = 'processing', updated_at = ? WHERE id = ?")
      .bind(t0.toISOString(), 'note-stale')
      .run();
    await d1
      .prepare("UPDATE notes SET ai_status = 'processing', updated_at = ? WHERE id = ?")
      .bind(tFresh.toISOString(), 'note-fresh')
      .run();
    await d1
      .prepare(
        `INSERT INTO ai_extractions (
           id, note_id, user_id, action_type, status, credits_charged, ledger_id, created_at
         ) VALUES ('ext-stale', 'note-stale', 'user-sweep', 'text_extract', 'processing', 3, ?, ?)`,
      )
      .bind(staleRes.ledgerId, t0.toISOString())
      .run();

    const sweepResult = await sweepStaleCreditReservations({ d1, now: tSweep });
    expect(sweepResult).toEqual({
      checked: 1,
      refunded: 1,
      notesReset: 1,
      failed: 0,
    });

    // Stale 3 credits refunded; settled (2) + fresh (4) remain deducted -> 100 - 6 = 94
    const summary = await service.getCreditSummary('user-sweep', tSweep);
    expect(summary.totalRemaining).toBe(94);

    // Stale note reset to failed with sync_seq bumped; fresh note untouched
    const staleNote = await d1
      .prepare('SELECT ai_status, ai_error_code, sync_seq FROM notes WHERE id = ?')
      .bind('note-stale')
      .first<{ ai_status: string; ai_error_code: string | null; sync_seq: number }>();
    expect(staleNote?.ai_status).toBe('failed');
    expect(staleNote?.ai_error_code).toBe('INTERNAL_ERROR');
    expect(staleNote?.sync_seq).toBeGreaterThan(0);

    const freshNote = await d1
      .prepare('SELECT ai_status FROM notes WHERE id = ?')
      .bind('note-fresh')
      .first<{ ai_status: string }>();
    expect(freshNote?.ai_status).toBe('processing');

    const extRow = await d1
      .prepare('SELECT status, credits_charged FROM ai_extractions WHERE id = ?')
      .bind('ext-stale')
      .first<{ status: string; credits_charged: number }>();
    expect(extRow).toEqual({ status: 'refunded', credits_charged: 0 });
  });
});
