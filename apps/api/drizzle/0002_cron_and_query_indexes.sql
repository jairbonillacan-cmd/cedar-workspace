-- Cedar cron, query, and external-event uniqueness indexes (D1 / SQLite)

-- ---------------------------------------------------------------------------
-- 1. Safe deduplication of active external calendar events before adding
--    the partial unique constraint (keeps the most recently updated row).
-- ---------------------------------------------------------------------------

UPDATE calendar_events
SET deleted_at = updated_at
WHERE id IN (
  SELECT id
  FROM (
    SELECT
      id,
      ROW_NUMBER() OVER (
        PARTITION BY user_id, connection_id, provider_id, external_event_id
        ORDER BY updated_at DESC, created_at DESC, id DESC
      ) AS rn
    FROM calendar_events
    WHERE connection_id IS NOT NULL
      AND provider_id IS NOT NULL
      AND external_event_id IS NOT NULL
      AND deleted_at IS NULL
  )
  WHERE rn > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_events_user_conn_external_unique
  ON calendar_events (user_id, connection_id, provider_id, external_event_id)
  WHERE provider_id IS NOT NULL AND external_event_id IS NOT NULL AND deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- 2. Cron & hot-path query indexes
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_credit_ledger_reserved_created
  ON credit_ledger (created_at)
  WHERE status = 'reserved' AND credits_delta < 0;

CREATE INDEX IF NOT EXISTS idx_note_attachments_pending_created
  ON note_attachments (created_at)
  WHERE deleted_at IS NULL AND upload_status = 'pending';

CREATE INDEX IF NOT EXISTS idx_notes_ai_processing_updated
  ON notes (updated_at)
  WHERE ai_status = 'processing' AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_user_active_order
  ON tasks (user_id, sort_order, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_notification_jobs_user_entity_pending
  ON notification_jobs (user_id, entity_type, entity_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_ai_extractions_user_ledger
  ON ai_extractions (user_id, ledger_id);

CREATE INDEX IF NOT EXISTS idx_calendar_events_user_connection
  ON calendar_events (user_id, connection_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_calendar_events_user_recurrence
  ON calendar_events (user_id, start_at)
  WHERE deleted_at IS NULL AND recurrence_rule IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_user_visible_created
  ON notifications (user_id, created_at DESC, id DESC)
  WHERE deleted_at IS NULL AND dismissed_at IS NULL;
