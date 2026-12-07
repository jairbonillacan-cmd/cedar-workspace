import type { Note } from '@cedar/domain';
import {
  Badge,
  type BadgeTone,
  Button,
  Checkbox,
  Chip,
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
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ListFilter,
  Plus,
  Quote,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
} from 'react';
import { useAuth } from '../../lib/auth-context';
import { useI18n } from '../../lib/i18n';

export type WorkspaceTaskStatus = 'pending' | 'in_progress' | 'done';
export type TasksFilterValue = 'all' | 'pending' | 'done';

export interface WorkspaceTaskSubtask {
  readonly id: string;
  readonly title: string;
  readonly completed: boolean;
}

export interface WorkspaceTaskItem {
  readonly id: string;
  readonly noteId: string | null;
  readonly title: string;
  readonly status: WorkspaceTaskStatus;
  readonly tag?: string | null;
  readonly dueLabel?: string | null;
  readonly sourceQuote?: string | null;
  readonly subtasks: readonly WorkspaceTaskSubtask[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateWorkspaceTaskInput {
  readonly title: string;
  readonly noteId?: string | null;
  readonly status?: WorkspaceTaskStatus;
  readonly tag?: string | null;
  readonly dueLabel?: string | null;
  readonly sourceQuote?: string | null;
  readonly subtaskTitles?: readonly string[];
}

export interface UseWorkspaceTasksResult {
  readonly tasks: readonly WorkspaceTaskItem[];
  readonly addTask: (input: CreateWorkspaceTaskInput) => WorkspaceTaskItem | null;
  readonly toggleTaskDone: (taskId: string) => void;
  readonly updateTaskStatus: (taskId: string, status: WorkspaceTaskStatus) => void;
  readonly toggleSubtask: (taskId: string, subtaskId: string) => void;
  readonly addSubtask: (taskId: string, title: string) => void;
  readonly deleteTask: (taskId: string) => void;
}

const TASKS_STORAGE_PREFIX = 'cedar-workspace-tasks-v1';
const TASKS_SYNC_EVENT = 'cedar-workspace-tasks-updated';

function buildTasksStorageKey(userId: string): string {
  return `${TASKS_STORAGE_PREFIX}:${userId || 'local'}`;
}

function generateTaskId(prefix = 'task'): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTaskStatus(value: unknown): value is WorkspaceTaskStatus {
  return value === 'pending' || value === 'in_progress' || value === 'done';
}

function sanitizeSubtask(raw: unknown): WorkspaceTaskSubtask | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (typeof raw.id !== 'string' || typeof raw.title !== 'string') {
    return null;
  }
  const title = raw.title.trim();
  if (title.length === 0) {
    return null;
  }
  return {
    id: raw.id,
    title,
    completed: Boolean(raw.completed),
  };
}

function sanitizeTask(raw: unknown): WorkspaceTaskItem | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (typeof raw.id !== 'string' || typeof raw.title !== 'string') {
    return null;
  }
  const title = raw.title.trim();
  if (title.length === 0) {
    return null;
  }
  const subtasks = Array.isArray(raw.subtasks)
    ? raw.subtasks
        .map((entry) => sanitizeSubtask(entry))
        .filter((entry): entry is WorkspaceTaskSubtask => entry !== null)
    : [];

  return {
    id: raw.id,
    noteId: typeof raw.noteId === 'string' ? raw.noteId : null,
    title,
    status: isTaskStatus(raw.status) ? raw.status : 'pending',
    tag: typeof raw.tag === 'string' && raw.tag.trim().length > 0 ? raw.tag.trim() : null,
    dueLabel:
      typeof raw.dueLabel === 'string' && raw.dueLabel.trim().length > 0
        ? raw.dueLabel.trim()
        : null,
    sourceQuote:
      typeof raw.sourceQuote === 'string' && raw.sourceQuote.trim().length > 0
        ? raw.sourceQuote.trim()
        : null,
    subtasks,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

export function readStoredWorkspaceTasks(userId: string): WorkspaceTaskItem[] {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(buildTasksStorageKey(userId));
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .map((entry) => sanitizeTask(entry))
      .filter((entry): entry is WorkspaceTaskItem => entry !== null);
  } catch {
    return [];
  }
}

export function writeStoredWorkspaceTasks(
  userId: string,
  tasks: readonly WorkspaceTaskItem[],
): void {
  if (typeof window === 'undefined') {
    return;
  }
  const key = buildTasksStorageKey(userId);
  try {
    window.localStorage.setItem(key, JSON.stringify(tasks));
    window.dispatchEvent(new CustomEvent(TASKS_SYNC_EVENT, { detail: { key } }));
  } catch {
    // Ignore storage write errors in restricted browsing modes.
  }
}

export function useWorkspaceTasks(userId: string): UseWorkspaceTasksResult {
  const storageKey = buildTasksStorageKey(userId);
  const [tasks, setTasks] = useState<WorkspaceTaskItem[]>(() => readStoredWorkspaceTasks(userId));

  useEffect(() => {
    setTasks(readStoredWorkspaceTasks(userId));
  }, [userId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey) {
        setTasks(readStoredWorkspaceTasks(userId));
      }
    };
    const handleInternalSync = (event: Event) => {
      const detail = (event as CustomEvent<{ readonly key?: string }>).detail;
      if (!detail?.key || detail.key === storageKey) {
        setTasks(readStoredWorkspaceTasks(userId));
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(TASKS_SYNC_EVENT, handleInternalSync);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(TASKS_SYNC_EVENT, handleInternalSync);
    };
  }, [storageKey, userId]);

  const commitTasks = useCallback(
    (updater: (previous: readonly WorkspaceTaskItem[]) => WorkspaceTaskItem[]) => {
      setTasks((previous) => {
        const next = updater(previous);
        writeStoredWorkspaceTasks(userId, next);
        return next;
      });
    },
    [userId],
  );

  const addTask = useCallback(
    (input: CreateWorkspaceTaskInput): WorkspaceTaskItem | null => {
      const cleanTitle = input.title.trim();
      if (cleanTitle.length === 0) {
        return null;
      }

      const now = new Date().toISOString();
      const subtasks: WorkspaceTaskSubtask[] = (input.subtaskTitles ?? [])
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((title) => ({
          id: generateTaskId('sub'),
          title,
          completed: false,
        }));

      const nextTask: WorkspaceTaskItem = {
        id: generateTaskId('task'),
        noteId: input.noteId ?? null,
        title: cleanTitle,
        status: input.status ?? 'pending',
        tag: input.tag?.trim() ? input.tag.trim() : null,
        dueLabel: input.dueLabel?.trim() ? input.dueLabel.trim() : null,
        sourceQuote: input.sourceQuote?.trim() ? input.sourceQuote.trim() : null,
        subtasks,
        createdAt: now,
        updatedAt: now,
      };

      commitTasks((previous) => [nextTask, ...previous]);
      return nextTask;
    },
    [commitTasks],
  );

  const toggleTaskDone = useCallback(
    (taskId: string) => {
      const now = new Date().toISOString();
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          const nextStatus: WorkspaceTaskStatus = task.status === 'done' ? 'pending' : 'done';
          return {
            ...task,
            status: nextStatus,
            updatedAt: now,
          };
        }),
      );
    },
    [commitTasks],
  );

  const updateTaskStatus = useCallback(
    (taskId: string, status: WorkspaceTaskStatus) => {
      const now = new Date().toISOString();
      commitTasks((previous) =>
        previous.map((task) => (task.id === taskId ? { ...task, status, updatedAt: now } : task)),
      );
    },
    [commitTasks],
  );

  const toggleSubtask = useCallback(
    (taskId: string, subtaskId: string) => {
      const now = new Date().toISOString();
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          const nextSubtasks = task.subtasks.map((sub) =>
            sub.id === subtaskId ? { ...sub, completed: !sub.completed } : sub,
          );
          return {
            ...task,
            subtasks: nextSubtasks,
            updatedAt: now,
          };
        }),
      );
    },
    [commitTasks],
  );

  const addSubtask = useCallback(
    (taskId: string, title: string) => {
      const cleanTitle = title.trim();
      if (cleanTitle.length === 0) {
        return;
      }
      const now = new Date().toISOString();
      commitTasks((previous) =>
        previous.map((task) => {
          if (task.id !== taskId) {
            return task;
          }
          return {
            ...task,
            subtasks: [
              ...task.subtasks,
              { id: generateTaskId('sub'), title: cleanTitle, completed: false },
            ],
            updatedAt: now,
          };
        }),
      );
    },
    [commitTasks],
  );

  const deleteTask = useCallback(
    (taskId: string) => {
      commitTasks((previous) => previous.filter((task) => task.id !== taskId));
    },
    [commitTasks],
  );

  return {
    tasks,
    addTask,
    toggleTaskDone,
    updateTaskStatus,
    toggleSubtask,
    addSubtask,
    deleteTask,
  };
}

export function getTaskStatusPresentation(
  status: WorkspaceTaskStatus,
  locale: 'es' | 'en',
): { readonly label: string; readonly tone: BadgeTone } {
  switch (status) {
    case 'in_progress':
      return {
        label: locale === 'en' ? 'In progress' : 'En proceso',
        tone: 'accent',
      };
    case 'done':
      return {
        label: locale === 'en' ? 'Done' : 'Hecha',
        tone: 'success',
      };
    default:
      return {
        label: locale === 'en' ? 'Pending' : 'Pendiente',
        tone: 'subtle',
      };
  }
}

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
    .map((line) => line.replace(/^[#>*\-\d.\s]+/, '').trim())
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

export function TasksSidePanel({
  activeNote,
  onHoverSourceQuote,
  className,
}: TasksSidePanelProps): ReactNode {
  const { t, locale } = useI18n();
  const { user, credits } = useAuth();
  const userId = user?.id ?? 'local';
  const taskInputId = useId();

  const {
    tasks,
    addTask,
    toggleTaskDone,
    updateTaskStatus,
    toggleSubtask,
    addSubtask,
    deleteTask,
  } = useWorkspaceTasks(userId);

  const [showFilterRow, setShowFilterRow] = useState(false);
  const [filterValue, setFilterValue] = useState<TasksFilterValue>('all');
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskTag, setNewTaskTag] = useState('');
  const [newTaskStatus, setNewTaskStatus] = useState<WorkspaceTaskStatus>('pending');
  const [newTaskDue, setNewTaskDue] = useState<string>('');
  const [newSubtaskDraft, setNewSubtaskDraft] = useState('');
  const [pendingSubtasks, setPendingSubtasks] = useState<
    Array<{ readonly id: string; readonly title: string }>
  >([]);
  const [linkToActiveNote, setLinkToActiveNote] = useState(true);
  const [collapsedTaskIds, setCollapsedTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const [addingSubtaskForId, setAddingSubtaskForId] = useState<string | null>(null);
  const [inlineSubtaskText, setInlineSubtaskText] = useState('');

  const noteQuoteCandidate = useMemo(() => extractNoteQuoteCandidate(activeNote), [activeNote]);

  const counts = useMemo(() => {
    let pending = 0;
    let done = 0;
    for (const task of tasks) {
      if (task.status === 'done') {
        done += 1;
      } else {
        pending += 1;
      }
    }
    return { all: tasks.length, pending, done };
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    if (filterValue === 'pending') {
      return tasks.filter((task) => task.status !== 'done');
    }
    if (filterValue === 'done') {
      return tasks.filter((task) => task.status === 'done');
    }
    return tasks;
  }, [filterValue, tasks]);

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            filterTasks: 'Filter tasks',
            newTask: 'New task',
            createFirstTask: 'Create first task',
            all: 'All',
            pending: 'Pending',
            done: 'Done',
            inProgress: 'In progress',
            titlePlaceholder: 'Task title',
            tagPlaceholder: 'Tag (optional)',
            subtaskPlaceholder: 'Add subtask…',
            addSubtaskAction: 'Add subtask',
            dueToday: 'Today',
            dueTomorrow: 'Tomorrow',
            noDue: 'No date',
            linkNote: 'Link to active note',
            createTask: 'Add task',
            deleteTask: 'Delete task',
            toggleSubtasks: 'Toggle subtasks',
            emptyFiltered: 'No tasks match this filter',
            clearFilter: 'Show all',
            aiReady: 'Plan with AI active for this note',
            aiOff: 'Enable Plan with AI in the note toolbar to extract tasks automatically',
            creditsHeading: 'AI activity and credits',
            noCreditsInfo: 'Sign in to view your monthly AI credit balance',
            cycleStatus: 'Change status',
          }
        : {
            filterTasks: 'Filtrar tareas',
            newTask: 'Nueva tarea',
            createFirstTask: 'Crear primera tarea',
            all: 'Todas',
            pending: 'Pendientes',
            done: 'Hechas',
            inProgress: 'En proceso',
            titlePlaceholder: 'Título de la tarea',
            tagPlaceholder: 'Etiqueta (opcional)',
            subtaskPlaceholder: 'Añadir subtarea…',
            addSubtaskAction: 'Añadir subtarea',
            dueToday: 'Hoy',
            dueTomorrow: 'Mañana',
            noDue: 'Sin fecha',
            linkNote: 'Vincular a la nota activa',
            createTask: 'Añadir tarea',
            deleteTask: 'Eliminar tarea',
            toggleSubtasks: 'Mostrar u ocultar subtareas',
            emptyFiltered: 'No hay tareas en este filtro',
            clearFilter: 'Ver todas',
            aiReady: 'Planear con IA activo en esta nota',
            aiOff:
              'Activa Planear con IA en la barra de la nota para extraer tareas automáticamente',
            creditsHeading: 'Actividad IA y créditos',
            noCreditsInfo: 'Inicia sesión para consultar tu balance mensual de créditos',
            cycleStatus: 'Cambiar estado',
          },
    [locale],
  );

  const resetCreator = useCallback(() => {
    setNewTaskTitle('');
    setNewTaskTag('');
    setNewTaskStatus('pending');
    setNewTaskDue('');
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
        noteId: linkToActiveNote && activeNote ? activeNote.id : null,
        status: newTaskStatus,
        tag: newTaskTag.trim() || null,
        dueLabel: newTaskDue || null,
        sourceQuote: linkToActiveNote && activeNote ? noteQuoteCandidate : null,
        subtaskTitles: allSubtasks,
      });

      resetCreator();
      setCreatorOpen(false);
    },
    [
      activeNote,
      addTask,
      linkToActiveNote,
      newSubtaskDraft,
      newTaskDue,
      newTaskStatus,
      newTaskTag,
      newTaskTitle,
      noteQuoteCandidate,
      pendingSubtasks,
      resetCreator,
    ],
  );

  const handleCreatorKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      setCreatorOpen(false);
    }
  };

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

  return (
    <aside
      className={cn('cedar-tasks-panel', className)}
      aria-label={t('nav.tasks')}
      data-testid="tasks-side-panel"
    >
      <header className="cedar-tasks-panel__header">
        <div className="cedar-tasks-panel__heading-group">
          <h2 className="cedar-tasks-panel__title">{t('nav.tasks')}</h2>
          {counts.pending > 0 ? (
            <span className="cedar-tasks-panel__count cedar-tabular" aria-label={copy.pending}>
              {counts.pending}
            </span>
          ) : null}
        </div>

        <div className="cedar-tasks-panel__actions">
          <IconButton
            variant="secondary"
            size="md"
            shape="squircle"
            active={showFilterRow || filterValue !== 'all'}
            aria-label={copy.filterTasks}
            aria-pressed={showFilterRow}
            title={copy.filterTasks}
            icon={<ListFilter size={18} strokeWidth={1.5} />}
            className="cedar-tasks-panel__action-btn"
            onClick={() => setShowFilterRow((open) => !open)}
          />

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
                <Sparkles size={18} strokeWidth={1.5} aria-hidden="true" />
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
            aria-expanded={creatorOpen}
            title={copy.newTask}
            className="cedar-tasks-panel__add-btn cedar-pressable"
            onClick={() => setCreatorOpen((open) => !open)}
          >
            <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </header>

      {showFilterRow ? (
        <fieldset
          className="cedar-tasks-panel__filters cedar-flow-in"
          aria-label={copy.filterTasks}
        >
          <Chip
            size="sm"
            tone="subtle"
            active={filterValue === 'all'}
            onClick={() => setFilterValue('all')}
          >
            {copy.all} ({counts.all})
          </Chip>
          <Chip
            size="sm"
            tone="subtle"
            active={filterValue === 'pending'}
            onClick={() => setFilterValue('pending')}
          >
            {copy.pending} ({counts.pending})
          </Chip>
          <Chip
            size="sm"
            tone="subtle"
            active={filterValue === 'done'}
            onClick={() => setFilterValue('done')}
          >
            {copy.done} ({counts.done})
          </Chip>
        </fieldset>
      ) : null}

      {creatorOpen ? (
        <form
          className="cedar-task-creator cedar-flow-in"
          onSubmit={handleCreateSubmit}
          onKeyDown={handleCreatorKeyDown}
          data-testid="quick-task-creator"
        >
          <Input
            id={taskInputId}
            size="sm"
            variant="floating"
            autoFocus
            autoComplete="off"
            aria-label={copy.titlePlaceholder}
            placeholder={copy.titlePlaceholder}
            value={newTaskTitle}
            onChange={(event) => setNewTaskTitle(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && event.nativeEvent.isComposing) {
                event.preventDefault();
              }
            }}
          />

          <div className="cedar-task-creator__row">
            <Input
              size="sm"
              autoComplete="off"
              aria-label={copy.tagPlaceholder}
              placeholder={copy.tagPlaceholder}
              value={newTaskTag}
              onChange={(event) => setNewTaskTag(event.currentTarget.value)}
              className="cedar-task-creator__tag-input"
            />
          </div>

          <div className="cedar-task-creator__chips">
            <Chip
              size="sm"
              tone="subtle"
              active={newTaskStatus === 'pending'}
              onClick={() => setNewTaskStatus('pending')}
            >
              {copy.pending}
            </Chip>
            <Chip
              size="sm"
              tone="accent"
              active={newTaskStatus === 'in_progress'}
              onClick={() => setNewTaskStatus('in_progress')}
            >
              {copy.inProgress}
            </Chip>
            <Chip
              size="sm"
              tone="subtle"
              active={newTaskDue === copy.dueToday}
              icon={<Calendar size={12} strokeWidth={1.5} />}
              onClick={() =>
                setNewTaskDue((current) => (current === copy.dueToday ? '' : copy.dueToday))
              }
            >
              {copy.dueToday}
            </Chip>
            <Chip
              size="sm"
              tone="subtle"
              active={newTaskDue === copy.dueTomorrow}
              onClick={() =>
                setNewTaskDue((current) => (current === copy.dueTomorrow ? '' : copy.dueTomorrow))
              }
            >
              {copy.dueTomorrow}
            </Chip>
          </div>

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
              icon={<Plus size={16} strokeWidth={1.5} />}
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
                      setPendingSubtasks((prev) => prev.filter((item) => item.id !== subItem.id))
                    }
                  >
                    <X size={12} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {activeNote && noteQuoteCandidate ? (
            <div className="cedar-task-creator__quote-toggle">
              <Checkbox
                checked={linkToActiveNote}
                onCheckedChange={setLinkToActiveNote}
                label={copy.linkNote}
              />
            </div>
          ) : null}

          <div className="cedar-task-creator__footer">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                resetCreator();
                setCreatorOpen(false);
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={!newTaskTitle.trim()}>
              {copy.createTask}
            </Button>
          </div>
        </form>
      ) : null}

      <div className="cedar-tasks-panel__scroll cedar-scroll-contain">
        {tasks.length === 0 ? (
          <div className="cedar-tasks-panel__empty cedar-flow-in">
            <span className="cedar-tasks-panel__empty-icon" aria-hidden="true">
              <CheckCircle2 size={18} strokeWidth={1.5} />
            </span>
            <p className="cedar-tasks-panel__empty-title">{t('tasks.emptyTitle')}</p>
            <p className="cedar-tasks-panel__empty-body">{t('tasks.emptyBody')}</p>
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
        ) : filteredTasks.length === 0 ? (
          <div className="cedar-tasks-panel__empty">
            <p className="cedar-tasks-panel__empty-title">{copy.emptyFiltered}</p>
            <Button variant="ghost" size="sm" onClick={() => setFilterValue('all')}>
              {copy.clearFilter}
            </Button>
          </div>
        ) : (
          <ul className="cedar-tasks-panel__list" aria-label={t('nav.tasks')}>
            {filteredTasks.map((task, index) => {
              const isDone = task.status === 'done';
              const statusMeta = getTaskStatusPresentation(task.status, locale);
              const hasSubtasks = task.subtasks.length > 0;
              const isSubtasksExpanded = !collapsedTaskIds.has(task.id);
              const completedSubtasks = task.subtasks.filter((sub) => sub.completed).length;
              const isLinkedToCurrentNote =
                Boolean(task.sourceQuote) &&
                (task.noteId === null || task.noteId === activeNote?.id);
              const staggerStyle: StaggerStyle = { '--stagger-index': Math.min(index, 8) };

              return (
                <li
                  key={task.id}
                  style={staggerStyle}
                  data-task-status={task.status}
                  data-linked-note={isLinkedToCurrentNote ? 'true' : undefined}
                  className={cn('cedar-task-card cedar-flow-in', isDone && 'cedar-task-card--done')}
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
                        aria-label={`${copy.addSubtaskAction}: ${task.title}`}
                        title={copy.addSubtaskAction}
                        icon={<Plus size={14} strokeWidth={1.5} />}
                        className="cedar-task-card__tool-btn"
                        onClick={() => {
                          setAddingSubtaskForId((current) =>
                            current === task.id ? null : task.id,
                          );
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

                    {task.tag ? (
                      <Badge size="sm" tone="neutral">
                        {task.tag}
                      </Badge>
                    ) : null}

                    {task.dueLabel ? (
                      <Badge
                        size="sm"
                        tone="subtle"
                        mono
                        icon={<Calendar size={12} strokeWidth={1.5} />}
                      >
                        {task.dueLabel}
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
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
