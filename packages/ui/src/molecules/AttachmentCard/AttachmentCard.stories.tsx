import type { Meta, StoryObj } from '@storybook/react';
import { AttachmentCard, type AttachmentCardStatus } from './AttachmentCard';

const SAMPLE_THUMBNAIL = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88" viewBox="0 0 88 88"><rect width="88" height="88" fill="#efeae3"/><rect x="14" y="18" width="60" height="52" rx="6" fill="#ffffff" stroke="#d5cfc6"/><line x1="22" y1="32" x2="54" y2="32" stroke="#171615" stroke-width="3" stroke-linecap="round"/><line x1="22" y1="44" x2="64" y2="44" stroke="#8a857e" stroke-width="2.5" stroke-linecap="round"/><line x1="22" y1="54" x2="46" y2="54" stroke="#b85324" stroke-width="2.5" stroke-linecap="round"/></svg>',
)}`;

const ALL_STATUSES: readonly AttachmentCardStatus[] = [
  'pending',
  'uploading',
  'uploaded',
  'processed',
  'failed',
  'quota_blocked',
];

const meta = {
  title: 'Molecules/AttachmentCard',
  component: AttachmentCard,
  tags: ['autodocs'],
  parameters: {
    layout: 'padded',
  },
  argTypes: {
    kind: {
      control: 'select',
      options: ['image', 'pdf', 'audio'],
    },
    status: {
      control: 'select',
      options: ['pending', 'uploading', 'uploaded', 'processed', 'failed', 'quota_blocked'],
    },
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: '28rem', width: '100%' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AttachmentCard>;

export default meta;

type Story = StoryObj<typeof meta>;

export const ImagePreview: Story = {
  args: {
    kind: 'image',
    fileName: 'pizarra-reunion-jueves.webp',
    sizeBytes: 1_480_000,
    status: 'processed',
    previewUrl: SAMPLE_THUMBNAIL,
    onOpen: () => undefined,
    onRemove: () => undefined,
  },
};

export const PdfDocument: Story = {
  args: {
    kind: 'pdf',
    fileName: 'presupuesto-q4-revisado.pdf',
    sizeBytes: 3_250_000,
    pageCount: 12,
    status: 'uploaded',
    onOpen: () => undefined,
    onRemove: () => undefined,
  },
};

export const AudioClip: Story = {
  args: {
    kind: 'audio',
    fileName: 'nota-de-voz-10-30.webm',
    sizeBytes: 842_000,
    durationSeconds: 145,
    status: 'processed',
    onOpen: () => undefined,
    onRemove: () => undefined,
  },
};

export const LongFilenameTruncation: Story = {
  args: {
    kind: 'pdf',
    fileName:
      'minuta-detallada-revision-arquitectura-sincronizacion-y-calendario-version-final-2026.pdf',
    sizeBytes: 4_820_000,
    pageCount: 15,
    status: 'uploading',
    onOpen: () => undefined,
    onRemove: () => undefined,
  },
};

export const Disabled: Story = {
  args: {
    kind: 'image',
    fileName: 'captura-recibo.png',
    sizeBytes: 620_000,
    status: 'pending',
    disabled: true,
    onOpen: () => undefined,
    onRemove: () => undefined,
  },
};

export const AllStatuses: Story = {
  args: {
    kind: 'pdf',
    fileName: 'documento.pdf',
    sizeBytes: 1_048_576,
  },
  render: () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      {ALL_STATUSES.map((status) => (
        <AttachmentCard
          key={status}
          kind={status === 'processed' ? 'image' : status === 'uploading' ? 'audio' : 'pdf'}
          fileName={`adjunto-${status}.${status === 'processed' ? 'webp' : status === 'uploading' ? 'webm' : 'pdf'}`}
          sizeBytes={status === 'uploading' ? 614_400 : 2_097_152}
          previewUrl={status === 'processed' ? SAMPLE_THUMBNAIL : undefined}
          durationSeconds={status === 'uploading' ? 88 : undefined}
          pageCount={status !== 'processed' && status !== 'uploading' ? 6 : undefined}
          status={status}
          onOpen={() => undefined}
          onRemove={() => undefined}
        />
      ))}
    </div>
  ),
};

export const ThemeComparison: Story = {
  args: {
    kind: 'image',
    fileName: 'boceto.webp',
    sizeBytes: 980_000,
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
          gap: 'var(--space-2)',
        }}
      >
        <AttachmentCard
          kind="image"
          fileName="pizarra-equipo.webp"
          sizeBytes={1_250_000}
          previewUrl={SAMPLE_THUMBNAIL}
          status="processed"
          onOpen={() => undefined}
          onRemove={() => undefined}
        />
        <AttachmentCard
          kind="pdf"
          fileName="contrato-servicios.pdf"
          sizeBytes={2_400_000}
          pageCount={8}
          status="quota_blocked"
          onOpen={() => undefined}
          onRemove={() => undefined}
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
          gap: 'var(--space-2)',
        }}
      >
        <AttachmentCard
          kind="audio"
          fileName="resumen-semanal.webm"
          sizeBytes={780_000}
          durationSeconds={124}
          status="uploading"
          onOpen={() => undefined}
          onRemove={() => undefined}
        />
        <AttachmentCard
          kind="pdf"
          fileName="factura-marzo.pdf"
          sizeBytes={940_000}
          pageCount={2}
          status="failed"
          onOpen={() => undefined}
          onRemove={() => undefined}
        />
      </div>
    </div>
  ),
};
