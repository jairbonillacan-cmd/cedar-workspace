import type { ApiErrorCode } from '@cedar/domain';

export interface CedarApiErrorOptions {
  code: ApiErrorCode;
  message: string;
  status: number;
  requestId?: string;
  details?: Record<string, unknown>;
  isNetworkError?: boolean;
  isTimeout?: boolean;
  cause?: unknown;
}

export class CedarApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly requestId?: string;
  readonly details?: Record<string, unknown>;
  readonly isNetworkError: boolean;
  readonly isTimeout: boolean;

  constructor(options: CedarApiErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'CedarApiError';
    Object.setPrototypeOf(this, new.target.prototype);

    this.code = options.code;
    this.status = options.status;
    if (options.requestId !== undefined) {
      this.requestId = options.requestId;
    }
    if (options.details !== undefined) {
      this.details = options.details;
    }
    this.isNetworkError = options.isNetworkError ?? false;
    this.isTimeout = options.isTimeout ?? false;
  }
}

export function mapHttpStatusToErrorCode(status: number): ApiErrorCode {
  switch (status) {
    case 400:
    case 422:
      return 'VALIDATION_ERROR';
    case 401:
      return 'UNAUTHORIZED';
    case 402:
      return 'INSUFFICIENT_CREDITS';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 413:
      return 'STORAGE_QUOTA_EXCEEDED';
    case 429:
      return 'RATE_LIMITED';
    default:
      return 'INTERNAL_ERROR';
  }
}

export function isCedarApiError(error: unknown): error is CedarApiError {
  return error instanceof CedarApiError;
}

export function isInsufficientCreditsError(error: unknown): error is CedarApiError {
  return isCedarApiError(error) && error.code === 'INSUFFICIENT_CREDITS';
}

export function isStorageQuotaExceededError(error: unknown): error is CedarApiError {
  return isCedarApiError(error) && error.code === 'STORAGE_QUOTA_EXCEEDED';
}

export function isAttachmentLimitExceededError(error: unknown): error is CedarApiError {
  return isCedarApiError(error) && error.code === 'ATTACHMENT_LIMIT_EXCEEDED';
}

export function isUnauthorizedError(error: unknown): error is CedarApiError {
  return isCedarApiError(error) && (error.code === 'UNAUTHORIZED' || error.status === 401);
}

export function isRateLimitedError(error: unknown): error is CedarApiError {
  return isCedarApiError(error) && error.code === 'RATE_LIMITED';
}

export function isConflictError(error: unknown): error is CedarApiError {
  return isCedarApiError(error) && (error.code === 'CONFLICT' || error.status === 409);
}
