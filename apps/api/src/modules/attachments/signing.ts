import { IdSchema, IsoDateTimeSchema } from '@cedar/domain';
import { z } from 'zod';
import type { AppEnv } from '../../env';

export const DEFAULT_UPLOAD_TOKEN_TTL_SECONDS = 900;

const HMAC_SHA256_BYTES = 32;

const UploadTokenPayloadSchema = z.object({
  attachmentId: IdSchema,
  userId: IdSchema,
  r2Key: z.string().min(1).max(512),
  sizeBytes: z.number().int().positive(),
  mimeType: z.string().trim().min(1).max(128),
  expiresAt: IsoDateTimeSchema,
});

export type UploadTokenPayload = z.infer<typeof UploadTokenPayloadSchema>;

export interface ExpectedUploadTokenClaims {
  attachmentId: string;
  userId?: string;
  r2Key?: string;
  sizeBytes?: number;
  mimeType?: string;
}

export type VerifyUploadTokenFailureReason =
  | 'missing_secret'
  | 'malformed'
  | 'invalid_signature'
  | 'expired'
  | 'claim_mismatch';

export type VerifyUploadTokenResult =
  | { valid: true; payload: UploadTokenPayload }
  | { valid: false; reason: VerifyUploadTokenFailureReason };

type SubtleCryptoWithTimingSafeEqual = SubtleCrypto & {
  timingSafeEqual?: (a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView) => boolean;
};

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(encoded: string): Uint8Array | null {
  if (encoded.length === 0 || !/^[A-Za-z0-9_-]+$/.test(encoded)) {
    return null;
  }
  if (encoded.length % 4 === 1) {
    return null;
  }
  const padded = encoded
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(encoded.length / 4) * 4, '=');
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    if (encodeBase64Url(bytes) !== encoded) {
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importHmacSigningKey(secret: string): Promise<CryptoKey> {
  const secretBytes = new TextEncoder().encode(secret);
  return crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
}

async function computeHmacSha256(message: string, secret: string): Promise<Uint8Array> {
  const key = await importHmacSigningKey(secret);
  const messageBytes = new TextEncoder().encode(message);
  const signature = await crypto.subtle.sign('HMAC', key, messageBytes);
  return new Uint8Array(signature);
}

function timingSafeEqualBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) {
    return false;
  }
  const subtle = crypto.subtle as SubtleCryptoWithTimingSafeEqual;
  if (typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(left, right);
  }
  let diff = 0;
  for (let index = 0; index < left.byteLength; index += 1) {
    diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return diff === 0;
}

/**
 * Resolves the HMAC secret used for attachment upload tokens from Worker bindings.
 */
export function resolveUploadSigningSecret(
  env: Pick<AppEnv, 'TOKEN_ENCRYPTION_KEY' | 'BETTER_AUTH_SECRET'>,
): string | null {
  const secret = env.TOKEN_ENCRYPTION_KEY?.trim() || env.BETTER_AUTH_SECRET?.trim();
  return secret && secret.length > 0 ? secret : null;
}

/**
 * Signs an attachment upload token using Web Crypto HMAC-SHA256.
 */
export async function signUploadToken(
  payload: UploadTokenPayload,
  secret: string,
): Promise<string> {
  if (!secret || secret.trim().length === 0) {
    throw new Error('Upload token signing secret must be non-empty');
  }

  const validated = UploadTokenPayloadSchema.parse(payload);
  const payloadBytes = new TextEncoder().encode(JSON.stringify(validated));
  const payloadPart = encodeBase64Url(payloadBytes);
  const macBytes = await computeHmacSha256(payloadPart, secret);
  const sigPart = encodeBase64Url(macBytes);

  return `${payloadPart}.${sigPart}`;
}

/**
 * Verifies an HMAC-SHA256 upload token using constant-time signature comparison,
 * expiration check, and expected claim matching.
 */
export async function verifyUploadToken(
  token: string,
  expected: ExpectedUploadTokenClaims,
  secret: string,
  now: Date = new Date(),
): Promise<VerifyUploadTokenResult> {
  if (!secret || secret.trim().length === 0) {
    return { valid: false, reason: 'missing_secret' };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'malformed' };
  }

  const payloadPart = parts[0];
  const sigPart = parts[1];
  if (!payloadPart || !sigPart) {
    return { valid: false, reason: 'malformed' };
  }

  const providedSig = decodeBase64Url(sigPart);
  if (!providedSig || providedSig.byteLength !== HMAC_SHA256_BYTES) {
    return { valid: false, reason: 'invalid_signature' };
  }

  const expectedSig = await computeHmacSha256(payloadPart, secret);
  if (!timingSafeEqualBytes(providedSig, expectedSig)) {
    return { valid: false, reason: 'invalid_signature' };
  }

  const payloadBytes = decodeBase64Url(payloadPart);
  if (!payloadBytes) {
    return { valid: false, reason: 'malformed' };
  }

  let parsedJson: unknown;
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      payloadBytes,
    );
    parsedJson = JSON.parse(decoded);
  } catch {
    return { valid: false, reason: 'malformed' };
  }

  const validated = UploadTokenPayloadSchema.safeParse(parsedJson);
  if (!validated.success) {
    return { valid: false, reason: 'malformed' };
  }

  const payload = validated.data;
  const expiresAtMs = Date.parse(payload.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now.getTime()) {
    return { valid: false, reason: 'expired' };
  }

  if (payload.attachmentId !== expected.attachmentId) {
    return { valid: false, reason: 'claim_mismatch' };
  }
  if (expected.userId !== undefined && payload.userId !== expected.userId) {
    return { valid: false, reason: 'claim_mismatch' };
  }
  if (expected.r2Key !== undefined && payload.r2Key !== expected.r2Key) {
    return { valid: false, reason: 'claim_mismatch' };
  }
  if (expected.sizeBytes !== undefined && payload.sizeBytes !== expected.sizeBytes) {
    return { valid: false, reason: 'claim_mismatch' };
  }
  if (expected.mimeType !== undefined && payload.mimeType !== expected.mimeType) {
    return { valid: false, reason: 'claim_mismatch' };
  }

  return { valid: true, payload };
}
