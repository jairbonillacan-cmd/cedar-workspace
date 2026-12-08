import {
  type CalendarConnectionStatus,
  type CalendarConnectionSummary,
  type CalendarEvent,
  type CalendarSyncStatus,
  type ExternalCalendarListItem,
  PLAN_DEFAULTS,
  type PlanCode,
  type UpdateCalendarConnectionInput,
} from '@cedar/domain';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import { type CedarDb, createDb } from '../../db/client';
import {
  calendarConnections,
  calendarEvents,
  planDefinitions,
  userSubscriptions,
} from '../../db/schema';
import type { AppEnv } from '../../env';
import {
  CalendarProviderApiError,
  CalendarProviderAuthError,
  type CalendarProviderConnection,
  type ExternalCalendarEvent,
  type FetchLike,
  GOOGLE_RESYNC_FUTURE_DAYS,
  GOOGLE_RESYNC_PAST_DAYS,
  type GoogleCalendarAdapter,
  OAUTH_STATE_TTL_MS,
  buildGoogleCalendarAuthUrl,
  constantTimeEqualStrings,
  createGoogleCalendarAdapter,
  decryptSecretToken,
  encryptSecretToken,
  exchangeGoogleAuthCode,
  generateRandomToken,
  hashChannelToken,
  refreshGoogleAccessToken,
  signOAuthState,
  verifyChannelTokenHash,
  verifyOAuthState,
} from '../../integrations/calendar';
import { D1_SAFE_IN_CHUNK_SIZE, chunkArray } from '../../lib/d1-utils';
import { dispatchSyncHintToHub } from '../../lib/sync-hint';
import { CalendarError } from './service';

export const DEFAULT_CALENDAR_RETURN_URL = '/settings';
export const DEFAULT_GOOGLE_CALLBACK_PATH = '/api/calendar/google/callback';
export const DEFAULT_GOOGLE_WEBHOOK_PATH = '/api/calendar/webhooks/google-calendar';

const TOKEN_REFRESH_BUFFER_MS = 60_000;
const WATCH_RENEWAL_HORIZON_MS = 24 * 60 * 60 * 1000;
const WATCH_RENEWAL_BATCH_LIMIT = 50;
const WATCH_RENEWAL_CONCURRENCY = 5;
const WATCH_RENEWAL_RETRY_BACKOFF_MS = 60 * 60 * 1000;
const FALLBACK_EVENT_DURATION_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RETURN_URL_LENGTH = 512;
const SYNC_WRITE_BATCH_MAX_STATEMENTS = 50;

const EmailSchema = z.string().email();

export type CalendarConnectionsEnv = Pick<
  AppEnv,
  | 'API_URL'
  | 'WEB_URL'
  | 'GOOGLE_CLIENT_ID'
  | 'GOOGLE_CLIENT_SECRET'
  | 'TOKEN_ENCRYPTION_KEY'
  | 'BETTER_AUTH_SECRET'
> &
  Partial<Pick<AppEnv, 'USER_HUB'>>;

export interface CalendarConnectionsServiceDeps {
  d1: D1Database;
  env: CalendarConnectionsEnv;
  userHub?: AppEnv['USER_HUB'];
  waitUntil?: (promise: Promise<unknown>) => void;
  fetch?: FetchLike;
  googleAdapter?: GoogleCalendarAdapter;
  now?: () => Date;
  callbackPath?: string;
  webhookPath?: string;
  googleRedirectUri?: string;
  googleWebhookUrl?: string;
}

export interface ListCalendarConnectionsResult {
  connections: CalendarConnectionSummary[];
  googleConfigured: boolean;
}

export interface ListConnectionCalendarsResult {
  calendars: ExternalCalendarListItem[];
}

export interface StartGoogleConnectResult {
  url: string;
  state: string;
}

export interface HandleGoogleCallbackInput {
  code: string;
  state: string;
}

export interface SyncConnectionResult {
  connectionId: string;
  status: CalendarConnectionStatus;
  created: number;
  updated: number;
  cancelled: number;
  skipped: number;
  fullResyncPerformed: boolean;
  lastSyncedAt: string | null;
}

export interface HandleGoogleCallbackResult {
  connectionId: string;
  userId: string;
  returnUrl: string;
  sync: SyncConnectionResult;
}

export interface PushEventToGoogleResult {
  pushed: boolean;
  status: CalendarSyncStatus | 'needs_reauth' | 'skipped';
  connectionId?: string;
  externalEventId?: string | null;
  externalEtag?: string | null;
  reason?: string;
}

export interface DisconnectConnectionResult {
  disconnected: true;
  id: string;
  revoked: boolean;
}

export interface RegisterWatchChannelResult {
  connectionId: string;
  status: 'active' | 'needs_reauth';
  channelId?: string;
  resourceId?: string;
  expiresAt?: string;
}

export interface HandleGoogleWebhookInput {
  channelId: string;
  channelToken: string;
  resourceState?: string;
  resourceId?: string;
}

export interface HandleGoogleWebhookResult {
  accepted: boolean;
  synced: boolean;
  connectionId?: string;
  resourceState?: string;
  reason?: 'unauthorized' | 'unconfigured' | 'resource_mismatch';
  sync?: SyncConnectionResult;
}

export interface RenewWatchChannelsResult {
  checked: number;
  renewed: number;
  needsReauth: number;
  failed: number;
}

interface ResolvedGoogleConfig {
  clientId: string;
  clientSecret: string;
  tokenEncryptionKey: string;
}

type ConnectionRow = typeof calendarConnections.$inferSelect;
type EventRow = typeof calendarEvents.$inferSelect;

interface RawQueuedCalendarEventRow {
  id: string;
  user_id: string;
  connection_id: string | null;
  title: string;
  description: string | null;
  start_at: string;
  end_at: string;
  all_day: number | boolean;
  timezone: string;
  location: string | null;
  status: CalendarEvent['status'];
  sync_status: string;
  provider_id: CalendarEvent['providerId'];
  external_calendar_id: string | null;
  external_event_id: string | null;
  external_etag: string | null;
  recurrence_rule: string | null;
  source_note_id: string | null;
  source_quote: string | null;
  reminder_minutes_before: number | null;
  version: number;
  sync_seq: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

function mapRawQueuedCalendarEventRow(row: RawQueuedCalendarEventRow): CalendarEvent {
  const normalizedSyncStatus: CalendarSyncStatus =
    row.sync_status === 'local_only' ||
    row.sync_status === 'pending' ||
    row.sync_status === 'synced' ||
    row.sync_status === 'conflict' ||
    row.sync_status === 'failed'
      ? row.sync_status
      : 'pending';
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    description: row.description,
    startAt: row.start_at,
    endAt: row.end_at,
    allDay: Boolean(row.all_day),
    timezone: row.timezone,
    location: row.location,
    status: row.status,
    syncStatus: normalizedSyncStatus,
    providerId: row.provider_id,
    externalCalendarId: row.external_calendar_id,
    externalEventId: row.external_event_id,
    externalEtag: row.external_etag,
    recurrenceRule: row.recurrence_rule,
    sourceNoteId: row.source_note_id,
    sourceQuote: row.source_quote,
    reminderMinutesBefore:
      row.reminder_minutes_before !== null ? Number(row.reminder_minutes_before) : null,
    version: Number(row.version),
    syncSeq: Number(row.sync_seq),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function isQueuedLocalPushStatus(syncStatus: string): boolean {
  return syncStatus === 'pending' || syncStatus === 'pending_push' || syncStatus === 'failed';
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a returnUrl string is a safe in-app relative path (no protocol,
 * no protocol-relative `//`, no backslashes, no ASCII control characters).
 */
export function isSafeRelativeReturnUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_RETURN_URL_LENGTH) {
    return false;
  }
  if (hasControlCharacters(trimmed)) {
    return false;
  }
  if (trimmed.includes('\\')) {
    return false;
  }
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return false;
  }

  try {
    const parsed = new URL(trimmed, 'https://cedar.invalid');
    if (parsed.origin !== 'https://cedar.invalid') {
      return false;
    }
    if (parsed.username !== '' || parsed.password !== '') {
      return false;
    }
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Sanitizes an untrusted redirect target into a safe relative path (default `/settings`)
 * to prevent open-redirect vulnerabilities in OAuth flows.
 */
export function sanitizeReturnUrl(
  raw: string | undefined | null,
  fallback: string = DEFAULT_CALENDAR_RETURN_URL,
): string {
  if (!raw || !isSafeRelativeReturnUrl(raw)) {
    return fallback;
  }
  const parsed = new URL(raw.trim(), 'https://cedar.invalid');
  return `${parsed.pathname}${parsed.search}`;
}

export function isGoogleCalendarConfigured(env: CalendarConnectionsEnv): boolean {
  return Boolean(
    env.GOOGLE_CLIENT_ID?.trim() &&
      env.GOOGLE_CLIENT_SECRET?.trim() &&
      env.TOKEN_ENCRYPTION_KEY?.trim(),
  );
}

function mapConnectionSummary(row: ConnectionRow): CalendarConnectionSummary {
  return {
    id: row.id,
    userId: row.userId,
    providerId: row.providerId,
    externalAccountEmail: row.externalAccountEmail,
    externalCalendarId: row.externalCalendarId,
    calendarName: row.calendarName,
    status: row.status,
    lastSyncedAt: row.lastSyncedAt,
    watchExpiresAt: row.watchExpiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function clampString(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  return value.slice(0, maxLength);
}

function clampNullableString(value: string | null, maxLength: number): string | null {
  if (value === null) {
    return null;
  }
  return clampString(value, maxLength);
}

function buildEventFtsBody(
  description: string | null,
  location: string | null,
  sourceQuote: string | null,
): string {
  return [description, location, sourceQuote]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join('\n');
}

function normalizeSyncedInterval(
  extEvent: ExternalCalendarEvent,
): { startAt: string; endAt: string } | null {
  if (!extEvent.startAt) {
    return null;
  }
  const startMs = Date.parse(extEvent.startAt);
  if (!Number.isFinite(startMs)) {
    return null;
  }

  let endMs = extEvent.endAt ? Date.parse(extEvent.endAt) : Number.NaN;
  if (!Number.isFinite(endMs) || endMs <= startMs) {
    endMs = startMs + (extEvent.allDay ? DAY_MS : FALLBACK_EVENT_DURATION_MS);
  }

  return {
    startAt: new Date(startMs).toISOString(),
    endAt: new Date(endMs).toISOString(),
  };
}

function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  const value = trimmed && trimmed.length > 0 ? trimmed : fallback;
  return value.replace(/\/+$/, '');
}

function normalizePath(path: string): string {
  const trimmed = path.trim();
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function nextMonotonicTimestamp(previousIso: string, nowDate: Date): string {
  const nowMs = nowDate.getTime();
  const prevMs = Date.parse(previousIso);
  if (Number.isFinite(prevMs) && nowMs <= prevMs) {
    return new Date(prevMs + 1).toISOString();
  }
  return nowDate.toISOString();
}

export class CalendarConnectionsService {
  private readonly d1: D1Database;
  private readonly db: CedarDb;
  private readonly env: CalendarConnectionsEnv;
  private readonly userHub?: AppEnv['USER_HUB'];
  private readonly waitUntil?: (promise: Promise<unknown>) => void;
  private readonly fetchFn: FetchLike;
  private readonly googleAdapter: GoogleCalendarAdapter;
  private readonly now: () => Date;
  private readonly callbackPath: string;
  private readonly webhookPath: string;
  private readonly googleRedirectUriOverride?: string;
  private readonly googleWebhookUrlOverride?: string;

  constructor(deps: CalendarConnectionsServiceDeps) {
    this.d1 = deps.d1;
    this.db = createDb(deps.d1);
    this.env = deps.env;
    this.userHub = deps.userHub ?? deps.env.USER_HUB;
    this.waitUntil = deps.waitUntil;
    this.now = deps.now ?? (() => new Date());
    this.fetchFn = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.googleAdapter =
      deps.googleAdapter ??
      createGoogleCalendarAdapter({
        fetch: this.fetchFn,
        now: this.now,
      });
    this.callbackPath = normalizePath(deps.callbackPath ?? DEFAULT_GOOGLE_CALLBACK_PATH);
    this.webhookPath = normalizePath(deps.webhookPath ?? DEFAULT_GOOGLE_WEBHOOK_PATH);
    this.googleRedirectUriOverride = deps.googleRedirectUri;
    this.googleWebhookUrlOverride = deps.googleWebhookUrl;
  }

  getGoogleRedirectUri(): string {
    if (this.googleRedirectUriOverride) {
      return this.googleRedirectUriOverride;
    }
    const apiBase = normalizeBaseUrl(this.env.API_URL, 'http://localhost:8787');
    return `${apiBase}${this.callbackPath}`;
  }

  getGoogleWebhookUrl(): string {
    if (this.googleWebhookUrlOverride) {
      return this.googleWebhookUrlOverride;
    }
    const apiBase = normalizeBaseUrl(this.env.API_URL, 'http://localhost:8787');
    return `${apiBase}${this.webhookPath}`;
  }

  /**
   * Lists non-deleted external calendar connections for `userId`.
   * Returns only `CalendarConnectionSummary` metadata — never encrypted or plaintext tokens.
   */
  async listConnections(userId: string): Promise<ListCalendarConnectionsResult> {
    const rows = await this.db
      .select()
      .from(calendarConnections)
      .where(and(eq(calendarConnections.userId, userId), isNull(calendarConnections.deletedAt)))
      .orderBy(asc(calendarConnections.createdAt), asc(calendarConnections.id));

    return {
      connections: rows.map(mapConnectionSummary),
      googleConfigured: isGoogleCalendarConfigured(this.env),
    };
  }

  /**
   * Generates a Google OAuth incremental-consent URL with an HMAC-SHA256 signed state
   * bound to `userId` and a sanitized relative `returnUrl`.
   */
  async startGoogleConnect(userId: string, returnUrl?: string): Promise<StartGoogleConnectResult> {
    const config = this.requireGoogleConfig();
    await this.assertCalendarConnectionQuota(userId, { onlyActive: true });
    const safeReturnUrl = sanitizeReturnUrl(returnUrl, DEFAULT_CALENDAR_RETURN_URL);
    const nowMs = this.now().getTime();

    const state = await signOAuthState(
      {
        userId,
        returnUrl: safeReturnUrl,
        exp: nowMs + OAUTH_STATE_TTL_MS,
        nonce: generateRandomToken(16),
      },
      config.tokenEncryptionKey,
    );

    const url = buildGoogleCalendarAuthUrl({
      clientId: config.clientId,
      redirectUri: this.getGoogleRedirectUri(),
      state,
    });

    return { url, state };
  }

  /**
   * Completes the Google OAuth callback: verifies signed state, exchanges authorization code,
   * encrypts tokens with AES-256-GCM, upserts the connection for `userId`, registers a webhook
   * channel when HTTPS is available, and triggers the initial incremental sync.
   */
  async handleGoogleCallback(
    input: HandleGoogleCallbackInput,
  ): Promise<HandleGoogleCallbackResult> {
    const config = this.requireGoogleConfig();
    const trimmedCode = input.code?.trim() ?? '';
    const trimmedState = input.state?.trim() ?? '';

    if (trimmedCode.length === 0 || trimmedState.length === 0) {
      throw new CalendarError('VALIDATION_ERROR', 400, 'Missing OAuth code or state');
    }

    const verified = await verifyOAuthState(
      trimmedState,
      config.tokenEncryptionKey,
      this.now().getTime(),
    );
    if (!verified.valid) {
      throw new CalendarError(
        'UNAUTHORIZED',
        401,
        verified.reason === 'expired' ? 'OAuth state has expired' : 'Invalid OAuth state',
      );
    }

    const userId = verified.payload.userId;
    const safeReturnUrl = sanitizeReturnUrl(
      verified.payload.returnUrl,
      DEFAULT_CALENDAR_RETURN_URL,
    );

    let tokens: Awaited<ReturnType<typeof exchangeGoogleAuthCode>>;
    try {
      tokens = await exchangeGoogleAuthCode(
        {
          code: trimmedCode,
          clientId: config.clientId,
          clientSecret: config.clientSecret,
          redirectUri: this.getGoogleRedirectUri(),
          now: this.now,
        },
        this.fetchFn,
      );
    } catch (error) {
      if (error instanceof CalendarProviderAuthError) {
        throw new CalendarError('UNAUTHORIZED', 401, 'Google OAuth authorization code rejected');
      }
      throw new CalendarError('INTERNAL_ERROR', 502, 'Failed to exchange Google OAuth code');
    }

    // Best-effort primary calendar metadata discovery
    let externalCalendarId = 'primary';
    let calendarName: string | null = 'Google Calendar';
    let externalAccountEmail: string | null = null;

    try {
      const calendars = await this.googleAdapter.listCalendars({
        id: 'pending',
        userId,
        providerId: 'google',
        externalCalendarId: 'primary',
        accessToken: tokens.accessToken,
      });
      const primaryCal = calendars.find((cal) => cal.primary) ?? calendars[0];
      if (primaryCal) {
        externalCalendarId = clampString(primaryCal.id, 255);
        calendarName = clampString(primaryCal.summary, 200);
        const parsedEmail = EmailSchema.safeParse(primaryCal.id);
        if (parsedEmail.success) {
          externalAccountEmail = parsedEmail.data;
        }
      }
    } catch (error) {
      if (error instanceof CalendarProviderAuthError) {
        throw new CalendarError('UNAUTHORIZED', 401, 'Google access token rejected');
      }
      // Non-auth failure falls back cleanly to default `'primary'` calendar metadata.
    }

    const accessTokenEncrypted = await encryptSecretToken(
      tokens.accessToken,
      config.tokenEncryptionKey,
    );
    const refreshTokenEncrypted = tokens.refreshToken
      ? await encryptSecretToken(tokens.refreshToken, config.tokenEncryptionKey)
      : null;

    const nowIso = this.now().toISOString();

    const [existing] = await this.db
      .select()
      .from(calendarConnections)
      .where(
        and(
          eq(calendarConnections.userId, userId),
          eq(calendarConnections.providerId, 'google'),
          eq(calendarConnections.externalCalendarId, externalCalendarId),
        ),
      )
      .orderBy(desc(calendarConnections.updatedAt))
      .limit(1);

    const isNewActiveConnection = !existing || existing.deletedAt !== null;
    if (isNewActiveConnection) {
      await this.assertCalendarConnectionQuota(userId, { onlyActive: false });
    }

    let connectionId: string;
    if (existing) {
      connectionId = existing.id;
      const nextRefreshEncrypted =
        refreshTokenEncrypted ??
        (existing.deletedAt === null ? existing.refreshTokenEncrypted : null);
      const nextSyncToken = existing.deletedAt === null ? existing.syncToken : null;

      await this.db
        .update(calendarConnections)
        .set({
          externalAccountEmail: externalAccountEmail ?? existing.externalAccountEmail,
          calendarName: calendarName ?? existing.calendarName,
          accessTokenEncrypted,
          refreshTokenEncrypted: nextRefreshEncrypted,
          tokenExpiresAt: tokens.expiresAt,
          syncToken: nextSyncToken,
          status: 'active',
          updatedAt: nowIso,
          deletedAt: null,
        })
        .where(
          and(eq(calendarConnections.id, connectionId), eq(calendarConnections.userId, userId)),
        );
    } else {
      connectionId = crypto.randomUUID();
      await this.db.insert(calendarConnections).values({
        id: connectionId,
        userId,
        providerId: 'google',
        externalAccountEmail,
        externalCalendarId,
        calendarName,
        accessTokenEncrypted,
        refreshTokenEncrypted,
        tokenExpiresAt: tokens.expiresAt,
        syncToken: null,
        watchChannelId: null,
        watchResourceId: null,
        watchChannelTokenHash: null,
        watchExpiresAt: null,
        status: 'active',
        lastSyncedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      });
    }

    // Best-effort push webhook registration when an HTTPS webhook endpoint is configured.
    const webhookUrl = this.getGoogleWebhookUrl();
    if (webhookUrl.startsWith('https://')) {
      try {
        await this.registerWatchChannel(userId, connectionId);
      } catch (error) {
        console.error(
          JSON.stringify({
            event: 'calendar.google.watch_register_best_effort_failed',
            userId,
            connectionId,
            errorName: error instanceof Error ? error.name : 'Error',
          }),
        );
      }
    }

    const sync = await this.syncConnection(userId, connectionId);

    return {
      connectionId,
      userId,
      returnUrl: safeReturnUrl,
      sync,
    };
  }

  /**
   * Lists writable Google Calendars accessible via an owned connection (`minAccessRole=writer`).
   * Proactively refreshes expiring tokens and retries once on HTTP 401.
   */
  async listConnectionCalendars(
    userId: string,
    connectionId: string,
  ): Promise<ListConnectionCalendarsResult> {
    const connection = await this.getOwnedConnection(userId, connectionId);
    if (!connection) {
      throw new CalendarError('NOT_FOUND', 404, 'Calendar connection not found');
    }
    if (connection.providerId !== 'google') {
      throw new CalendarError('VALIDATION_ERROR', 400, 'Unsupported calendar provider');
    }

    const config = this.requireGoogleConfig();
    let expectedUpdatedAt = connection.updatedAt;

    let tokenState: {
      accessToken: string;
      refreshToken: string | null;
      refreshed: boolean;
      updatedAt: string;
    };
    try {
      tokenState = await this.resolveActiveAccessToken(connection, config, { forceRefresh: false });
      expectedUpdatedAt = tokenState.updatedAt;
    } catch (error) {
      if (error instanceof CalendarProviderAuthError) {
        await this.markConnectionNeedsReauth(userId, connection.id, expectedUpdatedAt);
        throw new CalendarError(
          'UNAUTHORIZED',
          401,
          'Google Calendar connection requires re-authentication',
          { status: 'needs_reauth' },
        );
      }
      throw error;
    }

    const fetchCalendars = (accessToken: string) =>
      this.googleAdapter.listCalendars(
        {
          id: connection.id,
          userId: connection.userId,
          providerId: 'google',
          externalCalendarId: connection.externalCalendarId,
          accessToken,
          refreshToken: tokenState.refreshToken,
          tokenExpiresAt: connection.tokenExpiresAt,
        },
        { minAccessRole: 'writer' },
      );

    let externalCalendars: Awaited<ReturnType<GoogleCalendarAdapter['listCalendars']>>;
    try {
      externalCalendars = await fetchCalendars(tokenState.accessToken);
    } catch (error) {
      if (error instanceof CalendarProviderAuthError) {
        if (!tokenState.refreshed && tokenState.refreshToken) {
          try {
            tokenState = await this.resolveActiveAccessToken(
              { ...connection, updatedAt: expectedUpdatedAt },
              config,
              { forceRefresh: true },
            );
            expectedUpdatedAt = tokenState.updatedAt;
            externalCalendars = await fetchCalendars(tokenState.accessToken);
          } catch (retryError) {
            if (retryError instanceof CalendarProviderAuthError) {
              await this.markConnectionNeedsReauth(userId, connection.id, expectedUpdatedAt);
              throw new CalendarError(
                'UNAUTHORIZED',
                401,
                'Google Calendar connection requires re-authentication',
                { status: 'needs_reauth' },
              );
            }
            if (retryError instanceof CalendarProviderApiError) {
              throw new CalendarError(
                'INTERNAL_ERROR',
                502,
                'Failed to fetch Google Calendar list',
              );
            }
            throw retryError;
          }
        } else {
          await this.markConnectionNeedsReauth(userId, connection.id, expectedUpdatedAt);
          throw new CalendarError(
            'UNAUTHORIZED',
            401,
            'Google Calendar connection requires re-authentication',
            { status: 'needs_reauth' },
          );
        }
      } else if (error instanceof CalendarProviderApiError) {
        throw new CalendarError('INTERNAL_ERROR', 502, 'Failed to fetch Google Calendar list');
      } else {
        throw error;
      }
    }

    const calendars: ExternalCalendarListItem[] = externalCalendars
      .map((cal) => {
        const item: ExternalCalendarListItem = {
          id: clampString(cal.id, 255),
          summary: clampString(cal.summary.trim() || cal.id, 200),
          primary: Boolean(cal.primary),
          accessRole: cal.accessRole?.trim() || (cal.primary ? 'owner' : 'writer'),
        };
        if (cal.timeZone) {
          item.timeZone = clampString(cal.timeZone, 64);
        }
        if (cal.backgroundColor) {
          item.backgroundColor = clampString(cal.backgroundColor, 32);
        }
        return item;
      })
      .sort((a, b) => {
        if (a.primary !== b.primary) {
          return a.primary ? -1 : 1;
        }
        return a.summary.localeCompare(b.summary);
      });

    return { calendars };
  }

  /**
   * Switches the selected Google calendar for an owned connection, clears `sync_token`,
   * soft-deletes previously synced events from the old calendar, re-registers the watch channel
   * best-effort, and runs a clean `bounded_full` re-sync.
   */
  async updateConnection(
    userId: string,
    connectionId: string,
    input: UpdateCalendarConnectionInput,
  ): Promise<CalendarConnectionSummary> {
    const connection = await this.getOwnedConnection(userId, connectionId);
    if (!connection) {
      throw new CalendarError('NOT_FOUND', 404, 'Calendar connection not found');
    }
    if (connection.providerId !== 'google') {
      throw new CalendarError('VALIDATION_ERROR', 400, 'Unsupported calendar provider');
    }

    const externalCalendarId = clampString(input.externalCalendarId.trim(), 255);
    const calendarName = clampString(input.calendarName.trim(), 200);
    if (externalCalendarId.length === 0 || calendarName.length === 0) {
      throw new CalendarError(
        'VALIDATION_ERROR',
        400,
        'externalCalendarId and calendarName are required',
      );
    }

    const [duplicate] = await this.db
      .select({ id: calendarConnections.id })
      .from(calendarConnections)
      .where(
        and(
          eq(calendarConnections.userId, userId),
          eq(calendarConnections.providerId, 'google'),
          eq(calendarConnections.externalCalendarId, externalCalendarId),
          ne(calendarConnections.id, connection.id),
          isNull(calendarConnections.deletedAt),
        ),
      )
      .limit(1);

    if (duplicate) {
      throw new CalendarError('CONFLICT', 409, 'This calendar is already connected');
    }

    const calendarChanged = connection.externalCalendarId !== externalCalendarId;
    const nowIso = this.now().toISOString();
    let latestUpdatedAt = connection.updatedAt;

    if (calendarChanged) {
      if (connection.watchChannelId && connection.watchResourceId) {
        latestUpdatedAt = await this.stopWatchBestEffort(
          connection,
          connection.watchChannelId,
          connection.watchResourceId,
        );
      }

      const staleEvents = await this.db
        .select({ id: calendarEvents.id })
        .from(calendarEvents)
        .where(
          and(
            eq(calendarEvents.userId, userId),
            eq(calendarEvents.connectionId, connection.id),
            eq(calendarEvents.providerId, 'google'),
            isNull(calendarEvents.deletedAt),
          ),
        );

      if (staleEvents.length > 0) {
        const deleteGroups: D1PreparedStatement[][] = staleEvents.map((row) =>
          this.buildSoftDeleteEventStatements(userId, row.id, nowIso),
        );
        const latestDeleteSeq = await this.executeStatementGroupsInBatches(deleteGroups);
        if (latestDeleteSeq > 0 && this.userHub !== undefined) {
          const hintPromise = dispatchSyncHintToHub(
            this.userHub,
            userId,
            latestDeleteSeq,
            'calendar_event',
          );
          if (this.waitUntil) {
            this.waitUntil(hintPromise);
          } else {
            await hintPromise;
          }
        }
      }
    }

    const nextConnUpdatedAt = nextMonotonicTimestamp(latestUpdatedAt, this.now());

    await this.db
      .update(calendarConnections)
      .set({
        externalCalendarId,
        calendarName,
        syncToken: null,
        ...(calendarChanged
          ? {
              watchChannelId: null,
              watchResourceId: null,
              watchChannelTokenHash: null,
              watchExpiresAt: null,
            }
          : {}),
        updatedAt: nextConnUpdatedAt,
      })
      .where(
        and(
          eq(calendarConnections.id, connection.id),
          eq(calendarConnections.userId, userId),
          isNull(calendarConnections.deletedAt),
        ),
      );

    if (isGoogleCalendarConfigured(this.env) && connection.status === 'active') {
      if (calendarChanged && this.getGoogleWebhookUrl().startsWith('https://')) {
        try {
          await this.registerWatchChannel(userId, connection.id);
        } catch (error) {
          console.error(
            JSON.stringify({
              event: 'calendar.google.watch_register_best_effort_failed',
              userId,
              connectionId: connection.id,
              errorName: error instanceof Error ? error.name : 'Error',
            }),
          );
        }
      }

      try {
        await this.syncConnection(userId, connection.id);
      } catch (error) {
        console.error(
          JSON.stringify({
            event: 'calendar.google.update_connection_resync_failed',
            userId,
            connectionId: connection.id,
            errorName: error instanceof Error ? error.name : 'Error',
          }),
        );
      }
    }

    const updatedConnection = await this.getOwnedConnection(userId, connection.id);
    if (!updatedConnection) {
      throw new CalendarError('NOT_FOUND', 404, 'Calendar connection not found');
    }

    return mapConnectionSummary(updatedConnection);
  }

  /**
   * Runs an incremental (or 400/410-fallback bounded full) sync for a user's Google Calendar connection.
   * Refreshes access tokens expiring within 60s, applies loop-safe event upserts/cancellations in
   * batched D1 writes, reconciles remote deletions on bounded full sync, and marks the connection
   * `needs_reauth` cleanly when Google responds with `invalid_grant` / 401.
   */
  async syncConnection(userId: string, connectionId: string): Promise<SyncConnectionResult> {
    let connection = await this.getOwnedConnection(userId, connectionId);
    if (!connection) {
      throw new CalendarError('NOT_FOUND', 404, 'Calendar connection not found');
    }
    if (connection.providerId !== 'google') {
      throw new CalendarError('VALIDATION_ERROR', 400, 'Unsupported calendar provider');
    }

    const config = this.requireGoogleConfig();

    // Flush locally queued/failed event mutations (including soft-deleted tombstones) BEFORE
    // pulling remote deltas so failed local deletes cannot be resurrected by the next pull.
    if (connection.status === 'active') {
      const flushResult = await this.flushQueuedLocalEventsForConnection(userId, connection);
      if (flushResult.needsReauth) {
        return {
          connectionId: connection.id,
          status: 'needs_reauth',
          created: 0,
          updated: 0,
          cancelled: 0,
          skipped: 0,
          fullResyncPerformed: false,
          lastSyncedAt: connection.lastSyncedAt,
        };
      }
      if (flushResult.attempted > 0) {
        const refreshedConnection = await this.getOwnedConnection(userId, connectionId);
        if (!refreshedConnection) {
          throw new CalendarError('NOT_FOUND', 404, 'Calendar connection not found');
        }
        connection = refreshedConnection;
      }
    }

    let expectedUpdatedAt = connection.updatedAt;

    let tokenState: {
      accessToken: string;
      refreshToken: string | null;
      refreshed: boolean;
      updatedAt: string;
    };
    try {
      tokenState = await this.resolveActiveAccessToken(connection, config, { forceRefresh: false });
      expectedUpdatedAt = tokenState.updatedAt;
    } catch (error) {
      if (error instanceof CalendarProviderAuthError) {
        const markedNeedsReauth = await this.markConnectionNeedsReauth(
          userId,
          connection.id,
          expectedUpdatedAt,
        );
        return {
          connectionId: connection.id,
          status: markedNeedsReauth ? 'needs_reauth' : 'active',
          created: 0,
          updated: 0,
          cancelled: 0,
          skipped: 0,
          fullResyncPerformed: false,
          lastSyncedAt: connection.lastSyncedAt,
        };
      }
      throw error;
    }

    const buildProviderConn = (accessToken: string): CalendarProviderConnection => ({
      id: connection.id,
      userId: connection.userId,
      providerId: 'google',
      externalCalendarId: connection.externalCalendarId,
      accessToken,
      refreshToken: tokenState.refreshToken,
      tokenExpiresAt: connection.tokenExpiresAt,
    });

    let syncResult: Awaited<ReturnType<GoogleCalendarAdapter['incrementalSync']>>;
    try {
      syncResult = await this.googleAdapter.incrementalSync(
        buildProviderConn(tokenState.accessToken),
        connection.syncToken,
      );
    } catch (error) {
      if (error instanceof CalendarProviderAuthError) {
        // Attempt a single token refresh retry if we haven't already refreshed in this call.
        if (!tokenState.refreshed && tokenState.refreshToken) {
          try {
            tokenState = await this.resolveActiveAccessToken(
              { ...connection, updatedAt: expectedUpdatedAt },
              config,
              { forceRefresh: true },
            );
            expectedUpdatedAt = tokenState.updatedAt;
            syncResult = await this.googleAdapter.incrementalSync(
              buildProviderConn(tokenState.accessToken),
              connection.syncToken,
            );
          } catch (retryError) {
            if (retryError instanceof CalendarProviderAuthError) {
              const markedNeedsReauth = await this.markConnectionNeedsReauth(
                userId,
                connection.id,
                expectedUpdatedAt,
              );
              return {
                connectionId: connection.id,
                status: markedNeedsReauth ? 'needs_reauth' : 'active',
                created: 0,
                updated: 0,
                cancelled: 0,
                skipped: 0,
                fullResyncPerformed: false,
                lastSyncedAt: connection.lastSyncedAt,
              };
            }
            throw retryError;
          }
        } else {
          const markedNeedsReauth = await this.markConnectionNeedsReauth(
            userId,
            connection.id,
            expectedUpdatedAt,
          );
          return {
            connectionId: connection.id,
            status: markedNeedsReauth ? 'needs_reauth' : 'active',
            created: 0,
            updated: 0,
            cancelled: 0,
            skipped: 0,
            fullResyncPerformed: false,
            lastSyncedAt: connection.lastSyncedAt,
          };
        }
      } else {
        throw error;
      }
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    let created = 0;
    let updated = 0;
    let cancelled = 0;
    let skipped = 0;

    // Bulk-load existing matching local events via batched IN (...) queries to avoid N+1 reads.
    const uniqueCedarEventIds = Array.from(
      new Set(
        syncResult.events
          .map((evt) => evt.cedarEventId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    );
    const uniqueExternalEventIds = Array.from(
      new Set(
        syncResult.events
          .map((evt) => evt.externalEventId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    );

    const existingById = new Map<string, EventRow>();
    const existingByExternalId = new Map<string, EventRow>();
    const indexExistingRow = (row: EventRow): void => {
      existingById.set(row.id, row);
      if (row.providerId === 'google' && row.externalEventId) {
        const prev = existingByExternalId.get(row.externalEventId);
        if (!prev || (row.connectionId === connection.id && prev.connectionId !== connection.id)) {
          existingByExternalId.set(row.externalEventId, row);
        }
      }
    };

    for (const chunk of chunkArray(uniqueCedarEventIds, D1_SAFE_IN_CHUNK_SIZE)) {
      const rows = await this.db
        .select()
        .from(calendarEvents)
        .where(and(eq(calendarEvents.userId, userId), inArray(calendarEvents.id, chunk)));
      for (const row of rows) {
        indexExistingRow(row);
      }
    }

    for (const chunk of chunkArray(uniqueExternalEventIds, D1_SAFE_IN_CHUNK_SIZE)) {
      const rows = await this.db
        .select()
        .from(calendarEvents)
        .where(
          and(
            eq(calendarEvents.userId, userId),
            eq(calendarEvents.providerId, 'google'),
            inArray(calendarEvents.externalEventId, chunk),
          ),
        );
      for (const row of rows) {
        indexExistingRow(row);
      }
    }

    const shouldReconcileFullWindow = syncResult.fullResyncPerformed && !syncResult.truncated;
    let windowExistingRows: EventRow[] = [];
    if (shouldReconcileFullWindow) {
      const syncWindowStart =
        syncResult.timeMin ??
        new Date(nowDate.getTime() - GOOGLE_RESYNC_PAST_DAYS * DAY_MS).toISOString();
      const syncWindowEnd =
        syncResult.timeMax ??
        new Date(nowDate.getTime() + GOOGLE_RESYNC_FUTURE_DAYS * DAY_MS).toISOString();

      windowExistingRows = await this.db
        .select()
        .from(calendarEvents)
        .where(
          and(
            eq(calendarEvents.userId, userId),
            eq(calendarEvents.connectionId, connection.id),
            eq(calendarEvents.providerId, 'google'),
            isNotNull(calendarEvents.externalEventId),
            isNull(calendarEvents.deletedAt),
            gt(calendarEvents.endAt, syncWindowStart),
            lt(calendarEvents.startAt, syncWindowEnd),
          ),
        );
      for (const row of windowExistingRows) {
        indexExistingRow(row);
      }
    }

    const seenExternalEventIds = new Set<string>();
    const seenLocalEventIds = new Set<string>();
    const mutationGroups: D1PreparedStatement[][] = [];

    for (const extEvent of syncResult.events) {
      seenExternalEventIds.add(extEvent.externalEventId);
      const existing =
        (extEvent.cedarEventId ? existingById.get(extEvent.cedarEventId) : undefined) ??
        existingByExternalId.get(extEvent.externalEventId) ??
        null;

      if (existing) {
        seenLocalEventIds.add(existing.id);
      }

      const staged = this.stagePulledEvent(userId, connection, extEvent, existing, nowIso);
      if (staged.statements) {
        mutationGroups.push(staged.statements);
      }
      if (staged.updatedRow) {
        indexExistingRow(staged.updatedRow);
        seenLocalEventIds.add(staged.updatedRow.id);
      }

      switch (staged.outcome) {
        case 'created':
          created += 1;
          break;
        case 'updated':
          updated += 1;
          break;
        case 'cancelled':
          cancelled += 1;
          break;
        case 'skipped':
          skipped += 1;
          break;
      }
    }

    if (shouldReconcileFullWindow) {
      for (const localRow of windowExistingRows) {
        if (
          localRow.externalEventId &&
          !seenExternalEventIds.has(localRow.externalEventId) &&
          !seenLocalEventIds.has(localRow.id)
        ) {
          mutationGroups.push(this.buildSoftDeleteEventStatements(userId, localRow.id, nowIso));
          cancelled += 1;
        }
      }
    }

    const latestSyncSeq = await this.executeStatementGroupsInBatches(mutationGroups);

    const nextSyncToken = syncResult.nextSyncToken ?? connection.syncToken;
    const nextConnUpdatedAt = nextMonotonicTimestamp(expectedUpdatedAt, this.now());
    await this.db
      .update(calendarConnections)
      .set({
        syncToken: nextSyncToken,
        lastSyncedAt: nowIso,
        status: 'active',
        updatedAt: nextConnUpdatedAt,
      })
      .where(
        and(
          eq(calendarConnections.id, connection.id),
          eq(calendarConnections.userId, userId),
          eq(calendarConnections.updatedAt, expectedUpdatedAt),
          isNull(calendarConnections.deletedAt),
        ),
      );

    if (latestSyncSeq > 0 && this.userHub !== undefined) {
      const hintPromise = dispatchSyncHintToHub(
        this.userHub,
        userId,
        latestSyncSeq,
        'calendar_event',
      );
      if (this.waitUntil) {
        this.waitUntil(hintPromise);
      } else {
        await hintPromise;
      }
    }

    return {
      connectionId: connection.id,
      status: 'active',
      created,
      updated,
      cancelled,
      skipped,
      fullResyncPerformed: syncResult.fullResyncPerformed,
      lastSyncedAt: nowIso,
    };
  }

  /**
   * Best-effort push of a local Cedar event to the user's active Google Calendar connection.
   * Stores `external_event_id`, `external_etag`, and `sync_status = 'synced'` on success,
   * or updates status to `'failed'`/`'conflict'`/`'needs_reauth'` without ever breaking the local D1 write.
   */
  async pushEventToGoogleConnections(
    userId: string,
    event: CalendarEvent,
    op: 'upsert' | 'delete',
    preferredConnectionId?: string,
  ): Promise<PushEventToGoogleResult> {
    if (!isGoogleCalendarConfigured(this.env)) {
      return { pushed: false, status: 'skipped', reason: 'not_configured' };
    }

    const config = this.requireGoogleConfig();
    const activeConnections = await this.db
      .select()
      .from(calendarConnections)
      .where(
        and(
          eq(calendarConnections.userId, userId),
          eq(calendarConnections.providerId, 'google'),
          eq(calendarConnections.status, 'active'),
          isNull(calendarConnections.deletedAt),
        ),
      )
      .orderBy(asc(calendarConnections.createdAt), asc(calendarConnections.id));

    if (activeConnections.length === 0) {
      return { pushed: false, status: 'skipped', reason: 'no_active_connection' };
    }

    const connection =
      (preferredConnectionId
        ? activeConnections.find((item) => item.id === preferredConnectionId)
        : undefined) ??
      (event.externalCalendarId
        ? activeConnections.find((item) => item.externalCalendarId === event.externalCalendarId)
        : undefined) ??
      activeConnections[0];

    if (!connection) {
      return { pushed: false, status: 'skipped', reason: 'no_active_connection' };
    }

    if (op === 'delete' && (!event.externalEventId || event.externalEventId.trim().length === 0)) {
      return {
        pushed: false,
        status: 'skipped',
        reason: 'no_external_event_id',
        connectionId: connection.id,
      };
    }

    const nowIso = this.now().toISOString();

    const executeWithToken = async (accessToken: string): Promise<PushEventToGoogleResult> => {
      const providerConn: CalendarProviderConnection = {
        id: connection.id,
        userId,
        providerId: 'google',
        externalCalendarId: connection.externalCalendarId,
        accessToken,
      };

      if (op === 'delete') {
        await this.googleAdapter.deleteEvent(providerConn, event.externalEventId ?? '');
        await this.db
          .update(calendarEvents)
          .set({
            syncStatus: 'synced',
            updatedAt: nowIso,
          })
          .where(and(eq(calendarEvents.id, event.id), eq(calendarEvents.userId, userId)));

        return {
          pushed: true,
          status: 'synced',
          connectionId: connection.id,
          externalEventId: event.externalEventId,
          externalEtag: event.externalEtag,
        };
      }

      const ref = await this.googleAdapter.upsertEvent(providerConn, {
        id: event.id,
        title: event.title,
        description: event.description,
        startAt: event.startAt,
        endAt: event.endAt,
        allDay: event.allDay,
        timezone: event.timezone,
        location: event.location,
        status: event.status,
        recurrenceRule: event.recurrenceRule,
        externalEventId: event.externalEventId,
        externalEtag: event.externalEtag,
        reminderMinutesBefore: event.reminderMinutesBefore,
      });

      await this.db
        .update(calendarEvents)
        .set({
          connectionId: connection.id,
          providerId: 'google',
          externalCalendarId: ref.externalCalendarId,
          externalEventId: ref.externalEventId,
          externalEtag: ref.etag,
          syncStatus: 'synced',
          updatedAt: nowIso,
        })
        .where(and(eq(calendarEvents.id, event.id), eq(calendarEvents.userId, userId)));

      return {
        pushed: true,
        status: 'synced',
        connectionId: connection.id,
        externalEventId: ref.externalEventId,
        externalEtag: ref.etag,
      };
    };

    let expectedUpdatedAt = connection.updatedAt;
    try {
      let tokenState = await this.resolveActiveAccessToken(connection, config, {
        forceRefresh: false,
      });
      expectedUpdatedAt = tokenState.updatedAt;

      try {
        return await executeWithToken(tokenState.accessToken);
      } catch (error) {
        if (
          error instanceof CalendarProviderAuthError &&
          !tokenState.refreshed &&
          tokenState.refreshToken
        ) {
          tokenState = await this.resolveActiveAccessToken(
            { ...connection, updatedAt: expectedUpdatedAt },
            config,
            { forceRefresh: true },
          );
          expectedUpdatedAt = tokenState.updatedAt;
          return await executeWithToken(tokenState.accessToken);
        }
        throw error;
      }
    } catch (error) {
      if (error instanceof CalendarProviderAuthError) {
        const markedNeedsReauth = await this.markConnectionNeedsReauth(
          userId,
          connection.id,
          expectedUpdatedAt,
        );
        await this.db
          .update(calendarEvents)
          .set({ syncStatus: 'failed', updatedAt: nowIso })
          .where(and(eq(calendarEvents.id, event.id), eq(calendarEvents.userId, userId)));
        return {
          pushed: false,
          status: markedNeedsReauth ? 'needs_reauth' : 'failed',
          connectionId: connection.id,
        };
      }

      if (error instanceof CalendarProviderApiError && error.status === 412) {
        await this.db
          .update(calendarEvents)
          .set({ syncStatus: 'conflict', updatedAt: nowIso })
          .where(and(eq(calendarEvents.id, event.id), eq(calendarEvents.userId, userId)));
        return {
          pushed: false,
          status: 'conflict',
          connectionId: connection.id,
        };
      }

      console.error(
        JSON.stringify({
          event: 'calendar.google.push_failed',
          userId,
          connectionId: connection.id,
          eventId: event.id,
          op,
          errorName: error instanceof Error ? error.name : 'Error',
        }),
      );

      await this.db
        .update(calendarEvents)
        .set({ syncStatus: 'failed', updatedAt: nowIso })
        .where(and(eq(calendarEvents.id, event.id), eq(calendarEvents.userId, userId)));

      return {
        pushed: false,
        status: 'failed',
        connectionId: connection.id,
      };
    }
  }

  /**
   * Best-effort revokes Google OAuth credentials and soft-deletes the connection for `userId`,
   * scrubbing encrypted tokens and watch channel secrets from the row.
   */
  async disconnectConnection(
    userId: string,
    connectionId: string,
  ): Promise<DisconnectConnectionResult> {
    const connection = await this.getOwnedConnection(userId, connectionId);
    if (!connection) {
      throw new CalendarError('NOT_FOUND', 404, 'Calendar connection not found');
    }

    let revoked = false;
    const encryptionKey = this.env.TOKEN_ENCRYPTION_KEY?.trim();
    if (connection.providerId === 'google' && encryptionKey) {
      if (connection.watchChannelId && connection.watchResourceId) {
        await this.stopWatchBestEffort(
          connection,
          connection.watchChannelId,
          connection.watchResourceId,
        );
      }

      if (this.googleAdapter.revokeToken) {
        const encryptedToRevoke =
          connection.refreshTokenEncrypted || connection.accessTokenEncrypted;
        if (encryptedToRevoke) {
          try {
            const plaintextToken = await decryptSecretToken(encryptedToRevoke, encryptionKey);
            await this.googleAdapter.revokeToken(plaintextToken);
            revoked = true;
          } catch (error) {
            console.error(
              JSON.stringify({
                event: 'calendar.google.revoke_best_effort_failed',
                userId,
                connectionId,
                errorName: error instanceof Error ? error.name : 'Error',
              }),
            );
          }
        }
      }
    }

    const nowIso = this.now().toISOString();
    await this.db
      .update(calendarConnections)
      .set({
        status: 'disconnected',
        accessTokenEncrypted: '',
        refreshTokenEncrypted: null,
        tokenExpiresAt: null,
        syncToken: null,
        watchChannelId: null,
        watchResourceId: null,
        watchChannelTokenHash: null,
        watchExpiresAt: null,
        updatedAt: nowIso,
        deletedAt: nowIso,
      })
      .where(
        and(
          eq(calendarConnections.id, connectionId),
          eq(calendarConnections.userId, userId),
          isNull(calendarConnections.deletedAt),
        ),
      );

    return {
      disconnected: true,
      id: connectionId,
      revoked,
    };
  }

  /**
   * Registers or renews a Google Calendar push notification watch channel for `connectionId`,
   * storing only the HMAC-SHA256 hash of `X-Goog-Channel-Token` in D1.
   */
  async registerWatchChannel(
    userId: string,
    connectionId: string,
  ): Promise<RegisterWatchChannelResult> {
    const connection = await this.getOwnedConnection(userId, connectionId);
    if (!connection) {
      throw new CalendarError('NOT_FOUND', 404, 'Calendar connection not found');
    }

    const config = this.requireGoogleConfig();
    const channelId = crypto.randomUUID();
    const channelToken = generateRandomToken(32);
    const channelTokenHash = await hashChannelToken(channelToken, config.tokenEncryptionKey);
    const webhookUrl = this.getGoogleWebhookUrl();

    const invokeWatch = async (accessToken: string) => {
      return this.googleAdapter.registerWatch(
        {
          id: connection.id,
          userId: connection.userId,
          providerId: 'google',
          externalCalendarId: connection.externalCalendarId,
          accessToken,
        },
        {
          channelId,
          webhookUrl,
          channelToken,
        },
      );
    };

    const previousWatchChannelId = connection.watchChannelId;
    const previousWatchResourceId = connection.watchResourceId;

    let watch: Awaited<ReturnType<GoogleCalendarAdapter['registerWatch']>>;
    let activeAccessToken: string;
    let expectedUpdatedAt = connection.updatedAt;
    try {
      let tokenState = await this.resolveActiveAccessToken(connection, config, {
        forceRefresh: false,
      });
      expectedUpdatedAt = tokenState.updatedAt;

      // Register the NEW watch channel FIRST so a transient failure never leaves the user with zero watch.
      try {
        watch = await invokeWatch(tokenState.accessToken);
      } catch (error) {
        if (
          error instanceof CalendarProviderAuthError &&
          !tokenState.refreshed &&
          tokenState.refreshToken
        ) {
          tokenState = await this.resolveActiveAccessToken(
            { ...connection, updatedAt: expectedUpdatedAt },
            config,
            { forceRefresh: true },
          );
          expectedUpdatedAt = tokenState.updatedAt;
          watch = await invokeWatch(tokenState.accessToken);
        } else {
          throw error;
        }
      }
      activeAccessToken = tokenState.accessToken;
    } catch (error) {
      if (error instanceof CalendarProviderAuthError) {
        const markedNeedsReauth = await this.markConnectionNeedsReauth(
          userId,
          connection.id,
          expectedUpdatedAt,
        );
        return {
          connectionId: connection.id,
          status: markedNeedsReauth ? 'needs_reauth' : 'active',
        };
      }
      throw error;
    }

    const nextWatchUpdatedAt = nextMonotonicTimestamp(expectedUpdatedAt, this.now());
    await this.db
      .update(calendarConnections)
      .set({
        watchChannelId: watch.channelId,
        watchResourceId: watch.resourceId,
        watchChannelTokenHash: channelTokenHash,
        watchExpiresAt: watch.expiresAt,
        updatedAt: nextWatchUpdatedAt,
      })
      .where(
        and(eq(calendarConnections.id, connection.id), eq(calendarConnections.userId, userId)),
      );

    // Best-effort stop the previous watch channel AFTER the new watch is registered and persisted.
    if (
      previousWatchChannelId &&
      previousWatchResourceId &&
      previousWatchChannelId !== watch.channelId &&
      typeof this.googleAdapter.stopWatch === 'function'
    ) {
      try {
        await this.googleAdapter.stopWatch(
          {
            id: connection.id,
            userId: connection.userId,
            providerId: 'google',
            externalCalendarId: connection.externalCalendarId,
            accessToken: activeAccessToken,
          },
          {
            channelId: previousWatchChannelId,
            resourceId: previousWatchResourceId,
          },
        );
      } catch (stopError) {
        console.error(
          JSON.stringify({
            event: 'calendar.google.watch_stop_best_effort_failed',
            userId,
            connectionId: connection.id,
            channelId: previousWatchChannelId,
            errorName: stopError instanceof Error ? stopError.name : 'Error',
          }),
        );
      }
    }

    return {
      connectionId: connection.id,
      status: 'active',
      channelId: watch.channelId,
      resourceId: watch.resourceId,
      expiresAt: watch.expiresAt,
    };
  }

  /**
   * Handles incoming Google Calendar push notifications (`X-Goog-Channel-Id`, `X-Goog-Channel-Token`,
   * `X-Goog-Resource-State`). Verifies the channel token in constant time and runs incremental sync
   * whenever `resourceState !== 'sync'`.
   */
  async handleGoogleWebhook(input: HandleGoogleWebhookInput): Promise<HandleGoogleWebhookResult> {
    const channelId = input.channelId?.trim() ?? '';
    const channelToken = input.channelToken?.trim() ?? '';
    const resourceState = input.resourceState?.trim() || undefined;
    const resourceId = input.resourceId?.trim() || undefined;

    if (channelId.length === 0 || channelToken.length === 0) {
      return { accepted: false, synced: false, reason: 'unauthorized' };
    }

    const tokenEncryptionKey = this.env.TOKEN_ENCRYPTION_KEY?.trim();
    if (!tokenEncryptionKey) {
      return { accepted: false, synced: false, reason: 'unconfigured' };
    }

    const [connection] = await this.db
      .select()
      .from(calendarConnections)
      .where(
        and(
          eq(calendarConnections.watchChannelId, channelId),
          eq(calendarConnections.providerId, 'google'),
          eq(calendarConnections.status, 'active'),
          isNull(calendarConnections.deletedAt),
        ),
      )
      .limit(1);

    if (!connection || !connection.watchChannelTokenHash) {
      return { accepted: false, synced: false, reason: 'unauthorized' };
    }

    const tokenValid = await verifyChannelTokenHash(
      channelToken,
      connection.watchChannelTokenHash,
      tokenEncryptionKey,
    );
    if (!tokenValid) {
      return { accepted: false, synced: false, reason: 'unauthorized' };
    }

    if (
      connection.watchResourceId &&
      resourceId &&
      !(await constantTimeEqualStrings(resourceId, connection.watchResourceId))
    ) {
      return {
        accepted: true,
        synced: false,
        connectionId: connection.id,
        resourceState: resourceState ?? 'exists',
        reason: 'resource_mismatch',
      };
    }

    if (resourceState === 'sync') {
      return {
        accepted: true,
        synced: false,
        connectionId: connection.id,
        resourceState: 'sync',
      };
    }

    const sync = await this.syncConnection(connection.userId, connection.id);
    return {
      accepted: true,
      synced: true,
      connectionId: connection.id,
      resourceState: resourceState ?? 'exists',
      sync,
    };
  }

  /**
   * Scheduled Cron helper that renews active Google Calendar watch channels expiring within 24h
   * (or active connections without an active watch expiration).
   */
  async renewExpiringWatchChannels(nowOverride?: Date): Promise<RenewWatchChannelsResult> {
    if (!isGoogleCalendarConfigured(this.env)) {
      return { checked: 0, renewed: 0, needsReauth: 0, failed: 0 };
    }

    const referenceNow = nowOverride ?? this.now();
    const horizonIso = new Date(referenceNow.getTime() + WATCH_RENEWAL_HORIZON_MS).toISOString();

    const expiringConnections = await this.db
      .select({
        id: calendarConnections.id,
        userId: calendarConnections.userId,
      })
      .from(calendarConnections)
      .where(
        and(
          eq(calendarConnections.providerId, 'google'),
          eq(calendarConnections.status, 'active'),
          isNull(calendarConnections.deletedAt),
          or(
            isNull(calendarConnections.watchExpiresAt),
            lte(calendarConnections.watchExpiresAt, horizonIso),
          ),
        ),
      )
      .orderBy(asc(calendarConnections.watchExpiresAt), asc(calendarConnections.id))
      .limit(WATCH_RENEWAL_BATCH_LIMIT);

    let renewed = 0;
    let needsReauth = 0;
    let failed = 0;

    const nowIso = referenceNow.toISOString();
    const backoffWatchExpiresAt = new Date(
      referenceNow.getTime() + WATCH_RENEWAL_HORIZON_MS + WATCH_RENEWAL_RETRY_BACKOFF_MS,
    ).toISOString();

    for (const chunk of chunkArray(expiringConnections, WATCH_RENEWAL_CONCURRENCY)) {
      await Promise.allSettled(
        chunk.map(async (conn) => {
          try {
            const result = await this.registerWatchChannel(conn.userId, conn.id);
            if (result.status === 'needs_reauth') {
              needsReauth += 1;
            } else {
              renewed += 1;
            }
          } catch (error) {
            failed += 1;
            console.error(
              JSON.stringify({
                event: 'calendar.google.watch_renewal_failed',
                userId: conn.userId,
                connectionId: conn.id,
                errorName: error instanceof Error ? error.name : 'Error',
              }),
            );

            // Prevent head-of-line starvation beyond the 50-row cron batch cap:
            // permanent 4xx errors transition the connection to `error`, while transient
            // 5xx/network errors back off past the 24h renewal window so healthy rows proceed.
            const isPermanentClientError =
              error instanceof CalendarProviderApiError &&
              error.status >= 400 &&
              error.status < 500 &&
              error.status !== 408 &&
              error.status !== 429;

            try {
              await this.db
                .update(calendarConnections)
                .set(
                  isPermanentClientError
                    ? { status: 'error', updatedAt: nowIso }
                    : { watchExpiresAt: backoffWatchExpiresAt, updatedAt: nowIso },
                )
                .where(
                  and(
                    eq(calendarConnections.id, conn.id),
                    eq(calendarConnections.userId, conn.userId),
                    eq(calendarConnections.status, 'active'),
                  ),
                );
            } catch {
              // Best-effort backoff persistence.
            }
          }
        }),
      );
    }

    return {
      checked: expiringConnections.length,
      renewed,
      needsReauth,
      failed,
    };
  }

  private async resolvePlanCalendarLimit(
    userId: string,
  ): Promise<{ planCode: PlanCode; maxCalendars: number }> {
    const [subRow] = await this.db
      .select({
        planCode: userSubscriptions.planCode,
        status: userSubscriptions.status,
      })
      .from(userSubscriptions)
      .where(eq(userSubscriptions.userId, userId))
      .limit(1);

    const effectiveCode: PlanCode =
      subRow && (subRow.status === 'active' || subRow.status === 'trialing')
        ? subRow.planCode
        : 'beta_free';

    const [planRow] = await this.db
      .select({ maxCalendars: planDefinitions.maxCalendars })
      .from(planDefinitions)
      .where(eq(planDefinitions.code, effectiveCode))
      .limit(1);

    return {
      planCode: effectiveCode,
      maxCalendars: planRow?.maxCalendars ?? PLAN_DEFAULTS[effectiveCode].maxCalendars,
    };
  }

  private async assertCalendarConnectionQuota(
    userId: string,
    options: { onlyActive: boolean },
  ): Promise<void> {
    const { planCode, maxCalendars } = await this.resolvePlanCalendarLimit(userId);
    const existingRows = await this.db
      .select({ id: calendarConnections.id })
      .from(calendarConnections)
      .where(
        options.onlyActive
          ? and(
              eq(calendarConnections.userId, userId),
              eq(calendarConnections.status, 'active'),
              isNull(calendarConnections.deletedAt),
            )
          : and(
              eq(calendarConnections.userId, userId),
              ne(calendarConnections.status, 'disconnected'),
              isNull(calendarConnections.deletedAt),
            ),
      );

    if (existingRows.length >= maxCalendars) {
      throw new CalendarError(
        'FORBIDDEN',
        403,
        `Calendar connection limit reached (${maxCalendars}) for plan ${planCode}`,
        {
          planCode,
          maxCalendars,
          activeConnections: existingRows.length,
        },
      );
    }
  }

  private requireGoogleConfig(): ResolvedGoogleConfig {
    const clientId = this.env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = this.env.GOOGLE_CLIENT_SECRET?.trim();
    const tokenEncryptionKey = this.env.TOKEN_ENCRYPTION_KEY?.trim();

    if (!clientId || !clientSecret || !tokenEncryptionKey) {
      throw new CalendarError(
        'INTERNAL_ERROR',
        503,
        'Google Calendar integration is not configured',
      );
    }

    return { clientId, clientSecret, tokenEncryptionKey };
  }

  private async getOwnedConnection(
    userId: string,
    connectionId: string,
  ): Promise<ConnectionRow | null> {
    const [row] = await this.db
      .select()
      .from(calendarConnections)
      .where(
        and(
          eq(calendarConnections.id, connectionId),
          eq(calendarConnections.userId, userId),
          isNull(calendarConnections.deletedAt),
        ),
      )
      .limit(1);

    return row ?? null;
  }

  private async resolveActiveAccessToken(
    connection: ConnectionRow,
    config: ResolvedGoogleConfig,
    options: { forceRefresh: boolean },
  ): Promise<{
    accessToken: string;
    refreshToken: string | null;
    refreshed: boolean;
    updatedAt: string;
  }> {
    const accessToken = connection.accessTokenEncrypted
      ? await decryptSecretToken(connection.accessTokenEncrypted, config.tokenEncryptionKey)
      : '';
    const refreshToken = connection.refreshTokenEncrypted
      ? await decryptSecretToken(connection.refreshTokenEncrypted, config.tokenEncryptionKey)
      : null;

    const nowMs = this.now().getTime();
    const expiresAtMs = connection.tokenExpiresAt
      ? Date.parse(connection.tokenExpiresAt)
      : Number.NaN;
    const expiringSoon =
      Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs + TOKEN_REFRESH_BUFFER_MS;

    if (!options.forceRefresh && accessToken.length > 0 && !expiringSoon) {
      return { accessToken, refreshToken, refreshed: false, updatedAt: connection.updatedAt };
    }

    if (!refreshToken) {
      throw new CalendarProviderAuthError(
        'google',
        'missing_refresh_token',
        'Google Calendar refresh token is missing',
      );
    }

    const refreshed = await refreshGoogleAccessToken(
      {
        refreshToken,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        now: this.now,
      },
      this.fetchFn,
    );

    const nextAccessEncrypted = await encryptSecretToken(
      refreshed.accessToken,
      config.tokenEncryptionKey,
    );
    const nextRefreshEncrypted = refreshed.refreshToken
      ? await encryptSecretToken(refreshed.refreshToken, config.tokenEncryptionKey)
      : connection.refreshTokenEncrypted;

    const nextUpdatedAt = nextMonotonicTimestamp(connection.updatedAt, this.now());
    const updateRes = await this.d1
      .prepare(
        `UPDATE calendar_connections
         SET access_token_encrypted = ?,
             refresh_token_encrypted = ?,
             token_expires_at = ?,
             status = 'active',
             updated_at = ?
         WHERE id = ? AND user_id = ? AND updated_at = ? AND deleted_at IS NULL
         RETURNING updated_at`,
      )
      .bind(
        nextAccessEncrypted,
        nextRefreshEncrypted,
        refreshed.expiresAt,
        nextUpdatedAt,
        connection.id,
        connection.userId,
        connection.updatedAt,
      )
      .all<{ updated_at: string }>();

    const updatedRow = updateRes.results[0];
    if (updatedRow) {
      return {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? refreshToken,
        refreshed: true,
        updatedAt: updatedRow.updated_at,
      };
    }

    // 0 rows affected: another concurrent worker already updated or disconnected this row.
    const latest = await this.getOwnedConnection(connection.userId, connection.id);
    if (!latest) {
      throw new CalendarProviderAuthError(
        'google',
        'unauthorized',
        'Google Calendar connection was disconnected',
      );
    }
    if (latest.status === 'active' && latest.accessTokenEncrypted) {
      const latestAccess = await decryptSecretToken(
        latest.accessTokenEncrypted,
        config.tokenEncryptionKey,
      );
      const latestRefresh = latest.refreshTokenEncrypted
        ? await decryptSecretToken(latest.refreshTokenEncrypted, config.tokenEncryptionKey)
        : null;
      return {
        accessToken: latestAccess,
        refreshToken: latestRefresh,
        refreshed: true,
        updatedAt: latest.updatedAt,
      };
    }

    return {
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken ?? refreshToken,
      refreshed: true,
      updatedAt: latest.updatedAt,
    };
  }

  private async markConnectionNeedsReauth(
    userId: string,
    connectionId: string,
    expectedUpdatedAt?: string,
  ): Promise<boolean> {
    if (expectedUpdatedAt === undefined) {
      const nowIso = this.now().toISOString();
      await this.db
        .update(calendarConnections)
        .set({
          status: 'needs_reauth',
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(calendarConnections.id, connectionId),
            eq(calendarConnections.userId, userId),
            isNull(calendarConnections.deletedAt),
          ),
        );
      return true;
    }

    const nextUpdatedAt = nextMonotonicTimestamp(expectedUpdatedAt, this.now());
    const updateRes = await this.d1
      .prepare(
        `UPDATE calendar_connections
         SET status = 'needs_reauth',
             updated_at = ?
         WHERE id = ? AND user_id = ? AND updated_at = ? AND deleted_at IS NULL
         RETURNING id`,
      )
      .bind(nextUpdatedAt, connectionId, userId, expectedUpdatedAt)
      .all<{ id: string }>();

    if (updateRes.results.length > 0) {
      return true;
    }

    // 0 rows affected: re-read to distinguish a concurrent token refresh from a stale error.
    const current = await this.d1
      .prepare(
        `SELECT status, updated_at, deleted_at
         FROM calendar_connections
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
      )
      .bind(connectionId, userId)
      .first<{ status: CalendarConnectionStatus; updated_at: string; deleted_at: string | null }>();

    if (!current || current.deleted_at !== null) {
      return false;
    }
    if (current.updated_at !== expectedUpdatedAt && current.status === 'active') {
      // Another concurrent worker already refreshed the token; preserve active status.
      return false;
    }
    return current.status === 'needs_reauth';
  }

  private async stopWatchBestEffort(
    connection: ConnectionRow,
    channelId: string,
    resourceId: string,
  ): Promise<string> {
    const stopWatchFn = this.googleAdapter.stopWatch;
    if (typeof stopWatchFn !== 'function') {
      return connection.updatedAt;
    }

    let latestUpdatedAt = connection.updatedAt;
    try {
      let accessToken: string | null = null;
      let refreshed = false;
      let refreshToken: string | null = null;
      const canResolveViaOAuth = isGoogleCalendarConfigured(this.env);

      if (canResolveViaOAuth) {
        const config = this.requireGoogleConfig();
        const tokenState = await this.resolveActiveAccessToken(connection, config, {
          forceRefresh: false,
        });
        accessToken = tokenState.accessToken;
        refreshed = tokenState.refreshed;
        refreshToken = tokenState.refreshToken;
        latestUpdatedAt = tokenState.updatedAt;
      } else {
        const encryptionKey = this.env.TOKEN_ENCRYPTION_KEY?.trim();
        if (encryptionKey && connection.accessTokenEncrypted) {
          accessToken = await decryptSecretToken(connection.accessTokenEncrypted, encryptionKey);
        }
      }

      if (!accessToken) {
        return latestUpdatedAt;
      }

      const callStop = (token: string) =>
        stopWatchFn.call(
          this.googleAdapter,
          {
            id: connection.id,
            userId: connection.userId,
            providerId: 'google',
            externalCalendarId: connection.externalCalendarId,
            accessToken: token,
          },
          { channelId, resourceId },
        );

      try {
        await callStop(accessToken);
      } catch (stopErr) {
        if (
          canResolveViaOAuth &&
          stopErr instanceof CalendarProviderAuthError &&
          !refreshed &&
          refreshToken
        ) {
          const config = this.requireGoogleConfig();
          const retryTokenState = await this.resolveActiveAccessToken(
            { ...connection, updatedAt: latestUpdatedAt },
            config,
            { forceRefresh: true },
          );
          latestUpdatedAt = retryTokenState.updatedAt;
          await callStop(retryTokenState.accessToken);
        } else {
          throw stopErr;
        }
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'calendar.google.watch_stop_best_effort_failed',
          userId: connection.userId,
          connectionId: connection.id,
          channelId,
          errorName: error instanceof Error ? error.name : 'Error',
        }),
      );
    }
    return latestUpdatedAt;
  }

  private async flushQueuedLocalEventsForConnection(
    userId: string,
    connection: ConnectionRow,
  ): Promise<{ attempted: number; needsReauth: boolean }> {
    const queuedResult = await this.d1
      .prepare(
        `SELECT
           id, user_id, connection_id, title, description, start_at, end_at,
           all_day, timezone, location, status, sync_status,
           provider_id, external_calendar_id, external_event_id, external_etag,
           recurrence_rule, source_note_id, source_quote, reminder_minutes_before,
           version, sync_seq, created_at, updated_at, deleted_at
         FROM calendar_events
         WHERE user_id = ?
           AND sync_status IN ('pending', 'pending_push', 'failed')
           AND (
             connection_id = ?
             OR (
               connection_id IS NULL
               AND (external_calendar_id IS NULL OR external_calendar_id = ?)
             )
           )
         ORDER BY updated_at ASC, id ASC
         LIMIT 100`,
      )
      .bind(userId, connection.id, connection.externalCalendarId)
      .all<RawQueuedCalendarEventRow>();

    if (queuedResult.results.length === 0) {
      return { attempted: 0, needsReauth: false };
    }

    let attempted = 0;
    const nowIso = this.now().toISOString();
    for (const row of queuedResult.results) {
      const event = mapRawQueuedCalendarEventRow(row);
      const op: 'upsert' | 'delete' =
        row.deleted_at !== null || row.status === 'cancelled' ? 'delete' : 'upsert';

      if (
        op === 'delete' &&
        (!event.externalEventId || event.externalEventId.trim().length === 0)
      ) {
        await this.db
          .update(calendarEvents)
          .set({ syncStatus: 'synced', updatedAt: nowIso })
          .where(and(eq(calendarEvents.id, event.id), eq(calendarEvents.userId, userId)));
        attempted += 1;
        continue;
      }

      attempted += 1;
      const pushRes = await this.pushEventToGoogleConnections(userId, event, op, connection.id);
      if (pushRes.status === 'needs_reauth') {
        return { attempted, needsReauth: true };
      }
    }

    return { attempted, needsReauth: false };
  }

  private buildSoftDeleteEventStatements(
    userId: string,
    eventId: string,
    nowIso: string,
  ): D1PreparedStatement[] {
    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `UPDATE calendar_events
           SET status = 'cancelled',
               sync_status = 'synced',
               deleted_at = COALESCE(deleted_at, ?),
               version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
        )
        .bind(nowIso, userId, nowIso, eventId, userId),
    ];
    this.appendEventFtsDelete(statements, userId, eventId);
    return statements;
  }

  private stagePulledEvent(
    userId: string,
    connection: ConnectionRow,
    extEvent: ExternalCalendarEvent,
    existing: EventRow | null,
    nowIso: string,
  ): {
    outcome: 'created' | 'updated' | 'cancelled' | 'skipped';
    statements?: D1PreparedStatement[];
    updatedRow?: EventRow;
  } {
    // Guard against resurrecting a locally deleted tombstone whose delete push is still queued/failed.
    if (
      existing &&
      existing.deletedAt !== null &&
      isQueuedLocalPushStatus(existing.syncStatus) &&
      extEvent.status !== 'cancelled'
    ) {
      return { outcome: 'skipped' };
    }

    // Loop prevention: skip when external etag matches and cancellation state already matches.
    if (
      existing &&
      extEvent.etag !== null &&
      existing.externalEtag !== null &&
      existing.externalEtag === extEvent.etag
    ) {
      const alreadyCancelled = existing.status === 'cancelled' || existing.deletedAt !== null;
      const incomingCancelled = extEvent.status === 'cancelled';
      if (alreadyCancelled === incomingCancelled) {
        return { outcome: 'skipped' };
      }
    }

    if (extEvent.status === 'cancelled') {
      if (!existing || (existing.status === 'cancelled' && existing.deletedAt !== null)) {
        return { outcome: 'skipped' };
      }

      const statements: D1PreparedStatement[] = [
        this.prepareBumpSyncCursor(userId, nowIso),
        this.d1
          .prepare(
            `UPDATE calendar_events
             SET status = 'cancelled',
                 sync_status = 'synced',
                 connection_id = ?,
                 provider_id = 'google',
                 external_calendar_id = ?,
                 external_event_id = ?,
                 external_etag = ?,
                 deleted_at = COALESCE(deleted_at, ?),
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ?`,
          )
          .bind(
            connection.id,
            extEvent.externalCalendarId,
            extEvent.externalEventId,
            extEvent.etag ?? existing.externalEtag,
            nowIso,
            userId,
            nowIso,
            existing.id,
            userId,
          ),
      ];
      this.appendEventFtsDelete(statements, userId, existing.id);

      return {
        outcome: 'cancelled',
        statements,
        updatedRow: {
          ...existing,
          connectionId: connection.id,
          providerId: 'google',
          externalCalendarId: extEvent.externalCalendarId,
          externalEventId: extEvent.externalEventId,
          externalEtag: extEvent.etag ?? existing.externalEtag,
          status: 'cancelled',
          syncStatus: 'synced',
          deletedAt: existing.deletedAt ?? nowIso,
          version: existing.version + 1,
          updatedAt: nowIso,
        },
      };
    }

    const interval = normalizeSyncedInterval(extEvent);
    if (!interval) {
      return { outcome: 'skipped' };
    }

    const title = clampString(extEvent.title.trim() || '(Untitled event)', 200);
    const description = clampNullableString(extEvent.description, 4_000);
    const location = clampNullableString(extEvent.location, 240);
    const timezone = clampString(extEvent.timezone.trim() || 'UTC', 64);
    const recurrenceRule = clampNullableString(extEvent.recurrenceRule, 255);

    if (existing) {
      const statements: D1PreparedStatement[] = [
        this.prepareBumpSyncCursor(userId, nowIso),
        this.d1
          .prepare(
            `UPDATE calendar_events
             SET connection_id = ?,
                 title = ?,
                 description = ?,
                 start_at = ?,
                 end_at = ?,
                 all_day = ?,
                 timezone = ?,
                 location = ?,
                 status = 'confirmed',
                 sync_status = 'synced',
                 provider_id = 'google',
                 external_calendar_id = ?,
                 external_event_id = ?,
                 external_etag = ?,
                 recurrence_rule = ?,
                 deleted_at = NULL,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ?`,
          )
          .bind(
            connection.id,
            title,
            description,
            interval.startAt,
            interval.endAt,
            extEvent.allDay ? 1 : 0,
            timezone,
            location,
            extEvent.externalCalendarId,
            extEvent.externalEventId,
            extEvent.etag,
            recurrenceRule,
            userId,
            nowIso,
            existing.id,
            userId,
          ),
      ];
      this.appendEventFtsUpsert(
        statements,
        userId,
        existing.id,
        title,
        buildEventFtsBody(description, location, existing.sourceQuote),
      );
      return {
        outcome: 'updated',
        statements,
        updatedRow: {
          ...existing,
          connectionId: connection.id,
          title,
          description,
          startAt: interval.startAt,
          endAt: interval.endAt,
          allDay: extEvent.allDay,
          timezone,
          location,
          status: 'confirmed',
          syncStatus: 'synced',
          providerId: 'google',
          externalCalendarId: extEvent.externalCalendarId,
          externalEventId: extEvent.externalEventId,
          externalEtag: extEvent.etag,
          recurrenceRule,
          deletedAt: null,
          version: existing.version + 1,
          updatedAt: nowIso,
        },
      };
    }

    const eventId = crypto.randomUUID();
    const ftsBody = buildEventFtsBody(description, location, null);
    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      // Concurrent-webhook safe insert: works identically on pre-existing non-unique schemas
      // AND unique-indexed (user_id, provider_id, external_event_id) schemas.
      this.d1
        .prepare(
          `INSERT OR IGNORE INTO calendar_events (
             id, user_id, connection_id, title, description, start_at, end_at,
             all_day, timezone, location, status, sync_status,
             provider_id, external_calendar_id, external_event_id, external_etag,
             recurrence_rule, source_note_id, source_quote, reminder_minutes_before,
             version, sync_seq, created_at, updated_at, deleted_at
           )
           SELECT
             ?, ?, ?, ?, ?, ?, ?,
             ?, ?, ?, 'confirmed', 'synced',
             'google', ?, ?, ?,
             ?, NULL, NULL, NULL,
             1,
             (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
             ?, ?, NULL
           WHERE NOT EXISTS (
             SELECT 1 FROM calendar_events
             WHERE user_id = ?
               AND provider_id = 'google'
               AND external_event_id = ?
           )`,
        )
        .bind(
          eventId,
          userId,
          connection.id,
          title,
          description,
          interval.startAt,
          interval.endAt,
          extEvent.allDay ? 1 : 0,
          timezone,
          location,
          extEvent.externalCalendarId,
          extEvent.externalEventId,
          extEvent.etag,
          recurrenceRule,
          userId,
          nowIso,
          nowIso,
          userId,
          extEvent.externalEventId,
        ),
      this.d1
        .prepare(
          `UPDATE calendar_events
           SET connection_id = ?,
               title = ?,
               description = ?,
               start_at = ?,
               end_at = ?,
               all_day = ?,
               timezone = ?,
               location = ?,
               status = 'confirmed',
               sync_status = 'synced',
               external_calendar_id = ?,
               external_etag = ?,
               recurrence_rule = ?,
               deleted_at = NULL,
               version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?
           WHERE user_id = ?
             AND provider_id = 'google'
             AND external_event_id = ?
             AND id != ?
             AND (external_etag IS NULL OR ? IS NULL OR external_etag != ?)
             AND NOT (
               deleted_at IS NOT NULL
               AND sync_status IN ('pending', 'pending_push', 'failed')
             )`,
        )
        .bind(
          connection.id,
          title,
          description,
          interval.startAt,
          interval.endAt,
          extEvent.allDay ? 1 : 0,
          timezone,
          location,
          extEvent.externalCalendarId,
          extEvent.etag,
          recurrenceRule,
          userId,
          nowIso,
          userId,
          extEvent.externalEventId,
          eventId,
          extEvent.etag,
          extEvent.etag,
        ),
      this.d1
        .prepare(
          `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
           SELECT ?, ?, 'event', ?, ?, ''
           WHERE EXISTS (
             SELECT 1 FROM calendar_events WHERE id = ? AND user_id = ?
           )`,
        )
        .bind(eventId, userId, title, ftsBody, eventId, userId),
    ];
    return {
      outcome: 'created',
      statements,
      updatedRow: {
        id: eventId,
        userId,
        connectionId: connection.id,
        title,
        description,
        startAt: interval.startAt,
        endAt: interval.endAt,
        allDay: extEvent.allDay,
        timezone,
        location,
        status: 'confirmed',
        syncStatus: 'synced',
        providerId: 'google',
        externalCalendarId: extEvent.externalCalendarId,
        externalEventId: extEvent.externalEventId,
        externalEtag: extEvent.etag,
        recurrenceRule,
        sourceNoteId: null,
        sourceQuote: null,
        reminderMinutesBefore: null,
        version: 1,
        syncSeq: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      },
    };
  }

  private async executeStatementGroupsInBatches(
    groups: readonly D1PreparedStatement[][],
  ): Promise<number> {
    let latestSyncSeq = 0;
    let pendingBatch: D1PreparedStatement[] = [];
    let bumpIndices: number[] = [];

    const flush = async (): Promise<void> => {
      if (pendingBatch.length === 0) {
        return;
      }
      const batchResults = await this.d1.batch(pendingBatch);
      for (const idx of bumpIndices) {
        const seqRow = batchResults[idx]?.results[0] as { current_seq?: number } | undefined;
        if (typeof seqRow?.current_seq === 'number' && seqRow.current_seq > latestSyncSeq) {
          latestSyncSeq = seqRow.current_seq;
        }
      }
      pendingBatch = [];
      bumpIndices = [];
    };

    for (const group of groups) {
      if (group.length === 0) {
        continue;
      }
      if (
        pendingBatch.length > 0 &&
        pendingBatch.length + group.length > SYNC_WRITE_BATCH_MAX_STATEMENTS
      ) {
        await flush();
      }
      bumpIndices.push(pendingBatch.length);
      pendingBatch.push(...group);
    }

    await flush();
    return latestSyncSeq;
  }

  private prepareBumpSyncCursor(userId: string, nowIso: string): D1PreparedStatement {
    return this.d1
      .prepare(
        `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
         VALUES (?, 1, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           current_seq = user_sync_cursors.current_seq + 1,
           updated_at = excluded.updated_at
         RETURNING current_seq`,
      )
      .bind(userId, nowIso);
  }

  private appendEventFtsDelete(
    statements: D1PreparedStatement[],
    userId: string,
    eventId: string,
  ): void {
    statements.push(
      this.d1
        .prepare('DELETE FROM search_fts WHERE entity_id = ? AND user_id = ? AND entity_type = ?')
        .bind(eventId, userId, 'event'),
    );
  }

  private appendEventFtsUpsert(
    statements: D1PreparedStatement[],
    userId: string,
    eventId: string,
    title: string,
    body: string,
  ): void {
    this.appendEventFtsDelete(statements, userId, eventId);
    statements.push(
      this.d1
        .prepare(
          `INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
           VALUES (?, ?, 'event', ?, ?, '')`,
        )
        .bind(eventId, userId, title, body),
    );
  }
}

export function createCalendarConnectionsService(
  deps: CalendarConnectionsServiceDeps,
): CalendarConnectionsService {
  return new CalendarConnectionsService(deps);
}
