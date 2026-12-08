import {
  type AgentAction,
  type AgentTurnOutput,
  AgentTurnOutputSchema,
  type AiActivityEntry,
  type AiActivityStatus,
  type AiExtractionOutput,
  AiExtractionOutputSchema,
  type ApiErrorCode,
  type CreditActionType,
  type Note,
  type NoteFeedbackOutput,
  NoteFeedbackOutputSchema,
  type ProposedEvent,
  type ProposedInMind,
  type ProposedTag,
  type ProposedTask,
  TAG_SLUG_MAX_LENGTH,
  type TaskPriority,
  normalizeTagSlug,
} from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import { type WorkspaceTaskItem, getTaskDueTimestamp } from './useWorkspaceTasks';

const AI_REMOTE_TIMEOUT_MS = 60_000;

function serializeTaskDueAtIso(task: WorkspaceTaskItem): string | null {
  const ts = getTaskDueTimestamp(task);
  if (!Number.isFinite(ts)) {
    return null;
  }
  return new Date(ts).toISOString();
}

export function isAiAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

async function fetchAiWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  options: {
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
    readonly locale: SupportedLocale;
    readonly onUnauthorized?: () => void;
  },
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? AI_REMOTE_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => {
    controller.abort(options.signal?.reason);
  };
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason);
    } else {
      options.signal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetchFn(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onCallerAbort);
    if (!timedOut && (options.signal?.aborted || isAiAbortError(error))) {
      throw error;
    }
    throw new AiRemoteError(
      'INTERNAL_ERROR',
      timedOut ? 504 : 0,
      timedOut
        ? options.locale === 'en'
          ? 'AI request timed out. Please try again.'
          : 'La solicitud de IA tardó demasiado. Intenta de nuevo.'
        : formatRemoteAiErrorMessage('INTERNAL_ERROR', 0, undefined, options.locale),
    );
  }

  clearTimeout(timer);
  options.signal?.removeEventListener('abort', onCallerAbort);

  if (response.status === 401) {
    options.onUnauthorized?.();
  }
  return response;
}

export type SelectionQuickActionType = 'make_task' | 'extract_subtasks' | 'summarize' | 'clarify';

export interface ExtractProposalsInput {
  readonly note: Pick<Note, 'id' | 'title' | 'body' | 'transcript'>;
  readonly existingTasks?: readonly WorkspaceTaskItem[];
  readonly apiBaseUrl?: string | null;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly locale?: SupportedLocale;
  readonly timezone?: string;
  readonly forceReanalyze?: boolean;
  readonly signal?: AbortSignal;
  readonly onUnauthorized?: () => void;
  readonly fetchImpl?: typeof fetch;
  readonly now?: Date;
}

export interface ExtractProposalsResult {
  readonly output: AiExtractionOutput;
  readonly source: 'remote' | 'local';
  readonly modelId: string;
  readonly inputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly creditsCharged: number;
  readonly creditsRemaining: number | null;
  readonly actionType: CreditActionType;
}

export interface RunNoteFeedbackInput {
  readonly note: Pick<Note, 'id' | 'title' | 'body'>;
  readonly instruction: string;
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

export interface RunNoteFeedbackResult {
  readonly output: NoteFeedbackOutput;
  readonly source: 'remote' | 'local';
  readonly modelId: string;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly creditsCharged: number;
  readonly creditsRemaining: number | null;
}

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

export interface RunSelectionQuickActionInput {
  readonly action: SelectionQuickActionType;
  readonly selectedText: string;
  readonly noteId?: string | null;
  readonly locale?: SupportedLocale;
  readonly apiBaseUrl?: string | null;
  readonly isAuthenticated?: boolean;
  readonly isOnline?: boolean;
  readonly signal?: AbortSignal;
  readonly onUnauthorized?: () => void;
  readonly fetchImpl?: typeof fetch;
  readonly now?: Date;
}

export interface SelectionQuickActionResult {
  readonly action: SelectionQuickActionType;
  readonly source: 'remote' | 'local';
  readonly modelId: string;
  readonly creditsCharged: number;
  readonly sourceQuote: string;
  readonly task?: ProposedTask;
  readonly subtasks?: readonly string[];
  readonly summary?: string;
  readonly text?: string;
}

export interface LocalAiActivityEntry extends AiActivityEntry {
  readonly mode?: 'local' | 'remote';
  readonly itemsAccepted?: number;
  readonly quickAction?: SelectionQuickActionType | null;
  readonly label?: string | null;
}

export type AppendLocalAiActivityInput = Omit<
  LocalAiActivityEntry,
  'id' | 'createdAt' | 'completedAt' | 'errorCode' | 'itemsUpdated' | 'itemsDismissed'
> & {
  readonly id?: string;
  readonly createdAt?: string;
  readonly completedAt?: string | null;
  readonly errorCode?: ApiErrorCode | null;
  readonly itemsUpdated?: number;
  readonly itemsDismissed?: number;
};

export class AiQuotaError extends Error {
  readonly code = 'INSUFFICIENT_CREDITS' as const;
  readonly status = 402;

  constructor(message = 'Insufficient AI credits for this action') {
    super(message);
    this.name = 'AiQuotaError';
  }
}

export function isAiQuotaError(error: unknown): error is AiQuotaError {
  return (
    error instanceof AiQuotaError ||
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { readonly code?: unknown }).code === 'INSUFFICIENT_CREDITS')
  );
}

export class AiRemoteError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;

  constructor(code: ApiErrorCode, status: number, message: string) {
    super(message);
    this.name = 'AiRemoteError';
    this.code = code;
    this.status = status;
  }
}

export function isAiRemoteError(error: unknown): error is AiRemoteError {
  return error instanceof AiRemoteError;
}

const AI_ACTIVITY_STORAGE_PREFIX = 'cedar-ai-activity-v1';
const AI_ACTIVITY_SYNC_EVENT = 'cedar-ai-activity-updated';
const MAX_LOCAL_ACTIVITY_ENTRIES = 50;

const SPANISH_WEEKDAYS: Readonly<Record<string, number>> = {
  domingo: 0,
  lunes: 1,
  martes: 2,
  miercoles: 3,
  jueves: 4,
  viernes: 5,
  sabado: 6,
};

const ENGLISH_WEEKDAYS: Readonly<Record<string, number>> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

const SPANISH_MONTHS: Readonly<Record<string, number>> = {
  enero: 0,
  ene: 0,
  febrero: 1,
  feb: 1,
  marzo: 2,
  mar: 2,
  abril: 3,
  abr: 3,
  mayo: 4,
  may: 4,
  junio: 5,
  jun: 5,
  julio: 6,
  jul: 6,
  agosto: 7,
  ago: 7,
  septiembre: 8,
  sep: 8,
  octubre: 9,
  oct: 9,
  noviembre: 10,
  nov: 10,
  diciembre: 11,
  dic: 11,
};

const ENGLISH_MONTHS: Readonly<Record<string, number>> = {
  january: 0,
  jan: 0,
  february: 1,
  feb: 1,
  march: 2,
  mar: 2,
  april: 3,
  apr: 3,
  may: 4,
  june: 5,
  jun: 5,
  july: 6,
  jul: 6,
  august: 7,
  aug: 7,
  september: 8,
  sep: 8,
  october: 9,
  oct: 9,
  november: 10,
  nov: 10,
  december: 11,
  dec: 11,
};

const ACTION_VERBS_ES = new Set([
  'abrir',
  'actualizar',
  'agendar',
  'ajustar',
  'analizar',
  'arreglar',
  'avisar',
  'buscar',
  'cancelar',
  'cerrar',
  'cobrar',
  'compartir',
  'completar',
  'comprar',
  'confirmar',
  'contactar',
  'coordinar',
  'corregir',
  'crear',
  'definir',
  'descargar',
  'disenar',
  'documentar',
  'editar',
  'eliminar',
  'entregar',
  'enviar',
  'escribir',
  'estudiar',
  'facturar',
  'firmar',
  'gestionar',
  'hacer',
  'imprimir',
  'instalar',
  'investigar',
  'leer',
  'limpiar',
  'llamar',
  'mandar',
  'medir',
  'migrar',
  'ordenar',
  'organizar',
  'pagar',
  'pedir',
  'planear',
  'planificar',
  'preparar',
  'presentar',
  'probar',
  'programar',
  'publicar',
  'recoger',
  'redactar',
  'registrar',
  'renovar',
  'reparar',
  'reservar',
  'resolver',
  'responder',
  'revisar',
  'sacar',
  'seguir',
  'solicitar',
  'subir',
  'terminar',
  'validar',
  'verificar',
]);

const ACTION_VERBS_EN = new Set([
  'add',
  'book',
  'build',
  'buy',
  'call',
  'cancel',
  'check',
  'clean',
  'close',
  'complete',
  'confirm',
  'contact',
  'create',
  'define',
  'deliver',
  'design',
  'draft',
  'edit',
  'email',
  'file',
  'finalize',
  'finish',
  'fix',
  'follow',
  'install',
  'invoice',
  'migrate',
  'order',
  'organize',
  'pay',
  'pick',
  'plan',
  'prepare',
  'publish',
  'read',
  'renew',
  'reply',
  'request',
  'research',
  'resolve',
  'review',
  'schedule',
  'send',
  'set',
  'share',
  'ship',
  'sign',
  'submit',
  'test',
  'update',
  'upload',
  'validate',
  'verify',
  'write',
]);

const EVENT_SIGNAL_PATTERN =
  /\b(reunion|junta|llamada|cita|almuerzo|cena|clase|taller|entrevista|demo|sesion|conferencia|dentista|medico|doctor|evento|sync|standup|meeting|call|appointment|lunch|dinner|workshop|interview|session|check-in)\b/i;

const EVENT_COMPOUND_HEAD_PATTERN =
  /^(?:design|product|team|client|weekly|daily|monthly|sprint|project|engineering|sales|marketing|ux|ui)\s+(?:sync|meeting|call|standup|demo|session|workshop|check-in|review)\b/i;

const EVENT_SOCIAL_PATTERN = /\b(cafe|comida)\s+(?:con|with)\b/i;

const SCHEDULING_VERBS = new Set([
  'agendar',
  'asistir',
  'ir',
  'programar',
  'reservar',
  'attend',
  'book',
  'join',
  'schedule',
]);

const IN_MIND_SIGNAL_PATTERN =
  /(?:^|\b)(en\s+mente|idea\s*:|ideas\s*:|quizas|tal\s+vez|considerar|evaluar|explorar|recordar\s+pensar|no\s+olvidar\s+que|ver\s+si|algun\s+dia|pendiente\s+pensar|keep\s+in\s+mind|maybe|consider|explore|someday|thought\s*:|wonder\s+if)\b/i;

const HIGH_PRIORITY_PATTERN =
  /\b(urgente|prioridad\s+alta|alta\s+prioridad|critico|critica|inmediato|asap|urgent|high\s+priority|critical|p1|importante)\b|(?:\(\s*alta\s*\)|\[\s*alta\s*\]|\(\s*high\s*\)|\[\s*high\s*\])/i;

const LOW_PRIORITY_PATTERN =
  /\b(prioridad\s+baja|baja\s+prioridad|cuando\s+pueda|eventualmente|opcional|low\s+priority|p3|someday|later)\b|(?:\(\s*baja\s*\)|\[\s*baja\s*\]|\(\s*low\s*\)|\[\s*low\s*\])/i;

const EXPLICIT_TASK_PREFIX_PATTERN =
  /^(?:todo|tarea|pendiente|hacer|action|task|next)\s*[:\-–]\s*/i;

const SPANISH_STOP_SIGNALS =
  /\b(para|con|por|del|las|los|una|uno|manana|hoy|reunion|tarea|pendiente|enviar|revisar|preparar|llamar|comprar|pagar|urgente|lunes|martes|miercoles|jueves|viernes)\b/i;

const ENGLISH_STOP_SIGNALS =
  /\b(the|with|for|today|tomorrow|meeting|task|send|review|prepare|call|buy|urgent|monday|tuesday|wednesday|thursday|friday)\b/i;

const TOPIC_TAG_RULES: ReadonlyArray<{
  readonly slug: string;
  readonly nameEs: string;
  readonly nameEn: string;
  readonly pattern: RegExp;
}> = [
  {
    slug: 'trabajo',
    nameEs: 'Trabajo',
    nameEn: 'Work',
    pattern:
      /\b(cliente|proyecto|sprint|propuesta|reporte|informe|equipo|entrega|deploy|roadmap|client|project|report|team|deliverable|release)\b/i,
  },
  {
    slug: 'finanzas',
    nameEs: 'Finanzas',
    nameEn: 'Finance',
    pattern:
      /\b(factura|pagar|pago|banco|presupuesto|impuestos|renta|cobrar|invoice|budget|tax|payment|rent|bank)\b/i,
  },
  {
    slug: 'salud',
    nameEs: 'Salud',
    nameEn: 'Health',
    pattern:
      /\b(medico|doctor|dentista|receta|farmacia|clinica|ejercicio|entrenar|gym|appointment|pharmacy|workout)\b/i,
  },
  {
    slug: 'hogar',
    nameEs: 'Hogar',
    nameEn: 'Home',
    pattern: /\b(supermercado|comprar|casa|reparar|limpiar|cocina|groceries|home|repair|clean)\b/i,
  },
  {
    slug: 'diseno',
    nameEs: 'Diseño',
    nameEn: 'Design',
    pattern:
      /\b(diseno|tipografia|prototipo|interfaz|paleta|layout|design|typography|prototype|wireframe)\b/i,
  },
];

function stripDiacritics(value: string): string {
  return value.normalize('NFD').replace(/\p{Mn}/gu, '');
}

function normalizeForMatch(value: string): string {
  return stripDiacritics(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/<\/?u>/g, '')
    .replace(/\*\*([^*]+?)\*\*/g, '$1')
    .replace(/~~([^~]+?)~~/g, '$1')
    .replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1$2')
    .replace(/`([^`]+?)`/g, '$1')
    .trim();
}

function cleanQuote(raw: string): string {
  const cleaned = stripInlineMarkdown(raw)
    .replace(/(?:\u200B|\u200C|\u200D|\uFEFF)/g, '')
    .replace(/^\s*(?:[-*•]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s?|#{1,6}\s+)/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= 500) {
    return cleaned;
  }
  return cleaned.slice(0, 499).trimEnd();
}

function capitalizeSentence(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return '';
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function clampTitle(value: string, max = 200): string {
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= max) {
    return trimmed;
  }
  return `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

function resolveLocalTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function generateLocalId(prefix: string): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function detectLanguage(text: string, fallback: SupportedLocale): 'es' | 'en' | 'mixed' {
  const normalized = stripDiacritics(text);
  const esMatches = normalized.match(new RegExp(SPANISH_STOP_SIGNALS.source, 'gi'))?.length ?? 0;
  const enMatches = normalized.match(new RegExp(ENGLISH_STOP_SIGNALS.source, 'gi'))?.length ?? 0;

  if (esMatches > 0 && enMatches > 0) {
    if (esMatches >= enMatches * 2) {
      return 'es';
    }
    if (enMatches >= esMatches * 2) {
      return 'en';
    }
    return 'mixed';
  }
  if (esMatches > 0) {
    return 'es';
  }
  if (enMatches > 0) {
    return 'en';
  }
  return fallback;
}

function parsePriority(text: string): TaskPriority {
  const normalized = stripDiacritics(text);
  if (HIGH_PRIORITY_PATTERN.test(normalized)) {
    return 'high';
  }
  if (LOW_PRIORITY_PATTERN.test(normalized)) {
    return 'low';
  }
  return 'medium';
}

function parseEstimatedMinutes(text: string): number | null {
  const normalized = stripDiacritics(text).toLowerCase();
  const hoursMatch = /\b(\d+(?:[.,]\d+)?)\s*(?:horas?|hrs?|h)\b/.exec(normalized);
  if (hoursMatch?.[1]) {
    const hours = Number.parseFloat(hoursMatch[1].replace(',', '.'));
    if (Number.isFinite(hours) && hours > 0 && hours <= 24) {
      return Math.min(1440, Math.max(5, Math.round(hours * 60)));
    }
  }
  const minutesMatch = /\b(\d{1,3})\s*(?:minutos?|mins?|min)\b/.exec(normalized);
  if (minutesMatch?.[1]) {
    const mins = Number.parseInt(minutesMatch[1], 10);
    if (Number.isFinite(mins) && mins > 0 && mins <= 1440) {
      return mins;
    }
  }
  return null;
}

interface ParsedDateTime {
  readonly hasDate: boolean;
  readonly hasTime: boolean;
  readonly startDate: Date;
  readonly endDate: Date;
}

interface ParsedTimeSpec {
  readonly hours: number;
  readonly minutes: number;
  readonly endHours?: number;
  readonly endMinutes?: number;
}

function parseTimeFromLine(normalized: string): ParsedTimeSpec | null {
  // Range: 15:00-16:30 or 15:00 a 16:00 or 10:00 to 11:00
  const rangeMatch =
    /\b([01]?\d|2[0-3]):([0-5]\d)\s*(?:-|–|a|to)\s*([01]?\d|2[0-3]):([0-5]\d)\b/i.exec(normalized);
  if (rangeMatch?.[1] && rangeMatch[2] && rangeMatch[3] && rangeMatch[4]) {
    return {
      hours: Number.parseInt(rangeMatch[1], 10),
      minutes: Number.parseInt(rangeMatch[2], 10),
      endHours: Number.parseInt(rangeMatch[3], 10),
      endMinutes: Number.parseInt(rangeMatch[4], 10),
    };
  }

  // 12-hour format: 10am, 10:30 am, 3pm, 3:15pm
  const meridiemMatch = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(a\.?\s*m\.?|p\.?\s*m\.?)\b/i.exec(
    normalized,
  );
  if (meridiemMatch?.[1] && meridiemMatch[3]) {
    const rawHour = Number.parseInt(meridiemMatch[1], 10);
    const minutes = meridiemMatch[2] ? Number.parseInt(meridiemMatch[2], 10) : 0;
    const isPm = meridiemMatch[3].toLowerCase().startsWith('p');
    let hours = rawHour % 12;
    if (isPm) {
      hours += 12;
    }
    return { hours, minutes };
  }

  // 24-hour format: 15:00, 09:30, 14:15h
  const twentyFourMatch = /\b([01]?\d|2[0-3]):([0-5]\d)\s*(?:hrs?|h)?\b/i.exec(normalized);
  if (twentyFourMatch?.[1] && twentyFourMatch[2]) {
    return {
      hours: Number.parseInt(twentyFourMatch[1], 10),
      minutes: Number.parseInt(twentyFourMatch[2], 10),
    };
  }

  // Spanish colloquial: "a las 4 de la tarde" / "a las 9 de la manana" / "a las 15"
  const spokenEsMatch =
    /\ba\s+las?\s+([01]?\d|2[0-3])(?:\s+de\s+la\s+(manana|tarde|noche))?\b/i.exec(normalized);
  if (spokenEsMatch?.[1]) {
    let hours = Number.parseInt(spokenEsMatch[1], 10);
    const period = spokenEsMatch[2]?.toLowerCase();
    if ((period === 'tarde' || period === 'noche') && hours >= 1 && hours < 12) {
      hours += 12;
    } else if (period === 'manana' && hours === 12) {
      hours = 0;
    }
    if (hours >= 0 && hours <= 23) {
      return { hours, minutes: 0 };
    }
  }

  return null;
}

function nextWeekdayDate(now: Date, targetDay: number): Date {
  const result = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0, 0);
  const currentDay = result.getDay();
  let delta = (targetDay - currentDay + 7) % 7;
  if (delta === 0) {
    delta = 7;
  }
  result.setDate(result.getDate() + delta);
  return result;
}

function parseDateTimeFromLine(rawLine: string, now: Date): ParsedDateTime | null {
  const normalized = stripDiacritics(rawLine).toLowerCase();
  const timeSpec = parseTimeFromLine(normalized);

  let baseDate: Date | null = null;
  let hasDate = false;

  if (/\bpasado\s+manana\b/.test(normalized)) {
    baseDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2, 9, 0, 0, 0);
    hasDate = true;
  } else if (/\b(manana|tomorrow)\b/.test(normalized)) {
    baseDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
    hasDate = true;
  } else if (/\b(hoy|today)\b/.test(normalized)) {
    baseDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 0, 0, 0);
    hasDate = true;
  }

  // ISO date YYYY-MM-DD
  if (!baseDate) {
    const isoMatch = /\b(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/.exec(normalized);
    if (isoMatch?.[1] && isoMatch[2] && isoMatch[3]) {
      baseDate = new Date(
        Number.parseInt(isoMatch[1], 10),
        Number.parseInt(isoMatch[2], 10) - 1,
        Number.parseInt(isoMatch[3], 10),
        9,
        0,
        0,
        0,
      );
      hasDate = true;
    }
  }

  // DD/MM or DD/MM/YYYY
  if (!baseDate) {
    const slashMatch = /\b(0?[1-9]|[12]\d|3[01])\/(0?[1-9]|1[0-2])(?:\/(\d{4}))?\b/.exec(
      normalized,
    );
    if (slashMatch?.[1] && slashMatch[2]) {
      const year = slashMatch[3] ? Number.parseInt(slashMatch[3], 10) : now.getFullYear();
      const month = Number.parseInt(slashMatch[2], 10) - 1;
      const day = Number.parseInt(slashMatch[1], 10);
      baseDate = new Date(year, month, day, 9, 0, 0, 0);
      hasDate = true;
    }
  }

  // "12 de mayo" or "may 12"
  if (!baseDate) {
    const esMonthMatch =
      /\b([1-2]?\d|3[01])\s+de\s+(enero|ene|febrero|feb|marzo|mar|abril|abr|mayo|may|junio|jun|julio|jul|agosto|ago|septiembre|sep|octubre|oct|noviembre|nov|diciembre|dic)\b/.exec(
        normalized,
      );
    if (esMonthMatch?.[1] && esMonthMatch[2]) {
      const monthIndex = SPANISH_MONTHS[esMonthMatch[2]];
      if (monthIndex !== undefined) {
        baseDate = new Date(now.getFullYear(), monthIndex, Number.parseInt(esMonthMatch[1], 10), 9);
        hasDate = true;
      }
    }
  }

  if (!baseDate) {
    const enMonthMatch =
      /\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sep|october|oct|november|nov|december|dec)\s+([1-2]?\d|3[01])\b/.exec(
        normalized,
      );
    if (enMonthMatch?.[1] && enMonthMatch[2]) {
      const monthIndex = ENGLISH_MONTHS[enMonthMatch[1]];
      if (monthIndex !== undefined) {
        baseDate = new Date(now.getFullYear(), monthIndex, Number.parseInt(enMonthMatch[2], 10), 9);
        hasDate = true;
      }
    }
  }

  // Weekdays (Spanish & English)
  if (!baseDate) {
    for (const [name, dayNum] of Object.entries(SPANISH_WEEKDAYS)) {
      if (new RegExp(`\\b${name}\\b`).test(normalized)) {
        baseDate = nextWeekdayDate(now, dayNum);
        hasDate = true;
        break;
      }
    }
  }

  if (!baseDate) {
    for (const [name, dayNum] of Object.entries(ENGLISH_WEEKDAYS)) {
      if (new RegExp(`\\b${name}\\b`).test(normalized)) {
        baseDate = nextWeekdayDate(now, dayNum);
        hasDate = true;
        break;
      }
    }
  }

  if (!hasDate && !timeSpec) {
    return null;
  }

  const startDate = baseDate
    ? new Date(baseDate.getTime())
    : new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0, 0);

  if (timeSpec) {
    startDate.setHours(timeSpec.hours, timeSpec.minutes, 0, 0);
  }

  const endDate = new Date(startDate.getTime());
  if (timeSpec?.endHours !== undefined && timeSpec.endMinutes !== undefined) {
    endDate.setHours(timeSpec.endHours, timeSpec.endMinutes, 0, 0);
    if (endDate.getTime() <= startDate.getTime()) {
      endDate.setTime(startDate.getTime() + 60 * 60 * 1000);
    }
  } else {
    endDate.setTime(startDate.getTime() + 60 * 60 * 1000);
  }

  return {
    hasDate,
    hasTime: timeSpec !== null,
    startDate,
    endDate,
  };
}

function extractLocation(line: string): string | null {
  const match =
    /\b(?:en\s+(?:la\s+|el\s+)?|at\s+(?:the\s+)?|via\s+)([A-ZÁÉÍÓÚÑ][\wáéíóúñÁÉÍÓÚÑ\s-]{2,36})/.exec(
      line,
    );
  const candidate = match?.[1]?.trim();
  if (!candidate) {
    return null;
  }
  const normalized = stripDiacritics(candidate).toLowerCase();
  if (
    normalized === 'mente' ||
    normalized === 'la manana' ||
    normalized === 'la tarde' ||
    normalized === 'la noche'
  ) {
    return null;
  }
  return candidate.slice(0, 240);
}

function cleanProposalTitle(rawQuote: string): string {
  let title = rawQuote
    .replace(EXPLICIT_TASK_PREFIX_PATTERN, '')
    .replace(/^(?:en\s+mente|keep\s+in\s+mind|idea|ideas|thought)\s*[:\-–]\s*/i, '')
    .replace(/#[\p{L}\p{N}_-]+/gu, '')
    .replace(/\s*\((?:urgente|alta|baja|media|urgent|high|low|p[1-3])\)\s*/gi, ' ')
    .replace(/\s*\[(?:urgente|alta|baja|media|urgent|high|low|p[1-3])\]\s*/gi, ' ')
    .replace(
      /\s*[-–—,:]\s*(?:urgente|prioridad\s+(?:alta|baja|media)|urgent|high\s+priority|low\s+priority)\s*$/i,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim();

  if (title.length === 0) {
    title = rawQuote;
  }
  return clampTitle(capitalizeSentence(title));
}

function extractFirstWord(quote: string): string {
  const withoutPrefix = quote.replace(EXPLICIT_TASK_PREFIX_PATTERN, '').trim();
  return stripDiacritics(withoutPrefix.split(/\s+/)[0] ?? '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
}

function startsWithActionVerb(quote: string): boolean {
  const firstWord = extractFirstWord(quote);
  if (firstWord.length < 2) {
    return false;
  }
  return ACTION_VERBS_ES.has(firstWord) || ACTION_VERBS_EN.has(firstWord);
}

function startsWithSchedulingVerb(quote: string): boolean {
  const firstWord = extractFirstWord(quote);
  return firstWord.length >= 2 && SCHEDULING_VERBS.has(firstWord);
}

function computeTokenJaccard(a: string, b: string): number {
  const tokensA = new Set(a.split(' ').filter((tok) => tok.length > 1));
  const tokensB = new Set(b.split(' ').filter((tok) => tok.length > 1));
  if (tokensA.size === 0 || tokensB.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) {
      intersection += 1;
    }
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function findMatchingExistingTask(
  title: string,
  sourceQuote: string,
  existingTasks: readonly WorkspaceTaskItem[],
): WorkspaceTaskItem | null {
  const normTitle = normalizeForMatch(title);
  const normQuote = normalizeForMatch(sourceQuote);

  for (const existing of existingTasks) {
    if (existing.archived) {
      continue;
    }
    const existingNormTitle = normalizeForMatch(existing.title);
    if (existingNormTitle.length === 0) {
      continue;
    }

    if (existingNormTitle === normTitle || existingNormTitle === normQuote) {
      return existing;
    }

    if (existing.sourceQuote) {
      const existingNormQuote = normalizeForMatch(existing.sourceQuote);
      if (existingNormQuote.length > 0 && existingNormQuote === normQuote) {
        return existing;
      }
    }

    if (
      normTitle.length >= 10 &&
      existingNormTitle.length >= 10 &&
      (existingNormTitle.includes(normTitle) || normTitle.includes(existingNormTitle))
    ) {
      return existing;
    }

    if (computeTokenJaccard(normTitle, existingNormTitle) >= 0.72) {
      return existing;
    }
  }

  return null;
}

function extractTagsFromMarkdown(markdown: string, locale: SupportedLocale): ProposedTag[] {
  const tags: ProposedTag[] = [];
  const seenSlugs = new Set<string>();

  const hashtagMatches = markdown.matchAll(/(?:^|\s)#([\p{L}\p{N}_-]{2,32})/gu);
  for (const match of hashtagMatches) {
    const rawName = match[1]?.trim();
    if (!rawName) {
      continue;
    }
    const slug = normalizeTagSlug(rawName);
    if (!slug || seenSlugs.has(slug)) {
      continue;
    }
    seenSlugs.add(slug);
    tags.push({
      type: 'tag',
      name: capitalizeSentence(rawName).slice(0, TAG_SLUG_MAX_LENGTH),
      slug,
      sourceQuote: `#${rawName}`,
      confidence: 0.94,
      reconciliationAction: 'create',
    });
    if (tags.length >= 5) {
      return tags;
    }
  }

  if (tags.length === 0) {
    const normalizedDoc = stripDiacritics(markdown);
    for (const rule of TOPIC_TAG_RULES) {
      const match = rule.pattern.exec(normalizedDoc);
      if (match && !seenSlugs.has(rule.slug)) {
        seenSlugs.add(rule.slug);
        tags.push({
          type: 'tag',
          name: locale === 'en' ? rule.nameEn : rule.nameEs,
          slug: rule.slug,
          sourceQuote: cleanQuote(match[0]) || rule.slug,
          confidence: 0.76,
          reconciliationAction: 'create',
        });
      }
      if (tags.length >= 3) {
        break;
      }
    }
  }

  return tags;
}

interface ParsedSourceLine {
  readonly raw: string;
  readonly indent: number;
  readonly isHeading: boolean;
  readonly isBullet: boolean;
  readonly isCompletedCheckbox: boolean;
  readonly isNumbered: boolean;
  readonly quote: string;
}

function parseMarkdownLines(markdown: string): ParsedSourceLine[] {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const rawLines = normalized.split('\n');
  const parsed: ParsedSourceLine[] = [];

  for (const raw of rawLines) {
    if (raw.trim().length === 0) {
      continue;
    }
    const indentMatch = /^(\s*)/.exec(raw);
    const indent = indentMatch?.[1]?.replace(/\t/g, '  ').length ?? 0;
    const trimmed = raw.trim();
    const isHeading = /^#{1,6}\s+/.test(trimmed);
    const isCompletedCheckbox = /^[-*•]\s+\[[xX]\]\s+/.test(trimmed);
    const isBullet = /^[-*•]\s+/.test(trimmed);
    const isNumbered = /^\d+[.)]\s+/.test(trimmed);
    const quote = cleanQuote(trimmed);
    if (quote.length === 0) {
      continue;
    }
    parsed.push({
      raw,
      indent,
      isHeading,
      isBullet,
      isCompletedCheckbox,
      isNumbered,
      quote,
    });
  }

  return parsed;
}

/**
 * Deterministic bilingual (ES/EN) heuristic extractor that produces a strictly
 * schema-valid `AiExtractionOutput` with `sourceQuote` linkage and diff-aware
 * reconciliation against `existingTasks`.
 */
export function extractLocalHeuristic(
  markdown: string,
  existingTasks: readonly WorkspaceTaskItem[] = [],
  locale: SupportedLocale = 'es',
  now: Date = new Date(),
): AiExtractionOutput {
  const trimmedDoc = markdown.trim();
  const detectedLanguage = detectLanguage(trimmedDoc, locale);

  if (trimmedDoc.length === 0) {
    return AiExtractionOutputSchema.parse({
      suggestedTitle: null,
      summary: null,
      detectedLanguage,
      tags: [],
      tasks: [],
      events: [],
      inMindItems: [],
    });
  }

  const lines = parseMarkdownLines(trimmedDoc);
  const firstLine = lines[0];
  const suggestedTitle = firstLine ? clampTitle(firstLine.quote, 240) : null;

  const tasks: ProposedTask[] = [];
  const events: ProposedEvent[] = [];
  const inMindItems: ProposedInMind[] = [];
  const seenNormalizedTitles = new Set<string>();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.isCompletedCheckbox) {
      continue;
    }

    // Skip top heading line unless it carries an explicit date/time or action prefix
    const normalizedQuote = stripDiacritics(line.quote);
    const parsedDt = parseDateTimeFromLine(line.quote, now);
    const hasExplicitPrefix = EXPLICIT_TASK_PREFIX_PATTERN.test(line.quote);
    const hasPrioritySignal =
      HIGH_PRIORITY_PATTERN.test(normalizedQuote) || LOW_PRIORITY_PATTERN.test(normalizedQuote);

    if (line.isHeading && !parsedDt && !hasExplicitPrefix && !hasPrioritySignal) {
      continue;
    }

    // Collect nested indented bullet children as subtasks for a parent bullet
    const nestedSubtasks: string[] = [];
    if (line.isBullet || line.isNumbered) {
      let nextIdx = i + 1;
      while (nextIdx < lines.length) {
        const candidate = lines[nextIdx];
        if (
          candidate &&
          (candidate.isBullet || candidate.isNumbered) &&
          candidate.indent >= line.indent + 2 &&
          !candidate.isCompletedCheckbox
        ) {
          const subTitle = cleanProposalTitle(candidate.quote);
          if (subTitle.length > 0 && nestedSubtasks.length < 20) {
            nestedSubtasks.push(subTitle);
          }
          nextIdx += 1;
        } else {
          break;
        }
      }
      if (nestedSubtasks.length > 0) {
        i = nextIdx - 1;
      }
    }

    const isEventCompoundHead = EVENT_COMPOUND_HEAD_PATTERN.test(normalizedQuote);
    const isEventSignal =
      isEventCompoundHead ||
      EVENT_SIGNAL_PATTERN.test(normalizedQuote) ||
      EVENT_SOCIAL_PATTERN.test(normalizedQuote);
    const isInMindSignal = IN_MIND_SIGNAL_PATTERN.test(normalizedQuote);
    const isActionVerb = startsWithActionVerb(line.quote);
    const isSchedulingVerb = startsWithSchedulingVerb(line.quote);
    const hasStructuredCue = line.isBullet || line.isNumbered || hasExplicitPrefix;
    const isNonSchedulingTaskVerb = isActionVerb && !isSchedulingVerb && !isEventCompoundHead;

    // 1. Classify calendar events (event signal + date/time, excluding task-verb errands)
    if (
      events.length < 20 &&
      parsedDt &&
      !hasExplicitPrefix &&
      !isNonSchedulingTaskVerb &&
      (isEventSignal || parsedDt.hasTime)
    ) {
      const title = cleanProposalTitle(line.quote);
      const normKey = `event:${normalizeForMatch(title)}`;
      if (!seenNormalizedTitles.has(normKey)) {
        seenNormalizedTitles.add(normKey);
        const location = extractLocation(line.quote);
        events.push({
          type: 'event',
          title,
          description: null,
          startAt: parsedDt.startDate.toISOString(),
          endAt: parsedDt.endDate.toISOString(),
          allDay: !parsedDt.hasTime,
          location,
          conflictDetected: false,
          suggestedAlternativeSlot: null,
          sourceQuote: line.quote.trim() || title,
          confidence: parsedDt.hasTime && isEventSignal ? 0.91 : 0.84,
          reconciliationAction: 'create',
        });
      }
      continue;
    }

    // 2. Classify "En mente" / soft reminders
    if (inMindItems.length < 20 && isInMindSignal && !parsedDt?.hasTime) {
      const title = cleanProposalTitle(line.quote);
      const normKey = `in_mind:${normalizeForMatch(title)}`;
      if (!seenNormalizedTitles.has(normKey)) {
        seenNormalizedTitles.add(normKey);
        const suggestedNudgeDays = /\b(algun\s+dia|someday|luego|later)\b/i.test(normalizedQuote)
          ? 7
          : 3;
        inMindItems.push({
          type: 'in_mind',
          title,
          context: line.quote !== title ? line.quote : null,
          suggestedNudgeDays,
          sourceQuote: line.quote.trim() || title,
          confidence: 0.78,
          reconciliationAction: 'create',
        });
      }
      continue;
    }

    // 3. Classify actionable tasks
    const qualifiesAsTask =
      hasStructuredCue ||
      isActionVerb ||
      parsedDt !== null ||
      hasPrioritySignal ||
      nestedSubtasks.length > 0;

    if (tasks.length < 30 && qualifiesAsTask) {
      const title = cleanProposalTitle(line.quote);
      if (title.length < 2) {
        continue;
      }
      const normKey = `task:${normalizeForMatch(title)}`;
      if (seenNormalizedTitles.has(normKey)) {
        continue;
      }
      seenNormalizedTitles.add(normKey);

      const priority = parsePriority(line.quote);
      const estimatedMinutes = parseEstimatedMinutes(line.quote);
      const matchedExisting = findMatchingExistingTask(title, line.quote, existingTasks);
      const confidence =
        hasStructuredCue && (isActionVerb || parsedDt !== null)
          ? 0.92
          : isActionVerb || hasExplicitPrefix
            ? 0.87
            : hasStructuredCue || parsedDt !== null
              ? 0.82
              : 0.76;

      tasks.push({
        type: 'task',
        title,
        description: null,
        priority,
        dueAt: parsedDt ? parsedDt.startDate.toISOString() : null,
        estimatedMinutes,
        ...(nestedSubtasks.length > 0 ? { subtasks: nestedSubtasks } : {}),
        sourceQuote: line.quote.trim() || title,
        confidence,
        reconciliationAction: matchedExisting ? 'noop' : 'create',
        ...(matchedExisting ? { targetEntityId: matchedExisting.id } : {}),
      });
    }
  }

  const tags = extractTagsFromMarkdown(trimmedDoc, locale);

  const summaryParts: string[] = [];
  if (tasks.length > 0) {
    summaryParts.push(
      locale === 'en'
        ? `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`
        : `${tasks.length} ${tasks.length === 1 ? 'tarea' : 'tareas'}`,
    );
  }
  if (events.length > 0) {
    summaryParts.push(
      locale === 'en'
        ? `${events.length} ${events.length === 1 ? 'event' : 'events'}`
        : `${events.length} ${events.length === 1 ? 'evento' : 'eventos'}`,
    );
  }
  if (inMindItems.length > 0) {
    summaryParts.push(
      locale === 'en' ? `${inMindItems.length} in mind` : `${inMindItems.length} en mente`,
    );
  }

  const summary =
    summaryParts.length > 0
      ? locale === 'en'
        ? `Extracted ${summaryParts.join(', ')} from this note`
        : `Se detectaron ${summaryParts.join(', ')} en esta nota`
      : null;

  return AiExtractionOutputSchema.parse({
    suggestedTitle,
    summary,
    detectedLanguage,
    tags,
    tasks,
    events,
    inMindItems,
  });
}

function buildCombinedNoteMarkdown(note: Pick<Note, 'title' | 'body' | 'transcript'>): string {
  const parts: string[] = [];
  const trimmedTitle = note.title?.trim() ?? '';
  const body = note.body ?? '';
  const transcript = note.transcript?.trim() ?? '';

  if (trimmedTitle.length > 0) {
    const firstNonEmpty = body
      .split(/\r?\n/)
      .map((line) => cleanQuote(line))
      .find((line) => line.length > 0);
    if (!firstNonEmpty || firstNonEmpty.toLowerCase() !== trimmedTitle.toLowerCase()) {
      parts.push(`# ${trimmedTitle}`);
    }
  }
  if (body.trim().length > 0) {
    parts.push(body);
  }
  if (transcript.length > 0) {
    parts.push(transcript);
  }
  return parts.join('\n');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function extractErrorMeta(payload: unknown): { code?: string; message?: string } {
  if (!isRecord(payload)) {
    return {};
  }
  if (isRecord(payload.error)) {
    return {
      code: typeof payload.error.code === 'string' ? payload.error.code : undefined,
      message: typeof payload.error.message === 'string' ? payload.error.message : undefined,
    };
  }
  return {
    code: typeof payload.code === 'string' ? payload.code : undefined,
    message: typeof payload.message === 'string' ? payload.message : undefined,
  };
}

const KNOWN_API_ERROR_CODES: ReadonlySet<ApiErrorCode> = new Set([
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'INSUFFICIENT_CREDITS',
  'STORAGE_QUOTA_EXCEEDED',
  'ATTACHMENT_LIMIT_EXCEEDED',
  'TURNSTILE_FAILED',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
]);

function resolveApiErrorCode(rawCode: string | undefined, status: number): ApiErrorCode {
  if (rawCode && KNOWN_API_ERROR_CODES.has(rawCode as ApiErrorCode)) {
    return rawCode as ApiErrorCode;
  }
  switch (status) {
    case 400:
      return 'VALIDATION_ERROR';
    case 401:
      return 'UNAUTHORIZED';
    case 402:
      return 'INSUFFICIENT_CREDITS';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 429:
      return 'RATE_LIMITED';
    default:
      return 'INTERNAL_ERROR';
  }
}

function formatRemoteAiErrorMessage(
  code: ApiErrorCode,
  status: number,
  serverMessage: string | undefined,
  locale: SupportedLocale,
): string {
  if (status === 0) {
    return locale === 'en'
      ? 'Could not reach the AI server. Check your connection and retry.'
      : 'No se pudo conectar con el servidor de IA. Verifica tu conexión e intenta de nuevo.';
  }
  if (code === 'UNAUTHORIZED' || status === 401) {
    return locale === 'en'
      ? 'Your session expired. Sign in again to run AI analysis.'
      : 'Tu sesión expiró. Vuelve a iniciar sesión para analizar con IA.';
  }
  if (code === 'NOT_FOUND' || status === 404) {
    return locale === 'en'
      ? 'This note is still syncing to the server. Try re-analyzing in a moment.'
      : 'La nota aún se está sincronizando con el servidor. Intenta re-analizar en un momento.';
  }
  if (code === 'RATE_LIMITED' || status === 429) {
    return locale === 'en'
      ? 'Too many AI requests right now. Wait a few seconds and retry.'
      : 'Demasiadas solicitudes de IA. Espera unos segundos e intenta de nuevo.';
  }
  if (code === 'FORBIDDEN' || status === 403) {
    return locale === 'en'
      ? 'AI request was rejected by the server. Reload and try again.'
      : 'El servidor rechazó la solicitud de IA. Recarga e intenta de nuevo.';
  }
  const cleanServerMessage = serverMessage?.trim() ?? '';
  if (cleanServerMessage.length > 0 && status >= 400 && status < 500) {
    return cleanServerMessage;
  }
  return locale === 'en'
    ? 'AI analysis failed on the server. Please try again.'
    : 'No se pudo completar el análisis con IA en el servidor. Intenta de nuevo.';
}

/**
 * Extracts structured proposals for a note.
 * Calls the authenticated remote `/v1/ai/extract` endpoint when online and signed in
 * (supporting single-origin deployments where `apiBaseUrl` is `""`), throws `AiQuotaError`
 * on HTTP 402 `INSUFFICIENT_CREDITS` and `AiRemoteError` on remote failures so server issues
 * are never masked behind `local-heuristic`. Reserves `extractLocalHeuristic` strictly for
 * offline or guest (unauthenticated) usage.
 */
export async function extractProposalsForNote(
  input: ExtractProposalsInput,
): Promise<ExtractProposalsResult> {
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

    const clientTasksSnapshot = existingTasks.slice(0, 60).map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority ?? 'medium',
      dueAt: serializeTaskDueAtIso(task),
      sourceQuote: task.sourceQuote ?? null,
    }));

    const response = await fetchAiWithTimeout(
      fetchFn,
      `${trimmedBaseUrl}/v1/ai/extract`,
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          noteId: input.note.id,
          timezone: input.timezone ?? resolveLocalTimezone(),
          locale,
          ...(input.forceReanalyze ? { forceReanalyze: true } : {}),
          ...(clientTasksSnapshot.length > 0 ? { clientTasks: clientTasksSnapshot } : {}),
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
      if (!meta.code || meta.code === 'INSUFFICIENT_CREDITS') {
        throw new AiQuotaError(
          meta.message ??
            (locale === 'en'
              ? 'No AI credits available for this extraction'
              : 'No quedan créditos de IA disponibles para esta extracción'),
        );
      }
    }

    if (!response.ok) {
      const meta = extractErrorMeta(payload);
      const errorCode = resolveApiErrorCode(meta.code, response.status);
      throw new AiRemoteError(
        errorCode,
        response.status,
        formatRemoteAiErrorMessage(errorCode, response.status, meta.message, locale),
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

    const rawOutput = 'output' in payload ? payload.output : payload;
    const parsed = AiExtractionOutputSchema.safeParse(rawOutput);
    if (!parsed.success) {
      throw new AiRemoteError(
        'INTERNAL_ERROR',
        response.status,
        locale === 'en'
          ? 'The AI response could not be validated. Please try again.'
          : 'No se pudo validar la respuesta de IA. Intenta de nuevo.',
      );
    }

    const extractionMeta = isRecord(payload.extraction) ? payload.extraction : null;
    const modelId =
      extractionMeta && typeof extractionMeta.modelId === 'string'
        ? extractionMeta.modelId
        : 'remote-ai';
    const inputTokens =
      extractionMeta && typeof extractionMeta.inputTokens === 'number'
        ? extractionMeta.inputTokens
        : null;
    const outputTokens =
      extractionMeta && typeof extractionMeta.outputTokens === 'number'
        ? extractionMeta.outputTokens
        : null;
    const creditsCharged =
      extractionMeta && typeof extractionMeta.creditsCharged === 'number'
        ? extractionMeta.creditsCharged
        : 1;
    const creditsRemaining =
      typeof payload.creditsRemaining === 'number' ? payload.creditsRemaining : null;
    const actionType: CreditActionType =
      payload.actionType === 'reconcile' ? 'reconcile' : 'text_extract';

    return {
      output: parsed.data,
      source: 'remote',
      modelId,
      inputTokens,
      outputTokens,
      creditsCharged,
      creditsRemaining,
      actionType,
    };
  }

  const combinedMarkdown = buildCombinedNoteMarkdown(input.note);
  const output = extractLocalHeuristic(combinedMarkdown, existingTasks, locale, input.now);

  return {
    output,
    source: 'local',
    modelId: 'local-heuristic',
    inputTokens: null,
    outputTokens: null,
    creditsCharged: 0,
    creditsRemaining: null,
    actionType: 'text_extract',
  };
}

function splitSelectionIntoSubtasks(selectedText: string, locale: SupportedLocale): string[] {
  const rawLines = selectedText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => cleanQuote(line))
    .filter((line) => line.length > 0);

  const candidates: string[] = [];

  for (const line of rawLines) {
    // Split compound sentences on semicolons, periods, or step connectors
    const segments = line
      .split(
        /\s*[;.]\s+|\s+(?:y\s+luego|despues|luego|tambien|and\s+then|then)\s+|,\s+(?=[a-záéíóúñ]{3,})/i,
      )
      .map((part) => cleanProposalTitle(part))
      .filter((part) => part.length >= 3);

    if (segments.length > 1) {
      candidates.push(...segments);
    } else {
      const cleaned = cleanProposalTitle(line);
      if (cleaned.length >= 2) {
        candidates.push(cleaned);
      }
    }
  }

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    const key = normalizeForMatch(item);
    if (key.length > 0 && !seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
    if (unique.length >= 8) {
      break;
    }
  }

  // If still a single monolithic item, split into 3 structured actionable steps
  if (unique.length <= 1) {
    const topic = unique[0] ?? cleanProposalTitle(selectedText);
    const shortTopic = topic.length > 72 ? `${topic.slice(0, 71).trimEnd()}…` : topic;
    if (locale === 'en') {
      return [
        `Define scope for ${shortTopic}`,
        `Complete draft for ${shortTopic}`,
        `Review and close ${shortTopic}`,
      ];
    }
    return [
      `Definir alcance de ${shortTopic}`,
      `Completar avance de ${shortTopic}`,
      `Revisar y cerrar ${shortTopic}`,
    ];
  }

  return unique;
}

function summarizeSelectedText(selectedText: string): string {
  const cleaned = cleanQuote(selectedText.replace(/\r?\n+/g, '. '));
  const sentences = cleaned
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (sentences.length <= 1) {
    return clampTitle(cleaned, 180);
  }

  const combined = `${sentences[0] ?? ''} ${sentences[1] ?? ''}`.trim();
  return clampTitle(combined, 220);
}

function clarifySelectedText(selectedText: string): string {
  const lines = selectedText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const isBullet = /^\s*[-*•]\s+/.test(line);
      const cleaned = cleanQuote(line)
        .replace(/\b(eh+|este+|bueno|o\s+sea|basically|kind\s+of|sort\s+of)\b,?\s*/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned.length === 0) {
        return '';
      }
      const formatted = capitalizeSentence(cleaned);
      return isBullet ? `- ${formatted}` : formatted;
    })
    .filter((line) => line.length > 0);

  return lines.join('\n');
}

/**
 * Executes a surgical quick action (`make_task`, `extract_subtasks`, `summarize`, `clarify`)
 * on a selected text passage. Uses remote `/v1/ai/quick-action` when authenticated & online
 * (supporting single-origin deployments where `apiBaseUrl` is `""`), throwing `AiQuotaError`
 * on 402 and `AiRemoteError` on remote failures. Runs deterministically locally only when
 * unauthenticated (guest) or offline.
 */
export async function runSelectionQuickAction(
  input: RunSelectionQuickActionInput,
): Promise<SelectionQuickActionResult> {
  const locale = input.locale ?? 'es';
  const sourceQuote = cleanQuote(input.selectedText);
  const now = input.now ?? new Date();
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

    const response = await fetchAiWithTimeout(
      fetchFn,
      `${trimmedBaseUrl}/v1/ai/quick-action`,
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          action: input.action,
          text: input.selectedText,
          ...(input.noteId ? { noteId: input.noteId } : {}),
          locale,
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
      if (!meta.code || meta.code === 'INSUFFICIENT_CREDITS') {
        throw new AiQuotaError(meta.message);
      }
    }

    if (!response.ok) {
      const meta = extractErrorMeta(payload);
      const errorCode = resolveApiErrorCode(meta.code, response.status);
      throw new AiRemoteError(
        errorCode,
        response.status,
        formatRemoteAiErrorMessage(errorCode, response.status, meta.message, locale),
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

    const resultBody = isRecord(payload.output)
      ? payload.output
      : isRecord(payload.result)
        ? payload.result
        : payload;
    const modelId = typeof payload.modelId === 'string' ? payload.modelId : 'remote-ai';
    const creditsCharged = typeof payload.creditsCharged === 'number' ? payload.creditsCharged : 1;
    const rawText =
      typeof resultBody.clarifiedText === 'string'
        ? resultBody.clarifiedText
        : typeof resultBody.text === 'string'
          ? resultBody.text
          : typeof resultBody.summary === 'string'
            ? resultBody.summary
            : undefined;

    return {
      action: input.action,
      source: 'remote',
      modelId,
      creditsCharged,
      sourceQuote: sourceQuote || input.selectedText.trim().slice(0, 500),
      task: isRecord(resultBody.task) ? (resultBody.task as ProposedTask) : undefined,
      subtasks: Array.isArray(resultBody.subtasks)
        ? resultBody.subtasks.filter((s): s is string => typeof s === 'string')
        : undefined,
      summary: typeof resultBody.summary === 'string' ? resultBody.summary : undefined,
      text: rawText,
    };
  }

  const safeQuote = sourceQuote || input.selectedText.trim().slice(0, 500) || 'Nota';

  switch (input.action) {
    case 'make_task': {
      const parsedDt = parseDateTimeFromLine(safeQuote, now);
      const task: ProposedTask = {
        type: 'task',
        title: cleanProposalTitle(safeQuote),
        description: null,
        priority: parsePriority(safeQuote),
        dueAt: parsedDt ? parsedDt.startDate.toISOString() : null,
        estimatedMinutes: parseEstimatedMinutes(safeQuote),
        sourceQuote: safeQuote,
        confidence: 0.92,
        reconciliationAction: 'create',
      };
      return {
        action: 'make_task',
        source: 'local',
        modelId: 'local-heuristic',
        creditsCharged: 0,
        sourceQuote: safeQuote,
        task,
      };
    }

    case 'extract_subtasks': {
      const subtasks = splitSelectionIntoSubtasks(input.selectedText, locale);
      const parsedDt = parseDateTimeFromLine(safeQuote, now);
      const firstLine = cleanQuote(input.selectedText.split(/\r?\n/)[0] ?? safeQuote);
      const task: ProposedTask = {
        type: 'task',
        title: cleanProposalTitle(firstLine || safeQuote),
        description: null,
        priority: parsePriority(safeQuote),
        dueAt: parsedDt ? parsedDt.startDate.toISOString() : null,
        estimatedMinutes: parseEstimatedMinutes(safeQuote),
        subtasks,
        sourceQuote: safeQuote,
        confidence: 0.88,
        reconciliationAction: 'create',
      };
      return {
        action: 'extract_subtasks',
        source: 'local',
        modelId: 'local-heuristic',
        creditsCharged: 0,
        sourceQuote: safeQuote,
        subtasks,
        task,
      };
    }

    case 'summarize': {
      const summary = summarizeSelectedText(input.selectedText);
      return {
        action: 'summarize',
        source: 'local',
        modelId: 'local-heuristic',
        creditsCharged: 0,
        sourceQuote: safeQuote,
        summary,
        text: summary,
      };
    }

    case 'clarify': {
      const clarified = clarifySelectedText(input.selectedText);
      return {
        action: 'clarify',
        source: 'local',
        modelId: 'local-heuristic',
        creditsCharged: 0,
        sourceQuote: safeQuote,
        text: clarified,
      };
    }
  }
}

/* ── StrictMode-safe localStorage AI activity log helpers ─────────── */

export function buildAiActivityStorageKey(userId: string): string {
  return `${AI_ACTIVITY_STORAGE_PREFIX}:${userId || 'local'}`;
}

function isValidActivityStatus(value: unknown): value is AiActivityStatus {
  return (
    value === 'queued' ||
    value === 'processing' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'refunded'
  );
}

function isValidCreditActionType(value: unknown): value is CreditActionType {
  return (
    value === 'text_extract' ||
    value === 'reconcile' ||
    value === 'voice_stt' ||
    value === 'image_vision' ||
    value === 'pdf_digital' ||
    value === 'pdf_scanned' ||
    value === 'refund' ||
    value === 'monthly_grant' ||
    value === 'topup'
  );
}

function sanitizeActivityEntry(raw: unknown): LocalAiActivityEntry | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.id !== 'string' ||
    typeof raw.noteId !== 'string' ||
    typeof raw.userId !== 'string'
  ) {
    return null;
  }
  const nowIso = new Date().toISOString();
  const mode = raw.mode === 'remote' || raw.mode === 'local' ? raw.mode : undefined;
  const quickAction =
    raw.quickAction === 'make_task' ||
    raw.quickAction === 'extract_subtasks' ||
    raw.quickAction === 'summarize' ||
    raw.quickAction === 'clarify'
      ? raw.quickAction
      : null;

  return {
    id: raw.id,
    noteId: raw.noteId,
    userId: raw.userId,
    actionType: isValidCreditActionType(raw.actionType) ? raw.actionType : 'text_extract',
    status: isValidActivityStatus(raw.status) ? raw.status : 'completed',
    creditsCharged:
      typeof raw.creditsCharged === 'number' && Number.isFinite(raw.creditsCharged)
        ? Math.max(0, Math.trunc(raw.creditsCharged))
        : 0,
    modelId: typeof raw.modelId === 'string' && raw.modelId.trim().length > 0 ? raw.modelId : null,
    inputTokens:
      typeof raw.inputTokens === 'number' && Number.isFinite(raw.inputTokens)
        ? Math.max(0, Math.trunc(raw.inputTokens))
        : null,
    outputTokens:
      typeof raw.outputTokens === 'number' && Number.isFinite(raw.outputTokens)
        ? Math.max(0, Math.trunc(raw.outputTokens))
        : null,
    itemsCreated:
      typeof raw.itemsCreated === 'number' && Number.isFinite(raw.itemsCreated)
        ? Math.max(0, Math.trunc(raw.itemsCreated))
        : 0,
    itemsUpdated:
      typeof raw.itemsUpdated === 'number' && Number.isFinite(raw.itemsUpdated)
        ? Math.max(0, Math.trunc(raw.itemsUpdated))
        : 0,
    itemsDismissed:
      typeof raw.itemsDismissed === 'number' && Number.isFinite(raw.itemsDismissed)
        ? Math.max(0, Math.trunc(raw.itemsDismissed))
        : 0,
    itemsAccepted:
      typeof raw.itemsAccepted === 'number' && Number.isFinite(raw.itemsAccepted)
        ? Math.max(0, Math.trunc(raw.itemsAccepted))
        : undefined,
    summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 500) : null,
    errorCode: typeof raw.errorCode === 'string' ? (raw.errorCode as ApiErrorCode) : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
    completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : null,
    mode,
    quickAction,
    label: typeof raw.label === 'string' ? raw.label : null,
  };
}

export function readLocalAiActivity(userId: string): LocalAiActivityEntry[] {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(buildAiActivityStorageKey(userId));
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seen = new Set<string>();
    const results: LocalAiActivityEntry[] = [];
    for (const entry of parsed) {
      const sanitized = sanitizeActivityEntry(entry);
      if (sanitized && !seen.has(sanitized.id)) {
        seen.add(sanitized.id);
        results.push(sanitized);
      }
    }
    return results;
  } catch {
    return [];
  }
}

export function appendLocalAiActivity(
  userId: string,
  entry: AppendLocalAiActivityInput,
): LocalAiActivityEntry[] {
  const nowIso = new Date().toISOString();
  const normalized: LocalAiActivityEntry = {
    id: entry.id ?? generateLocalId('ai-act'),
    noteId: entry.noteId,
    userId: entry.userId || userId || 'local',
    actionType: entry.actionType,
    status: entry.status,
    creditsCharged: Math.max(0, Math.trunc(entry.creditsCharged)),
    modelId: entry.modelId ?? null,
    inputTokens:
      typeof entry.inputTokens === 'number' && Number.isFinite(entry.inputTokens)
        ? Math.max(0, Math.trunc(entry.inputTokens))
        : null,
    outputTokens:
      typeof entry.outputTokens === 'number' && Number.isFinite(entry.outputTokens)
        ? Math.max(0, Math.trunc(entry.outputTokens))
        : null,
    itemsCreated: Math.max(0, Math.trunc(entry.itemsCreated)),
    itemsUpdated: Math.max(0, Math.trunc(entry.itemsUpdated ?? 0)),
    itemsDismissed: Math.max(0, Math.trunc(entry.itemsDismissed ?? 0)),
    itemsAccepted:
      entry.itemsAccepted !== undefined ? Math.max(0, Math.trunc(entry.itemsAccepted)) : undefined,
    summary: entry.summary ? entry.summary.slice(0, 500) : null,
    errorCode: entry.errorCode ?? null,
    createdAt: entry.createdAt ?? nowIso,
    completedAt: entry.completedAt === undefined ? nowIso : entry.completedAt,
    mode: entry.mode,
    quickAction: entry.quickAction ?? null,
    label: entry.label ?? null,
  };

  if (typeof window === 'undefined') {
    return [normalized];
  }

  const key = buildAiActivityStorageKey(userId);
  const current = readLocalAiActivity(userId);

  // Deduplicate by id (StrictMode-safe): replace existing entry if same id arrives twice
  const filtered = current.filter((item) => item.id !== normalized.id);
  const next = [normalized, ...filtered].slice(0, MAX_LOCAL_ACTIVITY_ENTRIES);

  try {
    window.localStorage.setItem(key, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(AI_ACTIVITY_SYNC_EVENT, { detail: { key } }));
  } catch {
    // Ignore storage write errors in restricted browsing modes.
  }

  return next;
}

export const AI_ACTIVITY_EVENTS = {
  SYNC_EVENT: AI_ACTIVITY_SYNC_EVENT,
  STORAGE_PREFIX: AI_ACTIVITY_STORAGE_PREFIX,
} as const;

function findLocalMatchingTask(
  query: string,
  tasks: readonly WorkspaceTaskItem[],
): WorkspaceTaskItem | null {
  const normQuery = normalizeForMatch(query);
  if (normQuery.length === 0 || tasks.length === 0) {
    return null;
  }
  const queryWords = new Set(normQuery.split(' ').filter((word) => word.length >= 3));
  let bestTask: WorkspaceTaskItem | null = null;
  let bestScore = 0;

  for (const task of tasks) {
    const haystack = normalizeForMatch(`${task.title} ${task.sourceQuote ?? ''}`);
    let score = 0;
    for (const word of haystack.split(' ')) {
      if (word.length >= 3 && queryWords.has(word)) {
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

function runLocalNoteFeedback(
  instruction: string,
  existingTasks: readonly WorkspaceTaskItem[],
  locale: SupportedLocale,
  now?: Date,
): NoteFeedbackOutput {
  const clean = instruction.trim();
  const lower = clean.toLowerCase();
  const referenceNow = now ?? new Date();
  const matched = findLocalMatchingTask(clean, existingTasks);
  const extracted = extractLocalHeuristic(clean, [], locale, referenceNow);

  const wantsArchive = /\b(archiva|quita|elimina|borra|descarta|remove|archive|drop)\b/iu.test(
    lower,
  );
  const wantsComplete = /\b(completa|hecha|termina|complete|done|finish)\b/iu.test(lower);
  const wantsHigh = /\b(urgente|alta|prioridad alta|asap|urgent|high)\b/iu.test(lower);
  const wantsLow = /\b(baja|sin prisa|low)\b/iu.test(lower);
  const wantsCreate = /\b(agrega|añade|crea|nueva tarea|add|create|new task)\b/iu.test(lower);
  const firstDueAt = extracted.tasks[0]?.dueAt ?? null;

  if (wantsArchive && matched) {
    return NoteFeedbackOutputSchema.parse({
      reply: locale === 'en' ? `Archived "${matched.title}".` : `Se archivó «${matched.title}».`,
      tasksToCreate: [],
      tasksToUpdate: [],
      taskIdsToArchive: [matched.id],
      eventsToCreate: [],
      inMindToCreate: [],
    });
  }

  if (matched && !wantsCreate && (wantsComplete || wantsHigh || wantsLow || firstDueAt !== null)) {
    return NoteFeedbackOutputSchema.parse({
      reply: locale === 'en' ? `Updated "${matched.title}".` : `Se actualizó «${matched.title}».`,
      tasksToCreate: [],
      tasksToUpdate: [
        {
          taskId: matched.id,
          ...(wantsComplete ? { status: 'done' as const } : {}),
          ...(wantsHigh
            ? { priority: 'high' as const }
            : wantsLow
              ? { priority: 'low' as const }
              : {}),
          ...(firstDueAt !== null ? { dueAt: firstDueAt } : {}),
        },
      ],
      taskIdsToArchive: [],
      eventsToCreate: [],
      inMindToCreate: [],
    });
  }

  if (extracted.events.length > 0) {
    return NoteFeedbackOutputSchema.parse({
      reply:
        locale === 'en'
          ? `Added event "${extracted.events[0]?.title ?? clean}".`
          : `Se añadió el evento «${extracted.events[0]?.title ?? clean}».`,
      tasksToCreate: [],
      tasksToUpdate: [],
      taskIdsToArchive: [],
      eventsToCreate: extracted.events,
      inMindToCreate: [],
    });
  }

  if (extracted.inMindItems.length > 0) {
    return NoteFeedbackOutputSchema.parse({
      reply:
        locale === 'en'
          ? `Saved "${extracted.inMindItems[0]?.title ?? clean}" in In mind.`
          : `Se guardó «${extracted.inMindItems[0]?.title ?? clean}» en En mente.`,
      tasksToCreate: [],
      tasksToUpdate: [],
      taskIdsToArchive: [],
      eventsToCreate: [],
      inMindToCreate: extracted.inMindItems,
    });
  }

  const cleanedTitle = clean
    .replace(
      /^(?:agrega|añade|crea|añadir|agregar|crear|add|create)\s+(?:una\s+)?(?:tarea\s*(?:para|de)?\s*)?/iu,
      '',
    )
    .trim();
  const taskTitle = (cleanedTitle.length >= 2 ? cleanedTitle : clean).slice(0, 200);
  const task: ProposedTask = extracted.tasks[0] ?? {
    type: 'task',
    title: taskTitle,
    description: null,
    priority: wantsHigh ? 'high' : wantsLow ? 'low' : 'medium',
    dueAt: firstDueAt,
    estimatedMinutes: null,
    sourceQuote: clean.slice(0, 500),
    confidence: 0.82,
    reconciliationAction: 'create',
  };

  return NoteFeedbackOutputSchema.parse({
    reply: locale === 'en' ? `Added "${task.title}".` : `Se añadió «${task.title}».`,
    tasksToCreate: [task],
    tasksToUpdate: [],
    taskIdsToArchive: [],
    eventsToCreate: [],
    inMindToCreate: [],
  });
}

export async function runNoteFeedbackForNote(
  input: RunNoteFeedbackInput,
): Promise<RunNoteFeedbackResult> {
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
      `${trimmedBaseUrl}/v1/ai/note-feedback`,
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          noteId: input.note.id,
          instruction: input.instruction.trim(),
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
        meta.message ??
          (locale === 'en'
            ? 'No AI credits available for this adjustment'
            : 'No quedan créditos de IA disponibles para este ajuste'),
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
      throw new AiRemoteError('INTERNAL_ERROR', response.status, 'Invalid AI feedback response');
    }

    const parsed = NoteFeedbackOutputSchema.safeParse(payload.output);
    if (!parsed.success) {
      throw new AiRemoteError('INTERNAL_ERROR', response.status, 'Invalid AI feedback payload');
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
    output: runLocalNoteFeedback(input.instruction, existingTasks, locale, input.now),
    source: 'local',
    modelId: 'local-heuristic',
    inputTokens: null,
    outputTokens: null,
    creditsCharged: 0,
    creditsRemaining: null,
  };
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
        meta.message ??
          (locale === 'en'
            ? 'No AI credits available for the assistant'
            : 'No quedan créditos de IA disponibles para el asistente'),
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
      throw new AiRemoteError('INTERNAL_ERROR', response.status, 'Invalid AI agent response');
    }

    const parsed = AgentTurnOutputSchema.safeParse(payload.output);
    if (!parsed.success) {
      throw new AiRemoteError('INTERNAL_ERROR', response.status, 'Invalid AI agent payload');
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
