import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BottomSheet } from './BottomSheet';

function createPointerEvent(
  type: string,
  clientY: number,
  options: { pointerId?: number; clientX?: number } = {},
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: options.clientX ?? 100,
    clientY,
  });
  Object.defineProperty(event, 'pointerId', { value: options.pointerId ?? 1 });
  return event;
}

describe('BottomSheet', () => {
  afterEach(() => {
    vi.useRealTimers();
    delete document.documentElement.dataset.reduceMotion;
  });

  it('opens from trigger with cedar-sheet-slide, drag handle, accessible title, and description', () => {
    render(
      <BottomSheet
        trigger={<button type="button">Abrir hoja</button>}
        title="Captura rápida"
        description="Elige cómo guardar este pensamiento."
      >
        <p>Contenido de la hoja</p>
      </BottomSheet>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Abrir hoja' }));

    const dialog = screen.getByRole('dialog', { name: 'Captura rápida' });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveClass('cedar-sheet-slide');
    expect(dialog).toHaveAccessibleDescription('Elige cómo guardar este pensamiento.');
    expect(dialog.querySelector('.cedar-sheet-handle')).toBeInTheDocument();
    expect(screen.getByText('Contenido de la hoja')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('dismisses on Escape key and notifies onOpenChange', () => {
    const onOpenChange = vi.fn();

    render(
      <BottomSheet
        open
        onOpenChange={onOpenChange}
        title="Filtros móviles"
        description="Filtra las tareas visibles."
      >
        <p>Opciones</p>
      </BottomSheet>,
    );

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('dismisses smoothly without snapping back when dragged downward past the threshold on the handle zone', () => {
    vi.useFakeTimers();
    const onOpenChange = vi.fn();

    render(
      <BottomSheet
        open
        onOpenChange={onOpenChange}
        title="Acciones rápidas"
        description="Arrastra hacia abajo para cerrar."
      >
        <p>Opciones rápidas</p>
      </BottomSheet>,
    );

    const dialog = screen.getByRole('dialog');
    const overlay = document.querySelector<HTMLElement>('.cedar-sheet-overlay');
    const handleZone = dialog.querySelector('.cedar-sheet-handle-zone');
    expect(handleZone).not.toBeNull();
    expect(overlay).not.toBeNull();
    if (!handleZone || !overlay) {
      throw new Error('Expected drag handle zone and overlay');
    }

    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 360,
      top: 200,
      bottom: 600,
      width: 360,
      height: 400,
      x: 0,
      y: 200,
      toJSON: () => ({}),
    });

    fireEvent(handleZone, createPointerEvent('pointerdown', 200, { pointerId: 1 }));
    expect(dialog).toHaveClass('cedar-sheet-content--dragging');

    fireEvent(handleZone, createPointerEvent('pointermove', 340, { pointerId: 1 }));
    expect(dialog.style.transform).toBe('translateY(140px)');
    // Overlay opacity links 1:1 to drag progress (1 - 140 / 400 = 0.65)
    expect(Number(overlay.style.opacity)).toBeCloseTo(0.65, 2);

    fireEvent(handleZone, createPointerEvent('pointerup', 340, { pointerId: 1 }));

    // Does NOT snap back to 0: smoothly transitions off-screen to 100%
    expect(dialog).toHaveClass('cedar-sheet-content--dismissing');
    expect(dialog.style.transform).toBe('translateY(100%)');
    expect(overlay.style.opacity).toBe('0');

    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(dialog.style.transform).toBe('translateY(100%)');
  });

  it('supports dragging from the sheet header while ignoring interactive close button presses', () => {
    vi.useFakeTimers();
    const onOpenChange = vi.fn();

    render(
      <BottomSheet
        open
        onOpenChange={onOpenChange}
        title="Opciones de nota"
        description="Arrastra desde el encabezado."
      >
        <p>Contenido</p>
      </BottomSheet>,
    );

    const dialog = screen.getByRole('dialog');
    const header = dialog.querySelector('.cedar-sheet-header');
    const closeBtn = screen.getByRole('button', { name: 'Cerrar' });
    expect(header).not.toBeNull();
    if (!header) {
      throw new Error('Expected sheet header');
    }

    // Interactive button inside header must not initiate drag
    fireEvent(closeBtn, createPointerEvent('pointerdown', 200, { pointerId: 10 }));
    expect(dialog).not.toHaveClass('cedar-sheet-content--dragging');
    fireEvent(closeBtn, createPointerEvent('pointerup', 200, { pointerId: 10 }));

    // Non-interactive header area drags 1:1 and dismisses
    fireEvent(header, createPointerEvent('pointerdown', 200, { pointerId: 11 }));
    expect(dialog).toHaveClass('cedar-sheet-content--dragging');
    fireEvent(header, createPointerEvent('pointermove', 320, { pointerId: 11 }));
    expect(dialog.style.transform).toBe('translateY(120px)');
    fireEvent(header, createPointerEvent('pointerup', 320, { pointerId: 11 }));

    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('dismisses on a slow drag followed by a brisk recent flick using instantaneous velocity', () => {
    vi.useFakeTimers();
    const onOpenChange = vi.fn();

    render(
      <BottomSheet open onOpenChange={onOpenChange} title="Flick" description="Prueba de flick.">
        <p>Contenido</p>
      </BottomSheet>,
    );

    const dialog = screen.getByRole('dialog');
    const handleZone = dialog.querySelector('.cedar-sheet-handle-zone');
    if (!handleZone) {
      throw new Error('Expected drag handle zone');
    }

    fireEvent(handleZone, createPointerEvent('pointerdown', 200, { pointerId: 3 }));
    // Slow initial pull: 40px over 600ms (average velocity far below threshold)
    act(() => {
      vi.advanceTimersByTime(600);
    });
    fireEvent(handleZone, createPointerEvent('pointermove', 240, { pointerId: 3 }));

    // Brisk flick: +32px in 40ms (0.8 px/ms >= 0.35), total 72px (< 96px distance threshold)
    act(() => {
      vi.advanceTimersByTime(40);
    });
    fireEvent(handleZone, createPointerEvent('pointermove', 272, { pointerId: 3 }));
    fireEvent(handleZone, createPointerEvent('pointerup', 272, { pointerId: 3 }));

    expect(dialog).toHaveClass('cedar-sheet-content--dismissing');
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('supports downward body pull-to-dismiss only when scrollTop is 0', () => {
    vi.useFakeTimers();
    const onOpenChange = vi.fn();

    render(
      <BottomSheet open onOpenChange={onOpenChange} title="Lista" description="Arrastra cuerpo.">
        <p>Elemento</p>
      </BottomSheet>,
    );

    const dialog = screen.getByRole('dialog');
    const body = dialog.querySelector<HTMLElement>('.cedar-sheet-body');
    if (!body) {
      throw new Error('Expected sheet body');
    }

    // When scrolled down (scrollTop > 0), downward pull must not drag sheet
    Object.defineProperty(body, 'scrollTop', { value: 40, writable: true, configurable: true });
    fireEvent(body, createPointerEvent('pointerdown', 200, { pointerId: 4 }));
    fireEvent(body, createPointerEvent('pointermove', 340, { pointerId: 4 }));
    expect(dialog).not.toHaveClass('cedar-sheet-content--dragging');
    fireEvent(body, createPointerEvent('pointerup', 340, { pointerId: 4 }));

    // When scrollTop === 0, downward pull drags and dismisses
    body.scrollTop = 0;
    fireEvent(body, createPointerEvent('pointerdown', 200, { pointerId: 5 }));
    fireEvent(body, createPointerEvent('pointermove', 340, { pointerId: 5 }));
    expect(dialog).toHaveClass('cedar-sheet-content--dragging');
    expect(dialog.style.transform).toBe('translateY(134px)');
    fireEvent(body, createPointerEvent('pointerup', 340, { pointerId: 5 }));

    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('snaps back when dragged downward below the dismiss threshold', () => {
    const onOpenChange = vi.fn();

    render(
      <BottomSheet open onOpenChange={onOpenChange} title="Acciones" description="Prueba snap.">
        <p>Contenido</p>
      </BottomSheet>,
    );

    const dialog = screen.getByRole('dialog');
    const handleZone = dialog.querySelector('.cedar-sheet-handle-zone');
    expect(handleZone).not.toBeNull();
    if (!handleZone) {
      throw new Error('Expected drag handle zone');
    }

    fireEvent(handleZone, createPointerEvent('pointerdown', 200, { pointerId: 2 }));
    expect(dialog).toHaveClass('cedar-sheet-content--dragging');
    fireEvent(handleZone, createPointerEvent('pointermove', 220, { pointerId: 2 }));
    expect(dialog.style.transform).toBe('translateY(20px)');
    fireEvent(handleZone, createPointerEvent('pointerup', 220, { pointerId: 2 }));

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(dialog).toHaveClass('cedar-sheet-content--snapping');
    expect(dialog.style.transform).toBe('translateY(0px)');
  });
});
