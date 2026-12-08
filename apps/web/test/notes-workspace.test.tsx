import {
  type AuthSessionResponse,
  type AuthUser,
  type FetchLike,
  createCedarApiClient,
} from '@cedar/api-client';
import {
  ATTACHMENT_LIMITS,
  type CreditSummary,
  type Note,
  type NoteAttachment,
  type SyncPushRequest,
} from '@cedar/domain';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../src/components/AppShell';
import { readStoredWorkspaceEvents } from '../src/features/calendar';
import {
  ImageCompressionError,
  type MediaRecorderConstructorLike,
  type MediaRecorderLike,
  NotesWorkspace,
  type NotesWorkspaceProps,
  type VoiceRecordingResult,
  compressImageFile,
  computeClampedDimensions,
  pickSupportedVoiceMimeType,
  readLocalAiActivity,
  useVoiceRecorder,
} from '../src/features/notes';
import {
  composeInitialNoteMarkdown,
  deriveNoteTitle,
  editorJsonToMarkdown,
  markdownToEditorHtml,
} from '../src/features/notes/noteMarkdown';
import { buildVoiceFileName } from '../src/features/notes/useVoiceRecorder';
import { AuthProvider, SYNC_OWNER_STORAGE_KEY } from '../src/lib/auth-context';
import { ClientsProvider, createWebSyncEngine, resetWebClients } from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import { RouterProvider, useRouter } from '../src/lib/router';
import { ThemeProvider } from '../src/lib/theme';
import WorkspacePlaceholderRoute from '../src/routes/WorkspacePlaceholderRoute';

const SAMPLE_USER: AuthUser = {
  id: 'user-ada',
  email: 'ada@example.com',
  name: 'Ada Lovelace',
  emailVerified: true,
  image: null,
};

const SAMPLE_CREDITS: CreditSummary = {
  planCode: 'beta_free',
  periodYm: '2026-12',
  monthlyAllowance: 100,
  monthlyUsed: 15,
  monthlyRemaining: 85,
  topupBalance: 0,
  totalRemaining: 85,
  storageBytesUsed: 2048,
  storageLimitBytes: 150 * 1024 * 1024,
  maxCalendars: 1,
  maxVoiceSecondsPerNote: 300,
  resetAt: '2027-01-01T00:00:00.000Z',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function setNavigatorOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    value: online,
  });
}

function createFakeFile(name: string, type: string, sizeBytes: number): File {
  const bytes = new Uint8Array(Math.min(sizeBytes, 64));
  bytes.fill(42);
  const file = new File([bytes], name, { type });
  if (sizeBytes > bytes.length) {
    Object.defineProperty(file, 'size', {
      configurable: true,
      value: sizeBytes,
    });
  }
  return file;
}

class FakeMediaRecorder implements MediaRecorderLike {
  static supportedMimes = new Set<string>(['audio/webm;codecs=opus', 'audio/webm']);
  static instances: FakeMediaRecorder[] = [];

  static isTypeSupported(mimeType: string): boolean {
    return FakeMediaRecorder.supportedMimes.has(mimeType);
  }

  state: RecordingState = 'inactive';
  mimeType: string;
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  onstop: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
    this.mimeType = options?.mimeType ?? 'audio/webm';
    FakeMediaRecorder.instances.push(this);
  }

  start(_timeslice?: number): void {
    this.state = 'recording';
  }

  pause(): void {
    this.state = 'paused';
  }

  resume(): void {
    this.state = 'recording';
  }

  stop(): void {
    if (this.state === 'inactive') {
      return;
    }
    this.state = 'inactive';
    const chunk = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6])], { type: this.mimeType });
    this.ondataavailable?.({ data: chunk } as BlobEvent);
    this.onstop?.(new Event('stop'));
  }
}

function createFakeStream(): { stream: MediaStream; stopTrack: ReturnType<typeof vi.fn> } {
  const stopTrack = vi.fn();
  const track = { stop: stopTrack } as unknown as MediaStreamTrack;
  const stream = {
    getTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, stopTrack };
}

interface WorkspaceHarnessOptions {
  readonly initialLocale?: 'es' | 'en';
  readonly initialNotes?: readonly Note[];
  readonly initialAttachments?: readonly NoteAttachment[];
  readonly online?: boolean;
  readonly workspaceProps?: NotesWorkspaceProps;
  readonly onPush?: (req: SyncPushRequest) => void;
  readonly pullChangesQueue?: Array<{
    readonly nextCursor: number;
    readonly changes: Array<{
      readonly syncSeq: number;
      readonly entityType: 'note';
      readonly entityId: string;
      readonly op: 'upsert' | 'delete';
      readonly version: number;
      readonly data: Record<string, unknown> | null;
      readonly updatedAt: string;
      readonly deletedAt: string | null;
    }>;
  }>;
}

async function renderNotesWorkspace(options: WorkspaceHarnessOptions = {}) {
  const storage = new InMemorySyncStorage();
  const pushedRequests: SyncPushRequest[] = [];
  const uploadedAttachments: string[] = [];
  let cursorSeq = 1;
  const pullQueue = [...(options.pullChangesQueue ?? [])];

  for (const note of options.initialNotes ?? []) {
    await storage.putNote(note);
  }
  for (const att of options.initialAttachments ?? []) {
    await storage.putAttachment(att);
  }

  setNavigatorOnline(options.online ?? true);

  const fetchImpl: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();

    if (url.includes('/api/auth/get-session')) {
      const session: AuthSessionResponse = {
        session: {
          id: 'sess-notes-1',
          userId: SAMPLE_USER.id,
          expiresAt: '2026-12-08T00:00:00.000Z',
        },
        user: SAMPLE_USER,
      };
      return jsonResponse(session);
    }

    if (url.includes('/v1/credits/summary')) {
      return jsonResponse(SAMPLE_CREDITS);
    }

    if (url.includes('/v1/attachments/presign')) {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const attachmentId = `srv-att-${uploadedAttachments.length + 1}`;
      uploadedAttachments.push(attachmentId);
      return jsonResponse({
        attachmentId,
        r2Key: `users/${SAMPLE_USER.id}/${attachmentId}`,
        uploadUrl: `https://uploads.example.com/${attachmentId}`,
        method: 'PUT',
        headers: { 'Content-Type': String(body.mimeType ?? 'application/octet-stream') },
        expiresAt: '2026-12-07T00:00:00.000Z',
      });
    }

    if (url.startsWith('https://uploads.example.com/')) {
      return new Response(null, { status: 200 });
    }

    if (url.includes('/v1/attachments/') && url.endsWith('/confirm')) {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const attachmentId = String(body.attachmentId ?? 'srv-att-1');
      const confirmed: NoteAttachment = {
        id: attachmentId,
        noteId: String(body.noteId ?? 'note-1'),
        userId: SAMPLE_USER.id,
        kind: body.durationSeconds ? 'audio' : body.widthPx ? 'image' : 'pdf',
        mimeType: body.durationSeconds
          ? 'audio/webm'
          : body.widthPx
            ? 'image/webp'
            : 'application/pdf',
        fileName: body.durationSeconds
          ? 'nota-voz.webm'
          : body.widthPx
            ? 'foto.webp'
            : 'documento.pdf',
        sizeBytes: Number(body.sizeBytes ?? 1024),
        r2Key: `users/${SAMPLE_USER.id}/${attachmentId}`,
        uploadStatus: 'uploaded',
        durationSeconds: typeof body.durationSeconds === 'number' ? body.durationSeconds : null,
        widthPx: typeof body.widthPx === 'number' ? body.widthPx : null,
        heightPx: typeof body.heightPx === 'number' ? body.heightPx : null,
        pageCount: typeof body.pageCount === 'number' ? body.pageCount : null,
        extractedText: null,
        createdAt: '2026-12-06T22:00:00.000Z',
        updatedAt: '2026-12-06T22:00:00.000Z',
      };
      return jsonResponse(confirmed);
    }

    if (url.includes('/v1/attachments/') && init?.method === 'DELETE') {
      return jsonResponse({ deleted: true });
    }

    if (url.includes('/v1/sync/push')) {
      const req = JSON.parse(String(init?.body ?? '{}')) as SyncPushRequest;
      pushedRequests.push(req);
      options.onPush?.(req);
      cursorSeq += req.mutations.length;
      return jsonResponse({
        serverSeq: cursorSeq,
        serverTime: '2026-12-06T22:15:00.000Z',
        results: req.mutations.map((mutation) => ({
          mutationId: mutation.mutationId,
          entityType: mutation.entityType,
          entityId: mutation.entityId,
          status: 'applied',
          serverVersion: (mutation.baseVersion ?? 0) + 1,
          syncSeq: cursorSeq,
        })),
      });
    }

    if (url.includes('/v1/sync/pull')) {
      const nextPull = pullQueue.shift();
      if (nextPull) {
        cursorSeq = Math.max(cursorSeq, nextPull.nextCursor);
        return jsonResponse({
          cursor: 0,
          nextCursor: nextPull.nextCursor,
          hasMore: false,
          serverTime: '2026-12-06T22:16:00.000Z',
          changes: nextPull.changes,
        });
      }
      return jsonResponse({
        cursor: cursorSeq,
        nextCursor: cursorSeq,
        hasMore: false,
        serverTime: '2026-12-06T22:16:00.000Z',
        changes: [],
      });
    }

    return jsonResponse({ ok: true });
  };

  const apiClient = createCedarApiClient({
    baseUrl: 'https://api.example.com',
    fetchImpl,
  });

  const syncEngine = createWebSyncEngine(apiClient, storage, {
    syncHintDebounceMs: 0,
  });

  const mockCompressImage = vi.fn(async (file: File) => ({
    blob: new Blob([new Uint8Array([9, 8, 7, 6])], { type: 'image/webp' }),
    mimeType: 'image/webp',
    fileName: file.name.replace(/\.[^/.]+$/, '.webp'),
    width: 1200,
    height: 900,
    sizeBytes: 4,
  }));

  const utils = render(
    <ThemeProvider initialMode="light">
      <I18nProvider initialLocale={options.initialLocale ?? 'es'}>
        <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
          <AuthProvider syncWebSocket={false}>
            <NotesWorkspace
              saveDebounceMs={25}
              compressImage={options.workspaceProps?.compressImage ?? mockCompressImage}
              {...options.workspaceProps}
            />
          </AuthProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>,
  );

  // Wait for initial storage hydration
  await waitFor(() => {
    expect(screen.queryByLabelText('Cargando')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Loading')).not.toBeInTheDocument();
  });

  return {
    ...utils,
    storage,
    apiClient,
    syncEngine,
    pushedRequests,
    uploadedAttachments,
    mockCompressImage,
  };
}

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: 'note-1',
    userId: SAMPLE_USER.id,
    title: 'Lista de mercado',
    body: 'Comprar café en grano y pan integral',
    transcript: null,
    summary: null,
    captureType: 'text',
    aiEnabled: false,
    aiStatus: 'none',
    aiErrorCode: null,
    conflictCopyBody: null,
    pinned: false,
    archived: false,
    version: 1,
    syncSeq: 1,
    createdAt: '2026-12-06T20:00:00.000Z',
    updatedAt: '2026-12-06T20:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

describe('compressImageFile', () => {
  it('clamps max dimension to 1600px preserving aspect ratio and prefers image/webp', async () => {
    expect(computeClampedDimensions(3200, 1600)).toEqual({ width: 1600, height: 800 });
    expect(computeClampedDimensions(900, 2400)).toEqual({ width: 600, height: 1600 });
    expect(computeClampedDimensions(800, 600)).toEqual({ width: 800, height: 600 });

    const closeSpy = vi.fn();
    const encoderSpy = vi.fn(async ({ mimeType }: { mimeType: string }) => {
      return new Blob([new Uint8Array(128)], { type: mimeType });
    });

    const inputFile = createFakeFile('pizarra.PNG', 'image/png', 1024);
    const result = await compressImageFile(inputFile, {
      decodeImage: async () => ({ width: 3200, height: 1600, close: closeSpy }),
      encodeImage: encoderSpy,
    });

    expect(result.width).toBe(1600);
    expect(result.height).toBe(800);
    expect(result.mimeType).toBe('image/webp');
    expect(result.fileName).toBe('pizarra.webp');
    expect(result.sizeBytes).toBe(128);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(encoderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        targetWidth: 1600,
        targetHeight: 800,
        mimeType: 'image/webp',
        quality: 0.82,
      }),
    );
  });

  it('falls back to image/jpeg when webp encoding is unsupported and validates MIME and 5 MB cap', async () => {
    const inputFile = createFakeFile('apunte.jpg', 'image/jpeg', 2048);

    const fallbackResult = await compressImageFile(inputFile, {
      decodeImage: async () => ({ width: 1200, height: 900 }),
      encodeImage: async ({ mimeType }) => {
        if (mimeType === 'image/webp') {
          // Simulate browser returning PNG when WebP is unsupported
          return new Blob([new Uint8Array(64)], { type: 'image/png' });
        }
        return new Blob([new Uint8Array(96)], { type: 'image/jpeg' });
      },
    });

    expect(fallbackResult.mimeType).toBe('image/jpeg');
    expect(fallbackResult.fileName).toBe('apunte.jpg');

    const unsupportedFile = createFakeFile('anim.gif', 'image/gif', 128);
    await expect(compressImageFile(unsupportedFile)).rejects.toMatchObject({
      name: 'ImageCompressionError',
      code: 'UNSUPPORTED_MIME',
    });

    const hugeOutputBlob = new Blob([new Uint8Array(16)], { type: 'image/webp' });
    Object.defineProperty(hugeOutputBlob, 'size', {
      value: ATTACHMENT_LIMITS.MAX_IMAGE_BYTES + 1024,
    });

    await expect(
      compressImageFile(inputFile, {
        decodeImage: async () => ({ width: 1600, height: 1200 }),
        encodeImage: async () => hugeOutputBlob,
      }),
    ).rejects.toBeInstanceOf(ImageCompressionError);
  });
});

describe('useVoiceRecorder', () => {
  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.supportedMimes = new Set(['audio/webm;codecs=opus', 'audio/webm']);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('selects best supported MIME in priority order', () => {
    expect(
      pickSupportedVoiceMimeType(
        (mime) => mime === 'audio/mp4' || mime === 'audio/ogg;codecs=opus',
      ),
    ).toBe('audio/mp4');
    expect(pickSupportedVoiceMimeType((mime) => mime === 'audio/webm;codecs=opus')).toBe(
      'audio/webm;codecs=opus',
    );
  });

  it('auto-stops at hard cap of 300s, emits final recording, and shuts down stream tracks', async () => {
    vi.useFakeTimers();
    const { stream, stopTrack } = createFakeStream();
    const onComplete = vi.fn<(recording: VoiceRecordingResult) => void>();
    const onLimitReached = vi.fn();

    function RecorderHarness(): ReactNode {
      const recorder = useVoiceRecorder({
        maxDurationSeconds: ATTACHMENT_LIMITS.MAX_VOICE_SECONDS,
        onComplete,
        onLimitReached,
        mediaDevices: {
          getUserMedia: vi.fn(async () => stream),
        },
        mediaRecorderCtor: FakeMediaRecorder as unknown as MediaRecorderConstructorLike,
      });

      return (
        <div>
          <span data-testid="rec-status">{recorder.status}</span>
          <span data-testid="rec-duration">{recorder.durationSeconds}</span>
          <span data-testid="rec-warning">{String(recorder.isWarning)}</span>
          <span data-testid="rec-limit">{String(recorder.limitReached)}</span>
          <button type="button" onClick={() => void recorder.start()}>
            start
          </button>
          <button type="button" onClick={() => recorder.pause()}>
            pause
          </button>
          <button type="button" onClick={() => recorder.resume()}>
            resume
          </button>
        </div>
      );
    }

    render(<RecorderHarness />);

    await act(async () => {
      fireEvent.click(screen.getByText('start'));
    });

    expect(screen.getByTestId('rec-status')).toHaveTextContent('recording');

    // Advance 275s -> crosses 4:30 warning threshold
    await act(async () => {
      vi.advanceTimersByTime(275_000);
    });
    expect(screen.getByTestId('rec-warning')).toHaveTextContent('true');

    // Pause for 5s -> timer does not advance while paused
    await act(async () => {
      fireEvent.click(screen.getByText('pause'));
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.getByTestId('rec-status')).toHaveTextContent('paused');
    expect(screen.getByTestId('rec-duration')).toHaveTextContent('275');

    // Resume and reach hard 300s cap -> auto-stops!
    await act(async () => {
      fireEvent.click(screen.getByText('resume'));
      vi.advanceTimersByTime(25_200);
    });

    expect(screen.getByTestId('rec-status')).toHaveTextContent('recorded');
    expect(screen.getByTestId('rec-limit')).toHaveTextContent('true');
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(onLimitReached).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        mimeType: 'audio/webm;codecs=opus',
        durationSeconds: 300,
      }),
    );
  });

  it('surfaces permission denied error calmly when microphone access is rejected', async () => {
    const deniedError = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });

    function DeniedHarness(): ReactNode {
      const recorder = useVoiceRecorder({
        mediaDevices: {
          getUserMedia: vi.fn(async () => {
            throw deniedError;
          }),
        },
        mediaRecorderCtor: FakeMediaRecorder as unknown as MediaRecorderConstructorLike,
      });

      return (
        <div>
          <span data-testid="err-status">{recorder.status}</span>
          <span data-testid="err-code">{recorder.error?.code ?? 'none'}</span>
          <button type="button" onClick={() => void recorder.start()}>
            start
          </button>
        </div>
      );
    }

    render(<DeniedHarness />);

    await act(async () => {
      fireEvent.click(screen.getByText('start'));
    });

    expect(screen.getByTestId('err-status')).toHaveTextContent('error');
    expect(screen.getByTestId('err-code')).toHaveTextContent('PERMISSION_DENIED');
  });

  it('localizes generated voice filenames by locale (voice-note-* for en, nota-voz-* for es)', async () => {
    expect(buildVoiceFileName('audio/webm;codecs=opus', 'en')).toMatch(/^voice-note-.*\.webm$/);
    expect(buildVoiceFileName('audio/mp4', 'en')).toMatch(/^voice-note-.*\.m4a$/);
    expect(buildVoiceFileName('audio/webm;codecs=opus', 'es')).toMatch(/^nota-voz-.*\.webm$/);
    expect(buildVoiceFileName('audio/ogg;codecs=opus')).toMatch(/^nota-voz-.*\.ogg$/);

    const { stream } = createFakeStream();
    const onComplete = vi.fn<(recording: VoiceRecordingResult) => void>();

    function EnglishRecorderHarness(): ReactNode {
      const recorder = useVoiceRecorder({
        locale: 'en',
        onComplete,
        mediaDevices: { getUserMedia: vi.fn(async () => stream) },
        mediaRecorderCtor: FakeMediaRecorder as unknown as MediaRecorderConstructorLike,
      });

      return (
        <div>
          <button type="button" onClick={() => void recorder.start()}>
            start-en
          </button>
          <button type="button" onClick={() => void recorder.stop()}>
            stop-en
          </button>
        </div>
      );
    }

    render(<EnglishRecorderHarness />);

    await act(async () => {
      fireEvent.click(screen.getByText('start-en'));
    });
    await act(async () => {
      fireEvent.click(screen.getByText('stop-en'));
    });

    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        fileName: expect.stringMatching(/^voice-note-.*\.webm$/),
      }),
    );
  });
});

async function typeIntoRichEditor(editorEl: HTMLElement, text: string): Promise<void> {
  await act(async () => {
    editorEl.focus();
    const paragraph = editorEl.querySelector('p, h1, h2, h3') ?? editorEl;
    paragraph.textContent = text;
    fireEvent.input(editorEl);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

describe('noteMarkdown bidirectional serializer', () => {
  it('converts markdown headings, lists, quotes, and inline marks safely to HTML and back', () => {
    const md =
      '# Plan de producto\n\nTexto con **negrita**, *cursiva*, <u>subrayado</u> y ~~tachado~~\n- Primer punto\n- Segundo punto\n1. Paso uno\n> Cita destacada';
    const html = markdownToEditorHtml(md);

    expect(html).toContain('<h1>Plan de producto</h1>');
    expect(html).toContain('<strong>negrita</strong>');
    expect(html).toContain('<em>cursiva</em>');
    expect(html).toContain('<u>subrayado</u>');
    expect(html).toContain('<s>tachado</s>');
    expect(html).toContain('<ul><li><p>Primer punto</p></li><li><p>Segundo punto</p></li></ul>');
    expect(html).toContain('<ol><li><p>Paso uno</p></li></ol>');
    expect(html).toContain('<blockquote><p>Cita destacada</p></blockquote>');

    // Escapes arbitrary HTML to prevent XSS while keeping safe <u>
    const unsafeHtml = markdownToEditorHtml('<script>alert(1)</script> y <u>seguro</u>');
    expect(unsafeHtml).not.toContain('<script>');
    expect(unsafeHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(unsafeHtml).toContain('<u>seguro</u>');

    expect(deriveNoteTitle('# **Idea principal**\nDetalle')).toBe('Idea principal');
    expect(composeInitialNoteMarkdown({ title: 'Título previo', body: 'Cuerpo aparte' })).toBe(
      '# Título previo\nCuerpo aparte',
    );
    expect(
      composeInitialNoteMarkdown({ title: 'Título previo', body: '# Título previo\nCuerpo' }),
    ).toBe('# Título previo\nCuerpo');

    const roundTrip = editorJsonToMarkdown({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Encabezado' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Clave', marks: [{ type: 'bold' }, { type: 'underline' }] },
          ],
        },
      ],
    });
    expect(roundTrip).toBe('# Encabezado\n**<u>Clave</u>**');
  });
});

describe('NotesWorkspace integration', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    window.localStorage.clear();
    setNavigatorOnline(true);
    resetWebClients();
    FakeMediaRecorder.instances = [];
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:cedar-local-preview'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
    setNavigatorOnline(true);
    resetWebClients();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: originalCreateObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: originalRevokeObjectURL,
    });
    vi.restoreAllMocks();
  });

  it('creates and focuses a new note at 0ms when pressing N, and ignores N while typing in the rich editor', async () => {
    const { storage } = await renderNotesWorkspace({
      initialNotes: [
        makeNote({ id: 'note-existing', title: 'Nota previa', body: 'Texto inicial' }),
      ],
      online: false,
    });

    const richEditor = screen.getByTestId('note-rich-editor');
    expect(richEditor).toHaveTextContent('Nota previa');
    expect(richEditor).toHaveTextContent('Texto inicial');

    // Pressing N while focused inside the unified rich editor must be ignored
    richEditor.focus();
    fireEvent.keyDown(richEditor, { key: 'n' });
    expect(screen.getByTestId('notes-switcher-trigger')).toHaveTextContent('1');

    // Pressing Ctrl+N outside inputs must also be ignored
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    expect(screen.getByTestId('notes-switcher-trigger')).toHaveTextContent('1');

    // Pressing N outside inputs creates a new note immediately and focuses the unified canvas at 0ms
    fireEvent.keyDown(window, { key: 'n' });

    expect(document.activeElement).toBe(richEditor);
    expect(richEditor.textContent?.trim()).toBe('');
    expect(screen.getByTestId('notes-switcher-trigger')).toHaveTextContent('2');

    // Opening the Notes Switcher Popover displays both notes
    fireEvent.click(screen.getByTestId('notes-switcher-trigger'));
    const notesList = await screen.findByTestId('notes-switcher-list');
    expect(within(notesList).getAllByRole('listitem')).toHaveLength(2);

    await waitFor(async () => {
      const notes = await storage.listNotes();
      expect(notes).toHaveLength(2);
    });
  });

  it('persists unified rich-text edits and Planear con IA toggle optimistically offline and pushes mutations on reconnect', async () => {
    const { storage, pushedRequests } = await renderNotesWorkspace({
      initialNotes: [makeNote({ id: 'note-offline', title: '', body: '', aiEnabled: false })],
      online: false,
    });

    expect(screen.getByTestId('notes-sync-badge')).toHaveTextContent('Sin conexión');

    const richEditor = screen.getByTestId('note-rich-editor');
    await typeIntoRichEditor(richEditor, 'Reunión de diseño');

    const aiToggle = screen.getByRole('switch', { name: 'Planear con IA' });
    expect(aiToggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(aiToggle);

    expect(aiToggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Planear con IA activo')).toBeInTheDocument();

    await waitFor(async () => {
      const saved = await storage.getNote('note-offline');
      expect(saved?.title).toBe('Reunión de diseño');
      expect(saved?.body).toContain('Reunión de diseño');
      expect(saved?.aiEnabled).toBe(true);
      const outbox = await storage.listOutboxMutations();
      expect(outbox.length).toBeGreaterThanOrEqual(1);
    });

    expect(pushedRequests).toHaveLength(0);

    // Reconnect -> ClientsProvider triggers syncEngine.syncNow() -> mutations pushed & drained
    act(() => {
      setNavigatorOnline(true);
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(async () => {
      expect(pushedRequests.length).toBeGreaterThanOrEqual(1);
      expect(await storage.listOutboxMutations()).toHaveLength(0);
    });

    const pushedMutation = pushedRequests
      .flatMap((req) => req.mutations)
      .find((mut) => mut.entityId === 'note-offline' && mut.payload?.aiEnabled === true);
    expect(pushedMutation).toBeDefined();
    expect(pushedMutation?.payload?.title).toBe('Reunión de diseño');
  });

  it('shows calm validation toasts when attaching >3 images or >10MB PDF', async () => {
    await renderNotesWorkspace({
      initialNotes: [makeNote({ id: 'note-media', title: 'Adjuntos', body: 'Notas de prueba' })],
      online: false,
    });

    const imageInput = screen.getByTestId('notes-image-file-input');
    const fourImages = [
      createFakeFile('foto-1.png', 'image/png', 100),
      createFakeFile('foto-2.png', 'image/png', 100),
      createFakeFile('foto-3.png', 'image/png', 100),
      createFakeFile('foto-4.png', 'image/png', 100),
    ];

    fireEvent.change(imageInput, { target: { files: fourImages } });

    await waitFor(() => {
      expect(screen.getByText('Puedes adjuntar hasta 3 imágenes por nota')).toBeInTheDocument();
    });

    const pdfInput = screen.getByTestId('notes-pdf-file-input');
    const oversizedPdf = createFakeFile(
      'manual-grande.pdf',
      'application/pdf',
      ATTACHMENT_LIMITS.MAX_PDF_BYTES + 512,
    );

    fireEvent.change(pdfInput, { target: { files: [oversizedPdf] } });

    await waitFor(() => {
      expect(
        screen.getByText('Puedes adjuntar 1 PDF de hasta 10 MB y 15 páginas por nota'),
      ).toBeInTheDocument();
    });
  });

  it('surfaces OfflineAttachmentLimitError calmly after 5 pending offline attachments without losing note text', async () => {
    const noteA = makeNote({
      id: 'note-a',
      title: 'Nota A',
      body: 'Texto importante que nunca debe perderse',
      updatedAt: '2026-12-06T21:00:00.000Z',
    });
    const noteB = makeNote({
      id: 'note-b',
      title: 'Nota B',
      body: 'Segunda nota para adjuntos',
      updatedAt: '2026-12-06T20:00:00.000Z',
    });

    const { storage } = await renderNotesWorkspace({
      initialNotes: [noteA, noteB],
      online: false,
    });

    // Attach 3 images + 1 PDF on Nota A (4 offline attachments)
    fireEvent.change(screen.getByTestId('notes-image-file-input'), {
      target: {
        files: [
          createFakeFile('img-1.png', 'image/png', 200),
          createFakeFile('img-2.png', 'image/png', 200),
          createFakeFile('img-3.png', 'image/png', 200),
        ],
      },
    });
    await waitFor(async () => {
      expect(await storage.listOutboxAttachments()).toHaveLength(3);
    });

    fireEvent.change(screen.getByTestId('notes-pdf-file-input'), {
      target: { files: [createFakeFile('resumen-a.pdf', 'application/pdf', 1024)] },
    });
    await waitFor(async () => {
      expect(await storage.listOutboxAttachments()).toHaveLength(4);
    });

    // Switch to Nota B via the Notes Switcher Popover and attach 1 PDF (5th offline attachment -> allowed)
    fireEvent.click(screen.getByTestId('notes-switcher-trigger'));
    const switcherList = screen.getByTestId('notes-switcher-list');
    fireEvent.click(within(switcherList).getByRole('button', { name: /^Nota B/ }));
    fireEvent.change(screen.getByTestId('notes-pdf-file-input'), {
      target: { files: [createFakeFile('resumen-b.pdf', 'application/pdf', 1024)] },
    });
    await waitFor(async () => {
      expect(await storage.listOutboxAttachments()).toHaveLength(5);
    });

    // Attempting 6th offline attachment triggers OfflineAttachmentLimitError calmly without losing text
    const richEditor = screen.getByTestId('note-rich-editor');
    await typeIntoRichEditor(richEditor, 'Texto editado justo antes del límite offline');
    fireEvent.change(screen.getByTestId('notes-image-file-input'), {
      target: { files: [createFakeFile('img-6.png', 'image/png', 200)] },
    });

    await waitFor(() => {
      expect(
        screen.getByText(
          'Alcanzaste el límite de 5 adjuntos pendientes sin conexión. Conéctate para subirlos.',
        ),
      ).toBeInTheDocument();
    });

    // Verify note text is completely intact in both editor and storage
    expect(richEditor).toHaveTextContent('Texto editado justo antes del límite offline');
    await waitFor(async () => {
      const savedB = await storage.getNote('note-b');
      expect(savedB?.body).toContain('Texto editado justo antes del límite offline');
    });
    expect(await storage.listOutboxAttachments()).toHaveLength(5);
  });

  it('triggers Undo toast on delete and clicking Deshacer restores the note', async () => {
    const { storage } = await renderNotesWorkspace({
      initialNotes: [
        makeNote({ id: 'note-del', title: 'Idea del proyecto', body: 'Arquitectura modular' }),
      ],
      online: false,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar nota' }));

    await waitFor(() => {
      expect(screen.getByText('Nota eliminada')).toBeInTheDocument();
    });
    expect(screen.getByTestId('note-rich-editor').textContent?.trim()).toBe('');
    expect((await storage.listNotes()).length).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }));

    await waitFor(() => {
      const editor = screen.getByTestId('note-rich-editor');
      expect(editor).toHaveTextContent('Idea del proyecto');
      expect(editor).toHaveTextContent('Arquitectura modular');
    });

    await waitFor(async () => {
      const restored = await storage.getNote('note-del');
      expect(restored?.deletedAt).toBeNull();
      expect(restored?.title).toBe('Idea del proyecto');
    });
  });

  it('displays calm zero-data-loss notice on quota_blocked notes', async () => {
    await renderNotesWorkspace({
      initialNotes: [
        makeNote({
          id: 'note-quota',
          title: 'Plan semanal',
          body: 'Preparar presentación del lunes',
          aiEnabled: true,
          aiStatus: 'quota_blocked',
          aiErrorCode: 'INSUFFICIENT_CREDITS',
        }),
      ],
      online: true,
    });

    const banner = screen.getByTestId('quota-blocked-banner');
    expect(banner).toHaveTextContent('Sin créditos disponibles — tu nota se guardó');
    expect(screen.getByText('Sin créditos')).toBeInTheDocument();
    const editor = screen.getByTestId('note-rich-editor');
    expect(editor).toHaveTextContent('Plan semanal');
    expect(editor).toHaveTextContent('Preparar presentación del lunes');
  });

  it('integrates VoiceCapsule recording and R2 attachment playback + removal inside NoteEditor', async () => {
    const { stream } = createFakeStream();
    const { storage, apiClient } = await renderNotesWorkspace({
      initialNotes: [makeNote({ id: 'note-voice', title: 'Nota de voz', body: '' })],
      online: false,
      workspaceProps: {
        voiceRecorderOptions: {
          mediaDevices: { getUserMedia: vi.fn(async () => stream) },
          mediaRecorderCtor: FakeMediaRecorder as unknown as MediaRecorderConstructorLike,
        },
      },
    });

    // Click Grabar voz -> opens VoiceCapsule and begins recording
    fireEvent.click(screen.getByRole('button', { name: 'Grabar voz' }));

    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Cápsula de voz' })).toHaveAttribute(
        'data-state',
        'recording',
      );
    });

    // Stop recording -> attaches voice recording to note outbox
    const capsule = screen.getByRole('region', { name: 'Cápsula de voz' });
    fireEvent.click(within(capsule).getByRole('button', { name: 'Detener grabación' }));

    await waitFor(async () => {
      const queued = await storage.listOutboxAttachments();
      expect(queued).toHaveLength(1);
      expect(queued[0]?.kind).toBe('audio');
    });

    // Verify VoiceCapsule transitions to playback state with local preview URL, scrub slider, and rate pill
    await waitFor(() => {
      const capsule = screen.getByRole('region', { name: 'Cápsula de voz' });
      expect(capsule).toHaveAttribute('data-state', 'recorded');
      expect(capsule).toHaveAttribute('data-has-audio', 'true');
    });

    const externalAudio = document.querySelector<HTMLAudioElement>('audio[src]');
    expect(externalAudio).not.toBeNull();
    const capsuleEl = screen.getByRole('region', { name: 'Cápsula de voz' });
    const seekSlider = within(capsuleEl).getByRole('slider', { name: 'Posición de reproducción' });
    fireEvent.keyDown(seekSlider, { key: 'End' });
    expect(externalAudio?.currentTime).toBeGreaterThanOrEqual(1);

    const speedButton = within(capsuleEl).getByRole('button', { name: 'Velocidad 1x' });
    fireEvent.click(speedButton);
    expect(speedButton).toHaveTextContent('1.5x');
    expect(externalAudio?.playbackRate).toBe(1.5);
    fireEvent.click(speedButton);
    expect(speedButton).toHaveTextContent('2x');
    expect(externalAudio?.playbackRate).toBe(2);

    // Reconnect -> uploads voice recording -> switches playback URL to R2 /v1/attachments/:id/content
    act(() => {
      setNavigatorOnline(true);
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(async () => {
      expect(await storage.listOutboxAttachments()).toHaveLength(0);
      const uploaded = await storage.listAttachments('note-voice');
      expect(uploaded).toHaveLength(1);
      const expectedUrl = apiClient.attachments.getContentUrl(uploaded[0]?.id ?? '');
      const audioEls = document.querySelectorAll('audio[src]');
      expect(audioEls).toHaveLength(1);
      expect(audioEls[0]?.getAttribute('src')).toBe(expectedUrl);
    });

    // Remove the uploaded attachment via AttachmentCard remove button
    const removeAttachmentButton = screen.getByRole('button', { name: /Eliminar nota-voz\.webm/ });
    fireEvent.click(removeAttachmentButton);

    await waitFor(async () => {
      expect(await storage.listAttachments('note-voice')).toHaveLength(0);
    });
  });

  it('refreshes notes automatically when SyncSnapshot.cursor advances via SYNC_HINT and filters locally', async () => {
    const { syncEngine } = await renderNotesWorkspace({
      initialNotes: [makeNote({ id: 'note-local', title: 'Apunte local', body: 'Borrador' })],
      online: true,
      pullChangesQueue: [
        {
          nextCursor: 12,
          changes: [
            {
              syncSeq: 12,
              entityType: 'note',
              entityId: 'note-remote',
              op: 'upsert',
              version: 1,
              data: {
                userId: SAMPLE_USER.id,
                title: 'Nota sincronizada',
                body: 'Llegó desde otro dispositivo',
                captureType: 'text',
                aiEnabled: false,
                aiStatus: 'ready',
                pinned: false,
                archived: false,
              },
              updatedAt: '2026-12-06T22:20:00.000Z',
              deletedAt: null,
            },
          ],
        },
      ],
    });

    act(() => {
      syncEngine.handleSyncHint({ type: 'SYNC_HINT', seq: 12, entityType: 'note' });
    });

    await waitFor(() => {
      expect(screen.getByTestId('notes-switcher-trigger')).toHaveTextContent('2');
    });

    // Open Notes Switcher Popover to verify synced note and test local quick filter
    fireEvent.click(screen.getByTestId('notes-switcher-trigger'));
    const switcherList = screen.getByTestId('notes-switcher-list');
    expect(within(switcherList).getByText('Nota sincronizada')).toBeInTheDocument();

    const searchInput = within(switcherList).getByLabelText('Buscar');
    fireEvent.change(searchInput, { target: { value: 'sincronizada' } });
    expect(within(switcherList).getByText('Nota sincronizada')).toBeInTheDocument();
    expect(within(switcherList).queryByText('Apunte local')).not.toBeInTheDocument();
  });

  it('localizes VoiceCapsule, AttachmentCard, voice errors, and attachments section landmark in English mode', async () => {
    const deniedError = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });

    await renderNotesWorkspace({
      initialLocale: 'en',
      initialNotes: [makeNote({ id: 'note-en', title: 'Design notes', body: 'Calm capture' })],
      initialAttachments: [
        {
          id: 'att-en-1',
          noteId: 'note-en',
          userId: SAMPLE_USER.id,
          kind: 'pdf',
          mimeType: 'application/pdf',
          fileName: 'brief.pdf',
          sizeBytes: 2048,
          r2Key: 'users/user-ada/att-en-1.pdf',
          uploadStatus: 'uploaded',
          durationSeconds: null,
          widthPx: null,
          heightPx: null,
          pageCount: 3,
          extractedText: null,
          createdAt: '2026-12-06T22:00:00.000Z',
          updatedAt: '2026-12-06T22:00:00.000Z',
        },
      ],
      online: false,
      workspaceProps: {
        voiceRecorderOptions: {
          mediaDevices: {
            getUserMedia: vi.fn(async () => {
              throw deniedError;
            }),
          },
          mediaRecorderCtor: FakeMediaRecorder as unknown as MediaRecorderConstructorLike,
        },
      },
    });

    // Attachments container is a semantic <section> labelled by its heading
    const attachmentsRegion = screen.getByRole('region', { name: 'Attachments' });
    expect(attachmentsRegion.tagName).toBe('SECTION');
    expect(screen.getByText('3 pages')).toBeInTheDocument();
    expect(screen.getByText('Uploaded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove brief.pdf' })).toBeInTheDocument();

    // Triggering voice capture with denied permission renders localized English VoiceCapsule & error copy
    fireEvent.click(screen.getByRole('button', { name: 'Record voice' }));

    await waitFor(() => {
      const capsule = screen.getByRole('region', { name: 'Voice capsule' });
      expect(capsule).toHaveAttribute('data-state', 'error');
      expect(
        within(capsule).getAllByText('Microphone permission denied').length,
      ).toBeGreaterThanOrEqual(1);
    });
  });

  it('renders an immediate ready-to-write unified rich-text canvas with zero separate Title box and auto-creates on typing + rich formatting', async () => {
    const { storage } = await renderNotesWorkspace({
      initialNotes: [],
      online: false,
    });

    // Unified matte rich-text canvas & right Tasks side panel render immediately on arrival
    expect(screen.getByTestId('note-canvas')).toBeInTheDocument();
    expect(screen.getByTestId('tasks-side-panel')).toBeInTheDocument();
    expect(screen.queryByLabelText('Título')).not.toBeInTheDocument();
    expect(screen.getByTestId('notes-switcher-trigger')).toHaveTextContent('0');

    // Typing directly in the unified TipTap canvas auto-creates and persists the note
    const richEditor = screen.getByTestId('note-rich-editor');
    await typeIntoRichEditor(richEditor, 'Preparar agenda del sprint');

    await waitFor(() => {
      expect(screen.getByTestId('notes-switcher-trigger')).toHaveTextContent('1');
    });

    // Formatting button in floating toolbar turns active paragraph into a real WYSIWYG bullet list
    fireEvent.click(screen.getByRole('button', { name: 'Lista con viñetas' }));
    await waitFor(() => {
      expect(richEditor.querySelector('ul li')).not.toBeNull();
    });

    await waitFor(async () => {
      const savedNotes = await storage.listNotes();
      expect(savedNotes).toHaveLength(1);
      expect(savedNotes[0]?.body).toBe('- Preparar agenda del sprint');
      expect(savedNotes[0]?.title).toBe('Preparar agenda del sprint');
    });
  });

  it('supports inline docked Crear tarea and Filtros panels, subtasks, source quote highlight, and persistence', async () => {
    await renderNotesWorkspace({
      initialNotes: [
        makeNote({
          id: 'note-plan',
          title: 'Lanzamiento',
          body: 'Confirmar reserva del salón antes del viernes',
        }),
      ],
      online: false,
    });

    const tasksPanel = screen.getByTestId('tasks-side-panel');
    expect(within(tasksPanel).getByRole('heading', { name: 'Tareas' })).toBeInTheDocument();

    // Open inline docked Crear tarea panel with primary + button (zero dark backdrop)
    fireEvent.click(within(tasksPanel).getByRole('button', { name: 'Nueva tarea' }));
    const creator = await within(tasksPanel).findByTestId('quick-task-creator');

    fireEvent.change(within(creator).getByLabelText('Título'), {
      target: { value: 'Confirmar salón principal' },
    });
    fireEvent.change(within(creator).getByLabelText('Descripción'), {
      target: { value: 'Revisar capacidad y audio' },
    });
    fireEvent.change(within(creator).getByLabelText('Proyecto o etiqueta'), {
      target: { value: 'Evento' },
    });

    // Select status via minimalist dropdown row
    fireEvent.keyDown(within(creator).getByRole('button', { name: /Estado:/ }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'En proceso' }));

    // Select priority via compact tile dropdown
    fireEvent.keyDown(within(creator).getByRole('button', { name: /Prioridad/ }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Alta' }));

    // Pick today via architectural calendar popover
    fireEvent.click(within(creator).getByRole('button', { name: 'Fecha' }));
    const calendarGrid = await screen.findByTestId('calendar-days-grid');
    const todayCell = calendarGrid.querySelector<HTMLButtonElement>('button[data-today="true"]');
    expect(todayCell).not.toBeNull();
    fireEvent.click(todayCell as HTMLButtonElement);

    // Toggle inline subtasks drawer and add a subtask
    fireEvent.click(within(creator).getByRole('button', { name: 'Subtareas' }));
    fireEvent.change(within(creator).getByLabelText('Añadir subtarea…'), {
      target: { value: 'Enviar anticipo' },
    });
    fireEvent.click(within(creator).getByRole('button', { name: 'Añadir subtarea' }));
    fireEvent.click(within(creator).getByRole('button', { name: 'Crear' }));

    // Verify clean task row, description, priority, metadata, and collapsible subtask list
    expect(within(tasksPanel).getByText('Confirmar salón principal')).toBeInTheDocument();
    expect(within(tasksPanel).getByText('Revisar capacidad y audio')).toBeInTheDocument();
    expect(within(tasksPanel).getByText('En proceso')).toBeInTheDocument();
    expect(within(tasksPanel).getByText('Alta')).toBeInTheDocument();
    expect(within(tasksPanel).getByText('Evento')).toBeInTheDocument();
    expect(within(tasksPanel).getByText('Hoy')).toBeInTheDocument();
    expect(within(tasksPanel).getByText('Enviar anticipo')).toBeInTheDocument();
    expect(within(tasksPanel).getByText('0/1')).toBeInTheDocument();

    // Hovering a note-linked task highlights the source quote inside the active note canvas
    const taskCard = within(tasksPanel).getAllByRole('listitem')[0] as HTMLElement;
    fireEvent.mouseEnter(taskCard);
    expect(screen.getByTestId('highlighted-source-quote')).toHaveTextContent(
      'Confirmar reserva del salón antes del viernes',
    );
    fireEvent.mouseLeave(taskCard);
    expect(screen.queryByTestId('highlighted-source-quote')).not.toBeInTheDocument();

    // Check off subtask and collapse/expand subtasks
    fireEvent.click(within(tasksPanel).getByRole('checkbox', { name: 'Enviar anticipo' }));
    expect(within(tasksPanel).getByText('1/1')).toBeInTheDocument();

    const subtasksToggle = within(tasksPanel).getByRole('button', {
      name: /Mostrar u ocultar subtareas/,
    });
    fireEvent.click(subtasksToggle);
    await waitFor(() => {
      expect(within(tasksPanel).queryByText('Enviar anticipo')).not.toBeInTheDocument();
    });
    fireEvent.click(subtasksToggle);
    expect(within(tasksPanel).getByText('Enviar anticipo')).toBeInTheDocument();

    // Complete parent task and open inline docked Filtros panel to verify status filtering + hide completed
    fireEvent.click(
      within(tasksPanel).getByRole('checkbox', { name: 'Confirmar salón principal' }),
    );
    fireEvent.click(within(tasksPanel).getByRole('button', { name: 'Filtros' }));
    const filtersDrawer = within(tasksPanel).getByTestId('tasks-filters-drawer');

    fireEvent.click(within(filtersDrawer).getByRole('button', { name: /Pendiente/ }));
    fireEvent.click(within(filtersDrawer).getByRole('button', { name: 'Cerrar' }));
    expect(within(tasksPanel).queryByText('Confirmar salón principal')).not.toBeInTheDocument();

    fireEvent.click(within(tasksPanel).getByRole('button', { name: 'Filtros' }));
    const filtersDrawerAgain = within(tasksPanel).getByTestId('tasks-filters-drawer');
    fireEvent.click(within(filtersDrawerAgain).getByRole('button', { name: /Hecha/ }));
    fireEvent.click(within(filtersDrawerAgain).getByRole('button', { name: 'Cerrar' }));
    expect(within(tasksPanel).getByText('Confirmar salón principal')).toBeInTheDocument();

    fireEvent.click(within(tasksPanel).getByRole('button', { name: 'Filtros' }));
    const filtersDrawerThird = within(tasksPanel).getByTestId('tasks-filters-drawer');
    fireEvent.click(within(filtersDrawerThird).getByRole('button', { name: 'Ocultar' }));
    fireEvent.click(within(filtersDrawerThird).getByRole('button', { name: 'Cerrar' }));
    expect(within(tasksPanel).queryByText('Confirmar salón principal')).not.toBeInTheDocument();

    // Verify localStorage persistence
    const storedKey = `cedar-workspace-tasks-v1:${SAMPLE_USER.id}`;
    const storedRaw = window.localStorage.getItem(storedKey);
    expect(storedRaw).toContain('Confirmar salón principal');
  });

  it('opens Notes Switcher in a BottomSheet on narrow mobile viewports', async () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes('max-width: 959px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
      })),
    });

    try {
      await renderNotesWorkspace({
        initialNotes: [
          makeNote({ id: 'note-m1', title: 'Nota móvil', body: 'Contenido compacto' }),
        ],
        online: false,
      });

      fireEvent.click(screen.getByTestId('notes-switcher-trigger'));
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByText('Nota móvil')).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it('wires AiProposalTray extraction, task/event/in-mind acceptance, quote highlight, and inline AiActivityPanel dock', async () => {
    await renderNotesWorkspace({
      initialNotes: [
        makeNote({
          id: 'note-ai-live',
          title: 'Plan de lanzamiento',
          body: [
            '# Plan de lanzamiento',
            '- Enviar reporte financiero hoy a las 15:00 (urgente) #finanzas',
            '- Reunión de revisión mañana a las 10:00 en Sala Norte',
            '- En mente: evaluar nuevo formato de portada',
          ].join('\n'),
          aiEnabled: false,
        }),
      ],
      online: false,
    });

    // Enable Planear con IA -> triggers local extraction and mounts AiProposalTray
    fireEvent.click(screen.getByRole('switch', { name: 'Planear con IA' }));

    const tray = await screen.findByTestId('ai-proposal-tray');
    const taskRow = within(tray).getByTestId('proposal-task-0');

    // Hovering a proposed task highlights its sourceQuote in NoteEditor
    fireEvent.mouseEnter(taskRow);
    expect(screen.getByTestId('highlighted-source-quote')).toHaveTextContent(
      'Enviar reporte financiero hoy a las 15:00',
    );
    fireEvent.mouseLeave(taskRow);
    expect(screen.queryByTestId('highlighted-source-quote')).not.toBeInTheDocument();

    // Accept proposed task -> added directly to TasksSidePanel
    fireEvent.click(within(taskRow).getByRole('button', { name: /^Aceptar:/ }));
    const tasksPanel = screen.getByTestId('tasks-side-panel');
    await waitFor(() => {
      expect(within(tasksPanel).getByText(/Enviar reporte financiero/)).toBeInTheDocument();
    });

    // Accept proposed event -> persisted into useWorkspaceEvents
    const eventRow = within(tray).getByTestId('proposal-event-0');
    fireEvent.click(within(eventRow).getByRole('button', { name: /^Aceptar:/ }));
    await waitFor(() => {
      const storedEvents = readStoredWorkspaceEvents(SAMPLE_USER.id);
      expect(storedEvents.some((ev) => ev.title.includes('Reunión de revisión'))).toBe(true);
    });

    // Accept proposed in_mind item -> added as a quiet task tagged "En mente"
    const inMindRow = within(tray).getByTestId('proposal-in-mind-0');
    fireEvent.click(within(inMindRow).getByRole('button', { name: /^Aceptar:/ }));
    await waitFor(() => {
      expect(within(tasksPanel).getByText('En mente')).toBeInTheDocument();
    });

    // Clicking the Sparkles activity button opens AiActivityPanel inside the inline right dock
    fireEvent.click(within(tasksPanel).getByRole('button', { name: 'Actividad y créditos' }));
    const activityPanel = await within(tasksPanel).findByTestId('ai-activity-panel');
    expect(
      within(activityPanel).getByRole('heading', { name: 'Actividad IA' }),
    ).toBeInTheDocument();
    expect(readLocalAiActivity(SAMPLE_USER.id).length).toBeGreaterThanOrEqual(1);
  });

  it('reveals floating AiSelectionBar on editor text selection and runs quick actions (Crear tarea, Dividir en subtareas, Resumir)', async () => {
    await renderNotesWorkspace({
      initialNotes: [
        makeNote({
          id: 'note-sel',
          title: 'Borrador de entrega',
          body: 'Preparar demo; revisar métricas y luego compartir enlaces con el equipo',
          aiEnabled: false,
        }),
      ],
      online: false,
    });

    const richEditor = screen.getByTestId('note-rich-editor');
    const targetParagraph = richEditor.querySelector('p') ?? richEditor;
    const textNode = targetParagraph.firstChild;
    expect(textNode).not.toBeNull();

    const selectParagraphText = () => {
      const range = document.createRange();
      range.selectNodeContents(targetParagraph);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      fireEvent(document, new Event('selectionchange'));
    };

    // 1. Select text and run "Crear tarea"
    selectParagraphText();
    const barForTask = await screen.findByTestId('ai-selection-bar');
    fireEvent.click(within(barForTask).getByRole('button', { name: 'Crear tarea' }));

    const tasksPanel = screen.getByTestId('tasks-side-panel');
    await waitFor(() => {
      expect(within(tasksPanel).getByText(/Preparar demo; revisar métricas/)).toBeInTheDocument();
    });

    // 2. Re-select text and run "Dividir en subtareas"
    selectParagraphText();
    const bar = await screen.findByTestId('ai-selection-bar');
    fireEvent.click(within(bar).getByRole('button', { name: 'Dividir en subtareas' }));

    await waitFor(() => {
      expect(within(tasksPanel).getByText('Preparar demo')).toBeInTheDocument();
      expect(within(tasksPanel).getByText(/0\/[2-9]/)).toBeInTheDocument();
    });

    // 3. Re-select text and run "Resumir" -> appends crisp blockquote, preserves undo stack, and provides Undo toast
    selectParagraphText();
    const barAgain = await screen.findByTestId('ai-selection-bar');
    fireEvent.click(within(barAgain).getByRole('button', { name: 'Resumir' }));

    await waitFor(() => {
      expect(richEditor.querySelector('blockquote')).not.toBeNull();
      expect(richEditor).toHaveTextContent('Resumen:');
    });
    expect(screen.getByRole('button', { name: 'Deshacer edición' })).not.toBeDisabled();
    expect(
      readLocalAiActivity(SAMPLE_USER.id).some((entry) => entry.quickAction === 'summarize'),
    ).toBe(true);

    const toastRegion = screen.getByRole('region', { name: 'Notificaciones' });
    expect(within(toastRegion).getByText('Resumen añadido a la nota')).toBeInTheDocument();
    fireEvent.click(within(toastRegion).getByRole('button', { name: 'Deshacer' }));

    await waitFor(() => {
      expect(richEditor.querySelector('blockquote')).toBeNull();
      expect(richEditor).not.toHaveTextContent('Resumen:');
      expect(richEditor).toHaveTextContent('Preparar demo; revisar métricas');
    });
  });

  it('durably queues uploaded attachment deletions offline and replays DELETE on reconnect', async () => {
    const deletedAttachmentIds: string[] = [];
    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeNote({ id: 'note-att-del', title: 'Nota con PDF', body: 'Revisar contrato' }),
    );
    await storage.putAttachment({
      id: 'att-uploaded-1',
      noteId: 'note-att-del',
      userId: SAMPLE_USER.id,
      kind: 'pdf',
      mimeType: 'application/pdf',
      fileName: 'contrato.pdf',
      sizeBytes: 4096,
      r2Key: 'users/user-ada/att-uploaded-1.pdf',
      uploadStatus: 'uploaded',
      durationSeconds: null,
      widthPx: null,
      heightPx: null,
      pageCount: 2,
      extractedText: null,
      createdAt: '2026-12-06T22:00:00.000Z',
      updatedAt: '2026-12-06T22:00:00.000Z',
    });

    setNavigatorOnline(true);

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-att-del',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-08T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/attachments/') && init?.method === 'DELETE') {
        const match = /\/v1\/attachments\/([^/?]+)/.exec(url);
        if (match?.[1]) {
          deletedAttachmentIds.push(decodeURIComponent(match[1]));
        }
        return jsonResponse({ deleted: true });
      }
      if (url.includes('/v1/sync/push')) {
        const req = JSON.parse(String(init?.body ?? '{}')) as SyncPushRequest;
        return jsonResponse({
          serverSeq: 2,
          serverTime: '2026-12-06T22:15:00.000Z',
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            entityType: m.entityType,
            entityId: m.entityId,
            status: 'applied',
            serverVersion: 2,
            syncSeq: 2,
          })),
        });
      }
      if (url.includes('/v1/sync/pull')) {
        return jsonResponse({
          cursor: 2,
          nextCursor: 2,
          hasMore: false,
          serverTime: '2026-12-06T22:16:00.000Z',
          changes: [],
        });
      }
      return jsonResponse({ ok: true });
    };

    const apiClient = createCedarApiClient({ baseUrl: 'https://api.example.com', fetchImpl });
    const syncEngine = createWebSyncEngine(apiClient, storage, { syncHintDebounceMs: 0 });

    render(
      <ThemeProvider initialMode="light">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
            <AuthProvider syncWebSocket={false}>
              <NotesWorkspace saveDebounceMs={25} />
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>,
    );

    const removeBtn = await screen.findByRole('button', { name: 'Eliminar contrato.pdf' });

    // Go offline before deleting the uploaded attachment
    act(() => {
      setNavigatorOnline(false);
      window.dispatchEvent(new Event('offline'));
    });

    fireEvent.click(removeBtn);

    await waitFor(async () => {
      expect(await storage.listAttachments('note-att-del')).toHaveLength(0);
      const pendingDeletes = await storage.listOutboxAttachmentDeletes();
      expect(pendingDeletes).toHaveLength(1);
      expect(pendingDeletes[0]?.attachmentId).toBe('att-uploaded-1');
    });
    expect(deletedAttachmentIds).toEqual([]);

    // Reconnect -> SyncEngine replays queued DELETE against /v1/attachments/:id
    act(() => {
      setNavigatorOnline(true);
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(async () => {
      expect(deletedAttachmentIds).toEqual(['att-uploaded-1']);
      expect(await storage.listOutboxAttachmentDeletes()).toHaveLength(0);
    });
  });

  it('hydrates local cached notes immediately while auth session is loading when cached owner matches, and avoids redundant storage scans on save', async () => {
    window.localStorage.setItem(SYNC_OWNER_STORAGE_KEY, SAMPLE_USER.id);
    window.localStorage.setItem('cedar-cached-auth-user-v1', JSON.stringify(SAMPLE_USER));

    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeNote({ id: 'note-instant', title: 'Carga instantánea', body: 'Disponible sin RTT' }),
    );
    const listNotesSpy = vi.spyOn(storage, 'listNotes');

    let resolveSession!: (res: Response) => void;
    const pendingSessionPromise = new Promise<Response>((resolve) => {
      resolveSession = resolve;
    });

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return pendingSessionPromise;
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/sync/pull')) {
        return jsonResponse({
          cursor: 0,
          nextCursor: 0,
          hasMore: false,
          serverTime: '2026-12-06T22:16:00.000Z',
          changes: [],
        });
      }
      return jsonResponse({ ok: true });
    };

    const apiClient = createCedarApiClient({ baseUrl: 'https://api.example.com', fetchImpl });
    const syncEngine = createWebSyncEngine(apiClient, storage, { syncHintDebounceMs: 0 });
    setNavigatorOnline(false);

    render(
      <ThemeProvider initialMode="light">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
            <AuthProvider syncWebSocket={false}>
              <NotesWorkspace saveDebounceMs={20} />
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>,
    );

    // Note is hydrated immediately from local storage even though get-session has NOT resolved yet!
    await waitFor(() => {
      expect(screen.getByTestId('note-rich-editor')).toHaveTextContent('Disponible sin RTT');
    });

    // Resolve auth session now
    resolveSession(
      jsonResponse({
        session: {
          id: 'sess-instant',
          userId: SAMPLE_USER.id,
          expiresAt: '2026-12-08T00:00:00.000Z',
        },
        user: SAMPLE_USER,
      }),
    );

    await waitFor(() => {
      expect(listNotesSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    const scansBeforeEdit = listNotesSpy.mock.calls.length;

    // Editing and persisting locally while offline should NOT trigger extra listNotes() scans
    const richEditor = screen.getByTestId('note-rich-editor');
    await typeIntoRichEditor(richEditor, 'Edición local sin escaneos redundantes');
    await waitFor(async () => {
      const saved = await storage.getNote('note-instant');
      expect(saved?.body).toContain('Edición local sin escaneos redundantes');
    });
    expect(listNotesSpy.mock.calls.length).toBe(scansBeforeEdit);
  });

  it('selects the requested note when mounted under RouterProvider with ?note=<id>', async () => {
    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeNote({
        id: 'note-first',
        title: 'Primera nota',
        body: 'Contenido primero',
        updatedAt: '2026-12-06T22:00:00.000Z',
      }),
    );
    await storage.putNote(
      makeNote({
        id: 'note-target',
        title: 'Nota objetivo',
        body: 'Texto abierto desde paleta',
        updatedAt: '2026-12-06T20:00:00.000Z',
      }),
    );

    const apiClient = createCedarApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async () => jsonResponse(null),
    });
    const syncEngine = createWebSyncEngine(apiClient, storage, { syncHintDebounceMs: 0 });
    setNavigatorOnline(false);

    render(
      <ThemeProvider initialMode="light">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
            <AuthProvider syncWebSocket={false}>
              <RouterProvider initialUrl="/notes?note=note-target">
                <NotesWorkspace saveDebounceMs={25} />
              </RouterProvider>
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('note-rich-editor')).toHaveTextContent(
        'Texto abierto desde paleta',
      );
    });
  });

  it('opens CommandPalette from AppShell search ghost button or Ctrl+K and jumps to a selected note', async () => {
    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeNote({
        id: 'note-alpha',
        title: 'Bitácora inicial',
        body: 'Resumen general',
        updatedAt: '2026-12-06T22:00:00.000Z',
      }),
    );
    await storage.putNote(
      makeNote({
        id: 'note-beta',
        title: 'Diseño de calendario',
        body: 'Detalles de la vista semanal',
        updatedAt: '2026-12-06T20:00:00.000Z',
      }),
    );

    const apiClient = createCedarApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async () => jsonResponse(null),
    });
    const syncEngine = createWebSyncEngine(apiClient, storage, { syncHintDebounceMs: 0 });
    setNavigatorOnline(false);

    render(
      <ThemeProvider initialMode="light">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
            <AuthProvider syncWebSocket={false}>
              <RouterProvider initialUrl="/notes">
                <AppShell>
                  <NotesWorkspace saveDebounceMs={25} />
                </AppShell>
              </RouterProvider>
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('note-rich-editor')).toHaveTextContent('Resumen general');
    });

    const searchBtn = screen.getByRole('button', { name: /^Buscar · (Ctrl\+K|⌘K)$/ });
    expect(searchBtn).not.toHaveAttribute('title');
    fireEvent.click(searchBtn);

    const paletteDialog = await screen.findByRole('dialog');
    const searchInput = within(paletteDialog).getByRole('combobox');
    fireEvent.change(searchInput, { target: { value: 'calendario' } });

    const noteOption = await within(paletteDialog).findByRole('option', {
      name: /Diseño de calendario/,
    });
    fireEvent.click(noteOption);

    await waitFor(() => {
      expect(screen.getByTestId('note-rich-editor')).toHaveTextContent(
        'Detalles de la vista semanal',
      );
    });

    // Global Ctrl+K shortcut toggles the command palette open again
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});

describe('WorkspacePlaceholderRoute cohesive /tasks and /calendar views', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setNavigatorOnline(true);
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
  });

  function renderRouteSection(section: 'tasks' | 'calendar') {
    const storage = new InMemorySyncStorage();
    const apiClient = createCedarApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async () => jsonResponse(null),
    });
    const syncEngine = createWebSyncEngine(apiClient, storage);

    return render(
      <ThemeProvider initialMode="light">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
            <AuthProvider syncWebSocket={false}>
              <WorkspacePlaceholderRoute section={section} />
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>,
    );
  }

  it('defaults to clean List view on /tasks with inline docked Crear tarea, Board toggle, and Archivadas restore', async () => {
    renderRouteSection('tasks');

    expect(screen.getByRole('heading', { level: 1, name: 'Tareas' })).toBeInTheDocument();
    expect(screen.getByText('Aún no tienes tareas')).toBeInTheDocument();
    expect(screen.getByTestId('tasks-list-view')).toBeInTheDocument();
    expect(screen.queryByTestId('tasks-kanban-board')).not.toBeInTheDocument();

    // Create a task via the primary + button (inline right dock without dark backdrop)
    fireEvent.click(screen.getAllByRole('button', { name: 'Nueva tarea' })[0] as HTMLElement);
    const creator = await screen.findByTestId('quick-task-creator');
    fireEvent.change(within(creator).getByLabelText('Título'), {
      target: { value: 'Revisar calendario editorial' },
    });
    fireEvent.click(within(creator).getByRole('button', { name: 'Crear' }));

    expect(screen.getByTestId('tasks-list-view')).toHaveTextContent('Revisar calendario editorial');

    // Toggle to optional 3-column Kanban board view
    fireEvent.click(screen.getByRole('button', { name: 'Ver tablero' }));
    const board = screen.getByTestId('tasks-kanban-board');
    expect(within(board).getByRole('heading', { name: 'Pendiente' })).toBeInTheDocument();
    expect(within(board).getByRole('heading', { name: 'En proceso' })).toBeInTheDocument();
    expect(within(board).getByRole('heading', { name: 'Hecha' })).toBeInTheDocument();
    expect(within(board).getByText('Revisar calendario editorial')).toBeInTheDocument();

    // Switch back to clean List view
    fireEvent.click(screen.getByRole('button', { name: 'Ver lista' }));
    expect(screen.getByTestId('tasks-list-view')).toHaveTextContent('Revisar calendario editorial');

    // Open draggable TaskDetailModal by clicking the task title, trigger inline Archive confirm morph, and restore from Archivadas dock
    fireEvent.click(screen.getByRole('button', { name: 'Revisar calendario editorial' }));
    const inspector = await screen.findByTestId('task-detail-modal');
    expect(within(inspector).getByDisplayValue('Revisar calendario editorial')).toBeInTheDocument();

    fireEvent.click(within(inspector).getByRole('button', { name: 'Archivar tarea' }));
    const confirmBar = within(inspector).getByTestId('task-confirm-archive');
    fireEvent.click(within(confirmBar).getByRole('button', { name: 'Archivar' }));

    // The inspector plays a short exit morph before it unmounts
    await waitFor(() => {
      expect(screen.queryByTestId('task-detail-modal')).not.toBeInTheDocument();
    });
    expect(screen.queryByText('Revisar calendario editorial')).not.toBeInTheDocument();

    // Restore from inline docked Archivadas panel
    fireEvent.click(screen.getByRole('button', { name: 'Archivadas' }));
    const archivedDrawer = screen.getByTestId('tasks-archived-drawer');
    expect(within(archivedDrawer).getByText('Revisar calendario editorial')).toBeInTheDocument();
    fireEvent.click(within(archivedDrawer).getByRole('button', { name: 'Restaurar' }));
    expect(within(archivedDrawer).getByText('No hay tareas archivadas.')).toBeInTheDocument();
  });

  it('closes only the inspector chip popover on Escape, not the inspector itself', async () => {
    renderRouteSection('tasks');

    fireEvent.click(screen.getAllByRole('button', { name: 'Nueva tarea' })[0] as HTMLElement);
    const creator = await screen.findByTestId('quick-task-creator');
    fireEvent.change(within(creator).getByLabelText('Título'), {
      target: { value: 'Fijar fecha' },
    });
    fireEvent.click(within(creator).getByRole('button', { name: 'Crear' }));

    fireEvent.click(screen.getByRole('button', { name: 'Fijar fecha' }));
    const inspector = await screen.findByTestId('task-detail-modal');
    fireEvent.click(within(inspector).getByRole('button', { name: 'Fecha' }));
    const popover = await waitFor(() => {
      const layer = document.querySelector<HTMLElement>('[data-radix-popper-content-wrapper]');
      expect(layer).not.toBeNull();
      return layer as HTMLElement;
    });

    fireEvent.keyDown(popover, { key: 'Escape' });
    // Outlast the inspector's exit morph: it must not have started closing.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(screen.getByTestId('task-detail-modal')).toBeInTheDocument();

    // With no layer above it, Escape closes the inspector window.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('task-detail-modal')).not.toBeInTheDocument();
    });
  });

  it('confirms task archive and delete with an undoable pill toast on /tasks', async () => {
    renderRouteSection('tasks');

    fireEvent.click(screen.getAllByRole('button', { name: 'Nueva tarea' })[0] as HTMLElement);
    const creator = await screen.findByTestId('quick-task-creator');
    fireEvent.change(within(creator).getByLabelText('Título'), {
      target: { value: 'Enviar propuesta' },
    });
    fireEvent.click(within(creator).getByRole('button', { name: 'Crear' }));
    const list = screen.getByTestId('tasks-list-view');
    expect(list).toHaveTextContent('Enviar propuesta');

    // Archive → "Tarea archivada · Deshacer" brings it straight back
    fireEvent.click(screen.getByRole('button', { name: 'Enviar propuesta' }));
    const inspector = await screen.findByTestId('task-detail-modal');
    fireEvent.click(within(inspector).getByRole('button', { name: 'Archivar tarea' }));
    fireEvent.click(
      within(within(inspector).getByTestId('task-confirm-archive')).getByRole('button', {
        name: 'Archivar',
      }),
    );
    const toastRegion = screen.getByRole('region', { name: 'Notificaciones' });
    expect(toastRegion).toHaveClass('cedar-toast-region--top-center', 'cedar-toast-region--pill');
    expect(within(toastRegion).getByText('Tarea archivada')).toBeInTheDocument();
    fireEvent.click(within(toastRegion).getByRole('button', { name: 'Deshacer' }));
    await waitFor(() => {
      expect(screen.getByTestId('tasks-list-view')).toHaveTextContent('Enviar propuesta');
    });

    // Delete from the row → "Tarea eliminada · Deshacer" restores the exact task
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar tarea: Enviar propuesta' }));
    expect(within(toastRegion).getByText('Tarea eliminada')).toBeInTheDocument();
    fireEvent.click(within(toastRegion).getByRole('button', { name: 'Deshacer' }));
    await waitFor(() => {
      expect(screen.getByTestId('tasks-list-view')).toHaveTextContent('Enviar propuesta');
    });
  });

  it('renders Day / Week / Agenda tabs and rounded schedule surface on /calendar', async () => {
    renderRouteSection('calendar');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Calendario' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Tu agenda está despejada')).toBeInTheDocument();
    expect(screen.getByText('08:00')).toBeInTheDocument();

    // Switch between Día, Semana, and Agenda view radios
    fireEvent.click(screen.getByRole('radio', { name: 'Día' }));
    expect(screen.getByTestId('calendar-surface')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Agenda' }));
    expect(screen.getByText('Tu agenda está despejada')).toBeInTheDocument();

    // Add a calendar event via inline right dock
    fireEvent.click(screen.getAllByRole('button', { name: 'Nuevo evento' })[0] as HTMLElement);
    const eventDock = await screen.findByTestId('calendar-event-dock');
    fireEvent.change(within(eventDock).getByLabelText('Título'), {
      target: { value: 'Sesión de enfoque' },
    });
    fireEvent.click(within(eventDock).getByRole('button', { name: 'Crear' }));
    expect(screen.getByText('Sesión de enfoque')).toBeInTheDocument();
  });
});

describe('Notes tags, editable transcript, Markdown export, word stats, and PDF limits', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('adds, deduplicates, removes tags via Enter/comma/Backspace/Escape and filters NoteList by tag + search + pinned order', async () => {
    const pinnedWorkNote = makeNote({
      id: 'note-pinned-work',
      title: 'Roadmap Q4',
      body: 'Hitos principales del trimestre',
      pinned: true,
      tagSlugs: ['trabajo', 'prioridad', 'producto', 'q4'],
      updatedAt: '2026-12-06T18:00:00.000Z',
    });
    const recentWorkNote = makeNote({
      id: 'note-recent-work',
      title: 'Notas de sprint',
      body: 'Revisar métricas semanales',
      pinned: false,
      tagSlugs: ['trabajo'],
      updatedAt: '2026-12-06T22:00:00.000Z',
    });
    const personalNote = makeNote({
      id: 'note-personal',
      title: 'Compras del domingo',
      body: 'Café y fruta',
      pinned: false,
      tagSlugs: ['hogar'],
      updatedAt: '2026-12-06T21:00:00.000Z',
    });

    const { storage } = await renderNotesWorkspace({
      initialNotes: [pinnedWorkNote, recentWorkNote, personalNote],
    });

    // Active note is pinnedWorkNote (pinned sorts first)
    expect(screen.getByTestId('note-tag-chip-trabajo')).toBeInTheDocument();

    // Add a tag with Enter and another with comma (normalizes accents & deduplicates)
    fireEvent.click(screen.getByTestId('note-add-tag-trigger'));
    const tagInput = screen.getByTestId('note-tag-input');
    fireEvent.change(tagInput, { target: { value: 'Diseño Web' } });
    fireEvent.keyDown(tagInput, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('note-tag-chip-diseno-web')).toBeInTheDocument();
    });

    fireEvent.change(tagInput, { target: { value: 'Urgente,' } });
    await waitFor(() => {
      expect(screen.getByTestId('note-tag-chip-urgente')).toBeInTheDocument();
    });

    // Backspace when input is empty removes the last added tag ('urgente')
    fireEvent.keyDown(tagInput, { key: 'Backspace' });
    await waitFor(() => {
      expect(screen.queryByTestId('note-tag-chip-urgente')).not.toBeInTheDocument();
    });

    // Escape cancels inline tag input without committing draft
    fireEvent.change(tagInput, { target: { value: 'descartar' } });
    fireEvent.keyDown(tagInput, { key: 'Escape' });
    expect(screen.queryByTestId('note-tag-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('note-tag-chip-descartar')).not.toBeInTheDocument();

    // Remove tag via chip × button
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar etiqueta diseno-web' }));
    await waitFor(() => {
      expect(screen.queryByTestId('note-tag-chip-diseno-web')).not.toBeInTheDocument();
    });

    // Persisted normalized tagSlugs in storage
    await waitFor(async () => {
      const saved = await storage.getNote('note-pinned-work');
      expect(saved?.tagSlugs).toEqual(['trabajo', 'prioridad', 'producto', 'q4']);
    });

    // Open Notes switcher -> verify NoteList card chips (3 + '+1') and tag filter bar
    fireEvent.click(screen.getByTestId('notes-switcher-trigger'));
    const switcherList = await screen.findByTestId('notes-switcher-list');
    expect(within(switcherList).getByTestId('notes-tag-filter-bar')).toBeInTheDocument();
    expect(within(switcherList).getByText('+1')).toBeInTheDocument();

    // Filter by #trabajo -> hides personalNote and keeps pinnedWorkNote before recentWorkNote
    fireEvent.click(within(switcherList).getByTestId('notes-tag-filter-trabajo'));
    expect(within(switcherList).queryByText('Compras del domingo')).not.toBeInTheDocument();
    const listButtons = within(switcherList)
      .getAllByRole('button')
      .filter((btn) => btn.classList.contains('cedar-notes-list__item-btn'));
    expect(listButtons[0]).toHaveTextContent('Roadmap Q4');
    expect(listButtons[1]).toHaveTextContent('Notas de sprint');

    // Combine tag filter with search query
    const searchInput = within(switcherList).getByRole('searchbox');
    fireEvent.change(searchInput, { target: { value: 'métricas' } });
    expect(within(switcherList).queryByText('Roadmap Q4')).not.toBeInTheDocument();
    expect(within(switcherList).getByText('Notas de sprint')).toBeInTheDocument();
  });

  it('renders editable collapsible voice transcript with Insert into note and Re-analyze with AI actions', async () => {
    const voiceNote = makeNote({
      id: 'note-voice-transcript',
      title: 'Nota de voz',
      body: 'Resumen inicial',
      transcript: 'Llamar al contador mañana a las 11:00',
      captureType: 'voice',
      aiEnabled: true,
      aiStatus: 'ready',
    });

    const { storage } = await renderNotesWorkspace({
      initialNotes: [voiceNote],
      online: false,
    });

    const transcriptEditor = (await screen.findByTestId(
      'note-transcript-editor',
    )) as HTMLTextAreaElement;
    expect(transcriptEditor.value).toBe('Llamar al contador mañana a las 11:00');

    // Edit transcript and blur -> persists to storage
    fireEvent.change(transcriptEditor, {
      target: { value: 'Enviar factura al cliente hoy (urgente)' },
    });
    fireEvent.blur(transcriptEditor);

    await waitFor(async () => {
      const saved = await storage.getNote('note-voice-transcript');
      expect(saved?.transcript).toBe('Enviar factura al cliente hoy (urgente)');
    });

    // Click "Re-analizar con IA" -> re-runs extraction on edited transcript without audio re-transcription
    fireEvent.click(screen.getByRole('button', { name: 'Re-analizar con IA' }));
    const tray = await screen.findByTestId('ai-proposal-tray');
    await waitFor(() => {
      expect(within(tray).getByDisplayValue(/Enviar factura al cliente/i)).toBeInTheDocument();
    });

    // Click "Insertar en la nota" -> appends edited transcript into TipTap editor body
    fireEvent.click(screen.getByRole('button', { name: 'Insertar en la nota' }));
    await waitFor(() => {
      expect(screen.getByTestId('note-rich-editor')).toHaveTextContent(
        'Enviar factura al cliente hoy (urgente)',
      );
    });
  });

  it('copies Markdown, exports .md file, displays quiet word count stats (hidden when empty), and sets decoding=async on image preview', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-md');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    const richNote = makeNote({
      id: 'note-export-1',
      title: 'Guía Editorial',
      body: '# Guía Editorial\nUno dos tres cuatro cinco seis',
    });
    const imageAtt: NoteAttachment = {
      id: 'att-img-preview',
      noteId: 'note-export-1',
      userId: SAMPLE_USER.id,
      kind: 'image',
      mimeType: 'image/webp',
      fileName: 'boceto.webp',
      sizeBytes: 2048,
      r2Key: 'users/user-ada/boceto.webp',
      uploadStatus: 'uploaded',
      durationSeconds: null,
      widthPx: 800,
      heightPx: 600,
      pageCount: null,
      extractedText: null,
      createdAt: '2026-12-06T20:00:00.000Z',
      updatedAt: '2026-12-06T20:00:00.000Z',
    };

    await renderNotesWorkspace({
      initialNotes: [richNote],
      initialAttachments: [imageAtt],
    });

    // Quiet word count + reading time footer
    const stats = screen.getByTestId('note-word-stats');
    expect(stats).toHaveTextContent('8 palabras · 1 min');

    // Open attachment preview modal and assert decoding="async"
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir boceto.webp' }));
    const previewImg = await screen.findByAltText('boceto.webp');
    expect(previewImg).toHaveAttribute('decoding', 'async');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));

    // Open utility menu -> Copy Markdown
    fireEvent.keyDown(screen.getByTestId('note-more-actions-trigger'), { key: 'Enter' });
    const copyItem = await screen.findByTestId('note-copy-markdown-item');
    fireEvent.click(copyItem);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('# Guía Editorial'));
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Uno dos tres'));
    });

    // Open utility menu -> Export .md (URL.revokeObjectURL deferred for Safari/WebKit download safety)
    fireEvent.keyDown(screen.getByTestId('note-more-actions-trigger'), { key: 'Enter' });
    const exportItem = await screen.findByTestId('note-export-markdown-item');
    fireEvent.click(exportItem);
    expect(createObjectUrlSpy).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeObjectUrlSpy).not.toHaveBeenCalled();
    await waitFor(
      () => {
        expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-md');
      },
      { timeout: 2500 },
    );

    // Creating a new empty note hides word stats cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Nueva nota' }));
    await waitFor(() => {
      expect(screen.queryByTestId('note-word-stats')).not.toBeInTheDocument();
    });
  });

  it('enforces ATTACHMENT_LIMITS.MAX_PDFS_PER_NOTE (allows 3 PDFs and blocks the 4th)', async () => {
    const pdfNote = makeNote({
      id: 'note-pdfs',
      title: 'Contratos',
      body: 'Adjuntar los tres contratos',
    });

    await renderNotesWorkspace({
      initialNotes: [pdfNote],
      online: false,
    });

    const pdfInput = screen.getByTestId('notes-pdf-file-input');
    for (let i = 1; i <= ATTACHMENT_LIMITS.MAX_PDFS_PER_NOTE; i += 1) {
      fireEvent.change(pdfInput, {
        target: { files: [createFakeFile(`contrato-${i}.pdf`, 'application/pdf', 1024)] },
      });
      await waitFor(() => {
        expect(screen.getByRole('button', { name: `Abrir contrato-${i}.pdf` })).toBeInTheDocument();
      });
    }

    // 4th PDF triggers limit warning
    fireEvent.change(pdfInput, {
      target: { files: [createFakeFile('contrato-4.pdf', 'application/pdf', 1024)] },
    });
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Abrir contrato-4.pdf' }),
      ).not.toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Notificaciones' })).toBeInTheDocument();
    });
  });

  it('recovers soft-deleted notes from Trash scope and supports Updated, Created, and Title note sorting', async () => {
    const noteAlpha = makeNote({
      id: 'note-sort-alpha',
      title: 'Agenda mensual',
      body: 'Agenda mensual',
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-05T10:00:00.000Z',
    });
    const noteBeta = makeNote({
      id: 'note-sort-beta',
      title: 'Zafiro roadmap',
      body: 'Zafiro roadmap',
      createdAt: '2026-12-06T10:00:00.000Z',
      updatedAt: '2026-12-06T12:00:00.000Z',
    });
    const noteTrash = makeNote({
      id: 'note-trash-1',
      title: 'Borrador recuperable',
      body: 'Contenido importante',
      createdAt: '2026-12-03T10:00:00.000Z',
      updatedAt: '2026-12-04T10:00:00.000Z',
      deletedAt: '2026-12-06T18:00:00.000Z',
    });

    const { storage } = await renderNotesWorkspace({
      initialNotes: [noteAlpha, noteBeta, noteTrash],
      online: false,
    });

    fireEvent.click(screen.getByTestId('notes-switcher-trigger'));
    const switcherList = await screen.findByTestId('notes-switcher-list');

    // Default sort is Updated (Zafiro roadmap first)
    const getOrderedTitles = () =>
      within(switcherList)
        .getAllByRole('button')
        .filter((btn) => btn.classList.contains('cedar-notes-list__item-btn'))
        .map((btn) => btn.textContent ?? '');

    expect(getOrderedTitles()[0]).toContain('Zafiro roadmap');

    // Sort by Title -> Agenda mensual moves before Zafiro roadmap
    fireEvent.click(within(switcherList).getByTestId('notes-sort-title'));
    expect(getOrderedTitles()[0]).toContain('Agenda mensual');

    // Sort by Created -> Zafiro roadmap (Dec 6) before Agenda mensual (Dec 1)
    fireEvent.click(within(switcherList).getByTestId('notes-sort-created'));
    expect(getOrderedTitles()[0]).toContain('Zafiro roadmap');

    // Switch to Trash scope ("Eliminadas") and restore the soft-deleted note in 1 click
    fireEvent.click(within(switcherList).getByTestId('notes-scope-trash'));
    expect(within(switcherList).getByTestId('trashed-note-item-note-trash-1')).toHaveTextContent(
      'Borrador recuperable',
    );
    fireEvent.click(within(switcherList).getByTestId('restore-note-note-trash-1'));

    await waitFor(async () => {
      const restored = await storage.getNote('note-trash-1');
      expect(restored?.deletedAt).toBeNull();
      expect(screen.getByTestId('notes-switcher-trigger')).toHaveTextContent('3');
    });
  });

  it('restores keyboard focus to + Etiqueta trigger on Escape and empty Enter, appends conflict copy with a clean heading, and navigates quota CTA to /settings?tab=credits', async () => {
    const quotaConflictNote = makeNote({
      id: 'note-quota-focus',
      title: 'Plan de cierre',
      body: '# Plan de cierre\nTexto base',
      aiEnabled: true,
      aiStatus: 'quota_blocked',
      conflictCopyBody: 'Bloque remoto de respaldo',
    });

    const storage = new InMemorySyncStorage();
    await storage.putNote(quotaConflictNote);
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: { id: 'sess-q', userId: SAMPLE_USER.id, expiresAt: '2026-12-09T00:00:00.000Z' },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      return jsonResponse({ items: [], changes: [], nextCursor: 1, hasMore: false });
    };
    const apiClient = createCedarApiClient({ baseUrl: 'https://api.example.com', fetchImpl });
    const syncEngine = createWebSyncEngine(apiClient, storage, { syncHintDebounceMs: 0 });

    function RouterProbe() {
      const router = useRouter();
      return (
        <span data-testid="notes-router-probe">
          {router.pathname}
          {router.search}
        </span>
      );
    }

    render(
      <ThemeProvider initialMode="light">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
            <AuthProvider syncWebSocket={false}>
              <RouterProvider initialUrl="/notes">
                <NotesWorkspace saveDebounceMs={25} />
                <RouterProbe />
              </RouterProvider>
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByLabelText('Cargando')).not.toBeInTheDocument();
    });

    // Tag input Escape restores focus back to + Etiqueta trigger (not document.body)
    fireEvent.click(screen.getByTestId('note-add-tag-trigger'));
    const tagInputEsc = screen.getByTestId('note-tag-input');
    expect(document.activeElement).toBe(tagInputEsc);
    fireEvent.keyDown(tagInputEsc, { key: 'Escape' });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId('note-add-tag-trigger'));
    });

    // Tag input empty Enter also restores focus back to + Etiqueta trigger
    fireEvent.click(screen.getByTestId('note-add-tag-trigger'));
    const tagInputEnter = screen.getByTestId('note-tag-input');
    fireEvent.keyDown(tagInputEnter, { key: 'Enter' });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId('note-add-tag-trigger'));
    });

    // Conflict copy append uses a clean heading divider instead of dead `---`
    fireEvent.click(screen.getByRole('button', { name: 'Ver copia' }));
    const conflictDialog = await screen.findByRole('dialog');
    fireEvent.click(
      within(conflictDialog).getByRole('button', { name: 'Agregar al final de la nota' }),
    );
    await waitFor(async () => {
      const saved = await storage.getNote('note-quota-focus');
      expect(saved?.body).toContain('### Copia de conflicto');
      expect(saved?.body).not.toContain('\n---\n');
      expect(saved?.body).toContain('Bloque remoto de respaldo');
    });

    // Quota blocked banner shows "Ver créditos" CTA + reset hint and navigates to /settings?tab=credits
    const quotaBanner = screen.getByTestId('quota-blocked-banner');
    await waitFor(() => {
      expect(within(quotaBanner).getByTestId('quota-reset-hint')).toHaveTextContent(
        /Se renuevan el/i,
      );
    });
    fireEvent.click(within(quotaBanner).getByTestId('quota-view-credits-btn'));
    expect(screen.getByTestId('notes-router-probe')).toHaveTextContent('/settings?tab=credits');
  });
});
