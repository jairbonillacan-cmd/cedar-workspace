import { z } from 'zod';
import { CalendarEventSchema, InMindItemSchema } from './calendar';
import {
  IdSchema,
  IsoDateTimeSchema,
  LocaleSchema,
  ThemeModeSchema,
  TimeOfDaySchema,
} from './common';
import { CreditSummarySchema } from './credits';
import { NoteSchema } from './notes';
import { SyncEntityTypeSchema } from './sync';
import { TagSchema } from './tags';
import { TaskSchema } from './tasks';

export const NotificationKindSchema = z.enum(['exact', 'in_mind_nudge', 'daily_digest', 'system']);
export type NotificationKind = z.infer<typeof NotificationKindSchema>;

export const NotificationItemSchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  kind: NotificationKindSchema,
  entityType: SyncEntityTypeSchema.nullable(),
  entityId: IdSchema.nullable(),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(1_000),
  deepLink: z.string().max(500).nullable(),
  readAt: IsoDateTimeSchema.nullable(),
  dismissedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
});
export type NotificationItem = z.infer<typeof NotificationItemSchema>;

export const PushChannelTypeSchema = z.enum(['web_push', 'expo', 'tauri']);
export type PushChannelType = z.infer<typeof PushChannelTypeSchema>;

const IPV4_LITERAL_REGEX = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const BLOCKED_PUSH_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.lan',
] as const;

/**
 * Validates that a Web Push subscription endpoint uses HTTPS on the default port (443)
 * and does not target loopback, IP literals, private/internal domains, or embedded credentials.
 */
export function isSafeWebPushEndpoint(rawEndpoint: string): boolean {
  const trimmed = rawEndpoint.trim();
  if (trimmed.length === 0 || trimmed.length > 2_048) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return false;
  }
  if (parsed.port.length > 0 && parsed.port !== '443') {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (host.length === 0 || !host.includes('.')) {
    return false;
  }
  // Reject IPv6 brackets, colons, IPv4 literals, and integer/hex IP encodings.
  if (host.includes(':') || host.startsWith('[') || IPV4_LITERAL_REGEX.test(host)) {
    return false;
  }
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    return false;
  }
  if (
    host === 'localhost' ||
    host === 'metadata.google.internal' ||
    BLOCKED_PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return false;
  }

  return true;
}

export const PushSubscriptionInputSchema = z.object({
  channelType: PushChannelTypeSchema.optional().default('web_push'),
  endpoint: z
    .string()
    .trim()
    .url()
    .max(2_048)
    .refine(isSafeWebPushEndpoint, 'Push endpoint must be a public HTTPS URL'),
  p256dh: z.string().trim().min(16).max(512).nullable().optional(),
  auth: z.string().trim().min(8).max(256).nullable().optional(),
  userAgent: z.string().trim().max(512).nullable().optional(),
});
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionInputSchema>;

export const PushSubscriptionSummarySchema = z.object({
  id: IdSchema,
  channelType: PushChannelTypeSchema,
  endpoint: z.string().url(),
  createdAt: IsoDateTimeSchema,
  lastUsedAt: IsoDateTimeSchema.nullable(),
});
export type PushSubscriptionSummary = z.infer<typeof PushSubscriptionSummarySchema>;

export const NotificationPreferencesSchema = z.object({
  locale: LocaleSchema,
  theme: ThemeModeSchema,
  timezone: z.string().trim().min(1).max(64),
  defaultAiEnabled: z.boolean(),
  autoAcceptAi: z.boolean(),
  quietHoursStart: TimeOfDaySchema.nullable(),
  quietHoursEnd: TimeOfDaySchema.nullable(),
  morningDigestTime: TimeOfDaySchema.nullable(),
  morningDigestEmailEnabled: z.boolean(),
  activePushSubscriptions: z.number().int().nonnegative(),
});
export type NotificationPreferences = z.infer<typeof NotificationPreferencesSchema>;

export const UpdateNotificationPreferencesInputSchema = z.object({
  locale: LocaleSchema.optional(),
  theme: ThemeModeSchema.optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  defaultAiEnabled: z.boolean().optional(),
  autoAcceptAi: z.boolean().optional(),
  quietHoursStart: TimeOfDaySchema.nullable().optional(),
  quietHoursEnd: TimeOfDaySchema.nullable().optional(),
  morningDigestTime: TimeOfDaySchema.nullable().optional(),
  morningDigestEmailEnabled: z.boolean().optional(),
});
export type UpdateNotificationPreferencesInput = z.infer<
  typeof UpdateNotificationPreferencesInputSchema
>;

export const AccountExportBundleSchema = z.object({
  exportedAt: IsoDateTimeSchema,
  schemaVersion: z.literal(1),
  user: z.object({
    id: IdSchema,
    email: z.string().email(),
    name: z.string(),
    locale: LocaleSchema,
    timezone: z.string(),
    createdAt: IsoDateTimeSchema,
  }),
  notes: z.array(NoteSchema),
  tasks: z.array(TaskSchema),
  calendarEvents: z.array(CalendarEventSchema),
  inMindItems: z.array(InMindItemSchema),
  tags: z.array(TagSchema),
  credits: CreditSummarySchema.nullable(),
});
export type AccountExportBundle = z.infer<typeof AccountExportBundleSchema>;

export const AccountDeleteResultSchema = z.object({
  deleted: z.literal(true),
  deletedAt: IsoDateTimeSchema,
  purgedR2Objects: z.number().int().nonnegative(),
  revokedConnections: z.number().int().nonnegative(),
});
export type AccountDeleteResult = z.infer<typeof AccountDeleteResultSchema>;
