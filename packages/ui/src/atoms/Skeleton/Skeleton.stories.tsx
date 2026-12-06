import type { Meta, StoryObj } from '@storybook/react';
import { Skeleton } from './Skeleton';

const meta = {
  title: 'Atoms/Skeleton',
  component: Skeleton,
  tags: ['autodocs'],
  argTypes: {
    variant: {
      control: 'select',
      options: ['text', 'rect', 'circle'],
    },
    lines: {
      control: { type: 'number', min: 1, max: 6 },
    },
    animated: {
      control: 'boolean',
    },
  },
  args: {
    variant: 'text',
    lines: 3,
    animated: true,
  },
} satisfies Meta<typeof Skeleton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const TextLines: Story = {
  render: (args) => (
    <div style={{ maxWidth: '24rem' }}>
      <Skeleton {...args} />
    </div>
  ),
};

export const Shapes: Story = {
  render: () => (
    <div
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)', maxWidth: '24rem' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
        <Skeleton variant="circle" width={40} />
        <Skeleton variant="text" lines={2} />
      </div>
      <Skeleton variant="rect" height="6rem" />
      <Skeleton variant="text" lines={3} animated={false} />
    </div>
  ),
};

export const ProposalCardPlaceholder: Story = {
  render: () => (
    <div
      style={{
        maxWidth: '22rem',
        padding: 'var(--space-4)',
        borderRadius: 'var(--radius-lg)',
        backgroundColor: 'var(--bg-surface)',
        border: '1px solid var(--border-subtle)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-3)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Skeleton variant="text" width="9rem" height="1rem" />
        <Skeleton
          variant="rect"
          width="4rem"
          height="1.5rem"
          style={{ borderRadius: 'var(--radius-pill)' }}
        />
      </div>
      <Skeleton variant="text" lines={2} />
      <Skeleton variant="rect" height="2.25rem" style={{ borderRadius: 'var(--radius-md)' }} />
    </div>
  ),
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
          aria-label={theme === 'dark' ? 'Skeleton en tema oscuro' : 'Skeleton en tema claro'}
          style={{
            backgroundColor: 'var(--bg-canvas)',
            color: 'var(--text-primary)',
            border: '1px solid var(--border-strong)',
            borderRadius: 'var(--radius-lg)',
            padding: 'var(--space-5)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-4)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
            <Skeleton variant="circle" width={36} />
            <Skeleton variant="text" lines={2} />
          </div>
          <Skeleton variant="rect" height="4.5rem" />
        </section>
      ))}
    </div>
  ),
};
