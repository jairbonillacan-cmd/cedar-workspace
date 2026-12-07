import type { SupportedLocale } from '@cedar/i18n';
import { Popover, PopoverContent, PopoverTrigger, cn } from '@cedar/ui';
import { Gauge, LogIn, LogOut, Moon, Palette, Settings, Sun } from 'lucide-react';
import { type CSSProperties, type ReactNode, useCallback, useRef } from 'react';
import { useAuth } from '../lib/auth-context';
import { useI18n } from '../lib/i18n';
import { useRouter } from '../lib/router';
import { useTheme } from '../lib/theme';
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

function staggerStyle(index: number): CSSProperties {
  return { '--stagger-index': index } as CSSProperties;
}

export interface OptionsMenuProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly trigger: ReactNode;
  readonly side?: 'top' | 'right' | 'bottom' | 'left';
  readonly align?: 'start' | 'center' | 'end';
  readonly sideOffset?: number;
  readonly onOpenAppearance: () => void;
  readonly className?: string;
}

export function OptionsMenu({
  open,
  onOpenChange,
  trigger,
  side = 'right',
  align = 'end',
  sideOffset = 14,
  onOpenAppearance,
  className,
}: OptionsMenuProps): ReactNode {
  const { locale, t } = useI18n();
  const { resolvedTheme, setMode } = useTheme();
  const { push, replace } = useRouter();
  const { user, credits, isAuthenticated, signOut } = useAuth();

  const copy = OPTIONS_MENU_COPY[locale];
  const suppressCloseAutoFocusRef = useRef(false);

  const handleOpenSettings = useCallback(() => {
    onOpenChange(false);
    push('/settings');
  }, [onOpenChange, push]);

  const handleOpenAppearance = useCallback(() => {
    suppressCloseAutoFocusRef.current = true;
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
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>

      <PopoverContent
        variant="glass-inverted"
        side={side}
        align={align}
        sideOffset={sideOffset}
        width="auto"
        className={cn('cedar-options-menu', className)}
        aria-label={copy.title}
        onCloseAutoFocus={(event) => {
          if (suppressCloseAutoFocusRef.current) {
            suppressCloseAutoFocusRef.current = false;
            event.preventDefault();
          }
        }}
      >
        <header className="cedar-options-menu__header">
          <p className="cedar-options-menu__title">{copy.title}</p>
          {user !== null ? (
            <p className="cedar-options-menu__account" title={user.email}>
              {user.email}
            </p>
          ) : null}
        </header>

        <div className="cedar-options-menu__list" role="menu" aria-label={copy.title}>
          <button
            type="button"
            role="menuitem"
            className="cedar-options-menu__item cedar-flow-in cedar-pressable"
            style={staggerStyle(0)}
            onClick={handleOpenSettings}
          >
            <span className="cedar-options-menu__icon" aria-hidden="true">
              <Settings size={16} strokeWidth={1.5} />
            </span>
            <span className="cedar-options-menu__label">{copy.settings}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="cedar-options-menu__item cedar-flow-in cedar-pressable"
            style={staggerStyle(1)}
            onClick={handleOpenAppearance}
          >
            <span className="cedar-options-menu__icon" aria-hidden="true">
              <Palette size={16} strokeWidth={1.5} />
            </span>
            <span className="cedar-options-menu__label">{copy.appearance}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="cedar-options-menu__item cedar-flow-in cedar-pressable"
            style={staggerStyle(2)}
            onClick={handleOpenCredits}
          >
            <span className="cedar-options-menu__icon" aria-hidden="true">
              <Gauge size={16} strokeWidth={1.5} />
            </span>
            <span className="cedar-options-menu__label">{copy.usageAndCredits}</span>
            {formattedCreditBadge !== null ? (
              <span className="cedar-options-menu__badge cedar-tabular">
                {formattedCreditBadge}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            role="menuitem"
            aria-label={themeAriaLabel}
            className="cedar-options-menu__item cedar-flow-in cedar-pressable"
            style={staggerStyle(3)}
            onClick={handleToggleTheme}
          >
            <span className="cedar-options-menu__icon" aria-hidden="true">
              {resolvedTheme === 'dark' ? (
                <Sun size={16} strokeWidth={1.5} />
              ) : (
                <Moon size={16} strokeWidth={1.5} />
              )}
            </span>
            <span className="cedar-options-menu__label">{copy.toggleTheme}</span>
            <span className="cedar-options-menu__pill">{nextThemeLabel}</span>
          </button>

          <hr className="cedar-options-menu__divider" />

          {user !== null ? (
            <button
              type="button"
              role="menuitem"
              className="cedar-options-menu__item cedar-options-menu__item--danger cedar-flow-in cedar-pressable"
              style={staggerStyle(4)}
              onClick={handleSignOut}
            >
              <span className="cedar-options-menu__icon" aria-hidden="true">
                <LogOut size={16} strokeWidth={1.5} />
              </span>
              <span className="cedar-options-menu__label">{t('auth.signOut')}</span>
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="cedar-options-menu__item cedar-flow-in cedar-pressable"
              style={staggerStyle(4)}
              onClick={handleSignIn}
            >
              <span className="cedar-options-menu__icon" aria-hidden="true">
                <LogIn size={16} strokeWidth={1.5} />
              </span>
              <span className="cedar-options-menu__label">{t('auth.signIn')}</span>
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default OptionsMenu;
