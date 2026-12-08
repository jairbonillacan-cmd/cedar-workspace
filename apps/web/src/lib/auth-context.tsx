import {
  type AuthActionResponse,
  type AuthUser,
  type CedarApiError,
  type SignInEmailInput,
  type SignUpEmailInput,
  isUnauthorizedError,
} from '@cedar/api-client/lite';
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
import {
  OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX,
  OFFLINE_ENTITY_QUEUE_SYNC_EVENT,
  hasPendingOfflineEntityMutations,
} from './offline-entity-queue-meta';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface AuthStateValue {
  readonly status: AuthStatus;
  readonly user: AuthUser | null;
  readonly isAuthenticated: boolean;
  readonly isLoading: boolean;
  readonly refreshSession: () => Promise<AuthUser | null>;
  readonly refreshCredits: () => Promise<CreditSummary | null>;
  readonly signInEmail: (input: SignInEmailInput) => Promise<AuthActionResponse>;
  readonly signUpEmail: (input: SignUpEmailInput) => Promise<AuthActionResponse>;
  readonly signInWithGoogle: (callbackURL?: string) => Promise<string>;
  readonly signOut: () => Promise<void>;
}

export interface AuthContextValue extends AuthStateValue {
  readonly credits: CreditSummary | null;
}

export interface AuthProviderProps {
  readonly children?: ReactNode;
  /** Optional external redirect handler for Google OAuth (defaults to `window.location.assign`). */
  readonly navigateToExternalUrl?: (url: string) => void;
  /** Live WebSocket sync hint options, or `false` to disable live hints. */
  readonly syncWebSocket?: boolean | ConnectSyncWebSocketOptions;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const AuthStateContext = createContext<AuthStateValue | null>(null);
const CreditsContext = createContext<CreditSummary | null>(null);

export const SYNC_OWNER_STORAGE_KEY = 'cedar-sync-owner';
const CACHED_AUTH_USER_KEY = 'cedar-cached-auth-user-v1';

function readCachedAuthUser(): AuthUser | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    const raw = window.localStorage.getItem(CACHED_AUTH_USER_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<AuthUser>;
    if (
      typeof parsed?.id === 'string' &&
      parsed.id.length > 0 &&
      typeof parsed?.email === 'string' &&
      parsed.email.length > 0 &&
      typeof parsed?.name === 'string'
    ) {
      return parsed as AuthUser;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedAuthUser(user: AuthUser): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(CACHED_AUTH_USER_KEY, JSON.stringify(user));
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

function clearCachedAuthUser(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.removeItem(CACHED_AUTH_USER_KEY);
  } catch {
    // Ignore restricted-mode errors.
  }
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

const WORKSPACE_CACHE_SPECS = [
  { prefix: 'cedar-workspace-tasks-v1:', eventName: 'cedar-workspace-tasks-updated' },
  { prefix: 'cedar-workspace-events-v1:', eventName: 'cedar-workspace-events-updated' },
  { prefix: 'cedar-workspace-inmind-v1:', eventName: 'cedar-workspace-inmind-updated' },
  {
    prefix: OFFLINE_ENTITY_QUEUE_STORAGE_PREFIX,
    eventName: OFFLINE_ENTITY_QUEUE_SYNC_EVENT,
  },
] as const;

function removeWorkspaceCacheKey(key: string, eventName: string): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  const existed = window.localStorage.getItem(key) !== null;
  window.localStorage.removeItem(key);
  if (existed && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent(eventName, { detail: { key } }));
  }
}

/**
 * Removes cached workspace tasks, calendar events, and in-mind entries from `localStorage`
 * for the specified authenticated user (or all non-guest users when `userId` is omitted).
 * Always preserves `'local'` guest demo data.
 */
export function clearWorkspaceCachesForUser(userId?: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }

    const targetUserId = typeof userId === 'string' ? userId.trim() : '';
    if (targetUserId === 'local') {
      return;
    }

    if (targetUserId.length > 0) {
      for (const spec of WORKSPACE_CACHE_SPECS) {
        removeWorkspaceCacheKey(`${spec.prefix}${targetUserId}`, spec.eventName);
      }
      return;
    }

    const matches: Array<{ readonly key: string; readonly eventName: string }> = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key) {
        continue;
      }
      for (const spec of WORKSPACE_CACHE_SPECS) {
        if (key.startsWith(spec.prefix)) {
          const suffix = key.slice(spec.prefix.length);
          if (suffix.length > 0 && suffix !== 'local') {
            matches.push({ key, eventName: spec.eventName });
          }
          break;
        }
      }
    }

    for (const match of matches) {
      removeWorkspaceCacheKey(match.key, match.eventName);
    }
  } catch {
    // Ignore restricted-mode storage errors.
  }
}

function clearForeignWorkspaceCaches(activeUserId: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    const matches: Array<{ readonly key: string; readonly eventName: string }> = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key) {
        continue;
      }
      for (const spec of WORKSPACE_CACHE_SPECS) {
        if (key.startsWith(spec.prefix)) {
          const suffix = key.slice(spec.prefix.length);
          if (suffix.length > 0 && suffix !== 'local' && suffix !== activeUserId) {
            matches.push({ key, eventName: spec.eventName });
          }
          break;
        }
      }
    }

    for (const match of matches) {
      removeWorkspaceCacheKey(match.key, match.eventName);
    }
  } catch {
    // Ignore restricted-mode storage errors.
  }
}

function readStoredSyncOwner(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    const value = window.localStorage.getItem(SYNC_OWNER_STORAGE_KEY);
    return value && value.trim().length > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeStoredSyncOwner(userId: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SYNC_OWNER_STORAGE_KEY, userId);
    }
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

function clearStoredSyncOwner(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(SYNC_OWNER_STORAGE_KEY);
    }
  } catch {
    // Ignore restricted-mode storage errors.
  }
}

async function hasForeignCachedRecords(
  syncEngine: SyncEngine,
  nextUserId: string,
): Promise<boolean> {
  if (!syncEngine.storage) {
    return false;
  }

  try {
    const [notes, attachments] = await Promise.all([
      typeof syncEngine.storage.listNotes === 'function'
        ? syncEngine.storage.listNotes({ includeDeleted: true })
        : Promise.resolve([]),
      typeof syncEngine.storage.listAttachments === 'function'
        ? syncEngine.storage.listAttachments()
        : Promise.resolve([]),
    ]);

    if (
      notes.some(
        (note) =>
          typeof note.userId === 'string' &&
          note.userId.length > 0 &&
          note.userId !== 'local' &&
          note.userId !== nextUserId,
      )
    ) {
      return true;
    }

    if (
      attachments.some(
        (attachment) =>
          typeof attachment.userId === 'string' &&
          attachment.userId.length > 0 &&
          attachment.userId !== 'local' &&
          attachment.userId !== nextUserId,
      )
    ) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

function hasUnsyncedLocalWork(syncEngine: SyncEngine, ownerId: string | null | undefined): boolean {
  const snap = syncEngine.getSnapshot();
  return (
    snap.pendingMutationsCount > 0 ||
    snap.pendingAttachmentsCount > 0 ||
    (snap.failedMutationsCount ?? 0) > 0 ||
    hasPendingOfflineEntityMutations(ownerId)
  );
}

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
  const clearInFlightRef = useRef<Promise<void>>(Promise.resolve());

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

  const runClearLocalSyncData = useCallback((): Promise<void> => {
    const task = clearInFlightRef.current
      .catch(() => undefined)
      .then(() => clearLocalSyncData(syncEngine))
      .catch(() => undefined);
    clearInFlightRef.current = task;
    return task;
  }, [syncEngine]);

  const ensureSyncCacheOwner = useCallback(
    async (nextUserId: string): Promise<void> => {
      await clearInFlightRef.current;
      const storedOwner = readStoredSyncOwner();
      const hasOwnerMismatch =
        storedOwner !== null
          ? storedOwner !== nextUserId
          : await hasForeignCachedRecords(syncEngine, nextUserId);

      if (hasOwnerMismatch) {
        if (storedOwner && storedOwner !== nextUserId) {
          clearWorkspaceCachesForUser(storedOwner);
        }
        await runClearLocalSyncData();
      }

      clearForeignWorkspaceCaches(nextUserId);
      writeStoredSyncOwner(nextUserId);
    },
    [runClearLocalSyncData, syncEngine],
  );

  const handleUnauthorized = useCallback(
    (_error?: CedarApiError) => {
      if (statusRef.current === 'unauthenticated') {
        return;
      }
      const previousOwner = userRef.current?.id ?? readStoredSyncOwner() ?? undefined;
      const hadActiveOwner =
        statusRef.current === 'authenticated' ||
        userRef.current !== null ||
        readStoredSyncOwner() !== null;
      const hasPendingLocalWork = hasUnsyncedLocalWork(syncEngine, previousOwner);
      const epoch = ++authEpochRef.current;
      closeSyncWebSocket();
      clearCachedAuthUser();
      statusRef.current = 'unauthenticated';
      userRef.current = null;

      if (hasPendingLocalWork) {
        // Preserve unsynced IndexedDB outbox + owner marker so the user can re-sign in
        // without losing offline edits; if a different account signs in, ensureSyncCacheOwner wipes it.
        if (mountedRef.current) {
          setAuthState('unauthenticated', null, null);
        }
        return;
      }

      clearStoredSyncOwner();
      if (hadActiveOwner) {
        clearWorkspaceCachesForUser(previousOwner);
      }

      if (hadActiveOwner) {
        void runClearLocalSyncData().finally(() => {
          if (mountedRef.current && authEpochRef.current === epoch) {
            setAuthState('unauthenticated', null, null);
          }
        });
      } else if (mountedRef.current) {
        setAuthState('unauthenticated', null, null);
      }
    },
    [closeSyncWebSocket, runClearLocalSyncData, setAuthState, syncEngine],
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
        clearCachedAuthUser();
        const previousOwner = userRef.current?.id ?? readStoredSyncOwner() ?? undefined;
        const hadActiveOwner = userRef.current !== null || readStoredSyncOwner() !== null;
        const hasPendingLocalWork = hasUnsyncedLocalWork(syncEngine, previousOwner);
        if (hadActiveOwner && !hasPendingLocalWork) {
          clearStoredSyncOwner();
          clearWorkspaceCachesForUser(previousOwner);
          await runClearLocalSyncData();
          if (!mountedRef.current || authEpochRef.current !== epoch) {
            return null;
          }
        }
        setAuthState('unauthenticated', null, null);
        return null;
      }

      await ensureSyncCacheOwner(session.user.id);
      if (!mountedRef.current || authEpochRef.current !== epoch) {
        return null;
      }

      writeCachedAuthUser(session.user);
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

      if (isUnauthorizedError(error)) {
        closeSyncWebSocket();
        clearCachedAuthUser();
        const previousOwner = userRef.current?.id ?? readStoredSyncOwner() ?? undefined;
        const hadActiveOwner = userRef.current !== null || readStoredSyncOwner() !== null;
        const hasPendingLocalWork = hasUnsyncedLocalWork(syncEngine, previousOwner);
        if (hadActiveOwner && !hasPendingLocalWork) {
          clearStoredSyncOwner();
          clearWorkspaceCachesForUser(previousOwner);
          await runClearLocalSyncData();
          if (!mountedRef.current || authEpochRef.current !== epoch) {
            return null;
          }
        }
        setAuthState('unauthenticated', null, null);
        return null;
      }

      if (statusRef.current === 'loading') {
        const cachedUser = isBrowserOffline() ? readCachedAuthUser() : null;
        if (cachedUser !== null && readStoredSyncOwner() === cachedUser.id) {
          closeSyncWebSocket();
          setAuthState('authenticated', cachedUser, null);
          return cachedUser;
        }
        closeSyncWebSocket();
        setAuthState('unauthenticated', null, null);
        return null;
      }

      return userRef.current;
    }
  }, [
    apiClient,
    closeSyncWebSocket,
    ensureSyncCacheOwner,
    fetchCreditsSafely,
    runClearLocalSyncData,
    setAuthState,
    syncEngine,
  ]);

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
    const baseUrl = apiClient.baseUrl ?? appEnv.apiUrl;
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
        onAuthCheckNeeded: () => {
          wsOptions?.onAuthCheckNeeded?.();
          void refreshSession();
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
  }, [
    status,
    isWsEnabled,
    apiClient.baseUrl,
    syncEngine,
    handleUnauthorized,
    refreshSession,
    closeSyncWebSocket,
  ]);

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

      await ensureSyncCacheOwner(resolvedUser.id);
      if (!mountedRef.current || authEpochRef.current !== epoch) {
        return response;
      }

      writeCachedAuthUser(resolvedUser);
      setAuthState('authenticated', resolvedUser);
      await fetchCreditsSafely(epoch);

      if (mountedRef.current && authEpochRef.current === epoch) {
        void syncEngine.syncNow().catch(() => undefined);
      }

      return response;
    },
    [
      apiClient,
      ensureSyncCacheOwner,
      fetchCreditsSafely,
      handleUnauthorized,
      setAuthState,
      syncEngine,
    ],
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
        await ensureSyncCacheOwner(activeUser.id);
        if (!mountedRef.current || authEpochRef.current !== epoch) {
          return response;
        }

        writeCachedAuthUser(activeUser);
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
    [
      apiClient,
      closeSyncWebSocket,
      ensureSyncCacheOwner,
      fetchCreditsSafely,
      setAuthState,
      syncEngine,
    ],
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

    const previousOwner = userRef.current?.id ?? readStoredSyncOwner() ?? undefined;
    clearCachedAuthUser();
    clearStoredSyncOwner();
    clearWorkspaceCachesForUser(previousOwner);
    await runClearLocalSyncData();

    if (mountedRef.current) {
      setAuthState('unauthenticated', null, null);
    } else {
      statusRef.current = 'unauthenticated';
      userRef.current = null;
    }
  }, [apiClient, closeSyncWebSocket, runClearLocalSyncData, setAuthState]);

  const authStateValue = useMemo<AuthStateValue>(
    () => ({
      status,
      user,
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
      refreshSession,
      refreshCredits,
      signInEmail,
      signUpEmail,
      signInWithGoogle,
      signOut,
    ],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      ...authStateValue,
      credits,
    }),
    [authStateValue, credits],
  );

  return (
    <AuthStateContext.Provider value={authStateValue}>
      <AuthContext.Provider value={value}>
        <CreditsContext.Provider value={credits}>{children}</CreditsContext.Provider>
      </AuthContext.Provider>
    </AuthStateContext.Provider>
  );
}

export function useCredits(): CreditSummary | null {
  return useContext(CreditsContext);
}

export function useOptionalAuthState(): AuthStateValue | null {
  return useContext(AuthStateContext);
}

export function useAuthState(): AuthStateValue {
  const context = useContext(AuthStateContext);
  if (!context) {
    throw new Error('useAuthState must be used within an AuthProvider');
  }
  return context;
}

export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

export type { AuthActionResponse, AuthUser, SignInEmailInput, SignUpEmailInput };
