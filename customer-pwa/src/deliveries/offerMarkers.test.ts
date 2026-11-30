import assert from 'node:assert/strict';
import test from 'node:test';
import { offerRiderMarkers } from './offerMarkers.ts';
import { offersMapCamera, offersFrameHolds } from './tracking.ts';
import { pickupEtaLabel, groupHomeMarkers } from '../home/homeMarkers.ts';
import { mercatorNorthing, zoomForSpan } from '../home/camera.ts';

const now = new Date('2026-11-30T12:00:00Z');
const pickup = { latitude: 52.38, longitude: 4.64 };
const expiresAt = new Date(now.getTime() + 60_000).toISOString();
const rider = (id: string, offset = 0) => ({ id, ...pickup, longitude: pickup.longitude + offset, expiresAt });
const bid = { id: 'offer-1', status: 'OPEN' as const, mapPoint: pickup, pickupEtaSeconds: 65 };

test('bids uses fresh nearby riders, nearest to pickup first, capped at 30 without mixing IDs', () => {
  const points = Array.from({ length: 40 }, (_, n) => rider(String(n), n * 0.0001)).reverse();
  const result = offerRiderMarkers([...points, points[0]!, { ...rider('expired'), expiresAt: now.toISOString() }], [bid], pickup, now);
  assert.equal(result.length, 30);
  assert.deepEqual(result.map(point => point.id), Array.from({ length: 30 }, (_, n) => String(n)));
  assert.equal(pickupEtaLabel(pickup, result[0]!, now), '1 min away');
});

test('offer-only fallback uses open server-visible points and their ETA, never invents freshness', () => {
  const points = offerRiderMarkers([{ ...rider('expired'), expiresAt: now.toISOString() }], [bid, { ...bid, id: 'withdrawn', status: 'WITHDRAWN' }, { ...bid, id: 'hidden', mapPoint: null }], pickup, now);
  assert.equal(points.length, 1);
  assert.equal(points[0]!.expiresAt, null);
  assert.equal(pickupEtaLabel(pickup, points[0]!, now), '2 min away');
  assert.equal(pickupEtaLabel(pickup, { ...points[0]!, pickupEtaSeconds: null }, now), null);
  assert.equal(groupHomeMarkers(points.map(point => ({ point, x: 100, y: 120 })), now).length, 1);
  assert.deepEqual(offerRiderMarkers([], [], pickup, now), []);
});

test('bids frames pickup 55% down the visible map, accounting for its sheet once', () => {
  for (const [height, overlap] of [[280, 72], [450, 72], [600, 72], [600, 230]]) {
    const width = 390;
    const points = [pickup, rider('near', 0.003), { latitude: 52.386, longitude: 4.636 }];
    const frame = offersMapCamera(points, width, height, overlap);
    const zoom = Math.min(zoomForSpan(frame.latitudeDelta, height), zoomForSpan(frame.longitudeDelta, width));
    const pixelDegrees = 360 / (256 * 2 ** zoom);
    const y = height / 2 - (mercatorNorthing(pickup.latitude) - mercatorNorthing(frame.latitude)) / pixelDegrees;
    assert.ok(Math.abs(y - (height - overlap) * .55) < 0.001);
    assert.equal(offersFrameHolds(points, frame, width, height, overlap), true);
  }
});
