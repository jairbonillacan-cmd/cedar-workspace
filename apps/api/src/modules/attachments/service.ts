import {
  ATTACHMENT_LIMITS,
  type ApiErrorCode,
  type AttachmentKind,
  type AttachmentUploadStatus,
  type ConfirmAttachmentInput,
  ConfirmAttachmentInputSchema,
  type NoteAttachment,
  PLAN_DEFAULTS,
  type PlanCode,
  type PresignAttachmentInput,
  PresignAttachmentInputSchema,
  type PresignAttachmentResponse,
  canonicalizeAllowedMimeType,
  getMaxAttachmentBytes,
} from '@cedar/domain';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { type CedarDb, createDb } from '../../db/client';
import {
  creditBalances,
  noteAttachments,
  notes,
  planDefinitions,
  userSubscriptions,
} from '../../db/schema';
import { chunkArray } from '../../lib/d1-utils';
import { DEFAULT_UPLOAD_TOKEN_TTL_SECONDS, signUploadToken, verifyUploadToken } from './signing';

export class AttachmentError extends Error {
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
    this.name = 'AttachmentError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface AttachmentsServiceDeps {
  d1: D1Database;
  mediaBucket: R2Bucket;
  now?: () => Date;
  presignTtlSeconds?: number;
  onNoteSync?: (syncSeq: number) => void;
}

export interface PresignAttachmentOptions {
  apiUrl: string;
  signingSecret: string;
}

export interface UploadAttachmentInput {
  attachmentId: string;
  token: string;
  body: ReadableStream | null;
  contentLengthHeader: string | null;
  contentTypeHeader: string | null;
  signingSecret: string;
}

export interface UploadAttachmentResult {
  attachmentId: string;
  r2Key: string;
  uploadStatus: 'uploaded';
  sizeBytes: number;
}

export interface AttachmentContentResult {
  status: 200 | 206 | 416;
  body: ReadableStream | null;
  headers: Headers;
}

export interface DeleteAttachmentResult {
  deleted: true;
  syncSeq: number;
}

interface PlanEntitlements {
  planCode: PlanCode;
  monthlyCredits: number;
  maxStorageMb: number;
  maxVoiceSecondsPerNote: number;
}

interface RawAttachmentRow {
  id: string;
  note_id: string;
  user_id: string;
  kind: AttachmentKind;
  mime_type: string;
  file_name: string;
  size_bytes: number;
  r2_key: string;
  upload_status: AttachmentUploadStatus;
  duration_seconds: number | null;
  width_px: number | null;
  height_px: number | null;
  page_count: number | null;
  extracted_text: string | null;
  created_at: string;
  updated_at: string;
}

const BYTES_PER_MIB = 1024 * 1024;
const PENDING_ATTACHMENT_GRACE_SECONDS = 300;
export const PRESIGN_EXPIRY_MS =
  (DEFAULT_UPLOAD_TOKEN_TTL_SECONDS + PENDING_ATTACHMENT_GRACE_SECONDS) * 1000;
const DEFAULT_PENDING_CLEANUP_LIMIT = 100;
const MAGIC_HEADER_MAX_BYTES = 32;
const HEIF_BRANDS = new Set(['heic', 'heix', 'mif1', 'msf1', 'hevc']);

const INLINE_SAFE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/heic',
  'image/heif',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/aac',
  'audio/mpeg',
  'audio/wav',
  'audio/x-m4a',
]);

class UploadSizeExceededError extends Error {
  readonly bytesRead: number;
  readonly maxAllowedBytes: number;

  constructor(bytesRead: number, maxAllowedBytes: number) {
    super('Uploaded payload exceeded authorized size limit');
    this.name = 'UploadSizeExceededError';
    this.bytesRead = bytesRead;
    this.maxAllowedBytes = maxAllowedBytes;
  }
}

class MagicByteMismatchError extends Error {
  readonly mimeType: string;

  constructor(mimeType: string) {
    super(`Uploaded file content does not match declared MIME type '${mimeType}'`);
    this.name = 'MagicByteMismatchError';
    this.mimeType = mimeType;
  }
}

class EmptyUploadError extends Error {
  constructor() {
    super('Uploaded attachment cannot be empty');
    this.name = 'EmptyUploadError';
  }
}

function readAscii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function getRequiredMagicHeaderBytes(mimeType: string): number {
  switch (getBaseMimeType(mimeType)) {
    case 'image/jpeg':
      return 3;
    case 'image/png':
      return 8;
    case 'image/webp':
    case 'image/heic':
    case 'image/heif':
    case 'audio/wav':
      return 12;
    case 'application/pdf':
      return 5;
    case 'audio/webm':
    case 'audio/ogg':
      return 4;
    case 'audio/mpeg':
      return 3;
    case 'audio/mp4':
    case 'audio/x-m4a':
    case 'audio/aac':
      return 8;
    default:
      return MAGIC_HEADER_MAX_BYTES;
  }
}

/**
 * Verifies strict magic-byte file signatures against a declared attachment MIME type.
 */
export function matchesAttachmentMagicBytes(mimeType: string, bytes: Uint8Array): boolean {
  const baseMime = getBaseMimeType(mimeType);
  switch (baseMime) {
    case 'image/jpeg':
      return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/png':
      return (
        bytes.byteLength >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    case 'image/webp':
      return (
        bytes.byteLength >= 12 && readAscii4(bytes, 0) === 'RIFF' && readAscii4(bytes, 8) === 'WEBP'
      );
    case 'image/heic':
    case 'image/heif':
      return (
        bytes.byteLength >= 12 &&
        readAscii4(bytes, 4) === 'ftyp' &&
        HEIF_BRANDS.has(readAscii4(bytes, 8))
      );
    case 'application/pdf':
      return (
        bytes.byteLength >= 5 &&
        bytes[0] === 0x25 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x44 &&
        bytes[3] === 0x46 &&
        bytes[4] === 0x2d
      );
    case 'audio/webm':
      return (
        bytes.byteLength >= 4 &&
        bytes[0] === 0x1a &&
        bytes[1] === 0x45 &&
        bytes[2] === 0xdf &&
        bytes[3] === 0xa3
      );
    case 'audio/ogg':
      return bytes.byteLength >= 4 && readAscii4(bytes, 0) === 'OggS';
    case 'audio/wav':
      return (
        bytes.byteLength >= 12 && readAscii4(bytes, 0) === 'RIFF' && readAscii4(bytes, 8) === 'WAVE'
      );
    case 'audio/mpeg': {
      const isId3 =
        bytes.byteLength >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
      const isFrameSync =
        bytes.byteLength >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0;
      return isId3 || isFrameSync;
    }
    case 'audio/mp4':
    case 'audio/x-m4a':
    case 'audio/aac': {
      const isFtyp = bytes.byteLength >= 8 && readAscii4(bytes, 4) === 'ftyp';
      const isAdtsSync =
        bytes.byteLength >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xf6) === 0xf0;
      return isFtyp || isAdtsSync;
    }
    default:
      return false;
  }
}

function toUint8ArrayChunk(chunk: unknown): Uint8Array {
  if (chunk instanceof Uint8Array) {
    return chunk;
  }
  if (ArrayBuffer.isView(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  if (chunk instanceof ArrayBuffer) {
    return new Uint8Array(chunk);
  }
  throw new AttachmentError('VALIDATION_ERROR', 400, 'Upload stream contained non-binary data');
}

async function drainBoundedStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    const bytes = toUint8ArrayChunk(value);
    if (bytes.byteLength > 0) {
      chunks.push(bytes);
      totalBytes += bytes.byteLength;
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

const MIME_TO_EXTENSION: Readonly<Record<string, string>> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-m4a': 'm4a',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

function getCurrentPeriodYm(now: Date): string {
  return now.toISOString().slice(0, 7);
}

function getBaseMimeType(mimeType: string): string {
  const normalized = mimeType.trim().toLowerCase().replace(/\s+/g, '');
  return normalized.split(';')[0] ?? '';
}

function resolveSafeExtension(mimeType: string): string {
  const baseMime = getBaseMimeType(mimeType);
  const ext = MIME_TO_EXTENSION[baseMime];
  if (!ext) {
    throw new AttachmentError(
      'VALIDATION_ERROR',
      400,
      `Unsupported MIME type '${mimeType}' for attachment storage`,
    );
  }
  return ext;
}

function assertSafeKeySegment(segment: string, label: string): string {
  if (
    segment.length === 0 ||
    segment.includes('/') ||
    segment.includes('\\') ||
    segment.includes('..') ||
    segment.includes('\0')
  ) {
    throw new AttachmentError('VALIDATION_ERROR', 400, `Invalid ${label} identifier`);
  }
  return segment;
}

function stripControlChars(input: string): string {
  let result = '';
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    if (code >= 0x20 && code !== 0x7f) {
      result += input[index];
    }
  }
  return result;
}

function sanitizeFileName(rawFileName: string, fallbackExt: string): string {
  const leaf = rawFileName.replaceAll('\\', '/').split('/').pop() ?? '';
  const stripped = stripControlChars(leaf).trim();

  if (!stripped || stripped === '.' || stripped === '..') {
    return `attachment.${fallbackExt}`;
  }
  return stripped.slice(0, 255);
}

function sanitizeContentDispositionFileName(rawFileName: string, mimeType: string): string {
  const baseMime = getBaseMimeType(mimeType);
  const fallbackExt = MIME_TO_EXTENSION[baseMime] ?? 'bin';
  const base = sanitizeFileName(rawFileName, fallbackExt);
  let asciiSafe = '';
  for (let index = 0; index < base.length; index += 1) {
    const ch = base[index] ?? '';
    const code = base.charCodeAt(index);
    if (code < 0x20 || code > 0x7e || ch === '"' || ch === '\\' || ch === ';') {
      asciiSafe += '_';
    } else {
      asciiSafe += ch;
    }
  }
  const trimmed = asciiSafe.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    return `attachment.${fallbackExt}`;
  }
  return trimmed.slice(0, 255);
}

function buildContentDispositionHeader(
  storedMimeType: string,
  resolvedContentType: string,
  fileName: string,
): string {
  const storedBase = getBaseMimeType(storedMimeType);
  const resolvedBase = getBaseMimeType(resolvedContentType);
  if (
    storedBase !== 'application/pdf' &&
    resolvedBase !== 'application/pdf' &&
    INLINE_SAFE_MIME_TYPES.has(storedBase) &&
    INLINE_SAFE_MIME_TYPES.has(resolvedBase)
  ) {
    return 'inline';
  }
  const safeFileName = sanitizeContentDispositionFileName(fileName, storedMimeType);
  return `attachment; filename="${safeFileName}"`;
}

function parseContentLengthHeader(raw: string | null): number | null {
  if (raw === null || raw.trim().length === 0) {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new AttachmentError('VALIDATION_ERROR', 400, 'Invalid Content-Length header');
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new AttachmentError('VALIDATION_ERROR', 400, 'Content-Length must be a positive integer');
  }
  return parsed;
}

type ParsedByteRange =
  | { kind: 'invalid' }
  | { kind: 'suffix'; suffix: number }
  | { kind: 'offset'; offset: number; length?: number };

function parseSingleByteRange(rangeHeader: string): ParsedByteRange {
  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) {
    return { kind: 'invalid' };
  }

  const startStr = match[1] ?? '';
  const endStr = match[2] ?? '';

  if (startStr.length === 0 && endStr.length === 0) {
    return { kind: 'invalid' };
  }

  if (startStr.length === 0) {
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return { kind: 'invalid' };
    }
    return { kind: 'suffix', suffix };
  }

  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0) {
    return { kind: 'invalid' };
  }

  if (endStr.length === 0) {
    return { kind: 'offset', offset: start };
  }

  const end = Number(endStr);
  if (!Number.isSafeInteger(end) || end < start) {
    return { kind: 'invalid' };
  }

  return { kind: 'offset', offset: start, length: end - start + 1 };
}

function mapRawAttachmentRow(row: RawAttachmentRow): NoteAttachment {
  return {
    id: row.id,
    noteId: row.note_id,
    userId: row.user_id,
    kind: row.kind,
    mimeType: row.mime_type,
    fileName: row.file_name,
    sizeBytes: Number(row.size_bytes),
    r2Key: row.r2_key,
    uploadStatus: row.upload_status,
    durationSeconds: row.duration_seconds === null ? null : Number(row.duration_seconds),
    widthPx: row.width_px === null ? null : Number(row.width_px),
    heightPx: row.height_px === null ? null : Number(row.height_px),
    pageCount: row.page_count === null ? null : Number(row.page_count),
    extractedText: row.extracted_text,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class AttachmentsService {
  private readonly d1: D1Database;
  private readonly db: CedarDb;
  private readonly mediaBucket: R2Bucket;
  private readonly now: () => Date;
  private readonly presignTtlSeconds: number;
  private readonly pendingExpiryMs: number;
  private readonly onNoteSync?: (syncSeq: number) => void;

  constructor(deps: AttachmentsServiceDeps) {
    this.d1 = deps.d1;
    this.db = createDb(deps.d1);
    this.mediaBucket = deps.mediaBucket;
    this.now = deps.now ?? (() => new Date());
    this.presignTtlSeconds = deps.presignTtlSeconds ?? DEFAULT_UPLOAD_TOKEN_TTL_SECONDS;
    this.pendingExpiryMs =
      deps.presignTtlSeconds !== undefined ? deps.presignTtlSeconds * 1000 : PRESIGN_EXPIRY_MS;
    this.onNoteSync = deps.onNoteSync;
  }

  async presignAttachment(
    userId: string,
    rawInput: PresignAttachmentInput,
    options: PresignAttachmentOptions,
  ): Promise<PresignAttachmentResponse> {
    const parsed = PresignAttachmentInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AttachmentError('VALIDATION_ERROR', 400, 'Invalid attachment presign payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;

    const [noteRow] = await this.db
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.id, input.noteId), eq(notes.userId, userId), isNull(notes.deletedAt)))
      .limit(1);

    if (!noteRow) {
      throw new AttachmentError('NOT_FOUND', 404, 'Note not found');
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const pendingCutoffIso = new Date(nowDate.getTime() - this.pendingExpiryMs).toISOString();

    const perNoteLimitByKind: Record<AttachmentKind, { max: number; label: string }> = {
      image: { max: ATTACHMENT_LIMITS.MAX_IMAGES_PER_NOTE, label: 'images' },
      audio: { max: ATTACHMENT_LIMITS.MAX_AUDIO_PER_NOTE, label: 'audio recordings' },
      pdf: { max: ATTACHMENT_LIMITS.MAX_PDFS_PER_NOTE, label: 'PDF documents' },
    };
    const kindCap = perNoteLimitByKind[input.kind];
    const existingOfKindResult = await this.d1
      .prepare(
        `SELECT id
         FROM note_attachments
         WHERE note_id = ?
           AND user_id = ?
           AND kind = ?
           AND deleted_at IS NULL
           AND upload_status != 'failed'
           AND (
             upload_status NOT IN ('pending', 'uploading')
             OR (upload_status = 'pending' AND created_at > ?)
             OR (upload_status = 'uploading' AND updated_at > ?)
           )`,
      )
      .bind(input.noteId, userId, input.kind, pendingCutoffIso, pendingCutoffIso)
      .all<{ id: string }>();
    const existingOfKind = existingOfKindResult.results;

    if (existingOfKind.length >= kindCap.max) {
      throw new AttachmentError(
        'ATTACHMENT_LIMIT_EXCEEDED',
        400,
        `Maximum of ${kindCap.max} ${kindCap.label} per note exceeded`,
        {
          limit: kindCap.max,
          currentCount: existingOfKind.length,
        },
      );
    }

    const entitlements = await this.resolvePlanEntitlements(userId);

    if (
      input.kind === 'audio' &&
      input.durationSeconds !== undefined &&
      input.durationSeconds > entitlements.maxVoiceSecondsPerNote
    ) {
      throw new AttachmentError(
        'VALIDATION_ERROR',
        400,
        `Voice duration exceeds maximum of ${entitlements.maxVoiceSecondsPerNote} seconds`,
      );
    }

    const storageLimitBytes = entitlements.maxStorageMb * BYTES_PER_MIB;
    const storageBytesUsed = await this.getCurrentStorageBytesUsed(
      userId,
      getCurrentPeriodYm(nowDate),
    );
    const pendingBytes = await this.getPendingAttachmentBytes(userId, pendingCutoffIso);

    if (storageBytesUsed + pendingBytes + input.sizeBytes > storageLimitBytes) {
      throw new AttachmentError('STORAGE_QUOTA_EXCEEDED', 402, 'Storage quota exceeded', {
        storageBytesUsed,
        pendingBytes,
        requestedBytes: input.sizeBytes,
        storageLimitBytes,
      });
    }

    const attachmentId = crypto.randomUUID();
    const ext = resolveSafeExtension(input.mimeType);
    const safeUserId = assertSafeKeySegment(userId, 'user');
    const safeNoteId = assertSafeKeySegment(input.noteId, 'note');
    const r2Key = `users/${safeUserId}/notes/${safeNoteId}/${attachmentId}.${ext}`;
    const safeFileName = sanitizeFileName(input.fileName, ext);
    const canonicalMime = canonicalizeAllowedMimeType(input.kind, input.mimeType);
    if (!canonicalMime) {
      throw new AttachmentError('VALIDATION_ERROR', 400, 'Unsupported attachment MIME type');
    }
    const mimeType = canonicalMime;
    const expiresAt = new Date(nowDate.getTime() + this.presignTtlSeconds * 1000).toISOString();

    const token = await signUploadToken(
      {
        attachmentId,
        userId,
        r2Key,
        sizeBytes: input.sizeBytes,
        mimeType,
        expiresAt,
      },
      options.signingSecret,
    );

    await this.db.insert(noteAttachments).values({
      id: attachmentId,
      noteId: input.noteId,
      userId,
      kind: input.kind,
      mimeType,
      fileName: safeFileName,
      sizeBytes: input.sizeBytes,
      r2Key,
      uploadStatus: 'pending',
      durationSeconds: input.durationSeconds ?? null,
      widthPx: input.widthPx ?? null,
      heightPx: input.heightPx ?? null,
      pageCount: input.pageCount ?? null,
      extractedText: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    });

    const baseUrl = options.apiUrl.trim().replace(/\/+$/, '');
    const uploadUrl = `${baseUrl}/v1/attachments/${encodeURIComponent(attachmentId)}/upload?token=${encodeURIComponent(token)}`;

    return {
      attachmentId,
      r2Key,
      uploadUrl,
      method: 'PUT',
      headers: {
        'Content-Type': mimeType,
      },
      expiresAt,
    };
  }

  async uploadAttachment(input: UploadAttachmentInput): Promise<UploadAttachmentResult> {
    if (!input.token || input.token.trim().length === 0) {
      throw new AttachmentError('UNAUTHORIZED', 401, 'Missing upload token');
    }

    const nowDate = this.now();
    const verified = await verifyUploadToken(
      input.token,
      { attachmentId: input.attachmentId },
      input.signingSecret,
      nowDate,
    );

    if (!verified.valid) {
      if (verified.reason === 'missing_secret') {
        throw new AttachmentError(
          'INTERNAL_ERROR',
          500,
          'Attachment upload signing secret is not configured',
        );
      }
      if (verified.reason === 'expired') {
        throw new AttachmentError('UNAUTHORIZED', 401, 'Upload token has expired');
      }
      throw new AttachmentError('UNAUTHORIZED', 401, 'Invalid upload token');
    }

    const claims = verified.payload;
    const declaredLength = parseContentLengthHeader(input.contentLengthHeader);
    if (declaredLength !== null && declaredLength > claims.sizeBytes) {
      throw new AttachmentError(
        'ATTACHMENT_LIMIT_EXCEEDED',
        413,
        'Upload payload exceeds presigned size limit',
        { maxSizeBytes: claims.sizeBytes, contentLength: declaredLength },
      );
    }

    if (input.contentTypeHeader !== null && input.contentTypeHeader.trim().length > 0) {
      const providedBase = getBaseMimeType(input.contentTypeHeader);
      const signedBase = getBaseMimeType(claims.mimeType);
      if (providedBase !== signedBase) {
        throw new AttachmentError(
          'VALIDATION_ERROR',
          400,
          'Content-Type does not match signed MIME type',
        );
      }
    }

    if (input.body === null) {
      throw new AttachmentError('VALIDATION_ERROR', 400, 'Upload request body is required');
    }

    const [attachmentRow] = await this.db
      .select()
      .from(noteAttachments)
      .where(
        and(
          eq(noteAttachments.id, claims.attachmentId),
          eq(noteAttachments.userId, claims.userId),
          isNull(noteAttachments.deletedAt),
        ),
      )
      .limit(1);

    if (!attachmentRow) {
      throw new AttachmentError('NOT_FOUND', 404, 'Attachment not found');
    }

    if (attachmentRow.r2Key !== claims.r2Key) {
      throw new AttachmentError('UNAUTHORIZED', 401, 'Invalid upload token');
    }

    const [noteRow] = await this.db
      .select({ id: notes.id })
      .from(notes)
      .where(
        and(
          eq(notes.id, attachmentRow.noteId),
          eq(notes.userId, claims.userId),
          isNull(notes.deletedAt),
        ),
      )
      .limit(1);

    if (!noteRow) {
      throw new AttachmentError('NOT_FOUND', 404, 'Parent note not found');
    }

    if (attachmentRow.uploadStatus !== 'pending') {
      throw new AttachmentError(
        'CONFLICT',
        409,
        `Attachment cannot be uploaded in '${attachmentRow.uploadStatus}' state`,
      );
    }

    const kindLimit = getMaxAttachmentBytes(attachmentRow.kind);
    const maxAllowedBytes = Math.min(claims.sizeBytes, kindLimit);
    if (declaredLength !== null && declaredLength > maxAllowedBytes) {
      throw new AttachmentError(
        'ATTACHMENT_LIMIT_EXCEEDED',
        413,
        'Upload payload exceeds authorized size limit',
        { maxSizeBytes: maxAllowedBytes, contentLength: declaredLength },
      );
    }

    const periodYm = getCurrentPeriodYm(nowDate);
    const entitlements = await this.resolvePlanEntitlements(claims.userId);
    const storageLimitBytes = entitlements.maxStorageMb * BYTES_PER_MIB;
    const currentStorage = await this.getCurrentStorageBytesUsed(claims.userId, periodYm);
    const expectedIncomingBytes = declaredLength ?? maxAllowedBytes;

    if (currentStorage + expectedIncomingBytes > storageLimitBytes) {
      throw new AttachmentError('STORAGE_QUOTA_EXCEEDED', 402, 'Storage quota exceeded', {
        storageBytesUsed: currentStorage,
        requestedBytes: expectedIncomingBytes,
        storageLimitBytes,
      });
    }

    // Atomically claim the pending row BEFORE touching R2 so concurrent uploads for the
    // same attachment fail immediately with 409 CONFLICT and never race on R2 writes/deletes.
    const claimNowIso = nowDate.toISOString();
    const claimedRow = await this.d1
      .prepare(
        `UPDATE note_attachments
         SET upload_status = 'uploading',
             updated_at = ?
         WHERE id = ?
           AND user_id = ?
           AND deleted_at IS NULL
           AND upload_status = 'pending'
         RETURNING id`,
      )
      .bind(claimNowIso, claims.attachmentId, claims.userId)
      .first<{ id: string }>();

    if (!claimedRow) {
      throw new AttachmentError(
        'CONFLICT',
        409,
        'Attachment upload is already in progress or completed',
      );
    }

    const releaseUploadingClaim = async (): Promise<void> => {
      await this.d1
        .prepare(
          `UPDATE note_attachments
           SET upload_status = 'pending',
               updated_at = ?
           WHERE id = ?
             AND user_id = ?
             AND deleted_at IS NULL
             AND upload_status = 'uploading'`,
        )
        .bind(this.now().toISOString(), claims.attachmentId, claims.userId)
        .run()
        .catch(() => undefined);
    };

    // Pipe body through a byte-counting and magic-byte-validating TransformStream that aborts
    // immediately if bytesRead exceeds min(claims.sizeBytes, kindLimit) or the leading <= 32
    // bytes do not match the signed MIME type, before committing bytes to R2.
    const requiredHeaderBytes = getRequiredMagicHeaderBytes(claims.mimeType);
    const headerBuffer = new Uint8Array(MAGIC_HEADER_MAX_BYTES);
    let headerFilled = 0;
    let magicVerified = false;
    const pendingHeaderChunks: Uint8Array[] = [];

    const streamState: {
      bytesRead: number;
      sizeExceededError: UploadSizeExceededError | null;
      magicMismatchError: MagicByteMismatchError | null;
      emptyUploadError: EmptyUploadError | null;
    } = {
      bytesRead: 0,
      sizeExceededError: null,
      magicMismatchError: null,
      emptyUploadError: null,
    };

    const byteLimiter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const bytes = toUint8ArrayChunk(chunk);
        streamState.bytesRead += bytes.byteLength;
        if (streamState.bytesRead > maxAllowedBytes) {
          const err = new UploadSizeExceededError(streamState.bytesRead, maxAllowedBytes);
          streamState.sizeExceededError = err;
          pendingHeaderChunks.length = 0;
          controller.error(err);
          return;
        }
        if (bytes.byteLength === 0) {
          return;
        }
        if (!magicVerified) {
          const remaining = MAGIC_HEADER_MAX_BYTES - headerFilled;
          if (remaining > 0) {
            const copyLen = Math.min(remaining, bytes.byteLength);
            headerBuffer.set(bytes.subarray(0, copyLen), headerFilled);
            headerFilled += copyLen;
          }
          pendingHeaderChunks.push(bytes);
          if (headerFilled >= requiredHeaderBytes) {
            if (
              !matchesAttachmentMagicBytes(claims.mimeType, headerBuffer.subarray(0, headerFilled))
            ) {
              const err = new MagicByteMismatchError(claims.mimeType);
              streamState.magicMismatchError = err;
              pendingHeaderChunks.length = 0;
              controller.error(err);
              return;
            }
            magicVerified = true;
            for (const buffered of pendingHeaderChunks) {
              controller.enqueue(buffered);
            }
            pendingHeaderChunks.length = 0;
          }
          return;
        }
        controller.enqueue(bytes);
      },
      flush(controller) {
        if (streamState.bytesRead === 0) {
          const err = new EmptyUploadError();
          streamState.emptyUploadError = err;
          controller.error(err);
          return;
        }
        if (!magicVerified) {
          if (
            !matchesAttachmentMagicBytes(claims.mimeType, headerBuffer.subarray(0, headerFilled))
          ) {
            const err = new MagicByteMismatchError(claims.mimeType);
            streamState.magicMismatchError = err;
            pendingHeaderChunks.length = 0;
            controller.error(err);
            return;
          }
          magicVerified = true;
          for (const buffered of pendingHeaderChunks) {
            controller.enqueue(buffered);
          }
          pendingHeaderChunks.length = 0;
        }
      },
    });

    const boundedStream = (input.body as ReadableStream<Uint8Array>).pipeThrough(byteLimiter);
    const putOptions = {
      onlyIf: { etagDoesNotMatch: '*' },
      httpMetadata: {
        contentType: claims.mimeType,
      },
      customMetadata: {
        attachmentId: claims.attachmentId,
        noteId: attachmentRow.noteId,
        userId: claims.userId,
      },
    } satisfies R2PutOptions & { onlyIf: R2Conditional };

    let wroteR2 = false;
    let r2Object: R2Object | null;
    try {
      if (typeof FixedLengthStream === 'function') {
        if (declaredLength !== null) {
          const fixedStream = new FixedLengthStream(declaredLength);
          r2Object = await this.mediaBucket.put(
            claims.r2Key,
            boundedStream.pipeThrough(fixedStream),
            putOptions,
          );
        } else {
          const bufferedBytes = await drainBoundedStream(boundedStream);
          if (bufferedBytes.byteLength <= 0) {
            throw new AttachmentError(
              'VALIDATION_ERROR',
              400,
              'Uploaded attachment cannot be empty',
            );
          }
          r2Object = await this.mediaBucket.put(claims.r2Key, bufferedBytes, putOptions);
        }
      } else {
        r2Object = await this.mediaBucket.put(claims.r2Key, boundedStream, putOptions);
      }
      if (r2Object !== null) {
        wroteR2 = true;
      }
    } catch (error) {
      if (wroteR2) {
        await this.mediaBucket.delete(claims.r2Key).catch(() => undefined);
      }
      await releaseUploadingClaim();
      if (streamState.sizeExceededError !== null || error instanceof UploadSizeExceededError) {
        throw new AttachmentError(
          'ATTACHMENT_LIMIT_EXCEEDED',
          413,
          'Uploaded payload exceeded authorized size limit',
          {
            maxSizeBytes: maxAllowedBytes,
            actualSize: streamState.sizeExceededError?.bytesRead ?? streamState.bytesRead,
          },
        );
      }
      if (streamState.emptyUploadError !== null || error instanceof EmptyUploadError) {
        throw new AttachmentError('VALIDATION_ERROR', 400, 'Uploaded attachment cannot be empty');
      }
      if (streamState.magicMismatchError !== null || error instanceof MagicByteMismatchError) {
        throw new AttachmentError(
          'VALIDATION_ERROR',
          400,
          'Uploaded file content does not match declared MIME type',
          { mimeType: claims.mimeType },
        );
      }
      if (error instanceof AttachmentError) {
        throw error;
      }
      if (declaredLength !== null && streamState.bytesRead !== declaredLength) {
        throw new AttachmentError(
          'VALIDATION_ERROR',
          400,
          'Uploaded payload length did not match Content-Length header',
          { contentLength: declaredLength, actualSize: streamState.bytesRead },
        );
      }
      throw error;
    }

    if (!r2Object) {
      // R2 conditional put (etagDoesNotMatch: '*') failed because an object already exists.
      // Never delete an object that this request did not write.
      await releaseUploadingClaim();
      throw new AttachmentError('CONFLICT', 409, 'Attachment object already exists in storage');
    }

    const actualSize = r2Object.size;
    if (actualSize <= 0) {
      if (wroteR2) {
        await this.mediaBucket.delete(claims.r2Key).catch(() => undefined);
      }
      await releaseUploadingClaim();
      throw new AttachmentError('VALIDATION_ERROR', 400, 'Uploaded attachment cannot be empty');
    }
    if (actualSize > maxAllowedBytes) {
      if (wroteR2) {
        await this.mediaBucket.delete(claims.r2Key).catch(() => undefined);
      }
      await releaseUploadingClaim();
      throw new AttachmentError(
        'ATTACHMENT_LIMIT_EXCEEDED',
        413,
        'Uploaded payload exceeded authorized size limit',
        { maxSizeBytes: maxAllowedBytes, actualSize },
      );
    }

    const nowIso = nowDate.toISOString();
    let batchResults: D1Result<Record<string, unknown>>[];
    try {
      await this.ensureCreditBalanceRow(
        claims.userId,
        periodYm,
        entitlements.monthlyCredits,
        nowIso,
      );

      batchResults = await this.d1.batch([
        this.d1
          .prepare(
            `SELECT upload_status
             FROM note_attachments
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
          )
          .bind(claims.attachmentId, claims.userId),
        this.d1
          .prepare(
            `SELECT storage_bytes_used
             FROM credit_balances
             WHERE user_id = ? AND period_ym = ?`,
          )
          .bind(claims.userId, periodYm),
        this.d1
          .prepare(
            `UPDATE credit_balances
             SET storage_bytes_used = storage_bytes_used + ?,
                 updated_at = ?
             WHERE user_id = ?
               AND period_ym = ?
               AND (storage_bytes_used + ?) <= ?
               AND EXISTS (
                 SELECT 1 FROM note_attachments
                 WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND upload_status = 'uploading'
               )
             RETURNING storage_bytes_used`,
          )
          .bind(
            actualSize,
            nowIso,
            claims.userId,
            periodYm,
            actualSize,
            storageLimitBytes,
            claims.attachmentId,
            claims.userId,
          ),
        this.d1
          .prepare(
            `UPDATE note_attachments
             SET upload_status = 'uploaded',
                 size_bytes = ?,
                 updated_at = ?
             WHERE id = ?
               AND user_id = ?
               AND deleted_at IS NULL
               AND upload_status = 'uploading'
               AND changes() > 0
             RETURNING id`,
          )
          .bind(actualSize, nowIso, claims.attachmentId, claims.userId),
      ]);
    } catch (error) {
      if (wroteR2) {
        await this.mediaBucket.delete(claims.r2Key).catch(() => undefined);
      }
      await releaseUploadingClaim();
      throw error;
    }

    const beforeAttachment = batchResults[0]?.results[0] as
      | { upload_status: AttachmentUploadStatus | 'uploading' }
      | undefined;
    const beforeBalance = batchResults[1]?.results[0] as { storage_bytes_used: number } | undefined;
    const balanceUpdate = batchResults[2];
    const attachmentUpdate = batchResults[3];
    const balanceChanges = balanceUpdate?.meta.changes ?? balanceUpdate?.results.length ?? 0;
    const attachmentChanges =
      attachmentUpdate?.meta.changes ?? attachmentUpdate?.results.length ?? 0;

    if (balanceChanges === 0 || attachmentChanges === 0) {
      if (!beforeAttachment) {
        if (wroteR2) {
          await this.mediaBucket.delete(claims.r2Key).catch(() => undefined);
        }
        throw new AttachmentError('NOT_FOUND', 404, 'Attachment not found');
      }
      if (beforeAttachment.upload_status !== 'uploading') {
        if (
          wroteR2 &&
          beforeAttachment.upload_status !== 'uploaded' &&
          beforeAttachment.upload_status !== 'processed'
        ) {
          await this.mediaBucket.delete(claims.r2Key).catch(() => undefined);
        }
        throw new AttachmentError(
          'CONFLICT',
          409,
          `Attachment cannot be uploaded in '${beforeAttachment.upload_status}' state`,
        );
      }
      if (wroteR2) {
        await this.mediaBucket.delete(claims.r2Key).catch(() => undefined);
      }
      await releaseUploadingClaim();
      throw new AttachmentError('STORAGE_QUOTA_EXCEEDED', 402, 'Storage quota exceeded', {
        storageBytesUsed: Number(beforeBalance?.storage_bytes_used ?? currentStorage),
        requestedBytes: actualSize,
        storageLimitBytes,
      });
    }

    return {
      attachmentId: claims.attachmentId,
      r2Key: claims.r2Key,
      uploadStatus: 'uploaded',
      sizeBytes: actualSize,
    };
  }

  async confirmAttachment(
    userId: string,
    attachmentId: string,
    rawInput: ConfirmAttachmentInput,
  ): Promise<NoteAttachment> {
    const parsed = ConfirmAttachmentInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AttachmentError('VALIDATION_ERROR', 400, 'Invalid attachment confirm payload', {
        issues: parsed.error.flatten(),
      });
    }
    const input = parsed.data;

    if (input.attachmentId !== attachmentId) {
      throw new AttachmentError(
        'VALIDATION_ERROR',
        400,
        'Attachment id in path does not match request body',
      );
    }

    const [attachmentRow] = await this.db
      .select()
      .from(noteAttachments)
      .where(
        and(
          eq(noteAttachments.id, attachmentId),
          eq(noteAttachments.userId, userId),
          eq(noteAttachments.noteId, input.noteId),
          isNull(noteAttachments.deletedAt),
        ),
      )
      .limit(1);

    if (!attachmentRow) {
      throw new AttachmentError('NOT_FOUND', 404, 'Attachment not found');
    }

    const [noteRow] = await this.db
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.id, input.noteId), eq(notes.userId, userId), isNull(notes.deletedAt)))
      .limit(1);

    if (!noteRow) {
      throw new AttachmentError('NOT_FOUND', 404, 'Parent note not found');
    }

    const r2Head = await this.mediaBucket.head(attachmentRow.r2Key);
    if (!r2Head) {
      throw new AttachmentError(
        'VALIDATION_ERROR',
        400,
        'Attachment object not found in storage; upload before confirming',
      );
    }

    const actualSize = r2Head.size;
    const maxBytes = getMaxAttachmentBytes(attachmentRow.kind);
    if (actualSize <= 0 || actualSize > maxBytes) {
      throw new AttachmentError(
        'VALIDATION_ERROR',
        400,
        'Uploaded attachment size in storage is outside allowed bounds',
      );
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const periodYm = getCurrentPeriodYm(nowDate);
    const entitlements = await this.resolvePlanEntitlements(userId);
    const storageLimitBytes = entitlements.maxStorageMb * BYTES_PER_MIB;

    const nextDuration = input.durationSeconds ?? attachmentRow.durationSeconds;
    const nextWidth = input.widthPx ?? attachmentRow.widthPx;
    const nextHeight = input.heightPx ?? attachmentRow.heightPx;
    const nextPageCount = input.pageCount ?? attachmentRow.pageCount;

    if (
      attachmentRow.kind === 'audio' &&
      nextDuration !== null &&
      nextDuration > entitlements.maxVoiceSecondsPerNote
    ) {
      throw new AttachmentError(
        'VALIDATION_ERROR',
        400,
        `Voice duration exceeds maximum of ${entitlements.maxVoiceSecondsPerNote} seconds`,
      );
    }

    await this.ensureCreditBalanceRow(userId, periodYm, entitlements.monthlyCredits, nowIso);

    let effectiveStatus: AttachmentUploadStatus | 'uploading' = attachmentRow.uploadStatus as
      | AttachmentUploadStatus
      | 'uploading';
    let effectiveStoredSize = attachmentRow.sizeBytes;

    if (effectiveStatus === 'uploading') {
      throw new AttachmentError('CONFLICT', 409, 'Attachment upload is still in progress');
    }

    if (effectiveStatus === 'pending') {
      const pendingBatch = await this.d1.batch([
        this.d1
          .prepare(
            `SELECT upload_status, size_bytes
             FROM note_attachments
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
          )
          .bind(attachmentId, userId),
        this.d1
          .prepare(
            `SELECT storage_bytes_used
             FROM credit_balances
             WHERE user_id = ? AND period_ym = ?`,
          )
          .bind(userId, periodYm),
        this.d1
          .prepare(
            `UPDATE credit_balances
             SET storage_bytes_used = storage_bytes_used + ?,
                 updated_at = ?
             WHERE user_id = ?
               AND period_ym = ?
               AND (storage_bytes_used + ?) <= ?
               AND EXISTS (
                 SELECT 1 FROM note_attachments
                 WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND upload_status = 'pending'
               )
             RETURNING storage_bytes_used`,
          )
          .bind(
            actualSize,
            nowIso,
            userId,
            periodYm,
            actualSize,
            storageLimitBytes,
            attachmentId,
            userId,
          ),
        this.d1
          .prepare(
            `UPDATE note_attachments
             SET upload_status = 'uploaded',
                 size_bytes = ?,
                 duration_seconds = ?,
                 width_px = ?,
                 height_px = ?,
                 page_count = ?,
                 updated_at = ?
             WHERE id = ?
               AND user_id = ?
               AND deleted_at IS NULL
               AND upload_status = 'pending'
               AND changes() > 0
             RETURNING
               id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key,
               upload_status, duration_seconds, width_px, height_px, page_count,
               extracted_text, created_at, updated_at`,
          )
          .bind(
            actualSize,
            nextDuration,
            nextWidth,
            nextHeight,
            nextPageCount,
            nowIso,
            attachmentId,
            userId,
          ),
      ]);

      const beforeAttachment = pendingBatch[0]?.results[0] as
        | { upload_status: AttachmentUploadStatus; size_bytes: number }
        | undefined;
      const beforeBalance = pendingBatch[1]?.results[0] as
        | { storage_bytes_used: number }
        | undefined;
      const balanceUpdate = pendingBatch[2];
      const updatedPendingRow = pendingBatch[3]?.results[0] as RawAttachmentRow | undefined;
      const balanceChanges = balanceUpdate?.meta.changes ?? balanceUpdate?.results.length ?? 0;

      if (balanceChanges > 0 && updatedPendingRow) {
        const noteSyncBatch = await this.d1.batch([
          this.prepareBumpSyncCursor(userId, nowIso),
          this.d1
            .prepare(
              `UPDATE notes
               SET version = version + 1,
                   sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                   updated_at = ?
               WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
            )
            .bind(userId, nowIso, attachmentRow.noteId, userId),
        ]);
        const cursorRow = noteSyncBatch[0]?.results[0] as { current_seq?: number } | undefined;
        const syncSeq = cursorRow ? Number(cursorRow.current_seq) : 0;
        if (syncSeq > 0) {
          this.onNoteSync?.(syncSeq);
        }
        return mapRawAttachmentRow(updatedPendingRow);
      }

      if (!beforeAttachment) {
        throw new AttachmentError('NOT_FOUND', 404, 'Attachment not found');
      }

      if (beforeAttachment.upload_status === 'pending') {
        await this.mediaBucket.delete(attachmentRow.r2Key).catch(() => undefined);
        throw new AttachmentError('STORAGE_QUOTA_EXCEEDED', 402, 'Storage quota exceeded', {
          storageBytesUsed: Number(beforeBalance?.storage_bytes_used ?? 0),
          requestedBytes: actualSize,
          storageLimitBytes,
        });
      }

      if ((beforeAttachment.upload_status as string) === 'uploading') {
        throw new AttachmentError('CONFLICT', 409, 'Attachment upload is still in progress');
      }

      effectiveStatus = beforeAttachment.upload_status;
      effectiveStoredSize = Number(beforeAttachment.size_bytes);
    }

    if (
      (effectiveStatus === 'uploaded' || effectiveStatus === 'processed') &&
      actualSize > effectiveStoredSize
    ) {
      const growBatch = await this.d1.batch([
        this.d1
          .prepare(
            `SELECT storage_bytes_used
             FROM credit_balances
             WHERE user_id = ? AND period_ym = ?`,
          )
          .bind(userId, periodYm),
        this.d1
          .prepare(
            `UPDATE credit_balances
             SET storage_bytes_used = storage_bytes_used + (? - (
                   SELECT size_bytes
                   FROM note_attachments
                   WHERE id = ? AND user_id = ? AND deleted_at IS NULL
                 )),
                 updated_at = ?
             WHERE user_id = ?
               AND period_ym = ?
               AND EXISTS (
                 SELECT 1 FROM note_attachments
                 WHERE id = ? AND user_id = ? AND deleted_at IS NULL
                   AND upload_status IN ('uploaded', 'processed')
               )
               AND (
                 storage_bytes_used + (? - (
                   SELECT size_bytes
                   FROM note_attachments
                   WHERE id = ? AND user_id = ? AND deleted_at IS NULL
                 ))
               ) <= ?
             RETURNING storage_bytes_used`,
          )
          .bind(
            actualSize,
            attachmentId,
            userId,
            nowIso,
            userId,
            periodYm,
            attachmentId,
            userId,
            actualSize,
            attachmentId,
            userId,
            storageLimitBytes,
          ),
        this.d1
          .prepare(
            `UPDATE note_attachments
             SET size_bytes = ?,
                 duration_seconds = ?,
                 width_px = ?,
                 height_px = ?,
                 page_count = ?,
                 updated_at = ?
             WHERE id = ?
               AND user_id = ?
               AND deleted_at IS NULL
               AND changes() > 0
             RETURNING
               id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key,
               upload_status, duration_seconds, width_px, height_px, page_count,
               extracted_text, created_at, updated_at`,
          )
          .bind(
            actualSize,
            nextDuration,
            nextWidth,
            nextHeight,
            nextPageCount,
            nowIso,
            attachmentId,
            userId,
          ),
      ]);

      const beforeBalance = growBatch[0]?.results[0] as { storage_bytes_used: number } | undefined;
      const balanceUpdate = growBatch[1];
      const updatedGrowRow = growBatch[2]?.results[0] as RawAttachmentRow | undefined;
      const balanceChanges = balanceUpdate?.meta.changes ?? balanceUpdate?.results.length ?? 0;

      if (balanceChanges === 0 || !updatedGrowRow) {
        throw new AttachmentError('STORAGE_QUOTA_EXCEEDED', 402, 'Storage quota exceeded', {
          storageBytesUsed: Number(beforeBalance?.storage_bytes_used ?? 0),
          requestedBytes: actualSize - effectiveStoredSize,
          storageLimitBytes,
        });
      }

      const noteSyncBatch = await this.d1.batch([
        this.prepareBumpSyncCursor(userId, nowIso),
        this.d1
          .prepare(
            `UPDATE notes
             SET version = version + 1,
                 sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
          )
          .bind(userId, nowIso, attachmentRow.noteId, userId),
      ]);
      const cursorRow = noteSyncBatch[0]?.results[0] as { current_seq?: number } | undefined;
      const syncSeq = cursorRow ? Number(cursorRow.current_seq) : 0;
      if (syncSeq > 0) {
        this.onNoteSync?.(syncSeq);
      }

      return mapRawAttachmentRow(updatedGrowRow);
    }

    const statements: D1PreparedStatement[] = [];

    if (
      (effectiveStatus === 'uploaded' || effectiveStatus === 'processed') &&
      actualSize < effectiveStoredSize
    ) {
      statements.push(
        this.d1
          .prepare(
            `UPDATE credit_balances
             SET storage_bytes_used = MAX(
                   0,
                   storage_bytes_used + (? - (
                     SELECT size_bytes
                     FROM note_attachments
                     WHERE id = ? AND user_id = ? AND deleted_at IS NULL
                   ))
                 ),
                 updated_at = ?
             WHERE user_id = ? AND period_ym = ?
               AND EXISTS (
                 SELECT 1 FROM note_attachments
                 WHERE id = ? AND user_id = ? AND deleted_at IS NULL
                   AND upload_status IN ('uploaded', 'processed')
               )`,
          )
          .bind(actualSize, attachmentId, userId, nowIso, userId, periodYm, attachmentId, userId),
      );
    }

    const updateAttachmentIdx = statements.length;
    statements.push(
      this.d1
        .prepare(
          `UPDATE note_attachments
           SET size_bytes = ?,
               duration_seconds = ?,
               width_px = ?,
               height_px = ?,
               page_count = ?,
               updated_at = ?
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL
           RETURNING
             id, note_id, user_id, kind, mime_type, file_name, size_bytes, r2_key,
             upload_status, duration_seconds, width_px, height_px, page_count,
             extracted_text, created_at, updated_at`,
        )
        .bind(
          actualSize,
          nextDuration,
          nextWidth,
          nextHeight,
          nextPageCount,
          nowIso,
          attachmentId,
          userId,
        ),
    );

    const cursorIdx = statements.length;
    statements.push(this.prepareBumpSyncCursor(userId, nowIso));
    statements.push(
      this.d1
        .prepare(
          `UPDATE notes
           SET version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
        )
        .bind(userId, nowIso, attachmentRow.noteId, userId),
    );

    const results = await this.d1.batch(statements);
    const updatedRow = results[updateAttachmentIdx]?.results[0] as RawAttachmentRow | undefined;
    if (!updatedRow) {
      throw new AttachmentError('NOT_FOUND', 404, 'Attachment not found');
    }

    const cursorRow = results[cursorIdx]?.results[0] as { current_seq?: number } | undefined;
    const syncSeq = cursorRow ? Number(cursorRow.current_seq) : 0;
    if (syncSeq > 0) {
      this.onNoteSync?.(syncSeq);
    }

    return mapRawAttachmentRow(updatedRow);
  }

  async getAttachmentContent(
    userId: string,
    attachmentId: string,
    rangeHeader: string | null,
  ): Promise<AttachmentContentResult> {
    const [attachmentRow] = await this.db
      .select()
      .from(noteAttachments)
      .where(
        and(
          eq(noteAttachments.id, attachmentId),
          eq(noteAttachments.userId, userId),
          isNull(noteAttachments.deletedAt),
          inArray(noteAttachments.uploadStatus, ['uploaded', 'processed']),
        ),
      )
      .limit(1);

    if (!attachmentRow) {
      throw new AttachmentError('NOT_FOUND', 404, 'Attachment not found');
    }

    const [noteRow] = await this.db
      .select({ id: notes.id })
      .from(notes)
      .where(
        and(eq(notes.id, attachmentRow.noteId), eq(notes.userId, userId), isNull(notes.deletedAt)),
      )
      .limit(1);

    if (!noteRow) {
      throw new AttachmentError('NOT_FOUND', 404, 'Attachment not found');
    }

    if (rangeHeader !== null && rangeHeader.trim().length > 0) {
      const parsedRange = parseSingleByteRange(rangeHeader);
      if (parsedRange.kind === 'invalid') {
        const headObj = await this.mediaBucket.head(attachmentRow.r2Key);
        if (!headObj) {
          throw new AttachmentError('NOT_FOUND', 404, 'Attachment object not found');
        }
        const headers = new Headers({
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes */${headObj.size}`,
          'Cache-Control': 'private, max-age=3600',
        });
        return { status: 416, body: null, headers };
      }

      const r2Range: R2Range =
        parsedRange.kind === 'suffix'
          ? { suffix: parsedRange.suffix }
          : parsedRange.length !== undefined
            ? { offset: parsedRange.offset, length: parsedRange.length }
            : { offset: parsedRange.offset };

      const obj = await this.mediaBucket.get(attachmentRow.r2Key, { range: r2Range });
      if (!obj) {
        throw new AttachmentError('NOT_FOUND', 404, 'Attachment object not found');
      }

      const totalSize = obj.size;
      let startByte: number;
      let endByte: number;

      if (parsedRange.kind === 'suffix') {
        if (totalSize <= 0) {
          await obj.body.cancel().catch(() => undefined);
          return {
            status: 416,
            body: null,
            headers: new Headers({
              'Accept-Ranges': 'bytes',
              'Content-Range': 'bytes */0',
              'Cache-Control': 'private, max-age=3600',
            }),
          };
        }
        const sliceLen = Math.min(parsedRange.suffix, totalSize);
        startByte = totalSize - sliceLen;
        endByte = totalSize - 1;
      } else {
        if (totalSize <= 0 || parsedRange.offset >= totalSize) {
          await obj.body.cancel().catch(() => undefined);
          return {
            status: 416,
            body: null,
            headers: new Headers({
              'Accept-Ranges': 'bytes',
              'Content-Range': `bytes */${totalSize}`,
              'Cache-Control': 'private, max-age=3600',
            }),
          };
        }
        startByte = parsedRange.offset;
        endByte =
          parsedRange.length !== undefined
            ? Math.min(totalSize - 1, startByte + parsedRange.length - 1)
            : totalSize - 1;
      }

      const contentLength = endByte - startByte + 1;
      const resolvedContentType = obj.httpMetadata?.contentType ?? attachmentRow.mimeType;
      const headers = new Headers({
        'Content-Type': resolvedContentType,
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${startByte}-${endByte}/${totalSize}`,
        'Content-Length': String(contentLength),
        'Cache-Control': 'private, max-age=3600',
        'Content-Disposition': buildContentDispositionHeader(
          attachmentRow.mimeType,
          resolvedContentType,
          attachmentRow.fileName,
        ),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
      });
      if (obj.httpEtag) {
        headers.set('ETag', obj.httpEtag);
      }

      return {
        status: 206,
        body: obj.body,
        headers,
      };
    }

    const obj = await this.mediaBucket.get(attachmentRow.r2Key);
    if (!obj) {
      throw new AttachmentError('NOT_FOUND', 404, 'Attachment object not found');
    }

    const resolvedContentType = obj.httpMetadata?.contentType ?? attachmentRow.mimeType;
    const headers = new Headers({
      'Content-Type': resolvedContentType,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(obj.size),
      'Cache-Control': 'private, max-age=3600',
      'Content-Disposition': buildContentDispositionHeader(
        attachmentRow.mimeType,
        resolvedContentType,
        attachmentRow.fileName,
      ),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
    });
    if (obj.httpEtag) {
      headers.set('ETag', obj.httpEtag);
    }

    return {
      status: 200,
      body: obj.body,
      headers,
    };
  }

  async deleteAttachment(userId: string, attachmentId: string): Promise<DeleteAttachmentResult> {
    const [attachmentRow] = await this.db
      .select()
      .from(noteAttachments)
      .where(
        and(
          eq(noteAttachments.id, attachmentId),
          eq(noteAttachments.userId, userId),
          isNull(noteAttachments.deletedAt),
        ),
      )
      .limit(1);

    if (!attachmentRow) {
      throw new AttachmentError('NOT_FOUND', 404, 'Attachment not found');
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const targetPeriodYm = await this.findTargetCreditBalancePeriod(
      userId,
      getCurrentPeriodYm(nowDate),
    );

    const statements: D1PreparedStatement[] = [];

    if (targetPeriodYm !== null) {
      statements.push(
        this.d1
          .prepare(
            `UPDATE credit_balances
             SET storage_bytes_used = MAX(
                   0,
                   storage_bytes_used - COALESCE((
                     SELECT size_bytes
                     FROM note_attachments
                     WHERE id = ?
                       AND user_id = ?
                       AND deleted_at IS NULL
                       AND upload_status IN ('uploaded', 'processed')
                   ), 0)
                 ),
                 updated_at = ?
             WHERE user_id = ? AND period_ym = ?`,
          )
          .bind(attachmentId, userId, nowIso, userId, targetPeriodYm),
      );
    }

    const deleteIdx = statements.length;
    statements.push(
      this.d1
        .prepare(
          `DELETE FROM note_attachments
           WHERE id = ? AND user_id = ?
           RETURNING id`,
        )
        .bind(attachmentId, userId),
    );

    const cursorIdx = statements.length;
    statements.push(this.prepareBumpSyncCursor(userId, nowIso));

    statements.push(
      this.d1
        .prepare(
          `UPDATE notes
           SET version = version + 1,
               sync_seq = (SELECT current_seq FROM user_sync_cursors WHERE user_id = ?),
               updated_at = ?
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
        )
        .bind(userId, nowIso, attachmentRow.noteId, userId),
    );

    const results = await this.d1.batch(statements);
    const deletedRow = results[deleteIdx]?.results[0] as { id: string } | undefined;
    if (!deletedRow) {
      throw new AttachmentError('NOT_FOUND', 404, 'Attachment not found');
    }

    const cursorRow = results[cursorIdx]?.results[0] as { current_seq: number } | undefined;
    const syncSeq = cursorRow ? Number(cursorRow.current_seq) : 0;

    await this.mediaBucket.delete(attachmentRow.r2Key);

    return {
      deleted: true,
      syncSeq,
    };
  }

  private prepareBumpSyncCursor(userId: string, nowIso: string): D1PreparedStatement {
    return this.d1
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

  private async resolvePlanEntitlements(userId: string): Promise<PlanEntitlements> {
    const [subRow] = await this.db
      .select({
        planCode: userSubscriptions.planCode,
        status: userSubscriptions.status,
      })
      .from(userSubscriptions)
      .where(eq(userSubscriptions.userId, userId))
      .limit(1);

    const effectiveCode: PlanCode =
      subRow && (subRow.status === 'active' || subRow.status === 'trialing')
        ? subRow.planCode
        : 'beta_free';

    const [planRow] = await this.db
      .select()
      .from(planDefinitions)
      .where(eq(planDefinitions.code, effectiveCode))
      .limit(1);

    if (planRow) {
      return {
        planCode: planRow.code,
        monthlyCredits: planRow.monthlyCredits,
        maxStorageMb: planRow.maxStorageMb,
        maxVoiceSecondsPerNote: planRow.maxVoiceSecondsPerNote,
      };
    }

    const fallback = PLAN_DEFAULTS[effectiveCode];
    return {
      planCode: fallback.code,
      monthlyCredits: fallback.monthlyCredits,
      maxStorageMb: fallback.maxStorageMb,
      maxVoiceSecondsPerNote: fallback.maxVoiceSecondsPerNote,
    };
  }

  private async getPendingAttachmentBytes(
    userId: string,
    pendingCutoffIso: string,
  ): Promise<number> {
    const row = await this.d1
      .prepare(
        `SELECT COALESCE(SUM(size_bytes), 0) AS pending_bytes
         FROM note_attachments
         WHERE user_id = ?
           AND deleted_at IS NULL
           AND (
             (upload_status = 'pending' AND created_at > ?)
             OR (upload_status = 'uploading' AND updated_at > ?)
           )`,
      )
      .bind(userId, pendingCutoffIso, pendingCutoffIso)
      .first<{ pending_bytes: number }>();

    return row ? Number(row.pending_bytes) : 0;
  }

  private async getCurrentStorageBytesUsed(userId: string, periodYm: string): Promise<number> {
    const [currentRow] = await this.db
      .select({ storageBytesUsed: creditBalances.storageBytesUsed })
      .from(creditBalances)
      .where(and(eq(creditBalances.userId, userId), eq(creditBalances.periodYm, periodYm)))
      .limit(1);

    if (currentRow) {
      return currentRow.storageBytesUsed;
    }

    const [latestRow] = await this.db
      .select({ storageBytesUsed: creditBalances.storageBytesUsed })
      .from(creditBalances)
      .where(eq(creditBalances.userId, userId))
      .orderBy(desc(creditBalances.periodYm))
      .limit(1);

    return latestRow?.storageBytesUsed ?? 0;
  }

  private async ensureCreditBalanceRow(
    userId: string,
    periodYm: string,
    monthlyAllowance: number,
    nowIso: string,
  ): Promise<void> {
    const [existing] = await this.db
      .select({ periodYm: creditBalances.periodYm })
      .from(creditBalances)
      .where(and(eq(creditBalances.userId, userId), eq(creditBalances.periodYm, periodYm)))
      .limit(1);

    if (existing) {
      return;
    }

    const [priorRow] = await this.db
      .select({
        topupBalance: creditBalances.topupBalance,
        storageBytesUsed: creditBalances.storageBytesUsed,
      })
      .from(creditBalances)
      .where(eq(creditBalances.userId, userId))
      .orderBy(desc(creditBalances.periodYm))
      .limit(1);

    await this.db
      .insert(creditBalances)
      .values({
        userId,
        periodYm,
        monthlyAllowance,
        monthlyUsed: 0,
        topupBalance: priorRow?.topupBalance ?? 0,
        storageBytesUsed: priorRow?.storageBytesUsed ?? 0,
        updatedAt: nowIso,
      })
      .onConflictDoNothing();
  }

  private async findTargetCreditBalancePeriod(
    userId: string,
    currentPeriodYm: string,
  ): Promise<string | null> {
    const [currentRow] = await this.db
      .select({ periodYm: creditBalances.periodYm })
      .from(creditBalances)
      .where(and(eq(creditBalances.userId, userId), eq(creditBalances.periodYm, currentPeriodYm)))
      .limit(1);
    if (currentRow) {
      return currentRow.periodYm;
    }

    const [latestRow] = await this.db
      .select({ periodYm: creditBalances.periodYm })
      .from(creditBalances)
      .where(eq(creditBalances.userId, userId))
      .orderBy(desc(creditBalances.periodYm))
      .limit(1);

    return latestRow?.periodYm ?? null;
  }
}

export interface CleanupExpiredPendingAttachmentsOptions {
  d1: D1Database;
  mediaBucket?: R2Bucket;
  now?: Date;
  expiryMs?: number;
  limit?: number;
}

export interface CleanupExpiredPendingAttachmentsResult {
  checked: number;
  cleaned: number;
  r2Deleted: number;
  r2Failed: number;
}

/**
 * Marks abandoned `pending` and stale `uploading` attachments older than the presign expiry
 * window as `'failed'` (and soft-deleted) and deletes any unconfirmed R2 objects safely.
 */
export async function cleanupExpiredPendingAttachments(
  options: CleanupExpiredPendingAttachmentsOptions,
): Promise<CleanupExpiredPendingAttachmentsResult> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const expiryMs = options.expiryMs ?? PRESIGN_EXPIRY_MS;
  const limit = Math.max(
    1,
    Math.min(500, Math.trunc(options.limit ?? DEFAULT_PENDING_CLEANUP_LIMIT)),
  );
  const cutoffIso = new Date(now.getTime() - expiryMs).toISOString();

  const expiredPendingResult = await options.d1
    .prepare(
      `SELECT id, r2_key
       FROM note_attachments
       WHERE deleted_at IS NULL
         AND upload_status = 'pending'
         AND created_at <= ?
       ORDER BY created_at ASC
       LIMIT ?`,
    )
    .bind(cutoffIso, limit)
    .all<{ id: string; r2_key: string }>();

  const expiredRows: Array<{ id: string; r2_key: string }> = [...expiredPendingResult.results];
  const remainingLimit = limit - expiredRows.length;
  if (remainingLimit > 0) {
    const staleUploadingResult = await options.d1
      .prepare(
        `SELECT id, r2_key
         FROM note_attachments
         WHERE deleted_at IS NULL
           AND upload_status = 'uploading'
           AND updated_at <= ?
         ORDER BY updated_at ASC
         LIMIT ?`,
      )
      .bind(cutoffIso, remainingLimit)
      .all<{ id: string; r2_key: string }>();
    expiredRows.push(...staleUploadingResult.results);
  }

  if (expiredRows.length === 0) {
    return { checked: 0, cleaned: 0, r2Deleted: 0, r2Failed: 0 };
  }

  // Atomically guard the transition so an attachment uploaded concurrently (or a freshly claimed
  // in-flight upload) between SELECT and UPDATE is never invalidated or removed.
  const r2KeysToDelete: string[] = [];
  for (const idChunk of chunkArray(expiredRows.map((row) => row.id))) {
    const placeholders = idChunk.map(() => '?').join(', ');
    const updateResult = await options.d1
      .prepare(
        `UPDATE note_attachments
         SET upload_status = 'failed',
             deleted_at = ?,
             updated_at = ?
         WHERE id IN (${placeholders})
           AND deleted_at IS NULL
           AND (
             upload_status = 'pending'
             OR (upload_status = 'uploading' AND updated_at <= ?)
           )
         RETURNING id, r2_key`,
      )
      .bind(nowIso, nowIso, ...idChunk, cutoffIso)
      .all<{ id: string; r2_key: string }>();

    for (const updated of updateResult.results) {
      r2KeysToDelete.push(updated.r2_key);
    }
  }

  let r2Deleted = 0;
  let r2Failed = 0;
  if (options.mediaBucket && r2KeysToDelete.length > 0) {
    for (const keyChunk of chunkArray(r2KeysToDelete, 1000)) {
      try {
        await options.mediaBucket.delete(keyChunk);
        r2Deleted += keyChunk.length;
      } catch {
        r2Failed += keyChunk.length;
      }
    }
  }

  return {
    checked: expiredRows.length,
    cleaned: r2KeysToDelete.length,
    r2Deleted,
    r2Failed,
  };
}

export function createAttachmentsService(deps: AttachmentsServiceDeps): AttachmentsService {
  return new AttachmentsService(deps);
}
