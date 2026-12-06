import type {
  ConfirmAttachmentInput,
  CreateNoteInput,
  CreditSummary,
  Note,
  NoteAttachment,
  PresignAttachmentInput,
  PresignAttachmentResponse,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  UpdateNoteInput,
} from '@cedar/domain';
import { describe, expect, it, vi } from 'vitest';
import {
  CedarApiError,
  createCedarApiClient,
  createHttpClient,
  isAttachmentLimitExceededError,
  isCedarApiError,
  isInsufficientCreditsError,
  isRateLimitedError,
  isStorageQuotaExceededError,
  isUnauthorizedError,
} from '../src/index';
import type { FetchLike } from '../src/index';

const BASE_URL = 'https://api.cedar.local';
const NOW = '2026-12-06T12:00:00.000Z';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  });
}

function makeNoteFixture(overrides: Partial<Note> = {}): Note {
  return {
    id: 'note-1',
    userId: 'user-1',
    title: 'Weekly plan',
    body: 'Buy groceries and schedule dentist appointment.',
    transcript: null,
    summary: null,
    captureType: 'text',
    aiEnabled: true,
    aiStatus: 'none',
    aiErrorCode: null,
    conflictCopyBody: null,
    pinned: false,
    archived: false,
    tagSlugs: ['personal'],
    version: 1,
    syncSeq: 10,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function makeAttachmentFixture(overrides: Partial<NoteAttachment> = {}): NoteAttachment {
  return {
    id: 'att-1',
    noteId: 'note-1',
    userId: 'user-1',
    kind: 'audio',
    mimeType: 'audio/webm',
    fileName: 'voice-note.webm',
    sizeBytes: 4096,
    r2Key: 'users/user-1/notes/note-1/att-1.webm',
    uploadStatus: 'uploaded',
    durationSeconds: 32,
    widthPx: null,
    heightPx: null,
    pageCount: null,
    extractedText: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('CedarApiError and HTTP transport', () => {
  it('parses 402 INSUFFICIENT_CREDITS into typed CedarApiError and matches guards', async () => {
    const fetchMock = vi.fn<FetchLike>().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'INSUFFICIENT_CREDITS',
            message: 'Monthly AI credits exhausted',
            details: { required: 2, remaining: 0 },
            requestId: 'req-402',
          },
        },
        402,
      ),
    );

    const client = createCedarApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchMock,
    });

    let caught: unknown;
    try {
      await client.credits.getSummary();
    } catch (error) {
      caught = error;
    }

    expect(isCedarApiError(caught)).toBe(true);
    expect(isInsufficientCreditsError(caught)).toBe(true);
    expect(isStorageQuotaExceededError(caught)).toBe(false);
    expect(isAttachmentLimitExceededError(caught)).toBe(false);
    expect(isUnauthorizedError(caught)).toBe(false);
    expect(isRateLimitedError(caught)).toBe(false);

    if (isCedarApiError(caught)) {
      expect(caught.code).toBe('INSUFFICIENT_CREDITS');
      expect(caught.status).toBe(402);
      expect(caught.message).toBe('Monthly AI credits exhausted');
      expect(caught.requestId).toBe('req-402');
      expect(caught.details).toEqual({ required: 2, remaining: 0 });
      expect(caught.isNetworkError).toBe(false);
      expect(caught.isTimeout).toBe(false);
    }
  });

  it('parses 413 and 429 STORAGE_QUOTA_EXCEEDED without misclassifying as rate limit', async () => {
    for (const status of [413, 429] as const) {
      const fetchMock = vi.fn<FetchLike>().mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: 'STORAGE_QUOTA_EXCEEDED',
              message: 'Storage quota reached for plan',
              details: { limitBytes: 157_286_400 },
            },
          },
          status,
          { 'x-request-id': `req-${status}` },
        ),
      );

      const client = createCedarApiClient({
        baseUrl: BASE_URL,
        fetchImpl: fetchMock,
      });

      let caught: unknown;
      try {
        await client.attachments.presign({
          noteId: 'note-1',
          kind: 'pdf',
          fileName: 'report.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 2_000_000,
        });
      } catch (error) {
        caught = error;
      }

      expect(isCedarApiError(caught)).toBe(true);
      expect(isStorageQuotaExceededError(caught)).toBe(true);
      expect(isRateLimitedError(caught)).toBe(false);
      expect(isInsufficientCreditsError(caught)).toBe(false);

      if (isCedarApiError(caught)) {
        expect(caught.status).toBe(status);
        expect(caught.code).toBe('STORAGE_QUOTA_EXCEEDED');
        expect(caught.requestId).toBe(`req-${status}`);
      }
    }
  });

  it('matches ATTACHMENT_LIMIT_EXCEEDED and RATE_LIMITED guards accurately', () => {
    const attachmentErr = new CedarApiError({
      code: 'ATTACHMENT_LIMIT_EXCEEDED',
      message: 'Maximum 3 images per note',
      status: 400,
    });
    const rateLimitErr = new CedarApiError({
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      status: 429,
    });

    expect(isAttachmentLimitExceededError(attachmentErr)).toBe(true);
    expect(isRateLimitedError(attachmentErr)).toBe(false);

    expect(isRateLimitedError(rateLimitErr)).toBe(true);
    expect(isStorageQuotaExceededError(rateLimitErr)).toBe(false);

    expect(isCedarApiError(new Error('plain error'))).toBe(false);
    expect(isCedarApiError(null)).toBe(false);
    expect(isUnauthorizedError('not-an-error')).toBe(false);
  });

  it('triggers onUnauthorized hook when receiving 401 UNAUTHORIZED', async () => {
    const onUnauthorized = vi.fn<(error: CedarApiError) => Promise<void>>().mockResolvedValue();
    const fetchMock = vi.fn<FetchLike>().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'UNAUTHORIZED',
            message: 'Session expired',
            requestId: 'req-401',
          },
        },
        401,
      ),
    );

    const client = createCedarApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchMock,
      onUnauthorized,
    });

    await expect(client.notes.list()).rejects.toSatisfy((error: unknown) => {
      return isUnauthorizedError(error) && error.status === 401 && error.requestId === 'req-401';
    });

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    const hookedError = onUnauthorized.mock.calls[0]?.[0];
    expect(isUnauthorizedError(hookedError)).toBe(true);
  });

  it('skips onUnauthorized when skipUnauthorizedHook is true', async () => {
    const onUnauthorized = vi.fn();
    const fetchMock = vi.fn<FetchLike>().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'UNAUTHORIZED',
            message: 'Not signed in',
          },
        },
        401,
      ),
    );

    const client = createCedarApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchMock,
      onUnauthorized,
    });

    await expect(
      client.notes.list(undefined, { skipUnauthorizedHook: true }),
    ).rejects.toBeInstanceOf(CedarApiError);

    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('falls back cleanly on non-JSON 5xx responses and network failures', async () => {
    const htmlFetch = vi.fn<FetchLike>().mockResolvedValue(
      new Response('<html><body>502 Bad Gateway</body></html>', {
        status: 502,
        statusText: 'Bad Gateway',
        headers: { 'content-type': 'text/html', 'x-request-id': 'cf-ray-502' },
      }),
    );

    const httpHtml = createHttpClient({ baseUrl: BASE_URL, fetchImpl: htmlFetch });
    let htmlError: unknown;
    try {
      await httpHtml.request({ path: '/health' });
    } catch (error) {
      htmlError = error;
    }

    expect(isCedarApiError(htmlError)).toBe(true);
    if (isCedarApiError(htmlError)) {
      expect(htmlError.code).toBe('INTERNAL_ERROR');
      expect(htmlError.status).toBe(502);
      expect(htmlError.requestId).toBe('cf-ray-502');
      expect(htmlError.isNetworkError).toBe(false);
      expect(htmlError.isTimeout).toBe(false);
    }

    const offlineFetch = vi.fn<FetchLike>().mockRejectedValue(new TypeError('Failed to fetch'));
    const httpOffline = createHttpClient({ baseUrl: BASE_URL, fetchImpl: offlineFetch });
    let networkError: unknown;
    try {
      await httpOffline.request({ path: '/health' });
    } catch (error) {
      networkError = error;
    }

    expect(isCedarApiError(networkError)).toBe(true);
    if (isCedarApiError(networkError)) {
      expect(networkError.status).toBe(0);
      expect(networkError.code).toBe('INTERNAL_ERROR');
      expect(networkError.isNetworkError).toBe(true);
      expect(networkError.isTimeout).toBe(false);
    }
  });

  it('aborts slow requests on timeout and throws CedarApiError with isTimeout: true', async () => {
    let observedSignal: AbortSignal | null | undefined;
    const hangingFetch = vi.fn<FetchLike>((_input, init) => {
      observedSignal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });

    const client = createCedarApiClient({
      baseUrl: BASE_URL,
      fetchImpl: hangingFetch,
      timeoutMs: 25,
    });

    let caught: unknown;
    try {
      await client.health.check();
    } catch (error) {
      caught = error;
    }

    expect(observedSignal?.aborted).toBe(true);
    expect(isCedarApiError(caught)).toBe(true);
    if (isCedarApiError(caught)) {
      expect(caught.isTimeout).toBe(true);
      expect(caught.isNetworkError).toBe(true);
      expect(caught.status).toBe(0);
      expect(caught.code).toBe('INTERNAL_ERROR');
    }
  });

  it('distinguishes caller-aborted signals from timeouts and honors per-request timeoutMs', async () => {
    const hangingFetch = vi.fn<FetchLike>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
          return;
        }
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });

    const client = createCedarApiClient({
      baseUrl: BASE_URL,
      fetchImpl: hangingFetch,
      timeoutMs: 10_000,
    });

    const callerController = new AbortController();
    callerController.abort();

    let callerAbortError: unknown;
    try {
      await client.health.check({ signal: callerController.signal });
    } catch (error) {
      callerAbortError = error;
    }

    expect(isCedarApiError(callerAbortError)).toBe(true);
    if (isCedarApiError(callerAbortError)) {
      expect(callerAbortError.isNetworkError).toBe(true);
      expect(callerAbortError.isTimeout).toBe(false);
    }

    let perRequestTimeoutError: unknown;
    try {
      await client.health.check({ timeoutMs: 20 });
    } catch (error) {
      perRequestTimeoutError = error;
    }

    expect(isCedarApiError(perRequestTimeoutError)).toBe(true);
    if (isCedarApiError(perRequestTimeoutError)) {
      expect(perRequestTimeoutError.isTimeout).toBe(true);
      expect(perRequestTimeoutError.isNetworkError).toBe(true);
    }
  });

  it('normalizes BetterAuth flat error payloads while preserving provider code', async () => {
    const fetchMock = vi.fn<FetchLike>().mockResolvedValue(
      jsonResponse(
        {
          code: 'INVALID_EMAIL_OR_PASSWORD',
          message: 'Invalid email or password',
        },
        401,
      ),
    );

    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    let caught: unknown;
    try {
      await client.auth.signInEmail({
        email: 'ada@cedar.local',
        password: 'wrong-password',
      });
    } catch (error) {
      caught = error;
    }

    expect(isUnauthorizedError(caught)).toBe(true);
    if (isCedarApiError(caught)) {
      expect(caught.code).toBe('UNAUTHORIZED');
      expect(caught.status).toBe(401);
      expect(caught.message).toBe('Invalid email or password');
      expect(caught.details).toEqual({ providerCode: 'INVALID_EMAIL_OR_PASSWORD' });
    }
  });

  it('sends credentials: include, defaultHeaders, and optional async bearer token', async () => {
    const fetchMock = vi.fn<FetchLike>().mockResolvedValue(jsonResponse({ status: 'ok' }));

    const client = createCedarApiClient({
      baseUrl: `${BASE_URL}/`,
      fetchImpl: fetchMock,
      defaultHeaders: { 'x-client-platform': 'desktop' },
      getBearerToken: async () => 'token-abc-123',
    });

    const health = await client.health.check();
    expect(health.status).toBe('ok');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://api.cedar.local/health');
    expect(init?.credentials).toBe('include');
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer token-abc-123');
    expect(headers.get('x-client-platform')).toBe('desktop');
    expect(headers.get('accept')).toBe('application/json');
  });
});

describe('Typed Cedar API endpoints and Zod validation', () => {
  it('handles auth flows (session, sign-in, sign-up, sign-out, google social sign-in)', async () => {
    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(null))
      .mockResolvedValueOnce(
        jsonResponse({
          session: {
            id: 'sess-1',
            userId: 'user-1',
            expiresAt: '2026-12-13T12:00:00.000Z',
          },
          user: {
            id: 'user-1',
            email: 'ada@cedar.local',
            name: 'Ada',
            emailVerified: true,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          user: {
            id: 'user-1',
            email: 'ada@cedar.local',
            name: 'Ada',
            emailVerified: true,
          },
          token: 'sess-token',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          user: {
            id: 'user-2',
            email: 'new@cedar.local',
            name: 'New User',
            emailVerified: false,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test',
          redirect: true,
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const unauthenticatedSession = await client.auth.getSession();
    expect(unauthenticatedSession).toBeNull();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${BASE_URL}/api/auth/get-session`);

    const activeSession = await client.auth.getSession();
    expect(activeSession?.session.id).toBe('sess-1');
    expect(activeSession?.user.email).toBe('ada@cedar.local');

    const signedIn = await client.auth.signInEmail({
      email: 'ada@cedar.local',
      password: 'correct-horse-battery-staple',
      turnstileToken: 'ts-token-1',
    });
    expect(signedIn.user.email).toBe('ada@cedar.local');
    const signInHeaders = new Headers(fetchMock.mock.calls[2]?.[1]?.headers);
    expect(signInHeaders.get('x-turnstile-token')).toBe('ts-token-1');
    expect(fetchMock.mock.calls[2]?.[0]).toBe(`${BASE_URL}/api/auth/sign-in/email`);

    const signedUp = await client.auth.signUpEmail({
      name: 'New User',
      email: 'new@cedar.local',
      password: 'correct-horse-battery-staple',
      turnstileToken: 'ts-token-2',
    });
    expect(signedUp.user.id).toBe('user-2');
    expect(fetchMock.mock.calls[3]?.[0]).toBe(`${BASE_URL}/api/auth/sign-up/email`);

    const google = await client.auth.getGoogleSignInUrl('https://app.cedar.local/notes');
    expect(google.url).toContain('accounts.google.com');
    expect(fetchMock.mock.calls[4]?.[0]).toBe(`${BASE_URL}/api/auth/sign-in/social`);
    expect(JSON.parse(String(fetchMock.mock.calls[4]?.[1]?.body))).toEqual({
      provider: 'google',
      callbackURL: 'https://app.cedar.local/notes',
    });

    const signedOut = await client.auth.signOut();
    expect(signedOut.success).toBe(true);
    expect(fetchMock.mock.calls[5]?.[0]).toBe(`${BASE_URL}/api/auth/sign-out`);
  });

  it('validates credits.getSummary and credits.getLedger with Zod schemas', async () => {
    const summaryFixture: CreditSummary = {
      planCode: 'beta_free',
      periodYm: '2026-12',
      monthlyAllowance: 100,
      monthlyUsed: 12,
      monthlyRemaining: 88,
      topupBalance: 0,
      totalRemaining: 88,
      storageBytesUsed: 1_048_576,
      storageLimitBytes: 157_286_400,
      maxCalendars: 1,
      maxVoiceSecondsPerNote: 300,
      resetAt: '2027-01-01T00:00:00.000Z',
    };

    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(summaryFixture))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            {
              id: 'led-1',
              userId: 'user-1',
              actionType: 'text_extract',
              creditsDelta: -1,
              inputTokens: 450,
              outputTokens: 120,
              voiceSeconds: null,
              modelId: 'deepseek/deepseek-v4.1-flash',
              estimatedCostUsd: 0.0002,
              noteId: 'note-1',
              status: 'settled',
              createdAt: NOW,
            },
          ],
          nextCursor: 'led-1',
          hasMore: false,
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ planCode: 'invalid_plan' }));

    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const summary = await client.credits.getSummary();
    expect(summary).toEqual(summaryFixture);

    const ledger = await client.credits.getLedger({ limit: 10, cursor: 'cur-0' });
    expect(ledger.items).toHaveLength(1);
    expect(ledger.items[0]?.actionType).toBe('text_extract');
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      `${BASE_URL}/v1/credits/ledger?limit=10&cursor=cur-0`,
    );

    await expect(client.credits.getSummary()).rejects.toSatisfy((error: unknown) => {
      return (
        isCedarApiError(error) &&
        error.code === 'INTERNAL_ERROR' &&
        Array.isArray(error.details?.issues)
      );
    });
  });

  it('supports notes CRUD endpoints with query params and URL encoding', async () => {
    const note = makeNoteFixture();
    const updatedNote = makeNoteFixture({ title: 'Updated title', version: 2, syncSeq: 11 });

    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse({ items: [note], nextCursor: null, hasMore: false }))
      .mockResolvedValueOnce(jsonResponse(note))
      .mockResolvedValueOnce(jsonResponse(note, 201))
      .mockResolvedValueOnce(jsonResponse(updatedNote))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const listed = await client.notes.list({ includeArchived: true, limit: 25, cursor: 'c1' });
    expect(listed.items).toHaveLength(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `${BASE_URL}/v1/notes?includeArchived=true&limit=25&cursor=c1`,
    );

    const fetched = await client.notes.get('note/special');
    expect(fetched.id).toBe('note-1');
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`${BASE_URL}/v1/notes/note%2Fspecial`);

    const createInput: CreateNoteInput = {
      title: 'Weekly plan',
      body: 'Buy groceries and schedule dentist appointment.',
      aiEnabled: true,
    };
    const created = await client.notes.create(createInput);
    expect(created.id).toBe('note-1');
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('POST');

    const updateInput: UpdateNoteInput = {
      title: 'Updated title',
      expectedVersion: 1,
    };
    const updated = await client.notes.update('note-1', updateInput);
    expect(updated.version).toBe(2);
    expect(fetchMock.mock.calls[3]?.[1]?.method).toBe('PATCH');

    const removed = await client.notes.remove('note-1');
    expect(removed.deleted).toBe(true);
    expect(fetchMock.mock.calls[4]?.[1]?.method).toBe('DELETE');
  });

  it('handles attachments presign, direct PUT upload without double-parsing, confirm, content URL, and remove', async () => {
    const presignFixture: PresignAttachmentResponse = {
      attachmentId: 'att-1',
      r2Key: 'users/user-1/notes/note-1/att-1.webm',
      uploadUrl: 'https://r2-upload.example.com/bucket/att-1?sig=abc',
      method: 'PUT',
      headers: {
        'Content-Type': 'audio/webm',
        'x-amz-meta-note': 'note-1',
      },
      expiresAt: '2026-12-06T12:15:00.000Z',
    };
    const attachmentFixture = makeAttachmentFixture();

    const uploadResponse = new Response('not-json-r2-etag-body', { status: 200 });
    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(presignFixture))
      .mockResolvedValueOnce(uploadResponse)
      .mockResolvedValueOnce(jsonResponse(attachmentFixture))
      .mockResolvedValueOnce(jsonResponse({ id: 'att-1', deleted: true, syncSeq: 15 }));

    const client = createCedarApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchMock,
      bearerToken: 'should-not-leak-to-r2',
    });

    const presignInput: PresignAttachmentInput = {
      noteId: 'note-1',
      kind: 'audio',
      fileName: 'voice-note.webm',
      mimeType: 'audio/webm',
      sizeBytes: 4096,
      durationSeconds: 32,
    };
    const presigned = await client.attachments.presign(presignInput);
    expect(presigned).toEqual(presignFixture);

    const payload = new Uint8Array([1, 2, 3, 4]).buffer;
    await expect(
      client.attachments.uploadToPresignedUrl(presigned.uploadUrl, payload, presigned.headers),
    ).resolves.toBeUndefined();

    const [uploadUrl, uploadInit] = fetchMock.mock.calls[1] ?? [];
    expect(uploadUrl).toBe(presignFixture.uploadUrl);
    expect(uploadInit?.method).toBe('PUT');
    expect(uploadInit?.body).toBe(payload);
    expect(uploadInit?.credentials).toBe('omit');
    const uploadHeaders = new Headers(uploadInit?.headers);
    expect(uploadHeaders.get('content-type')).toBe('audio/webm');
    expect(uploadHeaders.get('authorization')).toBeNull();

    const confirmInput: ConfirmAttachmentInput = {
      attachmentId: 'att-1',
      noteId: 'note-1',
      sizeBytes: 4096,
      durationSeconds: 32,
      triggerAi: true,
    };
    const confirmed = await client.attachments.confirm('att-1', confirmInput);
    expect(confirmed).toEqual(attachmentFixture);
    expect(fetchMock.mock.calls[2]?.[0]).toBe(`${BASE_URL}/v1/attachments/att-1/confirm`);

    expect(client.attachments.getContentUrl('att-1')).toBe(
      `${BASE_URL}/v1/attachments/att-1/content`,
    );

    const removed = await client.attachments.remove('att-1');
    expect(removed.deleted).toBe(true);
    expect(fetchMock.mock.calls[3]?.[0]).toBe(`${BASE_URL}/v1/attachments/att-1`);
  });

  it('validates sync.push and sync.pull (including cursor=0)', async () => {
    const pushRequest: SyncPushRequest = {
      clientId: 'web-client-1',
      mutations: [
        {
          mutationId: 'mut-1',
          entityType: 'note',
          entityId: 'note-1',
          op: 'upsert',
          baseVersion: 0,
          payload: { title: 'Offline capture', body: 'Call mom tomorrow' },
          clientUpdatedAt: NOW,
        },
      ],
    };

    const pushResponse: SyncPushResponse = {
      serverSeq: 42,
      serverTime: NOW,
      results: [
        {
          mutationId: 'mut-1',
          entityType: 'note',
          entityId: 'note-1',
          status: 'applied',
          serverVersion: 1,
          syncSeq: 42,
        },
      ],
    };

    const pullResponse: SyncPullResponse = {
      cursor: 0,
      nextCursor: 42,
      hasMore: false,
      serverTime: NOW,
      changes: [
        {
          syncSeq: 42,
          entityType: 'note',
          entityId: 'note-1',
          op: 'upsert',
          version: 1,
          data: { title: 'Offline capture', body: 'Call mom tomorrow' },
          updatedAt: NOW,
          deletedAt: null,
        },
      ],
    };

    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(pushResponse))
      .mockResolvedValueOnce(jsonResponse(pullResponse));

    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const pushed = await client.sync.push(pushRequest);
    expect(pushed).toEqual(pushResponse);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${BASE_URL}/v1/sync/push`);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');

    const pulled = await client.sync.pull({ cursor: 0, limit: 50 });
    expect(pulled).toEqual(pullResponse);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`${BASE_URL}/v1/sync/pull?cursor=0&limit=50`);
  });

  it('supports same-origin Blob uploads, upload errors, and omitted optional query params', async () => {
    const emptyPull: SyncPullResponse = {
      cursor: 0,
      nextCursor: 0,
      hasMore: false,
      serverTime: NOW,
      changes: [],
    };

    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response('Payload Too Large', { status: 413 }))
      .mockResolvedValueOnce(jsonResponse(emptyPull));

    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const blob = new Blob(['audio-bytes'], { type: 'audio/webm' });
    await client.attachments.uploadToPresignedUrl('/v1/attachments/att-2/upload', blob, {
      'Content-Type': 'audio/webm',
    });

    const [sameOriginUrl, sameOriginInit] = fetchMock.mock.calls[0] ?? [];
    expect(sameOriginUrl).toBe(`${BASE_URL}/v1/attachments/att-2/upload`);
    expect(sameOriginInit?.credentials).toBe('include');
    expect(sameOriginInit?.body).toBe(blob);

    await expect(
      client.attachments.uploadToPresignedUrl('https://r2-upload.example.com/bucket/att-3', blob, {
        'Content-Type': 'audio/webm',
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return isStorageQuotaExceededError(error) && error.status === 413;
    });

    await client.sync.pull();
    expect(fetchMock.mock.calls[2]?.[0]).toBe(`${BASE_URL}/v1/sync/pull`);
    expect(client.attachments.getContentUrl('att/encoded')).toBe(
      `${BASE_URL}/v1/attachments/att%2Fencoded/content`,
    );
  });
});
