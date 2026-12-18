/// <reference lib="webworker" />
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { initializeApp } from 'firebase/app';
import { getMessaging, onBackgroundMessage } from 'firebase/messaging/sw';
import { firebaseVapidKey, firebaseWebConfig } from './config/firebaseWeb';
import { NAVIGATION_FALLBACK_DENYLIST } from './pwa/navigationFallback';
import { readMutedPushAccounts, readPushAccount } from './pwa/pushAccount';
import {
  backgroundDisplaysAutomatically,
  backgroundNoticeAction,
  customerBackgroundNotificationOptions,
  customerPushVisible,
  deliveryPathFromPushData,
  logCustomerPush,
  pushCopy,
} from './pwa/pushPolicy';

declare let self: ServiceWorkerGlobalScope;

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), {
  denylist: [...NAVIGATION_FALLBACK_DENYLIST],
}));

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});

self.addEventListener('notificationclick', (event) => {
  event.stopImmediatePropagation();
  event.notification.close();
  const path = deliveryPathFromPushData(event.notification.data);
  event.waitUntil(openDelivery(path ?? '/'));
});

self.addEventListener('pushsubscriptionchange', () => {
  void self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    clients.forEach((client) => client.postMessage({ type: 'riders-push-token-refresh' }));
  });
});

const firebaseConfig = firebaseWebConfig();
if (firebaseConfig && firebaseVapidKey()) {
  const messaging = getMessaging(initializeApp(firebaseConfig));
  onBackgroundMessage(messaging, async (payload) => {
    const copy = pushCopy(payload.data);
    const activeAccountId = await readPushAccount().catch(() => null);
    const muted = await readMutedPushAccounts().catch(() => []);
    const accountVisible = customerPushVisible(activeAccountId, copy.accountId);
    const suppressed = Boolean(copy.accountId && muted.includes(copy.accountId.toLowerCase()));
    if (copy.accountId && !accountVisible) logCustomerPush('identity_mismatch');
    const action = backgroundNoticeAction({
      accountVisible,
      displaysAutomatically: backgroundDisplaysAutomatically(payload),
      hasTitle: Boolean(copy.title ?? payload.notification?.title),
      suppressed,
    });
    if (action === 'close') {
      const shown = await self.registration.getNotifications();
      shown.forEach((notification) => {
        if (!suppressed) {
          notification.close();
          return;
        }
        const accountId = pushCopy(notification.data).accountId;
        if (accountId && copy.accountId && accountId.toLowerCase() === copy.accountId.toLowerCase()) {
          notification.close();
        }
      });
      return;
    }
    if (action !== 'show') return;
    const hostname = new URL(self.registration.scope).hostname;
    const options = customerBackgroundNotificationOptions(copy.body ?? '', payload.data, hostname);
    await self.registration.showNotification(copy.title ?? 'Riders Delivery', options);
  });
} else {
  logCustomerPush('firebase_config_missing');
}

async function openDelivery(path: string | null): Promise<void> {
  const origin = new URL(self.registration.scope).origin;
  const target = path ? new URL(path, origin) : null;
  if (target && target.origin !== origin) return;
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const existing = clients.find((client) => {
    try {
      return new URL(client.url).origin === origin;
    } catch {
      return false;
    }
  });
  if (existing) {
    await existing.focus();
    if (target) existing.postMessage({ type: 'riders-open-delivery', path: target.pathname });
    return;
  }
  if (target) await self.clients.openWindow(target.href);
}
