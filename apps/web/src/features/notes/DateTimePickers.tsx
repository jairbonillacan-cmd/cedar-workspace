import { Popover, PopoverContent, PopoverTrigger, cn } from '@cedar/ui';
import './DateTimePickers.css';
import { Calendar, CalendarOff, ChevronLeft, ChevronRight, Clock, X } from 'lucide-react';
import { AnimatePresence, LayoutGroup, motion, useReducedMotionConfig } from 'motion/react';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RadialReveal, SelectionPill } from '../../components/morph';
import {
  isReduceMotionPreferred,
  sharedAxisSlideVariants,
  sharedAxisZoomVariants,
} from '../../components/morph-motion';

/** Digits roll vertically when they change (odometer feel). */
function RollingDigits({ value }: { readonly value: string }): ReactNode {
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion = Boolean(reduceMotionConfig) || isReduceMotionPreferred();

  if (isReducedMotion) {
    return (
      <span className="cedar-rolling-digits">
        <span className="cedar-rolling-digits__value">{value}</span>
      </span>
    );
  }

  return (
    <span className="cedar-rolling-digits">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={value}
          className="cedar-rolling-digits__value"
          initial={{ y: '55%', opacity: 0, filter: 'blur(3px)' }}
          animate={{ y: '0%', opacity: 1, filter: 'blur(0px)' }}
          exit={{ y: '-55%', opacity: 0, filter: 'blur(3px)' }}
          transition={{ type: 'spring', stiffness: 520, damping: 38 }}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

const WEEKDAYS: Readonly<
  Record<'es' | 'en', readonly { readonly id: string; readonly label: string }[]>
> = {
  es: [
    { id: 'mon', label: 'Lu' },
    { id: 'tue', label: 'Ma' },
    { id: 'wed', label: 'Mi' },
    { id: 'thu', label: 'Ju' },
    { id: 'fri', label: 'Vi' },
    { id: 'sat', label: 'Sá' },
    { id: 'sun', label: 'Do' },
  ],
  en: [
    { id: 'mon', label: 'Mo' },
    { id: 'tue', label: 'Tu' },
    { id: 'wed', label: 'We' },
    { id: 'thu', label: 'Th' },
    { id: 'fri', label: 'Fr' },
    { id: 'sat', label: 'Sa' },
    { id: 'sun', label: 'Su' },
  ],
};

const SHORT_MONTHS: Readonly<Record<'es' | 'en', readonly string[]>> = {
  es: ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sept', 'Oct', 'Nov', 'Dic'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};

const SHORT_MONTH_LOOKUP: Readonly<Record<string, number>> = {
  ene: 0,
  jan: 0,
  feb: 1,
  mar: 2,
  abr: 3,
  apr: 3,
  may: 4,
  mayo: 4,
  jun: 5,
  jul: 6,
  ago: 7,
  aug: 7,
  sep: 8,
  sept: 8,
  oct: 9,
  nov: 10,
  dic: 11,
  dec: 11,
};

const SHORT_DATE_FORMATTERS: Readonly<Record<'es' | 'en', Intl.DateTimeFormat>> = {
  es: new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short' }),
  en: new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short' }),
};

const SHORT_DATE_WITH_YEAR_FORMATTERS: Readonly<Record<'es' | 'en', Intl.DateTimeFormat>> = {
  es: new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }),
  en: new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', year: 'numeric' }),
};

const MONTH_LONG_FORMATTERS: Readonly<Record<'es' | 'en', Intl.DateTimeFormat>> = {
  es: new Intl.DateTimeFormat('es-MX', { month: 'long' }),
  en: new Intl.DateTimeFormat('en-US', { month: 'long' }),
};

const FULL_DAY_ARIA_FORMATTERS: Readonly<Record<'es' | 'en', Intl.DateTimeFormat>> = {
  es: new Intl.DateTimeFormat('es-MX', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }),
  en: new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }),
};

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function shiftMonthClamped(date: Date, deltaMonths: number): Date {
  const targetMonthStart = new Date(date.getFullYear(), date.getMonth() + deltaMonths, 1);
  const maxDay = new Date(
    targetMonthStart.getFullYear(),
    targetMonthStart.getMonth() + 1,
    0,
  ).getDate();
  return new Date(
    targetMonthStart.getFullYear(),
    targetMonthStart.getMonth(),
    Math.min(date.getDate(), maxDay),
  );
}

function toIsoDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatFriendlyDate(date: Date, locale: 'es' | 'en', now = new Date()): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);

  if (isSameDay(date, today)) {
    return locale === 'en' ? 'Today' : 'Hoy';
  }
  if (isSameDay(date, tomorrow)) {
    return locale === 'en' ? 'Tomorrow' : 'Mañana';
  }
  if (date.getFullYear() !== today.getFullYear()) {
    return SHORT_DATE_WITH_YEAR_FORMATTERS[locale].format(date);
  }

  return SHORT_DATE_FORMATTERS[locale].format(date);
}

export function parseFriendlyDateLabel(raw: string, now: Date): Date | null {
  const normalized = raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');
  if (!normalized) {
    return null;
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (normalized === 'hoy' || normalized === 'today') {
    return today;
  }
  if (normalized === 'manana' || normalized === 'tomorrow') {
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  }
  if (normalized === 'ayer' || normalized === 'yesterday') {
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
  if (iso) {
    return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  }
  const cleaned = normalized
    .replace(/[.,]/g, ' ')
    .replace(/\bde\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const dayFirst = /^(\d{1,2})\s+([a-z]{3,4})(?:\s+(\d{4}))?$/.exec(cleaned);
  const monthFirst = /^([a-z]{3,4})\s+(\d{1,2})(?:\s+(\d{4}))?$/.exec(cleaned);
  const monthToken = dayFirst ? dayFirst[2] : monthFirst ? monthFirst[1] : null;
  const dayNum = dayFirst ? Number(dayFirst[1]) : monthFirst ? Number(monthFirst[2]) : null;
  const yearRaw = dayFirst ? dayFirst[3] : monthFirst ? monthFirst[3] : undefined;
  if (!monthToken || dayNum === null) {
    return null;
  }
  const monthIndex = SHORT_MONTH_LOOKUP[monthToken];
  if (monthIndex === undefined || dayNum < 1 || dayNum > 31) {
    return null;
  }
  const yearNum = yearRaw ? Number(yearRaw) : now.getFullYear();
  const parsed = new Date(yearNum, monthIndex, dayNum);
  if (
    parsed.getFullYear() !== yearNum ||
    parsed.getMonth() !== monthIndex ||
    parsed.getDate() !== dayNum
  ) {
    return null;
  }
  return parsed;
}

type CalendarScale = 'days' | 'months' | 'years';
type CalendarMotionKind = 'slide' | 'zoom';

interface CalendarCell {
  readonly key: string;
  readonly date: Date;
  readonly dateIso: string;
  readonly outside: boolean;
}

export interface CalendarPickerSurfaceProps {
  readonly selectedDate: Date | null;
  readonly today?: Date;
  readonly locale: 'es' | 'en';
  readonly onSelectDate: (date: Date) => void;
  readonly clearLabel?: string;
  readonly onClear?: () => void;
  readonly showRadialReveal?: boolean;
}

/**
 * 3-stage zoomable calendar surface (`days` <-> `months` 3x4 <-> `years` 3x4)
 * with directional SharedAxis slide transitions and elastic day selection.
 */
export function CalendarPickerSurface({
  selectedDate,
  today: todayProp,
  locale,
  onSelectDate,
  clearLabel,
  onClear,
  showRadialReveal = true,
}: CalendarPickerSurfaceProps): ReactNode {
  const todayBase = todayProp ?? new Date();
  const todayYear = todayBase.getFullYear();
  const todayMonth = todayBase.getMonth();
  const todayDay = todayBase.getDate();
  const today = useMemo(
    () => new Date(todayYear, todayMonth, todayDay),
    [todayDay, todayMonth, todayYear],
  );

  const initialAnchor = selectedDate ?? today;
  const [scale, setScale] = useState<CalendarScale>('days');
  const [viewYear, setViewYear] = useState<number>(initialAnchor.getFullYear());
  const [viewMonth, setViewMonth] = useState<number>(initialAnchor.getMonth());
  const [yearWindowStart, setYearWindowStart] = useState<number>(
    Math.floor(initialAnchor.getFullYear() / 12) * 12,
  );
  const [direction, setDirection] = useState<number>(1);
  const [motionKind, setMotionKind] = useState<CalendarMotionKind>('slide');
  const [focusedDateIso, setFocusedDateIso] = useState<string>(() => toIsoDateKey(initialAnchor));
  const daysGridRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusIsoRef = useRef<string | null>(null);

  const viewMonthDate = useMemo(() => new Date(viewYear, viewMonth, 1), [viewMonth, viewYear]);

  const monthName = useMemo(() => {
    const raw = MONTH_LONG_FORMATTERS[locale].format(viewMonthDate);
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }, [locale, viewMonthDate]);

  const calendarCells = useMemo<readonly CalendarCell[]>(() => {
    const firstDay = new Date(viewYear, viewMonth, 1);
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const prevMonthLastDate = new Date(viewYear, viewMonth, 0).getDate();
    const leadingCount = (firstDay.getDay() + 6) % 7;

    const cells: CalendarCell[] = [];
    for (let i = leadingCount - 1; i >= 0; i -= 1) {
      const day = prevMonthLastDate - i;
      const date = new Date(viewYear, viewMonth - 1, day);
      cells.push({
        key: `prev-${date.getFullYear()}-${date.getMonth()}-${day}`,
        date,
        dateIso: toIsoDateKey(date),
        outside: true,
      });
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = new Date(viewYear, viewMonth, day);
      cells.push({
        key: `curr-${viewYear}-${viewMonth}-${day}`,
        date,
        dateIso: toIsoDateKey(date),
        outside: false,
      });
    }
    const targetCells = Math.ceil(cells.length / 7) * 7;
    let nextDay = 1;
    while (cells.length < targetCells) {
      const date = new Date(viewYear, viewMonth + 1, nextDay);
      cells.push({
        key: `next-${date.getFullYear()}-${date.getMonth()}-${nextDay}`,
        date,
        dateIso: toIsoDateKey(date),
        outside: true,
      });
      nextDay += 1;
    }
    return cells;
  }, [viewMonth, viewYear]);

  const yearCells = useMemo(
    () => Array.from({ length: 12 }, (_, index) => yearWindowStart + index),
    [yearWindowStart],
  );

  const activeFocusableIso = useMemo(() => {
    if (calendarCells.some((cell) => !cell.outside && cell.dateIso === focusedDateIso)) {
      return focusedDateIso;
    }
    if (calendarCells.some((cell) => cell.dateIso === focusedDateIso)) {
      return focusedDateIso;
    }
    if (selectedDate !== null) {
      const selectedIso = toIsoDateKey(selectedDate);
      if (calendarCells.some((cell) => !cell.outside && cell.dateIso === selectedIso)) {
        return selectedIso;
      }
    }
    const todayIso = toIsoDateKey(today);
    if (calendarCells.some((cell) => !cell.outside && cell.dateIso === todayIso)) {
      return todayIso;
    }
    return calendarCells.find((cell) => !cell.outside)?.dateIso ?? calendarCells[0]?.dateIso ?? '';
  }, [calendarCells, focusedDateIso, selectedDate, today]);

  useEffect(() => {
    if (scale !== 'days' || pendingFocusIsoRef.current === null) {
      return;
    }
    const targetIso = pendingFocusIsoRef.current;
    if (!calendarCells.some((cell) => cell.dateIso === targetIso)) {
      return;
    }
    pendingFocusIsoRef.current = null;
    daysGridRef.current
      ?.querySelector<HTMLButtonElement>(`button[data-date="${targetIso}"]`)
      ?.focus();
  }, [calendarCells, scale]);

  const handleDayKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, cellDate: Date) => {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    let targetDate: Date | null = null;
    switch (event.key) {
      case 'ArrowLeft':
        targetDate = addDays(cellDate, -1);
        break;
      case 'ArrowRight':
        targetDate = addDays(cellDate, 1);
        break;
      case 'ArrowUp':
        targetDate = addDays(cellDate, -7);
        break;
      case 'ArrowDown':
        targetDate = addDays(cellDate, 7);
        break;
      case 'PageUp':
        targetDate = shiftMonthClamped(cellDate, -1);
        break;
      case 'PageDown':
        targetDate = shiftMonthClamped(cellDate, 1);
        break;
      case 'Home': {
        const offsetFromMonday = (cellDate.getDay() + 6) % 7;
        targetDate = addDays(cellDate, -offsetFromMonday);
        break;
      }
      case 'End': {
        const offsetFromMonday = (cellDate.getDay() + 6) % 7;
        targetDate = addDays(cellDate, 6 - offsetFromMonday);
        break;
      }
      default:
        return;
    }

    event.preventDefault();
    const targetIso = toIsoDateKey(targetDate);
    setFocusedDateIso(targetIso);

    if (targetDate.getFullYear() === viewYear && targetDate.getMonth() === viewMonth) {
      const targetButton = daysGridRef.current?.querySelector<HTMLButtonElement>(
        `button[data-date="${targetIso}"]`,
      );
      if (targetButton) {
        targetButton.focus();
      } else {
        pendingFocusIsoRef.current = targetIso;
      }
      return;
    }

    const currentMonthStart = new Date(viewYear, viewMonth, 1).getTime();
    const delta: 1 | -1 = targetDate.getTime() < currentMonthStart ? -1 : 1;
    pendingFocusIsoRef.current = targetIso;
    setMotionKind('slide');
    setDirection(delta);
    setViewYear(targetDate.getFullYear());
    setViewMonth(targetDate.getMonth());
  };

  const labels =
    locale === 'en'
      ? {
          prev:
            scale === 'days'
              ? 'Previous month'
              : scale === 'months'
                ? 'Previous year'
                : 'Previous years',
          next: scale === 'days' ? 'Next month' : scale === 'months' ? 'Next year' : 'Next years',
          selectMonth: 'Choose month',
          selectYear: 'Choose year',
        }
      : {
          prev:
            scale === 'days'
              ? 'Mes anterior'
              : scale === 'months'
                ? 'Año anterior'
                : 'Años anteriores',
          next:
            scale === 'days'
              ? 'Mes siguiente'
              : scale === 'months'
                ? 'Año siguiente'
                : 'Años siguientes',
          selectMonth: 'Elegir mes',
          selectYear: 'Elegir año',
        };

  const handleStep = (delta: 1 | -1) => {
    setMotionKind('slide');
    setDirection(delta);
    if (scale === 'days') {
      const shifted = new Date(viewYear, viewMonth + delta, 1);
      setViewYear(shifted.getFullYear());
      setViewMonth(shifted.getMonth());
      return;
    }
    if (scale === 'months') {
      setViewYear((y) => y + delta);
      return;
    }
    setYearWindowStart((start) => start + delta * 12);
  };

  const openMonthsScale = () => {
    setMotionKind('zoom');
    setDirection(1);
    setScale('months');
  };

  const openYearsScale = () => {
    setMotionKind('zoom');
    setDirection(1);
    setYearWindowStart(Math.floor(viewYear / 12) * 12);
    setScale('years');
  };

  const stageKey =
    scale === 'days'
      ? `days-${viewYear}-${viewMonth}`
      : scale === 'months'
        ? `months-${viewYear}`
        : `years-${yearWindowStart}`;

  const activeVariants = motionKind === 'zoom' ? sharedAxisZoomVariants : sharedAxisSlideVariants;

  return (
    <div className="cedar-date-popover__surface">
      {showRadialReveal ? <RadialReveal delay={0.04} origin="center" /> : null}

      <div className="cedar-date-popover__header">
        <div className="cedar-date-popover__heading-links">
          {scale === 'days' ? (
            <>
              <button
                type="button"
                aria-label={`${labels.selectMonth}: ${monthName}`}
                className="cedar-date-popover__link cedar-pressable"
                onClick={openMonthsScale}
              >
                {monthName}
              </button>
              <button
                type="button"
                aria-label={`${labels.selectYear}: ${viewYear}`}
                className="cedar-date-popover__link cedar-tabular cedar-pressable"
                onClick={openYearsScale}
              >
                {viewYear}
              </button>
            </>
          ) : scale === 'months' ? (
            <button
              type="button"
              aria-label={`${labels.selectYear}: ${viewYear}`}
              className="cedar-date-popover__link cedar-tabular cedar-pressable"
              onClick={openYearsScale}
            >
              {viewYear}
            </button>
          ) : (
            <span className="cedar-date-popover__range cedar-tabular">
              {yearWindowStart} – {yearWindowStart + 11}
            </span>
          )}
        </div>

        <div className="cedar-date-popover__nav-group">
          <button
            type="button"
            aria-label={labels.prev}
            className="cedar-date-popover__nav cedar-pressable"
            onClick={() => handleStep(-1)}
          >
            <ChevronLeft size={16} strokeWidth={1.65} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={labels.next}
            className="cedar-date-popover__nav cedar-pressable"
            onClick={() => handleStep(1)}
          >
            <ChevronRight size={16} strokeWidth={1.65} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="cedar-date-popover__grid-viewport">
        <AnimatePresence mode="popLayout" initial={false} custom={direction}>
          {scale === 'months' ? (
            <motion.div
              key={stageKey}
              className="cedar-date-popover__picker-grid"
              data-testid="calendar-months-grid"
              custom={direction}
              variants={activeVariants}
              initial="enter"
              animate="center"
              exit="exit"
            >
              {SHORT_MONTHS[locale].map((shortLabel, monthIndex) => {
                const isCurrent =
                  today.getFullYear() === viewYear && today.getMonth() === monthIndex;
                const isSelected =
                  selectedDate !== null &&
                  selectedDate.getFullYear() === viewYear &&
                  selectedDate.getMonth() === monthIndex;
                return (
                  <button
                    key={shortLabel}
                    type="button"
                    data-current={isCurrent ? 'true' : undefined}
                    data-selected={isSelected ? 'true' : undefined}
                    aria-pressed={isSelected}
                    className="cedar-date-popover__picker-cell cedar-pressable"
                    onClick={() => {
                      setMotionKind('zoom');
                      setDirection(-1);
                      setViewMonth(monthIndex);
                      setScale('days');
                    }}
                  >
                    {shortLabel}
                  </button>
                );
              })}
            </motion.div>
          ) : scale === 'years' ? (
            <motion.div
              key={stageKey}
              className="cedar-date-popover__picker-grid"
              data-testid="calendar-years-grid"
              custom={direction}
              variants={activeVariants}
              initial="enter"
              animate="center"
              exit="exit"
            >
              {yearCells.map((year) => {
                const isCurrent = today.getFullYear() === year;
                const isSelected = selectedDate !== null && selectedDate.getFullYear() === year;
                return (
                  <button
                    key={year}
                    type="button"
                    data-current={isCurrent ? 'true' : undefined}
                    data-selected={isSelected ? 'true' : undefined}
                    aria-pressed={isSelected}
                    className="cedar-date-popover__picker-cell cedar-tabular cedar-pressable"
                    onClick={() => {
                      setMotionKind('zoom');
                      setDirection(-1);
                      setViewYear(year);
                      setScale('months');
                    }}
                  >
                    {year}
                  </button>
                );
              })}
            </motion.div>
          ) : (
            <motion.div
              key={stageKey}
              className="cedar-date-popover__days-stage"
              data-testid="calendar-days-grid"
              custom={direction}
              variants={activeVariants}
              initial="enter"
              animate="center"
              exit="exit"
            >
              <div className="cedar-date-popover__weekdays" aria-hidden="true">
                {WEEKDAYS[locale].map((day) => (
                  <span key={day.id} className="cedar-date-popover__weekday">
                    {day.label}
                  </span>
                ))}
              </div>

              <div ref={daysGridRef} className="cedar-date-popover__grid">
                {calendarCells.map((cell) => {
                  const isToday = isSameDay(cell.date, today);
                  const isSelected = selectedDate !== null && isSameDay(cell.date, selectedDate);
                  const ariaDateLabel = FULL_DAY_ARIA_FORMATTERS[locale].format(cell.date);

                  return (
                    <button
                      key={cell.key}
                      type="button"
                      tabIndex={cell.dateIso === activeFocusableIso ? 0 : -1}
                      data-date={cell.dateIso}
                      data-today={isToday ? 'true' : undefined}
                      data-selected={isSelected ? 'true' : undefined}
                      data-outside={cell.outside ? 'true' : undefined}
                      aria-current={isToday ? 'date' : undefined}
                      aria-pressed={isSelected}
                      aria-label={ariaDateLabel}
                      className="cedar-date-popover__day cedar-tabular cedar-pressable"
                      onFocus={() => setFocusedDateIso(cell.dateIso)}
                      onKeyDown={(event) => handleDayKeyDown(event, cell.date)}
                      onClick={() => onSelectDate(cell.date)}
                    >
                      {cell.date.getDate()}
                    </button>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {clearLabel && onClear ? (
        <button
          type="button"
          className="cedar-date-popover__clear-pill cedar-pressable"
          onClick={onClear}
        >
          <CalendarOff size={14} strokeWidth={1.6} aria-hidden="true" />
          <span>{clearLabel}</span>
        </button>
      ) : null}
    </div>
  );
}

export interface DatePickerPopoverProps {
  readonly value: string;
  readonly onChange: (nextLabel: string) => void;
  readonly locale: 'es' | 'en';
  readonly placeholder?: string;
  readonly className?: string;
  readonly align?: 'start' | 'center' | 'end';
  readonly leadingIcon?: ReactNode;
}

export function DatePickerPopover({
  value,
  onChange,
  locale,
  placeholder,
  className,
  align = 'end',
  leadingIcon,
}: DatePickerPopoverProps): ReactNode {
  const [open, setOpen] = useState(false);
  const now = new Date();
  const todayYear = now.getFullYear();
  const todayMonth = now.getMonth();
  const todayDay = now.getDate();
  const today = useMemo(
    () => new Date(todayYear, todayMonth, todayDay),
    [todayDay, todayMonth, todayYear],
  );
  const selectedDate = useMemo(() => parseFriendlyDateLabel(value, today), [today, value]);

  const labels =
    locale === 'en'
      ? {
          triggerFallback: placeholder ?? 'Date',
          clear: 'Clear date',
          dialogLabel: 'Select date',
        }
      : {
          triggerFallback: placeholder ?? 'Fecha',
          clear: 'Quitar fecha',
          dialogLabel: 'Seleccionar fecha',
        };

  const handleSelectDate = (date: Date) => {
    const formatted = formatFriendlyDate(date, locale, today);
    if (value === formatted) {
      onChange('');
    } else {
      onChange(formatted);
    }
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-selected={value ? 'true' : undefined}
          aria-label={value ? `${labels.triggerFallback}: ${value}` : labels.triggerFallback}
          className={cn('cedar-picker-trigger cedar-pressable', className)}
        >
          {leadingIcon !== undefined ? (
            leadingIcon
          ) : (
            <Calendar size={14} strokeWidth={1.5} aria-hidden="true" />
          )}
          <span>{value || labels.triggerFallback}</span>
        </button>
      </PopoverTrigger>

      <PopoverContent
        align={align}
        sideOffset={8}
        collisionPadding={16}
        sticky="always"
        width="auto"
        compact
        aria-label={labels.dialogLabel}
        className="cedar-date-popover"
      >
        <CalendarPickerSurface
          key={open ? `${selectedDate ? toIsoDateKey(selectedDate) : 'none'}-open` : 'closed'}
          selectedDate={selectedDate}
          today={today}
          locale={locale}
          onSelectDate={handleSelectDate}
          clearLabel={value ? labels.clear : undefined}
          onClear={
            value
              ? () => {
                  onChange('');
                  setOpen(false);
                }
              : undefined
          }
        />
      </PopoverContent>
    </Popover>
  );
}

export interface TimePickerPopoverProps {
  readonly id?: string;
  readonly value: string;
  readonly onChange: (nextTime: string) => void;
  readonly locale: 'es' | 'en';
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  readonly ariaLabelledBy?: string;
  readonly className?: string;
  readonly align?: 'start' | 'center' | 'end';
  readonly leadingIcon?: ReactNode;
}

const SVG_SIZE = 240;
const SVG_CENTER = SVG_SIZE / 2;
const OUTER_RING_RADIUS = 92;
const INNER_RING_RADIUS = 58;
const DRAG_THRESHOLD_PX = 6;

const CLOCK_HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;
const CLOCK_MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55] as const;

type DialMode = 'hour' | 'minute';

function polarPoint(angleDeg: number, radius: number): { readonly x: number; readonly y: number } {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: SVG_CENTER + radius * Math.cos(rad),
    y: SVG_CENTER + radius * Math.sin(rad),
  };
}

const DIAL_TICKS = Array.from({ length: 60 }, (_, index) => {
  const isHour = index % 5 === 0;
  const inner = isHour ? 104 : 107;
  const outer = 110;
  const rad = ((index * 6 - 90) * Math.PI) / 180;
  return {
    key: index,
    isHour,
    x1: SVG_CENTER + inner * Math.cos(rad),
    y1: SVG_CENTER + inner * Math.sin(rad),
    x2: SVG_CENTER + outer * Math.cos(rad),
    y2: SVG_CENTER + outer * Math.sin(rad),
  };
});

const OUTER_HOUR_NODES = CLOCK_HOURS.map((hourNum, index) => {
  const pos = polarPoint(index * 30, OUTER_RING_RADIUS);
  return { value: hourNum, index, label: String(hourNum), x: pos.x, y: pos.y };
});

const INNER_MINUTE_NODES = CLOCK_MINUTES.map((minuteNum, index) => {
  const pos = polarPoint(index * 30, INNER_RING_RADIUS);
  return {
    value: minuteNum,
    index,
    label: String(minuteNum).padStart(2, '0'),
    x: pos.x,
    y: pos.y,
  };
});

function parseTimeParts(value: string): { hour24: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    const now = new Date();
    return { hour24: now.getHours(), minute: now.getMinutes() };
  }
  const hour24 = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  return { hour24, minute };
}

function formatTime24(hour24: number, minute: number): string {
  return `${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function TimePickerPopover({
  id,
  value,
  onChange,
  locale,
  placeholder,
  ariaLabel,
  ariaLabelledBy,
  className,
  align = 'end',
  leadingIcon,
}: TimePickerPopoverProps): ReactNode {
  const [open, setOpen] = useState(false);
  const parsed = useMemo(() => parseTimeParts(value), [value]);
  const [hour24, setHour24] = useState(parsed.hour24);
  const [minute, setMinute] = useState(parsed.minute);
  const [dialMode, setDialMode] = useState<DialMode>('hour');
  const [isScrubbing, setIsScrubbing] = useState(false);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const hasDraggedRef = useRef(false);
  const autoAdvanceTimerRef = useRef<number | null>(null);
  const digitBufferRef = useRef<{ field: DialMode | null; digits: string }>({
    field: null,
    digits: '',
  });
  const digitTimerRef = useRef<number | null>(null);
  const pillScope = useId();
  const triggerValueId = `${pillScope}-trigger-value`;
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion = Boolean(reduceMotionConfig) || isReduceMotionPreferred();

  const clearAutoAdvance = () => {
    if (autoAdvanceTimerRef.current !== null) {
      window.clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
  };

  const clearDigitBuffer = () => {
    digitBufferRef.current = { field: null, digits: '' };
    if (digitTimerRef.current !== null) {
      window.clearTimeout(digitTimerRef.current);
      digitTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current !== null) {
        window.clearTimeout(autoAdvanceTimerRef.current);
      }
      if (digitTimerRef.current !== null) {
        window.clearTimeout(digitTimerRef.current);
      }
    };
  }, []);

  const handleOpenChange = (nextOpen: boolean) => {
    clearAutoAdvance();
    clearDigitBuffer();
    if (nextOpen) {
      const next = parseTimeParts(value);
      setHour24(next.hour24);
      setMinute(next.minute);
      setDialMode('hour');
      setIsScrubbing(false);
    }
    setOpen(nextOpen);
  };

  const isPm = hour24 >= 12;
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;

  const commit = (nextH: number, nextM: number) => {
    setHour24(nextH);
    setMinute(nextM);
    onChange(formatTime24(nextH, nextM));
  };

  const selectClockHour = (clockNumber: number) => {
    const base = clockNumber % 12;
    const nextHour24 = isPm ? base + 12 : base;
    commit(nextHour24, minute);
  };

  const toggleMeridiem = (targetPm: boolean) => {
    if (targetPm === isPm) {
      return;
    }
    const nextHour24 = targetPm ? (hour24 % 12) + 12 : hour24 % 12;
    commit(nextHour24, minute);
  };

  // Unwrap cumulative hand rotation so the dial always rotates via the shortest arc
  const targetAngle = dialMode === 'hour' ? (hour12 % 12) * 30 : minute * 6;
  const handAngleRef = useRef(targetAngle);
  const dialRectRef = useRef<DOMRect | null>(null);
  const previousAngle = handAngleRef.current;
  const delta = ((((targetAngle - previousAngle) % 360) + 540) % 360) - 180;
  const handAngleDeg = previousAngle + delta;

  useEffect(() => {
    handAngleRef.current = handAngleDeg;
  }, [handAngleDeg]);

  const activeRadius = dialMode === 'hour' ? OUTER_RING_RADIUS : INNER_RING_RADIUS;
  const tipRadius = dialMode === 'hour' ? 18 : 15;
  const showFloatingMinute = dialMode === 'minute' && minute % 5 !== 0;

  const pointerMetrics = (
    event: ReactPointerEvent<SVGSVGElement>,
    cachedBox?: DOMRect | null,
  ): { readonly angleDeg: number; readonly distRatio: number } => {
    const box = cachedBox ?? event.currentTarget.getBoundingClientRect();
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    const dx = event.clientX - cx;
    const dy = event.clientY - cy;
    let angle = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    if (angle < 0) {
      angle += 360;
    }
    const radiusPx = Math.max(1, box.width / 2);
    const distRatio = Math.hypot(dx, dy) / radiusPx;
    return { angleDeg: angle, distRatio };
  };

  const applyAngle = (angleDeg: number, mode: DialMode, fineMinute: boolean) => {
    if (mode === 'hour') {
      const nextHour = CLOCK_HOURS[Math.round(angleDeg / 30) % 12] ?? 12;
      if (nextHour !== hour12) {
        selectClockHour(nextHour);
      }
      return;
    }
    const nextMinute = fineMinute
      ? Math.round(angleDeg / 6) % 60
      : (Math.round(angleDeg / 30) * 5) % 60;
    if (nextMinute !== minute) {
      commit(hour24, nextMinute);
    }
  };

  const handleDialPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) {
      return;
    }
    clearAutoAdvance();
    const box = event.currentTarget.getBoundingClientRect();
    dialRectRef.current = box;
    const { angleDeg, distRatio } = pointerMetrics(event, box);
    // Allow direct tap on the inner ring while in hour mode (and vice versa)
    const nextMode: DialMode = distRatio < 0.62 ? 'minute' : distRatio > 0.72 ? 'hour' : dialMode;
    if (nextMode !== dialMode) {
      setDialMode(nextMode);
    }
    setIsScrubbing(true);
    hasDraggedRef.current = false;
    dragOriginRef.current = { x: event.clientX, y: event.clientY };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events in JSDOM/tests may not carry active pointer IDs.
    }
    applyAngle(angleDeg, nextMode, false);
  };

  const handleDialPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!isScrubbing) {
      return;
    }
    if (!hasDraggedRef.current) {
      const dx = event.clientX - dragOriginRef.current.x;
      const dy = event.clientY - dragOriginRef.current.y;
      if (dx * dx + dy * dy > DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) {
        hasDraggedRef.current = true;
      }
    }
    const { angleDeg } = pointerMetrics(event, dialRectRef.current);
    applyAngle(angleDeg, dialMode, hasDraggedRef.current);
  };

  const handleDialPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!isScrubbing) {
      return;
    }
    dialRectRef.current = null;
    setIsScrubbing(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic release mismatch.
    }
    clearAutoAdvance();
    if (dialMode === 'hour') {
      autoAdvanceTimerRef.current = window.setTimeout(() => {
        setDialMode('minute');
      }, 420);
    }
  };

  const isMinuteOccluded = (nodeMinute: number): boolean => {
    if (dialMode !== 'minute' || nodeMinute === minute) {
      return false;
    }
    const nodeAngle = (nodeMinute / 5) * 30;
    const currentAngle = minute * 6;
    const diff = ((((nodeAngle - currentAngle) % 360) + 540) % 360) - 180;
    return Math.abs(diff) < 13;
  };

  const handleSpinbuttonKeyDown = (
    field: DialMode,
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ) => {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    if (event.key.length === 1 && event.key >= '0' && event.key <= '9') {
      event.preventDefault();
      clearAutoAdvance();
      setDialMode(field);

      const max = field === 'hour' ? 23 : 59;
      const prevDigits =
        digitBufferRef.current.field === field ? digitBufferRef.current.digits : '';
      const combined = `${prevDigits}${event.key}`;
      const combinedNum = Number(combined);
      const singleNum = Number(event.key);

      if (prevDigits.length === 1 && combinedNum <= max) {
        if (field === 'hour') {
          commit(combinedNum, minute);
        } else {
          commit(hour24, combinedNum);
        }
        clearDigitBuffer();
      } else {
        if (field === 'hour') {
          commit(singleNum, minute);
        } else {
          commit(hour24, singleNum);
        }
        if (digitTimerRef.current !== null) {
          window.clearTimeout(digitTimerRef.current);
        }
        digitBufferRef.current = { field, digits: event.key };
        digitTimerRef.current = window.setTimeout(() => {
          digitBufferRef.current = { field: null, digits: '' };
          digitTimerRef.current = null;
        }, 900);
      }
      return;
    }

    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowRight': {
        event.preventDefault();
        clearAutoAdvance();
        clearDigitBuffer();
        setDialMode(field);
        if (field === 'hour') {
          commit((hour24 + 1) % 24, minute);
        } else {
          const step = event.shiftKey ? 5 : 1;
          commit(hour24, (minute + step) % 60);
        }
        break;
      }
      case 'ArrowDown':
      case 'ArrowLeft': {
        event.preventDefault();
        clearAutoAdvance();
        clearDigitBuffer();
        setDialMode(field);
        if (field === 'hour') {
          commit((hour24 - 1 + 24) % 24, minute);
        } else {
          const step = event.shiftKey ? 5 : 1;
          commit(hour24, (minute - step + 60) % 60);
        }
        break;
      }
      case 'PageUp': {
        event.preventDefault();
        clearAutoAdvance();
        clearDigitBuffer();
        setDialMode(field);
        if (field === 'hour') {
          commit((hour24 + 3) % 24, minute);
        } else {
          commit(hour24, (minute + 15) % 60);
        }
        break;
      }
      case 'PageDown': {
        event.preventDefault();
        clearAutoAdvance();
        clearDigitBuffer();
        setDialMode(field);
        if (field === 'hour') {
          commit((hour24 - 3 + 24) % 24, minute);
        } else {
          commit(hour24, (minute - 15 + 60) % 60);
        }
        break;
      }
      case 'Home': {
        event.preventDefault();
        clearAutoAdvance();
        clearDigitBuffer();
        setDialMode(field);
        if (field === 'hour') {
          commit(0, minute);
        } else {
          commit(hour24, 0);
        }
        break;
      }
      case 'End': {
        event.preventDefault();
        clearAutoAdvance();
        clearDigitBuffer();
        setDialMode(field);
        if (field === 'hour') {
          commit(23, minute);
        } else {
          commit(hour24, 59);
        }
        break;
      }
      case 'Enter': {
        event.preventDefault();
        clearAutoAdvance();
        clearDigitBuffer();
        onChange(formatTime24(hour24, minute));
        setOpen(false);
        break;
      }
      default:
        break;
    }
  };

  const labels =
    locale === 'en'
      ? {
          triggerFallback: placeholder ?? 'Time',
          clear: 'Clear time',
          done: 'Done',
          dialogLabel: 'Select time',
          hourSpinLabel: 'Hour',
          minuteSpinLabel: 'Minute',
          formatHourValue: (h: number) => (h === 1 ? '1 hour' : `${h} hours`),
          formatMinuteValue: (m: number) => (m === 1 ? '1 minute' : `${m} minutes`),
          meridiem: 'AM or PM',
          dialAria: 'Analog clock dial',
        }
      : {
          triggerFallback: placeholder ?? 'Hora',
          clear: 'Quitar hora',
          done: 'Listo',
          dialogLabel: 'Seleccionar hora',
          hourSpinLabel: 'Hora',
          minuteSpinLabel: 'Minuto',
          formatHourValue: (h: number) => (h === 1 ? '1 hora' : `${h} horas`),
          formatMinuteValue: (m: number) => (m === 1 ? '1 minuto' : `${m} minutos`),
          meridiem: 'AM o PM',
          dialAria: 'Selector de reloj analógico',
        };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          data-selected={value ? 'true' : undefined}
          aria-labelledby={ariaLabelledBy ? `${ariaLabelledBy} ${triggerValueId}` : undefined}
          aria-label={
            ariaLabelledBy
              ? undefined
              : (ariaLabel ??
                (value ? `${labels.triggerFallback}: ${value}` : labels.triggerFallback))
          }
          className={cn('cedar-picker-trigger cedar-pressable', className)}
        >
          {leadingIcon !== undefined ? (
            leadingIcon
          ) : (
            <Clock size={14} strokeWidth={1.5} aria-hidden="true" />
          )}
          <span id={triggerValueId} className="cedar-tabular">
            {value || labels.triggerFallback}
          </span>
        </button>
      </PopoverTrigger>

      <PopoverContent
        align={align}
        sideOffset={8}
        collisionPadding={16}
        sticky="always"
        width="auto"
        compact
        aria-label={labels.dialogLabel}
        className="cedar-time-popover"
      >
        <div className="cedar-time-popover__surface">
          <RadialReveal delay={0.04} origin="center" />

          {/* Giant 40px tabular-nums hour : minute tactile spinbuttons with gliding SelectionPill */}
          <LayoutGroup id={`${pillScope}-readout`}>
            <div className="cedar-time-popover__readout cedar-tabular">
              <button
                type="button"
                role="spinbutton"
                aria-label={labels.hourSpinLabel}
                aria-valuemin={0}
                aria-valuemax={23}
                aria-valuenow={hour24}
                aria-valuetext={labels.formatHourValue(hour24)}
                data-active={dialMode === 'hour' ? 'true' : undefined}
                className="cedar-time-popover__chip-btn cedar-pressable"
                onFocus={() => {
                  clearAutoAdvance();
                  setDialMode('hour');
                }}
                onBlur={clearDigitBuffer}
                onClick={() => {
                  clearAutoAdvance();
                  clearDigitBuffer();
                  setDialMode('hour');
                }}
                onKeyDown={(event) => handleSpinbuttonKeyDown('hour', event)}
              >
                {dialMode === 'hour' ? <SelectionPill layoutId="readout-pill" radius={17} /> : null}
                <RollingDigits value={String(hour12).padStart(2, '0')} />
              </button>
              <span className="cedar-time-popover__colon" aria-hidden="true">
                :
              </span>
              <button
                type="button"
                role="spinbutton"
                aria-label={labels.minuteSpinLabel}
                aria-valuemin={0}
                aria-valuemax={59}
                aria-valuenow={minute}
                aria-valuetext={labels.formatMinuteValue(minute)}
                data-active={dialMode === 'minute' ? 'true' : undefined}
                className="cedar-time-popover__chip-btn cedar-pressable"
                onFocus={() => {
                  clearAutoAdvance();
                  setDialMode('minute');
                }}
                onBlur={clearDigitBuffer}
                onClick={() => {
                  clearAutoAdvance();
                  clearDigitBuffer();
                  setDialMode('minute');
                }}
                onKeyDown={(event) => handleSpinbuttonKeyDown('minute', event)}
              >
                {dialMode === 'minute' ? (
                  <SelectionPill layoutId="readout-pill" radius={17} />
                ) : null}
                <RollingDigits value={String(minute).padStart(2, '0')} />
              </button>
            </div>
          </LayoutGroup>

          {/* Dual-ring interactive 240x240 SVG Clock Dial */}
          <div className="cedar-time-popover__dial-wrap">
            <svg
              ref={svgRef}
              role="img"
              aria-label={labels.dialAria}
              data-testid="time-clock-dial"
              data-mode={dialMode}
              data-dragging={isScrubbing ? 'true' : undefined}
              className="cedar-time-dial"
              viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
              onPointerDown={handleDialPointerDown}
              onPointerMove={handleDialPointerMove}
              onPointerUp={handleDialPointerUp}
              onPointerCancel={handleDialPointerUp}
            >
              <circle className="cedar-time-dial__face" cx={SVG_CENTER} cy={SVG_CENTER} r={112} />

              <g className="cedar-time-dial__ticks">
                {DIAL_TICKS.map((tick) => (
                  <line
                    key={tick.key}
                    x1={tick.x1}
                    y1={tick.y1}
                    x2={tick.x2}
                    y2={tick.y2}
                    data-hour={tick.isHour ? 'true' : undefined}
                    className="cedar-time-dial__tick"
                  />
                ))}
              </g>

              <g
                className="cedar-time-dial__hand-group"
                data-dragging={isScrubbing || isReducedMotion ? 'true' : undefined}
                style={{ transform: `rotate(${handAngleDeg}deg)` }}
              >
                <line
                  className="cedar-time-dial__hand-line"
                  x1={SVG_CENTER}
                  y1={SVG_CENTER}
                  x2={SVG_CENTER}
                  y2={SVG_CENTER - activeRadius}
                />
                <circle
                  className="cedar-time-dial__hand-tip"
                  cx={SVG_CENTER}
                  cy={SVG_CENTER - activeRadius}
                  r={tipRadius}
                />
                {showFloatingMinute ? (
                  <text
                    className="cedar-time-dial__floating-minute"
                    x={SVG_CENTER}
                    y={SVG_CENTER - activeRadius}
                    transform={`rotate(${-handAngleDeg}, ${SVG_CENTER}, ${SVG_CENTER - activeRadius})`}
                  >
                    {String(minute).padStart(2, '0')}
                  </text>
                ) : null}
              </g>

              <circle
                className="cedar-time-dial__center-dot"
                cx={SVG_CENTER}
                cy={SVG_CENTER}
                r={4}
              />

              {/* Outer ring: 1..12 hours */}
              <g
                className="cedar-time-dial__ring cedar-time-dial__ring--outer"
                data-active={dialMode === 'hour' ? 'true' : undefined}
              >
                {OUTER_HOUR_NODES.map((node) => {
                  const selected = dialMode === 'hour' && hour12 === node.value;
                  return (
                    <g key={`h-${node.value}`} className="cedar-time-dial__cell">
                      <circle cx={node.x} cy={node.y} r={17} className="cedar-time-dial__hit" />
                      <text
                        x={node.x}
                        y={node.y}
                        data-selected={selected ? 'true' : undefined}
                        className="cedar-time-dial__num cedar-time-dial__num--hour"
                      >
                        {node.label}
                      </text>
                    </g>
                  );
                })}
              </g>

              {/* Inner ring: 00..55 minutes */}
              <g
                className="cedar-time-dial__ring cedar-time-dial__ring--inner"
                data-active={dialMode === 'minute' ? 'true' : undefined}
              >
                {INNER_MINUTE_NODES.map((node) => {
                  const selected = dialMode === 'minute' && minute === node.value;
                  const occluded = isMinuteOccluded(node.value);
                  return (
                    <g key={`m-${node.value}`} className="cedar-time-dial__cell">
                      <circle cx={node.x} cy={node.y} r={14} className="cedar-time-dial__hit" />
                      <text
                        x={node.x}
                        y={node.y}
                        data-selected={selected ? 'true' : undefined}
                        data-occluded={occluded ? 'true' : undefined}
                        className="cedar-time-dial__num cedar-time-dial__num--minute"
                      >
                        {node.label}
                      </text>
                    </g>
                  );
                })}
              </g>
            </svg>
          </div>

          {/* Crisp AM / PM rounded pills */}
          <LayoutGroup id={`${pillScope}-meridiem`}>
            <fieldset className="cedar-time-popover__meridiem" aria-label={labels.meridiem}>
              {(
                [
                  [false, 'AM'],
                  [true, 'PM'],
                ] as const
              ).map(([pm, label]) => {
                const selected = isPm === pm;
                return (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={selected}
                    data-selected={selected ? 'true' : undefined}
                    className="cedar-time-popover__period-btn cedar-pressable"
                    onClick={() => toggleMeridiem(pm)}
                  >
                    {selected ? <SelectionPill layoutId="meridiem-pill" radius={16} /> : null}
                    <span>{label}</span>
                  </button>
                );
              })}
            </fieldset>
          </LayoutGroup>

          <div className="cedar-time-popover__footer">
            {value ? (
              <button
                type="button"
                className="cedar-time-popover__clear-btn cedar-pressable"
                onClick={() => {
                  onChange('');
                  setOpen(false);
                }}
              >
                <X size={13} strokeWidth={1.65} aria-hidden="true" />
                <span>{labels.clear}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="cedar-time-popover__done-btn cedar-pressable"
              onClick={() => {
                if (!value) {
                  onChange(formatTime24(hour24, minute));
                }
                setOpen(false);
              }}
            >
              {labels.done}
            </button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
