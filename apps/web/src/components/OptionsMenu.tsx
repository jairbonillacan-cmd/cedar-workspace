import type { SupportedLocale } from '@cedar/i18n';
import { cn } from '@cedar/ui';
import { Gauge, LogIn, LogOut, Moon, Palette, Settings, Sun } from 'lucide-react';
import { motion } from 'motion/react';
import { type ReactNode, useCallback, useRef } from 'react';
import { useAuth } from '../lib/auth-context';
import { useI18n } from '../lib/i18n';
import { useRouter } from '../lib/router';
import { useTheme } from '../lib/theme';
import { MorphLayer } from './morph';
import {
  morphStaggerChild,
  morphStaggerProps,
  morphSurfaceMotion,
  withToggleTrigger,
} from './morph-motion';
import './OptionsMenu.css';

interface OptionsMenuCopy {
  readonly title: string;
  readonly settings: string;
  readonly appearance: string;
  readonly usageAndCredits: string;
  readonly toggleTheme: string;
  readonly lightShort: string;
  readonly darkShort: string;
  readonly switchToLightAria: string;
  readonly switchToDarkAria: string;
}

const OPTIONS_MENU_COPY: Readonly<Record<SupportedLocale, OptionsMenuCopy>> = {
  es: {
    title: 'Opciones',
    settings: 'Configuración',
    appearance: 'Apariencia',
    usageAndCredits: 'Uso y Créditos',
    toggleTheme: 'Cambiar tema',
    lightShort: 'Claro',
    darkShort: 'Oscuro',
    switchToLightAria: 'Cambiar a tema claro',
    switchToDarkAria: 'Cambiar a tema oscuro OLED',
  },
  en: {
    title: 'Options',
    settings: 'Settings',
    appearance: 'Appearance',
    usageAndCredits: 'Usage & Credits',
    toggleTheme: 'Switch theme',
    lightShort: 'Light',
    darkShort: 'Dark',
    switchToLightAria: 'Switch to light theme',
    switchToDarkAria: 'Switch to OLED dark theme',
  },
};

export interface OptionsMenuProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly trigger: ReactNode;
  readonly side?: 'top' | 'bottom';
  readonly align?: 'start' | 'end';
  readonly sideOffset?: number;
  readonly onOpenAppearance: () => void;
  /** Shared layoutId with the trigger's <MorphGhost>, so the menu grows out of it. */
  readonly morphId?: string;
  readonly className?: string;
}

export function OptionsMenu({
  open,
  onOpenChange,
  trigger,
  side = 'top',
  align = 'end',
  sideOffset = 14,
  onOpenAppearance,
  morphId,
  className,
}: OptionsMenuProps): ReactNode {
  const { locale, t } = useI18n();
  const { resolvedTheme, setMode } = useTheme();
  const { push, replace } = useRouter();
  const { user, credits, isAuthenticated, signOut } = useAuth();

  const copy = OPTIONS_MENU_COPY[locale];
  const anchorRef = useRef<HTMLSpanElement | null>(null);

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
      ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(credits.totalRemaining)} / ${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(credits.monthlyAllowance)}`
      : null;

  const nextThemeLabel = resolvedTheme === 'dark' ? copy.lightShort : copy.darkShort;
  const themeAriaLabel = resolvedTheme === 'dark' ? copy.switchToLightAria : copy.switchToDarkAria;

  return (
    <>
      <span ref={anchorRef} className="cedar-morph-anchor">
        {withToggleTrigger(trigger, open, onOpenChange, 'menu')}
      </span>

      <MorphLayer
        open={open}
        onOpenChange={onOpenChange}
        anchorRef={anchorRef}
        side={side}
        align={align}
        offset={sideOffset}
        label={copy.title}
        variant="glass-inverted"
      >
        <motion.div
          layoutId={morphId}
          className={cn('cedar-morph-surface cedar-options-menu', className)}
          style={{ borderRadius: 18 }}
          {...morphSurfaceMotion}
        >
          <motion.div layout="position" className="cedar-options-menu__body" {...morphStaggerProps}>
            <motion.header className="cedar-options-menu__header" variants={morphStaggerChild}>
              <p className="cedar-options-menu__title">{copy.title}</p>
              {user !== null ? (
                <p className="cedar-options-menu__account" title={user.email}>
                  {user.email}
                </p>
              ) : null}
            </motion.header>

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
              onOpenCredits={handleOpenCredits}
              onToggleTheme={handleToggleTheme}
              onSignOut={handleSignOut}
              onSignIn={handleSignIn}
            />
          </motion.div>
        </motion.div>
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
  onOpenCredits,
  onToggleTheme,
  onSignOut,
  onSignIn,
}: OptionsMenuItemsProps): ReactNode {
  return (
    <div className="cedar-options-menu__list" role="menu" aria-label={copy.title}>
      <motion.button
        variants={morphStaggerChild}
        type="button"
        role="menuitem"
        className="cedar-options-menu__item cedar-pressable"
        onClick={onOpenSettings}
      >
        <span className="cedar-options-menu__icon" aria-hidden="true">
          <Settings size={15} strokeWidth={1.5} />
        </span>
        <span className="cedar-options-menu__label">{copy.settings}</span>
      </motion.button>

      <motion.button
        variants={morphStaggerChild}
        type="button"
        role="menuitem"
        className="cedar-options-menu__item cedar-pressable"
        onClick={onOpenAppearance}
      >
        <span className="cedar-options-menu__icon" aria-hidden="true">
          <Palette size={15} strokeWidth={1.5} />
        </span>
        <span className="cedar-options-menu__label">{copy.appearance}</span>
      </motion.button>

      <motion.button
        variants={morphStaggerChild}
        type="button"
        role="menuitem"
        className="cedar-options-menu__item cedar-pressable"
        onClick={onOpenCredits}
      >
        <span className="cedar-options-menu__icon" aria-hidden="true">
          <Gauge size={15} strokeWidth={1.5} />
        </span>
        <span className="cedar-options-menu__label">{copy.usageAndCredits}</span>
        {formattedCreditBadge !== null ? (
          <span className="cedar-options-menu__badge cedar-tabular">{formattedCreditBadge}</span>
        ) : null}
      </motion.button>

      <motion.button
        variants={morphStaggerChild}
        type="button"
        role="menuitem"
        aria-label={themeAriaLabel}
        className="cedar-options-menu__item cedar-pressable"
        onClick={onToggleTheme}
      >
        <span className="cedar-options-menu__icon" aria-hidden="true">
          {isDark ? <Sun size={15} strokeWidth={1.5} /> : <Moon size={15} strokeWidth={1.5} />}
        </span>
        <span className="cedar-options-menu__label">{copy.toggleTheme}</span>
        <span className="cedar-options-menu__pill">{nextThemeLabel}</span>
      </motion.button>

      <motion.hr variants={morphStaggerChild} className="cedar-options-menu__divider" />

      {isSignedIn ? (
        <motion.button
          variants={morphStaggerChild}
          type="button"
          role="menuitem"
          className="cedar-options-menu__item cedar-options-menu__item--danger cedar-pressable"
          onClick={onSignOut}
        >
          <span className="cedar-options-menu__icon" aria-hidden="true">
            <LogOut size={15} strokeWidth={1.5} />
          </span>
          <span className="cedar-options-menu__label">{signOutLabel}</span>
        </motion.button>
      ) : (
        <motion.button
          variants={morphStaggerChild}
          type="button"
          role="menuitem"
          className="cedar-options-menu__item cedar-pressable"
          onClick={onSignIn}
        >
          <span className="cedar-options-menu__icon" aria-hidden="true">
            <LogIn size={15} strokeWidth={1.5} />
          </span>
          <span className="cedar-options-menu__label">{signInLabel}</span>
        </motion.button>
      )}
    </div>
  );
}

export default OptionsMenu;
