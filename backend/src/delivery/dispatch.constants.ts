export const GPS_FRESH_MS = 60_000;
export const OFFER_TTL_MS = 5 * 60 * 1000;
export const DISPATCH_POLL_MS = 2_000;
export const DISPATCH_SCAN_SEARCHES = 20;
export const DISPATCH_SCAN_RIDERS = 50;
export const DISPATCH_ROUND_RADII_METRES = [2_000, 5_000, 10_000] as const;
/** First step is immediate. The second and third steps widen the radius. */
export const DISPATCH_ROUND_DELAYS_MS = [0, 20_000, 40_000] as const;
export const DISPATCH_RADIUS_MIN_METRES = 1_000;
export const DISPATCH_RADIUS_MAX_METRES = 30_000;
export const DISPATCH_RADIUS_DEFAULT_METRES = 10_000;

export function gpsIsFresh(updatedAt: Date, now: Date): boolean {
  return updatedAt.getTime() > now.getTime() - GPS_FRESH_MS;
}

export function offerIsOpen(expiresAt: Date, now: Date): boolean {
  return expiresAt.getTime() > now.getTime();
}

