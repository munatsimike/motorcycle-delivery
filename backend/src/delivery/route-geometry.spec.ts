import { describe, expect, it } from 'vitest';
import { sampleRoadLine } from './geoapify.js';
import {
  DISPLAY_BYTE_BUDGET,
  DISPLAY_POINT_BUDGET,
  DISPLAY_TOLERANCE_METRES,
  displayRoute,
  maximumDeviationMetres,
  serializedRouteBytes,
  simplifyRoute,
  trimDisplay,
  type RoutePoint,
} from './route-geometry.js';

const METRES_PER_DEGREE = 111_320;
const ORIGIN = { latitude: -17.8, longitude: 31.05 };

function point(north: number, east = 0): RoutePoint {
  return {
    latitude: ORIGIN.latitude + north / METRES_PER_DEGREE,
    longitude: ORIGIN.longitude + east / (METRES_PER_DEGREE * Math.cos((ORIGIN.latitude * Math.PI) / 180)),
  };
}

function line(points: RoutePoint[]) {
  return points.map((item) => [item.longitude, item.latitude] as [number, number]);
}

function straight(length: number, step: number): RoutePoint[] {
  const points = [];
  for (let travelled = 0; travelled <= length; travelled += step) points.push(point(Math.min(travelled, length)));
  return points;
}

function rightAngle(): RoutePoint[] {
  const points = [];
  for (let east = 0; east <= 1_600; east += 20) points.push(point(0, east));
  for (let north = 20; north <= 1_600; north += 20) points.push(point(north, 1_600));
  return points;
}

function curve(radius: number, stepDegrees: number): RoutePoint[] {
  const points = [];
  for (let angle = 0; angle <= 90; angle += stepDegrees) {
    const radians = (angle * Math.PI) / 180;
    points.push(point(radius * Math.sin(radians), radius * (1 - Math.cos(radians))));
  }
  return points;
}

function roundabout(radius: number, stepDegrees: number): RoutePoint[] {
  const points = [];
  for (let angle = 0; angle <= 360; angle += stepDegrees) {
    const radians = (angle * Math.PI) / 180;
    points.push(point(radius * Math.sin(radians), radius * (1 - Math.cos(radians))));
  }
  return points;
}

function uTurn(length: number): RoutePoint[] {
  const points = [];
  for (let north = 0; north <= length; north += 20) points.push(point(north, 0));
  for (let north = length - 20; north >= 0; north -= 20) points.push(point(north, 12));
  return points;
}

function urban(blocks: number): RoutePoint[] {
  const points: RoutePoint[] = [];
  for (let block = 0; block < blocks; block += 1) {
    const south = block * 90;
    for (let east = 0; east <= 70; east += 10) points.push(point(south, east));
    for (let north = 10; north <= 80; north += 10) points.push(point(south + north, 70));
  }
  return points;
}

function sineRoad(vertices: number): RoutePoint[] {
  const points = [];
  for (let index = 0; index < vertices; index += 1) {
    const north = index * 12;
    const east = Math.sin(index / 8) * 35;
    points.push(point(north, east));
  }
  return points;
}

function compare(source: RoutePoint[], tolerance: number) {
  const started = performance.now();
  const shaped = simplifyRoute(source, tolerance);
  const elapsedMs = performance.now() - started;
  const previous = sampleRoadLine(line(source), 40).map(([longitude, latitude]) => ({ latitude, longitude }));
  return {
    original: source.length,
    previous: previous.length,
    next: shaped.length,
    previousDeviation: Math.round(maximumDeviationMetres(source, previous) * 10) / 10,
    nextDeviation: Math.round(maximumDeviationMetres(source, shaped) * 100) / 100,
    bytes: serializedRouteBytes(shaped),
    elapsedMs: Math.round(elapsedMs * 100) / 100,
  };
}

describe('shape-preserving route geometry', () => {
  it('keeps endpoints and drops duplicates, invalid points, and tiny routes', () => {
    expect(simplifyRoute([], 2)).toEqual([]);
    expect(simplifyRoute([point(0)], 2)).toEqual([point(0)]);
    const short = [point(0), point(12)];
    expect(simplifyRoute(short, 2)).toEqual(short);
    const messy = [point(0), point(0), { latitude: Number.NaN, longitude: 1 }, { latitude: 91, longitude: 0 }, point(30), point(30)];
    expect(simplifyRoute(messy, 2)).toEqual([point(0), point(30)]);
  });

  it('keeps a sharp corner and a roundabout that the 40-point sampler cuts', () => {
    const corner = rightAngle();
    const cornerPoint = point(0, 1_600);
    const oldCorner = sampleRoadLine(line(corner), 40).map(([longitude, latitude]) => ({ latitude, longitude }));
    const shaped = simplifyRoute(corner, DISPLAY_TOLERANCE_METRES);
    expect(maximumDeviationMetres(corner, oldCorner)).toBeGreaterThan(20);
    expect(shaped).toContainEqual(cornerPoint);
    expect(maximumDeviationMetres(corner, shaped)).toBeLessThanOrEqual(DISPLAY_TOLERANCE_METRES);

    const circle = roundabout(15, 5);
    const tight = simplifyRoute(circle, 2);
    const loose = simplifyRoute(circle, 5);
    expect(tight.length).toBeGreaterThan(loose.length);
    expect(tight.length).toBeGreaterThan(6);
    expect(maximumDeviationMetres(circle, tight)).toBeLessThanOrEqual(2);
    expect(maximumDeviationMetres(circle, loose)).toBeLessThanOrEqual(5);
  });

  it('compares 2, 3 and 5 metre tolerances with the previous sampler', () => {
    const fixtures = {
      straight: straight(1_000, 20),
      corner: rightAngle(),
      curve: curve(500, 5),
      roundabout: roundabout(15, 5),
      uTurn: uTurn(400),
      urban: urban(12),
      approach: straight(4_200, 20),
      delivery: straight(6_000, 20),
      winding: sineRoad(4_000),
    };
    const measured = Object.fromEntries(Object.entries(fixtures).map(([name, source]) => {
      const previous = sampleRoadLine(line(source), 40).map(([longitude, latitude]) => ({ latitude, longitude }));
      return [name, {
        original: source.length,
        previous: previous.length,
        previousDeviation: Math.round(maximumDeviationMetres(source, previous) * 10) / 10,
        tolerances: Object.fromEntries([2, 3, 5].map((tolerance) => {
          const row = compare(source, tolerance);
          return [tolerance, { next: row.next, deviation: row.nextDeviation, bytes: row.bytes }];
        })),
      }];
    }));
    expect(measured).toEqual({
      straight: { original: 51, previous: 40, previousDeviation: 0, tolerances: { 2: { next: 2, deviation: 0, bytes: 88 }, 3: { next: 2, deviation: 0, bytes: 88 }, 5: { next: 2, deviation: 0, bytes: 88 } } },
      corner: { original: 161, previous: 40, previousDeviation: 28.3, tolerances: { 2: { next: 3, deviation: 0, bytes: 152 }, 3: { next: 3, deviation: 0, bytes: 152 }, 5: { next: 3, deviation: 0, bytes: 152 } } },
      curve: { original: 19, previous: 19, previousDeviation: 0, tolerances: { 2: { next: 11, deviation: 1.9, bytes: 671 }, 3: { next: 11, deviation: 1.9, bytes: 671 }, 5: { next: 9, deviation: 3.8, bytes: 544 } } },
      roundabout: { original: 73, previous: 40, previousDeviation: 0.1, tolerances: { 2: { next: 9, deviation: 1.13, bytes: 503 }, 3: { next: 9, deviation: 1.13, bytes: 503 }, 5: { next: 5, deviation: 4.39, bytes: 251 } } },
      uTurn: { original: 41, previous: 40, previousDeviation: 20, tolerances: { 2: { next: 4, deviation: 0, bytes: 203 }, 3: { next: 4, deviation: 0, bytes: 203 }, 5: { next: 4, deviation: 0, bytes: 203 } } },
      urban: { original: 192, previous: 40, previousDeviation: 40, tolerances: { 2: { next: 36, deviation: 0, bytes: 2109 }, 3: { next: 36, deviation: 0, bytes: 2109 }, 5: { next: 36, deviation: 0, bytes: 2109 } } },
      approach: { original: 211, previous: 40, previousDeviation: 0, tolerances: { 2: { next: 2, deviation: 0, bytes: 89 }, 3: { next: 2, deviation: 0, bytes: 89 }, 5: { next: 2, deviation: 0, bytes: 89 } } },
      delivery: { original: 301, previous: 40, previousDeviation: 0, tolerances: { 2: { next: 2, deviation: 0, bytes: 88 }, 3: { next: 2, deviation: 0, bytes: 88 }, 5: { next: 2, deviation: 0, bytes: 88 } } },
      winding: { original: 4000, previous: 40, previousDeviation: 70, tolerances: { 2: { next: 795, deviation: 1.99, bytes: 50227 }, 3: { next: 482, deviation: 3, bytes: 30447 }, 5: { next: 479, deviation: 3.11, bytes: 30260 } } },
    });
    expect(DISPLAY_TOLERANCE_METRES).toBe(2);
  });

  it('relaxes tolerance only when a display line would be too large', () => {
    const ordinary = sineRoad(1_200);
    const normal = displayRoute(ordinary);
    expect(normal.relaxed).toBe(false);
    expect(normal.toleranceMetres).toBe(2);
    const dense = sineRoad(4_000);
    const guarded = displayRoute(dense);
    expect(guarded.relaxed).toBe(true);
    expect(guarded.toleranceMetres).toBe(3);
    expect(guarded.line).toHaveLength(482);
    expect(serializedRouteBytes(guarded.line)).toBeLessThanOrEqual(48_000);
    const limited = displayRoute(dense, 2, { pointBudget: 30, byteBudget: 2_000 });
    expect(limited.relaxed).toBe(true);
    expect(limited.line.length).toBeLessThanOrEqual(30);
    expect(serializedRouteBytes(limited.line)).toBeLessThanOrEqual(2_000);
    expect(maximumDeviationMetres(dense, limited.line)).toBeLessThanOrEqual(limited.toleranceMetres + 0.05);
  });

  it('simplifies a multi-thousand-vertex road without a fixed 40-point cap', () => {
    const road = sineRoad(5_000);
    const started = performance.now();
    const shaped = displayRoute(road);
    const elapsedMs = performance.now() - started;
    expect(shaped.line).toHaveLength(602);
    expect(shaped.toleranceMetres).toBe(3);
    expect(elapsedMs).toBeLessThan(400);
    expect(maximumDeviationMetres(road, shaped.line)).toBeLessThanOrEqual(shaped.toleranceMetres + 0.05);
    expect(serializedRouteBytes(shaped.line)).toBe(38_033);
  });

  it('keeps the projected start of a trimmed active route', () => {
    const road = urban(6);
    const drawn = displayRoute(road);
    const cursor = (drawn.along[drawn.along.length - 1] ?? 0) / 2;
    const trimmed = trimDisplay(drawn.line, drawn.along, road, cursor);
    expect(trimmed[0]).not.toEqual(road[0]);
    expect(trimmed[trimmed.length - 1]).toEqual(road[road.length - 1]);
    const travelled = road.reduce<number[]>((along, current, index) => {
      const previous = road[index - 1];
      if (!previous) return [0];
      const north = (current.latitude - previous.latitude) * METRES_PER_DEGREE;
      const east = (current.longitude - previous.longitude) * METRES_PER_DEGREE * Math.cos((previous.latitude * Math.PI) / 180);
      along.push((along[index - 1] ?? 0) + Math.hypot(north, east));
      return along;
    }, []);
    const remaining = road.filter((_, index) => (travelled[index] ?? 0) >= cursor);
    expect(trimmed.length).toBeLessThan(drawn.line.length);
    expect(maximumDeviationMetres(remaining, trimmed)).toBeLessThanOrEqual(DISPLAY_TOLERANCE_METRES + 1);
  });

  it('finishes a long straight road and a sharp zigzag inside the size ceiling', () => {
    const highway = Array.from({ length: 20_000 }, (_, index) => point(index * 15));
    const highwayStarted = performance.now();
    const highwayLine = displayRoute(highway);
    const highwayMs = performance.now() - highwayStarted;
    expect(highwayLine.line).toHaveLength(2);
    expect(highwayLine.toleranceMetres).toBe(2);
    expect(highwayLine.relaxed).toBe(false);
    expect(highwayMs).toBeLessThan(200);

    const sharp = Array.from({ length: 8_000 }, (_, index) => point(index * 25, index % 2 === 0 ? 0 : 120));
    const started = performance.now();
    const drawn = displayRoute(sharp);
    const elapsedMs = performance.now() - started;
    expect(drawn.line.length).toBeLessThanOrEqual(DISPLAY_POINT_BUDGET);
    expect(serializedRouteBytes(drawn.line)).toBeLessThanOrEqual(DISPLAY_BYTE_BUDGET);
    expect(drawn.toleranceMetres).toBeGreaterThan(2);
    expect(maximumDeviationMetres(sharp, drawn.line)).toBeLessThanOrEqual(drawn.toleranceMetres + 0.05);
    expect(elapsedMs).toBeLessThan(2_500);
  });

  it('keeps the destination ahead of the rider and bounds the join error', () => {
    const road = urban(8);
    const drawn = displayRoute(road);
    const destination = road[road.length - 1];
    let seen = drawn.line;
    for (let cursor = 0; cursor <= (drawn.along[drawn.along.length - 1] ?? 0); cursor += 70) {
      const trimmed = trimDisplay(drawn.line, drawn.along, road, cursor);
      expect(trimmed[trimmed.length - 1]).toEqual(destination);
      const ahead = drawn.line.filter((_, index) => (drawn.along[index] ?? 0) > cursor + 0.5);
      expect(trimmed.slice(1)).toEqual(ahead);
      for (const point of seen) {
        const kept = drawn.along[drawn.line.indexOf(point)] ?? 0;
        if (kept <= cursor - 1) expect(trimmed.slice(1)).not.toContain(point);
      }
      seen = ahead;
    }

    const oscillating = [point(0, 0)];
    for (let index = 1; index < 80; index += 1) oscillating.push(point(index * 25, index % 2 === 0 ? 0 : (index % 4 === 1 ? 1.5 : -1.5)));
    oscillating.push(point(80 * 25, 0));
    const collapsed = displayRoute(oscillating);
    expect(collapsed.line).toHaveLength(2);
    const cursor = alongMetres(oscillating)[3] ?? 0;
    const trimmed = trimDisplay(collapsed.line, collapsed.along, oscillating, cursor);
    const remaining = oscillating.filter((_, index) => (alongMetres(oscillating)[index] ?? 0) >= cursor - 0.5);
    expect(trimmed[trimmed.length - 1]).toEqual(oscillating[oscillating.length - 1]);
    const deviation = maximumDeviationMetres(remaining, trimmed);
    expect(deviation).toBeLessThanOrEqual(collapsed.toleranceMetres + 0.05);

    const coarse = [point(0, 0)];
    for (let index = 1; index < 60; index += 1) {
      coarse.push(point(index * 30, index % 2 === 0 ? 0 : (index % 4 === 1 ? 30 : -30)));
    }
    coarse.push(point(60 * 30, 0));
    const relaxed = displayRoute(coarse, 2, { pointBudget: 12, byteBudget: 800 });
    const relaxedCursor = alongMetres(coarse)[3] ?? 0;
    const relaxedTrim = trimDisplay(relaxed.line, relaxed.along, coarse, relaxedCursor, relaxed.toleranceMetres);
    const relaxedRemaining = coarse.filter((_, index) => (alongMetres(coarse)[index] ?? 0) >= relaxedCursor - 0.5);
    expect(relaxed.relaxed).toBe(true);
    expect(relaxedTrim[relaxedTrim.length - 1]).toEqual(coarse[coarse.length - 1]);
    expect(relaxedTrim.length).toBeLessThanOrEqual(12 + 48);
    expect(maximumDeviationMetres(relaxedRemaining, relaxedTrim)).toBeLessThanOrEqual(relaxed.toleranceMetres + 0.05);
  });
});

function alongMetres(points: RoutePoint[]): number[] {
  const along = [0];
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (!previous || !current) continue;
    const north = (current.latitude - previous.latitude) * METRES_PER_DEGREE;
    const east = (current.longitude - previous.longitude) * METRES_PER_DEGREE * Math.cos((previous.latitude * Math.PI) / 180);
    along.push((along[index - 1] ?? 0) + Math.hypot(north, east));
  }
  return along;
}
