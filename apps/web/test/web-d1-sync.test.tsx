import type {
  ApiTask,
  AuthUser,
  CalendarEvent,
  CedarApiClient,
  InMindItem,
  Subtask,
} from '@cedar/api-client';
import type { CreditSummary, SyncHintEvent } from '@cedar/domain';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type WorkspaceCalendarEvent,
  readStoredWorkspaceEvents,
  useWorkspaceEvents,
} from '../src/features/calendar/useWorkspaceEvents';
import {
  IN_MIND_SYNC_EVENT,
  readStoredInMindItems,
  useInMindItems,
} from '../src/features/notes/useInMindItems';
import {
  type WorkspaceTaskItem,
  readStoredWorkspaceTasks,
  useWorkspaceTasks,
} from '../src/features/notes/useWorkspaceTasks';
import {
  AuthProvider,
  SYNC_OWNER_STORAGE_KEY,
  clearWorkspaceCachesForUser,
  useAuth,
  useOptionalAuth,
} from '../src/lib/auth-context';
import {
  ClientsProvider,
  LIVE_HINT_EVENT_NAME,
  type SyncWebSocketLike,
  buildSyncWebSocketUrl,
  connectSyncWebSocket,
  createWebSyncEngine,
  resetWebClients,
  useOptionalClients,
} from '../src/lib/clients';

const TEST_USER: AuthUser = {
  id: 'user-sync-1',
  email: 'alex@example.com',
  name: 'Alex Rivera',
  emailVerified: true,
  image: null,
};

const TEST_CREDITS: CreditSummary = {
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

class FakeWebSocket implements SyncWebSocketLike {
  readonly url: string;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }

  triggerMessage(data: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }

  close(): void {
    this.readyState = 3;
  }
}

function makeApiSubtask(overrides: Partial<Subtask> = {}): Subtask {
  return {
    id: 'srv-sub-1',
    taskId: 'srv-task-1',
    userId: TEST_USER.id,
    title: 'Verify draft',
    completed: false,
    sortOrder: 0,
    version: 1,
    syncSeq: 1,
    createdAt: '2026-12-09T08:00:00.000Z',
    updatedAt: '2026-12-09T08:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

function makeApiTask(overrides: Partial<ApiTask> = {}): ApiTask {
  return {
    id: 'srv-task-1',
    userId: TEST_USER.id,
    title: 'Prepare release checklist',
    description: 'Review milestones before deploy',
    status: 'todo',
    priority: 'high',
    dueAt: '2026-12-10T15:30:00.000Z',
    scheduledStartAt: null,
    scheduledEndAt: null,
    estimatedMinutes: null,
    sourceNoteId: 'note-42',
    sourceQuote: 'Finalize release checklist',
    embeddedNote: 'Detailed rollout notes',
    sortOrder: 0,
    completedAt: null,
    subtasks: [makeApiSubtask()],
    archived: false,
    version: 1,
    syncSeq: 2,
    createdAt: '2026-12-09T08:00:00.000Z',
    updatedAt: '2026-12-09T08:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

function makeApiCalendarEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  const start = new Date(2026, 11, 10, 14, 30, 0, 0);
  const end = new Date(start.getTime() + 90 * 60_000);
  return {
    id: 'srv-evt-1',
    userId: TEST_USER.id,
    title: 'Architecture sync',
    description: 'Walk through persistence plan',
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    allDay: false,
    timezone: 'UTC',
    location: 'North Room',
    status: 'confirmed',
    syncStatus: 'local_only',
    providerId: null,
    externalCalendarId: null,
    externalEventId: null,
    externalEtag: null,
    recurrenceRule: null,
    sourceNoteId: null,
    sourceQuote: null,
    reminderMinutesBefore: 15,
    version: 1,
    syncSeq: 3,
    createdAt: '2026-12-09T09:00:00.000Z',
    updatedAt: '2026-12-09T09:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

function makeApiInMindItem(overrides: Partial<InMindItem> = {}): InMindItem {
  return {
    id: 'srv-inmind-1',
    userId: TEST_USER.id,
    title: 'Compare backup retention tiers',
    context: 'Check cold storage options',
    status: 'active',
    nudgeIntervalDays: 4,
    nextNudgeAt: '2026-12-13T12:00:00.000Z',
    nudgeCount: 1,
    ignoredNudgeCount: 0,
    sourceNoteId: 'note-9',
    sourceQuote: 'Evaluate backup retention',
    version: 1,
    syncSeq: 4,
    createdAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T10:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

interface MockApiControllers {
  readonly apiClient: CedarApiClient;
  readonly tasksList: ReturnType<typeof vi.fn>;
  readonly tasksCreate: ReturnType<typeof vi.fn>;
  readonly tasksUpdate: ReturnType<typeof vi.fn>;
  readonly tasksDelete: ReturnType<typeof vi.fn>;
  readonly tasksAddSubtask: ReturnType<typeof vi.fn>;
  readonly tasksUpdateSubtask: ReturnType<typeof vi.fn>;
  readonly eventsList: ReturnType<typeof vi.fn>;
  readonly eventsCreate: ReturnType<typeof vi.fn>;
  readonly eventsUpdate: ReturnType<typeof vi.fn>;
  readonly eventsDelete: ReturnType<typeof vi.fn>;
  readonly inMindList: ReturnType<typeof vi.fn>;
  readonly inMindCreate: ReturnType<typeof vi.fn>;
  readonly inMindScheduleToday: ReturnType<typeof vi.fn>;
  readonly inMindSnooze: ReturnType<typeof vi.fn>;
  readonly inMindComplete: ReturnType<typeof vi.fn>;
  readonly inMindDelete: ReturnType<typeof vi.fn>;
}

function createMockApiClient(authenticated = true): MockApiControllers {
  const tasksList = vi.fn(async () => ({ tasks: [] as ApiTask[] }));
  const tasksCreate = vi.fn(async (input: { title: string }) =>
    makeApiTask({ id: 'srv-task-created', title: input.title, subtasks: [] }),
  );
  const tasksUpdate = vi.fn(async (taskId: string, patch: Record<string, unknown>) =>
    makeApiTask({
      id: taskId,
      title: typeof patch.title === 'string' ? patch.title : 'Prepare release checklist',
      status:
        patch.status === 'done' || patch.status === 'in_progress' || patch.status === 'todo'
          ? patch.status
          : 'todo',
      archived: typeof patch.archived === 'boolean' ? patch.archived : false,
      version: 2,
    }),
  );
  const tasksDelete = vi.fn(async (taskId: string) => ({ id: taskId, deleted: true }));
  const tasksAddSubtask = vi.fn(async (taskId: string, input: string | { title: string }) =>
    makeApiSubtask({
      id: 'srv-sub-created',
      taskId,
      title: typeof input === 'string' ? input : input.title,
    }),
  );
  const tasksUpdateSubtask = vi.fn(
    async (taskId: string, subtaskId: string, patch: { completed?: boolean }) =>
      makeApiSubtask({
        id: subtaskId,
        taskId,
        completed: Boolean(patch.completed),
        version: 2,
      }),
  );

  const eventsList = vi.fn(async () => ({ events: [] as CalendarEvent[] }));
  const eventsCreate = vi.fn(
    async (input: {
      title: string;
      startAt: string;
      endAt: string;
      description?: string | null;
      location?: string | null;
    }) =>
      makeApiCalendarEvent({
        id: 'srv-evt-created',
        title: input.title,
        startAt: input.startAt,
        endAt: input.endAt,
        description: input.description ?? null,
        location: input.location ?? null,
      }),
  );
  const eventsUpdate = vi.fn(async (eventId: string, patch: Record<string, unknown>) =>
    makeApiCalendarEvent({
      id: eventId,
      title: typeof patch.title === 'string' ? patch.title : 'Architecture sync',
      location:
        typeof patch.location === 'string' || patch.location === null
          ? (patch.location as string | null)
          : 'North Room',
      version: 2,
    }),
  );
  const eventsDelete = vi.fn(async (eventId: string) => ({ id: eventId, deleted: true }));

  const inMindList = vi.fn(async () => ({ items: [] as InMindItem[] }));
  const inMindCreate = vi.fn(async (input: { title: string; context?: string | null }) =>
    makeApiInMindItem({
      id: 'srv-inmind-created',
      title: input.title,
      context: input.context ?? null,
    }),
  );
  const inMindScheduleToday = vi.fn(async (itemId: string) => ({
    item: makeApiInMindItem({ id: itemId, status: 'scheduled', version: 2 }),
    task: makeApiTask({ id: 'srv-task-from-inmind', title: 'Scheduled from in-mind', syncSeq: 99 }),
  }));
  const inMindSnooze = vi.fn(async (itemId: string, input?: { days?: number }) =>
    makeApiInMindItem({
      id: itemId,
      status: 'snoozed',
      nudgeIntervalDays: input?.days ?? 5,
      version: 2,
    }),
  );
  const inMindComplete = vi.fn(async (itemId: string) =>
    makeApiInMindItem({ id: itemId, status: 'done', version: 2 }),
  );
  const inMindDelete = vi.fn(async (itemId: string) => ({ id: itemId, deleted: true }));

  const apiClient = {
    baseUrl: 'https://api.example.com',
    auth: {
      getSession: vi.fn(async () =>
        authenticated
          ? {
              session: {
                id: 'sess-sync-1',
                userId: TEST_USER.id,
                expiresAt: '2026-12-20T00:00:00.000Z',
              },
              user: TEST_USER,
            }
          : null,
      ),
      signOut: vi.fn(async () => ({ success: true })),
    },
    credits: {
      getSummary: vi.fn(async () => TEST_CREDITS),
    },
    sync: {
      push: vi.fn(async () => ({
        serverSeq: 1,
        serverTime: '2026-12-09T12:00:00.000Z',
        results: [],
      })),
      pull: vi.fn(async () => ({
        cursor: 0,
        nextCursor: 0,
        hasMore: false,
        serverTime: '2026-12-09T12:00:00.000Z',
        changes: [],
      })),
    },
    attachments: {
      presign: vi.fn(),
      uploadToPresignedUrl: vi.fn(),
      confirm: vi.fn(),
      getContentUrl: vi.fn((id: string) => `https://api.example.com/v1/attachments/${id}/content`),
      remove: vi.fn(),
    },
    tasks: {
      list: tasksList,
      create: tasksCreate,
      update: tasksUpdate,
      delete: tasksDelete,
      addSubtask: tasksAddSubtask,
      updateSubtask: tasksUpdateSubtask,
    },
    calendar: {
      listEvents: eventsList,
      createEvent: eventsCreate,
      updateEvent: eventsUpdate,
      deleteEvent: eventsDelete,
    },
    inMind: {
      list: inMindList,
      create: inMindCreate,
      update: vi.fn(),
      scheduleToday: inMindScheduleToday,
      snooze: inMindSnooze,
      complete: inMindComplete,
      delete: inMindDelete,
    },
  } as unknown as CedarApiClient;

  return {
    apiClient,
    tasksList,
    tasksCreate,
    tasksUpdate,
    tasksDelete,
    tasksAddSubtask,
    tasksUpdateSubtask,
    eventsList,
    eventsCreate,
    eventsUpdate,
    eventsDelete,
    inMindList,
    inMindCreate,
    inMindScheduleToday,
    inMindSnooze,
    inMindComplete,
    inMindDelete,
  };
}

function renderWithAuth(apiClient: CedarApiClient, children: ReactNode, strictMode = false) {
  const syncEngine = createWebSyncEngine(apiClient, new InMemorySyncStorage());
  const tree = (
    <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
      <AuthProvider syncWebSocket={false}>{children}</AuthProvider>
    </ClientsProvider>
  );
  return render(strictMode ? <StrictMode>{tree}</StrictMode> : tree);
}

describe('Same-origin WebSocket URL resolution, live hints, and optional context hooks', () => {
  const originalLocation = window.location;

  beforeEach(() => {
    window.localStorage.clear();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: originalLocation,
    });
    vi.restoreAllMocks();
  });

  it('resolves same-origin ws/wss URLs cleanly when baseUrl is empty and dispatches cedar-live-hint for SYNC_HINT and NOTIFICATION', () => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: new URL('https://app.example.com/notes/42?tab=active'),
    });

    expect(buildSyncWebSocketUrl('')).toBe('wss://app.example.com/v1/sync/ws');
    expect(buildSyncWebSocketUrl('', 'tab-a')).toBe(
      'wss://app.example.com/v1/sync/ws?clientId=tab-a',
    );

    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: new URL('http://localhost:5173/calendar'),
    });

    const sockets: FakeWebSocket[] = [];
    const syncHints: SyncHintEvent[] = [];
    const liveHintEvents: unknown[] = [];

    const onLiveHint = (event: Event) => {
      liveHintEvents.push((event as CustomEvent).detail);
    };
    window.addEventListener(LIVE_HINT_EVENT_NAME, onLiveHint);

    try {
      const handle = connectSyncWebSocket(
        '',
        (hint) => {
          syncHints.push(hint);
        },
        {
          isOnline: () => true,
          webSocketFactory: (url) => {
            const ws = new FakeWebSocket(url);
            sockets.push(ws);
            return ws;
          },
        },
      );

      expect(handle.url).toBe('ws://localhost:5173/v1/sync/ws');
      expect(sockets[0]?.url).toBe('ws://localhost:5173/v1/sync/ws');

      sockets[0]?.triggerOpen();
      sockets[0]?.triggerMessage(
        JSON.stringify({ type: 'SYNC_HINT', seq: 7, entityType: 'task', entityId: 'task-1' }),
      );
      sockets[0]?.triggerMessage(
        JSON.stringify({ type: 'NOTIFICATION', notificationId: 'notif-99' }),
      );
      sockets[0]?.triggerMessage(JSON.stringify({ type: 'IGNORED_FRAME', foo: 'bar' }));

      expect(syncHints).toEqual([
        { type: 'SYNC_HINT', seq: 7, entityType: 'task', entityId: 'task-1' },
      ]);
      expect(liveHintEvents).toEqual([
        { type: 'SYNC_HINT', seq: 7, entityType: 'task', entityId: 'task-1' },
        { type: 'NOTIFICATION', notificationId: 'notif-99' },
      ]);

      handle.close();
    } finally {
      window.removeEventListener(LIVE_HINT_EVENT_NAME, onLiveHint);
    }
  });

  it('returns null from useOptionalClients and useOptionalAuth outside providers without throwing', () => {
    function StandaloneProbe(): ReactNode {
      const clients = useOptionalClients();
      const auth = useOptionalAuth();
      return (
        <div>
          <span data-testid="opt-clients">{clients === null ? 'null' : 'present'}</span>
          <span data-testid="opt-auth">{auth === null ? 'null' : 'present'}</span>
        </div>
      );
    }

    render(<StandaloneProbe />);
    expect(screen.getByTestId('opt-clients')).toHaveTextContent('null');
    expect(screen.getByTestId('opt-auth')).toHaveTextContent('null');
  });

  it('clears authenticated workspace caches on sign-out while preserving local guest demo caches', async () => {
    window.localStorage.setItem(SYNC_OWNER_STORAGE_KEY, TEST_USER.id);
    window.localStorage.setItem('cedar-workspace-tasks-v1:user-sync-1', '[{"id":"t1"}]');
    window.localStorage.setItem('cedar-workspace-events-v1:user-sync-1', '[{"id":"e1"}]');
    window.localStorage.setItem('cedar-workspace-inmind-v1:user-sync-1', '[{"id":"m1"}]');
    window.localStorage.setItem('cedar-workspace-tasks-v1:local', '[{"id":"guest-t1"}]');
    window.localStorage.setItem('cedar-workspace-events-v1:local', '[{"id":"guest-e1"}]');
    window.localStorage.setItem('cedar-workspace-inmind-v1:local', '[{"id":"guest-m1"}]');

    // Explicitly passing 'local' must never erase guest demo data
    clearWorkspaceCachesForUser('local');
    expect(window.localStorage.getItem('cedar-workspace-tasks-v1:local')).not.toBeNull();

    // Calling with no argument clears all non-local cached users while preserving 'local'
    window.localStorage.setItem('cedar-workspace-tasks-v1:user-stale', '[{"id":"stale"}]');
    clearWorkspaceCachesForUser();
    expect(window.localStorage.getItem('cedar-workspace-tasks-v1:user-stale')).toBeNull();
    expect(window.localStorage.getItem('cedar-workspace-tasks-v1:local')).toBe(
      '[{"id":"guest-t1"}]',
    );

    // Re-seed authenticated user caches before verifying signOut cleanup
    window.localStorage.setItem('cedar-workspace-tasks-v1:user-sync-1', '[{"id":"t1"}]');
    window.localStorage.setItem('cedar-workspace-events-v1:user-sync-1', '[{"id":"e1"}]');
    window.localStorage.setItem('cedar-workspace-inmind-v1:user-sync-1', '[{"id":"m1"}]');

    const mock = createMockApiClient(true);

    function SignOutHarness(): ReactNode {
      const auth = useAuth();
      return (
        <div>
          <span data-testid="auth-state">{auth.status}</span>
          <button type="button" onClick={() => void auth.signOut()}>
            sign-out
          </button>
        </div>
      );
    }

    renderWithAuth(mock.apiClient, <SignOutHarness />);

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('authenticated');
    });

    fireEvent.click(screen.getByText('sign-out'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('unauthenticated');
    });

    expect(window.localStorage.getItem('cedar-workspace-tasks-v1:user-sync-1')).toBeNull();
    expect(window.localStorage.getItem('cedar-workspace-events-v1:user-sync-1')).toBeNull();
    expect(window.localStorage.getItem('cedar-workspace-inmind-v1:user-sync-1')).toBeNull();
    expect(window.localStorage.getItem('cedar-workspace-tasks-v1:local')).toBe(
      '[{"id":"guest-t1"}]',
    );
    expect(window.localStorage.getItem('cedar-workspace-events-v1:local')).toBe(
      '[{"id":"guest-e1"}]',
    );
    expect(window.localStorage.getItem('cedar-workspace-inmind-v1:local')).toBe(
      '[{"id":"guest-m1"}]',
    );
  });
});

describe('useWorkspaceTasks D1 sync and guest fallback', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('hydrates from D1, maps fields/statuses, persists optimistic CRUD + subtasks, and refreshes on cedar-live-hint', async () => {
    const mock = createMockApiClient(true);
    let currentServerTasks: ApiTask[] = [
      makeApiTask({
        id: 'srv-task-1',
        title: 'Hydrated todo task',
        status: 'todo',
        archived: false,
      }),
      makeApiTask({
        id: 'srv-task-archived',
        title: 'Dismissed historical task',
        status: 'dismissed',
        archived: false,
        subtasks: [],
      }),
    ];
    mock.tasksList.mockImplementation(async () => ({ tasks: currentServerTasks }));

    const latestApiBox: { current: ReturnType<typeof useWorkspaceTasks> | null } = {
      current: null,
    };
    const latestCreatedBox: { current: WorkspaceTaskItem | null } = { current: null };

    function TasksHarness(): ReactNode {
      const auth = useOptionalAuth();
      const userId = auth?.user?.id ?? 'local';
      const result = useWorkspaceTasks(userId);
      latestApiBox.current = result;

      return (
        <div>
          <span data-testid="active-count">{result.tasks.length}</span>
          <span data-testid="archived-count">{result.archivedTasks.length}</span>
          <span data-testid="task-titles">{result.tasks.map((t) => t.title).join('|')}</span>
          <button
            type="button"
            onClick={() => {
              latestCreatedBox.current = result.addTask({
                title: 'New optimistic task',
                notes: 'Embedded context',
                noteId: 'note-7',
                priority: 'medium',
                dueLabel: 'Hoy',
                dueTime: '14:00',
              });
            }}
          >
            add-task
          </button>
          <button
            type="button"
            onClick={() => {
              result.toggleTaskDone('srv-task-1');
            }}
          >
            toggle-first
          </button>
          <button
            type="button"
            onClick={() => {
              result.addSubtask('srv-task-1', 'Ship changelog');
            }}
          >
            add-subtask
          </button>
          <button
            type="button"
            onClick={() => {
              result.toggleSubtask('srv-task-1', 'srv-sub-1');
            }}
          >
            toggle-subtask
          </button>
          <button
            type="button"
            onClick={() => {
              result.deleteTask('srv-task-1');
            }}
          >
            delete-first
          </button>
        </div>
      );
    }

    renderWithAuth(mock.apiClient, <TasksHarness />);

    await waitFor(() => {
      expect(mock.tasksList).toHaveBeenCalledWith({ includeArchived: true, limit: 100 });
      expect(screen.getByTestId('active-count')).toHaveTextContent('1');
      expect(screen.getByTestId('archived-count')).toHaveTextContent('1');
    });

    const hydrated = latestApiBox.current?.tasks[0];
    expect(hydrated).toMatchObject({
      id: 'srv-task-1',
      title: 'Hydrated todo task',
      status: 'pending',
      notes: 'Detailed rollout notes',
      noteId: 'note-42',
      sourceQuote: 'Finalize release checklist',
      archived: false,
    });
    expect(hydrated?.dueLabel).not.toBeNull();
    expect(hydrated?.subtasks).toEqual([
      { id: 'srv-sub-1', title: 'Verify draft', completed: false },
    ]);
    expect(latestApiBox.current?.archivedTasks[0]?.archived).toBe(true);

    // Optimistic create + server ID reconciliation
    fireEvent.click(screen.getByText('add-task'));
    expect(latestCreatedBox.current?.title).toBe('New optimistic task');
    expect(screen.getByTestId('active-count')).toHaveTextContent('2');

    await waitFor(() => {
      expect(mock.tasksCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'New optimistic task',
          status: 'todo',
          embeddedNote: 'Embedded context',
          sourceNoteId: 'note-7',
          priority: 'medium',
        }),
      );
      expect(latestApiBox.current?.tasks.some((t) => t.id === 'srv-task-created')).toBe(true);
    });

    // Optimistic toggle done -> PATCH with status: 'done'
    fireEvent.click(screen.getByText('toggle-first'));
    await waitFor(() => {
      expect(mock.tasksUpdate).toHaveBeenCalledWith(
        'srv-task-1',
        expect.objectContaining({ status: 'done' }),
      );
    });

    // Subtask add + toggle
    fireEvent.click(screen.getByText('add-subtask'));
    await waitFor(() => {
      expect(mock.tasksAddSubtask).toHaveBeenCalledWith('srv-task-1', {
        title: 'Ship changelog',
        completed: false,
      });
    });

    fireEvent.click(screen.getByText('toggle-subtask'));
    await waitFor(() => {
      expect(mock.tasksUpdateSubtask).toHaveBeenCalledWith('srv-task-1', 'srv-sub-1', {
        completed: true,
      });
    });

    // Optimistic delete
    fireEvent.click(screen.getByText('delete-first'));
    await waitFor(() => {
      expect(mock.tasksDelete).toHaveBeenCalledWith('srv-task-1');
    });
    expect(latestApiBox.current?.tasks.some((t) => t.id === 'srv-task-1')).toBe(false);

    // Live hint triggers fresh D1 hydration
    currentServerTasks = [
      makeApiTask({
        id: 'srv-task-remote',
        title: 'Synced from another device',
        status: 'in_progress',
        subtasks: [],
      }),
    ];
    act(() => {
      window.dispatchEvent(
        new CustomEvent(LIVE_HINT_EVENT_NAME, {
          detail: { type: 'SYNC_HINT', seq: 25, entityType: 'task' },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('task-titles')).toHaveTextContent('Synced from another device');
    });
    expect(latestApiBox.current?.tasks[0]?.status).toBe('in_progress');
  });

  it('falls back cleanly to localStorage in guest/standalone mode with zero API calls', () => {
    function GuestTasksHarness(): ReactNode {
      const { tasks, addTask } = useWorkspaceTasks('local');
      return (
        <div>
          <span data-testid="guest-task-count">{tasks.length}</span>
          <button type="button" onClick={() => addTask({ title: 'Offline guest task' })}>
            add-guest-task
          </button>
        </div>
      );
    }

    render(
      <StrictMode>
        <GuestTasksHarness />
      </StrictMode>,
    );

    fireEvent.click(screen.getByText('add-guest-task'));
    expect(screen.getByTestId('guest-task-count')).toHaveTextContent('1');
    expect(readStoredWorkspaceTasks('local')).toHaveLength(1);
    expect(readStoredWorkspaceTasks('local')[0]?.title).toBe('Offline guest task');
  });

  it('paginates tasks across multiple pages via nextCursor, tags hydration sync events with sourceId, and preserves cleared priority', async () => {
    const mock = createMockApiClient(true);
    mock.tasksList.mockImplementation(
      async (params?: { includeArchived?: boolean; limit?: number; cursor?: string }) => {
        if (!params?.cursor) {
          return {
            tasks: [makeApiTask({ id: 'srv-task-p1', title: 'Page 1 task', priority: 'high' })],
            nextCursor: 'cursor-page-2',
            hasMore: true,
          };
        }
        return {
          tasks: [
            makeApiTask({ id: 'srv-task-p2', title: 'Page 2 task', priority: 'low', subtasks: [] }),
          ],
          nextCursor: null,
          hasMore: false,
        };
      },
    );

    const syncEventSourceIds: Array<symbol | undefined> = [];
    const onTaskSync = (event: Event) => {
      syncEventSourceIds.push((event as CustomEvent<{ sourceId?: symbol }>).detail?.sourceId);
    };
    window.addEventListener('cedar-workspace-tasks-updated', onTaskSync);

    let latestTasks: readonly WorkspaceTaskItem[] = [];
    let updateTaskFn: ((id: string, patch: { priority?: null }) => void) | null = null;

    function PaginatedTasksHarness(): ReactNode {
      const auth = useOptionalAuth();
      const userId = auth?.user?.id ?? 'local';
      const hook = useWorkspaceTasks(userId);
      latestTasks = hook.tasks;
      updateTaskFn = hook.updateTask;

      return (
        <div>
          <span data-testid="paged-count">{hook.tasks.length}</span>
          <span data-testid="paged-p1-priority">
            {hook.tasks.find((t) => t.id === 'srv-task-p1')?.priority ?? 'none'}
          </span>
        </div>
      );
    }

    try {
      renderWithAuth(mock.apiClient, <PaginatedTasksHarness />);

      await waitFor(() => {
        expect(screen.getByTestId('paged-count')).toHaveTextContent('2');
      });

      expect(mock.tasksList).toHaveBeenNthCalledWith(1, { includeArchived: true, limit: 100 });
      expect(mock.tasksList).toHaveBeenNthCalledWith(2, {
        includeArchived: true,
        limit: 100,
        cursor: 'cursor-page-2',
      });
      expect(latestTasks.map((t) => t.id)).toEqual(['srv-task-p1', 'srv-task-p2']);
      expect(syncEventSourceIds.length).toBeGreaterThanOrEqual(1);
      expect(typeof syncEventSourceIds[0]).toBe('symbol');

      // Clearing priority to null stays null locally without firing an invalid PATCH that reverts it
      act(() => {
        updateTaskFn?.('srv-task-p1', { priority: null });
      });
      expect(screen.getByTestId('paged-p1-priority')).toHaveTextContent('none');
      expect(mock.tasksUpdate).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('cedar-workspace-tasks-updated', onTaskSync);
    }
  });
});

describe('useWorkspaceEvents D1 sync and guest fallback', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('hydrates active D1 events (excluding cancelled), persists optimistic CRUD, and refreshes on calendar_event live-hint', async () => {
    const mock = createMockApiClient(true);
    let currentServerEvents: CalendarEvent[] = [
      makeApiCalendarEvent({ id: 'srv-evt-1', title: 'Architecture sync', status: 'confirmed' }),
      makeApiCalendarEvent({
        id: 'srv-evt-cancelled',
        title: 'Cancelled sync',
        status: 'cancelled',
      }),
    ];
    mock.eventsList.mockImplementation(async () => ({ events: currentServerEvents }));

    let latestEvents: readonly WorkspaceCalendarEvent[] = [];

    function EventsHarness(): ReactNode {
      const auth = useOptionalAuth();
      const userId = auth?.user?.id ?? 'local';
      const { events, addEvent, updateEvent, deleteEvent } = useWorkspaceEvents(userId);
      latestEvents = events;

      return (
        <div>
          <span data-testid="events-count">{events.length}</span>
          <span data-testid="events-titles">{events.map((e) => e.title).join('|')}</span>
          <button
            type="button"
            onClick={() => {
              addEvent({
                title: 'Deep work block',
                dateIso: '2026-12-11',
                startHour: 9,
                startMinute: 15,
                durationMinutes: 60,
                location: 'Studio',
                notes: 'No meetings',
              });
            }}
          >
            add-event
          </button>
          <button
            type="button"
            onClick={() => {
              updateEvent('srv-evt-1', { title: 'Architecture sync v2', location: 'South Room' });
            }}
          >
            update-event
          </button>
          <button
            type="button"
            onClick={() => {
              deleteEvent('srv-evt-1');
            }}
          >
            delete-event
          </button>
        </div>
      );
    }

    renderWithAuth(mock.apiClient, <EventsHarness />);

    await waitFor(() => {
      expect(mock.eventsList).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('events-count')).toHaveTextContent('1');
    });

    expect(latestEvents[0]).toMatchObject({
      id: 'srv-evt-1',
      title: 'Architecture sync',
      dateIso: '2026-12-10',
      startHour: 14,
      startMinute: 30,
      durationMinutes: 90,
      location: 'North Room',
      notes: 'Walk through persistence plan',
    });

    // Optimistic create + server ID reconciliation
    fireEvent.click(screen.getByText('add-event'));
    expect(screen.getByTestId('events-count')).toHaveTextContent('2');

    await waitFor(() => {
      expect(mock.eventsCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Deep work block',
          location: 'Studio',
          description: 'No meetings',
          status: 'confirmed',
        }),
      );
      expect(latestEvents.some((e) => e.id === 'srv-evt-created')).toBe(true);
    });

    // Optimistic update
    fireEvent.click(screen.getByText('update-event'));
    await waitFor(() => {
      expect(mock.eventsUpdate).toHaveBeenCalledWith(
        'srv-evt-1',
        expect.objectContaining({
          title: 'Architecture sync v2',
          location: 'South Room',
        }),
      );
    });

    // Optimistic delete
    fireEvent.click(screen.getByText('delete-event'));
    await waitFor(() => {
      expect(mock.eventsDelete).toHaveBeenCalledWith('srv-evt-1');
    });
    expect(latestEvents.some((e) => e.id === 'srv-evt-1')).toBe(false);

    // Live hint refreshes calendar events
    currentServerEvents = [
      makeApiCalendarEvent({ id: 'srv-evt-live', title: 'Remote calendar block' }),
    ];
    act(() => {
      window.dispatchEvent(
        new CustomEvent(LIVE_HINT_EVENT_NAME, {
          detail: { type: 'SYNC_HINT', seq: 31, entityType: 'calendar_event' },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('events-titles')).toHaveTextContent('Remote calendar block');
    });
  });

  it('persists guest calendar events strictly in localStorage without API calls', () => {
    function GuestEventsHarness(): ReactNode {
      const { events, addEvent } = useWorkspaceEvents('local');
      return (
        <div>
          <span data-testid="guest-evt-count">{events.length}</span>
          <button
            type="button"
            onClick={() =>
              addEvent({ title: 'Local focus hour', dateIso: '2026-12-12', startHour: 10 })
            }
          >
            add-guest-evt
          </button>
        </div>
      );
    }

    render(
      <StrictMode>
        <GuestEventsHarness />
      </StrictMode>,
    );

    fireEvent.click(screen.getByText('add-guest-evt'));
    expect(screen.getByTestId('guest-evt-count')).toHaveTextContent('1');
    expect(readStoredWorkspaceEvents('local')).toHaveLength(1);
    expect(readStoredWorkspaceEvents('local')[0]?.title).toBe('Local focus hour');
  });
});

describe('useInMindItems D1 sync and guest fallback', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('hydrates open in-mind items from D1 and persists create, snooze, scheduleToday, complete, and delete', async () => {
    const mock = createMockApiClient(true);
    let currentServerItems: InMindItem[] = [
      makeApiInMindItem({ id: 'srv-inmind-1', title: 'Compare backup retention tiers' }),
      makeApiInMindItem({ id: 'srv-inmind-2', title: 'Organize archive taxonomy' }),
      makeApiInMindItem({ id: 'srv-inmind-3', title: 'Review quarterly budget' }),
    ];
    mock.inMindList.mockImplementation(async () => ({ items: currentServerItems }));

    const emittedLiveHints: unknown[] = [];
    const onLiveHint = (event: Event) => {
      emittedLiveHints.push((event as CustomEvent).detail);
    };
    window.addEventListener(LIVE_HINT_EVENT_NAME, onLiveHint);

    const inMindSyncSourceIds: Array<symbol | undefined> = [];
    const onInMindHydrateSync = (event: Event) => {
      inMindSyncSourceIds.push((event as CustomEvent<{ sourceId?: symbol }>).detail?.sourceId);
    };
    window.addEventListener(IN_MIND_SYNC_EVENT, onInMindHydrateSync);

    function InMindHarness(): ReactNode {
      const auth = useOptionalAuth();
      const userId = auth?.user?.id ?? 'local';
      const { items, isLoading, addItem, scheduleToday, snoozeItem, completeItem, deleteItem } =
        useInMindItems(userId);

      return (
        <div>
          <span data-testid="inmind-loading">{String(isLoading)}</span>
          <span data-testid="inmind-count">{items.length}</span>
          <span data-testid="inmind-titles">
            {items.map((item) => `${item.id}:${item.title}:${item.status}`).join('|')}
          </span>
          <button
            type="button"
            onClick={() => {
              addItem({
                title: 'Draft onboarding checklist',
                context: 'Keep it concise',
                nudgeIntervalDays: 5,
              });
            }}
          >
            add-inmind
          </button>
          <button type="button" onClick={() => void snoozeItem('srv-inmind-1', 7)}>
            snooze-1
          </button>
          <button
            type="button"
            onClick={() => void scheduleToday('srv-inmind-1', '2026-12-10T18:00:00.000Z')}
          >
            schedule-1
          </button>
          <button type="button" onClick={() => void completeItem('srv-inmind-2')}>
            complete-2
          </button>
          <button type="button" onClick={() => void deleteItem('srv-inmind-3')}>
            delete-3
          </button>
        </div>
      );
    }

    try {
      renderWithAuth(mock.apiClient, <InMindHarness />);

      await waitFor(() => {
        expect(mock.inMindList).toHaveBeenCalledWith({ status: 'open' });
        expect(screen.getByTestId('inmind-count')).toHaveTextContent('3');
      });
      expect(inMindSyncSourceIds.length).toBeGreaterThanOrEqual(1);
      expect(typeof inMindSyncSourceIds[0]).toBe('symbol');

      // Optimistic create + server ID reconciliation
      fireEvent.click(screen.getByText('add-inmind'));
      expect(screen.getByTestId('inmind-count')).toHaveTextContent('4');

      await waitFor(() => {
        expect(mock.inMindCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            title: 'Draft onboarding checklist',
            context: 'Keep it concise',
            nudgeIntervalDays: 5,
          }),
        );
        expect(screen.getByTestId('inmind-titles')).toHaveTextContent('srv-inmind-created');
      });

      // Snooze item -> status becomes snoozed
      fireEvent.click(screen.getByText('snooze-1'));
      await waitFor(() => {
        expect(mock.inMindSnooze).toHaveBeenCalledWith('srv-inmind-1', { days: 7 });
        expect(screen.getByTestId('inmind-titles')).toHaveTextContent(
          'srv-inmind-1:Compare backup retention tiers:snoozed',
        );
      });

      // Schedule today -> removes from open items & notifies task sync hint
      fireEvent.click(screen.getByText('schedule-1'));
      await waitFor(() => {
        expect(mock.inMindScheduleToday).toHaveBeenCalledWith('srv-inmind-1', {
          dueAt: '2026-12-10T18:00:00.000Z',
        });
      });
      expect(screen.getByTestId('inmind-titles')).not.toHaveTextContent('srv-inmind-1:');
      expect(emittedLiveHints).toContainEqual(
        expect.objectContaining({
          type: 'SYNC_HINT',
          entityType: 'task',
          entityId: 'srv-task-from-inmind',
        }),
      );

      // Complete item
      fireEvent.click(screen.getByText('complete-2'));
      await waitFor(() => {
        expect(mock.inMindComplete).toHaveBeenCalledWith('srv-inmind-2');
      });
      expect(screen.getByTestId('inmind-titles')).not.toHaveTextContent('srv-inmind-2:');

      // Delete item
      fireEvent.click(screen.getByText('delete-3'));
      await waitFor(() => {
        expect(mock.inMindDelete).toHaveBeenCalledWith('srv-inmind-3');
      });
      expect(screen.getByTestId('inmind-titles')).not.toHaveTextContent('srv-inmind-3:');

      // Live hint for in_mind triggers D1 refresh
      currentServerItems = [
        makeApiInMindItem({ id: 'srv-inmind-live', title: 'Synced remote idea' }),
      ];
      act(() => {
        window.dispatchEvent(
          new CustomEvent(LIVE_HINT_EVENT_NAME, {
            detail: { type: 'SYNC_HINT', seq: 40, entityType: 'in_mind' },
          }),
        );
      });

      await waitFor(() => {
        expect(screen.getByTestId('inmind-titles')).toHaveTextContent('Synced remote idea');
      });
    } finally {
      window.removeEventListener(LIVE_HINT_EVENT_NAME, onLiveHint);
      window.removeEventListener(IN_MIND_SYNC_EVENT, onInMindHydrateSync);
    }
  });

  it('persists guest in-mind items in localStorage under StrictMode and syncs across sibling hooks via CustomEvent', async () => {
    const syncEvents: string[] = [];
    const onInMindSync = (event: Event) => {
      const detail = (event as CustomEvent<{ readonly key?: string }>).detail;
      if (detail?.key) {
        syncEvents.push(detail.key);
      }
    };
    window.addEventListener(IN_MIND_SYNC_EVENT, onInMindSync);

    function Writer(): ReactNode {
      const { addItem, snoozeItem, deleteItem, items } = useInMindItems('local');
      return (
        <div>
          <button
            type="button"
            onClick={() => addItem({ title: 'Explore offline search', nudgeIntervalDays: 2 })}
          >
            guest-add
          </button>
          <button
            type="button"
            onClick={() => {
              const first = items[0];
              if (first) {
                void snoozeItem(first.id, 5);
              }
            }}
          >
            guest-snooze
          </button>
          <button
            type="button"
            onClick={() => {
              const first = items[0];
              if (first) {
                void deleteItem(first.id);
              }
            }}
          >
            guest-delete
          </button>
        </div>
      );
    }

    function Reader(): ReactNode {
      const { items } = useInMindItems('local');
      return (
        <div>
          <span data-testid="reader-count">{items.length}</span>
          <span data-testid="reader-status">{items[0]?.status ?? 'empty'}</span>
        </div>
      );
    }

    try {
      render(
        <StrictMode>
          <Writer />
          <Reader />
        </StrictMode>,
      );

      fireEvent.click(screen.getByText('guest-add'));
      expect(screen.getByTestId('reader-count')).toHaveTextContent('1');
      expect(screen.getByTestId('reader-status')).toHaveTextContent('active');
      expect(readStoredInMindItems('local')).toHaveLength(1);
      expect(syncEvents).toContain('cedar-workspace-inmind-v1:local');

      fireEvent.click(screen.getByText('guest-snooze'));
      expect(screen.getByTestId('reader-status')).toHaveTextContent('snoozed');

      fireEvent.click(screen.getByText('guest-delete'));
      expect(screen.getByTestId('reader-count')).toHaveTextContent('0');
      expect(readStoredInMindItems('local')).toHaveLength(0);
    } finally {
      window.removeEventListener(IN_MIND_SYNC_EVENT, onInMindSync);
    }
  });

  it('retains optimistic tasks, events, and in-mind items silently when D1 calls fail offline', async () => {
    const mock = createMockApiClient(true);
    mock.tasksList.mockRejectedValue(new TypeError('Offline'));
    mock.tasksCreate.mockRejectedValue(new TypeError('Offline'));
    mock.eventsList.mockRejectedValue(new TypeError('Offline'));
    mock.eventsCreate.mockRejectedValue(new TypeError('Offline'));
    mock.inMindList.mockRejectedValue(new TypeError('Offline'));
    mock.inMindCreate.mockRejectedValue(new TypeError('Offline'));

    function OfflineHarness(): ReactNode {
      const auth = useOptionalAuth();
      const userId = auth?.user?.id ?? 'local';
      const tasksHook = useWorkspaceTasks(userId);
      const eventsHook = useWorkspaceEvents(userId);
      const inMindHook = useInMindItems(userId);

      return (
        <div>
          <span data-testid="offline-user">{userId}</span>
          <span data-testid="offline-tasks">{tasksHook.tasks.length}</span>
          <span data-testid="offline-events">{eventsHook.events.length}</span>
          <span data-testid="offline-inmind">{inMindHook.items.length}</span>
          <button type="button" onClick={() => tasksHook.addTask({ title: 'Offline task' })}>
            offline-task
          </button>
          <button
            type="button"
            onClick={() =>
              eventsHook.addEvent({ title: 'Offline event', dateIso: '2026-12-14', startHour: 11 })
            }
          >
            offline-event
          </button>
          <button type="button" onClick={() => inMindHook.addItem({ title: 'Offline idea' })}>
            offline-inmind
          </button>
        </div>
      );
    }

    renderWithAuth(mock.apiClient, <OfflineHarness />);

    await waitFor(() => {
      expect(screen.getByTestId('offline-user')).toHaveTextContent(TEST_USER.id);
    });

    fireEvent.click(screen.getByText('offline-task'));
    fireEvent.click(screen.getByText('offline-event'));
    fireEvent.click(screen.getByText('offline-inmind'));

    await waitFor(() => {
      expect(mock.tasksCreate).toHaveBeenCalledTimes(1);
      expect(mock.eventsCreate).toHaveBeenCalledTimes(1);
      expect(mock.inMindCreate).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByTestId('offline-tasks')).toHaveTextContent('1');
    expect(screen.getByTestId('offline-events')).toHaveTextContent('1');
    expect(screen.getByTestId('offline-inmind')).toHaveTextContent('1');
    expect(readStoredWorkspaceTasks(TEST_USER.id)).toHaveLength(1);
    expect(readStoredWorkspaceEvents(TEST_USER.id)).toHaveLength(1);
    expect(readStoredInMindItems(TEST_USER.id)).toHaveLength(1);
  });
});
