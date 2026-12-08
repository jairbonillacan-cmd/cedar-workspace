import { type ApiErrorCode, type ApiErrorResponse, IdSchema } from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { AppContextEnv } from '../../env';
import { safeWaitUntil, scheduleSyncHint } from '../../lib/sync-hint';
import { requireAuth } from '../auth';
import {
  AgentTurnInputSchema,
  type AiServiceDeps,
  AiServiceError,
  ExtractNoteInputSchema,
  NoteFeedbackInputSchema,
  QuickActionInputSchema,
  extractNoteWithAi,
  listAiActivity,
  runAgentTurn,
  runNoteFeedback,
  runQuickAction,
} from './service';

const ActivityQuerySchema = z.object({
  noteId: IdSchema.optional(),
  limit: z
    .string()
    .regex(/^\d+$/, 'limit must be an integer between 1 and 100')
    .transform((value) => Number.parseInt(value, 10))
    .refine((value) => Number.isSafeInteger(value) && value >= 1 && value <= 100, {
      message: 'limit must be between 1 and 100',
    })
    .optional(),
});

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
      ...(requestId && requestId.length > 0 ? { requestId } : {}),
    },
  };
  return c.json(payload, status);
}

function getAuthenticatedUserId(c: Context<AppContextEnv>): string | null {
  const userId = c.get('userId');
  return typeof userId === 'string' && userId.trim().length > 0 ? userId : null;
}

async function parseJsonBody(c: Context<AppContextEnv>): Promise<unknown | 'invalid_json'> {
  try {
    return await c.req.json<unknown>();
  } catch {
    return 'invalid_json';
  }
}

function handleAiRouteError(c: Context<AppContextEnv>, error: unknown): Response {
  if (error instanceof AiServiceError) {
    return errorResponse(c, error.status, error.code, error.message, error.details);
  }
  console.error(
    JSON.stringify({
      level: 'error',
      event: 'ai.route.unhandled_error',
      requestId: c.get('requestId') ?? null,
      userId: c.get('userId') ?? null,
      errorName: error instanceof Error ? error.name : 'Error',
    }),
  );
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
}

export function createAiRoutes(deps?: AiServiceDeps): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  // Enforce BetterAuth session authentication when mounted standalone,
  // while avoiding redundant D1 session lookups when already authenticated upstream.
  app.use('*', async (c, next) => {
    const existingUserId = getAuthenticatedUserId(c);
    if (existingUserId !== null) {
      await next();
      return;
    }
    return requireAuth(c, next);
  });

  app.post('/extract', async (c) => {
    const userId = getAuthenticatedUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = ExtractNoteInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid AI extraction payload', {
        issues: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const requestDeps: AiServiceDeps = {
        ...deps,
        signal: deps?.signal ?? c.req.raw.signal,
        waitUntil: deps?.waitUntil ?? ((promise) => safeWaitUntil(c, promise)),
        onNoteSync: deps?.onNoteSync ?? ((syncSeq) => scheduleSyncHint(c, userId, syncSeq, 'note')),
      };
      const result = await extractNoteWithAi(c.env, userId, parsed.data, requestDeps);
      c.header('Cache-Control', 'no-store');
      return c.json(result, 200);
    } catch (error) {
      return handleAiRouteError(c, error);
    }
  });

  app.post('/quick-action', async (c) => {
    const userId = getAuthenticatedUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = QuickActionInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid AI quick-action payload', {
        issues: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const requestDeps: AiServiceDeps = {
        ...deps,
        signal: deps?.signal ?? c.req.raw.signal,
        waitUntil: deps?.waitUntil ?? ((promise) => safeWaitUntil(c, promise)),
        onNoteSync: deps?.onNoteSync ?? ((syncSeq) => scheduleSyncHint(c, userId, syncSeq, 'note')),
      };
      const result = await runQuickAction(c.env, userId, parsed.data, requestDeps);
      c.header('Cache-Control', 'no-store');
      return c.json(result, 200);
    } catch (error) {
      return handleAiRouteError(c, error);
    }
  });

  app.post('/note-feedback', async (c) => {
    const userId = getAuthenticatedUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = NoteFeedbackInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid note feedback payload', {
        issues: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const requestDeps: AiServiceDeps = {
        ...deps,
        signal: deps?.signal ?? c.req.raw.signal,
        waitUntil: deps?.waitUntil ?? ((promise) => safeWaitUntil(c, promise)),
        onNoteSync: deps?.onNoteSync ?? ((syncSeq) => scheduleSyncHint(c, userId, syncSeq, 'note')),
      };
      const result = await runNoteFeedback(c.env, userId, parsed.data, requestDeps);
      c.header('Cache-Control', 'no-store');
      return c.json(result, 200);
    } catch (error) {
      return handleAiRouteError(c, error);
    }
  });

  app.post('/agent', async (c) => {
    const userId = getAuthenticatedUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = AgentTurnInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid AI agent payload', {
        issues: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const requestDeps: AiServiceDeps = {
        ...deps,
        signal: deps?.signal ?? c.req.raw.signal,
        waitUntil: deps?.waitUntil ?? ((promise) => safeWaitUntil(c, promise)),
        onNoteSync: deps?.onNoteSync ?? ((syncSeq) => scheduleSyncHint(c, userId, syncSeq, 'note')),
      };
      const result = await runAgentTurn(c.env, userId, parsed.data, requestDeps);
      c.header('Cache-Control', 'no-store');
      return c.json(result, 200);
    } catch (error) {
      return handleAiRouteError(c, error);
    }
  });

  app.get('/activity', async (c) => {
    const userId = getAuthenticatedUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawNoteId = c.req.query('noteId');
    const rawLimit = c.req.query('limit');
    const parsed = ActivityQuerySchema.safeParse({
      noteId: rawNoteId === undefined || rawNoteId.trim() === '' ? undefined : rawNoteId.trim(),
      limit: rawLimit === undefined || rawLimit.trim() === '' ? undefined : rawLimit.trim(),
    });

    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid AI activity query parameters', {
        issues: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const items = await listAiActivity(c.env, userId, {
        noteId: parsed.data.noteId,
        limit: parsed.data.limit,
      });
      c.header('Cache-Control', 'no-store');
      return c.json({ items }, 200);
    } catch (error) {
      return handleAiRouteError(c, error);
    }
  });

  return app;
}
