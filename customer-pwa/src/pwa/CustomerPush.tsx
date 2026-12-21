import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSession } from '../auth/sessionContext';
import { firebasePushConfigured, firebaseWebConfig } from '../config/firebaseWeb';
import {
  appNotificationReminder,
  customerPushVisible,
  customerBackgroundNotificationOptions,
  deliveryPathFromPushData,
  foregroundNoticeKey,
  logCustomerPush,
  notificationAccountIdFromAccessToken,
  pushCopy,
  pushNotificationsDisabled,
  shouldShowForegroundNotice,
  subscribePushPreference,
} from './pushPolicy';
import { readCustomerPushPermission, requestCustomerPushPermission, subscribeCustomerPushPermission } from './pushPermission';
import { requestCustomerPushSync } from './pushSync';

export function CustomerPush() {
  const { status, session, accessToken } = useSession();
  const navigate = useNavigate();
  const [permission, setPermission] = useState(readCustomerPushPermission);
  const [preferenceTick, setPreferenceTick] = useState(0);
  const [dismissedAccount, setDismissedAccount] = useState<string | null>(null);
  const accountId = notificationAccountIdFromAccessToken(session?.accessToken ?? null);

  useEffect(() => subscribeCustomerPushPermission(setPermission), []);
  useEffect(() => subscribePushPreference(() => setPreferenceTick((value) => value + 1)), []);

  // App opening/resume is independent of route changes and booking.
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState !== 'visible') return;
      setPermission(readCustomerPushPermission());
      setDismissedAccount(null);
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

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
      if (readCustomerPushPermission() === 'granted') {
        void requestCustomerPushSync(accessToken, () => stopped).catch(() => undefined);
      }
    };
    refresh();
    function onMessage(event: MessageEvent) {
      if (event.data?.type === 'riders-push-token-refresh') refresh();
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
  }, [accessToken, permission, preferenceTick, status]);

  // Keep notification deep links separate from device registration.
  useEffect(() => {
    if (status !== 'signed-in' || permission !== 'granted' || !firebasePushConfigured()) return;
    function onMessage(event: MessageEvent) {
      if (event.data?.type !== 'riders-open-delivery') return;
      const path = deliveryPathFromPushData({ deliveryId: pathId(event.data.path) });
      if (path) navigate(path);
    }
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, [navigate, permission, status]);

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

  if (status !== 'signed-in' || !accountId) return null;
  const reminder = appNotificationReminder({
    configured: firebasePushConfigured(),
    permission,
    dismissed: dismissedAccount === accountId,
    explicitlyDisabled: pushNotificationsDisabled(localStorage, accountId),
  });
  if (reminder === 'none') return null;

  return (
    <div className="notification-reminder-host">
      <div className="install-toast notification-reminder" role="status" aria-live="polite">
        <svg className="notification-reminder-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 9a6 6 0 1 1 12 0c0 7 3 7 3 9H3c0-2 3-2 3-9" />
          <path d="M10 21a2 2 0 0 0 4 0" />
        </svg>
        <p>
          <strong>{reminder === 'blocked' ? 'Notifications are blocked' : 'Enable notifications'}</strong>
          <span>{reminder === 'blocked'
            ? 'Allow notifications in your browser or device settings.'
            : 'Get updates on your parcel delivery.'}</span>
        </p>
        {reminder === 'enable' ? (
          <button type="button" className="install-toast-action" aria-label="Enable notifications" onClick={() => {
            setDismissedAccount(accountId);
            void requestCustomerPushPermission();
          }}>Enable</button>
        ) : null}
        <button type="button" className="install-toast-close" aria-label="Dismiss notification reminder" onClick={() => setDismissedAccount(accountId)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </div>
    </div>
  );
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
  if (
    pushNotificationsDisabled(localStorage, accountId)
    || pushNotificationsDisabled(localStorage, copy.accountId)
  ) return;
  if (!customerPushVisible(accountId, copy.accountId)) {
    if (copy.accountId) logCustomerPush('identity_mismatch');
    return;
  }
  const key = foregroundNoticeKey(payload);
  if (!shouldShowForegroundNotice(previousKey, key, true) || !key) return;
  rememberKey(key);
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration || stopped() || readCustomerPushPermission() !== 'granted' ||
        pushNotificationsDisabled(localStorage, accountId) ||
        pushNotificationsDisabled(localStorage, copy.accountId)) return;
    await registration.showNotification(
      copy.title ?? payload.notification?.title ?? 'Riders Delivery',
      customerBackgroundNotificationOptions(
        copy.body ?? payload.notification?.body ?? '',
        payload.data,
        window.location.hostname,
      ),
    );
  } catch {
    // Notification delivery must not interrupt the active screen.
  }
}

function pathId(path: unknown): string | null {
  if (typeof path !== 'string') return null;
  const match = path.match(/^\/deliveries\/([A-Za-z0-9-]{1,80})$/);
  return match?.[1] ?? null;
}
