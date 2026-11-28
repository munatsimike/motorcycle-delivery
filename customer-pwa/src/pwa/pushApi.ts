import { apiRequest } from '../api/client.ts';
import { clearPushAccount } from './pushAccount.ts';
import { accountIdFromAccessToken, type PushBinding } from './pushPolicy.ts';

export const PUSH_BINDING_KEY = 'riders.customer.push.binding';
export const PUSH_DETACH_KEY = 'riders.customer.push.pendingDetach';
export const PUSH_PROMPT_KEY = 'riders.customer.push.prompt';

export async function registerCustomerPushDevice(accessToken: string, fcmToken: string): Promise<void> {
  await apiRequest('/customers/me/push-devices', {
    method: 'PUT',
    accessToken,
    body: { fcmToken },
  });
}

export async function removeCustomerPushDevice(
  accessToken: string,
  fcmToken: string,
  options?: { timeoutMs?: number; sessionControl?: boolean; signal?: AbortSignal },
): Promise<void> {
  await apiRequest('/customers/me/push-devices', {
    method: 'DELETE',
    accessToken,
    body: { fcmToken },
    timeoutMs: options?.timeoutMs,
    sessionControl: options?.sessionControl,
    signal: options?.signal,
  });
}

export function readPushBinding(storage: Pick<Storage, 'getItem'>): PushBinding | null {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(PUSH_BINDING_KEY) ?? '');
    if (typeof parsed !== 'object' || parsed === null) return null;
    const accountId = 'accountId' in parsed && typeof parsed.accountId === 'string' ? parsed.accountId : '';
    const token = 'token' in parsed && typeof parsed.token === 'string' ? parsed.token : '';
    if (!accountId || !token) return null;
    return { accountId, token };
  } catch {
    return null;
  }
}

let pushBindingGeneration = 0;

export function writePushBinding(storage: Storage, binding: PushBinding): void {
  pushBindingGeneration += 1;
  storage.setItem(PUSH_BINDING_KEY, JSON.stringify({ ...binding, generation: pushBindingGeneration }));
  storage.removeItem(PUSH_DETACH_KEY);
}

export async function suspendLocalPush(stillCurrent: () => boolean = () => true): Promise<void> {
  if (!stillCurrent() || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration || !stillCurrent()) return;
  try {
    const shown = await registration.getNotifications();
    if (!stillCurrent()) return;
    shown.forEach((notification) => notification.close());
    const subscription = await registration.pushManager.getSubscription();
    if (!stillCurrent()) return;
    await subscription?.unsubscribe();
  } catch {
    // The server row is still removed or marked for the next account when this browser cannot unsubscribe.
  }
}

export function pushDetachPending(storage: Storage): boolean {
  return storage.getItem(PUSH_DETACH_KEY) !== null;
}

export async function detachCustomerPush(
  accessToken: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage,
  options?: { timeoutMs?: number; sessionControl?: boolean; signal?: AbortSignal; stillCurrent?: () => boolean },
): Promise<void> {
  const stillCurrent = options?.stillCurrent ?? (() => true);
  if (!stillCurrent() || options?.signal?.aborted) return;
  await suspendLocalPush(stillCurrent);
  if (!stillCurrent() || options?.signal?.aborted) return;
  const binding = readPushBinding(storage);
  const pending = storage.getItem(PUSH_DETACH_KEY);
  const token = binding?.token ?? pending;
  if (!token) return;
  const accountId = accountIdFromAccessToken(accessToken);
  if (binding && accountId && binding.accountId !== accountId) {
    if (!stillCurrent() || options?.signal?.aborted) return;
    storage.setItem(PUSH_DETACH_KEY, token);
    storage.removeItem(PUSH_BINDING_KEY);
    return;
  }
  const bindingSnapshot = storage.getItem(PUSH_BINDING_KEY);
  const pendingSnapshot = storage.getItem(PUSH_DETACH_KEY);
  const registrationRemains = () => stillCurrent()
    && !options?.signal?.aborted
    && storage.getItem(PUSH_BINDING_KEY) === bindingSnapshot
    && storage.getItem(PUSH_DETACH_KEY) === pendingSnapshot;
  try {
    await removeCustomerPushDevice(accessToken, token, options);
    if (!registrationRemains()) return;
    await clearPushAccount().catch(() => undefined);
    if (!registrationRemains()) return;
    storage.removeItem(PUSH_BINDING_KEY);
    storage.removeItem(PUSH_DETACH_KEY);
  } catch {
    if (!registrationRemains()) return;
    await clearPushAccount().catch(() => undefined);
    if (!registrationRemains()) return;
    storage.setItem(PUSH_DETACH_KEY, token);
    storage.removeItem(PUSH_BINDING_KEY);
  }
}
