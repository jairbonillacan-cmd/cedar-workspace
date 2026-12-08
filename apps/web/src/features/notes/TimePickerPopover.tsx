import { Popover, PopoverContent, PopoverTrigger, cn } from '@cedar/ui';
import './DateTimePickers.css';
import { Clock, X } from 'lucide-react';
import { AnimatePresence, LayoutGroup, useReducedMotionConfig } from 'motion/react';
import * as m from 'motion/react-m';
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
import { isReduceMotionPreferred } from '../../components/morph-motion';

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
        <m.span
          key={value}
          className="cedar-rolling-digits__value"
          initial={{ y: '55%', opacity: 0, filter: 'blur(3px)' }}
          animate={{ y: '0%', opacity: 1, filter: 'blur(0px)' }}
          exit={{ y: '-55%', opacity: 0, filter: 'blur(3px)' }}
          transition={{ type: 'spring', stiffness: 520, damping: 38 }}
        >
          {value}
        </m.span>
      </AnimatePresence>
    </span>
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
  readonly defaultOpen?: boolean;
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

export function parseTimeParts(value: string): {
  readonly hour24: number;
  readonly minute: number;
} {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    const now = new Date();
    return { hour24: now.getHours(), minute: now.getMinutes() };
  }
  const hour24 = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  return { hour24, minute };
}

export function formatTime24(hour24: number, minute: number): string {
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
  defaultOpen = false,
}: TimePickerPopoverProps): ReactNode {
  const [open, setOpen] = useState(defaultOpen);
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
          formatMinuteValue: (min: number) => (min === 1 ? '1 minute' : `${min} minutes`),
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
          formatMinuteValue: (min: number) => (min === 1 ? '1 minuto' : `${min} minutos`),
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
