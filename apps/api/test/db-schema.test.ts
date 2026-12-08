import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';

const EXPECTED_TABLES = [
  'user',
  'session',
  'account',
  'verification',
  'plan_definitions',
  'user_subscriptions',
  'credit_balances',
  'credit_ledger',
  'notes',
  'note_attachments',
  'note_conflict_copies',
  'ai_extractions',
  'tasks',
  'subtasks',
  'calendar_connections',
  'calendar_events',
  'in_mind_items',
  'tags',
  'note_tags',
  'notifications',
  'notification_jobs',
  'push_subscriptions',
  'sync_mutations_log',
  'user_sync_cursors',
  'search_fts',
] as const;

const EXPECTED_TRIGGERS = ['notes_fts_insert', 'notes_fts_update', 'notes_fts_delete'] as const;

const EXPECTED_PERF_INDEXES = [
  'idx_calendar_connections_watch_renewal',
  'idx_notification_jobs_user_kind_status_sent',
  'idx_calendar_events_user_end',
] as const;

interface PlanRow {
  code: string;
  monthly_credits: number;
  max_storage_mb: number;
  max_calendars: number;
  max_voice_seconds_per_note: number;
}

describe('Cedar D1 schema, initial migration, FTS5 triggers, and test-d1 shim', () => {
  const openDbs: TestD1Database[] = [];

  function openDb(): TestD1Database {
    const d1 = createTestD1();
    openDbs.push(d1);
    return d1;
  }

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('creates all expected domain, BetterAuth, sync, and FTS5 tables and triggers', async () => {
    const d1 = openDb();

    const tablesResult = await d1
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all<{ name: string }>();
    const tableNames = new Set(tablesResult.results.map((row) => row.name));

    for (const expectedTable of EXPECTED_TABLES) {
      expect(tableNames.has(expectedTable), `missing table: ${expectedTable}`).toBe(true);
    }

    const triggersResult = await d1
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
      .all<{ name: string }>();
    const triggerNames = new Set(triggersResult.results.map((row) => row.name));

    for (const expectedTrigger of EXPECTED_TRIGGERS) {
      expect(triggerNames.has(expectedTrigger), `missing trigger: ${expectedTrigger}`).toBe(true);
    }

    const indexesResult = await d1
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all<{ name: string }>();
    const indexNames = new Set(indexesResult.results.map((row) => row.name));

    for (const expectedIndex of EXPECTED_PERF_INDEXES) {
      expect(indexNames.has(expectedIndex), `missing index: ${expectedIndex}`).toBe(true);
    }

    // Re-executing 0001_perf_indexes.sql must be completely idempotent
    const migrationPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../drizzle/0001_perf_indexes.sql',
    );
    const perfSql = fs.readFileSync(migrationPath, 'utf8');
    await expect(d1.exec(perfSql)).resolves.toMatchObject({ count: 3 });
  });

  it('seeds beta_free and pro plan definitions with exact quota values', async () => {
    const d1 = openDb();

    const plansResult = await d1
      .prepare(
        `SELECT code, monthly_credits, max_storage_mb, max_calendars, max_voice_seconds_per_note
         FROM plan_definitions
         ORDER BY code ASC`,
      )
      .all<PlanRow>();

    expect(plansResult.success).toBe(true);
    expect(plansResult.results).toEqual([
      {
        code: 'beta_free',
        monthly_credits: 100,
        max_storage_mb: 150,
        max_calendars: 1,
        max_voice_seconds_per_note: 300,
      },
      {
        code: 'pro',
        monthly_credits: 2000,
        max_storage_mb: 5120,
        max_calendars: 5,
        max_voice_seconds_per_note: 300,
      },
    ]);
  });

  it('indexes notes in FTS5 with Spanish diacritic folding and removes soft-deleted notes', async () => {
    const d1 = openDb();
    const nowMs = Date.now();
    const nowIso = '2026-12-06T12:00:00.000Z';

    await d1
      .prepare(
        `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind('user-1', 'Test User', 'test@cedar.local', true, nowMs, nowMs)
      .run();

    await d1
      .prepare(
        `INSERT INTO notes (
           id, user_id, title, body, transcript, capture_type,
           ai_enabled, ai_status, version, sync_seq, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        'note-1',
        'user-1',
        'Reunión con médico',
        'Llevar análisis clínicos y receta de teléfono',
        'Confirmar consulta pediátrica mañana',
        'voice',
        true,
        'ready',
        1,
        1,
        nowIso,
        nowIso,
      )
      .run();

    // Accent-insensitive search across title, body, and transcript
    const matchReunion = await d1
      .prepare(
        `SELECT entity_id, user_id, entity_type
         FROM search_fts
         WHERE search_fts MATCH ? AND user_id = ?`,
      )
      .bind('reunion', 'user-1')
      .all<{ entity_id: string; user_id: string; entity_type: string }>();

    expect(matchReunion.results).toEqual([
      { entity_id: 'note-1', user_id: 'user-1', entity_type: 'note' },
    ]);

    const matchMedico = await d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('medico', 'user-1')
      .first<string>('entity_id');
    expect(matchMedico).toBe('note-1');

    const matchTranscript = await d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('pediatrica', 'user-1')
      .first<string>('entity_id');
    expect(matchTranscript).toBe('note-1');

    // Update note content and confirm FTS5 updates automatically
    await d1
      .prepare('UPDATE notes SET title = ?, updated_at = ? WHERE id = ?')
      .bind('Reunión con oftalmólogo', '2026-12-06T12:05:00.000Z', 'note-1')
      .run();

    const afterUpdateOld = await d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('medico', 'user-1')
      .all<{ entity_id: string }>();
    expect(afterUpdateOld.results).toHaveLength(0);

    const afterUpdateNew = await d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('oftalmologo', 'user-1')
      .all<{ entity_id: string }>();
    expect(afterUpdateNew.results).toEqual([{ entity_id: 'note-1' }]);

    // Soft-delete note -> must disappear from search_fts immediately
    await d1
      .prepare('UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ?')
      .bind('2026-12-06T12:10:00.000Z', '2026-12-06T12:10:00.000Z', 'note-1')
      .run();

    const afterSoftDelete = await d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('reunion', 'user-1')
      .all<{ entity_id: string }>();
    expect(afterSoftDelete.results).toHaveLength(0);

    // Restore soft-deleted note -> must re-appear in search_fts
    await d1
      .prepare('UPDATE notes SET deleted_at = NULL, updated_at = ? WHERE id = ?')
      .bind('2026-12-06T12:15:00.000Z', 'note-1')
      .run();

    const afterRestore = await d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('reunion', 'user-1')
      .all<{ entity_id: string }>();
    expect(afterRestore.results).toEqual([{ entity_id: 'note-1' }]);

    // Hard delete note -> trigger cleans search_fts
    await d1.prepare('DELETE FROM notes WHERE id = ?').bind('note-1').run();
    const afterHardDelete = await d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('reunion', 'user-1')
      .all<{ entity_id: string }>();
    expect(afterHardDelete.results).toHaveLength(0);
  });

  it('enforces foreign keys and supports D1 raw() with duplicate join columns and atomic batch()', async () => {
    const d1 = openDb();
    const nowMs = Date.now();
    const nowIso = '2026-12-06T12:00:00.000Z';

    // Foreign key constraint violation must reject orphan notes
    await expect(
      d1
        .prepare(
          `INSERT INTO notes (id, user_id, body, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind('orphan-note', 'missing-user', 'body', nowIso, nowIso)
        .run(),
    ).rejects.toThrow();

    // Atomic batch commit
    const batchResults = await d1.batch([
      d1
        .prepare(
          `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind('user-2', 'Batch User', 'batch@cedar.local', true, nowMs, nowMs),
      d1
        .prepare(
          `INSERT INTO notes (id, user_id, title, body, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind('note-2', 'user-2', 'Nota', 'Contenido', nowIso, nowIso),
      d1
        .prepare(
          `INSERT INTO tags (id, user_id, name, slug, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind('tag-1', 'user-2', 'Salud', 'salud', nowIso, nowIso),
      d1
        .prepare(
          `INSERT INTO note_tags (note_id, tag_id, user_id, source, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind('note-2', 'tag-1', 'user-2', 'manual', nowIso),
    ]);
    expect(batchResults).toHaveLength(4);
    expect(batchResults.every((r) => r.success)).toBe(true);

    // raw() must preserve duplicate column names across JOINs (required by Drizzle ORM)
    const rawWithHeaders = await d1
      .prepare(
        `SELECT notes.id, notes.title, tags.id, tags.slug
         FROM notes
         INNER JOIN note_tags ON note_tags.note_id = notes.id
         INNER JOIN tags ON tags.id = note_tags.tag_id
         WHERE notes.user_id = ?`,
      )
      .bind('user-2')
      .raw({ columnNames: true });

    expect(rawWithHeaders).toEqual([
      ['id', 'title', 'id', 'slug'],
      ['note-2', 'Nota', 'tag-1', 'salud'],
    ]);

    // Atomic batch rollback on error
    await expect(
      d1.batch([
        d1
          .prepare(
            `INSERT INTO tags (id, user_id, name, slug, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .bind('tag-rollback', 'user-2', 'Trabajo', 'trabajo', nowIso, nowIso),
        // Duplicate unique (user_id, slug) fails and must roll back tag-rollback too
        d1
          .prepare(
            `INSERT INTO tags (id, user_id, name, slug, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .bind('tag-dup', 'user-2', 'Salud 2', 'salud', nowIso, nowIso),
      ]),
    ).rejects.toThrow();

    const rolledBack = await d1
      .prepare('SELECT id FROM tags WHERE id = ?')
      .bind('tag-rollback')
      .first();
    expect(rolledBack).toBeNull();
  });
});
