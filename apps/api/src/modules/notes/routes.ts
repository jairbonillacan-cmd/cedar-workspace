import type { ApiErrorCode, ApiErrorResponse } from '@cedar/domain';
import { CreateNoteInputSchema, UpdateNoteInputSchema } from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContextEnv } from '../../env';
import { scheduleSyncHint } from '../../lib/sync-hint';
import { NotesError, createNotesService } from './service';

export interface CreateNotesRoutesOptions {
  now?: () => Date;
}

function errorResponse(
  c: Context<AppContextEnv>,
  status: ContentfulStatusCode,
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>,
): Response {
  const requestId = c.get('requestId');
  const payload: ApiErrorResponse = {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
      ...(requestId ? { requestId } : {}),
    },
  };
  return c.json(payload, status);
}

function requireUserId(c: Context<AppContextEnv>): string | null {
  const userId = c.get('userId');
  if (!userId || userId.trim().length === 0) {
    return null;
  }
  return userId;
}

function parseIncludeArchivedQuery(raw: string | undefined): boolean | 'invalid' {
  if (raw === undefined || raw === '' || raw === 'false' || raw === '0') {
    return false;
  }
  if (raw === 'true' || raw === '1') {
    return true;
  }
  return 'invalid';
}

function parseLimitQuery(raw: string | undefined): number | undefined | 'invalid' {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  if (!/^\d+$/.test(raw)) {
    return 'invalid';
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
    return 'invalid';
  }
  return parsed;
}

async function parseJsonBody(c: Context<AppContextEnv>): Promise<unknown | 'invalid_json'> {
  try {
    return await c.req.json<unknown>();
  } catch {
    return 'invalid_json';
  }
}

function handleNotesError(c: Context<AppContextEnv>, error: unknown): Response {
  if (error instanceof NotesError) {
    return errorResponse(c, error.status, error.code, error.message, error.details);
  }
  console.error(
    JSON.stringify({
      event: 'notes.unhandled_error',
      requestId: c.get('requestId') ?? null,
      userId: c.get('userId') ?? null,
      errorName: error instanceof Error ? error.name : 'Error',
    }),
  );
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
}

export function createNotesRoutes(options: CreateNotesRoutesOptions = {}): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  app.get('/', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const includeArchived = parseIncludeArchivedQuery(c.req.query('includeArchived'));
    if (includeArchived === 'invalid') {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        'includeArchived must be a boolean (true/false)',
      );
    }

    const limit = parseLimitQuery(c.req.query('limit'));
    if (limit === 'invalid') {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        'limit must be an integer between 1 and 100',
      );
    }

    const cursor = c.req.query('cursor');

    try {
      const service = createNotesService({
        d1: c.env.DB,
        mediaBucket: c.env.MEDIA_BUCKET,
        now: options.now,
      });
      const result = await service.listNotes(userId, {
        includeArchived,
        limit,
        cursor,
      });
      return c.json(result, 200);
    } catch (error) {
      return handleNotesError(c, error);
    }
  });

  app.get('/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const noteId = c.req.param('id').trim();
    if (noteId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Note id is required');
    }

    try {
      const service = createNotesService({
        d1: c.env.DB,
        mediaBucket: c.env.MEDIA_BUCKET,
        now: options.now,
      });
      const note = await service.getNoteById(userId, noteId);
      if (!note) {
        return errorResponse(c, 404, 'NOT_FOUND', 'Note not found');
      }
      return c.json(note, 200);
    } catch (error) {
      return handleNotesError(c, error);
    }
  });

  app.post('/', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = CreateNoteInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid note payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const service = createNotesService({
        d1: c.env.DB,
        mediaBucket: c.env.MEDIA_BUCKET,
        now: options.now,
      });
      const note = await service.createNote(userId, parsed.data);
      scheduleSyncHint(c, userId, note.syncSeq, 'note');
      return c.json(note, 201);
    } catch (error) {
      return handleNotesError(c, error);
    }
  });

  app.patch('/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const noteId = c.req.param('id').trim();
    if (noteId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Note id is required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = UpdateNoteInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid note update payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const service = createNotesService({
        d1: c.env.DB,
        mediaBucket: c.env.MEDIA_BUCKET,
        now: options.now,
      });
      const updated = await service.updateNote(userId, noteId, parsed.data);
      scheduleSyncHint(c, userId, updated.syncSeq, 'note');
      return c.json(updated, 200);
    } catch (error) {
      return handleNotesError(c, error);
    }
  });

  app.delete('/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const noteId = c.req.param('id').trim();
    if (noteId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Note id is required');
    }

    try {
      const service = createNotesService({
        d1: c.env.DB,
        mediaBucket: c.env.MEDIA_BUCKET,
        now: options.now,
      });
      const deleted = await service.deleteNote(userId, noteId);
      scheduleSyncHint(c, userId, deleted.syncSeq, 'note');
      return c.json(deleted, 200);
    } catch (error) {
      return handleNotesError(c, error);
    }
  });

  return app;
}
