import { z } from "zod";
import { FreeBusySlotSchema } from "./calendar";
import { ApiErrorCodeSchema, IdSchema, IsoDateTimeSchema } from "./common";
import { CreditActionTypeSchema } from "./credits";
import { TAG_SLUG_MAX_LENGTH, TagSlugSchema } from "./tags";
import { TaskPrioritySchema } from "./tasks";

export const ProposedItemTypeSchema = z.enum(["task", "event", "in_mind", "tag"]);
export type ProposedItemType = z.infer<typeof ProposedItemTypeSchema>;

export const ReconciliationActionSchema = z.enum(["create", "update", "noop"]);
export type ReconciliationAction = z.infer<typeof ReconciliationActionSchema>;

const ProposedItemBaseFields = {
  sourceQuote: z.string().trim().min(1).max(500),
  confidence: z.number().min(0).max(1),
  reconciliationAction: ReconciliationActionSchema,
  targetEntityId: IdSchema.optional(),
};

export const ProposedTaskSchema = z.object({
  type: z.literal("task"),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2_000).nullable().optional(),
  priority: TaskPrioritySchema,
  dueAt: IsoDateTimeSchema.nullable().optional(),
  estimatedMinutes: z.number().int().positive().max(1_440).nullable().optional(),
  subtasks: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  ...ProposedItemBaseFields,
});
export type ProposedTask = z.infer<typeof ProposedTaskSchema>;

export const ProposedEventSchema = z.object({
  type: z.literal("event"),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2_000).nullable().optional(),
  startAt: IsoDateTimeSchema,
  endAt: IsoDateTimeSchema,
  allDay: z.boolean().optional(),
  location: z.string().trim().max(240).nullable().optional(),
  conflictDetected: z.boolean(),
  suggestedAlternativeSlot: FreeBusySlotSchema.nullable().optional(),
  ...ProposedItemBaseFields,
});
export type ProposedEvent = z.infer<typeof ProposedEventSchema>;

export const ProposedInMindSchema = z.object({
  type: z.literal("in_mind"),
  title: z.string().trim().min(1).max(200),
  context: z.string().trim().max(1_000).nullable().optional(),
  suggestedNudgeDays: z.number().int().min(1).max(30),
  ...ProposedItemBaseFields,
});
export type ProposedInMind = z.infer<typeof ProposedInMindSchema>;

export const ProposedTagSchema = z.object({
  type: z.literal("tag"),
  name: z.string().trim().min(1).max(TAG_SLUG_MAX_LENGTH),
  slug: TagSlugSchema,
  ...ProposedItemBaseFields,
});
export type ProposedTag = z.infer<typeof ProposedTagSchema>;

export const ProposedItemSchema = z.discriminatedUnion("type", [
  ProposedTaskSchema,
  ProposedEventSchema,
  ProposedInMindSchema,
  ProposedTagSchema,
]);
export type ProposedItem = z.infer<typeof ProposedItemSchema>;

export const AiExtractionOutputSchema = z
  .object({
    suggestedTitle: z.string().trim().min(1).max(240).nullable(),
    summary: z.string().trim().max(2_000).nullable(),
    extractedTextFromMedia: z.string().max(100_000).nullable().optional(),
    detectedLanguage: z.enum(["es", "en", "mixed"]).optional(),
    tags: z.array(ProposedTagSchema).max(5),
    tasks: z.array(ProposedTaskSchema).max(30),
    events: z.array(ProposedEventSchema).max(20),
    inMindItems: z.array(ProposedInMindSchema).max(20),
  })
  .superRefine((data, ctx) => {
    for (let i = 0; i < data.events.length; i += 1) {
      const event = data.events[i];
      if (!event) {
        continue;
      }
      if (new Date(event.endAt).getTime() <= new Date(event.startAt).getTime()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["events", i, "endAt"],
          message: "Event endAt must be strictly after startAt",
        });
      }
    }

    const validateReconciliationTargets = (
      items: readonly { reconciliationAction: ReconciliationAction; targetEntityId?: string }[],
      field: "tags" | "tasks" | "events" | "inMindItems",
    ): void => {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item?.reconciliationAction === "update" && !item.targetEntityId) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field, i, "targetEntityId"],
            message: "targetEntityId is required when reconciliationAction is 'update'",
          });
        }
      }
    };

    validateReconciliationTargets(data.tags, "tags");
    validateReconciliationTargets(data.tasks, "tasks");
    validateReconciliationTargets(data.events, "events");
    validateReconciliationTargets(data.inMindItems, "inMindItems");
  });
export type AiExtractionOutput = z.infer<typeof AiExtractionOutputSchema>;

export const AiActivityStatusSchema = z.enum([
  "queued",
  "processing",
  "completed",
  "failed",
  "refunded",
]);
export type AiActivityStatus = z.infer<typeof AiActivityStatusSchema>;

export const AiActivityEntrySchema = z.object({
  id: IdSchema,
  noteId: IdSchema,
  userId: IdSchema,
  actionType: CreditActionTypeSchema,
  status: AiActivityStatusSchema,
  creditsCharged: z.number().int().nonnegative(),
  modelId: z.string().min(1).nullable(),
  itemsCreated: z.number().int().nonnegative(),
  itemsUpdated: z.number().int().nonnegative(),
  itemsDismissed: z.number().int().nonnegative(),
  summary: z.string().max(500).nullable(),
  errorCode: ApiErrorCodeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  completedAt: IsoDateTimeSchema.nullable(),
});
export type AiActivityEntry = z.infer<typeof AiActivityEntrySchema>;
