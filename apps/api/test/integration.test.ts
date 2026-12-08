import {
  ApiErrorResponseSchema,
  CreditSummarySchema,
  NoteAttachmentSchema,
  NoteSchema,
  PresignAttachmentResponseSchema,
  SyncPullResponseSchema,
  SyncPushResponseSchema,
} from '@cedar/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppEnv } from '../src/env';
import { TURNSTILE_DUMMY_ALWAYS_PASS_SECRET } from '../src/modules/auth';

const TEST_AUTH_SECRET = 'cedar-integration-auth-secret-key-at-least-32-chars';
const TEST_SIGNING_SECRET = 'cedar-integration-upload-hmac-secret-2026-test';

interface StoredR2Entry {
  key: string;
  data: Uint8Array;
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
  etag: string;
  uploaded: Date;
}

async function readValueToBytes(
  value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob,
): Promise<Uint8Array> {
  if (value === null) {
    return new Uint8Array(0);
  }
  if (typeof value === 'string') {
    return new TextEncoder().encode(value);
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value.slice(0));
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(
      value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength),
    );
  }
  if (value instanceof Blob) {
    return new Uint8Array(await value.arrayBuffer());
  }
  const reader = value.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value: chunk } = await reader.read();
    if (done) {
      break;
    }
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    chunks.push(bytes);
    total += bytes.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function bytesToReadableStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes.byteLength > 0) {
        controller.enqueue(bytes.slice(0));
      }
      controller.close();
    },
  });
}

function createMockR2Bucket(): {
  bucket: R2Bucket;
  store: Map<string, StoredR2Entry>;
} {
  const store = new Map<string, StoredR2Entry>();

  function makeR2Object(entry: StoredR2Entry, range?: R2Range): R2Object {
    return {
      key: entry.key,
      version: 'v1',
      size: entry.data.byteLength,
      etag: entry.etag,
      httpEtag: `"${entry.etag}"`,
      checksums: { toJSON: () => ({}) },
      uploaded: entry.uploaded,
      httpMetadata: entry.httpMetadata,
      customMetadata: entry.customMetadata,
      range,
      storageClass: 'Standard',
      writeHttpMetadata(headers: Headers) {
        if (entry.httpMetadata?.contentType) {
          headers.set('content-type', entry.httpMetadata.contentType);
        }
      },
    };
  }

  function makeR2ObjectBody(
    entry: StoredR2Entry,
    slice: Uint8Array,
    range?: R2Range,
  ): R2ObjectBody {
    let used = false;
    const base = makeR2Object(entry, range);
    return {
      ...base,
      writeHttpMetadata: base.writeHttpMetadata,
      get body(): ReadableStream {
        used = true;
        return bytesToReadableStream(slice);
      },
      get bodyUsed(): boolean {
        return used;
      },
      async arrayBuffer(): Promise<ArrayBuffer> {
        used = true;
        const copy = new Uint8Array(slice.byteLength);
        copy.set(slice);
        return copy.buffer;
      },
      async bytes(): Promise<Uint8Array> {
        used = true;
        return slice.slice(0);
      },
      async text(): Promise<string> {
        used = true;
        return new TextDecoder().decode(slice);
      },
      async json<T>(): Promise<T> {
        used = true;
        return JSON.parse(new TextDecoder().decode(slice)) as T;
      },
      async blob(): Promise<Blob> {
        used = true;
        const copy = new Uint8Array(slice.byteLength);
        copy.set(slice);
        return new Blob([copy.buffer]);
      },
    };
  }

  function resolveHttpMetadata(
    input: R2HTTPMetadata | Headers | undefined,
  ): R2HTTPMetadata | undefined {
    if (!input) {
      return undefined;
    }
    if (input instanceof Headers) {
      return {
        contentType: input.get('content-type') ?? undefined,
        contentDisposition: input.get('content-disposition') ?? undefined,
        cacheControl: input.get('cache-control') ?? undefined,
      };
    }
    return { ...input };
  }

  const bucket = {
    async head(key: string): Promise<R2Object | null> {
      const entry = store.get(key);
      return entry ? makeR2Object(entry) : null;
    },

    async get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | null> {
      const entry = store.get(key);
      if (!entry) {
        return null;
      }

      const total = entry.data.byteLength;
      let slice = entry.data;
      let appliedRange: R2Range | undefined;

      if (options?.range && !(options.range instanceof Headers)) {
        appliedRange = options.range;
        if ('suffix' in options.range) {
          const len = Math.min(options.range.suffix, total);
          slice = entry.data.subarray(Math.max(0, total - len), total);
        } else {
          const start = options.range.offset ?? 0;
          const end =
            options.range.length !== undefined
              ? Math.min(total, start + options.range.length)
              : total;
          slice = start >= total ? new Uint8Array(0) : entry.data.subarray(start, end);
        }
      }

      return makeR2ObjectBody(entry, slice, appliedRange);
    },

    async put(
      key: string,
      value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob,
      options?: R2PutOptions,
    ): Promise<R2Object> {
      const data = await readValueToBytes(value);
      const entry: StoredR2Entry = {
        key,
        data,
        httpMetadata: resolveHttpMetadata(options?.httpMetadata),
        customMetadata: options?.customMetadata ? { ...options.customMetadata } : undefined,
        etag: `etag-${data.byteLength}-${store.size + 1}`,
        uploaded: new Date(),
      };
      store.set(key, entry);
      return makeR2Object(entry);
    },

    async delete(keys: string | string[]): Promise<void> {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        store.delete(key);
      }
    },

    async list(): Promise<R2Objects> {
      return {
        objects: Array.from(store.values()).map((entry) => makeR2Object(entry)),
        truncated: false,
        delimitedPrefixes: [],
      };
    },

    createMultipartUpload(): Promise<R2MultipartUpload> {
      throw new Error('Multipart upload not implemented in mock R2Bucket');
    },

    resumeMultipartUpload(): R2MultipartUpload {
      throw new Error('Multipart upload not implemented in mock R2Bucket');
    },
  } as unknown as R2Bucket;

  return { bucket, store };
}

interface MockUserHubBinding {
  binding: AppEnv['USER_HUB'];
  getByName: ReturnType<typeof vi.fn>;
  notifySyncHint: ReturnType<typeof vi.fn>;
  fetch: ReturnType<typeof vi.fn>;
}

function createMockUserHubBinding(): MockUserHubBinding {
  const notifySyncHint = vi.fn(async (seq: number, _entityType?: string) => ({
    delivered: 1,
    seq,
  }));
  const fetch = vi.fn(async () => new Response('ws-upgraded', { status: 200 }));
  const stub = { notifySyncHint, fetch };
  const getByName = vi.fn((_name: string) => stub);

  const binding = {
    getByName,
  } as unknown as AppEnv['USER_HUB'];

  return { binding, getByName, notifySyncHint, fetch };
}

function createMockExecutionContext(): {
  ctx: ExecutionContext;
  waitUntilPromises: Promise<unknown>[];
  flushWaitUntil: () => Promise<void>;
} {
  const waitUntilPromises: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      waitUntilPromises.push(promise);
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;

  return {
    ctx,
    waitUntilPromises,
    async flushWaitUntil() {
      await Promise.allSettled(waitUntilPromises);
    },
  };
}

function extractSetCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = response.headers.get('set-cookie');
  return single ? [single] : [];
}

function toCookieHeader(setCookieHeaders: readonly string[]): string {
  return setCookieHeaders
    .map((cookie) => cookie.split(';')[0]?.trim() ?? '')
    .filter((pair) => pair.length > 0)
    .join('; ');
}

interface IntegrationHarness {
  app: ReturnType<typeof createApp>;
  db: TestD1Database;
  r2: ReturnType<typeof createMockR2Bucket>;
  hub: MockUserHubBinding;
  env: AppEnv;
  exec: ReturnType<typeof createMockExecutionContext>;
  request: (pathOrUrl: string, init?: RequestInit) => Promise<Response>;
}

function createHarness(
  openDbs: TestD1Database[],
  envOverrides: Partial<AppEnv> = {},
): IntegrationHarness {
  const db = createTestD1();
  openDbs.push(db);
  const r2 = createMockR2Bucket();
  const hub = createMockUserHubBinding();
  const exec = createMockExecutionContext();
  const app = createApp();

  const env: AppEnv = {
    DB: db,
    MEDIA_BUCKET: r2.bucket,
    USER_HUB: hub.binding,
    APP_ENV: 'development',
    API_URL: 'http://localhost:8787',
    WEB_URL: 'http://localhost:5173',
    AI_PRIMARY_MODEL: 'deepseek/deepseek-v4.1-flash',
    AI_FALLBACK_MODEL: 'anthropic/claude-haiku-5.5',
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
    TOKEN_ENCRYPTION_KEY: TEST_SIGNING_SECRET,
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    OPENROUTER_API_KEY: '',
    TURNSTILE_SECRET_KEY: '',
    VAPID_PUBLIC_KEY: '',
    VAPID_PRIVATE_KEY: '',
    VAPID_SUBJECT: '',
    ...envOverrides,
  };

  return {
    app,
    db,
    r2,
    hub,
    env,
    exec,
    request(pathOrUrl: string, init?: RequestInit): Promise<Response> {
      const targetUrl = /^https?:\/\//i.test(pathOrUrl)
        ? pathOrUrl
        : `http://localhost:8787${pathOrUrl}`;
      return Promise.resolve(app.fetch(new Request(targetUrl, init), env, exec.ctx));
    },
  };
}

interface SignUpResponsePayload {
  user: {
    id: string;
    email: string;
    name: string;
  };
}

async function signUpUser(
  h: IntegrationHarness,
  input: { name: string; email: string; password: string },
  extraHeaders?: Record<string, string>,
): Promise<{ userId: string; cookie: string; response: Response }> {
  const response = await h.request('/api/auth/sign-up/email', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:5173',
      ...extraHeaders,
    },
    body: JSON.stringify(input),
  });
  expect(response.status).toBe(200);
  const payload = (await response.json()) as SignUpResponsePayload;
  const cookie = toCookieHeader(extractSetCookies(response));
  expect(cookie).toContain('cedar.session_token=');
  return { userId: payload.user.id, cookie, response };
}

describe('Cedar API end-to-end integration', () => {
  const openDbs: TestD1Database[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('serves GET /health with 200 payload, X-Request-Id sanitization, and security headers', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const h = createHarness(openDbs);

    // Auto-generated X-Request-Id
    const res = await h.request('/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      service: string;
      timestamp: string;
    };
    expect(body.status).toBe('ok');
    expect(body.service).toBe('cedar-api');
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);

    const generatedId = res.headers.get('x-request-id');
    expect(generatedId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('permissions-policy')).toBe('camera=(), geolocation=(), payment=()');

    // Valid client-supplied X-Request-Id is preserved
    const validIdRes = await h.request('/health', {
      headers: { 'x-request-id': 'req_web-01:abc.9' },
    });
    expect(validIdRes.headers.get('x-request-id')).toBe('req_web-01:abc.9');

    // Unsafe client-supplied X-Request-Id is replaced with a fresh UUID
    const invalidIdRes = await h.request('/health', {
      headers: { 'x-request-id': 'bad id?token=leak' },
    });
    const sanitizedId = invalidIdRes.headers.get('x-request-id');
    expect(sanitizedId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(sanitizedId).not.toContain('token');
  });

  it('enforces strict CORS preflight and response headers for trusted and untrusted origins', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const h = createHarness(openDbs, {
      WEB_URL: 'http://localhost:5173, https://app.cedar.example',
    });

    // Allowed default localhost origin preflight
    const allowedPreflight = await h.request('/v1/notes', {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'Content-Type, X-Request-Id',
      },
    });
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get('access-control-allow-origin')).toBe(
      'http://localhost:5173',
    );
    expect(allowedPreflight.headers.get('access-control-allow-credentials')).toBe('true');
    expect(allowedPreflight.headers.get('access-control-allow-methods')).toBe(
      'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    );
    expect(allowedPreflight.headers.get('access-control-allow-headers')).toBe(
      'Content-Type, Authorization, X-Turnstile-Token, X-Request-Id',
    );
    expect(allowedPreflight.headers.get('access-control-expose-headers')).toBe(
      'X-Request-Id, Retry-After, Content-Range, Accept-Ranges, X-Cedar-Export-Truncated',
    );
    expect(allowedPreflight.headers.get('access-control-max-age')).toBe('600');
    expect(allowedPreflight.headers.get('x-request-id')).toBeTruthy();

    // Second comma-separated origin also succeeds
    const secondOriginRes = await h.request('/health', {
      method: 'GET',
      headers: { origin: 'https://app.cedar.example' },
    });
    expect(secondOriginRes.status).toBe(200);
    expect(secondOriginRes.headers.get('access-control-allow-origin')).toBe(
      'https://app.cedar.example',
    );
    expect(secondOriginRes.headers.get('access-control-allow-credentials')).toBe('true');

    // Untrusted origin preflight receives NO Access-Control-Allow-Origin or credentials
    const untrustedPreflight = await h.request('/v1/notes', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
      },
    });
    expect(untrustedPreflight.status).toBe(204);
    expect(untrustedPreflight.headers.get('access-control-allow-origin')).toBeNull();
    expect(untrustedPreflight.headers.get('access-control-allow-credentials')).toBeNull();

    // Prefix-spoofing origin is also rejected
    const spoofedRes = await h.request('/health', {
      method: 'GET',
      headers: { origin: 'http://localhost:5173.evil.example' },
    });
    expect(spoofedRes.headers.get('access-control-allow-origin')).toBeNull();
    expect(spoofedRes.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('executes the full authenticated Sprint 2 user journey end to end', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = createHarness(openDbs);

    // 1. Sign up via POST /api/auth/sign-up/email -> receive session cookie
    const {
      userId,
      cookie,
      response: signUpRes,
    } = await signUpUser(h, {
      name: 'Ada Cedar',
      email: 'ada@cedar.local',
      password: 'CedarPassword123!',
    });
    expect(signUpRes.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(signUpRes.headers.get('access-control-allow-credentials')).toBe('true');
    expect(signUpRes.headers.get('x-content-type-options')).toBe('nosniff');

    // 2. GET /v1/credits/summary -> 100 remaining credits (beta_free, 150 MB)
    const initialCreditsRes = await h.request('/v1/credits/summary', {
      method: 'GET',
      headers: { cookie, origin: 'http://localhost:5173' },
    });
    expect(initialCreditsRes.status).toBe(200);
    const initialCredits = CreditSummarySchema.parse(await initialCreditsRes.json());
    expect(initialCredits.planCode).toBe('beta_free');
    expect(initialCredits.totalRemaining).toBe(100);
    expect(initialCredits.storageLimitBytes).toBe(150 * 1024 * 1024);
    expect(initialCredits.storageBytesUsed).toBe(0);

    // 3. POST /v1/sync/push creating a note -> applied + triggers USER_HUB.notifySyncHint
    const noteId = 'note-sprint2-journey-1';
    const pushRes = await h.request('/v1/sync/push', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie,
      },
      body: JSON.stringify({
        clientId: 'web-browser-1',
        mutations: [
          {
            mutationId: 'mut-create-journey-1',
            entityType: 'note',
            entityId: noteId,
            op: 'upsert',
            payload: {
              title: 'Plan de Sprint 2',
              body: 'Grabar nota de voz y sincronizar en todos los dispositivos',
              captureType: 'voice',
              aiEnabled: false,
              pinned: true,
            },
            clientUpdatedAt: '2026-12-06T12:00:00.000Z',
          },
        ],
      }),
    });
    expect(pushRes.status).toBe(200);
    const pushBody = SyncPushResponseSchema.parse(await pushRes.json());
    expect(pushBody.serverSeq).toBe(1);
    expect(pushBody.results).toHaveLength(1);
    expect(pushBody.results[0]).toMatchObject({
      mutationId: 'mut-create-journey-1',
      entityType: 'note',
      entityId: noteId,
      status: 'applied',
      serverVersion: 1,
      syncSeq: 1,
    });

    await h.exec.flushWaitUntil();
    expect(h.hub.getByName).toHaveBeenCalledWith(userId);
    expect(h.hub.notifySyncHint).toHaveBeenCalledWith(1, 'note');

    // 4a. POST /v1/attachments/presign (authenticated)
    const audioBytes = new Uint8Array(100);
    audioBytes.set([0x1a, 0x45, 0xdf, 0xa3], 0);
    for (let index = 4; index < audioBytes.length; index += 1) {
      audioBytes[index] = index;
    }

    const presignRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie,
      },
      body: JSON.stringify({
        noteId,
        kind: 'audio',
        fileName: 'memo.webm',
        mimeType: 'audio/webm',
        sizeBytes: audioBytes.byteLength,
        durationSeconds: 18,
      }),
    });
    expect(presignRes.status).toBe(201);
    const presigned = PresignAttachmentResponseSchema.parse(await presignRes.json());
    expect(presigned.method).toBe('PUT');
    expect(presigned.uploadUrl).toContain(
      `/v1/attachments/${presigned.attachmentId}/upload?token=`,
    );

    // 4b. PUT /v1/attachments/:id/upload?token=... WITHOUT session cookie (HMAC authorized!)
    const badTokenUpload = await h.request(
      `/v1/attachments/${presigned.attachmentId}/upload?token=tampered.signature`,
      {
        method: 'PUT',
        headers: {
          'content-type': 'audio/webm',
          'content-length': String(audioBytes.byteLength),
        },
        body: audioBytes,
      },
    );
    expect(badTokenUpload.status).toBe(401);

    const uploadRes = await h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'audio/webm',
        'content-length': String(audioBytes.byteLength),
        origin: 'http://localhost:5173',
      },
      body: audioBytes,
    });
    expect(uploadRes.status).toBe(200);
    expect(uploadRes.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(h.r2.store.has(presigned.r2Key)).toBe(true);

    // 4c. POST /v1/attachments/:id/confirm (authenticated)
    const confirmRes = await h.request(`/v1/attachments/${presigned.attachmentId}/confirm`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie,
      },
      body: JSON.stringify({
        attachmentId: presigned.attachmentId,
        noteId,
        durationSeconds: 18,
      }),
    });
    expect(confirmRes.status).toBe(200);
    const confirmed = NoteAttachmentSchema.parse(await confirmRes.json());
    expect(confirmed.id).toBe(presigned.attachmentId);
    expect(confirmed.uploadStatus).toBe('uploaded');

    const creditsAfterConfirm = CreditSummarySchema.parse(
      await (await h.request('/v1/credits/summary', { headers: { cookie } })).json(),
    );
    expect(creditsAfterConfirm.storageBytesUsed).toBe(audioBytes.byteLength);

    // 4d. GET /v1/attachments/:id/content -> 200 full + 206 Range scrubbing
    const fullContentRes = await h.request(`/v1/attachments/${presigned.attachmentId}/content`, {
      method: 'GET',
      headers: { cookie },
    });
    expect(fullContentRes.status).toBe(200);
    expect(fullContentRes.headers.get('accept-ranges')).toBe('bytes');
    expect(fullContentRes.headers.get('x-request-id')).toBeTruthy();
    expect(fullContentRes.headers.get('x-content-type-options')).toBe('nosniff');
    const fullDownloaded = new Uint8Array(await fullContentRes.arrayBuffer());
    expect(fullDownloaded).toEqual(audioBytes);

    const rangeContentRes = await h.request(`/v1/attachments/${presigned.attachmentId}/content`, {
      method: 'GET',
      headers: {
        cookie,
        range: 'bytes=10-29',
      },
    });
    expect(rangeContentRes.status).toBe(206);
    expect(rangeContentRes.headers.get('content-range')).toBe('bytes 10-29/100');
    const partialDownloaded = new Uint8Array(await rangeContentRes.arrayBuffer());
    expect(partialDownloaded).toEqual(audioBytes.slice(10, 30));

    // 5. GET /v1/sync/pull?cursor=0 -> returns created note
    const pullRes = await h.request('/v1/sync/pull?cursor=0', {
      method: 'GET',
      headers: { cookie },
    });
    expect(pullRes.status).toBe(200);
    const pullBody = SyncPullResponseSchema.parse(await pullRes.json());
    expect(pullBody.changes).toHaveLength(1);
    expect(pullBody.changes[0]).toMatchObject({
      entityType: 'note',
      entityId: noteId,
      op: 'upsert',
    });
    expect(pullBody.changes[0]?.data?.title).toBe('Plan de Sprint 2');

    // 6. DELETE /v1/notes/:id -> soft-deletes note, purges R2 object, resets storageBytesUsed to 0
    const deleteRes = await h.request(`/v1/notes/${noteId}`, {
      method: 'DELETE',
      headers: { cookie },
    });
    expect(deleteRes.status).toBe(200);
    const deleteBody = (await deleteRes.json()) as { deleted: boolean; syncSeq: number };
    expect(deleteBody.deleted).toBe(true);
    expect(deleteBody.syncSeq).toBeGreaterThan(1);

    expect(h.r2.store.has(presigned.r2Key)).toBe(false);

    const getDeletedRes = await h.request(`/v1/notes/${noteId}`, {
      method: 'GET',
      headers: { cookie },
    });
    expect(getDeletedRes.status).toBe(404);

    const creditsAfterDelete = CreditSummarySchema.parse(
      await (await h.request('/v1/credits/summary', { headers: { cookie } })).json(),
    );
    expect(creditsAfterDelete.storageBytesUsed).toBe(0);
  });

  it('enforces cross-user isolation between User A and User B across notes, attachments, and sync', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = createHarness(openDbs);

    const userA = await signUpUser(h, {
      name: 'Alice Cedar',
      email: 'alice@cedar.local',
      password: 'AlicePassword123!',
    });
    const userB = await signUpUser(h, {
      name: 'Bob Example',
      email: 'bob@example.com',
      password: 'BobPassword123!',
    });

    // User A creates a note and uploads an attachment
    const createNoteRes = await h.request('/v1/notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: userA.cookie },
      body: JSON.stringify({
        title: 'Privada de Alice',
        body: 'Contenido exclusivo de Alice',
      }),
    });
    expect(createNoteRes.status).toBe(201);
    const noteA = NoteSchema.parse(await createNoteRes.json());

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const presignRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: userA.cookie },
      body: JSON.stringify({
        noteId: noteA.id,
        kind: 'image',
        fileName: 'private.png',
        mimeType: 'image/png',
        sizeBytes: pngBytes.byteLength,
      }),
    });
    expect(presignRes.status).toBe(201);
    const presignedA = PresignAttachmentResponseSchema.parse(await presignRes.json());

    const uploadRes = await h.request(presignedA.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'image/png',
        'content-length': String(pngBytes.byteLength),
      },
      body: pngBytes,
    });
    expect(uploadRes.status).toBe(200);

    const confirmRes = await h.request(`/v1/attachments/${presignedA.attachmentId}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: userA.cookie },
      body: JSON.stringify({
        attachmentId: presignedA.attachmentId,
        noteId: noteA.id,
      }),
    });
    expect(confirmRes.status).toBe(200);

    // User B cannot read, mutate, delete, or sync-overwrite User A's note or attachment
    expect(
      (await h.request(`/v1/notes/${noteA.id}`, { headers: { cookie: userB.cookie } })).status,
    ).toBe(404);
    expect(
      (
        await h.request(`/v1/notes/${noteA.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', cookie: userB.cookie },
          body: JSON.stringify({ title: 'Hijacked' }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await h.request(`/v1/notes/${noteA.id}`, {
          method: 'DELETE',
          headers: { cookie: userB.cookie },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await h.request(`/v1/attachments/${presignedA.attachmentId}/content`, {
          headers: { cookie: userB.cookie },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await h.request(`/v1/attachments/${presignedA.attachmentId}`, {
          method: 'DELETE',
          headers: { cookie: userB.cookie },
        })
      ).status,
    ).toBe(404);

    // Sync push overwrite attempt by User B is rejected with FORBIDDEN
    const hijackPushRes = await h.request('/v1/sync/push', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: userB.cookie },
      body: JSON.stringify({
        mutations: [
          {
            mutationId: 'mut-bob-hijack',
            entityType: 'note',
            entityId: noteA.id,
            op: 'upsert',
            payload: { title: 'Hijacked', body: 'Blocked' },
            clientUpdatedAt: '2026-12-06T12:15:00.000Z',
          },
        ],
      }),
    });
    expect(hijackPushRes.status).toBe(200);
    const hijackPushBody = SyncPushResponseSchema.parse(await hijackPushRes.json());
    expect(hijackPushBody.results[0]).toMatchObject({
      status: 'rejected',
      errorCode: 'FORBIDDEN',
    });

    // User B pull returns zero changes
    const bobPull = SyncPullResponseSchema.parse(
      await (
        await h.request('/v1/sync/pull?cursor=0', { headers: { cookie: userB.cookie } })
      ).json(),
    );
    expect(bobPull.changes).toHaveLength(0);
  });

  it('rejects unauthenticated requests to protected /v1/* endpoints with 401 UNAUTHORIZED', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = createHarness(openDbs);

    const protectedRequests: Array<{ path: string; method: string; body?: string }> = [
      { path: '/v1/credits/summary', method: 'GET' },
      { path: '/v1/credits/ledger', method: 'GET' },
      { path: '/v1/notes', method: 'GET' },
      { path: '/v1/sync/pull?cursor=0', method: 'GET' },
      {
        path: '/v1/attachments/presign',
        method: 'POST',
        body: JSON.stringify({
          noteId: 'note-1',
          kind: 'image',
          fileName: 'a.png',
          mimeType: 'image/png',
          sizeBytes: 12,
        }),
      },
      {
        path: '/v1/attachments/att-1/confirm',
        method: 'POST',
        body: JSON.stringify({ attachmentId: 'att-1', noteId: 'note-1' }),
      },
      { path: '/v1/attachments/att-1/content', method: 'GET' },
      { path: '/v1/attachments/att-1', method: 'DELETE' },
    ];

    for (const target of protectedRequests) {
      const res = await h.request(target.path, {
        method: target.method,
        headers: {
          ...(target.body ? { 'content-type': 'application/json' } : {}),
          'x-request-id': 'req-unauth-check',
        },
        body: target.body,
      });

      expect(res.status, `${target.method} ${target.path}`).toBe(401);
      const parsed = ApiErrorResponseSchema.parse(await res.json());
      expect(parsed.error.code).toBe('UNAUTHORIZED');
      expect(parsed.error.requestId).toBe('req-unauth-check');
      expect(res.headers.get('x-request-id')).toBe('req-unauth-check');
    }
  });

  it('returns strict ApiErrorResponseSchema JSON on 404 and 500 without leaking stack traces', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = createHarness(openDbs);

    const notFoundRes = await h.request('/unknown-route', {
      headers: { 'x-request-id': 'req-missing-404' },
    });
    expect(notFoundRes.status).toBe(404);
    const notFoundBody = ApiErrorResponseSchema.parse(await notFoundRes.json());
    expect(notFoundBody).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found',
        requestId: 'req-missing-404',
      },
    });
    expect(notFoundRes.headers.get('x-content-type-options')).toBe('nosniff');

    // Trigger an unhandled 500 error in a route by using an authenticated session
    // and then closing the underlying DB right before calling /v1/credits/summary
    const { cookie } = await signUpUser(h, {
      name: 'Crash Test',
      email: 'crash@cedar.local',
      password: 'CrashPassword123!',
    });

    // Replace DB binding with a stub that lets requireAuth succeed? Better: throw on a second DB call
    const realPrepare = h.db.prepare.bind(h.db);
    const throwingDb = {
      prepare(query: string) {
        if (query.includes('credit_balances') || query.includes('user_subscriptions')) {
          throw new Error('Synthetic D1 failure with SECRET_INTERNAL_TRACE');
        }
        return realPrepare(query);
      },
      batch: h.db.batch.bind(h.db),
      exec: h.db.exec.bind(h.db),
      dump: h.db.dump.bind(h.db),
      withSession: h.db.withSession.bind(h.db),
    } as unknown as D1Database;

    const crashRes = await h.app.fetch(
      new Request('http://localhost:8787/v1/credits/summary', {
        method: 'GET',
        headers: {
          cookie,
          'x-request-id': 'req-boom-500',
        },
      }),
      {
        ...h.env,
        APP_ENV: 'production',
        DB: throwingDb,
      },
      h.exec.ctx,
    );

    expect(crashRes.status).toBe(500);
    const rawCrashText = await crashRes.text();
    expect(rawCrashText).not.toContain('SECRET_INTERNAL_TRACE');
    expect(rawCrashText).not.toContain('at ');
    const crashBody = ApiErrorResponseSchema.parse(JSON.parse(rawCrashText));
    expect(crashBody).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        requestId: 'req-boom-500',
      },
    });
    expect(crashRes.headers.get('x-request-id')).toBe('req-boom-500');
    expect(crashRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(errorSpy).toHaveBeenCalled();
  });

  it('emits sanitized single-line JSON logs and never logs query tokens, headers, passwords, or note bodies', async () => {
    const capturedLogs: string[] = [];
    const recordLog = (...args: unknown[]) => {
      capturedLogs.push(args.map((arg) => String(arg)).join(' '));
    };

    vi.spyOn(console, 'info').mockImplementation(recordLog);
    vi.spyOn(console, 'warn').mockImplementation(recordLog);
    vi.spyOn(console, 'error').mockImplementation(recordLog);
    vi.spyOn(console, 'log').mockImplementation(recordLog);

    const h = createHarness(openDbs, {
      APP_ENV: 'staging',
      TURNSTILE_SECRET_KEY: TURNSTILE_DUMMY_ALWAYS_PASS_SECRET,
    });

    // 1. Sign up with a sensitive password and Turnstile token header
    const { userId, cookie } = await signUpUser(
      h,
      {
        name: 'Privacy Check',
        email: 'privacy@cedar.local',
        password: 'UltraSecretPassword!999',
      },
      { 'x-turnstile-token': 'turnstile-secret-token-value' },
    );

    // 2. Create a note with sensitive note body and Authorization header
    const createNoteRes = await h.request('/v1/notes?debug=ignore-me', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie,
        authorization: 'Bearer ultra-secret-bearer-token',
        'x-request-id': 'req-log-note-1',
      },
      body: JSON.stringify({
        title: 'Confidencial',
        body: 'SUPER_SENSITIVE_NOTE_BODY_DO_NOT_LOG',
      }),
    });
    expect(createNoteRes.status).toBe(201);

    // 3. Call presigned upload URL with ?token=secret in query string
    const uploadAttemptRes = await h.request(
      '/v1/attachments/att-log-1/upload?token=secret-hmac-token-value',
      {
        method: 'PUT',
        headers: {
          'content-type': 'audio/webm',
          'x-request-id': 'req-log-upload-1',
        },
        body: new Uint8Array([1, 2, 3, 4]),
      },
    );
    expect(uploadAttemptRes.status).toBe(401);

    // Inspect every emitted log line
    expect(capturedLogs.length).toBeGreaterThanOrEqual(3);

    const httpLogs: Array<{
      level: string;
      event: string;
      requestId: string | null;
      method: string;
      path: string;
      status: number;
      durationMs: number;
      userId: string | null;
    }> = [];

    for (const rawLine of capturedLogs) {
      expect(rawLine).not.toContain('\n');
      expect(rawLine).not.toContain('token=');
      expect(rawLine).not.toContain('secret-hmac-token-value');
      expect(rawLine).not.toContain('SUPER_SENSITIVE_NOTE_BODY_DO_NOT_LOG');
      expect(rawLine).not.toContain('UltraSecretPassword!999');
      expect(rawLine).not.toContain('ultra-secret-bearer-token');
      expect(rawLine).not.toContain('turnstile-secret-token-value');
      expect(rawLine).not.toContain('cedar.session_token');
      expect(rawLine).not.toContain('debug=ignore-me');

      const parsed = JSON.parse(rawLine) as Record<string, unknown>;
      if (parsed.event === 'http_request') {
        httpLogs.push(parsed as (typeof httpLogs)[number]);
      }
    }

    const noteLog = httpLogs.find((entry) => entry.requestId === 'req-log-note-1');
    expect(noteLog).toBeDefined();
    expect(noteLog).toMatchObject({
      level: 'info',
      event: 'http_request',
      requestId: 'req-log-note-1',
      method: 'POST',
      path: '/v1/notes',
      status: 201,
      userId,
    });
    expect(typeof noteLog?.durationMs).toBe('number');
    expect(noteLog?.durationMs).toBeGreaterThanOrEqual(0);

    const uploadLog = httpLogs.find((entry) => entry.requestId === 'req-log-upload-1');
    expect(uploadLog).toBeDefined();
    expect(uploadLog).toMatchObject({
      level: 'warn',
      event: 'http_request',
      requestId: 'req-log-upload-1',
      method: 'PUT',
      path: '/v1/attachments/att-log-1/upload',
      status: 401,
      userId: null,
    });
  });

  it('blocks cross-origin and text/plain simple-request CSRF on /v1/* mutations and untrusted WS Origin while allowing HMAC uploads', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = createHarness(openDbs, {
      WEB_URL: 'http://localhost:5173',
    });

    const { cookie } = await signUpUser(h, {
      name: 'Csrf Guard User',
      email: 'csrf@cedar.local',
      password: 'CsrfPassword123!',
    });

    // Create a baseline note cleanly with trusted Origin + application/json
    const createdNoteRes = await h.request('/v1/notes', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:5173',
        cookie,
      },
      body: JSON.stringify({ title: 'Safe Note', body: 'Initial content' }),
    });
    expect(createdNoteRes.status).toBe(201);
    const note = NoteSchema.parse(await createdNoteRes.json());

    // 1. text/plain simple-request CSRF on POST /v1/notes -> 403 FORBIDDEN
    const textPlainPost = await h.request('/v1/notes', {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        origin: 'http://localhost:5173',
        cookie,
      },
      body: JSON.stringify({ title: 'CSRF', body: 'Forged' }),
    });
    expect(textPlainPost.status).toBe(403);
    expect(ApiErrorResponseSchema.parse(await textPlainPost.json()).error.code).toBe('FORBIDDEN');

    // 2. text/plain simple-request CSRF on POST /v1/sync/push -> 403 FORBIDDEN
    const textPlainSync = await h.request('/v1/sync/push', {
      method: 'POST',
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        cookie,
      },
      body: JSON.stringify({ mutations: [] }),
    });
    expect(textPlainSync.status).toBe(403);
    expect(ApiErrorResponseSchema.parse(await textPlainSync.json()).error.code).toBe('FORBIDDEN');

    // 3. text/plain CSRF on PATCH /v1/notes/:id -> 403 FORBIDDEN
    const textPlainPatch = await h.request(`/v1/notes/${note.id}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'text/plain',
        cookie,
      },
      body: JSON.stringify({ title: 'Tampered' }),
    });
    expect(textPlainPatch.status).toBe(403);

    // 4. Untrusted Origin on POST /v1/notes (even with application/json) -> 403 FORBIDDEN
    const crossOriginPost = await h.request('/v1/notes', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://sibling.evil.example',
        cookie,
      },
      body: JSON.stringify({ title: 'Evil', body: 'Cross-origin' }),
    });
    expect(crossOriginPost.status).toBe(403);
    expect(ApiErrorResponseSchema.parse(await crossOriginPost.json()).error.code).toBe('FORBIDDEN');

    // 5. Untrusted Origin on DELETE /v1/notes/:id -> 403 FORBIDDEN
    const crossOriginDelete = await h.request(`/v1/notes/${note.id}`, {
      method: 'DELETE',
      headers: {
        origin: 'https://evil.example',
        cookie,
      },
    });
    expect(crossOriginDelete.status).toBe(403);
    expect(ApiErrorResponseSchema.parse(await crossOriginDelete.json()).error.code).toBe(
      'FORBIDDEN',
    );

    // 6. Untrusted Origin on GET /v1/sync/ws -> 403 FORBIDDEN; trusted Origin -> 200 (forwarded)
    const evilWs = await h.request('/v1/sync/ws', {
      method: 'GET',
      headers: {
        upgrade: 'websocket',
        origin: 'https://evil.example',
        cookie,
      },
    });
    expect(evilWs.status).toBe(403);
    expect(h.hub.fetch).not.toHaveBeenCalled();

    const okWs = await h.request('/v1/sync/ws', {
      method: 'GET',
      headers: {
        upgrade: 'websocket',
        origin: 'http://localhost:5173',
        cookie,
      },
    });
    expect(okWs.status).toBe(200);
    expect(h.hub.fetch).toHaveBeenCalledTimes(1);

    // 7. HMAC PUT /v1/attachments/:id/upload remains exempted from session + JSON CSRF middleware
    const audioPayload = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02]);
    const presignRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:5173',
        cookie,
      },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'audio',
        fileName: 'clip.webm',
        mimeType: 'audio/webm',
        sizeBytes: audioPayload.byteLength,
      }),
    });
    expect(presignRes.status).toBe(201);
    const presigned = PresignAttachmentResponseSchema.parse(await presignRes.json());

    const hmacUpload = await h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'audio/webm',
        'content-length': String(audioPayload.byteLength),
      },
      body: audioPayload,
    });
    expect(hmacUpload.status).toBe(200);
  });
});
