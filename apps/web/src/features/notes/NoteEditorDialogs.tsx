import { type SupportedLocale, formatStorageBytes } from '@cedar/i18n';
import { Button, ModalDialog } from '@cedar/ui';
import { Copy, FilePlus2, Image as ImageIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { WorkspaceAttachment } from './useNotesWorkspace';

export interface NoteEditorDialogsCopy {
  readonly openExternalLabel: string;
  readonly imagePreviewErrorTitle: string;
  readonly imagePreviewRetry: string;
  readonly conflictDialogTitle: string;
  readonly conflictDialogDesc: string;
  readonly copyConflictAction: string;
  readonly appendConflictAction: string;
  readonly dismissConflictAction: string;
}

export interface NoteEditorDialogsProps {
  readonly locale: SupportedLocale;
  readonly closeLabel: string;
  readonly previewAttachment: WorkspaceAttachment | null;
  readonly previewImageError: boolean;
  readonly onClosePreview: () => void;
  readonly onPreviewImageError: (hasError: boolean) => void;
  readonly conflictDialogOpen: boolean;
  readonly conflictCopyBody: string | null;
  readonly onConflictOpenChange: (open: boolean) => void;
  readonly onCopyConflict: () => void;
  readonly onAppendConflict: () => void;
  readonly onDismissConflict: () => void;
  readonly copy: NoteEditorDialogsCopy;
}

export function NoteEditorDialogs({
  locale,
  closeLabel,
  previewAttachment,
  previewImageError,
  onClosePreview,
  onPreviewImageError,
  conflictDialogOpen,
  conflictCopyBody,
  onConflictOpenChange,
  onCopyConflict,
  onAppendConflict,
  onDismissConflict,
  copy,
}: NoteEditorDialogsProps): ReactNode {
  return (
    <>
      <ModalDialog
        open={previewAttachment !== null}
        onOpenChange={(open) => {
          if (!open) {
            onClosePreview();
          }
        }}
        size="lg"
        title={previewAttachment?.fileName ?? ''}
        description={
          previewAttachment ? formatStorageBytes(previewAttachment.sizeBytes, locale) : undefined
        }
        closeLabel={closeLabel}
      >
        {previewAttachment?.kind === 'image' && previewAttachment.contentUrl ? (
          previewImageError ? (
            <output className="cedar-notes-editor__preview-fallback">
              <ImageIcon size={24} strokeWidth={1.5} aria-hidden="true" />
              <p className="cedar-notes-editor__preview-fallback-title">
                {copy.imagePreviewErrorTitle}
              </p>
              <p className="cedar-notes-editor__preview-pdf-meta">
                {previewAttachment.fileName} ·{' '}
                {formatStorageBytes(previewAttachment.sizeBytes, locale)}
              </p>
              <Button variant="secondary" size="sm" onClick={() => onPreviewImageError(false)}>
                {copy.imagePreviewRetry}
              </Button>
            </output>
          ) : (
            <img
              src={previewAttachment.contentUrl}
              alt={previewAttachment.fileName}
              width={previewAttachment.widthPx ?? 800}
              height={previewAttachment.heightPx ?? 600}
              decoding="async"
              className="cedar-notes-editor__preview-img"
              onError={() => onPreviewImageError(true)}
            />
          )
        ) : previewAttachment?.kind === 'pdf' && previewAttachment.contentUrl ? (
          <div className="cedar-notes-editor__preview-pdf">
            <p className="cedar-notes-editor__preview-pdf-meta">
              {previewAttachment.fileName} ·{' '}
              {formatStorageBytes(previewAttachment.sizeBytes, locale)}
            </p>
            <a
              href={previewAttachment.contentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="cedar-notes-editor__preview-link"
            >
              {copy.openExternalLabel}
            </a>
          </div>
        ) : null}
      </ModalDialog>

      <ModalDialog
        open={conflictDialogOpen && Boolean(conflictCopyBody)}
        onOpenChange={onConflictOpenChange}
        size="lg"
        title={copy.conflictDialogTitle}
        description={copy.conflictDialogDesc}
        closeLabel={closeLabel}
      >
        <div className="cedar-conflict-dialog">
          <pre className="cedar-conflict-dialog__body cedar-scroll-contain">
            {conflictCopyBody ?? ''}
          </pre>
          <div className="cedar-conflict-dialog__actions">
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Copy size={14} strokeWidth={1.5} aria-hidden="true" />}
              onClick={onCopyConflict}
            >
              {copy.copyConflictAction}
            </Button>
            <Button
              variant="primary"
              size="sm"
              leftIcon={<FilePlus2 size={14} strokeWidth={1.5} aria-hidden="true" />}
              onClick={onAppendConflict}
            >
              {copy.appendConflictAction}
            </Button>
            <Button variant="ghost" size="sm" onClick={onDismissConflict}>
              {copy.dismissConflictAction}
            </Button>
          </div>
        </div>
      </ModalDialog>
    </>
  );
}

export default NoteEditorDialogs;
