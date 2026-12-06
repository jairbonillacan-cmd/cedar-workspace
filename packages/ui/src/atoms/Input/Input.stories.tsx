import type { Meta, StoryObj } from '@storybook/react';
import { Calendar, Mail, Search } from 'lucide-react';
import { useState } from 'react';
import { Input } from './Input';

const meta = {
  title: 'Atoms/Input',
  component: Input,
  tags: ['autodocs'],
  args: {
    label: 'Título de tarea',
    placeholder: 'Revisar presupuesto trimestral',
    hint: 'Se guarda automáticamente al escribir',
    size: 'md',
    clearable: false,
    disabled: false,
  },
  argTypes: {
    size: {
      control: 'inline-radio',
      options: ['sm', 'md', 'lg'],
    },
    leftElement: { control: false },
    rightElement: { control: false },
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: '24rem' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Input>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithClearAndIcons: Story = {
  render: () => {
    const [query, setQuery] = useState('Reunión de diseño');

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <Input
          label="Buscar notas"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => setQuery('')}
          clearable
          clearLabel="Limpiar búsqueda"
          placeholder="Buscar"
          leftElement={<Search size={16} strokeWidth={1.5} />}
        />
        <Input
          label="Correo electrónico"
          type="email"
          autoComplete="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="nombre@cedar.local"
          leftElement={<Mail size={16} strokeWidth={1.5} />}
          rightElement={<Calendar size={16} strokeWidth={1.5} aria-hidden="true" />}
          hint="Usado únicamente para sincronizar tu cuenta"
        />
      </div>
    );
  },
};

export const ErrorShakeReplay: Story = {
  render: () => {
    const [email, setEmail] = useState('correo-invalido');
    const [error, setError] = useState<string | undefined>('Ingresa un correo con formato válido');
    const [shakeKey, setShakeKey] = useState(0);

    const validate = () => {
      if (!email.includes('@')) {
        setError('Ingresa un correo con formato válido');
        setShakeKey((prev) => prev + 1);
      } else {
        setError(undefined);
      }
    };

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        <Input
          label="Correo de acceso"
          type="email"
          required
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            if (error) {
              setError(undefined);
            }
          }}
          error={error}
          errorShakeKey={shakeKey}
          clearable
          onClear={() => setEmail('')}
        />
        <button
          type="button"
          className="cedar-pressable"
          onClick={validate}
          style={{
            alignSelf: 'flex-start',
            minHeight: 'var(--control-height-md)',
            padding: '0 var(--space-4)',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border-strong)',
            backgroundColor: 'var(--bg-surface)',
            color: 'var(--text-primary)',
            fontFamily: 'var(--font-sans)',
            fontSize: 'var(--text-sm)',
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          Validar correo
        </button>
      </div>
    );
  },
};

export const SizesAndDisabled: Story = {
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <Input size="sm" label="Compacto" placeholder="Etiqueta rápida" />
      <Input size="md" label="Estándar" placeholder="Título de la nota" />
      <Input size="lg" label="Amplio" placeholder="Buscar en todo el espacio" />
      <Input
        label="Espacio sincronizado"
        defaultValue="solo-lectura@cedar.local"
        disabled
        hint="Deshabilitado mientras se actualiza la sesión"
      />
    </div>
  ),
};

export const ThemeComparison: Story = {
  decorators: [
    (Story) => (
      <div style={{ maxWidth: '48rem' }}>
        <Story />
      </div>
    ),
  ],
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
          <Input
            label="Buscar"
            defaultValue="Revisión semanal"
            clearable
            leftElement={<Search size={16} strokeWidth={1.5} />}
          />
          <Input label="Correo" defaultValue="invalido" error="Formato de correo no reconocido" />
        </section>
      ))}
    </div>
  ),
};
