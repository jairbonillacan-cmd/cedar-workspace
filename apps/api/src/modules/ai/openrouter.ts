import {
  type AgentAction,
  type AgentTurnOutput,
  AgentTurnOutputSchema,
  type AiExtractionOutput,
  AiExtractionOutputSchema,
  type AttachmentKind,
  type FreeBusySlot,
  type Locale,
  type NoteFeedbackOutput,
  NoteFeedbackOutputSchema,
  type NoteFeedbackTaskUpdate,
  type ProposedEvent,
  type ProposedInMind,
  type ProposedTag,
  type ProposedTask,
  ProposedTaskSchema,
  TagSlugSchema,
  type TaskPriority,
  normalizeTagSlug,
} from '@cedar/domain';
import { z } from 'zod';

export const OPENROUTER_CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const DEFAULT_PRIMARY_MODEL = 'deepseek/deepseek-v4.1-flash';
export const DEFAULT_FALLBACK_MODEL = 'anthropic/claude-haiku-5.5';
export const LOCAL_HEURISTIC_MODEL_ID = 'local/heuristic-dev';

/**
 * Normalizes an OpenRouter or Cloudflare AI Gateway endpoint URL:
 * trims whitespace, strips trailing slashes, and appends `/chat/completions`
 * when not already present.
 */
export function normalizeOpenRouterEndpointUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/u, '');
  if (trimmed.length === 0) {
    return OPENROUTER_CHAT_COMPLETIONS_URL;
  }
  return trimmed.endsWith('/chat/completions') ? trimmed : `${trimmed}/chat/completions`;
}

const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_ERROR_BODY_CHARS = 512;
const MAX_REPAIR_ASSISTANT_SNIPPET_CHARS = 8_000;

export const QuickActionTypeSchema = z.enum([
  'make_task',
  'extract_subtasks',
  'summarize',
  'clarify',
]);
export type QuickActionType = z.infer<typeof QuickActionTypeSchema>;

export const QuickActionOutputSchema = z
  .object({
    action: QuickActionTypeSchema,
    summary: z.string().trim().max(2_000).nullable(),
    clarifiedText: z.string().trim().max(20_000).nullable(),
    task: ProposedTaskSchema.nullable(),
    subtasks: z.array(z.string().trim().min(1).max(200)).max(20),
  })
  .superRefine((data, ctx) => {
    if (data.action === 'make_task' && data.task === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['task'],
        message: "task is required when action is 'make_task'",
      });
    }
    if (data.action === 'extract_subtasks' && data.subtasks.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['subtasks'],
        message: "subtasks must contain at least 1 item when action is 'extract_subtasks'",
      });
    }
    if (
      data.action === 'summarize' &&
      (data.summary === null || data.summary.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['summary'],
        message: "summary is required when action is 'summarize'",
      });
    }
    if (
      data.action === 'clarify' &&
      (data.clarifiedText === null || data.clarifiedText.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['clarifiedText'],
        message: "clarifiedText is required when action is 'clarify'",
      });
    }
  });
export type QuickActionOutput = z.infer<typeof QuickActionOutputSchema>;

export interface ExistingTaskContext {
  id: string;
  title: string;
  status: string;
  priority: TaskPriority;
  dueAt: string | null;
  sourceQuote: string | null;
}

export interface ExistingEventContext {
  id: string;
  title: string;
  startAt: string;
  endAt: string;
  sourceQuote: string | null;
}

export interface ExistingInMindContext {
  id: string;
  title: string;
  status: string;
  sourceQuote: string | null;
}

export interface AttachmentPromptContext {
  id: string;
  kind: AttachmentKind;
  fileName: string;
  mimeType: string;
  pageCount: number | null;
  extractedText: string | null;
  imageDataUrl?: string;
}

export interface ExtractionRequestContext {
  noteId: string;
  title: string | null;
  body: string;
  transcript: string | null;
  existingTagSlugs: readonly string[];
  frequentUserTagSlugs?: readonly string[];
  existingTasks: readonly ExistingTaskContext[];
  existingEvents?: readonly ExistingEventContext[];
  existingInMindItems?: readonly ExistingInMindContext[];
  attachments: readonly AttachmentPromptContext[];
  freeBusySlots?: readonly FreeBusySlot[];
  currentDateTimeIso: string;
  timezone: string;
  locale: Locale;
  signal?: AbortSignal;
}

export interface ExtractionProviderResult {
  output: AiExtractionOutput;
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostUsd: number | null;
  repaired: boolean;
}

export interface QuickActionRequestContext {
  action: QuickActionType;
  text: string;
  locale: Locale;
  currentDateTimeIso: string;
  timezone: string;
  signal?: AbortSignal;
}

export interface QuickActionProviderResult {
  output: QuickActionOutput;
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostUsd: number | null;
  repaired: boolean;
}

export interface NoteFeedbackRequestContext {
  noteId: string;
  title: string | null;
  body: string;
  instruction: string;
  existingTasks: readonly ExistingTaskContext[];
  existingEvents: readonly ExistingEventContext[];
  existingInMindItems: readonly ExistingInMindContext[];
  currentDateTimeIso: string;
  timezone: string;
  locale: Locale;
  signal?: AbortSignal;
}

export interface NoteFeedbackProviderResult {
  output: NoteFeedbackOutput;
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostUsd: number | null;
  repaired: boolean;
}

export interface AgentHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentTurnRequestContext {
  message: string;
  history: readonly AgentHistoryMessage[];
  activeNote: {
    id: string;
    title: string | null;
    body: string;
  } | null;
  tasks: readonly ExistingTaskContext[];
  events: readonly ExistingEventContext[];
  inMindItems: readonly ExistingInMindContext[];
  currentDateTimeIso: string;
  timezone: string;
  locale: Locale;
  signal?: AbortSignal;
}

export interface AgentTurnProviderResult {
  output: AgentTurnOutput;
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostUsd: number | null;
  repaired: boolean;
}

export interface ExtractionProvider {
  extract(context: ExtractionRequestContext): Promise<ExtractionProviderResult>;
  runQuickAction(context: QuickActionRequestContext): Promise<QuickActionProviderResult>;
  runNoteFeedback?(context: NoteFeedbackRequestContext): Promise<NoteFeedbackProviderResult>;
  runAgentTurn?(context: AgentTurnRequestContext): Promise<AgentTurnProviderResult>;
}

export interface OpenRouterProviderOptions {
  apiKey: string;
  primaryModel?: string;
  fallbackModel?: string;
  endpointUrl?: string;
  referer?: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

export type OpenRouterErrorCode =
  | 'UPSTREAM_HTTP_ERROR'
  | 'UPSTREAM_NETWORK_ERROR'
  | 'UPSTREAM_EMPTY_RESPONSE'
  | 'SCHEMA_VALIDATION_ERROR';

export class OpenRouterProviderError extends Error {
  readonly code: OpenRouterErrorCode;
  readonly upstreamStatus?: number;

  constructor(code: OpenRouterErrorCode, message: string, upstreamStatus?: number) {
    super(message);
    this.name = 'OpenRouterProviderError';
    this.code = code;
    this.upstreamStatus = upstreamStatus;
  }
}

export class OpenRouterValidationError extends OpenRouterProviderError {
  readonly validationSummary: string;

  constructor(message: string, validationSummary: string) {
    super('SCHEMA_VALIDATION_ERROR', message);
    this.name = 'OpenRouterValidationError';
    this.validationSummary = validationSummary;
  }
}

export const EXTRACTION_SYSTEM_PROMPT = [
  'You are Cedar, a structured note extraction and reconciliation assistant.',
  'Extract actionable items from the provided user note, transcript, and attachments, and reconcile them against existing entities linked to the note.',
  'Always preserve the user language (es or en) and respond with a SINGLE valid JSON object only (no markdown fences, no commentary).',
  '',
  'Output JSON contract:',
  '{',
  '  "suggestedTitle": string (1..240 chars) | null,',
  '  "summary": string (max 2000 chars) | null,',
  '  "extractedTextFromMedia": string | null,',
  '  "detectedLanguage": "es" | "en" | "mixed",',
  '  "tags": [{ "type": "tag", "name": string (1..32), "slug": "lowercase-kebab", "sourceQuote": string (1..500), "confidence": number (0..1), "reconciliationAction": "create" | "update" | "noop", "targetEntityId"?: string }],',
  '  "tasks": [{ "type": "task", "title": string (1..200), "description"?: string | null, "priority": "low" | "medium" | "high", "dueAt"?: ISO-8601-with-offset | null, "estimatedMinutes"?: int (1..1440) | null, "subtasks"?: string[], "sourceQuote": string (1..500), "confidence": number (0..1), "reconciliationAction": "create" | "update" | "noop", "targetEntityId"?: string }],',
  '  "events": [{ "type": "event", "title": string (1..200), "description"?: string | null, "startAt": ISO-8601-with-offset, "endAt": ISO-8601-with-offset (strictly after startAt), "allDay"?: boolean, "location"?: string | null, "conflictDetected": boolean, "suggestedAlternativeSlot"?: { "startAt": ISO, "endAt": ISO, "source"?: "internal" | "external" } | null, "sourceQuote": string (1..500), "confidence": number (0..1), "reconciliationAction": "create" | "update" | "noop", "targetEntityId"?: string }],',
  '  "inMindItems": [{ "type": "in_mind", "title": string (1..200), "context"?: string | null, "suggestedNudgeDays": int (1..30), "sourceQuote": string (1..500), "confidence": number (0..1), "reconciliationAction": "create" | "update" | "noop", "targetEntityId"?: string }]',
  '}',
  '',
  'Title quality & writing rules (especially for Spanish):',
  '- NEVER copy the raw sentence verbatim as "title" — put the verbatim sentence in "sourceQuote" and synthesize a clean, scannable "title" (typically 3-8 words).',
  '- For "tasks", start "title" with a clear actionable infinitive verb in the note language (e.g. in Spanish: "Enviar presupuesto al cliente", "Pagar recibo de luz", "Revisar contrato Q3"). Strip filler lead-ins ("Tengo que", "Hay que", "Necesito", "Recordar", "Acordarme de", "Pendiente:"), dates/times, priority words ("urgente", "alta"), and #hashtags from "title", moving those details into "dueAt", "priority", "tags", or "description".',
  '- For "events", write a concise calendar title (e.g. "Reunión de diseño con Ana", "Cita con dentista"), moving date/time to "startAt"/"endAt" and place to "location".',
  '- For "inMindItems", write a clean idea title without prefixes like "En mente:", "Idea:", "Tal vez:", or "Pensar en:" (e.g. "Explorar nueva tipografía para el catálogo").',
  '',
  'Strict classification (never duplicate the same sentence across tasks, events, and inMindItems):',
  '- "tasks": Concrete deliverables, errands, or actions to complete (with or without a deadline in "dueAt"), including deadline-bound work like "Entregar reporte hoy a las 15:00" or "Enviar factura el viernes".',
  '- "events": Time-anchored meetings, appointments, calls, dinners, classes, or scheduled blocks with a specific date and clock time (e.g. "Reunión mañana a las 10am", "Dentista el jueves 16:00", "Llamada con ventas a las 11:30"). If duration is not stated, infer a sensible "endAt" strictly after "startAt" (60 min default; 30 min for short calls/standups). Use "allDay": true only for explicit all-day calendar milestones.',
  '- "inMindItems": Open-ended ideas, possibilities, research topics, or someday reflections WITHOUT a firm date or scheduled time (e.g. "Tal vez rediseñar el onboarding", "Considerar cambiar de proveedor"). Do NOT classify concrete deliverables as inMindItems and do NOT classify vague undated ideas as tasks.',
  '',
  'Subtasks extraction:',
  '- Whenever a sentence, clause, or bullet lists multiple steps, deliverables, or sequential actions (e.g. "Preparar lanzamiento: correr pruebas, actualizar DNS y probar login", or indented child bullets), emit ONE clean parent task and put each concise actionable step into its "subtasks" array (starting each step with an actionable verb) instead of creating fragmented duplicate tasks.',
  '',
  'Strict grounding & reconciliation rules:',
  '1. Every extracted item MUST include a verbatim non-empty "sourceQuote" from the note, transcript, or attachment text.',
  '2. Avoid duplicates against existingTasks, existingEvents, existingInMindItems, and existingTagSlugs. Use "noop" when an existing item is unchanged, "update" with the exact existing "targetEntityId" when details changed, and "create" only for new items.',
  '3. Omit "targetEntityId" (do not set it to null) when "reconciliationAction" is "create".',
  '4. Use currentDateTimeIso, dayOfWeek, timezone, and freeBusySlots to resolve relative dates accurately (outputting ISO-8601 timestamps with the resolved timezone offset or Z) and set conflictDetected=true whenever an event overlaps a busy slot.',
  '5. Never fabricate facts not grounded in the input. Return empty arrays when nothing qualifies.',
].join('\n');

export const QUICK_ACTION_SYSTEM_PROMPT = [
  'You are Cedar, a surgical text assistant operating on a user-selected snippet from a note.',
  'Always preserve the snippet language (es or en) and respond with a SINGLE valid JSON object only (no markdown fences, no commentary).',
  '',
  'Output JSON contract:',
  '{',
  '  "action": "make_task" | "extract_subtasks" | "summarize" | "clarify",',
  '  "summary": string (max 2000 chars) | null,',
  '  "clarifiedText": string (max 20000 chars) | null,',
  '  "task": { "type": "task", "title": string (1..200), "description"?: string | null, "priority": "low" | "medium" | "high", "dueAt"?: ISO-8601-with-offset | null, "estimatedMinutes"?: int | null, "subtasks"?: string[], "sourceQuote": string (1..500), "confidence": number (0..1), "reconciliationAction": "create" } | null,',
  '  "subtasks": string[] (max 20 items, each 1..200 chars)',
  '}',
  '',
  'Action rules:',
  '- make_task: populate "task" with a clean, concise title starting with an actionable verb (not a raw copy of the whole sentence), keep the verbatim snippet in "sourceQuote", extract dueAt/priority/subtasks when present, set summary to a short label, clarifiedText to null, and subtasks to task.subtasks or [].',
  '- extract_subtasks: populate "subtasks" with 1..20 concise actionable steps (starting with actionable verbs), set task to null and clarifiedText to null.',
  '- summarize: populate "summary" with a concise faithful summary in the snippet language, set task to null, clarifiedText to null, subtasks to [].',
  '- clarify: rewrite the snippet in "clarifiedText" so it is clearer and better structured without losing meaning, set task to null, subtasks to [].',
].join('\n');

export const NOTE_FEEDBACK_SYSTEM_PROMPT = [
  'You are Cedar, an inline note organizer responding to a short adjustment request from the user while they write a note.',
  'Always reply in the user language (es or en) with a SINGLE valid JSON object only (no markdown fences, no commentary).',
  '',
  'Output JSON contract:',
  '{',
  '  "reply": string (1..600 chars, concise calm confirmation of what you adjusted),',
  '  "tasksToCreate": [{ "type": "task", "title": string, "description"?: string | null, "priority": "low" | "medium" | "high", "dueAt"?: ISO-8601 | null, "subtasks"?: string[], "sourceQuote": string, "confidence": number (0..1), "reconciliationAction": "create" }],',
  '  "tasksToUpdate": [{ "taskId": string (MUST match an existing task id), "title"?: string, "description"?: string | null, "priority"?: "low" | "medium" | "high", "status"?: "pending" | "in_progress" | "done", "dueAt"?: ISO-8601 | null, "tag"?: string | null, "subtasksToAdd"?: string[], "sourceQuote"?: string | null }],',
  '  "taskIdsToArchive": string[] (existing task ids to archive when the user asks to drop/remove them),',
  '  "eventsToCreate": [{ "type": "event", "title": string, "description"?: string | null, "startAt": ISO-8601, "endAt": ISO-8601, "allDay"?: boolean, "location"?: string | null, "conflictDetected": false, "sourceQuote": string, "confidence": number (0..1), "reconciliationAction": "create" }],',
  '  "inMindToCreate": [{ "type": "in_mind", "title": string, "context"?: string | null, "suggestedNudgeDays": int (1..30), "sourceQuote": string, "confidence": number (0..1), "reconciliationAction": "create" }]',
  '}',
  '',
  'Rules:',
  '1. Only reference taskIds that actually exist in existingTasks.',
  '2. Keep titles clean, concise, and actionable (3-8 words, infinitive verb in Spanish).',
  '3. Never fabricate dates or facts. Resolve relative dates ("hoy", "mañana", "el viernes") against currentDateTimeIso and timezone.',
  '4. Keep "reply" brief, calm, and without exclamation marks.',
].join('\n');

export const AGENT_TURN_SYSTEM_PROMPT = [
  'You are Cedar, a calm, capable personal planning assistant with direct access to the user workspace (active note, tasks, calendar events, and in-mind ideas).',
  'Always respond in the user language (es or en) with a SINGLE valid JSON object only (no markdown fences, no commentary).',
  '',
  'Output JSON contract:',
  '{',
  '  "reply": string (1..2000 chars, helpful concise response in sentence case without exclamation marks),',
  '  "actions": [',
  '    { "kind": "create_task", "task": { "type": "task", "title": string, "description"?: string | null, "priority": "low" | "medium" | "high", "dueAt"?: ISO-8601 | null, "subtasks"?: string[], "sourceQuote": string, "confidence": number (0..1), "reconciliationAction": "create" } }',
  '    | { "kind": "update_task", "taskId": string, "taskTitle"?: string, "title"?: string, "description"?: string | null, "priority"?: "low" | "medium" | "high", "status"?: "pending" | "in_progress" | "done", "dueAt"?: ISO-8601 | null, "tag"?: string | null, "subtasksToAdd"?: string[] }',
  '    | { "kind": "complete_task", "taskId": string, "taskTitle"?: string, "completed": boolean }',
  '    | { "kind": "archive_task", "taskId": string, "taskTitle"?: string }',
  '    | { "kind": "delete_task", "taskId": string, "taskTitle": string }',
  '    | { "kind": "create_event", "event": { "type": "event", "title": string, "description"?: string | null, "startAt": ISO-8601, "endAt": ISO-8601, "allDay"?: boolean, "location"?: string | null, "conflictDetected": false, "sourceQuote": string, "confidence": number (0..1), "reconciliationAction": "create" } }',
  '    | { "kind": "create_in_mind", "item": { "type": "in_mind", "title": string, "context"?: string | null, "suggestedNudgeDays": int (1..30), "sourceQuote": string, "confidence": number (0..1), "reconciliationAction": "create" } }',
  '  ],',
  '  "requiresConfirmation": boolean',
  '}',
  '',
  'Rules:',
  '1. When answering questions, prioritizing, or summarizing without changing state, return actions: [] and requiresConfirmation: false.',
  '2. When the user asks to create, update, reschedule, complete, archive, or delete tasks/events/ideas, emit concrete actions referencing exact existing taskId values.',
  '3. Set requiresConfirmation: true whenever actions includes any "delete_task" or bulk changes affecting 4+ tasks.',
  '4. Always ground sourceQuote in the user message or active note text. Never invent fake taskIds.',
].join('\n');

type ChatMessageContent =
  | string
  | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;

interface OpenRouterChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: ChatMessageContent;
}

type OpenRouterReasoningConfig = { enabled: false } | { effort: 'low' };

const DENSE_INPUT_CHAR_THRESHOLD = 2_400;

interface OpenRouterRequestPayload {
  models: string[];
  provider: {
    zdr: true;
    allow_fallbacks: true;
  };
  reasoning: OpenRouterReasoningConfig;
  temperature: number;
  max_tokens: number;
  response_format: {
    type: 'json_object';
  };
  messages: OpenRouterChatMessage[];
}

interface OpenRouterRawUsage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  cost?: unknown;
}

interface OpenRouterRawResponse {
  model?: unknown;
  choices?: Array<{
    message?: {
      content?: unknown;
    };
  }>;
  usage?: OpenRouterRawUsage;
}

interface SingleCompletionResult {
  rawText: string;
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostUsd: number | null;
}

function getDayOfWeekInTimezone(iso: string, timeZone?: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return 'unknown';
  }
  const trimmedTz = timeZone?.trim();
  if (trimmedTz && trimmedTz.length > 0) {
    try {
      return new Intl.DateTimeFormat('en-US', {
        weekday: 'long',
        timeZone: trimmedTz,
      }).format(parsed);
    } catch {
      // Fallback to UTC when timezone is invalid or unsupported.
    }
  }
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    timeZone: 'UTC',
  }).format(parsed);
}

function stripDataUriImagesForRepair(content: ChatMessageContent): ChatMessageContent {
  if (typeof content === 'string') {
    return content;
  }
  const keptParts = content.filter(
    (part) => !(part.type === 'image_url' && part.image_url.url.startsWith('data:')),
  );
  if (keptParts.length === content.length) {
    return content;
  }
  if (keptParts.every((part): part is { type: 'text'; text: string } => part.type === 'text')) {
    return keptParts.map((part) => part.text).join('\n');
  }
  return keptParts;
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (
        part !== null &&
        typeof part === 'object' &&
        'text' in part &&
        typeof (part as { text?: unknown }).text === 'string'
      ) {
        parts.push((part as { text: string }).text);
      }
    }
    return parts.join('\n');
  }
  return '';
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  return trimmed;
}

function parseOptionalNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.trunc(value);
}

function parseOptionalNonNegativeNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

function sumNullableNumbers(a: number | null, b: number | null): number | null {
  if (a === null && b === null) {
    return null;
  }
  return (a ?? 0) + (b ?? 0);
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 12)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '<root>';
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

function buildModelsList(primaryModel: string, fallbackModel: string): string[] {
  const primary = primaryModel.trim() || DEFAULT_PRIMARY_MODEL;
  const fallback = fallbackModel.trim() || DEFAULT_FALLBACK_MODEL;
  return primary === fallback ? [primary] : [primary, fallback];
}

function buildExtractionUserMessage(context: ExtractionRequestContext): ChatMessageContent {
  const structuredContext = {
    currentDateTimeIso: context.currentDateTimeIso,
    dayOfWeek: getDayOfWeekInTimezone(context.currentDateTimeIso, context.timezone),
    timezone: context.timezone,
    locale: context.locale,
    note: {
      id: context.noteId,
      title: context.title,
      body: context.body,
      transcript: context.transcript,
      existingTagSlugs: context.existingTagSlugs,
    },
    frequentUserTagSlugs: (context.frequentUserTagSlugs ?? []).slice(0, 30),
    existingTasks: context.existingTasks,
    existingEvents: context.existingEvents ?? [],
    existingInMindItems: context.existingInMindItems ?? [],
    freeBusySlots: context.freeBusySlots ?? [],
    attachments: context.attachments.map((att) => ({
      id: att.id,
      kind: att.kind,
      fileName: att.fileName,
      mimeType: att.mimeType,
      pageCount: att.pageCount,
      extractedText: att.extractedText,
      hasVisionImage: Boolean(att.imageDataUrl),
    })),
  };

  const textPayload = JSON.stringify(structuredContext);
  const imageUrls = context.attachments
    .map((att) => att.imageDataUrl)
    .filter((url): url is string => typeof url === 'string' && url.length > 0);

  if (imageUrls.length === 0) {
    return textPayload;
  }

  return [
    { type: 'text', text: textPayload },
    ...imageUrls.map((url) => ({
      type: 'image_url' as const,
      image_url: { url },
    })),
  ];
}

function buildQuickActionUserMessage(context: QuickActionRequestContext): string {
  return JSON.stringify({
    action: context.action,
    text: context.text,
    locale: context.locale,
    currentDateTimeIso: context.currentDateTimeIso,
    dayOfWeek: getDayOfWeekInTimezone(context.currentDateTimeIso, context.timezone),
    timezone: context.timezone,
  });
}

function tryParseAndValidate<T>(
  rawText: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): { ok: true; data: T } | { ok: false; errorSummary: string } {
  const candidate = stripJsonCodeFence(rawText);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(candidate);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Malformed JSON';
    return { ok: false, errorSummary: `JSON syntax error: ${message}` };
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    return {
      ok: false,
      errorSummary: `Schema validation errors: ${formatZodIssues(validated.error)}`,
    };
  }

  return { ok: true, data: validated.data };
}

function resolveExtractionReasoning(context: ExtractionRequestContext): OpenRouterReasoningConfig {
  const totalChars =
    (context.body?.length ?? 0) +
    (context.transcript?.length ?? 0) +
    context.attachments.reduce((acc, att) => acc + (att.extractedText?.length ?? 0), 0);

  if (totalChars >= DENSE_INPUT_CHAR_THRESHOLD || context.attachments.length >= 2) {
    return { effort: 'low' };
  }
  return { enabled: false };
}

function createRequestAbortSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const timeoutController = new AbortController();
  const timer = setTimeout(() => {
    timeoutController.abort(new Error(`OpenRouter request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  if (!externalSignal) {
    return {
      signal: timeoutController.signal,
      cleanup: () => clearTimeout(timer),
    };
  }

  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    return {
      signal: AbortSignal.any([timeoutController.signal, externalSignal]),
      cleanup: () => clearTimeout(timer),
    };
  }

  const onExternalAbort = () => {
    timeoutController.abort(externalSignal.reason);
  };

  if (externalSignal.aborted) {
    timeoutController.abort(externalSignal.reason);
  } else {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  return {
    signal: timeoutController.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal.removeEventListener('abort', onExternalAbort);
    },
  };
}

export class OpenRouterExtractionProvider implements ExtractionProvider {
  private readonly apiKey: string;
  private readonly primaryModel: string;
  private readonly fallbackModel: string;
  private readonly endpointUrl: string;
  private readonly referer?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(options: OpenRouterProviderOptions) {
    const trimmedKey = options.apiKey.trim();
    if (trimmedKey.length === 0) {
      throw new OpenRouterProviderError('UPSTREAM_HTTP_ERROR', 'OpenRouter API key is required');
    }
    this.apiKey = trimmedKey;
    this.primaryModel = options.primaryModel?.trim() || DEFAULT_PRIMARY_MODEL;
    this.fallbackModel = options.fallbackModel?.trim() || DEFAULT_FALLBACK_MODEL;
    const configuredEndpoint = options.endpointUrl?.trim() ?? '';
    this.endpointUrl =
      configuredEndpoint.length > 0
        ? normalizeOpenRouterEndpointUrl(configuredEndpoint)
        : OPENROUTER_CHAT_COMPLETIONS_URL;
    this.referer = options.referer?.trim() || undefined;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const customFetch = options.fetch;
    this.fetchImpl = customFetch
      ? (input, init) => customFetch(input, init)
      : (input, init) => globalThis.fetch(input, init);
  }

  async extract(context: ExtractionRequestContext): Promise<ExtractionProviderResult> {
    const userMessage = buildExtractionUserMessage(context);
    return this.executeWithRepairRetry(
      EXTRACTION_SYSTEM_PROMPT,
      userMessage,
      AiExtractionOutputSchema,
      resolveExtractionReasoning(context),
      context.signal,
    );
  }

  async runQuickAction(context: QuickActionRequestContext): Promise<QuickActionProviderResult> {
    const userMessage = buildQuickActionUserMessage(context);
    return this.executeWithRepairRetry(
      QUICK_ACTION_SYSTEM_PROMPT,
      userMessage,
      QuickActionOutputSchema,
      { enabled: false },
      context.signal,
    );
  }

  async runNoteFeedback(context: NoteFeedbackRequestContext): Promise<NoteFeedbackProviderResult> {
    const userMessage = JSON.stringify(
      {
        noteId: context.noteId,
        title: context.title,
        body: context.body,
        instruction: context.instruction,
        existingTasks: context.existingTasks,
        existingEvents: context.existingEvents,
        existingInMindItems: context.existingInMindItems,
        currentDateTimeIso: context.currentDateTimeIso,
        dayOfWeek: getDayOfWeekInTimezone(context.currentDateTimeIso, context.timezone),
        timezone: context.timezone,
        locale: context.locale,
      },
      null,
      2,
    );
    return this.executeWithRepairRetry(
      NOTE_FEEDBACK_SYSTEM_PROMPT,
      userMessage,
      NoteFeedbackOutputSchema,
      { enabled: false },
      context.signal,
    );
  }

  async runAgentTurn(context: AgentTurnRequestContext): Promise<AgentTurnProviderResult> {
    const userMessage = JSON.stringify(
      {
        message: context.message,
        history: context.history.slice(-8),
        activeNote: context.activeNote,
        tasks: context.tasks.slice(0, 60),
        events: context.events.slice(0, 25),
        inMindItems: context.inMindItems.slice(0, 25),
        currentDateTimeIso: context.currentDateTimeIso,
        dayOfWeek: getDayOfWeekInTimezone(context.currentDateTimeIso, context.timezone),
        timezone: context.timezone,
        locale: context.locale,
      },
      null,
      2,
    );
    return this.executeWithRepairRetry(
      AGENT_TURN_SYSTEM_PROMPT,
      userMessage,
      AgentTurnOutputSchema,
      { enabled: false },
      context.signal,
    );
  }

  private async executeWithRepairRetry<T>(
    systemPrompt: string,
    userContent: ChatMessageContent,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    reasoning: OpenRouterReasoningConfig,
    signal?: AbortSignal,
  ): Promise<{
    output: T;
    modelId: string;
    inputTokens: number | null;
    outputTokens: number | null;
    estimatedCostUsd: number | null;
    repaired: boolean;
  }> {
    const deadlineMs = Date.now() + this.timeoutMs;
    const initialMessages: OpenRouterChatMessage[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ];

    const firstAttempt = await this.callOpenRouter(
      initialMessages,
      reasoning,
      signal,
      Math.max(1, deadlineMs - Date.now()),
    );
    const firstCheck = tryParseAndValidate(firstAttempt.rawText, schema);
    if (firstCheck.ok) {
      return {
        output: firstCheck.data,
        modelId: firstAttempt.modelId,
        inputTokens: firstAttempt.inputTokens,
        outputTokens: firstAttempt.outputTokens,
        estimatedCostUsd: firstAttempt.estimatedCostUsd,
        repaired: false,
      };
    }

    if (signal?.aborted) {
      throw new OpenRouterProviderError(
        'UPSTREAM_NETWORK_ERROR',
        'OpenRouter request aborted by caller',
      );
    }

    const remainingTimeoutMs = deadlineMs - Date.now();
    if (remainingTimeoutMs <= 0) {
      throw new OpenRouterProviderError(
        'UPSTREAM_NETWORK_ERROR',
        `OpenRouter request timed out after ${this.timeoutMs}ms before repair retry`,
      );
    }

    // 1 automatic JSON repair retry per ADR-005 (strip bulky base64 image data URIs to stay
    // well below the Workers 128 MB isolate memory limit and share the total deadline budget).
    const repairMessages: OpenRouterChatMessage[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: stripDataUriImagesForRepair(userContent) },
      {
        role: 'assistant',
        content: firstAttempt.rawText.slice(0, MAX_REPAIR_ASSISTANT_SNIPPET_CHARS),
      },
      {
        role: 'user',
        content: [
          'Your previous response did not match the required JSON schema.',
          `Validation failure: ${firstCheck.errorSummary}`,
          'Return ONLY a corrected, strictly valid JSON object matching the exact schema. Omit null targetEntityId fields.',
        ].join('\n'),
      },
    ];

    const repairAttempt = await this.callOpenRouter(
      repairMessages,
      { enabled: false },
      signal,
      remainingTimeoutMs,
    );
    const repairCheck = tryParseAndValidate(repairAttempt.rawText, schema);
    if (!repairCheck.ok) {
      throw new OpenRouterValidationError(
        'OpenRouter response failed schema validation after repair retry',
        repairCheck.errorSummary,
      );
    }

    return {
      output: repairCheck.data,
      modelId: repairAttempt.modelId,
      inputTokens: sumNullableNumbers(firstAttempt.inputTokens, repairAttempt.inputTokens),
      outputTokens: sumNullableNumbers(firstAttempt.outputTokens, repairAttempt.outputTokens),
      estimatedCostUsd: sumNullableNumbers(
        firstAttempt.estimatedCostUsd,
        repairAttempt.estimatedCostUsd,
      ),
      repaired: true,
    };
  }

  private async callOpenRouter(
    messages: OpenRouterChatMessage[],
    reasoning: OpenRouterReasoningConfig,
    externalSignal?: AbortSignal,
    timeoutMsOverride?: number,
  ): Promise<SingleCompletionResult> {
    if (externalSignal?.aborted) {
      throw new OpenRouterProviderError(
        'UPSTREAM_NETWORK_ERROR',
        'OpenRouter request aborted by caller',
      );
    }

    const effectiveTimeoutMs = timeoutMsOverride ?? this.timeoutMs;
    if (effectiveTimeoutMs <= 0) {
      throw new OpenRouterProviderError(
        'UPSTREAM_NETWORK_ERROR',
        `OpenRouter request timed out after ${this.timeoutMs}ms`,
      );
    }

    const payload: OpenRouterRequestPayload = {
      models: buildModelsList(this.primaryModel, this.fallbackModel),
      provider: {
        zdr: true,
        allow_fallbacks: true,
      },
      reasoning,
      temperature: 0.1,
      max_tokens: 4_096,
      response_format: {
        type: 'json_object',
      },
      messages,
    };

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
      'X-Title': 'Cedar',
    };
    if (this.referer) {
      headers['HTTP-Referer'] = this.referer;
    }

    const { signal, cleanup } = createRequestAbortSignal(effectiveTimeoutMs, externalSignal);

    let response: Response;
    try {
      response = await this.fetchImpl(this.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Network error';
      throw new OpenRouterProviderError(
        'UPSTREAM_NETWORK_ERROR',
        `OpenRouter request failed: ${reason}`,
      );
    } finally {
      cleanup();
    }

    if (!response.ok) {
      let snippet = '';
      try {
        snippet = (await response.text()).slice(0, MAX_ERROR_BODY_CHARS).trim();
      } catch {
        snippet = '';
      }
      throw new OpenRouterProviderError(
        'UPSTREAM_HTTP_ERROR',
        snippet.length > 0
          ? `OpenRouter upstream error (${response.status}): ${snippet}`
          : `OpenRouter upstream error (${response.status})`,
        response.status,
      );
    }

    let rawJson: OpenRouterRawResponse;
    try {
      rawJson = (await response.json()) as OpenRouterRawResponse;
    } catch {
      throw new OpenRouterProviderError(
        'UPSTREAM_EMPTY_RESPONSE',
        'OpenRouter returned a non-JSON HTTP envelope',
      );
    }

    const firstChoice = rawJson.choices?.[0];
    const rawText = extractMessageText(firstChoice?.message?.content).trim();
    if (rawText.length === 0) {
      throw new OpenRouterProviderError(
        'UPSTREAM_EMPTY_RESPONSE',
        'OpenRouter returned an empty completion',
      );
    }

    const modelId =
      typeof rawJson.model === 'string' && rawJson.model.trim().length > 0
        ? rawJson.model.trim()
        : this.primaryModel;

    return {
      rawText,
      modelId,
      inputTokens: parseOptionalNonNegativeInt(rawJson.usage?.prompt_tokens),
      outputTokens: parseOptionalNonNegativeInt(rawJson.usage?.completion_tokens),
      estimatedCostUsd: parseOptionalNonNegativeNumber(rawJson.usage?.cost),
    };
  }
}

// ---------------------------------------------------------------------------
// Deterministic local-dev fallback helpers (used ONLY when OPENROUTER_API_KEY
// is absent in local development; NEVER used on upstream errors when configured)
// ---------------------------------------------------------------------------

export interface HeuristicExtractOptions {
  title?: string | null;
  transcript?: string | null;
  existingTasks?: readonly ExistingTaskContext[];
  existingTagSlugs?: readonly string[];
  locale?: Locale;
  now?: Date;
}

const SPANISH_SIGNAL_REGEX =
  /\b(mañana|hoy|reunión|reunion|tarea|pendiente|llamar|enviar|revisar|comprar|pagar|preparar|urgente|junta|cita|para|con|el|la|los|las)\b/iu;
const ENGLISH_SIGNAL_REGEX =
  /\b(today|tomorrow|meeting|task|todo|call|send|review|buy|pay|prepare|urgent|appointment|schedule|finish|check|the|with|for)\b/iu;

const IMPERATIVE_START_REGEX =
  /^(?:todo|tarea|task|pendiente)\s*[:\-–]\s*|^(?:revisar|enviar|comprar|llamar|preparar|terminar|escribir|pagar|agendar|confirmar|recordar|hacer|actualizar|crear|completar|mandar|pedir|cotizar|organizar|review|send|buy|call|prepare|finish|write|pay|schedule|confirm|remember|update|create|complete|fix|check|draft|book)\b/iu;

const EVENT_KEYWORD_REGEX =
  /\b(reunión|reunion|junta|cita|llamada|entrevista|vuelo|cena|comida|desayuno|sesión|sesion|meeting|call|sync|demo|appointment|standup|interview|lunch|dinner|flight)\b/iu;

const IN_MIND_REGEX =
  /^(?:en mente|idea|pensar en|investigar|evaluar|explorar|algún día|algun dia|tal vez|quizás|quizas|considerar|maybe|consider|think about|someday|explore|research)\b/iu;

const HIGH_PRIORITY_REGEX =
  /\b(urgente|alta|crítico|critico|prioridad alta|asap|urgent|high priority|critical)\b|!!!/iu;
const LOW_PRIORITY_REGEX = /\b(baja|cuando pueda|sin prisa|low priority|someday|low)\b/iu;

const TIME_PATTERN_REGEX = /\b(?:a las\s+|at\s+)?([01]?\d|2[0-3])(?::([0-5]\d))?\s*(am|pm)?\b/iu;
const HASHTAG_REGEX = /(?:^|\s)#([a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_-]{1,32})/gu;

function normalizeMatchKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectLanguage(text: string, fallbackLocale: Locale): 'es' | 'en' | 'mixed' {
  const hasSpanish = SPANISH_SIGNAL_REGEX.test(text);
  const hasEnglish = ENGLISH_SIGNAL_REGEX.test(text);
  if (hasSpanish && hasEnglish) {
    return 'mixed';
  }
  if (hasSpanish) {
    return 'es';
  }
  if (hasEnglish) {
    return 'en';
  }
  return fallbackLocale;
}

function detectPriority(line: string): TaskPriority {
  if (HIGH_PRIORITY_REGEX.test(line)) {
    return 'high';
  }
  if (LOW_PRIORITY_REGEX.test(line)) {
    return 'low';
  }
  return 'medium';
}

function stripLeadingListMarkers(line: string): string {
  return line
    .replace(/^\s*[-*•]\s*\[\s\]\s*/u, '')
    .replace(/^\s*[-*•]\s+/u, '')
    .replace(/^\s*\d+[.)]\s+/u, '')
    .replace(/^(?:todo|tarea|task|pendiente)\s*[:\-–]\s*/iu, '')
    .trim();
}

function parseRelativeDateTime(
  line: string,
  now: Date,
): { dueAt: string | null; hasTime: boolean } {
  const lower = line.toLowerCase();
  const hasToday = /\b(hoy|today)\b/iu.test(lower);
  const hasTomorrow = /\b(mañana|manana|tomorrow)\b/iu.test(lower);

  const timeMatch = TIME_PATTERN_REGEX.exec(line);
  let hour = 17;
  let minute = 0;
  let hasTime = false;

  if (timeMatch?.[1] !== undefined) {
    const rawHour = Number.parseInt(timeMatch[1], 10);
    const rawMin = timeMatch[2] !== undefined ? Number.parseInt(timeMatch[2], 10) : 0;
    const meridiem = timeMatch[3]?.toLowerCase();
    const explicitClock =
      timeMatch[2] !== undefined ||
      meridiem !== undefined ||
      /\b(?:a las|at)\b/iu.test(timeMatch[0]);

    if (explicitClock && rawHour >= 0 && rawHour <= 23 && rawMin >= 0 && rawMin <= 59) {
      let resolvedHour = rawHour;
      if (meridiem === 'pm' && resolvedHour < 12) {
        resolvedHour += 12;
      } else if (meridiem === 'am' && resolvedHour === 12) {
        resolvedHour = 0;
      }
      hour = resolvedHour;
      minute = rawMin;
      hasTime = true;
    }
  }

  if (!hasToday && !hasTomorrow && !hasTime) {
    return { dueAt: null, hasTime: false };
  }

  const target = new Date(now.getTime());
  if (hasTomorrow) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  target.setUTCHours(hour, minute, 0, 0);
  return { dueAt: target.toISOString(), hasTime };
}

function clampQuote(line: string): string {
  const trimmed = line.trim();
  if (trimmed.length <= 500) {
    return trimmed;
  }
  return trimmed.slice(0, 500).trim();
}

export function heuristicExtractFromText(
  text: string,
  options: HeuristicExtractOptions = {},
): AiExtractionOutput {
  const now = options.now ?? new Date();
  const fallbackLocale = options.locale ?? 'es';
  const combinedSource = [text.trim(), options.transcript?.trim() ?? '']
    .filter((part) => part.length > 0)
    .join('\n');

  const lines = combinedSource
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const existingTaskIndex = new Map<string, ExistingTaskContext>();
  for (const existing of options.existingTasks ?? []) {
    const key = normalizeMatchKey(existing.title);
    if (key.length > 0 && !existingTaskIndex.has(key)) {
      existingTaskIndex.set(key, existing);
    }
  }

  const existingTagSet = new Set(
    (options.existingTagSlugs ?? []).map((slug) => normalizeTagSlug(slug)),
  );

  const tasks: ProposedTask[] = [];
  const events: ProposedEvent[] = [];
  const inMindItems: ProposedInMind[] = [];
  const tags: ProposedTag[] = [];
  const seenTagSlugs = new Set<string>();
  const seenTaskKeys = new Set<string>();

  for (const line of lines) {
    // Extract explicit #hashtags
    HASHTAG_REGEX.lastIndex = 0;
    let tagMatch = HASHTAG_REGEX.exec(line);
    while (tagMatch !== null && tags.length < 5) {
      const rawTag = tagMatch[1] ?? '';
      const slug = normalizeTagSlug(rawTag);
      if (slug.length > 0 && !seenTagSlugs.has(slug) && TagSlugSchema.safeParse(slug).success) {
        seenTagSlugs.add(slug);
        tags.push({
          type: 'tag',
          name: slug,
          slug,
          sourceQuote: clampQuote(line),
          confidence: 0.9,
          reconciliationAction: existingTagSet.has(slug) ? 'noop' : 'create',
        });
      }
      tagMatch = HASHTAG_REGEX.exec(line);
    }

    // Skip already-completed markdown checkboxes or markdown headings
    if (/^[-*•]\s*\[[xX]\]\s*/u.test(line) || /^#{1,6}\s+/u.test(line)) {
      continue;
    }

    const cleaned = stripLeadingListMarkers(line).replace(HASHTAG_REGEX, '').trim();
    if (cleaned.length < 3) {
      continue;
    }

    const quote = clampQuote(line);
    const { dueAt, hasTime } = parseRelativeDateTime(cleaned, now);

    // 1. Calendar event heuristic (event keyword + explicit time)
    if (hasTime && dueAt !== null && EVENT_KEYWORD_REGEX.test(cleaned) && events.length < 20) {
      const startMs = new Date(dueAt).getTime();
      const endIso = new Date(startMs + 60 * 60 * 1000).toISOString();
      events.push({
        type: 'event',
        title: cleaned.slice(0, 200),
        description: null,
        startAt: dueAt,
        endAt: endIso,
        allDay: false,
        location: null,
        conflictDetected: false,
        suggestedAlternativeSlot: null,
        sourceQuote: quote,
        confidence: 0.78,
        reconciliationAction: 'create',
      });
      continue;
    }

    // 2. In-mind heuristic (soft / fuzzy reminder)
    if (IN_MIND_REGEX.test(cleaned) && inMindItems.length < 20) {
      inMindItems.push({
        type: 'in_mind',
        title: cleaned.slice(0, 200),
        context: null,
        suggestedNudgeDays: 3,
        sourceQuote: quote,
        confidence: 0.72,
        reconciliationAction: 'create',
      });
      continue;
    }

    // 3. Task heuristic (unchecked checkbox, bullet/numbered item, or imperative verb)
    const isCheckbox = /^[-*•]\s*\[\s\]\s*/u.test(line);
    const isListItem = /^[-*•]\s+/u.test(line) || /^\d+[.)]\s+/u.test(line);
    const isImperative = IMPERATIVE_START_REGEX.test(cleaned);

    if ((isCheckbox || isListItem || isImperative) && tasks.length < 30) {
      const taskTitle = cleaned.slice(0, 200);
      const matchKey = normalizeMatchKey(taskTitle);
      if (matchKey.length === 0 || seenTaskKeys.has(matchKey)) {
        continue;
      }
      seenTaskKeys.add(matchKey);

      const existing = existingTaskIndex.get(matchKey);
      const priority = detectPriority(cleaned);

      if (existing) {
        const changed =
          existing.priority !== priority || (dueAt !== null && existing.dueAt !== dueAt);
        tasks.push({
          type: 'task',
          title: taskTitle,
          description: null,
          priority,
          dueAt,
          estimatedMinutes: null,
          sourceQuote: quote,
          confidence: isCheckbox ? 0.88 : 0.76,
          reconciliationAction: changed ? 'update' : 'noop',
          targetEntityId: existing.id,
        });
      } else {
        tasks.push({
          type: 'task',
          title: taskTitle,
          description: null,
          priority,
          dueAt,
          estimatedMinutes: null,
          sourceQuote: quote,
          confidence: isCheckbox ? 0.88 : 0.74,
          reconciliationAction: 'create',
        });
      }
    }
  }

  const trimmedExistingTitle = options.title?.trim() ?? '';
  const firstHeadingOrLine = lines[0]?.replace(/^#{1,6}\s+/u, '').trim() ?? '';
  const suggestedTitle =
    trimmedExistingTitle.length > 0
      ? trimmedExistingTitle.slice(0, 240)
      : firstHeadingOrLine.length > 0
        ? firstHeadingOrLine.slice(0, 80)
        : null;

  const summary =
    lines.length > 0
      ? lines
          .slice(0, 2)
          .map((line) => line.replace(/^#{1,6}\s+/u, '').trim())
          .join(' — ')
          .slice(0, 500)
      : null;

  return AiExtractionOutputSchema.parse({
    suggestedTitle,
    summary,
    extractedTextFromMedia: null,
    detectedLanguage: detectLanguage(combinedSource, fallbackLocale),
    tags,
    tasks,
    events,
    inMindItems,
  });
}

export function heuristicQuickActionFromText(
  context: QuickActionRequestContext,
): QuickActionOutput {
  const cleanedText = context.text.trim();
  const now = new Date(context.currentDateTimeIso);
  const safeNow = Number.isNaN(now.getTime()) ? new Date() : now;
  const quote = clampQuote(cleanedText);

  switch (context.action) {
    case 'make_task': {
      const firstLine =
        stripLeadingListMarkers(
          cleanedText
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find((line) => line.length > 0) ?? cleanedText,
        ) || cleanedText;
      const { dueAt } = parseRelativeDateTime(cleanedText, safeNow);
      const priority = detectPriority(cleanedText);
      const title = firstLine.slice(0, 200);
      return QuickActionOutputSchema.parse({
        action: 'make_task',
        summary: title,
        clarifiedText: null,
        task: {
          type: 'task',
          title,
          description: cleanedText.length > title.length ? cleanedText.slice(0, 2_000) : null,
          priority,
          dueAt,
          estimatedMinutes: null,
          sourceQuote: quote,
          confidence: 0.8,
          reconciliationAction: 'create',
        },
        subtasks: [],
      });
    }

    case 'extract_subtasks': {
      const rawSteps = cleanedText
        .split(/(?:\r?\n|;|(?<=[.!?])\s+|\s+y\s+|\s+and\s+)/iu)
        .map((segment) => stripLeadingListMarkers(segment))
        .filter((segment) => segment.length >= 3)
        .slice(0, 20)
        .map((segment) => segment.slice(0, 200));

      const subtasks = rawSteps.length > 0 ? rawSteps : [cleanedText.slice(0, 200)];
      return QuickActionOutputSchema.parse({
        action: 'extract_subtasks',
        summary:
          context.locale === 'es'
            ? `${subtasks.length} subtareas propuestas`
            : `${subtasks.length} proposed subtasks`,
        clarifiedText: null,
        task: null,
        subtasks,
      });
    }

    case 'summarize': {
      const sentences = cleanedText
        .split(/(?<=[.!?])\s+|\r?\n+/u)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      const summary = sentences.slice(0, 2).join(' ').slice(0, 400) || cleanedText.slice(0, 400);
      return QuickActionOutputSchema.parse({
        action: 'summarize',
        summary,
        clarifiedText: null,
        task: null,
        subtasks: [],
      });
    }

    case 'clarify': {
      const normalizedLines = cleanedText
        .split(/\r?\n/)
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter((line) => line.length > 0);
      const clarifiedText = normalizedLines.join('\n').slice(0, 20_000) || cleanedText;
      return QuickActionOutputSchema.parse({
        action: 'clarify',
        summary: clarifiedText.slice(0, 240),
        clarifiedText,
        task: null,
        subtasks: [],
      });
    }
  }
}

function findBestMatchingTaskByInstruction(
  instruction: string,
  tasks: readonly ExistingTaskContext[],
): ExistingTaskContext | null {
  const normInstruction = normalizeMatchKey(instruction);
  if (normInstruction.length === 0 || tasks.length === 0) {
    return null;
  }
  const instructionTokens = new Set(
    normInstruction.split(' ').filter((token) => token.length >= 3),
  );
  let bestTask: ExistingTaskContext | null = null;
  let bestScore = 0;

  for (const task of tasks) {
    const haystack = normalizeMatchKey(`${task.title} ${task.sourceQuote ?? ''}`);
    const tokens = haystack.split(' ').filter((token) => token.length >= 3);
    let score = 0;
    for (const token of tokens) {
      if (instructionTokens.has(token)) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestTask = task;
    }
  }

  return bestScore > 0 ? bestTask : (tasks[0] ?? null);
}

export function heuristicNoteFeedback(context: NoteFeedbackRequestContext): NoteFeedbackOutput {
  const instruction = context.instruction.trim();
  const lower = instruction.toLowerCase();
  const now = new Date(context.currentDateTimeIso);
  const safeNow = Number.isNaN(now.getTime()) ? new Date() : now;
  const tasksToCreate: ProposedTask[] = [];
  const tasksToUpdate: NoteFeedbackTaskUpdate[] = [];
  const taskIdsToArchive: string[] = [];
  const eventsToCreate: ProposedEvent[] = [];
  const inMindToCreate: ProposedInMind[] = [];

  const matchedTask = findBestMatchingTaskByInstruction(instruction, context.existingTasks);
  const wantsArchive = /\b(archiva|quita|elimina|borra|descarta|remove|archive|drop)\b/iu.test(
    lower,
  );
  const wantsCreate =
    /\b(agrega|añade|crea|nueva tarea|recordar|add|create|new task)\b/iu.test(lower) &&
    !wantsArchive;
  const wantsComplete = /\b(completa|hecha|termina|marca como hecha|complete|done|finish)\b/iu.test(
    lower,
  );
  const wantsHigh = HIGH_PRIORITY_REGEX.test(lower);
  const wantsLow = LOW_PRIORITY_REGEX.test(lower);
  const { dueAt } = parseRelativeDateTime(instruction, safeNow);

  if (wantsArchive && matchedTask) {
    taskIdsToArchive.push(matchedTask.id);
    return NoteFeedbackOutputSchema.parse({
      reply:
        context.locale === 'en'
          ? `Archived "${matchedTask.title}".`
          : `Se archivó «${matchedTask.title}».`,
      tasksToCreate,
      tasksToUpdate,
      taskIdsToArchive,
      eventsToCreate,
      inMindToCreate,
    });
  }

  if (matchedTask && (wantsComplete || wantsHigh || wantsLow || dueAt !== null) && !wantsCreate) {
    const patch: NoteFeedbackTaskUpdate = {
      taskId: matchedTask.id,
      ...(wantsComplete ? { status: 'done' as const } : {}),
      ...(wantsHigh ? { priority: 'high' as const } : wantsLow ? { priority: 'low' as const } : {}),
      ...(dueAt !== null ? { dueAt } : {}),
    };
    tasksToUpdate.push(patch);
    return NoteFeedbackOutputSchema.parse({
      reply:
        context.locale === 'en'
          ? `Updated "${matchedTask.title}".`
          : `Se actualizó «${matchedTask.title}».`,
      tasksToCreate,
      tasksToUpdate,
      taskIdsToArchive,
      eventsToCreate,
      inMindToCreate,
    });
  }

  // Otherwise extract actionable items from the instruction text directly
  const cleanedTitle = instruction
    .replace(
      /^(?:agrega|añade|crea|añadir|agregar|crear|add|create)\s+(?:una\s+)?(?:tarea\s*(?:para|de)?\s*)?/iu,
      '',
    )
    .trim();
  const title = (cleanedTitle.length >= 3 ? cleanedTitle : instruction).slice(0, 200);
  tasksToCreate.push({
    type: 'task',
    title,
    description: null,
    priority: wantsHigh ? 'high' : wantsLow ? 'low' : 'medium',
    dueAt,
    estimatedMinutes: null,
    sourceQuote: clampQuote(instruction),
    confidence: 0.82,
    reconciliationAction: 'create',
  });

  return NoteFeedbackOutputSchema.parse({
    reply:
      context.locale === 'en'
        ? `Added "${title}" to your tasks.`
        : `Se añadió «${title}» a tus tareas.`,
    tasksToCreate,
    tasksToUpdate,
    taskIdsToArchive,
    eventsToCreate,
    inMindToCreate,
  });
}

export function heuristicAgentTurn(context: AgentTurnRequestContext): AgentTurnOutput {
  const message = context.message.trim();
  const lower = message.toLowerCase();
  const now = new Date(context.currentDateTimeIso);
  const safeNow = Number.isNaN(now.getTime()) ? new Date() : now;
  const actions: AgentAction[] = [];

  const matchedTask = findBestMatchingTaskByInstruction(message, context.tasks);
  const wantsDelete = /\b(borra|elimina definitivamente|delete|remove permanently)\b/iu.test(lower);
  const wantsArchive = /\b(archiva|archive)\b/iu.test(lower);
  const wantsComplete = /\b(completa|marca como hecha|terminada|mark done|complete)\b/iu.test(
    lower,
  );
  const wantsPriority = HIGH_PRIORITY_REGEX.test(lower) || LOW_PRIORITY_REGEX.test(lower);
  const { dueAt, hasTime } = parseRelativeDateTime(message, safeNow);
  const wantsCreate =
    /\b(crea|agrega|añade|apunta|recuérdame|recuerdame|add|create|remind)\b/iu.test(lower);
  const wantsSummary =
    /\b(resume|resumen|pendientes|qué tengo|que tengo|prioriza|summarize|what do i have)\b/iu.test(
      lower,
    );

  if (wantsDelete && matchedTask) {
    actions.push({
      kind: 'delete_task',
      taskId: matchedTask.id,
      taskTitle: matchedTask.title,
    });
    return AgentTurnOutputSchema.parse({
      reply:
        context.locale === 'en'
          ? `Confirm if you want to permanently delete "${matchedTask.title}".`
          : `Confirma si deseas eliminar definitivamente «${matchedTask.title}».`,
      actions,
      requiresConfirmation: true,
    });
  }

  if (wantsArchive && matchedTask) {
    actions.push({
      kind: 'archive_task',
      taskId: matchedTask.id,
      taskTitle: matchedTask.title,
    });
    return AgentTurnOutputSchema.parse({
      reply:
        context.locale === 'en'
          ? `Archived "${matchedTask.title}".`
          : `Se archivó «${matchedTask.title}».`,
      actions,
      requiresConfirmation: false,
    });
  }

  if (wantsComplete && matchedTask) {
    actions.push({
      kind: 'complete_task',
      taskId: matchedTask.id,
      taskTitle: matchedTask.title,
      completed: true,
    });
    return AgentTurnOutputSchema.parse({
      reply:
        context.locale === 'en'
          ? `Marked "${matchedTask.title}" as done.`
          : `Se marcó «${matchedTask.title}» como hecha.`,
      actions,
      requiresConfirmation: false,
    });
  }

  if (matchedTask && (wantsPriority || dueAt !== null) && !wantsCreate) {
    actions.push({
      kind: 'update_task',
      taskId: matchedTask.id,
      taskTitle: matchedTask.title,
      ...(HIGH_PRIORITY_REGEX.test(lower)
        ? { priority: 'high' as const }
        : LOW_PRIORITY_REGEX.test(lower)
          ? { priority: 'low' as const }
          : {}),
      ...(dueAt !== null ? { dueAt } : {}),
    });
    return AgentTurnOutputSchema.parse({
      reply:
        context.locale === 'en'
          ? `Updated "${matchedTask.title}".`
          : `Se actualizó «${matchedTask.title}».`,
      actions,
      requiresConfirmation: false,
    });
  }

  if (wantsSummary && !wantsCreate) {
    const pendingTasks = context.tasks.filter((task) => task.status !== 'done');
    const highTasks = pendingTasks.filter((task) => task.priority === 'high');
    const reply =
      pendingTasks.length === 0
        ? context.locale === 'en'
          ? 'You have no open tasks right now.'
          : 'No tienes tareas pendientes en este momento.'
        : context.locale === 'en'
          ? `You have ${pendingTasks.length} open tasks${highTasks.length > 0 ? ` (${highTasks.length} high priority)` : ''}: ${pendingTasks
              .slice(0, 3)
              .map((task) => task.title)
              .join(', ')}.`
          : `Tienes ${pendingTasks.length} tareas abiertas${highTasks.length > 0 ? ` (${highTasks.length} de prioridad alta)` : ''}: ${pendingTasks
              .slice(0, 3)
              .map((task) => task.title)
              .join(', ')}.`;
    return AgentTurnOutputSchema.parse({
      reply,
      actions: [],
      requiresConfirmation: false,
    });
  }

  if (hasTime && dueAt !== null && EVENT_KEYWORD_REGEX.test(message)) {
    const startMs = new Date(dueAt).getTime();
    const endIso = new Date(startMs + 60 * 60 * 1000).toISOString();
    const eventTitle = message
      .replace(/^(?:agrega|añade|crea|agenda|schedule|add|create)\s+(?:un\s+)?(?:evento\s*)?/iu, '')
      .trim()
      .slice(0, 200);
    actions.push({
      kind: 'create_event',
      event: {
        type: 'event',
        title: eventTitle || message.slice(0, 200),
        description: null,
        startAt: dueAt,
        endAt: endIso,
        allDay: false,
        location: null,
        conflictDetected: false,
        suggestedAlternativeSlot: null,
        sourceQuote: clampQuote(message),
        confidence: 0.82,
        reconciliationAction: 'create',
      },
    });
    return AgentTurnOutputSchema.parse({
      reply:
        context.locale === 'en'
          ? `Scheduled "${eventTitle || message}".`
          : `Se agendó «${eventTitle || message}».`,
      actions,
      requiresConfirmation: false,
    });
  }

  if (IN_MIND_REGEX.test(message)) {
    const ideaTitle = message
      .replace(/^(?:en mente|idea|tal vez|maybe|consider)\s*[:\-–]?\s*/iu, '')
      .trim()
      .slice(0, 200);
    actions.push({
      kind: 'create_in_mind',
      item: {
        type: 'in_mind',
        title: ideaTitle || message.slice(0, 200),
        context: null,
        suggestedNudgeDays: 3,
        sourceQuote: clampQuote(message),
        confidence: 0.8,
        reconciliationAction: 'create',
      },
    });
    return AgentTurnOutputSchema.parse({
      reply:
        context.locale === 'en'
          ? `Saved "${ideaTitle || message}" in In mind.`
          : `Se guardó «${ideaTitle || message}» en En mente.`,
      actions,
      requiresConfirmation: false,
    });
  }

  if (wantsCreate || IMPERATIVE_START_REGEX.test(message)) {
    const taskTitle = message
      .replace(
        /^(?:crea|agrega|añade|apunta|recuérdame|recuerdame|add|create|remind me to)\s+(?:una\s+)?(?:tarea\s*(?:para|de)?\s*)?/iu,
        '',
      )
      .trim()
      .slice(0, 200);
    const title = taskTitle.length >= 2 ? taskTitle : message.slice(0, 200);
    actions.push({
      kind: 'create_task',
      task: {
        type: 'task',
        title,
        description: null,
        priority: HIGH_PRIORITY_REGEX.test(lower)
          ? 'high'
          : LOW_PRIORITY_REGEX.test(lower)
            ? 'low'
            : 'medium',
        dueAt,
        estimatedMinutes: null,
        sourceQuote: clampQuote(message),
        confidence: 0.84,
        reconciliationAction: 'create',
      },
    });
    return AgentTurnOutputSchema.parse({
      reply: context.locale === 'en' ? `Added task "${title}".` : `Se creó la tarea «${title}».`,
      actions,
      requiresConfirmation: false,
    });
  }

  return AgentTurnOutputSchema.parse({
    reply:
      context.locale === 'en'
        ? `I reviewed your workspace (${context.tasks.length} tasks). Tell me if you want me to create, prioritize, reschedule, or complete something.`
        : `Revisé tu espacio (${context.tasks.length} tareas). Dime si quieres crear, priorizar, reprogramar o completar algo.`,
    actions: [],
    requiresConfirmation: false,
  });
}
