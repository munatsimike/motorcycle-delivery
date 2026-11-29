import { apiRequest } from '../api/client';
import { invalidateSessionAddresses } from '../account/sessionDataCache';
import type { SavedAddress } from './savedAddress';

export function listSavedAddresses(accessToken: string, signal?: AbortSignal): Promise<unknown> {
  return apiRequest('/customers/me/addresses', { accessToken, signal });
}

export async function createSavedAddress(accessToken: string, body: unknown): Promise<unknown> {
  const created = await apiRequest('/customers/me/addresses', { method: 'POST', body, accessToken });
  invalidateSessionAddresses(accessToken);
  return created;
}

export async function updateSavedAddress(accessToken: string, id: string, body: unknown): Promise<unknown> {
  const updated = await apiRequest(`/customers/me/addresses/${id}`, { method: 'PATCH', body, accessToken });
  invalidateSessionAddresses(accessToken);
  return updated;
}

export async function deleteSavedAddress(accessToken: string, id: string): Promise<void> {
  await apiRequest(`/customers/me/addresses/${id}`, { method: 'DELETE', accessToken });
  invalidateSessionAddresses(accessToken);
}

export type { SavedAddress };
