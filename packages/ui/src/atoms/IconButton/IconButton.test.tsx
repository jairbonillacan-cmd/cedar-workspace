import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { IconButton } from './IconButton';

describe('IconButton', () => {
  it('renders an accessible button with required aria-label and hidden decorative icon', () => {
    render(
      <IconButton aria-label="Grabar voz">
        <svg data-testid="mic-svg" />
      </IconButton>,
    );

    const button = screen.getByRole('button', { name: 'Grabar voz' });
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveClass('cedar-icon-button', 'cedar-icon-button--ghost');
    expect(screen.getByTestId('mic-svg').parentElement).toHaveAttribute('aria-hidden', 'true');
  });

  it('supports icon prop, variants, sizes, and aria-pressed toggle', () => {
    render(
      <IconButton
        aria-label="Eliminar elemento"
        variant="danger"
        size="lg"
        aria-pressed={true}
        icon={<span data-testid="trash-icon" />}
      />,
    );

    const button = screen.getByRole('button', { name: 'Eliminar elemento' });
    expect(button).toHaveClass('cedar-icon-button--danger', 'cedar-icon-button--lg');
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('trash-icon')).toBeInTheDocument();
  });

  it('handles click, disabled, and loading states cleanly', () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <IconButton aria-label="Adjuntar" variant="secondary" onClick={onClick}>
        <span />
      </IconButton>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Adjuntar' }));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <IconButton aria-label="Adjuntar" variant="secondary" loading onClick={onClick}>
        <span />
      </IconButton>,
    );
    const loadingBtn = screen.getByRole('button', { name: 'Adjuntar' });
    expect(loadingBtn).toBeDisabled();
    expect(loadingBtn).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(loadingBtn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('forwards ref to the underlying button element', () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <IconButton ref={ref} aria-label="Buscar">
        <span />
      </IconButton>,
    );
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
  });

  it('requires aria-label at the TypeScript type level', () => {
    type HasRequiredAriaLabel = undefined extends Parameters<typeof IconButton>[0]['aria-label']
      ? false
      : true;
    const isRequired: HasRequiredAriaLabel = true;
    expect(isRequired).toBe(true);
  });

  it('supports optional shape and active props for circle-to-squircle morphing', () => {
    const { rerender } = render(
      <IconButton aria-label="Menú lateral" variant="secondary">
        <span />
      </IconButton>,
    );
    let button = screen.getByRole('button', { name: 'Menú lateral' });
    expect(button).toHaveAttribute('data-shape', 'squircle');
    expect(button).toHaveClass('cedar-icon-button--squircle');
    expect(button).not.toHaveAttribute('data-active');

    rerender(
      <IconButton aria-label="Menú lateral" variant="secondary" shape="circle" active>
        <span />
      </IconButton>,
    );
    button = screen.getByRole('button', { name: 'Menú lateral' });
    expect(button).toHaveAttribute('data-shape', 'circle');
    expect(button).toHaveAttribute('data-active', 'true');
    expect(button).toHaveClass('cedar-icon-button--circle', 'cedar-icon-button--active');
  });
});
