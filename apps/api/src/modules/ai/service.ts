import {
  ATTACHMENT_LIMITS,
  type AgentTurnOutput,
  AgentTurnOutputSchema,
  type AiActivityEntry,
  AiActivityEntrySchema,
  type AiActivityStatus,
  type AiExtractionOutput,
  AiExtractionOutputSchema,
  type ApiErrorCode,
  CREDIT_WEIGHTS,
  type CreditActionType,
  type FreeBusySlot,
  IdSchema,
  type Locale,
  LocaleSchema,
  type NoteFeedbackOutput,
  NoteFeedbackOutputSchema,
  type ProposedEvent,
  type ProposedInMind,
  type ProposedTag,
  type ProposedTask,
  TagSlugSchema,
  TaskPrioritySchema,
  expandRecurrenceWindow,
  isRecurrenceRuleEndedBefore,
  normalizeTagSlug,
} from '@cedar/domain';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { createDb } from '../../db/client';
import {
  aiExtractions,
  calendarEvents,
  inMindItems,
  noteAttachments,
  noteTags,
  notes,
  tags,
  tasks,
  user as userTable,
} from '../../db/schema';
import type { AppEnv } from '../../env';
import { resolveAppEnv } from '../../middleware/security';
import { type BusyIntervalInput, mergeBusySlots } from '../calendar/service';
import { createCreditsService } from '../credits';
import {
  type AgentHistoryMessage,
  type AgentTurnProviderResult,
  type AgentTurnRequestContext,
  type AttachmentPromptContext,
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_PRIMARY_MODEL,
  type ExistingEventContext,
  type ExistingInMindContext,
  type ExistingTaskContext,
  type ExtractionProvider,
  type ExtractionProviderResult,
  type ExtractionRequestContext,
  LOCAL_HEURISTIC_MODEL_ID,
  type NoteFeedbackProviderResult,
  type NoteFeedbackRequestContext,
  OpenRouterExtractionProvider,
  type QuickActionOutput,
  QuickActionOutputSchema,
  type QuickActionProviderResult,
  type QuickActionRequestContext,
  type QuickActionType,
  QuickActionTypeSchema,
  heuristicAgentTurn,
  heuristicExtractFromText,
  heuristicNoteFeedback,
  heuristicQuickActionFromText,
  normalizeOpenRouterEndpointUrl,
} from './openrouter';

const DEFAULT_ACTIVITY_LIMIT = 20;
const MAX_ACTIVITY_LIMIT = 100;
const FREE_BUSY_HORIZON_DAYS = 7;
const BASE64_CHUNK_SIZE = 8_192;
const WHISPER_STT_MODEL = '@cf/openai/whisper-large-v3-turbo' as const;
const MAX_TRANSCRIPT_CHARS = 100_000;
const MAX_PDF_EXTRACTED_TEXT_CHARS = 24_000;

const ClientTaskSnapshotSchema = z.object({
  id: IdSchema,
  title: z.string().trim().min(1).max(200),
  status: z.string().trim().min(1).max(32).default('pending'),
  priority: TaskPrioritySchema.default('medium'),
  dueAt: z.string().trim().max(64).nullable().optional(),
  sourceQuote: z.string().trim().max(500).nullable().optional(),
});

export const ExtractNoteInputSchema = z.object({
  noteId: IdSchema,
  timezone: z.string().trim().min(1).max(64).optional(),
  locale: LocaleSchema.optional(),
  forceReanalyze: z.boolean().optional(),
  clientTasks: z.array(ClientTaskSnapshotSchema).max(60).optional(),
});
export type ExtractNoteInput = z.infer<typeof ExtractNoteInputSchema>;

export const QuickActionInputSchema = z.object({
  action: QuickActionTypeSchema,
  text: z.string().trim().min(1).max(20_000),
  noteId: IdSchema.optional(),
  locale: LocaleSchema.optional(),
});
export type QuickActionInput = z.infer<typeof QuickActionInputSchema>;

export const NoteFeedbackInputSchema = z.object({
  noteId: IdSchema,
  instruction: z.string().trim().min(1).max(1_000),
  timezone: z.string().trim().min(1).max(64).optional(),
  locale: LocaleSchema.optional(),
  clientTasks: z.array(ClientTaskSnapshotSchema).max(60).optional(),
});
export type NoteFeedbackInput = z.infer<typeof NoteFeedbackInputSchema>;

const AgentHistoryItemSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(2_000),
});

export const AgentTurnInputSchema = z.object({
  message: z.string().trim().min(1).max(2_000),
  history: z.array(AgentHistoryItemSchema).max(12).optional(),
  noteId: IdSchema.optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  locale: LocaleSchema.optional(),
  clientTasks: z.array(ClientTaskSnapshotSchema).max(60).optional(),
});
export type AgentTurnInput = z.infer<typeof AgentTurnInputSchema>;

export interface RunNoteFeedbackResult {
  output: NoteFeedbackOutput;
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  creditsCharged: number;
  creditsRemaining: number;
  extraction: AiActivityEntry;
}

export interface RunAgentTurnResult {
  output: AgentTurnOutput;
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  creditsCharged: number;
  creditsRemaining: number;
  extraction: AiActivityEntry | null;
}

export interface ListAiActivityOptions {
  noteId?: string;
  limit?: number;
}

export interface AiServiceDeps {
  provider?: ExtractionProvider;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
  openRouterEndpointUrl?: string;
  signal?: AbortSignal;
  waitUntil?: (promise: Promise<unknown>) => void;
  onNoteSync?: (syncSeq: number) => void;
}

export interface ExtractNoteWithAiResult {
  extraction: AiActivityEntry;
  output: AiExtractionOutput;
  creditsRemaining: number;
  actionType: CreditActionType;
}

export interface RunQuickActionResult {
  action: QuickActionType;
  output: QuickActionOutput;
  modelId: string;
  creditsCharged: number;
  creditsRemaining: number;
  extraction: AiActivityEntry | null;
}

export class AiServiceError extends Error {
  readonly code: ApiErrorCode;
  readonly status: ContentfulStatusCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ApiErrorCode,
    status: ContentfulStatusCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AiServiceError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

interface RawAiExtractionRow {
  id: string;
  note_id: string;
  user_id: string;
  action_type: CreditActionType;
  status: AiActivityStatus;
  credits_charged: number;
  model_id: string | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  items_created: number;
  items_updated: number;
  items_dismissed: number;
  summary: string | null;
  error_code: ApiErrorCode | null;
  created_at: string;
  completed_at: string | null;
}

export function calculateExtractionCredits(params: {
  isReconcile: boolean;
  imageCount: number;
  digitalPdfCount: number;
  unprocessedAudioMinutes?: number;
}): { requiredCredits: number; actionType: CreditActionType } {
  const baseCredits = params.isReconcile ? CREDIT_WEIGHTS.RECONCILE : CREDIT_WEIGHTS.TEXT_EXTRACT;
  const imageCount = Math.max(0, Math.trunc(params.imageCount));
  const pdfCount = Math.max(0, Math.trunc(params.digitalPdfCount));
  const rawAudioMinutes = params.unprocessedAudioMinutes ?? 0;
  const audioMinutes = Number.isFinite(rawAudioMinutes)
    ? Math.max(0, Math.trunc(rawAudioMinutes))
    : 0;
  const requiredCredits =
    baseCredits +
    imageCount * CREDIT_WEIGHTS.IMAGE_VISION +
    pdfCount * CREDIT_WEIGHTS.PDF_DIGITAL +
    audioMinutes * CREDIT_WEIGHTS.VOICE_PER_MINUTE;

  let actionType: CreditActionType = params.isReconcile ? 'reconcile' : 'text_extract';
  if (imageCount > 0) {
    actionType = 'image_vision';
  } else if (pdfCount > 0) {
    actionType = 'pdf_digital';
  } else if (audioMinutes > 0) {
    actionType = 'voice_stt';
  }

  return { requiredCredits, actionType };
}

const FALLBACK_AUDIO_BYTES_PER_SECOND = 16_000;
const MAX_PROMPT_BODY_CHARS = 32_000;
const MAX_PROMPT_TRANSCRIPT_CHARS = 32_000;
const MAX_PROMPT_PDF_CHARS = 24_000;

function calculateAudioAttachmentMinutes(
  durationSeconds: number | null,
  sizeBytes?: number | null,
): number {
  const safeSeconds =
    durationSeconds !== null && Number.isFinite(durationSeconds) && durationSeconds > 0
      ? durationSeconds
      : sizeBytes !== null && sizeBytes !== undefined && Number.isFinite(sizeBytes) && sizeBytes > 0
        ? Math.ceil(sizeBytes / FALLBACK_AUDIO_BYTES_PER_SECOND)
        : 0;
  return Math.max(1, Math.ceil(safeSeconds / 60));
}

function normalizeMatchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenJaccardSimilarity(a: string, b: string): number {
  const setA = new Set(a.split(' ').filter((token) => token.length > 1));
  const setB = new Set(b.split(' ').filter((token) => token.length > 1));
  if (setA.size === 0 || setB.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) {
      intersection += 1;
    }
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function findMatchingTask(
  proposed: ProposedTask,
  existingTasks: readonly ExistingTaskContext[],
): ExistingTaskContext | null {
  const proposedTitleKey = normalizeMatchText(proposed.title);
  const proposedQuoteKey = normalizeMatchText(proposed.sourceQuote);

  for (const existing of existingTasks) {
    const existingTitleKey = normalizeMatchText(existing.title);
    if (proposedTitleKey.length > 0 && existingTitleKey === proposedTitleKey) {
      return existing;
    }
    if (
      existing.sourceQuote !== null &&
      proposedQuoteKey.length > 0 &&
      normalizeMatchText(existing.sourceQuote) === proposedQuoteKey
    ) {
      return existing;
    }
    if (
      proposedTitleKey.length >= 6 &&
      existingTitleKey.length >= 6 &&
      tokenJaccardSimilarity(proposedTitleKey, existingTitleKey) >= 0.85
    ) {
      return existing;
    }
  }

  return null;
}

function findMatchingEvent(
  proposed: ProposedEvent,
  existingEvents: readonly ExistingEventContext[],
): ExistingEventContext | null {
  const proposedTitleKey = normalizeMatchText(proposed.title);
  const proposedStartMs = new Date(proposed.startAt).getTime();

  for (const existing of existingEvents) {
    const existingTitleKey = normalizeMatchText(existing.title);
    const existingStartMs = new Date(existing.startAt).getTime();
    const closeInTime =
      !Number.isNaN(proposedStartMs) &&
      !Number.isNaN(existingStartMs) &&
      Math.abs(proposedStartMs - existingStartMs) <= 15 * 60 * 1000;

    if (
      (proposedTitleKey.length > 0 && existingTitleKey === proposedTitleKey) ||
      (closeInTime && tokenJaccardSimilarity(proposedTitleKey, existingTitleKey) >= 0.7)
    ) {
      return existing;
    }
  }

  return null;
}

function findMatchingInMind(
  proposed: ProposedInMind,
  existingItems: readonly ExistingInMindContext[],
): ExistingInMindContext | null {
  const proposedTitleKey = normalizeMatchText(proposed.title);
  for (const existing of existingItems) {
    const existingTitleKey = normalizeMatchText(existing.title);
    if (
      (proposedTitleKey.length > 0 && existingTitleKey === proposedTitleKey) ||
      tokenJaccardSimilarity(proposedTitleKey, existingTitleKey) >= 0.85
    ) {
      return existing;
    }
  }
  return null;
}

function detectEventConflict(
  event: ProposedEvent,
  freeBusySlots: readonly FreeBusySlot[],
): { conflictDetected: boolean; suggestedAlternativeSlot: FreeBusySlot | null } {
  const eventStartMs = new Date(event.startAt).getTime();
  const eventEndMs = new Date(event.endAt).getTime();
  if (Number.isNaN(eventStartMs) || Number.isNaN(eventEndMs) || eventEndMs <= eventStartMs) {
    return {
      conflictDetected: event.conflictDetected,
      suggestedAlternativeSlot: event.suggestedAlternativeSlot ?? null,
    };
  }

  const durationMs = eventEndMs - eventStartMs;
  const sortedSlots = [...freeBusySlots]
    .map((slot) => ({
      slot,
      startMs: new Date(slot.startAt).getTime(),
      endMs: new Date(slot.endAt).getTime(),
    }))
    .filter((entry) => !Number.isNaN(entry.startMs) && !Number.isNaN(entry.endMs))
    .sort((a, b) => a.startMs - b.startMs);

  const overlaps = (startMs: number, endMs: number) =>
    sortedSlots.find((entry) => startMs < entry.endMs && endMs > entry.startMs);

  const conflicting = overlaps(eventStartMs, eventEndMs);
  if (!conflicting) {
    return {
      conflictDetected: event.conflictDetected,
      suggestedAlternativeSlot: event.suggestedAlternativeSlot ?? null,
    };
  }

  if (event.suggestedAlternativeSlot) {
    return {
      conflictDetected: true,
      suggestedAlternativeSlot: event.suggestedAlternativeSlot,
    };
  }

  let candidateStart = conflicting.endMs;
  for (let attempts = 0; attempts < sortedSlots.length + 1; attempts += 1) {
    const candidateEnd = candidateStart + durationMs;
    const blocking = overlaps(candidateStart, candidateEnd);
    if (!blocking) {
      return {
        conflictDetected: true,
        suggestedAlternativeSlot: {
          startAt: new Date(candidateStart).toISOString(),
          endAt: new Date(candidateEnd).toISOString(),
          source: 'internal',
        },
      };
    }
    candidateStart = blocking.endMs;
  }

  return { conflictDetected: true, suggestedAlternativeSlot: null };
}

/**
 * Reconciles AI-extracted proposals deterministically against existing user-owned
 * entities for the note, preventing duplicate creations, stripping invalid
 * cross-entity IDs, preserving `sourceQuote`, and enforcing calendar conflict checks.
 */
export function reconcileExtractionOutput(
  rawOutput: AiExtractionOutput,
  context: {
    existingTasks: readonly ExistingTaskContext[];
    existingEvents: readonly ExistingEventContext[];
    existingInMindItems: readonly ExistingInMindContext[];
    existingTagSlugs: readonly string[];
    freeBusySlots: readonly FreeBusySlot[];
  },
): AiExtractionOutput {
  const existingTaskMap = new Map(context.existingTasks.map((t) => [t.id, t]));
  const existingEventMap = new Map(context.existingEvents.map((e) => [e.id, e]));
  const existingInMindMap = new Map(context.existingInMindItems.map((m) => [m.id, m]));
  const existingTagSet = new Set(context.existingTagSlugs.map((slug) => normalizeTagSlug(slug)));

  const reconciledTasks: ProposedTask[] = [];
  const seenTaskKeys = new Set<string>();

  for (const task of rawOutput.tasks) {
    const dedupKey = normalizeMatchText(task.title);
    if (dedupKey.length === 0 || seenTaskKeys.has(dedupKey)) {
      continue;
    }
    seenTaskKeys.add(dedupKey);

    const validatedTarget =
      task.targetEntityId !== undefined && existingTaskMap.has(task.targetEntityId)
        ? existingTaskMap.get(task.targetEntityId)
        : undefined;

    if (validatedTarget) {
      reconciledTasks.push({
        ...task,
        targetEntityId: validatedTarget.id,
      });
      continue;
    }

    const matched = findMatchingTask(task, context.existingTasks);
    if (matched) {
      const priorityChanged = task.priority !== matched.priority;
      const dueChanged =
        task.dueAt !== undefined && task.dueAt !== null && task.dueAt !== matched.dueAt;
      const nextAction = priorityChanged || dueChanged ? 'update' : 'noop';
      reconciledTasks.push({
        ...task,
        reconciliationAction: nextAction,
        targetEntityId: matched.id,
      });
      continue;
    }

    const { targetEntityId: _ignoredId, ...withoutTarget } = task;
    reconciledTasks.push({
      ...withoutTarget,
      reconciliationAction: task.reconciliationAction === 'noop' ? 'noop' : 'create',
    });
  }

  const reconciledEvents: ProposedEvent[] = [];
  const seenEventKeys = new Set<string>();

  for (const event of rawOutput.events) {
    const dedupKey = `${normalizeMatchText(event.title)}|${event.startAt}`;
    if (seenEventKeys.has(dedupKey)) {
      continue;
    }
    seenEventKeys.add(dedupKey);

    const conflict = detectEventConflict(event, context.freeBusySlots);
    const enrichedEvent: ProposedEvent = {
      ...event,
      conflictDetected: conflict.conflictDetected,
      suggestedAlternativeSlot: conflict.suggestedAlternativeSlot,
    };

    const validatedTarget =
      enrichedEvent.targetEntityId !== undefined &&
      existingEventMap.has(enrichedEvent.targetEntityId)
        ? existingEventMap.get(enrichedEvent.targetEntityId)
        : undefined;

    if (validatedTarget) {
      reconciledEvents.push({
        ...enrichedEvent,
        targetEntityId: validatedTarget.id,
      });
      continue;
    }

    const matched = findMatchingEvent(enrichedEvent, context.existingEvents);
    if (matched) {
      const timeChanged =
        matched.startAt !== enrichedEvent.startAt || matched.endAt !== enrichedEvent.endAt;
      reconciledEvents.push({
        ...enrichedEvent,
        reconciliationAction: timeChanged ? 'update' : 'noop',
        targetEntityId: matched.id,
      });
      continue;
    }

    const { targetEntityId: _ignoredId, ...withoutTarget } = enrichedEvent;
    reconciledEvents.push({
      ...withoutTarget,
      reconciliationAction: enrichedEvent.reconciliationAction === 'noop' ? 'noop' : 'create',
    });
  }

  const reconciledInMind: ProposedInMind[] = [];
  const seenInMindKeys = new Set<string>();

  for (const item of rawOutput.inMindItems) {
    const dedupKey = normalizeMatchText(item.title);
    if (dedupKey.length === 0 || seenInMindKeys.has(dedupKey)) {
      continue;
    }
    seenInMindKeys.add(dedupKey);

    const validatedTarget =
      item.targetEntityId !== undefined && existingInMindMap.has(item.targetEntityId)
        ? existingInMindMap.get(item.targetEntityId)
        : undefined;

    if (validatedTarget) {
      reconciledInMind.push({
        ...item,
        targetEntityId: validatedTarget.id,
      });
      continue;
    }

    const matched = findMatchingInMind(item, context.existingInMindItems);
    if (matched) {
      reconciledInMind.push({
        ...item,
        reconciliationAction: 'noop',
        targetEntityId: matched.id,
      });
      continue;
    }

    const { targetEntityId: _ignoredId, ...withoutTarget } = item;
    reconciledInMind.push({
      ...withoutTarget,
      reconciliationAction: item.reconciliationAction === 'noop' ? 'noop' : 'create',
    });
  }

  const reconciledTags: ProposedTag[] = [];
  const seenTagSlugs = new Set<string>();

  for (const tag of rawOutput.tags) {
    const normalizedSlug = normalizeTagSlug(tag.slug || tag.name);
    if (
      normalizedSlug.length === 0 ||
      seenTagSlugs.has(normalizedSlug) ||
      !TagSlugSchema.safeParse(normalizedSlug).success
    ) {
      continue;
    }
    seenTagSlugs.add(normalizedSlug);

    const { targetEntityId: _ignoredId, ...withoutTarget } = tag;
    reconciledTags.push({
      ...withoutTarget,
      slug: normalizedSlug,
      reconciliationAction: existingTagSet.has(normalizedSlug) ? 'noop' : 'create',
    });
  }

  return AiExtractionOutputSchema.parse({
    ...rawOutput,
    tasks: reconciledTasks,
    events: reconciledEvents,
    inMindItems: reconciledInMind,
    tags: reconciledTags,
  });
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + BASE64_CHUNK_SIZE);
    let chunkStr = '';
    for (const byte of chunk) {
      chunkStr += String.fromCharCode(byte);
    }
    chunks.push(chunkStr);
  }
  return btoa(chunks.join(''));
}

async function loadAttachmentBytes(
  bucket: R2Bucket | undefined,
  r2Key: string,
  declaredSizeBytes: number,
  maxBytes: number,
  attachmentId: string,
  kind: 'audio' | 'pdf',
): Promise<Uint8Array> {
  if (!bucket) {
    throw new Error(`MEDIA_BUCKET is not configured for ${kind} attachment (${attachmentId})`);
  }
  if (declaredSizeBytes <= 0 || declaredSizeBytes > maxBytes) {
    throw new Error(
      `Invalid declared ${kind} size (${declaredSizeBytes}) for attachment (${attachmentId})`,
    );
  }
  const object = await bucket.get(r2Key);
  if (!object) {
    throw new Error(`Missing ${kind} object in R2 for attachment (${attachmentId})`);
  }
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    throw new Error(
      `Invalid ${kind} byte length (${bytes.byteLength}) for attachment (${attachmentId})`,
    );
  }
  return bytes;
}

function extractWhisperTranscript(response: unknown): string {
  if (response !== null && typeof response === 'object' && 'text' in response) {
    const rawText = (response as { text?: unknown }).text;
    if (typeof rawText === 'string') {
      return rawText.trim();
    }
  }
  return '';
}

function extractWhisperDurationSeconds(response: unknown): number | null {
  if (response !== null && typeof response === 'object' && 'transcription_info' in response) {
    const info = (response as { transcription_info?: unknown }).transcription_info;
    if (info !== null && typeof info === 'object' && 'duration' in info) {
      const duration = (info as { duration?: unknown }).duration;
      if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
        return Math.max(1, Math.round(duration));
      }
    }
  }
  return null;
}

function extractPdfMarkdown(
  results: ConversionResponse | readonly ConversionResponse[],
  attachmentId: string,
): string {
  const first = Array.isArray(results) ? results[0] : results;
  if (!first) {
    throw new Error(`Workers AI toMarkdown returned an empty result for PDF (${attachmentId})`);
  }
  if (first.format === 'error') {
    throw new Error(
      `Workers AI toMarkdown failed for PDF (${attachmentId}): ${first.error || 'unknown error'}`,
    );
  }
  return typeof first.data === 'string' ? first.data.trim() : '';
}

async function tryLoadImageDataUrl(
  bucket: R2Bucket | undefined,
  r2Key: string,
  mimeType: string,
  sizeBytes: number,
): Promise<string | undefined> {
  if (!bucket || sizeBytes <= 0 || sizeBytes > ATTACHMENT_LIMITS.MAX_IMAGE_BYTES) {
    return undefined;
  }
  try {
    const object = await bucket.get(r2Key);
    if (!object) {
      return undefined;
    }
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > ATTACHMENT_LIMITS.MAX_IMAGE_BYTES) {
      return undefined;
    }
    return `data:${mimeType};base64,${uint8ArrayToBase64(bytes)}`;
  } catch {
    return undefined;
  }
}

function resolveConfiguredModels(env: AppEnv): { primaryModel: string; fallbackModel: string } {
  return {
    primaryModel: env.AI_PRIMARY_MODEL?.trim() || DEFAULT_PRIMARY_MODEL,
    fallbackModel: env.AI_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_MODEL,
  };
}

function createLocalDevHeuristicProvider(getNow: () => Date): ExtractionProvider {
  return {
    async extract(context: ExtractionRequestContext): Promise<ExtractionProviderResult> {
      const output = heuristicExtractFromText(context.body, {
        title: context.title,
        transcript: context.transcript,
        existingTasks: context.existingTasks,
        existingTagSlugs: context.existingTagSlugs,
        locale: context.locale,
        now: getNow(),
      });
      return {
        output,
        modelId: LOCAL_HEURISTIC_MODEL_ID,
        inputTokens: null,
        outputTokens: null,
        estimatedCostUsd: 0,
        repaired: false,
      };
    },

    async runQuickAction(context: QuickActionRequestContext): Promise<QuickActionProviderResult> {
      const output = heuristicQuickActionFromText(context);
      return {
        output,
        modelId: LOCAL_HEURISTIC_MODEL_ID,
        inputTokens: null,
        outputTokens: null,
        estimatedCostUsd: 0,
        repaired: false,
      };
    },

    async runNoteFeedback(
      context: NoteFeedbackRequestContext,
    ): Promise<NoteFeedbackProviderResult> {
      const output = heuristicNoteFeedback(context);
      return {
        output,
        modelId: LOCAL_HEURISTIC_MODEL_ID,
        inputTokens: null,
        outputTokens: null,
        estimatedCostUsd: 0,
        repaired: false,
      };
    },

    async runAgentTurn(context: AgentTurnRequestContext): Promise<AgentTurnProviderResult> {
      const output = heuristicAgentTurn(context);
      return {
        output,
        modelId: LOCAL_HEURISTIC_MODEL_ID,
        inputTokens: null,
        outputTokens: null,
        estimatedCostUsd: 0,
        repaired: false,
      };
    },
  };
}

function resolveProvider(
  env: AppEnv,
  deps: AiServiceDeps | undefined,
  getNow: () => Date,
): { provider: ExtractionProvider; initialModelId: string } {
  const { primaryModel, fallbackModel } = resolveConfiguredModels(env);

  if (deps?.provider) {
    return { provider: deps.provider, initialModelId: primaryModel };
  }

  const apiKey = env.OPENROUTER_API_KEY?.trim() ?? '';
  if (apiKey.length > 0) {
    const explicitEndpoint = deps?.openRouterEndpointUrl?.trim() ?? '';
    const gatewayEndpoint = env.AI_GATEWAY_URL?.trim() ?? '';
    const endpointUrl =
      explicitEndpoint.length > 0
        ? explicitEndpoint
        : gatewayEndpoint.length > 0
          ? normalizeOpenRouterEndpointUrl(gatewayEndpoint)
          : undefined;

    return {
      provider: new OpenRouterExtractionProvider({
        apiKey,
        primaryModel,
        fallbackModel,
        endpointUrl,
        referer: env.WEB_URL,
        fetch: deps?.fetch,
      }),
      initialModelId: primaryModel,
    };
  }

  if (resolveAppEnv(env.APP_ENV) === 'production') {
    throw new AiServiceError(
      'INTERNAL_ERROR',
      500,
      'AI extraction provider is not configured in production',
    );
  }

  // Local dev fallback ONLY when OPENROUTER_API_KEY is absent
  return {
    provider: createLocalDevHeuristicProvider(getNow),
    initialModelId: LOCAL_HEURISTIC_MODEL_ID,
  };
}

function mapAiExtractionRow(row: RawAiExtractionRow): AiActivityEntry {
  const modelId =
    row.model_id !== null && row.model_id.trim().length > 0 ? row.model_id.trim() : null;
  const summary = row.summary !== null ? row.summary.slice(0, 500) : null;

  return AiActivityEntrySchema.parse({
    id: row.id,
    noteId: row.note_id,
    userId: row.user_id,
    actionType: row.action_type,
    status: row.status,
    creditsCharged: Number(row.credits_charged),
    modelId,
    inputTokens:
      row.input_tokens !== undefined && row.input_tokens !== null ? Number(row.input_tokens) : null,
    outputTokens:
      row.output_tokens !== undefined && row.output_tokens !== null
        ? Number(row.output_tokens)
        : null,
    itemsCreated: Number(row.items_created),
    itemsUpdated: Number(row.items_updated),
    itemsDismissed: Number(row.items_dismissed),
    summary,
    errorCode: row.error_code ?? null,
    createdAt: row.created_at,
    completedAt: row.completed_at ?? null,
  });
}

interface ExtractionFingerprintAttachment {
  id: string;
  kind: string;
  r2Key: string;
  sizeBytes: number;
  uploadStatus: string;
  updatedAt: string;
  extractedText: string | null;
}

function prepareBumpSyncCursor(
  d1: D1Database,
  userId: string,
  nowIso: string,
): D1PreparedStatement {
  return d1
    .prepare(
      `INSERT INTO user_sync_cursors (user_id, current_seq, updated_at)
       VALUES (?, 1, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         current_seq = user_sync_cursors.current_seq + 1,
         updated_at = excluded.updated_at
       RETURNING current_seq`,
    )
    .bind(userId, nowIso);
}

function notifyNoteSyncFromBatchResult(
  result: D1Result<unknown> | undefined,
  onNoteSync?: (syncSeq: number) => void,
): void {
  if (!onNoteSync) {
    return;
  }
  const row = result?.results[0] as { current_seq?: number } | undefined;
  const syncSeq = row ? Number(row.current_seq) : 0;
  if (Number.isFinite(syncSeq) && syncSeq > 0) {
    onNoteSync(syncSeq);
  }
}

async function computeExtractionInputHash(params: {
  title: string | null;
  body: string;
  transcript: string | null;
  attachments: readonly ExtractionFingerprintAttachment[];
  locale: Locale;
  mode?: string;
}): Promise<string> {
  const normalizedAttachments = [...params.attachments]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((att) => ({
      id: att.id,
      kind: att.kind,
      r2Key: att.r2Key,
      sizeBytes: att.sizeBytes,
      uploadStatus: att.uploadStatus,
      updatedAt: att.updatedAt,
      extractedText: att.extractedText ?? '',
    }));

  const canonical = JSON.stringify({
    v: 1,
    mode: params.mode ?? 'extract',
    locale: params.locale,
    title: params.title ?? '',
    body: params.body,
    transcript: params.transcript ?? '',
    attachments: normalizedAttachments,
  });

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function parseStoredExtractionEnvelope(rawOutputJson: string | null): {
  inputHash: string;
  output: AiExtractionOutput;
} | null {
  if (!rawOutputJson) {
    return null;
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawOutputJson);
  } catch {
    return null;
  }
  if (typeof parsedJson !== 'object' || parsedJson === null || Array.isArray(parsedJson)) {
    return null;
  }
  const inputHash = (parsedJson as Record<string, unknown>)._inputHash;
  if (typeof inputHash !== 'string' || inputHash.length === 0) {
    return null;
  }
  const validated = AiExtractionOutputSchema.safeParse(parsedJson);
  if (!validated.success) {
    return null;
  }
  return { inputHash, output: validated.data };
}

function countReconciliationTotals(output: AiExtractionOutput): {
  itemsCreated: number;
  itemsUpdated: number;
} {
  const allItems = [...output.tasks, ...output.events, ...output.inMindItems, ...output.tags];
  let itemsCreated = 0;
  let itemsUpdated = 0;
  for (const item of allItems) {
    if (item.reconciliationAction === 'create') {
      itemsCreated += 1;
    } else if (item.reconciliationAction === 'update') {
      itemsUpdated += 1;
    }
  }
  return { itemsCreated, itemsUpdated };
}

export async function extractNoteWithAi(
  env: AppEnv,
  userId: string,
  rawInput: ExtractNoteInput,
  deps?: AiServiceDeps,
): Promise<ExtractNoteWithAiResult> {
  const parsed = ExtractNoteInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AiServiceError('VALIDATION_ERROR', 400, 'Invalid AI extraction request payload', {
      issues: parsed.error.flatten().fieldErrors,
    });
  }
  const input = parsed.data;
  const getNow = deps?.now ?? (() => new Date());
  const now = getNow();
  const nowIso = now.toISOString();
  const db = createDb(env.DB);

  // 1. Load user's note strictly scoped by userId
  const [noteRow] = await db
    .select()
    .from(notes)
    .where(and(eq(notes.id, input.noteId), eq(notes.userId, userId), isNull(notes.deletedAt)))
    .limit(1);

  if (!noteRow) {
    throw new AiServiceError('NOT_FOUND', 404, 'Note not found');
  }

  // 2. Load user prefs, linked existing items, attachments, tags, prior extractions, and 7-day free/busy
  const horizonIso = new Date(
    now.getTime() + FREE_BUSY_HORIZON_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  const [
    userRows,
    existingTaskRows,
    existingEventRows,
    existingInMindRows,
    attachmentRows,
    noteTagRows,
    userTagRows,
    priorCompletedRows,
    upcomingBusyRows,
  ] = await Promise.all([
    db
      .select({ locale: userTable.locale, timezone: userTable.timezone })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1),
    db
      .select({
        id: tasks.id,
        title: tasks.title,
        status: tasks.status,
        priority: tasks.priority,
        dueAt: tasks.dueAt,
        sourceQuote: tasks.sourceQuote,
      })
      .from(tasks)
      .where(
        and(eq(tasks.userId, userId), eq(tasks.sourceNoteId, noteRow.id), isNull(tasks.deletedAt)),
      )
      .orderBy(asc(tasks.createdAt))
      .limit(100),
    db
      .select({
        id: calendarEvents.id,
        title: calendarEvents.title,
        startAt: calendarEvents.startAt,
        endAt: calendarEvents.endAt,
        sourceQuote: calendarEvents.sourceQuote,
      })
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.userId, userId),
          eq(calendarEvents.sourceNoteId, noteRow.id),
          isNull(calendarEvents.deletedAt),
        ),
      )
      .orderBy(asc(calendarEvents.startAt))
      .limit(50),
    db
      .select({
        id: inMindItems.id,
        title: inMindItems.title,
        status: inMindItems.status,
        sourceQuote: inMindItems.sourceQuote,
      })
      .from(inMindItems)
      .where(
        and(
          eq(inMindItems.userId, userId),
          eq(inMindItems.sourceNoteId, noteRow.id),
          isNull(inMindItems.deletedAt),
        ),
      )
      .orderBy(asc(inMindItems.createdAt))
      .limit(50),
    db
      .select()
      .from(noteAttachments)
      .where(
        and(
          eq(noteAttachments.userId, userId),
          eq(noteAttachments.noteId, noteRow.id),
          isNull(noteAttachments.deletedAt),
          inArray(noteAttachments.uploadStatus, ['uploaded', 'processed']),
        ),
      )
      .orderBy(asc(noteAttachments.createdAt))
      .limit(10),
    db
      .select({ slug: tags.slug })
      .from(noteTags)
      .innerJoin(tags, eq(tags.id, noteTags.tagId))
      .where(
        and(
          eq(noteTags.userId, userId),
          eq(tags.userId, userId),
          eq(noteTags.noteId, noteRow.id),
          isNull(tags.deletedAt),
        ),
      )
      .orderBy(asc(tags.slug))
      .limit(20),
    db
      .select({ slug: tags.slug })
      .from(tags)
      .where(and(eq(tags.userId, userId), isNull(tags.deletedAt)))
      .orderBy(asc(tags.slug))
      .limit(30),
    db
      .select()
      .from(aiExtractions)
      .where(
        and(
          eq(aiExtractions.userId, userId),
          eq(aiExtractions.noteId, noteRow.id),
          eq(aiExtractions.status, 'completed'),
        ),
      )
      .orderBy(desc(aiExtractions.completedAt), desc(aiExtractions.createdAt))
      .limit(10),
    db
      .select({
        startAt: calendarEvents.startAt,
        endAt: calendarEvents.endAt,
        providerId: calendarEvents.providerId,
        connectionId: calendarEvents.connectionId,
        recurrenceRule: calendarEvents.recurrenceRule,
        timezone: calendarEvents.timezone,
        allDay: calendarEvents.allDay,
      })
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.userId, userId),
          isNull(calendarEvents.deletedAt),
          inArray(calendarEvents.status, ['confirmed', 'proposed']),
          or(gt(calendarEvents.endAt, nowIso), isNotNull(calendarEvents.recurrenceRule)),
          lt(calendarEvents.startAt, horizonIso),
        ),
      )
      .orderBy(asc(calendarEvents.startAt))
      .limit(200),
  ]);

  const userRow = userRows[0];
  const locale: Locale = input.locale ?? userRow?.locale ?? 'es';
  const timezone = input.timezone ?? userRow?.timezone ?? 'UTC';

  const imageAttachments = attachmentRows.filter((att) => att.kind === 'image');
  const hasExistingTranscript = (noteRow.transcript?.trim().length ?? 0) > 0;
  const hasWorkersAiRun = env.AI !== undefined && typeof env.AI.run === 'function';
  const hasWorkersAiToMarkdown = env.AI !== undefined && typeof env.AI.toMarkdown === 'function';
  const unprocessedPdfAttachments = hasWorkersAiToMarkdown
    ? attachmentRows.filter(
        (att) =>
          att.kind === 'pdf' &&
          att.uploadStatus === 'uploaded' &&
          (att.extractedText?.trim().length ?? 0) === 0,
      )
    : [];
  const unprocessedAudioAttachments =
    !hasExistingTranscript && hasWorkersAiRun
      ? attachmentRows.filter((att) => att.kind === 'audio' && att.uploadStatus === 'uploaded')
      : [];
  const unprocessedAudioMinutes = unprocessedAudioAttachments.reduce(
    (sum, att) => sum + calculateAudioAttachmentMinutes(att.durationSeconds, att.sizeBytes),
    0,
  );
  const isReconcile =
    Boolean(input.forceReanalyze) ||
    existingTaskRows.length > 0 ||
    existingEventRows.length > 0 ||
    existingInMindRows.length > 0 ||
    priorCompletedRows.length > 0;

  const { requiredCredits, actionType } = calculateExtractionCredits({
    isReconcile,
    imageCount: imageAttachments.length,
    digitalPdfCount: unprocessedPdfAttachments.length,
    unprocessedAudioMinutes,
  });

  const { provider, initialModelId } = resolveProvider(env, deps, getNow);
  const creditsService = createCreditsService(env.DB);

  // 2b. 0-credit unchanged-note guard: when not force-reanalyzing and note + attachments
  // match the latest completed extraction fingerprint, return the cached result without billing.
  if (input.forceReanalyze !== true && priorCompletedRows.length > 0) {
    const currentInputHash = await computeExtractionInputHash({
      title: noteRow.title,
      body: noteRow.body,
      transcript: noteRow.transcript,
      attachments: attachmentRows,
      locale,
      mode: 'extract',
    });

    for (const priorRow of priorCompletedRows) {
      const envelope = parseStoredExtractionEnvelope(priorRow.rawOutputJson);
      if (!envelope) {
        continue;
      }
      if (envelope.inputHash === currentInputHash) {
        const creditSummary = await creditsService.getCreditSummary(userId, now);
        const cachedExtraction = AiActivityEntrySchema.parse({
          id: priorRow.id,
          noteId: priorRow.noteId,
          userId: priorRow.userId,
          actionType: priorRow.actionType,
          status: 'completed',
          creditsCharged: 0,
          modelId:
            priorRow.modelId !== null && priorRow.modelId.trim().length > 0
              ? priorRow.modelId.trim()
              : null,
          inputTokens: priorRow.inputTokens ?? null,
          outputTokens: priorRow.outputTokens ?? null,
          itemsCreated: Number(priorRow.itemsCreated),
          itemsUpdated: Number(priorRow.itemsUpdated),
          itemsDismissed: Number(priorRow.itemsDismissed),
          summary: priorRow.summary !== null ? priorRow.summary.slice(0, 500) : null,
          errorCode: null,
          createdAt: priorRow.createdAt,
          completedAt: priorRow.completedAt ?? null,
        });

        return {
          extraction: cachedExtraction,
          output: envelope.output,
          creditsRemaining: creditSummary.totalRemaining,
          actionType: priorRow.actionType,
        };
      }
      // Compare only against the most recent completed note extraction.
      break;
    }
  }

  if (deps?.signal?.aborted) {
    throw new AiServiceError('INTERNAL_ERROR', 503, 'AI extraction request aborted');
  }

  // 3. Reserve credits atomically before calling any AI provider
  const reservation = await creditsService.reserveCredits({
    userId,
    actionType,
    requiredCredits,
    noteId: noteRow.id,
    modelId: initialModelId,
    now,
  });

  if (!reservation.ok) {
    // Mark note quota_blocked without touching note body/title/transcript
    const quotaBatch = await env.DB.batch([
      prepareBumpSyncCursor(env.DB, userId, nowIso),
      env.DB.prepare(
        `UPDATE notes
         SET ai_status = 'quota_blocked',
             ai_error_code = 'INSUFFICIENT_CREDITS',
             sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
             updated_at = ?
         WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
      ).bind(userId, nowIso, noteRow.id, userId),
    ]);
    notifyNoteSyncFromBatchResult(quotaBatch[0], deps?.onNoteSync);

    throw new AiServiceError(
      'INSUFFICIENT_CREDITS',
      402,
      'Insufficient credits to analyze this note',
      {
        requiredCredits,
        remainingCredits: reservation.remainingCredits,
        monthlyRemaining: reservation.monthlyRemaining,
        topupBalance: reservation.topupBalance,
      },
    );
  }

  // 4. Wrap the entire post-reservation lifecycle through settleCredits so any
  // D1, R2, provider, validation, or settlement failure guarantees a credit refund.
  const extractionId = crypto.randomUUID();
  let extractionRowInserted = false;
  let settled = false;

  try {
    const processingBatch = await env.DB.batch([
      prepareBumpSyncCursor(env.DB, userId, nowIso),
      env.DB.prepare(
        `INSERT INTO ai_extractions (
           id, note_id, user_id, action_type, status, credits_charged,
           model_id, items_created, items_updated, items_dismissed,
           ledger_id, created_at
         ) VALUES (?, ?, ?, ?, 'processing', ?, ?, 0, 0, 0, ?, ?)`,
      ).bind(
        extractionId,
        noteRow.id,
        userId,
        actionType,
        requiredCredits,
        initialModelId,
        reservation.ledgerId,
        nowIso,
      ),
      env.DB.prepare(
        `UPDATE notes
         SET ai_status = 'processing',
             ai_error_code = NULL,
             sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
             updated_at = ?
         WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
      ).bind(userId, nowIso, noteRow.id, userId),
    ]);
    extractionRowInserted = true;
    notifyNoteSyncFromBatchResult(processingBatch[0], deps?.onNoteSync);

    // 5a. Transcribe uploaded audio attachments via Workers AI Whisper when transcript is blank
    let resolvedTranscript = noteRow.transcript;
    const processedAudioTextById = new Map<string, string>();
    const processedAudioIds = new Set<string>();
    let sttProcessedIso: string | null = null;
    let transcribedVoiceSeconds = 0;

    if (unprocessedAudioAttachments.length > 0 && env.AI) {
      const transcriptParts: string[] = [];
      const sttStatements: D1PreparedStatement[] = [];
      sttProcessedIso = getNow().toISOString();

      for (const audioAtt of unprocessedAudioAttachments) {
        const audioBytes = await loadAttachmentBytes(
          env.MEDIA_BUCKET,
          audioAtt.r2Key,
          audioAtt.sizeBytes,
          ATTACHMENT_LIMITS.MAX_AUDIO_BYTES,
          audioAtt.id,
          'audio',
        );
        const sttOutput = await env.AI.run(WHISPER_STT_MODEL, {
          audio: uint8ArrayToBase64(audioBytes),
          task: 'transcribe',
        });
        const segmentText = extractWhisperTranscript(sttOutput);
        processedAudioIds.add(audioAtt.id);
        if (segmentText.length > 0) {
          transcriptParts.push(segmentText);
          processedAudioTextById.set(audioAtt.id, segmentText);
        }
        const reportedDuration = extractWhisperDurationSeconds(sttOutput);
        if (audioAtt.durationSeconds !== null && audioAtt.durationSeconds > 0) {
          transcribedVoiceSeconds += Math.trunc(audioAtt.durationSeconds);
        } else if (reportedDuration !== null && reportedDuration > 0) {
          transcribedVoiceSeconds += reportedDuration;
        }
        sttStatements.push(
          env.DB.prepare(
            `UPDATE note_attachments
             SET upload_status = 'processed',
                 extracted_text = COALESCE(?, extracted_text),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
          ).bind(
            segmentText.length > 0 ? segmentText.slice(0, MAX_TRANSCRIPT_CHARS) : null,
            sttProcessedIso,
            audioAtt.id,
            userId,
          ),
        );
      }

      const combinedTranscript = transcriptParts.join('\n\n').trim().slice(0, MAX_TRANSCRIPT_CHARS);
      if (combinedTranscript.length > 0) {
        resolvedTranscript = combinedTranscript;
        sttStatements.unshift(
          prepareBumpSyncCursor(env.DB, userId, sttProcessedIso),
          env.DB.prepare(
            `UPDATE notes
             SET transcript = ?,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
          ).bind(combinedTranscript, userId, sttProcessedIso, noteRow.id, userId),
        );
      }

      if (sttStatements.length > 0) {
        const sttBatch = await env.DB.batch(sttStatements);
        if (combinedTranscript.length > 0) {
          notifyNoteSyncFromBatchResult(sttBatch[0], deps?.onNoteSync);
        }
      }
    }

    // 5b. Convert uploaded digital PDFs with blank extractedText to Markdown via Workers AI toMarkdown
    const processedPdfTextById = new Map<string, string | null>();
    let pdfProcessedIso: string | null = null;
    if (hasWorkersAiToMarkdown && env.AI) {
      const pdfsToConvert = attachmentRows.filter(
        (att) =>
          att.kind === 'pdf' &&
          att.uploadStatus === 'uploaded' &&
          (att.extractedText?.trim().length ?? 0) === 0,
      );

      if (pdfsToConvert.length > 0) {
        const pdfStatements: D1PreparedStatement[] = [];
        pdfProcessedIso = getNow().toISOString();

        for (const pdfAtt of pdfsToConvert) {
          const pdfBytes = await loadAttachmentBytes(
            env.MEDIA_BUCKET,
            pdfAtt.r2Key,
            pdfAtt.sizeBytes,
            ATTACHMENT_LIMITS.MAX_PDF_BYTES,
            pdfAtt.id,
            'pdf',
          );
          const conversionResults = await env.AI.toMarkdown([
            {
              name: pdfAtt.fileName,
              blob: new Blob([pdfBytes], { type: pdfAtt.mimeType }),
            },
          ]);
          const markdownText = extractPdfMarkdown(conversionResults, pdfAtt.id);
          const normalizedMarkdown =
            markdownText.length > 0 ? markdownText.slice(0, MAX_PDF_EXTRACTED_TEXT_CHARS) : null;
          processedPdfTextById.set(pdfAtt.id, normalizedMarkdown);
          pdfStatements.push(
            env.DB.prepare(
              `UPDATE note_attachments
               SET extracted_text = ?,
                   upload_status = 'processed',
                   updated_at = ?
               WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
            ).bind(normalizedMarkdown, pdfProcessedIso, pdfAtt.id, userId),
          );
        }

        if (pdfStatements.length > 0) {
          await env.DB.batch(pdfStatements);
        }
      }
    }

    // 5c. Build prompt attachments (including extracted PDF markdown and bounded image data URLs)
    const promptAttachments: AttachmentPromptContext[] = [];
    for (const att of attachmentRows) {
      const imageDataUrl =
        att.kind === 'image'
          ? await tryLoadImageDataUrl(env.MEDIA_BUCKET, att.r2Key, att.mimeType, att.sizeBytes)
          : undefined;
      const extractedText =
        att.kind === 'pdf' && processedPdfTextById.has(att.id)
          ? (processedPdfTextById.get(att.id) ?? null)
          : att.kind === 'audio' && processedAudioTextById.has(att.id)
            ? (processedAudioTextById.get(att.id) ?? null)
            : att.extractedText;

      promptAttachments.push({
        id: att.id,
        kind: att.kind,
        fileName: att.fileName,
        mimeType: att.mimeType,
        pageCount: att.pageCount,
        extractedText:
          typeof extractedText === 'string'
            ? extractedText.slice(0, MAX_PROMPT_PDF_CHARS)
            : extractedText,
        ...(imageDataUrl !== undefined ? { imageDataUrl } : {}),
      });
    }

    const nowMs = now.getTime();
    const horizonMs = Date.parse(horizonIso);
    const expandedBusyIntervals: BusyIntervalInput[] = [];
    for (const row of upcomingBusyRows) {
      const source: 'internal' | 'external' =
        row.providerId !== null || row.connectionId !== null ? 'external' : 'internal';
      const anchorStartMs = Date.parse(row.startAt);
      const anchorEndMs = Date.parse(row.endAt);
      if (
        !Number.isFinite(anchorStartMs) ||
        !Number.isFinite(anchorEndMs) ||
        anchorEndMs <= anchorStartMs
      ) {
        continue;
      }

      if (row.recurrenceRule !== null && row.recurrenceRule.trim().length > 0) {
        const durationMs = anchorEndMs - anchorStartMs;
        const endedThresholdIso = new Date(nowMs - durationMs).toISOString();
        if (isRecurrenceRuleEndedBefore(row.recurrenceRule, endedThresholdIso)) {
          continue;
        }
        const instances = expandRecurrenceWindow({
          startAt: row.startAt,
          endAt: row.endAt,
          recurrenceRule: row.recurrenceRule,
          windowStart: nowIso,
          windowEnd: horizonIso,
          timezone: row.timezone,
          allDay: row.allDay,
        });
        for (const inst of instances) {
          const instStartMs = Date.parse(inst.startAt);
          const instEndMs = Date.parse(inst.endAt);
          if (instEndMs > instStartMs && instStartMs < horizonMs && instEndMs > nowMs) {
            expandedBusyIntervals.push({
              startMs: instStartMs,
              endMs: instEndMs,
              source,
            });
          }
        }
      } else if (anchorStartMs < horizonMs && anchorEndMs > nowMs) {
        expandedBusyIntervals.push({
          startMs: anchorStartMs,
          endMs: anchorEndMs,
          source,
        });
      }
    }
    const freeBusySlots: FreeBusySlot[] = mergeBusySlots(expandedBusyIntervals);

    const mergedExistingTasks: ExistingTaskContext[] = [...existingTaskRows];
    if (input.clientTasks && input.clientTasks.length > 0) {
      const existingIds = new Set(mergedExistingTasks.map((task) => task.id));
      for (const clientTask of input.clientTasks) {
        if (!existingIds.has(clientTask.id)) {
          existingIds.add(clientTask.id);
          mergedExistingTasks.push({
            id: clientTask.id,
            title: clientTask.title,
            status: clientTask.status,
            priority: clientTask.priority,
            dueAt: clientTask.dueAt ?? null,
            sourceQuote: clientTask.sourceQuote ?? null,
          });
        }
      }
    }

    const existingTagSlugs = noteTagRows.map((row) => row.slug);
    const extractionContext: ExtractionRequestContext = {
      noteId: noteRow.id,
      title: noteRow.title,
      body: noteRow.body.slice(0, MAX_PROMPT_BODY_CHARS),
      transcript:
        typeof resolvedTranscript === 'string'
          ? resolvedTranscript.slice(0, MAX_PROMPT_TRANSCRIPT_CHARS)
          : resolvedTranscript,
      existingTagSlugs,
      frequentUserTagSlugs: userTagRows.map((row) => row.slug),
      existingTasks: mergedExistingTasks,
      existingEvents: existingEventRows,
      existingInMindItems: existingInMindRows,
      attachments: promptAttachments,
      freeBusySlots,
      currentDateTimeIso: nowIso,
      timezone,
      locale,
      ...(deps?.signal ? { signal: deps.signal } : {}),
    };

    // 6. Execute provider extraction + deterministic reconciliation
    const providerResult: ExtractionProviderResult = await provider.extract(extractionContext);
    const reconciledOutput: AiExtractionOutput = reconcileExtractionOutput(providerResult.output, {
      existingTasks: mergedExistingTasks,
      existingEvents: existingEventRows,
      existingInMindItems: existingInMindRows,
      existingTagSlugs,
      freeBusySlots,
    });

    // 7. Persist completed extraction, update note summary/status (preserving body/title), settle credits
    const completedIso = getNow().toISOString();
    const { itemsCreated, itemsUpdated } = countReconciliationTotals(reconciledOutput);
    const clampedSummary =
      reconciledOutput.summary !== null ? reconciledOutput.summary.slice(0, 500) : null;
    const postProcessAttachments: ExtractionFingerprintAttachment[] = attachmentRows.map((att) => {
      if (att.kind === 'audio' && processedAudioIds.has(att.id) && sttProcessedIso !== null) {
        const segment = processedAudioTextById.get(att.id);
        return {
          id: att.id,
          kind: att.kind,
          r2Key: att.r2Key,
          sizeBytes: att.sizeBytes,
          uploadStatus: 'processed',
          updatedAt: sttProcessedIso,
          extractedText:
            segment && segment.length > 0
              ? segment.slice(0, MAX_TRANSCRIPT_CHARS)
              : att.extractedText,
        };
      }
      if (att.kind === 'pdf' && processedPdfTextById.has(att.id) && pdfProcessedIso !== null) {
        return {
          id: att.id,
          kind: att.kind,
          r2Key: att.r2Key,
          sizeBytes: att.sizeBytes,
          uploadStatus: 'processed',
          updatedAt: pdfProcessedIso,
          extractedText: processedPdfTextById.get(att.id) ?? null,
        };
      }
      return att;
    });
    const completedInputHash = await computeExtractionInputHash({
      title: noteRow.title,
      body: noteRow.body,
      transcript: resolvedTranscript,
      attachments: postProcessAttachments,
      locale,
      mode: 'extract',
    });
    const rawOutputJson = JSON.stringify({
      ...reconciledOutput,
      _inputHash: completedInputHash,
    });

    const extraction = AiActivityEntrySchema.parse({
      id: extractionId,
      noteId: noteRow.id,
      userId,
      actionType,
      status: 'completed',
      creditsCharged: requiredCredits,
      modelId: providerResult.modelId,
      inputTokens: providerResult.inputTokens,
      outputTokens: providerResult.outputTokens,
      itemsCreated,
      itemsUpdated,
      itemsDismissed: 0,
      summary: clampedSummary,
      errorCode: null,
      createdAt: nowIso,
      completedAt: completedIso,
    });

    const completeBatch = await env.DB.batch([
      prepareBumpSyncCursor(env.DB, userId, completedIso),
      env.DB.prepare(
        `UPDATE ai_extractions
         SET status = 'completed',
             model_id = ?,
             input_tokens = ?,
             output_tokens = ?,
             items_created = ?,
             items_updated = ?,
             summary = ?,
             raw_output_json = ?,
             error_code = NULL,
             completed_at = ?
         WHERE id = ? AND user_id = ?`,
      ).bind(
        providerResult.modelId,
        providerResult.inputTokens,
        providerResult.outputTokens,
        itemsCreated,
        itemsUpdated,
        clampedSummary,
        rawOutputJson,
        completedIso,
        extractionId,
        userId,
      ),
      env.DB.prepare(
        `UPDATE notes
         SET ai_status = 'ready',
             ai_error_code = NULL,
             summary = COALESCE(?, summary),
             sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
             updated_at = ?
         WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
      ).bind(reconciledOutput.summary, userId, completedIso, noteRow.id, userId),
    ]);
    notifyNoteSyncFromBatchResult(completeBatch[0], deps?.onNoteSync);

    const settleResult = await creditsService.settleCredits({
      userId,
      ledgerId: reservation.ledgerId,
      inputTokens: providerResult.inputTokens,
      outputTokens: providerResult.outputTokens,
      voiceSeconds: transcribedVoiceSeconds > 0 ? transcribedVoiceSeconds : null,
      modelId: providerResult.modelId,
      estimatedCostUsd: providerResult.estimatedCostUsd,
    });
    if (!settleResult.ok) {
      throw new Error(`Failed to settle credits (${settleResult.code})`);
    }
    settled = true;

    return {
      extraction,
      output: reconciledOutput,
      creditsRemaining: reservation.remainingCredits,
      actionType,
    };
  } catch (error) {
    const failedAt = getNow();
    const failedIso = failedAt.toISOString();

    const cleanupPromise = (async (): Promise<{
      refunded: boolean;
      refundedRemaining?: number;
    }> => {
      let refunded = false;
      let refundedRemaining: number | undefined;
      if (!settled) {
        try {
          const refundResult = await creditsService.refundCredits({
            userId,
            ledgerId: reservation.ledgerId,
            reason: 'ai_extraction_failed',
            now: failedAt,
          });
          refunded = refundResult.ok;
          if (refundResult.ok) {
            refundedRemaining = refundResult.remainingCredits;
          }
        } catch (refundError) {
          console.error(
            JSON.stringify({
              level: 'error',
              event: 'ai.extract.refund_failed',
              extractionId,
              noteId: noteRow.id,
              userId,
              errorName: refundError instanceof Error ? refundError.name : 'Error',
            }),
          );
        }
      }

      // Best-effort status rollback (never masks the credit refund outcome)
      try {
        const rollbackStatements: D1PreparedStatement[] = [];
        if (extractionRowInserted) {
          rollbackStatements.push(
            env.DB.prepare(
              `UPDATE ai_extractions
               SET status = 'refunded',
                   credits_charged = 0,
                   error_code = 'INTERNAL_ERROR',
                   completed_at = ?
               WHERE id = ? AND user_id = ?`,
            ).bind(failedIso, extractionId, userId),
          );
        }
        const cursorIdx = rollbackStatements.length;
        rollbackStatements.push(
          prepareBumpSyncCursor(env.DB, userId, failedIso),
          env.DB.prepare(
            `UPDATE notes
             SET ai_status = 'failed',
                 ai_error_code = 'INTERNAL_ERROR',
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
          ).bind(userId, failedIso, noteRow.id, userId),
        );
        const rollbackResults = await env.DB.batch(rollbackStatements);
        notifyNoteSyncFromBatchResult(rollbackResults[cursorIdx], deps?.onNoteSync);
      } catch (rollbackError) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'ai.extract.rollback_failed',
            extractionId,
            noteId: noteRow.id,
            userId,
            errorName: rollbackError instanceof Error ? rollbackError.name : 'Error',
          }),
        );
      }

      return { refunded, refundedRemaining };
    })();

    // Pin rollback & credit refund to ctx.waitUntil so client disconnect/abort cannot drop them.
    deps?.waitUntil?.(cleanupPromise);
    const { refunded, refundedRemaining } = await cleanupPromise;

    console.error(
      JSON.stringify({
        level: 'error',
        event: 'ai.extract.failed_and_refunded',
        extractionId,
        noteId: noteRow.id,
        userId,
        refunded,
        errorName: error instanceof Error ? error.name : 'Error',
      }),
    );

    throw new AiServiceError(
      'INTERNAL_ERROR',
      502,
      'AI extraction failed; reserved credits have been refunded',
      {
        extractionId,
        refunded,
        ...(refundedRemaining !== undefined ? { creditsRemaining: refundedRemaining } : {}),
      },
    );
  }
}

export async function runQuickAction(
  env: AppEnv,
  userId: string,
  rawInput: QuickActionInput,
  deps?: AiServiceDeps,
): Promise<RunQuickActionResult> {
  const parsed = QuickActionInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AiServiceError('VALIDATION_ERROR', 400, 'Invalid AI quick-action request payload', {
      issues: parsed.error.flatten().fieldErrors,
    });
  }
  const input = parsed.data;
  const getNow = deps?.now ?? (() => new Date());
  const now = getNow();
  const nowIso = now.toISOString();
  const db = createDb(env.DB);

  // If noteId is provided, verify ownership strictly before reserving credits
  if (input.noteId !== undefined) {
    const [noteRow] = await db
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.id, input.noteId), eq(notes.userId, userId), isNull(notes.deletedAt)))
      .limit(1);

    if (!noteRow) {
      throw new AiServiceError('NOT_FOUND', 404, 'Note not found');
    }
  }

  const [userRow] = await db
    .select({ locale: userTable.locale, timezone: userTable.timezone })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .limit(1);

  const locale: Locale = input.locale ?? userRow?.locale ?? 'es';
  const timezone = userRow?.timezone ?? 'UTC';
  const { provider, initialModelId } = resolveProvider(env, deps, getNow);

  if (deps?.signal?.aborted) {
    throw new AiServiceError('INTERNAL_ERROR', 503, 'AI quick-action request aborted');
  }

  const creditsService = createCreditsService(env.DB);
  const reservation = await creditsService.reserveCredits({
    userId,
    actionType: 'text_extract',
    requiredCredits: CREDIT_WEIGHTS.TEXT_EXTRACT,
    noteId: input.noteId ?? null,
    modelId: initialModelId,
    now,
  });

  if (!reservation.ok) {
    if (input.noteId !== undefined) {
      const quotaBatch = await env.DB.batch([
        prepareBumpSyncCursor(env.DB, userId, nowIso),
        env.DB.prepare(
          `UPDATE notes
           SET ai_status = 'quota_blocked',
               ai_error_code = 'INSUFFICIENT_CREDITS',
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
        ).bind(userId, nowIso, input.noteId, userId),
      ]);
      notifyNoteSyncFromBatchResult(quotaBatch[0], deps?.onNoteSync);
    }

    throw new AiServiceError(
      'INSUFFICIENT_CREDITS',
      402,
      'Insufficient credits for AI quick action',
      {
        requiredCredits: CREDIT_WEIGHTS.TEXT_EXTRACT,
        remainingCredits: reservation.remainingCredits,
        monthlyRemaining: reservation.monthlyRemaining,
        topupBalance: reservation.topupBalance,
      },
    );
  }

  const extractionId = input.noteId !== undefined ? crypto.randomUUID() : null;
  let extractionRowInserted = false;
  let settled = false;

  try {
    if (extractionId !== null && input.noteId !== undefined) {
      await env.DB.prepare(
        `INSERT INTO ai_extractions (
           id, note_id, user_id, action_type, status, credits_charged,
           model_id, items_created, items_updated, items_dismissed,
           ledger_id, created_at
         ) VALUES (?, ?, ?, 'text_extract', 'processing', ?, ?, 0, 0, 0, ?, ?)`,
      )
        .bind(
          extractionId,
          input.noteId,
          userId,
          CREDIT_WEIGHTS.TEXT_EXTRACT,
          initialModelId,
          reservation.ledgerId,
          nowIso,
        )
        .run();
      extractionRowInserted = true;
    }

    const providerResult: QuickActionProviderResult = await provider.runQuickAction({
      action: input.action,
      text: input.text,
      locale,
      currentDateTimeIso: nowIso,
      timezone,
      ...(deps?.signal ? { signal: deps.signal } : {}),
    });
    const validatedOutput: QuickActionOutput = QuickActionOutputSchema.parse(providerResult.output);

    const completedIso = getNow().toISOString();
    const itemsCreated =
      validatedOutput.action === 'make_task'
        ? validatedOutput.task !== null
          ? 1
          : 0
        : validatedOutput.action === 'extract_subtasks'
          ? validatedOutput.subtasks.length
          : 0;
    const clampedSummary =
      validatedOutput.summary !== null ? validatedOutput.summary.slice(0, 500) : null;

    let extraction: AiActivityEntry | null = null;
    if (extractionId !== null && input.noteId !== undefined) {
      extraction = AiActivityEntrySchema.parse({
        id: extractionId,
        noteId: input.noteId,
        userId,
        actionType: 'text_extract',
        status: 'completed',
        creditsCharged: CREDIT_WEIGHTS.TEXT_EXTRACT,
        modelId: providerResult.modelId,
        inputTokens: providerResult.inputTokens,
        outputTokens: providerResult.outputTokens,
        itemsCreated,
        itemsUpdated: 0,
        itemsDismissed: 0,
        summary: clampedSummary,
        errorCode: null,
        createdAt: nowIso,
        completedAt: completedIso,
      });

      await env.DB.prepare(
        `UPDATE ai_extractions
         SET status = 'completed',
             model_id = ?,
             input_tokens = ?,
             output_tokens = ?,
             items_created = ?,
             summary = ?,
             raw_output_json = ?,
             error_code = NULL,
             completed_at = ?
         WHERE id = ? AND user_id = ?`,
      )
        .bind(
          providerResult.modelId,
          providerResult.inputTokens,
          providerResult.outputTokens,
          itemsCreated,
          clampedSummary,
          JSON.stringify(validatedOutput),
          completedIso,
          extractionId,
          userId,
        )
        .run();
    }

    const settleResult = await creditsService.settleCredits({
      userId,
      ledgerId: reservation.ledgerId,
      inputTokens: providerResult.inputTokens,
      outputTokens: providerResult.outputTokens,
      modelId: providerResult.modelId,
      estimatedCostUsd: providerResult.estimatedCostUsd,
    });
    if (!settleResult.ok) {
      throw new Error(`Failed to settle quick-action credits (${settleResult.code})`);
    }
    settled = true;

    return {
      action: input.action,
      output: validatedOutput,
      modelId: providerResult.modelId,
      creditsCharged: CREDIT_WEIGHTS.TEXT_EXTRACT,
      creditsRemaining: reservation.remainingCredits,
      extraction,
    };
  } catch (error) {
    const failedAt = getNow();
    const failedIso = failedAt.toISOString();

    const cleanupPromise = (async (): Promise<{
      refunded: boolean;
      refundedRemaining?: number;
    }> => {
      let refunded = false;
      let refundedRemaining: number | undefined;
      if (!settled) {
        try {
          const refundResult = await creditsService.refundCredits({
            userId,
            ledgerId: reservation.ledgerId,
            reason: 'ai_quick_action_failed',
            now: failedAt,
          });
          refunded = refundResult.ok;
          if (refundResult.ok) {
            refundedRemaining = refundResult.remainingCredits;
          }
        } catch (refundError) {
          console.error(
            JSON.stringify({
              level: 'error',
              event: 'ai.quick_action.refund_failed',
              action: input.action,
              noteId: input.noteId ?? null,
              userId,
              errorName: refundError instanceof Error ? refundError.name : 'Error',
            }),
          );
        }
      }

      if (extractionRowInserted && extractionId !== null) {
        try {
          await env.DB.prepare(
            `UPDATE ai_extractions
             SET status = 'refunded',
                 credits_charged = 0,
                 error_code = 'INTERNAL_ERROR',
                 completed_at = ?
             WHERE id = ? AND user_id = ?`,
          )
            .bind(failedIso, extractionId, userId)
            .run();
        } catch (rollbackError) {
          console.error(
            JSON.stringify({
              level: 'error',
              event: 'ai.quick_action.rollback_failed',
              action: input.action,
              noteId: input.noteId ?? null,
              userId,
              errorName: rollbackError instanceof Error ? rollbackError.name : 'Error',
            }),
          );
        }
      }

      return { refunded, refundedRemaining };
    })();

    deps?.waitUntil?.(cleanupPromise);
    const { refunded, refundedRemaining } = await cleanupPromise;

    console.error(
      JSON.stringify({
        level: 'error',
        event: 'ai.quick_action.failed_and_refunded',
        action: input.action,
        noteId: input.noteId ?? null,
        userId,
        refunded,
        errorName: error instanceof Error ? error.name : 'Error',
      }),
    );

    throw new AiServiceError(
      'INTERNAL_ERROR',
      502,
      'AI quick action failed; reserved credits have been refunded',
      {
        refunded,
        ...(refundedRemaining !== undefined ? { creditsRemaining: refundedRemaining } : {}),
      },
    );
  }
}

export async function listAiActivity(
  env: AppEnv,
  userId: string,
  options: ListAiActivityOptions = {},
): Promise<AiActivityEntry[]> {
  const rawLimit = options.limit ?? DEFAULT_ACTIVITY_LIMIT;
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_ACTIVITY_LIMIT) {
    throw new AiServiceError(
      'VALIDATION_ERROR',
      400,
      `limit must be an integer between 1 and ${MAX_ACTIVITY_LIMIT}`,
    );
  }

  const trimmedNoteId = options.noteId?.trim();
  const noteId = trimmedNoteId && trimmedNoteId.length > 0 ? trimmedNoteId : undefined;
  if (noteId !== undefined && !IdSchema.safeParse(noteId).success) {
    throw new AiServiceError('VALIDATION_ERROR', 400, 'Invalid noteId query parameter');
  }

  const queryResult =
    noteId !== undefined
      ? await env.DB.prepare(
          `SELECT
             id, note_id, user_id, action_type, status, credits_charged,
             model_id, input_tokens, output_tokens, items_created, items_updated, items_dismissed,
             summary, error_code, created_at, completed_at
           FROM ai_extractions
           WHERE user_id = ? AND note_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?`,
        )
          .bind(userId, noteId, rawLimit)
          .all<RawAiExtractionRow>()
      : await env.DB.prepare(
          `SELECT
             id, note_id, user_id, action_type, status, credits_charged,
             model_id, input_tokens, output_tokens, items_created, items_updated, items_dismissed,
             summary, error_code, created_at, completed_at
           FROM ai_extractions
           WHERE user_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?`,
        )
          .bind(userId, rawLimit)
          .all<RawAiExtractionRow>();

  return queryResult.results.map(mapAiExtractionRow);
}

function mergeTaskContexts(
  dbRows: readonly ExistingTaskContext[],
  clientTasks?: readonly z.infer<typeof ClientTaskSnapshotSchema>[],
): ExistingTaskContext[] {
  const merged: ExistingTaskContext[] = [...dbRows];
  if (!clientTasks || clientTasks.length === 0) {
    return merged;
  }
  const seen = new Set(merged.map((task) => task.id));
  for (const task of clientTasks) {
    if (!seen.has(task.id)) {
      seen.add(task.id);
      merged.push({
        id: task.id,
        title: task.title,
        status: task.status,
        priority: task.priority,
        dueAt: task.dueAt ?? null,
        sourceQuote: task.sourceQuote ?? null,
      });
    }
  }
  return merged;
}

export async function runNoteFeedback(
  env: AppEnv,
  userId: string,
  rawInput: NoteFeedbackInput,
  deps?: AiServiceDeps,
): Promise<RunNoteFeedbackResult> {
  const parsed = NoteFeedbackInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AiServiceError('VALIDATION_ERROR', 400, 'Invalid note feedback payload', {
      issues: parsed.error.flatten().fieldErrors,
    });
  }
  const input = parsed.data;
  const getNow = deps?.now ?? (() => new Date());
  const now = getNow();
  const nowIso = now.toISOString();
  const db = createDb(env.DB);

  const [noteRow] = await db
    .select({
      id: notes.id,
      title: notes.title,
      body: notes.body,
    })
    .from(notes)
    .where(and(eq(notes.id, input.noteId), eq(notes.userId, userId), isNull(notes.deletedAt)))
    .limit(1);

  if (!noteRow) {
    throw new AiServiceError('NOT_FOUND', 404, 'Note not found');
  }

  const [userRows, existingTaskRows, existingEventRows, existingInMindRows] = await Promise.all([
    db
      .select({ locale: userTable.locale, timezone: userTable.timezone })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1),
    db
      .select({
        id: tasks.id,
        title: tasks.title,
        status: tasks.status,
        priority: tasks.priority,
        dueAt: tasks.dueAt,
        sourceQuote: tasks.sourceQuote,
      })
      .from(tasks)
      .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .limit(60),
    db
      .select({
        id: calendarEvents.id,
        title: calendarEvents.title,
        startAt: calendarEvents.startAt,
        endAt: calendarEvents.endAt,
        sourceQuote: calendarEvents.sourceQuote,
      })
      .from(calendarEvents)
      .where(and(eq(calendarEvents.userId, userId), isNull(calendarEvents.deletedAt)))
      .limit(30),
    db
      .select({
        id: inMindItems.id,
        title: inMindItems.title,
        status: inMindItems.status,
        sourceQuote: inMindItems.sourceQuote,
      })
      .from(inMindItems)
      .where(and(eq(inMindItems.userId, userId), isNull(inMindItems.deletedAt)))
      .limit(30),
  ]);

  const userRow = userRows[0];
  const locale: Locale = input.locale ?? userRow?.locale ?? 'es';
  const timezone = input.timezone ?? userRow?.timezone ?? 'UTC';
  const mergedTasks = mergeTaskContexts(existingTaskRows, input.clientTasks);
  const { provider, initialModelId } = resolveProvider(env, deps, getNow);

  if (deps?.signal?.aborted) {
    throw new AiServiceError('INTERNAL_ERROR', 503, 'AI note-feedback request aborted');
  }

  const creditsService = createCreditsService(env.DB);
  const reservation = await creditsService.reserveCredits({
    userId,
    actionType: 'reconcile',
    requiredCredits: CREDIT_WEIGHTS.RECONCILE,
    noteId: noteRow.id,
    modelId: initialModelId,
    now,
  });

  if (!reservation.ok) {
    throw new AiServiceError(
      'INSUFFICIENT_CREDITS',
      402,
      'Insufficient credits for note feedback',
      {
        requiredCredits: CREDIT_WEIGHTS.RECONCILE,
        remainingCredits: reservation.remainingCredits,
        monthlyRemaining: reservation.monthlyRemaining,
        topupBalance: reservation.topupBalance,
      },
    );
  }

  const extractionId = crypto.randomUUID();
  let extractionRowInserted = false;
  let settled = false;

  try {
    await env.DB.prepare(
      `INSERT INTO ai_extractions (
         id, note_id, user_id, action_type, status, credits_charged,
         model_id, items_created, items_updated, items_dismissed,
         ledger_id, created_at
       ) VALUES (?, ?, ?, 'reconcile', 'processing', ?, ?, 0, 0, 0, ?, ?)`,
    )
      .bind(
        extractionId,
        noteRow.id,
        userId,
        CREDIT_WEIGHTS.RECONCILE,
        initialModelId,
        reservation.ledgerId,
        nowIso,
      )
      .run();
    extractionRowInserted = true;

    const feedbackContext: NoteFeedbackRequestContext = {
      noteId: noteRow.id,
      title: noteRow.title,
      body: noteRow.body,
      instruction: input.instruction,
      existingTasks: mergedTasks,
      existingEvents: existingEventRows,
      existingInMindItems: existingInMindRows,
      currentDateTimeIso: nowIso,
      timezone,
      locale,
      ...(deps?.signal ? { signal: deps.signal } : {}),
    };

    const providerResult: NoteFeedbackProviderResult = provider.runNoteFeedback
      ? await provider.runNoteFeedback(feedbackContext)
      : {
          output: heuristicNoteFeedback(feedbackContext),
          modelId: LOCAL_HEURISTIC_MODEL_ID,
          inputTokens: null,
          outputTokens: null,
          estimatedCostUsd: 0,
          repaired: false,
        };

    const validTaskIds = new Set(mergedTasks.map((task) => task.id));
    const parsedOutput = NoteFeedbackOutputSchema.parse(providerResult.output);
    const sanitizedOutput: NoteFeedbackOutput = {
      ...parsedOutput,
      tasksToUpdate: parsedOutput.tasksToUpdate.filter((patch) => validTaskIds.has(patch.taskId)),
      taskIdsToArchive: parsedOutput.taskIdsToArchive.filter((id) => validTaskIds.has(id)),
    };

    const itemsCreated =
      sanitizedOutput.tasksToCreate.length +
      sanitizedOutput.eventsToCreate.length +
      sanitizedOutput.inMindToCreate.length;
    const itemsUpdated =
      sanitizedOutput.tasksToUpdate.length + sanitizedOutput.taskIdsToArchive.length;
    const completedIso = getNow().toISOString();
    const clampedSummary = sanitizedOutput.reply.slice(0, 500);

    const extraction = AiActivityEntrySchema.parse({
      id: extractionId,
      noteId: noteRow.id,
      userId,
      actionType: 'reconcile',
      status: 'completed',
      creditsCharged: CREDIT_WEIGHTS.RECONCILE,
      modelId: providerResult.modelId,
      inputTokens: providerResult.inputTokens,
      outputTokens: providerResult.outputTokens,
      itemsCreated,
      itemsUpdated,
      itemsDismissed: 0,
      summary: clampedSummary,
      errorCode: null,
      createdAt: nowIso,
      completedAt: completedIso,
    });

    await env.DB.prepare(
      `UPDATE ai_extractions
       SET status = 'completed',
           model_id = ?,
           input_tokens = ?,
           output_tokens = ?,
           items_created = ?,
           items_updated = ?,
           summary = ?,
           raw_output_json = ?,
           error_code = NULL,
           completed_at = ?
       WHERE id = ? AND user_id = ?`,
    )
      .bind(
        providerResult.modelId,
        providerResult.inputTokens,
        providerResult.outputTokens,
        itemsCreated,
        itemsUpdated,
        clampedSummary,
        JSON.stringify(sanitizedOutput),
        completedIso,
        extractionId,
        userId,
      )
      .run();

    const settleResult = await creditsService.settleCredits({
      userId,
      ledgerId: reservation.ledgerId,
      inputTokens: providerResult.inputTokens,
      outputTokens: providerResult.outputTokens,
      modelId: providerResult.modelId,
      estimatedCostUsd: providerResult.estimatedCostUsd,
    });
    if (!settleResult.ok) {
      throw new Error(`Failed to settle note-feedback credits (${settleResult.code})`);
    }
    settled = true;

    return {
      output: sanitizedOutput,
      modelId: providerResult.modelId,
      inputTokens: providerResult.inputTokens,
      outputTokens: providerResult.outputTokens,
      creditsCharged: CREDIT_WEIGHTS.RECONCILE,
      creditsRemaining: reservation.remainingCredits,
      extraction,
    };
  } catch (error) {
    const failedAt = getNow();
    const failedIso = failedAt.toISOString();

    const cleanupPromise = (async (): Promise<{
      refunded: boolean;
      refundedRemaining?: number;
    }> => {
      let refunded = false;
      let refundedRemaining: number | undefined;

      if (!settled) {
        try {
          const refundResult = await creditsService.refundCredits({
            userId,
            ledgerId: reservation.ledgerId,
            reason: 'ai_note_feedback_failed',
            now: failedAt,
          });
          refunded = refundResult.ok;
          if (refundResult.ok) {
            refundedRemaining = refundResult.remainingCredits;
          }
        } catch {
          refunded = false;
        }
      }

      if (extractionRowInserted) {
        try {
          await env.DB.prepare(
            `UPDATE ai_extractions
             SET status = 'refunded',
                 credits_charged = 0,
                 error_code = 'INTERNAL_ERROR',
                 completed_at = ?
             WHERE id = ? AND user_id = ?`,
          )
            .bind(failedIso, extractionId, userId)
            .run();
        } catch {
          // Ignore rollback failure.
        }
      }

      return { refunded, refundedRemaining };
    })();

    deps?.waitUntil?.(cleanupPromise);
    const { refunded, refundedRemaining } = await cleanupPromise;

    console.error(
      JSON.stringify({
        level: 'error',
        event: 'ai.note_feedback.failed_and_refunded',
        noteId: noteRow.id,
        userId,
        refunded,
        errorName: error instanceof Error ? error.name : 'Error',
      }),
    );

    throw new AiServiceError(
      'INTERNAL_ERROR',
      502,
      'AI note feedback failed; reserved credits have been refunded',
      {
        refunded,
        ...(refundedRemaining !== undefined ? { creditsRemaining: refundedRemaining } : {}),
      },
    );
  }
}

export async function runAgentTurn(
  env: AppEnv,
  userId: string,
  rawInput: AgentTurnInput,
  deps?: AiServiceDeps,
): Promise<RunAgentTurnResult> {
  const parsed = AgentTurnInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AiServiceError('VALIDATION_ERROR', 400, 'Invalid agent request payload', {
      issues: parsed.error.flatten().fieldErrors,
    });
  }
  const input = parsed.data;
  const getNow = deps?.now ?? (() => new Date());
  const now = getNow();
  const nowIso = now.toISOString();
  const db = createDb(env.DB);

  let activeNote: { id: string; title: string | null; body: string } | null = null;
  if (input.noteId !== undefined) {
    const [noteRow] = await db
      .select({ id: notes.id, title: notes.title, body: notes.body })
      .from(notes)
      .where(and(eq(notes.id, input.noteId), eq(notes.userId, userId), isNull(notes.deletedAt)))
      .limit(1);
    if (noteRow) {
      activeNote = noteRow;
    }
  }

  const [userRows, existingTaskRows, existingEventRows, existingInMindRows] = await Promise.all([
    db
      .select({ locale: userTable.locale, timezone: userTable.timezone })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1),
    db
      .select({
        id: tasks.id,
        title: tasks.title,
        status: tasks.status,
        priority: tasks.priority,
        dueAt: tasks.dueAt,
        sourceQuote: tasks.sourceQuote,
      })
      .from(tasks)
      .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .limit(60),
    db
      .select({
        id: calendarEvents.id,
        title: calendarEvents.title,
        startAt: calendarEvents.startAt,
        endAt: calendarEvents.endAt,
        sourceQuote: calendarEvents.sourceQuote,
      })
      .from(calendarEvents)
      .where(and(eq(calendarEvents.userId, userId), isNull(calendarEvents.deletedAt)))
      .limit(25),
    db
      .select({
        id: inMindItems.id,
        title: inMindItems.title,
        status: inMindItems.status,
        sourceQuote: inMindItems.sourceQuote,
      })
      .from(inMindItems)
      .where(and(eq(inMindItems.userId, userId), isNull(inMindItems.deletedAt)))
      .limit(25),
  ]);

  const userRow = userRows[0];
  const locale: Locale = input.locale ?? userRow?.locale ?? 'es';
  const timezone = input.timezone ?? userRow?.timezone ?? 'UTC';
  const mergedTasks = mergeTaskContexts(existingTaskRows, input.clientTasks);
  const { provider, initialModelId } = resolveProvider(env, deps, getNow);

  if (deps?.signal?.aborted) {
    throw new AiServiceError('INTERNAL_ERROR', 503, 'AI agent request aborted');
  }

  const creditsService = createCreditsService(env.DB);
  const reservation = await creditsService.reserveCredits({
    userId,
    actionType: 'text_extract',
    requiredCredits: CREDIT_WEIGHTS.TEXT_EXTRACT,
    noteId: activeNote?.id ?? null,
    modelId: initialModelId,
    now,
  });

  if (!reservation.ok) {
    throw new AiServiceError('INSUFFICIENT_CREDITS', 402, 'Insufficient credits for AI agent', {
      requiredCredits: CREDIT_WEIGHTS.TEXT_EXTRACT,
      remainingCredits: reservation.remainingCredits,
      monthlyRemaining: reservation.monthlyRemaining,
      topupBalance: reservation.topupBalance,
    });
  }

  const extractionId = activeNote !== null ? crypto.randomUUID() : null;
  let extractionRowInserted = false;
  let settled = false;

  try {
    if (extractionId !== null && activeNote !== null) {
      await env.DB.prepare(
        `INSERT INTO ai_extractions (
           id, note_id, user_id, action_type, status, credits_charged,
           model_id, items_created, items_updated, items_dismissed,
           ledger_id, created_at
         ) VALUES (?, ?, ?, 'text_extract', 'processing', ?, ?, 0, 0, 0, ?, ?)`,
      )
        .bind(
          extractionId,
          activeNote.id,
          userId,
          CREDIT_WEIGHTS.TEXT_EXTRACT,
          initialModelId,
          reservation.ledgerId,
          nowIso,
        )
        .run();
      extractionRowInserted = true;
    }

    const history: AgentHistoryMessage[] = (input.history ?? []).map((item) => ({
      role: item.role,
      content: item.content,
    }));

    const agentContext: AgentTurnRequestContext = {
      message: input.message,
      history,
      activeNote,
      tasks: mergedTasks,
      events: existingEventRows,
      inMindItems: existingInMindRows,
      currentDateTimeIso: nowIso,
      timezone,
      locale,
      ...(deps?.signal ? { signal: deps.signal } : {}),
    };

    const providerResult: AgentTurnProviderResult = provider.runAgentTurn
      ? await provider.runAgentTurn(agentContext)
      : {
          output: heuristicAgentTurn(agentContext),
          modelId: LOCAL_HEURISTIC_MODEL_ID,
          inputTokens: null,
          outputTokens: null,
          estimatedCostUsd: 0,
          repaired: false,
        };

    const validTaskIds = new Set(mergedTasks.map((task) => task.id));
    const parsedOutput = AgentTurnOutputSchema.parse(providerResult.output);
    const filteredActions = parsedOutput.actions.filter((action) => {
      if (
        action.kind === 'update_task' ||
        action.kind === 'complete_task' ||
        action.kind === 'archive_task' ||
        action.kind === 'delete_task'
      ) {
        return validTaskIds.has(action.taskId);
      }
      return true;
    });
    const hasDestructive = filteredActions.some((action) => action.kind === 'delete_task');
    const sanitizedOutput: AgentTurnOutput = {
      reply: parsedOutput.reply,
      actions: filteredActions,
      requiresConfirmation: parsedOutput.requiresConfirmation || hasDestructive,
    };

    const itemsCreated = filteredActions.filter(
      (action) =>
        action.kind === 'create_task' ||
        action.kind === 'create_event' ||
        action.kind === 'create_in_mind',
    ).length;
    const itemsUpdated = filteredActions.length - itemsCreated;
    const completedIso = getNow().toISOString();
    const clampedSummary = sanitizedOutput.reply.slice(0, 500);

    let extraction: AiActivityEntry | null = null;
    if (extractionId !== null && activeNote !== null) {
      extraction = AiActivityEntrySchema.parse({
        id: extractionId,
        noteId: activeNote.id,
        userId,
        actionType: 'text_extract',
        status: 'completed',
        creditsCharged: CREDIT_WEIGHTS.TEXT_EXTRACT,
        modelId: providerResult.modelId,
        inputTokens: providerResult.inputTokens,
        outputTokens: providerResult.outputTokens,
        itemsCreated,
        itemsUpdated,
        itemsDismissed: 0,
        summary: clampedSummary,
        errorCode: null,
        createdAt: nowIso,
        completedAt: completedIso,
      });

      await env.DB.prepare(
        `UPDATE ai_extractions
         SET status = 'completed',
             model_id = ?,
             input_tokens = ?,
             output_tokens = ?,
             items_created = ?,
             items_updated = ?,
             summary = ?,
             raw_output_json = ?,
             error_code = NULL,
             completed_at = ?
         WHERE id = ? AND user_id = ?`,
      )
        .bind(
          providerResult.modelId,
          providerResult.inputTokens,
          providerResult.outputTokens,
          itemsCreated,
          itemsUpdated,
          clampedSummary,
          JSON.stringify(sanitizedOutput),
          completedIso,
          extractionId,
          userId,
        )
        .run();
    }

    const settleResult = await creditsService.settleCredits({
      userId,
      ledgerId: reservation.ledgerId,
      inputTokens: providerResult.inputTokens,
      outputTokens: providerResult.outputTokens,
      modelId: providerResult.modelId,
      estimatedCostUsd: providerResult.estimatedCostUsd,
    });
    if (!settleResult.ok) {
      throw new Error(`Failed to settle agent credits (${settleResult.code})`);
    }
    settled = true;

    return {
      output: sanitizedOutput,
      modelId: providerResult.modelId,
      inputTokens: providerResult.inputTokens,
      outputTokens: providerResult.outputTokens,
      creditsCharged: CREDIT_WEIGHTS.TEXT_EXTRACT,
      creditsRemaining: reservation.remainingCredits,
      extraction,
    };
  } catch (error) {
    const failedAt = getNow();
    const failedIso = failedAt.toISOString();

    const cleanupPromise = (async (): Promise<{
      refunded: boolean;
      refundedRemaining?: number;
    }> => {
      let refunded = false;
      let refundedRemaining: number | undefined;

      if (!settled) {
        try {
          const refundResult = await creditsService.refundCredits({
            userId,
            ledgerId: reservation.ledgerId,
            reason: 'ai_agent_failed',
            now: failedAt,
          });
          refunded = refundResult.ok;
          if (refundResult.ok) {
            refundedRemaining = refundResult.remainingCredits;
          }
        } catch {
          refunded = false;
        }
      }

      if (extractionRowInserted && extractionId !== null) {
        try {
          await env.DB.prepare(
            `UPDATE ai_extractions
             SET status = 'refunded',
                 credits_charged = 0,
                 error_code = 'INTERNAL_ERROR',
                 completed_at = ?
             WHERE id = ? AND user_id = ?`,
          )
            .bind(failedIso, extractionId, userId)
            .run();
        } catch {
          // Ignore rollback failure.
        }
      }

      return { refunded, refundedRemaining };
    })();

    deps?.waitUntil?.(cleanupPromise);
    const { refunded, refundedRemaining } = await cleanupPromise;

    console.error(
      JSON.stringify({
        level: 'error',
        event: 'ai.agent.failed_and_refunded',
        noteId: activeNote?.id ?? null,
        userId,
        refunded,
        errorName: error instanceof Error ? error.name : 'Error',
      }),
    );

    throw new AiServiceError(
      'INTERNAL_ERROR',
      502,
      'AI agent request failed; reserved credits have been refunded',
      {
        refunded,
        ...(refundedRemaining !== undefined ? { creditsRemaining: refundedRemaining } : {}),
      },
    );
  }
}
