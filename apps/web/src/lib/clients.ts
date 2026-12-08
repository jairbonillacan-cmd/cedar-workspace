import {
  type CedarApiClient,
  type CedarApiClientOptions,
  type CedarApiError,
  createCedarApiClient,
} from '@cedar/api-client/lite';
import type { SyncEntityType, SyncHintEvent } from '@cedar/domain';
import { SYNC_ENTITY_TYPES } from '@cedar/domain/constants';
import {
  type CreateSyncEngineOptions,
  InMemorySyncStorage,
  IndexedDbSyncStorage,
  type SyncEngine,
  type SyncSnapshot,
  type SyncStorageAdapter,
  type SyncTransport,
  createSyncEngine,
} from '@cedar/sync-core';
import {
  type ReactNode,
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { appEnv } from './env';

export type UnauthorizedListener = (error: CedarApiError) => void;

export interface CreateWebApiClientOptions extends Omit<CedarApiClientOptions, 'baseUrl'> {
  readonly baseUrl?: string;
}

export type WebSyncEngineOptions = Omit<CreateSyncEngineOptions, 'storage' | 'transport'>;

export interface WebClients {
  readonly apiClient: CedarApiClient;
  readonly syncEngine: SyncEngine;
  readonly subscribeUnauthorized: (listener: UnauthorizedListener) => () => void;
  readonly notifyUnauthorized: (error: CedarApiError) => void;
}

export interface CreateWebClientsOptions {
  readonly apiClient?: CedarApiClient;
  readonly syncEngine?: SyncEngine;
  readonly storage?: SyncStorageAdapter;
  readonly apiClientOptions?: CreateWebApiClientOptions;
  readonly syncEngineOptions?: WebSyncEngineOptions;
  readonly onUnauthorized?: UnauthorizedListener;
}

export type SyncWebSocketState = 'connecting' | 'open' | 'reconnecting' | 'closed';

export const LIVE_HINT_EVENT_NAME = 'cedar-live-hint';

export interface NotificationHintEvent {
  readonly type: 'NOTIFICATION';
  readonly notificationId?: string;
  readonly kind?: string;
  readonly timestamp?: string;
}

export type CedarLiveHintEvent = SyncHintEvent | NotificationHintEvent;

export interface SyncWebSocketLike {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send?: (data: string) => void;
  close: (code?: number, reason?: string) => void;
}

export type SyncWebSocketFactory = (url: string) => SyncWebSocketLike;

export interface ConnectSyncWebSocketOptions {
  readonly clientId?: string;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly jitterRatio?: number;
  readonly maxRetries?: number;
  readonly isOnline?: () => boolean;
  readonly webSocketFactory?: SyncWebSocketFactory;
  readonly onStateChange?: (state: SyncWebSocketState) => void;
  readonly onUnauthorizedClose?: () => void;
  readonly onAuthCheckNeeded?: () => void;
}

export interface SyncWebSocketHandle {
  readonly url: string;
  readonly close: () => void;
  readonly getState: () => SyncWebSocketState;
}

const DEFAULT_WS_BASE_DELAY_MS = 1_000;
const DEFAULT_WS_MAX_DELAY_MS = 30_000;
const DEFAULT_WS_JITTER_RATIO = 0.2;
const DEFAULT_WS_STABLE_OPEN_MS = 10_000;
const DEFAULT_WS_HEARTBEAT_INTERVAL_MS = 30_000;
const DEFAULT_WS_PONG_TIMEOUT_MS = 10_000;
const WS_CLOSE_NORMAL = 1000;
const WS_CLOSE_ABNORMAL = 1006;
const WS_CLOSE_POLICY_VIOLATION = 1008;
const WS_CLOSE_HEARTBEAT_TIMEOUT = 4000;
const WS_CLOSE_UNAUTHORIZED = 4401;
const WS_CLOSE_TOO_MANY_CONNECTIONS = 4409;
const MAX_CONSECUTIVE_ABNORMAL_CLOSES_BEFORE_AUTH_CHECK = 4;
const SYNC_ENTITY_TYPE_SET: ReadonlySet<string> = new Set(SYNC_ENTITY_TYPES);
const ISO_DATETIME_WITH_OFFSET_RE =
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function parseSyncHintEvent(value: unknown): SyncHintEvent | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  if (
    raw.type !== 'SYNC_HINT' ||
    typeof raw.seq !== 'number' ||
    !Number.isInteger(raw.seq) ||
    raw.seq < 0
  ) {
    return null;
  }

  let entityType: SyncEntityType | undefined;
  if (raw.entityType !== undefined) {
    if (typeof raw.entityType !== 'string' || !SYNC_ENTITY_TYPE_SET.has(raw.entityType)) {
      return null;
    }
    entityType = raw.entityType as SyncEntityType;
  }

  let entityId: string | undefined;
  if (raw.entityId !== undefined) {
    if (typeof raw.entityId !== 'string') {
      return null;
    }
    const trimmed = raw.entityId.trim();
    if (trimmed.length < 1 || trimmed.length > 128) {
      return null;
    }
    entityId = trimmed;
  }

  let timestamp: string | undefined;
  if (raw.timestamp !== undefined) {
    if (
      typeof raw.timestamp !== 'string' ||
      !ISO_DATETIME_WITH_OFFSET_RE.test(raw.timestamp) ||
      Number.isNaN(Date.parse(raw.timestamp))
    ) {
      return null;
    }
    timestamp = raw.timestamp;
  }

  return {
    type: 'SYNC_HINT',
    seq: raw.seq,
    ...(entityType !== undefined ? { entityType } : {}),
    ...(entityId !== undefined ? { entityId } : {}),
    ...(timestamp !== undefined ? { timestamp } : {}),
  };
}

function isBrowserOnline(): boolean {
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
}

function decodeWsMessageData(data: unknown): string | null {
  if (typeof data === 'string') {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    try {
      return new TextDecoder().decode(data);
    } catch {
      return null;
    }
  }
  if (ArrayBuffer.isView(data)) {
    try {
      return new TextDecoder().decode(data);
    } catch {
      return null;
    }
  }
  return null;
}

function createDefaultWebSyncStorage(): SyncStorageAdapter {
  return typeof indexedDB !== 'undefined' ? new IndexedDbSyncStorage() : new InMemorySyncStorage();
}

/**
 * Creates a typed Cedar API client configured for the web runtime (`credentials: 'include'`).
 */
export function createWebApiClient(options: CreateWebApiClientOptions = {}): CedarApiClient {
  return createCedarApiClient({
    ...options,
    baseUrl: options.baseUrl ?? appEnv.apiUrl,
  });
}

/**
 * Adapts `CedarApiClient` sync and attachment endpoints to the `@cedar/sync-core` `SyncTransport` contract.
 */
export function createWebSyncTransport(apiClient: CedarApiClient): SyncTransport {
  return {
    push: (req) => apiClient.sync.push(req),
    pull: (cursor) => apiClient.sync.pull({ cursor }),
    presignAttachment: (input) => apiClient.attachments.presign(input),
    uploadAttachment: (url, data, headers) =>
      apiClient.attachments.uploadToPresignedUrl(url, data, headers),
    confirmAttachment: (id, input) => apiClient.attachments.confirm(id, input),
    deleteAttachment: (id) => apiClient.attachments.remove(id),
  };
}

/**
 * Creates an offline-first `SyncEngine` backed by IndexedDB in browsers (falling back to in-memory storage).
 */
export function createWebSyncEngine(
  apiClient: CedarApiClient,
  storage?: SyncStorageAdapter,
  options?: WebSyncEngineOptions,
): SyncEngine {
  return createSyncEngine({
    ...options,
    storage: storage ?? createDefaultWebSyncStorage(),
    transport: createWebSyncTransport(apiClient),
    isOnline: options?.isOnline ?? isBrowserOnline,
  });
}

/**
 * Builds the `ws(s)://<apiHost>/v1/sync/ws` URL from an HTTP(S) or WS(S) API base URL.
 * When `apiUrl` is empty (same-origin deployment), resolves directly against `window.location.host`.
 */
export function buildSyncWebSocketUrl(apiUrl: string, clientId?: string): string {
  const trimmedApiUrl = apiUrl.trim();
  const hasWindowLocation =
    typeof window !== 'undefined' &&
    typeof window.location?.host === 'string' &&
    window.location.host.length > 0;

  let parsed: URL;
  if (trimmedApiUrl.length === 0) {
    if (hasWindowLocation) {
      const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      parsed = new URL(`${wsProtocol}//${window.location.host}/v1/sync/ws`);
    } else {
      const fallback = appEnv.apiUrl.trim() || 'http://localhost:8787';
      parsed = new URL(fallback);
    }
  } else {
    const originBase = hasWindowLocation
      ? `${window.location.protocol === 'https:' ? 'https:' : 'http:'}//${window.location.host}`
      : appEnv.apiUrl.trim() || 'http://localhost:8787';
    parsed = new URL(trimmedApiUrl, originBase);
  }

  if (parsed.protocol === 'https:') {
    parsed.protocol = 'wss:';
  } else if (parsed.protocol === 'http:') {
    parsed.protocol = 'ws:';
  }

  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = trimmedPath.endsWith('/v1/sync/ws') ? trimmedPath : `${trimmedPath}/v1/sync/ws`;

  if (clientId !== undefined && clientId.trim().length > 0) {
    parsed.searchParams.set('clientId', clientId.trim());
  }

  return parsed.toString();
}

/**
 * Connects to `ws(s)://<apiHost>/v1/sync/ws`, validates incoming frames with `parseSyncHintEvent`,
 * invokes `onHint`, and reconnects with exponential backoff until `.close()` is called.
 */
export function connectSyncWebSocket(
  apiUrl: string,
  onHint: (hint: SyncHintEvent) => void,
  options: ConnectSyncWebSocketOptions = {},
): SyncWebSocketHandle {
  const wsUrl = buildSyncWebSocketUrl(apiUrl, options.clientId);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_WS_BASE_DELAY_MS);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? DEFAULT_WS_MAX_DELAY_MS);
  const jitterRatio = Math.min(1, Math.max(0, options.jitterRatio ?? DEFAULT_WS_JITTER_RATIO));
  const maxRetries = options.maxRetries ?? Number.POSITIVE_INFINITY;
  const checkOnline = options.isOnline ?? isBrowserOnline;
  const createSocket: SyncWebSocketFactory | null =
    options.webSocketFactory ??
    (typeof globalThis.WebSocket === 'function'
      ? (targetUrl: string) => new globalThis.WebSocket(targetUrl)
      : null);

  let state: SyncWebSocketState = 'closed';
  let disposed = false;
  let retryAttempt = 0;
  let consecutiveAbnormalCloses = 0;
  let openedSinceLastConnect = false;
  let activeSocket: SyncWebSocketLike | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let stableOpenTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  let pongTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let waitingForOnline = false;
  let waitingForVisibility = false;
  let deferredReconnectForVisibility = false;
  let evictedByTooManyConnections = false;

  function setState(next: SyncWebSocketState): void {
    if (state !== next) {
      state = next;
      options.onStateChange?.(next);
    }
  }

  function isDocumentHidden(): boolean {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function clearStableOpenTimer(): void {
    if (stableOpenTimer !== null) {
      clearTimeout(stableOpenTimer);
      stableOpenTimer = null;
    }
  }

  function clearPongTimeout(): void {
    if (pongTimeoutTimer !== null) {
      clearTimeout(pongTimeoutTimer);
      pongTimeoutTimer = null;
    }
  }

  function clearHeartbeatTimers(): void {
    if (heartbeatInterval !== null) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
    clearPongTimeout();
  }

  function handleWindowOnline(): void {
    if (!waitingForOnline || disposed) {
      return;
    }
    detachOnlineListener();
    clearReconnectTimer();
    if (isDocumentHidden()) {
      deferredReconnectForVisibility = true;
      setState('reconnecting');
      attachVisibilityListener();
      return;
    }
    openSocket();
  }

  function attachOnlineListener(): void {
    if (waitingForOnline || typeof window === 'undefined') {
      return;
    }
    waitingForOnline = true;
    window.addEventListener('online', handleWindowOnline);
  }

  function detachOnlineListener(): void {
    if (!waitingForOnline || typeof window === 'undefined') {
      return;
    }
    waitingForOnline = false;
    window.removeEventListener('online', handleWindowOnline);
  }

  function handleVisibilityChange(): void {
    if (disposed || isDocumentHidden()) {
      return;
    }
    if (!deferredReconnectForVisibility && !evictedByTooManyConnections) {
      return;
    }
    const wasEvicted = evictedByTooManyConnections;
    deferredReconnectForVisibility = false;
    evictedByTooManyConnections = false;
    detachVisibilityListener();
    clearReconnectTimer();
    if (wasEvicted) {
      retryAttempt = 0;
    }
    openSocket();
  }

  function attachVisibilityListener(): void {
    if (waitingForVisibility || typeof document === 'undefined') {
      return;
    }
    waitingForVisibility = true;
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  function detachVisibilityListener(): void {
    if (!waitingForVisibility || typeof document === 'undefined') {
      return;
    }
    waitingForVisibility = false;
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  }

  function detachSocket(socket: SyncWebSocketLike): void {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
  }

  function handleHeartbeatTimeout(socket: SyncWebSocketLike): void {
    if (disposed || activeSocket !== socket) {
      return;
    }
    clearHeartbeatTimers();
    clearStableOpenTimer();
    detachSocket(socket);
    activeSocket = null;
    try {
      socket.close(WS_CLOSE_HEARTBEAT_TIMEOUT, 'Heartbeat timeout');
    } catch {
      // Ignore close errors on stale or already-closing sockets.
    }
    scheduleReconnect();
  }

  function startHeartbeat(socket: SyncWebSocketLike): void {
    clearHeartbeatTimers();
    if (typeof socket.send !== 'function') {
      return;
    }
    heartbeatInterval = setInterval(() => {
      if (disposed || activeSocket !== socket || state !== 'open') {
        clearHeartbeatTimers();
        return;
      }
      try {
        socket.send?.('ping');
      } catch {
        handleHeartbeatTimeout(socket);
        return;
      }
      clearPongTimeout();
      pongTimeoutTimer = setTimeout(() => {
        pongTimeoutTimer = null;
        handleHeartbeatTimeout(socket);
      }, DEFAULT_WS_PONG_TIMEOUT_MS);
    }, DEFAULT_WS_HEARTBEAT_INTERVAL_MS);
  }

  function computeReconnectDelay(): number {
    const raw = Math.min(maxDelayMs, baseDelayMs * 2 ** retryAttempt);
    retryAttempt += 1;
    if (jitterRatio <= 0 || raw <= 0) {
      return Math.round(raw);
    }
    const factor = 1 + (Math.random() * 2 - 1) * jitterRatio;
    return Math.max(0, Math.round(raw * factor));
  }

  function scheduleReconnect(): void {
    if (disposed || createSocket === null) {
      setState('closed');
      return;
    }
    if (retryAttempt >= maxRetries) {
      setState('closed');
      return;
    }

    setState('reconnecting');

    if (!checkOnline()) {
      attachOnlineListener();
      return;
    }

    if (isDocumentHidden()) {
      deferredReconnectForVisibility = true;
      clearReconnectTimer();
      attachVisibilityListener();
      return;
    }

    const delayMs = computeReconnectDelay();
    clearReconnectTimer();
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (disposed) {
        return;
      }
      if (!checkOnline()) {
        attachOnlineListener();
        return;
      }
      if (isDocumentHidden()) {
        deferredReconnectForVisibility = true;
        attachVisibilityListener();
        return;
      }
      openSocket();
    }, delayMs);
  }

  function openSocket(): void {
    if (disposed || createSocket === null) {
      setState('closed');
      return;
    }

    if (!checkOnline()) {
      setState('reconnecting');
      attachOnlineListener();
      return;
    }

    clearStableOpenTimer();
    clearHeartbeatTimers();
    setState('connecting');

    let socket: SyncWebSocketLike;
    try {
      socket = createSocket(wsUrl);
    } catch {
      scheduleReconnect();
      return;
    }

    openedSinceLastConnect = false;
    activeSocket = socket;

    socket.onopen = () => {
      if (disposed || activeSocket !== socket) {
        return;
      }
      openedSinceLastConnect = true;
      consecutiveAbnormalCloses = 0;
      setState('open');

      clearStableOpenTimer();
      stableOpenTimer = setTimeout(() => {
        stableOpenTimer = null;
        if (!disposed && activeSocket === socket && state === 'open') {
          retryAttempt = 0;
        }
      }, DEFAULT_WS_STABLE_OPEN_MS);

      startHeartbeat(socket);
    };

    socket.onmessage = (event) => {
      if (disposed || activeSocket !== socket) {
        return;
      }
      const raw = decodeWsMessageData(event.data);
      if (raw === null) {
        return;
      }
      const trimmed = raw.trim();
      if (trimmed === 'pong') {
        clearPongTimeout();
        return;
      }
      if (!trimmed.startsWith('{')) {
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return;
      }

      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        (parsed as Record<string, unknown>).type === 'pong'
      ) {
        clearPongTimeout();
        return;
      }

      const validated = parseSyncHintEvent(parsed);
      if (validated !== null) {
        onHint(validated);
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent(LIVE_HINT_EVENT_NAME, { detail: validated }));
        }
        return;
      }

      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        ((parsed as Record<string, unknown>).type === 'NOTIFICATION' ||
          (parsed as Record<string, unknown>).type === 'SYNC_HINT')
      ) {
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent(LIVE_HINT_EVENT_NAME, { detail: parsed }));
        }
      }
    };

    socket.onerror = () => {
      // Wait for onclose to schedule reconnect without duplicating timers.
    };

    socket.onclose = (event) => {
      clearStableOpenTimer();
      clearHeartbeatTimers();
      if (activeSocket === socket) {
        detachSocket(socket);
        activeSocket = null;
      }

      if (disposed) {
        setState('closed');
        return;
      }

      const closeCode = typeof event?.code === 'number' ? event.code : 0;
      if (closeCode === WS_CLOSE_TOO_MANY_CONNECTIONS) {
        // Tab was evicted because too many concurrent tabs are open; pause cleanly without logging out,
        // and reconnect automatically when the user returns to this tab.
        evictedByTooManyConnections = true;
        setState('closed');
        attachVisibilityListener();
        return;
      }

      if (closeCode === WS_CLOSE_UNAUTHORIZED || closeCode === WS_CLOSE_POLICY_VIOLATION) {
        setState('closed');
        options.onUnauthorizedClose?.();
        return;
      }

      if (closeCode === WS_CLOSE_ABNORMAL && !openedSinceLastConnect && checkOnline()) {
        consecutiveAbnormalCloses += 1;
        if (consecutiveAbnormalCloses >= MAX_CONSECUTIVE_ABNORMAL_CLOSES_BEFORE_AUTH_CHECK) {
          consecutiveAbnormalCloses = 0;
          options.onAuthCheckNeeded?.();
        }
      } else {
        consecutiveAbnormalCloses = 0;
      }

      scheduleReconnect();
    };
  }

  function close(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    deferredReconnectForVisibility = false;
    evictedByTooManyConnections = false;
    clearReconnectTimer();
    clearStableOpenTimer();
    clearHeartbeatTimers();
    detachOnlineListener();
    detachVisibilityListener();

    const socket = activeSocket;
    activeSocket = null;
    if (socket !== null) {
      detachSocket(socket);
      try {
        socket.close(WS_CLOSE_NORMAL, 'Client disconnect');
      } catch {
        // Ignore close errors on already-closing or uninitialized sockets.
      }
    }

    setState('closed');
  }

  if (createSocket !== null) {
    openSocket();
  }

  return {
    url: wsUrl,
    close,
    getState: () => state,
  };
}

/**
 * Constructs a coordinated pair of `CedarApiClient` and `SyncEngine` with shared 401 notification pub/sub.
 */
export function createWebClients(options: CreateWebClientsOptions = {}): WebClients {
  const unauthorizedListeners = new Set<UnauthorizedListener>();

  const notifyUnauthorized: UnauthorizedListener = (error) => {
    options.onUnauthorized?.(error);
    for (const listener of unauthorizedListeners) {
      try {
        listener(error);
      } catch {
        // Never allow one unauthorized listener to mask others.
      }
    }
  };

  const subscribeUnauthorized = (listener: UnauthorizedListener): (() => void) => {
    unauthorizedListeners.add(listener);
    return () => {
      unauthorizedListeners.delete(listener);
    };
  };

  const apiClient =
    options.apiClient ??
    createWebApiClient({
      ...options.apiClientOptions,
      onUnauthorized: (error) => {
        options.apiClientOptions?.onUnauthorized?.(error);
        notifyUnauthorized(error);
      },
    });

  const syncEngine =
    options.syncEngine ??
    createWebSyncEngine(apiClient, options.storage, options.syncEngineOptions);

  return {
    apiClient,
    syncEngine,
    subscribeUnauthorized,
    notifyUnauthorized,
  };
}

let singletonClients: WebClients | null = null;

export function getWebClients(): WebClients {
  if (!singletonClients) {
    singletonClients = createWebClients();
  }
  return singletonClients;
}

export function configureWebClients(clients: WebClients): void {
  singletonClients = clients;
}

export function resetWebClients(): void {
  singletonClients = null;
}

const ClientsContext = createContext<WebClients | null>(null);

export interface ClientsProviderProps {
  readonly clients?: WebClients;
  readonly apiClient?: CedarApiClient;
  readonly syncEngine?: SyncEngine;
  readonly storage?: SyncStorageAdapter;
  readonly apiClientOptions?: CreateWebApiClientOptions;
  readonly syncEngineOptions?: WebSyncEngineOptions;
  readonly onUnauthorized?: UnauthorizedListener;
  readonly children?: ReactNode;
}

export function ClientsProvider({
  clients,
  apiClient,
  syncEngine,
  storage,
  apiClientOptions,
  syncEngineOptions,
  onUnauthorized,
  children,
}: ClientsProviderProps): ReactNode {
  const hasOverrides =
    apiClient !== undefined ||
    syncEngine !== undefined ||
    storage !== undefined ||
    apiClientOptions !== undefined ||
    syncEngineOptions !== undefined;

  const value = useMemo<WebClients>(() => {
    if (clients !== undefined) {
      return clients;
    }
    if (!hasOverrides) {
      return getWebClients();
    }
    return createWebClients({
      apiClient,
      syncEngine,
      storage,
      apiClientOptions,
      syncEngineOptions,
    });
  }, [clients, hasOverrides, apiClient, syncEngine, storage, apiClientOptions, syncEngineOptions]);

  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;

  useEffect(() => {
    return value.subscribeUnauthorized((error) => {
      onUnauthorizedRef.current?.(error);
    });
  }, [value]);

  useEffect(() => {
    if (typeof value.syncEngine.initialize === 'function') {
      void value.syncEngine.initialize().catch(() => undefined);
    }
  }, [value.syncEngine]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleOnline = (): void => {
      void value.syncEngine.syncNow().catch(() => undefined);
    };

    const handleOffline = (): void => {
      if (typeof value.syncEngine.initialize === 'function') {
        void value.syncEngine.initialize().catch(() => undefined);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [value.syncEngine]);

  return createElement(ClientsContext.Provider, { value }, children);
}

export function useOptionalClients(): WebClients | null {
  return useContext(ClientsContext);
}

export function useClients(): WebClients {
  const context = useContext(ClientsContext);
  return context ?? getWebClients();
}

export function useApiClient(): CedarApiClient {
  return useClients().apiClient;
}

export function useSyncEngine(): SyncEngine {
  return useClients().syncEngine;
}

export function useSyncSnapshot(): SyncSnapshot {
  const syncEngine = useSyncEngine();

  const subscribe = useCallback(
    (onStoreChange: () => void) => syncEngine.subscribe(() => onStoreChange()),
    [syncEngine],
  );
  const getSnapshot = useCallback(() => syncEngine.getSnapshot(), [syncEngine]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export type {
  CedarApiClient,
  CedarApiClientOptions,
  CedarApiError,
  SyncEngine,
  SyncSnapshot,
  SyncStorageAdapter,
  SyncTransport,
};
