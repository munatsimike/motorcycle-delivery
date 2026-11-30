import { registerSW } from 'virtual:pwa-register';

type UpdateListener = (reload: () => void) => void;

const listeners = new Set<UpdateListener>();
let pendingReload: (() => void) | null = null;
let reloadedForUpdate = false;

export const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    pendingReload = () => {
      void updateSW(true);
    };
    listeners.forEach((listener) => listener(pendingReload!));
  },
  onNeedReload() {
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
