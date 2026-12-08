import {
  type AuthUser,
  type FetchLike,
  type InMindItem,
  type NotificationItem,
  createCedarApiClient,
} from '@cedar/api-client';
import type { CreditSummary } from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../src/components/AppShell';
import { NotificationsPopover, parseSafeDeepLink } from '../src/components/NotificationsPopover';
import {
  type WorkspaceInMindItem,
  readStoredInMindItems,
  writeStoredInMindItems,
} from '../src/features/notes/useInMindItems';
import { AuthProvider } from '../src/lib/auth-context';
import {
  ClientsProvider,
  LIVE_HINT_EVENT_NAME,
  createWebSyncEngine,
  resetWebClients,
} from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import { RouterProvider, useRouter } from '../src/lib/router';
import { ThemeProvider } from '../src/lib/theme';

if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverStub implements ResizeObserver {
    observe(): void {
      // No-op in jsdom test environment.
    }
    unobserve(): void {
      // No-op in jsdom test environment.
    }
    disconnect(): void {
      // No-op in jsdom test environment.
    }
  }
  globalThis.ResizeObserver = ResizeObserverStub;
}

const SAMPLE_USER: AuthUser = {
  id: 'user-elena',
  email: 'elena@example.com',
  name: 'Elena Ríos',
  emailVerified: true,
  image: null,
};

const SAMPLE_CREDITS: CreditSummary = {
  planCode: 'beta_free',
  periodYm: '2026-12',
  monthlyAllowance: 100,
  monthlyUsed: 4,
  monthlyRemaining: 96,
  topupBalance: 0,
  totalRemaining: 96,
  storageBytesUsed: 1024 * 1024,
  storageLimitBytes: 150 * 1024 * 1024,
  maxCalendars: 1,
  maxVoiceSecondsPerNote: 300,
  resetAt: '2027-01-01T00:00:00.000Z',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeInMindApiItem(id: string, overrides: Partial<InMindItem> = {}): InMindItem {
  const now = '2026-12-07T16:00:00.000Z';
  return {
    id,
    userId: SAMPLE_USER.id,
    title: 'Revisar propuesta de diseño',
    context: 'Idea anotada esta semana',
    status: 'active',
    nudgeIntervalDays: 3,
    nextNudgeAt: '2026-12-10T16:00:00.000Z',
    nudgeCount: 1,
    ignoredNudgeCount: 0,
    sourceNoteId: null,
    sourceQuote: null,
    version: 2,
    syncSeq: 12,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
  };
}

function makeNotification(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: 'notif-1',
    userId: SAMPLE_USER.id,
    kind: 'in_mind_nudge',
    entityType: 'in_mind',
    entityId: 'inmind-1',
    title: 'Llamar al dentista',
    body: 'Recordatorio suave de algo que dejaste en mente.',
    deepLink: '/inbox?nudge=inmind-1',
    readAt: null,
    dismissedAt: null,
    createdAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    ...overrides,
  };
}

function installMatchMediaMock(): void {
  const mql: MediaQueryList = {
    matches: false,
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  };

  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn(() => mql),
  });
}

function RouteProbe(): ReactNode {
  const { route, search } = useRouter();
  return (
    <>
      <span data-testid="current-route">{route}</span>
      <span data-testid="current-search">{search}</span>
    </>
  );
}

interface RenderPopoverOptions {
  readonly fetchImpl: FetchLike;
  readonly locale?: SupportedLocale;
  readonly initialUrl?: string;
  readonly children: ReactNode;
}

function renderWithProviders({
  fetchImpl,
  locale = 'es',
  initialUrl = '/notes',
  children,
}: RenderPopoverOptions) {
  const apiClient = createCedarApiClient({
    baseUrl: 'https://api.example.com',
    fetchImpl,
  });
  const syncEngine = createWebSyncEngine(apiClient, new InMemorySyncStorage());

  const result = render(
    <ThemeProvider initialMode="light">
      <I18nProvider initialLocale={locale}>
        <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
          <AuthProvider syncWebSocket={false}>
            <RouterProvider initialUrl={initialUrl}>
              <RouteProbe />
              {children}
            </RouterProvider>
          </AuthProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>,
  );

  return { ...result, apiClient, syncEngine };
}

describe('parseSafeDeepLink', () => {
  it('accepts safe relative in-app paths and rejects external or malformed URLs', () => {
    const taskLink = parseSafeDeepLink('/tasks?task=task-42#details');
    expect(taskLink?.to).toBe('/tasks');
    expect(taskLink?.query?.get('task')).toBe('task-42');
    expect(taskLink?.hash).toBe('#details');

    const inboxLink = parseSafeDeepLink('/inbox?nudge=inmind-1');
    expect(inboxLink?.to).toBe('/tasks');
    expect(inboxLink?.query?.get('view')).toBe('in_mind');
    expect(inboxLink?.query?.get('nudge')).toBe('inmind-1');

    expect(parseSafeDeepLink('https://evil.example/tasks')).toBeNull();
    expect(parseSafeDeepLink('//evil.example/tasks')).toBeNull();
    expect(parseSafeDeepLink('/\\evil.example/tasks')).toBeNull();
    expect(parseSafeDeepLink('javascript:alert(1)')).toBeNull();
    expect(parseSafeDeepLink('/unknown-route')).toBeNull();
    expect(parseSafeDeepLink(null)).toBeNull();
  });
});

describe('NotificationsPopover', () => {
  beforeEach(() => {
    window.localStorage.clear();
    installMatchMediaMock();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('shows unread indicator for authenticated notifications and executes Agendar hoy, Posponer 3 días, Listo, and Marcar leídas', async () => {
    let items: NotificationItem[] = [
      makeNotification({
        id: 'notif-nudge-1',
        entityId: 'inmind-1',
        title: 'Renovar pasaporte',
        body: 'Trámite pendiente del mes',
      }),
      makeNotification({
        id: 'notif-nudge-2',
        entityId: 'inmind-2',
        title: 'Revisar póliza anual',
        body: 'Comparar opciones',
      }),
      makeNotification({
        id: 'notif-nudge-3',
        entityId: 'inmind-3',
        title: 'Ordenar recibos fiscales',
        body: 'Carpeta de cierre',
      }),
      makeNotification({
        id: 'notif-exact-4',
        kind: 'exact',
        entityType: 'task',
        entityId: 'task-42',
        title: 'Enviar informe semanal',
        body: 'Vence hoy a las 17:00',
        deepLink: '/tasks?task=task-42',
      }),
    ];

    const calls = {
      list: 0,
      scheduleToday: [] as string[],
      snooze: [] as Array<{ readonly id: string; readonly days?: number }>,
      complete: [] as string[],
      markRead: [] as string[],
      markAllRead: 0,
    };

    const countUnread = () =>
      items.filter((n) => n.readAt === null && n.dismissedAt === null).length;

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-notif-1',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-08T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/notifications/read-all')) {
        calls.markAllRead += 1;
        const now = new Date().toISOString();
        items = items.map((entry) => (entry.readAt === null ? { ...entry, readAt: now } : entry));
        return jsonResponse({ updated: 4 });
      }
      const readMatch = /\/v1\/notifications\/([^/]+)\/read$/.exec(url);
      if (readMatch?.[1]) {
        const id = decodeURIComponent(readMatch[1]);
        calls.markRead.push(id);
        const now = new Date().toISOString();
        items = items.map((entry) => (entry.id === id ? { ...entry, readAt: now } : entry));
        const target =
          items.find((entry) => entry.id === id) ?? makeNotification({ id, readAt: now });
        return jsonResponse(target);
      }
      if (url.includes('/v1/notifications')) {
        calls.list += 1;
        return jsonResponse({
          items,
          unreadCount: countUnread(),
        });
      }
      const scheduleMatch = /\/v1\/in-mind\/([^/]+)\/schedule-today$/.exec(url);
      if (scheduleMatch?.[1]) {
        const id = decodeURIComponent(scheduleMatch[1]);
        calls.scheduleToday.push(id);
        const now = '2026-12-07T16:30:00.000Z';
        return jsonResponse({
          item: makeInMindApiItem(id, { status: 'scheduled' }),
          task: {
            id: `task-from-${id}`,
            userId: SAMPLE_USER.id,
            title: 'Renovar pasaporte',
            description: null,
            status: 'todo',
            priority: 'medium',
            dueAt: now,
            scheduledStartAt: null,
            scheduledEndAt: null,
            estimatedMinutes: null,
            sourceNoteId: null,
            sourceQuote: null,
            embeddedNote: null,
            sortOrder: 0,
            completedAt: null,
            version: 1,
            syncSeq: 15,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
          },
        });
      }
      const snoozeMatch = /\/v1\/in-mind\/([^/]+)\/snooze$/.exec(url);
      if (snoozeMatch?.[1]) {
        const id = decodeURIComponent(snoozeMatch[1]);
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { days?: number };
        calls.snooze.push({ id, days: parsedBody.days });
        return jsonResponse(makeInMindApiItem(id, { status: 'snoozed', nudgeIntervalDays: 3 }));
      }
      const completeMatch = /\/v1\/in-mind\/([^/]+)\/complete$/.exec(url);
      if (completeMatch?.[1]) {
        const id = decodeURIComponent(completeMatch[1]);
        calls.complete.push(id);
        return jsonResponse(makeInMindApiItem(id, { status: 'done' }));
      }
      return jsonResponse({ ok: true });
    };

    const syncHints: Array<Record<string, unknown>> = [];
    const hintListener = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown>>).detail;
      if (detail) {
        syncHints.push(detail);
      }
    };
    window.addEventListener(LIVE_HINT_EVENT_NAME, hintListener);

    try {
      renderWithProviders({
        fetchImpl,
        children: <NotificationsPopover />,
      });

      const trigger = screen.getByRole('button', { name: 'Notificaciones' });
      await waitFor(() => {
        expect(trigger).toHaveAttribute('data-has-unread', 'true');
        expect(trigger).toHaveAttribute('data-unread-count', '4');
        expect(screen.getByTestId('notifications-unread-dot')).toBeInTheDocument();
      });

      // Open popover
      fireEvent.click(trigger);

      const dialog = await screen.findByRole('dialog', { name: 'Notificaciones' });
      expect(within(dialog).getByText('Renovar pasaporte')).toBeInTheDocument();
      expect(within(dialog).getByText('Revisar póliza anual')).toBeInTheDocument();
      expect(within(dialog).getByText('Ordenar recibos fiscales')).toBeInTheDocument();
      expect(within(dialog).getByText('Enviar informe semanal')).toBeInTheDocument();

      // 1) Agendar hoy on first in_mind_nudge
      const firstCard = within(dialog).getByText('Renovar pasaporte').closest('li') as HTMLElement;
      fireEvent.click(within(firstCard).getByRole('button', { name: 'Agendar hoy' }));

      await waitFor(() => {
        expect(calls.scheduleToday).toEqual(['inmind-1']);
        expect(calls.markRead).toContain('notif-nudge-1');
        expect(trigger).toHaveAttribute('data-unread-count', '3');
      });
      expect(syncHints.some((h) => h.type === 'SYNC_HINT' && h.entityType === 'task')).toBe(true);

      // 2) Posponer 3 días on second in_mind_nudge
      const secondCard = within(dialog)
        .getByText('Revisar póliza anual')
        .closest('li') as HTMLElement;
      fireEvent.click(within(secondCard).getByRole('button', { name: 'Posponer 3 días' }));

      await waitFor(() => {
        expect(calls.snooze).toEqual([{ id: 'inmind-2', days: 3 }]);
        expect(calls.markRead).toContain('notif-nudge-2');
        expect(trigger).toHaveAttribute('data-unread-count', '2');
      });

      // 3) Listo on third in_mind_nudge
      const thirdCard = within(dialog)
        .getByText('Ordenar recibos fiscales')
        .closest('li') as HTMLElement;
      fireEvent.click(within(thirdCard).getByRole('button', { name: 'Listo' }));

      await waitFor(() => {
        expect(calls.complete).toEqual(['inmind-3']);
        expect(calls.markRead).toContain('notif-nudge-3');
        expect(trigger).toHaveAttribute('data-unread-count', '1');
      });

      // 4) Marcar leídas clears remaining unread count
      fireEvent.click(within(dialog).getByRole('button', { name: 'Marcar leídas' }));

      await waitFor(() => {
        expect(calls.markAllRead).toBe(1);
        expect(trigger).toHaveAttribute('data-unread-count', '0');
        expect(screen.queryByTestId('notifications-unread-dot')).not.toBeInTheDocument();
        expect(
          within(dialog).queryByRole('button', { name: 'Marcar leídas' }),
        ).not.toBeInTheDocument();
      });
    } finally {
      window.removeEventListener(LIVE_HINT_EVENT_NAME, hintListener);
    }
  });

  it('navigates on safe deepLink click, blocks unsafe deepLinks, and dismisses via X button', async () => {
    let items: NotificationItem[] = [
      makeNotification({
        id: 'notif-safe',
        kind: 'exact',
        entityType: 'task',
        entityId: 'task-99',
        title: 'Revisar entregas de la semana',
        body: 'Agenda de equipo',
        deepLink: '/tasks?task=task-99',
      }),
      makeNotification({
        id: 'notif-unsafe',
        kind: 'system',
        entityType: null,
        entityId: null,
        title: 'Aviso externo no seguro',
        body: 'No debe redirigir fuera de Cedar',
        deepLink: 'https://evil.example/phish',
      }),
    ];

    const dismissedIds: string[] = [];
    const readIds: string[] = [];

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-notif-2',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-08T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      const readMatch = /\/v1\/notifications\/([^/]+)\/read$/.exec(url);
      if (readMatch?.[1]) {
        const id = decodeURIComponent(readMatch[1]);
        readIds.push(id);
        const now = new Date().toISOString();
        items = items.map((entry) => (entry.id === id ? { ...entry, readAt: now } : entry));
        return jsonResponse(
          items.find((entry) => entry.id === id) ?? makeNotification({ id, readAt: now }),
        );
      }
      const dismissMatch = /\/v1\/notifications\/([^/]+)\/dismiss$/.exec(url);
      if (dismissMatch?.[1]) {
        const id = decodeURIComponent(dismissMatch[1]);
        dismissedIds.push(id);
        const now = new Date().toISOString();
        const target = items.find((entry) => entry.id === id);
        items = items.filter((entry) => entry.id !== id);
        return jsonResponse(
          target
            ? { ...target, dismissedAt: now, readAt: target.readAt ?? now }
            : makeNotification({ id, dismissedAt: now, readAt: now }),
        );
      }
      if (url.includes('/v1/notifications')) {
        return jsonResponse({
          items,
          unreadCount: items.filter((entry) => entry.readAt === null).length,
        });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      initialUrl: '/notes',
      children: <NotificationsPopover />,
    });

    const trigger = screen.getByRole('button', { name: 'Notificaciones' });
    await waitFor(() => {
      expect(trigger).toHaveAttribute('data-unread-count', '2');
    });

    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Notificaciones' });

    // Unsafe external link marks read but stays on /notes
    fireEvent.click(within(dialog).getByRole('button', { name: /^Aviso externo no seguro/ }));
    await waitFor(() => {
      expect(readIds).toContain('notif-unsafe');
    });
    expect(screen.getByTestId('current-route')).toHaveTextContent('/notes');

    // Dismiss unsafe notification via subtle X button
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Descartar Aviso externo no seguro' }),
    );
    await waitFor(() => {
      expect(dismissedIds).toEqual(['notif-unsafe']);
      expect(within(dialog).queryByText('Aviso externo no seguro')).not.toBeInTheDocument();
    });

    // Safe relative deepLink marks read and navigates to /tasks?task=task-99
    fireEvent.click(within(dialog).getByRole('button', { name: /^Revisar entregas de la semana/ }));
    await waitFor(() => {
      expect(readIds).toContain('notif-safe');
      expect(screen.getByTestId('current-route')).toHaveTextContent('/tasks');
      expect(screen.getByTestId('current-search')).toHaveTextContent('?task=task-99');
    });
  });

  it('refreshes live notifications when cedar-live-hint dispatches a NOTIFICATION event', async () => {
    let items: NotificationItem[] = [];
    let listCalls = 0;

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-live',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-08T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/notifications')) {
        listCalls += 1;
        return jsonResponse({
          items,
          unreadCount: items.filter((entry) => entry.readAt === null).length,
        });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      children: <NotificationsPopover />,
    });

    const trigger = screen.getByRole('button', { name: 'Notificaciones' });
    await waitFor(() => {
      expect(listCalls).toBe(1);
    });
    expect(screen.queryByTestId('notifications-unread-dot')).not.toBeInTheDocument();

    // Unrelated SYNC_HINT should not refresh notifications
    act(() => {
      window.dispatchEvent(
        new CustomEvent(LIVE_HINT_EVENT_NAME, {
          detail: { type: 'SYNC_HINT', seq: 5, entityType: 'note', entityId: 'note-1' },
        }),
      );
    });
    expect(listCalls).toBe(1);

    // Server receives a new notification and broadcasts a NOTIFICATION live hint
    items = [
      makeNotification({
        id: 'notif-live-1',
        kind: 'daily_digest',
        entityType: null,
        entityId: null,
        title: 'Resumen matutino',
        body: 'Tienes 2 tareas agendadas para hoy',
        deepLink: '/tasks',
      }),
    ];

    act(() => {
      window.dispatchEvent(
        new CustomEvent(LIVE_HINT_EVENT_NAME, {
          detail: {
            type: 'NOTIFICATION',
            notificationId: 'notif-live-1',
            kind: 'daily_digest',
          },
        }),
      );
    });

    await waitFor(() => {
      expect(listCalls).toBe(2);
      expect(trigger).toHaveAttribute('data-unread-count', '1');
      expect(screen.getByTestId('notifications-unread-dot')).toBeInTheDocument();
    });

    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Notificaciones' });
    expect(within(dialog).getByText('Resumen matutino')).toBeInTheDocument();
  });

  it('renders local En mente reminders in guest mode and falls back to Todo al día when cleared', async () => {
    const now = new Date().toISOString();
    const guestItems: WorkspaceInMindItem[] = [
      {
        id: 'local-inmind-1',
        title: 'Comprar café en grano',
        context: 'Cuando pase por el mercado',
        status: 'active',
        nudgeIntervalDays: 3,
        nextNudgeAt: now,
        nudgeCount: 0,
        ignoredNudgeCount: 0,
        sourceNoteId: null,
        sourceQuote: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'local-inmind-2',
        title: 'Planear viaje de otoño',
        context: 'Revisar fechas libres',
        status: 'active',
        nudgeIntervalDays: 3,
        nextNudgeAt: now,
        nudgeCount: 0,
        ignoredNudgeCount: 0,
        sourceNoteId: null,
        sourceQuote: null,
        createdAt: now,
        updatedAt: now,
      },
    ];
    writeStoredInMindItems('local', guestItems);

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      children: <NotificationsPopover />,
    });

    const trigger = screen.getByRole('button', { name: 'Notificaciones' });
    await waitFor(() => {
      expect(trigger).toHaveAttribute('data-has-unread', 'true');
      expect(trigger).toHaveAttribute('data-unread-count', '2');
    });

    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Notificaciones' });

    expect(within(dialog).getByText('Comprar café en grano')).toBeInTheDocument();
    expect(within(dialog).getByText('Planear viaje de otoño')).toBeInTheDocument();

    // Snooze first item locally
    const firstCard = within(dialog)
      .getByText('Comprar café en grano')
      .closest('li') as HTMLElement;
    fireEvent.click(within(firstCard).getByRole('button', { name: 'Posponer 3 días' }));

    await waitFor(() => {
      const stored = readStoredInMindItems('local');
      expect(stored.find((entry) => entry.id === 'local-inmind-1')?.status).toBe('snoozed');
      expect(within(firstCard).getByText('Pospuesto')).toBeInTheDocument();
    });

    // Schedule today removes item locally
    fireEvent.click(within(firstCard).getByRole('button', { name: 'Agendar hoy' }));
    await waitFor(() => {
      expect(within(dialog).queryByText('Comprar café en grano')).not.toBeInTheDocument();
    });

    // Complete second item removes it and reveals quiet empty state
    const secondCard = within(dialog)
      .getByText('Planear viaje de otoño')
      .closest('li') as HTMLElement;
    fireEvent.click(within(secondCard).getByRole('button', { name: 'Listo' }));

    await waitFor(() => {
      expect(readStoredInMindItems('local')).toHaveLength(0);
      expect(within(dialog).getByText('Todo al día')).toBeInTheDocument();
      expect(screen.queryByTestId('notifications-unread-dot')).not.toBeInTheDocument();
    });
  });

  it('shows English empty state (All caught up) in guest mode when no local reminders exist', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(null);
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      locale: 'en',
      children: <NotificationsPopover />,
    });

    const trigger = screen.getByRole('button', { name: 'Notifications' });
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: 'Notifications' });
    expect(within(dialog).getByText('All caught up')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Mark all read' })).not.toBeInTheDocument();
  });

  it('mounts quietly beside Search in AppShell desktop header and shares one notifications fetch with mobile', async () => {
    let notificationsListCalls = 0;

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-shell-notif',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-08T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/notifications')) {
        notificationsListCalls += 1;
        return jsonResponse({
          items: [
            makeNotification({
              id: 'notif-shell-1',
              title: 'Revisar notas del lunes',
            }),
          ],
          unreadCount: 1,
        });
      }
      if (url.includes('/v1/sync/pull')) {
        return jsonResponse({
          cursor: 0,
          nextCursor: 0,
          hasMore: false,
          serverTime: '2026-12-07T16:00:00.000Z',
          changes: [],
        });
      }
      return jsonResponse({ ok: true });
    };

    const { container } = renderWithProviders({
      fetchImpl,
      children: (
        <AppShell appName="Cedar Workspace">
          <div>Workspace body</div>
        </AppShell>
      ),
    });

    // Desktop utility group has Search and Notifications triggers side-by-side
    const utilityActions = container.querySelector('.cedar-shell__utility-actions');
    expect(utilityActions).not.toBeNull();
    expect(
      within(utilityActions as HTMLElement).getByRole('button', { name: /Buscar/ }),
    ).toBeInTheDocument();
    const desktopBell = within(utilityActions as HTMLElement).getByRole('button', {
      name: 'Notificaciones',
    });

    // Mobile dock also exposes a Notifications trigger
    const mobileWrap = container.querySelector('.cedar-shell__mobile-dock-wrap');
    expect(mobileWrap).not.toBeNull();
    const mobileBell = within(mobileWrap as HTMLElement).getByRole('button', {
      name: 'Notificaciones',
    });

    await waitFor(() => {
      expect(desktopBell).toHaveAttribute('data-unread-count', '1');
      expect(mobileBell).toHaveAttribute('data-unread-count', '1');
    });

    // Shared inbox hook executes only one mount fetch across both desktop + mobile triggers
    expect(notificationsListCalls).toBe(1);
  });

  it('rolls back optimistic state and shows localized error alert when markRead, markAllRead, or dismiss fails', async () => {
    const items: NotificationItem[] = [
      makeNotification({
        id: 'notif-fail-1',
        kind: 'system',
        entityType: null,
        entityId: null,
        title: 'Aviso persistente',
        body: 'Debe restaurarse si falla la red',
        deepLink: null,
      }),
    ];

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-notif-err',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-08T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (
        url.includes('/v1/notifications/notif-fail-1/read') ||
        url.includes('/v1/notifications/read-all') ||
        url.includes('/v1/notifications/notif-fail-1/dismiss')
      ) {
        return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Failed' } }, 500);
      }
      if (url.includes('/v1/notifications')) {
        return jsonResponse({ items, unreadCount: 1 });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      children: <NotificationsPopover />,
    });

    const trigger = screen.getByRole('button', { name: 'Notificaciones' });
    await waitFor(() => {
      expect(trigger).toHaveAttribute('data-unread-count', '1');
    });

    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Notificaciones' });

    // Failed markAllRead restores unread count and shows error alert
    fireEvent.click(within(dialog).getByRole('button', { name: 'Marcar leídas' }));
    await waitFor(() => {
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        'No se pudo actualizar la notificación. Inténtalo de nuevo.',
      );
      expect(trigger).toHaveAttribute('data-unread-count', '1');
    });

    // Failed dismiss restores item and unread count
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descartar Aviso persistente' }));
    await waitFor(() => {
      expect(within(dialog).getByText('Aviso persistente')).toBeInTheDocument();
      expect(trigger).toHaveAttribute('data-unread-count', '1');
      expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    });

    // Failed markRead restores unread dot and unread count
    fireEvent.click(within(dialog).getByRole('button', { name: /^Aviso persistente/ }));
    await waitFor(() => {
      expect(trigger).toHaveAttribute('data-unread-count', '1');
      expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    });
  });

  it('shows a calm error notice with Retry instead of Todo al día when initial fetch fails, and recovers on Retry', async () => {
    let shouldFail = true;
    let listAttempts = 0;

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-fetch-err',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-08T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/notifications')) {
        listAttempts += 1;
        if (shouldFail) {
          return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Unavailable' } }, 503);
        }
        return jsonResponse({
          items: [
            makeNotification({
              id: 'notif-recovered-1',
              title: 'Aviso recuperado',
              body: 'Cargado tras reintentar',
            }),
          ],
          unreadCount: 1,
        });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      children: <NotificationsPopover />,
    });

    const trigger = screen.getByRole('button', { name: 'Notificaciones' });
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: 'Notificaciones' });
    const errorNotice = await within(dialog).findByTestId('notifications-load-error');
    expect(errorNotice).toHaveAttribute('role', 'alert');
    expect(within(dialog).getByText('No pudimos cargar tus notificaciones')).toBeInTheDocument();
    expect(within(dialog).queryByText('Todo al día')).not.toBeInTheDocument();

    // Recover network and click Reintentar
    shouldFail = false;
    const attemptsBeforeRetry = listAttempts;
    fireEvent.click(within(errorNotice).getByRole('button', { name: 'Reintentar' }));

    await waitFor(() => {
      expect(listAttempts).toBeGreaterThan(attemptsBeforeRetry);
      expect(within(dialog).getByText('Aviso recuperado')).toBeInTheDocument();
      expect(within(dialog).queryByTestId('notifications-load-error')).not.toBeInTheDocument();
    });
  });

  it('shows offline notice with Retry in English when offline and preserves cached items with inline banner if refresh fails', async () => {
    const onLineSpy = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    let failRefresh = false;
    let listCalls = 0;

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse({
          session: {
            id: 'sess-offline-notif',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-08T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/notifications')) {
        listCalls += 1;
        if (failRefresh) {
          return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Server down' } }, 500);
        }
        return jsonResponse({
          items: [
            makeNotification({
              id: 'notif-cached-1',
              title: 'Morning check-in',
              body: 'Cached item stays visible',
            }),
          ],
          unreadCount: 1,
        });
      }
      return jsonResponse({ ok: true });
    };

    renderWithProviders({
      fetchImpl,
      locale: 'en',
      children: <NotificationsPopover />,
    });

    const trigger = screen.getByRole('button', { name: 'Notifications' });
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: 'Notifications' });
    const offlineState = await within(dialog).findByTestId('notifications-load-error');
    expect(offlineState).toHaveAttribute('data-tone', 'offline');
    expect(within(offlineState).getByText('You are offline')).toBeInTheDocument();
    expect(within(dialog).queryByText('All caught up')).not.toBeInTheDocument();
    expect(listCalls).toBe(0);

    // Reconnect and Retry -> loads cached notification
    onLineSpy.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    fireEvent.click(within(offlineState).getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(within(dialog).getByText('Morning check-in')).toBeInTheDocument();
    });

    // Close and reopen while refresh fails -> cached item stays visible with inline banner + Retry
    failRefresh = true;
    fireEvent.click(trigger);
    fireEvent.click(trigger);

    const reopened = await screen.findByRole('dialog', { name: 'Notifications' });
    const banner = await within(reopened).findByTestId('notifications-load-banner');
    expect(within(banner).getByText('Could not refresh notifications.')).toBeInTheDocument();
    expect(within(reopened).getByText('Morning check-in')).toBeInTheDocument();

    failRefresh = false;
    fireEvent.click(within(banner).getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(within(reopened).queryByTestId('notifications-load-banner')).not.toBeInTheDocument();
    });
  });
});
