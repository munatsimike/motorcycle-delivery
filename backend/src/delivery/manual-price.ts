import { CoordinateSource } from '../generated/prisma/client.js';

export const MANUAL_PRICE_CAPABILITY = 'manual-price';

/** Disabled unless operations explicitly turn the booking mode on. */
export function manualPriceBookingsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MANUAL_PRICE_BOOKINGS_ENABLED?.trim().toLowerCase() === 'true';
}

export function normalizedAddressKey(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\s+/g, ' ').toLowerCase();
  return text.length > 0 ? text : null;
}

type PointValue = string | number | { toFixed(digits: number): string } | null | undefined;

export function coordinatePairPresent(latitude: PointValue, longitude: PointValue): boolean {
  return latitude != null && latitude !== '' && longitude != null && longitude !== '';
}

export function confirmedDispatchArea(delivery: {
  dispatchLatitude?: PointValue;
  dispatchLongitude?: PointValue;
  dispatchAreaLabel?: string | null;
}): boolean {
  return coordinatePairPresent(delivery.dispatchLatitude, delivery.dispatchLongitude)
    && typeof delivery.dispatchAreaLabel === 'string'
    && delivery.dispatchAreaLabel.trim().length > 0;
}

/**
 * Exact pickup coordinates dispatch as they do today.
 * An unresolved pickup dispatches only from a confirmed area stored separately.
 * Callers that have not loaded the coordinate columns keep the previous behaviour.
 */
export function dispatchSearchReady(delivery: {
  pickupLatitude?: PointValue;
  pickupLongitude?: PointValue;
  dispatchLatitude?: PointValue;
  dispatchLongitude?: PointValue;
  dispatchAreaLabel?: string | null;
}): boolean {
  const knowsPoint = 'pickupLatitude' in delivery || 'pickupLongitude' in delivery || 'dispatchLatitude' in delivery;
  if (!knowsPoint) return true;
  if (coordinatePairPresent(delivery.pickupLatitude, delivery.pickupLongitude)) return true;
  return confirmedDispatchArea(delivery);
}

export function manualPriceDelivery(delivery: {
  pickupCoordinateSource?: string | null;
  dropoffCoordinateSource?: string | null;
  pickupLatitude?: PointValue;
  dropoffLatitude?: PointValue;
}): boolean {
  if (
    delivery.pickupCoordinateSource === CoordinateSource.CUSTOMER_ENTERED
    || delivery.dropoffCoordinateSource === CoordinateSource.CUSTOMER_ENTERED
  ) {
    return true;
  }
  if ('pickupLatitude' in delivery && (delivery.pickupLatitude == null || delivery.pickupLatitude === '')) return true;
  if ('dropoffLatitude' in delivery && (delivery.dropoffLatitude == null || delivery.dropoffLatitude === '')) return true;
  return false;
}

export function riderCapabilities(header: string | string[] | undefined): ReadonlySet<string> {
  const raw = Array.isArray(header) ? header.join(',') : header ?? '';
  return new Set(raw.split(',').map((item) => item.trim().toLowerCase()).filter((item) => item.length > 0));
}

export function acceptsManualPrice(capabilities: ReadonlySet<string> | undefined): boolean {
  return capabilities?.has(MANUAL_PRICE_CAPABILITY) === true;
}

/** One device's registration. A rider's other devices do not grant this one support. */
export function riderOpportunityDeviceWhere(riderProfileId: string, manual: boolean): {
  invalidatedAt: null;
  riderProfileId: string;
  manualPrice?: true;
} {
  return {
    invalidatedAt: null,
    riderProfileId,
    ...(manual ? { manualPrice: true as const } : {}),
  };
}
