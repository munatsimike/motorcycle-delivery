import assert from 'node:assert/strict';
import test from 'node:test';
import { apiRequest, invalidateAuthenticatedRequests, isDiscardedRequest, replaceFetch } from './client.ts';

test('logout aborts a pending customer request and a later session request can finish', async () => {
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
  const pending = apiRequest('/customers/me', { accessToken: 'access-1' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  invalidateAuthenticatedRequests();
  await assert.rejects(pending, (error: unknown) => isDiscardedRequest(error));

  replaceFetch(async () => new Response(null, { status: 204 }));
  await apiRequest('/customers/me', { accessToken: 'access-2' });
  replaceFetch(null);
});

test('a session-control request survives customer request cancellation', async () => {
  let calls = 0;
  replaceFetch(async () => {
    calls += 1;
    return new Response(null, { status: 204 });
  });
  invalidateAuthenticatedRequests();
  await apiRequest('/auth/session/logout', {
    body: {},
    accessToken: 'expired-access',
    sessionControl: true,
    timeoutMs: 1000,
  });
  assert.equal(calls, 1);
  replaceFetch(null);
});

test('a customer request timeout stays a connection timeout', async () => {
  replaceFetch((_url: string | URL | Request, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      reject(error);
    });
  }));
  await assert.rejects(
    apiRequest('/customers/me', { accessToken: 'access-1', timeoutMs: 20 }),
    (error: unknown) => error instanceof Error && error.message.startsWith('The request timed out'),
  );
  replaceFetch(null);
});
