import { createHash } from 'node:crypto';
import type { PickupApproachView } from './pickup-approach.js';

export type CustomerGeometryState = 'new' | 'unchanged' | 'unavailable';

export type CustomerGeometryIdentity = {
  assignmentId: string;
  leg: 'collection' | 'dropoff';
  destinationLatitude: number;
  destinationLongitude: number;
  routeFetchedAt: string;
};

type RoutePoint = { latitude: number; longitude: number };

export type VersionedCustomerApproach = {
  geometry: CustomerGeometryState;
  metres?: number;
  seconds?: number | null;
  routeFetchedAt?: string;
  geometryVersion?: string;
  cursorMetres?: number;
  progress?: RoutePoint;
  /** Reusable display line from the route origin. Present only for new geometry. */
  line?: RoutePoint[];
  /** Full-path metres for each display vertex. Present only for new geometry. */
  along?: number[];
  /** Open-segment join when it is more than the progress point. */
  join?: RoutePoint[];
};

/**
 * Stable identity for one active route.
 * The hash covers the assignment, leg, destination, provider generation and
 * the display vertices, so two different roads do not share a version.
 */
export function customerGeometryVersion(
  identity: CustomerGeometryIdentity,
  display: readonly RoutePoint[],
  along: readonly number[],
): string {
  const canonical = [
    identity.assignmentId,
    identity.leg,
    identity.destinationLatitude.toFixed(6),
    identity.destinationLongitude.toFixed(6),
    identity.routeFetchedAt,
    ...display.map((point, index) => `${point.latitude.toFixed(7)},${point.longitude.toFixed(7)},${(along[index] ?? 0).toFixed(3)}`),
  ].join('\n');
  return createHash('sha256').update(canonical).digest('hex');
}

export function reusableDisplay(approach: PickupApproachView | null): { line: RoutePoint[]; along: number[] } | null {
  const line = approach?.display;
  const along = approach?.displayAlong;
  if (!line || !along || line.length < 2 || along.length !== line.length) return null;
  if (!line.every((point) => finitePoint(point)) || !along.every((value) => Number.isFinite(value) && value >= 0)) return null;
  return {
    line: line.map((point) => ({ latitude: point.latitude, longitude: point.longitude })),
    along: [...along],
  };
}

/**
 * Clients that omit geometryVersion keep today's trimmed line.
 * An empty or unknown version asks for the reusable display line once.
 * A matching version returns progress only.
 */
export function shapeCustomerApproach(
  approach: PickupApproachView | null,
  geometryVersion: string | undefined,
  identity: CustomerGeometryIdentity | null,
): PickupApproachView | VersionedCustomerApproach | null {
  if (geometryVersion === undefined) {
    if (!approach) return null;
    const view: PickupApproachView = {
      metres: approach.metres,
      seconds: approach.seconds,
      line: approach.line,
    };
    if (typeof approach.routeFetchedAt === 'string') view.routeFetchedAt = approach.routeFetchedAt;
    return view;
  }
  const display = reusableDisplay(approach);
  const progress = approach?.progress;
  if (
    !approach
    || !display
    || !identity
    || !identity.assignmentId
    || !Number.isFinite(approach.cursorMetres)
    || !progress
    || !finitePoint(progress)
    || typeof approach.routeFetchedAt !== 'string'
  ) {
    return { geometry: 'unavailable' };
  }
  const version = customerGeometryVersion({ ...identity, routeFetchedAt: approach.routeFetchedAt }, display.line, display.along);
  const shared = {
    metres: approach.metres,
    seconds: approach.seconds,
    routeFetchedAt: approach.routeFetchedAt,
    geometryVersion: version,
    cursorMetres: approach.cursorMetres,
    progress: { latitude: progress.latitude, longitude: progress.longitude },
    ...openJoin(approach.join),
  };
  if (geometryVersion === version) {
    return { geometry: 'unchanged', ...shared };
  }
  return {
    geometry: 'new',
    ...shared,
    line: display.line,
    along: display.along,
  };
}

function openJoin(join: readonly RoutePoint[] | undefined): { join?: RoutePoint[] } {
  if (!join || join.length < 2 || !join.every(finitePoint)) return {};
  return { join: join.map((point) => ({ latitude: point.latitude, longitude: point.longitude })) };
}

function finitePoint(point: RoutePoint | undefined): point is RoutePoint {
  return !!point && Number.isFinite(point.latitude) && Number.isFinite(point.longitude);
}

