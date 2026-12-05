import assert from 'node:assert/strict';
import test from 'node:test';
import { HOME_MOTORCYCLE_WIDTH, canExpandHomeGroup, groupHomeMarkers, pickupEtaLabel, type ProjectedRider } from './homeMarkers.ts';
import { closestNearbyMarkers, nearbyHomeCountLabel, type NearbyMarker } from './nearby.ts';

const now = new Date('2026-01-01T12:00:00Z');
const expiresAt = new Date(now.getTime() + 60_000).toISOString();
const customer = { latitude: 0, longitude: 0 };
const rider = (id: string, longitude = 0): NearbyMarker => ({ id, latitude: 0, longitude, expiresAt });
const projected = (id: string, x: number, y: number): ProjectedRider => ({ point: rider(id), x, y });

test('Home marker is 52px and ETA is a minimum one minute at 25 km/h', () => {
  assert.equal(HOME_MOTORCYCLE_WIDTH, 52);
  assert.equal(pickupEtaLabel(customer, rider('a'), now), '1 min away');
  assert.equal(pickupEtaLabel(customer, rider('b', 0.004), now), '2 min away');
  assert.equal(pickupEtaLabel(customer, rider('c', 0.01), now), '3 min away');
});

test('ETA is hidden for missing or invalid customer location and expired riders', () => {
  assert.equal(pickupEtaLabel(null, rider('a'), now), null);
  assert.equal(pickupEtaLabel({ latitude: 999, longitude: 0 }, rider('a'), now), null);
  assert.equal(pickupEtaLabel(customer, { ...rider('a'), expiresAt: now.toISOString() }, now), null);
});

test('overlapping markers group around a real nearest rider and separate as zoom increases', () => {
  const points = [projected('a', 100, 100), projected('b', 130, 120), projected('c', 250, 100)];
  const groups = groupHomeMarkers(points, now);
  assert.deepEqual(groups.map(group => group.members.map(({ point }) => point.id)), [['a', 'b'], ['c']]);
  assert.equal(groups[0]?.anchor, points[0]);
  assert.equal(groupHomeMarkers(points.map(point => ({ ...point, x: point.x * 4, y: point.y * 4 })), now).length, 3);
});

test('identical positions group without inventing new coordinates', () => {
  const points = [projected('a', 100, 100), projected('b', 100, 100)];
  const groups = groupHomeMarkers(points, now);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]?.members.length, 2);
  assert.equal(groups[0]?.anchor, points[0]);
  assert.equal(canExpandHomeGroup(groups[0]!, 14), false);
});

test('a cluster expands only when its coordinates differ and zoom is below the limit', () => {
  const group = groupHomeMarkers([projected('a', 100, 100), { ...projected('b', 110, 110), point: rider('b', 0.001) }], now)[0]!;
  assert.equal(canExpandHomeGroup(group, 14), true);
  assert.equal(canExpandHomeGroup(group, 20), false);
});

test('expiry and invalid screen projections never contribute to clusters', () => {
  const expired = { ...projected('b', 105, 100), point: { ...rider('b'), expiresAt: now.toISOString() } };
  const groups = groupHomeMarkers([projected('a', 100, 100), expired, projected('c', NaN, 0)], now);
  assert.deepEqual(groups.flatMap(group => group.members.map(({ point }) => point.id)), ['a']);
});

test('display cap and group count do not reduce the Home availability count', () => {
  const points = Array.from({ length: 40 }, (_, index) => rider(String(index), index * 0.001));
  const shown = closestNearbyMarkers(points, customer);
  assert.equal(shown.length, 30);
  const groups = groupHomeMarkers(shown.map((point, index) => ({ point, x: index, y: 0 })), now);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]?.members.length, 30);
  assert.equal(nearbyHomeCountLabel({ status: 'ready', count: points.length }), '40 riders available');
});
