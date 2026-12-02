import { Logger } from '@nestjs/common';
import { createActiveLegCache, type ActiveRouteQuery } from './active-route.js';
import { GPS_FRESH_MS } from './dispatch.constants.js';
import { createGeoapifyClient, sampleRoadLine, type RoadRoute, type RouteManeuver } from './geoapify.js';

const logger = new Logger('PickupApproach');
const METRES_PER_DEGREE = 111_320;
export const OFF_ROUTE_PRECISE_METRES = 25;
export const OFF_ROUTE_METRES = 45;
export const OFF_ROUTE_LOOSE_METRES = 80;
export const OFF_ROUTE_PRECISE_ACCURACY_METRES = 15;
export const OFF_ROUTE_ACCURACY_METRES = 40;

export const PICKUP_APPROACH = Symbol('PICKUP_APPROACH');
export const PICKUP_APPROACH_CELL = 0.0015;
export const PICKUP_APPROACH_MAX_AGE_MS = 3 * 60 * 1000;
export const PICKUP_APPROACH_FAILURE_MS = 30 * 1000;
export const PICKUP_APPROACH_LINE_LIMIT = 40;
/** GPS accuracy is metres. Values outside this range are treated as missing. */
export const ACCURACY_MAX_METRES = 1_000;
const CACHE_LIMIT = 100;

export type PickupApproachView = {
  metres: number;
  /** Travel time from the stored manoeuvres. Null when those times are missing. */
  seconds: number | null;
  line: Array<{ latitude: number; longitude: number }>;
  path?: Array<{ latitude: number; longitude: number }>;
  steps?: RouteManeuver[];
  /** When the stored geometry was fetched. This is not a live traffic update. */
  routeFetchedAt?: string;
  /** True when the drawn path length is within 5% of the provider distance. */
  distanceConsistent?: boolean;
  /** Full simplified display line. Customer versioning only. Not a rider field. */
  display?: Array<{ latitude: number; longitude: number }>;
  /** Distance of each display vertex along the full provider path, in metres. */
  displayAlong?: number[];
  /** Cursor along the full provider path, in metres. */
  cursorMetres?: number;
  /** Point on the full provider path at the cursor. */
  progress?: { latitude: number; longitude: number };
  /** Open-segment join. The first point is the progress point. */
  join?: Array<{ latitude: number; longitude: number }>;
};

export type PickupApproachQuery = {
  riderProfileId: string;
  riderLatitude: number;
  riderLongitude: number;
  pickupLatitude: number;
  pickupLongitude: number;
  accuracyMetres?: number | null;
  /** Set for a live delivery leg. Offers stay on the cell cache. */
  deliveryId?: string;
  leg?: 'collection' | 'dropoff';
  fixObservedAt?: number | string | null;
  /**
   * Rider navigation confirms a deviation on one fix and receives the sampled
   * road line. Customer tracking keeps the two-fix rule and the display line.
   */
  audience?: 'customer' | 'rider';
};

export type PickupApproachLookup = {
  lookup(query: PickupApproachQuery): Promise<PickupApproachView | null>;
  /** Drops every active leg for a delivery that has ended, changed rider, or changed leg. */
  forgetDelivery?(deliveryId: string): void;
  activeRouteCount?(): number;
};

type CacheEntry = {
  approach: PickupApproachView | null;
  at: number;
};

type ApproachFlight = {
  promise: Promise<PickupApproachView | null>;
  ticket: number;
  riderLatitude: number;
  riderLongitude: number;
};

/**
 * Accuracy is the rider fix radius in metres. Missing, non-numeric, non-positive,
 * and implausibly large values stay unset so the loose corridor is used.
 * A timestamp older than the live GPS window is stale and is also unset.
 * Omitting the timestamp keeps a valid radius, which is the case for a fix just received.
 */
export function usableAccuracyMetres(
  value: unknown,
  updatedAt?: number | Date | string | null,
  now = Date.now(),
): number | null {
  const metres = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(metres) || metres <= 0 || metres > ACCURACY_MAX_METRES) {
    return null;
  }
  if (updatedAt != null && updatedAt !== '') {
    const time = updatedAt instanceof Date ? updatedAt.getTime() : new Date(updatedAt).getTime();
    if (!Number.isFinite(time) || now - time > GPS_FRESH_MS || time - now > 5_000) {
      return null;
    }
  }
  return metres;
}

/** An older in-flight route must not replace a route started after it. */
export function shouldKeepApproachResult(ticket: number, latestTicket: number | undefined): boolean {
  return latestTicket === ticket;
}

export function approachCell(value: number): number {
  return Math.round(value / PICKUP_APPROACH_CELL) * PICKUP_APPROACH_CELL;
}

export function pickupApproachKey(query: PickupApproachQuery): string {
  return [
    query.riderProfileId,
    approachCell(query.riderLatitude).toFixed(4),
    approachCell(query.riderLongitude).toFixed(4),
    query.pickupLatitude.toFixed(5),
    query.pickupLongitude.toFixed(5),
  ].join('|');
}

export function createPickupApproachCache(
  route: (
    fromLatitude: number,
    fromLongitude: number,
    toLatitude: number,
    toLongitude: number,
  ) => Promise<RoadRoute>,
  now: () => number = Date.now,
): PickupApproachLookup {
  const cache = new Map<string, CacheEntry>();
  const inflight = new Map<string, ApproachFlight>();
  const latestTicket = new Map<string, number>();
  let tickets = 0;
  const active = createActiveLegCache(
    async (query) => {
      const road = await route(
        query.riderLatitude,
        query.riderLongitude,
        query.pickupLatitude,
        query.pickupLongitude,
      );
      const approach = toApproach(road);
      const cellKey = pickupApproachKey(query);
      if (approach && !inflight.has(cellKey)) {
        remember(cache, cellKey, approach, now());
      }
      return road;
    },
    (query) => {
      const saved = cache.get(pickupApproachKey(query));
      if (!saved?.approach || now() - saved.at >= PICKUP_APPROACH_MAX_AGE_MS) return null;
      return { approach: saved.approach, at: saved.at };
    },
    now,
  );
  return {
    forgetDelivery(deliveryId: string) {
      active.forgetDelivery(deliveryId);
    },
    activeRouteCount() {
      return active.size();
    },
    async lookup(query) {
      if (!usableQuery(query)) {
        return null;
      }
      const checked: PickupApproachQuery = {
        ...query,
        accuracyMetres: usableAccuracyMetres(query.accuracyMetres, null, now()),
      };
      if (checked.deliveryId && checked.leg) {
        return active.lookup(checked as ActiveRouteQuery, offRouteCorridorMetres(checked.accuracyMetres));
      }
      const key = pickupApproachKey(checked);
      for (;;) {
        const cached = cachedApproach(cache, key, now());
        if (cached !== undefined && !outsideCachedCorridor(checked, cached)) {
          return cached;
        }
        const pending = inflight.get(key);
        if (pending) {
          const shared = await pending.promise;
          const ownsFlight = pending.riderLatitude === checked.riderLatitude
            && pending.riderLongitude === checked.riderLongitude;
          if (ownsFlight || !outsideCachedCorridor(checked, shared)) {
            return shared;
          }
          continue;
        }
        const ticket = tickets + 1;
        tickets = ticket;
        latestTicket.set(key, ticket);
        const work = loadApproach(route, checked)
          .then((approach) => {
            if (shouldKeepApproachResult(ticket, latestTicket.get(key))) {
              remember(cache, key, approach, now());
            }
            return approach;
          })
          .finally(() => {
            const current = inflight.get(key);
            if (current?.ticket === ticket) {
              inflight.delete(key);
            }
          });
        inflight.set(key, {
          promise: work,
          ticket,
          riderLatitude: checked.riderLatitude,
          riderLongitude: checked.riderLongitude,
        });
        return work;
      }
    },
  };
}

function cachedApproach(
  cache: Map<string, CacheEntry>,
  key: string,
  at: number,
): PickupApproachView | null | undefined {
  const saved = cache.get(key);
  if (!saved) {
    return undefined;
  }
  const maxAge = saved.approach ? PICKUP_APPROACH_MAX_AGE_MS : PICKUP_APPROACH_FAILURE_MS;
  if (at - saved.at >= maxAge) {
    return undefined;
  }
  return saved.approach;
}

async function loadApproach(
  route: (
    fromLatitude: number,
    fromLongitude: number,
    toLatitude: number,
    toLongitude: number,
  ) => Promise<RoadRoute>,
  query: PickupApproachQuery,
): Promise<PickupApproachView | null> {
  try {
    const road = await route(
      query.riderLatitude,
      query.riderLongitude,
      query.pickupLatitude,
      query.pickupLongitude,
    );
    return toApproach(road);
  } catch {
    return null;
  }
}

export function createGeoapifyPickupApproach(): PickupApproachLookup {
  const client = createGeoapifyClient();
  return createPickupApproachCache((fromLatitude, fromLongitude, toLatitude, toLongitude) => (
    client.route(fromLatitude, fromLongitude, toLatitude, toLongitude)
  ));
}

export function offRouteCorridorMetres(accuracyMetres: number | null | undefined): number {
  if (typeof accuracyMetres === 'number' && Number.isFinite(accuracyMetres) &&
    accuracyMetres > 0 && accuracyMetres <= OFF_ROUTE_PRECISE_ACCURACY_METRES) {
    return OFF_ROUTE_PRECISE_METRES;
  }
  if (accuracyMetres == null || !Number.isFinite(accuracyMetres) || accuracyMetres > OFF_ROUTE_ACCURACY_METRES) {
    return OFF_ROUTE_LOOSE_METRES;
  }
  return OFF_ROUTE_METRES;
}

function outsideCachedCorridor(query: PickupApproachQuery, approach: PickupApproachView | null): boolean {
  if (!approach) {
    return false;
  }
  const line = approach.path && approach.path.length > 1 ? approach.path : approach.line;
  if (line.length < 2) {
    return false;
  }
  const distance = distanceToPathMetres(query.riderLatitude, query.riderLongitude, line);
  const corridor = offRouteCorridorMetres(query.accuracyMetres);
  if (distance <= corridor) {
    return false;
  }
  logger.debug(
    `pickup route cache bypassed distanceM=${Math.round(distance)} corridorM=${corridor} accuracyM=${
      query.accuracyMetres ?? '-'
    }`,
  );
  return true;
}

function distanceToPathMetres(
  latitude: number,
  longitude: number,
  path: Array<{ latitude: number; longitude: number }>,
): number {
  let best = Number.POSITIVE_INFINITY;
  for (let index = 0; index < path.length - 1; index += 1) {
    const distance = distanceToSegmentMetres(latitude, longitude, path[index], path[index + 1]);
    if (distance < best) {
      best = distance;
    }
  }
  return best;
}

function distanceToSegmentMetres(
  latitude: number,
  longitude: number,
  start: { latitude: number; longitude: number },
  end: { latitude: number; longitude: number },
): number {
  const endLocal = localMetres(end.latitude, end.longitude, start.latitude, start.longitude);
  const point = localMetres(latitude, longitude, start.latitude, start.longitude);
  const lengthSquared = endLocal.north * endLocal.north + endLocal.east * endLocal.east;
  const fraction = lengthSquared < 0.25
    ? 0
    : Math.min(1, Math.max(0, (point.north * endLocal.north + point.east * endLocal.east) / lengthSquared));
  return Math.hypot(point.north - endLocal.north * fraction, point.east - endLocal.east * fraction);
}

function localMetres(latitude: number, longitude: number, originLatitude: number, originLongitude: number) {
  return {
    north: (latitude - originLatitude) * METRES_PER_DEGREE,
    east: (longitude - originLongitude) * METRES_PER_DEGREE * Math.cos((originLatitude * Math.PI) / 180),
  };
}

function usableQuery(query: PickupApproachQuery): boolean {
  return query.riderProfileId.trim().length > 0 && [
    query.riderLatitude,
    query.riderLongitude,
    query.pickupLatitude,
    query.pickupLongitude,
  ].every((value) => Number.isFinite(value));
}

function toApproach(road: RoadRoute): PickupApproachView | null {
  if (!Number.isFinite(road.metres) || road.metres < 0 || road.seconds == null || road.seconds < 0) {
    return null;
  }
  const path = roadPoints(road.line);
  const line = roadPoints(sampleRoadLine(road.line, PICKUP_APPROACH_LINE_LIMIT));
  return {
    metres: road.metres,
    seconds: Math.round(road.seconds),
    line,
    path,
    steps: road.steps,
  };
}

function roadPoints(line: Array<[number, number]>): Array<{ latitude: number; longitude: number }> {
  return line.flatMap(([longitude, latitude]) => (
    Number.isFinite(latitude) && Number.isFinite(longitude) ? [{ latitude, longitude }] : []
  ));
}

function remember(cache: Map<string, CacheEntry>, key: string, approach: PickupApproachView | null, at: number) {
  cache.delete(key);
  cache.set(key, { approach, at });
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (!oldest) {
      return;
    }
    cache.delete(oldest);
  }
}
