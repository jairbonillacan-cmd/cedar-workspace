import type { ApiErrorCode, ApiErrorResponse } from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { AppContextEnv } from '../../env';
import { createGoogleCalendarAdapter, decryptSecretToken } from '../../integrations/calendar';
import { requireAuth } from '../auth';
import {
  AccountError,
  type ExportAccountDataLimits,
  type RevokeCalendarTokenFn,
  deleteAccountCascade,
  exportAccountDataWithMeta,
} from './service';

const DeleteAccountConfirmSchema = z.object({
  confirm: z.literal(true),
});

export interface CreateAccountRoutesOptions {
  now?: () => Date;
  revokeCalendarToken?: RevokeCalendarTokenFn;
  exportLimits?: ExportAccountDataLimits;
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

async function parseJsonBody(c: Context<AppContextEnv>): Promise<unknown | 'invalid_json'> {
  try {
    return await c.req.json<unknown>();
  } catch {
    return 'invalid_json';
  }
}

function handleAccountError(c: Context<AppContextEnv>, error: unknown): Response {
  if (error instanceof AccountError) {
    return errorResponse(c, error.status, error.code, error.message, error.details);
  }
  console.error(
    JSON.stringify({
      event: 'account.unhandled_error',
      requestId: c.get('requestId') ?? null,
      userId: c.get('userId') ?? null,
      errorName: error instanceof Error ? error.name : 'Error',
    }),
  );
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
}

export function createAccountRoutes(options: CreateAccountRoutesOptions = {}): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  app.use('*', async (c, next) => {
    const existingUserId = requireUserId(c);
    if (existingUserId !== null) {
      await next();
      return;
    }
    return requireAuth(c, next);
  });

  app.get('/export', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    try {
      const { bundle, truncated } = await exportAccountDataWithMeta(c.env, userId, {
        now: options.now,
        limits: options.exportLimits,
      });
      c.header('Cache-Control', 'no-store');
      c.header('Content-Disposition', 'attachment; filename="cedar-export.json"');
      if (truncated) {
        c.header('X-Cedar-Export-Truncated', 'true');
      }
      return c.json(bundle, 200);
    } catch (error) {
      return handleAccountError(c, error);
    }
  });

  app.delete('/', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        'Account deletion requires a JSON body with { confirm: true }',
      );
    }

    const parsed = DeleteAccountConfirmSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(
        c,
        400,
        'VALIDATION_ERROR',
        'Account deletion requires explicit confirmation ({ confirm: true })',
        { issues: parsed.error.flatten() },
      );
    }

    try {
      const revokeCalendarToken: RevokeCalendarTokenFn | undefined =
        options.revokeCalendarToken ??
        (c.env.TOKEN_ENCRYPTION_KEY?.trim()
          ? async (accessTokenEncrypted, refreshTokenEncrypted) => {
              const keyMaterial = c.env.TOKEN_ENCRYPTION_KEY?.trim();
              if (!keyMaterial) {
                return;
              }
              const encrypted = refreshTokenEncrypted ?? accessTokenEncrypted;
              if (!encrypted) {
                return;
              }
              const plaintext = await decryptSecretToken(encrypted, keyMaterial);
              const adapter = createGoogleCalendarAdapter();
              await adapter.revokeToken(plaintext);
            }
          : undefined);

      const result = await deleteAccountCascade(c.env, userId, {
        now: options.now,
        revokeCalendarToken,
      });
      c.header('Clear-Site-Data', '"cookies", "storage"');
      c.header('Cache-Control', 'no-store');
      return c.json(result, 200);
    } catch (error) {
      return handleAccountError(c, error);
    }
  });

  return app;
}
