import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyMapSession, releaseMapSession, releaseMarkerMap, shouldStartMap } from './mapCleanup.ts';

test('a closed dialog does not start a map when its loader finishes', () => {
  assert.equal(shouldStartMap(false, true), true);
  assert.equal(shouldStartMap(true, true), false);
  assert.equal(shouldStartMap(false, false), false);
});

test('closing a map removes listeners, markers, overlays, and the map', () => {
  const removed: string[] = [];
  const detached: string[] = [];
  const cleared: object[] = [];
  const map = { id: 'map' };
  const marker = { id: 'pin', setMap: () => detached.push('pin') };
  const overlay = { id: 'line', setMap: () => detached.push('line') };
  const session = emptyMapSession();
  session.map = map;
  session.markers.push(marker);
  session.overlays.push(overlay);
  session.listeners.push({ remove: () => removed.push('click') }, { remove: () => removed.push('drag') });

  releaseMapSession(session, (instance) => cleared.push(instance));
  releaseMapSession(session, (instance) => cleared.push(instance));

  assert.deepEqual(removed, ['click', 'drag']);
  assert.deepEqual(detached, ['pin', 'line']);
  assert.deepEqual(cleared, [marker, map]);
  assert.equal(session.map, null);
  assert.equal(session.listeners.length, 0);
  assert.equal(session.markers.length, 0);
  assert.equal(session.overlays.length, 0);
});

test('repeated tracking visits do not keep extra rider markers', () => {
  const detached: string[] = [];
  const markers = new Map<string, { setMap: (map: null) => void }>();
  for (let visit = 0; visit < 5; visit += 1) {
    markers.set(`rider-${visit}`, { setMap: () => detached.push(`rider-${visit}`) });
    releaseMarkerMap(markers);
    assert.equal(markers.size, 0);
  }
  assert.deepEqual(detached, ['rider-0', 'rider-1', 'rider-2', 'rider-3', 'rider-4']);
  releaseMarkerMap(markers);
  assert.equal(detached.length, 5);
});
