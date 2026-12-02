import type { CustomerDeliveryDetail, RoutePoint } from './tracking.ts';
import { keepsRiderLocation } from './tracking.ts';

export type TrackedGeometry = {
  accountId: string;
  deliveryId: string;
  version: string;
  line: RoutePoint[];
  along: number[];
};

type Store = Map<string, TrackedGeometry>;

let geometries: Store = new Map();

function cacheKey(accountId: string, deliveryId: string): string {
  return `${accountId}\n${deliveryId}`;
}

export function clearTrackedGeometry(): void {
  geometries = new Map();
}

export function trackedGeometry(accountId: string | null, deliveryId: string): TrackedGeometry | null {
  if (!accountId) return null;
  const stored = geometries.get(cacheKey(accountId, deliveryId));
  if (!stored || stored.accountId !== accountId || stored.deliveryId !== deliveryId) return null;
  if (stored.line.length < 2 || stored.along.length !== stored.line.length) return null;
  return stored;
}

/** Empty string opts into versioning without claiming a cached line. Undefined stays on the legacy contract. */
export function trackingGeometryQuery(accountId: string | null, deliveryId: string): string {
  return trackedGeometry(accountId, deliveryId)?.version ?? '';
}

/** Undefined keeps the legacy delivery response. A string, including empty, opts into route versioning. */
export function customerDeliveryPath(deliveryId: string, geometryVersion?: string): string {
  const path = `/customers/me/deliveries/${encodeURIComponent(deliveryId)}`;
  if (geometryVersion === undefined) return path;
  return `${path}?geometryVersion=${encodeURIComponent(geometryVersion)}`;
}

export function geometryResponseCurrent(
  startedGeneration: number,
  currentGeneration: number,
  startedAccountId: string | null,
  currentAccountId: string | null,
): boolean {
  return startedGeneration === currentGeneration
    && startedAccountId !== null
    && startedAccountId === currentAccountId;
}

export function trimTrackedLine(
  line: readonly RoutePoint[],
  along: readonly number[],
  cursorMetres: number,
  progress: RoutePoint,
  join: readonly RoutePoint[] = [],
): RoutePoint[] {
  let nextIndex = line.length;
  for (let index = 0; index < line.length; index += 1) {
    if ((along[index] ?? 0) > cursorMetres + 0.5) {
      nextIndex = index;
      break;
    }
  }
  const head = join.length > 0 ? join : [progress];
  if (line[nextIndex] == null) return head.map(copyPoint);
  const drawn = head.map(copyPoint);
  for (const point of line.slice(nextIndex)) {
    const previous = drawn[drawn.length - 1];
    if (previous && samePoint(previous, point)) continue;
    drawn.push(copyPoint(point));
  }
  return drawn;
}

export function applyTrackedGeometry(
  accountId: string | null,
  delivery: CustomerDeliveryDetail,
): { delivery: CustomerDeliveryDetail; inconsistent: boolean } {
  const approach = delivery.pickupApproach;
  if (!keepsRiderLocation(delivery.status) || !approach || approach.geometry === 'unavailable') {
    if (accountId) geometries.delete(cacheKey(accountId, delivery.id));
    if (approach?.geometry === 'unavailable') {
      return { delivery: { ...delivery, pickupApproach: null }, inconsistent: false };
    }
    return { delivery, inconsistent: false };
  }
  if (approach.geometry !== 'new' && approach.geometry !== 'unchanged') {
    return { delivery, inconsistent: false };
  }
  if (!accountId || !approach.geometryVersion || approach.cursorMetres == null || !approach.progress) {
    if (accountId) geometries.delete(cacheKey(accountId, delivery.id));
    return { delivery: { ...delivery, pickupApproach: null }, inconsistent: true };
  }
  if (approach.geometry === 'new') {
    if (!approach.along || approach.along.length !== approach.line.length || approach.line.length < 2) {
      geometries.delete(cacheKey(accountId, delivery.id));
      return { delivery: { ...delivery, pickupApproach: null }, inconsistent: true };
    }
    const stored: TrackedGeometry = {
      accountId,
      deliveryId: delivery.id,
      version: approach.geometryVersion,
      line: approach.line.map(copyPoint),
      along: [...approach.along],
    };
    geometries.set(cacheKey(accountId, delivery.id), stored);
    return {
      delivery: withLine(delivery, trimTrackedLine(stored.line, stored.along, approach.cursorMetres, approach.progress, approach.join)),
      inconsistent: false,
    };
  }
  const stored = trackedGeometry(accountId, delivery.id);
  if (!stored || stored.version !== approach.geometryVersion) {
    geometries.delete(cacheKey(accountId, delivery.id));
    return { delivery: { ...delivery, pickupApproach: { ...approach, line: [] } }, inconsistent: true };
  }
  return {
    delivery: withLine(delivery, trimTrackedLine(stored.line, stored.along, approach.cursorMetres, approach.progress, approach.join)),
    inconsistent: false,
  };
}

function withLine(delivery: CustomerDeliveryDetail, line: RoutePoint[]): CustomerDeliveryDetail {
  if (!delivery.pickupApproach) return delivery;
  return { ...delivery, pickupApproach: { ...delivery.pickupApproach, line } };
}

function copyPoint(point: RoutePoint): RoutePoint {
  return { latitude: point.latitude, longitude: point.longitude };
}

function samePoint(left: RoutePoint, right: RoutePoint): boolean {
  return Math.abs(left.latitude - right.latitude) < 1e-8 && Math.abs(left.longitude - right.longitude) < 1e-8;
}
