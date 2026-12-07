import type { BadgeTone } from '@cedar/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';

export type WorkspaceTaskStatus = 'pending' | 'in_progress' | 'done';
export type WorkspaceTaskPriority = 'high' | 'medium' | 'low';
export type TasksFilterValue = 'all' | 'pending' | 'in_progress' | 'done';
export type TasksGroupBy = 'none' | 'status' | 'priority' | 'tag';
export type TasksSortBy = 'recent' | 'priority' | 'due' | 'title';

export interface WorkspaceTaskSubtask {
  readonly id: string;
  readonly title: string;
  readonly completed: boolean;
}

export interface WorkspaceTaskItem {
  readonly id: string;
  readonly noteId: string | null;
  readonly title: string;
  readonly description?: string | null;
  readonly notes?: string | null;
  readonly status: WorkspaceTaskStatus;
  readonly priority?: WorkspaceTaskPriority | null;
  readonly tag?: string | null;
  readonly dueLabel?: string | null;
  readonly dueTime?: string | null;
  readonly archived?: boolean;
  readonly sourceQuote?: string | null;
  readonly subtasks: readonly WorkspaceTaskSubtask[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateWorkspaceTaskInput {
  readonly title: string;
  readonly description?: string | null;
  readonly notes?: string | null;
  readonly noteId?: string | null;
  readonly status?: WorkspaceTaskStatus;
  readonly priority?: WorkspaceTaskPriority | null;
  readonly tag?: string | null;
  readonly dueLabel?: string | null;
  readonly dueTime?: string | null;
  readonly sourceQuote?: string | null;
  readonly subtaskTitles?: readonly string[];
}

export interface UpdateWorkspaceTaskPatch {
  readonly title?: string;
  readonly description?: string | null;
  readonly notes?: string | null;
  readonly status?: WorkspaceTaskStatus;
  readonly priority?: WorkspaceTaskPriority | null;
  readonly tag?: string | null;
  readonly dueLabel?: string | null;
  readonly dueTime?: string | null;
  readonly archived?: boolean;
}

export interface UseWorkspaceTasksResult {
  readonly tasks: readonly WorkspaceTaskItem[];
  readonly archivedTasks: readonly WorkspaceTaskItem[];
  readonly allTasks: readonly WorkspaceTaskItem[];
  readonly addTask: (input: CreateWorkspaceTaskInput) => WorkspaceTaskItem | null;
  readonly updateTask: (taskId: string, patch: UpdateWorkspaceTaskPatch) => void;
  readonly toggleTaskDone: (taskId: string) => void;
  readonly updateTaskStatus: (taskId: string, status: WorkspaceTaskStatus) => void;
  readonly archiveTask: (taskId: string) => void;
  readonly restoreTask: (taskId: string) => void;
  readonly toggleSubtask: (taskId: string, subtaskId: string) => void;
  readonly addSubtask: (taskId: string, title: string) => void;
  readonly deleteTask: (taskId: string) => void;
}

const TASKS_STORAGE_PREFIX = 'cedar-workspace-tasks-v1';
const TASKS_SYNC_EVENT = 'cedar-workspace-tasks-updated';

function buildTasksStorageKey(userId: string): string {
  return `${TASKS_STORAGE_PREFIX}:${userId || 'local'}`;
}

export function generateTaskId(prefix = 'task'): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTaskStatus(value: unknown): value is WorkspaceTaskStatus {
  return value === 'pending' || value === 'in_progress' || value === 'done';
}

function isTaskPriority(value: unknown): value is WorkspaceTaskPriority {
  return value === 'high' || value === 'medium' || value === 'low';
}

function sanitizeSubtask(raw: unknown): WorkspaceTaskSubtask | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (typeof raw.id !== 'string' || typeof raw.title !== 'string') {
    return null;
  }
  const title = raw.title.trim();
  if (title.length === 0) {
    return null;
  }
  return {
    id: raw.id,
    title,
    completed: Boolean(raw.completed),
  };
}

function sanitizeTask(raw: unknown): WorkspaceTaskItem | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (typeof raw.id !== 'string' || typeof raw.title !== 'string') {
    return null;
  }
  const title = raw.title.trim();
  if (title.length === 0) {
    return null;
  }
  const subtasks = Array.isArray(raw.subtasks)
    ? raw.subtasks
        .map((entry) => sanitizeSubtask(entry))
        .filter((entry): entry is WorkspaceTaskSubtask => entry !== null)
    : [];

  return {
    id: raw.id,
    noteId: typeof raw.noteId === 'string' ? raw.noteId : null,
    title,
    description:
      typeof raw.description === 'string' && raw.description.trim().length > 0
        ? raw.description.trim()
        : null,
    notes: typeof raw.notes === 'string' && raw.notes.trim().length > 0 ? raw.notes : null,
    status: isTaskStatus(raw.status) ? raw.status : 'pending',
    priority: isTaskPriority(raw.priority) ? raw.priority : null,
    tag: typeof raw.tag === 'string' && raw.tag.trim().length > 0 ? raw.tag.trim() : null,
    dueLabel:
      typeof raw.dueLabel === 'string' && raw.dueLabel.trim().length > 0
        ? raw.dueLabel.trim()
        : null,
    dueTime:
      typeof raw.dueTime === 'string' && raw.dueTime.trim().length > 0 ? raw.dueTime.trim() : null,
    archived: Boolean(raw.archived),
    sourceQuote:
      typeof raw.sourceQuote === 'string' && raw.sourceQuote.trim().length > 0
        ? raw.sourceQuote.trim()
        : null,
    subtasks,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

export function readStoredWorkspaceTasks(userId: string): WorkspaceTaskItem[] {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(buildTasksStorageKey(userId));
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seen = new Set<string>();
    const results: WorkspaceTaskItem[] = [];
    for (const entry of parsed) {
      const sanitized = sanitizeTask(entry);
      if (sanitized && !seen.has(sanitized.id)) {
        seen.add(sanitized.id);
        results.push(sanitized);
      }
    }
    return results;
  } catch {
    return [];
  }
}

export function writeStoredWorkspaceTasks(
  userId: string,
  tasks: readonly WorkspaceTaskItem[],
): void {
  if (typeof window === 'undefined') {
    return;
  }
  const key = buildTasksStorageKey(userId);
  try {
    window.localStorage.setItem(key, JSON.stringify(tasks));
    window.dispatchEvent(new CustomEvent(TASKS_SYNC_EVENT, { detail: { key } }));
  } catch {
    // Ignore storage write errors in restricted browsing modes.
  }
}

export function useWorkspaceTasks(userId: string): UseWorkspaceTasksResult {
  const storageKey = buildTasksStorageKey(userId);
  const [allTasks, setAllTasks] = useState<WorkspaceTaskItem[]>(() =>
    readStoredWorkspaceTasks(userId),
  );

  useEffect(() => {
    setAllTasks(readStoredWorkspaceTasks(userId));
  }, [userId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey) {
        setAllTasks(readStoredWorkspaceTasks(userId));
      }
    };
    const handleInternalSync = (event: Event) => {
      const detail = (event as CustomEvent<{ readonly key?: string }>).detail;
      if (!detail?.key || detail.key === storageKey) {
        setAllTasks(readStoredWorkspaceTasks(userId));
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(TASKS_SYNC_EVENT, handleInternalSync);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(TASKS_SYNC_EVENT, handleInternalSync);
    };
  }, [storageKey, userId]);

  const commitTasks = useCallback(
    (updater: (previous: readonly WorkspaceTaskItem[]) => WorkspaceTaskItem[]) => {
      const current = readStoredWorkspaceTasks(userId);
      const next = updater(current);
      const seen = new Set<string>();
      const deduped: WorkspaceTaskItem[] = [];
      for (const item of next) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          deduped.push(item);
        }
      }
      setAllTasks(deduped);
      writeStoredWorkspaceTasks(userId, deduped);
    },
    [userId],
  );

  const tasks = useMemo(() => allTasks.filter((task) => !task.archived), [allTasks]);
  const archivedTasks = useMemo(
    () => allTasks.filter((task) => Boolean(task.archived)),
    [allTasks],
  );

  const addTask = useCallback(
    (input: CreateWorkspaceTaskInput): WorkspaceTaskItem | null => {
      const cleanTitle = input.title.trim();
      if (cleanTitle.length === 0) {
        return null;
      }

      const now = new Date().toISOString();
      const subtasks: WorkspaceTaskSubtask[] = (input.subtaskTitles ?? [])
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((title) => ({
          id: generateTaskId('sub'),
          title,
          completed: false,
        }));

      const nextTask: WorkspaceTaskItem = {
        id: generateTaskId('task'),
        noteId: input.noteId ?? null,
        title: cleanTitle,
        description: input.description?.trim() ? input.description.trim() : null,
        notes: input.notes ?? null,
        status: input.status ?? 'pending',
        priority: input.priority ?? null,
        tag: input.tag?.trim() ? input.tag.trim() : null,
        dueLabel: input.dueLabel?.trim() ? input.dueLabel.trim() : null,
        dueTime: input.dueTime?.trim() ? input.dueTime.trim() : null,
        archived: false,
        sourceQuote: input.sourceQuote?.trim() ? input.sourceQuote.trim() : null,
        subtasks,
        createdAt: now,
        updatedAt: now,
      };

      commitTasks((previous) => [nextTask, ...previous]);
      return nextTask;
    },
    [commitTasks],
  );

  const updateTask = useCallback(
    (taskId: string, patch: UpdateWorkspaceTaskPatch) => {
      const now = new Date().toISOString();
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          const nextTitle =
            patch.title !== undefined ? patch.title.trim() || task.title : task.title;
          return {
            ...task,
            ...patch,
            title: nextTitle,
            updatedAt: now,
          };
        }),
      );
    },
    [commitTasks],
  );

  const toggleTaskDone = useCallback(
    (taskId: string) => {
      const now = new Date().toISOString();
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          const nextStatus: WorkspaceTaskStatus = task.status === 'done' ? 'pending' : 'done';
          return {
            ...task,
            status: nextStatus,
            updatedAt: now,
          };
        }),
      );
    },
    [commitTasks],
  );

  const updateTaskStatus = useCallback(
    (taskId: string, status: WorkspaceTaskStatus) => {
      const now = new Date().toISOString();
      commitTasks((previous) =>
        previous.map((task) => (task.id === taskId ? { ...task, status, updatedAt: now } : task)),
      );
    },
    [commitTasks],
  );

  const archiveTask = useCallback(
    (taskId: string) => {
      updateTask(taskId, { archived: true });
    },
    [updateTask],
  );

  const restoreTask = useCallback(
    (taskId: string) => {
      updateTask(taskId, { archived: false });
    },
    [updateTask],
  );

  const toggleSubtask = useCallback(
    (taskId: string, subtaskId: string) => {
      const now = new Date().toISOString();
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          const nextSubtasks = task.subtasks.map((sub) =>
            sub.id === subtaskId ? { ...sub, completed: !sub.completed } : sub,
          );
          return {
            ...task,
            subtasks: nextSubtasks,
            updatedAt: now,
          };
        }),
      );
    },
    [commitTasks],
  );

  const addSubtask = useCallback(
    (taskId: string, title: string) => {
      const cleanTitle = title.trim();
      if (cleanTitle.length === 0) {
        return;
      }
      const now = new Date().toISOString();
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          return {
            ...task,
            subtasks: [
              ...task.subtasks,
              { id: generateTaskId('sub'), title: cleanTitle, completed: false },
            ],
            updatedAt: now,
          };
        }),
      );
    },
    [commitTasks],
  );

  const deleteTask = useCallback(
    (taskId: string) => {
      commitTasks((previous) => previous.filter((task) => task.id !== taskId));
    },
    [commitTasks],
  );

  return {
    tasks,
    archivedTasks,
    allTasks,
    addTask,
    updateTask,
    toggleTaskDone,
    updateTaskStatus,
    archiveTask,
    restoreTask,
    toggleSubtask,
    addSubtask,
    deleteTask,
  };
}

export function getTaskStatusPresentation(
  status: WorkspaceTaskStatus,
  locale: 'es' | 'en',
): { readonly label: string; readonly tone: BadgeTone } {
  switch (status) {
    case 'in_progress':
      return {
        label: locale === 'en' ? 'In progress' : 'En proceso',
        tone: 'accent',
      };
    case 'done':
      return {
        label: locale === 'en' ? 'Done' : 'Hecha',
        tone: 'success',
      };
    default:
      return {
        label: locale === 'en' ? 'Pending' : 'Pendiente',
        tone: 'subtle',
      };
  }
}

export function getPriorityPresentation(
  priority: WorkspaceTaskPriority,
  locale: 'es' | 'en',
): { readonly label: string; readonly tone: BadgeTone; readonly rank: number } {
  switch (priority) {
    case 'high':
      return { label: locale === 'en' ? 'High' : 'Alta', tone: 'danger', rank: 1 };
    case 'medium':
      return { label: locale === 'en' ? 'Medium' : 'Media', tone: 'warning', rank: 2 };
    default:
      return { label: locale === 'en' ? 'Low' : 'Baja', tone: 'subtle', rank: 3 };
  }
}

export function priorityRank(priority: WorkspaceTaskPriority | null | undefined): number {
  if (priority === 'high') {
    return 1;
  }
  if (priority === 'medium') {
    return 2;
  }
  if (priority === 'low') {
    return 3;
  }
  return 4;
}
