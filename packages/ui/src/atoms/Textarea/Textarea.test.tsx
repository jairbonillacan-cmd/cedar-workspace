import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Textarea } from './Textarea';

describe('Textarea', () => {
  it('links label, hint, error, and aria-invalid properly', () => {
    render(
      <Textarea
        label="Notas de seguimiento"
        hint="Visible en el historial"
        error="El campo no puede estar vacío"
      />,
    );

    const textarea = screen.getByLabelText('Notas de seguimiento');
    const hint = screen.getByText('Visible en el historial');
    const error = screen.getByRole('alert');

    expect(textarea).toHaveAttribute('aria-invalid', 'true');
    expect(textarea.getAttribute('aria-describedby')).toContain(error.id);
    expect(textarea.getAttribute('aria-describedby')).toContain(hint.id);
  });

  it('supports default and borderless variants cleanly', () => {
    const { container, rerender } = render(<Textarea aria-label="Editor" variant="default" />);
    expect(container.querySelector('.cedar-textarea-field')).toHaveAttribute(
      'data-variant',
      'default',
    );

    rerender(<Textarea aria-label="Editor" variant="borderless" />);
    expect(container.querySelector('.cedar-textarea-field')).toHaveAttribute(
      'data-variant',
      'borderless',
    );
    expect(container.querySelector('.cedar-textarea-control')).toHaveAttribute(
      'data-variant',
      'borderless',
    );
  });

  it('applies JS height fallback when autoGrow is enabled and CSS field-sizing is unsupported', () => {
    const originalCss = globalThis.CSS;
    vi.stubGlobal('CSS', {
      supports: () => false,
    });

    try {
      const ref = createRef<HTMLTextAreaElement>();
      render(<Textarea ref={ref} label="Nota" autoGrow />);
      const textarea = screen.getByLabelText('Nota') as HTMLTextAreaElement;

      Object.defineProperty(textarea, 'scrollHeight', {
        configurable: true,
        value: 144,
      });

      fireEvent.change(textarea, { target: { value: 'Línea 1\nLínea 2\nLínea 3\nLínea 4' } });

      expect(textarea.style.height).toBe('144px');
      expect(ref.current).toBe(textarea);
    } finally {
      vi.stubGlobal('CSS', originalCss);
    }
  });

  it('defers height sizing to CSS when field-sizing: content is supported', () => {
    const originalCss = globalThis.CSS;
    vi.stubGlobal('CSS', {
      supports: (prop: string, val: string) => prop === 'field-sizing' && val === 'content',
    });

    try {
      render(<Textarea label="Nota moderna" autoGrow />);
      const textarea = screen.getByLabelText('Nota moderna') as HTMLTextAreaElement;

      Object.defineProperty(textarea, 'scrollHeight', {
        configurable: true,
        value: 180,
      });

      fireEvent.change(textarea, { target: { value: 'Contenido largo' } });

      expect(textarea.style.height).toBe('');
    } finally {
      vi.stubGlobal('CSS', originalCss);
    }
  });

  it('triggers and replays .cedar-shake when error appears or errorShakeKey increments', () => {
    const { container, rerender } = render(<Textarea label="Detalle" errorShakeKey={0} />);
    const control = container.querySelector('.cedar-textarea-control');
    expect(control).not.toBeNull();
    expect(control).not.toHaveClass('cedar-shake');

    rerender(<Textarea label="Detalle" error="Resumen requerido" errorShakeKey={0} />);
    expect(control).toHaveClass('cedar-shake');

    if (control) {
      fireEvent.animationEnd(control);
    }
    expect(control).not.toHaveClass('cedar-shake');

    rerender(<Textarea label="Detalle" error="Resumen requerido" errorShakeKey={1} />);
    expect(control).toHaveClass('cedar-shake');
  });

  it('recomputes JS fallback height on controlled value updates and resets when autoGrow turns off', () => {
    const originalCss = globalThis.CSS;
    vi.stubGlobal('CSS', {
      supports: () => false,
    });

    try {
      const { rerender } = render(
        <Textarea label="Nota controlada" autoGrow value="Corto" onChange={() => undefined} />,
      );
      const textarea = screen.getByLabelText('Nota controlada') as HTMLTextAreaElement;

      Object.defineProperty(textarea, 'scrollHeight', {
        configurable: true,
        value: 210,
      });

      rerender(
        <Textarea
          label="Nota controlada"
          autoGrow
          value="Texto mucho más largo cargado desde sincronización"
          onChange={() => undefined}
        />,
      );
      expect(textarea.style.height).toBe('210px');

      rerender(
        <Textarea
          label="Nota controlada"
          autoGrow={false}
          value="Texto mucho más largo cargado desde sincronización"
          onChange={() => undefined}
        />,
      );
      expect(textarea.style.height).toBe('');
    } finally {
      vi.stubGlobal('CSS', originalCss);
    }
  });
});
