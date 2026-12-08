import type {
  AiActivityEntry,
  AiActivityStatus,
  ApiErrorCode,
  CreditActionType,
} from '@cedar/domain';
import type { SelectionQuickActionType } from './aiErrors';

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

const AI_ACTIVITY_STORAGE_PREFIX = 'cedar-ai-activity-v1';
const AI_ACTIVITY_SYNC_EVENT = 'cedar-ai-activity-updated';
const MAX_LOCAL_ACTIVITY_ENTRIES = 50;

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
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
  if (!isRecordValue(raw)) {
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
