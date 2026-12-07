import { z } from 'zod';
import { ApiErrorCodeSchema, IdSchema, IsoDateTimeSchema } from './common';

export const NoteCaptureTypeSchema = z.enum(['text', 'voice', 'image', 'pdf', 'mixed']);
export type NoteCaptureType = z.infer<typeof NoteCaptureTypeSchema>;

export const NoteAiStatusSchema = z.enum([
  'none',
  'queued',
  'processing',
  'ready',
  'failed',
  'quota_blocked',
]);
export type NoteAiStatus = z.infer<typeof NoteAiStatusSchema>;

export const AttachmentKindSchema = z.enum(['audio', 'image', 'pdf']);
export type AttachmentKind = z.infer<typeof AttachmentKindSchema>;

export const AttachmentUploadStatusSchema = z.enum(['pending', 'uploaded', 'processed', 'failed']);
export type AttachmentUploadStatus = z.infer<typeof AttachmentUploadStatusSchema>;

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

export function getMaxAttachmentBytes(kind: AttachmentKind): number {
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

export function canonicalizeAllowedMimeType(kind: AttachmentKind, mimeType: string): string | null {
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

export function isAllowedMimeType(kind: AttachmentKind, mimeType: string): boolean {
  return canonicalizeAllowedMimeType(kind, mimeType) !== null;
}

export const NoteAttachmentSchema = z.object({
  id: IdSchema,
  noteId: IdSchema,
  userId: IdSchema,
  kind: AttachmentKindSchema,
  mimeType: z.string().trim().min(1).max(128),
  fileName: z.string().trim().min(1).max(255),
  sizeBytes: z.number().int().positive(),
  r2Key: z.string().min(1),
  uploadStatus: AttachmentUploadStatusSchema,
  durationSeconds: z
    .number()
    .int()
    .nonnegative()
    .max(ATTACHMENT_LIMITS.MAX_VOICE_SECONDS)
    .nullable(),
  widthPx: z.number().int().positive().nullable(),
  heightPx: z.number().int().positive().nullable(),
  pageCount: z.number().int().positive().max(ATTACHMENT_LIMITS.MAX_PDF_PAGES).nullable(),
  extractedText: z.string().nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type NoteAttachment = z.infer<typeof NoteAttachmentSchema>;

export const PresignAttachmentInputSchema = z
  .object({
    noteId: IdSchema,
    kind: AttachmentKindSchema,
    fileName: z.string().trim().min(1).max(255),
    mimeType: z.string().trim().min(1).max(128),
    sizeBytes: z.number().int().positive(),
    durationSeconds: z
      .number()
      .int()
      .positive()
      .max(ATTACHMENT_LIMITS.MAX_VOICE_SECONDS)
      .optional(),
    widthPx: z.number().int().positive().max(ATTACHMENT_LIMITS.MAX_IMAGE_DIMENSION_PX).optional(),
    heightPx: z.number().int().positive().max(ATTACHMENT_LIMITS.MAX_IMAGE_DIMENSION_PX).optional(),
    pageCount: z.number().int().positive().max(ATTACHMENT_LIMITS.MAX_PDF_PAGES).optional(),
  })
  .superRefine((data, ctx) => {
    if (!isAllowedMimeType(data.kind, data.mimeType)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mimeType'],
        message: `MIME type '${data.mimeType}' is not allowed for attachment kind '${data.kind}'`,
      });
    }

    const maxBytes = getMaxAttachmentBytes(data.kind);
    if (data.sizeBytes > maxBytes) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sizeBytes'],
        message: `Attachment size exceeds limit of ${maxBytes} bytes for kind '${data.kind}'`,
      });
    }
  });
export type PresignAttachmentInput = z.infer<typeof PresignAttachmentInputSchema>;

export const PresignAttachmentResponseSchema = z.object({
  attachmentId: IdSchema,
  r2Key: z.string().min(1),
  uploadUrl: z.string().url(),
  method: z.literal('PUT'),
  headers: z.record(z.string(), z.string()),
  expiresAt: IsoDateTimeSchema,
});
export type PresignAttachmentResponse = z.infer<typeof PresignAttachmentResponseSchema>;

export const ConfirmAttachmentInputSchema = z.object({
  attachmentId: IdSchema,
  noteId: IdSchema,
  sizeBytes: z.number().int().positive().optional(),
  durationSeconds: z.number().int().positive().max(ATTACHMENT_LIMITS.MAX_VOICE_SECONDS).optional(),
  widthPx: z.number().int().positive().max(ATTACHMENT_LIMITS.MAX_IMAGE_DIMENSION_PX).optional(),
  heightPx: z.number().int().positive().max(ATTACHMENT_LIMITS.MAX_IMAGE_DIMENSION_PX).optional(),
  pageCount: z.number().int().positive().max(ATTACHMENT_LIMITS.MAX_PDF_PAGES).optional(),
  triggerAi: z.boolean().optional(),
});
export type ConfirmAttachmentInput = z.infer<typeof ConfirmAttachmentInputSchema>;

export const NoteSchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  title: z.string().max(240).nullable(),
  body: z.string().max(100_000),
  transcript: z.string().max(100_000).nullable(),
  summary: z.string().max(2_000).nullable(),
  captureType: NoteCaptureTypeSchema,
  aiEnabled: z.boolean(),
  aiStatus: NoteAiStatusSchema,
  aiErrorCode: ApiErrorCodeSchema.nullable(),
  conflictCopyBody: z.string().max(100_000).nullable(),
  pinned: z.boolean(),
  archived: z.boolean(),
  tagSlugs: z.array(z.string().min(1).max(32)).optional(),
  attachments: z.array(NoteAttachmentSchema).optional(),
  version: z.number().int().nonnegative(),
  syncSeq: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable(),
});
export type Note = z.infer<typeof NoteSchema>;

export const CreateNoteInputSchema = z.object({
  id: IdSchema.optional(),
  title: z.string().trim().max(240).nullable().optional(),
  body: z.string().max(100_000),
  captureType: NoteCaptureTypeSchema.optional(),
  aiEnabled: z.boolean().optional(),
  tagSlugs: z.array(z.string().trim().min(1).max(32)).max(10).optional(),
  pinned: z.boolean().optional(),
  clientUpdatedAt: IsoDateTimeSchema.optional(),
});
export type CreateNoteInput = z.infer<typeof CreateNoteInputSchema>;

export const UpdateNoteInputSchema = z.object({
  title: z.string().trim().max(240).nullable().optional(),
  body: z.string().max(100_000).optional(),
  transcript: z.string().max(100_000).nullable().optional(),
  aiEnabled: z.boolean().optional(),
  tagSlugs: z.array(z.string().trim().min(1).max(32)).max(10).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  expectedVersion: z.number().int().nonnegative().optional(),
  clientUpdatedAt: IsoDateTimeSchema.optional(),
});
export type UpdateNoteInput = z.infer<typeof UpdateNoteInputSchema>;
