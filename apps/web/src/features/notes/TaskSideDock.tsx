import {
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  cn,
} from '@cedar/ui';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  Flag,
  ListFilter,
  ListPlus,
  Plus,
  RotateCcw,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { DatePickerPopover, TimePickerPopover } from './DateTimePickers';
import {
  type CreateWorkspaceTaskInput,
  type TasksFilterValue,
  type TasksGroupBy,
  type TasksSortBy,
  type WorkspaceTaskItem,
  type WorkspaceTaskPriority,
  type WorkspaceTaskStatus,
  generateTaskId,
  getPriorityPresentation,
  getTaskStatusPresentation,
} from './useWorkspaceTasks';

export type TaskDockMode = null | 'create' | 'filters' | 'archived';

export interface TaskSideDockProps {
  readonly mode: TaskDockMode;
  readonly locale: 'es' | 'en';
  readonly onClose: () => void;
  // Create panel
  readonly onCreateTask: (input: CreateWorkspaceTaskInput) => void;
  readonly activeNoteId?: string | null;
  readonly activeNoteQuote?: string | null;
  // Filters panel
  readonly groupBy: TasksGroupBy;
  readonly onGroupByChange: (next: TasksGroupBy) => void;
  readonly sortBy: TasksSortBy;
  readonly onSortByChange: (next: TasksSortBy) => void;
  readonly filterStatus: TasksFilterValue;
  readonly onFilterStatusChange: (next: TasksFilterValue) => void;
  readonly showCompleted: boolean;
  readonly onShowCompletedChange: (next: boolean) => void;
  readonly hasCustomFilters: boolean;
  readonly onResetFilters: () => void;
  readonly counts: {
    readonly all: number;
    readonly pending: number;
    readonly inProgress: number;
    readonly done: number;
  };
  // Archived panel
  readonly archivedTasks: readonly WorkspaceTaskItem[];
  readonly onRestoreTask: (taskId: string) => void;
  readonly onDeleteTask: (taskId: string) => void;
  readonly className?: string;
}

export function TaskSideDock({
  mode,
  locale,
  onClose,
  onCreateTask,
  activeNoteId = null,
  activeNoteQuote = null,
  groupBy,
  onGroupByChange,
  sortBy,
  onSortByChange,
  filterStatus,
  onFilterStatusChange,
  showCompleted,
  onShowCompletedChange,
  hasCustomFilters,
  onResetFilters,
  counts,
  archivedTasks,
  onRestoreTask,
  onDeleteTask,
  className,
}: TaskSideDockProps): ReactNode {
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const subtaskInputRef = useRef<HTMLInputElement | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<WorkspaceTaskStatus>('pending');
  const [tag, setTag] = useState('');
  const [priority, setPriority] = useState<WorkspaceTaskPriority | null>(null);
  const [dueLabel, setDueLabel] = useState('');
  const [dueTime, setDueTime] = useState('');
  const [subtasksOpen, setSubtasksOpen] = useState(false);
  const [subtaskDraft, setSubtaskDraft] = useState('');
  const [pendingSubtasks, setPendingSubtasks] = useState<
    Array<{ readonly id: string; readonly title: string }>
  >([]);
  const [linkToNote, setLinkToNote] = useState(true);

  const copy =
    locale === 'en'
      ? {
          close: 'Close',
          createHeading: 'Create task',
          titlePlaceholder: 'Title',
          descPlaceholder: 'Description',
          tagPlaceholder: 'No tag',
          tagAria: 'Project or tag',
          statusAria: 'Status',
          priorityDefault: 'Priority',
          noPriority: 'No priority',
          priorityHigh: 'High',
          priorityMedium: 'Medium',
          priorityLow: 'Low',
          subtasksLabel: 'Subtasks',
          subtaskPlaceholder: 'Add subtask…',
          addSubtaskAction: 'Add subtask',
          scheduleCaption: 'Due',
          linkNote: 'Link to active note',
          createAction: 'Create',
          filtersHeading: 'Filters',
          reset: 'Reset',
          groupByHeading: 'Group by',
          groupNone: 'No grouping',
          groupTag: 'Tag',
          groupPriority: 'Priority',
          groupStatus: 'Status',
          sortByHeading: 'Sort by',
          sortRecent: 'Recent',
          sortPriority: 'Priority',
          sortDue: 'Due date',
          sortTitle: 'Title',
          filterStatusHeading: 'Filter',
          all: 'All',
          pending: 'Pending',
          inProgress: 'In progress',
          done: 'Done',
          completedHeading: 'Completed tasks',
          show: 'Show',
          hide: 'Hide',
          archivedHeading: 'Archived',
          archivedEmpty: 'No archived tasks.',
          restore: 'Restore',
          deleteTask: 'Delete task',
        }
      : {
          close: 'Cerrar',
          createHeading: 'Crear tarea',
          titlePlaceholder: 'Título',
          descPlaceholder: 'Descripción',
          tagPlaceholder: 'Sin etiqueta',
          tagAria: 'Proyecto o etiqueta',
          statusAria: 'Estado',
          priorityDefault: 'Prioridad',
          noPriority: 'Sin prioridad',
          priorityHigh: 'Alta',
          priorityMedium: 'Media',
          priorityLow: 'Baja',
          subtasksLabel: 'Subtareas',
          subtaskPlaceholder: 'Añadir subtarea…',
          addSubtaskAction: 'Añadir subtarea',
          scheduleCaption: 'Entrega',
          linkNote: 'Vincular a la nota activa',
          createAction: 'Crear',
          filtersHeading: 'Filtros',
          reset: 'Restablecer',
          groupByHeading: 'Agrupar por',
          groupNone: 'Sin agrupar',
          groupTag: 'Etiqueta',
          groupPriority: 'Prioridad',
          groupStatus: 'Estado',
          sortByHeading: 'Ordenar por',
          sortRecent: 'Recientes',
          sortPriority: 'Prioridad',
          sortDue: 'Entrega',
          sortTitle: 'Título',
          filterStatusHeading: 'Filtrar',
          all: 'Todas',
          pending: 'Pendiente',
          inProgress: 'En proceso',
          done: 'Hecha',
          completedHeading: 'Tareas hechas',
          show: 'Mostrar',
          hide: 'Ocultar',
          archivedHeading: 'Archivadas',
          archivedEmpty: 'No hay tareas archivadas.',
          restore: 'Restaurar',
          deleteTask: 'Eliminar tarea',
        };

  const resetForm = useCallback(() => {
    setTitle('');
    setDescription('');
    setStatus('pending');
    setTag('');
    setPriority(null);
    setDueLabel('');
    setDueTime('');
    setSubtasksOpen(false);
    setSubtaskDraft('');
    setPendingSubtasks([]);
  }, []);

  useEffect(() => {
    if (mode === 'create') {
      const id = window.requestAnimationFrame(() => {
        titleInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(id);
    }
    return undefined;
  }, [mode]);

  useEffect(() => {
    if (mode === null || typeof window === 'undefined') {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mode, onClose]);

  const handleAppendSubtask = useCallback(() => {
    const clean = subtaskDraft.trim();
    if (!clean) {
      return;
    }
    setPendingSubtasks((prev) => [...prev, { id: generateTaskId('draft-sub'), title: clean }]);
    setSubtaskDraft('');
  }, [subtaskDraft]);

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const cleanTitle = title.trim();
      if (!cleanTitle) {
        return;
      }

      const draftTitles = pendingSubtasks.map((item) => item.title);
      const allSubtasks = subtaskDraft.trim() ? [...draftTitles, subtaskDraft.trim()] : draftTitles;

      onCreateTask({
        title: cleanTitle,
        description: description.trim() || null,
        noteId: linkToNote && activeNoteId ? activeNoteId : null,
        status,
        priority,
        tag: tag.trim() || null,
        dueLabel: dueLabel || null,
        dueTime: dueTime || null,
        sourceQuote: linkToNote && activeNoteId ? activeNoteQuote : null,
        subtaskTitles: allSubtasks,
      });

      resetForm();
      onClose();
    },
    [
      activeNoteId,
      activeNoteQuote,
      description,
      dueLabel,
      dueTime,
      linkToNote,
      onClose,
      onCreateTask,
      pendingSubtasks,
      priority,
      resetForm,
      status,
      subtaskDraft,
      tag,
      title,
    ],
  );

  if (mode === null) {
    return null;
  }

  const currentStatusMeta = getTaskStatusPresentation(status, locale);
  const currentPriorityMeta = priority ? getPriorityPresentation(priority, locale) : null;

  return (
    <div key={mode} className={cn('cedar-dock-card cedar-dock-reveal', className)}>
      {mode === 'create' ? (
        <section
          aria-label={copy.createHeading}
          data-testid="quick-task-creator"
          className="cedar-dock-panel"
        >
          <header className="cedar-dock-panel__header">
            <h2 className="cedar-dock-panel__title">{copy.createHeading}</h2>
            <button
              type="button"
              aria-label={copy.close}
              className="cedar-dock-panel__close cedar-pressable"
              onClick={onClose}
            >
              <X size={16} strokeWidth={1.6} aria-hidden="true" />
            </button>
          </header>

          <form className="cedar-dock-panel__form" onSubmit={handleSubmit}>
            <div className="cedar-dock-panel__body cedar-scroll-contain">
              <div className="cedar-dock-field-stack">
                <input
                  ref={titleInputRef}
                  type="text"
                  autoComplete="off"
                  aria-label={copy.titlePlaceholder}
                  placeholder={copy.titlePlaceholder}
                  value={title}
                  onChange={(event) => setTitle(event.currentTarget.value)}
                  className="cedar-dock-input cedar-dock-input--title"
                />
                <textarea
                  rows={3}
                  autoComplete="off"
                  aria-label={copy.descPlaceholder}
                  placeholder={copy.descPlaceholder}
                  value={description}
                  onChange={(event) => setDescription(event.currentTarget.value)}
                  className="cedar-dock-input cedar-dock-input--desc"
                />
              </div>

              <div className="cedar-dock-select-rows">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={`${copy.statusAria}: ${currentStatusMeta.label}`}
                      className="cedar-dock-select-row"
                    >
                      <span className="cedar-dock-select-row__text">{currentStatusMeta.label}</span>
                      <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {(
                      [
                        ['pending', copy.pending],
                        ['in_progress', copy.inProgress],
                        ['done', copy.done],
                      ] as const
                    ).map(([val, label]) => (
                      <DropdownMenuItem
                        key={val}
                        icon={status === val ? <Check size={14} strokeWidth={1.75} /> : undefined}
                        onSelect={() => setStatus(val)}
                      >
                        {label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

                <div className="cedar-dock-select-row cedar-dock-select-row--input">
                  <Tag size={13} strokeWidth={1.5} aria-hidden="true" />
                  <input
                    type="text"
                    autoComplete="off"
                    aria-label={copy.tagAria}
                    placeholder={copy.tagPlaceholder}
                    value={tag}
                    onChange={(event) => setTag(event.currentTarget.value)}
                    className="cedar-dock-inline-field"
                  />
                </div>
              </div>

              <div className="cedar-dock-tile-grid">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      data-selected={priority ? 'true' : undefined}
                      aria-label={
                        currentPriorityMeta
                          ? `${copy.priorityDefault}: ${currentPriorityMeta.label}`
                          : copy.priorityDefault
                      }
                      className="cedar-dock-tile cedar-pressable"
                    >
                      <Flag size={14} strokeWidth={1.5} aria-hidden="true" />
                      <span>
                        {currentPriorityMeta ? currentPriorityMeta.label : copy.priorityDefault}
                      </span>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {(
                      [
                        [null, copy.noPriority],
                        ['high', copy.priorityHigh],
                        ['medium', copy.priorityMedium],
                        ['low', copy.priorityLow],
                      ] as const
                    ).map(([val, label]) => (
                      <DropdownMenuItem
                        key={val ?? 'none'}
                        icon={priority === val ? <Check size={14} strokeWidth={1.75} /> : undefined}
                        onSelect={() => setPriority(val)}
                      >
                        {label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

                <button
                  type="button"
                  data-selected={subtasksOpen || pendingSubtasks.length > 0 ? 'true' : undefined}
                  aria-expanded={subtasksOpen}
                  className="cedar-dock-tile cedar-pressable"
                  onClick={() => {
                    setSubtasksOpen((open) => {
                      const next = !open;
                      if (next) {
                        window.requestAnimationFrame(() => subtaskInputRef.current?.focus());
                      }
                      return next;
                    });
                  }}
                >
                  <ListPlus size={14} strokeWidth={1.5} aria-hidden="true" />
                  <span>
                    {pendingSubtasks.length > 0
                      ? `${copy.subtasksLabel} (${pendingSubtasks.length})`
                      : copy.subtasksLabel}
                  </span>
                </button>
              </div>

              {subtasksOpen || pendingSubtasks.length > 0 ? (
                <div className="cedar-dock-subtasks cedar-dock-reveal">
                  <div className="cedar-dock-subtask-row">
                    <input
                      ref={subtaskInputRef}
                      type="text"
                      autoComplete="off"
                      aria-label={copy.subtaskPlaceholder}
                      placeholder={copy.subtaskPlaceholder}
                      value={subtaskDraft}
                      onChange={(event) => setSubtaskDraft(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          handleAppendSubtask();
                        }
                      }}
                      className="cedar-dock-input cedar-dock-input--subtask"
                    />
                    <button
                      type="button"
                      aria-label={copy.addSubtaskAction}
                      className="cedar-dock-subtask-add cedar-pressable"
                      onClick={handleAppendSubtask}
                    >
                      <Plus size={15} strokeWidth={1.6} aria-hidden="true" />
                    </button>
                  </div>

                  {pendingSubtasks.length > 0 ? (
                    <ul className="cedar-task-creator__subtasks">
                      {pendingSubtasks.map((subItem) => (
                        <li key={subItem.id} className="cedar-task-creator__subtask-pill">
                          <span>{subItem.title}</span>
                          <button
                            type="button"
                            className="cedar-task-creator__subtask-remove"
                            aria-label={`${copy.deleteTask} ${subItem.title}`}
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
              ) : null}

              <div className="cedar-dock-schedule-group">
                <span className="cedar-dock-caption">{copy.scheduleCaption}</span>
                <div className="cedar-dock-tile-grid">
                  <DatePickerPopover
                    value={dueLabel}
                    onChange={setDueLabel}
                    locale={locale}
                    align="end"
                    className="cedar-dock-tile"
                  />
                  <TimePickerPopover
                    value={dueTime}
                    onChange={setDueTime}
                    locale={locale}
                    align="end"
                    className="cedar-dock-tile"
                  />
                </div>
              </div>

              {activeNoteId && activeNoteQuote ? (
                <div className="cedar-dock-link-note">
                  <Checkbox
                    checked={linkToNote}
                    onCheckedChange={setLinkToNote}
                    label={copy.linkNote}
                  />
                </div>
              ) : null}

              <div className="cedar-dock-submit-row">
                <button
                  type="submit"
                  disabled={!title.trim()}
                  className="cedar-dock-submit-btn cedar-pressable"
                >
                  {copy.createAction}
                </button>
              </div>
            </div>
          </form>
        </section>
      ) : mode === 'archived' ? (
        <section
          aria-label={copy.archivedHeading}
          data-testid="tasks-archived-drawer"
          className="cedar-dock-panel"
        >
          <header className="cedar-dock-panel__header cedar-dock-panel__header--stacked">
            <button
              type="button"
              aria-label={copy.close}
              className="cedar-dock-panel__close cedar-pressable"
              onClick={onClose}
            >
              <X size={16} strokeWidth={1.6} aria-hidden="true" />
            </button>
            <div className="cedar-dock-panel__heading-row">
              <Archive size={16} strokeWidth={1.5} aria-hidden="true" />
              <h2 className="cedar-dock-panel__title">{copy.archivedHeading}</h2>
            </div>
          </header>

          <div className="cedar-dock-panel__body cedar-scroll-contain">
            {archivedTasks.length === 0 ? (
              <div className="cedar-dock-empty-box">
                <Archive size={20} strokeWidth={1.5} aria-hidden="true" />
                <p className="cedar-dock-empty-box__text">{copy.archivedEmpty}</p>
              </div>
            ) : (
              <ul className="cedar-tasks-panel__list">
                {archivedTasks.map((item) => (
                  <li key={item.id} className="cedar-archived-card">
                    <span className="cedar-archived-card__title">{item.title}</span>
                    <div className="cedar-archived-card__actions">
                      <button
                        type="button"
                        className="cedar-dock-chip cedar-pressable"
                        onClick={() => onRestoreTask(item.id)}
                      >
                        <ArchiveRestore size={13} strokeWidth={1.5} aria-hidden="true" />
                        <span>{copy.restore}</span>
                      </button>
                      <IconButton
                        variant="ghost"
                        size="sm"
                        aria-label={`${copy.deleteTask}: ${item.title}`}
                        icon={<Trash2 size={14} strokeWidth={1.5} />}
                        onClick={() => onDeleteTask(item.id)}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      ) : (
        <section
          aria-label={copy.filtersHeading}
          data-testid="tasks-filters-drawer"
          className="cedar-dock-panel"
        >
          <header className="cedar-dock-panel__header cedar-dock-panel__header--stacked">
            <div className="cedar-dock-panel__top-bar">
              <button
                type="button"
                aria-label={copy.close}
                className="cedar-dock-panel__close cedar-pressable"
                onClick={onClose}
              >
                <X size={16} strokeWidth={1.6} aria-hidden="true" />
              </button>
              {hasCustomFilters ? (
                <button
                  type="button"
                  className="cedar-dock-reset cedar-pressable"
                  onClick={onResetFilters}
                >
                  <RotateCcw size={12} strokeWidth={1.6} aria-hidden="true" />
                  <span>{copy.reset}</span>
                </button>
              ) : null}
            </div>
            <div className="cedar-dock-panel__heading-row">
              <ListFilter size={16} strokeWidth={1.5} aria-hidden="true" />
              <h2 className="cedar-dock-panel__title">{copy.filtersHeading}</h2>
            </div>
          </header>

          <div className="cedar-dock-panel__body cedar-scroll-contain">
            <div className="cedar-dock-section">
              <span className="cedar-dock-caption">{copy.groupByHeading}</span>
              <div className="cedar-dock-chip-wrap">
                {(
                  [
                    ['none', copy.groupNone],
                    ['tag', copy.groupTag],
                    ['priority', copy.groupPriority],
                    ['status', copy.groupStatus],
                  ] as const
                ).map(([val, label]) => {
                  const active = groupBy === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={active}
                      data-selected={active ? 'true' : undefined}
                      className="cedar-dock-chip cedar-pressable"
                      onClick={() => onGroupByChange(val)}
                    >
                      {active ? <Check size={13} strokeWidth={1.75} aria-hidden="true" /> : null}
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="cedar-dock-section">
              <span className="cedar-dock-caption">{copy.sortByHeading}</span>
              <div className="cedar-dock-chip-wrap">
                {(
                  [
                    ['recent', copy.sortRecent],
                    ['priority', copy.sortPriority],
                    ['due', copy.sortDue],
                    ['title', copy.sortTitle],
                  ] as const
                ).map(([val, label]) => {
                  const active = sortBy === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={active}
                      data-selected={active ? 'true' : undefined}
                      className="cedar-dock-chip cedar-pressable"
                      onClick={() => onSortByChange(val)}
                    >
                      {active ? <Check size={13} strokeWidth={1.75} aria-hidden="true" /> : null}
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="cedar-dock-section">
              <span className="cedar-dock-caption">{copy.filterStatusHeading}</span>
              <div className="cedar-dock-chip-wrap">
                {(
                  [
                    ['all', counts.all > 0 ? `${copy.all} (${counts.all})` : copy.all],
                    [
                      'pending',
                      counts.pending > 0 ? `${copy.pending} (${counts.pending})` : copy.pending,
                    ],
                    [
                      'in_progress',
                      counts.inProgress > 0
                        ? `${copy.inProgress} (${counts.inProgress})`
                        : copy.inProgress,
                    ],
                    ['done', counts.done > 0 ? `${copy.done} (${counts.done})` : copy.done],
                  ] as const
                ).map(([val, label]) => {
                  const active = filterStatus === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={active}
                      data-selected={active ? 'true' : undefined}
                      className="cedar-dock-chip cedar-pressable"
                      onClick={() => onFilterStatusChange(val)}
                    >
                      {active ? <Check size={13} strokeWidth={1.75} aria-hidden="true" /> : null}
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="cedar-dock-section">
              <span className="cedar-dock-caption">{copy.completedHeading}</span>
              <div className="cedar-dock-chip-wrap">
                <button
                  type="button"
                  aria-pressed={showCompleted}
                  data-selected={showCompleted ? 'true' : undefined}
                  className="cedar-dock-chip cedar-pressable"
                  onClick={() => onShowCompletedChange(true)}
                >
                  {showCompleted ? <Check size={13} strokeWidth={1.75} aria-hidden="true" /> : null}
                  <span>{copy.show}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={!showCompleted}
                  data-selected={!showCompleted ? 'true' : undefined}
                  className="cedar-dock-chip cedar-pressable"
                  onClick={() => onShowCompletedChange(false)}
                >
                  {!showCompleted ? (
                    <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                  ) : null}
                  <span>{copy.hide}</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
