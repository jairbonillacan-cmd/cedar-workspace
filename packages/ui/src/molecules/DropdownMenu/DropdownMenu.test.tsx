import { fireEvent, render, screen } from '@testing-library/react';
import { Pencil, Trash2 } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './DropdownMenu';

describe('DropdownMenu', () => {
  it('renders menu items, label, separator, shortcuts, and destructive variant when open', () => {
    const onSelectEdit = vi.fn();
    const onSelectDelete = vi.fn();

    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <button type="button">Abrir menú</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuLabel>Nota actual</DropdownMenuLabel>
          <DropdownMenuItem
            icon={<Pencil size={16} strokeWidth={1.5} />}
            shortcut="E"
            onSelect={onSelectEdit}
          >
            Renombrar
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            icon={<Trash2 size={16} strokeWidth={1.5} />}
            shortcut="⌫"
            onSelect={onSelectDelete}
          >
            Eliminar nota
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByText('Nota actual')).toBeInTheDocument();
    expect(screen.getByRole('separator')).toBeInTheDocument();
    expect(screen.getByText('E')).toHaveClass('cedar-dropdown-shortcut');

    const deleteItem = screen.getByRole('menuitem', { name: /Eliminar nota/ });
    expect(deleteItem).toHaveAttribute('data-variant', 'destructive');
    expect(deleteItem).toHaveClass('cedar-dropdown-item--destructive');

    fireEvent.click(screen.getByRole('menuitem', { name: /Renombrar/ }));
    expect(onSelectEdit).toHaveBeenCalledTimes(1);
  });

  it('opens from keyboard activation and supports checkbox items', () => {
    const onCheckedChange = vi.fn();

    render(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button">Opciones</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuCheckboxItem checked={false} onCheckedChange={onCheckedChange}>
            Fijar nota
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const trigger = screen.getByRole('button', { name: 'Opciones' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    fireEvent.keyDown(trigger, { key: 'Enter' });
    const checkboxItem = screen.getByRole('menuitemcheckbox', { name: 'Fijar nota' });
    expect(checkboxItem).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(checkboxItem);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it('closes on Escape key', () => {
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <button type="button">Acciones</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Duplicar</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const menu = screen.getByRole('menu');
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('supports variant="glass-inverted" on DropdownMenuContent', () => {
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <button type="button">Opciones</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent variant="glass-inverted">
          <DropdownMenuItem>Exportar</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const menu = screen.getByRole('menu');
    expect(menu).toHaveAttribute('data-variant', 'glass-inverted');
    expect(menu).toHaveClass('cedar-dropdown-content--glass-inverted');
  });
});
