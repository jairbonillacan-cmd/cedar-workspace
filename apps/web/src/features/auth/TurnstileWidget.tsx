import type { SupportedLocale } from '@cedar/i18n';
import { Button, Skeleton } from '@cedar/ui';
import { RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { appEnv } from '../../lib/env';
import { useI18n } from '../../lib/i18n';
import { useResolvedTheme } from '../../lib/theme';

export const CLOUDFLARE_TEST_SITE_KEY = '1x00000000000000000000AA';
export const TURNSTILE_TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
export const TURNSTILE_SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileRenderOptions {
  readonly sitekey: string;
  readonly theme?: 'light' | 'dark' | 'auto';
  readonly language?: string;
  readonly callback?: (token: string) => void;
  readonly 'expired-callback'?: () => void;
  readonly 'error-callback'?: () => void;
}

interface TurnstileApi {
  readonly render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  readonly reset: (widgetId: string) => void;
  readonly remove: (widgetId: string) => void;
}

interface TurnstileWindow extends Window {
  turnstile?: TurnstileApi;
}

let turnstileScriptPromise: Promise<TurnstileApi> | null = null;

function getTurnstileGlobal(): TurnstileApi | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const candidate = (window as TurnstileWindow).turnstile;
  if (candidate && typeof candidate.render === 'function') {
    return candidate;
  }
  return null;
}

function isJsdomEnvironment(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
}

function isOfflineBrowser(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function loadTurnstileScript(): Promise<TurnstileApi> {
  const existingApi = getTurnstileGlobal();
  if (existingApi) {
    return Promise.resolve(existingApi);
  }

  if (turnstileScriptPromise !== null) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    if (typeof document === 'undefined') {
      turnstileScriptPromise = null;
      reject(new Error('Document unavailable for Turnstile script'));
      return;
    }

    const resolveLoaded = () => {
      const loadedApi = getTurnstileGlobal();
      if (loadedApi) {
        resolve(loadedApi);
      } else {
        turnstileScriptPromise = null;
        reject(new Error('Turnstile global unavailable after script load'));
      }
    };

    const handleError = () => {
      turnstileScriptPromise = null;
      reject(new Error('Failed to load Turnstile script'));
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_SRC}"]`,
    );
    if (existingScript) {
      existingScript.addEventListener('load', resolveLoaded, { once: true });
      existingScript.addEventListener('error', handleError, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', resolveLoaded, { once: true });
    script.addEventListener('error', handleError, { once: true });
    document.head.appendChild(script);
  });

  return turnstileScriptPromise;
}

interface TurnstileCopy {
  readonly verifiedFallback: string;
  readonly loadError: string;
}

const TURNSTILE_COPY: Readonly<Record<SupportedLocale, TurnstileCopy>> = {
  es: {
    verifiedFallback: 'Verificación de seguridad activa para entorno local',
    loadError: 'No se pudo cargar la verificación de seguridad',
  },
  en: {
    verifiedFallback: 'Security verification ready for local development',
    loadError: 'Unable to load security verification',
  },
};

export interface TurnstileWidgetProps {
  readonly siteKey?: string;
  readonly resetKey?: number;
  readonly onTokenChange: (token: string | null) => void;
  readonly onError?: () => void;
  readonly className?: string;
}

type WidgetMode = 'idle' | 'loading' | 'ready' | 'fallback' | 'error';

export function TurnstileWidget({
  siteKey,
  resetKey = 0,
  onTokenChange,
  onError,
  className,
}: TurnstileWidgetProps): ReactNode {
  const { locale, t } = useI18n();
  const resolvedTheme = useResolvedTheme();
  const normalizedKey = (siteKey ?? appEnv.turnstileSiteKey).trim();

  const [widgetMode, setWidgetMode] = useState<WidgetMode>('idle');
  const [reloadNonce, setReloadNonce] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const lastResetKeyRef = useRef(resetKey);
  const onTokenChangeRef = useRef(onTokenChange);
  const onErrorRef = useRef(onError);
  onTokenChangeRef.current = onTokenChange;
  onErrorRef.current = onError;

  const isLocalFallbackAllowed =
    normalizedKey === CLOUDFLARE_TEST_SITE_KEY || isJsdomEnvironment() || isOfflineBrowser();

  useEffect(() => {
    if (normalizedKey.length === 0) {
      setWidgetMode('idle');
      onTokenChangeRef.current(null);
      return;
    }

    const forceScriptRetry = reloadNonce > 0;
    const existingApi = getTurnstileGlobal();
    if (!existingApi && isLocalFallbackAllowed && !forceScriptRetry) {
      setWidgetMode('fallback');
      onTokenChangeRef.current(TURNSTILE_TEST_TOKEN);
      return;
    }

    let cancelled = false;
    setWidgetMode('loading');

    const mountWidget = (api: TurnstileApi) => {
      if (cancelled) {
        return;
      }
      const container = containerRef.current;
      if (!container) {
        return;
      }

      if (widgetIdRef.current !== null) {
        try {
          api.remove(widgetIdRef.current);
        } catch {
          // Ignore removal failures if widget was already torn down.
        }
        widgetIdRef.current = null;
      }

      const renderedId = api.render(container, {
        sitekey: normalizedKey,
        theme: resolvedTheme,
        language: locale,
        callback: (token: string) => {
          if (!cancelled) {
            onTokenChangeRef.current(token);
          }
        },
        'expired-callback': () => {
          if (!cancelled) {
            onTokenChangeRef.current(null);
          }
        },
        'error-callback': () => {
          if (!cancelled) {
            onTokenChangeRef.current(null);
            onErrorRef.current?.();
          }
        },
      });

      widgetIdRef.current = renderedId;
      setWidgetMode('ready');
    };

    if (existingApi) {
      mountWidget(existingApi);
    } else {
      void loadTurnstileScript()
        .then((api) => {
          mountWidget(api);
        })
        .catch(() => {
          if (cancelled) {
            return;
          }
          if (normalizedKey === CLOUDFLARE_TEST_SITE_KEY || isOfflineBrowser()) {
            setWidgetMode('fallback');
            onTokenChangeRef.current(TURNSTILE_TEST_TOKEN);
          } else {
            setWidgetMode('error');
            onTokenChangeRef.current(null);
            onErrorRef.current?.();
          }
        });
    }

    return () => {
      cancelled = true;
      const api = getTurnstileGlobal();
      if (api && widgetIdRef.current !== null) {
        try {
          api.remove(widgetIdRef.current);
        } catch {
          // Ignore teardown errors on unmount.
        }
        widgetIdRef.current = null;
      }
    };
  }, [normalizedKey, resolvedTheme, locale, isLocalFallbackAllowed, reloadNonce]);

  useEffect(() => {
    if (lastResetKeyRef.current === resetKey) {
      return;
    }
    lastResetKeyRef.current = resetKey;

    if (normalizedKey.length === 0) {
      return;
    }

    if (widgetMode === 'fallback') {
      onTokenChangeRef.current(TURNSTILE_TEST_TOKEN);
      return;
    }

    const api = getTurnstileGlobal();
    if (api && widgetIdRef.current !== null) {
      try {
        api.reset(widgetIdRef.current);
        onTokenChangeRef.current(null);
      } catch {
        setReloadNonce((count) => count + 1);
      }
    }
  }, [resetKey, normalizedKey, widgetMode]);

  const handleRetryLoad = useCallback(() => {
    setReloadNonce((count) => count + 1);
  }, []);

  if (normalizedKey.length === 0) {
    return null;
  }

  const copy = TURNSTILE_COPY[locale];

  return (
    <div className={className} data-turnstile-state={widgetMode}>
      {widgetMode === 'fallback' ? (
        <output className="cedar-auth__turnstile-status" data-testid="turnstile-fallback">
          <ShieldCheck size={16} strokeWidth={1.5} aria-hidden="true" />
          <span>{copy.verifiedFallback}</span>
        </output>
      ) : null}

      {widgetMode === 'loading' ? (
        <Skeleton variant="rect" height="4.125rem" className="cedar-auth__turnstile-skeleton" />
      ) : null}

      {widgetMode === 'error' ? (
        <div role="alert" className="cedar-auth__turnstile-error">
          <div className="cedar-auth__turnstile-error-copy">
            <ShieldAlert size={16} strokeWidth={1.5} aria-hidden="true" />
            <span>{copy.loadError}</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            leftIcon={<RefreshCw size={14} strokeWidth={1.5} />}
            onClick={handleRetryLoad}
          >
            {t('common.retry')}
          </Button>
        </div>
      ) : null}

      <div
        ref={containerRef}
        className="cedar-auth__turnstile-container"
        hidden={widgetMode !== 'ready'}
      />
    </div>
  );
}

export default TurnstileWidget;
