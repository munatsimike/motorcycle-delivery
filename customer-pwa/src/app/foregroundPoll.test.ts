import assert from 'node:assert/strict';
import test from 'node:test';
import { DeliveryPoll } from '../api/screenRecovery.ts';
import { TRACKING_POLL_MS } from '../deliveries/tracking.ts';
import { setCustomerBackgroundPaused } from './mobileAccess.ts';
import { HOME_REFRESH_MS, OFFER_NEARBY_POLL_MS, attachForegroundPoll, type PollListener } from './foregroundPoll.ts';
import { readBrowserLocation } from '../home/browserLocation.ts';

type Harness = {
  visible: boolean;
  refresh: () => void;
  started: number;
  aborted: number;
  intervals: number[];
  active: () => number[];
  fire: (id: number) => void;
  emit: (target: PollListener) => void;
  listening: () => number;
  stop: () => void;
};

function harness(intervalMs: number, visible: boolean, refresh: () => void = () => {}): Harness {
  let shown = visible;
  let nextId = 1;
  const timers = new Map<number, { callback: () => void; ms: number }>();
  const listeners: Record<PollListener, Set<() => void>> = { visibility: new Set(), online: new Set() };
  const intervals: number[] = [];
  let started = 0;
  let aborted = 0;
  const stop = attachForegroundPoll({
    intervalMs,
    refresh: () => {
      started += 1;
      refresh();
    },
    visible: () => shown,
    clock: {
      setInterval: (callback, ms) => {
        const id = nextId;
        nextId += 1;
        timers.set(id, { callback, ms });
        intervals.push(ms);
        return id;
      },
      clearInterval: (id) => {
        timers.delete(id);
      },
    },
    listen: (target, listener) => {
      listeners[target].add(listener);
      return () => listeners[target].delete(listener);
    },
  });
  return {
    get visible() { return shown; },
    set visible(value: boolean) { shown = value; },
    refresh,
    get started() { return started; },
    get aborted() { return aborted; },
    intervals,
    active: () => [...timers.keys()],
    fire: (id) => timers.get(id)?.callback(),
    emit: (target) => {
      for (const listener of [...listeners[target]]) listener();
    },
    listening: () => listeners.visibility.size + listeners.online.size,
    stop: () => {
      aborted += 1;
      stop();
    },
  };
}

test('the home and tracking polls keep their intervals', () => {
  assert.equal(HOME_REFRESH_MS, 20_000);
  assert.equal(OFFER_NEARBY_POLL_MS, 20_000);
  assert.equal(TRACKING_POLL_MS, 8_000);
});

test('hiding suspends the timer without refreshing or cancelling the current read', () => {
  const poll = harness(TRACKING_POLL_MS, true);
  assert.equal(poll.started, 1);
  assert.equal(poll.active().length, 1);
  const running = poll.active()[0];
  poll.visible = false;
  poll.emit('visibility');
  assert.equal(poll.started, 1);
  assert.deepEqual(poll.active(), []);
  assert.equal(poll.aborted, 0);
  poll.fire(running ?? 0);
  assert.equal(poll.started, 1);
});

test('showing refreshes immediately and restarts one interval', () => {
  const poll = harness(HOME_REFRESH_MS, false);
  assert.equal(poll.started, 0);
  assert.deepEqual(poll.active(), []);
  poll.visible = true;
  poll.emit('visibility');
  assert.equal(poll.started, 1);
  assert.equal(poll.active().length, 1);
  assert.deepEqual(poll.intervals, [HOME_REFRESH_MS]);
});

test('a screen mounted while hidden waits until it is visible', () => {
  const poll = harness(TRACKING_POLL_MS, false);
  assert.equal(poll.started, 0);
  assert.deepEqual(poll.active(), []);
  poll.emit('online');
  assert.equal(poll.started, 0);
  assert.deepEqual(poll.active(), []);
  poll.visible = true;
  poll.emit('visibility');
  assert.equal(poll.started, 1);
  assert.equal(poll.active().length, 1);
});

test('repeated visibility changes keep a single timer', () => {
  const poll = harness(TRACKING_POLL_MS, true);
  for (let change = 0; change < 3; change += 1) {
    poll.visible = false;
    poll.emit('visibility');
    poll.visible = true;
    poll.emit('visibility');
  }
  assert.equal(poll.active().length, 1);
  assert.equal(poll.started, 4);
  assert.equal(poll.intervals.length, 4);
  assert.equal(poll.aborted, 0);
});

test('online and visibility refresh share one in-flight read and one timer', () => {
  const delivery = new DeliveryPoll();
  let opens = 0;
  const poll = harness(TRACKING_POLL_MS, false, () => {
    const started = delivery.start(false);
    if (started) opens += 1;
  });
  poll.visible = true;
  poll.emit('visibility');
  poll.emit('online');
  assert.equal(opens, 1);
  assert.equal(poll.started, 2);
  assert.equal(poll.active().length, 1);
  delivery.stop();
});

test('coming online while visible refreshes without a second timer', () => {
  const poll = harness(HOME_REFRESH_MS, true);
  poll.emit('online');
  assert.equal(poll.started, 2);
  assert.equal(poll.active().length, 1);
  assert.equal(poll.intervals.length, 1);
});

test('coming online while hidden does not start polling', () => {
  const poll = harness(HOME_REFRESH_MS, true);
  poll.visible = false;
  poll.emit('visibility');
  poll.emit('online');
  assert.equal(poll.started, 1);
  assert.deepEqual(poll.active(), []);
});

test('the desktop restriction stops polling and location reads without discarding the screen', async () => {
  const poll = harness(HOME_REFRESH_MS, true);
  assert.equal(poll.started, 1);
  setCustomerBackgroundPaused(true);
  try {
    assert.equal(poll.started, 1);
    assert.deepEqual(poll.active(), []);
    assert.equal((await readBrowserLocation(0)).status, 'position-unavailable');
    setCustomerBackgroundPaused(false);
    assert.equal(poll.started, 2);
    assert.equal(poll.active().length, 1);
  } finally {
    setCustomerBackgroundPaused(false);
    poll.stop();
  }
});

test('a running interval refreshes and cleanup removes the timer and listeners', () => {
  const poll = harness(OFFER_NEARBY_POLL_MS, true);
  const id = poll.active()[0];
  assert.equal(typeof id, 'number');
  poll.fire(id ?? 0);
  assert.equal(poll.started, 2);
  assert.equal(poll.listening(), 2);
  poll.stop();
  assert.deepEqual(poll.active(), []);
  assert.equal(poll.listening(), 0);
  poll.visible = true;
  poll.emit('visibility');
  poll.emit('online');
  assert.equal(poll.started, 2);
  assert.equal(poll.aborted, 1);
});
