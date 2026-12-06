import type { Meta, StoryObj } from '@storybook/react';
import { CreditMeter } from './CreditMeter';

const MB = 1024 * 1024;

const meta = {
  title: 'Molecules/CreditMeter',
  component: CreditMeter,
  tags: ['autodocs'],
  parameters: {
    layout: 'padded',
  },
  argTypes: {
    variant: {
      control: 'select',
      options: ['compact', 'detailed'],
    },
    planCode: {
      control: 'select',
      options: ['beta_free', 'pro'],
    },
    remaining: {
      control: { type: 'number', min: 0, max: 2000, step: 1 },
    },
    monthlyAllowance: {
      control: { type: 'number', min: 10, max: 2000, step: 10 },
    },
    topupBalance: {
      control: { type: 'number', min: 0, max: 500, step: 10 },
    },
  },
  decorators: [
    (Story, context) => (
      <div
        style={{
          maxWidth: context.args.variant === 'compact' ? '15rem' : '28rem',
          width: '100%',
        }}
      >
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CreditMeter>;

export default meta;

type Story = StoryObj<typeof meta>;

export const CompactNormal: Story = {
  args: {
    variant: 'compact',
    remaining: 84,
    monthlyAllowance: 100,
    onViewDetails: () => undefined,
  },
};

export const CompactLow: Story = {
  args: {
    variant: 'compact',
    remaining: 12,
    monthlyAllowance: 100,
    onViewDetails: () => undefined,
  },
};

export const CompactDepleted: Story = {
  args: {
    variant: 'compact',
    remaining: 0,
    monthlyAllowance: 100,
    onViewDetails: () => undefined,
  },
};

export const DetailedBetaFree: Story = {
  args: {
    variant: 'detailed',
    planCode: 'beta_free',
    remaining: 84,
    monthlyAllowance: 100,
    storageBytesUsed: Math.round(42.5 * MB),
    maxStorageBytes: 150 * MB,
    resetDateLabel: 'Se renueva el 1 de enero',
    onViewDetails: () => undefined,
  },
};

export const DetailedProWithTopup: Story = {
  args: {
    variant: 'detailed',
    planCode: 'pro',
    remaining: 1420,
    monthlyAllowance: 2000,
    topupBalance: 250,
    storageBytesUsed: Math.round(1180 * MB),
    maxStorageBytes: 5120 * MB,
    resetDateLabel: 'Se renueva el 1 de enero',
    onViewDetails: () => undefined,
  },
};

export const DetailedLow: Story = {
  args: {
    variant: 'detailed',
    planCode: 'beta_free',
    remaining: 14,
    monthlyAllowance: 100,
    storageBytesUsed: Math.round(132 * MB),
    maxStorageBytes: 150 * MB,
    resetDateLabel: 'Se renueva el 1 de enero',
    onViewDetails: () => undefined,
  },
};

export const DetailedDepleted: Story = {
  args: {
    variant: 'detailed',
    planCode: 'beta_free',
    remaining: 0,
    monthlyAllowance: 100,
    topupBalance: 0,
    storageBytesUsed: Math.round(96 * MB),
    maxStorageBytes: 150 * MB,
    resetDateLabel: 'Se renueva el 1 de enero',
    onViewDetails: () => undefined,
  },
};

export const ThemeComparison: Story = {
  args: {
    variant: 'detailed',
    remaining: 84,
    monthlyAllowance: 100,
  },
  decorators: [],
  render: () => (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(18rem, 1fr))',
        gap: 'var(--space-4)',
      }}
    >
      <div
        data-theme="light"
        style={{
          padding: 'var(--space-5)',
          borderRadius: 'var(--radius-xl)',
          backgroundColor: 'var(--bg-canvas)',
          border: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-3)',
        }}
      >
        <CreditMeter
          variant="compact"
          remaining={84}
          monthlyAllowance={100}
          onViewDetails={() => undefined}
        />
        <CreditMeter
          variant="detailed"
          planCode="pro"
          remaining={1240}
          monthlyAllowance={2000}
          topupBalance={150}
          storageBytesUsed={820 * MB}
          maxStorageBytes={5120 * MB}
          resetDateLabel="Se renueva el 1 de enero"
          onViewDetails={() => undefined}
        />
      </div>
      <div
        data-theme="dark"
        style={{
          padding: 'var(--space-5)',
          borderRadius: 'var(--radius-xl)',
          backgroundColor: 'var(--bg-canvas)',
          border: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-3)',
        }}
      >
        <CreditMeter
          variant="compact"
          remaining={10}
          monthlyAllowance={100}
          onViewDetails={() => undefined}
        />
        <CreditMeter
          variant="detailed"
          planCode="beta_free"
          remaining={0}
          monthlyAllowance={100}
          storageBytesUsed={136 * MB}
          maxStorageBytes={150 * MB}
          resetDateLabel="Se renueva el 1 de enero"
          onViewDetails={() => undefined}
        />
      </div>
    </div>
  ),
};
