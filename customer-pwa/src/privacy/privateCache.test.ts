import assert from 'node:assert/strict';
import test from 'node:test';
import { bookingKeyFor, persistentAttemptStore } from '../booking/flow.ts';
import type { CustomerDelivery } from '../deliveries/rules.ts';
import {
  activeDeliveryCacheKey,
  bookingAttemptStorageKey,
  bookingFingerprint,
  clearOtherAccountCaches,
  clearPrivateCustomerCaches,
  customerAccountId,
  deliveryResultCurrent,
  LEGACY_BOOKING_ATTEMPT_KEY,
  LEGACY_DELIVERY_CACHE_KEY,
  readActiveDeliveryCache,
  writeActiveDeliveryCache,
  type PrivateStore,
} from './privateCache.ts';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';

test('delivery cache is limited to the signed-in account and the offline card', () => {
  const storage = memoryStore();
  storage.setItem(LEGACY_DELIVERY_CACHE_KEY, JSON.stringify({
    savedAt: '2026-11-28T10:00:00.000Z',
    deliveries: [delivery({ pickupAddress: 'Previous account, Harare' })],
  }));
  writeActiveDeliveryCache(storage, ACCOUNT_A, [delivery({
    parcelDescription: 'birthday cake for Ada',
    riderLocation: { latitude: -17.8, longitude: 31.0 },
    dropoffLatitude: -17.9,
    dropoffLongitude: 31.1,
    suggestedPrice: '9.00',
    currency: 'USD',
  })], '2026-11-28T12:00:00.000Z');

  assert.equal(storage.getItem(LEGACY_DELIVERY_CACHE_KEY), null);
  const saved = storage.getItem(activeDeliveryCacheKey(ACCOUNT_A)) ?? '';
  assert.equal(saved.includes('birthday cake'), false);
  assert.equal(saved.includes('latitude'), false);
  assert.equal(saved.includes('Previous account'), false);
  const cached = readActiveDeliveryCache(storage, ACCOUNT_A);
  assert.equal(cached?.deliveries[0]?.parcelDescription, 'parcel');
  assert.equal(cached?.deliveries[0]?.offeredPrice, '4.50');
  assert.equal(cached?.deliveries[0]?.riderLocation, undefined);
  assert.equal(readActiveDeliveryCache(storage, ACCOUNT_B), null);
  assert.equal(readActiveDeliveryCache(storage, null), null);
});

test('logout and account switching remove private cached data', () => {
  const local = memoryStore();
  const session = memoryStore();
  writeActiveDeliveryCache(session, ACCOUNT_A, [delivery()], '2026-11-28T12:00:00.000Z');
  local.setItem(bookingAttemptStorageKey(ACCOUNT_A), JSON.stringify({ fingerprint: 'a'.repeat(64), key: 'key-a' }));
  local.setItem(LEGACY_BOOKING_ATTEMPT_KEY, JSON.stringify({ fingerprint: '{"pickup":"secret"}', key: 'old' }));
  session.setItem('customer_bid_acceptance_v1', '{"delivery-1:bid-1":"accept-key"}');
  local.setItem('riders:search-start:delivery-1', '1700000000000');
  local.setItem('riders.customer.return', '/deliveries/delivery-1');
  session.setItem('riders.customer.pending', '{"phone":"0771234567"}');
  session.setItem('riders.customer.registration', '{"fullName":"Ada"}');
  local.setItem('riders.customer.push.binding', JSON.stringify({ accountId: ACCOUNT_A, token: 'device' }));
  local.setItem('riders.customer.appearance', 'dark');
  local.setItem('riders.customer.session', '{"accessToken":"kept"}');

  clearPrivateCustomerCaches(local, session);

  assert.equal(readActiveDeliveryCache(session, ACCOUNT_A), null);
  assert.equal(local.getItem(bookingAttemptStorageKey(ACCOUNT_A)), null);
  assert.equal(local.getItem(LEGACY_BOOKING_ATTEMPT_KEY), null);
  assert.equal(session.getItem('customer_bid_acceptance_v1'), null);
  assert.equal(local.getItem('riders:search-start:delivery-1'), null);
  assert.equal(local.getItem('riders.customer.return'), null);
  assert.equal(session.getItem('riders.customer.pending'), null);
  assert.equal(session.getItem('riders.customer.registration'), null);
  assert.equal(local.getItem('riders.customer.push.binding'), null);
  assert.equal(local.getItem('riders.customer.appearance'), 'dark');
  assert.equal(local.getItem('riders.customer.session'), '{"accessToken":"kept"}');
});

test('restoring an account keeps its offline cards and drops the other account', () => {
  const session = memoryStore();
  writeActiveDeliveryCache(session, ACCOUNT_A, [delivery({ id: 'delivery-a' })], '2026-11-28T12:00:00.000Z');
  writeActiveDeliveryCache(session, ACCOUNT_B, [delivery({ id: 'delivery-b', pickupAddress: 'Other account, Harare' })], '2026-11-28T12:00:00.000Z');
  session.setItem(LEGACY_DELIVERY_CACHE_KEY, '{"savedAt":"2026-11-28T10:00:00.000Z","deliveries":[]}');
  clearOtherAccountCaches(ACCOUNT_A, session);
  assert.equal(readActiveDeliveryCache(session, ACCOUNT_A)?.deliveries[0]?.id, 'delivery-a');
  assert.equal(readActiveDeliveryCache(session, ACCOUNT_B), null);
  assert.equal(session.getItem(LEGACY_DELIVERY_CACHE_KEY), null);
});

test('a stale delivery response is ignored after logout or an account switch', () => {
  assert.equal(deliveryResultCurrent(1, 1, ACCOUNT_A, ACCOUNT_A), true);
  assert.equal(deliveryResultCurrent(1, 2, ACCOUNT_A, ACCOUNT_A), false);
  assert.equal(deliveryResultCurrent(1, 1, ACCOUNT_A, ACCOUNT_B), false);
  assert.equal(deliveryResultCurrent(1, 1, ACCOUNT_A, null), false);
  assert.equal(deliveryResultCurrent(1, 1, null, ACCOUNT_A), false);
});

test('booking retries keep one idempotency key and store only an account-scoped fingerprint', async () => {
  const body = JSON.stringify({
    pickup: { address: '12 Samora Machel Avenue, Harare' },
    dropoff: { address: '4 Jason Moyo Street, Harare' },
    offeredPrice: '4.50',
  });
  const same = await bookingFingerprint(ACCOUNT_A, body);
  const repeat = await bookingFingerprint(ACCOUNT_A, body);
  const otherAccount = await bookingFingerprint(ACCOUNT_B, body);
  const otherBody = await bookingFingerprint(ACCOUNT_A, JSON.stringify({ offeredPrice: '9.00' }));
  assert.equal(same, repeat);
  assert.equal(same.length, 64);
  assert.notEqual(same, otherAccount);
  assert.notEqual(same, otherBody);
  assert.equal(same.includes('Samora'), false);

  const storage = memoryStore();
  storage.setItem(LEGACY_BOOKING_ATTEMPT_KEY, JSON.stringify({ fingerprint: body, key: 'legacy-key' }));
  const store = persistentAttemptStore(storage, bookingAttemptStorageKey(ACCOUNT_A));
  storage.removeItem(LEGACY_BOOKING_ATTEMPT_KEY);
  const first = bookingKeyFor(store, same, () => 'key-1');
  const retry = bookingKeyFor(store, same, () => 'key-2');
  assert.equal(first, 'key-1');
  assert.equal(retry, 'key-1');
  const persisted = storage.getItem(bookingAttemptStorageKey(ACCOUNT_A)) ?? '';
  assert.equal(persisted.includes('Samora'), false);
  assert.equal(persisted.includes(same), true);
  assert.equal(storage.getItem(LEGACY_BOOKING_ATTEMPT_KEY), null);
  assert.equal(bookingKeyFor(store, otherBody, () => 'key-3'), 'key-3');
  assert.equal(customerAccountId(accessToken(ACCOUNT_A)), ACCOUNT_A);
});

function delivery(overrides: Partial<CustomerDelivery> = {}): CustomerDelivery {
  return {
    id: 'delivery-1',
    status: 'SEARCHING',
    createdAt: '2026-11-28T08:00:00.000Z',
    pickupAddress: '12 Samora Machel Avenue, Harare',
    dropoffAddress: '4 Jason Moyo Street, Harare',
    serviceClass: 'EXPRESS',
    deliverBy: null,
    currency: 'USD',
    suggestedPrice: '3.00',
    offeredPrice: '4.50',
    distanceMeters: 1200,
    parcelDescription: 'Parcel',
    openBidCount: 1,
    ...overrides,
  };
}

function accessToken(accountId: string): string {
  const body = Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url');
  return `header.${body}.signature`;
}

function memoryStore(): PrivateStore {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key(index: number) {
      return [...values.keys()][index] ?? null;
    },
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
    removeItem(key: string) {
      values.delete(key);
    },
  };
}
