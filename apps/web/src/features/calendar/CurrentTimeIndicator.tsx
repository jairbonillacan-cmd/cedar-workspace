import { type ReactNode, memo, useEffect, useState } from 'react';
import { formatEventTime24 } from './calendar-date-utils';
import { GRID_END_HOUR, GRID_START_HOUR } from './calendar-format';

export interface CurrentTimeIndicatorProps {
  /** Optional deterministic clock for tests; when omitted, ticks every 30s internally. */
  readonly controlledNow?: Date;
}

/**
 * Isolated live current-time hairline indicator.
 * Owns its own 30-second clock interval so live ticks never re-render the schedule grid.
 */
export const CurrentTimeIndicator = memo(function CurrentTimeIndicator({
  controlledNow,
}: CurrentTimeIndicatorProps): ReactNode {
  const [liveClock, setLiveClock] = useState<Date>(() => controlledNow ?? new Date());

  useEffect(() => {
    if (controlledNow) {
      setLiveClock(controlledNow);
      return undefined;
    }
    const timerId = window.setInterval(() => {
      setLiveClock(new Date());
    }, 30_000);
    return () => window.clearInterval(timerId);
  }, [controlledNow]);

  const now = controlledNow ?? liveClock;
  const nowHour = now.getHours();
  const nowMinute = now.getMinutes();

  if (nowHour < GRID_START_HOUR || nowHour > GRID_END_HOUR) {
    return null;
  }

  const nowOffsetHours = nowHour - GRID_START_HOUR + nowMinute / 60;

  return (
    <div
      className="cedar-cal-now-line"
      data-testid="calendar-now-indicator"
      data-time={formatEventTime24(nowHour, nowMinute)}
      style={{
        insetBlockStart: `calc(${nowOffsetHours} * var(--cedar-cal-hour-height))`,
      }}
      aria-hidden="true"
    />
  );
});
