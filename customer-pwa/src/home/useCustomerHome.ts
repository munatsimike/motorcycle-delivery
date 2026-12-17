import { useCallback, useEffect, useRef, useState } from 'react';
import { isDiscardedRequest } from '../api/client';
import { HOME_REFRESH_MS, attachForegroundPoll, browserPollEvents } from '../app/foregroundPoll';
import { useSession } from '../auth/sessionContext';
import { mapsBrowserKey } from '../config/env';
import { sameMapPoint } from './camera';
import { readBrowserLocation } from './browserLocation';
import { readGeolocationPermission, requestHomeLocation } from './locationNotice';
import { preloadMapMotorcycles } from './directionalMotorcycles';
import { createHomeMap, loadGoogleMaps, type HomeMap } from './googleMap';
import { fetchNearbyRiders } from './nearbyApi';
import {
  isNearbyRiderPointExpired,
  NEARBY_MARKER_PRUNE_MS,
  closestNearbyMarkers,
  nextNearbyMarkers,
  type DeviceLocation,
  type NearbyAvailability,
  type NearbyMarker,
} from './nearby';
import type { MapPoint } from './camera';

const POLL_MAX_AGE_MS = 15_000;

export function useCustomerHome(mapElement: HTMLDivElement | null, cardHeight: number) {
  const { accessToken } = useSession();
  const [availability, setAvailability] = useState<NearbyAvailability>({ status: 'loading' });
  const [locationRequestPending, setLocationRequestPending] = useState(false);
  const [customer, setCustomer] = useState<MapPoint | null>(null);
  const [points, setPoints] = useState<readonly NearbyMarker[]>([]);
  const [mapProblem, setMapProblem] = useState<string | null>(null);
  const mapRef = useRef<HomeMap | null>(null);
  const pointsRef = useRef<readonly NearbyMarker[]>([]);
  const customerRef = useRef<MapPoint | null>(null);
  const cardRef = useRef(cardHeight);
  const recenterPending = useRef(false);
  const blockLocation = useRef(false);
  const refreshing = useRef(false);
  const request = useRef(0);
  const readAbort = useRef<AbortController | null>(null);
  customerRef.current = customer;
  cardRef.current = cardHeight;

  const publish = useCallback((shown: readonly NearbyMarker[], next: NearbyAvailability) => {
    pointsRef.current = shown;
    setPoints(shown);
    setAvailability(next);
  }, []);

  const frameLocation = useCallback((map: HomeMap, location: MapPoint | null, height: number) => {
    if (recenterPending.current && location && height > 0) {
      recenterPending.current = false;
      map.recenter(location, height);
      return;
    }
    map.tryInitialFrame(location, height);
  }, []);

  useEffect(() => {
    if (!mapElement) return undefined;
    const key = mapsBrowserKey();
    if (!key) {
      setMapProblem('Map is unavailable');
      return undefined;
    }
    preloadMapMotorcycles();
    let cancelled = false;
    let created: HomeMap | null = null;
    loadGoogleMaps(key).then((loaded) => {
      if (cancelled) return loaded;
      created = createHomeMap(mapElement, () => {
        if (!cancelled) setMapProblem('Map is unavailable');
      });
      mapRef.current = created;
      created.showMarkers(closestNearbyMarkers(pointsRef.current, customerRef.current));
      frameLocation(created, customerRef.current, cardRef.current);
      return loaded;
    }).catch(() => {
      if (!cancelled) setMapProblem('Map is unavailable');
    });
    return () => {
      cancelled = true;
      created?.destroy();
      if (mapRef.current === created) mapRef.current = null;
    };
  }, [frameLocation, mapElement]);

  useEffect(() => {
    mapRef.current?.showMarkers(closestNearbyMarkers(points, customer));
  }, [customer, points]);

  useEffect(() => {
    if (mapRef.current) frameLocation(mapRef.current, customer, cardHeight);
  }, [cardHeight, customer, frameLocation]);

  const refresh = useCallback(async (mode: 'poll' | 'retry', recovered?: DeviceLocation) => {
    if (mode === 'poll' && blockLocation.current) return;
    if (refreshing.current) return;
    refreshing.current = true;
    const current = ++request.current;
    const retainMarkers = () => nextNearbyMarkers(pointsRef.current, { status: 'failed' }, new Date());
    try {
      setLocationRequestPending(true);
      const location = recovered ?? await requestHomeLocation(
        mode,
        () => readGeolocationPermission(typeof navigator === 'undefined' ? undefined : navigator.permissions),
        () => readBrowserLocation(mode === 'retry' ? 0 : POLL_MAX_AGE_MS),
      );
      if (request.current !== current) return;
      if (location.status !== 'ready') {
        recenterPending.current = false;
        blockLocation.current = pausesLocation(location);
        setCustomer((previous) => (sameMapPoint(previous, null) ? previous : null));
        const shown = nextNearbyMarkers(pointsRef.current, { status: 'failed' }, new Date());
        publish(shown, location);
        return;
      }
      blockLocation.current = false;
      const point = { latitude: location.latitude, longitude: location.longitude };
      setCustomer((previous) => (sameMapPoint(previous, point) ? previous : point));
      let token: string | null;
      try {
        token = await accessToken();
      } catch (error) {
        if (request.current !== current || isDiscardedRequest(error)) return;
        publish(retainMarkers(), { status: 'check-failed', message: messageFrom(error) });
        return;
      }
      if (request.current !== current) return;
      if (!token) {
        publish(retainMarkers(), { status: 'check-failed', message: 'Rider availability is unavailable.' });
        return;
      }
      const controller = new AbortController();
      readAbort.current = controller;
      try {
        const nearby = await fetchNearbyRiders(token, point.latitude, point.longitude, controller.signal);
        if (request.current !== current || controller.signal.aborted) return;
        const shown = nextNearbyMarkers(pointsRef.current, { status: 'ready', points: nearby.points }, new Date());
        publish(shown, { status: 'ready', count: shown.length });
      } catch (error) {
        if (request.current !== current || isDiscardedRequest(error)) return;
        publish(retainMarkers(), { status: 'check-failed', message: messageFrom(error) });
      }
    } finally {
      refreshing.current = false;
      setLocationRequestPending(false);
    }
  }, [accessToken, publish]);

  useEffect(() => {
    const stopPolling = attachForegroundPoll({
      intervalMs: HOME_REFRESH_MS,
      refresh: () => { void refresh('poll'); },
      visible: () => document.visibilityState === 'visible',
      clock: window,
      listen: browserPollEvents,
    });
    return () => {
      request.current += 1;
      readAbort.current?.abort();
      stopPolling();
    };
  }, [refresh]);

  useEffect(() => {
    if (points.length === 0) return undefined;
    const timer = window.setInterval(() => {
      const now = new Date();
      const next = pointsRef.current.filter((point) => !isNearbyRiderPointExpired(point, now));
      if (next.length === pointsRef.current.length) return;
      pointsRef.current = next;
      setPoints(next);
      setAvailability((state) => (state.status === 'ready' ? { status: 'ready', count: next.length } : state));
    }, NEARBY_MARKER_PRUNE_MS);
    return () => window.clearInterval(timer);
  }, [points.length]);

  const retry = useCallback(() => {
    blockLocation.current = false;
    void refresh('retry');
  }, [refresh]);

  const applyRecoveredLocation = useCallback((location: DeviceLocation) => {
    blockLocation.current = false;
    void refresh('retry', location);
  }, [refresh]);

  const recenter = useCallback(() => {
    recenterPending.current = true;
    if (customer && mapRef.current) {
      frameLocation(mapRef.current, customer, cardHeight);
    } else if (!customer) {
      retry();
    }
  }, [cardHeight, customer, frameLocation, retry]);

  return { availability, customer, mapProblem, locationRequestPending, retry, recenter, applyRecoveredLocation };
}

function pausesLocation(location: DeviceLocation): boolean {
  return location.status === 'permission-denied' || location.status === 'services-off';
}

function messageFrom(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return 'Check your connection and try again.';
}
