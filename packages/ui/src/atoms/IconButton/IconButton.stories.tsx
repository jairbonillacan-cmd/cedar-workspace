import type { Meta, StoryObj } from '@storybook/react';
import { Mic, Paperclip, Pin, Search, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { IconButton } from './IconButton';

const meta = {
  title: 'Atoms/IconButton',
  component: IconButton,
  tags: ['autodocs'],
  argTypes: {
    variant: {
      control: 'select',
      options: ['ghost', 'secondary', 'danger'],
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
  },
  args: {
    'aria-label': 'Grabar nota de voz',
    variant: 'ghost',
    size: 'md',
    loading: false,
    disabled: false,
    icon: <Mic size={18} strokeWidth={1.5} />,
  },
} satisfies Meta<typeof IconButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Variants: Story = {
  render: () => (
    <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
      <IconButton aria-label="Grabar voz" variant="ghost">
        <Mic size={18} strokeWidth={1.5} />
      </IconButton>
      <IconButton aria-label="Adjuntar archivo" variant="secondary">
        <Paperclip size={18} strokeWidth={1.5} />
      </IconButton>
      <IconButton aria-label="Eliminar nota" variant="danger">
        <Trash2 size={18} strokeWidth={1.5} />
      </IconButton>
    </div>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
      <IconButton aria-label="Buscar compacto" variant="secondary" size="sm">
        <Search size={16} strokeWidth={1.5} />
      </IconButton>
      <IconButton aria-label="Buscar estándar" variant="secondary" size="md">
        <Search size={18} strokeWidth={1.5} />
      </IconButton>
      <IconButton aria-label="Buscar amplio" variant="secondary" size="lg">
        <Search size={18} strokeWidth={1.5} />
      </IconButton>
    </div>
  ),
};

export const PressedAndStates: Story = {
  render: function PressedShowcase() {
    const [pinned, setPinned] = useState(true);

    return (
      <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
        <IconButton
          aria-label="Fijar nota"
          aria-pressed={pinned}
          variant="ghost"
          onClick={() => setPinned((prev) => !prev)}
        >
          <Pin size={18} strokeWidth={1.5} />
        </IconButton>
        <IconButton aria-label="Sincronizando" variant="secondary" loading>
          <Paperclip size={18} strokeWidth={1.5} />
        </IconButton>
        <IconButton aria-label="Acción deshabilitada" variant="secondary" disabled>
          <Trash2 size={18} strokeWidth={1.5} />
        </IconButton>
      </div>
    );
  },
};

export const LightAndDark: Story = {
  render: () => (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(16rem, 1fr))',
        gap: 'var(--space-4)',
      }}
    >
      {(['light', 'dark'] as const).map((theme) => (
        <section
          key={theme}
          data-theme={theme}
          aria-label={theme === 'dark' ? 'Botones de icono oscuro' : 'Botones de icono claro'}
          style={{
            backgroundColor: 'var(--bg-canvas)',
            color: 'var(--text-primary)',
            border: '1px solid var(--border-strong)',
            borderRadius: 'var(--radius-lg)',
            padding: 'var(--space-5)',
            display: 'flex',
            gap: 'var(--space-2)',
          }}
        >
          <IconButton aria-label="Grabar voz" variant="ghost">
            <Mic size={18} strokeWidth={1.5} />
          </IconButton>
          <IconButton aria-label="Adjuntar archivo" variant="secondary">
            <Paperclip size={18} strokeWidth={1.5} />
          </IconButton>
          <IconButton aria-label="Eliminar" variant="danger">
            <Trash2 size={18} strokeWidth={1.5} />
          </IconButton>
        </section>
      ))}
    </div>
  ),
};
