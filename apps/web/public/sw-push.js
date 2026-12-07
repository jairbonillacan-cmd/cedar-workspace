const DEFAULT_TITLE = 'Cedar';
const DEFAULT_DEEP_LINK = '/notes';
const DEFAULT_ICON_PATH = '/icon.svg';

function hasControlCharacter(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves a notification deep link strictly to a same-origin relative path.
 * Rejects protocol-relative URLs, external origins, backslashes, and control characters.
 */
function resolveSafeDeepLink(rawDeepLink) {
  if (typeof rawDeepLink !== 'string') {
    return DEFAULT_DEEP_LINK;
  }

  const trimmed = rawDeepLink.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    hasControlCharacter(trimmed)
  ) {
    return DEFAULT_DEEP_LINK;
  }

  try {
    const resolved = new URL(trimmed, self.location.origin);
    if (resolved.origin !== self.location.origin) {
      return DEFAULT_DEEP_LINK;
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return DEFAULT_DEEP_LINK;
  }
}

function readOptionalString(value) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim();
}

function parsePushPayload(pushData) {
  if (!pushData) {
    return {
      title: DEFAULT_TITLE,
      body: '',
      deepLink: DEFAULT_DEEP_LINK,
      tag: undefined,
    };
  }

  try {
    const parsed = pushData.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const title = readOptionalString(parsed.title) || DEFAULT_TITLE;
      const body = readOptionalString(parsed.body);
      const deepLink = resolveSafeDeepLink(parsed.deepLink);
      const tag =
        readOptionalString(parsed.tag) || readOptionalString(parsed.notificationId) || undefined;
      return { title, body, deepLink, tag };
    }
  } catch {
    // Fall through to plain-text parsing when the push payload is not JSON.
  }

  let fallbackBody = '';
  try {
    fallbackBody = readOptionalString(pushData.text());
  } catch {
    fallbackBody = '';
  }

  return {
    title: DEFAULT_TITLE,
    body: fallbackBody,
    deepLink: DEFAULT_DEEP_LINK,
    tag: undefined,
  };
}

self.addEventListener('push', (event) => {
  const payload = parsePushPayload(event.data);
  const notificationOptions = {
    body: payload.body,
    icon: DEFAULT_ICON_PATH,
    badge: DEFAULT_ICON_PATH,
    data: {
      deepLink: payload.deepLink,
    },
  };

  if (payload.tag) {
    notificationOptions.tag = payload.tag;
  }

  event.waitUntil(self.registration.showNotification(payload.title, notificationOptions));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const safeDeepLink = resolveSafeDeepLink(event.notification?.data?.deepLink);
  const targetUrl = new URL(safeDeepLink, self.location.origin).href;

  event.waitUntil(
    (async () => {
      const windowClients = await clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      let exactClient = null;
      let sameOriginClient = null;

      for (const client of windowClients) {
        if (client.url === targetUrl) {
          exactClient = client;
          break;
        }
        try {
          if (sameOriginClient === null && new URL(client.url).origin === self.location.origin) {
            sameOriginClient = client;
          }
        } catch {
          // Ignore malformed client URLs.
        }
      }

      if (exactClient && typeof exactClient.focus === 'function') {
        return exactClient.focus();
      }

      if (sameOriginClient) {
        if (typeof sameOriginClient.navigate === 'function') {
          try {
            await sameOriginClient.navigate(targetUrl);
          } catch {
            // Focus the existing window even if programmatic navigation is blocked.
          }
        }
        if (typeof sameOriginClient.focus === 'function') {
          return sameOriginClient.focus();
        }
      }

      if (typeof clients.openWindow === 'function') {
        return clients.openWindow(targetUrl);
      }

      return undefined;
    })(),
  );
});
