import { firebasePushConfigured, firebaseVapidKey, firebaseWebConfig } from '../config/firebaseWeb';
import { writeMutedPushAccounts } from './pushAccount';
import {
  applyNotificationToggle,
  logCustomerPush,
  mutedPushAccountIds,
  notificationAccountIdFromAccessToken,
  notifyPushPreference,
  PUSH_PREFERENCE_KEY,
  pushDeviceSyncNeeded,
  pushNotificationsDisabled,
  pushRegistrationAction,
  setPushNotificationsDisabled,
  type NotificationToggleResult,
} from './pushPolicy';
import { readCustomerPushPermission, requestCustomerPushPermission } from './pushPermission';
import {
  PUSH_BINDING_KEY,
  pushDetachPending,
  readPushBinding,
  registerCustomerPushDevice,
  removeCustomerPushDevice,
  writePushBinding,
} from './pushApi';
import { writePushAccount } from './pushAccount';

let chain: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task, task);
  chain = run.then(() => undefined, () => undefined);
  return run;
}

export function requestCustomerPushSync(
  accessToken: () => Promise<string | null>,
  stopped: () => boolean,
): Promise<void> {
  return enqueue(() => syncCustomerPushDevice(accessToken, stopped));
}

export function setCustomerNotificationsEnabled(input: {
  target: 'on' | 'off';
  accountId: string;
  accessToken: () => Promise<string | null>;
}): Promise<NotificationToggleResult> {
  const permission = readCustomerPushPermission();
  const requested = input.target === 'on' && permission === 'default'
    ? requestCustomerPushPermission()
    : null;
  let current = true;
  return enqueue(() => applyNotificationToggle({
    target: input.target,
    permission,
    token: boundToken(input.accountId),
    stillCurrent: () => current,
    requestPermission: () => requested ?? Promise.resolve(readCustomerPushPermission()),
    unregister: async (token) => {
      const session = await input.accessToken();
      if (!session || notificationAccountIdFromAccessToken(session) !== input.accountId) {
        throw new Error('device_registration_failed');
      }
      await removeCustomerPushDevice(session, token);
    },
    register: async (token) => {
      const session = await input.accessToken();
      if (!session || notificationAccountIdFromAccessToken(session) !== input.accountId) {
        throw new Error('device_registration_failed');
      }
      await registerCustomerPushDevice(session, token);
    },
    obtainToken: () => messagingTokenFromWorker(),
    persistDisabled: (disabled) => persistPushPreference(input.accountId, disabled),
    clearBinding: () => clearBinding(input.accountId),
    rememberBinding: (token) => {
      writePushBinding(localStorage, { accountId: input.accountId, token });
      void writePushAccount(input.accountId).catch(() => undefined);
    },
  })).finally(() => {
    current = false;
  });
}

async function syncCustomerPushDevice(
  accessToken: () => Promise<string | null>,
  stopped: () => boolean,
): Promise<void> {
  if (stopped() || !firebasePushConfigured()) return;
  if (!('serviceWorker' in navigator)) {
    logCustomerPush('browser_unsupported');
    return;
  }
  const sessionToken = await accessToken();
  if (stopped() || !sessionToken) return;
  const accountId = notificationAccountIdFromAccessToken(sessionToken);
  if (!accountId) {
    logCustomerPush('identity_unavailable');
    return;
  }
  if (pushNotificationsDisabled(localStorage, accountId)) return;
  const registration = await serviceWorkerRegistration(stopped);
  if (stopped()) return;
  if (!registration) {
    logCustomerPush('service_worker_unavailable');
    return;
  }
  const token = await messagingToken(registration);
  if (stopped() || !token) return;
  if (pushNotificationsDisabled(localStorage, accountId)) return;
  const action = pushRegistrationAction({
    signedIn: true,
    permission: 'granted',
    configured: true,
    accountId,
    token,
    binding: readPushBinding(localStorage),
    pendingDetach: pushDetachPending(localStorage),
    notificationsEnabled: true,
  });
  if (!pushDeviceSyncNeeded(action)) return;
  try {
    await registerCustomerPushDevice(sessionToken, token);
  } catch {
    if (!stopped()) logCustomerPush('device_registration_failed');
    return;
  }
  if (stopped() || pushNotificationsDisabled(localStorage, accountId)) {
    try {
      await removeCustomerPushDevice(sessionToken, token);
    } catch {
      if (!stopped()) logCustomerPush('device_registration_failed');
    }
    return;
  }
  if (action === 'register') writePushBinding(localStorage, { accountId, token });
  await writePushAccount(accountId);
}

async function persistPushPreference(accountId: string, disabled: boolean): Promise<void> {
  const previous = localStorage.getItem(PUSH_PREFERENCE_KEY);
  setPushNotificationsDisabled(localStorage, accountId, disabled);
  try {
    await writeMutedPushAccounts(mutedPushAccountIds(localStorage));
  } catch (error) {
    if (previous === null) localStorage.removeItem(PUSH_PREFERENCE_KEY);
    else localStorage.setItem(PUSH_PREFERENCE_KEY, previous);
    notifyPushPreference();
    throw error;
  }
}

function boundToken(accountId: string): string | null {
  const binding = readPushBinding(localStorage);
  return binding?.accountId === accountId ? binding.token : null;
}

function clearBinding(accountId: string): void {
  const binding = readPushBinding(localStorage);
  if (binding?.accountId === accountId) localStorage.removeItem(PUSH_BINDING_KEY);
}

async function messagingTokenFromWorker(): Promise<string | null> {
  const registration = await serviceWorkerRegistration(() => false);
  if (!registration) return null;
  return messagingToken(registration);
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
