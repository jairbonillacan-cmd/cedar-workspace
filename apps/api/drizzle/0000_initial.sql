-- Cedar initial Cloudflare D1 (SQLite) migration
-- Covers BetterAuth tables, server-side plans/credits, multimodal notes,
-- tasks/subtasks, calendars/in-mind items, tags, notifications, delta sync,
-- FTS5 full-text search with diacritic folding, and idempotent default plan seeds.

-- ---------------------------------------------------------------------------
-- 1. BetterAuth core tables (+ Cedar user profile preferences)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS user (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  locale TEXT NOT NULL DEFAULT 'es',
  theme TEXT NOT NULL DEFAULT 'system',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  default_ai_enabled INTEGER NOT NULL DEFAULT 1,
  auto_accept_ai INTEGER NOT NULL DEFAULT 0,
  quiet_hours_start TEXT,
  quiet_hours_end TEXT,
  morning_digest_time TEXT,
  morning_digest_email_enabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_session_user_id ON session (user_id);

CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  access_token TEXT,
  refresh_token TEXT,
  id_token TEXT,
  access_token_expires_at INTEGER,
  refresh_token_expires_at INTEGER,
  scope TEXT,
  password TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_account_user_id ON account (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_provider_account ON account (provider_id, account_id);

CREATE TABLE IF NOT EXISTS verification (
  id TEXT PRIMARY KEY NOT NULL,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_verification_identifier ON verification (identifier);

-- ---------------------------------------------------------------------------
-- 2. Plans, Subscriptions, Credits & Ledger
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS plan_definitions (
  code TEXT PRIMARY KEY NOT NULL,
  monthly_credits INTEGER NOT NULL,
  max_storage_mb INTEGER NOT NULL,
  max_calendars INTEGER NOT NULL,
  max_voice_seconds_per_note INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_subscriptions (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  plan_code TEXT NOT NULL DEFAULT 'beta_free' REFERENCES plan_definitions(code),
  status TEXT NOT NULL DEFAULT 'active',
  current_period_start TEXT NOT NULL,
  current_period_end TEXT NOT NULL,
  external_provider TEXT,
  external_customer_id TEXT,
  external_subscription_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_subscriptions_plan_code ON user_subscriptions (plan_code);

CREATE TABLE IF NOT EXISTS credit_balances (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  period_ym TEXT NOT NULL,
  monthly_allowance INTEGER NOT NULL DEFAULT 100,
  monthly_used INTEGER NOT NULL DEFAULT 0,
  topup_balance INTEGER NOT NULL DEFAULT 0,
  storage_bytes_used INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, period_ym)
);

-- ---------------------------------------------------------------------------
-- 3. Notes, Media Attachments, Conflict Copies & AI Extractions
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  title TEXT,
  body TEXT NOT NULL DEFAULT '',
  transcript TEXT,
  summary TEXT,
  capture_type TEXT NOT NULL DEFAULT 'text',
  ai_enabled INTEGER NOT NULL DEFAULT 1,
  ai_status TEXT NOT NULL DEFAULT 'none',
  ai_error_code TEXT,
  conflict_copy_body TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  sync_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notes_user_updated ON notes (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_notes_user_sync_seq ON notes (user_id, sync_seq);
CREATE INDEX IF NOT EXISTS idx_notes_user_deleted_pinned ON notes (user_id, deleted_at, pinned, updated_at);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL,
  credits_delta INTEGER NOT NULL,
  monthly_delta INTEGER NOT NULL DEFAULT 0,
  topup_delta INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER,
  output_tokens INTEGER,
  voice_seconds INTEGER,
  model_id TEXT,
  estimated_cost_usd REAL,
  note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'reserved',
  idempotency_key TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_user_created ON credit_ledger (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_user_note ON credit_ledger (user_id, note_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_ledger_user_idempotency ON credit_ledger (user_id, idempotency_key);

CREATE TABLE IF NOT EXISTS note_attachments (
  id TEXT PRIMARY KEY NOT NULL,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  upload_status TEXT NOT NULL DEFAULT 'pending',
  duration_seconds INTEGER,
  width_px INTEGER,
  height_px INTEGER,
  page_count INTEGER,
  extracted_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_note_attachments_user_note ON note_attachments (user_id, note_id);
CREATE INDEX IF NOT EXISTS idx_note_attachments_user_status ON note_attachments (user_id, upload_status);

CREATE TABLE IF NOT EXISTS note_conflict_copies (
  id TEXT PRIMARY KEY NOT NULL,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  base_version INTEGER NOT NULL,
  server_version INTEGER NOT NULL,
  title TEXT,
  body TEXT NOT NULL,
  client_updated_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_note_conflict_copies_user_note ON note_conflict_copies (user_id, note_id, created_at);

CREATE TABLE IF NOT EXISTS ai_extractions (
  id TEXT PRIMARY KEY NOT NULL,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL DEFAULT 'text_extract',
  status TEXT NOT NULL DEFAULT 'queued',
  credits_charged INTEGER NOT NULL DEFAULT 0,
  model_id TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  items_created INTEGER NOT NULL DEFAULT 0,
  items_updated INTEGER NOT NULL DEFAULT 0,
  items_dismissed INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  raw_output_json TEXT,
  error_code TEXT,
  ledger_id TEXT REFERENCES credit_ledger(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_extractions_user_note ON ai_extractions (user_id, note_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_extractions_user_created ON ai_extractions (user_id, created_at);

-- ---------------------------------------------------------------------------
-- 4. Tasks & Subtasks
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'todo',
  priority TEXT NOT NULL DEFAULT 'medium',
  due_at TEXT,
  scheduled_start_at TEXT,
  scheduled_end_at TEXT,
  estimated_minutes INTEGER,
  source_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
  source_quote TEXT,
  embedded_note TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  sync_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_user_status_due ON tasks (user_id, status, due_at);
CREATE INDEX IF NOT EXISTS idx_tasks_user_sync_seq ON tasks (user_id, sync_seq);
CREATE INDEX IF NOT EXISTS idx_tasks_user_source_note ON tasks (user_id, source_note_id);

CREATE TABLE IF NOT EXISTS subtasks (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  sync_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_subtasks_user_task ON subtasks (user_id, task_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_subtasks_user_sync_seq ON subtasks (user_id, sync_seq);

-- ---------------------------------------------------------------------------
-- 5. Calendar Connections, Events & In Mind Items
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS calendar_connections (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL,
  external_account_email TEXT,
  external_calendar_id TEXT NOT NULL DEFAULT 'primary',
  calendar_name TEXT,
  access_token_encrypted TEXT NOT NULL,
  refresh_token_encrypted TEXT,
  token_expires_at TEXT,
  sync_token TEXT,
  watch_channel_id TEXT,
  watch_resource_id TEXT,
  watch_channel_token_hash TEXT,
  watch_expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  last_synced_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_calendar_connections_user_provider ON calendar_connections (user_id, provider_id);
CREATE INDEX IF NOT EXISTS idx_calendar_connections_watch_channel ON calendar_connections (watch_channel_id);

CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  connection_id TEXT REFERENCES calendar_connections(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  location TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed',
  sync_status TEXT NOT NULL DEFAULT 'local_only',
  provider_id TEXT,
  external_calendar_id TEXT,
  external_event_id TEXT,
  external_etag TEXT,
  recurrence_rule TEXT,
  source_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
  source_quote TEXT,
  reminder_minutes_before INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  sync_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_calendar_events_user_range ON calendar_events (user_id, start_at, end_at);
CREATE INDEX IF NOT EXISTS idx_calendar_events_user_sync_seq ON calendar_events (user_id, sync_seq);
CREATE INDEX IF NOT EXISTS idx_calendar_events_user_external ON calendar_events (user_id, provider_id, external_event_id);
CREATE INDEX IF NOT EXISTS idx_calendar_events_user_source_note ON calendar_events (user_id, source_note_id);

CREATE TABLE IF NOT EXISTS in_mind_items (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  context TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  nudge_interval_days INTEGER NOT NULL DEFAULT 3,
  next_nudge_at TEXT,
  nudge_count INTEGER NOT NULL DEFAULT 0,
  ignored_nudge_count INTEGER NOT NULL DEFAULT 0,
  source_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
  source_quote TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  sync_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_in_mind_items_user_status_nudge ON in_mind_items (user_id, status, next_nudge_at);
CREATE INDEX IF NOT EXISTS idx_in_mind_items_user_sync_seq ON in_mind_items (user_id, sync_seq);
CREATE INDEX IF NOT EXISTS idx_in_mind_items_user_source_note ON in_mind_items (user_id, source_note_id);

-- ---------------------------------------------------------------------------
-- 6. Tags & Note-Tag Associations
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_user_slug ON tags (user_id, slug);

CREATE TABLE IF NOT EXISTS note_tags (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  PRIMARY KEY (note_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_note_tags_user_tag ON note_tags (user_id, tag_id);
CREATE INDEX IF NOT EXISTS idx_note_tags_user_note ON note_tags (user_id, note_id);

-- ---------------------------------------------------------------------------
-- 7. Notifications, Notification Jobs & Push Subscriptions
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  deep_link TEXT,
  read_at TEXT,
  dismissed_at TEXT,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications (user_id, read_at, created_at);

CREATE TABLE IF NOT EXISTS notification_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  scheduled_for_utc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT,
  last_error TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notification_jobs_user_status_sched ON notification_jobs (user_id, status, scheduled_for_utc);
CREATE INDEX IF NOT EXISTS idx_notification_jobs_status_sched ON notification_jobs (status, scheduled_for_utc);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  channel_type TEXT NOT NULL DEFAULT 'web_push',
  endpoint TEXT NOT NULL,
  p256dh_key TEXT,
  auth_key TEXT,
  device_label TEXT,
  user_agent TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subscriptions_user_endpoint ON push_subscriptions (user_id, endpoint);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_status ON push_subscriptions (user_id, status);

-- ---------------------------------------------------------------------------
-- 8. Offline Delta Sync Log & User Cursors
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS sync_mutations_log (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  mutation_id TEXT NOT NULL,
  client_id TEXT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  op TEXT NOT NULL,
  status TEXT NOT NULL,
  result_version INTEGER,
  sync_seq INTEGER NOT NULL DEFAULT 0,
  processed_at TEXT NOT NULL,
  PRIMARY KEY (user_id, mutation_id)
);
CREATE INDEX IF NOT EXISTS idx_sync_mutations_log_user_seq ON sync_mutations_log (user_id, sync_seq);

CREATE TABLE IF NOT EXISTS user_sync_cursors (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  current_seq INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- 9. Full-Text Search (SQLite FTS5 with Spanish diacritic folding, ADR-008)
-- ---------------------------------------------------------------------------

CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
  entity_id UNINDEXED,
  user_id UNINDEXED,
  entity_type UNINDEXED,
  title,
  body,
  transcript,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS notes_fts_insert
AFTER INSERT ON notes
WHEN NEW.deleted_at IS NULL
BEGIN
  INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
  VALUES (
    NEW.id,
    NEW.user_id,
    'note',
    COALESCE(NEW.title, ''),
    COALESCE(NEW.body, ''),
    COALESCE(NEW.transcript, '')
  );
END;

CREATE TRIGGER IF NOT EXISTS notes_fts_update
AFTER UPDATE OF title, body, transcript, deleted_at ON notes
BEGIN
  DELETE FROM search_fts
  WHERE entity_id = OLD.id AND entity_type = 'note';

  INSERT INTO search_fts (entity_id, user_id, entity_type, title, body, transcript)
  SELECT
    NEW.id,
    NEW.user_id,
    'note',
    COALESCE(NEW.title, ''),
    COALESCE(NEW.body, ''),
    COALESCE(NEW.transcript, '')
  WHERE NEW.deleted_at IS NULL;
END;

CREATE TRIGGER IF NOT EXISTS notes_fts_delete
AFTER DELETE ON notes
BEGIN
  DELETE FROM search_fts
  WHERE entity_id = OLD.id AND entity_type = 'note';
END;

-- ---------------------------------------------------------------------------
-- 10. Idempotent default plan definitions (ADR-003)
-- ---------------------------------------------------------------------------

INSERT OR IGNORE INTO plan_definitions (
  code,
  monthly_credits,
  max_storage_mb,
  max_calendars,
  max_voice_seconds_per_note,
  created_at,
  updated_at
) VALUES
  ('beta_free', 100, 150, 1, 300, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('pro', 2000, 5120, 5, 300, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z');
