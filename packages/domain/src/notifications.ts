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

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function decodeStrictBase64Url(raw: string): Uint8Array | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !BASE64URL_PATTERN.test(trimmed)) {
    return null;
  }

  const firstPad = trimmed.indexOf('=');
  let unpadded = trimmed;
  if (firstPad !== -1) {
    if (trimmed.length % 4 !== 0) {
      return null;
    }
    const padLen = trimmed.length - firstPad;
    if (padLen > 2 || trimmed.slice(firstPad) !== '='.repeat(padLen)) {
      return null;
    }
    unpadded = trimmed.slice(0, firstPad);
    if ((4 - (unpadded.length % 4)) % 4 !== padLen) {
      return null;
    }
  }

  if (unpadded.length % 4 === 1) {
    return null;
  }

  const byteLen = Math.floor((unpadded.length * 3) / 4);
  const out = new Uint8Array(byteLen);
  let outIdx = 0;

  for (let i = 0; i < unpadded.length; i += 4) {
    const c0 = BASE64URL_ALPHABET.indexOf(unpadded.charAt(i));
    const c1 = BASE64URL_ALPHABET.indexOf(unpadded.charAt(i + 1));
    const has2 = i + 2 < unpadded.length;
    const has3 = i + 3 < unpadded.length;
    const c2 = has2 ? BASE64URL_ALPHABET.indexOf(unpadded.charAt(i + 2)) : 0;
    const c3 = has3 ? BASE64URL_ALPHABET.indexOf(unpadded.charAt(i + 3)) : 0;

    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      return null;
    }

    if (!has2 && (c1 & 0x0f) !== 0) {
      return null;
    }
    if (has2 && !has3 && (c2 & 0x03) !== 0) {
      return null;
    }

    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[outIdx] = (triple >>> 16) & 0xff;
    outIdx += 1;
    if (has2) {
      out[outIdx] = (triple >>> 8) & 0xff;
      outIdx += 1;
    }
    if (has3) {
      out[outIdx] = triple & 0xff;
      outIdx += 1;
    }
  }

  return out;
}

/**
 * Validates that a Web Push `p256dh` public key is a base64url-encoded 65-byte
 * uncompressed P-256 public key starting with `0x04`.
 */
export function isValidWebPushP256dhKey(raw: string): boolean {
  const bytes = decodeStrictBase64Url(raw);
  return bytes !== null && bytes.length === 65 && bytes[0] === 0x04;
}

/**
 * Validates that a Web Push `auth` secret is a base64url-encoded 16-byte value.
 */
export function isValidWebPushAuthSecret(raw: string): boolean {
  const bytes = decodeStrictBase64Url(raw);
  return bytes !== null && bytes.length === 16;
}

export const PushSubscriptionInputSchema = z
  .object({
    channelType: PushChannelTypeSchema.optional().default('web_push'),
    endpoint: z
      .string()
      .trim()
      .url()
      .max(2_048)
      .refine(isSafeWebPushEndpoint, 'Push endpoint must be a public HTTPS URL'),
    p256dh: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine(
        isValidWebPushP256dhKey,
        'p256dh must be a base64url-encoded 65-byte uncompressed P-256 public key (0x04 prefix)',
      )
      .nullable()
      .optional(),
    auth: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .refine(isValidWebPushAuthSecret, 'auth must be a base64url-encoded 16-byte secret')
      .nullable()
      .optional(),
    userAgent: z.string().trim().max(512).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.channelType === 'web_push') {
      const hasP256dh = typeof data.p256dh === 'string';
      const hasAuth = typeof data.auth === 'string';
      if (hasP256dh !== hasAuth) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: hasP256dh ? ['auth'] : ['p256dh'],
          message:
            'Web Push subscriptions supplying encryption keys must include both p256dh and auth',
        });
      }
    }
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
