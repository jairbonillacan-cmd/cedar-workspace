import {
  type CreditActionType,
  type CreditBalance,
  type CreditCalculationInput,
  type CreditLedgerEntry,
  type CreditLedgerStatus,
  type CreditSummary,
  PLAN_DEFAULTS,
  type PeriodYm,
  type PlanCode,
  type PlanDefinition,
  calculateRequiredCredits,
  getRemainingCredits,
} from '@cedar/domain';
import { and, eq } from 'drizzle-orm';
import { createDb } from '../../db/client';
import { creditBalances, creditLedger, planDefinitions, userSubscriptions } from '../../db/schema';
import { ensureDefaultPlans } from '../../db/seed';

const BYTES_PER_MB = 1024 * 1024;
const DEFAULT_LEDGER_LIMIT = 30;
const MAX_LEDGER_LIMIT = 100;

interface BalanceNumericRow {
  monthly_allowance: number;
  monthly_used: number;
  topup_balance: number;
}

interface StorageNumericRow {
  storage_bytes_used: number;
}

interface LedgerQueryRow {
  _rowid: number;
  id: string;
  user_id: string;
  action_type: CreditActionType;
  credits_delta: number;
  input_tokens: number | null;
  output_tokens: number | null;
  voice_seconds: number | null;
  model_id: string | null;
  estimated_cost_usd: number | null;
  note_id: string | null;
  status: CreditLedgerStatus;
  created_at: string;
}

interface LedgerStatusRow {
  id: string;
  status: CreditLedgerStatus;
  credits_delta: number;
}

interface RefundMarkedRow {
  id: string;
  credits_delta: number;
}

interface DecodedLedgerCursor {
  createdAt: string;
  rowid: number;
}

export class InvalidLedgerCursorError extends Error {
  constructor(message = 'Invalid credit ledger pagination cursor') {
    super(message);
    this.name = 'InvalidLedgerCursorError';
  }
}

export interface UserSubscriptionState {
  userId: string;
  planCode: PlanCode;
  status: 'active' | 'trialing' | 'past_due' | 'canceled';
  currentPeriodStart: string;
  currentPeriodEnd: string;
}

export interface UserBillingState {
  plan: PlanDefinition;
  subscription: UserSubscriptionState;
  balance: CreditBalance;
}

export interface GetCreditLedgerOptions {
  limit?: number;
  cursor?: string;
}

export interface CreditLedgerPage {
  items: CreditLedgerEntry[];
  nextCursor: string | null;
}

export interface ReserveCreditsInput {
  userId: string;
  actionType: CreditActionType;
  requiredCredits: number;
  noteId?: string | null;
  modelId?: string | null;
  idempotencyKey?: string | null;
  now?: Date;
}

export interface ReserveActionCreditsInput {
  userId: string;
  calculation: CreditCalculationInput;
  noteId?: string | null;
  modelId?: string | null;
  idempotencyKey?: string | null;
  now?: Date;
}

export type ReserveCreditsResult =
  | {
      ok: true;
      ledgerId: string;
      periodYm: PeriodYm;
      deductedFromMonthly: number;
      deductedFromTopup: number;
      remainingCredits: number;
      monthlyRemaining: number;
      topupBalance: number;
    }
  | {
      ok: false;
      code: 'INSUFFICIENT_CREDITS';
      periodYm: PeriodYm;
      remainingCredits: number;
      monthlyRemaining: number;
      topupBalance: number;
    };

export interface SettleCreditsInput {
  userId: string;
  ledgerId: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  voiceSeconds?: number | null;
  modelId?: string | null;
  estimatedCostUsd?: number | null;
}

export type SettleCreditsResult =
  | {
      ok: true;
      ledgerId: string;
      status: 'settled';
      alreadySettled: boolean;
    }
  | {
      ok: false;
      code: 'NOT_FOUND';
      ledgerId: string;
    }
  | {
      ok: false;
      code: 'CONFLICT';
      ledgerId: string;
      currentStatus: CreditLedgerStatus;
    };

export interface RefundCreditsInput {
  userId: string;
  ledgerId: string;
  reason?: string;
  now?: Date;
}

export type RefundCreditsResult =
  | {
      ok: true;
      ledgerId: string;
      refundLedgerId: string;
      refundedCredits: number;
      restoredToMonthly: number;
      restoredToTopup: number;
      remainingCredits: number;
      monthlyRemaining: number;
      topupBalance: number;
      reason: string | null;
    }
  | {
      ok: false;
      code: 'NOT_FOUND';
      ledgerId: string;
    }
  | {
      ok: false;
      code: 'ALREADY_REFUNDED' | 'NOT_REFUNDABLE';
      ledgerId: string;
      remainingCredits: number;
    };

export type StorageQuotaResult =
  | {
      ok: true;
      storageBytesUsed: number;
      storageLimitBytes: number;
      remainingBytes: number;
      projectedBytes: number;
    }
  | {
      ok: false;
      code: 'STORAGE_QUOTA_EXCEEDED';
      storageBytesUsed: number;
      storageLimitBytes: number;
      remainingBytes: number;
      projectedBytes: number;
    };

export interface CreditsService {
  getCurrentPeriodYm(now?: Date): PeriodYm;
  ensureUserBillingState(userId: string, now?: Date): Promise<UserBillingState>;
  getCreditSummary(userId: string, now?: Date): Promise<CreditSummary>;
  getCreditLedger(userId: string, opts?: GetCreditLedgerOptions): Promise<CreditLedgerPage>;
  reserveCredits(input: ReserveCreditsInput): Promise<ReserveCreditsResult>;
  reserveActionCredits(input: ReserveActionCreditsInput): Promise<ReserveCreditsResult>;
  settleCredits(input: SettleCreditsInput): Promise<SettleCreditsResult>;
  refundCredits(input: RefundCreditsInput): Promise<RefundCreditsResult>;
  checkStorageQuota(
    userId: string,
    additionalBytes: number,
    now?: Date,
  ): Promise<StorageQuotaResult>;
  adjustStorageBytes(userId: string, deltaBytes: number, now?: Date): Promise<StorageQuotaResult>;
}

/**
 * Returns the UTC billing period formatted as `YYYY-MM`.
 */
export function getCurrentPeriodYm(now: Date = new Date()): PeriodYm {
  const year = String(now.getUTCFullYear()).padStart(4, '0');
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function getPeriodUtcBounds(periodYm: PeriodYm): { startIso: string; endIso: string } {
  const [yearPart, monthPart] = periodYm.split('-');
  const year = Number.parseInt(yearPart ?? '1970', 10);
  const month = Number.parseInt(monthPart ?? '1', 10);
  const startIso = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0)).toISOString();
  const endIso = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0)).toISOString();
  return { startIso, endIso };
}

function encodeLedgerCursor(createdAt: string, rowid: number): string {
  const payload = JSON.stringify({ c: createdAt, r: rowid });
  return btoa(payload).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

function decodeLedgerCursor(cursor: string): DecodedLedgerCursor | null {
  if (cursor.length === 0 || cursor.length > 512) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]+$/u.test(cursor)) {
    return null;
  }

  try {
    const padded = cursor.replaceAll('-', '+').replaceAll('_', '/');
    const padLength = (4 - (padded.length % 4)) % 4;
    const decoded = atob(`${padded}${'='.repeat(padLength)}`);
    const parsed: unknown = JSON.parse(decoded);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }

    const record = parsed as Record<string, unknown>;
    const createdAt = record.c;
    const rowid = record.r;
    if (
      typeof createdAt !== 'string' ||
      createdAt.length === 0 ||
      typeof rowid !== 'number' ||
      !Number.isSafeInteger(rowid) ||
      rowid <= 0
    ) {
      return null;
    }

    return { createdAt, rowid };
  } catch {
    return null;
  }
}

export function isValidLedgerCursor(cursor: string): boolean {
  return decodeLedgerCursor(cursor) !== null;
}

function assertPositiveInteger(value: number, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${fieldName} must be a positive integer`);
  }
}

function assertNonNegativeInteger(value: number, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${fieldName} must be a non-negative integer`);
  }
}

function assertOptionalNonNegativeInteger(
  value: number | null | undefined,
  fieldName: string,
): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  assertNonNegativeInteger(value, fieldName);
  return value;
}

function assertOptionalNonNegativeFinite(
  value: number | null | undefined,
  fieldName: string,
): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${fieldName} must be a non-negative finite number`);
  }
  return value;
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return /UNIQUE constraint failed/i.test(error.message);
}

function toRemainingFromRow(row: BalanceNumericRow | undefined) {
  return getRemainingCredits({
    monthlyAllowance: row?.monthly_allowance ?? 0,
    monthlyUsed: row?.monthly_used ?? 0,
    topupBalance: row?.topup_balance ?? 0,
  });
}

function mapLedgerRow(row: LedgerQueryRow): CreditLedgerEntry {
  return {
    id: row.id,
    userId: row.user_id,
    actionType: row.action_type,
    creditsDelta: row.credits_delta,
    inputTokens: row.input_tokens ?? null,
    outputTokens: row.output_tokens ?? null,
    voiceSeconds: row.voice_seconds ?? null,
    modelId: row.model_id ?? null,
    estimatedCostUsd: row.estimated_cost_usd ?? null,
    noteId: row.note_id ?? null,
    status: row.status,
    createdAt: row.created_at,
  };
}

export function createCreditsService(d1: D1Database): CreditsService {
  const db = createDb(d1);

  async function ensureUserBillingState(
    userId: string,
    now: Date = new Date(),
  ): Promise<UserBillingState> {
    const periodYm = getCurrentPeriodYm(now);
    const nowIso = now.toISOString();
    const { startIso, endIso } = getPeriodUtcBounds(periodYm);

    await ensureDefaultPlans(db);

    await db
      .insert(userSubscriptions)
      .values({
        userId,
        planCode: 'beta_free',
        status: 'active',
        currentPeriodStart: startIso,
        currentPeriodEnd: endIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .onConflictDoNothing({ target: userSubscriptions.userId });

    const subscriptionRows = await db
      .select()
      .from(userSubscriptions)
      .where(eq(userSubscriptions.userId, userId))
      .limit(1);

    const subscriptionRow = subscriptionRows[0];
    if (!subscriptionRow) {
      throw new Error(`Failed to provision subscription for user ${userId}`);
    }

    const effectivePlanCode: PlanCode =
      subscriptionRow.status === 'active' || subscriptionRow.status === 'trialing'
        ? subscriptionRow.planCode
        : 'beta_free';

    const planRows = await db
      .select()
      .from(planDefinitions)
      .where(eq(planDefinitions.code, effectivePlanCode))
      .limit(1);

    const planRow = planRows[0];
    const fallbackPlan = PLAN_DEFAULTS[effectivePlanCode];
    const plan: PlanDefinition = planRow
      ? {
          code: planRow.code,
          monthlyCredits: planRow.monthlyCredits,
          maxStorageMb: planRow.maxStorageMb,
          maxCalendars: planRow.maxCalendars,
          maxVoiceSecondsPerNote: planRow.maxVoiceSecondsPerNote,
        }
      : fallbackPlan;

    // Atomically create the current month's balance row if missing, carrying over
    // non-expiring topup_balance and cumulative storage_bytes_used from the latest prior period.
    await d1
      .prepare(
        `INSERT OR IGNORE INTO credit_balances (
           user_id,
           period_ym,
           monthly_allowance,
           monthly_used,
           topup_balance,
           storage_bytes_used,
           updated_at
         )
         VALUES (
           ?,
           ?,
           ?,
           0,
           COALESCE(
             (SELECT topup_balance
              FROM credit_balances
              WHERE user_id = ? AND period_ym < ?
              ORDER BY period_ym DESC
              LIMIT 1),
             0
           ),
           COALESCE(
             (SELECT storage_bytes_used
              FROM credit_balances
              WHERE user_id = ? AND period_ym < ?
              ORDER BY period_ym DESC
              LIMIT 1),
             0
           ),
           ?
         )`,
      )
      .bind(userId, periodYm, plan.monthlyCredits, userId, periodYm, userId, periodYm, nowIso)
      .run();

    const balanceRows = await db
      .select()
      .from(creditBalances)
      .where(and(eq(creditBalances.userId, userId), eq(creditBalances.periodYm, periodYm)))
      .limit(1);

    const balanceRow = balanceRows[0];
    if (!balanceRow) {
      throw new Error(
        `Failed to provision credit balance for user ${userId} in period ${periodYm}`,
      );
    }

    return {
      plan,
      subscription: {
        userId: subscriptionRow.userId,
        planCode: subscriptionRow.planCode,
        status: subscriptionRow.status,
        currentPeriodStart: subscriptionRow.currentPeriodStart,
        currentPeriodEnd: subscriptionRow.currentPeriodEnd,
      },
      balance: {
        userId: balanceRow.userId,
        periodYm: balanceRow.periodYm,
        monthlyAllowance: balanceRow.monthlyAllowance,
        monthlyUsed: balanceRow.monthlyUsed,
        topupBalance: balanceRow.topupBalance,
        storageBytesUsed: balanceRow.storageBytesUsed,
        updatedAt: balanceRow.updatedAt,
      },
    };
  }

  async function getCreditSummary(userId: string, now: Date = new Date()): Promise<CreditSummary> {
    const { plan, balance } = await ensureUserBillingState(userId, now);
    const remaining = getRemainingCredits(balance);
    const { endIso } = getPeriodUtcBounds(balance.periodYm);

    return {
      planCode: plan.code,
      periodYm: balance.periodYm,
      monthlyAllowance: balance.monthlyAllowance,
      monthlyUsed: balance.monthlyUsed,
      monthlyRemaining: remaining.monthlyRemaining,
      topupBalance: remaining.topupBalance,
      totalRemaining: remaining.totalRemaining,
      storageBytesUsed: balance.storageBytesUsed,
      storageLimitBytes: plan.maxStorageMb * BYTES_PER_MB,
      maxCalendars: plan.maxCalendars,
      maxVoiceSecondsPerNote: plan.maxVoiceSecondsPerNote,
      resetAt: endIso,
    };
  }

  async function getCreditLedger(
    userId: string,
    opts: GetCreditLedgerOptions = {},
  ): Promise<CreditLedgerPage> {
    const rawLimit = opts.limit ?? DEFAULT_LEDGER_LIMIT;
    const limit = Math.min(MAX_LEDGER_LIMIT, Math.max(1, Math.trunc(rawLimit)));

    let decodedCursor: DecodedLedgerCursor | null = null;
    if (opts.cursor !== undefined && opts.cursor.length > 0) {
      decodedCursor = decodeLedgerCursor(opts.cursor);
      if (decodedCursor === null) {
        throw new InvalidLedgerCursorError();
      }
    }

    const queryResult =
      decodedCursor === null
        ? await d1
            .prepare(
              `SELECT
                 rowid AS _rowid,
                 id,
                 user_id,
                 action_type,
                 credits_delta,
                 input_tokens,
                 output_tokens,
                 voice_seconds,
                 model_id,
                 estimated_cost_usd,
                 note_id,
                 status,
                 created_at
               FROM credit_ledger
               WHERE user_id = ?
               ORDER BY created_at DESC, rowid DESC
               LIMIT ?`,
            )
            .bind(userId, limit + 1)
            .all<LedgerQueryRow>()
        : await d1
            .prepare(
              `SELECT
                 rowid AS _rowid,
                 id,
                 user_id,
                 action_type,
                 credits_delta,
                 input_tokens,
                 output_tokens,
                 voice_seconds,
                 model_id,
                 estimated_cost_usd,
                 note_id,
                 status,
                 created_at
               FROM credit_ledger
               WHERE user_id = ?
                 AND (created_at < ? OR (created_at = ? AND rowid < ?))
               ORDER BY created_at DESC, rowid DESC
               LIMIT ?`,
            )
            .bind(
              userId,
              decodedCursor.createdAt,
              decodedCursor.createdAt,
              decodedCursor.rowid,
              limit + 1,
            )
            .all<LedgerQueryRow>();

    const rows = queryResult.results;
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];

    return {
      items: pageRows.map(mapLedgerRow),
      nextCursor:
        hasMore && lastRow ? encodeLedgerCursor(lastRow.created_at, lastRow._rowid) : null,
    };
  }

  async function findExistingIdempotentReservation(
    userId: string,
    periodYm: PeriodYm,
    idempotencyKey: string,
  ): Promise<Extract<ReserveCreditsResult, { ok: true }> | null> {
    const existingRows = await db
      .select()
      .from(creditLedger)
      .where(and(eq(creditLedger.userId, userId), eq(creditLedger.idempotencyKey, idempotencyKey)))
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      return null;
    }

    const currentBalance = await d1
      .prepare(
        `SELECT monthly_allowance, monthly_used, topup_balance
         FROM credit_balances
         WHERE user_id = ? AND period_ym = ?`,
      )
      .bind(userId, periodYm)
      .first<BalanceNumericRow>();

    const remaining = toRemainingFromRow(currentBalance ?? undefined);
    return {
      ok: true,
      ledgerId: existing.id,
      periodYm,
      deductedFromMonthly: Math.abs(existing.monthlyDelta),
      deductedFromTopup: Math.abs(existing.topupDelta),
      remainingCredits: remaining.totalRemaining,
      monthlyRemaining: remaining.monthlyRemaining,
      topupBalance: remaining.topupBalance,
    };
  }

  async function reserveCredits(input: ReserveCreditsInput): Promise<ReserveCreditsResult> {
    assertPositiveInteger(input.requiredCredits, 'requiredCredits');

    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const { balance } = await ensureUserBillingState(input.userId, now);
    const periodYm = balance.periodYm;
    const idempotencyKey =
      input.idempotencyKey !== undefined &&
      input.idempotencyKey !== null &&
      input.idempotencyKey.length > 0
        ? input.idempotencyKey
        : null;

    if (idempotencyKey !== null) {
      const existing = await findExistingIdempotentReservation(
        input.userId,
        periodYm,
        idempotencyKey,
      );
      if (existing !== null) {
        return existing;
      }
    }

    const ledgerId = crypto.randomUUID();
    const noteId = input.noteId ?? null;
    const modelId = input.modelId ?? null;
    const required = input.requiredCredits;

    const selectBeforeStmt = d1
      .prepare(
        `SELECT monthly_allowance, monthly_used, topup_balance
         FROM credit_balances
         WHERE user_id = ? AND period_ym = ?`,
      )
      .bind(input.userId, periodYm);

    const insertLedgerStmt = d1
      .prepare(
        `INSERT INTO credit_ledger (
           id,
           user_id,
           action_type,
           credits_delta,
           monthly_delta,
           topup_delta,
           note_id,
           model_id,
           status,
           idempotency_key,
           created_at
         )
         SELECT
           ?,
           ?,
           ?,
           -?,
           -MIN(MAX(0, monthly_allowance - monthly_used), ?),
           -MAX(0, ? - MAX(0, monthly_allowance - monthly_used)),
           ?,
           ?,
           'reserved',
           ?,
           ?
         FROM credit_balances
         WHERE user_id = ?
           AND period_ym = ?
           AND (MAX(0, monthly_allowance - monthly_used) + topup_balance) >= ?`,
      )
      .bind(
        ledgerId,
        input.userId,
        input.actionType,
        required,
        required,
        required,
        noteId,
        modelId,
        idempotencyKey,
        nowIso,
        input.userId,
        periodYm,
        required,
      );

    const updateBalanceStmt = d1
      .prepare(
        `UPDATE credit_balances
         SET
           monthly_used = monthly_used + MIN(MAX(0, monthly_allowance - monthly_used), ?),
           topup_balance = topup_balance - MAX(0, ? - MAX(0, monthly_allowance - monthly_used)),
           updated_at = ?
         WHERE user_id = ?
           AND period_ym = ?
           AND (MAX(0, monthly_allowance - monthly_used) + topup_balance) >= ?
         RETURNING monthly_allowance, monthly_used, topup_balance`,
      )
      .bind(required, required, nowIso, input.userId, periodYm, required);

    let batchResults: D1Result<BalanceNumericRow>[];
    try {
      batchResults = await d1.batch<BalanceNumericRow>([
        selectBeforeStmt,
        insertLedgerStmt,
        updateBalanceStmt,
      ]);
    } catch (error) {
      if (idempotencyKey !== null && isUniqueConstraintError(error)) {
        const existing = await findExistingIdempotentReservation(
          input.userId,
          periodYm,
          idempotencyKey,
        );
        if (existing !== null) {
          return existing;
        }
      }
      throw error;
    }

    const beforeRow = batchResults[0]?.results[0];
    const updateResult = batchResults[2];
    const updatedRow = updateResult?.results[0];

    if (!updateResult || updateResult.meta.changes === 0 || !updatedRow) {
      const remaining = toRemainingFromRow(beforeRow);
      return {
        ok: false,
        code: 'INSUFFICIENT_CREDITS',
        periodYm,
        remainingCredits: remaining.totalRemaining,
        monthlyRemaining: remaining.monthlyRemaining,
        topupBalance: remaining.topupBalance,
      };
    }

    const deductedFromMonthly = updatedRow.monthly_used - (beforeRow?.monthly_used ?? 0);
    const deductedFromTopup = (beforeRow?.topup_balance ?? 0) - updatedRow.topup_balance;
    const remaining = toRemainingFromRow(updatedRow);

    return {
      ok: true,
      ledgerId,
      periodYm,
      deductedFromMonthly,
      deductedFromTopup,
      remainingCredits: remaining.totalRemaining,
      monthlyRemaining: remaining.monthlyRemaining,
      topupBalance: remaining.topupBalance,
    };
  }

  async function reserveActionCredits(
    input: ReserveActionCreditsInput,
  ): Promise<ReserveCreditsResult> {
    const requiredCredits = calculateRequiredCredits(input.calculation);
    return reserveCredits({
      userId: input.userId,
      actionType: input.calculation.actionType,
      requiredCredits,
      noteId: input.noteId,
      modelId: input.modelId,
      idempotencyKey: input.idempotencyKey,
      now: input.now,
    });
  }

  async function settleCredits(input: SettleCreditsInput): Promise<SettleCreditsResult> {
    const inputTokens = assertOptionalNonNegativeInteger(input.inputTokens, 'inputTokens');
    const outputTokens = assertOptionalNonNegativeInteger(input.outputTokens, 'outputTokens');
    const voiceSeconds = assertOptionalNonNegativeInteger(input.voiceSeconds, 'voiceSeconds');
    const estimatedCostUsd = assertOptionalNonNegativeFinite(
      input.estimatedCostUsd,
      'estimatedCostUsd',
    );
    const modelId = input.modelId ?? null;

    const updateResult = await d1
      .prepare(
        `UPDATE credit_ledger
         SET
           status = 'settled',
           input_tokens = COALESCE(?, input_tokens),
           output_tokens = COALESCE(?, output_tokens),
           voice_seconds = COALESCE(?, voice_seconds),
           model_id = COALESCE(?, model_id),
           estimated_cost_usd = COALESCE(?, estimated_cost_usd)
         WHERE id = ?
           AND user_id = ?
           AND status = 'reserved'`,
      )
      .bind(
        inputTokens,
        outputTokens,
        voiceSeconds,
        modelId,
        estimatedCostUsd,
        input.ledgerId,
        input.userId,
      )
      .run();

    if (updateResult.meta.changes === 1) {
      return {
        ok: true,
        ledgerId: input.ledgerId,
        status: 'settled',
        alreadySettled: false,
      };
    }

    const existing = await d1
      .prepare(
        `SELECT id, status, credits_delta
         FROM credit_ledger
         WHERE id = ? AND user_id = ?`,
      )
      .bind(input.ledgerId, input.userId)
      .first<LedgerStatusRow>();

    if (!existing) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        ledgerId: input.ledgerId,
      };
    }

    if (existing.status === 'settled') {
      return {
        ok: true,
        ledgerId: input.ledgerId,
        status: 'settled',
        alreadySettled: true,
      };
    }

    return {
      ok: false,
      code: 'CONFLICT',
      ledgerId: input.ledgerId,
      currentStatus: existing.status,
    };
  }

  async function refundCredits(input: RefundCreditsInput): Promise<RefundCreditsResult> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const { balance } = await ensureUserBillingState(input.userId, now);
    const periodYm = balance.periodYm;
    const refundLedgerId = crypto.randomUUID();
    const refundIdempotencyKey = `refund:${input.ledgerId}`;

    const selectBeforeStmt = d1
      .prepare(
        `SELECT monthly_allowance, monthly_used, topup_balance
         FROM credit_balances
         WHERE user_id = ? AND period_ym = ?`,
      )
      .bind(input.userId, periodYm);

    const insertRefundLedgerStmt = d1
      .prepare(
        `INSERT INTO credit_ledger (
           id,
           user_id,
           action_type,
           credits_delta,
           monthly_delta,
           topup_delta,
           note_id,
           model_id,
           status,
           idempotency_key,
           created_at
         )
         SELECT
           ?,
           l.user_id,
           'refund',
           -l.credits_delta,
           MIN(
             b.monthly_used,
             CASE
               WHEN l.monthly_delta < 0 OR l.topup_delta < 0 THEN -l.monthly_delta
               ELSE -l.credits_delta
             END
           ),
           (-l.credits_delta) - MIN(
             b.monthly_used,
             CASE
               WHEN l.monthly_delta < 0 OR l.topup_delta < 0 THEN -l.monthly_delta
               ELSE -l.credits_delta
             END
           ),
           l.note_id,
           l.model_id,
           'settled',
           ?,
           ?
         FROM credit_ledger l
         INNER JOIN credit_balances b
           ON b.user_id = l.user_id AND b.period_ym = ?
         WHERE l.id = ?
           AND l.user_id = ?
           AND l.status IN ('reserved', 'settled')
           AND l.credits_delta < 0`,
      )
      .bind(refundLedgerId, refundIdempotencyKey, nowIso, periodYm, input.ledgerId, input.userId);

    const restoreBalanceStmt = d1
      .prepare(
        `UPDATE credit_balances
         SET
           monthly_used = monthly_used - MIN(
             monthly_used,
             (
               SELECT CASE
                 WHEN monthly_delta < 0 OR topup_delta < 0 THEN -monthly_delta
                 ELSE -credits_delta
               END
               FROM credit_ledger
               WHERE id = ? AND user_id = ? AND status IN ('reserved', 'settled') AND credits_delta < 0
             )
           ),
           topup_balance = topup_balance + (
             (
               SELECT -credits_delta
               FROM credit_ledger
               WHERE id = ? AND user_id = ? AND status IN ('reserved', 'settled') AND credits_delta < 0
             ) - MIN(
               monthly_used,
               (
                 SELECT CASE
                   WHEN monthly_delta < 0 OR topup_delta < 0 THEN -monthly_delta
                   ELSE -credits_delta
                 END
                 FROM credit_ledger
                 WHERE id = ? AND user_id = ? AND status IN ('reserved', 'settled') AND credits_delta < 0
               )
             )
           ),
           updated_at = ?
         WHERE user_id = ?
           AND period_ym = ?
           AND EXISTS (
             SELECT 1
             FROM credit_ledger
             WHERE id = ? AND user_id = ? AND status IN ('reserved', 'settled') AND credits_delta < 0
           )
         RETURNING monthly_allowance, monthly_used, topup_balance`,
      )
      .bind(
        input.ledgerId,
        input.userId,
        input.ledgerId,
        input.userId,
        input.ledgerId,
        input.userId,
        nowIso,
        input.userId,
        periodYm,
        input.ledgerId,
        input.userId,
      );

    const markOriginalRefundedStmt = d1
      .prepare(
        `UPDATE credit_ledger
         SET status = 'refunded'
         WHERE id = ?
           AND user_id = ?
           AND status IN ('reserved', 'settled')
           AND credits_delta < 0
         RETURNING id, credits_delta`,
      )
      .bind(input.ledgerId, input.userId);

    const batchResults = await d1.batch([
      selectBeforeStmt,
      insertRefundLedgerStmt,
      restoreBalanceStmt,
      markOriginalRefundedStmt,
    ]);

    const beforeRow = batchResults[0]?.results[0] as BalanceNumericRow | undefined;
    const restoredRow = batchResults[2]?.results[0] as BalanceNumericRow | undefined;
    const markResult = batchResults[3];
    const markedRow = markResult?.results[0] as RefundMarkedRow | undefined;

    if (markResult && markResult.meta.changes === 1 && markedRow && restoredRow) {
      const refundedCredits = -markedRow.credits_delta;
      const restoredToMonthly = (beforeRow?.monthly_used ?? 0) - restoredRow.monthly_used;
      const restoredToTopup = restoredRow.topup_balance - (beforeRow?.topup_balance ?? 0);
      const remaining = toRemainingFromRow(restoredRow);

      return {
        ok: true,
        ledgerId: input.ledgerId,
        refundLedgerId,
        refundedCredits,
        restoredToMonthly,
        restoredToTopup,
        remainingCredits: remaining.totalRemaining,
        monthlyRemaining: remaining.monthlyRemaining,
        topupBalance: remaining.topupBalance,
        reason: input.reason ?? null,
      };
    }

    const existing = await d1
      .prepare(
        `SELECT id, status, credits_delta
         FROM credit_ledger
         WHERE id = ? AND user_id = ?`,
      )
      .bind(input.ledgerId, input.userId)
      .first<LedgerStatusRow>();

    if (!existing) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        ledgerId: input.ledgerId,
      };
    }

    const remaining = toRemainingFromRow(beforeRow);
    if (existing.status === 'refunded') {
      return {
        ok: false,
        code: 'ALREADY_REFUNDED',
        ledgerId: input.ledgerId,
        remainingCredits: remaining.totalRemaining,
      };
    }

    return {
      ok: false,
      code: 'NOT_REFUNDABLE',
      ledgerId: input.ledgerId,
      remainingCredits: remaining.totalRemaining,
    };
  }

  async function checkStorageQuota(
    userId: string,
    additionalBytes: number,
    now: Date = new Date(),
  ): Promise<StorageQuotaResult> {
    assertNonNegativeInteger(additionalBytes, 'additionalBytes');

    const { plan, balance } = await ensureUserBillingState(userId, now);
    const storageLimitBytes = plan.maxStorageMb * BYTES_PER_MB;
    const storageBytesUsed = balance.storageBytesUsed;
    const projectedBytes = storageBytesUsed + additionalBytes;
    const remainingBytes = Math.max(0, storageLimitBytes - storageBytesUsed);

    if (projectedBytes > storageLimitBytes) {
      return {
        ok: false,
        code: 'STORAGE_QUOTA_EXCEEDED',
        storageBytesUsed,
        storageLimitBytes,
        remainingBytes,
        projectedBytes,
      };
    }

    return {
      ok: true,
      storageBytesUsed,
      storageLimitBytes,
      remainingBytes,
      projectedBytes,
    };
  }

  async function adjustStorageBytes(
    userId: string,
    deltaBytes: number,
    now: Date = new Date(),
  ): Promise<StorageQuotaResult> {
    if (!Number.isSafeInteger(deltaBytes)) {
      throw new RangeError('deltaBytes must be a safe integer');
    }

    const { plan, balance } = await ensureUserBillingState(userId, now);
    const storageLimitBytes = plan.maxStorageMb * BYTES_PER_MB;
    const periodYm = balance.periodYm;
    const nowIso = now.toISOString();

    if (deltaBytes > 0) {
      const selectBeforeStmt = d1
        .prepare(
          `SELECT storage_bytes_used
           FROM credit_balances
           WHERE user_id = ? AND period_ym = ?`,
        )
        .bind(userId, periodYm);

      const updateStmt = d1
        .prepare(
          `UPDATE credit_balances
           SET
             storage_bytes_used = storage_bytes_used + ?,
             updated_at = ?
           WHERE user_id = ?
             AND period_ym = ?
             AND (storage_bytes_used + ?) <= ?
           RETURNING storage_bytes_used`,
        )
        .bind(deltaBytes, nowIso, userId, periodYm, deltaBytes, storageLimitBytes);

      const batchResults = await d1.batch<StorageNumericRow>([selectBeforeStmt, updateStmt]);
      const beforeRow = batchResults[0]?.results[0];
      const updateResult = batchResults[1];
      const updatedRow = updateResult?.results[0];

      if (!updateResult || updateResult.meta.changes === 0 || !updatedRow) {
        const currentBytes = beforeRow?.storage_bytes_used ?? balance.storageBytesUsed;
        return {
          ok: false,
          code: 'STORAGE_QUOTA_EXCEEDED',
          storageBytesUsed: currentBytes,
          storageLimitBytes,
          remainingBytes: Math.max(0, storageLimitBytes - currentBytes),
          projectedBytes: currentBytes + deltaBytes,
        };
      }

      const storageBytesUsed = updatedRow.storage_bytes_used;
      return {
        ok: true,
        storageBytesUsed,
        storageLimitBytes,
        remainingBytes: Math.max(0, storageLimitBytes - storageBytesUsed),
        projectedBytes: storageBytesUsed,
      };
    }

    const updated = await d1
      .prepare(
        `UPDATE credit_balances
         SET
           storage_bytes_used = MAX(0, storage_bytes_used + ?),
           updated_at = ?
         WHERE user_id = ?
           AND period_ym = ?
         RETURNING storage_bytes_used`,
      )
      .bind(deltaBytes, nowIso, userId, periodYm)
      .first<StorageNumericRow>();

    const storageBytesUsed = updated?.storage_bytes_used ?? 0;
    return {
      ok: true,
      storageBytesUsed,
      storageLimitBytes,
      remainingBytes: Math.max(0, storageLimitBytes - storageBytesUsed),
      projectedBytes: storageBytesUsed,
    };
  }

  return {
    getCurrentPeriodYm,
    ensureUserBillingState,
    getCreditSummary,
    getCreditLedger,
    reserveCredits,
    reserveActionCredits,
    settleCredits,
    refundCredits,
    checkStorageQuota,
    adjustStorageBytes,
  };
}
