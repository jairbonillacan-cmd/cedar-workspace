export const API_ERROR_CODES = [
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION_ERROR',
  'INSUFFICIENT_CREDITS',
  'STORAGE_QUOTA_EXCEEDED',
  'ATTACHMENT_LIMIT_EXCEEDED',
  'RATE_LIMITED',
  'TURNSTILE_FAILED',
  'CONFLICT',
  'INTERNAL_ERROR',
] as const;

export const NOTE_CAPTURE_TYPES = ['text', 'voice', 'image', 'pdf', 'mixed'] as const;

export const NOTE_AI_STATUSES = [
  'none',
  'queued',
  'processing',
  'ready',
  'failed',
  'quota_blocked',
] as const;

export const ATTACHMENT_KINDS = ['audio', 'image', 'pdf'] as const;

export const ATTACHMENT_UPLOAD_STATUSES = ['pending', 'uploaded', 'processed', 'failed'] as const;

export const SYNC_ENTITY_TYPES = ['note', 'task', 'subtask', 'calendar_event', 'in_mind'] as const;

type AttachmentKindValue = (typeof ATTACHMENT_KINDS)[number];
type PlanCodeValue = 'beta_free' | 'pro';

interface PlanDefinitionValue {
  code: PlanCodeValue;
  monthlyCredits: number;
  maxStorageMb: number;
  maxCalendars: number;
  maxVoiceSecondsPerNote: number;
}

export const ATTACHMENT_LIMITS = {
  MAX_VOICE_SECONDS: 300,
  MAX_IMAGES_PER_NOTE: 3,
  MAX_AUDIO_PER_NOTE: 2,
  MAX_PDFS_PER_NOTE: 3,
  MAX_IMAGE_DIMENSION_PX: 1600,
  MAX_IMAGE_BYTES: 5 * 1024 * 1024,
  MAX_PDF_BYTES: 10 * 1024 * 1024,
  MAX_PDF_PAGES: 15,
  MAX_AUDIO_BYTES: 25 * 1024 * 1024,
  MAX_OFFLINE_ATTACHMENTS: 5,
} as const;

export const ALLOWED_MIME_TYPES = {
  audio: [
    'audio/webm',
    'audio/webm;codecs=opus',
    'audio/ogg',
    'audio/ogg;codecs=opus',
    'audio/mp4',
    'audio/aac',
    'audio/mpeg',
    'audio/wav',
    'audio/x-m4a',
  ],
  image: ['image/png', 'image/jpeg', 'image/webp'],
  pdf: ['application/pdf'],
} as const;

export function getMaxAttachmentBytes(kind: AttachmentKindValue): number {
  switch (kind) {
    case 'audio':
      return ATTACHMENT_LIMITS.MAX_AUDIO_BYTES;
    case 'image':
      return ATTACHMENT_LIMITS.MAX_IMAGE_BYTES;
    case 'pdf':
      return ATTACHMENT_LIMITS.MAX_PDF_BYTES;
  }
}

const SAFE_AUDIO_CODEC_PARAM_REGEX = /^codecs=[a-z0-9._,-]{1,48}$/;

export function canonicalizeAllowedMimeType(
  kind: AttachmentKindValue,
  mimeType: string,
): string | null {
  const normalized = mimeType.trim().toLowerCase().replace(/\s+/g, '');
  if (normalized.length === 0 || /[\r\n]/.test(normalized)) {
    return null;
  }
  const allowedList: readonly string[] = ALLOWED_MIME_TYPES[kind];
  if (allowedList.includes(normalized)) {
    return normalized;
  }
  if (kind !== 'audio') {
    return null;
  }
  const parts = normalized.split(';');
  const baseMime = parts[0];
  if (!baseMime || !allowedList.includes(baseMime)) {
    return null;
  }
  if (parts.length === 1) {
    return baseMime;
  }
  if (parts.length === 2 && SAFE_AUDIO_CODEC_PARAM_REGEX.test(parts[1] ?? '')) {
    return `${baseMime};${parts[1]}`;
  }
  return null;
}

export function isAllowedMimeType(kind: AttachmentKindValue, mimeType: string): boolean {
  return canonicalizeAllowedMimeType(kind, mimeType) !== null;
}

export const TAG_SLUG_MAX_LENGTH = 32;

export function normalizeTagSlug(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, TAG_SLUG_MAX_LENGTH)
    .replace(/-+$/g, '');
}

export const CREDIT_WEIGHTS = {
  TEXT_EXTRACT: 1,
  RECONCILE: 1,
  VOICE_PER_MINUTE: 1,
  IMAGE_VISION: 2,
  PDF_DIGITAL: 1,
  PDF_SCANNED_PER_5_PAGES: 2,
  PDF_SCANNED_PAGE_CHUNK: 5,
  MAX_VOICE_SECONDS: 300,
  MIN_VOICE_CREDITS: 1,
  MAX_VOICE_CREDITS: 5,
  MAX_IMAGES_PER_NOTE: 3,
  MAX_PDF_PAGES: 15,
} as const;

export const PLAN_DEFAULTS: Readonly<Record<PlanCodeValue, PlanDefinitionValue>> = {
  beta_free: {
    code: 'beta_free',
    monthlyCredits: 100,
    maxStorageMb: 150,
    maxCalendars: 1,
    maxVoiceSecondsPerNote: 300,
  },
  pro: {
    code: 'pro',
    monthlyCredits: 2000,
    maxStorageMb: 5120,
    maxCalendars: 5,
    maxVoiceSecondsPerNote: 300,
  },
};

export {
  expandPlainDateRecurrence,
  expandRecurrenceWindow,
  getWeekdayCodeForDateIso,
  isRecurrenceRuleEndedBefore,
  parseRecurrenceRule,
} from './recurrence';
export type {
  ExpandedRecurrenceInstance,
  ExpandPlainDateRecurrenceInput,
  ExpandRecurrenceInput,
  ParsedRecurrenceRule,
  RecurrenceFrequency,
  RecurrenceWeekday,
} from './recurrence';
