import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSessionDataCache } from '../account/sessionDataCache.ts';
import {
  applyTrackedGeometry,
  clearTrackedGeometry,
  geometryResponseCurrent,
  trackedGeometry,
  trackingGeometryQuery,
  trimTrackedLine,
  customerDeliveryPath,
} from './routeGeometry.ts';
import { readCustomerDeliveryDetail, trackingFrameHolds, trackingMapCreation, type CustomerDeliveryDetail } from './tracking.ts';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

test('a version-aware request carries a version only when that geometry is cached', () => {
  clearTrackedGeometry();
  assert.equal(customerDeliveryPath('delivery 1'), '/customers/me/deliveries/delivery%201');
  assert.equal(trackingGeometryQuery(ACCOUNT, 'delivery-1'), '');
  assert.equal(customerDeliveryPath('delivery-1', ''), '/customers/me/deliveries/delivery-1?geometryVersion=');
  assert.equal(customerDeliveryPath('delivery-1', 'abc 1'), '/customers/me/deliveries/delivery-1?geometryVersion=abc%201');
});

test('new geometry is cached and later polls trim it without another copy of the line', () => {
  clearTrackedGeometry();
  const line = [
    { latitude: -17.8, longitude: 31 },
    { latitude: -17.79, longitude: 31 },
    { latitude: -17.78, longitude: 31.01 },
  ];
  const along = [0, 1_000, 2_400];
  const first = applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'new',
    geometryVersion: 'version-1',
    metres: 2_400,
    seconds: 300,
    cursorMetres: 0,
    progress: line[0],
    line,
    along,
  }));
  assert.equal(first.inconsistent, false);
  assert.equal(first.delivery.pickupApproach?.line.length, 3);
  assert.equal(trackingGeometryQuery(ACCOUNT, 'delivery-1'), 'version-1');
  assert.equal(trackedGeometry(OTHER, 'delivery-1'), null);

  const progress = applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'unchanged',
    geometryVersion: 'version-1',
    metres: 1_400,
    seconds: 180,
    cursorMetres: 1_000,
    progress: { latitude: -17.79, longitude: 31 },
    line: [],
  }));
  assert.equal(progress.inconsistent, false);
  assert.deepEqual(progress.delivery.pickupApproach?.line, [
    { latitude: -17.79, longitude: 31 },
    { latitude: -17.78, longitude: 31.01 },
  ]);
  assert.equal(progress.delivery.pickupApproach?.metres, 1_400);
  assert.equal(trackedGeometry(ACCOUNT, 'delivery-1')?.line.length, 3);

  const replaced = applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'new',
    geometryVersion: 'version-2',
    metres: 800,
    seconds: 90,
    cursorMetres: 0,
    progress: line[1],
    line: line.slice(1),
    along: [0, 1_200],
  }));
  assert.equal(trackingGeometryQuery(ACCOUNT, 'delivery-1'), 'version-2');
  assert.equal(replaced.delivery.pickupApproach?.line.length, 2);
});

test('a missing cache, another account, completion and logout drop obsolete geometry', () => {
  clearTrackedGeometry();
  const missing = applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'unchanged',
    geometryVersion: 'version-1',
    metres: 10,
    seconds: 5,
    cursorMetres: 0,
    progress: { latitude: -17.8, longitude: 31 },
    line: [],
  }));
  assert.equal(missing.inconsistent, true);
  assert.deepEqual(missing.delivery.pickupApproach?.line, []);

  applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'new',
    geometryVersion: 'version-1',
    metres: 10,
    seconds: 5,
    cursorMetres: 0,
    progress: { latitude: -17.8, longitude: 31 },
    line: [{ latitude: -17.8, longitude: 31 }, { latitude: -17.79, longitude: 31 }],
    along: [0, 100],
  }));
  const other = applyTrackedGeometry(OTHER, delivery({
    geometry: 'unchanged',
    geometryVersion: 'version-1',
    metres: 10,
    seconds: 5,
    cursorMetres: 0,
    progress: { latitude: -17.8, longitude: 31 },
    line: [],
  }));
  assert.equal(other.inconsistent, true);
  assert.equal(trackedGeometry(ACCOUNT, 'delivery-1')?.version, 'version-1');

  const ended = applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'unavailable',
    metres: 0,
    seconds: null,
    line: [],
  }, 'DELIVERED'));
  assert.equal(ended.delivery.pickupApproach, null);
  assert.equal(trackedGeometry(ACCOUNT, 'delivery-1'), null);

  applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'new',
    geometryVersion: 'version-3',
    metres: 10,
    seconds: 5,
    cursorMetres: 0,
    progress: { latitude: -17.8, longitude: 31 },
    line: [{ latitude: -17.8, longitude: 31 }, { latitude: -17.79, longitude: 31 }],
    along: [0, 100],
  }));
  clearSessionDataCache();
  assert.equal(trackedGeometry(ACCOUNT, 'delivery-1'), null);
  assert.equal(geometryResponseCurrent(1, 2, ACCOUNT, ACCOUNT), false);
  assert.equal(geometryResponseCurrent(1, 1, ACCOUNT, OTHER), false);
  assert.equal(geometryResponseCurrent(1, 1, ACCOUNT, ACCOUNT), true);
});

test('an older backend line is drawn as sent and does not become a reusable cache', () => {
  clearTrackedGeometry();
  const parsed = readCustomerDeliveryDetail(payload({
    metres: 20,
    seconds: 40,
    line: [{ latitude: -17.8, longitude: 31 }, { latitude: -17.79, longitude: 31 }],
    routeFetchedAt: '2026-12-02T00:00:00.000Z',
  }));
  assert.equal(parsed.pickupApproach?.geometry, undefined);
  const applied = applyTrackedGeometry(ACCOUNT, parsed);
  assert.equal(applied.inconsistent, false);
  assert.equal(applied.delivery.pickupApproach?.line.length, 2);
  assert.equal(trackingGeometryQuery(ACCOUNT, 'delivery-1'), '');
});

test('versioned responses parse new, unchanged and unavailable geometry', () => {
  const created = readCustomerDeliveryDetail(payload({
    geometry: 'new',
    geometryVersion: 'version-1',
    metres: 500,
    seconds: 80,
    cursorMetres: 20,
    progress: { latitude: -17.8, longitude: 31 },
    line: [{ latitude: -17.81, longitude: 31 }, { latitude: -17.79, longitude: 31 }],
    along: [0, 500],
    join: [{ latitude: -17.8, longitude: 31 }, { latitude: -17.799, longitude: 31.001 }],
    path: [{ latitude: 0, longitude: 0 }],
  }));
  assert.equal(created.pickupApproach?.geometry, 'new');
  assert.equal(created.pickupApproach?.along?.length, 2);
  assert.equal(created.pickupApproach?.join?.length, 2);
  assert.equal('path' in (created.pickupApproach ?? {}), false);
  const same = readCustomerDeliveryDetail(payload({
    geometry: 'unchanged',
    geometryVersion: 'version-1',
    metres: 400,
    seconds: 70,
    cursorMetres: 100,
    progress: { latitude: -17.8, longitude: 31 },
  }));
  assert.equal(same.pickupApproach?.geometry, 'unchanged');
  assert.deepEqual(same.pickupApproach?.line, []);
  const gone = readCustomerDeliveryDetail(payload({ geometry: 'unavailable' }));
  assert.equal(gone.pickupApproach?.geometry, 'unavailable');
});

test('a missing cache is repaired once and the next poll sends the stored version', () => {
  clearTrackedGeometry();
  const line = [
    { latitude: -17.8, longitude: 31 },
    { latitude: -17.79, longitude: 31 },
  ];
  const broken = applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'unchanged',
    geometryVersion: 'version-1',
    metres: 100,
    seconds: 20,
    cursorMetres: 0,
    progress: line[0],
    line: [],
  }));
  assert.equal(broken.inconsistent, true);
  assert.equal(trackingGeometryQuery(ACCOUNT, 'delivery-1'), '');
  const repaired = applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'new',
    geometryVersion: 'version-1',
    metres: 100,
    seconds: 20,
    cursorMetres: 0,
    progress: line[0],
    line,
    along: [0, 100],
  }));
  assert.equal(repaired.inconsistent, false);
  assert.equal(trackingGeometryQuery(ACCOUNT, 'delivery-1'), 'version-1');
  const following = applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'unchanged',
    geometryVersion: 'version-1',
    metres: 40,
    seconds: 8,
    cursorMetres: 40,
    progress: line[0],
    line: [],
  }));
  assert.equal(following.inconsistent, false);
  assert.equal(trackingGeometryQuery(ACCOUNT, 'delivery-1'), 'version-1');
});

test('an unavailable route and a new version cannot keep the previous line', () => {
  clearTrackedGeometry();
  const line = [
    { latitude: -17.8, longitude: 31 },
    { latitude: -17.79, longitude: 31 },
  ];
  applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'new',
    geometryVersion: 'version-1',
    metres: 100,
    seconds: 20,
    cursorMetres: 0,
    progress: line[0],
    line,
    along: [0, 100],
  }));
  const failed = applyTrackedGeometry(ACCOUNT, delivery({ geometry: 'unavailable' }));
  assert.equal(failed.delivery.pickupApproach, null);
  assert.equal(trackedGeometry(ACCOUNT, 'delivery-1'), null);
  assert.equal(trackingGeometryQuery(ACCOUNT, 'delivery-1'), '');
  applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'new',
    geometryVersion: 'version-2',
    metres: 80,
    seconds: 16,
    cursorMetres: 0,
    progress: line[1],
    line,
    along: [0, 80],
  }));
  const stale = applyTrackedGeometry(ACCOUNT, delivery({
    geometry: 'unchanged',
    geometryVersion: 'version-1',
    metres: 80,
    seconds: 16,
    cursorMetres: 0,
    progress: line[1],
    line: [],
  }));
  assert.equal(stale.inconsistent, true);
  assert.deepEqual(stale.delivery.pickupApproach?.line, []);
  assert.equal(trackedGeometry(ACCOUNT, 'delivery-1'), null);
});

test('trimming follows the server cursor and a shorter remaining line stays inside the held camera', () => {
  const line = [
    { latitude: -17.82, longitude: 31.05 },
    { latitude: -17.81, longitude: 31.05 },
    { latitude: -17.8, longitude: 31.06 },
  ];
  const trimmed = trimTrackedLine(line, [0, 1_000, 2_200], 1_000, line[1] ?? line[0]!);
  assert.deepEqual(trimmed, [line[1], line[2]]);
  const frame = { latitude: -17.81, longitude: 31.055, latitudeDelta: 0.1, longitudeDelta: 0.1 };
  assert.equal(trackingFrameHolds(line, frame, 400, 700, 72), true);
  assert.equal(trackingFrameHolds(trimmed, frame, 400, 700, 72), true);
  assert.equal(trackingMapCreation(true, false), 'keep');
});

function delivery(
  approach: Record<string, unknown>,
  status: CustomerDeliveryDetail['status'] = 'COLLECTING',
): CustomerDeliveryDetail {
  return readCustomerDeliveryDetail(payload(approach, status));
}

function payload(approach: Record<string, unknown>, status = 'COLLECTING') {
  return {
    id: 'delivery-1',
    status,
    currency: 'USD',
    offeredPrice: '4.50',
    suggestedPrice: '3.00',
    serviceClass: 'EXPRESS',
    deliverBy: null,
    distanceMeters: 2_400,
    pickup: { address: 'Pickup', latitude: -17.82, longitude: 31.05 },
    dropoff: { address: 'Dropoff', latitude: -17.78, longitude: 31.06 },
    parcel: { description: 'Documents' },
    riderLocation: { latitude: -17.81, longitude: 31.05, updatedAt: '2026-12-02T00:00:00.000Z' },
    pickupApproach: approach,
    rider: { name: 'Ada Rider', verified: true, hasProfilePhoto: false },
    rating: { eligible: false, submitted: false },
  };
}
