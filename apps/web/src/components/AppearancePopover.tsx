import type { ThemeMode } from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
  type SegmentedTabOption,
  SegmentedTabs,
  cn,
} from '@cedar/ui';
import { Check, ChevronLeft, Monitor, Moon, Palette, Sun, X } from 'lucide-react';
import { type ReactNode, useCallback, useMemo, useRef } from 'react';
import { useI18n } from '../lib/i18n';
import { CEDAR_PALETTES, type CedarPalette, type NavStyle, useTheme } from '../lib/theme';
import './AppearancePopover.css';

interface PaletteOptionMeta {
  readonly id: CedarPalette;
  readonly label: Readonly<Record<SupportedLocale, string>>;
}

const PALETTE_META: readonly PaletteOptionMeta[] = [
  { id: 'oled', label: { es: 'OLED', en: 'OLED' } },
  { id: 'cedar', label: { es: 'Cedar', en: 'Cedar' } },
  { id: 'graphite', label: { es: 'Grafito', en: 'Graphite' } },
  { id: 'crimson', label: { es: 'Carmesí', en: 'Crimson' } },
  { id: 'emerald', label: { es: 'Esmeralda', en: 'Emerald' } },
  { id: 'cobalt', label: { es: 'Cobalto', en: 'Cobalt' } },
  { id: 'violet', label: { es: 'Violeta', en: 'Violet' } },
  { id: 'rose', label: { es: 'Rosa', en: 'Rose' } },
];

interface NavStyleOption {
  readonly value: NavStyle;
  readonly label: Readonly<Record<SupportedLocale, string>>;
}

const NAV_STYLE_OPTIONS: readonly NavStyleOption[] = [
  { value: 'editorial', label: { es: 'Editorial', en: 'Editorial' } },
  { value: 'rail', label: { es: 'Flotante', en: 'Floating' } },
  { value: 'classic', label: { es: 'Clásica', en: 'Classic' } },
  { value: 'pill', label: { es: 'Compacta', en: 'Compact' } },
];

interface AppearanceCopy {
  readonly themeGroupLabel: string;
  readonly themeDarkShort: string;
  readonly paletteHeading: string;
  readonly navigationHeading: string;
  readonly backToOptions: string;
  readonly closeLabel: string;
}

const APPEARANCE_COPY: Readonly<Record<SupportedLocale, AppearanceCopy>> = {
  es: {
    themeGroupLabel: 'Modo de color',
    themeDarkShort: 'Oscuro',
    paletteHeading: 'Paleta de color',
    navigationHeading: 'Navegación',
    backToOptions: 'Volver a opciones',
    closeLabel: 'Cerrar apariencia',
  },
  en: {
    themeGroupLabel: 'Color mode',
    themeDarkShort: 'Dark',
    paletteHeading: 'Color palette',
    navigationHeading: 'Navigation',
    backToOptions: 'Back to options',
    closeLabel: 'Close appearance',
  },
};

export interface AppearancePopoverProps {
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly trigger?: ReactNode;
  readonly anchor?: ReactNode;
  readonly side?: 'top' | 'right' | 'bottom' | 'left';
  readonly align?: 'start' | 'center' | 'end';
  readonly sideOffset?: number;
  readonly onBack?: () => void;
  readonly className?: string;
}

export function AppearancePopover({
  open,
  onOpenChange,
  trigger,
  anchor,
  side = 'right',
  align = 'end',
  sideOffset = 14,
  onBack,
  className,
}: AppearancePopoverProps): ReactNode {
  const { locale, t } = useI18n();
  const { mode, setMode, palette, setPalette, navStyle, setNavStyle } = useTheme();

  const copy = APPEARANCE_COPY[locale];
  const suppressCloseAutoFocusRef = useRef(false);

  const handleBackClick = useCallback(() => {
    suppressCloseAutoFocusRef.current = true;
    onBack?.();
  }, [onBack]);

  const themeOptions = useMemo<readonly SegmentedTabOption<ThemeMode>[]>(
    () => [
      {
        value: 'light',
        label: t('settings.themeLight'),
        icon: <Sun size={14} strokeWidth={1.5} />,
      },
      {
        value: 'dark',
        label: copy.themeDarkShort,
        icon: <Moon size={14} strokeWidth={1.5} />,
      },
      {
        value: 'system',
        label: t('settings.themeSystem'),
        icon: <Monitor size={14} strokeWidth={1.5} />,
      },
    ],
    [copy.themeDarkShort, t],
  );

  const orderedPalettes = useMemo(
    () =>
      CEDAR_PALETTES.map(
        (id) => PALETTE_META.find((entry) => entry.id === id) ?? { id, label: { es: id, en: id } },
      ),
    [],
  );

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {trigger ? <PopoverTrigger asChild>{trigger}</PopoverTrigger> : null}
      {anchor ? <PopoverAnchor asChild>{anchor}</PopoverAnchor> : null}

      <PopoverContent
        side={side}
        align={align}
        sideOffset={sideOffset}
        width="auto"
        className={cn('cedar-appearance', className)}
        aria-label={t('settings.appearance')}
        onCloseAutoFocus={(event) => {
          if (suppressCloseAutoFocusRef.current) {
            suppressCloseAutoFocusRef.current = false;
            event.preventDefault();
          }
        }}
      >
        <header className="cedar-appearance__header">
          <div className="cedar-appearance__title-group">
            {onBack ? (
              <button
                type="button"
                className="cedar-appearance__header-btn cedar-pressable"
                aria-label={copy.backToOptions}
                onClick={handleBackClick}
              >
                <ChevronLeft size={16} strokeWidth={1.5} aria-hidden="true" />
              </button>
            ) : (
              <span className="cedar-appearance__title-icon" aria-hidden="true">
                <Palette size={18} strokeWidth={1.5} />
              </span>
            )}
            <h2 className="cedar-appearance__title">{t('settings.appearance')}</h2>
          </div>

          {onOpenChange ? (
            <button
              type="button"
              className="cedar-appearance__header-btn cedar-pressable"
              aria-label={copy.closeLabel}
              onClick={() => onOpenChange(false)}
            >
              <X size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : null}
        </header>

        <div className="cedar-appearance__section">
          <SegmentedTabs
            aria-label={copy.themeGroupLabel}
            options={themeOptions}
            value={mode}
            onValueChange={setMode}
            size="sm"
            fullWidth
            className="cedar-appearance__theme-tabs"
          />
        </div>

        <div className="cedar-appearance__section">
          <p className="cedar-appearance__section-label">{copy.paletteHeading}</p>
          <fieldset className="cedar-appearance__orb-grid" aria-label={copy.paletteHeading}>
            {orderedPalettes.map((item) => {
              const isSelected = palette === item.id;
              const paletteLabel = item.label[locale];
              return (
                <button
                  key={item.id}
                  type="button"
                  data-palette={item.id}
                  data-orb={item.id}
                  data-selected={isSelected ? 'true' : undefined}
                  aria-pressed={isSelected}
                  aria-label={paletteLabel}
                  title={paletteLabel}
                  className="cedar-appearance__orb cedar-morph-pill cedar-pressable"
                  onClick={() => setPalette(item.id)}
                >
                  {isSelected ? (
                    <Check
                      size={16}
                      strokeWidth={2}
                      className="cedar-appearance__orb-check"
                      aria-hidden="true"
                    />
                  ) : null}
                </button>
              );
            })}
          </fieldset>
        </div>

        <div className="cedar-appearance__section">
          <p className="cedar-appearance__section-label">{copy.navigationHeading}</p>
          <fieldset className="cedar-appearance__nav-pills" aria-label={copy.navigationHeading}>
            {NAV_STYLE_OPTIONS.map((option) => {
              const isSelected = navStyle === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  data-nav-choice={option.value}
                  data-selected={isSelected ? 'true' : undefined}
                  aria-pressed={isSelected}
                  className="cedar-appearance__nav-pill cedar-pressable"
                  onClick={() => setNavStyle(option.value)}
                >
                  {option.label[locale]}
                </button>
              );
            })}
          </fieldset>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default AppearancePopover;
