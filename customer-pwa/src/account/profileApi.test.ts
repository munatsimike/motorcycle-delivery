import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, invalidateAuthenticatedRequests, isDiscardedRequest, replaceFetch, setUnauthorizedRecovery } from '../api/client.ts';
import { clearSessionDataCache, loadSessionAccount, readFreshSessionAccount } from './sessionDataCache.ts';
import { clearStoredProfile, readStoredProfile, storeProfileAccount, storeProfilePhoto } from './profileLoad.ts';
import { loadProfilePhoto, uploadProfilePhoto } from './profileApi.ts';
import type { CustomerAccount } from '../auth/contracts.ts';

const account: CustomerAccount = {
  id: 'customer-1',
  kind: 'INDIVIDUAL',
  name: 'Tariro Moyo',
  contactName: null,
  phone: 'phone',
  address: 'Harare',
  email: null,
  hasProfilePhoto: false,
  marketplaceEnabled: true,
};

function accessToken(subject = account.id): string {
  return `header.${Buffer.from(JSON.stringify({ sub: subject })).toString('base64url')}.sig`;
}

function photoFile(): File {
  return new File([Uint8Array.from([1, 2, 3])], 'face.jpg', { type: 'image/jpeg' });
}

function imageResponse(bytes = Uint8Array.from([9, 9, 9]), status = 200): Response {
  return new Response(bytes, { status, headers: { 'Content-Type': status === 200 ? 'image/jpeg' : 'application/json' } });
}

type Upload = {
  headers: Record<string, string>;
  body: FormData | null;
  upload: { onprogress: ((event: ProgressEvent) => void) | null };
  abort: () => void;
  succeed: (status: number) => void;
  fail: () => void;
};

const uploads: Upload[] = [];

class FakeRequest {
  headers: Record<string, string> = {};
  body: FormData | null = null;
  status = 0;
  upload = { onprogress: null as ((event: ProgressEvent) => void) | null };
  private load: (() => void) | null = null;
  private error: (() => void) | null = null;
  private aborted: (() => void) | null = null;
  open(): void {}
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  send(body: FormData): void {
    this.body = body;
    uploads.push({
      headers: this.headers,
      body,
      upload: this.upload,
      abort: () => this.aborted?.(),
      succeed: (status: number) => {
        this.status = status;
        this.load?.();
      },
      fail: () => this.error?.(),
    });
  }
  abort(): void {
    this.aborted?.();
  }
  set onload(value: () => void) { this.load = value; }
  get onload(): (() => void) | null { return this.load; }
  set onerror(value: () => void) { this.error = value; }
  get onerror(): (() => void) | null { return this.error; }
  set onabort(value: () => void) { this.aborted = value; }
  get onabort(): (() => void) | null { return this.aborted; }
}

function installUploads(): void {
  uploads.length = 0;
  globalThis.XMLHttpRequest = FakeRequest as unknown as typeof XMLHttpRequest;
}

async function rememberAccount(): Promise<string> {
  const token = accessToken();
  clearSessionDataCache();
  await loadSessionAccount(token, undefined, 'explicit', Date.now(), async () => account);
  return token;
}

test('a profile photo uploads and downloads once', async () => {
  installUploads();
  const token = await rememberAccount();
  const progress: number[] = [];
  const pending = uploadProfilePhoto(token, photoFile(), (percent) => progress.push(percent));
  const sent = uploads[0];
  assert.ok(sent);
  assert.equal(sent.body?.get('image') instanceof File, true);
  sent.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 2 } as ProgressEvent);
  sent.succeed(204);
  await pending;
  assert.deepEqual(progress, [50]);
  assert.equal(readFreshSessionAccount(token)?.hasProfilePhoto, true);

  replaceFetch(async () => imageResponse());
  const blob = await loadProfilePhoto(token);
  assert.equal(blob?.type, 'image/jpeg');
  assert.equal((await blob?.arrayBuffer())?.byteLength, 3);
  clearStoredProfile();
  storeProfileAccount({ ...account, hasProfilePhoto: true });
  storeProfilePhoto(account.id, 'blob:current');
  storeProfilePhoto('customer-2', 'blob:stale');
  assert.equal(readStoredProfile()?.photoUrl, 'blob:current');
  clearStoredProfile();
  clearSessionDataCache();
  setUnauthorizedRecovery(null);
  replaceFetch(null);
});

test('an expired access token refreshes once for upload and download', async () => {
  installUploads();
  const token = accessToken();
  const refreshed = `${token}-refreshed`;
  let refreshes = 0;
  let releaseRefresh: (value: string) => void = () => {};
  let refresh: Promise<string> | null = null;
  setUnauthorizedRecovery(() => {
    if (!refresh) {
      refreshes += 1;
      refresh = new Promise((resolve) => { releaseRefresh = resolve; });
    }
    return refresh;
  });
  let downloads = 0;
  replaceFetch(async (_input, init) => {
    downloads += 1;
    const header = new Headers(init?.headers).get('Authorization');
    if (header === `Bearer ${token}`) return new Response(null, { status: 401 });
    assert.equal(header, `Bearer ${refreshed}`);
    return imageResponse();
  });
  const upload = uploadProfilePhoto(token, photoFile());
  uploads[0]?.succeed(401);
  const download = loadProfilePhoto(token);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(refreshes, 1);
  releaseRefresh(refreshed);
  await new Promise((resolve) => setTimeout(resolve, 0));
  uploads[1]?.upload.onprogress?.({ lengthComputable: true, loaded: 2, total: 2 } as ProgressEvent);
  uploads[1]?.succeed(204);
  await upload;
  const blob = await download;
  assert.equal(uploads.length, 2);
  assert.equal(downloads, 2);
  assert.equal(blob?.size, 3);
  setUnauthorizedRecovery(null);
  replaceFetch(null);
});

test('a failed or repeated unauthorized refresh does not upload again', async () => {
  installUploads();
  setUnauthorizedRecovery(async () => null);
  const failed = uploadProfilePhoto(accessToken(), photoFile());
  uploads[0]?.succeed(401);
  await assert.rejects(failed, (error: unknown) => error instanceof ApiError && error.status === 401);
  assert.equal(uploads.length, 1);

  let refreshes = 0;
  setUnauthorizedRecovery(async () => {
    refreshes += 1;
    return 'second-access';
  });
  const pending = uploadProfilePhoto(accessToken(), photoFile());
  uploads[1]?.succeed(401);
  await new Promise((resolve) => setTimeout(resolve, 0));
  uploads[2]?.succeed(401);
  await assert.rejects(pending, (error: unknown) => error instanceof ApiError && error.status === 401);
  assert.equal(refreshes, 1);
  assert.equal(uploads.length, 3);
  setUnauthorizedRecovery(null);
});

test('logout, account switching, cancellation, and network loss do not retry a photo', async () => {
  installUploads();
  let refreshes = 0;
  setUnauthorizedRecovery(async () => {
    refreshes += 1;
    return 'next';
  });
  const token = await rememberAccount();
  const uploading = uploadProfilePhoto(token, photoFile());
  invalidateAuthenticatedRequests();
  await assert.rejects(uploading, (error: unknown) => isDiscardedRequest(error));
  assert.equal(readFreshSessionAccount(token)?.hasProfilePhoto, false);
  assert.equal(refreshes, 0);

  replaceFetch((_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      reject(error);
    });
  }));
  const downloading = loadProfilePhoto(accessToken('customer-2'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  invalidateAuthenticatedRequests();
  await assert.rejects(downloading, (error: unknown) => isDiscardedRequest(error));

  replaceFetch(async () => imageResponse());
  const stale = loadProfilePhoto(token);
  invalidateAuthenticatedRequests();
  await assert.rejects(stale, (error: unknown) => isDiscardedRequest(error));

  const controller = new AbortController();
  const cancelled = loadProfilePhoto(token, controller.signal);
  controller.abort();
  await assert.rejects(cancelled, (error: unknown) => isDiscardedRequest(error));

  replaceFetch(async () => { throw new Error('socket closed'); });
  await assert.rejects(
    loadProfilePhoto(token),
    (error: unknown) => error instanceof Error && error.message.startsWith('Network request failed'),
  );
  const interrupted = uploadProfilePhoto(token, photoFile());
  uploads.at(-1)?.fail();
  await assert.rejects(
    interrupted,
    (error: unknown) => error instanceof Error && error.message.startsWith('Network request failed'),
  );
  assert.equal(refreshes, 0);
  clearSessionDataCache();
  setUnauthorizedRecovery(null);
  replaceFetch(null);
});
