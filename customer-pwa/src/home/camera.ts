/** Zimbabwe fallback, slightly east of the geographic centre to keep Harare in view. */
export const ZIMBABWE = { latitude: -19.0154, longitude: 29.95 };
/** Country view. Parts of Zimbabwe stay outside the screen, the same way the old city view did. */
export const ZIMBABWE_ZOOM = 7;
export const NEIGHBORHOOD_SPAN = 0.027;
export const MAP_TOP_PADDING = 48;
export const MAP_SIDE_PADDING = 24;
export const NEARBY_MAP_FOCUS_Y = 0.55;

/** Shift the focus below centre without changing the total vertical padding or zoom. */
export function nearbyVerticalPadding(visibleHeight: number, base: number) {
  const offset = (NEARBY_MAP_FOCUS_Y - 0.5) * 2 * visibleHeight;
  return { top: base + offset, bottom: base };
}

/** The Home canvas ends above its card; it does not extend underneath it. */
export function homeMapPadding(height: number): MapPadding {
  const visibleHeight = height > 0 ? height : 640;
  const base = Math.min(MAP_TOP_PADDING, visibleHeight * 0.15);
  return {
    ...nearbyVerticalPadding(visibleHeight, base),
    right: MAP_SIDE_PADDING,
    left: MAP_SIDE_PADDING,
  };
}

export type MapPoint = { latitude: number; longitude: number };

export function sameMapPoint(current: MapPoint | null, next: MapPoint | null): boolean {
  if (current === next) return true;
  if (current === null || next === null) return false;
  return current.latitude === next.latitude && current.longitude === next.longitude;
}

export type MapPadding = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

export type Camera = {
  center: MapPoint;
  zoom: number;
};

export function zoomForSpan(spanDegrees: number, sizePx: number): number {
  const size = Math.max(1, sizePx);
  const span = Math.max(spanDegrees, 0.000001);
  return Math.log2((360 * size) / (256 * span));
}

// Express Mercator northing in world degrees, so offsets use the same scale as longitude.
export function mercatorNorthing(latitude: number): number {
  const radians = Math.max(-85.05112878, Math.min(85.05112878, latitude)) * Math.PI / 180;
  return Math.asinh(Math.tan(radians)) * 180 / Math.PI;
}

export function latitudeFromNorthing(northing: number): number {
  return Math.atan(Math.sinh(Math.max(-180, Math.min(180, northing)) * Math.PI / 180)) * 180 / Math.PI;
}

/** Keep the customer and nearby riders in view using the actual map projection. */
export function homeSpanForPoints(customer: MapPoint, points: readonly MapPoint[]): number {
  let span = NEIGHBORHOOD_SPAN;
  for (const point of points) {
    span = Math.max(
      span,
      Math.abs(mercatorNorthing(point.latitude) - mercatorNorthing(customer.latitude)) * 2.6,
      Math.abs(point.longitude - customer.longitude) * 2.6,
    );
  }
  return span;
}

/** Frames `pin` in the padded viewport using the Google Maps Mercator projection. */
export function cameraFor(input: {
  center: MapPoint;
  size: { width: number; height: number };
  span: number;
  padding: MapPadding;
  pin: MapPoint | null;
}): Camera {
  const width = input.size.width > 0 ? input.size.width : 360;
  const height = input.size.height > 0 ? input.size.height : 640;
  const paddedWidth = Math.max(1, width - input.padding.left - input.padding.right);
  const paddedHeight = Math.max(1, height - input.padding.top - input.padding.bottom);
  const heightZoom = zoomForSpan(input.span, paddedHeight);
  const widthZoom = zoomForSpan(input.span, paddedWidth);
  const zoom = Math.min(heightZoom, widthZoom);
  const limiting = heightZoom <= widthZoom ? paddedHeight : paddedWidth;
  const degreesPerPixel = input.span / limiting;
  const offsetY = (input.padding.bottom - input.padding.top) / 2;
  const origin = input.pin ?? input.center;
  return {
    center: {
      latitude: input.pin ? latitudeFromNorthing(mercatorNorthing(origin.latitude) - offsetY * degreesPerPixel) : origin.latitude,
      longitude: origin.longitude,
    },
    zoom,
  };
}

export function isValidMapPoint(point: MapPoint | null): point is MapPoint {
  return point !== null
    && Number.isFinite(point.latitude)
    && Number.isFinite(point.longitude)
    && point.latitude >= -90
    && point.latitude <= 90
    && point.longitude >= -180
    && point.longitude <= 180;
}

export function shouldAutoFrame(input: {
  gestured: boolean;
  locked: boolean;
  customer: MapPoint | null;
  cardHeight: number;
}): boolean {
  return !input.gestured && !input.locked && isValidMapPoint(input.customer) && input.cardHeight > 0;
}

/** Polling updates markers only. Zimbabwe is the unlocked fallback, not a later reset. */
export function shouldMoveHomeCamera(
  reason: 'fallback' | 'customer' | 'poll' | 'recenter',
  gestured: boolean,
  locked: boolean,
): boolean {
  if (reason === 'poll') return false;
  if (reason === 'recenter') return true;
  return !gestured && !locked;
}
