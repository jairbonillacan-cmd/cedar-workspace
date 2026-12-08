import type { ThemeMode } from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import { type SegmentedTabOption, SegmentedTabs, Toggle, cn } from '@cedar/ui';
import {
  AlignJustify,
  ChevronLeft,
  Maximize2,
  Minimize2,
  Monitor,
  Moon,
  Palette,
  Sun,
  Type,
  X,
} from 'lucide-react';
import * as m from 'motion/react-m';
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import { useI18n } from '../lib/i18n';
import {
  CEDAR_PALETTES,
  type CedarPalette,
  type EditorWidth,
  type NavStyle,
  type TaskDensity,
  type TextScale,
  useTheme,
} from '../lib/theme';
import { MorphLayer } from './morph';
import {
  morphStaggerChild,
  morphStaggerProps,
  morphSurfaceMotion,
  withToggleTrigger,
} from './morph-motion';
import './AppearancePopover.css';

interface AppearanceCopy {
  readonly paletteGroupLabel: string;
  readonly themeGroupLabel: string;
  readonly themeDarkShort: string;
  readonly navStyleHeading: string;
  readonly navTasks: string;
  readonly navEditorial: string;
  readonly navCompact: string;
  readonly textScaleHeading: string;
  readonly textCompact: string;
  readonly textNormal: string;
  readonly textLarge: string;
  readonly editorWidthHeading: string;
  readonly widthReading: string;
  readonly widthFull: string;
  readonly taskDensityHeading: string;
  readonly densityComfortable: string;
  readonly densityCompact: string;
  readonly reduceMotionLabel: string;
  readonly reduceMotionHint: string;
  readonly backToOptions: string;
  readonly closeLabel: string;
  readonly paletteLabels: Readonly<Record<CedarPalette, string>>;
}

const APPEARANCE_COPY: Readonly<Record<SupportedLocale, AppearanceCopy>> = {
  es: {
    paletteGroupLabel: 'Paleta de color',
    themeGroupLabel: 'Modo de color',
    themeDarkShort: 'Oscuro',
    navStyleHeading: 'Navegación',
    navTasks: 'Orbes',
    navEditorial: 'Clásica',
    navCompact: 'Compacta',
    textScaleHeading: 'Tamaño de texto',
    textCompact: 'Compacto',
    textNormal: 'Normal',
    textLarge: 'Amplio',
    editorWidthHeading: 'Ancho de notas',
    widthReading: 'Lectura',
    widthFull: 'Completo',
    taskDensityHeading: 'Densidad de tareas',
    densityComfortable: 'Cómoda',
    densityCompact: 'Compacta',
    reduceMotionLabel: 'Reducir animaciones',
    reduceMotionHint: 'Transiciones más directas y discretas',
    backToOptions: 'Volver a opciones',
    closeLabel: 'Cerrar apariencia',
    paletteLabels: {
      oled: 'OLED',
      cedar: 'Cedro',
      graphite: 'Grafito',
      crimson: 'Carmesí',
      emerald: 'Esmeralda',
      cobalt: 'Cobalto',
      violet: 'Violeta',
      rose: 'Rosa',
    },
  },
  en: {
    paletteGroupLabel: 'Color palette',
    themeGroupLabel: 'Color mode',
    themeDarkShort: 'Dark',
    navStyleHeading: 'Navigation',
    navTasks: 'Orbs',
    navEditorial: 'Classic',
    navCompact: 'Compact',
    textScaleHeading: 'Text size',
    textCompact: 'Compact',
    textNormal: 'Normal',
    textLarge: 'Large',
    editorWidthHeading: 'Notes width',
    widthReading: 'Reading',
    widthFull: 'Full',
    taskDensityHeading: 'Task density',
    densityComfortable: 'Comfortable',
    densityCompact: 'Compact',
    reduceMotionLabel: 'Reduce motion',
    reduceMotionHint: 'Shorter, quieter interface transitions',
    backToOptions: 'Back to options',
    closeLabel: 'Close appearance',
    paletteLabels: {
      oled: 'OLED',
      cedar: 'Cedar',
      graphite: 'Graphite',
      crimson: 'Crimson',
      emerald: 'Emerald',
      cobalt: 'Cobalt',
      violet: 'Violet',
      rose: 'Rose',
    },
  },
};

export interface AppearancePopoverProps {
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly trigger?: ReactNode;
  readonly anchor?: ReactNode;
  readonly anchorRef?: RefObject<HTMLElement | null>;
  readonly side?: 'top' | 'bottom';
  readonly align?: 'start' | 'end';
  readonly sideOffset?: number;
  readonly overlapTrigger?: boolean;
  readonly onBack?: () => void;
  /** Shared layoutId: the panel morphs out of whichever surface held this id last. */
  readonly morphId?: string;
  readonly className?: string;
}

export function AppearancePopover({
  open,
  onOpenChange,
  trigger,
  anchor,
  anchorRef: externalAnchorRef,
  side = 'top',
  align = 'start',
  sideOffset = 10,
  overlapTrigger = false,
  onBack,
  morphId,
  className,
}: AppearancePopoverProps): ReactNode {
  const { locale, t } = useI18n();
  const {
    mode,
    setMode,
    palette,
    setPalette,
    navStyle,
    setNavStyle,
    textScale,
    setTextScale,
    editorWidth,
    setEditorWidth,
    taskDensity,
    setTaskDensity,
    reduceMotion,
    setReduceMotion,
  } = useTheme();

  const copy = APPEARANCE_COPY[locale];
  const internalAnchorRef = useRef<HTMLSpanElement | null>(null);
  const resolvedAnchorRef = externalAnchorRef ?? internalAnchorRef;
  const isOpen = open ?? false;
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      onOpenChange?.(nextOpen);
    },
    [onOpenChange],
  );

  const handleBackClick = useCallback(() => {
    onBack?.();
  }, [onBack]);

  const themeOptions = useMemo<readonly SegmentedTabOption<ThemeMode>[]>(
    () => [
      {
        value: 'light',
        label: t('settings.themeLight'),
        icon: <Sun size={14} strokeWidth={1.6} />,
      },
      {
        value: 'dark',
        label: copy.themeDarkShort,
        icon: <Moon size={14} strokeWidth={1.6} />,
      },
      {
        value: 'system',
        label: t('settings.themeSystem'),
        icon: <Monitor size={14} strokeWidth={1.6} />,
      },
    ],
    [copy.themeDarkShort, t],
  );

  const navStyleOptions = useMemo<readonly { readonly value: NavStyle; readonly label: string }[]>(
    () => [
      { value: 'tasks', label: copy.navTasks },
      { value: 'editorial', label: copy.navEditorial },
      { value: 'compact', label: copy.navCompact },
    ],
    [copy.navCompact, copy.navEditorial, copy.navTasks],
  );

  const textScaleOptions = useMemo<
    readonly { readonly value: TextScale; readonly label: string }[]
  >(
    () => [
      { value: 'compact', label: copy.textCompact },
      { value: 'normal', label: copy.textNormal },
      { value: 'large', label: copy.textLarge },
    ],
    [copy.textCompact, copy.textLarge, copy.textNormal],
  );

  const editorWidthOptions = useMemo<
    readonly { readonly value: EditorWidth; readonly label: string; readonly icon: ReactNode }[]
  >(
    () => [
      {
        value: 'reading',
        label: copy.widthReading,
        icon: <Minimize2 size={13} strokeWidth={1.5} aria-hidden="true" />,
      },
      {
        value: 'full',
        label: copy.widthFull,
        icon: <Maximize2 size={13} strokeWidth={1.5} aria-hidden="true" />,
      },
    ],
    [copy.widthFull, copy.widthReading],
  );

  const taskDensityOptions = useMemo<
    readonly { readonly value: TaskDensity; readonly label: string }[]
  >(
    () => [
      { value: 'comfortable', label: copy.densityComfortable },
      { value: 'compact', label: copy.densityCompact },
    ],
    [copy.densityComfortable, copy.densityCompact],
  );

  return (
    <>
      {externalAnchorRef === undefined && (trigger !== undefined || anchor !== undefined) ? (
        <span ref={internalAnchorRef} className="cedar-morph-anchor">
          {trigger ? withToggleTrigger(trigger, isOpen, handleOpenChange, 'dialog') : anchor}
        </span>
      ) : null}

      <MorphLayer
        open={isOpen}
        onOpenChange={handleOpenChange}
        anchorRef={resolvedAnchorRef}
        side={side}
        align={align}
        offset={sideOffset}
        overlapTrigger={overlapTrigger}
        label={t('settings.appearance')}
      >
        <m.div
          layoutId={morphId}
          className={cn('cedar-morph-surface cedar-appearance', className)}
          style={{ borderRadius: 36 }}
          {...morphSurfaceMotion}
        >
          <m.div layout="position" className="cedar-appearance__body" {...morphStaggerProps}>
            <m.header className="cedar-appearance__header" variants={morphStaggerChild}>
              <div className="cedar-appearance__title-group">
                {onBack ? (
                  <button
                    type="button"
                    className="cedar-appearance__header-btn cedar-pressable"
                    aria-label={copy.backToOptions}
                    onClick={handleBackClick}
                  >
                    <ChevronLeft size={16} strokeWidth={1.7} aria-hidden="true" />
                  </button>
                ) : null}
                <span className="cedar-appearance__title-icon" aria-hidden="true">
                  <Palette size={17} strokeWidth={1.75} />
                </span>
                <h2 className="cedar-appearance__title">{t('settings.appearance')}</h2>
              </div>

              {onOpenChange ? (
                <button
                  type="button"
                  className="cedar-appearance__header-btn cedar-pressable"
                  aria-label={copy.closeLabel}
                  onClick={() => onOpenChange(false)}
                >
                  <X size={16} strokeWidth={1.7} aria-hidden="true" />
                </button>
              ) : null}
            </m.header>

            {/* ── Living 3D Color Palette Orbs ────────────────────── */}
            <m.fieldset
              className="cedar-appearance__orb-grid"
              aria-label={copy.paletteGroupLabel}
              variants={morphStaggerChild}
            >
              {CEDAR_PALETTES.map((paletteKey, idx) => {
                const isSelected = palette === paletteKey;
                const label = copy.paletteLabels[paletteKey];
                const staggerStyle = { '--stagger-index': idx } as CSSProperties;
                return (
                  <button
                    key={paletteKey}
                    type="button"
                    style={staggerStyle}
                    data-palette-choice={paletteKey}
                    data-selected={isSelected ? 'true' : undefined}
                    aria-pressed={isSelected}
                    aria-label={label}
                    title={label}
                    className={cn(
                      'cedar-color-orb cedar-pressable',
                      `cedar-color-orb--${paletteKey}`,
                      isSelected && 'is-active',
                    )}
                    onClick={() => setPalette(paletteKey)}
                  >
                    <span className="sr-only">{label}</span>
                  </button>
                );
              })}
            </m.fieldset>

            {/* ── Light / Dark / System Mode ──────────────────────── */}
            <m.div className="cedar-appearance__section" variants={morphStaggerChild}>
              <SegmentedTabs
                aria-label={copy.themeGroupLabel}
                mode="radiogroup"
                options={themeOptions}
                value={mode}
                onValueChange={setMode}
                size="sm"
                fullWidth
                className="cedar-appearance__theme-tabs"
              />
            </m.div>

            {/* ── Navigation Style Picker (desktop-only) ──────────── */}
            <m.div
              className="cedar-appearance__section cedar-appearance__section--desktop-only"
              variants={morphStaggerChild}
            >
              <p className="cedar-appearance__section-label">{copy.navStyleHeading}</p>
              <fieldset className="cedar-appearance__nav-grid" aria-label={copy.navStyleHeading}>
                {navStyleOptions.map((option) => {
                  const isSelected = navStyle === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      data-nav-style-choice={option.value}
                      data-selected={isSelected ? 'true' : undefined}
                      aria-pressed={isSelected}
                      className={cn('cedar-nav-picker cedar-pressable', isSelected && 'is-active')}
                      onClick={() => setNavStyle(option.value)}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </fieldset>
            </m.div>

            {/* ── Functional Workspace Preferences ────────────────── */}
            <m.div className="cedar-appearance__prefs" variants={morphStaggerChild}>
              <div className="cedar-appearance__section">
                <p className="cedar-appearance__section-label">
                  <Type size={13} strokeWidth={1.5} aria-hidden="true" />
                  <span>{copy.textScaleHeading}</span>
                </p>
                <fieldset
                  className="cedar-appearance__choice-row cedar-appearance__choice-row--three"
                  aria-label={copy.textScaleHeading}
                >
                  {textScaleOptions.map((option) => {
                    const isSelected = textScale === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        data-text-scale-choice={option.value}
                        data-selected={isSelected ? 'true' : undefined}
                        aria-pressed={isSelected}
                        className="cedar-appearance__choice cedar-pressable"
                        onClick={() => setTextScale(option.value)}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </fieldset>
              </div>

              <div className="cedar-appearance__prefs-two">
                <div className="cedar-appearance__section cedar-appearance__section--desktop-only">
                  <p className="cedar-appearance__section-label">
                    <Maximize2 size={12} strokeWidth={1.5} aria-hidden="true" />
                    <span>{copy.editorWidthHeading}</span>
                  </p>
                  <fieldset
                    className="cedar-appearance__choice-row cedar-appearance__choice-row--two"
                    aria-label={copy.editorWidthHeading}
                  >
                    {editorWidthOptions.map((option) => {
                      const isSelected = editorWidth === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          data-editor-width-choice={option.value}
                          data-selected={isSelected ? 'true' : undefined}
                          aria-pressed={isSelected}
                          className="cedar-appearance__choice cedar-pressable"
                          onClick={() => setEditorWidth(option.value)}
                        >
                          {option.icon}
                          <span>{option.label}</span>
                        </button>
                      );
                    })}
                  </fieldset>
                </div>

                <div className="cedar-appearance__section">
                  <p className="cedar-appearance__section-label">
                    <AlignJustify size={12} strokeWidth={1.5} aria-hidden="true" />
                    <span>{copy.taskDensityHeading}</span>
                  </p>
                  <fieldset
                    className="cedar-appearance__choice-row cedar-appearance__choice-row--two"
                    aria-label={copy.taskDensityHeading}
                  >
                    {taskDensityOptions.map((option) => {
                      const isSelected = taskDensity === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          data-task-density-choice={option.value}
                          data-selected={isSelected ? 'true' : undefined}
                          aria-pressed={isSelected}
                          className="cedar-appearance__choice cedar-pressable"
                          onClick={() => setTaskDensity(option.value)}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </fieldset>
                </div>
              </div>
            </m.div>

            <m.div className="cedar-appearance__toggle-row" variants={morphStaggerChild}>
              <Toggle
                checked={reduceMotion}
                onCheckedChange={setReduceMotion}
                labelPosition="start"
                label={copy.reduceMotionLabel}
                description={copy.reduceMotionHint}
                className="cedar-appearance__toggle"
              />
            </m.div>
          </m.div>
        </m.div>
      </MorphLayer>
    </>
  );
}

export default AppearancePopover;
