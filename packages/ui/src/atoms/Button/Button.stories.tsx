import type { Meta, StoryObj } from '@storybook/react';
import { ArrowRight, Check, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from './Button';

const meta = {
  title: 'Atoms/Button',
  component: Button,
  tags: ['autodocs'],
  argTypes: {
    variant: {
      control: 'select',
      options: ['primary', 'accent', 'secondary', 'ghost', 'danger'],
    },
    size: {
      control: 'select',
      options: ['sm', 'md', 'lg'],
    },
    loading: {
      control: 'boolean',
    },
    disabled: {
      control: 'boolean',
    },
    fullWidth: {
      control: 'boolean',
    },
  },
  args: {
    children: 'Aceptar propuesta',
    variant: 'primary',
    size: 'md',
    loading: false,
    disabled: false,
    fullWidth: false,
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};

export const Variants: Story = {
  render: () => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center' }}>
      <Button variant="primary">Aceptar todo</Button>
      <Button variant="accent">Capturar voz</Button>
      <Button variant="secondary">Guardar borrador</Button>
      <Button variant="ghost">Descartar</Button>
      <Button variant="danger" leftIcon={<Trash2 strokeWidth={1.5} />}>
        Eliminar nota
      </Button>
    </div>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center' }}>
      <Button size="sm" variant="secondary">
        Hoy
      </Button>
      <Button size="md" variant="secondary">
        Nueva tarea
      </Button>
      <Button size="lg" variant="primary" leftIcon={<Plus strokeWidth={1.5} />}>
        Crear nota
      </Button>
    </div>
  ),
};

export const WithIcons: Story = {
  render: () => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center' }}>
      <Button variant="primary" leftIcon={<Check strokeWidth={1.5} />}>
        Confirmar bloque
      </Button>
      <Button variant="secondary" rightIcon={<ArrowRight strokeWidth={1.5} />}>
        Ver agenda
      </Button>
      <Button variant="ghost" leftIcon={<Plus strokeWidth={1.5} />}>
        Agregar subtarea
      </Button>
    </div>
  ),
};

export const LoadingAndDisabled: Story = {
  render: function LoadingShowcase() {
    const [loading, setLoading] = useState(true);

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div
          style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center' }}
        >
          <Button
            variant="primary"
            loading={loading}
            loadingLabel="Guardando cambios"
            onClick={() => setLoading(true)}
          >
            Guardar cambios
          </Button>
          <Button variant="secondary" loading={loading}>
            Sincronizar calendario
          </Button>
          <Button variant="secondary" onClick={() => setLoading((prev) => !prev)}>
            {loading ? 'Detener carga' : 'Simular carga'}
          </Button>
        </div>

        <div
          style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center' }}
        >
          <Button variant="primary" disabled>
            Sin créditos disponibles
          </Button>
          <Button variant="secondary" disabled>
            Deshabilitado
          </Button>
          <Button variant="ghost" disabled>
            Sin acción
          </Button>
        </div>
      </div>
    );
  },
};

export const LightAndDark: Story = {
  render: () => (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(18rem, 1fr))',
        gap: 'var(--space-4)',
      }}
    >
      {(['light', 'dark'] as const).map((theme) => (
        <section
          key={theme}
          data-theme={theme}
          aria-label={theme === 'dark' ? 'Botones en tema oscuro' : 'Botones en tema claro'}
          style={{
            backgroundColor: 'var(--bg-canvas)',
            color: 'var(--text-primary)',
            border: '1px solid var(--border-strong)',
            borderRadius: 'var(--radius-lg)',
            padding: 'var(--space-5)',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 'var(--space-3)',
          }}
        >
          <Button variant="primary">Aceptar</Button>
          <Button variant="accent">Destacar</Button>
          <Button variant="secondary">Editar</Button>
          <Button variant="ghost">Cancelar</Button>
          <Button variant="danger">Eliminar</Button>
        </section>
      ))}
    </div>
  ),
};
