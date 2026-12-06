import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { Toggle } from './Toggle';

const meta = {
  title: 'Atoms/Toggle',
  component: Toggle,
  tags: ['autodocs'],
  args: {
    label: 'Planear con IA',
    description: 'Detecta tareas, fechas y recordatorios al guardar la nota',
    accent: 'cedar',
    labelPosition: 'end',
    disabled: false,
  },
  argTypes: {
    accent: {
      control: 'inline-radio',
      options: ['neutral', 'cedar'],
    },
    labelPosition: {
      control: 'inline-radio',
      options: ['start', 'end'],
    },
  },
} satisfies Meta<typeof Toggle>;

export default meta;

type Story = StoryObj<typeof meta>;

export const CedarNotesAiToggle: Story = {
  render: () => {
    const [aiEnabled, setAiEnabled] = useState(true);

    return (
      <div
        style={{
          maxWidth: '24rem',
          padding: 'var(--space-4)',
          borderRadius: 'var(--radius-lg)',
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <Toggle
          checked={aiEnabled}
          onCheckedChange={setAiEnabled}
          accent="cedar"
          labelPosition="start"
          label="Planear con IA"
          description={
            aiEnabled
              ? 'Propuestas activas al guardar cambios'
              : 'Nota manual sin extracción automática'
          }
        />
      </div>
    );
  },
};

export const NeutralAndDisabled: Story = {
  render: () => (
    <div
      style={{ maxWidth: '26rem', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}
    >
      <Toggle
        label="Recordatorios suaves"
        description="Avisar 15 minutos antes de cada bloque"
        defaultChecked
        accent="neutral"
      />
      <Toggle
        label="Sincronización automática"
        description="Guardar cambios mientras escribes sin conexión"
        accent="neutral"
      />
      <Toggle
        label="Planear con IA"
        description="Sin créditos disponibles este mes"
        accent="cedar"
        disabled
      />
      <Toggle
        label="Modo lectura"
        description="Bloqueado por configuración del espacio"
        defaultChecked
        disabled
      />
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
            gap: 'var(--space-4)',
          }}
        >
          <Toggle
            label="Planear con IA"
            description="Acento cedro activo"
            accent="cedar"
            defaultChecked
            labelPosition="start"
          />
          <Toggle
            label="Notificaciones de calendario"
            description="Acento monocromo activo"
            accent="neutral"
            defaultChecked
            labelPosition="start"
          />
          <Toggle
            label="Resumen semanal"
            description="Estado desactivado con contraste alto"
            accent="neutral"
            labelPosition="start"
          />
        </section>
      ))}
    </div>
  ),
};
