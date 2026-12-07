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
  ArchiveRestore,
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
  RotateCcw,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import '../features/notes/NotesWorkspace.css';
import { DatePickerPopover, TimePickerPopover } from '../features/notes/DateTimePickers';
import { TaskDetailModal } from '../features/notes/TaskDetailModal';
import {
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

type TasksViewMode = 'board' | 'list';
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
type TasksRouteDrawer = null | 'create' | 'filters' | 'archived';

interface KanbanColumnSpec {
  readonly key: string;
  readonly label: string;
  readonly dotStatus?: WorkspaceTaskStatus;
  readonly tasks: readonly WorkspaceTaskItem[];
}

function TasksRouteView(): ReactNode {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const userId = user?.id ?? 'local';
  const createTitleRef = useRef<HTMLInputElement | null>(null);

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

  const [viewMode, setViewMode] = useState<TasksViewMode>('board');
  const [boardGroupMode, setBoardGroupMode] = useState<BoardGroupMode>('status');
  const [activeDrawer, setActiveDrawer] = useState<TasksRouteDrawer>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(true);
  const [sortBy, setSortBy] = useState<'recent' | 'priority' | 'title'>('recent');

  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newTag, setNewTag] = useState('');
  const [newStatus, setNewStatus] = useState<WorkspaceTaskStatus>('pending');
  const [newPriority, setNewPriority] = useState<WorkspaceTaskPriority | null>(null);
  const [newDue, setNewDue] = useState('');
  const [newTime, setNewTime] = useState('');

  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);

  const selectedTask = useMemo(
    () => (selectedTaskId ? (tasks.find((item) => item.id === selectedTaskId) ?? null) : null),
    [selectedTaskId, tasks],
  );

  useEffect(() => {
    if (activeDrawer === 'create') {
      createTitleRef.current?.focus();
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

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            viewSwitchLabel: 'Tasks layout',
            groupMenuLabel: 'Group columns by',
            groupByStatus: 'Status',
            groupByPriority: 'Priority',
            groupByTag: 'Tag',
            list: 'List',
            board: 'Board',
            filters: 'Filters',
            archived: 'Archived',
            archivedEmpty: 'No archived tasks',
            restore: 'Restore',
            newTask: 'New task',
            createHeading: 'Create task',
            createFirstTask: 'Create first task',
            titlePlaceholder: 'Task title',
            descPlaceholder: 'Description',
            tagPlaceholder: 'Project or tag',
            statusLabel: 'Status',
            priorityLabel: 'Priority',
            noPriority: 'No priority',
            priorityHigh: 'High',
            priorityMedium: 'Medium',
            priorityLow: 'Low',
            dueLabel: 'Schedule',
            addAction: 'Add task',
            deleteTask: 'Delete task',
            dropzone: 'Drop a task here',
            noTagColumn: 'No tag',
            sortLabel: 'Sort by',
            sortRecent: 'Recent',
            sortPriority: 'Priority',
            sortTitle: 'Title',
            completedLabel: 'Completed tasks',
            show: 'Show',
            hide: 'Hide',
            reset: 'Reset',
            columns: [
              { status: 'pending' as const, label: 'Pending' },
              { status: 'in_progress' as const, label: 'In progress' },
              { status: 'done' as const, label: 'Done' },
            ],
            cycleStatus: 'Change status',
          }
        : {
            viewSwitchLabel: 'Vista de tareas',
            groupMenuLabel: 'Agrupar columnas por',
            groupByStatus: 'Estado',
            groupByPriority: 'Prioridad',
            groupByTag: 'Etiqueta',
            list: 'Lista',
            board: 'Tablero',
            filters: 'Filtros',
            archived: 'Archivadas',
            archivedEmpty: 'No hay tareas archivadas',
            restore: 'Restaurar',
            newTask: 'Nueva tarea',
            createHeading: 'Crear tarea',
            createFirstTask: 'Crear primera tarea',
            titlePlaceholder: 'Título de la tarea',
            descPlaceholder: 'Descripción',
            tagPlaceholder: 'Proyecto o etiqueta',
            statusLabel: 'Estado',
            priorityLabel: 'Prioridad',
            noPriority: 'Sin prioridad',
            priorityHigh: 'Alta',
            priorityMedium: 'Media',
            priorityLow: 'Baja',
            dueLabel: 'Fecha y hora',
            addAction: 'Añadir tarea',
            deleteTask: 'Eliminar tarea',
            dropzone: 'Suelta una tarea aquí',
            noTagColumn: 'Sin etiqueta',
            sortLabel: 'Ordenar por',
            sortRecent: 'Recientes',
            sortPriority: 'Prioridad',
            sortTitle: 'Título',
            completedLabel: 'Tareas hechas',
            show: 'Mostrar',
            hide: 'Ocultar',
            reset: 'Restablecer',
            columns: [
              { status: 'pending' as const, label: 'Pendiente' },
              { status: 'in_progress' as const, label: 'En proceso' },
              { status: 'done' as const, label: 'Hecha' },
            ],
            cycleStatus: 'Cambiar estado',
          },
    [locale],
  );

  const viewOptions = useMemo<readonly SegmentedTabOption<TasksViewMode>[]>(
    () => [
      {
        value: 'list',
        label: copy.list,
        icon: <List size={15} strokeWidth={1.5} />,
      },
      {
        value: 'board',
        label: copy.board,
        icon: <Columns3 size={15} strokeWidth={1.5} />,
      },
    ],
    [copy.board, copy.list],
  );

  const filteredTasks = useMemo(() => {
    const base = showCompleted ? tasks : tasks.filter((item) => item.status !== 'done');
    const sorted = [...base];
    sorted.sort((a, b) => {
      if (sortBy === 'priority') {
        const diff = priorityRank(a.priority) - priorityRank(b.priority);
        if (diff !== 0) {
          return diff;
        }
      } else if (sortBy === 'title') {
        return a.title.localeCompare(b.title, locale);
      }
      return b.createdAt.localeCompare(a.createdAt);
    });
    return sorted;
  }, [locale, showCompleted, sortBy, tasks]);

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

  const handleCreateTask = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanTitle = newTitle.trim();
    if (!cleanTitle) {
      return;
    }
    addTask({
      title: cleanTitle,
      description: newDesc.trim() || null,
      tag: newTag.trim() || null,
      status: newStatus,
      priority: newPriority,
      dueLabel: newDue || null,
      dueTime: newTime || null,
    });
    setNewTitle('');
    setNewDesc('');
    setNewTag('');
    setNewStatus('pending');
    setNewPriority(null);
    setNewDue('');
    setNewTime('');
    setActiveDrawer(null);
  };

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

  const hasCustomFilters = !showCompleted || sortBy !== 'recent';

  const groupModeLabel =
    boardGroupMode === 'priority'
      ? copy.groupByPriority
      : boardGroupMode === 'tag'
        ? copy.groupByTag
        : copy.groupByStatus;

  const renderTaskCard = (task: WorkspaceTaskItem, index: number, showSubtaskTree = false) => {
    const isDone = task.status === 'done';
    const statusMeta = getTaskStatusPresentation(task.status, locale);
    const priorityMeta = task.priority ? getPriorityPresentation(task.priority, locale) : null;
    const staggerStyle: StaggerStyle = { '--stagger-index': Math.min(index, 8) };

    return (
      <article
        key={task.id}
        draggable
        style={staggerStyle}
        className={cn(
          'cedar-task-card cedar-task-card--interactive cedar-flow-in',
          isDone && 'cedar-task-card--done',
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
            onClick={() => cycleTaskStatus(task)}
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
        </div>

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
      className="cedar-route-view cedar-route-view--tasks"
      aria-label={t('nav.tasks')}
      data-testid="tasks-route"
    >
      <header className="cedar-route-view__header">
        <div className="cedar-route-view__heading-group">
          <h1 className="cedar-route-view__title">{t('nav.tasks')}</h1>
          <span className="cedar-route-view__subtitle cedar-tabular">{filteredTasks.length}</span>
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

          <SegmentedTabs
            aria-label={copy.viewSwitchLabel}
            size="sm"
            options={viewOptions}
            value={viewMode}
            onValueChange={setViewMode}
            layoutId="cedar-tasks-route-view"
          />

          <button
            type="button"
            aria-label={copy.filters}
            aria-expanded={activeDrawer === 'filters'}
            title={copy.filters}
            data-active={activeDrawer === 'filters' || hasCustomFilters ? 'true' : undefined}
            className="cedar-tasks-panel__icon-action cedar-pressable"
            onClick={() => setActiveDrawer((curr) => (curr === 'filters' ? null : 'filters'))}
          >
            <ListFilter size={17} strokeWidth={1.6} aria-hidden="true" />
            {hasCustomFilters ? (
              <span className="cedar-tasks-panel__filter-dot" aria-hidden="true" />
            ) : null}
          </button>

          <button
            type="button"
            aria-label={copy.archived}
            aria-expanded={activeDrawer === 'archived'}
            title={copy.archived}
            data-active={activeDrawer === 'archived' ? 'true' : undefined}
            className="cedar-tasks-panel__icon-action cedar-pressable"
            onClick={() => setActiveDrawer((curr) => (curr === 'archived' ? null : 'archived'))}
          >
            <Archive size={16} strokeWidth={1.55} aria-hidden="true" />
          </button>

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

      {tasks.length === 0 ? (
        <div className="cedar-route-view__empty-banner cedar-flow-in">
          <div className="cedar-route-view__empty-copy">
            <p className="cedar-route-view__empty-title">{t('tasks.emptyTitle')}</p>
            <p className="cedar-route-view__empty-body">{t('tasks.emptyBody')}</p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<Plus size={16} strokeWidth={1.5} aria-hidden="true" />}
            onClick={() => setActiveDrawer('create')}
          >
            {copy.createFirstTask}
          </Button>
        </div>
      ) : null}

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
                  <span className="cedar-kanban-col__count cedar-tabular">{col.tasks.length}</span>
                </header>

                <div className="cedar-kanban-col__cards">
                  {col.tasks.map((task, idx) => renderTaskCard(task, idx, false))}
                  <div className="cedar-kanban-dropzone">{copy.dropzone}</div>
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="cedar-tasks-list-surface cedar-flow-in" data-testid="tasks-list-view">
          {filteredTasks.length === 0 ? (
            <div className="cedar-kanban-dropzone">{copy.dropzone}</div>
          ) : (
            filteredTasks.map((task, idx) => renderTaskCard(task, idx, true))
          )}
        </div>
      )}

      {/* ── Right-side Slide-Over Drawers ("Crear tarea", "Filtros", "Archivadas") ── */}
      {activeDrawer !== null ? (
        <div className="cedar-drawer-layer cedar-drawer-layer--fixed">
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('common.close')}
            className="cedar-drawer-scrim"
            onClick={() => setActiveDrawer(null)}
          />

          {activeDrawer === 'create' ? (
            <dialog open aria-label={copy.createHeading} className="cedar-side-drawer">
              <header className="cedar-side-drawer__header">
                <h2 className="cedar-side-drawer__title">{copy.createHeading}</h2>
                <button
                  type="button"
                  aria-label={t('common.close')}
                  className="cedar-side-drawer__close cedar-pressable"
                  onClick={() => setActiveDrawer(null)}
                >
                  <X size={16} strokeWidth={1.6} aria-hidden="true" />
                </button>
              </header>

              <form className="cedar-side-drawer__form" onSubmit={handleCreateTask}>
                <div className="cedar-side-drawer__body cedar-scroll-contain">
                  <div className="cedar-drawer-fields">
                    <input
                      ref={createTitleRef}
                      type="text"
                      autoComplete="off"
                      aria-label={copy.titlePlaceholder}
                      placeholder={copy.titlePlaceholder}
                      value={newTitle}
                      onChange={(event) => setNewTitle(event.currentTarget.value)}
                      className="cedar-drawer-title-input"
                    />
                    <textarea
                      rows={2}
                      autoComplete="off"
                      aria-label={copy.descPlaceholder}
                      placeholder={copy.descPlaceholder}
                      value={newDesc}
                      onChange={(event) => setNewDesc(event.currentTarget.value)}
                      className="cedar-drawer-desc-input"
                    />
                  </div>

                  <div className="cedar-drawer-section">
                    <span className="cedar-drawer-section__label">{copy.statusLabel}</span>
                    <div className="cedar-drawer-pill-row">
                      {copy.columns.map((col) => (
                        <button
                          key={col.status}
                          type="button"
                          aria-pressed={newStatus === col.status}
                          data-selected={newStatus === col.status ? 'true' : undefined}
                          className="cedar-drawer-pill cedar-pressable"
                          onClick={() => setNewStatus(col.status)}
                        >
                          {col.label}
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
                        value={newTag}
                        onChange={(event) => setNewTag(event.currentTarget.value)}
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
                      ).map(([val, label]) => (
                        <button
                          key={val ?? 'none'}
                          type="button"
                          aria-pressed={newPriority === val}
                          data-selected={newPriority === val ? 'true' : undefined}
                          className="cedar-drawer-pill cedar-pressable"
                          onClick={() => setNewPriority(val)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="cedar-drawer-section">
                    <span className="cedar-drawer-section__label">{copy.dueLabel}</span>
                    <div className="cedar-drawer-pill-row">
                      <DatePickerPopover
                        value={newDue}
                        onChange={setNewDue}
                        locale={locale}
                        align="end"
                      />
                      <TimePickerPopover
                        value={newTime}
                        onChange={setNewTime}
                        locale={locale}
                        align="end"
                      />
                    </div>
                  </div>
                </div>

                <footer className="cedar-side-drawer__footer">
                  <Button variant="ghost" size="sm" onClick={() => setActiveDrawer(null)}>
                    {t('common.cancel')}
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    pill
                    disabled={!newTitle.trim()}
                  >
                    {copy.addAction}
                  </Button>
                </footer>
              </form>
            </dialog>
          ) : activeDrawer === 'archived' ? (
            <dialog
              open
              aria-label={copy.archived}
              data-testid="tasks-route-archived-drawer"
              className="cedar-side-drawer"
            >
              <header className="cedar-side-drawer__header">
                <h2 className="cedar-side-drawer__title">{copy.archived}</h2>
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
                            <span>{copy.restore}</span>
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
              aria-label={copy.filters}
              data-testid="tasks-route-filters-drawer"
              className="cedar-side-drawer"
            >
              <header className="cedar-side-drawer__header">
                <div className="cedar-side-drawer__title-group">
                  <h2 className="cedar-side-drawer__title">{copy.filters}</h2>
                  {hasCustomFilters ? (
                    <button
                      type="button"
                      className="cedar-side-drawer__reset cedar-pressable"
                      onClick={() => {
                        setShowCompleted(true);
                        setSortBy('recent');
                      }}
                    >
                      <RotateCcw size={12} strokeWidth={1.6} aria-hidden="true" />
                      <span>{copy.reset}</span>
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
                  <span className="cedar-drawer-section__label">{copy.sortLabel}</span>
                  <div className="cedar-drawer-pill-grid">
                    {(
                      [
                        ['recent', copy.sortRecent],
                        ['priority', copy.sortPriority],
                        ['title', copy.sortTitle],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        aria-pressed={sortBy === val}
                        data-selected={sortBy === val ? 'true' : undefined}
                        className="cedar-drawer-pill cedar-pressable"
                        onClick={() => setSortBy(val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="cedar-drawer-section">
                  <span className="cedar-drawer-section__label">{copy.completedLabel}</span>
                  <div className="cedar-drawer-pill-grid">
                    <button
                      type="button"
                      aria-pressed={showCompleted}
                      data-selected={showCompleted ? 'true' : undefined}
                      className="cedar-drawer-pill cedar-pressable"
                      onClick={() => setShowCompleted(true)}
                    >
                      {copy.show}
                    </button>
                    <button
                      type="button"
                      aria-pressed={!showCompleted}
                      data-selected={!showCompleted ? 'true' : undefined}
                      className="cedar-drawer-pill cedar-pressable"
                      onClick={() => setShowCompleted(false)}
                    >
                      {copy.hide}
                    </button>
                  </div>
                </div>
              </div>
            </dialog>
          )}
        </div>
      ) : null}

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
    return raw.charAt(0).toUpperCase() + raw.slice(1);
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
          <h1 className="cedar-route-view__title">{t('nav.calendar')}</h1>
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
            title={copy.newBlock}
            className="cedar-tasks-panel__add-btn cedar-pressable"
            onClick={() => setCreatorOpen((open) => !open)}
          >
            <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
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
                <div key={block.id} className="cedar-task-card">
                  <div className="cedar-task-card__main">
                    <span>{block.title}</span>
                    <Badge size="sm" tone="accent" mono>
                      {formatHourLabel(block.hour)}
                    </Badge>
                  </div>
                </div>
              ))
            ) : (
              <div className="cedar-calendar-empty-card">
                <span className="cedar-tasks-panel__empty-icon" aria-hidden="true">
                  <Calendar size={18} strokeWidth={1.5} />
                </span>
                <p className="cedar-route-view__empty-title">{t('calendar.emptyTitle')}</p>
                <p className="cedar-route-view__empty-body">{t('calendar.emptyBody')}</p>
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
              <div className="cedar-calendar-empty-card">
                <p className="cedar-route-view__empty-title">{t('calendar.emptyTitle')}</p>
                <p className="cedar-route-view__empty-body">{t('calendar.emptyBody')}</p>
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
        <h1 className="cedar-route-view__title">{t('nav.notes')}</h1>
      </header>
      <div className="cedar-route-view__empty-banner">
        <div className="cedar-route-view__empty-copy">
          <p className="cedar-route-view__empty-title">{t('notes.emptyTitle')}</p>
          <p className="cedar-route-view__empty-body">{t('notes.emptyBody')}</p>
        </div>
      </div>
    </section>
  );
}
