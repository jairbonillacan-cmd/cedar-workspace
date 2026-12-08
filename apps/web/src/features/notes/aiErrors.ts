import type { ApiErrorCode } from '@cedar/domain';

export type SelectionQuickActionType = 'make_task' | 'extract_subtasks' | 'summarize' | 'clarify';

export type RemoteAiErrorCode = ApiErrorCode | 'SERVICE_UNAVAILABLE' | 'TIMEOUT' | 'NETWORK_ERROR';

export class AiQuotaError extends Error {
  readonly code = 'INSUFFICIENT_CREDITS' as const;
  readonly status = 402;

  constructor(message = 'Insufficient AI credits for this action') {
    super(message);
    this.name = 'AiQuotaError';
  }
}

export function isAiQuotaError(error: unknown): error is AiQuotaError {
  return (
    error instanceof AiQuotaError ||
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { readonly code?: unknown }).code === 'INSUFFICIENT_CREDITS')
  );
}

export class AiRemoteError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;

  constructor(code: ApiErrorCode, status: number, message: string) {
    super(message);
    this.name = 'AiRemoteError';
    this.code = code;
    this.status = status;
  }
}

export function isAiRemoteError(error: unknown): error is AiRemoteError {
  return error instanceof AiRemoteError;
}

export function isAiAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}
