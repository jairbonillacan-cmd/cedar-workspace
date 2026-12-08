import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common';

export const CalendarProviderIdSchema = z.enum(['google', 'apple', 'outlook']);
export type CalendarProviderId = z.infer<typeof CalendarProviderIdSchema>;

export const CalendarConnectionStatusSchema = z.enum([
  'active',
  'needs_reauth',
  'disconnected',
  'error',
]);
export type CalendarConnectionStatus = z.infer<typeof CalendarConnectionStatusSchema>;

export const CalendarConnectionSummarySchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  providerId: CalendarProviderIdSchema,
  externalAccountEmail: z.string().email().nullable(),
  externalCalendarId: z.string().trim().min(1).max(255),
  calendarName: z.string().trim().max(200).nullable(),
  status: CalendarConnectionStatusSchema,
  lastSyncedAt: IsoDateTimeSchema.nullable(),
  watchExpiresAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type CalendarConnectionSummary = z.infer<typeof CalendarConnectionSummarySchema>;

export const ExternalCalendarListItemSchema = z.object({
  id: z.string().trim().min(1).max(255),
  summary: z.string().trim().min(1).max(200),
  primary: z.boolean(),
  accessRole: z.string().trim().min(1).max(64),
  timeZone: z.string().trim().min(1).max(64).nullable().optional(),
  backgroundColor: z.string().trim().min(1).max(32).nullable().optional(),
});
export type ExternalCalendarListItem = z.infer<typeof ExternalCalendarListItemSchema>;

export const UpdateCalendarConnectionInputSchema = z.object({
  externalCalendarId: z.string().trim().min(1).max(255),
  calendarName: z.string().trim().min(1).max(200),
});
export type UpdateCalendarConnectionInput = z.infer<typeof UpdateCalendarConnectionInputSchema>;

export const CalendarEventStatusSchema = z.enum([
  'proposed',
  'confirmed',
  'cancelled',
  'dismissed',
]);
export type CalendarEventStatus = z.infer<typeof CalendarEventStatusSchema>;

export const CalendarSyncStatusSchema = z.enum([
  'local_only',
  'pending',
  'synced',
  'conflict',
  'failed',
]);
export type CalendarSyncStatus = z.infer<typeof CalendarSyncStatusSchema>;

export const CalendarEventSchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4_000).nullable(),
  startAt: IsoDateTimeSchema,
  endAt: IsoDateTimeSchema,
  allDay: z.boolean(),
  timezone: z.string().trim().min(1).max(64),
  location: z.string().max(240).nullable(),
  status: CalendarEventStatusSchema,
  syncStatus: CalendarSyncStatusSchema,
  providerId: CalendarProviderIdSchema.nullable(),
  externalCalendarId: z.string().min(1).nullable(),
  externalEventId: z.string().min(1).nullable(),
  externalEtag: z.string().min(1).nullable(),
  recurrenceRule: z.string().max(255).nullable(),
  sourceNoteId: IdSchema.nullable(),
  sourceQuote: z.string().max(500).nullable(),
  reminderMinutesBefore: z.number().int().nonnegative().max(10_080).nullable(),
  version: z.number().int().nonnegative(),
  syncSeq: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable(),
});
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;

export const InMindStatusSchema = z.enum([
  'proposed',
  'active',
  'snoozed',
  'scheduled',
  'done',
  'archived',
  'dismissed',
]);
export type InMindStatus = z.infer<typeof InMindStatusSchema>;

export const InMindItemSchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  title: z.string().trim().min(1).max(200),
  context: z.string().max(2_000).nullable(),
  status: InMindStatusSchema,
  nudgeIntervalDays: z.number().int().min(1).max(60),
  nextNudgeAt: IsoDateTimeSchema.nullable(),
  nudgeCount: z.number().int().nonnegative(),
  ignoredNudgeCount: z.number().int().nonnegative(),
  sourceNoteId: IdSchema.nullable(),
  sourceQuote: z.string().max(500).nullable(),
  version: z.number().int().nonnegative(),
  syncSeq: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable(),
});
export type InMindItem = z.infer<typeof InMindItemSchema>;

export const CreateInMindInputSchema = z.object({
  id: IdSchema.optional(),
  title: z.string().trim().min(1).max(200),
  context: z.string().max(2_000).nullable().optional(),
  nudgeIntervalDays: z.number().int().min(1).max(60).optional(),
  sourceNoteId: IdSchema.nullable().optional(),
  sourceQuote: z.string().max(500).nullable().optional(),
});
export type CreateInMindInput = z.infer<typeof CreateInMindInputSchema>;

export const UpdateInMindInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  context: z.string().max(2_000).nullable().optional(),
  status: InMindStatusSchema.optional(),
  nudgeIntervalDays: z.number().int().min(1).max(60).optional(),
  nextNudgeAt: IsoDateTimeSchema.nullable().optional(),
  expectedVersion: z.number().int().nonnegative().optional(),
});
export type UpdateInMindInput = z.infer<typeof UpdateInMindInputSchema>;

export const SnoozeInMindInputSchema = z.object({
  days: z.number().int().min(1).max(60).optional(),
});
export type SnoozeInMindInput = z.infer<typeof SnoozeInMindInputSchema>;

export const FreeBusySlotSchema = z
  .object({
    startAt: IsoDateTimeSchema,
    endAt: IsoDateTimeSchema,
    source: z.enum(['internal', 'external']).optional(),
  })
  .refine((slot) => new Date(slot.endAt).getTime() > new Date(slot.startAt).getTime(), {
    message: 'endAt must be strictly after startAt',
    path: ['endAt'],
  });
export type FreeBusySlot = z.infer<typeof FreeBusySlotSchema>;
