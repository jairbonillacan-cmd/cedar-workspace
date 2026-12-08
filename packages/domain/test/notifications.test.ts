import { describe, expect, it } from 'vitest';
import {
  AccountDeleteResultSchema,
  AccountExportBundleSchema,
  CalendarConnectionSummarySchema,
  CreateInMindInputSchema,
  NotificationItemSchema,
  NotificationPreferencesSchema,
  PushSubscriptionInputSchema,
  UpdateNotificationPreferencesInputSchema,
} from '../src';
import { isValidWebPushAuthSecret, isValidWebPushP256dhKey } from '../src/notifications';

const NOW = '2026-12-07T10:00:00.000Z';

function toBase64Url(bytes: Uint8Array, padded = false): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  const b64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_');
  return padded ? b64 : b64.replace(/=+$/g, '');
}

function makeUncompressedP256KeyBytes(prefix = 0x04, length = 65): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes[0] = prefix;
  for (let i = 1; i < length; i += 1) {
    bytes[i] = (i * 7 + 13) & 0xff;
  }
  return bytes;
}

function makeAuthBytes(length = 16): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    bytes[i] = (i * 11 + 5) & 0xff;
  }
  return bytes;
}

const VALID_P256DH = toBase64Url(makeUncompressedP256KeyBytes());
const VALID_P256DH_PADDED = toBase64Url(makeUncompressedP256KeyBytes(), true);
const VALID_AUTH = toBase64Url(makeAuthBytes());
const VALID_AUTH_PADDED = toBase64Url(makeAuthBytes(), true);

describe('domain notifications, calendar connections, in-mind, and account schemas', () => {
  it('validates CalendarConnectionSummary without exposing secret tokens', () => {
    const parsed = CalendarConnectionSummarySchema.parse({
      id: 'conn-1',
      userId: 'user-1',
      providerId: 'google',
      externalAccountEmail: 'member@example.com',
      externalCalendarId: 'primary',
      calendarName: 'Personal',
      status: 'active',
      lastSyncedAt: NOW,
      watchExpiresAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(parsed.status).toBe('active');
    expect(parsed.providerId).toBe('google');
  });

  it('validates CreateInMindInput bounds', () => {
    const valid = CreateInMindInputSchema.parse({
      title: 'Revisar renovacion de seguro',
      nudgeIntervalDays: 3,
    });
    expect(valid.title).toBe('Revisar renovacion de seguro');
    expect(() => CreateInMindInputSchema.parse({ title: '   ' })).toThrow();
    expect(() => CreateInMindInputSchema.parse({ title: 'Test', nudgeIntervalDays: 90 })).toThrow();
  });

  it('validates NotificationItem, PushSubscriptionInput, and NotificationPreferences', () => {
    const item = NotificationItemSchema.parse({
      id: 'notif-1',
      userId: 'user-1',
      kind: 'in_mind_nudge',
      entityType: 'in_mind',
      entityId: 'im-1',
      title: 'En mente: Revisar seguro',
      body: 'Lo guardaste hace 3 dias.',
      deepLink: '/tasks?view=in_mind',
      readAt: null,
      dismissedAt: null,
      createdAt: NOW,
    });
    expect(item.kind).toBe('in_mind_nudge');

    const push = PushSubscriptionInputSchema.parse({
      endpoint: 'https://push.example.com/sub/abc123',
      p256dh: VALID_P256DH,
      auth: VALID_AUTH,
    });
    expect(push.channelType).toBe('web_push');

    const prefs = NotificationPreferencesSchema.parse({
      locale: 'es',
      theme: 'dark',
      timezone: 'America/Mexico_City',
      defaultAiEnabled: true,
      autoAcceptAi: false,
      quietHoursStart: '22:00',
      quietHoursEnd: '07:30',
      morningDigestTime: '08:00',
      morningDigestEmailEnabled: false,
      activePushSubscriptions: 1,
    });
    expect(prefs.quietHoursStart).toBe('22:00');

    expect(() =>
      UpdateNotificationPreferencesInputSchema.parse({ quietHoursStart: '25:99' }),
    ).toThrow();
  });

  it('validates AccountExportBundle and AccountDeleteResult', () => {
    const bundle = AccountExportBundleSchema.parse({
      exportedAt: NOW,
      schemaVersion: 1,
      user: {
        id: 'user-1',
        email: 'member@example.com',
        name: 'Member',
        locale: 'es',
        timezone: 'UTC',
        createdAt: NOW,
      },
      notes: [],
      tasks: [],
      calendarEvents: [],
      inMindItems: [],
      tags: [],
      credits: null,
    });
    expect(bundle.schemaVersion).toBe(1);

    const del = AccountDeleteResultSchema.parse({
      deleted: true,
      deletedAt: NOW,
      purgedR2Objects: 4,
      revokedConnections: 1,
    });
    expect(del.purgedR2Objects).toBe(4);
  });

  it('strictly validates Web Push p256dh (65 bytes, 0x04 prefix) and auth (16 bytes) keys', () => {
    // Valid unpadded and padded base64url keys
    expect(isValidWebPushP256dhKey(VALID_P256DH)).toBe(true);
    expect(isValidWebPushP256dhKey(VALID_P256DH_PADDED)).toBe(true);
    expect(isValidWebPushAuthSecret(VALID_AUTH)).toBe(true);
    expect(isValidWebPushAuthSecret(VALID_AUTH_PADDED)).toBe(true);

    expect(
      PushSubscriptionInputSchema.parse({
        channelType: 'web_push',
        endpoint: 'https://fcm.googleapis.com/fcm/send/device-valid',
        p256dh: VALID_P256DH_PADDED,
        auth: VALID_AUTH_PADDED,
      }).p256dh,
    ).toBe(VALID_P256DH_PADDED);

    // Payloadless web_push or non-web_push subscriptions without keys remain valid
    expect(
      PushSubscriptionInputSchema.parse({
        channelType: 'web_push',
        endpoint: 'https://fcm.googleapis.com/fcm/send/device-tickle',
      }).p256dh,
    ).toBeUndefined();
    expect(
      PushSubscriptionInputSchema.parse({
        channelType: 'web_push',
        endpoint: 'https://fcm.googleapis.com/fcm/send/device-null-keys',
        p256dh: null,
        auth: null,
      }).auth,
    ).toBeNull();
    expect(
      PushSubscriptionInputSchema.parse({
        channelType: 'expo',
        endpoint: 'https://exp.host/--/api/v2/push/send',
      }).channelType,
    ).toBe('expo');

    // Invalid p256dh lengths (64, 66, 91 SPKI) and wrong leading byte (0x02, 0x03, 0x00)
    const invalidP256dhSamples = [
      toBase64Url(makeUncompressedP256KeyBytes(0x04, 64)),
      toBase64Url(makeUncompressedP256KeyBytes(0x04, 66)),
      toBase64Url(makeUncompressedP256KeyBytes(0x04, 91)),
      toBase64Url(makeUncompressedP256KeyBytes(0x02, 65)),
      toBase64Url(makeUncompressedP256KeyBytes(0x03, 65)),
      toBase64Url(makeUncompressedP256KeyBytes(0x00, 65)),
      `${VALID_P256DH.slice(0, -1)}+`,
      `${VALID_P256DH.slice(0, -1)}/`,
      `${VALID_P256DH}==`,
      'BOr6_abcdefghijklmnopqrstuvwxyz123456',
    ];
    for (const badKey of invalidP256dhSamples) {
      expect(isValidWebPushP256dhKey(badKey), `expected invalid p256dh: ${badKey}`).toBe(false);
      expect(
        PushSubscriptionInputSchema.safeParse({
          endpoint: 'https://fcm.googleapis.com/fcm/send/device-bad-p256dh',
          p256dh: badKey,
          auth: VALID_AUTH,
        }).success,
      ).toBe(false);
    }

    // Invalid auth lengths (15, 17, 8) and non-base64url characters / bad padding
    const invalidAuthSamples = [
      toBase64Url(makeAuthBytes(15)),
      toBase64Url(makeAuthBytes(17)),
      toBase64Url(makeAuthBytes(8)),
      `${VALID_AUTH.slice(0, -1)}+`,
      `${VALID_AUTH.slice(0, -1)}/`,
      `${VALID_AUTH}=`,
      'auth_secret_1234',
    ];
    for (const badAuth of invalidAuthSamples) {
      expect(isValidWebPushAuthSecret(badAuth), `expected invalid auth: ${badAuth}`).toBe(false);
      expect(
        PushSubscriptionInputSchema.safeParse({
          endpoint: 'https://fcm.googleapis.com/fcm/send/device-bad-auth',
          p256dh: VALID_P256DH,
          auth: badAuth,
        }).success,
      ).toBe(false);
    }

    // Half-supplied encryption keys on web_push must be rejected
    expect(
      PushSubscriptionInputSchema.safeParse({
        channelType: 'web_push',
        endpoint: 'https://fcm.googleapis.com/fcm/send/device-half-1',
        p256dh: VALID_P256DH,
      }).success,
    ).toBe(false);
    expect(
      PushSubscriptionInputSchema.safeParse({
        channelType: 'web_push',
        endpoint: 'https://fcm.googleapis.com/fcm/send/device-half-2',
        auth: VALID_AUTH,
      }).success,
    ).toBe(false);

    // Invalid p256dh/auth supplied on non-web_push channel is still rejected
    expect(
      PushSubscriptionInputSchema.safeParse({
        channelType: 'expo',
        endpoint: 'https://exp.host/--/api/v2/push/send',
        p256dh: 'not-a-valid-p256dh-key',
      }).success,
    ).toBe(false);
  });
});
