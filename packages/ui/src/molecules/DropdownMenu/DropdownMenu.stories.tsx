import type { Meta, StoryObj } from '@storybook/react';
import { CalendarPlus, Copy, MoreHorizontal, Pencil, Pin, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from './DropdownMenu';

const meta = {
  title: 'Molecules/DropdownMenu',
  component: DropdownMenu,
  tags: ['autodocs'],
  parameters: {
    layout: 'centered',
  },
} satisfies Meta<typeof DropdownMenu>;

export default meta;

type Story = StoryObj<typeof meta>;

const triggerButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 'var(--space-2)',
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

function NoteActionsDemo() {
  const [lastAction, setLastAction] = useState('Ninguna acción seleccionada');
  const [pinNote, setPinNote] = useState(true);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 'var(--space-4)',
      }}
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="cedar-pressable cedar-focus-ring"
            style={triggerButtonStyle}
          >
            <MoreHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
            <span>Acciones de nota</span>
          </button>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Nota actual</DropdownMenuLabel>
          <DropdownMenuGroup>
            <DropdownMenuItem
              icon={<Pencil size={16} strokeWidth={1.5} />}
              shortcut="E"
              onSelect={() => setLastAction('Renombrar nota')}
            >
              Renombrar nota
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={<CalendarPlus size={16} strokeWidth={1.5} />}
              shortcut="⇧C"
              onSelect={() => setLastAction('Convertir en evento')}
            >
              Convertir en evento
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={<Copy size={16} strokeWidth={1.5} />}
              onSelect={() => setLastAction('Duplicar borrador')}
            >
              Duplicar borrador
              <DropdownMenuShortcut>⌘D</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          <DropdownMenuCheckboxItem
            checked={pinNote}
            onCheckedChange={(checked) => {
              const next = checked === true;
              setPinNote(next);
              setLastAction(next ? 'Fijada arriba' : 'Sin fijar');
            }}
          >
            Fijar al inicio
          </DropdownMenuCheckboxItem>
          <DropdownMenuItem icon={<Pin size={16} strokeWidth={1.5} />} disabled>
            Exportar archivo (sin cambios)
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            variant="destructive"
            icon={<Trash2 size={16} strokeWidth={1.5} />}
            shortcut="⌫"
            onSelect={() => setLastAction('Mover a la papelera')}
          >
            Eliminar nota
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <p style={{ margin: 0, fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
        Última acción: {lastAction}
      </p>
    </div>
  );
}

export const Default: Story = {
  render: () => <NoteActionsDemo />,
};

export const OpenPreview: Story = {
  render: () => (
    <div
      style={{
        minHeight: '18rem',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
      }}
    >
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="cedar-pressable cedar-focus-ring"
            style={triggerButtonStyle}
          >
            <MoreHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
            <span>Opciones</span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>Acciones</DropdownMenuLabel>
          <DropdownMenuItem icon={<Pencil size={16} strokeWidth={1.5} />} shortcut="E">
            Editar título
          </DropdownMenuItem>
          <DropdownMenuItem icon={<Copy size={16} strokeWidth={1.5} />} shortcut="⌘D">
            Duplicar tarea
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            icon={<Trash2 size={16} strokeWidth={1.5} />}
            shortcut="⌫"
          >
            Eliminar tarea
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  ),
};
