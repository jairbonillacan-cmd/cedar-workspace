import type { SupportedLocale } from '@cedar/i18n';
import { cn } from '@cedar/ui';
import { Calendar, Grip, Home, ListChecks, RefreshCw, Settings } from 'lucide-react';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { type SyncSnapshot, useSyncEngine, useSyncSnapshot } from '../lib/clients';
import { appEnv } from '../lib/env';
import { useI18n } from '../lib/i18n';
import { type AppRoute, Link } from '../lib/router';
import { useTheme } from '../lib/theme';
import { AppearancePopover } from './AppearancePopover';
import { CedarMark } from './CedarMark';
import { OptionsMenu } from './OptionsMenu';
import './AppShell.css';

interface PrimaryNavItem {
  readonly to: AppRoute;
  readonly labelKey: 'nav.notes' | 'nav.tasks' | 'nav.calendar' | 'nav.settings';
  readonly icon: typeof Home;
}

const PRIMARY_NAV_ITEMS: readonly PrimaryNavItem[] = [
  { to: '/notes', labelKey: 'nav.notes', icon: Home },
  { to: '/tasks', labelKey: 'nav.tasks', icon: ListChecks },
  { to: '/calendar', labelKey: 'nav.calendar', icon: Calendar },
  { to: '/settings', labelKey: 'nav.settings', icon: Settings },
] as const;

type SyncTone = 'saved' | 'syncing' | 'offline' | 'warning' | 'danger';
type ActiveOverlay =
  | null
  | 'desktop-options'
  | 'desktop-appearance'
  | 'mobile-options'
  | 'mobile-appearance';

interface SyncPresentation {
  readonly label: string;
  readonly tone: SyncTone;
  readonly pendingCount: number;
}

interface ShellCopy {
  readonly skipToContent: string;
  readonly primaryNavLabel: string;
  readonly bottomNavLabel: string;
  readonly optionsLabel: string;
  readonly syncing: string;
  readonly pending: string;
  readonly syncError: string;
  readonly retrySyncAction: string;
}

const SHELL_COPY: Readonly<Record<SupportedLocale, ShellCopy>> = {
  es: {
    skipToContent: 'Saltar al contenido',
    primaryNavLabel: 'Navegación principal',
    bottomNavLabel: 'Navegación inferior',
    optionsLabel: 'Opciones',
    syncing: 'Sincronizando',
    pending: 'Pendiente',
    syncError: 'Error al sincronizar',
    retrySyncAction: 'Reintentar sincronización',
  },
  en: {
    skipToContent: 'Skip to content',
    primaryNavLabel: 'Primary navigation',
    bottomNavLabel: 'Bottom navigation',
    optionsLabel: 'Options',
    syncing: 'Syncing',
    pending: 'Pending',
    syncError: 'Sync error',
    retrySyncAction: 'Retry sync',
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

export interface AppShellProps {
  readonly children?: ReactNode;
  readonly appName?: string;
  readonly className?: string;
}

export function AppShell({ children, appName, className }: AppShellProps): ReactNode {
  const resolvedAppName = appName?.trim() || appEnv.appName;
  const { locale, t } = useI18n();
  const { navStyle } = useTheme();
  const syncEngine = useSyncEngine();
  const syncSnapshot = useSyncSnapshot();

  const [isRetryingSync, setIsRetryingSync] = useState(false);
  const [activeOverlay, setActiveOverlay] = useState<ActiveOverlay>(null);

  const copy = SHELL_COPY[locale];

  const syncPresentation = useMemo(
    () => resolveSyncPresentation(syncSnapshot, copy, t('notes.syncSaved'), t('notes.syncOffline')),
    [syncSnapshot, copy, t],
  );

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

  const handleDesktopOptionsChange = useCallback((nextOpen: boolean) => {
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'desktop-options';
      }
      return current === 'desktop-options' ? null : current;
    });
  }, []);

  const handleDesktopAppearanceChange = useCallback((nextOpen: boolean) => {
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'desktop-appearance';
      }
      return current === 'desktop-appearance' ? null : current;
    });
  }, []);

  const handleMobileOptionsChange = useCallback((nextOpen: boolean) => {
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'mobile-options';
      }
      return current === 'mobile-options' ? null : current;
    });
  }, []);

  const handleMobileAppearanceChange = useCallback((nextOpen: boolean) => {
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'mobile-appearance';
      }
      return current === 'mobile-appearance' ? null : current;
    });
  }, []);

  const syncAriaLabel =
    syncPresentation.pendingCount > 0
      ? `${syncPresentation.label} (${syncPresentation.pendingCount}) · ${copy.retrySyncAction}`
      : `${syncPresentation.label} · ${copy.retrySyncAction}`;

  const isDesktopOptionsActive =
    activeOverlay === 'desktop-options' || activeOverlay === 'desktop-appearance';
  const isMobileOptionsActive =
    activeOverlay === 'mobile-options' || activeOverlay === 'mobile-appearance';

  return (
    <div className={cn('cedar-shell', className)} data-nav-style={navStyle}>
      <a href="#main-content" className="cedar-shell__skip-link">
        {copy.skipToContent}
      </a>

      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {syncPresentation.pendingCount > 0
          ? `${syncPresentation.label} (${syncPresentation.pendingCount})`
          : syncPresentation.label}
      </output>

      {/* ── Desktop floating icon rail / classic / pill (>= 768px) ── */}
      <aside className="cedar-shell__rail" data-nav-style={navStyle}>
        <div className="cedar-shell__rail-top">
          <Link
            to="/notes"
            className="cedar-shell__brand cedar-pressable"
            aria-label={resolvedAppName}
            title={resolvedAppName}
          >
            <span className="cedar-shell__brand-circle" aria-hidden="true">
              <CedarMark size={22} />
            </span>
            <span className="cedar-shell__brand-name" translate="no">
              {resolvedAppName}
            </span>
          </Link>

          <nav aria-label={copy.primaryNavLabel} className="cedar-shell__nav">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const label = t(item.labelKey);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-label={label}
                  title={label}
                  className="cedar-shell__nav-link cedar-morph-pill cedar-pressable"
                >
                  <span className="cedar-shell__nav-icon" aria-hidden="true">
                    <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
                  </span>
                  <span className="cedar-shell__nav-label">{label}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="cedar-shell__rail-footer">
          <AppearancePopover
            open={activeOverlay === 'desktop-appearance'}
            onOpenChange={handleDesktopAppearanceChange}
            side="top"
            align="start"
            sideOffset={10}
            onBack={() => setActiveOverlay('desktop-options')}
            anchor={
              <div className="cedar-shell__options-anchor">
                <OptionsMenu
                  open={activeOverlay === 'desktop-options'}
                  onOpenChange={handleDesktopOptionsChange}
                  side="top"
                  align="start"
                  sideOffset={10}
                  onOpenAppearance={() => setActiveOverlay('desktop-appearance')}
                  trigger={
                    <button
                      type="button"
                      className="cedar-shell__options-btn cedar-morph-pill cedar-pressable"
                      aria-label={copy.optionsLabel}
                      title={copy.optionsLabel}
                      data-active={isDesktopOptionsActive ? 'true' : undefined}
                    >
                      <span className="cedar-shell__options-icon" aria-hidden="true">
                        <Grip size={20} strokeWidth={1.5} />
                      </span>
                      <span className="cedar-shell__options-label">{copy.optionsLabel}</span>
                    </button>
                  }
                />
              </div>
            }
          />
        </div>
      </aside>

      {/* ── Main content landmark ───────────────────────────────── */}
      <main id="main-content" tabIndex={-1} className="cedar-shell__main">
        {children}
      </main>

      {/* ── Discrete floating sync pill (bottom-right desktop) ─── */}
      <button
        type="button"
        className="cedar-shell__sync-pill cedar-pressable"
        aria-label={syncAriaLabel}
        title={copy.retrySyncAction}
        onClick={handleSyncRetry}
        data-sync-state={syncSnapshot.state}
        data-sync-tone={syncPresentation.tone}
      >
        <span
          className="cedar-shell__sync-dot"
          data-sync-tone={syncPresentation.tone}
          aria-hidden="true"
        />
        <span className="cedar-shell__sync-text">{syncPresentation.label}</span>
        {syncPresentation.pendingCount > 0 ? (
          <span className="cedar-shell__sync-count cedar-tabular">
            {syncPresentation.pendingCount}
          </span>
        ) : null}
        {syncPresentation.tone === 'danger' || syncPresentation.tone === 'offline' ? (
          <RefreshCw size={12} strokeWidth={1.5} aria-hidden="true" />
        ) : null}
      </button>

      {/* ── Mobile floating bottom pill dock + 9-dot button (< 768px) ── */}
      <div className="cedar-shell__mobile-dock-wrap">
        <nav aria-label={copy.bottomNavLabel} className="cedar-shell__mobile-dock">
          {PRIMARY_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const label = t(item.labelKey);
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-label={label}
                title={label}
                className="cedar-shell__dock-link cedar-morph-pill cedar-pressable"
              >
                <span className="cedar-shell__dock-icon" aria-hidden="true">
                  <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
                </span>
                <span className="sr-only">{label}</span>
              </Link>
            );
          })}
        </nav>

        <AppearancePopover
          open={activeOverlay === 'mobile-appearance'}
          onOpenChange={handleMobileAppearanceChange}
          side="top"
          align="end"
          onBack={() => setActiveOverlay('mobile-options')}
          anchor={
            <div className="cedar-shell__mobile-options-anchor">
              <OptionsMenu
                open={activeOverlay === 'mobile-options'}
                onOpenChange={handleMobileOptionsChange}
                side="top"
                align="end"
                onOpenAppearance={() => setActiveOverlay('mobile-appearance')}
                trigger={
                  <button
                    type="button"
                    className="cedar-shell__mobile-options-btn cedar-morph-pill cedar-pressable"
                    aria-label={copy.optionsLabel}
                    title={copy.optionsLabel}
                    data-active={isMobileOptionsActive ? 'true' : undefined}
                  >
                    <Grip size={20} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                }
              />
            </div>
          }
        />
      </div>
    </div>
  );
}

export default AppShell;
