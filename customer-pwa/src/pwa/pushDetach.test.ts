import assert from 'node:assert/strict';
import test from 'node:test';
import { replaceFetch } from '../api/client.ts';
import { detachCustomerPush, PUSH_BINDING_KEY, PUSH_DETACH_KEY, writePushBinding } from './pushApi.ts';

test('a failed push detach keeps the token pending', async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  storage.setItem(PUSH_BINDING_KEY, JSON.stringify({ accountId: 'account-1', token: 'fcm-1' }));
  replaceFetch(async () => {
    throw new Error('Network request failed. Check your connection and try again.');
  });
  try {
    await detachCustomerPush('access-1', storage, { timeoutMs: 1000, sessionControl: true });
  } finally {
    replaceFetch(null);
  }
  assert.equal(storage.getItem(PUSH_DETACH_KEY), 'fcm-1');
  assert.equal(storage.getItem(PUSH_BINDING_KEY), null);
});

test('a delayed push detach keeps a registration created by the new session', async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  storage.setItem(PUSH_BINDING_KEY, JSON.stringify({ accountId: 'account-1', token: 'fcm-old' }));
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  replaceFetch((_url, init) => new Promise((resolve, reject) => {
    const abort = () => {
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      reject(error);
    };
    if (init?.signal?.aborted) {
      abort();
      return;
    }
    init?.signal?.addEventListener('abort', abort, { once: true });
    gate.then(() => resolve(new Response(null, { status: 204 })));
  }));
  const controller = new AbortController();
  let current = true;
  const detaching = detachCustomerPush('access-1', storage, {
    timeoutMs: 1000,
    sessionControl: true,
    signal: controller.signal,
    stillCurrent: () => current,
  });
  writePushBinding(storage, { accountId: 'account-1', token: 'fcm-new' });
  const kept = storage.getItem(PUSH_BINDING_KEY);
  current = false;
  controller.abort();
  release();
  await detaching;
  assert.equal(storage.getItem(PUSH_BINDING_KEY), kept);
  assert.equal(kept?.includes('fcm-new'), true);
  assert.equal(storage.getItem(PUSH_DETACH_KEY), null);
  replaceFetch(null);
});
