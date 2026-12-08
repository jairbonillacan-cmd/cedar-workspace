import type { Note } from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import type { SyncSnapshot } from '@cedar/sync-core';
import { Button, Checkbox, IconButton, Input, cn } from '@cedar/ui';
import {
  Archive,
  Bot,
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  Flag,
  Lightbulb,
  ListChecks,
  ListFilter,
  Plus,
  RefreshCw,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import { AnimatePresence, useReducedMotionConfig } from 'motion/react';
import * as m from 'motion/react-m';
import {
  type CSSProperties,
  type ComponentType,
  type FormEvent,
  type MutableRefObject,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { RollingNumber } from '../../components/RollingNumber';
import { LiquidMorphOverlay } from '../../components/morph';
import { morphListItemMotion } from '../../components/morph-motion';
import { useCredits } from '../../lib/auth-context';
import { useI18n } from '../../lib/i18n';
import { useOptionalRouter } from '../../lib/router';
import type { TaskDetailModalProps } from './TaskDetailModal';
import type { TaskDockMode, TaskSideDockProps } from './TaskSideDock';
import type { LocalAiActivityEntry } from './aiActivityStorage';
import type { AiSyncMode } from './aiNoteScheduler';
import type { NoteQuoteHoverStore } from './noteQuoteHoverStore';
import type { LinkedSourceQuoteItem } from './sourceQuotesExtension';
import {
  AI_EXTRACT_DEBOUNCE_MS,
  type NoteAiOrchestrator,
  type TasksPanelNotice,
  type TasksSidePanelCounts,
  hasNoteExtractableContent,
  useNoteAiOrchestrator,
} from './useNoteAiOrchestrator';
import type { NoteUpdatePatch, WorkspaceAttachment } from './useNotesWorkspace';
import {
  type CreateWorkspaceTaskInput,
  type TasksFilterValue,
  type TasksGroupBy,
  type TasksSortBy,
  type WorkspaceTaskItem,
  type WorkspaceTaskStatus,
  getPriorityPresentation,
  getTaskDueTimestamp,
  getTaskStatusPresentation,
  priorityRank,
} from './useWorkspaceTasks';
import './NotesWorkspace.css';
import './TaskCards.css';

type ExtendedTaskDetailModalProps = TaskDetailModalProps & {
  readonly onUpdateSubtask?: (taskId: string, subtaskId: string, title: string) => void;
  readonly onDeleteSubtask?: (taskId: string, subtaskId: string) => void;
};

let cachedTaskSideDock: ComponentType<TaskSideDockProps> | null = null;

const loadTaskSideDock = () =>
  import('./TaskSideDock').then((module) => {
    cachedTaskSideDock = module.TaskSideDock;
    return { default: module.TaskSideDock };
  });

const LazyAgentAssistantPanel = lazy(() =>
  import('./AgentAssistantPanel').then((module) => ({ default: module.AgentAssistantPanel })),
);
const LazyAiActivityPanel = lazy(() =>
  import('./AiActivityPanel').then((module) => ({ default: module.AiActivityPanel })),
);
const LazyAiProposalTray = lazy(() =>
  import('./AiProposalTray').then((module) => ({ default: module.AiProposalTray })),
);
const LazyTaskSideDock = lazy(loadTaskSideDock);
const LazyTaskDetailModal = lazy(() =>
  import('./TaskDetailModal').then((module) => ({
    default: module.TaskDetailModal as ComponentType<ExtendedTaskDetailModalProps>,
  })),
);

export { AI_EXTRACT_DEBOUNCE_MS, type TasksPanelNotice, type TasksSidePanelCounts };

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
        .replace(/^(?:[#>*\-\d.\s]+|[-*]\s+\[[ xX]\]\s*)/, '')
        .replace(/^\[[ xX]\]\s*/, '')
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

type PanelDockMode = TaskDockMode | 'ai-activity' | 'agent';

const TasksPanelCreditsBadge = memo(function TasksPanelCreditsBadge(): ReactNode {
  const credits = useCredits();
  if (credits === null) {
    return null;
  }
  return <RollingNumber value={credits.totalRemaining} className="cedar-tasks-panel__ai-credits" />;
});

function AiActivityCreditsBridge({
  entries,
  aiSyncMode,
  onAiSyncModeChange,
  locale,
  onClose,
  onViewCreditDetails,
  onClearLocalHistory,
}: {
  readonly entries: readonly LocalAiActivityEntry[];
  readonly aiSyncMode: AiSyncMode;
  readonly onAiSyncModeChange?: (mode: AiSyncMode) => void;
  readonly locale: SupportedLocale;
  readonly onClose: () => void;
  readonly onViewCreditDetails?: () => void;
  readonly onClearLocalHistory: () => void;
}): ReactNode {
  const credits = useCredits();
  return (
    <LazyAiActivityPanel
      entries={entries}
      credits={credits}
      aiSyncMode={aiSyncMode}
      onAiSyncModeChange={onAiSyncModeChange}
      locale={locale}
      onClose={onClose}
      onViewCreditDetails={onViewCreditDetails}
      onClearLocalHistory={onClearLocalHistory}
      className="cedar-dock-card--inline"
    />
  );
}

function AiProposalQuotaCreditsBridge(
  props: Omit<Parameters<typeof LazyAiProposalTray>[0], 'creditsResetAt'>,
): ReactNode {
  const credits = useCredits();
  return <LazyAiProposalTray {...props} creditsResetAt={credits?.resetAt ?? null} />;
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

const NOOP_HOVER_SUBSCRIBE = () => () => undefined;
const TOUCH_HOVER_SUPPRESS_MS = 700;

interface TaskRowCopy {
  readonly subtaskPlaceholder: string;
  readonly addSubtaskAction: string;
  readonly deleteTask: string;
  readonly toggleSubtasks: string;
  readonly cycleStatus: string;
}

interface TaskRowItemProps {
  readonly task: WorkspaceTaskItem;
  readonly index: number;
  readonly activeNoteId: string | null;
  readonly locale: SupportedLocale;
  readonly isSubtasksExpanded: boolean;
  readonly isAddingSubtask: boolean;
  readonly inlineSubtaskText: string;
  readonly isJustSettling: boolean;
  readonly isReducedMotion: boolean;
  readonly isPropQuoteLit: boolean;
  readonly quoteHoverStore?: NoteQuoteHoverStore;
  readonly lastTouchAtRef: MutableRefObject<number>;
  readonly copy: TaskRowCopy;
  readonly saveLabel: string;
  readonly onToggleTaskDone: (task: WorkspaceTaskItem) => void;
  readonly onInspectTask: (taskId: string) => void;
  readonly onTitleKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  readonly onToggleInlineSubtask: (taskId: string) => void;
  readonly onCancelInlineSubtask: () => void;
  readonly onInlineSubtaskTextChange: (value: string) => void;
  readonly onInlineSubtaskSubmit: (event: FormEvent<HTMLFormElement>, taskId: string) => void;
  readonly onDeleteTask: (taskId: string) => void;
  readonly onToggleSubtasksVisibility: (taskId: string) => void;
  readonly onCycleStatus: (task: WorkspaceTaskItem) => void;
  readonly onToggleSubtask: (taskId: string, subtaskId: string) => void;
  readonly onHoverSourceQuote?: (quote: string | null) => void;
  readonly onHoverLinkedTask?: (taskId: string | null, quote: string | null) => void;
}

const TaskRowItem = memo(function TaskRowItem({
  task,
  index,
  activeNoteId,
  locale,
  isSubtasksExpanded,
  isAddingSubtask,
  inlineSubtaskText,
  isJustSettling,
  isReducedMotion,
  isPropQuoteLit,
  quoteHoverStore,
  lastTouchAtRef,
  copy,
  saveLabel,
  onToggleTaskDone,
  onInspectTask,
  onTitleKeyDown,
  onToggleInlineSubtask,
  onCancelInlineSubtask,
  onInlineSubtaskTextChange,
  onInlineSubtaskSubmit,
  onDeleteTask,
  onToggleSubtasksVisibility,
  onCycleStatus,
  onToggleSubtask,
  onHoverSourceQuote,
  onHoverLinkedTask,
}: TaskRowItemProps): ReactNode {
  const addSubtaskBtnRef = useRef<HTMLButtonElement | null>(null);
  const titleBtnRef = useRef<HTMLButtonElement | null>(null);
  const isPointerHoveredRef = useRef(false);

  const subscribeHover = quoteHoverStore ? quoteHoverStore.subscribe : NOOP_HOVER_SUBSCRIBE;
  const getIsStoreQuoteLit = useCallback(
    () => (quoteHoverStore ? quoteHoverStore.getSnapshot().taskId === task.id : false),
    [quoteHoverStore, task.id],
  );
  const isStoreQuoteLit = useSyncExternalStore(
    subscribeHover,
    getIsStoreQuoteLit,
    getIsStoreQuoteLit,
  );
  const isQuoteLit = isStoreQuoteLit || isPropQuoteLit;

  const isDone = task.status === 'done';
  const statusMeta = getTaskStatusPresentation(task.status, locale);
  const priorityMeta = task.priority ? getPriorityPresentation(task.priority, locale) : null;
  const hasSubtasks = task.subtasks.length > 0;
  const completedSubtasks = task.subtasks.filter((sub) => sub.completed).length;
  const isLinkedToCurrentNote =
    Boolean(task.sourceQuote) && (task.noteId === null || task.noteId === activeNoteId);
  const staggerStyle: StaggerStyle = { '--stagger-index': Math.min(index, 6) };

  const hasMeta =
    task.status === 'in_progress' ||
    Boolean(priorityMeta) ||
    Boolean(task.tag) ||
    Boolean(task.dueLabel) ||
    Boolean(task.dueTime);

  const handleHoverEnter = useCallback(() => {
    if (!isLinkedToCurrentNote || !task.sourceQuote) {
      return;
    }
    if (Date.now() - lastTouchAtRef.current < TOUCH_HOVER_SUPPRESS_MS) {
      return;
    }
    if (isPointerHoveredRef.current) {
      return;
    }
    isPointerHoveredRef.current = true;
    quoteHoverStore?.setHover(task.id, task.sourceQuote);
    onHoverSourceQuote?.(task.sourceQuote);
    onHoverLinkedTask?.(task.id, task.sourceQuote);
  }, [
    isLinkedToCurrentNote,
    lastTouchAtRef,
    onHoverLinkedTask,
    onHoverSourceQuote,
    quoteHoverStore,
    task.id,
    task.sourceQuote,
  ]);

  const handleHoverLeave = useCallback(() => {
    if (!isLinkedToCurrentNote) {
      return;
    }
    if (Date.now() - lastTouchAtRef.current < TOUCH_HOVER_SUPPRESS_MS) {
      return;
    }
    if (!isPointerHoveredRef.current) {
      return;
    }
    isPointerHoveredRef.current = false;
    if (quoteHoverStore && quoteHoverStore.getSnapshot().taskId === task.id) {
      quoteHoverStore.clear();
    }
    onHoverSourceQuote?.(null);
    onHoverLinkedTask?.(null, null);
  }, [
    isLinkedToCurrentNote,
    lastTouchAtRef,
    onHoverLinkedTask,
    onHoverSourceQuote,
    quoteHoverStore,
    task.id,
  ]);

  useEffect(() => {
    return () => {
      if (isPointerHoveredRef.current) {
        isPointerHoveredRef.current = false;
        if (quoteHoverStore && quoteHoverStore.getSnapshot().taskId === task.id) {
          quoteHoverStore.clear();
        }
      }
    };
  }, [quoteHoverStore, task.id]);

  return (
    <m.li
      {...morphListItemMotion}
      style={staggerStyle}
      data-task-morph-id={task.id}
      data-task-status={task.status}
      data-linked-note={isLinkedToCurrentNote ? 'true' : undefined}
      data-quote-lit={isQuoteLit ? 'true' : undefined}
      className="cedar-task-item"
      onTouchStart={() => {
        lastTouchAtRef.current = Date.now();
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === 'touch') {
          lastTouchAtRef.current = Date.now();
          return;
        }
        handleHoverEnter();
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'touch') {
          return;
        }
        handleHoverLeave();
      }}
      onMouseEnter={handleHoverEnter}
      onMouseLeave={handleHoverLeave}
      onFocus={() => {
        if (isLinkedToCurrentNote && task.sourceQuote) {
          quoteHoverStore?.setHover(task.id, task.sourceQuote);
          onHoverSourceQuote?.(task.sourceQuote);
          onHoverLinkedTask?.(task.id, task.sourceQuote);
        }
      }}
      onBlur={(event) => {
        if (
          isLinkedToCurrentNote &&
          !event.currentTarget.contains(event.relatedTarget as Node | null)
        ) {
          if (quoteHoverStore && quoteHoverStore.getSnapshot().taskId === task.id) {
            quoteHoverStore.clear();
          }
          onHoverSourceQuote?.(null);
          onHoverLinkedTask?.(null, null);
        }
      }}
    >
      <div
        className={cn(
          'cedar-task-row cedar-flow-in',
          isDone && 'cedar-task-row--done',
          isJustSettling && 'cedar-task-settling',
          isQuoteLit && 'cedar-task-row--quote-lit',
        )}
      >
        <div className="cedar-task-row__main">
          <div className="cedar-task-card__lead">
            <Checkbox
              checked={isDone}
              strikethroughOnChecked
              onCheckedChange={() => onToggleTaskDone(task)}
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
              onClick={() => onInspectTask(task.id)}
              onKeyDown={onTitleKeyDown}
            >
              {task.title}
            </button>
          </div>

          <div className="cedar-task-row__end-controls">
            <div className="cedar-task-card__tools">
              <IconButton
                ref={addSubtaskBtnRef}
                variant="ghost"
                size="sm"
                aria-label={`${copy.addSubtaskAction}: ${task.title}`}
                title={copy.addSubtaskAction}
                icon={<Plus size={14} strokeWidth={1.5} />}
                className="cedar-task-card__tool-btn"
                onClick={() => onToggleInlineSubtask(task.id)}
              />
              <IconButton
                variant="ghost"
                size="sm"
                aria-label={`${copy.deleteTask}: ${task.title}`}
                title={copy.deleteTask}
                icon={<Trash2 size={14} strokeWidth={1.5} />}
                className="cedar-task-card__tool-btn"
                onClick={() => onDeleteTask(task.id)}
              />
            </div>

            {hasSubtasks ? (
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
                onClick={() => onCycleStatus(task)}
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

        {isAddingSubtask ? (
          <form
            className="cedar-task-card__inline-subtask"
            onSubmit={(event) => onInlineSubtaskSubmit(event, task.id)}
          >
            <Input
              size="sm"
              autoFocus
              autoComplete="off"
              aria-label={copy.subtaskPlaceholder}
              placeholder={copy.subtaskPlaceholder}
              value={inlineSubtaskText}
              onChange={(event) => onInlineSubtaskTextChange(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  (addSubtaskBtnRef.current ?? titleBtnRef.current)?.focus();
                  onCancelInlineSubtask();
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
      </div>

      {hasSubtasks ? (
        <TaskSubtasksDisclosure
          open={isSubtasksExpanded}
          isReducedMotion={isReducedMotion}
          ariaLabel={copy.toggleSubtasks}
        >
          {task.subtasks.map((subtask) => (
            <li key={subtask.id} className="cedar-task-subtasks__item">
              <Checkbox
                checked={subtask.completed}
                strikethroughOnChecked
                onCheckedChange={() => onToggleSubtask(task.id, subtask.id)}
                label={subtask.title}
                className="cedar-task-subtasks__checkbox"
              />
            </li>
          ))}
        </TaskSubtasksDisclosure>
      ) : null}
    </m.li>
  );
});

export interface TasksSidePanelProps {
  readonly activeNote: Note | null;
  readonly activeAttachments?: readonly WorkspaceAttachment[];
  readonly controller?: NoteAiOrchestrator;
  readonly isOnline?: boolean;
  readonly hideHeading?: boolean;
  readonly aiSyncMode?: AiSyncMode;
  readonly onAiSyncModeChange?: (mode: AiSyncMode) => void;
  readonly quoteHoverStore?: NoteQuoteHoverStore;
  readonly hoveredLinkedTaskId?: string | null;
  readonly focusedTaskSignal?: { readonly taskId: string; readonly seq: number } | null;
  readonly blurFlushSignal?: number;
  readonly feedbackHandlerRef?: MutableRefObject<((instruction: string) => Promise<void>) | null>;
  readonly addTaskHandlerRef?: MutableRefObject<
    ((input: CreateWorkspaceTaskInput) => WorkspaceTaskItem | null) | null
  >;
  readonly onAiAnalyzingChange?: (analyzing: boolean) => void;
  readonly onSubmittingCaretFeedbackChange?: (submitting: boolean) => void;
  readonly onLinkedItemsChange?: (items: readonly LinkedSourceQuoteItem[]) => void;
  readonly onPanelCountsChange?: (counts: TasksSidePanelCounts) => void;
  readonly onFlushNoteSave?: (noteId?: string) => Promise<void>;
  readonly onUpdateNote?: (
    noteId: string,
    patch: NoteUpdatePatch,
    options?: { readonly immediate?: boolean },
  ) => void;
  readonly onSyncNow?: () => Promise<SyncSnapshot>;
  readonly onHoverSourceQuote?: (quote: string | null) => void;
  readonly onHoverLinkedTask?: (taskId: string | null, quote: string | null) => void;
  readonly onInspectTask?: (taskId: string) => void;
  readonly onNotify?: (notice: TasksPanelNotice) => void;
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

interface TasksSidePanelViewProps extends TasksSidePanelProps {
  readonly controller: NoteAiOrchestrator;
}

function TasksSidePanelView({
  activeNote,
  activeAttachments,
  controller,
  hideHeading = false,
  aiSyncMode = 'review',
  onAiSyncModeChange,
  quoteHoverStore,
  hoveredLinkedTaskId = null,
  focusedTaskSignal = null,
  feedbackHandlerRef,
  addTaskHandlerRef,
  onHoverSourceQuote,
  onHoverLinkedTask,
  onInspectTask,
  className,
}: TasksSidePanelViewProps): ReactNode {
  const { t, locale } = useI18n();
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion =
    Boolean(reduceMotionConfig) ||
    (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true');
  const router = useOptionalRouter();

  const {
    userId,
    isAuthenticated,
    apiBaseUrl,
    resolvedIsOnline,
    tasks,
    archivedTasks,
    inMindItems,
    counts,
    pendingProposalCount,
    extraction,
    isAnalyzing,
    quotaError,
    aiError,
    trayResolvedAll,
    aiActivityEntries,
    addTask,
    updateTask,
    toggleTaskDone,
    updateTaskStatus,
    archiveTask,
    restoreTask,
    toggleSubtask,
    addSubtask,
    updateSubtask,
    deleteSubtask,
    deleteTask,
    handleNoteFeedbackInstruction,
    handleExecuteAgentActions,
    handleRecordAgentActivity,
    handleReanalyze,
    refreshAiActivity,
    handleClearAiActivity,
    handleAcceptProposedTask,
    handleAcceptProposedEvent,
    handleAcceptProposedInMind,
    handleAcceptAllProposals,
    handleDismissProposal,
    handleDismissAllProposals,
  } = controller;

  useEffect(() => {
    if (!addTaskHandlerRef) {
      return undefined;
    }
    addTaskHandlerRef.current = addTask;
    return () => {
      if (addTaskHandlerRef.current === addTask) {
        addTaskHandlerRef.current = null;
      }
    };
  }, [addTask, addTaskHandlerRef]);

  useEffect(() => {
    if (!feedbackHandlerRef) {
      return undefined;
    }
    feedbackHandlerRef.current = handleNoteFeedbackInstruction;
    return () => {
      if (feedbackHandlerRef.current === handleNoteFeedbackInstruction) {
        feedbackHandlerRef.current = null;
      }
    };
  }, [feedbackHandlerRef, handleNoteFeedbackInstruction]);

  const [activeDock, setActiveDock] = useState<PanelDockMode>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const archivedBtnRef = useRef<HTMLButtonElement | null>(null);
  const filtersBtnRef = useRef<HTMLButtonElement | null>(null);
  const aiBtnRef = useRef<HTMLButtonElement | null>(null);
  const agentBtnRef = useRef<HTMLButtonElement | null>(null);
  const createBtnRef = useRef<HTMLButtonElement | null>(null);

  const activeDockTriggerEl =
    activeDock === 'archived'
      ? archivedBtnRef.current
      : activeDock === 'filters'
        ? filtersBtnRef.current
        : activeDock === 'ai-activity'
          ? aiBtnRef.current
          : activeDock === 'agent'
            ? agentBtnRef.current
            : activeDock === 'create'
              ? createBtnRef.current
              : null;

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [taskModalMounted, setTaskModalMounted] = useState(false);
  const [filterStatus, setFilterStatus] = useState<TasksFilterValue>('all');
  const [groupBy, setGroupBy] = useState<TasksGroupBy>('none');
  const [sortBy, setSortBy] = useState<TasksSortBy>('recent');
  const [showCompleted, setShowCompleted] = useState(true);

  const openTaskInspector = useCallback(
    (taskId: string) => {
      if (onInspectTask) {
        onInspectTask(taskId);
        return;
      }
      setTaskModalMounted(true);
      setSelectedTaskId(taskId);
    },
    [onInspectTask],
  );

  const [collapsedTaskIds, setCollapsedTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const [addingSubtaskForId, setAddingSubtaskForId] = useState<string | null>(null);
  const [inlineSubtaskText, setInlineSubtaskText] = useState('');
  const inlineSubtaskTextRef = useRef(inlineSubtaskText);
  inlineSubtaskTextRef.current = inlineSubtaskText;
  const [settlingTaskIds, setSettlingTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const settleTimersRef = useRef<Map<string, number>>(new Map());
  const lastTouchAtRef = useRef<number>(Number.NEGATIVE_INFINITY);
  const mountedRef = useRef(true);
  const lastFocusedSeqRef = useRef(0);

  // Open task detail modal when user Cmd/Ctrl-clicks an inline source quote inside NoteEditor
  useEffect(() => {
    if (focusedTaskSignal && focusedTaskSignal.seq > lastFocusedSeqRef.current) {
      lastFocusedSeqRef.current = focusedTaskSignal.seq;
      openTaskInspector(focusedTaskSignal.taskId);
    }
  }, [focusedTaskSignal, openTaskInspector]);

  useEffect(() => {
    mountedRef.current = true;
    const timers = settleTimersRef.current;
    // Warm TaskSideDock async chunk after initial paint so opening Create/Filters stays instant
    let idleHandle: number | null = null;
    let fallbackTimer: number | null = null;
    if (cachedTaskSideDock === null && typeof window !== 'undefined') {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleHandle = win.requestIdleCallback(() => {
          void loadTaskSideDock();
        });
      } else {
        fallbackTimer = window.setTimeout(() => {
          void loadTaskSideDock();
        }, 0);
      }
    }
    return () => {
      mountedRef.current = false;
      if (idleHandle !== null && typeof window !== 'undefined') {
        (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(
          idleHandle,
        );
      }
      if (fallbackTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(fallbackTimer);
      }
      for (const id of timers.values()) {
        window.clearTimeout(id);
      }
      timers.clear();
    };
  }, []);

  const handleToggleTaskDoneWithMotion = useCallback(
    (task: WorkspaceTaskItem) => {
      const willComplete = task.status !== 'done';
      toggleTaskDone(task.id);
      if (typeof window === 'undefined') {
        return;
      }
      const existing = settleTimersRef.current.get(task.id);
      if (existing !== undefined) {
        window.clearTimeout(existing);
        settleTimersRef.current.delete(task.id);
      }
      if (willComplete) {
        setSettlingTaskIds((prev) => {
          const next = new Set(prev);
          next.add(task.id);
          return next;
        });
        const timer = window.setTimeout(() => {
          settleTimersRef.current.delete(task.id);
          if (mountedRef.current) {
            setSettlingTaskIds((prev) => {
              if (!prev.has(task.id)) {
                return prev;
              }
              const next = new Set(prev);
              next.delete(task.id);
              return next;
            });
          }
        }, 680);
        settleTimersRef.current.set(task.id, timer);
      } else {
        setSettlingTaskIds((prev) => {
          if (!prev.has(task.id)) {
            return prev;
          }
          const next = new Set(prev);
          next.delete(task.id);
          return next;
        });
      }
    },
    [toggleTaskDone],
  );

  const noteQuoteCandidate = useMemo(() => extractNoteQuoteCandidate(activeNote), [activeNote]);

  const selectedTask = useMemo(
    () =>
      !onInspectTask && selectedTaskId
        ? (tasks.find((item) => item.id === selectedTaskId) ?? null)
        : null,
    [onInspectTask, selectedTaskId, tasks],
  );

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
            reanalyze: 'Re-analyze',
            cycleStatus: 'Change status',
            noTagGroup: 'General',
            noPriorityGroup: 'No priority',
            inMind: 'In mind',
            agentLabel: 'Assistant',
            agentTitle: 'Open AI assistant',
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
            reanalyze: 'Re-analizar',
            cycleStatus: 'Cambiar estado',
            noTagGroup: 'General',
            noPriorityGroup: 'Sin prioridad',
            inMind: 'En mente',
            agentLabel: 'Agente',
            agentTitle: 'Abrir asistente de IA',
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
    const dueTimestampById = sortBy === 'due' ? new Map<string, number>() : null;
    if (dueTimestampById) {
      const nowForSort = new Date();
      for (const task of sorted) {
        dueTimestampById.set(task.id, getTaskDueTimestamp(task, nowForSort));
      }
    }

    sorted.sort((a, b) => {
      if (sortBy === 'priority') {
        const diff = priorityRank(a.priority) - priorityRank(b.priority);
        if (diff !== 0) {
          return diff;
        }
      } else if (sortBy === 'title') {
        return a.title.localeCompare(b.title, locale);
      } else if (dueTimestampById) {
        const aDueTs = dueTimestampById.get(a.id) ?? Number.POSITIVE_INFINITY;
        const bDueTs = dueTimestampById.get(b.id) ?? Number.POSITIVE_INFINITY;
        if (aDueTs !== bDueTs) {
          return aDueTs - bDueTs;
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

  const handleCycleStatus = useCallback(
    (task: WorkspaceTaskItem) => {
      const nextStatus: WorkspaceTaskStatus =
        task.status === 'pending'
          ? 'in_progress'
          : task.status === 'in_progress'
            ? 'done'
            : 'pending';
      updateTaskStatus(task.id, nextStatus);
    },
    [updateTaskStatus],
  );

  const handleToggleInlineSubtask = useCallback((taskId: string) => {
    setAddingSubtaskForId((current) => (current === taskId ? null : taskId));
    setInlineSubtaskText('');
  }, []);

  const handleCancelInlineSubtask = useCallback(() => {
    setAddingSubtaskForId(null);
  }, []);

  const handleInlineSubtaskSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>, taskId: string) => {
      event.preventDefault();
      const clean = inlineSubtaskTextRef.current.trim();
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
    },
    [addSubtask],
  );

  const handleTaskTitleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    const container = panelRef.current;
    if (!container) {
      return;
    }
    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cedar-task-card__title-btn'),
    );
    const currentIndex = buttons.indexOf(event.currentTarget);
    if (currentIndex === -1 || buttons.length <= 1) {
      return;
    }
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    buttons[currentIndex + delta]?.focus();
  }, []);

  const handleProposalHoverSourceQuote = useCallback(
    (quote: string | null) => {
      quoteHoverStore?.setQuote(quote);
      onHoverSourceQuote?.(quote);
    },
    [onHoverSourceQuote, quoteHoverStore],
  );

  const taskRowCopy = useMemo<TaskRowCopy>(
    () => ({
      subtaskPlaceholder: copy.subtaskPlaceholder,
      addSubtaskAction: copy.addSubtaskAction,
      deleteTask: copy.deleteTask,
      toggleSubtasks: copy.toggleSubtasks,
      cycleStatus: copy.cycleStatus,
    }),
    [
      copy.addSubtaskAction,
      copy.cycleStatus,
      copy.deleteTask,
      copy.subtaskPlaceholder,
      copy.toggleSubtasks,
    ],
  );

  const handleViewCredits = useCallback(() => {
    router?.push('/settings', { query: { tab: 'credits' } });
  }, [router]);

  const handleToggleAiActivityDock = useCallback(() => {
    setActiveDock((curr) => {
      const next = curr === 'ai-activity' ? null : 'ai-activity';
      if (next === 'ai-activity') {
        void refreshAiActivity();
      }
      return next;
    });
  }, [refreshAiActivity]);

  const activeNoteId = activeNote?.id ?? null;
  const saveLabel = t('common.save');

  const hasNoopTasksInTray = Boolean(
    !trayResolvedAll && extraction?.tasks.some((item) => item.reconciliationAction === 'noop'),
  );

  return (
    <aside
      ref={panelRef}
      className={cn('cedar-tasks-panel', className)}
      aria-label={t('nav.tasks')}
      data-testid="tasks-side-panel"
    >
      <div className="cedar-tasks-panel__view">
        <header className="cedar-tasks-panel__header">
          <div className="cedar-tasks-panel__heading-group">
            {hideHeading ? (
              <span className="cedar-tasks-panel__count cedar-tabular" aria-label={copy.pending}>
                {counts.open}{' '}
                {counts.open === 1
                  ? locale === 'en'
                    ? 'open'
                    : 'pendiente'
                  : locale === 'en'
                    ? 'open'
                    : 'pendientes'}
              </span>
            ) : (
              <>
                <h2 className="cedar-tasks-panel__title">{t('nav.tasks')}</h2>
                {counts.open > 0 ? (
                  <RollingNumber
                    value={counts.open}
                    className="cedar-tasks-panel__count"
                    aria-label={copy.pending}
                  />
                ) : null}
              </>
            )}
          </div>

          <div className="cedar-tasks-panel__actions">
            <button
              ref={archivedBtnRef}
              type="button"
              aria-label={copy.archivedLabel}
              title={copy.archivedLabel}
              aria-expanded={activeDock === 'archived'}
              data-active={activeDock === 'archived' ? 'true' : undefined}
              className="cedar-tasks-panel__icon-action cedar-pressable"
              onPointerEnter={() => void loadTaskSideDock()}
              onClick={() => setActiveDock((curr) => (curr === 'archived' ? null : 'archived'))}
            >
              <Archive size={17} strokeWidth={1.6} aria-hidden="true" />
            </button>

            <button
              ref={filtersBtnRef}
              type="button"
              aria-label={copy.filterTasks}
              title={copy.filterTasks}
              aria-expanded={activeDock === 'filters'}
              data-active={activeDock === 'filters' || hasCustomFilters ? 'true' : undefined}
              className="cedar-tasks-panel__icon-action cedar-pressable"
              onPointerEnter={() => void loadTaskSideDock()}
              onClick={() => setActiveDock((curr) => (curr === 'filters' ? null : 'filters'))}
            >
              <ListFilter size={17} strokeWidth={1.6} aria-hidden="true" />
              {hasCustomFilters ? (
                <span className="cedar-tasks-panel__filter-dot" aria-hidden="true" />
              ) : null}
            </button>

            <button
              ref={aiBtnRef}
              type="button"
              aria-label={t('ai.activityTitle')}
              title={t('ai.activityTitle')}
              aria-expanded={activeDock === 'ai-activity'}
              data-active={activeDock === 'ai-activity' ? 'true' : undefined}
              className={cn(
                'cedar-tasks-panel__ai-btn cedar-pressable',
                activeNote?.aiEnabled && 'cedar-tasks-panel__ai-btn--active',
              )}
              onClick={handleToggleAiActivityDock}
            >
              <Sparkles size={16} strokeWidth={1.6} aria-hidden="true" />
              <TasksPanelCreditsBadge />
            </button>

            <button
              ref={agentBtnRef}
              type="button"
              aria-label={copy.agentTitle}
              title={copy.agentTitle}
              aria-expanded={activeDock === 'agent'}
              data-active={activeDock === 'agent' ? 'true' : undefined}
              data-testid="tasks-agent-trigger"
              className="cedar-tasks-panel__agent-btn cedar-pressable"
              onClick={() => setActiveDock((curr) => (curr === 'agent' ? null : 'agent'))}
            >
              <Bot size={15} strokeWidth={1.65} aria-hidden="true" />
              <span>{copy.agentLabel}</span>
            </button>

            <button
              ref={createBtnRef}
              type="button"
              aria-label={copy.newTask}
              title={copy.newTask}
              aria-expanded={activeDock === 'create'}
              className="cedar-tasks-panel__add-btn cedar-pressable"
              onPointerEnter={() => void loadTaskSideDock()}
              onClick={() => setActiveDock((curr) => (curr === 'create' ? null : 'create'))}
            >
              <Plus size={18} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div
          className="cedar-tasks-panel__frame"
          data-empty={tasks.length === 0 ? 'true' : undefined}
        >
          <div className="cedar-tasks-panel__scroll cedar-scroll-contain">
            {activeNote?.aiEnabled ? (
              aiSyncMode === 'auto' ? (
                quotaError === 'INSUFFICIENT_CREDITS' || aiError !== null ? (
                  <Suspense fallback={null}>
                    {quotaError === 'INSUFFICIENT_CREDITS' ? (
                      <AiProposalQuotaCreditsBridge
                        extraction={null}
                        isAnalyzing={false}
                        thinkingState="idle"
                        quotaError={quotaError}
                        errorMessage={aiError}
                        aiEnabled={activeNote.aiEnabled}
                        locale={locale}
                        onReanalyze={handleReanalyze}
                        onViewCredits={handleViewCredits}
                      />
                    ) : (
                      <LazyAiProposalTray
                        extraction={null}
                        isAnalyzing={false}
                        thinkingState="idle"
                        quotaError={quotaError}
                        errorMessage={aiError}
                        aiEnabled={activeNote.aiEnabled}
                        locale={locale}
                        onReanalyze={handleReanalyze}
                        onViewCredits={handleViewCredits}
                      />
                    )}
                  </Suspense>
                ) : null
              ) : (
                <>
                  <Suspense fallback={null}>
                    {quotaError === 'INSUFFICIENT_CREDITS' ? (
                      <AiProposalQuotaCreditsBridge
                        extraction={trayResolvedAll ? null : extraction}
                        isAnalyzing={isAnalyzing}
                        thinkingState={isAnalyzing ? 'thinking' : 'idle'}
                        quotaError={quotaError}
                        errorMessage={aiError}
                        aiEnabled={activeNote.aiEnabled}
                        locale={locale}
                        onAcceptTask={handleAcceptProposedTask}
                        onAcceptEvent={handleAcceptProposedEvent}
                        onAcceptInMind={handleAcceptProposedInMind}
                        onAcceptAll={handleAcceptAllProposals}
                        onDismissProposal={handleDismissProposal}
                        onDismissAll={handleDismissAllProposals}
                        onReanalyze={handleReanalyze}
                        onViewCredits={handleViewCredits}
                        onHoverSourceQuote={handleProposalHoverSourceQuote}
                      />
                    ) : (
                      <LazyAiProposalTray
                        extraction={trayResolvedAll ? null : extraction}
                        isAnalyzing={isAnalyzing}
                        thinkingState={isAnalyzing ? 'thinking' : 'idle'}
                        quotaError={quotaError}
                        errorMessage={aiError}
                        aiEnabled={activeNote.aiEnabled}
                        locale={locale}
                        onAcceptTask={handleAcceptProposedTask}
                        onAcceptEvent={handleAcceptProposedEvent}
                        onAcceptInMind={handleAcceptProposedInMind}
                        onAcceptAll={handleAcceptAllProposals}
                        onDismissProposal={handleDismissProposal}
                        onDismissAll={handleDismissAllProposals}
                        onReanalyze={handleReanalyze}
                        onViewCredits={handleViewCredits}
                        onHoverSourceQuote={handleProposalHoverSourceQuote}
                      />
                    )}
                  </Suspense>

                  {!isAnalyzing &&
                  quotaError !== 'INSUFFICIENT_CREDITS' &&
                  aiError === null &&
                  hasNoteExtractableContent(activeNote, activeAttachments) &&
                  (trayResolvedAll ||
                    (extraction === null && activeNote.aiStatus === 'ready') ||
                    (extraction !== null && pendingProposalCount === 0 && !hasNoopTasksInTray)) ? (
                    <div className="cedar-tasks-panel__ai-reanalyze-row">
                      <span className="cedar-tasks-panel__ai-reanalyze-label">{copy.aiReady}</span>
                      <button
                        type="button"
                        className="cedar-tasks-panel__ai-reanalyze-btn cedar-pressable"
                        onClick={handleReanalyze}
                      >
                        <RefreshCw size={12} strokeWidth={1.5} aria-hidden="true" />
                        <span>{copy.reanalyze}</span>
                      </button>
                    </div>
                  ) : null}
                </>
              )
            ) : null}

            {tasks.length === 0 ? (
              <div className="cedar-quiet-empty cedar-flow-in">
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
            ) : visibleTasks.length === 0 ? (
              <div className="cedar-quiet-empty cedar-flow-in">
                <span className="cedar-quiet-empty__icon" aria-hidden="true">
                  <ListFilter size={32} strokeWidth={1.5} />
                </span>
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
                      <AnimatePresence initial={false}>
                        {group.items.map((task, idx) => (
                          <TaskRowItem
                            key={task.id}
                            task={task}
                            index={idx}
                            activeNoteId={activeNoteId}
                            locale={locale}
                            isSubtasksExpanded={!collapsedTaskIds.has(task.id)}
                            isAddingSubtask={addingSubtaskForId === task.id}
                            inlineSubtaskText={
                              addingSubtaskForId === task.id ? inlineSubtaskText : ''
                            }
                            isJustSettling={settlingTaskIds.has(task.id)}
                            isReducedMotion={isReducedMotion}
                            isPropQuoteLit={
                              hoveredLinkedTaskId !== null && hoveredLinkedTaskId === task.id
                            }
                            quoteHoverStore={quoteHoverStore}
                            lastTouchAtRef={lastTouchAtRef}
                            copy={taskRowCopy}
                            saveLabel={saveLabel}
                            onToggleTaskDone={handleToggleTaskDoneWithMotion}
                            onInspectTask={openTaskInspector}
                            onTitleKeyDown={handleTaskTitleKeyDown}
                            onToggleInlineSubtask={handleToggleInlineSubtask}
                            onCancelInlineSubtask={handleCancelInlineSubtask}
                            onInlineSubtaskTextChange={setInlineSubtaskText}
                            onInlineSubtaskSubmit={handleInlineSubtaskSubmit}
                            onDeleteTask={deleteTask}
                            onToggleSubtasksVisibility={toggleSubtasksVisibility}
                            onCycleStatus={handleCycleStatus}
                            onToggleSubtask={toggleSubtask}
                            onHoverSourceQuote={onHoverSourceQuote}
                            onHoverLinkedTask={onHoverLinkedTask}
                          />
                        ))}
                      </AnimatePresence>
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>

          {inMindItems.length > 0 ? (
            <button
              type="button"
              className="cedar-tasks-panel__in-mind-link cedar-pressable"
              data-testid="tasks-panel-in-mind-link"
              onClick={() => router?.push('/tasks', { query: { view: 'in_mind' } })}
            >
              <span className="cedar-tasks-panel__in-mind-lead">
                <Lightbulb size={15} strokeWidth={1.5} aria-hidden="true" />
                <span>{copy.inMind}</span>
              </span>
              <span className="cedar-tasks-panel__in-mind-meta">
                <span className="cedar-tabular">{inMindItems.length}</span>
                <ChevronRight size={13} strokeWidth={1.5} aria-hidden="true" />
              </span>
            </button>
          ) : null}
        </div>
      </div>

      {/* ── True Trigger-to-Modal Floating 38px Liquid Morph Overlay ── */}
      <LiquidMorphOverlay
        open={activeDock !== null}
        morphKey={activeDock}
        onClose={() => setActiveDock(null)}
        triggerEl={activeDockTriggerEl}
        hostRef={panelRef}
      >
        <Suspense fallback={null}>
          {activeDock === 'ai-activity' ? (
            <AiActivityCreditsBridge
              entries={aiActivityEntries}
              aiSyncMode={aiSyncMode}
              onAiSyncModeChange={onAiSyncModeChange}
              locale={locale}
              onClose={() => setActiveDock(null)}
              onViewCreditDetails={
                router
                  ? () => {
                      setActiveDock(null);
                      router.push('/settings', { query: { tab: 'credits' } });
                    }
                  : undefined
              }
              onClearLocalHistory={handleClearAiActivity}
            />
          ) : activeDock === 'agent' ? (
            <LazyAgentAssistantPanel
              userId={userId}
              activeNote={activeNote}
              tasks={tasks}
              apiBaseUrl={apiBaseUrl}
              isAuthenticated={isAuthenticated}
              isOnline={resolvedIsOnline}
              locale={locale}
              onExecuteActions={handleExecuteAgentActions}
              onRecordActivity={handleRecordAgentActivity}
              onClose={() => setActiveDock(null)}
              className="cedar-dock-card--inline"
            />
          ) : (
            (() => {
              const DockComponent = cachedTaskSideDock ?? LazyTaskSideDock;
              return (
                <DockComponent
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
              );
            })()
          )}
        </Suspense>
      </LiquidMorphOverlay>

      {/* ── Standalone Task Inspector fallback (when NotesWorkspace isn't hosting it as a sibling) ── */}
      {!onInspectTask && taskModalMounted ? (
        <Suspense fallback={null}>
          <LazyTaskDetailModal
            task={selectedTask}
            locale={locale}
            onClose={() => setSelectedTaskId(null)}
            onUpdateTask={updateTask}
            onToggleSubtask={toggleSubtask}
            onAddSubtask={addSubtask}
            onUpdateSubtask={updateSubtask}
            onDeleteSubtask={deleteSubtask}
            onArchiveTask={archiveTask}
            onDeleteTask={deleteTask}
          />
        </Suspense>
      ) : null}
    </aside>
  );
}

function TasksSidePanelStandalone(props: TasksSidePanelProps): ReactNode {
  const controller = useNoteAiOrchestrator({
    activeNote: props.activeNote,
    attachments: props.activeAttachments,
    isOnline: props.isOnline,
    aiSyncMode: props.aiSyncMode,
    blurFlushSignal: props.blurFlushSignal,
    onUpdateNote: props.onUpdateNote,
    onAiAnalyzingChange: props.onAiAnalyzingChange,
    onSubmittingCaretFeedbackChange: props.onSubmittingCaretFeedbackChange,
    onLinkedItemsChange: props.onLinkedItemsChange,
    onPanelCountsChange: props.onPanelCountsChange,
    onFlushNoteSave: props.onFlushNoteSave,
    onSyncNow: props.onSyncNow,
    onNotify: props.onNotify,
  });

  return <TasksSidePanelView {...props} controller={controller} />;
}

export const TasksSidePanel = memo(function TasksSidePanel(props: TasksSidePanelProps): ReactNode {
  if (props.controller) {
    return <TasksSidePanelView {...props} controller={props.controller} />;
  }
  return <TasksSidePanelStandalone {...props} />;
});
