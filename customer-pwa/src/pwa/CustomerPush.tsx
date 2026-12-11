import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { pushNoticeToast, showSuccessToast } from '../components/successToast';
import { useSession } from '../auth/sessionContext';
import { firebasePushConfigured, firebaseVapidKey, firebaseWebConfig } from '../config/firebaseWeb';
import {
  pushDetachPending,
  readPushBinding,
  registerCustomerPushDevice,
  writePushBinding,
} from './pushApi';
import {
  customerPushVisible,
  deliveryPathFromPushData,
  foregroundNoticeKey,
  logCustomerPush,
  notificationAccountIdFromAccessToken,
  pushCopy,
  pushDeviceSyncNeeded,
  pushRegistrationAction,
  shouldShowForegroundNotice,
} from './pushPolicy';
import { readCustomerPushPermission, subscribeCustomerPushPermission } from './pushPermission';
import { writePushAccount } from './pushAccount';

export function CustomerPush() {
  const { status, accessToken } = useSession();
  const navigate = useNavigate();
  const [permission, setPermission] = useState(readCustomerPushPermission);

  useEffect(() => subscribeCustomerPushPermission(setPermission), []);

  useEffect(() => {
    if (!navigator.permissions?.query) return undefined;
    let active = true;
    let statusHandle: PermissionStatus | undefined;
    const apply = () => {
      if (active) setPermission(readCustomerPushPermission());
    };
    void navigator.permissions.query({ name: 'notifications' }).then((next) => {
      if (!active) return;
      statusHandle = next;
      next.addEventListener('change', apply);
      apply();
    }).catch(() => undefined);
    return () => {
      active = false;
      statusHandle?.removeEventListener('change', apply);
    };
  }, []);

  useEffect(() => {
    if (status !== 'signed-in') return;
    if (!firebasePushConfigured()) logCustomerPush('firebase_config_missing');
    if (permission === 'unsupported') logCustomerPush('browser_unsupported');
    else if (permission === 'denied') logCustomerPush('permission_denied');
    else if (permission === 'default') logCustomerPush('permission_default');
  }, [permission, status]);

  useEffect(() => {
    if (status !== 'signed-in' || permission !== 'granted' || !firebasePushConfigured()) return;
    let stopped = false;
    const refresh = () => {
      void registerCurrentToken(accessToken, () => stopped);
    };
    refresh();
    function onMessage(event: MessageEvent) {
      if (event.data?.type === 'riders-push-token-refresh') refresh();
      if (event.data?.type !== 'riders-open-delivery') return;
      const path = deliveryPathFromPushData({ deliveryId: pathId(event.data.path) });
      if (path) navigate(path);
    }
    navigator.serviceWorker?.addEventListener('message', onMessage);
    function onVisible() {
      if (document.visibilityState === 'visible') refresh();
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      navigator.serviceWorker?.removeEventListener('message', onMessage);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [accessToken, navigate, permission, status]);

  useEffect(() => {
    if (status !== 'signed-in' || permission !== 'granted' || !firebasePushConfigured()) return;
    let stopped = false;
    let previousKey: string | null = null;
    let unsubscribe: () => void = () => undefined;
    void import('firebase/messaging').then(async ({ getMessaging, isSupported, onMessage }) => {
      if (stopped) return;
      if (!(await isSupported())) {
        logCustomerPush('fcm_unsupported');
        return;
      }
      const config = firebaseWebConfig();
      if (!config) {
        logCustomerPush('firebase_config_missing');
        return;
      }
      const { initializeApp, getApps } = await import('firebase/app');
      const app = getApps()[0] ?? initializeApp(config);
      unsubscribe = onMessage(getMessaging(app), (payload) => {
        void showForegroundNotice(payload, accessToken, () => stopped, previousKey, (key) => {
          previousKey = key;
        });
      });
    }).catch(() => {
      logCustomerPush('fcm_unsupported');
    });
    return () => {
      stopped = true;
      unsubscribe();
    };
  }, [accessToken, permission, status]);

  return null;
}

async function registerCurrentToken(
  accessToken: () => Promise<string | null>,
  stopped: () => boolean,
): Promise<void> {
  if (!('serviceWorker' in navigator)) {
    logCustomerPush('browser_unsupported');
    return;
  }
  if (!firebasePushConfigured()) {
    logCustomerPush('firebase_config_missing');
    return;
  }
  const registration = await serviceWorkerRegistration(stopped);
  if (stopped()) return;
  if (!registration) {
    logCustomerPush('service_worker_unavailable');
    return;
  }
  const token = await messagingToken(registration);
  const sessionToken = await accessToken();
  if (stopped() || !sessionToken) return;
  if (!token) return;
  const accountId = notificationAccountIdFromAccessToken(sessionToken);
  if (!accountId) {
    logCustomerPush('identity_unavailable');
    return;
  }
  const action = pushRegistrationAction({
    signedIn: true,
    permission: 'granted',
    configured: true,
    accountId,
    token,
    binding: readPushBinding(localStorage),
    pendingDetach: pushDetachPending(localStorage),
  });
  if (!pushDeviceSyncNeeded(action)) return;
  try {
    await registerCustomerPushDevice(sessionToken, token);
  } catch {
    if (!stopped()) logCustomerPush('device_registration_failed');
    return;
  }
  if (stopped()) return;
  if (action === 'register') writePushBinding(localStorage, { accountId, token });
  await writePushAccount(accountId);
}

async function showForegroundNotice(
  payload: { messageId?: string; data?: Record<string, string>; notification?: { title?: string; body?: string } | null },
  accessToken: () => Promise<string | null>,
  stopped: () => boolean,
  previousKey: string | null,
  rememberKey: (key: string) => void,
): Promise<void> {
  if (stopped() || document.visibilityState !== 'visible') return;
  const copy = pushCopy(payload.data ?? payload);
  const sessionToken = await accessToken();
  if (stopped() || !sessionToken) return;
  const accountId = notificationAccountIdFromAccessToken(sessionToken);
  if (!customerPushVisible(accountId, copy.accountId)) {
    if (copy.accountId) logCustomerPush('identity_mismatch');
    return;
  }
  const key = foregroundNoticeKey(payload);
  if (!shouldShowForegroundNotice(previousKey, key, true) || !key) return;
  rememberKey(key);
  const toast = pushNoticeToast({
    id: key,
    title: copy.title ?? payload.notification?.title ?? 'Riders Delivery',
    message: copy.body ?? payload.notification?.body ?? '',
    href: deliveryPathFromPushData(payload.data),
  });
  if (toast) showSuccessToast(toast);
}

async function serviceWorkerRegistration(stopped: () => boolean): Promise<ServiceWorkerRegistration | null> {
  const started = Date.now();
  while (!stopped() && Date.now() - started < 4_000) {
    const registration = await navigator.serviceWorker.getRegistration();
    if (registration) return registration;
    await new Promise((resolve) => window.setTimeout(resolve, 250));
  }
  return null;
}

async function messagingToken(registration: ServiceWorkerRegistration): Promise<string | null> {
  try {
    const { getMessaging, getToken, isSupported } = await import('firebase/messaging');
    if (!(await isSupported())) {
      logCustomerPush('fcm_unsupported');
      return null;
    }
    const config = firebaseWebConfig();
    if (!config) {
      logCustomerPush('firebase_config_missing');
      return null;
    }
    const { initializeApp, getApps } = await import('firebase/app');
    const app = getApps()[0] ?? initializeApp(config);
    const token = await getToken(getMessaging(app), {
      vapidKey: firebaseVapidKey(),
      serviceWorkerRegistration: registration,
    });
    if (!token) logCustomerPush('fcm_token_failed');
    return token || null;
  } catch {
    logCustomerPush('fcm_token_failed');
    return null;
  }
}

function pathId(path: unknown): string | null {
  if (typeof path !== 'string') return null;
  const match = path.match(/^\/deliveries\/([A-Za-z0-9-]{1,80})$/);
  return match?.[1] ?? null;
}
