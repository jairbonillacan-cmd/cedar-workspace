import type { SupportedLocale } from '@cedar/i18n';
import { cn } from '@cedar/ui';
import { Gauge, Keyboard, LogIn, LogOut, Moon, Palette, Search, Settings, Sun } from 'lucide-react';
import { AnimatePresence, LayoutGroup } from 'motion/react';
import * as m from 'motion/react-m';
import { type ReactNode, type RefObject, useCallback, useId, useRef, useState } from 'react';
import { useAuthState, useCredits } from '../lib/auth-context';
import { useI18n } from '../lib/i18n';
import { useRouter } from '../lib/router';
import { useResolvedTheme, useThemeActions } from '../lib/theme';
import { HoverHighlight, MorphLayer } from './morph';
import {
  MORPH_SURFACE_TRANSITION,
  morphStaggerChild,
  morphStaggerProps,
  morphStaggerRisingProps,
  morphSurfaceMotion,
  withToggleTrigger,
} from './morph-motion';
import './OptionsMenu.css';

interface OptionsMenuCopy {
  readonly title: string;
  readonly search: string;
  readonly settings: string;
  readonly appearance: string;
  readonly usageAndCredits: string;
  readonly toggleTheme: string;
  readonly keyboardShortcuts: string;
  readonly lightShort: string;
  readonly darkShort: string;
  readonly switchToLightAria: string;
  readonly switchToDarkAria: string;
}

const OPTIONS_MENU_COPY: Readonly<Record<SupportedLocale, OptionsMenuCopy>> = {
  es: {
    title: 'Opciones',
    search: 'Buscar',
    settings: 'Configuración',
    appearance: 'Apariencia',
    usageAndCredits: 'Uso y Créditos',
    toggleTheme: 'Cambiar tema',
    keyboardShortcuts: 'Atajos de teclado',
    lightShort: 'Claro',
    darkShort: 'Oscuro',
    switchToLightAria: 'Cambiar a tema claro',
    switchToDarkAria: 'Cambiar a tema oscuro OLED',
  },
  en: {
    title: 'Options',
    search: 'Search',
    settings: 'Settings',
    appearance: 'Appearance',
    usageAndCredits: 'Usage & Credits',
    toggleTheme: 'Switch theme',
    keyboardShortcuts: 'Keyboard shortcuts',
    lightShort: 'Light',
    darkShort: 'Dark',
    switchToLightAria: 'Switch to light theme',
    switchToDarkAria: 'Switch to OLED dark theme',
  },
};

const creditRemainingFormatters = new Map<string, Intl.NumberFormat>();
const creditAllowanceFormatters = new Map<string, Intl.NumberFormat>();

function formatCreditsBadge(locale: SupportedLocale, remaining: number, allowance: number): string {
  let remFmt = creditRemainingFormatters.get(locale);
  if (!remFmt) {
    remFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
    creditRemainingFormatters.set(locale, remFmt);
  }
  let allFmt = creditAllowanceFormatters.get(locale);
  if (!allFmt) {
    allFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
    creditAllowanceFormatters.set(locale, allFmt);
  }
  return `${remFmt.format(remaining)} / ${allFmt.format(allowance)}`;
}

export interface OptionsMenuProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly trigger?: ReactNode;
  readonly anchorRef?: RefObject<HTMLElement | null>;
  readonly side?: 'top' | 'bottom';
  readonly align?: 'start' | 'end';
  readonly sideOffset?: number;
  readonly overlapTrigger?: boolean;
  readonly onOpenAppearance: () => void;
  readonly onOpenSearch?: () => void;
  readonly onOpenShortcuts?: () => void;
  /** Shared layoutId with the trigger's <MorphGhost>, so the menu grows out of it. */
  readonly morphId?: string;
  /**
   * Shared layoutId with the trigger's text label: the label itself grows into
   * the menu title (and shrinks back on close).
   */
  readonly titleMorphId?: string;
  readonly className?: string;
}

export function OptionsMenu({
  open,
  onOpenChange,
  trigger,
  anchorRef: externalAnchorRef,
  side = 'top',
  align = 'end',
  sideOffset = 14,
  overlapTrigger = false,
  onOpenAppearance,
  onOpenSearch,
  onOpenShortcuts,
  morphId,
  titleMorphId,
  className,
}: OptionsMenuProps): ReactNode {
  const { locale, t } = useI18n();
  const resolvedTheme = useResolvedTheme();
  const { setMode } = useThemeActions();
  const { push, replace } = useRouter();
  const { user, isAuthenticated, signOut } = useAuthState();
  const credits = useCredits();

  const copy = OPTIONS_MENU_COPY[locale];
  const internalAnchorRef = useRef<HTMLSpanElement | null>(null);
  const resolvedAnchorRef = externalAnchorRef ?? internalAnchorRef;

  const handleOpenSearch = useCallback(() => {
    onOpenChange(false);
    onOpenSearch?.();
  }, [onOpenChange, onOpenSearch]);

  const handleOpenShortcuts = useCallback(() => {
    onOpenChange(false);
    onOpenShortcuts?.();
  }, [onOpenChange, onOpenShortcuts]);

  const handleOpenSettings = useCallback(() => {
    onOpenChange(false);
    push('/settings');
  }, [onOpenChange, push]);

  const handleOpenAppearance = useCallback(() => {
    onOpenChange(false);
    onOpenAppearance();
  }, [onOpenAppearance, onOpenChange]);

  const handleOpenCredits = useCallback(() => {
    onOpenChange(false);
    push('/settings', { query: { tab: 'credits' } });
  }, [onOpenChange, push]);

  const handleToggleTheme = useCallback(() => {
    setMode(resolvedTheme === 'dark' ? 'light' : 'dark');
  }, [resolvedTheme, setMode]);

  const handleSignOut = useCallback(() => {
    onOpenChange(false);
    void signOut().finally(() => {
      replace('/login');
    });
  }, [onOpenChange, replace, signOut]);

  const handleSignIn = useCallback(() => {
    onOpenChange(false);
    push('/login');
  }, [onOpenChange, push]);

  const formattedCreditBadge =
    isAuthenticated && credits !== null
      ? formatCreditsBadge(locale, credits.totalRemaining, credits.monthlyAllowance)
      : null;

  const nextThemeLabel = resolvedTheme === 'dark' ? copy.lightShort : copy.darkShort;
  const themeAriaLabel = resolvedTheme === 'dark' ? copy.switchToLightAria : copy.switchToDarkAria;

  return (
    <>
      {externalAnchorRef === undefined && trigger !== undefined ? (
        <span ref={internalAnchorRef} className="cedar-morph-anchor">
          {withToggleTrigger(trigger, open, onOpenChange, 'menu')}
        </span>
      ) : null}

      <MorphLayer
        open={open}
        onOpenChange={onOpenChange}
        anchorRef={resolvedAnchorRef}
        side={side}
        align={align}
        offset={sideOffset}
        overlapTrigger={overlapTrigger}
        label={copy.title}
        variant="glass-inverted"
      >
        <m.div
          layoutId={morphId}
          className={cn('cedar-morph-surface cedar-options-menu', className)}
          style={{ borderRadius: 36 }}
          {...morphSurfaceMotion}
        >
          <m.div
            layout="position"
            className="cedar-options-menu__body"
            {...(side === 'top' ? morphStaggerRisingProps : morphStaggerProps)}
          >
            <header className="cedar-options-menu__header">
              {titleMorphId ? (
                <m.p
                  layoutId={titleMorphId}
                  className="cedar-options-menu__title"
                  transition={MORPH_SURFACE_TRANSITION}
                >
                  {copy.title}
                </m.p>
              ) : (
                <m.p className="cedar-options-menu__title" variants={morphStaggerChild}>
                  {copy.title}
                </m.p>
              )}
              {user !== null ? (
                <m.p
                  className="cedar-options-menu__account"
                  title={user.email}
                  variants={morphStaggerChild}
                >
                  {user.email}
                </m.p>
              ) : null}
            </header>

            <OptionsMenuItems
              copy={copy}
              isSignedIn={user !== null}
              signOutLabel={t('auth.signOut')}
              signInLabel={t('auth.signIn')}
              formattedCreditBadge={formattedCreditBadge}
              isDark={resolvedTheme === 'dark'}
              nextThemeLabel={nextThemeLabel}
              themeAriaLabel={themeAriaLabel}
              onOpenSettings={handleOpenSettings}
              onOpenAppearance={handleOpenAppearance}
              onOpenSearch={onOpenSearch ? handleOpenSearch : undefined}
              onOpenShortcuts={onOpenShortcuts ? handleOpenShortcuts : undefined}
              onOpenCredits={handleOpenCredits}
              onToggleTheme={handleToggleTheme}
              onSignOut={handleSignOut}
              onSignIn={handleSignIn}
            />
          </m.div>
        </m.div>
      </MorphLayer>
    </>
  );
}

interface OptionsMenuItemsProps {
  readonly copy: OptionsMenuCopy;
  readonly isSignedIn: boolean;
  readonly signOutLabel: string;
  readonly signInLabel: string;
  readonly formattedCreditBadge: string | null;
  readonly isDark: boolean;
  readonly nextThemeLabel: string;
  readonly themeAriaLabel: string;
  readonly onOpenSettings: () => void;
  readonly onOpenAppearance: () => void;
  readonly onOpenSearch?: () => void;
  readonly onOpenShortcuts?: () => void;
  readonly onOpenCredits: () => void;
  readonly onToggleTheme: () => void;
  readonly onSignOut: () => void;
  readonly onSignIn: () => void;
}

function OptionsMenuItems({
  copy,
  isSignedIn,
  signOutLabel,
  signInLabel,
  formattedCreditBadge,
  isDark,
  nextThemeLabel,
  themeAriaLabel,
  onOpenSettings,
  onOpenAppearance,
  onOpenSearch,
  onOpenShortcuts,
  onOpenCredits,
  onToggleTheme,
  onSignOut,
  onSignIn,
}: OptionsMenuItemsProps): ReactNode {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const hoverScope = useId();
  const rowProps = { hoveredId, onHover: setHoveredId };

  return (
    <LayoutGroup id={hoverScope}>
      <div
        className="cedar-options-menu__list"
        role="menu"
        aria-label={copy.title}
        onPointerLeave={() => setHoveredId(null)}
        onKeyDown={(event) => {
          if (
            event.key !== 'ArrowDown' &&
            event.key !== 'ArrowUp' &&
            event.key !== 'Home' &&
            event.key !== 'End'
          ) {
            return;
          }
          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'),
          );
          if (items.length === 0) {
            return;
          }
          event.preventDefault();
          const currentIndex = items.findIndex((item) => item === document.activeElement);
          let nextIndex = 0;
          if (event.key === 'Home') {
            nextIndex = 0;
          } else if (event.key === 'End') {
            nextIndex = items.length - 1;
          } else if (event.key === 'ArrowDown') {
            nextIndex = currentIndex >= 0 ? (currentIndex + 1) % items.length : 0;
          } else {
            nextIndex = currentIndex > 0 ? currentIndex - 1 : items.length - 1;
          }
          items[nextIndex]?.focus();
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setHoveredId(null);
          }
        }}
      >
        {onOpenSearch ? (
          <OptionsMenuRow
            {...rowProps}
            id="search"
            icon={<Search size={15} strokeWidth={1.5} />}
            label={copy.search}
            onSelect={onOpenSearch}
          />
        ) : null}
        <OptionsMenuRow
          {...rowProps}
          id="settings"
          icon={<Settings size={15} strokeWidth={1.5} />}
          label={copy.settings}
          onSelect={onOpenSettings}
        />
        <OptionsMenuRow
          {...rowProps}
          id="appearance"
          icon={<Palette size={15} strokeWidth={1.5} />}
          label={copy.appearance}
          onSelect={onOpenAppearance}
        />
        <OptionsMenuRow
          {...rowProps}
          id="credits"
          icon={<Gauge size={15} strokeWidth={1.5} />}
          label={copy.usageAndCredits}
          onSelect={onOpenCredits}
          trailing={
            formattedCreditBadge !== null ? (
              <span className="cedar-options-menu__badge cedar-tabular">
                {formattedCreditBadge}
              </span>
            ) : null
          }
        />
        <OptionsMenuRow
          {...rowProps}
          id="theme"
          ariaLabel={themeAriaLabel}
          icon={isDark ? <Sun size={15} strokeWidth={1.5} /> : <Moon size={15} strokeWidth={1.5} />}
          label={copy.toggleTheme}
          onSelect={onToggleTheme}
          trailing={<span className="cedar-options-menu__pill">{nextThemeLabel}</span>}
        />
        {onOpenShortcuts ? (
          <OptionsMenuRow
            {...rowProps}
            id="shortcuts"
            icon={<Keyboard size={15} strokeWidth={1.5} />}
            label={copy.keyboardShortcuts}
            onSelect={onOpenShortcuts}
            trailing={
              <span className="cedar-options-menu__pill cedar-tabular" aria-hidden="true">
                ?
              </span>
            }
          />
        ) : null}

        <m.hr variants={morphStaggerChild} className="cedar-options-menu__divider" />

        {isSignedIn ? (
          <OptionsMenuRow
            {...rowProps}
            id="sign-out"
            danger
            icon={<LogOut size={15} strokeWidth={1.5} />}
            label={signOutLabel}
            onSelect={onSignOut}
          />
        ) : (
          <OptionsMenuRow
            {...rowProps}
            id="sign-in"
            icon={<LogIn size={15} strokeWidth={1.5} />}
            label={signInLabel}
            onSelect={onSignIn}
          />
        )}
      </div>
    </LayoutGroup>
  );
}

interface OptionsMenuRowProps {
  readonly id: string;
  readonly icon: ReactNode;
  readonly label: string;
  readonly onSelect: () => void;
  readonly hoveredId: string | null;
  readonly onHover: (id: string) => void;
  readonly ariaLabel?: string;
  readonly trailing?: ReactNode;
  readonly danger?: boolean;
}

function OptionsMenuRow({
  id,
  icon,
  label,
  onSelect,
  hoveredId,
  onHover,
  ariaLabel,
  trailing,
  danger = false,
}: OptionsMenuRowProps): ReactNode {
  return (
    <m.button
      variants={morphStaggerChild}
      type="button"
      role="menuitem"
      aria-label={ariaLabel}
      className={cn(
        'cedar-options-menu__item cedar-pressable',
        danger && 'cedar-options-menu__item--danger',
      )}
      onClick={onSelect}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'mouse') {
          return;
        }
        onHover(id);
      }}
      onFocus={(event) => {
        // The menu focuses its first row on open; only light it up for keyboard users.
        if (event.currentTarget.matches(':focus-visible')) {
          onHover(id);
        }
      }}
    >
      <AnimatePresence>
        {hoveredId === id ? (
          <HoverHighlight
            layoutId="options-hover"
            radius={999}
            className={
              danger
                ? 'cedar-hover-highlight--danger cedar-options-menu__hover-pill'
                : 'cedar-options-menu__hover-pill'
            }
          />
        ) : null}
      </AnimatePresence>
      <span className="cedar-options-menu__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="cedar-options-menu__label">{label}</span>
      {trailing}
    </m.button>
  );
}

export default OptionsMenu;
