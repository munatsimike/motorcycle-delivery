import { expect, it } from 'vitest';
import { assertStopProximity, assertWithinStop } from './stop-proximity.js';

const now = new Date('2026-10-24T08:00:00Z');
const fix = { latitude: 0, longitude: 0, accuracyMetres: null, capturedAt: now };

it.each([
  [50, null, true], [51, null, false], [50, 0, true], [51, 10, false],
  [70, 70, true], [71, 70, false], [100, 100, true], [101, 100, false],
  [0, 101, false], [0, -1, false], [0, NaN, false],
] as const)('checks %s m at accuracy %s', (distance, accuracyMetres, allowed) => {
  const check = () => assertWithinStop({ ...fix, accuracyMetres }, distance / 111195, 0, now);
  if (allowed) expect(check).not.toThrow();
  else expect(check).toThrow();
});

it('rejects missing, invalid, future and expired fixes even at the stop', () => {
  const at = (age: number) => ({ ...fix, capturedAt: new Date(+now - age) });
  expect(() => assertWithinStop(at(45000), 0, 0, now)).not.toThrow();
  for (const point of [undefined, at(-1), at(45001), at(NaN), { ...fix, latitude: 91 }, { ...fix, longitude: NaN }]) {
    expect(() => assertWithinStop(point, 0, 0, now)).toThrow('current location');
  }
});

it('exempts only explicitly unresolved stops, independently for each side', async () => {
  const target = {
    pickupCoordinateSource: 'CUSTOMER_ENTERED', pickupLatitude: null, pickupLongitude: null, pickupPlaceId: null,
    dropoffCoordinateSource: 'UNREVIEWED', dropoffLatitude: null, dropoffLongitude: null, dropoffPlaceId: null,
  } as const;
  const tx = { $queryRaw: async () => [] } as never;
  await assertStopProximity(tx, 'rider', target, 'pickup', now);
  await expect(assertStopProximity(tx, 'rider', target, 'dropoff', now)).rejects.toThrow('valid coordinates');
  await expect(assertStopProximity(tx, 'rider', { ...target, pickupPlaceId: 'stale' }, 'pickup', now))
    .rejects.toThrow('valid coordinates');
  await expect(assertStopProximity(tx, 'rider', {
    ...target, pickupLatitude: '0', pickupLongitude: '0',
  }, 'pickup', now)).rejects.toThrow('current location');
});
