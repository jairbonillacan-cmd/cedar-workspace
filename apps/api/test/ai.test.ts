import {
  AiActivityEntrySchema,
  AiExtractionOutputSchema,
  ApiErrorResponseSchema,
} from '@cedar/domain';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import type { AppContextEnv, AppEnv } from '../src/env';
import {
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_PRIMARY_MODEL,
  LOCAL_HEURISTIC_MODEL_ID,
  OPENROUTER_CHAT_COMPLETIONS_URL,
  OpenRouterExtractionProvider,
  QuickActionOutputSchema,
  calculateExtractionCredits,
  createAiRoutes,
  heuristicExtractFromText,
  type reconcileExtractionOutput,
} from '../src/modules/ai';
import { createAuthRoutes } from '../src/modules/auth';
import { createCreditsService } from '../src/modules/credits';

const TEST_AUTH_SECRET = 'cedar-ai-test-auth-secret-at-least-32-characters-long';
const TEST_OPENROUTER_KEY = 'cedar-test-openrouter-key-0001';

function createUnusedBinding<T extends object>(bindingName: string): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      throw new Error(`Unexpected access to unused binding ${bindingName}.${String(prop)}`);
    },
  });
}

function createNoopR2Bucket(): R2Bucket {
  return {
    get: async () => null,
    head: async () => null,
    put: async () => null,
    delete: async () => {},
    list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
    createMultipartUpload: () => {
      throw new Error('Not implemented');
    },
    resumeMultipartUpload: () => {
      throw new Error('Not implemented');
    },
  } as unknown as R2Bucket;
}

function createR2BucketWithObjects(objects: Record<string, Uint8Array>): R2Bucket {
  return {
    ...createNoopR2Bucket(),
    get: async (key: string) => {
      const bytes = objects[key];
      if (!bytes) {
        return null;
      }
      return {
        arrayBuffer: async () =>
          bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      } as unknown as R2ObjectBody;
    },
  } as unknown as R2Bucket;
}

function createMockWorkersAi(handlers: {
  run?: (model: string, inputs: Record<string, unknown>) => Promise<unknown>;
  toMarkdown?: (files: MarkdownDocument[]) => Promise<ConversionResponse[]>;
}): Ai {
  return {
    ...(handlers.run ? { run: handlers.run } : {}),
    ...(handlers.toMarkdown ? { toMarkdown: handlers.toMarkdown } : {}),
  } as unknown as Ai;
}

function createTestEnv(db: D1Database, overrides: Partial<AppEnv> = {}): AppEnv {
  return {
    DB: db,
    MEDIA_BUCKET: createNoopR2Bucket(),
    USER_HUB: createUnusedBinding<AppEnv['USER_HUB']>('USER_HUB'),
    APP_ENV: 'development',
    API_URL: 'http://localhost:8787',
    WEB_URL: 'http://localhost:5173',
    AI_PRIMARY_MODEL: DEFAULT_PRIMARY_MODEL,
    AI_FALLBACK_MODEL: DEFAULT_FALLBACK_MODEL,
    BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
    TOKEN_ENCRYPTION_KEY: '',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    OPENROUTER_API_KEY: TEST_OPENROUTER_KEY,
    TURNSTILE_SECRET_KEY: '',
    VAPID_PUBLIC_KEY: '',
    VAPID_PRIVATE_KEY: '',
    VAPID_SUBJECT: '',
    ...overrides,
  };
}

function buildOpenRouterJsonResponse(
  content: string,
  options: {
    model?: string;
    promptTokens?: number;
    completionTokens?: number;
    cost?: number;
  } = {},
): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-test-001',
      model: options.model ?? DEFAULT_PRIMARY_MODEL,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content,
          },
        },
      ],
      usage: {
        prompt_tokens: options.promptTokens ?? 320,
        completion_tokens: options.completionTokens ?? 140,
        total_tokens: (options.promptTokens ?? 320) + (options.completionTokens ?? 140),
        cost: options.cost ?? 0.00024,
      },
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

function buildSampleExtractionPayload() {
  return {
    suggestedTitle: 'Sprint 3 planning',
    summary: 'Preparar presupuesto Q3 y coordinar demo del viernes.',
    extractedTextFromMedia: null,
    detectedLanguage: 'es' as const,
    tags: [
      {
        type: 'tag' as const,
        name: 'finanzas',
        slug: 'finanzas',
        sourceQuote: 'Revisar presupuesto Q3 antes del viernes',
        confidence: 0.91,
        reconciliationAction: 'create' as const,
      },
    ],
    tasks: [
      {
        type: 'task' as const,
        title: 'Revisar presupuesto Q3',
        description: 'Validar partidas del trimestre',
        priority: 'high' as const,
        dueAt: '2026-12-11T17:00:00.000Z',
        estimatedMinutes: 45,
        subtasks: ['Confirmar totales', 'Enviar resumen'],
        sourceQuote: 'Revisar presupuesto Q3 antes del viernes',
        confidence: 0.94,
        reconciliationAction: 'create' as const,
      },
    ],
    events: [
      {
        type: 'event' as const,
        title: 'Demo de producto',
        description: null,
        startAt: '2026-12-11T15:00:00.000Z',
        endAt: '2026-12-11T16:00:00.000Z',
        allDay: false,
        location: 'Sala norte',
        conflictDetected: false,
        suggestedAlternativeSlot: null,
        sourceQuote: 'Demo de producto el viernes a las 15:00',
        confidence: 0.89,
        reconciliationAction: 'create' as const,
      },
    ],
    inMindItems: [
      {
        type: 'in_mind' as const,
        title: 'Evaluar nueva plantilla de reportes',
        context: 'Idea abierta para el siguiente ciclo',
        suggestedNudgeDays: 5,
        sourceQuote: 'Pensar en nueva plantilla de reportes',
        confidence: 0.78,
        reconciliationAction: 'create' as const,
      },
    ],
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

describe('Cedar AI extraction, reconciliation, quick actions, and activity module', () => {
  const openDbs: TestD1Database[] = [];

  function openDb(): TestD1Database {
    const d1 = createTestD1();
    openDbs.push(d1);
    return d1;
  }

  async function seedUser(d1: TestD1Database, id: string, email: string): Promise<void> {
    const nowMs = Date.now();
    await d1
      .prepare(
        `INSERT INTO user (id, name, email, email_verified, locale, timezone, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'es', 'America/Mexico_City', ?, ?)`,
      )
      .bind(id, `User ${id}`, email, true, nowMs, nowMs)
      .run();
  }

  async function seedNote(
    d1: TestD1Database,
    params: {
      id: string;
      userId: string;
      title?: string | null;
      body: string;
      transcript?: string | null;
    },
  ): Promise<void> {
    const nowIso = '2026-12-06T12:00:00.000Z';
    await d1
      .prepare(
        `INSERT INTO notes (id, user_id, title, body, transcript, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        params.id,
        params.userId,
        params.title ?? 'Nota rápida',
        params.body,
        params.transcript ?? null,
        nowIso,
        nowIso,
      )
      .run();
  }

  function createMountedAiApp(params: {
    d1: TestD1Database;
    userId?: string;
    envOverrides?: Partial<AppEnv>;
    fetchMock?: typeof globalThis.fetch;
    now?: () => Date;
    openRouterEndpointUrl?: string;
  }) {
    const app = new Hono<AppContextEnv>();
    app.use('*', async (c, next) => {
      c.set('requestId', 'req-ai-test');
      if (params.userId !== undefined) {
        c.set('userId', params.userId);
      }
      await next();
    });
    app.route(
      '/v1/ai',
      createAiRoutes({
        fetch: params.fetchMock,
        openRouterEndpointUrl: params.openRouterEndpointUrl,
        now: params.now ?? (() => new Date('2026-12-06T15:00:00.000Z')),
      }),
    );

    const env = createTestEnv(params.d1, params.envOverrides);
    return {
      env,
      request: (path: string, init?: RequestInit) =>
        app.fetch(new Request(`http://localhost${path}`, init), env),
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('extracts a note via OpenRouter with ZDR payload, persists ai_extractions, and settles credits', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-a', 'alice@cedar.local');
    await seedNote(d1, {
      id: 'note-1',
      userId: 'user-a',
      title: 'Plan semanal',
      body: 'Revisar presupuesto Q3 antes del viernes.\nDemo de producto el viernes a las 15:00.\nPensar en nueva plantilla de reportes.',
    });

    const samplePayload = buildSampleExtractionPayload();
    const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: unknown }> =
      [];

    const fetchMock: typeof globalThis.fetch = async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headersRecord = (init?.headers ?? {}) as Record<string, string>;
      const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      capturedRequests.push({ url, headers: headersRecord, body: parsedBody });
      return buildOpenRouterJsonResponse(JSON.stringify(samplePayload), {
        model: DEFAULT_PRIMARY_MODEL,
        promptTokens: 410,
        completionTokens: 185,
        cost: 0.00028,
      });
    };

    const client = createMountedAiApp({ d1, userId: 'user-a', fetchMock });
    const response = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        noteId: 'note-1',
        timezone: 'America/Mexico_City',
        locale: 'es',
      }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const json = (await response.json()) as {
      extraction: unknown;
      output: unknown;
      creditsRemaining: number;
      actionType: string;
    };

    const parsedExtraction = AiActivityEntrySchema.parse(json.extraction);
    const parsedOutput = AiExtractionOutputSchema.parse(json.output);

    expect(json.actionType).toBe('text_extract');
    expect(json.creditsRemaining).toBe(99);
    expect(parsedExtraction.status).toBe('completed');
    expect(parsedExtraction.creditsCharged).toBe(1);
    expect(parsedExtraction.modelId).toBe(DEFAULT_PRIMARY_MODEL);
    expect(parsedExtraction.itemsCreated).toBe(4);
    expect(parsedExtraction.itemsUpdated).toBe(0);
    expect(parsedOutput.tasks).toHaveLength(1);
    expect(parsedOutput.tasks[0]?.sourceQuote).toBe('Revisar presupuesto Q3 antes del viernes');

    // Verify ADR-005 OpenRouter ZDR request contract
    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0]?.url).toBe(OPENROUTER_CHAT_COMPLETIONS_URL);
    expect(capturedRequests[0]?.headers.Authorization).toBe(`Bearer ${TEST_OPENROUTER_KEY}`);
    expect(capturedRequests[0]?.body).toMatchObject({
      models: [DEFAULT_PRIMARY_MODEL, DEFAULT_FALLBACK_MODEL],
      provider: {
        zdr: true,
        allow_fallbacks: true,
      },
      temperature: 0.1,
      response_format: { type: 'json_object' },
    });

    // Verify D1 persistence: ai_extractions row + note updated without losing content + settled credit ledger
    const persistedRow = await d1
      .prepare('SELECT * FROM ai_extractions WHERE id = ? AND user_id = ?')
      .bind(parsedExtraction.id, 'user-a')
      .first<Record<string, unknown>>();
    expect(persistedRow).not.toBeNull();
    expect(persistedRow?.status).toBe('completed');
    expect(persistedRow?.input_tokens).toBe(410);
    expect(persistedRow?.output_tokens).toBe(185);
    expect(persistedRow?.credits_charged).toBe(1);

    const updatedNote = await d1
      .prepare('SELECT title, body, summary, ai_status, ai_error_code FROM notes WHERE id = ?')
      .bind('note-1')
      .first<Record<string, unknown>>();
    expect(updatedNote?.title).toBe('Plan semanal');
    expect(updatedNote?.body).toContain('Revisar presupuesto Q3');
    expect(updatedNote?.summary).toBe(samplePayload.summary);
    expect(updatedNote?.ai_status).toBe('ready');
    expect(updatedNote?.ai_error_code).toBeNull();

    const creditsService = createCreditsService(d1);
    const ledger = await creditsService.getCreditLedger('user-a');
    expect(ledger.items).toHaveLength(1);
    expect(ledger.items[0]).toMatchObject({
      actionType: 'text_extract',
      creditsDelta: -1,
      status: 'settled',
      inputTokens: 410,
      outputTokens: 185,
      modelId: DEFAULT_PRIMARY_MODEL,
    });
  });

  it('calculates multimodal credit costs accurately (1 text/reconcile + 2/image + 1/digital PDF)', async () => {
    expect(
      calculateExtractionCredits({ isReconcile: false, imageCount: 0, digitalPdfCount: 0 }),
    ).toEqual({ requiredCredits: 1, actionType: 'text_extract' });
    expect(
      calculateExtractionCredits({ isReconcile: true, imageCount: 0, digitalPdfCount: 0 }),
    ).toEqual({ requiredCredits: 1, actionType: 'reconcile' });
    expect(
      calculateExtractionCredits({ isReconcile: false, imageCount: 2, digitalPdfCount: 1 }),
    ).toEqual({ requiredCredits: 6, actionType: 'image_vision' });
    expect(
      calculateExtractionCredits({ isReconcile: false, imageCount: 0, digitalPdfCount: 2 }),
    ).toEqual({ requiredCredits: 3, actionType: 'pdf_digital' });

    const d1 = openDb();
    await seedUser(d1, 'user-media', 'media@cedar.local');
    await seedNote(d1, {
      id: 'note-media',
      userId: 'user-media',
      body: 'Adjunto foto de recibo y documento PDF.',
    });

    const nowIso = '2026-12-06T12:00:00.000Z';
    await d1
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key, upload_status, created_at, updated_at
         ) VALUES
         ('att-img-1', 'note-media', 'user-media', 'image', 'image/webp', 'receipt1.webp', 12000, 'user-media/note-media/img1.webp', 'uploaded', ?, ?),
         ('att-img-2', 'note-media', 'user-media', 'image', 'image/jpeg', 'receipt2.jpg', 15000, 'user-media/note-media/img2.jpg', 'processed', ?, ?),
         ('att-pdf-1', 'note-media', 'user-media', 'pdf', 'application/pdf', 'spec.pdf', 32000, 'user-media/note-media/spec.pdf', 'uploaded', ?, ?)`,
      )
      .bind(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso)
      .run();

    const pdfBytes = new Uint8Array(32000).fill(0x25);
    const mockAi = createMockWorkersAi({
      toMarkdown: async () => [
        {
          id: 'conv-media-1',
          name: 'spec.pdf',
          mimeType: 'application/pdf',
          format: 'markdown',
          tokens: 120,
          data: '# Spec\nRevisar presupuesto Q3.',
        },
      ],
    });
    const fetchMock: typeof globalThis.fetch = async () =>
      buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));

    const client = createMountedAiApp({
      d1,
      userId: 'user-media',
      fetchMock,
      envOverrides: {
        AI: mockAi,
        MEDIA_BUCKET: createR2BucketWithObjects({
          'user-media/note-media/spec.pdf': pdfBytes,
        }),
      },
    });
    const response = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-media' }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      creditsRemaining: number;
      actionType: string;
      extraction: { creditsCharged: number };
    };
    // 1 base + 2*2 images + 1*1 digital PDF = 6 credits
    expect(body.actionType).toBe('image_vision');
    expect(body.extraction.creditsCharged).toBe(6);
    expect(body.creditsRemaining).toBe(94);
  });

  it('reconciles duplicates against existing tasks, strips hallucinated targetEntityIds, and detects calendar conflicts', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-rec', 'reconcile@cedar.local');
    await seedNote(d1, {
      id: 'note-rec',
      userId: 'user-rec',
      body: 'Revisar presupuesto Q3 urgente.\nComprar café.\nDemo de producto el viernes a las 15:00.',
    });

    const nowIso = '2026-12-06T12:00:00.000Z';
    // Seed existing linked tasks on the note
    await d1
      .prepare(
        `INSERT INTO tasks (id, user_id, title, status, priority, due_at, source_note_id, source_quote, created_at, updated_at)
         VALUES
         ('task-existing-1', 'user-rec', 'Revisar presupuesto Q3', 'todo', 'medium', NULL, 'note-rec', 'Revisar presupuesto Q3', ?, ?),
         ('task-existing-2', 'user-rec', 'Comprar café', 'todo', 'medium', NULL, 'note-rec', 'Comprar café', ?, ?)`,
      )
      .bind(nowIso, nowIso, nowIso, nowIso)
      .run();

    // Seed busy calendar event overlapping 2026-12-11T15:00..16:00Z
    await d1
      .prepare(
        `INSERT INTO calendar_events (id, user_id, title, start_at, end_at, status, created_at, updated_at)
         VALUES ('evt-busy-1', 'user-rec', 'Bloque ocupado', '2026-12-11T15:30:00.000Z', '2026-12-11T16:30:00.000Z', 'confirmed', ?, ?)`,
      )
      .bind(nowIso, nowIso)
      .run();

    // Provider naively returns create for already-existing tasks + invalid targetEntityId + conflictDetected:false
    const naivePayload = {
      suggestedTitle: 'Reconciliación',
      summary: 'Resumen de nota',
      extractedTextFromMedia: null,
      detectedLanguage: 'es',
      tags: [],
      tasks: [
        {
          type: 'task',
          title: 'Revisar presupuesto Q3',
          priority: 'high', // changed priority -> should become 'update' with task-existing-1
          dueAt: null,
          sourceQuote: 'Revisar presupuesto Q3 urgente',
          confidence: 0.9,
          reconciliationAction: 'create',
        },
        {
          type: 'task',
          title: 'Comprar cafe', // diacritic-insensitive duplicate with unchanged priority -> 'noop' with task-existing-2
          priority: 'medium',
          dueAt: null,
          sourceQuote: 'Comprar café',
          confidence: 0.85,
          reconciliationAction: 'create',
        },
        {
          type: 'task',
          title: 'Nueva tarea real',
          priority: 'low',
          dueAt: null,
          sourceQuote: 'Nueva tarea real',
          confidence: 0.8,
          reconciliationAction: 'update',
          targetEntityId: 'task-belonging-to-someone-else', // invalid targetEntityId -> must be stripped & flipped to 'create'
        },
      ],
      events: [
        {
          type: 'event',
          title: 'Demo de producto',
          startAt: '2026-12-11T15:00:00.000Z',
          endAt: '2026-12-11T16:00:00.000Z',
          conflictDetected: false,
          suggestedAlternativeSlot: null,
          sourceQuote: 'Demo de producto el viernes a las 15:00',
          confidence: 0.88,
          reconciliationAction: 'create',
        },
      ],
      inMindItems: [],
    };

    const fetchMock: typeof globalThis.fetch = async () =>
      buildOpenRouterJsonResponse(JSON.stringify(naivePayload));

    const client = createMountedAiApp({ d1, userId: 'user-rec', fetchMock });
    const response = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-rec' }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      actionType: string;
      extraction: { itemsCreated: number; itemsUpdated: number };
      output: ReturnType<typeof reconcileExtractionOutput>;
    };

    expect(body.actionType).toBe('reconcile');
    expect(body.output.tasks).toHaveLength(3);
    expect(body.output.tasks[0]).toMatchObject({
      title: 'Revisar presupuesto Q3',
      reconciliationAction: 'update',
      targetEntityId: 'task-existing-1',
    });
    expect(body.output.tasks[1]).toMatchObject({
      title: 'Comprar cafe',
      reconciliationAction: 'noop',
      targetEntityId: 'task-existing-2',
    });
    expect(body.output.tasks[2]).toMatchObject({
      title: 'Nueva tarea real',
      reconciliationAction: 'create',
    });
    expect(body.output.tasks[2]?.targetEntityId).toBeUndefined();

    // Calendar conflict detected deterministically with suggested slot after busy block
    expect(body.output.events[0]?.conflictDetected).toBe(true);
    expect(body.output.events[0]?.suggestedAlternativeSlot).toEqual({
      startAt: '2026-12-11T16:30:00.000Z',
      endAt: '2026-12-11T17:30:00.000Z',
      source: 'internal',
    });
    // 1 created task + 1 created event = 2 created; 1 updated task = 1 updated
    expect(body.extraction.itemsCreated).toBe(2);
    expect(body.extraction.itemsUpdated).toBe(1);
  });

  it('performs 1 automatic JSON repair retry when first OpenRouter response fails JSON or Zod validation', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-repair', 'repair@cedar.local');
    await seedNote(d1, {
      id: 'note-repair',
      userId: 'user-repair',
      body: 'Revisar presupuesto Q3 antes del viernes.',
    });

    const validPayload = buildSampleExtractionPayload();
    let callCount = 0;
    let secondCallMessages: Array<{ role: string; content: unknown }> = [];

    const fetchMock: typeof globalThis.fetch = async (_input, init) => {
      callCount += 1;
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: unknown }>;
      };
      if (callCount === 1) {
        // Malformed schema: missing sourceQuote and invalid event endAt <= startAt
        return buildOpenRouterJsonResponse(
          JSON.stringify({
            suggestedTitle: 'Bad first attempt',
            summary: 'Broken',
            tags: [],
            tasks: [
              {
                type: 'task',
                title: 'Revisar presupuesto Q3',
                priority: 'urgent-invalid',
                confidence: 0.9,
                reconciliationAction: 'update',
              },
            ],
            events: [
              {
                type: 'event',
                title: 'Invalid range',
                startAt: '2026-12-11T16:00:00.000Z',
                endAt: '2026-12-11T15:00:00.000Z',
                conflictDetected: false,
                sourceQuote: 'quote',
                confidence: 0.8,
                reconciliationAction: 'create',
              },
            ],
            inMindItems: [],
          }),
          { promptTokens: 200, completionTokens: 80, cost: 0.0001 },
        );
      }

      secondCallMessages = body.messages;
      return buildOpenRouterJsonResponse(JSON.stringify(validPayload), {
        promptTokens: 310,
        completionTokens: 150,
        cost: 0.0002,
      });
    };

    const client = createMountedAiApp({ d1, userId: 'user-repair', fetchMock });
    const response = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-repair' }),
    });

    expect(response.status).toBe(200);
    expect(callCount).toBe(2);
    // Repair turn contains assistant error output + explicit schema validation feedback
    expect(secondCallMessages).toHaveLength(4);
    expect(secondCallMessages[2]?.role).toBe('assistant');
    expect(String(secondCallMessages[3]?.content)).toContain('Schema validation errors');

    const json = (await response.json()) as {
      extraction: { id: string; status: string };
      creditsRemaining: number;
    };
    expect(json.extraction.status).toBe('completed');
    expect(json.creditsRemaining).toBe(99);

    // Tokens summed across attempt 1 + repair attempt 2
    const row = await d1
      .prepare('SELECT input_tokens, output_tokens FROM ai_extractions WHERE id = ?')
      .bind(json.extraction.id)
      .first<{ input_tokens: number; output_tokens: number }>();
    expect(row).toEqual({ input_tokens: 510, output_tokens: 230 });
  });

  it('automatically refunds credits on upstream 500 without falling back to heuristics when API key is configured', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-fail', 'fail@cedar.local');
    await seedNote(d1, {
      id: 'note-fail',
      userId: 'user-fail',
      title: 'Nota importante',
      body: 'Contenido crítico que no debe perderse nunca.',
    });

    let fetchCalls = 0;
    const fetchMock: typeof globalThis.fetch = async () => {
      fetchCalls += 1;
      return new Response('Upstream provider unavailable', { status: 500 });
    };

    const client = createMountedAiApp({ d1, userId: 'user-fail', fetchMock });
    const response = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-fail' }),
    });

    expect(response.status).toBe(502);
    expect(fetchCalls).toBe(1);
    const errPayload = ApiErrorResponseSchema.parse(await response.json());
    expect(errPayload.error.code).toBe('INTERNAL_ERROR');
    expect(errPayload.error.details?.refunded).toBe(true);

    // Credits must be fully restored to 100 with compensating refund ledger row
    const creditsService = createCreditsService(d1);
    const summary = await creditsService.getCreditSummary(
      'user-fail',
      new Date('2026-12-06T15:00:00.000Z'),
    );
    expect(summary.totalRemaining).toBe(100);
    expect(summary.monthlyUsed).toBe(0);

    const ledger = await creditsService.getCreditLedger('user-fail');
    expect(ledger.items).toHaveLength(2);
    expect(ledger.items[0]).toMatchObject({
      actionType: 'refund',
      creditsDelta: 1,
      status: 'settled',
    });
    expect(ledger.items[1]).toMatchObject({
      actionType: 'text_extract',
      creditsDelta: -1,
      status: 'refunded',
    });

    // ai_extractions marked refunded and note marked failed with body/title intact
    const extractionRow = await d1
      .prepare('SELECT status, credits_charged, error_code FROM ai_extractions WHERE note_id = ?')
      .bind('note-fail')
      .first<Record<string, unknown>>();
    expect(extractionRow).toEqual({
      status: 'refunded',
      credits_charged: 0,
      error_code: 'INTERNAL_ERROR',
    });

    const noteRow = await d1
      .prepare('SELECT title, body, ai_status, ai_error_code FROM notes WHERE id = ?')
      .bind('note-fail')
      .first<Record<string, unknown>>();
    expect(noteRow).toEqual({
      title: 'Nota importante',
      body: 'Contenido crítico que no debe perderse nunca.',
      ai_status: 'failed',
      ai_error_code: 'INTERNAL_ERROR',
    });
  });

  it('refunds credits when both initial response and repair retry remain invalid JSON', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-bad-json', 'badjson@cedar.local');
    await seedNote(d1, {
      id: 'note-bad-json',
      userId: 'user-bad-json',
      body: 'Enviar reporte mensual hoy.',
    });

    let calls = 0;
    const fetchMock: typeof globalThis.fetch = async () => {
      calls += 1;
      return buildOpenRouterJsonResponse('not valid json { broken');
    };

    const client = createMountedAiApp({ d1, userId: 'user-bad-json', fetchMock });
    const response = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-bad-json' }),
    });

    expect(response.status).toBe(502);
    expect(calls).toBe(2);

    const creditsService = createCreditsService(d1);
    const summary = await creditsService.getCreditSummary(
      'user-bad-json',
      new Date('2026-12-06T15:00:00.000Z'),
    );
    expect(summary.totalRemaining).toBe(100);
  });

  it('returns 402 INSUFFICIENT_CREDITS, marks note quota_blocked, and preserves 100% of note content', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-broke', 'broke@cedar.local');
    await seedNote(d1, {
      id: 'note-precious',
      userId: 'user-broke',
      title: 'Ideas clave de producto',
      body: 'Nunca perder este texto cuando se agoten los créditos.',
      transcript: 'Transcripción íntegra de voz.',
    });

    const creditsService = createCreditsService(d1);
    const fixedNow = new Date('2026-12-06T15:00:00.000Z');
    await creditsService.ensureUserBillingState('user-broke', fixedNow);
    await d1
      .prepare('UPDATE credit_balances SET monthly_used = 100, topup_balance = 0 WHERE user_id = ?')
      .bind('user-broke')
      .run();

    let upstreamCalled = false;
    const fetchMock: typeof globalThis.fetch = async () => {
      upstreamCalled = true;
      return buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));
    };

    const client = createMountedAiApp({
      d1,
      userId: 'user-broke',
      fetchMock,
      now: () => fixedNow,
    });

    const response = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-precious' }),
    });

    expect(response.status).toBe(402);
    expect(upstreamCalled).toBe(false);

    const errorBody = ApiErrorResponseSchema.parse(await response.json());
    expect(errorBody.error.code).toBe('INSUFFICIENT_CREDITS');

    const persistedNote = await d1
      .prepare('SELECT title, body, transcript, ai_status, ai_error_code FROM notes WHERE id = ?')
      .bind('note-precious')
      .first<Record<string, unknown>>();
    expect(persistedNote).toEqual({
      title: 'Ideas clave de producto',
      body: 'Nunca perder este texto cuando se agoten los créditos.',
      transcript: 'Transcripción íntegra de voz.',
      ai_status: 'quota_blocked',
      ai_error_code: 'INSUFFICIENT_CREDITS',
    });
  });

  it('uses heuristicExtractFromText ONLY when OPENROUTER_API_KEY is missing in local dev', async () => {
    const directHeuristic = heuristicExtractFromText(
      '- [ ] Enviar propuesta comercial hoy urgente #ventas\nReunión con diseño mañana a las 10:30\nEn mente: explorar automatización de reportes',
      { locale: 'es', now: new Date('2026-12-06T12:00:00.000Z') },
    );
    expect(AiExtractionOutputSchema.parse(directHeuristic).tasks).toHaveLength(1);
    expect(directHeuristic.tasks[0]?.priority).toBe('high');
    expect(directHeuristic.events).toHaveLength(1);
    expect(directHeuristic.inMindItems).toHaveLength(1);
    expect(directHeuristic.tags.map((t) => t.slug)).toEqual(['ventas']);

    const d1 = openDb();
    await seedUser(d1, 'user-dev', 'localdev@cedar.local');
    await seedNote(d1, {
      id: 'note-dev',
      userId: 'user-dev',
      body: '- [ ] Preparar agenda del lunes #equipo\nReunión semanal mañana a las 11:00',
    });

    const devClient = createMountedAiApp({
      d1,
      userId: 'user-dev',
      envOverrides: { OPENROUTER_API_KEY: '', APP_ENV: 'development' },
    });

    const devRes = await devClient.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-dev' }),
    });
    expect(devRes.status).toBe(200);
    const devJson = (await devRes.json()) as {
      extraction: { modelId: string };
      output: { tasks: unknown[]; events: unknown[] };
      creditsRemaining: number;
    };
    expect(devJson.extraction.modelId).toBe(LOCAL_HEURISTIC_MODEL_ID);
    expect(devJson.output.tasks).toHaveLength(1);
    expect(devJson.output.events).toHaveLength(1);
    expect(devJson.creditsRemaining).toBe(99);

    // Production with missing OPENROUTER_API_KEY must NOT fall back to heuristics
    const prodClient = createMountedAiApp({
      d1,
      userId: 'user-dev',
      envOverrides: { OPENROUTER_API_KEY: '', APP_ENV: 'production' },
    });
    const prodRes = await prodClient.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-dev' }),
    });
    expect(prodRes.status).toBe(500);
  });

  it('supports POST /v1/ai/quick-action across make_task, extract_subtasks, summarize, and clarify with 1-credit flow and refund on failure', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-qa', 'quick@cedar.local');
    await seedNote(d1, {
      id: 'note-qa',
      userId: 'user-qa',
      body: 'Preparar lanzamiento: revisar QA, actualizar documentación y publicar notas de versión.',
    });

    let shouldFail = false;
    const fetchMock: typeof globalThis.fetch = async (_input, init) => {
      if (shouldFail) {
        return new Response('Upstream failure', { status: 503 });
      }
      const parsed = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      const userPayload = JSON.parse(parsed.messages[1]?.content ?? '{}') as {
        action: 'make_task' | 'extract_subtasks' | 'summarize' | 'clarify';
        text: string;
      };

      switch (userPayload.action) {
        case 'make_task':
          return buildOpenRouterJsonResponse(
            JSON.stringify({
              action: 'make_task',
              summary: 'Preparar lanzamiento',
              clarifiedText: null,
              task: {
                type: 'task',
                title: 'Preparar lanzamiento',
                description: 'Coordinar QA y documentación',
                priority: 'high',
                dueAt: null,
                estimatedMinutes: 60,
                subtasks: ['Revisar QA', 'Actualizar documentación'],
                sourceQuote: userPayload.text,
                confidence: 0.92,
                reconciliationAction: 'create',
              },
              subtasks: ['Revisar QA', 'Actualizar documentación'],
            }),
          );
        case 'extract_subtasks':
          return buildOpenRouterJsonResponse(
            JSON.stringify({
              action: 'extract_subtasks',
              summary: '3 subtareas',
              clarifiedText: null,
              task: null,
              subtasks: ['Revisar QA', 'Actualizar documentación', 'Publicar notas de versión'],
            }),
          );
        case 'summarize':
          return buildOpenRouterJsonResponse(
            JSON.stringify({
              action: 'summarize',
              summary: 'Lista breve para cerrar el lanzamiento.',
              clarifiedText: null,
              task: null,
              subtasks: [],
            }),
          );
        case 'clarify':
          return buildOpenRouterJsonResponse(
            JSON.stringify({
              action: 'clarify',
              summary: 'Texto clarificado',
              clarifiedText:
                'Para completar el lanzamiento debemos validar QA, actualizar la documentación y publicar las notas de versión.',
              task: null,
              subtasks: [],
            }),
          );
      }
    };

    const client = createMountedAiApp({ d1, userId: 'user-qa', fetchMock });

    // 1. make_task linked to note-qa (logs ai_extractions row)
    const makeTaskRes = await client.request('/v1/ai/quick-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'make_task',
        text: 'Preparar lanzamiento: revisar QA y actualizar documentación',
        noteId: 'note-qa',
        locale: 'es',
      }),
    });
    expect(makeTaskRes.status).toBe(200);
    const makeTaskJson = (await makeTaskRes.json()) as {
      action: string;
      output: unknown;
      creditsCharged: number;
      creditsRemaining: number;
      extraction: unknown;
    };
    const parsedTaskOut = QuickActionOutputSchema.parse(makeTaskJson.output);
    expect(parsedTaskOut.task?.title).toBe('Preparar lanzamiento');
    expect(makeTaskJson.creditsCharged).toBe(1);
    expect(makeTaskJson.creditsRemaining).toBe(99);
    expect(AiActivityEntrySchema.parse(makeTaskJson.extraction).noteId).toBe('note-qa');

    // 2. extract_subtasks without noteId
    const subtasksRes = await client.request('/v1/ai/quick-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'extract_subtasks',
        text: 'Revisar QA, actualizar documentación y publicar notas de versión',
      }),
    });
    expect(subtasksRes.status).toBe(200);
    const subtasksJson = (await subtasksRes.json()) as {
      output: { subtasks: string[] };
      creditsRemaining: number;
      extraction: unknown;
    };
    expect(subtasksJson.output.subtasks).toHaveLength(3);
    expect(subtasksJson.creditsRemaining).toBe(98);
    expect(subtasksJson.extraction).toBeNull();

    // 3. summarize
    const summarizeRes = await client.request('/v1/ai/quick-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'summarize',
        text: 'Revisar QA, actualizar documentación y publicar notas de versión',
      }),
    });
    expect(summarizeRes.status).toBe(200);
    const summarizeJson = (await summarizeRes.json()) as {
      output: { summary: string };
      creditsRemaining: number;
    };
    expect(summarizeJson.output.summary).toContain('lanzamiento');
    expect(summarizeJson.creditsRemaining).toBe(97);

    // 4. clarify
    const clarifyRes = await client.request('/v1/ai/quick-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'clarify',
        text: 'lanzar cosa qa docs notas',
      }),
    });
    expect(clarifyRes.status).toBe(200);
    const clarifyJson = (await clarifyRes.json()) as {
      output: { clarifiedText: string };
      creditsRemaining: number;
    };
    expect(clarifyJson.output.clarifiedText).toContain('validar QA');
    expect(clarifyJson.creditsRemaining).toBe(96);

    // 5. Failure on quick-action automatically refunds the reserved credit (remains 96!)
    shouldFail = true;
    const failedRes = await client.request('/v1/ai/quick-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'summarize',
        text: 'Texto que fallará en upstream',
        noteId: 'note-qa',
      }),
    });
    expect(failedRes.status).toBe(502);

    const creditsService = createCreditsService(d1);
    const summary = await creditsService.getCreditSummary(
      'user-qa',
      new Date('2026-12-06T15:00:00.000Z'),
    );
    expect(summary.totalRemaining).toBe(96);
  });

  it('serves GET /v1/ai/activity filtered by noteId and limit with strict query validation', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-act', 'activity@cedar.local');
    await seedNote(d1, { id: 'note-1', userId: 'user-act', body: 'Primera nota de prueba.' });
    await seedNote(d1, { id: 'note-2', userId: 'user-act', body: 'Segunda nota de prueba.' });

    let tick = 0;
    const fetchMock: typeof globalThis.fetch = async () =>
      buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));

    const client = createMountedAiApp({
      d1,
      userId: 'user-act',
      fetchMock,
      now: () => {
        tick += 1;
        return new Date(`2026-12-06T15:00:${String(tick).padStart(2, '0')}.000Z`);
      },
    });

    await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-1' }),
    });
    await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-2' }),
    });
    await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-1', forceReanalyze: true }),
    });

    const allRes = await client.request('/v1/ai/activity');
    expect(allRes.status).toBe(200);
    const allJson = (await allRes.json()) as { items: unknown[] };
    expect(allJson.items).toHaveLength(3);
    const parsedAll = allJson.items.map((item) => AiActivityEntrySchema.parse(item));
    // Ordered newest first
    expect(parsedAll.map((item) => item.noteId)).toEqual(['note-1', 'note-2', 'note-1']);

    const filteredRes = await client.request('/v1/ai/activity?noteId=note-2');
    expect(filteredRes.status).toBe(200);
    const filteredJson = (await filteredRes.json()) as { items: unknown[] };
    expect(filteredJson.items).toHaveLength(1);
    expect(AiActivityEntrySchema.parse(filteredJson.items[0]).noteId).toBe('note-2');

    const limitedRes = await client.request('/v1/ai/activity?limit=1');
    expect(limitedRes.status).toBe(200);
    const limitedJson = (await limitedRes.json()) as { items: unknown[] };
    expect(limitedJson.items).toHaveLength(1);

    const badLimitRes = await client.request('/v1/ai/activity?limit=0');
    expect(badLimitRes.status).toBe(400);
    expect(ApiErrorResponseSchema.parse(await badLimitRes.json()).error.code).toBe(
      'VALIDATION_ERROR',
    );
  });

  it('sends multimodal image_url payloads from R2 and repairs syntax-malformed JSON on retry', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-vision', 'vision@cedar.local');
    await seedNote(d1, {
      id: 'note-vision',
      userId: 'user-vision',
      body: 'Ver ticket adjunto.',
    });

    const nowIso = '2026-12-06T12:00:00.000Z';
    const r2Key = 'user-vision/note-vision/ticket.webp';
    const sampleBytes = new Uint8Array([82, 73, 70, 70, 12, 0, 0, 0]);
    await d1
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key, upload_status, created_at, updated_at
         ) VALUES ('att-vis-1', 'note-vision', 'user-vision', 'image', 'image/webp', 'ticket.webp', ?, ?, 'uploaded', ?, ?)`,
      )
      .bind(sampleBytes.byteLength, r2Key, nowIso, nowIso)
      .run();

    const mockBucket = {
      ...createNoopR2Bucket(),
      get: async (key: string) =>
        key === r2Key
          ? ({
              arrayBuffer: async () => sampleBytes.buffer.slice(0),
            } as unknown as R2ObjectBody)
          : null,
    } as unknown as R2Bucket;

    let calls = 0;
    let firstUserContent: unknown = null;
    const fetchMock: typeof globalThis.fetch = async (_input, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: unknown }>;
      };
      if (calls === 1) {
        firstUserContent = body.messages[1]?.content;
        // Syntax-malformed JSON on attempt 1
        return buildOpenRouterJsonResponse('{"suggestedTitle": "Broken"');
      }
      return buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));
    };

    const client = createMountedAiApp({
      d1,
      userId: 'user-vision',
      envOverrides: { MEDIA_BUCKET: mockBucket },
      fetchMock,
    });

    const res = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-vision' }),
    });

    expect(res.status).toBe(200);
    expect(calls).toBe(2);
    expect(Array.isArray(firstUserContent)).toBe(true);
    const parts = firstUserContent as Array<{ type: string; image_url?: { url: string } }>;
    expect(
      parts.some(
        (p) => p.type === 'image_url' && p.image_url?.url.startsWith('data:image/webp;base64,'),
      ),
    ).toBe(true);
    const json = (await res.json()) as { creditsRemaining: number; actionType: string };
    // 1 text base + 2 image vision = 3 credits
    expect(json.actionType).toBe('image_vision');
    expect(json.creditsRemaining).toBe(97);
  });

  it('handles 402 INSUFFICIENT_CREDITS on quick-action, local dev quick-action heuristics, and 400 validation errors', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-qa-edge', 'qaedge@cedar.local');
    await seedNote(d1, {
      id: 'note-qa-edge',
      userId: 'user-qa-edge',
      title: 'Notas críticas',
      body: 'No perder jamás el contenido original.',
    });

    // Local dev heuristic quick actions work cleanly when OPENROUTER_API_KEY is empty
    const devClient = createMountedAiApp({
      d1,
      userId: 'user-qa-edge',
      envOverrides: { OPENROUTER_API_KEY: '', APP_ENV: 'development' },
    });

    for (const action of ['make_task', 'extract_subtasks', 'summarize', 'clarify'] as const) {
      const res = await devClient.request('/v1/ai/quick-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          text: 'Revisar facturas pendientes y confirmar pago con contabilidad hoy.',
          locale: 'es',
        }),
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as { output: unknown };
      expect(QuickActionOutputSchema.parse(data.output).action).toBe(action);
    }

    // Malformed JSON and invalid schema payloads return 400 VALIDATION_ERROR
    const badJsonExtract = await devClient.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    expect(badJsonExtract.status).toBe(400);
    expect(ApiErrorResponseSchema.parse(await badJsonExtract.json()).error.code).toBe(
      'VALIDATION_ERROR',
    );

    const badQuickAction = await devClient.request('/v1/ai/quick-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'unknown_action', text: '' }),
    });
    expect(badQuickAction.status).toBe(400);
    expect(ApiErrorResponseSchema.parse(await badQuickAction.json()).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // Drain remaining credits and verify quick-action returns 402 + marks linked note quota_blocked
    await d1
      .prepare('UPDATE credit_balances SET monthly_used = 100, topup_balance = 0 WHERE user_id = ?')
      .bind('user-qa-edge')
      .run();

    const blockedRes = await devClient.request('/v1/ai/quick-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'summarize',
        text: 'Resumen bloqueado por cuota',
        noteId: 'note-qa-edge',
      }),
    });
    expect(blockedRes.status).toBe(402);
    expect(ApiErrorResponseSchema.parse(await blockedRes.json()).error.code).toBe(
      'INSUFFICIENT_CREDITS',
    );

    const noteRow = await d1
      .prepare('SELECT title, body, ai_status, ai_error_code FROM notes WHERE id = ?')
      .bind('note-qa-edge')
      .first<Record<string, unknown>>();
    expect(noteRow).toEqual({
      title: 'Notas críticas',
      body: 'No perder jamás el contenido original.',
      ai_status: 'quota_blocked',
      ai_error_code: 'INSUFFICIENT_CREDITS',
    });
  });

  it('refunds reserved credits with zero leaked reservations on post-reservation D1 failures in extractNoteWithAi and runQuickAction', async () => {
    function createFaultInjectingD1(
      base: D1Database,
      shouldFailQuery: (sql: string) => boolean,
    ): D1Database {
      const failingStatements = new WeakSet<D1PreparedStatement>();

      const wrapPrepared = (stmt: D1PreparedStatement): D1PreparedStatement => {
        const wrapped: D1PreparedStatement = {
          bind(...values: unknown[]) {
            return wrapPrepared(stmt.bind(...values));
          },
          first: (() =>
            Promise.reject(
              new Error('Simulated transient D1 failure'),
            )) as D1PreparedStatement['first'],
          run: () => Promise.reject(new Error('Simulated transient D1 failure')),
          all: () => Promise.reject(new Error('Simulated transient D1 failure')),
          raw: (() =>
            Promise.reject(
              new Error('Simulated transient D1 failure'),
            )) as D1PreparedStatement['raw'],
        };
        failingStatements.add(wrapped);
        return wrapped;
      };

      return {
        prepare(query: string) {
          const underlying = base.prepare(query);
          return shouldFailQuery(query) ? wrapPrepared(underlying) : underlying;
        },
        async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
          if (statements.some((stmt) => failingStatements.has(stmt))) {
            throw new Error('Simulated transient D1 batch failure');
          }
          return base.batch<T>(statements);
        },
        exec: (query: string) => base.exec(query),
        dump: () => base.dump(),
        withSession: (constraintOrBookmark?: string) => base.withSession(constraintOrBookmark),
      };
    }

    const fixedNow = new Date('2026-12-06T15:00:00.000Z');
    const fetchMock: typeof globalThis.fetch = async () =>
      buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));

    // Case 1: D1 fails during initial INSERT INTO ai_extractions (after reserveCredits, before provider)
    const d1InsertFail = openDb();
    await seedUser(d1InsertFail, 'user-d1-insert', 'd1insert@cedar.local');
    await seedNote(d1InsertFail, {
      id: 'note-d1-insert',
      userId: 'user-d1-insert',
      body: 'Revisar facturas antes del cierre.',
    });

    let insertFailedOnce = false;
    const faultyInsertDb = createFaultInjectingD1(d1InsertFail, (sql) => {
      if (!insertFailedOnce && /INSERT INTO ai_extractions/i.test(sql)) {
        insertFailedOnce = true;
        return true;
      }
      return false;
    });

    const insertFailClient = createMountedAiApp({
      d1: d1InsertFail,
      userId: 'user-d1-insert',
      envOverrides: { DB: faultyInsertDb },
      fetchMock,
      now: () => fixedNow,
    });

    const insertFailRes = await insertFailClient.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-d1-insert' }),
    });
    expect(insertFailRes.status).toBe(502);
    const insertFailBody = ApiErrorResponseSchema.parse(await insertFailRes.json());
    expect(insertFailBody.error.details?.refunded).toBe(true);

    const creditsInsert = createCreditsService(d1InsertFail);
    const summaryInsert = await creditsInsert.getCreditSummary('user-d1-insert', fixedNow);
    expect(summaryInsert.totalRemaining).toBe(100);
    expect(summaryInsert.monthlyUsed).toBe(0);
    const ledgerInsert = await creditsInsert.getCreditLedger('user-d1-insert');
    expect(ledgerInsert.items.filter((entry) => entry.status === 'reserved')).toHaveLength(0);
    expect(ledgerInsert.items).toHaveLength(2);

    const noteAfterInsertFail = await d1InsertFail
      .prepare('SELECT ai_status, ai_error_code, body FROM notes WHERE id = ?')
      .bind('note-d1-insert')
      .first<Record<string, unknown>>();
    expect(noteAfterInsertFail).toEqual({
      ai_status: 'failed',
      ai_error_code: 'INTERNAL_ERROR',
      body: 'Revisar facturas antes del cierre.',
    });

    // Case 2: D1 fails during completion UPDATE ai_extractions (after provider succeeded, before settleCredits)
    const d1CompleteFail = openDb();
    await seedUser(d1CompleteFail, 'user-d1-complete', 'd1complete@cedar.local');
    await seedNote(d1CompleteFail, {
      id: 'note-d1-complete',
      userId: 'user-d1-complete',
      body: 'Enviar contrato actualizado hoy.',
    });

    let completeFailedOnce = false;
    const faultyCompleteDb = createFaultInjectingD1(d1CompleteFail, (sql) => {
      if (
        !completeFailedOnce &&
        /UPDATE ai_extractions[\s\S]*SET status = 'completed'/i.test(sql)
      ) {
        completeFailedOnce = true;
        return true;
      }
      return false;
    });

    const completeFailClient = createMountedAiApp({
      d1: d1CompleteFail,
      userId: 'user-d1-complete',
      envOverrides: { DB: faultyCompleteDb },
      fetchMock,
      now: () => fixedNow,
    });

    const completeFailRes = await completeFailClient.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-d1-complete' }),
    });
    expect(completeFailRes.status).toBe(502);
    const completeFailBody = ApiErrorResponseSchema.parse(await completeFailRes.json());
    expect(completeFailBody.error.details?.refunded).toBe(true);

    const creditsComplete = createCreditsService(d1CompleteFail);
    const summaryComplete = await creditsComplete.getCreditSummary('user-d1-complete', fixedNow);
    expect(summaryComplete.totalRemaining).toBe(100);
    const ledgerComplete = await creditsComplete.getCreditLedger('user-d1-complete');
    expect(ledgerComplete.items.filter((entry) => entry.status === 'reserved')).toHaveLength(0);

    const extractionAfterCompleteFail = await d1CompleteFail
      .prepare('SELECT status, credits_charged, error_code FROM ai_extractions WHERE note_id = ?')
      .bind('note-d1-complete')
      .first<Record<string, unknown>>();
    expect(extractionAfterCompleteFail).toEqual({
      status: 'refunded',
      credits_charged: 0,
      error_code: 'INTERNAL_ERROR',
    });

    // Case 3: D1 fails during INSERT INTO ai_extractions in runQuickAction (with noteId)
    const d1QaFail = openDb();
    await seedUser(d1QaFail, 'user-d1-qa', 'd1qa@cedar.local');
    await seedNote(d1QaFail, {
      id: 'note-d1-qa',
      userId: 'user-d1-qa',
      body: 'Preparar demo de sprint.',
    });

    let qaInsertFailedOnce = false;
    const faultyQaDb = createFaultInjectingD1(d1QaFail, (sql) => {
      if (!qaInsertFailedOnce && /INSERT INTO ai_extractions/i.test(sql)) {
        qaInsertFailedOnce = true;
        return true;
      }
      return false;
    });

    const qaFailClient = createMountedAiApp({
      d1: d1QaFail,
      userId: 'user-d1-qa',
      envOverrides: { DB: faultyQaDb, OPENROUTER_API_KEY: '', APP_ENV: 'development' },
      now: () => fixedNow,
    });

    const qaFailRes = await qaFailClient.request('/v1/ai/quick-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'summarize',
        text: 'Preparar demo de sprint.',
        noteId: 'note-d1-qa',
      }),
    });
    expect(qaFailRes.status).toBe(502);
    const qaFailBody = ApiErrorResponseSchema.parse(await qaFailRes.json());
    expect(qaFailBody.error.details?.refunded).toBe(true);

    const creditsQa = createCreditsService(d1QaFail);
    const summaryQa = await creditsQa.getCreditSummary('user-d1-qa', fixedNow);
    expect(summaryQa.totalRemaining).toBe(100);
    const ledgerQa = await creditsQa.getCreditLedger('user-d1-qa');
    expect(ledgerQa.items.filter((entry) => entry.status === 'reserved')).toHaveLength(0);
    expect(ledgerQa.items).toHaveLength(2);
  });

  it('enforces real BetterAuth requireAuth middleware and strict User A vs User B isolation', async () => {
    const d1 = openDb();
    const fetchMock: typeof globalThis.fetch = async () =>
      buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));

    // Mount real BetterAuth routes + standalone createAiRoutes() (no fake userId middleware!)
    const app = new Hono<AppContextEnv>();
    app.use('*', async (c, next) => {
      c.set('requestId', 'req-isolation-test');
      await next();
    });
    app.route('/api/auth', createAuthRoutes());
    app.route(
      '/v1/ai',
      createAiRoutes({
        fetch: fetchMock,
        now: () => new Date('2026-12-06T15:00:00.000Z'),
      }),
    );

    const env = createTestEnv(d1);
    const send = (path: string, init?: RequestInit) =>
      app.fetch(new Request(`http://localhost${path}`, init), env);

    // 1. Unauthenticated requests rejected with 401 by real requireAuth
    for (const [method, path, body] of [
      ['POST', '/v1/ai/extract', JSON.stringify({ noteId: 'note-a' })],
      ['POST', '/v1/ai/quick-action', JSON.stringify({ action: 'summarize', text: 'Hola' })],
      ['GET', '/v1/ai/activity', undefined],
    ] as const) {
      const res = await send(path, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body,
      });
      expect(res.status).toBe(401);
      expect(ApiErrorResponseSchema.parse(await res.json()).error.code).toBe('UNAUTHORIZED');
    }

    // 2. Register User A and User B via real BetterAuth to obtain genuine session cookies
    const signUpA = await send('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Alice Cedar',
        email: 'alice.iso@cedar.local',
        password: 'CedarPassword123!',
      }),
    });
    expect(signUpA.status).toBe(200);
    const cookieA = toCookieHeader(extractSetCookies(signUpA));
    const userAId = ((await signUpA.json()) as { user: { id: string } }).user.id;

    const signUpB = await send('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bob Cedar',
        email: 'bob.iso@cedar.local',
        password: 'CedarPassword123!',
      }),
    });
    expect(signUpB.status).toBe(200);
    const cookieB = toCookieHeader(extractSetCookies(signUpB));
    const userBId = ((await signUpB.json()) as { user: { id: string } }).user.id;

    await seedNote(d1, {
      id: 'note-secret-a',
      userId: userAId,
      title: 'Privado de Alice',
      body: 'Revisar presupuesto Q3 antes del viernes.',
    });

    // User A extracts their own note successfully
    const extractA = await send('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ noteId: 'note-secret-a' }),
    });
    expect(extractA.status).toBe(200);

    // User B tries to extract User A's note -> 404 NOT_FOUND, 0 credits spent by User B
    const crossExtractB = await send('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieB },
      body: JSON.stringify({ noteId: 'note-secret-a' }),
    });
    expect(crossExtractB.status).toBe(404);
    expect(ApiErrorResponseSchema.parse(await crossExtractB.json()).error.code).toBe('NOT_FOUND');

    // User B tries quick-action referencing User A's noteId -> 404 NOT_FOUND
    const crossQuickB = await send('/v1/ai/quick-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieB },
      body: JSON.stringify({
        action: 'summarize',
        text: 'Intento cruzado',
        noteId: 'note-secret-a',
      }),
    });
    expect(crossQuickB.status).toBe(404);

    // User B queries activity (globally and with User A's noteId) -> zero rows leaked
    const activityBAll = await send('/v1/ai/activity', { headers: { Cookie: cookieB } });
    expect(activityBAll.status).toBe(200);
    expect(((await activityBAll.json()) as { items: unknown[] }).items).toEqual([]);

    const activityBCross = await send('/v1/ai/activity?noteId=note-secret-a', {
      headers: { Cookie: cookieB },
    });
    expect(activityBCross.status).toBe(200);
    expect(((await activityBCross.json()) as { items: unknown[] }).items).toEqual([]);

    // User B's credits untouched (still 100)
    const creditsService = createCreditsService(d1);
    const summaryB = await creditsService.getCreditSummary(
      userBId,
      new Date('2026-12-06T15:00:00.000Z'),
    );
    expect(summaryB.totalRemaining).toBe(100);

    // User A still sees their 1 extraction
    const activityA = await send('/v1/ai/activity', { headers: { Cookie: cookieA } });
    expect(activityA.status).toBe(200);
    expect(((await activityA.json()) as { items: unknown[] }).items).toHaveLength(1);
  });

  it('routes OpenRouter requests through AI_GATEWAY_URL with normalized /chat/completions and zdr: true', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-gw', 'gateway@cedar.local');
    await seedNote(d1, {
      id: 'note-gw',
      userId: 'user-gw',
      title: 'Gateway test',
      body: 'Revisar presupuesto Q3 antes del viernes.',
    });

    const captured: Array<{ url: string; body: unknown }> = [];
    const fetchMock: typeof globalThis.fetch = async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      captured.push({ url, body });
      return buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));
    };

    // 1. Trailing slash without /chat/completions -> normalized and appended
    const gatewayClient = createMountedAiApp({
      d1,
      userId: 'user-gw',
      envOverrides: {
        AI_GATEWAY_URL: 'https://gateway.ai.cloudflare.com/v1/acct-001/cedar-gw/openrouter/',
      },
      fetchMock,
    });
    const res1 = await gatewayClient.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-gw' }),
    });
    expect(res1.status).toBe(200);
    expect(captured[0]?.url).toBe(
      'https://gateway.ai.cloudflare.com/v1/acct-001/cedar-gw/openrouter/chat/completions',
    );
    expect(captured[0]?.body).toMatchObject({
      provider: {
        zdr: true,
        allow_fallbacks: true,
      },
    });

    // 2. Gateway URL already ending with /chat/completions/ -> deduplicated trailing slash, no double suffix
    const gatewayFullClient = createMountedAiApp({
      d1,
      userId: 'user-gw',
      envOverrides: {
        AI_GATEWAY_URL:
          'https://gateway.ai.cloudflare.com/v1/acct-001/cedar-gw/openrouter/chat/completions/',
      },
      fetchMock: async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        captured.push({ url, body });
        return buildOpenRouterJsonResponse(
          JSON.stringify({
            action: 'summarize',
            summary: 'Resumen breve.',
            clarifiedText: null,
            task: null,
            subtasks: [],
          }),
        );
      },
    });
    const res2 = await gatewayFullClient.request('/v1/ai/quick-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'summarize',
        text: 'Revisar presupuesto Q3 antes del viernes.',
      }),
    });
    expect(res2.status).toBe(200);
    expect(captured[1]?.url).toBe(
      'https://gateway.ai.cloudflare.com/v1/acct-001/cedar-gw/openrouter/chat/completions',
    );
    expect(captured[1]?.body).toMatchObject({
      provider: {
        zdr: true,
        allow_fallbacks: true,
      },
    });

    // 3. Explicit deps.openRouterEndpointUrl takes precedence over env.AI_GATEWAY_URL
    const explicitClient = createMountedAiApp({
      d1,
      userId: 'user-gw',
      envOverrides: {
        AI_GATEWAY_URL: 'https://gateway.ai.cloudflare.com/v1/acct-001/cedar-gw/openrouter',
      },
      openRouterEndpointUrl: 'https://override.cedar.local/v1/chat/completions',
      fetchMock,
    });
    const res3 = await explicitClient.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-gw', forceReanalyze: true }),
    });
    expect(res3.status).toBe(200);
    expect(captured[2]?.url).toBe('https://override.cedar.local/v1/chat/completions');
    expect(captured[2]?.body).toMatchObject({
      provider: {
        zdr: true,
        allow_fallbacks: true,
      },
    });
  });

  it('transcribes uploaded audio via Workers AI Whisper, charges exact voice minutes, and never double-charges STT on re-analyze', async () => {
    expect(
      calculateExtractionCredits({
        isReconcile: false,
        imageCount: 0,
        digitalPdfCount: 0,
        unprocessedAudioMinutes: 3,
      }),
    ).toEqual({ requiredCredits: 4, actionType: 'voice_stt' });
    expect(
      calculateExtractionCredits({
        isReconcile: false,
        imageCount: 1,
        digitalPdfCount: 0,
        unprocessedAudioMinutes: 2,
      }),
    ).toEqual({ requiredCredits: 5, actionType: 'image_vision' });
    expect(
      calculateExtractionCredits({
        isReconcile: false,
        imageCount: 0,
        digitalPdfCount: 1,
        unprocessedAudioMinutes: 2,
      }),
    ).toEqual({ requiredCredits: 4, actionType: 'pdf_digital' });

    const d1 = openDb();
    await seedUser(d1, 'user-voice', 'voice@cedar.local');
    await seedNote(d1, {
      id: 'note-voice',
      userId: 'user-voice',
      title: 'Nota de voz',
      body: '',
      transcript: null,
    });

    const nowIso = '2026-12-06T12:00:00.000Z';
    const audioR2Key = 'user-voice/note-voice/memo.webm';
    const audioBytes = new Uint8Array([26, 69, 223, 163, 65, 66, 67, 68]);
    const expectedBase64 = btoa(String.fromCharCode(...audioBytes));

    // 125 seconds -> ceil(125 / 60) = 3 minutes -> 3 voice STT credits + 1 base = 4 credits
    await d1
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key,
           upload_status, duration_seconds, created_at, updated_at
         ) VALUES (
           'att-audio-1', 'note-voice', 'user-voice', 'audio', 'audio/webm', 'memo.webm', ?, ?,
           'uploaded', 125, ?, ?
         )`,
      )
      .bind(audioBytes.byteLength, audioR2Key, nowIso, nowIso)
      .run();

    const aiRunSpy = vi.fn(async (_model: string, _inputs: Record<string, unknown>) => ({
      text: '   Revisar presupuesto Q3 antes del viernes y coordinar demo.   ',
      transcription_info: { duration: 125, language: 'es' },
    }));
    const mockAi = createMockWorkersAi({ run: aiRunSpy });
    const mockBucket = createR2BucketWithObjects({ [audioR2Key]: audioBytes });

    const capturedTranscripts: Array<string | null> = [];
    const fetchMock: typeof globalThis.fetch = async (_input, init) => {
      const payload = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      const userContext = JSON.parse(payload.messages[1]?.content ?? '{}') as {
        note: { transcript: string | null };
      };
      capturedTranscripts.push(userContext.note.transcript);
      return buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));
    };

    const client = createMountedAiApp({
      d1,
      userId: 'user-voice',
      envOverrides: { MEDIA_BUCKET: mockBucket, AI: mockAi },
      fetchMock,
    });

    // Run 1: transcribes audio, persists notes.transcript + attachment status, charges 1 base + 3 voice = 4 credits
    const firstRes = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-voice' }),
    });
    expect(firstRes.status).toBe(200);
    const firstJson = (await firstRes.json()) as {
      actionType: string;
      creditsRemaining: number;
      extraction: { creditsCharged: number };
    };
    expect(firstJson.actionType).toBe('voice_stt');
    expect(firstJson.extraction.creditsCharged).toBe(4);
    expect(firstJson.creditsRemaining).toBe(96);

    expect(aiRunSpy).toHaveBeenCalledTimes(1);
    expect(aiRunSpy).toHaveBeenCalledWith('@cf/openai/whisper-large-v3-turbo', {
      audio: expectedBase64,
      task: 'transcribe',
    });
    expect(capturedTranscripts[0]).toBe(
      'Revisar presupuesto Q3 antes del viernes y coordinar demo.',
    );

    const persistedNote = await d1
      .prepare('SELECT transcript, ai_status FROM notes WHERE id = ?')
      .bind('note-voice')
      .first<Record<string, unknown>>();
    expect(persistedNote).toEqual({
      transcript: 'Revisar presupuesto Q3 antes del viernes y coordinar demo.',
      ai_status: 'ready',
    });

    const persistedAttachment = await d1
      .prepare('SELECT upload_status, extracted_text FROM note_attachments WHERE id = ?')
      .bind('att-audio-1')
      .first<Record<string, unknown>>();
    expect(persistedAttachment).toEqual({
      upload_status: 'processed',
      extracted_text: 'Revisar presupuesto Q3 antes del viernes y coordinar demo.',
    });

    const creditsService = createCreditsService(d1);
    const ledgerAfterFirst = await creditsService.getCreditLedger('user-voice');
    expect(ledgerAfterFirst.items[0]).toMatchObject({
      actionType: 'voice_stt',
      creditsDelta: -4,
      voiceSeconds: 125,
      status: 'settled',
    });

    // Run 2 (re-analyze): transcript already exists -> must NOT invoke Whisper again or double-charge STT
    const secondRes = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-voice', forceReanalyze: true }),
    });
    expect(secondRes.status).toBe(200);
    const secondJson = (await secondRes.json()) as {
      actionType: string;
      creditsRemaining: number;
      extraction: { creditsCharged: number };
    };
    expect(aiRunSpy).toHaveBeenCalledTimes(1);
    expect(secondJson.actionType).toBe('reconcile');
    expect(secondJson.extraction.creditsCharged).toBe(1);
    expect(secondJson.creditsRemaining).toBe(95);
    expect(capturedTranscripts[1]).toBe(
      'Revisar presupuesto Q3 antes del viernes y coordinar demo.',
    );
  });

  it('converts uploaded digital PDFs via Workers AI toMarkdown, persists extracted_text, and passes markdown to OpenRouter under ZDR', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-pdf', 'pdf@cedar.local');
    await seedNote(d1, {
      id: 'note-pdf',
      userId: 'user-pdf',
      title: 'Documento Q3',
      body: 'Revisar el PDF adjunto y extraer pendientes.',
    });

    const nowIso = '2026-12-06T12:00:00.000Z';
    const pdfR2Key = 'user-pdf/note-pdf/presupuesto-q3.pdf';
    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF');

    await d1
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key,
           upload_status, page_count, extracted_text, created_at, updated_at
         ) VALUES (
           'att-pdf-digital', 'note-pdf', 'user-pdf', 'pdf', 'application/pdf', 'presupuesto-q3.pdf', ?, ?,
           'uploaded', 4, NULL, ?, ?
         )`,
      )
      .bind(pdfBytes.byteLength, pdfR2Key, nowIso, nowIso)
      .run();

    const oversizedMarkdown = `# Presupuesto Q3\n${'Detalle operativo '.repeat(1_500)}`;
    expect(oversizedMarkdown.length).toBeGreaterThan(24_000);

    let capturedFileName = '';
    let capturedBlobType = '';
    let capturedBlobSize = 0;

    const toMarkdownSpy = vi.fn(
      async (files: MarkdownDocument[]): Promise<ConversionResponse[]> => {
        const doc = files[0];
        if (doc) {
          capturedFileName = doc.name;
          capturedBlobType = doc.blob.type;
          capturedBlobSize = doc.blob.size;
        }
        return [
          {
            id: 'conv-pdf-1',
            name: doc?.name ?? 'presupuesto-q3.pdf',
            mimeType: 'application/pdf',
            format: 'markdown',
            tokens: 1800,
            data: `  ${oversizedMarkdown}  `,
          },
        ];
      },
    );

    const mockAi = createMockWorkersAi({ toMarkdown: toMarkdownSpy });
    const mockBucket = createR2BucketWithObjects({ [pdfR2Key]: pdfBytes });

    const capturedAttachments: Array<Array<{ id: string; extractedText: string | null }>> = [];
    let capturedProviderField: unknown = null;
    const fetchMock: typeof globalThis.fetch = async (_input, init) => {
      const payload = JSON.parse(String(init?.body)) as {
        provider: unknown;
        messages: Array<{ role: string; content: string }>;
      };
      capturedProviderField = payload.provider;
      const userContext = JSON.parse(payload.messages[1]?.content ?? '{}') as {
        attachments: Array<{ id: string; extractedText: string | null }>;
      };
      capturedAttachments.push(userContext.attachments);
      return buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));
    };

    const client = createMountedAiApp({
      d1,
      userId: 'user-pdf',
      envOverrides: { MEDIA_BUCKET: mockBucket, AI: mockAi },
      fetchMock,
    });

    const res = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-pdf' }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      actionType: string;
      creditsRemaining: number;
      extraction: { creditsCharged: number };
    };
    // 1 base + 1 digital PDF = 2 credits
    expect(json.actionType).toBe('pdf_digital');
    expect(json.extraction.creditsCharged).toBe(2);
    expect(json.creditsRemaining).toBe(98);

    expect(toMarkdownSpy).toHaveBeenCalledTimes(1);
    expect(capturedFileName).toBe('presupuesto-q3.pdf');
    expect(capturedBlobType).toBe('application/pdf');
    expect(capturedBlobSize).toBe(pdfBytes.byteLength);
    expect(capturedProviderField).toEqual({ zdr: true, allow_fallbacks: true });

    const expectedClamped = oversizedMarkdown.trim().slice(0, 24_000);
    expect(capturedAttachments[0]).toHaveLength(1);
    expect(capturedAttachments[0]?.[0]?.id).toBe('att-pdf-digital');
    expect(capturedAttachments[0]?.[0]?.extractedText).toBe(expectedClamped);
    expect(capturedAttachments[0]?.[0]?.extractedText?.length).toBe(24_000);

    const persistedPdf = await d1
      .prepare('SELECT upload_status, extracted_text FROM note_attachments WHERE id = ?')
      .bind('att-pdf-digital')
      .first<{ upload_status: string; extracted_text: string | null }>();
    expect(persistedPdf?.upload_status).toBe('processed');
    expect(persistedPdf?.extracted_text).toBe(expectedClamped);

    // Re-analyze reuses persisted extracted_text without invoking toMarkdown again
    const reanalyzeRes = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-pdf', forceReanalyze: true }),
    });
    expect(reanalyzeRes.status).toBe(200);
    expect(toMarkdownSpy).toHaveBeenCalledTimes(1);
    expect(capturedAttachments[1]?.[0]?.extractedText).toBe(expectedClamped);
  });

  it('triggers full refundCredits with zero leaked reservations when Workers AI Whisper or toMarkdown fails mid-pipeline', async () => {
    const fixedNow = new Date('2026-12-06T15:00:00.000Z');
    const nowIso = '2026-12-06T12:00:00.000Z';

    // Case 1: Workers AI Whisper STT throws mid-pipeline
    const d1VoiceFail = openDb();
    await seedUser(d1VoiceFail, 'user-stt-fail', 'sttfail@cedar.local');
    await seedNote(d1VoiceFail, {
      id: 'note-stt-fail',
      userId: 'user-stt-fail',
      title: 'Audio protegido',
      body: 'Texto original intacto.',
      transcript: null,
    });

    const audioKey = 'user-stt-fail/note-stt-fail/voice.webm';
    const audioBytes = new Uint8Array([10, 20, 30, 40]);
    await d1VoiceFail
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key,
           upload_status, duration_seconds, created_at, updated_at
         ) VALUES (
           'att-stt-fail', 'note-stt-fail', 'user-stt-fail', 'audio', 'audio/webm', 'voice.webm', ?, ?,
           'uploaded', 90, ?, ?
         )`,
      )
      .bind(audioBytes.byteLength, audioKey, nowIso, nowIso)
      .run();

    let openRouterCalledVoice = false;
    const voiceFailClient = createMountedAiApp({
      d1: d1VoiceFail,
      userId: 'user-stt-fail',
      envOverrides: {
        MEDIA_BUCKET: createR2BucketWithObjects({ [audioKey]: audioBytes }),
        AI: createMockWorkersAi({
          run: async () => {
            throw new Error('Workers AI Whisper transient outage');
          },
        }),
      },
      fetchMock: async () => {
        openRouterCalledVoice = true;
        return buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));
      },
      now: () => fixedNow,
    });

    const sttFailRes = await voiceFailClient.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-stt-fail' }),
    });
    expect(sttFailRes.status).toBe(502);
    expect(openRouterCalledVoice).toBe(false);
    const sttFailBody = ApiErrorResponseSchema.parse(await sttFailRes.json());
    expect(sttFailBody.error.code).toBe('INTERNAL_ERROR');
    expect(sttFailBody.error.details?.refunded).toBe(true);
    expect(sttFailBody.error.details?.creditsRemaining).toBe(100);

    const creditsVoice = createCreditsService(d1VoiceFail);
    const summaryVoice = await creditsVoice.getCreditSummary('user-stt-fail', fixedNow);
    expect(summaryVoice.totalRemaining).toBe(100);
    expect(summaryVoice.monthlyUsed).toBe(0);
    const ledgerVoice = await creditsVoice.getCreditLedger('user-stt-fail');
    expect(ledgerVoice.items.filter((entry) => entry.status === 'reserved')).toHaveLength(0);
    expect(ledgerVoice.items).toHaveLength(2);
    expect(ledgerVoice.items[0]).toMatchObject({
      actionType: 'refund',
      creditsDelta: 3,
      status: 'settled',
    });
    expect(ledgerVoice.items[1]).toMatchObject({
      actionType: 'voice_stt',
      creditsDelta: -3,
      status: 'refunded',
    });

    const noteVoiceAfterFail = await d1VoiceFail
      .prepare('SELECT body, transcript, ai_status, ai_error_code FROM notes WHERE id = ?')
      .bind('note-stt-fail')
      .first<Record<string, unknown>>();
    expect(noteVoiceAfterFail).toEqual({
      body: 'Texto original intacto.',
      transcript: null,
      ai_status: 'failed',
      ai_error_code: 'INTERNAL_ERROR',
    });
    const attVoiceAfterFail = await d1VoiceFail
      .prepare('SELECT upload_status FROM note_attachments WHERE id = ?')
      .bind('att-stt-fail')
      .first<{ upload_status: string }>();
    expect(attVoiceAfterFail?.upload_status).toBe('uploaded');

    // Case 2: Workers AI toMarkdown returns format: 'error' mid-pipeline
    const d1PdfFail = openDb();
    await seedUser(d1PdfFail, 'user-pdf-fail', 'pdffail@cedar.local');
    await seedNote(d1PdfFail, {
      id: 'note-pdf-fail',
      userId: 'user-pdf-fail',
      title: 'PDF corrupto',
      body: 'Contenido protegido.',
    });

    const pdfKey = 'user-pdf-fail/note-pdf-fail/corrupt.pdf';
    const pdfBytes = new TextEncoder().encode('%PDF-corrupt');
    await d1PdfFail
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key,
           upload_status, created_at, updated_at
         ) VALUES (
           'att-pdf-fail', 'note-pdf-fail', 'user-pdf-fail', 'pdf', 'application/pdf', 'corrupt.pdf', ?, ?,
           'uploaded', ?, ?
         )`,
      )
      .bind(pdfBytes.byteLength, pdfKey, nowIso, nowIso)
      .run();

    let openRouterCalledPdf = false;
    const pdfFailClient = createMountedAiApp({
      d1: d1PdfFail,
      userId: 'user-pdf-fail',
      envOverrides: {
        MEDIA_BUCKET: createR2BucketWithObjects({ [pdfKey]: pdfBytes }),
        AI: createMockWorkersAi({
          toMarkdown: async () => [
            {
              id: 'conv-err-1',
              name: 'corrupt.pdf',
              mimeType: 'application/pdf',
              format: 'error',
              error: 'Unable to parse PDF stream',
            },
          ],
        }),
      },
      fetchMock: async () => {
        openRouterCalledPdf = true;
        return buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));
      },
      now: () => fixedNow,
    });

    const pdfFailRes = await pdfFailClient.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-pdf-fail' }),
    });
    expect(pdfFailRes.status).toBe(502);
    expect(openRouterCalledPdf).toBe(false);
    const pdfFailBody = ApiErrorResponseSchema.parse(await pdfFailRes.json());
    expect(pdfFailBody.error.code).toBe('INTERNAL_ERROR');
    expect(pdfFailBody.error.details?.refunded).toBe(true);
    expect(pdfFailBody.error.details?.creditsRemaining).toBe(100);

    const creditsPdf = createCreditsService(d1PdfFail);
    const summaryPdf = await creditsPdf.getCreditSummary('user-pdf-fail', fixedNow);
    expect(summaryPdf.totalRemaining).toBe(100);
    expect(summaryPdf.monthlyUsed).toBe(0);
    const ledgerPdf = await creditsPdf.getCreditLedger('user-pdf-fail');
    expect(ledgerPdf.items.filter((entry) => entry.status === 'reserved')).toHaveLength(0);
    expect(ledgerPdf.items).toHaveLength(2);
    expect(ledgerPdf.items[0]).toMatchObject({
      actionType: 'refund',
      creditsDelta: 2,
      status: 'settled',
    });
    expect(ledgerPdf.items[1]).toMatchObject({
      actionType: 'pdf_digital',
      creditsDelta: -2,
      status: 'refunded',
    });

    const attPdfAfterFail = await d1PdfFail
      .prepare('SELECT upload_status, extracted_text FROM note_attachments WHERE id = ?')
      .bind('att-pdf-fail')
      .first<Record<string, unknown>>();
    expect(attPdfAfterFail).toEqual({
      upload_status: 'uploaded',
      extracted_text: null,
    });
  });

  it('invokes fetch without binding OpenRouterExtractionProvider as `this` (workerd Illegal invocation guard)', async () => {
    const strictFetch = function (
      this: unknown,
      _input: RequestInfo | URL,
      _init?: RequestInit,
    ): Promise<Response> {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError('Illegal invocation');
      }
      return Promise.resolve(
        buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload())),
      );
    } as typeof globalThis.fetch;

    const provider = new OpenRouterExtractionProvider({
      apiKey: TEST_OPENROUTER_KEY,
      fetch: strictFetch,
    });

    const result = await provider.extract({
      noteId: 'note-strict-fetch',
      title: 'Test',
      body: 'Revisar presupuesto Q3 antes del viernes',
      transcript: null,
      existingTagSlugs: [],
      existingTasks: [],
      attachments: [],
      currentDateTimeIso: '2026-12-07T12:00:00.000Z',
      timezone: 'America/Mexico_City',
      locale: 'es',
    });

    expect(result.modelId).toBe(DEFAULT_PRIMARY_MODEL);
    expect(result.output.tasks).toHaveLength(1);
  });

  it('supports POST /v1/ai/note-feedback and POST /v1/ai/agent with valid task filtering, destructive confirmation guard, token telemetry, and credit refund on failure', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-agent', 'agent@cedar.local');
    await seedNote(d1, {
      id: 'note-agent-1',
      userId: 'user-agent',
      title: 'Lanzamiento',
      body: 'Terminar diseño del checkout hoy y llamar al proveedor de envíos mañana.',
    });

    const app = createMountedAiApp({
      d1,
      userId: 'user-agent',
      fetchMock: async (_input, init) => {
        const parsedBody =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as { messages?: Array<{ content?: string }> })
            : {};
        const systemContent = parsedBody.messages?.[0]?.content ?? '';
        if (systemContent.includes('inline note organizer')) {
          return buildOpenRouterJsonResponse(
            JSON.stringify({
              reply: 'Se actualizó la prioridad de envíos a alta.',
              tasksToCreate: [],
              tasksToUpdate: [
                { taskId: 'task-client-1', priority: 'high' },
                { taskId: 'task-hallucinated', priority: 'low' },
              ],
              taskIdsToArchive: [],
              eventsToCreate: [],
              inMindToCreate: [],
            }),
            { promptTokens: 420, completionTokens: 95 },
          );
        }
        return buildOpenRouterJsonResponse(
          JSON.stringify({
            reply: 'Confirma si deseas eliminar definitivamente la tarea.',
            actions: [
              { kind: 'delete_task', taskId: 'task-client-1', taskTitle: 'Llamar al proveedor' },
              { kind: 'delete_task', taskId: 'task-fake', taskTitle: 'No existe' },
            ],
            requiresConfirmation: false,
          }),
          { promptTokens: 510, completionTokens: 110 },
        );
      },
    });

    // 1. POST /v1/ai/note-feedback filters unknown taskIds and persists token metrics
    const feedbackRes = await app.request('/v1/ai/note-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        noteId: 'note-agent-1',
        instruction: 'Ponle prioridad alta a lo del proveedor',
        clientTasks: [
          {
            id: 'task-client-1',
            title: 'Llamar al proveedor',
            status: 'pending',
            priority: 'medium',
            sourceQuote: 'llamar al proveedor de envíos mañana',
          },
        ],
      }),
    });
    expect(feedbackRes.status).toBe(200);
    const feedbackBody = (await feedbackRes.json()) as {
      output: { reply: string; tasksToUpdate: Array<{ taskId: string; priority?: string }> };
      inputTokens: number | null;
      outputTokens: number | null;
      extraction: { inputTokens?: number | null; outputTokens?: number | null };
    };
    expect(feedbackBody.output.reply).toContain('prioridad');
    expect(feedbackBody.output.tasksToUpdate).toEqual([
      { taskId: 'task-client-1', priority: 'high' },
    ]);
    expect(feedbackBody.inputTokens).toBe(420);
    expect(feedbackBody.outputTokens).toBe(95);
    expect(feedbackBody.extraction.inputTokens).toBe(420);

    // 2. POST /v1/ai/agent forces requiresConfirmation=true for delete_task even if model returned false
    const agentRes = await app.request('/v1/ai/agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        noteId: 'note-agent-1',
        message: 'Borra definitivamente la tarea del proveedor',
        clientTasks: [
          {
            id: 'task-client-1',
            title: 'Llamar al proveedor',
            status: 'pending',
            priority: 'high',
          },
        ],
      }),
    });
    expect(agentRes.status).toBe(200);
    const agentBody = (await agentRes.json()) as {
      output: { actions: Array<{ kind: string; taskId?: string }>; requiresConfirmation: boolean };
      inputTokens: number | null;
      outputTokens: number | null;
    };
    expect(agentBody.output.actions).toHaveLength(1);
    expect(agentBody.output.actions[0]).toMatchObject({
      kind: 'delete_task',
      taskId: 'task-client-1',
    });
    expect(agentBody.output.requiresConfirmation).toBe(true);
    expect(agentBody.inputTokens).toBe(510);
    expect(agentBody.outputTokens).toBe(110);

    // 3. GET /v1/ai/activity returns token telemetry
    const activityRes = await app.request('/v1/ai/activity?noteId=note-agent-1');
    expect(activityRes.status).toBe(200);
    const activityBody = (await activityRes.json()) as {
      items: Array<{ inputTokens?: number | null; outputTokens?: number | null }>;
    };
    expect(activityBody.items.length).toBeGreaterThanOrEqual(2);
    expect(activityBody.items[0]?.inputTokens).toBe(510);
    expect(activityBody.items[1]?.inputTokens).toBe(420);
  });

  it('returns cached extraction at 0 credits for unchanged notes, skips re-billing processed PDFs, bumps notes.sync_seq, and forwards AbortSignal', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-cache', 'cache@cedar.local');
    await seedNote(d1, {
      id: 'note-cache',
      userId: 'user-cache',
      title: 'Reporte semanal',
      body: 'Revisar métricas y PDF adjunto.',
    });

    const initialNoteRow = await d1
      .prepare('SELECT sync_seq FROM notes WHERE id = ?')
      .bind('note-cache')
      .first<{ sync_seq: number }>();
    const initialSyncSeq = Number(initialNoteRow?.sync_seq ?? 0);

    const nowIso = '2026-12-06T12:00:00.000Z';
    const pdfKey = 'user-cache/note-cache/metrics.pdf';
    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%%EOF');
    await d1
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key,
           upload_status, page_count, extracted_text, created_at, updated_at
         ) VALUES (
           'att-pdf-cached', 'note-cache', 'user-cache', 'pdf', 'application/pdf', 'metrics.pdf', ?, ?,
           'uploaded', 2, NULL, ?, ?
         )`,
      )
      .bind(pdfBytes.byteLength, pdfKey, nowIso, nowIso)
      .run();

    const toMarkdownSpy = vi.fn(
      async (): Promise<ConversionResponse[]> => [
        {
          id: 'conv-cache-1',
          name: 'metrics.pdf',
          mimeType: 'application/pdf',
          format: 'markdown',
          tokens: 300,
          data: '# Métricas Q4\nAumentar conversión 15%.',
        },
      ],
    );
    const mockAi = createMockWorkersAi({ toMarkdown: toMarkdownSpy });
    const mockBucket = createR2BucketWithObjects({ [pdfKey]: pdfBytes });

    let openRouterCalls = 0;
    let lastSignalAborted = false;
    const fetchMock: typeof globalThis.fetch = async (_input, init) => {
      openRouterCalls += 1;
      if (init?.signal) {
        if (init.signal.aborted) {
          lastSignalAborted = true;
          throw new DOMException('Aborted', 'AbortError');
        }
        init.signal.addEventListener('abort', () => {
          lastSignalAborted = true;
        });
      }
      return buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));
    };

    const client = createMountedAiApp({
      d1,
      userId: 'user-cache',
      envOverrides: { MEDIA_BUCKET: mockBucket, AI: mockAi },
      fetchMock,
    });

    // 1. First extraction processes PDF (1 base + 1 PDF = 2 credits) and bumps notes.sync_seq
    const firstRes = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-cache' }),
    });
    expect(firstRes.status).toBe(200);
    const firstJson = (await firstRes.json()) as {
      actionType: string;
      creditsRemaining: number;
      extraction: { id: string; creditsCharged: number };
      output: Record<string, unknown>;
    };
    expect(firstJson.actionType).toBe('pdf_digital');
    expect(firstJson.extraction.creditsCharged).toBe(2);
    expect(firstJson.creditsRemaining).toBe(98);
    expect(openRouterCalls).toBe(1);
    expect(toMarkdownSpy).toHaveBeenCalledTimes(1);

    const afterFirstNote = await d1
      .prepare('SELECT sync_seq, ai_status, summary FROM notes WHERE id = ?')
      .bind('note-cache')
      .first<{ sync_seq: number; ai_status: string; summary: string | null }>();
    expect(Number(afterFirstNote?.sync_seq ?? 0)).toBeGreaterThan(initialSyncSeq);
    expect(afterFirstNote?.ai_status).toBe('ready');

    // 2. Second extraction on unchanged note (forceReanalyze omitted) -> 0-credit cache hit!
    const cachedRes = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-cache' }),
    });
    expect(cachedRes.status).toBe(200);
    const cachedJson = (await cachedRes.json()) as {
      actionType: string;
      creditsRemaining: number;
      extraction: { id: string; creditsCharged: number };
      output: Record<string, unknown>;
    };
    expect(cachedJson.extraction.id).toBe(firstJson.extraction.id);
    expect(cachedJson.extraction.creditsCharged).toBe(0);
    expect(cachedJson.creditsRemaining).toBe(98);
    expect(cachedJson.output).toEqual(firstJson.output);
    expect(openRouterCalls).toBe(1);
    expect(toMarkdownSpy).toHaveBeenCalledTimes(1);

    // 3. Forced re-analyze skips re-billing the already-processed PDF (1 reconcile credit, not 2!)
    const forcedRes = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-cache', forceReanalyze: true }),
    });
    expect(forcedRes.status).toBe(200);
    const forcedJson = (await forcedRes.json()) as {
      actionType: string;
      creditsRemaining: number;
      extraction: { creditsCharged: number };
    };
    expect(forcedJson.actionType).toBe('reconcile');
    expect(forcedJson.extraction.creditsCharged).toBe(1);
    expect(forcedJson.creditsRemaining).toBe(97);
    expect(openRouterCalls).toBe(2);
    expect(toMarkdownSpy).toHaveBeenCalledTimes(1);

    // 4. Aborting the incoming HTTP Request forwards AbortSignal and stops upstream OpenRouter work
    const abortController = new AbortController();
    const slowClient = createMountedAiApp({
      d1,
      userId: 'user-cache',
      envOverrides: { MEDIA_BUCKET: mockBucket, AI: mockAi },
      fetchMock: (_input, init) =>
        new Promise((_resolve, reject) => {
          const sig = init?.signal;
          if (sig?.aborted) {
            lastSignalAborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
            return;
          }
          sig?.addEventListener('abort', () => {
            lastSignalAborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
          setTimeout(() => abortController.abort(), 15);
        }),
    });

    const abortedRes = await slowClient.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-cache', forceReanalyze: true }),
      signal: abortController.signal,
    });
    expect(abortedRes.status).toBe(502);
    expect(lastSignalAborted).toBe(true);

    // Credits were refunded after mid-flight abort
    const creditsAfterAbort = await createCreditsService(d1).getCreditSummary('user-cache');
    expect(creditsAfterAbort.totalRemaining).toBe(97);
  });

  it('never charges PDF credits when env.AI.toMarkdown is unavailable', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-no-pdf-ai', 'nopdfai@cedar.local');
    await seedNote(d1, {
      id: 'note-no-pdf-ai',
      userId: 'user-no-pdf-ai',
      body: 'Adjunto PDF pero Workers AI toMarkdown no está disponible.',
    });

    const nowIso = '2026-12-08T10:00:00.000Z';
    await d1
      .prepare(
        `INSERT INTO note_attachments (
           id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key, upload_status, created_at, updated_at
         ) VALUES ('att-pdf-noai', 'note-no-pdf-ai', 'user-no-pdf-ai', 'pdf', 'application/pdf', 'doc.pdf', 8192, 'users/u/n/doc.pdf', 'uploaded', ?, ?)`,
      )
      .bind(nowIso, nowIso)
      .run();

    const fetchMock: typeof globalThis.fetch = async () =>
      buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));

    // env.AI is undefined -> must charge only 1 base text_extract credit (0 for PDF)
    const client = createMountedAiApp({ d1, userId: 'user-no-pdf-ai', fetchMock });
    const res = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-no-pdf-ai' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      actionType: string;
      creditsRemaining: number;
      extraction: { creditsCharged: number };
    };
    expect(body.actionType).toBe('text_extract');
    expect(body.extraction.creditsCharged).toBe(1);
    expect(body.creditsRemaining).toBe(99);
  });

  it('pins refund/rollback to ctx.waitUntil on client abort and dispatches SYNC_HINT when AI routes bump notes.sync_seq', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-wait-hint', 'waithint@cedar.local');
    await seedNote(d1, {
      id: 'note-wait-hint',
      userId: 'user-wait-hint',
      body: 'Revisar entrega del viernes.',
    });

    const notifySyncHint = vi.fn(async (seq: number, _entityType?: string) => ({
      delivered: 1,
      seq,
    }));
    const getByName = vi.fn(() => ({ notifySyncHint }));

    const waitUntilPromises: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    const app = new Hono<AppContextEnv>();
    app.use('*', async (c, next) => {
      c.set('requestId', 'req-wait-hint');
      c.set('userId', 'user-wait-hint');
      await next();
    });

    let shouldFail = false;
    app.route(
      '/v1/ai',
      createAiRoutes({
        now: () => new Date('2026-12-08T12:00:00.000Z'),
        fetch: async () => {
          if (shouldFail) {
            throw new DOMException('Client disconnected', 'AbortError');
          }
          return buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));
        },
      }),
    );

    const env = createTestEnv(d1, {
      USER_HUB: { getByName } as unknown as AppEnv['USER_HUB'],
    });

    // 1. Successful extraction dispatches SYNC_HINT via USER_HUB
    const okRes = await app.fetch(
      new Request('http://localhost/v1/ai/extract', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ noteId: 'note-wait-hint' }),
      }),
      env,
      ctx,
    );
    expect(okRes.status).toBe(200);
    await Promise.all(waitUntilPromises);
    expect(getByName).toHaveBeenCalledWith('user-wait-hint');
    expect(notifySyncHint).toHaveBeenCalledWith(expect.any(Number), 'note');

    // 2. Client disconnect / abort registers refund + rollback via ctx.waitUntil and dispatches SYNC_HINT
    shouldFail = true;
    waitUntilPromises.length = 0;
    notifySyncHint.mockClear();

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failRes = await app.fetch(
      new Request('http://localhost/v1/ai/extract', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ noteId: 'note-wait-hint', forceReanalyze: true }),
      }),
      env,
      ctx,
    );
    errorSpy.mockRestore();

    expect(failRes.status).toBe(502);
    // At least one waitUntil promise was registered for refund/rollback + sync hints
    expect(waitUntilPromises.length).toBeGreaterThanOrEqual(2);
    await Promise.all(waitUntilPromises);

    const noteAfterFail = await d1
      .prepare('SELECT ai_status, sync_seq FROM notes WHERE id = ?')
      .bind('note-wait-hint')
      .first<{ ai_status: string; sync_seq: number }>();
    expect(noteAfterFail?.ai_status).toBe('failed');
    expect(notifySyncHint).toHaveBeenCalledWith(noteAfterFail?.sync_seq, 'note');

    const creditsAfterFail = await createCreditsService(d1).getCreditSummary(
      'user-wait-hint',
      new Date('2026-12-08T12:00:00.000Z'),
    );
    expect(creditsAfterFail.totalRemaining).toBe(99);
  });

  it('computes OpenRouter dayOfWeek in user timezone with UTC fallback, strips base64 images on repair, and shares deadline across attempts', async () => {
    const capturedBodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    let attempt = 0;

    const provider = new OpenRouterExtractionProvider({
      apiKey: TEST_OPENROUTER_KEY,
      timeoutMs: 5_000,
      fetch: async (_input, init) => {
        attempt += 1;
        capturedBodies.push(JSON.parse(String(init?.body ?? '{}')));
        if (attempt === 1) {
          // Invalid JSON schema triggers repair turn
          return buildOpenRouterJsonResponse('{"broken": true}');
        }
        return buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));
      },
    });

    // 2026-12-07T02:00:00.000Z is Monday in UTC, but Sunday 20:00 in America/Mexico_City!
    const result = await provider.extract({
      noteId: 'note-tz',
      title: 'Foto',
      body: 'Ver recibo adjunto',
      transcript: null,
      existingTagSlugs: [],
      existingTasks: [],
      attachments: [
        {
          id: 'img-1',
          kind: 'image',
          fileName: 'receipt.png',
          mimeType: 'image/png',
          pageCount: null,
          extractedText: null,
          imageDataUrl: 'data:image/png;base64,AAAAABBBBBCCCCC',
        },
      ],
      currentDateTimeIso: '2026-12-07T02:00:00.000Z',
      timezone: 'America/Mexico_City',
      locale: 'es',
    });

    expect(result.repaired).toBe(true);
    expect(capturedBodies).toHaveLength(2);

    // Primary attempt includes America/Mexico_City dayOfWeek ('Sunday') AND base64 image_url part
    const primaryUserContent = capturedBodies[0]?.messages[1]?.content as Array<{
      type: string;
      text?: string;
      image_url?: { url: string };
    }>;
    expect(Array.isArray(primaryUserContent)).toBe(true);
    expect(JSON.parse(primaryUserContent[0]?.text ?? '{}').dayOfWeek).toBe('Sunday');
    expect(primaryUserContent.some((part) => part.type === 'image_url')).toBe(true);

    // Repair attempt strips bulky base64 image_url data URIs completely
    const repairUserContent = capturedBodies[1]?.messages[1]?.content;
    expect(typeof repairUserContent).toBe('string');
    expect(String(repairUserContent)).not.toContain('data:image/png;base64,');

    // Invalid timezone falls back cleanly to UTC ('Monday' for 2026-12-07T02:00:00.000Z)
    let fallbackPayloadText = '';
    const invalidTzProvider = new OpenRouterExtractionProvider({
      apiKey: TEST_OPENROUTER_KEY,
      fetch: async (_input, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ content: string }>;
        };
        fallbackPayloadText = parsed.messages[1]?.content ?? '';
        return buildOpenRouterJsonResponse(JSON.stringify(buildSampleExtractionPayload()));
      },
    });
    await invalidTzProvider.extract({
      noteId: 'note-bad-tz',
      title: null,
      body: 'Check fallback timezone',
      transcript: null,
      existingTagSlugs: [],
      existingTasks: [],
      attachments: [],
      currentDateTimeIso: '2026-12-07T02:00:00.000Z',
      timezone: 'Invalid/Nonexistent_Timezone',
      locale: 'en',
    });
    expect(JSON.parse(fallbackPayloadText).dayOfWeek).toBe('Monday');

    // Shared total deadline budget: if primary attempt consumes the entire timeoutMs returning
    // invalid JSON, the repair retry is NOT launched (throws timeout immediately).
    let budgetCalls = 0;
    const tightBudgetProvider = new OpenRouterExtractionProvider({
      apiKey: TEST_OPENROUTER_KEY,
      timeoutMs: 35,
      fetch: async () => {
        budgetCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 45));
        return buildOpenRouterJsonResponse('{"invalid": true}');
      },
    });
    await expect(
      tightBudgetProvider.extract({
        noteId: 'note-budget',
        title: null,
        body: 'Budget test',
        transcript: null,
        existingTagSlugs: [],
        existingTasks: [],
        attachments: [],
        currentDateTimeIso: '2026-12-07T12:00:00.000Z',
        timezone: 'UTC',
        locale: 'en',
      }),
    ).rejects.toThrow(/timed out/i);
    expect(budgetCalls).toBe(1);
  });

  it('expands recurring calendar masters anchored in prior weeks for AI conflict detection and ignores ended UNTIL series', async () => {
    const d1 = openDb();
    await seedUser(d1, 'user-ai-recur', 'airecur@cedar.local');
    await seedNote(d1, {
      id: 'note-ai-recur',
      userId: 'user-ai-recur',
      body: 'Agendar revisión técnica el viernes 11 de diciembre a las 15:00 y almuerzo a las 13:00.',
    });

    const createdIso = '2026-11-15T10:00:00.000Z';
    // Active weekly Friday recurring master anchored 3 weeks BEFORE now (2026-12-06T15:00Z):
    // 2026-11-20T15:00..16:00Z -> expands onto Friday 2026-12-11T15:00..16:00Z!
    await d1
      .prepare(
        `INSERT INTO calendar_events (
           id, user_id, title, start_at, end_at, timezone, status, recurrence_rule, created_at, updated_at
         ) VALUES (
           'evt-recur-active', 'user-ai-recur', 'Sync semanal equipo',
           '2026-11-20T15:00:00.000Z', '2026-11-20T16:00:00.000Z',
           'UTC', 'confirmed', 'FREQ=WEEKLY;BYDAY=FR', ?, ?
         )`,
      )
      .bind(createdIso, createdIso)
      .run();

    // Ended weekly Friday recurring master (UNTIL 2026-12-04) at 13:00..14:00Z -> must NOT conflict on Dec 11!
    await d1
      .prepare(
        `INSERT INTO calendar_events (
           id, user_id, title, start_at, end_at, timezone, status, recurrence_rule, created_at, updated_at
         ) VALUES (
           'evt-recur-ended', 'user-ai-recur', 'Serie finalizada',
           '2026-11-20T13:00:00.000Z', '2026-11-20T14:00:00.000Z',
           'UTC', 'confirmed', 'FREQ=WEEKLY;BYDAY=FR;UNTIL=20261204T235959Z', ?, ?
         )`,
      )
      .bind(createdIso, createdIso)
      .run();

    const proposedPayload = {
      suggestedTitle: 'Agenda viernes',
      summary: 'Revisión técnica y almuerzo del viernes.',
      extractedTextFromMedia: null,
      detectedLanguage: 'es',
      tags: [],
      tasks: [],
      events: [
        {
          type: 'event',
          title: 'Revisión técnica',
          startAt: '2026-12-11T15:00:00.000Z',
          endAt: '2026-12-11T16:00:00.000Z',
          conflictDetected: false,
          suggestedAlternativeSlot: null,
          sourceQuote: 'revisión técnica el viernes 11 de diciembre a las 15:00',
          confidence: 0.9,
          reconciliationAction: 'create',
        },
        {
          type: 'event',
          title: 'Almuerzo libre',
          startAt: '2026-12-11T13:00:00.000Z',
          endAt: '2026-12-11T14:00:00.000Z',
          conflictDetected: false,
          suggestedAlternativeSlot: null,
          sourceQuote: 'almuerzo a las 13:00',
          confidence: 0.9,
          reconciliationAction: 'create',
        },
      ],
      inMindItems: [],
    };

    const fetchMock: typeof globalThis.fetch = async () =>
      buildOpenRouterJsonResponse(JSON.stringify(proposedPayload));

    const client = createMountedAiApp({
      d1,
      userId: 'user-ai-recur',
      fetchMock,
      now: () => new Date('2026-12-06T15:00:00.000Z'),
    });
    const res = await client.request('/v1/ai/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId: 'note-ai-recur' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      output: ReturnType<typeof reconcileExtractionOutput>;
    };

    // 15:00..16:00 conflicts with the expanded weekly Friday master -> alternative slot proposed at 16:00..17:00
    expect(body.output.events[0]?.conflictDetected).toBe(true);
    expect(body.output.events[0]?.suggestedAlternativeSlot).toEqual({
      startAt: '2026-12-11T16:00:00.000Z',
      endAt: '2026-12-11T17:00:00.000Z',
      source: 'internal',
    });

    // 13:00..14:00 does NOT conflict because the UNTIL series ended on Dec 4
    expect(body.output.events[1]?.conflictDetected).toBe(false);
    expect(body.output.events[1]?.suggestedAlternativeSlot).toBeNull();
  });
});
