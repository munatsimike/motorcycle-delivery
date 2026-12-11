import { notificationPermission, type PushPermission } from './pushPolicy';

const listeners = new Set<(permission: PushPermission) => void>();

export function readCustomerPushPermission(): PushPermission {
  return notificationPermission({
    notification: typeof Notification !== 'undefined',
    serviceWorker: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    permission: typeof Notification === 'undefined' ? null : Notification.permission,
  });
}

export function subscribeCustomerPushPermission(listener: (permission: PushPermission) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Must be called from a click. Chrome will not show the dialog from a page load. */
export async function requestCustomerPushPermission(): Promise<PushPermission> {
  if (typeof Notification === 'undefined' || !('serviceWorker' in navigator)) {
    publish('unsupported');
    return 'unsupported';
  }
  try {
    const result = await Notification.requestPermission();
    const permission = result === 'granted' || result === 'denied' ? result : 'default';
    publish(permission);
    return permission;
  } catch {
    publish('denied');
    return 'denied';
  }
}

function publish(permission: PushPermission): void {
  for (const listener of listeners) listener(permission);
}
