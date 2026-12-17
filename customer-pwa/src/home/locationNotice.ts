import type { DeviceLocation } from './nearby.ts';

export type GeolocationPermission = 'granted' | 'prompt' | 'denied' | 'unknown';

export type LocationDisabledStatus = 'services-off' | 'permission-denied';

export type LocationEnableAction =
  | { type: 'request' }
  | { type: 'settings'; url: string };

let dismissedForSession = false;
let refusedForSession = false;
let locationRequest: Promise<DeviceLocation> | null = null;

export function locationIsDisabled(status: string): status is LocationDisabledStatus {
  return status === 'services-off' || status === 'permission-denied';
}

/** The native prompt takes priority. A refusal or dismissal lasts until the next app session. */
export function homeLocationNoticeVisible(status: string, requestPending = false): boolean {
  return !requestPending && !locationRequest && !dismissedForSession && !refusedForSession && locationIsDisabled(status);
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
    if (mode === 'poll' && (permission === 'denied' || (refusedForSession && permission !== 'granted'))) {
      return { status: 'permission-denied', canAskAgain: false };
    }
    const result = await readLocation();
    // Permission denial is the browser's signal for both refusal and prompt dismissal.
    if (result.status === 'permission-denied') refusedForSession = true;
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
  locationRequest = null;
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

/** The recenter control stays available whenever the map can be shown, including with no riders nearby. */
export function showHomeRecenter(mapAvailable: boolean): boolean {
  return mapAvailable;
}
