import type { Meta, StoryObj } from '@storybook/react';
import { CalendarDays, Columns3, LayoutList, ListTodo } from 'lucide-react';
import { useState } from 'react';
import { type SegmentedTabOption, SegmentedTabs } from './SegmentedTabs';

type TaskFilter = 'today' | 'upcoming' | 'in_mind' | 'done';
type CalendarView = 'day' | 'week' | 'agenda';
type TaskLayout = 'list' | 'board';

const TASK_FILTER_OPTIONS: readonly SegmentedTabOption<TaskFilter>[] = [
  { value: 'today', label: 'Hoy', count: 6 },
  { value: 'upcoming', label: 'Próximas', count: 14 },
  { value: 'in_mind', label: 'En mente', count: 3 },
  { value: 'done', label: 'Completadas', count: 28 },
];

const CALENDAR_VIEW_OPTIONS: readonly SegmentedTabOption<CalendarView>[] = [
  { value: 'day', label: 'Día', icon: <CalendarDays size={16} strokeWidth={1.5} /> },
  { value: 'week', label: 'Semana', icon: <Columns3 size={16} strokeWidth={1.5} /> },
  { value: 'agenda', label: 'Agenda', icon: <LayoutList size={16} strokeWidth={1.5} /> },
];

const LAYOUT_OPTIONS: readonly SegmentedTabOption<TaskLayout>[] = [
  { value: 'list', label: 'Lista', icon: <ListTodo size={16} strokeWidth={1.5} /> },
  { value: 'board', label: 'Tablero', icon: <Columns3 size={16} strokeWidth={1.5} /> },
];

const meta = {
  title: 'Molecules/SegmentedTabs',
  component: SegmentedTabs,
  tags: ['autodocs'],
  parameters: {
    layout: 'centered',
  },
} satisfies Meta<typeof SegmentedTabs>;

export default meta;

type Story = StoryObj<typeof meta>;

function TaskFiltersDemo() {
  const [value, setValue] = useState<TaskFilter>('today');

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-4)',
        alignItems: 'start',
      }}
    >
      <SegmentedTabs
        aria-label="Filtros de tareas"
        options={TASK_FILTER_OPTIONS}
        value={value}
        onValueChange={setValue}
      />
      <p
        style={{
          margin: 0,
          fontSize: 'var(--text-sm)',
          color: 'var(--text-secondary)',
        }}
      >
        Vista activa: {TASK_FILTER_OPTIONS.find((item) => item.value === value)?.label}
      </p>
    </div>
  );
}

export const Default: Story = {
  args: {
    options: TASK_FILTER_OPTIONS,
    value: 'today',
    onValueChange: () => undefined,
  },
  render: () => <TaskFiltersDemo />,
};

function CalendarViewsDemo() {
  const [value, setValue] = useState<CalendarView>('week');

  return (
    <SegmentedTabs
      aria-label="Vistas de calendario"
      options={CALENDAR_VIEW_OPTIONS}
      value={value}
      onValueChange={setValue}
    />
  );
}

export const WithIcons: Story = {
  args: {
    options: CALENDAR_VIEW_OPTIONS,
    value: 'week',
    onValueChange: () => undefined,
  },
  render: () => <CalendarViewsDemo />,
};

function MobileFullWidthDemo() {
  const [value, setValue] = useState<TaskLayout>('list');

  return (
    <div style={{ width: '21rem', maxWidth: '100%' }}>
      <SegmentedTabs
        aria-label="Modo de tareas"
        options={LAYOUT_OPTIONS}
        value={value}
        onValueChange={setValue}
        size="sm"
        fullWidth
      />
    </div>
  );
}

export const CompactFullWidth: Story = {
  args: {
    options: LAYOUT_OPTIONS,
    value: 'list',
    onValueChange: () => undefined,
  },
  parameters: {
    viewport: {
      defaultViewport: 'mobile390',
    },
  },
  render: () => <MobileFullWidthDemo />,
};

function DisabledOptionDemo() {
  const [value, setValue] = useState<CalendarView>('day');
  const options: readonly SegmentedTabOption<CalendarView>[] = [
    { value: 'day', label: 'Día' },
    { value: 'week', label: 'Semana' },
    { value: 'agenda', label: 'Agenda', disabled: true },
  ];

  return (
    <SegmentedTabs
      aria-label="Vistas con opción deshabilitada"
      options={options}
      value={value}
      onValueChange={setValue}
    />
  );
}

export const WithDisabledOption: Story = {
  args: {
    options: CALENDAR_VIEW_OPTIONS,
    value: 'day',
    onValueChange: () => undefined,
  },
  render: () => <DisabledOptionDemo />,
};

function ThemeComparisonDemo() {
  const [lightValue, setLightValue] = useState<TaskFilter>('today');
  const [darkValue, setDarkValue] = useState<TaskFilter>('upcoming');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <div
        data-theme="light"
        style={{
          padding: 'var(--space-5)',
          borderRadius: 'var(--radius-lg)',
          backgroundColor: 'var(--bg-canvas)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <SegmentedTabs
          aria-label="Filtros tema claro"
          options={TASK_FILTER_OPTIONS}
          value={lightValue}
          onValueChange={setLightValue}
        />
      </div>
      <div
        data-theme="dark"
        style={{
          padding: 'var(--space-5)',
          borderRadius: 'var(--radius-lg)',
          backgroundColor: 'var(--bg-canvas)',
          border: '1px solid var(--border-strong)',
        }}
      >
        <SegmentedTabs
          aria-label="Filtros tema oscuro"
          options={TASK_FILTER_OPTIONS}
          value={darkValue}
          onValueChange={setDarkValue}
        />
      </div>
    </div>
  );
}

export const LightAndDark: Story = {
  args: {
    options: TASK_FILTER_OPTIONS,
    value: 'today',
    onValueChange: () => undefined,
  },
  render: () => <ThemeComparisonDemo />,
};
