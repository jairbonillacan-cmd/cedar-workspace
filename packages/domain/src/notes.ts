import { z } from 'zod';
import { ApiErrorCodeSchema, IdSchema, IsoDateTimeSchema } from './common';
import {
  ALLOWED_MIME_TYPES,
  ATTACHMENT_KINDS,
  ATTACHMENT_LIMITS,
  ATTACHMENT_UPLOAD_STATUSES,
  NOTE_AI_STATUSES,
  NOTE_CAPTURE_TYPES,
  canonicalizeAllowedMimeType,
  getMaxAttachmentBytes,
  isAllowedMimeType,
} from './constants';

export {
  ALLOWED_MIME_TYPES,
  ATTACHMENT_KINDS,
  ATTACHMENT_LIMITS,
  ATTACHMENT_UPLOAD_STATUSES,
  NOTE_AI_STATUSES,
  NOTE_CAPTURE_TYPES,
  canonicalizeAllowedMimeType,
  getMaxAttachmentBytes,
  isAllowedMimeType,
};

export const NoteCaptureTypeSchema = z.enum(NOTE_CAPTURE_TYPES);
export type NoteCaptureType = z.infer<typeof NoteCaptureTypeSchema>;

export const NoteAiStatusSchema = z.enum(NOTE_AI_STATUSES);
export type NoteAiStatus = z.infer<typeof NoteAiStatusSchema>;

export const AttachmentKindSchema = z.enum(ATTACHMENT_KINDS);
export type AttachmentKind = z.infer<typeof AttachmentKindSchema>;

export const AttachmentUploadStatusSchema = z.enum(ATTACHMENT_UPLOAD_STATUSES);
export type AttachmentUploadStatus = z.infer<typeof AttachmentUploadStatusSchema>;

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
