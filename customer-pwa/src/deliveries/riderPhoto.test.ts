import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, invalidateAuthenticatedRequests, isDiscardedRequest, replaceFetch, setUnauthorizedRecovery } from '../api/client.ts';
import { loadAuthenticatedImage } from '../account/profileApi.ts';
import { riderPhotoResult } from './riderPhotoResult.ts';

const riderPath = '/customers/me/deliveries/delivery-1/rider-profile-photo';

function image(status = 200): Response {
  return new Response(Uint8Array.from([4, 5, 6]), {
    status,
    headers: { 'Content-Type': status === 200 ? 'image/jpeg' : 'application/json' },
  });
}

test('a rider photo refreshes one expired session and then loads once', async () => {
  const token = 'rider-access';
  const refreshed = 'rider-access-2';
  let refreshes = 0;
  let pending: Promise<string> | null = null;
  let release: (value: string) => void = () => {};
  setUnauthorizedRecovery(() => {
    if (!pending) {
      refreshes += 1;
      pending = new Promise((resolve) => { release = resolve; });
    }
    return pending;
  });
  let calls = 0;
  replaceFetch(async (input, init) => {
    calls += 1;
    assert.equal(String(input).endsWith(riderPath), true);
    const header = new Headers(init?.headers).get('Authorization');
    if (header === `Bearer ${token}`) return new Response(null, { status: 401 });
    assert.equal(header, `Bearer ${refreshed}`);
    return image();
  });
  const first = loadAuthenticatedImage(riderPath, token);
  const second = loadAuthenticatedImage(riderPath, token);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(refreshes, 1);
  release(refreshed);
  const [one, two] = await Promise.all([first, second]);
  assert.equal(calls, 4);
  assert.equal(one?.size, 3);
  assert.equal(two?.size, 3);
  setUnauthorizedRecovery(null);
  replaceFetch(null);
});

test('a rider photo stops after another unauthorized response or a network failure', async () => {
  let refreshes = 0;
  setUnauthorizedRecovery(async () => {
    refreshes += 1;
    return 'replacement';
  });
  let calls = 0;
  replaceFetch(async () => {
    calls += 1;
    return new Response(null, { status: 401 });
  });
  await assert.rejects(
    loadAuthenticatedImage(riderPath, 'expired'),
    (error: unknown) => error instanceof ApiError && error.status === 401,
  );
  assert.equal(refreshes, 1);
  assert.equal(calls, 2);
  replaceFetch(async () => { throw new Error('socket closed'); });
  await assert.rejects(
    loadAuthenticatedImage(riderPath, 'expired'),
    (error: unknown) => error instanceof Error && error.message.startsWith('Network request failed'),
  );
  assert.equal(refreshes, 1);
  setUnauthorizedRecovery(null);
  replaceFetch(null);
});

test('a cancelled or replaced rider photo does not keep a stale blob', async () => {
  replaceFetch((_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      reject(error);
    });
  }));
  const controller = new AbortController();
  const cancelled = loadAuthenticatedImage(riderPath, 'access', controller.signal);
  controller.abort();
  await assert.rejects(cancelled, (error: unknown) => isDiscardedRequest(error));

  replaceFetch(async () => {
    invalidateAuthenticatedRequests();
    return image();
  });
  await assert.rejects(loadAuthenticatedImage(riderPath, 'access'), (error: unknown) => isDiscardedRequest(error));
  assert.deepEqual(riderPhotoResult({ active: false, request: 1, current: 2, url: 'blob:old' }), {
    show: null,
    release: 'blob:old',
    failed: false,
  });
  assert.deepEqual(riderPhotoResult({ active: true, request: 2, current: 2, url: 'blob:new' }), {
    show: 'blob:new',
    release: null,
    failed: false,
  });
  assert.equal(riderPhotoResult({ active: true, request: 2, current: 2, url: null }).failed, true);
  replaceFetch(null);
});
