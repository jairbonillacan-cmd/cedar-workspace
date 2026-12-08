import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { type ReactNode, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskDetailModal } from '../src/features/notes/TaskDetailModal';
import type { WorkspaceTaskItem } from '../src/features/notes/useWorkspaceTasks';
import { useInertBackground } from '../src/lib/modal-inert';
import { RouterProvider, useRouter } from '../src/lib/router';

function makeTask(overrides: Partial<WorkspaceTaskItem> = {}): WorkspaceTaskItem {
  const now = '2026-12-08T10:00:00.000Z';
  return {
    id: 'task-modal-1',
    noteId: null,
    title: 'Revisar accesibilidad del modal',
    description: 'Confirmar inert y alertdialog',
    notes: null,
    status: 'pending',
    priority: 'high',
    tag: 'Personal',
    dueLabel: 'Hoy',
    dueTime: '14:00',
    archived: false,
    sourceQuote: null,
    subtasks: [{ id: 'sub-1', title: 'Verificar foco', completed: false }],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('TaskDetailModal accessibility hardening & quick-postpone', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('ignores Escape during IME composition (isComposing / keyCode 229) on desktop', () => {
    const onClose = vi.fn();

    render(
      <TaskDetailModal
        task={makeTask()}
        locale="es"
        onClose={onClose}
        onUpdateTask={vi.fn()}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    expect(screen.getByTestId('task-detail-modal')).toBeInTheDocument();

    // IME Escape must NOT close the modal
    fireEvent.keyDown(window, { key: 'Escape', isComposing: true });
    fireEvent.keyDown(window, { key: 'Escape', keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();

    // Non-composing Escape closes cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders inline delete/archive confirmation with role="alertdialog", moves focus to Cancel, and restores focus on cancel/Escape', () => {
    render(
      <TaskDetailModal
        task={makeTask()}
        locale="es"
        onClose={vi.fn()}
        onUpdateTask={vi.fn()}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    const inspector = screen.getByTestId('task-detail-modal');
    const deleteTrigger = within(inspector).getByRole('button', { name: 'Eliminar tarea' });
    deleteTrigger.focus();
    fireEvent.click(deleteTrigger);

    const alertDialog = within(inspector).getByRole('alertdialog');
    expect(alertDialog).toHaveAttribute('aria-modal', 'true');
    expect(alertDialog).toHaveAttribute('aria-labelledby');
    const titleId = alertDialog.getAttribute('aria-labelledby') as string;
    expect(document.getElementById(titleId)).toHaveTextContent('Eliminar tarea');

    // Initial focus moves into the Cancel button inside the alertdialog
    const cancelBtn = within(alertDialog).getByRole('button', { name: 'Cancelar' });
    expect(document.activeElement).toBe(cancelBtn);

    // Clicking Cancel dismisses alertdialog and restores focus to the Delete trigger button
    fireEvent.click(cancelBtn);
    expect(within(inspector).queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(
      within(inspector).getByRole('button', { name: 'Eliminar tarea' }),
    );

    // Re-open archive confirmation and cancel via Escape -> restores focus to Archive trigger button
    const archiveTrigger = within(inspector).getByRole('button', { name: 'Archivar tarea' });
    fireEvent.click(archiveTrigger);
    expect(within(inspector).getByRole('alertdialog')).toHaveAttribute('aria-modal', 'true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(within(inspector).queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(
      within(inspector).getByRole('button', { name: 'Archivar tarea' }),
    );
  });

  it('prefixes status, priority, and tag chip aria-labels with field context in Spanish and English', () => {
    const { rerender } = render(
      <TaskDetailModal
        task={makeTask({ status: 'pending', priority: 'high', tag: 'Personal' })}
        locale="es"
        onClose={vi.fn()}
        onUpdateTask={vi.fn()}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    const inspectorEs = screen.getByTestId('task-detail-modal');
    expect(
      within(inspectorEs).getByRole('button', { name: 'Estado: Pendiente' }),
    ).toBeInTheDocument();
    expect(
      within(inspectorEs).getByRole('button', { name: 'Prioridad: Alta' }),
    ).toBeInTheDocument();
    expect(
      within(inspectorEs).getByRole('button', { name: 'Etiqueta: Personal' }),
    ).toBeInTheDocument();

    // Unset priority & tag still include field prefixes
    rerender(
      <TaskDetailModal
        task={makeTask({ status: 'in_progress', priority: null, tag: null })}
        locale="en"
        onClose={vi.fn()}
        onUpdateTask={vi.fn()}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    const inspectorEn = screen.getByTestId('task-detail-modal');
    expect(
      within(inspectorEn).getByRole('button', { name: 'Status: In progress' }),
    ).toBeInTheDocument();
    expect(
      within(inspectorEn).getByRole('button', { name: 'Priority: No priority' }),
    ).toBeInTheDocument();
    expect(within(inspectorEn).getByRole('button', { name: 'Tag: No tag' })).toBeInTheDocument();
  });

  it('applies ref-counted inert + aria-hidden="true" to background siblings and restores cleanly across nested/sequential modals', () => {
    const bgSibling = document.createElement('main');
    bgSibling.id = 'app-bg-sibling';
    bgSibling.textContent = 'Contenido de fondo';
    document.body.appendChild(bgSibling);

    const preInertSibling = document.createElement('aside');
    preInertSibling.setAttribute('inert', '');
    preInertSibling.setAttribute('aria-hidden', 'true');
    document.body.appendChild(preInertSibling);

    const first = render(
      <TaskDetailModal
        task={makeTask({ id: 'modal-a' })}
        locale="es"
        onClose={vi.fn()}
        onUpdateTask={vi.fn()}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    expect(bgSibling).toHaveAttribute('inert');
    expect(bgSibling).toHaveAttribute('aria-hidden', 'true');
    expect(bgSibling).toHaveAttribute('data-cedar-inert-count', '1');

    // Open a second simultaneous modal -> ref count increments to 2
    const second = render(
      <TaskDetailModal
        task={makeTask({ id: 'modal-b' })}
        locale="es"
        onClose={vi.fn()}
        onUpdateTask={vi.fn()}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    expect(bgSibling).toHaveAttribute('data-cedar-inert-count', '2');

    // Closing the second modal decrements to 1 -> background stays inert while first is open
    second.rerender(
      <TaskDetailModal
        task={null}
        locale="es"
        onClose={vi.fn()}
        onUpdateTask={vi.fn()}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );
    expect(bgSibling).toHaveAttribute('data-cedar-inert-count', '1');
    expect(bgSibling).toHaveAttribute('inert');
    expect(bgSibling).toHaveAttribute('aria-hidden', 'true');

    // Closing the first modal decrements to 0 -> background restored, pre-existing inert sibling preserved
    first.rerender(
      <TaskDetailModal
        task={null}
        locale="es"
        onClose={vi.fn()}
        onUpdateTask={vi.fn()}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );
    expect(bgSibling).not.toHaveAttribute('data-cedar-inert-count');
    expect(bgSibling).not.toHaveAttribute('inert');
    expect(bgSibling).not.toHaveAttribute('aria-hidden');
    expect(preInertSibling).toHaveAttribute('inert');
    expect(preInertSibling).toHaveAttribute('aria-hidden', 'true');

    // Sequential re-open & unmount restores cleanly
    first.rerender(
      <TaskDetailModal
        task={makeTask({ id: 'modal-c' })}
        locale="es"
        onClose={vi.fn()}
        onUpdateTask={vi.fn()}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );
    expect(bgSibling).toHaveAttribute('data-cedar-inert-count', '1');
    first.unmount();
    expect(bgSibling).not.toHaveAttribute('inert');
    expect(bgSibling).not.toHaveAttribute('aria-hidden');
  });

  it('provides 1-click Quick-Postpone presets inside TaskDetailModal', async () => {
    const onUpdateTask = vi.fn();

    render(
      <TaskDetailModal
        task={makeTask({ id: 'task-modal-postpone' })}
        locale="es"
        onClose={vi.fn()}
        onUpdateTask={onUpdateTask}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    const inspector = screen.getByTestId('task-detail-modal');
    const postponeChip = within(inspector).getByRole('button', { name: 'Posponer entrega' });
    fireEvent.keyDown(postponeChip, { key: 'Enter' });

    const tomorrowItem = await screen.findByRole('menuitem', { name: /Mañana/ });
    fireEvent.click(tomorrowItem);

    expect(onUpdateTask).toHaveBeenCalledWith('task-modal-postpone', {
      dueLabel: 'Mañana',
      dueTime: '09:00',
    });

    // Also test Next week preset via onPostponeTask callback
    cleanup();
    const onPostponeTask = vi.fn();
    render(
      <TaskDetailModal
        task={makeTask({ id: 'task-modal-postpone-en' })}
        locale="en"
        onClose={vi.fn()}
        onUpdateTask={vi.fn()}
        onPostponeTask={onPostponeTask}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    const inspectorEn = screen.getByTestId('task-detail-modal');
    fireEvent.keyDown(within(inspectorEn).getByRole('button', { name: 'Postpone due date' }), {
      key: 'Enter',
    });
    const nextWeekItem = await screen.findByRole('menuitem', { name: /Next week/ });
    fireEvent.click(nextWeekItem);

    expect(onPostponeTask).toHaveBeenCalledTimes(1);
    expect(onPostponeTask.mock.calls[0]?.[1]).toBe('next_week');
    expect(onPostponeTask.mock.calls[0]?.[2]?.dueTime).toBe('09:00');
  });

  it('renders source-note provenance card with quote and navigates to /notes?note=<id> while closing modal', () => {
    const onClose = vi.fn();

    function LocationProbe(): ReactNode {
      const router = useRouter();
      return (
        <span data-testid="modal-router-loc">
          {router.pathname}
          {router.search}
        </span>
      );
    }

    const { rerender } = render(
      <RouterProvider initialUrl="/tasks">
        <TaskDetailModal
          task={makeTask({
            id: 'task-with-note',
            noteId: 'note-origin/42',
            sourceQuote: 'Enviar contrato revisado antes del jueves',
          })}
          locale="es"
          onClose={onClose}
          onUpdateTask={vi.fn()}
          onToggleSubtask={vi.fn()}
          onAddSubtask={vi.fn()}
          onArchiveTask={vi.fn()}
          onDeleteTask={vi.fn()}
        />
        <LocationProbe />
      </RouterProvider>,
    );

    const sourceCard = screen.getByTestId('task-detail-source-note');
    expect(within(sourceCard).getByText('Nota de origen')).toBeInTheDocument();
    expect(
      within(sourceCard).getByText(/Enviar contrato revisado antes del jueves/),
    ).toBeInTheDocument();

    const link = within(sourceCard).getByRole('link', { name: /Ver nota de origen/i });
    expect(link).toHaveAttribute('href', '/notes?note=note-origin%2F42');

    fireEvent.click(link);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('modal-router-loc')).toHaveTextContent(
      '/notes?note=note-origin%2F42',
    );

    // When task.noteId is null, the provenance card is not rendered
    rerender(
      <RouterProvider initialUrl="/tasks">
        <TaskDetailModal
          task={makeTask({ id: 'task-no-note', noteId: null, sourceQuote: null })}
          locale="en"
          onClose={vi.fn()}
          onUpdateTask={vi.fn()}
          onToggleSubtask={vi.fn()}
          onAddSubtask={vi.fn()}
          onArchiveTask={vi.fn()}
          onDeleteTask={vi.fn()}
        />
        <LocationProbe />
      </RouterProvider>,
    );
    expect(screen.queryByTestId('task-detail-source-note')).not.toBeInTheDocument();
  });

  it('unifies background inert locking with useInertBackground across overlapping overlays without legacy attribute collisions', () => {
    const bgSibling = document.createElement('main');
    bgSibling.id = 'shared-bg';
    document.body.appendChild(bgSibling);

    const radixPortal = document.createElement('div');
    radixPortal.setAttribute('data-radix-portal', '');
    document.body.appendChild(radixPortal);

    function PeerModal({ active }: { readonly active: boolean }): ReactNode {
      const ref = useRef<HTMLDivElement | null>(null);
      useInertBackground(active, ref);
      return active ? <div ref={ref} data-testid="peer-modal" /> : null;
    }

    const peer = render(<PeerModal active />);
    expect(bgSibling).toHaveAttribute('data-cedar-inert-count', '1');
    expect(bgSibling).not.toHaveAttribute('data-cedar-prev-inert');
    expect(radixPortal).not.toHaveAttribute('inert');

    const modal = render(
      <TaskDetailModal
        task={makeTask({ id: 'task-inert-shared' })}
        locale="es"
        onClose={vi.fn()}
        onUpdateTask={vi.fn()}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    expect(bgSibling).toHaveAttribute('data-cedar-inert-count', '2');
    expect(bgSibling).not.toHaveAttribute('data-cedar-prev-inert');
    expect(bgSibling).not.toHaveAttribute('data-cedar-prev-aria-hidden');
    expect(radixPortal).not.toHaveAttribute('inert');

    // Close peer first (out-of-order close), then close TaskDetailModal -> restores cleanly
    peer.rerender(<PeerModal active={false} />);
    expect(bgSibling).toHaveAttribute('data-cedar-inert-count', '1');
    expect(bgSibling).toHaveAttribute('inert');

    modal.unmount();
    expect(bgSibling).not.toHaveAttribute('data-cedar-inert-count');
    expect(bgSibling).not.toHaveAttribute('inert');
    expect(bgSibling).not.toHaveAttribute('aria-hidden');
  });

  it('provides accessible ArrowUp/ArrowDown subtask reordering controls updating subtask order cleanly', () => {
    const onUpdateTask = vi.fn();
    const onReorderSubtasks = vi.fn();
    const subtasks = [
      { id: 'sub-a', title: 'Paso uno', completed: false },
      { id: 'sub-b', title: 'Paso dos', completed: true },
      { id: 'sub-c', title: 'Paso tres', completed: false },
    ];

    const { rerender } = render(
      <TaskDetailModal
        task={makeTask({ id: 'task-reorder', subtasks })}
        locale="es"
        onClose={vi.fn()}
        onUpdateTask={onUpdateTask}
        onReorderSubtasks={onReorderSubtasks}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    const inspector = screen.getByTestId('task-detail-modal');
    const upFirst = within(inspector).getByRole('button', {
      name: 'Mover subtarea arriba: Paso uno',
    });
    const downFirst = within(inspector).getByRole('button', {
      name: 'Mover subtarea abajo: Paso uno',
    });
    const upSecond = within(inspector).getByRole('button', {
      name: 'Mover subtarea arriba: Paso dos',
    });
    const downLast = within(inspector).getByRole('button', {
      name: 'Mover subtarea abajo: Paso tres',
    });

    expect(upFirst).toBeDisabled();
    expect(downFirst).not.toBeDisabled();
    expect(upSecond).not.toBeDisabled();
    expect(downLast).toBeDisabled();

    // Move second subtask up -> [sub-b, sub-a, sub-c]
    fireEvent.click(upSecond);
    expect(onReorderSubtasks).toHaveBeenCalledWith('task-reorder', [
      subtasks[1],
      subtasks[0],
      subtasks[2],
    ]);

    // When onReorderSubtasks is omitted, falls back cleanly to onUpdateTask({ subtasks })
    rerender(
      <TaskDetailModal
        task={makeTask({ id: 'task-reorder', subtasks })}
        locale="en"
        onClose={vi.fn()}
        onUpdateTask={onUpdateTask}
        onToggleSubtask={vi.fn()}
        onAddSubtask={vi.fn()}
        onArchiveTask={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );

    const moveFirstDownEn = within(screen.getByTestId('task-detail-modal')).getByRole('button', {
      name: 'Move subtask down: Paso uno',
    });
    fireEvent.click(moveFirstDownEn);
    expect(onUpdateTask).toHaveBeenCalledWith('task-reorder', {
      subtasks: [subtasks[1], subtasks[0], subtasks[2]],
    });
  });
});
