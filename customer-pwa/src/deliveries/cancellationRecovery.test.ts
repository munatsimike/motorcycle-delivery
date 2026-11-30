import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../api/client.ts';
import { recoverCancellation } from './cancellationRecovery.ts';

test('a cancellation conflict that already finished is treated as success', async () => {
  let cancels = 0;
  let reloads = 0;
  const outcome = await recoverCancellation({
    cancel: async () => {
      cancels += 1;
      throw new ApiError('This delivery cannot be cancelled', 409);
    },
    reload: async () => {
      reloads += 1;
      return { status: 'CANCELLED' };
    },
  });
  assert.deepEqual(outcome, { ok: true });
  assert.equal(cancels, 1);
  assert.equal(reloads, 1);
});

test('a cancellation conflict with another status keeps the original error', async () => {
  const conflict = new ApiError('This delivery cannot be cancelled', 409);
  let cancels = 0;
  const outcome = await recoverCancellation({
    cancel: async () => {
      cancels += 1;
      throw conflict;
    },
    reload: async () => ({ status: 'COLLECTING' }),
  });
  assert.deepEqual(outcome, { ok: false, error: conflict });
  assert.equal(cancels, 1);
});

test('a failed reload preserves the conflict and does not cancel again', async () => {
  const conflict = new ApiError('This delivery cannot be cancelled', 409);
  let cancels = 0;
  const outcome = await recoverCancellation({
    cancel: async () => {
      cancels += 1;
      throw conflict;
    },
    reload: async () => {
      throw new Error('Network request failed. Check your connection and try again.');
    },
  });
  assert.deepEqual(outcome, { ok: false, error: conflict });
  assert.equal(cancels, 1);
});

test('other cancellation failures do not reload or send another cancellation', async () => {
  const failure = new ApiError('Network request failed. Check your connection and try again.', 0);
  let reloads = 0;
  let cancels = 0;
  const outcome = await recoverCancellation({
    cancel: async () => {
      cancels += 1;
      throw failure;
    },
    reload: async () => {
      reloads += 1;
      return { status: 'CANCELLED' };
    },
  });
  assert.deepEqual(outcome, { ok: false, error: failure });
  assert.equal(cancels, 1);
  assert.equal(reloads, 0);
});

test('a successful cancellation does not reload the delivery', async () => {
  let reloads = 0;
  const outcome = await recoverCancellation({
    cancel: async () => undefined,
    reload: async () => {
      reloads += 1;
      return { status: 'CANCELLED' };
    },
  });
  assert.deepEqual(outcome, { ok: true });
  assert.equal(reloads, 0);
});
