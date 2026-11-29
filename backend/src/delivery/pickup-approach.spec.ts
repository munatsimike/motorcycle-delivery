import { describe, expect, it } from 'vitest';
import type { RoadRoute } from './geoapify.js';
import {
  PICKUP_APPROACH_MAX_AGE_MS,
  approachCell,
  createPickupApproachCache,
  pickupApproachKey,
} from './pickup-approach.js';

const query = {
  riderProfileId: 'rider-1',
  riderLatitude: -17.8012,
  riderLongitude: 31.1094,
  pickupLatitude: -17.8292,
  pickupLongitude: 31.0522,
};

function eastDegrees(metres: number): number {
  return metres / (111_320 * Math.cos((query.riderLatitude * Math.PI) / 180));
}

function road(seconds: number | null = 420): RoadRoute {
  return {
    metres: 2400,
    seconds,
    line: [[31.1094, -17.8012], [31.08, -17.81], [31.0522, -17.8292]],
    steps: [],
  };
}

describe('pickup approach cache', () => {
  it('reuses one route while the rider stays in the same cell', async () => {
    let calls = 0;
    const cache = createPickupApproachCache(async () => {
      calls += 1;
      return road();
    }, () => 1_000);
    const first = await cache.lookup(query);
    const second = await cache.lookup({ ...query, riderLatitude: query.riderLatitude + 0.0004 });
    expect(second).toEqual(first);
    expect(calls).toBe(1);
    expect(first).toMatchObject({ metres: 2400, seconds: 420 });
    expect(first?.line[0]).toEqual({ longitude: 31.1094, latitude: -17.8012 });
  });

  it('keeps the full path and manoeuvres for the corridor check while sampling the drawn line', async () => {
    const line: Array<[number, number]> = [];
    for (let index = 0; index < 50; index += 1) {
      line.push([31.1094 + index * 0.0001, -17.8012]);
    }
    const steps = [{
      text: 'Continue',
      type: 'straight',
      streets: ['Samora Machel Avenue'],
      metres: 2400,
      seconds: 420,
      fromIndex: 0,
      toIndex: 49,
      latitude: -17.8012,
      longitude: 31.1094,
    }];
    let calls = 0;
    const cache = createPickupApproachCache(async () => {
      calls += 1;
      return { metres: 2400, seconds: 420, line, steps };
    }, () => 1_000);
    const first = await cache.lookup(query);
    const second = await cache.lookup({ ...query, riderLatitude: query.riderLatitude + 0.0004 });
    expect(calls).toBe(1);
    expect(second).toEqual(first);
    expect(first?.path).toHaveLength(50);
    expect(first?.line).toHaveLength(40);
    expect(first?.steps).toEqual(steps);
    expect(first?.path?.[0]).toEqual({ longitude: 31.1094, latitude: -17.8012 });
    expect(first?.path?.[49]).toEqual({ longitude: 31.1143, latitude: -17.8012 });
  });

  it('requests a new route when the rider leaves the cell or the result expires', async () => {
    let calls = 0;
    let now = 5_000;
    const cache = createPickupApproachCache(async () => {
      calls += 1;
      return road(180);
    }, () => now);
    await cache.lookup(query);
    await cache.lookup({ ...query, riderLatitude: query.riderLatitude + 0.002 });
    expect(calls).toBe(2);
    now += PICKUP_APPROACH_MAX_AGE_MS;
    await cache.lookup(query);
    expect(calls).toBe(3);
    expect(pickupApproachKey(query)).not.toBe(pickupApproachKey({
      ...query,
      riderLatitude: query.riderLatitude + 0.002,
    }));
    expect(approachCell(query.riderLatitude)).not.toBe(approachCell(query.riderLatitude + 0.002));
  });

  it('shares one in-flight route for identical lookups', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cache = createPickupApproachCache(async () => {
      calls += 1;
      await gate;
      return road(240);
    });
    const first = cache.lookup(query);
    const second = cache.lookup({ ...query, riderLatitude: query.riderLatitude + 0.0002 });
    release();
    expect(await first).toEqual(await second);
    expect(calls).toBe(1);
  });

  it('bypasses a cached route when the rider is outside its corridor', async () => {
    let calls = 0;
    const cache = createPickupApproachCache(async () => {
      calls += 1;
      return road();
    }, () => 1_000);
    await cache.lookup({ ...query, accuracyMetres: 10 });
    const drift = await cache.lookup({
      ...query,
      riderLongitude: query.riderLongitude + eastDegrees(10),
      accuracyMetres: 12,
    });
    expect(drift?.metres).toBe(2400);
    expect(calls).toBe(1);

    await cache.lookup({
      ...query,
      riderLongitude: query.riderLongitude + eastDegrees(30),
      accuracyMetres: 10,
    });
    expect(calls).toBe(2);

    await cache.lookup({
      ...query,
      riderLongitude: query.riderLongitude + eastDegrees(50),
      accuracyMetres: 20,
    });
    expect(calls).toBe(3);
    await cache.lookup({
      ...query,
      riderLongitude: query.riderLongitude + eastDegrees(50),
      accuracyMetres: 50,
    });
    expect(calls).toBe(3);
  });

  it('does not invent a route when travel time is missing or routing fails', async () => {
    let calls = 0;
    let now = 10_000;
    const missing = createPickupApproachCache(async () => {
      calls += 1;
      return road(null);
    }, () => now);
    expect(await missing.lookup(query)).toBeNull();
    expect(await missing.lookup(query)).toBeNull();
    expect(calls).toBe(1);

    const failing = createPickupApproachCache(async () => {
      throw new Error('offline');
    }, () => now);
    expect(await failing.lookup(query)).toBeNull();
    expect(await failing.lookup({ ...query, pickupLatitude: -17.9 })).toBeNull();
  });
});
