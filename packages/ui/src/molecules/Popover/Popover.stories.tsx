import type { Meta, StoryObj } from '@storybook/react';
import { Calendar, Clock, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from './Popover';

const meta = {
  title: 'Molecules/Popover',
  component: Popover,
  tags: ['autodocs'],
  parameters: {
    layout: 'centered',
  },
} satisfies Meta<typeof Popover>;

export default meta;

type Story = StoryObj<typeof meta>;

const triggerStyle = {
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

const optionRowStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  width: '100%',
  minHeight: 'var(--control-height-md)',
  padding: '0 var(--space-3)',
  border: '1px solid transparent',
  borderRadius: 'var(--radius-inner)',
  backgroundColor: 'transparent',
  color: 'var(--text-primary)',
  fontFamily: 'var(--font-sans)',
  fontSize: 'var(--text-sm)',
  cursor: 'pointer',
  textAlign: 'left',
} as const;

function SchedulePopoverDemo() {
  const [selectedSlot, setSelectedSlot] = useState('Mañana · 09:00');
  const slots = [
    { label: 'Más tarde hoy', time: '16:30' },
    { label: 'Mañana por la mañana', time: '09:00' },
    { label: 'Próximo lunes', time: '10:00' },
  ];

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 'var(--space-4)',
      }}
    >
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" className="cedar-pressable cedar-focus-ring" style={triggerStyle}>
            <Calendar size={16} strokeWidth={1.5} aria-hidden="true" />
            <span>{selectedSlot}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" width="sm">
          <PopoverHeader>
            <PopoverTitle>Programar recordatorio</PopoverTitle>
            <PopoverDescription>
              Elige un horario tranquilo para retomar esta tarea
            </PopoverDescription>
          </PopoverHeader>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
            {slots.map((slot) => (
              <PopoverClose asChild key={slot.label}>
                <button
                  type="button"
                  className="cedar-interactive-row cedar-focus-ring"
                  style={optionRowStyle}
                  onClick={() => setSelectedSlot(`${slot.label} · ${slot.time}`)}
                >
                  <span>{slot.label}</span>
                  <span
                    className="tabular-nums"
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 'var(--text-xs)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {slot.time}
                  </span>
                </button>
              </PopoverClose>
            ))}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

export const Default: Story = {
  render: () => <SchedulePopoverDemo />,
};

export const OpenWithArrow: Story = {
  render: () => (
    <div
      style={{
        minHeight: '16rem',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
      }}
    >
      <Popover defaultOpen>
        <PopoverTrigger asChild>
          <button type="button" className="cedar-pressable cedar-focus-ring" style={triggerStyle}>
            <SlidersHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
            <span>Filtros de agenda</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="center" width="md" showArrow>
          <PopoverHeader>
            <PopoverTitle>Disponibilidad de calendario</PopoverTitle>
            <PopoverDescription>
              Muestra eventos internos y bloques sincronizados en la vista semanal
            </PopoverDescription>
          </PopoverHeader>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: 'var(--space-3)',
              borderRadius: 'var(--radius-inner)',
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-subtle)',
              fontSize: 'var(--text-xs)',
              color: 'var(--text-secondary)',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <Clock size={16} strokeWidth={1.5} aria-hidden="true" />
              Zona horaria local
            </span>
            <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)' }}>
              UTC-6
            </span>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  ),
};
