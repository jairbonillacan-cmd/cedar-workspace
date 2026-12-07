import {
  Badge,
  Button,
  Checkbox,
  Chip,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  Input,
  type SegmentedTabOption,
  SegmentedTabs,
  cn,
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
  List,
  ListFilter,
  Plus,
  Tag,
  Trash2,
} from 'lucide-react';
import {
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  useCallback,
  useMemo,
  useState,
} from 'react';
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
} from '../features/notes/TasksSidePanel';
import { useAuth } from '../lib/auth-context';
import { useI18n } from '../lib/i18n';

export interface WorkspacePlaceholderRouteProps {
  readonly section: 'notes' | 'tasks' | 'calendar';
}

type TasksViewMode = 'list' | 'board';
type CalendarViewMode = 'day' | 'week' | 'agenda';

interface LocalCalendarBlock {
  readonly id: string;
  readonly title: string;
  readonly hour: number;
}

interface StaggerStyle extends CSSProperties {
  '--stagger-index'?: number;
}

const CALENDAR_HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19] as const;

function formatHourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

function getWeekDays(locale: 'es' | 'en'): readonly {
  readonly key: string;
  readonly label: string;
  readonly dayNumber: number;
  readonly isToday: boolean;
}[] {
  const now = new Date();
  const dayOfWeek = now.getDay();
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday);
  const formatter = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
    weekday: 'short',
  });

  return Array.from({ length: 7 }, (_, idx) => {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + idx);
    const rawName = formatter.format(d).replace(/\.$/, '');
    const label = rawName.charAt(0).toUpperCase() + rawName.slice(1);
    const isToday =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    return {
      key: `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`,
      label,
      dayNumber: d.getDate(),
      isToday,
    };
  });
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
  const { user } = useAuth();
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

  const [viewMode, setViewMode] = useState<TasksViewMode>('list');
  const [boardGroupMode, setBoardGroupMode] = useState<BoardGroupMode>('status');
  const [activeDock, setActiveDock] = useState<TaskDockMode>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [groupBy, setGroupBy] = useState<TasksGroupBy>('none');
  const [sortBy, setSortBy] = useState<TasksSortBy>('recent');
  const [filterStatus, setFilterStatus] = useState<TasksFilterValue>('all');
  const [showCompleted, setShowCompleted] = useState(true);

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

    return (
      <article
        key={task.id}
        draggable
        style={staggerStyle}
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
          </div>
        ) : null}

        {showSubtaskTree && task.subtasks.length > 0 ? (
          <ul className="cedar-task-subtasks">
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
      </article>
    );
  };

  return (
    <section
      className="cedar-tasks-layout"
      data-dock-open={activeDock !== null ? 'true' : undefined}
      aria-label={t('nav.tasks')}
      data-testid="tasks-route"
    >
      <div className="cedar-tasks-layout__main">
        <header className="cedar-tasks-topbar">
          <div className="cedar-route-view__heading-group">
            <h1 className="cedar-tasks-topbar__title">{t('nav.tasks')}</h1>
            {filteredTasks.length > 0 ? (
              <span className="cedar-route-view__subtitle cedar-tabular">
                {filteredTasks.length}
              </span>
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
              aria-label={viewMode === 'list' ? copy.switchToBoard : copy.switchToList}
              aria-pressed={viewMode === 'board'}
              data-active={viewMode === 'board' ? 'true' : undefined}
              className="cedar-tasks-panel__icon-action cedar-pressable"
              onClick={() => setViewMode((curr) => (curr === 'list' ? 'board' : 'list'))}
            >
              {viewMode === 'list' ? (
                <Columns3 size={16} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <List size={16} strokeWidth={1.5} aria-hidden="true" />
              )}
            </button>

            <button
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

        <div className="cedar-tasks-layout__content cedar-scroll-contain">
          {viewMode === 'board' ? (
            <div
              className={cn(
                'cedar-kanban-grid',
                kanbanColumns.length >= 4 && 'cedar-kanban-grid--four',
              )}
              data-testid="tasks-kanban-board"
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
                        <span
                          className="cedar-kanban-col__dot"
                          data-status={col.dotStatus ?? 'pending'}
                          aria-hidden="true"
                        />
                        <h2 className="cedar-kanban-col__title">{col.label}</h2>
                      </div>
                      <span className="cedar-kanban-col__count cedar-tabular">
                        {col.tasks.length}
                      </span>
                    </header>

                    <div className="cedar-kanban-col__cards">
                      {col.tasks.map((task, idx) => renderCleanTaskRow(task, idx, false))}
                      <div className="cedar-kanban-dropzone">{copy.dropzone}</div>
                    </div>
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="cedar-tasks-list-clean" data-testid="tasks-list-view">
              {tasks.length === 0 ? (
                <div className="cedar-quiet-empty cedar-quiet-empty--page cedar-flow-in">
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
              ) : filteredTasks.length === 0 ? (
                <div className="cedar-quiet-empty cedar-quiet-empty--page cedar-flow-in">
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
                        {group.items.map((task, idx) => renderCleanTaskRow(task, idx, true))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ── Smooth inline right-hand docked panel (zero dark backdrop!) ── */}
      <div
        className="cedar-tasks-layout__dock"
        data-open={activeDock !== null ? 'true' : undefined}
        aria-hidden={activeDock === null ? 'true' : undefined}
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
        />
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
    </section>
  );
}

function CalendarRouteView(): ReactNode {
  const { t, locale } = useI18n();
  const [viewMode, setViewMode] = useState<CalendarViewMode>('week');
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [blockTitle, setBlockTitle] = useState('');
  const [blockHour, setBlockHour] = useState<number>(10);
  const [blocks, setBlocks] = useState<LocalCalendarBlock[]>([]);

  const weekDays = useMemo(() => getWeekDays(locale), [locale]);
  const todayEntry = useMemo(() => weekDays.find((day) => day.isToday) ?? weekDays[0], [weekDays]);
  const currentMonthLabel = useMemo(() => {
    const raw = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
      month: 'long',
      year: 'numeric',
    }).format(new Date());
    const cleaned = raw.replace(/\s+de\s+/i, ' ');
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }, [locale]);

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            viewSwitchLabel: 'Calendar view',
            day: 'Day',
            week: 'Week',
            agenda: 'Agenda',
            newBlock: 'New time block',
            titlePlaceholder: 'Time block title',
            addBlock: 'Add block',
          }
        : {
            viewSwitchLabel: 'Vista de calendario',
            day: 'Día',
            week: 'Semana',
            agenda: 'Agenda',
            newBlock: 'Nuevo bloque',
            titlePlaceholder: 'Título del bloque de tiempo',
            addBlock: 'Añadir bloque',
          },
    [locale],
  );

  const viewOptions = useMemo<readonly SegmentedTabOption<CalendarViewMode>[]>(
    () => [
      { value: 'day', label: copy.day },
      { value: 'week', label: copy.week },
      { value: 'agenda', label: copy.agenda },
    ],
    [copy.agenda, copy.day, copy.week],
  );

  const handleAddBlock = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clean = blockTitle.trim();
    if (!clean) {
      return;
    }
    setBlocks((prev) => [...prev, { id: `block-${Date.now()}`, title: clean, hour: blockHour }]);
    setBlockTitle('');
    setCreatorOpen(false);
  };

  const visibleDays = viewMode === 'day' && todayEntry ? [todayEntry] : weekDays;

  return (
    <section
      className="cedar-route-view"
      aria-label={t('nav.calendar')}
      data-testid="calendar-route"
    >
      <header className="cedar-route-view__header">
        <div className="cedar-route-view__heading-group">
          <h1 className="cedar-tasks-topbar__title">{t('nav.calendar')}</h1>
          <span className="cedar-route-view__subtitle cedar-tabular">{currentMonthLabel}</span>
        </div>

        <div className="cedar-route-view__controls">
          <SegmentedTabs
            aria-label={copy.viewSwitchLabel}
            size="sm"
            options={viewOptions}
            value={viewMode}
            onValueChange={setViewMode}
            layoutId="cedar-calendar-route-view"
          />

          <button
            type="button"
            aria-label={copy.newBlock}
            aria-expanded={creatorOpen}
            className="cedar-tasks-panel__add-btn cedar-pressable"
            onClick={() => setCreatorOpen((open) => !open)}
          >
            <Plus size={16} strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>
      </header>

      {creatorOpen ? (
        <form className="cedar-task-creator cedar-flow-in" onSubmit={handleAddBlock}>
          <Input
            size="sm"
            variant="floating"
            autoFocus
            autoComplete="off"
            aria-label={copy.titlePlaceholder}
            placeholder={copy.titlePlaceholder}
            value={blockTitle}
            onChange={(event) => setBlockTitle(event.currentTarget.value)}
          />
          <div className="cedar-task-creator__chips">
            {[9, 10, 12, 15, 17].map((hour) => (
              <Chip
                key={hour}
                size="sm"
                tone="subtle"
                mono
                active={blockHour === hour}
                icon={<Clock size={12} strokeWidth={1.5} />}
                onClick={() => setBlockHour(hour)}
              >
                {formatHourLabel(hour)}
              </Chip>
            ))}
          </div>
          <div className="cedar-task-creator__footer">
            <Button variant="ghost" size="sm" onClick={() => setCreatorOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={!blockTitle.trim()}>
              {copy.addBlock}
            </Button>
          </div>
        </form>
      ) : null}

      <div className="cedar-calendar-surface cedar-flow-in" data-testid="calendar-surface">
        {viewMode === 'agenda' ? (
          <div className="cedar-calendar-agenda">
            {blocks.length > 0 ? (
              blocks.map((block) => (
                <div key={block.id} className="cedar-task-row">
                  <div className="cedar-task-row__main">
                    <span>{block.title}</span>
                    <Badge size="sm" tone="accent" mono>
                      {formatHourLabel(block.hour)}
                    </Badge>
                  </div>
                </div>
              ))
            ) : (
              <div className="cedar-quiet-empty">
                <Calendar size={18} strokeWidth={1.5} aria-hidden="true" />
                <p className="cedar-quiet-empty__title">{t('calendar.emptyTitle')}</p>
                <p className="cedar-quiet-empty__body">{t('calendar.emptyBody')}</p>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="cedar-calendar-days" data-view={viewMode}>
              <span aria-hidden="true" />
              {visibleDays.map((day) => (
                <div key={day.key} className="cedar-calendar-day-cell">
                  <span className="cedar-calendar-day-name">{day.label}</span>
                  <span
                    className="cedar-calendar-day-num cedar-tabular"
                    data-today={day.isToday ? 'true' : undefined}
                  >
                    {day.dayNumber}
                  </span>
                </div>
              ))}
            </div>

            <div className="cedar-calendar-grid">
              {CALENDAR_HOURS.map((hour) => {
                const hourBlocks = blocks.filter((b) => b.hour === hour);
                return (
                  <div key={hour} className="cedar-calendar-hour-row">
                    <span className="cedar-calendar-hour-label cedar-tabular">
                      {formatHourLabel(hour)}
                    </span>
                    <div className="cedar-calendar-hour-slot">
                      {hour === 11 ? (
                        <div className="cedar-calendar-now-line" aria-hidden="true" />
                      ) : null}
                      {hourBlocks.map((block) => (
                        <span key={block.id} className="cedar-calendar-event-pill">
                          <Clock size={12} strokeWidth={1.5} aria-hidden="true" />
                          <span>{block.title}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

            {blocks.length === 0 ? (
              <div className="cedar-quiet-empty">
                <p className="cedar-quiet-empty__title">{t('calendar.emptyTitle')}</p>
                <p className="cedar-quiet-empty__body">{t('calendar.emptyBody')}</p>
              </div>
            ) : null}
          </>
        )}
      </div>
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
    return <CalendarRouteView />;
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
