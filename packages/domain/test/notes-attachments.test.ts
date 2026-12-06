import { describe, expect, it } from 'vitest';
import {
  ALLOWED_MIME_TYPES,
  ATTACHMENT_LIMITS,
  ConfirmAttachmentInputSchema,
  CreateNoteInputSchema,
  NoteSchema,
  PresignAttachmentInputSchema,
  PresignAttachmentResponseSchema,
  UpdateNoteInputSchema,
  getMaxAttachmentBytes,
  isAllowedMimeType,
} from '../src/index';

describe('notes and attachment limits domain', () => {
  it('defines exact MVP attachment limits', () => {
    expect(ATTACHMENT_LIMITS.MAX_VOICE_SECONDS).toBe(300);
    expect(ATTACHMENT_LIMITS.MAX_IMAGES_PER_NOTE).toBe(3);
    expect(ATTACHMENT_LIMITS.MAX_IMAGE_DIMENSION_PX).toBe(1600);
    expect(ATTACHMENT_LIMITS.MAX_IMAGE_BYTES).toBe(5 * 1024 * 1024);
    expect(ATTACHMENT_LIMITS.MAX_PDF_BYTES).toBe(10 * 1024 * 1024);
    expect(ATTACHMENT_LIMITS.MAX_PDF_PAGES).toBe(15);
    expect(ATTACHMENT_LIMITS.MAX_AUDIO_BYTES).toBe(25 * 1024 * 1024);
    expect(ATTACHMENT_LIMITS.MAX_OFFLINE_ATTACHMENTS).toBe(5);
  });

  it('validates allowed MIME types including parameterized audio codecs and rejects unsafe types', () => {
    expect(ALLOWED_MIME_TYPES.image).toEqual(['image/png', 'image/jpeg', 'image/webp']);
    expect(ALLOWED_MIME_TYPES.pdf).toEqual(['application/pdf']);

    expect(isAllowedMimeType('audio', 'audio/webm')).toBe(true);
    expect(isAllowedMimeType('audio', 'audio/webm; codecs=opus')).toBe(true);
    expect(isAllowedMimeType('audio', 'AUDIO/MP4')).toBe(true);
    expect(isAllowedMimeType('image', 'image/webp')).toBe(true);
    expect(isAllowedMimeType('pdf', 'application/pdf')).toBe(true);

    expect(isAllowedMimeType('image', 'image/svg+xml')).toBe(false);
    expect(isAllowedMimeType('image', 'application/pdf')).toBe(false);
    expect(isAllowedMimeType('pdf', 'text/html')).toBe(false);
    expect(isAllowedMimeType('audio', 'video/mp4')).toBe(false);
  });

  it('enforces per-kind size, dimension, duration, page, and MIME limits in PresignAttachmentInputSchema', () => {
    expect(getMaxAttachmentBytes('image')).toBe(ATTACHMENT_LIMITS.MAX_IMAGE_BYTES);
    expect(getMaxAttachmentBytes('pdf')).toBe(ATTACHMENT_LIMITS.MAX_PDF_BYTES);
    expect(getMaxAttachmentBytes('audio')).toBe(ATTACHMENT_LIMITS.MAX_AUDIO_BYTES);

    expect(
      PresignAttachmentInputSchema.safeParse({
        noteId: 'note_01',
        kind: 'audio',
        fileName: 'voice-memo.webm',
        mimeType: 'audio/webm; codecs=opus',
        sizeBytes: ATTACHMENT_LIMITS.MAX_AUDIO_BYTES,
        durationSeconds: ATTACHMENT_LIMITS.MAX_VOICE_SECONDS,
      }).success,
    ).toBe(true);

    expect(
      PresignAttachmentInputSchema.safeParse({
        noteId: 'note_01',
        kind: 'audio',
        fileName: 'too-long.webm',
        mimeType: 'audio/webm',
        sizeBytes: 1024,
        durationSeconds: ATTACHMENT_LIMITS.MAX_VOICE_SECONDS + 1,
      }).success,
    ).toBe(false);

    expect(
      PresignAttachmentInputSchema.safeParse({
        noteId: 'note_01',
        kind: 'image',
        fileName: 'whiteboard.webp',
        mimeType: 'image/webp',
        sizeBytes: ATTACHMENT_LIMITS.MAX_IMAGE_BYTES,
        widthPx: ATTACHMENT_LIMITS.MAX_IMAGE_DIMENSION_PX,
        heightPx: 1200,
      }).success,
    ).toBe(true);

    expect(
      PresignAttachmentInputSchema.safeParse({
        noteId: 'note_01',
        kind: 'image',
        fileName: 'huge.webp',
        mimeType: 'image/webp',
        sizeBytes: ATTACHMENT_LIMITS.MAX_IMAGE_BYTES + 1,
      }).success,
    ).toBe(false);

    expect(
      PresignAttachmentInputSchema.safeParse({
        noteId: 'note_01',
        kind: 'image',
        fileName: 'too-wide.png',
        mimeType: 'image/png',
        sizeBytes: 500_000,
        widthPx: ATTACHMENT_LIMITS.MAX_IMAGE_DIMENSION_PX + 1,
      }).success,
    ).toBe(false);

    expect(
      PresignAttachmentInputSchema.safeParse({
        noteId: 'note_01',
        kind: 'pdf',
        fileName: 'receipt.pdf',
        mimeType: 'application/pdf',
        sizeBytes: ATTACHMENT_LIMITS.MAX_PDF_BYTES,
        pageCount: ATTACHMENT_LIMITS.MAX_PDF_PAGES,
      }).success,
    ).toBe(true);

    expect(
      PresignAttachmentInputSchema.safeParse({
        noteId: 'note_01',
        kind: 'pdf',
        fileName: 'too-many-pages.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 500_000,
        pageCount: ATTACHMENT_LIMITS.MAX_PDF_PAGES + 1,
      }).success,
    ).toBe(false);

    expect(
      PresignAttachmentInputSchema.safeParse({
        noteId: 'note_01',
        kind: 'image',
        fileName: 'script.svg',
        mimeType: 'image/svg+xml',
        sizeBytes: 2_048,
      }).success,
    ).toBe(false);
  });

  it('validates presign response, confirm input, and note schemas', () => {
    const presignRes = PresignAttachmentResponseSchema.parse({
      attachmentId: 'att_01',
      r2Key: 'users/user_01/notes/note_01/att_01.webp',
      uploadUrl: 'https://storage.cedar.local/upload/signed-token',
      method: 'PUT',
      headers: { 'content-type': 'image/webp' },
      expiresAt: '2026-12-06T16:30:00Z',
    });
    expect(presignRes.method).toBe('PUT');

    const confirm = ConfirmAttachmentInputSchema.parse({
      attachmentId: 'att_01',
      noteId: 'note_01',
      sizeBytes: 120_000,
      widthPx: 1600,
      heightPx: 900,
      triggerAi: true,
    });
    expect(confirm.triggerAi).toBe(true);

    const created = CreateNoteInputSchema.parse({
      body: 'Recordar llamar al dentista el jueves a las 10.',
      captureType: 'text',
      aiEnabled: true,
      tagSlugs: ['salud'],
    });
    expect(created.captureType).toBe('text');

    const updated = UpdateNoteInputSchema.parse({
      title: 'Cita dentista',
      expectedVersion: 1,
    });
    expect(updated.expectedVersion).toBe(1);

    const note = NoteSchema.parse({
      id: 'note_01',
      userId: 'user_01',
      title: 'Cita dentista',
      body: 'Recordar llamar al dentista el jueves a las 10.',
      transcript: null,
      summary: 'Llamar al dentista el jueves.',
      captureType: 'text',
      aiEnabled: true,
      aiStatus: 'ready',
      aiErrorCode: null,
      conflictCopyBody: null,
      pinned: false,
      archived: false,
      tagSlugs: ['salud'],
      version: 2,
      syncSeq: 14,
      createdAt: '2026-12-06T16:00:00Z',
      updatedAt: '2026-12-06T16:02:00Z',
      deletedAt: null,
    });
    expect(note.aiStatus).toBe('ready');
  });
});
