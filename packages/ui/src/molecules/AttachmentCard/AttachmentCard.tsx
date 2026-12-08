import type { AttachmentKind } from '@cedar/domain';
import {
  DEFAULT_LOCALE,
  type SupportedLocale,
  formatDuration,
  formatStorageBytes,
} from '@cedar/i18n';
import {
  AlertCircle,
  AudioLines,
  Check,
  Clock,
  FileText,
  Image as ImageIcon,
  LoaderCircle,
  X,
} from 'lucide-react';
import { type ComponentPropsWithoutRef, useState } from 'react';
import { cn } from '../../lib/cn';
import { resolveDefaultUiLocale } from '../../utils/default-locale';
import './AttachmentCard.css';

export type AttachmentCardStatus =
  | 'pending'
  | 'uploading'
  | 'uploaded'
  | 'processed'
  | 'failed'
  | 'quota_blocked';

export interface AttachmentCardLabels {
  openLabel: (fileName: string) => string;
  removeLabel: (fileName: string) => string;
  imagePreviewAlt: (fileName: string) => string;
  pagesLabel: (pageCount: number) => string;
  kindLabels: Record<AttachmentKind, string>;
  statusLabels: Record<AttachmentCardStatus, string>;
}

export interface AttachmentCardProps extends Omit<ComponentPropsWithoutRef<'article'>, 'children'> {
  kind: AttachmentKind;
  fileName: string;
  sizeBytes: number;
  status?: AttachmentCardStatus;
  previewUrl?: string;
  pageCount?: number | null;
  durationSeconds?: number | null;
  locale?: SupportedLocale;
  disabled?: boolean;
  onOpen?: () => void;
  onRemove?: () => void;
  labels?: Partial<AttachmentCardLabels>;
}

const DEFAULT_LABELS_BY_LOCALE: Record<SupportedLocale, AttachmentCardLabels> = {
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

function renderStatusIcon(status: AttachmentCardStatus) {
  switch (status) {
    case 'uploading':
      return (
        <LoaderCircle
          size={12}
          strokeWidth={1.5}
          className="cedar-attachment-card__status-spinner"
          aria-hidden="true"
        />
      );
    case 'processed':
      return <Check size={12} strokeWidth={1.5} aria-hidden="true" />;
    case 'failed':
    case 'quota_blocked':
      return <AlertCircle size={12} strokeWidth={1.5} aria-hidden="true" />;
    case 'pending':
      return <Clock size={12} strokeWidth={1.5} aria-hidden="true" />;
    case 'uploaded':
      return null;
  }
}

export function AttachmentCard({
  kind,
  fileName,
  sizeBytes,
  status = 'uploaded',
  previewUrl,
  pageCount,
  durationSeconds,
  locale,
  disabled = false,
  onOpen,
  onRemove,
  labels: labelOverrides,
  className,
  ...rest
}: AttachmentCardProps) {
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null);
  const resolvedLocale = locale ?? resolveDefaultUiLocale();

  const defaultLabels =
    DEFAULT_LABELS_BY_LOCALE[resolvedLocale] ?? DEFAULT_LABELS_BY_LOCALE[DEFAULT_LOCALE];

  const labels: AttachmentCardLabels = {
    openLabel: labelOverrides?.openLabel ?? defaultLabels.openLabel,
    removeLabel: labelOverrides?.removeLabel ?? defaultLabels.removeLabel,
    imagePreviewAlt: labelOverrides?.imagePreviewAlt ?? defaultLabels.imagePreviewAlt,
    pagesLabel: labelOverrides?.pagesLabel ?? defaultLabels.pagesLabel,
    kindLabels: {
      ...defaultLabels.kindLabels,
      ...labelOverrides?.kindLabels,
    },
    statusLabels: {
      ...defaultLabels.statusLabels,
      ...labelOverrides?.statusLabels,
    },
  };

  const showImageThumb = kind === 'image' && Boolean(previewUrl) && failedPreviewUrl !== previewUrl;
  const formattedSize = formatStorageBytes(sizeBytes, resolvedLocale);

  let primaryMeta: string | null = null;
  if (kind === 'pdf' && typeof pageCount === 'number' && pageCount > 0) {
    primaryMeta = labels.pagesLabel(Math.floor(pageCount));
  } else if (kind === 'audio' && typeof durationSeconds === 'number' && durationSeconds >= 0) {
    primaryMeta = formatDuration(durationSeconds);
  } else {
    primaryMeta = labels.kindLabels[kind];
  }

  const statusText = labels.statusLabels[status];

  const mainContent = (
    <>
      <span className="cedar-attachment-card__media">
        {showImageThumb ? (
          <img
            src={previewUrl}
            alt={labels.imagePreviewAlt(fileName)}
            width={44}
            height={44}
            loading="lazy"
            decoding="async"
            className="cedar-attachment-card__thumb"
            onError={() => setFailedPreviewUrl(previewUrl ?? null)}
          />
        ) : kind === 'pdf' ? (
          <FileText size={18} strokeWidth={1.5} aria-hidden="true" />
        ) : kind === 'audio' ? (
          <AudioLines size={18} strokeWidth={1.5} aria-hidden="true" />
        ) : (
          <ImageIcon size={18} strokeWidth={1.5} aria-hidden="true" />
        )}
      </span>

      <span className="cedar-attachment-card__info">
        <span className="cedar-attachment-card__filename">{fileName}</span>
        <span className="cedar-attachment-card__meta">
          {primaryMeta ? (
            <>
              <span>{primaryMeta}</span>
              <span className="cedar-attachment-card__meta-sep" aria-hidden="true">
                ·
              </span>
            </>
          ) : null}
          <span>{formattedSize}</span>
        </span>
      </span>
    </>
  );

  return (
    <article
      data-kind={kind}
      data-status={status}
      data-interactive={onOpen ? 'true' : undefined}
      data-disabled={disabled ? 'true' : undefined}
      className={cn('cedar-attachment-card', className)}
      {...rest}
    >
      <div className="cedar-attachment-card__layout">
        {onOpen ? (
          <button
            type="button"
            className="cedar-attachment-card__main cedar-attachment-card__main--interactive"
            aria-label={labels.openLabel(fileName)}
            disabled={disabled}
            onClick={onOpen}
          >
            {mainContent}
          </button>
        ) : (
          <div className="cedar-attachment-card__main">{mainContent}</div>
        )}

        <div className="cedar-attachment-card__trailing">
          <span className="cedar-attachment-card__status" data-status={status}>
            {renderStatusIcon(status)}
            <span
              className={status === 'uploading' ? 'cedar-shimmer-text' : undefined}
              data-text={status === 'uploading' ? statusText : undefined}
            >
              {statusText}
            </span>
          </span>

          {onRemove ? (
            <button
              type="button"
              className="cedar-attachment-card__remove"
              aria-label={labels.removeLabel(fileName)}
              disabled={disabled}
              onClick={onRemove}
            >
              <X size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
