/** Small blue dot for the customer's own device location. Never a motorcycle. */
export const CUSTOMER_LOCATION_DOT = {
  fillColor: '#1A73E8',
  fillOpacity: 1,
  strokeColor: '#FFFFFF',
  strokeWeight: 2,
  scale: 6,
} as const;

export function customerLocationIcon<T>(circle: T): {
  path: T;
  fillColor: string;
  fillOpacity: number;
  strokeColor: string;
  strokeWeight: number;
  scale: number;
} {
  return { path: circle, ...CUSTOMER_LOCATION_DOT };
}

/** A blue full-body silhouette rasterized as a high-density PNG. Keep the dot as the fallback. */
export const CUSTOMER_LOCATION_AVATAR_SIZE = 30;
// Place the silhouette's feet at the actual location.
export const CUSTOMER_LOCATION_AVATAR_ANCHOR = { x: 15, y: 29 } as const;
export const CUSTOMER_LOCATION_AVATAR_URL = 'data:image/png;base64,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';

export function customerLocationAvatarIcon<TSize, TPoint>(scaledSize: TSize, anchor: TPoint) {
  return { url: CUSTOMER_LOCATION_AVATAR_URL, scaledSize, anchor };
}

/** A decorative marker must never prevent the map from rendering. */
export function applyCustomerLocationAvatar(
  marker: { setIcon: (icon: unknown) => void },
  makeAvatar: () => unknown,
  fallback: unknown,
): boolean {
  try {
    marker.setIcon(makeAvatar());
    return true;
  } catch {
    try { marker.setIcon(fallback); } catch { /* Leave the map usable. */ }
    return false;
  }
}
