import { fireEvent, render, screen } from '@testing-library/react';
import { createRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Input } from './Input';

describe('Input', () => {
  it('associates label, hint, and error via accessible attributes', () => {
    render(
      <Input
        label="Correo electrónico"
        hint="Usa tu dirección principal"
        error="Ingresa un correo válido"
      />,
    );

    const input = screen.getByLabelText('Correo electrónico');
    const hint = screen.getByText('Usa tu dirección principal');
    const error = screen.getByRole('alert');

    expect(error).toHaveTextContent('Ingresa un correo válido');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.getAttribute('aria-describedby')).toContain(error.id);
    expect(input.getAttribute('aria-describedby')).toContain(hint.id);
  });

  it('sets aria-invalid="false" when valid and omits error id from aria-describedby', () => {
    render(<Input label="Título" hint="Máximo 120 caracteres" />);

    const input = screen.getByLabelText('Título');
    const hint = screen.getByText('Máximo 120 caracteres');

    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(input).toHaveAttribute('aria-describedby', hint.id);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('triggers .cedar-shake when error appears and replays when errorShakeKey increments', () => {
    const { container, rerender } = render(<Input label="Código" errorShakeKey={0} />);
    const control = container.querySelector('.cedar-input-control');
    expect(control).not.toBeNull();
    expect(control).not.toHaveClass('cedar-shake');

    rerender(<Input label="Código" error="Código incorrecto" errorShakeKey={0} />);
    expect(control).toHaveClass('cedar-shake');

    if (control) {
      fireEvent.animationEnd(control);
    }
    expect(control).not.toHaveClass('cedar-shake');

    rerender(<Input label="Código" error="Código incorrecto" errorShakeKey={1} />);
    expect(control).toHaveClass('cedar-shake');
  });

  it('clears uncontrolled value, invokes onClear, and returns focus to input', () => {
    const handleClear = vi.fn();
    render(
      <Input
        label="Buscar"
        defaultValue="Notas de hoy"
        clearable
        clearLabel="Limpiar búsqueda"
        onClear={handleClear}
      />,
    );

    const input = screen.getByLabelText('Buscar');
    const clearButton = screen.getByRole('button', { name: 'Limpiar búsqueda' });
    expect(clearButton).toHaveAttribute('data-visible', 'true');
    expect(clearButton).not.toBeDisabled();

    fireEvent.click(clearButton);

    expect(input).toHaveValue('');
    expect(handleClear).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(input);
    expect(clearButton).toHaveAttribute('data-visible', 'false');
    expect(clearButton).toBeDisabled();
  });

  it('clears controlled value using onChange when onClear is omitted', () => {
    function ControlledField() {
      const [val, setVal] = useState('Plan trimestral');
      return (
        <Input
          label="Filtro"
          value={val}
          onChange={(event) => setVal(event.target.value)}
          clearable
        />
      );
    }

    render(<ControlledField />);
    const input = screen.getByLabelText('Filtro');
    expect(input).toHaveValue('Plan trimestral');

    fireEvent.click(screen.getByRole('button', { name: 'Limpiar campo' }));
    expect(input).toHaveValue('');
  });

  it('forwards ref and renders left and right elements', () => {
    const ref = createRef<HTMLInputElement>();
    render(
      <Input
        ref={ref}
        label="Búsqueda"
        leftElement={<span data-testid="left-icon">L</span>}
        rightElement={<span data-testid="right-icon">R</span>}
      />,
    );

    expect(ref.current).toBeInstanceOf(HTMLInputElement);
    expect(screen.getByTestId('left-icon')).toBeInTheDocument();
    expect(screen.getByTestId('right-icon')).toBeInTheDocument();
  });

  it('hides clear button when disabled or readOnly and forwards required attribute', () => {
    const { rerender } = render(
      <Input label="Etiqueta" defaultValue="Bloqueado" clearable disabled required />,
    );

    const input = screen.getByRole('textbox', { name: 'Etiqueta' });
    expect(input).toBeRequired();
    expect(screen.getByRole('button', { name: 'Limpiar campo' })).toHaveAttribute(
      'data-visible',
      'false',
    );

    rerender(<Input label="Etiqueta" defaultValue="Solo lectura" clearable readOnly />);
    expect(screen.getByRole('button', { name: 'Limpiar campo' })).toHaveAttribute(
      'data-visible',
      'false',
    );
  });

  it('supports variant="floating" with tucked accessible label, shake on error, and clearable', () => {
    const { container, rerender } = render(
      <Input variant="floating" label="Nombre completo" defaultValue="Ana" clearable />,
    );

    const field = container.querySelector('.cedar-input-field');
    const control = container.querySelector('.cedar-input-control');
    const input = screen.getByLabelText('Nombre completo');
    const label = container.querySelector('.cedar-input-label--floating');

    expect(field).toHaveAttribute('data-variant', 'floating');
    expect(field).toHaveClass('cedar-input-field--floating');
    expect(control).toHaveAttribute('data-variant', 'floating');
    expect(control).toHaveClass('cedar-input-control--floating');
    expect(label).not.toBeNull();
    expect(control?.contains(label)).toBe(true);
    expect(input).toHaveValue('Ana');

    rerender(
      <Input
        variant="floating"
        label="Nombre completo"
        error="Campo obligatorio"
        errorShakeKey={1}
      />,
    );
    expect(control).toHaveClass('cedar-shake');
    expect(screen.getByRole('alert')).toHaveTextContent('Campo obligatorio');
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });
});
