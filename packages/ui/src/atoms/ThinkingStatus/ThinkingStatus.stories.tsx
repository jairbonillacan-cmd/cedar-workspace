import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { Button } from '../Button';
import { type ThinkingState, ThinkingStatus } from './ThinkingStatus';

const meta = {
  title: 'Atoms/ThinkingStatus',
  component: ThinkingStatus,
  tags: ['autodocs'],
  argTypes: {
    state: {
      control: 'select',
      options: ['idle', 'thinking', 'reconciling', 'done'],
    },
    label: {
      control: 'text',
    },
  },
  args: {
    state: 'thinking',
  },
} satisfies Meta<typeof ThinkingStatus>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Thinking: Story = {};

export const AllStates: Story = {
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <ThinkingStatus state="thinking" />
      <ThinkingStatus state="reconciling" />
      <ThinkingStatus state="done" />
      <ThinkingStatus state="idle" label="En espera de cambios" />
    </div>
  ),
};

export const InteractiveFlow: Story = {
  render: function InteractiveThinkingFlow() {
    const options: ReadonlyArray<{ state: ThinkingState; label: string }> = [
      { state: 'idle', label: 'En espera' },
      { state: 'thinking', label: 'Analizando' },
      { state: 'reconciling', label: 'Reconciliando' },
      { state: 'done', label: 'Listo' },
    ];
    const [state, setState] = useState<ThinkingState>('thinking');

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          {options.map((option) => (
            <Button
              key={option.state}
              size="sm"
              variant={state === option.state ? 'primary' : 'secondary'}
              onClick={() => setState(option.state)}
            >
              {option.label}
            </Button>
          ))}
        </div>
        <div
          style={{
            minBlockSize: '2rem',
            display: 'flex',
            alignItems: 'center',
            padding: 'var(--space-3)',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <ThinkingStatus state={state} />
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
        gridTemplateColumns: 'repeat(auto-fit, minmax(16rem, 1fr))',
        gap: 'var(--space-4)',
      }}
    >
      {(['light', 'dark'] as const).map((theme) => (
        <section
          key={theme}
          data-theme={theme}
          aria-label={theme === 'dark' ? 'Estado de análisis oscuro' : 'Estado de análisis claro'}
          style={{
            backgroundColor: 'var(--bg-canvas)',
            color: 'var(--text-primary)',
            border: '1px solid var(--border-strong)',
            borderRadius: 'var(--radius-lg)',
            padding: 'var(--space-5)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-3)',
          }}
        >
          <ThinkingStatus state="thinking" />
          <ThinkingStatus state="reconciling" />
          <ThinkingStatus state="done" />
        </section>
      ))}
    </div>
  ),
};
