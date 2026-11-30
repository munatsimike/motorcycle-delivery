import assert from 'node:assert/strict';
import test from 'node:test';
import { offerCountdownFor, countdownSecondsUntil, millisecondsUntilCountdownChange, offerResponseSeconds, offerResponseLabel, routeCooldownSeconds, routeCooldownErrorDeadline, soonestDelay } from './offerResponse.ts';

test('countdown follows absolute server deadline and stops at zero', () => {
  const now = Date.parse('2026-11-21T20:00:00Z');
  const delivery = { status: 'CREATED', offerResponseExpiresAt: new Date(now + 300000).toISOString() };
  assert.equal(offerResponseSeconds(delivery, now), 300);
  assert.equal(offerResponseSeconds({...delivery}, now + 61000), 239);
  assert.equal(offerResponseSeconds(delivery, now + 300000), 0);
  assert.equal(offerResponseSeconds(delivery, now + 400000), 0);
  assert.equal(offerResponseSeconds({...delivery, status: 'RIDER_ASSIGNED'}, now), null);
  assert.equal(offerResponseSeconds({...delivery, offerResponseExpiresAt: null}, now), null);
  assert.equal(offerResponseLabel(239), '3:59');
  assert.equal(offerResponseLabel(0), '0:00');
});

test('a visible countdown ticks without waking the page until the deadline', () => {
  const now = 10_000;
  const deadline = now + 2_500;
  const ticks: number[] = [];
  let cursor = now;
  while (cursor < deadline) {
    const delay = millisecondsUntilCountdownChange(deadline, cursor);
    assert.ok(delay);
    ticks.push(countdownSecondsUntil(deadline, cursor));
    cursor += delay;
  }
  assert.deepEqual(ticks, [3, 2, 1]);
  assert.equal(countdownSecondsUntil(deadline, cursor), 0);
  assert.equal(millisecondsUntilCountdownChange(deadline, cursor), null);
  assert.equal(soonestDelay([deadline, deadline + 60_000], now), 2_500);
  assert.equal(soonestDelay([deadline], deadline), null);
  assert.equal(offerResponseSeconds({ status: 'CREATED', offerResponseExpiresAt: new Date(deadline).toISOString() }, now), 3);
  assert.equal(offerResponseSeconds({ status: 'CREATED', offerResponseExpiresAt: new Date(deadline).toISOString() }, deadline), 0);
});

test('route cooldown uses the original response deadline', () => {
  const now = Date.parse('2026-11-21T20:00:00Z');
  const delivery = {status: 'NO_RIDER_FOUND', offerResponseExpiresAt: new Date(now).toISOString()};
  assert.equal(routeCooldownSeconds(delivery, now), 300);
  assert.equal(routeCooldownSeconds(delivery, now + 299999), 1);
  assert.equal(routeCooldownSeconds(delivery, now + 300000), 0);
  assert.equal(routeCooldownSeconds({...delivery, status: 'DELIVERED'}, now), 0);
  assert.equal(routeCooldownErrorDeadline('ROUTE_COOLDOWN_UNTIL 2026-11-21T20:00:00.000Z'), now);
});


test('offer clocks are mutually exclusive as bids arrive and are withdrawn', () => {
  const state = { offersLoaded: true, offerCount: 0, searchDeadline: 360_000, decisionDeadline: 300_000 };
  assert.deepEqual(offerCountdownFor(state), { kind: 'search', deadline: 360_000 });
  assert.deepEqual(offerCountdownFor({ ...state, offerCount: 1 }), { kind: 'decision', deadline: 300_000 });
  assert.deepEqual(offerCountdownFor({ ...state, offerCount: 2 }), { kind: 'decision', deadline: 300_000 });
  assert.deepEqual(offerCountdownFor({ ...state, offerCount: 1 }), { kind: 'decision', deadline: 300_000 });
  assert.deepEqual(offerCountdownFor(state), { kind: 'search', deadline: 360_000 });
});

test('offer clocks do not invent deadlines or show search before offers load', () => {
  const state = { offersLoaded: false, offerCount: 0, searchDeadline: 360_000, decisionDeadline: 300_000 };
  assert.equal(offerCountdownFor(state), null);
  assert.equal(offerCountdownFor({ ...state, offersLoaded: true, searchDeadline: NaN }), null);
  assert.equal(offerCountdownFor({ ...state, offersLoaded: true, offerCount: 1, decisionDeadline: NaN }), null);
  assert.deepEqual(offerCountdownFor({ ...state, offersLoaded: true, decisionDeadline: NaN }), { kind: 'search', deadline: 360_000 });
});
