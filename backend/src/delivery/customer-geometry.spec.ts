import { createHash } from 'node:crypto';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { HEADERS_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { DeliveryController } from './delivery.controller.js';
import { createActiveLegCache } from './active-route.js';
import { customerGeometryVersion, shapeCustomerApproach, type CustomerGeometryIdentity } from './customer-geometry.js';
import type { RoadRoute } from './geoapify.js';
import type { PickupApproachView } from './pickup-approach.js';
import { displayRoute, trackDisplay, trimDisplay, trimReusableDisplay, type RoutePoint } from './route-geometry.js';

const METRES = 111_320;
const ORIGIN = { latitude: -17.8292, longitude: 31.0522 };

function shift(north: number, east: number, origin = ORIGIN): RoutePoint {
  return {
    latitude: origin.latitude + north / METRES,
    longitude: origin.longitude + east / (METRES * Math.cos((origin.latitude * Math.PI) / 180)),
  };
}

function distance(start: RoutePoint, end: RoutePoint): number {
  const north = (end.latitude - start.latitude) * METRES;
  const east = (end.longitude - start.longitude) * METRES * Math.cos((start.latitude * Math.PI) / 180);
  return Math.hypot(north, east);
}

function pointAlong(points: readonly RoutePoint[], metres: number): RoutePoint {
  if (metres <= 0) return points[0] ?? ORIGIN;
  let travelled = 0;
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (!start || !end) continue;
    const length = distance(start, end);
    if (travelled + length >= metres) {
      const fraction = length < 0.5 ? 0 : (metres - travelled) / length;
      return {
        latitude: start.latitude + (end.latitude - start.latitude) * fraction,
        longitude: start.longitude + (end.longitude - start.longitude) * fraction,
      };
    }
    travelled += length;
  }
  return points[points.length - 1] ?? ORIGIN;
}

function urban(origin: RoutePoint, target: number): RoutePoint[] {
  const points: RoutePoint[] = [origin];
  let north = 0;
  let east = 0;
  let travelled = 0;
  let block = 0;
  const push = (nextNorth: number, nextEast: number) => {
    const length = Math.hypot(nextNorth - north, nextEast - east);
    const count = Math.max(1, Math.round(length / 12));
    for (let step = 1; step <= count && travelled < target; step += 1) {
      const portion = step / count;
      const atNorth = north + (nextNorth - north) * portion;
      const atEast = east + (nextEast - east) * portion;
      travelled += length / count;
      points.push(shift(atNorth, atEast, origin));
    }
    north = nextNorth;
    east = nextEast;
  };
  while (travelled < target) {
    const direction = block % 2 === 0 ? 1 : -1;
    push(north, east + direction * 120);
    if (travelled >= target) break;
    push(north + 90, east);
    block += 1;
  }
  return points;
}

function asRoad(points: RoutePoint[]): RoadRoute {
  let metres = 0;
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (start && end) metres += distance(start, end);
  }
  return {
    metres,
    seconds: Math.round(metres / 8),
    line: points.map((point) => [point.longitude, point.latitude]),
    steps: [],
  };
}

function shell(approach: unknown) {
  return {
    id: '0f5b6c2a-7d11-4c2e-9a10-6b3e8d4c1a77',
    status: 'COLLECTING',
    currency: 'USD',
    offeredPrice: '3.50',
    suggestedPrice: '3.50',
    pickup: { latitude: -17.8292, longitude: 31.0522, address: '12 Jason Moyo Avenue, Harare' },
    dropoff: { latitude: -17.751, longitude: 31.09, address: '88 Borrowdale Road, Harare' },
    riderLocation: { latitude: '-17.830000', longitude: '31.053000', updatedAt: '2026-12-02T00:10:00.000Z' },
    rider: { name: 'Farai Dube', verified: true },
    pickupApproach: approach,
  };
}

function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

describe('customer route versions', () => {
  it('forbids shared or browser caching of the authenticated delivery read', () => {
    const headers = Reflect.getMetadata(HEADERS_METADATA, DeliveryController.prototype.getById) as Array<{ name: string; value: string }>;
    expect(headers).toContainEqual({ name: 'Cache-Control', value: 'private, no-store' });
  });

  const identity = (leg: CustomerGeometryIdentity['leg']): CustomerGeometryIdentity => ({
    assignmentId: 'assignment-1',
    leg,
    destinationLatitude: leg === 'dropoff' ? -17.751 : -17.8292,
    destinationLongitude: leg === 'dropoff' ? 31.09 : 31.0522,
    routeFetchedAt: '2026-12-02T00:00:00.000Z',
  });

  it('keeps the trimmed line for a client that does not send a version', () => {
    const approach = sampleApproach();
    const legacy = shapeCustomerApproach(approach, undefined, identity('collection'));
    expect(legacy).toEqual({
      metres: approach.metres,
      seconds: approach.seconds,
      line: approach.line,
      routeFetchedAt: approach.routeFetchedAt,
    });
    expect(JSON.stringify(legacy)).not.toContain('display');
    expect(JSON.stringify(legacy)).not.toContain('along');
  });

  it('sends the reusable display once, then progress without the line', () => {
    const approach = sampleApproach();
    const version = customerGeometryVersion(identity('collection'), approach.display ?? [], approach.displayAlong ?? []);
    const first = shapeCustomerApproach(approach, '', identity('collection'));
    expect(first).toMatchObject({
      geometry: 'new',
      geometryVersion: version,
      line: approach.display,
      along: approach.displayAlong,
      cursorMetres: approach.cursorMetres,
    });
    expect(first).not.toHaveProperty('path');
    const again = shapeCustomerApproach(approach, version, identity('collection'));
    expect(again).toMatchObject({ geometry: 'unchanged', geometryVersion: version, cursorMetres: approach.cursorMetres });
    expect(again).not.toHaveProperty('line');
    expect(again).not.toHaveProperty('along');
    expect(shapeCustomerApproach(approach, 'stale-version', identity('collection'))).toMatchObject({ geometry: 'new' });
  });

  it('changes version when the assignment, leg, destination or route generation changes', () => {
    const approach = sampleApproach();
    const display = approach.display ?? [];
    const along = approach.displayAlong ?? [];
    const base = customerGeometryVersion(identity('collection'), display, along);
    expect(customerGeometryVersion({ ...identity('collection'), assignmentId: 'assignment-2' }, display, along)).not.toBe(base);
    expect(customerGeometryVersion(identity('dropoff'), display, along)).not.toBe(base);
    expect(customerGeometryVersion({ ...identity('collection'), destinationLatitude: -17.7 }, display, along)).not.toBe(base);
    expect(customerGeometryVersion({ ...identity('collection'), routeFetchedAt: '2026-12-02T00:15:00.000Z' }, display, along)).not.toBe(base);
    expect(base).toBe(createHash('sha256').update('x').digest('hex').length === 64 ? base : '');
    expect(base).toHaveLength(64);
  });

  it('reports unavailable geometry when the route or its progress point is missing', () => {
    expect(shapeCustomerApproach(null, '', identity('collection'))).toEqual({ geometry: 'unavailable' });
    expect(shapeCustomerApproach(sampleApproach(), '', null)).toEqual({ geometry: 'unavailable' });
    expect(shapeCustomerApproach(null, undefined, null)).toBeNull();
  });

  it('trims from the full-path cursor on corners, loops and unequal simplified lengths', () => {
    const straight = displayRoute([shift(0, 0), shift(1_000, 0)]);
    expect(matchesServer(straight.line, straight.along, [shift(0, 0), shift(1_000, 0)], 400)).toBe(true);

    const corner: RoutePoint[] = [];
    for (let east = 0; east <= 400; east += 10) corner.push(shift(0, east));
    for (let north = 10; north <= 400; north += 10) corner.push(shift(north, 400));
    const cornerDrawn = displayRoute(corner);
    expect(matchesServer(cornerDrawn.line, cornerDrawn.along, corner, 450)).toBe(true);

    const roundabout: RoutePoint[] = [];
    for (let angle = 0; angle <= 360; angle += 8) {
      const radians = (angle * Math.PI) / 180;
      roundabout.push(shift(30 * Math.sin(radians), 30 * (1 - Math.cos(radians))));
    }
    const circle = displayRoute(roundabout);
    expect(matchesServer(circle.line, circle.along, roundabout, 80)).toBe(true);

    const loop: RoutePoint[] = [];
    for (let north = 0; north <= 500; north += 10) loop.push(shift(north, 0));
    for (let north = 490; north >= 0; north -= 10) loop.push(shift(north, 12));
    const looped = displayRoute(loop);
    const cursor = 700;
    const tracked = trackDisplay(looped.line, looped.along, loop, cursor);
    const trimmed = trimReusableDisplay(looped.line, looped.along, cursor, tracked?.progress ?? shift(0, 0), tracked?.join ?? []);
    expect(trimmed).toEqual(tracked?.line);
    const next = looped.line[tracked?.nextIndex ?? 0];
    const nextAlong = looped.along[tracked?.nextIndex ?? 0] ?? 0;
    expect(nextAlong).toBeGreaterThan(cursor);
    expect(next?.longitude).toBeGreaterThan(ORIGIN.longitude);

    const chord = distance(looped.line[0] ?? ORIGIN, looped.line[looped.line.length - 1] ?? ORIGIN);
    const pathLength = looped.along[looped.along.length - 1] ?? 0;
    expect(pathLength).toBeGreaterThan(chord + 400);
  });

  it('reconstructs the remaining line when the first request is already halfway', () => {
    const path: RoutePoint[] = [];
    for (let north = 0; north <= 2_000; north += 20) path.push(shift(north, Math.sin(north / 40) * 15));
    const drawn = displayRoute(path);
    const cursor = 1_000;
    const tracked = trackDisplay(drawn.line, drawn.along, path, cursor);
    const approach: PickupApproachView = {
      metres: 1_000,
      seconds: 120,
      line: tracked?.line ?? [],
      routeFetchedAt: '2026-12-02T00:00:00.000Z',
      display: drawn.line,
      displayAlong: drawn.along,
      cursorMetres: cursor,
      progress: tracked?.progress,
      join: tracked?.join,
    };
    const published = shapeCustomerApproach(approach, '', identity('collection'));
    expect(published).toMatchObject({ geometry: 'new', cursorMetres: cursor });
    if (!published || !('line' in published) || !published.line || !published.along || !published.progress) {
      throw new Error('halfway geometry was not reusable');
    }
    expect(published.line.length).toBe(drawn.line.length);
    expect(published.line.length).toBeGreaterThan(published.line.filter((_, index) => (published.along?.[index] ?? 0) > cursor).length);
    const remaining = trimReusableDisplay(published.line, published.along, cursor, published.progress, published.join);
    expect(remaining).toEqual(tracked?.line);
    expect(remaining.length).toBeLessThan(published.line.length);
  });

  it('does not return progress for a missing, reassigned, or replaced route', () => {
    const approach = sampleApproach();
    const version = customerGeometryVersion(identity('collection'), approach.display ?? [], approach.displayAlong ?? []);
    expect(shapeCustomerApproach(null, version, identity('collection'))).toEqual({ geometry: 'unavailable' });
    expect(shapeCustomerApproach(approach, version, { ...identity('collection'), assignmentId: 'assignment-2' })).toMatchObject({
      geometry: 'new',
    });
    expect(shapeCustomerApproach(approach, version, identity('dropoff'))).toMatchObject({ geometry: 'new' });
    const replaced = sampleApproach();
    if (replaced.routeFetchedAt) replaced.routeFetchedAt = '2026-12-02T00:20:00.000Z';
    expect(shapeCustomerApproach(replaced, version, identity('collection'))).toMatchObject({ geometry: 'new' });
    expect(shapeCustomerApproach(approach, version, identity('collection'))).toMatchObject({ geometry: 'unchanged' });
  });

  it('matches the server trim on relaxed geometry, including the repaired open segment', () => {
    const dense: RoutePoint[] = [];
    for (let index = 0; index < 2_400; index += 1) {
      const north = index * 8;
      dense.push(shift(north, Math.sin(index / 3) * 18 + (index % 2) * 6));
    }
    const drawn = displayRoute(dense);
    expect(drawn.relaxed).toBe(true);
    for (const cursor of [0, 400, 3_500, 12_000]) {
      const tracked = trackDisplay(drawn.line, drawn.along, dense, cursor, drawn.toleranceMetres);
      const server = trimDisplay(drawn.line, drawn.along, dense, cursor, drawn.toleranceMetres);
      expect(tracked?.line).toEqual(server);
      expect(tracked?.join[0]).toEqual(tracked?.progress);
      const client = trimReusableDisplay(
        drawn.line,
        drawn.along,
        cursor,
        tracked?.progress ?? shift(0, 0),
        tracked?.join ?? [],
      );
      expect(client).toEqual(server);
      expect(client[0]).toEqual(tracked?.progress);
    }
  });
});

describe('34 minute customer tracking benchmark', () => {
  it('measures city-grid and winding responses without a provider call while the route is current', async () => {
    const city = await runJourney('city');
    const winding = await runJourney('winding');
    console.log(JSON.stringify({
      city: { ...city, callTimes: city.callTimes },
      winding: { ...winding, callTimes: winding.callTimes },
    }));
    expect(city.callTimes).toEqual([0, 904_000, 960_000, 1_456_000, 1_632_000]);
    expect(winding.callTimes).toEqual([0, 904_000, 960_000, 1_456_000]);
    expect(city.full).toBe(5);
    expect(winding.full).toBe(4);
    expect(city.progress).toBe(236);
    expect(winding.progress).toBe(237);
    expect(city.responses).toBe(241);
    expect(winding.responses).toBe(241);
    expect(city.apiAttempts).toBe(256);
    expect(city.trimMismatches).toBe(0);
    expect(winding.trimMismatches).toBe(0);
    expect(city.raw).toBe(211_421);
    expect(city.gzip).toBe(119_961);
    expect(city.brotli).toBe(117_354);
    expect(city.legacyRaw).toBe(710_873);
    expect(city.legacyGzip).toBe(158_124);
    expect(city.legacyBrotli).toBe(149_555);
    expect(winding.raw).toBe(298_659);
    expect(winding.gzip).toBe(147_157);
    expect(winding.brotli).toBe(144_491);
    expect(winding.legacyRaw).toBe(3_477_209);
    expect(winding.legacyGzip).toBe(794_834);
    expect(winding.legacyBrotli).toBe(792_072);
  });
});

function matchesServer(display: RoutePoint[], along: number[], path: RoutePoint[], cursor: number): boolean {
  const tracked = trackDisplay(display, along, path, cursor);
  if (!tracked) return false;
  const trimmed = trimReusableDisplay(display, along, cursor, tracked.progress, tracked.join);
  return JSON.stringify(trimmed) === JSON.stringify(tracked.line);
}

function sampleApproach(): PickupApproachView {
  const path = [shift(0, 0), shift(300, 40), shift(600, 0)];
  const drawn = displayRoute(path);
  const tracked = trackDisplay(drawn.line, drawn.along, path, 120);
  return {
    metres: 480,
    seconds: 60,
    line: tracked?.line ?? [],
    routeFetchedAt: '2026-12-02T00:00:00.000Z',
    display: drawn.line,
    displayAlong: drawn.along,
    cursorMetres: 120,
    progress: tracked?.progress,
    join: tracked?.join,
  };
}

async function runJourney(kind: 'city' | 'winding') {
  let clock = 0;
  let providerCalls = 0;
  const callTimes: number[] = [];
  let mode: 'pickup' | 'dropoff' | 'replacement' = 'pickup';
  const roads = new Map<string, { road: RoutePoint[]; fromSecond: number }>();
  const cache = createActiveLegCache(
    async (query) => {
      providerCalls += 1;
      callTimes.push(clock);
      const length = mode === 'pickup' ? 5_760 : mode === 'dropoff' ? 8_640 : 4_800;
      const origin = { latitude: query.riderLatitude, longitude: query.riderLongitude };
      const road = kind === 'city' ? urban(origin, length) : winding(origin, length);
      roads.set(mode, { road, fromSecond: clock / 1_000 });
      return asRoad(road);
    },
    () => null,
    () => clock,
  );
  let full = 0;
  let progress = 0;
  let raw = 0;
  let gzip = 0;
  let brotli = 0;
  let legacyRaw = 0;
  let legacyGzip = 0;
  let legacyBrotli = 0;
  let responses = 0;
  let apiAttempts = 0;
  let trimMismatches = 0;
  let heldVersion = '';
  const assignment = 'assignment-1';
  for (let second = 0; second <= 2_040; second += 8) {
    apiAttempts += 1;
    if (second >= 1_500 && second < 1_620) continue;
    clock = second * 1_000;
    if (second >= 1_448) mode = 'replacement';
    else if (second >= 960) mode = 'dropoff';
    const leg = second < 960 ? 'collection' as const : 'dropoff' as const;
    const held = roads.get(mode) ?? (mode === 'replacement' ? roads.get('dropoff') : undefined) ?? roads.get('pickup');
    const waiting = mode === 'pickup' && second >= 720 && second < 960;
    const elapsed = held
      ? Math.max(0, (waiting ? 720 : second) - held.fromSecond)
      : 0;
    const onRoad = held ? pointAlong(held.road, elapsed * 8) : { latitude: ORIGIN.latitude, longitude: ORIGIN.longitude };
    const off = second >= 1_448 && second < 1_464;
    const rider = off ? { latitude: onRoad.latitude, longitude: onRoad.longitude + 0.004 } : onRoad;
    const approach = await cache.lookup({
      riderProfileId: 'rider-1',
      riderLatitude: rider.latitude,
      riderLongitude: rider.longitude,
      pickupLatitude: leg === 'dropoff' ? -17.751 : ORIGIN.latitude,
      pickupLongitude: leg === 'dropoff' ? 31.09 : ORIGIN.longitude,
      deliveryId: 'delivery-1',
      leg,
      fixObservedAt: clock,
      accuracyMetres: 10,
      audience: 'customer',
    }, 25);
    const published = shapeCustomerApproach(approach, heldVersion, approach?.routeFetchedAt ? {
      assignmentId: assignment,
      leg,
      destinationLatitude: leg === 'dropoff' ? -17.751 : ORIGIN.latitude,
      destinationLongitude: leg === 'dropoff' ? 31.09 : ORIGIN.longitude,
      routeFetchedAt: approach.routeFetchedAt,
    } : null);
    if (published && 'geometry' in published && published.geometry === 'new' && published.geometryVersion) heldVersion = published.geometryVersion;
    if (published && 'geometry' in published && published.geometry === 'unavailable') heldVersion = '';
    const body = shell(published);
    const legacy = shell(shapeCustomerApproach(approach, undefined, null));
    responses += 1;
    raw += bytes(body);
    gzip += gzipSync(JSON.stringify(body)).length;
    brotli += brotliCompressSync(JSON.stringify(body), { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length;
    legacyRaw += bytes(legacy);
    legacyGzip += gzipSync(JSON.stringify(legacy)).length;
    legacyBrotli += brotliCompressSync(JSON.stringify(legacy), { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length;
    if (published && 'geometry' in published && published.geometry === 'new') full += 1;
    if (published && 'geometry' in published && published.geometry === 'unchanged') progress += 1;
    if (approach?.display && approach.displayAlong && approach.progress && approach.cursorMetres != null) {
      const trimmed = trimReusableDisplay(
        approach.display,
        approach.displayAlong,
        approach.cursorMetres,
        approach.progress,
        approach.join,
      );
      if (JSON.stringify(trimmed) !== JSON.stringify(approach.line)) trimMismatches += 1;
    }
  }
  return {
    providerCalls,
    callTimes,
    full,
    progress,
    responses,
    apiAttempts,
    raw,
    gzip,
    brotli,
    legacyRaw,
    legacyGzip,
    legacyBrotli,
    trimMismatches,
  };
}

function winding(origin: RoutePoint, target: number): RoutePoint[] {
  const points: RoutePoint[] = [];
  for (let travelled = 0; travelled <= target; travelled += 12) {
    const east = Math.sin(travelled / 18) * 22;
    points.push(shift(travelled * 0.92, east, origin));
  }
  return points;
}
