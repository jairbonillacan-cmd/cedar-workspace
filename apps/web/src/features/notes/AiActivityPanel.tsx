import type {
  AiActivityEntry,
  AiActivityStatus,
  CreditActionType,
  CreditSummary,
} from '@cedar/domain';
import { type SupportedLocale, formatCredits } from '@cedar/i18n';
import { CreditMeter, cn } from '@cedar/ui';
import { Activity, Trash2, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo } from 'react';
import { isEscapeOwnedByLayerAbove } from '../../lib/escape-layer';
import './AiFeatures.css';
import type { SelectionQuickActionType } from './aiLocalExtractor';
import type { AiSyncMode } from './aiNoteScheduler';

export interface AiActivityDisplayEntry extends AiActivityEntry {
  readonly mode?: 'local' | 'remote';
  readonly itemsAccepted?: number;
  readonly quickAction?: SelectionQuickActionType | null;
  readonly label?: string | null;
}

export interface AiActivityPanelProps {
  readonly entries: readonly AiActivityDisplayEntry[];
  readonly credits?: CreditSummary | null;
  readonly aiSyncMode?: AiSyncMode;
  readonly locale?: SupportedLocale;
  readonly now?: Date;
  readonly onAiSyncModeChange?: (mode: AiSyncMode) => void;
  readonly onClose?: () => void;
  readonly onViewCreditDetails?: () => void;
  readonly onClearLocalHistory?: () => void;
  readonly className?: string;
}

function formatRelativeTimestamp(iso: string, locale: SupportedLocale, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const diffSeconds = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 1000));
  if (diffSeconds < 45) {
    return locale === 'en' ? 'Just now' : 'Ahora';
  }

  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return locale === 'en' ? `${diffMinutes}m ago` : `Hace ${diffMinutes} min`;
  }

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return locale === 'en' ? `${diffHours}h ago` : `Hace ${diffHours} h`;
  }

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) {
    return locale === 'en' ? 'Yesterday' : 'Ayer';
  }
  if (diffDays < 7) {
    return locale === 'en' ? `${diffDays}d ago` : `Hace ${diffDays} d`;
  }

  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
  }).format(date);
}

function formatActionLabel(entry: AiActivityDisplayEntry, locale: SupportedLocale): string {
  if (entry.label && entry.label.trim().length > 0) {
    return entry.label.trim();
  }

  if (entry.quickAction) {
    switch (entry.quickAction) {
      case 'make_task':
        return locale === 'en' ? 'Create task from selection' : 'Crear tarea desde selección';
      case 'extract_subtasks':
        return locale === 'en' ? 'Split selection into subtasks' : 'Dividir selección en subtareas';
      case 'summarize':
        return locale === 'en' ? 'Summarize selection' : 'Resumir selección';
      case 'clarify':
        return locale === 'en' ? 'Clarify selection' : 'Clarificar selección';
    }
  }

  const mapEs: Readonly<Record<CreditActionType, string>> = {
    text_extract: 'Análisis de nota',
    reconcile: 'Reconciliación de nota',
    voice_stt: 'Transcripción de voz',
    image_vision: 'Lectura de imagen',
    pdf_digital: 'Lectura de PDF',
    pdf_scanned: 'Lectura de PDF escaneado',
    refund: 'Reembolso de créditos',
    monthly_grant: 'Asignación mensual',
    topup: 'Saldo adicional',
  };

  const mapEn: Readonly<Record<CreditActionType, string>> = {
    text_extract: 'Note analysis',
    reconcile: 'Note reconciliation',
    voice_stt: 'Voice transcription',
    image_vision: 'Image reading',
    pdf_digital: 'PDF reading',
    pdf_scanned: 'Scanned PDF reading',
    refund: 'Credit refund',
    monthly_grant: 'Monthly grant',
    topup: 'Additional balance',
  };

  return locale === 'en' ? mapEn[entry.actionType] : mapEs[entry.actionType];
}

function formatModelLabel(entry: AiActivityDisplayEntry, locale: SupportedLocale): string {
  if (entry.mode === 'local' || entry.modelId === 'local-heuristic') {
    return locale === 'en' ? 'Local' : 'Local';
  }
  if (!entry.modelId) {
    return locale === 'en' ? 'Remote' : 'Remoto';
  }
  const slashIdx = entry.modelId.lastIndexOf('/');
  return slashIdx >= 0 ? entry.modelId.slice(slashIdx + 1) : entry.modelId;
}

function formatStatusLabel(status: AiActivityStatus, locale: SupportedLocale): string {
  if (locale === 'en') {
    switch (status) {
      case 'completed':
        return 'Completed';
      case 'processing':
        return 'Processing';
      case 'queued':
        return 'Queued';
      case 'failed':
        return 'Failed';
      case 'refunded':
        return 'Refunded';
    }
  }
  switch (status) {
    case 'completed':
      return 'Completado';
    case 'processing':
      return 'Procesando';
    case 'queued':
      return 'En cola';
    case 'failed':
      return 'Con error';
    case 'refunded':
      return 'Reembolsado';
  }
}

function formatItemsCount(entry: AiActivityDisplayEntry, locale: SupportedLocale): string {
  const acceptedCount = entry.itemsAccepted ?? entry.itemsCreated;
  const parts: string[] = [];

  if (acceptedCount > 0) {
    parts.push(
      locale === 'en'
        ? `${acceptedCount} ${acceptedCount === 1 ? 'item' : 'items'}`
        : `${acceptedCount} ${acceptedCount === 1 ? 'creado' : 'creados'}`,
    );
  }
  if (entry.itemsUpdated > 0) {
    parts.push(
      locale === 'en'
        ? `${entry.itemsUpdated} updated`
        : `${entry.itemsUpdated} ${entry.itemsUpdated === 1 ? 'actualizado' : 'actualizados'}`,
    );
  }
  if (entry.itemsDismissed > 0) {
    parts.push(
      locale === 'en'
        ? `${entry.itemsDismissed} dismissed`
        : `${entry.itemsDismissed} ${entry.itemsDismissed === 1 ? 'descartado' : 'descartados'}`,
    );
  }

  if (parts.length === 0) {
    return locale === 'en' ? 'No changes' : 'Sin cambios';
  }
  return parts.join(' · ');
}

export function AiActivityPanel({
  entries,
  credits = null,
  aiSyncMode,
  locale = 'es',
  now,
  onAiSyncModeChange,
  onClose,
  onViewCreditDetails,
  onClearLocalHistory,
  className,
}: AiActivityPanelProps): ReactNode {
  const headingId = useId();
  const referenceNow = useMemo(() => now ?? new Date(), [now]);

  const kpis = useMemo(() => {
    let totalTokens = 0;
    let totalActions = 0;
    let totalCredits = 0;
    for (const entry of entries) {
      totalTokens += (entry.inputTokens ?? 0) + (entry.outputTokens ?? 0);
      totalActions += (entry.itemsAccepted ?? entry.itemsCreated) + entry.itemsUpdated;
      if (entry.status !== 'refunded') {
        totalCredits += entry.creditsCharged;
      }
    }
    return {
      calls: entries.length,
      tokens: totalTokens,
      actions: totalActions,
      credits: totalCredits,
    };
  }, [entries]);

  useEffect(() => {
    if (!onClose || typeof window === 'undefined') {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isEscapeOwnedByLayerAbove(event)) {
          return;
        }
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            heading: 'AI activity',
            close: 'Close',
            clear: 'Clear history',
            recentCaption: 'Recent activity',
            emptyTitle: 'No activity recorded yet',
            emptyBody: 'Note extractions and quick selection actions will appear here.',
            refundedCredit: 'Refunded',
            localZeroCredit: '0 credits',
            syncModeLabel: 'Note sync',
            syncAuto: 'Automatic',
            syncReview: 'Review',
            kpiCalls: 'Calls',
            kpiTokens: 'Tokens',
            kpiActions: 'Actions',
            kpiCredits: 'Credits',
          }
        : {
            heading: 'Actividad IA',
            close: 'Cerrar',
            clear: 'Limpiar historial',
            recentCaption: 'Actividad reciente',
            emptyTitle: 'Aún no hay actividad registrada',
            emptyBody: 'Los análisis de notas y acciones rápidas aparecerán aquí.',
            refundedCredit: 'Reembolsado',
            localZeroCredit: '0 créditos',
            syncModeLabel: 'Modo de nota',
            syncAuto: 'Automático',
            syncReview: 'Revisar',
            kpiCalls: 'Llamadas',
            kpiTokens: 'Tokens',
            kpiActions: 'Acciones',
            kpiCredits: 'Créditos',
          },
    [locale],
  );

  const isInlineOverlay = Boolean(className?.includes('cedar-dock-card--inline'));

  return (
    <section
      aria-labelledby={headingId}
      data-testid="ai-activity-panel"
      className={cn('cedar-ai-activity', !isInlineOverlay && 'cedar-dock-reveal', className)}
    >
      <div className="cedar-ai-activity__ambient" aria-hidden="true" />
      <header className="cedar-ai-activity__header">
        <div className="cedar-ai-activity__heading-row">
          <Activity size={16} strokeWidth={1.5} aria-hidden="true" />
          <h2 id={headingId} className="cedar-ai-activity__title">
            {copy.heading}
          </h2>
        </div>

        <div className="cedar-ai-activity__header-actions">
          {onClearLocalHistory && entries.length > 0 ? (
            <button
              type="button"
              aria-label={copy.clear}
              title={copy.clear}
              className="cedar-ai-activity__icon-btn cedar-pressable"
              onClick={onClearLocalHistory}
            >
              <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : null}

          {onClose ? (
            <button
              type="button"
              aria-label={copy.close}
              title={copy.close}
              className="cedar-ai-activity__icon-btn cedar-pressable"
              onClick={onClose}
            >
              <X size={16} strokeWidth={1.6} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>

      <div className="cedar-ai-activity__body cedar-scroll-contain">
        {aiSyncMode && onAiSyncModeChange ? (
          <div className="cedar-ai-activity__mode-row" data-testid="ai-sync-mode-switch">
            <span className="cedar-ai-activity__mode-label">{copy.syncModeLabel}</span>
            <fieldset className="cedar-ai-activity__mode-pills" aria-label={copy.syncModeLabel}>
              <button
                type="button"
                className={cn(
                  'cedar-ai-activity__mode-pill cedar-pressable',
                  aiSyncMode === 'auto' && 'cedar-ai-activity__mode-pill--active',
                )}
                aria-pressed={aiSyncMode === 'auto'}
                onClick={() => onAiSyncModeChange('auto')}
              >
                {copy.syncAuto}
              </button>
              <button
                type="button"
                className={cn(
                  'cedar-ai-activity__mode-pill cedar-pressable',
                  aiSyncMode === 'review' && 'cedar-ai-activity__mode-pill--active',
                )}
                aria-pressed={aiSyncMode === 'review'}
                onClick={() => onAiSyncModeChange('review')}
              >
                {copy.syncReview}
              </button>
            </fieldset>
          </div>
        ) : null}

        {credits !== null ? (
          <div className="cedar-ai-activity__meter" data-testid="ai-activity-credit-meter">
            <CreditMeter
              variant="compact"
              remaining={credits.totalRemaining}
              monthlyAllowance={credits.monthlyAllowance}
              topupBalance={credits.topupBalance}
              planCode={credits.planCode}
              locale={locale}
              onViewDetails={onViewCreditDetails}
            />
          </div>
        ) : null}

        {entries.length > 0 ? (
          <div className="cedar-ai-activity__kpis" data-testid="ai-activity-kpis">
            <div className="cedar-ai-activity__kpi">
              <span className="cedar-ai-activity__kpi-val cedar-tabular">{kpis.calls}</span>
              <span className="cedar-ai-activity__kpi-label">{copy.kpiCalls}</span>
            </div>
            <div className="cedar-ai-activity__kpi">
              <span className="cedar-ai-activity__kpi-val cedar-tabular">{kpis.actions}</span>
              <span className="cedar-ai-activity__kpi-label">{copy.kpiActions}</span>
            </div>
            <div className="cedar-ai-activity__kpi">
              <span className="cedar-ai-activity__kpi-val cedar-tabular">
                {kpis.tokens > 0 ? kpis.tokens.toLocaleString(locale) : '—'}
              </span>
              <span className="cedar-ai-activity__kpi-label">{copy.kpiTokens}</span>
            </div>
            <div className="cedar-ai-activity__kpi">
              <span className="cedar-ai-activity__kpi-val cedar-tabular">{kpis.credits}</span>
              <span className="cedar-ai-activity__kpi-label">{copy.kpiCredits}</span>
            </div>
          </div>
        ) : null}

        {entries.length === 0 ? (
          <div className="cedar-ai-activity__empty" data-testid="ai-activity-empty">
            <p className="cedar-ai-activity__empty-title">{copy.emptyTitle}</p>
            <p className="cedar-ai-activity__empty-body">{copy.emptyBody}</p>
          </div>
        ) : (
          <div className="cedar-ai-activity__section">
            <span className="cedar-ai-activity__caption">{copy.recentCaption}</span>
            <ul className="cedar-ai-activity__list" aria-label={copy.recentCaption}>
              {entries.map((entry) => {
                const actionLabel = formatActionLabel(entry, locale);
                const modelLabel = formatModelLabel(entry, locale);
                const relativeTime = formatRelativeTimestamp(entry.createdAt, locale, referenceNow);
                const itemsLabel = formatItemsCount(entry, locale);
                const creditLabel =
                  entry.status === 'refunded'
                    ? copy.refundedCredit
                    : entry.creditsCharged === 0
                      ? copy.localZeroCredit
                      : formatCredits(entry.creditsCharged, locale);

                return (
                  <li
                    key={entry.id}
                    data-testid={`ai-activity-row-${entry.id}`}
                    data-status={entry.status}
                    className="cedar-ai-activity__row"
                  >
                    <div className="cedar-ai-activity__row-top">
                      <span className="cedar-ai-activity__row-lead">
                        <span
                          className="cedar-ai-activity__status-dot"
                          data-status={entry.status}
                          aria-hidden="true"
                        />
                        <span className="sr-only">{formatStatusLabel(entry.status, locale)}: </span>
                        <span className="cedar-ai-activity__row-title">{actionLabel}</span>
                      </span>

                      <time
                        dateTime={entry.createdAt}
                        className="cedar-ai-activity__time cedar-tabular"
                      >
                        {relativeTime}
                      </time>
                    </div>

                    {entry.summary ? (
                      <p className="cedar-ai-activity__summary">{entry.summary}</p>
                    ) : null}

                    <div className="cedar-ai-activity__meta">
                      <span className="cedar-ai-activity__model">{modelLabel}</span>
                      <span className="cedar-ai-activity__sep" aria-hidden="true">
                        ·
                      </span>
                      <span className="cedar-ai-activity__items cedar-tabular">{itemsLabel}</span>
                      <span className="cedar-ai-activity__credits cedar-tabular">
                        {creditLabel}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
