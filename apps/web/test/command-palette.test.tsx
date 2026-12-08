import {
  type AuthSessionResponse,
  type AuthUser,
  type FetchLike,
  type SearchResultItem,
  createCedarApiClient,
} from '@cedar/api-client';
import type { CreditSummary, Note } from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CommandPalette,
  type CommandPaletteProps,
  normalizeSearchText,
  useCommandPaletteShortcut,
} from '../src/components/CommandPalette';
import {
  type WorkspaceCalendarEvent,
  writeStoredWorkspaceEvents,
} from '../src/features/calendar/useWorkspaceEvents';
import {
  type WorkspaceTaskItem,
  writeStoredWorkspaceTasks,
} from '../src/features/notes/useWorkspaceTasks';
import { AuthProvider, useAuth } from '../src/lib/auth-context';
import { ClientsProvider, createWebSyncEngine, resetWebClients } from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import { INERT_COUNT_ATTRIBUTE } from '../src/lib/modal-inert';
import { RouterProvider, useRouter } from '../src/lib/router';
import { ThemeProvider, useTheme } from '../src/lib/theme';

const TEST_USER: AuthUser = {
  id: 'user-demo-1',
  email: 'demo@example.com',
  name: 'Demo User',
  emailVerified: true,
  image: null,
};

const TEST_CREDITS: CreditSummary = {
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

function makeNote(overrides: Partial<Note> & { readonly id: string }): Note {
  return {
    id: overrides.id,
    userId: overrides.userId ?? TEST_USER.id,
    title: overrides.title ?? 'Nota de prueba',
    body: overrides.body ?? 'Contenido general de la nota',
    transcript: overrides.transcript ?? null,
    summary: overrides.summary ?? null,
    captureType: overrides.captureType ?? 'text',
    aiEnabled: overrides.aiEnabled ?? false,
    aiStatus: overrides.aiStatus ?? 'none',
    aiErrorCode: overrides.aiErrorCode ?? null,
    conflictCopyBody: overrides.conflictCopyBody ?? null,
    pinned: overrides.pinned ?? false,
    archived: overrides.archived ?? false,
    tagSlugs: overrides.tagSlugs ?? [],
    version: overrides.version ?? 1,
    syncSeq: overrides.syncSeq ?? 1,
    createdAt: overrides.createdAt ?? '2026-12-01T10:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-05T10:00:00.000Z',
    deletedAt: overrides.deletedAt ?? null,
  };
}

function makeTask(
  overrides: Partial<WorkspaceTaskItem> & { readonly id: string; readonly title: string },
): WorkspaceTaskItem {
  return {
    id: overrides.id,
    noteId: overrides.noteId ?? null,
    title: overrides.title,
    description: overrides.description ?? null,
    notes: overrides.notes ?? null,
    status: overrides.status ?? 'pending',
    priority: overrides.priority ?? null,
    tag: overrides.tag ?? null,
    dueLabel: overrides.dueLabel ?? null,
    dueTime: overrides.dueTime ?? null,
    archived: overrides.archived ?? false,
    sourceQuote: overrides.sourceQuote ?? null,
    subtasks: overrides.subtasks ?? [],
    createdAt: overrides.createdAt ?? '2026-12-04T09:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-06T09:00:00.000Z',
  };
}

type SearchFetchHandler = (
  query: string,
  limit: string | null,
  signal: AbortSignal | null | undefined,
) => Promise<Response> | Response;

interface CreateAuthFetchOptions {
  readonly authenticated?: boolean;
  readonly searchHandler?: SearchFetchHandler;
}

function createAuthFetch(options: CreateAuthFetchOptions = {}): FetchLike {
  const { authenticated = true, searchHandler } = options;
  return async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/get-session')) {
      const payload: AuthSessionResponse = authenticated
        ? {
            session: {
              id: 'session-demo-1',
              userId: TEST_USER.id,
              expiresAt: '2027-01-01T00:00:00.000Z',
            },
            user: TEST_USER,
          }
        : null;
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/credits')) {
      return new Response(JSON.stringify(TEST_CREDITS), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/v1/search') && searchHandler) {
      const parsedUrl = new URL(url);
      return searchHandler(
        parsedUrl.searchParams.get('q') ?? '',
        parsedUrl.searchParams.get('limit'),
        init?.signal,
      );
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}

function installMatchMediaMock(prefersDark = false): void {
  const mql: MediaQueryList = {
    matches: prefersDark,
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  };

  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn(() => mql),
  });
}

function StateProbes(): ReactNode {
  const { route, search } = useRouter();
  const { resolvedTheme, mode } = useTheme();
  const { status } = useAuth();
  return (
    <div>
      <span data-testid="probe-route">{route}</span>
      <span data-testid="probe-search">{search}</span>
      <span data-testid="probe-theme">{resolvedTheme}</span>
      <span data-testid="probe-theme-mode">{mode}</span>
      <span data-testid="probe-auth-status">{status}</span>
    </div>
  );
}

interface PaletteHarnessProps extends Omit<CommandPaletteProps, 'open' | 'onOpenChange'> {
  readonly initialOpen?: boolean;
  readonly shortcutEnabled?: boolean;
  readonly onOpenChangeSpy?: (open: boolean) => void;
}

function PaletteHarness({
  initialOpen = false,
  shortcutEnabled = true,
  onOpenChangeSpy,
  ...paletteProps
}: PaletteHarnessProps): ReactNode {
  const [open, setOpen] = useState(initialOpen);

  const handleOpenChange = (next: boolean) => {
    onOpenChangeSpy?.(next);
    setOpen(next);
  };

  useCommandPaletteShortcut(
    () => {
      setOpen((prev) => {
        const next = !prev;
        onOpenChangeSpy?.(next);
        return next;
      });
    },
    { enabled: shortcutEnabled },
  );

  return (
    <>
      <button type="button" data-testid="trigger-button" onClick={() => handleOpenChange(true)}>
        Abrir búsqueda
      </button>
      <StateProbes />
      <CommandPalette open={open} onOpenChange={handleOpenChange} {...paletteProps} />
    </>
  );
}

interface RenderPaletteOptions {
  readonly initialOpen?: boolean;
  readonly initialUrl?: string;
  readonly initialTheme?: 'light' | 'dark' | 'system';
  readonly initialLocale?: SupportedLocale;
  readonly authenticated?: boolean;
  readonly searchHandler?: SearchFetchHandler;
  readonly notes?: readonly Note[];
  readonly tasks?: readonly WorkspaceTaskItem[];
  readonly events?: readonly WorkspaceCalendarEvent[];
  readonly shortcutEnabled?: boolean;
  readonly userId?: string;
  readonly onSelectNote?: (noteId: string) => void;
  readonly onQuickNewNote?: () => void;
  readonly onSelectTask?: (taskId: string, task: WorkspaceTaskItem) => void;
  readonly onOpenChangeSpy?: (open: boolean) => void;
}

async function renderPalette(options: RenderPaletteOptions = {}) {
  const storage = new InMemorySyncStorage();
  for (const note of options.notes ?? []) {
    await storage.putNote(note);
  }
  if (options.tasks) {
    writeStoredWorkspaceTasks(options.userId ?? TEST_USER.id, options.tasks);
  }
  if (options.events) {
    writeStoredWorkspaceEvents(options.userId ?? TEST_USER.id, options.events);
  }

  const apiClient = createCedarApiClient({
    baseUrl: 'https://api.example.com',
    fetchImpl: createAuthFetch({
      authenticated: options.authenticated,
      searchHandler: options.searchHandler,
    }),
  });
  const syncEngine = createWebSyncEngine(apiClient, storage, {
    isOnline: () => false,
  });

  const view = render(
    <ThemeProvider initialMode={options.initialTheme ?? 'light'}>
      <I18nProvider initialLocale={options.initialLocale ?? 'es'}>
        <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
          <AuthProvider syncWebSocket={false}>
            <RouterProvider initialUrl={options.initialUrl ?? '/notes'}>
              <PaletteHarness
                initialOpen={options.initialOpen}
                shortcutEnabled={options.shortcutEnabled}
                onSelectNote={options.onSelectNote}
                onQuickNewNote={options.onQuickNewNote}
                onSelectTask={options.onSelectTask}
                onOpenChangeSpy={options.onOpenChangeSpy}
                userId={options.userId}
              />
            </RouterProvider>
          </AuthProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>,
  );

  return { ...view, apiClient, storage, syncEngine };
}

beforeEach(() => {
  window.localStorage.clear();
  resetWebClients();
  installMatchMediaMock(false);
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetWebClients();
  vi.restoreAllMocks();
});

describe('normalizeSearchText', () => {
  it('removes diacritics and normalizes case and whitespace', () => {
    expect(normalizeSearchText('  Reunión Semanal — Diseño  ')).toBe('reunion semanal — diseno');
    expect(normalizeSearchText('Acción Rápida Ü')).toBe('accion rapida u');
  });
});

describe('CommandPalette & useCommandPaletteShortcut', () => {
  it('toggles open and closed at 0ms via Ctrl+K and Cmd+K while ignoring IME composition', async () => {
    await renderPalette({ initialOpen: false });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // IME composition should be ignored
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true, isComposing: true });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true, keyCode: 229 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Repeat and modified chords should be ignored
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true, repeat: true });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Ctrl+K opens immediately with .cedar-no-motion
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const dialog = screen.getByRole('dialog');
    const backdrop = screen.getByTestId('command-palette-backdrop');
    expect(dialog).toHaveClass('cedar-no-motion');
    expect(backdrop).toHaveClass('cedar-no-motion');
    expect(screen.getByRole('combobox')).toHaveFocus();
    expect(screen.getByText('Esc')).toBeInTheDocument();

    // Ctrl+K again closes immediately
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Cmd+K (metaKey) opens and closes as well
    fireEvent.keyDown(window, { key: 'K', metaKey: true });
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('respects shortcutEnabled=false option', async () => {
    await renderPalette({ initialOpen: false, shortcutEnabled: false });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('filters notes, tasks, and quick actions instantaneously with diacritic-insensitive matching', async () => {
    await renderPalette({
      initialOpen: true,
      notes: [
        makeNote({
          id: 'note-reunion',
          title: 'Reunión semanal',
          body: 'Revisar entregables y cronograma del trimestre',
          updatedAt: '2026-12-06T12:00:00.000Z',
        }),
        makeNote({
          id: 'note-receta',
          title: 'Lista de mercado',
          body: 'Café molido y pan artesanal',
          updatedAt: '2026-12-05T12:00:00.000Z',
        }),
        makeNote({
          id: 'note-deleted',
          title: 'Reunión eliminada',
          deletedAt: '2026-12-06T13:00:00.000Z',
        }),
      ],
      tasks: [
        makeTask({
          id: 'task-diseno',
          title: 'Pulir diseño tipográfico',
          status: 'in_progress',
          tag: 'Estudio',
        }),
        makeTask({
          id: 'task-presupuesto',
          title: 'Cerrar presupuesto mensual',
          status: 'pending',
        }),
        makeTask({
          id: 'task-archived',
          title: 'Reunión archivada',
          archived: true,
        }),
      ],
    });

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Reunión semanal/i })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: /Pulir diseño tipográfico/i })).toBeInTheDocument();
    });

    // Deleted notes and archived tasks are excluded
    expect(screen.queryByRole('option', { name: /Reunión eliminada/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Reunión archivada/i })).not.toBeInTheDocument();

    const combobox = screen.getByRole('combobox');

    // Diacritic-insensitive note match: "reunion" matches "Reunión semanal"
    fireEvent.change(combobox, { target: { value: 'reunion' } });
    expect(screen.getByRole('option', { name: /Reunión semanal/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Lista de mercado/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('option', { name: /Pulir diseño tipográfico/i }),
    ).not.toBeInTheDocument();

    // Diacritic-insensitive task match: "diseno tipografico" matches "Pulir diseño tipográfico"
    fireEvent.change(combobox, { target: { value: 'diseno tipografico' } });
    expect(screen.getByRole('option', { name: /Pulir diseño tipográfico/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Reunión semanal/i })).not.toBeInTheDocument();

    // Bilingual quick action match: "calendar" matches "Ir a Calendario"
    fireEvent.change(combobox, { target: { value: 'calendar' } });
    expect(screen.getByRole('option', { name: /Ir a Calendario/i })).toBeInTheDocument();

    // Empty state when nothing matches
    fireEvent.change(combobox, { target: { value: 'zzzz-sin-coincidencias' } });
    expect(screen.getByText('No encontramos coincidencias')).toBeInTheDocument();
    expect(combobox).not.toHaveAttribute('aria-activedescendant');

    // Clear button restores options and keeps focus in input
    const clearBtn = screen.getByRole('button', { name: 'Limpiar búsqueda' });
    fireEvent.click(clearBtn);
    expect(combobox).toHaveValue('');
    expect(combobox).toHaveFocus();
    expect(screen.getByRole('option', { name: /Nueva nota/i })).toBeInTheDocument();
  });

  it('supports ArrowDown/ArrowUp wrapping and Enter execution for notes, tasks, and quick actions', async () => {
    const onQuickNewNote = vi.fn();
    await renderPalette({
      initialOpen: true,
      initialUrl: '/settings',
      onQuickNewNote,
      notes: [
        makeNote({
          id: 'note-alpha',
          title: 'Reunión semanal',
          body: 'Agenda de equipo',
        }),
      ],
      tasks: [
        makeTask({
          id: 'task-beta',
          title: 'Enviar informe trimestral',
        }),
      ],
    });

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Reunión semanal/i })).toBeInTheDocument();
      expect(
        screen.getByRole('option', { name: /Enviar informe trimestral/i }),
      ).toBeInTheDocument();
    });

    const combobox = screen.getByRole('combobox');
    const options = screen.getAllByRole('option');
    expect(options.length).toBe(10); // 8 quick actions + 1 note + 1 task

    // Starts at index 0 ("Nueva nota")
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(combobox.getAttribute('aria-activedescendant')).toBe(options[0]?.id);

    // ArrowUp wraps from first to last option
    fireEvent.keyDown(combobox, { key: 'ArrowUp' });
    expect(options[options.length - 1]).toHaveAttribute('aria-selected', 'true');
    expect(combobox.getAttribute('aria-activedescendant')).toBe(options[options.length - 1]?.id);

    // ArrowDown wraps from last back to index 0
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(combobox.getAttribute('aria-activedescendant')).toBe(options[0]?.id);

    // IME-composing Enter does NOT execute active option
    fireEvent.keyDown(combobox, { key: 'Enter', isComposing: true });
    expect(onQuickNewNote).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Real Enter executes index 0 ("Nueva nota") and closes palette
    fireEvent.keyDown(combobox, { key: 'Enter' });
    expect(onQuickNewNote).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Reopen, filter to note, navigate via Enter -> pushes /notes?note=note-alpha
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const reopenedInput = screen.getByRole('combobox');
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Reunión semanal/i })).toBeInTheDocument();
    });
    fireEvent.change(reopenedInput, { target: { value: 'reunion' } });
    fireEvent.keyDown(reopenedInput, { key: 'Enter' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/notes');
    expect(screen.getByTestId('probe-search')).toHaveTextContent('?note=note-alpha');

    // Reopen, filter to task, navigate via Enter -> pushes /tasks?task=task-beta
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const taskInput = screen.getByRole('combobox');
    fireEvent.change(taskInput, { target: { value: 'informe' } });
    fireEvent.keyDown(taskInput, { key: 'Enter' });

    expect(screen.getByTestId('probe-route')).toHaveTextContent('/tasks');
    expect(screen.getByTestId('probe-search')).toHaveTextContent('?task=task-beta');
  });

  it('invokes optional onSelectNote callback instead of default route push when provided', async () => {
    const onSelectNote = vi.fn();
    await renderPalette({
      initialOpen: true,
      initialUrl: '/calendar',
      onSelectNote,
      notes: [makeNote({ id: 'note-custom', title: 'Apuntes de producto' })],
    });

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Apuntes de producto/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('option', { name: /Apuntes de producto/i }));

    expect(onSelectNote).toHaveBeenCalledWith('note-custom');
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/calendar');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes cleanly on Escape, backdrop click, or Esc button and restores previous focus', async () => {
    const onOpenChangeSpy = vi.fn();
    await renderPalette({ initialOpen: false, onOpenChangeSpy });

    const trigger = screen.getByTestId('trigger-button');
    trigger.focus();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveFocus();

    // Pressing Escape invokes onOpenChange(false) once and restores focus to trigger
    onOpenChangeSpy.mockClear();
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    expect(onOpenChangeSpy).toHaveBeenCalledTimes(1);
    expect(onOpenChangeSpy).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    // Clicking inside dialog panel does NOT close; clicking backdrop DOES close
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    const backdrop = screen.getByTestId('command-palette-backdrop');

    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Drag starting inside panel and releasing on backdrop must not dismiss
    fireEvent.mouseDown(dialog);
    fireEvent.click(backdrop);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Direct backdrop click dismisses
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Esc keycap button dismisses
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar paleta de comandos' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('switches between light and dark theme via quick action and updates label accordingly', async () => {
    await renderPalette({ initialOpen: true, initialTheme: 'light' });

    expect(screen.getByTestId('probe-theme')).toHaveTextContent('light');
    expect(document.documentElement.dataset.theme).toBe('light');

    const combobox = screen.getByRole('combobox');
    fireEvent.change(combobox, { target: { value: 'modo oscuro' } });

    const darkAction = screen.getByRole('option', { name: /Cambiar a modo oscuro/i });
    expect(darkAction).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(combobox, { key: 'Enter' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('probe-theme')).toHaveTextContent('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');

    // Reopening now offers switching back to light mode
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const nextCombobox = screen.getByRole('combobox');
    fireEvent.change(nextCombobox, { target: { value: 'modo claro' } });

    const lightAction = screen.getByRole('option', { name: /Cambiar a modo claro/i });
    expect(lightAction).toBeInTheDocument();
    fireEvent.click(lightAction);

    expect(screen.getByTestId('probe-theme')).toHaveTextContent('light');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('renders English copy in en locale and preserves ARIA combobox/listbox/option invariants', async () => {
    await renderPalette({
      initialOpen: true,
      initialLocale: 'en',
      initialTheme: 'dark',
      notes: [makeNote({ id: 'note-en', title: 'Quarterly roadmap' })],
      tasks: [makeTask({ id: 'task-en', title: 'Review budget forecast', status: 'done' })],
    });

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Quarterly roadmap/i })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: /Review budget forecast/i })).toBeInTheDocument();
    });

    // Dialog & combobox ARIA semantics
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog.getAttribute('aria-label')?.trim().length).toBeGreaterThan(0);

    const combobox = screen.getByRole('combobox');
    expect(combobox).toHaveAttribute('aria-autocomplete', 'list');
    expect(combobox).toHaveAttribute('aria-expanded', 'true');

    const controlsId = combobox.getAttribute('aria-controls');
    expect(controlsId).toBeTruthy();
    const listbox = screen.getByRole('listbox');
    expect(listbox.id).toBe(controlsId);

    // Programmatic label association
    expect(screen.getByLabelText('Search notes, tasks, or actions')).toBe(combobox);

    // Active descendant references a real selected option
    const activeId = combobox.getAttribute('aria-activedescendant');
    expect(activeId).toBeTruthy();
    const activeOption = activeId ? document.getElementById(activeId) : null;
    expect(activeOption).not.toBeNull();
    expect(activeOption).toHaveAttribute('role', 'option');
    expect(activeOption).toHaveAttribute('aria-selected', 'true');

    // Groups have valid aria-labelledby references
    const groups = within(listbox).getAllByRole('group');
    expect(groups.length).toBe(3);
    for (const group of groups) {
      const labelId = group.getAttribute('aria-labelledby');
      expect(labelId).toBeTruthy();
      const labelEl = labelId ? document.getElementById(labelId) : null;
      expect(labelEl?.textContent?.trim().length).toBeGreaterThan(0);
    }

    // No nested interactive controls inside any role="option"
    const options = within(listbox).getAllByRole('option');
    for (const option of options) {
      expect(option.querySelector('button, a, input')).toBeNull();
    }

    // English quick action labels present
    expect(screen.getByRole('option', { name: 'New note' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Go to Settings' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Switch to light mode' })).toBeInTheDocument();
  });

  it('resolves workspace tasks from active auth user without explicit userId and navigates via quick actions', async () => {
    await renderPalette({
      initialOpen: true,
      initialUrl: '/notes',
      tasks: [makeTask({ id: 'task-auth-1', title: 'Preparar presentación anual' })],
    });

    // Tasks should resolve from AuthProvider's active user ID once session hydrates
    await waitFor(() => {
      expect(
        screen.getByRole('option', { name: /Preparar presentación anual/i }),
      ).toBeInTheDocument();
    });

    // Quick action navigation: Ir a Calendario
    fireEvent.click(screen.getByRole('option', { name: /Ir a Calendario/i }));
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/calendar');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Quick action navigation: Ir a Ajustes
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.click(screen.getByRole('option', { name: /Ir a Ajustes/i }));
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/settings');

    // Quick action navigation: Ir a Notas
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.click(screen.getByRole('option', { name: /Ir a Notas/i }));
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/notes');
  });

  it('merges authenticated remote FTS5 notes, tasks, and events, deduplicates local hits, and navigates on click', async () => {
    const remoteResults: SearchResultItem[] = [
      {
        entityId: 'note-local-dup',
        entityType: 'note',
        title: 'Reunión de arquitectura',
        snippet: 'Acuerdos de infraestructura y rendimiento',
        updatedAt: '2026-12-06T15:00:00.000Z',
      },
      {
        entityId: 'note-remote-only',
        entityType: 'note',
        title: 'Arquitectura offline-first',
        snippet: 'Motor de sincronización en IndexedDB',
        updatedAt: '2026-12-06T14:00:00.000Z',
      },
      {
        entityId: 'task-local-dup',
        entityType: 'task',
        title: 'Revisar arquitectura API',
        snippet: 'Validar contratos del servidor',
        updatedAt: '2026-12-06T13:00:00.000Z',
      },
      {
        entityId: 'task-remote-only',
        entityType: 'task',
        title: 'Auditar arquitectura de colas',
        snippet: 'Prioridad alta para el lanzamiento',
        updatedAt: '2026-12-06T12:30:00.000Z',
      },
      {
        entityId: 'event-remote-1',
        entityType: 'event',
        title: 'Revisión de arquitectura Q1',
        snippet: 'Sala norte · 10:00',
        updatedAt: '2026-12-06T11:00:00.000Z',
      },
    ];

    const { apiClient } = await renderPalette({
      initialOpen: true,
      initialUrl: '/settings',
      notes: [
        makeNote({
          id: 'note-local-dup',
          title: 'Reunión de arquitectura',
          body: '',
          summary: null,
        }),
      ],
      tasks: [
        makeTask({
          id: 'task-local-dup',
          title: 'Revisar arquitectura API',
          status: 'in_progress',
          tag: 'Backend',
        }),
      ],
      searchHandler: (q) =>
        new Response(
          JSON.stringify({
            query: q,
            results: q.toLowerCase().includes('arquitectura') ? remoteResults : [],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
    });

    const searchSpy = vi.spyOn(apiClient.search, 'query');

    await waitFor(() => {
      expect(screen.getByTestId('probe-auth-status')).toHaveTextContent('authenticated');
      expect(screen.getByRole('option', { name: /Reunión de arquitectura/i })).toBeInTheDocument();
    });

    const combobox = screen.getByRole('combobox');
    fireEvent.change(combobox, { target: { value: 'arquitectura' } });

    // Local hits appear synchronously before the 150ms remote debounce fires
    expect(screen.getByRole('option', { name: /Reunión de arquitectura/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Revisar arquitectura API/i })).toBeInTheDocument();
    expect(searchSpy).not.toHaveBeenCalled();

    // After debounce, remote results merge cleanly into notes, tasks, and events groups
    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalledWith('arquitectura', 15, {
        signal: expect.any(AbortSignal),
      });
      expect(
        screen.getByRole('option', { name: /Arquitectura offline-first/i }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('option', { name: /Auditar arquitectura de colas/i }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('option', { name: /Revisión de arquitectura Q1/i }),
      ).toBeInTheDocument();
    });

    // Local hits are deduplicated and empty local note preview is enriched with server snippet
    const dedupedNotes = screen.getAllByRole('option', { name: /Reunión de arquitectura/i });
    expect(dedupedNotes).toHaveLength(1);
    expect(dedupedNotes[0]).toHaveTextContent('Acuerdos de infraestructura y rendimiento');

    const dedupedTasks = screen.getAllByRole('option', { name: /Revisar arquitectura API/i });
    expect(dedupedTasks).toHaveLength(1);
    expect(dedupedTasks[0]).toHaveTextContent('Backend');

    // Dedicated Eventos group surfaces calendar events with kind="event"
    const listbox = screen.getByRole('listbox');
    const eventsGroup = within(listbox).getByRole('group', { name: 'Eventos' });
    const eventOption = within(eventsGroup).getByRole('option', {
      name: /Revisión de arquitectura Q1/i,
    });
    expect(eventOption).toHaveAttribute('data-kind', 'event');
    expect(eventOption).toHaveTextContent('Sala norte · 10:00');

    // Clicking remote-only note navigates to /notes?note=<entityId>
    fireEvent.click(screen.getByRole('option', { name: /Arquitectura offline-first/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/notes');
    expect(screen.getByTestId('probe-search')).toHaveTextContent('?note=note-remote-only');

    // Clicking remote-only task navigates to /tasks?task=<entityId>
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'arquitectura' } });
    await waitFor(() => {
      expect(
        screen.getByRole('option', { name: /Auditar arquitectura de colas/i }),
      ).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('option', { name: /Auditar arquitectura de colas/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/tasks');
    expect(screen.getByTestId('probe-search')).toHaveTextContent('?task=task-remote-only');

    // Clicking remote calendar event navigates to /calendar
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'arquitectura' } });
    await waitFor(() => {
      expect(
        screen.getByRole('option', { name: /Revisión de arquitectura Q1/i }),
      ).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('option', { name: /Revisión de arquitectura Q1/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/calendar');
  });

  it('never calls apiClient.search.query in unauthenticated guest mode or when offline', async () => {
    const { apiClient, unmount } = await renderPalette({
      initialOpen: true,
      authenticated: false,
      userId: 'local',
      notes: [makeNote({ id: 'note-guest', title: 'Notas del invitado', body: 'Borrador local' })],
    });

    const guestSearchSpy = vi.spyOn(apiClient.search, 'query');

    await waitFor(() => {
      expect(screen.getByTestId('probe-auth-status')).toHaveTextContent('unauthenticated');
      expect(screen.getByRole('option', { name: /Notas del invitado/i })).toBeInTheDocument();
    });

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'invitado' } });
    expect(screen.getByRole('option', { name: /Notas del invitado/i })).toBeInTheDocument();

    await new Promise((resolve) => setTimeout(resolve, 220));
    expect(guestSearchSpy).not.toHaveBeenCalled();

    unmount();

    // Authenticated but offline should also skip remote search
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    const offlineView = await renderPalette({
      initialOpen: true,
      authenticated: true,
      notes: [makeNote({ id: 'note-offline', title: 'Checklist sin conexión' })],
    });
    const offlineSearchSpy = vi.spyOn(offlineView.apiClient.search, 'query');

    await waitFor(() => {
      expect(screen.getByTestId('probe-auth-status')).toHaveTextContent('authenticated');
      expect(screen.getByRole('option', { name: /Checklist sin conexión/i })).toBeInTheDocument();
    });

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'checklist' } });
    await new Promise((resolve) => setTimeout(resolve, 220));
    expect(offlineSearchSpy).not.toHaveBeenCalled();
  });

  it('degrades silently to local instant search when remote search fails', async () => {
    const { apiClient } = await renderPalette({
      initialOpen: true,
      notes: [
        makeNote({
          id: 'note-local-resilient',
          title: 'Presupuesto trimestral',
          body: 'Resumen financiero local',
        }),
      ],
      searchHandler: () => Promise.reject(new TypeError('Failed to fetch')),
    });

    const searchSpy = vi.spyOn(apiClient.search, 'query');

    await waitFor(() => {
      expect(screen.getByTestId('probe-auth-status')).toHaveTextContent('authenticated');
      expect(screen.getByRole('option', { name: /Presupuesto trimestral/i })).toBeInTheDocument();
    });

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'presupuesto' } });

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalledTimes(1);
    });

    // Local result stays intact and interactive without surfacing errors
    const localOption = screen.getByRole('option', { name: /Presupuesto trimestral/i });
    expect(localOption).toBeInTheDocument();
    expect(localOption).toHaveTextContent('Resumen financiero local');

    fireEvent.click(localOption);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/notes');
    expect(screen.getByTestId('probe-search')).toHaveTextContent('?note=note-local-resilient');
  });

  it('debounces rapid typing, aborts stale in-flight requests, and renders English Events group', async () => {
    const firstRequestDeferred: { resolve: ((response: Response) => void) | null } = {
      resolve: null,
    };
    const capturedRequests: Array<{ query: string; signal: AbortSignal | null | undefined }> = [];

    const { apiClient } = await renderPalette({
      initialOpen: true,
      initialLocale: 'en',
      searchHandler: (q, _limit, signal) => {
        capturedRequests.push({ query: q, signal });
        if (q === 'plan') {
          return new Promise<Response>((resolve) => {
            firstRequestDeferred.resolve = resolve;
          });
        }
        return new Response(
          JSON.stringify({
            query: q,
            results: [
              {
                entityId: 'event-en-1',
                entityType: 'event',
                title: 'Planning review',
                snippet: 'North room · 10:00',
                updatedAt: '2026-12-06T12:00:00.000Z',
              },
            ],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      },
    });

    const searchSpy = vi.spyOn(apiClient.search, 'query');

    await waitFor(() => {
      expect(screen.getByTestId('probe-auth-status')).toHaveTextContent('authenticated');
    });

    const combobox = screen.getByRole('combobox');

    // Rapid typing collapses into a single debounced request for "plan"
    fireEvent.change(combobox, { target: { value: 'pl' } });
    fireEvent.change(combobox, { target: { value: 'pla' } });
    fireEvent.change(combobox, { target: { value: 'plan' } });

    await waitFor(() => {
      expect(capturedRequests).toHaveLength(1);
    });
    expect(capturedRequests[0]?.query).toBe('plan');
    expect(searchSpy).toHaveBeenCalledTimes(1);

    // Updating query while "plan" is in flight aborts the stale request
    fireEvent.change(combobox, { target: { value: 'planning' } });
    expect(capturedRequests[0]?.signal?.aborted).toBe(true);

    // Even if the stale response resolves late, it must never overwrite fresh results
    firstRequestDeferred.resolve?.(
      new Response(
        JSON.stringify({
          query: 'plan',
          results: [
            {
              entityId: 'note-stale',
              entityType: 'note',
              title: 'Stale note from plan',
              snippet: 'Should never render',
              updatedAt: '2026-12-06T11:00:00.000Z',
            },
          ],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Planning review/i })).toBeInTheDocument();
    });

    expect(screen.queryByRole('option', { name: /Stale note from plan/i })).not.toBeInTheDocument();
    const listbox = screen.getByRole('listbox');
    const eventsGroup = within(listbox).getByRole('group', { name: 'Events' });
    expect(
      within(eventsGroup).getByRole('option', { name: /Planning review/i }),
    ).toBeInTheDocument();
  });

  it('indexes local/offline calendar events immediately, deduplicates remote hits, and navigates to /calendar?event=<id>', async () => {
    const localEvent: WorkspaceCalendarEvent = {
      id: 'evt-local-1',
      title: 'Demo con equipo móvil',
      dateIso: '2026-12-10',
      startHour: 11,
      startMinute: 30,
      durationMinutes: 60,
      location: 'Sala sur',
      notes: 'Revisar gesto de arrastre',
      colorTone: 'accent',
      createdAt: '2026-12-06T09:00:00.000Z',
      updatedAt: '2026-12-06T09:00:00.000Z',
    };

    const guestView = await renderPalette({
      initialOpen: true,
      authenticated: false,
      userId: 'local',
      initialUrl: '/notes',
      events: [localEvent],
    });

    const guestCombobox = screen.getByRole('combobox');
    fireEvent.change(guestCombobox, { target: { value: 'equipo movil' } });

    const listbox = screen.getByRole('listbox');
    const eventsGroup = within(listbox).getByRole('group', { name: 'Eventos' });
    const eventOption = within(eventsGroup).getByRole('option', {
      name: /Demo con equipo móvil/i,
    });
    expect(eventOption).toHaveAttribute('data-kind', 'event');
    expect(eventOption).toHaveTextContent('Sala sur');
    expect(eventOption).toHaveTextContent('11:30');

    fireEvent.click(eventOption);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/calendar');
    expect(screen.getByTestId('probe-search')).toHaveTextContent('?event=evt-local-1');

    guestView.unmount();

    // Authenticated remote hit with same ID deduplicates against local event
    await renderPalette({
      initialOpen: true,
      authenticated: true,
      events: [localEvent],
      searchHandler: (q) =>
        new Response(
          JSON.stringify({
            query: q,
            results: [
              {
                entityId: 'evt-local-1',
                entityType: 'event',
                title: 'Demo con equipo móvil',
                snippet: 'Sala sur · 11:30',
                updatedAt: '2026-12-06T09:00:00.000Z',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    });

    await waitFor(() => {
      expect(screen.getByTestId('probe-auth-status')).toHaveTextContent('authenticated');
    });

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'equipo' } });
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(screen.getAllByRole('option', { name: /Demo con equipo móvil/i })).toHaveLength(1);
  });

  it('provides Quick Create actions for New task (/tasks?new=1) and New event (/calendar?new=1) plus remote loading cue', async () => {
    const deferred: { resolve: ((response: Response) => void) | null } = { resolve: null };

    const esView = await renderPalette({
      initialOpen: true,
      initialUrl: '/notes',
      searchHandler: () =>
        new Promise<Response>((resolve) => {
          deferred.resolve = resolve;
        }),
    });

    // Quick action: Nueva tarea -> /tasks?new=1
    fireEvent.click(screen.getByRole('option', { name: 'Nueva tarea' }));
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/tasks');
    expect(screen.getByTestId('probe-search')).toHaveTextContent('?new=1');

    // Quick action: Nuevo evento -> /calendar?new=1
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.click(screen.getByRole('option', { name: 'Nuevo evento' }));
    expect(screen.getByTestId('probe-route')).toHaveTextContent('/calendar');
    expect(screen.getByTestId('probe-search')).toHaveTextContent('?new=1');

    // Remote loading indicator appears while /v1/search is in flight and clears on resolve
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByTestId('probe-auth-status')).toHaveTextContent('authenticated');
    });

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'remoto' } });
    const loadingCue = await screen.findByTestId('command-palette-remote-loading');
    expect(loadingCue).toHaveAttribute('aria-live', 'polite');

    deferred.resolve?.(
      new Response(JSON.stringify({ query: 'remoto', results: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId('command-palette-remote-loading')).not.toBeInTheDocument();
    });

    esView.unmount();

    // Verify English quick action labels
    await renderPalette({ initialOpen: true, initialLocale: 'en' });
    expect(screen.getByRole('option', { name: 'New task' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'New event' })).toBeInTheDocument();
  });

  it('marks background document.body siblings inert + aria-hidden with ref-counting while open and restores on close', async () => {
    const { container } = await renderPalette({ initialOpen: false });

    expect(container).not.toHaveAttribute('inert');
    expect(container).not.toHaveAttribute('aria-hidden');
    expect(container).not.toHaveAttribute(INERT_COUNT_ATTRIBUTE);

    fireEvent.click(screen.getByTestId('trigger-button'));
    const dialog = screen.getByRole('dialog');
    expect(dialog).not.toHaveAttribute('inert');
    expect(container).toHaveAttribute('inert');
    expect(container).toHaveAttribute('aria-hidden', 'true');
    expect(container).toHaveAttribute(INERT_COUNT_ATTRIBUTE, '1');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(container).not.toHaveAttribute('inert');
    expect(container).not.toHaveAttribute('aria-hidden');
    expect(container).not.toHaveAttribute(INERT_COUNT_ATTRIBUTE);
  });

  it('never marks [data-radix-portal] siblings inert while open so nested Radix popovers remain interactive', async () => {
    const radixPortal = document.createElement('div');
    radixPortal.setAttribute('data-radix-portal', '');
    radixPortal.textContent = 'Date popover';
    document.body.append(radixPortal);

    try {
      const { container } = await renderPalette({ initialOpen: true });
      expect(container).toHaveAttribute('inert');
      expect(radixPortal).not.toHaveAttribute('inert');
      expect(radixPortal).not.toHaveAttribute('aria-hidden');
      expect(radixPortal).not.toHaveAttribute(INERT_COUNT_ATTRIBUTE);
    } finally {
      radixPortal.remove();
    }
  });

  it('displays a subtle localized offline cache cue in the footer when offline and hides it online', async () => {
    const onLineSpy = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);

    const esView = await renderPalette({ initialOpen: true, initialLocale: 'es' });
    expect(screen.queryByTestId('command-palette-offline-cue')).not.toBeInTheDocument();

    onLineSpy.mockReturnValue(false);
    fireEvent(window, new Event('offline'));

    const esCue = await screen.findByTestId('command-palette-offline-cue');
    expect(esCue).toHaveTextContent('Sin conexión · buscando en caché local');

    onLineSpy.mockReturnValue(true);
    fireEvent(window, new Event('online'));
    await waitFor(() => {
      expect(screen.queryByTestId('command-palette-offline-cue')).not.toBeInTheDocument();
    });

    esView.unmount();

    onLineSpy.mockReturnValue(false);
    await renderPalette({ initialOpen: true, initialLocale: 'en' });
    const enCue = screen.getByTestId('command-palette-offline-cue');
    expect(enCue).toHaveTextContent('Offline · searching local device cache');
  });
});
