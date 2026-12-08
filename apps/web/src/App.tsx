import { LazyMotion, MotionConfig } from 'motion/react';
import { type ReactNode, Suspense, lazy, useEffect, useRef } from 'react';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthProvider, useAuthState } from './lib/auth-context';
import { ClientsProvider } from './lib/clients';
import { readDefaultAiPreference } from './lib/default-ai';
import { I18nProvider, useI18n } from './lib/i18n';
import { RouterProvider, useRouter } from './lib/router';
import { ThemeProvider, useReduceMotion } from './lib/theme';
import { useVisualViewportCssVars } from './lib/visual-viewport';

const loadMotionFeatures = () => import('./lib/motion-features').then((mod) => mod.domMax);

function readStoredAiSyncMode(): 'auto' | 'review' {
  try {
    const raw =
      typeof window !== 'undefined' ? window.localStorage?.getItem('cedar-ai-sync-mode') : null;
    return raw === 'review' ? 'review' : 'auto';
  } catch {
    return 'auto';
  }
}

/**
 * Motion follows the OS reduced-motion setting, and the in-app
 * "Reducir animaciones" toggle forces it on regardless of the OS.
 */
function MotionPreferences({ children }: { readonly children: ReactNode }): ReactNode {
  const reduceMotion = useReduceMotion();
  return (
    <LazyMotion features={loadMotionFeatures} strict>
      <MotionConfig reducedMotion={reduceMotion ? 'always' : 'user'}>{children}</MotionConfig>
    </LazyMotion>
  );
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
const CalendarWorkspace = lazy(() =>
  import('./features/calendar/CalendarWorkspace').then((module) => ({
    default: module.CalendarWorkspace,
  })),
);
const WorkspacePlaceholderRoute = lazy(() => import('./routes/WorkspacePlaceholderRoute'));

function RouteFallback(): ReactNode {
  const { t } = useI18n();
  return (
    <output aria-live="polite" className="cedar-route-fallback">
      {t('common.loading')}
    </output>
  );
}

function ActiveRouteView(): ReactNode {
  const { route, replace } = useRouter();
  const { status } = useAuthState();
  const isAuthRoute = route === '/login' || route === '/register';
  const initialRouteRef = useRef(route);
  const hasNavigatedRef = useRef(false);
  if (route !== initialRouteRef.current) {
    hasNavigatedRef.current = true;
  }

  useEffect(() => {
    if (isAuthRoute && status === 'authenticated') {
      replace('/notes');
    }
  }, [isAuthRoute, replace, status]);

  if (route === '/login') {
    return (
      <div className="cedar-app-viewport">
        <ErrorBoundary resetKey={route} variant="route">
          <Suspense fallback={<RouteFallback />}>
            <AuthScreen mode="login" />
          </Suspense>
        </ErrorBoundary>
      </div>
    );
  }

  if (route === '/register') {
    return (
      <div className="cedar-app-viewport">
        <ErrorBoundary resetKey={route} variant="route">
          <Suspense fallback={<RouteFallback />}>
            <AuthScreen mode="register" />
          </Suspense>
        </ErrorBoundary>
      </div>
    );
  }

  let content: ReactNode;
  switch (route) {
    case '/tasks':
      content = <WorkspacePlaceholderRoute section="tasks" />;
      break;
    case '/calendar':
      content = <CalendarWorkspace />;
      break;
    case '/settings':
      content = <SettingsView />;
      break;
    default:
      content = (
        <NotesWorkspace
          defaultAiEnabled={readDefaultAiPreference()}
          defaultAiSyncMode={readStoredAiSyncMode()}
        />
      );
      break;
  }

  return (
    <AppShell>
      <ErrorBoundary resetKey={route} variant="route">
        <Suspense fallback={<RouteFallback />}>
          <div key={route} className={hasNavigatedRef.current ? 'cedar-route-stage' : undefined}>
            {content}
          </div>
        </Suspense>
      </ErrorBoundary>
    </AppShell>
  );
}

export interface AppProps {
  readonly initialUrl?: string;
}

export function App({ initialUrl }: AppProps): ReactNode {
  useVisualViewportCssVars();

  return (
    <ErrorBoundary variant="app">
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
    </ErrorBoundary>
  );
}

export default App;
