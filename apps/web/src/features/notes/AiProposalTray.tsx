import type {
  AiExtractionOutput,
  ApiErrorCode,
  FreeBusySlot,
  ProposedEvent,
  ProposedInMind,
  ProposedTag,
  ProposedTask,
  TaskPriority,
} from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import { type ThinkingState, ThinkingStatus, cn } from '@cedar/ui';
import {
  AlertCircle,
  Calendar,
  Check,
  Clock,
  Flag,
  Lightbulb,
  ListTree,
  MapPin,
  RefreshCw,
  Tag,
  X,
} from 'lucide-react';
import { AnimatePresence, useReducedMotionConfig } from 'motion/react';
import * as m from 'motion/react-m';
import {
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isReduceMotionPreferred, morphListItemMotion } from '../../components/morph-motion';
import { useOptionalRouter } from '../../lib/router';
import './AiFeatures.css';

export type ProposalKind = 'task' | 'event' | 'in_mind';

export interface AcceptedProposalsBundle {
  readonly tasks: readonly ProposedTask[];
  readonly events: readonly ProposedEvent[];
  readonly inMindItems: readonly ProposedInMind[];
  readonly tags: readonly ProposedTag[];
}

export interface AiProposalTrayProps {
  readonly extraction: AiExtractionOutput | null;
  readonly isAnalyzing?: boolean;
  readonly thinkingState?: ThinkingState;
  readonly quotaError?: ApiErrorCode | null;
  readonly creditsResetAt?: string | null;
  readonly errorMessage?: string | null;
  readonly aiEnabled?: boolean;
  readonly locale?: SupportedLocale;
  readonly now?: Date;
  readonly onAcceptTask?: (task: ProposedTask, index: number) => void;
  readonly onAcceptEvent?: (event: ProposedEvent, index: number) => void;
  readonly onAcceptInMind?: (item: ProposedInMind, index: number) => void;
  readonly onAcceptAll?: (bundle: AcceptedProposalsBundle) => void;
  readonly onDismissProposal?: (kind: ProposalKind, index: number, sourceQuote: string) => void;
  readonly onDismissAll?: () => void;
  readonly onReanalyze?: () => void;
  readonly onViewCredits?: () => void;
  readonly onHoverSourceQuote?: (quote: string | null) => void;
  readonly className?: string;
}

interface IndexedProposal<T> {
  readonly index: number;
  readonly key: string;
  readonly item: T;
}

function isSameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function formatFriendlyDateTime(
  iso: string | null | undefined,
  locale: SupportedLocale,
  now: Date,
  allDay = false,
): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  let dayLabel: string;
  if (isSameCalendarDay(date, now)) {
    dayLabel = locale === 'en' ? 'Today' : 'Hoy';
  } else if (isSameCalendarDay(date, tomorrow)) {
    dayLabel = locale === 'en' ? 'Tomorrow' : 'Mañana';
  } else {
    dayLabel = new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
    }).format(date);
  }

  if (allDay) {
    return dayLabel;
  }

  const hours = date.getHours();
  const minutes = date.getMinutes();
  const timeText = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  return `${dayLabel} · ${timeText}`;
}

function formatEventTimeRange(
  event: ProposedEvent,
  locale: SupportedLocale,
  now: Date,
): string | null {
  const start = new Date(event.startAt);
  const end = new Date(event.endAt);
  if (Number.isNaN(start.getTime())) {
    return null;
  }
  const dayPart = formatFriendlyDateTime(event.startAt, locale, now, true);
  if (event.allDay) {
    return dayPart ? `${dayPart} · ${locale === 'en' ? 'All day' : 'Todo el día'}` : null;
  }
  const startClock = `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;
  const endClock = Number.isNaN(end.getTime())
    ? null
    : `${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`;
  const range = endClock ? `${startClock}–${endClock}` : startClock;
  return dayPart ? `${dayPart} · ${range}` : range;
}

function formatAlternativeSlotClockRange(slot: FreeBusySlot | null | undefined): string | null {
  if (!slot) {
    return null;
  }
  const start = new Date(slot.startAt);
  const end = new Date(slot.endAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return null;
  }
  const startClock = `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;
  const endClock = `${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`;
  return `${startClock}–${endClock}`;
}

function getNextTaskPriority(current: TaskPriority): TaskPriority {
  if (current === 'low') {
    return 'medium';
  }
  if (current === 'medium') {
    return 'high';
  }
  return 'low';
}

function formatPriorityLabel(priority: TaskPriority, locale: SupportedLocale): string {
  if (locale === 'en') {
    if (priority === 'high') {
      return 'High';
    }
    if (priority === 'low') {
      return 'Low';
    }
    return 'Medium';
  }
  if (priority === 'high') {
    return 'Alta';
  }
  if (priority === 'low') {
    return 'Baja';
  }
  return 'Media';
}

function resolveProposalQuote(
  sourceQuote: string | null | undefined,
  fallbackTitle: string,
): string {
  const trimmed = sourceQuote?.trim() ?? '';
  if (trimmed.length > 0) {
    return trimmed;
  }
  return fallbackTitle.trim();
}

function formatQuotaResetHint(
  iso: string | null | undefined,
  locale: SupportedLocale,
): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const formatted = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
  })
    .format(date)
    .replace(/\.$/, '');
  return locale === 'en' ? `Resets ${formatted}` : `Se renuevan el ${formatted}`;
}

export function AiProposalTray({
  extraction,
  isAnalyzing = false,
  thinkingState,
  quotaError = null,
  creditsResetAt = null,
  errorMessage = null,
  aiEnabled = false,
  locale = 'es',
  now,
  onAcceptTask,
  onAcceptEvent,
  onAcceptInMind,
  onAcceptAll,
  onDismissProposal,
  onDismissAll,
  onReanalyze,
  onViewCredits,
  onHoverSourceQuote,
  className,
}: AiProposalTrayProps): ReactNode {
  const headingId = useId();
  const router = useOptionalRouter();
  const referenceNow = useMemo(() => now ?? new Date(), [now]);
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion = Boolean(reduceMotionConfig) || isReduceMotionPreferred();
  const proposalRowMotion = isReducedMotion ? {} : morphListItemMotion;

  const [resolvedKeys, setResolvedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [editedTitles, setEditedTitles] = useState<Readonly<Record<string, string>>>({});
  const [editedPriorities, setEditedPriorities] = useState<Readonly<Record<string, TaskPriority>>>(
    {},
  );
  const [appliedEventSlots, setAppliedEventSlots] = useState<
    Readonly<Record<string, { readonly startAt: string; readonly endAt: string }>>
  >({});
  const [statusMessage, setStatusMessage] = useState('');
  const lastEmittedQuoteRef = useRef<string | null>(null);

  // Reset local edits/dismissals whenever a fresh extraction arrives
  useEffect(() => {
    if (extraction !== undefined) {
      setResolvedKeys(new Set());
      setEditedTitles({});
      setEditedPriorities({});
      setAppliedEventSlots({});
      lastEmittedQuoteRef.current = null;
    }
  }, [extraction]);

  const emitHoverSourceQuote = useCallback(
    (nextQuote: string | null) => {
      const normalized = nextQuote?.trim() ? nextQuote.trim() : null;
      if (lastEmittedQuoteRef.current === normalized) {
        return;
      }
      lastEmittedQuoteRef.current = normalized;
      onHoverSourceQuote?.(normalized);
    },
    [onHoverSourceQuote],
  );

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            heading: 'Note proposals',
            acceptAll: 'Accept all',
            dismissAll: 'Dismiss all',
            reanalyze: 'Re-analyze',
            tasksGroup: 'Tasks',
            eventsGroup: 'Events',
            inMindGroup: 'In mind',
            accept: 'Accept',
            dismiss: 'Dismiss',
            editTitlePrefix: 'Edit title',
            analyzingLabel: 'Analyzing note…',
            reconcilingLabel: 'Reconciling changes…',
            quotaNotice: 'No AI credits available. Your note was saved without AI processing.',
            viewCreditsLabel: 'View credits',
            retryLabel: 'Retry',
            conflictLabel: 'Schedule conflict',
            useAlternativeSlot: (range: string) => `Use ${range}`,
            slotAppliedFeedback: (range: string) => `Time updated to ${range}`,
            priorityButtonAria: (label: string) => `Priority: ${label}. Change priority`,
            priorityUpdatedFeedback: (label: string) => `Priority set to ${label}`,
            nudgeDays: (days: number) =>
              days === 1 ? 'Remind in 1 day' : `Remind in ${days} days`,
            subtasksCount: (count: number) => (count === 1 ? '1 subtask' : `${count} subtasks`),
            alreadySynced: (count: number) =>
              count === 1 ? '1 item already in your tasks' : `${count} items already in your tasks`,
            noNewProposals: 'No new proposals for this note',
            acceptedFeedback: 'Proposal accepted',
            acceptedAllFeedback: 'All proposals accepted',
            dismissedFeedback: 'Proposal dismissed',
          }
        : {
            heading: 'Propuestas de la nota',
            acceptAll: 'Aceptar todo',
            dismissAll: 'Descartar todo',
            reanalyze: 'Re-analizar',
            tasksGroup: 'Tareas',
            eventsGroup: 'Eventos',
            inMindGroup: 'En mente',
            accept: 'Aceptar',
            dismiss: 'Descartar',
            editTitlePrefix: 'Editar título',
            analyzingLabel: 'Analizando nota…',
            reconcilingLabel: 'Reconciliando cambios…',
            quotaNotice: 'Sin créditos de IA disponibles. Tu nota se guardó sin cambios.',
            viewCreditsLabel: 'Ver créditos',
            retryLabel: 'Reintentar',
            conflictLabel: 'Conflicto de horario',
            useAlternativeSlot: (range: string) => `Usar ${range}`,
            slotAppliedFeedback: (range: string) => `Horario actualizado a ${range}`,
            priorityButtonAria: (label: string) => `Prioridad: ${label}. Cambiar prioridad`,
            priorityUpdatedFeedback: (label: string) => `Prioridad cambiada a ${label}`,
            nudgeDays: (days: number) =>
              days === 1 ? 'Recordar en 1 día' : `Recordar en ${days} días`,
            subtasksCount: (count: number) => (count === 1 ? '1 subtarea' : `${count} subtareas`),
            alreadySynced: (count: number) =>
              count === 1
                ? '1 ya registrada en tus tareas'
                : `${count} ya registradas en tus tareas`,
            noNewProposals: 'Sin propuestas nuevas para esta nota',
            acceptedFeedback: 'Propuesta aceptada',
            acceptedAllFeedback: 'Todas las propuestas aceptadas',
            dismissedFeedback: 'Propuesta descartada',
          },
    [locale],
  );

  const pendingTasks = useMemo<readonly IndexedProposal<ProposedTask>[]>(() => {
    if (!extraction) {
      return [];
    }
    const items: IndexedProposal<ProposedTask>[] = [];
    extraction.tasks.forEach((task, index) => {
      const key = `task:${index}`;
      if (task.reconciliationAction !== 'noop' && !resolvedKeys.has(key)) {
        items.push({ index, key, item: task });
      }
    });
    return items;
  }, [extraction, resolvedKeys]);

  const pendingEvents = useMemo<readonly IndexedProposal<ProposedEvent>[]>(() => {
    if (!extraction) {
      return [];
    }
    const items: IndexedProposal<ProposedEvent>[] = [];
    extraction.events.forEach((event, index) => {
      const key = `event:${index}`;
      if (event.reconciliationAction !== 'noop' && !resolvedKeys.has(key)) {
        items.push({ index, key, item: event });
      }
    });
    return items;
  }, [extraction, resolvedKeys]);

  const pendingInMind = useMemo<readonly IndexedProposal<ProposedInMind>[]>(() => {
    if (!extraction) {
      return [];
    }
    const items: IndexedProposal<ProposedInMind>[] = [];
    extraction.inMindItems.forEach((inMind, index) => {
      const key = `in_mind:${index}`;
      if (inMind.reconciliationAction !== 'noop' && !resolvedKeys.has(key)) {
        items.push({ index, key, item: inMind });
      }
    });
    return items;
  }, [extraction, resolvedKeys]);

  const noopTaskCount = useMemo(() => {
    if (!extraction) {
      return 0;
    }
    return extraction.tasks.filter((task) => task.reconciliationAction === 'noop').length;
  }, [extraction]);

  const totalActionableCount = pendingTasks.length + pendingEvents.length + pendingInMind.length;

  const primaryTagLabel = extraction?.tags[0]?.name ?? null;

  const getEditedTitle = useCallback(
    (key: string, fallback: string): string => {
      const draft = editedTitles[key];
      return draft !== undefined ? draft : fallback;
    },
    [editedTitles],
  );

  const handleTitleChange = useCallback((key: string, value: string) => {
    setEditedTitles((prev) => ({ ...prev, [key]: value }));
  }, []);

  const getEditedPriority = useCallback(
    (key: string, fallback: TaskPriority): TaskPriority => editedPriorities[key] ?? fallback,
    [editedPriorities],
  );

  const handleCycleTaskPriority = useCallback(
    (key: string, currentPriority: TaskPriority) => {
      const nextPriority = getNextTaskPriority(currentPriority);
      setEditedPriorities((prev) => ({ ...prev, [key]: nextPriority }));
      setStatusMessage(copy.priorityUpdatedFeedback(formatPriorityLabel(nextPriority, locale)));
    },
    [copy, locale],
  );

  const resolveEffectiveEvent = useCallback(
    (key: string, event: ProposedEvent): ProposedEvent => {
      const override = appliedEventSlots[key];
      if (!override) {
        return event;
      }
      return {
        ...event,
        startAt: override.startAt,
        endAt: override.endAt,
        conflictDetected: false,
        suggestedAlternativeSlot: null,
      };
    },
    [appliedEventSlots],
  );

  const handleApplyAlternativeSlot = useCallback(
    (key: string, slot: FreeBusySlot, clockRange: string) => {
      setAppliedEventSlots((prev) => ({
        ...prev,
        [key]: { startAt: slot.startAt, endAt: slot.endAt },
      }));
      setStatusMessage(copy.slotAppliedFeedback(clockRange));
    },
    [copy],
  );

  const markResolved = useCallback((key: string) => {
    setResolvedKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, []);

  const handleRowHoverEnd = useCallback(
    (event: MouseEvent<HTMLLIElement> | PointerEvent<HTMLLIElement>) => {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (activeEl instanceof Node && event.currentTarget.contains(activeEl)) {
        return;
      }
      emitHoverSourceQuote(null);
    },
    [emitHoverSourceQuote],
  );

  const handleRowFocusOut = useCallback(
    (event: FocusEvent<HTMLLIElement>) => {
      const nextFocused = event.relatedTarget as Node | null;
      if (!event.currentTarget.contains(nextFocused)) {
        emitHoverSourceQuote(null);
      }
    },
    [emitHoverSourceQuote],
  );

  const handleAcceptTaskRow = useCallback(
    (entry: IndexedProposal<ProposedTask>) => {
      const nextTitle = getEditedTitle(entry.key, entry.item.title).trim() || entry.item.title;
      const nextPriority = getEditedPriority(entry.key, entry.item.priority);
      markResolved(entry.key);
      emitHoverSourceQuote(null);
      onAcceptTask?.({ ...entry.item, title: nextTitle, priority: nextPriority }, entry.index);
      setStatusMessage(copy.acceptedFeedback);
    },
    [
      copy.acceptedFeedback,
      emitHoverSourceQuote,
      getEditedPriority,
      getEditedTitle,
      markResolved,
      onAcceptTask,
    ],
  );

  const handleAcceptEventRow = useCallback(
    (entry: IndexedProposal<ProposedEvent>) => {
      const effective = resolveEffectiveEvent(entry.key, entry.item);
      const nextTitle = getEditedTitle(entry.key, effective.title).trim() || effective.title;
      markResolved(entry.key);
      emitHoverSourceQuote(null);
      onAcceptEvent?.({ ...effective, title: nextTitle }, entry.index);
      setStatusMessage(copy.acceptedFeedback);
    },
    [
      copy.acceptedFeedback,
      emitHoverSourceQuote,
      getEditedTitle,
      markResolved,
      onAcceptEvent,
      resolveEffectiveEvent,
    ],
  );

  const handleAcceptInMindRow = useCallback(
    (entry: IndexedProposal<ProposedInMind>) => {
      const nextTitle = getEditedTitle(entry.key, entry.item.title).trim() || entry.item.title;
      markResolved(entry.key);
      emitHoverSourceQuote(null);
      onAcceptInMind?.({ ...entry.item, title: nextTitle }, entry.index);
      setStatusMessage(copy.acceptedFeedback);
    },
    [copy.acceptedFeedback, emitHoverSourceQuote, getEditedTitle, markResolved, onAcceptInMind],
  );

  const handleDismissRow = useCallback(
    (kind: ProposalKind, index: number, key: string, sourceQuote: string) => {
      markResolved(key);
      emitHoverSourceQuote(null);
      onDismissProposal?.(kind, index, sourceQuote);
      setStatusMessage(copy.dismissedFeedback);
    },
    [copy.dismissedFeedback, emitHoverSourceQuote, markResolved, onDismissProposal],
  );

  const handleAcceptAll = useCallback(() => {
    if (totalActionableCount === 0) {
      return;
    }

    const acceptedTasks = pendingTasks.map((entry) => ({
      ...entry.item,
      title: getEditedTitle(entry.key, entry.item.title).trim() || entry.item.title,
      priority: getEditedPriority(entry.key, entry.item.priority),
    }));
    const acceptedEvents = pendingEvents.map((entry) => {
      const effective = resolveEffectiveEvent(entry.key, entry.item);
      return {
        ...effective,
        title: getEditedTitle(entry.key, effective.title).trim() || effective.title,
      };
    });
    const acceptedInMind = pendingInMind.map((entry) => ({
      ...entry.item,
      title: getEditedTitle(entry.key, entry.item.title).trim() || entry.item.title,
    }));
    const acceptedTags = extraction?.tags ?? [];

    const allKeys = new Set(resolvedKeys);
    for (const entry of pendingTasks) {
      allKeys.add(entry.key);
    }
    for (const entry of pendingEvents) {
      allKeys.add(entry.key);
    }
    for (const entry of pendingInMind) {
      allKeys.add(entry.key);
    }
    setResolvedKeys(allKeys);
    emitHoverSourceQuote(null);

    if (onAcceptAll) {
      onAcceptAll({
        tasks: acceptedTasks,
        events: acceptedEvents,
        inMindItems: acceptedInMind,
        tags: acceptedTags,
      });
    } else {
      pendingTasks.forEach((entry, idx) => {
        const updated = acceptedTasks[idx];
        if (updated) {
          onAcceptTask?.(updated, entry.index);
        }
      });
      pendingEvents.forEach((entry, idx) => {
        const updated = acceptedEvents[idx];
        if (updated) {
          onAcceptEvent?.(updated, entry.index);
        }
      });
      pendingInMind.forEach((entry, idx) => {
        const updated = acceptedInMind[idx];
        if (updated) {
          onAcceptInMind?.(updated, entry.index);
        }
      });
    }

    setStatusMessage(copy.acceptedAllFeedback);
  }, [
    copy.acceptedAllFeedback,
    emitHoverSourceQuote,
    extraction?.tags,
    getEditedPriority,
    getEditedTitle,
    onAcceptAll,
    onAcceptEvent,
    onAcceptInMind,
    onAcceptTask,
    pendingEvents,
    pendingInMind,
    pendingTasks,
    resolveEffectiveEvent,
    resolvedKeys,
    totalActionableCount,
  ]);

  const handleDismissAll = useCallback(() => {
    const allKeys = new Set(resolvedKeys);
    for (const entry of pendingTasks) {
      allKeys.add(entry.key);
    }
    for (const entry of pendingEvents) {
      allKeys.add(entry.key);
    }
    for (const entry of pendingInMind) {
      allKeys.add(entry.key);
    }
    setResolvedKeys(allKeys);
    emitHoverSourceQuote(null);
    onDismissAll?.();
    setStatusMessage(copy.dismissedFeedback);
  }, [
    copy.dismissedFeedback,
    emitHoverSourceQuote,
    onDismissAll,
    pendingEvents,
    pendingInMind,
    pendingTasks,
    resolvedKeys,
  ]);

  const isQuotaBlocked = quotaError === 'INSUFFICIENT_CREDITS';
  const quotaResetHint = useMemo(
    () => (isQuotaBlocked ? formatQuotaResetHint(creditsResetAt, locale) : null),
    [creditsResetAt, isQuotaBlocked, locale],
  );
  const handleViewCredits = useCallback(() => {
    if (onViewCredits) {
      onViewCredits();
      return;
    }
    router?.push('/settings', { query: { tab: 'credits' } });
  }, [onViewCredits, router]);
  const trimmedErrorMessage = errorMessage?.trim() ?? '';
  const hasRemoteError = !isQuotaBlocked && trimmedErrorMessage.length > 0;
  const activeThinkingState: ThinkingState = thinkingState ?? (isAnalyzing ? 'thinking' : 'idle');
  const showThinking =
    isAnalyzing || activeThinkingState === 'thinking' || activeThinkingState === 'reconciling';

  const shouldRender =
    showThinking ||
    isQuotaBlocked ||
    hasRemoteError ||
    totalActionableCount > 0 ||
    (aiEnabled && noopTaskCount > 0);

  if (!shouldRender) {
    return null;
  }

  return (
    <section
      aria-labelledby={headingId}
      data-testid="ai-proposal-tray"
      className={cn('cedar-ai-tray cedar-flow-in', className)}
    >
      <header className="cedar-ai-tray__header">
        <div className="cedar-ai-tray__title-wrap">
          <span className="cedar-ai-tray__dot" aria-hidden="true" />
          <h3 id={headingId} className="cedar-ai-tray__title">
            {copy.heading}
          </h3>
          {totalActionableCount > 0 ? (
            <span className="cedar-ai-tray__count cedar-tabular">{totalActionableCount}</span>
          ) : null}
        </div>

        <div className="cedar-ai-tray__controls">
          {totalActionableCount > 0 ? (
            <>
              <button
                type="button"
                className="cedar-ai-tray__accept-all cedar-pressable"
                onClick={handleAcceptAll}
              >
                {copy.acceptAll}
              </button>
              <button
                type="button"
                aria-label={copy.dismissAll}
                title={copy.dismissAll}
                className="cedar-ai-tray__icon-btn cedar-pressable"
                onClick={handleDismissAll}
              >
                <X size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </>
          ) : null}

          {onReanalyze ? (
            <button
              type="button"
              aria-label={copy.reanalyze}
              title={copy.reanalyze}
              disabled={showThinking}
              className="cedar-ai-tray__icon-btn cedar-pressable"
              onClick={onReanalyze}
            >
              <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>

      {showThinking ? (
        <div className="cedar-ai-tray__thinking" data-testid="ai-proposal-thinking">
          <ThinkingStatus
            state={activeThinkingState === 'idle' ? 'thinking' : activeThinkingState}
            labels={{
              thinking: copy.analyzingLabel,
              reconciling: copy.reconcilingLabel,
            }}
          />
        </div>
      ) : null}

      {isQuotaBlocked ? (
        <output className="cedar-ai-tray__quota-banner" data-testid="ai-quota-banner">
          <AlertCircle
            size={15}
            strokeWidth={1.5}
            aria-hidden="true"
            className="cedar-ai-tray__quota-icon"
          />
          <div className="cedar-ai-tray__quota-body">
            <span className="cedar-ai-tray__quota-text">{copy.quotaNotice}</span>
            {quotaResetHint ? (
              <span className="cedar-ai-tray__quota-reset" data-testid="ai-quota-reset-hint">
                {quotaResetHint}
              </span>
            ) : null}
            <button
              type="button"
              data-testid="ai-quota-view-credits-btn"
              className="cedar-ai-tray__quota-cta cedar-pressable"
              onClick={handleViewCredits}
            >
              {copy.viewCreditsLabel}
            </button>
          </div>
        </output>
      ) : null}

      {hasRemoteError ? (
        <div role="alert" className="cedar-ai-tray__error-banner" data-testid="ai-error-banner">
          <AlertCircle
            size={15}
            strokeWidth={1.5}
            aria-hidden="true"
            className="cedar-ai-tray__error-icon"
          />
          <div className="cedar-ai-tray__error-body">
            <span className="cedar-ai-tray__error-text">{trimmedErrorMessage}</span>
            {onReanalyze ? (
              <button
                type="button"
                disabled={showThinking}
                className="cedar-ai-tray__error-retry cedar-pressable"
                onClick={onReanalyze}
              >
                <RefreshCw size={12} strokeWidth={1.5} aria-hidden="true" />
                <span>{copy.retryLabel}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {totalActionableCount > 0 ? (
        <div className="cedar-ai-tray__groups">
          {pendingTasks.length > 0 ? (
            <div className="cedar-ai-tray__group">
              <div className="cedar-ai-tray__group-label">
                <span>{copy.tasksGroup}</span>
                <span className="cedar-tabular">{pendingTasks.length}</span>
              </div>
              <ul className="cedar-ai-tray__list" aria-label={copy.tasksGroup}>
                <AnimatePresence mode="popLayout" initial={false}>
                  {pendingTasks.map((entry) => {
                    const titleValue = getEditedTitle(entry.key, entry.item.title);
                    const effectivePriority = getEditedPriority(entry.key, entry.item.priority);
                    const dueText = formatFriendlyDateTime(
                      entry.item.dueAt,
                      locale,
                      referenceNow,
                      false,
                    );
                    const priorityText = formatPriorityLabel(effectivePriority, locale);
                    const subtasksLength = entry.item.subtasks?.length ?? 0;
                    const rowQuote = resolveProposalQuote(entry.item.sourceQuote, entry.item.title);

                    return (
                      <m.li
                        key={entry.key}
                        {...proposalRowMotion}
                        data-testid={`proposal-task-${entry.index}`}
                        data-source-quote={rowQuote}
                        className="cedar-ai-proposal"
                        onMouseEnter={() => emitHoverSourceQuote(rowQuote)}
                        onMouseOver={() => emitHoverSourceQuote(rowQuote)}
                        onPointerEnter={() => emitHoverSourceQuote(rowQuote)}
                        onMouseLeave={handleRowHoverEnd}
                        onPointerLeave={handleRowHoverEnd}
                        onFocus={() => emitHoverSourceQuote(rowQuote)}
                        onBlur={handleRowFocusOut}
                      >
                        <div className="cedar-ai-proposal__main">
                          <input
                            type="text"
                            autoComplete="off"
                            aria-label={`${copy.editTitlePrefix}: ${entry.item.title}`}
                            value={titleValue}
                            onChange={(event) =>
                              handleTitleChange(entry.key, event.currentTarget.value)
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                                event.currentTarget.blur();
                              }
                            }}
                            className="cedar-ai-proposal__title-input"
                          />

                          <div className="cedar-ai-proposal__actions">
                            <button
                              type="button"
                              aria-label={`${copy.accept}: ${titleValue}`}
                              title={copy.accept}
                              className="cedar-ai-proposal__action cedar-ai-proposal__action--accept cedar-pressable"
                              onClick={() => handleAcceptTaskRow(entry)}
                            >
                              <Check size={14} strokeWidth={1.7} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-label={`${copy.dismiss}: ${titleValue}`}
                              title={copy.dismiss}
                              className="cedar-ai-proposal__action cedar-pressable"
                              onClick={() =>
                                handleDismissRow(
                                  'task',
                                  entry.index,
                                  entry.key,
                                  entry.item.sourceQuote,
                                )
                              }
                            >
                              <X size={14} strokeWidth={1.6} aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        <div className="cedar-ai-proposal__meta">
                          <button
                            type="button"
                            className="cedar-ai-proposal__meta-item cedar-ai-proposal__priority-btn cedar-pressable"
                            data-priority={effectivePriority}
                            data-testid={`proposal-task-priority-${entry.index}`}
                            aria-label={copy.priorityButtonAria(priorityText)}
                            title={copy.priorityButtonAria(priorityText)}
                            onClick={() => handleCycleTaskPriority(entry.key, effectivePriority)}
                          >
                            <Flag size={11} strokeWidth={1.5} aria-hidden="true" />
                            <span>{priorityText}</span>
                          </button>

                          {dueText ? (
                            <span className="cedar-ai-proposal__meta-item cedar-tabular">
                              <Calendar size={11} strokeWidth={1.5} aria-hidden="true" />
                              <span>{dueText}</span>
                            </span>
                          ) : null}

                          {entry.item.estimatedMinutes ? (
                            <span className="cedar-ai-proposal__meta-item cedar-tabular">
                              <Clock size={11} strokeWidth={1.5} aria-hidden="true" />
                              <span>{entry.item.estimatedMinutes} min</span>
                            </span>
                          ) : null}

                          {primaryTagLabel ? (
                            <span className="cedar-ai-proposal__meta-item">
                              <Tag size={11} strokeWidth={1.5} aria-hidden="true" />
                              <span>{primaryTagLabel}</span>
                            </span>
                          ) : null}

                          {subtasksLength > 0 ? (
                            <span className="cedar-ai-proposal__meta-item cedar-tabular">
                              <ListTree size={11} strokeWidth={1.5} aria-hidden="true" />
                              <span>{copy.subtasksCount(subtasksLength)}</span>
                            </span>
                          ) : null}
                        </div>
                      </m.li>
                    );
                  })}
                </AnimatePresence>
              </ul>
            </div>
          ) : null}

          {pendingEvents.length > 0 ? (
            <div className="cedar-ai-tray__group">
              <div className="cedar-ai-tray__group-label">
                <span>{copy.eventsGroup}</span>
                <span className="cedar-tabular">{pendingEvents.length}</span>
              </div>
              <ul className="cedar-ai-tray__list" aria-label={copy.eventsGroup}>
                <AnimatePresence mode="popLayout" initial={false}>
                  {pendingEvents.map((entry) => {
                    const effectiveEvent = resolveEffectiveEvent(entry.key, entry.item);
                    const titleValue = getEditedTitle(entry.key, effectiveEvent.title);
                    const rangeText = formatEventTimeRange(effectiveEvent, locale, referenceNow);
                    const rowQuote = resolveProposalQuote(
                      effectiveEvent.sourceQuote,
                      effectiveEvent.title,
                    );
                    const suggestedSlot = effectiveEvent.conflictDetected
                      ? (effectiveEvent.suggestedAlternativeSlot ?? null)
                      : null;
                    const altSlotRange = formatAlternativeSlotClockRange(suggestedSlot);

                    return (
                      <m.li
                        key={entry.key}
                        {...proposalRowMotion}
                        data-testid={`proposal-event-${entry.index}`}
                        data-source-quote={rowQuote}
                        className="cedar-ai-proposal"
                        onMouseEnter={() => emitHoverSourceQuote(rowQuote)}
                        onMouseOver={() => emitHoverSourceQuote(rowQuote)}
                        onPointerEnter={() => emitHoverSourceQuote(rowQuote)}
                        onMouseLeave={handleRowHoverEnd}
                        onPointerLeave={handleRowHoverEnd}
                        onFocus={() => emitHoverSourceQuote(rowQuote)}
                        onBlur={handleRowFocusOut}
                      >
                        <div className="cedar-ai-proposal__main">
                          <input
                            type="text"
                            autoComplete="off"
                            aria-label={`${copy.editTitlePrefix}: ${entry.item.title}`}
                            value={titleValue}
                            onChange={(event) =>
                              handleTitleChange(entry.key, event.currentTarget.value)
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                                event.currentTarget.blur();
                              }
                            }}
                            className="cedar-ai-proposal__title-input"
                          />

                          <div className="cedar-ai-proposal__actions">
                            <button
                              type="button"
                              aria-label={`${copy.accept}: ${titleValue}`}
                              title={copy.accept}
                              className="cedar-ai-proposal__action cedar-ai-proposal__action--accept cedar-pressable"
                              onClick={() => handleAcceptEventRow(entry)}
                            >
                              <Check size={14} strokeWidth={1.7} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-label={`${copy.dismiss}: ${titleValue}`}
                              title={copy.dismiss}
                              className="cedar-ai-proposal__action cedar-pressable"
                              onClick={() =>
                                handleDismissRow(
                                  'event',
                                  entry.index,
                                  entry.key,
                                  entry.item.sourceQuote,
                                )
                              }
                            >
                              <X size={14} strokeWidth={1.6} aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        <div className="cedar-ai-proposal__meta">
                          {rangeText ? (
                            <span className="cedar-ai-proposal__meta-item cedar-tabular">
                              <Calendar size={11} strokeWidth={1.5} aria-hidden="true" />
                              <span>{rangeText}</span>
                            </span>
                          ) : null}

                          {entry.item.location ? (
                            <span className="cedar-ai-proposal__meta-item">
                              <MapPin size={11} strokeWidth={1.5} aria-hidden="true" />
                              <span>{entry.item.location}</span>
                            </span>
                          ) : null}

                          {effectiveEvent.conflictDetected ? (
                            <>
                              <span className="cedar-ai-proposal__meta-item" data-tone="warning">
                                <AlertCircle size={11} strokeWidth={1.5} aria-hidden="true" />
                                <span>{copy.conflictLabel}</span>
                              </span>
                              {suggestedSlot && altSlotRange ? (
                                <button
                                  type="button"
                                  data-testid={`proposal-event-alt-slot-${entry.index}`}
                                  className="cedar-ai-proposal__slot-pill cedar-tabular cedar-pressable"
                                  onClick={() =>
                                    handleApplyAlternativeSlot(
                                      entry.key,
                                      suggestedSlot,
                                      altSlotRange,
                                    )
                                  }
                                >
                                  <Clock size={11} strokeWidth={1.5} aria-hidden="true" />
                                  <span>{copy.useAlternativeSlot(altSlotRange)}</span>
                                </button>
                              ) : null}
                            </>
                          ) : null}
                        </div>
                      </m.li>
                    );
                  })}
                </AnimatePresence>
              </ul>
            </div>
          ) : null}

          {pendingInMind.length > 0 ? (
            <div className="cedar-ai-tray__group">
              <div className="cedar-ai-tray__group-label">
                <span>{copy.inMindGroup}</span>
                <span className="cedar-tabular">{pendingInMind.length}</span>
              </div>
              <ul className="cedar-ai-tray__list" aria-label={copy.inMindGroup}>
                <AnimatePresence mode="popLayout" initial={false}>
                  {pendingInMind.map((entry) => {
                    const titleValue = getEditedTitle(entry.key, entry.item.title);
                    const rowQuote = resolveProposalQuote(entry.item.sourceQuote, entry.item.title);

                    return (
                      <m.li
                        key={entry.key}
                        {...proposalRowMotion}
                        data-testid={`proposal-in-mind-${entry.index}`}
                        data-source-quote={rowQuote}
                        className="cedar-ai-proposal"
                        onMouseEnter={() => emitHoverSourceQuote(rowQuote)}
                        onMouseOver={() => emitHoverSourceQuote(rowQuote)}
                        onPointerEnter={() => emitHoverSourceQuote(rowQuote)}
                        onMouseLeave={handleRowHoverEnd}
                        onPointerLeave={handleRowHoverEnd}
                        onFocus={() => emitHoverSourceQuote(rowQuote)}
                        onBlur={handleRowFocusOut}
                      >
                        <div className="cedar-ai-proposal__main">
                          <input
                            type="text"
                            autoComplete="off"
                            aria-label={`${copy.editTitlePrefix}: ${entry.item.title}`}
                            value={titleValue}
                            onChange={(event) =>
                              handleTitleChange(entry.key, event.currentTarget.value)
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                                event.currentTarget.blur();
                              }
                            }}
                            className="cedar-ai-proposal__title-input"
                          />

                          <div className="cedar-ai-proposal__actions">
                            <button
                              type="button"
                              aria-label={`${copy.accept}: ${titleValue}`}
                              title={copy.accept}
                              className="cedar-ai-proposal__action cedar-ai-proposal__action--accept cedar-pressable"
                              onClick={() => handleAcceptInMindRow(entry)}
                            >
                              <Check size={14} strokeWidth={1.7} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-label={`${copy.dismiss}: ${titleValue}`}
                              title={copy.dismiss}
                              className="cedar-ai-proposal__action cedar-pressable"
                              onClick={() =>
                                handleDismissRow(
                                  'in_mind',
                                  entry.index,
                                  entry.key,
                                  entry.item.sourceQuote,
                                )
                              }
                            >
                              <X size={14} strokeWidth={1.6} aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        <div className="cedar-ai-proposal__meta">
                          <span className="cedar-ai-proposal__meta-item cedar-tabular">
                            <Lightbulb size={11} strokeWidth={1.5} aria-hidden="true" />
                            <span>{copy.nudgeDays(entry.item.suggestedNudgeDays)}</span>
                          </span>
                        </div>
                      </m.li>
                    );
                  })}
                </AnimatePresence>
              </ul>
            </div>
          ) : null}
        </div>
      ) : !showThinking && !isQuotaBlocked && noopTaskCount > 0 ? (
        <p className="cedar-ai-tray__footnote">{copy.noNewProposals}</p>
      ) : null}

      {noopTaskCount > 0 ? (
        <p className="cedar-ai-tray__footnote cedar-tabular" data-testid="ai-proposal-noop-note">
          {copy.alreadySynced(noopTaskCount)}
        </p>
      ) : null}

      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {statusMessage}
      </output>
    </section>
  );
}
