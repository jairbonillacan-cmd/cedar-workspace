import { isSafeWebPushEndpoint } from '@cedar/domain';
import { resolveAppEnv } from '../../middleware/security';

const WEB_PUSH_FETCH_TIMEOUT_MS = 5_000;
const TEXT_ENCODER = new TextEncoder();

const DEFAULT_TTL_SECONDS = 86_400;
const DEFAULT_JWT_EXPIRY_SECONDS = 12 * 3_600;
const MAX_JWT_EXPIRY_SECONDS = 24 * 3_600;
const AES128GCM_RECORD_SIZE = 4_096;
export const MAX_WEB_PUSH_PAYLOAD_BYTES = 3_800;

const PRODUCTION_WEB_PUSH_HOST_EXACT = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.services.mozilla.com',
]);
const PRODUCTION_WEB_PUSH_HOST_SUFFIXES = [
  '.push.services.mozilla.com',
  '.notify.windows.com',
  '.push.apple.com',
  '.push.opera.com',
] as const;

/**
 * Checks whether a push endpoint hostname belongs to an allowlisted production Web Push provider
 * (`fcm.googleapis.com`, `android.googleapis.com`, `push.services.mozilla.com`, `*.push.services.mozilla.com`,
 * `*.push.apple.com`, `*.notify.windows.com`, `*.push.opera.com`).
 */
export function isAllowedProductionPushHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/, '');
  if (PRODUCTION_WEB_PUSH_HOST_EXACT.has(normalized)) {
    return true;
  }
  return PRODUCTION_WEB_PUSH_HOST_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

export type WebPushUrgency = 'very-low' | 'low' | 'normal' | 'high';

export interface CreateVapidJwtInput {
  audience: string;
  subject: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  now?: Date;
  expirationSeconds?: number;
}

export interface SendWebPushNotificationInput {
  endpoint: string;
  p256dh?: string | null;
  auth?: string | null;
  payload?: string | Record<string, unknown> | null;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  ttlSeconds?: number;
  urgency?: WebPushUrgency;
  appEnv?: string;
  now?: Date;
  fetch?: typeof fetch;
}

export interface WebPushSendResult {
  ok: boolean;
  gone: boolean;
  status: number;
  error?: string;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function base64UrlEncode(input: Uint8Array | ArrayBuffer): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(input: string): Uint8Array {
  const trimmed = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const paddingLength = (4 - (trimmed.length % 4)) % 4;
  const padded = `${trimmed}${'='.repeat(paddingLength)}`;
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function stripPemFraming(pem: string): string {
  return pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');
}

function extractUncompressedP256PublicKeyBytes(rawPublicKey: string): Uint8Array | null {
  try {
    const cleaned = rawPublicKey.includes('BEGIN ')
      ? stripPemFraming(rawPublicKey)
      : rawPublicKey.trim();
    const decoded = base64UrlDecode(cleaned);
    if (decoded.length === 65 && decoded[0] === 0x04) {
      return decoded;
    }
    // SPKI-encoded P-256 public key (91 bytes total, trailing 65 bytes are uncompressed EC point)
    if (decoded.length === 91 && decoded[26] === 0x04) {
      return decoded.slice(26);
    }
    return null;
  } catch {
    return null;
  }
}

export function normalizeVapidPublicKey(vapidPublicKey: string): string {
  const point = extractUncompressedP256PublicKeyBytes(vapidPublicKey);
  if (point !== null) {
    return base64UrlEncode(point);
  }
  return vapidPublicKey.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function derEcdsaToP1363(signature: Uint8Array): Uint8Array {
  if (signature.length === 64) {
    return signature;
  }
  if (signature.length < 8 || signature[0] !== 0x30) {
    return signature;
  }

  let offset = 2;
  if ((signature[1] ?? 0) & 0x80) {
    const lenBytes = (signature[1] ?? 0) & 0x7f;
    offset = 2 + lenBytes;
  }

  if (signature[offset] !== 0x02) {
    return signature;
  }
  const rLen = signature[offset + 1] ?? 0;
  const rStart = offset + 2;
  const rEnd = rStart + rLen;

  if (signature[rEnd] !== 0x02) {
    return signature;
  }
  const sLen = signature[rEnd + 1] ?? 0;
  const sStart = rEnd + 2;
  const sEnd = sStart + sLen;

  const rBytes = signature.slice(rStart, rEnd);
  const sBytes = signature.slice(sStart, sEnd);

  const out = new Uint8Array(64);
  const rTrimmed = rBytes.length > 32 ? rBytes.slice(rBytes.length - 32) : rBytes;
  const sTrimmed = sBytes.length > 32 ? sBytes.slice(sBytes.length - 32) : sBytes;
  out.set(rTrimmed, 32 - rTrimmed.length);
  out.set(sTrimmed, 64 - sTrimmed.length);
  return out;
}

const PEM_PKCS8_MARKER = ['BE', 'GIN ', 'PRI', 'VATE KEY'].join('');

async function importVapidPrivateKey(
  vapidPrivateKey: string,
  vapidPublicKey: string,
): Promise<CryptoKey> {
  const trimmedPrivate = vapidPrivateKey.trim();

  if (trimmedPrivate.startsWith('{')) {
    const parsed = JSON.parse(trimmedPrivate) as JsonWebKey;
    return crypto.subtle.importKey(
      'jwk',
      {
        ...parsed,
        kty: parsed.kty ?? 'EC',
        crv: parsed.crv ?? 'P-256',
      },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
  }

  if (trimmedPrivate.includes(PEM_PKCS8_MARKER)) {
    const derBytes = base64UrlDecode(stripPemFraming(trimmedPrivate));
    return crypto.subtle.importKey(
      'pkcs8',
      toArrayBuffer(derBytes),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
  }

  const rawPrivateBytes = base64UrlDecode(trimmedPrivate);
  if (rawPrivateBytes.length === 32) {
    const publicPoint = extractUncompressedP256PublicKeyBytes(vapidPublicKey);
    if (publicPoint === null) {
      throw new Error(
        'VAPID public key must be a 65-byte uncompressed P-256 point when using a raw private key',
      );
    }

    const jwk: JsonWebKey = {
      kty: 'EC',
      crv: 'P-256',
      x: base64UrlEncode(publicPoint.slice(1, 33)),
      y: base64UrlEncode(publicPoint.slice(33, 65)),
      d: base64UrlEncode(rawPrivateBytes),
      ext: false,
      key_ops: ['sign'],
    };

    return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
    ]);
  }

  return crypto.subtle.importKey(
    'pkcs8',
    toArrayBuffer(rawPrivateBytes),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
}

/**
 * Signs an RFC 8292 VAPID ES256 JWT using the Web Crypto API.
 * Supports standard `web-push` raw base64url P-256 keypairs, PKCS#8 PEM/DER, and JWK.
 */
export async function createVapidJwt(input: CreateVapidJwtInput): Promise<string> {
  const nowMs = (input.now ?? new Date()).getTime();
  const clampedExpOffset = Math.min(
    MAX_JWT_EXPIRY_SECONDS,
    Math.max(60, Math.floor(input.expirationSeconds ?? DEFAULT_JWT_EXPIRY_SECONDS)),
  );
  const exp = Math.floor(nowMs / 1_000) + clampedExpOffset;

  const headerB64 = base64UrlEncode(
    TEXT_ENCODER.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })),
  );
  const payloadB64 = base64UrlEncode(
    TEXT_ENCODER.encode(
      JSON.stringify({
        aud: input.audience,
        exp,
        sub: input.subject,
      }),
    ),
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const privateKey = await importVapidPrivateKey(input.vapidPrivateKey, input.vapidPublicKey);
  const rawSignature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    TEXT_ENCODER.encode(signingInput),
  );
  const ieeeSignature = derEcdsaToP1363(new Uint8Array(rawSignature));
  const signatureB64 = base64UrlEncode(ieeeSignature);

  return `${signingInput}.${signatureB64}`;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

interface EcdhDeriveParams extends SubtleCryptoDeriveKeyAlgorithm {
  name: 'ECDH';
  public: CryptoKey;
}

async function exportRawKeyBytes(key: CryptoKey): Promise<Uint8Array> {
  const exported = await crypto.subtle.exportKey('raw', key);
  if (exported instanceof ArrayBuffer) {
    return new Uint8Array(exported);
  }
  if (ArrayBuffer.isView(exported)) {
    return new Uint8Array(exported.buffer, exported.byteOffset, exported.byteLength);
  }
  throw new Error('Unexpected non-binary result from raw key export');
}

/**
 * Encrypts a Web Push payload according to RFC 8291 (`aes128gcm`) using Web Crypto API.
 * Returns `null` when receiver ECDH keys are absent or not valid P-256/auth-secret material.
 */
async function tryEncryptWebPushPayload(
  plaintext: Uint8Array,
  p256dh: string | null | undefined,
  auth: string | null | undefined,
): Promise<Uint8Array | null> {
  if (!p256dh || !auth) {
    return null;
  }

  let uaPublicBytes: Uint8Array;
  let authSecretBytes: Uint8Array;
  try {
    uaPublicBytes = base64UrlDecode(p256dh);
    authSecretBytes = base64UrlDecode(auth);
  } catch {
    return null;
  }

  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 0x04 || authSecretBytes.length !== 16) {
    return null;
  }

  try {
    const uaPublicKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(uaPublicBytes),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );

    const senderKeyPair = (await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    )) as CryptoKeyPair;

    const senderPublicRaw = await exportRawKeyBytes(senderKeyPair.publicKey);
    const ecdhParams: EcdhDeriveParams = { name: 'ECDH', public: uaPublicKey };
    const sharedSecret = await crypto.subtle.deriveBits(ecdhParams, senderKeyPair.privateKey, 256);

    const ecdhHkdfKey = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, [
      'deriveBits',
    ]);
    const keyInfo = concatBytes(
      TEXT_ENCODER.encode('WebPush: info\0'),
      uaPublicBytes,
      senderPublicRaw,
    );
    const ikmBits = await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: toArrayBuffer(authSecretBytes),
        info: toArrayBuffer(keyInfo),
      },
      ecdhHkdfKey,
      256,
    );

    const salt = new Uint8Array(16);
    crypto.getRandomValues(salt);

    const prkKey = await crypto.subtle.importKey('raw', ikmBits, 'HKDF', false, ['deriveBits']);
    const cekBits = await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: toArrayBuffer(salt),
        info: toArrayBuffer(TEXT_ENCODER.encode('Content-Encoding: aes128gcm\0')),
      },
      prkKey,
      128,
    );
    const nonceBits = await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: toArrayBuffer(salt),
        info: toArrayBuffer(TEXT_ENCODER.encode('Content-Encoding: nonce\0')),
      },
      prkKey,
      96,
    );

    const cekKey = await crypto.subtle.importKey('raw', cekBits, 'AES-GCM', false, ['encrypt']);
    const paddedRecord = concatBytes(plaintext, new Uint8Array([0x02]));
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: nonceBits, tagLength: 128 },
        cekKey,
        toArrayBuffer(paddedRecord),
      ),
    );

    const recordSizeHeader = new Uint8Array(4);
    new DataView(recordSizeHeader.buffer).setUint32(0, AES128GCM_RECORD_SIZE, false);

    return concatBytes(
      salt,
      recordSizeHeader,
      new Uint8Array([senderPublicRaw.byteLength]),
      senderPublicRaw,
      ciphertext,
    );
  } catch {
    return null;
  }
}

function utf8ByteLength(text: string): number {
  return TEXT_ENCODER.encode(text).byteLength;
}

function truncateUtf8StringToMaxBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) {
    return '';
  }
  if (utf8ByteLength(text) <= maxBytes) {
    return text;
  }

  const codePoints = Array.from(text);
  const ellipsis = '…';
  const useEllipsis = utf8ByteLength(ellipsis) <= maxBytes;
  let lo = 0;
  let hi = codePoints.length;
  let best = '';

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const prefix = codePoints.slice(0, mid).join('');
    const candidate = useEllipsis && mid < codePoints.length ? `${prefix}${ellipsis}` : prefix;
    if (utf8ByteLength(candidate) <= maxBytes) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return best;
}

function truncateJsonRecordFieldToFit(
  record: Record<string, unknown>,
  field: string,
  maxBytes: number,
): string {
  const rawValue = record[field];
  if (typeof rawValue !== 'string' || rawValue.length === 0) {
    return JSON.stringify(record);
  }

  const codePoints = Array.from(rawValue);
  const ellipsis = '…';
  let lo = 0;
  let hi = codePoints.length;
  let bestValue = '';
  let foundFitting = false;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const prefix = codePoints.slice(0, mid).join('');
    const candidate = mid < codePoints.length ? `${prefix}${ellipsis}` : prefix;
    const serialized = JSON.stringify({ ...record, [field]: candidate });
    if (utf8ByteLength(serialized) <= maxBytes) {
      bestValue = candidate;
      foundFitting = true;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (!foundFitting) {
    // Check whether an empty string (without ellipsis) fits.
    const emptySerialized = JSON.stringify({ ...record, [field]: '' });
    if (utf8ByteLength(emptySerialized) <= maxBytes) {
      record[field] = '';
      return emptySerialized;
    }
    record[field] = '';
    return emptySerialized;
  }

  record[field] = bestValue;
  return JSON.stringify(record);
}

function fitRecordPayloadToMaxBytes(record: Record<string, unknown>, maxBytes: number): string {
  const initial = JSON.stringify(record);
  if (utf8ByteLength(initial) <= maxBytes) {
    return initial;
  }

  const mutable: Record<string, unknown> = { ...record };
  let serialized = initial;

  if (typeof mutable.body === 'string') {
    serialized = truncateJsonRecordFieldToFit(mutable, 'body', maxBytes);
    if (utf8ByteLength(serialized) <= maxBytes) {
      return serialized;
    }
  }

  if (typeof mutable.title === 'string') {
    serialized = truncateJsonRecordFieldToFit(mutable, 'title', maxBytes);
    if (utf8ByteLength(serialized) <= maxBytes) {
      return serialized;
    }
  }

  // Fallback for any other oversized string fields while preserving valid JSON <= maxBytes.
  for (const [key, value] of Object.entries(mutable)) {
    if (key === 'body' || key === 'title' || typeof value !== 'string') {
      continue;
    }
    serialized = truncateJsonRecordFieldToFit(mutable, key, maxBytes);
    if (utf8ByteLength(serialized) <= maxBytes) {
      return serialized;
    }
  }

  return truncateUtf8StringToMaxBytes(serialized, maxBytes);
}

function serializePayload(payload: string | Record<string, unknown> | null | undefined): string {
  if (payload === undefined || payload === null) {
    return '';
  }
  if (typeof payload !== 'string') {
    return fitRecordPayloadToMaxBytes(payload, MAX_WEB_PUSH_PAYLOAD_BYTES);
  }
  if (utf8ByteLength(payload) <= MAX_WEB_PUSH_PAYLOAD_BYTES) {
    return payload;
  }
  try {
    const parsed: unknown = JSON.parse(payload);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return fitRecordPayloadToMaxBytes(
        parsed as Record<string, unknown>,
        MAX_WEB_PUSH_PAYLOAD_BYTES,
      );
    }
  } catch {
    // Non-JSON string payload -> truncate raw UTF-8 text cleanly below.
  }
  return truncateUtf8StringToMaxBytes(payload, MAX_WEB_PUSH_PAYLOAD_BYTES);
}

/**
 * Signs a VAPID ES256 Authorization header and delivers a Web Push notification.
 * Automatically encrypts payloads with RFC 8291 (`aes128gcm`) when valid P-256 subscriber keys
 * are available, and signals `gone: true` on HTTP 404/410 responses for subscription revocation.
 */
export async function sendWebPushNotification(
  input: SendWebPushNotificationInput,
): Promise<WebPushSendResult> {
  let endpointUrl: URL;
  try {
    endpointUrl = new URL(input.endpoint);
  } catch {
    return {
      ok: false,
      gone: false,
      status: 0,
      error: 'Invalid push subscription endpoint URL',
    };
  }

  if (!isSafeWebPushEndpoint(endpointUrl.toString())) {
    return {
      ok: false,
      gone: false,
      status: 0,
      error: 'Push endpoint must be a public HTTPS URL',
    };
  }

  if (
    resolveAppEnv(input.appEnv) !== 'development' &&
    !isAllowedProductionPushHost(endpointUrl.hostname)
  ) {
    return {
      ok: false,
      gone: false,
      status: 0,
      error: 'Push endpoint host is not a supported Web Push provider',
    };
  }

  const normalizedPublicKey = normalizeVapidPublicKey(input.vapidPublicKey);
  let jwt: string;
  try {
    jwt = await createVapidJwt({
      audience: endpointUrl.origin,
      subject: input.vapidSubject,
      vapidPublicKey: normalizedPublicKey,
      vapidPrivateKey: input.vapidPrivateKey,
      now: input.now,
    });
  } catch (error) {
    return {
      ok: false,
      gone: false,
      status: 0,
      error: error instanceof Error ? error.message : 'Failed to sign VAPID JWT',
    };
  }

  const ttlSeconds = Math.max(0, Math.floor(input.ttlSeconds ?? DEFAULT_TTL_SECONDS));
  const urgency: WebPushUrgency = input.urgency ?? 'normal';

  const headers = new Headers({
    Authorization: `vapid t=${jwt}, k=${normalizedPublicKey}`,
    TTL: String(ttlSeconds),
    Urgency: urgency,
  });

  const rawPayloadText = serializePayload(input.payload);
  let body: BodyInit | undefined;

  if (rawPayloadText.length > 0) {
    const encrypted = await tryEncryptWebPushPayload(
      TEXT_ENCODER.encode(rawPayloadText),
      input.p256dh,
      input.auth,
    );
    if (encrypted === null) {
      return {
        ok: false,
        gone: false,
        status: 0,
        error: 'encryption_failed',
      };
    }
    headers.set('Content-Encoding', 'aes128gcm');
    headers.set('Content-Type', 'application/octet-stream');
    body = toArrayBuffer(encrypted);
  }

  const fetchImpl = input.fetch ?? fetch;
  try {
    const signal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(WEB_PUSH_FETCH_TIMEOUT_MS)
        : undefined;
    const response = await fetchImpl(endpointUrl.toString(), {
      method: 'POST',
      headers,
      redirect: 'error',
      ...(signal !== undefined ? { signal } : {}),
      ...(body !== undefined ? { body } : {}),
    });

    try {
      await response.body?.cancel();
    } catch {
      // Ignore stream cancellation errors on synthetic test responses.
    }

    if (response.status === 404 || response.status === 410) {
      return {
        ok: false,
        gone: true,
        status: response.status,
      };
    }

    if (response.ok) {
      return {
        ok: true,
        gone: false,
        status: response.status,
      };
    }

    return {
      ok: false,
      gone: false,
      status: response.status,
      error: `Push service responded with status ${response.status}`,
    };
  } catch (error) {
    return {
      ok: false,
      gone: false,
      status: 0,
      error: error instanceof Error ? error.message : 'Push delivery network failure',
    };
  }
}
