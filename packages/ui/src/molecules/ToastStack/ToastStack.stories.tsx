import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { type ToastItem, ToastStack, useToastQueue } from './ToastStack';

const meta = {
  title: 'Molecules/ToastStack',
  component: ToastStack,
  tags: ['autodocs'],
  parameters: {
    layout: 'fullscreen',
  },
} satisfies Meta<typeof ToastStack>;

export default meta;

type Story = StoryObj<typeof meta>;

const buttonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 'var(--control-height-md)',
  padding: '0 var(--space-3)',
  borderRadius: 'var(--radius-md)',
  border: '1px solid var(--border-strong)',
  backgroundColor: 'var(--bg-surface)',
  color: 'var(--text-primary)',
  fontFamily: 'var(--font-sans)',
  fontSize: 'var(--text-sm)',
  fontWeight: 'var(--font-weight-medium)',
  cursor: 'pointer',
} as const;

function InteractiveQueueDemo() {
  const { toasts, push, dismiss, clear } = useToastQueue();
  const [undoLog, setUndoLog] = useState('Sin acciones deshechas');

  return (
    <div
      style={{
        minHeight: '22rem',
        padding: 'var(--space-6)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-4)',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={buttonStyle}
          onClick={() =>
            push({
              tone: 'neutral',
              title: 'Nota movida a la papelera',
              description: 'Puedes recuperarla durante 30 días',
              action: {
                label: 'Deshacer',
                onClick: () => setUndoLog('Nota restaurada'),
              },
            })
          }
        >
          Neutro con Deshacer
        </button>

        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={buttonStyle}
          onClick={() =>
            push({
              tone: 'success',
              title: 'Propuestas aceptadas',
              description: 'Se añadieron 3 tareas a tu lista de hoy',
            })
          }
        >
          Éxito
        </button>

        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={buttonStyle}
          onClick={() =>
            push({
              tone: 'warning',
              title: 'Quedan 10 créditos disponibles',
              description: 'Tu nota seguirá guardándose aunque llegues al límite',
            })
          }
        >
          Aviso
        </button>

        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={buttonStyle}
          onClick={() =>
            push({
              tone: 'danger',
              title: 'No se pudo sincronizar el calendario',
              description: 'Revisa tu conexión e inténtalo de nuevo',
              duration: null,
            })
          }
        >
          Error persistente
        </button>

        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={buttonStyle}
          onClick={clear}
        >
          Limpiar todo
        </button>
      </div>

      <p style={{ margin: 0, fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
        Estado: {undoLog}
      </p>

      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}

export const InteractiveQueue: Story = {
  args: {
    toasts: [],
    onDismiss: () => undefined,
  },
  render: () => <InteractiveQueueDemo />,
};

const STATIC_TONES: readonly ToastItem[] = [
  {
    id: 'static-neutral',
    tone: 'neutral',
    title: 'Nota archivada',
    action: { label: 'Deshacer', onClick: () => undefined },
    duration: null,
  },
  {
    id: 'static-success',
    tone: 'success',
    title: 'Cambios sincronizados',
    description: 'Calendario y tareas al día',
    duration: null,
  },
  {
    id: 'static-warning',
    tone: 'warning',
    title: 'Choque de horario detectado',
    description: 'Jueves 10:30 coincide con revisión de producto',
    duration: null,
  },
  {
    id: 'static-danger',
    tone: 'danger',
    title: 'Error al subir adjunto',
    description: 'El archivo supera el tamaño máximo permitido',
    duration: null,
  },
];

export const AllTones: Story = {
  args: {
    toasts: STATIC_TONES,
    onDismiss: () => undefined,
  },
  render: () => (
    <div style={{ minHeight: '24rem', padding: 'var(--space-6)' }}>
      <ToastStack toasts={STATIC_TONES} maxVisible={4} onDismiss={() => undefined} />
    </div>
  ),
};

function TopCenterPillDemo() {
  const { toasts, push, dismiss, clear } = useToastQueue({ defaultDuration: 6000 });
  const [seeded, setSeeded] = useState(false);
  const [lastAction, setLastAction] = useState('Desliza hacia arriba o a los lados para descartar');

  const initialPills: readonly ToastItem[] = seeded
    ? toasts
    : [
        {
          id: 'pill-initial-neutral',
          tone: 'neutral',
          title: 'Nota guardada',
          action: {
            label: 'Deshacer',
            onClick: () => setLastAction('Último cambio deshecho'),
          },
          duration: null,
        },
        ...toasts,
      ];

  const handleDismiss = (id: string) => {
    if (id === 'pill-initial-neutral') {
      setSeeded(true);
      return;
    }
    dismiss(id);
  };

  return (
    <div
      style={{
        minHeight: '20rem',
        padding: 'var(--space-16) var(--space-6) var(--space-6)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 'var(--space-4)',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'center',
          gap: 'var(--space-2)',
        }}
      >
        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={buttonStyle}
          onClick={() => {
            setSeeded(true);
            push({
              tone: 'neutral',
              title: 'Tarea archivada',
              action: {
                label: 'Deshacer',
                onClick: () => setLastAction('Tarea restaurada'),
              },
            });
          }}
        >
          Píldora neutra
        </button>

        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={buttonStyle}
          onClick={() => {
            setSeeded(true);
            push({
              tone: 'success',
              title: 'Sincronizado',
              description: 'Hace un instante',
            });
          }}
        >
          Píldora éxito
        </button>

        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={buttonStyle}
          onClick={() => {
            setSeeded(true);
            push({
              tone: 'warning',
              title: 'Sin conexión',
              description: 'Cambios en cola local',
            });
          }}
        >
          Píldora aviso
        </button>

        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={buttonStyle}
          onClick={() => {
            setSeeded(true);
            push({
              tone: 'danger',
              title: 'No se pudo guardar',
              duration: null,
            });
          }}
        >
          Píldora error
        </button>

        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={buttonStyle}
          onClick={() => {
            setSeeded(true);
            clear();
          }}
        >
          Limpiar
        </button>
      </div>

      <p style={{ margin: 0, fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
        {lastAction}
      </p>

      <ToastStack
        toasts={initialPills}
        position="top-center"
        variant="pill"
        onDismiss={handleDismiss}
      />
    </div>
  );
}

export const TopCenterPill: Story = {
  args: {
    toasts: [],
    position: 'top-center',
    variant: 'pill',
    onDismiss: () => undefined,
  },
  render: () => <TopCenterPillDemo />,
};
