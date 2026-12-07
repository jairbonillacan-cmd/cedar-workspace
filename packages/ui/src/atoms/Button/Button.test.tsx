import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button';

describe('Button', () => {
  it('renders with default primary variant, md size, and type="button"', () => {
    render(<Button>Guardar nota</Button>);
    const button = screen.getByRole('button', { name: 'Guardar nota' });

    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('data-variant', 'primary');
    expect(button).toHaveAttribute('data-size', 'md');
    expect(button).toHaveClass('cedar-button', 'cedar-button--primary', 'cedar-button--md');
    expect(button).not.toBeDisabled();
  });

  it('supports accent, secondary, ghost, and danger variants and sizes', () => {
    const { rerender } = render(
      <Button variant="accent" size="md">
        Capturar voz
      </Button>,
    );
    let button = screen.getByRole('button', { name: 'Capturar voz' });
    expect(button).toHaveAttribute('data-variant', 'accent');
    expect(button).toHaveClass('cedar-button--accent', 'cedar-button--md');

    rerender(
      <Button variant="secondary" size="sm">
        Cancelar
      </Button>,
    );
    button = screen.getByRole('button', { name: 'Cancelar' });
    expect(button).toHaveClass('cedar-button--secondary', 'cedar-button--sm');

    rerender(
      <Button variant="ghost" size="lg">
        Omitir
      </Button>,
    );
    button = screen.getByRole('button', { name: 'Omitir' });
    expect(button).toHaveClass('cedar-button--ghost', 'cedar-button--lg');

    rerender(
      <Button variant="danger" fullWidth>
        Eliminar
      </Button>,
    );
    button = screen.getByRole('button', { name: 'Eliminar' });
    expect(button).toHaveClass('cedar-button--danger', 'cedar-button--full');
  });

  it('invokes onClick when interactive and ignores clicks when disabled', () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Aceptar</Button>);

    fireEvent.click(screen.getByRole('button', { name: 'Aceptar' }));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <Button onClick={onClick} disabled>
        Aceptar
      </Button>,
    );
    const disabledButton = screen.getByRole('button', { name: 'Aceptar' });
    expect(disabledButton).toBeDisabled();
    fireEvent.click(disabledButton);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('preserves label markup in DOM while loading, sets aria-busy, and blocks clicks', () => {
    const onClick = vi.fn();
    render(
      <Button loading loadingLabel="Guardando" onClick={onClick}>
        Guardar cambios
      </Button>,
    );

    const button = screen.getByRole('button');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('data-loading', 'true');
    expect(button).toBeDisabled();
    expect(screen.getByText('Guardar cambios')).toBeInTheDocument();
    expect(screen.getByText('Guardando')).toHaveClass('sr-only');

    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders decorative leftIcon and rightIcon slots hidden from assistive tech', () => {
    render(
      <Button
        leftIcon={<span data-testid="left-icon" />}
        rightIcon={<span data-testid="right-icon" />}
      >
        Continuar
      </Button>,
    );

    expect(screen.getByTestId('left-icon').parentElement).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('right-icon').parentElement).toHaveAttribute('aria-hidden', 'true');
  });

  it('forwards ref to the underlying button element', () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Button ref={ref}>Enfocar</Button>);
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
  });

  it('supports optional pill prop for capsule geometry', () => {
    const { rerender } = render(<Button>Acción</Button>);
    let button = screen.getByRole('button', { name: 'Acción' });
    expect(button).not.toHaveClass('cedar-button--pill');
    expect(button).not.toHaveAttribute('data-pill');

    rerender(<Button pill>Acción</Button>);
    button = screen.getByRole('button', { name: 'Acción' });
    expect(button).toHaveClass('cedar-button--pill');
    expect(button).toHaveAttribute('data-pill', 'true');
  });
});
