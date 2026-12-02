import { apiRequest, DiscardedRequestError } from '../api/client.ts';
import type { ReadReason } from '../api/screenRecovery.ts';
import { readCustomerAccount, type CustomerAccount } from '../auth/contracts.ts';
import { readSavedAddresses, type SavedAddress } from '../booking/savedAddress.ts';
import { clearTrackedGeometry } from '../deliveries/routeGeometry.ts';
import { customerAccountId } from '../privacy/privateCache.ts';

export const SESSION_DATA_FRESH_MS = 30_000;

type SessionFetch<T> = (accessToken: string, signal: AbortSignal) => Promise<T>;

type Flight<T> = {
  accountId: string;
  generation: number;
  controller: AbortController;
  listeners: Set<AbortSignal>;
  settled: boolean;
  promise: Promise<T>;
};

type Slot<T> = {
  accountId: string | null;
  value: T | null;
  at: number | null;
  generation: number;
  flight: Flight<T> | null;
};

function emptySlot<T>(): Slot<T> {
  return { accountId: null, value: null, at: null, generation: 0, flight: null };
}

const accounts = emptySlot<CustomerAccount>();
const addresses = emptySlot<SavedAddress[]>();

const fetchAccount: SessionFetch<CustomerAccount> = (accessToken, signal) => (
  apiRequest<unknown>('/customers/me', { accessToken, signal }).then(readCustomerAccount)
);

const fetchAddresses: SessionFetch<SavedAddress[]> = (accessToken, signal) => (
  apiRequest<unknown>('/customers/me/addresses', { accessToken, signal }).then(readSavedAddresses)
);

function copyAccount(account: CustomerAccount): CustomerAccount {
  return { ...account };
}

function copyAddresses(rows: readonly SavedAddress[]): SavedAddress[] {
  return rows.map((row) => ({ ...row }));
}

function freshValue<T>(slot: Slot<T>, accountId: string, now: number): T | null {
  if (slot.accountId !== accountId || slot.value === null || slot.at === null) return null;
  if (now - slot.at >= SESSION_DATA_FRESH_MS) return null;
  return slot.value;
}

function servesCache(reason: ReadReason): boolean {
  return reason === 'mount' || reason === 'visibility';
}

function dropSlot<T>(slot: Slot<T>): void {
  slot.generation += 1;
  slot.accountId = null;
  slot.value = null;
  slot.at = null;
  const flight = slot.flight;
  slot.flight = null;
  flight?.controller.abort();
}

function bind<T>(flight: Flight<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return flight.promise;
  if (signal.aborted) return Promise.reject(new DiscardedRequestError());
  let detached = false;
  const detach = () => {
    if (detached) return;
    detached = true;
    signal.removeEventListener('abort', onAbort);
    flight.listeners.delete(signal);
  };
  const onAbort = () => {
    detach();
    if (flight.listeners.size === 0 && !flight.settled) flight.controller.abort();
  };
  flight.listeners.add(signal);
  signal.addEventListener('abort', onAbort);
  return flight.promise.then(
    (value) => {
      detach();
      if (signal.aborted) throw new DiscardedRequestError();
      return value;
    },
    (error: unknown) => {
      detach();
      if (signal.aborted) throw new DiscardedRequestError();
      throw error;
    },
  );
}

function loadSlot<T>(
  slot: Slot<T>,
  accessToken: string,
  signal: AbortSignal | undefined,
  reason: ReadReason,
  now: number,
  fetcher: SessionFetch<T>,
  copy: (value: T) => T,
): Promise<T> {
  const accountId = customerAccountId(accessToken);
  if (!accountId) {
    const controller = new AbortController();
    if (signal) {
      if (signal.aborted) return Promise.reject(new DiscardedRequestError());
      signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return fetcher(accessToken, controller.signal).then(copy);
  }
  if (slot.accountId !== accountId) dropSlot(slot);
  const cached = freshValue(slot, accountId, now);
  if (servesCache(reason) && cached !== null) return Promise.resolve(copy(cached));
  if (
    slot.flight
    && slot.flight.accountId === accountId
    && slot.flight.generation === slot.generation
    && !slot.flight.settled
  ) {
    return bind(slot.flight, signal);
  }
  const generation = slot.generation;
  const controller = new AbortController();
  const flight = {
    accountId,
    generation,
    controller,
    listeners: new Set<AbortSignal>(),
    settled: false,
  } as Flight<T>;
  flight.promise = fetcher(accessToken, controller.signal).then(
    (value) => {
      flight.settled = true;
      const stored = copy(value);
      if (slot.flight === flight && slot.generation === generation && slot.accountId === accountId) {
        slot.value = stored;
        slot.at = now;
        slot.flight = null;
      }
      return copy(stored);
    },
    (error: unknown) => {
      flight.settled = true;
      if (slot.flight === flight) slot.flight = null;
      throw error;
    },
  );
  slot.accountId = accountId;
  slot.flight = flight;
  return bind(flight, signal);
}

export function clearSessionDataCache(): void {
  dropSlot(accounts);
  dropSlot(addresses);
  clearTrackedGeometry();
}

export function readFreshSessionAccount(accessToken: string, now = Date.now()): CustomerAccount | null {
  const accountId = customerAccountId(accessToken);
  if (!accountId) return null;
  const value = freshValue(accounts, accountId, now);
  return value ? copyAccount(value) : null;
}

export function readFreshSessionAddresses(accessToken: string, now = Date.now()): SavedAddress[] | null {
  const accountId = customerAccountId(accessToken);
  if (!accountId) return null;
  const value = freshValue(addresses, accountId, now);
  return value ? copyAddresses(value) : null;
}

export function loadSessionAccount(
  accessToken: string,
  signal: AbortSignal | undefined,
  reason: ReadReason,
  now = Date.now(),
  fetcher: SessionFetch<CustomerAccount> = fetchAccount,
): Promise<CustomerAccount> {
  return loadSlot(accounts, accessToken, signal, reason, now, fetcher, copyAccount);
}

export function loadSessionAddresses(
  accessToken: string,
  signal: AbortSignal | undefined,
  reason: ReadReason,
  now = Date.now(),
  fetcher: SessionFetch<SavedAddress[]> = fetchAddresses,
): Promise<SavedAddress[]> {
  return loadSlot(addresses, accessToken, signal, reason, now, fetcher, copyAddresses);
}

export function invalidateSessionAccount(accessToken: string): void {
  const accountId = customerAccountId(accessToken);
  if (!accountId || accounts.accountId !== accountId) return;
  dropSlot(accounts);
}

export function invalidateSessionAddresses(accessToken: string): void {
  const accountId = customerAccountId(accessToken);
  if (!accountId || addresses.accountId !== accountId) return;
  dropSlot(addresses);
}

export function rememberSessionAddresses(accessToken: string, rows: readonly SavedAddress[], now = Date.now()): void {
  const accountId = customerAccountId(accessToken);
  if (!accountId) return;
  if (addresses.accountId !== accountId) dropSlot(addresses);
  else if (addresses.flight) {
    addresses.generation += 1;
    addresses.flight.controller.abort();
    addresses.flight = null;
  }
  addresses.accountId = accountId;
  addresses.value = copyAddresses(rows);
  addresses.at = now;
}

export function noteSessionProfilePhoto(accessToken: string, hasProfilePhoto: boolean, now = Date.now()): void {
  const accountId = customerAccountId(accessToken);
  if (!accountId || accounts.accountId !== accountId || accounts.value === null) return;
  if (accounts.flight) {
    accounts.generation += 1;
    accounts.flight.controller.abort();
    accounts.flight = null;
  }
  accounts.value = { ...accounts.value, hasProfilePhoto };
  accounts.at = now;
}
