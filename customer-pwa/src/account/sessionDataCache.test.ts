import assert from 'node:assert/strict';
import test from 'node:test';
import { DiscardedRequestError } from '../api/client.ts';
import type { CustomerAccount } from '../auth/contracts.ts';
import type { SavedAddress } from '../booking/savedAddress.ts';
import {
  SESSION_DATA_FRESH_MS,
  clearSessionDataCache,
  invalidateSessionAccount,
  invalidateSessionAddresses,
  loadSessionAccount,
  loadSessionAddresses,
  noteSessionProfilePhoto,
  readFreshSessionAccount,
  readFreshSessionAddresses,
  rememberSessionAddresses,
} from './sessionDataCache.ts';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';

function token(accountId: string): string {
  const payload = Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url');
  return `header.${payload}.signature`;
}

function account(accountId: string, name: string, hasProfilePhoto = true): CustomerAccount {
  return {
    id: accountId,
    kind: 'INDIVIDUAL',
    name,
    contactName: null,
    phone: '+263771234567',
    address: '12 Samora Machel Avenue',
    email: null,
    hasProfilePhoto,
    marketplaceEnabled: true,
  };
}

function address(id: string, isDefaultPickup: boolean): SavedAddress {
  return {
    id,
    label: 'HOME',
    customLabel: null,
    address: '12 Samora Machel Avenue',
    latitude: '-17.8292',
    longitude: '31.0522',
    placeId: null,
    coordinateSource: 'DEVICE_GEOCODER',
    contactName: 'Tendai Moyo',
    contactPhone: '+263771234567',
    isDefaultPickup,
  };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, resolve, reject };
}

test('reopening within 30 seconds reuses the account and a later open fetches again', async () => {
  clearSessionDataCache();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return account(ACCOUNT_A, calls === 1 ? 'Tendai' : 'Tendai Moyo');
  };
  const tokenA = token(ACCOUNT_A);
  const first = await loadSessionAccount(tokenA, undefined, 'mount', 1_000, fetcher);
  const reopened = await loadSessionAccount(tokenA, undefined, 'mount', 1_000 + SESSION_DATA_FRESH_MS - 1, fetcher);
  assert.equal(calls, 1);
  assert.equal(reopened.name, 'Tendai');
  assert.notEqual(reopened, first);
  reopened.name = 'Changed locally';
  assert.equal(readFreshSessionAccount(tokenA, 1_000)?.name, 'Tendai');
  const expired = await loadSessionAccount(tokenA, undefined, 'mount', 1_000 + SESSION_DATA_FRESH_MS, fetcher);
  assert.equal(calls, 2);
  assert.equal(expired.name, 'Tendai Moyo');
});

test('simultaneous account reads share one request', async () => {
  clearSessionDataCache();
  const pending = deferred<CustomerAccount>();
  let calls = 0;
  const fetcher = () => {
    calls += 1;
    return pending.promise;
  };
  const tokenA = token(ACCOUNT_A);
  const first = loadSessionAccount(tokenA, undefined, 'mount', 0, fetcher);
  const second = loadSessionAccount(tokenA, undefined, 'explicit', 0, fetcher);
  pending.resolve(account(ACCOUNT_A, 'Tendai'));
  const [left, right] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(left.name, 'Tendai');
  assert.equal(right.name, 'Tendai');
});

test('an explicit refresh and a recovery fetch bypass a fresh account', async () => {
  clearSessionDataCache();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return account(ACCOUNT_A, `Tendai ${calls}`);
  };
  const tokenA = token(ACCOUNT_A);
  await loadSessionAccount(tokenA, undefined, 'mount', 0, fetcher);
  const refreshed = await loadSessionAccount(tokenA, undefined, 'explicit', 1_000, fetcher);
  const recovered = await loadSessionAccount(tokenA, undefined, 'recovery', 1_000, fetcher);
  assert.equal(calls, 3);
  assert.equal(refreshed.name, 'Tendai 2');
  assert.equal(recovered.name, 'Tendai 3');
});

test('a failed read is not cached and recovery can fetch it', async () => {
  clearSessionDataCache();
  let online = false;
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    if (!online) throw new Error('offline');
    return account(ACCOUNT_A, 'Tendai');
  };
  const tokenA = token(ACCOUNT_A);
  await assert.rejects(loadSessionAccount(tokenA, undefined, 'mount', 0, fetcher), /offline/);
  assert.equal(readFreshSessionAccount(tokenA, 0), null);
  online = true;
  const recovered = await loadSessionAccount(tokenA, undefined, 'recovery', 1_000, fetcher);
  assert.equal(calls, 2);
  assert.equal(recovered.name, 'Tendai');
  assert.equal(readFreshSessionAccount(tokenA, 1_000)?.name, 'Tendai');
});

test('one screen leaving does not cancel a shared account read', async () => {
  clearSessionDataCache();
  const pending = deferred<CustomerAccount>();
  let aborted = false;
  const fetcher = (_accessToken: string, signal: AbortSignal) => {
    signal.addEventListener('abort', () => {
      aborted = true;
    });
    return pending.promise;
  };
  const tokenA = token(ACCOUNT_A);
  const leaving = new AbortController();
  const staying = new AbortController();
  const left = loadSessionAccount(tokenA, leaving.signal, 'mount', 0, fetcher);
  const stayed = loadSessionAccount(tokenA, staying.signal, 'mount', 0, fetcher);
  leaving.abort();
  assert.equal(aborted, false);
  pending.resolve(account(ACCOUNT_A, 'Tendai'));
  assert.equal((await stayed).name, 'Tendai');
  await assert.rejects(left, (error: unknown) => error instanceof DiscardedRequestError);
  assert.equal(readFreshSessionAccount(tokenA, 0)?.name, 'Tendai');
});

test('a cancelled account read is not cached', async () => {
  clearSessionDataCache();
  let calls = 0;
  const fetcher = (_accessToken: string, signal: AbortSignal) => new Promise<CustomerAccount>((_resolve, reject) => {
    calls += 1;
    signal.addEventListener('abort', () => reject(new DiscardedRequestError()));
  });
  const tokenA = token(ACCOUNT_A);
  const controller = new AbortController();
  const pending = loadSessionAccount(tokenA, controller.signal, 'mount', 0, fetcher);
  controller.abort();
  await assert.rejects(pending, (error: unknown) => error instanceof DiscardedRequestError);
  assert.equal(calls, 1);
  assert.equal(readFreshSessionAccount(tokenA, 0), null);
});

test('a late account response cannot refill the cache after invalidation or logout', async () => {
  clearSessionDataCache();
  const pending = deferred<CustomerAccount>();
  const fetcher = () => pending.promise;
  const tokenA = token(ACCOUNT_A);
  const first = loadSessionAccount(tokenA, undefined, 'mount', 0, fetcher);
  invalidateSessionAccount(tokenA);
  pending.resolve(account(ACCOUNT_A, 'Stale'));
  assert.equal((await first).name, 'Stale');
  assert.equal(readFreshSessionAccount(tokenA, 0), null);

  const later = deferred<CustomerAccount>();
  const second = loadSessionAccount(tokenA, undefined, 'mount', 0, () => later.promise);
  clearSessionDataCache();
  later.resolve(account(ACCOUNT_A, 'After logout'));
  assert.equal((await second).name, 'After logout');
  assert.equal(readFreshSessionAccount(tokenA, 0), null);
});

test('profile photo changes update the cached account without another account read', async () => {
  clearSessionDataCache();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return account(ACCOUNT_A, 'Tendai', true);
  };
  const tokenA = token(ACCOUNT_A);
  await loadSessionAccount(tokenA, undefined, 'mount', 0, fetcher);
  noteSessionProfilePhoto(tokenA, false, 1_000);
  assert.equal(calls, 1);
  assert.equal(readFreshSessionAccount(tokenA, 1_000)?.hasProfilePhoto, false);
  invalidateSessionAccount(tokenA);
  assert.equal(readFreshSessionAccount(tokenA, 1_000), null);
});

test('saved addresses stay fresh, then invalidate and remember a changed default', async () => {
  clearSessionDataCache();
  let calls = 0;
  const home = address('home', true);
  const fetcher = async () => {
    calls += 1;
    return [home];
  };
  const tokenA = token(ACCOUNT_A);
  const first = await loadSessionAddresses(tokenA, undefined, 'mount', 0, fetcher);
  const reopened = await loadSessionAddresses(tokenA, undefined, 'mount', 10_000, fetcher);
  assert.equal(calls, 1);
  assert.equal(reopened[0]?.isDefaultPickup, true);
  assert.notEqual(reopened[0], first[0]);
  invalidateSessionAddresses(tokenA);
  assert.equal(readFreshSessionAddresses(tokenA, 10_000), null);
  const work = address('work', true);
  rememberSessionAddresses(tokenA, [{ ...home, isDefaultPickup: false }, work], 11_000);
  const remembered = readFreshSessionAddresses(tokenA, 11_000);
  assert.equal(remembered?.length, 2);
  assert.equal(remembered?.[0]?.isDefaultPickup, false);
  assert.equal(remembered?.[1]?.id, 'work');
  const refreshed = await loadSessionAddresses(tokenA, undefined, 'explicit', 11_000, fetcher);
  assert.equal(calls, 2);
  assert.equal(refreshed.length, 1);
});

test('a cached account does not leak to another customer', async () => {
  clearSessionDataCache();
  const seen: string[] = [];
  const fetcher = async (accessToken: string) => {
    seen.push(accessToken);
    const accountId = accessToken === token(ACCOUNT_A) ? ACCOUNT_A : ACCOUNT_B;
    return account(accountId, accountId === ACCOUNT_A ? 'Tendai' : 'Rudo');
  };
  await loadSessionAccount(token(ACCOUNT_A), undefined, 'mount', 0, fetcher);
  const other = await loadSessionAccount(token(ACCOUNT_B), undefined, 'mount', 1_000, fetcher);
  assert.equal(other.name, 'Rudo');
  assert.equal(readFreshSessionAccount(token(ACCOUNT_A), 1_000), null);
  assert.equal(readFreshSessionAccount(token(ACCOUNT_B), 1_000)?.name, 'Rudo');
  assert.deepEqual(seen, [token(ACCOUNT_A), token(ACCOUNT_B)]);
});
