import { Popover, PopoverContent, PopoverTrigger, cn } from '@cedar/ui';
import { Calendar, ChevronLeft, ChevronRight, Clock, X } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';

export interface DatePickerPopoverProps {
  readonly value: string;
  readonly onChange: (nextLabel: string) => void;
  readonly locale: 'es' | 'en';
  readonly placeholder?: string;
  readonly className?: string;
  readonly align?: 'start' | 'center' | 'end';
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

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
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

  return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
    day: 'numeric',
    month: 'short',
  }).format(date);
}

interface CalendarCell {
  readonly key: string;
  readonly date: Date;
  readonly outside: boolean;
}

export function DatePickerPopover({
  value,
  onChange,
  locale,
  placeholder,
  className,
  align = 'end',
}: DatePickerPopoverProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState<Date>(() => startOfMonth(new Date()));

  const today = useMemo(() => new Date(), []);

  const monthHeading = useMemo(() => {
    const raw = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'es-MX', {
      month: 'long',
      year: 'numeric',
    }).format(viewMonth);
    const cleaned = raw.replace(/\s+de\s+/i, ' ');
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }, [locale, viewMonth]);

  const calendarCells = useMemo<readonly CalendarCell[]>(() => {
    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth();
    const firstDay = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthLastDate = new Date(year, month, 0).getDate();
    // Monday-first offset (0 = Mon ... 6 = Sun)
    const leadingCount = (firstDay.getDay() + 6) % 7;

    const cells: CalendarCell[] = [];
    for (let i = leadingCount - 1; i >= 0; i -= 1) {
      const day = prevMonthLastDate - i;
      const date = new Date(year, month - 1, day);
      cells.push({
        key: `prev-${date.getFullYear()}-${date.getMonth()}-${day}`,
        date,
        outside: true,
      });
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = new Date(year, month, day);
      cells.push({ key: `curr-${year}-${month}-${day}`, date, outside: false });
    }
    const totalRows = Math.ceil(cells.length / 7);
    const targetCells = totalRows * 7;
    let nextDay = 1;
    while (cells.length < targetCells) {
      const date = new Date(year, month + 1, nextDay);
      cells.push({
        key: `next-${date.getFullYear()}-${date.getMonth()}-${nextDay}`,
        date,
        outside: true,
      });
      nextDay += 1;
    }
    return cells;
  }, [viewMonth]);

  const labels =
    locale === 'en'
      ? {
          triggerFallback: placeholder ?? 'Date',
          prevMonth: 'Previous month',
          nextMonth: 'Next month',
          clear: 'Clear date',
          dialogLabel: 'Select date',
        }
      : {
          triggerFallback: placeholder ?? 'Fecha',
          prevMonth: 'Mes anterior',
          nextMonth: 'Mes siguiente',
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
          <Calendar size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>{value || labels.triggerFallback}</span>
        </button>
      </PopoverTrigger>

      <PopoverContent
        align={align}
        sideOffset={8}
        width="auto"
        compact
        aria-label={labels.dialogLabel}
        className="cedar-date-popover"
      >
        <div className="cedar-date-popover__header">
          <span className="cedar-date-popover__month">{monthHeading}</span>

          <div className="cedar-date-popover__nav-group">
            {value ? (
              <button
                type="button"
                aria-label={labels.clear}
                className="cedar-date-popover__nav cedar-pressable"
                onClick={() => {
                  onChange('');
                  setOpen(false);
                }}
              >
                <X size={13} strokeWidth={1.6} aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={labels.prevMonth}
              className="cedar-date-popover__nav cedar-pressable"
              onClick={() =>
                setViewMonth((prev) => new Date(prev.getFullYear(), prev.getMonth() - 1, 1))
              }
            >
              <ChevronLeft size={15} strokeWidth={1.6} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={labels.nextMonth}
              className="cedar-date-popover__nav cedar-pressable"
              onClick={() =>
                setViewMonth((prev) => new Date(prev.getFullYear(), prev.getMonth() + 1, 1))
              }
            >
              <ChevronRight size={15} strokeWidth={1.6} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="cedar-date-popover__weekdays" aria-hidden="true">
          {WEEKDAYS[locale].map((day) => (
            <span key={day.id} className="cedar-date-popover__weekday">
              {day.label}
            </span>
          ))}
        </div>

        <div className="cedar-date-popover__grid">
          {calendarCells.map((cell) => {
            const formatted = formatFriendlyDate(cell.date, locale, today);
            const isToday = isSameDay(cell.date, today);
            const isSelected = value === formatted;
            const dateVal = cell.date;

            return (
              <button
                key={cell.key}
                type="button"
                data-today={isToday ? 'true' : undefined}
                data-selected={isSelected ? 'true' : undefined}
                data-outside={cell.outside ? 'true' : undefined}
                aria-pressed={isSelected}
                aria-label={formatted}
                className="cedar-date-popover__day cedar-tabular cedar-pressable"
                onClick={() => handleSelectDate(dateVal)}
              >
                {dateVal.getDate()}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export interface TimePickerPopoverProps {
  readonly value: string;
  readonly onChange: (nextTime: string) => void;
  readonly locale: 'es' | 'en';
  readonly placeholder?: string;
  readonly className?: string;
  readonly align?: 'start' | 'center' | 'end';
}

const CLOCK_HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;
const MINUTE_PRESETS = [0, 15, 30, 45] as const;

function parseTimeParts(value: string): { hour24: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    return { hour24: 10, minute: 0 };
  }
  const hour24 = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  return { hour24, minute };
}

function formatTime24(hour24: number, minute: number): string {
  return `${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function TimePickerPopover({
  value,
  onChange,
  locale,
  placeholder,
  className,
  align = 'end',
}: TimePickerPopoverProps): ReactNode {
  const [open, setOpen] = useState(false);
  const parsed = useMemo(() => parseTimeParts(value), [value]);
  const [hour24, setHour24] = useState(parsed.hour24);
  const [minute, setMinute] = useState(parsed.minute);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      const next = parseTimeParts(value);
      setHour24(next.hour24);
      setMinute(next.minute);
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

  const handAngleDeg = (hour12 % 12) * 30;

  const labels =
    locale === 'en'
      ? {
          triggerFallback: placeholder ?? 'Time',
          clear: 'Clear time',
          done: 'Done',
          dialogLabel: 'Select time',
        }
      : {
          triggerFallback: placeholder ?? 'Hora',
          clear: 'Quitar hora',
          done: 'Listo',
          dialogLabel: 'Seleccionar hora',
        };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-selected={value ? 'true' : undefined}
          aria-label={value ? `${labels.triggerFallback}: ${value}` : labels.triggerFallback}
          className={cn('cedar-picker-trigger cedar-pressable', className)}
        >
          <Clock size={14} strokeWidth={1.5} aria-hidden="true" />
          <span className="cedar-tabular">{value || labels.triggerFallback}</span>
        </button>
      </PopoverTrigger>

      <PopoverContent
        align={align}
        sideOffset={8}
        width="auto"
        compact
        aria-label={labels.dialogLabel}
        className="cedar-time-popover"
      >
        <div className="cedar-time-popover__readout cedar-tabular">
          <span className="cedar-time-popover__digit">{String(hour24).padStart(2, '0')}</span>
          <span className="cedar-time-popover__colon" aria-hidden="true">
            :
          </span>
          <span className="cedar-time-popover__digit">{String(minute).padStart(2, '0')}</span>
        </div>

        {/* Interactive circular 12-hour analog dial */}
        <div className="cedar-time-popover__dial">
          <div
            className="cedar-time-popover__hand"
            style={{ transform: `rotate(${handAngleDeg}deg)` }}
            aria-hidden="true"
          />
          <span className="cedar-time-popover__center-dot" aria-hidden="true" />
          {CLOCK_HOURS.map((num, idx) => {
            const angleRad = ((idx * 30 - 90) * Math.PI) / 180;
            const radius = 64;
            const left = 84 + radius * Math.cos(angleRad);
            const top = 84 + radius * Math.sin(angleRad);
            const isSelected = hour12 === num;
            return (
              <button
                key={num}
                type="button"
                aria-pressed={isSelected}
                data-selected={isSelected ? 'true' : undefined}
                className="cedar-time-popover__hour-btn cedar-tabular"
                style={{ left: `${left}px`, top: `${top}px` }}
                onClick={() => selectClockHour(num)}
              >
                {num}
              </button>
            );
          })}
        </div>

        {/* Minute presets + AM/PM toggle */}
        <div className="cedar-time-popover__controls">
          <div className="cedar-time-popover__minutes">
            {MINUTE_PRESETS.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={minute === m}
                data-selected={minute === m ? 'true' : undefined}
                className="cedar-time-popover__chip cedar-tabular cedar-pressable"
                onClick={() => commit(hour24, m)}
              >
                :{String(m).padStart(2, '0')}
              </button>
            ))}
          </div>

          <div className="cedar-time-popover__meridiem">
            <button
              type="button"
              aria-pressed={!isPm}
              data-selected={!isPm ? 'true' : undefined}
              className="cedar-time-popover__chip cedar-pressable"
              onClick={() => toggleMeridiem(false)}
            >
              AM
            </button>
            <button
              type="button"
              aria-pressed={isPm}
              data-selected={isPm ? 'true' : undefined}
              className="cedar-time-popover__chip cedar-pressable"
              onClick={() => toggleMeridiem(true)}
            >
              PM
            </button>
          </div>
        </div>

        <div className="cedar-date-popover__footer">
          {value ? (
            <button
              type="button"
              className="cedar-date-popover__clear cedar-pressable"
              onClick={() => {
                onChange('');
                setOpen(false);
              }}
            >
              <X size={12} strokeWidth={1.6} aria-hidden="true" />
              <span>{labels.clear}</span>
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            className="cedar-date-popover__chip cedar-pressable"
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
      </PopoverContent>
    </Popover>
  );
}
