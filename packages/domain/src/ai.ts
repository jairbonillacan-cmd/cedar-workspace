import { z } from 'zod';
import { FreeBusySlotSchema } from './calendar';
import { ApiErrorCodeSchema, IdSchema, IsoDateTimeSchema } from './common';
import { CreditActionTypeSchema } from './credits';
import { TAG_SLUG_MAX_LENGTH, TagSlugSchema } from './tags';
import { TaskPrioritySchema } from './tasks';

export const ProposedItemTypeSchema = z.enum(['task', 'event', 'in_mind', 'tag']);
export type ProposedItemType = z.infer<typeof ProposedItemTypeSchema>;

export const ReconciliationActionSchema = z.enum(['create', 'update', 'noop']);
export type ReconciliationAction = z.infer<typeof ReconciliationActionSchema>;

const ProposedItemBaseFields = {
  sourceQuote: z.string().trim().min(1).max(500),
  confidence: z.number().min(0).max(1),
  reconciliationAction: ReconciliationActionSchema,
  targetEntityId: IdSchema.optional(),
};

export const ProposedTaskSchema = z.object({
  type: z.literal('task'),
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
  type: z.literal('event'),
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
  type: z.literal('in_mind'),
  title: z.string().trim().min(1).max(200),
  context: z.string().trim().max(1_000).nullable().optional(),
  suggestedNudgeDays: z.number().int().min(1).max(30),
  ...ProposedItemBaseFields,
});
export type ProposedInMind = z.infer<typeof ProposedInMindSchema>;

export const ProposedTagSchema = z.object({
  type: z.literal('tag'),
  name: z.string().trim().min(1).max(TAG_SLUG_MAX_LENGTH),
  slug: TagSlugSchema,
  ...ProposedItemBaseFields,
});
export type ProposedTag = z.infer<typeof ProposedTagSchema>;

export const ProposedItemSchema = z.discriminatedUnion('type', [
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
    detectedLanguage: z.enum(['es', 'en', 'mixed']).optional(),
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
          path: ['events', i, 'endAt'],
          message: 'Event endAt must be strictly after startAt',
        });
      }
    }

    const validateReconciliationTargets = (
      items: readonly { reconciliationAction: ReconciliationAction; targetEntityId?: string }[],
      field: 'tags' | 'tasks' | 'events' | 'inMindItems',
    ): void => {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item?.reconciliationAction === 'update' && !item.targetEntityId) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field, i, 'targetEntityId'],
            message: "targetEntityId is required when reconciliationAction is 'update'",
          });
        }
      }
    };

    validateReconciliationTargets(data.tags, 'tags');
    validateReconciliationTargets(data.tasks, 'tasks');
    validateReconciliationTargets(data.events, 'events');
    validateReconciliationTargets(data.inMindItems, 'inMindItems');
  });
export type AiExtractionOutput = z.infer<typeof AiExtractionOutputSchema>;

export const AiActivityStatusSchema = z.enum([
  'queued',
  'processing',
  'completed',
  'failed',
  'refunded',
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
  inputTokens: z.number().int().nonnegative().nullable().optional(),
  outputTokens: z.number().int().nonnegative().nullable().optional(),
  itemsCreated: z.number().int().nonnegative(),
  itemsUpdated: z.number().int().nonnegative(),
  itemsDismissed: z.number().int().nonnegative(),
  summary: z.string().max(500).nullable(),
  errorCode: ApiErrorCodeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  completedAt: IsoDateTimeSchema.nullable(),
});
export type AiActivityEntry = z.infer<typeof AiActivityEntrySchema>;

export const AiTaskPatchStatusSchema = z.enum(['pending', 'in_progress', 'done']);
export type AiTaskPatchStatus = z.infer<typeof AiTaskPatchStatusSchema>;

export const NoteFeedbackTaskUpdateSchema = z.object({
  taskId: IdSchema,
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2_000).nullable().optional(),
  priority: TaskPrioritySchema.optional(),
  status: AiTaskPatchStatusSchema.optional(),
  dueAt: IsoDateTimeSchema.nullable().optional(),
  tag: z.string().trim().max(64).nullable().optional(),
  subtasksToAdd: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  sourceQuote: z.string().trim().max(500).nullable().optional(),
});
export type NoteFeedbackTaskUpdate = z.infer<typeof NoteFeedbackTaskUpdateSchema>;

export const NoteFeedbackOutputSchema = z.object({
  reply: z.string().trim().min(1).max(600),
  tasksToCreate: z.array(ProposedTaskSchema).max(20).default([]),
  tasksToUpdate: z.array(NoteFeedbackTaskUpdateSchema).max(20).default([]),
  taskIdsToArchive: z.array(IdSchema).max(20).default([]),
  eventsToCreate: z.array(ProposedEventSchema).max(10).default([]),
  inMindToCreate: z.array(ProposedInMindSchema).max(10).default([]),
});
export type NoteFeedbackOutput = z.infer<typeof NoteFeedbackOutputSchema>;

export const AgentActionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create_task'),
    task: ProposedTaskSchema,
  }),
  z.object({
    kind: z.literal('update_task'),
    taskId: IdSchema,
    taskTitle: z.string().trim().min(1).max(200).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2_000).nullable().optional(),
    priority: TaskPrioritySchema.optional(),
    status: AiTaskPatchStatusSchema.optional(),
    dueAt: IsoDateTimeSchema.nullable().optional(),
    tag: z.string().trim().max(64).nullable().optional(),
    subtasksToAdd: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  }),
  z.object({
    kind: z.literal('complete_task'),
    taskId: IdSchema,
    taskTitle: z.string().trim().min(1).max(200).optional(),
    completed: z.boolean(),
  }),
  z.object({
    kind: z.literal('archive_task'),
    taskId: IdSchema,
    taskTitle: z.string().trim().min(1).max(200).optional(),
  }),
  z.object({
    kind: z.literal('delete_task'),
    taskId: IdSchema,
    taskTitle: z.string().trim().min(1).max(200),
  }),
  z.object({
    kind: z.literal('create_event'),
    event: ProposedEventSchema,
  }),
  z.object({
    kind: z.literal('create_in_mind'),
    item: ProposedInMindSchema,
  }),
]);
export type AgentAction = z.infer<typeof AgentActionSchema>;

export const AgentTurnOutputSchema = z.object({
  reply: z.string().trim().min(1).max(2_000),
  actions: z.array(AgentActionSchema).max(12).default([]),
  requiresConfirmation: z.boolean().default(false),
});
export type AgentTurnOutput = z.infer<typeof AgentTurnOutputSchema>;
