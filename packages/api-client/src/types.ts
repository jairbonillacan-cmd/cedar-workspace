import type {
  AccountDeleteResult,
  AccountExportBundle,
  AiActivityEntry,
  AiExtractionOutput,
  CalendarConnectionSummary,
  CalendarEvent,
  CalendarEventStatus,
  ConfirmAttachmentInput,
  CreateInMindInput,
  CreateNoteInput,
  CreateTaskInput,
  CreditActionType,
  CreditLedgerEntry,
  CreditSummary,
  ExternalCalendarListItem,
  FreeBusySlot,
  InMindItem,
  InMindStatus,
  Locale,
  Note,
  NoteAttachment,
  NotificationItem,
  NotificationPreferences,
  PresignAttachmentInput,
  PresignAttachmentResponse,
  ProposedTask,
  PushSubscriptionInput,
  PushSubscriptionSummary,
  SnoozeInMindInput,
  Subtask,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  Task,
  TaskStatus,
  UpdateCalendarConnectionInput,
  UpdateInMindInput,
  UpdateNoteInput,
  UpdateNotificationPreferencesInput,
  UpdateTaskInput,
} from '@cedar/domain';
import type { HttpClient, HttpClientOptions, RequestOptions, UploadRequestOptions } from './http';

export type CedarApiClientOptions = HttpClientOptions;

export type CallOptions = Pick<RequestOptions, 'timeoutMs' | 'signal' | 'skipUnauthorizedHook'>;

export interface HealthCheckResponse {
  status?: string;
  ok?: boolean;
  service?: string;
  environment?: string;
  timestamp?: string;
  [key: string]: unknown;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  emailVerified?: boolean;
  image?: string | null;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface AuthSessionRecord {
  id: string;
  userId: string;
  expiresAt: string;
  token?: string;
  createdAt?: string;
  updatedAt?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  [key: string]: unknown;
}

export type AuthSessionResponse = {
  session: AuthSessionRecord;
  user: AuthUser;
} | null;

export interface AuthActionResponse {
  user: AuthUser;
  token?: string | null;
  redirect?: boolean;
  url?: string;
  session?: AuthSessionRecord;
  [key: string]: unknown;
}

export interface SignOutResponse {
  success: boolean;
  [key: string]: unknown;
}

export interface SocialSignInResponse {
  url: string;
  redirect?: boolean;
  [key: string]: unknown;
}

export interface CreditLedgerResponse {
  items: CreditLedgerEntry[];
  nextCursor?: string | null;
  hasMore?: boolean;
}

export interface NoteListResponse {
  items: Note[];
  nextCursor?: string | null;
  hasMore?: boolean;
}

export interface DeleteResourceResponse {
  id?: string;
  deleted?: boolean;
  deletedAt?: string;
  syncSeq?: number;
  [key: string]: unknown;
}

export type AiQuickActionType = 'make_task' | 'extract_subtasks' | 'summarize' | 'clarify';

export interface AiExtractNoteResponse {
  extraction: AiActivityEntry;
  output: AiExtractionOutput;
  creditsRemaining: number;
  actionType: CreditActionType;
  [key: string]: unknown;
}

export interface AiQuickActionOutput {
  action: AiQuickActionType;
  summary: string | null;
  clarifiedText: string | null;
  task: ProposedTask | null;
  subtasks: string[];
  [key: string]: unknown;
}

export interface AiQuickActionResponse {
  action: AiQuickActionType;
  output: AiQuickActionOutput;
  modelId: string;
  creditsCharged: number;
  creditsRemaining: number;
  extraction: AiActivityEntry | null;
  [key: string]: unknown;
}

export interface AiActivityListResponse {
  items: AiActivityEntry[];
  nextCursor?: string | null;
  hasMore?: boolean;
  [key: string]: unknown;
}

export type ApiTask = Task & {
  archived?: boolean;
};

export interface TaskListResponse {
  tasks: ApiTask[];
  nextCursor?: string | null;
  hasMore?: boolean;
  [key: string]: unknown;
}

export interface CalendarEventListResponse {
  events: CalendarEvent[];
  nextCursor?: string | null;
  hasMore?: boolean;
  [key: string]: unknown;
}

export interface FreeBusyResponse {
  from: string;
  to: string;
  slots: FreeBusySlot[];
  [key: string]: unknown;
}

export type SearchEntityType = 'note' | 'task' | 'event';

export interface SearchResultItem {
  entityId: string;
  entityType: SearchEntityType;
  title: string;
  snippet: string;
  updatedAt: string;
  [key: string]: unknown;
}

export interface SearchQueryResponse {
  query: string;
  results: SearchResultItem[];
  [key: string]: unknown;
}

export interface CalendarConnectionListResponse {
  connections: CalendarConnectionSummary[];
  googleConfigured?: boolean;
  [key: string]: unknown;
}

export interface CalendarConnectionCalendarsResponse {
  calendars: ExternalCalendarListItem[];
  [key: string]: unknown;
}

export interface GoogleCalendarConnectResponse {
  url: string;
  state?: string;
  [key: string]: unknown;
}

export interface CalendarSyncResultResponse {
  connectionId: string;
  syncedEvents: number;
  deletedEvents: number;
  lastSyncedAt: string | null;
  status: 'active' | 'needs_reauth' | 'disconnected' | 'error';
  [key: string]: unknown;
}

export interface InMindListResponse {
  items: InMindItem[];
  [key: string]: unknown;
}

export interface InMindScheduleTodayResponse {
  item: InMindItem;
  task: ApiTask;
  [key: string]: unknown;
}

export interface NotificationListResponse {
  items: NotificationItem[];
  unreadCount: number;
  [key: string]: unknown;
}

export interface MarkAllReadResponse {
  updated: number;
  [key: string]: unknown;
}

export interface VapidPublicKeyResponse {
  configured: boolean;
  publicKey: string | null;
  [key: string]: unknown;
}

export interface PushSubscriptionListResponse {
  subscriptions: PushSubscriptionSummary[];
  [key: string]: unknown;
}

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
    listCalendars(
      connectionId: string,
      options?: CallOptions,
    ): Promise<CalendarConnectionCalendarsResponse>;
    updateConnection(
      connectionId: string,
      input: UpdateCalendarConnectionInput,
      options?: CallOptions,
    ): Promise<CalendarConnectionSummary>;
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
