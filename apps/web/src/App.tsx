import { type ReactNode, Suspense, lazy, useEffect } from 'react';
import { AppShell } from './components/AppShell';
import { AuthProvider, useAuth } from './lib/auth-context';
import { ClientsProvider } from './lib/clients';
import { I18nProvider, useI18n } from './lib/i18n';
import { RouterProvider, useRouter } from './lib/router';
import { ThemeProvider } from './lib/theme';

const AuthScreen = lazy(() =>
  import('./features/auth/AuthScreen').then((module) => ({ default: module.AuthScreen })),
);
const NotesWorkspace = lazy(() =>
  import('./features/notes/NotesWorkspace').then((module) => ({ default: module.NotesWorkspace })),
);
const SettingsView = lazy(() =>
  import('./features/settings/SettingsView').then((module) => ({ default: module.SettingsView })),
);
const WorkspacePlaceholderRoute = lazy(() => import('./routes/WorkspacePlaceholderRoute'));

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
  const { route, replace } = useRouter();
  const { status } = useAuth();
  const isAuthRoute = route === '/login' || route === '/register';

  useEffect(() => {
    if (isAuthRoute && status === 'authenticated') {
      replace('/notes');
    }
  }, [isAuthRoute, replace, status]);

  if (route === '/login') {
    return (
      <main className="cedar-app-viewport cedar-safe-top cedar-safe-bottom flex items-center justify-center bg-canvas px-4 py-8">
        <Suspense fallback={<RouteFallback />}>
          <AuthScreen mode="login" />
        </Suspense>
      </main>
    );
  }

  if (route === '/register') {
    return (
      <main className="cedar-app-viewport cedar-safe-top cedar-safe-bottom flex items-center justify-center bg-canvas px-4 py-8">
        <Suspense fallback={<RouteFallback />}>
          <AuthScreen mode="register" />
        </Suspense>
      </main>
    );
  }

  let content: ReactNode;
  switch (route) {
    case '/tasks':
      content = <WorkspacePlaceholderRoute section="tasks" />;
      break;
    case '/calendar':
      content = <WorkspacePlaceholderRoute section="calendar" />;
      break;
    case '/settings':
      content = <SettingsView />;
      break;
    default:
      content = <NotesWorkspace />;
      break;
  }

  return (
    <AppShell>
      <Suspense fallback={<RouteFallback />}>{content}</Suspense>
    </AppShell>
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
          <AuthProvider>
            <RouterProvider initialUrl={initialUrl}>
              <ActiveRouteView />
            </RouterProvider>
          </AuthProvider>
        </ClientsProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}

export default App;
