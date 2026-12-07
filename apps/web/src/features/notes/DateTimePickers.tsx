import { Popover, PopoverContent, PopoverTrigger, cn } from '@cedar/ui';
import { Calendar, ChevronLeft, ChevronRight, Clock, X } from 'lucide-react';
import { AnimatePresence, LayoutGroup, type Transition, type Variants, motion } from 'motion/react';
import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { SelectionPill } from '../../components/morph';

/** Slight overshoot so the hand "lands" on the hour like a physical dial. */
const HAND_SPRING: Transition = { type: 'spring', stiffness: 320, damping: 22, mass: 0.8 };

/** Month grid slides in the direction of travel (custom = +1 next, -1 previous). */
const MONTH_VARIANTS: Variants = {
  enter: (direction: number) => ({ opacity: 0, x: direction * 28, filter: 'blur(4px)' }),
  center: {
    opacity: 1,
    x: 0,
    filter: 'blur(0px)',
    transition: { type: 'spring', stiffness: 420, damping: 36, opacity: { duration: 0.16 } },
  },
  exit: (direction: number) => ({
    opacity: 0,
    x: direction * -28,
    filter: 'blur(4px)',
    transition: { duration: 0.14, ease: [0.4, 0, 1, 1] },
  }),
};

/** Digits roll vertically when they change (odometer feel). */
function RollingDigits({ value }: { readonly value: string }): ReactNode {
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
  const [monthDirection, setMonthDirection] = useState(1);

  const shiftMonth = (delta: 1 | -1) => {
    setMonthDirection(delta);
    setViewMonth((prev) => new Date(prev.getFullYear(), prev.getMonth() + delta, 1));
  };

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
          <span className="cedar-date-popover__month">
            <AnimatePresence mode="popLayout" initial={false} custom={monthDirection}>
              <motion.span
                key={monthHeading}
                className="cedar-date-popover__month-label"
                custom={monthDirection}
                variants={MONTH_VARIANTS}
                initial="enter"
                animate="center"
                exit="exit"
              >
                {monthHeading}
              </motion.span>
            </AnimatePresence>
          </span>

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
              onClick={() => shiftMonth(-1)}
            >
              <ChevronLeft size={15} strokeWidth={1.6} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={labels.nextMonth}
              className="cedar-date-popover__nav cedar-pressable"
              onClick={() => shiftMonth(1)}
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

        <div className="cedar-date-popover__grid-viewport">
          <AnimatePresence mode="popLayout" initial={false} custom={monthDirection}>
            <motion.div
              key={viewMonth.toISOString()}
              className="cedar-date-popover__grid"
              custom={monthDirection}
              variants={MONTH_VARIANTS}
              initial="enter"
              animate="center"
              exit="exit"
            >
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
            </motion.div>
          </AnimatePresence>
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
const CLOCK_MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55] as const;
const DIAL_CENTER = 84;
const DIAL_RADIUS = 64;

type DialMode = 'hour' | 'minute';

/** Face labels swap hour ↔ minute with a zoom-through blur, like flipping a dial ring. */
const DIAL_FACE_VARIANTS: Variants = {
  enter: { opacity: 0, scale: 0.86, filter: 'blur(4px)' },
  center: {
    opacity: 1,
    scale: 1,
    filter: 'blur(0px)',
    transition: { type: 'spring', stiffness: 380, damping: 32, opacity: { duration: 0.16 } },
  },
  exit: {
    opacity: 0,
    scale: 1.12,
    filter: 'blur(4px)',
    transition: { duration: 0.14, ease: [0.4, 0, 1, 1] },
  },
};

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
  const [dialMode, setDialMode] = useState<DialMode>('hour');
  const pillScope = useId();

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      const next = parseTimeParts(value);
      setHour24(next.hour24);
      setMinute(next.minute);
      setDialMode('hour');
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

  // Unwrap the angle so the hand always takes the short way round (11 → 12 is +30°, not -330°).
  const targetAngle = dialMode === 'hour' ? (hour12 % 12) * 30 : minute * 6;
  const handAngleRef = useRef(targetAngle);
  const previousAngle = handAngleRef.current;
  const delta = ((((targetAngle - previousAngle) % 360) + 540) % 360) - 180;
  const handAngleDeg = previousAngle + delta;
  handAngleRef.current = handAngleDeg;

  // Drag across the dial to scrub, like a physical clock face (hours snap, minutes go 1 by 1).
  const isScrubbingRef = useRef(false);
  const degreesFromPointer = (event: ReactPointerEvent<HTMLDivElement>): number => {
    const box = event.currentTarget.getBoundingClientRect();
    const dx = event.clientX - (box.left + box.width / 2);
    const dy = event.clientY - (box.top + box.height / 2);
    return (Math.atan2(dx, -dy) * 180) / Math.PI;
  };

  const scrubTo = (event: ReactPointerEvent<HTMLDivElement>) => {
    const degrees = degreesFromPointer(event);
    if (dialMode === 'hour') {
      const nextHour = CLOCK_HOURS[(Math.round(degrees / 30) + 12) % 12] ?? 12;
      if (nextHour !== hour12) {
        selectClockHour(nextHour);
      }
      return;
    }
    const nextMinute = (Math.round(degrees / 6) + 60) % 60;
    if (nextMinute !== minute) {
      commit(hour24, nextMinute);
    }
  };

  const handleDialPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    isScrubbingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    scrubTo(event);
  };

  const handleDialPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (isScrubbingRef.current) {
      scrubTo(event);
    }
  };

  // Letting go of the hour hand flows straight into picking minutes.
  const handleDialPointerUp = () => {
    if (isScrubbingRef.current && dialMode === 'hour') {
      setDialMode('minute');
    }
    isScrubbingRef.current = false;
  };

  const handleDialPointerCancel = () => {
    isScrubbingRef.current = false;
  };

  const faceLabels =
    dialMode === 'hour'
      ? CLOCK_HOURS.map((num) => ({
          key: `h-${num}`,
          label: String(num),
          selected: hour12 === num,
          onSelect: () => {
            selectClockHour(num);
            setDialMode('minute');
          },
        }))
      : CLOCK_MINUTES.map((num) => ({
          key: `m-${num}`,
          label: String(num).padStart(2, '0'),
          selected: minute === num,
          onSelect: () => commit(hour24, num),
        }));

  const labels =
    locale === 'en'
      ? {
          triggerFallback: placeholder ?? 'Time',
          clear: 'Clear time',
          done: 'Done',
          dialogLabel: 'Select time',
          editHours: 'Edit hours',
          editMinutes: 'Edit minutes',
          meridiem: 'AM or PM',
        }
      : {
          triggerFallback: placeholder ?? 'Hora',
          clear: 'Quitar hora',
          done: 'Listo',
          dialogLabel: 'Seleccionar hora',
          editHours: 'Editar horas',
          editMinutes: 'Editar minutos',
          meridiem: 'AM o PM',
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
        {/* Tappable hour : minute segments; the highlight glides to the one the dial edits */}
        <LayoutGroup id={`${pillScope}-segments`}>
          <div className="cedar-time-popover__readout cedar-tabular">
            <button
              type="button"
              aria-label={labels.editHours}
              aria-pressed={dialMode === 'hour'}
              data-active={dialMode === 'hour' ? 'true' : undefined}
              className="cedar-time-popover__digit cedar-pressable"
              onClick={() => setDialMode('hour')}
            >
              {dialMode === 'hour' ? <SelectionPill layoutId="segment-pill" radius={10} /> : null}
              <RollingDigits value={String(hour12).padStart(2, '0')} />
            </button>
            <span className="cedar-time-popover__colon" aria-hidden="true">
              :
            </span>
            <button
              type="button"
              aria-label={labels.editMinutes}
              aria-pressed={dialMode === 'minute'}
              data-active={dialMode === 'minute' ? 'true' : undefined}
              className="cedar-time-popover__digit cedar-pressable"
              onClick={() => setDialMode('minute')}
            >
              {dialMode === 'minute' ? <SelectionPill layoutId="segment-pill" radius={10} /> : null}
              <RollingDigits value={String(minute).padStart(2, '0')} />
            </button>
          </div>
        </LayoutGroup>

        {/* Analog dial: tap a number or drag around the face; hours hand off to minutes */}
        <div
          className="cedar-time-popover__dial"
          data-mode={dialMode}
          onPointerDown={handleDialPointerDown}
          onPointerMove={handleDialPointerMove}
          onPointerUp={handleDialPointerUp}
          onPointerCancel={handleDialPointerCancel}
        >
          <motion.div
            className="cedar-time-popover__hand"
            initial={false}
            animate={{ rotate: handAngleDeg }}
            transition={HAND_SPRING}
            aria-hidden="true"
          />
          <span className="cedar-time-popover__center-dot" aria-hidden="true" />
          <AnimatePresence initial={false}>
            <motion.div
              key={dialMode}
              className="cedar-time-popover__face"
              variants={DIAL_FACE_VARIANTS}
              initial="enter"
              animate="center"
              exit="exit"
            >
              {faceLabels.map((face, idx) => {
                const angleRad = ((idx * 30 - 90) * Math.PI) / 180;
                const left = DIAL_CENTER + DIAL_RADIUS * Math.cos(angleRad);
                const top = DIAL_CENTER + DIAL_RADIUS * Math.sin(angleRad);
                return (
                  <button
                    key={face.key}
                    type="button"
                    aria-pressed={face.selected}
                    data-selected={face.selected ? 'true' : undefined}
                    className="cedar-time-popover__hour-btn cedar-tabular"
                    style={{ left: `${left}px`, top: `${top}px` }}
                    onClick={face.onSelect}
                  >
                    {face.label}
                  </button>
                );
              })}
            </motion.div>
          </AnimatePresence>
        </div>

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
                  className="cedar-time-popover__chip cedar-pressable"
                  onClick={() => toggleMeridiem(pm)}
                >
                  {selected ? <SelectionPill layoutId="meridiem-pill" radius={999} /> : null}
                  {label}
                </button>
              );
            })}
          </fieldset>
        </LayoutGroup>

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
