import {
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

export const APP_ROUTES = [
  '/login',
  '/register',
  '/notes',
  '/tasks',
  '/calendar',
  '/settings',
] as const;

export type AppRoute = (typeof APP_ROUTES)[number];
export type RouteTarget = AppRoute | `${AppRoute}/${string}`;
export const DEFAULT_APP_ROUTE: AppRoute = '/notes';

export type QueryParamValue = string | number | boolean | null | undefined;
export type QueryInput = Readonly<Record<string, QueryParamValue>> | URLSearchParams;

export interface NavigateOptions {
  readonly query?: QueryInput;
  readonly hash?: string;
}

export interface RouterLocation {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

export interface RouterContextValue extends RouterLocation {
  readonly route: AppRoute;
  readonly isKnownRoute: boolean;
  readonly query: URLSearchParams;
  readonly push: (to: RouteTarget, options?: NavigateOptions) => void;
  readonly replace: (to: RouteTarget, options?: NavigateOptions) => void;
  readonly back: () => void;
}

function normalizePathname(rawPath: string): string {
  if (!rawPath) {
    return '/';
  }
  const ensured = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  return ensured.length > 1 ? ensured.replace(/\/+$/, '') : ensured;
}

export function matchAppRoute(pathname: string): AppRoute | null {
  const normalized = normalizePathname(pathname);
  for (const candidate of APP_ROUTES) {
    if (normalized === candidate || normalized.startsWith(`${candidate}/`)) {
      return candidate;
    }
  }
  return null;
}

export function resolveAppRoute(pathname: string): AppRoute {
  return matchAppRoute(pathname) ?? DEFAULT_APP_ROUTE;
}

export function buildPath(to: RouteTarget, options?: NavigateOptions): string {
  const base = normalizePathname(to);
  const searchParams = new URLSearchParams();

  if (options?.query instanceof URLSearchParams) {
    for (const [key, value] of options.query.entries()) {
      searchParams.append(key, value);
    }
  } else if (options?.query) {
    for (const [key, value] of Object.entries(options.query)) {
      if (value !== null && value !== undefined) {
        searchParams.set(key, String(value));
      }
    }
  }

  const queryString = searchParams.toString();
  const hashPart = options?.hash
    ? options.hash.startsWith('#')
      ? options.hash
      : `#${options.hash}`
    : '';

  return `${base}${queryString ? `?${queryString}` : ''}${hashPart}`;
}

function parseLocationString(url: string): RouterLocation {
  const parsed = new URL(url, 'http://cedar.local');
  return {
    pathname: normalizePathname(parsed.pathname),
    search: parsed.search,
    hash: parsed.hash,
  };
}

function readWindowLocation(): RouterLocation {
  if (typeof window === 'undefined') {
    return { pathname: DEFAULT_APP_ROUTE, search: '', hash: '' };
  }
  return {
    pathname: normalizePathname(window.location.pathname),
    search: window.location.search,
    hash: window.location.hash,
  };
}

const RouterContext = createContext<RouterContextValue | null>(null);

export interface RouterProviderProps {
  readonly initialUrl?: string;
  readonly children?: ReactNode;
}

export function RouterProvider({ initialUrl, children }: RouterProviderProps): ReactNode {
  const [location, setLocation] = useState<RouterLocation>(() => {
    if (initialUrl !== undefined) {
      const parsed = parseLocationString(initialUrl);
      if (typeof window !== 'undefined') {
        const nextUrl = `${parsed.pathname}${parsed.search}${parsed.hash}`;
        window.history.replaceState(null, '', nextUrl);
      }
      return parsed;
    }
    return readWindowLocation();
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handlePopState = (): void => {
      setLocation(readWindowLocation());
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const navigate = useCallback(
    (mode: 'push' | 'replace', to: RouteTarget, options?: NavigateOptions): void => {
      const nextUrl = buildPath(to, options);
      const parsed = parseLocationString(nextUrl);

      if (typeof window !== 'undefined') {
        const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        if (mode === 'replace') {
          window.history.replaceState(null, '', nextUrl);
        } else if (currentUrl !== nextUrl) {
          window.history.pushState(null, '', nextUrl);
        }
      }

      setLocation(parsed);
    },
    [],
  );

  const push = useCallback(
    (to: RouteTarget, options?: NavigateOptions) => {
      navigate('push', to, options);
    },
    [navigate],
  );

  const replace = useCallback(
    (to: RouteTarget, options?: NavigateOptions) => {
      navigate('replace', to, options);
    },
    [navigate],
  );

  const back = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.history.back();
    }
  }, []);

  const value = useMemo<RouterContextValue>(() => {
    const matched = matchAppRoute(location.pathname);
    return {
      pathname: location.pathname,
      search: location.search,
      hash: location.hash,
      route: matched ?? DEFAULT_APP_ROUTE,
      isKnownRoute: matched !== null || location.pathname === '/',
      query: new URLSearchParams(location.search),
      push,
      replace,
      back,
    };
  }, [location, push, replace, back]);

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useOptionalRouter(): RouterContextValue | null {
  return useContext(RouterContext);
}

export function useRouter(): RouterContextValue {
  const context = useContext(RouterContext);
  if (!context) {
    throw new Error('useRouter must be used within a RouterProvider');
  }
  return context;
}

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  readonly to: RouteTarget;
  readonly query?: QueryInput;
  readonly hash?: string;
  readonly replace?: boolean;
}

function isModifiedClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
}

export function Link({
  to,
  query,
  hash,
  replace = false,
  target,
  onClick,
  'aria-current': ariaCurrent,
  ...rest
}: LinkProps): ReactNode {
  const router = useRouter();
  const href = buildPath(to, { query, hash });
  const targetRoute = matchAppRoute(to);
  const isCurrent = targetRoute !== null && router.route === targetRoute;

  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    onClick?.(event);

    if (
      event.defaultPrevented ||
      isModifiedClick(event) ||
      (target !== undefined && target !== '_self')
    ) {
      return;
    }

    event.preventDefault();
    if (replace) {
      router.replace(to, { query, hash });
    } else {
      router.push(to, { query, hash });
    }
  };

  return (
    <a
      {...rest}
      href={href}
      target={target}
      aria-current={ariaCurrent ?? (isCurrent ? 'page' : undefined)}
      onClick={handleClick}
    />
  );
}
