import { registerSW } from 'virtual:pwa-register';
import { listenForInstallPrompt } from './pwa/installPrompt';
import { serviceWorkerActivationReload } from './pwa/updateRecovery';

type UpdateListener = (reload: () => void) => void;

const listeners = new Set<UpdateListener>();
let pendingReload: (() => void) | null = null;
let reloadedForUpdate = false;
const hadController = typeof navigator !== 'undefined' && Boolean(navigator.serviceWorker?.controller);

if (typeof window !== 'undefined') listenForInstallPrompt(window);

export const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    pendingReload = () => {
      void updateSW(true);
    };
    listeners.forEach((listener) => listener(pendingReload!));
  },
  onNeedReload() {
    if (!serviceWorkerActivationReload({ hadController, alreadyReloaded: reloadedForUpdate })) return;
    reloadAfterControlledUpdate();
  },
});

export function appUpdateIsWaiting(): boolean {
  return pendingReload !== null;
}

export function requestSkipWaiting(): void {
  pendingReload?.();
}

/** Reloads once, after the replacement worker has taken control. */
export function reloadAfterControlledUpdate(): void {
  if (reloadedForUpdate) return;
  reloadedForUpdate = true;
  window.location.reload();
}

export function subscribeToAppUpdate(listener: UpdateListener): () => void {
  listeners.add(listener);
  if (pendingReload) {
    listener(pendingReload);
  }
  return () => {
    listeners.delete(listener);
  };
}
