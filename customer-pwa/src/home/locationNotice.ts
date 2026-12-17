import type { DeviceLocation } from './nearby.ts';

export type GeolocationPermission = 'granted' | 'prompt' | 'denied' | 'unknown';

export type LocationDisabledStatus = 'services-off' | 'permission-denied';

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

export type LocationRecoveryGuide = 'services' | 'permissions' | 'unavailable';

/** Only deliberate recovery actions use a guide; automatic Home reads never do. */
export function locationRecoveryGuide(result: DeviceLocation['status']): LocationRecoveryGuide | null {
  if (result === 'services-off') return 'services';
  if (result === 'permission-denied') return 'permissions';
  if (result === 'position-unavailable') return 'unavailable';
  return null;
}

export function locationRecoverySteps(guide: LocationRecoveryGuide, userAgent: string, hostname: string): string[] {
  const androidChrome = /Android/i.test(userAgent) && /Chrome\//i.test(userAgent) && !/SamsungBrowser|EdgA|OPR\//i.test(userAgent);
  const permissions = androidChrome ? [
    `In Chrome, go to Settings → Site settings → Location. Find ${hostname || 'Riders'} and allow location.`,
    'In your phone settings, go to Apps → Chrome → Permissions and allow Location.',
  ] : [
    'Allow location for Riders in your browser’s site settings.',
    'Allow your browser to use location in your device settings.',
  ];
  return [
    ...(guide === 'permissions' ? permissions : []),
    'Turn on location in your device settings.',
    ...(guide === 'unavailable' ? ['Move somewhere with a clearer signal if needed.'] : []),
    'Return to Riders and try again.',
  ];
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
    let permission: GeolocationPermission;
    let result: DeviceLocation;
    if (mode === 'retry') {
      // Start geolocation during the user's click, not after an asynchronous permission check.
      [permission, result] = await Promise.all([readPermission(), readLocation()]);
    } else {
      permission = await readPermission();
      // A previously blocked permission needs our recovery notice, not an automatic prompt.
      if (permission === 'denied' || (automaticRequestHeld && permission !== 'granted')) {
        recordLocationAccess('permission-denied', permission);
        return { status: 'permission-denied', canAskAgain: false };
      }
      result = await readLocation();
    }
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

/**
 * Both Enable location entry points use the same explicit request and fallback.
 * A site can ask for access but cannot change a browser or OS permission itself.
 */
export async function recoverLocation(
  readPermission: () => Promise<GeolocationPermission>,
  readLocation: () => Promise<DeviceLocation>,
): Promise<{ location: DeviceLocation; permission: GeolocationPermission; guide: LocationRecoveryGuide | null }> {
  let location: DeviceLocation;
  try {
    location = await requestHomeLocation('retry', readPermission, readLocation);
  } catch {
    location = { status: 'position-unavailable' };
  }
  const permission = await readPermission();
  // Some browser/OS combinations report an unavailable fix instead of a permission error.
  // If the site is actually blocked, the useful recovery is permissions, not signal troubleshooting.
  if (location.status === 'position-unavailable' && permission === 'denied') {
    location = { status: 'permission-denied', canAskAgain: false };
    refusedForSession = true;
    automaticRequestHeld = true;
  }
  const effective = location.status === 'ready' ? 'granted' : permission;
  recordLocationAccess(location.status, effective);
  const guide = location.status !== 'ready' && permission === 'denied' ? 'permissions' : locationRecoveryGuide(location.status);
  return { location, permission: effective, guide };
}

/** Verify at most once after deliberately leaving for settings or a permission grant. */
export function shouldVerifyLocationRecovery(input: {
  permission: GeolocationPermission;
  previous: GeolocationPermission | null;
  awaitingSettings: boolean;
  leftForSettings: boolean;
  inFlight: boolean;
  visible: boolean;
}): boolean {
  return input.permission === 'granted' && input.awaitingSettings && !input.inFlight && input.visible
    && (input.leftForSettings || (input.previous !== null && input.previous !== 'granted'));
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
