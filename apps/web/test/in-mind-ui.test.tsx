import { type AuthUser, createCedarApiClient } from '@cedar/api-client';
import type { CreditSummary, Note } from '@cedar/domain';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type TasksPanelNotice,
  TasksSidePanel,
  readStoredWorkspaceTasks,
} from '../src/features/notes/TasksSidePanel';
import {
  readStoredInMindItems,
  writeStoredInMindItems,
} from '../src/features/notes/useInMindItems';
import { AuthProvider } from '../src/lib/auth-context';
import { ClientsProvider, createWebSyncEngine, resetWebClients } from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import { readOfflineEntityQueue } from '../src/lib/offline-entity-queue';
import { RouterProvider, useRouter } from '../src/lib/router';
import { ThemeProvider } from '../src/lib/theme';
import WorkspacePlaceholderRoute from '../src/routes/WorkspacePlaceholderRoute';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: 'note-in-mind-1',
    userId: 'local',
    title: 'Notas de arquitectura',
    body: ['# Notas de arquitectura', '- En mente: comparar motores de búsqueda locales'].join(
      '\n',
    ),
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
    createdAt: '2026-12-07T10:00:00.000Z',
    updatedAt: '2026-12-07T10:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

interface RenderOptions {
  readonly initialUrl?: string;
  readonly locale?: 'es' | 'en';
  readonly fetchImpl?: typeof fetch;
}

function renderWithProviders(ui: ReactNode, options: RenderOptions = {}) {
  const storage = new InMemorySyncStorage();
  const apiClient = createCedarApiClient({
    baseUrl: 'https://api.example.com',
    fetchImpl: options.fetchImpl ?? (async () => jsonResponse(null)),
  });
  const syncEngine = createWebSyncEngine(apiClient, storage, { syncHintDebounceMs: 0 });

  return render(
    <ThemeProvider initialMode="light">
      <I18nProvider initialLocale={options.locale ?? 'es'}>
        <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
          <AuthProvider syncWebSocket={false}>
            <RouterProvider initialUrl={options.initialUrl ?? '/tasks'}>{ui}</RouterProvider>
          </AuthProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>,
  );
}

describe('En mente UI on /tasks and TasksSidePanel AI proposals', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('defaults /tasks to List view, toggles into En mente, and honors ?view=in_mind deep-link', () => {
    renderWithProviders(<WorkspacePlaceholderRoute section="tasks" />, {
      initialUrl: '/tasks',
    });

    expect(screen.getByTestId('tasks-list-view')).toBeInTheDocument();
    expect(screen.queryByTestId('tasks-in-mind-view')).not.toBeInTheDocument();

    const toggle = screen.getByTestId('tasks-in-mind-toggle');
    expect(toggle).toHaveTextContent('En mente');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const inMindView = screen.getByTestId('tasks-in-mind-view');
    expect(within(inMindView).getByText('Nada en mente todavía')).toBeInTheDocument();

    // Toggling off returns cleanly to List view
    fireEvent.click(toggle);
    expect(screen.getByTestId('tasks-list-view')).toBeInTheDocument();
    expect(screen.queryByTestId('tasks-in-mind-view')).not.toBeInTheDocument();

    cleanup();

    // Deep-linking with ?view=in_mind opens directly into En mente view
    renderWithProviders(<WorkspacePlaceholderRoute section="tasks" />, {
      initialUrl: '/tasks?view=in_mind',
    });

    expect(screen.getByTestId('tasks-in-mind-view')).toBeInTheDocument();
    expect(screen.getByTestId('tasks-in-mind-toggle')).toHaveAttribute('aria-pressed', 'true');

    // Switching back via the List icon action leaves En mente cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Ver lista' }));
    expect(screen.getByTestId('tasks-list-view')).toBeInTheDocument();
  });

  it('supports IME-safe quick capture in En mente view via Enter and submit button', () => {
    renderWithProviders(<WorkspacePlaceholderRoute section="tasks" />, {
      initialUrl: '/tasks?view=in_mind',
    });

    const input = screen.getByPlaceholderText('Guardar algo en mente…');
    fireEvent.change(input, { target: { value: 'Explorar tipografía editorial' } });

    // Confirming IME keydown (isComposing or keyCode 229) must NOT submit prematurely
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(readStoredInMindItems('local')).toHaveLength(0);
    expect(input).toHaveValue('Explorar tipografía editorial');

    // Regular Enter submits cleanly and clears draft
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveValue('');

    const inMindView = screen.getByTestId('tasks-in-mind-view');
    expect(within(inMindView).getByText('Explorar tipografía editorial')).toBeInTheDocument();
    expect(within(inMindView).getByText(/Recordatorio en 3 días/)).toBeInTheDocument();
    expect(screen.getByTestId('tasks-in-mind-toggle')).toHaveTextContent('1');

    // Adding a second item via the explicit Guardar button
    fireEvent.change(input, { target: { value: 'Revisar plan de respaldos' } });
    fireEvent.click(within(inMindView).getByRole('button', { name: 'Guardar' }));

    expect(within(inMindView).getByText('Revisar plan de respaldos')).toBeInTheDocument();
    expect(screen.getByTestId('tasks-in-mind-toggle')).toHaveTextContent('2');
    expect(readStoredInMindItems('local')).toHaveLength(2);
  });

  it('executes Posponer 3 días, Agendar hoy (with guest task sync + Undo toast), and Listo', async () => {
    const now = Date.now();
    writeStoredInMindItems('local', [
      {
        id: 'inmind-seed-1',
        title: 'Evaluar servidor de pruebas',
        context: 'Comparar latencia regional antes del próximo ciclo',
        status: 'active',
        nudgeIntervalDays: 5,
        nextNudgeAt: new Date(now + 5 * 86_400_000).toISOString(),
        nudgeCount: 0,
        ignoredNudgeCount: 0,
        sourceNoteId: 'note-arch',
        sourceQuote: 'Evaluar servidor de pruebas',
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now).toISOString(),
      },
      {
        id: 'inmind-seed-2',
        title: 'Renovar certificado interno',
        context: null,
        status: 'active',
        nudgeIntervalDays: 4,
        nextNudgeAt: new Date(now + 4 * 86_400_000).toISOString(),
        nudgeCount: 0,
        ignoredNudgeCount: 0,
        sourceNoteId: null,
        sourceQuote: null,
        createdAt: new Date(now - 1000).toISOString(),
        updatedAt: new Date(now - 1000).toISOString(),
      },
    ]);

    renderWithProviders(<WorkspacePlaceholderRoute section="tasks" />, {
      initialUrl: '/tasks?view=in_mind',
    });

    const inMindView = screen.getByTestId('tasks-in-mind-view');
    const firstCard = inMindView.querySelector<HTMLElement>('[data-in-mind-id="inmind-seed-1"]');
    expect(firstCard).not.toBeNull();
    expect(
      within(firstCard as HTMLElement).getByText(
        'Comparar latencia regional antes del próximo ciclo',
      ),
    ).toBeInTheDocument();

    // 1. Posponer 3 días updates status and schedule hint
    fireEvent.click(
      within(firstCard as HTMLElement).getByRole('button', { name: 'Posponer 3 días' }),
    );
    expect(within(firstCard as HTMLElement).getByText('Pospuesto')).toBeInTheDocument();
    expect(
      within(firstCard as HTMLElement).getByText(/Recordatorio en 3 días/),
    ).toBeInTheDocument();
    const snoozedStored = readStoredInMindItems('local').find(
      (item) => item.id === 'inmind-seed-1',
    );
    expect(snoozedStored?.status).toBe('snoozed');
    expect(snoozedStored?.nudgeIntervalDays).toBe(3);

    // 2. Agendar hoy moves item into tasks list in guest mode and displays Undo toast
    fireEvent.click(within(firstCard as HTMLElement).getByRole('button', { name: 'Agendar hoy' }));
    await waitFor(() => {
      expect(readStoredInMindItems('local').some((item) => item.id === 'inmind-seed-1')).toBe(
        false,
      );
      expect(inMindView.querySelector('[data-in-mind-id="inmind-seed-1"]')).toBeNull();
    });
    const syncedTasks = readStoredWorkspaceTasks('local');
    expect(syncedTasks).toHaveLength(1);
    expect(syncedTasks[0]).toMatchObject({
      title: 'Evaluar servidor de pruebas',
      description: 'Comparar latencia regional antes del próximo ciclo',
      dueLabel: 'Hoy',
      noteId: 'note-arch',
    });

    const toastRegion = screen.getByRole('region', { name: 'Notificaciones' });
    expect(await within(toastRegion).findByText('Agendado para hoy')).toBeInTheDocument();

    // Undo restores the En mente item and rolls back the guest scheduled task
    fireEvent.click(within(toastRegion).getByRole('button', { name: 'Deshacer' }));
    await waitFor(() => {
      expect(readStoredWorkspaceTasks('local')).toHaveLength(0);
      expect(
        readStoredInMindItems('local').some((item) => item.title === 'Evaluar servidor de pruebas'),
      ).toBe(true);
    });

    // Schedule again so it appears in Lista view
    const restoredCard = within(inMindView)
      .getByText('Evaluar servidor de pruebas')
      .closest('article') as HTMLElement;
    fireEvent.click(within(restoredCard).getByRole('button', { name: 'Agendar hoy' }));
    await waitFor(() => {
      expect(readStoredWorkspaceTasks('local')).toHaveLength(1);
    });

    // 3. Listo completes the remaining En mente item
    const secondCard = inMindView.querySelector<HTMLElement>('[data-in-mind-id="inmind-seed-2"]');
    expect(secondCard).not.toBeNull();
    fireEvent.click(within(secondCard as HTMLElement).getByRole('button', { name: 'Listo' }));

    await waitFor(() => {
      expect(readStoredInMindItems('local')).toHaveLength(0);
      expect(within(inMindView).getByText('Nada en mente todavía')).toBeInTheDocument();
    });

    // Switching back to Lista confirms the scheduled task is present with "Hoy"
    fireEvent.click(screen.getByRole('button', { name: 'Ver lista' }));
    const listView = screen.getByTestId('tasks-list-view');
    expect(within(listView).getByText('Evaluar servidor de pruebas')).toBeInTheDocument();
    expect(within(listView).getByText('Hoy')).toBeInTheDocument();
  });

  it('localizes En mente view controls, empty state, and card actions in English', () => {
    renderWithProviders(<WorkspacePlaceholderRoute section="tasks" />, {
      initialUrl: '/tasks?view=in_mind',
      locale: 'en',
    });

    const inMindView = screen.getByTestId('tasks-in-mind-view');
    expect(screen.getByTestId('tasks-in-mind-toggle')).toHaveTextContent('In mind');
    expect(within(inMindView).getByText('Nothing in mind yet')).toBeInTheDocument();

    const input = screen.getByPlaceholderText('Keep something in mind…');
    fireEvent.change(input, { target: { value: 'Audit typography scale' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(within(inMindView).getByText('Audit typography scale')).toBeInTheDocument();
    expect(within(inMindView).getByText(/Reminder in 3 days/)).toBeInTheDocument();
    expect(within(inMindView).getByRole('button', { name: 'Schedule today' })).toBeInTheDocument();
    expect(within(inMindView).getByRole('button', { name: 'Snooze 3 days' })).toBeInTheDocument();
    expect(within(inMindView).getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('persists accepted AI inMindItems proposals from TasksSidePanel via useInMindItems (single + accept all)', async () => {
    const notices: TasksPanelNotice[] = [];
    const note = makeNote();

    function LocationProbe(): ReactNode {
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
        <TasksSidePanel
          activeNote={note}
          isOnline={false}
          onNotify={(notice) => notices.push(notice)}
        />
        <LocationProbe />
      </>,
      { initialUrl: '/notes' },
    );

    const tray = await screen.findByTestId('ai-proposal-tray');
    const inMindProposalRow = within(tray).getByTestId('proposal-in-mind-0');

    fireEvent.click(within(inMindProposalRow).getByRole('button', { name: /^Aceptar:/ }));

    await waitFor(() => {
      const storedInMind = readStoredInMindItems('local');
      expect(storedInMind).toHaveLength(1);
      expect(storedInMind[0]?.title).toMatch(/Comparar motores de búsqueda locales/i);
      expect(storedInMind[0]?.sourceNoteId).toBe(note.id);
      expect(storedInMind[0]?.nudgeIntervalDays).toBeGreaterThanOrEqual(1);
      expect(storedInMind[0]?.nextNudgeAt).toBeTruthy();
    });

    // Must NOT flatten into a generic workspace task
    expect(readStoredWorkspaceTasks('local')).toHaveLength(0);

    // Clean toast feedback
    expect(notices.some((entry) => entry.title.includes('Guardado en En mente'))).toBe(true);

    // Clicking the quiet En mente strip jumps to /tasks?view=in_mind
    const jumpLink = screen.getByTestId('tasks-panel-in-mind-link');
    expect(jumpLink).toHaveTextContent('En mente');
    expect(jumpLink).toHaveTextContent('1');
    fireEvent.click(jumpLink);
    expect(screen.getByTestId('router-location')).toHaveTextContent('/tasks?view=in_mind');

    // Verify Accept All routes tasks -> useWorkspaceTasks and inMindItems -> useInMindItems
    cleanup();
    window.localStorage.clear();
    const noticesAll: TasksPanelNotice[] = [];
    const mixedNote = makeNote({
      id: 'note-mixed-all',
      body: [
        '# Resumen de equipo',
        '- Enviar minutas hoy a las 16:00 (alta)',
        '- En mente: diseñar guía de bienvenida',
      ].join('\n'),
    });

    renderWithProviders(
      <TasksSidePanel
        activeNote={mixedNote}
        isOnline={false}
        onNotify={(notice) => noticesAll.push(notice)}
      />,
      { initialUrl: '/notes', locale: 'en' },
    );

    const mixedTray = await screen.findByTestId('ai-proposal-tray');
    fireEvent.click(within(mixedTray).getByRole('button', { name: 'Accept all' }));

    await waitFor(() => {
      const storedInMind = readStoredInMindItems('local');
      const storedTasks = readStoredWorkspaceTasks('local');
      expect(storedInMind).toHaveLength(1);
      expect(storedInMind[0]?.title).toMatch(/Diseñar guía de bienvenida/i);
      expect(storedInMind[0]?.sourceNoteId).toBe('note-mixed-all');
      expect(storedTasks).toHaveLength(1);
      expect(storedTasks[0]?.title).toMatch(/Enviar minutas/i);
    });
  });

  it('supports 1d/3d/1w snooze strip, inline edit, delete with Undo, and source-note link on In-Mind cards', async () => {
    const now = Date.now();
    writeStoredInMindItems('local', [
      {
        id: 'inmind-craft-1',
        title: 'Evaluar motor local',
        context: 'Notas iniciales de arquitectura',
        status: 'active',
        nudgeIntervalDays: 3,
        nextNudgeAt: new Date(now + 3 * 86_400_000).toISOString(),
        nudgeCount: 0,
        ignoredNudgeCount: 0,
        sourceNoteId: 'note-source-99',
        sourceQuote: 'Evaluar motor local',
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now).toISOString(),
      },
    ]);

    function LocationProbe(): ReactNode {
      const router = useRouter();
      return (
        <span data-testid="inmind-router-loc">
          {router.pathname}
          {router.search}
        </span>
      );
    }

    renderWithProviders(
      <>
        <WorkspacePlaceholderRoute section="tasks" />
        <LocationProbe />
      </>,
      { initialUrl: '/tasks?view=in_mind' },
    );

    const inMindView = screen.getByTestId('tasks-in-mind-view');
    const card = inMindView.querySelector<HTMLElement>(
      '[data-in-mind-id="inmind-craft-1"]',
    ) as HTMLElement;

    // 1. Custom 1d and 1 sem (7d) quick-snooze buttons
    fireEvent.click(within(card).getByRole('button', { name: 'Posponer 1 día' }));
    await waitFor(() => {
      expect(readStoredInMindItems('local')[0]?.nudgeIntervalDays).toBe(1);
      expect(within(card).getByRole('button', { name: 'Posponer 1 semana' })).not.toBeDisabled();
    });

    fireEvent.click(within(card).getByRole('button', { name: 'Posponer 1 semana' }));
    await waitFor(() => {
      expect(readStoredInMindItems('local')[0]?.nudgeIntervalDays).toBe(7);
    });

    // 2. Inline edit updates both title and context
    fireEvent.click(
      within(card).getByRole('button', { name: 'Editar elemento: Evaluar motor local' }),
    );
    const titleField = within(card).getByLabelText('Título');
    const contextField = within(card).getByLabelText('Contexto');
    fireEvent.change(titleField, { target: { value: 'Evaluar motor local v2' } });
    fireEvent.change(contextField, { target: { value: 'Benchmarks de escritura offline' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Guardar' }));

    expect(within(card).getByText('Evaluar motor local v2')).toBeInTheDocument();
    expect(within(card).getByText('Benchmarks de escritura offline')).toBeInTheDocument();
    expect(readStoredInMindItems('local')[0]).toMatchObject({
      title: 'Evaluar motor local v2',
      context: 'Benchmarks de escritura offline',
    });

    // 3. Quiet source-note link navigates to /notes?note=<id>
    const sourceLink = within(card).getByRole('link', { name: /Ver nota de origen/i });
    expect(sourceLink).toHaveAttribute('href', '/notes?note=note-source-99');
    fireEvent.click(sourceLink);
    expect(screen.getByTestId('inmind-router-loc')).toHaveTextContent('/notes?note=note-source-99');

    // 4. Delete action removes item and Undo restores it
    fireEvent.click(
      within(card).getByRole('button', { name: 'Eliminar elemento: Evaluar motor local v2' }),
    );
    await waitFor(() => {
      expect(readStoredInMindItems('local')).toHaveLength(0);
    });

    const toastRegion = screen.getByRole('region', { name: 'Notificaciones' });
    expect(await within(toastRegion).findByText('Eliminado de En mente')).toBeInTheDocument();
    fireEvent.click(within(toastRegion).getByRole('button', { name: 'Deshacer' }));

    await waitFor(() => {
      expect(readStoredInMindItems('local')).toHaveLength(1);
      expect(readStoredInMindItems('local')[0]?.title).toBe('Evaluar motor local v2');
    });
  });

  it('creates an optimistic local task when scheduling In-Mind for today while authenticated offline, with clean Undo', async () => {
    const authUser: AuthUser = {
      id: 'user-offline-inmind',
      email: 'offline@example.com',
      name: 'Offline Tester',
      emailVerified: true,
      image: null,
    };
    const creditSummary: CreditSummary = {
      planCode: 'beta_free',
      periodYm: '2026-12',
      monthlyAllowance: 100,
      monthlyUsed: 10,
      monthlyRemaining: 90,
      topupBalance: 0,
      totalRemaining: 90,
      storageBytesUsed: 512,
      storageLimitBytes: 150 * 1024 * 1024,
      maxCalendars: 1,
      maxVoiceSecondsPerNote: 300,
      resetAt: '2027-01-01T00:00:00.000Z',
    };

    const now = Date.now();
    const seededItem = {
      id: 'inmind-offline-1',
      title: 'Revisar presupuesto anual',
      context: 'Tomado de la nota de cierre',
      status: 'active' as const,
      nudgeIntervalDays: 3,
      nextNudgeAt: new Date(now + 3 * 86_400_000).toISOString(),
      nudgeCount: 0,
      ignoredNudgeCount: 0,
      sourceNoteId: 'note-budget-1',
      sourceQuote: 'Revisar presupuesto anual antes del viernes',
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    };
    writeStoredInMindItems(authUser.id, [seededItem]);

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          user: authUser,
          session: {
            id: 'sess-offline',
            userId: authUser.id,
            expiresAt: '2027-01-01T00:00:00.000Z',
          },
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(creditSummary);
      }
      if (url.includes('/v1/in-mind') && url.includes('/schedule-today')) {
        throw new TypeError('Failed to fetch');
      }
      if (url.includes('/v1/in-mind')) {
        return jsonResponse({
          items: [
            {
              ...seededItem,
              userId: authUser.id,
              version: 1,
              syncSeq: 1,
              deletedAt: null,
            },
          ],
        });
      }
      return jsonResponse({ tasks: [], items: [], nextCursor: null });
    };

    renderWithProviders(<WorkspacePlaceholderRoute section="tasks" />, {
      initialUrl: '/tasks?view=in_mind',
      fetchImpl,
    });

    const cardTitle = await screen.findByText('Revisar presupuesto anual');
    const card = cardTitle.closest('article') as HTMLElement;

    // Go offline right before scheduling
    const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      fireEvent.click(within(card).getByRole('button', { name: 'Agendar hoy' }));

      await waitFor(() => {
        expect(readStoredInMindItems(authUser.id)).toHaveLength(0);
        expect(readStoredWorkspaceTasks(authUser.id)).toHaveLength(1);
      });

      const optimisticTask = readStoredWorkspaceTasks(authUser.id)[0];
      expect(optimisticTask).toMatchObject({
        title: 'Revisar presupuesto anual',
        description: 'Tomado de la nota de cierre',
        dueLabel: 'Hoy',
        noteId: 'note-budget-1',
        sourceQuote: 'Revisar presupuesto anual antes del viernes',
      });

      // Queued in_mind.scheduleToday exists, and NO duplicate task.create was queued
      const queue = readOfflineEntityQueue(authUser.id);
      expect(queue.some((e) => e.domain === 'in_mind' && e.op === 'scheduleToday')).toBe(true);
      expect(queue.some((e) => e.domain === 'task' && e.op === 'create')).toBe(false);

      // Switching to List view immediately shows the optimistic task
      fireEvent.click(screen.getByRole('button', { name: 'Ver lista' }));
      expect(screen.getByText('Revisar presupuesto anual')).toBeInTheDocument();

      // Clicking Undo removes the optimistic task (with no bogus task.delete queued) and restores the In-Mind item
      const toastRegion = screen.getByRole('region', { name: 'Notificaciones' });
      fireEvent.click(within(toastRegion).getByRole('button', { name: 'Deshacer' }));

      await waitFor(() => {
        expect(readStoredWorkspaceTasks(authUser.id)).toHaveLength(0);
        expect(readStoredInMindItems(authUser.id)).toHaveLength(1);
        expect(readStoredInMindItems(authUser.id)[0]?.title).toBe('Revisar presupuesto anual');
      });
      expect(
        readOfflineEntityQueue(authUser.id).some((e) => e.domain === 'task' && e.op === 'delete'),
      ).toBe(false);
    } finally {
      onlineSpy.mockRestore();
    }
  });
});
