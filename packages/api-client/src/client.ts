import {
  CreditLedgerEntrySchema,
  CreditSummarySchema,
  IdSchema,
  IsoDateTimeSchema,
  NoteAttachmentSchema,
  NoteSchema,
  PresignAttachmentResponseSchema,
  SyncPullResponseSchema,
  SyncPushResponseSchema,
} from '@cedar/domain';
import type {
  ConfirmAttachmentInput,
  CreateNoteInput,
  CreditSummary,
  Note,
  NoteAttachment,
  PresignAttachmentInput,
  PresignAttachmentResponse,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  UpdateNoteInput,
} from '@cedar/domain';
import { z } from 'zod';
import { createHttpClient } from './http';
import type { HttpClient, HttpClientOptions, RequestOptions, UploadRequestOptions } from './http';

export type CedarApiClientOptions = HttpClientOptions;

export type CallOptions = Pick<RequestOptions, 'timeoutMs' | 'signal' | 'skipUnauthorizedHook'>;

export const HealthCheckResponseSchema = z
  .object({
    status: z.string().min(1).optional(),
    ok: z.boolean().optional(),
    service: z.string().min(1).optional(),
    environment: z.string().min(1).optional(),
    timestamp: z.string().min(1).optional(),
  })
  .passthrough()
  .refine((data) => data.status !== undefined || data.ok !== undefined, {
    message: 'Health check response must include status or ok',
  });
export type HealthCheckResponse = z.infer<typeof HealthCheckResponseSchema>;

export const AuthUserSchema = z
  .object({
    id: IdSchema,
    email: z.string().email(),
    name: z.string(),
    emailVerified: z.boolean().optional(),
    image: z.string().nullable().optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
  })
  .passthrough();
export type AuthUser = z.infer<typeof AuthUserSchema>;

export const AuthSessionRecordSchema = z
  .object({
    id: IdSchema,
    userId: IdSchema,
    expiresAt: z.string(),
    token: z.string().optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
    ipAddress: z.string().nullable().optional(),
    userAgent: z.string().nullable().optional(),
  })
  .passthrough();
export type AuthSessionRecord = z.infer<typeof AuthSessionRecordSchema>;

export const AuthSessionResponseSchema = z
  .object({
    session: AuthSessionRecordSchema,
    user: AuthUserSchema,
  })
  .nullable();
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;

export const AuthActionResponseSchema = z
  .object({
    user: AuthUserSchema,
    token: z.string().nullable().optional(),
    redirect: z.boolean().optional(),
    url: z.string().optional(),
    session: AuthSessionRecordSchema.optional(),
  })
  .passthrough();
export type AuthActionResponse = z.infer<typeof AuthActionResponseSchema>;

export const SignOutResponseSchema = z
  .object({
    success: z.boolean(),
  })
  .passthrough();
export type SignOutResponse = z.infer<typeof SignOutResponseSchema>;

export const SocialSignInResponseSchema = z
  .object({
    url: z.string().url(),
    redirect: z.boolean().optional(),
  })
  .passthrough();
export type SocialSignInResponse = z.infer<typeof SocialSignInResponseSchema>;

export const CreditLedgerResponseSchema = z.object({
  items: z.array(CreditLedgerEntrySchema),
  nextCursor: z.string().nullable().optional(),
  hasMore: z.boolean().optional(),
});
export type CreditLedgerResponse = z.infer<typeof CreditLedgerResponseSchema>;

export const NoteListResponseSchema = z.object({
  items: z.array(NoteSchema),
  nextCursor: z.string().nullable().optional(),
  hasMore: z.boolean().optional(),
});
export type NoteListResponse = z.infer<typeof NoteListResponseSchema>;

export const DeleteResourceResponseSchema = z
  .object({
    id: IdSchema.optional(),
    deleted: z.boolean().optional(),
    deletedAt: IsoDateTimeSchema.optional(),
    syncSeq: z.number().int().nonnegative().optional(),
  })
  .passthrough();
export type DeleteResourceResponse = z.infer<typeof DeleteResourceResponseSchema>;

export interface SignInEmailInput {
  email: string;
  password: string;
  rememberMe?: boolean;
  callbackURL?: string;
  turnstileToken?: string;
}

export interface SignUpEmailInput {
  name: string;
  email: string;
  password: string;
  callbackURL?: string;
  turnstileToken?: string;
}

export interface GetCreditLedgerParams {
  limit?: number;
  cursor?: string;
}

export interface ListNotesParams {
  includeArchived?: boolean;
  limit?: number;
  cursor?: string;
}

export interface SyncPullParams {
  cursor?: number;
  limit?: number;
}

export interface CedarApiClient {
  readonly baseUrl: string;
  readonly http: HttpClient;
  readonly health: {
    check(options?: CallOptions): Promise<HealthCheckResponse>;
  };
  readonly auth: {
    getSession(options?: CallOptions): Promise<AuthSessionResponse>;
    signInEmail(input: SignInEmailInput, options?: CallOptions): Promise<AuthActionResponse>;
    signUpEmail(input: SignUpEmailInput, options?: CallOptions): Promise<AuthActionResponse>;
    signOut(options?: CallOptions): Promise<SignOutResponse>;
    getGoogleSignInUrl(callbackURL: string, options?: CallOptions): Promise<SocialSignInResponse>;
  };
  readonly credits: {
    getSummary(options?: CallOptions): Promise<CreditSummary>;
    getLedger(params?: GetCreditLedgerParams, options?: CallOptions): Promise<CreditLedgerResponse>;
  };
  readonly notes: {
    list(params?: ListNotesParams, options?: CallOptions): Promise<NoteListResponse>;
    get(noteId: string, options?: CallOptions): Promise<Note>;
    create(input: CreateNoteInput, options?: CallOptions): Promise<Note>;
    update(noteId: string, input: UpdateNoteInput, options?: CallOptions): Promise<Note>;
    remove(noteId: string, options?: CallOptions): Promise<DeleteResourceResponse>;
  };
  readonly attachments: {
    presign(
      input: PresignAttachmentInput,
      options?: CallOptions,
    ): Promise<PresignAttachmentResponse>;
    uploadToPresignedUrl(
      uploadUrl: string,
      body: Blob | ArrayBuffer,
      headers: Record<string, string>,
      options?: UploadRequestOptions,
    ): Promise<void>;
    confirm(
      attachmentId: string,
      input: ConfirmAttachmentInput,
      options?: CallOptions,
    ): Promise<NoteAttachment>;
    getContentUrl(attachmentId: string): string;
    remove(attachmentId: string, options?: CallOptions): Promise<DeleteResourceResponse>;
  };
  readonly sync: {
    push(input: SyncPushRequest, options?: CallOptions): Promise<SyncPushResponse>;
    pull(params?: SyncPullParams, options?: CallOptions): Promise<SyncPullResponse>;
  };
}

function buildTurnstileHeaders(turnstileToken?: string): Record<string, string> | undefined {
  if (turnstileToken === undefined || turnstileToken.trim().length === 0) {
    return undefined;
  }
  return {
    'x-turnstile-token': turnstileToken,
  };
}

export function createCedarApiClient(options: CedarApiClientOptions): CedarApiClient {
  const http = createHttpClient(options);

  return {
    baseUrl: http.baseUrl,
    http,

    health: {
      check(callOptions) {
        return http.request({
          method: 'GET',
          path: '/health',
          schema: HealthCheckResponseSchema,
          ...callOptions,
        });
      },
    },

    auth: {
      getSession(callOptions) {
        return http.request({
          method: 'GET',
          path: '/api/auth/get-session',
          schema: AuthSessionResponseSchema,
          ...callOptions,
        });
      },

      signInEmail(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/api/auth/sign-in/email',
          body: input,
          headers: buildTurnstileHeaders(input.turnstileToken),
          schema: AuthActionResponseSchema,
          ...callOptions,
        });
      },

      signUpEmail(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/api/auth/sign-up/email',
          body: input,
          headers: buildTurnstileHeaders(input.turnstileToken),
          schema: AuthActionResponseSchema,
          ...callOptions,
        });
      },

      signOut(callOptions) {
        return http.request({
          method: 'POST',
          path: '/api/auth/sign-out',
          body: {},
          schema: SignOutResponseSchema,
          emptyResponseValue: { success: true },
          ...callOptions,
        });
      },

      getGoogleSignInUrl(callbackURL, callOptions) {
        return http.request({
          method: 'POST',
          path: '/api/auth/sign-in/social',
          body: {
            provider: 'google',
            callbackURL,
          },
          schema: SocialSignInResponseSchema,
          ...callOptions,
        });
      },
    },

    credits: {
      getSummary(callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/credits/summary',
          schema: CreditSummarySchema,
          ...callOptions,
        });
      },

      getLedger(params, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/credits/ledger',
          query: params
            ? {
                limit: params.limit,
                cursor: params.cursor,
              }
            : undefined,
          schema: CreditLedgerResponseSchema,
          ...callOptions,
        });
      },
    },

    notes: {
      list(params, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/notes',
          query: params
            ? {
                includeArchived: params.includeArchived,
                limit: params.limit,
                cursor: params.cursor,
              }
            : undefined,
          schema: NoteListResponseSchema,
          ...callOptions,
        });
      },

      get(noteId, callOptions) {
        return http.request({
          method: 'GET',
          path: `/v1/notes/${encodeURIComponent(noteId)}`,
          schema: NoteSchema,
          ...callOptions,
        });
      },

      create(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/notes',
          body: input,
          schema: NoteSchema,
          ...callOptions,
        });
      },

      update(noteId, input, callOptions) {
        return http.request({
          method: 'PATCH',
          path: `/v1/notes/${encodeURIComponent(noteId)}`,
          body: input,
          schema: NoteSchema,
          ...callOptions,
        });
      },

      remove(noteId, callOptions) {
        return http.request({
          method: 'DELETE',
          path: `/v1/notes/${encodeURIComponent(noteId)}`,
          schema: DeleteResourceResponseSchema,
          emptyResponseValue: { id: noteId, deleted: true },
          ...callOptions,
        });
      },
    },

    attachments: {
      presign(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/attachments/presign',
          body: input,
          schema: PresignAttachmentResponseSchema,
          ...callOptions,
        });
      },

      uploadToPresignedUrl(uploadUrl, body, headers, uploadOptions) {
        return http.upload(uploadUrl, body, headers, uploadOptions);
      },

      confirm(attachmentId, input, callOptions) {
        return http.request({
          method: 'POST',
          path: `/v1/attachments/${encodeURIComponent(attachmentId)}/confirm`,
          body: input,
          schema: NoteAttachmentSchema,
          ...callOptions,
        });
      },

      getContentUrl(attachmentId) {
        return `${http.baseUrl}/v1/attachments/${encodeURIComponent(attachmentId)}/content`;
      },

      remove(attachmentId, callOptions) {
        return http.request({
          method: 'DELETE',
          path: `/v1/attachments/${encodeURIComponent(attachmentId)}`,
          schema: DeleteResourceResponseSchema,
          emptyResponseValue: { id: attachmentId, deleted: true },
          ...callOptions,
        });
      },
    },

    sync: {
      push(input, callOptions) {
        return http.request({
          method: 'POST',
          path: '/v1/sync/push',
          body: input,
          schema: SyncPushResponseSchema,
          ...callOptions,
        });
      },

      pull(params, callOptions) {
        return http.request({
          method: 'GET',
          path: '/v1/sync/pull',
          query: params
            ? {
                cursor: params.cursor,
                limit: params.limit,
              }
            : undefined,
          schema: SyncPullResponseSchema,
          ...callOptions,
        });
      },
    },
  };
}
