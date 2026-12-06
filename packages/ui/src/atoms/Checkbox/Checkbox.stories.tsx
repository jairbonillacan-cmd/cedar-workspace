import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { Checkbox } from './Checkbox';

const meta = {
  title: 'Atoms/Checkbox',
  component: Checkbox,
  tags: ['autodocs'],
  args: {
    label: 'Confirmar fecha de entrega con el equipo',
    description: 'Jueves 10:30 · Vinculada a nota de producto',
    strikethroughOnChecked: false,
    indeterminate: false,
    disabled: false,
  },
} satisfies Meta<typeof Checkbox>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const TaskChecklistStrikethrough: Story = {
  render: () => {
    const [tasks, setTasks] = useState([
      { id: '1', label: 'Revisar notas de la reunión matutina', done: true },
      { id: '2', label: 'Enviar resumen de cambios al equipo', done: false },
      { id: '3', label: 'Bloquear tiempo de enfoque mañana a las 09:00', done: false },
    ]);

    const completedCount = tasks.filter((task) => task.done).length;
    const allDone = completedCount === tasks.length;
    const someDone = completedCount > 0 && !allDone;

    const toggleAll = (nextChecked: boolean) => {
      setTasks((prev) => prev.map((task) => ({ ...task, done: nextChecked })));
    };

    const toggleOne = (id: string, nextChecked: boolean) => {
      setTasks((prev) =>
        prev.map((task) => (task.id === id ? { ...task, done: nextChecked } : task)),
      );
    };

    return (
      <div
        style={{
          maxWidth: '28rem',
          padding: 'var(--space-4)',
          borderRadius: 'var(--radius-lg)',
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-3)',
        }}
      >
        <Checkbox
          label="Tareas de hoy"
          description={`${completedCount} de ${tasks.length} completadas`}
          checked={allDone}
          indeterminate={someDone}
          onCheckedChange={toggleAll}
        />
        <div
          style={{
            height: '1px',
            backgroundColor: 'var(--border-subtle)',
          }}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {tasks.map((task) => (
            <Checkbox
              key={task.id}
              label={task.label}
              checked={task.done}
              strikethroughOnChecked
              onCheckedChange={(nextChecked) => toggleOne(task.id, nextChecked)}
            />
          ))}
        </div>
      </div>
    );
  },
};

export const StatesAndDisabled: Story = {
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <Checkbox label="Sin marcar" />
      <Checkbox label="Marcada por defecto" defaultChecked />
      <Checkbox label="Selección parcial" indeterminate />
      <Checkbox label="Tarea completada con tachado" defaultChecked strikethroughOnChecked />
      <Checkbox label="Deshabilitada sin marcar" disabled />
      <Checkbox label="Deshabilitada marcada" defaultChecked disabled />
    </div>
  ),
};

export const ThemeComparison: Story = {
  render: () => (
    <div
      style={{
        maxWidth: '48rem',
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(18rem, 1fr))',
        gap: 'var(--space-4)',
      }}
    >
      {(['light', 'dark'] as const).map((theme) => (
        <section
          key={theme}
          data-theme={theme}
          aria-label={theme === 'dark' ? 'Tema oscuro OLED' : 'Tema claro papel mate'}
          style={{
            padding: 'var(--space-5)',
            borderRadius: 'var(--radius-xl)',
            backgroundColor: 'var(--bg-canvas)',
            border: '1px solid var(--border-strong)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-3)',
          }}
        >
          <Checkbox label="Preparar agenda semanal" description="Pendiente para hoy" />
          <Checkbox label="Compartir documento revisado" defaultChecked strikethroughOnChecked />
          <Checkbox label="Subtareas en progreso" indeterminate />
        </section>
      ))}
    </div>
  ),
};
