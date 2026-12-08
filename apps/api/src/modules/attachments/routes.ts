import type { ApiErrorCode, ApiErrorResponse } from '@cedar/domain';
import { ConfirmAttachmentInputSchema, PresignAttachmentInputSchema } from '@cedar/domain';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContextEnv } from '../../env';
import { scheduleSyncHint } from '../../lib/sync-hint';
import { AttachmentError, createAttachmentsService } from './service';
import { resolveUploadSigningSecret } from './signing';

export interface CreateAttachmentsRoutesOptions {
  now?: () => Date;
  presignTtlSeconds?: number;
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

function handleAttachmentError(c: Context<AppContextEnv>, error: unknown): Response {
  if (error instanceof AttachmentError) {
    return errorResponse(c, error.status, error.code, error.message, error.details);
  }
  console.error(
    JSON.stringify({
      event: 'attachments.unhandled_error',
      requestId: c.get('requestId') ?? null,
      userId: c.get('userId') ?? null,
      errorName: error instanceof Error ? error.name : 'Error',
    }),
  );
  return errorResponse(c, 500, 'INTERNAL_ERROR', 'Internal server error');
}

export function createAttachmentsRoutes(
  options: CreateAttachmentsRoutesOptions = {},
): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  app.post('/presign', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const signingSecret = resolveUploadSigningSecret(c.env);
    if (!signingSecret) {
      return errorResponse(
        c,
        500,
        'INTERNAL_ERROR',
        'Attachment upload signing secret is not configured',
      );
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const parsed = PresignAttachmentInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid attachment presign payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const service = createAttachmentsService({
        d1: c.env.DB,
        mediaBucket: c.env.MEDIA_BUCKET,
        now: options.now,
        presignTtlSeconds: options.presignTtlSeconds,
      });
      const apiUrl = c.env.API_URL?.trim() || new URL(c.req.url).origin;
      const result = await service.presignAttachment(userId, parsed.data, {
        apiUrl,
        signingSecret,
      });
      return c.json(result, 201);
    } catch (error) {
      return handleAttachmentError(c, error);
    }
  });

  // Direct pre-signed upload endpoint: authorized via HMAC `?token=` (no session cookie required).
  app.put('/:id/upload', async (c) => {
    const attachmentId = c.req.param('id').trim();
    if (attachmentId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Attachment id is required');
    }

    const token = c.req.query('token') ?? '';
    if (token.trim().length === 0) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Missing upload token');
    }

    const signingSecret = resolveUploadSigningSecret(c.env);
    if (!signingSecret) {
      return errorResponse(
        c,
        500,
        'INTERNAL_ERROR',
        'Attachment upload signing secret is not configured',
      );
    }

    try {
      const service = createAttachmentsService({
        d1: c.env.DB,
        mediaBucket: c.env.MEDIA_BUCKET,
        now: options.now,
        presignTtlSeconds: options.presignTtlSeconds,
      });
      const result = await service.uploadAttachment({
        attachmentId,
        token,
        body: c.req.raw.body,
        contentLengthHeader: c.req.header('content-length') ?? null,
        contentTypeHeader: c.req.header('content-type') ?? null,
        signingSecret,
      });
      return c.json(result, 200);
    } catch (error) {
      return handleAttachmentError(c, error);
    }
  });

  app.post('/:id/confirm', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const attachmentId = c.req.param('id').trim();
    if (attachmentId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Attachment id is required');
    }

    const rawBody = await parseJsonBody(c);
    if (rawBody === 'invalid_json' || rawBody === null || typeof rawBody !== 'object') {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid JSON request body');
    }

    const candidateBody =
      'attachmentId' in rawBody
        ? rawBody
        : { ...(rawBody as Record<string, unknown>), attachmentId };

    const parsed = ConfirmAttachmentInputSchema.safeParse(candidateBody);
    if (!parsed.success) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Invalid attachment confirm payload', {
        issues: parsed.error.flatten(),
      });
    }

    try {
      const service = createAttachmentsService({
        d1: c.env.DB,
        mediaBucket: c.env.MEDIA_BUCKET,
        now: options.now,
        presignTtlSeconds: options.presignTtlSeconds,
        onNoteSync: (syncSeq) => scheduleSyncHint(c, userId, syncSeq, 'note'),
      });
      const confirmed = await service.confirmAttachment(userId, attachmentId, parsed.data);
      return c.json(confirmed, 200);
    } catch (error) {
      return handleAttachmentError(c, error);
    }
  });

  app.get('/:id/content', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const attachmentId = c.req.param('id').trim();
    if (attachmentId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Attachment id is required');
    }

    try {
      const service = createAttachmentsService({
        d1: c.env.DB,
        mediaBucket: c.env.MEDIA_BUCKET,
        now: options.now,
        presignTtlSeconds: options.presignTtlSeconds,
      });
      const content = await service.getAttachmentContent(
        userId,
        attachmentId,
        c.req.header('range') ?? null,
      );
      return new Response(content.body, {
        status: content.status,
        headers: content.headers,
      });
    } catch (error) {
      return handleAttachmentError(c, error);
    }
  });

  app.delete('/:id', async (c) => {
    const userId = requireUserId(c);
    if (!userId) {
      return errorResponse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const attachmentId = c.req.param('id').trim();
    if (attachmentId.length === 0) {
      return errorResponse(c, 400, 'VALIDATION_ERROR', 'Attachment id is required');
    }

    try {
      const service = createAttachmentsService({
        d1: c.env.DB,
        mediaBucket: c.env.MEDIA_BUCKET,
        now: options.now,
        presignTtlSeconds: options.presignTtlSeconds,
      });
      const deleted = await service.deleteAttachment(userId, attachmentId);
      scheduleSyncHint(c, userId, deleted.syncSeq, 'note');
      return c.json(deleted, 200);
    } catch (error) {
      return handleAttachmentError(c, error);
    }
  });

  return app;
}
