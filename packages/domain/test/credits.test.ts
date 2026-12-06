import { describe, expect, it } from "vitest";
import {
  CREDIT_WEIGHTS,
  CreditBalanceSchema,
  CreditLedgerEntrySchema,
  CreditSummarySchema,
  PLAN_DEFAULTS,
  PlanDefinitionSchema,
  calculateRequiredCredits,
  getRemainingCredits,
} from "../src/index";

describe("credits domain", () => {
  describe("PLAN_DEFAULTS", () => {
    it("matches beta_free and pro entitlements from PRD and ADR-003", () => {
      expect(PlanDefinitionSchema.parse(PLAN_DEFAULTS.beta_free)).toEqual({
        code: "beta_free",
        monthlyCredits: 100,
        maxStorageMb: 150,
        maxCalendars: 1,
        maxVoiceSecondsPerNote: 300,
      });

      expect(PlanDefinitionSchema.parse(PLAN_DEFAULTS.pro)).toEqual({
        code: "pro",
        monthlyCredits: 2000,
        maxStorageMb: 5120,
        maxCalendars: 5,
        maxVoiceSecondsPerNote: 300,
      });
    });
  });

  describe("calculateRequiredCredits", () => {
    it("charges 1 credit for text extraction and incremental reconciliation", () => {
      expect(calculateRequiredCredits({ actionType: "text_extract" })).toBe(
        CREDIT_WEIGHTS.TEXT_EXTRACT,
      );
      expect(calculateRequiredCredits({ actionType: "reconcile" })).toBe(CREDIT_WEIGHTS.RECONCILE);
    });

    it("charges 1 credit per minute rounded up for voice (clamped 1..5 for <= 300s)", () => {
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 0 })).toBe(1);
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 0.2 })).toBe(1);
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 1 })).toBe(1);
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 59 })).toBe(1);
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 60 })).toBe(1);
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 61 })).toBe(2);
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 120 })).toBe(2);
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 121 })).toBe(3);
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 180 })).toBe(3);
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 240 })).toBe(4);
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 241 })).toBe(5);
      expect(calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 300 })).toBe(5);
    });

    it("rejects voice duration above 300 seconds or negative/non-finite values", () => {
      expect(() =>
        calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 300.1 }),
      ).toThrow();
      expect(() =>
        calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: 301 }),
      ).toThrow();
      expect(() =>
        calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: -1 }),
      ).toThrow();
      expect(() =>
        calculateRequiredCredits({ actionType: "voice_stt", voiceSeconds: Number.NaN }),
      ).toThrow();
      expect(() =>
        calculateRequiredCredits({
          actionType: "voice_stt",
          voiceSeconds: Number.POSITIVE_INFINITY,
        }),
      ).toThrow();
    });

    it("charges 2 credits per image up to 3 images per note", () => {
      expect(calculateRequiredCredits({ actionType: "image_vision", imageCount: 1 })).toBe(2);
      expect(calculateRequiredCredits({ actionType: "image_vision", imageCount: 2 })).toBe(4);
      expect(calculateRequiredCredits({ actionType: "image_vision", imageCount: 3 })).toBe(6);

      expect(() =>
        calculateRequiredCredits({ actionType: "image_vision", imageCount: 0 }),
      ).toThrow();
      expect(() =>
        calculateRequiredCredits({ actionType: "image_vision", imageCount: 4 }),
      ).toThrow();
      expect(() =>
        calculateRequiredCredits({ actionType: "image_vision", imageCount: 1.5 }),
      ).toThrow();
    });

    it("charges 1 credit for digital PDFs within the 15-page MVP limit", () => {
      expect(calculateRequiredCredits({ actionType: "pdf_digital" })).toBe(1);
      expect(calculateRequiredCredits({ actionType: "pdf_digital", pageCount: 1 })).toBe(1);
      expect(calculateRequiredCredits({ actionType: "pdf_digital", pageCount: 15 })).toBe(1);

      expect(() => calculateRequiredCredits({ actionType: "pdf_digital", pageCount: 0 })).toThrow();
      expect(() =>
        calculateRequiredCredits({ actionType: "pdf_digital", pageCount: 16 }),
      ).toThrow();
    });

    it("charges 2 credits per 5-page chunk for scanned PDFs", () => {
      expect(calculateRequiredCredits({ actionType: "pdf_scanned", pageCount: 1 })).toBe(2);
      expect(calculateRequiredCredits({ actionType: "pdf_scanned", pageCount: 5 })).toBe(2);
      expect(calculateRequiredCredits({ actionType: "pdf_scanned", pageCount: 6 })).toBe(4);
      expect(calculateRequiredCredits({ actionType: "pdf_scanned", pageCount: 10 })).toBe(4);
      expect(calculateRequiredCredits({ actionType: "pdf_scanned", pageCount: 11 })).toBe(6);
      expect(calculateRequiredCredits({ actionType: "pdf_scanned", pageCount: 15 })).toBe(6);

      expect(() => calculateRequiredCredits({ actionType: "pdf_scanned", pageCount: 0 })).toThrow();
      expect(() =>
        calculateRequiredCredits({ actionType: "pdf_scanned", pageCount: 16 }),
      ).toThrow();
      expect(() =>
        calculateRequiredCredits({ actionType: "pdf_scanned", pageCount: 2.5 }),
      ).toThrow();
    });
  });

  describe("getRemainingCredits and credit schemas", () => {
    it("computes remaining monthly and topup balances safely", () => {
      expect(
        getRemainingCredits({
          monthlyAllowance: 100,
          monthlyUsed: 35,
          topupBalance: 25,
        }),
      ).toEqual({
        monthlyRemaining: 65,
        topupBalance: 25,
        totalRemaining: 90,
      });

      expect(
        getRemainingCredits({
          monthlyAllowance: 100,
          monthlyUsed: 120,
          topupBalance: 10,
        }),
      ).toEqual({
        monthlyRemaining: 0,
        topupBalance: 10,
        totalRemaining: 10,
      });
    });

    it("validates CreditBalanceSchema, CreditLedgerEntrySchema, and CreditSummarySchema", () => {
      const balance = CreditBalanceSchema.parse({
        userId: "user_01",
        periodYm: "2026-12",
        monthlyAllowance: 100,
        monthlyUsed: 12,
        topupBalance: 0,
        storageBytesUsed: 2_048_000,
        updatedAt: "2026-12-06T16:00:00Z",
      });
      expect(balance.monthlyUsed).toBe(12);

      expect(
        CreditBalanceSchema.safeParse({
          ...balance,
          periodYm: "2026-13",
        }).success,
      ).toBe(false);

      const ledger = CreditLedgerEntrySchema.parse({
        id: "led_01",
        userId: "user_01",
        actionType: "voice_stt",
        creditsDelta: -2,
        inputTokens: 450,
        outputTokens: 210,
        voiceSeconds: 95,
        modelId: "deepseek/deepseek-v4.1-flash",
        estimatedCostUsd: 0.0012,
        noteId: "note_01",
        status: "settled",
        createdAt: "2026-12-06T16:05:00Z",
      });
      expect(ledger.status).toBe("settled");

      const summary = CreditSummarySchema.parse({
        planCode: "beta_free",
        periodYm: "2026-12",
        monthlyAllowance: 100,
        monthlyUsed: 12,
        monthlyRemaining: 88,
        topupBalance: 0,
        totalRemaining: 88,
        storageBytesUsed: 2_048_000,
        storageLimitBytes: 150 * 1024 * 1024,
        maxCalendars: 1,
        maxVoiceSecondsPerNote: 300,
        resetAt: "2027-01-01T00:00:00Z",
      });
      expect(summary.totalRemaining).toBe(88);
    });
  });
});
