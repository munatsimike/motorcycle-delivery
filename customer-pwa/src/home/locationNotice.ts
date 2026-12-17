import type { DeviceLocation } from './nearby.ts';

export type GeolocationPermission = 'granted' | 'prompt' | 'denied' | 'unknown';

export type LocationDisabledStatus = 'services-off' | 'permission-denied';

export type LocationEnableAction =
  | { type: 'request' }
  | { type: 'settings'; url: string };

let dismissedForSession = false;
let refusedForSession = false;
let automaticRequestHeld = false;
let locationRequest: Promise<DeviceLocation> | null = null;

// Keep only the outcome, never coordinates, for the More recovery entry.
export type LocationAccess = { status: DeviceLocation['status']; permission: GeolocationPermission };
let lastLocationAccess: LocationAccess | null = null;
const locationAccessListeners = new Set<() => void>();

export function readLocationAccess(): LocationAccess | null {
  return lastLocationAccess;
}

export function subscribeLocationAccess(listener: () => void): () => void {
  locationAccessListeners.add(listener);
  return () => { locationAccessListeners.delete(listener); };
}

function recordLocationAccess(status: DeviceLocation['status'], permission: GeolocationPermission): void {
  if (lastLocationAccess?.status === status && lastLocationAccess.permission === permission) return;
  lastLocationAccess = { status, permission };
  for (const listener of locationAccessListeners) listener();
}

/** More is a deliberate recovery path and is independent of the Home notice's session hold. */
export function moreLocationRowVisible(permission: GeolocationPermission | null, access: LocationAccess | null): boolean {
  if (permission === 'denied' || permission === 'prompt') return true;
  if (access?.status === 'services-off') return true;
  if (permission === 'granted') {
    // A site grant does not necessarily mean the operating system grants the browser access.
    return access?.status === 'permission-denied' && access.permission === 'granted';
  }
  if (access?.status === 'ready') return false;
  return access?.status === 'permission-denied' || permission === 'unknown';
}

export type LocationRecoveryGuide = 'services' | 'permissions';

/** Do not immediately show another prompt after a new native refusal. */
export function moreLocationRecoveryGuide(before: GeolocationPermission, result: DeviceLocation['status']): LocationRecoveryGuide | null {
  if (result === 'services-off') return 'services';
  if (result === 'permission-denied' && before !== 'prompt') return 'permissions';
  return null;
}

export function locationIsDisabled(status: string): status is LocationDisabledStatus {
  return status === 'services-off' || status === 'permission-denied';
}

/** Manual opening bypasses only the session hold; the native prompt always takes priority. */
export function homeLocationNoticeVisible(status: string, requestPending = false, manuallyOpened = false): boolean {
  return !requestPending && !locationRequest && locationIsDisabled(status)
    && (manuallyOpened || (!dismissedForSession && !refusedForSession));
}

/**
 * Chrome does not expose whether its native prompt is on screen. Keep the notice
 * hidden for the entire browser location request, including permission preflight.
 * Share an outstanding request across home remounts instead of prompting twice.
 */
export function requestHomeLocation(
  mode: 'poll' | 'retry',
  readPermission: () => Promise<GeolocationPermission>,
  readLocation: () => Promise<DeviceLocation>,
): Promise<DeviceLocation> {
  if (locationRequest) return locationRequest;
  const pending = (async (): Promise<DeviceLocation> => {
    const permission = await readPermission();
    // A previously blocked permission needs our recovery notice, not an automatic prompt.
    // After a refusal, only explicit retries (or already granted permission) can read again.
    if (mode === 'poll' && (permission === 'denied' || (automaticRequestHeld && permission !== 'granted'))) {
      recordLocationAccess('permission-denied', permission);
      return { status: 'permission-denied', canAskAgain: false };
    }
    const result = await readLocation();
    // Permission denial is the browser's signal for both refusal and prompt dismissal.
    if (result.status === 'permission-denied') {
      refusedForSession = true;
      automaticRequestHeld = true;
    } else if (result.status === 'ready') {
      // A deliberate successful recovery can resume reads even without the Permissions API.
      // Keep the separate Home reminder hold for the rest of the session.
      automaticRequestHeld = false;
    }
    recordLocationAccess(result.status, permission);
    return result;
  })().finally(() => {
    if (locationRequest === pending) locationRequest = null;
  });
  locationRequest = pending;
  return pending;
}

export function locationNoticeWasDismissed(): boolean {
  return dismissedForSession;
}

export function dismissLocationNotice(): void {
  dismissedForSession = true;
}

export function resetLocationNoticeForTests(): void {
  dismissedForSession = false;
  refusedForSession = false;
  automaticRequestHeld = false;
  locationRequest = null;
  lastLocationAccess = null;
}

/** A prompt can be requested again. A block or switched-off service goes to settings. */
export function locationEnableChoice(permission: GeolocationPermission, status: LocationDisabledStatus): 'request' | 'settings' {
  if (status === 'services-off' || permission === 'denied') return 'settings';
  return 'request';
}

/** Android can open the system location screen. Other browsers have no safe settings URL. */
export function locationSettingsUrl(userAgent: string, status: LocationDisabledStatus): string | null {
  if (!/Android/i.test(userAgent) || status !== 'services-off') return null;
  return 'intent://settings#Intent;scheme=android.settings;action=android.settings.LOCATION_SOURCE_SETTINGS;end';
}

/** Retry while the browser can still prompt. Open settings when location is blocked and a URL exists. */
export function locationEnableAction(
  permission: GeolocationPermission,
  status: LocationDisabledStatus,
  userAgent: string,
): LocationEnableAction {
  if (locationEnableChoice(permission, status) === 'settings') {
    const url = locationSettingsUrl(userAgent, status);
    if (url) return { type: 'settings', url };
  }
  return { type: 'request' };
}

export async function readGeolocationPermission(
  permissions: { query?: (descriptor: { name: 'geolocation' }) => Promise<{ state: string }> } | undefined,
): Promise<GeolocationPermission> {
  if (!permissions?.query) return 'unknown';
  try {
    const status = await permissions.query({ name: 'geolocation' });
    if (status.state === 'granted' || status.state === 'prompt' || status.state === 'denied') return status.state;
  } catch {
    return 'unknown';
  }
  return 'unknown';
}

type PermissionObservation = { state: string } & Partial<Pick<PermissionStatus, 'addEventListener' | 'removeEventListener'>>;

/** Observe site permission changes without ever asking for coordinates or triggering a prompt. */
export function observeGeolocationPermission(
  permissions: { query?: (descriptor: { name: 'geolocation' }) => Promise<PermissionObservation> } | undefined,
  publish: (permission: GeolocationPermission) => void,
  listenForReturn: (refresh: () => void) => () => void,
): () => void {
  let active = true;
  let revision = 0;
  let observed: PermissionObservation | null = null;
  const changed = () => {
    if (active && observed) publish(geolocationPermissionState(observed.state));
  };
  const refresh = async () => {
    const current = ++revision;
    let next: PermissionObservation | null = null;
    try {
      next = await permissions?.query?.({ name: 'geolocation' }) ?? null;
    } catch { /* Older browsers may not implement the Permissions API. */ }
    if (!active || current !== revision) return;
    if (observed !== next) {
      observed?.removeEventListener?.('change', changed);
      observed = next;
      observed?.addEventListener?.('change', changed);
    }
    publish(geolocationPermissionState(observed?.state));
  };
  const stop = listenForReturn(() => { void refresh(); });
  void refresh();
  return () => {
    active = false;
    stop();
    observed?.removeEventListener?.('change', changed);
  };
}

function geolocationPermissionState(state: string | undefined): GeolocationPermission {
  return state === 'granted' || state === 'prompt' || state === 'denied' ? state : 'unknown';
}

/** The recenter control stays available whenever the map can be shown, including with no riders nearby. */
export function showHomeRecenter(mapAvailable: boolean): boolean {
  return mapAvailable;
}
