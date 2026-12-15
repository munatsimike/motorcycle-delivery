export type UpdateSession = {
  updateAvailable: boolean;
  online: boolean;
  activating: boolean;
  failed: boolean;
  reloaded: boolean;
  listener: boolean;
};

export const updateRecoveryKeeps = {
  session: true,
  bookingAttempt: true,
  idempotencyKey: true,
  privateCacheIsolation: true,
  delivery: true,
  repeatBooking: false,
  repeatCancellation: false,
  repeatAcceptance: false,
  automaticUpdate: false,
} as const;

export function initialUpdateSession(input: { updateAvailable: boolean; online: boolean }): UpdateSession {
  return {
    updateAvailable: input.updateAvailable,
    online: input.online,
    activating: false,
    failed: false,
    reloaded: false,
    listener: false,
  };
}

/** The first chunk failure retries by itself. Recovery waits for the customer. */
export function chunkRecoveryOffer(updateAvailable: boolean): 'update' | 'reload' {
  return updateAvailable ? 'update' : 'reload';
}

export function pressRecovery(session: UpdateSession, mutationActive = false): { session: UpdateSession; effect: 'none' | 'activate' | 'reload' } {
  if (mutationActive || session.activating || session.failed || session.reloaded) return { session, effect: 'none' };
  if (session.updateAvailable) {
    return { session: { ...session, activating: true, listener: true }, effect: 'activate' };
  }
  return { session: { ...session, reloaded: true }, effect: 'reload' };
}

export function controlArrived(session: UpdateSession): { session: UpdateSession; effect: 'reload' | 'none' } {
  if (!session.activating || session.reloaded) return { session, effect: 'none' };
  return { session: { ...session, activating: false, reloaded: true }, effect: 'reload' };
}

export function activationFailed(session: UpdateSession): UpdateSession {
  if (!session.activating || session.reloaded) return session;
  return { ...session, activating: false, failed: true, listener: false };
}

/** The first worker claim already has the page that was just fetched. Reload only when a previous worker is replaced. */
export function serviceWorkerActivationReload(input: { hadController: boolean; alreadyReloaded: boolean }): boolean {
  return input.hadController && !input.alreadyReloaded;
}

/** A tab that already saw the waiting worker reloads once when it takes control. */
export function otherTabControl(input: { observedUpdate: boolean; reloaded: boolean }): 'reload' | 'none' {
  if (!input.observedUpdate || input.reloaded) return 'none';
  return 'reload';
}

export function bannerRefresh(input: { busy: boolean; updateAvailable: boolean; mutationActive?: boolean }): { busy: boolean; effect: 'activate' | 'none' } {
  if (input.mutationActive || input.busy || !input.updateAvailable) return { busy: input.busy, effect: 'none' };
  return { busy: true, effect: 'activate' };
}

/**
 * A create request is reached only after the idempotency key is stored.
 * There is no sent booking whose key was never saved. A later reload retries
 * that same key, or keeps the held result, and does not repeat a settled booking.
 */
export function bookingReloadOutcome(input: { keyStoredBeforeSend: boolean; responseReceived: boolean }): 'replay-same-key' | 'held-result' | 'not-sent' {
  if (!input.keyStoredBeforeSend) return 'not-sent';
  if (input.responseReceived) return 'held-result';
  return 'replay-same-key';
}

// Another tab can activate the waiting worker after our initial Refresh check.
export function controlledUpdateAction(reloaded: boolean, mutationActive: boolean): 'none' | 'prompt' | 'reload' {
  if (reloaded) return 'none';
  return mutationActive ? 'prompt' : 'reload';
}
