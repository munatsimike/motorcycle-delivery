import { registerSW } from 'virtual:pwa-register';
import { listenForInstallPrompt } from './pwa/installPrompt';
import { criticalMutationActive } from './app/criticalMutation';
import { controlledUpdateAction, serviceWorkerActivationReload } from './pwa/updateRecovery';

type UpdateListener = (reload: () => void) => void;

const listeners = new Set<UpdateListener>();
let pendingReload: (() => void) | null = null;
let reloadedForUpdate = false;
const hadController = typeof navigator !== 'undefined' && Boolean(navigator.serviceWorker?.controller);

if (typeof window !== 'undefined') listenForInstallPrompt(window);

const UPDATE_CHECK_COOLDOWN_MS = 5 * 60 * 1000;

function attachUpdateChecks(registration: ServiceWorkerRegistration): void {
  // Registration itself checks at startup. Subsequent checks are event-driven.
  let lastCheck = Date.now();
  let checking = false;
  const check = () => {
    if (document.visibilityState !== 'visible' || !navigator.onLine ||
        pendingReload || registration.waiting || registration.installing ||
        checking || Date.now() - lastCheck < UPDATE_CHECK_COOLDOWN_MS) return;
    checking = true;
    lastCheck = Date.now();
    void registration.update().catch(() => {
      // A failed update check must not interrupt normal app use.
    }).finally(() => { checking = false; });
  };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('online', check);
}

export const updateSW = registerSW({
  immediate: true,
  onRegisteredSW(_url, registration) {
    if (registration) attachUpdateChecks(registration);
  },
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
  const action = controlledUpdateAction(reloadedForUpdate, criticalMutationActive());
  if (action === 'none') return;
  if (action === 'prompt') {
    // The worker is already active. Offer a manual reload once booking is safe.
    pendingReload = reloadAfterControlledUpdate;
    listeners.forEach((listener) => listener(reloadAfterControlledUpdate));
    return;
  }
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
