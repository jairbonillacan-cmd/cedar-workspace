import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { Textarea } from './Textarea';

const meta = {
  title: 'Atoms/Textarea',
  component: Textarea,
  tags: ['autodocs'],
  args: {
    label: 'Descripción de la tarea',
    placeholder: 'Añade contexto, acuerdos o pasos pendientes',
    hint: 'Admite varias líneas',
    variant: 'default',
    autoGrow: false,
    disabled: false,
  },
  argTypes: {
    variant: {
      control: 'inline-radio',
      options: ['default', 'borderless'],
    },
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: '30rem' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Textarea>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const AutoGrowNotesEditor: Story = {
  render: () => {
    const [note, setNote] = useState(
      'Reunión de producto el jueves a las 10:30.\nConfirmar entregas de diseño antes del mediodía y reservar sala para la revisión de la tarde.',
    );

    return (
      <div
        style={{
          padding: 'var(--space-5)',
          borderRadius: 'var(--radius-xl)',
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <Textarea
          aria-label="Cuerpo de la nota"
          variant="borderless"
          autoGrow
          minRows={4}
          maxRows={12}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Escribe una idea, una cita o una lista rápida"
        />
      </div>
    );
  },
};

export const ErrorAndShake: Story = {
  render: () => {
    const [text, setText] = useState('');
    const [error, setError] = useState<string | undefined>('Escribe al menos un resumen breve');
    const [shakeKey, setShakeKey] = useState(0);

    const handleSubmit = () => {
      if (text.trim().length < 8) {
        setError('Escribe al menos un resumen breve');
        setShakeKey((prev) => prev + 1);
      } else {
        setError(undefined);
      }
    };

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        <Textarea
          label="Resumen de reunión"
          required
          autoGrow
          minRows={3}
          maxRows={8}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (error && event.target.value.trim().length >= 8) {
              setError(undefined);
            }
          }}
          error={error}
          errorShakeKey={shakeKey}
          hint="Mínimo 8 caracteres para crear el registro"
        />
        <button
          type="button"
          className="cedar-pressable"
          onClick={handleSubmit}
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
          Validar resumen
        </button>
      </div>
    );
  },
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
          <Textarea
            label="Notas rápidas"
            defaultValue="Enviar agenda antes de las 14:00"
            autoGrow
          />
          <div
            style={{
              padding: 'var(--space-4)',
              borderRadius: 'var(--radius-lg)',
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <Textarea
              aria-label="Editor sin bordes"
              variant="borderless"
              autoGrow
              defaultValue="Texto libre dentro del editor sin distracciones."
            />
          </div>
        </section>
      ))}
    </div>
  ),
};
