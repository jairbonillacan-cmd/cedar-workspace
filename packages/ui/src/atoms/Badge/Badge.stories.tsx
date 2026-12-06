import type { Meta, StoryObj } from '@storybook/react';
import { Calendar, Check, Clock, CloudOff } from 'lucide-react';
import { useState } from 'react';
import { Badge, Chip } from './Badge';

const meta = {
  title: 'Atoms/Badge',
  component: Badge,
  tags: ['autodocs'],
  argTypes: {
    tone: {
      control: 'select',
      options: ['neutral', 'subtle', 'accent', 'success', 'warning', 'danger'],
    },
    size: {
      control: 'select',
      options: ['sm', 'md'],
    },
    dot: {
      control: 'boolean',
    },
    mono: {
      control: 'boolean',
    },
  },
  args: {
    children: 'Hoy',
    tone: 'neutral',
    size: 'md',
    dot: false,
    mono: false,
  },
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Tones: Story = {
  render: () => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}>
      <Badge tone="neutral">Borrador</Badge>
      <Badge tone="subtle" mono>
        10:30
      </Badge>
      <Badge tone="accent" dot>
        Propuesta IA
      </Badge>
      <Badge tone="success" icon={<Check strokeWidth={1.5} />}>
        Sincronizado
      </Badge>
      <Badge tone="warning" dot>
        Cuota cercana
      </Badge>
      <Badge tone="danger" icon={<CloudOff strokeWidth={1.5} />}>
        Sin conexión
      </Badge>
    </div>
  ),
};

export const SelectableChips: Story = {
  render: function FilterChipsDemo() {
    const filters = ['Hoy', 'Próximas', 'En mente', 'Completadas'] as const;
    const [selected, setSelected] = useState<string>('Hoy');

    return (
      <div
        style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}
      >
        {filters.map((label) => (
          <Chip
            key={label}
            tone="neutral"
            active={selected === label}
            onClick={() => setSelected(label)}
          >
            {label}
          </Chip>
        ))}
      </div>
    );
  },
};

export const RemovableChips: Story = {
  render: function TagChipsDemo() {
    const [tags, setTags] = useState<string[]>(['Producto', 'Jueves 10:30', 'Seguimiento']);
    const [activeTag, setActiveTag] = useState<string | null>('Producto');

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        <div
          style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}
        >
          {tags.map((tag) => (
            <Chip
              key={tag}
              tone={tag === 'Jueves 10:30' ? 'accent' : 'neutral'}
              icon={tag === 'Jueves 10:30' ? <Calendar strokeWidth={1.5} /> : undefined}
              mono={tag === 'Jueves 10:30'}
              active={activeTag === tag}
              onClick={() => setActiveTag((prev) => (prev === tag ? null : tag))}
              onRemove={() => setTags((prev) => prev.filter((item) => item !== tag))}
            >
              {tag}
            </Chip>
          ))}
          {tags.length === 0 ? (
            <Chip
              tone="subtle"
              icon={<Clock strokeWidth={1.5} />}
              onClick={() => setTags(['Producto', 'Jueves 10:30', 'Seguimiento'])}
            >
              Restaurar etiquetas
            </Chip>
          ) : null}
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
          aria-label={theme === 'dark' ? 'Etiquetas en tema oscuro' : 'Etiquetas en tema claro'}
          style={{
            backgroundColor: 'var(--bg-canvas)',
            color: 'var(--text-primary)',
            border: '1px solid var(--border-strong)',
            borderRadius: 'var(--radius-lg)',
            padding: 'var(--space-5)',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 'var(--space-2)',
          }}
        >
          <Badge tone="neutral">Hoy</Badge>
          <Badge tone="subtle" mono>
            04:30
          </Badge>
          <Badge tone="accent" dot>
            Cita origen
          </Badge>
          <Badge tone="success" dot>
            Sincronizado
          </Badge>
          <Badge tone="warning" dot>
            Choque
          </Badge>
          <Badge tone="danger" dot>
            Error
          </Badge>
          <Chip active onClick={() => undefined}>
            Activo
          </Chip>
          <Chip onRemove={() => undefined}>Removible</Chip>
        </section>
      ))}
    </div>
  ),
};
