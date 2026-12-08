import type { CreditActionType, CreditLedgerEntry, CreditLedgerStatus } from '@cedar/domain';
import { type SupportedLocale, formatRelativeDate, formatShortDateTime } from '@cedar/i18n';
import {
  Badge,
  type BadgeTone,
  Button,
  CreditMeter,
  type CreditMeterLabels,
  Skeleton,
} from '@cedar/ui';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAuthState, useCredits } from '../../lib/auth-context';
import { useApiClient } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import { mapApiErrorMessage } from './settings-shared';

const DEFAULT_LEDGER_LIMIT = 20;

interface CreditsTabCopy {
  readonly notSignedIn: string;
  readonly refresh: string;
  readonly loadMoreLedger: string;
  readonly resetsOn: string;
  readonly monthlyCreditsLabel: string;
  readonly topupLabel: string;
  readonly storageLabel: string;
  readonly creditsProgressLabel: string;
  readonly storageProgressLabel: string;
  readonly lowCreditsNotice: string;
  readonly depletedCreditsNotice: string;
  readonly colAction: string;
  readonly colCost: string;
  readonly colDate: string;
  readonly colStatus: string;
  readonly colCredits: string;
  readonly actionLabels: Readonly<Record<CreditActionType, string>>;
  readonly statusLabels: Readonly<Record<CreditLedgerStatus, string>>;
}

const CREDITS_TAB_COPY: Readonly<Record<SupportedLocale, CreditsTabCopy>> = {
  es: {
    notSignedIn: 'Inicia sesión para ver los detalles de tu cuenta y sincronizar tus dispositivos',
    refresh: 'Actualizar',
    loadMoreLedger: 'Cargar más',
    resetsOn: 'Renueva el',
    monthlyCreditsLabel: 'Créditos del mes',
    topupLabel: 'Saldo adicional',
    storageLabel: 'Almacenamiento',
    creditsProgressLabel: 'Créditos mensuales disponibles',
    storageProgressLabel: 'Almacenamiento utilizado',
    lowCreditsNotice: 'Quedan pocos créditos de IA este mes',
    depletedCreditsNotice:
      'No quedan créditos de IA disponibles este mes. Tus notas manuales, tareas y calendario siguen funcionando sin pérdida de datos.',
    colAction: 'Acción',
    colCost: 'Consumo',
    colDate: 'Fecha',
    colStatus: 'Estado',
    colCredits: 'Créditos',
    actionLabels: {
      text_extract: 'Extracción de texto',
      reconcile: 'Reconciliación de nota',
      voice_stt: 'Transcripción de voz',
      image_vision: 'Análisis de imagen',
      pdf_digital: 'PDF digital',
      pdf_scanned: 'PDF escaneado',
      refund: 'Reembolso de créditos',
      monthly_grant: 'Asignación mensual',
      topup: 'Recarga adicional',
    },
    statusLabels: {
      reserved: 'Reservado',
      settled: 'Completado',
      refunded: 'Reembolsado',
    },
  },
  en: {
    notSignedIn: 'Sign in to manage your account and sync across devices',
    refresh: 'Refresh',
    loadMoreLedger: 'Load more',
    resetsOn: 'Resets on',
    monthlyCreditsLabel: 'Monthly credits',
    topupLabel: 'Top-up balance',
    storageLabel: 'Storage',
    creditsProgressLabel: 'Monthly credits remaining',
    storageProgressLabel: 'Storage used',
    lowCreditsNotice: 'Running low on AI credits this month',
    depletedCreditsNotice:
      'No AI credits remain for this month. Manual notes, tasks, and calendar continue working with zero data loss.',
    colAction: 'Action',
    colCost: 'Cost',
    colDate: 'Date',
    colStatus: 'Status',
    colCredits: 'Credits',
    actionLabels: {
      text_extract: 'Text extraction',
      reconcile: 'Note reconciliation',
      voice_stt: 'Voice transcription',
      image_vision: 'Image analysis',
      pdf_digital: 'Digital PDF',
      pdf_scanned: 'Scanned PDF',
      refund: 'Credit refund',
      monthly_grant: 'Monthly allowance',
      topup: 'Top-up credits',
    },
    statusLabels: {
      reserved: 'Reserved',
      settled: 'Settled',
      refunded: 'Refunded',
    },
  },
};

const WEIGHT_KEYS = [
  'credits.weightText',
  'credits.weightVoice',
  'credits.weightImage',
  'credits.weightPdfDigital',
  'credits.weightPdfScanned',
] as const;

interface ParsedWeightRow {
  readonly key: (typeof WEIGHT_KEYS)[number];
  readonly action: string;
  readonly cost: string;
}

function splitWeightCopy(raw: string): { readonly action: string; readonly cost: string } {
  const separatorIndex = raw.indexOf(':');
  if (separatorIndex === -1) {
    return { action: raw, cost: '' };
  }
  return {
    action: raw.slice(0, separatorIndex).trim(),
    cost: raw.slice(separatorIndex + 1).trim(),
  };
}

function getLedgerStatusTone(status: CreditLedgerStatus): BadgeTone {
  switch (status) {
    case 'settled':
      return 'success';
    case 'reserved':
      return 'warning';
    case 'refunded':
      return 'accent';
  }
}

const RESET_DATE_FORMATTERS: Readonly<Record<SupportedLocale, Intl.DateTimeFormat>> = {
  es: new Intl.DateTimeFormat('es', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }),
  en: new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }),
};

const SIGNED_DELTA_FORMATTERS: Readonly<Record<SupportedLocale, Intl.NumberFormat>> = {
  es: new Intl.NumberFormat('es', {
    signDisplay: 'exceptZero',
    maximumFractionDigits: 1,
  }),
  en: new Intl.NumberFormat('en', {
    signDisplay: 'exceptZero',
    maximumFractionDigits: 1,
  }),
};

function formatResetDate(isoDate: string, locale: SupportedLocale, prefix: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  const formatted = RESET_DATE_FORMATTERS[locale].format(parsed);
  return `${prefix} ${formatted}`;
}

function formatSignedDelta(delta: number, locale: SupportedLocale): string {
  const safeValue = Number.isFinite(delta) ? delta : 0;
  return SIGNED_DELTA_FORMATTERS[locale].format(safeValue);
}

/**
 * Preserves table ARIA semantics in Safari/VoiceOver when CSS switches table
 * elements to `display: block`/`grid` under narrow container queries.
 */
function applyStackedTableAriaRoles(table: HTMLTableElement | null): void {
  if (!table) {
    return;
  }
  table.setAttribute('role', 'table');
  for (const section of table.querySelectorAll('thead, tbody')) {
    section.setAttribute('role', 'rowgroup');
  }
  for (const row of table.querySelectorAll('tr')) {
    row.setAttribute('role', 'row');
  }
  for (const colHeader of table.querySelectorAll('thead th')) {
    colHeader.setAttribute('role', 'columnheader');
  }
  for (const rowHeader of table.querySelectorAll('tbody th')) {
    rowHeader.setAttribute('role', 'rowheader');
  }
  for (const cell of table.querySelectorAll('tbody td')) {
    cell.setAttribute('role', 'cell');
  }
}

export function SettingsCreditsTab(): ReactNode {
  const { locale, t } = useI18n();
  const { status, isLoading: isAuthLoading, refreshCredits } = useAuthState();
  const credits = useCredits();
  const apiClient = useApiClient();
  const copy = CREDITS_TAB_COPY[locale];

  const [ledgerItems, setLedgerItems] = useState<readonly CreditLedgerEntry[]>([]);
  const [ledgerNextCursor, setLedgerNextCursor] = useState<string | null>(null);
  const [ledgerHasMore, setLedgerHasMore] = useState(false);
  const [isLoadingMoreLedger, setIsLoadingMoreLedger] = useState(false);
  const [isLoadingSummary, setIsLoadingSummary] = useState(false);
  const [isLoadingLedger, setIsLoadingLedger] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [ledgerError, setLedgerError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const ensuredSummaryRef = useRef(false);
  const ledgerTableRef = useRef<HTMLTableElement | null>(null);
  const tRef = useRef(t);
  tRef.current = t;

  const weightsHeadingId = useId();
  const ledgerHeadingId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (ledgerItems.length > 0) {
      applyStackedTableAriaRoles(ledgerTableRef.current);
    }
  }, [ledgerItems]);

  const fetchLedger = useCallback(async (): Promise<void> => {
    setIsLoadingLedger(true);
    setLedgerError(null);
    try {
      const response = await apiClient.credits.getLedger({ limit: DEFAULT_LEDGER_LIMIT });
      if (!mountedRef.current) {
        return;
      }
      setLedgerItems(response.items);
      const nextCursor = response.nextCursor ?? null;
      setLedgerNextCursor(nextCursor);
      setLedgerHasMore(Boolean(response.hasMore && nextCursor));
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setLedgerError(mapApiErrorMessage(error, tRef.current));
    } finally {
      if (mountedRef.current) {
        setIsLoadingLedger(false);
      }
    }
  }, [apiClient]);

  const handleLoadMoreLedger = useCallback(async (): Promise<void> => {
    if (isLoadingMoreLedger || isLoadingLedger || !ledgerHasMore || !ledgerNextCursor) {
      return;
    }
    setIsLoadingMoreLedger(true);
    setLedgerError(null);
    try {
      const response = await apiClient.credits.getLedger({
        limit: DEFAULT_LEDGER_LIMIT,
        cursor: ledgerNextCursor,
      });
      if (!mountedRef.current) {
        return;
      }
      setLedgerItems((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const appended = response.items.filter((item) => !seen.has(item.id));
        return appended.length > 0 ? [...prev, ...appended] : prev;
      });
      const nextCursor = response.nextCursor ?? null;
      setLedgerNextCursor(nextCursor);
      setLedgerHasMore(Boolean(response.hasMore && nextCursor));
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setLedgerError(mapApiErrorMessage(error, tRef.current));
    } finally {
      if (mountedRef.current) {
        setIsLoadingMoreLedger(false);
      }
    }
  }, [apiClient, isLoadingLedger, isLoadingMoreLedger, ledgerHasMore, ledgerNextCursor]);

  const fetchSummary = useCallback(async (): Promise<void> => {
    setIsLoadingSummary(true);
    setSummaryError(null);
    try {
      await refreshCredits();
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setSummaryError(mapApiErrorMessage(error, tRef.current));
    } finally {
      if (mountedRef.current) {
        setIsLoadingSummary(false);
      }
    }
  }, [refreshCredits]);

  useEffect(() => {
    if (status === 'unauthenticated') {
      ensuredSummaryRef.current = false;
      setIsLoadingLedger(false);
      setIsLoadingMoreLedger(false);
      setLedgerItems([]);
      setLedgerNextCursor(null);
      setLedgerHasMore(false);
      setSummaryError(null);
      setLedgerError(null);
      return;
    }
    if (status === 'authenticated') {
      void fetchLedger();
    }
  }, [status, fetchLedger]);

  useEffect(() => {
    if (status !== 'authenticated') {
      return;
    }
    if (credits !== null) {
      ensuredSummaryRef.current = true;
      setSummaryError(null);
      return;
    }
    if (!ensuredSummaryRef.current) {
      ensuredSummaryRef.current = true;
      void fetchSummary();
    }
  }, [status, credits, fetchSummary]);

  const handleRefreshUsage = useCallback(() => {
    if (isLoadingSummary || isLoadingLedger || isLoadingMoreLedger) {
      return;
    }
    void Promise.all([fetchSummary(), fetchLedger()]);
  }, [fetchLedger, fetchSummary, isLoadingLedger, isLoadingMoreLedger, isLoadingSummary]);

  const creditMeterLabels = useMemo<Partial<CreditMeterLabels>>(
    () => ({
      title: t('credits.sectionTitle'),
      creditsProgressLabel: copy.creditsProgressLabel,
      storageProgressLabel: copy.storageProgressLabel,
      planBetaFree: t('credits.planBetaFree'),
      planPro: t('credits.planPro'),
      monthlyLabel: copy.monthlyCreditsLabel,
      topupLabel: copy.topupLabel,
      storageLabel: copy.storageLabel,
      lowNotice: copy.lowCreditsNotice,
      depletedNotice: copy.depletedCreditsNotice,
    }),
    [t, copy],
  );

  const weightRows = useMemo<readonly ParsedWeightRow[]>(
    () =>
      WEIGHT_KEYS.map((key) => {
        const parsed = splitWeightCopy(t(key));
        return { key, action: parsed.action, cost: parsed.cost };
      }),
    [t],
  );

  const isRefreshing = isLoadingSummary || isLoadingLedger;
  const showMeterSkeleton = (isAuthLoading || isLoadingSummary) && credits === null;
  const resetDateLabel = credits
    ? formatResetDate(credits.resetAt, locale, copy.resetsOn)
    : undefined;

  return (
    <>
      <div className="cedar-settings__panel-header">
        <h2 className="cedar-settings__panel-title">{t('settings.usageAndCredits')}</h2>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          pill
          leftIcon={<RefreshCw size={14} strokeWidth={1.5} />}
          loading={isRefreshing}
          loadingLabel={t('common.loading')}
          disabled={status === 'unauthenticated'}
          onClick={handleRefreshUsage}
        >
          {copy.refresh}
        </Button>
      </div>

      <div className="cedar-settings__surface-card">
        {showMeterSkeleton ? (
          <div className="cedar-settings__credits-skeleton" aria-busy="true">
            <div className="cedar-settings__skeleton-row">
              <Skeleton variant="text" width="9rem" height="1rem" />
              <Skeleton variant="rect" width="5rem" height="1.5rem" />
            </div>
            <Skeleton variant="rect" height="0.375rem" />
            <div className="cedar-settings__skeleton-row">
              <Skeleton variant="text" width="7rem" height="0.875rem" />
              <Skeleton variant="text" width="6rem" height="0.875rem" />
            </div>
            <Skeleton variant="rect" height="0.375rem" />
          </div>
        ) : summaryError !== null && credits === null ? (
          <div role="alert" className="cedar-settings__error-box">
            <span className="cedar-settings__error-copy">
              <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>{summaryError}</span>
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              pill
              onClick={() => void fetchSummary()}
            >
              {t('common.retry')}
            </Button>
          </div>
        ) : credits !== null ? (
          <CreditMeter
            variant="detailed"
            remaining={credits.totalRemaining}
            monthlyAllowance={credits.monthlyAllowance}
            topupBalance={credits.topupBalance}
            planCode={credits.planCode}
            storageBytesUsed={credits.storageBytesUsed}
            maxStorageBytes={credits.storageLimitBytes}
            showStorage
            resetDateLabel={resetDateLabel}
            locale={locale}
            labels={creditMeterLabels}
          />
        ) : (
          <div className="cedar-settings__empty">
            <p>{copy.notSignedIn}</p>
          </div>
        )}
      </div>

      {/* Credit weights card */}
      <div className="cedar-settings__surface-card">
        <h3 id={weightsHeadingId} className="cedar-settings__card-title">
          {t('credits.weightsTitle')}
        </h3>

        <section aria-labelledby={weightsHeadingId} className="cedar-settings__table-region">
          <table className="cedar-settings__table">
            <caption>{t('credits.weightsTitle')}</caption>
            <thead>
              <tr>
                <th scope="col">{copy.colAction}</th>
                <th scope="col" className="cedar-settings__cell-end">
                  {copy.colCost}
                </th>
              </tr>
            </thead>
            <tbody>
              {weightRows.map((row) => (
                <tr key={row.key}>
                  <th scope="row">{row.action}</th>
                  <td className="cedar-settings__cell-end">
                    <span className="cedar-settings__mono-value cedar-tabular">{row.cost}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      {/* Credit ledger card */}
      <div className="cedar-settings__surface-card">
        <h3 id={ledgerHeadingId} className="cedar-settings__card-title">
          {t('credits.ledgerTitle')}
        </h3>

        {isLoadingLedger && ledgerItems.length === 0 ? (
          <div className="cedar-settings__ledger-skeleton" aria-busy="true">
            <Skeleton variant="text" lines={3} />
          </div>
        ) : ledgerError !== null && ledgerItems.length === 0 ? (
          <div role="alert" className="cedar-settings__error-box">
            <span className="cedar-settings__error-copy">
              <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>{ledgerError}</span>
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              pill
              onClick={() => void fetchLedger()}
            >
              {t('common.retry')}
            </Button>
          </div>
        ) : ledgerItems.length === 0 ? (
          <div className="cedar-settings__empty">
            <p>{t('credits.ledgerEmpty')}</p>
          </div>
        ) : (
          <>
            <section aria-labelledby={ledgerHeadingId} className="cedar-settings__table-region">
              <table
                ref={ledgerTableRef}
                className="cedar-settings__table cedar-settings__table--ledger"
              >
                <caption>{t('credits.ledgerTitle')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{copy.colAction}</th>
                    <th scope="col">{copy.colDate}</th>
                    <th scope="col">{copy.colStatus}</th>
                    <th scope="col" className="cedar-settings__cell-end">
                      {copy.colCredits}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {ledgerItems.map((entry) => {
                    const sign =
                      entry.creditsDelta > 0
                        ? 'positive'
                        : entry.creditsDelta < 0
                          ? 'negative'
                          : 'zero';
                    const actionLabel = copy.actionLabels[entry.actionType];
                    const statusLabel = copy.statusLabels[entry.status];
                    const relativeDate = formatRelativeDate(entry.createdAt, locale);
                    const fullDate = formatShortDateTime(entry.createdAt, locale);

                    return (
                      <tr key={entry.id}>
                        <th scope="row">{actionLabel}</th>
                        <td className="cedar-settings__ledger-date-cell">
                          <time
                            dateTime={entry.createdAt}
                            title={fullDate}
                            className="cedar-settings__date"
                          >
                            {relativeDate || fullDate}
                          </time>
                        </td>
                        <td className="cedar-settings__ledger-status-cell">
                          <Badge size="sm" tone={getLedgerStatusTone(entry.status)}>
                            {statusLabel}
                          </Badge>
                        </td>
                        <td className="cedar-settings__cell-end cedar-settings__ledger-delta-cell">
                          <span className="cedar-settings__delta cedar-tabular" data-sign={sign}>
                            {formatSignedDelta(entry.creditsDelta, locale)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>

            {ledgerError !== null ? (
              <div role="alert" className="cedar-settings__error-box">
                <span className="cedar-settings__error-copy">
                  <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                  <span>{ledgerError}</span>
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  pill
                  onClick={() => void handleLoadMoreLedger()}
                >
                  {t('common.retry')}
                </Button>
              </div>
            ) : null}

            {ledgerHasMore ? (
              <div className="cedar-settings__ledger-footer">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  pill
                  loading={isLoadingMoreLedger}
                  loadingLabel={t('common.loading')}
                  onClick={() => void handleLoadMoreLedger()}
                >
                  {copy.loadMoreLedger}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}

export default SettingsCreditsTab;
