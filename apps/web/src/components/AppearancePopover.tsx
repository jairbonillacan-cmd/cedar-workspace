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
  SlidersHorizontal,
  Sun,
  Type,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { type ReactNode, useCallback, useMemo, useRef } from 'react';
import { useI18n } from '../lib/i18n';
import { type EditorWidth, type TaskDensity, type TextScale, useTheme } from '../lib/theme';
import { MorphLayer } from './morph';
import {
  morphStaggerChild,
  morphStaggerProps,
  morphSurfaceMotion,
  withToggleTrigger,
} from './morph-motion';
import './AppearancePopover.css';

interface AppearanceCopy {
  readonly themeGroupLabel: string;
  readonly themeDarkShort: string;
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
}

const APPEARANCE_COPY: Readonly<Record<SupportedLocale, AppearanceCopy>> = {
  es: {
    themeGroupLabel: 'Modo de color',
    themeDarkShort: 'Oscuro',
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
  },
  en: {
    themeGroupLabel: 'Color mode',
    themeDarkShort: 'Dark',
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
  },
};

export interface AppearancePopoverProps {
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly trigger?: ReactNode;
  readonly anchor?: ReactNode;
  readonly side?: 'top' | 'bottom';
  readonly align?: 'start' | 'end';
  readonly sideOffset?: number;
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
  side = 'top',
  align = 'start',
  sideOffset = 10,
  onBack,
  morphId,
  className,
}: AppearancePopoverProps): ReactNode {
  const { locale, t } = useI18n();
  const {
    mode,
    setMode,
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
  const anchorRef = useRef<HTMLSpanElement | null>(null);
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
      <span ref={anchorRef} className="cedar-morph-anchor">
        {trigger ? withToggleTrigger(trigger, isOpen, handleOpenChange, 'dialog') : anchor}
      </span>

      <MorphLayer
        open={isOpen}
        onOpenChange={handleOpenChange}
        anchorRef={anchorRef}
        side={side}
        align={align}
        offset={sideOffset}
        label={t('settings.appearance')}
      >
        <motion.div
          layoutId={morphId}
          className={cn('cedar-morph-surface cedar-appearance', className)}
          style={{ borderRadius: 20 }}
          {...morphSurfaceMotion}
        >
          <motion.div layout="position" className="cedar-appearance__body" {...morphStaggerProps}>
            <motion.header className="cedar-appearance__header" variants={morphStaggerChild}>
              <div className="cedar-appearance__title-group">
                {onBack ? (
                  <button
                    type="button"
                    className="cedar-appearance__header-btn cedar-pressable"
                    aria-label={copy.backToOptions}
                    onClick={handleBackClick}
                  >
                    <ChevronLeft size={15} strokeWidth={1.6} aria-hidden="true" />
                  </button>
                ) : (
                  <span className="cedar-appearance__title-icon" aria-hidden="true">
                    <SlidersHorizontal size={15} strokeWidth={1.5} />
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
                  <X size={15} strokeWidth={1.6} aria-hidden="true" />
                </button>
              ) : null}
            </motion.header>

            <motion.div className="cedar-appearance__section" variants={morphStaggerChild}>
              <SegmentedTabs
                aria-label={copy.themeGroupLabel}
                options={themeOptions}
                value={mode}
                onValueChange={setMode}
                size="sm"
                fullWidth
                className="cedar-appearance__theme-tabs"
              />
            </motion.div>

            <motion.div className="cedar-appearance__section" variants={morphStaggerChild}>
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
            </motion.div>

            <motion.div className="cedar-appearance__section" variants={morphStaggerChild}>
              <p className="cedar-appearance__section-label">
                <Maximize2 size={13} strokeWidth={1.5} aria-hidden="true" />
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
            </motion.div>

            <motion.div className="cedar-appearance__section" variants={morphStaggerChild}>
              <p className="cedar-appearance__section-label">
                <AlignJustify size={13} strokeWidth={1.5} aria-hidden="true" />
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
            </motion.div>

            <motion.div className="cedar-appearance__toggle-row" variants={morphStaggerChild}>
              <Toggle
                checked={reduceMotion}
                onCheckedChange={setReduceMotion}
                labelPosition="start"
                label={copy.reduceMotionLabel}
                description={copy.reduceMotionHint}
                className="cedar-appearance__toggle"
              />
            </motion.div>
          </motion.div>
        </motion.div>
      </MorphLayer>
    </>
  );
}

export default AppearancePopover;
