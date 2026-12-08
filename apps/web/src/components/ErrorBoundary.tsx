import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import './ErrorBoundary.css';

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly resetKey?: string;
  readonly variant?: 'app' | 'route';
}

interface ErrorBoundaryState {
  readonly error: Error | null;
}

function isChunkLoadError(error: Error | null): boolean {
  if (!error) {
    return false;
  }
  const message = `${error.name} ${error.message}`.toLowerCase();
  return (
    message.includes('failed to fetch dynamically imported module') ||
    message.includes('importing a module script failed') ||
    message.includes('loading chunk') ||
    message.includes('chunkloaderror') ||
    message.includes('error loading dynamically imported module')
  );
}

function readUiLocale(): 'es' | 'en' {
  if (typeof document !== 'undefined') {
    const lang = document.documentElement.lang?.toLowerCase() ?? '';
    if (lang.startsWith('en')) {
      return 'en';
    }
    if (lang.startsWith('es')) {
      return 'es';
    }
  }
  if (typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('en')) {
    return 'en';
  }
  return 'es';
}

const COPY = {
  es: {
    title: 'Algo salió mal en esta vista',
    chunkTitle: 'Hay una nueva versión disponible',
    body: 'Tus notas y tareas locales siguen a salvo. Puedes reintentar o recargar la página.',
    chunkBody:
      'Se actualizó la aplicación o perdiste conexión al cargar esta sección. Recarga para continuar con tus datos intactos.',
    retry: 'Reintentar',
    reload: 'Recargar página',
  },
  en: {
    title: 'Something went wrong in this view',
    chunkTitle: 'A newer version is available',
    body: 'Your local notes and tasks are safe. You can retry or reload the page.',
    chunkBody:
      'The app was updated or the connection dropped while loading this section. Reload to continue with your data intact.',
    retry: 'Try again',
    reload: 'Reload page',
  },
} as const;

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Cedar ErrorBoundary caught error:', error, info.componentStack);
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private readonly handleRetry = (): void => {
    this.setState({ error: null });
  };

  private readonly handleReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) {
      return this.props.children;
    }

    const locale = readUiLocale();
    const copy = COPY[locale];
    const chunkFailure = isChunkLoadError(error);
    const variant = this.props.variant ?? 'route';

    return (
      <div
        role="alert"
        className={
          variant === 'app'
            ? 'cedar-error-boundary cedar-error-boundary--app'
            : 'cedar-error-boundary'
        }
      >
        <section className="cedar-error-boundary__card">
          <div className="cedar-error-boundary__icon" aria-hidden="true">
            <AlertTriangle size={20} strokeWidth={1.5} />
          </div>
          <h1 className="cedar-error-boundary__title">
            {chunkFailure ? copy.chunkTitle : copy.title}
          </h1>
          <p className="cedar-error-boundary__body">{chunkFailure ? copy.chunkBody : copy.body}</p>
          <div className="cedar-error-boundary__actions">
            {!chunkFailure ? (
              <button
                type="button"
                className="cedar-error-boundary__btn cedar-error-boundary__btn--secondary"
                onClick={this.handleRetry}
              >
                {copy.retry}
              </button>
            ) : null}
            <button
              type="button"
              className="cedar-error-boundary__btn cedar-error-boundary__btn--primary"
              onClick={this.handleReload}
            >
              <RotateCcw size={15} strokeWidth={1.5} aria-hidden="true" />
              <span>{copy.reload}</span>
            </button>
          </div>
        </section>
      </div>
    );
  }
}

export default ErrorBoundary;
