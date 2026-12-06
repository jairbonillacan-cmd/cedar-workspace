import { render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';
import { ThinkingStatus } from './ThinkingStatus';

describe('ThinkingStatus', () => {
  it('renders polite live region with shimmer text in thinking state', () => {
    render(<ThinkingStatus state="thinking" />);
    const status = screen.getByRole('status');

    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveAttribute('aria-atomic', 'true');
    expect(status).toHaveAttribute('data-state', 'thinking');

    const textEl = screen.getByText('Analizando nota…');
    expect(textEl).toHaveClass('cedar-shimmer-text');
    expect(textEl).toHaveAttribute('data-text', 'Analizando nota…');
  });

  it('renders reconciling state with matching shimmer data-text', () => {
    render(<ThinkingStatus state="reconciling" />);
    const textEl = screen.getByText('Reconciliando cambios…');

    expect(textEl).toHaveClass('cedar-shimmer-text');
    expect(textEl).toHaveAttribute('data-text', 'Reconciliando cambios…');
  });

  it('renders calm static done state without shimmer text', () => {
    render(<ThinkingStatus state="done" />);
    const status = screen.getByRole('status');
    const textEl = screen.getByText('Propuestas actualizadas');

    expect(status).toHaveAttribute('data-state', 'done');
    expect(textEl).not.toHaveClass('cedar-shimmer-text');
    expect(status.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('keeps an empty polite status container mounted in idle state and supports custom labels', () => {
    const { rerender } = render(<ThinkingStatus state="idle" />);
    const status = screen.getByRole('status');

    expect(status).toHaveAttribute('data-state', 'idle');
    expect(status).toHaveTextContent('');

    rerender(<ThinkingStatus state="thinking" labels={{ thinking: 'Extrayendo fechas…' }} />);
    const customEl = screen.getByText('Extrayendo fechas…');
    expect(customEl).toHaveAttribute('data-text', 'Extrayendo fechas…');

    rerender(<ThinkingStatus state="reconciling" label="Revisando agenda…" />);
    expect(screen.getByText('Revisando agenda…')).toBeInTheDocument();
  });

  it('forwards ref to the status output element', () => {
    const ref = createRef<HTMLOutputElement>();
    render(<ThinkingStatus ref={ref} state="thinking" />);
    expect(ref.current).toBeInstanceOf(HTMLOutputElement);
  });
});
