import type { SupportedLocale } from '@cedar/i18n';
import {
  CreditMeter,
  type CreditMeterLabels,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Skeleton,
  cn,
} from '@cedar/ui';
import {
  Calendar,
  CheckSquare,
  ChevronsUpDown,
  FileText,
  LogOut,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  User,
} from 'lucide-react';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { useAuth } from '../lib/auth-context';
import { type SyncSnapshot, useSyncEngine, useSyncSnapshot } from '../lib/clients';
import { appEnv } from '../lib/env';
import { useI18n } from '../lib/i18n';
import { type AppRoute, Link, useRouter } from '../lib/router';
import { useTheme } from '../lib/theme';
import './AppShell.css';

interface PrimaryNavItem {
  readonly to: AppRoute;
  readonly labelKey: 'nav.notes' | 'nav.tasks' | 'nav.calendar' | 'nav.settings';
  readonly icon: typeof FileText;
}

const PRIMARY_NAV_ITEMS: readonly PrimaryNavItem[] = [
  { to: '/notes', labelKey: 'nav.notes', icon: FileText },
  { to: '/tasks', labelKey: 'nav.tasks', icon: CheckSquare },
  { to: '/calendar', labelKey: 'nav.calendar', icon: Calendar },
  { to: '/settings', labelKey: 'nav.settings', icon: Settings },
] as const;

type SyncTone = 'saved' | 'syncing' | 'offline' | 'warning' | 'danger';

interface SyncPresentation {
  readonly label: string;
  readonly tone: SyncTone;
  readonly pendingCount: number;
}

interface ShellCopy {
  readonly skipToContent: string;
  readonly primaryNavLabel: string;
  readonly bottomNavLabel: string;
  readonly syncing: string;
  readonly pending: string;
  readonly syncError: string;
  readonly retrySyncAction: string;
  readonly switchToLightTheme: string;
  readonly switchToDarkTheme: string;
  readonly accountMenuLabel: string;
  readonly creditsLinkLabel: string;
  readonly creditsProgressLabel: string;
}

const SHELL_COPY: Readonly<Record<SupportedLocale, ShellCopy>> = {
  es: {
    skipToContent: 'Saltar al contenido',
    primaryNavLabel: 'Navegación principal',
    bottomNavLabel: 'Navegación inferior',
    syncing: 'Sincronizando',
    pending: 'Pendiente',
    syncError: 'Error al sincronizar',
    retrySyncAction: 'Reintentar sincronización',
    switchToLightTheme: 'Cambiar a tema claro',
    switchToDarkTheme: 'Cambiar a tema oscuro OLED',
    accountMenuLabel: 'Menú de cuenta',
    creditsLinkLabel: 'Ver uso y créditos en Ajustes',
    creditsProgressLabel: 'Créditos mensuales disponibles',
  },
  en: {
    skipToContent: 'Skip to content',
    primaryNavLabel: 'Primary navigation',
    bottomNavLabel: 'Bottom navigation',
    syncing: 'Syncing',
    pending: 'Pending',
    syncError: 'Sync error',
    retrySyncAction: 'Retry sync',
    switchToLightTheme: 'Switch to light theme',
    switchToDarkTheme: 'Switch to OLED dark theme',
    accountMenuLabel: 'Account menu',
    creditsLinkLabel: 'View usage and credits in Settings',
    creditsProgressLabel: 'Monthly credits remaining',
  },
};

function resolveSyncPresentation(
  snapshot: SyncSnapshot,
  copy: ShellCopy,
  savedLabel: string,
  offlineLabel: string,
): SyncPresentation {
  const pendingCount = snapshot.pendingMutationsCount + snapshot.pendingAttachmentsCount;

  if (snapshot.state === 'syncing') {
    return { label: copy.syncing, tone: 'syncing', pendingCount };
  }
  if (snapshot.state === 'offline') {
    return { label: offlineLabel, tone: 'offline', pendingCount };
  }
  if (snapshot.state === 'error' || snapshot.state === 'quota_blocked') {
    return { label: copy.syncError, tone: 'danger', pendingCount };
  }
  if (pendingCount > 0) {
    return { label: copy.pending, tone: 'warning', pendingCount };
  }
  return { label: savedLabel, tone: 'saved', pendingCount: 0 };
}

function getUserInitial(name: string | undefined, email: string | undefined): string {
  const candidate = (name?.trim() || email?.trim() || '').charAt(0);
  return candidate ? candidate.toUpperCase() : '?';
}

export interface AppShellProps {
  readonly children?: ReactNode;
  readonly appName?: string;
  readonly className?: string;
}

export function AppShell({ children, appName, className }: AppShellProps): ReactNode {
  const resolvedAppName = appName?.trim() || appEnv.appName;
  const { locale, t } = useI18n();
  const { resolvedTheme, setMode } = useTheme();
  const { push, replace } = useRouter();
  const { user, credits, isAuthenticated, isLoading, signOut } = useAuth();
  const syncEngine = useSyncEngine();
  const syncSnapshot = useSyncSnapshot();

  const [isRetryingSync, setIsRetryingSync] = useState(false);

  const copy = SHELL_COPY[locale];

  const syncPresentation = useMemo(
    () => resolveSyncPresentation(syncSnapshot, copy, t('notes.syncSaved'), t('notes.syncOffline')),
    [syncSnapshot, copy, t],
  );

  const compactCreditLabels = useMemo<Partial<CreditMeterLabels>>(
    () => ({
      title: t('credits.sectionTitle'),
      creditsProgressLabel: copy.creditsProgressLabel,
      planBetaFree: t('credits.planBetaFree'),
      planPro: t('credits.planPro'),
      actionLabel: t('settings.usageAndCredits'),
    }),
    [t, copy.creditsProgressLabel],
  );

  const handleToggleTheme = useCallback(() => {
    setMode(resolvedTheme === 'dark' ? 'light' : 'dark');
  }, [resolvedTheme, setMode]);

  const handleSyncRetry = useCallback(() => {
    if (isRetryingSync) {
      return;
    }
    setIsRetryingSync(true);
    const task =
      syncSnapshot.state === 'quota_blocked'
        ? syncEngine.retryQuotaBlocked()
        : syncEngine.syncNow();
    void task
      .catch(() => undefined)
      .finally(() => {
        setIsRetryingSync(false);
      });
  }, [isRetryingSync, syncEngine, syncSnapshot.state]);

  const handleSignOut = useCallback(() => {
    void signOut().finally(() => {
      replace('/login');
    });
  }, [replace, signOut]);

  const themeToggleLabel =
    resolvedTheme === 'dark' ? copy.switchToLightTheme : copy.switchToDarkTheme;
  const themeIcon =
    resolvedTheme === 'dark' ? (
      <Sun size={16} strokeWidth={1.5} aria-hidden="true" />
    ) : (
      <Moon size={16} strokeWidth={1.5} aria-hidden="true" />
    );

  const syncAriaLabel =
    syncPresentation.pendingCount > 0
      ? `${syncPresentation.label} (${syncPresentation.pendingCount}) · ${copy.retrySyncAction}`
      : `${syncPresentation.label} · ${copy.retrySyncAction}`;

  const displayAccountName = user?.name?.trim() || user?.email || '';

  return (
    <div className={cn('cedar-shell', className)}>
      <a href="#main-content" className="cedar-shell__skip-link">
        {copy.skipToContent}
      </a>

      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {syncPresentation.pendingCount > 0
          ? `${syncPresentation.label} (${syncPresentation.pendingCount})`
          : syncPresentation.label}
      </output>

      {/* ── Mobile top slim header (< 768px) ─────────────────── */}
      <header className="cedar-shell__mobile-header">
        <Link to="/notes" className="cedar-shell__brand">
          <span className="cedar-shell__brand-mark" aria-hidden="true" />
          <span className="cedar-shell__brand-name" translate="no">
            {resolvedAppName}
          </span>
        </Link>

        <div className="cedar-shell__mobile-actions">
          <button
            type="button"
            className="cedar-shell__mobile-sync"
            aria-label={syncAriaLabel}
            title={syncAriaLabel}
            onClick={handleSyncRetry}
          >
            <span
              className="cedar-shell__sync-dot"
              data-sync-tone={syncPresentation.tone}
              aria-hidden="true"
            />
            {syncPresentation.pendingCount > 0 ? (
              <span className="cedar-tabular">{syncPresentation.pendingCount}</span>
            ) : null}
          </button>

          <IconButton
            variant="ghost"
            size="md"
            aria-label={themeToggleLabel}
            title={themeToggleLabel}
            icon={themeIcon}
            onClick={handleToggleTheme}
          />
        </div>
      </header>

      {/* ── Desktop slender left navigation rail (>= 768px) ─── */}
      <aside className="cedar-shell__rail">
        <div className="cedar-shell__rail-top">
          <Link to="/notes" className="cedar-shell__brand">
            <span className="cedar-shell__brand-mark" aria-hidden="true" />
            <span className="cedar-shell__brand-name" translate="no">
              {resolvedAppName}
            </span>
          </Link>

          <nav aria-label={copy.primaryNavLabel} className="cedar-shell__nav">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <Link key={item.to} to={item.to} className="cedar-shell__nav-link">
                  <span className="cedar-shell__nav-icon" aria-hidden="true">
                    <Icon size={18} strokeWidth={1.5} aria-hidden="true" />
                  </span>
                  <span className="cedar-shell__nav-label">{t(item.labelKey)}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="cedar-shell__rail-footer">
          <button
            type="button"
            className="cedar-shell__sync-pill"
            aria-label={syncAriaLabel}
            title={copy.retrySyncAction}
            onClick={handleSyncRetry}
            data-sync-state={syncSnapshot.state}
          >
            <span className="cedar-shell__sync-main">
              <span
                className="cedar-shell__sync-dot"
                data-sync-tone={syncPresentation.tone}
                aria-hidden="true"
              />
              <span className="cedar-shell__sync-text">{syncPresentation.label}</span>
            </span>

            <span className="cedar-shell__sync-meta">
              {syncPresentation.pendingCount > 0 ? (
                <span className="cedar-shell__sync-count cedar-tabular">
                  {syncPresentation.pendingCount}
                </span>
              ) : null}
              {syncPresentation.tone === 'danger' || syncPresentation.tone === 'offline' ? (
                <RefreshCw size={12} strokeWidth={1.5} aria-hidden="true" />
              ) : null}
            </span>
          </button>

          {credits !== null ? (
            <Link
              to="/settings"
              className="cedar-shell__credits-link"
              aria-label={copy.creditsLinkLabel}
            >
              <CreditMeter
                variant="compact"
                remaining={credits.totalRemaining}
                monthlyAllowance={credits.monthlyAllowance}
                topupBalance={credits.topupBalance}
                planCode={credits.planCode}
                locale={locale}
                labels={compactCreditLabels}
              />
            </Link>
          ) : isLoading || isAuthenticated ? (
            <Link
              to="/settings"
              className="cedar-shell__credits-link"
              aria-label={copy.creditsLinkLabel}
            >
              <Skeleton variant="rect" height="3.25rem" />
            </Link>
          ) : null}

          <div className="cedar-shell__controls-row">
            {user !== null ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="cedar-shell__account-trigger"
                    aria-label={copy.accountMenuLabel}
                  >
                    <span className="cedar-shell__avatar" aria-hidden="true">
                      {getUserInitial(user.name, user.email)}
                    </span>
                    <span className="cedar-shell__account-label">{displayAccountName}</span>
                    <ChevronsUpDown
                      size={14}
                      strokeWidth={1.5}
                      className="cedar-shell__account-chevron"
                      aria-hidden="true"
                    />
                  </button>
                </DropdownMenuTrigger>

                <DropdownMenuContent side="top" align="start">
                  <DropdownMenuLabel>
                    <div className="cedar-shell__account-meta">
                      {user.name ? (
                        <span className="cedar-shell__account-name">{user.name}</span>
                      ) : null}
                      <span className="cedar-shell__account-email">{user.email}</span>
                    </div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    icon={<Settings size={16} strokeWidth={1.5} />}
                    onSelect={() => push('/settings')}
                  >
                    {t('nav.settings')}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    icon={<LogOut size={16} strokeWidth={1.5} />}
                    onSelect={handleSignOut}
                  >
                    {t('auth.signOut')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Link to="/login" className="cedar-shell__signin-link">
                <User size={16} strokeWidth={1.5} aria-hidden="true" />
                <span>{t('auth.signIn')}</span>
              </Link>
            )}

            <IconButton
              variant="ghost"
              size="sm"
              aria-label={themeToggleLabel}
              title={themeToggleLabel}
              icon={themeIcon}
              onClick={handleToggleTheme}
            />
          </div>
        </div>
      </aside>

      {/* ── Main content landmark ────────────────────────────── */}
      <main id="main-content" tabIndex={-1} className="cedar-shell__main">
        {children}
      </main>

      {/* ── Mobile floating minimalist bottom dock (< 768px) ── */}
      <div className="cedar-shell__mobile-dock-wrap">
        <nav aria-label={copy.bottomNavLabel} className="cedar-shell__mobile-dock">
          {PRIMARY_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <Link key={item.to} to={item.to} className="cedar-shell__dock-link">
                <span className="cedar-shell__dock-icon" aria-hidden="true">
                  <Icon size={18} strokeWidth={1.5} aria-hidden="true" />
                </span>
                <span className="cedar-shell__dock-label">{t(item.labelKey)}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </div>
  );
}

export default AppShell;
