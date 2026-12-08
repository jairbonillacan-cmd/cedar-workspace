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
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowDownAZ,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  Clock,
  Eye,
  EyeOff,
  Flag,
  LayoutList,
  ListFilter,
  ListPlus,
  LoaderCircle,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, LayoutGroup, useReducedMotionConfig } from 'motion/react';
import * as m from 'motion/react-m';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { SelectionPill } from '../../components/morph';
import { isReduceMotionPreferred, morphListItemMotion } from '../../components/morph-motion';
import { isEscapeOwnedByLayerAbove } from '../../lib/escape-layer';
import { DatePickerPopover, TimePickerPopover } from './DateTimePickers';
import {
  type CreateWorkspaceTaskInput,
  type TaskDateScopeCounts,
  type TasksDateScope,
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
import './TaskSideDock.css';

export type TaskDockMode = null | 'create' | 'filters' | 'archived';

const CHIP_RADIUS = 999;

const ARCHIVED_DOT_GRID: ReadonlyArray<{
  readonly id: string;
  readonly cx: number;
  readonly cy: number;
  readonly opacity: number;
}> = Array.from({ length: 25 }, (_, index) => {
  const row = Math.floor(index / 5);
  const col = index % 5;
  const dist = Math.hypot(row - 2, col - 2);
  const opacity = dist === 0 ? 0.85 : dist <= 1.5 ? 0.58 : dist <= 2.25 ? 0.34 : 0.18;
  return {
    id: `archived-dot-${row}-${col}`,
    cx: 6 + col * 7,
    cy: 6 + row * 7,
    opacity,
  };
});

interface DockChoiceOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
  readonly count?: number;
  readonly icon?: ReactNode;
}

interface DockChoiceChipsProps<Value extends string> {
  readonly groupId: string;
  readonly ariaLabel?: string;
  readonly value: Value;
  readonly onChange: (next: Value) => void;
  readonly options: ReadonlyArray<DockChoiceOption<Value>>;
  readonly reduceMotion: boolean;
}

/**
 * Tactile spring-padding choice pill group: the selected option glides its
 * primary high-contrast fill and springs wider horizontally with elastic ease.
 */
function DockChoiceChips<Value extends string>({
  groupId,
  ariaLabel,
  value,
  onChange,
  options,
  reduceMotion,
}: DockChoiceChipsProps<Value>): ReactNode {
  return (
    <LayoutGroup id={groupId}>
      <fieldset aria-label={ariaLabel} className="cedar-dock-chip-wrap">
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              data-selected={active ? 'true' : undefined}
              className="cedar-dock-chip cedar-pressable"
              onClick={() => onChange(opt.value)}
            >
              {active ? (
                reduceMotion ? (
                  <span
                    aria-hidden="true"
                    className="cedar-selection-pill"
                    style={{ borderRadius: CHIP_RADIUS }}
                  />
                ) : (
                  <SelectionPill layoutId="chip-pill" radius={CHIP_RADIUS} />
                )
              ) : null}
              {opt.icon ? (
                <span className="cedar-dock-chip__icon" aria-hidden="true">
                  {opt.icon}
                </span>
              ) : null}
              <span>{opt.label}</span>
              {typeof opt.count === 'number' ? (
                <span className="cedar-dock-chip__count cedar-tabular">{opt.count}</span>
              ) : null}
            </button>
          );
        })}
      </fieldset>
    </LayoutGroup>
  );
}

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
  readonly dateScope?: TasksDateScope;
  readonly onDateScopeChange?: (next: TasksDateScope) => void;
  readonly dateScopeCounts?: TaskDateScopeCounts;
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
  dateScope,
  onDateScopeChange,
  dateScopeCounts,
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
  const dockRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const subtaskInputRef = useRef<HTMLInputElement | null>(null);
  const chipGroupId = useId();
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion = Boolean(reduceMotionConfig) || isReduceMotionPreferred();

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
          dateScopeHeading: 'Schedule',
          scopeAll: 'All',
          scopeOverdue: 'Overdue',
          scopeToday: 'Today',
          scopeUpcoming: 'Upcoming',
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
          dateScopeHeading: 'Fecha',
          scopeAll: 'Todas',
          scopeOverdue: 'Vencidas',
          scopeToday: 'Hoy',
          scopeUpcoming: 'Próximas',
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
    if (mode !== 'create') {
      return undefined;
    }
    const shouldAutofocus =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: fine)').matches
        : true;
    if (!shouldAutofocus) {
      return undefined;
    }
    const id = window.requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [mode]);

  useEffect(() => {
    if (mode === null || typeof window === 'undefined') {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isEscapeOwnedByLayerAbove(event, dockRef.current)) {
          return;
        }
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

  const isInlineOverlay = Boolean(className?.includes('cedar-dock-card--inline'));

  return (
    <div
      ref={dockRef}
      key={mode}
      className={cn(
        'cedar-dock-card',
        !isInlineOverlay && !isReducedMotion && 'cedar-dock-reveal',
        className,
      )}
    >
      {mode === 'create' ? (
        <section
          aria-label={copy.createHeading}
          data-testid="quick-task-creator"
          className="cedar-dock-panel"
        >
          <header className="cedar-dock-panel__header">
            <h2 className="cedar-dock-panel__title cedar-dock-panel__title--display">
              {copy.createHeading}
            </h2>
          </header>

          <form className="cedar-dock-panel__form" onSubmit={handleSubmit}>
            <div className="cedar-dock-panel__body cedar-scroll-contain">
              <div className="cedar-dock-field-stack">
                <input
                  ref={titleInputRef}
                  type="text"
                  autoComplete="off"
                  enterKeyHint="next"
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
                  <DropdownMenuContent
                    align="start"
                    className="cedar-dropdown-content--match-trigger"
                  >
                    {(
                      [
                        ['pending', copy.pending],
                        ['in_progress', copy.inProgress],
                        ['done', copy.done],
                      ] as const
                    ).map(([val, label]) => (
                      <DropdownMenuItem
                        key={val}
                        selected={status === val}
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
                    enterKeyHint="done"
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
                  <DropdownMenuContent
                    align="start"
                    className="cedar-dropdown-content--match-trigger"
                  >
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
                        selected={priority === val}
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
                <div className={cn('cedar-dock-subtasks', !isReducedMotion && 'cedar-dock-reveal')}>
                  <div className="cedar-dock-subtask-row">
                    <input
                      ref={subtaskInputRef}
                      type="text"
                      autoComplete="off"
                      enterKeyHint="done"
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
            </div>

            <footer className="cedar-dock-panel__footer">
              <div className="cedar-dock-submit-row">
                <button
                  type="button"
                  aria-label={copy.close}
                  className="cedar-dock-close-orb cedar-pressable"
                  onClick={onClose}
                >
                  <X size={18} strokeWidth={1.7} aria-hidden="true" />
                </button>
                <button
                  type="submit"
                  disabled={!title.trim()}
                  className="cedar-dock-submit-btn cedar-pressable"
                >
                  {copy.createAction}
                </button>
              </div>
            </footer>
          </form>
        </section>
      ) : mode === 'archived' ? (
        <section
          aria-label={copy.archivedHeading}
          data-testid="tasks-archived-drawer"
          className="cedar-dock-panel cedar-dock-panel--framed"
        >
          <header className="cedar-dock-panel__header cedar-dock-panel__header--stacked cedar-dock-panel__header-card">
            <button
              type="button"
              aria-label={copy.close}
              className="cedar-dock-panel__close cedar-pressable"
              onClick={onClose}
            >
              <X size={16} strokeWidth={1.6} aria-hidden="true" />
            </button>
            <div className="cedar-dock-panel__heading-row">
              <Archive size={18} strokeWidth={1.6} aria-hidden="true" />
              <h2 className="cedar-dock-panel__title">{copy.archivedHeading}</h2>
            </div>
          </header>

          <div className="cedar-dock-panel__body cedar-scroll-contain">
            {archivedTasks.length === 0 ? (
              <div className="cedar-dock-empty-box">
                <svg
                  viewBox="0 0 40 40"
                  width={40}
                  height={40}
                  fill="none"
                  className="cedar-dock-empty__dot-grid"
                  aria-hidden="true"
                  focusable="false"
                >
                  {ARCHIVED_DOT_GRID.map((dot) => (
                    <circle
                      key={dot.id}
                      cx={dot.cx}
                      cy={dot.cy}
                      r={1.65}
                      fill="currentColor"
                      opacity={dot.opacity}
                    />
                  ))}
                </svg>
                <p className="cedar-dock-empty-box__text">{copy.archivedEmpty}</p>
              </div>
            ) : (
              <ul className="cedar-tasks-panel__list">
                <AnimatePresence initial={false}>
                  {archivedTasks.map((item) => (
                    <m.li
                      key={item.id}
                      className="cedar-archived-card"
                      {...(isReducedMotion ? {} : morphListItemMotion)}
                    >
                      <span className="cedar-archived-card__title">{item.title}</span>
                      <div className="cedar-archived-card__actions">
                        <button
                          type="button"
                          className="cedar-dock-chip cedar-dock-chip--compact cedar-pressable"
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
                    </m.li>
                  ))}
                </AnimatePresence>
              </ul>
            )}
          </div>
        </section>
      ) : (
        <section
          aria-label={copy.filtersHeading}
          data-testid="tasks-filters-drawer"
          className="cedar-dock-panel cedar-dock-panel--framed"
        >
          <header className="cedar-dock-panel__header cedar-dock-panel__header--stacked cedar-dock-panel__header-card">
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
              <SlidersHorizontal size={18} strokeWidth={1.6} aria-hidden="true" />
              <h2 className="cedar-dock-panel__title">{copy.filtersHeading}</h2>
            </div>
          </header>

          <div className="cedar-dock-panel__body cedar-scroll-contain">
            <div className="cedar-dock-section">
              <span className="cedar-dock-caption">{copy.groupByHeading}</span>
              <DockChoiceChips
                groupId={`${chipGroupId}-group`}
                ariaLabel={copy.groupByHeading}
                value={groupBy}
                onChange={onGroupByChange}
                reduceMotion={isReducedMotion}
                options={[
                  {
                    value: 'none',
                    label: copy.groupNone,
                    icon: <LayoutList size={14} strokeWidth={1.6} />,
                  },
                  {
                    value: 'tag',
                    label: copy.groupTag,
                    icon: <Tag size={14} strokeWidth={1.6} />,
                  },
                  {
                    value: 'priority',
                    label: copy.groupPriority,
                    icon: <Flag size={14} strokeWidth={1.6} />,
                  },
                  {
                    value: 'status',
                    label: copy.groupStatus,
                    icon: <ListFilter size={14} strokeWidth={1.6} />,
                  },
                ]}
              />
            </div>

            <div className="cedar-dock-section">
              <span className="cedar-dock-caption">{copy.sortByHeading}</span>
              <DockChoiceChips
                groupId={`${chipGroupId}-sort`}
                ariaLabel={copy.sortByHeading}
                value={sortBy}
                onChange={onSortByChange}
                reduceMotion={isReducedMotion}
                options={[
                  {
                    value: 'recent',
                    label: copy.sortRecent,
                    icon: <Clock size={14} strokeWidth={1.6} />,
                  },
                  {
                    value: 'priority',
                    label: copy.sortPriority,
                    icon: <Flag size={14} strokeWidth={1.6} />,
                  },
                  {
                    value: 'due',
                    label: copy.sortDue,
                    icon: <Calendar size={14} strokeWidth={1.6} />,
                  },
                  {
                    value: 'title',
                    label: copy.sortTitle,
                    icon: <ArrowDownAZ size={14} strokeWidth={1.6} />,
                  },
                ]}
              />
            </div>

            {dateScope !== undefined && onDateScopeChange !== undefined ? (
              <div className="cedar-dock-section">
                <span className="cedar-dock-caption">{copy.dateScopeHeading}</span>
                <DockChoiceChips
                  groupId={`${chipGroupId}-date-scope`}
                  ariaLabel={copy.dateScopeHeading}
                  value={dateScope}
                  onChange={onDateScopeChange}
                  reduceMotion={isReducedMotion}
                  options={[
                    {
                      value: 'all',
                      label: copy.scopeAll,
                      count: dateScopeCounts?.all,
                    },
                    {
                      value: 'overdue',
                      label: copy.scopeOverdue,
                      count: dateScopeCounts?.overdue,
                      icon: <AlertCircle size={13} strokeWidth={1.6} />,
                    },
                    {
                      value: 'today',
                      label: copy.scopeToday,
                      count: dateScopeCounts?.today,
                      icon: <Calendar size={13} strokeWidth={1.6} />,
                    },
                    {
                      value: 'upcoming',
                      label: copy.scopeUpcoming,
                      count: dateScopeCounts?.upcoming,
                      icon: <CalendarClock size={13} strokeWidth={1.6} />,
                    },
                  ]}
                />
              </div>
            ) : null}

            <div className="cedar-dock-section">
              <span className="cedar-dock-caption">{copy.filterStatusHeading}</span>
              <DockChoiceChips
                groupId={`${chipGroupId}-status`}
                ariaLabel={copy.filterStatusHeading}
                value={filterStatus}
                onChange={onFilterStatusChange}
                reduceMotion={isReducedMotion}
                options={[
                  {
                    value: 'all',
                    label: counts.all > 0 ? `${copy.all} (${counts.all})` : copy.all,
                  },
                  {
                    value: 'pending',
                    label:
                      counts.pending > 0 ? `${copy.pending} (${counts.pending})` : copy.pending,
                    icon: <Circle size={13} strokeWidth={1.7} />,
                  },
                  {
                    value: 'in_progress',
                    label:
                      counts.inProgress > 0
                        ? `${copy.inProgress} (${counts.inProgress})`
                        : copy.inProgress,
                    icon: <LoaderCircle size={13} strokeWidth={1.7} />,
                  },
                  {
                    value: 'done',
                    label: counts.done > 0 ? `${copy.done} (${counts.done})` : copy.done,
                    icon: <CheckCircle2 size={13} strokeWidth={1.7} />,
                  },
                ]}
              />
            </div>

            <div className="cedar-dock-section">
              <span className="cedar-dock-caption">{copy.completedHeading}</span>
              <DockChoiceChips
                groupId={`${chipGroupId}-completed`}
                ariaLabel={copy.completedHeading}
                value={showCompleted ? 'show' : 'hide'}
                onChange={(next) => onShowCompletedChange(next === 'show')}
                reduceMotion={isReducedMotion}
                options={[
                  {
                    value: 'show',
                    label: copy.show,
                    icon: <Eye size={14} strokeWidth={1.6} />,
                  },
                  {
                    value: 'hide',
                    label: copy.hide,
                    icon: <EyeOff size={14} strokeWidth={1.6} />,
                  },
                ]}
              />
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
