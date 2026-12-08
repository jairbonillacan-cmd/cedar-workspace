import type { CalendarEventStatus, CalendarProviderId } from '@cedar/domain';

export type CalendarProviderAuthFailureReason =
  | 'invalid_grant'
  | 'unauthorized'
  | 'missing_refresh_token';

/**
 * Thrown when an external calendar provider rejects credentials (`invalid_grant` or HTTP 401),
 * signaling that the connection must transition to `needs_reauth`.
 */
export class CalendarProviderAuthError extends Error {
  readonly providerId: CalendarProviderId;
  readonly reason: CalendarProviderAuthFailureReason;
  readonly httpStatus?: number;

  constructor(
    providerId: CalendarProviderId,
    reason: CalendarProviderAuthFailureReason,
    message: string,
    httpStatus?: number,
  ) {
    super(message);
    this.name = 'CalendarProviderAuthError';
    this.providerId = providerId;
    this.reason = reason;
    this.httpStatus = httpStatus;
  }
}

/**
 * Thrown when an external calendar provider returns a non-auth HTTP or protocol error.
 */
export class CalendarProviderApiError extends Error {
  readonly providerId: CalendarProviderId;
  readonly status: number;
  readonly errorCode?: string;

  constructor(providerId: CalendarProviderId, status: number, message: string, errorCode?: string) {
    super(message);
    this.name = 'CalendarProviderApiError';
    this.providerId = providerId;
    this.status = status;
    this.errorCode = errorCode;
  }
}

export interface CalendarProviderConnection {
  id: string;
  userId: string;
  providerId: CalendarProviderId;
  externalCalendarId: string;
  accessToken: string;
  refreshToken?: string | null;
  tokenExpiresAt?: string | null;
  timezone?: string | null;
}

export interface ExternalCalendar {
  id: string;
  summary: string;
  description: string | null;
  timeZone: string | null;
  primary: boolean;
  accessRole: string | null;
}

export interface ExternalCalendarEvent {
  externalEventId: string;
  externalCalendarId: string;
  etag: string | null;
  status: 'confirmed' | 'tentative' | 'cancelled';
  title: string;
  description: string | null;
  startAt: string | null;
  endAt: string | null;
  allDay: boolean;
  timezone: string;
  location: string | null;
  recurrenceRule: string | null;
  updatedAt: string | null;
  cedarEventId: string | null;
}

export interface ProviderSyncResult {
  events: ExternalCalendarEvent[];
  nextSyncToken: string | null;
  fullResyncPerformed: boolean;
}

export interface InternalCalendarEventInput {
  id: string;
  title: string;
  description: string | null;
  startAt: string;
  endAt: string;
  allDay: boolean;
  timezone: string;
  location: string | null;
  status: CalendarEventStatus;
  recurrenceRule: string | null;
  externalEventId: string | null;
  externalEtag: string | null;
  reminderMinutesBefore?: number | null;
}

export interface ExternalEventRef {
  externalEventId: string;
  externalCalendarId: string;
  etag: string | null;
  updatedAt: string | null;
}

export interface ProviderBusySlot {
  startAt: string;
  endAt: string;
}

export interface RegisterWatchInput {
  channelId: string;
  webhookUrl: string;
  channelToken: string;
  ttlSeconds?: number;
}

export interface WatchChannel {
  channelId: string;
  resourceId: string;
  expiresAt: string;
}

export interface StopWatchInput {
  channelId: string;
  resourceId: string;
}

/**
 * Common adapter contract for external calendar providers (ADR-006).
 * Phase 1 implements Google Calendar; Phase 2 adds Apple Calendar and Outlook behind this interface.
 */
export interface CalendarProvider {
  readonly providerId: CalendarProviderId;
  listCalendars(conn: CalendarProviderConnection): Promise<ExternalCalendar[]>;
  incrementalSync(
    conn: CalendarProviderConnection,
    syncToken?: string | null,
  ): Promise<ProviderSyncResult>;
  upsertEvent(
    conn: CalendarProviderConnection,
    event: InternalCalendarEventInput,
  ): Promise<ExternalEventRef>;
  deleteEvent(conn: CalendarProviderConnection, externalEventId: string): Promise<void>;
  getFreeBusy(
    conn: CalendarProviderConnection,
    startIso: string,
    endIso: string,
  ): Promise<ProviderBusySlot[]>;
  registerWatch?(
    conn: CalendarProviderConnection,
    input: RegisterWatchInput,
  ): Promise<WatchChannel>;
  stopWatch?(conn: CalendarProviderConnection, input: StopWatchInput): Promise<void>;
  revokeToken?(token: string): Promise<void>;
}
