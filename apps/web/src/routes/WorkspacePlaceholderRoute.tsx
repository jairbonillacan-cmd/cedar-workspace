import {
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  ToastStack,
  cn,
  useToastQueue,
} from '@cedar/ui';
import {
  Archive,
  Calendar,
  Check,
  ChevronDown,
  Clock,
  Columns3,
  Flag,
  Layers,
  Lightbulb,
  List,
  ListChecks,
  ListFilter,
  Plus,
  Tag,
  Trash2,
} from 'lucide-react';
import { AnimatePresence, LayoutGroup, motion, useReducedMotionConfig } from 'motion/react';
import {
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RollingNumber } from '../components/RollingNumber';
import { LiquidMorphOverlay } from '../components/morph';
import { liquidMorphEase, morphListItemMotion } from '../components/morph-motion';
import '../features/notes/NotesWorkspace.css';
import { TaskDetailModal } from '../features/notes/TaskDetailModal';
import { type TaskDockMode, TaskSideDock } from '../features/notes/TaskSideDock';
import {
  type TasksFilterValue,
  type TasksGroupBy,
  type TasksSortBy,
  type WorkspaceTaskItem,
  type WorkspaceTaskPriority,
  type WorkspaceTaskStatus,
  getPriorityPresentation,
  getTaskStatusPresentation,
  priorityRank,
  useWorkspaceTasks,
} from '../features/notes/useWorkspaceTasks';

const LazyCalendarWorkspace = lazy(() =>
  import('../features/calendar/CalendarWorkspace').then((module) => ({
    default: module.CalendarWorkspace,
  })),
);
import { type WorkspaceInMindItem, useInMindItems } from '../features/notes/useInMindItems';
import {
  type UndoableTaskNotice,
  useUndoableTaskActions,
} from '../features/notes/useUndoableTaskActions';
import { useAuth } from '../lib/auth-context';
import { useI18n } from '../lib/i18n';
import { type RouterContextValue, useRouter } from '../lib/router';

export interface WorkspacePlaceholderRouteProps {
  readonly section: 'notes' | 'tasks' | 'calendar';
}

type TasksViewMode = 'list' | 'board' | 'in_mind';

const MS_PER_DAY = 86_400_000;

function formatInMindNudgeHint(
  item: WorkspaceInMindItem,
  locale: 'es' | 'en',
): { readonly relativeLabel: string; readonly dateLabel: string | null } {
  const now = new Date();
  if (item.nextNudgeAt) {
    const nudgeDate = new Date(item.nextNudgeAt);
    if (!Number.isNaN(nudgeDate.getTime())) {
      const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const targetMidnight = new Date(
        nudgeDate.getFullYear(),
        nudgeDate.getMonth(),
        nudgeDate.getDate(),
      ).getTime();
      const diffDays = Math.round((targetMidnight - todayMidnight) / MS_PER_DAY);
      const dateLabel = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
        day: 'numeric',
        month: 'short',
      })
        .format(nudgeDate)
        .replace(/\.$/, '');

      let relativeLabel: string;
      if (diffDays <= 0) {
        relativeLabel = locale === 'en' ? 'Reminder today' : 'Recordatorio hoy';
      } else if (diffDays === 1) {
        relativeLabel = locale === 'en' ? 'Reminder in 1 day' : 'Recordatorio en 1 día';
      } else {
        relativeLabel =
          locale === 'en' ? `Reminder in ${diffDays} days` : `Recordatorio en ${diffDays} días`;
      }

      return { relativeLabel, dateLabel };
    }
  }

  const days = Math.max(1, Math.round(item.nudgeIntervalDays));
  return {
    relativeLabel:
      days === 1
        ? locale === 'en'
          ? 'Reminder in 1 day'
          : 'Recordatorio en 1 día'
        : locale === 'en'
          ? `Reminder in ${days} days`
          : `Recordatorio en ${days} días`,
    dateLabel: null,
  };
}

interface StaggerStyle extends CSSProperties {
  '--stagger-index'?: number;
}

function useOptionalRouter(): RouterContextValue | null {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

type BoardGroupMode = 'status' | 'priority' | 'tag';

interface KanbanColumnSpec {
  readonly key: string;
  readonly label: string;
  readonly dotStatus?: WorkspaceTaskStatus;
  readonly tasks: readonly WorkspaceTaskItem[];
}

interface TaskGroupBucket {
  readonly key: string;
  readonly label: string | null;
  readonly items: readonly WorkspaceTaskItem[];
}

function TasksRouteView(): ReactNode {
  const { t, locale } = useI18n();
  const { user, isAuthenticated } = useAuth();
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion =
    Boolean(reduceMotionConfig) ||
    (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true');
  const userId = user?.id ?? 'local';

  const {
    tasks,
    archivedTasks,
    addTask,
    updateTask,
    toggleTaskDone,
    updateTaskStatus,
    restoreTask,
    toggleSubtask,
    addSubtask,
    deleteTask: removeTask,
    reinsertTask,
    archiveTask: archiveTaskRaw,
    allTasks,
  } = useWorkspaceTasks(userId);

  const {
    items: inMindItems,
    addItem: addInMindItem,
    scheduleToday: scheduleInMindToday,
    snoozeItem: snoozeInMindItem,
    completeItem: completeInMindItem,
  } = useInMindItems(userId);

  const { toasts, push: pushToast, dismiss: dismissToast } = useToastQueue({ maxQueue: 4 });
  const notify = useCallback(
    (notice: UndoableTaskNotice) =>
      pushToast({
        tone: notice.tone ?? 'neutral',
        title: notice.title,
        ...(notice.action ? { action: notice.action } : {}),
      }),
    [pushToast],
  );
  const { deleteTask, archiveTask } = useUndoableTaskActions({
    locale,
    allTasks,
    deleteTask: removeTask,
    reinsertTask,
    archiveTask: archiveTaskRaw,
    restoreTask,
    notify,
  });

  const router = useOptionalRouter();
  const queryTaskId = router?.query.get('task')?.trim() || null;
  const queryView = router?.query.get('view')?.trim() || null;
  const handledTaskQueryRef = useRef<URLSearchParams | null>(null);
  const handledViewQueryRef = useRef<URLSearchParams | null>(null);

  const [viewMode, setViewMode] = useState<TasksViewMode>(() =>
    queryView === 'in_mind' ? 'in_mind' : queryView === 'board' ? 'board' : 'list',
  );
  const [boardGroupMode, setBoardGroupMode] = useState<BoardGroupMode>('status');
  const [activeDock, setActiveDock] = useState<TaskDockMode>(null);
  const tasksMainRef = useRef<HTMLDivElement | null>(null);
  const archivedBtnRef = useRef<HTMLButtonElement | null>(null);
  const filtersBtnRef = useRef<HTMLButtonElement | null>(null);
  const createBtnRef = useRef<HTMLButtonElement | null>(null);
  const activeDockTriggerEl =
    activeDock === 'archived'
      ? archivedBtnRef.current
      : activeDock === 'filters'
        ? filtersBtnRef.current
        : activeDock === 'create'
          ? createBtnRef.current
          : null;
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [groupBy, setGroupBy] = useState<TasksGroupBy>('none');
  const [sortBy, setSortBy] = useState<TasksSortBy>('recent');
  const [filterStatus, setFilterStatus] = useState<TasksFilterValue>('all');
  const [showCompleted, setShowCompleted] = useState(true);

  const inMindInputId = useId();
  const [inMindDraft, setInMindDraft] = useState('');
  const lastCompositionEndAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (!router || handledViewQueryRef.current === router.query) {
      return;
    }
    handledViewQueryRef.current = router.query;
    if (queryView === 'in_mind') {
      setViewMode('in_mind');
    } else if (queryView === 'board') {
      setViewMode('board');
    } else if (queryView === 'list') {
      setViewMode('list');
    }
  }, [queryView, router]);

  useEffect(() => {
    if (!router || !queryTaskId || handledTaskQueryRef.current === router.query) {
      return;
    }
    if (tasks.some((item) => item.id === queryTaskId)) {
      handledTaskQueryRef.current = router.query;
      setSelectedTaskId(queryTaskId);
    }
  }, [queryTaskId, router, tasks]);

  const switchViewMode = useCallback(
    (nextMode: TasksViewMode) => {
      setViewMode(nextMode);
      if (router && router.query.get('view') === 'in_mind' && nextMode !== 'in_mind') {
        const nextQuery = new URLSearchParams(router.query);
        nextQuery.delete('view');
        handledViewQueryRef.current = null;
        router.replace('/tasks', nextQuery.size > 0 ? { query: nextQuery } : undefined);
      }
    },
    [router],
  );

  const submitInMindDraft = useCallback(() => {
    const cleanTitle = inMindDraft.trim();
    if (cleanTitle.length === 0) {
      return;
    }
    const created = addInMindItem({ title: cleanTitle });
    if (created) {
      setInMindDraft('');
    }
  }, [addInMindItem, inMindDraft]);

  const handleInMindSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      submitInMindDraft();
    },
    [submitInMindDraft],
  );

  const handleInMindKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== 'Enter') {
        return;
      }
      event.preventDefault();
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      if (
        lastCompositionEndAtRef.current !== null &&
        Math.abs(event.timeStamp - lastCompositionEndAtRef.current) < 50
      ) {
        return;
      }
      submitInMindDraft();
    },
    [submitInMindDraft],
  );

  const handleScheduleInMindToday = useCallback(
    (item: WorkspaceInMindItem) => {
      void scheduleInMindToday(item.id);
      const createdTask = !isAuthenticated
        ? addTask({
            title: item.title,
            description: item.context ?? null,
            noteId: item.sourceNoteId ?? null,
            sourceQuote: item.sourceQuote ?? null,
            dueLabel: locale === 'en' ? 'Today' : 'Hoy',
          })
        : null;

      notify({
        tone: 'success',
        title: locale === 'en' ? 'Scheduled for today' : 'Agendado para hoy',
        action: {
          label: locale === 'en' ? 'Undo' : 'Deshacer',
          onClick: () => {
            if (createdTask) {
              removeTask(createdTask.id);
            }
            addInMindItem({
              title: item.title,
              context: item.context,
              nudgeIntervalDays: item.nudgeIntervalDays,
              sourceNoteId: item.sourceNoteId,
              sourceQuote: item.sourceQuote,
            });
          },
        },
      });
    },
    [addInMindItem, addTask, isAuthenticated, locale, notify, removeTask, scheduleInMindToday],
  );

  const handleSnoozeInMind = useCallback(
    (item: WorkspaceInMindItem) => {
      void snoozeInMindItem(item.id, 3);
      notify({
        tone: 'neutral',
        title: locale === 'en' ? 'Snoozed for 3 days' : 'Pospuesto 3 días',
      });
    },
    [locale, notify, snoozeInMindItem],
  );

  const handleCompleteInMind = useCallback(
    (item: WorkspaceInMindItem) => {
      void completeInMindItem(item.id);
      notify({
        tone: 'neutral',
        title: locale === 'en' ? 'Marked as done' : 'Marcado como listo',
        action: {
          label: locale === 'en' ? 'Undo' : 'Deshacer',
          onClick: () => {
            addInMindItem({
              title: item.title,
              context: item.context,
              nudgeIntervalDays: item.nudgeIntervalDays,
              sourceNoteId: item.sourceNoteId,
              sourceQuote: item.sourceQuote,
            });
          },
        },
      });
    },
    [addInMindItem, completeInMindItem, locale, notify],
  );

  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);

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
    return { all: tasks.length, pending, inProgress, done };
  }, [tasks]);

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            groupMenuLabel: 'Group columns by',
            groupByStatus: 'Status',
            groupByPriority: 'Priority',
            groupByTag: 'Tag',
            switchToBoard: 'Board view',
            switchToList: 'List view',
            list: 'List',
            board: 'Board',
            filters: 'Filters',
            archived: 'Archived',
            newTask: 'New task',
            createFirstTask: 'New task',
            noPriority: 'No priority',
            priorityHigh: 'High',
            priorityMedium: 'Medium',
            priorityLow: 'Low',
            deleteTask: 'Delete task',
            dropzone: 'Drop a task here',
            noTagColumn: 'No tag',
            emptyFiltered: 'No tasks match these filters',
            resetFilters: 'Reset filters',
            columns: [
              { status: 'pending' as const, label: 'Pending' },
              { status: 'in_progress' as const, label: 'In progress' },
              { status: 'done' as const, label: 'Done' },
            ],
            cycleStatus: 'Change status',
            inMind: 'In mind',
            inMindPlaceholder: 'Keep something in mind…',
            inMindSave: 'Save',
            inMindEmptyTitle: 'Nothing in mind yet',
            inMindEmptyBody: 'Keep undated ideas or open thoughts here for gentle reminders',
            inMindSnoozed: 'Snoozed',
            scheduleToday: 'Schedule today',
            snooze3Days: 'Snooze 3 days',
            markDone: 'Done',
          }
        : {
            groupMenuLabel: 'Agrupar columnas por',
            groupByStatus: 'Estado',
            groupByPriority: 'Prioridad',
            groupByTag: 'Etiqueta',
            switchToBoard: 'Ver tablero',
            switchToList: 'Ver lista',
            list: 'Lista',
            board: 'Tablero',
            filters: 'Filtros',
            archived: 'Archivadas',
            newTask: 'Nueva tarea',
            createFirstTask: 'Nueva tarea',
            noPriority: 'Sin prioridad',
            priorityHigh: 'Alta',
            priorityMedium: 'Media',
            priorityLow: 'Baja',
            deleteTask: 'Eliminar tarea',
            dropzone: 'Suelta una tarea aquí',
            noTagColumn: 'Sin etiqueta',
            emptyFiltered: 'No hay tareas con estos filtros',
            resetFilters: 'Restablecer',
            columns: [
              { status: 'pending' as const, label: 'Pendiente' },
              { status: 'in_progress' as const, label: 'En proceso' },
              { status: 'done' as const, label: 'Hecha' },
            ],
            cycleStatus: 'Cambiar estado',
            inMind: 'En mente',
            inMindPlaceholder: 'Guardar algo en mente…',
            inMindSave: 'Guardar',
            inMindEmptyTitle: 'Nada en mente todavía',
            inMindEmptyBody: 'Guarda ideas o pendientes sin fecha fija para recordarlos con calma',
            inMindSnoozed: 'Pospuesto',
            scheduleToday: 'Agendar hoy',
            snooze3Days: 'Posponer 3 días',
            markDone: 'Listo',
          },
    [locale],
  );

  const filteredTasks = useMemo(() => {
    const filtered = tasks.filter((item) => {
      if (!showCompleted && item.status === 'done') {
        return false;
      }
      if (filterStatus === 'pending') {
        return item.status === 'pending';
      }
      if (filterStatus === 'in_progress') {
        return item.status === 'in_progress';
      }
      if (filterStatus === 'done') {
        return item.status === 'done';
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

  const groupedListTasks = useMemo<readonly TaskGroupBucket[]>(() => {
    if (groupBy === 'none' || filteredTasks.length === 0) {
      return [{ key: 'all', label: null, items: filteredTasks }];
    }

    const map = new Map<string, { label: string; items: WorkspaceTaskItem[] }>();
    for (const item of filteredTasks) {
      let key: string;
      let label: string;
      if (groupBy === 'status') {
        key = item.status;
        label = getTaskStatusPresentation(item.status, locale).label;
      } else if (groupBy === 'priority') {
        key = item.priority ?? 'none';
        label = item.priority
          ? getPriorityPresentation(item.priority, locale).label
          : copy.noPriority;
      } else {
        key = item.tag?.toLowerCase() ?? 'none';
        label = item.tag ?? copy.noTagColumn;
      }
      const bucket = map.get(key);
      if (bucket) {
        bucket.items.push(item);
      } else {
        map.set(key, { label, items: [item] });
      }
    }
    return Array.from(map.entries()).map(([key, value]) => ({
      key,
      label: value.label,
      items: value.items,
    }));
  }, [copy.noPriority, copy.noTagColumn, filteredTasks, groupBy, locale]);

  const kanbanColumns = useMemo<readonly KanbanColumnSpec[]>(() => {
    if (boardGroupMode === 'priority') {
      const buckets: Record<string, WorkspaceTaskItem[]> = {
        high: [],
        medium: [],
        low: [],
        none: [],
      };
      for (const item of filteredTasks) {
        buckets[item.priority ?? 'none']?.push(item);
      }
      return [
        { key: 'high', label: copy.priorityHigh, tasks: buckets.high ?? [] },
        { key: 'medium', label: copy.priorityMedium, tasks: buckets.medium ?? [] },
        { key: 'low', label: copy.priorityLow, tasks: buckets.low ?? [] },
        { key: 'none', label: copy.noPriority, tasks: buckets.none ?? [] },
      ];
    }

    if (boardGroupMode === 'tag') {
      const tagMap = new Map<string, { label: string; items: WorkspaceTaskItem[] }>();
      for (const item of filteredTasks) {
        const key = item.tag?.toLowerCase() ?? '__none__';
        const label = item.tag ?? copy.noTagColumn;
        const entry = tagMap.get(key);
        if (entry) {
          entry.items.push(item);
        } else {
          tagMap.set(key, { label, items: [item] });
        }
      }
      if (tagMap.size === 0) {
        return [{ key: '__none__', label: copy.noTagColumn, tasks: [] }];
      }
      return Array.from(tagMap.entries()).map(([key, value]) => ({
        key,
        label: value.label,
        tasks: value.items,
      }));
    }

    return copy.columns.map((col) => ({
      key: col.status,
      label: col.label,
      dotStatus: col.status,
      tasks: filteredTasks.filter((item) => item.status === col.status),
    }));
  }, [boardGroupMode, copy, filteredTasks]);

  const handleDropOnColumn = (event: DragEvent<HTMLElement>, colKey: string) => {
    event.preventDefault();
    const droppedId = event.dataTransfer.getData('text/plain') || draggedTaskId;
    if (droppedId) {
      if (boardGroupMode === 'status') {
        updateTaskStatus(droppedId, colKey as WorkspaceTaskStatus);
      } else if (boardGroupMode === 'priority') {
        updateTask(droppedId, {
          priority: colKey === 'none' ? null : (colKey as WorkspaceTaskPriority),
        });
      } else if (boardGroupMode === 'tag') {
        const targetCol = kanbanColumns.find((col) => col.key === colKey);
        updateTask(droppedId, {
          tag: colKey === '__none__' ? null : (targetCol?.label ?? null),
        });
      }
    }
    setDraggedTaskId(null);
    setDragOverCol(null);
  };

  const cycleTaskStatus = (task: WorkspaceTaskItem) => {
    const next: WorkspaceTaskStatus =
      task.status === 'pending'
        ? 'in_progress'
        : task.status === 'in_progress'
          ? 'done'
          : 'pending';
    updateTaskStatus(task.id, next);
  };

  const resetFilters = useCallback(() => {
    setGroupBy('none');
    setSortBy('recent');
    setFilterStatus('all');
    setShowCompleted(true);
  }, []);

  const hasCustomFilters =
    !showCompleted || sortBy !== 'recent' || groupBy !== 'none' || filterStatus !== 'all';

  const groupModeLabel =
    boardGroupMode === 'priority'
      ? copy.groupByPriority
      : boardGroupMode === 'tag'
        ? copy.groupByTag
        : copy.groupByStatus;

  const renderCleanTaskRow = (task: WorkspaceTaskItem, index: number, showSubtaskTree = true) => {
    const isDone = task.status === 'done';
    const statusMeta = getTaskStatusPresentation(task.status, locale);
    const priorityMeta = task.priority ? getPriorityPresentation(task.priority, locale) : null;
    const staggerStyle: StaggerStyle = { '--stagger-index': Math.min(index, 6) };
    const hasMeta =
      task.status === 'in_progress' ||
      Boolean(priorityMeta) ||
      Boolean(task.tag) ||
      Boolean(task.dueLabel) ||
      Boolean(task.dueTime);

    // Motion wrapper (the <article> keeps native HTML5 drag, which motion's drag props would swallow):
    // rows blur out on delete while siblings close the gap, and board cards fly between columns.
    return (
      <motion.div
        key={task.id}
        layoutId={`tasks-route-card-${task.id}`}
        className="cedar-task-motion-wrap"
        {...morphListItemMotion}
      >
        <article
          draggable
          style={staggerStyle}
          data-task-morph-id={task.id}
          className={cn(
            viewMode === 'board' ? 'cedar-task-card cedar-flow-in' : 'cedar-task-row cedar-flow-in',
            isDone && (viewMode === 'board' ? 'cedar-task-card--done' : 'cedar-task-row--done'),
          )}
          onDragStart={(event) => {
            setDraggedTaskId(task.id);
            event.dataTransfer.setData('text/plain', task.id);
            event.dataTransfer.effectAllowed = 'move';
          }}
          onDragEnd={() => {
            setDraggedTaskId(null);
            setDragOverCol(null);
          }}
        >
          <div className="cedar-task-row__main">
            <div className="cedar-task-card__lead">
              <Checkbox
                checked={isDone}
                strikethroughOnChecked
                onCheckedChange={() => toggleTaskDone(task.id)}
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
                  onClick={() => cycleTaskStatus(task)}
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

              {!showSubtaskTree && task.subtasks.length > 0 ? (
                <span className="cedar-task-meta-item cedar-tabular">
                  <ListChecks size={11} strokeWidth={1.5} aria-hidden="true" />
                  <span>
                    {task.subtasks.filter((sub) => sub.completed).length}/{task.subtasks.length}
                  </span>
                </span>
              ) : null}
            </div>
          ) : null}
        </article>

        {showSubtaskTree && task.subtasks.length > 0 ? (
          <ul className="cedar-task-subtasks cedar-task-subtasks--external">
            {task.subtasks.map((sub) => (
              <li key={sub.id} className="cedar-task-subtasks__item">
                <Checkbox
                  checked={sub.completed}
                  strikethroughOnChecked
                  onCheckedChange={() => toggleSubtask(task.id, sub.id)}
                  label={sub.title}
                  className="cedar-task-subtasks__checkbox"
                />
              </li>
            ))}
          </ul>
        ) : null}
      </motion.div>
    );
  };

  return (
    <section
      className="cedar-tasks-layout"
      data-dock-open={activeDock !== null ? 'true' : undefined}
      aria-label={t('nav.tasks')}
      data-testid="tasks-route"
    >
      <div ref={tasksMainRef} className="cedar-tasks-layout__main">
        <header className="cedar-tasks-topbar">
          <div className="cedar-route-view__heading-group">
            <h1 className="cedar-tasks-topbar__title">{t('nav.tasks')}</h1>
            {viewMode === 'in_mind' ? (
              inMindItems.length > 0 ? (
                <RollingNumber value={inMindItems.length} className="cedar-route-view__subtitle" />
              ) : null
            ) : filteredTasks.length > 0 ? (
              <RollingNumber value={filteredTasks.length} className="cedar-route-view__subtitle" />
            ) : null}
          </div>

          <div className="cedar-route-view__controls">
            {viewMode === 'board' ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={copy.groupMenuLabel}
                    className="cedar-route-view__group-trigger cedar-pressable"
                  >
                    <Layers size={14} strokeWidth={1.5} aria-hidden="true" />
                    <span>{groupModeLabel}</span>
                    <ChevronDown size={13} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {(
                    [
                      ['status', copy.groupByStatus],
                      ['priority', copy.groupByPriority],
                      ['tag', copy.groupByTag],
                    ] as const
                  ).map(([mode, label]) => (
                    <DropdownMenuItem
                      key={mode}
                      icon={
                        boardGroupMode === mode ? <Check size={14} strokeWidth={1.75} /> : undefined
                      }
                      onSelect={() => setBoardGroupMode(mode)}
                    >
                      {label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}

            <button
              type="button"
              aria-pressed={viewMode === 'in_mind'}
              data-active={viewMode === 'in_mind' ? 'true' : undefined}
              data-testid="tasks-in-mind-toggle"
              className="cedar-route-view__in-mind-toggle cedar-pressable"
              onClick={() => switchViewMode(viewMode === 'in_mind' ? 'list' : 'in_mind')}
            >
              <Lightbulb size={15} strokeWidth={1.5} aria-hidden="true" />
              <span>{copy.inMind}</span>
              {inMindItems.length > 0 ? (
                <span className="cedar-route-view__in-mind-count cedar-tabular">
                  {inMindItems.length}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              aria-label={viewMode === 'list' ? copy.switchToBoard : copy.switchToList}
              aria-pressed={viewMode === 'board'}
              data-active={viewMode === 'board' ? 'true' : undefined}
              className="cedar-tasks-panel__icon-action cedar-pressable"
              onClick={() => switchViewMode(viewMode === 'list' ? 'board' : 'list')}
            >
              {viewMode === 'list' ? (
                <Columns3 size={16} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <List size={16} strokeWidth={1.5} aria-hidden="true" />
              )}
            </button>

            <button
              ref={archivedBtnRef}
              type="button"
              aria-label={copy.archived}
              aria-expanded={activeDock === 'archived'}
              data-active={activeDock === 'archived' ? 'true' : undefined}
              className="cedar-tasks-panel__icon-action cedar-pressable"
              onClick={() => setActiveDock((curr) => (curr === 'archived' ? null : 'archived'))}
            >
              <Archive size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>

            <button
              ref={filtersBtnRef}
              type="button"
              aria-label={copy.filters}
              aria-expanded={activeDock === 'filters'}
              data-active={activeDock === 'filters' || hasCustomFilters ? 'true' : undefined}
              className="cedar-tasks-panel__icon-action cedar-pressable"
              onClick={() => setActiveDock((curr) => (curr === 'filters' ? null : 'filters'))}
            >
              <ListFilter size={16} strokeWidth={1.55} aria-hidden="true" />
              {hasCustomFilters ? (
                <span className="cedar-tasks-panel__filter-dot" aria-hidden="true" />
              ) : null}
            </button>

            <button
              ref={createBtnRef}
              type="button"
              aria-label={copy.newTask}
              aria-expanded={activeDock === 'create'}
              className="cedar-tasks-panel__add-btn cedar-pressable"
              onClick={() => setActiveDock((curr) => (curr === 'create' ? null : 'create'))}
            >
              <Plus size={16} strokeWidth={1.85} aria-hidden="true" />
            </button>
          </div>
        </header>

        <LayoutGroup id="tasks-route-view-group">
          <div className="cedar-tasks-layout__content cedar-scroll-contain">
            {viewMode === 'in_mind' ? (
              <motion.div
                key="view-in-mind"
                className="cedar-in-mind-view"
                data-testid="tasks-in-mind-view"
                initial={
                  isReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6, filter: 'blur(4px)' }
                }
                animate={{
                  opacity: 1,
                  y: 0,
                  filter: 'blur(0px)',
                  transition: { duration: isReducedMotion ? 0.12 : 0.24, ease: liquidMorphEase },
                }}
              >
                <form className="cedar-in-mind-capture" onSubmit={handleInMindSubmit}>
                  <label htmlFor={inMindInputId} className="sr-only">
                    {copy.inMindPlaceholder}
                  </label>
                  <span className="cedar-in-mind-capture__icon" aria-hidden="true">
                    <Lightbulb size={16} strokeWidth={1.5} />
                  </span>
                  <input
                    id={inMindInputId}
                    type="text"
                    autoComplete="off"
                    enterKeyHint="done"
                    placeholder={copy.inMindPlaceholder}
                    value={inMindDraft}
                    className="cedar-in-mind-capture__input"
                    onChange={(event) => setInMindDraft(event.currentTarget.value)}
                    onCompositionEnd={(event) => {
                      lastCompositionEndAtRef.current = event.timeStamp;
                    }}
                    onKeyDown={handleInMindKeyDown}
                  />
                  <button
                    type="submit"
                    className="cedar-in-mind-capture__submit cedar-pressable"
                    disabled={!inMindDraft.trim()}
                  >
                    {copy.inMindSave}
                  </button>
                </form>

                {inMindItems.length === 0 ? (
                  <div className="cedar-quiet-empty cedar-quiet-empty--page cedar-flow-in">
                    <p className="cedar-quiet-empty__title">{copy.inMindEmptyTitle}</p>
                    <p className="cedar-quiet-empty__body">{copy.inMindEmptyBody}</p>
                  </div>
                ) : (
                  <ul className="cedar-in-mind-list" aria-label={copy.inMind}>
                    <AnimatePresence initial={false}>
                      {inMindItems.map((item, idx) => {
                        const nudgeHint = formatInMindNudgeHint(item, locale);
                        const staggerStyle: StaggerStyle = { '--stagger-index': Math.min(idx, 6) };

                        return (
                          <motion.li
                            key={item.id}
                            className="cedar-task-motion-wrap"
                            {...morphListItemMotion}
                          >
                            <article
                              style={staggerStyle}
                              data-in-mind-id={item.id}
                              data-status={item.status}
                              className="cedar-in-mind-card cedar-flow-in"
                            >
                              <div className="cedar-in-mind-card__body">
                                <h2 className="cedar-in-mind-card__title">{item.title}</h2>
                                {item.context ? (
                                  <p className="cedar-in-mind-card__context">{item.context}</p>
                                ) : null}
                                <div className="cedar-in-mind-card__meta">
                                  <Clock size={12} strokeWidth={1.5} aria-hidden="true" />
                                  <span>{nudgeHint.relativeLabel}</span>
                                  {nudgeHint.dateLabel ? (
                                    <>
                                      <span className="cedar-in-mind-card__sep" aria-hidden="true">
                                        ·
                                      </span>
                                      <span className="cedar-in-mind-card__date cedar-tabular">
                                        {nudgeHint.dateLabel}
                                      </span>
                                    </>
                                  ) : null}
                                  {item.status === 'snoozed' ? (
                                    <span className="cedar-in-mind-card__badge">
                                      {copy.inMindSnoozed}
                                    </span>
                                  ) : null}
                                </div>
                              </div>

                              <div className="cedar-in-mind-card__actions">
                                <button
                                  type="button"
                                  className="cedar-in-mind-card__action cedar-in-mind-card__action--primary cedar-pressable"
                                  onClick={() => handleScheduleInMindToday(item)}
                                >
                                  <Calendar size={13} strokeWidth={1.5} aria-hidden="true" />
                                  <span>{copy.scheduleToday}</span>
                                </button>
                                <button
                                  type="button"
                                  className="cedar-in-mind-card__action cedar-pressable"
                                  onClick={() => handleSnoozeInMind(item)}
                                >
                                  <Clock size={13} strokeWidth={1.5} aria-hidden="true" />
                                  <span>{copy.snooze3Days}</span>
                                </button>
                                <button
                                  type="button"
                                  className="cedar-in-mind-card__action cedar-pressable"
                                  onClick={() => handleCompleteInMind(item)}
                                >
                                  <Check size={13} strokeWidth={1.5} aria-hidden="true" />
                                  <span>{copy.markDone}</span>
                                </button>
                              </div>
                            </article>
                          </motion.li>
                        );
                      })}
                    </AnimatePresence>
                  </ul>
                )}
              </motion.div>
            ) : viewMode === 'board' ? (
              <motion.div
                key="view-board"
                className={cn(
                  'cedar-kanban-grid',
                  kanbanColumns.length >= 4 && 'cedar-kanban-grid--four',
                )}
                data-testid="tasks-kanban-board"
                initial={isReducedMotion ? { opacity: 0 } : { opacity: 0.6 }}
                animate={{
                  opacity: 1,
                  transition: { duration: isReducedMotion ? 0.1 : 0.2, ease: liquidMorphEase },
                }}
              >
                {kanbanColumns.map((col, colIdx) => {
                  const colStyle: StaggerStyle = { '--stagger-index': colIdx };

                  return (
                    <section
                      key={col.key}
                      aria-label={col.label}
                      style={colStyle}
                      data-drag-over={dragOverCol === col.key ? 'true' : undefined}
                      className="cedar-kanban-col cedar-flow-in"
                      onDragOver={(event) => {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        if (dragOverCol !== col.key) {
                          setDragOverCol(col.key);
                        }
                      }}
                      onDragLeave={() => {
                        if (dragOverCol === col.key) {
                          setDragOverCol(null);
                        }
                      }}
                      onDrop={(event) => handleDropOnColumn(event, col.key)}
                    >
                      <header className="cedar-kanban-col__header">
                        <div className="cedar-kanban-col__title-wrap">
                          <h2 className="cedar-kanban-col__title">{col.label}</h2>
                        </div>
                        <span className="cedar-kanban-col__count cedar-tabular">
                          {col.tasks.length}
                        </span>
                      </header>

                      <div className="cedar-kanban-col__cards">
                        <AnimatePresence initial={false}>
                          {col.tasks.map((task, idx) => renderCleanTaskRow(task, idx, false))}
                        </AnimatePresence>
                        <div className="cedar-kanban-dropzone">{copy.dropzone}</div>
                      </div>
                    </section>
                  );
                })}
              </motion.div>
            ) : (
              <motion.div
                key="view-list"
                className="cedar-tasks-list-clean"
                data-testid="tasks-list-view"
                initial={isReducedMotion ? { opacity: 0 } : { opacity: 0.6 }}
                animate={{
                  opacity: 1,
                  transition: { duration: isReducedMotion ? 0.1 : 0.2, ease: liquidMorphEase },
                }}
              >
                {tasks.length === 0 ? (
                  <div className="cedar-quiet-empty cedar-quiet-empty--page cedar-flow-in">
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
                ) : filteredTasks.length === 0 ? (
                  <div className="cedar-quiet-empty cedar-quiet-empty--page cedar-flow-in">
                    <span className="cedar-quiet-empty__icon" aria-hidden="true">
                      <ListFilter size={34} strokeWidth={1.5} />
                    </span>
                    <p className="cedar-quiet-empty__title">{copy.emptyFiltered}</p>
                    <button
                      type="button"
                      className="cedar-quiet-empty__cta cedar-pressable"
                      onClick={resetFilters}
                    >
                      {copy.resetFilters}
                    </button>
                  </div>
                ) : (
                  <div className="cedar-tasks-panel__groups">
                    {groupedListTasks.map((group) => (
                      <div key={group.key} className="cedar-tasks-panel__group">
                        {group.label ? (
                          <div className="cedar-tasks-panel__group-heading">
                            <span>{group.label}</span>
                            <span className="cedar-tabular">{group.items.length}</span>
                          </div>
                        ) : null}
                        <div className="cedar-tasks-list">
                          <AnimatePresence initial={false}>
                            {group.items.map((task, idx) => renderCleanTaskRow(task, idx, true))}
                          </AnimatePresence>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </motion.div>
            )}
          </div>
        </LayoutGroup>

        {/* ── Floating 38px Liquid Morph Overlay anchored to the top-right triggers ── */}
        <LiquidMorphOverlay
          open={activeDock !== null}
          morphKey={activeDock}
          onClose={() => setActiveDock(null)}
          triggerEl={activeDockTriggerEl}
          hostRef={tasksMainRef}
        >
          <TaskSideDock
            mode={activeDock}
            locale={locale}
            onClose={() => setActiveDock(null)}
            onCreateTask={addTask}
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
        </LiquidMorphOverlay>
      </div>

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

      <ToastStack
        toasts={toasts}
        onDismiss={dismissToast}
        position="top-center"
        variant="pill"
        label={locale === 'en' ? 'Notifications' : 'Notificaciones'}
        dismissLabel={locale === 'en' ? 'Dismiss notification' : 'Cerrar notificación'}
      />
    </section>
  );
}

export default function WorkspacePlaceholderRoute({
  section,
}: WorkspacePlaceholderRouteProps): ReactNode {
  const { t } = useI18n();

  if (section === 'tasks') {
    return <TasksRouteView />;
  }

  if (section === 'calendar') {
    return (
      <Suspense fallback={null}>
        <LazyCalendarWorkspace />
      </Suspense>
    );
  }

  return (
    <section className="cedar-route-view">
      <header className="cedar-route-view__header">
        <h1 className="cedar-tasks-topbar__title">{t('nav.notes')}</h1>
      </header>
      <div className="cedar-quiet-empty">
        <p className="cedar-quiet-empty__title">{t('notes.emptyTitle')}</p>
        <p className="cedar-quiet-empty__body">{t('notes.emptyBody')}</p>
      </div>
    </section>
  );
}
