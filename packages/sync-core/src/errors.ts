import { ATTACHMENT_LIMITS } from '@cedar/domain/constants';

export const OFFLINE_ATTACHMENT_LIMIT_ERROR_CODE = 'OFFLINE_ATTACHMENT_LIMIT_EXCEEDED' as const;

export const QUOTA_ERROR_CODES: ReadonlySet<string> = new Set([
  'STORAGE_QUOTA_EXCEEDED',
  'INSUFFICIENT_CREDITS',
]);

const NETWORK_ERROR_CODES: ReadonlySet<string> = new Set([
  'NETWORK_ERROR',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'ERR_NETWORK',
]);

const NETWORK_MESSAGE_PATTERN =
  /network|offline|failed to fetch|fetch failed|timeout|timed out|socket|econn|aborted/i;

export class OfflineAttachmentLimitError extends Error {
  readonly code = OFFLINE_ATTACHMENT_LIMIT_ERROR_CODE;
  readonly currentCount: number;
  readonly limit: number;

  constructor(
    currentCount: number,
    limit: number = ATTACHMENT_LIMITS.MAX_OFFLINE_ATTACHMENTS,
    message?: string,
  ) {
    super(
      message ??
        `Offline attachment queue limit reached (${currentCount}/${limit}). Sync pending attachments before queueing more.`,
    );
    this.name = 'OfflineAttachmentLimitError';
    this.currentCount = currentCount;
    this.limit = limit;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface ExtractedSyncError {
  code: string | null;
  message: string;
  isQuota: boolean;
  isNetwork: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readStringProp(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function extractNestedErrorRecord(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) {
    return null;
  }
  if (isRecord(value.error)) {
    return value.error;
  }
  if (isRecord(value.body) && isRecord(value.body.error)) {
    return value.body.error;
  }
  if (isRecord(value.response) && isRecord(value.response.error)) {
    return value.response.error;
  }
  return null;
}

export function isQuotaErrorCode(code: string | null | undefined): boolean {
  return typeof code === 'string' && QUOTA_ERROR_CODES.has(code);
}

export function extractSyncError(error: unknown): ExtractedSyncError {
  let code: string | null = null;
  let message = 'Unknown sync error';
  let explicitNetworkFlag = false;

  if (typeof error === 'string' && error.length > 0) {
    message = error;
  } else if (isRecord(error)) {
    const nested = extractNestedErrorRecord(error);

    code =
      readStringProp(error, 'code') ?? (nested !== null ? readStringProp(nested, 'code') : null);

    message =
      (nested !== null ? readStringProp(nested, 'message') : null) ??
      readStringProp(error, 'message') ??
      (error instanceof Error && error.message.length > 0 ? error.message : message);

    if (error.isNetworkError === true) {
      explicitNetworkFlag = true;
    }
  }

  const isQuota = isQuotaErrorCode(code);
  const isNetwork =
    !isQuota &&
    (explicitNetworkFlag ||
      (code !== null && NETWORK_ERROR_CODES.has(code)) ||
      error instanceof TypeError ||
      (code === null && NETWORK_MESSAGE_PATTERN.test(message)));

  return {
    code,
    message,
    isQuota,
    isNetwork,
  };
}
