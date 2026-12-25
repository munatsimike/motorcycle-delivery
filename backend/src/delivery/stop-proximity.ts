import { ConflictException } from '@nestjs/common';
import type { Delivery, Prisma } from '../generated/prisma/client.js';
import { LOCATION_CAPTURE_MAX_AGE_MS } from '../rider/rider-location.js';
import { straightLineMetres } from './straight-line.js';

// Match Android's confirmation check, not its wider map exit radius.
const FIX_MAX_AGE_MS = LOCATION_CAPTURE_MAX_AGE_MS;
const MIN_RADIUS = 50;
const MAX_RADIUS = 100;
const NEED_FIX = 'A current location is required to confirm. Check your location settings and try again.';

type Fix = { latitude: number; longitude: number; accuracyMetres: number | null; capturedAt: Date | null };
type Coord = { toString(): string } | number | string | null;
type Target = {
  pickupLatitude: Coord;
  pickupLongitude: Coord;
  pickupCoordinateSource?: Delivery['pickupCoordinateSource'] | null;
  pickupPlaceId?: string | null;
  dropoffLatitude: Coord;
  dropoffLongitude: Coord;
  dropoffCoordinateSource?: Delivery['dropoffCoordinateSource'] | null;
  dropoffPlaceId?: string | null;
};

function validPoint(latitude: number, longitude: number) {
  return Number.isFinite(latitude) && Math.abs(latitude) <= 90 && Number.isFinite(longitude) && Math.abs(longitude) <= 180;
}

export function stopFixQualifies(fix: Fix | undefined, latitude: number, longitude: number, now: Date) {
  const age = fix?.capturedAt ? now.getTime() - fix.capturedAt.getTime() : NaN;
  if (!fix || !validPoint(fix.latitude, fix.longitude) || !(age >= 0 && age <= FIX_MAX_AGE_MS)) {
    return false;
  }
  const accuracy = fix.accuracyMetres ?? 0;
  if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > MAX_RADIUS) return false;
  const metres = straightLineMetres(fix.latitude, fix.longitude, latitude, longitude);
  return Number.isFinite(metres) && metres <= Math.max(MIN_RADIUS, accuracy);
}

export function assertWithinStop(fix: Fix | undefined, latitude: number, longitude: number, now: Date) {
  const age = fix?.capturedAt ? now.getTime() - fix.capturedAt.getTime() : NaN;
  if (!fix || !validPoint(fix.latitude, fix.longitude) || !(age >= 0 && age <= FIX_MAX_AGE_MS)) {
    throw new ConflictException(NEED_FIX);
  }
  const accuracy = fix.accuracyMetres ?? 0;
  if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > MAX_RADIUS) throw new ConflictException(NEED_FIX);
  const metres = straightLineMetres(fix.latitude, fix.longitude, latitude, longitude);
  if (!Number.isFinite(metres) || metres > Math.max(MIN_RADIUS, accuracy)) {
    throw new ConflictException('Move closer before confirming this stop.');
  }
}

export function unresolvedStopExempt(delivery: Target, side: 'pickup' | 'dropoff') {
  const lat = delivery[`${side}Latitude`];
  const lng = delivery[`${side}Longitude`];
  return delivery[`${side}CoordinateSource`] === 'CUSTOMER_ENTERED' && lat === null && lng === null
    && delivery[`${side}PlaceId`] === null;
}

export async function assertStopProximity(
  tx: Prisma.TransactionClient, riderId: string, delivery: Target, side: 'pickup' | 'dropoff', clock?: Date,
) {
  const lat = delivery[`${side}Latitude`];
  const lng = delivery[`${side}Longitude`];
  // Only an explicitly unresolved stop is exempt. Never use a dispatch-area centroid.
  if (unresolvedStopExempt(delivery, side)) return;
  if (lat == null || lng == null || !validPoint(Number(lat), Number(lng))) {
    throw new ConflictException('This stop has no valid coordinates. Contact support.');
  }
  // Serialize against location updates and check age after any lock wait.
  const [fix] = await tx.$queryRaw<Fix[]>`
    SELECT latitude::float8 AS latitude, longitude::float8 AS longitude,
           accuracy_metres AS "accuracyMetres", captured_at AS "capturedAt"
    FROM rider_locations WHERE rider_profile_id = ${riderId}::uuid FOR SHARE
  `;
  assertWithinStop(fix, Number(lat), Number(lng), clock ?? new Date());
}
