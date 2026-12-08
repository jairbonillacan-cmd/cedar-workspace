import type {
  AiActivityEntry,
  AiExtractionOutput,
  CalendarEvent,
  ConfirmAttachmentInput,
  CreateNoteInput,
  CreateTaskInput,
  CreditSummary,
  Note,
  NoteAttachment,
  PresignAttachmentInput,
  PresignAttachmentResponse,
  Subtask,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  UpdateNoteInput,
} from '@cedar/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AI_TIMEOUT_MS,
  CedarApiError,
  DEFAULT_TIMEOUT_MS,
  createCedarApiClient,
  createHttpClient,
  isAttachmentLimitExceededError,
  isCedarApiError,
  isConflictError,
  isInsufficientCreditsError,
  isRateLimitedError,
  isStorageQuotaExceededError,
  isUnauthorizedError,
} from '../src/index';
import type {
  AiExtractNoteResponse,
  AiQuickActionResponse,
  ApiTask,
  CreateCalendarEventInput,
  FetchLike,
  FreeBusyResponse,
  SearchQueryResponse,
  UpdateCalendarEventInput,
  UpdateSubtaskInput,
  UpdateTaskPatch,
} from '../src/index';
import {
  createCedarApiClient as createLiteCedarApiClient,
  isConflictError as isLiteConflictError,
  isInsufficientCreditsError as isLiteInsufficientCreditsError,
  isUnauthorizedError as isLiteUnauthorizedError,
} from '../src/lite';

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

function makeSubtaskFixture(overrides: Partial<Subtask> = {}): Subtask {
  return {
    id: 'sub-1',
    taskId: 'task-1',
    userId: 'user-1',
    title: 'Prepare checklist',
    completed: false,
    sortOrder: 0,
    version: 1,
    syncSeq: 20,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function makeTaskFixture(overrides: Partial<ApiTask> = {}): ApiTask {
  return {
    id: 'task-1',
    userId: 'user-1',
    title: 'Schedule dentist appointment',
    description: 'Call clinic before Friday noon',
    status: 'todo',
    priority: 'high',
    dueAt: '2026-12-10T15:00:00.000Z',
    scheduledStartAt: null,
    scheduledEndAt: null,
    estimatedMinutes: 20,
    sourceNoteId: 'note-1',
    sourceQuote: 'schedule dentist appointment',
    embeddedNote: null,
    sortOrder: 0,
    completedAt: null,
    subtasks: [makeSubtaskFixture()],
    archived: false,
    version: 1,
    syncSeq: 21,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function makeCalendarEventFixture(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'evt-1',
    userId: 'user-1',
    title: 'Weekly review',
    description: 'Review active notes and tasks',
    startAt: '2026-12-08T15:00:00.000Z',
    endAt: '2026-12-08T16:00:00.000Z',
    allDay: false,
    timezone: 'UTC',
    location: 'Room 4B',
    status: 'confirmed',
    syncStatus: 'local_only',
    providerId: null,
    externalCalendarId: null,
    externalEventId: null,
    externalEtag: null,
    recurrenceRule: null,
    sourceNoteId: 'note-1',
    sourceQuote: 'Weekly review on Tuesday at 15:00',
    reminderMinutesBefore: 15,
    version: 1,
    syncSeq: 30,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function makeAiActivityFixture(overrides: Partial<AiActivityEntry> = {}): AiActivityEntry {
  return {
    id: 'ext-1',
    noteId: 'note-1',
    userId: 'user-1',
    actionType: 'text_extract',
    status: 'completed',
    creditsCharged: 1,
    modelId: 'deepseek/deepseek-v4.1-flash',
    itemsCreated: 2,
    itemsUpdated: 0,
    itemsDismissed: 0,
    summary: 'Extracted 1 task and 1 event',
    errorCode: null,
    createdAt: NOW,
    completedAt: NOW,
    ...overrides,
  };
}

function makeAiExtractionOutputFixture(
  overrides: Partial<AiExtractionOutput> = {},
): AiExtractionOutput {
  return {
    suggestedTitle: 'Weekly errands & checkup',
    summary: 'Groceries and a dentist appointment next week.',
    extractedTextFromMedia: null,
    detectedLanguage: 'en',
    tags: [
      {
        type: 'tag',
        name: 'Personal',
        slug: 'personal',
        sourceQuote: 'Buy groceries',
        confidence: 0.92,
        reconciliationAction: 'create',
      },
    ],
    tasks: [
      {
        type: 'task',
        title: 'Buy groceries',
        description: null,
        priority: 'medium',
        dueAt: '2026-12-09T18:00:00.000Z',
        estimatedMinutes: 30,
        subtasks: ['Milk', 'Bread'],
        sourceQuote: 'Buy groceries',
        confidence: 0.95,
        reconciliationAction: 'create',
      },
    ],
    events: [
      {
        type: 'event',
        title: 'Dentist appointment',
        description: null,
        startAt: '2026-12-10T15:00:00.000Z',
        endAt: '2026-12-10T16:00:00.000Z',
        allDay: false,
        location: null,
        conflictDetected: false,
        suggestedAlternativeSlot: null,
        sourceQuote: 'schedule dentist appointment',
        confidence: 0.9,
        reconciliationAction: 'create',
      },
    ],
    inMindItems: [
      {
        type: 'in_mind',
        title: 'Compare dental insurance options',
        context: 'Check before year-end renewal',
        suggestedNudgeDays: 5,
        sourceQuote: 'dentist appointment',
        confidence: 0.78,
        reconciliationAction: 'create',
      },
    ],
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

describe('AI, Tasks, Calendar, and Search API namespaces', () => {
  it('supports ai.extractNote, ai.runQuickAction, and ai.listActivity with query encoding', async () => {
    const extractResponse: AiExtractNoteResponse = {
      extraction: makeAiActivityFixture(),
      output: makeAiExtractionOutputFixture(),
      creditsRemaining: 87,
      actionType: 'text_extract',
    };

    const activityEntry = makeAiActivityFixture({ id: 'ext-2', noteId: 'note/special' });

    const quickSubtasksResponse: AiQuickActionResponse = {
      action: 'extract_subtasks',
      output: {
        action: 'extract_subtasks',
        summary: null,
        clarifiedText: null,
        task: null,
        subtasks: ['Call clinic', 'Confirm insurance card'],
      },
      modelId: 'deepseek/deepseek-v4.1-flash',
      creditsCharged: 1,
      creditsRemaining: 86,
      extraction: makeAiActivityFixture({ id: 'ext-quick-1' }),
    };

    const quickSummarizeResponse: AiQuickActionResponse = {
      action: 'summarize',
      output: {
        action: 'summarize',
        summary: 'Weekly errands and dentist visit.',
        clarifiedText: null,
        task: null,
        subtasks: [],
      },
      modelId: 'deepseek/deepseek-v4.1-flash',
      creditsCharged: 1,
      creditsRemaining: 85,
      extraction: null,
    };

    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(extractResponse))
      .mockResolvedValueOnce(jsonResponse(quickSubtasksResponse))
      .mockResolvedValueOnce(jsonResponse(quickSummarizeResponse))
      .mockResolvedValueOnce(jsonResponse({ items: [activityEntry] }))
      .mockResolvedValueOnce(jsonResponse({ items: [] }));

    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const extracted = await client.ai.extractNote({
      noteId: 'note-1',
      timezone: 'America/Mexico_City',
      locale: 'es',
      forceReanalyze: true,
    });
    expect(extracted).toEqual(extractResponse);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${BASE_URL}/v1/ai/extract`);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      noteId: 'note-1',
      timezone: 'America/Mexico_City',
      locale: 'es',
      forceReanalyze: true,
    });

    const subtasksAction = await client.ai.runQuickAction({
      action: 'extract_subtasks',
      text: 'Schedule dentist appointment and confirm coverage',
      noteId: 'note-1',
      locale: 'en',
    });
    expect(subtasksAction).toEqual(quickSubtasksResponse);
    expect(subtasksAction.output.subtasks).toEqual(['Call clinic', 'Confirm insurance card']);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`${BASE_URL}/v1/ai/quick-action`);
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('POST');

    const summarizeAction = await client.ai.runQuickAction({
      action: 'summarize',
      text: 'Long paragraph about weekly plans and reminders.',
    });
    expect(summarizeAction.output.summary).toBe('Weekly errands and dentist visit.');
    expect(summarizeAction.extraction).toBeNull();

    const filteredActivity = await client.ai.listActivity({
      noteId: 'note/special',
      limit: 10,
    });
    expect(filteredActivity.items).toHaveLength(1);
    expect(filteredActivity.items[0]?.id).toBe('ext-2');
    expect(fetchMock.mock.calls[3]?.[0]).toBe(
      `${BASE_URL}/v1/ai/activity?noteId=note%2Fspecial&limit=10`,
    );

    const allActivity = await client.ai.listActivity();
    expect(allActivity.items).toEqual([]);
    expect(fetchMock.mock.calls[4]?.[0]).toBe(`${BASE_URL}/v1/ai/activity`);
  });

  it('handles 402 INSUFFICIENT_CREDITS, 401 UNAUTHORIZED, and invalid AI schemas', async () => {
    const onUnauthorized = vi.fn<(error: CedarApiError) => Promise<void>>().mockResolvedValue();

    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'INSUFFICIENT_CREDITS',
              message: 'Not enough credits to analyze this note',
              details: { required: 3, remaining: 1 },
              requestId: 'req-ai-402',
            },
          },
          402,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'UNAUTHORIZED',
              message: 'Session expired',
              requestId: 'req-ai-401',
            },
          },
          401,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          action: 'unsupported_action',
        }),
      );

    const client = createCedarApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchMock,
      onUnauthorized,
    });

    await expect(client.ai.extractNote({ noteId: 'note-1' })).rejects.toSatisfy(
      (error: unknown) => {
        return (
          isInsufficientCreditsError(error) &&
          error.status === 402 &&
          error.requestId === 'req-ai-402' &&
          error.details?.remaining === 1
        );
      },
    );
    expect(onUnauthorized).not.toHaveBeenCalled();

    await expect(
      client.ai.runQuickAction({ action: 'make_task', text: 'Call doctor' }),
    ).rejects.toSatisfy((error: unknown) => {
      return isUnauthorizedError(error) && error.status === 401 && error.requestId === 'req-ai-401';
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    await expect(
      client.ai.runQuickAction({ action: 'clarify', text: 'Unclear draft' }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        isCedarApiError(error) &&
        error.code === 'INTERNAL_ERROR' &&
        Array.isArray(error.details?.issues)
      );
    });
  });

  it('supports tasks CRUD, subtasks, query param encoding, and 401 handling', async () => {
    const task = makeTaskFixture();
    const updatedTask = makeTaskFixture({
      title: 'Confirmed dentist visit',
      status: 'in_progress',
      archived: true,
      version: 2,
      syncSeq: 22,
    });
    const addedSubtask = makeSubtaskFixture({ id: 'sub-2', title: 'Bring ID card', sortOrder: 1 });
    const updatedSubtask = makeSubtaskFixture({
      id: 'sub-2',
      title: 'Bring ID card',
      completed: true,
      version: 2,
      syncSeq: 23,
    });
    const onUnauthorized = vi.fn();

    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse({ tasks: [task] }))
      .mockResolvedValueOnce(jsonResponse({ tasks: [] }))
      .mockResolvedValueOnce(jsonResponse(task, 201))
      .mockResolvedValueOnce(jsonResponse(updatedTask))
      .mockResolvedValueOnce(jsonResponse({ deleted: true, id: 'task-1', syncSeq: 24 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse(addedSubtask, 201))
      .mockResolvedValueOnce(jsonResponse(updatedSubtask))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'UNAUTHORIZED',
              message: 'Authentication required',
              requestId: 'req-task-401',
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

    const listed = await client.tasks.list({
      status: 'todo',
      includeArchived: true,
      noteId: 'note/with space',
      limit: 20,
    });
    expect(listed.tasks).toHaveLength(1);
    expect(listed.tasks[0]?.subtasks).toHaveLength(1);
    expect(listed.tasks[0]?.archived).toBe(false);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `${BASE_URL}/v1/tasks?status=todo&includeArchived=true&noteId=note%2Fwith+space&limit=20`,
    );

    const listedDefault = await client.tasks.list();
    expect(listedDefault.tasks).toEqual([]);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`${BASE_URL}/v1/tasks`);

    const createInput: CreateTaskInput = {
      title: 'Schedule dentist appointment',
      priority: 'high',
      dueAt: '2026-12-10T15:00:00.000Z',
      subtasks: [{ title: 'Prepare checklist' }],
    };
    const created = await client.tasks.create(createInput);
    expect(created.id).toBe('task-1');
    expect(fetchMock.mock.calls[2]?.[0]).toBe(`${BASE_URL}/v1/tasks`);
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('POST');

    const patch: UpdateTaskPatch = {
      title: 'Confirmed dentist visit',
      status: 'in_progress',
      archived: true,
      expectedVersion: 1,
    };
    const updated = await client.tasks.update('task/special', patch);
    expect(updated.version).toBe(2);
    expect(updated.archived).toBe(true);
    expect(fetchMock.mock.calls[3]?.[0]).toBe(`${BASE_URL}/v1/tasks/task%2Fspecial`);
    expect(fetchMock.mock.calls[3]?.[1]?.method).toBe('PATCH');

    const deletedJson = await client.tasks.delete('task-1');
    expect(deletedJson).toEqual({ deleted: true, id: 'task-1', syncSeq: 24 });
    expect(fetchMock.mock.calls[4]?.[1]?.method).toBe('DELETE');

    const deletedEmpty = await client.tasks.delete('task-2');
    expect(deletedEmpty).toEqual({ id: 'task-2', deleted: true });

    const createdSub = await client.tasks.addSubtask('task/1', 'Bring ID card');
    expect(createdSub.id).toBe('sub-2');
    expect(fetchMock.mock.calls[6]?.[0]).toBe(`${BASE_URL}/v1/tasks/task%2F1/subtasks`);
    expect(fetchMock.mock.calls[6]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[6]?.[1]?.body))).toEqual({
      title: 'Bring ID card',
    });

    const subPatch: UpdateSubtaskInput = { completed: true };
    const toggledSub = await client.tasks.updateSubtask('task/1', 'sub/2', subPatch);
    expect(toggledSub.completed).toBe(true);
    expect(fetchMock.mock.calls[7]?.[0]).toBe(`${BASE_URL}/v1/tasks/task%2F1/subtasks/sub%2F2`);
    expect(fetchMock.mock.calls[7]?.[1]?.method).toBe('PATCH');

    await expect(client.tasks.list()).rejects.toSatisfy((error: unknown) => {
      return isUnauthorizedError(error) && error.status === 401;
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('supports calendar event CRUD, free-busy slot validation, and query encoding', async () => {
    const event = makeCalendarEventFixture();
    const updatedEvent = makeCalendarEventFixture({
      title: 'Weekly review (rescheduled)',
      startAt: '2026-12-09T15:00:00.000Z',
      endAt: '2026-12-09T16:00:00.000Z',
      version: 2,
      syncSeq: 31,
    });
    const freeBusyFixture: FreeBusyResponse = {
      from: '2026-12-08T00:00:00.000Z',
      to: '2026-12-15T00:00:00.000Z',
      slots: [
        {
          startAt: '2026-12-08T15:00:00.000Z',
          endAt: '2026-12-08T16:00:00.000Z',
          source: 'internal',
        },
      ],
    };

    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse({ events: [event] }))
      .mockResolvedValueOnce(jsonResponse({ events: [] }))
      .mockResolvedValueOnce(jsonResponse(event, 201))
      .mockResolvedValueOnce(jsonResponse(updatedEvent))
      .mockResolvedValueOnce(jsonResponse({ deleted: true, id: 'evt-1', syncSeq: 32 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse(freeBusyFixture))
      .mockResolvedValueOnce(
        jsonResponse({
          from: '2026-12-08T00:00:00.000Z',
          to: '2026-12-15T00:00:00.000Z',
          slots: [
            {
              startAt: '2026-12-08T16:00:00.000Z',
              endAt: '2026-12-08T15:00:00.000Z',
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'UNAUTHORIZED',
              message: 'Authentication required',
              requestId: 'req-cal-401',
            },
          },
          401,
        ),
      );

    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const listed = await client.calendar.listEvents({
      from: '2026-12-08T00:00:00+00:00',
      to: '2026-12-15T00:00:00+00:00',
    });
    expect(listed.events).toHaveLength(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `${BASE_URL}/v1/calendar/events?from=2026-12-08T00%3A00%3A00%2B00%3A00&to=2026-12-15T00%3A00%3A00%2B00%3A00`,
    );

    const listedAll = await client.calendar.listEvents();
    expect(listedAll.events).toEqual([]);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`${BASE_URL}/v1/calendar/events`);

    const createInput: CreateCalendarEventInput = {
      title: 'Weekly review',
      startAt: '2026-12-08T15:00:00.000Z',
      endAt: '2026-12-08T16:00:00.000Z',
      timezone: 'UTC',
      location: 'Room 4B',
    };
    const created = await client.calendar.createEvent(createInput);
    expect(created.id).toBe('evt-1');
    expect(fetchMock.mock.calls[2]?.[0]).toBe(`${BASE_URL}/v1/calendar/events`);
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('POST');

    const updateInput: UpdateCalendarEventInput = {
      title: 'Weekly review (rescheduled)',
      startAt: '2026-12-09T15:00:00.000Z',
      endAt: '2026-12-09T16:00:00.000Z',
      expectedVersion: 1,
    };
    const updated = await client.calendar.updateEvent('evt/special', updateInput);
    expect(updated.version).toBe(2);
    expect(fetchMock.mock.calls[3]?.[0]).toBe(`${BASE_URL}/v1/calendar/events/evt%2Fspecial`);
    expect(fetchMock.mock.calls[3]?.[1]?.method).toBe('PATCH');

    const removed = await client.calendar.deleteEvent('evt-1');
    expect(removed).toEqual({ deleted: true, id: 'evt-1', syncSeq: 32 });
    expect(fetchMock.mock.calls[4]?.[0]).toBe(`${BASE_URL}/v1/calendar/events/evt-1`);
    expect(fetchMock.mock.calls[4]?.[1]?.method).toBe('DELETE');

    const removedEmpty = await client.calendar.deleteEvent('evt-2');
    expect(removedEmpty).toEqual({ id: 'evt-2', deleted: true });

    const freeBusy = await client.calendar.getFreeBusy({
      from: '2026-12-08T00:00:00.000Z',
      to: '2026-12-15T00:00:00.000Z',
    });
    expect(freeBusy).toEqual(freeBusyFixture);
    expect(fetchMock.mock.calls[6]?.[0]).toBe(
      `${BASE_URL}/v1/calendar/free-busy?from=2026-12-08T00%3A00%3A00.000Z&to=2026-12-15T00%3A00%3A00.000Z`,
    );

    await expect(
      client.calendar.getFreeBusy({
        from: '2026-12-08T00:00:00.000Z',
        to: '2026-12-15T00:00:00.000Z',
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        isCedarApiError(error) &&
        error.code === 'INTERNAL_ERROR' &&
        Array.isArray(error.details?.issues)
      );
    });

    await expect(
      client.calendar.getFreeBusy({
        from: '2026-12-08T00:00:00.000Z',
        to: '2026-12-15T00:00:00.000Z',
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        isUnauthorizedError(error) && error.status === 401 && error.requestId === 'req-cal-401'
      );
    });
  });

  it('supports search.query with diacritics, special characters, optional limit, and 401 errors', async () => {
    const searchResponse: SearchQueryResponse = {
      query: 'reunión semanal',
      results: [
        {
          entityId: 'note-1',
          entityType: 'note',
          title: 'Reunión semanal de equipo',
          snippet: 'Revisar pendientes de la <mark>reunión</mark> semanal',
          updatedAt: NOW,
        },
        {
          entityId: 'task-1',
          entityType: 'task',
          title: 'Enviar minutas de reunión',
          snippet: 'Compartir resumen antes del viernes',
          updatedAt: NOW,
        },
        {
          entityId: 'evt-1',
          entityType: 'event',
          title: 'Reunión semanal',
          snippet: 'Sala 4B',
          updatedAt: NOW,
        },
      ],
    };

    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(searchResponse))
      .mockResolvedValueOnce(jsonResponse({ query: '"budget" OR *', results: [] }))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'UNAUTHORIZED',
              message: 'Not signed in',
              requestId: 'req-search-401',
            },
          },
          401,
        ),
      );

    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const withLimit = await client.search.query('reunión semanal', 15);
    expect(withLimit.results).toHaveLength(3);
    expect(withLimit.results.map((r) => r.entityType)).toEqual(['note', 'task', 'event']);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `${BASE_URL}/v1/search?q=reuni%C3%B3n+semanal&limit=15`,
    );

    const withoutLimit = await client.search.query('"budget" OR *');
    expect(withoutLimit.results).toEqual([]);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`${BASE_URL}/v1/search?q=%22budget%22+OR+*`);

    await expect(client.search.query('test')).rejects.toSatisfy((error: unknown) => {
      return (
        isUnauthorizedError(error) && error.status === 401 && error.requestId === 'req-search-401'
      );
    });
  });

  it('supports calendar connections, in-mind items, notifications, account export/delete, and same-origin uploads', async () => {
    const connection = {
      id: 'conn-1',
      userId: 'user-1',
      providerId: 'google' as const,
      externalAccountEmail: 'member@example.com',
      externalCalendarId: 'primary',
      calendarName: 'Principal',
      status: 'active' as const,
      lastSyncedAt: NOW,
      watchExpiresAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const inMindItem = {
      id: 'im-1',
      userId: 'user-1',
      title: 'Cotizar seguro anual',
      context: 'Vence el proximo mes',
      status: 'active' as const,
      nudgeIntervalDays: 3,
      nextNudgeAt: NOW,
      nudgeCount: 0,
      ignoredNudgeCount: 0,
      sourceNoteId: null,
      sourceQuote: null,
      version: 1,
      syncSeq: 5,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    };

    const scheduledTask = makeTaskFixture({ id: 'task-im-1', title: 'Cotizar seguro anual' });

    const notificationItem = {
      id: 'notif-1',
      userId: 'user-1',
      kind: 'in_mind_nudge' as const,
      entityType: 'in_mind' as const,
      entityId: 'im-1',
      title: 'En mente: Cotizar seguro anual',
      body: 'Quieres agendarlo para hoy?',
      deepLink: '/tasks?view=in_mind',
      readAt: null,
      dismissedAt: null,
      createdAt: NOW,
    };

    const prefs = {
      locale: 'es' as const,
      theme: 'dark' as const,
      timezone: 'America/Mexico_City',
      defaultAiEnabled: true,
      autoAcceptAi: false,
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
      morningDigestTime: '08:00',
      morningDigestEmailEnabled: false,
      activePushSubscriptions: 1,
    };

    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse({ connections: [connection], googleConfigured: true }))
      .mockResolvedValueOnce(jsonResponse({ url: 'https://accounts.google.com/o/oauth2/v2/auth' }))
      .mockResolvedValueOnce(
        jsonResponse({
          connectionId: 'conn-1',
          syncedEvents: 4,
          deletedEvents: 1,
          lastSyncedAt: NOW,
          status: 'active',
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ id: 'conn-1', deleted: true }))
      .mockResolvedValueOnce(jsonResponse({ items: [inMindItem] }))
      .mockResolvedValueOnce(jsonResponse(inMindItem, 201))
      .mockResolvedValueOnce(
        jsonResponse({ item: { ...inMindItem, status: 'scheduled' }, task: scheduledTask }),
      )
      .mockResolvedValueOnce(jsonResponse({ ...inMindItem, status: 'snoozed' }))
      .mockResolvedValueOnce(jsonResponse({ ...inMindItem, status: 'done' }))
      .mockResolvedValueOnce(jsonResponse({ items: [notificationItem], unreadCount: 1 }))
      .mockResolvedValueOnce(jsonResponse({ ...notificationItem, readAt: NOW }))
      .mockResolvedValueOnce(jsonResponse({ updated: 1 }))
      .mockResolvedValueOnce(jsonResponse({ configured: true, publicKey: 'VAPID_PUB_KEY_TEST' }))
      .mockResolvedValueOnce(jsonResponse(prefs))
      .mockResolvedValueOnce(
        jsonResponse({
          exportedAt: NOW,
          schemaVersion: 1,
          user: {
            id: 'user-1',
            email: 'member@example.com',
            name: 'Member',
            locale: 'es',
            timezone: 'UTC',
            createdAt: NOW,
          },
          notes: [],
          tasks: [],
          calendarEvents: [],
          inMindItems: [inMindItem],
          tags: [],
          credits: null,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          deleted: true,
          deletedAt: NOW,
          purgedR2Objects: 2,
          revokedConnections: 1,
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const client = createCedarApiClient({ baseUrl: '', fetchImpl: fetchMock });

    const conns = await client.calendar.listConnections();
    expect(conns.connections).toHaveLength(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/v1/calendar/connections');

    const connectUrl = await client.calendar.startGoogleConnect({ returnUrl: '/settings' });
    expect(connectUrl.url).toContain('accounts.google.com');

    const syncRes = await client.calendar.syncConnection('conn-1');
    expect(syncRes.syncedEvents).toBe(4);

    const disc = await client.calendar.disconnectConnection('conn-1');
    expect(disc.deleted).toBe(true);

    const listedIm = await client.inMind.list({ status: 'open' });
    expect(listedIm.items).toHaveLength(1);
    expect(fetchMock.mock.calls[4]?.[0]).toBe('/v1/in-mind?status=open');

    const createdIm = await client.inMind.create({ title: 'Cotizar seguro anual' });
    expect(createdIm.id).toBe('im-1');

    const scheduled = await client.inMind.scheduleToday('im-1');
    expect(scheduled.task.id).toBe('task-im-1');

    const snoozed = await client.inMind.snooze('im-1', { days: 3 });
    expect(snoozed.status).toBe('snoozed');

    const doneIm = await client.inMind.complete('im-1');
    expect(doneIm.status).toBe('done');

    const notifs = await client.notifications.list({ unreadOnly: true });
    expect(notifs.unreadCount).toBe(1);

    const readNotif = await client.notifications.markRead('notif-1');
    expect(readNotif.readAt).toBe(NOW);

    const readAll = await client.notifications.markAllRead();
    expect(readAll.updated).toBe(1);

    const vapid = await client.notifications.getVapidPublicKey();
    expect(vapid.configured).toBe(true);

    const updatedPrefs = await client.notifications.updatePreferences({ quietHoursStart: '22:00' });
    expect(updatedPrefs.quietHoursStart).toBe('22:00');

    const exported = await client.account.exportData();
    expect(exported.inMindItems).toHaveLength(1);

    const deletedAcc = await client.account.deleteAccount({ confirm: true });
    expect(deletedAcc.deleted).toBe(true);

    await client.attachments.uploadToPresignedUrl(
      '/v1/attachments/att-1/upload?token=abc',
      new Uint8Array([1, 2]).buffer,
      {
        'Content-Type': 'image/webp',
      },
    );
    expect(fetchMock.mock.calls[16]?.[0]).toBe('/v1/attachments/att-1/upload?token=abc');
    expect(fetchMock.mock.calls[16]?.[1]?.credentials).toBe('include');
  });
});

describe('Notes list normalization, sync conflict fields, and AI timeouts/signals', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('normalizes GET /v1/notes { notes, nextCursor, hasMore } server payload and rejects malformed shapes', async () => {
    const note = makeNoteFixture({ id: 'note-srv-1', title: 'Server note' });

    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(
        jsonResponse({ notes: [note], nextCursor: 'cursor-next', hasMore: true }),
      )
      .mockResolvedValueOnce(jsonResponse({ items: [note], nextCursor: null, hasMore: false }))
      .mockResolvedValueOnce(jsonResponse({ nextCursor: null, hasMore: false }))
      .mockResolvedValueOnce(jsonResponse({ notes: [{ id: 'broken-note' }], hasMore: false }));

    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const fromNotesKey = await client.notes.list({ limit: 10 });
    expect(fromNotesKey).toEqual({
      items: [note],
      nextCursor: 'cursor-next',
      hasMore: true,
    });

    const fromItemsKey = await client.notes.list();
    expect(fromItemsKey).toEqual({
      items: [note],
      nextCursor: null,
      hasMore: false,
    });

    // Neither items nor notes must fail schema validation
    await expect(client.notes.list()).rejects.toSatisfy((error: unknown) => {
      return (
        isCedarApiError(error) &&
        error.code === 'INTERNAL_ERROR' &&
        Array.isArray(error.details?.issues)
      );
    });

    // Invalid element inside notes array must fail strict NoteSchema validation
    await expect(client.notes.list()).rejects.toSatisfy((error: unknown) => {
      return (
        isCedarApiError(error) &&
        error.code === 'INTERNAL_ERROR' &&
        Array.isArray(error.details?.issues)
      );
    });
  });

  it('preserves conflictCopyId and conflictCopyBody in sync.push conflict_resolved results', async () => {
    const pushResponse: SyncPushResponse = {
      serverSeq: 88,
      serverTime: NOW,
      results: [
        {
          mutationId: 'mut-conflict-1',
          entityType: 'note',
          entityId: 'note-1',
          status: 'conflict_resolved',
          serverVersion: 4,
          syncSeq: 88,
          conflictCopySaved: true,
          conflictCopyId: 'cc-server-1',
          conflictCopyBody: 'Displaced server text preserved in conflict copy',
        },
      ],
    };

    const fetchMock = vi.fn<FetchLike>().mockResolvedValueOnce(jsonResponse(pushResponse));
    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const pushed = await client.sync.push({
      clientId: 'web-client-1',
      mutations: [
        {
          mutationId: 'mut-conflict-1',
          entityType: 'note',
          entityId: 'note-1',
          op: 'upsert',
          baseVersion: 2,
          payload: { body: 'Winning client edit' },
          clientUpdatedAt: NOW,
        },
      ],
    });

    expect(pushed.results[0]).toEqual(pushResponse.results[0]);
    expect(pushed.results[0]?.conflictCopyId).toBe('cc-server-1');
    expect(pushed.results[0]?.conflictCopyBody).toBe(
      'Displaced server text preserved in conflict copy',
    );
  });

  it('applies 60s timeout to AI endpoints while keeping 15s default on non-AI endpoints and forwards AbortSignal', async () => {
    vi.useFakeTimers();

    const makeHangingFetch = () =>
      vi.fn<FetchLike>((_input, init) => {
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

    expect(DEFAULT_TIMEOUT_MS).toBe(15_000);
    expect(AI_TIMEOUT_MS).toBe(60_000);

    // 1. Non-AI request aborts at 15s
    const nonAiFetch = makeHangingFetch();
    const client = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: nonAiFetch });
    const nonAiPromise = client.notes.list().catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(15_000);
    const nonAiErr = await nonAiPromise;
    expect(isCedarApiError(nonAiErr) && nonAiErr.isTimeout).toBe(true);

    // 2. ai.extractNote stays alive past 15s and aborts at 60s
    const extractFetch = makeHangingFetch();
    const extractClient = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: extractFetch });
    let extractSettled = false;
    const extractPromise = extractClient.ai.extractNote({ noteId: 'note-1' }).then(
      () => {
        extractSettled = true;
        return null;
      },
      (err: unknown) => {
        extractSettled = true;
        return err;
      },
    );

    await vi.advanceTimersByTimeAsync(59_999);
    expect(extractSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const extractErr = await extractPromise;
    expect(isCedarApiError(extractErr) && extractErr.isTimeout).toBe(true);

    // 3. ai.runQuickAction stays alive past 15s and aborts at 60s
    const quickFetch = makeHangingFetch();
    const quickClient = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: quickFetch });
    let quickSettled = false;
    const quickPromise = quickClient.ai
      .runQuickAction({ action: 'summarize', text: 'Summarize long note' })
      .then(
        () => {
          quickSettled = true;
          return null;
        },
        (err: unknown) => {
          quickSettled = true;
          return err;
        },
      );

    await vi.advanceTimersByTimeAsync(59_999);
    expect(quickSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const quickErr = await quickPromise;
    expect(isCedarApiError(quickErr) && quickErr.isTimeout).toBe(true);

    // 4. Caller-supplied AbortSignal aborts AI endpoints immediately with isTimeout: false
    const abortFetch = makeHangingFetch();
    const abortClient = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: abortFetch });
    const controller = new AbortController();
    const abortedExtractPromise = abortClient.ai
      .extractNote({ noteId: 'note-1' }, { signal: controller.signal })
      .catch((err: unknown) => err);
    controller.abort();
    const abortedErr = await abortedExtractPromise;
    expect(isCedarApiError(abortedErr)).toBe(true);
    if (isCedarApiError(abortedErr)) {
      expect(abortedErr.isNetworkError).toBe(true);
      expect(abortedErr.isTimeout).toBe(false);
    }

    // 5. Explicit per-call timeoutMs overrides AI_TIMEOUT_MS
    const overrideFetch = makeHangingFetch();
    const overrideClient = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: overrideFetch });
    const overridePromise = overrideClient.ai
      .runQuickAction({ action: 'clarify', text: 'Draft' }, { timeoutMs: 2_500 })
      .catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(2_500);
    const overrideErr = await overridePromise;
    expect(isCedarApiError(overrideErr) && overrideErr.isTimeout).toBe(true);
  });
});

describe('@cedar/api-client/lite zero-Zod client', () => {
  it('normalizes { notes } -> { items } without Zod and preserves optional pagination fields', async () => {
    const note = makeNoteFixture();
    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse({ notes: [note], nextCursor: 'cur-2', hasMore: true }))
      .mockResolvedValueOnce(jsonResponse({ notes: [note] }))
      .mockResolvedValueOnce(jsonResponse({ items: [note], nextCursor: null, hasMore: false }));

    const client = createLiteCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    const fromNotesWithPagination = await client.notes.list({ limit: 10 });
    expect(fromNotesWithPagination).toEqual({
      items: [note],
      nextCursor: 'cur-2',
      hasMore: true,
    });

    const fromNotesMinimal = await client.notes.list();
    expect(fromNotesMinimal).toEqual({ items: [note] });
    expect('nextCursor' in fromNotesMinimal).toBe(false);
    expect('hasMore' in fromNotesMinimal).toBe(false);

    const fromItems = await client.notes.list();
    expect(fromItems).toEqual({
      items: [note],
      nextCursor: null,
      hasMore: false,
    });
  });

  it('handles structured API error envelopes and error guards cleanly in lite mode', async () => {
    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'CONFLICT',
              message: 'Version conflict',
              details: { serverVersion: 5 },
              requestId: 'req-409',
            },
          },
          409,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'RATE_LIMITED',
              message: 'Too many requests',
              details: { retryAfterSeconds: 30 },
            },
          },
          429,
          { 'x-request-id': 'req-429' },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'INSUFFICIENT_CREDITS',
              message: 'Out of credits',
              details: { required: 1, remaining: 0 },
            },
          },
          402,
        ),
      );

    const client = createLiteCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fetchMock });

    let conflictErr: unknown;
    try {
      await client.notes.update('note-1', { body: 'Edited', expectedVersion: 1 });
    } catch (error) {
      conflictErr = error;
    }
    expect(isCedarApiError(conflictErr)).toBe(true);
    expect(isLiteConflictError(conflictErr)).toBe(true);
    expect(isConflictError(conflictErr)).toBe(true);
    expect(isLiteUnauthorizedError(conflictErr)).toBe(false);
    if (isCedarApiError(conflictErr)) {
      expect(conflictErr.code).toBe('CONFLICT');
      expect(conflictErr.status).toBe(409);
      expect(conflictErr.message).toBe('Version conflict');
      expect(conflictErr.requestId).toBe('req-409');
      expect(conflictErr.details).toEqual({ serverVersion: 5 });
    }

    let rateLimitErr: unknown;
    try {
      await client.notes.list();
    } catch (error) {
      rateLimitErr = error;
    }
    expect(isRateLimitedError(rateLimitErr)).toBe(true);
    if (isCedarApiError(rateLimitErr)) {
      expect(rateLimitErr.code).toBe('RATE_LIMITED');
      expect(rateLimitErr.status).toBe(429);
      expect(rateLimitErr.requestId).toBe('req-429');
      expect(rateLimitErr.details).toEqual({ retryAfterSeconds: 30 });
    }

    let creditsErr: unknown;
    try {
      await client.ai.extractNote({ noteId: 'note-1' });
    } catch (error) {
      creditsErr = error;
    }
    expect(isLiteInsufficientCreditsError(creditsErr)).toBe(true);
    if (isCedarApiError(creditsErr)) {
      expect(creditsErr.code).toBe('INSUFFICIENT_CREDITS');
      expect(creditsErr.details).toEqual({ required: 1, remaining: 0 });
    }
  });

  it('supports calendar.listCalendars and calendar.updateConnection in both full and zero-Zod lite clients', async () => {
    const calendarsPayload = {
      calendars: [
        {
          id: 'member@example.com',
          summary: 'Personal',
          primary: true,
          accessRole: 'owner',
          timeZone: 'America/Mexico_City',
          backgroundColor: '#9fe1e7',
        },
        {
          id: 'work@group.calendar.google.com',
          summary: 'Work',
          primary: false,
          accessRole: 'writer',
          timeZone: 'America/Mexico_City',
          backgroundColor: '#4986e7',
        },
      ],
    };

    const updatedConnectionPayload = {
      id: 'conn/1',
      userId: 'user-1',
      providerId: 'google' as const,
      externalAccountEmail: 'member@example.com',
      externalCalendarId: 'work@group.calendar.google.com',
      calendarName: 'Work',
      status: 'active' as const,
      lastSyncedAt: NOW,
      watchExpiresAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const fullFetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(calendarsPayload))
      .mockResolvedValueOnce(jsonResponse(updatedConnectionPayload))
      .mockResolvedValueOnce(jsonResponse({ calendars: [{ id: '' }] }));

    const fullClient = createCedarApiClient({ baseUrl: BASE_URL, fetchImpl: fullFetchMock });

    const listed = await fullClient.calendar.listCalendars('conn/1');
    expect(listed.calendars).toHaveLength(2);
    expect(listed.calendars[1]?.backgroundColor).toBe('#4986e7');
    expect(fullFetchMock.mock.calls[0]?.[0]).toBe(
      `${BASE_URL}/v1/calendar/connections/conn%2F1/calendars`,
    );
    expect(fullFetchMock.mock.calls[0]?.[1]?.method).toBe('GET');

    const updated = await fullClient.calendar.updateConnection('conn/1', {
      externalCalendarId: 'work@group.calendar.google.com',
      calendarName: 'Work',
    });
    expect(updated.externalCalendarId).toBe('work@group.calendar.google.com');
    expect(updated.calendarName).toBe('Work');
    expect(fullFetchMock.mock.calls[1]?.[0]).toBe(`${BASE_URL}/v1/calendar/connections/conn%2F1`);
    expect(fullFetchMock.mock.calls[1]?.[1]?.method).toBe('PATCH');
    expect(JSON.parse(String(fullFetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      externalCalendarId: 'work@group.calendar.google.com',
      calendarName: 'Work',
    });

    // Full client validates response with Zod
    await expect(fullClient.calendar.listCalendars('conn/1')).rejects.toSatisfy(
      (error: unknown) =>
        isCedarApiError(error) &&
        error.code === 'INTERNAL_ERROR' &&
        Array.isArray(error.details?.issues),
    );

    // Lite zero-Zod client works identically for valid payloads
    const liteFetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(calendarsPayload))
      .mockResolvedValueOnce(jsonResponse(updatedConnectionPayload));

    const liteClient = createLiteCedarApiClient({ baseUrl: BASE_URL, fetchImpl: liteFetchMock });

    const liteListed = await liteClient.calendar.listCalendars('conn/1');
    expect(liteListed.calendars).toEqual(calendarsPayload.calendars);
    expect(liteFetchMock.mock.calls[0]?.[0]).toBe(
      `${BASE_URL}/v1/calendar/connections/conn%2F1/calendars`,
    );

    const liteUpdated = await liteClient.calendar.updateConnection('conn/1', {
      externalCalendarId: 'work@group.calendar.google.com',
      calendarName: 'Work',
    });
    expect(liteUpdated).toEqual(updatedConnectionPayload);
    expect(liteFetchMock.mock.calls[1]?.[0]).toBe(`${BASE_URL}/v1/calendar/connections/conn%2F1`);
    expect(liteFetchMock.mock.calls[1]?.[1]?.method).toBe('PATCH');
  });
});
