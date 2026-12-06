import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common';

export const TaskStatusSchema = z.enum(['proposed', 'todo', 'in_progress', 'done', 'dismissed']);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskPrioritySchema = z.enum(['low', 'medium', 'high']);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

export const SubtaskSchema = z.object({
  id: IdSchema,
  taskId: IdSchema,
  userId: IdSchema,
  title: z.string().trim().min(1).max(200),
  completed: z.boolean(),
  sortOrder: z.number().int().nonnegative(),
  version: z.number().int().nonnegative(),
  syncSeq: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable(),
});
export type Subtask = z.infer<typeof SubtaskSchema>;

export const TaskSchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4_000).nullable(),
  status: TaskStatusSchema,
  priority: TaskPrioritySchema,
  dueAt: IsoDateTimeSchema.nullable(),
  scheduledStartAt: IsoDateTimeSchema.nullable(),
  scheduledEndAt: IsoDateTimeSchema.nullable(),
  estimatedMinutes: z.number().int().positive().max(1_440).nullable(),
  sourceNoteId: IdSchema.nullable(),
  sourceQuote: z.string().max(500).nullable(),
  embeddedNote: z.string().max(20_000).nullable(),
  sortOrder: z.number().int().nonnegative(),
  completedAt: IsoDateTimeSchema.nullable(),
  subtasks: z.array(SubtaskSchema).optional(),
  version: z.number().int().nonnegative(),
  syncSeq: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable(),
});
export type Task = z.infer<typeof TaskSchema>;

export const CreateTaskInputSchema = z.object({
  id: IdSchema.optional(),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4_000).nullable().optional(),
  status: TaskStatusSchema.optional(),
  priority: TaskPrioritySchema.optional(),
  dueAt: IsoDateTimeSchema.nullable().optional(),
  scheduledStartAt: IsoDateTimeSchema.nullable().optional(),
  scheduledEndAt: IsoDateTimeSchema.nullable().optional(),
  estimatedMinutes: z.number().int().positive().max(1_440).nullable().optional(),
  sourceNoteId: IdSchema.nullable().optional(),
  sourceQuote: z.string().max(500).nullable().optional(),
  embeddedNote: z.string().max(20_000).nullable().optional(),
  sortOrder: z.number().int().nonnegative().optional(),
  subtasks: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        completed: z.boolean().optional(),
      }),
    )
    .max(30)
    .optional(),
});
export type CreateTaskInput = z.infer<typeof CreateTaskInputSchema>;

export const UpdateTaskInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4_000).nullable().optional(),
  status: TaskStatusSchema.optional(),
  priority: TaskPrioritySchema.optional(),
  dueAt: IsoDateTimeSchema.nullable().optional(),
  scheduledStartAt: IsoDateTimeSchema.nullable().optional(),
  scheduledEndAt: IsoDateTimeSchema.nullable().optional(),
  estimatedMinutes: z.number().int().positive().max(1_440).nullable().optional(),
  embeddedNote: z.string().max(20_000).nullable().optional(),
  sortOrder: z.number().int().nonnegative().optional(),
  expectedVersion: z.number().int().nonnegative().optional(),
  clientUpdatedAt: IsoDateTimeSchema.optional(),
});
export type UpdateTaskInput = z.infer<typeof UpdateTaskInputSchema>;
