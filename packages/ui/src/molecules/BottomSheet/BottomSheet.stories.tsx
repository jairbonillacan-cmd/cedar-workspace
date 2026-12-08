import type { Meta, StoryObj } from '@storybook/react';
import { Calendar, FileText, Mic } from 'lucide-react';
import { useState } from 'react';
import { BottomSheet, BottomSheetClose } from './BottomSheet';

const meta = {
  title: 'Molecules/BottomSheet',
  component: BottomSheet,
  tags: ['autodocs'],
  parameters: {
    layout: 'centered',
    viewport: {
      defaultViewport: 'mobile390',
    },
  },
} satisfies Meta<typeof BottomSheet>;

export default meta;

type Story = StoryObj<typeof meta>;

const primaryBtnStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 'var(--control-height-lg)',
  padding: '0 var(--space-4)',
  borderRadius: 'var(--radius-md)',
  border: '1px solid transparent',
  backgroundColor: 'var(--action-primary)',
  color: 'var(--on-action-primary)',
  fontFamily: 'var(--font-sans)',
  fontSize: 'var(--text-sm)',
  fontWeight: 'var(--font-weight-medium)',
  cursor: 'pointer',
} as const;

const secondaryBtnStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 'var(--control-height-lg)',
  padding: '0 var(--space-4)',
  borderRadius: 'var(--radius-md)',
  border: '1px solid var(--border-strong)',
  backgroundColor: 'var(--bg-surface)',
  color: 'var(--text-primary)',
  fontFamily: 'var(--font-sans)',
  fontSize: 'var(--text-sm)',
  fontWeight: 'var(--font-weight-medium)',
  cursor: 'pointer',
} as const;

const actionRowStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 'var(--space-3)',
  width: '100%',
  minHeight: 'var(--tap-target-min)',
  padding: '0 var(--space-3)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-md)',
  backgroundColor: 'var(--bg-surface-subtle)',
  color: 'var(--text-primary)',
  fontFamily: 'var(--font-sans)',
  fontSize: 'var(--text-base)',
  cursor: 'pointer',
  textAlign: 'left',
} as const;

function QuickCaptureSheetDemo() {
  const [open, setOpen] = useState(false);

  return (
    <BottomSheet
      open={open}
      onOpenChange={setOpen}
      title="Captura rápida"
      description="Guarda una idea sin salir de la vista actual"
      trigger={
        <button type="button" className="cedar-pressable cedar-focus-ring" style={primaryBtnStyle}>
          Abrir captura rápida
        </button>
      }
      footer={
        <BottomSheetClose asChild>
          <button
            type="button"
            className="cedar-pressable cedar-focus-ring"
            style={secondaryBtnStyle}
          >
            Cerrar
          </button>
        </BottomSheetClose>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        <button
          type="button"
          className="cedar-interactive-row cedar-pressable cedar-focus-ring"
          style={actionRowStyle}
          onClick={() => setOpen(false)}
        >
          <FileText size={18} strokeWidth={1.5} aria-hidden="true" />
          <span>Nueva nota de texto</span>
        </button>
        <button
          type="button"
          className="cedar-interactive-row cedar-pressable cedar-focus-ring"
          style={actionRowStyle}
          onClick={() => setOpen(false)}
        >
          <Mic size={18} strokeWidth={1.5} aria-hidden="true" />
          <span>Grabar nota de voz</span>
        </button>
        <button
          type="button"
          className="cedar-interactive-row cedar-pressable cedar-focus-ring"
          style={actionRowStyle}
          onClick={() => setOpen(false)}
        >
          <Calendar size={18} strokeWidth={1.5} aria-hidden="true" />
          <span>Agendar bloque de tiempo</span>
        </button>
      </div>
    </BottomSheet>
  );
}

export const Default: Story = {
  args: {
    title: 'Captura rápida',
  },
  render: () => <QuickCaptureSheetDemo />,
};

export const OpenMobilePreview: Story = {
  args: {
    title: 'Propuestas detectadas',
  },
  render: () => (
    <BottomSheet
      defaultOpen
      title="Propuestas detectadas"
      description="Revisa los elementos extraídos antes de confirmarlos"
      trigger={
        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={secondaryBtnStyle}
        >
          Ver propuestas
        </button>
      }
      footer={
        <>
          <BottomSheetClose asChild>
            <button
              type="button"
              className="cedar-pressable cedar-focus-ring"
              style={secondaryBtnStyle}
            >
              Descartar
            </button>
          </BottomSheetClose>
          <BottomSheetClose asChild>
            <button
              type="button"
              className="cedar-pressable cedar-focus-ring"
              style={primaryBtnStyle}
            >
              Aceptar todo
            </button>
          </BottomSheetClose>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        <div
          style={{
            padding: 'var(--space-3)',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--bg-surface-subtle)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ fontSize: 'var(--text-base)', fontWeight: 'var(--font-weight-medium)' }}>
            Enviar resumen del sprint
          </div>
          <div
            className="tabular-nums"
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 'var(--text-xs)',
              color: 'var(--text-secondary)',
              marginTop: 'var(--space-1)',
            }}
          >
            Jueves · 10:30
          </div>
        </div>
      </div>
    </BottomSheet>
  ),
};

function FramelessSwipeableSheetDemo() {
  const [open, setOpen] = useState(true);
  const [lastAction, setLastAction] = useState('Arrastra el tirador hacia abajo para cerrar');

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 'var(--space-3)',
      }}
    >
      <BottomSheet
        open={open}
        onOpenChange={setOpen}
        title="Acciones rápidas de nota"
        hideTitle
        showHandle
        dismissible
        trigger={
          <button
            type="button"
            className="cedar-pressable cedar-focus-ring"
            style={primaryBtnStyle}
          >
            Abrir hoja sin cabecera
          </button>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <button
            type="button"
            className="cedar-interactive-row cedar-pressable cedar-focus-ring"
            style={actionRowStyle}
            onClick={() => {
              setLastAction('Nota fijada en la parte superior');
              setOpen(false);
            }}
          >
            <FileText size={18} strokeWidth={1.5} aria-hidden="true" />
            <span>Fijar nota</span>
          </button>
          <button
            type="button"
            className="cedar-interactive-row cedar-pressable cedar-focus-ring"
            style={actionRowStyle}
            onClick={() => {
              setLastAction('Grabación de voz iniciada');
              setOpen(false);
            }}
          >
            <Mic size={18} strokeWidth={1.5} aria-hidden="true" />
            <span>Adjuntar nota de voz</span>
          </button>
          <button
            type="button"
            className="cedar-interactive-row cedar-pressable cedar-focus-ring"
            style={actionRowStyle}
            onClick={() => {
              setLastAction('Bloque programado en agenda');
              setOpen(false);
            }}
          >
            <Calendar size={18} strokeWidth={1.5} aria-hidden="true" />
            <span>Programar en calendario</span>
          </button>
        </div>
      </BottomSheet>
      <p style={{ margin: 0, fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
        {lastAction}
      </p>
    </div>
  );
}

export const FramelessSwipeable: Story = {
  args: {
    title: 'Acciones rápidas de nota',
    hideTitle: true,
    showHandle: true,
    dismissible: true,
  },
  render: () => <FramelessSwipeableSheetDemo />,
};
