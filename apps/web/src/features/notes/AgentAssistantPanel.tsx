import type { AgentAction, Note } from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import { Button, Toggle, cn } from '@cedar/ui';
import {
  AlertTriangle,
  ArrowUp,
  Check,
  CheckCircle2,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isEscapeOwnedByLayerAbove } from '../../lib/escape-layer';
import './AiFeatures.css';
import { type AgentChatHistoryItem, runAgentTurnForWorkspace } from './aiAgentEngine';
import { isAiAbortError, isAiQuotaError, isAiRemoteError } from './aiLocalExtractor';
import { readAgentAutoMode, writeAgentAutoMode } from './aiNoteScheduler';
import type { WorkspaceTaskItem } from './useWorkspaceTasks';

export interface AgentAssistantMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly appliedActions?: readonly string[];
  readonly isError?: boolean;
  readonly isSystemNote?: boolean;
}

export interface AgentAssistantPanelProps {
  readonly userId?: string;
  readonly activeNote: Note | null;
  readonly tasks: readonly WorkspaceTaskItem[];
  readonly apiBaseUrl: string;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly locale?: SupportedLocale;
  readonly onExecuteActions: (actions: readonly AgentAction[]) => readonly string[];
  readonly onRecordActivity?: (meta: {
    readonly summary: string;
    readonly modelId: string;
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly creditsCharged: number;
    readonly itemsCreated: number;
    readonly itemsUpdated: number;
    readonly source: 'remote' | 'local';
  }) => void;
  readonly onClose?: () => void;
  readonly className?: string;
}

interface AgentThreadCacheEntry {
  readonly messages: readonly AgentAssistantMessage[];
  readonly pendingActions: readonly AgentAction[] | null;
}

interface AgentThreadState extends AgentThreadCacheEntry {
  readonly cacheKey: string;
}

const MAX_AGENT_THREAD_CACHE_ENTRIES = 20;
const agentThreadCache = new Map<string, AgentThreadCacheEntry>();

function buildAgentThreadCacheKey(userId: string, noteId: string | null | undefined): string {
  return `${userId || 'local'}:${noteId ?? '__workspace__'}`;
}

function readAgentThreadCache(cacheKey: string): AgentThreadCacheEntry | null {
  const entry = agentThreadCache.get(cacheKey);
  if (!entry) {
    return null;
  }
  agentThreadCache.delete(cacheKey);
  agentThreadCache.set(cacheKey, entry);
  return entry;
}

function writeAgentThreadCache(cacheKey: string, entry: AgentThreadCacheEntry): void {
  if (entry.messages.length === 0 && (!entry.pendingActions || entry.pendingActions.length === 0)) {
    agentThreadCache.delete(cacheKey);
    return;
  }
  agentThreadCache.delete(cacheKey);
  agentThreadCache.set(cacheKey, entry);
  while (agentThreadCache.size > MAX_AGENT_THREAD_CACHE_ENTRIES) {
    const oldestKey = agentThreadCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    agentThreadCache.delete(oldestKey);
  }
}

export function clearAgentThreadCache(cacheKey?: string): void {
  if (cacheKey !== undefined) {
    agentThreadCache.delete(cacheKey);
    return;
  }
  agentThreadCache.clear();
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function summarizeActionLabel(action: AgentAction, locale: SupportedLocale): string {
  switch (action.kind) {
    case 'create_task':
      return locale === 'en' ? `Create: ${action.task.title}` : `Crear: ${action.task.title}`;
    case 'update_task':
      return locale === 'en'
        ? `Update: ${action.title ?? action.taskTitle ?? 'task'}`
        : `Actualizar: ${action.title ?? action.taskTitle ?? 'tarea'}`;
    case 'complete_task':
      return locale === 'en'
        ? `${action.completed ? 'Complete' : 'Reopen'}: ${action.taskTitle ?? 'task'}`
        : `${action.completed ? 'Completar' : 'Reabrir'}: ${action.taskTitle ?? 'tarea'}`;
    case 'archive_task':
      return locale === 'en'
        ? `Archive: ${action.taskTitle ?? 'task'}`
        : `Archivar: ${action.taskTitle ?? 'tarea'}`;
    case 'delete_task':
      return locale === 'en'
        ? `Delete permanently: ${action.taskTitle}`
        : `Eliminar definitivamente: ${action.taskTitle}`;
    case 'create_event':
      return locale === 'en' ? `Schedule: ${action.event.title}` : `Agendar: ${action.event.title}`;
    case 'create_in_mind':
      return locale === 'en'
        ? `Save idea: ${action.item.title}`
        : `Guardar idea: ${action.item.title}`;
  }
}

export function AgentAssistantPanel({
  userId = 'local',
  activeNote,
  tasks,
  apiBaseUrl,
  isAuthenticated,
  isOnline,
  locale = 'es',
  onExecuteActions,
  onRecordActivity,
  onClose,
  className,
}: AgentAssistantPanelProps): ReactNode {
  const headingId = useId();
  const inputId = useId();
  const threadCacheKey = buildAgentThreadCacheKey(userId, activeNote?.id);

  const [autoMode, setAutoMode] = useState<boolean>(() => readAgentAutoMode());
  const [threadState, setThreadState] = useState<AgentThreadState>(() => {
    const cached = readAgentThreadCache(threadCacheKey);
    return {
      cacheKey: threadCacheKey,
      messages: cached?.messages ?? [],
      pendingActions: cached?.pendingActions ?? null,
    };
  });
  const [draft, setDraft] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isDictating, setIsDictating] = useState(false);

  const messages =
    threadState.cacheKey === threadCacheKey
      ? threadState.messages
      : (readAgentThreadCache(threadCacheKey)?.messages ?? []);
  const pendingActions =
    threadState.cacheKey === threadCacheKey
      ? threadState.pendingActions
      : (readAgentThreadCache(threadCacheKey)?.pendingActions ?? null);

  const threadRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mountedRef = useRef(true);
  const activeCacheKeyRef = useRef(threadCacheKey);
  activeCacheKeyRef.current = threadCacheKey;
  const activeRequestControllerRef = useRef<AbortController | null>(null);
  const lastCompositionEndAtRef = useRef<number | null>(null);
  const hasSpeechSupport = useMemo(() => getSpeechRecognitionCtor() !== null, []);

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            heading: 'Assistant',
            subtitle: 'Organizes your note, tasks, and calendar',
            autoModeLabel: 'Auto mode',
            autoModeHint: 'Runs reversible actions automatically',
            clearLabel: 'New conversation',
            closeLabel: 'Close assistant',
            placeholder: 'What would you like to do?',
            dictateLabel: 'Dictate',
            stopDictateLabel: 'Stop dictation',
            sendLabel: 'Send',
            thinking: 'Thinking…',
            confirmHeading: 'Confirm proposed action?',
            confirmBtn: 'Confirm',
            cancelBtn: 'Cancel',
            confirmedNote: 'Changes applied.',
            cancelledNote: 'Action cancelled.',
            supersededPendingNote: 'Previous pending proposal cancelled.',
            emptyHeading: 'Ask anything about your note or tasks',
            suggestions: [
              'Summarize my open priorities',
              'Add a task for tomorrow morning',
              'Mark the top priority items',
            ],
          }
        : {
            heading: 'Agente',
            subtitle: 'Organiza tu nota, tareas y calendario',
            autoModeLabel: 'Modo automático',
            autoModeHint: 'Ejecuta acciones reversibles al instante',
            clearLabel: 'Nueva conversación',
            closeLabel: 'Cerrar agente',
            placeholder: '¿Qué quieres hacer?',
            dictateLabel: 'Dictar',
            stopDictateLabel: 'Detener dictado',
            sendLabel: 'Enviar',
            thinking: 'Pensando…',
            confirmHeading: '¿Confirmas la acción propuesta?',
            confirmBtn: 'Confirmar',
            cancelBtn: 'Cancelar',
            confirmedNote: 'Cambios aplicados.',
            cancelledNote: 'Acción cancelada.',
            supersededPendingNote: 'Se canceló la propuesta pendiente anterior.',
            emptyHeading: 'Pide ajustes sobre tu nota o tus tareas',
            suggestions: [
              'Resume mis pendientes de hoy',
              'Agrega una tarea para mañana',
              'Prioriza lo más urgente',
            ],
          },
    [locale],
  );

  const abortActiveRequest = useCallback(() => {
    activeRequestControllerRef.current?.abort();
    activeRequestControllerRef.current = null;
  }, []);

  const handleClose = useCallback(() => {
    abortActiveRequest();
    onClose?.();
  }, [abortActiveRequest, onClose]);

  // Hydrate cached conversation when switching user or active note while mounted
  useEffect(() => {
    setThreadState((prev) => {
      if (prev.cacheKey === threadCacheKey) {
        return prev;
      }
      abortActiveRequest();
      setIsSending(false);
      const cached = readAgentThreadCache(threadCacheKey);
      return {
        cacheKey: threadCacheKey,
        messages: cached?.messages ?? [],
        pendingActions: cached?.pendingActions ?? null,
      };
    });
  }, [abortActiveRequest, threadCacheKey]);

  // Persist thread state into bounded session cache keyed by user + note
  useEffect(() => {
    writeAgentThreadCache(threadState.cacheKey, {
      messages: threadState.messages,
      pendingActions: threadState.pendingActions,
    });
  }, [threadState]);

  useEffect(() => {
    mountedRef.current = true;
    const isFinePointer =
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function' ||
      window.matchMedia('(pointer: fine)').matches;
    if (isFinePointer) {
      textareaRef.current?.focus();
    }
    return () => {
      mountedRef.current = false;
      activeRequestControllerRef.current?.abort();
      activeRequestControllerRef.current = null;
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore speech recognition shutdown errors.
      }
    };
  }, []);

  useEffect(() => {
    if (!onClose || typeof window === 'undefined') {
      return undefined;
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isEscapeOwnedByLayerAbove(event)) {
          return;
        }
        event.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleClose, onClose]);

  const scrollTrigger = messages.length + (pendingActions?.length ?? 0) + (isSending ? 1 : 0);
  useEffect(() => {
    if (scrollTrigger >= 0 && threadRef.current) {
      threadRef.current.scrollTop = threadRef.current.scrollHeight;
    }
  }, [scrollTrigger]);

  const handleToggleAutoMode = useCallback((nextChecked: boolean) => {
    setAutoMode(nextChecked);
    writeAgentAutoMode(nextChecked);
  }, []);

  const handleToggleDictation = useCallback(() => {
    if (isDictating) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore stop errors.
      }
      setIsDictating(false);
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      return;
    }
    const recognition = new Ctor();
    recognition.lang = locale === 'en' ? 'en-US' : 'es-MX';
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      if (!mountedRef.current) {
        return;
      }
      const parts: string[] = [];
      for (let i = 0; i < event.results.length; i += 1) {
        const transcript = event.results[i]?.[0]?.transcript?.trim();
        if (transcript) {
          parts.push(transcript);
        }
      }
      const spoken = parts.join(' ').trim();
      if (spoken.length > 0) {
        setDraft((prev) => (prev.trim().length > 0 ? `${prev.trim()} ${spoken}` : spoken));
      }
    };
    recognition.onerror = () => {
      if (mountedRef.current) {
        setIsDictating(false);
      }
    };
    recognition.onend = () => {
      if (mountedRef.current) {
        setIsDictating(false);
      }
    };
    recognitionRef.current = recognition;
    setIsDictating(true);
    try {
      recognition.start();
    } catch {
      setIsDictating(false);
    }
  }, [isDictating, locale]);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const clean = rawText.trim();
      if (clean.length === 0 || isSending) {
        return;
      }

      const requestCacheKey = threadCacheKey;
      const nowMs = Date.now();
      const hadPendingActions = Boolean(pendingActions && pendingActions.length > 0);
      const supersededMsg: AgentAssistantMessage | null = hadPendingActions
        ? {
            id: `agent-superseded-${nowMs}`,
            role: 'assistant',
            content: copy.supersededPendingNote,
            isSystemNote: true,
          }
        : null;
      const userMsg: AgentAssistantMessage = {
        id: `agent-u-${nowMs}`,
        role: 'user',
        content: clean,
      };
      const historyPayload: AgentChatHistoryItem[] = messages
        .filter((msg) => !msg.isError && !msg.isSystemNote)
        .slice(-8)
        .map((msg) => ({ role: msg.role, content: msg.content }));

      setThreadState((prev) => {
        const baseMessages = prev.cacheKey === requestCacheKey ? prev.messages : messages;
        return {
          cacheKey: requestCacheKey,
          messages: supersededMsg
            ? [...baseMessages, supersededMsg, userMsg]
            : [...baseMessages, userMsg],
          pendingActions: null,
        };
      });
      setDraft('');
      setIsSending(true);

      abortActiveRequest();
      const controller = new AbortController();
      activeRequestControllerRef.current = controller;

      try {
        const result = await runAgentTurnForWorkspace({
          message: clean,
          history: historyPayload,
          activeNote: activeNote
            ? { id: activeNote.id, title: activeNote.title, body: activeNote.body }
            : null,
          existingTasks: tasks,
          apiBaseUrl,
          isAuthenticated,
          isOnline,
          locale,
          signal: controller.signal,
        });

        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          activeCacheKeyRef.current !== requestCacheKey
        ) {
          return;
        }

        const hasDestructive = result.output.actions.some(
          (action) => action.kind === 'delete_task',
        );
        const shouldConfirm =
          result.output.actions.length > 0 &&
          (hasDestructive || result.output.requiresConfirmation || !autoMode);

        let appliedLabels: readonly string[] = [];
        if (result.output.actions.length > 0 && !shouldConfirm) {
          appliedLabels = onExecuteActions(result.output.actions);
        }

        const createdCount = result.output.actions.filter(
          (action) =>
            action.kind === 'create_task' ||
            action.kind === 'create_event' ||
            action.kind === 'create_in_mind',
        ).length;
        const updatedCount = result.output.actions.length - createdCount;

        onRecordActivity?.({
          summary: result.output.reply,
          modelId: result.modelId,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          creditsCharged: result.creditsCharged,
          itemsCreated: shouldConfirm ? 0 : createdCount,
          itemsUpdated: shouldConfirm ? 0 : updatedCount,
          source: result.source,
        });

        setThreadState((prev) => {
          if (prev.cacheKey !== requestCacheKey) {
            return prev;
          }
          return {
            cacheKey: requestCacheKey,
            messages: [
              ...prev.messages,
              {
                id: `agent-a-${Date.now()}`,
                role: 'assistant',
                content: result.output.reply,
                ...(appliedLabels.length > 0 ? { appliedActions: appliedLabels } : {}),
              },
            ],
            pendingActions: shouldConfirm ? result.output.actions : null,
          };
        });
      } catch (error) {
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          isAiAbortError(error) ||
          activeCacheKeyRef.current !== requestCacheKey
        ) {
          return;
        }
        const errorText = isAiQuotaError(error)
          ? locale === 'en'
            ? 'No AI credits available right now.'
            : 'No quedan créditos de IA disponibles en este momento.'
          : isAiRemoteError(error)
            ? error.message
            : locale === 'en'
              ? 'Could not reach the assistant. Try again.'
              : 'No se pudo conectar con el asistente. Intenta de nuevo.';

        setThreadState((prev) => {
          if (prev.cacheKey !== requestCacheKey) {
            return prev;
          }
          return {
            ...prev,
            messages: [
              ...prev.messages,
              {
                id: `agent-err-${Date.now()}`,
                role: 'assistant',
                content: errorText,
                isError: true,
              },
            ],
          };
        });
      } finally {
        if (activeRequestControllerRef.current === controller) {
          activeRequestControllerRef.current = null;
        }
        if (mountedRef.current && !controller.signal.aborted) {
          setIsSending(false);
        }
      }
    },
    [
      abortActiveRequest,
      activeNote,
      apiBaseUrl,
      autoMode,
      copy.supersededPendingNote,
      isAuthenticated,
      isOnline,
      isSending,
      locale,
      messages,
      onExecuteActions,
      onRecordActivity,
      pendingActions,
      tasks,
      threadCacheKey,
    ],
  );

  const handleConfirmPending = useCallback(() => {
    if (!pendingActions || pendingActions.length === 0) {
      return;
    }
    const appliedLabels = onExecuteActions(pendingActions);
    setThreadState((prev) => ({
      cacheKey: threadCacheKey,
      messages: [
        ...(prev.cacheKey === threadCacheKey ? prev.messages : messages),
        {
          id: `agent-confirmed-${Date.now()}`,
          role: 'assistant',
          content: copy.confirmedNote,
          ...(appliedLabels.length > 0 ? { appliedActions: appliedLabels } : {}),
        },
      ],
      pendingActions: null,
    }));
  }, [copy.confirmedNote, messages, onExecuteActions, pendingActions, threadCacheKey]);

  const handleCancelPending = useCallback(() => {
    setThreadState((prev) => ({
      cacheKey: threadCacheKey,
      messages: [
        ...(prev.cacheKey === threadCacheKey ? prev.messages : messages),
        {
          id: `agent-cancelled-${Date.now()}`,
          role: 'assistant',
          content: copy.cancelledNote,
          isSystemNote: true,
        },
      ],
      pendingActions: null,
    }));
  }, [copy.cancelledNote, messages, threadCacheKey]);

  const handleClearConversation = useCallback(() => {
    abortActiveRequest();
    setIsSending(false);
    clearAgentThreadCache(threadCacheKey);
    setThreadState({
      cacheKey: threadCacheKey,
      messages: [],
      pendingActions: null,
    });
  }, [abortActiveRequest, threadCacheKey]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void sendMessage(draft);
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      // IME-safe enter submission (including Safari WebKit keyCode 229 & compositionend burst)
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      if (
        lastCompositionEndAtRef.current !== null &&
        Math.abs(event.timeStamp - lastCompositionEndAtRef.current) < 50
      ) {
        return;
      }
      void sendMessage(draft);
    }
  };

  const hasDestructivePending = Boolean(
    pendingActions?.some((action) => action.kind === 'delete_task'),
  );

  return (
    <section
      className={cn('cedar-agent-panel cedar-ambient-card', className)}
      aria-labelledby={headingId}
      data-testid="agent-assistant-panel"
    >
      <div className="cedar-agent-panel__surface">
        <header className="cedar-agent-panel__header">
          <div className="cedar-agent-panel__title-wrap">
            <span className="cedar-agent-panel__badge-icon" aria-hidden="true">
              <Sparkles size={15} strokeWidth={1.6} />
            </span>
            <div>
              <h2 id={headingId} className="cedar-agent-panel__title">
                {copy.heading}
              </h2>
              <p className="cedar-agent-panel__subtitle">{copy.subtitle}</p>
            </div>
          </div>

          <div className="cedar-agent-panel__header-actions">
            {messages.length > 0 ? (
              <button
                type="button"
                className="cedar-agent-panel__icon-btn cedar-pressable"
                aria-label={copy.clearLabel}
                title={copy.clearLabel}
                onClick={handleClearConversation}
              >
                <RotateCcw size={15} strokeWidth={1.6} aria-hidden="true" />
              </button>
            ) : null}
            {onClose ? (
              <button
                type="button"
                className="cedar-agent-panel__icon-btn cedar-pressable"
                aria-label={copy.closeLabel}
                title={copy.closeLabel}
                onClick={handleClose}
              >
                <X size={16} strokeWidth={1.6} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </header>

        <div className="cedar-agent-panel__mode-bar">
          <div className="cedar-agent-panel__mode-copy">
            <span className="cedar-agent-panel__mode-label">{copy.autoModeLabel}</span>
            <span className="cedar-agent-panel__mode-hint">{copy.autoModeHint}</span>
          </div>
          <Toggle
            checked={autoMode}
            onCheckedChange={handleToggleAutoMode}
            aria-label={copy.autoModeLabel}
          />
        </div>

        <div
          ref={threadRef}
          role="log"
          className="cedar-agent-panel__thread cedar-scroll-contain"
          aria-live="polite"
          aria-relevant="additions"
        >
          {messages.length === 0 ? (
            <div className="cedar-agent-panel__empty cedar-flow-in">
              <p className="cedar-agent-panel__empty-title">{copy.emptyHeading}</p>
              <div className="cedar-agent-panel__suggestions">
                {copy.suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    className="cedar-agent-panel__suggestion cedar-pressable"
                    onClick={() => void sendMessage(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={cn(
                  'cedar-agent-msg cedar-flow-in',
                  msg.role === 'user' ? 'cedar-agent-msg--user' : 'cedar-agent-msg--assistant',
                  msg.isError && 'cedar-agent-msg--error',
                )}
              >
                <p className="cedar-agent-msg__text">{msg.content}</p>
                {msg.appliedActions && msg.appliedActions.length > 0 ? (
                  <ul className="cedar-agent-msg__actions">
                    {msg.appliedActions.map((label, idx) => (
                      <li key={`${msg.id}-action-${idx}`} className="cedar-agent-msg__action-pill">
                        <CheckCircle2 size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>{label}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))
          )}

          {isSending ? (
            <div className="cedar-agent-msg cedar-agent-msg--assistant cedar-flow-in">
              <span className="cedar-agent-msg__thinking">
                <Loader2 size={13} strokeWidth={1.75} className="cedar-spin" aria-hidden="true" />
                <span>{copy.thinking}</span>
              </span>
            </div>
          ) : null}
        </div>

        {pendingActions && pendingActions.length > 0 ? (
          <section
            className={cn(
              'cedar-agent-confirm-bar cedar-flow-in',
              hasDestructivePending && 'cedar-agent-confirm-bar--danger',
            )}
            aria-label={copy.confirmHeading}
            data-testid="agent-confirm-bar"
          >
            <div className="cedar-agent-confirm-bar__head">
              {hasDestructivePending ? (
                <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Check size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>{copy.confirmHeading}</span>
            </div>
            <ul className="cedar-agent-confirm-bar__list">
              {pendingActions.map((action, index) => (
                <li key={`${action.kind}-${index}`}>{summarizeActionLabel(action, locale)}</li>
              ))}
            </ul>
            <div className="cedar-agent-confirm-bar__buttons">
              <Button
                type="button"
                variant={hasDestructivePending ? 'danger' : 'primary'}
                size="sm"
                onClick={handleConfirmPending}
              >
                {copy.confirmBtn}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={handleCancelPending}>
                {copy.cancelBtn}
              </Button>
            </div>
          </section>
        ) : null}

        <form className="cedar-agent-panel__composer" onSubmit={handleSubmit}>
          <label htmlFor={inputId} className="sr-only">
            {copy.placeholder}
          </label>
          <textarea
            ref={textareaRef}
            id={inputId}
            rows={2}
            enterKeyHint="send"
            className="cedar-agent-panel__textarea"
            placeholder={copy.placeholder}
            value={draft}
            disabled={isSending}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onCompositionEnd={(event) => {
              lastCompositionEndAtRef.current = event.timeStamp;
            }}
            onKeyDown={handleTextareaKeyDown}
          />
          <div className="cedar-agent-panel__composer-bar">
            {hasSpeechSupport ? (
              <button
                type="button"
                className={cn(
                  'cedar-agent-panel__dictate cedar-pressable',
                  isDictating && 'cedar-agent-panel__dictate--active',
                )}
                aria-label={isDictating ? copy.stopDictateLabel : copy.dictateLabel}
                aria-pressed={isDictating}
                onClick={handleToggleDictation}
              >
                {isDictating ? (
                  <MicOff size={14} strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <Mic size={14} strokeWidth={1.75} aria-hidden="true" />
                )}
                <span>{isDictating ? copy.stopDictateLabel : copy.dictateLabel}</span>
              </button>
            ) : (
              <span />
            )}

            <button
              type="submit"
              className="cedar-agent-panel__send cedar-pressable"
              aria-label={copy.sendLabel}
              disabled={isSending || draft.trim().length === 0}
            >
              {isSending ? (
                <Loader2 size={15} strokeWidth={1.75} className="cedar-spin" aria-hidden="true" />
              ) : (
                <ArrowUp size={15} strokeWidth={2} aria-hidden="true" />
              )}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
