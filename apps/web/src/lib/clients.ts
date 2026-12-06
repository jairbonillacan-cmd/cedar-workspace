import type {
  ConfirmAttachmentInput,
  CreateNoteInput,
  CreditLedgerEntry,
  CreditSummary,
  Note,
  NoteAttachment,
  PresignAttachmentInput,
  PresignAttachmentResponse,
  SyncHintEvent,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  UpdateNoteInput,
  UserProfile,
} from '@cedar/domain';
import { type ReactNode, createContext, createElement, useContext } from 'react';
import { appEnv } from './env';

export interface AuthSession {
  readonly user: UserProfile;
  readonly expiresAt: string;
}

export interface EmailSignInInput {
  readonly email: string;
  readonly password: string;
  readonly turnstileToken?: string;
}

export interface EmailSignUpInput extends EmailSignInInput {
  readonly name: string;
}

export interface PaginatedList<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string | null;
}

export interface WebApiClient {
  readonly baseUrl: string;
  readonly health: {
    readonly check: () => Promise<{ readonly ok: boolean }>;
  };
  readonly auth: {
    readonly getSession: () => Promise<AuthSession | null>;
    readonly signInEmail: (input: EmailSignInInput) => Promise<AuthSession>;
    readonly signUpEmail: (
      input: EmailSignUpInput,
    ) => Promise<AuthSession | { readonly verificationRequired: true }>;
    readonly signOut: () => Promise<void>;
    readonly getGoogleSignInUrl: (callbackURL: string) => Promise<{ readonly url: string }>;
  };
  readonly credits: {
    readonly getSummary: () => Promise<CreditSummary>;
    readonly getLedger: (params?: {
      readonly limit?: number;
      readonly cursor?: string;
    }) => Promise<PaginatedList<CreditLedgerEntry>>;
  };
  readonly notes: {
    readonly list: (params?: {
      readonly includeArchived?: boolean;
      readonly limit?: number;
      readonly cursor?: string;
    }) => Promise<PaginatedList<Note>>;
    readonly get: (noteId: string) => Promise<Note>;
    readonly create: (input: CreateNoteInput) => Promise<Note>;
    readonly update: (noteId: string, input: UpdateNoteInput) => Promise<Note>;
    readonly remove: (noteId: string) => Promise<void>;
  };
  readonly attachments: {
    readonly presign: (input: PresignAttachmentInput) => Promise<PresignAttachmentResponse>;
    readonly uploadToPresignedUrl: (
      uploadUrl: string,
      body: Blob | ArrayBuffer,
      headers: Record<string, string>,
    ) => Promise<void>;
    readonly confirm: (
      attachmentId: string,
      input: ConfirmAttachmentInput,
    ) => Promise<NoteAttachment>;
    readonly getContentUrl: (attachmentId: string) => string;
    readonly remove: (attachmentId: string) => Promise<void>;
  };
  readonly sync: {
    readonly push: (input: SyncPushRequest) => Promise<SyncPushResponse>;
    readonly pull: (params?: {
      readonly cursor?: number;
      readonly limit?: number;
    }) => Promise<SyncPullResponse>;
  };
}

export type WebSyncState = 'idle' | 'syncing' | 'offline' | 'error' | 'quota_blocked';

export interface WebSyncSnapshot {
  readonly state: WebSyncState;
  readonly cursor: number;
  readonly pendingMutationsCount: number;
  readonly pendingAttachmentsCount: number;
  readonly lastSyncedAt: string | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
}

export type SyncListener = (snapshot: WebSyncSnapshot) => void;

export interface WebSyncEngine {
  readonly getSnapshot: () => WebSyncSnapshot;
  readonly subscribe: (listener: SyncListener) => () => void;
  readonly syncNow: () => Promise<WebSyncSnapshot>;
  readonly handleSyncHint: (event: SyncHintEvent) => void;
}

export interface WebClients {
  readonly apiClient: WebApiClient;
  readonly syncEngine: WebSyncEngine;
  readonly isStub: boolean;
}

function unconfiguredMethod(scope: string): never {
  throw new Error(
    `Web client "${scope}" is a Wave 1A scaffold placeholder. Wire @cedar/api-client and @cedar/sync-core in Wave 2.`,
  );
}

/**
 * Placeholder API client stub preserving typed contracts until Wave 2 wires `@cedar/api-client`.
 */
export function createPlaceholderApiClient(baseUrl: string = appEnv.apiUrl): WebApiClient {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');

  return {
    baseUrl: normalizedBaseUrl,
    health: {
      check: async () => unconfiguredMethod('health.check'),
    },
    auth: {
      getSession: async () => unconfiguredMethod('auth.getSession'),
      signInEmail: async () => unconfiguredMethod('auth.signInEmail'),
      signUpEmail: async () => unconfiguredMethod('auth.signUpEmail'),
      signOut: async () => unconfiguredMethod('auth.signOut'),
      getGoogleSignInUrl: async () => unconfiguredMethod('auth.getGoogleSignInUrl'),
    },
    credits: {
      getSummary: async () => unconfiguredMethod('credits.getSummary'),
      getLedger: async () => unconfiguredMethod('credits.getLedger'),
    },
    notes: {
      list: async () => unconfiguredMethod('notes.list'),
      get: async () => unconfiguredMethod('notes.get'),
      create: async () => unconfiguredMethod('notes.create'),
      update: async () => unconfiguredMethod('notes.update'),
      remove: async () => unconfiguredMethod('notes.remove'),
    },
    attachments: {
      presign: async () => unconfiguredMethod('attachments.presign'),
      uploadToPresignedUrl: async () => unconfiguredMethod('attachments.uploadToPresignedUrl'),
      confirm: async () => unconfiguredMethod('attachments.confirm'),
      getContentUrl: (attachmentId: string) =>
        `${normalizedBaseUrl}/v1/attachments/${encodeURIComponent(attachmentId)}/content`,
      remove: async () => unconfiguredMethod('attachments.remove'),
    },
    sync: {
      push: async () => unconfiguredMethod('sync.push'),
      pull: async () => unconfiguredMethod('sync.pull'),
    },
  };
}

/**
 * Placeholder sync engine stub preserving reactive snapshot contracts until Wave 2 wires `@cedar/sync-core`.
 */
export function createPlaceholderSyncEngine(): WebSyncEngine {
  const initialSnapshot: WebSyncSnapshot = Object.freeze({
    state: 'idle',
    cursor: 0,
    pendingMutationsCount: 0,
    pendingAttachmentsCount: 0,
    lastSyncedAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
  });

  const listeners = new Set<SyncListener>();

  return {
    getSnapshot: () => initialSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncNow: async () => initialSnapshot,
    handleSyncHint: () => {
      // No-op until Wave 2 wires @cedar/sync-core.
    },
  };
}

let singletonClients: WebClients | null = null;

export function getWebClients(): WebClients {
  if (!singletonClients) {
    singletonClients = {
      apiClient: createPlaceholderApiClient(appEnv.apiUrl),
      syncEngine: createPlaceholderSyncEngine(),
      isStub: true,
    };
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
  readonly children?: ReactNode;
}

export function ClientsProvider({ clients, children }: ClientsProviderProps): ReactNode {
  const value = clients ?? getWebClients();
  return createElement(ClientsContext.Provider, { value }, children);
}

export function useClients(): WebClients {
  const context = useContext(ClientsContext);
  return context ?? getWebClients();
}

export function useApiClient(): WebApiClient {
  return useClients().apiClient;
}

export function useSyncEngine(): WebSyncEngine {
  return useClients().syncEngine;
}
