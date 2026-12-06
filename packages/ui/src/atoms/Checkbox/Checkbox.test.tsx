import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Checkbox } from './Checkbox';

describe('Checkbox', () => {
  it('toggles unchecked to checked in uncontrolled mode and calls onCheckedChange', () => {
    const handleCheckedChange = vi.fn();
    render(
      <Checkbox
        label="Revisar recordatorios"
        description="Aplica para notas activas"
        onCheckedChange={handleCheckedChange}
      />,
    );

    const checkbox = screen.getByRole('checkbox', { name: /Revisar recordatorios/i });
    const description = screen.getByText('Aplica para notas activas');

    expect(checkbox).not.toBeChecked();
    expect(checkbox).toHaveAttribute('aria-describedby', description.id);

    fireEvent.click(checkbox);

    expect(checkbox).toBeChecked();
    expect(handleCheckedChange).toHaveBeenCalledWith(true);
  });

  it('supports controlled mode and applies strikethroughOnChecked to label', () => {
    const handleCheckedChange = vi.fn();
    const { container, rerender } = render(
      <Checkbox
        label="Enviar factura mensual"
        checked={false}
        strikethroughOnChecked
        onCheckedChange={handleCheckedChange}
      />,
    );

    const checkbox = screen.getByRole('checkbox', { name: 'Enviar factura mensual' });
    const labelText = container.querySelector('.cedar-checkbox-label');
    expect(labelText).not.toHaveAttribute('data-strikethrough', 'true');

    fireEvent.click(checkbox);
    expect(handleCheckedChange).toHaveBeenCalledWith(true);
    expect(checkbox).not.toBeChecked();

    rerender(
      <Checkbox
        label="Enviar factura mensual"
        checked={true}
        strikethroughOnChecked
        onCheckedChange={handleCheckedChange}
      />,
    );

    expect(checkbox).toBeChecked();
    expect(labelText).toHaveAttribute('data-strikethrough', 'true');
    expect(container.querySelector('.cedar-checkbox-box')).toHaveAttribute('data-state', 'checked');
  });

  it('syncs DOM indeterminate property and aria-checked="mixed"', () => {
    const ref = createRef<HTMLInputElement>();
    const { container } = render(
      <Checkbox ref={ref} label="Seleccionar todas" indeterminate strikethroughOnChecked checked />,
    );

    const checkbox = screen.getByRole('checkbox', {
      name: 'Seleccionar todas',
    }) as HTMLInputElement;
    expect(ref.current).toBe(checkbox);
    expect(checkbox.indeterminate).toBe(true);
    expect(checkbox).toHaveAttribute('aria-checked', 'mixed');
    expect(container.querySelector('.cedar-checkbox-box')).toHaveAttribute(
      'data-state',
      'indeterminate',
    );
    expect(container.querySelector('.cedar-checkbox-label')).not.toHaveAttribute(
      'data-strikethrough',
      'true',
    );
  });

  it('renders SVG stroke-draw checkmark path and respects disabled state', () => {
    const handleCheckedChange = vi.fn();
    const { container } = render(
      <Checkbox
        aria-label="Tarea bloqueada"
        disabled
        defaultChecked
        onCheckedChange={handleCheckedChange}
      />,
    );

    const checkbox = screen.getByRole('checkbox', { name: 'Tarea bloqueada' });
    const checkPath = container.querySelector('svg path.cedar-check-draw');

    expect(checkbox).toBeDisabled();
    expect(checkbox).toBeChecked();
    expect(checkPath).not.toBeNull();
  });

  it('calibrates SVG stroke-dasharray length from getTotalLength and supports keyboard focus', () => {
    const originalGetTotalLength = SVGElement.prototype
      ? (SVGElement.prototype as unknown as { getTotalLength?: () => number }).getTotalLength
      : undefined;

    Object.defineProperty(SVGElement.prototype, 'getTotalLength', {
      configurable: true,
      value: () => 11.4,
    });

    try {
      const { container } = render(<Checkbox label="Confirmar asistencia" />);
      const checkbox = screen.getByRole('checkbox', { name: 'Confirmar asistencia' });
      const checkPath = container.querySelector('svg path.cedar-check-draw') as SVGPathElement;

      expect(checkPath.style.getPropertyValue('--cedar-check-len')).toBe('13');

      checkbox.focus();
      expect(document.activeElement).toBe(checkbox);
      expect(checkbox.getAttribute('type')).toBe('checkbox');
    } finally {
      if (originalGetTotalLength === undefined) {
        Reflect.deleteProperty(SVGElement.prototype, 'getTotalLength');
      } else {
        Object.defineProperty(SVGElement.prototype, 'getTotalLength', {
          configurable: true,
          value: originalGetTotalLength,
        });
      }
    }
  });
});
