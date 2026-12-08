import { createCedarApiClient } from '@cedar/api-client';
import type { Note } from '@cedar/domain';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import { RollingNumber } from '../src/components/RollingNumber';
import { AuthScreen } from '../src/features/auth/AuthScreen';
import { readStoredWorkspaceEvents } from '../src/features/calendar/useWorkspaceEvents';
import {
  AgentAssistantPanel,
  clearAgentThreadCache,
} from '../src/features/notes/AgentAssistantPanel';
import { NotesWorkspace } from '../src/features/notes/NotesWorkspace';
import { TaskDetailModal } from '../src/features/notes/TaskDetailModal';
import { type TasksPanelNotice, TasksSidePanel } from '../src/features/notes/TasksSidePanel';
import {
  type RemoteAiErrorCode,
  formatRemoteAiErrorMessage,
} from '../src/features/notes/aiLocalExtractor';
import {
  type WorkspaceTaskItem,
  readStoredWorkspaceTasks,
} from '../src/features/notes/useWorkspaceTasks';
import { AuthProvider } from '../src/lib/auth-context';
import { ClientsProvider, createWebSyncEngine, resetWebClients } from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import { RouterProvider } from '../src/lib/router';
import { ThemeProvider } from '../src/lib/theme';

function makeNote(overrides: Partial<Note> = {}): Note {
  const now = '2026-12-07T10:00:00.000Z';
  return {
    id: 'note-mobile-1',
    userId: 'local',
    title: 'Nota móvil',
    body: '- Terminar reporte semanal hoy',
    transcript: null,
    summary: null,
    captureType: 'text',
    aiEnabled: true,
    aiStatus: 'queued',
    aiErrorCode: null,
    conflictCopyBody: 'Versión remota guardada para revisión',
    pinned: false,
    archived: false,
    version: 1,
    syncSeq: 1,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
  };
}

function makeTask(overrides: Partial<WorkspaceTaskItem> = {}): WorkspaceTaskItem {
  const now = '2026-12-07T10:00:00.000Z';
  return {
    id: 'task-flagship-1',
    noteId: null,
    title: 'Revisar subtareas editables',
    description: null,
    notes: null,
    status: 'pending',
    priority: 'medium',
    tag: 'Producto',
    dueLabel: 'Hoy',
    dueTime: '14:00',
    archived: false,
    sourceQuote: null,
    subtasks: [{ id: 'sub-1', title: 'Borrador inicial', completed: false }],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('Flagship craft, resilience, mobile & accessibility regressions', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    window.localStorage.clear();
    clearAgentThreadCache();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    clearAgentThreadCache();
    window.matchMedia = originalMatchMedia;
    vi.restoreAllMocks();
  });

  it('catches render errors and chunk load errors cleanly inside ErrorBoundary', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let shouldThrow = true;

    function FlakyView() {
      if (shouldThrow) {
        throw new Error('Failed to fetch dynamically imported module /assets/chunk.js');
      }
      return <div>Vista recuperada</div>;
    }

    document.documentElement.lang = 'es';
    const { rerender } = render(
      <ErrorBoundary resetKey="route-a">
        <FlakyView />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Hay una nueva versión disponible');
    expect(screen.getByRole('button', { name: 'Recargar página' })).toBeInTheDocument();

    shouldThrow = false;
    rerender(
      <ErrorBoundary resetKey="route-b">
        <FlakyView />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Vista recuperada')).toBeInTheDocument();
    consoleErrorSpy.mockRestore();
  });

  it('tracks RollingNumber increments and decrements cleanly under React StrictMode', () => {
    function CounterHarness() {
      const [count, setCount] = useState(5);
      return (
        <div>
          <RollingNumber value={count} aria-label="contador" />
          <button type="button" onClick={() => setCount((c) => c - 1)}>
            dec
          </button>
          <button type="button" onClick={() => setCount((c) => c + 1)}>
            inc
          </button>
        </div>
      );
    }

    render(
      <StrictMode>
        <CounterHarness />
      </StrictMode>,
    );

    expect(screen.getByLabelText('contador')).toHaveTextContent('5');
    fireEvent.click(screen.getByRole('button', { name: 'dec' }));
    expect(screen.getByLabelText('contador')).toHaveTextContent('4');
    fireEvent.click(screen.getByRole('button', { name: 'inc' }));
    expect(screen.getByLabelText('contador')).toHaveTextContent('5');
  });

  it('lets mobile /notes users open Tasks & AI BottomSheet and inspect/dismiss conflict copy', async () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width: 59.99rem') || query.includes('max-width: 959px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const storage = new InMemorySyncStorage();
    await storage.putNote(makeNote());
    const apiClient = createCedarApiClient({
      baseUrl: '',
      fetchImpl: async () =>
        new Response(JSON.stringify(null), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const syncEngine = createWebSyncEngine(apiClient, storage, { syncHintDebounceMs: 0 });

    render(
      <ThemeProvider initialMode="dark">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
            <AuthProvider syncWebSocket={false}>
              <RouterProvider initialUrl="/notes">
                <NotesWorkspace />
              </RouterProvider>
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>,
    );

    // Mobile Tasks & AI pill opens the BottomSheet hosting TasksSidePanel
    const mobileTasksBtn = await screen.findByTestId('mobile-tasks-trigger');
    fireEvent.click(mobileTasksBtn);
    expect(await screen.findByTestId('tasks-side-panel')).toBeInTheDocument();

    // Close the mobile sheet via Escape, then inspect & dismiss the conflict copy modal
    fireEvent.keyDown(document.body, { key: 'Escape' });
    const viewCopyBtn = await screen.findByRole('button', { name: 'Ver copia' });
    fireEvent.click(viewCopyBtn);

    const conflictDialog = await screen.findByRole('dialog');
    expect(conflictDialog).toHaveTextContent('Versión remota guardada para revisión');
    fireEvent.click(within(conflictDialog).getByRole('button', { name: 'Descartar aviso' }));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Ver copia' })).not.toBeInTheDocument();
    });
  });

  it('supports inline subtask rename, delete, and blank-title revert in TaskDetailModal', () => {
    const onUpdateTask = vi.fn();
    const onUpdateSubtask = vi.fn();
    const onDeleteSubtask = vi.fn();

    render(
      <TaskDetailModal
        task={makeTask()}
        locale="es"
        onClose={vi.fn()}
        onUpdateTask={onUpdateTask}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onUpdateSubtask={onUpdateSubtask}
        onDeleteSubtask={onDeleteSubtask}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    // Clearing title and blurring reverts it to the saved title instead of staying blank
    const titleInput = screen.getByLabelText('Título de la tarea');
    fireEvent.change(titleInput, { target: { value: '   ' } });
    fireEvent.blur(titleInput);
    expect(titleInput).toHaveValue('Revisar subtareas editables');

    // Rename subtask inline
    fireEvent.click(screen.getByRole('button', { name: /Editar subtarea/i }));
    const editInput = screen.getByDisplayValue('Borrador inicial');
    fireEvent.change(editInput, { target: { value: 'Versión final revisada' } });
    fireEvent.keyDown(editInput, { key: 'Enter' });
    expect(onUpdateSubtask).toHaveBeenCalledWith(
      'task-flagship-1',
      'sub-1',
      'Versión final revisada',
    );

    // Delete subtask inline
    fireEvent.click(screen.getByRole('button', { name: /Eliminar subtarea/i }));
    expect(onDeleteSubtask).toHaveBeenCalledWith('task-flagship-1', 'sub-1');
  });

  it('exposes pre-auth language and theme toggles cleanly on AuthScreen', () => {
    const apiClient = createCedarApiClient({
      baseUrl: '',
      fetchImpl: async () =>
        new Response(JSON.stringify(null), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const syncEngine = createWebSyncEngine(apiClient, new InMemorySyncStorage());

    render(
      <ThemeProvider initialMode="light">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
            <AuthProvider syncWebSocket={false}>
              <RouterProvider initialUrl="/login">
                <AuthScreen mode="login" />
              </RouterProvider>
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>,
    );

    expect(screen.getByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar idioma' }));
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('keeps AiSelectionBar, NoteCaretFeedback, and live AI proposals alive on mobile (< 60rem) while Tasks BottomSheet is closed', async () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width: 59.99rem') || query.includes('max-width: 959px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const storage = new InMemorySyncStorage();
    await storage.putNote(
      makeNote({
        id: 'note-mobile-ai-closed',
        conflictCopyBody: null,
        body: 'Revisar entrega de diseño antes del viernes.',
      }),
    );
    const apiClient = createCedarApiClient({
      baseUrl: '',
      fetchImpl: async () =>
        new Response(JSON.stringify(null), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const syncEngine = createWebSyncEngine(apiClient, storage, { syncHintDebounceMs: 0 });

    render(
      <ThemeProvider initialMode="dark">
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

    // Tasks BottomSheet starts CLOSED (TasksSidePanel is NOT mounted)
    const mobileTasksBtn = await screen.findByTestId('mobile-tasks-trigger');
    expect(screen.queryByTestId('tasks-side-panel')).not.toBeInTheDocument();

    // Live AI extraction still runs while the sheet is closed and lights up the proposal dot
    await waitFor(() => {
      expect(mobileTasksBtn).toHaveAttribute('data-has-proposals', 'true');
    });

    // 1. AiSelectionBar ("Crear tarea") creates a real task while the mobile sheet is closed
    const richEditor = screen.getByTestId('note-rich-editor');
    const walker = document.createTreeWalker(richEditor, NodeFilter.SHOW_TEXT);
    let textNode: Text | null = null;
    while (walker.nextNode()) {
      const candidate = walker.currentNode as Text;
      if (candidate.textContent?.includes('Revisar entrega de diseño')) {
        textNode = candidate;
        break;
      }
    }
    expect(textNode).not.toBeNull();
    const range = document.createRange();
    range.selectNodeContents(textNode as Text);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent(document, new Event('selectionchange'));
    fireEvent.mouseUp(richEditor);

    const selectionBar = await screen.findByTestId('ai-selection-bar');
    fireEvent.click(within(selectionBar).getByRole('button', { name: 'Crear tarea' }));

    await waitFor(() => {
      expect(
        readStoredWorkspaceTasks('local').some((task) =>
          /revisar entrega de diseño/i.test(task.title),
        ),
      ).toBe(true);
    });
    expect(screen.queryByTestId('tasks-side-panel')).not.toBeInTheDocument();

    // 2. NoteCaretFeedback (Alt+J) runs and persists tasks even while the mobile sheet stays closed
    selection?.removeAllRanges();
    richEditor.focus();
    fireEvent.focus(richEditor);
    fireEvent.keyDown(window, { key: 'j', altKey: true });

    const feedbackInput = await screen.findByPlaceholderText('¿Qué quieres ajustar?');
    fireEvent.change(feedbackInput, {
      target: { value: 'Agrega una tarea para confirmar presupuesto móvil' },
    });
    fireEvent.keyDown(feedbackInput, { key: 'Enter' });

    await waitFor(() => {
      expect(
        readStoredWorkspaceTasks('local').some((task) =>
          /confirmar presupuesto móvil/i.test(task.title),
        ),
      ).toBe(true);
    });

    // 3. Opening a task from the mobile Tasks sheet yields the outer sheet cleanly (no nested BottomSheet)
    fireEvent.click(mobileTasksBtn);
    const tasksPanel = await screen.findByTestId('tasks-side-panel');
    fireEvent.click(
      within(tasksPanel).getByRole('button', { name: /^confirmar presupuesto móvil$/i }),
    );

    const detailModal = await screen.findByTestId('task-detail-modal');
    expect(detailModal).toBeInTheDocument();
    // Outer Tasks sheet yielded cleanly so TasksSidePanel is not stacked underneath
    expect(screen.queryByTestId('tasks-side-panel')).not.toBeInTheDocument();

    // Closing the TaskDetailModal restores the Tasks sheet cleanly
    fireEvent.click(within(detailModal).getByRole('button', { name: 'Cerrar' }));
    expect(await screen.findByTestId('tasks-side-panel')).toBeInTheDocument();
  });

  it('preserves allDay: true on AI-proposed calendar events and supports Undo', async () => {
    const notices: TasksPanelNotice[] = [];
    const allDayNote = makeNote({
      id: 'note-all-day-event',
      conflictCopyBody: null,
      title: 'Agenda',
      body: '- Conferencia anual de diseño el 2026-12-18',
    });

    const apiClient = createCedarApiClient({
      baseUrl: '',
      fetchImpl: async () =>
        new Response(JSON.stringify(null), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const syncEngine = createWebSyncEngine(apiClient, new InMemorySyncStorage(), {
      syncHintDebounceMs: 0,
    });

    render(
      <ThemeProvider initialMode="light">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
            <AuthProvider syncWebSocket={false}>
              <RouterProvider initialUrl="/notes">
                <TasksSidePanel
                  activeNote={allDayNote}
                  isOnline={false}
                  aiSyncMode="review"
                  onNotify={(notice) => notices.push(notice)}
                />
              </RouterProvider>
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>,
    );

    const tray = await screen.findByTestId('ai-proposal-tray');
    const eventRow = within(tray).getByTestId('proposal-event-0');
    expect(eventRow).toHaveTextContent('Todo el día');

    fireEvent.click(within(eventRow).getByRole('button', { name: /^Aceptar:/ }));

    await waitFor(() => {
      const storedEvents = readStoredWorkspaceEvents('local');
      expect(storedEvents).toHaveLength(1);
      expect(storedEvents[0]).toMatchObject({
        dateIso: '2026-12-18',
        allDay: true,
        startHour: 0,
        startMinute: 0,
        durationMinutes: 1440,
      });
    });

    // Undo toast reverts the newly added all-day calendar event
    const undoNotice = notices.find((item) => item.action?.label === 'Deshacer');
    expect(undoNotice).toBeDefined();
    undoNotice?.action?.onClick();

    await waitFor(() => {
      expect(readStoredWorkspaceEvents('local')).toHaveLength(0);
    });
  });

  it('localizes all remote AI error codes in Spanish without leaking raw English backend messages', () => {
    const rawEnglishLeak = 'Invalid payload field from upstream provider';
    const cases: ReadonlyArray<readonly [RemoteAiErrorCode, number]> = [
      ['INSUFFICIENT_CREDITS', 402],
      ['VALIDATION_ERROR', 400],
      ['CONFLICT', 409],
      ['RATE_LIMITED', 429],
      ['UNAUTHORIZED', 401],
      ['FORBIDDEN', 403],
      ['NOT_FOUND', 404],
      ['SERVICE_UNAVAILABLE', 503],
      ['TIMEOUT', 504],
      ['NETWORK_ERROR', 0],
      ['INTERNAL_ERROR', 500],
    ];

    for (const [code, status] of cases) {
      const esMessage = formatRemoteAiErrorMessage(code, status, rawEnglishLeak, 'es');
      expect(esMessage.length).toBeGreaterThan(10);
      expect(esMessage).not.toContain('Invalid payload');
      expect(esMessage).not.toContain('upstream');
      expect(esMessage).not.toBe(rawEnglishLeak);

      const enMessage = formatRemoteAiErrorMessage(code, status, rawEnglishLeak, 'en');
      expect(enMessage.length).toBeGreaterThan(10);
      expect(enMessage).not.toBe(rawEnglishLeak);
    }
  });

  it('preserves AgentAssistantPanel thread per note across remount and annotates superseded pending confirmations', async () => {
    const note = makeNote({ id: 'note-agent-persist', conflictCopyBody: null });
    const sampleTasks = [makeTask({ id: 'task-del-1', title: 'Revisar facturación' })];
    const onExecuteActions = vi.fn(() => []);

    const { unmount } = render(
      <AgentAssistantPanel
        userId="user-cache-1"
        activeNote={note}
        tasks={sampleTasks}
        apiBaseUrl=""
        isAuthenticated={false}
        isOnline={false}
        locale="es"
        onExecuteActions={onExecuteActions}
      />,
    );

    const composer = screen.getByPlaceholderText('¿Qué quieres hacer?');
    fireEvent.change(composer, {
      target: { value: 'Borra definitivamente la tarea de facturación' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));

    expect(await screen.findByTestId('agent-confirm-bar')).toBeInTheDocument();

    // Closing & reopening the dock preserves both messages and pending confirmation
    unmount();

    render(
      <AgentAssistantPanel
        userId="user-cache-1"
        activeNote={note}
        tasks={sampleTasks}
        apiBaseUrl=""
        isAuthenticated={false}
        isOnline={false}
        locale="es"
        onExecuteActions={onExecuteActions}
      />,
    );

    expect(screen.getByTestId('agent-confirm-bar')).toBeInTheDocument();
    expect(screen.getByText('Borra definitivamente la tarea de facturación')).toBeInTheDocument();

    // Sending a follow-up message while confirmation is pending appends a cancellation status note
    const reopenedComposer = screen.getByPlaceholderText('¿Qué quieres hacer?');
    fireEvent.change(reopenedComposer, { target: { value: 'Resume mis pendientes de hoy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));

    await waitFor(() => {
      expect(screen.getByText('Se canceló la propuesta pendiente anterior.')).toBeInTheDocument();
      expect(screen.queryByTestId('agent-confirm-bar')).not.toBeInTheDocument();
    });
  });
});
