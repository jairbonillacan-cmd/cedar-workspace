import {
  type AuthActionResponse,
  type AuthSessionResponse,
  type AuthUser,
  type CedarApiClient,
  type FetchLike,
  createCedarApiClient,
} from '@cedar/api-client';
import type {
  CreditSummary,
  NoteAttachment,
  PresignAttachmentResponse,
  SyncHintEvent,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
} from '@cedar/domain';
import { InMemorySyncStorage } from '@cedar/sync-core';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../src/lib/auth-context';
import {
  ClientsProvider,
  type SyncWebSocketLike,
  buildSyncWebSocketUrl,
  connectSyncWebSocket,
  createWebApiClient,
  createWebSyncEngine,
  createWebSyncTransport,
  resetWebClients,
  useApiClient,
  useSyncEngine,
  useSyncSnapshot,
} from '../src/lib/clients';

const SAMPLE_USER: AuthUser = {
  id: 'user-ada',
  email: 'ada@example.com',
  name: 'Ada Lovelace',
  emailVerified: true,
  image: null,
};

const SAMPLE_CREDITS: CreditSummary = {
  planCode: 'beta_free',
  periodYm: '2026-12',
  monthlyAllowance: 100,
  monthlyUsed: 12,
  monthlyRemaining: 88,
  topupBalance: 25,
  totalRemaining: 113,
  storageBytesUsed: 1024,
  storageLimitBytes: 150 * 1024 * 1024,
  maxCalendars: 1,
  maxVoiceSecondsPerNote: 300,
  resetAt: '2027-01-01T00:00:00.000Z',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

class FakeWebSocket implements SyncWebSocketLike {
  readonly url: string;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  closedWith: { code?: number; reason?: string } | null = null;

  constructor(url: string) {
    this.url = url;
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }

  triggerMessage(data: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }

  triggerClose(code = 1006, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason } as CloseEvent);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closedWith = { code, reason };
  }
}

function setNavigatorOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    value: online,
  });
}

describe('createWebSyncTransport and createWebSyncEngine', () => {
  afterEach(() => {
    resetWebClients();
    vi.restoreAllMocks();
  });

  it('bridges SyncEngine attachment upload, push, and pull seamlessly through CedarApiClient', async () => {
    const storage = new InMemorySyncStorage();
    const presignResponse: PresignAttachmentResponse = {
      attachmentId: 'att-1',
      r2Key: 'users/user-ada/att-1.png',
      uploadUrl: 'https://uploads.example.com/put/att-1',
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      expiresAt: '2026-12-06T23:59:00.000Z',
    };
    const confirmedAttachment: NoteAttachment = {
      id: 'att-1',
      noteId: 'note-local-1',
      userId: SAMPLE_USER.id,
      kind: 'image',
      r2Key: 'users/user-ada/att-1.png',
      fileName: 'sketch.png',
      mimeType: 'image/png',
      sizeBytes: 4,
      durationSeconds: null,
      widthPx: 120,
      heightPx: 80,
      pageCount: null,
      extractedText: null,
      uploadStatus: 'uploaded',
      createdAt: '2026-12-06T22:00:00.000Z',
      updatedAt: '2026-12-06T22:00:00.000Z',
    };

    const pushCalls: unknown[] = [];
    const pullCalls: number[] = [];
    const uploadCalls: Array<{ url: string; headers: Record<string, string> }> = [];

    const mockApiClient = {
      baseUrl: 'https://api.example.com',
      attachments: {
        presign: vi.fn(async () => presignResponse),
        uploadToPresignedUrl: vi.fn(
          async (url: string, _body: Blob | ArrayBuffer, headers: Record<string, string>) => {
            uploadCalls.push({ url, headers });
          },
        ),
        confirm: vi.fn(async () => confirmedAttachment),
      },
      sync: {
        push: vi.fn(async (req: SyncPushRequest): Promise<SyncPushResponse> => {
          pushCalls.push(req);
          return {
            serverSeq: 10,
            serverTime: '2026-12-06T22:01:00.000Z',
            results: req.mutations.map((mutation) => ({
              mutationId: mutation.mutationId,
              entityType: mutation.entityType,
              entityId: mutation.entityId,
              status: 'applied' as const,
              serverVersion: 1,
              syncSeq: 10,
            })),
          };
        }),
        pull: vi.fn(
          async (params?: { cursor?: number; limit?: number }): Promise<SyncPullResponse> => {
            pullCalls.push(params?.cursor ?? 0);
            return {
              cursor: params?.cursor ?? 0,
              nextCursor: 11,
              hasMore: false,
              serverTime: '2026-12-06T22:01:05.000Z',
              changes: [
                {
                  syncSeq: 11,
                  entityType: 'note',
                  entityId: 'note-remote-1',
                  op: 'upsert',
                  version: 1,
                  data: {
                    userId: SAMPLE_USER.id,
                    title: 'Remote Note',
                    body: 'Pulled from server',
                    captureType: 'text',
                    aiEnabled: false,
                    aiStatus: 'none',
                    pinned: false,
                    archived: false,
                  },
                  updatedAt: '2026-12-06T22:01:05.000Z',
                  deletedAt: null,
                },
              ],
            };
          },
        ),
      },
    } as unknown as CedarApiClient;

    const transport = createWebSyncTransport(mockApiClient);
    expect(typeof transport.push).toBe('function');
    expect(typeof transport.pull).toBe('function');

    const engine = createWebSyncEngine(mockApiClient, storage, {
      isOnline: () => true,
      now: () => '2026-12-06T22:00:00.000Z',
    });

    await engine.saveNoteLocal({
      id: 'note-local-1',
      userId: SAMPLE_USER.id,
      title: 'Local Draft',
      body: 'Offline note body',
    });

    await engine.enqueueAttachment({
      id: 'queued-att-1',
      noteId: 'note-local-1',
      kind: 'image',
      fileName: 'sketch.png',
      mimeType: 'image/png',
      sizeBytes: 4,
      widthPx: 120,
      heightPx: 80,
      blob: new Uint8Array([1, 2, 3, 4]).buffer,
    });

    expect(engine.getSnapshot().pendingMutationsCount).toBe(1);
    expect(engine.getSnapshot().pendingAttachmentsCount).toBe(1);

    const synced = await engine.syncNow();

    expect(synced.state).toBe('idle');
    expect(synced.cursor).toBe(11);
    expect(synced.pendingMutationsCount).toBe(0);
    expect(synced.pendingAttachmentsCount).toBe(0);
    expect(synced.lastSyncedAt).toBe('2026-12-06T22:00:00.000Z');

    expect(mockApiClient.attachments.presign).toHaveBeenCalledTimes(1);
    expect(uploadCalls).toEqual([
      {
        url: 'https://uploads.example.com/put/att-1',
        headers: { 'Content-Type': 'image/png' },
      },
    ]);
    expect(mockApiClient.attachments.confirm).toHaveBeenCalledWith(
      'att-1',
      expect.objectContaining({
        attachmentId: 'att-1',
        noteId: 'note-local-1',
        sizeBytes: 4,
      }),
    );
    expect(pushCalls).toHaveLength(1);
    expect(pullCalls).toEqual([0]);

    const storedNotes = await storage.listNotes();
    expect(storedNotes.map((n) => n.id).sort()).toEqual(['note-local-1', 'note-remote-1']);
    const storedAttachments = await storage.listAttachments('note-local-1');
    expect(storedAttachments).toHaveLength(1);
    expect(storedAttachments[0]?.id).toBe('att-1');
  });
});

describe('ClientsProvider, useSyncSnapshot, and online/offline listeners', () => {
  beforeEach(() => {
    setNavigatorOnline(true);
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    setNavigatorOnline(true);
    resetWebClients();
    vi.restoreAllMocks();
  });

  function SyncHarness() {
    const apiClient = useApiClient();
    const syncEngine = useSyncEngine();
    const snapshot = useSyncSnapshot();

    return createElement(
      'div',
      null,
      createElement('span', { 'data-testid': 'base-url' }, apiClient.baseUrl),
      createElement('span', { 'data-testid': 'sync-state' }, snapshot.state),
      createElement('span', { 'data-testid': 'sync-cursor' }, String(snapshot.cursor)),
      createElement(
        'span',
        { 'data-testid': 'pending-mutations' },
        String(snapshot.pendingMutationsCount),
      ),
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            void syncEngine.saveNoteLocal({ id: 'n-1', body: 'Quick draft' });
          },
        },
        'save-note',
      ),
    );
  }

  it('reactively updates useSyncSnapshot and triggers syncNow on window online event', async () => {
    const storage = new InMemorySyncStorage();
    let pullCount = 0;

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/v1/sync/push')) {
        return jsonResponse({
          serverSeq: 4,
          serverTime: '2026-12-06T22:10:00.000Z',
          results: [
            {
              mutationId: 'mut-1',
              entityType: 'note',
              entityId: 'n-1',
              status: 'applied',
              serverVersion: 1,
              syncSeq: 4,
            },
          ],
        });
      }
      if (url.includes('/v1/sync/pull')) {
        pullCount += 1;
        return jsonResponse({
          cursor: 0,
          nextCursor: 5,
          hasMore: false,
          serverTime: '2026-12-06T22:10:01.000Z',
          changes: [],
        });
      }
      return jsonResponse({ ok: true });
    };

    const apiClient = createWebApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl,
    });
    const syncEngine = createWebSyncEngine(apiClient, storage, {
      generateId: () => 'mut-1',
    });

    render(createElement(ClientsProvider, { apiClient, syncEngine }, createElement(SyncHarness)));

    expect(screen.getByTestId('base-url')).toHaveTextContent('https://api.example.com');
    expect(screen.getByTestId('sync-state')).toHaveTextContent('idle');
    expect(screen.getByTestId('pending-mutations')).toHaveTextContent('0');

    // Go offline and verify offline listener updates snapshot
    act(() => {
      setNavigatorOnline(false);
      window.dispatchEvent(new Event('offline'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('sync-state')).toHaveTextContent('offline');
    });

    // Save a local note while offline
    fireEvent.click(screen.getByText('save-note'));

    await waitFor(() => {
      expect(screen.getByTestId('pending-mutations')).toHaveTextContent('1');
    });

    // Regain connectivity -> online event triggers syncEngine.syncNow()
    act(() => {
      setNavigatorOnline(true);
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('sync-state')).toHaveTextContent('idle');
      expect(screen.getByTestId('pending-mutations')).toHaveTextContent('0');
      expect(screen.getByTestId('sync-cursor')).toHaveTextContent('5');
    });

    expect(pullCount).toBe(1);
  });
});

describe('connectSyncWebSocket and buildSyncWebSocketUrl', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('converts HTTP/HTTPS API URLs to WS/WSS /v1/sync/ws endpoints', () => {
    expect(buildSyncWebSocketUrl('http://localhost:8787')).toBe('ws://localhost:8787/v1/sync/ws');
    expect(buildSyncWebSocketUrl('https://api.example.com/')).toBe(
      'wss://api.example.com/v1/sync/ws',
    );
    expect(buildSyncWebSocketUrl('https://api.example.com/v2/', 'tab-1')).toBe(
      'wss://api.example.com/v2/v1/sync/ws?clientId=tab-1',
    );
  });

  it('parses SyncHintEventSchema frames, ignores malformed frames, and reconnects with exponential backoff', () => {
    const sockets: FakeWebSocket[] = [];
    const hints: SyncHintEvent[] = [];

    const handle = connectSyncWebSocket(
      'https://api.example.com',
      (hint) => {
        hints.push(hint);
      },
      {
        baseDelayMs: 500,
        maxDelayMs: 4_000,
        jitterRatio: 0,
        isOnline: () => true,
        webSocketFactory: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
      },
    );

    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe('wss://api.example.com/v1/sync/ws');

    sockets[0]?.triggerOpen();
    expect(handle.getState()).toBe('open');

    // Valid SYNC_HINT frame
    sockets[0]?.triggerMessage(JSON.stringify({ type: 'SYNC_HINT', seq: 42, entityType: 'note' }));
    // Non-JSON pong & invalid frames should be safely ignored
    sockets[0]?.triggerMessage('pong');
    sockets[0]?.triggerMessage('{not-valid-json');
    sockets[0]?.triggerMessage(JSON.stringify({ type: 'OTHER', seq: 99 }));

    expect(hints).toEqual([{ type: 'SYNC_HINT', seq: 42, entityType: 'note' }]);

    // First unexpected disconnect -> 500ms backoff
    sockets[0]?.triggerClose(1006);
    expect(handle.getState()).toBe('reconnecting');

    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);

    // Second disconnect before open -> 1000ms backoff
    sockets[1]?.triggerClose(1006);
    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);

    // Reopening resets backoff back to 500ms
    sockets[2]?.triggerOpen();
    sockets[2]?.triggerClose(1006);
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(4);

    // Clean close tears down active socket and stops all reconnects
    handle.close();
    expect(handle.getState()).toBe('closed');
    expect(sockets[3]?.closedWith).toEqual({ code: 1000, reason: 'Client disconnect' });

    vi.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(4);
  });

  it('stops reconnecting and calls onUnauthorizedClose on close code 4401', () => {
    const sockets: FakeWebSocket[] = [];
    const onUnauthorizedClose = vi.fn();

    const handle = connectSyncWebSocket('http://localhost:8787', vi.fn(), {
      baseDelayMs: 250,
      jitterRatio: 0,
      isOnline: () => true,
      onUnauthorizedClose,
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    sockets[0]?.triggerClose(4401, 'Unauthorized');

    expect(onUnauthorizedClose).toHaveBeenCalledTimes(1);
    expect(handle.getState()).toBe('closed');

    vi.advanceTimersByTime(10_000);
    expect(sockets).toHaveLength(1);
  });
});

describe('AuthProvider and useAuth lifecycle', () => {
  beforeEach(() => {
    setNavigatorOnline(true);
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    resetWebClients();
    vi.restoreAllMocks();
  });

  interface AuthHarnessProps {
    readonly onError?: (error: unknown) => void;
  }

  function AuthHarness(props: AuthHarnessProps) {
    const { onError } = props;
    const auth = useAuth();
    const apiClient = useApiClient();

    return createElement(
      'div',
      null,
      createElement('span', { 'data-testid': 'auth-status' }, auth.status),
      createElement('span', { 'data-testid': 'auth-email' }, auth.user?.email ?? 'none'),
      createElement(
        'span',
        { 'data-testid': 'auth-credits' },
        auth.credits ? String(auth.credits.totalRemaining) : 'none',
      ),
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            void auth
              .signInEmail({
                email: 'ada@example.com',
                password: 'correct-horse-battery-staple',
                turnstileToken: 'turnstile-ok',
              })
              .catch((err) => onError?.(err));
          },
        },
        'sign-in',
      ),
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            void auth
              .signUpEmail({
                name: 'Ada Lovelace',
                email: 'ada@example.com',
                password: 'correct-horse-battery-staple',
                turnstileToken: 'turnstile-ok',
              })
              .catch((err) => onError?.(err));
          },
        },
        'sign-up',
      ),
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            void auth
              .signInWithGoogle('http://localhost:5173/notes')
              .catch((err) => onError?.(err));
          },
        },
        'google-sign-in',
      ),
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            void auth.signOut();
          },
        },
        'sign-out',
      ),
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            void auth.refreshCredits().catch((err) => onError?.(err));
          },
        },
        'refresh-credits',
      ),
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            void apiClient.notes.list().catch((err) => onError?.(err));
          },
        },
        'trigger-protected-api',
      ),
    );
  }

  it('bootstraps session -> fetches credits -> opens sync WS -> signOut clears local storage and closes WS', async () => {
    const storage = new InMemorySyncStorage();
    const sockets: FakeWebSocket[] = [];
    let sessionActive = true;
    let signOutCalls = 0;
    let creditsTotal = SAMPLE_CREDITS.totalRemaining;

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        const payload: AuthSessionResponse = sessionActive
          ? {
              session: {
                id: 'sess-1',
                userId: SAMPLE_USER.id,
                expiresAt: '2026-12-07T00:00:00.000Z',
              },
              user: SAMPLE_USER,
            }
          : null;
        return jsonResponse(payload);
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse({
          ...SAMPLE_CREDITS,
          totalRemaining: creditsTotal,
        });
      }
      if (url.includes('/api/auth/sign-out')) {
        signOutCalls += 1;
        sessionActive = false;
        return jsonResponse({ success: true });
      }
      if (url.includes('/v1/sync/push')) {
        return jsonResponse({
          serverSeq: 19,
          serverTime: '2026-12-06T22:19:00.000Z',
          results: [
            {
              mutationId: 'seed-mut-1',
              entityType: 'note',
              entityId: 'private-note-1',
              status: 'applied',
              serverVersion: 1,
              syncSeq: 19,
            },
          ],
        });
      }
      if (url.includes('/v1/sync/pull')) {
        return jsonResponse({
          cursor: 0,
          nextCursor: 20,
          hasMore: false,
          serverTime: '2026-12-06T22:20:00.000Z',
          changes: [],
        });
      }
      return jsonResponse({ ok: true });
    };

    const apiClient = createCedarApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl,
    });
    let idCounter = 0;
    const syncEngine = createWebSyncEngine(apiClient, storage, {
      syncHintDebounceMs: 0,
      generateId: () => `seed-mut-${++idCounter}`,
    });

    // Seed local storage with a note belonging to the signed-in user
    await syncEngine.saveNoteLocal({
      id: 'private-note-1',
      userId: SAMPLE_USER.id,
      body: 'Sensitive note that must be wiped on sign-out',
    });
    expect(await storage.listNotes()).toHaveLength(1);

    render(
      createElement(
        ClientsProvider,
        { apiClient, syncEngine },
        createElement(
          AuthProvider,
          {
            syncWebSocket: {
              webSocketFactory: (url) => {
                const ws = new FakeWebSocket(url);
                sockets.push(ws);
                return ws;
              },
            },
          },
          createElement(AuthHarness),
        ),
      ),
    );

    expect(screen.getByTestId('auth-status')).toHaveTextContent('loading');
    expect(sockets).toHaveLength(0);

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated');
      expect(screen.getByTestId('auth-email')).toHaveTextContent('ada@example.com');
      expect(screen.getByTestId('auth-credits')).toHaveTextContent('113');
    });

    // WebSocket connects once authenticated (after passive effect flush)
    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    expect(sockets[0]?.url).toBe('wss://api.example.com/v1/sync/ws');

    // Sending a SYNC_HINT over WebSocket triggers syncEngine.handleSyncHint -> pull
    act(() => {
      sockets[0]?.triggerOpen();
      sockets[0]?.triggerMessage(JSON.stringify({ type: 'SYNC_HINT', seq: 20 }));
    });

    await waitFor(() => {
      expect(syncEngine.getSnapshot().cursor).toBe(20);
    });

    // Refresh credits updates reactive credits state
    creditsTotal = 99;
    fireEvent.click(screen.getByText('refresh-credits'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-credits')).toHaveTextContent('99');
    });

    // Add an unsynced local draft right before sign-out so both cached notes and outbox are verified wiped
    await syncEngine.saveNoteLocal({
      id: 'private-note-2',
      userId: SAMPLE_USER.id,
      body: 'Unsynced draft before sign-out',
    });
    expect(await storage.listOutboxMutations()).toHaveLength(1);

    // Sign out clears IndexedDB/storage cache, closes WebSocket, and sets unauthenticated
    fireEvent.click(screen.getByText('sign-out'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('unauthenticated');
      expect(screen.getByTestId('auth-email')).toHaveTextContent('none');
      expect(screen.getByTestId('auth-credits')).toHaveTextContent('none');
    });

    expect(signOutCalls).toBe(1);
    expect(sockets[0]?.closedWith).toEqual({ code: 1000, reason: 'Client disconnect' });
    expect(await storage.listNotes({ includeDeleted: true })).toEqual([]);
    expect(await storage.listOutboxMutations()).toEqual([]);
    expect(await storage.getCursor()).toBe(0);
    expect(syncEngine.getSnapshot().cursor).toBe(0);
    expect(syncEngine.getSnapshot().pendingMutationsCount).toBe(0);
  });

  it('signs in with email (Turnstile header + session + credits + initial syncNow) and supports Google OAuth redirect', async () => {
    const storage = new InMemorySyncStorage();
    let signedIn = false;
    let receivedTurnstileHeader: string | null = null;
    let syncPullCalls = 0;
    const redirectedUrls: string[] = [];

    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        if (!signedIn) {
          return jsonResponse(null);
        }
        return jsonResponse({
          session: {
            id: 'sess-2',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-07T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/api/auth/sign-in/email')) {
        const headers = new Headers(init?.headers);
        receivedTurnstileHeader = headers.get('x-turnstile-token');
        signedIn = true;
        const body: AuthActionResponse = {
          user: SAMPLE_USER,
          token: 'session-tok',
        };
        return jsonResponse(body);
      }
      if (url.includes('/api/auth/sign-in/social')) {
        return jsonResponse({
          url: 'https://accounts.example.com/oauth2/authorize?state=xyz',
          redirect: true,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/sync/pull')) {
        syncPullCalls += 1;
        return jsonResponse({
          cursor: 0,
          nextCursor: 3,
          hasMore: false,
          serverTime: '2026-12-06T22:30:00.000Z',
          changes: [],
        });
      }
      return jsonResponse({ ok: true });
    };

    render(
      createElement(
        ClientsProvider,
        {
          storage,
          apiClientOptions: { baseUrl: 'https://api.example.com', fetchImpl },
        },
        createElement(
          AuthProvider,
          {
            syncWebSocket: false,
            navigateToExternalUrl: (url) => {
              redirectedUrls.push(url);
            },
          },
          createElement(AuthHarness),
        ),
      ),
    );

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('unauthenticated');
    });

    // Sign in with email
    fireEvent.click(screen.getByText('sign-in'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated');
      expect(screen.getByTestId('auth-email')).toHaveTextContent('ada@example.com');
      expect(screen.getByTestId('auth-credits')).toHaveTextContent('113');
    });

    expect(receivedTurnstileHeader).toBe('turnstile-ok');
    await waitFor(() => {
      expect(syncPullCalls).toBe(1);
    });

    // Trigger Google OAuth sign-in redirect
    fireEvent.click(screen.getByText('google-sign-in'));

    await waitFor(() => {
      expect(redirectedUrls).toEqual(['https://accounts.example.com/oauth2/authorize?state=xyz']);
    });
  });

  it('transitions cleanly to unauthenticated on 401 via apiClient onUnauthorized without infinite loops', async () => {
    const storage = new InMemorySyncStorage();
    const sockets: FakeWebSocket[] = [];
    let getSessionCalls = 0;
    let signOutCalls = 0;
    const onUnauthorizedProp = vi.fn();

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        getSessionCalls += 1;
        return jsonResponse({
          session: {
            id: 'sess-3',
            userId: SAMPLE_USER.id,
            expiresAt: '2026-12-07T00:00:00.000Z',
          },
          user: SAMPLE_USER,
        });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/api/auth/sign-out')) {
        signOutCalls += 1;
        return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Expired' } }, 401);
      }
      if (url.includes('/v1/notes')) {
        return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Session expired' } }, 401);
      }
      return jsonResponse({ ok: true });
    };

    const capturedErrors: unknown[] = [];

    render(
      createElement(
        ClientsProvider,
        {
          storage,
          apiClientOptions: { baseUrl: 'https://api.example.com', fetchImpl },
          onUnauthorized: onUnauthorizedProp,
        },
        createElement(
          AuthProvider,
          {
            syncWebSocket: {
              webSocketFactory: (url) => {
                const ws = new FakeWebSocket(url);
                sockets.push(ws);
                return ws;
              },
            },
          },
          createElement(AuthHarness, {
            onError: (err) => capturedErrors.push(err),
          }),
        ),
      ),
    );

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated');
      expect(sockets).toHaveLength(1);
    });
    expect(getSessionCalls).toBe(1);

    // Trigger a protected API call that responds 401
    fireEvent.click(screen.getByText('trigger-protected-api'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('unauthenticated');
      expect(screen.getByTestId('auth-email')).toHaveTextContent('none');
      expect(screen.getByTestId('auth-credits')).toHaveTextContent('none');
    });

    // No signOut or follow-up getSession loop occurred; WebSocket was closed cleanly
    expect(getSessionCalls).toBe(1);
    expect(signOutCalls).toBe(0);
    expect(onUnauthorizedProp).toHaveBeenCalledTimes(1);
    expect(capturedErrors).toHaveLength(1);
    expect(sockets[0]?.closedWith).toEqual({ code: 1000, reason: 'Client disconnect' });

    // A second 401 while already unauthenticated does not cause any loop
    fireEvent.click(screen.getByText('trigger-protected-api'));
    await waitFor(() => {
      expect(capturedErrors).toHaveLength(2);
    });
    expect(screen.getByTestId('auth-status')).toHaveTextContent('unauthenticated');
    expect(getSessionCalls).toBe(1);
    expect(signOutCalls).toBe(0);
  });

  it('authenticates on signUpEmail when session is active and throws when useAuth is outside AuthProvider', async () => {
    const storage = new InMemorySyncStorage();
    let signedUp = false;
    let pullCount = 0;

    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/get-session')) {
        return jsonResponse(
          signedUp
            ? {
                session: {
                  id: 'sess-signup',
                  userId: SAMPLE_USER.id,
                  expiresAt: '2026-12-07T00:00:00.000Z',
                },
                user: SAMPLE_USER,
              }
            : null,
        );
      }
      if (url.includes('/api/auth/sign-up/email')) {
        signedUp = true;
        return jsonResponse({ user: SAMPLE_USER, token: 'tok-signup' });
      }
      if (url.includes('/v1/credits/summary')) {
        return jsonResponse(SAMPLE_CREDITS);
      }
      if (url.includes('/v1/sync/pull')) {
        pullCount += 1;
        return jsonResponse({
          cursor: 0,
          nextCursor: 1,
          hasMore: false,
          serverTime: '2026-12-06T22:40:00.000Z',
          changes: [],
        });
      }
      return jsonResponse({ ok: true });
    };

    render(
      createElement(
        ClientsProvider,
        {
          storage,
          apiClientOptions: { baseUrl: 'https://api.example.com', fetchImpl },
        },
        createElement(AuthProvider, { syncWebSocket: false }, createElement(AuthHarness)),
      ),
    );

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('unauthenticated');
    });

    fireEvent.click(screen.getByText('sign-up'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated');
      expect(screen.getByTestId('auth-credits')).toHaveTextContent('113');
    });

    await waitFor(() => {
      expect(pullCount).toBe(1);
    });

    cleanup();

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(createElement(AuthHarness))).toThrow(
      'useAuth must be used within an AuthProvider',
    );
    consoleErrorSpy.mockRestore();
  });
});
