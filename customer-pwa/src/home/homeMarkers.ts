import { isNearbyRiderPointExpired, nearbyMetres, type NearbyMarker } from './nearby.ts';
import type { MapPoint } from './camera.ts';

export const HOME_MOTORCYCLE_WIDTH = 52;
export const HOME_CLUSTER_RADIUS = 64;
const ESTIMATED_SPEED_KMH = 25;

export type RiderMapMarker = Omit<NearbyMarker, 'expiresAt'> & {
  /** Offer coordinates are server-controlled and do not include an expiry. */
  expiresAt: string | null;
  pickupEtaSeconds?: number | null;
};

function markerExpired(point: RiderMapMarker, now: Date): boolean {
  return point.expiresAt !== null && isNearbyRiderPointExpired({ ...point, expiresAt: point.expiresAt }, now);
}

/** Use server ETA for offer-only points; otherwise estimate from nearby coordinates. */
export function pickupEtaLabel(customer: MapPoint | null, point: RiderMapMarker, now = new Date()): string | null {
  if (!customer || !Number.isFinite(customer.latitude) || !Number.isFinite(customer.longitude)
    || Math.abs(customer.latitude) > 90 || Math.abs(customer.longitude) > 180
    || markerExpired(point, now)) return null;
  if (point.expiresAt === null) {
    const seconds = point.pickupEtaSeconds;
    return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
      ? `${Math.max(1, Math.ceil(seconds / 60))} min away` : null;
  }
  const metres = nearbyMetres(customer, point);
  if (!Number.isFinite(metres)) return null;
  return `${Math.max(1, Math.ceil(metres / (ESTIMATED_SPEED_KMH * 1000 / 60)))} min away`;
}

export type ProjectedRider = { point: RiderMapMarker; x: number; y: number };
export type HomeMarkerGroup = { anchor: ProjectedRider; members: ProjectedRider[] };

/** Input is closest-first. Keep each group anchored on a real rider, including the nearest. */
export function groupHomeMarkers(points: readonly ProjectedRider[], now = new Date()): HomeMarkerGroup[] {
  const groups: HomeMarkerGroup[] = [];
  for (const point of points) {
    if (markerExpired(point.point, now) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    const group = groups.find(({ anchor }) => Math.hypot(anchor.x - point.x, anchor.y - point.y) < HOME_CLUSTER_RADIUS);
    if (group) group.members.push(point);
    else groups.push({ anchor: point, members: [point] });
  }
  return groups;
}

/** Co-located riders cannot be separated by zoom, so reveal the group details instead. */
export function canExpandHomeGroup(group: HomeMarkerGroup, zoom: number): boolean {
  const { point: anchor } = group.anchor;
  return zoom < 20 && group.members.some(({ point }) => point.latitude !== anchor.latitude || point.longitude !== anchor.longitude);
}
