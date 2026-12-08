import {
  type AgentAction,
  type AgentTurnOutput,
  AgentTurnOutputSchema,
  type Note,
} from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import { AiQuotaError, AiRemoteError } from './aiErrors';
import {
  extractErrorMeta,
  fetchAiWithTimeout,
  findLocalMatchingTask,
  formatRemoteAiErrorMessage,
  isRecord,
  resolveApiErrorCode,
  resolveLocalTimezone,
  runLocalNoteFeedback,
  serializeTaskDueAtIso,
} from './aiExtractionEngine';
import type { WorkspaceTaskItem } from './useWorkspaceTasks';

export interface AgentChatHistoryItem {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

export interface RunAgentTurnInput {
  readonly message: string;
  readonly history?: readonly AgentChatHistoryItem[];
  readonly activeNote?: Pick<Note, 'id' | 'title' | 'body'> | null;
  readonly existingTasks?: readonly WorkspaceTaskItem[];
  readonly apiBaseUrl?: string | null;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly locale?: SupportedLocale;
  readonly timezone?: string;
  readonly signal?: AbortSignal;
  readonly onUnauthorized?: () => void;
  readonly fetchImpl?: typeof fetch;
  readonly now?: Date;
}

export interface RunAgentTurnResult {
  readonly output: AgentTurnOutput;
  readonly source: 'remote' | 'local';
  readonly modelId: string;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly creditsCharged: number;
  readonly creditsRemaining: number | null;
}

function runLocalAgentTurn(
  message: string,
  existingTasks: readonly WorkspaceTaskItem[],
  locale: SupportedLocale,
  now?: Date,
): AgentTurnOutput {
  const clean = message.trim();
  const lower = clean.toLowerCase();
  const matched = findLocalMatchingTask(clean, existingTasks);
  const actions: AgentAction[] = [];

  const wantsDelete = /\b(borra|elimina definitivamente|delete|remove permanently)\b/iu.test(lower);
  const wantsArchive = /\b(archiva|archive)\b/iu.test(lower);
  const wantsComplete = /\b(completa|marca como hecha|terminada|mark done|complete)\b/iu.test(
    lower,
  );
  const wantsSummary =
    /\b(resume|resumen|pendientes|qué tengo|que tengo|prioriza|summarize|what do i have)\b/iu.test(
      lower,
    );
  const wantsCreate =
    /\b(crea|agrega|añade|apunta|recuérdame|recuerdame|add|create|remind)\b/iu.test(lower);

  if (wantsDelete && matched) {
    actions.push({ kind: 'delete_task', taskId: matched.id, taskTitle: matched.title });
    return AgentTurnOutputSchema.parse({
      reply:
        locale === 'en'
          ? `Confirm if you want to permanently delete "${matched.title}".`
          : `Confirma si deseas eliminar definitivamente «${matched.title}».`,
      actions,
      requiresConfirmation: true,
    });
  }

  if (wantsArchive && matched) {
    actions.push({ kind: 'archive_task', taskId: matched.id, taskTitle: matched.title });
    return AgentTurnOutputSchema.parse({
      reply: locale === 'en' ? `Archived "${matched.title}".` : `Se archivó «${matched.title}».`,
      actions,
      requiresConfirmation: false,
    });
  }

  if (wantsComplete && matched) {
    actions.push({
      kind: 'complete_task',
      taskId: matched.id,
      taskTitle: matched.title,
      completed: true,
    });
    return AgentTurnOutputSchema.parse({
      reply:
        locale === 'en'
          ? `Marked "${matched.title}" as done.`
          : `Se marcó «${matched.title}» como hecha.`,
      actions,
      requiresConfirmation: false,
    });
  }

  if (wantsSummary && !wantsCreate) {
    const open = existingTasks.filter((task) => task.status !== 'done');
    const high = open.filter((task) => task.priority === 'high');
    return AgentTurnOutputSchema.parse({
      reply:
        open.length === 0
          ? locale === 'en'
            ? 'You have no open tasks right now.'
            : 'No tienes tareas pendientes en este momento.'
          : locale === 'en'
            ? `You have ${open.length} open tasks${high.length > 0 ? ` (${high.length} high priority)` : ''}: ${open
                .slice(0, 3)
                .map((task) => task.title)
                .join(', ')}.`
            : `Tienes ${open.length} tareas abiertas${high.length > 0 ? ` (${high.length} de prioridad alta)` : ''}: ${open
                .slice(0, 3)
                .map((task) => task.title)
                .join(', ')}.`,
      actions: [],
      requiresConfirmation: false,
    });
  }

  const feedback = runLocalNoteFeedback(clean, existingTasks, locale, now);
  for (const task of feedback.tasksToCreate) {
    actions.push({ kind: 'create_task', task });
  }
  for (const patch of feedback.tasksToUpdate) {
    const target = existingTasks.find((item) => item.id === patch.taskId);
    actions.push({
      kind: 'update_task',
      taskId: patch.taskId,
      taskTitle: target?.title,
      title: patch.title,
      description: patch.description,
      priority: patch.priority,
      status: patch.status,
      dueAt: patch.dueAt,
      tag: patch.tag,
      subtasksToAdd: patch.subtasksToAdd,
    });
  }
  for (const event of feedback.eventsToCreate) {
    actions.push({ kind: 'create_event', event });
  }
  for (const item of feedback.inMindToCreate) {
    actions.push({ kind: 'create_in_mind', item });
  }

  return AgentTurnOutputSchema.parse({
    reply: feedback.reply,
    actions,
    requiresConfirmation: false,
  });
}

export async function runAgentTurnForWorkspace(
  input: RunAgentTurnInput,
): Promise<RunAgentTurnResult> {
  const locale = input.locale ?? 'es';
  const existingTasks = input.existingTasks ?? [];
  const fetchFn = input.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  const trimmedBaseUrl = input.apiBaseUrl?.trim().replace(/\/+$/, '') ?? '';

  if (input.isAuthenticated && input.isOnline) {
    if (!fetchFn) {
      throw new AiRemoteError(
        'INTERNAL_ERROR',
        0,
        formatRemoteAiErrorMessage('INTERNAL_ERROR', 0, undefined, locale),
      );
    }

    const clientTasks = existingTasks.slice(0, 60).map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority ?? 'medium',
      dueAt: serializeTaskDueAtIso(task),
      sourceQuote: task.sourceQuote ?? null,
    }));

    const response = await fetchAiWithTimeout(
      fetchFn,
      `${trimmedBaseUrl}/v1/ai/agent`,
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          message: input.message.trim(),
          ...(input.history && input.history.length > 0
            ? { history: input.history.slice(-8) }
            : {}),
          ...(input.activeNote?.id ? { noteId: input.activeNote.id } : {}),
          timezone: input.timezone ?? resolveLocalTimezone(),
          locale,
          ...(clientTasks.length > 0 ? { clientTasks } : {}),
        }),
      },
      {
        signal: input.signal,
        locale,
        onUnauthorized: input.onUnauthorized,
      },
    );

    const payload: unknown = await response.json().catch(() => null);
    if (response.status === 402) {
      const meta = extractErrorMeta(payload);
      throw new AiQuotaError(
        formatRemoteAiErrorMessage('INSUFFICIENT_CREDITS', 402, meta.message, locale),
      );
    }
    if (!response.ok) {
      const meta = extractErrorMeta(payload);
      const code = resolveApiErrorCode(meta.code, response.status);
      throw new AiRemoteError(
        code,
        response.status,
        formatRemoteAiErrorMessage(code, response.status, meta.message, locale),
      );
    }

    if (!isRecord(payload)) {
      throw new AiRemoteError(
        'INTERNAL_ERROR',
        response.status,
        locale === 'en'
          ? 'The AI server returned an invalid response. Please try again.'
          : 'El servidor de IA devolvió una respuesta inválida. Intenta de nuevo.',
      );
    }

    const parsed = AgentTurnOutputSchema.safeParse(payload.output);
    if (!parsed.success) {
      throw new AiRemoteError(
        'INTERNAL_ERROR',
        response.status,
        locale === 'en'
          ? 'The AI response could not be validated. Please try again.'
          : 'No se pudo validar la respuesta de IA. Intenta de nuevo.',
      );
    }

    return {
      output: parsed.data,
      source: 'remote',
      modelId: typeof payload.modelId === 'string' ? payload.modelId : 'remote-ai',
      inputTokens: typeof payload.inputTokens === 'number' ? payload.inputTokens : null,
      outputTokens: typeof payload.outputTokens === 'number' ? payload.outputTokens : null,
      creditsCharged: typeof payload.creditsCharged === 'number' ? payload.creditsCharged : 1,
      creditsRemaining:
        typeof payload.creditsRemaining === 'number' ? payload.creditsRemaining : null,
    };
  }

  return {
    output: runLocalAgentTurn(input.message, existingTasks, locale, input.now),
    source: 'local',
    modelId: 'local-heuristic',
    inputTokens: null,
    outputTokens: null,
    creditsCharged: 0,
    creditsRemaining: null,
  };
}
