import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CalendarPickerSurface as DirectCalendarPickerSurface,
  DatePickerPopover as DirectDatePickerPopover,
} from '../src/features/notes/DatePickerPopover';
import {
  CalendarPickerSurface,
  DatePickerPopover,
  TimePickerPopover,
  formatFriendlyDate,
  formatTime24,
  parseFriendlyDateLabel,
  parseTimeParts,
} from '../src/features/notes/DateTimePickers';
import { TimePickerPopover as DirectTimePickerPopover } from '../src/features/notes/TimePickerPopover';
import { ThemeProvider } from '../src/lib/theme';

describe('Tactile 3-stage CalendarPicker and Dual-Ring SVG Clock Dial', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('drills smoothly across days -> months -> years -> months -> days and selects a date', () => {
    const onSelectDate = vi.fn();
    const fixedToday = new Date(2026, 11, 7); // Dec 7, 2026

    render(
      <ThemeProvider initialMode="dark">
        <CalendarPickerSurface
          selectedDate={fixedToday}
          today={fixedToday}
          locale="es"
          onSelectDate={onSelectDate}
        />
      </ThemeProvider>,
    );

    // Starts on days view (Diciembre 2026)
    expect(screen.getByTestId('calendar-days-grid')).toBeInTheDocument();
    const monthTrigger = screen.getByRole('button', { name: /Elegir mes: Diciembre/i });
    const yearTrigger = screen.getByRole('button', { name: /Elegir año: 2026/i });
    expect(monthTrigger).toBeInTheDocument();
    expect(yearTrigger).toBeInTheDocument();

    // Drill into months 3x4 grid
    fireEvent.click(monthTrigger);
    const monthsGrid = screen.getByTestId('calendar-months-grid');
    expect(within(monthsGrid).getByRole('button', { name: 'Ene' })).toBeInTheDocument();
    expect(within(monthsGrid).getByRole('button', { name: 'Dic' })).toBeInTheDocument();

    // Drill into years 3x4 grid
    fireEvent.click(screen.getByRole('button', { name: /Elegir año: 2026/i }));
    const yearsGrid = screen.getByTestId('calendar-years-grid');
    expect(within(yearsGrid).getByRole('button', { name: '2027' })).toBeInTheDocument();

    // Choose 2027 -> returns to months view for 2027
    fireEvent.click(within(yearsGrid).getByRole('button', { name: '2027' }));
    const monthsGrids = screen.getAllByTestId('calendar-months-grid');
    const activeMonthsGrid = monthsGrids[monthsGrids.length - 1] as HTMLElement;
    expect(activeMonthsGrid).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Elegir año: 2027/i })).toBeInTheDocument();

    // Choose Mar -> returns to days view for Marzo 2027
    fireEvent.click(within(activeMonthsGrid).getByRole('button', { name: 'Mar' }));
    const daysGrids = screen.getAllByTestId('calendar-days-grid');
    const daysGrid = daysGrids[daysGrids.length - 1] as HTMLElement;
    expect(screen.getByRole('button', { name: /Elegir mes: Marzo/i })).toBeInTheDocument();

    // Select March 15, 2027
    const mar15 = daysGrid.querySelector<HTMLButtonElement>('button[data-date="2027-03-15"]');
    expect(mar15).not.toBeNull();
    if (mar15) {
      fireEvent.click(mar15);
    }
    expect(onSelectDate).toHaveBeenCalledTimes(1);
    const picked = onSelectDate.mock.calls[0]?.[0] as Date;
    expect(picked.getFullYear()).toBe(2027);
    expect(picked.getMonth()).toBe(2);
    expect(picked.getDate()).toBe(15);
  });

  it('offers full-width clear pill inside DatePickerPopover when a date is selected', () => {
    const onChange = vi.fn();

    render(
      <ThemeProvider initialMode="light">
        <DatePickerPopover value="Hoy" onChange={onChange} locale="es" />
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Fecha: Hoy' }));
    const clearBtn = screen.getByRole('button', { name: 'Quitar fecha' });
    expect(clearBtn).toBeInTheDocument();
    fireEvent.click(clearBtn);
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('renders dual-ring SVG clock dial with giant hour/minute chips and AM/PM toggle', () => {
    const onChange = vi.fn();

    render(
      <ThemeProvider initialMode="dark">
        <TimePickerPopover value="14:35" onChange={onChange} locale="es" />
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hora: 14:35' }));

    const dial = screen.getByTestId('time-clock-dial');
    expect(dial).toHaveAttribute('data-mode', 'hour');
    // Both outer hours (12) and inner minutes (55) exist simultaneously in SVG
    expect(within(dial).getByText('12')).toBeInTheDocument();
    expect(within(dial).getByText('55')).toBeInTheDocument();

    // Switch to minute ring via spinbutton readout
    const hourSpin = screen.getByRole('spinbutton', { name: 'Hora' });
    const minuteSpin = screen.getByRole('spinbutton', { name: 'Minuto' });
    expect(hourSpin).toHaveAttribute('aria-valuemin', '0');
    expect(hourSpin).toHaveAttribute('aria-valuemax', '23');
    expect(hourSpin).toHaveAttribute('aria-valuenow', '14');
    expect(hourSpin).toHaveAttribute('aria-valuetext', '14 horas');
    expect(minuteSpin).toHaveAttribute('aria-valuemin', '0');
    expect(minuteSpin).toHaveAttribute('aria-valuemax', '59');
    expect(minuteSpin).toHaveAttribute('aria-valuenow', '35');
    expect(minuteSpin).toHaveAttribute('aria-valuetext', '35 minutos');

    fireEvent.click(minuteSpin);
    expect(dial).toHaveAttribute('data-mode', 'minute');

    // Toggle PM -> AM updates 14:35 to 02:35
    fireEvent.click(screen.getByRole('button', { name: 'AM' }));
    expect(onChange).toHaveBeenCalledWith('02:35');

    // Clear button clears the time
    fireEvent.click(screen.getByRole('button', { name: 'Quitar hora' }));
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('supports WCAG keyboard spinbutton arrows, page/home/end, buffered 2-digit entry, and Enter commit on TimePickerPopover', () => {
    const changes: string[] = [];

    function ControlledTimePicker() {
      const [time, setTime] = useState('14:35');
      return (
        <ThemeProvider initialMode="dark">
          <TimePickerPopover
            value={time}
            onChange={(next) => {
              changes.push(next);
              setTime(next);
            }}
            locale="es"
          />
        </ThemeProvider>
      );
    }

    render(<ControlledTimePicker />);

    fireEvent.click(screen.getByRole('button', { name: 'Hora: 14:35' }));
    const hourSpin = screen.getByRole('spinbutton', { name: 'Hora' });
    const minuteSpin = screen.getByRole('spinbutton', { name: 'Minuto' });

    // ArrowUp / ArrowDown increment & decrement hour
    hourSpin.focus();
    fireEvent.keyDown(hourSpin, { key: 'ArrowUp' });
    expect(hourSpin).toHaveAttribute('aria-valuenow', '15');
    expect(changes.at(-1)).toBe('15:35');

    fireEvent.keyDown(hourSpin, { key: 'ArrowDown' });
    expect(hourSpin).toHaveAttribute('aria-valuenow', '14');
    expect(changes.at(-1)).toBe('14:35');

    // Home -> 0, ArrowDown wraps to 23, PageUp adds 3 (wrapping to 2)
    fireEvent.keyDown(hourSpin, { key: 'Home' });
    expect(changes.at(-1)).toBe('00:35');
    fireEvent.keyDown(hourSpin, { key: 'ArrowDown' });
    expect(changes.at(-1)).toBe('23:35');
    fireEvent.keyDown(hourSpin, { key: 'PageUp' });
    expect(changes.at(-1)).toBe('02:35');

    // Buffered 2-digit entry: typing '1' then '8' sets 18:35
    fireEvent.keyDown(hourSpin, { key: '1' });
    expect(changes.at(-1)).toBe('01:35');
    fireEvent.keyDown(hourSpin, { key: '8' });
    expect(hourSpin).toHaveAttribute('aria-valuenow', '18');
    expect(changes.at(-1)).toBe('18:35');

    // Minute spinbutton: Shift+ArrowUp (+5), PageDown (-15), buffered '4' '2' -> 42
    minuteSpin.focus();
    fireEvent.keyDown(minuteSpin, { key: 'ArrowUp', shiftKey: true });
    expect(minuteSpin).toHaveAttribute('aria-valuenow', '40');
    expect(changes.at(-1)).toBe('18:40');

    fireEvent.keyDown(minuteSpin, { key: 'PageDown' });
    expect(minuteSpin).toHaveAttribute('aria-valuenow', '25');
    expect(changes.at(-1)).toBe('18:25');

    fireEvent.keyDown(minuteSpin, { key: '4' });
    fireEvent.keyDown(minuteSpin, { key: '2' });
    expect(minuteSpin).toHaveAttribute('aria-valuenow', '42');
    expect(changes.at(-1)).toBe('18:42');

    // Enter commits and closes popover cleanly
    fireEvent.keyDown(minuteSpin, { key: 'Enter' });
    expect(screen.queryByTestId('time-clock-dial')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hora: 18:42' })).toBeInTheDocument();
  });

  it('supports keyboard grid navigation (ArrowRight, ArrowDown, Home, End, PageDown) and informative day labels in CalendarPickerSurface', () => {
    const onSelectDate = vi.fn();
    const fixedToday = new Date(2026, 11, 7); // Monday, Dec 7, 2026

    render(
      <ThemeProvider initialMode="dark">
        <CalendarPickerSurface
          selectedDate={fixedToday}
          today={fixedToday}
          locale="es"
          onSelectDate={onSelectDate}
        />
      </ThemeProvider>,
    );

    const daysGrid = screen.getByTestId('calendar-days-grid');
    const dec7 = daysGrid.querySelector<HTMLButtonElement>('button[data-date="2026-12-07"]');
    expect(dec7).not.toBeNull();
    expect(dec7?.getAttribute('aria-label')).toMatch(/lunes.*7.*diciembre.*2026/i);
    expect(dec7).toHaveAttribute('aria-current', 'date');

    dec7?.focus();
    expect(document.activeElement).toBe(dec7);

    // ArrowRight -> Dec 8
    fireEvent.keyDown(dec7 as HTMLButtonElement, { key: 'ArrowRight' });
    const dec8 = daysGrid.querySelector<HTMLButtonElement>('button[data-date="2026-12-08"]');
    expect(document.activeElement).toBe(dec8);

    // ArrowDown -> Dec 15 (+7 days)
    fireEvent.keyDown(dec8 as HTMLButtonElement, { key: 'ArrowDown' });
    const dec15 = daysGrid.querySelector<HTMLButtonElement>('button[data-date="2026-12-15"]');
    expect(document.activeElement).toBe(dec15);

    // Home -> start of week (Mon, Dec 14)
    fireEvent.keyDown(dec15 as HTMLButtonElement, { key: 'Home' });
    const dec14 = daysGrid.querySelector<HTMLButtonElement>('button[data-date="2026-12-14"]');
    expect(document.activeElement).toBe(dec14);

    // End -> end of week (Sun, Dec 20)
    fireEvent.keyDown(dec14 as HTMLButtonElement, { key: 'End' });
    const dec20 = daysGrid.querySelector<HTMLButtonElement>('button[data-date="2026-12-20"]');
    expect(document.activeElement).toBe(dec20);

    // PageDown -> next month (Jan 20, 2027)
    fireEvent.keyDown(dec20 as HTMLButtonElement, { key: 'PageDown' });
    expect(screen.getByRole('button', { name: /Elegir mes: Enero/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Elegir año: 2027/i })).toBeInTheDocument();
    const activeGrids = screen.getAllByTestId('calendar-days-grid');
    const janGrid = activeGrids[activeGrids.length - 1] as HTMLElement;
    const jan20 = janGrid.querySelector<HTMLButtonElement>('button[data-date="2027-01-20"]');
    expect(document.activeElement).toBe(jan20);
  });

  it('preserves non-current-year dates across DatePickerPopover round-trip and keeps year-less labels backwards compatible', () => {
    const nextYear = new Date().getFullYear() + 1;
    const currentYear = new Date().getFullYear();

    // Unit-check formatFriendlyDate + parseFriendlyDateLabel round-trips
    const nowRef = new Date(2026, 11, 7);
    const esNextYear = formatFriendlyDate(new Date(2027, 2, 14), 'es', nowRef);
    expect(esNextYear).toContain('2027');
    const parsedEs = parseFriendlyDateLabel(esNextYear, nowRef);
    expect(parsedEs?.getFullYear()).toBe(2027);
    expect(parsedEs?.getMonth()).toBe(2);
    expect(parsedEs?.getDate()).toBe(14);

    const enNextYear = formatFriendlyDate(new Date(2027, 2, 14), 'en', nowRef);
    expect(enNextYear).toContain('2027');
    const parsedEn = parseFriendlyDateLabel(enNextYear, nowRef);
    expect(parsedEn?.getFullYear()).toBe(2027);
    expect(parsedEn?.getMonth()).toBe(2);
    expect(parsedEn?.getDate()).toBe(14);

    // Year-less legacy labels remain compatible
    const parsedLegacy = parseFriendlyDateLabel('14 mar', nowRef);
    expect(parsedLegacy?.getFullYear()).toBe(2026);
    expect(parsedLegacy?.getMonth()).toBe(2);
    expect(parsedLegacy?.getDate()).toBe(14);

    // End-to-end DatePickerPopover selection in nextYear via 3-stage year picker
    function ControlledDatePicker() {
      const [label, setLabel] = useState('');
      return (
        <ThemeProvider initialMode="light">
          <DatePickerPopover value={label} onChange={setLabel} locale="es" />
        </ThemeProvider>
      );
    }

    render(<ControlledDatePicker />);

    fireEvent.click(screen.getByRole('button', { name: 'Fecha' }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`Elegir año: ${currentYear}`) }));

    const yearsGrid = screen.getByTestId('calendar-years-grid');
    fireEvent.click(within(yearsGrid).getByRole('button', { name: String(nextYear) }));

    const monthsGrids = screen.getAllByTestId('calendar-months-grid');
    const activeMonthsGrid = monthsGrids[monthsGrids.length - 1] as HTMLElement;
    fireEvent.click(within(activeMonthsGrid).getByRole('button', { name: 'Mar' }));

    const daysGrids = screen.getAllByTestId('calendar-days-grid');
    const activeDaysGrid = daysGrids[daysGrids.length - 1] as HTMLElement;
    const targetDay = activeDaysGrid.querySelector<HTMLButtonElement>(
      `button[data-date="${nextYear}-03-14"]`,
    );
    expect(targetDay).not.toBeNull();
    fireEvent.click(targetDay as HTMLButtonElement);

    // Trigger label preserves the non-current year
    const updatedTrigger = screen.getByRole('button', {
      name: new RegExp(`Fecha:.*${nextYear}`),
    });
    expect(updatedTrigger).toBeInTheDocument();

    // Re-opening opens directly on Marzo <nextYear> with day 14 selected
    fireEvent.click(updatedTrigger);
    expect(
      screen.getByRole('button', { name: new RegExp(`Elegir año: ${nextYear}`) }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Elegir mes: Marzo/i })).toBeInTheDocument();
    const reopenedGrids = screen.getAllByTestId('calendar-days-grid');
    const reopenedDaysGrid = reopenedGrids[reopenedGrids.length - 1] as HTMLElement;
    const reopenedTarget = reopenedDaysGrid.querySelector<HTMLButtonElement>(
      `button[data-date="${nextYear}-03-14"]`,
    );
    expect(reopenedTarget).toHaveAttribute('data-selected', 'true');
  });

  it('maintains identical exports between split DatePickerPopover/TimePickerPopover modules and DateTimePickers barrel, including defaultOpen', () => {
    expect(CalendarPickerSurface).toBe(DirectCalendarPickerSurface);
    expect(DatePickerPopover).toBe(DirectDatePickerPopover);
    expect(TimePickerPopover).toBe(DirectTimePickerPopover);
    expect(parseTimeParts('08:45')).toEqual({ hour24: 8, minute: 45 });
    expect(formatTime24(8, 5)).toBe('08:05');

    const onChange = vi.fn();
    render(
      <ThemeProvider initialMode="light">
        <DirectTimePickerPopover value="09:15" onChange={onChange} locale="en" defaultOpen />
      </ThemeProvider>,
    );

    // defaultOpen opens the clock dial popover immediately on mount
    expect(screen.getByTestId('time-clock-dial')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Hour' })).toHaveAttribute('aria-valuenow', '9');
    expect(screen.getByRole('spinbutton', { name: 'Minute' })).toHaveAttribute(
      'aria-valuenow',
      '15',
    );
  });
});
