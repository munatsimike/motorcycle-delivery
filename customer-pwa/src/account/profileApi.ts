import { apiBaseUrl } from '../config/env';
import { ApiError, DiscardedRequestError, apiRequest } from '../api/client';
import { readCancellation } from '../api/screenRecovery';
import { readCustomerAccount, type CustomerAccount } from '../auth/contracts';
import { noteSessionProfilePhoto } from './sessionDataCache';

export function uploadProfilePhoto(accessToken: string, file: File, onProgress?: (percent: number) => void): Promise<void> {
  const body = new FormData();
  body.append('image', file, file.name);
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', `${apiBaseUrl()}/customers/me/profile-photo`);
    request.setRequestHeader('Accept', 'application/json');
    request.setRequestHeader('Authorization', `Bearer ${accessToken}`);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) resolve();
      else reject(new ApiError('Profile photo is unavailable.', request.status));
    };
    request.onerror = () => reject(new Error('Network request failed. Check your connection and try again.'));
    request.send(body);
  }).then(() => {
    noteSessionProfilePhoto(accessToken, true);
  });
}

export async function deleteProfilePhoto(accessToken: string): Promise<void> {
  await apiRequest('/customers/me/profile-photo', { method: 'DELETE', accessToken });
  noteSessionProfilePhoto(accessToken, false);
}

export function loadCustomerAccount(accessToken: string, signal?: AbortSignal): Promise<CustomerAccount> {
  return apiRequest<unknown>('/customers/me', { accessToken, signal }).then(readCustomerAccount);
}

export async function loadProfilePhoto(accessToken: string, signal?: AbortSignal): Promise<Blob | null> {
  if (signal?.aborted) throw new DiscardedRequestError();
  const controller = new AbortController();
  let callerAborted = false;
  const onAbort = () => {
    callerAborted = true;
    controller.abort();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 15_000);
  try {
    const response = await fetch(`${apiBaseUrl()}/customers/me/profile-photo`, {
      headers: {
        Accept: 'image/*',
        Authorization: `Bearer ${accessToken}`,
      },
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new ApiError('Profile photo is unavailable.', response.status);
    }
    const type = response.headers.get('Content-Type') ?? '';
    if (!type.startsWith('image/')) {
      throw new ApiError('Profile photo is unavailable.', response.status);
    }
    return await response.blob();
  } catch (error) {
    const cancellation = readCancellation(callerAborted || signal?.aborted === true, timedOut);
    if (cancellation === 'discarded') throw new DiscardedRequestError();
    if (error instanceof ApiError) {
      throw error;
    }
    if (cancellation === 'timeout') {
      throw new Error('The request timed out. Check your connection and try again.');
    }
    if (error instanceof Error && error.name === 'AbortError') {
      throw new DiscardedRequestError();
    }
    throw new Error('Network request failed. Check your connection and try again.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
