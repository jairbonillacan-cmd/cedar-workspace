import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppearancePopover } from '../src/components/AppearancePopover';
import { OptionsMenu } from '../src/components/OptionsMenu';
import { AuthProvider } from '../src/lib/auth-context';
import { ClientsProvider } from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import { RouterProvider } from '../src/lib/router';
import { ThemeProvider, applyThemeToDocument } from '../src/lib/theme';

function renderWithProviders(ui: React.ReactNode) {
  return render(
    <ThemeProvider>
      <I18nProvider>
        <ClientsProvider>
          <AuthProvider>
            <RouterProvider initialUrl="/notes">{ui}</RouterProvider>
          </AuthProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>,
  );
}

describe('UX, A11y & Mobile-Native Regressions', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.dataset.theme = 'light';
    delete document.documentElement.dataset.reduceMotion;
  });

  it('syncs both theme-color and apple-mobile-web-app-status-bar-style meta tags when switching theme', () => {
    applyThemeToDocument('dark', 'dark');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(
      '#000000',
    );
    expect(
      document
        .querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
        ?.getAttribute('content'),
    ).toBe('black-translucent');

    applyThemeToDocument('light', 'light');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(
      '#fbf9fc',
    );
    expect(
      document
        .querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
        ?.getAttribute('content'),
    ).toBe('default');
  });

  it('dismisses AppearancePopover reliably on Escape even immediately after switching themes', async () => {
    const onOpenChange = vi.fn();

    renderWithProviders(
      <AppearancePopover
        open
        onOpenChange={onOpenChange}
        anchor={<button type="button">Opciones</button>}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: /apariencia/i });
    expect(dialog).toBeInTheDocument();

    // Switch theme inside SegmentedTabs (radiogroup mode), then immediately press Escape on window
    const darkRadio = screen.getByRole('radio', { name: /oscuro/i });
    fireEvent.click(darkRadio);

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it('supports WAI-ARIA ArrowDown / ArrowUp / Home / End navigation in OptionsMenu', () => {
    renderWithProviders(
      <OptionsMenu
        open
        onOpenChange={vi.fn()}
        onOpenAppearance={vi.fn()}
        trigger={<button type="button">Opciones</button>}
      />,
    );

    const menu = screen.getByRole('menu');
    const items = screen.getAllByRole('menuitem');
    expect(items.length).toBeGreaterThanOrEqual(4);

    items[0]?.focus();
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);

    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(items[items.length - 1]);

    fireEvent.keyDown(menu, { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[items.length - 1]);
  });
});
