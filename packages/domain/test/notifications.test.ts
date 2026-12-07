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

const NOW = '2026-12-07T10:00:00.000Z';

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
      p256dh: 'BOr6_abcdefghijklmnopqrstuvwxyz123456',
      auth: 'auth_secret_1234',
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
});
