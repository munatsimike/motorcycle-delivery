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
export const CUSTOMER_LOCATION_AVATAR_SIZE = 26;
// Place the silhouette's feet at the actual location.
export const CUSTOMER_LOCATION_AVATAR_ANCHOR = { x: 13, y: 25 } as const;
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
