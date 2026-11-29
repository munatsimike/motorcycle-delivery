import { apiBaseUrl } from '../config/env.ts';
import {
  ApiError,
  DiscardedRequestError,
  apiRequest,
  bindAuthenticatedAttempt,
  customerFetch,
  refreshedAccessToken,
  type AuthenticatedAttempt,
} from '../api/client.ts';
import { readCustomerAccount, type CustomerAccount } from '../auth/contracts.ts';
import { noteSessionProfilePhoto } from './sessionDataCache.ts';

const PROFILE_PHOTO_PATH = '/customers/me/profile-photo';
const PHOTO_TIMEOUT_MS = 15_000;

export function uploadProfilePhoto(
  accessToken: string,
  file: File,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const attempt = bindAuthenticatedAttempt(signal);
  return postProfilePhoto(accessToken, file, onProgress, attempt, false).then(() => {
    if (attempt.stale()) throw new DiscardedRequestError();
    noteSessionProfilePhoto(accessToken, true);
  }).finally(() => attempt.release());
}

async function postProfilePhoto(
  accessToken: string,
  file: File,
  onProgress: ((percent: number) => void) | undefined,
  attempt: AuthenticatedAttempt,
  retried: boolean,
): Promise<void> {
  if (attempt.stale() || attempt.signal.aborted) throw new DiscardedRequestError();
  const body = new FormData();
  body.append('image', file, file.name);
  let status: number;
  try {
    status = await sendProfilePhoto(accessToken, body, onProgress, attempt.signal);
  } catch (error) {
    if (attempt.stale() || attempt.signal.aborted) throw new DiscardedRequestError();
    throw error;
  }
  if (status >= 200 && status < 300) return;
  const replacement = status === 401
    ? await refreshedAccessToken(PROFILE_PHOTO_PATH, status, retried, attempt.generation)
    : null;
  if (attempt.stale() || attempt.signal.aborted) throw new DiscardedRequestError();
  if (replacement) {
    await postProfilePhoto(replacement, file, onProgress, attempt, true);
    return;
  }
  throw new ApiError('Profile photo is unavailable.', status);
}

function sendProfilePhoto(
  accessToken: string,
  body: FormData,
  onProgress: ((percent: number) => void) | undefined,
  signal: AbortSignal,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    let settled = false;
    const finish = (result: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abortRequest);
      result();
    };
    const abortRequest = () => request.abort();
    request.open('POST', `${apiBaseUrl()}${PROFILE_PHOTO_PATH}`);
    request.setRequestHeader('Accept', 'application/json');
    request.setRequestHeader('Authorization', `Bearer ${accessToken}`);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
    };
    request.onload = () => finish(() => resolve(request.status));
    request.onerror = () => finish(() => reject(new Error('Network request failed. Check your connection and try again.')));
    request.onabort = () => finish(() => reject(new DOMException('The operation was aborted.', 'AbortError')));
    if (signal.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    signal.addEventListener('abort', abortRequest, { once: true });
    request.send(body);
  });
}

export async function deleteProfilePhoto(accessToken: string): Promise<void> {
  await apiRequest(PROFILE_PHOTO_PATH, { method: 'DELETE', accessToken });
  noteSessionProfilePhoto(accessToken, false);
}

export function loadCustomerAccount(accessToken: string, signal?: AbortSignal): Promise<CustomerAccount> {
  return apiRequest<unknown>('/customers/me', { accessToken, signal }).then(readCustomerAccount);
}

export async function loadProfilePhoto(accessToken: string, signal?: AbortSignal): Promise<Blob | null> {
  return loadAuthenticatedImage(PROFILE_PHOTO_PATH, accessToken, signal);
}

export async function loadAuthenticatedImage(path: string, accessToken: string, signal?: AbortSignal): Promise<Blob | null> {
  const attempt = bindAuthenticatedAttempt(signal);
  try {
    return await readAuthenticatedImage(path, accessToken, signal, attempt, false);
  } finally {
    attempt.release();
  }
}

async function readAuthenticatedImage(
  path: string,
  accessToken: string,
  signal: AbortSignal | undefined,
  attempt: AuthenticatedAttempt,
  retried: boolean,
): Promise<Blob | null> {
  if (attempt.stale() || signal?.aborted) throw new DiscardedRequestError();
  const controller = new AbortController();
  let callerAborted = false;
  let timedOut = false;
  const onCaller = () => {
    callerAborted = true;
    controller.abort();
  };
  const onAttempt = () => controller.abort();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, PHOTO_TIMEOUT_MS);
  signal?.addEventListener('abort', onCaller, { once: true });
  if (signal?.aborted) onCaller();
  attempt.signal.addEventListener('abort', onAttempt, { once: true });
  if (attempt.signal.aborted) onAttempt();
  try {
    const response = await customerFetch(`${apiBaseUrl()}${path}`, {
      headers: {
        Accept: 'image/*',
        Authorization: `Bearer ${accessToken}`,
      },
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    });
    if (attempt.stale() || signal?.aborted) throw new DiscardedRequestError();
    if (response.status === 404) return null;
    const replacement = await refreshedAccessToken(path, response.status, retried, attempt.generation);
    if (attempt.stale() || signal?.aborted) throw new DiscardedRequestError();
    if (replacement) return readAuthenticatedImage(path, replacement, signal, attempt, true);
    if (!response.ok) throw new ApiError('Profile photo is unavailable.', response.status);
    const type = response.headers.get('Content-Type') ?? '';
    if (!type.startsWith('image/')) throw new ApiError('Profile photo is unavailable.', response.status);
    const blob = await response.blob();
    if (attempt.stale() || signal?.aborted) throw new DiscardedRequestError();
    return blob;
  } catch (error) {
    if (attempt.stale() || callerAborted) throw new DiscardedRequestError();
    if (error instanceof ApiError || error instanceof DiscardedRequestError) throw error;
    if (timedOut) throw new Error('The request timed out. Check your connection and try again.');
    if (error instanceof Error && error.name === 'AbortError') throw new DiscardedRequestError();
    throw new Error('Network request failed. Check your connection and try again.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onCaller);
    attempt.signal.removeEventListener('abort', onAttempt);
  }
}
