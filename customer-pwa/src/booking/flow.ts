export const BOOKING_STEPS = ['pickup', 'destination', 'parcel', 'review', 'confirm'] as const;
export type BookingStep = (typeof BOOKING_STEPS)[number];
export type BookingBusy = 'quote' | 'create' | 'locate' | null;

const STEP_LABELS: Record<BookingStep, string> = {
  pickup: 'Pickup',
  destination: 'Drop-off',
  parcel: 'Parcel details',
  review: 'Review',
  confirm: 'Confirm',
};

export function bookingStepTitle(step: BookingStep): string {
  return STEP_LABELS[step];
}

export function bookingStepIndex(step: BookingStep): number {
  return BOOKING_STEPS.indexOf(step);
}

export function previousBookingStep(step: BookingStep): BookingStep {
  const index = BOOKING_STEPS.indexOf(step);
  return BOOKING_STEPS[Math.max(0, index - 1)] ?? 'pickup';
}

export function nextBookingStep(step: BookingStep): BookingStep {
  const index = BOOKING_STEPS.indexOf(step);
  return BOOKING_STEPS[Math.min(BOOKING_STEPS.length - 1, index + 1)] ?? step;
}

export function bookingBackAction(step: BookingStep, busy: BookingBusy): 'blocked' | 'previous' | 'exit' {
  if (busy) return 'blocked';
  return step === 'pickup' ? 'exit' : 'previous';
}

export function bookingPopResult(
  step: BookingStep,
  busy: BookingBusy,
  suggestionDismiss = false,
): { step: BookingStep; restoreHistory: boolean } {
  if (suggestionDismiss) return { step, restoreHistory: false };
  const action = bookingBackAction(step, busy);
  if (action === 'exit') return { step, restoreHistory: false };
  if (action === 'blocked') return { step, restoreHistory: true };
  return { step: previousBookingStep(step), restoreHistory: true };
}

export function bookingStepAfterAddressResult(step: BookingStep): BookingStep {
  return step;
}

let addressSuggestionDismiss = false;

export function dismissAddressSuggestionHistory(): void {
  addressSuggestionDismiss = true;
}

export function consumeAddressSuggestionHistory(): boolean {
  const dismissed = addressSuggestionDismiss;
  addressSuggestionDismiss = false;
  return dismissed;
}

export function canStartBookingSubmit(creating: boolean, busy: BookingBusy): boolean {
  return !creating && busy === null;
}

export function bookingNavigationDelay(reduceMotion: boolean): number {
  return reduceMotion ? 0 : 380;
}

/** Replace the finished booking with its delivery without depending on an animation.
 * Normally unwind the temporary wizard history entry first. If the browser does
 * not deliver popstate, use the same destination once rather than strand the customer.
 */
export function finishBookingNavigation(input: {
  hasHold: boolean;
  back: () => void;
  onPop: (callback: () => void) => () => void;
  scheduleFallback: (callback: () => void) => () => void;
  replace: () => void;
}): () => void {
  if (!input.hasHold) {
    input.replace();
    return () => {};
  }
  let settled = false;
  let removePop = () => {};
  let cancelFallback = () => {};
  function dispose() {
    if (settled) return;
    settled = true;
    removePop();
    cancelFallback();
  }
  function finish() {
    if (settled) return;
    dispose();
    input.replace();
  }
  removePop = input.onPop(finish);
  cancelFallback = input.scheduleFallback(finish);
  try { input.back(); } catch { finish(); }
  return dispose;
}

export function bookingMode(enabled: boolean | null): 'v2' | 'unavailable' | 'unknown' {
  if (enabled === true) return 'v2';
  if (enabled === false) return 'unavailable';
  return 'unknown';
}

export type AttemptStore = {
  get(): string | null;
  set(value: string): void;
};

type SavedAttempt = { fingerprint: string; key: string };

export function bookingKeyFor(store: AttemptStore, fingerprint: string, createKey: () => string): string {
  const saved = readAttempt(store.get());
  if (saved?.fingerprint === fingerprint) return saved.key;
  const key = createKey().trim();
  if (!key || key.length > 200) throw new Error('The delivery could not be booked.');
  store.set(JSON.stringify({ fingerprint, key }));
  return key;
}

export function clearBookingAttempt(store: AttemptStore): void {
  store.set('');
}

export function memoryAttemptStore(): AttemptStore {
  let value: string | null = null;
  return {
    get: () => value,
    set: (next) => { value = next; },
  };
}

type AttemptStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export function persistentAttemptStore(storage: AttemptStorage, storageKey: string): AttemptStore {
  return {
    get() {
      try {
        return storage.getItem(storageKey);
      } catch {
        return null;
      }
    },
    set(value: string) {
      try {
        if (!value) storage.removeItem(storageKey);
        else storage.setItem(storageKey, value);
      } catch {
        // The booking can still be sent. A later retry may use a new key.
      }
    },
  };
}

export const bookingAttemptMemory = new Map<string, string>();
export const BOOKING_RESULT_HOLD_MS = 30_000;
export const BOOKING_LOCK_UNAVAILABLE = 'Your browser does not support secure booking. Please update your browser or use a supported browser.';
export const BOOKING_STORAGE_UNAVAILABLE = 'This booking could not be saved on this device. Check Deliveries before trying again.';
export const BOOKING_UNFINISHED = 'An earlier booking is still unfinished. Open Deliveries to check it. No new booking was sent.';
export const BOOKING_RECOVERY_IN_PROGRESS = 'An earlier booking is still being processed. Open Deliveries and check its status. No new booking was sent.';
export const BOOKING_RECOVERY_CLEARED = 'The earlier booking did not go through. Review the trip and confirm it again when you are ready. No booking was sent automatically.';
export const BOOKING_RECOVERY_KEPT = 'The earlier booking could not be checked. It is still saved on this device. Check your connection, then open Deliveries. No new booking was sent.';
export const BOOKING_ATTEMPT_ABANDONED = 'This booking attempt was abandoned';

export type BookingLock = {
  exclusive<T>(name: string, run: () => Promise<T>): Promise<T>;
};

export function browserBookingLock(): BookingLock | null {
  if (typeof navigator === 'undefined' || !navigator.locks?.request) return null;
  const locks = navigator.locks;
  return {
    exclusive(name, run) {
      return locks.request(name, () => run()) as Promise<Awaited<ReturnType<typeof run>>>;
    },
  };
}

export function bookingLockName(accountId: string): string {
  return `riders.customer.booking.${encodeURIComponent(accountId)}`;
}

export function bookingOutcomeUncertain(error: unknown): boolean {
  if (bookingAttemptRejected(error)) return false;
  if (typeof error === 'object' && error !== null && 'discarded' in error && (error as { discarded: unknown }).discarded === true) return true;
  const message = error instanceof Error ? error.message : '';
  if (/timed out|network request failed|connection|invalid response/i.test(message)) return true;
  const status = errorStatus(error);
  return status === 409 || status === 408 || status === 429 || (status !== null && status >= 500);
}

export function bookingAttemptRejected(error: unknown): boolean {
  if (errorStatus(error) !== 409) return false;
  const message = error instanceof Error ? error.message : '';
  return message.startsWith('ROUTE_COOLDOWN_UNTIL ')
    || message === 'Express pricing is not available'
    || message === 'Flexible pricing is not available'
    || message === 'The published tariff cannot be quoted'
    || message === BOOKING_ATTEMPT_ABANDONED;
}

function errorStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('status' in error)) return null;
  const status = (error as { status: unknown }).status;
  return typeof status === 'number' ? status : null;
}

type HeldAttempt = {
  fingerprint: string;
  key: string;
  deliveryId?: string;
  completedAt?: number;
  uncertain?: boolean;
  dispatched?: boolean;
};

export type BookingRun =
  | { action: 'created' | 'resume'; deliveryId: string }
  | { action: 'blocked'; message: string }
  | { action: 'cancelled' }
  | { action: 'failed'; error: unknown };

export async function runCustomerBooking(input: {
  accountId: string;
  fingerprint: string;
  now: number;
  createKey: () => string;
  storage: AttemptStorage | null;
  lock: BookingLock | null;
  memory: Map<string, string>;
  storageKey: string;
  activeAccount?: () => string | null;
  send: (key: string) => Promise<string>;
}): Promise<BookingRun> {
  if (!input.lock) return { action: 'blocked', message: BOOKING_LOCK_UNAVAILABLE };
  return input.lock.exclusive(bookingLockName(input.accountId), async () => {
    if (!bookingStillBelongsToAccount(input)) return { action: 'cancelled' };
    const claim = claimAttempt(input);
    if (claim.action !== 'send') return claim;
    if (!bookingStillBelongsToAccount(input)) return { action: 'cancelled' };
    rememberAttempt(input, { fingerprint: input.fingerprint, key: claim.key, dispatched: true });
    try {
      const deliveryId = await input.send(claim.key);
      rememberAttempt(input, { fingerprint: input.fingerprint, key: claim.key, deliveryId, completedAt: input.now });
      if (!bookingStillBelongsToAccount(input)) return { action: 'cancelled' };
      return { action: 'created', deliveryId };
    } catch (error) {
      if (bookingAttemptRejected(error)) {
        forgetAttempt(input);
      } else if (bookingOutcomeUncertain(error)) {
        rememberAttempt(input, { fingerprint: input.fingerprint, key: claim.key, uncertain: true });
      }
      return { action: 'failed', error };
    }
  });
}

export type BookingAttemptState = 'absent' | 'in_progress' | 'completed' | 'failed' | 'abandoned';

export type BookingAttemptStatus = {
  state: BookingAttemptState;
  deliveryId: string | null;
};

export type BookingRecovery =
  | { action: 'none' }
  | { action: 'open'; deliveryId: string }
  | { action: 'in_progress'; message: string }
  | { action: 'cleared'; message: string }
  | { action: 'kept'; message: string };

export async function recoverStoredBooking(input: {
  accountId: string;
  storage: AttemptStorage | null;
  lock: BookingLock | null;
  memory: Map<string, string>;
  storageKey: string;
  activeAccount?: () => string | null;
  lookup: (key: string) => Promise<BookingAttemptStatus>;
  abandon: (key: string) => Promise<BookingAttemptStatus>;
}): Promise<BookingRecovery> {
  if (!input.lock) return { action: 'kept', message: BOOKING_LOCK_UNAVAILABLE };
  return input.lock.exclusive(bookingLockName(input.accountId), async () => {
    const current = readHeldAttempt(input);
    if (!current || current.deliveryId) return { action: 'none' };
    const key = current.key;
    if (!bookingStillBelongsToAccount(input)) return { action: 'kept', message: BOOKING_RECOVERY_KEPT };
    let status: BookingAttemptStatus;
    try {
      status = await input.lookup(key);
    } catch {
      return { action: 'kept', message: BOOKING_RECOVERY_KEPT };
    }
    if (!sameStoredAttempt(input, key)) return { action: 'kept', message: BOOKING_RECOVERY_KEPT };
    if (status.state === 'absent') {
      try {
        status = await input.abandon(key);
      } catch {
        return { action: 'kept', message: BOOKING_RECOVERY_KEPT };
      }
      if (!sameStoredAttempt(input, key)) return { action: 'kept', message: BOOKING_RECOVERY_KEPT };
    }
    return applyRecoveryStatus(input, key, status);
  });
}

function sameStoredAttempt(input: {
  accountId: string;
  storage: AttemptStorage | null;
  memory: Map<string, string>;
  storageKey: string;
  activeAccount?: () => string | null;
}, key: string): boolean {
  if (!bookingStillBelongsToAccount(input)) return false;
  const current = readHeldAttempt(input);
  return !!current && current.key === key && !current.deliveryId;
}

function applyRecoveryStatus(input: {
  accountId: string;
  storage: AttemptStorage | null;
  memory: Map<string, string>;
  storageKey: string;
}, key: string, status: BookingAttemptStatus): BookingRecovery {
  if (status.state === 'completed' && status.deliveryId) {
    const current = readHeldAttempt(input);
    if (current) {
      rememberAttempt(input, { ...current, deliveryId: status.deliveryId, completedAt: Date.now(), uncertain: false });
    }
    return { action: 'open', deliveryId: status.deliveryId };
  }
  if (status.state === 'failed' || status.state === 'abandoned') {
    if (sameStoredAttempt(input, key)) forgetAttempt(input);
    return { action: 'cleared', message: BOOKING_RECOVERY_CLEARED };
  }
  if (status.state === 'in_progress') {
    return { action: 'in_progress', message: BOOKING_RECOVERY_IN_PROGRESS };
  }
  return { action: 'kept', message: BOOKING_RECOVERY_KEPT };
}

function bookingStillBelongsToAccount(input: { accountId: string; activeAccount?: () => string | null }): boolean {
  return !input.activeAccount || input.activeAccount() === input.accountId;
}

function claimAttempt(input: {
  accountId: string;
  fingerprint: string;
  now: number;
  createKey: () => string;
  storage: AttemptStorage | null;
  memory: Map<string, string>;
  storageKey: string;
}): BookingRun | { action: 'send'; key: string } {
  const current = readHeldAttempt(input);
  if (current?.fingerprint === input.fingerprint) {
    if (current.deliveryId && current.completedAt !== undefined && input.now - current.completedAt < BOOKING_RESULT_HOLD_MS) {
      return { action: 'resume', deliveryId: current.deliveryId };
    }
    if (current.uncertain || current.dispatched || !current.deliveryId) return { action: 'send', key: current.key };
  } else if (current && !current.deliveryId) {
    return { action: 'blocked', message: BOOKING_UNFINISHED };
  }
  const key = input.createKey().trim();
  if (!key || key.length > 200) throw new Error('The delivery could not be booked.');
  const saved = rememberAttempt(input, { fingerprint: input.fingerprint, key }, true);
  if (!saved) return { action: 'blocked', message: BOOKING_STORAGE_UNAVAILABLE };
  return { action: 'send', key };
}

function readHeldAttempt(input: {
  accountId: string;
  storage: AttemptStorage | null;
  memory: Map<string, string>;
  storageKey: string;
}): HeldAttempt | null {
  if (input.storage) {
    try {
      const stored = parseHeldAttempt(input.storage.getItem(input.storageKey));
      if (!stored) {
        input.memory.delete(input.accountId);
        return null;
      }
      input.memory.set(input.accountId, JSON.stringify(stored));
      return stored;
    } catch {
      return parseHeldAttempt(input.memory.get(input.accountId) ?? null);
    }
  }
  return parseHeldAttempt(input.memory.get(input.accountId) ?? null);
}

function rememberAttempt(
  input: { accountId: string; storage: AttemptStorage | null; memory: Map<string, string>; storageKey: string },
  attempt: HeldAttempt,
  requireStorage = false,
): boolean {
  const raw = JSON.stringify(attempt);
  input.memory.set(input.accountId, raw);
  if (!input.storage) {
    if (requireStorage) input.memory.delete(input.accountId);
    return !requireStorage;
  }
  try {
    input.storage.setItem(input.storageKey, raw);
    return true;
  } catch {
    if (requireStorage) input.memory.delete(input.accountId);
    return !requireStorage;
  }
}

function forgetAttempt(input: { accountId: string; storage: AttemptStorage | null; memory: Map<string, string>; storageKey: string }): void {
  input.memory.delete(input.accountId);
  try {
    input.storage?.removeItem(input.storageKey);
  } catch {
    // The rejected key is already gone from this tab. Another tab must not reuse it.
  }
}

function parseHeldAttempt(raw: string | null): HeldAttempt | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || typeof parsed.fingerprint !== 'string' || !parsed.fingerprint) return null;
    if (typeof parsed.key !== 'string' || !parsed.key.trim() || parsed.key.trim().length > 200) return null;
    const deliveryId = typeof parsed.deliveryId === 'string' && parsed.deliveryId.trim() ? parsed.deliveryId : undefined;
    const completedAt = typeof parsed.completedAt === 'number' && Number.isFinite(parsed.completedAt) ? parsed.completedAt : undefined;
    return {
      fingerprint: parsed.fingerprint,
      key: parsed.key,
      deliveryId,
      completedAt,
      uncertain: parsed.uncertain === true,
      dispatched: parsed.dispatched === true,
    };
  } catch {
    return null;
  }
}

function readAttempt(raw: string | null): SavedAttempt | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || typeof parsed.fingerprint !== 'string' || !parsed.fingerprint) return null;
    if (typeof parsed.key !== 'string' || !parsed.key.trim() || parsed.key.trim().length > 200) return null;
    return { fingerprint: parsed.fingerprint, key: parsed.key };
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
