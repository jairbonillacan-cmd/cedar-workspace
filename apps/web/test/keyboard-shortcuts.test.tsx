import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeyboardShortcutsModal } from '../src/components/KeyboardShortcutsModal';
import { I18nProvider } from '../src/lib/i18n';

function renderShortcutsModal(locale: 'es' | 'en' = 'es') {
  return render(
    <I18nProvider initialLocale={locale}>
      <KeyboardShortcutsModal open onOpenChange={vi.fn()} />
    </I18nProvider>,
  );
}

describe('KeyboardShortcutsModal Tasks and Calendar shortcut sections', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('documents the dedicated Tareas section (N, 1/2/3, J/K, X) and Calendar nudge/resize shortcuts in Spanish', () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32');
    renderShortcutsModal('es');

    const modal = screen.getByTestId('keyboard-shortcuts-modal');

    // Dedicated Tareas section
    const tasksHeading = within(modal).getByRole('heading', { name: 'Tareas' });
    const tasksSection = tasksHeading.closest('section') as HTMLElement;
    expect(tasksSection).not.toBeNull();
    expect(within(tasksSection).getByText('Nueva tarea rápida')).toBeInTheDocument();
    expect(within(tasksSection).getByText('N')).toBeInTheDocument();
    expect(within(tasksSection).getByText('Lista / Tablero / En mente')).toBeInTheDocument();
    expect(within(tasksSection).getByText('1')).toBeInTheDocument();
    expect(within(tasksSection).getByText('2')).toBeInTheDocument();
    expect(within(tasksSection).getByText('3')).toBeInTheDocument();
    expect(within(tasksSection).getByText('Navegar tareas')).toBeInTheDocument();
    expect(within(tasksSection).getByText('J')).toBeInTheDocument();
    expect(within(tasksSection).getByText('K')).toBeInTheDocument();
    expect(within(tasksSection).getByText('Completar tarea seleccionada')).toBeInTheDocument();
    expect(within(tasksSection).getByText('X')).toBeInTheDocument();

    // Calendar section includes Alt+↑/↓, Alt+←/→, Shift+↑/↓
    const calHeading = within(modal).getByRole('heading', { name: 'Calendario' });
    const calSection = calHeading.closest('section') as HTMLElement;
    expect(within(calSection).getByText('Mover evento ±15 min')).toBeInTheDocument();
    expect(within(calSection).getByText('Mover evento ±1 día')).toBeInTheDocument();
    expect(within(calSection).getByText('Ajustar duración ±15 min')).toBeInTheDocument();
    expect(calSection.textContent).toContain('Alt+↑/↓');
    expect(calSection.textContent).toContain('Alt+←/→');
    expect(calSection.textContent).toContain('Shift+↑/↓');
  });

  it('localizes Tasks and Calendar nudge/resize shortcuts cleanly in English (including Apple symbols)', () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
    renderShortcutsModal('en');

    const modal = screen.getByTestId('keyboard-shortcuts-modal');

    const tasksHeading = within(modal).getByRole('heading', { name: 'Tasks' });
    const tasksSection = tasksHeading.closest('section') as HTMLElement;
    expect(within(tasksSection).getByText('Quick-add task')).toBeInTheDocument();
    expect(within(tasksSection).getByText('List / Board / In mind')).toBeInTheDocument();
    expect(within(tasksSection).getByText('Navigate tasks')).toBeInTheDocument();
    expect(within(tasksSection).getByText('Toggle selected task')).toBeInTheDocument();

    const calHeading = within(modal).getByRole('heading', { name: 'Calendar' });
    const calSection = calHeading.closest('section') as HTMLElement;
    expect(within(calSection).getByText('Move event ±15 min')).toBeInTheDocument();
    expect(within(calSection).getByText('Move event ±1 day')).toBeInTheDocument();
    expect(within(calSection).getByText('Resize duration ±15 min')).toBeInTheDocument();
    expect(calSection.textContent).toContain('⌥↑/↓');
    expect(calSection.textContent).toContain('⌥←/→');
    expect(calSection.textContent).toContain('⇧↑/↓');
  });
});
