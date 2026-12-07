import type { Note } from '@cedar/domain';
import {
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
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  Flag,
  ListFilter,
  Plus,
  Quote,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useCallback,
  useMemo,
  useState,
} from 'react';
import { useAuth } from '../../lib/auth-context';
import { useI18n } from '../../lib/i18n';
import { TaskDetailModal } from './TaskDetailModal';
import { type TaskDockMode, TaskSideDock } from './TaskSideDock';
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

export interface TasksSidePanelProps {
  readonly activeNote: Note | null;
  readonly onHoverSourceQuote?: (quote: string | null) => void;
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
  onHoverSourceQuote,
  className,
}: TasksSidePanelProps): ReactNode {
  const { t, locale } = useI18n();
  const { user, credits } = useAuth();
  const userId = user?.id ?? 'local';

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

  const [activeDock, setActiveDock] = useState<TaskDockMode>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<TasksFilterValue>('all');
  const [groupBy, setGroupBy] = useState<TasksGroupBy>('none');
  const [sortBy, setSortBy] = useState<TasksSortBy>('recent');
  const [showCompleted, setShowCompleted] = useState(true);

  const [collapsedTaskIds, setCollapsedTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const [addingSubtaskForId, setAddingSubtaskForId] = useState<string | null>(null);
  const [inlineSubtaskText, setInlineSubtaskText] = useState('');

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
            aiOff: 'Enable Plan with AI in the note toolbar to extract tasks automatically',
            creditsHeading: 'AI activity and credits',
            noCreditsInfo: 'Sign in to view your monthly AI credit balance',
            cycleStatus: 'Change status',
            noTagGroup: 'General',
            noPriorityGroup: 'No priority',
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
            aiOff:
              'Activa Planear con IA en la barra de la nota para extraer tareas automáticamente',
            creditsHeading: 'Actividad IA y créditos',
            noCreditsInfo: 'Inicia sesión para consultar tu balance mensual de créditos',
            cycleStatus: 'Cambiar estado',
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

    return (
      <li
        key={task.id}
        style={staggerStyle}
        data-task-status={task.status}
        data-linked-note={isLinkedToCurrentNote ? 'true' : undefined}
        className={cn('cedar-task-row cedar-flow-in', isDone && 'cedar-task-row--done')}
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
      </li>
    );
  };

  return (
    <aside
      className={cn('cedar-tasks-panel', className)}
      aria-label={t('nav.tasks')}
      data-testid="tasks-side-panel"
    >
      {activeDock !== null ? (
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
      ) : (
        <>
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
                aria-expanded={false}
                className="cedar-tasks-panel__icon-action cedar-pressable"
                onClick={() => setActiveDock('archived')}
              >
                <Archive size={16} strokeWidth={1.5} aria-hidden="true" />
              </button>

              <button
                type="button"
                aria-label={copy.filterTasks}
                aria-expanded={false}
                data-active={hasCustomFilters ? 'true' : undefined}
                className="cedar-tasks-panel__icon-action cedar-pressable"
                onClick={() => setActiveDock('filters')}
              >
                <ListFilter size={16} strokeWidth={1.55} aria-hidden="true" />
                {hasCustomFilters ? (
                  <span className="cedar-tasks-panel__filter-dot" aria-hidden="true" />
                ) : null}
              </button>

              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label={t('ai.activityTitle')}
                    className={cn(
                      'cedar-tasks-panel__ai-btn cedar-pressable',
                      activeNote?.aiEnabled && 'cedar-tasks-panel__ai-btn--active',
                    )}
                  >
                    <Sparkles size={15} strokeWidth={1.5} aria-hidden="true" />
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
                aria-expanded={false}
                className="cedar-tasks-panel__add-btn cedar-pressable"
                onClick={() => setActiveDock('create')}
              >
                <Plus size={16} strokeWidth={1.85} aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="cedar-tasks-panel__scroll cedar-scroll-contain">
            {tasks.length === 0 ? (
              <div className="cedar-quiet-empty cedar-flow-in">
                <p className="cedar-quiet-empty__title">{t('tasks.emptyTitle')}</p>
                <p className="cedar-quiet-empty__body">{t('tasks.emptyBody')}</p>
                <button
                  type="button"
                  className="cedar-quiet-empty__cta cedar-pressable"
                  onClick={() => setActiveDock('create')}
                >
                  <Plus size={14} strokeWidth={1.6} aria-hidden="true" />
                  <span>{copy.createFirstTask}</span>
                </button>
              </div>
            ) : visibleTasks.length === 0 ? (
              <div className="cedar-quiet-empty cedar-flow-in">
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
                      {group.items.map((task, idx) => renderTaskRow(task, idx))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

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
