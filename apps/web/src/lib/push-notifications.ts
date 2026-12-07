import type { CedarApiClient, PushSubscriptionSummary } from '@cedar/api-client';

export type NotificationPermissionState = NotificationPermission | 'unsupported';

export type SubscribeWebPushResult =
  | {
      readonly status: 'subscribed';
      readonly subscription: PushSubscriptionSummary;
    }
  | {
      readonly status:
        | 'unsupported'
        | 'unconfigured'
        | 'permission_denied'
        | 'permission_dismissed';
    };

export interface UnsubscribeWebPushResult {
  readonly unsubscribedBrowser: boolean;
  readonly deletedSubscriptionIds: readonly string[];
}

/**
 * Feature-detects browser Web Push support without User-Agent sniffing.
 */
export function isWebPushSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  return (
    'Notification' in window &&
    window.Notification !== undefined &&
    'PushManager' in window &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker)
  );
}

/**
 * Reads the current Notification permission state using feature detection.
 */
export function getNotificationPermissionState(): NotificationPermissionState {
  if (!isWebPushSupported()) {
    return 'unsupported';
  }
  return window.Notification.permission ?? 'default';
}

/**
 * Converts a base64url-encoded VAPID public key into a Uint8Array suitable for
 * `PushManager.subscribe({ applicationServerKey })`.
 */
export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const cleaned = base64String.trim().replace(/\s+/g, '');
  const paddingLength = (4 - (cleaned.length % 4)) % 4;
  const base64 = `${cleaned}${'='.repeat(paddingLength)}`.replace(/-/g, '+').replace(/_/g, '/');
  const rawData = globalThis.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

/**
 * Encodes an ArrayBuffer into an unpadded RFC 4648 base64url string.
 */
export function arrayBufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return globalThis.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function normalizeBase64Url(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function extractPushSubscriptionKeys(subscription: PushSubscription): {
  readonly p256dh: string | null;
  readonly auth: string | null;
} {
  const rawP256dh =
    typeof subscription.getKey === 'function' ? subscription.getKey('p256dh') : null;
  const rawAuth = typeof subscription.getKey === 'function' ? subscription.getKey('auth') : null;

  const jsonKeys =
    typeof subscription.toJSON === 'function'
      ? (subscription.toJSON().keys ?? undefined)
      : undefined;

  const p256dh =
    rawP256dh instanceof ArrayBuffer
      ? arrayBufferToBase64Url(rawP256dh)
      : normalizeBase64Url(jsonKeys?.p256dh);
  const auth =
    rawAuth instanceof ArrayBuffer
      ? arrayBufferToBase64Url(rawAuth)
      : normalizeBase64Url(jsonKeys?.auth);

  return { p256dh, auth };
}

/**
 * Returns the active browser `PushSubscription` if a service worker is registered and subscribed.
 */
export async function getBrowserPushSubscription(): Promise<PushSubscription | null> {
  if (!isWebPushSupported()) {
    return null;
  }
  try {
    const registration =
      typeof navigator.serviceWorker.getRegistration === 'function'
        ? await navigator.serviceWorker.getRegistration()
        : await navigator.serviceWorker.ready;
    if (
      !registration?.pushManager ||
      typeof registration.pushManager.getSubscription !== 'function'
    ) {
      return null;
    }
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/**
 * Subscribes the current browser to Web Push notifications and registers the
 * resulting endpoint and encryption keys with the Cedar API.
 */
export async function subscribeBrowserWebPush(
  apiClient: CedarApiClient,
): Promise<SubscribeWebPushResult> {
  if (!isWebPushSupported()) {
    return { status: 'unsupported' };
  }

  const vapid = await apiClient.notifications.getVapidPublicKey();
  if (!vapid.configured || !vapid.publicKey || vapid.publicKey.trim().length === 0) {
    return { status: 'unconfigured' };
  }

  let permission: NotificationPermission = window.Notification.permission;
  if (permission === 'denied') {
    return { status: 'permission_denied' };
  }
  if (permission !== 'granted') {
    permission = await window.Notification.requestPermission();
  }
  if (permission === 'denied') {
    return { status: 'permission_denied' };
  }
  if (permission !== 'granted') {
    return { status: 'permission_dismissed' };
  }

  const registration = await navigator.serviceWorker.ready;
  if (!registration?.pushManager) {
    return { status: 'unsupported' };
  }

  const existingSubscription =
    typeof registration.pushManager.getSubscription === 'function'
      ? await registration.pushManager.getSubscription()
      : null;

  const pushSubscription =
    existingSubscription ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapid.publicKey),
    }));

  const { p256dh, auth } = extractPushSubscriptionKeys(pushSubscription);
  const registered = await apiClient.notifications.registerPushSubscription({
    channelType: 'web_push',
    endpoint: pushSubscription.endpoint,
    p256dh,
    auth,
  });

  return {
    status: 'subscribed',
    subscription: registered,
  };
}

/**
 * Unsubscribes the browser push manager if active and removes the corresponding
 * push subscription record(s) from the server.
 */
export async function unsubscribeBrowserWebPush(
  apiClient: CedarApiClient,
  subscriptionId?: string,
): Promise<UnsubscribeWebPushResult> {
  let unsubscribedBrowser = false;
  let browserEndpoint: string | null = null;

  const activeSubscription = await getBrowserPushSubscription();
  if (activeSubscription !== null) {
    browserEndpoint = activeSubscription.endpoint;
    unsubscribedBrowser = await activeSubscription.unsubscribe();
  }

  const deletedSubscriptionIds: string[] = [];

  if (subscriptionId !== undefined && subscriptionId.trim().length > 0) {
    const trimmedId = subscriptionId.trim();
    await apiClient.notifications.deletePushSubscription(trimmedId);
    deletedSubscriptionIds.push(trimmedId);
  } else {
    const { subscriptions } = await apiClient.notifications.listPushSubscriptions();
    const matchedByEndpoint =
      browserEndpoint !== null
        ? subscriptions.filter((sub) => sub.endpoint === browserEndpoint)
        : [];
    const targets =
      matchedByEndpoint.length > 0
        ? matchedByEndpoint
        : subscriptions.filter((sub) => sub.channelType === 'web_push');

    for (const target of targets) {
      await apiClient.notifications.deletePushSubscription(target.id);
      deletedSubscriptionIds.push(target.id);
    }
  }

  return {
    unsubscribedBrowser,
    deletedSubscriptionIds,
  };
}
