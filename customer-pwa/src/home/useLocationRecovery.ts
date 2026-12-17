import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { readBrowserLocation } from './browserLocation';
import {
  moreLocationRowVisible,
  observeGeolocationPermission,
  readGeolocationPermission,
  readLocationAccess,
  recoverLocation,
  subscribeLocationAccess,
  shouldVerifyLocationRecovery,
  type GeolocationPermission,
  type LocationRecoveryGuide,
} from './locationNotice';
import type { DeviceLocation } from './nearby';

/** A single recovery flow for Home and More, with no automatic settings sheet. */
export function useLocationRecovery(onLocation?: (location: DeviceLocation) => void) {
  const supported = typeof navigator !== 'undefined' && !!navigator.geolocation;
  const access = useSyncExternalStore(subscribeLocationAccess, readLocationAccess);
  const [permission, setPermission] = useState<GeolocationPermission | null>(null);
  const [busy, setBusy] = useState(false);
  const [guide, setGuide] = useState<LocationRecoveryGuide | null>(null);
  const active = useRef(false);
  const inFlight = useRef(false);
  const awaitingSettings = useRef(false);
  const leftForSettings = useRef(false);
  const previousPermission = useRef<GeolocationPermission | null>(null);
  const onLocationRef = useRef(onLocation);
  onLocationRef.current = onLocation;

  const start = useCallback(async (deliberate: boolean) => {
    if (!supported || inFlight.current) return;
    inFlight.current = true;
    awaitingSettings.current = false;
    leftForSettings.current = false;
    setBusy(true);
    setGuide(null);
    try {
      // No await before recoverLocation: browsers can start the request from the click.
      const result = await recoverLocation(
        () => readGeolocationPermission(navigator.permissions),
        () => readBrowserLocation(0),
      );
      if (!active.current) return;
      previousPermission.current = result.permission;
      setPermission(result.permission);
      onLocationRef.current?.(result.location);
      if (deliberate && result.guide) {
        awaitingSettings.current = true;
        setGuide(result.guide);
      }
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(false);
    }
  }, [supported]);

  useEffect(() => {
    if (!supported) return undefined;
    active.current = true;
    const stop = observeGeolocationPermission(navigator.permissions, (next) => {
      const previous = previousPermission.current;
      previousPermission.current = next;
      setPermission(next);
      // A deliberate settings visit can be followed by one silent verification.
      // Do this even if a site grant has already made the More row disappear.
      if (shouldVerifyLocationRecovery({
        permission: next,
        previous,
        awaitingSettings: awaitingSettings.current,
        leftForSettings: leftForSettings.current,
        inFlight: inFlight.current,
        visible: document.visibilityState === 'visible',
      })) void start(false);
    }, (refresh) => {
      const onLeave = () => {
        if (awaitingSettings.current) leftForSettings.current = true;
      };
      const onVisible = () => {
        if (document.visibilityState === 'visible') refresh();
        else onLeave();
      };
      document.addEventListener('visibilitychange', onVisible);
      window.addEventListener('focus', onVisible);
      window.addEventListener('blur', onLeave);
      return () => {
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('focus', onVisible);
        window.removeEventListener('blur', onLeave);
      };
    });
    return () => {
      active.current = false;
      stop();
    };
  }, [supported, start]);

  return {
    visible: supported && moreLocationRowVisible(permission, access),
    busy,
    guide,
    enable: () => { void start(true); },
    dismissGuide: () => setGuide(null),
  };
}
