import { DISPLAY_TOLERANCE_METRES, displayRoute, trimDisplay, type RoutePoint } from './route-geometry.js';
import type { RoadRoute, RouteManeuver } from './geoapify.js';
import type { PickupApproachQuery, PickupApproachView } from './pickup-approach.js';

const METRES_PER_DEGREE = 111_320;
export const ACTIVE_ROUTE_MAX_AGE_MS = 15 * 60 * 1000;
export const ACTIVE_ROUTE_LIMIT = 100;
export const ACTIVE_LOOKBEHIND_METRES = 40;
export const ACTIVE_LOOKAHEAD_METRES = 400;
export const ACTIVE_REVERSE_METRES = 40;
/** At most this many provider calls while routing is failing. */
export const ACTIVE_OUTAGE_WINDOW_MS = 10 * 60 * 1000;
export const ACTIVE_OUTAGE_ATTEMPT_LIMIT = 3;
export const ACTIVE_DISTANCE_TOLERANCE = 0.05;

export type ActiveRouteLeg = 'collection' | 'dropoff';

export type ActiveRouteQuery = PickupApproachQuery & {
  deliveryId: string;
  leg: ActiveRouteLeg;
  fixObservedAt?: number | string | null;
};

type Point = { latitude: number; longitude: number };

type Projection = {
  alongMetres: number;
  crossMetres: number;
  segmentIndex: number;
};

type StoredRoute = {
  path: Point[];
  display: RoutePoint[];
  displayAlong: number[];
  displayTolerance: number;
  steps: RouteManeuver[];
  providerMetres: number;
  providerSeconds: number | null;
  pathMetres: number;
  consistent: boolean;
  fetchedAt: number;
};

type ActiveRecord = {
  route: StoredRoute | null;
  cursorMetres: number;
  suppressed: boolean;
  attempts: number[];
  lastFixKey: string | null;
  pendingOff: string | null;
  pendingReverse: string | null;
};

type CellHit = { approach: PickupApproachView; at: number };

export function activeRouteKey(query: ActiveRouteQuery): string {
  return [
    query.riderProfileId,
    query.deliveryId,
    query.leg,
    query.pickupLatitude.toFixed(5),
    query.pickupLongitude.toFixed(5),
  ].join('|');
}

export function createActiveLegCache(
  load: (query: ActiveRouteQuery) => Promise<RoadRoute>,
  readCell: (query: ActiveRouteQuery) => CellHit | null,
  now: () => number,
) {
  const records = new Map<string, ActiveRecord>();
  const inflight = new Map<string, { promise: Promise<PickupApproachView | null>; ticket: number }>();
  const latestTicket = new Map<string, number>();
  let tickets = 0;

  function touch(key: string, record: ActiveRecord) {
    records.delete(key);
    records.set(key, record);
    while (records.size > ACTIVE_ROUTE_LIMIT) {
      const oldest = records.keys().next().value;
      if (!oldest) return;
      records.delete(oldest);
    }
  }

  function budgetOpen(record: ActiveRecord | undefined, at: number) {
    const recent = (record?.attempts ?? []).filter((attempt) => at - attempt < ACTIVE_OUTAGE_WINDOW_MS);
    return recent.length < ACTIVE_OUTAGE_ATTEMPT_LIMIT;
  }

  function noteFailure(record: ActiveRecord, at: number) {
    record.attempts = [
      ...record.attempts.filter((attempt) => at - attempt < ACTIVE_OUTAGE_WINDOW_MS),
      at,
    ];
  }

  return {
    async lookup(query: ActiveRouteQuery, corridorMetres: number): Promise<PickupApproachView | null> {
      const key = activeRouteKey(query);
      const at = now();
      {
        const record = records.get(key);
        const decision = decide(record, query, corridorMetres, at);
        if (decision.action === 'reuse' && record?.route && !record.suppressed) {
          record.cursorMetres = decision.cursorMetres;
          record.pendingOff = decision.pendingOff;
          record.pendingReverse = decision.pendingReverse;
          record.lastFixKey = decision.fixKey;
          touch(key, record);
          return present(record);
        }
        if (!budgetOpen(record, at)) {
          if (record?.route && !record.suppressed) return present(record);
          return null;
        }
        releaseOtherLegs(query.deliveryId, key);
        const pending = inflight.get(key);
        if (pending) return pending.promise;
        const ticket = ++tickets;
        latestTicket.set(key, ticket);
        const work = fetchRoute(load, readCell, query, corridorMetres, at, !record?.route)
          .then((stored) => {
            const current = records.get(key) ?? emptyRecord();
            if (latestTicket.get(key) !== ticket) return stored ? presentRecord(stored, query, corridorMetres) : null;
            if (!stored) {
              noteFailure(current, at);
              if (decision.suppress) current.suppressed = true;
              touch(key, current);
              return current.route && !current.suppressed ? present(current) : null;
            }
            current.route = stored;
            current.suppressed = false;
            current.attempts = [];
            current.pendingOff = null;
            current.pendingReverse = null;
            current.lastFixKey = fixKey(query);
            current.cursorMetres = placementCursor(stored.path, query, corridorMetres);
            touch(key, current);
            return present(current);
          })
          .finally(() => {
            const flight = inflight.get(key);
            if (flight?.ticket === ticket) inflight.delete(key);
          });
        inflight.set(key, { promise: work, ticket });
        return work;
      }
    },
    forgetDelivery(deliveryId: string) {
      for (const key of new Set([...records.keys(), ...latestTicket.keys(), ...inflight.keys()])) {
        if (deliveryIdFrom(key) !== deliveryId) continue;
        records.delete(key);
        inflight.delete(key);
        latestTicket.set(key, ++tickets);
      }
    },
    size() {
      return records.size;
    },
  };

  function releaseOtherLegs(deliveryId: string, keep: string) {
    for (const key of new Set([...records.keys(), ...latestTicket.keys()])) {
      if (key === keep || deliveryIdFrom(key) !== deliveryId) continue;
      records.delete(key);
      latestTicket.set(key, ++tickets);
    }
  }
}

function decide(
  record: ActiveRecord | undefined,
  query: ActiveRouteQuery,
  corridorMetres: number,
  at: number,
): {
  action: 'reuse' | 'fetch';
  cursorMetres: number;
  pendingOff: string | null;
  pendingReverse: string | null;
  fixKey: string | null;
  suppress: boolean;
} {
  const identity = fixKey(query);
  if (!record?.route || record.route.path.length < 2) {
    return blank('fetch', identity);
  }
  if (record.suppressed) {
    return { ...blank('fetch', identity), suppress: true };
  }
  if (at - record.route.fetchedAt >= ACTIVE_ROUTE_MAX_AGE_MS) {
    return { ...blank('fetch', identity), cursorMetres: record.cursorMetres };
  }
  const progress = classifyProgress(record.route.path, record.cursorMetres, query.riderLatitude, query.riderLongitude, corridorMetres);
  if (progress.kind === 'on' || progress.kind === 'ahead') {
    return {
      action: 'reuse',
      cursorMetres: progress.kind === 'ahead' ? progress.alongMetres : Math.max(record.cursorMetres, progress.alongMetres),
      pendingOff: null,
      pendingReverse: null,
      fixKey: identity,
      suppress: false,
    };
  }
  if (identity === record.lastFixKey) {
    return {
      action: 'reuse',
      cursorMetres: record.cursorMetres,
      pendingOff: record.pendingOff,
      pendingReverse: record.pendingReverse,
      fixKey: identity,
      suppress: false,
    };
  }
  if (progress.kind === 'reverse') {
    if (record.pendingReverse && record.pendingReverse !== identity) {
      return { ...blank('fetch', identity), suppress: true };
    }
    return {
      action: 'reuse',
      cursorMetres: record.cursorMetres,
      pendingOff: null,
      pendingReverse: identity,
      fixKey: identity,
      suppress: false,
    };
  }
  if (record.pendingOff && record.pendingOff !== identity) {
    return { ...blank('fetch', identity), suppress: true };
  }
  return {
    action: 'reuse',
    cursorMetres: record.cursorMetres,
    pendingOff: identity,
    pendingReverse: null,
    fixKey: identity,
    suppress: false,
  };
}

function blank(action: 'fetch', identity: string) {
  return {
    action,
    cursorMetres: 0,
    pendingOff: null,
    pendingReverse: null,
    fixKey: identity,
    suppress: false,
  };
}

async function fetchRoute(
  load: (query: ActiveRouteQuery) => Promise<RoadRoute>,
  readCell: (query: ActiveRouteQuery) => CellHit | null,
  query: ActiveRouteQuery,
  corridorMetres: number,
  at: number,
  promote: boolean,
): Promise<StoredRoute | null> {
  const cell = promote ? readCell(query) : null;
  const promoted = cell && !outside(query, cell.approach, corridorMetres) ? storeFromView(cell.approach, cell.at) : null;
  if (promoted && classifyProgress(promoted.path, 0, query.riderLatitude, query.riderLongitude, corridorMetres).kind === 'on') {
    return promoted;
  }
  try {
    return storeFromRoad(await load(query), at);
  } catch {
    return null;
  }
}

function present(record: ActiveRecord): PickupApproachView | null {
  if (!record.route || record.suppressed || record.route.path.length < 2) return null;
  const remaining = trimPath(record.route.path, record.cursorMetres);
  const metres = pathLength(remaining);
  return {
    metres,
    seconds: remainingManeuverSeconds(record.route.path, record.route.steps, record.cursorMetres),
    line: renderLine(record.route, record.cursorMetres),
    path: remaining,
    steps: record.route.steps,
    routeFetchedAt: new Date(record.route.fetchedAt).toISOString(),
    distanceConsistent: record.route.consistent,
  };
}

function presentRecord(stored: StoredRoute, query: ActiveRouteQuery, corridorMetres: number): PickupApproachView {
  const cursor = placementCursor(stored.path, query, corridorMetres);
  return present({
    route: stored,
    cursorMetres: cursor,
    suppressed: false,
    attempts: [],
    lastFixKey: null,
    pendingOff: null,
    pendingReverse: null,
  }) ?? {
    metres: stored.pathMetres,
    seconds: remainingManeuverSeconds(stored.path, stored.steps, 0),
    line: renderLine(stored, cursor),
    path: stored.path,
    steps: stored.steps,
    routeFetchedAt: new Date(stored.fetchedAt).toISOString(),
    distanceConsistent: stored.consistent,
  };
}

function placementCursor(path: Point[], query: ActiveRouteQuery, corridorMetres: number) {
  const progress = classifyProgress(path, 0, query.riderLatitude, query.riderLongitude, corridorMetres);
  return progress.kind === 'off' ? 0 : progress.alongMetres;
}

export function classifyProgress(
  path: Point[],
  cursorMetres: number,
  latitude: number,
  longitude: number,
  corridorMetres: number,
): { kind: 'on' | 'ahead' | 'reverse' | 'off'; alongMetres: number } {
  const windowHit = nearestCursorInCorridor(
    path,
    latitude,
    longitude,
    cursorMetres - ACTIVE_LOOKBEHIND_METRES,
    cursorMetres + ACTIVE_LOOKAHEAD_METRES,
    corridorMetres,
    cursorMetres,
  );
  if (windowHit && !foldedBack(path, cursorMetres, windowHit.alongMetres)) {
    return { kind: 'on', alongMetres: windowHit.alongMetres };
  }
  const behind = closestProjection(
    path,
    latitude,
    longitude,
    0,
    Math.max(0, cursorMetres - ACTIVE_REVERSE_METRES),
    cursorMetres,
  );
  if (behind && behind.crossMetres <= corridorMetres && cursorMetres - behind.alongMetres > ACTIVE_REVERSE_METRES) {
    return { kind: 'reverse', alongMetres: behind.alongMetres };
  }
  if (windowHit) return { kind: 'reverse', alongMetres: cursorMetres };
  const ahead = firstWithinCorridor(
    path,
    latitude,
    longitude,
    cursorMetres + ACTIVE_LOOKAHEAD_METRES,
    Number.POSITIVE_INFINITY,
    corridorMetres,
  );
  if (ahead && continuedForward(path, cursorMetres, ahead.alongMetres)) {
    return { kind: 'ahead', alongMetres: ahead.alongMetres };
  }
  return { kind: 'off', alongMetres: cursorMetres };
}

/** A later visit to the same junction has a much longer path than the straight-line gap. */
function foldedBack(path: Point[], cursorMetres: number, alongMetres: number): boolean {
  if (alongMetres <= cursorMetres) return false;
  const advance = alongMetres - cursorMetres;
  return geographicMetres(path, cursorMetres, alongMetres) * 2 < advance;
}

/**
 * A gap resume has to keep moving in the route's current direction.
 * A U-turn, loop, or crossing that sits behind the cursor fails this check.
 */
function continuedForward(path: Point[], cursorMetres: number, alongMetres: number): boolean {
  if (foldedBack(path, cursorMetres, alongMetres)) return false;
  return travelComponent(path, cursorMetres, alongMetres) >= ACTIVE_LOOKAHEAD_METRES * 0.75;
}

function travelComponent(path: Point[], cursorMetres: number, alongMetres: number): number {
  const origin = pointAlong(path, cursorMetres);
  const probe = pointAlong(path, cursorMetres + 20);
  const target = pointAlong(path, alongMetres);
  if (!origin || !probe || !target) return 0;
  const direction = offsetMetres(origin, probe);
  const movement = offsetMetres(origin, target);
  const length = Math.hypot(direction.east, direction.north);
  if (length < 1) return Math.hypot(movement.east, movement.north);
  return (movement.east * direction.east + movement.north * direction.north) / length;
}

export function trimPath(path: Point[], alongMetres: number): Point[] {
  if (path.length === 0 || alongMetres <= 0) return path.map((point) => ({ ...point }));
  let travelled = 0;
  for (let index = 0; index < path.length - 1; index += 1) {
    const start = path[index];
    const end = path[index + 1];
    if (!start || !end) continue;
    const length = segmentMetres(start, end);
    if (travelled + length < alongMetres && index < path.length - 2) {
      travelled += length;
      continue;
    }
    const fraction = length < 0.5 ? 0 : Math.min(1, Math.max(0, (alongMetres - travelled) / length));
    if (fraction >= 1) return path.slice(index + 1).map((point) => ({ ...point }));
    return [interpolate(start, end, fraction), ...path.slice(index + 1).map((point) => ({ ...point }))];
  }
  const last = path[path.length - 1];
  return last ? [{ ...last }] : [];
}

export function pathLength(path: Point[]): number {
  let total = 0;
  for (let index = 0; index < path.length - 1; index += 1) {
    const start = path[index];
    const end = path[index + 1];
    if (start && end) total += segmentMetres(start, end);
  }
  return total;
}

export function remainingManeuverSeconds(
  path: Point[],
  steps: RouteManeuver[],
  cursorMetres: number,
): number | null {
  if (!maneuversUsable(path, steps)) return null;
  const total = pathLength(path);
  const cursor = Math.min(Math.max(0, cursorMetres), total);
  let travelled = 0;
  let segmentIndex = 0;
  for (let index = 0; index < path.length - 1; index += 1) {
    const start = path[index];
    const end = path[index + 1];
    const length = start && end ? segmentMetres(start, end) : 0;
    if (travelled + length >= cursor) {
      segmentIndex = index;
      break;
    }
    travelled += length;
    segmentIndex = index + 1;
  }
  let stepIndex = 0;
  steps.forEach((step, index) => {
    if (step.fromIndex <= segmentIndex) stepIndex = index;
  });
  const step = steps[stepIndex];
  if (!step) return null;
  const stepStart = metresUntilIndex(path, step.fromIndex);
  const stepEnd = metresUntilIndex(path, step.toIndex);
  const span = stepEnd - stepStart;
  const remainingInStep = Math.max(0, stepEnd - cursor);
  const fraction = span <= 1 ? (remainingInStep > 0 ? 1 : 0) : Math.min(1, remainingInStep / span);
  const later = steps.slice(stepIndex + 1).reduce((sum, item) => sum + item.seconds, 0);
  return Math.round(step.seconds * fraction + later);
}

function storeFromRoad(road: RoadRoute, at: number): StoredRoute | null {
  const path = road.line.flatMap(([longitude, latitude]) => (
    Number.isFinite(latitude) && Number.isFinite(longitude) ? [{ latitude, longitude }] : []
  ));
  if (path.length < 2 || !Number.isFinite(road.metres) || road.metres < 0) return null;
  const measured = pathLength(path);
  return rememberDisplay({
    path,
    display: path,
    displayAlong: [],
    displayTolerance: DISPLAY_TOLERANCE_METRES,
    steps: road.steps,
    providerMetres: road.metres,
    providerSeconds: road.seconds,
    pathMetres: measured,
    consistent: road.metres === 0 ? measured === 0 : Math.abs(measured - road.metres) / road.metres <= ACTIVE_DISTANCE_TOLERANCE,
    fetchedAt: at,
  });
}

function storeFromView(approach: PickupApproachView, at: number): StoredRoute | null {
  const path = approach.path && approach.path.length > 1 ? approach.path : approach.line;
  if (path.length < 2) return null;
  const measured = pathLength(path);
  return rememberDisplay({
    path,
    display: path,
    displayAlong: [],
    displayTolerance: DISPLAY_TOLERANCE_METRES,
    steps: approach.steps ?? [],
    providerMetres: approach.metres,
    providerSeconds: approach.seconds,
    pathMetres: measured,
    consistent: approach.metres === 0
      ? measured === 0
      : Math.abs(measured - approach.metres) / approach.metres <= ACTIVE_DISTANCE_TOLERANCE,
    fetchedAt: at,
  });
}

function rememberDisplay(route: StoredRoute): StoredRoute {
  const drawn = displayRoute(route.path);
  return {
    ...route,
    display: drawn.line,
    displayAlong: drawn.along,
    displayTolerance: drawn.toleranceMetres,
  };
}

function renderLine(route: StoredRoute, cursorMetres: number): Point[] {
  return trimDisplay(route.display, route.displayAlong, route.path, cursorMetres, route.displayTolerance);
}

function outside(query: ActiveRouteQuery, approach: PickupApproachView, corridorMetres: number) {
  const path = approach.path && approach.path.length > 1 ? approach.path : approach.line;
  return classifyProgress(path, 0, query.riderLatitude, query.riderLongitude, corridorMetres).kind === 'off';
}

function maneuversUsable(path: Point[], steps: RouteManeuver[]): boolean {
  if (path.length < 2 || steps.length === 0) return false;
  if (steps.some((step) => !Number.isFinite(step.seconds) || step.seconds < 0)) return false;
  if (steps.every((step) => step.seconds === 0)) return false;
  if (steps.some((step) => step.metres > 1 && step.seconds === 0)) return false;
  if (steps[0]?.fromIndex !== 0) return false;
  let previous = 0;
  for (const step of steps) {
    if (step.fromIndex !== previous || step.toIndex < step.fromIndex || step.toIndex >= path.length) return false;
    previous = step.toIndex;
  }
  return previous === path.length - 1;
}

function nearestCursorInCorridor(
  path: Point[],
  latitude: number,
  longitude: number,
  fromMetres: number,
  toMetres: number,
  corridorMetres: number,
  cursorMetres: number,
): Projection | null {
  let travelled = 0;
  let best: Projection | null = null;
  for (let index = 0; index < path.length - 1; index += 1) {
    const start = path[index];
    const end = path[index + 1];
    if (!start || !end) continue;
    const length = segmentMetres(start, end);
    const segmentStart = travelled;
    travelled += length;
    if (travelled < fromMetres || segmentStart > toMetres) continue;
    const raw = fractionOnSegment(start, end, latitude, longitude);
    const along = segmentStart + length * raw;
    if (along < fromMetres || along > toMetres) continue;
    const cross = distanceAt(start, end, raw, latitude, longitude);
    if (cross > corridorMetres) continue;
    const candidate = { alongMetres: along, crossMetres: cross, segmentIndex: index };
    if (!best || Math.abs(candidate.alongMetres - cursorMetres) < Math.abs(best.alongMetres - cursorMetres)) best = candidate;
  }
  return best;
}

function offsetMetres(origin: Point, target: Point) {
  return {
    east: (target.longitude - origin.longitude) * METRES_PER_DEGREE * Math.cos((origin.latitude * Math.PI) / 180),
    north: (target.latitude - origin.latitude) * METRES_PER_DEGREE,
  };
}

function geographicMetres(path: Point[], fromMetres: number, toMetres: number): number {
  const from = pointAlong(path, fromMetres);
  const to = pointAlong(path, toMetres);
  if (!from || !to) return 0;
  return segmentMetres(from, to);
}

function pointAlong(path: Point[], alongMetres: number): Point | null {
  if (path.length === 0) return null;
  if (alongMetres <= 0) return path[0] ?? null;
  let travelled = 0;
  for (let index = 0; index < path.length - 1; index += 1) {
    const start = path[index];
    const end = path[index + 1];
    if (!start || !end) continue;
    const length = segmentMetres(start, end);
    if (travelled + length >= alongMetres) {
      const fraction = length < 0.5 ? 0 : (alongMetres - travelled) / length;
      return interpolate(start, end, Math.min(1, Math.max(0, fraction)));
    }
    travelled += length;
  }
  return path[path.length - 1] ?? null;
}

function deliveryIdFrom(key: string): string {
  return key.split('|')[1] ?? '';
}

function closestProjection(
  path: Point[],
  latitude: number,
  longitude: number,
  fromMetres: number,
  toMetres: number,
  cursorMetres: number,
): Projection | null {
  let travelled = 0;
  let best: Projection | null = null;
  for (let index = 0; index < path.length - 1; index += 1) {
    const start = path[index];
    const end = path[index + 1];
    if (!start || !end) continue;
    const length = segmentMetres(start, end);
    const segmentStart = travelled;
    travelled += length;
    if (travelled < fromMetres || segmentStart > toMetres) continue;
    const raw = fractionOnSegment(start, end, latitude, longitude);
    const along = segmentStart + length * raw;
    if (along < fromMetres || along > toMetres) continue;
    const cross = distanceAt(start, end, raw, latitude, longitude);
    const candidate = { alongMetres: along, crossMetres: cross, segmentIndex: index };
    if (!best || candidate.crossMetres + 1 < best.crossMetres
      || (Math.abs(candidate.crossMetres - best.crossMetres) <= 1 && Math.abs(candidate.alongMetres - cursorMetres) < Math.abs(best.alongMetres - cursorMetres))) {
      best = candidate;
    }
  }
  return best;
}

function firstWithinCorridor(
  path: Point[],
  latitude: number,
  longitude: number,
  fromMetres: number,
  toMetres: number,
  corridorMetres: number,
): Projection | null {
  let travelled = 0;
  let best: Projection | null = null;
  for (let index = 0; index < path.length - 1; index += 1) {
    const start = path[index];
    const end = path[index + 1];
    if (!start || !end) continue;
    const length = segmentMetres(start, end);
    const segmentStart = travelled;
    travelled += length;
    if (travelled < fromMetres || segmentStart > toMetres) continue;
    const raw = fractionOnSegment(start, end, latitude, longitude);
    const along = segmentStart + length * raw;
    if (along < fromMetres || along > toMetres) continue;
    const cross = distanceAt(start, end, raw, latitude, longitude);
    if (cross > corridorMetres) continue;
    const candidate = { alongMetres: along, crossMetres: cross, segmentIndex: index };
    if (!best || candidate.alongMetres < best.alongMetres) best = candidate;
  }
  return best;
}

function metresUntilIndex(path: Point[], index: number): number {
  const end = Math.min(Math.max(0, index), path.length - 1);
  let total = 0;
  for (let cursor = 0; cursor < end; cursor += 1) {
    const start = path[cursor];
    const next = path[cursor + 1];
    if (start && next) total += segmentMetres(start, next);
  }
  return total;
}

function emptyRecord(): ActiveRecord {
  return {
    route: null,
    cursorMetres: 0,
    suppressed: false,
    attempts: [],
    lastFixKey: null,
    pendingOff: null,
    pendingReverse: null,
  };
}

function fixKey(query: ActiveRouteQuery): string {
  if (query.fixObservedAt != null && query.fixObservedAt !== '') return `t:${String(query.fixObservedAt)}`;
  return `p:${query.riderLatitude.toFixed(5)},${query.riderLongitude.toFixed(5)}`;
}

function segmentMetres(start: Point, end: Point): number {
  const east = (end.longitude - start.longitude) * METRES_PER_DEGREE * Math.cos((start.latitude * Math.PI) / 180);
  const north = (end.latitude - start.latitude) * METRES_PER_DEGREE;
  return Math.hypot(east, north);
}

function fractionOnSegment(start: Point, end: Point, latitude: number, longitude: number): number {
  const endEast = (end.longitude - start.longitude) * Math.cos((start.latitude * Math.PI) / 180);
  const endNorth = end.latitude - start.latitude;
  const pointEast = (longitude - start.longitude) * Math.cos((start.latitude * Math.PI) / 180);
  const pointNorth = latitude - start.latitude;
  const length = endEast * endEast + endNorth * endNorth;
  if (length < 1e-12) return 0;
  return Math.min(1, Math.max(0, (pointEast * endEast + pointNorth * endNorth) / length));
}

function distanceAt(start: Point, end: Point, fraction: number, latitude: number, longitude: number): number {
  const point = interpolate(start, end, fraction);
  return segmentMetres(point, { latitude, longitude });
}

function interpolate(start: Point, end: Point, fraction: number): Point {
  return {
    latitude: start.latitude + (end.latitude - start.latitude) * fraction,
    longitude: start.longitude + (end.longitude - start.longitude) * fraction,
  };
}
