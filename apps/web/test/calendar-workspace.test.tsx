import { type AuthSessionResponse, type AuthUser, createCedarApiClient } from '@cedar/api-client';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CalendarWorkspace,
  type CalendarWorkspaceProps,
  readStoredWorkspaceEvents,
  resolveTaskDueDateIso,
  toLocalDateIso,
} from '../src/features/calendar';
import {
  type WorkspaceTaskItem,
  writeStoredWorkspaceTasks,
} from '../src/features/notes/useWorkspaceTasks';
import { AuthProvider } from '../src/lib/auth-context';
import { ClientsProvider, createWebSyncEngine, resetWebClients } from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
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

interface RenderCalendarOptions {
  readonly authenticated?: boolean;
  readonly locale?: 'es' | 'en';
  readonly strictMode?: boolean;
  readonly props?: CalendarWorkspaceProps;
}

async function renderCalendarWorkspace(options: RenderCalendarOptions = {}) {
  const { authenticated = false, locale = 'es', strictMode = false, props = {} } = options;
  const storage = new InMemorySyncStorage();
  const apiClient = createCedarApiClient({
    baseUrl: 'https://api.example.com',
    fetchImpl: async (input) => {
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

  const tree = (
    <ThemeProvider initialMode="dark">
      <I18nProvider initialLocale={locale}>
        <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
          <AuthProvider syncWebSocket={false}>
            <CalendarWorkspace now={FIXED_NOW} {...props} />
          </AuthProvider>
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
  beforeEach(() => {
    window.localStorage.clear();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('switches across Semana, Día, and Agenda views with 07:00-21:00 grid, live current-time line, and quiet empty state', async () => {
    await renderCalendarWorkspace();

    expect(screen.getByRole('heading', { level: 1, name: 'Calendario' })).toBeInTheDocument();
    expect(screen.getByTestId('calendar-period-label')).toHaveTextContent('Diciembre 2026');
    expect(screen.getByTestId('calendar-surface')).toHaveAttribute('data-view', 'week');

    // Full 07:00 - 21:00 hour range is rendered
    expect(screen.getByText('07:00')).toBeInTheDocument();
    expect(screen.getByText('14:00')).toBeInTheDocument();
    expect(screen.getByText('21:00')).toBeInTheDocument();

    // Live current-time hairline indicator reflects 10:30 (3.5 hours past 07:00)
    const nowIndicator = screen.getByTestId('calendar-now-indicator');
    expect(nowIndicator).toHaveAttribute('data-time', '10:30');
    expect(nowIndicator.style.insetBlockStart).toBe('calc(3.5 * var(--cedar-cal-hour-height))');

    // Whisper-quiet empty copy preserved on initial mount
    expect(screen.getByText('Tu agenda está despejada')).toBeInTheDocument();

    // Switch to Día view (single column for today)
    fireEvent.click(screen.getByRole('tab', { name: 'Día' }));
    expect(screen.getByTestId('calendar-surface')).toHaveAttribute('data-view', 'day');
    expect(screen.getByTestId(`calendar-slot-${FIXED_TODAY_ISO}-09`)).toBeInTheDocument();
    expect(screen.queryByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-09`)).not.toBeInTheDocument();

    // Switch to Agenda view (whisper-quiet empty state)
    fireEvent.click(screen.getByRole('tab', { name: 'Agenda' }));
    expect(screen.getByTestId('calendar-agenda-view')).toBeInTheDocument();
    expect(screen.getByText('Tu agenda está despejada')).toBeInTheDocument();
    expect(
      screen.getByText('Los eventos y bloques de tiempo vinculados a tus notas aparecerán aquí'),
    ).toBeInTheDocument();

    // Switch back to Semana view (7 day columns)
    fireEvent.click(screen.getByRole('tab', { name: 'Semana' }));
    expect(screen.getByTestId('calendar-surface')).toHaveAttribute('data-view', 'week');
    expect(screen.getByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-09`)).toBeInTheDocument();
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

    const dock = screen.getByTestId('calendar-event-dock');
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
    fireEvent.click(screen.getByRole('tab', { name: 'Agenda' }));
    const agenda = screen.getByTestId('calendar-agenda-view');
    expect(within(agenda).getByText('Revisión de arquitectura')).toBeInTheDocument();
    expect(within(agenda).getByText('14:00 – 15:30')).toBeInTheDocument();
    expect(within(agenda).getByText('Sala norte')).toBeInTheDocument();
  });

  it('opens an existing event in the inline right dock for quick editing and 1-click deletion', async () => {
    await renderCalendarWorkspace();

    // Create initial event at today 11:00
    fireEvent.click(screen.getByTestId(`calendar-slot-${FIXED_TODAY_ISO}-11`));
    const createDock = screen.getByTestId('calendar-event-dock');
    fireEvent.change(within(createDock).getByLabelText('Título'), {
      target: { value: 'Plan semanal' },
    });
    fireEvent.click(within(createDock).getByRole('button', { name: 'Crear' }));

    // Click existing event to open Edit mode in inline dock
    fireEvent.click(screen.getByRole('button', { name: /Plan semanal/ }));
    const editDock = screen.getByTestId('calendar-event-dock');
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
    const deleteDock = screen.getByTestId('calendar-event-dock');
    fireEvent.click(within(deleteDock).getByRole('button', { name: 'Eliminar evento' }));

    expect(screen.queryByText('Plan semanal actualizado')).not.toBeInTheDocument();
    expect(readStoredWorkspaceEvents('local')).toHaveLength(0);
  });

  it('navigates previous, next, and back to today in both Week and Day modes', async () => {
    await renderCalendarWorkspace();

    // Initial week includes Dec 9, 2026 (Mon Dec 7 - Sun Dec 13)
    expect(screen.getByTestId('calendar-slot-2026-12-07-09')).toBeInTheDocument();
    expect(screen.getByTestId('calendar-slot-2026-12-13-09')).toBeInTheDocument();

    // Step forward 1 week -> Mon Dec 14 - Sun Dec 20
    fireEvent.click(screen.getByRole('button', { name: 'Semana siguiente' }));
    expect(screen.getByTestId('calendar-slot-2026-12-14-09')).toBeInTheDocument();
    expect(screen.queryByTestId('calendar-slot-2026-12-09-09')).not.toBeInTheDocument();

    // Step forward 3 more weeks -> crosses into January 2027
    fireEvent.click(screen.getByRole('button', { name: 'Semana siguiente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Semana siguiente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Semana siguiente' }));
    expect(screen.getByTestId('calendar-period-label')).toHaveTextContent('Enero 2027');

    // Jump directly back to Hoy
    fireEvent.click(screen.getByRole('button', { name: 'Hoy' }));
    expect(screen.getByTestId('calendar-period-label')).toHaveTextContent('Diciembre 2026');
    expect(screen.getByTestId(`calendar-slot-${FIXED_TODAY_ISO}-09`)).toBeInTheDocument();

    // Step backward 1 week -> Mon Nov 30 - Sun Dec 6
    fireEvent.click(screen.getByRole('button', { name: 'Semana anterior' }));
    expect(screen.getByTestId('calendar-slot-2026-11-30-09')).toBeInTheDocument();

    // Jump back to Hoy, switch to Day mode, and step next/previous day
    fireEvent.click(screen.getByRole('button', { name: 'Hoy' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Día' }));
    expect(screen.getByTestId(`calendar-slot-${FIXED_TODAY_ISO}-10`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Día siguiente' }));
    expect(screen.getByTestId(`calendar-slot-${FIXED_TOMORROW_ISO}-10`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Día anterior' }));
    expect(screen.getByTestId(`calendar-slot-${FIXED_TODAY_ISO}-10`)).toBeInTheDocument();
  });

  it('displays scheduled tasks from useWorkspaceTasks with distinct task styling alongside calendar events', async () => {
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

    // Tasks with due date + time render as distinct task blocks on the grid
    const todayTaskBlock = screen.getByRole('button', { name: /Enviar propuesta final/ });
    expect(todayTaskBlock).toHaveAttribute('data-item-kind', 'task');
    expect(todayTaskBlock).toHaveTextContent('09:00');

    const tomorrowTaskBlock = screen.getByRole('button', { name: /Confirmar logística/ });
    expect(tomorrowTaskBlock).toHaveAttribute('data-item-kind', 'task');
    expect(tomorrowTaskBlock).toHaveTextContent('16:30');

    // Tasks without dueTime do not clutter the hourly grid
    expect(screen.queryByText('Tarea sin horario')).not.toBeInTheDocument();

    // Clicking the scheduled task opens the inline dock and lets the user toggle completion
    fireEvent.click(todayTaskBlock);
    const taskDock = screen.getByTestId('calendar-event-dock');
    expect(within(taskDock).getByText('Incluir cronograma actualizado')).toBeInTheDocument();
    fireEvent.click(within(taskDock).getByRole('button', { name: 'Marcar como hecha' }));
    expect(screen.getByRole('button', { name: /Enviar propuesta final/ })).toHaveAttribute(
      'data-done',
      'true',
    );
  });

  it('persists events per user in localStorage under React StrictMode with zero duplicate entries', async () => {
    const firstRender = await renderCalendarWorkspace({ strictMode: true });

    // Create event via circular + button inside StrictMode
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo evento' }));
    const dock = screen.getByTestId('calendar-event-dock');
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
});
