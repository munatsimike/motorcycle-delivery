import assert from 'node:assert/strict';
import test from 'node:test';
import { apiRequest, isDiscardedRequest, replaceFetch, setUnauthorizedRecovery } from './client.ts';
import {
  DeliveryPoll,
  FIRST_PAGE_FRESH_MS,
  RecoverableRead,
  deferredRecovery,
  readCancellation,
  deliveryPollOutcome,
  shouldFetchFirstPage,
  shouldStartDeliveryPoll,
} from './screenRecovery.ts';

test('a caller abort is discarded and does not refresh the session', async () => {
  let recovered = 0;
  setUnauthorizedRecovery(async () => {
    recovered += 1;
    return 'replacement-access';
  });
  replaceFetch((_url: string | URL | Request, init?: RequestInit) => new Promise((_resolve, reject) => {
    const abort = () => {
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      reject(error);
    };
    if (init?.signal?.aborted) {
      abort();
      return;
    }
    init?.signal?.addEventListener('abort', abort);
  }));
  const controller = new AbortController();
  const pending = apiRequest('/customers/me', { accessToken: 'access-1', signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error: unknown) => isDiscardedRequest(error));
  assert.equal(recovered, 0);
  setUnauthorizedRecovery(null);
  replaceFetch(null);
});

test('the first delivery page stays fresh for ten seconds', () => {
  const loadedAt = 5_000;
  assert.equal(shouldFetchFirstPage({
    reason: 'visibility',
    failed: false,
    succeededAt: loadedAt,
    now: loadedAt + FIRST_PAGE_FRESH_MS - 1,
    inFlight: false,
  }), false);
  assert.equal(shouldFetchFirstPage({
    reason: 'visibility',
    failed: false,
    succeededAt: loadedAt,
    now: loadedAt + FIRST_PAGE_FRESH_MS,
    inFlight: false,
  }), true);
  assert.equal(shouldFetchFirstPage({
    reason: 'explicit',
    failed: false,
    succeededAt: loadedAt,
    now: loadedAt + 1,
    inFlight: false,
  }), true);
  assert.equal(shouldFetchFirstPage({
    reason: 'recovery',
    failed: false,
    succeededAt: loadedAt,
    now: loadedAt + FIRST_PAGE_FRESH_MS + 1,
    inFlight: false,
  }), false);
  assert.equal(shouldFetchFirstPage({
    reason: 'recovery',
    failed: true,
    succeededAt: null,
    now: loadedAt,
    inFlight: false,
  }), true);
});

test('foreground and online recovery share one first-page read', () => {
  const read = new RecoverableRead();
  const first = read.start('visibility', 0);
  assert.ok(first);
  assert.equal(read.start('recovery', 0), null);
  assert.equal(read.busy, true);
  read.finish(first.flight, 'ok', 0);
  assert.equal(read.busy, false);
  assert.equal(read.start('recovery', 1_000), null);
  assert.equal(read.start('visibility', 9_999), null);
  const refresh = read.start('explicit', 9_999);
  assert.ok(refresh);
  assert.equal(refresh.signal.aborted, false);
});

test('online during a running read recovers once after failure and not after success or cancellation', () => {
  const read = new RecoverableRead();
  const running = read.start('mount', 0);
  assert.ok(running);
  assert.equal(running.signal.aborted, false);
  assert.equal(read.start('recovery', 5), null);
  assert.equal(running.signal.aborted, false);
  assert.equal(read.busy, true);
  assert.equal(read.finish(running.flight, 'ok', 10), 'idle');
  assert.equal(read.start('recovery', 11), null);

  const failed = new RecoverableRead();
  const first = failed.start('mount', 0);
  assert.ok(first);
  assert.equal(failed.start('recovery', 5), null);
  assert.equal(failed.finish(first.flight, 'error', 10), 'recover');
  const recovery = failed.start('recovery', 11);
  assert.ok(recovery);
  assert.equal(failed.start('recovery', 12), null);
  assert.equal(failed.finish(recovery.flight, 'error', 20), 'idle');
  assert.equal(failed.busy, false);

  const cancelled = new RecoverableRead();
  const open = cancelled.start('visibility', 0);
  assert.ok(open);
  assert.equal(cancelled.start('recovery', 1), null);
  cancelled.cancel();
  assert.equal(open.signal.aborted, true);
  assert.equal(cancelled.finish(open.flight, 'discarded', 2), 'idle');
  assert.equal(cancelled.finish(open.flight, 'error', 3), 'idle');

  assert.equal(deferredRecovery('recover', true, true), true);
  assert.equal(deferredRecovery('recover', true, false), false);
  assert.equal(deferredRecovery('recover', false, true), false);
  assert.equal(deferredRecovery('idle', true, true), false);
});

test('a failed read can recover once the previous request has finished', () => {
  const read = new RecoverableRead();
  const first = read.start('mount', 0);
  assert.ok(first);
  assert.equal(read.start('recovery', 10), null);
  read.finish(first.flight, 'error', 20);
  const recovery = read.start('recovery', 30);
  assert.ok(recovery);
  read.cancel();
  assert.equal(recovery.signal.aborted, true);
  read.finish(recovery.flight, 'error', 40);
  assert.equal(read.busy, false);
  const next = read.start('recovery', 50);
  assert.ok(next);
});

test('a delivery poll waits for the request already running and drops it when the screen closes', () => {
  assert.equal(shouldStartDeliveryPoll(true, false), false);
  assert.equal(shouldStartDeliveryPoll(false, true), false);
  const poll = new DeliveryPoll();
  assert.equal(poll.start(true), null);
  const first = poll.start(false);
  assert.ok(first);
  assert.equal(poll.start(false), null);
  poll.settle(first.generation);
  const second = poll.start(false);
  assert.ok(second);
  assert.equal(poll.applies(first.generation), false);
  assert.equal(poll.applies(second.generation), true);
  poll.stop();
  assert.equal(second.signal.aborted, true);
  assert.equal(poll.applies(second.generation), false);
  assert.equal(deliveryPollOutcome({ current: false, discarded: true, ok: false, hasDelivery: true }), 'keep');
  assert.equal(deliveryPollOutcome({ current: true, discarded: true, ok: false, hasDelivery: false }), 'keep');
  assert.equal(deliveryPollOutcome({ current: true, discarded: false, ok: false, hasDelivery: true }), 'keep');
  assert.equal(deliveryPollOutcome({ current: true, discarded: false, ok: false, hasDelivery: false }), 'show-error');
  assert.equal(deliveryPollOutcome({ current: true, discarded: false, ok: true, hasDelivery: true }), 'apply');
});

test('aborting an address search discards that read and the next search can finish', async () => {
  replaceFetch((_url: string | URL | Request, init?: RequestInit) => new Promise((resolve, reject) => {
    const abort = () => {
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      reject(error);
    };
    if (init?.signal?.aborted) {
      abort();
      return;
    }
    init?.signal?.addEventListener('abort', abort);
    if (!init?.signal) resolve(new Response(JSON.stringify({ suggestions: [] }), { status: 200 }));
  }));
  const outdated = new AbortController();
  const pending = apiRequest('/customers/me/places?text=har', { accessToken: 'access-1', signal: outdated.signal });
  outdated.abort();
  await assert.rejects(pending, (error: unknown) => isDiscardedRequest(error));
  replaceFetch(async () => new Response(JSON.stringify({ suggestions: [] }), { status: 200 }));
  await apiRequest('/customers/me/places?text=hara', { accessToken: 'access-1' });
  replaceFetch(null);
});

test('a caller cancellation is not reported as a timeout', () => {
  assert.equal(readCancellation(true, false), 'discarded');
  assert.equal(readCancellation(true, true), 'discarded');
  assert.equal(readCancellation(false, true), 'timeout');
  assert.equal(readCancellation(false, false), null);
});
