import { loadSessionAccount } from '../account/sessionDataCache.ts';
import { apiRequest } from '../api/client.ts';
import { apiBaseUrl } from '../config/env.ts';
import type { StopDraft } from './draft.ts';

function developmentTab() {
  return location.origin === 'https://dev.riders.co.zw' && apiBaseUrl() === '';
}

// Saved addresses and account data load concurrently. Join the existing account
// request if automatic pickup starts before its development permission arrives.
export async function pendingGpsTrace(accessToken: () => Promise<string | null>) {
  try {
    if (!developmentTab()) return;
    const token = await accessToken();
    if (!token) return;
    const account = await loadSessionAccount(token, undefined, 'mount');
    return startGpsTrace(accessToken, account.gpsTraceUntil);
  } catch {
    return;
  }
}

export function startGpsTrace(accessToken: () => Promise<string | null>, until = 0) {
  try {
    if (!developmentTab()) return;
    if (!Number.isFinite(until) || until <= Date.now()) return;
    const id = crypto.randomUUID();
    let sequence = 0;
    const emit = (stage: string, data: object) => {
      if (Date.now() >= until || !developmentTab()) return;
      const body = { id, stage, timestamp: Date.now(), sequence: ++sequence, ...data };
      void Promise.resolve().then(accessToken).then(token => {
        if (token) return apiRequest('/customers/me/places/gps-trace', { method: 'POST', accessToken: token, body });
      }).catch(() => undefined);
    };
    let pending: ReturnType<typeof setTimeout> | undefined;
    let original: Pick<StopDraft, 'address' | 'latitude' | 'longitude'> | undefined;
    return {
      get id() { return Date.now() < until ? id : undefined; },
      emit,
      fix(stage: 'reading' | 'selected', position: GeolocationPosition) {
        const { latitude, longitude, accuracy } = position.coords;
        emit(stage, { latitude, longitude, accuracy, timestamp: position.timestamp });
      },
      correction(before: StopDraft, patch: Partial<StopDraft>) {
        original ??= { address: before.address, latitude: before.latitude, longitude: before.longitude };
        const { address: previousAddress, latitude: previousLatitude, longitude: previousLongitude } = original;
        const { address, latitude, longitude, coordinateSource: source } = { ...before, ...patch };
        clearTimeout(pending);
        pending = setTimeout(() => {
          original = undefined;
          emit('correction', { previousAddress, previousLatitude, previousLongitude, address, latitude, longitude, source });
        }, 400);
      },
    };
  } catch {
    return;
  }
}

export type PickupTrace = ReturnType<typeof startGpsTrace>;
