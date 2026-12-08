import { type ApiTask, type AuthUser, createCedarApiClient } from '@cedar/api-client';
import type { CreditSummary } from '@cedar/domain';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactNode, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type WorkspaceInMindItem,
  useInMindItems,
  writeStoredInMindItems,
} from '../src/features/notes/useInMindItems';
import {
  type WorkspaceTaskItem,
  classifyTaskDateScope,
  computeQuickPostponeTarget,
  readStoredWorkspaceTasks,
  useWorkspaceTasks,
  writeStoredWorkspaceTasks,
} from '../src/features/notes/useWorkspaceTasks';
import { AuthProvider, useAuthState, useCredits } from '../src/lib/auth-context';
import { ClientsProvider, createWebSyncEngine, resetWebClients } from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import { RouterProvider } from '../src/lib/router';
import { REDUCE_MOTION_STORAGE_KEY, ThemeProvider } from '../src/lib/theme';
import WorkspacePlaceholderRoute from '../src/routes/WorkspacePlaceholderRoute';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function formatLocalIso(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function makeTask(overrides: Partial<WorkspaceTaskItem> = {}): WorkspaceTaskItem {
  const now = new Date().toISOString();
  return {
    id: `task-${Math.random().toString(36).slice(2, 8)}`,
    noteId: null,
    title: 'Tarea de ejemplo',
    description: null,
    notes: null,
    status: 'pending',
    priority: null,
    tag: null,
    dueLabel: null,
    dueTime: null,
    archived: false,
    sourceQuote: null,
    subtasks: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeInMindItem(overrides: Partial<WorkspaceInMindItem> = {}): WorkspaceInMindItem {
  const now = new Date().toISOString();
  return {
    id: 'inmind-1',
    title: 'Revisar arquitectura de notas',
    context: 'Idea guardada desde la nota de diseño',
    status: 'active',
    nudgeIntervalDays: 3,
    nextNudgeAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    nudgeCount: 0,
    ignoredNudgeCount: 0,
    sourceNoteId: 'note-1',
    sourceQuote: 'Revisar arquitectura de notas',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

interface RenderTasksOptions {
  readonly initialUrl?: string;
  readonly locale?: 'es' | 'en';
  readonly reduceMotion?: boolean;
  readonly fetchImpl?: typeof fetch;
}

function renderTasksRoute(options: RenderTasksOptions = {}) {
  const storage = new InMemorySyncStorage();
  const apiClient = createCedarApiClient({
    baseUrl: 'https://api.example.com',
    fetchImpl: options.fetchImpl ?? (async () => jsonResponse(null)),
  });
  const syncEngine = createWebSyncEngine(apiClient, storage, { syncHintDebounceMs: 0 });

  if (options.reduceMotion) {
    window.localStorage.setItem(REDUCE_MOTION_STORAGE_KEY, 'true');
  }

  return render(
    <ThemeProvider initialMode="light">
      <I18nProvider initialLocale={options.locale ?? 'es'}>
        <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
          <AuthProvider syncWebSocket={false}>
            <RouterProvider initialUrl={options.initialUrl ?? '/tasks'}>
              <WorkspacePlaceholderRoute section="tasks" />
            </RouterProvider>
          </AuthProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>,
  );
}

describe('/tasks Date Scope Filters, Quick-Postpone, Shortcuts, Deep-Link & Auth Perf', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.reduceMotion;
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    delete document.documentElement.dataset.reduceMotion;
    resetWebClients();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('filters tasks by All / Overdue / Today / Upcoming with tabular counts, status filter, and search', async () => {
    const now = new Date();
    const yesterdayIso = formatLocalIso(
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1),
    );
    const nextWeekIso = formatLocalIso(
      new Date(now.getFullYear(), now.getMonth(), now.getDate() + 4),
    );

    writeStoredWorkspaceTasks('local', [
      makeTask({
        id: 't-overdue',
        title: 'Enviar factura vencida',
        status: 'pending',
        dueLabel: yesterdayIso,
        tag: 'Finanzas',
      }),
      makeTask({
        id: 't-overdue-done',
        title: 'Tarea pasada ya completada',
        status: 'done',
        dueLabel: yesterdayIso,
      }),
      makeTask({
        id: 't-today-1',
        title: 'Revisar entrega de hoy',
        status: 'in_progress',
        dueLabel: 'Hoy',
        dueTime: '14:00',
        tag: 'Producto',
      }),
      makeTask({
        id: 't-upcoming',
        title: 'Planear sprint próximo',
        status: 'pending',
        dueLabel: nextWeekIso,
        tag: 'Producto',
      }),
      makeTask({
        id: 't-nodate',
        title: 'Idea sin fecha fija',
        status: 'pending',
        dueLabel: null,
      }),
    ]);

    renderTasksRoute();

    const scopeGroup = screen.getByRole('group', { name: 'Filtrar tareas por fecha' });
    const allBtn = within(scopeGroup).getByRole('button', { name: /Todas/ });
    const overdueBtn = within(scopeGroup).getByRole('button', { name: /Vencidas/ });
    const todayBtn = within(scopeGroup).getByRole('button', { name: /Hoy/ });
    const upcomingBtn = within(scopeGroup).getByRole('button', { name: /Próximas/ });

    // Counts exclude completed tasks from Overdue bucket
    expect(allBtn).toHaveAttribute('aria-pressed', 'true');
    expect(allBtn).toHaveTextContent('5');
    expect(overdueBtn).toHaveTextContent('1');
    expect(todayBtn).toHaveTextContent('1');
    expect(upcomingBtn).toHaveTextContent('1');

    // Click Overdue -> shows only open overdue task
    fireEvent.click(overdueBtn);
    expect(overdueBtn).toHaveAttribute('aria-pressed', 'true');
    expect(allBtn).toHaveAttribute('aria-pressed', 'false');
    const listView = screen.getByTestId('tasks-list-view');
    expect(within(listView).getByText('Enviar factura vencida')).toBeInTheDocument();
    expect(within(listView).queryByText('Tarea pasada ya completada')).not.toBeInTheDocument();
    expect(within(listView).queryByText('Revisar entrega de hoy')).not.toBeInTheDocument();

    // Click Today -> shows only Today task
    fireEvent.click(todayBtn);
    expect(todayBtn).toHaveAttribute('aria-pressed', 'true');
    expect(within(listView).getByText('Revisar entrega de hoy')).toBeInTheDocument();
    expect(within(listView).queryByText('Planear sprint próximo')).not.toBeInTheDocument();

    // Click Upcoming -> shows only Upcoming task
    fireEvent.click(upcomingBtn);
    expect(upcomingBtn).toHaveAttribute('aria-pressed', 'true');
    expect(within(listView).getByText('Planear sprint próximo')).toBeInTheDocument();
    expect(within(listView).queryByText('Idea sin fecha fija')).not.toBeInTheDocument();

    // Combine with search query ("Producto"): counts update cleanly to Today=1, Upcoming=1, Overdue=0
    fireEvent.click(allBtn);
    const searchInput = screen.getByPlaceholderText('Buscar tareas…');
    fireEvent.change(searchInput, { target: { value: 'producto' } });
    expect(allBtn).toHaveTextContent('2');
    expect(overdueBtn).toHaveTextContent('0');
    expect(todayBtn).toHaveTextContent('1');
    expect(upcomingBtn).toHaveTextContent('1');

    // Combine with status filter in TaskSideDock ("En proceso") -> leaves only Today task
    fireEvent.click(screen.getByRole('button', { name: 'Filtros' }));
    const filtersDrawer = await screen.findByTestId('tasks-filters-drawer');
    fireEvent.click(within(filtersDrawer).getByRole('button', { name: /En proceso/ }));
    expect(allBtn).toHaveTextContent('1');
    expect(todayBtn).toHaveTextContent('1');
    expect(upcomingBtn).toHaveTextContent('0');

    // Date scope is also synced inside TaskSideDock Filters drawer
    const dockScopeGroup = within(filtersDrawer).getByRole('group', { name: 'Fecha' });
    fireEvent.click(within(dockScopeGroup).getByRole('button', { name: /Hoy/ }));
    expect(todayBtn).toHaveAttribute('aria-pressed', 'true');

    // Reset filters restores all tasks and clears date scope + search
    fireEvent.click(within(filtersDrawer).getByRole('button', { name: 'Restablecer' }));
    expect(allBtn).toHaveAttribute('aria-pressed', 'true');
    expect(allBtn).toHaveTextContent('5');
    expect(searchInput).toHaveValue('');
  });

  it('computes deterministic quick-postpone presets (This afternoon, Tomorrow, Next week)', () => {
    // 1. Before 16:00 -> today at 17:00 local
    const morning = new Date(2026, 11, 9, 10, 15, 0, 0); // Wed Dec 9, 2026 10:15
    const afternoonFromMorning = computeQuickPostponeTarget('this_afternoon', 'es', morning);
    expect(afternoonFromMorning.dueLabel).toBe('Hoy');
    expect(afternoonFromMorning.dueTime).toBe('17:00');

    // 2. At or after 16:00 -> +2 hours local
    const lateAfternoon = new Date(2026, 11, 9, 16, 30, 0, 0); // 16:30 -> 18:30
    const afternoonFromLate = computeQuickPostponeTarget('this_afternoon', 'en', lateAfternoon);
    expect(afternoonFromLate.dueLabel).toBe('Today');
    expect(afternoonFromLate.dueTime).toBe('18:30');

    // 3. Tomorrow -> tomorrow 09:00 local
    const tomorrow = computeQuickPostponeTarget('tomorrow', 'en', morning);
    expect(tomorrow.dueLabel).toBe('Tomorrow');
    expect(tomorrow.dueTime).toBe('09:00');
    const tomorrowDate = new Date(tomorrow.dueAtIso);
    expect(tomorrowDate.getDate()).toBe(10);
    expect(tomorrowDate.getHours()).toBe(9);
    expect(tomorrowDate.getMinutes()).toBe(0);

    // 4. Next week -> next Monday 09:00 local (from Wed Dec 9 -> Mon Dec 14; from Mon Dec 14 -> Mon Dec 21; from Sun Dec 13 -> Mon Dec 14)
    const fromWed = computeQuickPostponeTarget('next_week', 'es', new Date(2026, 11, 9, 11, 0));
    const wedTarget = new Date(fromWed.dueAtIso);
    expect(wedTarget.getDay()).toBe(1);
    expect(wedTarget.getDate()).toBe(14);
    expect(fromWed.dueTime).toBe('09:00');

    const fromMon = computeQuickPostponeTarget('next_week', 'en', new Date(2026, 11, 14, 11, 0));
    const monTarget = new Date(fromMon.dueAtIso);
    expect(monTarget.getDay()).toBe(1);
    expect(monTarget.getDate()).toBe(21);

    const fromSun = computeQuickPostponeTarget('next_week', 'en', new Date(2026, 11, 13, 11, 0));
    const sunTarget = new Date(fromSun.dueAtIso);
    expect(sunTarget.getDay()).toBe(1);
    expect(sunTarget.getDate()).toBe(14);

    // Verify classifyTaskDateScope recognizes Overdue/Today/Upcoming cleanly
    expect(
      classifyTaskDateScope({ dueLabel: '2026-12-08', dueTime: null, status: 'pending' }, morning),
    ).toBe('overdue');
    expect(
      classifyTaskDateScope({ dueLabel: '2026-12-08', dueTime: null, status: 'done' }, morning),
    ).toBeNull();
    expect(
      classifyTaskDateScope({ dueLabel: 'Hoy', dueTime: '17:00', status: 'pending' }, morning),
    ).toBe('today');
    expect(
      classifyTaskDateScope({ dueLabel: 'Mañana', dueTime: '09:00', status: 'pending' }, morning),
    ).toBe('upcoming');
  });

  it('quick-postpones a task row in /tasks with confirmation toast + Undo and sends clean dueAt-only API patch', async () => {
    const patchPayloads: Array<Record<string, unknown>> = [];
    const authUser: AuthUser = {
      id: 'user-postpone-1',
      email: 'demo@example.com',
      name: 'Demo User',
      emailVerified: true,
      image: null,
    };
    const creditSummary: CreditSummary = {
      planCode: 'beta_free',
      periodYm: '2026-12',
      monthlyAllowance: 100,
      monthlyUsed: 5,
      monthlyRemaining: 95,
      topupBalance: 0,
      totalRemaining: 95,
      storageBytesUsed: 1024,
      storageLimitBytes: 150 * 1024 * 1024,
      maxCalendars: 1,
      maxVoiceSecondsPerNote: 300,
      resetAt: '2027-01-01T00:00:00.000Z',
    };

    const seededTask = makeTask({
      id: 'task-postpone-1',
      title: 'Preparar demo semanal',
      priority: null,
      tag: 'Equipo',
      dueLabel: 'Hoy',
      dueTime: '11:00',
    });
    const baseApiTask: ApiTask = {
      id: seededTask.id,
      userId: authUser.id,
      title: seededTask.title,
      description: null,
      status: 'todo',
      priority: 'medium',
      dueAt: new Date().toISOString(),
      scheduledStartAt: null,
      scheduledEndAt: null,
      estimatedMinutes: null,
      sourceNoteId: null,
      sourceQuote: null,
      embeddedNote: null,
      sortOrder: 0,
      completedAt: null,
      subtasks: [],
      archived: false,
      version: 1,
      syncSeq: 1,
      createdAt: seededTask.createdAt,
      updatedAt: seededTask.updatedAt,
      deletedAt: null,
    };
    writeStoredWorkspaceTasks(authUser.id, [seededTask]);

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          user: authUser,
          session: {
            id: 'sess-1',
            userId: authUser.id,
            expiresAt: '2027-01-01T00:00:00.000Z',
          },
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(creditSummary);
      }
      if (url.includes('/v1/tasks/task-postpone-1') && method === 'PATCH') {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        patchPayloads.push(parsed);
        return jsonResponse({
          ...baseApiTask,
          dueAt: (parsed.dueAt as string | null | undefined) ?? null,
          version: 2,
          syncSeq: 2,
          updatedAt: new Date().toISOString(),
        });
      }
      if (url.includes('/v1/tasks') && method === 'GET') {
        return jsonResponse({
          items: [baseApiTask],
          nextCursor: null,
        });
      }
      return jsonResponse({ items: [], nextCursor: null });
    };

    renderTasksRoute({ fetchImpl });

    await screen.findByText('Preparar demo semanal');

    // Trigger quick-postpone menu on the task row and choose "Mañana"
    const postponeTrigger = screen.getByRole('button', {
      name: 'Posponer tarea: Preparar demo semanal',
    });
    fireEvent.keyDown(postponeTrigger, { key: 'Enter' });

    const tomorrowOption = await screen.findByRole('menuitem', { name: /Mañana/ });
    fireEvent.click(tomorrowOption);

    await waitFor(() => {
      const stored = readStoredWorkspaceTasks(authUser.id).find((t) => t.id === 'task-postpone-1');
      expect(stored?.dueLabel).toBe('Mañana');
      expect(stored?.dueTime).toBe('09:00');
    });

    // Verify API payload sends valid ISO dueAt and NEVER sends priority: null or unknown tag field
    await waitFor(() => {
      expect(patchPayloads.length).toBeGreaterThanOrEqual(1);
    });
    const sentPatch = patchPayloads[0] as Record<string, unknown>;
    expect(typeof sentPatch.dueAt).toBe('string');
    expect(Number.isNaN(Date.parse(String(sentPatch.dueAt)))).toBe(false);
    expect('priority' in sentPatch).toBe(false);
    expect('tag' in sentPatch).toBe(false);

    // Toast confirms postponement and Undo reverts the original dueLabel & dueTime
    const toastRegion = screen.getByRole('region', { name: 'Notificaciones' });
    expect(within(toastRegion).getByText('Pospuesta para mañana')).toBeInTheDocument();
    fireEvent.click(within(toastRegion).getByRole('button', { name: 'Deshacer' }));

    await waitFor(() => {
      const reverted = readStoredWorkspaceTasks(authUser.id).find(
        (t) => t.id === 'task-postpone-1',
      );
      expect(reverted?.dueLabel).toBe('Hoy');
    });
  });

  it('supports /tasks keyboard shortcuts (N, 1/2/3, J/K, ArrowDown/ArrowUp, X) while guarding inputs, modifiers, and modals', async () => {
    writeStoredWorkspaceTasks('local', [
      makeTask({ id: 'k-task-1', title: 'Primera tarea', createdAt: '2026-12-08T12:00:00.000Z' }),
      makeTask({ id: 'k-task-2', title: 'Segunda tarea', createdAt: '2026-12-08T11:00:00.000Z' }),
    ]);

    renderTasksRoute();

    const quickAddInput = screen.getByPlaceholderText('Añadir una tarea…');
    expect(document.activeElement).not.toBe(quickAddInput);

    // 'N' focuses quick-add task input
    fireEvent.keyDown(window, { key: 'n' });
    expect(document.activeElement).toBe(quickAddInput);

    // Typing '2' or 'x' inside editable quick-add input must NOT trigger shortcuts
    fireEvent.keyDown(quickAddInput, { key: '2' });
    fireEvent.keyDown(quickAddInput, { key: 'x' });
    expect(screen.getByTestId('tasks-list-view')).toBeInTheDocument();
    expect(readStoredWorkspaceTasks('local').every((t) => t.status === 'pending')).toBe(true);

    // Blur input; modifier keys (Ctrl/Meta/Alt) must NOT trigger shortcuts
    quickAddInput.blur();
    fireEvent.keyDown(window, { key: '2', ctrlKey: true });
    fireEvent.keyDown(window, { key: '3', metaKey: true });
    fireEvent.keyDown(window, { key: 'n', altKey: true });
    expect(screen.getByTestId('tasks-list-view')).toBeInTheDocument();

    // '2' -> Board view, '3' -> In mind view, '1' -> List view
    fireEvent.keyDown(window, { key: '2' });
    expect(screen.getByTestId('tasks-kanban-board')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: '3' });
    expect(screen.getByTestId('tasks-in-mind-view')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: '1' });
    expect(screen.getByTestId('tasks-list-view')).toBeInTheDocument();

    // 'J' moves active highlight & focus to first task, then second task
    fireEvent.keyDown(window, { key: 'j' });
    const firstRow = document.querySelector<HTMLElement>('[data-task-morph-id="k-task-1"]');
    const secondRow = document.querySelector<HTMLElement>('[data-task-morph-id="k-task-2"]');
    expect(firstRow).toHaveAttribute('data-keyboard-active', 'true');
    expect(firstRow?.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(window, { key: 'j' });
    expect(secondRow).toHaveAttribute('data-keyboard-active', 'true');
    expect(secondRow?.contains(document.activeElement)).toBe(true);

    // 'K' moves back to first task; ArrowDown moves forward when focused inside task list
    fireEvent.keyDown(window, { key: 'k' });
    expect(firstRow).toHaveAttribute('data-keyboard-active', 'true');

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
    expect(secondRow).toHaveAttribute('data-keyboard-active', 'true');

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowUp' });
    expect(firstRow).toHaveAttribute('data-keyboard-active', 'true');

    // 'X' toggles completion of currently selected task
    fireEvent.keyDown(window, { key: 'x' });
    expect(readStoredWorkspaceTasks('local').find((t) => t.id === 'k-task-1')?.status).toBe('done');

    // When a modal/dock is open (e.g. TaskDetailModal), '2'/'3'/'x' are ignored
    fireEvent.click(screen.getByRole('button', { name: 'Segunda tarea' }));
    await screen.findByTestId('task-detail-modal');
    fireEvent.keyDown(window, { key: '3' });
    expect(screen.queryByTestId('tasks-in-mind-view')).not.toBeInTheDocument();
  });

  it('deep-links ?view=in_mind&nudge=<id>, scrolls card into view, applies brief highlight, and respects reduced motion', () => {
    vi.useFakeTimers();
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    writeStoredInMindItems('local', [
      makeInMindItem({ id: 'nudge-target-1', title: 'Recordatorio desde nota' }),
      makeInMindItem({ id: 'nudge-other-2', title: 'Otra idea pendiente' }),
    ]);

    renderTasksRoute({
      initialUrl: '/tasks?view=in_mind&nudge=nudge-target-1',
      reduceMotion: true,
    });

    const inMindView = screen.getByTestId('tasks-in-mind-view');
    const targetCard = inMindView.querySelector<HTMLElement>('[data-in-mind-id="nudge-target-1"]');
    expect(targetCard).not.toBeNull();
    expect(targetCard).toHaveAttribute('data-highlighted', 'true');

    // Flush animation frame so scrollIntoView runs with reduced-motion 'auto'
    act(() => {
      vi.advanceTimersByTime(32);
    });
    expect(scrollIntoViewMock).toHaveBeenCalledWith({
      behavior: 'auto',
      block: 'center',
    });

    // Highlight ring is brief and clears cleanly after timeout
    act(() => {
      vi.advanceTimersByTime(3500);
    });
    expect(targetCard).not.toHaveAttribute('data-highlighted');
  });

  it('does not cascade credit updates into useWorkspaceTasks or useInMindItems re-renders', async () => {
    let creditsCallCount = 0;
    const authUser: AuthUser = {
      id: 'user-perf-1',
      email: 'perf@example.com',
      name: 'Perf User',
      emailVerified: true,
      image: null,
    };

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          user: authUser,
          session: {
            id: 'sess-perf',
            userId: authUser.id,
            expiresAt: '2027-01-01T00:00:00.000Z',
          },
        });
      }
      if (url.includes('/v1/credits/summary')) {
        creditsCallCount += 1;
        const remaining = Math.max(0, 100 - creditsCallCount * 5);
        const summary: CreditSummary = {
          planCode: 'beta_free',
          periodYm: '2026-12',
          monthlyAllowance: 100,
          monthlyUsed: 100 - remaining,
          monthlyRemaining: remaining,
          topupBalance: 0,
          totalRemaining: remaining,
          storageBytesUsed: 1024,
          storageLimitBytes: 150 * 1024 * 1024,
          maxCalendars: 1,
          maxVoiceSecondsPerNote: 300,
          resetAt: '2027-01-01T00:00:00.000Z',
        };
        return jsonResponse(summary);
      }
      if (url.includes('/v1/tasks') || url.includes('/v1/in-mind')) {
        return jsonResponse({ items: [], nextCursor: null });
      }
      return jsonResponse(null);
    };

    let taskHookRenders = 0;
    let inMindHookRenders = 0;
    let refreshCreditsFn: (() => Promise<unknown>) | null = null;

    function TasksHookProbe(): ReactNode {
      taskHookRenders += 1;
      useWorkspaceTasks('local');
      return <span data-testid="tasks-probe">ok</span>;
    }

    function InMindHookProbe(): ReactNode {
      inMindHookRenders += 1;
      useInMindItems('local');
      return <span data-testid="inmind-probe">ok</span>;
    }

    function CreditsProbe(): ReactNode {
      const credits = useCredits();
      const { refreshCredits } = useAuthState();
      useEffect(() => {
        refreshCreditsFn = refreshCredits;
      }, [refreshCredits]);
      return <span data-testid="credits-remaining">{credits?.totalRemaining ?? 'none'}</span>;
    }

    const apiClient = createCedarApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl,
    });
    const syncEngine = createWebSyncEngine(apiClient, new InMemorySyncStorage(), {
      syncHintDebounceMs: 0,
    });

    render(
      <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
        <AuthProvider syncWebSocket={false}>
          <TasksHookProbe />
          <InMindHookProbe />
          <CreditsProbe />
        </AuthProvider>
      </ClientsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('credits-remaining')).toHaveTextContent('95');
    });

    const tasksBefore = taskHookRenders;
    const inMindBefore = inMindHookRenders;

    await act(async () => {
      await refreshCreditsFn?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('credits-remaining')).toHaveTextContent('90');
    });

    expect(taskHookRenders).toBe(tasksBefore);
    expect(inMindHookRenders).toBe(inMindBefore);
  });

  it('restores focus to the row add-subtask trigger when Escape cancels inline subtask input', () => {
    writeStoredWorkspaceTasks('local', [
      makeTask({ id: 't-sub-esc', title: 'Preparar agenda trimestral' }),
    ]);

    renderTasksRoute();

    const addSubBtn = screen.getByRole('button', {
      name: 'Añadir subtarea: Preparar agenda trimestral',
    });
    fireEvent.click(addSubBtn);

    const subtaskInput = screen.getByPlaceholderText('Nueva subtarea…');
    expect(subtaskInput).toBeInTheDocument();
    subtaskInput.focus();
    fireEvent.change(subtaskInput, { target: { value: 'Borrador cancelado' } });

    fireEvent.keyDown(subtaskInput, { key: 'Escape' });

    expect(screen.queryByPlaceholderText('Nueva subtarea…')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Añadir subtarea: Preparar agenda trimestral' }),
    );
  });

  it('supports per-column Kanban quick-add, keeps N shortcut in Board view, and bulk-archives completed tasks with Undo', async () => {
    writeStoredWorkspaceTasks('local', [
      makeTask({ id: 'b-pending', title: 'Definir alcance', status: 'pending' }),
      makeTask({ id: 'b-progress', title: 'Revisar prototipo', status: 'in_progress' }),
      makeTask({ id: 'b-done-1', title: 'Publicar notas', status: 'done' }),
      makeTask({ id: 'b-done-2', title: 'Enviar confirmación', status: 'done' }),
    ]);

    renderTasksRoute({ initialUrl: '/tasks?view=board' });

    const board = screen.getByTestId('tasks-kanban-board');
    expect(board).toBeInTheDocument();

    // Pressing 'N' inside Board view stays in Board view and opens & focuses the first column quick-add
    fireEvent.keyDown(window, { key: 'n' });
    expect(screen.getByTestId('tasks-kanban-board')).toBeInTheDocument();
    const pendingInput = within(board).getByLabelText('Añadir tarea: Pendiente');
    expect(document.activeElement).toBe(pendingInput);

    // Escape closes the column quick-add cleanly
    fireEvent.keyDown(pendingInput, { key: 'Escape' });
    expect(within(board).queryByLabelText('Añadir tarea: Pendiente')).toBe(
      within(board).getByRole('button', { name: 'Añadir tarea: Pendiente' }),
    );

    // Click "+ Añadir tarea" inside the "En proceso" column and create a task directly in `in_progress`
    const inProgressCol = within(board).getByRole('region', { name: 'En proceso' });
    fireEvent.click(
      within(inProgressCol).getByRole('button', { name: 'Añadir tarea: En proceso' }),
    );
    const inProgressInput = within(inProgressCol).getByPlaceholderText('Añadir una tarea…');
    fireEvent.change(inProgressInput, { target: { value: 'Afinar estados del tablero' } });
    fireEvent.keyDown(inProgressInput, { key: 'Enter' });

    const createdInProgress = readStoredWorkspaceTasks('local').find(
      (task) => task.title === 'Afinar estados del tablero',
    );
    expect(createdInProgress?.status).toBe('in_progress');
    expect(within(inProgressCol).getByText('Afinar estados del tablero')).toBeInTheDocument();

    // Lazy Board move menu opens on first click without static vendor-radix boot
    const moveBtn = within(inProgressCol).getByRole('button', {
      name: 'Mover a…: Revisar prototipo',
    });
    fireEvent.click(moveBtn);
    const doneOption = await screen.findByRole('menuitem', { name: 'Hecha' });
    fireEvent.click(doneOption);

    await waitFor(() => {
      const moved = readStoredWorkspaceTasks('local').find((task) => task.id === 'b-progress');
      expect(moved?.status).toBe('done');
    });

    // Bulk archive completed tasks (now 3 done tasks) with Undo toast
    const archiveDoneBtn = screen.getByTestId('tasks-archive-completed-btn');
    expect(archiveDoneBtn).toHaveTextContent('Archivar completadas');
    fireEvent.click(archiveDoneBtn);

    await waitFor(() => {
      const stored = readStoredWorkspaceTasks('local');
      const archived = stored.filter((task) => task.archived);
      expect(archived).toHaveLength(3);
    });
    expect(screen.queryByTestId('tasks-archive-completed-btn')).not.toBeInTheDocument();

    const toastRegion = screen.getByRole('region', { name: 'Notificaciones' });
    expect(within(toastRegion).getByText('3 tareas completadas archivadas')).toBeInTheDocument();

    // Undo restores all 3 archived tasks
    fireEvent.click(within(toastRegion).getByRole('button', { name: 'Deshacer' }));
    await waitFor(() => {
      const stored = readStoredWorkspaceTasks('local');
      expect(stored.filter((task) => task.archived)).toHaveLength(0);
    });
    expect(screen.getByTestId('tasks-archive-completed-btn')).toBeInTheDocument();

    // Lazy Board group-by menu switches columns to Priority cleanly
    const groupTrigger = screen.getByRole('button', { name: 'Agrupar columnas por' });
    fireEvent.click(groupTrigger);
    const priorityItem = await screen.findByRole('menuitem', { name: 'Prioridad' });
    fireEvent.click(priorityItem);
    expect(
      within(screen.getByTestId('tasks-kanban-board')).getByRole('region', { name: 'Alta' }),
    ).toBeInTheDocument();
  });
});
