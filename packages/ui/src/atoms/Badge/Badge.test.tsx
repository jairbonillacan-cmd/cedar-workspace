import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Badge, Chip } from './Badge';

describe('Badge', () => {
  it('renders monochrome neutral badge by default', () => {
    render(<Badge>Pendiente</Badge>);
    const label = screen.getByText('Pendiente');
    const badge = label.parentElement;

    expect(badge).toHaveClass('cedar-badge', 'cedar-badge--neutral', 'cedar-badge--md');
    expect(badge).toHaveAttribute('data-tone', 'neutral');
  });

  it('supports semantic tones, size, dot, icon, and tabular mono mode', () => {
    const { container } = render(
      <Badge tone="success" size="sm" dot mono icon={<span data-testid="badge-icon" />}>
        10:30
      </Badge>,
    );

    const badge = container.firstElementChild;
    expect(badge).toHaveClass('cedar-badge--success', 'cedar-badge--sm', 'cedar-badge--mono');
    expect(container.querySelector('.cedar-badge__dot')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('badge-icon').parentElement).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('Chip', () => {
  it('renders a selectable button with aria-pressed and calls onClick', () => {
    const onClick = vi.fn();
    render(
      <Chip active onClick={onClick}>
        Hoy
      </Chip>,
    );

    const button = screen.getByRole('button', { name: 'Hoy' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(button).toHaveAttribute('data-active', 'true');

    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('renders removable chip without nesting interactive buttons', () => {
    const onSelect = vi.fn();
    const onRemove = vi.fn();
    render(
      <Chip active={false} onClick={onSelect} onRemove={onRemove}>
        Diseño
      </Chip>,
    );

    const selectButton = screen.getByRole('button', { name: 'Diseño' });
    const removeButton = screen.getByRole('button', { name: 'Quitar Diseño' });

    expect(selectButton.contains(removeButton)).toBe(false);
    expect(removeButton.contains(selectButton)).toBe(false);

    fireEvent.click(selectButton);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onRemove).not.toHaveBeenCalled();

    fireEvent.click(removeButton);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('supports static non-interactive chip and removable-only chip with custom removeLabel', () => {
    const onRemove = vi.fn();
    const { rerender } = render(<Chip>Solo lectura</Chip>);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('Solo lectura')).toBeInTheDocument();

    rerender(
      <Chip onRemove={onRemove} removeLabel="Eliminar filtro Urgente">
        Urgente
      </Chip>,
    );

    const removeButton = screen.getByRole('button', { name: 'Eliminar filtro Urgente' });
    fireEvent.click(removeButton);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('disables both selection and removal controls when disabled', () => {
    const onSelect = vi.fn();
    const onRemove = vi.fn();
    render(
      <Chip active onClick={onSelect} onRemove={onRemove} disabled>
        Bloqueada
      </Chip>,
    );

    const selectButton = screen.getByRole('button', { name: 'Bloqueada' });
    const removeButton = screen.getByRole('button', { name: 'Quitar Bloqueada' });
    expect(selectButton).toBeDisabled();
    expect(removeButton).toBeDisabled();

    fireEvent.click(selectButton);
    fireEvent.click(removeButton);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
  });
});
