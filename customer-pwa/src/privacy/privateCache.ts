import { readDeliveryEstimate, type DeliveryEstimate } from '../deliveries/estimate.ts';
import { accountIdFromAccessToken } from '../pwa/pushPolicy.ts';
import {
  deliveryContentKind,
  isKnownDeliveryStatus,
  type CustomerDelivery,
  type DeliveryStatus,
  type ServiceClass,
} from '../deliveries/rules.ts';

export const LEGACY_DELIVERY_CACHE_KEY = 'riders.customer.deliveries.active';
export const LEGACY_BOOKING_ATTEMPT_KEY = 'customer_delivery_create_v1';
const DELIVERY_CACHE_PREFIX = `${LEGACY_DELIVERY_CACHE_KEY}.`;
const BOOKING_ATTEMPT_PREFIX = `${LEGACY_BOOKING_ATTEMPT_KEY}.`;
const ACCEPTANCE_KEY = 'customer_bid_acceptance_v1';
const SEARCH_START_PREFIX = 'riders:search-start:';
const RETURN_PATH_KEY = 'riders.customer.return';
const PENDING_VERIFICATION_KEY = 'riders.customer.pending';
const REGISTRATION_PROOF_KEY = 'riders.customer.registration';
const PUSH_BINDING_KEY = 'riders.customer.push.binding';

const ACCOUNT_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const PRICE = /^\d{1,10}\.\d{2}$/;
const FINGERPRINT = /^[0-9a-f]{64}$/;

export type PrivateStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
};

type OfflineCard = {
  id: string;
  status: DeliveryStatus;
  pickupAddress: string;
  dropoffAddress: string;
  serviceClass: ServiceClass | null;
  parcelDescription: 'parcel' | 'document' | 'food';
  openBidCount: number;
  offerResponseExpired: boolean;
  createdAt: string;
  distanceMeters: number | null;
  offeredPrice: string | null;
  estimate?: DeliveryEstimate;
  estimateCurrency?: 'USD' | 'ZWG' | null;
};

export function customerAccountId(accessToken: string | null | undefined): string | null {
  const accountId = accountIdFromAccessToken(accessToken ?? '');
  return accountId && ACCOUNT_ID.test(accountId) ? accountId : null;
}

export function deliveryResultCurrent(
  startedRequest: number,
  currentRequest: number,
  startedAccountId: string | null,
  currentAccountId: string | null,
): boolean {
  return startedRequest === currentRequest
    && startedAccountId !== null
    && startedAccountId === currentAccountId;
}

export function activeDeliveryCacheKey(accountId: string): string {
  return `${DELIVERY_CACHE_PREFIX}${encodeURIComponent(accountId)}`;
}

export function bookingAttemptStorageKey(accountId: string): string {
  return `${BOOKING_ATTEMPT_PREFIX}${encodeURIComponent(accountId)}`;
}

export async function bookingFingerprint(accountId: string, body: string): Promise<string> {
  if (!ACCOUNT_ID.test(accountId)) {
    throw new Error('The delivery could not be booked.');
  }
  const encoded = new TextEncoder().encode(`${accountId}\n${body}`);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function isBookingFingerprint(value: string): boolean {
  return FINGERPRINT.test(value);
}

export function readActiveDeliveryCache(
  storage: PrivateStore,
  accountId: string | null,
): { savedAt: string; deliveries: CustomerDelivery[] } | null {
  forgetLegacyPrivateEntries(storage);
  if (!accountId) return null;
  try {
    const raw = storage.getItem(activeDeliveryCacheKey(accountId));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || typeof value.savedAt !== 'string' || !Array.isArray(value.deliveries)) return null;
    const deliveries = value.deliveries.flatMap((item) => {
      const card = readOfflineCard(item);
      return card ? [cardToDelivery(card)] : [];
    });
    if (deliveries.length === 0) return null;
    return { savedAt: value.savedAt, deliveries };
  } catch {
    return null;
  }
}

export function writeActiveDeliveryCache(
  storage: PrivateStore,
  accountId: string | null,
  deliveries: readonly CustomerDelivery[],
  savedAt: string,
): void {
  forgetLegacyPrivateEntries(storage);
  if (!accountId) return;
  try {
    const cards = deliveries.flatMap((delivery) => {
      const card = offlineCard(delivery);
      return card ? [card] : [];
    }).slice(0, 5);
    if (cards.length === 0) {
      storage.removeItem(activeDeliveryCacheKey(accountId));
      return;
    }
    storage.setItem(activeDeliveryCacheKey(accountId), JSON.stringify({ savedAt, deliveries: cards }));
  } catch {
    // Storage can be unavailable. The network list still renders.
  }
}

export function clearPrivateCustomerCaches(...stores: Array<PrivateStore | null | undefined>): void {
  for (const storage of stores) {
    if (!storage) continue;
    try {
      for (const key of storageKeys(storage)) {
        if (isPrivateCacheKey(key)) storage.removeItem(key);
      }
    } catch {
      // A later sign-in still refuses to read another account's key.
    }
  }
}

/** Drops another account's cached deliveries and booking retries. The current account's offline cards stay. */
export function clearOtherAccountCaches(accountId: string, ...stores: Array<PrivateStore | null | undefined>): void {
  const deliveryKey = activeDeliveryCacheKey(accountId);
  const bookingKey = bookingAttemptStorageKey(accountId);
  for (const storage of stores) {
    if (!storage) continue;
    forgetLegacyPrivateEntries(storage);
    try {
      for (const key of storageKeys(storage)) {
        const otherDelivery = key.startsWith(DELIVERY_CACHE_PREFIX) && key !== deliveryKey;
        const otherBooking = key.startsWith(BOOKING_ATTEMPT_PREFIX) && key !== bookingKey;
        if (otherDelivery || otherBooking) storage.removeItem(key);
      }
    } catch {
      // Reading still uses only this account's key.
    }
  }
}

export function forgetLegacyPrivateEntries(storage: PrivateStore): void {
  try {
    storage.removeItem(LEGACY_DELIVERY_CACHE_KEY);
    storage.removeItem(LEGACY_BOOKING_ATTEMPT_KEY);
  } catch {
    // The account-scoped key is the only one a later read uses.
  }
}

function offlineCard(delivery: CustomerDelivery): OfflineCard | null {
  if (!delivery.id.trim() || !isKnownDeliveryStatus(delivery.status)) return null;
  if (!delivery.pickupAddress.trim() || !delivery.dropoffAddress.trim()) return null;
  const price = delivery.offeredPrice ?? delivery.suggestedPrice;
  return {
    id: delivery.id,
    status: delivery.status,
    pickupAddress: delivery.pickupAddress,
    dropoffAddress: delivery.dropoffAddress,
    serviceClass: delivery.serviceClass === 'EXPRESS' || delivery.serviceClass === 'FLEXIBLE' ? delivery.serviceClass : null,
    parcelDescription: deliveryContentKind(delivery.parcelDescription),
    openBidCount: Number.isFinite(delivery.openBidCount) ? Math.max(0, Math.trunc(delivery.openBidCount)) : 0,
    offerResponseExpired: delivery.offerResponseExpired === true,
    createdAt: typeof delivery.createdAt === 'string' ? delivery.createdAt : '',
    distanceMeters: typeof delivery.distanceMeters === 'number' && Number.isFinite(delivery.distanceMeters) ? delivery.distanceMeters : null,
    offeredPrice: price && PRICE.test(price) ? price : null,
    ...(delivery.estimate ? { estimate: delivery.estimate, estimateCurrency: delivery.currency } : {}),
  };
}

function readOfflineCard(value: unknown): OfflineCard | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  const status = text(value.status);
  const pickupAddress = text(value.pickupAddress);
  const dropoffAddress = text(value.dropoffAddress);
  if (!id || !status || !isKnownDeliveryStatus(status) || !pickupAddress || !dropoffAddress) return null;
  const kind = value.parcelDescription;
  const estimate = readDeliveryEstimate(value.estimate);
  const estimateCurrency = value.estimateCurrency === 'USD' || value.estimateCurrency === 'ZWG' ? value.estimateCurrency : null;
  if (kind !== 'parcel' && kind !== 'document' && kind !== 'food') return null;
  const createdAt = typeof value.createdAt === 'string' ? value.createdAt : '';
  const distance = typeof value.distanceMeters === 'number' && Number.isFinite(value.distanceMeters) ? value.distanceMeters : null;
  const offeredPrice = typeof value.offeredPrice === 'string' && PRICE.test(value.offeredPrice) ? value.offeredPrice : null;
  const openBidCount = typeof value.openBidCount === 'number' && Number.isFinite(value.openBidCount)
    ? Math.max(0, Math.trunc(value.openBidCount))
    : 0;
  return {
    id,
    status,
    pickupAddress,
    dropoffAddress,
    serviceClass: value.serviceClass === 'EXPRESS' || value.serviceClass === 'FLEXIBLE' ? value.serviceClass : null,
    parcelDescription: kind,
    openBidCount,
    offerResponseExpired: value.offerResponseExpired === true,
    createdAt,
    distanceMeters: distance,
    offeredPrice,
    ...(estimate ? { estimate, estimateCurrency } : {}),
  };
}

function cardToDelivery(card: OfflineCard): CustomerDelivery {
  return {
    id: card.id,
    status: card.status,
    createdAt: card.createdAt,
    pickupAddress: card.pickupAddress,
    dropoffAddress: card.dropoffAddress,
    serviceClass: card.serviceClass,
    deliverBy: null,
    currency: card.estimateCurrency ?? null,
    suggestedPrice: null,
    ...(card.estimate ? { estimate: card.estimate } : {}),
    offeredPrice: card.offeredPrice,
    distanceMeters: card.distanceMeters,
    parcelDescription: card.parcelDescription,
    openBidCount: card.openBidCount,
    offerResponseExpired: card.offerResponseExpired,
  };
}

function isPrivateCacheKey(key: string): boolean {
  return key === LEGACY_DELIVERY_CACHE_KEY
    || key.startsWith(DELIVERY_CACHE_PREFIX)
    || key === LEGACY_BOOKING_ATTEMPT_KEY
    || key.startsWith(BOOKING_ATTEMPT_PREFIX)
    || key === ACCEPTANCE_KEY
    || key.startsWith(SEARCH_START_PREFIX)
    || key === RETURN_PATH_KEY
    || key === PENDING_VERIFICATION_KEY
    || key === REGISTRATION_PROOF_KEY
    || key === PUSH_BINDING_KEY;
}

function storageKeys(storage: PrivateStore): string[] {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key) keys.push(key);
  }
  return keys;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
