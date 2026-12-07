import { MotionConfig } from 'motion/react';
import { type ReactNode, Suspense, lazy, useEffect } from 'react';
import { AppShell } from './components/AppShell';
import { readAiSyncMode } from './features/notes/aiNoteScheduler';
import { AuthProvider, useAuth } from './lib/auth-context';
import { ClientsProvider } from './lib/clients';
import { I18nProvider, useI18n } from './lib/i18n';
import { RouterProvider, useRouter } from './lib/router';
import { ThemeProvider, useTheme } from './lib/theme';

/**
 * Motion follows the OS reduced-motion setting, and the in-app
 * "Reducir animaciones" toggle forces it on regardless of the OS.
 */
function MotionPreferences({ children }: { readonly children: ReactNode }): ReactNode {
  const { reduceMotion } = useTheme();
  return <MotionConfig reducedMotion={reduceMotion ? 'always' : 'user'}>{children}</MotionConfig>;
}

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

function readDefaultAiPreference(): boolean {
  try {
    if (typeof window === 'undefined') {
      return true;
    }
    return window.localStorage?.getItem('cedar-default-ai') !== 'false';
  } catch {
    return true;
  }
}

function RouteFallback(): ReactNode {
  const { t } = useI18n();
  return (
    <output
      aria-live="polite"
      className="mx-auto flex w-full max-w-3xl items-center justify-center py-12 text-[0.8125rem] text-ink-secondary"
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
      <div className="cedar-app-viewport bg-canvas">
        <Suspense fallback={<RouteFallback />}>
          <AuthScreen mode="login" />
        </Suspense>
      </div>
    );
  }

  if (route === '/register') {
    return (
      <div className="cedar-app-viewport bg-canvas">
        <Suspense fallback={<RouteFallback />}>
          <AuthScreen mode="register" />
        </Suspense>
      </div>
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
      content = (
        <NotesWorkspace
          defaultAiEnabled={readDefaultAiPreference()}
          defaultAiSyncMode={readAiSyncMode()}
        />
      );
      break;
  }

  return (
    <AppShell>
      <Suspense fallback={<RouteFallback />}>
        <div key={route} className="cedar-route-stage">
          {content}
        </div>
      </Suspense>
    </AppShell>
  );
}

export interface AppProps {
  readonly initialUrl?: string;
}

export function App({ initialUrl }: AppProps): ReactNode {
  return (
    <ThemeProvider>
      <MotionPreferences>
        <I18nProvider>
          <ClientsProvider>
            <AuthProvider>
              <RouterProvider initialUrl={initialUrl}>
                <ActiveRouteView />
              </RouterProvider>
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </MotionPreferences>
    </ThemeProvider>
  );
}

export default App;
