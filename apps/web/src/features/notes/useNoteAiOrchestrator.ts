import type { CreateCalendarEventInput, CreateInMindInput } from '@cedar/api-client/lite';
import type {
  AgentAction,
  AiActivityEntry,
  AiExtractionOutput,
  ApiErrorCode,
  Note,
  ProposedEvent,
  ProposedInMind,
  ProposedTag,
  ProposedTask,
  ReconciliationAction,
} from '@cedar/domain';
import type { SyncSnapshot } from '@cedar/sync-core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuthState } from '../../lib/auth-context';
import { useApiClient } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import {
  enqueueOfflineEntityMutation,
  hasPendingOfflineEntityCreate,
  hasPendingOfflineEntityDelete,
  isBrowserOffline,
  isRetryableEntityError,
} from '../../lib/offline-entity-queue';
import { resolveLocalTimezone } from '../../lib/runtime-utils';
import {
  ALL_DAY_DURATION_THRESHOLD_MINUTES,
  type CreateWorkspaceEventInput,
  type WorkspaceCalendarEvent,
  addDaysToDateIso,
  clampDurationMinutes,
  clampHour,
  generateEventId,
  parseLocalDateIso,
  readStoredWorkspaceEvents,
  snapMinuteToQuarter,
  toLocalDateIso,
  writeStoredWorkspaceEvents,
} from '../calendar/calendar-date-utils';
import type { AcceptedProposalsBundle, ProposalKind } from './AiProposalTray';
import {
  AI_ACTIVITY_EVENTS,
  type LocalAiActivityEntry,
  appendLocalAiActivity,
  buildAiActivityStorageKey,
  readLocalAiActivity,
} from './aiActivityStorage';
import { isAiAbortError, isAiQuotaError, isAiRemoteError } from './aiErrors';
import {
  AI_EXTRACT_MAX_WAIT_MS,
  type AiSyncMode,
  computeAutoReconciliationPlan,
  resolveSmartExtractionDelayMs,
} from './aiNoteScheduler';

let aiExtractionEnginePromise: Promise<typeof import('./aiExtractionEngine')> | null = null;
function loadAiExtractionEngine(): Promise<typeof import('./aiExtractionEngine')> {
  if (!aiExtractionEnginePromise) {
    aiExtractionEnginePromise = import('./aiExtractionEngine');
  }
  return aiExtractionEnginePromise;
}
import type { LinkedSourceQuoteItem } from './sourceQuotesExtension';
import {
  type CreateWorkspaceInMindInput,
  IN_MIND_STORAGE_PREFIX,
  IN_MIND_SYNC_EVENT,
  type WorkspaceInMindItem,
  generateInMindId,
  readStoredInMindItems,
  writeStoredInMindItems,
} from './useInMindItems';
import {
  type NoteUpdatePatch,
  type WorkspaceAttachment,
  normalizeNoteTagSlugs,
} from './useNotesWorkspace';
import { type UndoableTaskNotice, useUndoableTaskActions } from './useUndoableTaskActions';
import {
  type CreateWorkspaceTaskInput,
  type UpdateWorkspaceTaskPatch,
  type WorkspaceTaskItem,
  type WorkspaceTaskStatus,
  useWorkspaceTasks,
} from './useWorkspaceTasks';

export const AI_EXTRACT_DEBOUNCE_MS = 2000;

export interface TasksSidePanelCounts {
  readonly openTaskCount: number;
  readonly linkedTaskCount: number;
  readonly pendingProposalCount: number;
}

export type TasksPanelNotice = UndoableTaskNotice;

export interface WorkspaceTaskCounts {
  readonly all: number;
  readonly open: number;
  readonly linkedOpen: number;
  readonly pending: number;
  readonly inProgress: number;
  readonly done: number;
}

export interface AgentActivityMeta {
  readonly summary: string;
  readonly modelId: string;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly creditsCharged: number;
  readonly itemsCreated: number;
  readonly itemsUpdated: number;
  readonly source: 'remote' | 'local';
}

export interface UseNoteAiOrchestratorOptions {
  readonly enabled?: boolean;
  readonly activeNote: Note | null;
  readonly attachments?: readonly WorkspaceAttachment[];
  readonly isOnline?: boolean;
  readonly aiSyncMode?: AiSyncMode;
  readonly blurFlushSignal?: number;
  readonly onUpdateNote?: (
    noteId: string,
    patch: NoteUpdatePatch,
    options?: { readonly immediate?: boolean },
  ) => void;
  readonly onAiAnalyzingChange?: (analyzing: boolean) => void;
  readonly onSubmittingCaretFeedbackChange?: (submitting: boolean) => void;
  readonly onLinkedItemsChange?: (items: readonly LinkedSourceQuoteItem[]) => void;
  readonly onPanelCountsChange?: (counts: TasksSidePanelCounts) => void;
  readonly onFlushNoteSave?: (noteId?: string) => Promise<void>;
  readonly onSyncNow?: () => Promise<SyncSnapshot>;
  readonly onNotify?: (notice: TasksPanelNotice) => void;
}

export interface NoteAiOrchestrator {
  readonly userId: string;
  readonly isAuthenticated: boolean;
  readonly apiBaseUrl: string;
  readonly resolvedIsOnline: boolean;
  readonly tasks: readonly WorkspaceTaskItem[];
  readonly archivedTasks: readonly WorkspaceTaskItem[];
  readonly allTasks: readonly WorkspaceTaskItem[];
  readonly inMindItems: readonly WorkspaceInMindItem[];
  readonly counts: WorkspaceTaskCounts;
  readonly pendingProposalCount: number;
  readonly panelCounts: TasksSidePanelCounts;
  readonly linkedQuoteItems: readonly LinkedSourceQuoteItem[];
  readonly extraction: AiExtractionOutput | null;
  readonly isAnalyzing: boolean;
  readonly isSubmittingCaretFeedback: boolean;
  readonly quotaError: ApiErrorCode | null;
  readonly aiError: string | null;
  readonly trayResolvedAll: boolean;
  readonly aiActivityEntries: readonly LocalAiActivityEntry[];
  readonly addTask: (input: CreateWorkspaceTaskInput) => WorkspaceTaskItem | null;
  readonly addTasksBatch: (inputs: readonly CreateWorkspaceTaskInput[]) => WorkspaceTaskItem[];
  readonly updateTask: (taskId: string, patch: UpdateWorkspaceTaskPatch) => void;
  readonly toggleTaskDone: (taskId: string) => void;
  readonly updateTaskStatus: (taskId: string, status: WorkspaceTaskStatus) => void;
  readonly archiveTask: (taskId: string) => void;
  readonly restoreTask: (taskId: string) => void;
  readonly toggleSubtask: (taskId: string, subtaskId: string) => void;
  readonly addSubtask: (taskId: string, title: string) => void;
  readonly updateSubtask: (taskId: string, subtaskId: string, title: string) => void;
  readonly deleteSubtask: (taskId: string, subtaskId: string) => void;
  readonly deleteTask: (taskId: string) => void;
  readonly handleNoteFeedbackInstruction: (instruction: string) => Promise<void>;
  readonly handleExecuteAgentActions: (actions: readonly AgentAction[]) => readonly string[];
  readonly handleRecordAgentActivity: (meta: AgentActivityMeta) => void;
  readonly handleReanalyze: () => void;
  readonly reanalyzeNote: (
    overrides?: Partial<Pick<Note, 'title' | 'body' | 'transcript'>>,
  ) => void;
  readonly refreshAiActivity: () => Promise<void>;
  readonly handleClearAiActivity: () => void;
  readonly handleAcceptProposedTask: (proposal: ProposedTask, index?: number) => void;
  readonly handleAcceptProposedEvent: (proposal: ProposedEvent, index?: number) => void;
  readonly handleAcceptProposedInMind: (proposal: ProposedInMind, index?: number) => void;
  readonly handleAcceptAllProposals: (bundle: AcceptedProposalsBundle) => void;
  readonly handleDismissProposal: (kind: ProposalKind, index: number, sourceQuote: string) => void;
  readonly handleDismissAllProposals: () => void;
}

type ExtractableNoteSnapshot = Pick<Note, 'id' | 'title' | 'body' | 'transcript' | 'aiEnabled'> & {
  readonly attachments?: Note['attachments'];
  readonly workspaceAttachments?: readonly WorkspaceAttachment[];
};

const shortDateFormatters: Partial<Record<'es' | 'en', Intl.DateTimeFormat>> = {};

function getShortDateFormatter(locale: 'es' | 'en'): Intl.DateTimeFormat {
  let formatter = shortDateFormatters[locale];
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
      day: 'numeric',
      month: 'short',
    });
    shortDateFormatters[locale] = formatter;
  }
  return formatter;
}

const EVENTS_STORAGE_PREFIX = 'cedar-workspace-events-v1';
const EVENTS_SYNC_EVENT = 'cedar-workspace-events-updated';
const MS_PER_DAY = 86_400_000;

type LinkedWorkspaceCalendarEvent = WorkspaceCalendarEvent & {
  readonly sourceNoteId?: string | null;
  readonly sourceQuote?: string | null;
};

type CreateOrchestratorEventInput = CreateWorkspaceEventInput & {
  readonly sourceNoteId?: string | null;
  readonly sourceQuote?: string | null;
};

function buildEventsStorageKey(userId: string): string {
  return `${EVENTS_STORAGE_PREFIX}:${userId || 'local'}`;
}

function buildInMindStorageKey(userId: string): string {
  return `${IN_MIND_STORAGE_PREFIX}:${userId || 'local'}`;
}

function readStoredWorkspaceEventsWithLinks(userId: string): LinkedWorkspaceCalendarEvent[] {
  const sanitized = readStoredWorkspaceEvents(userId);
  if (typeof window === 'undefined' || !window.localStorage) {
    return sanitized;
  }
  try {
    const raw = window.localStorage.getItem(buildEventsStorageKey(userId));
    if (!raw) {
      return sanitized;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return sanitized;
    }
    const linkMetaById = new Map<
      string,
      { readonly sourceNoteId?: string | null; readonly sourceQuote?: string | null }
    >();
    for (const entry of parsed) {
      if (typeof entry !== 'object' || entry === null) {
        continue;
      }
      const rec = entry as Record<string, unknown>;
      if (typeof rec.id !== 'string') {
        continue;
      }
      const sourceNoteId =
        typeof rec.sourceNoteId === 'string' && rec.sourceNoteId.trim().length > 0
          ? rec.sourceNoteId.trim()
          : null;
      const sourceQuote =
        typeof rec.sourceQuote === 'string' && rec.sourceQuote.trim().length > 0
          ? rec.sourceQuote.trim()
          : null;
      if (sourceNoteId !== null || sourceQuote !== null) {
        linkMetaById.set(rec.id, { sourceNoteId, sourceQuote });
      }
    }
    if (linkMetaById.size === 0) {
      return sanitized;
    }
    return sanitized.map((event) => {
      const existingMeta = event as LinkedWorkspaceCalendarEvent;
      const storedMeta = linkMetaById.get(event.id);
      if (!storedMeta) {
        return existingMeta;
      }
      return {
        ...existingMeta,
        sourceNoteId: existingMeta.sourceNoteId ?? storedMeta.sourceNoteId ?? null,
        sourceQuote: existingMeta.sourceQuote ?? storedMeta.sourceQuote ?? null,
      };
    });
  } catch {
    return sanitized;
  }
}

function clampNudgeIntervalDays(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 3;
  }
  return Math.max(1, Math.min(60, Math.round(value)));
}

function sortEventsChronologically<T extends WorkspaceCalendarEvent>(events: readonly T[]): T[] {
  return [...events].sort((a, b) => {
    const dateDiff = a.dateIso.localeCompare(b.dateIso);
    if (dateDiff !== 0) {
      return dateDiff;
    }
    const startDiff = a.startHour * 60 + a.startMinute - (b.startHour * 60 + b.startMinute);
    if (startDiff !== 0) {
      return startDiff;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });
}

function formatProposedTaskDue(
  dueAt: string | null | undefined,
  locale: 'es' | 'en',
): { readonly dueLabel: string | null; readonly dueTime: string | null } {
  if (!dueAt) {
    return { dueLabel: null, dueTime: null };
  }
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) {
    return { dueLabel: null, dueTime: null };
  }

  const now = new Date();
  const dateIso = toLocalDateIso(date);
  const todayIso = toLocalDateIso(now);
  const tomorrowIso = addDaysToDateIso(todayIso, 1);

  let dueLabel: string;
  if (dateIso === todayIso) {
    dueLabel = locale === 'en' ? 'Today' : 'Hoy';
  } else if (dateIso === tomorrowIso) {
    dueLabel = locale === 'en' ? 'Tomorrow' : 'Mañana';
  } else {
    dueLabel = getShortDateFormatter(locale).format(date).replace(/\.$/, '');
  }

  const hours = date.getHours();
  const minutes = date.getMinutes();
  const dueTime =
    hours === 0 && minutes === 0
      ? null
      : `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;

  return { dueLabel, dueTime };
}

export function buildCalendarEventInputFromProposal(
  proposal: ProposedEvent,
  sourceNoteId?: string | null,
): CreateOrchestratorEventInput {
  const startDate = new Date(proposal.startAt);
  const endDate = new Date(proposal.endAt);
  const safeStart = Number.isNaN(startDate.getTime()) ? new Date() : startDate;
  const isAllDay = Boolean(proposal.allDay);
  const rawDuration =
    !isAllDay && !Number.isNaN(endDate.getTime())
      ? Math.round((endDate.getTime() - safeStart.getTime()) / 60_000)
      : 60;

  return {
    title: proposal.title,
    dateIso: toLocalDateIso(safeStart),
    startHour: isAllDay ? 0 : clampHour(safeStart.getHours()),
    startMinute: isAllDay ? 0 : snapMinuteToQuarter(safeStart.getMinutes()),
    durationMinutes: isAllDay ? 1440 : clampDurationMinutes(rawDuration > 0 ? rawDuration : 60),
    allDay: isAllDay,
    location: proposal.location ?? null,
    notes: proposal.description ?? proposal.sourceQuote ?? null,
    colorTone: 'accent',
    ...(sourceNoteId !== undefined ? { sourceNoteId } : {}),
    ...(proposal.sourceQuote ? { sourceQuote: proposal.sourceQuote } : {}),
  };
}

function collectConfirmedAttachments(
  note: Partial<Pick<Note, 'attachments'>>,
  attachments?: readonly WorkspaceAttachment[],
): readonly { readonly id: string; readonly status: 'uploaded' | 'processed' }[] {
  const byId = new Map<string, 'uploaded' | 'processed'>();
  for (const att of note.attachments ?? []) {
    if (att.uploadStatus === 'uploaded' || att.uploadStatus === 'processed') {
      byId.set(att.id, att.uploadStatus);
    }
  }
  for (const att of attachments ?? []) {
    if (att.source === 'uploaded' && (att.status === 'uploaded' || att.status === 'processed')) {
      byId.set(att.id, att.status);
    }
  }
  return Array.from(byId.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, status]) => ({ id, status }));
}

export function hasNoteExtractableContent(
  note: Pick<Note, 'title' | 'body' | 'transcript'> & Partial<Pick<Note, 'attachments'>>,
  attachments?: readonly WorkspaceAttachment[],
): boolean {
  return (
    (note.title?.trim().length ?? 0) > 0 ||
    note.body.trim().length > 0 ||
    (note.transcript?.trim().length ?? 0) > 0 ||
    collectConfirmedAttachments(note, attachments).length > 0
  );
}

export function buildNoteContentFingerprint(
  note: Pick<Note, 'title' | 'body' | 'transcript'> & Partial<Pick<Note, 'attachments'>>,
  attachments?: readonly WorkspaceAttachment[],
): string {
  const attachmentKey = collectConfirmedAttachments(note, attachments)
    .map((item) => `${item.id}:${item.status}`)
    .join(',');
  return `${note.title?.trim() ?? ''}|${note.body.trim()}|${note.transcript?.trim() ?? ''}|${attachmentKey}`;
}

export function mergeAiActivityEntries(
  remoteEntries: readonly AiActivityEntry[],
  localEntries: readonly LocalAiActivityEntry[],
): LocalAiActivityEntry[] {
  const byId = new Map<string, LocalAiActivityEntry>();
  for (const entry of remoteEntries) {
    byId.set(entry.id, { ...entry, mode: 'remote' });
  }
  for (const entry of localEntries) {
    if (!byId.has(entry.id)) {
      byId.set(entry.id, entry);
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 50);
}

function countActionableProposals(output: AiExtractionOutput | null): number {
  if (!output) {
    return 0;
  }
  return (
    output.tasks.filter((item) => item.reconciliationAction !== 'noop').length +
    output.events.filter((item) => item.reconciliationAction !== 'noop').length +
    output.inMindItems.filter((item) => item.reconciliationAction !== 'noop').length
  );
}

export function useNoteAiOrchestrator({
  enabled = true,
  activeNote,
  attachments,
  isOnline,
  aiSyncMode = 'review',
  blurFlushSignal = 0,
  onUpdateNote,
  onAiAnalyzingChange,
  onSubmittingCaretFeedbackChange,
  onLinkedItemsChange,
  onPanelCountsChange,
  onFlushNoteSave,
  onSyncNow,
  onNotify,
}: UseNoteAiOrchestratorOptions): NoteAiOrchestrator {
  const { locale } = useI18n();
  const { user, isAuthenticated, refreshCredits } = useAuthState();
  const apiClient = useApiClient();
  const userId = user?.id ?? 'local';
  const resolvedIsOnline =
    isOnline ??
    (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true);

  const {
    tasks,
    archivedTasks,
    addTask,
    addTasksBatch,
    updateTask,
    toggleTaskDone,
    updateTaskStatus,
    archiveTask: archiveTaskRaw,
    restoreTask,
    toggleSubtask,
    addSubtask,
    updateSubtask,
    deleteSubtask,
    deleteTask: removeTask,
    reinsertTask,
    allTasks,
  } = useWorkspaceTasks(userId);

  // Lightweight local-backed in-mind state avoids eagerly fetching /v1/in-mind on /notes boot
  // while keeping localStorage, cross-view CustomEvents, and D1 writes synchronized.
  const [inMindItems, setInMindItems] = useState<WorkspaceInMindItem[]>(() =>
    readStoredInMindItems(userId),
  );
  const [storedCalendarEvents, setStoredCalendarEvents] = useState<LinkedWorkspaceCalendarEvent[]>(
    () => readStoredWorkspaceEventsWithLinks(userId),
  );

  const inMindIdAliasRef = useRef<Map<string, string>>(new Map());
  const deletedInMindIdsRef = useRef<Set<string>>(new Set());
  const aiEventIdAliasRef = useRef<Map<string, string>>(new Map());
  const deletedAiEventIdsRef = useRef<Set<string>>(new Set());
  const lastAiEventUserIdRef = useRef(userId);
  if (lastAiEventUserIdRef.current !== userId) {
    lastAiEventUserIdRef.current = userId;
    inMindIdAliasRef.current.clear();
    deletedInMindIdsRef.current.clear();
    aiEventIdAliasRef.current.clear();
    deletedAiEventIdsRef.current.clear();
  }

  useEffect(() => {
    setInMindItems(readStoredInMindItems(userId));
    setStoredCalendarEvents(readStoredWorkspaceEventsWithLinks(userId));
    if (typeof window === 'undefined') {
      return undefined;
    }
    const inMindKey = buildInMindStorageKey(userId);
    const eventsKey = buildEventsStorageKey(userId);
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === inMindKey) {
        setInMindItems(readStoredInMindItems(userId));
      }
      if (event.key === null || event.key === eventsKey) {
        setStoredCalendarEvents(readStoredWorkspaceEventsWithLinks(userId));
      }
    };
    const handleInMindSync = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          readonly key?: string;
          readonly items?: readonly WorkspaceInMindItem[];
        }>
      ).detail;
      if (!detail?.key || detail.key === inMindKey) {
        setInMindItems(
          Array.isArray(detail?.items) ? [...detail.items] : readStoredInMindItems(userId),
        );
      }
    };
    const handleEventsSync = (event: Event) => {
      const detail = (event as CustomEvent<{ readonly key?: string }>).detail;
      if (!detail?.key || detail.key === eventsKey) {
        setStoredCalendarEvents(readStoredWorkspaceEventsWithLinks(userId));
      }
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener(IN_MIND_SYNC_EVENT, handleInMindSync);
    window.addEventListener(EVENTS_SYNC_EVENT, handleEventsSync);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(IN_MIND_SYNC_EVENT, handleInMindSync);
      window.removeEventListener(EVENTS_SYNC_EVENT, handleEventsSync);
    };
  }, [userId]);

  const addInMindItem = useCallback(
    (input: CreateWorkspaceInMindInput): WorkspaceInMindItem | null => {
      const cleanTitle = input.title.trim();
      if (cleanTitle.length === 0) {
        return null;
      }
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      const targetUserId = userId;
      const nudgeIntervalDays = clampNudgeIntervalDays(input.nudgeIntervalDays);
      const nextItem: WorkspaceInMindItem = {
        id: generateInMindId('inmind'),
        title: cleanTitle,
        context: input.context?.trim() ? input.context.trim() : null,
        status: 'active',
        nudgeIntervalDays,
        nextNudgeAt: new Date(nowMs + nudgeIntervalDays * MS_PER_DAY).toISOString(),
        nudgeCount: 0,
        ignoredNudgeCount: 0,
        sourceNoteId: input.sourceNoteId ?? null,
        sourceQuote: input.sourceQuote?.trim() ? input.sourceQuote.trim() : null,
        createdAt: now,
        updatedAt: now,
      };
      const existing = readStoredInMindItems(targetUserId);
      const updated = [nextItem, ...existing.filter((item) => item.id !== nextItem.id)];
      writeStoredInMindItems(targetUserId, updated);
      setInMindItems(updated);

      if (isAuthenticated && user?.id === targetUserId && apiClient) {
        const payload: CreateInMindInput = {
          id: nextItem.id,
          title: nextItem.title,
          context: nextItem.context,
          nudgeIntervalDays: nextItem.nudgeIntervalDays,
          sourceNoteId: nextItem.sourceNoteId,
          sourceQuote: nextItem.sourceQuote,
        };
        if (
          isBrowserOffline() ||
          hasPendingOfflineEntityDelete(targetUserId, 'in_mind', nextItem.id)
        ) {
          enqueueOfflineEntityMutation(targetUserId, {
            domain: 'in_mind',
            op: 'create',
            entityId: nextItem.id,
            payload,
            clientUpdatedAt: nextItem.updatedAt,
          });
        } else {
          void apiClient.inMind
            .create(payload)
            .then((created) => {
              if (deletedInMindIdsRef.current.has(nextItem.id)) {
                void apiClient.inMind.delete(created.id).catch((error) => {
                  if (isRetryableEntityError(error)) {
                    enqueueOfflineEntityMutation(targetUserId, {
                      domain: 'in_mind',
                      op: 'delete',
                      entityId: created.id,
                    });
                  }
                });
                return;
              }
              if (created.id !== nextItem.id) {
                inMindIdAliasRef.current.set(nextItem.id, created.id);
                const latest = readStoredInMindItems(targetUserId);
                if (latest.some((item) => item.id === nextItem.id)) {
                  const remapped = latest.map((item) =>
                    item.id === nextItem.id ? { ...item, id: created.id } : item,
                  );
                  writeStoredInMindItems(targetUserId, remapped);
                  setInMindItems(remapped);
                }
              }
            })
            .catch((error) => {
              if (isRetryableEntityError(error) && !deletedInMindIdsRef.current.has(nextItem.id)) {
                enqueueOfflineEntityMutation(targetUserId, {
                  domain: 'in_mind',
                  op: 'create',
                  entityId: nextItem.id,
                  payload,
                  clientUpdatedAt: nextItem.updatedAt,
                });
              }
            });
        }
      }

      return nextItem;
    },
    [apiClient, isAuthenticated, user?.id, userId],
  );

  const deleteInMindItem = useCallback(
    async (itemId: string): Promise<void> => {
      const targetUserId = userId;
      const remoteId = inMindIdAliasRef.current.get(itemId) ?? itemId;
      deletedInMindIdsRef.current.add(itemId);
      deletedInMindIdsRef.current.add(remoteId);
      const existing = readStoredInMindItems(targetUserId);
      const filtered = existing.filter((item) => item.id !== itemId && item.id !== remoteId);
      writeStoredInMindItems(targetUserId, filtered);
      setInMindItems(filtered);

      if (isAuthenticated && user?.id === targetUserId && apiClient) {
        if (
          isBrowserOffline() ||
          hasPendingOfflineEntityCreate(targetUserId, 'in_mind', remoteId)
        ) {
          enqueueOfflineEntityMutation(targetUserId, {
            domain: 'in_mind',
            op: 'delete',
            entityId: remoteId,
          });
          return;
        }
        try {
          await apiClient.inMind.delete(remoteId);
        } catch (error) {
          if (isRetryableEntityError(error)) {
            enqueueOfflineEntityMutation(targetUserId, {
              domain: 'in_mind',
              op: 'delete',
              entityId: remoteId,
            });
          }
        }
      }
    },
    [apiClient, isAuthenticated, user?.id, userId],
  );

  // Lightweight event helpers avoid eagerly mounting useWorkspaceEvents (and fetching /v1/calendar/events) on /notes boot.
  const addEvent = useCallback(
    (input: CreateOrchestratorEventInput): LinkedWorkspaceCalendarEvent | null => {
      const cleanTitle = input.title.trim();
      if (cleanTitle.length === 0) {
        return null;
      }
      const validDate = parseLocalDateIso(input.dateIso);
      if (validDate === null) {
        return null;
      }
      const now = new Date().toISOString();
      const targetUserId = userId;
      const clampedDuration = clampDurationMinutes(input.durationMinutes ?? 60);
      const allDay = Boolean(input.allDay) || clampedDuration >= ALL_DAY_DURATION_THRESHOLD_MINUTES;
      const startHour = allDay ? 0 : clampHour(input.startHour);
      const startMinute = allDay ? 0 : snapMinuteToQuarter(input.startMinute ?? 0);
      const durationMinutes = allDay ? 1440 : clampedDuration;
      const sourceNoteId = input.sourceNoteId ?? null;
      const sourceQuote = input.sourceQuote?.trim() ? input.sourceQuote.trim() : null;
      const nextEvent: LinkedWorkspaceCalendarEvent = {
        id: generateEventId('evt'),
        title: cleanTitle,
        dateIso: toLocalDateIso(validDate),
        startHour,
        startMinute,
        durationMinutes,
        ...(allDay ? { allDay: true } : {}),
        notes: input.notes?.trim() ? input.notes.trim() : null,
        location: input.location?.trim() ? input.location.trim() : null,
        colorTone: input.colorTone ?? 'accent',
        ...(sourceNoteId !== null ? { sourceNoteId } : {}),
        ...(sourceQuote !== null ? { sourceQuote } : {}),
        createdAt: now,
        updatedAt: now,
      };
      const existing = readStoredWorkspaceEventsWithLinks(targetUserId);
      const updated = sortEventsChronologically([...existing, nextEvent]);
      writeStoredWorkspaceEvents(targetUserId, updated);
      setStoredCalendarEvents(updated);

      if (isAuthenticated && user?.id === targetUserId && apiClient) {
        const start = new Date(
          validDate.getFullYear(),
          validDate.getMonth(),
          validDate.getDate(),
          startHour,
          startMinute,
          0,
          0,
        );
        const end = allDay
          ? new Date(
              validDate.getFullYear(),
              validDate.getMonth(),
              validDate.getDate() + 1,
              0,
              0,
              0,
              0,
            )
          : new Date(start.getTime() + durationMinutes * 60_000);
        const payload: CreateCalendarEventInput = {
          id: nextEvent.id,
          title: nextEvent.title,
          description: nextEvent.notes ?? null,
          startAt: start.toISOString(),
          endAt: end.toISOString(),
          allDay,
          timezone: resolveLocalTimezone(),
          location: nextEvent.location ?? null,
          status: 'confirmed',
          ...(sourceNoteId !== null ? { sourceNoteId } : {}),
          ...(sourceQuote !== null ? { sourceQuote } : {}),
        };
        if (
          isBrowserOffline() ||
          hasPendingOfflineEntityDelete(targetUserId, 'event', nextEvent.id)
        ) {
          enqueueOfflineEntityMutation(targetUserId, {
            domain: 'event',
            op: 'create',
            entityId: nextEvent.id,
            payload,
            clientUpdatedAt: nextEvent.updatedAt,
          });
        } else {
          void apiClient.calendar
            .createEvent(payload)
            .then((created) => {
              if (deletedAiEventIdsRef.current.has(nextEvent.id)) {
                void apiClient.calendar.deleteEvent(created.id).catch((error) => {
                  if (isRetryableEntityError(error)) {
                    enqueueOfflineEntityMutation(targetUserId, {
                      domain: 'event',
                      op: 'delete',
                      entityId: created.id,
                    });
                  }
                });
                return;
              }
              if (created.id !== nextEvent.id) {
                aiEventIdAliasRef.current.set(nextEvent.id, created.id);
                const latest = readStoredWorkspaceEventsWithLinks(targetUserId);
                if (latest.some((item) => item.id === nextEvent.id)) {
                  const remapped = latest.map((item) =>
                    item.id === nextEvent.id ? { ...item, id: created.id } : item,
                  );
                  writeStoredWorkspaceEvents(targetUserId, remapped);
                  setStoredCalendarEvents(remapped);
                }
              }
            })
            .catch((error) => {
              if (
                isRetryableEntityError(error) &&
                !deletedAiEventIdsRef.current.has(nextEvent.id)
              ) {
                enqueueOfflineEntityMutation(targetUserId, {
                  domain: 'event',
                  op: 'create',
                  entityId: nextEvent.id,
                  payload,
                  clientUpdatedAt: nextEvent.updatedAt,
                });
              }
            });
        }
      }

      return nextEvent;
    },
    [apiClient, isAuthenticated, user?.id, userId],
  );

  const deleteEvent = useCallback(
    (eventId: string) => {
      const targetUserId = userId;
      const remoteId = aiEventIdAliasRef.current.get(eventId) ?? eventId;
      deletedAiEventIdsRef.current.add(eventId);
      deletedAiEventIdsRef.current.add(remoteId);
      const existing = readStoredWorkspaceEventsWithLinks(targetUserId);
      const remaining = existing.filter((item) => item.id !== eventId && item.id !== remoteId);
      writeStoredWorkspaceEvents(targetUserId, remaining);
      setStoredCalendarEvents(remaining);
      if (isAuthenticated && user?.id === targetUserId && apiClient) {
        if (isBrowserOffline() || hasPendingOfflineEntityCreate(targetUserId, 'event', remoteId)) {
          enqueueOfflineEntityMutation(targetUserId, {
            domain: 'event',
            op: 'delete',
            entityId: remoteId,
          });
          return;
        }
        void apiClient.calendar.deleteEvent(remoteId).catch((error) => {
          if (isRetryableEntityError(error)) {
            enqueueOfflineEntityMutation(targetUserId, {
              domain: 'event',
              op: 'delete',
              entityId: remoteId,
            });
          }
        });
      }
    },
    [apiClient, isAuthenticated, user?.id, userId],
  );

  const { deleteTask, archiveTask } = useUndoableTaskActions({
    locale,
    allTasks,
    deleteTask: removeTask,
    reinsertTask,
    archiveTask: archiveTaskRaw,
    restoreTask,
    notify: onNotify,
  });

  // Live non-chat AI proposal state & local activity log
  const [extraction, setExtraction] = useState<AiExtractionOutput | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isSubmittingCaretFeedback, setIsSubmittingCaretFeedback] = useState(false);
  const [quotaError, setQuotaError] = useState<ApiErrorCode | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [trayResolvedAll, setTrayResolvedAll] = useState(false);
  const [localAiActivityEntries, setLocalAiActivityEntries] = useState<LocalAiActivityEntry[]>(() =>
    readLocalAiActivity(userId),
  );
  const [remoteAiActivityEntries, setRemoteAiActivityEntries] = useState<AiActivityEntry[]>([]);
  const aiActivityEntries = useMemo(
    () => mergeAiActivityEntries(remoteAiActivityEntries, localAiActivityEntries),
    [localAiActivityEntries, remoteAiActivityEntries],
  );

  const mountedRef = useRef(true);
  const extractionSeqRef = useRef(0);
  const activitySeqRef = useRef(0);
  const extractionAbortRef = useRef<AbortController | null>(null);
  const feedbackAbortRef = useRef<AbortController | null>(null);
  const lastAnalyzedFingerprintByNoteRef = useRef<Map<string, string>>(new Map());
  const cachedExtractionByNoteRef = useRef<Map<string, AiExtractionOutput>>(new Map());
  const justHydratedMultimodalRef = useRef<{
    readonly noteId: string;
    readonly title: string;
    readonly body: string;
    readonly attachmentIds: ReadonlySet<string>;
  } | null>(null);
  const prevTriggerRef = useRef<{ readonly noteId: string | null; readonly aiEnabled: boolean }>({
    noteId: null,
    aiEnabled: false,
  });

  const activeNoteRef = useRef<Note | null>(activeNote);
  activeNoteRef.current = activeNote;
  const activeAttachmentsRef = useRef<readonly WorkspaceAttachment[] | undefined>(attachments);
  activeAttachmentsRef.current = attachments;
  const activeNoteIdRef = useRef<string | null>(activeNote?.id ?? null);
  activeNoteIdRef.current = activeNote?.id ?? null;
  const onUpdateNoteRef = useRef(onUpdateNote);
  onUpdateNoteRef.current = onUpdateNote;
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const inMindRef = useRef(inMindItems);
  inMindRef.current = inMindItems;
  const aiSyncModeRef = useRef(aiSyncMode);
  aiSyncModeRef.current = aiSyncMode;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const isAuthenticatedRef = useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const isOnlineRef = useRef(resolvedIsOnline);
  isOnlineRef.current = resolvedIsOnline;
  const apiBaseUrlRef = useRef(apiClient.baseUrl);
  apiBaseUrlRef.current = apiClient.baseUrl;
  const onFlushNoteSaveRef = useRef(onFlushNoteSave);
  onFlushNoteSaveRef.current = onFlushNoteSave;
  const onSyncNowRef = useRef(onSyncNow);
  onSyncNowRef.current = onSyncNow;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const firstDirtyAtRef = useRef<number | null>(null);
  const dirtySnapshotRef = useRef<ExtractableNoteSnapshot | null>(null);
  const lastBlurSignalRef = useRef(blurFlushSignal);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;
      feedbackAbortRef.current?.abort();
      feedbackAbortRef.current = null;
    };
  }, []);

  // Propagate live AI analyzing state to standalone callers
  useEffect(() => {
    if (!enabled) {
      return;
    }
    onAiAnalyzingChange?.(isAnalyzing);
  }, [enabled, isAnalyzing, onAiAnalyzingChange]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    onSubmittingCaretFeedbackChange?.(isSubmittingCaretFeedback);
  }, [enabled, isSubmittingCaretFeedback, onSubmittingCaretFeedbackChange]);

  // Keep local AI activity log synchronized across NoteEditor quick actions & browser tabs
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    setLocalAiActivityEntries(readLocalAiActivity(userId));
    if (typeof window === 'undefined') {
      return undefined;
    }
    const storageKey = buildAiActivityStorageKey(userId);
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey) {
        setLocalAiActivityEntries(readLocalAiActivity(userId));
      }
    };
    const handleSyncEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ readonly key?: string }>).detail;
      if (!detail?.key || detail.key === storageKey) {
        setLocalAiActivityEntries(readLocalAiActivity(userId));
      }
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener(AI_ACTIVITY_EVENTS.SYNC_EVENT, handleSyncEvent);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(AI_ACTIVITY_EVENTS.SYNC_EVENT, handleSyncEvent);
    };
  }, [enabled, userId]);

  const refreshAiActivity = useCallback(async (): Promise<void> => {
    if (
      !isAuthenticated ||
      !resolvedIsOnline ||
      typeof apiClient?.ai?.listActivity !== 'function'
    ) {
      return;
    }
    const seq = ++activitySeqRef.current;
    try {
      const response = await apiClient.ai.listActivity({ limit: 50 });
      if (!mountedRef.current || activitySeqRef.current !== seq) {
        return;
      }
      if (Array.isArray(response?.items)) {
        setRemoteAiActivityEntries(response.items);
      }
    } catch {
      // Quietly fall back to local AI activity history when offline or unavailable.
    }
  }, [apiClient, isAuthenticated, resolvedIsOnline]);

  const refreshAiActivityRef = useRef(refreshAiActivity);
  refreshAiActivityRef.current = refreshAiActivity;

  const hydratedActivityUserRef = useRef<string | null>(null);

  // Hydrate server AI activity history once authenticated & online
  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (!isAuthenticated) {
      activitySeqRef.current += 1;
      hydratedActivityUserRef.current = null;
      setRemoteAiActivityEntries([]);
      return;
    }
    if (hydratedActivityUserRef.current !== userId) {
      hydratedActivityUserRef.current = userId;
      setRemoteAiActivityEntries([]);
    }
    if (!resolvedIsOnline) {
      return;
    }
    void refreshAiActivity();
  }, [enabled, isAuthenticated, refreshAiActivity, resolvedIsOnline, userId]);

  const mergeAcceptedTagsIntoNote = useCallback(
    (
      noteId: string | null,
      proposedTags: readonly ProposedTag[] | undefined,
    ): readonly string[] | null => {
      if (!noteId || !onUpdateNoteRef.current || !proposedTags || proposedTags.length === 0) {
        return null;
      }
      const existingRaw =
        activeNoteRef.current?.id === noteId ? (activeNoteRef.current.tagSlugs ?? []) : [];
      const existingNormalized = normalizeNoteTagSlugs(existingRaw);
      const incomingRaw = proposedTags
        .map((tag) => tag.slug?.trim() || tag.name?.trim() || '')
        .filter((value) => value.length > 0);
      if (incomingRaw.length === 0) {
        return null;
      }
      const merged = normalizeNoteTagSlugs([...existingNormalized, ...incomingRaw]);
      const isUnchanged =
        merged.length === existingNormalized.length &&
        merged.every((slug, idx) => slug === existingNormalized[idx]);
      if (isUnchanged) {
        return null;
      }
      onUpdateNoteRef.current(noteId, { tagSlugs: merged }, { immediate: true });
      return existingNormalized;
    },
    [],
  );

  const updateExtractionForNote = useCallback(
    (noteId: string | null, updater: (current: AiExtractionOutput) => AiExtractionOutput): void => {
      setExtraction((current) => {
        if (!current) {
          return current;
        }
        if (noteId !== null && activeNoteIdRef.current !== noteId) {
          return current;
        }
        const next = updater(current);
        if (noteId) {
          cachedExtractionByNoteRef.current.set(noteId, next);
        }
        return next;
      });
    },
    [],
  );

  const runExtractionForNote = useCallback(
    async (
      note: ExtractableNoteSnapshot,
      options?: { readonly forceReanalyze?: boolean },
    ): Promise<void> => {
      const seq = ++extractionSeqRef.current;
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;

      if (!note.aiEnabled || !hasNoteExtractableContent(note, note.workspaceAttachments)) {
        if (mountedRef.current && extractionSeqRef.current === seq) {
          setExtraction(null);
          setIsAnalyzing(false);
          setQuotaError(null);
          setAiError(null);
          setTrayResolvedAll(false);
        }
        return;
      }

      const controller = new AbortController();
      extractionAbortRef.current = controller;

      if (mountedRef.current && extractionSeqRef.current === seq) {
        setIsAnalyzing(true);
        setQuotaError(null);
        setAiError(null);
        setTrayResolvedAll(false);
      }

      try {
        if (isAuthenticatedRef.current && isOnlineRef.current) {
          await onFlushNoteSaveRef.current?.(note.id);
          const firstSyncSnapshot = await onSyncNowRef.current?.();
          if (
            firstSyncSnapshot &&
            firstSyncSnapshot.pendingMutationsCount > 0 &&
            firstSyncSnapshot.state !== 'offline' &&
            firstSyncSnapshot.state !== 'error'
          ) {
            await onSyncNowRef.current?.();
          }

          if (
            !mountedRef.current ||
            extractionSeqRef.current !== seq ||
            controller.signal.aborted
          ) {
            return;
          }
        }

        const { extractProposalsForNote } = await loadAiExtractionEngine();

        if (!mountedRef.current || extractionSeqRef.current !== seq || controller.signal.aborted) {
          return;
        }

        const result = await extractProposalsForNote({
          note,
          existingTasks: tasksRef.current,
          apiBaseUrl: apiBaseUrlRef.current,
          isAuthenticated: isAuthenticatedRef.current,
          isOnline: isOnlineRef.current,
          locale: localeRef.current,
          forceReanalyze: options?.forceReanalyze,
          signal: controller.signal,
        });

        if (!mountedRef.current || extractionSeqRef.current !== seq || controller.signal.aborted) {
          return;
        }

        const confirmedAttachments = collectConfirmedAttachments(note, note.workspaceAttachments);
        const analyzedFingerprint = buildNoteContentFingerprint(note, note.workspaceAttachments);
        lastAnalyzedFingerprintByNoteRef.current.set(note.id, analyzedFingerprint);
        cachedExtractionByNoteRef.current.set(note.id, result.output);

        setExtraction(result.output);
        setQuotaError(null);
        setAiError(null);
        setIsAnalyzing(false);
        dirtySnapshotRef.current = null;
        firstDirtyAtRef.current = null;

        // Re-hydrate server-generated Whisper transcripts & processed attachment statuses
        if (result.source === 'remote' && confirmedAttachments.length > 0 && onSyncNowRef.current) {
          justHydratedMultimodalRef.current = {
            noteId: note.id,
            title: note.title?.trim() ?? '',
            body: note.body.trim(),
            attachmentIds: new Set(confirmedAttachments.map((item) => item.id)),
          };
          void onSyncNowRef.current().catch(() => undefined);
        }

        if (result.source === 'remote') {
          void refreshAiActivityRef.current();
        }

        let createdCount = 0;
        let updatedCount = 0;

        if (aiSyncModeRef.current === 'auto') {
          const plan = computeAutoReconciliationPlan({
            extraction: result.output,
            activeNoteId: note.id,
            existingTasks: tasksRef.current,
            existingEvents: readStoredWorkspaceEvents(userIdRef.current),
            existingInMind: inMindRef.current,
            formatDue: (dueAt) => formatProposedTaskDue(dueAt, localeRef.current),
          });

          const createdTaskIds: string[] = [];
          const previousTaskSnapshots: WorkspaceTaskItem[] = [];
          const createdEventIds: string[] = [];
          const createdInMindIds: string[] = [];

          if (plan.tasksToCreate.length > 0) {
            const batchInputs: CreateWorkspaceTaskInput[] = plan.tasksToCreate.map((proposal) => {
              const { dueLabel, dueTime } = formatProposedTaskDue(
                proposal.dueAt,
                localeRef.current,
              );
              return {
                title: proposal.title,
                description: proposal.description ?? null,
                noteId: note.id,
                priority: proposal.priority ?? null,
                tag: plan.primaryTag,
                dueLabel,
                dueTime,
                sourceQuote: proposal.sourceQuote,
                subtaskTitles: proposal.subtasks ?? [],
              };
            });
            const createdTasks = addTasksBatch(batchInputs);
            for (const created of createdTasks) {
              createdTaskIds.push(created.id);
              createdCount += 1;
            }
          }

          for (const updateAction of plan.tasksToUpdate) {
            previousTaskSnapshots.push(updateAction.previous);
            const dueFormatted =
              updateAction.dueAt !== undefined
                ? formatProposedTaskDue(updateAction.dueAt, localeRef.current)
                : null;
            updateTask(updateAction.taskId, {
              ...(updateAction.title !== undefined ? { title: updateAction.title } : {}),
              ...(updateAction.priority !== undefined ? { priority: updateAction.priority } : {}),
              ...(updateAction.tag !== undefined ? { tag: updateAction.tag } : {}),
              ...(updateAction.sourceQuote !== undefined
                ? { sourceQuote: updateAction.sourceQuote }
                : {}),
              ...(dueFormatted
                ? { dueLabel: dueFormatted.dueLabel, dueTime: dueFormatted.dueTime }
                : {}),
            });
            for (const subTitle of updateAction.subtasksToAdd) {
              addSubtask(updateAction.taskId, subTitle);
            }
            updatedCount += 1;
          }

          for (const proposal of plan.eventsToCreate) {
            const createdEv = addEvent(buildCalendarEventInputFromProposal(proposal, note.id));
            if (createdEv) {
              createdEventIds.push(createdEv.id);
              createdCount += 1;
            }
          }

          for (const proposal of plan.inMindToCreate) {
            const createdIdea = addInMindItem({
              title: proposal.title,
              context: proposal.context ?? null,
              nudgeIntervalDays: proposal.suggestedNudgeDays,
              sourceNoteId: note.id,
              sourceQuote: proposal.sourceQuote,
            });
            if (createdIdea) {
              createdInMindIds.push(createdIdea.id);
              createdCount += 1;
            }
          }

          const previousAutoTagSlugs = mergeAcceptedTagsIntoNote(note.id, result.output.tags);

          setTrayResolvedAll(true);

          const totalChanges = createdCount + updatedCount;
          if (totalChanges > 0) {
            const summaryTitle =
              localeRef.current === 'en'
                ? createdCount > 0 && updatedCount === 0
                  ? `Organized ${createdCount} ${createdCount === 1 ? 'item' : 'items'} from note`
                  : `Synced ${totalChanges} ${totalChanges === 1 ? 'change' : 'changes'} from note`
                : createdCount > 0 && updatedCount === 0
                  ? `Se organizaron ${createdCount} ${createdCount === 1 ? 'elemento' : 'elementos'} de la nota`
                  : `Se sincronizaron ${totalChanges} ${totalChanges === 1 ? 'cambio' : 'cambios'} de la nota`;

            onNotifyRef.current?.({
              tone: 'success',
              title: summaryTitle,
              action: {
                label: localeRef.current === 'en' ? 'Undo' : 'Deshacer',
                onClick: () => {
                  for (const id of createdTaskIds) {
                    removeTask(id);
                  }
                  for (const snap of previousTaskSnapshots) {
                    updateTask(snap.id, {
                      title: snap.title,
                      priority: snap.priority ?? null,
                      tag: snap.tag ?? null,
                      dueLabel: snap.dueLabel ?? null,
                      dueTime: snap.dueTime ?? null,
                      sourceQuote: snap.sourceQuote ?? null,
                    });
                    const currentTask = tasksRef.current.find((item) => item.id === snap.id);
                    if (currentTask) {
                      const prevSubIds = new Set(snap.subtasks.map((sub) => sub.id));
                      for (const sub of currentTask.subtasks) {
                        if (!prevSubIds.has(sub.id)) {
                          deleteSubtask(snap.id, sub.id);
                        }
                      }
                    }
                  }
                  for (const evId of createdEventIds) {
                    deleteEvent(evId);
                  }
                  for (const ideaId of createdInMindIds) {
                    void deleteInMindItem(ideaId);
                  }
                  if (previousAutoTagSlugs !== null) {
                    onUpdateNoteRef.current?.(
                      note.id,
                      { tagSlugs: previousAutoTagSlugs },
                      { immediate: true },
                    );
                  }
                },
              },
            });
          }
        }

        const actionableCount =
          aiSyncModeRef.current === 'auto' ? createdCount : countActionableProposals(result.output);

        if (
          result.source === 'remote' ||
          actionableCount > 0 ||
          updatedCount > 0 ||
          options?.forceReanalyze
        ) {
          appendLocalAiActivity(userIdRef.current, {
            noteId: note.id,
            userId: userIdRef.current,
            actionType: result.actionType,
            status: 'completed',
            creditsCharged: result.creditsCharged,
            modelId: result.modelId,
            inputTokens: result.inputTokens ?? null,
            outputTokens: result.outputTokens ?? null,
            itemsCreated: actionableCount,
            itemsUpdated: updatedCount,
            summary: result.output.summary,
            mode: result.source,
          });
        }

        if (result.source === 'remote' && result.creditsCharged > 0) {
          void refreshCredits().catch(() => undefined);
        }
      } catch (error) {
        if (
          isAiAbortError(error) ||
          controller.signal.aborted ||
          !mountedRef.current ||
          extractionSeqRef.current !== seq
        ) {
          return;
        }
        setIsAnalyzing(false);
        if (isAiQuotaError(error)) {
          setQuotaError('INSUFFICIENT_CREDITS');
          setAiError(null);
          appendLocalAiActivity(userIdRef.current, {
            noteId: note.id,
            userId: userIdRef.current,
            actionType: 'text_extract',
            status: 'failed',
            creditsCharged: 0,
            modelId: null,
            itemsCreated: 0,
            summary: null,
            errorCode: 'INSUFFICIENT_CREDITS',
            mode: 'remote',
          });
          return;
        }

        const errorCode: ApiErrorCode = isAiRemoteError(error) ? error.code : 'INTERNAL_ERROR';
        const message = isAiRemoteError(error)
          ? error.message
          : localeRef.current === 'en'
            ? 'AI analysis failed on the server. Please try again.'
            : 'No se pudo completar el análisis con IA en el servidor. Intenta de nuevo.';
        setQuotaError(null);
        setAiError(message);
        appendLocalAiActivity(userIdRef.current, {
          noteId: note.id,
          userId: userIdRef.current,
          actionType: 'text_extract',
          status: 'failed',
          creditsCharged: 0,
          modelId: null,
          itemsCreated: 0,
          summary: message,
          errorCode,
          mode: 'remote',
        });
      }
    },
    [
      addEvent,
      addInMindItem,
      addSubtask,
      addTasksBatch,
      deleteEvent,
      deleteInMindItem,
      deleteSubtask,
      mergeAcceptedTagsIntoNote,
      refreshCredits,
      removeTask,
      updateTask,
    ],
  );

  // Trigger AI extraction when aiEnabled turns ON or via smart writing-boundary debounce,
  // without burning credits when passively switching to an already-analyzed note.
  const activeNoteId = activeNote?.id ?? null;
  const activeNoteAiEnabled = activeNote?.aiEnabled ?? false;
  const activeNoteAiStatus = activeNote?.aiStatus ?? 'none';
  const isNoteQuotaBlocked =
    activeNote?.aiStatus === 'quota_blocked' || activeNote?.aiErrorCode === 'INSUFFICIENT_CREDITS';
  const activeNoteTitle = activeNote?.title ?? null;
  const activeNoteBody = activeNote?.body ?? '';
  const activeNoteTranscript = activeNote?.transcript ?? null;
  const activeNoteEmbeddedAttachments = activeNote?.attachments;
  const activeConfirmedAttachments = useMemo(
    () => collectConfirmedAttachments({ attachments: activeNoteEmbeddedAttachments }, attachments),
    [activeNoteEmbeddedAttachments, attachments],
  );

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    const prev = prevTriggerRef.current;
    prevTriggerRef.current = { noteId: activeNoteId, aiEnabled: activeNoteAiEnabled };

    if (prev.noteId !== activeNoteId) {
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;
      feedbackAbortRef.current?.abort();
      feedbackAbortRef.current = null;
      justHydratedMultimodalRef.current = null;
    }

    if (!activeNoteId || !activeNoteAiEnabled) {
      extractionSeqRef.current += 1;
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      setExtraction(null);
      setIsAnalyzing(false);
      setQuotaError(null);
      setAiError(null);
      setTrayResolvedAll(false);
      return undefined;
    }

    if (isNoteQuotaBlocked) {
      extractionSeqRef.current += 1;
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      setExtraction(null);
      setIsAnalyzing(false);
      setQuotaError('INSUFFICIENT_CREDITS');
      setAiError(null);
      return undefined;
    }

    const snapshot: ExtractableNoteSnapshot = {
      id: activeNoteId,
      title: activeNoteTitle,
      body: activeNoteBody,
      transcript: activeNoteTranscript,
      aiEnabled: activeNoteAiEnabled,
      attachments: activeNoteEmbeddedAttachments,
      workspaceAttachments: activeAttachmentsRef.current,
    };

    if (!hasNoteExtractableContent(snapshot, snapshot.workspaceAttachments)) {
      extractionSeqRef.current += 1;
      extractionAbortRef.current?.abort();
      extractionAbortRef.current = null;
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      setExtraction(null);
      setIsAnalyzing(false);
      setQuotaError(null);
      setAiError(null);
      return undefined;
    }

    const fingerprint = buildNoteContentFingerprint(snapshot, snapshot.workspaceAttachments);
    const switchedNote = prev.noteId !== activeNoteId;
    const toggledAiOnSameNote = prev.noteId === activeNoteId && !prev.aiEnabled;

    if (toggledAiOnSameNote) {
      justHydratedMultimodalRef.current = null;
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      void runExtractionForNote(snapshot);
      return undefined;
    }

    if (switchedNote) {
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      const lastFingerprint = lastAnalyzedFingerprintByNoteRef.current.get(activeNoteId);
      if (lastFingerprint === fingerprint) {
        const cached = cachedExtractionByNoteRef.current.get(activeNoteId) ?? null;
        setExtraction(cached);
        setIsAnalyzing(false);
        setQuotaError(null);
        setAiError(null);
        setTrayResolvedAll(false);
        return undefined;
      }
      if (activeNoteAiStatus === 'ready' && isAuthenticatedRef.current && isOnlineRef.current) {
        lastAnalyzedFingerprintByNoteRef.current.set(activeNoteId, fingerprint);
        setExtraction(cachedExtractionByNoteRef.current.get(activeNoteId) ?? null);
        setIsAnalyzing(false);
        setQuotaError(null);
        setAiError(null);
        setTrayResolvedAll(false);
        return undefined;
      }
      void runExtractionForNote(snapshot);
      return undefined;
    }

    if (enabled && activeNoteAiEnabled) {
      void loadAiExtractionEngine();
    }
    if (lastAnalyzedFingerprintByNoteRef.current.get(activeNoteId) === fingerprint) {
      return undefined;
    }

    // Avoid triggering a second paid extraction right after post-extraction sync pulls
    // Whisper transcript & `processed` status for the same attachments we just extracted.
    const postExtractHydration = justHydratedMultimodalRef.current;
    if (
      postExtractHydration !== null &&
      postExtractHydration.noteId === activeNoteId &&
      postExtractHydration.title === (activeNoteTitle?.trim() ?? '') &&
      postExtractHydration.body === activeNoteBody.trim() &&
      activeConfirmedAttachments.length > 0 &&
      activeConfirmedAttachments.every((item) => postExtractHydration.attachmentIds.has(item.id))
    ) {
      justHydratedMultimodalRef.current = null;
      lastAnalyzedFingerprintByNoteRef.current.set(activeNoteId, fingerprint);
      return undefined;
    }

    dirtySnapshotRef.current = snapshot;
    const nowMs = Date.now();
    if (firstDirtyAtRef.current === null) {
      firstDirtyAtRef.current = nowMs;
    }
    const elapsedMs = nowMs - firstDirtyAtRef.current;
    const remainingMaxMs = Math.max(250, AI_EXTRACT_MAX_WAIT_MS - elapsedMs);
    const delayMs =
      aiSyncMode === 'auto'
        ? Math.min(resolveSmartExtractionDelayMs(activeNoteBody), remainingMaxMs)
        : AI_EXTRACT_DEBOUNCE_MS;

    const timer = window.setTimeout(() => {
      void runExtractionForNote(snapshot);
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    activeConfirmedAttachments,
    activeNoteAiEnabled,
    activeNoteAiStatus,
    activeNoteBody,
    activeNoteEmbeddedAttachments,
    activeNoteId,
    activeNoteTitle,
    activeNoteTranscript,
    aiSyncMode,
    enabled,
    isNoteQuotaBlocked,
    runExtractionForNote,
  ]);

  // Flush pending dirty note extraction immediately when the user blurs the editor
  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (blurFlushSignal === lastBlurSignalRef.current) {
      return;
    }
    lastBlurSignalRef.current = blurFlushSignal;
    const pendingSnapshot = dirtySnapshotRef.current;
    if (
      pendingSnapshot?.aiEnabled &&
      hasNoteExtractableContent(pendingSnapshot, pendingSnapshot.workspaceAttachments)
    ) {
      dirtySnapshotRef.current = null;
      firstDirtyAtRef.current = null;
      void runExtractionForNote(pendingSnapshot);
    }
  }, [blurFlushSignal, enabled, runExtractionForNote]);

  // Inline caret feedback ("¿Qué quieres ajustar?") handler
  const handleNoteFeedbackInstruction = useCallback(
    async (instruction: string): Promise<void> => {
      if (!activeNote || !instruction.trim()) {
        return;
      }
      feedbackAbortRef.current?.abort();
      const controller = new AbortController();
      feedbackAbortRef.current = controller;

      setIsSubmittingCaretFeedback(true);
      try {
        if (isAuthenticatedRef.current && isOnlineRef.current) {
          await onFlushNoteSaveRef.current?.(activeNote.id);
          await onSyncNowRef.current?.();
          if (controller.signal.aborted || !mountedRef.current) {
            return;
          }
        }
        const { runNoteFeedbackForNote } = await loadAiExtractionEngine();
        if (controller.signal.aborted || !mountedRef.current) {
          return;
        }
        const result = await runNoteFeedbackForNote({
          note: { id: activeNote.id, title: activeNote.title, body: activeNote.body },
          instruction,
          existingTasks: tasksRef.current,
          apiBaseUrl: apiBaseUrlRef.current,
          isAuthenticated: isAuthenticatedRef.current,
          isOnline: isOnlineRef.current,
          locale: localeRef.current,
          signal: controller.signal,
        });

        if (controller.signal.aborted || !mountedRef.current) {
          return;
        }

        let createdCount = 0;
        let updatedCount = 0;
        const createdTaskIds: string[] = [];
        const previousTaskSnapshots: WorkspaceTaskItem[] = [];
        const archivedTaskIds: string[] = [];
        const createdEventIds: string[] = [];
        const createdInMindIds: string[] = [];

        if (result.output.tasksToCreate.length > 0) {
          const batchInputs: CreateWorkspaceTaskInput[] = result.output.tasksToCreate.map(
            (proposal) => {
              const { dueLabel, dueTime } = formatProposedTaskDue(
                proposal.dueAt,
                localeRef.current,
              );
              return {
                title: proposal.title,
                description: proposal.description ?? null,
                noteId: activeNote.id,
                priority: proposal.priority ?? null,
                dueLabel,
                dueTime,
                sourceQuote: proposal.sourceQuote,
                subtaskTitles: proposal.subtasks ?? [],
              };
            },
          );
          const createdTasks = addTasksBatch(batchInputs);
          for (const created of createdTasks) {
            createdTaskIds.push(created.id);
            createdCount += 1;
          }
        }

        for (const patch of result.output.tasksToUpdate) {
          const existingTask = tasksRef.current.find((item) => item.id === patch.taskId);
          if (existingTask) {
            previousTaskSnapshots.push(existingTask);
          }
          const dueFormatted =
            patch.dueAt !== undefined
              ? formatProposedTaskDue(patch.dueAt, localeRef.current)
              : null;
          updateTask(patch.taskId, {
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.description !== undefined ? { description: patch.description } : {}),
            ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.tag !== undefined ? { tag: patch.tag } : {}),
            ...(patch.sourceQuote !== undefined ? { sourceQuote: patch.sourceQuote } : {}),
            ...(dueFormatted
              ? { dueLabel: dueFormatted.dueLabel, dueTime: dueFormatted.dueTime }
              : {}),
          });
          for (const subTitle of patch.subtasksToAdd ?? []) {
            addSubtask(patch.taskId, subTitle);
          }
          updatedCount += 1;
        }

        for (const archiveId of result.output.taskIdsToArchive) {
          archiveTaskRaw(archiveId);
          archivedTaskIds.push(archiveId);
          updatedCount += 1;
        }

        for (const proposal of result.output.eventsToCreate) {
          const createdEv = addEvent(buildCalendarEventInputFromProposal(proposal, activeNote.id));
          if (createdEv) {
            createdEventIds.push(createdEv.id);
            createdCount += 1;
          }
        }

        for (const proposal of result.output.inMindToCreate) {
          const createdIdea = addInMindItem({
            title: proposal.title,
            context: proposal.context ?? null,
            nudgeIntervalDays: proposal.suggestedNudgeDays,
            sourceNoteId: activeNote.id,
            sourceQuote: proposal.sourceQuote,
          });
          if (createdIdea) {
            createdInMindIds.push(createdIdea.id);
            createdCount += 1;
          }
        }

        appendLocalAiActivity(userIdRef.current, {
          noteId: activeNote.id,
          userId: userIdRef.current,
          actionType: 'reconcile',
          status: 'completed',
          creditsCharged: result.creditsCharged,
          modelId: result.modelId,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          itemsCreated: createdCount,
          itemsUpdated: updatedCount,
          summary: result.output.reply,
          mode: result.source,
          label: localeRef.current === 'en' ? 'Inline note adjustment' : 'Ajuste desde la nota',
        });

        if (result.source === 'remote' && result.creditsCharged > 0) {
          void refreshCredits().catch(() => undefined);
        }

        const hasMutations =
          createdTaskIds.length > 0 ||
          previousTaskSnapshots.length > 0 ||
          archivedTaskIds.length > 0 ||
          createdEventIds.length > 0 ||
          createdInMindIds.length > 0;

        onNotifyRef.current?.({
          tone: 'success',
          title: result.output.reply,
          ...(hasMutations
            ? {
                action: {
                  label: localeRef.current === 'en' ? 'Undo' : 'Deshacer',
                  onClick: () => {
                    for (const id of createdTaskIds) {
                      removeTask(id);
                    }
                    for (const snap of previousTaskSnapshots) {
                      updateTask(snap.id, {
                        title: snap.title,
                        description: snap.description ?? null,
                        priority: snap.priority ?? null,
                        status: snap.status,
                        tag: snap.tag ?? null,
                        dueLabel: snap.dueLabel ?? null,
                        dueTime: snap.dueTime ?? null,
                        sourceQuote: snap.sourceQuote ?? null,
                      });
                      const currentTask = tasksRef.current.find((item) => item.id === snap.id);
                      if (currentTask) {
                        const prevSubIds = new Set(snap.subtasks.map((sub) => sub.id));
                        for (const sub of currentTask.subtasks) {
                          if (!prevSubIds.has(sub.id)) {
                            deleteSubtask(snap.id, sub.id);
                          }
                        }
                      }
                    }
                    for (const archivedId of archivedTaskIds) {
                      restoreTask(archivedId);
                    }
                    for (const evId of createdEventIds) {
                      deleteEvent(evId);
                    }
                    for (const ideaId of createdInMindIds) {
                      void deleteInMindItem(ideaId);
                    }
                  },
                },
              }
            : {}),
        });
      } catch (error) {
        if (isAiAbortError(error) || controller.signal.aborted) {
          return;
        }
        const errorText = isAiQuotaError(error)
          ? localeRef.current === 'en'
            ? 'No AI credits available.'
            : 'Sin créditos de IA disponibles.'
          : isAiRemoteError(error)
            ? error.message
            : localeRef.current === 'en'
              ? 'Could not apply adjustment.'
              : 'No se pudo aplicar el ajuste.';
        onNotifyRef.current?.({
          tone: isAiQuotaError(error) ? 'warning' : 'danger',
          title: errorText,
        });
      } finally {
        if (feedbackAbortRef.current === controller) {
          feedbackAbortRef.current = null;
        }
        if (mountedRef.current) {
          setIsSubmittingCaretFeedback(false);
        }
      }
    },
    [
      activeNote,
      addEvent,
      addInMindItem,
      addSubtask,
      addTasksBatch,
      archiveTaskRaw,
      deleteEvent,
      deleteInMindItem,
      deleteSubtask,
      refreshCredits,
      removeTask,
      restoreTask,
      updateTask,
    ],
  );

  // Execute approved actions from the floating Agent assistant panel
  const handleExecuteAgentActions = useCallback(
    (actions: readonly AgentAction[]): readonly string[] => {
      const summaries: string[] = [];
      for (const action of actions) {
        switch (action.kind) {
          case 'create_task': {
            const { dueLabel, dueTime } = formatProposedTaskDue(action.task.dueAt, locale);
            addTask({
              title: action.task.title,
              description: action.task.description ?? null,
              noteId: activeNote?.id ?? null,
              priority: action.task.priority ?? null,
              dueLabel,
              dueTime,
              sourceQuote: action.task.sourceQuote,
              subtaskTitles: action.task.subtasks ?? [],
            });
            summaries.push(
              locale === 'en' ? `Created: ${action.task.title}` : `Creada: ${action.task.title}`,
            );
            break;
          }
          case 'update_task': {
            const dueFormatted =
              action.dueAt !== undefined ? formatProposedTaskDue(action.dueAt, locale) : null;
            updateTask(action.taskId, {
              ...(action.title !== undefined ? { title: action.title } : {}),
              ...(action.description !== undefined ? { description: action.description } : {}),
              ...(action.priority !== undefined ? { priority: action.priority } : {}),
              ...(action.status !== undefined ? { status: action.status } : {}),
              ...(action.tag !== undefined ? { tag: action.tag } : {}),
              ...(dueFormatted
                ? { dueLabel: dueFormatted.dueLabel, dueTime: dueFormatted.dueTime }
                : {}),
            });
            for (const subTitle of action.subtasksToAdd ?? []) {
              addSubtask(action.taskId, subTitle);
            }
            summaries.push(
              locale === 'en'
                ? `Updated: ${action.title ?? action.taskTitle ?? 'task'}`
                : `Actualizada: ${action.title ?? action.taskTitle ?? 'tarea'}`,
            );
            break;
          }
          case 'complete_task': {
            updateTaskStatus(action.taskId, action.completed ? 'done' : 'pending');
            summaries.push(
              locale === 'en'
                ? `${action.completed ? 'Completed' : 'Reopened'}: ${action.taskTitle ?? 'task'}`
                : `${action.completed ? 'Completada' : 'Reabierta'}: ${action.taskTitle ?? 'tarea'}`,
            );
            break;
          }
          case 'archive_task': {
            archiveTask(action.taskId);
            summaries.push(
              locale === 'en'
                ? `Archived: ${action.taskTitle ?? 'task'}`
                : `Archivada: ${action.taskTitle ?? 'tarea'}`,
            );
            break;
          }
          case 'delete_task': {
            deleteTask(action.taskId);
            summaries.push(
              locale === 'en' ? `Deleted: ${action.taskTitle}` : `Eliminada: ${action.taskTitle}`,
            );
            break;
          }
          case 'create_event': {
            addEvent(buildCalendarEventInputFromProposal(action.event, activeNote?.id ?? null));
            summaries.push(
              locale === 'en'
                ? `Scheduled: ${action.event.title}`
                : `Agendado: ${action.event.title}`,
            );
            break;
          }
          case 'create_in_mind': {
            addInMindItem({
              title: action.item.title,
              context: action.item.context ?? null,
              nudgeIntervalDays: action.item.suggestedNudgeDays,
              sourceNoteId: activeNote?.id ?? null,
              sourceQuote: action.item.sourceQuote,
            });
            summaries.push(
              locale === 'en'
                ? `Saved idea: ${action.item.title}`
                : `En mente: ${action.item.title}`,
            );
            break;
          }
        }
      }
      return summaries;
    },
    [
      activeNote?.id,
      addEvent,
      addInMindItem,
      addSubtask,
      addTask,
      archiveTask,
      deleteTask,
      locale,
      updateTask,
      updateTaskStatus,
    ],
  );

  const handleRecordAgentActivity = useCallback(
    (meta: AgentActivityMeta) => {
      appendLocalAiActivity(userId, {
        noteId: activeNote?.id ?? 'workspace-agent',
        userId,
        actionType: 'text_extract',
        status: 'completed',
        creditsCharged: meta.creditsCharged,
        modelId: meta.modelId,
        inputTokens: meta.inputTokens,
        outputTokens: meta.outputTokens,
        itemsCreated: meta.itemsCreated,
        itemsUpdated: meta.itemsUpdated,
        summary: meta.summary,
        mode: meta.source,
        label: locale === 'en' ? 'Assistant action' : 'Asistente IA',
      });
      if (meta.source === 'remote' && meta.creditsCharged > 0) {
        void refreshCredits().catch(() => undefined);
      }
    },
    [activeNote?.id, locale, refreshCredits, userId],
  );

  const reanalyzeNote = useCallback(
    (overrides?: Partial<Pick<Note, 'title' | 'body' | 'transcript'>>) => {
      if (!activeNote) {
        return;
      }
      justHydratedMultimodalRef.current = null;
      const baseNote = overrides ? { ...activeNote, ...overrides } : activeNote;
      void runExtractionForNote(
        {
          ...baseNote,
          workspaceAttachments: activeAttachmentsRef.current,
        },
        {
          forceReanalyze: true,
        },
      );
    },
    [activeNote, runExtractionForNote],
  );

  const handleReanalyze = useCallback(() => {
    reanalyzeNote();
  }, [reanalyzeNote]);

  const handleClearAiActivity = useCallback(() => {
    const storageKey = buildAiActivityStorageKey(userId);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(storageKey);
        window.dispatchEvent(
          new CustomEvent(AI_ACTIVITY_EVENTS.SYNC_EVENT, { detail: { key: storageKey } }),
        );
      }
    } catch {
      // Ignore restricted storage mode errors.
    }
    setLocalAiActivityEntries([]);
    setRemoteAiActivityEntries([]);
  }, [userId]);

  const handleAcceptProposedTask = useCallback(
    (proposal: ProposedTask, index?: number) => {
      const noteIdSnapshot = activeNote?.id ?? null;
      const previousAction: ReconciliationAction = proposal.reconciliationAction;
      const { dueLabel, dueTime } = formatProposedTaskDue(proposal.dueAt, locale);
      const primaryTag = extraction?.tags[0]?.name ?? null;
      const created = addTask({
        title: proposal.title,
        description: proposal.description ?? null,
        noteId: noteIdSnapshot,
        priority: proposal.priority ?? null,
        tag: primaryTag,
        dueLabel,
        dueTime,
        sourceQuote: proposal.sourceQuote,
        subtaskTitles: proposal.subtasks ?? [],
      });
      if (!created) {
        return;
      }

      const previousTagSlugs = mergeAcceptedTagsIntoNote(noteIdSnapshot, extraction?.tags);

      updateExtractionForNote(noteIdSnapshot, (current) => ({
        ...current,
        tasks: current.tasks.map((item, idx) => {
          const isMatch =
            index !== undefined
              ? idx === index
              : item.sourceQuote === proposal.sourceQuote && item.title === proposal.title;
          return isMatch ? { ...item, reconciliationAction: 'noop' as const } : item;
        }),
      }));

      onNotifyRef.current?.({
        tone: 'success',
        title:
          locale === 'en' ? `Task added: ${proposal.title}` : `Tarea añadida: ${proposal.title}`,
        action: {
          label: locale === 'en' ? 'Undo' : 'Deshacer',
          onClick: () => {
            removeTask(created.id);
            if (noteIdSnapshot && previousTagSlugs !== null) {
              onUpdateNoteRef.current?.(
                noteIdSnapshot,
                { tagSlugs: previousTagSlugs },
                { immediate: true },
              );
            }
            updateExtractionForNote(noteIdSnapshot, (current) => {
              const targetIdx =
                index !== undefined && current.tasks[index]?.sourceQuote === proposal.sourceQuote
                  ? index
                  : current.tasks.findIndex((item) => item.sourceQuote === proposal.sourceQuote);
              if (targetIdx < 0) {
                return current;
              }
              return {
                ...current,
                tasks: current.tasks.map((item, idx) =>
                  idx === targetIdx ? { ...item, reconciliationAction: previousAction } : item,
                ),
              };
            });
            setTrayResolvedAll(false);
          },
        },
      });
    },
    [
      activeNote?.id,
      addTask,
      extraction?.tags,
      locale,
      mergeAcceptedTagsIntoNote,
      removeTask,
      updateExtractionForNote,
    ],
  );

  const handleAcceptProposedEvent = useCallback(
    (proposal: ProposedEvent, index?: number) => {
      const noteIdSnapshot = activeNote?.id ?? null;
      const previousAction: ReconciliationAction = proposal.reconciliationAction;
      const created = addEvent(buildCalendarEventInputFromProposal(proposal, noteIdSnapshot));
      if (!created) {
        return;
      }

      const previousTagSlugs = mergeAcceptedTagsIntoNote(noteIdSnapshot, extraction?.tags);

      updateExtractionForNote(noteIdSnapshot, (current) => ({
        ...current,
        events: current.events.map((item, idx) => {
          const isMatch =
            index !== undefined
              ? idx === index
              : item.sourceQuote === proposal.sourceQuote && item.title === proposal.title;
          return isMatch ? { ...item, reconciliationAction: 'noop' as const } : item;
        }),
      }));

      onNotifyRef.current?.({
        tone: 'success',
        title:
          locale === 'en'
            ? `Event added to calendar: ${proposal.title}`
            : `Evento añadido al calendario: ${proposal.title}`,
        action: {
          label: locale === 'en' ? 'Undo' : 'Deshacer',
          onClick: () => {
            deleteEvent(created.id);
            if (noteIdSnapshot && previousTagSlugs !== null) {
              onUpdateNoteRef.current?.(
                noteIdSnapshot,
                { tagSlugs: previousTagSlugs },
                { immediate: true },
              );
            }
            updateExtractionForNote(noteIdSnapshot, (current) => ({
              ...current,
              events: current.events.map((item, idx) => {
                const isMatch =
                  index !== undefined
                    ? idx === index
                    : item.sourceQuote === proposal.sourceQuote && item.title === proposal.title;
                return isMatch ? { ...item, reconciliationAction: previousAction } : item;
              }),
            }));
            setTrayResolvedAll(false);
          },
        },
      });
    },
    [
      activeNote?.id,
      addEvent,
      deleteEvent,
      extraction?.tags,
      locale,
      mergeAcceptedTagsIntoNote,
      updateExtractionForNote,
    ],
  );

  const handleAcceptProposedInMind = useCallback(
    (proposal: ProposedInMind, index?: number) => {
      const noteIdSnapshot = activeNote?.id ?? null;
      const previousAction: ReconciliationAction = proposal.reconciliationAction;
      const created = addInMindItem({
        title: proposal.title,
        context: proposal.context ?? null,
        nudgeIntervalDays: proposal.suggestedNudgeDays,
        sourceNoteId: noteIdSnapshot,
        sourceQuote: proposal.sourceQuote,
      });
      if (!created) {
        return;
      }

      const previousTagSlugs = mergeAcceptedTagsIntoNote(noteIdSnapshot, extraction?.tags);

      updateExtractionForNote(noteIdSnapshot, (current) => ({
        ...current,
        inMindItems: current.inMindItems.map((item, idx) => {
          const isMatch =
            index !== undefined
              ? idx === index
              : item.sourceQuote === proposal.sourceQuote && item.title === proposal.title;
          return isMatch ? { ...item, reconciliationAction: 'noop' as const } : item;
        }),
      }));

      onNotifyRef.current?.({
        tone: 'neutral',
        title:
          locale === 'en'
            ? `Saved to In mind: ${proposal.title}`
            : `Guardado en En mente: ${proposal.title}`,
        action: {
          label: locale === 'en' ? 'Undo' : 'Deshacer',
          onClick: () => {
            void deleteInMindItem(created.id);
            if (noteIdSnapshot && previousTagSlugs !== null) {
              onUpdateNoteRef.current?.(
                noteIdSnapshot,
                { tagSlugs: previousTagSlugs },
                { immediate: true },
              );
            }
            updateExtractionForNote(noteIdSnapshot, (current) => ({
              ...current,
              inMindItems: current.inMindItems.map((item, idx) => {
                const isMatch =
                  index !== undefined
                    ? idx === index
                    : item.sourceQuote === proposal.sourceQuote && item.title === proposal.title;
                return isMatch ? { ...item, reconciliationAction: previousAction } : item;
              }),
            }));
            setTrayResolvedAll(false);
          },
        },
      });
    },
    [
      activeNote?.id,
      addInMindItem,
      deleteInMindItem,
      extraction?.tags,
      locale,
      mergeAcceptedTagsIntoNote,
      updateExtractionForNote,
    ],
  );

  const handleAcceptAllProposals = useCallback(
    (bundle: AcceptedProposalsBundle) => {
      const noteIdSnapshot = activeNote?.id ?? null;
      const tagsToMerge = bundle.tags.length > 0 ? bundle.tags : (extraction?.tags ?? []);
      const primaryTag = tagsToMerge[0]?.name ?? null;
      const createdTaskIds: string[] = [];
      const createdEventIds: string[] = [];
      const createdInMindIds: string[] = [];

      if (bundle.tasks.length > 0) {
        const batchInputs: CreateWorkspaceTaskInput[] = bundle.tasks.map((proposal) => {
          const { dueLabel, dueTime } = formatProposedTaskDue(proposal.dueAt, locale);
          return {
            title: proposal.title,
            description: proposal.description ?? null,
            noteId: noteIdSnapshot,
            priority: proposal.priority ?? null,
            tag: primaryTag,
            dueLabel,
            dueTime,
            sourceQuote: proposal.sourceQuote,
            subtaskTitles: proposal.subtasks ?? [],
          };
        });
        for (const created of addTasksBatch(batchInputs)) {
          createdTaskIds.push(created.id);
        }
      }
      for (const proposal of bundle.events) {
        const createdEv = addEvent(buildCalendarEventInputFromProposal(proposal, noteIdSnapshot));
        if (createdEv) {
          createdEventIds.push(createdEv.id);
        }
      }
      for (const proposal of bundle.inMindItems) {
        const createdIdea = addInMindItem({
          title: proposal.title,
          context: proposal.context ?? null,
          nudgeIntervalDays: proposal.suggestedNudgeDays,
          sourceNoteId: noteIdSnapshot,
          sourceQuote: proposal.sourceQuote,
        });
        if (createdIdea) {
          createdInMindIds.push(createdIdea.id);
        }
      }
      const previousTagSlugs = mergeAcceptedTagsIntoNote(noteIdSnapshot, tagsToMerge);
      setTrayResolvedAll(true);
      const totalAccepted =
        createdTaskIds.length + createdEventIds.length + createdInMindIds.length;
      if (totalAccepted > 0) {
        const onlyInMind =
          createdTaskIds.length === 0 &&
          createdEventIds.length === 0 &&
          createdInMindIds.length > 0;
        onNotifyRef.current?.({
          tone: onlyInMind ? 'neutral' : 'success',
          title: onlyInMind
            ? locale === 'en'
              ? 'Saved to In mind'
              : 'Guardado en En mente'
            : locale === 'en'
              ? `${totalAccepted} ${totalAccepted === 1 ? 'proposal' : 'proposals'} accepted`
              : `${totalAccepted} ${totalAccepted === 1 ? 'propuesta aceptada' : 'propuestas aceptadas'}`,
          action: {
            label: locale === 'en' ? 'Undo' : 'Deshacer',
            onClick: () => {
              for (const id of createdTaskIds) {
                removeTask(id);
              }
              for (const evId of createdEventIds) {
                deleteEvent(evId);
              }
              for (const ideaId of createdInMindIds) {
                void deleteInMindItem(ideaId);
              }
              if (noteIdSnapshot && previousTagSlugs !== null) {
                onUpdateNoteRef.current?.(
                  noteIdSnapshot,
                  { tagSlugs: previousTagSlugs },
                  { immediate: true },
                );
              }
              if (noteIdSnapshot === null || activeNoteIdRef.current === noteIdSnapshot) {
                setTrayResolvedAll(false);
              }
            },
          },
        });
      }
    },
    [
      activeNote?.id,
      addEvent,
      addInMindItem,
      addTasksBatch,
      deleteEvent,
      deleteInMindItem,
      extraction?.tags,
      locale,
      mergeAcceptedTagsIntoNote,
      removeTask,
    ],
  );

  const handleDismissProposal = useCallback(
    (kind: ProposalKind, index: number, _sourceQuote: string) => {
      const noteIdSnapshot = activeNote?.id ?? null;
      updateExtractionForNote(noteIdSnapshot, (current) => {
        if (kind === 'task') {
          return {
            ...current,
            tasks: current.tasks.filter((_, idx) => idx !== index),
          };
        }
        if (kind === 'event') {
          return {
            ...current,
            events: current.events.map((item, idx) =>
              idx === index ? { ...item, reconciliationAction: 'noop' as const } : item,
            ),
          };
        }
        return {
          ...current,
          inMindItems: current.inMindItems.map((item, idx) =>
            idx === index ? { ...item, reconciliationAction: 'noop' as const } : item,
          ),
        };
      });
    },
    [activeNote?.id, updateExtractionForNote],
  );

  const handleDismissAllProposals = useCallback(() => {
    setTrayResolvedAll(true);
  }, []);

  const counts = useMemo<WorkspaceTaskCounts>(() => {
    let pending = 0;
    let inProgress = 0;
    let done = 0;
    let linkedOpen = 0;
    for (const task of tasks) {
      if (task.status === 'done') {
        done += 1;
      } else if (task.status === 'in_progress') {
        inProgress += 1;
        if (activeNoteId && task.noteId === activeNoteId) {
          linkedOpen += 1;
        }
      } else {
        pending += 1;
        if (activeNoteId && task.noteId === activeNoteId) {
          linkedOpen += 1;
        }
      }
    }
    return {
      all: tasks.length,
      open: pending + inProgress,
      linkedOpen,
      pending,
      inProgress,
      done,
    };
  }, [activeNoteId, tasks]);

  const pendingProposalCount = useMemo(() => {
    if (!activeNote?.aiEnabled || aiSyncMode === 'auto' || trayResolvedAll || !extraction) {
      return 0;
    }
    return countActionableProposals(extraction);
  }, [activeNote?.aiEnabled, aiSyncMode, extraction, trayResolvedAll]);

  const panelCounts = useMemo<TasksSidePanelCounts>(
    () => ({
      openTaskCount: counts.open,
      linkedTaskCount: counts.linkedOpen,
      pendingProposalCount,
    }),
    [counts.linkedOpen, counts.open, pendingProposalCount],
  );

  useEffect(() => {
    if (!enabled) {
      return;
    }
    onPanelCountsChange?.(panelCounts);
  }, [enabled, onPanelCountsChange, panelCounts]);

  // Compute all items linked via sourceQuote to the active note with stable reference equality
  const lastLinkedItemsRef = useRef<{
    readonly signature: string;
    readonly items: readonly LinkedSourceQuoteItem[];
  }>({ signature: '', items: [] });

  const linkedQuoteItems = useMemo<readonly LinkedSourceQuoteItem[]>(() => {
    const linked: LinkedSourceQuoteItem[] = [];
    if (activeNoteId) {
      for (const task of tasks) {
        if (task.sourceQuote && (task.noteId === null || task.noteId === activeNoteId)) {
          linked.push({
            id: task.id,
            kind: 'task',
            title: task.title,
            sourceQuote: task.sourceQuote,
          });
        }
      }
      for (const item of inMindItems) {
        if (item.sourceQuote && item.sourceNoteId === activeNoteId) {
          linked.push({
            id: item.id,
            kind: 'in_mind',
            title: item.title,
            sourceQuote: item.sourceQuote,
          });
        }
      }
      for (const event of storedCalendarEvents) {
        const linkedEvent = event as {
          readonly sourceNoteId?: string | null;
          readonly sourceQuote?: string | null;
        };
        const eventQuote = linkedEvent.sourceQuote?.trim() ?? '';
        if (linkedEvent.sourceNoteId === activeNoteId && eventQuote.length > 0) {
          linked.push({
            id: event.id,
            kind: 'event',
            title: event.title,
            sourceQuote: eventQuote,
          });
        }
      }
    }
    const signature = linked
      .map((entry) => `${entry.id}:${entry.kind}:${entry.sourceQuote}`)
      .join('|');
    if (signature === lastLinkedItemsRef.current.signature) {
      return lastLinkedItemsRef.current.items;
    }
    lastLinkedItemsRef.current = { signature, items: linked };
    return linked;
  }, [activeNoteId, inMindItems, storedCalendarEvents, tasks]);

  const lastEmittedLinkedRef = useRef<readonly LinkedSourceQuoteItem[] | null>(null);
  useEffect(() => {
    if (!enabled || !onLinkedItemsChange) {
      return;
    }
    if (lastEmittedLinkedRef.current === linkedQuoteItems) {
      return;
    }
    lastEmittedLinkedRef.current = linkedQuoteItems;
    onLinkedItemsChange(linkedQuoteItems);
  }, [enabled, linkedQuoteItems, onLinkedItemsChange]);

  return useMemo<NoteAiOrchestrator>(
    () => ({
      userId,
      isAuthenticated,
      apiBaseUrl: apiClient.baseUrl,
      resolvedIsOnline,
      tasks,
      archivedTasks,
      allTasks,
      inMindItems,
      counts,
      pendingProposalCount,
      panelCounts,
      linkedQuoteItems,
      extraction,
      isAnalyzing,
      isSubmittingCaretFeedback,
      quotaError,
      aiError,
      trayResolvedAll,
      aiActivityEntries,
      addTask,
      addTasksBatch,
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
      reanalyzeNote,
      refreshAiActivity,
      handleClearAiActivity,
      handleAcceptProposedTask,
      handleAcceptProposedEvent,
      handleAcceptProposedInMind,
      handleAcceptAllProposals,
      handleDismissProposal,
      handleDismissAllProposals,
    }),
    [
      addSubtask,
      addTask,
      addTasksBatch,
      aiActivityEntries,
      aiError,
      allTasks,
      apiClient.baseUrl,
      archiveTask,
      archivedTasks,
      counts,
      deleteSubtask,
      deleteTask,
      extraction,
      handleAcceptAllProposals,
      handleAcceptProposedEvent,
      handleAcceptProposedInMind,
      handleAcceptProposedTask,
      handleClearAiActivity,
      handleDismissAllProposals,
      handleDismissProposal,
      handleExecuteAgentActions,
      handleNoteFeedbackInstruction,
      handleReanalyze,
      handleRecordAgentActivity,
      inMindItems,
      isAnalyzing,
      isAuthenticated,
      isSubmittingCaretFeedback,
      linkedQuoteItems,
      panelCounts,
      pendingProposalCount,
      quotaError,
      reanalyzeNote,
      refreshAiActivity,
      resolvedIsOnline,
      restoreTask,
      tasks,
      toggleSubtask,
      toggleTaskDone,
      trayResolvedAll,
      updateSubtask,
      updateTask,
      updateTaskStatus,
      userId,
    ],
  );
}
