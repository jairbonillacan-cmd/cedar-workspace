import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

const API_ERROR_CODES = [
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION_ERROR',
  'INSUFFICIENT_CREDITS',
  'STORAGE_QUOTA_EXCEEDED',
  'ATTACHMENT_LIMIT_EXCEEDED',
  'RATE_LIMITED',
  'TURNSTILE_FAILED',
  'CONFLICT',
  'INTERNAL_ERROR',
] as const;

const CREDIT_ACTION_TYPES = [
  'text_extract',
  'reconcile',
  'voice_stt',
  'image_vision',
  'pdf_digital',
  'pdf_scanned',
  'refund',
  'monthly_grant',
  'topup',
] as const;

const SYNC_ENTITY_TYPES = ['note', 'task', 'subtask', 'calendar_event', 'in_mind'] as const;

// ---------------------------------------------------------------------------
// 1. BetterAuth core tables (+ Cedar user profile preferences)
// ---------------------------------------------------------------------------

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  locale: text('locale', { enum: ['es', 'en'] })
    .notNull()
    .default('es'),
  theme: text('theme', { enum: ['light', 'dark', 'system'] })
    .notNull()
    .default('system'),
  timezone: text('timezone').notNull().default('UTC'),
  defaultAiEnabled: integer('default_ai_enabled', { mode: 'boolean' }).notNull().default(true),
  autoAcceptAi: integer('auto_accept_ai', { mode: 'boolean' }).notNull().default(false),
  quietHoursStart: text('quiet_hours_start'),
  quietHoursEnd: text('quiet_hours_end'),
  morningDigestTime: text('morning_digest_time'),
  morningDigestEmailEnabled: integer('morning_digest_email_enabled', { mode: 'boolean' })
    .notNull()
    .default(false),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});

export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    token: text('token').notNull().unique(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [index('idx_session_user_id').on(table.userId)],
);

export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp_ms' }),
    refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp_ms' }),
    scope: text('scope'),
    password: text('password'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('idx_account_user_id').on(table.userId),
    uniqueIndex('idx_account_provider_account').on(table.providerId, table.accountId),
  ],
);

export const verification = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }),
  },
  (table) => [index('idx_verification_identifier').on(table.identifier)],
);

// ---------------------------------------------------------------------------
// 2. Plans, Subscriptions, Credits & Ledger (ADR-003)
// ---------------------------------------------------------------------------

export const planDefinitions = sqliteTable('plan_definitions', {
  code: text('code', { enum: ['beta_free', 'pro'] }).primaryKey(),
  monthlyCredits: integer('monthly_credits').notNull(),
  maxStorageMb: integer('max_storage_mb').notNull(),
  maxCalendars: integer('max_calendars').notNull(),
  maxVoiceSecondsPerNote: integer('max_voice_seconds_per_note').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const userSubscriptions = sqliteTable(
  'user_subscriptions',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
    planCode: text('plan_code', { enum: ['beta_free', 'pro'] })
      .notNull()
      .default('beta_free')
      .references(() => planDefinitions.code),
    status: text('status', { enum: ['active', 'trialing', 'past_due', 'canceled'] })
      .notNull()
      .default('active'),
    currentPeriodStart: text('current_period_start').notNull(),
    currentPeriodEnd: text('current_period_end').notNull(),
    externalProvider: text('external_provider'),
    externalCustomerId: text('external_customer_id'),
    externalSubscriptionId: text('external_subscription_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_user_subscriptions_plan_code').on(table.planCode)],
);

export const creditBalances = sqliteTable(
  'credit_balances',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    periodYm: text('period_ym').notNull(),
    monthlyAllowance: integer('monthly_allowance').notNull().default(100),
    monthlyUsed: integer('monthly_used').notNull().default(0),
    topupBalance: integer('topup_balance').notNull().default(0),
    storageBytesUsed: integer('storage_bytes_used').notNull().default(0),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.periodYm] })],
);

// ---------------------------------------------------------------------------
// 3. Notes, Media Attachments, Conflict Copies & AI Extractions (ADR-004/005)
// ---------------------------------------------------------------------------

export const notes = sqliteTable(
  'notes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    title: text('title'),
    body: text('body').notNull().default(''),
    transcript: text('transcript'),
    summary: text('summary'),
    captureType: text('capture_type', { enum: ['text', 'voice', 'image', 'pdf', 'mixed'] })
      .notNull()
      .default('text'),
    aiEnabled: integer('ai_enabled', { mode: 'boolean' }).notNull().default(true),
    aiStatus: text('ai_status', {
      enum: ['none', 'queued', 'processing', 'ready', 'failed', 'quota_blocked'],
    })
      .notNull()
      .default('none'),
    aiErrorCode: text('ai_error_code', { enum: API_ERROR_CODES }),
    conflictCopyBody: text('conflict_copy_body'),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
    version: integer('version').notNull().default(1),
    syncSeq: integer('sync_seq').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    index('idx_notes_user_updated').on(table.userId, table.updatedAt),
    index('idx_notes_user_sync_seq').on(table.userId, table.syncSeq),
    index('idx_notes_user_deleted_pinned').on(
      table.userId,
      table.deletedAt,
      table.pinned,
      table.updatedAt,
    ),
  ],
);

export const creditLedger = sqliteTable(
  'credit_ledger',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    actionType: text('action_type', { enum: CREDIT_ACTION_TYPES }).notNull(),
    creditsDelta: integer('credits_delta').notNull(),
    monthlyDelta: integer('monthly_delta').notNull().default(0),
    topupDelta: integer('topup_delta').notNull().default(0),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    voiceSeconds: integer('voice_seconds'),
    modelId: text('model_id'),
    estimatedCostUsd: real('estimated_cost_usd'),
    noteId: text('note_id').references(() => notes.id, { onDelete: 'set null' }),
    status: text('status', { enum: ['reserved', 'settled', 'refunded'] })
      .notNull()
      .default('reserved'),
    idempotencyKey: text('idempotency_key'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_credit_ledger_user_created').on(table.userId, table.createdAt),
    index('idx_credit_ledger_user_note').on(table.userId, table.noteId),
    uniqueIndex('idx_credit_ledger_user_idempotency').on(table.userId, table.idempotencyKey),
  ],
);

export const noteAttachments = sqliteTable(
  'note_attachments',
  {
    id: text('id').primaryKey(),
    noteId: text('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['audio', 'image', 'pdf'] }).notNull(),
    mimeType: text('mime_type').notNull(),
    fileName: text('file_name').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    r2Key: text('r2_key').notNull().unique(),
    uploadStatus: text('upload_status', {
      enum: ['pending', 'uploaded', 'processed', 'failed'],
    })
      .notNull()
      .default('pending'),
    durationSeconds: integer('duration_seconds'),
    widthPx: integer('width_px'),
    heightPx: integer('height_px'),
    pageCount: integer('page_count'),
    extractedText: text('extracted_text'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    index('idx_note_attachments_user_note').on(table.userId, table.noteId),
    index('idx_note_attachments_user_status').on(table.userId, table.uploadStatus),
  ],
);

export const noteConflictCopies = sqliteTable(
  'note_conflict_copies',
  {
    id: text('id').primaryKey(),
    noteId: text('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    baseVersion: integer('base_version').notNull(),
    serverVersion: integer('server_version').notNull(),
    title: text('title'),
    body: text('body').notNull(),
    clientUpdatedAt: text('client_updated_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_note_conflict_copies_user_note').on(table.userId, table.noteId, table.createdAt),
  ],
);

export const aiExtractions = sqliteTable(
  'ai_extractions',
  {
    id: text('id').primaryKey(),
    noteId: text('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    actionType: text('action_type', { enum: CREDIT_ACTION_TYPES })
      .notNull()
      .default('text_extract'),
    status: text('status', { enum: ['queued', 'processing', 'completed', 'failed', 'refunded'] })
      .notNull()
      .default('queued'),
    creditsCharged: integer('credits_charged').notNull().default(0),
    modelId: text('model_id'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    itemsCreated: integer('items_created').notNull().default(0),
    itemsUpdated: integer('items_updated').notNull().default(0),
    itemsDismissed: integer('items_dismissed').notNull().default(0),
    summary: text('summary'),
    rawOutputJson: text('raw_output_json'),
    errorCode: text('error_code', { enum: API_ERROR_CODES }),
    ledgerId: text('ledger_id').references(() => creditLedger.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull(),
    completedAt: text('completed_at'),
  },
  (table) => [
    index('idx_ai_extractions_user_note').on(table.userId, table.noteId, table.createdAt),
    index('idx_ai_extractions_user_created').on(table.userId, table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// 4. Tasks & Subtasks
// ---------------------------------------------------------------------------

export const tasks = sqliteTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    status: text('status', { enum: ['proposed', 'todo', 'in_progress', 'done', 'dismissed'] })
      .notNull()
      .default('todo'),
    priority: text('priority', { enum: ['low', 'medium', 'high'] })
      .notNull()
      .default('medium'),
    dueAt: text('due_at'),
    scheduledStartAt: text('scheduled_start_at'),
    scheduledEndAt: text('scheduled_end_at'),
    estimatedMinutes: integer('estimated_minutes'),
    sourceNoteId: text('source_note_id').references(() => notes.id, { onDelete: 'set null' }),
    sourceQuote: text('source_quote'),
    embeddedNote: text('embedded_note'),
    sortOrder: integer('sort_order').notNull().default(0),
    completedAt: text('completed_at'),
    version: integer('version').notNull().default(1),
    syncSeq: integer('sync_seq').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    index('idx_tasks_user_status_due').on(table.userId, table.status, table.dueAt),
    index('idx_tasks_user_sync_seq').on(table.userId, table.syncSeq),
    index('idx_tasks_user_source_note').on(table.userId, table.sourceNoteId),
  ],
);

export const subtasks = sqliteTable(
  'subtasks',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    completed: integer('completed', { mode: 'boolean' }).notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    version: integer('version').notNull().default(1),
    syncSeq: integer('sync_seq').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    index('idx_subtasks_user_task').on(table.userId, table.taskId, table.sortOrder),
    index('idx_subtasks_user_sync_seq').on(table.userId, table.syncSeq),
  ],
);

// ---------------------------------------------------------------------------
// 5. Calendar Connections, Events & In Mind Items (ADR-006 / ADR-007)
// ---------------------------------------------------------------------------

export const calendarConnections = sqliteTable(
  'calendar_connections',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    providerId: text('provider_id', { enum: ['google', 'apple', 'outlook'] }).notNull(),
    externalAccountEmail: text('external_account_email'),
    externalCalendarId: text('external_calendar_id').notNull().default('primary'),
    calendarName: text('calendar_name'),
    accessTokenEncrypted: text('access_token_encrypted').notNull(),
    refreshTokenEncrypted: text('refresh_token_encrypted'),
    tokenExpiresAt: text('token_expires_at'),
    syncToken: text('sync_token'),
    watchChannelId: text('watch_channel_id'),
    watchResourceId: text('watch_resource_id'),
    watchChannelTokenHash: text('watch_channel_token_hash'),
    watchExpiresAt: text('watch_expires_at'),
    status: text('status', { enum: ['active', 'needs_reauth', 'disconnected', 'error'] })
      .notNull()
      .default('active'),
    lastSyncedAt: text('last_synced_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    index('idx_calendar_connections_user_provider').on(table.userId, table.providerId),
    index('idx_calendar_connections_watch_channel').on(table.watchChannelId),
    index('idx_calendar_connections_watch_renewal').on(
      table.providerId,
      table.status,
      table.deletedAt,
      table.watchExpiresAt,
    ),
  ],
);

export const calendarEvents = sqliteTable(
  'calendar_events',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    connectionId: text('connection_id').references(() => calendarConnections.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    description: text('description'),
    startAt: text('start_at').notNull(),
    endAt: text('end_at').notNull(),
    allDay: integer('all_day', { mode: 'boolean' }).notNull().default(false),
    timezone: text('timezone').notNull().default('UTC'),
    location: text('location'),
    status: text('status', { enum: ['proposed', 'confirmed', 'cancelled', 'dismissed'] })
      .notNull()
      .default('confirmed'),
    syncStatus: text('sync_status', {
      enum: ['local_only', 'pending', 'synced', 'conflict', 'failed'],
    })
      .notNull()
      .default('local_only'),
    providerId: text('provider_id', { enum: ['google', 'apple', 'outlook'] }),
    externalCalendarId: text('external_calendar_id'),
    externalEventId: text('external_event_id'),
    externalEtag: text('external_etag'),
    recurrenceRule: text('recurrence_rule'),
    sourceNoteId: text('source_note_id').references(() => notes.id, { onDelete: 'set null' }),
    sourceQuote: text('source_quote'),
    reminderMinutesBefore: integer('reminder_minutes_before'),
    version: integer('version').notNull().default(1),
    syncSeq: integer('sync_seq').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    index('idx_calendar_events_user_range').on(table.userId, table.startAt, table.endAt),
    index('idx_calendar_events_user_end').on(
      table.userId,
      table.deletedAt,
      table.endAt,
      table.startAt,
    ),
    index('idx_calendar_events_user_sync_seq').on(table.userId, table.syncSeq),
    index('idx_calendar_events_user_external').on(
      table.userId,
      table.providerId,
      table.externalEventId,
    ),
    index('idx_calendar_events_user_source_note').on(table.userId, table.sourceNoteId),
  ],
);

export const inMindItems = sqliteTable(
  'in_mind_items',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    context: text('context'),
    status: text('status', {
      enum: ['proposed', 'active', 'snoozed', 'scheduled', 'done', 'archived', 'dismissed'],
    })
      .notNull()
      .default('active'),
    nudgeIntervalDays: integer('nudge_interval_days').notNull().default(3),
    nextNudgeAt: text('next_nudge_at'),
    nudgeCount: integer('nudge_count').notNull().default(0),
    ignoredNudgeCount: integer('ignored_nudge_count').notNull().default(0),
    sourceNoteId: text('source_note_id').references(() => notes.id, { onDelete: 'set null' }),
    sourceQuote: text('source_quote'),
    version: integer('version').notNull().default(1),
    syncSeq: integer('sync_seq').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    index('idx_in_mind_items_user_status_nudge').on(table.userId, table.status, table.nextNudgeAt),
    index('idx_in_mind_items_user_sync_seq').on(table.userId, table.syncSeq),
    index('idx_in_mind_items_user_source_note').on(table.userId, table.sourceNoteId),
  ],
);

// ---------------------------------------------------------------------------
// 6. Tags & Note-Tag Associations (ADR-008)
// ---------------------------------------------------------------------------

export const tags = sqliteTable(
  'tags',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [uniqueIndex('idx_tags_user_slug').on(table.userId, table.slug)],
);

export const noteTags = sqliteTable(
  'note_tags',
  {
    noteId: text('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    source: text('source', { enum: ['manual', 'ai'] })
      .notNull()
      .default('manual'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.noteId, table.tagId] }),
    index('idx_note_tags_user_tag').on(table.userId, table.tagId),
    index('idx_note_tags_user_note').on(table.userId, table.noteId),
  ],
);

// ---------------------------------------------------------------------------
// 7. Notifications, Notification Jobs & Push Subscriptions (ADR-007)
// ---------------------------------------------------------------------------

export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['exact', 'in_mind_nudge', 'daily_digest', 'system'] }).notNull(),
    entityType: text('entity_type', { enum: SYNC_ENTITY_TYPES }),
    entityId: text('entity_id'),
    title: text('title').notNull(),
    body: text('body').notNull(),
    deepLink: text('deep_link'),
    readAt: text('read_at'),
    dismissedAt: text('dismissed_at'),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    index('idx_notifications_user_created').on(table.userId, table.createdAt),
    index('idx_notifications_user_unread').on(table.userId, table.readAt, table.createdAt),
  ],
);

export const notificationJobs = sqliteTable(
  'notification_jobs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['exact', 'in_mind_nudge', 'daily_digest'] }).notNull(),
    entityType: text('entity_type', { enum: SYNC_ENTITY_TYPES }),
    entityId: text('entity_id'),
    scheduledForUtc: text('scheduled_for_utc').notNull(),
    status: text('status', { enum: ['pending', 'sent', 'snoozed', 'cancelled', 'failed'] })
      .notNull()
      .default('pending'),
    attemptCount: integer('attempt_count').notNull().default(0),
    payloadJson: text('payload_json'),
    lastError: text('last_error'),
    sentAt: text('sent_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_notification_jobs_user_status_sched').on(
      table.userId,
      table.status,
      table.scheduledForUtc,
    ),
    index('idx_notification_jobs_status_sched').on(table.status, table.scheduledForUtc),
    index('idx_notification_jobs_user_kind_status_sent').on(
      table.userId,
      table.kind,
      table.status,
      table.sentAt,
    ),
  ],
);

export const pushSubscriptions = sqliteTable(
  'push_subscriptions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    channelType: text('channel_type', { enum: ['web_push', 'expo', 'tauri'] })
      .notNull()
      .default('web_push'),
    endpoint: text('endpoint').notNull(),
    p256dhKey: text('p256dh_key'),
    authKey: text('auth_key'),
    deviceLabel: text('device_label'),
    userAgent: text('user_agent'),
    status: text('status', { enum: ['active', 'revoked'] })
      .notNull()
      .default('active'),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_push_subscriptions_user_endpoint').on(table.userId, table.endpoint),
    index('idx_push_subscriptions_user_status').on(table.userId, table.status),
  ],
);

// ---------------------------------------------------------------------------
// 8. Offline Delta Sync Log & User Cursors (ADR-004)
// ---------------------------------------------------------------------------

export const syncMutationsLog = sqliteTable(
  'sync_mutations_log',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    mutationId: text('mutation_id').notNull(),
    clientId: text('client_id'),
    entityType: text('entity_type', { enum: SYNC_ENTITY_TYPES }).notNull(),
    entityId: text('entity_id').notNull(),
    op: text('op', { enum: ['upsert', 'delete'] }).notNull(),
    status: text('status', {
      enum: ['applied', 'duplicate', 'conflict_resolved', 'quota_blocked', 'rejected'],
    }).notNull(),
    resultVersion: integer('result_version'),
    syncSeq: integer('sync_seq').notNull().default(0),
    processedAt: text('processed_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.mutationId] }),
    index('idx_sync_mutations_log_user_seq').on(table.userId, table.syncSeq),
  ],
);

export const userSyncCursors = sqliteTable('user_sync_cursors', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  currentSeq: integer('current_seq').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
});
