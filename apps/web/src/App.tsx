import { Calendar, CheckSquare, FileText, Settings } from 'lucide-react';
import { type ReactNode, Suspense, lazy } from 'react';
import { ClientsProvider } from './lib/clients';
import { appEnv } from './lib/env';
import { I18nProvider, useI18n } from './lib/i18n';
import { type AppRoute, Link, RouterProvider, useRouter } from './lib/router';
import { ThemeProvider } from './lib/theme';

const AuthPlaceholderRoute = lazy(() => import('./routes/AuthPlaceholderRoute'));
const WorkspacePlaceholderRoute = lazy(() => import('./routes/WorkspacePlaceholderRoute'));
const SettingsPlaceholderRoute = lazy(() => import('./routes/SettingsPlaceholderRoute'));

interface NavItem {
  readonly to: AppRoute;
  readonly labelKey: 'nav.notes' | 'nav.tasks' | 'nav.calendar' | 'nav.settings';
  readonly icon: typeof FileText;
}

const PRIMARY_NAV_ITEMS: readonly NavItem[] = [
  { to: '/notes', labelKey: 'nav.notes', icon: FileText },
  { to: '/tasks', labelKey: 'nav.tasks', icon: CheckSquare },
  { to: '/calendar', labelKey: 'nav.calendar', icon: Calendar },
  { to: '/settings', labelKey: 'nav.settings', icon: Settings },
];

function RouteFallback(): ReactNode {
  const { t } = useI18n();
  return (
    <output
      aria-live="polite"
      className="mx-auto flex w-full max-w-3xl items-center justify-center py-12 text-[0.8125rem] text-ink-muted"
    >
      {t('common.loading')}
    </output>
  );
}

function ActiveRouteView(): ReactNode {
  const { route } = useRouter();

  switch (route) {
    case '/login':
      return <AuthPlaceholderRoute mode="login" />;
    case '/register':
      return <AuthPlaceholderRoute mode="register" />;
    case '/tasks':
      return <WorkspacePlaceholderRoute section="tasks" />;
    case '/calendar':
      return <WorkspacePlaceholderRoute section="calendar" />;
    case '/settings':
      return <SettingsPlaceholderRoute />;
    default:
      return <WorkspacePlaceholderRoute section="notes" />;
  }
}

function AppShellScaffold(): ReactNode {
  const { route } = useRouter();
  const { t } = useI18n();
  const isAuthRoute = route === '/login' || route === '/register';

  if (isAuthRoute) {
    return (
      <main className="cedar-app-viewport cedar-safe-top cedar-safe-bottom flex items-center justify-center bg-canvas px-4 py-8">
        <Suspense fallback={<RouteFallback />}>
          <ActiveRouteView />
        </Suspense>
      </main>
    );
  }

  return (
    <div className="cedar-app-viewport cedar-safe-x flex flex-col bg-canvas text-ink md:flex-row">
      <aside className="hidden w-[220px] shrink-0 flex-col justify-between border-r border-border-subtle bg-surface px-3 py-4 md:flex">
        <div className="flex flex-col gap-4">
          <Link
            to="/notes"
            className="flex h-9 items-center gap-2.5 rounded-[10px] px-2.5 text-[0.9375rem] font-medium text-ink"
          >
            <span className="h-2.5 w-2.5 rounded-full bg-accent" aria-hidden="true" />
            <span>{appEnv.appName}</span>
          </Link>

          <nav aria-label={appEnv.appName} className="flex flex-col gap-1">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = route === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={
                    active
                      ? 'flex h-9 items-center gap-2.5 rounded-[10px] bg-surface-subtle px-2.5 text-[0.8125rem] font-medium text-ink transition-[background-color,color] duration-150'
                      : 'flex h-9 items-center gap-2.5 rounded-[10px] px-2.5 text-[0.8125rem] font-normal text-ink-secondary transition-[background-color,color] duration-150 hover:bg-surface-hover hover:text-ink'
                  }
                >
                  <Icon
                    size={18}
                    strokeWidth={1.5}
                    aria-hidden="true"
                    className={active ? 'text-accent' : 'text-ink-muted'}
                  />
                  <span>{t(item.labelKey)}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <Link
          to="/login"
          className="flex h-9 items-center rounded-[10px] px-2.5 text-[0.8125rem] text-ink-secondary transition-[background-color,color] duration-150 hover:bg-surface-hover hover:text-ink"
        >
          {t('auth.signIn')}
        </Link>
      </aside>

      <main className="cedar-safe-top flex-1 px-4 pb-24 pt-6 md:px-6 md:pb-8">
        <Suspense fallback={<RouteFallback />}>
          <ActiveRouteView />
        </Suspense>
      </main>

      <nav
        aria-label={appEnv.appName}
        className="cedar-dock-safe-bottom fixed inset-x-4 bottom-3 z-20 flex items-center justify-around rounded-full border border-border-subtle bg-surface px-3 py-2 md:hidden"
      >
        {PRIMARY_NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = route === item.to;
          return (
            <Link
              key={item.to}
              to={item.to}
              className={
                active
                  ? 'flex h-10 items-center gap-1.5 rounded-full bg-surface-subtle px-3 text-[0.8125rem] font-medium text-ink transition-[background-color,color,transform] duration-150 active:scale-[0.97]'
                  : 'flex h-10 items-center gap-1.5 rounded-full px-3 text-[0.8125rem] text-ink-secondary transition-[background-color,color,transform] duration-150 active:scale-[0.97]'
              }
            >
              <Icon
                size={18}
                strokeWidth={1.5}
                aria-hidden="true"
                className={active ? 'text-accent' : 'text-ink-muted'}
              />
              <span className="sr-only">{t(item.labelKey)}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

export interface AppProps {
  readonly initialUrl?: string;
}

export function App({ initialUrl }: AppProps): ReactNode {
  return (
    <ThemeProvider>
      <I18nProvider>
        <ClientsProvider>
          <RouterProvider initialUrl={initialUrl}>
            <AppShellScaffold />
          </RouterProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}

export default App;
