import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ToastItem, ToastStack, useToastQueue } from './ToastStack';

function QueueHarness() {
  const { toasts, push, dismiss, clear } = useToastQueue({ defaultDuration: 3000 });

  return (
    <div>
      <button
        type="button"
        onClick={() =>
          push({
            title: 'Tarea archivada',
            description: 'Puedes deshacer esta acción',
            tone: 'neutral',
            action: {
              label: 'Deshacer',
              onClick: () => undefined,
            },
          })
        }
      >
        Agregar neutro
      </button>
      <button
        type="button"
        onClick={() =>
          push({
            title: 'Fallo de red',
            tone: 'danger',
            duration: null,
          })
        }
      >
        Agregar error
      </button>
      <button type="button" onClick={clear}>
        Limpiar
      </button>
      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}

describe('ToastStack', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders polite status toasts and assertive alert toasts for danger tone', () => {
    const toasts: readonly ToastItem[] = [
      { id: 't1', title: 'Nota guardada', tone: 'success', duration: null },
      { id: 't2', title: 'Sin conexión', tone: 'danger', duration: null },
    ];

    render(<ToastStack toasts={toasts} onDismiss={vi.fn()} />);

    const region = screen.getByRole('region', { name: 'Notificaciones' });
    expect(region).toBeInTheDocument();

    const statusToast = screen.getByRole('status');
    expect(statusToast).toHaveAttribute('aria-live', 'polite');
    expect(statusToast).toHaveAttribute('data-tone', 'success');
    expect(statusToast).toHaveTextContent('Nota guardada');

    const alertToast = screen.getByRole('alert');
    expect(alertToast).toHaveAttribute('aria-live', 'assertive');
    expect(alertToast).toHaveAttribute('data-tone', 'danger');
    expect(alertToast).toHaveTextContent('Sin conexión');
  });

  it('invokes action callback and dismisses when action button is clicked', () => {
    const onUndo = vi.fn();
    const onDismiss = vi.fn();

    render(
      <ToastStack
        toasts={[
          {
            id: 'undo-1',
            title: 'Nota movida a papelera',
            tone: 'neutral',
            duration: null,
            action: { label: 'Deshacer', onClick: onUndo },
          },
        ]}
        onDismiss={onDismiss}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith('undo-1');
  });

  it('auto-dismisses after duration and pauses timer on hover and focus', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();

    render(
      <ToastStack
        toasts={[{ id: 'auto-1', title: 'Sincronizado', tone: 'success', duration: 2000 }]}
        onDismiss={onDismiss}
      />,
    );

    const toast = screen.getByRole('status');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(onDismiss).not.toHaveBeenCalled();

    // Pause on hover
    fireEvent.mouseEnter(toast);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(onDismiss).not.toHaveBeenCalled();

    // Resume on mouse leave; ~1000ms remains
    fireEvent.mouseLeave(toast);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(onDismiss).not.toHaveBeenCalled();

    // Pause on focus inside toast
    const closeBtn = screen.getByRole('button', { name: 'Cerrar notificación' });
    fireEvent.focus(closeBtn);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(onDismiss).not.toHaveBeenCalled();

    // Resume on blur out of stack
    fireEvent.blur(closeBtn, { relatedTarget: document.body });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(onDismiss).toHaveBeenCalledWith('auto-1');
  });

  it('manages queue items cleanly via useToastQueue', () => {
    vi.useFakeTimers();
    render(<QueueHarness />);

    fireEvent.click(screen.getByRole('button', { name: 'Agregar neutro' }));
    fireEvent.click(screen.getByRole('button', { name: 'Agregar error' }));

    expect(screen.getByText('Tarea archivada')).toBeInTheDocument();
    expect(screen.getByText('Fallo de red')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });

    // Auto-dismissed toast is gone after timer + exit animation, persistent danger remains
    expect(screen.queryByText('Tarea archivada')).not.toBeInTheDocument();
    expect(screen.getByText('Fallo de red')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Limpiar' }));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.queryByText('Fallo de red')).not.toBeInTheDocument();
  });

  it('caps visible toasts by maxVisible and shifts focus to remaining toast on manual dismiss', () => {
    const onDismiss = vi.fn();
    const toasts: readonly ToastItem[] = [
      { id: 't1', title: 'Primero', duration: null },
      { id: 't2', title: 'Segundo', duration: null },
      { id: 't3', title: 'Tercero', duration: null },
    ];

    render(<ToastStack toasts={toasts} maxVisible={2} onDismiss={onDismiss} />);

    expect(screen.queryByText('Primero')).not.toBeInTheDocument();
    expect(screen.getByText('Segundo')).toBeInTheDocument();
    expect(screen.getByText('Tercero')).toBeInTheDocument();

    const closeButtons = screen.getAllByRole('button', { name: 'Cerrar notificación' });
    expect(closeButtons).toHaveLength(2);
    const [firstClose, secondClose] = closeButtons;
    if (!firstClose || !secondClose) {
      throw new Error('Expected two close buttons');
    }

    firstClose.focus();
    fireEvent.click(firstClose);
    expect(onDismiss).toHaveBeenCalledWith('t2');
    expect(secondClose).toHaveFocus();
  });
});
