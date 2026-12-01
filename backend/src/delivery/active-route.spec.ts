import { describe, expect, it } from 'vitest';
import {
  ACTIVE_OUTAGE_ATTEMPT_LIMIT,
  ACTIVE_OUTAGE_WINDOW_MS,
  ACTIVE_RIDER_RECALC_MS,
  ACTIVE_ROUTE_LIMIT,
  ACTIVE_ROUTE_MAX_AGE_MS,
  classifyProgress,
  pathLength,
  remainingManeuverSeconds,
} from './active-route.js';
import { sampleRoadLine, type RoadRoute, type RouteManeuver } from './geoapify.js';
import { maximumDeviationMetres, simplifyRoute } from './route-geometry.js';
import { createPickupApproachCache, PICKUP_APPROACH_MAX_AGE_MS, pickupApproachKey, type PickupApproachQuery } from './pickup-approach.js';
import { toCustomerPickupApproach } from './delivery-view.js';

const METRES_PER_DEGREE = 111_320;
const ORIGIN_LAT = -17.8;
const ORIGIN_LNG = 31.05;
const ACCURACY = 8;

function pointAt(north: number, east = 0) {
  const latitude = ORIGIN_LAT + north / METRES_PER_DEGREE;
  const longitude = ORIGIN_LNG + east / (METRES_PER_DEGREE * Math.cos((ORIGIN_LAT * Math.PI) / 180));
  return { latitude, longitude };
}

function lineBetween(points: Array<{ latitude: number; longitude: number }>): Array<[number, number]> {
  return points.map((point) => [point.longitude, point.latitude]);
}

function northPoints(length: number, step: number) {
  const points = [];
  for (let travelled = 0; travelled <= length; travelled += step) {
    points.push(pointAt(Math.min(travelled, length)));
  }
  return points;
}

function maneuver(
  fromIndex: number,
  toIndex: number,
  metres: number,
  seconds: number,
  point: { latitude: number; longitude: number } | undefined,
  text = 'Continue',
): RouteManeuver {
  return {
    text,
    type: 'Straight',
    streets: ['Simon Mazorodze Road'],
    metres,
    seconds,
    fromIndex,
    toIndex,
    latitude: point?.latitude ?? ORIGIN_LAT,
    longitude: point?.longitude ?? ORIGIN_LNG,
  };
}

function androidStep(steps: RouteManeuver[], segmentIndex: number): RouteManeuver | undefined {
  let selected = -1;
  steps.forEach((step, index) => {
    if (step.fromIndex <= segmentIndex) selected = index;
  });
  return steps[selected < 0 ? 0 : selected];
}

function maneuverRoad(): RoadRoute {
  const points = northPoints(1_000, 100);
  const measured = pathLength(points);
  return {
    metres: measured,
    seconds: 900,
    line: lineBetween(points),
    steps: [
      maneuver(0, 4, measured / 3, 300, points[0], 'First'),
      maneuver(4, 7, measured / 3, 300, points[4], 'Middle'),
      maneuver(7, points.length - 1, measured / 3, 300, points[7], 'Last'),
    ],
  };
}

function northRoad(length: number, step = 50, stepSeconds = 300): RoadRoute {
  const points = northPoints(length, step);
  const mid = Math.floor((points.length - 1) / 2);
  const measured = pathLength(points);
  return {
    metres: measured,
    seconds: 9_999,
    line: lineBetween(points),
    steps: [
      maneuver(0, mid, measured / 2, stepSeconds, points[0]),
      maneuver(mid, points.length - 1, measured / 2, stepSeconds, points[mid]),
    ],
  };
}

function harness(roadFor: (call: number, latitude: number, longitude: number) => RoadRoute | Promise<RoadRoute>) {
  const clock = { t: 1_000 };
  let calls = 0;
  const cache = createPickupApproachCache(async (latitude, longitude) => {
    calls += 1;
    const road = await roadFor(calls, latitude, longitude);
    return road;
  }, () => clock.t);
  return {
    cache,
    clock,
    calls: () => calls,
  };
}

function query(
  north: number,
  east: number,
  observedAt: number | string,
  extra: Partial<PickupApproachQuery> = {},
): PickupApproachQuery {
  const rider = pointAt(north, east);
  const destination = pointAt(4_200);
  return {
    riderProfileId: 'rider-1',
    riderLatitude: rider.latitude,
    riderLongitude: rider.longitude,
    pickupLatitude: destination.latitude,
    pickupLongitude: destination.longitude,
    accuracyMetres: ACCURACY,
    deliveryId: 'delivery-1',
    leg: 'collection',
    fixObservedAt: observedAt,
    ...extra,
  };
}

describe('active delivery leg cache', () => {
  it('keeps one route for a 4.2 km approach while the cell cache calls once per cell', async () => {
    const measured = await compareLeg(4_200, 50);
    expect(measured).toEqual({ active: 1, cell: 26, cells: 26, polls: 85, length: 4_200 });
  });

  it('keeps one route for a 6 km delivery leg while the cell cache calls once per cell', async () => {
    const measured = await compareLeg(6_000, 50);
    expect(measured).toEqual({ active: 1, cell: 37, cells: 37, polls: 121, length: 6_000 });
  });

  it('refreshes a stationary rider on the 15 minute route age, not on every poll', async () => {
    const active = harness(() => northRoad(1_000));
    const cell = harness(() => northRoad(1_000));
    for (let minute = 0; minute <= 27; minute += 3) {
      const at = minute * 60 * 1000;
      active.clock.t = at;
      cell.clock.t = at;
      await active.cache.lookup(query(0, 0, `minute-${minute}`));
      await cell.cache.lookup(query(0, 0, `minute-${minute}`, { deliveryId: undefined, leg: undefined }));
    }
    expect(active.calls()).toBe(2);
    expect(cell.calls()).toBe(10);
  });

  it('ignores GPS noise and repeated reads of one fix, then recalculates after two distinct off-route fixes', async () => {
    const box = harness((call, latitude, longitude) => call === 1 ? northRoad(4_200) : eastRoad(latitude, longitude, 500));
    for (let north = 0; north <= 600; north += 200) {
      const noisy = await box.cache.lookup(query(north, 10, `noise-${north}`));
      expect(noisy?.metres).toBeGreaterThan(3_000);
    }
    expect(box.calls()).toBe(1);

    const pending = await box.cache.lookup(query(200, 80, 'off-1'));
    expect(pending?.metres).toBeGreaterThan(3_000);
    for (let poll = 0; poll < 10; poll += 1) {
      const repeated = await box.cache.lookup(query(200, 80, 'off-1'));
      expect(repeated?.metres).toBeGreaterThan(3_000);
    }
    expect(box.calls()).toBe(1);

    const replaced = await box.cache.lookup(query(200, 80, 'off-2'));
    expect(box.calls()).toBe(2);
    expect(replaced?.metres).toBeGreaterThan(400);
    expect(replaced?.metres).toBeLessThan(600);
  });

  it('does not advance through a loop, and does recalculate a parallel road or a confirmed U-turn', async () => {
    const loop = closedLoop();
    const loopBox = harness(() => loop);
    const started = await loopBox.cache.lookup(query(100, 0, 'loop-1'));
    expect(started?.metres).toBeGreaterThan(pathLength(loopPoints()) - 200);
    const later = await loopBox.cache.lookup(query(300, 0, 'loop-2'));
    expect(loopBox.calls()).toBe(1);
    expect(later?.metres).toBeGreaterThan(pathLength(loopPoints()) - 450);

    const parallel = harness((call, latitude, longitude) => call === 1 ? northRoad(1_000) : eastRoad(latitude, longitude, 400));
    await parallel.cache.lookup(query(100, 0, 'road'));
    const beside = await parallel.cache.lookup(query(100, 40, 'parallel-1'));
    expect(beside?.metres).toBeGreaterThan(700);
    expect(parallel.calls()).toBe(1);
    const confirmed = await parallel.cache.lookup(query(100, 40, 'parallel-2'));
    expect(parallel.calls()).toBe(2);
    expect(confirmed?.metres).toBeLessThan(500);

    const turned = harness((call, latitude, longitude) => call === 1 ? northRoad(1_000) : eastRoad(latitude, longitude, 300));
    await turned.cache.lookup(query(0, 0, 'start'));
    await turned.cache.lookup(query(400, 0, 'forward'));
    const backing = await turned.cache.lookup(query(320, 0, 'back-1'));
    expect(backing?.metres).toBeGreaterThan(500);
    expect(turned.calls()).toBe(1);
    await turned.cache.lookup(query(240, 0, 'back-2'));
    expect(turned.calls()).toBe(2);
  });

  it('resumes after a GPS gap that is still on the road and does not treat that gap as a deviation', async () => {
    const box = harness(() => northRoad(4_200));
    await box.cache.lookup(query(0, 0, 'start'));
    const resumed = await box.cache.lookup(query(1_500, 0, 'gap'));
    expect(box.calls()).toBe(1);
    expect(resumed?.metres).toBeGreaterThan(2_600);
    expect(resumed?.metres).toBeLessThan(2_800);

    const offGap = harness((call, latitude, longitude) => call === 1 ? northRoad(4_200) : eastRoad(latitude, longitude, 400));
    await offGap.cache.lookup(query(0, 0, 'start'));
    const pending = await offGap.cache.lookup(query(0, 1_500, 'side-1'));
    expect(pending?.metres).toBeGreaterThan(3_000);
    expect(offGap.calls()).toBe(1);
    const replaced = await offGap.cache.lookup(query(0, 1_500, 'side-2'));
    expect(offGap.calls()).toBe(2);
    expect(replaced?.metres).toBeLessThan(500);
  });

  it('fetches again when the rider, destination, or leg changes, and ignores a late response for the previous rider', async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const box = harness(async (call, latitude, longitude) => {
      if (call === 1) await firstGate;
      return call === 1 ? northRoad(4_200) : eastRoad(latitude, longitude, 800);
    });
    const firstRider = box.cache.lookup(query(0, 0, 'a'));
    const otherRider = box.cache.lookup(query(0, 0, 'b', { riderProfileId: 'rider-2' }));
    const switched = await otherRider;
    expect(switched?.metres).toBeLessThan(900);
    releaseFirst?.();
    const original = await firstRider;
    expect(original?.metres).toBeGreaterThan(3_000);
    const otherAgain = await box.cache.lookup(query(0, 0, 'c', { riderProfileId: 'rider-2' }));
    expect(otherAgain?.metres).toBeLessThan(900);
    expect(box.calls()).toBe(2);

    const legs = harness(() => northRoad(1_000));
    await legs.cache.lookup(query(0, 0, 'collect'));
    const dropoff = pointAt(6_000);
    await legs.cache.lookup(query(0, 0, 'deliver', {
      leg: 'dropoff',
      pickupLatitude: dropoff.latitude,
      pickupLongitude: dropoff.longitude,
    }));
    const movedPin = pointAt(7_000);
    await legs.cache.lookup(query(0, 0, 'pin', {
      pickupLatitude: movedPin.latitude,
      pickupLongitude: movedPin.longitude,
    }));
    expect(legs.calls()).toBe(3);
  });

  it('uses one provider call when several customers read the same leg together', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const box = harness(async () => {
      await gate;
      return northRoad(1_000);
    });
    const readers = [1, 2, 3, 4].map(() => box.cache.lookup(query(0, 0, 'same')));
    release?.();
    const views = await Promise.all(readers);
    expect(box.calls()).toBe(1);
    expect(new Set(views.map((view) => view?.metres)).size).toBe(1);
  });

  it('makes at most three provider calls during a ten minute outage', async () => {
    const box = harness(() => {
      throw new Error('timeout');
    });
    for (let at = 0; at < ACTIVE_OUTAGE_WINDOW_MS; at += 15_000) {
      box.clock.t = at;
      await expect(box.cache.lookup(query(0, 0, `out-${at}`))).resolves.toBeNull();
    }
    expect(box.calls()).toBe(ACTIVE_OUTAGE_ATTEMPT_LIMIT);

    box.clock.t = ACTIVE_OUTAGE_WINDOW_MS;
    await box.cache.lookup(query(0, 0, 'window-rolled'));
    expect(box.calls()).toBe(ACTIVE_OUTAGE_ATTEMPT_LIMIT + 1);
  });

  it('keeps the last valid line when a refresh fails and drops it after a confirmed deviation cannot be replaced', async () => {
    let fail = false;
    const box = harness(() => {
      if (fail) throw new Error('timeout');
      return northRoad(2_000);
    });
    const initial = await box.cache.lookup(query(0, 0, 'start'));
    expect(initial?.metres).toBeGreaterThan(1_900);
    fail = true;
    box.clock.t = 1_000 + ACTIVE_ROUTE_MAX_AGE_MS;
    const kept = await box.cache.lookup(query(100, 0, 'refresh'));
    expect(kept?.metres).toBeGreaterThan(1_800);
    for (let step = 1; step < 40; step += 1) {
      box.clock.t = 1_000 + ACTIVE_ROUTE_MAX_AGE_MS + step * 15_000;
      const still = await box.cache.lookup(query(100, 0, `refresh-${step}`));
      expect(still?.metres).toBeGreaterThan(1_800);
    }
    expect(box.calls()).toBe(1 + ACTIVE_OUTAGE_ATTEMPT_LIMIT);

    const deviation = harness((call) => {
      if (call > 1) throw new Error('timeout');
      return northRoad(2_000);
    });
    await deviation.cache.lookup(query(0, 0, 'on'));
    const firstMiss = await deviation.cache.lookup(query(0, 80, 'miss-1'));
    expect(firstMiss?.metres).toBeGreaterThan(1_900);
    const hidden = await deviation.cache.lookup(query(0, 80, 'miss-2'));
    expect(hidden).toBeNull();
    expect(deviation.calls()).toBe(2);
  });

  it('expires the route, evicts the oldest leg, and fetches again after a process restart', async () => {
    const box = harness((call) => northRoad(call === 1 ? 2_000 : 1_500));
    const first = await box.cache.lookup(query(0, 0, 'fresh'));
    expect(first?.routeFetchedAt).toBe(new Date(box.clock.t).toISOString());
    box.clock.t += ACTIVE_ROUTE_MAX_AGE_MS;
    const refreshed = await box.cache.lookup(query(0, 0, 'aged'));
    expect(refreshed?.metres).toBeLessThan(1_600);
    expect(box.calls()).toBe(2);

    const crowded = harness(() => northRoad(800));
    await crowded.cache.lookup(query(0, 0, 'keep', { deliveryId: 'delivery-0' }));
    for (let index = 1; index <= 100; index += 1) {
      const pin = pointAt(4_200 + index * 20);
      await crowded.cache.lookup(query(0, 0, `other-${index}`, {
        deliveryId: `delivery-${index}`,
        pickupLatitude: pin.latitude,
        pickupLongitude: pin.longitude,
      }));
    }
    crowded.clock.t += PICKUP_APPROACH_MAX_AGE_MS + 1;
    await crowded.cache.lookup(query(0, 0, 'again', { deliveryId: 'delivery-0' }));
    expect(crowded.calls()).toBe(102);

    const restarted = harness(() => northRoad(800));
    await restarted.cache.lookup(query(0, 0, 'new-process'));
    expect(restarted.calls()).toBe(1);
  });

  it('measures the remaining path and uses manoeuvre time without presenting it as live traffic', async () => {
    const box = harness(() => northRoad(4_200));
    const start = await box.cache.lookup(query(0, 0, 'start'));
    expect(start?.distanceConsistent).toBe(true);
    expect(start?.metres).toBeCloseTo(4_200, 0);
    expect(start?.seconds).toBe(600);
    expect(start?.routeFetchedAt).toBe(new Date(box.clock.t).toISOString());
    expect(start?.path?.length).toBeGreaterThan(40);
    expect(start?.line.length).toBe(2);
    expect(start?.line[0]).toEqual(start?.path?.[0]);
    const drawnEnd = start?.line[start.line.length - 1];
    expect(drawnEnd).toEqual(start?.path?.[start.path.length - 1]);
    for (let north = 200; north <= 1_000; north += 200) {
      const moved = await box.cache.lookup(query(north, 0, `draw-${north}`));
      expect(moved?.line[moved.line.length - 1]).toBe(drawnEnd);
      expect(moved?.line[0]?.latitude).toBeCloseTo(pointAt(north).latitude, 5);
    }
    expect(box.calls()).toBe(1);

    const quarter = await box.cache.lookup(query(1_050, 0, 'quarter'));
    expect(quarter?.metres).toBeCloseTo(3_150, 0);
    expect(quarter?.seconds).toBe(450);
    const halfway = await box.cache.lookup(query(2_100, 0, 'half'));
    expect(box.calls()).toBe(1);
    expect(halfway?.metres).toBeCloseTo(2_100, 0);
    expect(halfway?.seconds).toBe(300);
    expect(halfway?.path?.[0]?.latitude).toBeCloseTo(pointAt(2_100).latitude, 6);
    expect(halfway?.path?.[0]?.longitude).toBeCloseTo(pointAt(2_100).longitude, 6);

    const customer = toCustomerPickupApproach({
      metres: halfway?.metres ?? 0,
      seconds: halfway?.seconds ?? null,
      line: halfway?.line ?? [],
      path: halfway?.path,
      steps: halfway?.steps,
      routeFetchedAt: halfway?.routeFetchedAt,
      distanceConsistent: halfway?.distanceConsistent,
    });
    expect(customer).toEqual({
      metres: halfway?.metres,
      seconds: 300,
      line: halfway?.line,
      routeFetchedAt: halfway?.routeFetchedAt,
    });

    const inconsistent = harness(() => ({ ...northRoad(1_000), metres: 2_000 }));
    const checked = await inconsistent.cache.lookup(query(0, 0, 'inconsistent'));
    expect(checked?.distanceConsistent).toBe(false);
    expect(checked?.metres).toBeCloseTo(1_000, 0);

    const timeless = harness(() => ({ ...northRoad(1_000), seconds: null, steps: [] }));
    const noEta = await timeless.cache.lookup(query(0, 0, 'no-eta'));
    expect(noEta?.metres).toBeCloseTo(1_000, 0);
    expect(noEta?.seconds).toBeNull();
    expect(noEta?.line.length).toBeGreaterThan(1);

    const zeroed = harness(() => {
      const road = northRoad(1_000);
      return { ...road, seconds: null, steps: road.steps.map((step) => ({ ...step, seconds: 0 })) };
    });
    const missingTimes = await zeroed.cache.lookup(query(0, 0, 'zero-steps'));
    expect(missingTimes?.metres).toBeCloseTo(1_000, 0);
    expect(missingTimes?.seconds).toBeNull();
  });

  it('does not let a cell-cache failure suppress an active delivery leg', async () => {
    let down = true;
    const box = harness(() => {
      if (down) throw new Error('timeout');
      return northRoad(1_000);
    });
    await expect(box.cache.lookup(query(0, 0, 'offer', { deliveryId: undefined, leg: undefined }))).resolves.toBeNull();
    down = false;
    const live = await box.cache.lookup(query(0, 0, 'live'));
    expect(live?.metres).toBeGreaterThan(900);
    expect(box.calls()).toBe(2);
  });

  it('promotes a fresh cell-cache route and does not call again when the rider changes cell', async () => {
    const box = harness(() => northRoad(4_200));
    await box.cache.lookup(query(0, 0, 'offer', { deliveryId: undefined, leg: undefined }));
    const promoted = await box.cache.lookup(query(0, 0, 'live'));
    expect(box.calls()).toBe(1);
    expect(promoted?.seconds).toBe(600);
    await box.cache.lookup(query(400, 0, 'next-cell'));
    expect(box.calls()).toBe(1);
    expect(pickupApproachKey(query(0, 0, 'offer'))).not.toBe(pickupApproachKey(query(400, 0, 'next-cell')));
  });
});

describe('active route final checks', () => {
  it('does not move the cursor onto a later visit at a loop, overlap, intersection, or U-turn', async () => {
    const folded = outAndBack(800);
    const box = harness((call, latitude, longitude) => call === 1 ? folded : eastRoad(latitude, longitude, 300));
    await box.cache.lookup(query(700, 0, 'out'));
    const returned = await box.cache.lookup(query(200, 40, 'u-turn-1'));
    expect(box.calls()).toBe(1);
    expect(returned?.metres).toBeGreaterThan(foldedLength(800) - 800);
    const replaced = await box.cache.lookup(query(200, 40, 'u-turn-2'));
    expect(box.calls()).toBe(2);
    expect(replaced?.metres).toBeLessThan(400);

    const crossing = figureThatReturnsHome();
    const progress = classifyProgress(crossing, 300, pointAt(0).latitude, pointAt(0).longitude, 25);
    expect(progress.kind).toBe('reverse');
    expect(progress.alongMetres).toBeLessThan(300);
  });

  it('confirms a reversal beyond the 40 metre window only after two distinct fixes', async () => {
    const box = harness((call, latitude, longitude) => call === 1 ? northRoad(4_200) : eastRoad(latitude, longitude, 350));
    await box.cache.lookup(query(0, 0, 'start'));
    await box.cache.lookup(query(2_500, 0, 'forward'));
    const first = await box.cache.lookup(query(100, 0, 'back-far-1'));
    expect(box.calls()).toBe(1);
    expect(first?.metres).toBeGreaterThan(1_600);
    expect(first?.metres).toBeLessThan(1_800);
    await box.cache.lookup(query(100, 0, 'back-far-1'));
    expect(box.calls()).toBe(1);
    const second = await box.cache.lookup(query(80, 0, 'back-far-2'));
    expect(box.calls()).toBe(2);
    expect(second?.metres).toBeLessThan(400);
  });

  it('keeps the previous remainder on the first suspected deviation', async () => {
    const box = harness(() => northRoad(2_000));
    await box.cache.lookup(query(400, 0, 'on'));
    const before = await box.cache.lookup(query(400, 0, 'same'));
    const suspected = await box.cache.lookup(query(400, 80, 'suspect'));
    expect(box.calls()).toBe(1);
    expect(suspected?.metres).toBeCloseTo(before?.metres ?? 0, 0);
    expect(suspected?.path?.[0]?.latitude).toBeCloseTo(before?.path?.[0]?.latitude ?? 0, 6);
  });

  it('measures curved progress and rejects incomplete manoeuvre times', () => {
    const arc = quarterCircle(500, 5);
    const arcLength = pathLength(arc);
    expect(arcLength).toBeGreaterThan(770);
    expect(arcLength).toBeLessThan(800);
    const steps = [
      maneuver(0, 6, arcLength / 3, 90, arc[0]),
      maneuver(6, 12, arcLength / 3, 240, arc[6]),
      maneuver(12, arc.length - 1, arcLength / 3, 30, arc[12]),
    ];
    const intoSecond = pathLength(arc.slice(0, 10));
    const secondSpan = pathLength(arc.slice(6, 13));
    const covered = pathLength(arc.slice(6, 10));
    const expected = Math.round(240 * (1 - covered / secondSpan) + 30);
    expect(remainingManeuverSeconds(arc, steps, intoSecond)).toBe(expected);
    expect(expected).toBeGreaterThan(30);
    expect(expected).toBeLessThan(270);

    const broken = steps.map((step, index) => index === 1 ? { ...step, seconds: 0 } : step);
    expect(remainingManeuverSeconds(arc, broken, intoSecond)).toBeNull();
    const gap = [
      maneuver(0, 6, 100, 90, arc[0]),
      maneuver(8, arc.length - 1, 100, 90, arc[8]),
    ];
    expect(remainingManeuverSeconds(arc, gap, intoSecond)).toBeNull();
    expect(remainingManeuverSeconds(arc, steps.map((step) => ({ ...step, seconds: Number.NaN })), 0)).toBeNull();
  });

  it('reports the chord a 40-point sample cuts across a sharp bend', () => {
    const points: Array<[number, number]> = [];
    for (let east = 0; east <= 1_600; east += 20) points.push([pointAt(0, east).longitude, pointAt(0, east).latitude]);
    for (let north = 20; north <= 1_600; north += 20) points.push([pointAt(north, 1_600).longitude, pointAt(north, 1_600).latitude]);
    const sampled = sampleRoadLine(points, 40);
    const corner = pointAt(0, 1_600);
    const rendered = sampled.map(([longitude, latitude]) => ({ latitude, longitude }));
    let nearest = Number.POSITIVE_INFINITY;
    for (let index = 0; index < rendered.length - 1; index += 1) {
      const start = rendered[index];
      const end = rendered[index + 1];
      if (!start || !end) continue;
      nearest = Math.min(nearest, distanceToChord(corner, start, end));
    }
    expect(Math.round(nearest)).toBe(28);
    const shapedSource = points.map(([longitude, latitude]) => ({ latitude, longitude }));
    const shaped = simplifyRoute(shapedSource, 2);
    expect(shaped[0]).toEqual(shapedSource[0]);
    expect(shaped[shaped.length - 1]).toEqual(shapedSource[shapedSource.length - 1]);
    expect(shaped).toContainEqual(corner);
    expect(maximumDeviationMetres(shapedSource, shaped)).toBeLessThanOrEqual(2);
  });

  it('keeps the rolling three-call budget under repeated fixes, concurrent readers, and failed refreshes', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let open = true;
    const box = harness(async () => {
      if (open) await gate;
      throw new Error('timeout');
    });
    const concurrent = [1, 2, 3, 4].map((index) => box.cache.lookup(query(0, 0, 'same-outage', { deliveryId: 'delivery-budget' })));
    release?.();
    await Promise.all(concurrent);
    expect(box.calls()).toBe(1);
    open = false;
    for (let poll = 0; poll < 12; poll += 1) {
      box.clock.t = 1_000 + poll * 15_000;
      await box.cache.lookup(query(0, 0, 'same-outage', { deliveryId: 'delivery-budget' }));
    }
    expect(box.calls()).toBe(ACTIVE_OUTAGE_ATTEMPT_LIMIT);

    const refresh = harness(() => {
      throw new Error('timeout');
    });
    refresh.clock.t = 5_000;
    await expect(refresh.cache.lookup(query(0, 0, 'aged'))).resolves.toBeNull();
    for (let poll = 0; poll < 8; poll += 1) {
      const readers = [1, 2].map(() => refresh.cache.lookup(query(0, 0, 'same-refresh')));
      await Promise.all(readers);
      refresh.clock.t += 20_000;
    }
    expect(refresh.calls()).toBe(ACTIVE_OUTAGE_ATTEMPT_LIMIT);
  });

  it('forgets a finished, reassigned, or changed leg and does not restore an evicted in-flight route', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const box = harness(async (call, latitude, longitude) => {
      if (call === 1) await gate;
      return call === 1 ? northRoad(1_000) : eastRoad(latitude, longitude, 200);
    });
    const inflight = box.cache.lookup(query(0, 0, 'old', { deliveryId: 'delivery-live' }));
    box.cache.forgetDelivery?.('delivery-live');
    release?.();
    await inflight;
    box.clock.t += PICKUP_APPROACH_MAX_AGE_MS + 1;
    await box.cache.lookup(query(0, 0, 'after-cancel', { deliveryId: 'delivery-live' }));
    expect(box.calls()).toBe(2);

    const legs = harness(() => northRoad(800));
    await legs.cache.lookup(query(0, 0, 'rider-a', { riderProfileId: 'rider-a' }));
    await legs.cache.lookup(query(0, 0, 'rider-b', { riderProfileId: 'rider-b' }));
    expect(legs.cache.activeRouteCount?.()).toBe(1);
    const dropoff = pointAt(2_000);
    await legs.cache.lookup(query(0, 0, 'drop', {
      leg: 'dropoff',
      pickupLatitude: dropoff.latitude,
      pickupLongitude: dropoff.longitude,
    }));
    expect(legs.cache.activeRouteCount?.()).toBe(1);

    const crowded = harness(() => northRoad(400));
    for (let index = 0; index < ACTIVE_ROUTE_LIMIT + 5; index += 1) {
      const pin = pointAt(3_000 + index * 20);
      await crowded.cache.lookup(query(0, 0, `fill-${index}`, {
        deliveryId: `delivery-${index}`,
        pickupLatitude: pin.latitude,
        pickupLongitude: pin.longitude,
      }));
      expect(crowded.cache.activeRouteCount?.() ?? 0).toBeLessThanOrEqual(ACTIVE_ROUTE_LIMIT);
    }
  });

  it('benchmarks one approach, a stationary wait, the delivery leg, a refresh, and a deviation', async () => {
    const active = harness(() => northRoad(6_000));
    const cell = harness(() => northRoad(6_000));
    active.clock.t = 0;
    cell.clock.t = 0;
    const approachDestination = pointAt(4_200);
    const dropoffDestination = pointAt(6_000);
    const drive = async (length: number, destination: { latitude: number; longitude: number }, leg: 'collection' | 'dropoff') => {
      for (let north = 0; north <= length; north += 50) {
        const position = query(north, 0, `${leg}-${north}`, {
          leg,
          pickupLatitude: destination.latitude,
          pickupLongitude: destination.longitude,
        });
        await active.cache.lookup(position);
        await cell.cache.lookup({ ...position, deliveryId: undefined, leg: undefined });
      }
    };
    await drive(4_200, approachDestination, 'collection');
    const afterApproach = { active: active.calls(), cell: cell.calls() };
    for (let minute = 0; minute <= 15; minute += 3) {
      active.clock.t = minute * 60 * 1000;
      cell.clock.t = active.clock.t;
      const parked = query(4_200, 0, `wait-${minute}`, {
        pickupLatitude: approachDestination.latitude,
        pickupLongitude: approachDestination.longitude,
      });
      await active.cache.lookup(parked);
      await cell.cache.lookup({ ...parked, deliveryId: undefined, leg: undefined });
    }
    const afterWait = { active: active.calls(), cell: cell.calls() };
    await drive(6_000, dropoffDestination, 'dropoff');
    const afterDelivery = { active: active.calls(), cell: cell.calls() };
    active.clock.t = 15 * 60 * 1000 + 15 * 60 * 1000;
    cell.clock.t = active.clock.t;
    const refresh = query(6_000, 0, 'refresh', {
      leg: 'dropoff',
      pickupLatitude: dropoffDestination.latitude,
      pickupLongitude: dropoffDestination.longitude,
    });
    await active.cache.lookup(refresh);
    await cell.cache.lookup({ ...refresh, deliveryId: undefined, leg: undefined });
    const afterRefresh = { active: active.calls(), cell: cell.calls() };
    const firstMiss = query(6_000, 80, 'deviate-1', {
      leg: 'dropoff',
      pickupLatitude: dropoffDestination.latitude,
      pickupLongitude: dropoffDestination.longitude,
    });
    const secondMiss = query(6_000, 80, 'deviate-2', {
      leg: 'dropoff',
      pickupLatitude: dropoffDestination.latitude,
      pickupLongitude: dropoffDestination.longitude,
    });
    await active.cache.lookup(firstMiss);
    await active.cache.lookup(secondMiss);
    await cell.cache.lookup({ ...firstMiss, deliveryId: undefined, leg: undefined });
    await cell.cache.lookup({ ...secondMiss, deliveryId: undefined, leg: undefined });
    expect({
      approach: afterApproach,
      wait: afterWait,
      delivery: afterDelivery,
      refresh: afterRefresh,
      deviation: { active: active.calls(), cell: cell.calls() },
    }).toEqual({
      approach: { active: 1, cell: 26 },
      wait: { active: 2, cell: 31 },
      delivery: { active: 3, cell: 68 },
      refresh: { active: 4, cell: 69 },
      deviation: { active: 5, cell: 71 },
    });
  });
});

describe('shared rider and customer routing', () => {
  it('serves one pickup route to the customer display and the rider navigation line', async () => {
    const box = harness(() => northRoad(4_200));
    const [customer, rider] = await Promise.all([
      box.cache.lookup(query(0, 0, 1_000)),
      box.cache.lookup(query(0, 0, 1_000, { audience: 'rider' })),
    ]);
    expect(box.calls()).toBe(1);
    expect(customer?.line).toHaveLength(2);
    expect(customer?.seconds).toBe(600);
    expect(rider?.line).toHaveLength(40);
    expect(rider?.path?.length).toBeGreaterThan(40);
    expect(rider?.seconds).toBe(9_999);
    expect(rider?.steps?.[0]?.fromIndex).toBe(0);
    expect(rider?.steps?.every((step) => step.toIndex < (rider.path?.length ?? 0))).toBe(true);
  });

  it('serves one drop-off route to both audiences', async () => {
    const box = harness(() => northRoad(6_000));
    const customer = await box.cache.lookup(query(0, 0, 1_000, { leg: 'dropoff' }));
    const rider = await box.cache.lookup(query(200, 0, 2_000, { leg: 'dropoff', audience: 'rider' }));
    expect(box.calls()).toBe(1);
    expect(customer?.line).toHaveLength(2);
    expect(rider?.line).toHaveLength(40);
    expect(rider?.metres).toBeLessThan(customer?.metres ?? 0);
    expect(rider?.path?.[0]?.latitude).not.toBe(customer?.path?.[0]?.latitude);
  });

  it('does not call the provider again while the rider stays on route across cells and periodic requests', async () => {
    const box = harness(() => northRoad(2_000));
    const periodicRequests = 36;
    for (let index = 0; index < periodicRequests; index += 1) {
      box.clock.t = 1_000 + index * 20_000;
      await box.cache.lookup(query(index * 50, 0, box.clock.t, { audience: 'rider' }));
      await box.cache.lookup(query(index * 50, 0, box.clock.t + 1));
    }
    expect(box.calls()).toBe(1);
    expect(periodicRequests).toBe(36);
  });

  it('recalculates on one rider deviation and the customer poll reuses that route', async () => {
    const box = harness((call, latitude, longitude) => (
      call === 1 ? northRoad(2_000) : eastRoad(latitude, longitude, 500)
    ));
    await box.cache.lookup(query(0, 0, 1_000, { audience: 'rider' }));
    const replaced = await box.cache.lookup(query(200, 80, 2_000, { audience: 'rider' }));
    expect(box.calls()).toBe(2);
    expect(replaced?.metres).toBeLessThan(600);
    const customer = await box.cache.lookup(query(200, 80, 3_000));
    expect(box.calls()).toBe(2);
    expect(customer?.metres).toBe(replaced?.metres);
    expect(customer?.line).toHaveLength(2);
    expect(replaced?.line.length).toBeGreaterThan(2);
  });

  it('keeps the customer two-fix confirmation and the rider eight second cooldown', async () => {
    const customer = harness((call, latitude, longitude) => (
      call === 1 ? northRoad(1_000) : eastRoad(latitude, longitude, 400)
    ));
    await customer.cache.lookup(query(0, 0, 'on'));
    await customer.cache.lookup(query(100, 80, 'off-1'));
    expect(customer.calls()).toBe(1);
    await customer.cache.lookup(query(100, 80, 'off-2'));
    expect(customer.calls()).toBe(2);

    const rider = harness((call, latitude, longitude) => (
      call === 1 ? northRoad(1_000) : eastRoad(latitude, longitude, 400)
    ));
    rider.clock.t = 10_000;
    await rider.cache.lookup(query(0, 0, 10_000, { audience: 'rider' }));
    await rider.cache.lookup(query(100, 80, 11_000, { audience: 'rider' }));
    expect(rider.calls()).toBe(2);
    rider.clock.t = 10_000 + ACTIVE_RIDER_RECALC_MS - 1;
    await rider.cache.lookup(query(300, 80, rider.clock.t, { audience: 'rider' }));
    expect(rider.calls()).toBe(2);
    rider.clock.t = 10_000 + ACTIVE_RIDER_RECALC_MS;
    await rider.cache.lookup(query(300, 80, rider.clock.t, { audience: 'rider' }));
    expect(rider.calls()).toBe(3);
  });

  it('ignores an older customer fix after a newer rider fix', async () => {
    const box = harness(() => northRoad(2_000));
    await box.cache.lookup(query(0, 0, '2026-12-01T21:00:00.000Z'));
    const rider = await box.cache.lookup(query(500, 0, Date.parse('2026-12-01T21:00:05.000Z'), { audience: 'rider' }));
    const stale = await box.cache.lookup(query(0, 0, '2026-12-01T21:00:01.000Z'));
    expect(stale?.metres).toBe(rider?.metres);
    expect(box.calls()).toBe(1);
    const newer = await box.cache.lookup(query(800, 0, '2026-12-01T21:00:06.000Z'));
    expect(newer?.metres).toBeLessThan(rider?.metres ?? 0);
  });

  it('drops the previous leg after a transition and does not restore a forgotten delivery', async () => {
    const box = harness((call, latitude, longitude) => (
      call === 2 ? eastRoad(latitude, longitude, 500) : northRoad(call === 1 ? 2_000 : 1_500)
    ));
    const collection = await box.cache.lookup(query(0, 0, 1_000, { audience: 'rider' }));
    const destination = pointAt(6_000);
    const dropoff = await box.cache.lookup(query(0, 0, 2_000, {
      audience: 'rider',
      leg: 'dropoff',
      pickupLatitude: destination.latitude,
      pickupLongitude: destination.longitude,
    }));
    expect(box.calls()).toBe(2);
    expect(dropoff?.metres).not.toBe(collection?.metres);
    expect(box.cache.activeRouteCount?.()).toBe(1);
    box.cache.forgetDelivery?.('delivery-1');
    expect(box.cache.activeRouteCount?.()).toBe(0);
    box.clock.t += PICKUP_APPROACH_MAX_AGE_MS + 1;
    await box.cache.lookup(query(0, 0, 4_000, { audience: 'rider' }));
    expect(box.calls()).toBe(3);
  });

  it('keeps the last line through a temporary failure and hides a rider deviation that cannot be replaced', async () => {
    let fail = false;
    const refresh = harness(() => {
      if (fail) throw new Error('timeout');
      return northRoad(2_000);
    });
    const initial = await refresh.cache.lookup(query(0, 0, 1_000, { audience: 'rider' }));
    fail = true;
    refresh.clock.t = 1_000 + ACTIVE_ROUTE_MAX_AGE_MS;
    const kept = await refresh.cache.lookup(query(100, 0, refresh.clock.t, { audience: 'rider' }));
    expect(kept?.metres).toBe(initial?.metres);
    for (let step = 1; step < 8; step += 1) {
      refresh.clock.t = 1_000 + ACTIVE_ROUTE_MAX_AGE_MS + step * ACTIVE_RIDER_RECALC_MS;
      await refresh.cache.lookup(query(100, 0, refresh.clock.t, { audience: 'rider' }));
    }
    expect(refresh.calls()).toBe(1 + ACTIVE_OUTAGE_ATTEMPT_LIMIT);

    const deviation = harness((call) => {
      if (call > 1) throw new Error('timeout');
      return northRoad(2_000);
    });
    await deviation.cache.lookup(query(0, 0, 1_000, { audience: 'rider' }));
    const hidden = await deviation.cache.lookup(query(0, 80, 2_000, { audience: 'rider' }));
    expect(hidden).toBeNull();
    expect(deviation.calls()).toBe(2);
    deviation.clock.t = 1_000 + ACTIVE_RIDER_RECALC_MS - 1;
    await deviation.cache.lookup(query(0, 90, deviation.clock.t, { audience: 'rider' }));
    expect(deviation.calls()).toBe(2);
  });

  it('rebases rider manoeuvre indexes onto the remaining path', async () => {
    const box = harness(() => northRoad(1_000));
    const rider = await box.cache.lookup(query(100, 0, 1_000, { audience: 'rider' }));
    const path = rider?.path ?? [];
    expect(path.length).toBeGreaterThan(2);
    expect(rider?.steps?.length).toBeGreaterThan(0);
    for (const step of rider?.steps ?? []) {
      expect(step.fromIndex).toBeGreaterThanOrEqual(0);
      expect(step.toIndex).toBeGreaterThanOrEqual(step.fromIndex);
      expect(step.toIndex).toBeLessThan(path.length);
    }
  });

  it('keeps the current manoeuvre when the rider is partway through it', async () => {
    const box = harness(() => maneuverRoad());
    const rider = await box.cache.lookup(query(550, 0, 1_000, { audience: 'rider' }));
    const path = rider?.path ?? [];
    const steps = rider?.steps ?? [];
    expect(path.length).toBeGreaterThan(2);
    expect(steps.every((step) => step.fromIndex >= 0 && step.fromIndex < path.length && step.toIndex < path.length)).toBe(true);
    const current = androidStep(steps, 0);
    expect(current?.text).toBe('Middle');
    expect(pathLength(path.slice(0, (current?.toIndex ?? 0) + 1))).toBeGreaterThan(140);
    expect(pathLength(path.slice(0, (current?.toIndex ?? 0) + 1))).toBeLessThan(170);
    const later = androidStep(steps, current?.toIndex ?? 0);
    expect(later?.text).toBe('Last');
  });

  it('returns a two-point remainder without inventing a third point', async () => {
    const box = harness(() => northRoad(200, 100));
    const rider = await box.cache.lookup(query(150, 0, 1_000, { audience: 'rider' }));
    expect(rider?.path).toHaveLength(2);
    expect(rider?.line).toHaveLength(2);
    expect(rider?.steps?.every((step) => step.fromIndex < (rider.path?.length ?? 0))).toBe(true);
  });

  it('does not let an older in-flight rider fix replace newer progress', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const box = harness(async (call, latitude, longitude) => {
      if (call === 2) await gate;
      return call === 1 ? northRoad(2_000) : eastRoad(latitude, longitude, 400);
    });
    await box.cache.lookup(query(0, 0, 1_000, { audience: 'rider' }));
    const staleRefresh = box.cache.lookup(query(0, 80, 2_000, { audience: 'rider' }));
    const newer = await box.cache.lookup(query(400, 0, 3_000, { audience: 'rider' }));
    release?.();
    await staleRefresh;
    const retained = await box.cache.lookup(query(400, 0, 3_000, { audience: 'rider' }));
    expect(box.calls()).toBe(2);
    expect(retained?.metres).toBe(newer?.metres);
    expect(retained?.metres).toBeGreaterThan(1_500);
  });

  it('ignores an older off-route rider fix, a loose accuracy fix, and a repeated on-route request', async () => {
    const box = harness((call, latitude, longitude) => (
      call === 1 ? northRoad(1_000) : eastRoad(latitude, longitude, 400)
    ));
    await box.cache.lookup(query(200, 0, 5_000, { audience: 'rider' }));
    const staleOff = await box.cache.lookup(query(0, 80, 1_000, { audience: 'rider', accuracyMetres: 8 }));
    expect(box.calls()).toBe(1);
    expect(staleOff?.metres).toBeGreaterThan(700);
    const loose = await box.cache.lookup(query(200, 40, 6_000, { audience: 'rider', accuracyMetres: 5_000 }));
    expect(box.calls()).toBe(1);
    expect(loose?.metres).toBeGreaterThan(700);
    await box.cache.lookup(query(200, 0, 7_000, { audience: 'rider' }));
    expect(box.calls()).toBe(1);
  });

  it('runs one delivery from pickup through a wrong turn, a provider failure, and the drop-off leg', async () => {
    const box = harness((call, latitude, longitude) => {
      if (call === 3) throw new Error('timeout');
      if (call === 2) return eastRoad(latitude, longitude, 400);
      return northRoad(call === 1 ? 2_000 : 1_500);
    });
    for (let north = 0; north <= 600; north += 200) {
      box.clock.t = 1_000 + north * 40;
      await box.cache.lookup(query(north, 0, box.clock.t, { audience: 'rider' }));
      await box.cache.lookup(query(north, 0, box.clock.t + 1));
    }
    expect(box.calls()).toBe(1);
    const turned = await box.cache.lookup(query(200, 80, 30_000, { audience: 'rider' }));
    expect(box.calls()).toBe(2);
    expect(turned?.metres).toBeLessThan(500);
    const customer = await box.cache.lookup(query(200, 80, 31_000));
    expect(box.calls()).toBe(2);
    expect(customer?.metres).toBe(turned?.metres);
    box.clock.t = 30_000 + ACTIVE_RIDER_RECALC_MS;
    const failed = await box.cache.lookup(query(400, 80, box.clock.t, { audience: 'rider' }));
    expect(failed).toBeNull();
    expect(box.calls()).toBe(3);
    const destination = pointAt(6_000);
    const dropoff = await box.cache.lookup(query(0, 0, box.clock.t + 1, {
      audience: 'rider',
      leg: 'dropoff',
      pickupLatitude: destination.latitude,
      pickupLongitude: destination.longitude,
    }));
    expect(box.calls()).toBe(4);
    expect(dropoff?.metres).toBeGreaterThan(1_400);
    expect(box.cache.activeRouteCount?.()).toBe(1);
  });
});

async function compareLeg(length: number, step: number) {
  const active = harness(() => northRoad(length));
  const cell = harness(() => northRoad(length));
  const cells = new Set<string>();
  let polls = 0;
  for (let north = 0; north <= length; north += step) {
    polls += 1;
    const position = query(north, 0, `n-${north}`, {
      pickupLatitude: pointAt(length).latitude,
      pickupLongitude: pointAt(length).longitude,
    });
    cells.add(pickupApproachKey(position));
    await active.cache.lookup(position);
    await cell.cache.lookup({ ...position, deliveryId: undefined, leg: undefined });
  }
  return { active: active.calls(), cell: cell.calls(), cells: cells.size, polls, length };
}

function outAndBack(length: number): RoadRoute {
  const points = outAndBackPoints(length);
  const measured = pathLength(points);
  return {
    metres: measured,
    seconds: 9_999,
    line: lineBetween(points),
    steps: [maneuver(0, points.length - 1, measured, 400, points[0])],
  };
}

function outAndBackPoints(length: number) {
  const points = [];
  for (let north = 0; north <= length; north += 50) points.push(pointAt(north, 0));
  for (let north = length - 50; north >= 0; north -= 50) points.push(pointAt(north, 40));
  return points;
}

function foldedLength(length: number): number {
  return pathLength(outAndBackPoints(length));
}

function figureThatReturnsHome() {
  const points = [];
  for (let north = 0; north <= 400; north += 50) points.push(pointAt(north, 0));
  for (let east = 50; east <= 400; east += 50) points.push(pointAt(400, east));
  for (let north = 350; north >= 0; north -= 50) points.push(pointAt(north, 400));
  for (let east = 350; east >= 0; east -= 50) points.push(pointAt(0, east));
  return points;
}

function quarterCircle(radius: number, stepDegrees: number) {
  const points = [];
  for (let angle = 0; angle <= 90; angle += stepDegrees) {
    const radians = (angle * Math.PI) / 180;
    points.push(pointAt(radius * Math.sin(radians), radius * (1 - Math.cos(radians))));
  }
  return points;
}

function distanceToChord(
  corner: { latitude: number; longitude: number },
  start: { latitude: number; longitude: number },
  end: { latitude: number; longitude: number },
): number {
  const endEast = (end.longitude - start.longitude) * Math.cos((start.latitude * Math.PI) / 180);
  const endNorth = end.latitude - start.latitude;
  const pointEast = (corner.longitude - start.longitude) * Math.cos((start.latitude * Math.PI) / 180);
  const pointNorth = corner.latitude - start.latitude;
  const length = endEast * endEast + endNorth * endNorth;
  const fraction = length < 1e-12 ? 0 : Math.min(1, Math.max(0, (pointEast * endEast + pointNorth * endNorth) / length));
  const latitude = start.latitude + (end.latitude - start.latitude) * fraction;
  const longitude = start.longitude + (end.longitude - start.longitude) * fraction;
  const east = (corner.longitude - longitude) * 111_320 * Math.cos((latitude * Math.PI) / 180);
  const north = (corner.latitude - latitude) * 111_320;
  return Math.hypot(east, north);
}

function eastRoad(latitude: number, longitude: number, length: number): RoadRoute {
  const points = [];
  const eastScale = METRES_PER_DEGREE * Math.cos((latitude * Math.PI) / 180);
  for (let travelled = 0; travelled <= length; travelled += 50) {
    points.push({
      latitude,
      longitude: longitude + Math.min(travelled, length) / eastScale,
    });
  }
  const measured = pathLength(points);
  return {
    metres: measured,
    seconds: 9_999,
    line: lineBetween(points),
    steps: [maneuver(0, points.length - 1, measured, 120, points[0])],
  };
}

function loopPoints() {
  const points = [];
  for (let north = 0; north <= 500; north += 50) points.push(pointAt(north, 0));
  for (let east = 50; east <= 200; east += 50) points.push(pointAt(500, east));
  for (let north = 450; north >= 0; north -= 50) points.push(pointAt(north, 200));
  for (let east = 150; east >= 0; east -= 50) points.push(pointAt(0, east));
  return points;
}

function closedLoop(): RoadRoute {
  const points = loopPoints();
  const measured = pathLength(points);
  return {
    metres: measured,
    seconds: 9_999,
    line: lineBetween(points),
    steps: [maneuver(0, points.length - 1, measured, 400, points[0])],
  };
}
