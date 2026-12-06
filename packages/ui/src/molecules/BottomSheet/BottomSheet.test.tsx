import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BottomSheet } from './BottomSheet';

describe('BottomSheet', () => {
  it('opens from trigger with cedar-sheet-slide, drag handle, accessible title, and description', () => {
    render(
      <BottomSheet
        trigger={<button type="button">Abrir hoja</button>}
        title="Captura rápida"
        description="Elige cómo guardar este pensamiento."
      >
        <p>Contenido de la hoja</p>
      </BottomSheet>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Abrir hoja' }));

    const dialog = screen.getByRole('dialog', { name: 'Captura rápida' });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveClass('cedar-sheet-slide');
    expect(dialog).toHaveAccessibleDescription('Elige cómo guardar este pensamiento.');
    expect(dialog.querySelector('.cedar-sheet-handle')).toBeInTheDocument();
    expect(screen.getByText('Contenido de la hoja')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('dismisses on Escape key and notifies onOpenChange', () => {
    const onOpenChange = vi.fn();

    render(
      <BottomSheet
        open
        onOpenChange={onOpenChange}
        title="Filtros móviles"
        description="Filtra las tareas visibles."
      >
        <p>Opciones</p>
      </BottomSheet>,
    );

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('dismisses when dragged downward past the threshold on the handle zone', () => {
    const onOpenChange = vi.fn();

    render(
      <BottomSheet
        open
        onOpenChange={onOpenChange}
        title="Acciones rápidas"
        description="Arrastra hacia abajo para cerrar."
      >
        <p>Opciones rápidas</p>
      </BottomSheet>,
    );

    const dialog = screen.getByRole('dialog');
    const handleZone = dialog.querySelector('.cedar-sheet-handle-zone');
    expect(handleZone).not.toBeNull();
    if (!handleZone) {
      throw new Error('Expected drag handle zone');
    }

    const createPointerEvent = (type: string, clientY: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      return event;
    };

    fireEvent(handleZone, createPointerEvent('pointerdown', 200));
    fireEvent(handleZone, createPointerEvent('pointermove', 340));
    fireEvent(handleZone, createPointerEvent('pointerup', 340));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
