import {
  Badge,
  Button,
  Checkbox,
  Chip,
  IconButton,
  Input,
  type SegmentedTabOption,
  SegmentedTabs,
  cn,
} from '@cedar/ui';
import { Calendar, Clock, Columns3, List, Plus, Trash2 } from 'lucide-react';
import {
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  useMemo,
  useState,
} from 'react';
import '../features/notes/NotesWorkspace.css';
import {
  type WorkspaceTaskItem,
  type WorkspaceTaskStatus,
  getTaskStatusPresentation,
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

function TasksRouteView(): ReactNode {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const userId = user?.id ?? 'local';

  const { tasks, addTask, toggleTaskDone, updateTaskStatus, deleteTask } =
    useWorkspaceTasks(userId);

  const [viewMode, setViewMode] = useState<TasksViewMode>('board');
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTag, setNewTag] = useState('');
  const [newStatus, setNewStatus] = useState<WorkspaceTaskStatus>('pending');
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<WorkspaceTaskStatus | null>(null);

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            viewSwitchLabel: 'Tasks layout',
            list: 'List',
            board: 'Board',
            newTask: 'New task',
            createFirstTask: 'Create first task',
            titlePlaceholder: 'Task title',
            tagPlaceholder: 'Tag (optional)',
            addAction: 'Add task',
            deleteTask: 'Delete task',
            dropzone: 'Drop a task here',
            columns: [
              { status: 'pending' as const, label: 'Pending' },
              { status: 'in_progress' as const, label: 'In progress' },
              { status: 'done' as const, label: 'Done' },
            ],
            cycleStatus: 'Change status',
          }
        : {
            viewSwitchLabel: 'Vista de tareas',
            list: 'Lista',
            board: 'Tablero',
            newTask: 'Nueva tarea',
            createFirstTask: 'Crear primera tarea',
            titlePlaceholder: 'Título de la tarea',
            tagPlaceholder: 'Etiqueta (opcional)',
            addAction: 'Añadir tarea',
            deleteTask: 'Eliminar tarea',
            dropzone: 'Suelta una tarea aquí',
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

  const groupedByStatus = useMemo(() => {
    const groups: Record<WorkspaceTaskStatus, WorkspaceTaskItem[]> = {
      pending: [],
      in_progress: [],
      done: [],
    };
    for (const task of tasks) {
      groups[task.status].push(task);
    }
    return groups;
  }, [tasks]);

  const handleCreateTask = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanTitle = newTitle.trim();
    if (!cleanTitle) {
      return;
    }
    addTask({
      title: cleanTitle,
      tag: newTag.trim() || null,
      status: newStatus,
    });
    setNewTitle('');
    setNewTag('');
    setNewStatus('pending');
    setCreatorOpen(false);
  };

  const handleDropOnColumn = (event: DragEvent<HTMLElement>, status: WorkspaceTaskStatus) => {
    event.preventDefault();
    const droppedId = event.dataTransfer.getData('text/plain') || draggedTaskId;
    if (droppedId) {
      updateTaskStatus(droppedId, status);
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

  const renderTaskCard = (task: WorkspaceTaskItem, index: number) => {
    const isDone = task.status === 'done';
    const statusMeta = getTaskStatusPresentation(task.status, locale);
    const staggerStyle: StaggerStyle = { '--stagger-index': Math.min(index, 8) };

    return (
      <article
        key={task.id}
        draggable
        style={staggerStyle}
        className={cn('cedar-task-card cedar-flow-in', isDone && 'cedar-task-card--done')}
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
          <Checkbox
            checked={isDone}
            strikethroughOnChecked
            onCheckedChange={() => toggleTaskDone(task.id)}
            label={task.title}
            className="cedar-task-card__checkbox"
          />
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
        </div>
      </article>
    );
  };

  return (
    <section className="cedar-route-view" aria-label={t('nav.tasks')} data-testid="tasks-route">
      <header className="cedar-route-view__header">
        <div className="cedar-route-view__heading-group">
          <h1 className="cedar-route-view__title">{t('nav.tasks')}</h1>
          <span className="cedar-route-view__subtitle cedar-tabular">{tasks.length}</span>
        </div>

        <div className="cedar-route-view__controls">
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
            aria-label={copy.newTask}
            aria-expanded={creatorOpen}
            title={copy.newTask}
            className="cedar-tasks-panel__add-btn cedar-pressable"
            onClick={() => setCreatorOpen((open) => !open)}
          >
            <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </header>

      {creatorOpen ? (
        <form className="cedar-task-creator cedar-flow-in" onSubmit={handleCreateTask}>
          <Input
            size="sm"
            variant="floating"
            autoFocus
            autoComplete="off"
            aria-label={copy.titlePlaceholder}
            placeholder={copy.titlePlaceholder}
            value={newTitle}
            onChange={(event) => setNewTitle(event.currentTarget.value)}
          />
          <div className="cedar-task-creator__row">
            <Input
              size="sm"
              autoComplete="off"
              aria-label={copy.tagPlaceholder}
              placeholder={copy.tagPlaceholder}
              value={newTag}
              onChange={(event) => setNewTag(event.currentTarget.value)}
              className="cedar-task-creator__tag-input"
            />
          </div>
          <div className="cedar-task-creator__chips">
            {copy.columns.map((col) => (
              <Chip
                key={col.status}
                size="sm"
                tone={col.status === 'in_progress' ? 'accent' : 'subtle'}
                active={newStatus === col.status}
                onClick={() => setNewStatus(col.status)}
              >
                {col.label}
              </Chip>
            ))}
          </div>
          <div className="cedar-task-creator__footer">
            <Button variant="ghost" size="sm" onClick={() => setCreatorOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={!newTitle.trim()}>
              {copy.addAction}
            </Button>
          </div>
        </form>
      ) : null}

      {tasks.length === 0 ? (
        <div className="cedar-route-view__empty-banner cedar-flow-in">
          <div className="cedar-route-view__empty-copy">
            <p className="cedar-route-view__empty-title">{t('tasks.emptyTitle')}</p>
            <p className="cedar-route-view__empty-body">{t('tasks.emptyBody')}</p>
          </div>
          {!creatorOpen ? (
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Plus size={16} strokeWidth={1.5} aria-hidden="true" />}
              onClick={() => setCreatorOpen(true)}
            >
              {copy.createFirstTask}
            </Button>
          ) : null}
        </div>
      ) : null}

      {viewMode === 'board' ? (
        <div className="cedar-kanban-grid" data-testid="tasks-kanban-board">
          {copy.columns.map((col, colIdx) => {
            const colTasks = groupedByStatus[col.status];
            const colStyle: StaggerStyle = { '--stagger-index': colIdx };

            return (
              <section
                key={col.status}
                aria-label={col.label}
                style={colStyle}
                data-drag-over={dragOverCol === col.status ? 'true' : undefined}
                className="cedar-kanban-col cedar-flow-in"
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  if (dragOverCol !== col.status) {
                    setDragOverCol(col.status);
                  }
                }}
                onDragLeave={() => {
                  if (dragOverCol === col.status) {
                    setDragOverCol(null);
                  }
                }}
                onDrop={(event) => handleDropOnColumn(event, col.status)}
              >
                <header className="cedar-kanban-col__header">
                  <div className="cedar-kanban-col__title-wrap">
                    <span
                      className="cedar-kanban-col__dot"
                      data-status={col.status}
                      aria-hidden="true"
                    />
                    <h2 className="cedar-kanban-col__title">{col.label}</h2>
                  </div>
                  <span className="cedar-kanban-col__count cedar-tabular">{colTasks.length}</span>
                </header>

                <div className="cedar-kanban-col__cards">
                  {colTasks.map((task, idx) => renderTaskCard(task, idx))}
                  <div className="cedar-kanban-dropzone">{copy.dropzone}</div>
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="cedar-tasks-list-surface cedar-flow-in" data-testid="tasks-list-view">
          {tasks.length === 0 ? (
            <div className="cedar-kanban-dropzone">{copy.dropzone}</div>
          ) : (
            tasks.map((task, idx) => renderTaskCard(task, idx))
          )}
        </div>
      )}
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
