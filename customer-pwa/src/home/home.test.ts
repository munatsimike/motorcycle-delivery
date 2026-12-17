import assert from 'node:assert/strict';
import test from 'node:test';
import { NEIGHBORHOOD_SPAN, ZIMBABWE, ZIMBABWE_ZOOM, cameraFor, homeMapPadding, homeSpanForPoints, isValidMapPoint, sameMapPoint, shouldAutoFrame, shouldMoveHomeCamera } from './camera.ts';
import {
  dismissLocationNotice,
  homeLocationNoticeVisible,
  locationRecoveryGuide,
  locationRecoveryMessage,
  recoverLocation,
  moreLocationRowVisible,
  observeGeolocationPermission,
  readLocationAccess,
  subscribeLocationAccess,
  readGeolocationPermission,
  requestHomeLocation,
  resetLocationNoticeForTests,
  showHomeRecenter,
  shouldVerifyLocationRecovery,
} from './locationNotice.ts';
import {
  applyCustomerLocationAvatar,
  CUSTOMER_LOCATION_AVATAR_ANCHOR,
  CUSTOMER_LOCATION_AVATAR_SIZE,
  CUSTOMER_LOCATION_DOT,
  customerLocationAvatarIcon,
  customerLocationIcon,
} from './customerLocation.ts';
import { bindHomeMapGestures } from './homeMapGestures.ts';
import {
  closestNearbyMarkers,
  filterValidNearbyRiderPoints,
  locationFromGeolocationError,
  nearbyHomeCountLabel,
  nextNearbyMarkers,
  readNearbyRiderMap,
  type DeviceLocation,
  type NearbyMarker,
} from './nearby.ts';

const future = new Date(Date.now() + 60_000).toISOString();
const past = new Date(Date.now() - 60_000).toISOString();

test('an unchanged customer location keeps the same point', () => {
  const point = { latitude: -17.8292, longitude: 31.0522 };
  assert.equal(sameMapPoint(point, { latitude: point.latitude, longitude: point.longitude }), true);
  assert.equal(sameMapPoint(point, { latitude: point.latitude, longitude: point.longitude + 0.0001 }), false);
  assert.equal(sameMapPoint(null, null), true);
  assert.equal(sameMapPoint(null, point), false);
  assert.equal(sameMapPoint(point, null), false);
});

test('the first camera is Zimbabwe and a later fix stays locked', () => {
  assert.equal(ZIMBABWE.latitude, -19.0154);
  assert.equal(ZIMBABWE.longitude, 29.95);
  assert.ok(ZIMBABWE.latitude < -15.6 && ZIMBABWE.latitude > -22.5);
  assert.ok(ZIMBABWE.longitude > 25.2 && ZIMBABWE.longitude < 33.1);
  assert.equal(ZIMBABWE_ZOOM, 7);
  assert.equal(NEIGHBORHOOD_SPAN, 0.027);
  const customer = { latitude: -17.8, longitude: 31.04 };
  const framed = cameraFor({
    center: customer,
    size: { width: 390, height: 700 },
    span: NEIGHBORHOOD_SPAN,
    padding: homeMapPadding(700),
    pin: customer,
  });
  assert.ok(framed.center.latitude > customer.latitude);
  assert.equal(framed.center.longitude, customer.longitude);
  assert.ok(framed.zoom > ZIMBABWE_ZOOM);
  assert.equal(shouldAutoFrame({ gestured: false, locked: false, customer, cardHeight: 220 }), true);
  assert.equal(shouldAutoFrame({ gestured: true, locked: false, customer, cardHeight: 220 }), false);
  assert.equal(shouldAutoFrame({ gestured: false, locked: true, customer, cardHeight: 220 }), false);
  assert.equal(shouldAutoFrame({ gestured: false, locked: false, customer: null, cardHeight: 220 }), false);
  assert.equal(shouldAutoFrame({ gestured: false, locked: false, customer, cardHeight: 0 }), false);
});

test('a customer fix frames the map when no riders are nearby and polling does not move it', () => {
  const customer = { latitude: -17.8, longitude: 31.04 };
  assert.equal(isValidMapPoint(customer), true);
  assert.equal(isValidMapPoint(null), false);
  assert.equal(isValidMapPoint({ latitude: Number.NaN, longitude: 31 }), false);
  assert.equal(isValidMapPoint({ latitude: 91, longitude: 31 }), false);
  assert.equal(homeSpanForPoints(customer, []), NEIGHBORHOOD_SPAN);
  assert.equal(shouldAutoFrame({ gestured: false, locked: false, customer, cardHeight: 220 }), true);
  assert.equal(shouldMoveHomeCamera('customer', false, false), true);
  assert.equal(shouldMoveHomeCamera('fallback', false, false), true);
  assert.equal(shouldMoveHomeCamera('fallback', true, false), false);
  assert.equal(shouldMoveHomeCamera('fallback', false, true), false);
  assert.equal(shouldMoveHomeCamera('customer', true, false), false);
  assert.equal(shouldMoveHomeCamera('customer', false, true), false);
  assert.equal(shouldMoveHomeCamera('poll', false, false), false);
  assert.equal(shouldMoveHomeCamera('poll', true, true), false);
  assert.equal(shouldMoveHomeCamera('recenter', true, true), true);
  assert.equal(showHomeRecenter(true), true);
  assert.equal(showHomeRecenter(false), false);
});

test('the location notice stays dismissed for the session and hides when location returns', async () => {
  resetLocationNoticeForTests();
  assert.equal(homeLocationNoticeVisible('loading'), false);
  assert.equal(homeLocationNoticeVisible('position-unavailable'), false);
  assert.equal(homeLocationNoticeVisible('ready'), false);
  assert.equal(homeLocationNoticeVisible('services-off'), true);
  assert.equal(homeLocationNoticeVisible('services-off'), true);
  assert.equal(homeLocationNoticeVisible('permission-denied'), true);
  assert.equal(homeLocationNoticeVisible('ready'), false);
  assert.equal(homeLocationNoticeVisible('permission-denied'), true);
  dismissLocationNotice();
  assert.equal(homeLocationNoticeVisible('permission-denied'), false);
  assert.equal(homeLocationNoticeVisible('services-off'), false);
  assert.equal(homeLocationNoticeVisible('ready'), false);
  assert.equal(await readGeolocationPermission(undefined), 'unknown');
  assert.equal(await readGeolocationPermission({ query: async () => { throw new Error('unsupported'); } }), 'unknown');
  assert.equal(await readGeolocationPermission({ query: async () => ({ state: 'prompt' }) }), 'prompt');
  assert.equal(await readGeolocationPermission({ query: async () => ({ state: 'denied' }) }), 'denied');
  resetLocationNoticeForTests();
});

test('a deliberate location retry does not reopen a dismissed automatic reminder', async () => {
  resetLocationNoticeForTests();
  try {
    dismissLocationNotice();
    assert.equal(homeLocationNoticeVisible('permission-denied'), false);
    assert.equal(homeLocationNoticeVisible('services-off'), false);
    const refused = { status: 'permission-denied', canAskAgain: false } as const;
    let reads = 0;
    const recovery = await recoverLocation(async () => 'denied', async () => { reads += 1; return refused; });
    assert.equal(reads, 1, 'a location action can still directly request browser access');
    assert.equal(recovery.guide, 'permissions');
    assert.equal(homeLocationNoticeVisible('permission-denied'), false, 'no second custom toast');
  } finally {
    resetLocationNoticeForTests();
  }
});

test('direct recovery after native refusal cannot overlap another native request', async () => {
  resetLocationNoticeForTests();
  try {
    const refused = { status: 'permission-denied', canAskAgain: false } as const;
    await requestHomeLocation('poll', async () => 'prompt', async () => refused);
    assert.equal(homeLocationNoticeVisible('permission-denied'), false);
    let resolveLocation!: (location: DeviceLocation) => void;
    const native = new Promise<DeviceLocation>((resolve) => { resolveLocation = resolve; });
    const retry = requestHomeLocation('retry', async () => 'prompt', () => native);
    assert.equal(homeLocationNoticeVisible('permission-denied'), false);
    assert.equal(requestHomeLocation('retry', async () => 'prompt', () => native), retry);
    resolveLocation(refused);
    await retry;
    assert.equal(homeLocationNoticeVisible('permission-denied'), false, 'automatic reminder remains suppressed after a refused retry');
  } finally {
    resetLocationNoticeForTests();
  }
});

test('the custom notice stays hidden throughout a native request and after refusal for the session', async () => {
  resetLocationNoticeForTests();
  try {
    const refused = { status: 'permission-denied', canAskAgain: false } as const;
    let finish!: (location: DeviceLocation) => void;
    const browserRequest = new Promise<DeviceLocation>((resolve) => { finish = resolve; });
    let requests = 0;
    const readLocation = () => { requests += 1; return browserRequest; };
    const pending = requestHomeLocation('poll', async () => 'prompt', readLocation);
    assert.equal(homeLocationNoticeVisible('permission-denied'), false);
    assert.equal(homeLocationNoticeVisible('services-off'), false);
    await Promise.resolve();
    assert.equal(requests, 1);
    // Recenter, foreground polls and even a remounted home share the same request.
    assert.equal(requestHomeLocation('retry', async () => 'prompt', readLocation), pending);
    assert.equal(requestHomeLocation('poll', async () => 'prompt', readLocation), pending);
    finish(refused);
    assert.deepEqual(await pending, refused);
    assert.equal(requests, 1);
    assert.equal(homeLocationNoticeVisible('permission-denied'), false);
    assert.equal(homeLocationNoticeVisible('services-off'), false);
    assert.deepEqual(await requestHomeLocation('poll', async () => 'prompt', readLocation), refused);
    assert.equal(requests, 1, 'polling must not ask again after refusal');

    // Explicit recovery is still available and a grant restores the rider search.
    const ready = { status: 'ready', latitude: -17.8, longitude: 31.04 } as const;
    assert.deepEqual(await requestHomeLocation('retry', async () => 'prompt', async () => ready), ready);
    assert.equal(homeLocationNoticeVisible('ready'), false);
    assert.deepEqual(await requestHomeLocation('poll', async () => 'granted', async () => ready), ready);
    assert.equal(homeLocationNoticeVisible('permission-denied'), false, 'grant does not clear the session hold');
  } finally {
    resetLocationNoticeForTests();
  }
});

test('a previously blocked permission uses custom recovery, without overlapping the next native request', async () => {
  resetLocationNoticeForTests();
  try {
    let calls = 0;
    const refused = { status: 'permission-denied', canAskAgain: false } as const;
    const readLocation = async () => { calls += 1; return refused; };
    assert.deepEqual(await requestHomeLocation('poll', async () => 'denied', readLocation), refused);
    assert.equal(calls, 0);
    assert.equal(homeLocationNoticeVisible('permission-denied'), true);
    assert.equal(homeLocationNoticeVisible('permission-denied', true), false);
    const recovery = requestHomeLocation('retry', async () => 'denied', readLocation);
    assert.equal(homeLocationNoticeVisible('permission-denied'), false);
    assert.deepEqual(await recovery, refused);
    assert.equal(calls, 1);
    assert.equal(homeLocationNoticeVisible('permission-denied'), false);
    resetLocationNoticeForTests();
    assert.equal(homeLocationNoticeVisible('permission-denied'), true, 'a new session may show recovery again');
  } finally {
    resetLocationNoticeForTests();
  }
});

test('the recovery notice still appears when location services are off', async () => {
  resetLocationNoticeForTests();
  try {
    const disabled = { status: 'services-off' } as const;
    const pending = requestHomeLocation('poll', async () => 'granted', async () => disabled);
    assert.equal(homeLocationNoticeVisible('services-off'), false);
    assert.deepEqual(await pending, disabled);
    assert.equal(homeLocationNoticeVisible('services-off'), true);
    const ready = { status: 'ready', latitude: -17.8, longitude: 31.04 } as const;
    const retry = requestHomeLocation('retry', async () => 'granted', async () => ready);
    assert.equal(homeLocationNoticeVisible('services-off'), false);
    assert.deepEqual(await retry, ready);
    assert.equal(homeLocationNoticeVisible('ready'), false);
  } finally {
    resetLocationNoticeForTests();
  }
});

test('More offers location recovery after a native refusal or notice dismissal and hides after recovery', async () => {
  resetLocationNoticeForTests();
  const snapshots: ReturnType<typeof readLocationAccess>[] = [];
  const stop = subscribeLocationAccess(() => snapshots.push(readLocationAccess()));
  try {
    assert.equal(moreLocationRowVisible(null, null), false, 'no flash before checking permission');
    assert.equal(moreLocationRowVisible('granted', null), false);
    assert.equal(moreLocationRowVisible('prompt', null), true);
    assert.equal(moreLocationRowVisible('denied', null), true);
    assert.equal(moreLocationRowVisible('unknown', null), true);
    const refused = { status: 'permission-denied', canAskAgain: false } as const;
    await requestHomeLocation('poll', async () => 'prompt', async () => refused);
    dismissLocationNotice();
    assert.equal(homeLocationNoticeVisible('permission-denied'), false);
    assert.equal(moreLocationRowVisible('denied', readLocationAccess()), true);
    assert.equal(moreLocationRowVisible('prompt', readLocationAccess()), true);
    assert.equal(moreLocationRowVisible('unknown', readLocationAccess()), true);
    assert.equal(moreLocationRowVisible('granted', readLocationAccess()), false, 'a site permission change removes the row');
    const ready = { status: 'ready', latitude: -17.8, longitude: 31.04 } as const;
    await requestHomeLocation('retry', async () => 'denied', async () => ready);
    assert.deepEqual(readLocationAccess(), { status: 'ready', permission: 'denied' }, 'only the outcome is retained, no coordinates');
    assert.equal(moreLocationRowVisible('granted', readLocationAccess()), false);
    assert.equal(moreLocationRowVisible('unknown', readLocationAccess()), false);
    assert.equal(moreLocationRowVisible('denied', readLocationAccess()), true, 'revocation brings the row back');
    assert.equal(homeLocationNoticeVisible('permission-denied'), false, 'More recovery must not reset the session hold');
    assert.equal(snapshots.length, 2);
    stop();
    await requestHomeLocation('poll', async () => 'denied', async () => refused);
    assert.equal(snapshots.length, 2, 'unmounted subscribers are removed');
  } finally {
    stop();
    resetLocationNoticeForTests();
  }
});

test('explicit recovery resumes Home location reads even when browser permission queries are unsupported', async () => {
  resetLocationNoticeForTests();
  try {
    const refused = { status: 'permission-denied', canAskAgain: false } as const;
    await requestHomeLocation('poll', async () => 'unknown', async () => refused);
    const ready = { status: 'ready', latitude: -17.8, longitude: 31.04 } as const;
    let reads = 0;
    const readLocation = async () => { reads += 1; return ready; };
    await requestHomeLocation('poll', async () => 'unknown', readLocation);
    assert.equal(reads, 0);
    await requestHomeLocation('retry', async () => 'unknown', readLocation);
    assert.equal(reads, 1);
    assert.deepEqual(await requestHomeLocation('poll', async () => 'unknown', readLocation), ready);
    assert.equal(reads, 2);
    assert.equal(homeLocationNoticeVisible('permission-denied'), false);
  } finally {
    resetLocationNoticeForTests();
  }
});

test('More distinguishes device location being off from site permission being granted', async () => {
  resetLocationNoticeForTests();
  try {
    await requestHomeLocation('poll', async () => 'granted', async () => ({ status: 'services-off' }));
    assert.equal(moreLocationRowVisible('granted', readLocationAccess()), true);
    assert.equal(locationRecoveryGuide('services-off'), 'services');
    const ready = { status: 'ready', latitude: -17.8, longitude: 31.04 } as const;
    await requestHomeLocation('retry', async () => 'granted', async () => ready);
    assert.equal(moreLocationRowVisible('granted', readLocationAccess()), false);
    await requestHomeLocation('poll', async () => 'granted', async () => ({ status: 'permission-denied', canAskAgain: false }));
    assert.equal(moreLocationRowVisible('granted', readLocationAccess()), true, 'OS-level denial can coexist with site grant');
    assert.equal(locationRecoveryGuide('permission-denied'), 'permissions');
    assert.equal(locationRecoveryGuide('ready'), null);
    assert.equal(locationRecoveryGuide('position-unavailable'), 'unavailable');
  } finally {
    resetLocationNoticeForTests();
  }
});

test('explicit Enable location starts the native request before an asynchronous permission check and recovers silently blocked access', async () => {
  resetLocationNoticeForTests();
  try {
    let finishPermission!: (permission: 'prompt') => void;
    const permissionPending = new Promise<'prompt'>((resolve) => { finishPermission = resolve; });
    let calls = 0;
    let locationCalls = 0;
    const readPermission = () => ++calls === 1 ? permissionPending : Promise.resolve('denied' as const);
    const refused = { status: 'permission-denied', canAskAgain: false } as const;
    const result = recoverLocation(readPermission, async () => { locationCalls += 1; return refused; });
    assert.equal(locationCalls, 1, 'location read starts in the click before the query resolves');
    assert.equal(homeLocationNoticeVisible('permission-denied'), false);
    finishPermission('prompt');
    const blocked = await result;
    assert.equal(blocked.guide, 'permissions', 'prompt state must not swallow a failed explicit request');
    assert.equal(blocked.permission, 'denied');
    assert.equal(homeLocationNoticeVisible('permission-denied'), false, 'no automatic reminder after denial');
    assert.deepEqual(locationRecoveryMessage('permissions'), {
      heading: 'Location needed',
      message: 'Location access is blocked. Enable it in your browser or phone settings.',
    });
    assert.deepEqual(locationRecoveryMessage('services'), {
      heading: 'Location is off',
      message: 'Turn on location in your phone settings.',
    });
    assert.match(locationRecoveryMessage('unavailable').message, /try again/);
    const granted = await recoverLocation(async () => 'denied', async () => ({ status: 'ready', latitude: -17.8, longitude: 31.04 }));
    assert.equal(granted.guide, null);
    assert.equal(granted.permission, 'granted');
    assert.equal(moreLocationRowVisible(granted.permission, readLocationAccess()), false);
  } finally {
    resetLocationNoticeForTests();
  }
});

test('both explicit recovery entry points get guidance for OS blocks, unavailable fixes, and browser failures', async () => {
  resetLocationNoticeForTests();
  try {
    let state: 'prompt' | 'granted' = 'prompt';
    const blocked = await recoverLocation(async () => state, async () => {
      state = 'granted';
      return { status: 'permission-denied', canAskAgain: false };
    });
    assert.equal(blocked.guide, 'permissions');
    assert.equal(blocked.permission, 'granted');
    assert.equal(moreLocationRowVisible('granted', readLocationAccess()), true, 'an OS-level denial must not hide More recovery');
    const services = await recoverLocation(async () => 'granted', async () => ({ status: 'services-off' }));
    assert.equal(services.guide, 'services');
    const unavailable = await recoverLocation(async () => 'granted', async () => ({ status: 'position-unavailable' }));
    assert.equal(unavailable.guide, 'unavailable');
    const failed = await recoverLocation(async () => 'unknown', async () => { throw new Error('Browser blocked geolocation'); });
    assert.equal(failed.guide, 'unavailable', 'exceptions also get useful feedback');
    const blockedUnavailable = await recoverLocation(async () => 'denied', async () => ({ status: 'position-unavailable' }));
    assert.equal(blockedUnavailable.guide, 'permissions');
    assert.equal(blockedUnavailable.location.status, 'permission-denied');
  } finally {
    resetLocationNoticeForTests();
  }
});

test('returning from settings verifies a newly granted permission once, not when merely visiting More', () => {
  const state = { permission: 'granted', previous: 'granted', awaitingSettings: true, leftForSettings: true, inFlight: false, visible: true } as const;
  assert.equal(shouldVerifyLocationRecovery(state), true);
  assert.equal(shouldVerifyLocationRecovery({ ...state, leftForSettings: false }), false);
  assert.equal(shouldVerifyLocationRecovery({ ...state, previous: 'denied', leftForSettings: false }), true);
  assert.equal(shouldVerifyLocationRecovery({ ...state, awaitingSettings: false }), false);
  assert.equal(shouldVerifyLocationRecovery({ ...state, inFlight: true }), false);
  assert.equal(shouldVerifyLocationRecovery({ ...state, visible: false }), false);
  assert.equal(shouldVerifyLocationRecovery({ ...state, permission: 'denied' }), false);
});

test('More observes browser permission changes and return from settings without requesting location', async () => {
  class FakePermission extends EventTarget {
    state = 'denied';
  }
  const first = new FakePermission();
  let current = first;
  let returnToApp: (() => void) | null = null;
  let queries = 0;
  const states: string[] = [];
  const stop = observeGeolocationPermission(
    { query: async () => { queries += 1; return current; } },
    (permission) => states.push(permission),
    (refresh) => { returnToApp = refresh; return () => { returnToApp = null; }; },
  );
  await Promise.resolve();
  assert.deepEqual(states, ['denied']);
  first.state = 'granted';
  first.dispatchEvent(new Event('change'));
  assert.deepEqual(states, ['denied', 'granted']);
  current = new FakePermission();
  assert.ok(returnToApp);
  (returnToApp as () => void)();
  await Promise.resolve();
  assert.equal(queries, 2);
  assert.deepEqual(states, ['denied', 'granted', 'denied']);
  first.dispatchEvent(new Event('change'));
  assert.equal(states.length, 3, 'obsolete permission object is detached');
  stop();
  current.dispatchEvent(new Event('change'));
  assert.equal(states.length, 3);
  assert.equal(returnToApp, null);
});

test('map initialization cannot prevent the first location frame when no riders are nearby', () => {
  const mapEvents = new Map<string, () => void>();
  const domEvents = new Map<string, EventListener>();
  const element = {
    addEventListener: (name: string, handler: EventListener) => domEvents.set(name, handler),
    removeEventListener: (name: string) => domEvents.delete(name),
  } as unknown as HTMLElement;
  let gestured = false;
  let drags = 0;
  const release = bindHomeMapGestures(element, (name, handler) => {
    mapEvents.set(name, handler);
    return { remove: () => { mapEvents.delete(name); } };
  }, () => { gestured = true; }, () => { drags += 1; });
  const customer = { latitude: 52.37, longitude: 4.89 };
  const points: NearbyMarker[] = [];

  // Maps can emit these events after initialization, layout changes, or setZoom.
  for (const name of ['zoom_changed', 'heading_changed', 'tilt_changed', 'center_changed']) mapEvents.get(name)?.();
  assert.equal(gestured, false);
  assert.equal(shouldAutoFrame({ gestured, locked: false, customer, cardHeight: 220 }), true);
  const camera = cameraFor({ center: customer, size: { width: 390, height: 700 }, span: homeSpanForPoints(customer, points), padding: homeMapPadding(700), pin: customer });
  assert.equal(camera.center.longitude, customer.longitude);
  assert.ok(Math.abs(camera.center.latitude - customer.latitude) < 0.01);
  assert.equal(homeSpanForPoints(customer, points), NEIGHBORHOOD_SPAN);

  for (const name of ['dragstart', 'dblclick']) {
    gestured = false;
    mapEvents.get(name)?.();
    assert.equal(gestured, true, name);
  }
  assert.equal(drags, 1);
  for (const [name, event] of [
    ['wheel', { }], ['touchstart', { touches: [{}, {}] }], ['keydown', { key: 'ArrowUp' }],
  ] as const) {
    gestured = false;
    domEvents.get(name)?.(event as unknown as Event);
    assert.equal(gestured, true, name);
  }
  assert.equal(shouldAutoFrame({ gestured, locked: false, customer, cardHeight: 220 }), false);
  gestured = false;
  domEvents.get('touchstart')?.({ touches: [{}] } as unknown as Event);
  domEvents.get('keydown')?.({ key: 'Tab' } as unknown as Event);
  assert.equal(gestured, false);
  release();
  assert.equal(mapEvents.size, 0);
  assert.equal(domEvents.size, 0);
});

const RIDERS = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
  '55555555-5555-4555-8555-555555555555',
] as const;

test('the home map shows the thirty closest riders and keeps their coordinates', () => {
  const customer = { latitude: -17.8, longitude: 31.05 };
  const points = Array.from({ length: 35 }, (_, index) => ({
    id: `${index.toString(16).padStart(8, '0')}-1111-4111-8111-111111111111`,
    latitude: customer.latitude + index * 0.01,
    longitude: customer.longitude,
    expiresAt: future,
  }));
  const shown = closestNearbyMarkers(points, customer);
  assert.equal(shown.length, 30);
  assert.deepEqual(shown.map((point) => point.latitude), points.slice(0, 30).map((point) => point.latitude));
  assert.equal(shown[0]?.longitude, points[0]?.longitude);
  assert.equal(points.length, 35);
  assert.equal(nearbyHomeCountLabel({ status: 'ready', count: points.length }), '35 riders available');
  assert.equal(nearbyHomeCountLabel({ status: 'ready', count: 10 }), '10 riders available');
});

test('nearby responses keep only unexpired approximate points', () => {
  const map = readNearbyRiderMap({
    count: 2,
    points: [
      { id: RIDERS[0], latitude: -17.8, longitude: 31.05, expiresAt: future },
      { id: RIDERS[1], latitude: -17.81, longitude: 31.06, expiresAt: past },
    ],
  });
  assert.equal(map.count, 1);
  assert.equal(map.points[0]?.id, RIDERS[0]);
  const mixed = readNearbyRiderMap({
    count: 2,
    points: [
      { id: RIDERS[0], latitude: 999, longitude: 31.05, expiresAt: future },
      { id: RIDERS[1], latitude: -17.82, longitude: 31.04, expiresAt: future },
      { latitude: -17.83, longitude: 31.07, expiresAt: future },
    ],
  });
  assert.equal(mixed.count, 1);
  assert.equal(mixed.points[0]?.id, RIDERS[1]);
  assert.throws(() => readNearbyRiderMap({ count: 0, points: [{ id: RIDERS[0], latitude: -17.8, longitude: 31.05, expiresAt: future }] }), /unavailable/);
});

test('stored nearby points keep their expiry and drop only the expired ones', () => {
  const points = [
    { id: RIDERS[0], latitude: -17.8, longitude: 31.05, expiresAt: future },
    { id: RIDERS[1], latitude: -17.81, longitude: 31.06, expiresAt: past },
  ];
  const kept = filterValidNearbyRiderPoints(points);
  assert.equal(kept.length, 1);
  assert.equal(kept[0]?.id, RIDERS[0]);
});

test('each available rider keeps one marker and a failed refresh keeps it', () => {
  const points = RIDERS.map((id, index) => ({
    id,
    latitude: -17.8 - index * 0.01,
    longitude: 31.05 + index * 0.01,
    expiresAt: future,
  }));
  assert.equal(nextNearbyMarkers([], { status: 'ready', points: [] }).length, 0);
  const one = nextNearbyMarkers([], { status: 'ready', points: [points[0]!] });
  assert.deepEqual(one.map((point) => point.id), [RIDERS[0]]);
  const two = nextNearbyMarkers(one, { status: 'ready', points: points.slice(0, 2) });
  assert.deepEqual(two.map((point) => point.id), RIDERS.slice(0, 2));
  const five = nextNearbyMarkers(two, { status: 'ready', points });
  assert.deepEqual(five.map((point) => point.id), [...RIDERS]);
  const moved = nextNearbyMarkers(five, {
    status: 'ready',
    points: [{ ...points[0]!, latitude: -17.8004, longitude: 31.0504 }],
  });
  assert.deepEqual(moved.map((point) => point.id), [RIDERS[0]]);
  assert.equal(moved[0]?.latitude, -17.8004);
  const failed = nextNearbyMarkers(moved, { status: 'failed' });
  assert.equal(failed[0]?.id, RIDERS[0]);
  const expired: NearbyMarker[] = [{ id: RIDERS[0], latitude: -17.8, longitude: 31.05, expiresAt: past }];
  assert.equal(nextNearbyMarkers(expired, { status: 'failed' }).length, 0);
  const mixed = nextNearbyMarkers(
    [
      { id: RIDERS[0], latitude: -17.8, longitude: 31.05, expiresAt: future },
      { id: RIDERS[1], latitude: -17.81, longitude: 31.06, expiresAt: past },
    ],
    { status: 'failed' },
  );
  assert.deepEqual(mixed.map((point) => point.id), [RIDERS[0]]);
});

test('the fallback customer location marker is a blue dot and not a motorcycle', () => {
  const icon = customerLocationIcon(0);
  assert.equal(icon.path, 0);
  assert.equal(icon.fillColor, '#1A73E8');
  assert.equal(icon.fillColor, CUSTOMER_LOCATION_DOT.fillColor);
  assert.equal(icon.scale, 6);
  assert.equal('url' in icon, false);
});

test('the customer silhouette uses a high-density PNG image anchored at its feet', () => {
  const size = CUSTOMER_LOCATION_AVATAR_SIZE;
  const scaledSize = { width: size, height: size };
  const anchor = CUSTOMER_LOCATION_AVATAR_ANCHOR;
  assert.deepEqual(anchor, { x: 13, y: 25 });
  const icon = customerLocationAvatarIcon(scaledSize, anchor);
  assert.equal(size, 26);
  assert.deepEqual(icon.scaledSize, scaledSize);
  assert.deepEqual(icon.anchor, anchor);
  assert.equal('path' in icon, false);
  assert.match(icon.url, /^data:image\/png;base64,/);
  const bytes = Buffer.from(icon.url.split(',')[1], 'base64');
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16), 52);
  assert.equal(bytes.readUInt32BE(20), 52);
});

test('the customer avatar falls back without throwing when image marker setup fails', () => {
  const dot = customerLocationIcon(0);
  const avatar = customerLocationAvatarIcon({}, {});
  const icons: unknown[] = [];
  const marker = { setIcon: (icon: unknown) => { icons.push(icon); } };
  assert.equal(applyCustomerLocationAvatar(marker, () => avatar, dot), true);
  assert.equal(applyCustomerLocationAvatar(marker, () => { throw new Error('marker setup failed'); }, dot), false);
  assert.deepEqual(icons, [avatar, dot]);
  assert.equal(applyCustomerLocationAvatar({ setIcon: () => { throw new Error('marker unavailable'); } }, () => avatar, dot), false);
});

test('location and rider status labels match the customer app', () => {
  assert.equal(nearbyHomeCountLabel({ status: 'loading' }), 'Checking');
  assert.equal(nearbyHomeCountLabel({ status: 'services-off' }), 'Location is off');
  assert.equal(nearbyHomeCountLabel({ status: 'permission-denied', canAskAgain: false }), 'Location needed');
  assert.equal(nearbyHomeCountLabel({ status: 'position-unavailable' }), 'Location unavailable');
  assert.equal(nearbyHomeCountLabel({ status: 'check-failed', message: 'offline' }), 'Could not check riders.');
  assert.equal(nearbyHomeCountLabel({ status: 'ready', count: 0 }), 'No riders available');
  assert.equal(nearbyHomeCountLabel({ status: 'ready', count: 1 }), '1 rider available');
  assert.equal(nearbyHomeCountLabel({ status: 'ready', count: 2 }), '2 riders available');
  assert.equal(locationFromGeolocationError({ code: 1 }).status, 'permission-denied');
  assert.equal(locationFromGeolocationError({ code: 2, message: 'Location services are disabled' }).status, 'services-off');
  assert.equal(locationFromGeolocationError({ code: 3 }).status, 'position-unavailable');
});

// Independent Web Mercator projection of a coordinate into the map viewport.
function screenPosition(point: { latitude: number; longitude: number }, camera: ReturnType<typeof cameraFor>, size: { width: number; height: number }) {
  const world = 256 * 2 ** camera.zoom;
  const y = (latitude: number) => {
    const sin = Math.sin(latitude * Math.PI / 180);
    return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  };
  return {
    x: size.width / 2 + (point.longitude - camera.center.longitude) / 360 * world,
    y: size.height / 2 + (y(point.latitude) - y(camera.center.latitude)) * world,
  };
}

test('Home frames the customer at 55% of the actual visible canvas, at different latitudes and screen sizes', () => {
  for (const latitude of [-17.8292, 0, 52.38]) {
    for (const size of [{ width: 390, height: 515 }, { width: 360, height: 420 }, { width: 800, height: 600 }]) {
      const customer = { latitude, longitude: 5 };
      const camera = cameraFor({ center: customer, size, span: NEIGHBORHOOD_SPAN, padding: homeMapPadding(size.height), pin: customer });
      const position = screenPosition(customer, camera, size);
      assert.ok(Math.abs(position.y - size.height * 0.55) < 0.001);
      assert.equal(position.x, size.width / 2);
    }
  }
});

test('the Home framing expands to include nearby riders at northern and southern latitudes', () => {
  for (const latitude of [-17.8292, 52.38]) {
    const customer = { latitude, longitude: 5 };
    const riders = [
      { latitude: latitude + 0.03, longitude: 5 },
      { latitude: latitude - 0.03, longitude: 5 },
      { latitude, longitude: 5.03 },
      { latitude, longitude: 4.97 },
    ];
    const size = { width: 390, height: 515 };
    const padding = homeMapPadding(size.height);
    const span = homeSpanForPoints(customer, riders);
    assert.ok(span > NEIGHBORHOOD_SPAN);
    assert.equal(homeSpanForPoints(customer, []), NEIGHBORHOOD_SPAN);
    const camera = cameraFor({ center: customer, size, span, padding, pin: customer });
    for (const rider of riders) {
      const { x, y } = screenPosition(rider, camera, size);
      assert.ok(x >= padding.left && x <= size.width - padding.right);
      assert.ok(y >= padding.top && y <= size.height - padding.bottom);
    }
  }
});

// Moving the focus down must not zoom in or out compared to the prior framing.
test('Home lowers the pin by ten percent of map height at the same zoom', () => {
  const customer = { latitude: 52.38, longitude: 5 };
  for (const size of [{ width: 390, height: 515 }, { width: 360, height: 420 }, { width: 800, height: 600 }]) {
    const padding = homeMapPadding(size.height);
    const previous = cameraFor({ center: customer, size, span: NEIGHBORHOOD_SPAN,
      padding: { ...padding, top: padding.bottom, bottom: padding.top }, pin: customer });
    const next = cameraFor({ center: customer, size, span: NEIGHBORHOOD_SPAN, padding, pin: customer });
    assert.equal(next.zoom, previous.zoom);
    assert.ok(Math.abs(screenPosition(customer, next, size).y - screenPosition(customer, previous, size).y - size.height * 0.10) < 0.001);
  }
});
