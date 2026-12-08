import { quoteResultForRequest } from './quote.ts';
import { readDeliveryEstimate } from '../deliveries/estimate.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../api/client.ts';
import { readCustomerDeliveryDetail } from '../deliveries/tracking.ts';
import {
  applyCustomerEntered,
  bookingDraftFromDelivery,
  emptyBookingDraft,
  emptyStop,
  prepareBooking,
  quoteBody,
  replaceBookingStop,
  v2CreateBody,
} from './draft.ts';
import { applyManualPriceBookings, manualPriceBookingsEnabled } from './places.ts';
import {
  acceptPickupArea,
  areaSuggestionsAfterBlur,
  canConfirmPickupArea,
  PICKUP_AREA_DIALOG_MESSAGE,
  PICKUP_AREA_DIALOG_TITLE,
  pickupAreaAfterAddressEdit,
  pickupAreaPromptNeeded,
  readPickupAreas,
  unresolvedPickupForContinue,
  UNRESOLVED_ADDRESS_SAVE,
} from './pickupArea.ts';
import { AddressLookupUnavailable, classifyAddressLookupError, resolveTypedAddress } from './resolveTypedAddress.ts';
import { nextCustomerOffer } from './quote.ts';

test('manual-price stays off until the backend says it is available', () => {
  applyManualPriceBookings(false);
  assert.equal(manualPriceBookingsEnabled(), false);
  applyManualPriceBookings(true);
  assert.equal(manualPriceBookingsEnabled(), true);
  applyManualPriceBookings(false);
});

test('an unresolved address keeps the typed text and does not invent a coordinate', async () => {
  applyManualPriceBookings(true);
  const typed = { ...emptyStop(), address: 'House 12, Mufakose', landmark: 'Opposite the shop' };
  const missed = await resolveTypedAddress({
    stop: typed,
    addressNow: () => typed.address,
    search: async () => [],
    resolve: async () => { throw new Error('details should not run'); },
    textSearch: async () => ({ places: [], complete: true }),
    geocode: async () => null,
  });
  assert.equal(missed.status, 'failed');
  const entered = applyCustomerEntered(typed);
  assert.equal(entered.address, 'House 12, Mufakose');
  assert.equal(entered.landmark, 'Opposite the shop');
  assert.equal(entered.coordinateSource, 'CUSTOMER_ENTERED');
  assert.equal(entered.latitude, '');
  assert.equal(entered.longitude, '');
  applyManualPriceBookings(false);
  const blocked = prepareBooking({
    ...emptyBookingDraft(),
    pickup: entered,
    dropoff: { ...emptyStop(), address: '4 Jason Moyo', latitude: '-17.7800000', longitude: '31.0500000', coordinateSource: 'GOOGLE_PLACES', placeId: 'place-drop', contactName: 'Rudo', contactPhone: '0771234567' },
  });
  assert.equal(blocked.ok, false);
});

test('provider and authentication failures are not treated as an unresolved address', async () => {
  const stop = { ...emptyStop(), address: 'House 12, Mufakose' };
  const signedOut = await resolveTypedAddress({
    stop,
    addressNow: () => stop.address,
    search: async () => { throw new ApiError('Sign in', 401); },
    resolve: async () => { throw new Error('unused'); },
    textSearch: async () => { throw new ApiError('Sign in', 401); },
    geocode: async () => null,
  });
  assert.deepEqual(signedOut, { status: 'unavailable', reason: 'authentication' });
  const outage = await resolveTypedAddress({
    stop,
    addressNow: () => stop.address,
    search: async () => { throw new ApiError('down', 503); },
    resolve: async () => { throw new Error('unused'); },
    textSearch: async () => { throw new ApiError('down', 503); },
    geocode: async () => { throw new AddressLookupUnavailable(); },
  });
  assert.deepEqual(outage, { status: 'unavailable', reason: 'unavailable' });
  assert.equal(classifyAddressLookupError(new TypeError('Failed to fetch')), 'unavailable');
});

test('pickup area confirmation is explicit and clears when the address changes', () => {
  const areas = readPickupAreas({
    areas: [
      { label: 'Mufakose', placeId: 'place-mufakose' },
      { label: 'Kuwadzana', placeId: 'place-kuwadzana' },
    ],
  });
  assert.equal(areas.length, 2);
  assert.equal(Object.hasOwn({ areas }, 'selected'), false);
  assert.equal(acceptPickupArea(areas[0], null), null);
  const confirmed = acceptPickupArea(areas[0], {
    placeId: 'place-mufakose',
    label: 'Mufakose',
    latitude: '-17.8830000',
    longitude: '30.9900000',
  });
  assert.equal(confirmed?.label, 'Mufakose');
  assert.equal(acceptPickupArea(areas[1], confirmed), null);
  assert.equal(pickupAreaAfterAddressEdit(confirmed, 'House 12', 'House 14'), null);
  assert.equal(pickupAreaAfterAddressEdit(confirmed, 'House 12', 'House 12')?.placeId, 'place-mufakose');
  assert.deepEqual(areaSuggestionsAfterBlur(false, areas), []);
  assert.equal(areaSuggestionsAfterBlur(true, areas).length, 2);
});

test('the area dialog opens for either stop only after a genuine resolution failure', () => {
  assert.equal(PICKUP_AREA_DIALOG_TITLE, 'Confirm pickup area');
  assert.equal(PICKUP_AREA_DIALOG_MESSAGE, "We couldn't locate your exact address. Select your pickup area to find nearby riders.");
  const failed = { side: 'pickup' as const, manualPriceEnabled: true, outcome: 'failed' as const, hasDispatchArea: false };
  assert.equal(unresolvedPickupForContinue(failed), 'dialog');
  assert.equal(unresolvedPickupForContinue({ ...failed, side: 'dropoff' }), 'dialog');
  assert.equal(unresolvedPickupForContinue({ ...failed, manualPriceEnabled: false }), 'reject');
  assert.equal(unresolvedPickupForContinue({ ...failed, outcome: 'unavailable' }), 'reject');
  assert.equal(unresolvedPickupForContinue({ ...failed, outcome: 'stale' }), 'reject');
  assert.equal(unresolvedPickupForContinue({ ...failed, outcome: 'resolved' }), 'apply');
  assert.equal(unresolvedPickupForContinue({ ...failed, hasDispatchArea: true }), 'apply');
  assert.equal(pickupAreaPromptNeeded({
    side: 'pickup',
    manualPriceEnabled: true,
    coordinateSource: 'CUSTOMER_ENTERED',
    hasDispatchArea: false,
  }), true);
  assert.equal(pickupAreaPromptNeeded({
    side: 'dropoff',
    manualPriceEnabled: true,
    coordinateSource: 'CUSTOMER_ENTERED',
    hasDispatchArea: false,
  }), true);
  assert.equal(pickupAreaPromptNeeded({
    side: 'pickup',
    manualPriceEnabled: false,
    coordinateSource: 'CUSTOMER_ENTERED',
    hasDispatchArea: false,
  }), false);
  assert.equal(pickupAreaPromptNeeded({
    side: 'pickup',
    manualPriceEnabled: true,
    coordinateSource: 'GOOGLE_PLACES',
    hasDispatchArea: false,
  }), false);
  assert.equal(canConfirmPickupArea(null), false);
  assert.equal(canConfirmPickupArea({ placeId: 'place-mufakose', label: 'Mufakose', latitude: '-17.8830000', longitude: '30.9900000' }), true);
  assert.equal(canConfirmPickupArea({ placeId: '', label: 'Mufakose', latitude: '-17.8830000', longitude: '30.9900000' }), false);
});

test('manual bookings skip the road quote and do not invent a price', () => {
  applyManualPriceBookings(true);
  const area = { placeId: 'place-mufakose', label: 'Mufakose', latitude: '-17.8830000', longitude: '30.9900000' };
  const contact = { contactName: 'Tendai Moyo', contactPhone: '0771234567' };
  const pickup = { ...applyCustomerEntered({ ...emptyStop(), address: 'House 12, Mufakose', landmark: 'Blue gate' }), ...contact };
  const dropoff = { ...emptyStop(), address: '4 Jason Moyo Avenue', latitude: '-17.7800000', longitude: '31.0500000', coordinateSource: 'GOOGLE_PLACES' as const, placeId: 'place-drop', ...contact };
  const missing = prepareBooking({ ...emptyBookingDraft(), pickup, dropoff });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.error, 'Confirm the pickup area');
  const prepared = prepareBooking({ ...emptyBookingDraft(), pickup, dropoff, dispatchArea: area });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  assert.equal(prepared.booking.manual, true);
  assert.equal(prepared.booking.pickup.latitude, null);
  assert.equal(prepared.booking.pickup.longitude, null);
  assert.throws(() => quoteBody(prepared.booking), /road quote/);
  const body = v2CreateBody(prepared.booking, '4.50');
  assert.equal(body.pickup.coordinateSource, 'CUSTOMER_ENTERED');
  assert.equal(body.pickup.latitude, null);
  assert.equal(body.dispatchArea?.placeId, 'place-mufakose');
  assert.equal(JSON.stringify(body).includes('"distanceMeters":0'), false);
  const offer = nextCustomerOffer({ current: '8.00', edited: false, previousPinKey: null, pinKey: 'manual', suggestedPrice: null });
  assert.equal(offer.text, '');
  const both = prepareBooking({
    ...emptyBookingDraft(),
    pickup,
    dropoff: { ...applyCustomerEntered({ ...emptyStop(), address: 'Blue gate, Amsterdam', landmark: 'Canal' }), ...contact },
    dispatchArea: area,
  });
  assert.equal(both.ok, true);
  if (both.ok) {
    assert.equal(both.booking.dropoff.latitude, null);
    const draft = { ...emptyBookingDraft(), pickup, dropoff: {
      ...applyCustomerEntered({ ...emptyStop(), address: 'Blue gate, Amsterdam', landmark: 'Canal' }), ...contact,
    }, dispatchArea: area, dropoffArea: { ...area, placeId: 'place-amsterdam', latitude: '52.37' } };
    const withAreas = prepareBooking(draft);
    assert.ok(withAreas.ok);
    assert.notEqual(withAreas.booking.pinKey, both.booking.pinKey);
    const estimated = v2CreateBody(withAreas.booking, '5.00');
    assert.equal(estimated.dropoffArea?.placeId, 'place-amsterdam');
    assert.equal(estimated.estimateRequested, true);
    assert.equal(estimated.dropoff.landmark, 'Canal');
    assert.equal(estimated.dropoff.address, 'Blue gate, Amsterdam');
    const changed = replaceBookingStop(draft, 'dropoff', { address: 'Another gate' });
    assert.equal(changed.dropoffArea, null);
    assert.equal(changed.dispatchArea, area);
  }
  applyManualPriceBookings(false);
});

test('rebooking an unresolved delivery keeps the address and hint without a confirmed area', () => {
  const draft = bookingDraftFromDelivery({
    pickupAddress: 'House 12, Mufakose',
    pickupLatitude: null,
    pickupLongitude: null,
    senderName: 'Tendai',
    pickupContactPhone: '+263771234567',
    pickupLandmark: 'Opposite the shop',
    pickupInstructions: null,
    dropoffAddress: '4 Jason Moyo Avenue',
    dropoffLatitude: -17.78,
    dropoffLongitude: 31.05,
    recipientName: 'Rudo',
    recipientPhone: '+263771234567',
    dropoffLandmark: null,
    dropoffInstructions: null,
    parcelDescription: 'Parcel',
    parcelSize: 'SMALL',
    parcelInstructions: null,
    paymentMethod: 'CASH',
    serviceClass: 'EXPRESS',
    currency: 'USD',
  });
  assert.equal(draft.pickup.address, 'House 12, Mufakose');
  assert.equal(draft.pickup.landmark, 'Opposite the shop');
  assert.equal(draft.pickup.latitude, '');
  assert.equal(draft.pickup.coordinateSource, null);
  assert.equal(draft.dispatchArea, null);
  assert.equal(UNRESOLVED_ADDRESS_SAVE.includes('cannot be saved'), true);
});

test('delivery tracking accepts a null distance and suggested price', () => {
  const detail = readCustomerDeliveryDetail({
    id: 'delivery-1',
    status: 'CREATED',
    currency: 'USD',
    offeredPrice: '4.50',
    suggestedPrice: null,
    customerOffer: '4.50',
    serviceClass: 'EXPRESS',
    deliverBy: null,
    distanceMeters: null,
    pricingVersion: null,
    pickup: { address: 'House 12, Mufakose', latitude: null, longitude: null, contactName: 'Tendai', landmark: 'Opposite the shop' },
    dropoff: { address: '4 Jason Moyo Avenue', latitude: -17.78, longitude: 31.05, contactName: 'Rudo' },
    parcel: { description: 'Parcel' },
  });
  assert.equal(detail.distanceMeters, null);
  assert.equal(detail.suggestedPrice, null);
  assert.equal(detail.pricingVersion, null);
  assert.equal(detail.pickupLatitude, null);
  assert.equal(detail.offeredPrice, '4.50');
  assert.equal(detail.pickupLandmark, 'Opposite the shop');
});

test('only displays a complete positive estimate and rejects a stale quote response', () => {
  const estimate = { distanceMeters: 1200, suggestedPrice: '3.50', pricingVersion: 4 };
  assert.deepEqual(readDeliveryEstimate(estimate), estimate);
  assert.equal(quoteResultForRequest(1, 2, estimate), null);
  assert.equal(quoteResultForRequest(2, 2, estimate), estimate);
  assert.equal(readDeliveryEstimate({ ...estimate, distanceMeters: 0 }), null);
  assert.equal(readDeliveryEstimate(undefined), null);
});
