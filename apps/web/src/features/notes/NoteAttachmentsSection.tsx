import type { SupportedLocale } from '@cedar/i18n';
import { AttachmentCard, type AttachmentCardLabels } from '@cedar/ui';
import type { ReactNode } from 'react';
import type { WorkspaceAttachment } from './useNotesWorkspace';

const ATTACHMENT_CARD_LABELS: Readonly<Record<SupportedLocale, AttachmentCardLabels>> = {
  es: {
    openLabel: (fileName) => `Abrir ${fileName}`,
    removeLabel: (fileName) => `Eliminar ${fileName}`,
    imagePreviewAlt: (fileName) => `Vista previa de ${fileName}`,
    pagesLabel: (pageCount) => (pageCount === 1 ? '1 página' : `${pageCount} páginas`),
    kindLabels: {
      audio: 'Audio',
      image: 'Imagen',
      pdf: 'PDF',
    },
    statusLabels: {
      pending: 'Pendiente',
      uploading: 'Subiendo…',
      uploaded: 'Subido',
      processed: 'Procesado',
      failed: 'Error al subir',
      quota_blocked: 'Sin créditos IA',
    },
  },
  en: {
    openLabel: (fileName) => `Open ${fileName}`,
    removeLabel: (fileName) => `Remove ${fileName}`,
    imagePreviewAlt: (fileName) => `Preview of ${fileName}`,
    pagesLabel: (pageCount) => (pageCount === 1 ? '1 page' : `${pageCount} pages`),
    kindLabels: {
      audio: 'Audio',
      image: 'Image',
      pdf: 'PDF',
    },
    statusLabels: {
      pending: 'Pending',
      uploading: 'Uploading…',
      uploaded: 'Uploaded',
      processed: 'Processed',
      failed: 'Upload failed',
      quota_blocked: 'No AI credits',
    },
  },
};

export interface NoteAttachmentsSectionProps {
  readonly headingId: string;
  readonly headingLabel: string;
  readonly attachments: readonly WorkspaceAttachment[];
  readonly locale: SupportedLocale;
  readonly onOpenAttachment: (attachment: WorkspaceAttachment) => void;
  readonly onRemoveAttachment: (attachment: WorkspaceAttachment) => void;
}

export function NoteAttachmentsSection({
  headingId,
  headingLabel,
  attachments,
  locale,
  onOpenAttachment,
  onRemoveAttachment,
}: NoteAttachmentsSectionProps): ReactNode {
  return (
    <section className="cedar-notes-editor__attachments cedar-flow-in" aria-labelledby={headingId}>
      <p id={headingId} className="cedar-notes-editor__section-label">
        {headingLabel}
      </p>
      <div className="cedar-notes-editor__attachments-grid">
        {attachments.map((attachment) => (
          <AttachmentCard
            key={attachment.id}
            kind={attachment.kind}
            fileName={attachment.fileName}
            sizeBytes={attachment.sizeBytes}
            status={attachment.status}
            previewUrl={attachment.kind === 'image' ? attachment.contentUrl : undefined}
            pageCount={attachment.pageCount}
            durationSeconds={attachment.durationSeconds}
            locale={locale}
            labels={ATTACHMENT_CARD_LABELS[locale]}
            onOpen={() => onOpenAttachment(attachment)}
            onRemove={() => onRemoveAttachment(attachment)}
          />
        ))}
      </div>
    </section>
  );
}

export default NoteAttachmentsSection;
