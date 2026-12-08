import { fireEvent, render, screen } from '@testing-library/react';
import { CalendarDays } from 'lucide-react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { type SegmentedTabOption, SegmentedTabs } from './SegmentedTabs';

const OPTIONS: readonly SegmentedTabOption<'today' | 'upcoming' | 'done'>[] = [
  { value: 'today', label: 'Hoy', count: 4, panelId: 'panel-today' },
  {
    value: 'upcoming',
    label: 'Próximas',
    count: 12,
    icon: <CalendarDays data-testid="upcoming-icon" size={16} strokeWidth={1.5} />,
  },
  { value: 'done', label: 'Completadas', count: 8 },
];

function ControlledTabs({
  initial = 'today',
  options = OPTIONS,
}: {
  initial?: 'today' | 'upcoming' | 'done';
  options?: readonly SegmentedTabOption<'today' | 'upcoming' | 'done'>[];
}) {
  const [value, setValue] = useState<'today' | 'upcoming' | 'done'>(initial);

  return (
    <SegmentedTabs
      aria-label="Filtros de tareas"
      options={options}
      value={value}
      onValueChange={setValue}
    />
  );
}

describe('SegmentedTabs', () => {
  it('renders tablist with accessible tabs, counts, and roving tabindex', () => {
    render(<ControlledTabs />);

    const tablist = screen.getByRole('tablist', { name: 'Filtros de tareas' });
    expect(tablist).toHaveAttribute('aria-orientation', 'horizontal');

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[0]).toHaveAttribute('tabindex', '0');
    expect(tabs[0]).toHaveAttribute('aria-controls', 'panel-today');
    expect(tabs[1]).toHaveAttribute('aria-selected', 'false');
    expect(tabs[1]).toHaveAttribute('tabindex', '-1');
    expect(screen.getByTestId('upcoming-icon')).toBeInTheDocument();
    expect(screen.getByText('12')).toHaveClass('tabular-nums');
  });

  it('calls onValueChange on click and ignores clicking already active tab', () => {
    const onValueChange = vi.fn();
    render(
      <SegmentedTabs
        aria-label="Filtros"
        options={OPTIONS}
        value="today"
        onValueChange={onValueChange}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Hoy/ }));
    expect(onValueChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('tab', { name: /Próximas/ }));
    expect(onValueChange).toHaveBeenCalledWith('upcoming');
  });

  it('supports roving keyboard navigation with ArrowRight, ArrowLeft, Home, and End', () => {
    render(<ControlledTabs />);

    const [todayTab, upcomingTab, doneTab] = screen.getAllByRole('tab');
    expect(todayTab).toBeDefined();
    expect(upcomingTab).toBeDefined();
    expect(doneTab).toBeDefined();

    if (!todayTab || !upcomingTab || !doneTab) {
      throw new Error('Expected three tabs');
    }

    todayTab.focus();
    fireEvent.keyDown(todayTab, { key: 'ArrowRight' });
    expect(upcomingTab).toHaveFocus();
    expect(upcomingTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(upcomingTab, { key: 'End' });
    expect(doneTab).toHaveFocus();
    expect(doneTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(doneTab, { key: 'ArrowRight' });
    expect(todayTab).toHaveFocus();
    expect(todayTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(todayTab, { key: 'ArrowLeft' });
    expect(doneTab).toHaveFocus();
    expect(doneTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(doneTab, { key: 'Home' });
    expect(todayTab).toHaveFocus();
    expect(todayTab).toHaveAttribute('aria-selected', 'true');
  });

  it('skips disabled options during keyboard navigation and prevents activation', () => {
    const disabledOptions: readonly SegmentedTabOption<'today' | 'upcoming' | 'done'>[] = [
      { value: 'today', label: 'Hoy' },
      { value: 'upcoming', label: 'Próximas', disabled: true },
      { value: 'done', label: 'Completadas' },
    ];
    render(<ControlledTabs options={disabledOptions} />);

    const [todayTab, upcomingTab, doneTab] = screen.getAllByRole('tab');
    if (!todayTab || !upcomingTab || !doneTab) {
      throw new Error('Expected three tabs');
    }

    expect(upcomingTab).toBeDisabled();
    todayTab.focus();
    fireEvent.keyDown(todayTab, { key: 'ArrowRight' });
    expect(doneTab).toHaveFocus();
    expect(doneTab).toHaveAttribute('aria-selected', 'true');
  });

  it('supports vertical orientation with ArrowDown, ArrowUp, Home, and End navigation', () => {
    function VerticalControlledTabs() {
      const [value, setValue] = useState<'today' | 'upcoming' | 'done'>('today');
      return (
        <SegmentedTabs
          aria-label="Secciones de ajustes"
          orientation="vertical"
          options={OPTIONS}
          value={value}
          onValueChange={setValue}
        />
      );
    }

    render(<VerticalControlledTabs />);

    const tablist = screen.getByRole('tablist', { name: 'Secciones de ajustes' });
    expect(tablist).toHaveAttribute('aria-orientation', 'vertical');
    expect(tablist).toHaveAttribute('data-orientation', 'vertical');
    expect(tablist).toHaveClass('cedar-segmented-tabs--vertical');

    const [todayTab, upcomingTab, doneTab] = screen.getAllByRole('tab');
    if (!todayTab || !upcomingTab || !doneTab) {
      throw new Error('Expected three vertical tabs');
    }

    todayTab.focus();
    fireEvent.keyDown(todayTab, { key: 'ArrowDown' });
    expect(upcomingTab).toHaveFocus();
    expect(upcomingTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(upcomingTab, { key: 'ArrowUp' });
    expect(todayTab).toHaveFocus();
    expect(todayTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(todayTab, { key: 'End' });
    expect(doneTab).toHaveFocus();
    expect(doneTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(doneTab, { key: 'Home' });
    expect(todayTab).toHaveFocus();
    expect(todayTab).toHaveAttribute('aria-selected', 'true');
  });

  it('supports mode="radiogroup" with radio roles, aria-checked, and arrow navigation', () => {
    function ControlledRadioGroup() {
      const [value, setValue] = useState<'today' | 'upcoming' | 'done'>('today');
      return (
        <SegmentedTabs
          aria-label="Modo de color"
          mode="radiogroup"
          options={OPTIONS}
          value={value}
          onValueChange={setValue}
        />
      );
    }

    render(<ControlledRadioGroup />);

    const group = screen.getByRole('radiogroup', { name: 'Modo de color' });
    expect(group).toHaveAttribute('aria-orientation', 'horizontal');

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    expect(radios[0]).not.toHaveAttribute('aria-selected');
    expect(radios[0]).not.toHaveAttribute('aria-controls');
    expect(radios[1]).toHaveAttribute('aria-checked', 'false');

    radios[0]?.focus();
    fireEvent.keyDown(radios[0] as HTMLElement, { key: 'ArrowDown' });
    expect(radios[1]).toHaveFocus();
    expect(radios[1]).toHaveAttribute('aria-checked', 'true');

    fireEvent.keyDown(radios[1] as HTMLElement, { key: 'ArrowUp' });
    expect(radios[0]).toHaveFocus();
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
  });
});
