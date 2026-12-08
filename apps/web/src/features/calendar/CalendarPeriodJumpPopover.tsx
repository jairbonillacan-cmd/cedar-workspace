import { Popover, PopoverContent, PopoverTrigger } from '@cedar/ui';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { CalendarPickerSurface } from '../notes/DatePickerPopover';
import { parseLocalDateIso } from './calendar-date-utils';

export interface CalendarPeriodJumpPopoverProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly monthHeading: string;
  readonly anchorDateIso: string;
  readonly referenceNow: Date;
  readonly locale: 'es' | 'en';
  readonly onSelectDate: (date: Date) => void;
}

export function CalendarPeriodJumpPopover({
  open,
  onOpenChange,
  monthHeading,
  anchorDateIso,
  referenceNow,
  locale,
  onSelectDate,
}: CalendarPeriodJumpPopoverProps): ReactNode {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="cedar-cal-topbar__period cedar-tabular cedar-pressable"
          data-testid="calendar-period-label"
          aria-label={monthHeading}
        >
          <span>{monthHeading}</span>
          <ChevronDown size={12} strokeWidth={1.7} aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        width="auto"
        compact
        aria-label={monthHeading}
        className="cedar-date-popover"
      >
        {open ? (
          <CalendarPickerSurface
            key={`${anchorDateIso}-jump`}
            selectedDate={parseLocalDateIso(anchorDateIso)}
            today={referenceNow}
            locale={locale}
            onSelectDate={onSelectDate}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
