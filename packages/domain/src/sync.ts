import { z } from 'zod';
import { ApiErrorCodeSchema, IdSchema, IsoDateTimeSchema } from './common';
import { SYNC_ENTITY_TYPES } from './constants';

export { SYNC_ENTITY_TYPES };

export const SyncEntityTypeSchema = z.enum(SYNC_ENTITY_TYPES);
export type SyncEntityType = z.infer<typeof SyncEntityTypeSchema>;

export const SyncOpSchema = z.enum(['upsert', 'delete']);
export type SyncOp = z.infer<typeof SyncOpSchema>;

export const SyncMutationSchema = z
  .object({
    mutationId: IdSchema,
    entityType: SyncEntityTypeSchema,
    entityId: IdSchema,
    op: SyncOpSchema,
    baseVersion: z.number().int().nonnegative().optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
    clientUpdatedAt: IsoDateTimeSchema,
  })
  .superRefine((data, ctx) => {
    if (data.op === 'upsert' && data.payload === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['payload'],
        message: 'payload is required for upsert mutations',
      });
    }
  });
export type SyncMutation = z.infer<typeof SyncMutationSchema>;

export const SyncPushRequestSchema = z.object({
  clientId: IdSchema.optional(),
  mutations: z.array(SyncMutationSchema).min(1).max(100),
});
export type SyncPushRequest = z.infer<typeof SyncPushRequestSchema>;

export const SyncPushItemStatusSchema = z.enum([
  'applied',
  'duplicate',
  'conflict_resolved',
  'quota_blocked',
  'rejected',
]);
export type SyncPushItemStatus = z.infer<typeof SyncPushItemStatusSchema>;

export const SyncPushItemResultSchema = z.object({
  mutationId: IdSchema,
  entityType: SyncEntityTypeSchema,
  entityId: IdSchema,
  status: SyncPushItemStatusSchema,
  serverVersion: z.number().int().nonnegative().optional(),
  syncSeq: z.number().int().nonnegative().optional(),
  deleted: z.boolean().optional(),
  deletedAt: IsoDateTimeSchema.nullable().optional(),
  conflictCopySaved: z.boolean().optional(),
  conflictCopyId: IdSchema.optional(),
  conflictCopyBody: z.string().optional(),
  errorCode: ApiErrorCodeSchema.optional(),
  errorMessage: z.string().min(1).optional(),
});
export type SyncPushItemResult = z.infer<typeof SyncPushItemResultSchema>;

export const SyncPushResponseSchema = z.object({
  serverSeq: z.number().int().nonnegative(),
  serverTime: IsoDateTimeSchema,
  results: z.array(SyncPushItemResultSchema),
});
export type SyncPushResponse = z.infer<typeof SyncPushResponseSchema>;

export const SyncPullChangeSchema = z.object({
  syncSeq: z.number().int().nonnegative(),
  entityType: SyncEntityTypeSchema,
  entityId: IdSchema,
  op: SyncOpSchema,
  version: z.number().int().nonnegative(),
  data: z.record(z.string(), z.unknown()).nullable(),
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable(),
});
export type SyncPullChange = z.infer<typeof SyncPullChangeSchema>;

export const SyncPullResponseSchema = z.object({
  cursor: z.number().int().nonnegative(),
  nextCursor: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  serverTime: IsoDateTimeSchema,
  changes: z.array(SyncPullChangeSchema),
});
export type SyncPullResponse = z.infer<typeof SyncPullResponseSchema>;

export const SyncHintEventSchema = z.object({
  type: z.literal('SYNC_HINT'),
  seq: z.number().int().nonnegative(),
  entityType: SyncEntityTypeSchema.optional(),
  entityId: IdSchema.optional(),
  timestamp: IsoDateTimeSchema.optional(),
});
export type SyncHintEvent = z.infer<typeof SyncHintEventSchema>;
