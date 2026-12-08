import type { ApiErrorCode } from '@cedar/domain';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { type CedarDb, createDb } from '../../db/client';
import { calendarEvents, notes, tasks } from '../../db/schema';
import { chunkArray } from '../../lib/d1-utils';

export class SearchError extends Error {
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
    this.name = 'SearchError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export type SearchEntityType = 'note' | 'task' | 'event';

export interface SearchResultItem {
  entityId: string;
  entityType: SearchEntityType;
  title: string;
  snippet: string;
  updatedAt: string;
}

export interface SearchOptions {
  q: string;
  limit?: number;
  type?: SearchEntityType | 'all';
}

export interface SearchResponse {
  query: string;
  results: SearchResultItem[];
}

export interface SearchServiceDeps {
  d1: D1Database;
}

interface RawFtsCandidateRow {
  entity_id: string;
  entity_type: string;
  title: string | null;
  body: string | null;
  snippet: string | null;
  rank_score: number;
}

interface HydratedEntity {
  title: string;
  fallbackText: string;
  updatedAt: string;
}

const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 100;
const MAX_CANDIDATE_ROWS = 150;
const MAX_QUERY_LENGTH = 256;
const MAX_TOKEN_COUNT = 12;
const MAX_TOKEN_LENGTH = 64;
const MAX_FALLBACK_SNIPPET_LENGTH = 160;

const FTS5_RESERVED_OPERATORS = new Set(['AND', 'OR', 'NOT', 'NEAR']);

function normalizeFtsEntityType(rawType: string): SearchEntityType | null {
  if (rawType === 'note') {
    return 'note';
  }
  if (rawType === 'task') {
    return 'task';
  }
  if (rawType === 'event' || rawType === 'calendar_event') {
    return 'event';
  }
  return null;
}

function buildFallbackSnippet(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_FALLBACK_SNIPPET_LENGTH) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_FALLBACK_SNIPPET_LENGTH - 3).trimEnd()}...`;
}

/**
 * Safely transforms arbitrary user search input into an FTS5 `MATCH` expression.
 * Strips quotes, wildcards, column filters, parentheses, negation signs, and operators
 * so malformed or hostile queries never trigger SQLite FTS5 syntax errors or injection.
 */
export function sanitizeFts5Query(rawQuery: string): string | null {
  const trimmed = rawQuery.normalize('NFC').trim().slice(0, MAX_QUERY_LENGTH);
  if (trimmed.length === 0) {
    return null;
  }

  const rawTokens = trimmed.match(/[\p{L}\p{N}]+/gu);
  if (!rawTokens || rawTokens.length === 0) {
    return null;
  }

  const nonOperatorTokens = rawTokens.filter((token) => !FTS5_RESERVED_OPERATORS.has(token));
  const selected = nonOperatorTokens.length > 0 ? nonOperatorTokens : rawTokens;

  const clauses: string[] = [];
  for (const token of selected) {
    const clipped = token.slice(0, MAX_TOKEN_LENGTH);
    if (clipped.length === 0) {
      continue;
    }
    const escaped = clipped.replace(/"/g, '""');
    clauses.push(`"${escaped}"*`);
    if (clauses.length >= MAX_TOKEN_COUNT) {
      break;
    }
  }

  return clauses.length > 0 ? clauses.join(' ') : null;
}

export class SearchService {
  private readonly d1: D1Database;
  private readonly db: CedarDb;

  constructor(deps: SearchServiceDeps) {
    this.d1 = deps.d1;
    this.db = createDb(deps.d1);
  }

  async search(userId: string, options: SearchOptions): Promise<SearchResponse> {
    const query = options.q.trim();
    const rawLimit = options.limit ?? DEFAULT_SEARCH_LIMIT;
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_SEARCH_LIMIT) {
      throw new SearchError(
        'VALIDATION_ERROR',
        400,
        `limit must be an integer between 1 and ${MAX_SEARCH_LIMIT}`,
      );
    }

    const typeFilter = options.type ?? 'all';
    if (
      typeFilter !== 'all' &&
      typeFilter !== 'note' &&
      typeFilter !== 'task' &&
      typeFilter !== 'event'
    ) {
      throw new SearchError('VALIDATION_ERROR', 400, 'type must be one of all, note, task, event');
    }

    const ftsQuery = sanitizeFts5Query(query);
    if (ftsQuery === null) {
      return {
        query,
        results: [],
      };
    }

    const candidateLimit = Math.min(rawLimit * 3, MAX_CANDIDATE_ROWS);
    const ftsRows = await this.queryFtsCandidates(userId, ftsQuery, typeFilter, candidateLimit);
    if (ftsRows.length === 0) {
      return {
        query,
        results: [],
      };
    }

    const noteIds = new Set<string>();
    const taskIds = new Set<string>();
    const eventIds = new Set<string>();

    for (const row of ftsRows) {
      const entityType = normalizeFtsEntityType(row.entity_type);
      if (entityType === 'note') {
        noteIds.add(row.entity_id);
      } else if (entityType === 'task') {
        taskIds.add(row.entity_id);
      } else if (entityType === 'event') {
        eventIds.add(row.entity_id);
      }
    }

    // Defense-in-depth hydration (ADR-008): verify ownership & non-deleted status in source tables.
    const [noteMap, taskMap, eventMap] = await Promise.all([
      this.hydrateNotes(userId, Array.from(noteIds)),
      this.hydrateTasks(userId, Array.from(taskIds)),
      this.hydrateEvents(userId, Array.from(eventIds)),
    ]);

    const seen = new Set<string>();
    const results: SearchResultItem[] = [];

    for (const row of ftsRows) {
      const entityType = normalizeFtsEntityType(row.entity_type);
      if (entityType === null) {
        continue;
      }

      const dedupeKey = `${entityType}:${row.entity_id}`;
      if (seen.has(dedupeKey)) {
        continue;
      }

      const hydrated =
        entityType === 'note'
          ? noteMap.get(row.entity_id)
          : entityType === 'task'
            ? taskMap.get(row.entity_id)
            : eventMap.get(row.entity_id);

      if (!hydrated) {
        continue;
      }

      seen.add(dedupeKey);
      const rawSnippet =
        typeof row.snippet === 'string' ? row.snippet.replace(/\s+/g, ' ').trim() : '';
      const snippet =
        rawSnippet.length > 0
          ? rawSnippet
          : buildFallbackSnippet(hydrated.fallbackText || hydrated.title);

      results.push({
        entityId: row.entity_id,
        entityType,
        title: hydrated.title,
        snippet,
        updatedAt: hydrated.updatedAt,
      });

      if (results.length >= rawLimit) {
        break;
      }
    }

    return {
      query,
      results,
    };
  }

  private async queryFtsCandidates(
    userId: string,
    ftsQuery: string,
    typeFilter: SearchEntityType | 'all',
    candidateLimit: number,
  ): Promise<RawFtsCandidateRow[]> {
    if (typeFilter === 'all') {
      const result = await this.d1
        .prepare(
          `SELECT
             entity_id,
             entity_type,
             title,
             body,
             snippet(search_fts, -1, '', '', '...', 24) AS snippet,
             bm25(search_fts, 0.0, 0.0, 0.0, 4.0, 1.5, 1.0) AS rank_score
           FROM search_fts
           WHERE search_fts MATCH ?
             AND user_id = ?
             AND entity_type IN ('note', 'task', 'event', 'calendar_event')
           ORDER BY rank_score ASC
           LIMIT ?`,
        )
        .bind(ftsQuery, userId, candidateLimit)
        .all<RawFtsCandidateRow>();
      return result.results;
    }

    if (typeFilter === 'event') {
      const result = await this.d1
        .prepare(
          `SELECT
             entity_id,
             entity_type,
             title,
             body,
             snippet(search_fts, -1, '', '', '...', 24) AS snippet,
             bm25(search_fts, 0.0, 0.0, 0.0, 4.0, 1.5, 1.0) AS rank_score
           FROM search_fts
           WHERE search_fts MATCH ?
             AND user_id = ?
             AND entity_type IN ('event', 'calendar_event')
           ORDER BY rank_score ASC
           LIMIT ?`,
        )
        .bind(ftsQuery, userId, candidateLimit)
        .all<RawFtsCandidateRow>();
      return result.results;
    }

    const result = await this.d1
      .prepare(
        `SELECT
           entity_id,
           entity_type,
           title,
           body,
           snippet(search_fts, -1, '', '', '...', 24) AS snippet,
           bm25(search_fts, 0.0, 0.0, 0.0, 4.0, 1.5, 1.0) AS rank_score
         FROM search_fts
         WHERE search_fts MATCH ?
           AND user_id = ?
           AND entity_type = ?
         ORDER BY rank_score ASC
         LIMIT ?`,
      )
      .bind(ftsQuery, userId, typeFilter, candidateLimit)
      .all<RawFtsCandidateRow>();
    return result.results;
  }

  private async hydrateNotes(
    userId: string,
    ids: readonly string[],
  ): Promise<Map<string, HydratedEntity>> {
    const map = new Map<string, HydratedEntity>();
    if (ids.length === 0) {
      return map;
    }

    for (const idChunk of chunkArray(ids)) {
      const rows = await this.db
        .select({
          id: notes.id,
          title: notes.title,
          body: notes.body,
          transcript: notes.transcript,
          updatedAt: notes.updatedAt,
        })
        .from(notes)
        .where(and(eq(notes.userId, userId), isNull(notes.deletedAt), inArray(notes.id, idChunk)));

      for (const row of rows) {
        map.set(row.id, {
          title: row.title?.trim() ?? '',
          fallbackText: row.body || row.transcript || '',
          updatedAt: row.updatedAt,
        });
      }
    }
    return map;
  }

  private async hydrateTasks(
    userId: string,
    ids: readonly string[],
  ): Promise<Map<string, HydratedEntity>> {
    const map = new Map<string, HydratedEntity>();
    if (ids.length === 0) {
      return map;
    }

    for (const idChunk of chunkArray(ids)) {
      const rows = await this.db
        .select({
          id: tasks.id,
          title: tasks.title,
          description: tasks.description,
          embeddedNote: tasks.embeddedNote,
          updatedAt: tasks.updatedAt,
        })
        .from(tasks)
        .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt), inArray(tasks.id, idChunk)));

      for (const row of rows) {
        map.set(row.id, {
          title: row.title,
          fallbackText: row.description || row.embeddedNote || row.title,
          updatedAt: row.updatedAt,
        });
      }
    }
    return map;
  }

  private async hydrateEvents(
    userId: string,
    ids: readonly string[],
  ): Promise<Map<string, HydratedEntity>> {
    const map = new Map<string, HydratedEntity>();
    if (ids.length === 0) {
      return map;
    }

    for (const idChunk of chunkArray(ids)) {
      const rows = await this.db
        .select({
          id: calendarEvents.id,
          title: calendarEvents.title,
          description: calendarEvents.description,
          location: calendarEvents.location,
          updatedAt: calendarEvents.updatedAt,
        })
        .from(calendarEvents)
        .where(
          and(
            eq(calendarEvents.userId, userId),
            isNull(calendarEvents.deletedAt),
            inArray(calendarEvents.id, idChunk),
          ),
        );

      for (const row of rows) {
        const details = [row.description, row.location]
          .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
          .join(' · ');
        map.set(row.id, {
          title: row.title,
          fallbackText: details || row.title,
          updatedAt: row.updatedAt,
        });
      }
    }
    return map;
  }
}

export function createSearchService(deps: SearchServiceDeps): SearchService {
  return new SearchService(deps);
}
