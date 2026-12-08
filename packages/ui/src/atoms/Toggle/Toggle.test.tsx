import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Toggle } from './Toggle';

describe('Toggle', () => {
  it('renders an accessible native switch linked to label and description', () => {
    const handleCheckedChange = vi.fn();
    const { container } = render(
      <Toggle
        label="Planear con IA"
        description="Propone tareas y eventos al guardar"
        accent="cedar"
        onCheckedChange={handleCheckedChange}
      />,
    );

    const switchEl = screen.getByRole('switch', { name: 'Planear con IA' });
    const description = screen.getByText('Propone tareas y eventos al guardar');
    const thumbEl = container.querySelector('.cedar-toggle-thumb');

    expect(switchEl.tagName).toBe('BUTTON');
    expect(switchEl).toHaveAttribute('type', 'button');
    expect(switchEl).toHaveAttribute('aria-checked', 'false');
    expect(switchEl).toHaveAttribute('data-state', 'unchecked');
    expect(switchEl).toHaveAttribute('data-accent', 'cedar');
    expect(switchEl).toHaveAttribute('aria-describedby', description.id);
    expect(thumbEl).toHaveAttribute('data-state', 'unchecked');

    fireEvent.click(switchEl);

    expect(switchEl).toHaveAttribute('aria-checked', 'true');
    expect(switchEl).toHaveAttribute('data-state', 'checked');
    expect(thumbEl).toHaveAttribute('data-state', 'checked');
    expect(handleCheckedChange).toHaveBeenCalledWith(true);
  });

  it('toggles when clicking the associated label', () => {
    const handleCheckedChange = vi.fn();
    render(<Toggle label="Sincronizar calendario" onCheckedChange={handleCheckedChange} />);

    fireEvent.click(screen.getByText('Sincronizar calendario'));

    expect(screen.getByRole('switch', { name: 'Sincronizar calendario' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(handleCheckedChange).toHaveBeenCalledWith(true);
  });

  it('supports controlled state, neutral accent default, and ref forwarding', () => {
    const ref = createRef<HTMLButtonElement>();
    const handleCheckedChange = vi.fn();
    const { rerender } = render(
      <Toggle
        ref={ref}
        label="Alertas discretas"
        checked={false}
        onCheckedChange={handleCheckedChange}
      />,
    );

    const switchEl = screen.getByRole('switch', { name: 'Alertas discretas' });
    expect(ref.current).toBe(switchEl);
    expect(switchEl).toHaveAttribute('data-accent', 'neutral');

    fireEvent.click(switchEl);
    expect(handleCheckedChange).toHaveBeenCalledWith(true);
    expect(switchEl).toHaveAttribute('aria-checked', 'false');

    rerender(
      <Toggle
        ref={ref}
        label="Alertas discretas"
        checked={true}
        onCheckedChange={handleCheckedChange}
      />,
    );

    expect(switchEl).toHaveAttribute('aria-checked', 'true');
  });

  it('respects disabled state and labelPosition="start"', () => {
    const handleCheckedChange = vi.fn();
    const { container } = render(
      <Toggle
        label="Planear con IA"
        accent="cedar"
        labelPosition="start"
        disabled
        defaultChecked
        onCheckedChange={handleCheckedChange}
      />,
    );

    const switchEl = screen.getByRole('switch', { name: 'Planear con IA' });
    expect(switchEl).toBeDisabled();
    expect(switchEl).toHaveAttribute('aria-checked', 'true');
    expect(switchEl).toHaveAttribute('data-disabled', '');
    expect(container.querySelector('.cedar-toggle-thumb')).toHaveAttribute('data-disabled', '');
    expect(container.querySelector('.cedar-toggle')).toHaveAttribute(
      'data-label-position',
      'start',
    );

    fireEvent.click(switchEl);
    expect(handleCheckedChange).not.toHaveBeenCalled();
  });

  it('supports standalone aria-label without visible label text', () => {
    const handleCheckedChange = vi.fn();
    render(<Toggle aria-label="Activar modo compacto" onCheckedChange={handleCheckedChange} />);

    const switchEl = screen.getByRole('switch', { name: 'Activar modo compacto' });
    switchEl.focus();
    expect(document.activeElement).toBe(switchEl);

    fireEvent.click(switchEl);
    expect(switchEl).toHaveAttribute('aria-checked', 'true');
    expect(handleCheckedChange).toHaveBeenCalledWith(true);
  });

  it('syncs optional hidden checkbox input for form submission when name is provided', () => {
    const { container } = render(
      <form>
        <Toggle
          label="Resumen matutino"
          name="morningDigest"
          value="enabled"
          required
          defaultChecked={false}
        />
      </form>,
    );

    const form = container.querySelector('form') as HTMLFormElement;
    const switchEl = screen.getByRole('switch', { name: 'Resumen matutino' });
    const hiddenInput = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"][name="morningDigest"]',
    );

    expect(switchEl).toHaveAttribute('aria-required', 'true');
    expect(hiddenInput).not.toBeNull();
    expect(hiddenInput).toHaveAttribute('aria-hidden', 'true');
    expect(hiddenInput).toHaveAttribute('tabindex', '-1');
    expect(hiddenInput?.checked).toBe(false);
    expect(new FormData(form).get('morningDigest')).toBeNull();

    fireEvent.click(switchEl);

    expect(hiddenInput?.checked).toBe(true);
    expect(new FormData(form).get('morningDigest')).toBe('enabled');
  });

  it('honors onClick preventDefault without toggling state', () => {
    const handleCheckedChange = vi.fn();
    render(
      <Toggle
        label="Bloqueo personalizado"
        onClick={(event) => event.preventDefault()}
        onCheckedChange={handleCheckedChange}
      />,
    );

    const switchEl = screen.getByRole('switch', { name: 'Bloqueo personalizado' });
    fireEvent.click(switchEl);

    expect(switchEl).toHaveAttribute('aria-checked', 'false');
    expect(handleCheckedChange).not.toHaveBeenCalled();
  });
});
