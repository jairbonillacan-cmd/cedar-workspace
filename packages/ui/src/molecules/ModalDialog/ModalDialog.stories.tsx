import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { ModalDialog, ModalDialogClose, type ModalDialogSize } from './ModalDialog';

const meta = {
  title: 'Molecules/ModalDialog',
  component: ModalDialog,
  tags: ['autodocs'],
  parameters: {
    layout: 'centered',
  },
} satisfies Meta<typeof ModalDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

const primaryBtnStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 'var(--control-height-md)',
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
  minHeight: 'var(--control-height-md)',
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

const dangerBtnStyle = {
  ...primaryBtnStyle,
  backgroundColor: 'var(--status-danger)',
  color: 'var(--on-accent)',
} as const;

function SizeShowcaseDemo({ size = 'md' }: { size?: ModalDialogSize }) {
  const [open, setOpen] = useState(false);

  return (
    <ModalDialog
      open={open}
      onOpenChange={setOpen}
      size={size}
      title="Editar tarea programada"
      description="Ajusta el horario y las notas vinculadas antes de sincronizar"
      trigger={
        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={secondaryBtnStyle}
        >
          Abrir modal ({size})
        </button>
      }
      footer={
        <>
          <ModalDialogClose asChild>
            <button
              type="button"
              className="cedar-pressable cedar-focus-ring"
              style={secondaryBtnStyle}
            >
              Cancelar
            </button>
          </ModalDialogClose>
          <button
            type="button"
            className="cedar-pressable cedar-focus-ring"
            style={primaryBtnStyle}
            onClick={() => setOpen(false)}
          >
            Guardar cambios
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        <label
          htmlFor="cedar-story-task-title"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-1)',
            fontSize: 'var(--text-sm)',
            color: 'var(--text-secondary)',
          }}
        >
          Título de la tarea
          <input
            id="cedar-story-task-title"
            type="text"
            defaultValue="Revisar presupuesto trimestral con diseño"
            style={{
              minHeight: 'var(--control-height-md)',
              padding: '0 var(--space-3)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-strong)',
              backgroundColor: 'var(--bg-surface-subtle)',
              color: 'var(--text-primary)',
              fontFamily: 'var(--font-sans)',
              fontSize: 'var(--text-base)',
            }}
          />
        </label>
        <p style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
          Origen en nota:{' '}
          <mark className="cedar-source-highlight">jueves 10:30 con presupuesto revisado</mark>
        </p>
      </div>
    </ModalDialog>
  );
}

export const Default: Story = {
  args: {
    title: 'Editar tarea programada',
  },
  render: () => <SizeShowcaseDemo size="md" />,
};

export const SmallConfirmation: Story = {
  args: {
    title: 'Eliminar nota',
  },
  render: () => (
    <ModalDialog
      defaultOpen
      size="sm"
      title="Mover nota a la papelera"
      description="Las tareas ya aceptadas permanecerán en tu lista sin cambios"
      trigger={
        <button
          type="button"
          className="cedar-pressable cedar-focus-ring"
          style={secondaryBtnStyle}
        >
          Eliminar nota
        </button>
      }
      footer={
        <>
          <ModalDialogClose asChild>
            <button
              type="button"
              className="cedar-pressable cedar-focus-ring"
              style={secondaryBtnStyle}
            >
              Cancelar
            </button>
          </ModalDialogClose>
          <ModalDialogClose asChild>
            <button
              type="button"
              className="cedar-pressable cedar-focus-ring"
              style={dangerBtnStyle}
            >
              Mover a papelera
            </button>
          </ModalDialogClose>
        </>
      }
    >
      <p style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
        Podrás restaurar esta nota desde la papelera durante los próximos 30 días.
      </p>
    </ModalDialog>
  ),
};

export const LargeActivity: Story = {
  args: {
    title: 'Actividad reciente de planificación',
  },
  render: () => <SizeShowcaseDemo size="lg" />,
};
