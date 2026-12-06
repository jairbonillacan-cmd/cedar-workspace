import type { ApiErrorCode, ApiErrorResponse } from '@cedar/domain';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import type { AppContextEnv } from '../../env';
import { InvalidLedgerCursorError, createCreditsService, isValidLedgerCursor } from './service';

const LedgerQuerySchema = z.object({
  limit: z
    .string()
    .regex(/^\d+$/, 'limit must be an integer between 1 and 100')
    .transform((value) => Number.parseInt(value, 10))
    .refine((value) => value >= 1 && value <= 100, {
      message: 'limit must be between 1 and 100',
    })
    .optional(),
  cursor: z
    .string()
    .min(1)
    .refine((value) => isValidLedgerCursor(value), {
      message: 'cursor is malformed',
    })
    .optional(),
});

function buildApiError(
  c: Context<AppContextEnv>,
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>,
): ApiErrorResponse {
  const requestId = c.get('requestId');
  return {
    error: {
      code,
      message,
      ...(details ? { details } : {}),
      ...(requestId && requestId.length > 0 ? { requestId } : {}),
    },
  };
}

export function createCreditsRoutes(): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  app.get('/summary', async (c) => {
    const userId = c.get('userId');
    if (!userId) {
      return c.json(buildApiError(c, 'UNAUTHORIZED', 'Authentication required'), 401);
    }

    const service = createCreditsService(c.env.DB);
    const summary = await service.getCreditSummary(userId);
    c.header('Cache-Control', 'no-store');
    return c.json(summary, 200);
  });

  app.get('/ledger', async (c) => {
    const userId = c.get('userId');
    if (!userId) {
      return c.json(buildApiError(c, 'UNAUTHORIZED', 'Authentication required'), 401);
    }

    const rawLimit = c.req.query('limit');
    const rawCursor = c.req.query('cursor');
    const parsed = LedgerQuerySchema.safeParse({
      limit: rawLimit === undefined || rawLimit === '' ? undefined : rawLimit,
      cursor: rawCursor === undefined || rawCursor === '' ? undefined : rawCursor,
    });

    if (!parsed.success) {
      return c.json(
        buildApiError(c, 'VALIDATION_ERROR', 'Invalid ledger query parameters', {
          issues: parsed.error.flatten().fieldErrors,
        }),
        400,
      );
    }

    const service = createCreditsService(c.env.DB);
    try {
      const page = await service.getCreditLedger(userId, {
        limit: parsed.data.limit,
        cursor: parsed.data.cursor,
      });
      c.header('Cache-Control', 'no-store');
      return c.json(page, 200);
    } catch (error) {
      if (error instanceof InvalidLedgerCursorError) {
        return c.json(buildApiError(c, 'VALIDATION_ERROR', error.message), 400);
      }
      throw error;
    }
  });

  return app;
}
