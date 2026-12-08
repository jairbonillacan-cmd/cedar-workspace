import {
  type ApiErrorCode,
  type Locale,
  type NotificationItem,
  type NotificationKind,
  type NotificationPreferences,
  type PushChannelType,
  type PushSubscriptionInput,
  PushSubscriptionInputSchema,
  type PushSubscriptionSummary,
  type SyncEntityType,
  type UpdateNotificationPreferencesInput,
  UpdateNotificationPreferencesInputSchema,
  isSafeWebPushEndpoint,
} from '@cedar/domain';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { type CedarDb, createDb } from '../../db/client';
import { notifications, pushSubscriptions, user } from '../../db/schema';
import type { AppEnv } from '../../env';
import { chunkArray } from '../../lib/d1-utils';
import { parseAllowedOrigins, resolveAppEnv } from '../../middleware/security';
import { isAllowedProductionPushHost, sendWebPushNotification } from './web-push';

const MS_PER_DAY = 86_400_000;
const MS_PER_MINUTE = 60_000;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 100;
const MAX_DAILY_IN_MIND_NUDGES = 2;
const DEFAULT_BACKOFF_DAYS = 3;
const MAX_BACKOFF_DAYS = 30;
const DEFAULT_MORNING_HOUR = 9;
const DEFAULT_MORNING_MINUTE = 0;
const DEFAULT_VAPID_SUBJECT = 'mailto:notifications@cedar.local';
const RECONCILE_USER_BATCH_LIMIT = 50;
const RECONCILE_USER_CONCURRENCY = 5;
const MAX_NOTIFICATION_JOB_ATTEMPTS = 5;
const NOTIFICATION_RETRY_BACKOFF_MS = 30 * MS_PER_MINUTE;
const DUE_JOBS_BATCH_LIMIT = 50;
export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 15;

function collectOwnOrigins(
  apiUrl: string | undefined,
  webUrl: string | undefined,
  appEnv: string | undefined,
): Set<string> {
  const origins = parseAllowedOrigins(webUrl, appEnv);
  const trimmedApi = apiUrl?.trim();
  if (trimmedApi) {
    try {
      origins.add(new URL(trimmedApi).origin);
    } catch {
      // Ignore malformed API_URL.
    }
  }
  return origins;
}

function assertAllowedPushEndpoint(
  endpoint: string,
  options: { appEnv?: string; apiUrl?: string; webUrl?: string },
): void {
  if (!isSafeWebPushEndpoint(endpoint)) {
    throw new NotificationsError(
      'VALIDATION_ERROR',
      400,
      'Push endpoint must be a valid public HTTPS URL',
    );
  }
  const parsed = new URL(endpoint);
  const ownOrigins = collectOwnOrigins(options.apiUrl, options.webUrl, options.appEnv);
  if (ownOrigins.has(parsed.origin)) {
    throw new NotificationsError(
      'VALIDATION_ERROR',
      400,
      'Push endpoint cannot target the application origin',
    );
  }
  if (
    resolveAppEnv(options.appEnv) !== 'development' &&
    !isAllowedProductionPushHost(parsed.hostname)
  ) {
    throw new NotificationsError(
      'VALIDATION_ERROR',
      400,
      'Push endpoint host is not a supported Web Push provider',
    );
  }
}

const TIME_OF_DAY_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export class NotificationsError extends Error {
  readonly code: ApiErrorCode;
  readonly status: ContentfulStatusCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ApiErrorCode,
    status: ContentfulStatusCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'NotificationsError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface NotificationsServiceDeps {
  d1: D1Database;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  vapidSubject?: string;
  appEnv?: string;
  apiUrl?: string;
  webUrl?: string;
  now?: () => Date;
}

export interface ListNotificationsOptions {
  unreadOnly?: boolean;
  limit?: number;
}

export interface ListNotificationsResult {
  items: NotificationItem[];
  unreadCount: number;
}

export interface MarkAllReadResult {
  updated: number;
}

export interface VapidPublicKeyResult {
  configured: boolean;
  publicKey: string | null;
}

export interface ListPushSubscriptionsResult {
  subscriptions: PushSubscriptionSummary[];
}

export interface DeletePushSubscriptionResult {
  id: string;
  deleted: true;
  deletedAt: string;
}

export type NotificationEngineEnv = Pick<AppEnv, 'DB'> &
  Partial<
    Pick<
      AppEnv,
      'APP_ENV' | 'USER_HUB' | 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'VAPID_SUBJECT'
    >
  >;

export interface ProcessDueJobsDeps {
  fetch?: typeof fetch;
  sendWebPush?: typeof sendWebPushNotification;
  notifyLive?: (notificationId: string) => Promise<void> | void;
}

export interface ProcessDueJobsResult {
  processed: number;
  deferred: number;
  nextFireAtMs: number | null;
}

export interface ReconcileDueJobsResult {
  usersChecked: number;
  processed: number;
  deferred: number;
}

interface LocalDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

interface RawNotificationJobRow {
  id: string;
  user_id: string;
  kind: 'exact' | 'in_mind_nudge' | 'daily_digest';
  entity_type: SyncEntityType | null;
  entity_id: string | null;
  scheduled_for_utc: string;
  status: 'pending' | 'sent' | 'snoozed' | 'cancelled' | 'failed';
  attempt_count: number;
  payload_json: string | null;
  last_error: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RawInMindItemRow {
  id: string;
  user_id: string;
  title: string;
  context: string | null;
  status: 'proposed' | 'active' | 'snoozed' | 'scheduled' | 'done' | 'archived' | 'dismissed';
  nudge_interval_days: number;
  next_nudge_at: string | null;
  nudge_count: number;
  ignored_nudge_count: number;
  deleted_at: string | null;
}

interface RawPushSubscriptionRow {
  id: string;
  user_id: string;
  channel_type: PushChannelType;
  endpoint: string;
  p256dh_key: string | null;
  auth_key: string | null;
  status: 'active' | 'revoked';
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RawUserNotificationProfile {
  id: string;
  locale: Locale;
  timezone: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  morning_digest_time: string | null;
}

interface ParsedJobPayload {
  title?: string;
  body?: string;
  deepLink?: string | null;
}

function parseTimeOfDayMinutes(value: string | null | undefined): number | null {
  if (typeof value !== 'string') {
    return null;
  }
  const match = TIME_OF_DAY_REGEX.exec(value.trim());
  if (!match) {
    return null;
  }
  const hours = Number.parseInt(match[1] ?? '0', 10);
  const minutes = Number.parseInt(match[2] ?? '0', 10);
  return hours * 60 + minutes;
}

/**
 * Validates whether a string is a recognized IANA timezone identifier using `Intl.DateTimeFormat`.
 */
export function isValidIanaTimezone(timezone: string): boolean {
  const trimmed = timezone.trim();
  if (trimmed.length === 0 || trimmed.length > 64) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

function resolveSafeTimezone(timezone: string | null | undefined): string {
  if (typeof timezone === 'string' && isValidIanaTimezone(timezone)) {
    return timezone.trim();
  }
  return 'UTC';
}

function getLocalDateParts(date: Date, timezone: string): LocalDateParts {
  const safeTz = resolveSafeTimezone(timezone);
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(date);
  let year = date.getUTCFullYear();
  let month = date.getUTCMonth() + 1;
  let day = date.getUTCDate();
  let hour = date.getUTCHours();
  let minute = date.getUTCMinutes();
  let second = date.getUTCSeconds();

  for (const part of parts) {
    if (part.type === 'year') {
      year = Number.parseInt(part.value, 10);
    } else if (part.type === 'month') {
      month = Number.parseInt(part.value, 10);
    } else if (part.type === 'day') {
      day = Number.parseInt(part.value, 10);
    } else if (part.type === 'hour') {
      hour = Number.parseInt(part.value, 10) % 24;
    } else if (part.type === 'minute') {
      minute = Number.parseInt(part.value, 10);
    } else if (part.type === 'second') {
      second = Number.parseInt(part.value, 10);
    }
  }

  return { year, month, day, hour, minute, second };
}

function zonedWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): Date {
  const safeTz = resolveSafeTimezone(timezone);
  const desiredUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guessMs = desiredUtcMs;

  for (let iteration = 0; iteration < 4; iteration += 1) {
    const local = getLocalDateParts(new Date(guessMs), safeTz);
    const localAsUtcMs = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
      0,
    );
    const diffMs = desiredUtcMs - localAsUtcMs;
    if (diffMs === 0) {
      break;
    }
    guessMs += diffMs;
  }

  return new Date(guessMs);
}

/**
 * Checks whether `date` falls inside a user's quiet hours window `[quietStart, quietEnd)`
 * in their IANA timezone (supporting both overnight ranges like `22:00`–`07:00` and daytime ranges).
 * Gracefully falls back to `UTC` if `timezone` is invalid.
 */
export function isWithinQuietHours(
  date: Date,
  timezone: string,
  quietStart: string | null | undefined,
  quietEnd: string | null | undefined,
): boolean {
  const startMinutes = parseTimeOfDayMinutes(quietStart);
  const endMinutes = parseTimeOfDayMinutes(quietEnd);
  if (startMinutes === null || endMinutes === null || startMinutes === endMinutes) {
    return false;
  }

  const local = getLocalDateParts(date, timezone);
  const currentMinutes = local.hour * 60 + local.minute;

  if (startMinutes < endMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }

  return currentMinutes >= startMinutes || currentMinutes < endMinutes;
}

/**
 * Computes the next UTC `Date` when quiet hours end for the given IANA timezone.
 * If `date` is already outside quiet hours, returns a copy of `date`.
 */
export function nextActiveTimeAfterQuietHours(
  date: Date,
  timezone: string,
  quietStart: string | null | undefined,
  quietEnd: string | null | undefined,
): Date {
  if (!isWithinQuietHours(date, timezone, quietStart, quietEnd)) {
    return new Date(date.getTime());
  }

  const startMinutes = parseTimeOfDayMinutes(quietStart);
  const endMinutes = parseTimeOfDayMinutes(quietEnd);
  if (startMinutes === null || endMinutes === null) {
    return new Date(date.getTime());
  }

  const safeTz = resolveSafeTimezone(timezone);
  const local = getLocalDateParts(date, safeTz);
  const currentMinutes = local.hour * 60 + local.minute;
  const isOvernight = startMinutes > endMinutes;

  let targetYear = local.year;
  let targetMonth = local.month;
  let targetDay = local.day;

  if (isOvernight && currentMinutes >= startMinutes) {
    const nextCalDay = new Date(Date.UTC(local.year, local.month - 1, local.day + 1));
    targetYear = nextCalDay.getUTCFullYear();
    targetMonth = nextCalDay.getUTCMonth() + 1;
    targetDay = nextCalDay.getUTCDate();
  }

  const endHour = Math.floor(endMinutes / 60);
  const endMinute = endMinutes % 60;
  let candidate = zonedWallClockToUtc(
    targetYear,
    targetMonth,
    targetDay,
    endHour,
    endMinute,
    safeTz,
  );

  // Guard against DST spring-forward gaps where the local target wall clock doesn't exist.
  let guardSteps = 0;
  while (
    (candidate.getTime() <= date.getTime() ||
      isWithinQuietHours(candidate, safeTz, quietStart, quietEnd)) &&
    guardSteps < 96
  ) {
    candidate = new Date(candidate.getTime() + 15 * MS_PER_MINUTE);
    guardSteps += 1;
  }

  return candidate;
}

/**
 * Computes the UTC `[start, end)` bounds of the user's current local calendar day.
 */
export function getLocalDayBoundsUtc(
  date: Date,
  timezone: string,
): { startUtcIso: string; endUtcIso: string } {
  const safeTz = resolveSafeTimezone(timezone);
  const local = getLocalDateParts(date, safeTz);
  const nextCalDay = new Date(Date.UTC(local.year, local.month - 1, local.day + 1));

  const startUtc = zonedWallClockToUtc(local.year, local.month, local.day, 0, 0, safeTz);
  const endUtc = zonedWallClockToUtc(
    nextCalDay.getUTCFullYear(),
    nextCalDay.getUTCMonth() + 1,
    nextCalDay.getUTCDate(),
    0,
    0,
    safeTz,
  );

  return {
    startUtcIso: startUtc.toISOString(),
    endUtcIso: endUtc.toISOString(),
  };
}

/**
 * Computes the next local day's active delivery timestamp (outside quiet hours)
 * for deferring excess `in_mind_nudge` jobs once the 2/day limit is reached.
 */
export function nextLocalDayActiveTime(
  date: Date,
  timezone: string,
  quietStart: string | null | undefined,
  quietEnd: string | null | undefined,
  morningDigestTime?: string | null,
): Date {
  const safeTz = resolveSafeTimezone(timezone);
  const local = getLocalDateParts(date, safeTz);
  const nextCalDay = new Date(Date.UTC(local.year, local.month - 1, local.day + 1));

  const digestMinutes = parseTimeOfDayMinutes(morningDigestTime);
  const startMinutes = parseTimeOfDayMinutes(quietStart);
  const endMinutes = parseTimeOfDayMinutes(quietEnd);

  let targetMinutes = DEFAULT_MORNING_HOUR * 60 + DEFAULT_MORNING_MINUTE;
  if (digestMinutes !== null) {
    targetMinutes = digestMinutes;
  } else if (startMinutes !== null && endMinutes !== null && startMinutes > endMinutes) {
    targetMinutes = endMinutes;
  }

  const candidate = zonedWallClockToUtc(
    nextCalDay.getUTCFullYear(),
    nextCalDay.getUTCMonth() + 1,
    nextCalDay.getUTCDate(),
    Math.floor(targetMinutes / 60),
    targetMinutes % 60,
    safeTz,
  );

  return nextActiveTimeAfterQuietHours(candidate, safeTz, quietStart, quietEnd);
}

/**
 * Progressive anti-spam backoff for "En mente" reminders (`3 -> 6 -> 14`, capped at `30` days).
 * After 2 consecutive ignored nudges (or progressive snooze), the interval expands smoothly
 * so reminders remain helpful without causing notification fatigue (ADR-007).
 */
export function computeNextBackoffDays(currentDays: number, ignoredCount: number): number {
  const base =
    Number.isFinite(currentDays) && currentDays >= 1
      ? Math.floor(currentDays)
      : DEFAULT_BACKOFF_DAYS;
  const normalizedIgnored =
    Number.isFinite(ignoredCount) && ignoredCount > 0 ? Math.floor(ignoredCount) : 0;

  if (normalizedIgnored < 2) {
    return Math.min(MAX_BACKOFF_DAYS, base);
  }

  if (base < 6) {
    return 6;
  }
  if (base < 14) {
    return 14;
  }
  return Math.min(MAX_BACKOFF_DAYS, Math.max(14, base * 2));
}

function mapDrizzleNotificationRow(row: typeof notifications.$inferSelect): NotificationItem {
  return {
    id: row.id,
    userId: row.userId,
    kind: row.kind,
    entityType: row.entityType,
    entityId: row.entityId,
    title: row.title,
    body: row.body,
    deepLink: row.deepLink,
    readAt: row.readAt,
    dismissedAt: row.dismissedAt,
    createdAt: row.createdAt,
  };
}

function mapPushSubscriptionSummary(row: RawPushSubscriptionRow): PushSubscriptionSummary {
  return {
    id: row.id,
    channelType: row.channel_type,
    endpoint: row.endpoint,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

function parseJobPayload(rawJson: string | null): ParsedJobPayload {
  if (!rawJson) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const record = parsed as Record<string, unknown>;
    return {
      title: typeof record.title === 'string' ? record.title.trim() : undefined,
      body: typeof record.body === 'string' ? record.body.trim() : undefined,
      deepLink:
        typeof record.deepLink === 'string'
          ? record.deepLink.trim()
          : record.deepLink === null
            ? null
            : undefined,
    };
  } catch {
    return {};
  }
}

function buildNotificationContent(
  job: RawNotificationJobRow,
  item: RawInMindItemRow | null,
  locale: Locale,
  nextIgnoredCount: number,
): { title: string; body: string; deepLink: string | null } {
  const payload = parseJobPayload(job.payload_json);

  if (job.kind === 'in_mind_nudge') {
    const title =
      (payload.title && payload.title.length > 0 ? payload.title : null) ??
      item?.title ??
      (locale === 'en' ? 'In mind reminder' : 'Recordatorio en mente');

    let body =
      (payload.body && payload.body.length > 0 ? payload.body : null) ?? item?.context ?? '';

    if (body.length === 0) {
      if (nextIgnoredCount >= 2) {
        body =
          locale === 'en'
            ? 'Still on your mind? Schedule it today, snooze, or archive it.'
            : '¿Sigue en tu mente? Agéndalo hoy, pospónlo o archívalo.';
      } else {
        body =
          locale === 'en'
            ? 'Gentle check-in for something you left in mind.'
            : 'Recordatorio suave de algo que dejaste en mente.';
      }
    }

    const deepLink =
      payload.deepLink !== undefined
        ? payload.deepLink
        : job.entity_id
          ? `/tasks?view=in_mind&nudge=${encodeURIComponent(job.entity_id)}`
          : '/tasks?view=in_mind';

    return { title, body, deepLink };
  }

  if (job.kind === 'daily_digest') {
    return {
      title:
        (payload.title && payload.title.length > 0 ? payload.title : null) ??
        (locale === 'en' ? 'Morning digest' : 'Resumen matutino'),
      body: payload.body ?? '',
      deepLink: payload.deepLink !== undefined ? payload.deepLink : '/inbox',
    };
  }

  return {
    title:
      (payload.title && payload.title.length > 0 ? payload.title : null) ??
      (locale === 'en' ? 'Reminder' : 'Recordatorio'),
    body: payload.body ?? '',
    deepLink:
      payload.deepLink !== undefined
        ? payload.deepLink
        : job.entity_type === 'calendar_event'
          ? '/calendar'
          : '/tasks',
  };
}

/**
 * Processes all due `pending` `notification_jobs` for a single user while enforcing:
 * 1. Quiet Hours deferral for non-exact reminders in the user's IANA timezone
 * 2. Strict max 2 `in_mind_nudge` deliveries per local day
 * 3. Progressive backoff rescheduling (`3 -> 6 -> 14`, max `30` days)
 * 4. Multi-channel fan-out: In-App D1 inbox + live `UserHubDO` WebSocket + Web Push VAPID
 *    with automatic `status = 'revoked'` cleanup on HTTP `404`/`410 Gone`.
 */
export async function processDueJobsForUser(
  env: NotificationEngineEnv,
  userId: string,
  now: Date = new Date(),
  deps: ProcessDueJobsDeps = {},
): Promise<ProcessDueJobsResult> {
  const d1 = env.DB;
  const nowIso = now.toISOString();

  const userProfile = await d1
    .prepare(
      `SELECT id, locale, timezone, quiet_hours_start, quiet_hours_end, morning_digest_time
       FROM user
       WHERE id = ?
       LIMIT 1`,
    )
    .bind(userId)
    .first<RawUserNotificationProfile>();

  if (!userProfile) {
    return { processed: 0, deferred: 0, nextFireAtMs: null };
  }

  const safeTz = resolveSafeTimezone(userProfile.timezone);
  const dueJobsResult = await d1
    .prepare(
      `SELECT
         id, user_id, kind, entity_type, entity_id, scheduled_for_utc,
         status, attempt_count, payload_json, last_error, sent_at, created_at, updated_at
       FROM notification_jobs
       WHERE user_id = ? AND status = 'pending' AND scheduled_for_utc <= ?
       ORDER BY scheduled_for_utc ASC, created_at ASC, id ASC
       LIMIT ?`,
    )
    .bind(userId, nowIso, DUE_JOBS_BATCH_LIMIT)
    .all<RawNotificationJobRow>();

  const dueJobs = dueJobsResult.results;
  let processed = 0;
  let deferred = 0;

  if (dueJobs.length > 0) {
    const { startUtcIso, endUtcIso } = getLocalDayBoundsUtc(now, safeTz);
    const sentTodayRow = await d1
      .prepare(
        `SELECT COUNT(*) AS count
         FROM notification_jobs
         WHERE user_id = ?
           AND kind = 'in_mind_nudge'
           AND status = 'sent'
           AND sent_at >= ?
           AND sent_at < ?`,
      )
      .bind(userId, startUtcIso, endUtcIso)
      .first<{ count: number }>();

    let nudgesDeliveredToday = Number(sentTodayRow?.count ?? 0);
    const inQuietHours = isWithinQuietHours(
      now,
      safeTz,
      userProfile.quiet_hours_start,
      userProfile.quiet_hours_end,
    );

    const activeSubsResult = await d1
      .prepare(
        `SELECT
           id, user_id, channel_type, endpoint, p256dh_key, auth_key,
           status, last_used_at, created_at, updated_at
         FROM push_subscriptions
         WHERE user_id = ? AND channel_type = 'web_push' AND status = 'active'
         ORDER BY updated_at DESC
         LIMIT ?`,
      )
      .bind(userId, MAX_PUSH_SUBSCRIPTIONS_PER_USER)
      .all<RawPushSubscriptionRow>();

    let activeSubs = activeSubsResult.results;
    const vapidPublicKey = env.VAPID_PUBLIC_KEY?.trim() || '';
    const vapidPrivateKey = env.VAPID_PRIVATE_KEY?.trim() || '';
    const vapidSubject = env.VAPID_SUBJECT?.trim() || DEFAULT_VAPID_SUBJECT;
    const canSendWebPush = vapidPublicKey.length > 0 && vapidPrivateKey.length > 0;
    const sendPushFn = deps.sendWebPush ?? sendWebPushNotification;

    for (const job of dueJobs) {
      let inMindItem: RawInMindItemRow | null = null;
      if (job.kind === 'in_mind_nudge' && job.entity_id) {
        inMindItem = await d1
          .prepare(
            `SELECT
               id, user_id, title, context, status,
               nudge_interval_days, next_nudge_at, nudge_count, ignored_nudge_count, deleted_at
             FROM in_mind_items
             WHERE id = ? AND user_id = ?
             LIMIT 1`,
          )
          .bind(job.entity_id, userId)
          .first<RawInMindItemRow>();

        const isOpenInMind =
          inMindItem !== null &&
          inMindItem.deleted_at === null &&
          (inMindItem.status === 'active' ||
            inMindItem.status === 'snoozed' ||
            inMindItem.status === 'proposed');

        if (!isOpenInMind) {
          await d1
            .prepare(
              `UPDATE notification_jobs
               SET status = 'cancelled', updated_at = ?
               WHERE id = ? AND user_id = ? AND status = 'pending'`,
            )
            .bind(nowIso, job.id, userId)
            .run();
          continue;
        }
      }

      // Quiet Hours guard: defer non-exact notifications until the next active window.
      if (inQuietHours && job.kind !== 'exact') {
        const nextActiveIso = nextActiveTimeAfterQuietHours(
          now,
          safeTz,
          userProfile.quiet_hours_start,
          userProfile.quiet_hours_end,
        ).toISOString();

        const deferStatements: D1PreparedStatement[] = [
          d1
            .prepare(
              `UPDATE notification_jobs
               SET scheduled_for_utc = ?, updated_at = ?
               WHERE id = ? AND user_id = ? AND status = 'pending'`,
            )
            .bind(nextActiveIso, nowIso, job.id, userId),
        ];

        if (job.kind === 'in_mind_nudge' && inMindItem) {
          deferStatements.push(
            d1
              .prepare(
                `UPDATE in_mind_items
                 SET next_nudge_at = ?, updated_at = ?
                 WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
              )
              .bind(nextActiveIso, nowIso, inMindItem.id, userId),
          );
        }

        await d1.batch(deferStatements);
        deferred += 1;
        continue;
      }

      // Anti-spam cap: max 2 `in_mind_nudge` deliveries per local day.
      if (job.kind === 'in_mind_nudge' && nudgesDeliveredToday >= MAX_DAILY_IN_MIND_NUDGES) {
        const nextDayActiveIso = nextLocalDayActiveTime(
          now,
          safeTz,
          userProfile.quiet_hours_start,
          userProfile.quiet_hours_end,
          userProfile.morning_digest_time,
        ).toISOString();

        const deferStatements: D1PreparedStatement[] = [
          d1
            .prepare(
              `UPDATE notification_jobs
               SET scheduled_for_utc = ?, updated_at = ?
               WHERE id = ? AND user_id = ? AND status = 'pending'`,
            )
            .bind(nextDayActiveIso, nowIso, job.id, userId),
        ];

        if (inMindItem) {
          deferStatements.push(
            d1
              .prepare(
                `UPDATE in_mind_items
                 SET next_nudge_at = ?, updated_at = ?
                 WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
              )
              .bind(nextDayActiveIso, nowIso, inMindItem.id, userId),
          );
        }

        await d1.batch(deferStatements);
        deferred += 1;
        continue;
      }

      const nextNudgeCount = inMindItem ? Number(inMindItem.nudge_count) + 1 : 0;
      const nextIgnoredCount = inMindItem ? Number(inMindItem.ignored_nudge_count) + 1 : 0;
      const content = buildNotificationContent(
        job,
        inMindItem,
        userProfile.locale,
        nextIgnoredCount,
      );

      const notificationId = crypto.randomUUID();
      const deliveryStatements: D1PreparedStatement[] = [
        d1
          .prepare(
            `INSERT INTO notifications (
               id, user_id, kind, entity_type, entity_id,
               title, body, deep_link, read_at, dismissed_at, created_at, deleted_at
             )
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL
             WHERE EXISTS (
               SELECT 1 FROM notification_jobs
               WHERE id = ? AND user_id = ? AND status = 'pending'
             )`,
          )
          .bind(
            notificationId,
            userId,
            job.kind satisfies NotificationKind,
            job.entity_type,
            job.entity_id,
            content.title,
            content.body,
            content.deepLink,
            nowIso,
            job.id,
            userId,
          ),
      ];

      const isInMindRecurring = job.kind === 'in_mind_nudge' && inMindItem !== null;
      if (isInMindRecurring && inMindItem) {
        const nextIntervalDays = computeNextBackoffDays(
          Number(inMindItem.nudge_interval_days),
          nextIgnoredCount,
        );
        const rawNextNudgeDate = new Date(now.getTime() + nextIntervalDays * MS_PER_DAY);
        const nextNudgeIso = nextActiveTimeAfterQuietHours(
          rawNextNudgeDate,
          safeTz,
          userProfile.quiet_hours_start,
          userProfile.quiet_hours_end,
        ).toISOString();

        const nextStatus = inMindItem.status === 'proposed' ? 'proposed' : 'active';
        const nextJobId = crypto.randomUUID();
        const nextPayloadJson = JSON.stringify({
          title: inMindItem.title,
          body: inMindItem.context ?? '',
          deepLink: `/tasks?view=in_mind&nudge=${encodeURIComponent(inMindItem.id)}`,
        });

        deliveryStatements.push(
          d1
            .prepare(
              `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
               SELECT ?, 1, ?
               WHERE EXISTS (
                 SELECT 1 FROM notification_jobs
                 WHERE id = ? AND user_id = ? AND status = 'pending'
               )
               ON CONFLICT(user_id) DO UPDATE SET
                 current_seq = user_sync_cursors.current_seq + 1,
                 updated_at = excluded.updated_at`,
            )
            .bind(userId, nowIso, job.id, userId),
          d1
            .prepare(
              `UPDATE in_mind_items
               SET status = ?,
                   nudge_interval_days = ?,
                   next_nudge_at = ?,
                   nudge_count = ?,
                   ignored_nudge_count = ?,
                   version = version + 1,
                   sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                   updated_at = ?
               WHERE id = ?
                 AND user_id = ?
                 AND deleted_at IS NULL
                 AND EXISTS (
                   SELECT 1 FROM notification_jobs
                   WHERE id = ? AND user_id = ? AND status = 'pending'
                 )`,
            )
            .bind(
              nextStatus,
              nextIntervalDays,
              nextNudgeIso,
              nextNudgeCount,
              nextIgnoredCount,
              userId,
              nowIso,
              inMindItem.id,
              userId,
              job.id,
              userId,
            ),
          d1
            .prepare(
              `INSERT INTO notification_jobs (
                 id, user_id, kind, entity_type, entity_id,
                 scheduled_for_utc, status, attempt_count, payload_json,
                 last_error, sent_at, created_at, updated_at
               )
               SELECT ?, ?, 'in_mind_nudge', 'in_mind', ?, ?, 'pending', 0, ?, NULL, NULL, ?, ?
               WHERE EXISTS (
                 SELECT 1 FROM notification_jobs
                 WHERE id = ? AND user_id = ? AND status = 'pending'
               )`,
            )
            .bind(
              nextJobId,
              userId,
              inMindItem.id,
              nextNudgeIso,
              nextPayloadJson,
              nowIso,
              nowIso,
              job.id,
              userId,
            ),
        );
      }

      const claimStatementIndex = deliveryStatements.length;
      deliveryStatements.push(
        d1
          .prepare(
            `UPDATE notification_jobs
             SET status = 'sent',
                 attempt_count = attempt_count + 1,
                 sent_at = ?,
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND status = 'pending'
             RETURNING id`,
          )
          .bind(nowIso, nowIso, job.id, userId),
      );

      // Atomically claim the job, insert the inbox notification, and schedule the next recurring nudge in one D1 batch.
      const batchResults = await d1.batch(deliveryStatements);
      const claimed = batchResults[claimStatementIndex]?.results[0] as { id: string } | undefined;
      if (!claimed) {
        continue;
      }

      if (isInMindRecurring) {
        nudgesDeliveredToday += 1;
      }

      // Push live WebSocket notification hint via UserHubDO (best-effort).
      if (deps.notifyLive) {
        try {
          await deps.notifyLive(notificationId);
        } catch {
          // Best-effort live delivery must not block persistence.
        }
      } else if (env.USER_HUB && typeof env.USER_HUB.getByName === 'function') {
        try {
          const hubStub = env.USER_HUB.getByName(userId);
          if (typeof hubStub.notifyNotification === 'function') {
            await hubStub.notifyNotification(notificationId);
          }
        } catch {
          // Best-effort live delivery must not block persistence.
        }
      }

      // Deliver Web Push to active subscriptions and auto-revoke expired 404/410 endpoints.
      if (canSendWebPush && activeSubs.length > 0) {
        const pushPayload = JSON.stringify({
          notificationId,
          kind: job.kind,
          entityType: job.entity_type,
          entityId: job.entity_id,
          title: content.title,
          body: content.body,
          deepLink: content.deepLink,
        });

        const revokedIds = new Set<string>();
        for (const sub of activeSubs) {
          const result = await sendPushFn({
            endpoint: sub.endpoint,
            p256dh: sub.p256dh_key,
            auth: sub.auth_key,
            payload: pushPayload,
            vapidPublicKey,
            vapidPrivateKey,
            vapidSubject,
            appEnv: env.APP_ENV,
            now,
            fetch: deps.fetch,
          });

          if (result.gone) {
            revokedIds.add(sub.id);
            await d1
              .prepare(
                `UPDATE push_subscriptions
                 SET status = 'revoked', updated_at = ?
                 WHERE id = ? AND user_id = ?`,
              )
              .bind(nowIso, sub.id, userId)
              .run();
          } else if (result.ok) {
            await d1
              .prepare(
                `UPDATE push_subscriptions
                 SET last_used_at = ?, updated_at = ?
                 WHERE id = ? AND user_id = ?`,
              )
              .bind(nowIso, nowIso, sub.id, userId)
              .run();
          }
        }

        if (revokedIds.size > 0) {
          activeSubs = activeSubs.filter((sub) => !revokedIds.has(sub.id));
        }
      }

      processed += 1;
    }
  }

  const nextPendingRow = await d1
    .prepare(
      `SELECT scheduled_for_utc
       FROM notification_jobs
       WHERE user_id = ? AND status = 'pending'
       ORDER BY scheduled_for_utc ASC
       LIMIT 1`,
    )
    .bind(userId)
    .first<{ scheduled_for_utc: string }>();

  let nextFireAtMs: number | null = null;
  if (nextPendingRow?.scheduled_for_utc) {
    const parsed = Date.parse(nextPendingRow.scheduled_for_utc);
    if (Number.isFinite(parsed)) {
      nextFireAtMs = parsed;
    }
  }

  return {
    processed,
    deferred,
    nextFireAtMs,
  };
}

/**
 * Cron safety-net reconciler (ADR-007) that locates up to 50 users with overdue pending
 * notification jobs and processes each user through `processDueJobsForUser`.
 */
export async function reconcileDueNotificationJobs(
  env: NotificationEngineEnv,
  now: Date = new Date(),
  deps: ProcessDueJobsDeps = {},
): Promise<ReconcileDueJobsResult> {
  const nowIso = now.toISOString();
  const userRows = await env.DB.prepare(
    `SELECT user_id
     FROM notification_jobs
     WHERE status = 'pending' AND scheduled_for_utc <= ?
     GROUP BY user_id
     ORDER BY MIN(scheduled_for_utc) ASC
     LIMIT ?`,
  )
    .bind(nowIso, RECONCILE_USER_BATCH_LIMIT)
    .all<{ user_id: string }>();

  let processed = 0;
  let deferred = 0;
  const nextRetryIso = new Date(now.getTime() + NOTIFICATION_RETRY_BACKOFF_MS).toISOString();

  for (const chunk of chunkArray(userRows.results, RECONCILE_USER_CONCURRENCY)) {
    await Promise.allSettled(
      chunk.map(async (row) => {
        try {
          const result = await processDueJobsForUser(env, row.user_id, now, deps);
          processed += result.processed;
          deferred += result.deferred;

          if (
            result.nextFireAtMs !== null &&
            env.USER_HUB &&
            typeof env.USER_HUB.getByName === 'function'
          ) {
            try {
              const stub = env.USER_HUB.getByName(row.user_id);
              if (typeof stub.scheduleAlarm === 'function') {
                await stub.scheduleAlarm({
                  id: `reconcile:${row.user_id}`,
                  userId: row.user_id,
                  kind: 'reconcile',
                  fireAtMs: result.nextFireAtMs,
                });
              }
            } catch {
              // Best-effort alarm sync during cron reconciliation.
            }
          }
        } catch (error) {
          const errorName = error instanceof Error ? error.name : 'Error';
          console.error(
            JSON.stringify({
              level: 'error',
              event: 'notifications.reconcile_user_failed',
              userId: row.user_id,
              errorName,
            }),
          );

          // Apply failure backoff (and terminal `failed` status after max attempts) so broken
          // rows cannot repeatedly fill the 50-user batch and starve healthy users.
          try {
            await env.DB.prepare(
              `UPDATE notification_jobs
               SET attempt_count = attempt_count + 1,
                   status = CASE WHEN attempt_count + 1 >= ? THEN 'failed' ELSE 'pending' END,
                   scheduled_for_utc = CASE WHEN attempt_count + 1 >= ? THEN scheduled_for_utc ELSE ? END,
                   last_error = ?,
                   updated_at = ?
               WHERE user_id = ? AND status = 'pending' AND scheduled_for_utc <= ?`,
            )
              .bind(
                MAX_NOTIFICATION_JOB_ATTEMPTS,
                MAX_NOTIFICATION_JOB_ATTEMPTS,
                nextRetryIso,
                errorName.slice(0, 200),
                nowIso,
                row.user_id,
                nowIso,
              )
              .run();
          } catch {
            // Best-effort backoff persistence.
          }
        }
      }),
    );
  }

  return {
    usersChecked: userRows.results.length,
    processed,
    deferred,
  };
}

export class NotificationsService {
  private readonly d1: D1Database;
  private readonly db: CedarDb;
  private readonly vapidPublicKey: string | null;
  private readonly appEnv: string | undefined;
  private readonly apiUrl: string | undefined;
  private readonly webUrl: string | undefined;
  private readonly now: () => Date;

  constructor(deps: NotificationsServiceDeps) {
    this.d1 = deps.d1;
    this.db = createDb(deps.d1);
    const trimmedKey = deps.vapidPublicKey?.trim() ?? '';
    this.vapidPublicKey = trimmedKey.length > 0 ? trimmedKey : null;
    this.appEnv = deps.appEnv;
    this.apiUrl = deps.apiUrl;
    this.webUrl = deps.webUrl;
    this.now = deps.now ?? (() => new Date());
  }

  async listNotifications(
    userId: string,
    options: ListNotificationsOptions = {},
  ): Promise<ListNotificationsResult> {
    const rawLimit = options.limit ?? DEFAULT_LIST_LIMIT;
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_LIST_LIMIT) {
      throw new NotificationsError(
        'VALIDATION_ERROR',
        400,
        `limit must be an integer between 1 and ${MAX_LIST_LIMIT}`,
      );
    }

    const conditions = [
      eq(notifications.userId, userId),
      isNull(notifications.deletedAt),
      isNull(notifications.dismissedAt),
    ];

    if (options.unreadOnly === true) {
      conditions.push(isNull(notifications.readAt));
    }

    const rows = await this.db
      .select()
      .from(notifications)
      .where(and(...conditions))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(rawLimit);

    const unreadRow = await this.d1
      .prepare(
        `SELECT COUNT(*) AS count
         FROM notifications
         WHERE user_id = ?
           AND deleted_at IS NULL
           AND dismissed_at IS NULL
           AND read_at IS NULL`,
      )
      .bind(userId)
      .first<{ count: number }>();

    return {
      items: rows.map(mapDrizzleNotificationRow),
      unreadCount: Number(unreadRow?.count ?? 0),
    };
  }

  async markRead(userId: string, notificationId: string): Promise<NotificationItem> {
    const nowIso = this.now().toISOString();
    const updated = await this.db
      .update(notifications)
      .set({
        readAt: sql`COALESCE(${notifications.readAt}, ${nowIso})`,
      })
      .where(
        and(
          eq(notifications.id, notificationId),
          eq(notifications.userId, userId),
          isNull(notifications.deletedAt),
        ),
      )
      .returning();

    const row = updated[0];
    if (!row) {
      throw new NotificationsError('NOT_FOUND', 404, 'Notification not found');
    }

    return mapDrizzleNotificationRow(row);
  }

  async dismiss(userId: string, notificationId: string): Promise<NotificationItem> {
    const nowIso = this.now().toISOString();
    const updated = await this.db
      .update(notifications)
      .set({
        dismissedAt: sql`COALESCE(${notifications.dismissedAt}, ${nowIso})`,
        readAt: sql`COALESCE(${notifications.readAt}, ${nowIso})`,
      })
      .where(
        and(
          eq(notifications.id, notificationId),
          eq(notifications.userId, userId),
          isNull(notifications.deletedAt),
        ),
      )
      .returning();

    const row = updated[0];
    if (!row) {
      throw new NotificationsError('NOT_FOUND', 404, 'Notification not found');
    }

    return mapDrizzleNotificationRow(row);
  }

  async markAllRead(userId: string): Promise<MarkAllReadResult> {
    const nowIso = this.now().toISOString();
    const result = await this.d1
      .prepare(
        `UPDATE notifications
         SET read_at = ?
         WHERE user_id = ?
           AND deleted_at IS NULL
           AND dismissed_at IS NULL
           AND read_at IS NULL`,
      )
      .bind(nowIso, userId)
      .run();

    return {
      updated: Number(result.meta.changes ?? 0),
    };
  }

  getVapidPublicKey(): VapidPublicKeyResult {
    return {
      configured: this.vapidPublicKey !== null,
      publicKey: this.vapidPublicKey,
    };
  }

  async listPushSubscriptions(userId: string): Promise<ListPushSubscriptionsResult> {
    const rows = await this.d1
      .prepare(
        `SELECT
           id, user_id, channel_type, endpoint, p256dh_key, auth_key,
           status, last_used_at, created_at, updated_at
         FROM push_subscriptions
         WHERE user_id = ? AND status = 'active'
         ORDER BY created_at DESC, id DESC`,
      )
      .bind(userId)
      .all<RawPushSubscriptionRow>();

    return {
      subscriptions: rows.results.map(mapPushSubscriptionSummary),
    };
  }

  async registerPushSubscription(
    userId: string,
    rawInput: PushSubscriptionInput,
  ): Promise<PushSubscriptionSummary> {
    const parsed = PushSubscriptionInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new NotificationsError('VALIDATION_ERROR', 400, 'Invalid push subscription payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;
    assertAllowedPushEndpoint(input.endpoint, {
      appEnv: this.appEnv,
      apiUrl: this.apiUrl,
      webUrl: this.webUrl,
    });

    const existingForEndpoint = await this.d1
      .prepare('SELECT id FROM push_subscriptions WHERE user_id = ? AND endpoint = ? LIMIT 1')
      .bind(userId, input.endpoint)
      .first<{ id: string }>();

    if (!existingForEndpoint) {
      const activeCountRow = await this.d1
        .prepare(
          `SELECT COUNT(*) AS count
           FROM push_subscriptions
           WHERE user_id = ? AND status = 'active'`,
        )
        .bind(userId)
        .first<{ count: number }>();

      if (Number(activeCountRow?.count ?? 0) >= MAX_PUSH_SUBSCRIPTIONS_PER_USER) {
        throw new NotificationsError(
          'VALIDATION_ERROR',
          400,
          `Maximum of ${MAX_PUSH_SUBSCRIPTIONS_PER_USER} active push subscriptions reached`,
        );
      }
    }

    const nowIso = this.now().toISOString();
    const subscriptionId = crypto.randomUUID();

    const row = await this.d1
      .prepare(
        `INSERT INTO push_subscriptions (
           id, user_id, channel_type, endpoint, p256dh_key, auth_key,
           user_agent, status, last_used_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)
         ON CONFLICT(user_id, endpoint) DO UPDATE SET
           channel_type = excluded.channel_type,
           p256dh_key = excluded.p256dh_key,
           auth_key = excluded.auth_key,
           user_agent = COALESCE(excluded.user_agent, push_subscriptions.user_agent),
           status = 'active',
           updated_at = excluded.updated_at
         RETURNING
           id, user_id, channel_type, endpoint, p256dh_key, auth_key,
           status, last_used_at, created_at, updated_at`,
      )
      .bind(
        subscriptionId,
        userId,
        input.channelType,
        input.endpoint,
        input.p256dh ?? null,
        input.auth ?? null,
        input.userAgent ?? null,
        nowIso,
        nowIso,
      )
      .first<RawPushSubscriptionRow>();

    if (!row) {
      throw new NotificationsError('INTERNAL_ERROR', 500, 'Failed to register push subscription');
    }

    return mapPushSubscriptionSummary(row);
  }

  async deletePushSubscription(
    userId: string,
    subscriptionId: string,
  ): Promise<DeletePushSubscriptionResult> {
    const nowIso = this.now().toISOString();
    const deleted = await this.db
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.id, subscriptionId), eq(pushSubscriptions.userId, userId)))
      .returning({ id: pushSubscriptions.id });

    if (deleted.length === 0) {
      throw new NotificationsError('NOT_FOUND', 404, 'Push subscription not found');
    }

    return {
      id: subscriptionId,
      deleted: true,
      deletedAt: nowIso,
    };
  }

  async getPreferences(userId: string): Promise<NotificationPreferences> {
    const [row] = await this.db
      .select({
        locale: user.locale,
        theme: user.theme,
        timezone: user.timezone,
        defaultAiEnabled: user.defaultAiEnabled,
        autoAcceptAi: user.autoAcceptAi,
        quietHoursStart: user.quietHoursStart,
        quietHoursEnd: user.quietHoursEnd,
        morningDigestTime: user.morningDigestTime,
        morningDigestEmailEnabled: user.morningDigestEmailEnabled,
      })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);

    if (!row) {
      throw new NotificationsError('NOT_FOUND', 404, 'User not found');
    }

    const activePushCount = await this.countActivePushSubscriptions(userId);
    return {
      locale: row.locale,
      theme: row.theme,
      timezone: row.timezone,
      defaultAiEnabled: row.defaultAiEnabled,
      autoAcceptAi: row.autoAcceptAi,
      quietHoursStart: row.quietHoursStart,
      quietHoursEnd: row.quietHoursEnd,
      morningDigestTime: row.morningDigestTime,
      morningDigestEmailEnabled: row.morningDigestEmailEnabled,
      activePushSubscriptions: activePushCount,
    };
  }

  async updatePreferences(
    userId: string,
    rawPatch: UpdateNotificationPreferencesInput,
  ): Promise<NotificationPreferences> {
    const parsed = UpdateNotificationPreferencesInputSchema.safeParse(rawPatch);
    if (!parsed.success) {
      throw new NotificationsError('VALIDATION_ERROR', 400, 'Invalid preferences payload', {
        issues: parsed.error.flatten(),
      });
    }
    const patch = parsed.data;

    if (patch.timezone !== undefined && !isValidIanaTimezone(patch.timezone)) {
      throw new NotificationsError('VALIDATION_ERROR', 400, 'Invalid IANA timezone identifier', {
        timezone: patch.timezone,
      });
    }

    const [existing] = await this.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);

    if (!existing) {
      throw new NotificationsError('NOT_FOUND', 404, 'User not found');
    }

    const updateValues: Partial<typeof user.$inferInsert> = {
      updatedAt: this.now(),
    };

    if (patch.locale !== undefined) {
      updateValues.locale = patch.locale;
    }
    if (patch.theme !== undefined) {
      updateValues.theme = patch.theme;
    }
    if (patch.timezone !== undefined) {
      updateValues.timezone = patch.timezone.trim();
    }
    if (patch.defaultAiEnabled !== undefined) {
      updateValues.defaultAiEnabled = patch.defaultAiEnabled;
    }
    if (patch.autoAcceptAi !== undefined) {
      updateValues.autoAcceptAi = patch.autoAcceptAi;
    }
    if (patch.quietHoursStart !== undefined) {
      updateValues.quietHoursStart = patch.quietHoursStart;
    }
    if (patch.quietHoursEnd !== undefined) {
      updateValues.quietHoursEnd = patch.quietHoursEnd;
    }
    if (patch.morningDigestTime !== undefined) {
      updateValues.morningDigestTime = patch.morningDigestTime;
    }
    if (patch.morningDigestEmailEnabled !== undefined) {
      updateValues.morningDigestEmailEnabled = patch.morningDigestEmailEnabled;
    }

    await this.db.update(user).set(updateValues).where(eq(user.id, userId)).run();

    return this.getPreferences(userId);
  }

  private async countActivePushSubscriptions(userId: string): Promise<number> {
    const row = await this.d1
      .prepare(
        `SELECT COUNT(*) AS count
         FROM push_subscriptions
         WHERE user_id = ? AND status = 'active'`,
      )
      .bind(userId)
      .first<{ count: number }>();

    return Number(row?.count ?? 0);
  }
}

export function createNotificationsService(deps: NotificationsServiceDeps): NotificationsService {
  return new NotificationsService(deps);
}
