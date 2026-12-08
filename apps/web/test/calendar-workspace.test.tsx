import {
  type AuthSessionResponse,
  type AuthUser,
  type CalendarEvent,
  createCedarApiClient,
} from '@cedar/api-client';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactNode, StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CalendarWorkspace,
  type CalendarWorkspaceProps,
  type WorkspaceCalendarEvent,
  buildEventIsoWindow,
  mapApiEventToWorkspaceEvent,
  readStoredWorkspaceEvents,
  resolveTaskDueDateIso,
  toLocalDateIso,
  useWorkspaceEvents,
  writeStoredWorkspaceEvents,
} from '../src/features/calendar';
import {
  type WorkspaceTaskItem,
  readStoredWorkspaceTasks,
  writeStoredWorkspaceTasks,
} from '../src/features/notes/useWorkspaceTasks';
import { AuthProvider, useOptionalAuth } from '../src/lib/auth-context';
import {
  ClientsProvider,
  LIVE_HINT_EVENT_NAME,
  createWebSyncEngine,
  resetWebClients,
} from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import { readOfflineEntityQueue } from '../src/lib/offline-entity-queue';
import { RouterProvider, useRouter } from '../src/lib/router';
import { ThemeProvider } from '../src/lib/theme';

const SAMPLE_USER: AuthUser = {
  id: 'user-cal-1',
  email: 'clara@example.com',
  name: 'Clara Méndez',
  emailVerified: true,
  image: null,
};

// Fixed local reference date: Wednesday, December 9, 2026 at 10:30 local time
const FIXED_NOW = new Date(2026, 11, 9, 10, 30, 0);
const FIXED_TODAY_ISO = '2026-12-09';
const FIXED_TOMORROW_ISO = '2026-12-10';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function SearchProbe(): ReactNode {
  const router = useRouter();
  return (
    <>
      <span data-testid="router-route">{router.route}</span>
      <span data-testid="router-search">{router.search}</span>
    </>
  );
}

interface RenderCalendarOptions {
  readonly authenticated?: boolean;
  readonly locale?: 'es' | 'en';
  readonly strictMode?: boolean;
  readonly initialUrl?: string;
  readonly fetchOverride?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  readonly props?: CalendarWorkspaceProps;
}

async function renderCalendarWorkspace(options: RenderCalendarOptions = {}) {
  const {
    authenticated = false,
    locale = 'es',
    strictMode = false,
    initialUrl,
    fetchOverride,
    props = {},
  } = options;
  const storage = new InMemorySyncStorage();
  const apiClient = createCedarApiClient({
    baseUrl: 'https://api.example.com',
    fetchImpl: async (input, init) => {
      if (fetchOverride) {
        return fetchOverride(input, init);
      }
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        const session: AuthSessionResponse = authenticated
          ? {
              session: {
                id: 'sess-cal-1',
                userId: SAMPLE_USER.id,
                expiresAt: '2026-12-20T00:00:00.000Z',
              },
              user: SAMPLE_USER,
            }
          : null;
        return jsonResponse(session);
      }
      if (url.includes('/v1/sync/pull')) {
        return jsonResponse({
          cursor: 0,
          nextCursor: 0,
          hasMore: false,
          serverTime: '2026-12-09T16:30:00.000Z',
          changes: [],
        });
      }
      return jsonResponse(null);
    },
  });
  const syncEngine = createWebSyncEngine(apiClient, storage);

  const innerContent = (
    <>
      <CalendarWorkspace now={FIXED_NOW} {...props} />
      {initialUrl !== undefined ? <SearchProbe /> : null}
    </>
  );

  const routedTree =
    initialUrl !== undefined ? (
      <RouterProvider initialUrl={initialUrl}>{innerContent}</RouterProvider>
    ) : (
      innerContent
    );

  const tree = (
    <ThemeProvider initialMode="dark">
      <I18nProvider initialLocale={locale}>
        <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
          <AuthProvider syncWebSocket={false}>{routedTree}</AuthProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>
  );

  const result = render(strictMode ? <StrictMode>{tree}</StrictMode> : tree);

  if (authenticated) {
    await waitFor(() => {
      expect(screen.getByTestId('calendar-route')).toBeInTheDocument();
    });
    // Allow auth session fetch to settle so userId switches to SAMPLE_USER.id
    await new Promise((resolve) => window.setTimeout(resolve, 20));
  }

  return result;
}

describe('CalendarWorkspace', () => {
  const originalInnerWidth = window.innerWidth;
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    window.localStorage.clear();
    resetWebClients();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1024,
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it('switches across Semana, Día, and Agenda views with full 24h grid, live current-time line, working-day auto-scroll, and quiet empty state', async () => {
    await renderCalendarWorkspace();

    expect(screen.getByRole('heading', { level: 1, name: 'Calendario' })).toBeInTheDocument();
    expect(screen.getByTestId('calendar-period-label')).toHaveTextContent('Diciembre 2026');
    const surface = screen.getByTestId('calendar-surface');
    expect(surface).toHaveAttribute('data-view', 'week');

    // Full 24h range (00:00 - 23:00) is rendered
    expect(screen.getByText('00:00')).toBeInTheDocument();
    expect(screen.getByText('07:00')).toBeInTheDocument();
    expect(screen.getByText('14:00')).toBeInTheDocument();
    expect(screen.getByText('23:00')).toBeInTheDocument();

    // Auto-scrolls to frame currentHour - 2 (08:00 -> 8 * 56px = 448px)
    expect(surface.scrollTop).toBe(448);

    // Live current-time hairline indicator reflects 10:30 (10.5 hours past 00:00)
    const nowIndicator = screen.getByTestId('calendar-now-indicator');
    expect(nowIndicator).toHaveAttribute('data-time', '10:30');
    expect(nowIndicator.style.insetBlockStart).toBe('calc(10.5 * var(--cedar-cal-hour-height))');

    // Whisper-quiet empty copy preserved on initial mount
    expect(screen.getByText('Tu agenda está despejada')).toBeInTheDocument();

    // View switcher exposes accessible radiogroup semantics
    const viewGroup = screen.getByRole('radiogroup', { name: 'Vista de calendario' });
    expect(within(viewGroup).getByRole('radio', { name: 'Semana' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    // Switch to Día view (single column for today)
    fireEvent.click(screen.getByRole('radio', { name: 'Día' }));
    expect(screen.getByTestId('calendar-surface')).toHaveAttribute('data-view', 'day');
    expect(await screen.findByTestId(`calendar-slot-${FIXED_TODAY_ISO}-09`)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-09`),
      ).not.toBeInTheDocument();
    });

    // Switch to Agenda view (whisper-quiet empty state)
    fireEvent.click(screen.getByRole('radio', { name: 'Agenda' }));
    expect(await screen.findByTestId('calendar-agenda-view')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId(`calendar-slot-${FIXED_TODAY_ISO}-09`)).not.toBeInTheDocument();
    });
    expect(screen.getByText('Tu agenda está despejada')).toBeInTheDocument();
    expect(
      screen.getByText('Los eventos y bloques de tiempo vinculados a tus notas aparecerán aquí'),
    ).toBeInTheDocument();

    // Switch back to Semana view (7 day columns)
    fireEvent.click(screen.getByRole('radio', { name: 'Semana' }));
    expect(screen.getByTestId('calendar-surface')).toHaveAttribute('data-view', 'week');
    expect(await screen.findByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-09`)).toBeInTheDocument();
  });

  it('frames 07:30 on mount when current time is before 06:00 and renders early/late events at true slots without clamping', async () => {
    const earlyMorningNow = new Date(2026, 11, 9, 3, 15, 0);
    writeStoredWorkspaceEvents('local', [
      {
        id: 'evt-early',
        title: 'Entrenamiento matutino',
        dateIso: FIXED_TODAY_ISO,
        startHour: 5,
        startMinute: 30,
        durationMinutes: 60,
        colorTone: 'accent',
        createdAt: '2026-12-09T01:00:00.000Z',
        updatedAt: '2026-12-09T01:00:00.000Z',
      },
      {
        id: 'evt-late',
        title: 'Despliegue nocturno',
        dateIso: FIXED_TODAY_ISO,
        startHour: 22,
        startMinute: 30,
        durationMinutes: 60,
        colorTone: 'warning',
        createdAt: '2026-12-09T01:05:00.000Z',
        updatedAt: '2026-12-09T01:05:00.000Z',
      },
    ]);

    await renderCalendarWorkspace({ props: { now: earlyMorningNow } });

    // Before 6am -> scrolls to 07:30 (7.5 * 56 = 420px)
    expect(screen.getByTestId('calendar-surface').scrollTop).toBe(420);

    const earlyBlock = screen.getByRole('button', { name: /Entrenamiento matutino/ });
    expect(earlyBlock.style.insetBlockStart).toBe('calc(5.5 * var(--cedar-cal-hour-height) + 2px)');

    const lateBlock = screen.getByRole('button', { name: /Despliegue nocturno/ });
    expect(lateBlock.style.insetBlockStart).toBe('calc(22.5 * var(--cedar-cal-hour-height) + 2px)');
  });

  it('opens the inline right dock when clicking an hour slot, pre-fills day & hour, and creates an event without backdrop dimming', async () => {
    await renderCalendarWorkspace();

    // Click Thursday Dec 10 at 14:00
    const targetSlot = screen.getByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-14`);
    fireEvent.click(targetSlot);

    // Inline right dock opens without a blocking modal dialog
    const route = screen.getByTestId('calendar-route');
    expect(route).toHaveAttribute('data-dock-open', 'true');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    const dock = await screen.findByTestId('calendar-event-dock');
    expect(within(dock).getByRole('heading', { name: 'Crear evento' })).toBeInTheDocument();
    expect(within(dock).getByRole('button', { name: /Fecha: Mañana/ })).toHaveAttribute(
      'data-date',
      FIXED_TOMORROW_ISO,
    );
    expect(within(dock).getByRole('button', { name: 'Hora: 14:00' })).toBeInTheDocument();

    // Fill title, location, duration 90m, tone, notes and submit
    fireEvent.change(within(dock).getByLabelText('Título'), {
      target: { value: 'Revisión de arquitectura' },
    });
    fireEvent.change(within(dock).getByLabelText('Ubicación'), {
      target: { value: 'Sala norte' },
    });
    fireEvent.click(within(dock).getByRole('button', { name: '1.5h' }));
    fireEvent.click(within(dock).getByRole('button', { name: 'Esmeralda' }));
    fireEvent.change(within(dock).getByLabelText('Notas'), {
      target: { value: 'Confirmar métricas de rendimiento' },
    });
    fireEvent.click(within(dock).getByRole('button', { name: 'Crear' }));

    // Dock closes and event block appears on the schedule
    expect(route).not.toHaveAttribute('data-dock-open');
    const eventButton = screen.getByRole('button', { name: /Revisión de arquitectura/ });
    expect(eventButton).toHaveAttribute('data-item-kind', 'event');
    expect(eventButton).toHaveAttribute('data-tone', 'success');
    expect(eventButton).toHaveTextContent('14:00');
    expect(eventButton).toHaveTextContent('Sala norte');

    // Event is also listed chronologically in Agenda view
    fireEvent.click(screen.getByRole('radio', { name: 'Agenda' }));
    const agenda = await screen.findByTestId('calendar-agenda-view');
    expect(within(agenda).getByText('Revisión de arquitectura')).toBeInTheDocument();
    expect(within(agenda).getByText('14:00 – 15:30')).toBeInTheDocument();
    expect(within(agenda).getByText('Sala norte')).toBeInTheDocument();
  });

  it('edits an existing event, deletes in 1 click with an Undo toast, and restores the event on Undo', async () => {
    await renderCalendarWorkspace();

    // Create initial event at today 11:00
    fireEvent.click(screen.getByTestId(`calendar-slot-${FIXED_TODAY_ISO}-11`));
    const createDock = await screen.findByTestId('calendar-event-dock');
    fireEvent.change(within(createDock).getByLabelText('Título'), {
      target: { value: 'Plan semanal' },
    });
    fireEvent.click(within(createDock).getByRole('button', { name: 'Crear' }));

    // Click existing event to open Edit mode in inline dock
    fireEvent.click(screen.getByRole('button', { name: /Plan semanal/ }));
    const editDock = await screen.findByTestId('calendar-event-dock');
    expect(within(editDock).getByRole('heading', { name: 'Editar evento' })).toBeInTheDocument();
    expect(within(editDock).getByLabelText('Título')).toHaveValue('Plan semanal');

    // Edit title and duration
    fireEvent.change(within(editDock).getByLabelText('Título'), {
      target: { value: 'Plan semanal actualizado' },
    });
    fireEvent.click(within(editDock).getByRole('button', { name: '2h' }));
    fireEvent.click(within(editDock).getByRole('button', { name: 'Guardar' }));

    expect(screen.getByRole('button', { name: /Plan semanal actualizado/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^11:00 Plan semanal$/ })).not.toBeInTheDocument();

    // Re-open and delete in 1 click
    fireEvent.click(screen.getByRole('button', { name: /Plan semanal actualizado/ }));
    const deleteDock = await screen.findByTestId('calendar-event-dock');
    fireEvent.click(within(deleteDock).getByRole('button', { name: 'Eliminar evento' }));

    expect(
      screen.queryByRole('button', { name: /Plan semanal actualizado/ }),
    ).not.toBeInTheDocument();
    expect(readStoredWorkspaceEvents('local')).toHaveLength(0);

    // Undo toast appears and clicking Deshacer restores the event cleanly
    expect(screen.getByText('Evento eliminado')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }));

    expect(screen.getByRole('button', { name: /Plan semanal actualizado/ })).toBeInTheDocument();
    expect(readStoredWorkspaceEvents('local')).toHaveLength(1);
    expect(readStoredWorkspaceEvents('local')[0]?.title).toBe('Plan semanal actualizado');
  });

  it('navigates previous, next, and back to today in both Week and Day modes', async () => {
    await renderCalendarWorkspace();

    // Initial week includes Dec 9, 2026 (Mon Dec 7 - Sun Dec 13)
    expect(screen.getByTestId('calendar-slot-2026-12-07-09')).toBeInTheDocument();
    expect(screen.getByTestId('calendar-slot-2026-12-13-09')).toBeInTheDocument();

    // Step forward 1 week -> Mon Dec 14 - Sun Dec 20
    fireEvent.click(screen.getByRole('button', { name: 'Semana siguiente' }));
    expect(await screen.findByTestId('calendar-slot-2026-12-14-09')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId('calendar-slot-2026-12-09-09')).not.toBeInTheDocument();
    });

    // Step forward 3 more weeks -> crosses into January 2027
    fireEvent.click(screen.getByRole('button', { name: 'Semana siguiente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Semana siguiente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Semana siguiente' }));
    expect(screen.getByTestId('calendar-period-label')).toHaveTextContent('Enero 2027');

    // Jump directly back to Hoy
    fireEvent.click(screen.getByRole('button', { name: 'Hoy' }));
    expect(screen.getByTestId('calendar-period-label')).toHaveTextContent('Diciembre 2026');
    expect(await screen.findByTestId(`calendar-slot-${FIXED_TODAY_ISO}-09`)).toBeInTheDocument();

    // Step backward 1 week -> Mon Nov 30 - Sun Dec 6
    fireEvent.click(screen.getByRole('button', { name: 'Semana anterior' }));
    expect(await screen.findByTestId('calendar-slot-2026-11-30-09')).toBeInTheDocument();

    // Jump back to Hoy, switch to Day mode, and step next/previous day
    fireEvent.click(screen.getByRole('button', { name: 'Hoy' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Día' }));
    expect(await screen.findByTestId(`calendar-slot-${FIXED_TODAY_ISO}-10`)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-10`),
      ).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Día siguiente' }));
    expect(await screen.findByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-10`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Día anterior' }));
    expect(await screen.findByTestId(`calendar-slot-${FIXED_TODAY_ISO}-10`)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-10`),
      ).not.toBeInTheDocument();
    });
  });

  it('displays timed tasks on the grid and all-day events + undated-time tasks in the All-Day strip and Agenda view', async () => {
    writeStoredWorkspaceEvents('local', [
      {
        id: 'evt-allday-flag',
        title: 'Conferencia anual',
        dateIso: FIXED_TODAY_ISO,
        startHour: 0,
        startMinute: 0,
        durationMinutes: 1440,
        allDay: true,
        colorTone: 'accent',
        createdAt: '2026-12-09T07:00:00.000Z',
        updatedAt: '2026-12-09T07:00:00.000Z',
      },
      {
        id: 'evt-long-span',
        title: 'Guardia de soporte',
        dateIso: FIXED_TOMORROW_ISO,
        startHour: 0,
        startMinute: 0,
        durationMinutes: 1380,
        colorTone: 'warning',
        createdAt: '2026-12-09T07:05:00.000Z',
        updatedAt: '2026-12-09T07:05:00.000Z',
      },
    ]);

    const sampleTasks: WorkspaceTaskItem[] = [
      {
        id: 'task-cal-1',
        noteId: null,
        title: 'Enviar propuesta final',
        description: 'Incluir cronograma actualizado',
        status: 'pending',
        priority: 'high',
        tag: 'Cliente',
        dueLabel: 'Hoy',
        dueTime: '09:00',
        archived: false,
        subtasks: [],
        createdAt: '2026-12-09T08:00:00.000Z',
        updatedAt: '2026-12-09T08:00:00.000Z',
      },
      {
        id: 'task-cal-2',
        noteId: null,
        title: 'Confirmar logística',
        status: 'pending',
        dueLabel: 'Mañana',
        dueTime: '16:30',
        archived: false,
        subtasks: [],
        createdAt: '2026-12-09T08:15:00.000Z',
        updatedAt: '2026-12-09T08:15:00.000Z',
      },
      {
        id: 'task-no-time',
        noteId: null,
        title: 'Tarea sin horario',
        status: 'pending',
        dueLabel: 'Hoy',
        dueTime: null,
        archived: false,
        subtasks: [],
        createdAt: '2026-12-09T08:20:00.000Z',
        updatedAt: '2026-12-09T08:20:00.000Z',
      },
    ];
    writeStoredWorkspaceTasks('local', sampleTasks);

    await renderCalendarWorkspace();

    // Timed tasks render as distinct task blocks on the hourly grid
    const todayTaskBlock = screen.getByRole('button', { name: /Enviar propuesta final/ });
    expect(todayTaskBlock).toHaveAttribute('data-item-kind', 'task');
    expect(todayTaskBlock).toHaveTextContent('09:00');

    const tomorrowTaskBlock = screen.getByRole('button', { name: /Confirmar logística/ });
    expect(tomorrowTaskBlock).toHaveAttribute('data-item-kind', 'task');
    expect(tomorrowTaskBlock).toHaveTextContent('16:30');

    // All-day events (>= 23h or allDay: true) & undated-time due tasks appear in the All-Day strip
    const allDayStrip = screen.getByTestId('calendar-allday-strip');
    expect(within(allDayStrip).getByRole('button', { name: 'Conferencia anual' })).toHaveAttribute(
      'data-all-day',
      'true',
    );
    expect(within(allDayStrip).getByRole('button', { name: 'Guardia de soporte' })).toHaveAttribute(
      'data-all-day',
      'true',
    );
    const undatedTaskChip = within(allDayStrip).getByRole('button', { name: 'Tarea sin horario' });
    expect(undatedTaskChip).toHaveAttribute('data-item-kind', 'task');
    expect(undatedTaskChip).toHaveAttribute('data-all-day', 'true');

    // Clicking the scheduled task opens the inline dock and lets the user toggle completion
    fireEvent.click(todayTaskBlock);
    const taskDock = await screen.findByTestId('calendar-event-dock');
    expect(within(taskDock).getByText('Incluir cronograma actualizado')).toBeInTheDocument();
    fireEvent.click(within(taskDock).getByRole('button', { name: 'Marcar como hecha' }));
    expect(screen.getByRole('button', { name: /Enviar propuesta final/ })).toHaveAttribute(
      'data-done',
      'true',
    );

    // Clicking the undated task opens task dock showing "Sin hora"
    fireEvent.click(undatedTaskChip);
    const undatedDock = await screen.findByTestId('calendar-event-dock');
    expect(within(undatedDock).getByText('Tarea sin horario')).toBeInTheDocument();
    expect(within(undatedDock).getByText('Sin hora')).toBeInTheDocument();

    // Switching to Agenda view displays both all-day events and undated-time tasks
    fireEvent.click(screen.getByRole('radio', { name: 'Agenda' }));
    const agenda = await screen.findByTestId('calendar-agenda-view');
    expect(within(agenda).getByText('Conferencia anual')).toBeInTheDocument();
    expect(within(agenda).getByText('Guardia de soporte')).toBeInTheDocument();
    expect(within(agenda).getByText('Tarea sin horario')).toBeInTheDocument();
    expect(within(agenda).getAllByText('Todo el día').length).toBeGreaterThanOrEqual(2);
    expect(within(agenda).getByText('Sin hora')).toBeInTheDocument();
  });

  it('supports workspace keyboard shortcuts (T, D, W, A, C, [, ]) while ignoring inputs and restores focus on Escape', async () => {
    await renderCalendarWorkspace();

    const surface = screen.getByTestId('calendar-surface');
    expect(surface).toHaveAttribute('data-view', 'week');

    // D -> Day view
    fireEvent.keyDown(window, { key: 'd' });
    expect(surface).toHaveAttribute('data-view', 'day');
    await waitFor(() => {
      expect(
        screen.queryByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-09`),
      ).not.toBeInTheDocument();
    });

    // ] -> Next day (Dec 10)
    fireEvent.keyDown(window, { key: ']' });
    expect(await screen.findByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-09`)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId(`calendar-slot-${FIXED_TODAY_ISO}-09`)).not.toBeInTheDocument();
    });

    // [ -> Previous day (Dec 9)
    fireEvent.keyDown(window, { key: '[' });
    expect(await screen.findByTestId(`calendar-slot-${FIXED_TODAY_ISO}-09`)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-09`),
      ).not.toBeInTheDocument();
    });

    // Step forward twice then press T -> back to Today
    fireEvent.keyDown(window, { key: ']' });
    fireEvent.keyDown(window, { key: ']' });
    await waitFor(() => {
      expect(screen.queryByTestId(`calendar-slot-${FIXED_TODAY_ISO}-09`)).not.toBeInTheDocument();
    });
    fireEvent.keyDown(window, { key: 't' });
    expect(await screen.findByTestId(`calendar-slot-${FIXED_TODAY_ISO}-09`)).toBeInTheDocument();

    // A -> Agenda view, W -> Week view
    fireEvent.keyDown(window, { key: 'a' });
    expect(surface).toHaveAttribute('data-view', 'agenda');
    expect(await screen.findByTestId('calendar-agenda-view')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'w' });
    expect(surface).toHaveAttribute('data-view', 'week');
    await waitFor(() => {
      expect(screen.queryByTestId('calendar-agenda-view')).not.toBeInTheDocument();
    });

    // Focus a button, then press C -> opens Create dock; typing 'a'/'d' inside Title input does NOT change view!
    const newBtn = screen.getByRole('button', { name: 'Nuevo evento' });
    newBtn.focus();
    fireEvent.keyDown(window, { key: 'c' });

    const dock = await screen.findByTestId('calendar-event-dock');
    const titleInput = within(dock).getByLabelText('Título');
    await waitFor(() => {
      expect(document.activeElement).toBe(titleInput);
    });

    // Pressing 'a' inside input must NOT switch to Agenda
    fireEvent.keyDown(titleInput, { key: 'a' });
    expect(surface).toHaveAttribute('data-view', 'week');

    // Pressing Escape closes the dock and restores focus to the trigger button
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('calendar-route')).not.toHaveAttribute('data-dock-open');
    await waitFor(() => {
      expect(document.activeElement).toBe(newBtn);
    });
  });

  it('deep-links ?event=<id> by jumping to the event day, opening edit dock, clearing query, and staying closed on close', async () => {
    writeStoredWorkspaceEvents('local', [
      {
        id: 'evt-deep-42',
        title: 'Revisión trimestral remota',
        dateIso: '2026-12-22',
        startHour: 15,
        startMinute: 0,
        durationMinutes: 60,
        location: 'En línea',
        colorTone: 'accent',
        createdAt: '2026-12-09T09:00:00.000Z',
        updatedAt: '2026-12-09T09:00:00.000Z',
      },
    ]);

    await renderCalendarWorkspace({ initialUrl: '/calendar?event=evt-deep-42' });

    // Anchor jumped to the week of Dec 22 and edit dock opened automatically
    await waitFor(() => {
      expect(screen.getByTestId('calendar-route')).toHaveAttribute('data-dock-open', 'true');
    });
    expect(await screen.findByTestId('calendar-slot-2026-12-22-15')).toBeInTheDocument();
    const dock = await screen.findByTestId('calendar-event-dock');
    expect(within(dock).getByRole('heading', { name: 'Editar evento' })).toBeInTheDocument();
    expect(within(dock).getByLabelText('Título')).toHaveValue('Revisión trimestral remota');

    // Query parameter was cleared cleanly
    expect(screen.getByTestId('router-search')).toHaveTextContent('');

    // Closing the dock keeps it closed (does not re-open)
    fireEvent.click(within(dock).getByRole('button', { name: 'Cerrar' }));
    expect(screen.getByTestId('calendar-route')).not.toHaveAttribute('data-dock-open');
  });

  it('defaults to Day view on mobile widths and renders the dock inside BottomSheet on narrow viewports', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 390,
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('max-width: 59.99rem'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    await renderCalendarWorkspace();

    // Mobile defaults to Day view
    expect(screen.getByTestId('calendar-surface')).toHaveAttribute('data-view', 'day');
    expect(screen.getByTestId(`calendar-slot-${FIXED_TODAY_ISO}-10`)).toBeInTheDocument();
    expect(screen.queryByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-10`)).not.toBeInTheDocument();

    // Opening event creation uses BottomSheet (role="dialog")
    fireEvent.click(screen.getByTestId(`calendar-slot-${FIXED_TODAY_ISO}-10`));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Crear evento' })).toBeInTheDocument();
  });

  it('shows an informative error toast when Google Calendar sync fails instead of failing silently', async () => {
    await renderCalendarWorkspace({
      authenticated: true,
      fetchOverride: async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/api/auth/get-session')) {
          return jsonResponse({
            session: {
              id: 'sess-cal-1',
              userId: SAMPLE_USER.id,
              expiresAt: '2026-12-20T00:00:00.000Z',
            },
            user: SAMPLE_USER,
          });
        }
        if (url.includes('/v1/calendar/connections') && method === 'GET') {
          return jsonResponse({
            connections: [
              {
                id: 'conn-g-1',
                userId: SAMPLE_USER.id,
                providerId: 'google',
                externalAccountEmail: 'clara@example.com',
                externalCalendarId: 'primary',
                calendarName: 'Principal',
                status: 'active',
                lastSyncedAt: '2026-12-09T10:00:00.000Z',
                watchExpiresAt: null,
                createdAt: '2026-12-01T10:00:00.000Z',
                updatedAt: '2026-12-09T10:00:00.000Z',
              },
            ],
            googleConfigured: true,
          });
        }
        if (url.includes('/v1/calendar/connections/conn-g-1/sync') && method === 'POST') {
          return jsonResponse({ error: 'Upstream unavailable' }, 503);
        }
        if (url.includes('/v1/calendar/events')) {
          return jsonResponse({ events: [], nextCursor: null, hasMore: false });
        }
        if (url.includes('/v1/tasks')) {
          return jsonResponse({ tasks: [], nextCursor: null, hasMore: false });
        }
        return jsonResponse({ ok: true });
      },
    });

    const syncButton = await screen.findByTestId('calendar-google-sync-btn');
    fireEvent.click(syncButton);

    expect(await screen.findByText('No se pudo sincronizar Google Calendar')).toBeInTheDocument();
  });

  it('refreshes useWorkspaceEvents on multi-entity SYNC_HINT (entityType: undefined) and avoids redundant localStorage reads on mutations', async () => {
    const serverEvents: CalendarEvent[] = [];
    let listCalls = 0;

    const apiClient = createCedarApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/api/auth/get-session')) {
          return jsonResponse({
            session: {
              id: 'sess-cal-1',
              userId: SAMPLE_USER.id,
              expiresAt: '2026-12-20T00:00:00.000Z',
            },
            user: SAMPLE_USER,
          });
        }
        if (url.includes('/v1/calendar/events') && method === 'GET') {
          listCalls += 1;
          return jsonResponse({ events: serverEvents, nextCursor: null, hasMore: false });
        }
        if (url.includes('/v1/calendar/events') && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          return jsonResponse(
            {
              id: String(body.id ?? 'srv-created-1'),
              userId: SAMPLE_USER.id,
              title: String(body.title ?? ''),
              description: (body.description as string | null) ?? null,
              startAt: String(body.startAt),
              endAt: String(body.endAt),
              allDay: Boolean(body.allDay),
              timezone: String(body.timezone ?? 'UTC'),
              location: (body.location as string | null) ?? null,
              status: 'confirmed',
              syncStatus: 'local_only',
              providerId: null,
              externalCalendarId: null,
              externalEventId: null,
              externalEtag: null,
              recurrenceRule: null,
              sourceNoteId: null,
              sourceQuote: null,
              reminderMinutesBefore: null,
              version: 1,
              syncSeq: 1,
              createdAt: '2026-12-09T10:00:00.000Z',
              updatedAt: '2026-12-09T10:00:00.000Z',
              deletedAt: null,
            },
            201,
          );
        }
        return jsonResponse({ ok: true });
      },
    });
    const syncEngine = createWebSyncEngine(apiClient, new InMemorySyncStorage());

    let latestHook: ReturnType<typeof useWorkspaceEvents> | null = null;
    function HookProbe(): ReactNode {
      const auth = useOptionalAuth();
      const uid = auth?.user?.id ?? 'local';
      const hook = useWorkspaceEvents(uid);
      latestHook = hook;
      return <span data-testid="probe-titles">{hook.events.map((e) => e.title).join('|')}</span>;
    }

    render(
      <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
        <AuthProvider syncWebSocket={false}>
          <HookProbe />
        </AuthProvider>
      </ClientsProvider>,
    );

    await waitFor(() => {
      expect(listCalls).toBeGreaterThanOrEqual(1);
    });

    // Multi-entity SYNC_HINT with entityType === undefined triggers remote refresh
    serverEvents.push({
      id: 'srv-batch-1',
      userId: SAMPLE_USER.id,
      title: 'Evento por lote',
      description: null,
      startAt: new Date(2026, 11, 9, 12, 0, 0).toISOString(),
      endAt: new Date(2026, 11, 9, 13, 0, 0).toISOString(),
      allDay: false,
      timezone: 'UTC',
      location: null,
      status: 'confirmed',
      syncStatus: 'local_only',
      providerId: null,
      externalCalendarId: null,
      externalEventId: null,
      externalEtag: null,
      recurrenceRule: null,
      sourceNoteId: null,
      sourceQuote: null,
      reminderMinutesBefore: null,
      version: 1,
      syncSeq: 2,
      createdAt: '2026-12-09T10:00:00.000Z',
      updatedAt: '2026-12-09T10:00:00.000Z',
      deletedAt: null,
    });

    act(() => {
      window.dispatchEvent(
        new CustomEvent(LIVE_HINT_EVENT_NAME, {
          detail: { type: 'SYNC_HINT', seq: 40 },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('probe-titles')).toHaveTextContent('Evento por lote');
    });

    // Spy on localStorage.getItem across add -> update -> delete -> reinsert: cache ref prevents re-reads
    const getItemSpy = vi.spyOn(window.localStorage, 'getItem');
    let created: WorkspaceCalendarEvent | null = null;
    act(() => {
      created =
        latestHook?.addEvent({
          title: 'Sin lecturas redundantes',
          dateIso: FIXED_TODAY_ISO,
          startHour: 15,
        }) ?? null;
    });
    expect(created).not.toBeNull();
    act(() => {
      if (created) {
        latestHook?.updateEvent(created.id, { title: 'Editado en cache' });
        latestHook?.deleteEvent(created.id);
        latestHook?.reinsertEvent(created);
      }
    });
    expect(getItemSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('probe-titles')).toHaveTextContent('Sin lecturas redundantes');
  });

  it('persists events per user in localStorage under React StrictMode with zero duplicate entries', async () => {
    const firstRender = await renderCalendarWorkspace({ strictMode: true });

    // Create event via circular + button inside StrictMode
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo evento' }));
    const dock = await screen.findByTestId('calendar-event-dock');
    fireEvent.change(within(dock).getByLabelText('Título'), {
      target: { value: 'Sesión de enfoque profundo' },
    });
    fireEvent.click(within(dock).getByRole('button', { name: 'Crear' }));

    const storedEvents = readStoredWorkspaceEvents('local');
    expect(storedEvents).toHaveLength(1);
    expect(storedEvents[0]?.title).toBe('Sesión de enfoque profundo');
    expect(storedEvents[0]?.dateIso).toBe(FIXED_TODAY_ISO);

    const raw = window.localStorage.getItem('cedar-workspace-events-v1:local');
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw ?? '[]')).toHaveLength(1);

    // Unmount and remount in StrictMode to confirm clean hydration and zero duplication
    firstRender.unmount();
    await renderCalendarWorkspace({ strictMode: true });

    expect(screen.getAllByRole('button', { name: /Sesión de enfoque profundo/ })).toHaveLength(1);
  });

  it('resolves localized task due labels and deduplicates/sanitizes malformed storage snapshots', () => {
    expect(toLocalDateIso(FIXED_NOW)).toBe(FIXED_TODAY_ISO);
    expect(resolveTaskDueDateIso('Hoy', FIXED_NOW)).toBe('2026-12-09');
    expect(resolveTaskDueDateIso('Mañana', FIXED_NOW)).toBe('2026-12-10');
    expect(resolveTaskDueDateIso('Today', FIXED_NOW)).toBe('2026-12-09');
    expect(resolveTaskDueDateIso('Tomorrow', FIXED_NOW)).toBe('2026-12-10');
    expect(resolveTaskDueDateIso('2026-12-18', FIXED_NOW)).toBe('2026-12-18');
    expect(resolveTaskDueDateIso('15 dic', FIXED_NOW)).toBe('2026-12-15');
    expect(resolveTaskDueDateIso('Dec 15', FIXED_NOW)).toBe('2026-12-15');

    // Inject duplicate IDs and invalid calendar date into storage to verify sanitizer
    window.localStorage.setItem(
      'cedar-workspace-events-v1:user-test',
      JSON.stringify([
        {
          id: 'dup-1',
          title: 'Reunión válida',
          dateIso: '2026-12-09',
          startHour: 10,
          startMinute: 15,
          durationMinutes: 45,
        },
        {
          id: 'dup-1',
          title: 'Duplicado ignorado',
          dateIso: '2026-12-09',
          startHour: 10,
          startMinute: 15,
          durationMinutes: 45,
        },
        {
          id: 'bad-date',
          title: 'Fecha imposible',
          dateIso: '2026-02-31',
          startHour: 9,
          startMinute: 0,
          durationMinutes: 60,
        },
      ]),
    );

    const sanitized = readStoredWorkspaceEvents('user-test');
    expect(sanitized).toHaveLength(1);
    expect(sanitized[0]?.title).toBe('Reunión válida');
  });

  it('shows collapsible Overdue tasks strip in Agenda & Day views, reschedules tasks inline, and opens tasks in /tasks', async () => {
    const overdueTasks: WorkspaceTaskItem[] = [
      {
        id: 'task-overdue-1',
        noteId: null,
        title: 'Renovar certificado SSL',
        description: 'Verificar dominio principal',
        status: 'pending',
        dueLabel: 'Ayer',
        dueTime: '09:30',
        archived: false,
        subtasks: [],
        createdAt: '2026-12-07T08:00:00.000Z',
        updatedAt: '2026-12-07T08:00:00.000Z',
      },
      {
        id: 'task-overdue-done',
        noteId: null,
        title: 'Tarea vencida completada',
        status: 'done',
        dueLabel: 'Ayer',
        dueTime: null,
        archived: false,
        subtasks: [],
        createdAt: '2026-12-07T08:00:00.000Z',
        updatedAt: '2026-12-07T08:00:00.000Z',
      },
    ];
    writeStoredWorkspaceTasks('local', overdueTasks);

    await renderCalendarWorkspace({ initialUrl: '/calendar', props: { initialView: 'agenda' } });

    // Only incomplete overdue tasks appear in Vencidas (1)
    const overdueStrip = await screen.findByTestId('calendar-overdue-strip');
    const toggleBtn = within(overdueStrip).getByRole('button', { name: 'Vencidas (1)' });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    expect(within(overdueStrip).getByText('Renovar certificado SSL')).toBeInTheDocument();
    expect(within(overdueStrip).queryByText('Tarea vencida completada')).not.toBeInTheDocument();

    // Collapse and re-expand the overdue strip
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');

    // Also visible in Day view
    fireEvent.click(screen.getByRole('radio', { name: 'Día' }));
    const dayOverdueStrip = await screen.findByTestId('calendar-overdue-strip');
    const overdueTaskBtn = within(dayOverdueStrip).getByRole('button', {
      name: /Renovar certificado SSL/,
    });

    // Click overdue task -> opens CalendarEventDock in task mode
    fireEvent.click(overdueTaskBtn);
    const taskDock = await screen.findByTestId('calendar-event-dock');
    expect(within(taskDock).getByText('Renovar certificado SSL')).toBeInTheDocument();

    // Reschedule task time inline via TimePickerPopover
    const timeTrigger = within(taskDock).getByRole('button', { name: 'Hora: 09:30' });
    fireEvent.click(timeTrigger);
    const hourSpin = await screen.findByRole('spinbutton', { name: 'Hora' });
    fireEvent.keyDown(hourSpin, { key: 'ArrowUp' }); // 09:30 -> 10:30
    fireEvent.keyDown(hourSpin, { key: 'Enter' });

    await waitFor(() => {
      const updated = readStoredWorkspaceTasks('local').find((t) => t.id === 'task-overdue-1');
      expect(updated?.dueTime).toBe('10:30');
    });

    // Reschedule task date inline via DatePickerPopover
    const dateTrigger = within(taskDock).getByRole('button', { name: /Fecha: Ayer/ });
    fireEvent.click(dateTrigger);
    const daysGrid = await screen.findByTestId('calendar-days-grid');
    const targetDayButton = daysGrid.querySelector<HTMLButtonElement>(
      'button[data-date="2026-12-10"]',
    );
    expect(targetDayButton).not.toBeNull();
    if (targetDayButton) {
      fireEvent.click(targetDayButton);
    }

    await waitFor(() => {
      const updated = readStoredWorkspaceTasks('local').find((t) => t.id === 'task-overdue-1');
      expect(updated?.dueLabel).not.toBe('Ayer');
      expect(screen.queryByTestId('calendar-overdue-strip')).not.toBeInTheDocument();
    });

    // "Abrir tarea" navigates cleanly to /tasks?task=task-overdue-1
    fireEvent.click(within(taskDock).getByRole('button', { name: 'Abrir tarea' }));
    expect(screen.getByTestId('router-route')).toHaveTextContent('/tasks');
    expect(screen.getByTestId('router-search')).toHaveTextContent('?task=task-overdue-1');
  });

  it('emits success toast on manual Google sync, bounds hydration to ±180d, and offers Connect Google CTA when unconnected', async () => {
    let capturedEventsUrl = '';
    const firstRender = await renderCalendarWorkspace({
      authenticated: true,
      initialUrl: '/calendar',
      fetchOverride: async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/api/auth/get-session')) {
          return jsonResponse({
            session: {
              id: 'sess-cal-sync',
              userId: SAMPLE_USER.id,
              expiresAt: '2026-12-20T00:00:00.000Z',
            },
            user: SAMPLE_USER,
          });
        }
        if (url.includes('/v1/calendar/connections') && method === 'GET') {
          return jsonResponse({
            connections: [
              {
                id: 'conn-g-ok',
                userId: SAMPLE_USER.id,
                providerId: 'google',
                externalAccountEmail: 'clara@example.com',
                externalCalendarId: 'primary',
                calendarName: 'Principal',
                status: 'active',
                lastSyncedAt: '2026-12-09T10:00:00.000Z',
                watchExpiresAt: null,
                createdAt: '2026-12-01T10:00:00.000Z',
                updatedAt: '2026-12-09T10:00:00.000Z',
              },
            ],
            googleConfigured: true,
          });
        }
        if (url.includes('/v1/calendar/connections/conn-g-ok/sync') && method === 'POST') {
          return jsonResponse({
            connectionId: 'conn-g-ok',
            syncedEvents: 2,
            deletedEvents: 0,
            lastSyncedAt: '2026-12-09T10:35:00.000Z',
            status: 'active',
          });
        }
        if (url.includes('/v1/calendar/events') && method === 'GET') {
          capturedEventsUrl = url;
          return jsonResponse({ events: [], nextCursor: null, hasMore: false });
        }
        if (url.includes('/v1/tasks')) {
          return jsonResponse({ tasks: [], nextCursor: null, hasMore: false });
        }
        return jsonResponse({ ok: true });
      },
    });

    const syncButton = await screen.findByTestId('calendar-google-sync-btn');
    expect(screen.queryByTestId('calendar-google-connect-btn')).not.toBeInTheDocument();

    // Verify bounded ±180-day ISO window query params on hydration
    const parsedUrl = new URL(capturedEventsUrl);
    const fromParam = parsedUrl.searchParams.get('from');
    const toParam = parsedUrl.searchParams.get('to');
    expect(fromParam).toBeTruthy();
    expect(toParam).toBeTruthy();
    const spanDays =
      (Date.parse(toParam ?? '') - Date.parse(fromParam ?? '')) / (24 * 60 * 60 * 1000);
    expect(spanDays).toBeGreaterThanOrEqual(359);
    expect(spanDays).toBeLessThanOrEqual(361);

    fireEvent.click(syncButton);
    expect(await screen.findByText('Calendario sincronizado')).toBeInTheDocument();

    firstRender.unmount();

    // Authenticated without any Google connection shows quiet Connect Google CTA -> /settings?tab=preferences
    await renderCalendarWorkspace({
      authenticated: true,
      initialUrl: '/calendar',
      fetchOverride: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/auth/get-session')) {
          return jsonResponse({
            session: {
              id: 'sess-cal-connect',
              userId: SAMPLE_USER.id,
              expiresAt: '2026-12-20T00:00:00.000Z',
            },
            user: SAMPLE_USER,
          });
        }
        if (url.includes('/v1/calendar/connections')) {
          return jsonResponse({ connections: [], googleConfigured: true });
        }
        if (url.includes('/v1/calendar/events')) {
          return jsonResponse({ events: [], nextCursor: null, hasMore: false });
        }
        if (url.includes('/v1/tasks')) {
          return jsonResponse({ tasks: [], nextCursor: null, hasMore: false });
        }
        return jsonResponse({ ok: true });
      },
    });

    const connectBtn = await screen.findByTestId('calendar-google-connect-btn');
    expect(connectBtn).toHaveTextContent('Conectar Google');
    fireEvent.click(connectBtn);
    expect(screen.getByTestId('router-route')).toHaveTextContent('/settings');
    expect(screen.getByTestId('router-search')).toHaveTextContent('?tab=preferences');
  });

  it('honors /calendar?new=1 deep link and skips title auto-focus on coarse touch pointers', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('pointer: coarse'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    await renderCalendarWorkspace({ initialUrl: '/calendar?new=1' });

    const dock = await screen.findByTestId('calendar-event-dock');
    expect(within(dock).getByRole('heading', { name: 'Crear evento' })).toBeInTheDocument();
    expect(screen.getByTestId('router-search')).toHaveTextContent('');

    // Wait a couple animation frames to ensure coarse-pointer guard prevented auto-focusing Title
    await new Promise((resolve) => window.setTimeout(resolve, 40));
    expect(document.activeElement).not.toBe(within(dock).getByLabelText('Título'));
  });

  describe('15-minute drag-to-reschedule and bottom-edge drag-to-resize', () => {
    function dispatchPointer(
      target: Element | Node | Document | Window,
      type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
      init: {
        readonly button?: number;
        readonly clientX?: number;
        readonly clientY?: number;
        readonly pointerId?: number;
        readonly pointerType?: 'mouse' | 'pen' | 'touch';
      } = {},
    ): void {
      const eventInit: MouseEventInit = {
        bubbles: true,
        cancelable: true,
        button: init.button ?? 0,
        clientX: init.clientX ?? 0,
        clientY: init.clientY ?? 0,
      };
      const event = new MouseEvent(type, eventInit);
      Object.defineProperty(event, 'pointerId', {
        configurable: true,
        value: init.pointerId ?? 1,
      });
      Object.defineProperty(event, 'pointerType', {
        configurable: true,
        value: init.pointerType ?? 'mouse',
      });
      fireEvent(target, event);
    }

    function mockWeekGridGeometry(container: HTMLElement): void {
      const gutterCell = container.querySelector<HTMLElement>('.cedar-cal-gutter__cell');
      if (gutterCell) {
        vi.spyOn(gutterCell, 'getBoundingClientRect').mockReturnValue({
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          bottom: 56,
          right: 56,
          width: 56,
          height: 56,
          toJSON: () => ({}),
        } as DOMRect);
      }
      const columnsEl = container.querySelector<HTMLElement>('.cedar-cal-columns');
      if (columnsEl) {
        vi.spyOn(columnsEl, 'getBoundingClientRect').mockReturnValue({
          x: 56,
          y: 0,
          top: 0,
          left: 56,
          bottom: 1344,
          right: 756,
          width: 700,
          height: 1344,
          toJSON: () => ({}),
        } as DOMRect);
      }
    }

    it('opens Edit Dock on clicks under the 6px movement threshold without mutating the event', async () => {
      writeStoredWorkspaceEvents('local', [
        {
          id: 'evt-click-guard',
          title: 'Revisión rápida',
          dateIso: FIXED_TODAY_ISO,
          startHour: 10,
          startMinute: 0,
          durationMinutes: 60,
          colorTone: 'accent',
          createdAt: '2026-12-09T08:00:00.000Z',
          updatedAt: '2026-12-09T08:00:00.000Z',
        },
      ]);

      const { container } = await renderCalendarWorkspace();
      mockWeekGridGeometry(container);

      const eventBtn = screen.getByRole('button', { name: /Revisión rápida/ });

      // Move 5px total (hypot(3, 4) = 5 <= 6px threshold): must NOT enter drag state
      dispatchPointer(eventBtn, 'pointerdown', {
        button: 0,
        pointerType: 'mouse',
        clientX: 300,
        clientY: 500,
      });
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        clientX: 303,
        clientY: 504,
      });

      expect(screen.queryByTestId('calendar-drag-preview')).not.toBeInTheDocument();
      expect(eventBtn).not.toHaveAttribute('data-dragging');

      dispatchPointer(window, 'pointerup', {
        pointerType: 'mouse',
        clientX: 303,
        clientY: 504,
      });
      fireEvent.click(eventBtn);

      // Falls through cleanly to Edit Dock without modifying stored event
      const dock = await screen.findByTestId('calendar-event-dock');
      expect(within(dock).getByRole('heading', { name: 'Editar evento' })).toBeInTheDocument();
      expect(within(dock).getByLabelText('Título')).toHaveValue('Revisión rápida');

      const stored = readStoredWorkspaceEvents('local')[0];
      expect(stored?.dateIso).toBe(FIXED_TODAY_ISO);
      expect(stored?.startHour).toBe(10);
      expect(stored?.startMinute).toBe(0);
      expect(stored?.durationMinutes).toBe(60);
      expect(stored?.updatedAt).toBe('2026-12-09T08:00:00.000Z');
    });

    it('snaps vertical and horizontal Week drag to 15-min increments across columns, syncs open Edit Dock, announces status, and restores via Undo', async () => {
      writeStoredWorkspaceEvents('local', [
        {
          id: 'evt-drag-move',
          title: 'Diseño de producto',
          dateIso: FIXED_TODAY_ISO, // Wed Dec 9 (column index 2 -> left 256..356)
          startHour: 10,
          startMinute: 0,
          durationMinutes: 60,
          colorTone: 'accent',
          createdAt: '2026-12-09T08:00:00.000Z',
          updatedAt: '2026-12-09T08:00:00.000Z',
        },
      ]);

      const { container } = await renderCalendarWorkspace();
      mockWeekGridGeometry(container);

      const eventBtn = screen.getByRole('button', { name: /Diseño de producto/ });

      // Open Edit Dock first so we verify live schedule sync when the open event is dragged
      fireEvent.click(eventBtn);
      const editDock = await screen.findByTestId('calendar-event-dock');
      expect(within(editDock).getByRole('button', { name: 'Hora: 10:00' })).toBeInTheDocument();

      // Drag from Wed 10:00 down +70px (+5 quarter steps = +75m -> 11:15) and right to Thu column (clientX = 400)
      dispatchPointer(eventBtn, 'pointerdown', {
        button: 0,
        pointerType: 'mouse',
        clientX: 300,
        clientY: 500,
      });
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        clientX: 400,
        clientY: 570,
      });

      const preview = await screen.findByTestId('calendar-drag-preview');
      expect(eventBtn).toHaveAttribute('data-dragging', 'true');
      expect(preview.closest('.cedar-cal-day-col')).toHaveAttribute(
        'data-date',
        FIXED_TOMORROW_ISO,
      );
      expect(screen.getByTestId('calendar-drag-badge')).toHaveTextContent('11:15 – 12:15');

      // Moving to the end of the day formats 24:00 cleanly
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        clientX: 400,
        clientY: 500 + 13 * 56,
      });
      await waitFor(() => {
        expect(screen.getByTestId('calendar-drag-badge')).toHaveTextContent('23:00 – 24:00');
      });

      // Move back to Thu 11:15 – 12:15 and commit drop
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        clientX: 400,
        clientY: 570,
      });
      dispatchPointer(window, 'pointerup', {
        pointerType: 'mouse',
        clientX: 400,
        clientY: 570,
      });

      // Trailing click right after drag is suppressed
      fireEvent.click(eventBtn);

      expect(screen.queryByTestId('calendar-drag-preview')).not.toBeInTheDocument();
      const updated = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-drag-move');
      expect(updated?.dateIso).toBe(FIXED_TOMORROW_ISO);
      expect(updated?.startHour).toBe(11);
      expect(updated?.startMinute).toBe(15);
      expect(updated?.durationMinutes).toBe(60);

      // Open Edit Dock immediately reflects the dragged date and time
      const syncedDock = screen.getByTestId('calendar-event-dock');
      expect(within(syncedDock).getByRole('button', { name: /Fecha: Mañana/ })).toHaveAttribute(
        'data-date',
        FIXED_TOMORROW_ISO,
      );
      expect(within(syncedDock).getByRole('button', { name: 'Hora: 11:15' })).toBeInTheDocument();

      // Screen-reader status region announces committed reschedule
      const liveRegion = screen.getByTestId('calendar-drag-live-region');
      expect(liveRegion).toHaveAttribute('aria-live', 'polite');
      expect(liveRegion).toHaveTextContent(/11:15 – 12:15/);

      // Undo toast restores exact original day and time
      expect(screen.getByText('Evento reprogramado')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }));

      const restored = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-drag-move');
      expect(restored?.dateIso).toBe(FIXED_TODAY_ISO);
      expect(restored?.startHour).toBe(10);
      expect(restored?.startMinute).toBe(0);
      expect(restored?.durationMinutes).toBe(60);
    });

    it('resizes via bottom-edge handle in 15-min steps, enforces min 15m and max <= 1365m all-day guard, and supports Undo', async () => {
      writeStoredWorkspaceEvents('local', [
        {
          id: 'evt-resize-midday',
          title: 'Standup de equipo',
          dateIso: FIXED_TODAY_ISO,
          startHour: 10,
          startMinute: 0,
          durationMinutes: 60,
          colorTone: 'success',
          createdAt: '2026-12-09T08:00:00.000Z',
          updatedAt: '2026-12-09T08:00:00.000Z',
        },
        {
          id: 'evt-resize-midnight',
          title: 'Ventana de mantenimiento',
          dateIso: FIXED_TOMORROW_ISO,
          startHour: 0,
          startMinute: 0,
          durationMinutes: 60,
          colorTone: 'warning',
          createdAt: '2026-12-09T08:05:00.000Z',
          updatedAt: '2026-12-09T08:05:00.000Z',
        },
      ]);

      const { container } = await renderCalendarWorkspace();
      mockWeekGridGeometry(container);

      // 1. Drag bottom handle far UP -> clamps to minimum 15 minutes with compact 1/4-hour layout
      const middayBtn = screen.getByRole('button', { name: /Standup de equipo/ });
      const middayHandle = middayBtn.querySelector<HTMLElement>('[data-resize-handle="true"]');
      expect(middayHandle).not.toBeNull();

      if (middayHandle) {
        dispatchPointer(middayHandle, 'pointerdown', {
          button: 0,
          pointerType: 'mouse',
          clientX: 300,
          clientY: 616,
        });
        dispatchPointer(window, 'pointermove', {
          pointerType: 'mouse',
          clientX: 300,
          clientY: 400,
        });
        expect(await screen.findByTestId('calendar-drag-badge')).toHaveTextContent('10:00 – 10:15');

        dispatchPointer(window, 'pointerup', {
          pointerType: 'mouse',
          clientX: 300,
          clientY: 400,
        });
      }

      const shrunk = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-resize-midday');
      expect(shrunk?.durationMinutes).toBe(15);
      expect(shrunk?.allDay).toBeFalsy();

      const updatedMiddayBtn = screen.getByRole('button', { name: /Standup de equipo/ });
      expect(updatedMiddayBtn).toHaveAttribute('data-short', 'true');
      expect(updatedMiddayBtn.style.blockSize).toBe(
        'calc(0.25 * var(--cedar-cal-hour-height) - 2px)',
      );

      // Undo toast restores 60-minute duration
      expect(screen.getByText('Duración actualizada')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }));
      expect(
        readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-resize-midday')
          ?.durationMinutes,
      ).toBe(60);

      // 2. Drag bottom handle of 00:00 event far DOWN -> clamps strictly to <= 1365m (never all-day!)
      const midnightBtn = screen.getByRole('button', { name: /Ventana de mantenimiento/ });
      const midnightHandle = midnightBtn.querySelector<HTMLElement>('[data-resize-handle="true"]');
      expect(midnightHandle).not.toBeNull();

      if (midnightHandle) {
        dispatchPointer(midnightHandle, 'pointerdown', {
          button: 0,
          pointerType: 'mouse',
          clientX: 400,
          clientY: 56,
        });
        dispatchPointer(window, 'pointermove', {
          pointerType: 'mouse',
          clientX: 400,
          clientY: 2056,
        });
        expect(await screen.findByTestId('calendar-drag-badge')).toHaveTextContent('00:00 – 22:45');

        dispatchPointer(window, 'pointerup', {
          pointerType: 'mouse',
          clientX: 400,
          clientY: 2056,
        });
      }

      const stretched = readStoredWorkspaceEvents('local').find(
        (e) => e.id === 'evt-resize-midnight',
      );
      expect(stretched?.durationMinutes).toBe(1365);
      expect(stretched?.allDay).toBeFalsy();
      expect(screen.queryByTestId('calendar-allday-strip')).not.toBeInTheDocument();
    });

    it('cancels an active drag on Escape without mutating the event or closing an open dock', async () => {
      writeStoredWorkspaceEvents('local', [
        {
          id: 'evt-escape-cancel',
          title: 'Sesión protegida',
          dateIso: FIXED_TODAY_ISO,
          startHour: 10,
          startMinute: 0,
          durationMinutes: 60,
          colorTone: 'accent',
          createdAt: '2026-12-09T08:00:00.000Z',
          updatedAt: '2026-12-09T08:00:00.000Z',
        },
      ]);

      const { container } = await renderCalendarWorkspace();
      mockWeekGridGeometry(container);

      const eventBtn = screen.getByRole('button', { name: /Sesión protegida/ });
      fireEvent.click(eventBtn);
      await screen.findByTestId('calendar-event-dock');
      expect(screen.getByTestId('calendar-route')).toHaveAttribute('data-dock-open', 'true');

      dispatchPointer(eventBtn, 'pointerdown', {
        button: 0,
        pointerType: 'mouse',
        clientX: 300,
        clientY: 500,
      });
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        clientX: 300,
        clientY: 556,
      });
      expect(await screen.findByTestId('calendar-drag-badge')).toHaveTextContent('11:00 – 12:00');

      // Escape cancels drag cleanly and preserves the open Edit Dock
      fireEvent.keyDown(window, { key: 'Escape' });

      expect(screen.queryByTestId('calendar-drag-preview')).not.toBeInTheDocument();
      expect(eventBtn).not.toHaveAttribute('data-dragging');
      expect(screen.getByTestId('calendar-route')).toHaveAttribute('data-dock-open', 'true');
      expect(screen.queryByText('Evento reprogramado')).not.toBeInTheDocument();

      const stored = readStoredWorkspaceEvents('local')[0];
      expect(stored?.dateIso).toBe(FIXED_TODAY_ISO);
      expect(stored?.startHour).toBe(10);
      expect(stored?.startMinute).toBe(0);
      expect(stored?.durationMinutes).toBe(60);
    });

    it('ignores touch pointer gestures so mobile touch scrolling stays native', async () => {
      writeStoredWorkspaceEvents('local', [
        {
          id: 'evt-touch-guard',
          title: 'Evento táctil',
          dateIso: FIXED_TODAY_ISO,
          startHour: 10,
          startMinute: 0,
          durationMinutes: 60,
          colorTone: 'accent',
          createdAt: '2026-12-09T08:00:00.000Z',
          updatedAt: '2026-12-09T08:00:00.000Z',
        },
      ]);

      const { container } = await renderCalendarWorkspace();
      mockWeekGridGeometry(container);

      const eventBtn = screen.getByRole('button', { name: /Evento táctil/ });

      dispatchPointer(eventBtn, 'pointerdown', {
        button: 0,
        pointerType: 'touch',
        clientX: 300,
        clientY: 500,
      });
      dispatchPointer(window, 'pointermove', {
        pointerType: 'touch',
        clientX: 300,
        clientY: 612,
      });

      expect(screen.queryByTestId('calendar-drag-preview')).not.toBeInTheDocument();
      expect(eventBtn).not.toHaveAttribute('data-dragging');

      dispatchPointer(window, 'pointerup', {
        pointerType: 'touch',
        clientX: 300,
        clientY: 612,
      });

      const stored = readStoredWorkspaceEvents('local')[0];
      expect(stored?.dateIso).toBe(FIXED_TODAY_ISO);
      expect(stored?.startHour).toBe(10);
      expect(stored?.startMinute).toBe(0);
      expect(stored?.durationMinutes).toBe(60);
    });

    it('caches columnsRect at pointerdown (refreshing on resize) and coalesces pointermove bursts via rAF', async () => {
      writeStoredWorkspaceEvents('local', [
        {
          id: 'evt-drag-perf',
          title: 'Sprint planning',
          dateIso: FIXED_TODAY_ISO,
          startHour: 10,
          startMinute: 0,
          durationMinutes: 60,
          colorTone: 'accent',
          createdAt: '2026-12-09T08:00:00.000Z',
          updatedAt: '2026-12-09T08:00:00.000Z',
        },
      ]);

      const { container } = await renderCalendarWorkspace();
      mockWeekGridGeometry(container);

      const columnsEl = container.querySelector<HTMLElement>('.cedar-cal-columns');
      expect(columnsEl).not.toBeNull();
      const columnsRectSpy = vi.spyOn(columnsEl as HTMLElement, 'getBoundingClientRect');
      columnsRectSpy.mockClear();

      const eventBtn = screen.getByRole('button', { name: /Sprint planning/ });

      dispatchPointer(eventBtn, 'pointerdown', {
        button: 0,
        pointerType: 'mouse',
        clientX: 300,
        clientY: 500,
      });
      expect(columnsRectSpy).toHaveBeenCalledTimes(1);

      // Burst of 5 pointermove events in a single frame must NOT call getBoundingClientRect again
      for (let i = 1; i <= 5; i += 1) {
        dispatchPointer(window, 'pointermove', {
          pointerType: 'mouse',
          clientX: 360 + i * 10,
          clientY: 500 + i * 14,
        });
      }
      expect(columnsRectSpy).toHaveBeenCalledTimes(1);

      expect(await screen.findByTestId('calendar-drag-badge')).toHaveTextContent('11:15 – 12:15');
      expect(columnsRectSpy).toHaveBeenCalledTimes(1);

      // Window resize refreshes the cached columnsRect
      fireEvent(window, new Event('resize'));
      expect(columnsRectSpy).toHaveBeenCalledTimes(2);

      dispatchPointer(window, 'pointerup', {
        pointerType: 'mouse',
        clientX: 410,
        clientY: 570,
      });

      const updated = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-drag-perf');
      expect(updated?.dateIso).toBe(FIXED_TOMORROW_ISO);
      expect(updated?.startHour).toBe(11);
      expect(updated?.startMinute).toBe(15);
    });
  });

  it('persists reminderMinutesBefore and recurrenceRule (including custom RRULE preservation) in dock and API payloads', async () => {
    const createBodies: Record<string, unknown>[] = [];
    const updateBodies: Record<string, unknown>[] = [];

    await renderCalendarWorkspace({
      authenticated: true,
      fetchOverride: async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/api/auth/get-session')) {
          return jsonResponse({
            session: {
              id: 'sess-cal-rem',
              userId: SAMPLE_USER.id,
              expiresAt: '2026-12-20T00:00:00.000Z',
            },
            user: SAMPLE_USER,
          });
        }
        if (url.includes('/v1/calendar/connections')) {
          return jsonResponse({ connections: [], googleConfigured: false });
        }
        if (url.includes('/v1/calendar/events') && method === 'GET') {
          return jsonResponse({
            events: [
              {
                id: 'evt-custom-rrule',
                userId: SAMPLE_USER.id,
                title: 'Aniversario anual',
                description: null,
                startAt: new Date(2026, 11, 9, 13, 0, 0).toISOString(),
                endAt: new Date(2026, 11, 9, 14, 0, 0).toISOString(),
                allDay: false,
                timezone: 'UTC',
                location: null,
                status: 'confirmed',
                syncStatus: 'local_only',
                providerId: null,
                externalCalendarId: null,
                externalEventId: null,
                externalEtag: null,
                recurrenceRule: 'RRULE:FREQ=YEARLY;INTERVAL=2',
                sourceNoteId: null,
                sourceQuote: null,
                reminderMinutesBefore: 10,
                version: 1,
                syncSeq: 1,
                createdAt: '2026-12-09T08:00:00.000Z',
                updatedAt: '2026-12-09T08:00:00.000Z',
                deletedAt: null,
              },
            ],
            nextCursor: null,
            hasMore: false,
          });
        }
        if (url.includes('/v1/calendar/events') && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          createBodies.push(body);
          return jsonResponse(
            {
              id: String(body.id ?? 'srv-evt-rem-1'),
              userId: SAMPLE_USER.id,
              title: String(body.title ?? ''),
              description: (body.description as string | null) ?? null,
              startAt: String(body.startAt),
              endAt: String(body.endAt),
              allDay: Boolean(body.allDay),
              timezone: String(body.timezone ?? 'UTC'),
              location: (body.location as string | null) ?? null,
              status: 'confirmed',
              syncStatus: 'local_only',
              providerId: null,
              externalCalendarId: null,
              externalEventId: null,
              externalEtag: null,
              recurrenceRule: (body.recurrenceRule as string | null) ?? null,
              sourceNoteId: (body.sourceNoteId as string | null) ?? null,
              sourceQuote: (body.sourceQuote as string | null) ?? null,
              reminderMinutesBefore: (body.reminderMinutesBefore as number | null) ?? null,
              version: 1,
              syncSeq: 2,
              createdAt: '2026-12-09T10:00:00.000Z',
              updatedAt: '2026-12-09T10:00:00.000Z',
              deletedAt: null,
            },
            201,
          );
        }
        if (url.includes('/v1/calendar/events/') && method === 'PATCH') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          updateBodies.push(body);
          return jsonResponse({
            id: 'evt-custom-rrule',
            userId: SAMPLE_USER.id,
            title: String(body.title ?? 'Aniversario anual'),
            description: null,
            startAt: String(body.startAt ?? new Date(2026, 11, 9, 13, 0, 0).toISOString()),
            endAt: String(body.endAt ?? new Date(2026, 11, 9, 14, 0, 0).toISOString()),
            allDay: false,
            timezone: 'UTC',
            location: null,
            status: 'confirmed',
            syncStatus: 'local_only',
            providerId: null,
            externalCalendarId: null,
            externalEventId: null,
            externalEtag: null,
            recurrenceRule:
              body.recurrenceRule !== undefined
                ? (body.recurrenceRule as string | null)
                : 'RRULE:FREQ=YEARLY;INTERVAL=2',
            sourceNoteId: null,
            sourceQuote: null,
            reminderMinutesBefore:
              body.reminderMinutesBefore !== undefined
                ? (body.reminderMinutesBefore as number | null)
                : 10,
            version: 2,
            syncSeq: 3,
            createdAt: '2026-12-09T08:00:00.000Z',
            updatedAt: '2026-12-09T10:05:00.000Z',
            deletedAt: null,
          });
        }
        if (url.includes('/v1/tasks')) {
          return jsonResponse({ tasks: [], nextCursor: null, hasMore: false });
        }
        return jsonResponse({ ok: true });
      },
    });

    // 1. Existing event with custom RRULE & custom reminder displays them without clobbering on save
    const customEventBtn = await screen.findByRole('button', { name: /Aniversario anual/ });
    fireEvent.click(customEventBtn);
    const editDock = await screen.findByTestId('calendar-event-dock');
    expect(within(editDock).getByLabelText('Recordatorio')).toHaveValue('10');
    expect(within(editDock).getByLabelText('Repetición')).toHaveValue(
      'RRULE:FREQ=YEARLY;INTERVAL=2',
    );
    fireEvent.change(within(editDock).getByLabelText('Título'), {
      target: { value: 'Aniversario bienal' },
    });
    fireEvent.click(within(editDock).getByRole('button', { name: 'Guardar' }));

    await waitFor(() => {
      expect(updateBodies).toHaveLength(1);
      expect(updateBodies[0]?.recurrenceRule).toBe('RRULE:FREQ=YEARLY;INTERVAL=2');
      expect(updateBodies[0]?.reminderMinutesBefore).toBe(10);
    });

    // 2. Create a new event with 15 min reminder + Weekdays recurrence
    fireEvent.click(screen.getByTestId(`calendar-slot-${FIXED_TODAY_ISO}-15`));
    const createDock = await screen.findByTestId('calendar-event-dock');
    fireEvent.change(within(createDock).getByLabelText('Título'), {
      target: { value: 'Revisión diaria' },
    });
    fireEvent.change(within(createDock).getByLabelText('Recordatorio'), {
      target: { value: '15' },
    });
    fireEvent.change(within(createDock).getByLabelText('Repetición'), {
      target: { value: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' },
    });
    fireEvent.click(within(createDock).getByRole('button', { name: 'Crear' }));

    await waitFor(() => {
      expect(createBodies).toHaveLength(1);
      expect(createBodies[0]?.reminderMinutesBefore).toBe(15);
      expect(createBodies[0]?.recurrenceRule).toBe('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
    });

    const stored = readStoredWorkspaceEvents(SAMPLE_USER.id).find(
      (item) => item.title === 'Revisión diaria',
    );
    expect(stored?.reminderMinutesBefore).toBe(15);
    expect(stored?.recurrenceRule).toBe('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
  });

  it('displays quiet monochrome source-note link & excerpt in CalendarEventDock and navigates to /notes?note=<id>', async () => {
    writeStoredWorkspaceEvents('local', [
      {
        id: 'evt-from-note',
        title: 'Demo de lanzamiento',
        dateIso: FIXED_TODAY_ISO,
        startHour: 11,
        startMinute: 0,
        durationMinutes: 60,
        colorTone: 'accent',
        sourceNoteId: 'note-origin-42',
        sourceQuote: 'Confirmar demo de lanzamiento el miércoles a las 11',
        createdAt: '2026-12-09T08:00:00.000Z',
        updatedAt: '2026-12-09T08:00:00.000Z',
      },
    ]);

    await renderCalendarWorkspace({ initialUrl: '/calendar' });

    fireEvent.click(screen.getByRole('button', { name: /Demo de lanzamiento/ }));
    const dock = await screen.findByTestId('calendar-event-dock');

    const sourceBlock = within(dock).getByTestId('calendar-event-source-note');
    expect(sourceBlock).toHaveTextContent('Confirmar demo de lanzamiento el miércoles a las 11');

    const sourceLink = within(sourceBlock).getByRole('link', { name: 'Ver nota de origen' });
    expect(sourceLink).toHaveAttribute('href', '/notes?note=note-origin-42');

    fireEvent.click(sourceLink);
    expect(screen.getByTestId('router-route')).toHaveTextContent('/notes');
    expect(screen.getByTestId('router-search')).toHaveTextContent('?note=note-origin-42');
  });

  it('supports keyboard Alt+Arrow nudge and Shift+Arrow resize with Undo, live announcements, and <= 1365m all-day guard', async () => {
    writeStoredWorkspaceEvents('local', [
      {
        id: 'evt-kb-1',
        title: 'Bloque de enfoque',
        dateIso: FIXED_TODAY_ISO,
        startHour: 10,
        startMinute: 0,
        durationMinutes: 60,
        colorTone: 'accent',
        createdAt: '2026-12-09T08:00:00.000Z',
        updatedAt: '2026-12-09T08:00:00.000Z',
      },
      {
        id: 'evt-kb-max',
        title: 'Guardia extensa',
        dateIso: FIXED_TODAY_ISO,
        startHour: 0,
        startMinute: 0,
        durationMinutes: 1365,
        colorTone: 'warning',
        createdAt: '2026-12-09T08:05:00.000Z',
        updatedAt: '2026-12-09T08:05:00.000Z',
      },
    ]);

    await renderCalendarWorkspace();

    const focusBlock = screen.getByRole('button', { name: /Bloque de enfoque/ });
    focusBlock.focus();

    // Alt+ArrowDown -> +15m (10:00 -> 10:15)
    fireEvent.keyDown(focusBlock, { key: 'ArrowDown', altKey: true });
    let stored = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-kb-1');
    expect(stored?.startHour).toBe(10);
    expect(stored?.startMinute).toBe(15);
    expect(screen.getByTestId('calendar-drag-live-region')).toHaveTextContent(/10:15 – 11:15/);
    expect(screen.getByText('Evento reprogramado')).toBeInTheDocument();

    // Alt+ArrowUp -> -15m (10:15 -> 10:00)
    fireEvent.keyDown(screen.getByRole('button', { name: /Bloque de enfoque/ }), {
      key: 'ArrowUp',
      altKey: true,
    });
    stored = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-kb-1');
    expect(stored?.startHour).toBe(10);
    expect(stored?.startMinute).toBe(0);

    // Alt+ArrowRight -> +1 day (Dec 9 -> Dec 10) preserving time & duration
    fireEvent.keyDown(screen.getByRole('button', { name: /Bloque de enfoque/ }), {
      key: 'ArrowRight',
      altKey: true,
    });
    stored = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-kb-1');
    expect(stored?.dateIso).toBe(FIXED_TOMORROW_ISO);
    expect(stored?.startHour).toBe(10);
    expect(stored?.startMinute).toBe(0);
    expect(stored?.durationMinutes).toBe(60);

    // Alt+ArrowLeft -> -1 day (Dec 10 -> Dec 9)
    fireEvent.keyDown(screen.getByRole('button', { name: /Bloque de enfoque/ }), {
      key: 'ArrowLeft',
      altKey: true,
    });
    stored = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-kb-1');
    expect(stored?.dateIso).toBe(FIXED_TODAY_ISO);

    // Shift+ArrowDown -> extend duration +15m (60 -> 75m)
    fireEvent.keyDown(screen.getByRole('button', { name: /Bloque de enfoque/ }), {
      key: 'ArrowDown',
      shiftKey: true,
    });
    stored = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-kb-1');
    expect(stored?.durationMinutes).toBe(75);
    expect(screen.getByTestId('calendar-drag-live-region')).toHaveTextContent(/10:00 – 11:15/);
    expect(screen.getByText('Duración actualizada')).toBeInTheDocument();

    // Undo restores 60m duration
    const undoButtons = screen.getAllByRole('button', { name: 'Deshacer' });
    fireEvent.click(undoButtons[undoButtons.length - 1] as HTMLButtonElement);
    stored = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-kb-1');
    expect(stored?.durationMinutes).toBe(60);

    // Shift+ArrowUp -> shrink duration -15m (60 -> 45m)
    fireEvent.keyDown(screen.getByRole('button', { name: /Bloque de enfoque/ }), {
      key: 'ArrowUp',
      shiftKey: true,
    });
    stored = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-kb-1');
    expect(stored?.durationMinutes).toBe(45);

    // Shift+ArrowDown on 00:00 event already at 1365m MUST stay <= 1365m and never flip allDay
    const maxBlock = screen.getByRole('button', { name: /Guardia extensa/ });
    maxBlock.focus();
    fireEvent.keyDown(maxBlock, { key: 'ArrowDown', shiftKey: true });
    const maxStored = readStoredWorkspaceEvents('local').find((e) => e.id === 'evt-kb-max');
    expect(maxStored?.durationMinutes).toBe(1365);
    expect(maxStored?.allDay).toBeFalsy();
    expect(screen.queryByTestId('calendar-allday-strip')).not.toBeInTheDocument();
  });

  it('shows the Overdue strip in Week view and supports inline task completion toggle without opening the dock', async () => {
    const tasks: WorkspaceTaskItem[] = [
      {
        id: 'task-week-overdue',
        noteId: null,
        title: 'Cerrar factura vencida',
        status: 'pending',
        dueLabel: 'Ayer',
        dueTime: null,
        archived: false,
        subtasks: [],
        createdAt: '2026-12-07T08:00:00.000Z',
        updatedAt: '2026-12-07T08:00:00.000Z',
      },
      {
        id: 'task-grid-inline',
        noteId: null,
        title: 'Revisar PR de calendario',
        status: 'pending',
        dueLabel: 'Hoy',
        dueTime: '11:00',
        archived: false,
        subtasks: [],
        createdAt: '2026-12-09T08:00:00.000Z',
        updatedAt: '2026-12-09T08:00:00.000Z',
      },
    ];
    writeStoredWorkspaceTasks('local', tasks);

    await renderCalendarWorkspace({ props: { initialView: 'week' } });

    expect(screen.getByTestId('calendar-surface')).toHaveAttribute('data-view', 'week');

    // Overdue strip renders directly in Week view
    const overdueStrip = screen.getByTestId('calendar-overdue-strip');
    expect(within(overdueStrip).getByText('Cerrar factura vencida')).toBeInTheDocument();

    // Inline completion checkbox toggles task done without opening the dock
    const toggle = screen.getByTestId('calendar-task-toggle-task-grid-inline');
    expect(toggle).toHaveAttribute('type', 'checkbox');
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);

    expect(toggle).toBeChecked();
    expect(screen.getByRole('button', { name: /Revisar PR de calendario/ })).toHaveAttribute(
      'data-done',
      'true',
    );
    expect(screen.getByTestId('calendar-route')).not.toHaveAttribute('data-dock-open');
    expect(
      readStoredWorkspaceTasks('local').find((item) => item.id === 'task-grid-inline')?.status,
    ).toBe('done');
  });

  it('serializes and round-trips all-day events at canonical UTC midnight with zero 1-day shift and supports lazy month jump popover', async () => {
    const windowSpec = buildEventIsoWindow('2026-12-31', 0, 0, 1440, true);
    expect(windowSpec).toEqual({
      startAt: '2026-12-31T00:00:00.000Z',
      endAt: '2027-01-01T00:00:00.000Z',
      timezone: 'UTC',
    });

    // Round-trip both canonical UTC timezone AND non-UTC calendar timezone (e.g., Google Calendar sync)
    for (const tz of ['UTC', 'America/Mexico_City', 'Asia/Tokyo']) {
      const mapped = mapApiEventToWorkspaceEvent({
        id: `evt-allday-${tz}`,
        userId: SAMPLE_USER.id,
        title: 'Año Nuevo',
        description: 'Feriado',
        startAt: '2026-12-31T00:00:00.000Z',
        endAt: '2027-01-01T00:00:00.000Z',
        allDay: true,
        timezone: tz,
        location: null,
        status: 'confirmed',
        syncStatus: 'synced',
        providerId: 'google',
        externalCalendarId: 'primary',
        externalEventId: 'g-evt-1',
        externalEtag: null,
        recurrenceRule: 'RRULE:FREQ=YEARLY',
        sourceNoteId: 'note-99',
        sourceQuote: 'Feriado del 31 de diciembre',
        reminderMinutesBefore: 1440,
        version: 1,
        syncSeq: 1,
        createdAt: '2026-12-09T08:00:00.000Z',
        updatedAt: '2026-12-09T08:00:00.000Z',
        deletedAt: null,
      });

      expect(mapped).toMatchObject({
        dateIso: '2026-12-31',
        allDay: true,
        startHour: 0,
        startMinute: 0,
        durationMinutes: 1440,
        reminderMinutesBefore: 1440,
        recurrenceRule: 'RRULE:FREQ=YEARLY',
        sourceNoteId: 'note-99',
        sourceQuote: 'Feriado del 31 de diciembre',
      });
    }

    // Lazy month-jump Popover mounts cleanly on click and jumps calendar anchor
    await renderCalendarWorkspace();
    const periodBtn = screen.getByTestId('calendar-period-label');
    fireEvent.click(periodBtn);

    const daysGrid = await screen.findByTestId('calendar-days-grid');
    const targetDay = daysGrid.querySelector<HTMLButtonElement>('button[data-date="2026-12-22"]');
    expect(targetDay).not.toBeNull();
    if (targetDay) {
      fireEvent.click(targetDay);
    }

    expect(await screen.findByTestId('calendar-slot-2026-12-22-09')).toBeInTheDocument();
  });

  it('preserves reminder, recurrence, sourceNoteId, sourceQuote, and UTC-midnight all-day dates in offline queue entries', async () => {
    const apiClient = createCedarApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/auth/get-session')) {
          return jsonResponse({
            session: {
              id: 'sess-cal-off',
              userId: SAMPLE_USER.id,
              expiresAt: '2026-12-20T00:00:00.000Z',
            },
            user: SAMPLE_USER,
          });
        }
        if (url.includes('/v1/calendar/events')) {
          return jsonResponse({ events: [], nextCursor: null, hasMore: false });
        }
        return jsonResponse({ ok: true });
      },
    });
    const syncEngine = createWebSyncEngine(apiClient, new InMemorySyncStorage());

    let hookRef: ReturnType<typeof useWorkspaceEvents> | null = null;
    function OfflineEventsProbe(): ReactNode {
      const auth = useOptionalAuth();
      const uid = auth?.user?.id ?? 'local';
      const hook = useWorkspaceEvents(uid);
      hookRef = hook;
      return <span data-testid="offline-events-count">{hook.events.length}</span>;
    }

    render(
      <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
        <AuthProvider syncWebSocket={false}>
          <OfflineEventsProbe />
        </AuthProvider>
      </ClientsProvider>,
    );

    await waitFor(() => {
      expect(hookRef).not.toBeNull();
    });
    await new Promise((resolve) => window.setTimeout(resolve, 25));

    const onlineSpy = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      let created: WorkspaceCalendarEvent | null = null;
      act(() => {
        created =
          hookRef?.addEvent({
            title: 'Entrega offline todo el día',
            dateIso: '2026-12-20',
            startHour: 0,
            allDay: true,
            reminderMinutesBefore: 30,
            recurrenceRule: 'RRULE:FREQ=WEEKLY',
            sourceNoteId: 'note-off-1',
            sourceQuote: 'Enviar paquete el 20 de diciembre',
          }) ?? null;
      });
      expect(created).not.toBeNull();

      act(() => {
        if (created) {
          hookRef?.updateEvent(created.id, {
            reminderMinutesBefore: 60,
            recurrenceRule: 'RRULE:FREQ=MONTHLY',
          });
        }
      });

      const queue = readOfflineEntityQueue(SAMPLE_USER.id).filter(
        (entry) => entry.domain === 'event',
      );
      const createEntry = queue.find((entry) => entry.op === 'create');
      const updateEntry = queue.find((entry) => entry.op === 'update');

      expect(createEntry && createEntry.op === 'create' ? createEntry.payload : null).toMatchObject(
        {
          startAt: '2026-12-20T00:00:00.000Z',
          endAt: '2026-12-21T00:00:00.000Z',
          allDay: true,
          timezone: 'UTC',
          reminderMinutesBefore: 30,
          recurrenceRule: 'RRULE:FREQ=WEEKLY',
          sourceNoteId: 'note-off-1',
          sourceQuote: 'Enviar paquete el 20 de diciembre',
        },
      );
      expect(updateEntry && updateEntry.op === 'update' ? updateEntry.patch : null).toMatchObject({
        reminderMinutesBefore: 60,
        recurrenceRule: 'RRULE:FREQ=MONTHLY',
      });
    } finally {
      onlineSpy.mockRestore();
    }
  });

  it('expands DAILY, WEEKLY, and MONTHLY RRULE occurrences across Week & Agenda with Repeat indicator, opens master in dock, and keeps nudge safe', async () => {
    writeStoredWorkspaceEvents('local', [
      {
        id: 'evt-rec-daily',
        title: 'Standup diario',
        dateIso: '2026-12-09', // Wed -> expands Wed..Sun in Dec 7-13 week (5 occurrences)
        startHour: 9,
        startMinute: 0,
        durationMinutes: 30,
        colorTone: 'accent',
        recurrenceRule: 'RRULE:FREQ=DAILY',
        createdAt: '2026-12-08T08:00:00.000Z',
        updatedAt: '2026-12-08T08:00:00.000Z',
      },
      {
        id: 'evt-rec-weekly',
        title: 'Sincronía semanal',
        dateIso: '2026-12-02', // Previous Wed -> expands Wed Dec 9 in current week, Dec 16 next week
        startHour: 11,
        startMinute: 0,
        durationMinutes: 60,
        colorTone: 'success',
        recurrenceRule: 'RRULE:FREQ=WEEKLY',
        createdAt: '2026-12-01T08:00:00.000Z',
        updatedAt: '2026-12-01T08:00:00.000Z',
      },
      {
        id: 'evt-rec-monthly',
        title: 'Cierre mensual',
        dateIso: '2026-11-10', // Previous month -> expands Thu Dec 10 and Jan 10
        startHour: 16,
        startMinute: 0,
        durationMinutes: 60,
        colorTone: 'warning',
        recurrenceRule: 'RRULE:FREQ=MONTHLY',
        createdAt: '2026-11-01T08:00:00.000Z',
        updatedAt: '2026-11-01T08:00:00.000Z',
      },
    ]);

    const { container } = await renderCalendarWorkspace();

    // 1. DAILY event expands across Wed Dec 9 .. Sun Dec 13 (5 occurrences) with stable occurrence keys & Repeat icons
    const dailyOccurrences = container.querySelectorAll<HTMLButtonElement>(
      'button[data-event-id="evt-rec-daily"]',
    );
    expect(dailyOccurrences).toHaveLength(5);
    expect(Array.from(dailyOccurrences).map((node) => node.dataset.occurrenceKey)).toEqual([
      'evt-rec-daily::2026-12-09',
      'evt-rec-daily::2026-12-10',
      'evt-rec-daily::2026-12-11',
      'evt-rec-daily::2026-12-12',
      'evt-rec-daily::2026-12-13',
    ]);
    for (const node of dailyOccurrences) {
      expect(node).toHaveAttribute('data-recurring', 'true');
      expect(node.getAttribute('aria-label')).toContain('Recurrente');
      expect(node.querySelector('.cedar-cal-repeat-icon')).not.toBeNull();
    }

    // 2. WEEKLY event anchored prior week expands onto Wed Dec 9
    const weeklyOcc = container.querySelector<HTMLButtonElement>(
      'button[data-occurrence-key="evt-rec-weekly::2026-12-09"]',
    );
    expect(weeklyOcc).not.toBeNull();
    expect(weeklyOcc).toHaveAttribute('data-recurring', 'true');

    // 3. MONTHLY event anchored Nov 10 expands onto Thu Dec 10
    const monthlyOcc = container.querySelector<HTMLButtonElement>(
      'button[data-occurrence-key="evt-rec-monthly::2026-12-10"]',
    );
    expect(monthlyOcc).not.toBeNull();
    expect(monthlyOcc).toHaveAttribute('data-recurring', 'true');

    // 4. Clicking a future occurrence (Fri Dec 11 of DAILY event) opens the underlying master in CalendarEventDock
    const fridayDailyOcc = container.querySelector<HTMLButtonElement>(
      'button[data-occurrence-key="evt-rec-daily::2026-12-11"]',
    );
    expect(fridayDailyOcc).not.toBeNull();
    if (fridayDailyOcc) {
      fireEvent.click(fridayDailyOcc);
    }
    const dock = await screen.findByTestId('calendar-event-dock');
    expect(within(dock).getByRole('heading', { name: 'Editar evento' })).toBeInTheDocument();
    expect(within(dock).getByLabelText('Título')).toHaveValue('Standup diario');
    expect(within(dock).getByLabelText('Repetición')).toHaveValue('RRULE:FREQ=DAILY');
    expect(within(dock).getByRole('button', { name: /Fecha: Hoy/ })).toHaveAttribute(
      'data-date',
      '2026-12-09',
    );
    fireEvent.click(within(dock).getByRole('button', { name: 'Cerrar' }));

    // 5. Keyboard Alt+ArrowDown on Friday's recurring occurrence nudges time cleanly without moving master anchor or creating ghosts
    if (fridayDailyOcc) {
      fridayDailyOcc.focus();
      fireEvent.keyDown(fridayDailyOcc, { key: 'ArrowDown', altKey: true });
    }
    const storedAfterNudge = readStoredWorkspaceEvents('local');
    expect(storedAfterNudge).toHaveLength(3);
    const updatedDaily = storedAfterNudge.find((e) => e.id === 'evt-rec-daily');
    expect(updatedDaily?.dateIso).toBe('2026-12-09');
    expect(updatedDaily?.startHour).toBe(9);
    expect(updatedDaily?.startMinute).toBe(15);
    expect(container.querySelectorAll('button[data-event-id="evt-rec-daily"]')).toHaveLength(5);

    // 6. Switch to Agenda view -> DAILY, WEEKLY, and MONTHLY occurrences materialize across upcoming horizon with Repeat icon
    fireEvent.click(screen.getByRole('radio', { name: 'Agenda' }));
    const agenda = await screen.findByTestId('calendar-agenda-view');
    const agendaWeeklyRows = agenda.querySelectorAll<HTMLButtonElement>(
      'button[data-event-id="evt-rec-weekly"]',
    );
    expect(agendaWeeklyRows.length).toBeGreaterThanOrEqual(4);
    expect(
      agenda.querySelector('button[data-occurrence-key="evt-rec-weekly::2026-12-16"]'),
    ).not.toBeNull();

    const agendaMonthlyRows = agenda.querySelectorAll<HTMLButtonElement>(
      'button[data-event-id="evt-rec-monthly"]',
    );
    expect(agendaMonthlyRows.length).toBeGreaterThanOrEqual(2);
    expect(
      agenda.querySelector('button[data-occurrence-key="evt-rec-monthly::2026-12-10"]'),
    ).not.toBeNull();
    expect(
      agenda.querySelector('button[data-occurrence-key="evt-rec-monthly::2027-01-10"]'),
    ).not.toBeNull();
    expect(
      agenda.querySelector(
        'button[data-occurrence-key="evt-rec-monthly::2027-01-10"] .cedar-cal-repeat-icon',
      ),
    ).not.toBeNull();
  });

  it('serializes, round-trips, and renders a 3-day all-day event across Week, Day, and Agenda views with continuation cues', async () => {
    // 1. Round-trip serialization: buildEventIsoWindow <-> mapApiEventToWorkspaceEvent
    const threeDayWindow = buildEventIsoWindow('2026-12-09', 0, 0, 1440, true, 3);
    expect(threeDayWindow).toEqual({
      startAt: '2026-12-09T00:00:00.000Z',
      endAt: '2026-12-12T00:00:00.000Z',
      timezone: 'UTC',
    });

    const mappedMultiDay = mapApiEventToWorkspaceEvent({
      id: 'evt-offsite-3d',
      userId: SAMPLE_USER.id,
      title: 'Retiro de equipo',
      description: 'Planificación Q1',
      startAt: '2026-12-09T00:00:00.000Z',
      endAt: '2026-12-12T00:00:00.000Z',
      allDay: true,
      timezone: 'UTC',
      location: 'Valle de Bravo',
      status: 'confirmed',
      syncStatus: 'synced',
      providerId: 'google',
      externalCalendarId: 'primary',
      externalEventId: 'g-multi-3d',
      externalEtag: null,
      recurrenceRule: null,
      sourceNoteId: null,
      sourceQuote: null,
      reminderMinutesBefore: null,
      version: 1,
      syncSeq: 1,
      createdAt: '2026-12-08T09:00:00.000Z',
      updatedAt: '2026-12-08T09:00:00.000Z',
      deletedAt: null,
    });

    expect(mappedMultiDay).not.toBeNull();
    expect(mappedMultiDay).toMatchObject({
      id: 'evt-offsite-3d',
      dateIso: '2026-12-09',
      allDay: true,
      spanDays: 3,
      durationMinutes: 4320,
    });

    if (mappedMultiDay) {
      writeStoredWorkspaceEvents('local', [mappedMultiDay]);
    }
    // Verify storage round-trip preserves spanDays = 3
    expect(readStoredWorkspaceEvents('local')[0]?.spanDays).toBe(3);

    await renderCalendarWorkspace();

    // 2. Week view All-Day strip renders the event across all 3 spanned days (Dec 9, 10, 11)
    const allDayStrip = screen.getByTestId('calendar-allday-strip');
    const day1Chip = allDayStrip.querySelector<HTMLButtonElement>(
      'button[data-occurrence-key="evt-offsite-3d::2026-12-09"]',
    );
    const day2Chip = allDayStrip.querySelector<HTMLButtonElement>(
      'button[data-occurrence-key="evt-offsite-3d::2026-12-10"]',
    );
    const day3Chip = allDayStrip.querySelector<HTMLButtonElement>(
      'button[data-occurrence-key="evt-offsite-3d::2026-12-11"]',
    );
    expect(day1Chip).not.toBeNull();
    expect(day2Chip).not.toBeNull();
    expect(day3Chip).not.toBeNull();
    expect(day1Chip).toHaveAttribute('data-span-position', 'start');
    expect(day2Chip).toHaveAttribute('data-span-position', 'middle');
    expect(day3Chip).toHaveAttribute('data-span-position', 'end');
    expect(day2Chip).toHaveTextContent('Día 2/3');
    expect(day3Chip).toHaveTextContent('Día 3/3');

    // 3. Editing title from a continuation day preserves spanDays: 3
    if (day2Chip) {
      fireEvent.click(day2Chip);
    }
    const editDock = await screen.findByTestId('calendar-event-dock');
    fireEvent.change(within(editDock).getByLabelText('Título'), {
      target: { value: 'Retiro anual de equipo' },
    });
    fireEvent.click(within(editDock).getByRole('button', { name: 'Guardar' }));
    expect(readStoredWorkspaceEvents('local')[0]?.spanDays).toBe(3);
    expect(readStoredWorkspaceEvents('local')[0]?.durationMinutes).toBe(4320);

    // 4. Day view on Day 2 (Thu Dec 10) still renders the spanning event with Día 2/3 cue
    fireEvent.click(screen.getByRole('radio', { name: 'Día' }));
    fireEvent.click(screen.getByRole('button', { name: 'Día siguiente' }));
    const dayStrip = await screen.findByTestId('calendar-allday-strip');
    expect(within(dayStrip).getByText('Retiro anual de equipo')).toBeInTheDocument();
    expect(within(dayStrip).getByText('Día 2/3')).toBeInTheDocument();

    // 5. Agenda view renders all 3 days with Día 1/3, Día 2/3, Día 3/3
    fireEvent.click(screen.getByRole('radio', { name: 'Agenda' }));
    const agenda = await screen.findByTestId('calendar-agenda-view');
    expect(within(agenda).getByText('Día 1/3')).toBeInTheDocument();
    expect(within(agenda).getByText('Día 2/3')).toBeInTheDocument();
    expect(within(agenda).getByText('Día 3/3')).toBeInTheDocument();
  });

  it('supports fine-pointer drag-to-create on empty slots with 15-min monochrome ghost, 90-min prefill, Escape cancel, click fallback, and touch guard', async () => {
    function sendPointer(
      target: Element | Window,
      type: 'pointerdown' | 'pointermove' | 'pointerup',
      init: {
        readonly clientX?: number;
        readonly clientY?: number;
        readonly pointerType?: 'mouse' | 'touch';
      },
    ): void {
      const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: init.clientX ?? 300,
        clientY: init.clientY ?? 560,
      });
      Object.defineProperty(ev, 'pointerId', { configurable: true, value: 7 });
      Object.defineProperty(ev, 'pointerType', {
        configurable: true,
        value: init.pointerType ?? 'mouse',
      });
      fireEvent(target, ev);
    }

    const { container } = await renderCalendarWorkspace();

    const gutterCell = container.querySelector<HTMLElement>('.cedar-cal-gutter__cell');
    if (gutterCell) {
      vi.spyOn(gutterCell, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        bottom: 56,
        right: 56,
        width: 56,
        height: 56,
        toJSON: () => ({}),
      } as DOMRect);
    }
    const columnsEl = container.querySelector<HTMLElement>('.cedar-cal-columns');
    if (columnsEl) {
      vi.spyOn(columnsEl, 'getBoundingClientRect').mockReturnValue({
        x: 56,
        y: 0,
        top: 0,
        left: 56,
        bottom: 1344,
        right: 756,
        width: 700,
        height: 1344,
        toJSON: () => ({}),
      } as DOMRect);
    }

    const slot10 = screen.getByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-10`);

    // 1. Touch pointer drag is ignored so mobile scrolling remains native
    sendPointer(slot10, 'pointerdown', { pointerType: 'touch', clientY: 560 });
    sendPointer(window, 'pointermove', { pointerType: 'touch', clientY: 644 });
    expect(screen.queryByTestId('calendar-create-preview')).not.toBeInTheDocument();
    sendPointer(window, 'pointerup', { pointerType: 'touch', clientY: 644 });
    expect(screen.getByTestId('calendar-route')).not.toHaveAttribute('data-dock-open');

    // 2. Fine-pointer vertical drag + Escape cancels cleanly without opening the dock
    sendPointer(slot10, 'pointerdown', { pointerType: 'mouse', clientY: 560 });
    sendPointer(window, 'pointermove', { pointerType: 'mouse', clientY: 644 });
    expect(await screen.findByTestId('calendar-create-preview')).toBeInTheDocument();
    expect(screen.getByTestId('calendar-create-badge')).toHaveTextContent('10:00 – 11:30');
    expect(screen.getByTestId('calendar-create-badge')).toHaveTextContent('1.5h');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('calendar-create-preview')).not.toBeInTheDocument();
    expect(screen.getByTestId('calendar-route')).not.toHaveAttribute('data-dock-open');

    // 3. Fine-pointer drag from 10:15 down +84px (90m) opens CalendarEventDock prefilled with 10:15 and 1.5h (90m)
    sendPointer(slot10, 'pointerdown', { pointerType: 'mouse', clientY: 574 }); // 10:15
    sendPointer(window, 'pointermove', { pointerType: 'mouse', clientY: 658 }); // +84px = +90m -> 11:45
    expect(await screen.findByTestId('calendar-create-badge')).toHaveTextContent('10:15 – 11:45');
    expect(screen.getByTestId('calendar-create-badge')).toHaveTextContent('1.5h');

    sendPointer(window, 'pointerup', { pointerType: 'mouse', clientY: 658 });
    // Trailing synthetic click must be suppressed so it doesn't overwrite 10:15 / 1.5h with 10:00 / 1h
    fireEvent.click(slot10);

    const dock = await screen.findByTestId('calendar-event-dock');
    expect(within(dock).getByRole('heading', { name: 'Crear evento' })).toBeInTheDocument();
    expect(within(dock).getByRole('button', { name: /Fecha: Mañana/ })).toHaveAttribute(
      'data-date',
      FIXED_TOMORROW_ISO,
    );
    expect(within(dock).getByRole('button', { name: 'Hora: 10:15' })).toBeInTheDocument();
    expect(within(dock).getByRole('button', { name: '1.5h' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Submit the dragged event and verify stored exact start & 90m duration
    fireEvent.change(within(dock).getByLabelText('Título'), {
      target: { value: 'Taller arrastrado' },
    });
    fireEvent.click(within(dock).getByRole('button', { name: 'Crear' }));
    const created = readStoredWorkspaceEvents('local').find((e) => e.title === 'Taller arrastrado');
    expect(created).toMatchObject({
      dateIso: FIXED_TOMORROW_ISO,
      startHour: 10,
      startMinute: 15,
      durationMinutes: 90,
    });

    // 4. Simple click (< 10px movement) preserves standard 1-click 1h create behavior
    const slot14 = screen.getByTestId(`calendar-slot-${FIXED_TODAY_ISO}-14`);
    sendPointer(slot14, 'pointerdown', { pointerType: 'mouse', clientY: 784 });
    sendPointer(window, 'pointermove', { pointerType: 'mouse', clientY: 790 }); // 6px < 10px threshold
    sendPointer(window, 'pointerup', { pointerType: 'mouse', clientY: 790 });
    fireEvent.click(slot14);

    const clickDock = await screen.findByTestId('calendar-event-dock');
    expect(within(clickDock).getByRole('button', { name: 'Hora: 14:00' })).toBeInTheDocument();
    expect(within(clickDock).getByRole('button', { name: '1h' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('toggles Events and Tasks calendar layers independently across Week and Agenda views with aria-pressed state', async () => {
    writeStoredWorkspaceEvents('local', [
      {
        id: 'evt-layer-timed',
        title: 'Reunión de arquitectura',
        dateIso: FIXED_TODAY_ISO,
        startHour: 10,
        startMinute: 0,
        durationMinutes: 60,
        colorTone: 'accent',
        createdAt: '2026-12-09T08:00:00.000Z',
        updatedAt: '2026-12-09T08:00:00.000Z',
      },
      {
        id: 'evt-layer-allday',
        title: 'Lanzamiento beta',
        dateIso: FIXED_TODAY_ISO,
        startHour: 0,
        startMinute: 0,
        durationMinutes: 1440,
        allDay: true,
        colorTone: 'success',
        createdAt: '2026-12-09T08:05:00.000Z',
        updatedAt: '2026-12-09T08:05:00.000Z',
      },
    ]);

    writeStoredWorkspaceTasks('local', [
      {
        id: 'task-layer-timed',
        noteId: null,
        title: 'Publicar notas de versión',
        status: 'pending',
        dueLabel: 'Hoy',
        dueTime: '11:00',
        archived: false,
        subtasks: [],
        createdAt: '2026-12-09T08:10:00.000Z',
        updatedAt: '2026-12-09T08:10:00.000Z',
      },
      {
        id: 'task-layer-overdue',
        noteId: null,
        title: 'Revisar métricas atrasadas',
        status: 'pending',
        dueLabel: 'Ayer',
        dueTime: null,
        archived: false,
        subtasks: [],
        createdAt: '2026-12-07T08:10:00.000Z',
        updatedAt: '2026-12-07T08:10:00.000Z',
      },
    ]);

    await renderCalendarWorkspace();

    const eventsToggle = screen.getByTestId('calendar-layer-events');
    const tasksToggle = screen.getByTestId('calendar-layer-tasks');
    expect(eventsToggle).toHaveAttribute('aria-pressed', 'true');
    expect(tasksToggle).toHaveAttribute('aria-pressed', 'true');

    // Both layers visible initially
    expect(screen.getByRole('button', { name: /Reunión de arquitectura/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lanzamiento beta' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Publicar notas de versión/ })).toBeInTheDocument();
    expect(screen.getByTestId('calendar-overdue-strip')).toBeInTheDocument();

    // Hide Tasks -> tasks & overdue strip disappear; events stay visible
    fireEvent.click(tasksToggle);
    expect(tasksToggle).toHaveAttribute('aria-pressed', 'false');
    expect(
      screen.queryByRole('button', { name: /Publicar notas de versión/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('calendar-overdue-strip')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reunión de arquitectura/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lanzamiento beta' })).toBeInTheDocument();

    // Layer state persists into Agenda view
    fireEvent.click(screen.getByRole('radio', { name: 'Agenda' }));
    const agenda = await screen.findByTestId('calendar-agenda-view');
    expect(within(agenda).getByText('Reunión de arquitectura')).toBeInTheDocument();
    expect(within(agenda).getByText('Lanzamiento beta')).toBeInTheDocument();
    expect(within(agenda).queryByText('Publicar notas de versión')).not.toBeInTheDocument();

    // Re-show Tasks and hide Events -> only tasks appear in Agenda
    fireEvent.click(tasksToggle);
    fireEvent.click(eventsToggle);
    expect(tasksToggle).toHaveAttribute('aria-pressed', 'true');
    expect(eventsToggle).toHaveAttribute('aria-pressed', 'false');
    expect(within(agenda).getByText('Publicar notas de versión')).toBeInTheDocument();
    expect(within(agenda).queryByText('Reunión de arquitectura')).not.toBeInTheDocument();
    expect(within(agenda).queryByText('Lanzamiento beta')).not.toBeInTheDocument();

    // Switch back to Week -> only tasks render, events stay hidden
    fireEvent.click(screen.getByRole('radio', { name: 'Semana' }));
    expect(
      await screen.findByRole('button', { name: /Publicar notas de versión/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Reunión de arquitectura/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Lanzamiento beta' })).not.toBeInTheDocument();
    // Undated task on Tue Dec 8 stays visible in the all-day strip until Tasks are also hidden
    const stripWithTasksOnly = screen.getByTestId('calendar-allday-strip');
    expect(within(stripWithTasksOnly).getByText('Revisar métricas atrasadas')).toBeInTheDocument();

    // Hide both layers -> all-day strip and overdue strip collapse cleanly
    fireEvent.click(tasksToggle);
    expect(screen.queryByTestId('calendar-allday-strip')).not.toBeInTheDocument();
    expect(screen.queryByTestId('calendar-overdue-strip')).not.toBeInTheDocument();

    // Re-show Events and Tasks -> all items visible again
    fireEvent.click(eventsToggle);
    fireEvent.click(tasksToggle);
    expect(eventsToggle).toHaveAttribute('aria-pressed', 'true');
    expect(tasksToggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Reunión de arquitectura/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lanzamiento beta' })).toBeInTheDocument();
  });
});
