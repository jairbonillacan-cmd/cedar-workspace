import type {
  AgentAction,
  AiExtractionOutput,
  ApiErrorCode,
  Note,
  ProposedEvent,
  ProposedInMind,
  ProposedTask,
} from '@cedar/domain';
import type { SyncSnapshot } from '@cedar/sync-core';
import { Button, Checkbox, IconButton, Input, cn } from '@cedar/ui';
import {
  Archive,
  Bot,
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  Flag,
  Lightbulb,
  ListChecks,
  ListFilter,
  Plus,
  RefreshCw,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotionConfig } from 'motion/react';
import {
  type CSSProperties,
  type ComponentType,
  type FormEvent,
  type MutableRefObject,
  type ReactNode,
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RollingNumber } from '../../components/RollingNumber';
import { LiquidMorphOverlay } from '../../components/morph';
import { morphListItemMotion } from '../../components/morph-motion';
import { useAuth } from '../../lib/auth-context';
import { useApiClient } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import { type RouterContextValue, useRouter } from '../../lib/router';
import {
  ALL_DAY_DURATION_THRESHOLD_MINUTES,
  type CreateWorkspaceEventInput,
  type WorkspaceCalendarEvent,
  addDaysToDateIso,
  clampDurationMinutes,
  clampHour,
  generateEventId,
  parseLocalDateIso,
  readStoredWorkspaceEvents,
  snapMinuteToQuarter,
  toLocalDateIso,
  writeStoredWorkspaceEvents,
} from '../calendar/useWorkspaceEvents';
import type { AcceptedProposalsBundle } from './AiProposalTray';
import type { TaskDetailModalProps } from './TaskDetailModal';
import type { TaskDockMode, TaskSideDockProps } from './TaskSideDock';
import {
  AI_ACTIVITY_EVENTS,
  type LocalAiActivityEntry,
  appendLocalAiActivity,
  buildAiActivityStorageKey,
  extractProposalsForNote,
  isAiAbortError,
  isAiQuotaError,
  isAiRemoteError,
  readLocalAiActivity,
  runNoteFeedbackForNote,
} from './aiLocalExtractor';
import {
  AI_EXTRACT_MAX_WAIT_MS,
  type AiSyncMode,
  computeAutoReconciliationPlan,
  resolveSmartExtractionDelayMs,
} from './aiNoteScheduler';
import type { LinkedSourceQuoteItem } from './sourceQuotesExtension';
import { useInMindItems } from './useInMindItems';
import { type UndoableTaskNotice, useUndoableTaskActions } from './useUndoableTaskActions';
import {
  type CreateWorkspaceTaskInput,
  type TasksFilterValue,
  type TasksGroupBy,
  type TasksSortBy,
  type WorkspaceTaskItem,
  type WorkspaceTaskStatus,
  getPriorityPresentation,
  getTaskDueTimestamp,
  getTaskStatusPresentation,
  priorityRank,
  useWorkspaceTasks,
} from './useWorkspaceTasks';

type ExtendedTaskDetailModalProps = TaskDetailModalProps & {
  readonly onUpdateSubtask?: (taskId: string, subtaskId: string, title: string) => void;
  readonly onDeleteSubtask?: (taskId: string, subtaskId: string) => void;
};

let cachedTaskSideDock: ComponentType<TaskSideDockProps> | null = null;

const loadTaskSideDock = () =>
  import('./TaskSideDock').then((module) => {
    cachedTaskSideDock = module.TaskSideDock;
    return { default: module.TaskSideDock };
  });

const LazyAgentAssistantPanel = lazy(() =>
  import('./AgentAssistantPanel').then((module) => ({ default: module.AgentAssistantPanel })),
);
const LazyAiActivityPanel = lazy(() =>
  import('./AiActivityPanel').then((module) => ({ default: module.AiActivityPanel })),
);
const LazyAiProposalTray = lazy(() =>
  import('./AiProposalTray').then((module) => ({ default: module.AiProposalTray })),
);
const LazyTaskSideDock = lazy(loadTaskSideDock);
const LazyTaskDetailModal = lazy(() =>
  import('./TaskDetailModal').then((module) => ({
    default: module.TaskDetailModal as ComponentType<ExtendedTaskDetailModalProps>,
  })),
);

export {
  type CreateWorkspaceTaskInput,
  type TasksFilterValue,
  type TasksGroupBy,
  type TasksSortBy,
  type UpdateWorkspaceTaskPatch,
  type UseWorkspaceTasksResult,
  type WorkspaceTaskItem,
  type WorkspaceTaskPriority,
  type WorkspaceTaskStatus,
  type WorkspaceTaskSubtask,
  getPriorityPresentation,
  getTaskStatusPresentation,
  priorityRank,
  readStoredWorkspaceTasks,
  useWorkspaceTasks,
  writeStoredWorkspaceTasks,
} from './useWorkspaceTasks';

function extractNoteQuoteCandidate(note: Note | null): string | null {
  if (!note) {
    return null;
  }
  const source = note.body.trim() || note.title?.trim() || '';
  if (source.length === 0) {
    return null;
  }
  const firstLine = source
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^[#>*\-\d.\s]+/, '')
        .replace(/<\/?u>/g, '')
        .replace(/\*\*|~~|\*/g, '')
        .trim(),
    )
    .find((line) => line.length > 0);
  if (!firstLine) {
    return null;
  }
  return firstLine.length > 96 ? `${firstLine.slice(0, 93)}…` : firstLine;
}

export const AI_EXTRACT_DEBOUNCE_MS = 2000;

type PanelDockMode = TaskDockMode | 'ai-activity' | 'agent';

function useOptionalRouter(): RouterContextValue | null {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

const shortDateFormatters: Partial<Record<'es' | 'en', Intl.DateTimeFormat>> = {};

function getShortDateFormatter(locale: 'es' | 'en'): Intl.DateTimeFormat {
  let formatter = shortDateFormatters[locale];
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
      day: 'numeric',
      month: 'short',
    });
    shortDateFormatters[locale] = formatter;
  }
  return formatter;
}

function resolveLocalTimezone(): string {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (typeof tz === 'string' && tz.trim().length > 0) {
        return tz.trim().slice(0, 64);
      }
    }
  } catch {
    // Fall back to UTC if environment Intl lacks timezone support.
  }
  return 'UTC';
}

function sortEventsChronologically(
  events: readonly WorkspaceCalendarEvent[],
): WorkspaceCalendarEvent[] {
  return [...events].sort((a, b) => {
    const dateDiff = a.dateIso.localeCompare(b.dateIso);
    if (dateDiff !== 0) {
      return dateDiff;
    }
    const startDiff = a.startHour * 60 + a.startMinute - (b.startHour * 60 + b.startMinute);
    if (startDiff !== 0) {
      return startDiff;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });
}

function formatProposedTaskDue(
  dueAt: string | null | undefined,
  locale: 'es' | 'en',
): { readonly dueLabel: string | null; readonly dueTime: string | null } {
  if (!dueAt) {
    return { dueLabel: null, dueTime: null };
  }
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) {
    return { dueLabel: null, dueTime: null };
  }

  const now = new Date();
  const dateIso = toLocalDateIso(date);
  const todayIso = toLocalDateIso(now);
  const tomorrowIso = addDaysToDateIso(todayIso, 1);

  let dueLabel: string;
  if (dateIso === todayIso) {
    dueLabel = locale === 'en' ? 'Today' : 'Hoy';
  } else if (dateIso === tomorrowIso) {
    dueLabel = locale === 'en' ? 'Tomorrow' : 'Mañana';
  } else {
    dueLabel = getShortDateFormatter(locale).format(date).replace(/\.$/, '');
  }

  const hours = date.getHours();
  const minutes = date.getMinutes();
  const dueTime =
    hours === 0 && minutes === 0
      ? null
      : `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;

  return { dueLabel, dueTime };
}

type ExtractableNoteSnapshot = Pick<Note, 'id' | 'title' | 'body' | 'transcript' | 'aiEnabled'>;

function hasNoteExtractableContent(note: Pick<Note, 'title' | 'body' | 'transcript'>): boolean {
  return (
    (note.title?.trim().length ?? 0) > 0 ||
    note.body.trim().length > 0 ||
    (note.transcript?.trim().length ?? 0) > 0
  );
}

function buildNoteContentFingerprint(note: Pick<Note, 'title' | 'body' | 'transcript'>): string {
  return `${note.title?.trim() ?? ''}|${note.body.trim()}|${note.transcript?.trim() ?? ''}`;
}

function TaskSubtasksDisclosure({
  open,
  isReducedMotion,
  ariaLabel,
  children,
}: {
  readonly open: boolean;
  readonly isReducedMotion: boolean;
  readonly ariaLabel: string;
  readonly children: ReactNode;
}): ReactNode {
  const [rendered, setRendered] = useState(open);

  if (open && !rendered) {
    setRendered(true);
  }

  useEffect(() => {
    if (open) {
      setRendered(true);
      return undefined;
    }
    if (isReducedMotion) {
      setRendered(false);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setRendered(false);
    }, 230);
    return () => window.clearTimeout(timer);
  }, [isReducedMotion, open]);

  if (!rendered) {
    return null;
  }

  return (
    <div
      className="cedar-task-subtasks-grid"
      data-open={open ? 'true' : 'false'}
      onTransitionEnd={(event) => {
        if (
          !open &&
          event.target === event.currentTarget &&
          event.propertyName === 'grid-template-rows'
        ) {
          setRendered(false);
        }
      }}
    >
      <div className="cedar-task-subtasks-grid__inner">
        <ul className="cedar-task-subtasks cedar-task-subtasks--external" aria-label={ariaLabel}>
          {children}
        </ul>
      </div>
    </div>
  );
}

export interface TasksSidePanelCounts {
  readonly openTaskCount: number;
  readonly linkedTaskCount: number;
  readonly pendingProposalCount: number;
}

export type TasksPanelNotice = UndoableTaskNotice;

export interface TasksSidePanelProps {
  readonly activeNote: Note | null;
  readonly isOnline?: boolean;
  readonly hideHeading?: boolean;
  readonly aiSyncMode?: AiSyncMode;
  readonly onAiSyncModeChange?: (mode: AiSyncMode) => void;
  readonly hoveredLinkedTaskId?: string | null;
  readonly focusedTaskSignal?: { readonly taskId: string; readonly seq: number } | null;
  readonly blurFlushSignal?: number;
  readonly feedbackHandlerRef?: React.MutableRefObject<
    ((instruction: string) => Promise<void>) | null
  >;
  readonly addTaskHandlerRef?: MutableRefObject<
    ((input: CreateWorkspaceTaskInput) => WorkspaceTaskItem | null) | null
  >;
  readonly onAiAnalyzingChange?: (analyzing: boolean) => void;
  readonly onSubmittingCaretFeedbackChange?: (submitting: boolean) => void;
  readonly onLinkedItemsChange?: (items: readonly LinkedSourceQuoteItem[]) => void;
  readonly onPanelCountsChange?: (counts: TasksSidePanelCounts) => void;
  readonly onFlushNoteSave?: (noteId?: string) => Promise<void>;
  readonly onSyncNow?: () => Promise<SyncSnapshot>;
  readonly onHoverSourceQuote?: (quote: string | null) => void;
  readonly onHoverLinkedTask?: (taskId: string | null, quote: string | null) => void;
  readonly onNotify?: (notice: TasksPanelNotice) => void;
  readonly className?: string;
}

interface StaggerStyle extends CSSProperties {
  '--stagger-index'?: number;
}

interface TaskGroupBucket {
  readonly key: string;
  readonly label: string | null;
  readonly items: readonly WorkspaceTaskItem[];
}

export const TasksSidePanel = memo(function TasksSidePanel({
  activeNote,
  isOnline,
  hideHeading = false,
  aiSyncMode = 'review',
  onAiSyncModeChange,
  hoveredLinkedTaskId = null,
  focusedTaskSignal = null,
  blurFlushSignal = 0,
  feedbackHandlerRef,
  addTaskHandlerRef,
  onAiAnalyzingChange,
  onSubmittingCaretFeedbackChange,
  onLinkedItemsChange,
  onPanelCountsChange,
  onFlushNoteSave,
  onSyncNow,
  onHoverSourceQuote,
  onHoverLinkedTask,
  onNotify,
  className,
}: TasksSidePanelProps): ReactNode {
  const { t, locale } = useI18n();
  const { user, credits, isAuthenticated, refreshCredits } = useAuth();
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion =
    Boolean(reduceMotionConfig) ||
    (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true');
  const apiClient = useApiClient();
  const router = useOptionalRouter();
  const userId = user?.id ?? 'local';
  const resolvedIsOnline =
    isOnline ??
    (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true);

  const {
    tasks,
    archivedTasks,
    addTask,
    addTasksBatch,
    updateTask,
    toggleTaskDone,
    updateTaskStatus,
    archiveTask: archiveTaskRaw,
    restoreTask,
    toggleSubtask,
    addSubtask,
    updateSubtask,
    deleteSubtask,
    deleteTask: removeTask,
    reinsertTask,
    allTasks,
  } = useWorkspaceTasks(userId);
  const {
    items: inMindItems,
    addItem: addInMindItem,
    deleteItem: deleteInMindItem,
  } = useInMindItems(userId);

  // Lightweight event helpers avoid eagerly mounting useWorkspaceEvents (and fetching /v1/calendar/events) on /notes boot.
  const addEvent = useCallback(
    (input: CreateWorkspaceEventInput): WorkspaceCalendarEvent | null => {
      const cleanTitle = input.title.trim();
      if (cleanTitle.length === 0) {
        return null;
      }
      const validDate = parseLocalDateIso(input.dateIso);
      if (validDate === null) {
        return null;
      }
      const now = new Date().toISOString();
      const clampedDuration = clampDurationMinutes(input.durationMinutes ?? 60);
      const allDay = Boolean(input.allDay) || clampedDuration >= ALL_DAY_DURATION_THRESHOLD_MINUTES;
      const startHour = allDay ? 0 : clampHour(input.startHour);
      const startMinute = allDay ? 0 : snapMinuteToQuarter(input.startMinute ?? 0);
      const durationMinutes = allDay ? 1440 : clampedDuration;
      const nextEvent: WorkspaceCalendarEvent = {
        id: generateEventId('evt'),
        title: cleanTitle,
        dateIso: toLocalDateIso(validDate),
        startHour,
        startMinute,
        durationMinutes,
        ...(allDay ? { allDay: true } : {}),
        notes: input.notes?.trim() ? input.notes.trim() : null,
        location: input.location?.trim() ? input.location.trim() : null,
        colorTone: input.colorTone ?? 'accent',
        createdAt: now,
        updatedAt: now,
      };
      const existing = readStoredWorkspaceEvents(userId);
      writeStoredWorkspaceEvents(userId, sortEventsChronologically([...existing, nextEvent]));

      if (isAuthenticated && user?.id === userId && apiClient) {
        const start = new Date(
          validDate.getFullYear(),
          validDate.getMonth(),
          validDate.getDate(),
          startHour,
          startMinute,
          0,
          0,
        );
        const end = allDay
          ? new Date(
              validDate.getFullYear(),
              validDate.getMonth(),
              validDate.getDate() + 1,
              0,
              0,
              0,
              0,
            )
          : new Date(start.getTime() + durationMinutes * 60_000);
        void apiClient.calendar
          .createEvent({
            id: nextEvent.id,
            title: nextEvent.title,
            description: nextEvent.notes ?? null,
            startAt: start.toISOString(),
            endAt: end.toISOString(),
            allDay,
            timezone: resolveLocalTimezone(),
            location: nextEvent.location ?? null,
            status: 'confirmed',
          })
          .catch(() => undefined);
      }

      return nextEvent;
    },
    [apiClient, isAuthenticated, user?.id, userId],
  );

  const deleteEvent = useCallback(
    (eventId: string) => {
      const existing = readStoredWorkspaceEvents(userId);
      writeStoredWorkspaceEvents(
        userId,
        existing.filter((item) => item.id !== eventId),
      );
      if (isAuthenticated && user?.id === userId && apiClient) {
        void apiClient.calendar.deleteEvent(eventId).catch(() => undefined);
      }
    },
    [apiClient, isAuthenticated, user?.id, userId],
  );

  // Destructive task actions confirm with an undoable pill notice.
  const { deleteTask, archiveTask } = useUndoableTaskActions({
    locale,
    allTasks,
    deleteTask: removeTask,
    reinsertTask,
    archiveTask: archiveTaskRaw,
    restoreTask,
    notify: onNotify,
  });

  useEffect(() => {
    if (!addTaskHandlerRef) {
      return;
    }
    addTaskHandlerRef.current = addTask;
    return () => {
      if (addTaskHandlerRef.current === addTask) {
        addTaskHandlerRef.current = null;
      }
    };
  }, [addTask, addTaskHandlerRef]);

  const [activeDock, setActiveDock] = useState<PanelDockMode>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const archivedBtnRef = useRef<HTMLButtonElement | null>(null);
  const filtersBtnRef = useRef<HTMLButtonElement | null>(null);
  const aiBtnRef = useRef<HTMLButtonElement | null>(null);
  const agentBtnRef = useRef<HTMLButtonElement | null>(null);
  const createBtnRef = useRef<HTMLButtonElement | null>(null);

  const activeDockTriggerEl =
    activeDock === 'archived'
      ? archivedBtnRef.current
      : activeDock === 'filters'
        ? filtersBtnRef.current
        : activeDock === 'ai-activity'
          ? aiBtnRef.current
          : activeDock === 'agent'
            ? agentBtnRef.current
            : activeDock === 'create'
              ? createBtnRef.current
              : null;
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [taskModalMounted, setTaskModalMounted] = useState(false);
  const [filterStatus, setFilterStatus] = useState<TasksFilterValue>('all');
  const [groupBy, setGroupBy] = useState<TasksGroupBy>('none');
  const [sortBy, setSortBy] = useState<TasksSortBy>('recent');
  const [showCompleted, setShowCompleted] = useState(true);

  const openTaskInspector = useCallback((taskId: string) => {
    setTaskModalMounted(true);
    setSelectedTaskId(taskId);
  }, []);

  const [collapsedTaskIds, setCollapsedTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const [addingSubtaskForId, setAddingSubtaskForId] = useState<string | null>(null);
  const [inlineSubtaskText, setInlineSubtaskText] = useState('');
  const [settlingTaskIds, setSettlingTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const settleTimersRef = useRef<Map<string, number>>(new Map());

  // Live non-chat AI proposal state & local activity log
  const [extraction, setExtraction] = useState<AiExtractionOutput | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [quotaError, setQuotaError] = useState<ApiErrorCode | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [trayResolvedAll, setTrayResolvedAll] = useState(false);
  const [aiActivityEntries, setAiActivityEntries] = useState<LocalAiActivityEntry[]>(() =>
    readLocalAiActivity(userId),
  );

  const mountedRef = useRef(true);
  const extractionSeqRef = useRef(0);
  const extractionAbortRef = useRef<AbortController | null>(null);
  const feedbackAbortRef = useRef<AbortController | null>(null);
  const lastAnalyzedFingerprintByNoteRef = useRef<Map<string, string>>(new Map());
  const cachedExtractionByNoteRef = useRef<Map<string, AiExtractionOutput>>(new Map());
  const prevTriggerRef = useRef<{ readonly noteId: string | null; readonly aiEnabled: boolean }>({
    noteId: null,
    aiEnabled: false,
  });

  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const inMindRef = useRef(inMindItems);
  inMindRef.current = inMindItems;
  const aiSyncModeRef = useRef(aiSyncMode);
  aiSyncModeRef.current = aiSyncMode;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const isAuthenticatedRef = useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const isOnlineRef = useRef(resolvedIsOnline);
  isOnlineRef.current = resolvedIsOnline;
  const apiBaseUrlRef = useRef(apiClient.baseUrl);
  apiBaseUrlRef.current = apiClient.baseUrl;
  const onFlushNoteSaveRef = useRef(onFlushNoteSave);
  onFlushNoteSaveRef.current = onFlushNoteSave;
  const onSyncNowRef = useRef(onSyncNow);
  onSyncNowRef.current = onSyncNow;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const firstDirtyAtRef = useRef<number | null>(null);
  const dirtySnapshotRef = useRef<ExtractableNoteSnapshot | null>(null);
  const lastBlurSignalRef = useRef(blurFlushSignal);
  const lastFocusedSeqRef = useRef(0);

  // Propagate live AI analyzing state up to NoteEditor toolbar status dot
  useEffect(() => {
    onAiAnalyzingChange?.(isAnalyzing);
  }, [isAnalyzing, onAiAnalyzingChange]);

  // Open task detail modal when user Cmd/Ctrl-clicks an inline source quote inside NoteEditor
  useEffect(() => {
    if (focusedTaskSignal && focusedTaskSignal.seq > lastFocusedSeqRef.current) {
      lastFocusedSeqRef.current = focusedTaskSignal.seq;
      openTaskInspector(focusedTaskSignal.taskId);
    }
  }, [focusedTaskSignal, openTaskInspector]);

  // Emit all items linked via sourceQuote to the active note for inline TipTap decoration
  const lastLinkedSignatureRef = useRef<string>('');
  useEffect(() => {
    if (!onLinkedItemsChange) {
      return;
    }
    const noteId = activeNote?.id ?? null;
    const linked: LinkedSourceQuoteItem[] = [];
    if (noteId) {
      for (const task of tasks) {
        if (task.sourceQuote && (task.noteId === null || task.noteId === noteId)) {
          linked.push({
            id: task.id,
            kind: 'task',
            title: task.title,
            sourceQuote: task.sourceQuote,
          });
        }
      }
      for (const item of inMindItems) {
        if (item.sourceQuote && item.sourceNoteId === noteId) {
          linked.push({
            id: item.id,
            kind: 'in_mind',
            title: item.title,
            sourceQuote: item.sourceQuote,
          });
        }
      }
    }
    const signature = linked
      .map((entry) => `${entry.id}:${entry.kind}:${entry.sourceQuote}`)
      .join('|');
    if (signature === lastLinkedSignatureRef.current) {
      return;
    }
    lastLinkedSignatureRef.current = signature;
    onLinkedItemsChange(linked);
  }, [activeNote?.id, inMindItems, onLinkedItemsChange, tasks]);

  useEffect(() => {
    mountedRef.current = true;
    const timers = settleTimersRef.current;
    // Warm TaskSideDock async chunk after initial paint so opening Create/Filters stays instant
    let idleHandle: number | null = null;
    let fallbackTimer: number | null = null;
    if (cachedTaskSideDock === null && typeof window !== 'undefined') {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleHandle = win.requestIdleCallback(() => {
          void loadTaskSideDock();
        });
      } else {
        fallbackTimer = window.setTimeout(() => {
          void loadTaskSideDock();
        }, 0);
      }
    }
    return () => {
      mountedRef.current = false;
      if (idleHandle !== null && typeof window !== 'undefined') {
        (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(
          idleHandle,
        );
      }
      if (fallbackTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(fallbackTimer);
      }
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;
      feedbackAbortRef.current?.abort();
      feedbackAbortRef.current = null;
      for (const id of timers.values()) {
        window.clearTimeout(id);
      }
      timers.clear();
    };
  }, []);

  const handleToggleTaskDoneWithMotion = useCallback(
    (task: WorkspaceTaskItem) => {
      const willComplete = task.status !== 'done';
      toggleTaskDone(task.id);
      if (typeof window === 'undefined') {
        return;
      }
      const existing = settleTimersRef.current.get(task.id);
      if (existing !== undefined) {
        window.clearTimeout(existing);
        settleTimersRef.current.delete(task.id);
      }
      if (willComplete) {
        setSettlingTaskIds((prev) => {
          const next = new Set(prev);
          next.add(task.id);
          return next;
        });
        const timer = window.setTimeout(() => {
          settleTimersRef.current.delete(task.id);
          if (mountedRef.current) {
            setSettlingTaskIds((prev) => {
              if (!prev.has(task.id)) {
                return prev;
              }
              const next = new Set(prev);
              next.delete(task.id);
              return next;
            });
          }
        }, 680);
        settleTimersRef.current.set(task.id, timer);
      } else {
        setSettlingTaskIds((prev) => {
          if (!prev.has(task.id)) {
            return prev;
          }
          const next = new Set(prev);
          next.delete(task.id);
          return next;
        });
      }
    },
    [toggleTaskDone],
  );

  // Keep local AI activity log synchronized across NoteEditor quick actions & browser tabs
  useEffect(() => {
    setAiActivityEntries(readLocalAiActivity(userId));
    if (typeof window === 'undefined') {
      return undefined;
    }
    const storageKey = buildAiActivityStorageKey(userId);
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey) {
        setAiActivityEntries(readLocalAiActivity(userId));
      }
    };
    const handleSyncEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ readonly key?: string }>).detail;
      if (!detail?.key || detail.key === storageKey) {
        setAiActivityEntries(readLocalAiActivity(userId));
      }
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener(AI_ACTIVITY_EVENTS.SYNC_EVENT, handleSyncEvent);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(AI_ACTIVITY_EVENTS.SYNC_EVENT, handleSyncEvent);
    };
  }, [userId]);

  const runExtractionForNote = useCallback(
    async (
      note: ExtractableNoteSnapshot,
      options?: { readonly forceReanalyze?: boolean },
    ): Promise<void> => {
      const seq = ++extractionSeqRef.current;
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;

      if (!note.aiEnabled || !hasNoteExtractableContent(note)) {
        if (mountedRef.current && extractionSeqRef.current === seq) {
          setExtraction(null);
          setIsAnalyzing(false);
          setQuotaError(null);
          setAiError(null);
          setTrayResolvedAll(false);
        }
        return;
      }

      const controller = new AbortController();
      extractionAbortRef.current = controller;

      if (mountedRef.current && extractionSeqRef.current === seq) {
        setIsAnalyzing(true);
        setQuotaError(null);
        setAiError(null);
        setTrayResolvedAll(false);
      }

      try {
        if (isAuthenticatedRef.current && isOnlineRef.current) {
          await onFlushNoteSaveRef.current?.(note.id);
          const firstSyncSnapshot = await onSyncNowRef.current?.();
          if (
            firstSyncSnapshot &&
            firstSyncSnapshot.pendingMutationsCount > 0 &&
            firstSyncSnapshot.state !== 'offline' &&
            firstSyncSnapshot.state !== 'error'
          ) {
            await onSyncNowRef.current?.();
          }

          if (
            !mountedRef.current ||
            extractionSeqRef.current !== seq ||
            controller.signal.aborted
          ) {
            return;
          }
        }

        const result = await extractProposalsForNote({
          note,
          existingTasks: tasksRef.current,
          apiBaseUrl: apiBaseUrlRef.current,
          isAuthenticated: isAuthenticatedRef.current,
          isOnline: isOnlineRef.current,
          locale: localeRef.current,
          forceReanalyze: options?.forceReanalyze,
          signal: controller.signal,
        });

        if (!mountedRef.current || extractionSeqRef.current !== seq || controller.signal.aborted) {
          return;
        }

        const analyzedFingerprint = buildNoteContentFingerprint(note);
        lastAnalyzedFingerprintByNoteRef.current.set(note.id, analyzedFingerprint);
        cachedExtractionByNoteRef.current.set(note.id, result.output);

        setExtraction(result.output);
        setQuotaError(null);
        setAiError(null);
        setIsAnalyzing(false);
        dirtySnapshotRef.current = null;
        firstDirtyAtRef.current = null;

        let createdCount = 0;
        let updatedCount = 0;

        if (aiSyncModeRef.current === 'auto') {
          const plan = computeAutoReconciliationPlan({
            extraction: result.output,
            activeNoteId: note.id,
            existingTasks: tasksRef.current,
            existingEvents: readStoredWorkspaceEvents(userIdRef.current),
            existingInMind: inMindRef.current,
            formatDue: (dueAt) => formatProposedTaskDue(dueAt, localeRef.current),
          });

          const createdTaskIds: string[] = [];
          const previousTaskSnapshots: WorkspaceTaskItem[] = [];
          const createdEventIds: string[] = [];
          const createdInMindIds: string[] = [];

          if (plan.tasksToCreate.length > 0) {
            const batchInputs: CreateWorkspaceTaskInput[] = plan.tasksToCreate.map((proposal) => {
              const { dueLabel, dueTime } = formatProposedTaskDue(
                proposal.dueAt,
                localeRef.current,
              );
              return {
                title: proposal.title,
                description: proposal.description ?? null,
                noteId: note.id,
                priority: proposal.priority ?? null,
                tag: plan.primaryTag,
                dueLabel,
                dueTime,
                sourceQuote: proposal.sourceQuote,
                subtaskTitles: proposal.subtasks ?? [],
              };
            });
            const createdTasks = addTasksBatch(batchInputs);
            for (const created of createdTasks) {
              createdTaskIds.push(created.id);
              createdCount += 1;
            }
          }

          for (const updateAction of plan.tasksToUpdate) {
            previousTaskSnapshots.push(updateAction.previous);
            const dueFormatted =
              updateAction.dueAt !== undefined
                ? formatProposedTaskDue(updateAction.dueAt, localeRef.current)
                : null;
            updateTask(updateAction.taskId, {
              ...(updateAction.title !== undefined ? { title: updateAction.title } : {}),
              ...(updateAction.priority !== undefined ? { priority: updateAction.priority } : {}),
              ...(updateAction.tag !== undefined ? { tag: updateAction.tag } : {}),
              ...(updateAction.sourceQuote !== undefined
                ? { sourceQuote: updateAction.sourceQuote }
                : {}),
              ...(dueFormatted
                ? { dueLabel: dueFormatted.dueLabel, dueTime: dueFormatted.dueTime }
                : {}),
            });
            for (const subTitle of updateAction.subtasksToAdd) {
              addSubtask(updateAction.taskId, subTitle);
            }
            updatedCount += 1;
          }

          for (const proposal of plan.eventsToCreate) {
            const startDate = new Date(proposal.startAt);
            const endDate = new Date(proposal.endAt);
            const safeStart = Number.isNaN(startDate.getTime()) ? new Date() : startDate;
            const rawDuration =
              !proposal.allDay && !Number.isNaN(endDate.getTime())
                ? Math.round((endDate.getTime() - safeStart.getTime()) / 60_000)
                : 60;
            const createdEv = addEvent({
              title: proposal.title,
              dateIso: toLocalDateIso(safeStart),
              startHour: proposal.allDay ? 9 : clampHour(safeStart.getHours()),
              startMinute: proposal.allDay ? 0 : snapMinuteToQuarter(safeStart.getMinutes()),
              durationMinutes: clampDurationMinutes(rawDuration > 0 ? rawDuration : 60),
              location: proposal.location ?? null,
              notes: proposal.description ?? proposal.sourceQuote ?? null,
              colorTone: 'accent',
            });
            if (createdEv) {
              createdEventIds.push(createdEv.id);
              createdCount += 1;
            }
          }

          for (const proposal of plan.inMindToCreate) {
            const createdIdea = addInMindItem({
              title: proposal.title,
              context: proposal.context ?? null,
              nudgeIntervalDays: proposal.suggestedNudgeDays,
              sourceNoteId: note.id,
              sourceQuote: proposal.sourceQuote,
            });
            if (createdIdea) {
              createdInMindIds.push(createdIdea.id);
              createdCount += 1;
            }
          }

          setTrayResolvedAll(true);

          const totalChanges = createdCount + updatedCount;
          if (totalChanges > 0) {
            const summaryTitle =
              localeRef.current === 'en'
                ? createdCount > 0 && updatedCount === 0
                  ? `Organized ${createdCount} ${createdCount === 1 ? 'item' : 'items'} from note`
                  : `Synced ${totalChanges} ${totalChanges === 1 ? 'change' : 'changes'} from note`
                : createdCount > 0 && updatedCount === 0
                  ? `Se organizaron ${createdCount} ${createdCount === 1 ? 'elemento' : 'elementos'} de la nota`
                  : `Se sincronizaron ${totalChanges} ${totalChanges === 1 ? 'cambio' : 'cambios'} de la nota`;

            onNotifyRef.current?.({
              tone: 'success',
              title: summaryTitle,
              action: {
                label: localeRef.current === 'en' ? 'Undo' : 'Deshacer',
                onClick: () => {
                  for (const id of createdTaskIds) {
                    removeTask(id);
                  }
                  for (const snap of previousTaskSnapshots) {
                    updateTask(snap.id, {
                      title: snap.title,
                      priority: snap.priority ?? null,
                      tag: snap.tag ?? null,
                      dueLabel: snap.dueLabel ?? null,
                      dueTime: snap.dueTime ?? null,
                      sourceQuote: snap.sourceQuote ?? null,
                    });
                  }
                  for (const evId of createdEventIds) {
                    deleteEvent(evId);
                  }
                  for (const ideaId of createdInMindIds) {
                    void deleteInMindItem(ideaId);
                  }
                },
              },
            });
          }
        }

        const actionableCount =
          aiSyncModeRef.current === 'auto'
            ? createdCount
            : result.output.tasks.filter((item) => item.reconciliationAction !== 'noop').length +
              result.output.events.filter((item) => item.reconciliationAction !== 'noop').length +
              result.output.inMindItems.filter((item) => item.reconciliationAction !== 'noop')
                .length;

        if (
          result.source === 'remote' ||
          actionableCount > 0 ||
          updatedCount > 0 ||
          options?.forceReanalyze
        ) {
          appendLocalAiActivity(userIdRef.current, {
            noteId: note.id,
            userId: userIdRef.current,
            actionType: result.actionType,
            status: 'completed',
            creditsCharged: result.creditsCharged,
            modelId: result.modelId,
            inputTokens: result.inputTokens ?? null,
            outputTokens: result.outputTokens ?? null,
            itemsCreated: actionableCount,
            itemsUpdated: updatedCount,
            summary: result.output.summary,
            mode: result.source,
          });
        }

        if (result.source === 'remote' && result.creditsCharged > 0) {
          void refreshCredits().catch(() => undefined);
        }
      } catch (error) {
        if (
          isAiAbortError(error) ||
          controller.signal.aborted ||
          !mountedRef.current ||
          extractionSeqRef.current !== seq
        ) {
          return;
        }
        setIsAnalyzing(false);
        if (isAiQuotaError(error)) {
          setQuotaError('INSUFFICIENT_CREDITS');
          setAiError(null);
          appendLocalAiActivity(userIdRef.current, {
            noteId: note.id,
            userId: userIdRef.current,
            actionType: 'text_extract',
            status: 'failed',
            creditsCharged: 0,
            modelId: null,
            itemsCreated: 0,
            summary: null,
            errorCode: 'INSUFFICIENT_CREDITS',
            mode: 'remote',
          });
          return;
        }

        const errorCode: ApiErrorCode = isAiRemoteError(error) ? error.code : 'INTERNAL_ERROR';
        const message = isAiRemoteError(error)
          ? error.message
          : localeRef.current === 'en'
            ? 'AI analysis failed on the server. Please try again.'
            : 'No se pudo completar el análisis con IA en el servidor. Intenta de nuevo.';
        setQuotaError(null);
        setAiError(message);
        appendLocalAiActivity(userIdRef.current, {
          noteId: note.id,
          userId: userIdRef.current,
          actionType: 'text_extract',
          status: 'failed',
          creditsCharged: 0,
          modelId: null,
          itemsCreated: 0,
          summary: message,
          errorCode,
          mode: 'remote',
        });
      }
    },
    [
      addEvent,
      addInMindItem,
      addSubtask,
      addTasksBatch,
      deleteEvent,
      deleteInMindItem,
      refreshCredits,
      removeTask,
      updateTask,
    ],
  );

  // Trigger AI extraction when aiEnabled turns ON or via smart writing-boundary debounce,
  // without burning credits when passively switching to an already-analyzed note.
  const activeNoteId = activeNote?.id ?? null;
  const activeNoteAiEnabled = activeNote?.aiEnabled ?? false;
  const activeNoteAiStatus = activeNote?.aiStatus ?? 'none';
  const isNoteQuotaBlocked =
    activeNote?.aiStatus === 'quota_blocked' || activeNote?.aiErrorCode === 'INSUFFICIENT_CREDITS';
  const activeNoteTitle = activeNote?.title ?? null;
  const activeNoteBody = activeNote?.body ?? '';
  const activeNoteTranscript = activeNote?.transcript ?? null;

  useEffect(() => {
    const prev = prevTriggerRef.current;
    prevTriggerRef.current = { noteId: activeNoteId, aiEnabled: activeNoteAiEnabled };

    if (prev.noteId !== activeNoteId) {
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;
      feedbackAbortRef.current?.abort();
      feedbackAbortRef.current = null;
    }

    if (!activeNoteId || !activeNoteAiEnabled) {
      extractionSeqRef.current += 1;
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      setExtraction(null);
      setIsAnalyzing(false);
      setQuotaError(null);
      setAiError(null);
      setTrayResolvedAll(false);
      return undefined;
    }

    if (isNoteQuotaBlocked) {
      extractionSeqRef.current += 1;
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      setExtraction(null);
      setIsAnalyzing(false);
      setQuotaError('INSUFFICIENT_CREDITS');
      setAiError(null);
      return undefined;
    }

    const snapshot: ExtractableNoteSnapshot = {
      id: activeNoteId,
      title: activeNoteTitle,
      body: activeNoteBody,
      transcript: activeNoteTranscript,
      aiEnabled: activeNoteAiEnabled,
    };

    if (!hasNoteExtractableContent(snapshot)) {
      extractionSeqRef.current += 1;
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      setExtraction(null);
      setIsAnalyzing(false);
      setQuotaError(null);
      setAiError(null);
      return undefined;
    }

    const fingerprint = buildNoteContentFingerprint(snapshot);
    const switchedNote = prev.noteId !== activeNoteId;
    const toggledAiOnSameNote = prev.noteId === activeNoteId && !prev.aiEnabled;

    if (toggledAiOnSameNote) {
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      void runExtractionForNote(snapshot);
      return undefined;
    }

    if (switchedNote) {
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      const lastFingerprint = lastAnalyzedFingerprintByNoteRef.current.get(activeNoteId);
      if (lastFingerprint === fingerprint) {
        setExtraction(cachedExtractionByNoteRef.current.get(activeNoteId) ?? null);
        setIsAnalyzing(false);
        setQuotaError(null);
        setAiError(null);
        setTrayResolvedAll(false);
        return undefined;
      }
      if (activeNoteAiStatus === 'ready' && isAuthenticatedRef.current && isOnlineRef.current) {
        lastAnalyzedFingerprintByNoteRef.current.set(activeNoteId, fingerprint);
        setExtraction(cachedExtractionByNoteRef.current.get(activeNoteId) ?? null);
        setIsAnalyzing(false);
        setQuotaError(null);
        setAiError(null);
        setTrayResolvedAll(false);
        return undefined;
      }
      void runExtractionForNote(snapshot);
      return undefined;
    }

    if (lastAnalyzedFingerprintByNoteRef.current.get(activeNoteId) === fingerprint) {
      return undefined;
    }

    dirtySnapshotRef.current = snapshot;
    const nowMs = Date.now();
    if (firstDirtyAtRef.current === null) {
      firstDirtyAtRef.current = nowMs;
    }
    const elapsedMs = nowMs - firstDirtyAtRef.current;
    const remainingMaxMs = Math.max(250, AI_EXTRACT_MAX_WAIT_MS - elapsedMs);
    const delayMs =
      aiSyncMode === 'auto'
        ? Math.min(resolveSmartExtractionDelayMs(activeNoteBody), remainingMaxMs)
        : AI_EXTRACT_DEBOUNCE_MS;

    const timer = window.setTimeout(() => {
      void runExtractionForNote(snapshot);
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    activeNoteAiEnabled,
    activeNoteAiStatus,
    activeNoteBody,
    activeNoteId,
    activeNoteTitle,
    activeNoteTranscript,
    aiSyncMode,
    isNoteQuotaBlocked,
    runExtractionForNote,
  ]);

  // Flush pending dirty note extraction immediately when the user blurs the editor
  useEffect(() => {
    if (blurFlushSignal === lastBlurSignalRef.current) {
      return;
    }
    lastBlurSignalRef.current = blurFlushSignal;
    const pendingSnapshot = dirtySnapshotRef.current;
    if (pendingSnapshot?.aiEnabled && hasNoteExtractableContent(pendingSnapshot)) {
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      void runExtractionForNote(pendingSnapshot);
    }
  }, [blurFlushSignal, runExtractionForNote]);

  // Inline caret feedback ("¿Qué quieres ajustar?") handler exposed via ref to NoteEditor
  const handleNoteFeedbackInstruction = useCallback(
    async (instruction: string): Promise<void> => {
      if (!activeNote || !instruction.trim()) {
        return;
      }
      feedbackAbortRef.current?.abort();
      const controller = new AbortController();
      feedbackAbortRef.current = controller;

      onSubmittingCaretFeedbackChange?.(true);
      try {
        if (isAuthenticatedRef.current && isOnlineRef.current) {
          await onFlushNoteSaveRef.current?.(activeNote.id);
          await onSyncNowRef.current?.();
          if (controller.signal.aborted || !mountedRef.current) {
            return;
          }
        }
        const result = await runNoteFeedbackForNote({
          note: { id: activeNote.id, title: activeNote.title, body: activeNote.body },
          instruction,
          existingTasks: tasksRef.current,
          apiBaseUrl: apiBaseUrlRef.current,
          isAuthenticated: isAuthenticatedRef.current,
          isOnline: isOnlineRef.current,
          locale: localeRef.current,
          signal: controller.signal,
        });

        if (controller.signal.aborted || !mountedRef.current) {
          return;
        }

        let createdCount = 0;
        let updatedCount = 0;

        if (result.output.tasksToCreate.length > 0) {
          const batchInputs: CreateWorkspaceTaskInput[] = result.output.tasksToCreate.map(
            (proposal) => {
              const { dueLabel, dueTime } = formatProposedTaskDue(
                proposal.dueAt,
                localeRef.current,
              );
              return {
                title: proposal.title,
                description: proposal.description ?? null,
                noteId: activeNote.id,
                priority: proposal.priority ?? null,
                dueLabel,
                dueTime,
                sourceQuote: proposal.sourceQuote,
                subtaskTitles: proposal.subtasks ?? [],
              };
            },
          );
          createdCount += addTasksBatch(batchInputs).length;
        }

        for (const patch of result.output.tasksToUpdate) {
          const dueFormatted =
            patch.dueAt !== undefined
              ? formatProposedTaskDue(patch.dueAt, localeRef.current)
              : null;
          updateTask(patch.taskId, {
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.description !== undefined ? { description: patch.description } : {}),
            ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.tag !== undefined ? { tag: patch.tag } : {}),
            ...(patch.sourceQuote !== undefined ? { sourceQuote: patch.sourceQuote } : {}),
            ...(dueFormatted
              ? { dueLabel: dueFormatted.dueLabel, dueTime: dueFormatted.dueTime }
              : {}),
          });
          for (const subTitle of patch.subtasksToAdd ?? []) {
            addSubtask(patch.taskId, subTitle);
          }
          updatedCount += 1;
        }

        for (const archiveId of result.output.taskIdsToArchive) {
          archiveTaskRaw(archiveId);
          updatedCount += 1;
        }

        for (const proposal of result.output.eventsToCreate) {
          const startDate = new Date(proposal.startAt);
          const endDate = new Date(proposal.endAt);
          const safeStart = Number.isNaN(startDate.getTime()) ? new Date() : startDate;
          const rawDuration =
            !proposal.allDay && !Number.isNaN(endDate.getTime())
              ? Math.round((endDate.getTime() - safeStart.getTime()) / 60_000)
              : 60;
          addEvent({
            title: proposal.title,
            dateIso: toLocalDateIso(safeStart),
            startHour: proposal.allDay ? 9 : clampHour(safeStart.getHours()),
            startMinute: proposal.allDay ? 0 : snapMinuteToQuarter(safeStart.getMinutes()),
            durationMinutes: clampDurationMinutes(rawDuration > 0 ? rawDuration : 60),
            location: proposal.location ?? null,
            notes: proposal.description ?? proposal.sourceQuote ?? null,
            colorTone: 'accent',
          });
          createdCount += 1;
        }

        for (const proposal of result.output.inMindToCreate) {
          addInMindItem({
            title: proposal.title,
            context: proposal.context ?? null,
            nudgeIntervalDays: proposal.suggestedNudgeDays,
            sourceNoteId: activeNote.id,
            sourceQuote: proposal.sourceQuote,
          });
          createdCount += 1;
        }

        appendLocalAiActivity(userIdRef.current, {
          noteId: activeNote.id,
          userId: userIdRef.current,
          actionType: 'reconcile',
          status: 'completed',
          creditsCharged: result.creditsCharged,
          modelId: result.modelId,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          itemsCreated: createdCount,
          itemsUpdated: updatedCount,
          summary: result.output.reply,
          mode: result.source,
          label: localeRef.current === 'en' ? 'Inline note adjustment' : 'Ajuste desde la nota',
        });

        if (result.source === 'remote' && result.creditsCharged > 0) {
          void refreshCredits().catch(() => undefined);
        }

        onNotifyRef.current?.({
          tone: 'success',
          title: result.output.reply,
        });
      } catch (error) {
        if (isAiAbortError(error) || controller.signal.aborted) {
          return;
        }
        const errorText = isAiQuotaError(error)
          ? localeRef.current === 'en'
            ? 'No AI credits available.'
            : 'Sin créditos de IA disponibles.'
          : isAiRemoteError(error)
            ? error.message
            : localeRef.current === 'en'
              ? 'Could not apply adjustment.'
              : 'No se pudo aplicar el ajuste.';
        onNotifyRef.current?.({
          tone: isAiQuotaError(error) ? 'warning' : 'danger',
          title: errorText,
        });
      } finally {
        if (feedbackAbortRef.current === controller) {
          feedbackAbortRef.current = null;
        }
        onSubmittingCaretFeedbackChange?.(false);
      }
    },
    [
      activeNote,
      addEvent,
      addInMindItem,
      addSubtask,
      addTasksBatch,
      archiveTaskRaw,
      onSubmittingCaretFeedbackChange,
      refreshCredits,
      updateTask,
    ],
  );

  useEffect(() => {
    if (!feedbackHandlerRef) {
      return undefined;
    }
    feedbackHandlerRef.current = handleNoteFeedbackInstruction;
    return () => {
      if (feedbackHandlerRef.current === handleNoteFeedbackInstruction) {
        feedbackHandlerRef.current = null;
      }
    };
  }, [feedbackHandlerRef, handleNoteFeedbackInstruction]);

  // Execute approved actions from the floating Agent assistant panel
  const handleExecuteAgentActions = useCallback(
    (actions: readonly AgentAction[]): readonly string[] => {
      const summaries: string[] = [];
      for (const action of actions) {
        switch (action.kind) {
          case 'create_task': {
            const { dueLabel, dueTime } = formatProposedTaskDue(action.task.dueAt, locale);
            addTask({
              title: action.task.title,
              description: action.task.description ?? null,
              noteId: activeNote?.id ?? null,
              priority: action.task.priority ?? null,
              dueLabel,
              dueTime,
              sourceQuote: action.task.sourceQuote,
              subtaskTitles: action.task.subtasks ?? [],
            });
            summaries.push(
              locale === 'en' ? `Created: ${action.task.title}` : `Creada: ${action.task.title}`,
            );
            break;
          }
          case 'update_task': {
            const dueFormatted =
              action.dueAt !== undefined ? formatProposedTaskDue(action.dueAt, locale) : null;
            updateTask(action.taskId, {
              ...(action.title !== undefined ? { title: action.title } : {}),
              ...(action.description !== undefined ? { description: action.description } : {}),
              ...(action.priority !== undefined ? { priority: action.priority } : {}),
              ...(action.status !== undefined ? { status: action.status } : {}),
              ...(action.tag !== undefined ? { tag: action.tag } : {}),
              ...(dueFormatted
                ? { dueLabel: dueFormatted.dueLabel, dueTime: dueFormatted.dueTime }
                : {}),
            });
            for (const subTitle of action.subtasksToAdd ?? []) {
              addSubtask(action.taskId, subTitle);
            }
            summaries.push(
              locale === 'en'
                ? `Updated: ${action.title ?? action.taskTitle ?? 'task'}`
                : `Actualizada: ${action.title ?? action.taskTitle ?? 'tarea'}`,
            );
            break;
          }
          case 'complete_task': {
            updateTaskStatus(action.taskId, action.completed ? 'done' : 'pending');
            summaries.push(
              locale === 'en'
                ? `${action.completed ? 'Completed' : 'Reopened'}: ${action.taskTitle ?? 'task'}`
                : `${action.completed ? 'Completada' : 'Reabierta'}: ${action.taskTitle ?? 'tarea'}`,
            );
            break;
          }
          case 'archive_task': {
            archiveTask(action.taskId);
            summaries.push(
              locale === 'en'
                ? `Archived: ${action.taskTitle ?? 'task'}`
                : `Archivada: ${action.taskTitle ?? 'tarea'}`,
            );
            break;
          }
          case 'delete_task': {
            deleteTask(action.taskId);
            summaries.push(
              locale === 'en' ? `Deleted: ${action.taskTitle}` : `Eliminada: ${action.taskTitle}`,
            );
            break;
          }
          case 'create_event': {
            const startDate = new Date(action.event.startAt);
            const endDate = new Date(action.event.endAt);
            const safeStart = Number.isNaN(startDate.getTime()) ? new Date() : startDate;
            const rawDuration =
              !action.event.allDay && !Number.isNaN(endDate.getTime())
                ? Math.round((endDate.getTime() - safeStart.getTime()) / 60_000)
                : 60;
            addEvent({
              title: action.event.title,
              dateIso: toLocalDateIso(safeStart),
              startHour: action.event.allDay ? 9 : clampHour(safeStart.getHours()),
              startMinute: action.event.allDay ? 0 : snapMinuteToQuarter(safeStart.getMinutes()),
              durationMinutes: clampDurationMinutes(rawDuration > 0 ? rawDuration : 60),
              location: action.event.location ?? null,
              notes: action.event.description ?? action.event.sourceQuote ?? null,
              colorTone: 'accent',
            });
            summaries.push(
              locale === 'en'
                ? `Scheduled: ${action.event.title}`
                : `Agendado: ${action.event.title}`,
            );
            break;
          }
          case 'create_in_mind': {
            addInMindItem({
              title: action.item.title,
              context: action.item.context ?? null,
              nudgeIntervalDays: action.item.suggestedNudgeDays,
              sourceNoteId: activeNote?.id ?? null,
              sourceQuote: action.item.sourceQuote,
            });
            summaries.push(
              locale === 'en'
                ? `Saved idea: ${action.item.title}`
                : `En mente: ${action.item.title}`,
            );
            break;
          }
        }
      }
      return summaries;
    },
    [
      activeNote?.id,
      addEvent,
      addInMindItem,
      addSubtask,
      addTask,
      archiveTask,
      deleteTask,
      locale,
      updateTask,
      updateTaskStatus,
    ],
  );

  const handleReanalyze = useCallback(() => {
    if (!activeNote) {
      return;
    }
    void runExtractionForNote(activeNote, { forceReanalyze: true });
  }, [activeNote, runExtractionForNote]);

  const handleClearAiActivity = useCallback(() => {
    const storageKey = buildAiActivityStorageKey(userId);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(storageKey);
        window.dispatchEvent(
          new CustomEvent(AI_ACTIVITY_EVENTS.SYNC_EVENT, { detail: { key: storageKey } }),
        );
      }
    } catch {
      // Ignore restricted storage mode errors.
    }
    setAiActivityEntries([]);
  }, [userId]);

  const handleAcceptProposedTask = useCallback(
    (proposal: ProposedTask) => {
      const { dueLabel, dueTime } = formatProposedTaskDue(proposal.dueAt, locale);
      const primaryTag = extraction?.tags[0]?.name ?? null;
      addTask({
        title: proposal.title,
        description: proposal.description ?? null,
        noteId: activeNote?.id ?? null,
        priority: proposal.priority ?? null,
        tag: primaryTag,
        dueLabel,
        dueTime,
        sourceQuote: proposal.sourceQuote,
        subtaskTitles: proposal.subtasks ?? [],
      });
      onNotify?.({
        tone: 'success',
        title:
          locale === 'en' ? `Task added: ${proposal.title}` : `Tarea añadida: ${proposal.title}`,
      });
    },
    [activeNote?.id, addTask, extraction?.tags, locale, onNotify],
  );

  const handleAcceptProposedEvent = useCallback(
    (proposal: ProposedEvent) => {
      const startDate = new Date(proposal.startAt);
      const endDate = new Date(proposal.endAt);
      const safeStart = Number.isNaN(startDate.getTime()) ? new Date() : startDate;
      const rawDuration =
        !proposal.allDay && !Number.isNaN(endDate.getTime())
          ? Math.round((endDate.getTime() - safeStart.getTime()) / 60_000)
          : 60;

      addEvent({
        title: proposal.title,
        dateIso: toLocalDateIso(safeStart),
        startHour: proposal.allDay ? 9 : clampHour(safeStart.getHours()),
        startMinute: proposal.allDay ? 0 : snapMinuteToQuarter(safeStart.getMinutes()),
        durationMinutes: clampDurationMinutes(rawDuration > 0 ? rawDuration : 60),
        location: proposal.location ?? null,
        notes: proposal.description ?? proposal.sourceQuote ?? null,
        colorTone: 'accent',
      });
      onNotify?.({
        tone: 'success',
        title:
          locale === 'en'
            ? `Event added to calendar: ${proposal.title}`
            : `Evento añadido al calendario: ${proposal.title}`,
      });
    },
    [addEvent, locale, onNotify],
  );

  const handleAcceptProposedInMind = useCallback(
    (proposal: ProposedInMind) => {
      addInMindItem({
        title: proposal.title,
        context: proposal.context ?? null,
        nudgeIntervalDays: proposal.suggestedNudgeDays,
        sourceNoteId: activeNote?.id ?? null,
        sourceQuote: proposal.sourceQuote,
      });
      onNotify?.({
        tone: 'neutral',
        title:
          locale === 'en'
            ? `Saved to In mind: ${proposal.title}`
            : `Guardado en En mente: ${proposal.title}`,
      });
    },
    [activeNote?.id, addInMindItem, locale, onNotify],
  );

  const handleAcceptAllProposals = useCallback(
    (bundle: AcceptedProposalsBundle) => {
      const primaryTag = bundle.tags[0]?.name ?? extraction?.tags[0]?.name ?? null;
      if (bundle.tasks.length > 0) {
        const batchInputs: CreateWorkspaceTaskInput[] = bundle.tasks.map((proposal) => {
          const { dueLabel, dueTime } = formatProposedTaskDue(proposal.dueAt, locale);
          return {
            title: proposal.title,
            description: proposal.description ?? null,
            noteId: activeNote?.id ?? null,
            priority: proposal.priority ?? null,
            tag: primaryTag,
            dueLabel,
            dueTime,
            sourceQuote: proposal.sourceQuote,
            subtaskTitles: proposal.subtasks ?? [],
          };
        });
        addTasksBatch(batchInputs);
      }
      for (const proposal of bundle.events) {
        const startDate = new Date(proposal.startAt);
        const endDate = new Date(proposal.endAt);
        const safeStart = Number.isNaN(startDate.getTime()) ? new Date() : startDate;
        const rawDuration =
          !proposal.allDay && !Number.isNaN(endDate.getTime())
            ? Math.round((endDate.getTime() - safeStart.getTime()) / 60_000)
            : 60;
        addEvent({
          title: proposal.title,
          dateIso: toLocalDateIso(safeStart),
          startHour: proposal.allDay ? 9 : clampHour(safeStart.getHours()),
          startMinute: proposal.allDay ? 0 : snapMinuteToQuarter(safeStart.getMinutes()),
          durationMinutes: clampDurationMinutes(rawDuration > 0 ? rawDuration : 60),
          location: proposal.location ?? null,
          notes: proposal.description ?? proposal.sourceQuote ?? null,
          colorTone: 'accent',
        });
      }
      for (const proposal of bundle.inMindItems) {
        addInMindItem({
          title: proposal.title,
          context: proposal.context ?? null,
          nudgeIntervalDays: proposal.suggestedNudgeDays,
          sourceNoteId: activeNote?.id ?? null,
          sourceQuote: proposal.sourceQuote,
        });
      }
      setTrayResolvedAll(true);
      const totalAccepted = bundle.tasks.length + bundle.events.length + bundle.inMindItems.length;
      if (totalAccepted > 0) {
        const onlyInMind =
          bundle.tasks.length === 0 && bundle.events.length === 0 && bundle.inMindItems.length > 0;
        onNotify?.({
          tone: onlyInMind ? 'neutral' : 'success',
          title: onlyInMind
            ? locale === 'en'
              ? 'Saved to In mind'
              : 'Guardado en En mente'
            : locale === 'en'
              ? `${totalAccepted} ${totalAccepted === 1 ? 'proposal' : 'proposals'} accepted`
              : `${totalAccepted} ${totalAccepted === 1 ? 'propuesta aceptada' : 'propuestas aceptadas'}`,
        });
      }
    },
    [activeNote?.id, addEvent, addInMindItem, addTasksBatch, extraction?.tags, locale, onNotify],
  );

  const handleDismissAllProposals = useCallback(() => {
    setTrayResolvedAll(true);
  }, []);

  const noteQuoteCandidate = useMemo(() => extractNoteQuoteCandidate(activeNote), [activeNote]);

  const selectedTask = useMemo(
    () => (selectedTaskId ? (tasks.find((item) => item.id === selectedTaskId) ?? null) : null),
    [selectedTaskId, tasks],
  );

  const counts = useMemo(() => {
    let pending = 0;
    let inProgress = 0;
    let done = 0;
    let linkedOpen = 0;
    for (const task of tasks) {
      if (task.status === 'done') {
        done += 1;
      } else if (task.status === 'in_progress') {
        inProgress += 1;
        if (activeNoteId && task.noteId === activeNoteId) {
          linkedOpen += 1;
        }
      } else {
        pending += 1;
        if (activeNoteId && task.noteId === activeNoteId) {
          linkedOpen += 1;
        }
      }
    }
    return {
      all: tasks.length,
      open: pending + inProgress,
      linkedOpen,
      pending,
      inProgress,
      done,
    };
  }, [activeNoteId, tasks]);

  const pendingProposalCount = useMemo(() => {
    if (!activeNote?.aiEnabled || aiSyncMode === 'auto' || trayResolvedAll || !extraction) {
      return 0;
    }
    return (
      extraction.tasks.filter((item) => item.reconciliationAction !== 'noop').length +
      extraction.events.filter((item) => item.reconciliationAction !== 'noop').length +
      extraction.inMindItems.filter((item) => item.reconciliationAction !== 'noop').length
    );
  }, [activeNote?.aiEnabled, aiSyncMode, extraction, trayResolvedAll]);

  useEffect(() => {
    onPanelCountsChange?.({
      openTaskCount: counts.open,
      linkedTaskCount: counts.linkedOpen,
      pendingProposalCount,
    });
  }, [counts.linkedOpen, counts.open, onPanelCountsChange, pendingProposalCount]);

  const hasCustomFilters =
    filterStatus !== 'all' || groupBy !== 'none' || sortBy !== 'recent' || !showCompleted;

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            filterTasks: 'Filters',
            archivedLabel: 'Archived',
            newTask: 'New task',
            createFirstTask: 'Create first task',
            pending: 'Pending',
            subtaskPlaceholder: 'Add subtask…',
            addSubtaskAction: 'Add subtask',
            deleteTask: 'Delete task',
            toggleSubtasks: 'Toggle subtasks',
            emptyFiltered: 'No tasks match these filters',
            clearFilter: 'Reset filters',
            aiReady: 'Plan with AI active for this note',
            reanalyze: 'Re-analyze',
            cycleStatus: 'Change status',
            noTagGroup: 'General',
            noPriorityGroup: 'No priority',
            inMind: 'In mind',
            agentLabel: 'Assistant',
            agentTitle: 'Open AI assistant',
          }
        : {
            filterTasks: 'Filtros',
            archivedLabel: 'Archivadas',
            newTask: 'Nueva tarea',
            createFirstTask: 'Crear primera tarea',
            pending: 'Pendiente',
            subtaskPlaceholder: 'Añadir subtarea…',
            addSubtaskAction: 'Añadir subtarea',
            deleteTask: 'Eliminar tarea',
            toggleSubtasks: 'Mostrar u ocultar subtareas',
            emptyFiltered: 'No hay tareas con estos filtros',
            clearFilter: 'Restablecer',
            aiReady: 'Planear con IA activo en esta nota',
            reanalyze: 'Re-analizar',
            cycleStatus: 'Cambiar estado',
            noTagGroup: 'General',
            noPriorityGroup: 'Sin prioridad',
            inMind: 'En mente',
            agentLabel: 'Agente',
            agentTitle: 'Abrir asistente de IA',
          },
    [locale],
  );

  const visibleTasks = useMemo(() => {
    const filtered = tasks.filter((task) => {
      if (!showCompleted && task.status === 'done') {
        return false;
      }
      if (filterStatus === 'pending') {
        return task.status === 'pending';
      }
      if (filterStatus === 'in_progress') {
        return task.status === 'in_progress';
      }
      if (filterStatus === 'done') {
        return task.status === 'done';
      }
      return true;
    });

    const sorted = [...filtered];
    const nowForSort = sortBy === 'due' ? new Date() : undefined;
    sorted.sort((a, b) => {
      if (sortBy === 'priority') {
        const diff = priorityRank(a.priority) - priorityRank(b.priority);
        if (diff !== 0) {
          return diff;
        }
      } else if (sortBy === 'title') {
        return a.title.localeCompare(b.title, locale);
      } else if (sortBy === 'due') {
        const aDueTs = getTaskDueTimestamp(a, nowForSort);
        const bDueTs = getTaskDueTimestamp(b, nowForSort);
        if (aDueTs !== bDueTs) {
          return aDueTs - bDueTs;
        }
      } else {
        const aDone = a.status === 'done' ? 1 : 0;
        const bDone = b.status === 'done' ? 1 : 0;
        if (aDone !== bDone) {
          return aDone - bDone;
        }
      }
      return b.createdAt.localeCompare(a.createdAt);
    });
    return sorted;
  }, [filterStatus, locale, showCompleted, sortBy, tasks]);

  const groupedTasks = useMemo<readonly TaskGroupBucket[]>(() => {
    if (groupBy === 'none' || visibleTasks.length === 0) {
      return [{ key: 'all', label: null, items: visibleTasks }];
    }

    const map = new Map<string, { label: string; items: WorkspaceTaskItem[] }>();

    for (const task of visibleTasks) {
      let key: string;
      let label: string;
      if (groupBy === 'status') {
        key = task.status;
        label = getTaskStatusPresentation(task.status, locale).label;
      } else if (groupBy === 'priority') {
        key = task.priority ?? 'none';
        label = task.priority
          ? getPriorityPresentation(task.priority, locale).label
          : copy.noPriorityGroup;
      } else {
        key = task.tag?.toLowerCase() ?? 'general';
        label = task.tag ?? copy.noTagGroup;
      }

      const bucket = map.get(key);
      if (bucket) {
        bucket.items.push(task);
      } else {
        map.set(key, { label, items: [task] });
      }
    }

    return Array.from(map.entries()).map(([key, value]) => ({
      key,
      label: value.label,
      items: value.items,
    }));
  }, [copy.noPriorityGroup, copy.noTagGroup, groupBy, locale, visibleTasks]);

  const resetFilters = useCallback(() => {
    setFilterStatus('all');
    setGroupBy('none');
    setSortBy('recent');
    setShowCompleted(true);
  }, []);

  const toggleSubtasksVisibility = (taskId: string) => {
    setCollapsedTaskIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) {
        next.delete(taskId);
      } else {
        next.add(taskId);
      }
      return next;
    });
  };

  const handleCycleStatus = (task: WorkspaceTaskItem) => {
    const nextStatus: WorkspaceTaskStatus =
      task.status === 'pending'
        ? 'in_progress'
        : task.status === 'in_progress'
          ? 'done'
          : 'pending';
    updateTaskStatus(task.id, nextStatus);
  };

  const handleInlineSubtaskSubmit = (event: FormEvent<HTMLFormElement>, taskId: string) => {
    event.preventDefault();
    const clean = inlineSubtaskText.trim();
    if (clean.length === 0) {
      return;
    }
    addSubtask(taskId, clean);
    setInlineSubtaskText('');
    setAddingSubtaskForId(null);
    setCollapsedTaskIds((prev) => {
      if (!prev.has(taskId)) {
        return prev;
      }
      const next = new Set(prev);
      next.delete(taskId);
      return next;
    });
  };

  const renderTaskRow = (task: WorkspaceTaskItem, index: number) => {
    const isDone = task.status === 'done';
    const statusMeta = getTaskStatusPresentation(task.status, locale);
    const priorityMeta = task.priority ? getPriorityPresentation(task.priority, locale) : null;
    const hasSubtasks = task.subtasks.length > 0;
    const isSubtasksExpanded = !collapsedTaskIds.has(task.id);
    const completedSubtasks = task.subtasks.filter((sub) => sub.completed).length;
    const isLinkedToCurrentNote =
      Boolean(task.sourceQuote) && (task.noteId === null || task.noteId === activeNote?.id);
    const staggerStyle: StaggerStyle = { '--stagger-index': Math.min(index, 6) };

    const hasMeta =
      task.status === 'in_progress' ||
      Boolean(priorityMeta) ||
      Boolean(task.tag) ||
      Boolean(task.dueLabel) ||
      Boolean(task.dueTime);

    const isJustSettling = settlingTaskIds.has(task.id);
    const isQuoteLit = hoveredLinkedTaskId !== null && hoveredLinkedTaskId === task.id;

    return (
      <motion.li
        key={task.id}
        {...morphListItemMotion}
        style={staggerStyle}
        data-task-morph-id={task.id}
        data-task-status={task.status}
        data-linked-note={isLinkedToCurrentNote ? 'true' : undefined}
        data-quote-lit={isQuoteLit ? 'true' : undefined}
        className="cedar-task-item"
        onMouseEnter={() => {
          if (isLinkedToCurrentNote && task.sourceQuote) {
            onHoverSourceQuote?.(task.sourceQuote);
            onHoverLinkedTask?.(task.id, task.sourceQuote);
          }
        }}
        onMouseLeave={() => {
          if (isLinkedToCurrentNote) {
            onHoverSourceQuote?.(null);
            onHoverLinkedTask?.(null, null);
          }
        }}
        onFocus={() => {
          if (isLinkedToCurrentNote && task.sourceQuote) {
            onHoverSourceQuote?.(task.sourceQuote);
            onHoverLinkedTask?.(task.id, task.sourceQuote);
          }
        }}
        onBlur={(event) => {
          if (
            isLinkedToCurrentNote &&
            !event.currentTarget.contains(event.relatedTarget as Node | null)
          ) {
            onHoverSourceQuote?.(null);
            onHoverLinkedTask?.(null, null);
          }
        }}
      >
        <div
          className={cn(
            'cedar-task-row cedar-flow-in',
            isDone && 'cedar-task-row--done',
            isJustSettling && 'cedar-task-settling',
            isQuoteLit && 'cedar-task-row--quote-lit',
          )}
        >
          <div className="cedar-task-row__main">
            <div className="cedar-task-card__lead">
              <Checkbox
                checked={isDone}
                strikethroughOnChecked
                onCheckedChange={() => handleToggleTaskDoneWithMotion(task)}
                aria-label={task.title}
                className="cedar-task-card__checkbox-only"
              />
              <button
                type="button"
                className={cn(
                  'cedar-task-card__title-btn',
                  isDone && 'cedar-task-card__title-btn--done',
                )}
                onClick={() => openTaskInspector(task.id)}
              >
                {task.title}
              </button>
            </div>

            <div className="cedar-task-row__end-controls">
              <div className="cedar-task-card__tools">
                <IconButton
                  variant="ghost"
                  size="sm"
                  aria-label={`${copy.addSubtaskAction}: ${task.title}`}
                  icon={<Plus size={14} strokeWidth={1.5} />}
                  className="cedar-task-card__tool-btn"
                  onClick={() => {
                    setAddingSubtaskForId((current) => (current === task.id ? null : task.id));
                    setInlineSubtaskText('');
                  }}
                />
                <IconButton
                  variant="ghost"
                  size="sm"
                  aria-label={`${copy.deleteTask}: ${task.title}`}
                  icon={<Trash2 size={14} strokeWidth={1.5} />}
                  className="cedar-task-card__tool-btn"
                  onClick={() => deleteTask(task.id)}
                />
              </div>

              {hasSubtasks ? (
                <button
                  type="button"
                  className="cedar-task-row__chevron-btn cedar-pressable"
                  aria-expanded={isSubtasksExpanded}
                  data-expanded={isSubtasksExpanded ? 'true' : undefined}
                  aria-label={`${copy.toggleSubtasks} (${completedSubtasks}/${task.subtasks.length})`}
                  onClick={() => toggleSubtasksVisibility(task.id)}
                >
                  <span className="cedar-task-row__chevron-count cedar-tabular">
                    {completedSubtasks}/{task.subtasks.length}
                  </span>
                  <ChevronDown size={14} strokeWidth={1.7} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          {task.description ? <p className="cedar-task-card__desc">{task.description}</p> : null}

          {hasMeta ? (
            <div className="cedar-task-row__meta">
              {task.status === 'in_progress' ? (
                <button
                  type="button"
                  className="cedar-task-meta-item cedar-task-meta-item--accent"
                  aria-label={`${copy.cycleStatus}: ${statusMeta.label}`}
                  onClick={() => handleCycleStatus(task)}
                >
                  <span className="cedar-task-meta-dot" aria-hidden="true" />
                  <span>{statusMeta.label}</span>
                </button>
              ) : null}

              {priorityMeta ? (
                <span className="cedar-task-meta-item" data-priority={task.priority}>
                  <Flag size={11} strokeWidth={1.5} aria-hidden="true" />
                  <span>{priorityMeta.label}</span>
                </span>
              ) : null}

              {task.tag ? (
                <span className="cedar-task-meta-item">
                  <Tag size={11} strokeWidth={1.5} aria-hidden="true" />
                  <span>{task.tag}</span>
                </span>
              ) : null}

              {task.dueLabel ? (
                <span className="cedar-task-meta-item cedar-tabular">
                  <Calendar size={11} strokeWidth={1.5} aria-hidden="true" />
                  <span>{task.dueLabel}</span>
                </span>
              ) : null}

              {task.dueTime ? (
                <span className="cedar-task-meta-item cedar-tabular">
                  <Clock size={11} strokeWidth={1.5} aria-hidden="true" />
                  <span>{task.dueTime}</span>
                </span>
              ) : null}
            </div>
          ) : null}

          {addingSubtaskForId === task.id ? (
            <form
              className="cedar-task-card__inline-subtask"
              onSubmit={(event) => handleInlineSubtaskSubmit(event, task.id)}
            >
              <Input
                size="sm"
                autoFocus
                autoComplete="off"
                aria-label={copy.subtaskPlaceholder}
                placeholder={copy.subtaskPlaceholder}
                value={inlineSubtaskText}
                onChange={(event) => setInlineSubtaskText(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.stopPropagation();
                    setAddingSubtaskForId(null);
                  }
                }}
              />
              <Button
                type="submit"
                variant="secondary"
                size="sm"
                disabled={!inlineSubtaskText.trim()}
              >
                {t('common.save')}
              </Button>
            </form>
          ) : null}
        </div>

        {hasSubtasks ? (
          <TaskSubtasksDisclosure
            open={isSubtasksExpanded}
            isReducedMotion={isReducedMotion}
            ariaLabel={copy.toggleSubtasks}
          >
            {task.subtasks.map((subtask) => (
              <li key={subtask.id} className="cedar-task-subtasks__item">
                <Checkbox
                  checked={subtask.completed}
                  strikethroughOnChecked
                  onCheckedChange={() => toggleSubtask(task.id, subtask.id)}
                  label={subtask.title}
                  className="cedar-task-subtasks__checkbox"
                />
              </li>
            ))}
          </TaskSubtasksDisclosure>
        ) : null}
      </motion.li>
    );
  };

  return (
    <aside
      ref={panelRef}
      className={cn('cedar-tasks-panel', className)}
      aria-label={t('nav.tasks')}
      data-testid="tasks-side-panel"
    >
      <div className="cedar-tasks-panel__view">
        <header className="cedar-tasks-panel__header">
          <div className="cedar-tasks-panel__heading-group">
            {hideHeading ? (
              <span className="cedar-tasks-panel__count cedar-tabular" aria-label={copy.pending}>
                {counts.open}{' '}
                {counts.open === 1
                  ? locale === 'en'
                    ? 'open'
                    : 'pendiente'
                  : locale === 'en'
                    ? 'open'
                    : 'pendientes'}
              </span>
            ) : (
              <>
                <h2 className="cedar-tasks-panel__title">{t('nav.tasks')}</h2>
                {counts.open > 0 ? (
                  <RollingNumber
                    value={counts.open}
                    className="cedar-tasks-panel__count"
                    aria-label={copy.pending}
                  />
                ) : null}
              </>
            )}
          </div>

          <div className="cedar-tasks-panel__actions">
            <button
              ref={archivedBtnRef}
              type="button"
              aria-label={copy.archivedLabel}
              aria-expanded={activeDock === 'archived'}
              data-active={activeDock === 'archived' ? 'true' : undefined}
              className="cedar-tasks-panel__icon-action cedar-pressable"
              onPointerEnter={() => void loadTaskSideDock()}
              onClick={() => setActiveDock((curr) => (curr === 'archived' ? null : 'archived'))}
            >
              <Archive size={17} strokeWidth={1.6} aria-hidden="true" />
            </button>

            <button
              ref={filtersBtnRef}
              type="button"
              aria-label={copy.filterTasks}
              aria-expanded={activeDock === 'filters'}
              data-active={activeDock === 'filters' || hasCustomFilters ? 'true' : undefined}
              className="cedar-tasks-panel__icon-action cedar-pressable"
              onPointerEnter={() => void loadTaskSideDock()}
              onClick={() => setActiveDock((curr) => (curr === 'filters' ? null : 'filters'))}
            >
              <ListFilter size={17} strokeWidth={1.6} aria-hidden="true" />
              {hasCustomFilters ? (
                <span className="cedar-tasks-panel__filter-dot" aria-hidden="true" />
              ) : null}
            </button>

            <button
              ref={aiBtnRef}
              type="button"
              aria-label={t('ai.activityTitle')}
              aria-expanded={activeDock === 'ai-activity'}
              data-active={activeDock === 'ai-activity' ? 'true' : undefined}
              className={cn(
                'cedar-tasks-panel__ai-btn cedar-pressable',
                activeNote?.aiEnabled && 'cedar-tasks-panel__ai-btn--active',
              )}
              onClick={() =>
                setActiveDock((curr) => (curr === 'ai-activity' ? null : 'ai-activity'))
              }
            >
              <Sparkles size={16} strokeWidth={1.6} aria-hidden="true" />
              {credits !== null ? (
                <RollingNumber
                  value={credits.totalRemaining}
                  className="cedar-tasks-panel__ai-credits"
                />
              ) : null}
            </button>

            <button
              ref={agentBtnRef}
              type="button"
              aria-label={copy.agentTitle}
              title={copy.agentTitle}
              aria-expanded={activeDock === 'agent'}
              data-active={activeDock === 'agent' ? 'true' : undefined}
              data-testid="tasks-agent-trigger"
              className="cedar-tasks-panel__agent-btn cedar-pressable"
              onClick={() => setActiveDock((curr) => (curr === 'agent' ? null : 'agent'))}
            >
              <Bot size={15} strokeWidth={1.65} aria-hidden="true" />
              <span>{copy.agentLabel}</span>
            </button>

            <button
              ref={createBtnRef}
              type="button"
              aria-label={copy.newTask}
              aria-expanded={activeDock === 'create'}
              className="cedar-tasks-panel__add-btn cedar-pressable"
              onPointerEnter={() => void loadTaskSideDock()}
              onClick={() => setActiveDock((curr) => (curr === 'create' ? null : 'create'))}
            >
              <Plus size={18} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div
          className="cedar-tasks-panel__frame"
          data-empty={tasks.length === 0 ? 'true' : undefined}
        >
          <div className="cedar-tasks-panel__scroll cedar-scroll-contain">
            {activeNote?.aiEnabled ? (
              aiSyncMode === 'auto' ? (
                quotaError === 'INSUFFICIENT_CREDITS' || aiError !== null ? (
                  <Suspense fallback={null}>
                    <LazyAiProposalTray
                      extraction={null}
                      isAnalyzing={false}
                      thinkingState="idle"
                      quotaError={quotaError}
                      errorMessage={aiError}
                      aiEnabled={activeNote.aiEnabled}
                      locale={locale}
                      onReanalyze={handleReanalyze}
                    />
                  </Suspense>
                ) : null
              ) : (
                <>
                  <Suspense fallback={null}>
                    <LazyAiProposalTray
                      extraction={extraction}
                      isAnalyzing={isAnalyzing}
                      thinkingState={isAnalyzing ? 'thinking' : 'idle'}
                      quotaError={quotaError}
                      errorMessage={aiError}
                      aiEnabled={activeNote.aiEnabled}
                      locale={locale}
                      onAcceptTask={handleAcceptProposedTask}
                      onAcceptEvent={handleAcceptProposedEvent}
                      onAcceptInMind={handleAcceptProposedInMind}
                      onAcceptAll={handleAcceptAllProposals}
                      onDismissAll={handleDismissAllProposals}
                      onReanalyze={handleReanalyze}
                      onHoverSourceQuote={onHoverSourceQuote}
                    />
                  </Suspense>

                  {!isAnalyzing &&
                  quotaError !== 'INSUFFICIENT_CREDITS' &&
                  aiError === null &&
                  hasNoteExtractableContent(activeNote) &&
                  (trayResolvedAll ||
                    (extraction === null && activeNote.aiStatus === 'ready') ||
                    (extraction !== null &&
                      extraction.tasks.length === 0 &&
                      extraction.events.length === 0 &&
                      extraction.inMindItems.length === 0)) ? (
                    <div className="cedar-tasks-panel__ai-reanalyze-row">
                      <span className="cedar-tasks-panel__ai-reanalyze-label">{copy.aiReady}</span>
                      <button
                        type="button"
                        className="cedar-tasks-panel__ai-reanalyze-btn cedar-pressable"
                        onClick={handleReanalyze}
                      >
                        <RefreshCw size={12} strokeWidth={1.5} aria-hidden="true" />
                        <span>{copy.reanalyze}</span>
                      </button>
                    </div>
                  ) : null}
                </>
              )
            ) : null}

            {tasks.length === 0 ? (
              <div className="cedar-quiet-empty cedar-flow-in">
                <span className="cedar-quiet-empty__icon cedar-spring-pop" aria-hidden="true">
                  <ListChecks size={40} strokeWidth={1.5} />
                </span>
                <p className="cedar-quiet-empty__title">{t('tasks.emptyTitle')}</p>
                <p className="cedar-quiet-empty__body">{t('tasks.emptyBody')}</p>
                <button
                  type="button"
                  style={{ '--stagger-index': 2 } as StaggerStyle}
                  className="cedar-quiet-empty__cta cedar-spring-pop cedar-pressable"
                  onClick={() => setActiveDock('create')}
                >
                  <span>{copy.createFirstTask}</span>
                </button>
              </div>
            ) : visibleTasks.length === 0 ? (
              <div className="cedar-quiet-empty cedar-flow-in">
                <span className="cedar-quiet-empty__icon" aria-hidden="true">
                  <ListFilter size={32} strokeWidth={1.5} />
                </span>
                <p className="cedar-quiet-empty__title">{copy.emptyFiltered}</p>
                <button
                  type="button"
                  className="cedar-quiet-empty__cta cedar-pressable"
                  onClick={resetFilters}
                >
                  {copy.clearFilter}
                </button>
              </div>
            ) : (
              <div className="cedar-tasks-panel__groups">
                {groupedTasks.map((group) => (
                  <div key={group.key} className="cedar-tasks-panel__group">
                    {group.label ? (
                      <div className="cedar-tasks-panel__group-heading">
                        <span>{group.label}</span>
                        <span className="cedar-tabular">{group.items.length}</span>
                      </div>
                    ) : null}
                    <ul
                      className="cedar-tasks-list"
                      aria-label={
                        group.label ? `${t('nav.tasks')} — ${group.label}` : t('nav.tasks')
                      }
                    >
                      <AnimatePresence initial={false}>
                        {group.items.map((task, idx) => renderTaskRow(task, idx))}
                      </AnimatePresence>
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>

          {inMindItems.length > 0 ? (
            <button
              type="button"
              className="cedar-tasks-panel__in-mind-link cedar-pressable"
              data-testid="tasks-panel-in-mind-link"
              onClick={() => router?.push('/tasks', { query: { view: 'in_mind' } })}
            >
              <span className="cedar-tasks-panel__in-mind-lead">
                <Lightbulb size={15} strokeWidth={1.5} aria-hidden="true" />
                <span>{copy.inMind}</span>
              </span>
              <span className="cedar-tasks-panel__in-mind-meta">
                <span className="cedar-tabular">{inMindItems.length}</span>
                <ChevronRight size={13} strokeWidth={1.5} aria-hidden="true" />
              </span>
            </button>
          ) : null}
        </div>
      </div>

      {/* ── True Trigger-to-Modal Floating 38px Liquid Morph Overlay ── */}
      <LiquidMorphOverlay
        open={activeDock !== null}
        morphKey={activeDock}
        onClose={() => setActiveDock(null)}
        triggerEl={activeDockTriggerEl}
        hostRef={panelRef}
      >
        <Suspense fallback={null}>
          {activeDock === 'ai-activity' ? (
            <LazyAiActivityPanel
              entries={aiActivityEntries}
              credits={credits}
              aiSyncMode={aiSyncMode}
              onAiSyncModeChange={onAiSyncModeChange}
              locale={locale}
              onClose={() => setActiveDock(null)}
              onViewCreditDetails={
                router
                  ? () => {
                      setActiveDock(null);
                      router.push('/settings', { query: { tab: 'credits' } });
                    }
                  : undefined
              }
              onClearLocalHistory={handleClearAiActivity}
              className="cedar-dock-card--inline"
            />
          ) : activeDock === 'agent' ? (
            <LazyAgentAssistantPanel
              activeNote={activeNote}
              tasks={tasks}
              apiBaseUrl={apiClient.baseUrl}
              isAuthenticated={isAuthenticated}
              isOnline={resolvedIsOnline}
              locale={locale}
              onExecuteActions={handleExecuteAgentActions}
              onRecordActivity={(meta) => {
                appendLocalAiActivity(userId, {
                  noteId: activeNote?.id ?? 'workspace-agent',
                  userId,
                  actionType: 'text_extract',
                  status: 'completed',
                  creditsCharged: meta.creditsCharged,
                  modelId: meta.modelId,
                  inputTokens: meta.inputTokens,
                  outputTokens: meta.outputTokens,
                  itemsCreated: meta.itemsCreated,
                  itemsUpdated: meta.itemsUpdated,
                  summary: meta.summary,
                  mode: meta.source,
                  label: locale === 'en' ? 'Assistant action' : 'Asistente IA',
                });
                if (meta.source === 'remote' && meta.creditsCharged > 0) {
                  void refreshCredits().catch(() => undefined);
                }
              }}
              onClose={() => setActiveDock(null)}
              className="cedar-dock-card--inline"
            />
          ) : (
            (() => {
              const DockComponent = cachedTaskSideDock ?? LazyTaskSideDock;
              return (
                <DockComponent
                  mode={activeDock}
                  locale={locale}
                  onClose={() => setActiveDock(null)}
                  onCreateTask={addTask}
                  activeNoteId={activeNote?.id ?? null}
                  activeNoteQuote={noteQuoteCandidate}
                  groupBy={groupBy}
                  onGroupByChange={setGroupBy}
                  sortBy={sortBy}
                  onSortByChange={setSortBy}
                  filterStatus={filterStatus}
                  onFilterStatusChange={setFilterStatus}
                  showCompleted={showCompleted}
                  onShowCompletedChange={setShowCompleted}
                  hasCustomFilters={hasCustomFilters}
                  onResetFilters={resetFilters}
                  counts={counts}
                  archivedTasks={archivedTasks}
                  onRestoreTask={restoreTask}
                  onDeleteTask={deleteTask}
                  className="cedar-dock-card--inline"
                />
              );
            })()
          )}
        </Suspense>
      </LiquidMorphOverlay>

      {/* ── Draggable, Resizable Floating Task Inspector (lazy-loaded on first open) ── */}
      {taskModalMounted ? (
        <Suspense fallback={null}>
          <LazyTaskDetailModal
            task={selectedTask}
            locale={locale}
            onClose={() => setSelectedTaskId(null)}
            onUpdateTask={updateTask}
            onToggleSubtask={toggleSubtask}
            onAddSubtask={addSubtask}
            onUpdateSubtask={updateSubtask}
            onDeleteSubtask={deleteSubtask}
            onArchiveTask={archiveTask}
            onDeleteTask={deleteTask}
          />
        </Suspense>
      ) : null}
    </aside>
  );
});
