import type {
  AccountDeleteResult,
  AccountExportBundle,
  CalendarConnectionSummary,
  CalendarEvent,
  CreditSummary,
  InMindItem,
  Note,
  NoteAttachment,
  NotificationItem,
  NotificationPreferences,
  PresignAttachmentResponse,
  PushSubscriptionSummary,
  Subtask,
  SyncPullResponse,
  SyncPushResponse,
} from '@cedar/domain';
import { AI_TIMEOUT_MS, type ResponseSchema, createHttpClient } from './http';
import type {
  AiActivityListResponse,
  AiExtractNoteResponse,
  AiQuickActionResponse,
  ApiTask,
  AuthActionResponse,
  AuthSessionResponse,
  CalendarConnectionCalendarsResponse,
  CalendarConnectionListResponse,
  CalendarEventListResponse,
  CalendarSyncResultResponse,
  CedarApiClient,
  CedarApiClientOptions,
  CreditLedgerResponse,
  DeleteResourceResponse,
  FreeBusyResponse,
  GoogleCalendarConnectResponse,
  HealthCheckResponse,
  InMindListResponse,
  InMindScheduleTodayResponse,
  MarkAllReadResponse,
  NoteListResponse,
  NotificationListResponse,
  PushSubscriptionListResponse,
  SearchQueryResponse,
  SignOutResponse,
  SocialSignInResponse,
  TaskListResponse,
  VapidPublicKeyResponse,
} from './types';

export interface CedarApiClientSchemas {
  readonly healthCheck: ResponseSchema<HealthCheckResponse>;
  readonly authSession: ResponseSchema<AuthSessionResponse>;
  readonly authAction: ResponseSchema<AuthActionResponse>;
  readonly signOut: ResponseSchema<SignOutResponse>;
  readonly socialSignIn: ResponseSchema<SocialSignInResponse>;
  readonly creditSummary: ResponseSchema<CreditSummary>;
  readonly creditLedger: ResponseSchema<CreditLedgerResponse>;
  readonly noteList: ResponseSchema<NoteListResponse>;
  readonly note: ResponseSchema<Note>;
  readonly deleteResource: ResponseSchema<DeleteResourceResponse>;
  readonly presignAttachment: ResponseSchema<PresignAttachmentResponse>;
  readonly noteAttachment: ResponseSchema<NoteAttachment>;
  readonly syncPush: ResponseSchema<SyncPushResponse>;
  readonly syncPull: ResponseSchema<SyncPullResponse>;
  readonly aiExtractNote: ResponseSchema<AiExtractNoteResponse>;
  readonly aiQuickAction: ResponseSchema<AiQuickActionResponse>;
  readonly aiActivityList: ResponseSchema<AiActivityListResponse>;
  readonly taskList: ResponseSchema<TaskListResponse>;
  readonly apiTask: ResponseSchema<ApiTask>;
  readonly subtask: ResponseSchema<Subtask>;
  readonly calendarEventList: ResponseSchema<CalendarEventListResponse>;
  readonly calendarEvent: ResponseSchema<CalendarEvent>;
  readonly freeBusy: ResponseSchema<FreeBusyResponse>;
  readonly calendarConnectionList: ResponseSchema<CalendarConnectionListResponse>;
  readonly calendarConnectionCalendars: ResponseSchema<CalendarConnectionCalendarsResponse>;
  readonly calendarConnectionSummary: ResponseSchema<CalendarConnectionSummary>;
  readonly googleCalendarConnect: ResponseSchema<GoogleCalendarConnectResponse>;
  readonly calendarSyncResult: ResponseSchema<CalendarSyncResultResponse>;
  readonly inMindList: ResponseSchema<InMindListResponse>;
  readonly inMindItem: ResponseSchema<InMindItem>;
  readonly inMindScheduleToday: ResponseSchema<InMindScheduleTodayResponse>;
  readonly notificationList: ResponseSchema<NotificationListResponse>;
  readonly notificationItem: ResponseSchema<NotificationItem>;
  readonly markAllRead: ResponseSchema<MarkAllReadResponse>;
  readonly vapidPublicKey: ResponseSchema<VapidPublicKeyResponse>;
  readonly pushSubscriptionList: ResponseSchema<PushSubscriptionListResponse>;
  readonly pushSubscriptionSummary: ResponseSchema<PushSubscriptionSummary>;
  readonly notificationPreferences: ResponseSchema<NotificationPreferences>;
  readonly accountExportBundle: ResponseSchema<AccountExportBundle>;
  readonly accountDeleteResult: ResponseSchema<AccountDeleteResult>;
  readonly searchQuery: ResponseSchema<SearchQueryResponse>;
}

function buildTurnstileHeaders(turnstileToken?: string): Record<string, string> | undefined {
  if (turnstileToken === undefined || turnstileToken.trim().length === 0) {
    return undefined;
  }
  return {
    'x-turnstile-token': turnstileToken,
  };
}

function normalizeNoteListResponse(raw: unknown): NoteListResponse {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { items: [] };
  }
  const data = raw as {
    items?: Note[];
    notes?: Note[];
    nextCursor?: string | null;
    hasMore?: boolean;
  };
  const normalized: NoteListResponse = {
    items: Array.isArray(data.items) ? data.items : Array.isArray(data.notes) ? data.notes : [],
  };
  if (data.nextCursor !== undefined) {
    normalized.nextCursor = data.nextCursor;
  }
  if (data.hasMore !== undefined) {
    normalized.hasMore = data.hasMore;
  }
  return normalized;
}

export function createCedarApiClientCore(
  options: CedarApiClientOptions,
  schemas?: CedarApiClientSchemas,
): CedarApiClient {
  const http = createHttpClient(options);

  return {
    baseUrl: http.baseUrl,
    http,

    health: {
      check(callOptions) {
        return http.request<HealthCheckResponse>({
          method: 'GET',
          path: '/health',
          schema: schemas?.healthCheck,
          ...callOptions,
        });
      },
    },

    auth: {
      getSession(callOptions) {
        return http.request<AuthSessionResponse>({
          method: 'GET',
          path: '/api/auth/get-session',
          schema: schemas?.authSession,
          ...callOptions,
        });
      },

      signInEmail(input, callOptions) {
        return http.request<AuthActionResponse>({
          method: 'POST',
          path: '/api/auth/sign-in/email',
          body: input,
          headers: buildTurnstileHeaders(input.turnstileToken),
          schema: schemas?.authAction,
          ...callOptions,
        });
      },

      signUpEmail(input, callOptions) {
        return http.request<AuthActionResponse>({
          method: 'POST',
          path: '/api/auth/sign-up/email',
          body: input,
          headers: buildTurnstileHeaders(input.turnstileToken),
          schema: schemas?.authAction,
          ...callOptions,
        });
      },

      signOut(callOptions) {
        return http.request<SignOutResponse>({
          method: 'POST',
          path: '/api/auth/sign-out',
          body: {},
          schema: schemas?.signOut,
          emptyResponseValue: { success: true },
          ...callOptions,
        });
      },

      getGoogleSignInUrl(callbackURL, callOptions) {
        return http.request<SocialSignInResponse>({
          method: 'POST',
          path: '/api/auth/sign-in/social',
          body: {
            provider: 'google',
            callbackURL,
          },
          schema: schemas?.socialSignIn,
          ...callOptions,
        });
      },
    },

    credits: {
      getSummary(callOptions) {
        return http.request<CreditSummary>({
          method: 'GET',
          path: '/v1/credits/summary',
          schema: schemas?.creditSummary,
          ...callOptions,
        });
      },

      getLedger(params, callOptions) {
        return http.request<CreditLedgerResponse>({
          method: 'GET',
          path: '/v1/credits/ledger',
          query: params
            ? {
                limit: params.limit,
                cursor: params.cursor,
              }
            : undefined,
          schema: schemas?.creditLedger,
          ...callOptions,
        });
      },
    },

    notes: {
      async list(params, callOptions) {
        const query = params
          ? {
              includeArchived: params.includeArchived,
              limit: params.limit,
              cursor: params.cursor,
            }
          : undefined;
        if (schemas?.noteList !== undefined) {
          return http.request<NoteListResponse>({
            method: 'GET',
            path: '/v1/notes',
            query,
            schema: schemas.noteList,
            ...callOptions,
          });
        }
        const raw = await http.request<unknown>({
          method: 'GET',
          path: '/v1/notes',
          query,
          ...callOptions,
        });
        return normalizeNoteListResponse(raw);
      },

      get(noteId, callOptions) {
        return http.request<Note>({
          method: 'GET',
          path: `/v1/notes/${encodeURIComponent(noteId)}`,
          schema: schemas?.note,
          ...callOptions,
        });
      },

      create(input, callOptions) {
        return http.request<Note>({
          method: 'POST',
          path: '/v1/notes',
          body: input,
          schema: schemas?.note,
          ...callOptions,
        });
      },

      update(noteId, input, callOptions) {
        return http.request<Note>({
          method: 'PATCH',
          path: `/v1/notes/${encodeURIComponent(noteId)}`,
          body: input,
          schema: schemas?.note,
          ...callOptions,
        });
      },

      remove(noteId, callOptions) {
        return http.request<DeleteResourceResponse>({
          method: 'DELETE',
          path: `/v1/notes/${encodeURIComponent(noteId)}`,
          schema: schemas?.deleteResource,
          emptyResponseValue: { id: noteId, deleted: true },
          ...callOptions,
        });
      },
    },

    attachments: {
      presign(input, callOptions) {
        return http.request<PresignAttachmentResponse>({
          method: 'POST',
          path: '/v1/attachments/presign',
          body: input,
          schema: schemas?.presignAttachment,
          ...callOptions,
        });
      },

      uploadToPresignedUrl(uploadUrl, body, headers, uploadOptions) {
        return http.upload(uploadUrl, body, headers, uploadOptions);
      },

      confirm(attachmentId, input, callOptions) {
        return http.request<NoteAttachment>({
          method: 'POST',
          path: `/v1/attachments/${encodeURIComponent(attachmentId)}/confirm`,
          body: input,
          schema: schemas?.noteAttachment,
          ...callOptions,
        });
      },

      getContentUrl(attachmentId) {
        return `${http.baseUrl}/v1/attachments/${encodeURIComponent(attachmentId)}/content`;
      },

      remove(attachmentId, callOptions) {
        return http.request<DeleteResourceResponse>({
          method: 'DELETE',
          path: `/v1/attachments/${encodeURIComponent(attachmentId)}`,
          schema: schemas?.deleteResource,
          emptyResponseValue: { id: attachmentId, deleted: true },
          ...callOptions,
        });
      },
    },

    sync: {
      push(input, callOptions) {
        return http.request<SyncPushResponse>({
          method: 'POST',
          path: '/v1/sync/push',
          body: input,
          schema: schemas?.syncPush,
          ...callOptions,
        });
      },

      pull(params, callOptions) {
        return http.request<SyncPullResponse>({
          method: 'GET',
          path: '/v1/sync/pull',
          query: params
            ? {
                cursor: params.cursor,
                limit: params.limit,
              }
            : undefined,
          schema: schemas?.syncPull,
          ...callOptions,
        });
      },
    },

    ai: {
      extractNote(input, callOptions) {
        return http.request<AiExtractNoteResponse>({
          method: 'POST',
          path: '/v1/ai/extract',
          body: input,
          schema: schemas?.aiExtractNote,
          ...callOptions,
          timeoutMs: callOptions?.timeoutMs ?? AI_TIMEOUT_MS,
        });
      },

      runQuickAction(input, callOptions) {
        return http.request<AiQuickActionResponse>({
          method: 'POST',
          path: '/v1/ai/quick-action',
          body: input,
          schema: schemas?.aiQuickAction,
          ...callOptions,
          timeoutMs: callOptions?.timeoutMs ?? AI_TIMEOUT_MS,
        });
      },

      listActivity(params, callOptions) {
        return http.request<AiActivityListResponse>({
          method: 'GET',
          path: '/v1/ai/activity',
          query: params
            ? {
                noteId: params.noteId,
                limit: params.limit,
              }
            : undefined,
          schema: schemas?.aiActivityList,
          ...callOptions,
        });
      },
    },

    tasks: {
      list(params, callOptions) {
        return http.request<TaskListResponse>({
          method: 'GET',
          path: '/v1/tasks',
          query: params
            ? {
                status: params.status,
                includeArchived: params.includeArchived,
                noteId: params.noteId,
                limit: params.limit,
              }
            : undefined,
          schema: schemas?.taskList,
          ...callOptions,
        });
      },

      create(input, callOptions) {
        return http.request<ApiTask>({
          method: 'POST',
          path: '/v1/tasks',
          body: input,
          schema: schemas?.apiTask,
          ...callOptions,
        });
      },

      update(taskId, patch, callOptions) {
        return http.request<ApiTask>({
          method: 'PATCH',
          path: `/v1/tasks/${encodeURIComponent(taskId)}`,
          body: patch,
          schema: schemas?.apiTask,
          ...callOptions,
        });
      },

      delete(taskId, callOptions) {
        return http.request<DeleteResourceResponse>({
          method: 'DELETE',
          path: `/v1/tasks/${encodeURIComponent(taskId)}`,
          schema: schemas?.deleteResource,
          emptyResponseValue: { id: taskId, deleted: true },
          ...callOptions,
        });
      },

      addSubtask(taskId, title, callOptions) {
        const body = typeof title === 'string' ? { title } : title;
        return http.request<Subtask>({
          method: 'POST',
          path: `/v1/tasks/${encodeURIComponent(taskId)}/subtasks`,
          body,
          schema: schemas?.subtask,
          ...callOptions,
        });
      },

      updateSubtask(taskId, subtaskId, patch, callOptions) {
        return http.request<Subtask>({
          method: 'PATCH',
          path: `/v1/tasks/${encodeURIComponent(taskId)}/subtasks/${encodeURIComponent(subtaskId)}`,
          body: patch,
          schema: schemas?.subtask,
          ...callOptions,
        });
      },
    },

    calendar: {
      listEvents(params, callOptions) {
        return http.request<CalendarEventListResponse>({
          method: 'GET',
          path: '/v1/calendar/events',
          query: params
            ? {
                from: params.from,
                to: params.to,
              }
            : undefined,
          schema: schemas?.calendarEventList,
          ...callOptions,
        });
      },

      createEvent(input, callOptions) {
        return http.request<CalendarEvent>({
          method: 'POST',
          path: '/v1/calendar/events',
          body: input,
          schema: schemas?.calendarEvent,
          ...callOptions,
        });
      },

      updateEvent(eventId, patch, callOptions) {
        return http.request<CalendarEvent>({
          method: 'PATCH',
          path: `/v1/calendar/events/${encodeURIComponent(eventId)}`,
          body: patch,
          schema: schemas?.calendarEvent,
          ...callOptions,
        });
      },

      deleteEvent(eventId, callOptions) {
        return http.request<DeleteResourceResponse>({
          method: 'DELETE',
          path: `/v1/calendar/events/${encodeURIComponent(eventId)}`,
          schema: schemas?.deleteResource,
          emptyResponseValue: { id: eventId, deleted: true },
          ...callOptions,
        });
      },

      getFreeBusy(params, callOptions) {
        return http.request<FreeBusyResponse>({
          method: 'GET',
          path: '/v1/calendar/free-busy',
          query: {
            from: params.from,
            to: params.to,
          },
          schema: schemas?.freeBusy,
          ...callOptions,
        });
      },

      listConnections(callOptions) {
        return http.request<CalendarConnectionListResponse>({
          method: 'GET',
          path: '/v1/calendar/connections',
          schema: schemas?.calendarConnectionList,
          ...callOptions,
        });
      },

      listCalendars(connectionId, callOptions) {
        return http.request<CalendarConnectionCalendarsResponse>({
          method: 'GET',
          path: `/v1/calendar/connections/${encodeURIComponent(connectionId)}/calendars`,
          schema: schemas?.calendarConnectionCalendars,
          ...callOptions,
        });
      },

      updateConnection(connectionId, input, callOptions) {
        return http.request<CalendarConnectionSummary>({
          method: 'PATCH',
          path: `/v1/calendar/connections/${encodeURIComponent(connectionId)}`,
          body: input,
          schema: schemas?.calendarConnectionSummary,
          ...callOptions,
        });
      },

      startGoogleConnect(input, callOptions) {
        return http.request<GoogleCalendarConnectResponse>({
          method: 'POST',
          path: '/v1/calendar/connections/google/connect',
          body: input ?? {},
          schema: schemas?.googleCalendarConnect,
          ...callOptions,
        });
      },

      syncConnection(connectionId, callOptions) {
        return http.request<CalendarSyncResultResponse>({
          method: 'POST',
          path: `/v1/calendar/connections/${encodeURIComponent(connectionId)}/sync`,
          body: {},
          schema: schemas?.calendarSyncResult,
          ...callOptions,
        });
      },

      disconnectConnection(connectionId, callOptions) {
        return http.request<DeleteResourceResponse>({
          method: 'DELETE',
          path: `/v1/calendar/connections/${encodeURIComponent(connectionId)}`,
          schema: schemas?.deleteResource,
          emptyResponseValue: { id: connectionId, deleted: true },
          ...callOptions,
        });
      },
    },

    inMind: {
      list(params, callOptions) {
        return http.request<InMindListResponse>({
          method: 'GET',
          path: '/v1/in-mind',
          query: params
            ? {
                status: params.status,
                limit: params.limit,
              }
            : undefined,
          schema: schemas?.inMindList,
          ...callOptions,
        });
      },

      create(input, callOptions) {
        return http.request<InMindItem>({
          method: 'POST',
          path: '/v1/in-mind',
          body: input,
          schema: schemas?.inMindItem,
          ...callOptions,
        });
      },

      update(itemId, patch, callOptions) {
        return http.request<InMindItem>({
          method: 'PATCH',
          path: `/v1/in-mind/${encodeURIComponent(itemId)}`,
          body: patch,
          schema: schemas?.inMindItem,
          ...callOptions,
        });
      },

      scheduleToday(itemId, input, callOptions) {
        return http.request<InMindScheduleTodayResponse>({
          method: 'POST',
          path: `/v1/in-mind/${encodeURIComponent(itemId)}/schedule-today`,
          body: input ?? {},
          schema: schemas?.inMindScheduleToday,
          ...callOptions,
        });
      },

      snooze(itemId, input, callOptions) {
        return http.request<InMindItem>({
          method: 'POST',
          path: `/v1/in-mind/${encodeURIComponent(itemId)}/snooze`,
          body: input ?? {},
          schema: schemas?.inMindItem,
          ...callOptions,
        });
      },

      complete(itemId, callOptions) {
        return http.request<InMindItem>({
          method: 'POST',
          path: `/v1/in-mind/${encodeURIComponent(itemId)}/complete`,
          body: {},
          schema: schemas?.inMindItem,
          ...callOptions,
        });
      },

      delete(itemId, callOptions) {
        return http.request<DeleteResourceResponse>({
          method: 'DELETE',
          path: `/v1/in-mind/${encodeURIComponent(itemId)}`,
          schema: schemas?.deleteResource,
          emptyResponseValue: { id: itemId, deleted: true },
          ...callOptions,
        });
      },
    },

    notifications: {
      list(params, callOptions) {
        return http.request<NotificationListResponse>({
          method: 'GET',
          path: '/v1/notifications',
          query: params
            ? {
                unreadOnly: params.unreadOnly,
                limit: params.limit,
              }
            : undefined,
          schema: schemas?.notificationList,
          ...callOptions,
        });
      },

      markRead(notificationId, callOptions) {
        return http.request<NotificationItem>({
          method: 'POST',
          path: `/v1/notifications/${encodeURIComponent(notificationId)}/read`,
          body: {},
          schema: schemas?.notificationItem,
          ...callOptions,
        });
      },

      dismiss(notificationId, callOptions) {
        return http.request<NotificationItem>({
          method: 'POST',
          path: `/v1/notifications/${encodeURIComponent(notificationId)}/dismiss`,
          body: {},
          schema: schemas?.notificationItem,
          ...callOptions,
        });
      },

      markAllRead(callOptions) {
        return http.request<MarkAllReadResponse>({
          method: 'POST',
          path: '/v1/notifications/read-all',
          body: {},
          schema: schemas?.markAllRead,
          ...callOptions,
        });
      },

      getVapidPublicKey(callOptions) {
        return http.request<VapidPublicKeyResponse>({
          method: 'GET',
          path: '/v1/notifications/vapid-public-key',
          schema: schemas?.vapidPublicKey,
          ...callOptions,
        });
      },

      listPushSubscriptions(callOptions) {
        return http.request<PushSubscriptionListResponse>({
          method: 'GET',
          path: '/v1/notifications/push-subscriptions',
          schema: schemas?.pushSubscriptionList,
          ...callOptions,
        });
      },

      registerPushSubscription(input, callOptions) {
        return http.request<PushSubscriptionSummary>({
          method: 'POST',
          path: '/v1/notifications/push-subscriptions',
          body: input,
          schema: schemas?.pushSubscriptionSummary,
          ...callOptions,
        });
      },

      deletePushSubscription(subscriptionId, callOptions) {
        return http.request<DeleteResourceResponse>({
          method: 'DELETE',
          path: `/v1/notifications/push-subscriptions/${encodeURIComponent(subscriptionId)}`,
          schema: schemas?.deleteResource,
          emptyResponseValue: { id: subscriptionId, deleted: true },
          ...callOptions,
        });
      },

      getPreferences(callOptions) {
        return http.request<NotificationPreferences>({
          method: 'GET',
          path: '/v1/notifications/preferences',
          schema: schemas?.notificationPreferences,
          ...callOptions,
        });
      },

      updatePreferences(patch, callOptions) {
        return http.request<NotificationPreferences>({
          method: 'PATCH',
          path: '/v1/notifications/preferences',
          body: patch,
          schema: schemas?.notificationPreferences,
          ...callOptions,
        });
      },
    },

    account: {
      exportData(callOptions) {
        return http.request<AccountExportBundle>({
          method: 'GET',
          path: '/v1/account/export',
          schema: schemas?.accountExportBundle,
          ...callOptions,
        });
      },

      deleteAccount(input, callOptions) {
        return http.request<AccountDeleteResult>({
          method: 'DELETE',
          path: '/v1/account',
          body: input,
          schema: schemas?.accountDeleteResult,
          ...callOptions,
        });
      },
    },

    search: {
      query(q, limit, callOptions) {
        return http.request<SearchQueryResponse>({
          method: 'GET',
          path: '/v1/search',
          query: {
            q,
            limit,
          },
          schema: schemas?.searchQuery,
          ...callOptions,
        });
      },
    },
  };
}
