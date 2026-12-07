import type { Note } from '@cedar/domain';
import {
  Badge,
  Button,
  Checkbox,
  CreditMeter,
  IconButton,
  Input,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  cn,
} from '@cedar/ui';
import {
  Archive,
  ArchiveRestore,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Flag,
  ListFilter,
  Plus,
  Quote,
  RotateCcw,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAuth } from '../../lib/auth-context';
import { useI18n } from '../../lib/i18n';
import { DatePickerPopover, TimePickerPopover } from './DateTimePickers';
import { TaskDetailModal } from './TaskDetailModal';
import {
  type TasksFilterValue,
  type TasksGroupBy,
  type TasksSortBy,
  type WorkspaceTaskItem,
  type WorkspaceTaskPriority,
  type WorkspaceTaskStatus,
  generateTaskId,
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

export interface TasksSidePanelProps {
  readonly activeNote: Note | null;
  readonly onHoverSourceQuote?: (quote: string | null) => void;
  readonly className?: string;
}

interface StaggerStyle extends CSSProperties {
  '--stagger-index'?: number;
}

type ActiveDrawer = null | 'create' | 'filters' | 'archived';

interface TaskGroupBucket {
  readonly key: string;
  readonly label: string | null;
  readonly items: readonly WorkspaceTaskItem[];
}

export function TasksSidePanel({
  activeNote,
  onHoverSourceQuote,
  className,
}: TasksSidePanelProps): ReactNode {
  const { t, locale } = useI18n();
  const { user, credits } = useAuth();
  const userId = user?.id ?? 'local';
  const taskTitleInputId = useId();
  const taskDescInputId = useId();
  const taskTitleInputRef = useRef<HTMLInputElement | null>(null);

  const {
    tasks,
    archivedTasks,
    addTask,
    updateTask,
    toggleTaskDone,
    updateTaskStatus,
    archiveTask,
    restoreTask,
    toggleSubtask,
    addSubtask,
    deleteTask,
  } = useWorkspaceTasks(userId);

  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<TasksFilterValue>('all');
  const [groupBy, setGroupBy] = useState<TasksGroupBy>('none');
  const [sortBy, setSortBy] = useState<TasksSortBy>('recent');
  const [showCompleted, setShowCompleted] = useState(true);

  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskDesc, setNewTaskDesc] = useState('');
  const [newTaskTag, setNewTaskTag] = useState('');
  const [newTaskStatus, setNewTaskStatus] = useState<WorkspaceTaskStatus>('pending');
  const [newTaskPriority, setNewTaskPriority] = useState<WorkspaceTaskPriority | null>(null);
  const [newTaskDue, setNewTaskDue] = useState<string>('');
  const [newTaskTime, setNewTaskTime] = useState<string>('');
  const [newSubtaskDraft, setNewSubtaskDraft] = useState('');
  const [pendingSubtasks, setPendingSubtasks] = useState<
    Array<{ readonly id: string; readonly title: string }>
  >([]);
  const [linkToActiveNote, setLinkToActiveNote] = useState(true);
  const [collapsedTaskIds, setCollapsedTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const [addingSubtaskForId, setAddingSubtaskForId] = useState<string | null>(null);
  const [inlineSubtaskText, setInlineSubtaskText] = useState('');

  const noteQuoteCandidate = useMemo(() => extractNoteQuoteCandidate(activeNote), [activeNote]);

  const selectedTask = useMemo(
    () => (selectedTaskId ? (tasks.find((item) => item.id === selectedTaskId) ?? null) : null),
    [selectedTaskId, tasks],
  );

  // Close active slide-over drawer cleanly on Escape & focus title input when opening Create drawer
  useEffect(() => {
    if (activeDrawer === 'create') {
      taskTitleInputRef.current?.focus();
    }
    if (activeDrawer === null || typeof window === 'undefined') {
      return;
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setActiveDrawer(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeDrawer]);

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
            archivedEmpty: 'No archived tasks',
            restoreTask: 'Restore',
            newTask: 'New task',
            createTaskHeading: 'Create task',
            createFirstTask: 'Create first task',
            all: 'All',
            pending: 'Pending',
            inProgress: 'In progress',
            done: 'Done',
            titlePlaceholder: 'Title',
            descPlaceholder: 'Description',
            tagPlaceholder: 'Project or tag',
            subtaskPlaceholder: 'Add subtask…',
            addSubtaskAction: 'Add subtask',
            statusLabel: 'Status',
            priorityLabel: 'Priority',
            noPriority: 'None',
            priorityHigh: 'High',
            priorityMedium: 'Medium',
            priorityLow: 'Low',
            dueLabel: 'Schedule',
            dueToday: 'Today',
            dueTomorrow: 'Tomorrow',
            linkNote: 'Link to active note',
            createAction: 'Create',
            deleteTask: 'Delete task',
            inspectTask: 'Open details',
            toggleSubtasks: 'Toggle subtasks',
            emptyFiltered: 'No tasks match these filters',
            clearFilter: 'Reset filters',
            aiReady: 'Plan with AI active for this note',
            aiOff: 'Enable Plan with AI in the note toolbar to extract tasks automatically',
            creditsHeading: 'AI activity and credits',
            noCreditsInfo: 'Sign in to view your monthly AI credit balance',
            cycleStatus: 'Change status',
            groupByHeading: 'Group by',
            groupNone: 'None',
            groupStatus: 'Status',
            groupPriority: 'Priority',
            groupTag: 'Tag',
            sortByHeading: 'Sort by',
            sortRecent: 'Recent',
            sortPriority: 'Priority',
            sortDue: 'Due date',
            sortTitle: 'Title',
            filterStatusHeading: 'Filter by status',
            completedHeading: 'Completed tasks',
            showCompleted: 'Show',
            hideCompleted: 'Hide',
            noTagGroup: 'General',
            noPriorityGroup: 'No priority',
          }
        : {
            filterTasks: 'Filtros',
            archivedLabel: 'Archivadas',
            archivedEmpty: 'No hay tareas archivadas',
            restoreTask: 'Restaurar',
            newTask: 'Nueva tarea',
            createTaskHeading: 'Crear tarea',
            createFirstTask: 'Crear primera tarea',
            all: 'Todas',
            pending: 'Pendiente',
            inProgress: 'En proceso',
            done: 'Hecha',
            titlePlaceholder: 'Título',
            descPlaceholder: 'Descripción',
            tagPlaceholder: 'Proyecto o etiqueta',
            subtaskPlaceholder: 'Añadir subtarea…',
            addSubtaskAction: 'Añadir subtarea',
            statusLabel: 'Estado',
            priorityLabel: 'Prioridad',
            noPriority: 'Sin prioridad',
            priorityHigh: 'Alta',
            priorityMedium: 'Media',
            priorityLow: 'Baja',
            dueLabel: 'Fecha y hora',
            dueToday: 'Hoy',
            dueTomorrow: 'Mañana',
            linkNote: 'Vincular a la nota activa',
            createAction: 'Crear',
            deleteTask: 'Eliminar tarea',
            inspectTask: 'Abrir detalle',
            toggleSubtasks: 'Mostrar u ocultar subtareas',
            emptyFiltered: 'No hay tareas con estos filtros',
            clearFilter: 'Restablecer',
            aiReady: 'Planear con IA activo en esta nota',
            aiOff:
              'Activa Planear con IA en la barra de la nota para extraer tareas automáticamente',
            creditsHeading: 'Actividad IA y créditos',
            noCreditsInfo: 'Inicia sesión para consultar tu balance mensual de créditos',
            cycleStatus: 'Cambiar estado',
            groupByHeading: 'Agrupar por',
            groupNone: 'Sin agrupar',
            groupStatus: 'Estado',
            groupPriority: 'Prioridad',
            groupTag: 'Etiqueta',
            sortByHeading: 'Ordenar por',
            sortRecent: 'Recientes',
            sortPriority: 'Prioridad',
            sortDue: 'Entrega',
            sortTitle: 'Título',
            filterStatusHeading: 'Filtrar',
            completedHeading: 'Tareas hechas',
            showCompleted: 'Mostrar',
            hideCompleted: 'Ocultar',
            noTagGroup: 'General',
            noPriorityGroup: 'Sin prioridad',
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

  const resetCreator = useCallback(() => {
    setNewTaskTitle('');
    setNewTaskDesc('');
    setNewTaskTag('');
    setNewTaskStatus('pending');
    setNewTaskPriority(null);
    setNewTaskDue('');
    setNewTaskTime('');
    setNewSubtaskDraft('');
    setPendingSubtasks([]);
  }, []);

  const handleAppendDraftSubtask = useCallback(() => {
    const clean = newSubtaskDraft.trim();
    if (clean.length === 0) {
      return;
    }
    setPendingSubtasks((prev) => [...prev, { id: generateTaskId('draft-sub'), title: clean }]);
    setNewSubtaskDraft('');
  }, [newSubtaskDraft]);

  const handleCreateSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const title = newTaskTitle.trim();
      if (title.length === 0) {
        return;
      }

      const draftTitles = pendingSubtasks.map((entry) => entry.title);
      const allSubtasks = newSubtaskDraft.trim()
        ? [...draftTitles, newSubtaskDraft.trim()]
        : draftTitles;

      addTask({
        title,
        description: newTaskDesc.trim() || null,
        noteId: linkToActiveNote && activeNote ? activeNote.id : null,
        status: newTaskStatus,
        priority: newTaskPriority,
        tag: newTaskTag.trim() || null,
        dueLabel: newTaskDue || null,
        dueTime: newTaskTime || null,
        sourceQuote: linkToActiveNote && activeNote ? noteQuoteCandidate : null,
        subtaskTitles: allSubtasks,
      });

      resetCreator();
      setActiveDrawer(null);
    },
    [
      activeNote,
      addTask,
      linkToActiveNote,
      newSubtaskDraft,
      newTaskDesc,
      newTaskDue,
      newTaskPriority,
      newTaskStatus,
      newTaskTag,
      newTaskTime,
      newTaskTitle,
      noteQuoteCandidate,
      pendingSubtasks,
      resetCreator,
    ],
  );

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

  const renderTaskCard = (task: WorkspaceTaskItem, index: number) => {
    const isDone = task.status === 'done';
    const statusMeta = getTaskStatusPresentation(task.status, locale);
    const priorityMeta = task.priority ? getPriorityPresentation(task.priority, locale) : null;
    const hasSubtasks = task.subtasks.length > 0;
    const isSubtasksExpanded = !collapsedTaskIds.has(task.id);
    const completedSubtasks = task.subtasks.filter((sub) => sub.completed).length;
    const isLinkedToCurrentNote =
      Boolean(task.sourceQuote) && (task.noteId === null || task.noteId === activeNote?.id);
    const staggerStyle: StaggerStyle = { '--stagger-index': Math.min(index, 8) };

    return (
      <li
        key={task.id}
        style={staggerStyle}
        data-task-status={task.status}
        data-linked-note={isLinkedToCurrentNote ? 'true' : undefined}
        className={cn(
          'cedar-task-card cedar-task-card--interactive cedar-flow-in',
          isDone && 'cedar-task-card--done',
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
        <div className="cedar-task-card__main">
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
              aria-label={`${copy.addSubtaskAction}: ${task.title}`}
              title={copy.addSubtaskAction}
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
              title={copy.deleteTask}
              icon={<Trash2 size={14} strokeWidth={1.5} />}
              className="cedar-task-card__tool-btn"
              onClick={() => deleteTask(task.id)}
            />
          </div>
        </div>

        {task.description ? <p className="cedar-task-card__desc">{task.description}</p> : null}

        <div className="cedar-task-card__meta">
          <button
            type="button"
            className="cedar-task-card__status-trigger"
            aria-label={`${copy.cycleStatus}: ${statusMeta.label}`}
            onClick={() => handleCycleStatus(task)}
          >
            <Badge size="sm" tone={statusMeta.tone} dot>
              {statusMeta.label}
            </Badge>
          </button>

          {priorityMeta ? (
            <Badge size="sm" tone={priorityMeta.tone} icon={<Flag size={11} strokeWidth={1.5} />}>
              {priorityMeta.label}
            </Badge>
          ) : null}

          {task.tag ? (
            <Badge size="sm" tone="neutral">
              {task.tag}
            </Badge>
          ) : null}

          {task.dueLabel ? (
            <Badge size="sm" tone="subtle" mono icon={<Calendar size={12} strokeWidth={1.5} />}>
              {task.dueLabel}
            </Badge>
          ) : null}

          {task.dueTime ? (
            <Badge size="sm" tone="subtle" mono icon={<Clock size={11} strokeWidth={1.5} />}>
              {task.dueTime}
            </Badge>
          ) : null}

          {isLinkedToCurrentNote && task.sourceQuote ? (
            <Badge
              size="sm"
              tone="accent"
              icon={<Quote size={12} strokeWidth={1.5} />}
              title={task.sourceQuote}
            >
              {locale === 'en' ? 'Note' : 'Nota'}
            </Badge>
          ) : null}

          {hasSubtasks ? (
            <button
              type="button"
              className="cedar-task-card__subtasks-toggle cedar-tabular"
              aria-expanded={isSubtasksExpanded}
              aria-label={`${copy.toggleSubtasks} (${completedSubtasks}/${task.subtasks.length})`}
              onClick={() => toggleSubtasksVisibility(task.id)}
            >
              {isSubtasksExpanded ? (
                <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
              )}
              <span>
                {completedSubtasks}/{task.subtasks.length}
              </span>
            </button>
          ) : null}
        </div>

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
      </li>
    );
  };

  return (
    <aside
      className={cn('cedar-tasks-panel', className)}
      aria-label={t('nav.tasks')}
      data-testid="tasks-side-panel"
    >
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
            aria-label={copy.filterTasks}
            aria-expanded={activeDrawer === 'filters'}
            title={copy.filterTasks}
            data-active={activeDrawer === 'filters' || hasCustomFilters ? 'true' : undefined}
            className="cedar-tasks-panel__icon-action cedar-pressable"
            onClick={() => setActiveDrawer((curr) => (curr === 'filters' ? null : 'filters'))}
          >
            <ListFilter size={17} strokeWidth={1.6} aria-hidden="true" />
            {hasCustomFilters ? (
              <span className="cedar-tasks-panel__filter-dot" aria-hidden="true" />
            ) : null}
          </button>

          {archivedTasks.length > 0 ? (
            <button
              type="button"
              aria-label={copy.archivedLabel}
              aria-expanded={activeDrawer === 'archived'}
              title={copy.archivedLabel}
              data-active={activeDrawer === 'archived' ? 'true' : undefined}
              className="cedar-tasks-panel__icon-action cedar-pressable"
              onClick={() => setActiveDrawer((curr) => (curr === 'archived' ? null : 'archived'))}
            >
              <Archive size={16} strokeWidth={1.55} aria-hidden="true" />
            </button>
          ) : null}

          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={t('ai.activityTitle')}
                title={t('ai.activityTitle')}
                className={cn(
                  'cedar-tasks-panel__ai-btn cedar-pressable',
                  activeNote?.aiEnabled && 'cedar-tasks-panel__ai-btn--active',
                )}
              >
                <Sparkles size={17} strokeWidth={1.5} aria-hidden="true" />
                {credits !== null ? (
                  <span className="cedar-tasks-panel__ai-credits cedar-tabular">
                    {credits.totalRemaining}
                  </span>
                ) : null}
              </button>
            </PopoverTrigger>

            <PopoverContent align="end" width="md">
              <PopoverHeader>
                <PopoverTitle>{copy.creditsHeading}</PopoverTitle>
                <PopoverDescription>
                  {activeNote?.aiEnabled ? copy.aiReady : copy.aiOff}
                </PopoverDescription>
              </PopoverHeader>

              {credits !== null ? (
                <CreditMeter
                  variant="compact"
                  remaining={credits.totalRemaining}
                  monthlyAllowance={credits.monthlyAllowance}
                  topupBalance={credits.topupBalance}
                  planCode={credits.planCode}
                  locale={locale}
                />
              ) : (
                <p className="cedar-tasks-panel__popover-note">{copy.noCreditsInfo}</p>
              )}
            </PopoverContent>
          </Popover>

          <button
            type="button"
            aria-label={copy.newTask}
            aria-expanded={activeDrawer === 'create'}
            title={copy.newTask}
            className="cedar-tasks-panel__add-btn cedar-pressable"
            onClick={() => setActiveDrawer((curr) => (curr === 'create' ? null : 'create'))}
          >
            <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="cedar-tasks-panel__scroll cedar-scroll-contain">
        {tasks.length === 0 ? (
          <div className="cedar-tasks-panel__empty cedar-flow-in">
            <span className="cedar-tasks-panel__empty-icon" aria-hidden="true">
              <CheckCircle2 size={18} strokeWidth={1.5} />
            </span>
            <p className="cedar-tasks-panel__empty-title">{t('tasks.emptyTitle')}</p>
            <p className="cedar-tasks-panel__empty-body">{t('tasks.emptyBody')}</p>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Plus size={16} strokeWidth={1.5} aria-hidden="true" />}
              onClick={() => setActiveDrawer('create')}
            >
              {copy.createFirstTask}
            </Button>
          </div>
        ) : visibleTasks.length === 0 ? (
          <div className="cedar-tasks-panel__empty cedar-flow-in">
            <p className="cedar-tasks-panel__empty-title">{copy.emptyFiltered}</p>
            <Button variant="ghost" size="sm" onClick={resetFilters}>
              {copy.clearFilter}
            </Button>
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
                  className="cedar-tasks-panel__list"
                  aria-label={group.label ? `${t('nav.tasks')} — ${group.label}` : t('nav.tasks')}
                >
                  {group.items.map((task, idx) => renderTaskCard(task, idx))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── Right-side slide-over drawers ("Crear tarea", "Filtros", "Archivadas") ── */}
      {activeDrawer !== null ? (
        <div className="cedar-drawer-layer">
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('common.close')}
            className="cedar-drawer-scrim"
            onClick={() => setActiveDrawer(null)}
          />

          {activeDrawer === 'create' ? (
            <dialog
              open
              aria-label={copy.createTaskHeading}
              data-testid="quick-task-creator"
              className="cedar-side-drawer"
            >
              <header className="cedar-side-drawer__header">
                <h3 className="cedar-side-drawer__title">{copy.createTaskHeading}</h3>
                <button
                  type="button"
                  aria-label={t('common.close')}
                  className="cedar-side-drawer__close cedar-pressable"
                  onClick={() => setActiveDrawer(null)}
                >
                  <X size={16} strokeWidth={1.6} aria-hidden="true" />
                </button>
              </header>

              <form className="cedar-side-drawer__form" onSubmit={handleCreateSubmit}>
                <div className="cedar-side-drawer__body cedar-scroll-contain">
                  <div className="cedar-drawer-fields">
                    <input
                      ref={taskTitleInputRef}
                      id={taskTitleInputId}
                      type="text"
                      autoComplete="off"
                      aria-label={copy.titlePlaceholder}
                      placeholder={copy.titlePlaceholder}
                      value={newTaskTitle}
                      onChange={(event) => setNewTaskTitle(event.currentTarget.value)}
                      className="cedar-drawer-title-input"
                    />
                    <textarea
                      id={taskDescInputId}
                      rows={2}
                      autoComplete="off"
                      aria-label={copy.descPlaceholder}
                      placeholder={copy.descPlaceholder}
                      value={newTaskDesc}
                      onChange={(event) => setNewTaskDesc(event.currentTarget.value)}
                      className="cedar-drawer-desc-input"
                    />
                  </div>

                  <div className="cedar-drawer-section">
                    <span className="cedar-drawer-section__label">{copy.statusLabel}</span>
                    <div className="cedar-drawer-pill-row">
                      {(
                        [
                          ['pending', copy.pending],
                          ['in_progress', copy.inProgress],
                          ['done', copy.done],
                        ] as const
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={newTaskStatus === value}
                          data-selected={newTaskStatus === value ? 'true' : undefined}
                          className="cedar-drawer-pill cedar-pressable"
                          onClick={() => setNewTaskStatus(value)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="cedar-drawer-section">
                    <span className="cedar-drawer-section__label">{copy.tagPlaceholder}</span>
                    <div className="cedar-drawer-tag-wrap">
                      <Tag size={14} strokeWidth={1.5} aria-hidden="true" />
                      <input
                        type="text"
                        autoComplete="off"
                        aria-label={copy.tagPlaceholder}
                        placeholder={copy.tagPlaceholder}
                        value={newTaskTag}
                        onChange={(event) => setNewTaskTag(event.currentTarget.value)}
                        className="cedar-drawer-inline-input"
                      />
                    </div>
                  </div>

                  <div className="cedar-drawer-section">
                    <span className="cedar-drawer-section__label">{copy.priorityLabel}</span>
                    <div className="cedar-drawer-pill-row">
                      {(
                        [
                          [null, copy.noPriority],
                          ['high', copy.priorityHigh],
                          ['medium', copy.priorityMedium],
                          ['low', copy.priorityLow],
                        ] as const
                      ).map(([value, label]) => (
                        <button
                          key={value ?? 'none'}
                          type="button"
                          aria-pressed={newTaskPriority === value}
                          data-selected={newTaskPriority === value ? 'true' : undefined}
                          className="cedar-drawer-pill cedar-pressable"
                          onClick={() => setNewTaskPriority(value)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="cedar-drawer-section">
                    <span className="cedar-drawer-section__label">{copy.dueLabel}</span>
                    <div className="cedar-drawer-pill-row">
                      <button
                        type="button"
                        aria-pressed={newTaskDue === copy.dueToday}
                        data-selected={newTaskDue === copy.dueToday ? 'true' : undefined}
                        className="cedar-drawer-pill cedar-pressable"
                        onClick={() =>
                          setNewTaskDue((curr) => (curr === copy.dueToday ? '' : copy.dueToday))
                        }
                      >
                        {copy.dueToday}
                      </button>
                      <DatePickerPopover
                        value={newTaskDue}
                        onChange={setNewTaskDue}
                        locale={locale}
                        align="end"
                      />
                      <TimePickerPopover
                        value={newTaskTime}
                        onChange={setNewTaskTime}
                        locale={locale}
                        align="end"
                      />
                    </div>
                  </div>

                  <div className="cedar-drawer-section">
                    <span className="cedar-drawer-section__label">{copy.addSubtaskAction}</span>
                    <div className="cedar-task-creator__subtask-input-row">
                      <Input
                        size="sm"
                        autoComplete="off"
                        aria-label={copy.subtaskPlaceholder}
                        placeholder={copy.subtaskPlaceholder}
                        value={newSubtaskDraft}
                        onChange={(event) => setNewSubtaskDraft(event.currentTarget.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            handleAppendDraftSubtask();
                          }
                        }}
                      />
                      <IconButton
                        variant="secondary"
                        size="sm"
                        aria-label={copy.addSubtaskAction}
                        icon={<Plus size={15} strokeWidth={1.5} />}
                        onClick={handleAppendDraftSubtask}
                      />
                    </div>
                    {pendingSubtasks.length > 0 ? (
                      <ul className="cedar-task-creator__subtasks">
                        {pendingSubtasks.map((subItem) => (
                          <li key={subItem.id} className="cedar-task-creator__subtask-pill">
                            <span>{subItem.title}</span>
                            <button
                              type="button"
                              className="cedar-task-creator__subtask-remove"
                              aria-label={`${t('common.delete')} ${subItem.title}`}
                              onClick={() =>
                                setPendingSubtasks((prev) =>
                                  prev.filter((item) => item.id !== subItem.id),
                                )
                              }
                            >
                              <X size={12} strokeWidth={1.5} aria-hidden="true" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>

                  {activeNote && noteQuoteCandidate ? (
                    <div className="cedar-task-creator__quote-toggle">
                      <Checkbox
                        checked={linkToActiveNote}
                        onCheckedChange={setLinkToActiveNote}
                        label={copy.linkNote}
                      />
                    </div>
                  ) : null}
                </div>

                <footer className="cedar-side-drawer__footer">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      resetCreator();
                      setActiveDrawer(null);
                    }}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    pill
                    disabled={!newTaskTitle.trim()}
                  >
                    {copy.createAction}
                  </Button>
                </footer>
              </form>
            </dialog>
          ) : activeDrawer === 'archived' ? (
            <dialog
              open
              aria-label={copy.archivedLabel}
              data-testid="tasks-archived-drawer"
              className="cedar-side-drawer"
            >
              <header className="cedar-side-drawer__header">
                <h3 className="cedar-side-drawer__title">{copy.archivedLabel}</h3>
                <button
                  type="button"
                  aria-label={t('common.close')}
                  className="cedar-side-drawer__close cedar-pressable"
                  onClick={() => setActiveDrawer(null)}
                >
                  <X size={16} strokeWidth={1.6} aria-hidden="true" />
                </button>
              </header>

              <div className="cedar-side-drawer__body cedar-scroll-contain">
                {archivedTasks.length === 0 ? (
                  <div className="cedar-tasks-panel__empty">
                    <Archive size={20} strokeWidth={1.5} aria-hidden="true" />
                    <p className="cedar-tasks-panel__empty-title">{copy.archivedEmpty}</p>
                  </div>
                ) : (
                  <ul className="cedar-tasks-panel__list">
                    {archivedTasks.map((item) => (
                      <li key={item.id} className="cedar-archived-card">
                        <span className="cedar-archived-card__title">{item.title}</span>
                        <div className="cedar-archived-card__actions">
                          <button
                            type="button"
                            className="cedar-drawer-pill cedar-pressable"
                            onClick={() => restoreTask(item.id)}
                          >
                            <ArchiveRestore size={13} strokeWidth={1.5} aria-hidden="true" />
                            <span>{copy.restoreTask}</span>
                          </button>
                          <IconButton
                            variant="ghost"
                            size="sm"
                            aria-label={`${copy.deleteTask}: ${item.title}`}
                            icon={<Trash2 size={14} strokeWidth={1.5} />}
                            onClick={() => deleteTask(item.id)}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </dialog>
          ) : (
            <dialog
              open
              aria-label={copy.filterTasks}
              data-testid="tasks-filters-drawer"
              className="cedar-side-drawer"
            >
              <header className="cedar-side-drawer__header">
                <div className="cedar-side-drawer__title-group">
                  <h3 className="cedar-side-drawer__title">{copy.filterTasks}</h3>
                  {hasCustomFilters ? (
                    <button
                      type="button"
                      className="cedar-side-drawer__reset cedar-pressable"
                      onClick={resetFilters}
                    >
                      <RotateCcw size={12} strokeWidth={1.6} aria-hidden="true" />
                      <span>{copy.clearFilter}</span>
                    </button>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label={t('common.close')}
                  className="cedar-side-drawer__close cedar-pressable"
                  onClick={() => setActiveDrawer(null)}
                >
                  <X size={16} strokeWidth={1.6} aria-hidden="true" />
                </button>
              </header>

              <div className="cedar-side-drawer__body cedar-scroll-contain">
                <div className="cedar-drawer-section">
                  <span className="cedar-drawer-section__label">{copy.groupByHeading}</span>
                  <div className="cedar-drawer-pill-grid">
                    {(
                      [
                        ['none', copy.groupNone],
                        ['status', copy.groupStatus],
                        ['priority', copy.groupPriority],
                        ['tag', copy.groupTag],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={groupBy === value}
                        data-selected={groupBy === value ? 'true' : undefined}
                        className="cedar-drawer-pill cedar-pressable"
                        onClick={() => setGroupBy(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="cedar-drawer-section">
                  <span className="cedar-drawer-section__label">{copy.sortByHeading}</span>
                  <div className="cedar-drawer-pill-grid">
                    {(
                      [
                        ['recent', copy.sortRecent],
                        ['priority', copy.sortPriority],
                        ['due', copy.sortDue],
                        ['title', copy.sortTitle],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={sortBy === value}
                        data-selected={sortBy === value ? 'true' : undefined}
                        className="cedar-drawer-pill cedar-pressable"
                        onClick={() => setSortBy(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="cedar-drawer-section">
                  <span className="cedar-drawer-section__label">{copy.filterStatusHeading}</span>
                  <div className="cedar-drawer-pill-grid">
                    {(
                      [
                        ['all', `${copy.all} (${counts.all})`],
                        ['pending', `${copy.pending} (${counts.pending})`],
                        ['in_progress', `${copy.inProgress} (${counts.inProgress})`],
                        ['done', `${copy.done} (${counts.done})`],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={filterStatus === value}
                        data-selected={filterStatus === value ? 'true' : undefined}
                        className="cedar-drawer-pill cedar-pressable"
                        onClick={() => setFilterStatus(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="cedar-drawer-section">
                  <span className="cedar-drawer-section__label">{copy.completedHeading}</span>
                  <div className="cedar-drawer-pill-grid">
                    <button
                      type="button"
                      aria-pressed={showCompleted}
                      data-selected={showCompleted ? 'true' : undefined}
                      className="cedar-drawer-pill cedar-pressable"
                      onClick={() => setShowCompleted(true)}
                    >
                      {copy.showCompleted}
                    </button>
                    <button
                      type="button"
                      aria-pressed={!showCompleted}
                      data-selected={!showCompleted ? 'true' : undefined}
                      className="cedar-drawer-pill cedar-pressable"
                      onClick={() => setShowCompleted(false)}
                    >
                      {copy.hideCompleted}
                    </button>
                  </div>
                </div>
              </div>
            </dialog>
          )}
        </div>
      ) : null}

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
