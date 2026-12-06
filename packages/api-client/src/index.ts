export {
  AuthActionResponseSchema,
  AuthSessionRecordSchema,
  AuthSessionResponseSchema,
  AuthUserSchema,
  CreditLedgerResponseSchema,
  DeleteResourceResponseSchema,
  HealthCheckResponseSchema,
  NoteListResponseSchema,
  SignOutResponseSchema,
  SocialSignInResponseSchema,
  createCedarApiClient,
} from './client';
export type {
  AuthActionResponse,
  AuthSessionRecord,
  AuthSessionResponse,
  AuthUser,
  CallOptions,
  CedarApiClient,
  CedarApiClientOptions,
  CreditLedgerResponse,
  DeleteResourceResponse,
  GetCreditLedgerParams,
  HealthCheckResponse,
  ListNotesParams,
  NoteListResponse,
  SignInEmailInput,
  SignOutResponse,
  SignUpEmailInput,
  SocialSignInResponse,
  SyncPullParams,
} from './client';

export {
  CedarApiError,
  isAttachmentLimitExceededError,
  isCedarApiError,
  isInsufficientCreditsError,
  isRateLimitedError,
  isStorageQuotaExceededError,
  isUnauthorizedError,
  mapHttpStatusToErrorCode,
} from './errors';
export type { CedarApiErrorOptions } from './errors';

export { DEFAULT_TIMEOUT_MS, createHttpClient } from './http';
export type {
  BearerTokenProvider,
  FetchLike,
  HttpClient,
  HttpClientOptions,
  HttpMethod,
  QueryParamValue,
  RequestOptions,
  UploadRequestOptions,
} from './http';
