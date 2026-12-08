import { createCedarApiClient } from '@cedar/api-client';
import type { Note } from '@cedar/domain';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import { RollingNumber } from '../src/components/RollingNumber';
import { AuthScreen } from '../src/features/auth/AuthScreen';
import { NotesWorkspace } from '../src/features/notes/NotesWorkspace';
import { TaskDetailModal } from '../src/features/notes/TaskDetailModal';
import type { WorkspaceTaskItem } from '../src/features/notes/useWorkspaceTasks';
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
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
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
});
