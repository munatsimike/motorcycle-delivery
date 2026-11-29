import assert from 'node:assert/strict';
import test from 'node:test';
import { TRACKING_POLL_MS, shouldPollDelivery, type CustomerDeliveryDetail } from './tracking.ts';
import {
  CompletedRouteRead,
  completedRouteIdentity,
  completedRouteShowsError,
  sameCompletedRoute,
} from './completedRoute.ts';

const LINE = [
  { latitude: -17.82, longitude: 31.05 },
  { latitude: -17.83, longitude: 31.06 },
];

function trip(overrides: Partial<CustomerDeliveryDetail> = {}): CustomerDeliveryDetail {
  return {
    id: 'delivery-1',
    status: 'IN_TRANSIT',
    currency: 'USD',
    offeredPrice: null,
    suggestedPrice: '4.50',
    customerOffer: null,
    serviceClass: null,
    deliverBy: null,
    distanceMeters: 1200,
    pickupAddress: 'Pickup road',
    senderName: null,
    pickupLatitude: -17.82,
    pickupLongitude: 31.05,
    dropoffAddress: 'Drop-off road',
    recipientName: null,
    dropoffLatitude: -17.83,
    dropoffLongitude: 31.06,
    parcelDescription: 'parcel',
    pickupContactPhone: null,
    pickupLandmark: null,
    pickupInstructions: null,
    recipientPhone: null,
    dropoffLandmark: null,
    dropoffInstructions: null,
    parcelSize: null,
    parcelInstructions: null,
    paymentMethod: null,
    cancellation: null,
    createdAt: null,
    completedAt: null,
    riderLocation: { latitude: -17.821, longitude: 31.051, updatedAt: '2026-11-29T12:00:00.000Z', bearingDegrees: 90 },
    pickupApproach: { metres: 400, seconds: 80, line: [{ latitude: -17.821, longitude: 31.051 }] },
    rider: null,
    rating: { eligible: false, submitted: false, stars: null },
    ...overrides,
  };
}

test('repeated polls with the same coordinates reuse one successful route', () => {
  const routes = new CompletedRouteRead();
  const delivery = trip();
  const first = routes.decide(delivery);
  assert.equal(first.action, 'fetch');
  if (first.action !== 'fetch') return;
  assert.equal(routes.accept(first.generation, LINE), 'stored');
  assert.equal(routes.decide(delivery).action, 'reuse');
  assert.equal(routes.decide({ ...delivery, riderLocation: { ...delivery.riderLocation!, bearingDegrees: 180 } }).action, 'reuse');
  assert.deepEqual(routes.line(), LINE);
});

test('changed pickup or drop-off coordinates request a fresh route', () => {
  const routes = new CompletedRouteRead();
  const first = routes.decide(trip());
  assert.equal(first.action, 'fetch');
  if (first.action !== 'fetch') return;
  routes.accept(first.generation, LINE);
  const moved = routes.decide(trip({ dropoffLatitude: -17.84 }));
  assert.equal(moved.action, 'fetch');
  if (moved.action !== 'fetch') return;
  assert.equal(moved.clearLine, true);
  assert.notEqual(moved.generation, first.generation);
  assert.equal(routes.accept(moved.generation, [{ latitude: -17.82, longitude: 31.05 }, { latitude: -17.84, longitude: 31.06 }]), 'stored');
  assert.equal(routes.line()[1]?.latitude, -17.84);
});

test('opening another delivery invalidates the previous route', () => {
  const routes = new CompletedRouteRead();
  const first = routes.decide(trip());
  if (first.action !== 'fetch') return;
  routes.accept(first.generation, LINE);
  const next = routes.decide(trip({ id: 'delivery-2' }));
  assert.equal(next.action, 'fetch');
  if (next.action !== 'fetch') return;
  assert.equal(next.clearLine, true);
  assert.equal(routes.line().length, 0);
  assert.equal(sameCompletedRoute(completedRouteIdentity(trip())!, completedRouteIdentity(trip({ id: 'delivery-2' }))!), false);
});

test('a failed route request is fetched again and a success is then reused', () => {
  const routes = new CompletedRouteRead();
  const failed = routes.decide(trip());
  assert.equal(failed.action, 'fetch');
  if (failed.action !== 'fetch') return;
  assert.equal(routes.reject(failed.generation, false), 'retry');
  const retry = routes.decide(trip());
  assert.equal(retry.action, 'fetch');
  if (retry.action !== 'fetch') return;
  assert.equal(routes.accept(retry.generation, LINE), 'stored');
  assert.equal(routes.decide(trip()).action, 'reuse');
});

test('an unavailable route is not reused', () => {
  const routes = new CompletedRouteRead();
  const missing = routes.decide(trip());
  if (missing.action !== 'fetch') return;
  assert.equal(routes.accept(missing.generation, []), 'unavailable');
  assert.equal(routes.decide(trip()).action, 'fetch');
});

test('a cancelled route request does not show an error or block recovery', () => {
  const routes = new CompletedRouteRead();
  const started = routes.decide(trip());
  if (started.action !== 'fetch') return;
  assert.equal(routes.reject(started.generation, true), 'ignored');
  assert.equal(completedRouteShowsError(), false);
  assert.equal(routes.decide(trip()).action, 'fetch');
});

test('a stale route response cannot replace the current route', () => {
  const routes = new CompletedRouteRead();
  const first = routes.decide(trip());
  if (first.action !== 'fetch') return;
  const moved = routes.decide(trip({ pickupLatitude: -17.81 }));
  if (moved.action !== 'fetch') return;
  assert.equal(routes.accept(first.generation, LINE), 'stale');
  assert.equal(routes.line().length, 0);
  const replacement = [{ latitude: -17.81, longitude: 31.05 }, { latitude: -17.83, longitude: 31.06 }];
  assert.equal(routes.accept(moved.generation, replacement), 'stored');
  assert.deepEqual(routes.line(), replacement);
  routes.stop();
  assert.equal(routes.accept(moved.generation, replacement), 'stale');
  assert.equal(routes.line().length, 0);
});

test('overlapping route reads wait instead of starting a second request', () => {
  const routes = new CompletedRouteRead();
  const first = routes.decide(trip());
  assert.equal(first.action, 'fetch');
  assert.equal(routes.decide(trip()).action, 'wait');
});

test('motorcycle tracking stays on the delivery poll and is not part of the route identity', () => {
  const before = trip();
  const movedRider = trip({
    riderLocation: { latitude: -17.825, longitude: 31.055, updatedAt: '2026-11-29T12:00:08.000Z', bearingDegrees: 40 },
    pickupApproach: { metres: 120, seconds: 30, line: [{ latitude: -17.825, longitude: 31.055 }] },
  });
  assert.deepEqual(completedRouteIdentity(before), completedRouteIdentity(movedRider));
  assert.equal(TRACKING_POLL_MS, 8_000);
  const marketplace = trip({
    status: 'OUT_FOR_DELIVERY',
    serviceClass: 'EXPRESS',
    riderLocation: { latitude: -17.825, longitude: 31.055, updatedAt: '2026-11-29T12:00:08.000Z', bearingDegrees: 40 },
  });
  assert.equal(completedRouteIdentity(marketplace), null);
  assert.equal(shouldPollDelivery(marketplace), true);
});

test('a route that no longer applies is cleared', () => {
  const routes = new CompletedRouteRead();
  const started = routes.decide(trip());
  if (started.action !== 'fetch') return;
  routes.accept(started.generation, LINE);
  assert.equal(routes.decide(trip({ status: 'DELIVERED' })).action, 'clear');
  assert.equal(routes.line().length, 0);
  assert.equal(routes.decide(trip({ status: 'DELIVERED' })).action, 'idle');
});
