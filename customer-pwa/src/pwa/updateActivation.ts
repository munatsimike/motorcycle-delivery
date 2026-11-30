import { appUpdateIsWaiting, reloadAfterControlledUpdate, requestSkipWaiting } from '../pwa';

const ACTIVATION_TIMEOUT_MS = 8_000;

let activation: Promise<'reloading' | 'failed'> | null = null;

export async function chunkUpdateAvailable(): Promise<boolean> {
  if (appUpdateIsWaiting()) return true;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration?.waiting != null;
  } catch {
    return false;
  }
}

/** One activation at a time. The page reloads only after the new worker takes control. */
export function activateWaitingUpdate(): Promise<'reloading' | 'failed'> {
  if (activation) return activation;
  activation = runActivation();
  return activation;
}

async function runActivation(): Promise<'reloading' | 'failed'> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return 'failed';
  let waiting: ServiceWorker | null = null;
  try {
    waiting = (await navigator.serviceWorker.getRegistration())?.waiting ?? null;
  } catch {
    return 'failed';
  }
  const pluginOwnsReload = appUpdateIsWaiting();
  if (!pluginOwnsReload && !waiting) return 'failed';
  const controlled = waitForControl(pluginOwnsReload);
  try {
    if (pluginOwnsReload) requestSkipWaiting();
    else waiting?.postMessage({ type: 'SKIP_WAITING' });
  } catch {
    controlled.cancel();
    return 'failed';
  }
  return controlled.done;
}

function waitForControl(pluginOwnsReload: boolean): { done: Promise<'reloading' | 'failed'>; cancel: () => void } {
  let settled = false;
  let timer = 0;
  let onChange = () => {};
  const done = new Promise<'reloading' | 'failed'>((resolve) => {
    const finish = (result: 'reloading' | 'failed') => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      navigator.serviceWorker.removeEventListener('controllerchange', onChange);
      resolve(result);
    };
    onChange = () => {
      if (!pluginOwnsReload) reloadAfterControlledUpdate();
      finish('reloading');
    };
    if (!pluginOwnsReload) navigator.serviceWorker.addEventListener('controllerchange', onChange);
    timer = window.setTimeout(() => finish('failed'), ACTIVATION_TIMEOUT_MS);
  });
  return {
    done,
    cancel: () => {
      settled = true;
      window.clearTimeout(timer);
      navigator.serviceWorker.removeEventListener('controllerchange', onChange);
    },
  };
}
