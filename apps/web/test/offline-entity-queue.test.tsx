import { type ApiTask, type CedarApiClient, CedarApiError, type Subtask } from '@cedar/api-client';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_HINT_EVENT_NAME } from '../src/lib/clients';
import {
  OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX,
  OFFLINE_ENTITY_QUEUE_SYNC_EVENT,
  discardFailedOfflineEntityMutations,
  enqueueOfflineEntityMutation,
  readOfflineEntityQueue,
  replayOfflineEntityQueue,
  retryFailedOfflineEntityMutations,
} from '../src/lib/offline-entity-queue';
import {
  hasPendingOfflineEntityMutations,
  readOfflineEntityQueueSnapshot,
  useOfflineEntityQueueSnapshot,
} from '../src/lib/offline-entity-queue-meta';
import { RouterProvider, useOptionalRouter } from '../src/lib/router';

const TEST_USER_ID = 'user-queue-hardening';

function makeApiTask(overrides: Partial<ApiTask> = {}): ApiTask {
  return {
    id: 'srv-task-1',
    userId: TEST_USER_ID,
    title: 'Sample task',
    description: null,
    status: 'todo',
    priority: 'medium',
    dueAt: null,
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
    createdAt: '2026-12-09T08:00:00.000Z',
    updatedAt: '2026-12-09T08:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

function makeApiSubtask(overrides: Partial<Subtask> = {}): Subtask {
  return {
    id: 'srv-sub-1',
    taskId: 'srv-task-1',
    userId: TEST_USER_ID,
    title: 'Sample subtask',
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

function createMockTaskApiClient() {
  const tasksCreate = vi.fn(async (input: { title: string }) =>
    makeApiTask({ id: 'srv-task-created', title: input.title }),
  );
  const tasksUpdate = vi.fn(async (taskId: string, patch: Record<string, unknown>) =>
    makeApiTask({
      id: taskId,
      title: typeof patch.title === 'string' ? patch.title : 'Sample task',
      status:
        patch.status === 'done' || patch.status === 'in_progress' || patch.status === 'todo'
          ? patch.status
          : 'todo',
      version: 2,
    }),
  );
  const tasksDelete = vi.fn(async (taskId: string) => ({ id: taskId, deleted: true }));
  const tasksAddSubtask = vi.fn(async (taskId: string, input: { title: string }) =>
    makeApiSubtask({ id: 'srv-sub-created', taskId, title: input.title }),
  );
  const tasksUpdateSubtask = vi.fn(
    async (taskId: string, subtaskId: string, patch: { title?: string; completed?: boolean }) =>
      makeApiSubtask({
        id: subtaskId,
        taskId,
        title: patch.title ?? 'Sample subtask',
        completed: Boolean(patch.completed),
        version: 2,
      }),
  );

  const apiClient = {
    tasks: {
      create: tasksCreate,
      update: tasksUpdate,
      delete: tasksDelete,
      addSubtask: tasksAddSubtask,
      updateSubtask: tasksUpdateSubtask,
    },
    sync: {
      push: vi.fn(async () => ({
        serverSeq: 1,
        serverTime: '2026-12-09T08:00:00.000Z',
        results: [],
      })),
    },
  } as unknown as CedarApiClient;

  return {
    apiClient,
    tasksCreate,
    tasksUpdate,
    tasksDelete,
    tasksAddSubtask,
    tasksUpdateSubtask,
  };
}

describe('offline-entity-queue hardening & offline-entity-queue-meta', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('prevents in-flight coalescing edit loss for task updates and subtask updates, and protects concurrent revision changes', async () => {
    const mock = createMockTaskApiClient();
    let resolveFirstUpdate!: (task: ApiTask) => void;
    const firstUpdatePromise = new Promise<ApiTask>((resolve) => {
      resolveFirstUpdate = resolve;
    });

    const receivedPatches: Array<Record<string, unknown>> = [];
    mock.tasksUpdate.mockImplementation(async (taskId: string, patch: Record<string, unknown>) => {
      receivedPatches.push({ ...patch });
      if (receivedPatches.length === 1) {
        return firstUpdatePromise;
      }
      return makeApiTask({ id: taskId, version: receivedPatches.length + 1 });
    });

    // Queue initial update and begin replay so it becomes in-flight
    enqueueOfflineEntityMutation(TEST_USER_ID, {
      domain: 'task',
      op: 'update',
      entityId: 'srv-task-1',
      patch: { title: 'Edit 1' },
    });
    const initialQueue = readOfflineEntityQueue(TEST_USER_ID);
    expect(initialQueue).toHaveLength(1);
    const inFlightId = initialQueue[0]?.id;

    const replayPromise = replayOfflineEntityQueue({
      userId: TEST_USER_ID,
      domain: 'task',
      apiClient: mock.apiClient,
    });

    await waitFor(() => {
      expect(mock.tasksUpdate).toHaveBeenCalledTimes(1);
    });

    // While entry #1 is in-flight, enqueue edit #2 -> MUST NOT coalesce into entry #1!
    enqueueOfflineEntityMutation(TEST_USER_ID, {
      domain: 'task',
      op: 'update',
      entityId: 'srv-task-1',
      patch: { status: 'done' },
    });
    const afterEdit2 = readOfflineEntityQueue(TEST_USER_ID);
    expect(afterEdit2).toHaveLength(2);
    expect(afterEdit2[0]?.id).toBe(inFlightId);
    expect(afterEdit2[0]?.op === 'update' && afterEdit2[0].patch).toEqual({ title: 'Edit 1' });
    expect(afterEdit2[1]?.id).not.toBe(inFlightId);
    expect(afterEdit2[1]?.op === 'update' && afterEdit2[1].patch).toEqual({ status: 'done' });

    // Edit #3 while entry #1 is STILL in-flight merges cleanly into non-in-flight entry #2 (bumping revision)
    enqueueOfflineEntityMutation(TEST_USER_ID, {
      domain: 'task',
      op: 'update',
      entityId: 'srv-task-1',
      patch: { priority: 'high' },
    });
    const afterEdit3 = readOfflineEntityQueue(TEST_USER_ID);
    expect(afterEdit3).toHaveLength(2);
    expect(afterEdit3[1]?.revision).toBe(2);
    expect(afterEdit3[1]?.op === 'update' && afterEdit3[1].patch).toEqual({
      status: 'done',
      priority: 'high',
    });

    // Resolve in-flight request #1 -> replay proceeds to send entry #2 with both status & priority!
    resolveFirstUpdate(makeApiTask({ id: 'srv-task-1', title: 'Edit 1', version: 2 }));
    const result = await replayPromise;
    expect(result).toEqual({
      replayedCount: 2,
      droppedCount: 0,
      remainingCount: 0,
      hadRetryableFailure: false,
    });
    expect(receivedPatches).toEqual([{ title: 'Edit 1' }, { status: 'done', priority: 'high' }]);
    expect(readOfflineEntityQueue(TEST_USER_ID)).toEqual([]);

    // Now verify cross-tab concurrent revision protection inside removeEntryAndPersistRemaps
    let resolveSubUpdate!: (sub: Subtask) => void;
    const subUpdateBlocked = new Promise<Subtask>((resolve) => {
      resolveSubUpdate = resolve;
    });
    const subPatches: Array<Record<string, unknown>> = [];
    mock.tasksUpdateSubtask.mockImplementation(
      async (taskId: string, subtaskId: string, patch: { title?: string; completed?: boolean }) => {
        subPatches.push({ ...patch });
        if (subPatches.length === 1) {
          return subUpdateBlocked;
        }
        return makeApiSubtask({ id: subtaskId, taskId, completed: Boolean(patch.completed) });
      },
    );

    enqueueOfflineEntityMutation(TEST_USER_ID, {
      domain: 'task',
      op: 'updateSubtask',
      entityId: 'srv-task-1',
      subtaskId: 'srv-sub-1',
      patch: { title: 'Sub v1' },
    });

    const subReplayPromise = replayOfflineEntityQueue({
      userId: TEST_USER_ID,
      domain: 'task',
      apiClient: mock.apiClient,
    });

    await waitFor(() => {
      expect(mock.tasksUpdateSubtask).toHaveBeenCalledTimes(1);
    });

    // Simulate a concurrent cross-tab edit bumping the entry's revision directly in localStorage
    const storageKey = `${OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX}${TEST_USER_ID}`;
    const rawQueue = JSON.parse(window.localStorage.getItem(storageKey) ?? '[]') as Array<
      Record<string, unknown>
    >;
    rawQueue[0] = {
      ...rawQueue[0],
      patch: { title: 'Sub v2 from peer tab', completed: true },
      revision: 99,
    };
    window.localStorage.setItem(storageKey, JSON.stringify(rawQueue));

    resolveSubUpdate(makeApiSubtask({ id: 'srv-sub-1', title: 'Sub v1' }));
    const subResult = await subReplayPromise;

    // Because revision changed from 1 -> 99 while in-flight, entry was NOT dropped and replayed with v2!
    expect(subResult.replayedCount).toBe(2);
    expect(subPatches).toEqual([
      { title: 'Sub v1' },
      { title: 'Sub v2 from peer tab', completed: true },
    ]);
    expect(readOfflineEntityQueue(TEST_USER_ID)).toEqual([]);
  });

  it('marks terminal 4xx failures and dependent child chains as failed without dropping, and supports retry & discard', async () => {
    const mock = createMockTaskApiClient();
    const liveHints: unknown[] = [];
    const syncEvents: unknown[] = [];

    const onLiveHint = (event: Event) => liveHints.push((event as CustomEvent).detail);
    const onSyncEvent = (event: Event) => syncEvents.push((event as CustomEvent).detail);
    window.addEventListener(LIVE_HINT_EVENT_NAME, onLiveHint);
    window.addEventListener(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, onSyncEvent);

    try {
      // Queue a create + dependent update + dependent addSubtask, plus an unrelated server task update
      enqueueOfflineEntityMutation(TEST_USER_ID, {
        domain: 'task',
        op: 'create',
        entityId: 'local-task-1',
        payload: { title: 'Failing task create' },
      });
      enqueueOfflineEntityMutation(TEST_USER_ID, {
        domain: 'task',
        op: 'update',
        entityId: 'local-task-1',
        patch: { status: 'in_progress' },
      });
      enqueueOfflineEntityMutation(TEST_USER_ID, {
        domain: 'task',
        op: 'addSubtask',
        entityId: 'local-task-1',
        subtaskId: 'local-sub-1',
        payload: { title: 'Dependent subtask', completed: false },
      });
      enqueueOfflineEntityMutation(TEST_USER_ID, {
        domain: 'task',
        op: 'update',
        entityId: 'srv-task-healthy',
        patch: { title: 'Healthy task update' },
      });

      mock.tasksCreate.mockRejectedValueOnce(
        new CedarApiError({ code: 'VALIDATION_ERROR', message: 'Title rejected', status: 422 }),
      );

      const firstPass = await replayOfflineEntityQueue({
        userId: TEST_USER_ID,
        domain: 'task',
        apiClient: mock.apiClient,
      });

      // Healthy task still replayed without deadlock; create + 2 dependents marked failed (NOT deleted!)
      expect(firstPass).toEqual({
        replayedCount: 1,
        droppedCount: 3,
        remainingCount: 0,
        hadRetryableFailure: false,
      });
      expect(mock.tasksUpdate).toHaveBeenCalledTimes(1);
      expect(mock.tasksUpdate).toHaveBeenCalledWith('srv-task-healthy', {
        title: 'Healthy task update',
      });
      expect(mock.tasksAddSubtask).not.toHaveBeenCalled();

      const failedEntries = readOfflineEntityQueue(TEST_USER_ID);
      expect(failedEntries).toHaveLength(3);
      expect(failedEntries.every((entry) => entry.status === 'failed')).toBe(true);
      expect(failedEntries[0]?.lastError).toBe('Title rejected');
      expect(failedEntries[1]?.lastError).toContain('Title rejected');
      expect(failedEntries[2]?.lastError).toContain('Title rejected');

      const snap = readOfflineEntityQueueSnapshot(TEST_USER_ID);
      expect(snap).toEqual({
        pendingCount: 0,
        failedCount: 3,
        totalCount: 3,
        lastError: 'Blocked by failed parent mutation: Title rejected',
      });
      expect(hasPendingOfflineEntityMutations(TEST_USER_ID)).toBe(true);

      // Retry failed mutations resets status='pending', retryCount=0, replays cleanly with ID remapping!
      liveHints.length = 0;
      const retriedCount = await retryFailedOfflineEntityMutations(TEST_USER_ID, mock.apiClient);
      expect(retriedCount).toBe(3);
      expect(readOfflineEntityQueue(TEST_USER_ID)).toEqual([]);
      expect(mock.tasksCreate).toHaveBeenCalledTimes(2);
      expect(mock.tasksUpdate).toHaveBeenCalledWith('srv-task-created', { status: 'in_progress' });
      expect(mock.tasksAddSubtask).toHaveBeenCalledWith('srv-task-created', {
        title: 'Dependent subtask',
        completed: false,
      });
      expect(liveHints).toContainEqual({ type: 'SYNC_HINT', entityType: 'task' });

      // Now test discardFailedOfflineEntityMutations preserves pending entries and removes only failed entries
      enqueueOfflineEntityMutation(TEST_USER_ID, {
        domain: 'task',
        op: 'update',
        entityId: 'srv-task-fail-discard',
        patch: { title: 'Will fail' },
      });
      mock.tasksUpdate.mockRejectedValueOnce(
        new CedarApiError({ code: 'FORBIDDEN', message: 'Forbidden edit', status: 403 }),
      );
      await replayOfflineEntityQueue({
        userId: TEST_USER_ID,
        domain: 'task',
        apiClient: mock.apiClient,
      });
      enqueueOfflineEntityMutation(TEST_USER_ID, {
        domain: 'event',
        op: 'delete',
        entityId: 'srv-evt-keep-pending',
      });

      expect(readOfflineEntityQueueSnapshot(TEST_USER_ID)).toEqual({
        pendingCount: 1,
        failedCount: 1,
        totalCount: 2,
        lastError: 'Forbidden edit',
      });

      const discardedCount = discardFailedOfflineEntityMutations(TEST_USER_ID);
      expect(discardedCount).toBe(1);
      expect(readOfflineEntityQueueSnapshot(TEST_USER_ID)).toEqual({
        pendingCount: 1,
        failedCount: 0,
        totalCount: 1,
        lastError: null,
      });
      expect(readOfflineEntityQueue(TEST_USER_ID).map((e) => e.entityId)).toEqual([
        'srv-evt-keep-pending',
      ]);
    } finally {
      window.removeEventListener(LIVE_HINT_EVENT_NAME, onLiveHint);
      window.removeEventListener(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, onSyncEvent);
    }
  });

  it('rewrites local entity and subtask IDs inside supersededEntries on delete entries when create remaps', async () => {
    const mock = createMockTaskApiClient();
    let resolveCreate!: (task: ApiTask) => void;
    const createBlocked = new Promise<ApiTask>((resolve) => {
      resolveCreate = resolve;
    });
    mock.tasksCreate.mockImplementationOnce(async () => createBlocked);
    mock.tasksDelete.mockRejectedValueOnce(new TypeError('Offline during delete'));

    enqueueOfflineEntityMutation(TEST_USER_ID, {
      domain: 'task',
      op: 'create',
      entityId: 'local-task-sup',
      localSubtaskIds: ['local-sub-sup'],
      payload: { title: 'Task with superseded edits' },
    });

    const replayPromise = replayOfflineEntityQueue({
      userId: TEST_USER_ID,
      domain: 'task',
      apiClient: mock.apiClient,
    });

    await waitFor(() => {
      expect(mock.tasksCreate).toHaveBeenCalledTimes(1);
    });

    // While create is in-flight, enqueue an update, subtask update, and then a delete
    // (delete keeps the in-flight create and stashes the update + subtask update into supersededEntries)
    enqueueOfflineEntityMutation(TEST_USER_ID, {
      domain: 'task',
      op: 'update',
      entityId: 'local-task-sup',
      patch: { title: 'Updated before delete' },
    });
    enqueueOfflineEntityMutation(TEST_USER_ID, {
      domain: 'task',
      op: 'updateSubtask',
      entityId: 'local-task-sup',
      subtaskId: 'local-sub-sup',
      patch: { completed: true },
    });
    enqueueOfflineEntityMutation(TEST_USER_ID, {
      domain: 'task',
      op: 'delete',
      entityId: 'local-task-sup',
    });

    resolveCreate(
      makeApiTask({
        id: 'srv-task-remapped-99',
        title: 'Task with superseded edits',
        subtasks: [makeApiSubtask({ id: 'srv-sub-remapped-99', taskId: 'srv-task-remapped-99' })],
      }),
    );

    const replayRes = await replayPromise;
    expect(replayRes.replayedCount).toBe(1);
    expect(replayRes.hadRetryableFailure).toBe(true);

    // Remaining delete entry AND its supersededEntries must both be rewritten to the server IDs!
    const remaining = readOfflineEntityQueue(TEST_USER_ID);
    expect(remaining).toHaveLength(1);
    const deleteEntry = remaining[0];
    expect(deleteEntry?.op).toBe('delete');
    expect(deleteEntry?.entityId).toBe('srv-task-remapped-99');
    if (deleteEntry?.op === 'delete') {
      expect(deleteEntry.supersededEntries).toHaveLength(2);
      expect(deleteEntry.supersededEntries?.[0]?.entityId).toBe('srv-task-remapped-99');
      expect(deleteEntry.supersededEntries?.[1]?.entityId).toBe('srv-task-remapped-99');
      const subEntry = deleteEntry.supersededEntries?.[1];
      expect(
        subEntry?.domain === 'task' && subEntry.op === 'updateSubtask' && subEntry.subtaskId,
      ).toBe('srv-sub-remapped-99');
    }
  });

  it('useOfflineEntityQueueSnapshot reacts to same-tab sync events and cross-tab storage events', async () => {
    function SnapshotProbe({ userId }: { userId: string | null }) {
      const snap = useOfflineEntityQueueSnapshot(userId);
      return (
        <div>
          <span data-testid="snap-pending">{snap.pendingCount}</span>
          <span data-testid="snap-failed">{snap.failedCount}</span>
          <span data-testid="snap-total">{snap.totalCount}</span>
          <span data-testid="snap-error">{snap.lastError ?? 'none'}</span>
        </div>
      );
    }

    render(<SnapshotProbe userId={TEST_USER_ID} />);
    expect(screen.getByTestId('snap-total')).toHaveTextContent('0');
    expect(screen.getByTestId('snap-error')).toHaveTextContent('none');

    // Same-tab enqueue dispatches OFFLINE_ENTITY_QUEUE_SYNC_EVENT
    act(() => {
      enqueueOfflineEntityMutation(TEST_USER_ID, {
        domain: 'task',
        op: 'update',
        entityId: 'task-1',
        patch: { title: 'Offline edit' },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('snap-pending')).toHaveTextContent('1');
      expect(screen.getByTestId('snap-failed')).toHaveTextContent('0');
      expect(screen.getByTestId('snap-total')).toHaveTextContent('1');
    });

    // Cross-tab storage event updates snapshot when another tab writes a failed entry
    const storageKey = `${OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX}${TEST_USER_ID}`;
    act(() => {
      window.localStorage.setItem(
        storageKey,
        JSON.stringify([
          {
            id: 'peer-1',
            domain: 'task',
            op: 'update',
            entityId: 'task-1',
            patch: { title: 'Peer fail' },
            createdAt: '2026-12-09T09:00:00.000Z',
            attempts: 1,
            status: 'failed',
            lastError: 'Cross-tab validation failure',
          },
        ]),
      );
      window.dispatchEvent(new StorageEvent('storage', { key: storageKey }));
    });

    await waitFor(() => {
      expect(screen.getByTestId('snap-pending')).toHaveTextContent('0');
      expect(screen.getByTestId('snap-failed')).toHaveTextContent('1');
      expect(screen.getByTestId('snap-total')).toHaveTextContent('1');
      expect(screen.getByTestId('snap-error')).toHaveTextContent('Cross-tab validation failure');
    });
  });

  it('useOptionalRouter returns null outside RouterProvider and context value inside RouterProvider', () => {
    function RouterProbe() {
      const router = useOptionalRouter();
      return <span data-testid="router-route">{router ? router.route : 'no-router'}</span>;
    }

    const { unmount } = render(<RouterProbe />);
    expect(screen.getByTestId('router-route')).toHaveTextContent('no-router');
    unmount();

    render(
      <RouterProvider initialUrl="/tasks?filter=pending">
        <RouterProbe />
      </RouterProvider>,
    );
    expect(screen.getByTestId('router-route')).toHaveTextContent('/tasks');
  });
});
