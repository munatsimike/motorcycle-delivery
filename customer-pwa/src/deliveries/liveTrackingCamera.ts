import { latitudeFromNorthing, mercatorNorthing, type MapPadding } from '../home/camera.ts';
import type { RoutePoint } from './tracking.ts';

type Camera = RoutePoint & { zoom: number };
type Marker = { point: RoutePoint; padding: MapPadding };
type Viewport = {
  width: number;
  height: number;
  top: number;
  bottom: number;
};

const MAX_ZOOM = 20;
const EDGE_PADDING = 16;
const HELD_EDGE_PADDING = 12;
const MIN_ZOOM_GAIN = 0.25;
const MIN_PAN_PIXELS = 32;

function pixelsPerDegree(zoom: number): number {
  return 256 * 2 ** zoom / 360;
}

export function liveTrackingViewport(
  canvas: { width: number; height: number; top: number; bottom: number },
  screen: { top: number; bottom: number },
  sheetTop: number,
): Viewport {
  return {
    width: canvas.width,
    height: canvas.height,
    top: Math.max(0, screen.top - canvas.top),
    bottom: Math.min(canvas.bottom, screen.bottom, sheetTop) - canvas.top,
  };
}

/** Each route point and marker restricts the range of camera centers at a given zoom. */
export function liveTrackingCamera(
  route: readonly RoutePoint[],
  markers: readonly Marker[],
  viewport: Viewport,
  chromeHeight: number,
  previous?: Camera,
): Camera | null {
  const { width, height, bottom } = viewport;
  const top = viewport.top + chromeHeight;
  const points = [
    ...route.map((point) => ({ point, padding: { top: 0, right: 0, bottom: 0, left: 0 } })),
    ...markers,
  ].map(({ point, padding }) => ({ x: point.longitude, y: mercatorNorthing(point.latitude), padding }));

  function centerLimits(zoom: number, edgePadding = EDGE_PADDING) {
    const degreesPerPixel = 1 / pixelsPerDegree(zoom);
    let west = -Infinity;
    let east = Infinity;
    let south = -Infinity;
    let north = Infinity;
    for (const { x, y, padding } of points) {
      west = Math.max(west, x + (padding.right + edgePadding - width / 2) * degreesPerPixel);
      east = Math.min(east, x + (width / 2 - padding.left - edgePadding) * degreesPerPixel);
      south = Math.max(south, y + (top + padding.top + edgePadding - height / 2) * degreesPerPixel);
      north = Math.min(north, y + (bottom - padding.bottom - edgePadding - height / 2) * degreesPerPixel);
    }
    return west <= east && south <= north ? { west, east, south, north } : null;
  }

  let low = 0;
  let high = MAX_ZOOM;
  let limits = centerLimits(low);
  if (!points.length || !limits) return null;
  const maxLimits = centerLimits(high);
  if (maxLimits) {
    low = high;
    limits = maxLimits;
  } else {
    while (high - low > 0.001) {
      const zoom = (low + high) / 2;
      const candidate = centerLimits(zoom);
      if (candidate) {
        low = zoom;
        limits = candidate;
      } else {
        high = zoom;
      }
    }
  }

  const longitude = (limits.west + limits.east) / 2;
  const northing = (limits.south + limits.north) / 2;
  if (previous && low - previous.zoom < MIN_ZOOM_GAIN) {
    const held = centerLimits(previous.zoom, HELD_EDGE_PADDING);
    const previousNorthing = mercatorNorthing(previous.latitude);
    if (held && previous.longitude >= held.west && previous.longitude <= held.east
      && previousNorthing >= held.south && previousNorthing <= held.north
      && Math.hypot(previous.longitude - longitude, previousNorthing - northing) * pixelsPerDegree(previous.zoom) < MIN_PAN_PIXELS) {
      return previous;
    }
  }
  return { latitude: latitudeFromNorthing(northing), longitude, zoom: low };
}

/** Interpolate the projection and scale together so points visible in both frames stay visible. */
export function interpolateLiveCamera(from: Camera, to: Camera, progress: number): Camera {
  const fromScale = pixelsPerDegree(from.zoom) * (1 - progress);
  const toScale = pixelsPerDegree(to.zoom) * progress;
  const scale = fromScale + toScale;
  return {
    latitude: latitudeFromNorthing((mercatorNorthing(from.latitude) * fromScale + mercatorNorthing(to.latitude) * toScale) / scale),
    longitude: (from.longitude * fromScale + to.longitude * toScale) / scale,
    zoom: Math.log2(scale * 360 / 256),
  };
}
