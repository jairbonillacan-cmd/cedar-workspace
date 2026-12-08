import type { SupportedLocale } from '@cedar/i18n';
import { Badge, Button, type SegmentedTabOption, SegmentedTabs, Skeleton } from '@cedar/ui';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileText,
  Gauge,
  LogOut,
  SlidersHorizontal,
  Trash2,
  User,
} from 'lucide-react';
import {
  type CSSProperties,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAuthState } from '../../lib/auth-context';
import { useApiClient, useSyncEngine } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import { Link, useRouter } from '../../lib/router';
import { useCompactViewport } from '../../lib/use-compact-viewport';
import {
  DEFAULT_AI_STORAGE_KEY,
  type SettingsTab,
  mapApiErrorMessage,
  readStoredDefaultAi,
  resolveSettingsTab,
  writeStoredDefaultAi,
} from './settings-shared';
import './SettingsView.css';

export { DEFAULT_AI_STORAGE_KEY, readStoredDefaultAi, resolveSettingsTab, writeStoredDefaultAi };
export type { SettingsTab };

const LazySettingsCreditsTab = lazy(() =>
  import('./SettingsCreditsTab').then((module) => ({ default: module.SettingsCreditsTab })),
);
const LazySettingsPreferencesTab = lazy(() =>
  import('./SettingsPreferencesTab').then((module) => ({
    default: module.SettingsPreferencesTab,
  })),
);
const LazySettingsDeleteAccountDialog = lazy(() =>
  import('./SettingsDeleteAccountDialog').then((module) => ({
    default: module.SettingsDeleteAccountDialog,
  })),
);

const SETTINGS_COMPACT_VIEWPORT_REM = 47.9375;

interface SettingsShellCopy {
  readonly navLabel: string;
  readonly preferencesTab: string;
  readonly emailLabel: string;
  readonly verifiedBadge: string;
  readonly unverifiedBadge: string;
  readonly notSignedInTitle: string;
  readonly notSignedIn: string;
  readonly dataPrivacyTitle: string;
  readonly dataPrivacyDescription: string;
  readonly dataPrivacyGuestDescription: string;
  readonly exportDataButton: string;
  readonly exportDataSuccess: string;
  readonly exportMarkdownButton: string;
  readonly exportMarkdownSuccess: string;
  readonly deleteAccountButton: string;
}

const SETTINGS_SHELL_COPY: Readonly<Record<SupportedLocale, SettingsShellCopy>> = {
  es: {
    navLabel: 'Secciones de ajustes',
    preferencesTab: 'Preferencias e IA',
    emailLabel: 'Correo',
    verifiedBadge: 'Verificado',
    unverifiedBadge: 'Pendiente',
    notSignedInTitle: 'Sesión local',
    notSignedIn: 'Inicia sesión para ver los detalles de tu cuenta y sincronizar tus dispositivos',
    dataPrivacyTitle: 'Datos y privacidad',
    dataPrivacyDescription:
      'Exporta una copia portátil de tus notas, tareas, eventos e ítems de En mente en JSON o Markdown, o elimina tu cuenta permanentemente.',
    dataPrivacyGuestDescription:
      'Exporta una copia portátil en Markdown de tus notas, tareas, eventos e ítems locales de En mente.',
    exportDataButton: 'Exportar datos (JSON)',
    exportDataSuccess: 'Copia de tus datos descargada en formato JSON.',
    exportMarkdownButton: 'Exportar Markdown (.md)',
    exportMarkdownSuccess: 'Copia de tus datos descargada en formato Markdown.',
    deleteAccountButton: 'Eliminar cuenta',
  },
  en: {
    navLabel: 'Settings sections',
    preferencesTab: 'Preferences & AI',
    emailLabel: 'Email',
    verifiedBadge: 'Verified',
    unverifiedBadge: 'Pending',
    notSignedInTitle: 'Local workspace',
    notSignedIn: 'Sign in to manage your account and sync across devices',
    dataPrivacyTitle: 'Data & privacy',
    dataPrivacyDescription:
      'Export a portable JSON or Markdown copy of your notes, tasks, events, and In mind items, or permanently delete your account.',
    dataPrivacyGuestDescription:
      'Export a portable Markdown copy of your local notes, tasks, events, and In mind items.',
    exportDataButton: 'Export data (JSON)',
    exportDataSuccess: 'Your JSON data backup has been downloaded.',
    exportMarkdownButton: 'Export Markdown (.md)',
    exportMarkdownSuccess: 'Your Markdown data export has been downloaded.',
    deleteAccountButton: 'Delete account',
  },
};

const spotlightRectCache = new WeakMap<HTMLDivElement, DOMRect>();

/** Account card light drifts toward the pointer using compositor-only transform/opacity. */
function trackSpotlight(event: ReactPointerEvent<HTMLDivElement>): void {
  if (event.pointerType !== 'mouse') {
    return;
  }
  if (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true') {
    return;
  }
  const card = event.currentTarget;
  let box = spotlightRectCache.get(card);
  if (!box || box.width <= 0 || box.height <= 0) {
    box = card.getBoundingClientRect();
    spotlightRectCache.set(card, box);
  }
  const normX = (event.clientX - box.left) / Math.max(1, box.width) - 0.5;
  const normY = Math.min((event.clientY - box.top) / Math.max(1, box.height), 0.65) - 0.5;
  card.style.setProperty('--cedar-spot-tx', `${(normX * 44).toFixed(1)}%`);
  card.style.setProperty('--cedar-spot-ty', `${(normY * 36).toFixed(1)}%`);
  card.style.setProperty('--cedar-spot-opacity', '1');
}

function resetSpotlight(event: ReactPointerEvent<HTMLDivElement>): void {
  spotlightRectCache.delete(event.currentTarget);
  event.currentTarget.style.removeProperty('--cedar-spot-tx');
  event.currentTarget.style.removeProperty('--cedar-spot-ty');
  event.currentTarget.style.removeProperty('--cedar-spot-opacity');
}

function getAccountInitial(name: string | undefined, email: string | undefined): string {
  const initial = (name?.trim() || email?.trim() || '').charAt(0);
  return initial ? initial.toUpperCase() : '?';
}

function formatExportDateStamp(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function SettingsTabFallback(): ReactNode {
  return (
    <div className="cedar-settings__surface-card cedar-settings__tab-fallback" aria-busy="true">
      <Skeleton variant="text" width="11rem" height="1.25rem" />
      <Skeleton variant="rect" height="4.5rem" />
      <Skeleton variant="rect" height="4.5rem" />
    </div>
  );
}

export interface SettingsViewProps {
  readonly initialTab?: SettingsTab;
  readonly onSignOut?: () => void;
  /** Optional external redirect handler for OAuth flows (defaults to `window.location.assign`). */
  readonly navigateToExternalUrl?: (url: string) => void;
}

export function SettingsView({
  initialTab,
  onSignOut,
  navigateToExternalUrl,
}: SettingsViewProps): ReactNode {
  const { locale, t } = useI18n();
  const { status, user, signOut } = useAuthState();
  const apiClient = useApiClient();
  const syncEngine = useSyncEngine();
  const { query, replace } = useRouter();
  const isCompactViewport = useCompactViewport(SETTINGS_COMPACT_VIEWPORT_REM);

  const copy = SETTINGS_SHELL_COPY[locale];
  const queryTabParam = query.get('tab');
  const queryCalendarParam = query.get('calendar');

  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    if (queryTabParam !== null) {
      return resolveSettingsTab(queryTabParam);
    }
    if (queryCalendarParam === 'connected' || queryCalendarParam === 'error') {
      return 'preferences';
    }
    return initialTab ?? 'account';
  });

  const [calendarOAuthBanner, setCalendarOAuthBanner] = useState<'connected' | 'error' | null>(
    () =>
      queryCalendarParam === 'connected' || queryCalendarParam === 'error'
        ? queryCalendarParam
        : null,
  );
  const [isSigningOut, setIsSigningOut] = useState(false);

  // Account export & cascade deletion state
  const [isExportingData, setIsExportingData] = useState(false);
  const [isExportingMarkdown, setIsExportingMarkdown] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteDialogMounted, setDeleteDialogMounted] = useState(false);

  const mountedRef = useRef(true);
  const tRef = useRef(t);
  tRef.current = t;
  const tabIdPrefix = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (queryTabParam !== null) {
      setActiveTab(resolveSettingsTab(queryTabParam));
    } else if (queryCalendarParam === 'connected' || queryCalendarParam === 'error') {
      setActiveTab('preferences');
    }
  }, [queryCalendarParam, queryTabParam]);

  useEffect(() => {
    if (queryCalendarParam === 'connected' || queryCalendarParam === 'error') {
      setCalendarOAuthBanner(queryCalendarParam);
    }
  }, [queryCalendarParam]);

  const handleOpenDeleteDialog = useCallback(() => {
    setDeleteDialogMounted(true);
    setDeleteDialogOpen(true);
  }, []);

  const handleAccountDeleted = useCallback(() => {
    replace('/login');
    onSignOut?.();
  }, [onSignOut, replace]);

  const handleExportAccountData = useCallback(async () => {
    if (isExportingData || isExportingMarkdown) {
      return;
    }
    setIsExportingData(true);
    setExportError(null);
    setExportNotice(null);
    try {
      const bundle = await apiClient.account.exportData();
      if (!mountedRef.current) {
        return;
      }
      const serialized = JSON.stringify(bundle, null, 2);
      const blob = new Blob([serialized], { type: 'application/json' });
      const objectUrl = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = `cedar-export-${formatExportDateStamp(new Date())}.json`;
        anchor.rel = 'noopener';
        anchor.style.display = 'none';
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        window.setTimeout(() => {
          URL.revokeObjectURL(objectUrl);
        }, 5_000);
      }
      setExportNotice(copy.exportDataSuccess);
    } catch (error) {
      if (mountedRef.current) {
        setExportError(mapApiErrorMessage(error, tRef.current));
      }
    } finally {
      if (mountedRef.current) {
        setIsExportingData(false);
      }
    }
  }, [apiClient, copy.exportDataSuccess, isExportingData, isExportingMarkdown]);

  const handleExportMarkdownData = useCallback(async () => {
    if (isExportingData || isExportingMarkdown) {
      return;
    }
    setIsExportingMarkdown(true);
    setExportError(null);
    setExportNotice(null);
    try {
      const {
        formatAccountExportBundleAsMarkdown,
        formatWorkspaceMarkdownExport,
        readLocalWorkspaceMarkdownDocument,
      } = await import('./export-markdown');
      const markdown =
        user !== null
          ? formatAccountExportBundleAsMarkdown(await apiClient.account.exportData(), locale)
          : formatWorkspaceMarkdownExport(
              await readLocalWorkspaceMarkdownDocument(syncEngine, locale),
              locale,
            );
      if (!mountedRef.current) {
        return;
      }
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      const objectUrl = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = `cedar-export-${formatExportDateStamp(new Date())}.md`;
        anchor.rel = 'noopener';
        anchor.style.display = 'none';
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        window.setTimeout(() => {
          URL.revokeObjectURL(objectUrl);
        }, 1_000);
      }
      setExportNotice(copy.exportMarkdownSuccess);
    } catch (error) {
      if (mountedRef.current) {
        setExportError(mapApiErrorMessage(error, tRef.current));
      }
    } finally {
      if (mountedRef.current) {
        setIsExportingMarkdown(false);
      }
    }
  }, [
    apiClient,
    copy.exportMarkdownSuccess,
    isExportingData,
    isExportingMarkdown,
    locale,
    syncEngine,
    user,
  ]);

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
        panelId: activeTab === 'account' ? `${tabIdPrefix}-panel-account` : undefined,
      },
      {
        value: 'credits',
        label: t('settings.usageAndCredits'),
        icon: <Gauge size={16} strokeWidth={1.5} />,
        panelId: activeTab === 'credits' ? `${tabIdPrefix}-panel-credits` : undefined,
      },
      {
        value: 'preferences',
        label: copy.preferencesTab,
        icon: <SlidersHorizontal size={16} strokeWidth={1.5} />,
        panelId: activeTab === 'preferences' ? `${tabIdPrefix}-panel-preferences` : undefined,
      },
    ],
    [activeTab, t, copy.preferencesTab, tabIdPrefix],
  );

  return (
    <div className="cedar-settings cedar-flow-in">
      <div className="cedar-settings__shell">
        {/* ── Left column: Heading + Vertical SegmentedTabs ─────── */}
        <aside className="cedar-settings__sidebar" aria-label={copy.navLabel}>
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
                <div
                  className="cedar-settings__account-hero cedar-settings__account-hero--spotlight cedar-ambient-card"
                  onPointerMove={trackSpotlight}
                  onPointerLeave={resetSpotlight}
                >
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
                    <p
                      className="cedar-settings__account-eyebrow cedar-flow-in"
                      style={{ '--stagger-index': 2 } as CSSProperties}
                    >
                      {copy.emailLabel}
                    </p>
                    <p
                      className="cedar-settings__account-email cedar-flow-in"
                      style={{ '--stagger-index': 3 } as CSSProperties}
                    >
                      {user.email}
                    </p>
                    <p
                      className="cedar-settings__account-name cedar-flow-in"
                      style={{ '--stagger-index': 5 } as CSSProperties}
                    >
                      {user.name || user.email}
                    </p>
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

              {status !== 'loading' ? (
                <div
                  className="cedar-settings__surface-card cedar-settings__privacy-card"
                  data-testid="settings-account-privacy-card"
                >
                  <div className="cedar-settings__control-copy">
                    <h3 className="cedar-settings__card-title">{copy.dataPrivacyTitle}</h3>
                    <p className="cedar-settings__control-desc">
                      {user !== null
                        ? copy.dataPrivacyDescription
                        : copy.dataPrivacyGuestDescription}
                    </p>
                  </div>

                  {exportNotice !== null ? (
                    <output className="cedar-settings__status-banner cedar-settings__status-banner--success">
                      <CheckCircle2 size={15} strokeWidth={1.5} aria-hidden="true" />
                      <span>{exportNotice}</span>
                    </output>
                  ) : null}

                  {exportError !== null ? (
                    <div role="alert" className="cedar-settings__error-box">
                      <span className="cedar-settings__error-copy">
                        <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                        <span>{exportError}</span>
                      </span>
                    </div>
                  ) : null}

                  <div className="cedar-settings__privacy-actions">
                    {user !== null ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        pill
                        leftIcon={<Download size={15} strokeWidth={1.5} />}
                        loading={isExportingData}
                        loadingLabel={t('common.loading')}
                        disabled={isExportingMarkdown}
                        onClick={() => void handleExportAccountData()}
                      >
                        {copy.exportDataButton}
                      </Button>
                    ) : null}

                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      pill
                      leftIcon={<FileText size={15} strokeWidth={1.5} />}
                      loading={isExportingMarkdown}
                      loadingLabel={t('common.loading')}
                      disabled={isExportingData}
                      data-testid="settings-export-markdown"
                      onClick={() => void handleExportMarkdownData()}
                    >
                      {copy.exportMarkdownButton}
                    </Button>

                    {user !== null ? (
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        pill
                        leftIcon={<Trash2 size={15} strokeWidth={1.5} />}
                        onClick={handleOpenDeleteDialog}
                      >
                        {copy.deleteAccountButton}
                      </Button>
                    ) : null}
                  </div>

                  {user !== null && deleteDialogMounted ? (
                    <Suspense fallback={null}>
                      <LazySettingsDeleteAccountDialog
                        open={deleteDialogOpen}
                        onOpenChange={setDeleteDialogOpen}
                        onDeleted={handleAccountDeleted}
                      />
                    </Suspense>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {activeTab === 'credits' ? (
            <section
              role="tabpanel"
              id={`${tabIdPrefix}-panel-credits`}
              aria-labelledby={`${tabIdPrefix}-tab-credits`}
              className="cedar-settings__panel cedar-flow-in"
            >
              <Suspense fallback={<SettingsTabFallback />}>
                <LazySettingsCreditsTab />
              </Suspense>
            </section>
          ) : null}

          {activeTab === 'preferences' ? (
            <section
              role="tabpanel"
              id={`${tabIdPrefix}-panel-preferences`}
              aria-labelledby={`${tabIdPrefix}-tab-preferences`}
              className="cedar-settings__panel cedar-flow-in"
            >
              <Suspense fallback={<SettingsTabFallback />}>
                <LazySettingsPreferencesTab
                  calendarOAuthBanner={calendarOAuthBanner}
                  onDismissCalendarOAuthBanner={() => setCalendarOAuthBanner(null)}
                  navigateToExternalUrl={navigateToExternalUrl}
                />
              </Suspense>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default SettingsView;
