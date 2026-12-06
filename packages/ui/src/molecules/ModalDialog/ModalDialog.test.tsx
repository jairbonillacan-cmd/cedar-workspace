import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ModalDialog } from './ModalDialog';

describe('ModalDialog', () => {
  it('opens from trigger, renders title, description, size class, and closes via Cerrar button', () => {
    render(
      <ModalDialog
        trigger={<button type="button">Abrir detalle</button>}
        title="Detalles de la tarea"
        description="Revisa la fecha y los apuntes vinculados."
        size="lg"
      >
        <p>Contenido principal del diálogo</p>
      </ModalDialog>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Abrir detalle' }));

    const dialog = screen.getByRole('dialog', { name: 'Detalles de la tarea' });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('data-size', 'lg');
    expect(dialog).toHaveClass('cedar-modal-content--lg');
    expect(dialog).toHaveAccessibleDescription('Revisa la fecha y los apuntes vinculados.');
    expect(screen.getByText('Contenido principal del diálogo')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes on Escape key when dismissible is true', () => {
    const onOpenChange = vi.fn();

    render(
      <ModalDialog
        open
        onOpenChange={onOpenChange}
        title="Confirmar acción"
        description="Esta acción se puede deshacer."
        size="sm"
      >
        <p>Cuerpo</p>
      </ModalDialog>,
    );

    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('prevents Escape close when dismissible is false', () => {
    const onOpenChange = vi.fn();

    render(
      <ModalDialog
        open
        onOpenChange={onOpenChange}
        title="Guardando cambios"
        description="Espera un momento antes de cerrar."
        dismissible={false}
        hideCloseButton
      >
        <p>Procesando</p>
      </ModalDialog>,
    );

    expect(screen.queryByRole('button', { name: 'Cerrar' })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
