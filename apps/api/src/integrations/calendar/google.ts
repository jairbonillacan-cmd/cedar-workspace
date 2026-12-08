import { z } from 'zod';
import {
  type CalendarProvider,
  CalendarProviderApiError,
  CalendarProviderAuthError,
  type CalendarProviderConnection,
  type ExternalCalendar,
  type ExternalCalendarEvent,
  type ExternalEventRef,
  type InternalCalendarEventInput,
  type ProviderBusySlot,
  type ProviderSyncResult,
  type RegisterWatchInput,
  type StopWatchInput,
  type WatchChannel,
} from './types';

export const GOOGLE_OAUTH_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_OAUTH_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const GOOGLE_OAUTH_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
export const GOOGLE_CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';

export const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
] as const;

export const GOOGLE_RESYNC_PAST_DAYS = 30;
export const GOOGLE_RESYNC_FUTURE_DAYS = 180;
export const GOOGLE_DEFAULT_WATCH_TTL_SECONDS = 7 * 24 * 60 * 60;
export const GOOGLE_FETCH_TIMEOUT_MS = 15_000;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SYNC_PAGES = 25;

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface BuildGoogleCalendarAuthUrlInput {
  clientId: string;
  redirectUri: string;
  state: string;
  loginHint?: string;
}

export interface ExchangeGoogleAuthCodeInput {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  now?: () => Date;
  tokenEndpoint?: string;
}

export interface RefreshGoogleAccessTokenInput {
  refreshToken: string;
  clientId: string;
  clientSecret: string;
  now?: () => Date;
  tokenEndpoint?: string;
}

export interface GoogleOAuthTokenResult {
  accessToken: string;
  refreshToken: string | null;
  expiresInSeconds: number;
  expiresAt: string;
  scope: string | null;
  tokenType: string;
}

export interface GoogleCalendarAdapterOptions {
  fetch?: FetchLike;
  now?: () => Date;
  apiBaseUrl?: string;
  tokenEndpoint?: string;
  revokeEndpoint?: string;
}

export interface GoogleExternalCalendar extends ExternalCalendar {
  backgroundColor: string | null;
}

export interface GoogleProviderSyncResult extends ProviderSyncResult {
  timeMin?: string;
  timeMax?: string;
  truncated?: boolean;
}

export type GoogleCalendarMinAccessRole = 'freeBusyReader' | 'reader' | 'writer' | 'owner';

export interface ListGoogleCalendarsOptions {
  minAccessRole?: GoogleCalendarMinAccessRole;
  apiBaseUrl?: string;
  fetch?: FetchLike;
}

const GoogleOAuthTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
});

const GoogleOAuthErrorResponseSchema = z.object({
  error: z.string().optional(),
  error_description: z.string().optional(),
});

const GoogleApiErrorResponseSchema = z.object({
  error: z
    .union([
      z.string(),
      z.object({
        code: z.number().optional(),
        message: z.string().optional(),
        errors: z
          .array(
            z.object({
              reason: z.string().optional(),
              message: z.string().optional(),
              location: z.string().optional(),
            }),
          )
          .optional(),
      }),
    ])
    .optional(),
  error_description: z.string().optional(),
});

const GoogleCalendarListResponseSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        summary: z.string().optional(),
        description: z.string().optional(),
        timeZone: z.string().optional(),
        primary: z.boolean().optional(),
        accessRole: z.string().optional(),
        backgroundColor: z.string().optional(),
      }),
    )
    .optional(),
});

const GoogleEventDateTimeSchema = z.object({
  date: z.string().optional(),
  dateTime: z.string().optional(),
  timeZone: z.string().optional(),
});

const GoogleEventItemSchema = z.object({
  id: z.string().min(1),
  etag: z.string().optional(),
  status: z.enum(['confirmed', 'tentative', 'cancelled']).optional(),
  summary: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  start: GoogleEventDateTimeSchema.optional(),
  end: GoogleEventDateTimeSchema.optional(),
  recurrence: z.array(z.string()).optional(),
  updated: z.string().optional(),
  extendedProperties: z
    .object({
      private: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
});

const GoogleEventsListResponseSchema = z.object({
  items: z.array(GoogleEventItemSchema).optional(),
  nextPageToken: z.string().optional(),
  nextSyncToken: z.string().optional(),
  timeZone: z.string().optional(),
});

const GoogleFreeBusyResponseSchema = z.object({
  calendars: z
    .record(
      z.string(),
      z.object({
        busy: z
          .array(
            z.object({
              start: z.string(),
              end: z.string(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
});

const GoogleWatchResponseSchema = z.object({
  id: z.string().min(1),
  resourceId: z.string().min(1),
  expiration: z.union([z.string(), z.number()]),
});

function defaultFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

async function fetchWithTimeout(
  fetchFn: FetchLike,
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs: number = GOOGLE_FETCH_TIMEOUT_MS,
): Promise<Response> {
  if (init.signal) {
    return fetchFn(input, init);
  }
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return fetchFn(input, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Google API request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  try {
    return await fetchFn(input, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function extractGoogleErrorInfo(body: unknown): {
  code?: string;
  message: string;
  isAuthError: boolean;
} {
  const parsed = GoogleApiErrorResponseSchema.safeParse(body);
  if (!parsed.success) {
    return { message: 'Google Calendar request failed', isAuthError: false };
  }

  const rawError = parsed.data.error;
  if (typeof rawError === 'string') {
    const isAuth = rawError === 'invalid_grant' || rawError === 'unauthorized_client';
    return {
      code: rawError,
      message: parsed.data.error_description || rawError,
      isAuthError: isAuth,
    };
  }

  if (rawError && typeof rawError === 'object') {
    const firstError = rawError.errors?.[0];
    const firstReason = firstError?.reason;
    const isSyncTokenLocation = firstError?.location?.toLowerCase() === 'synctoken';
    const isAuth =
      rawError.code === 401 ||
      firstReason === 'authError' ||
      firstReason === 'invalidCredentials' ||
      firstReason === 'invalid_grant';
    return {
      code: isSyncTokenLocation ? 'invalidSyncToken' : firstReason,
      message:
        rawError.message || firstError?.message || firstReason || 'Google Calendar API error',
      isAuthError: isAuth,
    };
  }

  return { message: 'Google Calendar request failed', isAuthError: false };
}

function parseDateOnlyToUtcStart(dateOnly: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
    return null;
  }
  const parsed = Date.parse(`${dateOnly}T00:00:00.000Z`);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  return new Date(parsed).toISOString();
}

function addDaysToDateOnly(dateOnly: string, days: number): string {
  const baseMs = Date.parse(`${dateOnly}T00:00:00.000Z`);
  if (!Number.isFinite(baseMs)) {
    return dateOnly;
  }
  return new Date(baseMs + days * DAY_MS).toISOString().slice(0, 10);
}

function normalizeIsoTimestamp(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const parsedMs = Date.parse(value);
  if (!Number.isFinite(parsedMs)) {
    return null;
  }
  return new Date(parsedMs).toISOString();
}

function parseGoogleEventItem(
  item: z.infer<typeof GoogleEventItemSchema>,
  externalCalendarId: string,
  defaultTimeZone: string,
): ExternalCalendarEvent {
  const status = item.status ?? 'confirmed';
  const startDateOnly = item.start?.date;
  const endDateOnly = item.end?.date;
  const allDay = Boolean(startDateOnly && !item.start?.dateTime);

  let startAt: string | null = null;
  let endAt: string | null = null;
  if (allDay && startDateOnly) {
    startAt = parseDateOnlyToUtcStart(startDateOnly);
    const normalizedEndDate = endDateOnly ? parseDateOnlyToUtcStart(endDateOnly) : null;
    if (startAt && normalizedEndDate && Date.parse(normalizedEndDate) > Date.parse(startAt)) {
      endAt = normalizedEndDate;
    } else if (startAt) {
      endAt = new Date(Date.parse(startAt) + DAY_MS).toISOString();
    }
  } else {
    startAt = normalizeIsoTimestamp(item.start?.dateTime);
    endAt = normalizeIsoTimestamp(item.end?.dateTime);
  }

  const timezone = item.start?.timeZone || item.end?.timeZone || defaultTimeZone || 'UTC';
  const recurrenceRule =
    item.recurrence?.find((rule) => rule.startsWith('RRULE:')) ?? item.recurrence?.[0] ?? null;
  const cedarEventId = item.extendedProperties?.private?.cedarEventId?.trim() || null;

  return {
    externalEventId: item.id,
    externalCalendarId,
    etag: item.etag ?? null,
    status,
    title: item.summary?.trim() || (status === 'cancelled' ? '' : '(Untitled event)'),
    description: item.description ?? null,
    startAt,
    endAt,
    allDay,
    timezone,
    location: item.location ?? null,
    recurrenceRule,
    updatedAt: normalizeIsoTimestamp(item.updated),
    cedarEventId,
  };
}

const UTC_MIDNIGHT_ISO_REGEX = /^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?Z$/;
const ISO_DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function isUtcMidnightIso(value: string): boolean {
  return UTC_MIDNIGHT_ISO_REGEX.test(value);
}

function formatDateOnlyInTimeZone(iso: string, timeZone: string): string {
  const parsedMs = Date.parse(iso);
  if (!Number.isFinite(parsedMs)) {
    return iso.slice(0, 10);
  }
  const date = new Date(parsedMs);
  const formatWithTz = (tz: string): string =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);

  const normalizedTz = timeZone.trim() || 'UTC';
  try {
    const formatted = formatWithTz(normalizedTz);
    if (ISO_DATE_ONLY_REGEX.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fall back to UTC if the supplied IANA timezone is invalid.
  }

  const utcFormatted = formatWithTz('UTC');
  return ISO_DATE_ONLY_REGEX.test(utcFormatted) ? utcFormatted : date.toISOString().slice(0, 10);
}

function resolveAllDayGoogleDates(event: InternalCalendarEventInput): {
  startDate: string;
  endDate: string;
} {
  const startUtcDate = event.startAt.slice(0, 10);
  const endUtcDate = event.endAt.slice(0, 10);

  let startDate: string;
  let rawEndDate: string;
  if (
    isUtcMidnightIso(event.startAt) &&
    (isUtcMidnightIso(event.endAt) || endUtcDate === startUtcDate)
  ) {
    startDate = startUtcDate;
    rawEndDate = endUtcDate;
  } else {
    startDate = formatDateOnlyInTimeZone(event.startAt, event.timezone);
    rawEndDate = formatDateOnlyInTimeZone(event.endAt, event.timezone);
  }

  const endDate = rawEndDate > startDate ? rawEndDate : addDaysToDateOnly(startDate, 1);
  return { startDate, endDate };
}

function isInvalidSyncTokenError(error: CalendarProviderApiError): boolean {
  if (error.status === 410) {
    return true;
  }
  if (error.status !== 400) {
    return false;
  }
  const normalizedCode = (error.errorCode ?? '').toLowerCase();
  if (normalizedCode === 'invalidsynctoken' || normalizedCode === 'fullsyncrequired') {
    return true;
  }
  return /sync\s*token|synctoken|full\s*sync|singleevents/i.test(error.message);
}

export function buildGoogleEventBody(event: InternalCalendarEventInput): Record<string, unknown> {
  let start: Record<string, string>;
  let end: Record<string, string>;

  if (event.allDay) {
    const { startDate, endDate } = resolveAllDayGoogleDates(event);
    start = { date: startDate };
    end = { date: endDate };
  } else {
    const tz = event.timezone || 'UTC';
    start = { dateTime: event.startAt, timeZone: tz };
    end = { dateTime: event.endAt, timeZone: tz };
  }

  const body: Record<string, unknown> = {
    summary: event.title,
    start,
    end,
    status: event.status === 'cancelled' ? 'cancelled' : 'confirmed',
    extendedProperties: {
      private: {
        cedarEventId: event.id,
      },
    },
  };

  if (event.description !== null) {
    body.description = event.description;
  }
  if (event.location !== null) {
    body.location = event.location;
  }
  if (event.recurrenceRule !== null && event.recurrenceRule.trim().length > 0) {
    const trimmedRule = event.recurrenceRule.trim();
    body.recurrence = [trimmedRule.startsWith('RRULE:') ? trimmedRule : `RRULE:${trimmedRule}`];
  }

  return body;
}

/**
 * Builds the Google OAuth 2.0 incremental consent URL with calendar-only scopes,
 * offline access, explicit consent prompt, and incremental scope inclusion (ADR-006).
 */
export function buildGoogleCalendarAuthUrl(input: BuildGoogleCalendarAuthUrlInput): string {
  const url = new URL(GOOGLE_OAUTH_AUTH_ENDPOINT);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GOOGLE_CALENDAR_SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', input.state);
  if (input.loginHint) {
    url.searchParams.set('login_hint', input.loginHint);
  }
  return url.toString();
}

/**
 * Exchanges a Google OAuth authorization code for access and refresh tokens.
 */
export async function exchangeGoogleAuthCode(
  input: ExchangeGoogleAuthCodeInput,
  fetchFn: FetchLike = defaultFetch,
): Promise<GoogleOAuthTokenResult> {
  const endpoint = input.tokenEndpoint ?? GOOGLE_OAUTH_TOKEN_ENDPOINT;
  const now = input.now ?? (() => new Date());

  const params = new URLSearchParams({
    code: input.code,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: 'authorization_code',
  });

  const response = await fetchWithTimeout(fetchFn, endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });

  const rawBody = await readJsonSafe(response);
  if (!response.ok) {
    const parsedError = GoogleOAuthErrorResponseSchema.safeParse(rawBody);
    const errorCode = parsedError.success ? parsedError.data.error : undefined;
    const message =
      (parsedError.success && parsedError.data.error_description) ||
      errorCode ||
      `Google OAuth token exchange failed (${response.status})`;

    if (errorCode === 'invalid_grant' || response.status === 401) {
      throw new CalendarProviderAuthError('google', 'invalid_grant', message, response.status);
    }
    throw new CalendarProviderApiError('google', response.status, message, errorCode);
  }

  const parsed = GoogleOAuthTokenResponseSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new CalendarProviderApiError(
      'google',
      response.status,
      'Invalid token response from Google OAuth',
    );
  }

  const expiresInSeconds = Math.floor(parsed.data.expires_in ?? 3600);
  const expiresAt = new Date(now().getTime() + expiresInSeconds * 1000).toISOString();

  return {
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token ?? null,
    expiresInSeconds,
    expiresAt,
    scope: parsed.data.scope ?? null,
    tokenType: parsed.data.token_type ?? 'Bearer',
  };
}

/**
 * Refreshes an expired Google Calendar OAuth access token using the stored refresh token.
 * Throws `CalendarProviderAuthError` on `invalid_grant` or HTTP 401.
 */
export async function refreshGoogleAccessToken(
  input: RefreshGoogleAccessTokenInput,
  fetchFn: FetchLike = defaultFetch,
): Promise<GoogleOAuthTokenResult> {
  const endpoint = input.tokenEndpoint ?? GOOGLE_OAUTH_TOKEN_ENDPOINT;
  const now = input.now ?? (() => new Date());

  const params = new URLSearchParams({
    refresh_token: input.refreshToken,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    grant_type: 'refresh_token',
  });

  const response = await fetchWithTimeout(fetchFn, endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });

  const rawBody = await readJsonSafe(response);
  if (!response.ok) {
    const parsedError = GoogleOAuthErrorResponseSchema.safeParse(rawBody);
    const errorCode = parsedError.success ? parsedError.data.error : undefined;
    const message =
      (parsedError.success && parsedError.data.error_description) ||
      errorCode ||
      `Google OAuth token refresh failed (${response.status})`;

    if (errorCode === 'invalid_grant' || response.status === 401) {
      throw new CalendarProviderAuthError('google', 'invalid_grant', message, response.status);
    }
    throw new CalendarProviderApiError('google', response.status, message, errorCode);
  }

  const parsed = GoogleOAuthTokenResponseSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new CalendarProviderApiError(
      'google',
      response.status,
      'Invalid refresh response from Google OAuth',
    );
  }

  const expiresInSeconds = Math.floor(parsed.data.expires_in ?? 3600);
  const expiresAt = new Date(now().getTime() + expiresInSeconds * 1000).toISOString();

  return {
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token ?? null,
    expiresInSeconds,
    expiresAt,
    scope: parsed.data.scope ?? null,
    tokenType: parsed.data.token_type ?? 'Bearer',
  };
}

/**
 * Google Calendar v3 implementation of `CalendarProvider` (ADR-006).
 */
export class GoogleCalendarAdapter implements CalendarProvider {
  readonly providerId = 'google' as const;

  private readonly fetchFn: FetchLike;
  private readonly now: () => Date;
  private readonly apiBaseUrl: string;
  private readonly revokeEndpoint: string;

  constructor(options: GoogleCalendarAdapterOptions = {}) {
    this.fetchFn = options.fetch ?? defaultFetch;
    this.now = options.now ?? (() => new Date());
    this.apiBaseUrl = (options.apiBaseUrl ?? GOOGLE_CALENDAR_API_BASE).replace(/\/+$/, '');
    this.revokeEndpoint = options.revokeEndpoint ?? GOOGLE_OAUTH_REVOKE_ENDPOINT;
  }

  async listCalendars(
    conn: CalendarProviderConnection,
    options?: { minAccessRole?: GoogleCalendarMinAccessRole },
  ): Promise<GoogleExternalCalendar[]> {
    const url = new URL(`${this.apiBaseUrl}/users/me/calendarList`);
    if (options?.minAccessRole) {
      url.searchParams.set('minAccessRole', options.minAccessRole);
    }

    const response = await fetchWithTimeout(this.fetchFn, url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${conn.accessToken}`,
        Accept: 'application/json',
      },
    });

    await this.assertOk(response);
    const rawBody = await readJsonSafe(response);
    const parsed = GoogleCalendarListResponseSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new CalendarProviderApiError(
        'google',
        response.status,
        'Invalid Google Calendar list response',
      );
    }

    return (parsed.data.items ?? []).map((item) => ({
      id: item.id,
      summary: item.summary?.trim() || item.id,
      description: item.description ?? null,
      timeZone: item.timeZone ?? null,
      primary: Boolean(item.primary),
      accessRole: item.accessRole ?? null,
      backgroundColor: item.backgroundColor ?? null,
    }));
  }

  async incrementalSync(
    conn: CalendarProviderConnection,
    syncToken?: string | null,
  ): Promise<GoogleProviderSyncResult> {
    const calendarId = conn.externalCalendarId || 'primary';
    const trimmedSyncToken = syncToken?.trim() || null;

    if (trimmedSyncToken) {
      try {
        return await this.fetchEventPages(conn, calendarId, {
          mode: 'incremental',
          syncToken: trimmedSyncToken,
        });
      } catch (error) {
        if (error instanceof CalendarProviderApiError && isInvalidSyncTokenError(error)) {
          return this.fetchEventPages(conn, calendarId, { mode: 'bounded_full' });
        }
        throw error;
      }
    }

    return this.fetchEventPages(conn, calendarId, { mode: 'bounded_full' });
  }

  async upsertEvent(
    conn: CalendarProviderConnection,
    event: InternalCalendarEventInput,
  ): Promise<ExternalEventRef> {
    const calendarId = conn.externalCalendarId || 'primary';
    const encodedCalendarId = encodeURIComponent(calendarId);
    const payload = buildGoogleEventBody(event);

    const headers: Record<string, string> = {
      Authorization: `Bearer ${conn.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };

    const isUpdate = Boolean(event.externalEventId && event.externalEventId.trim().length > 0);
    const url = isUpdate
      ? `${this.apiBaseUrl}/calendars/${encodedCalendarId}/events/${encodeURIComponent(event.externalEventId ?? '')}`
      : `${this.apiBaseUrl}/calendars/${encodedCalendarId}/events`;

    if (isUpdate && event.externalEtag && event.externalEtag.trim().length > 0) {
      headers['If-Match'] = event.externalEtag;
    }

    const response = await fetchWithTimeout(this.fetchFn, url, {
      method: isUpdate ? 'PATCH' : 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    await this.assertOk(response);
    const rawBody = await readJsonSafe(response);
    const parsed = GoogleEventItemSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new CalendarProviderApiError(
        'google',
        response.status,
        'Invalid Google Calendar event upsert response',
      );
    }

    return {
      externalEventId: parsed.data.id,
      externalCalendarId: calendarId,
      etag: parsed.data.etag ?? null,
      updatedAt: normalizeIsoTimestamp(parsed.data.updated),
    };
  }

  async deleteEvent(conn: CalendarProviderConnection, externalEventId: string): Promise<void> {
    const calendarId = conn.externalCalendarId || 'primary';
    const url = `${this.apiBaseUrl}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(externalEventId)}`;

    const response = await fetchWithTimeout(this.fetchFn, url, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${conn.accessToken}`,
      },
    });

    // 404/410 means the event is already gone on Google Calendar.
    if (response.status === 404 || response.status === 410) {
      return;
    }

    await this.assertOk(response);
  }

  async getFreeBusy(
    conn: CalendarProviderConnection,
    startIso: string,
    endIso: string,
  ): Promise<ProviderBusySlot[]> {
    const calendarId = conn.externalCalendarId || 'primary';
    const response = await fetchWithTimeout(this.fetchFn, `${this.apiBaseUrl}/freeBusy`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${conn.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        timeMin: startIso,
        timeMax: endIso,
        items: [{ id: calendarId }],
      }),
    });

    await this.assertOk(response);
    const rawBody = await readJsonSafe(response);
    const parsed = GoogleFreeBusyResponseSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new CalendarProviderApiError(
        'google',
        response.status,
        'Invalid Google Calendar freeBusy response',
      );
    }

    const calendarEntry = parsed.data.calendars?.[calendarId];
    const slots: ProviderBusySlot[] = [];
    for (const busy of calendarEntry?.busy ?? []) {
      const startAt = normalizeIsoTimestamp(busy.start);
      const endAt = normalizeIsoTimestamp(busy.end);
      if (startAt && endAt && Date.parse(endAt) > Date.parse(startAt)) {
        slots.push({ startAt, endAt });
      }
    }
    return slots;
  }

  async registerWatch(
    conn: CalendarProviderConnection,
    input: RegisterWatchInput,
  ): Promise<WatchChannel> {
    const calendarId = conn.externalCalendarId || 'primary';
    const url = `${this.apiBaseUrl}/calendars/${encodeURIComponent(calendarId)}/events/watch`;
    const ttlSeconds = input.ttlSeconds ?? GOOGLE_DEFAULT_WATCH_TTL_SECONDS;

    const response = await fetchWithTimeout(this.fetchFn, url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${conn.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        id: input.channelId,
        type: 'web_hook',
        address: input.webhookUrl,
        token: input.channelToken,
        params: {
          ttl: String(ttlSeconds),
        },
      }),
    });

    await this.assertOk(response);
    const rawBody = await readJsonSafe(response);
    const parsed = GoogleWatchResponseSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new CalendarProviderApiError(
        'google',
        response.status,
        'Invalid Google Calendar watch channel response',
      );
    }

    const expirationMs = Number(parsed.data.expiration);
    const expiresAt = Number.isFinite(expirationMs)
      ? new Date(expirationMs).toISOString()
      : new Date(this.now().getTime() + ttlSeconds * 1000).toISOString();

    return {
      channelId: parsed.data.id,
      resourceId: parsed.data.resourceId,
      expiresAt,
    };
  }

  async stopWatch(conn: CalendarProviderConnection, input: StopWatchInput): Promise<void> {
    const response = await fetchWithTimeout(this.fetchFn, `${this.apiBaseUrl}/channels/stop`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${conn.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        id: input.channelId,
        resourceId: input.resourceId,
      }),
    });

    // 404/410 means the watch channel already expired or was stopped on Google's side.
    if (response.status === 404 || response.status === 410) {
      return;
    }

    await this.assertOk(response);
  }

  async revokeToken(token: string): Promise<void> {
    const params = new URLSearchParams({ token });
    const response = await fetchWithTimeout(this.fetchFn, this.revokeEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });

    if (!response.ok) {
      const rawBody = await readJsonSafe(response);
      const info = extractGoogleErrorInfo(rawBody);
      throw new CalendarProviderApiError('google', response.status, info.message, info.code);
    }
  }

  private async fetchEventPages(
    conn: CalendarProviderConnection,
    calendarId: string,
    mode: { mode: 'incremental'; syncToken: string } | { mode: 'bounded_full' },
  ): Promise<GoogleProviderSyncResult> {
    const encodedCalendarId = encodeURIComponent(calendarId);
    const events: ExternalCalendarEvent[] = [];
    let pageToken: string | undefined;
    let nextSyncToken: string | null = null;
    let truncated = false;
    const nowMs = this.now().getTime();
    const timeMin = new Date(nowMs - GOOGLE_RESYNC_PAST_DAYS * DAY_MS).toISOString();
    const timeMax = new Date(nowMs + GOOGLE_RESYNC_FUTURE_DAYS * DAY_MS).toISOString();

    for (let page = 0; page < MAX_SYNC_PAGES; page += 1) {
      const url = new URL(`${this.apiBaseUrl}/calendars/${encodedCalendarId}/events`);
      url.searchParams.set('showDeleted', 'true');
      url.searchParams.set('singleEvents', 'true');
      url.searchParams.set('maxResults', '250');

      if (mode.mode === 'incremental') {
        url.searchParams.set('syncToken', mode.syncToken);
      } else {
        url.searchParams.set('timeMin', timeMin);
        url.searchParams.set('timeMax', timeMax);
      }

      if (pageToken) {
        url.searchParams.set('pageToken', pageToken);
      }

      const response = await fetchWithTimeout(this.fetchFn, url.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${conn.accessToken}`,
          Accept: 'application/json',
        },
      });

      await this.assertOk(response);
      const rawBody = await readJsonSafe(response);
      const parsed = GoogleEventsListResponseSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new CalendarProviderApiError(
          'google',
          response.status,
          'Invalid Google Calendar events sync response',
        );
      }

      const defaultTz = parsed.data.timeZone || conn.timezone || 'UTC';
      for (const item of parsed.data.items ?? []) {
        events.push(parseGoogleEventItem(item, calendarId, defaultTz));
      }

      if (parsed.data.nextSyncToken) {
        nextSyncToken = parsed.data.nextSyncToken;
      }

      if (!parsed.data.nextPageToken) {
        pageToken = undefined;
        break;
      }
      pageToken = parsed.data.nextPageToken;
      if (page === MAX_SYNC_PAGES - 1) {
        truncated = true;
      }
    }

    if (mode.mode === 'bounded_full') {
      return {
        events,
        nextSyncToken,
        fullResyncPerformed: true,
        timeMin,
        timeMax,
        truncated,
      };
    }

    return {
      events,
      nextSyncToken,
      fullResyncPerformed: false,
    };
  }

  private async assertOk(response: Response): Promise<void> {
    if (response.ok) {
      return;
    }

    const rawBody = await readJsonSafe(response);
    const info = extractGoogleErrorInfo(rawBody);

    if (response.status === 401 || info.isAuthError) {
      throw new CalendarProviderAuthError(
        'google',
        info.code === 'invalid_grant' ? 'invalid_grant' : 'unauthorized',
        info.message,
        response.status,
      );
    }

    throw new CalendarProviderApiError('google', response.status, info.message, info.code);
  }
}

/**
 * Lists Google Calendars accessible to the bearer token (defaulting to `minAccessRole=writer`).
 */
export async function listCalendars(
  accessToken: string,
  options: ListGoogleCalendarsOptions = {},
): Promise<GoogleExternalCalendar[]> {
  const adapter = new GoogleCalendarAdapter({
    apiBaseUrl: options.apiBaseUrl,
    fetch: options.fetch,
  });
  return adapter.listCalendars(
    {
      id: 'calendar-list',
      userId: '',
      providerId: 'google',
      externalCalendarId: 'primary',
      accessToken,
    },
    { minAccessRole: options.minAccessRole ?? 'writer' },
  );
}

export function createGoogleCalendarAdapter(
  options?: GoogleCalendarAdapterOptions,
): GoogleCalendarAdapter {
  return new GoogleCalendarAdapter(options);
}
