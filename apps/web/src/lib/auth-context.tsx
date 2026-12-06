import {
  type AuthActionResponse,
  type AuthUser,
  type CedarApiError,
  type SignInEmailInput,
  type SignUpEmailInput,
  isUnauthorizedError,
} from '@cedar/api-client';
import type { CreditSummary } from '@cedar/domain';
import type { SyncEngine } from '@cedar/sync-core';
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type ConnectSyncWebSocketOptions,
  type SyncWebSocketHandle,
  connectSyncWebSocket,
  useClients,
} from './clients';
import { appEnv } from './env';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface AuthContextValue {
  readonly status: AuthStatus;
  readonly user: AuthUser | null;
  readonly credits: CreditSummary | null;
  readonly isAuthenticated: boolean;
  readonly isLoading: boolean;
  readonly refreshSession: () => Promise<AuthUser | null>;
  readonly refreshCredits: () => Promise<CreditSummary | null>;
  readonly signInEmail: (input: SignInEmailInput) => Promise<AuthActionResponse>;
  readonly signUpEmail: (input: SignUpEmailInput) => Promise<AuthActionResponse>;
  readonly signInWithGoogle: (callbackURL?: string) => Promise<string>;
  readonly signOut: () => Promise<void>;
}

export interface AuthProviderProps {
  readonly children?: ReactNode;
  /** Optional external redirect handler for Google OAuth (defaults to `window.location.assign`). */
  readonly navigateToExternalUrl?: (url: string) => void;
  /** Live WebSocket sync hint options, or `false` to disable live hints. */
  readonly syncWebSocket?: boolean | ConnectSyncWebSocketOptions;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function clearLocalSyncData(syncEngine: SyncEngine): Promise<void> {
  const engineWithOptionalClear = syncEngine as SyncEngine & {
    clearLocalData?: () => Promise<void>;
  };

  if (typeof engineWithOptionalClear.clearLocalData === 'function') {
    await engineWithOptionalClear.clearLocalData();
  } else if (syncEngine.storage && typeof syncEngine.storage.clearAll === 'function') {
    await syncEngine.storage.clearAll();
  }

  if (typeof syncEngine.initialize === 'function') {
    await syncEngine.initialize();
  }
}

export function AuthProvider({
  children,
  navigateToExternalUrl,
  syncWebSocket = true,
}: AuthProviderProps): ReactNode {
  const { apiClient, syncEngine, subscribeUnauthorized } = useClients();

  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [credits, setCredits] = useState<CreditSummary | null>(null);

  const mountedRef = useRef(true);
  const authEpochRef = useRef(0);
  const statusRef = useRef<AuthStatus>('loading');
  const userRef = useRef<AuthUser | null>(null);
  const wsConnectionRef = useRef<SyncWebSocketHandle | null>(null);

  const wsOptionsRef = useRef<ConnectSyncWebSocketOptions | undefined>(
    typeof syncWebSocket === 'object' && syncWebSocket !== null ? syncWebSocket : undefined,
  );
  wsOptionsRef.current =
    typeof syncWebSocket === 'object' && syncWebSocket !== null ? syncWebSocket : undefined;
  const isWsEnabled = syncWebSocket !== false;

  const setAuthState = useCallback(
    (nextStatus: AuthStatus, nextUser: AuthUser | null, nextCredits?: CreditSummary | null) => {
      statusRef.current = nextStatus;
      userRef.current = nextUser;
      setStatus(nextStatus);
      setUser(nextUser);
      if (nextCredits !== undefined) {
        setCredits(nextCredits);
      }
    },
    [],
  );

  const closeSyncWebSocket = useCallback(() => {
    const active = wsConnectionRef.current;
    wsConnectionRef.current = null;
    if (active !== null) {
      active.close();
    }
  }, []);

  const handleUnauthorized = useCallback(
    (_error?: CedarApiError) => {
      if (statusRef.current === 'unauthenticated') {
        return;
      }
      authEpochRef.current += 1;
      closeSyncWebSocket();
      if (mountedRef.current) {
        setAuthState('unauthenticated', null, null);
      } else {
        statusRef.current = 'unauthenticated';
        userRef.current = null;
      }
    },
    [closeSyncWebSocket, setAuthState],
  );

  useEffect(() => {
    return subscribeUnauthorized(handleUnauthorized);
  }, [subscribeUnauthorized, handleUnauthorized]);

  const fetchCreditsSafely = useCallback(
    async (epoch: number): Promise<CreditSummary | null> => {
      try {
        const summary = await apiClient.credits.getSummary();
        if (!mountedRef.current || authEpochRef.current !== epoch) {
          return null;
        }
        setCredits(summary);
        return summary;
      } catch (error) {
        if (isUnauthorizedError(error)) {
          handleUnauthorized(error);
        }
        return null;
      }
    },
    [apiClient, handleUnauthorized],
  );

  const refreshCredits = useCallback(async (): Promise<CreditSummary | null> => {
    const epoch = authEpochRef.current;
    try {
      const summary = await apiClient.credits.getSummary();
      if (!mountedRef.current || authEpochRef.current !== epoch) {
        return null;
      }
      setCredits(summary);
      return summary;
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized(error);
        return null;
      }
      throw error;
    }
  }, [apiClient, handleUnauthorized]);

  const refreshSession = useCallback(async (): Promise<AuthUser | null> => {
    const epoch = ++authEpochRef.current;

    try {
      const session = await apiClient.auth.getSession({ skipUnauthorizedHook: true });
      if (!mountedRef.current || authEpochRef.current !== epoch) {
        return null;
      }

      if (session === null || !session.user) {
        closeSyncWebSocket();
        setAuthState('unauthenticated', null, null);
        return null;
      }

      setAuthState('authenticated', session.user);
      await fetchCreditsSafely(epoch);

      if (!mountedRef.current || authEpochRef.current !== epoch) {
        return null;
      }
      return session.user;
    } catch (error) {
      if (!mountedRef.current || authEpochRef.current !== epoch) {
        return null;
      }

      if (isUnauthorizedError(error) || statusRef.current === 'loading') {
        closeSyncWebSocket();
        setAuthState('unauthenticated', null, null);
        return null;
      }

      return userRef.current;
    }
  }, [apiClient, closeSyncWebSocket, fetchCreditsSafely, setAuthState]);

  useEffect(() => {
    mountedRef.current = true;
    void refreshSession();

    return () => {
      mountedRef.current = false;
      authEpochRef.current += 1;
      closeSyncWebSocket();
    };
  }, [refreshSession, closeSyncWebSocket]);

  useEffect(() => {
    if (status !== 'authenticated' || !isWsEnabled) {
      closeSyncWebSocket();
      return;
    }

    const wsOptions = wsOptionsRef.current;
    const baseUrl = apiClient.baseUrl || appEnv.apiUrl;
    const connection = connectSyncWebSocket(
      baseUrl,
      (hint) => {
        syncEngine.handleSyncHint(hint);
      },
      {
        ...wsOptions,
        onUnauthorizedClose: () => {
          wsOptions?.onUnauthorizedClose?.();
          handleUnauthorized();
        },
      },
    );

    wsConnectionRef.current = connection;

    return () => {
      if (wsConnectionRef.current === connection) {
        wsConnectionRef.current = null;
      }
      connection.close();
    };
  }, [status, isWsEnabled, apiClient.baseUrl, syncEngine, handleUnauthorized, closeSyncWebSocket]);

  const signInEmail = useCallback(
    async (input: SignInEmailInput): Promise<AuthActionResponse> => {
      const epoch = ++authEpochRef.current;
      const response = await apiClient.auth.signInEmail(input, { skipUnauthorizedHook: true });

      if (!mountedRef.current || authEpochRef.current !== epoch) {
        return response;
      }

      let resolvedUser: AuthUser = response.user;
      try {
        const session = await apiClient.auth.getSession({ skipUnauthorizedHook: true });
        if (!mountedRef.current || authEpochRef.current !== epoch) {
          return response;
        }
        if (session?.user) {
          resolvedUser = session.user;
        }
      } catch (error) {
        if (isUnauthorizedError(error)) {
          handleUnauthorized(error);
          return response;
        }
      }

      setAuthState('authenticated', resolvedUser);
      await fetchCreditsSafely(epoch);

      if (mountedRef.current && authEpochRef.current === epoch) {
        void syncEngine.syncNow().catch(() => undefined);
      }

      return response;
    },
    [apiClient, fetchCreditsSafely, handleUnauthorized, setAuthState, syncEngine],
  );

  const signUpEmail = useCallback(
    async (input: SignUpEmailInput): Promise<AuthActionResponse> => {
      const epoch = ++authEpochRef.current;
      const response = await apiClient.auth.signUpEmail(input, { skipUnauthorizedHook: true });

      if (!mountedRef.current || authEpochRef.current !== epoch) {
        return response;
      }

      let activeUser: AuthUser | null =
        response.session !== undefined ||
        (typeof response.token === 'string' && response.token.length > 0)
          ? response.user
          : null;

      try {
        const session = await apiClient.auth.getSession({ skipUnauthorizedHook: true });
        if (!mountedRef.current || authEpochRef.current !== epoch) {
          return response;
        }
        if (session?.user) {
          activeUser = session.user;
        }
      } catch (error) {
        if (isUnauthorizedError(error)) {
          activeUser = null;
        }
      }

      if (activeUser !== null) {
        setAuthState('authenticated', activeUser);
        await fetchCreditsSafely(epoch);

        if (mountedRef.current && authEpochRef.current === epoch) {
          void syncEngine.syncNow().catch(() => undefined);
        }
      } else {
        closeSyncWebSocket();
        setAuthState('unauthenticated', null, null);
      }

      return response;
    },
    [apiClient, closeSyncWebSocket, fetchCreditsSafely, setAuthState, syncEngine],
  );

  const signInWithGoogle = useCallback(
    async (callbackURL?: string): Promise<string> => {
      const targetCallbackUrl =
        callbackURL ??
        (typeof window !== 'undefined' ? `${window.location.origin}/notes` : '/notes');
      const { url } = await apiClient.auth.getGoogleSignInUrl(targetCallbackUrl);

      if (navigateToExternalUrl !== undefined) {
        navigateToExternalUrl(url);
      } else if (typeof window !== 'undefined') {
        window.location.assign(url);
      }

      return url;
    },
    [apiClient, navigateToExternalUrl],
  );

  const signOut = useCallback(async (): Promise<void> => {
    authEpochRef.current += 1;
    closeSyncWebSocket();

    try {
      await apiClient.auth.signOut({ skipUnauthorizedHook: true });
    } catch {
      // Always complete local cleanup and sign-out even when offline or already expired.
    }

    await clearLocalSyncData(syncEngine);

    if (mountedRef.current) {
      setAuthState('unauthenticated', null, null);
    } else {
      statusRef.current = 'unauthenticated';
      userRef.current = null;
    }
  }, [apiClient, closeSyncWebSocket, setAuthState, syncEngine]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      credits,
      isAuthenticated: status === 'authenticated',
      isLoading: status === 'loading',
      refreshSession,
      refreshCredits,
      signInEmail,
      signUpEmail,
      signInWithGoogle,
      signOut,
    }),
    [
      status,
      user,
      credits,
      refreshSession,
      refreshCredits,
      signInEmail,
      signUpEmail,
      signInWithGoogle,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

export type { AuthActionResponse, AuthUser, SignInEmailInput, SignUpEmailInput };
