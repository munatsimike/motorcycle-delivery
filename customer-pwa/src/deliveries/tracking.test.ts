import assert from 'node:assert/strict';
import test from 'node:test';
import { moneyLabel } from './rules.ts';
import { mercatorNorthing, zoomForSpan } from '../home/camera.ts';
import { DeliveryPoll } from '../api/screenRecovery.ts';
import { offerResponseSeconds } from './offerResponse.ts';
import { interpolateLiveCamera, liveTrackingCamera, liveTrackingViewport } from './liveTrackingCamera.ts';
import {
  customerCanCancelDelivery,
  customerOfferForBooking,
  deliveryActions,
  deliveryScreen,
  detailViewState,
  locationAgeLabel,
  acceptanceKeyFor,
  clearAcceptanceKey,
  createAcceptanceGate,
  duplicateAcceptanceNotice,
  offerPickupEtaSeconds,
  offersFrameHolds,
  offersMapCamera,
  offersMissingSince,
  offerRemovalNotice,
  readBidAcceptance,
  readCustomerBids,
  readCustomerDeliveryDetail,
  recoverBidAcceptance,
  activeCustomerBids,
  activeOfferCountLabel,
  receivedOfferCountLabel,
  readRouteLine,
  activeStopStraightLineMetres,
  advanceMotorcycleHeading,
  dropoffStraightLineMetres,
  pickupDistanceTag,
  pickupStraightLineMetres,
  riderFixIsFresh,
  stopMarkerIconKey,
  roadDistanceLabel,
  smoothHeading,
  straightLineMetres,
  trackingHeadline,
  trackingSubtitle,
  customerListStatusLabel,
  offerRiderName,
  riderPhotoPresentation,
  shouldPollDelivery,
  shouldShowRiderConfirmed,
  showsCompletedRoute,
  showsDeliveredDestination,
  showsRiderOffers,
  sortRiderOffers,
  showsTrackingRoute,
  trackingRouteKey,
  trackingCameraRegion,
  trackingCameraShouldMove,
  trackingFrameHolds,
  trackingRouteCamera,
  ARRIVAL_MAX_ZOOM,
  capTrackingCameraZoom,
  keepArrivalCamera,
  trackingMapCreation,
  TRACKING_SHEET_OVERLAP,
  TRACKING_PIN_CLEARANCE,
  TRACKING_SIDE_PADDING,
  TRACKING_TOP_CHROME,
  trackingMapView,
  unresolvedStopMap,
  mapAreaBounds,
  offerMapMarkers,
  riderMarkerForMap,
  withoutBidMapPoints,
  type CustomerBid,
  type CustomerDeliveryDetail,
} from './tracking.ts';

const NOW = Date.parse('2026-11-13T12:00:00.000Z');

function detail(overrides: Partial<CustomerDeliveryDetail> = {}): CustomerDeliveryDetail {
  return {
    id: 'delivery-1',
    status: 'RIDER_ASSIGNED',
    currency: 'USD',
    offeredPrice: '4.50',
    suggestedPrice: '3.00',
    customerOffer: null,
    serviceClass: 'EXPRESS',
    deliverBy: null,
    distanceMeters: 2400,
    pricingVersion: 1,
    pickupAddress: 'Pickup road',
    senderName: null,
    pickupLatitude: -17.82,
    pickupLongitude: 31.05,
    dropoffAddress: 'Dropoff road',
    recipientName: null,
    dropoffLatitude: -17.83,
    dropoffLongitude: 31.06,
    parcelDescription: 'Parcel',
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
    createdAt: '2026-11-13T11:00:00.000Z',
    completedAt: null,
    riderLocation: { latitude: -17.821, longitude: 31.051, updatedAt: new Date(NOW - 10_000).toISOString() },
    pickupApproach: { metres: 800, seconds: 180, line: [] },
    rider: { name: 'Ada Rider', verified: true, motorcycle: 'Honda', registrationNumber: 'ABC', colour: 'Yellow', phone: '+263771234567', hasProfilePhoto: false },
    rating: { eligible: false, submitted: false, stars: null },
    ...overrides,
  };
}

const liveRider = { latitude: -17.849, longitude: 31.011 };
const liveDestination = { latitude: -17.82, longitude: 31.079 };
const liveRoute = [liveRider, { latitude: -17.876, longitude: 31.044 }, { latitude: -17.841, longitude: 31.069 }, liveDestination];
const liveMarkerBounds = [
  { point: liveRider, padding: { left: 80, right: 80, top: 94, bottom: 33 } },
  { point: liveDestination, padding: { left: 23, right: 23, top: 36, bottom: 10 } },
];

test('live tracking maximizes zoom while fitting the winding route and marker artwork above the sheet', () => {
  for (const [width, height, sheetTop, screenBottom] of [
    [320, 568, 376, 568], [390, 844, 585, 844], [430, 932, 670, 932], [760, 480, 408, 328],
  ]) {
    const viewport = liveTrackingViewport({ width, height, top: 4, bottom: height + 4 }, { top: 0, bottom: screenBottom }, sheetTop);
    assert.equal(viewport.bottom, Math.min(sheetTop, screenBottom) - 4);
    const camera = liveTrackingCamera(liveRoute, liveMarkerBounds, viewport, 56);
    assert.ok(camera);
    const scale = 256 * 2 ** camera.zoom / 360;
    const boxes = [
      ...liveRoute.map((point) => ({ point, padding: { left: 0, right: 0, top: 0, bottom: 0 } })),
      ...liveMarkerBounds,
    ].map(({ point, padding }) => {
      const x = width / 2 + (point.longitude - camera.longitude) * scale;
      const y = height / 2 - (mercatorNorthing(point.latitude) - mercatorNorthing(camera.latitude)) * scale;
      return { x, y, padding };
    });
    assert.ok(Math.min(...boxes.map(({ x, padding }) => x - padding.left)) >= 15.99);
    assert.ok(Math.max(...boxes.map(({ x, padding }) => x + padding.right)) <= width - 15.99);
    assert.ok(Math.min(...boxes.map(({ y, padding }) => y - padding.top)) >= 71.99);
    assert.ok(Math.max(...boxes.map(({ y, padding }) => y + padding.bottom)) <= viewport.bottom - 15.99);

    // At the next larger zoom, the content would exceed at least one dimension regardless of center.
    const factor = 2 ** 0.01;
    const largerWidth = Math.max(...boxes.map(({ x, padding }) => x * factor + padding.right))
      - Math.min(...boxes.map(({ x, padding }) => x * factor - padding.left));
    const largerHeight = Math.max(...boxes.map(({ y, padding }) => y * factor + padding.bottom))
      - Math.min(...boxes.map(({ y, padding }) => y * factor - padding.top));
    assert.ok(largerWidth > width - 32 || largerHeight > viewport.bottom - 56 - 32);
  }
});

test('live tracking lifts the camera above a taller sheet and zooms in as the remaining route shortens', () => {
  const viewport = { width: 390, height: 844, top: 0, bottom: 595 };
  const initial = liveTrackingCamera(liveRoute, liveMarkerBounds, viewport, 56);
  assert.ok(initial);
  const tallerSheet = liveTrackingCamera(liveRoute, liveMarkerBounds, { ...viewport, bottom: 405 }, 56);
  assert.ok(tallerSheet);
  assert.ok(tallerSheet.latitude < initial.latitude, 'move the map center south to lift the route on screen');

  const jitter = { ...liveRider, longitude: liveRider.longitude - 0.000002 };
  assert.equal(liveTrackingCamera([jitter, ...liveRoute.slice(1)], [
    { ...liveMarkerBounds[0], point: jitter }, liveMarkerBounds[1],
  ], viewport, 56, initial), initial);

  const nearerRider = liveRoute[2];
  const shorter = liveTrackingCamera(liveRoute.slice(2), [
    { ...liveMarkerBounds[0], point: nearerRider }, liveMarkerBounds[1],
  ], viewport, 56, initial);
  assert.ok(shorter);
  assert.ok(shorter.zoom > initial.zoom + 1);
  const intermediate = interpolateLiveCamera(initial, shorter, 0.5);
  assert.ok(intermediate.zoom > initial.zoom && intermediate.zoom < shorter.zoom);
  assert.ok(intermediate.longitude > initial.longitude && intermediate.longitude < shorter.longitude);
});

test('confirmed suburbs supply map pins during search, active delivery and completed delivery', () => {
  const availableUntil = new Date(NOW + 1000).toISOString();
  const pickup = { latitude: -17.82, longitude: 31.05, label: 'Pickup suburb', availableUntil };
  const dropoff = { latitude: -17.83, longitude: 31.06, label: 'Drop-off suburb', availableUntil };

  for (const status of ['CREATED', 'SEARCHING', 'RIDER_ASSIGNED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
    const delivery = readCustomerDeliveryDetail({
      id: 'delivery-1', status, currency: 'USD', serviceClass: 'EXPRESS',
      pickup: { address: 'Original pickup', approximateArea: pickup },
      dropoff: { address: 'Original drop-off', approximateArea: dropoff },
      parcel: { description: 'Food' },
      riderLocation: { ...pickup, updatedAt: new Date(NOW).toISOString() },
    });
    assert.equal(delivery.pickupAddress, 'Original pickup');
    assert.equal(delivery.pickupLatitude, null);
    assert.equal(delivery.dropoffLongitude, null);
    assert.equal(activeStopStraightLineMetres(delivery, NOW), null);
    const map = unresolvedStopMap(delivery, NOW);
    assert.deepEqual(map?.pickup, pickup);
    assert.deepEqual(map?.dropoff, dropoff);
    assert.equal(map?.pickupAreaLabel, pickup.label);
    assert.equal(map?.dropoffAreaLabel, dropoff.label);
    assert.ok(map?.routeKey);
    assert.notEqual(map.routeKey, unresolvedStopMap({ ...delivery, id: 'another-delivery' }, NOW)?.routeKey);
    assert.equal(unresolvedStopMap(delivery, NOW + 1000), null);
  }
});

test('a delivered outcome shows the destination when it has exact drop-off coordinates', () => {
  const delivery = detail({ status: 'DELIVERED' });
  assert.equal(deliveryScreen(delivery), 'outcome');
  assert.equal(showsDeliveredDestination(delivery), true);
  assert.equal(showsDeliveredDestination({ ...delivery, dropoffLatitude: null }), false);
  assert.equal(showsDeliveredDestination({ ...delivery, dropoffLongitude: null }), false);
  assert.equal(showsCompletedRoute(delivery), false);
  assert.equal(trackingMapView(delivery, NOW).kind, 'hidden');
});

test('unsuccessful outcomes have no map or route even when both stops are available', () => {
  const availableUntil = new Date(NOW + 1000).toISOString();
  const pickupArea = { latitude: -17.82, longitude: 31.05, label: 'Pickup suburb', availableUntil };
  const dropoffArea = { latitude: -17.83, longitude: 31.06, label: 'Drop-off suburb', availableUntil };

  for (const status of ['CANCELLED', 'NO_RIDER_FOUND', 'FAILED'] as const) {
    const exact = detail({ status });
    const unresolved = detail({
      status, hasUnresolvedStops: true, pickupArea, dropoffArea,
      pickupLatitude: null, pickupLongitude: null, dropoffLatitude: null, dropoffLongitude: null,
    });
    for (const delivery of [exact, unresolved]) {
      assert.equal(deliveryScreen(delivery), 'outcome');
      assert.equal(showsRiderOffers(delivery), false);
      assert.equal(showsCompletedRoute(delivery), false);
      assert.equal(showsDeliveredDestination(delivery), false);
      assert.equal(trackingMapView(delivery, NOW).kind, 'hidden');
      assert.equal(unresolvedStopMap(delivery, NOW), null);
    }
    if (status === 'NO_RIDER_FOUND') {
      const restarted = { ...unresolved, status: 'CREATED' as const };
      assert.ok(unresolvedStopMap(restarted, NOW)?.routeKey);
    }
  }
});

test('mixed maps prefer exact points and retain available pins when a route cannot be drawn', () => {
  assert.equal(unresolvedStopMap(detail(), NOW), null);
  const area = { latitude: -17.8, longitude: 31, label: 'Suburb', availableUntil: new Date(NOW + 1000).toISOString() };
  const mixed = detail({ hasUnresolvedStops: true, pickupArea: area, dropoffArea: area, dropoffLatitude: null, dropoffLongitude: null });
  const map = unresolvedStopMap(mixed, NOW);
  assert.deepEqual(map?.pickup, { latitude: -17.82, longitude: 31.05 });
  assert.equal(map?.pickupAreaLabel, null);
  assert.deepEqual(map?.dropoff, area);
  assert.ok(map?.routeKey);
  const expired = unresolvedStopMap(mixed, NOW + 1000);
  assert.deepEqual(expired?.pickup, map?.pickup);
  assert.equal(expired?.dropoff, null);
  assert.equal(expired?.routeKey, null);
  const sameArea = unresolvedStopMap({ ...mixed, pickupLatitude: null, pickupLongitude: null }, NOW);
  assert.deepEqual(sameArea?.pickup, area);
  assert.deepEqual(sameArea?.dropoff, area);
  assert.equal(sameArea?.routeKey, null);

  const bounds = mapAreaBounds(area);
  const frame = trackingRouteCamera(bounds, 360, 480, 72);
  assert.equal(trackingFrameHolds(bounds, frame, 360, 480, 72), true);
});

test('delivery details reject an incomplete payload', () => {
  const parsed = readCustomerDeliveryDetail({
    id: 'delivery-1',
    status: 'COLLECTED',
    currency: 'USD',
    offeredPrice: '4.50',
    suggestedPrice: '3.00',
    serviceClass: 'FLEXIBLE',
    deliverBy: null,
    distanceMeters: 10,
    pickup: { address: 'Pickup', latitude: -17.8, longitude: 31 },
    dropoff: { address: 'Dropoff', latitude: -17.9, longitude: 31.1 },
    parcel: { description: 'Food' },
    riderLocation: { latitude: -17.81, longitude: 31.01, updatedAt: new Date(NOW).toISOString() },
    pickupApproach: { metres: 20, seconds: 40, line: [{ latitude: -17.8, longitude: 31 }] },
    rider: { name: 'Ada Rider', verified: true, hasProfilePhoto: false },
    rating: { eligible: false, submitted: false },
  });
  assert.equal(parsed.status, 'COLLECTED');
  assert.equal(parsed.pickupApproach?.metres, 20);
  assert.equal(parsed.pickupApproach?.seconds, 40);
  assert.deepEqual(parsed.pickupApproach?.line, [{ latitude: -17.8, longitude: 31 }]);
  assert.equal('path' in (parsed.pickupApproach ?? {}), false);
  assert.equal('steps' in (parsed.pickupApproach ?? {}), false);
  const withUnusedGeometry = readCustomerDeliveryDetail({
    id: 'delivery-1',
    status: 'COLLECTED',
    currency: 'USD',
    offeredPrice: '4.50',
    suggestedPrice: '3.00',
    serviceClass: 'FLEXIBLE',
    deliverBy: null,
    distanceMeters: 10,
    pickup: { address: 'Pickup', latitude: -17.8, longitude: 31 },
    dropoff: { address: 'Dropoff', latitude: -17.9, longitude: 31.1 },
    parcel: { description: 'Food' },
    riderLocation: { latitude: -17.81, longitude: 31.01, updatedAt: new Date(NOW).toISOString() },
    pickupApproach: {
      metres: 20,
      seconds: 40,
      line: [{ latitude: -17.8, longitude: 31 }],
      path: [{ latitude: -17.81, longitude: 31.02 }, { latitude: -17.8, longitude: 31 }],
      steps: [{ text: 'Continue' }],
    },
    rider: { name: 'Ada Rider', verified: true, hasProfilePhoto: false },
    rating: { eligible: false, submitted: false },
  });
  assert.deepEqual(withUnusedGeometry.pickupApproach, { metres: 20, seconds: 40, line: [{ latitude: -17.8, longitude: 31 }] });
  const withoutEta = readCustomerDeliveryDetail({
    id: 'delivery-1',
    status: 'COLLECTED',
    currency: 'USD',
    offeredPrice: '4.50',
    suggestedPrice: '3.00',
    serviceClass: 'FLEXIBLE',
    deliverBy: null,
    distanceMeters: 10,
    pickup: { address: 'Pickup', latitude: -17.8, longitude: 31 },
    dropoff: { address: 'Dropoff', latitude: -17.9, longitude: 31.1 },
    parcel: { description: 'Food' },
    riderLocation: { latitude: -17.81, longitude: 31.01, updatedAt: new Date(NOW).toISOString() },
    pickupApproach: {
      metres: 640,
      seconds: null,
      line: [{ latitude: -17.81, longitude: 31.01 }, { latitude: -17.8, longitude: 31 }],
      routeFetchedAt: '2026-12-01T12:00:00.000Z',
    },
    rider: { name: 'Ada Rider', verified: true, hasProfilePhoto: false },
    rating: { eligible: false, submitted: false },
  });
  assert.equal(withoutEta.pickupApproach?.seconds, null);
  assert.equal(withoutEta.pickupApproach?.routeFetchedAt, '2026-12-01T12:00:00.000Z');
  assert.equal(withoutEta.pickupApproach?.line.length, 2);
  assert.equal(pickupDistanceTag(100, withoutEta.pickupApproach?.metres, withoutEta.pickupApproach?.seconds), '640 m');
  assert.deepEqual(readRouteLine({
    line: [{ latitude: -17.8, longitude: 31 }, { latitude: -17.79, longitude: 31.01 }],
    metres: 400,
    seconds: 80,
    path: [{ latitude: -17.8, longitude: 31 }],
    steps: [{ text: 'Turn left' }],
  }), [{ latitude: -17.8, longitude: 31 }, { latitude: -17.79, longitude: 31.01 }]);
  assert.throws(() => readCustomerDeliveryDetail({ id: 'x' }), /unavailable/);
});

test('status chooses offers, live tracking, or the outcome screen', () => {
  assert.equal(deliveryScreen(detail({ status: 'CREATED', riderLocation: null, pickupApproach: null })), 'offers');
  assert.equal(deliveryScreen(detail()), 'tracking');
  assert.equal(deliveryScreen(detail({ status: 'COLLECTED' })), 'tracking');
  assert.equal(deliveryScreen(detail({ status: 'DELIVERED', serviceClass: null, riderLocation: null, pickupApproach: null })), 'outcome');
  assert.equal(deliveryScreen(detail({ status: 'SEARCHING', riderLocation: null, pickupApproach: null })), 'status');
  assert.equal(deliveryScreen(detail({ status: 'ASSIGNED', riderLocation: null, pickupApproach: null })), 'status');
  assert.equal(deliveryScreen(detail({ status: 'ARRIVED_AT_PICKUP', riderLocation: null, pickupApproach: null })), 'status');
  assert.equal(deliveryScreen(detail({ status: 'CREATED', serviceClass: null, riderLocation: null, pickupApproach: null })), 'status');
  assert.equal(detailViewState({ isLoading: true, error: null, hasDelivery: false }), 'loading');
  assert.equal(detailViewState({ isLoading: false, error: 'Delivery details are unavailable.', hasDelivery: false }), 'error');
  assert.equal(detailViewState({ isLoading: false, error: 'Saved', hasDelivery: true }), 'ready');
});

test('tracking stays hidden when the rider GPS is stale and follows the destination after collection', () => {
  const fresh = trackingMapView(detail(), NOW);
  assert.equal(fresh.kind, 'live');
  if (fresh.kind === 'live') assert.equal(fresh.headingToDropoff, false);
  assert.equal(fresh.kind === 'live' ? fresh.stop?.latitude : null, -17.82);
  const collected = trackingMapView(detail({ status: 'COLLECTED' }), NOW);
  assert.equal(collected.kind, 'live');
  if (collected.kind === 'live') {
    assert.equal(collected.headingToDropoff, true);
    assert.equal(collected.stop?.latitude, -17.83);
  }
  const stale = trackingMapView(detail({
    riderLocation: { latitude: -17.821, longitude: 31.051, updatedAt: new Date(NOW - 61_000).toISOString() },
  }), NOW);
  assert.equal(stale.kind, 'awaiting');
  assert.equal(riderMarkerForMap(stale), null);
  assert.deepEqual(riderMarkerForMap(fresh), { latitude: -17.821, longitude: 31.051 });
  const offlineAssigned = trackingMapView(detail(), NOW);
  assert.equal(offlineAssigned.kind, 'live');
  assert.deepEqual(riderMarkerForMap(offlineAssigned), { latitude: -17.821, longitude: 31.051 });
  assert.equal(riderFixIsFresh(new Date(NOW - 10_000).toISOString(), NOW), true);
  assert.equal(riderFixIsFresh(null, NOW), false);
  assert.equal(locationAgeLabel(new Date(NOW - 5_000).toISOString(), NOW), 'Updated 5 seconds ago');
  assert.equal(shouldPollDelivery(detail()), true);
  assert.equal(shouldPollDelivery(detail({ status: 'DELIVERED', serviceClass: null })), false);
});

test('actions and camera follow the native tracking rules', () => {
  assert.equal(customerCanCancelDelivery('RIDER_ASSIGNED'), true);
  assert.equal(customerCanCancelDelivery('COLLECTED'), false);
  assert.equal(deliveryActions(detail()).cancel, true);
  assert.equal(deliveryActions(detail()).contact, true);
  assert.equal(deliveryActions(detail({ status: 'NO_RIDER_FOUND', serviceClass: 'EXPRESS', rider: null, riderLocation: null, pickupApproach: null })).searchAgain, true);
  assert.equal(deliveryActions(detail({ status: 'NO_RIDER_FOUND', serviceClass: 'EXPRESS', rider: null, riderLocation: null, pickupApproach: null })).deleteRequest, true);
  const camera = trackingCameraRegion({ latitude: -17.82, longitude: 31.05 }, { latitude: -17.821, longitude: 31.051 });
  assert.ok(camera.latitudeDelta > 0.01);
  assert.equal(camera.longitudeDelta, 0.01);
  const route = [
    { latitude: -17.82, longitude: 31.04 },
    { latitude: -17.78, longitude: 31.02 },
    { latitude: -17.76, longitude: 31.09 },
  ];
  const width = 390;
  const height = 640;
  const framed = trackingRouteCamera(route, width, height, TRACKING_SHEET_OVERLAP);
  const withRider = trackingRouteCamera(route, width, height, TRACKING_SHEET_OVERLAP, { includeRider: true, includeTag: true });
  const zoom = Math.min(zoomForSpan(framed.latitudeDelta, height), zoomForSpan(framed.longitudeDelta, width));
  const riderZoom = Math.min(zoomForSpan(withRider.latitudeDelta, height), zoomForSpan(withRider.longitudeDelta, width));
  const tight = Math.min(zoomForSpan(0.06, height), zoomForSpan(0.07, width));
  assert.ok(zoom > tight - 0.35);
  assert.ok(riderZoom > tight - 0.55);
  const degrees = 360 / (256 * 2 ** zoom);
  for (const point of route) {
    const x = width / 2 + (point.longitude - framed.longitude) / degrees;
    const y = height / 2 - (point.latitude - framed.latitude) / degrees;
    assert.ok(x >= TRACKING_SIDE_PADDING - 2 && x <= width - TRACKING_SIDE_PADDING + 2);
    assert.ok(y >= TRACKING_TOP_CHROME + 24 - 2 && y <= height - TRACKING_SHEET_OVERLAP - TRACKING_PIN_CLEARANCE + 2);
  }
  assert.equal(trackingFrameHolds(route, framed, width, height, TRACKING_SHEET_OVERLAP), true);
  assert.equal(trackingFrameHolds(route, withRider, width, height, TRACKING_SHEET_OVERLAP, { includeRider: true, includeTag: true }), true);
  const short = trackingRouteCamera(
    [{ latitude: -17.82, longitude: 31.05 }, { latitude: -17.8204, longitude: 31.0504 }],
    width,
    height,
    TRACKING_SHEET_OVERLAP,
  );
  assert.ok(short.latitudeDelta < 0.002);
  const arrived = trackingRouteCamera(
    [{ latitude: -17.82, longitude: 31.05 }, { latitude: -17.82015, longitude: 31.05015 }],
    width,
    height,
    TRACKING_SHEET_OVERLAP,
    { includeRider: true, includeTag: true },
  );
  const arrivedZoom = Math.min(zoomForSpan(arrived.latitudeDelta, height), zoomForSpan(arrived.longitudeDelta, width));
  assert.ok(arrivedZoom > ARRIVAL_MAX_ZOOM);
  const capped = capTrackingCameraZoom(arrived, width, height, ARRIVAL_MAX_ZOOM);
  const cappedZoom = Math.min(zoomForSpan(capped.latitudeDelta, height), zoomForSpan(capped.longitudeDelta, width));
  assert.ok(Math.abs(cappedZoom - ARRIVAL_MAX_ZOOM) < 0.01);
  assert.equal(capped.latitude, arrived.latitude);
  assert.equal(capped.longitude, arrived.longitude);
  assert.equal(capTrackingCameraZoom(framed, width, height, ARRIVAL_MAX_ZOOM), framed);
  assert.equal(keepArrivalCamera(true), true);
  assert.equal(keepArrivalCamera(false), false);
  assert.equal(trackingMapCreation(false, false), 'create');
  assert.equal(trackingMapCreation(true, false), 'keep');
  assert.equal(trackingMapCreation(false, true), 'skip');
  assert.equal(trackingMapCreation(true, true), 'skip');
  const drifted = route.map((point) => ({ latitude: point.latitude + 0.0002, longitude: point.longitude }));
  assert.equal(trackingFrameHolds(drifted, framed, width, height, TRACKING_SHEET_OVERLAP), true);
  assert.equal(trackingFrameHolds([{ latitude: -17.7, longitude: 31.2 }], framed, width, height, TRACKING_SHEET_OVERLAP), false);
  assert.deepEqual(trackingCameraShouldMove(false, true), { move: true, gestured: false });
  assert.deepEqual(trackingCameraShouldMove(true, true), { move: false, gestured: true });
  assert.equal(showsTrackingRoute(1), false);
  assert.equal(showsTrackingRoute(2), true);
  const collecting = trackingMapView(detail({ status: 'COLLECTING' }), NOW);
  assert.equal(collecting.kind, 'live');
  if (collecting.kind === 'live') assert.equal(collecting.headingToDropoff, false);
  const delivering = trackingMapView(detail({ status: 'OUT_FOR_DELIVERY' }), NOW);
  assert.equal(delivering.kind, 'live');
  if (delivering.kind === 'live') assert.equal(delivering.stop?.latitude, -17.83);
  assert.equal(trackingMapView(detail({ status: 'DELIVERED', riderLocation: null, pickupApproach: null }), NOW).kind, 'hidden');
  assert.equal(trackingMapView(detail({ status: 'CANCELLED', riderLocation: null, pickupApproach: null }), NOW).kind, 'hidden');
  assert.equal(deliveryScreen(detail({ status: 'CANCELLED', riderLocation: null, pickupApproach: null })), 'outcome');
  assert.equal(deliveryActions(detail({ status: 'CANCELLED', riderLocation: null, pickupApproach: null })).offers, false);
  assert.equal(deliveryActions(detail({ status: 'CANCELLED', riderLocation: null, pickupApproach: null })).cancel, false);
  assert.equal(shouldPollDelivery(detail({ status: 'COLLECTED' })), true);
  assert.equal(shouldPollDelivery(detail({ status: 'CANCELLED' })), false);
});

function bid(id: string, amount: string, rides: number): CustomerBid {
  return {
    id,
    deliveryId: 'delivery-1',
    amount,
    currency: 'USD',
    status: 'OPEN',
    riderName: id,
    completedDeliveries: rides,
    averageRating: null,
    ratingCount: 0,
    riderClass: 'SILVER',
    pickupEtaSeconds: null,
    motorcycle: null,
    registrationNumber: null,
    hasProfilePhoto: false,
    mapPoint: null,
  };
}

test('offer markers follow the latest bid point and drop when it is gone', () => {
  const placed = { ...bid('ada', '4.00', 1), riderName: 'Ada', mapPoint: { latitude: -17.82, longitude: 31.05 } };
  const hidden = bid('busi', '5.00', 2);
  assert.deepEqual(offerMapMarkers([placed, hidden]), [{ latitude: -17.82, longitude: 31.05, title: 'Ada' }]);
  const cleared = withoutBidMapPoints([placed, hidden]);
  assert.equal(cleared[0]?.mapPoint, null);
  assert.equal(cleared[0]?.amount, '4.00');
  assert.equal(cleared[0]?.status, 'OPEN');
  assert.deepEqual(offerMapMarkers(cleared), []);
});

test('the bids heading counts only active offers', () => {
  const dismissed = new Set(['gone']);
  const bids = [
    bid('open', '4.00', 1),
    { ...bid('gone', '5.00', 2) },
    { ...bid('withdrawn', '6.00', 3), status: 'WITHDRAWN' as const },
    { ...bid('expired', '7.00', 4), status: 'EXPIRED' as const },
    { ...bid('accepted', '8.00', 5), status: 'ACCEPTED' as const },
    { ...bid('replaced', '9.00', 6), status: 'SUPERSEDED' as const },
    bid('fresh', '3.00', 7),
  ];
  const active = activeCustomerBids(bids, dismissed);
  assert.deepEqual(active.map((item) => item.id), ['open', 'fresh']);
  assert.equal(activeOfferCountLabel(active.length), '2 offers received');
  assert.equal(activeOfferCountLabel(1), '1 offer received');
  assert.equal(activeOfferCountLabel(0), '0 offers received');
  assert.deepEqual(activeCustomerBids([bid('fresh', '3.00', 7)], dismissed).map((item) => item.id), ['fresh']);
});

test('offers sort by price or rides, and price entry stays within the native limits', () => {
  const sorted = sortRiderOffers([bid('b', '8.00', 1), bid('a', '4.00', 9)], 'price');
  assert.deepEqual(sorted.map((item) => item.id), ['a', 'b']);
  assert.deepEqual(sortRiderOffers([bid('b', '8.00', 1), bid('a', '4.00', 9)], 'rides-low').map((item) => item.id), ['b', 'a']);
  assert.ok('error' in customerOfferForBooking('12.345'));
  assert.deepEqual(customerOfferForBooking('4.5'), { offeredPrice: '4.50' });
  assert.equal('error' in customerOfferForBooking('0'), true);
  assert.equal(deliveryActions(detail({ status: 'NO_RIDER_FOUND', rider: null, riderLocation: null, pickupApproach: null })).adjustPrice, true);
  assert.equal(deliveryActions(detail()).adjustPrice, false);
});

test('rider confirmation, completed route, and photo fallback follow the native rules', () => {
  assert.equal(shouldShowRiderConfirmed('delivery-1', 'delivery-1', false), true);
  assert.equal(shouldShowRiderConfirmed('delivery-1', 'delivery-1', true), false);
  assert.equal(shouldShowRiderConfirmed(null, 'delivery-1', false), false);
  assert.equal(receivedOfferCountLabel(1), '1 offer');
  assert.equal(receivedOfferCountLabel(2), '2 offers');
  assert.equal(offersMissingSince(['a'], ['a', 'b']), false);
  assert.equal(offersMissingSince(['a', 'b'], ['b']), true);
  const gate = createAcceptanceGate();
  assert.equal(duplicateAcceptanceNotice(gate.begin()), null);
  assert.equal(duplicateAcceptanceNotice(gate.begin()), 'Rider selection is already in progress.');
  gate.end();
  const store = memoryStore();
  assert.equal(acceptanceKeyFor(store, 'delivery-1', 'bid-1', () => 'key-1'), 'key-1');
  assert.equal(acceptanceKeyFor(store, 'delivery-1', 'bid-1', () => 'key-2'), 'key-1');
  clearAcceptanceKey(store, 'delivery-1', 'bid-1');
  assert.equal(acceptanceKeyFor(store, 'delivery-1', 'bid-1', () => 'key-3'), 'key-3');
  assert.equal(readBidAcceptance({
    deliveryId: 'delivery-1',
    bidId: 'bid-1',
    status: 'RIDER_ASSIGNED',
    acceptedBidAmount: '4.50',
    replayed: false,
  }).status, 'RIDER_ASSIGNED');
  assert.throws(() => readBidAcceptance({ status: 'OPEN' }), /could not be accepted/);
  assert.equal(showsCompletedRoute(detail({ status: 'PICKED_UP', riderLocation: null, pickupApproach: null })), true);
  assert.equal(showsCompletedRoute(detail({ status: 'IN_TRANSIT', riderLocation: null, pickupApproach: null })), true);
  assert.equal(showsCompletedRoute(detail({ status: 'DELIVERED', riderLocation: null, pickupApproach: null })), false);
  assert.equal(readRouteLine({ line: [{ latitude: -17.8, longitude: 31 }, { latitude: 99, longitude: 0 }] }).length, 1);
  assert.equal(riderPhotoPresentation({ hasProfilePhoto: true, photoUrl: null, failed: false }), 'initials');
  assert.equal(riderPhotoPresentation({ hasProfilePhoto: true, photoUrl: 'blob:photo', failed: false }), 'photo');
  assert.equal(riderPhotoPresentation({ hasProfilePhoto: true, photoUrl: 'blob:photo', failed: true }), 'initials');
  assert.equal(offerRiderName('Michael Banda'), 'Michael B.');
  assert.equal(offerRiderName('Michael'), 'Michael');
  assert.equal(offerRiderName('  Michael   John   Banda  '), 'Michael B.');
  assert.equal(offerRiderName(''), 'Rider');
  assert.equal(offerRiderName('   '), 'Rider');
});

test('recovers a lost response after expiry using the exact bid accepted before the cutoff', async () => {
  const search = detail({ status: 'CREATED', offerResponseExpiresAt: new Date(NOW).toISOString(), rider: null });
  assert.equal(offerResponseSeconds(search, NOW - 1), 1);
  assert.equal(offerResponseSeconds(search, NOW), 0);
  const assigned = detail({ rider: { ...detail().rider!, acceptedBidId: 'bid-1' } });
  assert.deepEqual(await recoverBidAcceptance(search.id, 'bid-1', async () => assigned), {
    delivery: assigned, confirmed: true,
  });
});

test('competing tabs get the same authoritative assignment and only the winning bid confirms', async () => {
  const assigned = detail({ rider: { ...detail().rider!, acceptedBidId: 'winning-bid' } });
  const [winner, other] = await Promise.all([
    recoverBidAcceptance(assigned.id, 'winning-bid', async () => assigned),
    recoverBidAcceptance(assigned.id, 'other-bid', async () => assigned),
  ]);
  assert.deepEqual(winner, { delivery: assigned, confirmed: true });
  assert.deepEqual(other, { delivery: assigned, confirmed: false });
  assert.equal(await recoverBidAcceptance('different-delivery', 'winning-bid', async () => assigned), null);
});

test('assignment status alone cannot recover acceptance', async () => {
  const assigned = detail();
  assert.deepEqual(await recoverBidAcceptance(assigned.id, 'bid-1', async () => assigned), {
    delivery: assigned, confirmed: false,
  });
  assert.equal(await recoverBidAcceptance(assigned.id, 'bid-1', async () => ({ ...assigned, rider: null })), null);
  assert.equal(await recoverBidAcceptance(assigned.id, 'bid-1', async () => { throw new Error('offline'); }), null);
});

test('an in-flight search poll cannot overwrite the recovered assignment', async () => {
  const assigned = detail({ rider: { ...detail().rider!, acceptedBidId: 'bid-1' } });
  const poll = new DeliveryPoll();
  const stale = poll.start(false);
  assert.ok(stale);
  const recovered = await recoverBidAcceptance(assigned.id, 'bid-1', async () => assigned);
  assert.ok(recovered?.confirmed);
  poll.stop();
  assert.equal(stale.signal.aborted, true);
  assert.equal(poll.applies(stale.generation), false);
  assert.equal(poll.start(false)?.signal.aborted, false);
});

test('offers camera keeps pickup and riders above a short sheet', () => {
  const pickup = { latitude: -17.82, longitude: 31.05 };
  const riders = [
    { latitude: -17.828, longitude: 31.046 },
    { latitude: -17.814, longitude: 31.056 },
  ];
  const points = [pickup, ...riders];
  const frame = offersMapCamera(points, 360, 280);
  assert.equal(offersFrameHolds(points, frame, 360, 280), true);
  const zoom = Math.min(zoomForSpan(frame.latitudeDelta, 280), zoomForSpan(frame.longitudeDelta, 360));
  const degreesPerPixel = 360 / (256 * 2 ** zoom);
  for (const point of points) {
    const y = 280 / 2 - (point.latitude - frame.latitude) / degreesPerPixel;
    assert.ok(y <= 280 - 72, `marker at ${y} sits behind the sheet`);
    assert.ok(y >= 8, `marker at ${y} is clipped by the top`);
  }
  const nudged = points.map((point) => ({ latitude: point.latitude + 0.00005, longitude: point.longitude }));
  assert.equal(offersFrameHolds(nudged, frame, 360, 280), true);
  assert.equal(offersFrameHolds([{ latitude: -17.9, longitude: 31.05 }], frame, 360, 280), false);
});

test('a cancelled delivery keeps the actor and omits the rider note', () => {
  const parsed = readCustomerDeliveryDetail({
    id: 'delivery-9',
    status: 'CANCELLED',
    currency: 'USD',
    offeredPrice: null,
    suggestedPrice: '3.00',
    serviceClass: 'FLEXIBLE',
    deliverBy: null,
    distanceMeters: 10,
    paymentMethod: 'CASH',
    pickup: { address: 'Pickup road', contactName: 'Sender', contactPhone: '+263771111111', latitude: '-17.8200000', longitude: '31.0500000' },
    dropoff: { address: 'Dropoff road', contactName: 'Recipient', contactPhone: '+263772222222', latitude: '-17.8300000', longitude: '31.0600000' },
    parcel: { description: 'Documents', size: 'MEDIUM', instructions: 'Handle gently' },
    cancellation: { actor: 'RIDER', reason: 'BREAKDOWN', afterPickup: false, note: 'private gate note' },
  });
  assert.deepEqual(parsed.cancellation, { actor: 'RIDER', reason: 'BREAKDOWN', afterPickup: false });
  assert.equal(JSON.stringify(parsed).includes('private gate note'), false);
  assert.equal(parsed.senderName, 'Sender');
  assert.equal(parsed.recipientPhone, '+263772222222');
  assert.equal(parsed.parcelSize, 'MEDIUM');
  assert.equal(deliveryActions(parsed).offers, false);
  assert.equal(deliveryScreen(parsed), 'outcome');
  const zig = readCustomerDeliveryDetail({
    id: 'delivery-zig',
    status: 'CREATED',
    currency: 'ZWG',
    offeredPrice: '99.00',
    suggestedPrice: '99.00',
    serviceClass: 'FLEXIBLE',
    deliverBy: null,
    distanceMeters: 10,
    paymentMethod: 'CASH',
    pickup: { address: 'Pickup road', contactName: 'Sender', contactPhone: '+263771111111', latitude: '-17.8200000', longitude: '31.0500000' },
    dropoff: { address: 'Dropoff road', contactName: 'Recipient', contactPhone: '+263772222222', latitude: '-17.8300000', longitude: '31.0600000' },
    parcel: { description: 'Parcel', size: 'SMALL', instructions: null },
  });
  assert.equal(zig.currency, 'ZWG');
  assert.equal(moneyLabel(zig.currency, zig.offeredPrice ?? ''), 'ZiG99');
  const offers = readCustomerBids([{
    id: 'bid-zig',
    deliveryId: 'delivery-zig',
    amount: '99.00',
    currency: 'ZWG',
    status: 'OPEN',
    rider: { name: 'Tendai Moyo', completedDeliveries: 2, riderClass: 'SILVER' },
  }]);
  assert.equal(offers[0]?.currency, 'ZWG');
  assert.equal(moneyLabel(offers[0]?.currency, offers[0]?.amount ?? ''), 'ZiG99');
});

const EARTH_RADIUS_METRES = 6_371_000;

function riderNorthOf(metres: number, updatedAt: string) {
  return {
    latitude: -17.82 + (metres / EARTH_RADIUS_METRES) * (180 / Math.PI),
    longitude: 31.05,
    updatedAt,
  };
}

test('arrival uses straight-line distance and ignores the road route', () => {
  const fresh = new Date(NOW - 10_000).toISOString();
  const at = (metres: number, status: CustomerDeliveryDetail['status'] = 'COLLECTING') => detail({
    status,
    riderLocation: riderNorthOf(metres, fresh),
    pickupApproach: { metres: 484, seconds: 90, line: [] },
  });

  assert.equal(pickupStraightLineMetres(at(49), NOW), 49);
  assert.equal(trackingHeadline('COLLECTING', pickupStraightLineMetres(at(49), NOW)), 'Rider arrived');
  assert.equal(pickupStraightLineMetres(at(50), NOW), 50);
  assert.equal(trackingHeadline('RIDER_ASSIGNED', pickupStraightLineMetres(at(50, 'RIDER_ASSIGNED'), NOW)), 'Rider arrived');
  assert.equal(pickupStraightLineMetres(at(51), NOW), 51);
  assert.equal(trackingHeadline('COLLECTING', pickupStraightLineMetres(at(51), NOW)), 'Rider coming');

  const nearDoor = at(40);
  assert.equal(nearDoor.pickupApproach?.metres, 484);
  assert.equal(roadDistanceLabel(nearDoor.pickupApproach?.metres ?? 0), '484 m');
  assert.equal(pickupStraightLineMetres(nearDoor, NOW), 40);
  assert.equal(trackingHeadline(nearDoor.status, pickupStraightLineMetres(nearDoor, NOW)), 'Rider arrived');
  assert.equal(straightLineMetres(nearDoor.riderLocation!.latitude, nearDoor.riderLocation!.longitude, nearDoor.pickupLatitude!, nearDoor.pickupLongitude!), 40);
});

test('missing or stale GPS does not claim the rider has arrived', () => {
  const close = riderNorthOf(10, new Date(NOW - 61_000).toISOString());
  const stale = detail({ status: 'COLLECTING', riderLocation: close, pickupApproach: { metres: 20, seconds: 30, line: [] } });
  assert.equal(pickupStraightLineMetres(stale, NOW), null);
  assert.equal(trackingHeadline(stale.status, pickupStraightLineMetres(stale, NOW)), 'Rider coming');

  const missing = detail({ status: 'RIDER_ASSIGNED', riderLocation: null, pickupApproach: { metres: 10, seconds: 20, line: [] } });
  assert.equal(pickupStraightLineMetres(missing, NOW), null);
  assert.equal(trackingHeadline(missing.status, pickupStraightLineMetres(missing, NOW)), 'Rider coming');

  const unpinned = detail({ status: 'COLLECTING', pickupLatitude: null, pickupLongitude: null });
  assert.equal(pickupStraightLineMetres(unpinned, NOW), null);
  assert.equal(trackingHeadline(unpinned.status, pickupStraightLineMetres(unpinned, NOW)), 'Rider coming');
});

test('the stop pin keeps its icon until pickup and drop-off switch', () => {
  assert.equal(stopMarkerIconKey(false), 'pickup');
  assert.equal(stopMarkerIconKey(true), 'dropoff');
  assert.equal(stopMarkerIconKey(false), stopMarkerIconKey(false));
  assert.notEqual(stopMarkerIconKey(false), stopMarkerIconKey(true));
});

test('a fresh fix stays usable until the staleness boundary', () => {
  const updated = new Date(NOW).toISOString();
  assert.equal(riderFixIsFresh(updated, NOW), true);
  assert.equal(riderFixIsFresh(updated, NOW + 60_000), true);
  assert.equal(riderFixIsFresh(updated, NOW + 60_001), false);
  assert.equal(riderFixIsFresh(updated, NOW - 5_000), true);
  assert.equal(riderFixIsFresh(updated, NOW - 5_001), false);
});

test('the distance tag says Arrived only inside 50 metres', () => {
  const fresh = new Date(NOW - 10_000).toISOString();
  const at = (metres: number, status: CustomerDeliveryDetail['status'] = 'COLLECTING') => detail({
    status,
    riderLocation: riderNorthOf(metres, fresh),
    pickupApproach: { metres: 477, seconds: 120, line: [] },
  });
  const tag = (delivery: CustomerDeliveryDetail) => {
    const straight = activeStopStraightLineMetres(delivery, NOW);
    return {
      headline: trackingHeadline(delivery.status, straight),
      tag: pickupDistanceTag(straight, delivery.pickupApproach?.metres, delivery.pickupApproach?.seconds),
    };
  };

  const far = tag(at(150));
  assert.equal(far.headline, 'Rider coming');
  assert.equal(far.tag, '477 m · 2 min');
  assert.equal(tag(at(49)).tag, 'Arrived');
  assert.equal(tag(at(49)).headline, 'Rider arrived');
  assert.equal(tag(at(50)).tag, 'Arrived');
  assert.equal(tag(at(50)).headline, 'Rider arrived');
  assert.equal(tag(at(51)).tag, '477 m · 2 min');
  assert.equal(tag(at(51)).headline, 'Rider coming');

  const stale = detail({
    status: 'COLLECTING',
    riderLocation: riderNorthOf(10, new Date(NOW - 61_000).toISOString()),
    pickupApproach: { metres: 477, seconds: 120, line: [] },
  });
  assert.equal(pickupDistanceTag(activeStopStraightLineMetres(stale, NOW), 477, 120), '477 m · 2 min');
  const missing = detail({ status: 'RIDER_ASSIGNED', riderLocation: null, pickupApproach: { metres: 477, seconds: 120, line: [] } });
  assert.equal(pickupDistanceTag(activeStopStraightLineMetres(missing, NOW), 477, 120), '477 m · 2 min');

  const delivering = (metres: number, updatedAt = fresh) => detail({
    status: 'COLLECTED',
    riderLocation: {
      latitude: -17.83 + (metres / EARTH_RADIUS_METRES) * (180 / Math.PI),
      longitude: 31.06,
      updatedAt,
    },
    pickupApproach: { metres: 477, seconds: 120, line: [] },
  });
  assert.equal(dropoffStraightLineMetres(delivering(49), NOW), 49);
  assert.equal(tag(delivering(49)).tag, 'Arrived');
  assert.equal(tag(delivering(49)).headline, 'Rider has arrived');
  assert.equal(trackingSubtitle('Rider has arrived', '4 Jason Moyo Street'), 'Waiting for the rider to confirm delivery.');
  assert.equal(tag(delivering(50)).tag, 'Arrived');
  assert.equal(tag(delivering(50)).headline, 'Rider has arrived');
  assert.equal(tag(delivering(51)).tag, '477 m · 2 min');
  assert.equal(trackingHeadline('COLLECTED', dropoffStraightLineMetres(delivering(51), NOW)), 'Parcel collected');
  const staleDropoff = delivering(10, new Date(NOW - 61_000).toISOString());
  assert.equal(dropoffStraightLineMetres(staleDropoff, NOW), null);
  assert.equal(pickupDistanceTag(activeStopStraightLineMetres(staleDropoff, NOW), 477, 120), '477 m · 2 min');
  const missingDropoff = detail({ status: 'OUT_FOR_DELIVERY', riderLocation: null, pickupApproach: { metres: 477, seconds: 120, line: [] } });
  assert.equal(dropoffStraightLineMetres(missingDropoff, NOW), null);
  assert.equal(pickupDistanceTag(activeStopStraightLineMetres(missingDropoff, NOW), 477, 120), '477 m · 2 min');
});

test('the motorcycle follows travel direction for collection and delivery', () => {
  const start = { latitude: -17.82, longitude: 31.05 };
  const idle = { heading: null, anchor: null };
  const parked = advanceMotorcycleHeading(idle, start);
  assert.equal(parked.heading, null);
  assert.deepEqual(parked.anchor, start);
  const jitter = advanceMotorcycleHeading(parked, northOf(start, 14));
  assert.equal(jitter.heading, null);
  assert.deepEqual(jitter.anchor, start);
  const north = advanceMotorcycleHeading(jitter, northOf(start, 40));
  assert.equal(north.heading, 0);
  const east = advanceMotorcycleHeading(north, eastOf(north.anchor ?? start, 40));
  assert.ok(east.heading != null && Math.abs(east.heading - 90) < 1);
  const held = advanceMotorcycleHeading(east, northOf(east.anchor ?? start, 8), 180);
  assert.equal(held.heading, east.heading);
  const reported = advanceMotorcycleHeading(held, northOf(held.anchor ?? start, 40), 180);
  assert.equal(reported.heading, 180);
  const collecting = advanceMotorcycleHeading(advanceMotorcycleHeading(idle, start), northOf(start, 40));
  const delivering = advanceMotorcycleHeading(advanceMotorcycleHeading(idle, start), northOf(start, 40));
  assert.equal(collecting.heading, delivering.heading);
  const awayFromPickup = advanceMotorcycleHeading(
    advanceMotorcycleHeading(idle, start),
    eastOf(start, 40),
  );
  assert.ok(awayFromPickup.heading != null && Math.abs(awayFromPickup.heading - 90) < 1);
  assert.equal(smoothHeading(null, 90, 0), 90);
  assert.equal(smoothHeading(10, 350, 0), 10);
  assert.equal(Math.round(smoothHeading(10, 350, 100) ?? 0), 356);
  assert.equal(smoothHeading(10, 350, 200), 350);
  assert.equal(smoothHeading(0, 90, 500), 70);
  const withBearing = readCustomerDeliveryDetail({
    id: 'delivery-1',
    status: 'COLLECTING',
    currency: 'USD',
    offeredPrice: '4.50',
    suggestedPrice: '3.00',
    serviceClass: 'EXPRESS',
    deliverBy: null,
    distanceMeters: 10,
    pickup: { address: 'Pickup', latitude: -17.8, longitude: 31 },
    dropoff: { address: 'Dropoff', latitude: -17.9, longitude: 31.1 },
    parcel: { description: 'Food' },
    riderLocation: { latitude: -17.81, longitude: 31.01, updatedAt: new Date(NOW).toISOString(), bearingDegrees: 450 },
    pickupApproach: { metres: 20, seconds: 40, line: [] },
    rider: { name: 'Ada Rider', verified: true, hasProfilePhoto: false },
    rating: { eligible: false, submitted: false },
  });
  assert.equal(withBearing.riderLocation?.bearingDegrees, 90);
  const view = trackingMapView(withBearing, NOW);
  assert.equal(view.kind === 'live' ? view.rider.bearingDegrees : null, 90);
});

test('collected deliveries keep their status headlines', () => {
  assert.equal(trackingHeadline('COLLECTED', 50), 'Rider has arrived');
  assert.equal(trackingHeadline('OUT_FOR_DELIVERY', 50), 'Rider has arrived');
  assert.equal(trackingHeadline('COLLECTED', 51), 'Parcel collected');
  assert.equal(trackingHeadline('PICKED_UP', 50), 'Parcel collected');
  assert.equal(trackingHeadline('IN_TRANSIT', 75), 'Your parcel is on the way');
  assert.equal(trackingHeadline('ARRIVED_AT_DROPOFF', 75), 'Your parcel is on the way');
  assert.equal(trackingHeadline('DELIVERED', 0), 'Parcel delivered');
  const collected = detail({
    status: 'COLLECTED',
    riderLocation: riderNorthOf(50, new Date(NOW - 5_000).toISOString()),
    pickupApproach: { metres: 484, seconds: 90, line: [] },
  });
  assert.equal(pickupStraightLineMetres(collected, NOW), null);
  assert.equal(trackingHeadline(collected.status, pickupStraightLineMetres(collected, NOW)), 'Parcel collected');
  assert.equal(customerListStatusLabel({
    status: 'COLLECTED',
    serviceClass: 'EXPRESS',
    deliverBy: null,
    openBidCount: 0,
    dropoffLatitude: -17.83,
    dropoffLongitude: 31.06,
    riderLocation: {
      latitude: -17.83 + (49 / 6_371_000) * (180 / Math.PI),
      longitude: 31.06,
      updatedAt: new Date(NOW).toISOString(),
    },
  }, NOW), 'Arrived');
  assert.equal(customerListStatusLabel({
    status: 'OUT_FOR_DELIVERY',
    serviceClass: null,
    deliverBy: null,
    openBidCount: 0,
  }, NOW), 'In transit');
  assert.equal(customerListStatusLabel({
    status: 'DELIVERED',
    serviceClass: null,
    deliverBy: null,
    openBidCount: 0,
    dropoffLatitude: -17.83,
    dropoffLongitude: 31.06,
    riderLocation: { latitude: -17.83, longitude: 31.06, updatedAt: new Date(NOW).toISOString() },
  }, NOW), 'Delivered');
});

function northOf(point: { latitude: number; longitude: number }, metres: number) {
  return {
    latitude: point.latitude + (metres / 6_371_000) * (180 / Math.PI),
    longitude: point.longitude,
  };
}

function eastOf(point: { latitude: number; longitude: number }, metres: number) {
  const cos = Math.cos(point.latitude * Math.PI / 180);
  return {
    latitude: point.latitude,
    longitude: point.longitude + (metres / (6_371_000 * cos)) * (180 / Math.PI),
  };
}

function memoryStore() {
  const values = new Map<string, string>();
  return {
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  };
}


test('the map route identity follows longitude and a geometry change without a new map', () => {
  const line = [
    { latitude: -17.82001, longitude: 31.05001 },
    { latitude: -17.822, longitude: 31.052 },
    { latitude: -17.825, longitude: 31.055 },
    { latitude: -17.828, longitude: 31.058 },
    { latitude: -17.83, longitude: 31.06 },
  ];
  const key = trackingRouteKey(line);
  assert.equal(trackingRouteKey(line), key);
  const shifted = line.map((point, index) => (
    index === 1 ? { ...point, longitude: point.longitude + 0.00001 } : point
  ));
  assert.notEqual(trackingRouteKey(shifted), key);
  assert.equal(shifted[0].longitude, line[0].longitude);
  assert.equal(shifted[2].longitude, line[2].longitude);
  assert.equal(shifted[4].longitude, line[4].longitude);
  assert.notEqual(trackingRouteKey([{ ...line[0], longitude: line[0].longitude + 0.01 }, ...line.slice(1)]), key);
  assert.equal(trackingRouteKey([line[0]]), '');
  const width = 390;
  const height = 640;
  const framed = trackingRouteCamera(line, width, height, TRACKING_SHEET_OVERLAP);
  assert.equal(trackingFrameHolds(shifted, framed, width, height, TRACKING_SHEET_OVERLAP), true);
  assert.equal(trackingMapCreation(true, false), 'keep');
});

test('offer notices distinguish confirmed withdrawals, expiry and unknown removals', () => {
  const offer = (id: string, status: string) => ({ id, status });
  assert.equal(offerRemovalNotice(['a'], [offer('a', 'OPEN'), offer('b', 'OPEN')]), null);
  assert.equal(offerRemovalNotice(['a'], [offer('a', 'WITHDRAWN')]), 'The rider withdrew this offer.');
  assert.equal(offerRemovalNotice(['a'], [offer('a', 'EXPIRED')]), 'Offer expired.');
  assert.equal(offerRemovalNotice(['a'], []), 'This offer is no longer available.');
  assert.equal(offerRemovalNotice(['a'], [offer('a', 'SUPERSEDED')]), 'This offer is no longer available.');
  assert.equal(offerRemovalNotice(['a'], [offer('a', 'ACCEPTED')]), 'This offer is no longer available.');
  assert.equal(offerRemovalNotice(['a', 'b'], [offer('a', 'WITHDRAWN'), offer('b', 'WITHDRAWN')]), 'Riders withdrew these offers.');
  assert.equal(offerRemovalNotice(['a', 'b'], [offer('a', 'WITHDRAWN'), offer('b', 'EXPIRED')]), 'Some offers are no longer available.');
  assert.equal(offerRemovalNotice(['a', 'b'], [offer('a', 'WITHDRAWN'), offer('b', 'OPEN')]), 'The rider withdrew this offer.');
  assert.equal(offerRemovalNotice(['a'], [offer('a', 'WITHDRAWN')], new Set(['a'])), null);
  assert.equal(offerRemovalNotice([], [offer('a', 'WITHDRAWN')]), null);
});

test('offers retain individual road ETAs and only estimate from valid distances', () => {
  const riders = [
    { pickupEtaSeconds: 145, distanceMeters: 5000 },
    { distanceMeters: 500 },
    { distanceMeters: 1500 },
    { distanceMeters: -1 },
    {},
  ];
  const bids = readCustomerBids(riders.map((rider, i) => ({
    id: String(i), deliveryId: 'trip', amount: '4.00', currency: 'USD', status: 'OPEN',
    rider: { ...rider, name: 'Rider ' + i },
  })));
  assert.deepEqual(bids.map(bid => bid.pickupEtaSeconds), [145, 120, 240, null, null]);
  for (const distance of [null, undefined, '5', NaN, Infinity, -1]) {
    assert.equal(offerPickupEtaSeconds(NaN, distance), null);
  }
});
