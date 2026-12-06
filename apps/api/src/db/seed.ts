import { PLAN_DEFAULTS } from '@cedar/domain';
import type { CedarDb } from './client';
import { planDefinitions } from './schema';

/**
 * Idempotently ensures default Cedar plan definitions (`beta_free`, `pro`) exist in D1.
 */
export async function ensureDefaultPlans(db: CedarDb): Promise<void> {
  const now = new Date().toISOString();
  const rows = Object.values(PLAN_DEFAULTS).map((plan) => ({
    code: plan.code,
    monthlyCredits: plan.monthlyCredits,
    maxStorageMb: plan.maxStorageMb,
    maxCalendars: plan.maxCalendars,
    maxVoiceSecondsPerNote: plan.maxVoiceSecondsPerNote,
    createdAt: now,
    updatedAt: now,
  }));

  await db.insert(planDefinitions).values(rows).onConflictDoNothing();
}
