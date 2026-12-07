import { isCedarApiError } from '@cedar/api-client';
import type {
  CreditActionType,
  CreditLedgerEntry,
  CreditLedgerStatus,
  ThemeMode,
} from '@cedar/domain';
import {
  type SupportedLocale,
  type TranslateFn,
  type TranslationKey,
  formatRelativeDate,
  formatShortDateTime,
} from '@cedar/i18n';
import {
  Badge,
  type BadgeTone,
  Button,
  CreditMeter,
  type CreditMeterLabels,
  type SegmentedTabOption,
  SegmentedTabs,
  Skeleton,
  Toggle,
} from '@cedar/ui';
import {
  AlertCircle,
  CheckCircle2,
  Gauge,
  LogOut,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  SlidersHorizontal,
  Sun,
  User,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AppearancePopover } from '../../components/AppearancePopover';
import { useAuth } from '../../lib/auth-context';
import { useApiClient } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import { Link, useRouter } from '../../lib/router';
import { useTheme } from '../../lib/theme';
import './SettingsView.css';

const DEFAULT_LEDGER_LIMIT = 20;
const COMPACT_VIEWPORT_QUERY = '(max-width: 767px)';

export const DEFAULT_AI_STORAGE_KEY = 'cedar-default-ai';

export type SettingsTab = 'account' | 'credits' | 'preferences';

export function resolveSettingsTab(raw: string | null | undefined): SettingsTab {
  switch (raw) {
    case 'credits':
    case 'usage':
      return 'credits';
    case 'preferences':
    case 'appearance':
    case 'theme':
    case 'ai':
      return 'preferences';
    default:
      return 'account';
  }
}

export function readStoredDefaultAi(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    return target?.getItem(DEFAULT_AI_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeStoredDefaultAi(
  enabled: boolean,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  try {
    const target = storage === undefined ? window.localStorage : storage;
    if (!target) {
      return;
    }
    target.setItem(DEFAULT_AI_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage access errors.
  }
}

function useIsCompactViewport(): boolean {
  const [isCompact, setIsCompact] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(COMPACT_VIEWPORT_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(COMPACT_VIEWPORT_QUERY);
    const update = (event?: MediaQueryListEvent) => {
      setIsCompact(event ? event.matches : mql.matches);
    };
    update();

    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', update);
      return () => {
        mql.removeEventListener('change', update);
      };
    }
    return undefined;
  }, []);

  return isCompact;
}

interface SettingsLocalCopy {
  readonly navLabel: string;
  readonly preferencesTab: string;
  readonly preferencesTitle: string;
  readonly emailLabel: string;
  readonly verifiedBadge: string;
  readonly unverifiedBadge: string;
  readonly notSignedInTitle: string;
  readonly notSignedIn: string;
  readonly defaultAiTitle: string;
  readonly defaultAiDescription: string;
  readonly languageDescription: string;
  readonly appearanceDescription: string;
  readonly customizeAppearance: string;
  readonly refresh: string;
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

const SETTINGS_COPY: Readonly<Record<SupportedLocale, SettingsLocalCopy>> = {
  es: {
    navLabel: 'Secciones de ajustes',
    preferencesTab: 'Preferencias e IA',
    preferencesTitle: 'Preferencias e IA',
    emailLabel: 'Correo',
    verifiedBadge: 'Verificado',
    unverifiedBadge: 'Pendiente',
    notSignedInTitle: 'Sesión local',
    notSignedIn: 'Inicia sesión para ver los detalles de tu cuenta y sincronizar tus dispositivos',
    defaultAiTitle: 'Planear con IA por defecto',
    defaultAiDescription:
      'Activa automáticamente la extracción de tareas y eventos al crear nuevas notas',
    languageDescription: 'Idioma de la interfaz y formato de fechas',
    appearanceDescription: 'Tema claro u oscuro OLED, paleta de color y estilo de navegación',
    customizeAppearance: 'Personalizar apariencia',
    refresh: 'Actualizar',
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
    navLabel: 'Settings sections',
    preferencesTab: 'Preferences & AI',
    preferencesTitle: 'Preferences & AI',
    emailLabel: 'Email',
    verifiedBadge: 'Verified',
    unverifiedBadge: 'Pending',
    notSignedInTitle: 'Local workspace',
    notSignedIn: 'Sign in to manage your account and sync across devices',
    defaultAiTitle: 'Plan with AI by default',
    defaultAiDescription: 'Automatically enable task and event extraction when creating new notes',
    languageDescription: 'Interface and date formatting language',
    appearanceDescription: 'Light or pure OLED dark mode, color palette, and navigation style',
    customizeAppearance: 'Customize appearance',
    refresh: 'Refresh',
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

const LOCALE_LABELS: Readonly<Record<SupportedLocale, string>> = {
  es: 'Español',
  en: 'English',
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

function formatResetDate(isoDate: string, locale: SupportedLocale, prefix: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  const formatted = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(parsed);
  return `${prefix} ${formatted}`;
}

function formatSignedDelta(delta: number, locale: SupportedLocale): string {
  const safeValue = Number.isFinite(delta) ? delta : 0;
  return new Intl.NumberFormat(locale, {
    signDisplay: 'exceptZero',
    maximumFractionDigits: 1,
  }).format(safeValue);
}

function mapApiErrorMessage(error: unknown, t: TranslateFn): string {
  if (isCedarApiError(error)) {
    const key: TranslationKey = `errors.${error.code}`;
    return t(key);
  }
  return t('errors.INTERNAL_ERROR');
}

function getAccountInitial(name: string | undefined, email: string | undefined): string {
  const initial = (name?.trim() || email?.trim() || '').charAt(0);
  return initial ? initial.toUpperCase() : '?';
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

export interface SettingsViewProps {
  readonly initialTab?: SettingsTab;
  readonly onSignOut?: () => void;
}

export function SettingsView({ initialTab, onSignOut }: SettingsViewProps): ReactNode {
  const { mode, setMode, palette } = useTheme();
  const { locale, setLocale, supportedLocales, t } = useI18n();
  const { user, credits, status, isLoading: isAuthLoading, refreshCredits, signOut } = useAuth();
  const apiClient = useApiClient();
  const { query, replace } = useRouter();
  const isCompactViewport = useIsCompactViewport();

  const copy = SETTINGS_COPY[locale];
  const queryTabParam = query.get('tab');

  const [activeTab, setActiveTab] = useState<SettingsTab>(() =>
    queryTabParam !== null ? resolveSettingsTab(queryTabParam) : (initialTab ?? 'account'),
  );
  const [defaultAiEnabled, setDefaultAiEnabled] = useState<boolean>(() => readStoredDefaultAi());
  const [appearancePopoverOpen, setAppearancePopoverOpen] = useState(false);

  const [ledgerItems, setLedgerItems] = useState<readonly CreditLedgerEntry[]>([]);
  const [isLoadingSummary, setIsLoadingSummary] = useState(false);
  const [isLoadingLedger, setIsLoadingLedger] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const mountedRef = useRef(true);
  const ensuredSummaryRef = useRef(false);
  const ledgerTableRef = useRef<HTMLTableElement | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const tabIdPrefix = useId();
  const weightsHeadingId = useId();
  const ledgerHeadingId = useId();

  useEffect(() => {
    if (queryTabParam !== null) {
      setActiveTab(resolveSettingsTab(queryTabParam));
    }
  }, [queryTabParam]);

  useEffect(() => {
    if (activeTab === 'credits' && ledgerItems.length > 0) {
      applyStackedTableAriaRoles(ledgerTableRef.current);
    }
  }, [activeTab, ledgerItems]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleStorage = (event: StorageEvent) => {
      if (event.key === DEFAULT_AI_STORAGE_KEY) {
        setDefaultAiEnabled(event.newValue === 'true');
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const handleDefaultAiChange = useCallback((checked: boolean) => {
    setDefaultAiEnabled(checked);
    writeStoredDefaultAi(checked);
  }, []);

  const fetchLedger = useCallback(async (): Promise<void> => {
    setIsLoadingLedger(true);
    setLedgerError(null);
    try {
      const response = await apiClient.credits.getLedger({ limit: DEFAULT_LEDGER_LIMIT });
      if (!mountedRef.current) {
        return;
      }
      setLedgerItems(response.items);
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
      setLedgerItems([]);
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
    if (isLoadingSummary || isLoadingLedger) {
      return;
    }
    void Promise.all([fetchSummary(), fetchLedger()]);
  }, [fetchLedger, fetchSummary, isLoadingLedger, isLoadingSummary]);

  const handleSignOut = useCallback(async () => {
    if (isSigningOut) {
      return;
    }
    setIsSigningOut(true);
    try {
      await signOut();
      if (onSignOut) {
        onSignOut();
      } else {
        replace('/login');
      }
    } finally {
      if (mountedRef.current) {
        setIsSigningOut(false);
      }
    }
  }, [isSigningOut, onSignOut, replace, signOut]);

  const sectionTabs = useMemo<readonly SegmentedTabOption<SettingsTab>[]>(
    () => [
      {
        value: 'account',
        label: t('settings.account'),
        icon: <User size={16} strokeWidth={1.5} />,
        panelId: `${tabIdPrefix}-panel-account`,
      },
      {
        value: 'credits',
        label: t('settings.usageAndCredits'),
        icon: <Gauge size={16} strokeWidth={1.5} />,
        panelId: `${tabIdPrefix}-panel-credits`,
      },
      {
        value: 'preferences',
        label: copy.preferencesTab,
        icon: <SlidersHorizontal size={16} strokeWidth={1.5} />,
        panelId: `${tabIdPrefix}-panel-preferences`,
      },
    ],
    [t, copy.preferencesTab, tabIdPrefix],
  );

  const themeOptions = useMemo<readonly SegmentedTabOption<ThemeMode>[]>(
    () => [
      {
        value: 'light',
        label: t('settings.themeLight'),
        icon: <Sun size={16} strokeWidth={1.5} />,
      },
      {
        value: 'dark',
        label: t('settings.themeDarkOled'),
        icon: <Moon size={16} strokeWidth={1.5} />,
      },
      {
        value: 'system',
        label: t('settings.themeSystem'),
        icon: <Monitor size={16} strokeWidth={1.5} />,
      },
    ],
    [t],
  );

  const localeOptions = useMemo<readonly SegmentedTabOption<SupportedLocale>[]>(
    () =>
      supportedLocales.map((code) => ({
        value: code,
        label: LOCALE_LABELS[code],
      })),
    [supportedLocales],
  );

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
    <div className="cedar-settings cedar-flow-in">
      <div className="cedar-settings__shell">
        {/* ── Left column: Heading + Vertical SegmentedTabs ─────── */}
        <aside className="cedar-settings__sidebar">
          <header className="cedar-settings__header">
            <h1 className="cedar-settings__title">{t('settings.title')}</h1>
          </header>

          <SegmentedTabs
            aria-label={copy.navLabel}
            orientation={isCompactViewport ? 'horizontal' : 'vertical'}
            options={sectionTabs}
            value={activeTab}
            onValueChange={setActiveTab}
            idPrefix={tabIdPrefix}
            layoutId="cedar-settings-nav-pill"
            className="cedar-settings__tabs"
          />
        </aside>

        {/* ── Right column: Active settings panel ──────────────── */}
        <div className="cedar-settings__content">
          {activeTab === 'account' ? (
            <section
              role="tabpanel"
              id={`${tabIdPrefix}-panel-account`}
              aria-labelledby={`${tabIdPrefix}-tab-account`}
              className="cedar-settings__panel cedar-flow-in"
            >
              <div className="cedar-settings__panel-header">
                <h2 className="cedar-settings__panel-title">{t('settings.account')}</h2>
              </div>

              {user !== null ? (
                <div className="cedar-settings__account-hero cedar-ambient-card">
                  <div className="cedar-settings__account-top">
                    <span className="cedar-settings__account-avatar" aria-hidden="true">
                      {getAccountInitial(user.name, user.email)}
                    </span>

                    <Badge
                      size="sm"
                      tone={user.emailVerified ? 'success' : 'neutral'}
                      icon={
                        user.emailVerified ? (
                          <CheckCircle2 size={14} strokeWidth={1.5} />
                        ) : undefined
                      }
                    >
                      {user.emailVerified ? copy.verifiedBadge : copy.unverifiedBadge}
                    </Badge>
                  </div>

                  <div className="cedar-settings__account-body">
                    <p className="cedar-settings__account-eyebrow">{copy.emailLabel}</p>
                    <p className="cedar-settings__account-email">{user.email}</p>
                    <p className="cedar-settings__account-name">{user.name || user.email}</p>
                  </div>

                  <div className="cedar-settings__account-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      size="md"
                      pill
                      leftIcon={<LogOut size={16} strokeWidth={1.5} />}
                      loading={isSigningOut}
                      loadingLabel={t('common.loading')}
                      onClick={() => void handleSignOut()}
                    >
                      {t('auth.signOut')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="cedar-settings__account-hero cedar-ambient-card">
                  <div className="cedar-settings__account-body">
                    <p className="cedar-settings__account-name">{copy.notSignedInTitle}</p>
                    <p className="cedar-settings__control-desc">{copy.notSignedIn}</p>
                  </div>

                  <div className="cedar-settings__account-actions">
                    <Link to="/login" className="cedar-settings__signin-link cedar-pressable">
                      {t('auth.signIn')}
                    </Link>
                  </div>
                </div>
              )}
            </section>
          ) : null}

          {activeTab === 'credits' ? (
            <section
              role="tabpanel"
              id={`${tabIdPrefix}-panel-credits`}
              aria-labelledby={`${tabIdPrefix}-tab-credits`}
              className="cedar-settings__panel cedar-flow-in"
            >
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

                <section
                  aria-labelledby={weightsHeadingId}
                  className="cedar-settings__table-region"
                >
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
                            <span className="cedar-settings__mono-value cedar-tabular">
                              {row.cost}
                            </span>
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
                ) : ledgerError !== null ? (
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
                  <section
                    aria-labelledby={ledgerHeadingId}
                    className="cedar-settings__table-region"
                  >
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
                                <span
                                  className="cedar-settings__delta cedar-tabular"
                                  data-sign={sign}
                                >
                                  {formatSignedDelta(entry.creditsDelta, locale)}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </section>
                )}
              </div>
            </section>
          ) : null}

          {activeTab === 'preferences' ? (
            <section
              role="tabpanel"
              id={`${tabIdPrefix}-panel-preferences`}
              aria-labelledby={`${tabIdPrefix}-tab-preferences`}
              className="cedar-settings__panel cedar-flow-in"
            >
              <div className="cedar-settings__panel-header">
                <h2 className="cedar-settings__panel-title">{copy.preferencesTitle}</h2>
              </div>

              {/* Card 1: Plan with AI by default */}
              <div className="cedar-settings__surface-card cedar-settings__pref-card">
                <Toggle
                  accent="cedar"
                  labelPosition="start"
                  className="cedar-settings__pref-toggle"
                  label={copy.defaultAiTitle}
                  description={copy.defaultAiDescription}
                  checked={defaultAiEnabled}
                  onCheckedChange={handleDefaultAiChange}
                />
              </div>

              {/* Card 2: Language */}
              <div className="cedar-settings__surface-card cedar-settings__pref-card">
                <div className="cedar-settings__control-row">
                  <div className="cedar-settings__control-copy">
                    <h3 className="cedar-settings__card-title">{t('settings.language')}</h3>
                    <p className="cedar-settings__control-desc">{copy.languageDescription}</p>
                  </div>
                  <SegmentedTabs
                    aria-label={t('settings.language')}
                    options={localeOptions}
                    value={locale}
                    onValueChange={setLocale}
                    size="sm"
                  />
                </div>
              </div>

              {/* Card 3: Appearance & quick popover shortcut */}
              <div className="cedar-settings__surface-card cedar-settings__pref-card">
                <div className="cedar-settings__control-row">
                  <div className="cedar-settings__control-copy">
                    <h3 className="cedar-settings__card-title">{t('settings.appearance')}</h3>
                    <p className="cedar-settings__control-desc">{copy.appearanceDescription}</p>
                  </div>

                  <AppearancePopover
                    open={appearancePopoverOpen}
                    onOpenChange={setAppearancePopoverOpen}
                    side="bottom"
                    align="end"
                    trigger={
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        pill
                        leftIcon={<Palette size={15} strokeWidth={1.5} />}
                      >
                        <span className="cedar-settings__palette-dot" data-palette={palette} />
                        <span>{copy.customizeAppearance}</span>
                      </Button>
                    }
                  />
                </div>

                <div className="cedar-settings__theme-bar">
                  <SegmentedTabs
                    aria-label={t('settings.appearance')}
                    options={themeOptions}
                    value={mode}
                    onValueChange={setMode}
                    size="sm"
                    fullWidth
                  />
                </div>
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default SettingsView;
