import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CalendarPickerSurface,
  DatePickerPopover,
  TimePickerPopover,
} from '../src/features/notes/DateTimePickers';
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

    // Switch to minute ring
    fireEvent.click(screen.getByRole('button', { name: 'Editar minutos' }));
    expect(dial).toHaveAttribute('data-mode', 'minute');

    // Toggle PM -> AM updates 14:35 to 02:35
    fireEvent.click(screen.getByRole('button', { name: 'AM' }));
    expect(onChange).toHaveBeenCalledWith('02:35');

    // Clear button clears the time
    fireEvent.click(screen.getByRole('button', { name: 'Quitar hora' }));
    expect(onChange).toHaveBeenCalledWith('');
  });
});
