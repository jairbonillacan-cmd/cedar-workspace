import { z } from "zod";
import { IdSchema, IsoDateTimeSchema } from "./common";

export const PeriodYmSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Period must use YYYY-MM format");
export type PeriodYm = z.infer<typeof PeriodYmSchema>;

export const PlanCodeSchema = z.enum(["beta_free", "pro"]);
export type PlanCode = z.infer<typeof PlanCodeSchema>;

export const PlanDefinitionSchema = z.object({
  code: PlanCodeSchema,
  monthlyCredits: z.number().int().nonnegative(),
  maxStorageMb: z.number().int().positive(),
  maxCalendars: z.number().int().nonnegative(),
  maxVoiceSecondsPerNote: z.number().int().positive(),
});
export type PlanDefinition = z.infer<typeof PlanDefinitionSchema>;

export const PLAN_DEFAULTS: Readonly<Record<PlanCode, PlanDefinition>> = {
  beta_free: {
    code: "beta_free",
    monthlyCredits: 100,
    maxStorageMb: 150,
    maxCalendars: 1,
    maxVoiceSecondsPerNote: 300,
  },
  pro: {
    code: "pro",
    monthlyCredits: 2000,
    maxStorageMb: 5120,
    maxCalendars: 5,
    maxVoiceSecondsPerNote: 300,
  },
};

export const CreditActionTypeSchema = z.enum([
  "text_extract",
  "reconcile",
  "voice_stt",
  "image_vision",
  "pdf_digital",
  "pdf_scanned",
  "refund",
  "monthly_grant",
  "topup",
]);
export type CreditActionType = z.infer<typeof CreditActionTypeSchema>;

export const CreditLedgerStatusSchema = z.enum(["reserved", "settled", "refunded"]);
export type CreditLedgerStatus = z.infer<typeof CreditLedgerStatusSchema>;

export const CreditBalanceSchema = z.object({
  userId: IdSchema,
  periodYm: PeriodYmSchema,
  monthlyAllowance: z.number().int().nonnegative(),
  monthlyUsed: z.number().int().nonnegative(),
  topupBalance: z.number().int().nonnegative(),
  storageBytesUsed: z.number().int().nonnegative(),
  updatedAt: IsoDateTimeSchema,
});
export type CreditBalance = z.infer<typeof CreditBalanceSchema>;

export const CreditLedgerEntrySchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  actionType: CreditActionTypeSchema,
  creditsDelta: z.number().int(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  voiceSeconds: z.number().int().nonnegative().nullable(),
  modelId: z.string().min(1).nullable(),
  estimatedCostUsd: z.number().nonnegative().nullable(),
  noteId: IdSchema.nullable(),
  status: CreditLedgerStatusSchema,
  createdAt: IsoDateTimeSchema,
});
export type CreditLedgerEntry = z.infer<typeof CreditLedgerEntrySchema>;

export const CreditSummarySchema = z.object({
  planCode: PlanCodeSchema,
  periodYm: PeriodYmSchema,
  monthlyAllowance: z.number().int().nonnegative(),
  monthlyUsed: z.number().int().nonnegative(),
  monthlyRemaining: z.number().int().nonnegative(),
  topupBalance: z.number().int().nonnegative(),
  totalRemaining: z.number().int().nonnegative(),
  storageBytesUsed: z.number().int().nonnegative(),
  storageLimitBytes: z.number().int().positive(),
  maxCalendars: z.number().int().nonnegative(),
  maxVoiceSecondsPerNote: z.number().int().positive(),
  resetAt: IsoDateTimeSchema,
});
export type CreditSummary = z.infer<typeof CreditSummarySchema>;

export const CREDIT_WEIGHTS = {
  TEXT_EXTRACT: 1,
  RECONCILE: 1,
  VOICE_PER_MINUTE: 1,
  IMAGE_VISION: 2,
  PDF_DIGITAL: 1,
  PDF_SCANNED_PER_5_PAGES: 2,
  PDF_SCANNED_PAGE_CHUNK: 5,
  MAX_VOICE_SECONDS: 300,
  MIN_VOICE_CREDITS: 1,
  MAX_VOICE_CREDITS: 5,
  MAX_IMAGES_PER_NOTE: 3,
  MAX_PDF_PAGES: 15,
} as const;

export const CreditCalculationInputSchema = z.discriminatedUnion("actionType", [
  z.object({
    actionType: z.literal("text_extract"),
  }),
  z.object({
    actionType: z.literal("reconcile"),
  }),
  z.object({
    actionType: z.literal("voice_stt"),
    voiceSeconds: z
      .number()
      .finite()
      .nonnegative()
      .max(
        CREDIT_WEIGHTS.MAX_VOICE_SECONDS,
        `Voice duration cannot exceed ${CREDIT_WEIGHTS.MAX_VOICE_SECONDS} seconds`,
      ),
  }),
  z.object({
    actionType: z.literal("image_vision"),
    imageCount: z
      .number()
      .int()
      .min(1)
      .max(
        CREDIT_WEIGHTS.MAX_IMAGES_PER_NOTE,
        `Image count cannot exceed ${CREDIT_WEIGHTS.MAX_IMAGES_PER_NOTE} images per note`,
      ),
  }),
  z.object({
    actionType: z.literal("pdf_digital"),
    pageCount: z.number().int().min(1).max(CREDIT_WEIGHTS.MAX_PDF_PAGES).optional(),
  }),
  z.object({
    actionType: z.literal("pdf_scanned"),
    pageCount: z
      .number()
      .int()
      .min(1)
      .max(
        CREDIT_WEIGHTS.MAX_PDF_PAGES,
        `Scanned PDF cannot exceed ${CREDIT_WEIGHTS.MAX_PDF_PAGES} pages`,
      ),
  }),
]);
export type CreditCalculationInput = z.infer<typeof CreditCalculationInputSchema>;

export function calculateRequiredCredits(input: CreditCalculationInput): number {
  const parsed = CreditCalculationInputSchema.parse(input);

  switch (parsed.actionType) {
    case "text_extract":
      return CREDIT_WEIGHTS.TEXT_EXTRACT;
    case "reconcile":
      return CREDIT_WEIGHTS.RECONCILE;
    case "voice_stt": {
      const minutes = Math.ceil(parsed.voiceSeconds / 60);
      const clampedMinutes = Math.min(
        CREDIT_WEIGHTS.MAX_VOICE_CREDITS,
        Math.max(CREDIT_WEIGHTS.MIN_VOICE_CREDITS, minutes),
      );
      return clampedMinutes * CREDIT_WEIGHTS.VOICE_PER_MINUTE;
    }
    case "image_vision":
      return parsed.imageCount * CREDIT_WEIGHTS.IMAGE_VISION;
    case "pdf_digital":
      return CREDIT_WEIGHTS.PDF_DIGITAL;
    case "pdf_scanned":
      return (
        Math.ceil(parsed.pageCount / CREDIT_WEIGHTS.PDF_SCANNED_PAGE_CHUNK) *
        CREDIT_WEIGHTS.PDF_SCANNED_PER_5_PAGES
      );
  }
}

export interface RemainingCredits {
  monthlyRemaining: number;
  topupBalance: number;
  totalRemaining: number;
}

export function getRemainingCredits(
  balance: Pick<CreditBalance, "monthlyAllowance" | "monthlyUsed" | "topupBalance">,
): RemainingCredits {
  const monthlyRemaining = Math.max(0, balance.monthlyAllowance - balance.monthlyUsed);
  const topupBalance = Math.max(0, balance.topupBalance);
  return {
    monthlyRemaining,
    topupBalance,
    totalRemaining: monthlyRemaining + topupBalance,
  };
}
