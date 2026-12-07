import { describe, expect, it } from 'vitest';
import { DISPATCH_RADIUS_DEFAULT_METRES, DISPATCH_ROUND_DELAYS_MS, DISPATCH_ROUND_RADII_METRES } from './dispatch.constants.js';
import { activeDispatchRadiusMetres, dispatchElapsedMillis, scheduledDispatchRadiusMetres } from './dispatch-radius.js';

const START = new Date('2026-12-07T08:00:00.000Z');

describe('progressive dispatch radius', () => {
  it('keeps the original step timings and does not use 10 km as the final step', () => {
    expect(DISPATCH_ROUND_DELAYS_MS).toEqual([0, 20_000, 40_000]);
    expect(DISPATCH_ROUND_RADII_METRES).toEqual([2_000, 5_000, 10_000]);
    expect(DISPATCH_RADIUS_DEFAULT_METRES).toBe(10_000);
    expect(activeDispatchRadiusMetres(30_000, 40_000)).toBe(30_000);
  });

  it('changes radius only on the 20 and 40 second boundaries', () => {
    expect(activeDispatchRadiusMetres(10_000, 0)).toBe(2_000);
    expect(activeDispatchRadiusMetres(10_000, 19_999)).toBe(2_000);
    expect(activeDispatchRadiusMetres(10_000, 20_000)).toBe(5_000);
    expect(activeDispatchRadiusMetres(10_000, 39_999)).toBe(5_000);
    expect(activeDispatchRadiusMetres(10_000, 40_000)).toBe(10_000);
    expect(activeDispatchRadiusMetres(10_000, 360_000)).toBe(10_000);
  });

  it.each([
    [1_000, 1_000, 1_000, 1_000],
    [2_000, 2_000, 2_000, 2_000],
    [4_000, 2_000, 4_000, 4_000],
    [5_000, 2_000, 5_000, 5_000],
    [10_000, 2_000, 5_000, 10_000],
    [30_000, 2_000, 5_000, 30_000],
  ])('schedules a %i metre maximum as %i, %i, then %i', (maximum, first, second, final) => {
    expect(activeDispatchRadiusMetres(maximum, 0)).toBe(first);
    expect(activeDispatchRadiusMetres(maximum, 20_000)).toBe(second);
    expect(activeDispatchRadiusMetres(maximum, 40_000)).toBe(final);
  });

  it('rejects an invalid maximum or search time', () => {
    expect(() => activeDispatchRadiusMetres(999, 0)).toThrow('Dispatch radius is invalid');
    expect(() => activeDispatchRadiusMetres(30_001, 0)).toThrow('Dispatch radius is invalid');
    expect(() => activeDispatchRadiusMetres(10_000.5, 0)).toThrow('Dispatch radius is invalid');
    expect(() => activeDispatchRadiusMetres(10_000, -1)).toThrow('Search time is invalid');
    expect(() => dispatchElapsedMillis(new Date(Number.NaN), START)).toThrow('Search time is invalid');
    expect(() => dispatchElapsedMillis(new Date(START.getTime() + 1), START)).toThrow('Search time is invalid');
  });

  it('measures the radius from the search start', () => {
    const later = new Date(START.getTime() + 20_000);
    expect(dispatchElapsedMillis(START, later)).toBe(20_000);
    expect(scheduledDispatchRadiusMetres(10_000, START, new Date(START.getTime() + 19_999))).toBe(2_000);
    expect(scheduledDispatchRadiusMetres(10_000, START, later)).toBe(5_000);
    expect(scheduledDispatchRadiusMetres(4_000, START, new Date(START.getTime() + 40_000))).toBe(4_000);
  });
});
