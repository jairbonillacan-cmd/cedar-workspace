import type {
  ApiTask,
  CreateTaskInput,
  ListTasksParams,
  Subtask,
  TaskStatus,
  UpdateTaskPatch,
} from '@cedar/api-client/lite';
import type { BadgeTone } from '@cedar/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOptionalAuthState } from '../../lib/auth-context';
import { LIVE_HINT_EVENT_NAME, useOptionalClients } from '../../lib/clients';
import {
  OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX,
  OFFLINE_ENTITY_QUEUE_SYNC_EVENT,
  type OfflineEntityQueueEntry,
  type PendingOfflineOpSets,
  buildSubtaskCreateKey,
  enqueueOfflineEntityMutation,
  extractPendingOfflineOpSets,
  getPendingEntitySets,
  hasPendingOfflineEntityMutations,
  isBrowserOffline,
  isRetryableEntityError,
  readOfflineEntityQueue,
  replayOfflineEntityQueue,
} from '../../lib/offline-entity-queue';
import { isRecord, normalizeSearchText } from '../../lib/runtime-utils';

export type WorkspaceTaskStatus = 'pending' | 'in_progress' | 'done';
export type WorkspaceTaskPriority = 'high' | 'medium' | 'low';
export type TasksFilterValue = 'all' | 'pending' | 'in_progress' | 'done';
export type TasksDateScope = 'all' | 'overdue' | 'today' | 'upcoming';
export type TasksGroupBy = 'none' | 'status' | 'priority' | 'tag';
export type TasksSortBy = 'recent' | 'priority' | 'due' | 'title';
export type QuickPostponePreset = 'this_afternoon' | 'tomorrow' | 'next_week';

export interface TaskDateScopeCounts {
  readonly all: number;
  readonly overdue: number;
  readonly today: number;
  readonly upcoming: number;
}

export interface QuickPostponeResult {
  readonly dueLabel: string;
  readonly dueTime: string;
  readonly dueAtIso: string;
}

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
  /**
   * When true, inserts the task only into local workspace state/storage without sending or
   * queueing a remote `task.create` (e.g. optimistic placeholder while an offline `in_mind.scheduleToday`
   * mutation is already queued to create the real task on reconnect).
   */
  readonly localOnly?: boolean;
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
  readonly sourceQuote?: string | null;
  readonly archived?: boolean;
  readonly subtasks?: readonly WorkspaceTaskSubtask[];
}

export interface UseWorkspaceTasksResult {
  readonly tasks: readonly WorkspaceTaskItem[];
  readonly archivedTasks: readonly WorkspaceTaskItem[];
  readonly allTasks: readonly WorkspaceTaskItem[];
  readonly addTask: (input: CreateWorkspaceTaskInput) => WorkspaceTaskItem | null;
  readonly addTasksBatch: (inputs: readonly CreateWorkspaceTaskInput[]) => WorkspaceTaskItem[];
  readonly updateTask: (taskId: string, patch: UpdateWorkspaceTaskPatch) => void;
  readonly toggleTaskDone: (taskId: string) => void;
  readonly updateTaskStatus: (taskId: string, status: WorkspaceTaskStatus) => void;
  readonly archiveTask: (taskId: string) => void;
  readonly restoreTask: (taskId: string) => void;
  readonly toggleSubtask: (taskId: string, subtaskId: string) => void;
  readonly addSubtask: (taskId: string, title: string) => void;
  readonly updateSubtask: (taskId: string, subtaskId: string, title: string) => void;
  readonly reorderSubtasks: (taskId: string, subtasks: readonly WorkspaceTaskSubtask[]) => void;
  readonly deleteSubtask: (taskId: string, subtaskId: string) => void;
  readonly deleteTask: (taskId: string) => void;
  readonly reinsertTask: (snapshot: WorkspaceTaskItem) => void;
}

const TASKS_STORAGE_PREFIX = 'cedar-workspace-tasks-v1';
const TASKS_SYNC_EVENT = 'cedar-workspace-tasks-updated';
const MAX_TASK_HYDRATION_PAGES = 20;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_24_PATTERN = /^(\d{1,2}):(\d{2})$/;

const SHORT_MONTH_MAP: Readonly<Record<string, number>> = {
  ene: 0,
  feb: 1,
  mar: 2,
  abr: 3,
  may: 4,
  mayo: 4,
  jun: 5,
  jul: 6,
  ago: 7,
  sep: 8,
  sept: 8,
  oct: 9,
  nov: 10,
  dic: 11,
  jan: 0,
  apr: 3,
  aug: 7,
  dec: 11,
};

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

function isTaskStatus(value: unknown): value is WorkspaceTaskStatus {
  return value === 'pending' || value === 'in_progress' || value === 'done';
}

function isTaskPriority(value: unknown): value is WorkspaceTaskPriority {
  return value === 'high' || value === 'medium' || value === 'low';
}

function resolveDisplayLocale(): 'es' | 'en' {
  if (typeof document !== 'undefined' && document.documentElement?.lang === 'en') {
    return 'en';
  }
  return 'es';
}

const shortDueDateFormatters = new Map<string, Intl.DateTimeFormat>();

function getShortDueDateFormatter(locale: 'es' | 'en'): Intl.DateTimeFormat {
  const tag = locale === 'en' ? 'en-US' : 'es-MX';
  let formatter = shortDueDateFormatters.get(tag);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(tag, {
      day: 'numeric',
      month: 'short',
    });
    shortDueDateFormatters.set(tag, formatter);
  }
  return formatter;
}

function formatLocalDateIso(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseStrictIsoDate(raw: string): Date | null {
  const match = ISO_DATE_PATTERN.exec(raw.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const candidate = new Date(year, month - 1, day);
  if (
    candidate.getFullYear() !== year ||
    candidate.getMonth() !== month - 1 ||
    candidate.getDate() !== day
  ) {
    return null;
  }
  return candidate;
}

function parseDueLabelToLocalDate(dueLabel: string, now = new Date()): Date | null {
  const normalized = normalizeSearchText(dueLabel);
  if (!normalized) {
    return null;
  }

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (normalized === 'hoy' || normalized === 'today') {
    return today;
  }
  if (normalized === 'manana' || normalized === 'tomorrow') {
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  }
  if (normalized === 'ayer' || normalized === 'yesterday') {
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  }

  const isoDate = parseStrictIsoDate(normalized);
  if (isoDate !== null) {
    return isoDate;
  }

  const cleaned = normalized
    .replace(/\./g, '')
    .replace(/\s+de\s+/g, ' ')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ');
  const dayFirst = /^(\d{1,2})\s+([a-z]{3,4})(?:\s+(\d{4}))?$/.exec(cleaned);
  const monthFirst = /^([a-z]{3,4})\s+(\d{1,2})(?:\s+(\d{4}))?$/.exec(cleaned);
  const monthToken = dayFirst ? dayFirst[2] : monthFirst ? monthFirst[1] : null;
  const dayToken = dayFirst ? Number(dayFirst[1]) : monthFirst ? Number(monthFirst[2]) : null;
  const explicitYearToken = dayFirst?.[3] ?? monthFirst?.[3] ?? null;
  if (!monthToken || dayToken === null) {
    return null;
  }

  const monthIndex = SHORT_MONTH_MAP[monthToken];
  if (monthIndex === undefined || dayToken < 1 || dayToken > 31) {
    return null;
  }

  if (explicitYearToken !== null) {
    const explicitYear = Number(explicitYearToken);
    const candidate = new Date(explicitYear, monthIndex, dayToken);
    if (
      candidate.getFullYear() === explicitYear &&
      candidate.getMonth() === monthIndex &&
      candidate.getDate() === dayToken
    ) {
      return candidate;
    }
    return null;
  }

  const currentYear = now.getFullYear();
  const candidates = [currentYear - 1, currentYear, currentYear + 1]
    .map((year) => {
      const candidate = new Date(year, monthIndex, dayToken);
      if (candidate.getMonth() !== monthIndex || candidate.getDate() !== dayToken) {
        return null;
      }
      return candidate;
    })
    .filter((entry): entry is Date => entry !== null);

  if (candidates.length === 0) {
    return null;
  }

  let best = candidates[0] as Date;
  let bestDelta = Math.abs(best.getTime() - today.getTime());
  for (const candidate of candidates.slice(1)) {
    const delta = Math.abs(candidate.getTime() - today.getTime());
    if (delta < bestDelta) {
      bestDelta = delta;
      best = candidate;
    }
  }
  return best;
}

export function getTaskDueTimestamp(
  task: Pick<WorkspaceTaskItem, 'dueLabel' | 'dueTime'>,
  now = new Date(),
): number {
  const iso = parseWorkspaceDueToIso(task.dueLabel, task.dueTime, now);
  if (!iso) {
    return Number.POSITIVE_INFINITY;
  }
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? Number.POSITIVE_INFINITY : ts;
}

export function classifyTaskDateScope(
  task: Pick<WorkspaceTaskItem, 'dueLabel' | 'dueTime' | 'status'>,
  now = new Date(),
): Exclude<TasksDateScope, 'all'> | null {
  const cleanLabel = task.dueLabel?.trim() ?? '';
  const cleanTime = task.dueTime?.trim() ?? '';
  if (cleanLabel.length === 0 && cleanTime.length === 0) {
    return null;
  }

  const resolvedDate =
    cleanLabel.length > 0
      ? parseDueLabelToLocalDate(cleanLabel, now)
      : new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (resolvedDate === null) {
    return null;
  }

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dueDayStart = new Date(
    resolvedDate.getFullYear(),
    resolvedDate.getMonth(),
    resolvedDate.getDate(),
  ).getTime();

  if (dueDayStart < todayStart) {
    return task.status === 'done' ? null : 'overdue';
  }
  if (dueDayStart === todayStart) {
    return 'today';
  }
  return 'upcoming';
}

export function matchesTaskDateScope(
  task: Pick<WorkspaceTaskItem, 'dueLabel' | 'dueTime' | 'status'>,
  scope: TasksDateScope,
  now = new Date(),
): boolean {
  if (scope === 'all') {
    return true;
  }
  return classifyTaskDateScope(task, now) === scope;
}

function formatWorkspaceDateLabel(date: Date, locale: 'es' | 'en', now: Date): string {
  const dateIso = formatLocalDateIso(date);
  const todayIso = formatLocalDateIso(now);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const tomorrowIso = formatLocalDateIso(tomorrow);

  if (dateIso === todayIso) {
    return locale === 'en' ? 'Today' : 'Hoy';
  }
  if (dateIso === tomorrowIso) {
    return locale === 'en' ? 'Tomorrow' : 'Mañana';
  }
  if (date.getFullYear() !== now.getFullYear()) {
    return dateIso;
  }
  return getShortDueDateFormatter(locale).format(date).replace(/\.$/, '');
}

/**
 * Computes deterministic local-time targets for 1-click quick-postpone presets:
 * - `this_afternoon`: today 17:00 local, or +2h if local hour is already >= 16:00
 * - `tomorrow`: tomorrow 09:00 local
 * - `next_week`: next Monday 09:00 local
 */
export function computeQuickPostponeTarget(
  preset: QuickPostponePreset,
  locale: 'es' | 'en',
  now = new Date(),
): QuickPostponeResult {
  let target: Date;
  if (preset === 'this_afternoon') {
    if (now.getHours() >= 16) {
      target = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        now.getHours() + 2,
        now.getMinutes(),
        0,
        0,
      );
    } else {
      target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 17, 0, 0, 0);
    }
  } else if (preset === 'tomorrow') {
    target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
  } else {
    const dayOfWeek = now.getDay(); // 0 = Sun, 1 = Mon, ... 6 = Sat
    const daysUntilNextMonday = (8 - dayOfWeek) % 7 || 7;
    target = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + daysUntilNextMonday,
      9,
      0,
      0,
      0,
    );
  }

  const dueLabel = formatWorkspaceDateLabel(target, locale, now);
  const dueTime = `${String(target.getHours()).padStart(2, '0')}:${String(
    target.getMinutes(),
  ).padStart(2, '0')}`;

  return {
    dueLabel,
    dueTime,
    dueAtIso: target.toISOString(),
  };
}

function parseWorkspaceDueToIso(
  dueLabel: string | null | undefined,
  dueTime: string | null | undefined,
  now = new Date(),
): string | null {
  const cleanLabel = dueLabel?.trim() ?? '';
  const cleanTime = dueTime?.trim() ?? '';
  if (cleanLabel.length === 0 && cleanTime.length === 0) {
    return null;
  }

  const resolvedDate =
    cleanLabel.length > 0
      ? parseDueLabelToLocalDate(cleanLabel, now)
      : new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (resolvedDate === null) {
    return null;
  }

  let hours = 0;
  let minutes = 0;
  if (cleanTime.length > 0) {
    const match = TIME_24_PATTERN.exec(cleanTime);
    if (match) {
      const parsedHours = Number(match[1]);
      const parsedMinutes = Number(match[2]);
      if (parsedHours >= 0 && parsedHours <= 23 && parsedMinutes >= 0 && parsedMinutes <= 59) {
        hours = parsedHours;
        minutes = parsedMinutes;
      }
    }
  }

  return new Date(
    resolvedDate.getFullYear(),
    resolvedDate.getMonth(),
    resolvedDate.getDate(),
    hours,
    minutes,
    0,
    0,
  ).toISOString();
}

function formatDueAtToWorkspace(
  dueAt: string | null | undefined,
  now = new Date(),
): { readonly dueLabel: string | null; readonly dueTime: string | null } {
  if (!dueAt) {
    return { dueLabel: null, dueTime: null };
  }
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) {
    return { dueLabel: null, dueTime: null };
  }

  const locale = resolveDisplayLocale();
  const dateIso = formatLocalDateIso(date);
  const todayIso = formatLocalDateIso(now);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const tomorrowIso = formatLocalDateIso(tomorrow);

  let dueLabel: string;
  if (dateIso === todayIso) {
    dueLabel = locale === 'en' ? 'Today' : 'Hoy';
  } else if (dateIso === tomorrowIso) {
    dueLabel = locale === 'en' ? 'Tomorrow' : 'Mañana';
  } else if (date.getFullYear() !== now.getFullYear()) {
    dueLabel = dateIso;
  } else {
    dueLabel = getShortDueDateFormatter(locale).format(date).replace(/\.$/, '');
  }

  const hours = date.getHours();
  const minutes = date.getMinutes();
  const dueTime =
    hours === 0 && minutes === 0
      ? null
      : `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;

  return { dueLabel, dueTime };
}

function mapApiStatusToWorkspace(status: TaskStatus): WorkspaceTaskStatus {
  if (status === 'in_progress') {
    return 'in_progress';
  }
  if (status === 'done') {
    return 'done';
  }
  return 'pending';
}

function mapWorkspaceStatusToApi(status: WorkspaceTaskStatus): TaskStatus {
  if (status === 'in_progress') {
    return 'in_progress';
  }
  if (status === 'done') {
    return 'done';
  }
  return 'todo';
}

function mapApiSubtaskToWorkspace(subtask: Subtask): WorkspaceTaskSubtask {
  return {
    id: subtask.id,
    title: subtask.title.trim(),
    completed: Boolean(subtask.completed),
  };
}

function mapApiTaskToWorkspace(
  apiTask: ApiTask,
  existingLocal?: WorkspaceTaskItem,
): WorkspaceTaskItem {
  const due = formatDueAtToWorkspace(apiTask.dueAt);
  const subtasks = Array.isArray(apiTask.subtasks)
    ? [...apiTask.subtasks]
        .filter((sub) => sub.deletedAt === null)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map(mapApiSubtaskToWorkspace)
    : existingLocal?.subtasks
      ? [...existingLocal.subtasks]
      : [];

  return {
    id: apiTask.id,
    noteId: apiTask.sourceNoteId ?? null,
    title: apiTask.title.trim(),
    description:
      typeof apiTask.description === 'string' && apiTask.description.trim().length > 0
        ? apiTask.description.trim()
        : null,
    notes:
      typeof apiTask.embeddedNote === 'string' && apiTask.embeddedNote.trim().length > 0
        ? apiTask.embeddedNote
        : null,
    status: mapApiStatusToWorkspace(apiTask.status),
    priority: isTaskPriority(apiTask.priority) ? apiTask.priority : null,
    tag: existingLocal?.tag ?? null,
    dueLabel: due.dueLabel,
    dueTime: due.dueTime,
    archived: Boolean(apiTask.archived || apiTask.status === 'dismissed'),
    sourceQuote:
      typeof apiTask.sourceQuote === 'string' && apiTask.sourceQuote.trim().length > 0
        ? apiTask.sourceQuote.trim()
        : null,
    subtasks,
    createdAt: apiTask.createdAt,
    updatedAt: apiTask.updatedAt,
  };
}

function buildCreateTaskPayload(task: WorkspaceTaskItem): CreateTaskInput {
  return {
    id: task.id,
    title: task.title,
    description: task.description ?? null,
    status: mapWorkspaceStatusToApi(task.status),
    ...(task.priority ? { priority: task.priority } : {}),
    dueAt: parseWorkspaceDueToIso(task.dueLabel, task.dueTime),
    sourceNoteId: task.noteId ?? null,
    sourceQuote: task.sourceQuote ?? null,
    embeddedNote: task.notes ?? null,
    ...(task.subtasks.length > 0
      ? {
          subtasks: task.subtasks.map((sub) => ({
            title: sub.title,
            completed: sub.completed,
          })),
        }
      : {}),
  };
}

function dedupeTasks(items: readonly WorkspaceTaskItem[]): WorkspaceTaskItem[] {
  const seen = new Set<string>();
  const deduped: WorkspaceTaskItem[] = [];
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      deduped.push(item);
    }
  }
  return deduped;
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
  sourceId?: symbol,
): void {
  if (typeof window === 'undefined') {
    return;
  }
  const key = buildTasksStorageKey(userId);
  try {
    window.localStorage.setItem(key, JSON.stringify(tasks));
    window.dispatchEvent(
      new CustomEvent(TASKS_SYNC_EVENT, { detail: { key, sourceId, items: tasks } }),
    );
  } catch {
    // Ignore storage write errors in restricted browsing modes.
  }
}

export function useWorkspaceTasks(userId: string): UseWorkspaceTasksResult {
  const auth = useOptionalAuthState();
  const clients = useOptionalClients();
  const isRemoteEnabled = Boolean(
    auth?.status === 'authenticated' &&
      auth.user?.id &&
      userId === auth.user.id &&
      clients?.apiClient,
  );
  const apiClient = isRemoteEnabled ? (clients?.apiClient ?? null) : null;

  const storageKey = buildTasksStorageKey(userId);
  const [allTasks, setAllTasks] = useState<WorkspaceTaskItem[]>(() =>
    readStoredWorkspaceTasks(userId),
  );

  const mountedRef = useRef(true);
  const tasksCacheRef = useRef<Map<string, WorkspaceTaskItem[]>>(new Map([[userId, allTasks]]));
  const pendingPatchTimersRef = useRef<
    Map<
      string,
      {
        timer: ReturnType<typeof setTimeout>;
        targetUserId: string;
        apiPatch: UpdateTaskPatch;
        clientUpdatedAt: string;
      }
    >
  >(new Map());
  const instanceIdRef = useRef<symbol>(Symbol('useWorkspaceTasks'));
  const lastHydratedUserIdRef = useRef(userId);
  const activeUserIdRef = useRef(userId);
  activeUserIdRef.current = userId;
  const isRemoteEnabledRef = useRef(isRemoteEnabled);
  isRemoteEnabledRef.current = isRemoteEnabled;
  const mutationEpochRef = useRef(0);
  const taskIdAliasRef = useRef<Map<string, string>>(new Map());
  const subtaskIdAliasRef = useRef<Map<string, string>>(new Map());
  const deletedTaskIdsRef = useRef<Set<string>>(new Set());
  const localOnlyTaskIdsRef = useRef<Set<string>>(new Set());
  const taskVersionsRef = useRef<Map<string, number>>(new Map());
  const pendingOfflineOpsRef = useRef<PendingOfflineOpSets | null>(null);
  if (pendingOfflineOpsRef.current === null) {
    pendingOfflineOpsRef.current = extractPendingOfflineOpSets(
      readOfflineEntityQueue(userId),
      'task',
    );
  }

  const enqueueTaskMutation = useCallback(
    (targetUserId: string, input: Parameters<typeof enqueueOfflineEntityMutation>[1]): void => {
      const nextEntries = enqueueOfflineEntityMutation(targetUserId, input);
      if (activeUserIdRef.current === targetUserId) {
        pendingOfflineOpsRef.current = extractPendingOfflineOpSets(nextEntries, 'task');
      }
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (lastHydratedUserIdRef.current === userId) {
      return;
    }
    lastHydratedUserIdRef.current = userId;
    taskIdAliasRef.current.clear();
    subtaskIdAliasRef.current.clear();
    deletedTaskIdsRef.current.clear();
    localOnlyTaskIdsRef.current.clear();
    taskVersionsRef.current.clear();
    pendingOfflineOpsRef.current = extractPendingOfflineOpSets(
      readOfflineEntityQueue(userId),
      'task',
    );
    const hydrated = readStoredWorkspaceTasks(userId);
    tasksCacheRef.current.set(userId, hydrated);
    setAllTasks(hydrated);
  }, [userId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const queueStorageKey = `${OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX}${userId}`;
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey) {
        const next = readStoredWorkspaceTasks(userId);
        tasksCacheRef.current.set(userId, next);
        setAllTasks(next);
      }
      if (event.key === null || event.key === queueStorageKey) {
        pendingOfflineOpsRef.current = extractPendingOfflineOpSets(
          readOfflineEntityQueue(userId),
          'task',
        );
      }
    };
    const handleQueueSync = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          readonly key?: string;
          readonly entries?: readonly OfflineEntityQueueEntry[];
        }>
      ).detail;
      if (!detail?.key || detail.key === queueStorageKey) {
        const entries = Array.isArray(detail?.entries)
          ? detail.entries
          : readOfflineEntityQueue(userId);
        pendingOfflineOpsRef.current = extractPendingOfflineOpSets(entries, 'task');
      }
    };
    const handleInternalSync = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          readonly key?: string;
          readonly sourceId?: symbol;
          readonly items?: readonly WorkspaceTaskItem[];
        }>
      ).detail;
      if (detail?.sourceId === instanceIdRef.current) {
        return;
      }
      if (!detail?.key || detail.key === storageKey) {
        const next = Array.isArray(detail?.items)
          ? [...detail.items]
          : readStoredWorkspaceTasks(userId);
        tasksCacheRef.current.set(userId, next);
        setAllTasks(next);
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(TASKS_SYNC_EVENT, handleInternalSync);
    window.addEventListener(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, handleQueueSync);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(TASKS_SYNC_EVENT, handleInternalSync);
      window.removeEventListener(OFFLINE_ENTITY_QUEUE_SYNC_EVENT, handleQueueSync);
    };
  }, [storageKey, userId]);

  const commitTasksForUser = useCallback(
    (
      targetUserId: string,
      updater: (previous: readonly WorkspaceTaskItem[]) => WorkspaceTaskItem[],
    ): WorkspaceTaskItem[] => {
      const current =
        tasksCacheRef.current.get(targetUserId) ?? readStoredWorkspaceTasks(targetUserId);
      const deduped = dedupeTasks(updater(current));
      tasksCacheRef.current.set(targetUserId, deduped);
      setAllTasks(deduped);
      writeStoredWorkspaceTasks(targetUserId, deduped, instanceIdRef.current);
      return deduped;
    },
    [],
  );

  const commitTasks = useCallback(
    (updater: (previous: readonly WorkspaceTaskItem[]) => WorkspaceTaskItem[]) => {
      return commitTasksForUser(userId, updater);
    },
    [commitTasksForUser, userId],
  );

  const hydrateFromServer = useCallback(
    async (isCancelled?: () => boolean): Promise<void> => {
      if (!apiClient) {
        return;
      }
      const targetUserId = userId;
      const requestEpoch = mutationEpochRef.current;

      try {
        if (!isBrowserOffline() && hasPendingOfflineEntityMutations(targetUserId, 'task')) {
          await replayOfflineEntityQueue({
            userId: targetUserId,
            domain: 'task',
            apiClient,
            idAliasMap: taskIdAliasRef.current,
            subtaskIdAliasMap: subtaskIdAliasRef.current,
            onEntityIdRemapped: (localId, remoteId) => {
              if (!mountedRef.current || activeUserIdRef.current !== targetUserId) {
                return;
              }
              taskIdAliasRef.current.set(localId, remoteId);
              if (deletedTaskIdsRef.current.has(localId)) {
                deletedTaskIdsRef.current.add(remoteId);
              }
              commitTasksForUser(targetUserId, (previous) =>
                previous.map((item) => (item.id === localId ? { ...item, id: remoteId } : item)),
              );
            },
            onSubtaskIdRemapped: (taskId, localSubtaskId, remoteSubtaskId) => {
              if (!mountedRef.current || activeUserIdRef.current !== targetUserId) {
                return;
              }
              subtaskIdAliasRef.current.set(localSubtaskId, remoteSubtaskId);
              commitTasksForUser(targetUserId, (previous) =>
                previous.map((task) => {
                  if (task.id !== taskId && taskIdAliasRef.current.get(task.id) !== taskId) {
                    return task;
                  }
                  return {
                    ...task,
                    subtasks: task.subtasks.map((sub) =>
                      sub.id === localSubtaskId ? { ...sub, id: remoteSubtaskId } : sub,
                    ),
                  };
                }),
              );
            },
            onTaskReconciled: (localId, serverTask, meta) => {
              if (!mountedRef.current || activeUserIdRef.current !== targetUserId) {
                return;
              }
              taskVersionsRef.current.set(serverTask.id, serverTask.version);
              if (serverTask.id !== localId) {
                taskIdAliasRef.current.set(localId, serverTask.id);
              }
              commitTasksForUser(targetUserId, (previous) =>
                previous.map((item) => {
                  if (item.id !== localId && item.id !== serverTask.id) {
                    return item;
                  }
                  if (meta.clientUpdatedAt && item.updatedAt !== meta.clientUpdatedAt) {
                    const reconciledSubtasks = item.subtasks.map((sub) => {
                      const aliasedId = subtaskIdAliasRef.current.get(sub.id);
                      return aliasedId ? { ...sub, id: aliasedId } : sub;
                    });
                    return { ...item, id: serverTask.id, subtasks: reconciledSubtasks };
                  }
                  const mapped = mapApiTaskToWorkspace(serverTask, item);
                  return {
                    ...mapped,
                    dueLabel:
                      mapped.dueLabel === null && item.dueLabel ? item.dueLabel : mapped.dueLabel,
                    dueTime:
                      mapped.dueTime === null && item.dueTime ? item.dueTime : mapped.dueTime,
                  };
                }),
              );
            },
            onSubtaskReconciled: (taskId, localSubtaskId, serverSubtask) => {
              if (!mountedRef.current || activeUserIdRef.current !== targetUserId) {
                return;
              }
              if (serverSubtask.id !== localSubtaskId) {
                subtaskIdAliasRef.current.set(localSubtaskId, serverSubtask.id);
              }
              commitTasksForUser(targetUserId, (previous) =>
                previous.map((task) => {
                  if (task.id !== taskId && taskIdAliasRef.current.get(task.id) !== taskId) {
                    return task;
                  }
                  return {
                    ...task,
                    subtasks: task.subtasks.map((sub) =>
                      sub.id === localSubtaskId
                        ? { ...sub, id: serverSubtask.id, title: serverSubtask.title }
                        : sub,
                    ),
                  };
                }),
              );
            },
          });

          if (
            isCancelled?.() ||
            !mountedRef.current ||
            activeUserIdRef.current !== targetUserId ||
            !isRemoteEnabledRef.current
          ) {
            return;
          }
          if (mutationEpochRef.current !== requestEpoch) {
            return;
          }
        }

        const collectedTasks: ApiTask[] = [];
        const seenCursors = new Set<string>();
        let cursor: string | undefined;

        for (let page = 0; page < MAX_TASK_HYDRATION_PAGES; page += 1) {
          const listParams: ListTasksParams & { readonly cursor?: string } =
            cursor !== undefined
              ? { includeArchived: true, limit: 100, cursor }
              : { includeArchived: true, limit: 100 };
          const response = await apiClient.tasks.list(listParams);
          if (
            isCancelled?.() ||
            !mountedRef.current ||
            activeUserIdRef.current !== targetUserId ||
            !isRemoteEnabledRef.current
          ) {
            return;
          }
          if (mutationEpochRef.current !== requestEpoch) {
            return;
          }

          collectedTasks.push(...response.tasks);

          const nextCursor =
            typeof response.nextCursor === 'string' && response.nextCursor.trim().length > 0
              ? response.nextCursor
              : undefined;
          if (!nextCursor || seenCursors.has(nextCursor)) {
            break;
          }
          seenCursors.add(nextCursor);
          cursor = nextCursor;
        }

        const localTasks =
          tasksCacheRef.current.get(targetUserId) ?? readStoredWorkspaceTasks(targetUserId);
        const localById = new Map(localTasks.map((item) => [item.id, item] as const));
        const { dirtyIds, deletedIds } = getPendingEntitySets(targetUserId, 'task');

        const seenServerIds = new Set<string>();
        const mapped: WorkspaceTaskItem[] = [];
        for (const task of collectedTasks) {
          if (task.deletedAt !== null || deletedIds.has(task.id)) {
            continue;
          }
          taskVersionsRef.current.set(task.id, task.version);
          seenServerIds.add(task.id);
          const existingLocal = localById.get(task.id);
          if (
            existingLocal &&
            (dirtyIds.has(task.id) || pendingPatchTimersRef.current.has(task.id))
          ) {
            mapped.push(existingLocal);
          } else {
            mapped.push(mapApiTaskToWorkspace(task, existingLocal));
          }
        }

        const unsyncedLocalCreates = localTasks.filter(
          (localTask) =>
            !seenServerIds.has(localTask.id) &&
            !deletedIds.has(localTask.id) &&
            (dirtyIds.has(localTask.id) || pendingPatchTimersRef.current.has(localTask.id)),
        );

        const deduped = dedupeTasks([...unsyncedLocalCreates, ...mapped]);
        tasksCacheRef.current.set(targetUserId, deduped);
        setAllTasks(deduped);
        writeStoredWorkspaceTasks(targetUserId, deduped, instanceIdRef.current);
      } catch {
        // Keep optimistic/cached local tasks intact when offline or unreachable.
      }
    },
    [apiClient, commitTasksForUser, userId],
  );

  useEffect(() => {
    if (!apiClient) {
      return;
    }
    let cancelled = false;
    void hydrateFromServer(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [apiClient, hydrateFromServer]);

  useEffect(() => {
    if (!apiClient || typeof window === 'undefined') {
      return;
    }
    const handleLiveHint = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown> | undefined>).detail;
      if (!detail || detail.type !== 'SYNC_HINT') {
        return;
      }
      if (
        detail.entityType === 'task' ||
        detail.entityType === 'subtask' ||
        detail.entityType === undefined
      ) {
        void hydrateFromServer();
      }
    };

    window.addEventListener(LIVE_HINT_EVENT_NAME, handleLiveHint);
    return () => {
      window.removeEventListener(LIVE_HINT_EVENT_NAME, handleLiveHint);
    };
  }, [apiClient, hydrateFromServer]);

  useEffect(() => {
    if (!apiClient || typeof window === 'undefined') {
      return;
    }
    const handleOnline = () => {
      void hydrateFromServer();
    };
    const handleVisibilityChange = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        hasPendingOfflineEntityMutations(userId, 'task')
      ) {
        void hydrateFromServer();
      }
    };

    window.addEventListener('online', handleOnline);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    return () => {
      window.removeEventListener('online', handleOnline);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [apiClient, hydrateFromServer, userId]);

  const tasks = useMemo(() => allTasks.filter((task) => !task.archived), [allTasks]);
  const archivedTasks = useMemo(
    () => allTasks.filter((task) => Boolean(task.archived)),
    [allTasks],
  );

  const persistCreatedTask = useCallback(
    (targetUserId: string, optimisticTask: WorkspaceTaskItem) => {
      if (!apiClient) {
        return;
      }
      const payload = buildCreateTaskPayload(optimisticTask);
      const localSubtaskIds = optimisticTask.subtasks.map((sub) => sub.id);
      if (isBrowserOffline() || pendingOfflineOpsRef.current?.deleteIds.has(optimisticTask.id)) {
        enqueueTaskMutation(targetUserId, {
          domain: 'task',
          op: 'create',
          entityId: optimisticTask.id,
          payload,
          ...(localSubtaskIds.length > 0 ? { localSubtaskIds } : {}),
          clientUpdatedAt: optimisticTask.updatedAt,
        });
        return;
      }
      void apiClient.tasks
        .create(payload)
        .then((created) => {
          if (
            !mountedRef.current ||
            activeUserIdRef.current !== targetUserId ||
            !isRemoteEnabledRef.current
          ) {
            return;
          }
          taskVersionsRef.current.set(created.id, created.version);

          if (deletedTaskIdsRef.current.has(optimisticTask.id)) {
            void apiClient.tasks.delete(created.id).catch((error) => {
              if (isRetryableEntityError(error)) {
                enqueueTaskMutation(targetUserId, {
                  domain: 'task',
                  op: 'delete',
                  entityId: created.id,
                });
              }
            });
            return;
          }

          if (created.id !== optimisticTask.id) {
            taskIdAliasRef.current.set(optimisticTask.id, created.id);
          }

          if (
            Array.isArray(created.subtasks) &&
            created.subtasks.length === optimisticTask.subtasks.length
          ) {
            const sortedServerSubs = [...created.subtasks].sort(
              (a, b) => a.sortOrder - b.sortOrder,
            );
            optimisticTask.subtasks.forEach((localSub, index) => {
              const serverSub = sortedServerSubs[index];
              if (serverSub && serverSub.id !== localSub.id) {
                subtaskIdAliasRef.current.set(localSub.id, serverSub.id);
              }
            });
          }

          commitTasksForUser(targetUserId, (previous) => {
            const existing = previous.find(
              (item) => item.id === optimisticTask.id || item.id === created.id,
            );
            if (!existing) {
              return [...previous];
            }

            if (existing.updatedAt !== optimisticTask.updatedAt) {
              const reconciledSubtasks = existing.subtasks.map((sub) => {
                const aliasedId = subtaskIdAliasRef.current.get(sub.id);
                return aliasedId ? { ...sub, id: aliasedId } : sub;
              });
              const merged: WorkspaceTaskItem = {
                ...existing,
                id: created.id,
                subtasks: reconciledSubtasks,
              };
              return previous.map((item) => (item.id === existing.id ? merged : item));
            }

            const mapped = mapApiTaskToWorkspace(created, existing);
            const reconciled: WorkspaceTaskItem = {
              ...mapped,
              dueLabel:
                mapped.dueLabel === null && existing.dueLabel ? existing.dueLabel : mapped.dueLabel,
              dueTime:
                mapped.dueTime === null && existing.dueTime ? existing.dueTime : mapped.dueTime,
            };
            return previous.map((item) => (item.id === existing.id ? reconciled : item));
          });
        })
        .catch((error) => {
          if (isRetryableEntityError(error) && !deletedTaskIdsRef.current.has(optimisticTask.id)) {
            enqueueTaskMutation(targetUserId, {
              domain: 'task',
              op: 'create',
              entityId: optimisticTask.id,
              payload,
              ...(localSubtaskIds.length > 0 ? { localSubtaskIds } : {}),
              clientUpdatedAt: optimisticTask.updatedAt,
            });
          }
        });
    },
    [apiClient, commitTasksForUser, enqueueTaskMutation],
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

      mutationEpochRef.current += 1;
      if (input.localOnly) {
        localOnlyTaskIdsRef.current.add(nextTask.id);
      }
      commitTasks((previous) => [nextTask, ...previous]);
      if (!input.localOnly) {
        persistCreatedTask(userId, nextTask);
      }
      return nextTask;
    },
    [commitTasks, persistCreatedTask, userId],
  );

  const addTasksBatch = useCallback(
    (inputs: readonly CreateWorkspaceTaskInput[]): WorkspaceTaskItem[] => {
      const now = new Date().toISOString();
      const created: WorkspaceTaskItem[] = [];
      for (const input of inputs) {
        const cleanTitle = input.title.trim();
        if (cleanTitle.length === 0) {
          continue;
        }
        const subtasks: WorkspaceTaskSubtask[] = (input.subtaskTitles ?? [])
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
          .map((title) => ({
            id: generateTaskId('sub'),
            title,
            completed: false,
          }));
        created.push({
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
        });
      }
      if (created.length === 0) {
        return [];
      }
      mutationEpochRef.current += 1;
      commitTasks((previous) => [...created, ...previous]);
      for (const task of created) {
        persistCreatedTask(userId, task);
      }
      return created;
    },
    [commitTasks, persistCreatedTask, userId],
  );

  const flushPendingTaskPatch = useCallback(
    (taskId: string) => {
      const pending = pendingPatchTimersRef.current.get(taskId);
      if (!pending) {
        return;
      }
      clearTimeout(pending.timer);
      pendingPatchTimersRef.current.delete(taskId);
      if (!apiClient) {
        return;
      }
      const remoteId = taskIdAliasRef.current.get(taskId) ?? taskId;
      const { targetUserId, apiPatch, clientUpdatedAt } = pending;
      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueTaskMutation(targetUserId, {
          domain: 'task',
          op: 'update',
          entityId: remoteId,
          patch: apiPatch,
        });
        return;
      }
      void apiClient.tasks
        .update(remoteId, apiPatch)
        .then((serverTask) => {
          if (
            !mountedRef.current ||
            activeUserIdRef.current !== targetUserId ||
            !isRemoteEnabledRef.current
          ) {
            return;
          }
          taskVersionsRef.current.set(serverTask.id, serverTask.version);
          commitTasksForUser(targetUserId, (previous) =>
            previous.map((item) => {
              if (item.id !== taskId && item.id !== serverTask.id) {
                return item;
              }
              if (item.updatedAt !== clientUpdatedAt) {
                return item;
              }
              return mapApiTaskToWorkspace(serverTask, item);
            }),
          );
        })
        .catch((error) => {
          if (isRetryableEntityError(error)) {
            enqueueTaskMutation(targetUserId, {
              domain: 'task',
              op: 'update',
              entityId: remoteId,
              patch: apiPatch,
            });
          }
        });
    },
    [apiClient, commitTasksForUser, enqueueTaskMutation],
  );

  useEffect(() => {
    return () => {
      for (const taskId of Array.from(pendingPatchTimersRef.current.keys())) {
        flushPendingTaskPatch(taskId);
      }
    };
  }, [flushPendingTaskPatch]);

  const updateTask = useCallback(
    (taskId: string, patch: UpdateWorkspaceTaskPatch) => {
      const now = new Date().toISOString();
      const targetUserId = userId;
      const prevSubtaskIndexById = new Map<string, number>();
      let updatedTask: WorkspaceTaskItem | null = null;

      mutationEpochRef.current += 1;
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          if (patch.subtasks !== undefined) {
            task.subtasks.forEach((sub, idx) => {
              prevSubtaskIndexById.set(sub.id, idx);
            });
          }
          const nextTitle =
            patch.title !== undefined ? patch.title.trim() || task.title : task.title;
          const nextSubtasks = patch.subtasks !== undefined ? [...patch.subtasks] : task.subtasks;
          const nextItem: WorkspaceTaskItem = {
            ...task,
            ...patch,
            title: nextTitle,
            subtasks: nextSubtasks,
            updatedAt: now,
          };
          updatedTask = nextItem;
          return nextItem;
        }),
      );

      if (!apiClient || updatedTask === null || localOnlyTaskIdsRef.current.has(taskId)) {
        return;
      }

      const resolvedUpdatedTask: WorkspaceTaskItem = updatedTask;

      if (patch.subtasks !== undefined) {
        const remoteTaskId = taskIdAliasRef.current.get(taskId) ?? taskId;
        resolvedUpdatedTask.subtasks.forEach((sub, nextIndex) => {
          if (prevSubtaskIndexById.get(sub.id) === nextIndex) {
            return;
          }
          const remoteSubtaskId = subtaskIdAliasRef.current.get(sub.id) ?? sub.id;
          const subPatch = { sortOrder: nextIndex };
          if (
            isBrowserOffline() ||
            pendingOfflineOpsRef.current?.createIds.has(remoteTaskId) ||
            pendingOfflineOpsRef.current?.subtaskCreateKeys.has(
              buildSubtaskCreateKey(remoteTaskId, remoteSubtaskId),
            )
          ) {
            enqueueTaskMutation(targetUserId, {
              domain: 'task',
              op: 'updateSubtask',
              entityId: remoteTaskId,
              subtaskId: remoteSubtaskId,
              patch: subPatch,
            });
            return;
          }
          void apiClient.tasks
            .updateSubtask(remoteTaskId, remoteSubtaskId, subPatch)
            .catch((error) => {
              if (isRetryableEntityError(error)) {
                enqueueTaskMutation(targetUserId, {
                  domain: 'task',
                  op: 'updateSubtask',
                  entityId: remoteTaskId,
                  subtaskId: remoteSubtaskId,
                  patch: subPatch,
                });
              }
            });
        });
      }

      const apiPatch: UpdateTaskPatch = {
        clientUpdatedAt: now,
      };
      let hasServerPatchField = false;

      if (patch.title !== undefined) {
        apiPatch.title = resolvedUpdatedTask.title;
        hasServerPatchField = true;
      }
      if (patch.description !== undefined) {
        apiPatch.description = resolvedUpdatedTask.description ?? null;
        hasServerPatchField = true;
      }
      if (patch.notes !== undefined) {
        apiPatch.embeddedNote = resolvedUpdatedTask.notes ?? null;
        hasServerPatchField = true;
      }
      if (patch.status !== undefined) {
        apiPatch.status = mapWorkspaceStatusToApi(resolvedUpdatedTask.status);
        apiPatch.completedAt = resolvedUpdatedTask.status === 'done' ? now : null;
        hasServerPatchField = true;
      }
      // Task API & D1 schema enforce non-null enum priority ('low' | 'medium' | 'high') and omit `tag`.
      // Only send schema-supported priority values; clearing priority to null stays local without being reverted.
      if (patch.priority !== undefined && resolvedUpdatedTask.priority !== null) {
        apiPatch.priority = resolvedUpdatedTask.priority;
        hasServerPatchField = true;
      }
      if (patch.dueLabel !== undefined || patch.dueTime !== undefined) {
        apiPatch.dueAt = parseWorkspaceDueToIso(
          resolvedUpdatedTask.dueLabel,
          resolvedUpdatedTask.dueTime,
        );
        hasServerPatchField = true;
      }
      if (patch.archived !== undefined) {
        apiPatch.archived = Boolean(resolvedUpdatedTask.archived);
        hasServerPatchField = true;
      }

      const clearedPriorityLocally = patch.priority === null;
      const existingPending = pendingPatchTimersRef.current.get(taskId);
      if (!hasServerPatchField && !existingPending) {
        return;
      }

      const isTextOnlyPatch =
        (patch.title !== undefined ||
          patch.description !== undefined ||
          patch.notes !== undefined) &&
        patch.status === undefined &&
        patch.priority === undefined &&
        patch.dueLabel === undefined &&
        patch.dueTime === undefined &&
        patch.archived === undefined &&
        patch.subtasks === undefined;

      const mergedPatch: UpdateTaskPatch = existingPending
        ? { ...existingPending.apiPatch, ...apiPatch }
        : apiPatch;
      if (existingPending) {
        clearTimeout(existingPending.timer);
        pendingPatchTimersRef.current.delete(taskId);
      }

      if (isTextOnlyPatch) {
        const timer = setTimeout(() => {
          flushPendingTaskPatch(taskId);
        }, 280);
        pendingPatchTimersRef.current.set(taskId, {
          timer,
          targetUserId,
          apiPatch: mergedPatch,
          clientUpdatedAt: now,
        });
        return;
      }

      const remoteId = taskIdAliasRef.current.get(taskId) ?? taskId;
      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueTaskMutation(targetUserId, {
          domain: 'task',
          op: 'update',
          entityId: remoteId,
          patch: mergedPatch,
        });
        return;
      }
      void apiClient.tasks
        .update(remoteId, mergedPatch)
        .then((serverTask) => {
          if (
            !mountedRef.current ||
            activeUserIdRef.current !== targetUserId ||
            !isRemoteEnabledRef.current
          ) {
            return;
          }
          taskVersionsRef.current.set(serverTask.id, serverTask.version);
          commitTasksForUser(targetUserId, (previous) =>
            previous.map((item) => {
              if (item.id !== taskId && item.id !== serverTask.id) {
                return item;
              }
              if (item.updatedAt !== now) {
                return item;
              }
              const mapped = mapApiTaskToWorkspace(serverTask, item);
              return clearedPriorityLocally ? { ...mapped, priority: null } : mapped;
            }),
          );
        })
        .catch((error) => {
          if (isRetryableEntityError(error)) {
            enqueueTaskMutation(targetUserId, {
              domain: 'task',
              op: 'update',
              entityId: remoteId,
              patch: mergedPatch,
            });
          }
        });
    },
    [
      apiClient,
      commitTasks,
      commitTasksForUser,
      enqueueTaskMutation,
      flushPendingTaskPatch,
      userId,
    ],
  );

  const toggleTaskDone = useCallback(
    (taskId: string) => {
      const now = new Date().toISOString();
      const targetUserId = userId;
      let nextStatus: WorkspaceTaskStatus | null = null;

      mutationEpochRef.current += 1;
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          const toggled: WorkspaceTaskStatus = task.status === 'done' ? 'pending' : 'done';
          nextStatus = toggled;
          return {
            ...task,
            status: toggled,
            updatedAt: now,
          };
        }),
      );

      if (!apiClient || nextStatus === null) {
        return;
      }

      const resolvedStatus: WorkspaceTaskStatus = nextStatus;
      const remoteId = taskIdAliasRef.current.get(taskId) ?? taskId;
      const apiPatch: UpdateTaskPatch = {
        status: mapWorkspaceStatusToApi(resolvedStatus),
        completedAt: resolvedStatus === 'done' ? now : null,
        clientUpdatedAt: now,
      };
      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueTaskMutation(targetUserId, {
          domain: 'task',
          op: 'update',
          entityId: remoteId,
          patch: apiPatch,
        });
        return;
      }
      void apiClient.tasks
        .update(remoteId, apiPatch)
        .then((serverTask) => {
          if (
            !mountedRef.current ||
            activeUserIdRef.current !== targetUserId ||
            !isRemoteEnabledRef.current
          ) {
            return;
          }
          taskVersionsRef.current.set(serverTask.id, serverTask.version);
        })
        .catch((error) => {
          if (isRetryableEntityError(error)) {
            enqueueTaskMutation(targetUserId, {
              domain: 'task',
              op: 'update',
              entityId: remoteId,
              patch: apiPatch,
            });
          }
        });
    },
    [apiClient, commitTasks, enqueueTaskMutation, userId],
  );

  const updateTaskStatus = useCallback(
    (taskId: string, status: WorkspaceTaskStatus) => {
      const now = new Date().toISOString();
      const targetUserId = userId;
      let matched = false;

      mutationEpochRef.current += 1;
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          matched = true;
          return { ...task, status, updatedAt: now };
        }),
      );

      if (!apiClient || !matched) {
        return;
      }

      const remoteId = taskIdAliasRef.current.get(taskId) ?? taskId;
      const apiPatch: UpdateTaskPatch = {
        status: mapWorkspaceStatusToApi(status),
        completedAt: status === 'done' ? now : null,
        clientUpdatedAt: now,
      };
      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueTaskMutation(targetUserId, {
          domain: 'task',
          op: 'update',
          entityId: remoteId,
          patch: apiPatch,
        });
        return;
      }
      void apiClient.tasks
        .update(remoteId, apiPatch)
        .then((serverTask) => {
          if (
            !mountedRef.current ||
            activeUserIdRef.current !== targetUserId ||
            !isRemoteEnabledRef.current
          ) {
            return;
          }
          taskVersionsRef.current.set(serverTask.id, serverTask.version);
        })
        .catch((error) => {
          if (isRetryableEntityError(error)) {
            enqueueTaskMutation(targetUserId, {
              domain: 'task',
              op: 'update',
              entityId: remoteId,
              patch: apiPatch,
            });
          }
        });
    },
    [apiClient, commitTasks, enqueueTaskMutation, userId],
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
      const targetUserId = userId;
      let nextCompleted: boolean | null = null;

      mutationEpochRef.current += 1;
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          const nextSubtasks = task.subtasks.map((sub) => {
            if (sub.id !== subtaskId) {
              return sub;
            }
            nextCompleted = !sub.completed;
            return { ...sub, completed: nextCompleted };
          });
          return {
            ...task,
            subtasks: nextSubtasks,
            updatedAt: now,
          };
        }),
      );

      if (!apiClient || nextCompleted === null) {
        return;
      }

      const resolvedCompleted: boolean = nextCompleted;
      const remoteTaskId = taskIdAliasRef.current.get(taskId) ?? taskId;
      const remoteSubtaskId = subtaskIdAliasRef.current.get(subtaskId) ?? subtaskId;
      const patch = { completed: resolvedCompleted };
      if (
        isBrowserOffline() ||
        pendingOfflineOpsRef.current?.createIds.has(remoteTaskId) ||
        pendingOfflineOpsRef.current?.subtaskCreateKeys.has(
          buildSubtaskCreateKey(remoteTaskId, remoteSubtaskId),
        )
      ) {
        enqueueTaskMutation(targetUserId, {
          domain: 'task',
          op: 'updateSubtask',
          entityId: remoteTaskId,
          subtaskId: remoteSubtaskId,
          patch,
        });
        return;
      }
      void apiClient.tasks.updateSubtask(remoteTaskId, remoteSubtaskId, patch).catch((error) => {
        if (isRetryableEntityError(error)) {
          enqueueTaskMutation(targetUserId, {
            domain: 'task',
            op: 'updateSubtask',
            entityId: remoteTaskId,
            subtaskId: remoteSubtaskId,
            patch,
          });
        }
      });
    },
    [apiClient, commitTasks, enqueueTaskMutation, userId],
  );

  const addSubtask = useCallback(
    (taskId: string, title: string) => {
      const cleanTitle = title.trim();
      if (cleanTitle.length === 0) {
        return;
      }
      const now = new Date().toISOString();
      const targetUserId = userId;
      const optimisticSubId = generateTaskId('sub');
      let matched = false;

      mutationEpochRef.current += 1;
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          matched = true;
          return {
            ...task,
            subtasks: [
              ...task.subtasks,
              { id: optimisticSubId, title: cleanTitle, completed: false },
            ],
            updatedAt: now,
          };
        }),
      );

      if (!apiClient || !matched) {
        return;
      }

      const remoteTaskId = taskIdAliasRef.current.get(taskId) ?? taskId;
      const payload = { title: cleanTitle, completed: false };
      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteTaskId)) {
        enqueueTaskMutation(targetUserId, {
          domain: 'task',
          op: 'addSubtask',
          entityId: remoteTaskId,
          subtaskId: optimisticSubId,
          payload,
        });
        return;
      }
      void apiClient.tasks
        .addSubtask(remoteTaskId, payload)
        .then((createdSub) => {
          if (
            !mountedRef.current ||
            activeUserIdRef.current !== targetUserId ||
            !isRemoteEnabledRef.current
          ) {
            return;
          }
          if (createdSub.id !== optimisticSubId) {
            subtaskIdAliasRef.current.set(optimisticSubId, createdSub.id);
          }
          commitTasksForUser(targetUserId, (previous) =>
            previous.map((task) => {
              if (task.id !== taskId && task.id !== remoteTaskId) {
                return task;
              }
              return {
                ...task,
                subtasks: task.subtasks.map((sub) =>
                  sub.id === optimisticSubId
                    ? { ...sub, id: createdSub.id, title: createdSub.title }
                    : sub,
                ),
              };
            }),
          );
        })
        .catch((error) => {
          if (isRetryableEntityError(error)) {
            enqueueTaskMutation(targetUserId, {
              domain: 'task',
              op: 'addSubtask',
              entityId: remoteTaskId,
              subtaskId: optimisticSubId,
              payload,
            });
          }
        });
    },
    [apiClient, commitTasks, commitTasksForUser, enqueueTaskMutation, userId],
  );

  const updateSubtask = useCallback(
    (taskId: string, subtaskId: string, title: string) => {
      const cleanTitle = title.trim();
      if (cleanTitle.length === 0) {
        return;
      }
      const now = new Date().toISOString();
      const targetUserId = userId;
      let matched = false;

      mutationEpochRef.current += 1;
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          const nextSubtasks = task.subtasks.map((sub) => {
            if (sub.id !== subtaskId) {
              return sub;
            }
            matched = true;
            return { ...sub, title: cleanTitle };
          });
          return matched ? { ...task, subtasks: nextSubtasks, updatedAt: now } : task;
        }),
      );

      if (!apiClient || !matched) {
        return;
      }
      const remoteTaskId = taskIdAliasRef.current.get(taskId) ?? taskId;
      const remoteSubtaskId = subtaskIdAliasRef.current.get(subtaskId) ?? subtaskId;
      const patch = { title: cleanTitle };
      if (
        isBrowserOffline() ||
        pendingOfflineOpsRef.current?.createIds.has(remoteTaskId) ||
        pendingOfflineOpsRef.current?.subtaskCreateKeys.has(
          buildSubtaskCreateKey(remoteTaskId, remoteSubtaskId),
        )
      ) {
        enqueueTaskMutation(targetUserId, {
          domain: 'task',
          op: 'updateSubtask',
          entityId: remoteTaskId,
          subtaskId: remoteSubtaskId,
          patch,
        });
        return;
      }
      void apiClient.tasks.updateSubtask(remoteTaskId, remoteSubtaskId, patch).catch((error) => {
        if (isRetryableEntityError(error)) {
          enqueueTaskMutation(targetUserId, {
            domain: 'task',
            op: 'updateSubtask',
            entityId: remoteTaskId,
            subtaskId: remoteSubtaskId,
            patch,
          });
        }
      });
    },
    [apiClient, commitTasks, enqueueTaskMutation, userId],
  );

  const reorderSubtasks = useCallback(
    (taskId: string, subtasks: readonly WorkspaceTaskSubtask[]) => {
      updateTask(taskId, { subtasks });
    },
    [updateTask],
  );

  const deleteSubtask = useCallback(
    (taskId: string, subtaskId: string) => {
      const now = new Date().toISOString();
      const targetUserId = userId;
      let matched = false;

      mutationEpochRef.current += 1;
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          const nextSubtasks = task.subtasks.filter((sub) => {
            if (sub.id === subtaskId) {
              matched = true;
              return false;
            }
            return true;
          });
          return matched ? { ...task, subtasks: nextSubtasks, updatedAt: now } : task;
        }),
      );

      if (!apiClient || !matched) {
        return;
      }
      const remoteTaskId = taskIdAliasRef.current.get(taskId) ?? taskId;
      const remoteSubtaskId = subtaskIdAliasRef.current.get(subtaskId) ?? subtaskId;
      if (
        isBrowserOffline() ||
        pendingOfflineOpsRef.current?.createIds.has(remoteTaskId) ||
        pendingOfflineOpsRef.current?.subtaskCreateKeys.has(
          buildSubtaskCreateKey(remoteTaskId, remoteSubtaskId),
        )
      ) {
        enqueueTaskMutation(targetUserId, {
          domain: 'task',
          op: 'deleteSubtask',
          entityId: remoteTaskId,
          subtaskId: remoteSubtaskId,
          clientUpdatedAt: now,
        });
        return;
      }
      void apiClient.sync
        .push({
          mutations: [
            {
              mutationId: generateTaskId('mut'),
              entityType: 'subtask',
              entityId: remoteSubtaskId,
              op: 'delete',
              clientUpdatedAt: now,
            },
          ],
        })
        .catch((error) => {
          if (isRetryableEntityError(error)) {
            enqueueTaskMutation(targetUserId, {
              domain: 'task',
              op: 'deleteSubtask',
              entityId: remoteTaskId,
              subtaskId: remoteSubtaskId,
              clientUpdatedAt: now,
            });
          }
        });
    },
    [apiClient, commitTasks, enqueueTaskMutation, userId],
  );

  const deleteTask = useCallback(
    (taskId: string) => {
      const targetUserId = userId;
      const pendingTimer = pendingPatchTimersRef.current.get(taskId);
      if (pendingTimer) {
        clearTimeout(pendingTimer.timer);
        pendingPatchTimersRef.current.delete(taskId);
      }
      const wasLocalOnly = localOnlyTaskIdsRef.current.delete(taskId);
      const remoteId = taskIdAliasRef.current.get(taskId) ?? taskId;
      deletedTaskIdsRef.current.add(taskId);
      deletedTaskIdsRef.current.add(remoteId);
      mutationEpochRef.current += 1;
      commitTasks((previous) => previous.filter((task) => task.id !== taskId));

      if (!apiClient || wasLocalOnly) {
        return;
      }

      if (isBrowserOffline() || pendingOfflineOpsRef.current?.createIds.has(remoteId)) {
        enqueueTaskMutation(targetUserId, {
          domain: 'task',
          op: 'delete',
          entityId: remoteId,
        });
        return;
      }

      void apiClient.tasks.delete(remoteId).catch((error) => {
        if (isRetryableEntityError(error)) {
          enqueueTaskMutation(targetUserId, {
            domain: 'task',
            op: 'delete',
            entityId: remoteId,
          });
        }
      });
    },
    [apiClient, commitTasks, enqueueTaskMutation, userId],
  );

  /** Undo for deleteTask: puts the exact snapshot back (no-op if it already exists). */
  const reinsertTask = useCallback(
    (snapshot: WorkspaceTaskItem) => {
      const remoteId = taskIdAliasRef.current.get(snapshot.id);
      deletedTaskIdsRef.current.delete(snapshot.id);
      if (remoteId) {
        deletedTaskIdsRef.current.delete(remoteId);
      }
      let inserted = false;

      mutationEpochRef.current += 1;
      commitTasks((previous) => {
        if (previous.some((task) => task.id === snapshot.id)) {
          return [...previous];
        }
        inserted = true;
        return [snapshot, ...previous];
      });

      if (inserted) {
        persistCreatedTask(userId, snapshot);
      }
    },
    [commitTasks, persistCreatedTask, userId],
  );

  return {
    tasks,
    archivedTasks,
    allTasks,
    addTask,
    addTasksBatch,
    updateTask,
    toggleTaskDone,
    updateTaskStatus,
    archiveTask,
    restoreTask,
    toggleSubtask,
    addSubtask,
    updateSubtask,
    reorderSubtasks,
    deleteSubtask,
    deleteTask,
    reinsertTask,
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
