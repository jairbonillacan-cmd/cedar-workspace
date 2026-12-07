import { IdSchema } from '@cedar/domain';
import { z } from 'zod';

export const TOKEN_CIPHER_VERSION = 'v1';
export const OAUTH_STATE_VERSION = 'v1';
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

const AES_GCM_IV_BYTES = 12;
const AES_GCM_MIN_CIPHERTEXT_BYTES = 16; // 128-bit authentication tag

type SubtleCryptoWithTimingSafeEqual = SubtleCrypto & {
  timingSafeEqual?: (a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView) => boolean;
};

export class CalendarCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CalendarCryptoError';
  }
}

export const OAuthStatePayloadSchema = z.object({
  userId: IdSchema,
  returnUrl: z.string().min(1).max(512),
  exp: z.number().int().positive(),
  nonce: z.string().min(8).max(128),
});
export type OAuthStatePayload = z.infer<typeof OAuthStatePayloadSchema>;

export interface SignOAuthStateInput {
  userId: string;
  returnUrl: string;
  exp?: number;
  nonce?: string;
  nowMs?: number;
}

export type VerifyOAuthStateFailureReason =
  | 'missing_secret'
  | 'malformed'
  | 'invalid_signature'
  | 'expired';

export type VerifyOAuthStateResult =
  | { valid: true; payload: OAuthStatePayload }
  | { valid: false; reason: VerifyOAuthStateFailureReason };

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
 * Constant-time string comparison. Both inputs are hashed with SHA-256 first
 * so mismatched lengths never leak via timing.
 */
export async function constantTimeEqualStrings(left: string, right: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [leftDigest, rightDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(left)),
    crypto.subtle.digest('SHA-256', encoder.encode(right)),
  ]);
  return timingSafeEqualBytes(new Uint8Array(leftDigest), new Uint8Array(rightDigest));
}

/**
 * Generates a cryptographically secure base64url random token using Web Crypto.
 */
export function generateRandomToken(byteLength = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 8 || byteLength > 128) {
    throw new CalendarCryptoError('byteLength must be an integer between 8 and 128');
  }
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

const MIN_ENCRYPTION_KEY_LENGTH = 32;

async function deriveAesGcmKey(
  keyMaterial: string,
  usages: ('encrypt' | 'decrypt')[],
): Promise<CryptoKey> {
  if (!keyMaterial || keyMaterial.trim().length < MIN_ENCRYPTION_KEY_LENGTH) {
    throw new CalendarCryptoError(
      `Encryption key material must be at least ${MIN_ENCRYPTION_KEY_LENGTH} characters`,
    );
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(keyMaterial));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM', length: 256 }, false, usages);
}

async function computeHmacSha256(message: string, secret: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return new Uint8Array(signature);
}

/**
 * Encrypts a secret token (OAuth access/refresh token) with AES-256-GCM.
 * Derives a 256-bit key via SHA-256 of `keyMaterial` and generates a random 12-byte IV.
 * Output format: `v1:<ivBase64Url>:<ciphertextBase64Url>`.
 */
export async function encryptSecretToken(plaintext: string, keyMaterial: string): Promise<string> {
  const key = await deriveAesGcmKey(keyMaterial, ['encrypt']);
  const iv = new Uint8Array(AES_GCM_IV_BYTES);
  crypto.getRandomValues(iv);

  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plaintext),
  );

  const ivEncoded = encodeBase64Url(iv);
  const ciphertextEncoded = encodeBase64Url(new Uint8Array(encrypted));
  return `${TOKEN_CIPHER_VERSION}:${ivEncoded}:${ciphertextEncoded}`;
}

/**
 * Decrypts a `v1:<ivBase64Url>:<ciphertextBase64Url>` AES-256-GCM token.
 * Throws `CalendarCryptoError` on malformed payloads, wrong keys, or tampered data.
 */
export async function decryptSecretToken(ciphertext: string, keyMaterial: string): Promise<string> {
  if (!ciphertext || typeof ciphertext !== 'string') {
    throw new CalendarCryptoError('Encrypted token must be a non-empty string');
  }

  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new CalendarCryptoError('Malformed encrypted token format');
  }

  const [version, ivPart, payloadPart] = parts;
  if (version !== TOKEN_CIPHER_VERSION || !ivPart || !payloadPart) {
    throw new CalendarCryptoError('Unsupported encrypted token version or missing segments');
  }

  const iv = decodeBase64Url(ivPart);
  const encryptedBytes = decodeBase64Url(payloadPart);
  if (!iv || iv.byteLength !== AES_GCM_IV_BYTES) {
    throw new CalendarCryptoError('Invalid AES-GCM initialization vector');
  }
  if (!encryptedBytes || encryptedBytes.byteLength < AES_GCM_MIN_CIPHERTEXT_BYTES) {
    throw new CalendarCryptoError('Invalid AES-GCM ciphertext payload');
  }

  const key = await deriveAesGcmKey(keyMaterial, ['decrypt']);

  try {
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, encryptedBytes);
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(decrypted);
  } catch {
    throw new CalendarCryptoError('Failed to decrypt or authenticate secret token');
  }
}

/**
 * Signs an OAuth state payload `{ userId, returnUrl, exp, nonce }` with HMAC-SHA256.
 * Defaults to a 10-minute TTL (`OAUTH_STATE_TTL_MS`) and a random 16-byte nonce.
 */
export async function signOAuthState(input: SignOAuthStateInput, secret: string): Promise<string> {
  if (!secret || secret.trim().length === 0) {
    throw new CalendarCryptoError('OAuth state signing secret must be non-empty');
  }

  const nowMs = input.nowMs ?? Date.now();
  const payload = OAuthStatePayloadSchema.parse({
    userId: input.userId,
    returnUrl: input.returnUrl,
    exp: input.exp ?? nowMs + OAUTH_STATE_TTL_MS,
    nonce: input.nonce ?? generateRandomToken(16),
  });

  const payloadPart = encodeBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signingInput = `${OAUTH_STATE_VERSION}.${payloadPart}`;
  const mac = await computeHmacSha256(signingInput, secret);
  const sigPart = encodeBase64Url(mac);

  return `${signingInput}.${sigPart}`;
}

/**
 * Verifies an HMAC-SHA256 OAuth state token using constant-time signature comparison
 * and enforces expiration against `nowMs`.
 */
export async function verifyOAuthState(
  token: string,
  secret: string,
  nowMs: number = Date.now(),
): Promise<VerifyOAuthStateResult> {
  if (!secret || secret.trim().length === 0) {
    return { valid: false, reason: 'missing_secret' };
  }

  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'malformed' };
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return { valid: false, reason: 'malformed' };
  }

  const [version, payloadPart, sigPart] = parts;
  if (version !== OAUTH_STATE_VERSION || !payloadPart || !sigPart) {
    return { valid: false, reason: 'malformed' };
  }

  const signingInput = `${version}.${payloadPart}`;
  const expectedMac = await computeHmacSha256(signingInput, secret);
  const expectedSigPart = encodeBase64Url(expectedMac);

  const signatureMatches = await constantTimeEqualStrings(sigPart, expectedSigPart);
  if (!signatureMatches) {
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

  const validated = OAuthStatePayloadSchema.safeParse(parsedJson);
  if (!validated.success) {
    return { valid: false, reason: 'malformed' };
  }

  if (!Number.isFinite(nowMs) || validated.data.exp <= nowMs) {
    return { valid: false, reason: 'expired' };
  }

  return { valid: true, payload: validated.data };
}

/**
 * Produces an HMAC-SHA256 digest of a webhook channel token for storage in D1.
 */
export async function hashChannelToken(token: string, secret: string): Promise<string> {
  if (!token || token.trim().length === 0) {
    throw new CalendarCryptoError('Channel token must be non-empty');
  }
  if (!secret || secret.trim().length === 0) {
    throw new CalendarCryptoError('Channel token HMAC secret must be non-empty');
  }

  const mac = await computeHmacSha256(`channel-token:${token}`, secret);
  return encodeBase64Url(mac);
}

/**
 * Constant-time HMAC-SHA256 verification of Google webhook `X-Goog-Channel-Token`
 * against the stored `watch_channel_token_hash`.
 */
export async function verifyChannelTokenHash(
  token: string,
  expectedHash: string,
  secret: string,
): Promise<boolean> {
  if (
    !token ||
    token.trim().length === 0 ||
    !expectedHash ||
    expectedHash.trim().length === 0 ||
    !secret ||
    secret.trim().length === 0
  ) {
    return false;
  }

  const computedHash = await hashChannelToken(token, secret);
  return constantTimeEqualStrings(computedHash, expectedHash);
}
