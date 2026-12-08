import { Button, Checkbox, IconButton, Input, ToastStack, cn, useToastQueue } from '@cedar/ui';
import {
  Archive,
  ArrowRightLeft,
  ArrowUpRight,
  Calendar,
  CalendarClock,
  Check,
  ChevronDown,
  Clock,
  Columns3,
  FileText,
  Flag,
  Layers,
  Lightbulb,
  List,
  ListChecks,
  ListFilter,
  Pencil,
  Plus,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, useReducedMotionConfig } from 'motion/react';
import * as m from 'motion/react-m';
import {
  type CSSProperties,
  type ComponentType,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RollingNumber } from '../components/RollingNumber';
import { LiquidMorphOverlay } from '../components/morph';
import {
  isReduceMotionPreferred,
  liquidMorphEase,
  morphListItemMotion,
} from '../components/morph-motion';
import '../features/notes/TaskCards.css';
import '../features/notes/TasksRoute.css';
import type { TaskRowMenuItem, TaskRowMenuProps } from '../features/notes/TaskRowMenu';
import type { TaskDockMode } from '../features/notes/TaskSideDock';
import { type WorkspaceInMindItem, useInMindItems } from '../features/notes/useInMindItems';
import {
  type UndoableTaskNotice,
  useUndoableTaskActions,
} from '../features/notes/useUndoableTaskActions';
import {
  type CreateWorkspaceTaskInput,
  type QuickPostponePreset,
  type QuickPostponeResult,
  type TaskDateScopeCounts,
  type TasksDateScope,
  type TasksFilterValue,
  type TasksGroupBy,
  type TasksSortBy,
  type WorkspaceTaskItem,
  type WorkspaceTaskPriority,
  type WorkspaceTaskStatus,
  classifyTaskDateScope,
  computeQuickPostponeTarget,
  getPriorityPresentation,
  getTaskDueTimestamp,
  getTaskStatusPresentation,
  matchesTaskDateScope,
  priorityRank,
  useWorkspaceTasks,
} from '../features/notes/useWorkspaceTasks';
import { useAuthState } from '../lib/auth-context';
import { useI18n } from '../lib/i18n';
import { useOptionalRouter } from '../lib/router';
import { isEditableElement, normalizeSearchText } from '../lib/runtime-utils';

const LazyCalendarWorkspace = lazy(() =>
  import('../features/calendar/CalendarWorkspace').then((module) => ({
    default: module.CalendarWorkspace,
  })),
);

const LazyTaskDetailModal = lazy(() =>
  import('../features/notes/TaskDetailModal').then((module) => ({
    default: module.TaskDetailModal,
  })),
);

const LazyTaskSideDock = lazy(() =>
  import('../features/notes/TaskSideDock').then((module) => ({
    default: module.TaskSideDock,
  })),
);

let cachedTaskRowMenu: ComponentType<TaskRowMenuProps> | null = null;
let taskRowMenuPromise: Promise<{ default: ComponentType<TaskRowMenuProps> }> | null = null;

function loadTaskRowMenu(): Promise<{ default: ComponentType<TaskRowMenuProps> }> {
  if (!taskRowMenuPromise) {
    taskRowMenuPromise = import('../features/notes/TaskRowMenu').then((module) => {
      cachedTaskRowMenu = module.default;
      return { default: module.default };
    });
  }
  return taskRowMenuPromise;
}

const LazyTaskRowMenu = lazy(loadTaskRowMenu);

export interface WorkspacePlaceholderRouteProps {
  readonly section: 'notes' | 'tasks' | 'calendar';
}

type TasksViewMode = 'list' | 'board' | 'in_mind';

const MS_PER_DAY = 86_400_000;
const IN_MIND_HIGHLIGHT_DURATION_MS = 3_200;
const OPEN_OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], dialog[open], [data-radix-popper-content-wrapper], [role="menu"]';
const IN_MIND_DATE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function isModifiedNavigationClick(event: ReactMouseEvent<HTMLAnchorElement>): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
}

function hasOpenModalOrMenu(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  return document.querySelector(OPEN_OVERLAY_SELECTOR) !== null;
}

interface DeferredMenuTriggerHandlers {
  readonly 'aria-haspopup'?: 'menu';
  readonly 'aria-expanded'?: boolean;
  readonly onClick?: () => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  readonly onMouseEnter?: () => void;
  readonly onFocus?: () => void;
}

interface DeferredTaskMenuProps {
  readonly align?: 'start' | 'end' | 'center';
  readonly items: readonly TaskRowMenuItem[];
  readonly renderTrigger: (handlers: DeferredMenuTriggerHandlers) => ReactElement;
}

const DeferredTaskMenu = memo(function DeferredTaskMenu({
  align = 'end',
  items,
  renderTrigger,
}: DeferredTaskMenuProps): ReactNode {
  const [hydrated, setHydrated] = useState(false);
  const [open, setOpen] = useState(false);

  const prefetch = useCallback(() => {
    void loadTaskRowMenu();
  }, []);

  const handleActivateClick = useCallback(() => {
    void loadTaskRowMenu();
    setHydrated(true);
    setOpen(true);
  }, []);

  const handleActivateKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
      event.preventDefault();
      void loadTaskRowMenu();
      setHydrated(true);
      setOpen(true);
    }
  }, []);

  if (!hydrated) {
    return renderTrigger({
      'aria-haspopup': 'menu',
      'aria-expanded': false,
      onClick: handleActivateClick,
      onKeyDown: handleActivateKeyDown,
      onMouseEnter: prefetch,
      onFocus: prefetch,
    });
  }

  const MenuComponent = cachedTaskRowMenu ?? LazyTaskRowMenu;
  const fallbackTrigger = renderTrigger({
    'aria-haspopup': 'menu',
    'aria-expanded': open,
  });

  return (
    <Suspense fallback={fallbackTrigger}>
      <MenuComponent
        open={open}
        onOpenChange={setOpen}
        align={align}
        trigger={renderTrigger({})}
        items={items}
      />
    </Suspense>
  );
});

function getInMindDateFormatter(locale: 'es' | 'en'): Intl.DateTimeFormat {
  const localeTag = locale === 'en' ? 'en-US' : 'es-MX';
  let formatter = IN_MIND_DATE_FORMATTERS.get(localeTag);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(localeTag, {
      day: 'numeric',
      month: 'short',
    });
    IN_MIND_DATE_FORMATTERS.set(localeTag, formatter);
  }
  return formatter;
}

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
      const dateLabel = getInMindDateFormatter(locale).format(nudgeDate).replace(/\.$/, '');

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
  const [isExpanded, setIsExpanded] = useState(open);

  useEffect(() => {
    if (open) {
      if (!rendered) {
        setRendered(true);
        if (isReducedMotion) {
          setIsExpanded(true);
        }
        return undefined;
      }
      if (isExpanded) {
        return undefined;
      }
      if (isReducedMotion) {
        setIsExpanded(true);
        return undefined;
      }
      const frame = window.requestAnimationFrame(() => {
        setIsExpanded(true);
      });
      return () => window.cancelAnimationFrame(frame);
    }

    if (isExpanded) {
      setIsExpanded(false);
    }
    if (!rendered) {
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
  }, [isExpanded, isReducedMotion, open, rendered]);

  if (!rendered) {
    return null;
  }

  return (
    <div
      className="cedar-task-subtasks-grid"
      data-open={isExpanded ? 'true' : 'false'}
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

interface BoardColumnOption {
  readonly key: string;
  readonly label: string;
}

interface TasksRouteCardCopy {
  readonly postponeTask: string;
  readonly postponeThisAfternoon: string;
  readonly postponeTomorrow: string;
  readonly postponeNextWeek: string;
  readonly postponeNextWeekHint: string;
  readonly moveTo: string;
  readonly addSubtaskAction: string;
  readonly deleteTask: string;
  readonly toggleSubtasks: string;
  readonly cycleStatus: string;
  readonly subtaskPlaceholder: string;
}

interface TasksRouteCardProps {
  readonly task: WorkspaceTaskItem;
  readonly locale: 'es' | 'en';
  readonly isBoard: boolean;
  readonly showSubtaskTree: boolean;
  readonly isKeyboardActive: boolean;
  readonly isSubtasksExpanded: boolean;
  readonly isAddingSubtask: boolean;
  readonly isReducedMotion: boolean;
  readonly afternoonDueTime: string;
  readonly currentColKey: string;
  readonly boardMoveOptions?: readonly BoardColumnOption[];
  readonly copy: TasksRouteCardCopy;
  readonly saveLabel: string;
  readonly onFocusTask: (taskId: string) => void;
  readonly onToggleTaskDone: (taskId: string) => void;
  readonly onOpenTaskDetail: (taskId: string) => void;
  readonly onPostponeTask: (task: WorkspaceTaskItem, preset: QuickPostponePreset) => void;
  readonly onMoveTaskToColumn: (taskId: string, colKey: string) => void;
  readonly onToggleInlineSubtask: (taskId: string) => void;
  readonly onCancelInlineSubtask: (taskId: string) => void;
  readonly onSubmitInlineSubtask: (taskId: string, title: string) => void;
  readonly onDeleteTask: (taskId: string) => void;
  readonly onToggleSubtasksVisibility: (taskId: string) => void;
  readonly onCycleTaskStatus: (task: WorkspaceTaskItem) => void;
  readonly onToggleSubtask: (taskId: string, subtaskId: string) => void;
  readonly onDragStartTask?: (taskId: string, event: DragEvent<HTMLElement>) => void;
  readonly onDragEndTask?: () => void;
}

const TasksRouteCard = memo(function TasksRouteCard({
  task,
  locale,
  isBoard,
  showSubtaskTree,
  isKeyboardActive,
  isSubtasksExpanded,
  isAddingSubtask,
  isReducedMotion,
  afternoonDueTime,
  currentColKey,
  boardMoveOptions,
  copy,
  saveLabel,
  onFocusTask,
  onToggleTaskDone,
  onOpenTaskDetail,
  onPostponeTask,
  onMoveTaskToColumn,
  onToggleInlineSubtask,
  onCancelInlineSubtask,
  onSubmitInlineSubtask,
  onDeleteTask,
  onToggleSubtasksVisibility,
  onCycleTaskStatus,
  onToggleSubtask,
  onDragStartTask,
  onDragEndTask,
}: TasksRouteCardProps): ReactNode {
  const [inlineSubtaskText, setInlineSubtaskText] = useState('');
  const addSubtaskBtnRef = useRef<HTMLButtonElement | null>(null);
  const titleBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isAddingSubtask) {
      setInlineSubtaskText('');
    }
  }, [isAddingSubtask]);

  const isDone = task.status === 'done';
  const statusMeta = getTaskStatusPresentation(task.status, locale);
  const priorityMeta = task.priority ? getPriorityPresentation(task.priority, locale) : null;
  const hasSubtasks = task.subtasks.length > 0;
  const completedSubtasks = task.subtasks.filter((sub) => sub.completed).length;
  const hasMeta =
    task.status === 'in_progress' ||
    Boolean(priorityMeta) ||
    Boolean(task.tag) ||
    Boolean(task.dueLabel) ||
    Boolean(task.dueTime) ||
    (!showSubtaskTree && hasSubtasks);

  const postponeMenuItems = useMemo<readonly TaskRowMenuItem[]>(
    () => [
      {
        key: 'this_afternoon',
        label: copy.postponeThisAfternoon,
        shortcut: afternoonDueTime,
        onSelect: () => onPostponeTask(task, 'this_afternoon'),
      },
      {
        key: 'tomorrow',
        label: copy.postponeTomorrow,
        shortcut: '09:00',
        onSelect: () => onPostponeTask(task, 'tomorrow'),
      },
      {
        key: 'next_week',
        label: copy.postponeNextWeek,
        shortcut: copy.postponeNextWeekHint,
        onSelect: () => onPostponeTask(task, 'next_week'),
      },
    ],
    [
      afternoonDueTime,
      copy.postponeNextWeek,
      copy.postponeNextWeekHint,
      copy.postponeThisAfternoon,
      copy.postponeTomorrow,
      onPostponeTask,
      task,
    ],
  );

  const moveMenuItems = useMemo<readonly TaskRowMenuItem[]>(() => {
    if (!isBoard || !boardMoveOptions) {
      return [];
    }
    return boardMoveOptions.map((colOption) => ({
      key: colOption.key,
      label: colOption.label,
      selected: currentColKey === colOption.key,
      onSelect: () => onMoveTaskToColumn(task.id, colOption.key),
    }));
  }, [boardMoveOptions, currentColKey, isBoard, onMoveTaskToColumn, task.id]);

  const renderPostponeTrigger = useCallback(
    (handlers: DeferredMenuTriggerHandlers) => (
      <IconButton
        variant="ghost"
        size="sm"
        aria-label={`${copy.postponeTask}: ${task.title}`}
        title={copy.postponeTask}
        icon={<CalendarClock size={14} strokeWidth={1.5} />}
        className="cedar-task-card__tool-btn cedar-task-card__postpone-btn"
        {...handlers}
      />
    ),
    [copy.postponeTask, task.title],
  );

  const renderMoveTrigger = useCallback(
    (handlers: DeferredMenuTriggerHandlers) => (
      <IconButton
        variant="ghost"
        size="sm"
        aria-label={`${copy.moveTo}: ${task.title}`}
        title={copy.moveTo}
        icon={<ArrowRightLeft size={14} strokeWidth={1.5} />}
        className="cedar-task-card__tool-btn cedar-task-card__move-btn"
        {...handlers}
      />
    ),
    [copy.moveTo, task.title],
  );

  const restoreInlineSubtaskFocus = useCallback(() => {
    const target = addSubtaskBtnRef.current ?? titleBtnRef.current;
    if (target?.isConnected) {
      target.focus({ preventScroll: true });
    } else if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        (addSubtaskBtnRef.current ?? titleBtnRef.current)?.focus({ preventScroll: true });
      });
    }
  }, []);

  return (
    <m.div className="cedar-task-motion-wrap" {...(isReducedMotion ? {} : morphListItemMotion)}>
      <article
        draggable={isBoard || undefined}
        data-task-morph-id={task.id}
        data-keyboard-active={isKeyboardActive ? 'true' : undefined}
        className={cn(
          isBoard ? 'cedar-task-card' : 'cedar-task-row',
          isDone && (isBoard ? 'cedar-task-card--done' : 'cedar-task-row--done'),
          isKeyboardActive && (isBoard ? 'cedar-task-card--active' : 'cedar-task-row--active'),
        )}
        onFocusCapture={() => onFocusTask(task.id)}
        onDragStart={
          isBoard && onDragStartTask ? (event) => onDragStartTask(task.id, event) : undefined
        }
        onDragEnd={isBoard ? onDragEndTask : undefined}
      >
        <div className="cedar-task-row__main">
          <div className="cedar-task-card__lead">
            <Checkbox
              checked={isDone}
              strikethroughOnChecked
              onCheckedChange={() => onToggleTaskDone(task.id)}
              aria-label={task.title}
              className="cedar-task-card__checkbox-only"
            />
            <button
              ref={titleBtnRef}
              type="button"
              className={cn(
                'cedar-task-card__title-btn',
                isDone && 'cedar-task-card__title-btn--done',
              )}
              onClick={() => onOpenTaskDetail(task.id)}
            >
              {task.title}
            </button>
          </div>
          <div className="cedar-task-row__end-controls">
            <div className="cedar-task-card__tools">
              <DeferredTaskMenu
                align="end"
                items={postponeMenuItems}
                renderTrigger={renderPostponeTrigger}
              />
              {isBoard ? (
                <DeferredTaskMenu
                  align="end"
                  items={moveMenuItems}
                  renderTrigger={renderMoveTrigger}
                />
              ) : (
                <IconButton
                  ref={addSubtaskBtnRef}
                  variant="ghost"
                  size="sm"
                  aria-label={`${copy.addSubtaskAction}: ${task.title}`}
                  icon={<Plus size={14} strokeWidth={1.5} />}
                  className="cedar-task-card__tool-btn"
                  onClick={() => onToggleInlineSubtask(task.id)}
                />
              )}
              <IconButton
                variant="ghost"
                size="sm"
                aria-label={`${copy.deleteTask}: ${task.title}`}
                icon={<Trash2 size={14} strokeWidth={1.5} />}
                className="cedar-task-card__tool-btn cedar-task-card__delete-btn"
                onClick={() => onDeleteTask(task.id)}
              />
            </div>

            {showSubtaskTree && hasSubtasks ? (
              <button
                type="button"
                className="cedar-task-row__chevron-btn cedar-pressable"
                aria-expanded={isSubtasksExpanded}
                data-expanded={isSubtasksExpanded ? 'true' : undefined}
                aria-label={`${copy.toggleSubtasks} (${completedSubtasks}/${task.subtasks.length})`}
                onClick={() => onToggleSubtasksVisibility(task.id)}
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
                onClick={() => onCycleTaskStatus(task)}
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

            {!showSubtaskTree && hasSubtasks ? (
              <span className="cedar-task-meta-item cedar-tabular">
                <ListChecks size={11} strokeWidth={1.5} aria-hidden="true" />
                <span>
                  {completedSubtasks}/{task.subtasks.length}
                </span>
              </span>
            ) : null}
          </div>
        ) : null}

        {showSubtaskTree && isAddingSubtask ? (
          <form
            className="cedar-task-card__inline-subtask"
            onSubmit={(event) => {
              event.preventDefault();
              const clean = inlineSubtaskText.trim();
              if (clean.length === 0) {
                return;
              }
              onSubmitInlineSubtask(task.id, clean);
              setInlineSubtaskText('');
              restoreInlineSubtaskFocus();
            }}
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
                  event.preventDefault();
                  event.stopPropagation();
                  setInlineSubtaskText('');
                  onCancelInlineSubtask(task.id);
                  restoreInlineSubtaskFocus();
                }
              }}
            />
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              disabled={!inlineSubtaskText.trim()}
            >
              {saveLabel}
            </Button>
          </form>
        ) : null}
      </article>

      {showSubtaskTree && hasSubtasks ? (
        <TaskSubtasksDisclosure
          open={isSubtasksExpanded}
          isReducedMotion={isReducedMotion}
          ariaLabel={copy.toggleSubtasks}
        >
          {task.subtasks.map((sub) => (
            <li key={sub.id} className="cedar-task-subtasks__item">
              <Checkbox
                checked={sub.completed}
                strikethroughOnChecked
                onCheckedChange={() => onToggleSubtask(task.id, sub.id)}
                label={sub.title}
                className="cedar-task-subtasks__checkbox"
              />
            </li>
          ))}
        </TaskSubtasksDisclosure>
      ) : null}
    </m.div>
  );
});

function TasksRouteView(): ReactNode {
  const { t, locale } = useI18n();
  const { user, isAuthenticated } = useAuthState();
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion = Boolean(reduceMotionConfig) || isReduceMotionPreferred();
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
    updateSubtask,
    reorderSubtasks,
    deleteSubtask,
    deleteTask: removeTask,
    reinsertTask,
    archiveTask: archiveTaskRaw,
    allTasks,
  } = useWorkspaceTasks(userId);

  const {
    items: inMindItems,
    addItem: addInMindItem,
    updateItem: updateInMindItem,
    scheduleToday: scheduleInMindToday,
    snoozeItem: snoozeInMindItem,
    completeItem: completeInMindItem,
    deleteItem: deleteInMindItem,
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
  const queryNudgeId = router?.query.get('nudge')?.trim() || null;
  const queryNew = router?.query.get('new')?.trim() || null;
  const handledTaskQueryRef = useRef<URLSearchParams | null>(null);
  const handledViewQueryRef = useRef<URLSearchParams | null>(null);
  const handledNudgeQueryRef = useRef<URLSearchParams | null>(null);
  const handledNewQueryRef = useRef<URLSearchParams | null>(null);

  const [viewMode, setViewMode] = useState<TasksViewMode>(() =>
    queryView === 'in_mind' || Boolean(queryNudgeId)
      ? 'in_mind'
      : queryView === 'board'
        ? 'board'
        : 'list',
  );
  const [highlightedInMindId, setHighlightedInMindId] = useState<string | null>(null);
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
  const [hasOpenedDetail, setHasOpenedDetail] = useState(false);

  const openTaskDetail = useCallback((taskId: string) => {
    setHasOpenedDetail(true);
    setSelectedTaskId(taskId);
  }, []);
  const [groupBy, setGroupBy] = useState<TasksGroupBy>('none');
  const [sortBy, setSortBy] = useState<TasksSortBy>('recent');
  const [filterStatus, setFilterStatus] = useState<TasksFilterValue>('all');
  const [dateScope, setDateScope] = useState<TasksDateScope>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showCompleted, setShowCompleted] = useState(true);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);

  const searchInputId = useId();
  const quickAddInputId = useId();
  const quickAddInputRef = useRef<HTMLInputElement | null>(null);
  const [quickAddDraft, setQuickAddDraft] = useState('');
  const quickAddCompositionEndAtRef = useRef<number | null>(null);

  const [collapsedTaskIds, setCollapsedTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const [addingSubtaskForId, setAddingSubtaskForId] = useState<string | null>(null);

  const [addingBoardColKey, setAddingBoardColKey] = useState<string | null>(null);
  const [boardQuickAddDraft, setBoardQuickAddDraft] = useState('');
  const boardQuickAddInputRef = useRef<HTMLInputElement | null>(null);
  const boardQuickAddCompositionEndAtRef = useRef<number | null>(null);

  const inMindInputId = useId();
  const inMindInputRef = useRef<HTMLInputElement | null>(null);
  const [inMindDraft, setInMindDraft] = useState('');
  const [editingInMindId, setEditingInMindId] = useState<string | null>(null);
  const [editingInMindTitle, setEditingInMindTitle] = useState('');
  const [editingInMindContext, setEditingInMindContext] = useState('');
  const editingInMindTitleRef = useRef<HTMLInputElement | null>(null);
  const lastCompositionEndAtRef = useRef<number | null>(null);
  const busyInMindIdsRef = useRef<Map<string, 'snooze' | 'terminal'>>(new Map());
  const [busyInMindIds, setBusyInMindIds] = useState<ReadonlyMap<string, 'snooze' | 'terminal'>>(
    () => new Map(),
  );

  useEffect(() => {
    if (addingBoardColKey === null) {
      return;
    }
    boardQuickAddInputRef.current?.focus();
  }, [addingBoardColKey]);

  useEffect(() => {
    if (editingInMindId === null) {
      return;
    }
    editingInMindTitleRef.current?.focus();
  }, [editingInMindId]);

  useEffect(() => {
    if (!router || handledViewQueryRef.current === router.query) {
      return;
    }
    handledViewQueryRef.current = router.query;
    if (queryView === 'in_mind' || Boolean(queryNudgeId)) {
      setViewMode('in_mind');
    } else if (queryView === 'board') {
      setViewMode('board');
    } else if (queryView === 'list') {
      setViewMode('list');
    }
  }, [queryNudgeId, queryView, router]);

  useEffect(() => {
    if (!router || !queryTaskId || handledTaskQueryRef.current === router.query) {
      return;
    }
    if (allTasks.some((item) => item.id === queryTaskId)) {
      handledTaskQueryRef.current = router.query;
      openTaskDetail(queryTaskId);
    }
  }, [allTasks, openTaskDetail, queryTaskId, router]);

  useEffect(() => {
    if (!router || queryNew !== '1' || handledNewQueryRef.current === router.query) {
      return;
    }
    handledNewQueryRef.current = router.query;
    setActiveDock('create');
    const nextQuery = new URLSearchParams(router.query);
    nextQuery.delete('new');
    router.replace('/tasks', nextQuery.size > 0 ? { query: nextQuery } : undefined);
  }, [queryNew, router]);

  useEffect(() => {
    if (!router || !queryNudgeId || handledNudgeQueryRef.current === router.query) {
      return;
    }
    const matched = inMindItems.find((item) => item.id === queryNudgeId);
    if (matched) {
      handledNudgeQueryRef.current = router.query;
      setViewMode('in_mind');
      setHighlightedInMindId(matched.id);
    }
  }, [inMindItems, queryNudgeId, router]);

  useEffect(() => {
    if (viewMode !== 'in_mind' || !highlightedInMindId) {
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      const container = tasksMainRef.current;
      if (!container) {
        return;
      }
      const cards = container.querySelectorAll<HTMLElement>('[data-in-mind-id]');
      const cardEl = Array.from(cards).find((el) => el.dataset.inMindId === highlightedInMindId);
      if (cardEl && typeof cardEl.scrollIntoView === 'function') {
        cardEl.scrollIntoView({
          behavior: isReducedMotion ? 'auto' : 'smooth',
          block: 'center',
        });
      }
    });
    const clearTimer = window.setTimeout(() => {
      setHighlightedInMindId((current) => (current === highlightedInMindId ? null : current));
    }, IN_MIND_HIGHLIGHT_DURATION_MS);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(clearTimer);
    };
  }, [highlightedInMindId, isReducedMotion, viewMode]);

  const switchViewMode = useCallback(
    (nextMode: TasksViewMode) => {
      setViewMode(nextMode);
      if (nextMode !== 'in_mind') {
        setHighlightedInMindId(null);
      }
      if (
        router &&
        nextMode !== 'in_mind' &&
        (router.query.get('view') === 'in_mind' || router.query.has('nudge'))
      ) {
        const nextQuery = new URLSearchParams(router.query);
        nextQuery.delete('view');
        nextQuery.delete('nudge');
        handledViewQueryRef.current = null;
        handledNudgeQueryRef.current = null;
        router.replace('/tasks', nextQuery.size > 0 ? { query: nextQuery } : undefined);
      }
    },
    [router],
  );

  const submitQuickAddDraft = useCallback(() => {
    const cleanTitle = quickAddDraft.trim();
    if (cleanTitle.length === 0) {
      return;
    }
    const created = addTask({ title: cleanTitle });
    if (created) {
      setQuickAddDraft('');
    }
  }, [addTask, quickAddDraft]);

  const handleQuickAddSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      submitQuickAddDraft();
    },
    [submitQuickAddDraft],
  );

  const handleQuickAddKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== 'Enter') {
        return;
      }
      event.preventDefault();
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      if (
        quickAddCompositionEndAtRef.current !== null &&
        Math.abs(event.timeStamp - quickAddCompositionEndAtRef.current) < 50
      ) {
        return;
      }
      submitQuickAddDraft();
    },
    [submitQuickAddDraft],
  );

  const toggleSubtasksVisibility = useCallback((taskId: string) => {
    setCollapsedTaskIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) {
        next.delete(taskId);
      } else {
        next.add(taskId);
      }
      return next;
    });
  }, []);

  const handleToggleInlineSubtask = useCallback((taskId: string) => {
    setAddingSubtaskForId((current) => (current === taskId ? null : taskId));
  }, []);

  const handleCancelInlineSubtask = useCallback((taskId: string) => {
    setAddingSubtaskForId((current) => (current === taskId ? null : current));
  }, []);

  const handleSubmitInlineSubtask = useCallback(
    (taskId: string, cleanTitle: string) => {
      addSubtask(taskId, cleanTitle);
      setAddingSubtaskForId(null);
      setCollapsedTaskIds((prev) => {
        if (!prev.has(taskId)) {
          return prev;
        }
        const next = new Set(prev);
        next.delete(taskId);
        return next;
      });
    },
    [addSubtask],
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

  const runInMindAction = useCallback(
    async (itemId: string, kind: 'snooze' | 'terminal', work: () => Promise<void>) => {
      const activeKind = busyInMindIdsRef.current.get(itemId);
      if (activeKind === 'terminal' || (kind === 'snooze' && activeKind === 'snooze')) {
        return;
      }
      busyInMindIdsRef.current.set(itemId, kind);
      setBusyInMindIds(new Map(busyInMindIdsRef.current));
      try {
        await work();
      } finally {
        if (busyInMindIdsRef.current.get(itemId) === kind) {
          busyInMindIdsRef.current.delete(itemId);
          setBusyInMindIds(new Map(busyInMindIdsRef.current));
        }
      }
    },
    [],
  );

  const handleScheduleInMindToday = useCallback(
    (item: WorkspaceInMindItem) => {
      void runInMindAction(item.id, 'terminal', async () => {
        const remoteTaskId = await scheduleInMindToday(item.id);
        const optimisticTask =
          remoteTaskId === null
            ? addTask({
                title: item.title,
                description: item.context ?? null,
                noteId: item.sourceNoteId ?? null,
                sourceQuote: item.sourceQuote ?? null,
                dueLabel: locale === 'en' ? 'Today' : 'Hoy',
                localOnly: isAuthenticated,
              })
            : null;
        const createdTaskId = remoteTaskId ?? optimisticTask?.id ?? null;

        notify({
          tone: 'success',
          title: locale === 'en' ? 'Scheduled for today' : 'Agendado para hoy',
          action: {
            label: locale === 'en' ? 'Undo' : 'Deshacer',
            onClick: () => {
              if (createdTaskId) {
                removeTask(createdTaskId);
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
      });
    },
    [
      addInMindItem,
      addTask,
      isAuthenticated,
      locale,
      notify,
      removeTask,
      runInMindAction,
      scheduleInMindToday,
    ],
  );

  const handleSnoozeInMind = useCallback(
    (item: WorkspaceInMindItem, days: 1 | 3 | 7 = 3) => {
      void runInMindAction(item.id, 'snooze', async () => {
        await snoozeInMindItem(item.id, days);
        const title =
          days === 1
            ? locale === 'en'
              ? 'Snoozed for 1 day'
              : 'Pospuesto 1 día'
            : days === 7
              ? locale === 'en'
                ? 'Snoozed for 1 week'
                : 'Pospuesto 1 semana'
              : locale === 'en'
                ? 'Snoozed for 3 days'
                : 'Pospuesto 3 días';
        notify({
          tone: 'neutral',
          title,
        });
      });
    },
    [locale, notify, runInMindAction, snoozeInMindItem],
  );

  const handleCompleteInMind = useCallback(
    (item: WorkspaceInMindItem) => {
      void runInMindAction(item.id, 'terminal', async () => {
        await completeInMindItem(item.id);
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
      });
    },
    [addInMindItem, completeInMindItem, locale, notify, runInMindAction],
  );

  const handleDeleteInMind = useCallback(
    (item: WorkspaceInMindItem) => {
      void runInMindAction(item.id, 'terminal', async () => {
        if (editingInMindId === item.id) {
          setEditingInMindId(null);
        }
        await deleteInMindItem(item.id);
        notify({
          tone: 'neutral',
          title: locale === 'en' ? 'Removed from In mind' : 'Eliminado de En mente',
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
      });
    },
    [addInMindItem, deleteInMindItem, editingInMindId, locale, notify, runInMindAction],
  );

  const startEditingInMind = useCallback((item: WorkspaceInMindItem) => {
    setEditingInMindId(item.id);
    setEditingInMindTitle(item.title);
    setEditingInMindContext(item.context ?? '');
  }, []);

  const cancelEditingInMind = useCallback((itemId: string) => {
    setEditingInMindId(null);
    setEditingInMindTitle('');
    setEditingInMindContext('');
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const container = tasksMainRef.current;
        const cards = container?.querySelectorAll<HTMLElement>('[data-in-mind-id]');
        const card = cards ? Array.from(cards).find((el) => el.dataset.inMindId === itemId) : null;
        card?.querySelector<HTMLButtonElement>('.cedar-in-mind-card__edit-btn')?.focus();
      });
    }
  }, []);

  const submitEditingInMind = useCallback(
    (event: FormEvent<HTMLFormElement>, item: WorkspaceInMindItem) => {
      event.preventDefault();
      const cleanTitle = editingInMindTitle.trim();
      if (cleanTitle.length === 0) {
        return;
      }
      const cleanContext = editingInMindContext.trim() || null;
      void updateInMindItem(item.id, { title: cleanTitle, context: cleanContext });
      setEditingInMindId(null);
      setEditingInMindTitle('');
      setEditingInMindContext('');
    },
    [editingInMindContext, editingInMindTitle, updateInMindItem],
  );

  const handleOpenInMindSourceNote = useCallback(
    (event: ReactMouseEvent<HTMLAnchorElement>, sourceNoteId: string) => {
      if (isModifiedNavigationClick(event) || !router) {
        return;
      }
      event.preventDefault();
      router.push('/notes', { query: { note: sourceNoteId } });
    },
    [router],
  );

  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);

  const selectedTask = useMemo(
    () => (selectedTaskId ? (allTasks.find((item) => item.id === selectedTaskId) ?? null) : null),
    [allTasks, selectedTaskId],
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
            snoozeGroupLabel: 'Snooze reminder',
            snooze1Day: 'Snooze 1 day',
            snooze3Days: 'Snooze 3 days',
            snooze7Days: 'Snooze 1 week',
            snooze1DayShort: '1d',
            snooze3DaysShort: '3d',
            snooze7DaysShort: '1w',
            editInMind: 'Edit item',
            deleteInMind: 'Delete item',
            inMindTitleLabel: 'Title',
            inMindContextLabel: 'Context',
            inMindContextPlaceholder: 'Add context…',
            cancel: 'Cancel',
            viewSourceNote: 'View source note',
            markDone: 'Done',
            quickAddPlaceholder: 'Add a task…',
            quickAddSubmit: 'Add',
            addTaskInColumn: 'Add task',
            archiveCompleted: 'Archive completed',
            addSubtaskAction: 'Add subtask',
            subtaskPlaceholder: 'New subtask…',
            toggleSubtasks: 'Show or hide subtasks',
            moveTo: 'Move to…',
            dateScopeGroupLabel: 'Filter tasks by date',
            scopeAll: 'All',
            scopeOverdue: 'Overdue',
            scopeToday: 'Today',
            scopeUpcoming: 'Upcoming',
            searchPlaceholder: 'Search tasks…',
            clearSearch: 'Clear search',
            postponeTask: 'Postpone task',
            postponeThisAfternoon: 'This afternoon',
            postponeTomorrow: 'Tomorrow',
            postponeNextWeek: 'Next week',
            postponeNextWeekHint: 'Mon 09:00',
            postponedThisAfternoon: 'Postponed to this afternoon',
            postponedTomorrow: 'Postponed to tomorrow',
            postponedNextWeek: 'Postponed to next week',
            undo: 'Undo',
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
            snoozeGroupLabel: 'Posponer recordatorio',
            snooze1Day: 'Posponer 1 día',
            snooze3Days: 'Posponer 3 días',
            snooze7Days: 'Posponer 1 semana',
            snooze1DayShort: '1d',
            snooze3DaysShort: '3d',
            snooze7DaysShort: '1 sem',
            editInMind: 'Editar elemento',
            deleteInMind: 'Eliminar elemento',
            inMindTitleLabel: 'Título',
            inMindContextLabel: 'Contexto',
            inMindContextPlaceholder: 'Añade contexto…',
            cancel: 'Cancelar',
            viewSourceNote: 'Ver nota de origen',
            markDone: 'Listo',
            quickAddPlaceholder: 'Añadir una tarea…',
            quickAddSubmit: 'Añadir',
            addTaskInColumn: 'Añadir tarea',
            archiveCompleted: 'Archivar completadas',
            addSubtaskAction: 'Añadir subtarea',
            subtaskPlaceholder: 'Nueva subtarea…',
            toggleSubtasks: 'Mostrar u ocultar subtareas',
            moveTo: 'Mover a…',
            dateScopeGroupLabel: 'Filtrar tareas por fecha',
            scopeAll: 'Todas',
            scopeOverdue: 'Vencidas',
            scopeToday: 'Hoy',
            scopeUpcoming: 'Próximas',
            searchPlaceholder: 'Buscar tareas…',
            clearSearch: 'Limpiar búsqueda',
            postponeTask: 'Posponer tarea',
            postponeThisAfternoon: 'Esta tarde',
            postponeTomorrow: 'Mañana',
            postponeNextWeek: 'Próxima semana',
            postponeNextWeekHint: 'Lun 09:00',
            postponedThisAfternoon: 'Pospuesta para esta tarde',
            postponedTomorrow: 'Pospuesta para mañana',
            postponedNextWeek: 'Pospuesta para la próxima semana',
            undo: 'Deshacer',
          },
    [locale],
  );

  const normalizedSearch = useMemo(() => normalizeSearchText(searchQuery), [searchQuery]);

  const baseFilteredTasks = useMemo(() => {
    return tasks.filter((item) => {
      if (!showCompleted && item.status === 'done') {
        return false;
      }
      if (filterStatus === 'pending' && item.status !== 'pending') {
        return false;
      }
      if (filterStatus === 'in_progress' && item.status !== 'in_progress') {
        return false;
      }
      if (filterStatus === 'done' && item.status !== 'done') {
        return false;
      }
      if (normalizedSearch.length > 0) {
        const haystack = normalizeSearchText(
          [
            item.title,
            item.description ?? '',
            item.tag ?? '',
            item.dueLabel ?? '',
            ...item.subtasks.map((sub) => sub.title),
          ].join(' '),
        );
        if (!haystack.includes(normalizedSearch)) {
          return false;
        }
      }
      return true;
    });
  }, [filterStatus, normalizedSearch, showCompleted, tasks]);

  const dateScopeCounts = useMemo<TaskDateScopeCounts>(() => {
    let overdue = 0;
    let today = 0;
    let upcoming = 0;
    for (const task of baseFilteredTasks) {
      const bucket = classifyTaskDateScope(task);
      if (bucket === 'overdue') {
        overdue += 1;
      } else if (bucket === 'today') {
        today += 1;
      } else if (bucket === 'upcoming') {
        upcoming += 1;
      }
    }
    return {
      all: baseFilteredTasks.length,
      overdue,
      today,
      upcoming,
    };
  }, [baseFilteredTasks]);

  const filteredTasks = useMemo(() => {
    const filtered = baseFilteredTasks.filter((item) => matchesTaskDateScope(item, dateScope));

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
        const aDue = getTaskDueTimestamp(a);
        const bDue = getTaskDueTimestamp(b);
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
  }, [baseFilteredTasks, dateScope, locale, sortBy]);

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

  const moveTaskToColumn = useCallback(
    (taskId: string, colKey: string) => {
      if (boardGroupMode === 'status') {
        updateTaskStatus(taskId, colKey as WorkspaceTaskStatus);
      } else if (boardGroupMode === 'priority') {
        updateTask(taskId, {
          priority: colKey === 'none' ? null : (colKey as WorkspaceTaskPriority),
        });
      } else if (boardGroupMode === 'tag') {
        const targetCol = kanbanColumns.find((col) => col.key === colKey);
        updateTask(taskId, {
          tag: colKey === '__none__' ? null : (targetCol?.label ?? null),
        });
      }
    },
    [boardGroupMode, kanbanColumns, updateTask, updateTaskStatus],
  );

  const handleDropOnColumn = useCallback(
    (event: DragEvent<HTMLElement>, colKey: string) => {
      event.preventDefault();
      const droppedId = event.dataTransfer.getData('text/plain') || draggedTaskId;
      if (droppedId) {
        moveTaskToColumn(droppedId, colKey);
      }
      setDraggedTaskId(null);
      setDragOverCol(null);
    },
    [draggedTaskId, moveTaskToColumn],
  );

  const handleDragStartTask = useCallback((taskId: string, event: DragEvent<HTMLElement>) => {
    setDraggedTaskId(taskId);
    event.dataTransfer.setData('text/plain', taskId);
    event.dataTransfer.effectAllowed = 'move';
  }, []);

  const handleDragEndTask = useCallback(() => {
    setDraggedTaskId(null);
    setDragOverCol(null);
  }, []);

  const cycleTaskStatus = useCallback(
    (task: WorkspaceTaskItem) => {
      const next: WorkspaceTaskStatus =
        task.status === 'pending'
          ? 'in_progress'
          : task.status === 'in_progress'
            ? 'done'
            : 'pending';
      updateTaskStatus(task.id, next);
    },
    [updateTaskStatus],
  );

  const handleArchiveCompleted = useCallback(() => {
    const completedIds = tasks.filter((task) => task.status === 'done').map((task) => task.id);
    if (completedIds.length === 0) {
      return;
    }
    for (const id of completedIds) {
      archiveTaskRaw(id);
    }
    const count = completedIds.length;
    const title =
      locale === 'en'
        ? count === 1
          ? '1 completed task archived'
          : `${count} completed tasks archived`
        : count === 1
          ? '1 tarea completada archivada'
          : `${count} tareas completadas archivadas`;
    notify({
      tone: 'neutral',
      title,
      action: {
        label: copy.undo,
        onClick: () => {
          for (const id of completedIds) {
            restoreTask(id);
          }
        },
      },
    });
  }, [archiveTaskRaw, copy.undo, locale, notify, restoreTask, tasks]);

  const submitBoardColumnQuickAdd = useCallback(
    (col: KanbanColumnSpec) => {
      const cleanTitle = boardQuickAddDraft.trim();
      if (cleanTitle.length === 0) {
        return;
      }
      let input: CreateWorkspaceTaskInput;
      if (boardGroupMode === 'status') {
        input = { title: cleanTitle, status: col.key as WorkspaceTaskStatus };
      } else if (boardGroupMode === 'priority') {
        input = {
          title: cleanTitle,
          priority: col.key === 'none' ? null : (col.key as WorkspaceTaskPriority),
        };
      } else {
        input = {
          title: cleanTitle,
          tag: col.key === '__none__' ? null : col.label,
        };
      }
      const created = addTask(input);
      if (created) {
        setBoardQuickAddDraft('');
      }
    },
    [addTask, boardGroupMode, boardQuickAddDraft],
  );

  const closeBoardColumnQuickAdd = useCallback((colKey: string) => {
    setAddingBoardColKey(null);
    setBoardQuickAddDraft('');
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const container = tasksMainRef.current;
        const buttons = container?.querySelectorAll<HTMLButtonElement>('[data-board-add-col]');
        const trigger = buttons
          ? Array.from(buttons).find((btn) => btn.dataset.boardAddCol === colKey)
          : null;
        trigger?.focus({ preventScroll: true });
      });
    }
  }, []);

  const resetFilters = useCallback(() => {
    setGroupBy('none');
    setSortBy('recent');
    setFilterStatus('all');
    setDateScope('all');
    setSearchQuery('');
    setShowCompleted(true);
  }, []);

  const hasCustomFilters =
    !showCompleted ||
    sortBy !== 'recent' ||
    groupBy !== 'none' ||
    filterStatus !== 'all' ||
    dateScope !== 'all' ||
    normalizedSearch.length > 0;

  const handlePostponeTask = useCallback(
    (task: WorkspaceTaskItem, preset: QuickPostponePreset, precomputed?: QuickPostponeResult) => {
      const previousDue = {
        dueLabel: task.dueLabel ?? null,
        dueTime: task.dueTime ?? null,
      };
      const target = precomputed ?? computeQuickPostponeTarget(preset, locale);
      updateTask(task.id, {
        dueLabel: target.dueLabel,
        dueTime: target.dueTime,
      });
      const toastTitle =
        preset === 'this_afternoon'
          ? copy.postponedThisAfternoon
          : preset === 'tomorrow'
            ? copy.postponedTomorrow
            : copy.postponedNextWeek;
      notify({
        tone: 'neutral',
        title: toastTitle,
        action: {
          label: copy.undo,
          onClick: () => updateTask(task.id, previousDue),
        },
      });
    },
    [
      copy.postponedNextWeek,
      copy.postponedThisAfternoon,
      copy.postponedTomorrow,
      copy.undo,
      locale,
      notify,
      updateTask,
    ],
  );

  const visibleTaskIds = useMemo<readonly string[]>(() => {
    if (viewMode === 'in_mind') {
      return [];
    }
    if (viewMode === 'board') {
      return kanbanColumns.flatMap((col) => col.tasks.map((task) => task.id));
    }
    return groupedListTasks.flatMap((group) => group.items.map((task) => task.id));
  }, [groupedListTasks, kanbanColumns, viewMode]);

  useEffect(() => {
    if (activeTaskId !== null && !visibleTaskIds.includes(activeTaskId)) {
      setActiveTaskId(null);
    }
  }, [activeTaskId, visibleTaskIds]);

  const focusTaskById = useCallback((taskId: string) => {
    setActiveTaskId(taskId);
    const container = tasksMainRef.current;
    if (!container) {
      return;
    }
    const articles = container.querySelectorAll<HTMLElement>('[data-task-morph-id]');
    const article = Array.from(articles).find((el) => el.dataset.taskMorphId === taskId);
    if (!article) {
      return;
    }
    const titleBtn = article.querySelector<HTMLElement>('.cedar-task-card__title-btn');
    titleBtn?.focus();
    if (typeof article.scrollIntoView === 'function') {
      article.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  }, []);

  // Workspace keyboard shortcuts: N (quick-add), 1/2/3 (List/Board/In mind), J/K (or ↑/↓), X (toggle done)
  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      if (
        isEditableElement(event.target) ||
        activeDock !== null ||
        selectedTaskId !== null ||
        hasOpenModalOrMenu()
      ) {
        return;
      }

      if (event.key === '1') {
        event.preventDefault();
        switchViewMode('list');
        return;
      }
      if (event.key === '2') {
        event.preventDefault();
        switchViewMode('board');
        return;
      }
      if (event.key === '3') {
        event.preventDefault();
        switchViewMode('in_mind');
        return;
      }

      const lower = event.key.toLowerCase();
      if (lower === 'n' && !event.shiftKey) {
        event.preventDefault();
        if (viewMode === 'in_mind') {
          inMindInputRef.current?.focus();
        } else if (viewMode === 'list') {
          quickAddInputRef.current?.focus();
        } else {
          const firstCol = kanbanColumns[0];
          if (tasks.length > 0 && filteredTasks.length > 0 && firstCol) {
            setAddingBoardColKey(firstCol.key);
            setBoardQuickAddDraft('');
          } else {
            setActiveDock('create');
          }
        }
        return;
      }

      if (viewMode === 'in_mind' || visibleTaskIds.length === 0) {
        return;
      }

      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const focusedTaskArticle = activeEl?.closest<HTMLElement>('[data-task-morph-id]') ?? null;
      const focusedTaskId = focusedTaskArticle?.dataset.taskMorphId ?? null;
      const isFocusInsideTaskList = Boolean(
        activeEl?.closest('[data-testid="tasks-list-view"], [data-testid="tasks-kanban-board"]'),
      );

      const currentTaskId =
        focusedTaskId && visibleTaskIds.includes(focusedTaskId) ? focusedTaskId : activeTaskId;
      const currentIdx = currentTaskId ? visibleTaskIds.indexOf(currentTaskId) : -1;

      if (
        (lower === 'j' && !event.shiftKey) ||
        (event.key === 'ArrowDown' && isFocusInsideTaskList)
      ) {
        event.preventDefault();
        const nextIdx = currentIdx === -1 ? 0 : Math.min(visibleTaskIds.length - 1, currentIdx + 1);
        const nextId = visibleTaskIds[nextIdx];
        if (nextId) {
          focusTaskById(nextId);
        }
        return;
      }

      if (
        (lower === 'k' && !event.shiftKey) ||
        (event.key === 'ArrowUp' && isFocusInsideTaskList)
      ) {
        event.preventDefault();
        const nextIdx = currentIdx === -1 ? visibleTaskIds.length - 1 : Math.max(0, currentIdx - 1);
        const nextId = visibleTaskIds[nextIdx];
        if (nextId) {
          focusTaskById(nextId);
        }
        return;
      }

      if (lower === 'x' && !event.shiftKey && currentTaskId) {
        event.preventDefault();
        toggleTaskDone(currentTaskId);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activeDock,
    activeTaskId,
    filteredTasks.length,
    focusTaskById,
    kanbanColumns,
    selectedTaskId,
    switchViewMode,
    tasks.length,
    toggleTaskDone,
    viewMode,
    visibleTaskIds,
  ]);

  const groupModeLabel =
    boardGroupMode === 'priority'
      ? copy.groupByPriority
      : boardGroupMode === 'tag'
        ? copy.groupByTag
        : copy.groupByStatus;

  const boardGroupMenuItems = useMemo<readonly TaskRowMenuItem[]>(
    () => [
      {
        key: 'status',
        label: copy.groupByStatus,
        selected: boardGroupMode === 'status',
        onSelect: () => setBoardGroupMode('status'),
      },
      {
        key: 'priority',
        label: copy.groupByPriority,
        selected: boardGroupMode === 'priority',
        onSelect: () => setBoardGroupMode('priority'),
      },
      {
        key: 'tag',
        label: copy.groupByTag,
        selected: boardGroupMode === 'tag',
        onSelect: () => setBoardGroupMode('tag'),
      },
    ],
    [boardGroupMode, copy.groupByPriority, copy.groupByStatus, copy.groupByTag],
  );

  const renderBoardGroupTrigger = useCallback(
    (handlers: DeferredMenuTriggerHandlers) => (
      <button
        type="button"
        aria-label={copy.groupMenuLabel}
        className="cedar-route-view__group-trigger cedar-pressable"
        {...handlers}
      >
        <Layers size={14} strokeWidth={1.5} aria-hidden="true" />
        <span>{groupModeLabel}</span>
        <ChevronDown size={13} strokeWidth={1.5} aria-hidden="true" />
      </button>
    ),
    [copy.groupMenuLabel, groupModeLabel],
  );

  const boardMoveOptions = useMemo<readonly BoardColumnOption[]>(() => {
    if (boardGroupMode === 'status') {
      return copy.columns.map((col) => ({ key: col.status, label: col.label }));
    }
    if (boardGroupMode === 'priority') {
      return [
        { key: 'high', label: copy.priorityHigh },
        { key: 'medium', label: copy.priorityMedium },
        { key: 'low', label: copy.priorityLow },
        { key: 'none', label: copy.noPriority },
      ];
    }
    return kanbanColumns.map((col) => ({ key: col.key, label: col.label }));
  }, [
    boardGroupMode,
    copy.columns,
    copy.noPriority,
    copy.priorityHigh,
    copy.priorityLow,
    copy.priorityMedium,
    kanbanColumns,
  ]);

  const afternoonDueTime = useMemo(
    () => computeQuickPostponeTarget('this_afternoon', locale).dueTime,
    [locale],
  );

  const saveLabel = t('common.save');

  const resolveTaskColumnKey = (task: WorkspaceTaskItem): string =>
    boardGroupMode === 'status'
      ? task.status
      : boardGroupMode === 'priority'
        ? (task.priority ?? 'none')
        : (task.tag?.toLowerCase() ?? '__none__');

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
              <DeferredTaskMenu
                align="end"
                items={boardGroupMenuItems}
                renderTrigger={renderBoardGroupTrigger}
              />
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

        {viewMode !== 'in_mind' ? (
          <div className="cedar-tasks-filterbar">
            <fieldset
              aria-label={copy.dateScopeGroupLabel}
              data-testid="tasks-date-scope-group"
              className="cedar-tasks-scope-group"
            >
              {(
                [
                  { value: 'all' as const, label: copy.scopeAll, count: dateScopeCounts.all },
                  {
                    value: 'overdue' as const,
                    label: copy.scopeOverdue,
                    count: dateScopeCounts.overdue,
                  },
                  {
                    value: 'today' as const,
                    label: copy.scopeToday,
                    count: dateScopeCounts.today,
                  },
                  {
                    value: 'upcoming' as const,
                    label: copy.scopeUpcoming,
                    count: dateScopeCounts.upcoming,
                  },
                ] as const
              ).map((scope) => {
                const isSelected = dateScope === scope.value;
                return (
                  <button
                    key={scope.value}
                    type="button"
                    aria-pressed={isSelected}
                    data-scope={scope.value}
                    data-active={isSelected ? 'true' : undefined}
                    className="cedar-tasks-scope-pill cedar-pressable"
                    onClick={() => setDateScope(scope.value)}
                  >
                    <span>{scope.label}</span>
                    <span className="cedar-tasks-scope-pill__count cedar-tabular">
                      {scope.count}
                    </span>
                  </button>
                );
              })}
            </fieldset>

            <div className="cedar-tasks-filterbar__end">
              {counts.done > 0 ? (
                <button
                  type="button"
                  data-testid="tasks-archive-completed-btn"
                  className="cedar-tasks-archive-done-btn cedar-pressable"
                  onClick={handleArchiveCompleted}
                >
                  <Archive size={13} strokeWidth={1.5} aria-hidden="true" />
                  <span>{copy.archiveCompleted}</span>
                </button>
              ) : null}

              <div className="cedar-tasks-search">
                <label htmlFor={searchInputId} className="sr-only">
                  {copy.searchPlaceholder}
                </label>
                <span className="cedar-tasks-search__icon" aria-hidden="true">
                  <Search size={14} strokeWidth={1.5} />
                </span>
                <input
                  id={searchInputId}
                  type="search"
                  autoComplete="off"
                  enterKeyHint="search"
                  placeholder={copy.searchPlaceholder}
                  value={searchQuery}
                  className="cedar-tasks-search__input"
                  onChange={(event) => setSearchQuery(event.currentTarget.value)}
                />
                {searchQuery.length > 0 ? (
                  <button
                    type="button"
                    aria-label={copy.clearSearch}
                    className="cedar-tasks-search__clear"
                    onClick={() => setSearchQuery('')}
                  >
                    <X size={13} strokeWidth={1.6} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        <div className="cedar-tasks-layout__content cedar-scroll-contain">
          {viewMode === 'in_mind' ? (
            <m.div
              key="view-in-mind"
              className="cedar-in-mind-view"
              data-testid="tasks-in-mind-view"
              initial={isReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6, filter: 'blur(4px)' }}
              animate={
                isReducedMotion
                  ? { opacity: 1, transition: { duration: 0.12 } }
                  : {
                      opacity: 1,
                      y: 0,
                      filter: 'blur(0px)',
                      transition: { duration: 0.24, ease: liquidMorphEase },
                    }
              }
            >
              <form className="cedar-in-mind-capture" onSubmit={handleInMindSubmit}>
                <label htmlFor={inMindInputId} className="sr-only">
                  {copy.inMindPlaceholder}
                </label>
                <span className="cedar-in-mind-capture__icon" aria-hidden="true">
                  <Lightbulb size={16} strokeWidth={1.5} />
                </span>
                <input
                  ref={inMindInputRef}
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
                    {inMindItems.map((item) => {
                      const nudgeHint = formatInMindNudgeHint(item, locale);
                      const busyKind = busyInMindIds.get(item.id);
                      const isTerminalBusy = busyKind === 'terminal';
                      const isHighlighted = highlightedInMindId === item.id;
                      const isEditing = editingInMindId === item.id;
                      const sourceNoteId = item.sourceNoteId?.trim() || null;
                      const sourceNoteHref = sourceNoteId
                        ? `/notes?note=${encodeURIComponent(sourceNoteId)}`
                        : null;

                      return (
                        <m.li
                          key={item.id}
                          className="cedar-task-motion-wrap"
                          {...(isReducedMotion ? {} : morphListItemMotion)}
                        >
                          <article
                            data-in-mind-id={item.id}
                            data-status={item.status}
                            data-highlighted={isHighlighted ? 'true' : undefined}
                            className={cn(
                              'cedar-in-mind-card',
                              isHighlighted && 'cedar-in-mind-card--highlighted',
                            )}
                          >
                            {isEditing ? (
                              <form
                                className="cedar-in-mind-card__edit-form"
                                onSubmit={(event) => submitEditingInMind(event, item)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Escape') {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    cancelEditingInMind(item.id);
                                  }
                                }}
                              >
                                <input
                                  ref={editingInMindTitleRef}
                                  type="text"
                                  autoComplete="off"
                                  enterKeyHint="next"
                                  aria-label={copy.inMindTitleLabel}
                                  placeholder={copy.inMindTitleLabel}
                                  value={editingInMindTitle}
                                  className="cedar-in-mind-card__edit-input"
                                  onChange={(event) =>
                                    setEditingInMindTitle(event.currentTarget.value)
                                  }
                                />
                                <textarea
                                  rows={2}
                                  autoComplete="off"
                                  aria-label={copy.inMindContextLabel}
                                  placeholder={copy.inMindContextPlaceholder}
                                  value={editingInMindContext}
                                  className="cedar-in-mind-card__edit-textarea"
                                  onChange={(event) =>
                                    setEditingInMindContext(event.currentTarget.value)
                                  }
                                />
                                <div className="cedar-in-mind-card__edit-actions">
                                  <button
                                    type="button"
                                    className="cedar-in-mind-card__action cedar-pressable"
                                    onClick={() => cancelEditingInMind(item.id)}
                                  >
                                    {copy.cancel}
                                  </button>
                                  <button
                                    type="submit"
                                    disabled={!editingInMindTitle.trim()}
                                    className="cedar-in-mind-card__action cedar-in-mind-card__action--primary cedar-pressable"
                                  >
                                    {copy.inMindSave}
                                  </button>
                                </div>
                              </form>
                            ) : (
                              <>
                                <div className="cedar-in-mind-card__head">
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
                                          <span
                                            className="cedar-in-mind-card__sep"
                                            aria-hidden="true"
                                          >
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
                                    {sourceNoteHref && sourceNoteId ? (
                                      <a
                                        href={sourceNoteHref}
                                        className="cedar-in-mind-card__source-link cedar-pressable"
                                        onClick={(event) =>
                                          handleOpenInMindSourceNote(event, sourceNoteId)
                                        }
                                      >
                                        <FileText size={12} strokeWidth={1.5} aria-hidden="true" />
                                        <span>{copy.viewSourceNote}</span>
                                        <ArrowUpRight
                                          size={12}
                                          strokeWidth={1.5}
                                          aria-hidden="true"
                                        />
                                      </a>
                                    ) : null}
                                  </div>

                                  <div className="cedar-in-mind-card__tools">
                                    <IconButton
                                      variant="ghost"
                                      size="sm"
                                      disabled={isTerminalBusy}
                                      aria-label={`${copy.editInMind}: ${item.title}`}
                                      title={copy.editInMind}
                                      icon={<Pencil size={14} strokeWidth={1.5} />}
                                      className="cedar-task-card__tool-btn cedar-in-mind-card__edit-btn"
                                      onClick={() => startEditingInMind(item)}
                                    />
                                    <IconButton
                                      variant="ghost"
                                      size="sm"
                                      disabled={isTerminalBusy}
                                      aria-label={`${copy.deleteInMind}: ${item.title}`}
                                      title={copy.deleteInMind}
                                      icon={<Trash2 size={14} strokeWidth={1.5} />}
                                      className="cedar-task-card__tool-btn cedar-in-mind-card__delete-btn"
                                      onClick={() => handleDeleteInMind(item)}
                                    />
                                  </div>
                                </div>

                                <div className="cedar-in-mind-card__actions">
                                  <button
                                    type="button"
                                    disabled={isTerminalBusy}
                                    className="cedar-in-mind-card__action cedar-in-mind-card__action--primary cedar-pressable"
                                    onClick={() => handleScheduleInMindToday(item)}
                                  >
                                    <Calendar size={13} strokeWidth={1.5} aria-hidden="true" />
                                    <span>{copy.scheduleToday}</span>
                                  </button>

                                  <fieldset
                                    aria-label={copy.snoozeGroupLabel}
                                    className="cedar-in-mind-card__snooze-strip"
                                  >
                                    <span
                                      className="cedar-in-mind-card__snooze-icon"
                                      aria-hidden="true"
                                    >
                                      <Clock size={12} strokeWidth={1.5} />
                                    </span>
                                    {(
                                      [
                                        [1, copy.snooze1DayShort, copy.snooze1Day],
                                        [3, copy.snooze3DaysShort, copy.snooze3Days],
                                        [7, copy.snooze7DaysShort, copy.snooze7Days],
                                      ] as const
                                    ).map(([days, shortLabel, ariaLabel]) => (
                                      <button
                                        key={days}
                                        type="button"
                                        disabled={busyKind !== undefined}
                                        aria-label={ariaLabel}
                                        title={ariaLabel}
                                        data-active={
                                          item.status === 'snoozed' &&
                                          item.nudgeIntervalDays === days
                                            ? 'true'
                                            : undefined
                                        }
                                        className="cedar-in-mind-card__snooze-option cedar-tabular cedar-pressable"
                                        onClick={() => handleSnoozeInMind(item, days)}
                                      >
                                        {shortLabel}
                                      </button>
                                    ))}
                                  </fieldset>

                                  <button
                                    type="button"
                                    disabled={isTerminalBusy}
                                    className="cedar-in-mind-card__action cedar-pressable"
                                    onClick={() => handleCompleteInMind(item)}
                                  >
                                    <Check size={13} strokeWidth={1.5} aria-hidden="true" />
                                    <span>{copy.markDone}</span>
                                  </button>
                                </div>
                              </>
                            )}
                          </article>
                        </m.li>
                      );
                    })}
                  </AnimatePresence>
                </ul>
              )}
            </m.div>
          ) : viewMode === 'board' ? (
            tasks.length === 0 ? (
              <div
                className="cedar-quiet-empty cedar-quiet-empty--page cedar-flow-in"
                data-testid="tasks-kanban-board"
              >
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
              <div
                className="cedar-quiet-empty cedar-quiet-empty--page cedar-flow-in"
                data-testid="tasks-kanban-board"
              >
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
              <m.div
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
                      onDragLeave={(event) => {
                        if (
                          dragOverCol === col.key &&
                          !event.currentTarget.contains(event.relatedTarget as Node | null)
                        ) {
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
                          {col.tasks.map((task) => (
                            <TasksRouteCard
                              key={task.id}
                              task={task}
                              locale={locale}
                              isBoard
                              showSubtaskTree={false}
                              isKeyboardActive={activeTaskId === task.id}
                              isSubtasksExpanded={false}
                              isAddingSubtask={false}
                              isReducedMotion={isReducedMotion}
                              afternoonDueTime={afternoonDueTime}
                              currentColKey={resolveTaskColumnKey(task)}
                              boardMoveOptions={boardMoveOptions}
                              copy={copy}
                              saveLabel={saveLabel}
                              onFocusTask={setActiveTaskId}
                              onToggleTaskDone={toggleTaskDone}
                              onOpenTaskDetail={openTaskDetail}
                              onPostponeTask={handlePostponeTask}
                              onMoveTaskToColumn={moveTaskToColumn}
                              onToggleInlineSubtask={handleToggleInlineSubtask}
                              onCancelInlineSubtask={handleCancelInlineSubtask}
                              onSubmitInlineSubtask={handleSubmitInlineSubtask}
                              onDeleteTask={deleteTask}
                              onToggleSubtasksVisibility={toggleSubtasksVisibility}
                              onCycleTaskStatus={cycleTaskStatus}
                              onToggleSubtask={toggleSubtask}
                              onDragStartTask={handleDragStartTask}
                              onDragEndTask={handleDragEndTask}
                            />
                          ))}
                        </AnimatePresence>
                        <div className="cedar-kanban-dropzone">{copy.dropzone}</div>
                      </div>

                      <div className="cedar-kanban-col__footer">
                        {addingBoardColKey === col.key ? (
                          <form
                            className="cedar-kanban-col__quick-add"
                            onSubmit={(event) => {
                              event.preventDefault();
                              submitBoardColumnQuickAdd(col);
                            }}
                          >
                            <input
                              ref={boardQuickAddInputRef}
                              type="text"
                              autoComplete="off"
                              enterKeyHint="done"
                              aria-label={`${copy.addTaskInColumn}: ${col.label}`}
                              placeholder={copy.quickAddPlaceholder}
                              value={boardQuickAddDraft}
                              className="cedar-kanban-col__quick-add-input"
                              onChange={(event) => setBoardQuickAddDraft(event.currentTarget.value)}
                              onCompositionEnd={(event) => {
                                boardQuickAddCompositionEndAtRef.current = event.timeStamp;
                              }}
                              onKeyDown={(event) => {
                                if (event.key === 'Escape') {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  closeBoardColumnQuickAdd(col.key);
                                  return;
                                }
                                if (event.key !== 'Enter') {
                                  return;
                                }
                                event.preventDefault();
                                if (event.nativeEvent.isComposing || event.keyCode === 229) {
                                  return;
                                }
                                if (
                                  boardQuickAddCompositionEndAtRef.current !== null &&
                                  Math.abs(
                                    event.timeStamp - boardQuickAddCompositionEndAtRef.current,
                                  ) < 50
                                ) {
                                  return;
                                }
                                submitBoardColumnQuickAdd(col);
                              }}
                            />
                            <div className="cedar-kanban-col__quick-add-actions">
                              <button
                                type="button"
                                aria-label={copy.cancel}
                                className="cedar-kanban-col__quick-add-cancel cedar-pressable"
                                onClick={() => closeBoardColumnQuickAdd(col.key)}
                              >
                                <X size={13} strokeWidth={1.6} aria-hidden="true" />
                              </button>
                              <button
                                type="submit"
                                disabled={!boardQuickAddDraft.trim()}
                                className="cedar-kanban-col__quick-add-submit cedar-pressable"
                              >
                                {copy.quickAddSubmit}
                              </button>
                            </div>
                          </form>
                        ) : (
                          <button
                            type="button"
                            data-board-add-col={col.key}
                            aria-label={`${copy.addTaskInColumn}: ${col.label}`}
                            className="cedar-kanban-col__add-trigger cedar-pressable"
                            onClick={() => {
                              setAddingBoardColKey(col.key);
                              setBoardQuickAddDraft('');
                            }}
                          >
                            <Plus size={14} strokeWidth={1.6} aria-hidden="true" />
                            <span>{copy.addTaskInColumn}</span>
                          </button>
                        )}
                      </div>
                    </section>
                  );
                })}
              </m.div>
            )
          ) : (
            <m.div
              key="view-list"
              className="cedar-tasks-list-clean"
              data-testid="tasks-list-view"
              initial={isReducedMotion ? { opacity: 0 } : { opacity: 0.6 }}
              animate={{
                opacity: 1,
                transition: { duration: isReducedMotion ? 0.1 : 0.2, ease: liquidMorphEase },
              }}
            >
              <form className="cedar-tasks-quick-add" onSubmit={handleQuickAddSubmit}>
                <label htmlFor={quickAddInputId} className="sr-only">
                  {copy.quickAddPlaceholder}
                </label>
                <span className="cedar-tasks-quick-add__icon" aria-hidden="true">
                  <Plus size={16} strokeWidth={1.6} />
                </span>
                <input
                  ref={quickAddInputRef}
                  id={quickAddInputId}
                  type="text"
                  autoComplete="off"
                  enterKeyHint="done"
                  placeholder={copy.quickAddPlaceholder}
                  value={quickAddDraft}
                  className="cedar-tasks-quick-add__input"
                  onChange={(event) => setQuickAddDraft(event.currentTarget.value)}
                  onCompositionEnd={(event) => {
                    quickAddCompositionEndAtRef.current = event.timeStamp;
                  }}
                  onKeyDown={handleQuickAddKeyDown}
                />
                <button
                  type="submit"
                  className="cedar-tasks-quick-add__submit cedar-pressable"
                  disabled={!quickAddDraft.trim()}
                >
                  {copy.quickAddSubmit}
                </button>
              </form>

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
                        <h2 className="cedar-tasks-panel__group-heading">
                          <span>{group.label}</span>
                          <span className="cedar-tabular">{group.items.length}</span>
                        </h2>
                      ) : null}
                      <div className="cedar-tasks-list">
                        <AnimatePresence initial={false}>
                          {group.items.map((task) => (
                            <TasksRouteCard
                              key={task.id}
                              task={task}
                              locale={locale}
                              isBoard={false}
                              showSubtaskTree
                              isKeyboardActive={activeTaskId === task.id}
                              isSubtasksExpanded={!collapsedTaskIds.has(task.id)}
                              isAddingSubtask={addingSubtaskForId === task.id}
                              isReducedMotion={isReducedMotion}
                              afternoonDueTime={afternoonDueTime}
                              currentColKey={resolveTaskColumnKey(task)}
                              copy={copy}
                              saveLabel={saveLabel}
                              onFocusTask={setActiveTaskId}
                              onToggleTaskDone={toggleTaskDone}
                              onOpenTaskDetail={openTaskDetail}
                              onPostponeTask={handlePostponeTask}
                              onMoveTaskToColumn={moveTaskToColumn}
                              onToggleInlineSubtask={handleToggleInlineSubtask}
                              onCancelInlineSubtask={handleCancelInlineSubtask}
                              onSubmitInlineSubtask={handleSubmitInlineSubtask}
                              onDeleteTask={deleteTask}
                              onToggleSubtasksVisibility={toggleSubtasksVisibility}
                              onCycleTaskStatus={cycleTaskStatus}
                              onToggleSubtask={toggleSubtask}
                            />
                          ))}
                        </AnimatePresence>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </m.div>
          )}
        </div>

        {/* ── Floating 38px Liquid Morph Overlay anchored to the top-right triggers ── */}
        <LiquidMorphOverlay
          open={activeDock !== null}
          morphKey={activeDock}
          onClose={() => setActiveDock(null)}
          triggerEl={activeDockTriggerEl}
          hostRef={tasksMainRef}
        >
          {activeDock !== null ? (
            <Suspense fallback={null}>
              <LazyTaskSideDock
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
                dateScope={dateScope}
                onDateScopeChange={setDateScope}
                dateScopeCounts={dateScopeCounts}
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
            </Suspense>
          ) : null}
        </LiquidMorphOverlay>
      </div>

      {hasOpenedDetail ? (
        <Suspense fallback={null}>
          <LazyTaskDetailModal
            task={selectedTask}
            locale={locale}
            onClose={() => setSelectedTaskId(null)}
            onUpdateTask={updateTask}
            onPostponeTask={handlePostponeTask}
            onToggleSubtask={toggleSubtask}
            onAddSubtask={addSubtask}
            onUpdateSubtask={updateSubtask}
            onReorderSubtasks={reorderSubtasks}
            onDeleteSubtask={deleteSubtask}
            onArchiveTask={archiveTask}
            onDeleteTask={deleteTask}
          />
        </Suspense>
      ) : null}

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
