import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from './Popover';

describe('Popover', () => {
  it('opens on trigger click with cedar-popover-pop class and closes on PopoverClose', () => {
    render(
      <Popover>
        <PopoverTrigger asChild>
          <button type="button">Programar</button>
        </PopoverTrigger>
        <PopoverContent width="sm">
          <PopoverHeader>
            <PopoverTitle>Elegir fecha</PopoverTitle>
            <PopoverDescription>Selecciona cuándo recordar esta nota</PopoverDescription>
          </PopoverHeader>
          <PopoverClose asChild>
            <button type="button">Listo</button>
          </PopoverClose>
        </PopoverContent>
      </Popover>,
    );

    const trigger = screen.getByRole('button', { name: 'Programar' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('cedar-popover-pop');
    expect(dialog).toHaveClass('cedar-popover-content--sm');
    expect(screen.getByText('Elegir fecha')).toBeInTheDocument();
    expect(screen.getByText('Selecciona cuándo recordar esta nota')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Listo' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes on Escape key when open', () => {
    render(
      <Popover defaultOpen>
        <PopoverTrigger asChild>
          <button type="button">Detalles</button>
        </PopoverTrigger>
        <PopoverContent>
          <PopoverTitle>Resumen</PopoverTitle>
        </PopoverContent>
      </Popover>,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('supports variant="glass-inverted" on PopoverContent', () => {
    render(
      <Popover defaultOpen>
        <PopoverTrigger asChild>
          <button type="button">Opciones</button>
        </PopoverTrigger>
        <PopoverContent variant="glass-inverted">
          <PopoverTitle>Opciones rápidas</PopoverTitle>
        </PopoverContent>
      </Popover>,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('data-variant', 'glass-inverted');
    expect(dialog).toHaveClass('cedar-popover-content--glass-inverted');
  });
});
