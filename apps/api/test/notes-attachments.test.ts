import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ATTACHMENT_LIMITS,
  type ApiErrorResponse,
  type Note,
  type NoteAttachment,
  NoteAttachmentSchema,
  NoteSchema,
  type PresignAttachmentResponse,
  PresignAttachmentResponseSchema,
} from '@cedar/domain';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppContextEnv, AppEnv } from '../src/env';
import {
  createAttachmentsRoutes,
  signUploadToken,
  verifyUploadToken,
} from '../src/modules/attachments';
import {
  cleanupExpiredPendingAttachments,
  matchesAttachmentMagicBytes,
} from '../src/modules/attachments/service';
import { NotesError, createNotesRoutes, createNotesService } from '../src/modules/notes';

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
  putStreamCalls: number;
  putCalls: number;
  deleteCalls: string[];
  setBeforePutHook: (hook: ((key: string) => Promise<void>) | null) => void;
} {
  const store = new Map<string, StoredR2Entry>();
  const tracker = {
    putStreamCalls: 0,
    putCalls: 0,
    deleteCalls: [] as string[],
    beforePutHook: null as ((key: string) => Promise<void>) | null,
  };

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
    ): Promise<R2Object | null> {
      tracker.putCalls += 1;
      if (value instanceof ReadableStream) {
        tracker.putStreamCalls += 1;
      }
      if (tracker.beforePutHook) {
        await tracker.beforePutHook(key);
      }
      const data = await readValueToBytes(value);
      const onlyIf = options?.onlyIf;
      if (
        onlyIf &&
        !(onlyIf instanceof Headers) &&
        onlyIf.etagDoesNotMatch === '*' &&
        store.has(key)
      ) {
        return null;
      }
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
        tracker.deleteCalls.push(key);
        store.delete(key);
      }
    },

    async list(): Promise<R2Objects> {
      const objects = Array.from(store.values()).map((entry) => makeR2Object(entry));
      return {
        objects,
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

  return {
    bucket,
    store,
    get putStreamCalls() {
      return tracker.putStreamCalls;
    },
    get putCalls() {
      return tracker.putCalls;
    },
    get deleteCalls() {
      return tracker.deleteCalls;
    },
    setBeforePutHook(hook: ((key: string) => Promise<void>) | null) {
      tracker.beforePutHook = hook;
    },
  };
}

interface TestHarness {
  d1: TestD1Database;
  r2: ReturnType<typeof createMockR2Bucket>;
  env: AppEnv;
  app: Hono<AppContextEnv>;
  setNow: (date: Date) => void;
  advanceMs: (ms: number) => void;
  request: (path: string, init?: RequestInit & { userId?: string }) => Promise<Response>;
}

const TEST_SIGNING_SECRET = 'test-cedar-hmac-signing-key-2026-unit-only';

async function seedUser(d1: TestD1Database, id: string, email: string): Promise<void> {
  const nowMs = Date.now();
  await d1
    .prepare(
      `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, `User ${id}`, email, true, nowMs, nowMs)
    .run();
}

function createHarness(openDbs: TestD1Database[]): TestHarness {
  const d1 = createTestD1();
  openDbs.push(d1);
  const r2 = createMockR2Bucket();

  let currentNow = new Date('2026-12-06T12:00:00.000Z');
  const getNow = () => new Date(currentNow.getTime());

  const app = new Hono<AppContextEnv>();
  app.use('*', async (c, next) => {
    c.set('requestId', 'req-test-1');
    const authUser = c.req.header('x-test-user-id');
    if (authUser) {
      c.set('userId', authUser);
    }
    await next();
  });

  app.route('/v1/notes', createNotesRoutes({ now: getNow }));
  app.route('/v1/attachments', createAttachmentsRoutes({ now: getNow, presignTtlSeconds: 300 }));

  const env = {
    DB: d1,
    MEDIA_BUCKET: r2.bucket,
    API_URL: 'https://api.cedar.local',
    WEB_URL: 'https://app.cedar.local',
    TOKEN_ENCRYPTION_KEY: TEST_SIGNING_SECRET,
  } as unknown as AppEnv;

  return {
    d1,
    r2,
    env,
    app,
    setNow(date: Date) {
      currentNow = new Date(date.getTime());
    },
    advanceMs(ms: number) {
      currentNow = new Date(currentNow.getTime() + ms);
    },
    async request(path: string, init?: RequestInit & { userId?: string }): Promise<Response> {
      const headers = new Headers(init?.headers);
      if (init?.userId) {
        headers.set('x-test-user-id', init.userId);
      }
      const url =
        path.startsWith('http://') || path.startsWith('https://')
          ? path
          : `https://api.cedar.local${path}`;
      const req = new Request(url, {
        ...init,
        headers,
      });
      return app.fetch(req, env);
    },
  };
}

describe('Notes CRUD, cross-user isolation, FTS5 sync, and R2 cascade purge', () => {
  const openDbs: TestD1Database[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('supports full Notes CRUD, cursor pagination, tags, version/sync_seq bumps, and FTS5 updates', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    // Unauthenticated request rejected with 401
    const unauthRes = await h.request('/v1/notes', { method: 'GET' });
    expect(unauthRes.status).toBe(401);
    const unauthBody = (await unauthRes.json()) as ApiErrorResponse;
    expect(unauthBody.error.code).toBe('UNAUTHORIZED');

    // Create note 1 (pinned, with tags)
    const createRes1 = await h.request('/v1/notes', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Reunión médica',
        body: 'Llevar estudios clínicos al consultorio',
        pinned: true,
        tagSlugs: ['Salud', 'Urgente'],
      }),
    });
    expect(createRes1.status).toBe(201);
    const note1 = NoteSchema.parse(await createRes1.json());
    expect(note1.version).toBe(1);
    expect(note1.syncSeq).toBe(1);
    expect(note1.pinned).toBe(true);
    expect(note1.tagSlugs).toEqual(['salud', 'urgente']);

    // Verify FTS5 indexed note 1 with diacritic folding
    const ftsBefore = await h.d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('medica', 'user-a')
      .all<{ entity_id: string }>();
    expect(ftsBefore.results).toEqual([{ entity_id: note1.id }]);

    // Create note 2 (regular) and note 3 (archived)
    h.advanceMs(1000);
    const createRes2 = await h.request('/v1/notes', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Lista de compras',
        body: 'Café, pan integral y aguacate',
      }),
    });
    expect(createRes2.status).toBe(201);
    const note2 = NoteSchema.parse(await createRes2.json());
    expect(note2.syncSeq).toBe(2);

    h.advanceMs(1000);
    const createRes3 = await h.request('/v1/notes', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Nota archivada',
        body: 'Referencia antigua',
      }),
    });
    const note3 = NoteSchema.parse(await createRes3.json());
    expect(note3.syncSeq).toBe(3);

    // Archive note 3 via PATCH
    h.advanceMs(1000);
    const archiveRes = await h.request(`/v1/notes/${note3.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archived: true }),
    });
    expect(archiveRes.status).toBe(200);
    const archivedNote3 = NoteSchema.parse(await archiveRes.json());
    expect(archivedNote3.archived).toBe(true);
    expect(archivedNote3.version).toBe(2);
    expect(archivedNote3.syncSeq).toBe(4);

    // List active notes with limit=1 and paginate via cursor
    const page1Res = await h.request('/v1/notes?limit=1', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      notes: Note[];
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(page1.notes).toHaveLength(1);
    expect(page1.notes[0]?.id).toBe(note1.id); // pinned comes first
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await h.request(
      `/v1/notes?limit=1&cursor=${encodeURIComponent(page1.nextCursor ?? '')}`,
      { method: 'GET', userId: 'user-a' },
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      notes: Note[];
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(page2.notes).toHaveLength(1);
    expect(page2.notes[0]?.id).toBe(note2.id);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();

    // includeArchived=true includes archived note 3
    const withArchivedRes = await h.request('/v1/notes?includeArchived=true', {
      method: 'GET',
      userId: 'user-a',
    });
    expect(withArchivedRes.status).toBe(200);
    const withArchived = (await withArchivedRes.json()) as { notes: Note[] };
    expect(withArchived.notes.map((n) => n.id)).toEqual([note1.id, note3.id, note2.id]);

    // PATCH note 1 updates title/body, bumps version + sync_seq, and updates FTS5
    h.advanceMs(1000);
    const patchRes = await h.request(`/v1/notes/${note1.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Consulta oftalmológica',
        body: 'Renovar lentes progresivos',
        expectedVersion: 1,
      }),
    });
    expect(patchRes.status).toBe(200);
    const updatedNote1 = NoteSchema.parse(await patchRes.json());
    expect(updatedNote1.version).toBe(2);
    expect(updatedNote1.syncSeq).toBe(5);
    expect(updatedNote1.title).toBe('Consulta oftalmológica');

    // Stale expectedVersion returns 409 CONFLICT
    const conflictRes = await h.request(`/v1/notes/${note1.id}`, {
      method: 'PATCH',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: 'Stale write', expectedVersion: 1 }),
    });
    expect(conflictRes.status).toBe(409);
    const conflictBody = (await conflictRes.json()) as ApiErrorResponse;
    expect(conflictBody.error.code).toBe('CONFLICT');

    // Verify FTS5 reflects updated text and removed old text
    const ftsOld = await h.d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('medica', 'user-a')
      .all<{ entity_id: string }>();
    expect(ftsOld.results).toHaveLength(0);

    const ftsNew = await h.d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('oftalmologica', 'user-a')
      .all<{ entity_id: string }>();
    expect(ftsNew.results).toEqual([{ entity_id: note1.id }]);

    // Verify user_sync_cursors matches latest syncSeq
    const cursorRow = await h.d1
      .prepare('SELECT current_seq FROM user_sync_cursors WHERE user_id = ?')
      .bind('user-a')
      .first<{ current_seq: number }>();
    expect(cursorRow?.current_seq).toBe(5);
  });

  it('enforces strict cross-user 404 isolation across all notes and attachments routes', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');
    await seedUser(h.d1, 'user-b', 'bob@cedar.local');

    // User A creates note + uploads attachment
    const createRes = await h.request('/v1/notes', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Privada', body: 'Secreto de usuario A' }),
    });
    const noteA = NoteSchema.parse(await createRes.json());

    const presignRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: noteA.id,
        kind: 'image',
        fileName: 'receipt.png',
        mimeType: 'image/png',
        sizeBytes: 128,
      }),
    });
    expect(presignRes.status).toBe(201);
    const presigned = PresignAttachmentResponseSchema.parse(await presignRes.json());

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const uploadRes = await h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'image/png',
        'content-length': String(pngBytes.byteLength),
      },
      body: pngBytes,
    });
    expect(uploadRes.status).toBe(200);

    // User B cannot list, get, update, or delete User A's note
    const listB = (await (
      await h.request('/v1/notes', { method: 'GET', userId: 'user-b' })
    ).json()) as {
      notes: Note[];
    };
    expect(listB.notes).toHaveLength(0);

    expect(
      (await h.request(`/v1/notes/${noteA.id}`, { method: 'GET', userId: 'user-b' })).status,
    ).toBe(404);
    expect(
      (
        await h.request(`/v1/notes/${noteA.id}`, {
          method: 'PATCH',
          userId: 'user-b',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Hijack' }),
        })
      ).status,
    ).toBe(404);
    expect(
      (await h.request(`/v1/notes/${noteA.id}`, { method: 'DELETE', userId: 'user-b' })).status,
    ).toBe(404);

    // User B cannot presign against User A's note, confirm, stream, or delete User A's attachment
    expect(
      (
        await h.request('/v1/attachments/presign', {
          method: 'POST',
          userId: 'user-b',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            noteId: noteA.id,
            kind: 'image',
            fileName: 'sneak.png',
            mimeType: 'image/png',
            sizeBytes: 64,
          }),
        })
      ).status,
    ).toBe(404);

    expect(
      (
        await h.request(`/v1/attachments/${presigned.attachmentId}/confirm`, {
          method: 'POST',
          userId: 'user-b',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            attachmentId: presigned.attachmentId,
            noteId: noteA.id,
          }),
        })
      ).status,
    ).toBe(404);

    expect(
      (
        await h.request(`/v1/attachments/${presigned.attachmentId}/content`, {
          method: 'GET',
          userId: 'user-b',
        })
      ).status,
    ).toBe(404);

    expect(
      (
        await h.request(`/v1/attachments/${presigned.attachmentId}`, {
          method: 'DELETE',
          userId: 'user-b',
        })
      ).status,
    ).toBe(404);

    // User A's data remains untouched
    const getA = await h.request(`/v1/notes/${noteA.id}`, { method: 'GET', userId: 'user-a' });
    expect(getA.status).toBe(200);
    const fetchedA = NoteSchema.parse(await getA.json());
    expect(fetchedA.title).toBe('Privada');
    expect(fetchedA.attachments).toHaveLength(1);
    expect(h.r2.store.has(presigned.r2Key)).toBe(true);
  });

  it('soft-deletes notes, cascades R2 object purge, clears FTS5, and floors storage_bytes_used at 0', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Nota con adjunto', body: 'Contenido borrable' }),
        })
      ).json(),
    );

    const payload = new Uint8Array(2048);
    payload.fill(42);
    payload.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a], 0); // %PDF-1.4\n

    const presigned = PresignAttachmentResponseSchema.parse(
      await (
        await h.request('/v1/attachments/presign', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            noteId: note.id,
            kind: 'pdf',
            fileName: 'invoice.pdf',
            mimeType: 'application/pdf',
            sizeBytes: payload.byteLength,
          }),
        })
      ).json(),
    );

    await h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'application/pdf',
        'content-length': String(payload.byteLength),
      },
      body: payload,
    });

    await h.request(`/v1/attachments/${presigned.attachmentId}/confirm`, {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        attachmentId: presigned.attachmentId,
        noteId: note.id,
        pageCount: 2,
      }),
    });

    expect(h.r2.store.has(presigned.r2Key)).toBe(true);

    // Artificially lower storage_bytes_used below attachment size to verify floor-at-0 guard
    await h.d1
      .prepare('UPDATE credit_balances SET storage_bytes_used = 500 WHERE user_id = ?')
      .bind('user-a')
      .run();

    const deleteRes = await h.request(`/v1/notes/${note.id}`, {
      method: 'DELETE',
      userId: 'user-a',
    });
    expect(deleteRes.status).toBe(200);
    const deleteBody = (await deleteRes.json()) as { deleted: boolean; syncSeq: number };
    expect(deleteBody.deleted).toBe(true);
    expect(deleteBody.syncSeq).toBeGreaterThan(note.syncSeq);

    // R2 object was purged
    expect(h.r2.store.has(presigned.r2Key)).toBe(false);

    // Note returns 404 via GET, tombstone remains in DB, and FTS5 entry is removed
    expect(
      (await h.request(`/v1/notes/${note.id}`, { method: 'GET', userId: 'user-a' })).status,
    ).toBe(404);

    const tombstone = await h.d1
      .prepare('SELECT deleted_at, sync_seq FROM notes WHERE id = ?')
      .bind(note.id)
      .first<{ deleted_at: string | null; sync_seq: number }>();
    expect(tombstone?.deleted_at).toBeTruthy();
    expect(tombstone?.sync_seq).toBe(deleteBody.syncSeq);

    const ftsAfter = await h.d1
      .prepare('SELECT entity_id FROM search_fts WHERE search_fts MATCH ? AND user_id = ?')
      .bind('borrable', 'user-a')
      .all<{ entity_id: string }>();
    expect(ftsAfter.results).toHaveLength(0);

    // storage_bytes_used clamped cleanly at 0 (never negative!)
    const balance = await h.d1
      .prepare('SELECT storage_bytes_used FROM credit_balances WHERE user_id = ?')
      .bind('user-a')
      .first<{ storage_bytes_used: number }>();
    expect(balance?.storage_bytes_used).toBe(0);
  });
});

describe('Attachments HMAC presign, streaming upload, confirm, Range streaming, and limits', () => {
  const openDbs: TestD1Database[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('executes presign -> HMAC stream upload (no cookie) -> idempotent confirm -> Range audio scrubbing -> delete', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: 'Nota de voz',
            body: '',
            captureType: 'voice',
          }),
        })
      ).json(),
    );

    // Deterministic WebM audio bytes: EBML header at 0..3, then 4, 5, ..., 99
    const audioBytes = new Uint8Array(100);
    for (let i = 0; i < audioBytes.length; i += 1) {
      audioBytes[i] = i;
    }
    audioBytes.set([0x1a, 0x45, 0xdf, 0xa3], 0);

    // Presign with malicious path traversal filename -> r2Key must contain ZERO user path segments!
    const presignRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'audio',
        fileName: '../../../etc/evil\\voice.webm',
        mimeType: 'audio/webm;codecs=opus',
        sizeBytes: audioBytes.byteLength,
        durationSeconds: 45,
      }),
    });
    expect(presignRes.status).toBe(201);
    const presigned: PresignAttachmentResponse = PresignAttachmentResponseSchema.parse(
      await presignRes.json(),
    );
    expect(presigned.method).toBe('PUT');
    expect(presigned.headers['Content-Type']).toBe('audio/webm;codecs=opus');
    expect(presigned.r2Key).toBe(`users/user-a/notes/${note.id}/${presigned.attachmentId}.webm`);
    expect(presigned.r2Key.includes('..')).toBe(false);
    expect(
      presigned.uploadUrl.startsWith(
        `https://api.cedar.local/v1/attachments/${presigned.attachmentId}/upload?token=`,
      ),
    ).toBe(true);

    // Direct PUT upload using ONLY the HMAC token (no x-test-user-id / session cookie!)
    const uploadRes = await h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'audio/webm;codecs=opus',
        'content-length': String(audioBytes.byteLength),
      },
      body: audioBytes,
    });
    expect(uploadRes.status).toBe(200);
    expect(h.r2.putStreamCalls).toBe(1); // Streamed ReadableStream directly into R2!

    // Confirm attachment (updates metadata, bumps note sync_seq, returns NoteAttachment)
    const confirmRes1 = await h.request(`/v1/attachments/${presigned.attachmentId}/confirm`, {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        attachmentId: presigned.attachmentId,
        noteId: note.id,
        durationSeconds: 48,
      }),
    });
    expect(confirmRes1.status).toBe(200);
    const confirmed1: NoteAttachment = NoteAttachmentSchema.parse(await confirmRes1.json());
    expect(confirmed1.uploadStatus).toBe('uploaded');
    expect(confirmed1.sizeBytes).toBe(100);
    expect(confirmed1.durationSeconds).toBe(48);
    expect(confirmed1.fileName).toBe('voice.webm');

    // Confirm a SECOND time -> idempotent storage accounting (must stay 100, NOT 200!)
    const confirmRes2 = await h.request(`/v1/attachments/${presigned.attachmentId}/confirm`, {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        attachmentId: presigned.attachmentId,
        noteId: note.id,
        durationSeconds: 48,
      }),
    });
    expect(confirmRes2.status).toBe(200);

    const balanceAfterConfirm = await h.d1
      .prepare('SELECT storage_bytes_used FROM credit_balances WHERE user_id = ?')
      .bind('user-a')
      .first<{ storage_bytes_used: number }>();
    expect(balanceAfterConfirm?.storage_bytes_used).toBe(100);

    // Note's sync_seq was bumped and GET /v1/notes/:id includes the attachment
    const fetchedNote = NoteSchema.parse(
      await (await h.request(`/v1/notes/${note.id}`, { method: 'GET', userId: 'user-a' })).json(),
    );
    expect(fetchedNote.syncSeq).toBeGreaterThan(note.syncSeq);
    expect(fetchedNote.attachments).toHaveLength(1);
    expect(fetchedNote.attachments?.[0]?.id).toBe(presigned.attachmentId);

    // GET /content full download (200 OK)
    const fullRes = await h.request(`/v1/attachments/${presigned.attachmentId}/content`, {
      method: 'GET',
      userId: 'user-a',
    });
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get('content-type')).toBe('audio/webm;codecs=opus');
    expect(fullRes.headers.get('accept-ranges')).toBe('bytes');
    expect(fullRes.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(fullRes.headers.get('content-disposition')).toBe('inline');
    expect(fullRes.headers.get('content-length')).toBe('100');
    const fullBody = new Uint8Array(await fullRes.arrayBuffer());
    expect(Array.from(fullBody)).toEqual(Array.from(audioBytes));

    // GET /content HTTP Range scrubbing: bytes=10-19 (206 Partial Content)
    const rangeRes = await h.request(`/v1/attachments/${presigned.attachmentId}/content`, {
      method: 'GET',
      userId: 'user-a',
      headers: { range: 'bytes=10-19' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe('bytes 10-19/100');
    expect(rangeRes.headers.get('content-length')).toBe('10');
    expect(rangeRes.headers.get('accept-ranges')).toBe('bytes');
    const rangeSlice = new Uint8Array(await rangeRes.arrayBuffer());
    expect(Array.from(rangeSlice)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);

    // Open-ended range bytes=95-
    const tailRangeRes = await h.request(`/v1/attachments/${presigned.attachmentId}/content`, {
      method: 'GET',
      userId: 'user-a',
      headers: { range: 'bytes=95-' },
    });
    expect(tailRangeRes.status).toBe(206);
    expect(tailRangeRes.headers.get('content-range')).toBe('bytes 95-99/100');
    expect(Array.from(new Uint8Array(await tailRangeRes.arrayBuffer()))).toEqual([
      95, 96, 97, 98, 99,
    ]);

    // Suffix range bytes=-4
    const suffixRes = await h.request(`/v1/attachments/${presigned.attachmentId}/content`, {
      method: 'GET',
      userId: 'user-a',
      headers: { range: 'bytes=-4' },
    });
    expect(suffixRes.status).toBe(206);
    expect(suffixRes.headers.get('content-range')).toBe('bytes 96-99/100');
    expect(Array.from(new Uint8Array(await suffixRes.arrayBuffer()))).toEqual([96, 97, 98, 99]);

    // Unsatisfiable range returns 416
    const badRangeRes = await h.request(`/v1/attachments/${presigned.attachmentId}/content`, {
      method: 'GET',
      userId: 'user-a',
      headers: { range: 'bytes=500-600' },
    });
    expect(badRangeRes.status).toBe(416);
    expect(badRangeRes.headers.get('content-range')).toBe('bytes */100');

    // DELETE attachment -> purges R2, deletes DB row, decrements storage, bumps note sync_seq
    const delRes = await h.request(`/v1/attachments/${presigned.attachmentId}`, {
      method: 'DELETE',
      userId: 'user-a',
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { deleted: boolean; syncSeq: number };
    expect(delBody.deleted).toBe(true);
    expect(delBody.syncSeq).toBeGreaterThan(fetchedNote.syncSeq);

    expect(h.r2.store.has(presigned.r2Key)).toBe(false);
    const dbRow = await h.d1
      .prepare('SELECT id FROM note_attachments WHERE id = ?')
      .bind(presigned.attachmentId)
      .first();
    expect(dbRow).toBeNull();

    const balanceAfterDel = await h.d1
      .prepare('SELECT storage_bytes_used FROM credit_balances WHERE user_id = ?')
      .bind('user-a')
      .first<{ storage_bytes_used: number }>();
    expect(balanceAfterDel?.storage_bytes_used).toBe(0);
  });

  it('rejects 4th image (ATTACHMENT_LIMIT_EXCEEDED), >300s audio, and >10MB PDF', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Límites', body: 'Prueba de límites' }),
        })
      ).json(),
    );

    // Presign 3 allowed images
    for (let i = 1; i <= ATTACHMENT_LIMITS.MAX_IMAGES_PER_NOTE; i += 1) {
      const res = await h.request('/v1/attachments/presign', {
        method: 'POST',
        userId: 'user-a',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          noteId: note.id,
          kind: 'image',
          fileName: `photo-${i}.jpg`,
          mimeType: 'image/jpeg',
          sizeBytes: 1024,
        }),
      });
      expect(res.status).toBe(201);
    }

    // 4th image must be rejected with 400 ATTACHMENT_LIMIT_EXCEEDED
    const fourthRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'image',
        fileName: 'photo-4.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 1024,
      }),
    });
    expect(fourthRes.status).toBe(400);
    const fourthErr = (await fourthRes.json()) as ApiErrorResponse;
    expect(fourthErr.error.code).toBe('ATTACHMENT_LIMIT_EXCEEDED');

    // Audio > 300s rejected
    const longAudioRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'audio',
        fileName: 'too-long.webm',
        mimeType: 'audio/webm',
        sizeBytes: 100_000,
        durationSeconds: 301,
      }),
    });
    expect(longAudioRes.status).toBe(400);
    const longAudioErr = (await longAudioRes.json()) as ApiErrorResponse;
    expect(longAudioErr.error.code).toBe('VALIDATION_ERROR');

    // PDF > 10MB rejected
    const bigPdfRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'pdf',
        fileName: 'huge.pdf',
        mimeType: 'application/pdf',
        sizeBytes: ATTACHMENT_LIMITS.MAX_PDF_BYTES + 1,
      }),
    });
    expect(bigPdfRes.status).toBe(400);
    const bigPdfErr = (await bigPdfRes.json()) as ApiErrorResponse;
    expect(bigPdfErr.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects tampered/expired HMAC tokens and oversized Content-Length on PUT upload', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Seguridad', body: 'HMAC tests' }),
        })
      ).json(),
    );

    const presigned = PresignAttachmentResponseSchema.parse(
      await (
        await h.request('/v1/attachments/presign', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            noteId: note.id,
            kind: 'image',
            fileName: 'pic.webp',
            mimeType: 'image/webp',
            sizeBytes: 32,
          }),
        })
      ).json(),
    );

    const parsedUrl = new URL(presigned.uploadUrl);
    const validToken = parsedUrl.searchParams.get('token') ?? '';
    expect(validToken.length).toBeGreaterThan(20);

    // 1. Tampered signature rejected with 401
    const lastChar = validToken.slice(-1);
    const flippedLast = lastChar === 'A' ? 'B' : 'A';
    const tamperedToken = `${validToken.slice(0, -1)}${flippedLast}`;
    const tamperedRes = await h.request(
      `/v1/attachments/${presigned.attachmentId}/upload?token=${encodeURIComponent(tamperedToken)}`,
      {
        method: 'PUT',
        headers: { 'content-type': 'image/webp', 'content-length': '4' },
        body: new Uint8Array([1, 2, 3, 4]),
      },
    );
    expect(tamperedRes.status).toBe(401);
    expect(((await tamperedRes.json()) as ApiErrorResponse).error.code).toBe('UNAUTHORIZED');

    // 2. Token bound to wrong attachmentId path rejected with 401
    const wrongIdRes = await h.request(
      `/v1/attachments/other-attachment-id/upload?token=${encodeURIComponent(validToken)}`,
      {
        method: 'PUT',
        headers: { 'content-type': 'image/webp', 'content-length': '4' },
        body: new Uint8Array([1, 2, 3, 4]),
      },
    );
    expect(wrongIdRes.status).toBe(401);

    // 3. Oversized Content-Length (> presigned sizeBytes = 32) rejected before storing in R2
    const oversizedBytes = new Uint8Array(64);
    const oversizedRes = await h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'image/webp',
        'content-length': String(oversizedBytes.byteLength),
      },
      body: oversizedBytes,
    });
    expect(oversizedRes.status).toBe(413);
    expect(h.r2.store.has(presigned.r2Key)).toBe(false);

    // 4. Expired token (advance beyond 300s TTL) rejected with 401
    h.advanceMs(301 * 1000);
    const expiredRes = await h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'image/webp', 'content-length': '4' },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(expiredRes.status).toBe(401);
    expect(((await expiredRes.json()) as ApiErrorResponse).error.code).toBe('UNAUTHORIZED');

    // Direct unit test of signUploadToken / verifyUploadToken
    const directToken = await signUploadToken(
      {
        attachmentId: 'att-1',
        userId: 'user-a',
        r2Key: 'users/user-a/notes/n-1/att-1.png',
        sizeBytes: 512,
        mimeType: 'image/png',
        expiresAt: '2026-12-06T12:15:00.000Z',
      },
      TEST_SIGNING_SECRET,
    );
    const validCheck = await verifyUploadToken(
      directToken,
      { attachmentId: 'att-1', userId: 'user-a' },
      TEST_SIGNING_SECRET,
      new Date('2026-12-06T12:00:00.000Z'),
    );
    expect(validCheck.valid).toBe(true);

    const wrongSecretCheck = await verifyUploadToken(
      directToken,
      { attachmentId: 'att-1' },
      'wrong-secret',
      new Date('2026-12-06T12:00:00.000Z'),
    );
    expect(wrongSecretCheck).toEqual({ valid: false, reason: 'invalid_signature' });
  });

  it('enforces 150 MB beta_free R2 storage quota (402 STORAGE_QUOTA_EXCEEDED) and respects direct R2 confirm idempotency', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-free', 'free@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-free',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Cuota', body: 'Prueba de cuota R2' }),
        })
      ).json(),
    );

    const limitBytes = 150 * 1024 * 1024;

    // Seed credit_balances at 149 MB used (only 1 MB remaining on beta_free 150 MB quota)
    await h.d1
      .prepare(
        `INSERT INTO credit_balances (
           user_id, period_ym, monthly_allowance, monthly_used,
           topup_balance, storage_bytes_used, updated_at
         ) VALUES (?, ?, 100, 0, 0, ?, ?)`,
      )
      .bind('user-free', '2026-12', limitBytes - 1024 * 1024, '2026-12-06T12:00:00.000Z')
      .run();

    // Requesting a 2 MB PDF exceeds 150 MB -> 402 STORAGE_QUOTA_EXCEEDED
    const overQuotaRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-free',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'pdf',
        fileName: 'report.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 2 * 1024 * 1024,
      }),
    });
    expect(overQuotaRes.status).toBe(402);
    const overQuotaErr = (await overQuotaRes.json()) as ApiErrorResponse;
    expect(overQuotaErr.error.code).toBe('STORAGE_QUOTA_EXCEEDED');

    // Requesting a 512 KB PDF fits within the remaining 1 MB -> succeeds
    const fitsSize = 512 * 1024;
    const fitsRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-free',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'pdf',
        fileName: 'small.pdf',
        mimeType: 'application/pdf',
        sizeBytes: fitsSize,
      }),
    });
    expect(fitsRes.status).toBe(201);
    const fitsPresigned = PresignAttachmentResponseSchema.parse(await fitsRes.json());

    // Simulate direct R2 placement (bypassing PUT /upload) and verify confirm transitions pending -> uploaded idempotently
    await h.r2.bucket.put(fitsPresigned.r2Key, new Uint8Array(fitsSize), {
      httpMetadata: { contentType: 'application/pdf' },
    });

    const confirm1 = await h.request(`/v1/attachments/${fitsPresigned.attachmentId}/confirm`, {
      method: 'POST',
      userId: 'user-free',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        attachmentId: fitsPresigned.attachmentId,
        noteId: note.id,
        pageCount: 3,
      }),
    });
    expect(confirm1.status).toBe(200);

    const confirm2 = await h.request(`/v1/attachments/${fitsPresigned.attachmentId}/confirm`, {
      method: 'POST',
      userId: 'user-free',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        attachmentId: fitsPresigned.attachmentId,
        noteId: note.id,
        pageCount: 3,
      }),
    });
    expect(confirm2.status).toBe(200);

    const expectedAfter = limitBytes - 1024 * 1024 + fitsSize;
    const balanceRow = await h.d1
      .prepare('SELECT storage_bytes_used FROM credit_balances WHERE user_id = ?')
      .bind('user-free')
      .first<{ storage_bytes_used: number }>();
    expect(balanceRow?.storage_bytes_used).toBe(expectedAfter);

    // Pro subscription lifts quota to 5120 MB
    await h.d1
      .prepare(
        `INSERT INTO user_subscriptions (
           user_id, plan_code, status, current_period_start, current_period_end,
           created_at, updated_at
         ) VALUES (?, 'pro', 'active', ?, ?, ?, ?)`,
      )
      .bind(
        'user-free',
        '2026-12-01T00:00:00.000Z',
        '2027-01-01T00:00:00.000Z',
        '2026-12-06T12:00:00.000Z',
        '2026-12-06T12:00:00.000Z',
      )
      .run();

    const proAllowedRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-free',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'pdf',
        fileName: 'pro-doc.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 2 * 1024 * 1024,
      }),
    });
    expect(proAllowedRes.status).toBe(201);
  });

  it('excludes failed images from the 3-image limit, rejects confirm without R2 object, and invokes subtle.timingSafeEqual when present', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Edge cases', body: 'Tests adicionales' }),
        })
      ).json(),
    );

    // Presign 3 images, mark 1 as failed -> 4th image is allowed!
    const ids: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const res = await h.request('/v1/attachments/presign', {
        method: 'POST',
        userId: 'user-a',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          noteId: note.id,
          kind: 'image',
          fileName: `img-${i}.png`,
          mimeType: 'image/png',
          sizeBytes: 512,
        }),
      });
      expect(res.status).toBe(201);
      const parsed = PresignAttachmentResponseSchema.parse(await res.json());
      ids.push(parsed.attachmentId);
    }

    // Confirming before upload (no R2 object) returns 400 VALIDATION_ERROR
    const unuploadedConfirm = await h.request(`/v1/attachments/${ids[0]}/confirm`, {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ attachmentId: ids[0], noteId: note.id }),
    });
    expect(unuploadedConfirm.status).toBe(400);
    expect(((await unuploadedConfirm.json()) as ApiErrorResponse).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // Mark first image as failed -> a replacement image can now be presigned
    await h.d1
      .prepare("UPDATE note_attachments SET upload_status = 'failed' WHERE id = ?")
      .bind(ids[0])
      .run();

    const replacementRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-a',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'image',
        fileName: 'replacement.png',
        mimeType: 'image/png',
        sizeBytes: 512,
      }),
    });
    expect(replacementRes.status).toBe(201);

    // Verify verifyUploadToken delegates to crypto.subtle.timingSafeEqual when runtime provides it
    const token = await signUploadToken(
      {
        attachmentId: 'att-timing',
        userId: 'user-a',
        r2Key: 'users/user-a/notes/n-1/att-timing.png',
        sizeBytes: 128,
        mimeType: 'image/png',
        expiresAt: '2026-12-06T12:15:00.000Z',
      },
      TEST_SIGNING_SECRET,
    );

    let timingSafeCalls = 0;
    const subtleWithTse = crypto.subtle as SubtleCrypto & {
      timingSafeEqual?: (
        a: ArrayBuffer | ArrayBufferView,
        b: ArrayBuffer | ArrayBufferView,
      ) => boolean;
    };
    const originalTse = subtleWithTse.timingSafeEqual;
    subtleWithTse.timingSafeEqual = (a, b) => {
      timingSafeCalls += 1;
      const left = ArrayBuffer.isView(a)
        ? new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
        : new Uint8Array(a);
      const right = ArrayBuffer.isView(b)
        ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
        : new Uint8Array(b);
      if (left.byteLength !== right.byteLength) {
        return false;
      }
      let diff = 0;
      for (let i = 0; i < left.byteLength; i += 1) {
        diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
      }
      return diff === 0;
    };

    try {
      const verified = await verifyUploadToken(
        token,
        { attachmentId: 'att-timing' },
        TEST_SIGNING_SECRET,
        new Date('2026-12-06T12:00:00.000Z'),
      );
      expect(verified.valid).toBe(true);
      expect(timingSafeCalls).toBe(1);
    } finally {
      if (originalTse === undefined) {
        Reflect.deleteProperty(subtleWithTse, 'timingSafeEqual');
      } else {
        subtleWithTse.timingSafeEqual = originalTse;
      }
    }
  });

  it('enforces strict single-use upload tokens (409 CONFLICT on replay) without corrupting R2 or D1', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Single use', body: 'Upload token replay check' }),
        })
      ).json(),
    );

    const originalBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const presigned = PresignAttachmentResponseSchema.parse(
      await (
        await h.request('/v1/attachments/presign', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            noteId: note.id,
            kind: 'image',
            fileName: 'photo.png',
            mimeType: 'image/png',
            sizeBytes: originalBytes.byteLength,
          }),
        })
      ).json(),
    );

    // First upload succeeds (200)
    const firstUpload = await h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'image/png',
        'content-length': String(originalBytes.byteLength),
      },
      body: originalBytes,
    });
    expect(firstUpload.status).toBe(200);

    // Replaying the same unexpired token (even with 0-byte or different payload) must return 409 CONFLICT
    const replayWithData = await h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'image/png',
        'content-length': '4',
      },
      body: new Uint8Array([99, 99, 99, 99]),
    });
    expect(replayWithData.status).toBe(409);
    expect(((await replayWithData.json()) as ApiErrorResponse).error.code).toBe('CONFLICT');

    const replayEmpty = await h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'image/png',
      },
      body: new Uint8Array(0),
    });
    expect(replayEmpty.status).toBe(409);
    expect(((await replayEmpty.json()) as ApiErrorResponse).error.code).toBe('CONFLICT');

    // Original R2 object and D1 accounting remain completely untouched!
    const stored = h.r2.store.get(presigned.r2Key);
    expect(stored).toBeDefined();
    expect(Array.from(stored?.data ?? [])).toEqual(Array.from(originalBytes));

    const balance = await h.d1
      .prepare('SELECT storage_bytes_used FROM credit_balances WHERE user_id = ?')
      .bind('user-a')
      .first<{ storage_bytes_used: number }>();
    expect(balance?.storage_bytes_used).toBe(originalBytes.byteLength);
  });

  it('aborts chunked uploads without Content-Length immediately at 413 ATTACHMENT_LIMIT_EXCEEDED', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-a', 'alice@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Chunked limit', body: 'Bounded TransformStream check' }),
        })
      ).json(),
    );

    const presigned = PresignAttachmentResponseSchema.parse(
      await (
        await h.request('/v1/attachments/presign', {
          method: 'POST',
          userId: 'user-a',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            noteId: note.id,
            kind: 'image',
            fileName: 'small.webp',
            mimeType: 'image/webp',
            sizeBytes: 32,
          }),
        })
      ).json(),
    );

    let chunksPulled = 0;
    const totalChunks = 10;
    const oversizedChunkedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksPulled >= totalChunks) {
          controller.close();
          return;
        }
        chunksPulled += 1;
        const chunk = new Uint8Array(16).fill(chunksPulled);
        if (chunksPulled === 1) {
          // Valid RIFF....WEBP header on chunk 1 so stream passes magic-byte check and hits 413 on chunk 3
          chunk.set([0x52, 0x49, 0x46, 0x46, 0x20, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50], 0);
        }
        controller.enqueue(chunk);
      },
    });

    const uploadReq = new Request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'image/webp',
      },
      body: oversizedChunkedStream,
      // Required by Undici/Node Fetch when sending a ReadableStream body without Content-Length
      duplex: 'half',
    } as RequestInit);

    const res = await h.app.fetch(uploadReq, h.env);
    expect(res.status).toBe(413);
    const errBody = (await res.json()) as ApiErrorResponse;
    expect(errBody.error.code).toBe('ATTACHMENT_LIMIT_EXCEEDED');

    // Stream aborted as soon as bytesRead crossed 32 without reading remaining chunks or committing to R2
    expect(chunksPulled).toBeLessThan(totalChunks);
    expect(h.r2.store.has(presigned.r2Key)).toBe(false);

    const attRow = await h.d1
      .prepare('SELECT upload_status FROM note_attachments WHERE id = ?')
      .bind(presigned.attachmentId)
      .first<{ upload_status: string }>();
    expect(attRow?.upload_status).toBe('pending');
  });

  it('accounts for pending presigns and enforces atomic SQL storage quota ceiling under concurrent uploads and confirms with R2 cleanup', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-race', 'race@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-race',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Quota race', body: 'Atomic storage ceiling test' }),
        })
      ).json(),
    );

    const mib = 1024 * 1024;
    const limitBytes = 150 * mib;

    // Seed 148 MiB already used (2 MiB headroom remaining under beta_free 150 MiB limit)
    await h.d1
      .prepare(
        `INSERT INTO credit_balances (
           user_id, period_ym, monthly_allowance, monthly_used,
           topup_balance, storage_bytes_used, updated_at
         ) VALUES (?, '2026-12', 100, 0, 0, ?, '2026-12-06T12:00:00.000Z')`,
      )
      .bind('user-race', 148 * mib)
      .run();

    // 1. Presign accounting includes pending bytes: 1.5 MiB pending blocks a second 1 MiB presign
    const pendingPresign1 = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-race',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'pdf',
        fileName: 'pending-1.pdf',
        mimeType: 'application/pdf',
        sizeBytes: Math.floor(1.5 * mib),
      }),
    });
    expect(pendingPresign1.status).toBe(201);
    const pending1 = PresignAttachmentResponseSchema.parse(await pendingPresign1.json());

    const pendingPresign2 = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-race',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'pdf',
        fileName: 'pending-2.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1 * mib,
      }),
    });
    expect(pendingPresign2.status).toBe(402);
    expect(((await pendingPresign2.json()) as ApiErrorResponse).error.code).toBe(
      'STORAGE_QUOTA_EXCEEDED',
    );

    // Clean up pending-1 and test concurrent PUT uploads racing on the final 1 MiB of quota
    await h.d1
      .prepare('DELETE FROM note_attachments WHERE id = ?')
      .bind(pending1.attachmentId)
      .run();
    await h.d1
      .prepare('UPDATE credit_balances SET storage_bytes_used = ? WHERE user_id = ?')
      .bind(149 * mib, 'user-race')
      .run();

    const uploadSize = 768 * 1024; // 768 KiB each: 1 fits in 1 MiB, 2 exceed 150 MiB!
    const attIds = ['att-race-1', 'att-race-2'] as const;
    const uploadUrls: Array<{ id: string; r2Key: string; url: string }> = [];

    for (const attId of attIds) {
      const r2Key = `users/user-race/notes/${note.id}/${attId}.pdf`;
      await h.d1
        .prepare(
          `INSERT INTO note_attachments (
             id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key,
             upload_status, created_at, updated_at
           ) VALUES (?, ?, 'user-race', 'pdf', 'application/pdf', ?, ?, ?, 'pending', ?, ?)`,
        )
        .bind(
          attId,
          note.id,
          `${attId}.pdf`,
          uploadSize,
          r2Key,
          '2026-12-06T12:00:00.000Z',
          '2026-12-06T12:00:00.000Z',
        )
        .run();

      const token = await signUploadToken(
        {
          attachmentId: attId,
          userId: 'user-race',
          r2Key,
          sizeBytes: uploadSize,
          mimeType: 'application/pdf',
          expiresAt: '2026-12-06T12:15:00.000Z',
        },
        TEST_SIGNING_SECRET,
      );
      uploadUrls.push({
        id: attId,
        r2Key,
        url: `https://api.cedar.local/v1/attachments/${attId}/upload?token=${encodeURIComponent(token)}`,
      });
    }

    const payload = new Uint8Array(uploadSize).fill(7);
    payload.set([0x25, 0x50, 0x44, 0x46, 0x2d], 0); // %PDF-
    const raceResponses = await Promise.all(
      uploadUrls.map(async (entry) => ({
        entry,
        res: await h.request(entry.url, {
          method: 'PUT',
          headers: {
            'content-type': 'application/pdf',
            'content-length': String(uploadSize),
          },
          body: payload.slice(0),
        }),
      })),
    );

    const winners = raceResponses.filter((item) => item.res.status === 200);
    const losers = raceResponses.filter((item) => item.res.status === 402);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);

    const loserErr = (await losers[0]?.res.json()) as ApiErrorResponse;
    expect(loserErr.error.code).toBe('STORAGE_QUOTA_EXCEEDED');

    // Loser's R2 object was cleaned up and D1 status stayed pending
    const winnerKey = winners[0]?.entry.r2Key ?? '';
    const loserKey = losers[0]?.entry.r2Key ?? '';
    const loserId = losers[0]?.entry.id ?? '';
    expect(h.r2.store.has(winnerKey)).toBe(true);
    expect(h.r2.store.has(loserKey)).toBe(false);

    const loserRow = await h.d1
      .prepare('SELECT upload_status FROM note_attachments WHERE id = ?')
      .bind(loserId)
      .first<{ upload_status: string }>();
    expect(loserRow?.upload_status).toBe('pending');

    const balanceAfterUploadRace = await h.d1
      .prepare('SELECT storage_bytes_used FROM credit_balances WHERE user_id = ?')
      .bind('user-race')
      .first<{ storage_bytes_used: number }>();
    expect(balanceAfterUploadRace?.storage_bytes_used).toBe(149 * mib + uploadSize);
    expect(balanceAfterUploadRace?.storage_bytes_used).toBeLessThanOrEqual(limitBytes);

    // 3. Direct R2 confirm exceeding quota also rejects atomically with 402 and deletes R2 object
    await h.r2.bucket.put(loserKey, new Uint8Array(uploadSize).fill(9), {
      httpMetadata: { contentType: 'application/pdf' },
    });
    expect(h.r2.store.has(loserKey)).toBe(true);

    const overQuotaConfirm = await h.request(`/v1/attachments/${loserId}/confirm`, {
      method: 'POST',
      userId: 'user-race',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        attachmentId: loserId,
        noteId: note.id,
      }),
    });
    expect(overQuotaConfirm.status).toBe(402);
    expect(((await overQuotaConfirm.json()) as ApiErrorResponse).error.code).toBe(
      'STORAGE_QUOTA_EXCEEDED',
    );
    expect(h.r2.store.has(loserKey)).toBe(false);
  });

  it('logs only errorName (never raw error.message) on unhandled 500s in notes and attachments routes', async () => {
    const h = createHarness(openDbs);
    const errorLogs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errorLogs.push(args.map((arg) => String(arg)).join(' '));
    });

    const failingDb = {
      prepare() {
        throw new Error('SENSITIVE_SQL_DETAIL_DO_NOT_LOG');
      },
      batch() {
        throw new Error('SENSITIVE_SQL_DETAIL_DO_NOT_LOG');
      },
      exec() {
        throw new Error('SENSITIVE_SQL_DETAIL_DO_NOT_LOG');
      },
    } as unknown as D1Database;

    const brokenEnv: AppEnv = {
      ...h.env,
      DB: failingDb,
    };

    const notesRes = await h.app.fetch(
      new Request('https://api.cedar.local/v1/notes', {
        method: 'GET',
        headers: { 'x-test-user-id': 'user-a' },
      }),
      brokenEnv,
    );
    expect(notesRes.status).toBe(500);

    const attRes = await h.app.fetch(
      new Request('https://api.cedar.local/v1/attachments/att-1/content', {
        method: 'GET',
        headers: { 'x-test-user-id': 'user-a' },
      }),
      brokenEnv,
    );
    expect(attRes.status).toBe(500);

    expect(errorLogs).toHaveLength(2);
    for (const line of errorLogs) {
      expect(line).not.toContain('SENSITIVE_SQL_DETAIL_DO_NOT_LOG');
      const parsed = JSON.parse(line) as { errorName?: string; error?: string };
      expect(parsed.errorName).toBe('Error');
      expect(parsed.error).toBeUndefined();
    }
    vi.restoreAllMocks();
  });

  it('does not mutate user_sync_cursors, tags, or note_tags when NotesService.updateNote hits a concurrent 409 CONFLICT', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-note-lock', 'notelock@cedar.local');

    const service = createNotesService({
      d1: h.d1,
      mediaBucket: h.r2.bucket,
      now: () => new Date('2026-12-07T12:00:00.000Z'),
    });

    const created = await service.createNote('user-note-lock', {
      title: 'Nota v1',
      body: 'Cuerpo inicial',
      tagSlugs: ['trabajo', 'importante'],
    });
    expect(created.version).toBe(1);
    const seqBefore = created.syncSeq;

    // Simulate a concurrent write advancing version from 1 -> 2 right before our batch executes
    // (using the exact same frozen timestamp to prove clock ties cannot bypass the guard!).
    const originalBatch = h.d1.batch.bind(h.d1);
    let injectedRace = false;
    vi.spyOn(h.d1, 'batch').mockImplementation(async (statements) => {
      if (!injectedRace) {
        injectedRace = true;
        h.d1.sqlite
          .prepare('UPDATE notes SET version = version + 1, updated_at = ? WHERE id = ?')
          .run('2026-12-07T12:00:00.000Z', created.id);
      }
      return originalBatch(statements);
    });

    await expect(
      service.updateNote('user-note-lock', created.id, {
        title: 'Stale title',
        body: 'Stale body',
        tagSlugs: ['etiqueta-obsoleta'],
        expectedVersion: 1,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof NotesError && err.status === 409 && err.code === 'CONFLICT',
    );

    // Cursor was NOT bumped
    const cursorRow = await h.d1
      .prepare('SELECT current_seq FROM user_sync_cursors WHERE user_id = ?')
      .bind('user-note-lock')
      .first<{ current_seq: number }>();
    expect(Number(cursorRow?.current_seq)).toBe(seqBefore);

    // Original tags are intact and the stale tag was never inserted
    const fetched = await service.getNoteById('user-note-lock', created.id);
    expect(fetched?.tagSlugs).toEqual(['importante', 'trabajo']);

    const staleTag = await h.d1
      .prepare('SELECT id FROM tags WHERE user_id = ? AND slug = ?')
      .bind('user-note-lock', 'etiqueta-obsoleta')
      .first();
    expect(staleTag).toBeNull();
  });

  it('dispatches live SYNC_HINT via USER_HUB on POST, PATCH, and DELETE /v1/notes', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-note-hint', 'notehint@cedar.local');

    const notifySyncHint = vi.fn(async (seq: number, _entityType?: string) => ({
      delivered: 1,
      seq,
    }));
    const getByName = vi.fn(() => ({ notifySyncHint }));
    const envWithHub: AppEnv = {
      ...h.env,
      USER_HUB: { getByName } as unknown as AppEnv['USER_HUB'],
    };

    const waitUntilPromises: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    const createRes = await h.app.fetch(
      new Request('https://api.cedar.local/v1/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-user-id': 'user-note-hint' },
        body: JSON.stringify({ title: 'Live note', body: 'Hello' }),
      }),
      envWithHub,
      ctx,
    );
    expect(createRes.status).toBe(201);
    const created = NoteSchema.parse(await createRes.json());
    await Promise.all(waitUntilPromises);
    expect(getByName).toHaveBeenCalledWith('user-note-hint');
    expect(notifySyncHint).toHaveBeenCalledWith(created.syncSeq, 'note');

    notifySyncHint.mockClear();
    waitUntilPromises.length = 0;

    const patchRes = await h.app.fetch(
      new Request(`https://api.cedar.local/v1/notes/${created.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-test-user-id': 'user-note-hint' },
        body: JSON.stringify({ body: 'Updated' }),
      }),
      envWithHub,
      ctx,
    );
    expect(patchRes.status).toBe(200);
    const updated = NoteSchema.parse(await patchRes.json());
    await Promise.all(waitUntilPromises);
    expect(notifySyncHint).toHaveBeenCalledWith(updated.syncSeq, 'note');

    notifySyncHint.mockClear();
    waitUntilPromises.length = 0;

    const delRes = await h.app.fetch(
      new Request(`https://api.cedar.local/v1/notes/${created.id}`, {
        method: 'DELETE',
        headers: { 'x-test-user-id': 'user-note-hint' },
      }),
      envWithHub,
      ctx,
    );
    expect(delRes.status).toBe(200);
    const deleted = (await delRes.json()) as { deleted: boolean; syncSeq: number };
    await Promise.all(waitUntilPromises);
    expect(notifySyncHint).toHaveBeenCalledWith(deleted.syncSeq, 'note');
  });

  it('excludes expired pending presigns from per-note caps and storage quota, cleans them via cron helper, and dispatches SYNC_HINT on attachment confirm/delete', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-ttl', 'ttl@cedar.local');

    const noteRes = await h.request('/v1/notes', {
      method: 'POST',
      userId: 'user-ttl',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'TTL test note', body: 'Attachments' }),
    });
    expect(noteRes.status).toBe(201);
    const note = NoteSchema.parse(await noteRes.json());

    // 1. Seed storage close to 150 MiB ceiling (leave 2 MiB free)
    const mib = 1024 * 1024;
    await h.d1
      .prepare(
        `INSERT INTO credit_balances (
           user_id, period_ym, monthly_allowance, monthly_used, topup_balance, storage_bytes_used, updated_at
         ) VALUES ('user-ttl', '2026-12', 100, 0, 0, ?, '2026-12-06T12:00:00.000Z')`,
      )
      .bind(148 * mib)
      .run();

    // Presign 2 audio attachments (MAX_AUDIO_PER_NOTE = 2, 0.75 MiB each = 1.5 MiB) -> fresh pending blocks both cap & quota
    const p1Res = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-ttl',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'audio',
        fileName: 'voice-1.webm',
        mimeType: 'audio/webm',
        sizeBytes: Math.floor(0.75 * mib),
      }),
    });
    expect(p1Res.status).toBe(201);
    const p1 = PresignAttachmentResponseSchema.parse(await p1Res.json());

    const p2Res = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-ttl',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'audio',
        fileName: 'voice-2.webm',
        mimeType: 'audio/webm',
        sizeBytes: Math.floor(0.75 * mib),
      }),
    });
    expect(p2Res.status).toBe(201);
    const p2 = PresignAttachmentResponseSchema.parse(await p2Res.json());

    // Simulate unconfirmed R2 objects left behind for p1 and p2
    await h.r2.bucket.put(p1.r2Key, new Uint8Array([1, 2, 3, 4]));
    await h.r2.bucket.put(p2.r2Key, new Uint8Array([5, 6, 7, 8]));

    // While p1 & p2 are fresh, a 3rd audio hits per-note cap and a 1 MiB PDF hits storage quota
    const blockedCapRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-ttl',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'audio',
        fileName: 'voice-3.webm',
        mimeType: 'audio/webm',
        sizeBytes: 1024,
      }),
    });
    expect(blockedCapRes.status).toBe(400);
    expect(((await blockedCapRes.json()) as ApiErrorResponse).error.code).toBe(
      'ATTACHMENT_LIMIT_EXCEEDED',
    );

    const blockedQuotaRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-ttl',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'pdf',
        fileName: 'big.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1 * mib,
      }),
    });
    expect(blockedQuotaRes.status).toBe(402);
    expect(((await blockedQuotaRes.json()) as ApiErrorResponse).error.code).toBe(
      'STORAGE_QUOTA_EXCEEDED',
    );

    // 2. Advance clock past harness presignTtlSeconds (300s) -> expired pending is excluded from BOTH cap and quota
    h.advanceMs(301 * 1000);

    const allowedAudioRes = await h.request('/v1/attachments/presign', {
      method: 'POST',
      userId: 'user-ttl',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        noteId: note.id,
        kind: 'audio',
        fileName: 'voice-fresh.webm',
        mimeType: 'audio/webm',
        sizeBytes: 1 * mib,
      }),
    });
    expect(allowedAudioRes.status).toBe(201);
    const pFresh = PresignAttachmentResponseSchema.parse(await allowedAudioRes.json());

    // 3. Cron cleanup marks only expired pending rows as failed + deleted_at and deletes their R2 objects
    const cleanup = await cleanupExpiredPendingAttachments({
      d1: h.d1,
      mediaBucket: h.r2.bucket,
      now: new Date('2026-12-06T12:05:01.000Z'),
      expiryMs: 300 * 1000,
    });
    expect(cleanup).toEqual({ checked: 2, cleaned: 2, r2Deleted: 2, r2Failed: 0 });
    expect(h.r2.store.has(p1.r2Key)).toBe(false);
    expect(h.r2.store.has(p2.r2Key)).toBe(false);

    const p1Row = await h.d1
      .prepare('SELECT upload_status, deleted_at FROM note_attachments WHERE id = ?')
      .bind(p1.attachmentId)
      .first<{ upload_status: string; deleted_at: string | null }>();
    expect(p1Row?.upload_status).toBe('failed');
    expect(p1Row?.deleted_at).not.toBeNull();

    const pFreshRow = await h.d1
      .prepare('SELECT upload_status, deleted_at FROM note_attachments WHERE id = ?')
      .bind(pFresh.attachmentId)
      .first<{ upload_status: string; deleted_at: string | null }>();
    expect(pFreshRow?.upload_status).toBe('pending');
    expect(pFreshRow?.deleted_at).toBeNull();

    // 4. Confirm + delete dispatch live SYNC_HINT via USER_HUB with entityType 'note'
    const notifySyncHint = vi.fn(async (seq: number, _entityType?: string) => ({
      delivered: 1,
      seq,
    }));
    const getByName = vi.fn(() => ({ notifySyncHint }));
    const envWithHub: AppEnv = {
      ...h.env,
      USER_HUB: { getByName } as unknown as AppEnv['USER_HUB'],
    };
    const waitUntilPromises: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    const uploadRes = await h.app.fetch(
      new Request(pFresh.uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': 'audio/webm' },
        body: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9, 8, 7, 6]),
      }),
      envWithHub,
      ctx,
    );
    expect(uploadRes.status).toBe(200);

    const confirmRes = await h.app.fetch(
      new Request(`https://api.cedar.local/v1/attachments/${pFresh.attachmentId}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-user-id': 'user-ttl' },
        body: JSON.stringify({ noteId: note.id, durationSeconds: 4 }),
      }),
      envWithHub,
      ctx,
    );
    expect(confirmRes.status).toBe(200);
    await Promise.all(waitUntilPromises);
    expect(notifySyncHint).toHaveBeenCalledWith(expect.any(Number), 'note');

    notifySyncHint.mockClear();
    waitUntilPromises.length = 0;

    const deleteAttRes = await h.app.fetch(
      new Request(`https://api.cedar.local/v1/attachments/${pFresh.attachmentId}`, {
        method: 'DELETE',
        headers: { 'x-test-user-id': 'user-ttl' },
      }),
      envWithHub,
      ctx,
    );
    expect(deleteAttRes.status).toBe(200);
    const deleteAttJson = (await deleteAttRes.json()) as { deleted: true; syncSeq: number };
    await Promise.all(waitUntilPromises);
    expect(notifySyncHint).toHaveBeenCalledWith(deleteAttJson.syncSeq, 'note');
  });

  it('prevents concurrent same-attachment PUT upload races with atomic uploading claim and non-destructive R2 precondition', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-conc', 'conc@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-conc',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Race lock', body: 'Concurrent PUT upload' }),
        })
      ).json(),
    );

    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 11, 22, 33, 44,
    ]);
    const presigned = PresignAttachmentResponseSchema.parse(
      await (
        await h.request('/v1/attachments/presign', {
          method: 'POST',
          userId: 'user-conc',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            noteId: note.id,
            kind: 'image',
            fileName: 'race.png',
            mimeType: 'image/png',
            sizeBytes: pngBytes.byteLength,
          }),
        })
      ).json(),
    );

    // Pause the winning R2 put mid-flight so the second concurrent PUT arrives while upload_status = 'uploading'
    let releasePut!: () => void;
    let enteredPut!: () => void;
    const putEntered = new Promise<void>((resolve) => {
      enteredPut = resolve;
    });
    const putGate = new Promise<void>((resolve) => {
      releasePut = resolve;
    });

    h.r2.setBeforePutHook(async () => {
      enteredPut();
      await putGate;
    });

    const firstReq = h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'image/png',
        'content-length': String(pngBytes.byteLength),
      },
      body: pngBytes.slice(0),
    });

    await putEntered;

    // While first upload is in-flight ('uploading'):
    // 1. Concurrent second PUT for the SAME attachment fails immediately with 409 CONFLICT without touching R2
    const secondPayload = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 99, 99, 99, 99,
    ]);
    const secondRes = await h.request(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'image/png',
        'content-length': String(secondPayload.byteLength),
      },
      body: secondPayload,
    });
    expect(secondRes.status).toBe(409);
    expect(((await secondRes.json()) as ApiErrorResponse).error.code).toBe('CONFLICT');

    // 2. GET /content refuses serving while upload_status = 'uploading'
    const midFlightContent = await h.request(`/v1/attachments/${presigned.attachmentId}/content`, {
      method: 'GET',
      userId: 'user-conc',
    });
    expect(midFlightContent.status).toBe(404);

    // Release first R2 put and verify it completes cleanly
    releasePut();
    h.r2.setBeforePutHook(null);
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(200);

    // R2 was written ONCE, never deleted, and holds the winning bytes; quota charged ONCE
    expect(h.r2.putCalls).toBe(1);
    expect(h.r2.deleteCalls).toEqual([]);
    expect(Array.from(h.r2.store.get(presigned.r2Key)?.data ?? [])).toEqual(Array.from(pngBytes));

    const balanceRow = await h.d1
      .prepare('SELECT storage_bytes_used FROM credit_balances WHERE user_id = ?')
      .bind('user-conc')
      .first<{ storage_bytes_used: number }>();
    expect(balanceRow?.storage_bytes_used).toBe(pngBytes.byteLength);

    // Pre-existing R2 object under a pending attachment triggers R2 onlyIf etagDoesNotMatch:'*' -> 409 without deleting!
    const presigned2 = PresignAttachmentResponseSchema.parse(
      await (
        await h.request('/v1/attachments/presign', {
          method: 'POST',
          userId: 'user-conc',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            noteId: note.id,
            kind: 'image',
            fileName: 'preexisting.png',
            mimeType: 'image/png',
            sizeBytes: pngBytes.byteLength,
          }),
        })
      ).json(),
    );

    const existingBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7, 7,
    ]);
    await h.r2.bucket.put(presigned2.r2Key, existingBytes, {
      httpMetadata: { contentType: 'image/png' },
    });

    // GET /content must refuse serving a 'pending' attachment even if an R2 object exists
    const pendingContentRes = await h.request(
      `/v1/attachments/${presigned2.attachmentId}/content`,
      { method: 'GET', userId: 'user-conc' },
    );
    expect(pendingContentRes.status).toBe(404);

    // PUT upload hits R2 conditional put (returns null) -> 409 CONFLICT, existing R2 object untouched!
    const conflictPutRes = await h.request(presigned2.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'image/png',
        'content-length': String(pngBytes.byteLength),
      },
      body: pngBytes.slice(0),
    });
    expect(conflictPutRes.status).toBe(409);
    expect(((await conflictPutRes.json()) as ApiErrorResponse).error.code).toBe('CONFLICT');
    expect(h.r2.deleteCalls).toEqual([]);
    expect(Array.from(h.r2.store.get(presigned2.r2Key)?.data ?? [])).toEqual(
      Array.from(existingBytes),
    );

    // Failed attachment also refused by GET /content with 404
    await h.d1
      .prepare("UPDATE note_attachments SET upload_status = 'failed' WHERE id = ?")
      .bind(presigned2.attachmentId)
      .run();
    const failedContentRes = await h.request(`/v1/attachments/${presigned2.attachmentId}/content`, {
      method: 'GET',
      userId: 'user-conc',
    });
    expect(failedContentRes.status).toBe(404);
  });

  it('sweeps stale uploading rows in cleanupExpiredPendingAttachments while preserving fresh uploading rows', async () => {
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-sweep', 'sweep@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-sweep',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Stale uploading', body: 'Cleanup test' }),
        })
      ).json(),
    );

    const staleKey = `users/user-sweep/notes/${note.id}/att-stale-uploading.png`;
    const freshKey = `users/user-sweep/notes/${note.id}/att-fresh-uploading.png`;
    await h.d1
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key,
           upload_status, created_at, updated_at
         ) VALUES
           ('att-stale-uploading', ?, 'user-sweep', 'image', 'image/png', 'stale.png', 100, ?, 'uploading', '2026-12-06T11:00:00.000Z', '2026-12-06T11:00:00.000Z'),
           ('att-fresh-uploading', ?, 'user-sweep', 'image', 'image/png', 'fresh.png', 100, ?, 'uploading', '2026-12-06T11:00:00.000Z', '2026-12-06T11:59:30.000Z')`,
      )
      .bind(note.id, staleKey, note.id, freshKey)
      .run();

    await h.r2.bucket.put(
      staleKey,
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    await h.r2.bucket.put(
      freshKey,
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    const result = await cleanupExpiredPendingAttachments({
      d1: h.d1,
      mediaBucket: h.r2.bucket,
      now: new Date('2026-12-06T12:00:00.000Z'),
      expiryMs: 300 * 1000,
    });
    expect(result).toEqual({ checked: 1, cleaned: 1, r2Deleted: 1, r2Failed: 0 });
    expect(h.r2.store.has(staleKey)).toBe(false);
    expect(h.r2.store.has(freshKey)).toBe(true);

    const staleRow = await h.d1
      .prepare('SELECT upload_status, deleted_at FROM note_attachments WHERE id = ?')
      .bind('att-stale-uploading')
      .first<{ upload_status: string; deleted_at: string | null }>();
    expect(staleRow?.upload_status).toBe('failed');
    expect(staleRow?.deleted_at).not.toBeNull();

    const freshRow = await h.d1
      .prepare('SELECT upload_status, deleted_at FROM note_attachments WHERE id = ?')
      .bind('att-fresh-uploading')
      .first<{ upload_status: string; deleted_at: string | null }>();
    expect(freshRow?.upload_status).toBe('uploading');
    expect(freshRow?.deleted_at).toBeNull();
  });

  it('enforces strict magic-byte validation on uploads (including fragmented chunks) and serves PDFs with safe Content-Disposition attachment', async () => {
    // 1. Direct matrix verification of matchesAttachmentMagicBytes across all MIME signatures
    const enc = new TextEncoder();
    const htmlSpoof = enc.encode('<html><script>alert(1)</script></html>');

    const validSamples: ReadonlyArray<readonly [string, Uint8Array]> = [
      ['image/jpeg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])],
      ['image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])],
      [
        'image/webp',
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]),
      ],
      [
        'image/heic',
        new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]),
      ],
      [
        'image/heif',
        new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x69, 0x66, 0x31]),
      ],
      [
        'image/heic',
        new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x78]),
      ],
      [
        'image/heif',
        new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x73, 0x66, 0x31]),
      ],
      [
        'image/heic',
        new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x76, 0x63]),
      ],
      ['application/pdf', enc.encode('%PDF-1.7\n1 0 obj\n')],
      ['audio/webm;codecs=opus', new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02])],
      ['audio/ogg;codecs=opus', enc.encode('OggS\x00\x02')],
      [
        'audio/wav',
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]),
      ],
      ['audio/mpeg', enc.encode('ID3\x03\x00')],
      ['audio/mpeg', new Uint8Array([0xff, 0xfb, 0x90, 0x64])],
      [
        'audio/mp4',
        new Uint8Array([0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]),
      ],
      [
        'audio/x-m4a',
        new Uint8Array([0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]),
      ],
      ['audio/aac', new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc, 0x00])],
    ];

    for (const [mime, sample] of validSamples) {
      expect(matchesAttachmentMagicBytes(mime, sample), `expected valid ${mime}`).toBe(true);
      expect(
        matchesAttachmentMagicBytes(mime, htmlSpoof),
        `expected HTML rejected as ${mime}`,
      ).toBe(false);
    }

    // Cross-format / wrong-brand checks
    expect(
      matchesAttachmentMagicBytes(
        'image/heic',
        new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x31]), // ftyp mp41
      ),
    ).toBe(false);
    expect(
      matchesAttachmentMagicBytes(
        'audio/wav',
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]), // RIFF WEBP
      ),
    ).toBe(false);
    expect(
      matchesAttachmentMagicBytes(
        'image/webp',
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]), // RIFF WAVE
      ),
    ).toBe(false);
    expect(matchesAttachmentMagicBytes('image/svg+xml', enc.encode('<svg></svg>'))).toBe(false);

    // 2. End-to-end PUT upload rejects spoofed HTML disguised as PNG & leaves zero R2 object
    const h = createHarness(openDbs);
    await seedUser(h.d1, 'user-magic', 'magic@cedar.local');

    const note = NoteSchema.parse(
      await (
        await h.request('/v1/notes', {
          method: 'POST',
          userId: 'user-magic',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Magic bytes', body: 'Security test' }),
        })
      ).json(),
    );

    const pngPresigned = PresignAttachmentResponseSchema.parse(
      await (
        await h.request('/v1/attachments/presign', {
          method: 'POST',
          userId: 'user-magic',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            noteId: note.id,
            kind: 'image',
            fileName: 'avatar.png',
            mimeType: 'image/png',
            sizeBytes: 256,
          }),
        })
      ).json(),
    );

    const spoofRes = await h.request(pngPresigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'image/png',
        'content-length': String(htmlSpoof.byteLength),
      },
      body: htmlSpoof,
    });
    expect(spoofRes.status).toBe(400);
    expect(((await spoofRes.json()) as ApiErrorResponse).error.code).toBe('VALIDATION_ERROR');
    expect(h.r2.store.has(pngPresigned.r2Key)).toBe(false);

    // Row was released cleanly back to 'pending', so a valid fragmented 1-byte chunked PNG succeeds!
    const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    let idx = 0;
    const fragmentedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (idx >= validPng.byteLength) {
          controller.close();
          return;
        }
        controller.enqueue(validPng.slice(idx, idx + 1));
        idx += 1;
      },
    });
    const fragmentedReq = new Request(pngPresigned.uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      body: fragmentedStream,
      duplex: 'half',
    } as RequestInit);
    const validPngRes = await h.app.fetch(fragmentedReq, h.env);
    expect(validPngRes.status).toBe(200);
    expect(Array.from(h.r2.store.get(pngPresigned.r2Key)?.data ?? [])).toEqual(
      Array.from(validPng),
    );

    // Verified raster image retains Content-Disposition: inline
    const pngContentRes = await h.request(`/v1/attachments/${pngPresigned.attachmentId}/content`, {
      method: 'GET',
      userId: 'user-magic',
    });
    expect(pngContentRes.status).toBe(200);
    expect(pngContentRes.headers.get('content-disposition')).toBe('inline');

    // 3. PDF upload rejects non-PDF bytes, accepts %PDF-, and serves Content-Disposition: attachment with sanitized filename
    const pdfPresigned = PresignAttachmentResponseSchema.parse(
      await (
        await h.request('/v1/attachments/presign', {
          method: 'POST',
          userId: 'user-magic',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            noteId: note.id,
            kind: 'pdf',
            fileName: 'report"evil;\\name.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 256,
          }),
        })
      ).json(),
    );

    const badPdfRes = await h.request(pdfPresigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'application/pdf',
        'content-length': String(validPng.byteLength),
      },
      body: validPng,
    });
    expect(badPdfRes.status).toBe(400);
    expect(((await badPdfRes.json()) as ApiErrorResponse).error.code).toBe('VALIDATION_ERROR');
    expect(h.r2.store.has(pdfPresigned.r2Key)).toBe(false);

    const validPdf = enc.encode('%PDF-1.7\n%Cedar test document\n');
    const goodPdfRes = await h.request(pdfPresigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'application/pdf',
        'content-length': String(validPdf.byteLength),
      },
      body: validPdf,
    });
    expect(goodPdfRes.status).toBe(200);

    // Full 200 PDF response uses attachment disposition with sanitized filename (path/quote/semicolon stripped)
    const pdfFullRes = await h.request(`/v1/attachments/${pdfPresigned.attachmentId}/content`, {
      method: 'GET',
      userId: 'user-magic',
    });
    expect(pdfFullRes.status).toBe(200);
    expect(pdfFullRes.headers.get('content-disposition')).toBe('attachment; filename="name.pdf"');

    // 206 Range PDF response also enforces attachment disposition!
    const pdfRangeRes = await h.request(`/v1/attachments/${pdfPresigned.attachmentId}/content`, {
      method: 'GET',
      userId: 'user-magic',
      headers: { range: 'bytes=0-4' },
    });
    expect(pdfRangeRes.status).toBe(206);
    expect(pdfRangeRes.headers.get('content-disposition')).toBe('attachment; filename="name.pdf"');

    // Filename with quotes & semicolons (no path separator) is sanitized without breaking quotes
    const pdfQuotePresigned = PresignAttachmentResponseSchema.parse(
      await (
        await h.request('/v1/attachments/presign', {
          method: 'POST',
          userId: 'user-magic',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            noteId: note.id,
            kind: 'pdf',
            fileName: 'Q4 "Summary";final.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 256,
          }),
        })
      ).json(),
    );
    const quoteUploadRes = await h.request(pdfQuotePresigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'application/pdf',
        'content-length': String(validPdf.byteLength),
      },
      body: validPdf,
    });
    expect(quoteUploadRes.status).toBe(200);

    const pdfQuoteRes = await h.request(
      `/v1/attachments/${pdfQuotePresigned.attachmentId}/content`,
      {
        method: 'GET',
        userId: 'user-magic',
      },
    );
    expect(pdfQuoteRes.status).toBe(200);
    expect(pdfQuoteRes.headers.get('content-disposition')).toBe(
      'attachment; filename="Q4 _Summary__final.pdf"',
    );
  });

  it('applies 0002_cron_and_query_indexes.sql cleanly, creates all 10 indexes, and safely deduplicates active external calendar events', async () => {
    const migration0000 = fs.readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../drizzle/0000_initial.sql'),
      'utf8',
    );
    const migration0001 = fs.readFileSync(
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../drizzle/0001_perf_indexes.sql',
      ),
      'utf8',
    );
    const migration0002 = fs.readFileSync(
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../drizzle/0002_cron_and_query_indexes.sql',
      ),
      'utf8',
    );

    // Start from 0000 + 0001, insert duplicate active external calendar events, then apply 0002
    const d1 = createTestD1({ applyMigrations: false });
    openDbs.push(d1);
    d1.sqlite.exec(migration0000);
    d1.sqlite.exec(migration0001);

    await seedUser(d1, 'user-idx', 'idx@cedar.local');
    await d1
      .prepare(
        `INSERT INTO calendar_connections (
           id, user_id, provider_id, access_token_encrypted, created_at, updated_at
         ) VALUES ('conn-1', 'user-idx', 'google', 'enc', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z')`,
      )
      .run();

    // Insert two duplicate active rows for the same external event (older + newer)
    await d1
      .prepare(
        `INSERT INTO calendar_events (
           id, user_id, connection_id, title, start_at, end_at, provider_id, external_event_id,
           created_at, updated_at, deleted_at
         ) VALUES
           ('ev-old', 'user-idx', 'conn-1', 'Old duplicate', '2026-12-08T10:00:00.000Z', '2026-12-08T11:00:00.000Z', 'google', 'gcal-ext-1', '2026-12-06T09:00:00.000Z', '2026-12-06T09:00:00.000Z', NULL),
           ('ev-new', 'user-idx', 'conn-1', 'Newest version', '2026-12-08T10:00:00.000Z', '2026-12-08T11:00:00.000Z', 'google', 'gcal-ext-1', '2026-12-06T09:00:00.000Z', '2026-12-06T12:00:00.000Z', NULL)`,
      )
      .run();

    // Apply 0002 migration twice to verify deduplication + full idempotency
    d1.sqlite.exec(migration0002);
    d1.sqlite.exec(migration0002);

    const rows = await d1
      .prepare('SELECT id, deleted_at FROM calendar_events WHERE user_id = ? ORDER BY id ASC')
      .bind('user-idx')
      .all<{ id: string; deleted_at: string | null }>();
    expect(rows.results).toEqual([
      { id: 'ev-new', deleted_at: null },
      { id: 'ev-old', deleted_at: '2026-12-06T09:00:00.000Z' },
    ]);

    // Inserting another active duplicate must now violate the partial unique index
    await expect(
      d1
        .prepare(
          `INSERT INTO calendar_events (
             id, user_id, connection_id, title, start_at, end_at, provider_id, external_event_id,
             created_at, updated_at, deleted_at
           ) VALUES ('ev-dup-fail', 'user-idx', 'conn-1', 'Duplicate', '2026-12-08T10:00:00.000Z', '2026-12-08T11:00:00.000Z', 'google', 'gcal-ext-1', '2026-12-06T13:00:00.000Z', '2026-12-06T13:00:00.000Z', NULL)`,
        )
        .run(),
    ).rejects.toThrow();

    // Verify all 10 new indexes exist in sqlite_master
    const indexesResult = await d1
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all<{ name: string }>();
    const indexNames = new Set(indexesResult.results.map((r) => r.name));

    const expectedIndexes = [
      'idx_calendar_events_user_conn_external_unique',
      'idx_credit_ledger_reserved_created',
      'idx_note_attachments_pending_created',
      'idx_notes_ai_processing_updated',
      'idx_tasks_user_active_order',
      'idx_notification_jobs_user_entity_pending',
      'idx_ai_extractions_user_ledger',
      'idx_calendar_events_user_connection',
      'idx_calendar_events_user_recurrence',
      'idx_notifications_user_visible_created',
    ] as const;
    for (const idxName of expectedIndexes) {
      expect(indexNames.has(idxName), `missing index: ${idxName}`).toBe(true);
    }
  });
});
