import { isNearbyRiderPointExpired, nearbyMetres, type NearbyMarker } from './nearby.ts';
import type { MapPoint } from './camera.ts';

export const HOME_MOTORCYCLE_WIDTH = 52;
export const HOME_CLUSTER_RADIUS = 64;
const ESTIMATED_SPEED_KMH = 25;

/** A readiness estimate from the map's existing coordinates, not a routing ETA. */
export function pickupEtaLabel(customer: MapPoint | null, point: NearbyMarker, now = new Date()): string | null {
  if (!customer || !Number.isFinite(customer.latitude) || !Number.isFinite(customer.longitude)
    || Math.abs(customer.latitude) > 90 || Math.abs(customer.longitude) > 180
    || isNearbyRiderPointExpired(point, now)) return null;
  const metres = nearbyMetres(customer, point);
  if (!Number.isFinite(metres)) return null;
  return `~${Math.max(1, Math.ceil(metres / (ESTIMATED_SPEED_KMH * 1000 / 60)))} min away`;
}

export type ProjectedRider = { point: NearbyMarker; x: number; y: number };
export type HomeMarkerGroup = { anchor: ProjectedRider; members: ProjectedRider[] };

/** Input is closest-first. Keep each group anchored on a real rider, including the nearest. */
export function groupHomeMarkers(points: readonly ProjectedRider[], now = new Date()): HomeMarkerGroup[] {
  const groups: HomeMarkerGroup[] = [];
  for (const point of points) {
    if (isNearbyRiderPointExpired(point.point, now) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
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
