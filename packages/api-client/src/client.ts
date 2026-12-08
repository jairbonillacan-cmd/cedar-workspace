import {
  AccountDeleteResultSchema,
  AccountExportBundleSchema,
  AiActivityEntrySchema,
  AiExtractionOutputSchema,
  CalendarConnectionSummarySchema,
  CalendarEventSchema,
  CreditActionTypeSchema,
  CreditLedgerEntrySchema,
  CreditSummarySchema,
  FreeBusySlotSchema,
  IdSchema,
  InMindItemSchema,
  IsoDateTimeSchema,
  NoteAttachmentSchema,
  NoteSchema,
  NotificationItemSchema,
  NotificationPreferencesSchema,
  PresignAttachmentResponseSchema,
  ProposedTaskSchema,
  PushSubscriptionSummarySchema,
  SubtaskSchema,
  SyncPullResponseSchema,
  SyncPushResponseSchema,
  TaskSchema,
} from '@cedar/domain';
import type {
  AccountDeleteResult,
  AccountExportBundle,
  CalendarConnectionSummary,
  CalendarEvent,
  CalendarEventStatus,
  ConfirmAttachmentInput,
  CreateInMindInput,
  CreateNoteInput,
  CreateTaskInput,
  CreditSummary,
  InMindItem,
  InMindStatus,
  Locale,
  Note,
  NoteAttachment,
  NotificationItem,
  NotificationPreferences,
  PresignAttachmentInput,
  PresignAttachmentResponse,
  PushSubscriptionInput,
  PushSubscriptionSummary,
  SnoozeInMindInput,
  Subtask,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  TaskStatus,
  UpdateInMindInput,
  UpdateNoteInput,
  UpdateNotificationPreferencesInput,
  UpdateTaskInput,
} from '@cedar/domain';
import { z } from 'zod';
import { AI_TIMEOUT_MS, createHttpClient } from './http';
import type { HttpClient, HttpClientOptions, RequestOptions, UploadRequestOptions } from './http';

export type CedarApiClientOptions = HttpClientOptions;

export type CallOptions = Pick<RequestOptions, 'timeoutMs' | 'signal' | 'skipUnauthorizedHook'>;

export const HealthCheckResponseSchema = z
  .object({
    status: z.string().min(1).optional(),
    ok: z.boolean().optional(),
    service: z.string().min(1).optional(),
    environment: z.string().min(1).optional(),
    timestamp: z.string().min(1).optional(),
  })
  .passthrough()
  .refine((data) => data.status !== undefined || data.ok !== undefined, {
    message: 'Health check response must include status or ok',
  });
export type HealthCheckResponse = z.infer<typeof HealthCheckResponseSchema>;

export const AuthUserSchema = z
  .object({
    id: IdSchema,
    email: z.string().email(),
    name: z.string(),
    emailVerified: z.boolean().optional(),
    image: z.string().nullable().optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
  })
  .passthrough();
export type AuthUser = z.infer<typeof AuthUserSchema>;

export const AuthSessionRecordSchema = z
  .object({
    id: IdSchema,
    userId: IdSchema,
    expiresAt: z.string(),
    token: z.string().optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
    ipAddress: z.string().nullable().optional(),
    userAgent: z.string().nullable().optional(),
  })
  .passthrough();
export type AuthSessionRecord = z.infer<typeof AuthSessionRecordSchema>;

export const AuthSessionResponseSchema = z
  .object({
    session: AuthSessionRecordSchema,
    user: AuthUserSchema,
  })
  .nullable();
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;

export const AuthActionResponseSchema = z
  .object({
    user: AuthUserSchema,
    token: z.string().nullable().optional(),
    redirect: z.boolean().optional(),
    url: z.string().optional(),
    session: AuthSessionRecordSchema.optional(),
  })
  .passthrough();
export type AuthActionResponse = z.infer<typeof AuthActionResponseSchema>;

export const SignOutResponseSchema = z
  .object({
    success: z.boolean(),
  })
  .passthrough();
export type SignOutResponse = z.infer<typeof SignOutResponseSchema>;

export const SocialSignInResponseSchema = z
  .object({
    url: z.string().url(),
    redirect: z.boolean().optional(),
  })
  .passthrough();
export type SocialSignInResponse = z.infer<typeof SocialSignInResponseSchema>;

export const CreditLedgerResponseSchema = z.object({
  items: z.array(CreditLedgerEntrySchema),
  nextCursor: z.string().nullable().optional(),
  hasMore: z.boolean().optional(),
});
export type CreditLedgerResponse = z.infer<typeof CreditLedgerResponseSchema>;

export const NoteListResponseSchema = z
  .object({
    items: z.array(NoteSchema).optional(),
    notes: z.array(NoteSchema).optional(),
    nextCursor: z.string().nullable().optional(),
    hasMore: z.boolean().optional(),
  })
  .refine((data) => data.items !== undefined || data.notes !== undefined, {
    message: 'Note list response must include items or notes',
  })
  .transform((data) => {
    const normalized: {
      items: Note[];
      nextCursor?: string | null;
      hasMore?: boolean;
    } = {
      items: data.items ?? data.notes ?? [],
    };
    if (data.nextCursor !== undefined) {
      normalized.nextCursor = data.nextCursor;
    }
    if (data.hasMore !== undefined) {
      normalized.hasMore = data.hasMore;
    }
    return normalized;
  });
export type NoteListResponse = z.infer<typeof NoteListResponseSchema>;

export const DeleteResourceResponseSchema = z
  .object({
    id: IdSchema.optional(),
    deleted: z.boolean().optional(),
    deletedAt: IsoDateTimeSchema.optional(),
    syncSeq: z.number().int().nonnegative().optional(),
  })
  .passthrough();
export type DeleteResourceResponse = z.infer<typeof DeleteResourceResponseSchema>;

export const AiQuickActionTypeSchema = z.enum([
  'make_task',
  'extract_subtasks',
  'summarize',
  'clarify',
]);
export type AiQuickActionType = z.infer<typeof AiQuickActionTypeSchema>;

export const AiExtractNoteResponseSchema = z
  .object({
    extraction: AiActivityEntrySchema,
    output: AiExtractionOutputSchema,
    creditsRemaining: z.number().int().nonnegative(),
    actionType: CreditActionTypeSchema,
  })
  .passthrough();
export type AiExtractNoteResponse = z.infer<typeof AiExtractNoteResponseSchema>;

export const AiQuickActionOutputSchema = z
  .object({
    action: AiQuickActionTypeSchema,
    summary: z.string().nullable(),
    clarifiedText: z.string().nullable(),
    task: ProposedTaskSchema.nullable(),
    subtasks: z.array(z.string()),
  })
  .passthrough();
export type AiQuickActionOutput = z.infer<typeof AiQuickActionOutputSchema>;

export const AiQuickActionResponseSchema = z
  .object({
    action: AiQuickActionTypeSchema,
    output: AiQuickActionOutputSchema,
    modelId: z.string().min(1),
    creditsCharged: z.number().int().nonnegative(),
    creditsRemaining: z.number().int().nonnegative(),
    extraction: AiActivityEntrySchema.nullable(),
  })
  .passthrough();
export type AiQuickActionResponse = z.infer<typeof AiQuickActionResponseSchema>;

export const AiActivityListResponseSchema = z
  .object({
    items: z.array(AiActivityEntrySchema),
    nextCursor: z.string().nullable().optional(),
    hasMore: z.boolean().optional(),
  })
  .passthrough();
export type AiActivityListResponse = z.infer<typeof AiActivityListResponseSchema>;

export const ApiTaskSchema = TaskSchema.extend({
  archived: z.boolean().optional(),
});
export type ApiTask = z.infer<typeof ApiTaskSchema>;

export const TaskListResponseSchema = z
  .object({
    tasks: z.array(ApiTaskSchema),
    nextCursor: z.string().nullable().optional(),
    hasMore: z.boolean().optional(),
  })
  .passthrough();
export type TaskListResponse = z.infer<typeof TaskListResponseSchema>;

export const CalendarEventListResponseSchema = z
  .object({
    events: z.array(CalendarEventSchema),
    nextCursor: z.string().nullable().optional(),
    hasMore: z.boolean().optional(),
  })
  .passthrough();
export type CalendarEventListResponse = z.infer<typeof CalendarEventListResponseSchema>;

export const FreeBusyResponseSchema = z
  .object({
    from: IsoDateTimeSchema,
    to: IsoDateTimeSchema,
    slots: z.array(FreeBusySlotSchema),
  })
  .passthrough();
export type FreeBusyResponse = z.infer<typeof FreeBusyResponseSchema>;

export const SearchEntityTypeSchema = z.enum(['note', 'task', 'event']);
export type SearchEntityType = z.infer<typeof SearchEntityTypeSchema>;

export const SearchResultItemSchema = z
  .object({
    entityId: IdSchema,
    entityType: SearchEntityTypeSchema,
    title: z.string(),
    snippet: z.string(),
    updatedAt: IsoDateTimeSchema,
  })
  .passthrough();
export type SearchResultItem = z.infer<typeof SearchResultItemSchema>;

export const SearchQueryResponseSchema = z
  .object({
    query: z.string(),
    results: z.array(SearchResultItemSchema),
  })
  .passthrough();
export type SearchQueryResponse = z.infer<typeof SearchQueryResponseSchema>;

export const CalendarConnectionListResponseSchema = z
  .object({
    connections: z.array(CalendarConnectionSummarySchema),
    googleConfigured: z.boolean().optional(),
  })
  .passthrough();
export type CalendarConnectionListResponse = z.infer<typeof CalendarConnectionListResponseSchema>;

export const GoogleCalendarConnectResponseSchema = z
  .object({
    url: z.string().url(),
    state: z.string().min(1).optional(),
  })
  .passthrough();
export type GoogleCalendarConnectResponse = z.infer<typeof GoogleCalendarConnectResponseSchema>;

export const CalendarSyncResultResponseSchema = z
  .object({
    connectionId: IdSchema,
    syncedEvents: z.number().int().nonnegative(),
    deletedEvents: z.number().int().nonnegative(),
    lastSyncedAt: IsoDateTimeSchema.nullable(),
    status: z.enum(['active', 'needs_reauth', 'disconnected', 'error']),
  })
  .passthrough();
export type CalendarSyncResultResponse = z.infer<typeof CalendarSyncResultResponseSchema>;

export const InMindListResponseSchema = z
  .object({
    items: z.array(InMindItemSchema),
  })
  .passthrough();
export type InMindListResponse = z.infer<typeof InMindListResponseSchema>;

export const InMindScheduleTodayResponseSchema = z
  .object({
    item: InMindItemSchema,
    task: ApiTaskSchema,
  })
  .passthrough();
export type InMindScheduleTodayResponse = z.infer<typeof InMindScheduleTodayResponseSchema>;

export const NotificationListResponseSchema = z
  .object({
    items: z.array(NotificationItemSchema),
    unreadCount: z.number().int().nonnegative(),
  })
  .passthrough();
export type NotificationListResponse = z.infer<typeof NotificationListResponseSchema>;

export const MarkAllReadResponseSchema = z
  .object({
    updated: z.number().int().nonnegative(),
  })
  .passthrough();
export type MarkAllReadResponse = z.infer<typeof MarkAllReadResponseSchema>;

export const VapidPublicKeyResponseSchema = z
  .object({
    configured: z.boolean(),
    publicKey: z.string().nullable(),
  })
  .passthrough();
export type VapidPublicKeyResponse = z.infer<typeof VapidPublicKeyResponseSchema>;

export const PushSubscriptionListResponseSchema = z
  .object({
    subscriptions: z.array(PushSubscriptionSummarySchema),
  })
  .passthrough();
export type PushSubscriptionListResponse = z.infer<typeof PushSubscriptionListResponseSchema>;

export interface SignInEmailInput {
  email: string;
  password: string;
  rememberMe?: boolean;
  callbackURL?: string;
  turnstileToken?: string;
}

export interface SignUpEmailInput {
  name: string;
  email: string;
  password: string;
  callbackURL?: string;
  turnstileToken?: string;
}

export interface GetCreditLedgerParams {
  limit?: number;
  cursor?: string;
}

export interface ListNotesParams {
  includeArchived?: boolean;
  limit?: number;
  cursor?: string;
}

export interface SyncPullParams {
  cursor?: number;
  limit?: number;
}

export interface AiExtractNoteInput {
  noteId: string;
  timezone?: string;
  locale?: Locale;
  forceReanalyze?: boolean;
}

export interface AiQuickActionInput {
  action: AiQuickActionType;
  text: string;
  noteId?: string;
  locale?: Locale;
}

export interface ListAiActivityParams {
  noteId?: string;
  limit?: number;
}

export interface ListTasksParams {
  status?: TaskStatus | (string & {});
  includeArchived?: boolean;
  noteId?: string;
  limit?: number;
}

export type UpdateTaskPatch = UpdateTaskInput & {
  archived?: boolean;
  completedAt?: string | null;
};

export interface CreateSubtaskInput {
  title: string;
  completed?: boolean;
  sortOrder?: number;
}

export interface UpdateSubtaskInput {
  title?: string;
  completed?: boolean;
  sortOrder?: number;
  expectedVersion?: number;
}

export interface ListCalendarEventsParams {
  from?: string;
  to?: string;
}

export interface CreateCalendarEventInput {
  id?: string;
  title: string;
  description?: string | null;
  startAt: string;
  endAt: string;
  allDay?: boolean;
  timezone?: string;
  location?: string | null;
  status?: CalendarEventStatus;
  recurrenceRule?: string | null;
  sourceNoteId?: string | null;
  sourceQuote?: string | null;
  reminderMinutesBefore?: number | null;
}

export interface UpdateCalendarEventInput {
  title?: string;
  description?: string | null;
  startAt?: string;
  endAt?: string;
  allDay?: boolean;
  timezone?: string;
  location?: string | null;
  status?: CalendarEventStatus;
  recurrenceRule?: string | null;
  reminderMinutesBefore?: number | null;
  expectedVersion?: number;
  clientUpdatedAt?: string;
}

export interface GetFreeBusyParams {
  from: string;
  to: string;
}

export interface StartGoogleCalendarConnectInput {
  returnUrl?: string;
}

export interface ListInMindParams {
  status?: InMindStatus | 'open';
  limit?: number;
}

export interface ScheduleInMindTodayInput {
  dueAt?: string;
}

export interface ListNotificationsParams {
  unreadOnly?: boolean;
  limit?: number;
}

export interface DeleteAccountInput {
  confirm: true;
}

export interface CedarApiClient {
  readonly baseUrl: string;
  readonly http: HttpClient;
  readonly health: {
    check(options?: CallOptions): Promise<HealthCheckResponse>;
  };
  readonly auth: {
    getSession(options?: CallOptions): Promise<AuthSessionResponse>;
    signInEmail(input: SignInEmailInput, options?: CallOptions): Promise<AuthActionResponse>;
    signUpEmail(input: SignUpEmailInput, options?: CallOptions): Promise<AuthActionResponse>;
    signOut(options?: CallOptions): Promise<SignOutResponse>;
    getGoogleSignInUrl(callbackURL: string, options?: CallOptions): Promise<SocialSignInResponse>;
  };
  readonly credits: {
    getSummary(options?: CallOptions): Promise<CreditSummary>;
    getLedger(params?: GetCreditLedgerParams, options?: CallOptions): Promise<CreditLedgerResponse>;
  };
  readonly notes: {
    list(params?: ListNotesParams, options?: CallOptions): Promise<NoteListResponse>;
    get(noteId: string, options?: CallOptions): Promise<Note>;
    create(input: CreateNoteInput, options?: CallOptions): Promise<Note>;
    update(noteId: string, input: UpdateNoteInput, options?: CallOptions): Promise<Note>;
    remove(noteId: string, options?: CallOptions): Promise<DeleteResourceResponse>;
  };
  readonly attachments: {
    presign(
      input: PresignAttachmentInput,
      options?: CallOptions,
    ): Promise<PresignAttachmentResponse>;
    uploadToPresignedUrl(
      uploadUrl: string,
      body: Blob | ArrayBuffer,
      headers: Record<string, string>,
      options?: UploadRequestOptions,
    ): Promise<void>;
    confirm(
      attachmentId: string,
      input: ConfirmAttachmentInput,
      options?: CallOptions,
    ): Promise<NoteAttachment>;
    getContentUrl(attachmentId: string): string;
    remove(attachmentId: string, options?: CallOptions): Promise<DeleteResourceResponse>;
  };
  readonly sync: {
    push(input: SyncPushRequest, options?: CallOptions): Promise<SyncPushResponse>;
    pull(params?: SyncPullParams, options?: CallOptions): Promise<SyncPullResponse>;
  };
  readonly ai: {
    extractNote(input: AiExtractNoteInput, options?: CallOptions): Promise<AiExtractNoteResponse>;
    runQuickAction(
      input: AiQuickActionInput,
      options?: CallOptions,
    ): Promise<AiQuickActionResponse>;
    listActivity(
      params?: ListAiActivityParams,
      options?: CallOptions,
    ): Promise<AiActivityListResponse>;
  };
  readonly tasks: {
    list(params?: ListTasksParams, options?: CallOptions): Promise<TaskListResponse>;
    create(input: CreateTaskInput, options?: CallOptions): Promise<ApiTask>;
    update(taskId: string, patch: UpdateTaskPatch, options?: CallOptions): Promise<ApiTask>;
    delete(taskId: string, options?: CallOptions): Promise<DeleteResourceResponse>;
    addSubtask(
      taskId: string,
      title: string | CreateSubtaskInput,
      options?: CallOptions,
    ): Promise<Subtask>;
    updateSubtask(
      taskId: string,
      subtaskId: string,
      patch: UpdateSubtaskInput,
      options?: CallOptions,
    ): Promise<Subtask>;
  };
  readonly calendar: {
    listEvents(
      params?: ListCalendarEventsParams,
      options?: CallOptions,
    ): Promise<CalendarEventListResponse>;
    createEvent(input: CreateCalendarEventInput, options?: CallOptions): Promise<CalendarEvent>;
    updateEvent(
      eventId: string,
      patch: UpdateCalendarEventInput,
      options?: CallOptions,
    ): Promise<CalendarEvent>;
    deleteEvent(eventId: string, options?: CallOptions): Promise<DeleteResourceResponse>;
    getFreeBusy(params: GetFreeBusyParams, options?: CallOptions): Promise<FreeBusyResponse>;
    listConnections(options?: CallOptions): Promise<CalendarConnectionListResponse>;
    startGoogleConnect(
      input?: StartGoogleCalendarConnectInput,
      options?: CallOptions,
    ): Promise<GoogleCalendarConnectResponse>;
    syncConnection(
      connectionId: string,
      options?: CallOptions,
    ): Promise<CalendarSyncResultResponse>;
    disconnectConnection(
      connectionId: string,
      options?: CallOptions,
    ): Promise<DeleteResourceResponse>;
  };
  readonly inMind: {
    list(params?: ListInMindParams, options?: CallOptions): Promise<InMindListResponse>;
    create(input: CreateInMindInput, options?: CallOptions): Promise<InMindItem>;
    update(itemId: string, patch: UpdateInMindInput, options?: CallOptions): Promise<InMindItem>;
    scheduleToday(
      itemId: string,
      input?: ScheduleInMindTodayInput,
      options?: CallOptions,
    ): Promise<InMindScheduleTodayResponse>;
    snooze(itemId: string, input?: SnoozeInMindInput, options?: CallOptions): Promise<InMindItem>;
    complete(itemId: string, options?: CallOptions): Promise<InMindItem>;
    delete(itemId: string, options?: CallOptions): Promise<DeleteResourceResponse>;
  };
  readonly notifications: {
    list(
      params?: ListNotificationsParams,
      options?: CallOptions,
    ): Promise<NotificationListResponse>;
    markRead(notificationId: string, options?: CallOptions): Promise<NotificationItem>;
    dismiss(notificationId: string, options?: CallOptions): Promise<NotificationItem>;
    markAllRead(options?: CallOptions): Promise<MarkAllReadResponse>;
    getVapidPublicKey(options?: CallOptions): Promise<VapidPublicKeyResponse>;
    listPushSubscriptions(options?: CallOptions): Promise<PushSubscriptionListResponse>;
    registerPushSubscription(
      input: PushSubscriptionInput,
      options?: CallOptions,
    ): Promise<PushSubscriptionSummary>;
    deletePushSubscription(
      subscriptionId: string,
      options?: CallOptions,
    ): Promise<DeleteResourceResponse>;
    getPreferences(options?: CallOptions): Promise<NotificationPreferences>;
    updatePreferences(
      patch: UpdateNotificationPreferencesInput,
      options?: CallOptions,
    ): Promise<NotificationPreferences>;
  };
  readonly account: {
    exportData(options?: CallOptions): Promise<AccountExportBundle>;
    deleteAccount(input: DeleteAccountInput, options?: CallOptions): Promise<AccountDeleteResult>;
  };
  readonly search: {
    query(q: string, limit?: number, options?: CallOptions): Promise<SearchQueryResponse>;
  };
}

function buildTurnstileHeaders(turnstileToken?: string): Record<string, string> | undefined {
  if (turnstileToken === undefined || turnstileToken.trim().length === 0) {
    return undefined;
  }
  return {
    'x-turnstile-token': turnstileToken,
  };
}

export function createCedarApiClient(options: CedarApiClientOptions): CedarApiClient {
  const http = createHttpClient(options);

  return {
    baseUrl: http.baseUrl,
    http,

    health: {
      check(callOptions) {
        return http.request({
          method: 'GET',
          path: '/health',
          schema: HealthCheckResponseSchema,
          ...callOptions,
        });
      },
    },

    auth: {
      getSession(callOptions) {
        return http.request({
          method: 'GET',
          path: '/api/auth/get-session',
          schema: AuthSessionResponseSchema,
          ...callOptions,
        });
      },

      signInEmail(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/api/auth/sign-in/email',
          body: input,
          headers: buildTurnstileHeaders(input.turnstileToken),
          schema: AuthActionResponseSchema,
          ...callOptions,
        });
      },

      signUpEmail(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/api/auth/sign-up/email',
          body: input,
          headers: buildTurnstileHeaders(input.turnstileToken),
          schema: AuthActionResponseSchema,
          ...callOptions,
        });
      },

      signOut(callOptions) {
        return http.request({
          method: 'POST',
          path: '/api/auth/sign-out',
          body: {},
          schema: SignOutResponseSchema,
          emptyResponseValue: { success: true },
          ...callOptions,
        });
      },

      getGoogleSignInUrl(callbackURL, callOptions) {
        return http.request({
          method: 'POST',
          path: '/api/auth/sign-in/social',
          body: {
            provider: 'google',
            callbackURL,
          },
          schema: SocialSignInResponseSchema,
          ...callOptions,
        });
      },
    },

    credits: {
      getSummary(callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/credits/summary',
          schema: CreditSummarySchema,
          ...callOptions,
        });
      },

      getLedger(params, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/credits/ledger',
          query: params
            ? {
                limit: params.limit,
                cursor: params.cursor,
              }
            : undefined,
          schema: CreditLedgerResponseSchema,
          ...callOptions,
        });
      },
    },

    notes: {
      list(params, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/notes',
          query: params
            ? {
                includeArchived: params.includeArchived,
                limit: params.limit,
                cursor: params.cursor,
              }
            : undefined,
          schema: NoteListResponseSchema,
          ...callOptions,
        });
      },

      get(noteId, callOptions) {
        return http.request({
          method: 'GET',
          path: `/v1/notes/${encodeURIComponent(noteId)}`,
          schema: NoteSchema,
          ...callOptions,
        });
      },

      create(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/notes',
          body: input,
          schema: NoteSchema,
          ...callOptions,
        });
      },

      update(noteId, input, callOptions) {
        return http.request({
          method: 'PATCH',
          path: `/v1/notes/${encodeURIComponent(noteId)}`,
          body: input,
          schema: NoteSchema,
          ...callOptions,
        });
      },

      remove(noteId, callOptions) {
        return http.request({
          method: 'DELETE',
          path: `/v1/notes/${encodeURIComponent(noteId)}`,
          schema: DeleteResourceResponseSchema,
          emptyResponseValue: { id: noteId, deleted: true },
          ...callOptions,
        });
      },
    },

    attachments: {
      presign(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/attachments/presign',
          body: input,
          schema: PresignAttachmentResponseSchema,
          ...callOptions,
        });
      },

      uploadToPresignedUrl(uploadUrl, body, headers, uploadOptions) {
        return http.upload(uploadUrl, body, headers, uploadOptions);
      },

      confirm(attachmentId, input, callOptions) {
        return http.request({
          method: 'POST',
          path: `/v1/attachments/${encodeURIComponent(attachmentId)}/confirm`,
          body: input,
          schema: NoteAttachmentSchema,
          ...callOptions,
        });
      },

      getContentUrl(attachmentId) {
        return `${http.baseUrl}/v1/attachments/${encodeURIComponent(attachmentId)}/content`;
      },

      remove(attachmentId, callOptions) {
        return http.request({
          method: 'DELETE',
          path: `/v1/attachments/${encodeURIComponent(attachmentId)}`,
          schema: DeleteResourceResponseSchema,
          emptyResponseValue: { id: attachmentId, deleted: true },
          ...callOptions,
        });
      },
    },

    sync: {
      push(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/sync/push',
          body: input,
          schema: SyncPushResponseSchema,
          ...callOptions,
        });
      },

      pull(params, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/sync/pull',
          query: params
            ? {
                cursor: params.cursor,
                limit: params.limit,
              }
            : undefined,
          schema: SyncPullResponseSchema,
          ...callOptions,
        });
      },
    },

    ai: {
      extractNote(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/ai/extract',
          body: input,
          schema: AiExtractNoteResponseSchema,
          ...callOptions,
          timeoutMs: callOptions?.timeoutMs ?? AI_TIMEOUT_MS,
        });
      },

      runQuickAction(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/ai/quick-action',
          body: input,
          schema: AiQuickActionResponseSchema,
          ...callOptions,
          timeoutMs: callOptions?.timeoutMs ?? AI_TIMEOUT_MS,
        });
      },

      listActivity(params, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/ai/activity',
          query: params
            ? {
                noteId: params.noteId,
                limit: params.limit,
              }
            : undefined,
          schema: AiActivityListResponseSchema,
          ...callOptions,
        });
      },
    },

    tasks: {
      list(params, callOptions) {
        return http.request({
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
          schema: TaskListResponseSchema,
          ...callOptions,
        });
      },

      create(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/tasks',
          body: input,
          schema: ApiTaskSchema,
          ...callOptions,
        });
      },

      update(taskId, patch, callOptions) {
        return http.request({
          method: 'PATCH',
          path: `/v1/tasks/${encodeURIComponent(taskId)}`,
          body: patch,
          schema: ApiTaskSchema,
          ...callOptions,
        });
      },

      delete(taskId, callOptions) {
        return http.request({
          method: 'DELETE',
          path: `/v1/tasks/${encodeURIComponent(taskId)}`,
          schema: DeleteResourceResponseSchema,
          emptyResponseValue: { id: taskId, deleted: true },
          ...callOptions,
        });
      },

      addSubtask(taskId, title, callOptions) {
        const body = typeof title === 'string' ? { title } : title;
        return http.request({
          method: 'POST',
          path: `/v1/tasks/${encodeURIComponent(taskId)}/subtasks`,
          body,
          schema: SubtaskSchema,
          ...callOptions,
        });
      },

      updateSubtask(taskId, subtaskId, patch, callOptions) {
        return http.request({
          method: 'PATCH',
          path: `/v1/tasks/${encodeURIComponent(taskId)}/subtasks/${encodeURIComponent(subtaskId)}`,
          body: patch,
          schema: SubtaskSchema,
          ...callOptions,
        });
      },
    },

    calendar: {
      listEvents(params, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/calendar/events',
          query: params
            ? {
                from: params.from,
                to: params.to,
              }
            : undefined,
          schema: CalendarEventListResponseSchema,
          ...callOptions,
        });
      },

      createEvent(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/calendar/events',
          body: input,
          schema: CalendarEventSchema,
          ...callOptions,
        });
      },

      updateEvent(eventId, patch, callOptions) {
        return http.request({
          method: 'PATCH',
          path: `/v1/calendar/events/${encodeURIComponent(eventId)}`,
          body: patch,
          schema: CalendarEventSchema,
          ...callOptions,
        });
      },

      deleteEvent(eventId, callOptions) {
        return http.request({
          method: 'DELETE',
          path: `/v1/calendar/events/${encodeURIComponent(eventId)}`,
          schema: DeleteResourceResponseSchema,
          emptyResponseValue: { id: eventId, deleted: true },
          ...callOptions,
        });
      },

      getFreeBusy(params, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/calendar/free-busy',
          query: {
            from: params.from,
            to: params.to,
          },
          schema: FreeBusyResponseSchema,
          ...callOptions,
        });
      },

      listConnections(callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/calendar/connections',
          schema: CalendarConnectionListResponseSchema,
          ...callOptions,
        });
      },

      startGoogleConnect(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/calendar/connections/google/connect',
          body: input ?? {},
          schema: GoogleCalendarConnectResponseSchema,
          ...callOptions,
        });
      },

      syncConnection(connectionId, callOptions) {
        return http.request({
          method: 'POST',
          path: `/v1/calendar/connections/${encodeURIComponent(connectionId)}/sync`,
          body: {},
          schema: CalendarSyncResultResponseSchema,
          ...callOptions,
        });
      },

      disconnectConnection(connectionId, callOptions) {
        return http.request({
          method: 'DELETE',
          path: `/v1/calendar/connections/${encodeURIComponent(connectionId)}`,
          schema: DeleteResourceResponseSchema,
          emptyResponseValue: { id: connectionId, deleted: true },
          ...callOptions,
        });
      },
    },

    inMind: {
      list(params, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/in-mind',
          query: params
            ? {
                status: params.status,
                limit: params.limit,
              }
            : undefined,
          schema: InMindListResponseSchema,
          ...callOptions,
        });
      },

      create(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/in-mind',
          body: input,
          schema: InMindItemSchema,
          ...callOptions,
        });
      },

      update(itemId, patch, callOptions) {
        return http.request({
          method: 'PATCH',
          path: `/v1/in-mind/${encodeURIComponent(itemId)}`,
          body: patch,
          schema: InMindItemSchema,
          ...callOptions,
        });
      },

      scheduleToday(itemId, input, callOptions) {
        return http.request({
          method: 'POST',
          path: `/v1/in-mind/${encodeURIComponent(itemId)}/schedule-today`,
          body: input ?? {},
          schema: InMindScheduleTodayResponseSchema,
          ...callOptions,
        });
      },

      snooze(itemId, input, callOptions) {
        return http.request({
          method: 'POST',
          path: `/v1/in-mind/${encodeURIComponent(itemId)}/snooze`,
          body: input ?? {},
          schema: InMindItemSchema,
          ...callOptions,
        });
      },

      complete(itemId, callOptions) {
        return http.request({
          method: 'POST',
          path: `/v1/in-mind/${encodeURIComponent(itemId)}/complete`,
          body: {},
          schema: InMindItemSchema,
          ...callOptions,
        });
      },

      delete(itemId, callOptions) {
        return http.request({
          method: 'DELETE',
          path: `/v1/in-mind/${encodeURIComponent(itemId)}`,
          schema: DeleteResourceResponseSchema,
          emptyResponseValue: { id: itemId, deleted: true },
          ...callOptions,
        });
      },
    },

    notifications: {
      list(params, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/notifications',
          query: params
            ? {
                unreadOnly: params.unreadOnly,
                limit: params.limit,
              }
            : undefined,
          schema: NotificationListResponseSchema,
          ...callOptions,
        });
      },

      markRead(notificationId, callOptions) {
        return http.request({
          method: 'POST',
          path: `/v1/notifications/${encodeURIComponent(notificationId)}/read`,
          body: {},
          schema: NotificationItemSchema,
          ...callOptions,
        });
      },

      dismiss(notificationId, callOptions) {
        return http.request({
          method: 'POST',
          path: `/v1/notifications/${encodeURIComponent(notificationId)}/dismiss`,
          body: {},
          schema: NotificationItemSchema,
          ...callOptions,
        });
      },

      markAllRead(callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/notifications/read-all',
          body: {},
          schema: MarkAllReadResponseSchema,
          ...callOptions,
        });
      },

      getVapidPublicKey(callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/notifications/vapid-public-key',
          schema: VapidPublicKeyResponseSchema,
          ...callOptions,
        });
      },

      listPushSubscriptions(callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/notifications/push-subscriptions',
          schema: PushSubscriptionListResponseSchema,
          ...callOptions,
        });
      },

      registerPushSubscription(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/notifications/push-subscriptions',
          body: input,
          schema: PushSubscriptionSummarySchema,
          ...callOptions,
        });
      },

      deletePushSubscription(subscriptionId, callOptions) {
        return http.request({
          method: 'DELETE',
          path: `/v1/notifications/push-subscriptions/${encodeURIComponent(subscriptionId)}`,
          schema: DeleteResourceResponseSchema,
          emptyResponseValue: { id: subscriptionId, deleted: true },
          ...callOptions,
        });
      },

      getPreferences(callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/notifications/preferences',
          schema: NotificationPreferencesSchema,
          ...callOptions,
        });
      },

      updatePreferences(patch, callOptions) {
        return http.request({
          method: 'PATCH',
          path: '/v1/notifications/preferences',
          body: patch,
          schema: NotificationPreferencesSchema,
          ...callOptions,
        });
      },
    },

    account: {
      exportData(callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/account/export',
          schema: AccountExportBundleSchema,
          ...callOptions,
        });
      },

      deleteAccount(input, callOptions) {
        return http.request({
          method: 'DELETE',
          path: '/v1/account',
          body: input,
          schema: AccountDeleteResultSchema,
          ...callOptions,
        });
      },
    },

    search: {
      query(q, limit, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/search',
          query: {
            q,
            limit,
          },
          schema: SearchQueryResponseSchema,
          ...callOptions,
        });
      },
    },
  };
}
