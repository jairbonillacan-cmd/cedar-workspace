import type {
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
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  Flag,
  Lightbulb,
  ListChecks,
  ListFilter,
  Plus,
  Quote,
  RefreshCw,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { MorphGhost } from '../../components/morph';
import { MORPH_SURFACE_TRANSITION, morphListItemMotion } from '../../components/morph-motion';
import { useAuth } from '../../lib/auth-context';
import { useApiClient } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import { type RouterContextValue, useRouter } from '../../lib/router';
import {
  addDaysToDateIso,
  clampDurationMinutes,
  clampHour,
  snapMinuteToQuarter,
  toLocalDateIso,
  useWorkspaceEvents,
} from '../calendar';
import { AiActivityPanel } from './AiActivityPanel';
import { type AcceptedProposalsBundle, AiProposalTray } from './AiProposalTray';
import { TaskDetailModal } from './TaskDetailModal';
import { type TaskDockMode, TaskSideDock } from './TaskSideDock';
import {
  AI_ACTIVITY_EVENTS,
  type LocalAiActivityEntry,
  appendLocalAiActivity,
  buildAiActivityStorageKey,
  extractProposalsForNote,
  isAiQuotaError,
  isAiRemoteError,
  readLocalAiActivity,
} from './aiLocalExtractor';
import { useInMindItems } from './useInMindItems';
import { type UndoableTaskNotice, useUndoableTaskActions } from './useUndoableTaskActions';
import {
  type TasksFilterValue,
  type TasksGroupBy,
  type TasksSortBy,
  type WorkspaceTaskItem,
  type WorkspaceTaskStatus,
  getPriorityPresentation,
  getTaskStatusPresentation,
  priorityRank,
  useWorkspaceTasks,
} from './useWorkspaceTasks';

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

type PanelDockMode = TaskDockMode | 'ai-activity';

function useOptionalRouter(): RouterContextValue | null {
  try {
    return useRouter();
  } catch {
    return null;
  }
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
    dueLabel = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
      day: 'numeric',
      month: 'short',
    })
      .format(date)
      .replace(/\.$/, '');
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

export type TasksPanelNotice = UndoableTaskNotice;

export interface TasksSidePanelProps {
  readonly activeNote: Note | null;
  readonly isOnline?: boolean;
  readonly onFlushNoteSave?: (noteId?: string) => Promise<void>;
  readonly onSyncNow?: () => Promise<SyncSnapshot>;
  readonly onHoverSourceQuote?: (quote: string | null) => void;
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

export function TasksSidePanel({
  activeNote,
  isOnline,
  onFlushNoteSave,
  onSyncNow,
  onHoverSourceQuote,
  onNotify,
  className,
}: TasksSidePanelProps): ReactNode {
  const { t, locale } = useI18n();
  const { user, credits, isAuthenticated, refreshCredits } = useAuth();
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
    updateTask,
    toggleTaskDone,
    updateTaskStatus,
    archiveTask: archiveTaskRaw,
    restoreTask,
    toggleSubtask,
    addSubtask,
    deleteTask: removeTask,
    reinsertTask,
    allTasks,
  } = useWorkspaceTasks(userId);
  const { addEvent } = useWorkspaceEvents(userId);
  const { items: inMindItems, addItem: addInMindItem } = useInMindItems(userId);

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

  const [activeDock, setActiveDock] = useState<PanelDockMode>(null);
  // The dock (create / filters / archived / ai-activity) grows out of the header button that opened it.
  const dockMorphId = (mode: Exclude<PanelDockMode, null>): string => `cedar-task-dock-${mode}`;
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<TasksFilterValue>('all');
  const [groupBy, setGroupBy] = useState<TasksGroupBy>('none');
  const [sortBy, setSortBy] = useState<TasksSortBy>('recent');
  const [showCompleted, setShowCompleted] = useState(true);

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
  const prevTriggerRef = useRef<{ readonly noteId: string | null; readonly aiEnabled: boolean }>({
    noteId: null,
    aiEnabled: false,
  });

  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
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

  useEffect(() => {
    mountedRef.current = true;
    const timers = settleTimersRef.current;
    return () => {
      mountedRef.current = false;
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

          if (!mountedRef.current || extractionSeqRef.current !== seq) {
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
        });

        if (!mountedRef.current || extractionSeqRef.current !== seq) {
          return;
        }

        setExtraction(result.output);
        setQuotaError(null);
        setAiError(null);
        setIsAnalyzing(false);

        const actionableCount =
          result.output.tasks.filter((item) => item.reconciliationAction !== 'noop').length +
          result.output.events.filter((item) => item.reconciliationAction !== 'noop').length +
          result.output.inMindItems.filter((item) => item.reconciliationAction !== 'noop').length;

        if (result.source === 'remote' || actionableCount > 0 || options?.forceReanalyze) {
          appendLocalAiActivity(userIdRef.current, {
            noteId: note.id,
            userId: userIdRef.current,
            actionType: result.actionType,
            status: 'completed',
            creditsCharged: result.creditsCharged,
            modelId: result.modelId,
            itemsCreated: actionableCount,
            summary: result.output.summary,
            mode: result.source,
          });
        }

        if (result.source === 'remote' && result.creditsCharged > 0) {
          void refreshCredits().catch(() => undefined);
        }
      } catch (error) {
        if (!mountedRef.current || extractionSeqRef.current !== seq) {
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
    [refreshCredits],
  );

  // Trigger AI proposal extraction when aiEnabled turns ON or debounced 2000ms as note content changes
  const activeNoteId = activeNote?.id ?? null;
  const activeNoteAiEnabled = activeNote?.aiEnabled ?? false;
  const isNoteQuotaBlocked =
    activeNote?.aiStatus === 'quota_blocked' || activeNote?.aiErrorCode === 'INSUFFICIENT_CREDITS';
  const activeNoteTitle = activeNote?.title ?? null;
  const activeNoteBody = activeNote?.body ?? '';
  const activeNoteTranscript = activeNote?.transcript ?? null;

  useEffect(() => {
    const prev = prevTriggerRef.current;
    prevTriggerRef.current = { noteId: activeNoteId, aiEnabled: activeNoteAiEnabled };

    if (!activeNoteId || !activeNoteAiEnabled) {
      extractionSeqRef.current += 1;
      setExtraction(null);
      setIsAnalyzing(false);
      setQuotaError(null);
      setAiError(null);
      setTrayResolvedAll(false);
      return undefined;
    }

    if (isNoteQuotaBlocked) {
      extractionSeqRef.current += 1;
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
      setExtraction(null);
      setIsAnalyzing(false);
      setQuotaError(null);
      setAiError(null);
      return undefined;
    }

    const switchedNoteOrEnabled = prev.noteId !== activeNoteId || !prev.aiEnabled;
    if (switchedNoteOrEnabled) {
      void runExtractionForNote(snapshot);
      return undefined;
    }

    const timer = window.setTimeout(() => {
      void runExtractionForNote(snapshot);
    }, AI_EXTRACT_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    activeNoteAiEnabled,
    activeNoteBody,
    activeNoteId,
    activeNoteTitle,
    activeNoteTranscript,
    isNoteQuotaBlocked,
    runExtractionForNote,
  ]);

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
      for (const proposal of bundle.tasks) {
        const { dueLabel, dueTime } = formatProposedTaskDue(proposal.dueAt, locale);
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
    [activeNote?.id, addEvent, addInMindItem, addTask, extraction?.tags, locale, onNotify],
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
    for (const task of tasks) {
      if (task.status === 'done') {
        done += 1;
      } else if (task.status === 'in_progress') {
        inProgress += 1;
      } else {
        pending += 1;
      }
    }
    return { all: tasks.length, open: pending + inProgress, pending, inProgress, done };
  }, [tasks]);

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
    sorted.sort((a, b) => {
      if (sortBy === 'priority') {
        const diff = priorityRank(a.priority) - priorityRank(b.priority);
        if (diff !== 0) {
          return diff;
        }
      } else if (sortBy === 'title') {
        return a.title.localeCompare(b.title, locale);
      } else if (sortBy === 'due') {
        const aDue = a.dueLabel ? 0 : 1;
        const bDue = b.dueLabel ? 0 : 1;
        if (aDue !== bDue) {
          return aDue - bDue;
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
      Boolean(task.dueTime) ||
      (isLinkedToCurrentNote && Boolean(task.sourceQuote)) ||
      hasSubtasks;

    const isJustSettling = settlingTaskIds.has(task.id);

    return (
      <motion.li
        key={task.id}
        {...morphListItemMotion}
        style={staggerStyle}
        data-task-morph-id={task.id}
        data-task-status={task.status}
        data-linked-note={isLinkedToCurrentNote ? 'true' : undefined}
        className={cn(
          'cedar-task-row cedar-flow-in',
          isDone && 'cedar-task-row--done',
          isJustSettling && 'cedar-task-settling',
        )}
        onMouseEnter={() => {
          if (isLinkedToCurrentNote && task.sourceQuote) {
            onHoverSourceQuote?.(task.sourceQuote);
          }
        }}
        onMouseLeave={() => {
          if (isLinkedToCurrentNote) {
            onHoverSourceQuote?.(null);
          }
        }}
        onFocus={() => {
          if (isLinkedToCurrentNote && task.sourceQuote) {
            onHoverSourceQuote?.(task.sourceQuote);
          }
        }}
        onBlur={() => {
          if (isLinkedToCurrentNote) {
            onHoverSourceQuote?.(null);
          }
        }}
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
              onClick={() => setSelectedTaskId(task.id)}
            >
              {task.title}
            </button>
          </div>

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

            {isLinkedToCurrentNote && task.sourceQuote ? (
              <span className="cedar-task-meta-item" title={task.sourceQuote}>
                <Quote size={11} strokeWidth={1.5} aria-hidden="true" />
                <span>{locale === 'en' ? 'Note' : 'Nota'}</span>
              </span>
            ) : null}

            {hasSubtasks ? (
              <button
                type="button"
                className="cedar-task-meta-item cedar-task-meta-item--btn cedar-tabular"
                aria-expanded={isSubtasksExpanded}
                aria-label={`${copy.toggleSubtasks} (${completedSubtasks}/${task.subtasks.length})`}
                onClick={() => toggleSubtasksVisibility(task.id)}
              >
                {isSubtasksExpanded ? (
                  <ChevronDown size={12} strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <ChevronRight size={12} strokeWidth={1.5} aria-hidden="true" />
                )}
                <span>
                  {completedSubtasks}/{task.subtasks.length}
                </span>
              </button>
            ) : null}
          </div>
        ) : null}

        {hasSubtasks && isSubtasksExpanded ? (
          <ul className="cedar-task-subtasks" aria-label={copy.toggleSubtasks}>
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
          </ul>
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
      </motion.li>
    );
  };

  return (
    <aside
      className={cn('cedar-tasks-panel', className)}
      aria-label={t('nav.tasks')}
      data-testid="tasks-side-panel"
    >
      <div className="cedar-tasks-panel__view">
        <header className="cedar-tasks-panel__header">
          <div className="cedar-tasks-panel__heading-group">
            <h2 className="cedar-tasks-panel__title">{t('nav.tasks')}</h2>
            {counts.open > 0 ? (
              <span className="cedar-tasks-panel__count cedar-tabular" aria-label={copy.pending}>
                {counts.open}
              </span>
            ) : null}
          </div>

          <div className="cedar-tasks-panel__actions">
            <button
              type="button"
              aria-label={copy.archivedLabel}
              aria-expanded={activeDock === 'archived'}
              data-active={activeDock === 'archived' ? 'true' : undefined}
              className="cedar-tasks-panel__icon-action cedar-pressable"
              onClick={() => setActiveDock((curr) => (curr === 'archived' ? null : 'archived'))}
            >
              {activeDock === 'archived' ? null : (
                <MorphGhost layoutId={dockMorphId('archived')} radius={12} />
              )}
              <Archive size={17} strokeWidth={1.6} aria-hidden="true" />
            </button>

            <button
              type="button"
              aria-label={copy.filterTasks}
              aria-expanded={activeDock === 'filters'}
              data-active={activeDock === 'filters' || hasCustomFilters ? 'true' : undefined}
              className="cedar-tasks-panel__icon-action cedar-pressable"
              onClick={() => setActiveDock((curr) => (curr === 'filters' ? null : 'filters'))}
            >
              {activeDock === 'filters' ? null : (
                <MorphGhost layoutId={dockMorphId('filters')} radius={12} />
              )}
              <ListFilter size={17} strokeWidth={1.6} aria-hidden="true" />
              {hasCustomFilters ? (
                <span className="cedar-tasks-panel__filter-dot" aria-hidden="true" />
              ) : null}
            </button>

            <button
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
              {activeDock === 'ai-activity' ? null : (
                <MorphGhost layoutId={dockMorphId('ai-activity')} radius={12} />
              )}
              <Sparkles size={16} strokeWidth={1.6} aria-hidden="true" />
              {credits !== null ? (
                <span className="cedar-tasks-panel__ai-credits cedar-tabular">
                  {credits.totalRemaining}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              aria-label={copy.newTask}
              aria-expanded={activeDock === 'create'}
              className="cedar-tasks-panel__add-btn cedar-pressable"
              onClick={() => setActiveDock((curr) => (curr === 'create' ? null : 'create'))}
            >
              {activeDock === 'create' ? null : (
                <MorphGhost layoutId={dockMorphId('create')} radius={12} />
              )}
              <Plus size={18} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="cedar-tasks-panel__frame">
          <div className="cedar-tasks-panel__scroll cedar-scroll-contain">
            {activeNote?.aiEnabled ? (
              <>
                <AiProposalTray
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

                {!isAnalyzing &&
                quotaError !== 'INSUFFICIENT_CREDITS' &&
                aiError === null &&
                hasNoteExtractableContent(activeNote) &&
                (trayResolvedAll ||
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
            ) : null}

            {tasks.length === 0 ? (
              <div className="cedar-quiet-empty cedar-flow-in">
                <span className="cedar-quiet-empty__icon" aria-hidden="true">
                  <ListChecks size={36} strokeWidth={1.5} />
                </span>
                <p className="cedar-quiet-empty__title">{t('tasks.emptyTitle')}</p>
                <p className="cedar-quiet-empty__body">{t('tasks.emptyBody')}</p>
                <button
                  type="button"
                  className="cedar-quiet-empty__cta cedar-pressable"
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

      {/* ── Floating 32px-radius Morphing Overlay (Create / Filters / Archived / AI Activity) ── */}
      <AnimatePresence>
        {activeDock !== null ? (
          <>
            <motion.div
              key="dock-scrim"
              aria-hidden="true"
              className="cedar-dock-scrim"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setActiveDock(null)}
            />
            <motion.div
              key={`dock-${activeDock}`}
              layoutId={dockMorphId(activeDock)}
              className="cedar-dock-morph cedar-dock-morph--floating"
              style={{ borderRadius: 32 }}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={MORPH_SURFACE_TRANSITION}
            >
              <motion.div
                layout="position"
                className="cedar-dock-morph__content"
                initial={{ opacity: 0, filter: 'blur(12px)', scale: 0.97 }}
                animate={{
                  opacity: 1,
                  filter: 'blur(0px)',
                  scale: 1,
                  transition: { delay: 0.06, duration: 0.3, ease: [0.23, 1, 0.32, 1] },
                }}
                exit={{ opacity: 0, filter: 'blur(6px)', transition: { duration: 0.12 } }}
              >
                {activeDock === 'ai-activity' ? (
                  <AiActivityPanel
                    entries={aiActivityEntries}
                    credits={credits}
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
                ) : (
                  <TaskSideDock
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
                )}
              </motion.div>
            </motion.div>
          </>
        ) : null}
      </AnimatePresence>

      {/* ── Draggable, Resizable Floating Task Inspector (auto-unmounts on route change) ── */}
      <TaskDetailModal
        task={selectedTask}
        locale={locale}
        onClose={() => setSelectedTaskId(null)}
        onUpdateTask={updateTask}
        onToggleSubtask={toggleSubtask}
        onAddSubtask={addSubtask}
        onArchiveTask={archiveTask}
        onDeleteTask={deleteTask}
      />
    </aside>
  );
}
