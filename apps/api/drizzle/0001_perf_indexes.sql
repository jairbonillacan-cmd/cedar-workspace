-- Cedar composite performance indexes for Cron watch renewal,
-- daily in-mind nudge cap counting, and calendar range overlap queries.

CREATE INDEX IF NOT EXISTS idx_calendar_connections_watch_renewal
  ON calendar_connections (provider_id, status, deleted_at, watch_expires_at);

CREATE INDEX IF NOT EXISTS idx_notification_jobs_user_kind_status_sent
  ON notification_jobs (user_id, kind, status, sent_at);

CREATE INDEX IF NOT EXISTS idx_calendar_events_user_end
  ON calendar_events (user_id, deleted_at, end_at, start_at);
