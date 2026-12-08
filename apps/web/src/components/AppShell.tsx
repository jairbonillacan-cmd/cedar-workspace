import type { SupportedLocale } from '@cedar/i18n';
import { cn } from '@cedar/ui';
import {
  Calendar,
  Grip,
  Home,
  ListChecks,
  PanelLeft,
  RefreshCw,
  Search,
  Settings,
} from 'lucide-react';
import { motion } from 'motion/react';
import { type ReactNode, Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { type SyncSnapshot, useSyncEngine, useSyncSnapshot } from '../lib/clients';
import { appEnv } from '../lib/env';
import { useI18n } from '../lib/i18n';
import { type AppRoute, Link } from '../lib/router';
import { useTheme } from '../lib/theme';
import { AppearancePopover } from './AppearancePopover';
import { CedarMark } from './CedarMark';
import { NotificationsPopover, useNotificationsInbox } from './NotificationsPopover';
import { OptionsMenu } from './OptionsMenu';
import { MorphGhost } from './morph';
import { MORPH_SURFACE_TRANSITION } from './morph-motion';
import './AppShell.css';

const LazyCommandPalette = lazy(() =>
  import('./CommandPalette').then((module) => ({ default: module.CommandPalette })),
);

function useGlobalCommandPaletteShortcut(onToggle: () => void): void {
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.shiftKey) {
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onToggle();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onToggle]);
}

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

/**
 * One shared layoutId per trigger: the Opciones button, its menu, and the
 * Apariencia panel are the same "surface" morphing between three shapes.
 */
const DESKTOP_OPTIONS_MORPH_ID = 'cedar-options-morph-desktop';
const MOBILE_OPTIONS_MORPH_ID = 'cedar-options-morph-mobile';
const DESKTOP_OPTIONS_TITLE_MORPH_ID = 'cedar-options-title-desktop';

type SyncTone = 'saved' | 'syncing' | 'offline' | 'warning' | 'danger';
type ActiveOverlay =
  | null
  | 'desktop-options'
  | 'desktop-appearance'
  | 'desktop-notifications'
  | 'mobile-options'
  | 'mobile-appearance'
  | 'mobile-notifications';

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
  readonly toggleSidebar: string;
  readonly searchLabel: string;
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
    toggleSidebar: 'Alternar barra lateral',
    searchLabel: 'Buscar (Ctrl+K)',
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
    toggleSidebar: 'Toggle sidebar',
    searchLabel: 'Search (Cmd+K)',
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

function SyncStatusControl(): ReactNode {
  const { locale, t } = useI18n();
  const syncEngine = useSyncEngine();
  const syncSnapshot = useSyncSnapshot();
  const [isRetryingSync, setIsRetryingSync] = useState(false);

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

  const syncAriaLabel =
    syncPresentation.pendingCount > 0
      ? `${syncPresentation.label} (${syncPresentation.pendingCount}) · ${copy.retrySyncAction}`
      : `${syncPresentation.label} · ${copy.retrySyncAction}`;

  return (
    <>
      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {syncPresentation.pendingCount > 0
          ? `${syncPresentation.label} (${syncPresentation.pendingCount})`
          : syncPresentation.label}
      </output>

      <button
        type="button"
        className="cedar-shell__sync-pill"
        aria-label={syncAriaLabel}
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
          <RefreshCw size={11} strokeWidth={1.5} aria-hidden="true" />
        ) : null}
      </button>
    </>
  );
}

export function AppShell({ children, appName, className }: AppShellProps): ReactNode {
  const resolvedAppName = appName?.trim() || appEnv.appName;
  const { locale, t } = useI18n();
  const { navStyle } = useTheme();
  const notificationsInbox = useNotificationsInbox();

  const [activeOverlay, setActiveOverlay] = useState<ActiveOverlay>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMounted, setPaletteMounted] = useState(false);

  const isEditorial = navStyle === 'editorial';
  const isCompactRail = navStyle === 'compact';

  const openPalette = useCallback(() => {
    setActiveOverlay(null);
    setPaletteMounted(true);
    setPaletteOpen(true);
  }, []);

  const togglePalette = useCallback(() => {
    setActiveOverlay(null);
    setPaletteMounted(true);
    setPaletteOpen((open) => !open);
  }, []);

  useGlobalCommandPaletteShortcut(togglePalette);

  const copy = SHELL_COPY[locale];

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

  const handleDesktopNotificationsChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setPaletteOpen(false);
    }
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'desktop-notifications';
      }
      return current === 'desktop-notifications' ? null : current;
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

  const handleMobileNotificationsChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setPaletteOpen(false);
    }
    setActiveOverlay((current) => {
      if (nextOpen) {
        return 'mobile-notifications';
      }
      return current === 'mobile-notifications' ? null : current;
    });
  }, []);

  const isDesktopOptionsActive =
    activeOverlay === 'desktop-options' || activeOverlay === 'desktop-appearance';
  const isMobileOptionsActive =
    activeOverlay === 'mobile-options' || activeOverlay === 'mobile-appearance';

  return (
    <div
      className={cn('cedar-shell', className)}
      data-nav-style={navStyle}
      data-sidebar-collapsed={isEditorial && sidebarCollapsed ? 'true' : undefined}
    >
      <a href="#main-content" className="cedar-shell__skip-link">
        {copy.skipToContent}
      </a>

      {/* ── Desktop Sidebar / Floating Orb Rail (>= 768px) ─────── */}
      <aside
        className="cedar-shell__rail"
        data-nav-style={navStyle}
        aria-label={copy.primaryNavLabel}
      >
        {isEditorial ? (
          <div className="cedar-shell__rail-top">
            <div className="cedar-shell__rail-utility">
              <button
                type="button"
                className="cedar-shell__collapse-btn"
                aria-label={copy.toggleSidebar}
                aria-expanded={!sidebarCollapsed}
                onClick={() => setSidebarCollapsed((curr) => !curr)}
              >
                <PanelLeft size={16} strokeWidth={1.5} aria-hidden="true" />
              </button>

              {!sidebarCollapsed ? (
                <>
                  <Link to="/notes" className="cedar-shell__brand" aria-label={resolvedAppName}>
                    <CedarMark size={18} />
                  </Link>

                  <div className="cedar-shell__utility-actions">
                    <button
                      type="button"
                      className="cedar-shell__search-btn"
                      aria-label={copy.searchLabel}
                      aria-haspopup="dialog"
                      aria-expanded={paletteOpen}
                      onClick={openPalette}
                    >
                      <Search size={16} strokeWidth={1.5} aria-hidden="true" />
                    </button>

                    <NotificationsPopover
                      inbox={notificationsInbox}
                      open={activeOverlay === 'desktop-notifications'}
                      onOpenChange={handleDesktopNotificationsChange}
                      side="bottom"
                      align="start"
                      sideOffset={10}
                      triggerClassName="cedar-shell__notifications-btn"
                    />
                  </div>
                </>
              ) : null}
            </div>

            {!sidebarCollapsed ? (
              <nav aria-label={copy.primaryNavLabel} className="cedar-shell__nav">
                {PRIMARY_NAV_ITEMS.map((item) => {
                  const label = t(item.labelKey);
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      aria-label={label}
                      className="cedar-shell__nav-link"
                    >
                      <span className="cedar-shell__nav-label" data-label={label}>
                        {label}
                      </span>
                    </Link>
                  );
                })}
              </nav>
            ) : null}
          </div>
        ) : (
          /* ── Floating Orb Icon Rail ("tasks" default & "compact") ── */
          <div className="cedar-shell__orb-top">
            <Link
              to="/notes"
              className="cedar-shell__orb-brand cedar-morph-pill cedar-pressable"
              aria-label={resolvedAppName}
              data-tooltip={resolvedAppName}
            >
              <CedarMark size={isCompactRail ? 18 : 22} />
            </Link>

            <nav aria-label={copy.primaryNavLabel} className="cedar-shell__orb-nav">
              {PRIMARY_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const label = t(item.labelKey);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-label={label}
                    data-tooltip={label}
                    className="cedar-shell__orb-link cedar-morph-pill cedar-pressable"
                  >
                    <span className="cedar-shell__orb-icon" aria-hidden="true">
                      <Icon size={isCompactRail ? 18 : 20} strokeWidth={1.65} />
                    </span>
                    <span className="sr-only">{label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>
        )}

        {/* Single persistent footer mount so switching navStyle inside AppearancePopover never remounts it */}
        {!(isEditorial && sidebarCollapsed) ? (
          <div className={isEditorial ? 'cedar-shell__rail-footer' : 'cedar-shell__orb-footer'}>
            {!isEditorial ? (
              <div className="cedar-shell__utility-actions cedar-shell__utility-actions--orb">
                <button
                  type="button"
                  className="cedar-shell__orb-utility cedar-morph-pill cedar-pressable"
                  aria-label={copy.searchLabel}
                  data-tooltip={`${copy.searchLabel} · ⌘K`}
                  aria-haspopup="dialog"
                  aria-expanded={paletteOpen}
                  onClick={openPalette}
                >
                  <Search size={17} strokeWidth={1.65} aria-hidden="true" />
                </button>

                <NotificationsPopover
                  inbox={notificationsInbox}
                  open={activeOverlay === 'desktop-notifications'}
                  onOpenChange={handleDesktopNotificationsChange}
                  side="top"
                  align="start"
                  sideOffset={12}
                  iconSize={17}
                  triggerClassName="cedar-shell__orb-utility cedar-shell__orb-notifications cedar-morph-pill cedar-pressable"
                />
              </div>
            ) : null}

            <AppearancePopover
              open={activeOverlay === 'desktop-appearance'}
              onOpenChange={handleDesktopAppearanceChange}
              side="top"
              align="start"
              sideOffset={isEditorial ? 10 : 12}
              overlapTrigger={!isEditorial}
              morphId={DESKTOP_OPTIONS_MORPH_ID}
              onBack={() => setActiveOverlay('desktop-options')}
              anchor={
                <div className="cedar-shell__options-anchor">
                  <OptionsMenu
                    open={activeOverlay === 'desktop-options'}
                    onOpenChange={handleDesktopOptionsChange}
                    side="top"
                    align="start"
                    sideOffset={isEditorial ? 10 : 12}
                    overlapTrigger={!isEditorial}
                    morphId={DESKTOP_OPTIONS_MORPH_ID}
                    titleMorphId={isEditorial ? DESKTOP_OPTIONS_TITLE_MORPH_ID : undefined}
                    onOpenAppearance={() => setActiveOverlay('desktop-appearance')}
                    trigger={
                      isEditorial ? (
                        <button
                          type="button"
                          className="cedar-shell__options-btn"
                          aria-label={copy.optionsLabel}
                          data-active={isDesktopOptionsActive ? 'true' : undefined}
                        >
                          {isDesktopOptionsActive ? null : (
                            <MorphGhost layoutId={DESKTOP_OPTIONS_MORPH_ID} />
                          )}
                          {isDesktopOptionsActive ? (
                            <span
                              className="cedar-shell__options-label"
                              style={{ visibility: 'hidden' }}
                            >
                              {copy.optionsLabel}
                            </span>
                          ) : (
                            <motion.span
                              layoutId={DESKTOP_OPTIONS_TITLE_MORPH_ID}
                              className="cedar-shell__options-label"
                              transition={MORPH_SURFACE_TRANSITION}
                            >
                              {copy.optionsLabel}
                            </motion.span>
                          )}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="cedar-shell__orb-options cedar-morph-pill cedar-pressable"
                          aria-label={copy.optionsLabel}
                          data-tooltip={copy.optionsLabel}
                          data-active={isDesktopOptionsActive ? 'true' : undefined}
                        >
                          {isDesktopOptionsActive ? null : (
                            <MorphGhost
                              layoutId={DESKTOP_OPTIONS_MORPH_ID}
                              radius={isCompactRail ? 22 : 28}
                            />
                          )}
                          <Grip
                            size={isCompactRail ? 18 : 20}
                            strokeWidth={1.65}
                            aria-hidden="true"
                          />
                        </button>
                      )
                    }
                  />
                </div>
              }
            />
          </div>
        ) : null}
      </aside>

      {/* ── Main content landmark ───────────────────────────────── */}
      <main id="main-content" tabIndex={-1} className="cedar-shell__main">
        {children}
      </main>

      {/* ── Whisper-quiet bottom-right sync status caption ──────── */}
      <SyncStatusControl />

      {/* ── Mobile floating bottom pill dock + options button (< 768px) ── */}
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
                className="cedar-shell__dock-link cedar-morph-pill cedar-pressable"
              >
                <span className="cedar-shell__dock-icon" aria-hidden="true">
                  <Icon size={20} strokeWidth={1.7} aria-hidden="true" />
                </span>
                <span className="sr-only">{label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="cedar-shell__mobile-notifications-anchor">
          <NotificationsPopover
            inbox={notificationsInbox}
            open={activeOverlay === 'mobile-notifications'}
            onOpenChange={handleMobileNotificationsChange}
            side="top"
            align="end"
            sideOffset={12}
            iconSize={18}
            triggerClassName="cedar-shell__mobile-notifications-btn cedar-morph-pill cedar-pressable"
          />
        </div>

        <AppearancePopover
          open={activeOverlay === 'mobile-appearance'}
          onOpenChange={handleMobileAppearanceChange}
          side="top"
          align="end"
          overlapTrigger
          morphId={MOBILE_OPTIONS_MORPH_ID}
          onBack={() => setActiveOverlay('mobile-options')}
          anchor={
            <div className="cedar-shell__mobile-options-anchor">
              <OptionsMenu
                open={activeOverlay === 'mobile-options'}
                onOpenChange={handleMobileOptionsChange}
                side="top"
                align="end"
                overlapTrigger
                morphId={MOBILE_OPTIONS_MORPH_ID}
                onOpenAppearance={() => setActiveOverlay('mobile-appearance')}
                onOpenSearch={openPalette}
                trigger={
                  <button
                    type="button"
                    className="cedar-shell__mobile-options-btn cedar-morph-pill cedar-pressable"
                    aria-label={copy.optionsLabel}
                    data-active={isMobileOptionsActive ? 'true' : undefined}
                  >
                    {isMobileOptionsActive ? null : (
                      <MorphGhost layoutId={MOBILE_OPTIONS_MORPH_ID} radius={29} />
                    )}
                    <Grip size={20} strokeWidth={1.7} aria-hidden="true" />
                  </button>
                }
              />
            </div>
          }
        />
      </div>

      {paletteMounted ? (
        <Suspense fallback={null}>
          <LazyCommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
        </Suspense>
      ) : null}
    </div>
  );
}

export default AppShell;
