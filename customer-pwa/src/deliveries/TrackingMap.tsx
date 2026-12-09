import { useEffect, useRef } from "react";
import { CrosshairIcon } from "../components/CrosshairIcon";
import { mapsBrowserKey } from "../config/env";
import { zoomForSpan } from "../home/camera";
import { createHomeMarkerOverlay, type OverlayConstructor } from "../home/homeMarkerOverlay";
import type { RiderMapMarker } from "../home/homeMarkers";
import { DIRECTIONAL_MOTORCYCLE_ICONS, directionalMotorcycleUrl, preloadMapMotorcycles } from "../home/directionalMotorcycles";
import { squareMotorcycleMarkerIcon } from "../home/motorcycleMarker";
import { motorcycleDirection, type MotorcycleDirection } from "./motorcycleDirection";
import { loadGoogleMaps } from "../home/googleMap";
import { interpolateLiveCamera, liveTrackingCamera, liveTrackingViewport } from "./liveTrackingCamera";
import {
  SEARCH_PULSE_FRAME_MS,
  SEARCH_PULSE_MS,
  searchPulseRings,
} from "./searchPulse";
import {
  advanceMotorcycleHeading,
  offersFrameHolds,
  offersMapCamera,
  showsTrackingRoute,
  stopMarkerIconKey,
  trackingRouteKey,
  trackingCameraRegion,
  trackingCameraShouldMove,
  trackingFrameHolds,
  ARRIVAL_MAX_ZOOM,
  capTrackingCameraZoom,
  keepArrivalCamera,
  trackingMapCreation,
  trackingRouteCamera,
  PICKUP_ARRIVED_TAG,
  TRACKING_MAP_HEIGHT,
  TRACKING_MARKER_CLEARANCE,
  TRACKING_SHEET_OVERLAP,
  TRACKING_TAG_CLEARANCE,
  TRACKING_TOP_CHROME,
  TRACKING_ZOOM_DELTA,
  MAP_AREA_RADIUS_METRES,
  mapAreaBounds,
  type MotorcycleHeading,
  type OffersMapFrame,
  type RoutePoint,
} from "./tracking";
import { bindMapTheme } from "../theme/mapStyle";

/** 72% of the previous 90px marker, matching the rider app. Rounded to 65px when drawn. */
const TRACKING_MOTORCYCLE_WIDTH = 64.8;
const EMPTY_ROUTE: RoutePoint[] = [];
const LIVE_CAMERA_DURATION_MS = 280;
type MapFrame = OffersMapFrame & { zoom?: number };

type Listener = { remove: () => void };
type Marker = {
  setMap: (map: object | null) => void;
  setPosition: (position: { lat: number; lng: number }) => void;
  setIcon: (icon: unknown) => void;
  setTitle: (title: string) => void;
  setOptions: (options: { rotation?: number }) => void;
};
type RiderMarkerPoint = RoutePoint & { bearingDegrees?: number | null };
type Polyline = {
  setMap: (map: object | null) => void;
  setPath: (path: { lat: number; lng: number }[]) => void;
};
type Circle = {
  setMap: (map: object | null) => void;
  setCenter: (position: { lat: number; lng: number }) => void;
  setRadius: (radius: number) => void;
  setOptions: (options: Record<string, unknown>) => void;
};
type GoogleMap = {
  setCenter: (position: { lat: number; lng: number }) => void;
  setZoom: (zoom: number) => void;
  getZoom: () => number | undefined;
  getCenter: () => { lat: () => number; lng: () => number } | undefined;
  moveCamera: (options: { center: { lat: number; lng: number }; zoom: number }) => void;
  setOptions: (options: Record<string, unknown>) => void;
};
type Maps = {
  Map: new (
    element: HTMLElement,
    options: Record<string, unknown>,
  ) => GoogleMap;
  Marker: new (options: Record<string, unknown>) => Marker;
  OverlayView: OverlayConstructor;
  Polyline: new (options: Record<string, unknown>) => Polyline;
  Circle: new (options: Record<string, unknown>) => Circle;
  Size: new (width: number, height: number) => unknown;
  Point: new (x: number, y: number) => unknown;
  event: {
    addListener: (
      instance: object,
      name: string,
      handler: () => void,
    ) => Listener;
    clearInstanceListeners: (instance: object) => void;
  };
};

export function TrackingMap({
  deliveryId,
  live,
  rider,
  stop,
  activeDestination = stop,
  headingToDropoff,
  line,
  estimatedLine = EMPTY_ROUTE,
  hideRoute = false,
  summary,
  offerMarkers = [],
  pickup = null,
  interactive = true,
  stroke = "#17211D",
  deliveredCallout = null,
  neighborhood = false,
  pickupLabel = null,
  areaStops = null,
}: {
  deliveryId: string;
  live: boolean;
  rider: RiderMarkerPoint | null;
  stop: RoutePoint | null;
  activeDestination?: RoutePoint | null;
  headingToDropoff: boolean;
  line: RoutePoint[];
  estimatedLine?: RoutePoint[];
  hideRoute?: boolean;
  summary: string | null;
  offerMarkers?: RiderMapMarker[];
  pickup?: RoutePoint | null;
  interactive?: boolean;
  stroke?: string;
  deliveredCallout?: DeliveredCallout | null;
  neighborhood?: boolean;
  pickupLabel?: string | null;
  areaStops?: { pickupAreaLabel: string | null; dropoffAreaLabel: string | null } | null;
}) {
  const node = useRef<HTMLDivElement | null>(null);
  const areaLegend = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<GoogleMap | null>(null);
  const mapsRef = useRef<Maps | null>(null);
  const riderMarkerRef = useRef<Marker | null>(null);
  const stopMarkerRef = useRef<Marker | null>(null);
  const stopIconKey = useRef<string | null>(null);
  const lineRef = useRef<Polyline | null>(null);
  const estimatedLineRef = useRef<Polyline | null>(null);
  const gestured = useRef(false);
  const programmatic = useRef(false);
  const cameraAnimation = useRef<number | null>(null);
  const fractionalZoom = useRef(false);
  const offerOverlay = useRef<ReturnType<typeof createHomeMarkerOverlay> | null>(null);
  const pulseCircles = useRef<Circle[]>([]);
  const pickupAreaCircle = useRef<Circle | null>(null);
  const dropoffAreaCircle = useRef<Circle | null>(null);
  const pulseTimer = useRef<number | null>(null);
  const pulseStarted = useRef(0);
  const pulseElapsed = useRef(0);
  const pausePulseRef = useRef<() => void>(() => undefined);
  const syncPulseRef = useRef<() => void>(() => undefined);
  const pickupMarker = useRef<Marker | null>(null);
  const labelMarker = useRef<Marker | null>(null);
  const deliveredMarker = useRef<Marker | null>(null);
  const headingTrack = useRef<MotorcycleHeading>({
    heading: null,
    anchor: null,
  });
  const directionRef = useRef<MotorcycleDirection | null>(null);
  const motorcycleIconUrl = useRef<string | null>(null);
  const labelText = useRef<string | null>(null);
  const heldOffers = useRef<{
    width: number;
    height: number;
    frame: OffersMapFrame;
  } | null>(null);
  const heldRoute = useRef<{
    width: number;
    height: number;
    bottom: number;
    frame: MapFrame;
  } | null>(null);
  const framedIdentity = useRef("");
  const props = useRef({
    deliveryId,
    live,
    rider,
    stop,
    activeDestination,
    headingToDropoff,
    line,
    estimatedLine,
    hideRoute,
    summary,
    offerMarkers,
    pickup,
    interactive,
    stroke,
    deliveredCallout,
    neighborhood,
    pickupLabel,
    areaStops,
  });
  props.current = {
    deliveryId,
    live,
    rider,
    stop,
    activeDestination,
    headingToDropoff,
    line,
    estimatedLine,
    hideRoute,
    summary,
    offerMarkers,
    pickup,
    interactive,
    stroke,
    deliveredCallout,
    neighborhood,
    pickupLabel,
    areaStops,
  };
  const markerKey = offerMarkers
    .map(
      (point) =>
        `${point.id}:${point.latitude}:${point.longitude}:${point.expiresAt}:${point.pickupEtaSeconds}`,
    )
    .join("|");
  const routeKey = trackingRouteKey(line);
  const estimatedRouteKey = trackingRouteKey(estimatedLine);
  const stopKey = live && activeDestination ? JSON.stringify(activeDestination)
    : areaStops ? JSON.stringify([pickup, stop, areaStops.pickupAreaLabel, areaStops.dropoffAreaLabel])
    : stop ? `${stop.latitude.toFixed(5)}:${stop.longitude.toFixed(5)}` : "";
  const riderShown = rider !== null;
  const tagShown = Boolean(live && rider && summary);
  const stopKeyRef = useRef(stopKey);
  const frameRef = useRef(frame);
  const drawRef = useRef(draw);
  const zoomForFrameRef = useRef(zoomForFrame);
  const rememberOffersRef = useRef<(frame: OffersMapFrame) => void>(() => undefined);
  const rememberRouteRef = useRef<(frame: MapFrame) => void>(() => undefined);
  const applyCameraRef = useRef<(next: MapFrame, animate?: boolean) => void>(() => undefined);
  const liveFrameRef = useRef(liveFrame);
  const followsActiveRouteRef = useRef<() => boolean>(() => false);
  const measuredMapRef = useRef<() => { width: number; height: number } | null>(() => null);
  const sheetOverlapRef = useRef<() => number>(() => 0);
  const activeRoutePointsRef = useRef<() => RoutePoint[]>(() => []);
  const cameraOptionsRef = useRef<() => { includeRider: boolean; includeTag: boolean }>(() => ({ includeRider: false, includeTag: false }));
  const stopSearchPulseRef = useRef<() => void>(() => undefined);
  frameRef.current = frame;
  liveFrameRef.current = liveFrame;
  drawRef.current = draw;

  useEffect(() => {
    const element = node.current;
    const key = mapsBrowserKey();
    if (!element || !key) return undefined;
    preloadMapMotorcycles();
    let cancelled = false;
    const listeners: Listener[] = [];
    loadGoogleMaps(key)
      .then(() => {
        if (trackingMapCreation(mapRef.current !== null, cancelled) !== 'create' || !node.current) return;
        const maps = (window as Window & { google?: { maps?: Maps } }).google
          ?.maps;
        if (!maps) return;
        mapsRef.current = maps;
        const initial = frameRef.current();
        fractionalZoom.current = initial.zoom !== undefined;
        const map = new maps.Map(node.current, {
          center: { lat: initial.latitude, lng: initial.longitude },
          zoom: zoomForFrameRef.current(initial),
          ...(fractionalZoom.current ? { isFractionalZoomEnabled: true } : {}),
          disableDefaultUI: true,
          clickableIcons: false,
          gestureHandling: props.current.interactive ? "greedy" : "none",
          backgroundColor: "#e7eeea",
        });
        mapRef.current = map;
        if (props.current.neighborhood || props.current.areaStops) {
          offerOverlay.current = createHomeMarkerOverlay(maps.OverlayView, map, directionalMotorcycleUrl);
          listeners.push(maps.event.addListener(map, "click", () => offerOverlay.current?.closeDetails()));
          listeners.push(maps.event.addListener(map, "idle", () => {
            const current = props.current;
            offerOverlay.current?.update(current.offerMarkers, offerMapAnchor());
          }));
        }
        const releaseTheme = bindMapTheme(map);
        listeners.push({ remove: releaseTheme });
        const themeObserver = new MutationObserver(() => drawRef.current());
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["data-theme"],
        });
        listeners.push({ remove: () => themeObserver.disconnect() });
        listeners.push(
          maps.event.addListener(map, "dragstart", () => {
            gestured.current = true;
            cancelCameraAnimation();
            offerOverlay.current?.closeDetails();
          }),
          maps.event.addListener(map, "zoom_changed", () => {
            if (!programmatic.current) {
              gestured.current = true;
              cancelCameraAnimation();
            }
          }),
        );
        rememberOffersRef.current(initial);
        rememberRouteRef.current(initial);
        const resize = new ResizeObserver((entries) => {
          if (!mapRef.current || gestured.current) return;
          const current = props.current;
          if (current.deliveredCallout) {
            if (!entries.some(({ target }) => target === element)) return;
            applyCameraRef.current(frameRef.current());
            drawRef.current();
            return;
          }
          const previous = heldRoute.current?.frame;
          const liveTarget = liveFrameRef.current(previous);
          if (liveTarget) {
            if (liveTarget !== previous) applyCameraRef.current(liveTarget);
            return;
          }
          if (!current.neighborhood && !followsActiveRouteRef.current()) return;
          const size = measuredMapRef.current();
          if (!size) return;
          const held = current.neighborhood ? heldOffers.current : heldRoute.current;
          if (
            held &&
            Math.abs(size.width - held.width) < 8 &&
            Math.abs(size.height - held.height) < 8
          )
            return;
          applyCameraRef.current(frameRef.current());
          drawRef.current();
        });
        resize.observe(element);
        const track = element.closest(".track");
        const sheet = track?.querySelector(".track-sheet");
        if (track) resize.observe(track);
        if (sheet) resize.observe(sheet);
        listeners.push({ remove: () => resize.disconnect() });
        drawRef.current();
      })
      .catch(() => undefined);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") pausePulseRef.current();
      else syncPulseRef.current();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      cancelCameraAnimation();
      document.removeEventListener("visibilitychange", onVisibility);
      for (const listener of listeners) listener.remove();
      listeners.length = 0;
      stopSearchPulseRef.current();
      offerOverlay.current?.destroy();
      offerOverlay.current = null;
      for (const marker of [
        riderMarkerRef.current,
        pickupMarker.current,
        labelMarker.current,
        deliveredMarker.current,
        stopMarkerRef.current,
        pickupAreaCircle.current,
        dropoffAreaCircle.current,
        lineRef.current,
        estimatedLineRef.current,
      ]) marker?.setMap(null);
      riderMarkerRef.current = null;
      pickupMarker.current = null;
      labelMarker.current = null;
      deliveredMarker.current = null;
      stopMarkerRef.current = null;
      pickupAreaCircle.current = null;
      dropoffAreaCircle.current = null;
      stopIconKey.current = null;
      lineRef.current = null;
      estimatedLineRef.current = null;
      motorcycleIconUrl.current = null;
      labelText.current = null;
      const maps = mapsRef.current;
      if (maps && mapRef.current)
        maps.event.clearInstanceListeners(mapRef.current);
      mapRef.current = null;
      mapsRef.current = null;
    };
  }, []);

  useEffect(() => {
    headingTrack.current = { heading: null, anchor: null };
    directionRef.current = null;
    motorcycleIconUrl.current = null;
    labelText.current = null;
  }, [deliveryId]);

  useEffect(() => {
    const destinationChanged = stopKeyRef.current !== stopKey;
    const identityChanged = framedIdentity.current !== deliveryId;
    stopKeyRef.current = stopKey;
    if (followsActiveRouteRef.current()) {
      const switchingDelivery = identityChanged && framedIdentity.current !== "";
      if (switchingDelivery) gestured.current = false;
      if (gestured.current) {
        drawRef.current();
        return;
      }
      const previous = !identityChanged && !destinationChanged ? heldRoute.current?.frame : undefined;
      const liveTarget = liveFrameRef.current(previous);
      if (liveTarget) {
        if (liveTarget !== previous) applyCameraRef.current(liveTarget, previous?.zoom !== undefined);
        drawRef.current();
        return;
      }
      const current = props.current;
      const size = measuredMapRef.current();
      const bottom = sheetOverlapRef.current();
      const held = heldRoute.current;
      const points = activeRoutePointsRef.current();
      const padding = cameraOptionsRef.current();
      if (
        current.hideRoute && !current.areaStops && held &&
        keepArrivalCamera(!identityChanged) &&
        (!current.headingToDropoff || (size && trackingFrameHolds(points, held.frame, size.width, size.height, bottom, padding)))
      ) {
        drawRef.current();
        return;
      }
      const sameSize =
        size !== null &&
        held !== null &&
        Math.abs(size.width - held.width) < 8 &&
        Math.abs(size.height - held.height) < 8 &&
        held.bottom === bottom;
      if (
        !identityChanged &&
        !destinationChanged &&
        sameSize &&
        size &&
        trackingFrameHolds(points, held.frame, size.width, size.height, bottom, padding)
      ) {
        drawRef.current();
        return;
      }
      if (!mapRef.current) return;
      framedIdentity.current = deliveryId;
      applyCameraRef.current(frameRef.current());
      drawRef.current();
      return;
    }
    const decision = trackingCameraShouldMove(
      destinationChanged,
      gestured.current,
    );
    gestured.current = decision.gestured;
    if (!decision.move) {
      drawRef.current();
      return;
    }
    const map = mapRef.current;
    if (!map) return;
    if (
      props.current.neighborhood &&
      props.current.stop &&
      heldOffers.current
    ) {
      const size = measuredMapRef.current();
      const held = heldOffers.current;
      const sameSize =
        size !== null &&
        Math.abs(size.width - held.width) < 8 &&
        Math.abs(size.height - held.height) < 8;
      const points = [props.current.stop, ...props.current.offerMarkers];
      if (
        sameSize &&
        size &&
        offersFrameHolds(points, held.frame, size.width, size.height, sheetOverlapRef.current())
      ) {
        drawRef.current();
        return;
      }
    }
    applyCameraRef.current(frameRef.current());
    drawRef.current();
  }, [deliveryId, live, stopKey, markerKey, neighborhood, routeKey, estimatedRouteKey, riderShown, tagShown,
    live ? rider?.latitude : null, live ? rider?.longitude : null, live ? summary : null, hideRoute]);

  useEffect(() => {
    const point = props.current.rider;
    if (props.current.live && point) {
      headingTrack.current = advanceMotorcycleHeading(headingTrack.current, point, point.bearingDegrees);
    }
    drawRef.current();
  }, [
    deliveryId,
    rider?.latitude,
    rider?.longitude,
    rider?.bearingDegrees,
    headingToDropoff,
    hideRoute,
    summary,
    line.length,
    offerMarkers.length,
    pickup?.latitude,
    pickup?.longitude,
    deliveredCallout?.name,
    deliveredCallout?.address,
    deliveredCallout?.when,
    pickupLabel,
  ]);

  function zoomForFrame(next: MapFrame) {
    if (next.zoom !== undefined) return next.zoom;
    const callout = props.current.deliveredCallout;
    const height = node.current?.clientHeight || (callout ? deliveredMapMinHeight(callout) : 480);
    const width = node.current?.clientWidth || height;
    if (callout) return deliveredZoom(next.latitudeDelta, height);
    const fitRoute = Boolean(props.current.pickup) && !props.current.live;
    if (!props.current.neighborhood && !fitRoute && !followsActiveRoute())
      return zoomForSpan(next.latitudeDelta, height);
    return Math.min(
      zoomForSpan(next.latitudeDelta, height),
      zoomForSpan(next.longitudeDelta, width),
    );
  }

  function measuredMap(): { width: number; height: number } | null {
    const width = node.current?.clientWidth ?? 0;
    const height = node.current?.clientHeight ?? 0;
    if (width < 40 || height < 40) return null;
    return { width, height };
  }

  function rememberOffers(frame: OffersMapFrame) {
    if (!props.current.neighborhood) {
      heldOffers.current = null;
      return;
    }
    const size = measuredMap();
    if (!size) return;
    heldOffers.current = { width: size.width, height: size.height, frame };
  }

  function rememberRoute(frame: MapFrame) {
    if (!followsActiveRoute()) {
      heldRoute.current = null;
      return;
    }
    const size = measuredMap();
    if (!size) return;
    heldRoute.current = { width: size.width, height: size.height, bottom: sheetOverlap(), frame };
    framedIdentity.current = props.current.deliveryId;
  }

  function sheetOverlap(): number {
    const map = node.current;
    if (!map) return TRACKING_SHEET_OVERLAP;
    const sheet = map.closest(".track")?.querySelector(props.current.areaStops ? ".track-sheet, .status-band" : ".track-sheet");
    if (!(sheet instanceof HTMLElement)) return TRACKING_SHEET_OVERLAP;
    const overlap = map.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top;
    if (!Number.isFinite(overlap)) return TRACKING_SHEET_OVERLAP;
    return Math.max(TRACKING_SHEET_OVERLAP, Math.round(overlap));
  }

  function cameraOptions() {
    const current = props.current;
    return {
      includeRider: current.rider !== null,
      includeTag: Boolean(current.live && current.rider && current.summary),
      topInset: current.areaStops && areaLegend.current ? areaLegend.current.offsetHeight + 20 : 0,
    };
  }

  function followsActiveRoute(): boolean {
    const current = props.current;
    if (current.areaStops) return true;
    if (current.neighborhood || current.deliveredCallout) return false;
    if (!current.live && current.pickup && current.stop) return false;
    return current.live || current.rider !== null || (current.line.length > 1 && current.stop !== null);
  }

  function activeRoutePoints(): RoutePoint[] {
    const current = props.current;
    const route = current.hideRoute ? [] : trackingRoute(current.line);
    const points = [...route];
    if (current.rider) points.push(current.rider);
    if (current.stop) points.push(current.stop);
    if (current.areaStops) {
      points.push(...trackingRoute(current.estimatedLine));
      if (current.pickup) points.push(current.pickup);
      if (current.pickup && current.areaStops.pickupAreaLabel) points.push(...mapAreaBounds(current.pickup));
      if (current.stop && current.areaStops.dropoffAreaLabel) points.push(...mapAreaBounds(current.stop));
      points.push(...current.offerMarkers);
    }
    return points;
  }

  function offerMapAnchor(): RoutePoint | null {
    const current = props.current;
    if (!current.areaStops) return current.stop;
    return current.areaStops.pickupAreaLabel ? null : current.pickup;
  }

  function liveFrame(previous?: MapFrame): MapFrame | null {
    const current = props.current;
    const canvas = node.current;
    const track = canvas?.closest<HTMLElement>(".track-live");
    const sheet = track?.querySelector(".track-sheet");
    if (!current.live || current.hideRoute || !current.rider || !current.activeDestination || !canvas || !track || !sheet) return null;

    const canvasBounds = canvas.getBoundingClientRect();
    const trackTop = track.getBoundingClientRect().top;
    const viewport = liveTrackingViewport(canvasBounds, {
      top: Math.max(0, trackTop),
      bottom: Math.min(window.innerHeight, trackTop + track.clientHeight),
    }, sheet.getBoundingClientRect().top);
    const motorcycleHalfSize = Math.ceil(TRACKING_MOTORCYCLE_WIDTH / 2);
    const riderHalfWidth = current.summary ? Math.max(motorcycleHalfSize, summaryWidth(current.summary) / 2) : motorcycleHalfSize;
    const previousCamera = previous?.zoom === undefined ? undefined : { ...previous, zoom: previous.zoom };
    const camera = liveTrackingCamera(current.line, [
      { point: current.rider, padding: { left: riderHalfWidth, right: riderHalfWidth,
        top: current.summary ? TRACKING_TAG_CLEARANCE : motorcycleHalfSize, bottom: motorcycleHalfSize } },
      { point: current.activeDestination, padding: { left: 23, right: 23, top: 36, bottom: 10 } },
    ], viewport, Math.max(TRACKING_TOP_CHROME, cameraOptions().topInset), previousCamera);
    if (!camera) return null;
    if (camera === previousCamera && previous) return previous;
    const degreesPerPixel = 360 / (256 * 2 ** camera.zoom);
    return { ...camera, latitudeDelta: viewport.height * degreesPerPixel, longitudeDelta: viewport.width * degreesPerPixel };
  }

  function cancelCameraAnimation() {
    if (cameraAnimation.current !== null) cancelAnimationFrame(cameraAnimation.current);
    cameraAnimation.current = null;
  }

  function applyCamera(next: MapFrame, animate = false) {
    const map = mapRef.current;
    if (!map) return;
    cancelCameraAnimation();
    if (next.zoom === undefined) {
      programmatic.current = true;
      map.setCenter({ lat: next.latitude, lng: next.longitude });
      map.setZoom(zoomForFrame(next));
      programmatic.current = false;
    } else {
      programmatic.current = true;
      if (!fractionalZoom.current) {
        map.setOptions({ isFractionalZoomEnabled: true });
        fractionalZoom.current = true;
      }
      programmatic.current = false;
      const target = { latitude: next.latitude, longitude: next.longitude, zoom: next.zoom };
      const setCamera = (camera: typeof target) => {
        programmatic.current = true;
        map.moveCamera({ center: { lat: camera.latitude, lng: camera.longitude }, zoom: camera.zoom });
        programmatic.current = false;
      };
      const center = map.getCenter();
      const zoom = map.getZoom();
      if (animate && center && zoom !== undefined && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const from = { latitude: center.lat(), longitude: center.lng(), zoom };
        const start = performance.now();
        const step = (now: number) => {
          const progress = Math.min(1, (now - start) / LIVE_CAMERA_DURATION_MS);
          setCamera(progress === 1 ? target : interpolateLiveCamera(from, target, 1 - (1 - progress) ** 3));
          cameraAnimation.current = progress < 1 ? requestAnimationFrame(step) : null;
        };
        cameraAnimation.current = requestAnimationFrame(step);
      } else {
        setCamera(target);
      }
    }
    rememberOffers(next);
    rememberRoute(next);
  }

  function frame(): MapFrame {
    const current = props.current;
    const liveTarget = liveFrame();
    if (liveTarget) return liveTarget;
    if (current.deliveredCallout && current.stop) {
      const height = node.current?.clientHeight || deliveredMapMinHeight(current.deliveredCallout);
      return deliveredCameraRegion(current.stop, current.deliveredCallout, height, sheetOverlap());
    }
    if (current.neighborhood && current.stop) {
      const size = measuredMap() ?? { width: 360, height: 280 };
      return offersMapCamera(
        [current.stop, ...current.offerMarkers],
        size.width,
        size.height,
        sheetOverlap(),
      );
    }
    if (!current.areaStops && !current.live && current.pickup && current.stop) {
      const fitted = trackingRoute(current.line);
      const points = current.rider ? [...fitted, current.rider] : fitted;
      return routeCamera(
        points.length > 0 ? points : [current.pickup, current.stop],
      );
    }
    if (followsActiveRoute()) {
      const size = measuredMap() ?? { width: 360, height: TRACKING_MAP_HEIGHT };
      const points = activeRoutePoints();
      const fitted = trackingRouteCamera(
        points.length > 0 ? points : current.stop ? [current.stop] : [],
        size.width,
        size.height,
        sheetOverlap(),
        cameraOptions(),
      );
      if (current.areaStops) return fitted;
      if (!current.hideRoute) return fitted;
      return capTrackingCameraZoom(fitted, size.width, size.height, ARRIVAL_MAX_ZOOM);
    }
    if (current.rider && current.stop) return trackingCameraRegion(current.rider, current.stop);
    if (current.stop) return trackingCameraRegion(current.stop, null);
    return {
      latitude: -17.8292,
      longitude: 31.0522,
      latitudeDelta: 0.07,
      longitudeDelta: 0.07,
    };
  }

  function draw() {
    const maps = mapsRef.current;
    const map = mapRef.current;
    if (!maps || !map) return;
    const current = props.current;
    const route = current.hideRoute ? [] : trackingRoute(current.line);
    const path = route.map((point) => ({
      lat: point.latitude,
      lng: point.longitude,
    }));
    const strokeColor =
      current.stroke === "#17211D" &&
      document.documentElement.dataset.theme === "dark"
        ? "#F3F7F5"
        : current.stroke;
    const strokeWeight = current.pickup ? 5 : 4;
    if (!lineRef.current)
      lineRef.current = new maps.Polyline({
        map,
        path,
        strokeColor,
        strokeWeight,
      });
    else lineRef.current.setPath(path);
    const estimatedPath = trackingRoute(current.estimatedLine).map(({ latitude, longitude }) => ({ lat: latitude, lng: longitude }));
    if (estimatedLineRef.current) estimatedLineRef.current.setPath(estimatedPath);
    else if (estimatedPath.length > 1) {
      estimatedLineRef.current = new maps.Polyline({
        map, path: estimatedPath, strokeColor: "#1A73E8", strokeWeight: 4, strokeOpacity: 0.55, zIndex: -1,
      });
    }
    const pickupArea = current.areaStops?.pickupAreaLabel;
    const dropoffArea = current.areaStops?.dropoffAreaLabel;
    const colocated = Boolean(current.areaStops && current.pickup && current.stop
      && current.pickup.latitude === current.stop.latitude && current.pickup.longitude === current.stop.longitude);
    const pickupTitle = pickupArea ? `Approximate pickup: ${pickupArea}` : "Pickup";
    const pickupIcon = pickupPinIcon(maps, null, colocated ? 13 : 0);
    drawPin(maps, map, pickupMarker, current.pickup, pickupTitle, pickupIcon);
    drawArea(maps, map, pickupAreaCircle, pickupArea ? current.pickup : null, "#169B62");
    drawArea(maps, map, dropoffAreaCircle, dropoffArea && !(colocated && pickupArea) ? current.stop : null, "#1A73E8");
    const callout = current.deliveredCallout;
    const pickupStop = !current.headingToDropoff;
    const stopIcon = pickupStop
      ? pickupPinIcon(maps, null)
      : pinIcon("#1A73E8", colocated ? -13 : 0);
    const iconKey = `${stopMarkerIconKey(current.headingToDropoff)}:${colocated}`;
    const stopTitle = pickupStop ? (current.pickupLabel ?? "Pickup") : dropoffArea ? `Approximate drop-off: ${dropoffArea}` : "Drop-off";
    if (!current.stop || callout) {
      stopMarkerRef.current?.setMap(null);
      stopMarkerRef.current = null;
      stopIconKey.current = null;
    } else if (!stopMarkerRef.current) {
      stopIconKey.current = iconKey;
      stopMarkerRef.current = new maps.Marker({
        map,
        position: { lat: current.stop.latitude, lng: current.stop.longitude },
        title: stopTitle,
        zIndex: pickupStop && current.pickupLabel ? 4 : 1,
        icon: stopIcon,
      });
    } else {
      if (current.areaStops) stopMarkerRef.current.setTitle(stopTitle);
      stopMarkerRef.current.setPosition({
        lat: current.stop.latitude,
        lng: current.stop.longitude,
      });
      if (stopIconKey.current !== iconKey) {
        stopIconKey.current = iconKey;
        stopMarkerRef.current.setIcon(stopIcon);
      }
    }
    if (!callout || !current.stop) {
      deliveredMarker.current?.setMap(null);
      deliveredMarker.current = null;
    } else if (!deliveredMarker.current) {
      deliveredMarker.current = new maps.Marker({
        map,
        position: { lat: current.stop.latitude, lng: current.stop.longitude },
        title: "Delivered",
        clickable: false,
        zIndex: 4,
        icon: deliveredMarkerIcon(maps, callout),
      });
    } else {
      deliveredMarker.current.setPosition({
        lat: current.stop.latitude,
        lng: current.stop.longitude,
      });
      deliveredMarker.current.setIcon(deliveredMarkerIcon(maps, callout));
      deliveredMarker.current.setMap(map);
    }
    const label = current.live && current.rider ? current.summary : null;
    const labelKey = label == null ? null : `${document.documentElement.dataset.theme === "dark" ? "dark" : "light"}:${label}`;
    if (!label || !labelKey || !current.rider) {
      labelMarker.current?.setMap(null);
      labelMarker.current = null;
      labelText.current = null;
    } else if (!labelMarker.current) {
      labelText.current = labelKey;
      labelMarker.current = new maps.Marker({
        map,
        position: { lat: current.rider.latitude, lng: current.rider.longitude },
        clickable: false,
        zIndex: 4,
        icon: summaryIcon(maps, label),
      });
    } else {
      labelMarker.current.setPosition({
        lat: current.rider.latitude,
        lng: current.rider.longitude,
      });
      if (labelText.current !== labelKey) {
        labelText.current = labelKey;
        labelMarker.current.setIcon(summaryIcon(maps, label));
      }
      labelMarker.current.setMap(map);
    }
    const direction =
      motorcycleDirection(current.live ? headingTrack.current.heading : null, directionRef.current) ?? "north";
    directionRef.current = direction;
    const motorcycleUrl = DIRECTIONAL_MOTORCYCLE_ICONS[direction];
    if (!current.rider) {
      riderMarkerRef.current?.setMap(null);
      riderMarkerRef.current = null;
      motorcycleIconUrl.current = null;
    } else if (!riderMarkerRef.current) {
      motorcycleIconUrl.current = motorcycleUrl;
      riderMarkerRef.current = new maps.Marker({
        map,
        position: { lat: current.rider.latitude, lng: current.rider.longitude },
        title: current.summary
          ? `Rider location, ${current.summary}`
          : "Rider location",
        clickable: false,
        optimized: false,
        zIndex: 3,
        rotation: 0,
        icon: squareMotorcycleMarkerIcon(maps, motorcycleUrl, TRACKING_MOTORCYCLE_WIDTH),
      });
    } else {
      riderMarkerRef.current.setPosition({
        lat: current.rider.latitude,
        lng: current.rider.longitude,
      });
      if (motorcycleIconUrl.current !== motorcycleUrl) {
        motorcycleIconUrl.current = motorcycleUrl;
        riderMarkerRef.current.setIcon(squareMotorcycleMarkerIcon(maps, motorcycleUrl, TRACKING_MOTORCYCLE_WIDTH));
        riderMarkerRef.current.setOptions({ rotation: 0 });
      }
      riderMarkerRef.current.setMap(map);
    }
    if (current.neighborhood || current.areaStops) {
      offerOverlay.current?.update(current.offerMarkers, offerMapAnchor());
    } else {
      offerOverlay.current?.update([], null);
    }
    syncSearchPulse();
  }

  function pauseSearchPulse() {
    if (pulseTimer.current === null) return;
    window.clearInterval(pulseTimer.current);
    pulseTimer.current = null;
    pulseElapsed.current = performance.now() - pulseStarted.current;
  }

  function stopSearchPulse() {
    if (pulseTimer.current !== null) {
      window.clearInterval(pulseTimer.current);
      pulseTimer.current = null;
    }
    pulseElapsed.current = 0;
    for (const circle of pulseCircles.current) circle.setMap(null);
    pulseCircles.current = [];
  }

  function syncSearchPulse() {
    const maps = mapsRef.current;
    const map = mapRef.current;
    const current = props.current;
    if (!maps || !map || !current.neighborhood || !current.stop) {
      stopSearchPulse();
      return;
    }
    if (document.visibilityState === "hidden") {
      pauseSearchPulse();
      return;
    }
    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const tick = () => {
      const liveMap = mapRef.current;
      const latest = props.current;
      if (
        !mapsRef.current ||
        !liveMap ||
        !latest.neighborhood ||
        !latest.stop
      ) {
        stopSearchPulse();
        return;
      }
      const progress = reduceMotion
        ? 0
        : ((performance.now() - pulseStarted.current) % SEARCH_PULSE_MS) /
          SEARCH_PULSE_MS;
      const rings = searchPulseRings(progress, reduceMotion);
      while (pulseCircles.current.length < rings.length) {
        pulseCircles.current.push(
          new maps.Circle({
            map: liveMap,
            center: { lat: latest.stop.latitude, lng: latest.stop.longitude },
            radius: 140,
            clickable: false,
            zIndex: 0,
          }),
        );
      }
      while (pulseCircles.current.length > rings.length) {
        pulseCircles.current.pop()?.setMap(null);
      }
      rings.forEach((ring, index) => {
        const circle = pulseCircles.current[index];
        if (!circle || !latest.stop) return;
        circle.setCenter({
          lat: latest.stop.latitude,
          lng: latest.stop.longitude,
        });
        circle.setRadius(ring.radius);
        circle.setOptions({
          fillColor: "#169B62",
          fillOpacity: ring.opacity,
          strokeColor: "#169B62",
          strokeOpacity: Math.min(1, ring.opacity * 1.7),
          strokeWeight: 2,
        });
      });
    };
    if (reduceMotion) {
      pauseSearchPulse();
      tick();
      return;
    }
    if (pulseTimer.current !== null) return;
    pulseStarted.current = performance.now() - pulseElapsed.current;
    tick();
    pulseTimer.current = window.setInterval(tick, SEARCH_PULSE_FRAME_MS);
  }
  pausePulseRef.current = pauseSearchPulse;
  syncPulseRef.current = syncSearchPulse;
  zoomForFrameRef.current = zoomForFrame;
  rememberOffersRef.current = rememberOffers;
  rememberRouteRef.current = rememberRoute;
  applyCameraRef.current = applyCamera;
  followsActiveRouteRef.current = followsActiveRoute;
  measuredMapRef.current = measuredMap;
  sheetOverlapRef.current = sheetOverlap;
  activeRoutePointsRef.current = activeRoutePoints;
  cameraOptionsRef.current = cameraOptions;
  stopSearchPulseRef.current = stopSearchPulse;

  function drawPin(
    maps: Maps,
    map: GoogleMap,
    slot: { current: Marker | null },
    point: RoutePoint | null,
    title: string,
    icon: unknown,
  ) {
    if (!point) {
      slot.current?.setMap(null);
      slot.current = null;
      return;
    }
    if (!slot.current) {
      slot.current = new maps.Marker({
        map,
        position: { lat: point.latitude, lng: point.longitude },
        title,
        icon,
      });
      return;
    }
    slot.current.setPosition({ lat: point.latitude, lng: point.longitude });
    if (props.current.areaStops) slot.current.setTitle(title);
    slot.current.setIcon(icon);
  }

  function drawArea(maps: Maps, map: GoogleMap, slot: { current: Circle | null }, point: RoutePoint | null, color: string) {
    if (!point) {
      slot.current?.setMap(null);
      slot.current = null;
      return;
    }
    const center = { lat: point.latitude, lng: point.longitude };
    if (slot.current) {
      slot.current.setCenter(center);
      return;
    }
    slot.current = new maps.Circle({
      map, center, radius: MAP_AREA_RADIUS_METRES, clickable: false,
      fillColor: color, fillOpacity: 0.10, strokeColor: color, strokeOpacity: 0.28, strokeWeight: 1,
    });
  }

  return (
    <div className="track-map" style={deliveredCallout ? { minHeight: deliveredMapMinHeight(deliveredCallout) } : undefined}>
      <div ref={node} className="track-map-canvas" />
      {areaStops && (areaStops.pickupAreaLabel || areaStops.dropoffAreaLabel) ? (
        <div ref={areaLegend} className="track-area-legend" aria-label="Map legend">
          {areaStops.pickupAreaLabel ? <span>Approximate pickup: {areaStops.pickupAreaLabel}</span> : null}
          {areaStops.dropoffAreaLabel ? <span>Approximate drop-off: {areaStops.dropoffAreaLabel}</span> : null}
          {showsTrackingRoute(estimatedLine.length) ? <span>Estimated route</span> : null}
        </div>
      ) : null}
      <button
        type="button"
        className="track-recenter"
        aria-label="Recenter map"
        onClick={() => {
          gestured.current = false;
          applyCamera(frame(), true);
        }}
      >
        <CrosshairIcon />
      </button>
    </div>
  );
}

type DeliveredCallout = { name: string; address: string; when: string };

const DELIVERED_TOP_CLEARANCE = 80;
const DELIVERED_BOTTOM_CLEARANCE = 16;

function deliveredMarkerLayout(callout: DeliveredCallout) {
  const padX = 16;
  const lineH = 22;
  const maxWidth = 300;
  const textWidth = maxWidth - padX * 2 - 4;
  const context = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  const measure = (value: string, bold: boolean) => {
    if (!context) return Array.from(value).length * 16;
    context.font = `${bold ? "600" : "400"} 16px Arial, sans-serif`;
    return Math.max(context.measureText(value).width, 0);
  };
  const nameLines = wrapDeliveredAddress(callout.name, textWidth, (value) => measure(value, true));
  const addressLines = wrapDeliveredAddress(callout.address, textWidth, (value) => measure(value, false));
  const whenLines = wrapDeliveredAddress(callout.when, textWidth, (value) => measure(value, false));
  const details = [
    ...nameLines.map((value) => ({ value, bold: true })),
    ...addressLines.map((value) => ({ value, bold: false })),
    ...whenLines.map((value) => ({ value, bold: false })),
  ];
  // Measure the rendered text rather than assuming equal character widths.
  const maxLineWidth = Math.max(0, ...details.map(({ value, bold }) => measure(value, bold)));
  const width = Math.max(260, Math.min(maxWidth, Math.ceil(maxLineWidth) + padX * 2 + 4));
  const detailStartY = 57;
  const cardH = detailStartY + Math.max(0, details.length - 1) * lineH + 18;
  const pin = 46;
  const pointerHeight = 12;
  const pinOffset = 14; // The blue artwork starts 4.2px into its viewport: about 6px of visible gap.
  const height = cardH + pinOffset + pin;
  return { padX, lineH, details, width, detailStartY, cardH, pin, pointerHeight, pinOffset, height, anchorY: height - 10 };
}

function deliveredMapMinHeight(callout: DeliveredCallout): number {
  return Math.max(360, deliveredMarkerLayout(callout).height + DELIVERED_TOP_CLEARANCE + TRACKING_SHEET_OVERLAP + DELIVERED_BOTTOM_CLEARANCE);
}

function deliveredZoom(span: number, height: number): number {
  // Use the same integer zoom for the marker framing and the map camera.
  return Math.round(zoomForSpan(span, height));
}

function deliveredCameraRegion(stop: RoutePoint, callout: DeliveredCallout, height: number, bottomOverlap: number) {
  const base = trackingCameraRegion(stop, null);
  const { height: markerHeight, anchorY } = deliveredMarkerLayout(callout);
  // Center the entire board and pin in the usable area below Back and above the sheet.
  const free = Math.max(0, height - bottomOverlap - DELIVERED_BOTTOM_CLEARANCE - DELIVERED_TOP_CLEARANCE - markerHeight);
  const pinY = DELIVERED_TOP_CLEARANCE + free / 2 + anchorY;
  const offsetY = pinY - height / 2;
  const worldSize = 256 * 2 ** deliveredZoom(base.latitudeDelta, height);
  // Mercator coordinates keep this a pixel offset even at higher latitudes.
  const lat = Math.max(-85.05112878, Math.min(85.05112878, stop.latitude));
  const projected = Math.asinh(Math.tan(lat * Math.PI / 180));
  const latitude = Math.atan(Math.sinh(projected + offsetY * 2 * Math.PI / worldSize)) * 180 / Math.PI;
  return { ...base, latitude };
}

function deliveredMarkerIcon(maps: Maps, callout: DeliveredCallout) {
  const { padX, lineH, details, width, detailStartY, cardH, pin, pointerHeight, pinOffset, height, anchorY } = deliveredMarkerLayout(callout);
  const text = [
    `<circle cx="${padX + 12}" cy="25" r="11" fill="#ffffff"/>`,
    `<path d="M${padX + 6} 25l4 4 8-9" fill="none" stroke="#169B62" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<text x="${padX + 32}" y="31" font-family="Arial, sans-serif" font-size="19" font-weight="700" fill="#ffffff">Delivered</text>`,
  ];
  details.forEach(({ value, bold }, index) => {
    text.push(`<text x="${padX}" y="${detailStartY + index * lineH}" font-family="Arial, sans-serif" font-size="16" font-weight="${bold ? '600' : '400'}" fill="#ffffff">${escapeXml(value)}</text>`);
  });
  // Reuse the existing destination pin artwork and its 46px size.
  const destinationPin = `<path fill="#1A73E8" d="M12 2.2a6.2 6.2 0 0 0-6.2 6.2c0 4.2 6.2 10.2 6.2 10.2s6.2-6 6.2-10.2A6.2 6.2 0 0 0 12 2.2z"/><text x="12" y="11.7" text-anchor="middle" font-family="Arial, sans-serif" font-size="8.5" font-weight="700" fill="#ffffff">2</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${cardH}" rx="18" fill="#169B62"/><path d="M${width / 2 - 12} ${cardH - 1}H${width / 2 + 12}L${width / 2} ${cardH + pointerHeight}Z" fill="#169B62"/>${text.join('')}<svg x="${(width - pin) / 2}" y="${cardH + pinOffset}" width="${pin}" height="${pin}" viewBox="0 0 24 24">${destinationPin}</svg></svg>`;
  return {
    url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`,
    scaledSize: new maps.Size(width, height),
    anchor: new maps.Point(width / 2, anchorY),
  };
}

function wrapDeliveredAddress(value: string, maxWidth: number, measure: (value: string) => number): string[] {
  const words = value.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measure(candidate) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = "";
    // Also contain unusually long unbroken address words.
    for (const character of word) {
      if (current && measure(current + character) > maxWidth) {
        lines.push(current);
        current = "";
      }
      current += character;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function trackingRoute(line: RoutePoint[]): RoutePoint[] {
  return showsTrackingRoute(line.length) ? line : [];
}

function routeCamera(points: RoutePoint[]) {
  let minLatitude = points[0].latitude;
  let maxLatitude = points[0].latitude;
  let minLongitude = points[0].longitude;
  let maxLongitude = points[0].longitude;
  for (const point of points) {
    minLatitude = Math.min(minLatitude, point.latitude);
    maxLatitude = Math.max(maxLatitude, point.latitude);
    minLongitude = Math.min(minLongitude, point.longitude);
    maxLongitude = Math.max(maxLongitude, point.longitude);
  }
  const latitudeDelta = Math.max(
    maxLatitude - minLatitude,
    TRACKING_ZOOM_DELTA,
  );
  const longitudeDelta = Math.max(
    maxLongitude - minLongitude,
    TRACKING_ZOOM_DELTA,
  );
  const openHeight =
    TRACKING_MAP_HEIGHT - TRACKING_SHEET_OVERLAP - TRACKING_MARKER_CLEARANCE;
  const liftedLatitudeDelta =
    latitudeDelta * (TRACKING_MAP_HEIGHT / openHeight);
  const openCenter = TRACKING_MARKER_CLEARANCE + openHeight / 2;
  const southOfCenter =
    (TRACKING_MAP_HEIGHT / 2 - openCenter) / TRACKING_MAP_HEIGHT;
  return {
    latitude:
      (minLatitude + maxLatitude) / 2 - southOfCenter * liftedLatitudeDelta,
    longitude: (minLongitude + maxLongitude) / 2,
    latitudeDelta: liftedLatitudeDelta,
    longitudeDelta,
  };
}

function summaryWidth(text: string): number {
  return Math.min(220, Math.max(72, Math.round(text.length * 7.2) + 16));
}

function summaryIcon(maps: Maps, text: string) {
  const arrived = text === PICKUP_ARRIVED_TAG;
  const dark = document.documentElement.dataset.theme === "dark";
  const fill = arrived ? "#169B62" : dark ? "#101614" : "#ffffff";
  const ink = arrived ? "#ffffff" : dark ? "#F3F7F5" : "#17211D";
  const width = summaryWidth(text);
  const pillHeight = 24;
  const pointerHeight = 6;
  const height = pillHeight + pointerHeight;
  const pointer = `<path d="M${width / 2 - 6} ${pillHeight - 1}H${width / 2 + 6}L${width / 2} ${height}Z" fill="${fill}"/>`;
  // Directional motorcycle artwork has transparent padding inside its square.
  // Bring the ETA pointer 14px closer to the visible motorcycle; keep Arrived unchanged.
  const markerTop = Math.round(Math.round(TRACKING_MOTORCYCLE_WIDTH) / 2);
  const anchorY = height + markerTop + (arrived ? 6 : -8);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${pillHeight}" rx="12" fill="${fill}"/>${pointer}<text x="${width / 2}" y="16" text-anchor="middle" font-family="Arial, sans-serif" font-size="12" font-weight="700" fill="${ink}">${escapeXml(text)}</text></svg>`;
  return {
    url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`,
    scaledSize: new maps.Size(width, height),
    anchor: new maps.Point(width / 2, anchorY),
  };
}

function escapeXml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[character] ?? character,
  );
}

const PICKUP_PIN = 46;

function pickupPinMarkup(): string {
  return `<path fill="#169B62" d="M12 2.2a6.2 6.2 0 0 0-6.2 6.2c0 4.2 6.2 10.2 6.2 10.2s6.2-6 6.2-10.2A6.2 6.2 0 0 0 12 2.2z"/><text x="12" y="11.7" text-anchor="middle" font-family="Arial, sans-serif" font-size="8.5" font-weight="700" fill="#ffffff">1</text>`;
}

function pickupPinIcon(maps: Maps, label: string | null, anchorOffset = 0) {
  if (!label) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PICKUP_PIN}" height="${PICKUP_PIN}" viewBox="0 0 24 24">${pickupPinMarkup()}</svg>`;
    return {
      url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`,
      scaledSize: new maps.Size(PICKUP_PIN, PICKUP_PIN),
      anchor: new maps.Point(PICKUP_PIN / 2 + anchorOffset, 36),
    };
  }
  const dark = document.documentElement.dataset.theme === "dark";
  const width = Math.max(PICKUP_PIN, Math.round(label.length * 7.1) + 20);
  const labelHeight = 28;
  const gap = 6;
  const height = labelHeight + gap + PICKUP_PIN;
  const background = dark ? "#1A2420" : "#ffffff";
  const text = dark ? "#F3F7F5" : "#17211D";
  const shadow = dark ? "rgba(0,0,0,0.45)" : "rgba(23,33,29,0.16)";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="1" y="2" width="${width - 2}" height="${labelHeight}" rx="11" fill="${shadow}"/><rect width="${width}" height="${labelHeight}" rx="11" fill="${background}"/><text x="${width / 2}" y="18" text-anchor="middle" font-family="Arial, sans-serif" font-size="13" font-weight="600" fill="${text}">${escapeXml(label)}</text><svg x="${(width - PICKUP_PIN) / 2}" y="${labelHeight + gap}" width="${PICKUP_PIN}" height="${PICKUP_PIN}" viewBox="0 0 24 24">${pickupPinMarkup()}</svg></svg>`;
  return {
    url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`,
    scaledSize: new maps.Size(width, height),
    anchor: new maps.Point(width / 2, labelHeight + gap + 36),
  };
}

function pinIcon(color: string, anchorOffset = 0) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="46" height="46" viewBox="0 0 24 24"><path fill="${color}" d="M12 2.2a6.2 6.2 0 0 0-6.2 6.2c0 4.2 6.2 10.2 6.2 10.2s6.2-6 6.2-10.2A6.2 6.2 0 0 0 12 2.2z"/><text x="12" y="11.7" text-anchor="middle" font-family="Arial, sans-serif" font-size="8.5" font-weight="700" fill="#ffffff">2</text></svg>`;
  return {
    url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`,
    anchor: { x: 23 + anchorOffset, y: 36 },
  };
}
