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
  ExternalCalendarListItemSchema,
  FreeBusySlotSchema,
  IdSchema,
  InMindItemSchema,
  IsoDateTimeSchema,
  type Note,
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
import { z } from 'zod';
import { type CedarApiClientSchemas, createCedarApiClientCore } from './client-core';
import type { CedarApiClient, CedarApiClientOptions } from './types';

export type {
  AiActivityListResponse,
  AiExtractNoteInput,
  AiExtractNoteResponse,
  AiQuickActionInput,
  AiQuickActionOutput,
  AiQuickActionResponse,
  AiQuickActionType,
  ApiTask,
  AuthActionResponse,
  AuthSessionRecord,
  AuthSessionResponse,
  AuthUser,
  CalendarConnectionCalendarsResponse,
  CalendarConnectionListResponse,
  CalendarEventListResponse,
  CalendarSyncResultResponse,
  CallOptions,
  CedarApiClient,
  CedarApiClientOptions,
  CreateCalendarEventInput,
  CreateSubtaskInput,
  CreditLedgerResponse,
  DeleteAccountInput,
  DeleteResourceResponse,
  FreeBusyResponse,
  GetCreditLedgerParams,
  GetFreeBusyParams,
  GoogleCalendarConnectResponse,
  HealthCheckResponse,
  InMindListResponse,
  InMindScheduleTodayResponse,
  ListAiActivityParams,
  ListCalendarEventsParams,
  ListInMindParams,
  ListNotesParams,
  ListNotificationsParams,
  ListTasksParams,
  MarkAllReadResponse,
  NoteListResponse,
  NotificationListResponse,
  PushSubscriptionListResponse,
  ScheduleInMindTodayInput,
  SearchEntityType,
  SearchQueryResponse,
  SearchResultItem,
  SignInEmailInput,
  SignOutResponse,
  SignUpEmailInput,
  SocialSignInResponse,
  StartGoogleCalendarConnectInput,
  SyncPullParams,
  TaskListResponse,
  UpdateCalendarEventInput,
  UpdateSubtaskInput,
  UpdateTaskPatch,
  VapidPublicKeyResponse,
} from './types';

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

export const AuthSessionResponseSchema = z
  .object({
    session: AuthSessionRecordSchema,
    user: AuthUserSchema,
  })
  .nullable();

export const AuthActionResponseSchema = z
  .object({
    user: AuthUserSchema,
    token: z.string().nullable().optional(),
    redirect: z.boolean().optional(),
    url: z.string().optional(),
    session: AuthSessionRecordSchema.optional(),
  })
  .passthrough();

export const SignOutResponseSchema = z
  .object({
    success: z.boolean(),
  })
  .passthrough();

export const SocialSignInResponseSchema = z
  .object({
    url: z.string().url(),
    redirect: z.boolean().optional(),
  })
  .passthrough();

export const CreditLedgerResponseSchema = z.object({
  items: z.array(CreditLedgerEntrySchema),
  nextCursor: z.string().nullable().optional(),
  hasMore: z.boolean().optional(),
});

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

export const DeleteResourceResponseSchema = z
  .object({
    id: IdSchema.optional(),
    deleted: z.boolean().optional(),
    deletedAt: IsoDateTimeSchema.optional(),
    syncSeq: z.number().int().nonnegative().optional(),
  })
  .passthrough();

export const AiQuickActionTypeSchema = z.enum([
  'make_task',
  'extract_subtasks',
  'summarize',
  'clarify',
]);

export const AiExtractNoteResponseSchema = z
  .object({
    extraction: AiActivityEntrySchema,
    output: AiExtractionOutputSchema,
    creditsRemaining: z.number().int().nonnegative(),
    actionType: CreditActionTypeSchema,
  })
  .passthrough();

export const AiQuickActionOutputSchema = z
  .object({
    action: AiQuickActionTypeSchema,
    summary: z.string().nullable(),
    clarifiedText: z.string().nullable(),
    task: ProposedTaskSchema.nullable(),
    subtasks: z.array(z.string()),
  })
  .passthrough();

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

export const AiActivityListResponseSchema = z
  .object({
    items: z.array(AiActivityEntrySchema),
    nextCursor: z.string().nullable().optional(),
    hasMore: z.boolean().optional(),
  })
  .passthrough();

export const ApiTaskSchema = TaskSchema.extend({
  archived: z.boolean().optional(),
});

export const TaskListResponseSchema = z
  .object({
    tasks: z.array(ApiTaskSchema),
    nextCursor: z.string().nullable().optional(),
    hasMore: z.boolean().optional(),
  })
  .passthrough();

export const CalendarEventListResponseSchema = z
  .object({
    events: z.array(CalendarEventSchema),
    nextCursor: z.string().nullable().optional(),
    hasMore: z.boolean().optional(),
  })
  .passthrough();

export const FreeBusyResponseSchema = z
  .object({
    from: IsoDateTimeSchema,
    to: IsoDateTimeSchema,
    slots: z.array(FreeBusySlotSchema),
  })
  .passthrough();

export const SearchEntityTypeSchema = z.enum(['note', 'task', 'event']);

export const SearchResultItemSchema = z
  .object({
    entityId: IdSchema,
    entityType: SearchEntityTypeSchema,
    title: z.string(),
    snippet: z.string(),
    updatedAt: IsoDateTimeSchema,
  })
  .passthrough();

export const SearchQueryResponseSchema = z
  .object({
    query: z.string(),
    results: z.array(SearchResultItemSchema),
  })
  .passthrough();

export const CalendarConnectionListResponseSchema = z
  .object({
    connections: z.array(CalendarConnectionSummarySchema),
    googleConfigured: z.boolean().optional(),
  })
  .passthrough();

export const CalendarConnectionCalendarsResponseSchema = z
  .object({
    calendars: z.array(ExternalCalendarListItemSchema),
  })
  .passthrough();

export const GoogleCalendarConnectResponseSchema = z
  .object({
    url: z.string().url(),
    state: z.string().min(1).optional(),
  })
  .passthrough();

export const CalendarSyncResultResponseSchema = z
  .object({
    connectionId: IdSchema,
    syncedEvents: z.number().int().nonnegative(),
    deletedEvents: z.number().int().nonnegative(),
    lastSyncedAt: IsoDateTimeSchema.nullable(),
    status: z.enum(['active', 'needs_reauth', 'disconnected', 'error']),
  })
  .passthrough();

export const InMindListResponseSchema = z
  .object({
    items: z.array(InMindItemSchema),
  })
  .passthrough();

export const InMindScheduleTodayResponseSchema = z
  .object({
    item: InMindItemSchema,
    task: ApiTaskSchema,
  })
  .passthrough();

export const NotificationListResponseSchema = z
  .object({
    items: z.array(NotificationItemSchema),
    unreadCount: z.number().int().nonnegative(),
  })
  .passthrough();

export const MarkAllReadResponseSchema = z
  .object({
    updated: z.number().int().nonnegative(),
  })
  .passthrough();

export const VapidPublicKeyResponseSchema = z
  .object({
    configured: z.boolean(),
    publicKey: z.string().nullable(),
  })
  .passthrough();

export const PushSubscriptionListResponseSchema = z
  .object({
    subscriptions: z.array(PushSubscriptionSummarySchema),
  })
  .passthrough();

const CEDAR_API_CLIENT_SCHEMAS: CedarApiClientSchemas = {
  healthCheck: HealthCheckResponseSchema,
  authSession: AuthSessionResponseSchema,
  authAction: AuthActionResponseSchema,
  signOut: SignOutResponseSchema,
  socialSignIn: SocialSignInResponseSchema,
  creditSummary: CreditSummarySchema,
  creditLedger: CreditLedgerResponseSchema,
  noteList: NoteListResponseSchema,
  note: NoteSchema,
  deleteResource: DeleteResourceResponseSchema,
  presignAttachment: PresignAttachmentResponseSchema,
  noteAttachment: NoteAttachmentSchema,
  syncPush: SyncPushResponseSchema,
  syncPull: SyncPullResponseSchema,
  aiExtractNote: AiExtractNoteResponseSchema,
  aiQuickAction: AiQuickActionResponseSchema,
  aiActivityList: AiActivityListResponseSchema,
  taskList: TaskListResponseSchema,
  apiTask: ApiTaskSchema,
  subtask: SubtaskSchema,
  calendarEventList: CalendarEventListResponseSchema,
  calendarEvent: CalendarEventSchema,
  freeBusy: FreeBusyResponseSchema,
  calendarConnectionList: CalendarConnectionListResponseSchema,
  calendarConnectionCalendars: CalendarConnectionCalendarsResponseSchema,
  calendarConnectionSummary: CalendarConnectionSummarySchema,
  googleCalendarConnect: GoogleCalendarConnectResponseSchema,
  calendarSyncResult: CalendarSyncResultResponseSchema,
  inMindList: InMindListResponseSchema,
  inMindItem: InMindItemSchema,
  inMindScheduleToday: InMindScheduleTodayResponseSchema,
  notificationList: NotificationListResponseSchema,
  notificationItem: NotificationItemSchema,
  markAllRead: MarkAllReadResponseSchema,
  vapidPublicKey: VapidPublicKeyResponseSchema,
  pushSubscriptionList: PushSubscriptionListResponseSchema,
  pushSubscriptionSummary: PushSubscriptionSummarySchema,
  notificationPreferences: NotificationPreferencesSchema,
  accountExportBundle: AccountExportBundleSchema,
  accountDeleteResult: AccountDeleteResultSchema,
  searchQuery: SearchQueryResponseSchema,
};

export function createCedarApiClient(options: CedarApiClientOptions): CedarApiClient {
  return createCedarApiClientCore(options, CEDAR_API_CLIENT_SCHEMAS);
}
