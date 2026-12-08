import {
  type ApiErrorCode,
  type CreateNoteInput,
  CreateNoteInputSchema,
  type Note,
  type NoteAiStatus,
  type NoteAttachment,
  type NoteCaptureType,
  type UpdateNoteInput,
  UpdateNoteInputSchema,
  normalizeTagSlug,
} from '@cedar/domain';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { type CedarDb, createDb } from '../../db/client';
import {
  creditBalances,
  noteAttachments,
  noteTags,
  notes,
  tags,
  user as userTable,
} from '../../db/schema';
import { chunkArray } from '../../lib/d1-utils';

export class NotesError extends Error {
  readonly code: ApiErrorCode;
  readonly status: ContentfulStatusCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ApiErrorCode,
    status: ContentfulStatusCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'NotesError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface NotesServiceDeps {
  d1: D1Database;
  mediaBucket?: R2Bucket;
  now?: () => Date;
}

export interface ListNotesOptions {
  includeArchived?: boolean;
  limit?: number;
  cursor?: string;
}

export interface ListNotesResult {
  notes: Note[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface DeleteNoteResult {
  deleted: true;
  syncSeq: number;
}

const DEFAULT_LIST_LIMIT = 30;
const MAX_LIST_LIMIT = 100;

const NotesCursorPayloadSchema = z.object({
  p: z.union([z.literal(0), z.literal(1)]),
  u: z.string().min(1),
  i: z.string().min(1),
});

type NotesCursorPayload = z.infer<typeof NotesCursorPayloadSchema>;

interface RawNoteRow {
  id: string;
  user_id: string;
  title: string | null;
  body: string;
  transcript: string | null;
  summary: string | null;
  capture_type: NoteCaptureType;
  ai_enabled: number | boolean;
  ai_status: NoteAiStatus;
  ai_error_code: ApiErrorCode | null;
  conflict_copy_body: string | null;
  pinned: number | boolean;
  archived: number | boolean;
  version: number;
  sync_seq: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

function encodeBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(encoded: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    return null;
  }
  const padded = encoded
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(encoded.length / 4) * 4, '=');
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

function encodeCursor(note: Pick<Note, 'pinned' | 'updatedAt' | 'id'>): string {
  const payload: NotesCursorPayload = {
    p: note.pinned ? 1 : 0,
    u: note.updatedAt,
    i: note.id,
  };
  return encodeBase64Url(JSON.stringify(payload));
}

function decodeCursor(rawCursor: string): NotesCursorPayload {
  const decoded = decodeBase64Url(rawCursor);
  if (decoded === null) {
    throw new NotesError('VALIDATION_ERROR', 400, 'Invalid pagination cursor');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(decoded);
  } catch {
    throw new NotesError('VALIDATION_ERROR', 400, 'Invalid pagination cursor');
  }

  const validated = NotesCursorPayloadSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new NotesError('VALIDATION_ERROR', 400, 'Invalid pagination cursor');
  }
  return validated.data;
}

function getCurrentPeriodYm(now: Date): string {
  return now.toISOString().slice(0, 7);
}

function normalizeTagSlugs(rawSlugs: readonly string[] | undefined): string[] {
  if (!rawSlugs || rawSlugs.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of rawSlugs) {
    const slug = normalizeTagSlug(raw);
    if (slug.length > 0 && !seen.has(slug)) {
      seen.add(slug);
      normalized.push(slug);
    }
  }
  return normalized;
}

function mapDrizzleNoteRow(
  row: typeof notes.$inferSelect,
  extras?: { tagSlugs?: string[]; attachments?: NoteAttachment[] },
): Note {
  const mapped: Note = {
    id: row.id,
    userId: row.userId,
    title: row.title,
    body: row.body,
    transcript: row.transcript,
    summary: row.summary,
    captureType: row.captureType,
    aiEnabled: row.aiEnabled,
    aiStatus: row.aiStatus,
    aiErrorCode: row.aiErrorCode,
    conflictCopyBody: row.conflictCopyBody,
    pinned: row.pinned,
    archived: row.archived,
    version: row.version,
    syncSeq: row.syncSeq,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
  if (extras?.tagSlugs !== undefined) {
    mapped.tagSlugs = extras.tagSlugs;
  }
  if (extras?.attachments !== undefined) {
    mapped.attachments = extras.attachments;
  }
  return mapped;
}

function mapRawNoteRow(
  row: RawNoteRow,
  extras?: { tagSlugs?: string[]; attachments?: NoteAttachment[] },
): Note {
  const mapped: Note = {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    body: row.body,
    transcript: row.transcript,
    summary: row.summary,
    captureType: row.capture_type,
    aiEnabled: Boolean(row.ai_enabled),
    aiStatus: row.ai_status,
    aiErrorCode: row.ai_error_code,
    conflictCopyBody: row.conflict_copy_body,
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    version: Number(row.version),
    syncSeq: Number(row.sync_seq),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
  if (extras?.tagSlugs !== undefined) {
    mapped.tagSlugs = extras.tagSlugs;
  }
  if (extras?.attachments !== undefined) {
    mapped.attachments = extras.attachments;
  }
  return mapped;
}

function mapAttachmentRow(row: typeof noteAttachments.$inferSelect): NoteAttachment {
  return {
    id: row.id,
    noteId: row.noteId,
    userId: row.userId,
    kind: row.kind,
    mimeType: row.mimeType,
    fileName: row.fileName,
    sizeBytes: row.sizeBytes,
    r2Key: row.r2Key,
    uploadStatus: row.uploadStatus,
    durationSeconds: row.durationSeconds,
    widthPx: row.widthPx,
    heightPx: row.heightPx,
    pageCount: row.pageCount,
    extractedText: row.extractedText,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class NotesService {
  private readonly d1: D1Database;
  private readonly db: CedarDb;
  private readonly mediaBucket?: R2Bucket;
  private readonly now: () => Date;

  constructor(deps: NotesServiceDeps) {
    this.d1 = deps.d1;
    this.db = createDb(deps.d1);
    this.mediaBucket = deps.mediaBucket;
    this.now = deps.now ?? (() => new Date());
  }

  async listNotes(userId: string, options: ListNotesOptions = {}): Promise<ListNotesResult> {
    const includeArchived = options.includeArchived ?? false;
    const rawLimit = options.limit ?? DEFAULT_LIST_LIMIT;
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_LIST_LIMIT) {
      throw new NotesError(
        'VALIDATION_ERROR',
        400,
        `limit must be an integer between 1 and ${MAX_LIST_LIMIT}`,
      );
    }

    const conditions = [eq(notes.userId, userId), isNull(notes.deletedAt)];
    if (!includeArchived) {
      conditions.push(eq(notes.archived, false));
    }

    if (options.cursor !== undefined && options.cursor.length > 0) {
      const cursor = decodeCursor(options.cursor);
      conditions.push(
        sql`(${notes.pinned} < ${cursor.p} OR (${notes.pinned} = ${cursor.p} AND (${notes.updatedAt} < ${cursor.u} OR (${notes.updatedAt} = ${cursor.u} AND ${notes.id} < ${cursor.i}))))`,
      );
    }

    const rows = await this.db
      .select()
      .from(notes)
      .where(and(...conditions))
      .orderBy(desc(notes.pinned), desc(notes.updatedAt), desc(notes.id))
      .limit(rawLimit + 1);

    const hasMore = rows.length > rawLimit;
    const pageRows = hasMore ? rows.slice(0, rawLimit) : rows;
    const tagMap = await this.loadTagSlugsForNotes(
      userId,
      pageRows.map((row) => row.id),
    );

    const mappedNotes = pageRows.map((row) =>
      mapDrizzleNoteRow(row, { tagSlugs: tagMap.get(row.id) ?? [] }),
    );
    const lastNote = mappedNotes[mappedNotes.length - 1];
    const nextCursor = hasMore && lastNote ? encodeCursor(lastNote) : null;

    return {
      notes: mappedNotes,
      nextCursor,
      hasMore,
    };
  }

  async getNoteById(userId: string, noteId: string): Promise<Note | null> {
    const [row] = await this.db
      .select()
      .from(notes)
      .where(and(eq(notes.id, noteId), eq(notes.userId, userId), isNull(notes.deletedAt)))
      .limit(1);

    if (!row) {
      return null;
    }

    const [attachmentRows, tagMap] = await Promise.all([
      this.db
        .select()
        .from(noteAttachments)
        .where(
          and(
            eq(noteAttachments.noteId, noteId),
            eq(noteAttachments.userId, userId),
            isNull(noteAttachments.deletedAt),
          ),
        )
        .orderBy(asc(noteAttachments.createdAt), asc(noteAttachments.id)),
      this.loadTagSlugsForNotes(userId, [noteId]),
    ]);

    return mapDrizzleNoteRow(row, {
      attachments: attachmentRows.map(mapAttachmentRow),
      tagSlugs: tagMap.get(noteId) ?? [],
    });
  }

  async createNote(userId: string, rawInput: CreateNoteInput): Promise<Note> {
    const parsed = CreateNoteInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new NotesError('VALIDATION_ERROR', 400, 'Invalid note payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;
    const nowIso = this.now().toISOString();
    const noteId = input.id ?? crypto.randomUUID();

    if (input.id !== undefined) {
      const existing = await this.d1
        .prepare('SELECT id FROM notes WHERE id = ? LIMIT 1')
        .bind(noteId)
        .first<{ id: string }>();
      if (existing) {
        throw new NotesError('CONFLICT', 409, 'A note with this id already exists');
      }
    }

    let defaultAiEnabled = true;
    if (input.aiEnabled === undefined) {
      const [userRow] = await this.db
        .select({ defaultAiEnabled: userTable.defaultAiEnabled })
        .from(userTable)
        .where(eq(userTable.id, userId))
        .limit(1);
      if (userRow) {
        defaultAiEnabled = userRow.defaultAiEnabled;
      }
    }

    const aiEnabled = input.aiEnabled ?? defaultAiEnabled;
    const title = input.title ?? null;
    const captureType = input.captureType ?? 'text';
    const pinned = input.pinned ?? false;
    const normalizedSlugs = normalizeTagSlugs(input.tagSlugs);

    const statements: D1PreparedStatement[] = [
      this.prepareBumpSyncCursor(userId, nowIso),
      this.d1
        .prepare(
          `INSERT INTO notes (
             id, user_id, title, body, transcript, summary, capture_type,
             ai_enabled, ai_status, ai_error_code, conflict_copy_body,
             pinned, archived, version, sync_seq, created_at, updated_at, deleted_at
           ) VALUES (
             ?, ?, ?, ?, NULL, NULL, ?,
             ?, 'none', NULL, NULL,
             ?, 0, 1,
             (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
             ?, ?, NULL
           )
           RETURNING
             id, user_id, title, body, transcript, summary, capture_type,
             ai_enabled, ai_status, ai_error_code, conflict_copy_body,
             pinned, archived, version, sync_seq, created_at, updated_at, deleted_at`,
        )
        .bind(
          noteId,
          userId,
          title,
          input.body,
          captureType,
          aiEnabled ? 1 : 0,
          pinned ? 1 : 0,
          userId,
          nowIso,
          nowIso,
        ),
    ];

    this.appendTagSyncStatements(statements, userId, noteId, normalizedSlugs, nowIso, false);

    const results = await this.d1.batch(statements);
    const insertedRow = results[1]?.results[0] as RawNoteRow | undefined;
    if (!insertedRow) {
      throw new NotesError('INTERNAL_ERROR', 500, 'Failed to create note');
    }

    return mapRawNoteRow(insertedRow, {
      tagSlugs: normalizedSlugs,
      attachments: [],
    });
  }

  async updateNote(userId: string, noteId: string, rawInput: UpdateNoteInput): Promise<Note> {
    const parsed = UpdateNoteInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new NotesError('VALIDATION_ERROR', 400, 'Invalid note update payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;

    const [existing] = await this.db
      .select()
      .from(notes)
      .where(and(eq(notes.id, noteId), eq(notes.userId, userId), isNull(notes.deletedAt)))
      .limit(1);

    if (!existing) {
      throw new NotesError('NOT_FOUND', 404, 'Note not found');
    }

    if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
      throw new NotesError('CONFLICT', 409, 'Note version conflict', {
        expectedVersion: input.expectedVersion,
        currentVersion: existing.version,
      });
    }

    const nowIso = this.now().toISOString();
    const nextTitle = input.title !== undefined ? input.title : existing.title;
    const nextBody = input.body !== undefined ? input.body : existing.body;
    const nextTranscript = input.transcript !== undefined ? input.transcript : existing.transcript;
    const nextAiEnabled = input.aiEnabled !== undefined ? input.aiEnabled : existing.aiEnabled;
    const nextPinned = input.pinned !== undefined ? input.pinned : existing.pinned;
    const nextArchived = input.archived !== undefined ? input.archived : existing.archived;

    const replacingTags = input.tagSlugs !== undefined;
    const normalizedSlugs = replacingTags ? normalizeTagSlugs(input.tagSlugs) : undefined;
    const noteGuardSql =
      input.expectedVersion !== undefined
        ? 'EXISTS (SELECT 1 FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND version = ?)'
        : 'EXISTS (SELECT 1 FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL)';
    const noteGuardParams: unknown[] =
      input.expectedVersion !== undefined
        ? [noteId, userId, input.expectedVersion]
        : [noteId, userId];

    // Gate cursor bump and tag writes on the exact optimistic-lock predicate BEFORE bumping
    // `notes.version` so a 409 CONFLICT / 404 NOT_FOUND race leaves D1 completely untouched.
    const statements: D1PreparedStatement[] = [
      this.d1
        .prepare(
          `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
           SELECT ?, 1, ?
           WHERE ${noteGuardSql}
           ON CONFLICT(user_id) DO UPDATE SET
             current_seq = user_sync_cursors.current_seq + 1,
             updated_at = excluded.updated_at`,
        )
        .bind(userId, nowIso, ...noteGuardParams),
    ];

    if (replacingTags && normalizedSlugs !== undefined) {
      this.appendConditionalTagSyncStatements(
        statements,
        userId,
        noteId,
        normalizedSlugs,
        nowIso,
        noteGuardSql,
        noteGuardParams,
      );
    }

    const updateStmtIdx = statements.length;
    if (input.expectedVersion !== undefined) {
      statements.push(
        this.d1
          .prepare(
            `UPDATE notes
             SET title = ?,
                 body = ?,
                 transcript = ?,
                 ai_enabled = ?,
                 pinned = ?,
                 archived = ?,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND version = ?
             RETURNING
               id, user_id, title, body, transcript, summary, capture_type,
               ai_enabled, ai_status, ai_error_code, conflict_copy_body,
               pinned, archived, version, sync_seq, created_at, updated_at, deleted_at`,
          )
          .bind(
            nextTitle,
            nextBody,
            nextTranscript,
            nextAiEnabled ? 1 : 0,
            nextPinned ? 1 : 0,
            nextArchived ? 1 : 0,
            userId,
            nowIso,
            noteId,
            userId,
            input.expectedVersion,
          ),
      );
    } else {
      statements.push(
        this.d1
          .prepare(
            `UPDATE notes
             SET title = ?,
                 body = ?,
                 transcript = ?,
                 ai_enabled = ?,
                 pinned = ?,
                 archived = ?,
                 version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL
             RETURNING
               id, user_id, title, body, transcript, summary, capture_type,
               ai_enabled, ai_status, ai_error_code, conflict_copy_body,
               pinned, archived, version, sync_seq, created_at, updated_at, deleted_at`,
          )
          .bind(
            nextTitle,
            nextBody,
            nextTranscript,
            nextAiEnabled ? 1 : 0,
            nextPinned ? 1 : 0,
            nextArchived ? 1 : 0,
            userId,
            nowIso,
            noteId,
            userId,
          ),
      );
    }

    const results = await this.d1.batch(statements);
    const updatedRow = results[updateStmtIdx]?.results[0] as RawNoteRow | undefined;
    if (!updatedRow) {
      throw new NotesError(
        input.expectedVersion !== undefined ? 'CONFLICT' : 'NOT_FOUND',
        input.expectedVersion !== undefined ? 409 : 404,
        input.expectedVersion !== undefined ? 'Note version conflict' : 'Note not found',
      );
    }

    const [attachmentRows, tagMap] = await Promise.all([
      this.db
        .select()
        .from(noteAttachments)
        .where(
          and(
            eq(noteAttachments.noteId, noteId),
            eq(noteAttachments.userId, userId),
            isNull(noteAttachments.deletedAt),
          ),
        )
        .orderBy(asc(noteAttachments.createdAt), asc(noteAttachments.id)),
      replacingTags ? Promise.resolve(null) : this.loadTagSlugsForNotes(userId, [noteId]),
    ]);

    return mapRawNoteRow(updatedRow, {
      attachments: attachmentRows.map(mapAttachmentRow),
      tagSlugs: normalizedSlugs ?? tagMap?.get(noteId) ?? [],
    });
  }

  async deleteNote(userId: string, noteId: string): Promise<DeleteNoteResult> {
    const [existing] = await this.db
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.id, noteId), eq(notes.userId, userId), isNull(notes.deletedAt)))
      .limit(1);

    if (!existing) {
      throw new NotesError('NOT_FOUND', 404, 'Note not found');
    }

    const activeAttachments = await this.db
      .select({
        r2Key: noteAttachments.r2Key,
        sizeBytes: noteAttachments.sizeBytes,
        uploadStatus: noteAttachments.uploadStatus,
      })
      .from(noteAttachments)
      .where(
        and(
          eq(noteAttachments.noteId, noteId),
          eq(noteAttachments.userId, userId),
          isNull(noteAttachments.deletedAt),
        ),
      );

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const targetPeriodYm = await this.findTargetCreditBalancePeriod(
      userId,
      getCurrentPeriodYm(nowDate),
    );

    const statements: D1PreparedStatement[] = [];

    // Reclaim counted storage bytes atomically BEFORE marking attachments deleted.
    if (targetPeriodYm !== null && activeAttachments.length > 0) {
      statements.push(
        this.d1
          .prepare(
            `UPDATE credit_balances
             SET storage_bytes_used = MAX(
                   0,
                   storage_bytes_used - COALESCE((
                     SELECT SUM(size_bytes)
                     FROM note_attachments
                     WHERE note_id = ?
                       AND user_id = ?
                       AND deleted_at IS NULL
                       AND upload_status IN ('uploaded', 'processed')
                   ), 0)
                 ),
                 updated_at = ?
             WHERE user_id = ? AND period_ym = ?`,
          )
          .bind(noteId, userId, nowIso, userId, targetPeriodYm),
      );
    }

    statements.push(
      this.d1
        .prepare(
          `UPDATE note_attachments
           SET deleted_at = ?, updated_at = ?
           WHERE note_id = ? AND user_id = ? AND deleted_at IS NULL`,
        )
        .bind(nowIso, nowIso, noteId, userId),
    );

    statements.push(this.prepareBumpSyncCursor(userId, nowIso));

    const noteDeleteIdx = statements.length;
    statements.push(
      this.d1
        .prepare(
          `UPDATE notes
           SET deleted_at = ?,
               updated_at = ?,
               version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?)
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL
           RETURNING sync_seq`,
        )
        .bind(nowIso, nowIso, userId, noteId, userId),
    );

    const batchResults = await this.d1.batch(statements);
    const deletedRow = batchResults[noteDeleteIdx]?.results[0] as { sync_seq: number } | undefined;
    if (!deletedRow) {
      throw new NotesError('NOT_FOUND', 404, 'Note not found');
    }

    const r2Keys = activeAttachments.map((item) => item.r2Key);
    if (this.mediaBucket && r2Keys.length > 0) {
      await this.mediaBucket.delete(r2Keys);
    }

    return {
      deleted: true,
      syncSeq: Number(deletedRow.sync_seq),
    };
  }

  private prepareBumpSyncCursor(userId: string, nowIso: string): D1PreparedStatement {
    return this.d1
      .prepare(
        `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
         VALUES (?, 1, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           current_seq = user_sync_cursors.current_seq + 1,
           updated_at = excluded.updated_at
         RETURNING current_seq`,
      )
      .bind(userId, nowIso);
  }

  private appendConditionalTagSyncStatements(
    statements: D1PreparedStatement[],
    userId: string,
    noteId: string,
    slugs: readonly string[],
    nowIso: string,
    noteGuardSql: string,
    noteGuardParams: readonly unknown[],
  ): void {
    statements.push(
      this.d1
        .prepare(`DELETE FROM note_tags WHERE note_id = ? AND user_id = ? AND ${noteGuardSql}`)
        .bind(noteId, userId, ...noteGuardParams),
    );

    for (const slug of slugs) {
      const candidateTagId = crypto.randomUUID();
      statements.push(
        this.d1
          .prepare(
            `INSERT INTO tags (id, user_id, name, slug, created_at, updated_at, deleted_at)
             SELECT ?, ?, ?, ?, ?, ?, NULL
             WHERE ${noteGuardSql}
             ON CONFLICT(user_id, slug) DO UPDATE SET
               deleted_at = NULL,
               updated_at = excluded.updated_at`,
          )
          .bind(candidateTagId, userId, slug, slug, nowIso, nowIso, ...noteGuardParams),
      );
      statements.push(
        this.d1
          .prepare(
            `INSERT OR IGNORE INTO note_tags (note_id, tag_id, user_id, source, created_at)
             SELECT ?, id, ?, 'manual', ?
             FROM tags
             WHERE user_id = ? AND slug = ? AND ${noteGuardSql}`,
          )
          .bind(noteId, userId, nowIso, userId, slug, ...noteGuardParams),
      );
    }
  }

  private appendTagSyncStatements(
    statements: D1PreparedStatement[],
    userId: string,
    noteId: string,
    slugs: readonly string[],
    nowIso: string,
    clearExisting: boolean,
  ): void {
    if (clearExisting) {
      statements.push(
        this.d1
          .prepare('DELETE FROM note_tags WHERE note_id = ? AND user_id = ?')
          .bind(noteId, userId),
      );
    }

    for (const slug of slugs) {
      const candidateTagId = crypto.randomUUID();
      statements.push(
        this.d1
          .prepare(
            `INSERT INTO tags (id, user_id, name, slug, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, ?, ?, ?, NULL)
             ON CONFLICT(user_id, slug) DO UPDATE SET
               deleted_at = NULL,
               updated_at = excluded.updated_at`,
          )
          .bind(candidateTagId, userId, slug, slug, nowIso, nowIso),
      );
      statements.push(
        this.d1
          .prepare(
            `INSERT OR IGNORE INTO note_tags (note_id, tag_id, user_id, source, created_at)
             SELECT ?, id, ?, 'manual', ?
             FROM tags
             WHERE user_id = ? AND slug = ?`,
          )
          .bind(noteId, userId, nowIso, userId, slug),
      );
    }
  }

  private async loadTagSlugsForNotes(
    userId: string,
    noteIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (noteIds.length === 0) {
      return result;
    }

    for (const noteIdChunk of chunkArray(noteIds)) {
      const rows = await this.db
        .select({
          noteId: noteTags.noteId,
          slug: tags.slug,
        })
        .from(noteTags)
        .innerJoin(tags, eq(tags.id, noteTags.tagId))
        .where(
          and(
            eq(noteTags.userId, userId),
            eq(tags.userId, userId),
            inArray(noteTags.noteId, noteIdChunk),
            isNull(tags.deletedAt),
          ),
        )
        .orderBy(asc(tags.slug));

      for (const row of rows) {
        const existing = result.get(row.noteId);
        if (existing) {
          existing.push(row.slug);
        } else {
          result.set(row.noteId, [row.slug]);
        }
      }
    }
    return result;
  }

  private async findTargetCreditBalancePeriod(
    userId: string,
    currentPeriodYm: string,
  ): Promise<string | null> {
    const [currentRow] = await this.db
      .select({ periodYm: creditBalances.periodYm })
      .from(creditBalances)
      .where(and(eq(creditBalances.userId, userId), eq(creditBalances.periodYm, currentPeriodYm)))
      .limit(1);
    if (currentRow) {
      return currentRow.periodYm;
    }

    const [latestRow] = await this.db
      .select({ periodYm: creditBalances.periodYm })
      .from(creditBalances)
      .where(eq(creditBalances.userId, userId))
      .orderBy(desc(creditBalances.periodYm))
      .limit(1);

    return latestRow?.periodYm ?? null;
  }
}

export function createNotesService(deps: NotesServiceDeps): NotesService {
  return new NotesService(deps);
}
