import type { ApiErrorCode, ApiErrorResponse } from '@cedar/domain';
import { API_ERROR_CODES } from '@cedar/domain/constants';
import { CedarApiError, isUnauthorizedError, mapHttpStatusToErrorCode } from './errors';

export interface ResponseSchema<T = unknown> {
  safeParse(
    data: unknown,
  ):
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly error: { readonly issues: readonly unknown[] } };
}

const API_ERROR_CODE_SET: ReadonlySet<string> = new Set(API_ERROR_CODES);

function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === 'string' && API_ERROR_CODE_SET.has(value);
}

export const DEFAULT_TIMEOUT_MS = 15_000;
export const AI_TIMEOUT_MS = 60_000;

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type QueryParamValue = string | number | boolean | null | undefined;

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type BearerTokenProvider =
  | string
  | null
  | undefined
  | (() => string | null | undefined | Promise<string | null | undefined>);

export interface HttpClientOptions {
  baseUrl: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  defaultHeaders?: Record<string, string>;
  bearerToken?: string;
  getBearerToken?: BearerTokenProvider;
  credentials?: RequestCredentials;
  onUnauthorized?: (error: CedarApiError) => void | Promise<void>;
}

export interface RequestOptions<TResponse = unknown> {
  method?: HttpMethod;
  path: string;
  query?: Record<string, QueryParamValue>;
  body?: unknown;
  headers?: Record<string, string>;
  schema?: ResponseSchema<TResponse>;
  emptyResponseValue?: TResponse;
  timeoutMs?: number;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
  skipUnauthorizedHook?: boolean;
}

export interface UploadRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
  skipUnauthorizedHook?: boolean;
}

export interface HttpClient {
  readonly baseUrl: string;
  request<TResponse = unknown>(options: RequestOptions<TResponse>): Promise<TResponse>;
  upload(
    uploadUrl: string,
    body: Blob | ArrayBuffer,
    headers: Record<string, string>,
    options?: UploadRequestOptions,
  ): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function buildRequestUrl(
  baseUrl: string,
  path: string,
  query?: Record<string, QueryParamValue>,
): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const fullPath = `${baseUrl}${normalizedPath}`;
  if (!query) {
    return fullPath;
  }

  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) {
      searchParams.set(key, String(value));
    }
  }

  const serialized = searchParams.toString();
  if (serialized.length === 0) {
    return fullPath;
  }

  const separator = fullPath.includes('?') ? '&' : '?';
  return `${fullPath}${separator}${serialized}`;
}

function resolveUploadTargetUrl(baseUrl: string, uploadUrl: string): string {
  if (/^https?:\/\//i.test(uploadUrl)) {
    return uploadUrl;
  }
  const normalizedPath = uploadUrl.startsWith('/') ? uploadUrl : `/${uploadUrl}`;
  return `${baseUrl}${normalizedPath}`;
}

function isSameOrigin(baseUrl: string, targetUrl: string): boolean {
  if (baseUrl.length === 0) {
    return targetUrl.startsWith('/') && !targetUrl.startsWith('//');
  }
  try {
    return new URL(baseUrl).origin === new URL(targetUrl).origin;
  } catch {
    return false;
  }
}

function mergeHeaders(
  ...sources: Array<Record<string, string> | undefined>
): Record<string, string> {
  const entries = new Map<string, { key: string; value: string }>();

  for (const source of sources) {
    if (!source) {
      continue;
    }
    for (const [key, value] of Object.entries(source)) {
      entries.set(key.toLowerCase(), { key, value });
    }
  }

  const merged: Record<string, string> = {};
  for (const { key, value } of entries.values()) {
    merged[key] = value;
  }
  return merged;
}

function hasHeader(headers: Record<string, string>, targetName: string): boolean {
  const lowerTarget = targetName.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lowerTarget);
}

function isRawBodyInit(body: unknown): body is BodyInit {
  return (
    typeof body === 'string' ||
    body instanceof Blob ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    body instanceof FormData ||
    body instanceof URLSearchParams
  );
}

async function resolveBearerToken(options: HttpClientOptions): Promise<string | undefined> {
  const provider = options.getBearerToken ?? options.bearerToken;
  if (provider === undefined || provider === null) {
    return undefined;
  }
  const raw = typeof provider === 'function' ? await provider() : provider;
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseApiErrorEnvelope(value: unknown): ApiErrorResponse['error'] | null {
  if (!isRecord(value) || !isRecord(value.error)) {
    return null;
  }
  const err = value.error;
  if (!isApiErrorCode(err.code)) {
    return null;
  }
  if (typeof err.message !== 'string' || err.message.length === 0) {
    return null;
  }
  if (err.details !== undefined && !isRecord(err.details)) {
    return null;
  }
  if (
    err.requestId !== undefined &&
    (typeof err.requestId !== 'string' || err.requestId.length === 0)
  ) {
    return null;
  }
  return {
    code: err.code,
    message: err.message,
    ...(err.details !== undefined ? { details: err.details } : {}),
    ...(err.requestId !== undefined ? { requestId: err.requestId } : {}),
  };
}

async function parseErrorResponse(response: Response): Promise<CedarApiError> {
  const headerRequestId = response.headers.get('x-request-id') ?? undefined;
  const isTimeout = response.status === 408 || response.status === 504;

  let rawText = '';
  try {
    rawText = await response.text();
  } catch {
    rawText = '';
  }

  if (rawText.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(rawText);
      const envelopeError = parseApiErrorEnvelope(parsed);
      if (envelopeError !== null) {
        const { code, message, details, requestId } = envelopeError;
        return new CedarApiError({
          code,
          message,
          status: response.status,
          requestId: requestId ?? headerRequestId,
          details,
          isNetworkError: false,
          isTimeout,
        });
      }

      if (isRecord(parsed)) {
        const nestedError = isRecord(parsed.error) ? parsed.error : undefined;
        const rawCode =
          typeof nestedError?.code === 'string'
            ? nestedError.code
            : typeof parsed.code === 'string'
              ? parsed.code
              : undefined;
        const hasKnownCode = rawCode !== undefined && isApiErrorCode(rawCode);
        const code = hasKnownCode ? rawCode : mapHttpStatusToErrorCode(response.status);

        const extractedMessage =
          typeof nestedError?.message === 'string' && nestedError.message.trim().length > 0
            ? nestedError.message
            : typeof parsed.message === 'string' && parsed.message.trim().length > 0
              ? parsed.message
              : typeof parsed.error === 'string' && parsed.error.trim().length > 0
                ? parsed.error
                : undefined;

        const extractedRequestId =
          typeof nestedError?.requestId === 'string'
            ? nestedError.requestId
            : typeof parsed.requestId === 'string'
              ? parsed.requestId
              : headerRequestId;

        const details: Record<string, unknown> | undefined = isRecord(nestedError?.details)
          ? { ...nestedError.details }
          : isRecord(parsed.details)
            ? { ...parsed.details }
            : rawCode !== undefined && !hasKnownCode
              ? { providerCode: rawCode }
              : undefined;

        const statusLabel = response.statusText
          ? `${response.status} ${response.statusText}`
          : String(response.status);

        return new CedarApiError({
          code,
          message: extractedMessage ?? `HTTP ${statusLabel}`,
          status: response.status,
          requestId: extractedRequestId,
          details,
          isNetworkError: false,
          isTimeout,
        });
      }
    } catch {
      // Fall through to plain-text / non-JSON fallback error.
    }
  }

  const statusLabel = response.statusText
    ? `${response.status} ${response.statusText}`
    : String(response.status);

  return new CedarApiError({
    code: mapHttpStatusToErrorCode(response.status),
    message: `HTTP ${statusLabel}`,
    status: response.status,
    requestId: headerRequestId,
    isNetworkError: false,
    isTimeout,
  });
}

async function fetchWithTimeout(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  }

  try {
    return await fetchFn(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof CedarApiError) {
      throw error;
    }

    if (timedOut) {
      throw new CedarApiError({
        code: 'INTERNAL_ERROR',
        message: `Request timed out after ${timeoutMs}ms`,
        status: 0,
        isNetworkError: true,
        isTimeout: true,
        cause: error,
      });
    }

    const message =
      error instanceof Error && error.message.trim().length > 0
        ? error.message
        : 'Network request failed';

    throw new CedarApiError({
      code: 'INTERNAL_ERROR',
      message,
      status: 0,
      isNetworkError: true,
      isTimeout: false,
      cause: error,
    });
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export function createHttpClient(options: HttpClientOptions): HttpClient {
  const normalizedBaseUrl = normalizeBaseUrl(options.baseUrl);
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const defaultCredentials = options.credentials ?? 'include';
  const fetchFn: FetchLike = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  async function notifyUnauthorizedIfNeeded(
    error: CedarApiError,
    skipUnauthorizedHook?: boolean,
  ): Promise<void> {
    if (!skipUnauthorizedHook && isUnauthorizedError(error) && options.onUnauthorized) {
      try {
        await options.onUnauthorized(error);
      } catch {
        // Never mask the underlying CedarApiError if the consumer's hook throws.
      }
    }
  }

  async function request<TResponse = unknown>(
    reqOptions: RequestOptions<TResponse>,
  ): Promise<TResponse> {
    const method = reqOptions.method ?? 'GET';
    const url = buildRequestUrl(normalizedBaseUrl, reqOptions.path, reqOptions.query);
    const timeoutMs = reqOptions.timeoutMs ?? defaultTimeoutMs;
    const credentials = reqOptions.credentials ?? defaultCredentials;

    const headers = mergeHeaders(
      { Accept: 'application/json' },
      options.defaultHeaders,
      reqOptions.headers,
    );

    if (!hasHeader(headers, 'authorization')) {
      const token = await resolveBearerToken(options);
      if (token !== undefined) {
        headers.Authorization = `Bearer ${token}`;
      }
    }

    let serializedBody: BodyInit | undefined;
    if (reqOptions.body !== undefined && method !== 'GET') {
      if (isRawBodyInit(reqOptions.body)) {
        serializedBody = reqOptions.body;
      } else {
        serializedBody = JSON.stringify(reqOptions.body);
        if (!hasHeader(headers, 'content-type')) {
          headers['Content-Type'] = 'application/json';
        }
      }
    }

    const requestInit: RequestInit = {
      method,
      headers,
      credentials,
    };

    if (serializedBody !== undefined) {
      requestInit.body = serializedBody;
    }

    const response = await fetchWithTimeout(
      fetchFn,
      url,
      requestInit,
      timeoutMs,
      reqOptions.signal,
    );

    if (!response.ok) {
      const apiError = await parseErrorResponse(response);
      await notifyUnauthorizedIfNeeded(apiError, reqOptions.skipUnauthorizedHook);
      throw apiError;
    }

    const headerRequestId = response.headers.get('x-request-id') ?? undefined;
    const rawText = response.status === 204 ? '' : await response.text();

    if (response.status === 204 || rawText.trim().length === 0) {
      if (reqOptions.emptyResponseValue !== undefined) {
        return reqOptions.emptyResponseValue;
      }
      if (reqOptions.schema !== undefined) {
        const parsedEmpty = reqOptions.schema.safeParse(undefined);
        if (!parsedEmpty.success) {
          throw new CedarApiError({
            code: 'INTERNAL_ERROR',
            message: 'API returned an empty response where JSON was expected',
            status: response.status,
            requestId: headerRequestId,
            details: { issues: parsedEmpty.error.issues },
            isNetworkError: false,
            isTimeout: false,
          });
        }
        return parsedEmpty.data;
      }
      return undefined as TResponse;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch (error) {
      throw new CedarApiError({
        code: 'INTERNAL_ERROR',
        message: 'Failed to parse JSON response from API',
        status: response.status,
        requestId: headerRequestId,
        isNetworkError: false,
        isTimeout: false,
        cause: error,
      });
    }

    if (reqOptions.schema !== undefined) {
      const validated = reqOptions.schema.safeParse(parsedJson);
      if (!validated.success) {
        throw new CedarApiError({
          code: 'INTERNAL_ERROR',
          message: 'API response failed schema validation',
          status: response.status,
          requestId: headerRequestId,
          details: { issues: validated.error.issues },
          isNetworkError: false,
          isTimeout: false,
        });
      }
      return validated.data;
    }

    return parsedJson as TResponse;
  }

  async function upload(
    uploadUrl: string,
    body: Blob | ArrayBuffer,
    headers: Record<string, string>,
    uploadOptions?: UploadRequestOptions,
  ): Promise<void> {
    const targetUrl = resolveUploadTargetUrl(normalizedBaseUrl, uploadUrl);
    const timeoutMs = uploadOptions?.timeoutMs ?? defaultTimeoutMs;
    const credentials =
      uploadOptions?.credentials ??
      (isSameOrigin(normalizedBaseUrl, targetUrl) ? defaultCredentials : 'omit');

    const response = await fetchWithTimeout(
      fetchFn,
      targetUrl,
      {
        method: 'PUT',
        headers: mergeHeaders(headers),
        body,
        credentials,
      },
      timeoutMs,
      uploadOptions?.signal,
    );

    if (!response.ok) {
      const apiError = await parseErrorResponse(response);
      await notifyUnauthorizedIfNeeded(apiError, uploadOptions?.skipUnauthorizedHook);
      throw apiError;
    }
  }

  return {
    baseUrl: normalizedBaseUrl,
    request,
    upload,
  };
}
