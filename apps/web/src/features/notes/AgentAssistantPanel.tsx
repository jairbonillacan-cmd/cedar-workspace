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
import {
  type AgentChatHistoryItem,
  isAiAbortError,
  isAiQuotaError,
  isAiRemoteError,
  runAgentTurnForWorkspace,
} from './aiLocalExtractor';
import { readAgentAutoMode, writeAgentAutoMode } from './aiNoteScheduler';
import type { WorkspaceTaskItem } from './useWorkspaceTasks';

export interface AgentAssistantMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly appliedActions?: readonly string[];
  readonly isError?: boolean;
}

export interface AgentAssistantPanelProps {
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
  const [autoMode, setAutoMode] = useState<boolean>(() => readAgentAutoMode());
  const [messages, setMessages] = useState<readonly AgentAssistantMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [pendingActions, setPendingActions] = useState<readonly AgentAction[] | null>(null);
  const [isDictating, setIsDictating] = useState(false);

  const threadRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mountedRef = useRef(true);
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

      const userMsg: AgentAssistantMessage = {
        id: `agent-u-${Date.now()}`,
        role: 'user',
        content: clean,
      };
      const historyPayload: AgentChatHistoryItem[] = messages
        .filter((msg) => !msg.isError)
        .slice(-8)
        .map((msg) => ({ role: msg.role, content: msg.content }));

      setMessages((prev) => [...prev, userMsg]);
      setDraft('');
      setPendingActions(null);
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

        if (!mountedRef.current || controller.signal.aborted) {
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
        } else if (shouldConfirm) {
          setPendingActions(result.output.actions);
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

        setMessages((prev) => [
          ...prev,
          {
            id: `agent-a-${Date.now()}`,
            role: 'assistant',
            content: result.output.reply,
            ...(appliedLabels.length > 0 ? { appliedActions: appliedLabels } : {}),
          },
        ]);
      } catch (error) {
        if (!mountedRef.current || controller.signal.aborted || isAiAbortError(error)) {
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

        setMessages((prev) => [
          ...prev,
          {
            id: `agent-err-${Date.now()}`,
            role: 'assistant',
            content: errorText,
            isError: true,
          },
        ]);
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
      isAuthenticated,
      isOnline,
      isSending,
      locale,
      messages,
      onExecuteActions,
      onRecordActivity,
      tasks,
    ],
  );

  const handleConfirmPending = useCallback(() => {
    if (!pendingActions || pendingActions.length === 0) {
      return;
    }
    const appliedLabels = onExecuteActions(pendingActions);
    setPendingActions(null);
    setMessages((prev) => [
      ...prev,
      {
        id: `agent-confirmed-${Date.now()}`,
        role: 'assistant',
        content: copy.confirmedNote,
        ...(appliedLabels.length > 0 ? { appliedActions: appliedLabels } : {}),
      },
    ]);
  }, [copy.confirmedNote, onExecuteActions, pendingActions]);

  const handleCancelPending = useCallback(() => {
    setPendingActions(null);
    setMessages((prev) => [
      ...prev,
      {
        id: `agent-cancelled-${Date.now()}`,
        role: 'assistant',
        content: copy.cancelledNote,
      },
    ]);
  }, [copy.cancelledNote]);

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
                onClick={() => {
                  abortActiveRequest();
                  setIsSending(false);
                  setMessages([]);
                  setPendingActions(null);
                }}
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
