import { describe, expect, it } from "vitest";
import {
  ApiErrorResponseSchema,
  CalendarEventSchema,
  CreateTaskInputSchema,
  FreeBusySlotSchema,
  InMindItemSchema,
  IsoDateTimeSchema,
  SyncHintEventSchema,
  SyncMutationSchema,
  SyncPullResponseSchema,
  SyncPushRequestSchema,
  SyncPushResponseSchema,
  TaskSchema,
  UpdateTaskInputSchema,
  UserProfileSchema,
} from "../src/index";

describe("sync contracts and core entity schemas", () => {
  describe("sync mutations and responses", () => {
    it("accepts upsert mutations with payload and delete mutations without payload", () => {
      const upsert = SyncMutationSchema.parse({
        mutationId: "mut_01",
        entityType: "note",
        entityId: "note_01",
        op: "upsert",
        baseVersion: 2,
        payload: { title: "Lista", body: "Comprar café" },
        clientUpdatedAt: "2026-12-06T16:00:00Z",
      });
      expect(upsert.op).toBe("upsert");

      const del = SyncMutationSchema.parse({
        mutationId: "mut_02",
        entityType: "subtask",
        entityId: "sub_01",
        op: "delete",
        baseVersion: 1,
        clientUpdatedAt: "2026-12-06T16:01:00Z",
      });
      expect(del.payload).toBeUndefined();
    });

    it("rejects upsert mutations missing payload and empty push batches", () => {
      expect(
        SyncMutationSchema.safeParse({
          mutationId: "mut_03",
          entityType: "task",
          entityId: "task_01",
          op: "upsert",
          clientUpdatedAt: "2026-12-06T16:00:00Z",
        }).success,
      ).toBe(false);

      expect(
        SyncPushRequestSchema.safeParse({
          mutations: [],
        }).success,
      ).toBe(false);
    });

    it("validates push response, pull response, and compact SYNC_HINT event", () => {
      const pushRes = SyncPushResponseSchema.parse({
        serverSeq: 42,
        serverTime: "2026-12-06T16:05:00Z",
        results: [
          {
            mutationId: "mut_01",
            entityType: "note",
            entityId: "note_01",
            status: "conflict_resolved",
            serverVersion: 3,
            syncSeq: 41,
            conflictCopySaved: true,
          },
          {
            mutationId: "mut_02",
            entityType: "note",
            entityId: "note_02",
            status: "quota_blocked",
            serverVersion: 1,
            syncSeq: 42,
            errorCode: "INSUFFICIENT_CREDITS",
            errorMessage: "Monthly credits exhausted; note saved without AI.",
          },
        ],
      });
      expect(pushRes.results).toHaveLength(2);

      const pullRes = SyncPullResponseSchema.parse({
        cursor: 40,
        nextCursor: 42,
        hasMore: false,
        serverTime: "2026-12-06T16:05:01Z",
        changes: [
          {
            syncSeq: 41,
            entityType: "in_mind",
            entityId: "mind_01",
            op: "upsert",
            version: 1,
            data: { title: "Cotizar seguro" },
            updatedAt: "2026-12-06T16:04:00Z",
            deletedAt: null,
          },
          {
            syncSeq: 42,
            entityType: "calendar_event",
            entityId: "evt_01",
            op: "delete",
            version: 4,
            data: null,
            updatedAt: "2026-12-06T16:04:30Z",
            deletedAt: "2026-12-06T16:04:30Z",
          },
        ],
      });
      expect(pullRes.nextCursor).toBe(42);

      const minimalHint = SyncHintEventSchema.parse({
        type: "SYNC_HINT",
        seq: 42,
      });
      expect(minimalHint.seq).toBe(42);
    });
  });

  describe("tasks, calendar, in-mind, and common contracts", () => {
    it("validates TaskSchema with traceability, embedded note, subtasks, and sync metadata", () => {
      const task = TaskSchema.parse({
        id: "task_01",
        userId: "user_01",
        title: "Preparar reporte mensual",
        description: "Incluir métricas de noviembre",
        status: "in_progress",
        priority: "high",
        dueAt: "2026-12-09T18:00:00-06:00",
        scheduledStartAt: null,
        scheduledEndAt: null,
        estimatedMinutes: 45,
        sourceNoteId: "note_01",
        sourceQuote: "preparar el reporte mensual antes del miércoles",
        embeddedNote: "## Puntos clave\n- Retención\n- Costo IA",
        sortOrder: 100,
        completedAt: null,
        subtasks: [
          {
            id: "sub_01",
            taskId: "task_01",
            userId: "user_01",
            title: "Exportar cifras",
            completed: true,
            sortOrder: 0,
            version: 1,
            syncSeq: 12,
            createdAt: "2026-12-06T15:00:00Z",
            updatedAt: "2026-12-06T15:10:00Z",
            deletedAt: null,
          },
        ],
        version: 3,
        syncSeq: 15,
        createdAt: "2026-12-06T15:00:00Z",
        updatedAt: "2026-12-06T15:30:00Z",
        deletedAt: null,
      });
      expect(task.subtasks?.[0]?.completed).toBe(true);

      expect(
        CreateTaskInputSchema.safeParse({
          title: "Comprar despensa",
          priority: "low",
        }).success,
      ).toBe(true);

      expect(
        UpdateTaskInputSchema.safeParse({
          status: "done",
          expectedVersion: 3,
        }).success,
      ).toBe(true);
    });

    it("validates CalendarEventSchema, InMindItemSchema, and FreeBusySlotSchema", () => {
      const event = CalendarEventSchema.parse({
        id: "evt_01",
        userId: "user_01",
        title: "Cita médica",
        description: null,
        startAt: "2026-12-10T10:00:00-06:00",
        endAt: "2026-12-10T11:00:00-06:00",
        allDay: false,
        timezone: "America/Mexico_City",
        location: "Clínica Central",
        status: "confirmed",
        syncStatus: "pending",
        providerId: "google",
        externalCalendarId: "primary",
        externalEventId: null,
        externalEtag: null,
        recurrenceRule: null,
        sourceNoteId: "note_01",
        sourceQuote: "cita médica el jueves a las 10",
        reminderMinutesBefore: 10,
        version: 1,
        syncSeq: 20,
        createdAt: "2026-12-06T16:00:00Z",
        updatedAt: "2026-12-06T16:00:00Z",
        deletedAt: null,
      });
      expect(event.syncStatus).toBe("pending");

      const inMind = InMindItemSchema.parse({
        id: "mind_01",
        userId: "user_01",
        title: "Pensar regalo de cumpleaños",
        context: "Preguntar talla primero",
        status: "active",
        nudgeIntervalDays: 3,
        nextNudgeAt: "2026-12-09T09:00:00-06:00",
        nudgeCount: 0,
        ignoredNudgeCount: 0,
        sourceNoteId: "note_02",
        sourceQuote: "pensar regalo de cumpleaños",
        version: 1,
        syncSeq: 21,
        createdAt: "2026-12-06T16:00:00Z",
        updatedAt: "2026-12-06T16:00:00Z",
        deletedAt: null,
      });
      expect(inMind.nudgeIntervalDays).toBe(3);

      expect(
        FreeBusySlotSchema.safeParse({
          startAt: "2026-12-10T10:00:00Z",
          endAt: "2026-12-10T10:00:00Z",
        }).success,
      ).toBe(false);
    });

    it("validates UserProfileSchema, ApiErrorResponseSchema, and ISO timestamps with offsets", () => {
      expect(IsoDateTimeSchema.safeParse("2026-12-06T16:00:00Z").success).toBe(true);
      expect(IsoDateTimeSchema.safeParse("2026-12-06T16:00:00-06:00").success).toBe(true);
      expect(IsoDateTimeSchema.safeParse("2026-12-06T16:00:00").success).toBe(false);

      const profile = UserProfileSchema.parse({
        id: "user_01",
        email: "demo@cedar.local",
        emailVerified: true,
        name: "Usuario Demo",
        avatarUrl: null,
        locale: "es",
        theme: "system",
        timezone: "America/Mexico_City",
        defaultAiEnabled: true,
        autoAcceptAi: false,
        quietHoursStart: "22:00",
        quietHoursEnd: "08:00",
        morningDigestTime: "08:00",
        morningDigestEmailEnabled: false,
        createdAt: "2026-12-06T12:00:00Z",
        updatedAt: "2026-12-06T12:00:00Z",
      });
      expect(profile.locale).toBe("es");

      const errorPayload = ApiErrorResponseSchema.parse({
        error: {
          code: "INSUFFICIENT_CREDITS",
          message: "Not enough monthly credits",
          details: { required: 2, remaining: 1 },
          requestId: "req_123",
        },
      });
      expect(errorPayload.error.code).toBe("INSUFFICIENT_CREDITS");
    });
  });
});
