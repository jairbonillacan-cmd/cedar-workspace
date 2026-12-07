import type {
  AiExtractionOutput,
  ProposedEvent,
  ProposedInMind,
  ProposedTask,
  TaskPriority,
} from '@cedar/domain';
import type { WorkspaceCalendarEvent } from '../calendar';
import type { WorkspaceInMindItem } from './useInMindItems';
import type { WorkspaceTaskItem } from './useWorkspaceTasks';

export const AI_EXTRACT_SENTENCE_DEBOUNCE_MS = 1000;
export const AI_EXTRACT_IDLE_DEBOUNCE_MS = 2800;
export const AI_EXTRACT_MAX_WAIT_MS = 6000;

export const AI_SYNC_MODE_STORAGE_KEY = 'cedar-ai-sync-mode';
export const AGENT_AUTO_MODE_STORAGE_KEY = 'cedar-agent-auto-mode';

export type AiSyncMode = 'auto' | 'review';

export function readAiSyncMode(storage?: Pick<Storage, 'getItem'> | null): AiSyncMode {
  try {
    const target =
      storage === undefined
        ? typeof window !== 'undefined'
          ? window.localStorage
          : null
        : storage;
    const raw = target?.getItem(AI_SYNC_MODE_STORAGE_KEY);
    return raw === 'review' ? 'review' : 'auto';
  } catch {
    return 'auto';
  }
}

export function writeAiSyncMode(mode: AiSyncMode, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const target =
      storage === undefined
        ? typeof window !== 'undefined'
          ? window.localStorage
          : null
        : storage;
    target?.setItem(AI_SYNC_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore restricted storage mode errors.
  }
}

export function readAgentAutoMode(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const target =
      storage === undefined
        ? typeof window !== 'undefined'
          ? window.localStorage
          : null
        : storage;
    const raw = target?.getItem(AGENT_AUTO_MODE_STORAGE_KEY);
    return raw !== 'false';
  } catch {
    return true;
  }
}

export function writeAgentAutoMode(
  enabled: boolean,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target =
      storage === undefined
        ? typeof window !== 'undefined'
          ? window.localStorage
          : null
        : storage;
    target?.setItem(AGENT_AUTO_MODE_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore restricted storage mode errors.
  }
}

/**
 * Detects natural writing boundaries (sentence punctuation, blank paragraph break,
 * or a new list item line) where running reconciliation feels instantaneous without
 * interrupting mid-word typing.
 */
export function hasNaturalWritingBoundary(markdown: string): boolean {
  if (!markdown || markdown.trim().length === 0) {
    return false;
  }
  // Blank paragraph break at end of note
  if (/\r?\n[ \t]*\r?\n[ \t]*$/u.test(markdown)) {
    return true;
  }
  // Newline immediately following a bullet or numbered list item
  if (/(?:^|\r?\n)[ \t]*(?:[-*+•]|\d+[.)])[ \t]+\S[^\r\n]*\r?\n[ \t]*$/u.test(markdown)) {
    return true;
  }
  // Completed sentence ending in punctuation
  const trimmedEnd = markdown.trimEnd();
  if (/[.!?…]["')\]»]*$/u.test(trimmedEnd)) {
    return true;
  }
  return false;
}

export function resolveSmartExtractionDelayMs(markdown: string): number {
  return hasNaturalWritingBoundary(markdown)
    ? AI_EXTRACT_SENTENCE_DEBOUNCE_MS
    : AI_EXTRACT_IDLE_DEBOUNCE_MS;
}

export function normalizeReconciliationKey(value: string | null | undefined): string {
  if (!value) {
    return '';
  }
  return value
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface AutoTaskUpdateAction {
  readonly taskId: string;
  readonly previous: WorkspaceTaskItem;
  readonly title?: string;
  readonly description?: string | null;
  readonly priority?: TaskPriority;
  readonly dueAt?: string | null;
  readonly tag?: string | null;
  readonly sourceQuote?: string;
  readonly subtasksToAdd: readonly string[];
}

export interface AutoReconciliationPlan {
  readonly tasksToCreate: readonly ProposedTask[];
  readonly tasksToUpdate: readonly AutoTaskUpdateAction[];
  readonly eventsToCreate: readonly ProposedEvent[];
  readonly inMindToCreate: readonly ProposedInMind[];
  readonly primaryTag: string | null;
}

function findMatchingWorkspaceTask(
  proposal: ProposedTask,
  existingTasks: readonly WorkspaceTaskItem[],
  activeNoteId: string,
): WorkspaceTaskItem | null {
  if (proposal.targetEntityId) {
    const byId = existingTasks.find((task) => task.id === proposal.targetEntityId);
    if (byId) {
      return byId;
    }
  }

  const proposalTitleKey = normalizeReconciliationKey(proposal.title);
  const proposalQuoteKey = normalizeReconciliationKey(proposal.sourceQuote);

  // Prefer matching within the same note first
  const ordered = [
    ...existingTasks.filter((task) => task.noteId === activeNoteId),
    ...existingTasks.filter((task) => task.noteId !== activeNoteId),
  ];

  for (const existing of ordered) {
    const existingTitleKey = normalizeReconciliationKey(existing.title);
    if (proposalTitleKey.length > 0 && existingTitleKey === proposalTitleKey) {
      return existing;
    }
    const existingQuoteKey = normalizeReconciliationKey(existing.sourceQuote);
    if (
      proposalQuoteKey.length >= 6 &&
      existingQuoteKey.length >= 6 &&
      existingQuoteKey === proposalQuoteKey
    ) {
      return existing;
    }
  }

  return null;
}

function findMatchingWorkspaceEvent(
  proposal: ProposedEvent,
  existingEvents: readonly WorkspaceCalendarEvent[],
): WorkspaceCalendarEvent | null {
  const proposalTitleKey = normalizeReconciliationKey(proposal.title);
  const proposalQuoteKey = normalizeReconciliationKey(proposal.sourceQuote);

  for (const existing of existingEvents) {
    if (
      proposalTitleKey.length > 0 &&
      normalizeReconciliationKey(existing.title) === proposalTitleKey
    ) {
      return existing;
    }
    if (
      proposalQuoteKey.length >= 6 &&
      normalizeReconciliationKey(existing.notes) === proposalQuoteKey
    ) {
      return existing;
    }
  }
  return null;
}

function findMatchingWorkspaceInMind(
  proposal: ProposedInMind,
  existingInMind: readonly WorkspaceInMindItem[],
): WorkspaceInMindItem | null {
  const proposalTitleKey = normalizeReconciliationKey(proposal.title);
  const proposalQuoteKey = normalizeReconciliationKey(proposal.sourceQuote);

  for (const existing of existingInMind) {
    if (
      proposalTitleKey.length > 0 &&
      normalizeReconciliationKey(existing.title) === proposalTitleKey
    ) {
      return existing;
    }
    if (
      proposalQuoteKey.length >= 6 &&
      normalizeReconciliationKey(existing.sourceQuote) === proposalQuoteKey
    ) {
      return existing;
    }
  }
  return null;
}

/**
 * Computes a clean, duplicate-free reconciliation plan from a fresh AI extraction
 * against current workspace tasks, events, and in-mind items.
 */
export function computeAutoReconciliationPlan(params: {
  readonly extraction: AiExtractionOutput;
  readonly activeNoteId: string;
  readonly existingTasks: readonly WorkspaceTaskItem[];
  readonly existingEvents: readonly WorkspaceCalendarEvent[];
  readonly existingInMind: readonly WorkspaceInMindItem[];
  readonly formatDue: (dueAt: string | null | undefined) => {
    readonly dueLabel: string | null;
    readonly dueTime: string | null;
  };
}): AutoReconciliationPlan {
  const { extraction, activeNoteId, existingTasks, existingEvents, existingInMind, formatDue } =
    params;

  const primaryTag = extraction.tags[0]?.name ?? null;
  const tasksToCreate: ProposedTask[] = [];
  const tasksToUpdate: AutoTaskUpdateAction[] = [];
  const seenCreateTaskKeys = new Set<string>();
  const updatedTaskIds = new Set<string>();

  for (const proposal of extraction.tasks) {
    const matched = findMatchingWorkspaceTask(proposal, existingTasks, activeNoteId);

    if (!matched) {
      if (proposal.reconciliationAction === 'noop') {
        continue;
      }
      const dedupeKey = normalizeReconciliationKey(proposal.title);
      if (dedupeKey.length > 0 && seenCreateTaskKeys.has(dedupeKey)) {
        continue;
      }
      if (dedupeKey.length > 0) {
        seenCreateTaskKeys.add(dedupeKey);
      }
      tasksToCreate.push(proposal);
      continue;
    }

    if (updatedTaskIds.has(matched.id)) {
      continue;
    }

    // Check if an existing task needs an incremental update (priority, due, title, sourceQuote, or new subtasks)
    const { dueLabel, dueTime } = formatDue(proposal.dueAt);
    const existingSubtaskKeys = new Set(
      matched.subtasks.map((sub) => normalizeReconciliationKey(sub.title)),
    );
    const subtasksToAdd = (proposal.subtasks ?? []).filter((subTitle) => {
      const key = normalizeReconciliationKey(subTitle);
      return key.length > 0 && !existingSubtaskKeys.has(key);
    });

    const priorityChanged =
      proposal.reconciliationAction === 'update' && proposal.priority !== matched.priority;
    const dueChanged =
      proposal.dueAt !== undefined &&
      proposal.dueAt !== null &&
      (dueLabel !== (matched.dueLabel ?? null) || dueTime !== (matched.dueTime ?? null));
    const quoteMissing = !matched.sourceQuote && proposal.sourceQuote.trim().length > 0;
    const titleChanged =
      proposal.reconciliationAction === 'update' &&
      normalizeReconciliationKey(proposal.title) !== normalizeReconciliationKey(matched.title);

    if (priorityChanged || dueChanged || quoteMissing || titleChanged || subtasksToAdd.length > 0) {
      updatedTaskIds.add(matched.id);
      tasksToUpdate.push({
        taskId: matched.id,
        previous: matched,
        ...(titleChanged ? { title: proposal.title } : {}),
        ...(priorityChanged ? { priority: proposal.priority } : {}),
        ...(dueChanged ? { dueAt: proposal.dueAt } : {}),
        ...(quoteMissing ? { sourceQuote: proposal.sourceQuote } : {}),
        ...(primaryTag && !matched.tag ? { tag: primaryTag } : {}),
        subtasksToAdd,
      });
    }
  }

  const eventsToCreate: ProposedEvent[] = [];
  const seenEventKeys = new Set<string>();
  for (const proposal of extraction.events) {
    if (proposal.reconciliationAction === 'noop') {
      continue;
    }
    if (findMatchingWorkspaceEvent(proposal, existingEvents)) {
      continue;
    }
    const key = normalizeReconciliationKey(proposal.title);
    if (key.length > 0 && seenEventKeys.has(key)) {
      continue;
    }
    if (key.length > 0) {
      seenEventKeys.add(key);
    }
    eventsToCreate.push(proposal);
  }

  const inMindToCreate: ProposedInMind[] = [];
  const seenInMindKeys = new Set<string>();
  for (const proposal of extraction.inMindItems) {
    if (proposal.reconciliationAction === 'noop') {
      continue;
    }
    if (findMatchingWorkspaceInMind(proposal, existingInMind)) {
      continue;
    }
    const key = normalizeReconciliationKey(proposal.title);
    if (key.length > 0 && seenInMindKeys.has(key)) {
      continue;
    }
    if (key.length > 0) {
      seenInMindKeys.add(key);
    }
    inMindToCreate.push(proposal);
  }

  return {
    tasksToCreate,
    tasksToUpdate,
    eventsToCreate,
    inMindToCreate,
    primaryTag,
  };
}
