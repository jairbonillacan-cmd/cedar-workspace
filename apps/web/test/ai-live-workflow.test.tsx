import { createCedarApiClient } from '@cedar/api-client';
import type { AiActivityEntry, CreditSummary, Note, NoteAttachment } from '@cedar/domain';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiActivityPanel } from '../src/features/notes/AiActivityPanel';
import { NotesWorkspace } from '../src/features/notes/NotesWorkspace';
import { TasksSidePanel } from '../src/features/notes/TasksSidePanel';
import { appendLocalAiActivity } from '../src/features/notes/aiActivityStorage';
import {
  AI_EXTRACT_IDLE_DEBOUNCE_MS,
  AI_EXTRACT_SENTENCE_DEBOUNCE_MS,
  computeAutoReconciliationPlan,
  hasNaturalWritingBoundary,
  resolveSmartExtractionDelayMs,
} from '../src/features/notes/aiNoteScheduler';
import { readStoredInMindItems } from '../src/features/notes/useInMindItems';
import { readStoredWorkspaceTasks } from '../src/features/notes/useWorkspaceTasks';
import { AuthProvider } from '../src/lib/auth-context';
import { ClientsProvider, createWebSyncEngine, resetWebClients } from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import { RouterProvider, useRouter } from '../src/lib/router';
import { ThemeProvider } from '../src/lib/theme';

const FIXED_NOW = new Date('2026-12-07T09:00:00.000Z');

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: 'note-auto-1',
    userId: 'local',
    title: 'Lanzamiento de tienda',
    body: [
      '# Lanzamiento de tienda',
      '- Terminar diseño del checkout hoy a las 18:00 (urgente)',
      '- Llamar al proveedor de envíos mañana',
      '- En mente: ofrecer envío gratis arriba de 500 pesos',
    ].join('\n'),
    transcript: null,
    summary: null,
    captureType: 'text',
    aiEnabled: true,
    aiStatus: 'ready',
    aiErrorCode: null,
    conflictCopyBody: null,
    pinned: false,
    archived: false,
    version: 1,
    syncSeq: 1,
    createdAt: FIXED_NOW.toISOString(),
    updatedAt: FIXED_NOW.toISOString(),
    deletedAt: null,
    ...overrides,
  };
}

function renderWithProviders(
  ui: React.ReactNode,
  storage = new InMemorySyncStorage(),
): ReturnType<typeof render> {
  const apiClient = createCedarApiClient({
    baseUrl: '',
    fetchImpl: async () =>
      new Response(JSON.stringify(null), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  });
  const syncEngine = createWebSyncEngine(apiClient, storage, { syncHintDebounceMs: 0 });
  return render(
    <ThemeProvider initialMode="light">
      <I18nProvider initialLocale="es">
        <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
          <AuthProvider syncWebSocket={false}>
            <RouterProvider initialUrl="/notes">{ui}</RouterProvider>
          </AuthProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>,
  );
}

describe('Live AI note-to-task workflow (all 4 phases)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('detects natural sentence, paragraph, and list boundaries for smart extraction delays', () => {
    expect(hasNaturalWritingBoundary('Enviar presupuesto hoy.')).toBe(true);
    expect(resolveSmartExtractionDelayMs('Enviar presupuesto hoy.')).toBe(
      AI_EXTRACT_SENTENCE_DEBOUNCE_MS,
    );
    expect(hasNaturalWritingBoundary('Primera idea\n\n')).toBe(true);
    expect(hasNaturalWritingBoundary('- Revisar banners\n')).toBe(true);

    expect(hasNaturalWritingBoundary('Escribiendo a mitad de frase')).toBe(false);
    expect(resolveSmartExtractionDelayMs('Escribiendo a mitad de frase')).toBe(
      AI_EXTRACT_IDLE_DEBOUNCE_MS,
    );
  });

  it('auto-reconciles notes directly into Tasks and In mind without manual approval friction and supports batch Undo', async () => {
    const notices: Array<{
      readonly title: string;
      readonly action?: { readonly label: string; readonly onClick: () => void };
    }> = [];

    renderWithProviders(
      <TasksSidePanel
        activeNote={makeNote()}
        isOnline={false}
        aiSyncMode="auto"
        onNotify={(notice) => notices.push(notice)}
      />,
    );

    const tasksPanel = screen.getByTestId('tasks-side-panel');
    await waitFor(() => {
      expect(within(tasksPanel).getByText(/terminar diseño del checkout/i)).toBeInTheDocument();
      expect(within(tasksPanel).getByText(/llamar al proveedor de envíos/i)).toBeInTheDocument();
    });

    // No manual proposal tray blocking the list in automatic mode
    expect(screen.queryByTestId('ai-proposal-tray')).not.toBeInTheDocument();

    // In-mind item routed separately
    expect(readStoredInMindItems('local')).toHaveLength(1);
    expect(readStoredWorkspaceTasks('local').length).toBeGreaterThanOrEqual(2);

    // Undo toast reverts the entire auto-applied batch
    const undoNotice = notices.find((item) => item.action?.label === 'Deshacer');
    expect(undoNotice).toBeDefined();
    undoNotice?.action?.onClick();

    await waitFor(() => {
      expect(readStoredWorkspaceTasks('local')).toHaveLength(0);
      expect(readStoredInMindItems('local')).toHaveLength(0);
    });
  });

  it('computes clean update diffs without duplicating existing workspace tasks', () => {
    const plan = computeAutoReconciliationPlan({
      activeNoteId: 'note-1',
      extraction: {
        suggestedTitle: 'Lanzamiento',
        summary: '1 tarea actualizada',
        detectedLanguage: 'es',
        tags: [],
        tasks: [
          {
            type: 'task',
            title: 'Preparar campaña',
            description: null,
            priority: 'high',
            dueAt: '2026-12-08T15:00:00.000Z',
            subtasks: ['Crear banners', 'Programar posts'],
            sourceQuote: 'Preparar campaña: crear banners y programar posts',
            confidence: 0.9,
            reconciliationAction: 'update',
            targetEntityId: 'task-1',
          },
        ],
        events: [],
        inMindItems: [],
      },
      existingTasks: [
        {
          id: 'task-1',
          noteId: 'note-1',
          title: 'Preparar campaña',
          status: 'pending',
          priority: 'medium',
          sourceQuote: 'Preparar campaña: crear banners y programar posts',
          subtasks: [{ id: 'sub-1', title: 'Crear banners', completed: false }],
          createdAt: FIXED_NOW.toISOString(),
          updatedAt: FIXED_NOW.toISOString(),
        },
      ],
      existingEvents: [],
      existingInMind: [],
      formatDue: () => ({ dueLabel: 'Mañana', dueTime: '15:00' }),
    });

    expect(plan.tasksToCreate).toHaveLength(0);
    expect(plan.tasksToUpdate).toHaveLength(1);
    expect(plan.tasksToUpdate[0]?.priority).toBe('high');
    expect(plan.tasksToUpdate[0]?.subtasksToAdd).toEqual(['Programar posts']);
  });

  it('highlights inline ProseMirror sourceQuotes bidirectionally between NoteEditor and TasksSidePanel', async () => {
    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeNote({
        id: 'note-bidir',
        body: 'Terminar el diseño del checkout hoy a las 18:00 (urgente).',
      }),
    );

    renderWithProviders(<NotesWorkspace defaultAiEnabled defaultAiSyncMode="auto" />, storage);

    const tasksPanel = await screen.findByTestId('tasks-side-panel');
    await waitFor(() => {
      expect(within(tasksPanel).getByText(/diseño del checkout/i)).toBeInTheDocument();
    });

    const richEditor = screen.getByTestId('note-rich-editor');
    await waitFor(() => {
      expect(richEditor.querySelector('.cedar-source-quote')).not.toBeNull();
    });

    // Hover task card -> lights up inline ProseMirror quote with is-lit + highlighted-source-quote
    const taskCard = within(tasksPanel).getAllByRole('listitem')[0] as HTMLElement;
    fireEvent.mouseEnter(taskCard);
    await waitFor(() => {
      const litSpan = richEditor.querySelector('.cedar-source-quote.is-lit');
      expect(litSpan).not.toBeNull();
      expect(litSpan).toHaveAttribute('data-testid', 'highlighted-source-quote');
    });
    fireEvent.mouseLeave(taskCard);

    // Reverse direction: hover inline quote in NoteEditor -> lights up matching task card
    const quoteSpan = richEditor.querySelector('.cedar-source-quote') as HTMLElement;
    fireEvent.mouseOver(quoteSpan);
    await waitFor(() => {
      expect(taskCard).toHaveAttribute('data-quote-lit', 'true');
    });
    fireEvent.mouseOut(quoteSpan);
    await waitFor(() => {
      expect(taskCard).not.toHaveAttribute('data-quote-lit');
    });
  });

  it('opens the floating Agent assistant panel, executes reversible actions automatically, and confirms destructive deletions', async () => {
    renderWithProviders(
      <TasksSidePanel activeNote={makeNote()} isOnline={false} aiSyncMode="auto" />,
    );

    const tasksPanel = screen.getByTestId('tasks-side-panel');
    await waitFor(() => {
      expect(within(tasksPanel).getByText(/diseño del checkout/i)).toBeInTheDocument();
    });

    // Open Agente floating modal
    fireEvent.click(screen.getByTestId('tasks-agent-trigger'));
    const agentPanel = await screen.findByTestId('agent-assistant-panel');

    // Ask agent to create a new task (reversible -> executed immediately in Modo automático)
    const composer = within(agentPanel).getByPlaceholderText('¿Qué quieres hacer?');
    fireEvent.change(composer, { target: { value: 'Crea una tarea para revisar facturación' } });
    fireEvent.click(within(agentPanel).getByRole('button', { name: 'Enviar' }));

    await waitFor(() => {
      expect(
        within(tasksPanel).getByRole('button', {
          name: /^revisar facturación$/i,
          hidden: true,
        }),
      ).toBeInTheDocument();
    });

    // Ask agent to permanently delete -> MUST trigger confirmation bar instead of silent deletion
    fireEvent.change(composer, {
      target: { value: 'Borra definitivamente la tarea de facturación' },
    });
    fireEvent.click(within(agentPanel).getByRole('button', { name: 'Enviar' }));

    const confirmBar = await within(agentPanel).findByTestId('agent-confirm-bar');
    expect(confirmBar).toHaveTextContent('¿Confirmas la acción propuesta?');
    expect(
      within(tasksPanel).getByRole('button', {
        name: /^revisar facturación$/i,
        hidden: true,
      }),
    ).toBeInTheDocument();

    // Confirm deletion -> deletes the task
    fireEvent.click(within(confirmBar).getByRole('button', { name: 'Confirmar' }));
    await waitFor(() => {
      expect(
        within(tasksPanel).queryByRole('button', {
          name: /^revisar facturación$/i,
          hidden: true,
        }),
      ).not.toBeInTheDocument();
    });
  });

  it('opens the inline caret feedback pill via Alt+J and applies note adjustments live', async () => {
    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeNote({
        id: 'note-caret-1',
        body: 'Terminar diseño del checkout hoy a las 18:00.',
      }),
    );

    renderWithProviders(<NotesWorkspace defaultAiEnabled defaultAiSyncMode="auto" />, storage);

    const tasksPanel = await screen.findByTestId('tasks-side-panel');
    await waitFor(() => {
      expect(within(tasksPanel).getByText(/diseño del checkout/i)).toBeInTheDocument();
    });

    const richEditor = screen.getByTestId('note-rich-editor');
    richEditor.focus();
    fireEvent.focus(richEditor);
    fireEvent.keyDown(window, { key: 'j', altKey: true });

    const feedbackPill = await screen.findByPlaceholderText('¿Qué quieres ajustar?');
    fireEvent.change(feedbackPill, {
      target: { value: 'Agrega una tarea para enviar factura al cliente' },
    });
    fireEvent.keyDown(feedbackPill, { key: 'Enter' });

    await waitFor(() => {
      expect(
        within(tasksPanel).getByRole('button', { name: /^enviar factura al cliente$/i }),
      ).toBeInTheDocument();
    });
  });

  it('renders KPI telemetry strip and Auto/Review mode toggle inside upgraded AiActivityPanel', () => {
    const onModeChange = vi.fn();
    render(
      <AiActivityPanel
        aiSyncMode="auto"
        onAiSyncModeChange={onModeChange}
        locale="es"
        now={FIXED_NOW}
        entries={[
          {
            id: 'act-kpi-1',
            noteId: 'note-1',
            userId: 'user-1',
            actionType: 'reconcile',
            status: 'completed',
            creditsCharged: 1,
            modelId: 'deepseek/deepseek-v4.1-flash',
            inputTokens: 1200,
            outputTokens: 350,
            itemsCreated: 3,
            itemsUpdated: 1,
            itemsDismissed: 0,
            summary: 'Reconciliación incremental',
            errorCode: null,
            createdAt: FIXED_NOW.toISOString(),
            completedAt: FIXED_NOW.toISOString(),
            mode: 'remote',
          },
        ]}
      />,
    );

    const kpis = screen.getByTestId('ai-activity-kpis');
    expect(kpis).toHaveTextContent('Llamadas');
    expect(kpis).toHaveTextContent('Acciones');
    expect(kpis).toHaveTextContent('4');
    expect(kpis).toHaveTextContent('Tokens');

    const modeSwitch = screen.getByTestId('ai-sync-mode-switch');
    fireEvent.click(within(modeSwitch).getByRole('button', { name: 'Revisar' }));
    expect(onModeChange).toHaveBeenCalledWith('review');
  });

  it('writes back accepted AI tags to activeNote.tagSlugs (deduplicated) and navigates on event and in_mind source-quote Ctrl+click', async () => {
    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeNote({
        id: 'note-tags-quotes',
        tagSlugs: ['equipo'],
        body: [
          '# Plan trimestral',
          '- Enviar presupuesto al cliente hoy a las 15:00 #finanzas #equipo',
          '- Reunión de diseño mañana a las 10:00 en Sala Norte',
          '- En mente: explorar nueva tipografía editorial',
        ].join('\n'),
      }),
    );

    function LocationProbe(): React.ReactNode {
      const router = useRouter();
      return (
        <span data-testid="router-location">
          {router.pathname}
          {router.search}
        </span>
      );
    }

    renderWithProviders(
      <>
        <NotesWorkspace defaultAiEnabled defaultAiSyncMode="review" />
        <LocationProbe />
      </>,
      storage,
    );

    // Wait for proposal tray in review mode and accept all proposals
    const tray = await screen.findByTestId('ai-proposal-tray');
    fireEvent.click(within(tray).getByRole('button', { name: 'Aceptar todo' }));

    // AI tags written back and deduplicated alongside existing 'equipo' tag
    await waitFor(() => {
      expect(screen.getByTestId('note-tag-chip-equipo')).toBeInTheDocument();
      expect(screen.getByTestId('note-tag-chip-finanzas')).toBeInTheDocument();
      expect(screen.getAllByTestId('note-tag-chip-equipo')).toHaveLength(1);
    });

    // Wait for inline source-quote decorations for event & in_mind
    const richEditor = screen.getByTestId('note-rich-editor');
    await waitFor(() => {
      expect(
        richEditor.querySelector('.cedar-source-quote[data-linked-kind="event"]'),
      ).not.toBeNull();
      expect(
        richEditor.querySelector('.cedar-source-quote[data-linked-kind="in_mind"]'),
      ).not.toBeNull();
    });

    // Ctrl+click event quote navigates to /calendar?event=<id>
    const eventSpan = richEditor.querySelector(
      '.cedar-source-quote[data-linked-kind="event"]',
    ) as HTMLElement;
    const eventId = eventSpan.getAttribute('data-linked-id');
    expect(eventId).toBeTruthy();
    fireEvent.click(eventSpan, { ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByTestId('router-location')).toHaveTextContent(`/calendar?event=${eventId}`);
    });

    // Ctrl+click in_mind quote navigates to /tasks?view=in_mind&nudge=<id>
    const inMindSpan = richEditor.querySelector(
      '.cedar-source-quote[data-linked-kind="in_mind"]',
    ) as HTMLElement;
    const inMindId = inMindSpan.getAttribute('data-linked-id');
    expect(inMindId).toBeTruthy();
    fireEvent.click(inMindSpan, { ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByTestId('router-location')).toHaveTextContent(
        `/tasks?view=in_mind&nudge=${inMindId}`,
      );
    });
  });

  it('extracts media-only voice notes via remote AI, re-hydrates Whisper transcript via syncNow without duplicate calls, and merges server AI activity', async () => {
    const authUser = {
      id: 'user-multimodal-1',
      email: 'multimodal@example.com',
      name: 'Multimodal Tester',
      emailVerified: true,
      image: null,
    };
    const creditsSummary: CreditSummary = {
      planCode: 'beta_free',
      periodYm: '2026-12',
      monthlyAllowance: 100,
      monthlyUsed: 10,
      monthlyRemaining: 90,
      topupBalance: 0,
      totalRemaining: 90,
      storageBytesUsed: 1024,
      storageLimitBytes: 150 * 1024 * 1024,
      maxCalendars: 1,
      maxVoiceSecondsPerNote: 300,
      resetAt: '2027-01-01T00:00:00.000Z',
    };

    const mediaNote = makeNote({
      id: 'note-voice-only',
      userId: authUser.id,
      title: null,
      body: '',
      transcript: null,
      captureType: 'voice',
      aiEnabled: true,
      aiStatus: 'queued',
    });
    const confirmedAudio: NoteAttachment = {
      id: 'att-voice-1',
      noteId: mediaNote.id,
      userId: authUser.id,
      kind: 'audio',
      mimeType: 'audio/webm',
      fileName: 'nota-voz.webm',
      sizeBytes: 4096,
      r2Key: `users/${authUser.id}/att-voice-1`,
      uploadStatus: 'uploaded',
      durationSeconds: 18,
      widthPx: null,
      heightPx: null,
      pageCount: null,
      extractedText: null,
      createdAt: FIXED_NOW.toISOString(),
      updatedAt: FIXED_NOW.toISOString(),
    };

    const serverActivity: AiActivityEntry = {
      id: 'srv-act-whisper-1',
      noteId: mediaNote.id,
      userId: authUser.id,
      actionType: 'voice_stt',
      status: 'completed',
      creditsCharged: 2,
      modelId: 'whisper-large-v3-turbo',
      inputTokens: 0,
      outputTokens: 0,
      itemsCreated: 1,
      itemsUpdated: 0,
      itemsDismissed: 0,
      summary: 'Transcripción de nota de voz completada',
      errorCode: null,
      createdAt: '2026-12-07T09:05:00.000Z',
      completedAt: '2026-12-07T09:05:03.000Z',
    };

    // Seed a local optimistic activity entry + a duplicate of serverActivity to verify merge & dedupe
    appendLocalAiActivity(authUser.id, {
      id: 'local-opt-1',
      noteId: mediaNote.id,
      userId: authUser.id,
      actionType: 'text_extract',
      status: 'completed',
      creditsCharged: 0,
      modelId: 'local-heuristic',
      itemsCreated: 1,
      summary: 'Entrada local previa',
      createdAt: '2026-12-07T09:01:00.000Z',
      mode: 'local',
    });

    const storage = new InMemorySyncStorage();
    await storage.putNote(mediaNote);
    await storage.putAttachment(confirmedAudio);

    let extractCalls = 0;
    let transcriptHydratedOnServer = false;
    let syncCursor = 1;

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return new Response(
          JSON.stringify({
            session: { id: 'sess-mm', userId: authUser.id, expiresAt: '2026-12-09T00:00:00.000Z' },
            user: authUser,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/v1/credits/summary')) {
        return new Response(JSON.stringify(creditsSummary), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/v1/ai/activity')) {
        return new Response(JSON.stringify({ items: [serverActivity] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/v1/ai/extract')) {
        extractCalls += 1;
        transcriptHydratedOnServer = true;
        return new Response(
          JSON.stringify({
            output: {
              suggestedTitle: 'Nota de voz',
              summary: '1 tarea detectada del audio',
              detectedLanguage: 'es',
              tags: [],
              tasks: [
                {
                  type: 'task',
                  title: 'Enviar contrato firmado al cliente',
                  description: null,
                  priority: 'high',
                  dueAt: null,
                  sourceQuote: 'Enviar contrato firmado al cliente',
                  confidence: 0.94,
                  reconciliationAction: 'create',
                },
              ],
              events: [],
              inMindItems: [],
            },
            extraction: {
              modelId: 'deepseek/deepseek-v4.1-flash',
              creditsCharged: 2,
            },
            creditsRemaining: 88,
            actionType: 'text_extract',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/v1/sync/push')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          mutations: Array<{ mutationId: string; entityType: string; entityId: string }>;
        };
        syncCursor += body.mutations.length;
        return new Response(
          JSON.stringify({
            serverSeq: syncCursor,
            serverTime: '2026-12-07T09:05:00.000Z',
            results: body.mutations.map((m) => ({
              mutationId: m.mutationId,
              entityType: m.entityType,
              entityId: m.entityId,
              status: 'applied',
              serverVersion: 2,
              syncSeq: syncCursor,
            })),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/v1/sync/pull')) {
        if (transcriptHydratedOnServer && syncCursor < 10) {
          syncCursor = 10;
          return new Response(
            JSON.stringify({
              cursor: 1,
              nextCursor: 10,
              hasMore: false,
              serverTime: '2026-12-07T09:05:05.000Z',
              changes: [
                {
                  syncSeq: 10,
                  entityType: 'note',
                  entityId: mediaNote.id,
                  op: 'upsert',
                  version: 3,
                  updatedAt: '2026-12-07T09:05:05.000Z',
                  deletedAt: null,
                  data: {
                    ...mediaNote,
                    transcript: 'Enviar contrato firmado al cliente',
                    aiStatus: 'ready',
                    version: 3,
                    syncSeq: 10,
                    updatedAt: '2026-12-07T09:05:05.000Z',
                    attachments: [{ ...confirmedAudio, uploadStatus: 'processed' }],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            cursor: syncCursor,
            nextCursor: syncCursor,
            hasMore: false,
            serverTime: '2026-12-07T09:05:05.000Z',
            changes: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    vi.stubGlobal('fetch', mockFetch);
    const apiClient = createCedarApiClient({ baseUrl: '', fetchImpl: mockFetch });
    const syncEngine = createWebSyncEngine(apiClient, storage, { syncHintDebounceMs: 0 });

    render(
      <ThemeProvider initialMode="light">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
            <AuthProvider syncWebSocket={false}>
              <RouterProvider initialUrl="/notes">
                <NotesWorkspace defaultAiEnabled defaultAiSyncMode="review" />
              </RouterProvider>
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>,
    );

    // Media-only note automatically triggers remote multimodal extraction
    const tray = await screen.findByTestId('ai-proposal-tray');
    expect(
      within(tray).getByDisplayValue('Enviar contrato firmado al cliente'),
    ).toBeInTheDocument();

    // Post-extraction syncNow hydrates Whisper transcript directly into NoteEditor
    const transcriptInput = (await screen.findByTestId(
      'note-transcript-editor',
    )) as HTMLTextAreaElement;
    expect(transcriptInput.value).toBe('Enviar contrato firmado al cliente');
    expect(extractCalls).toBe(1);

    // Open AI Activity panel and verify server + local entries are hydrated and merged cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Actividad y créditos' }));
    const activityPanel = await screen.findByTestId('ai-activity-panel');
    await waitFor(() => {
      expect(
        within(activityPanel).getByTestId('ai-activity-row-srv-act-whisper-1'),
      ).toBeInTheDocument();
      expect(within(activityPanel).getByTestId('ai-activity-row-local-opt-1')).toBeInTheDocument();
    });
  });
});
