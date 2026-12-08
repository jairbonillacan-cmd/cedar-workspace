import { Popover, PopoverContent, PopoverTrigger, cn } from '@cedar/ui';
import './DateTimePickers.css';
import { Calendar, CalendarOff, ChevronLeft, ChevronRight } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import * as m from 'motion/react-m';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RadialReveal } from '../../components/morph';
import { sharedAxisSlideVariants, sharedAxisZoomVariants } from '../../components/morph-motion';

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
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${month}-${d}`;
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
            <m.div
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
            </m.div>
          ) : scale === 'years' ? (
            <m.div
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
            </m.div>
          ) : (
            <m.div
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
            </m.div>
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
