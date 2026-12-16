import { isValidMapPoint, type MapPoint } from './camera.ts';

export type GeolocationPermission = 'granted' | 'prompt' | 'denied' | 'unknown';

export type LocationDisabledStatus = 'services-off' | 'permission-denied';

export type LocationEnableAction =
  | { type: 'request' }
  | { type: 'settings'; url: string };

let dismissedForSession = false;

export function locationIsDisabled(status: string): status is LocationDisabledStatus {
  return status === 'services-off' || status === 'permission-denied';
}

/** Visible once while location is off. Dismiss lasts for this page session, not across reloads. */
export function homeLocationNoticeVisible(status: string): boolean {
  return !dismissedForSession && locationIsDisabled(status);
}

export function locationNoticeWasDismissed(): boolean {
  return dismissedForSession;
}

export function dismissLocationNotice(): void {
  dismissedForSession = true;
}

export function resetLocationNoticeForTests(): void {
  dismissedForSession = false;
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

/** The recenter control follows a valid customer fix, including when no riders are nearby. */
export function showHomeRecenter(customer: MapPoint | null): boolean {
  return isValidMapPoint(customer);
}
