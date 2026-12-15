import { pendingGpsTrace, startGpsTrace } from './gpsDiagnostics.ts';
import { replaceFetch } from '../api/client.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveTypedAddress, resolveTypedAddressOnce } from './resolveTypedAddress.ts';
import { automaticGpsMayApply, bookingSaveBody, stopFromSavedAddress } from './savedAddress.ts';
import { keyboardViewportInset } from './keyboardInset.ts';
import { customerOfferForBooking, offerFieldText } from '../deliveries/tracking.ts';
import {
  applyGpsLocation,
  applyManualPoint,
  applyResolvedStop,
  CURRENT_LOCATION_LABEL,
  deliveryContactPhone,
  hasSelectedCoordinates,
  bookingPhoneDisplay,
  bookingPhoneStored,
  clearStopLocation,
  gpsLabelCorrection,
  bookingDraftFromDelivery,
  bookingDraftFromLocation,
  emptyBookingDraft,
  emptyStop,
  parcelError,
  prepareBooking,
  quoteBody,
  quoteIdentity,
  replaceBookingStop,
  selectParcelContent,
  stopEntryError,
  v2CreateBody,
} from './draft.ts';
import {
  BOOKING_LOCK_UNAVAILABLE,
  BOOKING_RESULT_HOLD_MS,
  BOOKING_STORAGE_UNAVAILABLE,
  BOOKING_UNFINISHED,
  bookingAttemptRejected,
  bookingBackAction,
  bookingKeyFor,
  bookingLockName,
  bookingOutcomeUncertain,
  bookingPopResult,
  bookingStepAfterAddressResult,
  consumeAddressSuggestionHistory,
  dismissAddressSuggestionHistory,
  finishBookingNavigation,
  nextBookingStep,
  persistentAttemptStore,
  bookingMode,
  bookingNavigationDelay,
  canStartBookingSubmit,
  BOOKING_RECOVERY_CLEARED,
  BOOKING_RECOVERY_IN_PROGRESS,
  BOOKING_RECOVERY_KEPT,
  clearBookingAttempt,
  memoryAttemptStore,
  recoverStoredBooking,
  runCustomerBooking,
  type BookingLock,
} from './flow.ts';
import { ADDRESS_NOT_LOCATED, acceptSearchResult, applyServiceAreaMode, cachedAddressSuggestions, canRetryLocation, chooseNamedDestinations, decideAddressAutofill, chooseCustomerAccuracy, EXACT_CUSTOMER_ACCURACY_METRES, geolocationFailure, namedDestinationAgrees, namedDestinationMatch, pickupAutofillFix, pickupAutofillRejection, pickupLocateDiagnostic, placeSelectionStillCurrent, readGeocodedAddress, readReverseGeocode, readReverseGeocodeBody, resolveManualAddress, reverseGeocodeOutcome, resolvedAutomaticPlace, selectAutomaticPlace, selectManualGeocode, selectedAddressLabel, suggestionAddress } from './places.ts';
import { bookingSuccessPath, confirmQuoteDecision, nextCustomerOffer, quotesMatch, readDeliveryQuote } from './quote.ts';

test('pickup and drop-off require an address, contact, phone, and resolved point', () => {
  const stop = emptyStop();
  assert.equal(stopEntryError(stop, 'pickup'), 'Enter the pickup address');
  stop.address = '12 Samora Machel';
  assert.equal(stopEntryError(stop, 'drop-off'), 'Enter the contact name.');
  stop.contactName = 'Tariro';
  assert.equal(stopEntryError(stop, 'drop-off'), 'Enter a phone number.');
  stop.contactPhone = '771234567';
  assert.equal(stopEntryError(stop, 'drop-off'), null);
  stop.contactPhone = '+31612345678';
  assert.equal(stopEntryError(stop, 'drop-off'), 'Enter a valid phone number.');
  stop.contactPhone = '12345';
  assert.equal(stopEntryError(stop, 'pickup'), 'Enter a valid phone number.');
  stop.contactPhone = '771234567';
  const draft = emptyBookingDraft();
  draft.dropoff = { ...stop, coordinateSource: 'GOOGLE_PLACES', placeId: null, latitude: '-17.8', longitude: '31.0' };
  draft.pickup = { ...stop, coordinateSource: 'GOOGLE_PLACES', placeId: 'place-1', latitude: '-17.8', longitude: '31.0' };
  assert.equal(prepareBooking(draft).ok, false);
});

test('Zimbabwe and Dutch mobile numbers follow the native rules', () => {
  assert.equal(deliveryContactPhone('0771234567'), '+263771234567');
  assert.equal(deliveryContactPhone('+263771234567'), '+263771234567');
  assert.equal(deliveryContactPhone('0612345678'), '+31612345678');
  assert.equal(deliveryContactPhone('+31612345678'), '+31612345678');
  assert.equal(deliveryContactPhone('12345'), null);
  assert.equal(bookingPhoneStored('771234567'), '+263771234567');
  assert.equal(bookingPhoneStored('+263 771234567'), '+263771234567');
  assert.equal(bookingPhoneStored('0771234567'), '+263771234567');
  assert.equal(bookingPhoneStored('7'), '+2637');
  assert.equal(bookingPhoneStored(''), '');
  assert.equal(bookingPhoneDisplay('+263771234567'), '771234567');
  assert.equal(bookingPhoneDisplay('+2637'), '7');
  assert.equal(bookingPhoneDisplay('771234567'), '771234567');
  const typed = clearStopLocation('12 Samora');
  assert.equal(typed.latitude, '');
  assert.equal(typed.longitude, '');
  assert.equal(typed.placeId, null);
  assert.equal(hasSelectedCoordinates({ ...emptyStop(), address: '12 Samora' }), false);
  assert.equal(hasSelectedCoordinates({
    ...emptyStop(),
    address: '12 Samora',
    latitude: '-17.8292000',
    longitude: '31.0522000',
    placeId: 'place-1',
    coordinateSource: 'GOOGLE_PLACES',
  }), true);
});

test('address resolution keeps exact places and ignores a stale search', () => {
  const exact = resolveManualAddress('12 Samora', [{
    label: '12 Samora Machel, Harare, Zimbabwe',
    latitude: '-17.8292000',
    longitude: '31.0522000',
    exact: true,
    placeId: 'place-1',
  }], null);
  assert.equal(exact.status, 'resolved');
  if (exact.status === 'resolved') assert.equal(exact.location.label, '12 Samora Machel, Harare');
  assert.equal(suggestionAddress('66 Mungongoma Road, Mufakose, Harare, Zimbabwe'), '66 Mungongoma Road, Mufakose');
  assert.equal(suggestionAddress('Damrak 1, 1012 LG Amsterdam, Netherlands'), 'Damrak 1, Amsterdam');
  const areas = resolveManualAddress('Unknown street', [{
    label: 'Harare',
    latitude: '-17.8000000',
    longitude: '31.0000000',
    exact: false,
  }], null);
  assert.equal(areas.status, 'choose-area');
  assert.equal(resolveManualAddress('Nowhere', [], null).status, 'unresolved');
  const typed = { ...emptyStop(), address: '12 Samora Machel', contactName: 'Tariro Moyo', contactPhone: '771234567' };
  const manual = applyManualPoint(typed, { latitude: '-17.8292000', longitude: '31.0522000' });
  assert.equal(manual.address, '12 Samora Machel');
  assert.equal(manual.placeId, null);
  assert.equal(manual.coordinateSource, 'DEVICE_GEOCODER');
  assert.equal(hasSelectedCoordinates(manual), true);
  const unpinned = prepareBooking({ ...emptyBookingDraft(), pickup: typed, dropoff: manual });
  assert.equal(unpinned.ok, false);
  if (!unpinned.ok) assert.equal(unpinned.error, ADDRESS_NOT_LOCATED);
  assert.equal(acceptSearchResult(1, 2, ['stale']), null);
  assert.deepEqual(acceptSearchResult(2, 2, ['current']), ['current']);
});

test('Zimbabwe coverage still rejects a Netherlands coordinate', () => {
  applyServiceAreaMode('zimbabwe');
  try {
    assert.equal(selectManualGeocode([rooftop(52.3731, 4.8922)]), null);
    assert.equal(selectManualGeocode([rooftop(-17.8292, 31.0522), rooftop(52.3731, 4.8922)])?.latitude, '-17.8292000');
    assert.equal(resolvedAutomaticPlace('12 Samora Machel', { label: '12 Samora Machel, Amsterdam', latitude: '52.3731000', longitude: '4.8922000' }), false);
    assert.equal(pickupAutofillRejection({ permission: 'granted', latitude: 52.37, longitude: 4.89, accuracyMetres: 12, capturedAt: Date.now(), now: Date.now() }), 'outside-area');
    assert.equal(selectManualGeocode([rooftop(-17.8292, 31.0522)])?.latitude, '-17.8292000');
  } finally {
    applyServiceAreaMode('worldwide');
  }
});

test('manual geocoding accepts one precise Zimbabwe result and rejects the rest', () => {
  const reliable = selectManualGeocode([rooftop(-17.8292, 31.0522)]);
  assert.deepEqual(reliable, { latitude: '-17.8292000', longitude: '31.0522000' });
  assert.equal(selectManualGeocode([interpolated(-17.8292, 31.0522)])?.latitude, '-17.8292000');
  const informal = selectManualGeocode([geometricCenter(-17.8292, 31.0522, 0.002)]);
  assert.equal(informal?.latitude, '-17.8292000');
  assert.equal(selectManualGeocode([geometricCenter(-17.8292, 31.0522, 0.08)]), null);
  assert.equal(selectManualGeocode([{ latitude: -17.8292, longitude: 31.0522, locationType: 'APPROXIMATE' }]), null);
  assert.equal(selectManualGeocode([rooftop(-17.8292, 31.0522), rooftop(-17.8301, 31.0522)]), null);
  assert.deepEqual(selectManualGeocode([rooftop(52.3731, 4.8922)]), { latitude: '52.3731000', longitude: '4.8922000' });
  assert.equal(selectManualGeocode([rooftop(-17.8292, 31.0522), rooftop(52.3731, 4.8922)]), null);
  assert.equal(selectManualGeocode([{ ...rooftop(-17.8292, 31.0522), partialMatch: true }]), null);
  assert.equal(selectManualGeocode([{ ...interpolated(-17.8292, 31.0522), partialMatch: true }]), null);
});

test('a typed address uses one exact Zimbabwe place and otherwise keeps the manual geocoder rules', async () => {
  const typed = { ...emptyStop(), address: '12 Samora Machel', landmark: 'Blue gate', contactName: 'Tariro Moyo', contactPhone: '771234567' };
  const harare = { label: '12 Samora Machel Avenue, Harare', latitude: '-17.8292000', longitude: '31.0522000' };
  const exact = { label: '12 Samora Machel Avenue', latitude: '', longitude: '', exact: true, placeId: 'place-samora' };
  let searches = 0;
  let details = 0;
  let geocodes = 0;
  const located = await resolveTypedAddress({
    stop: typed,
    addressNow: () => typed.address,
    search: async () => { searches += 1; return [exact, { label: 'Harare', latitude: '', longitude: '', exact: false, placeId: 'place-city' }]; },
    resolve: async () => { details += 1; return harare; },
    geocode: async () => { geocodes += 1; return null; },
  });
  assert.equal(located.status, 'ready');
  if (located.status !== 'ready') return;
  assert.equal(searches, 1);
  assert.equal(details, 1);
  assert.equal(geocodes, 0);
  assert.equal(located.stop.coordinateSource, 'GOOGLE_PLACES');
  assert.equal(located.stop.placeId, 'place-samora');
  assert.equal(located.stop.latitude, '-17.8292000');
  assert.equal(located.stop.landmark, 'Blue gate');
  assert.equal(hasSelectedCoordinates(located.stop), true);

  const selected = { ...located.stop };
  let repeatedSearch = 0;
  const kept = await resolveTypedAddress({
    stop: selected,
    addressNow: () => selected.address,
    search: async () => { repeatedSearch += 1; return []; },
    resolve: async () => harare,
    geocode: async () => null,
  });
  assert.equal(kept.status, 'ready');
  assert.equal(repeatedSearch, 0);

  assert.equal(selectAutomaticPlace([exact, { ...exact, placeId: 'place-other' }]).status, 'ambiguous');
  let ambiguousGeocodes = 0;
  const ambiguous = await resolveTypedAddress({
    stop: typed,
    addressNow: () => typed.address,
    search: async () => [exact, { ...exact, placeId: 'place-other', label: '12 Samora Machel Road' }],
    resolve: async () => { throw new Error('details should not run'); },
    geocode: async () => { ambiguousGeocodes += 1; return { latitude: '-17.8292000', longitude: '31.0522000' }; },
  });
  assert.equal(ambiguous.status, 'failed');
  assert.equal(ambiguousGeocodes, 0);

  const street = await resolveTypedAddress({
    stop: typed,
    addressNow: () => typed.address,
    search: async () => [{ ...exact, label: 'Samora Machel Avenue' }],
    resolve: async () => ({ label: 'Samora Machel Avenue, Harare', latitude: '-17.8292000', longitude: '31.0522000' }),
    geocode: async () => ({ latitude: '-17.8300000', longitude: '31.0500000' }),
  });
  assert.equal(street.status, 'ready');
  if (street.status !== 'ready') return;
  assert.equal(street.stop.coordinateSource, 'DEVICE_GEOCODER');
  assert.equal(street.stop.latitude, '-17.8300000');
  assert.equal(resolvedAutomaticPlace('12 Samora Machel', { label: 'Samora Machel Avenue, Harare', latitude: '-17.8292000', longitude: '31.0522000' }), false);

  const foreign = await resolveTypedAddress({
    stop: typed,
    addressNow: () => typed.address,
    search: async () => [exact],
    resolve: async () => ({ label: '12 Samora Machel, Amsterdam', latitude: '52.3731000', longitude: '4.8922000' }),
    geocode: async () => null,
  });
  assert.equal(foreign.status, 'ready');
  if (foreign.status === 'ready') assert.equal(foreign.stop.latitude, '52.3731000');
  assert.equal(resolvedAutomaticPlace('12 Samora Machel', { label: '12 Samora Machel, Amsterdam', latitude: '52.3731000', longitude: '4.8922000' }), true);

  let address = typed.address;
  const edited = await resolveTypedAddress({
    stop: typed,
    addressNow: () => address,
    search: async () => { address = 'Jason Moyo'; return [exact]; },
    resolve: async () => harare,
    geocode: async () => ({ latitude: '-17.8292000', longitude: '31.0522000' }),
  });
  assert.equal(edited.status, 'stale');
  let duringGeocode = typed.address;
  const staleGeocode = await resolveTypedAddress({
    stop: typed,
    addressNow: () => duringGeocode,
    search: async () => [],
    resolve: async () => harare,
    geocode: async () => {
      duringGeocode = 'Jason Moyo';
      return { latitude: '-17.1000000', longitude: '31.0000000' };
    },
  });
  assert.equal(staleGeocode.status, 'stale');

  const gate = { current: null };
  let releaseSearch: () => void = () => undefined;
  const pendingSearch = new Promise<void>((resolve) => { releaseSearch = resolve; });
  let overlapped = 0;
  const first = resolveTypedAddressOnce(gate, {
    stop: typed,
    addressNow: () => typed.address,
    search: () => { overlapped += 1; return pendingSearch.then(() => [exact]); },
    resolve: async () => harare,
    geocode: async () => null,
  });
  const second = resolveTypedAddressOnce(gate, {
    stop: typed,
    addressNow: () => typed.address,
    search: async () => { overlapped += 1; return []; },
    resolve: async () => harare,
    geocode: async () => null,
  });
  assert.equal(first, second);
  releaseSearch();
  await first;
  assert.equal(overlapped, 1);

  const dropoff = await resolveTypedAddress({
    stop: { ...typed, address: '12 Samora Machel' },
    addressNow: () => '12 Samora Machel',
    search: async () => [exact],
    resolve: async () => harare,
    geocode: async () => null,
  });
  assert.equal(dropoff.status, 'ready');
  if (dropoff.status !== 'ready') return;
  assert.equal(dropoff.stop.placeId, located.stop.placeId);
  assert.equal(dropoff.stop.coordinateSource, 'GOOGLE_PLACES');
  const prepared = prepareBooking({
    ...emptyBookingDraft(),
    pickup: { ...located.stop, contactName: 'Tariro Moyo', contactPhone: '771234567' },
    dropoff: { ...dropoff.stop, latitude: '-17.8310000', longitude: '31.0450000', contactName: 'Tariro Moyo', contactPhone: '771234567' },
  });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  assert.equal(prepared.booking.pinKey, `${prepared.booking.pickup.latitude},${prepared.booking.pickup.longitude}|${prepared.booking.dropoff.latitude},${prepared.booking.dropoff.longitude}`);
  assert.deepEqual(quoteBody(prepared.booking).pickup, { latitude: prepared.booking.pickup.latitude, longitude: prepared.booking.pickup.longitude });
  assert.equal(JSON.stringify(quoteBody(prepared.booking)).includes('Samora'), false);
});

test('a typed named destination resolves one Zimbabwe place and keeps the establishment name', async () => {
  const schoolTypes = ['school', 'secondary_school'];
  const school = { label: 'Mufakose High 1 School, Mufakose', latitude: '', longitude: '', exact: false, named: true, types: schoolTypes, placeId: 'place-school' };
  const shops = { label: 'Mhishi Shops, Mufakose', latitude: '', longitude: '', exact: false, named: true, types: ['store'], placeId: 'place-shops' };
  const kwamazai = { label: 'Kwa Mazai, Mufakose', latitude: '', longitude: '', exact: false, named: true, placeId: 'place-kwamazai' };
  const numbered = { label: 'Mufakose High 2 School, Mufakose', latitude: '', longitude: '', exact: false, named: true, types: schoolTypes, placeId: 'place-school-2' };
  const otherSuburb = { label: 'Mufakose High 1 School, Budiriro', latitude: '', longitude: '', exact: false, named: true, types: schoolTypes, placeId: 'place-school-budiriro' };
  const mall = { label: 'Westgate Shopping Centre, Harare', latitude: '', longitude: '', exact: false, named: true, types: ['shopping_mall'], placeId: 'place-mall' };
  const house = { label: '12 Samora Machel Avenue, Harare', latitude: '', longitude: '', exact: true, named: false, placeId: 'place-house' };
  const unrelated = { label: 'Some Other Place, Harare', latitude: '', longitude: '', exact: false, named: false, placeId: 'place-poi' };
  const city = { label: 'Harare', latitude: '', longitude: '', exact: false, named: false, placeId: 'place-city' };
  const suburb = { label: 'Mufakose, Harare', latitude: '', longitude: '', exact: false, named: false, placeId: 'place-suburb' };
  const street = { label: 'Highfield Road, Mufakose', latitude: '', longitude: '', exact: true, named: false, placeId: 'place-street' };
  const point = { label: 'Mufakose', latitude: '-17.9100000', longitude: '30.9600000' };

  assert.equal(namedDestinationAgrees('Mufakose High 1 School', school.label, school.types), true);
  assert.equal(namedDestinationAgrees('mufakose high 1 school', school.label, school.types), true);
  assert.equal(namedDestinationAgrees('Mufakose High School', school.label, school.types), false);
  assert.equal(namedDestinationAgrees('KwaMazai Mufakose', kwamazai.label), true);
  assert.equal(namedDestinationAgrees('Westgate Shopping Center', mall.label, mall.types), true);
  assert.equal(namedDestinationAgrees('Mufakose', school.label, school.types), false);
  assert.equal(namedDestinationAgrees('High', school.label, school.types), false);

  const located = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose High 1 School' },
    addressNow: () => 'Mufakose High 1 School',
    search: async () => [school, street, city, suburb, unrelated],
    resolve: async () => point,
    geocode: async () => { throw new Error('geocoder should not run'); },
  });
  assert.equal(located.status, 'ready');
  if (located.status !== 'ready') return;
  assert.equal(located.stop.address, 'Mufakose High 1 School, Mufakose');
  assert.equal(located.stop.placeId, 'place-school');
  assert.equal(located.stop.coordinateSource, 'GOOGLE_PLACES');
  assert.equal(located.stop.latitude, '-17.9100000');
  assert.equal(selectedAddressLabel(school.label, point, true), 'Mufakose High 1 School, Mufakose');

  const spaced = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'KwaMazai Mufakose' },
    addressNow: () => 'KwaMazai Mufakose',
    search: async () => [kwamazai, suburb],
    resolve: async () => point,
    geocode: async () => null,
  });
  assert.equal(spaced.status, 'ready');
  if (spaced.status !== 'ready') return;
  assert.equal(spaced.stop.address, 'Kwa Mazai, Mufakose');

  const shop = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mhishi Shops Mufakose' },
    addressNow: () => 'Mhishi Shops Mufakose',
    search: async () => [shops, unrelated],
    resolve: async () => point,
    geocode: async () => null,
  });
  assert.equal(shop.status, 'ready');
  if (shop.status !== 'ready') return;
  assert.equal(shop.stop.placeId, 'place-shops');

  let similarGeocodes = 0;
  const similar = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose High 1 School' },
    addressNow: () => 'Mufakose High 1 School',
    search: async () => [school, otherSuburb],
    resolve: async () => { throw new Error('details should not run'); },
    geocode: async () => { similarGeocodes += 1; return point; },
  });
  assert.equal(similar.status, 'failed');
  assert.equal(similarGeocodes, 0);

  const otherNumber = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose High 2 School' },
    addressNow: () => 'Mufakose High 2 School',
    search: async () => [school, numbered, street],
    resolve: async (placeId) => ({ ...point, label: placeId }),
    geocode: async () => null,
  });
  assert.equal(otherNumber.status, 'ready');
  if (otherNumber.status !== 'ready') return;
  assert.equal(otherNumber.stop.placeId, 'place-school-2');

  const residential = await resolveTypedAddress({
    stop: { ...emptyStop(), address: '12 Samora Machel' },
    addressNow: () => '12 Samora Machel',
    search: async () => [house, school],
    resolve: async () => ({ label: '12 Samora Machel Avenue, Harare', latitude: '-17.8292000', longitude: '31.0522000' }),
    geocode: async () => null,
  });
  assert.equal(residential.status, 'ready');
  if (residential.status !== 'ready') return;
  assert.equal(residential.stop.placeId, 'place-house');
  assert.equal(residential.stop.address.includes('12'), true);

  const area = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose' },
    addressNow: () => 'Mufakose',
    search: async () => [city, suburb, school],
    resolve: async () => point,
    geocode: async () => null,
  });
  assert.equal(area.status, 'failed');

  const abroad = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose High 1 School' },
    addressNow: () => 'Mufakose High 1 School',
    search: async () => [school],
    resolve: async () => ({ label: 'Mufakose High 1 School, Amsterdam', latitude: '52.3731000', longitude: '4.8922000' }),
    geocode: async () => null,
  });
  assert.equal(abroad.status, 'ready');
  if (abroad.status === 'ready') assert.equal(abroad.stop.latitude, '52.3731000');

  const kept = { ...located.stop, address: 'Mufakose High 1 School, Mufakose' };
  let repeated = 0;
  const saved = await resolveTypedAddress({
    stop: kept,
    addressNow: () => kept.address,
    search: async () => { repeated += 1; return []; },
    resolve: async () => point,
    geocode: async () => null,
  });
  assert.equal(saved.status, 'ready');
  assert.equal(repeated, 0);
  const prepared = prepareBooking({
    ...emptyBookingDraft(),
    pickup: { ...kept, contactName: 'Tariro Moyo', contactPhone: '771234567' },
    dropoff: { ...residential.stop, contactName: 'Tariro Moyo', contactPhone: '771234567' },
  });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  assert.equal(JSON.stringify(quoteBody(prepared.booking)).includes('Mufakose'), false);

  let edited = 'Mufakose High 1 School';
  const stale = await resolveTypedAddress({
    stop: { ...emptyStop(), address: edited },
    addressNow: () => edited,
    search: async () => { edited = 'KwaMazai'; return [school]; },
    resolve: async () => point,
    geocode: async () => null,
  });
  assert.equal(stale.status, 'stale');
});

test('recorded Zimbabwe places match by name and type, then fall back to one text search', async () => {
  const schoolTypes = ['secondary_school', 'school', 'educational_institution', 'establishment', 'point_of_interest'];
  const mufakose1 = { label: 'Mufakose 1', latitude: '-17.8733577', longitude: '30.9299016', exact: false, named: true, types: schoolTypes, placeId: 'ChIJyXDmzjqnMRkRWP_MeXL9Y2E' };
  const mufakose2 = { label: 'Mufakose 2', latitude: '-17.8619083', longitude: '30.9339815', exact: false, named: true, types: schoolTypes, placeId: 'ChIJObIQ3uinMRkRek7ajXFAGFw' };
  const mufakose3 = { label: 'Mufakose No.3 Secondary School', latitude: '-17.8589838', longitude: '30.9327709', exact: false, named: true, types: schoolTypes, placeId: 'ChIJ____gxmnMRkRoxBDzWwohvI' };
  const mufakose4 = { label: 'Mufakose No. 4 High School, Muonde Road', latitude: '-17.8728491', longitude: '30.9177066', exact: false, named: true, types: schoolTypes, placeId: 'ChIJAQAAREenMRkRLiUfOqTDgFM' };
  const budiriro = { label: 'Budiriro High 1', latitude: '', longitude: '', exact: false, named: true, types: schoolTypes, placeId: 'ChIJMZJF_sagMRkRB2qXxCmqgn4' };
  const hospitalTypes = ['hospital', 'health', 'establishment'];
  const hospital = { label: 'Parirenyatwa Group of Hospitals, Mazowe Street', latitude: '', longitude: '', exact: false, named: true, types: hospitalTypes, placeId: 'ChIJvRdJlw-lMRkR9UnlozumadY' };
  const heliport = { label: 'Parirenyatwa Hospital Heliport', latitude: '', longitude: '', exact: false, named: true, types: ['airport', 'heliport'], placeId: 'ChIJ3e0Img6lMRkREHglabGRSPY' };
  const tuckshop = { label: 'Parirenyatwa Hospital Tuckshop', latitude: '', longitude: '', exact: false, named: true, types: ['store', 'grocery_store'], placeId: 'ChIJu86ROMOlMRkRUCBcS-UQohc' };
  const medical = { label: 'Mhishi Medical Centre, Mugoriwondo Road', latitude: '-17.8600000', longitude: '30.9240000', exact: false, named: true, types: ['hospital', 'health', 'medical_center'], placeId: 'ChIJ9-95XACnMRkRBgYGvf3IscU' };
  const point = { label: 'Mufakose 1', latitude: '-17.8733577', longitude: '30.9299016' };

  assert.equal(namedDestinationAgrees('Mufakose 1 High School', mufakose1.label, schoolTypes), true);
  assert.equal(namedDestinationAgrees('Mufakose High 1 School', mufakose1.label, schoolTypes), true);
  assert.equal(namedDestinationAgrees('Mufakose High 2 School', mufakose1.label, schoolTypes), false);
  assert.equal(namedDestinationMatch('Mufakose High School', mufakose1.label, schoolTypes), 'plausible');
  assert.equal(namedDestinationMatch('Mufakose High School', mufakose4.label, schoolTypes), 'plausible');
  assert.equal(chooseNamedDestinations([mufakose1, mufakose2, mufakose3, mufakose4], 'Mufakose High School').status, 'ambiguous');
  assert.equal(namedDestinationAgrees('Parirenyatwa Hospital', hospital.label, hospitalTypes), true);
  assert.equal(namedDestinationAgrees('Parirenyatwa Hospital', heliport.label, heliport.types), false);
  assert.equal(namedDestinationAgrees('Parirenyatwa Hospital', tuckshop.label, tuckshop.types), false);
  assert.equal(namedDestinationAgrees('Mhishi Shops', medical.label, medical.types), false);
  assert.equal(namedDestinationAgrees('KwaMazai Mufakose', 'Mufakose, Harare', ['sublocality', 'political']), false);
  assert.equal(namedDestinationAgrees('Notes', 'Stone'), false);
  assert.equal(namedDestinationAgrees('kose', 'Mufakose', schoolTypes), false);
  assert.equal(namedDestinationAgrees('Mufakosee', 'Mufakose', schoolTypes), false);

  let details = 0;
  let textSearches = 0;
  const found = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose High 1 School' },
    addressNow: () => 'Mufakose High 1 School',
    search: async () => [budiriro],
    resolve: async () => { details += 1; return point; },
    textSearch: async () => { textSearches += 1; return { places: [mufakose1, mufakose2], complete: true }; },
    geocode: async () => { throw new Error('geocoder should not run'); },
  });
  assert.equal(found.status, 'ready');
  if (found.status !== 'ready') return;
  assert.equal(found.stop.address, 'Mufakose 1');
  assert.equal(found.stop.placeId, mufakose1.placeId);
  assert.equal(found.stop.coordinateSource, 'GOOGLE_PLACES');
  assert.equal(found.stop.latitude, '-17.8733577');
  assert.equal(textSearches, 1);
  assert.equal(details, 0);

  textSearches = 0;
  const autocomplete = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose 1 High School' },
    addressNow: () => 'Mufakose 1 High School',
    search: async () => [mufakose1],
    resolve: async () => point,
    textSearch: async () => { textSearches += 1; return { places: [mufakose2], complete: true }; },
    geocode: async () => null,
  });
  assert.equal(autocomplete.status, 'ready');
  assert.equal(textSearches, 0);

  let geocodes = 0;
  const ambiguous = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose High School' },
    addressNow: () => 'Mufakose High School',
    search: async () => [mufakose4],
    resolve: async () => point,
    textSearch: async () => ({ places: [mufakose1, mufakose2, mufakose3, mufakose4], complete: true }),
    geocode: async () => { geocodes += 1; return { latitude: '-21.0061038', longitude: '31.4573018' }; },
  });
  assert.equal(ambiguous.status, 'failed');
  assert.equal(geocodes, 0);

  const hospitalChoice = selectAutomaticPlace([heliport, hospital, tuckshop], 'Parirenyatwa Hospital');
  assert.equal(hospitalChoice.status, 'resolve');
  if (hospitalChoice.status === 'resolve') assert.equal(hospitalChoice.suggestion.placeId, hospital.placeId);

  const shops = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mhishi Shops Mufakose' },
    addressNow: () => 'Mhishi Shops Mufakose',
    search: async () => [medical],
    resolve: async () => point,
    textSearch: async () => ({ places: [medical], complete: true }),
    geocode: async () => null,
  });
  assert.equal(shops.status, 'failed');

  const missing = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'KwaMazai Mufakose' },
    addressNow: () => 'KwaMazai Mufakose',
    search: async () => [],
    resolve: async () => point,
    textSearch: async () => ({ places: [mufakose1], complete: true }),
    geocode: async () => null,
  });
  assert.equal(missing.status, 'failed');

  const triangle = selectManualGeocode([{
    latitude: -21.0061038,
    longitude: 31.4573018,
    locationType: 'GEOMETRIC_CENTER',
    partialMatch: false,
    formattedAddress: 'Triangle, Zimbabwe',
    types: schoolTypes,
    north: -21.0060,
    south: -21.0062,
    east: 31.4574,
    west: 31.4572,
  }], 'Mufakose High School');
  assert.equal(triangle, null);
  assert.equal(selectManualGeocode([{ latitude: -17.8600963, longitude: 30.9245216, locationType: 'APPROXIMATE', partialMatch: true, formattedAddress: 'Mufakose, Harare, Zimbabwe', types: ['sublocality', 'political'] }], 'KwaMazai Mufakose'), null);

  const timedOut = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose High 1 School' },
    addressNow: () => 'Mufakose High 1 School',
    search: async () => [],
    resolve: async () => point,
    textSearch: async () => { throw new Error('quota'); },
    geocode: async () => null,
  });
  assert.equal(timedOut.status, 'failed');

  let concurrentSearches = 0;
  const gate = { current: null };
  const first = resolveTypedAddressOnce(gate, {
    stop: { ...emptyStop(), address: 'Mufakose High 1 School' },
    addressNow: () => 'Mufakose High 1 School',
    search: async () => [],
    resolve: async () => point,
    textSearch: async () => { concurrentSearches += 1; return { places: [mufakose1], complete: true }; },
    geocode: async () => null,
  });
  const second = resolveTypedAddressOnce(gate, {
    stop: { ...emptyStop(), address: 'Mufakose High 1 School' },
    addressNow: () => 'Mufakose High 1 School',
    search: async () => [],
    resolve: async () => point,
    textSearch: async () => { concurrentSearches += 1; return { places: [mufakose2], complete: true }; },
    geocode: async () => null,
  });
  const [saved, dropoff] = await Promise.all([first, second]);
  assert.equal(concurrentSearches, 1);
  assert.equal(saved.status, 'ready');
  assert.equal(dropoff.status, 'ready');
  if (saved.status === 'ready' && dropoff.status === 'ready') {
    assert.equal(saved.stop.placeId, dropoff.stop.placeId);
    assert.equal(saved.stop.address, 'Mufakose 1');
  }

  let hiddenGeocodes = 0;
  const hidden = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose High 1 School' },
    addressNow: () => 'Mufakose High 1 School',
    search: async () => [],
    resolve: async () => point,
    textSearch: async () => ({ places: [mufakose1], complete: false }),
    geocode: async () => { hiddenGeocodes += 1; return { latitude: '-21.0061038', longitude: '31.4573018' }; },
  });
  assert.equal(hidden.status, 'failed');
  assert.equal(hiddenGeocodes, 0);

  const foreign = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose High 1 School' },
    addressNow: () => 'Mufakose High 1 School',
    search: async () => [],
    resolve: async () => point,
    textSearch: async () => ({ places: [{ ...mufakose1, latitude: '52.3731000', longitude: '4.8922000' }], complete: true }),
    geocode: async () => null,
  });
  assert.equal(foreign.status, 'ready');
  if (foreign.status === 'ready') assert.equal(foreign.stop.latitude, '52.3731000');

  let ambiguousSearches = 0;
  let ambiguousGeocodes = 0;
  const knownAmbiguity = await resolveTypedAddress({
    stop: { ...emptyStop(), address: 'Mufakose High School' },
    addressNow: () => 'Mufakose High School',
    search: async () => [mufakose1, mufakose2],
    resolve: async () => point,
    textSearch: async () => { ambiguousSearches += 1; return { places: [mufakose1], complete: true }; },
    geocode: async () => { ambiguousGeocodes += 1; return { latitude: '-17.8733577', longitude: '30.9299016' }; },
  });
  assert.equal(knownAmbiguity.status, 'failed');
  assert.equal(ambiguousSearches, 0);
  assert.equal(ambiguousGeocodes, 0);

  let changed = 'Mufakose High 1 School';
  const staleSearch = await resolveTypedAddress({
    stop: { ...emptyStop(), address: changed },
    addressNow: () => changed,
    search: async () => [],
    resolve: async () => point,
    textSearch: async () => { changed = 'Somewhere else'; return { places: [mufakose1], complete: true }; },
    geocode: async () => ({ latitude: '-17.8733577', longitude: '30.9299016' }),
  });
  assert.equal(staleSearch.status, 'stale');
});

test('a failed reverse geocode keeps the GPS point and editing clears it', () => {
  const located = applyGpsLocation({ ...emptyStop(), landmark: 'Blue gate' }, { latitude: '-17.8292000', longitude: '31.0522000' }, null);
  assert.equal(located.address, CURRENT_LOCATION_LABEL);
  assert.equal(located.latitude, '-17.8292000');
  assert.equal(located.longitude, '31.0522000');
  assert.equal(located.landmark, 'Blue gate');
  assert.equal(located.placeId, null);
  assert.equal(hasSelectedCoordinates(located), true);
  const named = applyGpsLocation(emptyStop(), { latitude: '-17.8292000', longitude: '31.0522000' }, { display: '12 Samora Machel', fullAddress: '12 Samora Machel, Harare' });
  assert.equal(named.address, '12 Samora Machel');
  assert.equal(named.resolvedAddress, '12 Samora Machel, Harare');
  const cleared = clearStopLocation('Jason Moyo');
  assert.equal(cleared.address, 'Jason Moyo');
  assert.equal(cleared.latitude, '');
  assert.equal(cleared.longitude, '');
  assert.equal(cleared.placeId, null);
  assert.equal(cleared.coordinateSource, null);
  assert.equal(placeSelectionStillCurrent(1, 1, '12 Samora', '12 Samora'), true);
  assert.equal(placeSelectionStillCurrent(1, 2, '12 Samora', '12 Samora'), false);
  assert.equal(placeSelectionStillCurrent(1, 1, '12 Samora', 'Jason Moyo'), false);
});

test('landmark and directions stay on the booked stops', () => {
  const stop = {
    ...emptyStop(),
    address: '12 Samora Machel',
    latitude: '-17.8292000',
    longitude: '31.0522000',
    coordinateSource: 'DEVICE_GEOCODER' as const,
    contactName: 'Tariro Moyo',
    contactPhone: '771234567',
    landmark: 'Blue gate',
    instructions: 'Call at the gate',
  };
  const prepared = prepareBooking({ ...emptyBookingDraft(), pickup: stop, dropoff: { ...stop, latitude: '-17.8310000', longitude: '31.0450000' } });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  assert.equal(prepared.booking.pickup.landmark, 'Blue gate');
  assert.equal(prepared.booking.pickup.instructions, 'Call at the gate');
  assert.equal(prepared.booking.dropoff.landmark, 'Blue gate');
  const body = v2CreateBody(prepared.booking, '4.50');
  assert.equal(body.pickup.landmark, 'Blue gate');
  assert.equal(body.pickup.instructions, 'Call at the gate');
  assert.equal(body.dropoff.landmark, 'Blue gate');
  assert.equal(body.dropoff.instructions, 'Call at the gate');
});

test('parcel selection stays small and offer validation uses the booking limits', () => {
  const selected = selectParcelContent('Food');
  assert.deepEqual(selected, { description: 'Food', size: 'SMALL' });
  const draft = { ...emptyBookingDraft(), ...selected, serviceClass: null };
  assert.equal(parcelError(draft), 'Choose Urgent or Flexible');
  assert.equal(offerFieldText('12.345'), '12.34');
  assert.deepEqual(customerOfferForBooking('4.5'), { offeredPrice: '4.50' });
  assert.equal('error' in customerOfferForBooking('0'), true);
  assert.equal('error' in customerOfferForBooking('1000.01'), true);
});

test('a quote stays valid only for the same pickup, drop-off, and service class', () => {
  const quote = readDeliveryQuote({
    distanceMeters: 1200,
    pricingVersion: 3,
    currency: 'USD',
    suggestedPrice: '4.50',
    serviceClass: 'FLEXIBLE',
  });
  const first = quoteIdentity('-17.8,31|-17.9,31.1', 'FLEXIBLE');
  const moved = quoteIdentity('-17.7,31|-17.9,31.1', 'FLEXIBLE');
  assert.notEqual(first, moved);
  assert.equal(quotesMatch(quote, { ...quote, suggestedPrice: '5.00' }), false);
  const kept = nextCustomerOffer({ current: '6.00', edited: true, previousPinKey: first, pinKey: first, suggestedPrice: '4.50' });
  assert.equal(kept.text, '6.00');
  const reset = nextCustomerOffer({ current: '6.00', edited: true, previousPinKey: first, pinKey: moved, suggestedPrice: '5.00' });
  assert.equal(reset.text, '5.00');
  assert.equal(reset.edited, false);
});

test('a changed price requires another confirmation and the same body reuses its key', () => {
  const shown = readDeliveryQuote({ distanceMeters: 800, pricingVersion: 2, currency: 'USD', suggestedPrice: '3.00', serviceClass: 'EXPRESS' });
  const fresh = { ...shown, suggestedPrice: '3.40', pricingVersion: 4 };
  const decision = confirmQuoteDecision({ shown, fresh, shownIdentity: 'pin|EXPRESS', identity: 'pin|EXPRESS', offerText: '3.00' });
  assert.deepEqual(decision, { action: 'review', message: 'The price changed. Review it and confirm.' });
  const store = memoryAttemptStore();
  const body = JSON.stringify({ offeredPrice: '3.00' });
  const first = bookingKeyFor(store, body, () => 'key-1');
  const retry = bookingKeyFor(store, body, () => 'key-2');
  assert.equal(first, 'key-1');
  assert.equal(retry, 'key-1');
  clearBookingAttempt(store);
  assert.equal(bookingKeyFor(store, body, () => 'key-3'), 'key-3');
  assert.equal(bookingKeyFor(store, JSON.stringify({ offeredPrice: '4.00' }), () => 'key-4'), 'key-4');
  const saved = new Map<string, string>();
  const firstVisit = persistentAttemptStore(mapStorage(saved), 'customer_delivery_create_v1');
  assert.equal(bookingKeyFor(firstVisit, body, () => 'kept'), 'kept');
  const restarted = persistentAttemptStore(mapStorage(saved), 'customer_delivery_create_v1');
  assert.equal(bookingKeyFor(restarted, body, () => 'other'), 'kept');
  assert.equal(bookingKeyFor(restarted, JSON.stringify({ offeredPrice: '9.00' }), () => 'fresh'), 'fresh');
  clearBookingAttempt(restarted);
  assert.equal(saved.has('customer_delivery_create_v1'), false);
});

test('one tab cannot confirm twice while a booking is being created', async () => {
  assert.equal(canStartBookingSubmit(true, 'create'), false);
  const saved = new Map<string, string>();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const keys: string[] = [];
  const input = bookingInput(saved, () => 'key-1');
  const first = runCustomerBooking({
    ...input,
    send: async (key) => {
      keys.push(key);
      await gate;
      return 'delivery-1';
    },
  });
  const second = runCustomerBooking({ ...input, createKey: () => 'key-2', send: async (key) => { keys.push(key); return 'delivery-2'; } });
  release();
  const [created, resumed] = await Promise.all([first, second]);
  assert.deepEqual(created, { action: 'created', deliveryId: 'delivery-1' });
  assert.deepEqual(resumed, { action: 'resume', deliveryId: 'delivery-1' });
  assert.deepEqual(keys, ['key-1']);
});

test('two tabs share one key and the second tab keeps the first delivery', async () => {
  const saved = new Map<string, string>();
  const input = bookingInput(saved, () => 'shared-key');
  const created = await runCustomerBooking({ ...input, send: async () => 'delivery-1' });
  assert.deepEqual(created, { action: 'created', deliveryId: 'delivery-1' });
  const otherTab = await runCustomerBooking({
    ...input,
    memory: new Map(),
    createKey: () => 'new-key',
    send: async () => 'delivery-2',
  });
  assert.deepEqual(otherTab, { action: 'resume', deliveryId: 'delivery-1' });
  assert.equal(saved.get('attempt')?.includes('new-key'), false);
});

test('a lost booking response keeps the key and a timeout retries it', async () => {
  const saved = new Map<string, string>();
  const input = bookingInput(saved, () => 'kept-key');
  const lost = await runCustomerBooking({
    ...input,
    send: async () => { throw new Error('The request timed out. Check your connection and try again.'); },
  });
  assert.equal(lost.action, 'failed');
  assert.equal(bookingOutcomeUncertain(lost.action === 'failed' ? lost.error : null), true);
  const keys: string[] = [];
  const retried = await runCustomerBooking({
    ...input,
    createKey: () => 'replacement',
    send: async (key) => { keys.push(key); return 'delivery-9'; },
  });
  assert.deepEqual(keys, ['kept-key']);
  assert.deepEqual(retried, { action: 'created', deliveryId: 'delivery-9' });
});

test('a closed tab leaves the saved key for the next confirmation', async () => {
  const saved = new Map<string, string>();
  saved.set('attempt', JSON.stringify({ fingerprint: 'same-trip', key: 'orphan-key' }));
  const keys: string[] = [];
  const continued = await runCustomerBooking({
    ...bookingInput(saved, () => 'fresh-key'),
    memory: new Map(),
    send: async (key) => { keys.push(key); return 'delivery-4'; },
  });
  assert.deepEqual(keys, ['orphan-key']);
  assert.equal(continued.action, 'created');
});

test('a booking request is not sent before its idempotency key is stored', async () => {
  const saved = new Map<string, string>();
  let storedBeforeSend = false;
  const created = await runCustomerBooking({
    ...bookingInput(saved, () => 'stored-key'),
    send: async (key) => {
      storedBeforeSend = (saved.get('attempt') ?? '').includes(`"key":"${key}"`);
      return 'delivery-stored';
    },
  });
  assert.equal(storedBeforeSend, true);
  assert.equal(created.action, 'created');
  let sends = 0;
  const full = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => {},
  };
  const blocked = await runCustomerBooking({
    ...bookingInput(new Map(), () => 'unstored-key'),
    storage: full,
    send: async () => { sends += 1; return 'delivery-unstored'; },
  });
  assert.equal(sends, 0);
  assert.deepEqual(blocked, { action: 'blocked', message: BOOKING_STORAGE_UNAVAILABLE });
});

test('unavailable or full storage does not start an unremembered booking', async () => {
  const blocked = await runCustomerBooking({
    ...bookingInput(new Map(), () => 'key-1'),
    storage: null,
    send: async () => 'delivery-1',
  });
  assert.deepEqual(blocked, { action: 'blocked', message: BOOKING_STORAGE_UNAVAILABLE });
  let writes = 0;
  const full = {
    getItem: () => null,
    setItem: () => { writes += 1; throw new Error('QuotaExceededError'); },
    removeItem: () => {},
  };
  const fullResult = await runCustomerBooking({
    ...bookingInput(new Map(), () => 'key-2'),
    storage: full,
    send: async () => 'delivery-2',
  });
  assert.equal(writes, 1);
  assert.deepEqual(fullResult, { action: 'blocked', message: BOOKING_STORAGE_UNAVAILABLE });
  const unlocked = await runCustomerBooking({
    ...bookingInput(new Map(), () => 'key-3'),
    lock: null,
    send: async () => 'delivery-3',
  });
  assert.equal(BOOKING_LOCK_UNAVAILABLE, 'This phone cannot complete the booking securely. Update it and try again.');
  assert.deepEqual(unlocked, { action: 'blocked', message: BOOKING_LOCK_UNAVAILABLE });
});

test('an uncertain booking is not replaced for another trip or another account', async () => {
  const saved = new Map<string, string>();
  const input = bookingInput(saved, () => 'pending-key');
  await runCustomerBooking({
    ...input,
    send: async () => { throw new Error('Network request failed. Check your connection and try again.'); },
  });
  const changed = await runCustomerBooking({
    ...input,
    fingerprint: 'different-trip',
    createKey: () => 'other-key',
    send: async () => 'delivery-2',
  });
  assert.deepEqual(changed, { action: 'blocked', message: BOOKING_UNFINISHED });
  const otherAccount = await runCustomerBooking({
    ...input,
    accountId: 'account-b',
    storageKey: 'attempt-b',
    memory: new Map(),
    createKey: () => 'account-b-key',
    send: async (key) => key,
  });
  assert.deepEqual(otherAccount, { action: 'created', deliveryId: 'account-b-key' });
  assert.equal(bookingLockName('account-a') === bookingLockName('account-b'), false);
});

test('a later identical booking can be created after the first result is no longer held', async () => {
  const saved = new Map<string, string>();
  const input = bookingInput(saved, () => 'first-key');
  await runCustomerBooking({ ...input, send: async () => 'delivery-1' });
  const again = await runCustomerBooking({
    ...input,
    now: input.now + BOOKING_RESULT_HOLD_MS,
    memory: new Map(),
    createKey: () => 'second-key',
    send: async (key) => key,
  });
  assert.deepEqual(again, { action: 'created', deliveryId: 'second-key' });
});

test('an ambiguous conflict keeps the key and a resolved conflict can start again', async () => {
  const saved = new Map<string, string>();
  const input = bookingInput(saved, () => 'first-key');
  const conflict = await runCustomerBooking({
    ...input,
    send: async () => { throw Object.assign(new Error('This idempotency key was already used'), { status: 409 }); },
  });
  assert.equal(conflict.action, 'failed');
  assert.equal(bookingOutcomeUncertain(conflict.action === 'failed' ? conflict.error : null), true);
  assert.equal(bookingAttemptRejected(conflict.action === 'failed' ? conflict.error : null), false);
  const blocked = await runCustomerBooking({
    ...input,
    fingerprint: 'different-trip',
    createKey: () => 'different-key',
    send: async () => 'delivery-2',
  });
  assert.deepEqual(blocked, { action: 'blocked', message: BOOKING_UNFINISHED });
  const keys: string[] = [];
  const retried = await runCustomerBooking({
    ...input,
    createKey: () => 'replacement',
    send: async (key) => { keys.push(key); return 'delivery-1'; },
  });
  assert.deepEqual(keys, ['first-key']);
  assert.equal(retried.action, 'created');

  const ambiguous = new Map<string, string>();
  const lost = bookingInput(ambiguous, () => 'lost-key');
  const invalid = await runCustomerBooking({
    ...lost,
    send: async () => { throw Object.assign(new Error('Invalid response from server (200).'), { status: 200 }); },
  });
  assert.equal(bookingOutcomeUncertain(invalid.action === 'failed' ? invalid.error : null), true);
  const serverError = await runCustomerBooking({
    ...lost,
    fingerprint: 'different-trip',
    memory: new Map(),
    createKey: () => 'server-key',
    send: async () => 'delivery-3',
  });
  assert.deepEqual(serverError, { action: 'blocked', message: BOOKING_UNFINISHED });

  const cooldownSaved = new Map<string, string>();
  const cooldown = bookingInput(cooldownSaved, () => 'cooldown-key');
  const resolved = await runCustomerBooking({
    ...cooldown,
    send: async () => { throw Object.assign(new Error('ROUTE_COOLDOWN_UNTIL 2026-11-29T20:00:00.000Z'), { status: 409 }); },
  });
  assert.equal(bookingAttemptRejected(resolved.action === 'failed' ? resolved.error : null), true);
  assert.equal(cooldownSaved.has('attempt'), false);
  const afterCooldown = await runCustomerBooking({
    ...cooldown,
    memory: new Map(),
    createKey: () => 'after-cooldown',
    send: async (key) => key,
  });
  assert.deepEqual(afterCooldown, { action: 'created', deliveryId: 'after-cooldown' });
});

test('a queued booking does not run after logout or an account switch', async () => {
  const saved = new Map<string, string>();
  let account: string | null = 'account-a';
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const keys: string[] = [];
  let entered: () => void = () => {};
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const input = bookingInput(saved, () => 'key-1');
  const first = runCustomerBooking({
    ...input,
    activeAccount: () => account,
    send: async (key) => {
      keys.push(key);
      entered();
      await gate;
      return 'delivery-1';
    },
  });
  const queued = runCustomerBooking({
    ...input,
    activeAccount: () => account,
    createKey: () => 'key-2',
    send: async (key) => { keys.push(key); return 'delivery-2'; },
  });
  await started;
  account = null;
  release();
  const [created, stopped] = await Promise.all([first, queued]);
  assert.equal(created.action, 'cancelled');
  assert.equal(stopped.action, 'cancelled');
  assert.deepEqual(keys, ['key-1']);
  account = 'account-b';
  const switched = await runCustomerBooking({
    ...input,
    activeAccount: () => account,
    createKey: () => 'key-3',
    send: async (key) => { keys.push(key); return key; },
  });
  assert.equal(switched.action, 'cancelled');
  assert.deepEqual(keys, ['key-1']);
  assert.equal(saved.get('attempt')?.includes('delivery-1'), true);
});

test('confirmation cannot start twice and eligibility must be explicit', () => {
  assert.equal(canStartBookingSubmit(false, null), true);
  assert.equal(canStartBookingSubmit(true, null), false);
  assert.equal(canStartBookingSubmit(false, 'create'), false);
  assert.equal(bookingBackAction('destination', 'quote'), 'blocked');
  assert.equal(bookingBackAction('pickup', null), 'exit');
  assert.equal(bookingBackAction('parcel', null), 'previous');
  assert.equal(bookingMode(null), 'unknown');
  assert.equal(bookingMode(false), 'unavailable');
  assert.equal(bookingMode(true), 'v2');
  assert.equal(bookingNavigationDelay(false), 380);
  assert.equal(bookingNavigationDelay(true), 0);
  assert.equal(bookingSuccessPath('delivery 1'), '/deliveries/delivery%201');
});

function bookingNavigationHarness(hasHold: boolean) {
  let pop: (() => void) | undefined;
  let fallback: (() => void) | undefined;
  const calls: string[] = [];
  const cleanup = finishBookingNavigation({
    hasHold,
    back: () => { calls.push('back'); },
    onPop: (callback) => { pop = callback; return () => { pop = undefined; }; },
    scheduleFallback: (callback) => { fallback = callback; return () => { fallback = undefined; }; },
    replace: () => { calls.push(bookingSuccessPath('delivery 1')); },
  });
  return { calls, cleanup, pop: () => pop?.(), fallback: () => fallback?.() };
}

test('booking success directly replaces the wizard with its delivery when there is no history hold', () => {
  const nav = bookingNavigationHarness(false);
  assert.deepEqual(nav.calls, ['/deliveries/delivery%201']);
});

test('booking success removes the temporary history hold and opens the delivery once', () => {
  const nav = bookingNavigationHarness(true);
  assert.deepEqual(nav.calls, ['back']);
  nav.pop();
  nav.fallback();
  nav.pop();
  assert.deepEqual(nav.calls, ['back', '/deliveries/delivery%201']);
});

test('booking success opens the delivery when the browser does not deliver popstate', () => {
  const nav = bookingNavigationHarness(true);
  nav.fallback();
  nav.pop();
  assert.deepEqual(nav.calls, ['back', '/deliveries/delivery%201']);
});

test('leaving the booking cancels pending success navigation', () => {
  const nav = bookingNavigationHarness(true);
  nav.cleanup();
  nav.pop();
  nav.fallback();
  assert.deepEqual(nav.calls, ['back']);
});

test('drop-off selection stays on drop-off and keeps both addresses', () => {
  const pickup = { ...emptyStop(), address: 'Parklaan 45', latitude: '52.3700', longitude: '4.8900', coordinateSource: 'GOOGLE_PLACES' as const };
  let draft = replaceBookingStop(emptyBookingDraft(), 'pickup', pickup);
  let step = nextBookingStep('pickup');
  assert.equal(step, 'destination');
  const dropoff = { address: 'Damrak 1', latitude: '52.3731', longitude: '4.8922', coordinateSource: 'GOOGLE_PLACES' as const };
  dismissAddressSuggestionHistory();
  const closedSuggestions = bookingPopResult(step, null, consumeAddressSuggestionHistory());
  assert.equal(closedSuggestions.step, 'destination');
  assert.equal(closedSuggestions.restoreHistory, false);
  step = closedSuggestions.step;
  draft = replaceBookingStop(draft, 'dropoff', dropoff);
  assert.equal(draft.pickup.address, 'Parklaan 45');
  assert.equal(draft.pickup.latitude, '52.3700');
  assert.equal(draft.pickup.longitude, '4.8900');
  assert.equal(draft.dropoff.address, 'Damrak 1');
  assert.equal(draft.dropoff.latitude, '52.3731');
  assert.equal(draft.dropoff.longitude, '4.8922');
  assert.equal(bookingStepAfterAddressResult(step), 'destination');
  const manualBack = bookingPopResult(step, null, false);
  assert.equal(manualBack.step, 'pickup');
  assert.equal(manualBack.restoreHistory, true);
  assert.equal(replaceBookingStop(draft, 'dropoff', dropoff).pickup.latitude, '52.3700');
  step = nextBookingStep(manualBack.step);
  assert.equal(step, 'destination');
  assert.equal(draft.dropoff.longitude, '4.8922');
  assert.equal(bookingPopResult('destination', 'locate', false).step, 'destination');
  assert.equal(bookingStepAfterAddressResult('destination'), 'destination');
});

test('pickup autofill accepts a granted, fresh, accurate fix in any country', () => {
  const now = 1_000_000;
  const allowed = pickupAutofillFix({
    permission: 'granted',
    latitude: -17.8292,
    longitude: 31.0522,
    accuracyMetres: 20,
    capturedAt: now - 1000,
    now,
  });
  assert.ok(allowed);
  assert.equal(pickupAutofillFix({ permission: 'prompt', latitude: -17.8292, longitude: 31.0522, accuracyMetres: 20, capturedAt: now, now }), null);
  const netherlands = pickupAutofillFix({ permission: 'granted', latitude: 52.3, longitude: 4.9, accuracyMetres: 10, capturedAt: now, now });
  assert.equal(netherlands?.latitude, '52.3');
  assert.equal(netherlands?.longitude, '4.9');
  const coarse = pickupAutofillFix({ permission: 'granted', latitude: 52.37, longitude: 4.89, accuracyMetres: null, capturedAt: now - 45_000, now });
  assert.equal(coarse, null);
  assert.equal(pickupAutofillRejection({ permission: 'granted', latitude: 52.37, longitude: 4.89, accuracyMetres: null, capturedAt: now - 45_000, now }), 'inaccurate');
  assert.equal(pickupAutofillRejection({ permission: 'granted', latitude: 52.37, longitude: 4.89, accuracyMetres: 120, capturedAt: now, now }), 'inaccurate');
  assert.ok(pickupAutofillFix({ permission: 'granted', latitude: 52.37, longitude: 4.89, accuracyMetres: EXACT_CUSTOMER_ACCURACY_METRES, capturedAt: now, now }));
  assert.equal(pickupAutofillFix({ permission: 'granted', latitude: 52.37, longitude: 4.89, accuracyMetres: 40, capturedAt: now - 121_000, now }), null);
  assert.equal(pickupAutofillRejection({ permission: 'granted', latitude: 52.37, longitude: 4.89, accuracyMetres: 40, capturedAt: now - 121_000, now }), 'stale-location');
  assert.equal(pickupAutofillRejection({ permission: 'granted', latitude: 52.37, longitude: 4.89, accuracyMetres: -1, capturedAt: now, now }), 'invalid-accuracy');
  const numbered = readReverseGeocode([
    { formatted_address: 'Hurungwe Crescent, Harare', address_components: [{ long_name: 'Hurungwe Crescent', types: ['route'] }] },
    { formatted_address: '1Z Chiremba Crescent, Harare', address_components: [{ long_name: '1Z', types: ['street_number'] }, { long_name: 'Chiremba Crescent', types: ['route'] }] },
    { formatted_address: '18/53 Hurungwe Crescent, Harare', address_components: [{ long_name: 'Hurungwe Crescent', types: ['route'] }] },
  ]);
  assert.match(numbered?.display ?? '', /18\/53 Hurungwe Crescent/);
  assert.equal(pickupLocateDiagnostic('geocode-failed:REQUEST_DENIED'), 'geocode-failed:REQUEST_DENIED');
  assert.equal(pickupLocateDiagnostic('52.3700,4.8900'), 'unknown');
  assert.equal(pickupLocateDiagnostic('stale-location'), 'stale-location');
  const parsed = readReverseGeocodeBody({ status: 'OK', results: [{ formatted_address: 'Damrak 1, Amsterdam', address_components: [{ long_name: 'Damrak', types: ['route'] }], geometry: { location: { lat: 1, lng: 2 } } }] });
  assert.equal(parsed.results[0]?.formatted_address, 'Damrak 1, Amsterdam');
  assert.equal('geometry' in parsed.results[0], false);
  assert.equal(geolocationFailure(1), 'denied');
  assert.equal(geolocationFailure(3), 'timeout');
  assert.equal(geolocationFailure(2), 'unavailable');
  assert.equal(canRetryLocation('timeout'), true);
  assert.equal(canRetryLocation('denied'), false);
  assert.equal(reverseGeocodeOutcome('OK', [{ formatted_address: 'Damrak 1, Amsterdam, Netherlands', address_components: [{ long_name: 'Damrak', types: ['route'] }, { long_name: 'Amsterdam', types: ['locality'] }, { long_name: 'Netherlands', types: ['country'] }] }]).ok, true);
  assert.equal(reverseGeocodeOutcome('REQUEST_DENIED', null).ok, false);
  assert.equal(reverseGeocodeOutcome('OK', []).ok, false);
  const deniedBody = { status: 'REQUEST_DENIED', results: [] };
  const denied = reverseGeocodeOutcome(readReverseGeocodeBody(deniedBody).status, readReverseGeocodeBody(deniedBody).results);
  assert.equal(denied.ok, false);
  assert.equal(JSON.stringify(deniedBody).length, 40);
  const acceptedBody = {
    status: 'OK',
    results: [{
      formatted_address: 'Damrak 1, Amsterdam, Netherlands',
      address_components: [
        { long_name: '1', short_name: '1', types: ['street_number'] },
        { long_name: 'Damrak', short_name: 'Damrak', types: ['route'] },
        { long_name: 'Amsterdam', short_name: 'Amsterdam', types: ['locality'] },
        { long_name: 'Netherlands', short_name: 'NL', types: ['country'] },
      ],
    }],
  };
  const acceptedRead = readReverseGeocodeBody(acceptedBody);
  const accepted = reverseGeocodeOutcome(acceptedRead.status, acceptedRead.results);
  assert.equal(accepted.ok, true);
  if (accepted.ok) {
    const decision = decideAddressAutofill(false, accepted.address);
    assert.equal(decision.status, 'apply');
    assert.equal(decision.display.length > 0, true);
    assert.equal(decideAddressAutofill(true, accepted.address).status, 'ignore');
  }
  assert.equal(pickupAutofillFix({ permission: 'denied', latitude: 52.3, longitude: 4.9, accuracyMetres: 10, capturedAt: now, now }), null);
  assert.equal(pickupAutofillFix({ permission: 'granted', latitude: 91, longitude: 4.9, accuracyMetres: 10, capturedAt: now, now }), null);
  const address = readGeocodedAddress([
    { long_name: '12', types: ['street_number'] },
    { long_name: 'Samora Machel Avenue', types: ['route'] },
    { long_name: 'Harare', types: ['locality'] },
    { long_name: 'Zimbabwe', short_name: 'ZW', types: ['country'] },
  ]);
  assert.equal(address?.display, '12 Samora Machel Avenue');
  assert.equal(address?.needsStreet, false);
  const dutch = readGeocodedAddress([
    { long_name: '1', types: ['street_number'] },
    { long_name: 'Damrak', types: ['route'] },
    { long_name: 'Amsterdam', types: ['locality'] },
    { long_name: 'Netherlands', short_name: 'NL', types: ['country'] },
  ], 'Damrak 1, Amsterdam, Netherlands');
  assert.equal(dutch?.display, '1 Damrak, Amsterdam');
  const applied = decideAddressAutofill(false, dutch);
  assert.equal(applied.status, 'apply');
  assert.equal(applied.display, '1 Damrak, Amsterdam');
  assert.equal(decideAddressAutofill(true, dutch).status, 'ignore');
  const fromFormatted = readReverseGeocode([
    { address_components: [{ long_name: 'Amsterdam', types: ['locality'] }, { long_name: 'Netherlands', types: ['country'] }], formatted_address: 'Amsterdam, Netherlands' },
    { address_components: [{ long_name: 'Damrak', types: ['route'] }, { long_name: 'Amsterdam', types: ['locality'] }, { long_name: 'Netherlands', types: ['country'] }], formatted_address: 'Damrak, Amsterdam, Netherlands' },
  ]);
  assert.equal(fromFormatted?.display, 'Damrak, Amsterdam');
  assert.equal(readReverseGeocode(null), null);
  assert.equal(decideAddressAutofill(false, null).status, 'ignore');
});

test('the create body carries the resolved stop and offer', () => {
  const stop = applyResolvedStop({ ...emptyStop(), address: '12 Samora', contactName: 'Tariro', contactPhone: '771234567' }, {
    label: '12 Samora Machel, Harare',
    latitude: '-17.8292000',
    longitude: '31.0522000',
    provider: 'google_places',
    placeId: 'place-1',
    precision: 'exact',
  });
  const draft = emptyBookingDraft();
  draft.pickup = stop;
  draft.dropoff = { ...stop, placeId: 'place-2' };
  const prepared = prepareBooking(draft);
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  const body = v2CreateBody(prepared.booking, '4.50');
  assert.equal(body.offeredPrice, '4.50');
  assert.equal(body.serviceClass, 'FLEXIBLE');
  assert.equal(body.paymentMethod, 'CASH');
  assert.equal(body.pickup.contactPhone, '+263771234567');
  assert.equal(body.currency, 'USD');
});

test('booking another rider prefills a new draft and does not reuse the cancelled delivery', () => {
  const draft = bookingDraftFromDelivery({
    pickupAddress: '12 Samora Machel Avenue',
    pickupLatitude: -17.8292,
    pickupLongitude: 31.0522,
    senderName: 'Sender',
    pickupContactPhone: '+263771111111',
    pickupLandmark: null,
    pickupInstructions: 'Call on arrival',
    dropoffAddress: '4 Jason Moyo Street',
    dropoffLatitude: -17.831,
    dropoffLongitude: 31.045,
    recipientName: 'Recipient',
    recipientPhone: '+263772222222',
    dropoffLandmark: null,
    dropoffInstructions: null,
    parcelDescription: 'Documents',
    parcelSize: 'MEDIUM',
    parcelInstructions: 'Keep dry',
    paymentMethod: 'CASH',
    serviceClass: 'EXPRESS',
  });
  assert.equal(JSON.stringify(draft).includes('delivery-9'), false);
  assert.equal(draft.pickup.address, '12 Samora Machel Avenue');
  assert.equal(draft.pickup.latitude, '-17.8292');
  assert.equal(draft.pickup.contactPhone, '+263771111111');
  assert.equal(draft.dropoff.contactName, 'Recipient');
  assert.equal(draft.dropoff.contactPhone, '+263772222222');
  assert.equal(draft.description, 'Documents');
  assert.equal(draft.size, 'MEDIUM');
  assert.equal(draft.serviceClass, 'EXPRESS');
  const restored = bookingDraftFromLocation({ rebook: draft });
  const prepared = prepareBooking(restored);
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  const body = v2CreateBody(prepared.booking, '4.50');
  assert.equal('id' in body, false);
  assert.equal(body.pickup.address, '12 Samora Machel Avenue');
  assert.equal(body.dropoff.contactName, 'Recipient');
  assert.equal(body.parcel.size, 'MEDIUM');
  assert.equal(body.currency, 'USD');
  const zig = bookingDraftFromDelivery({
    pickupAddress: '12 Samora Machel Avenue',
    pickupLatitude: -17.8292,
    pickupLongitude: 31.0522,
    senderName: 'Sender',
    pickupContactPhone: '+263771111111',
    pickupLandmark: null,
    pickupInstructions: null,
    dropoffAddress: '4 Jason Moyo Street',
    dropoffLatitude: -17.831,
    dropoffLongitude: 31.045,
    recipientName: 'Recipient',
    recipientPhone: '+263772222222',
    dropoffLandmark: null,
    dropoffInstructions: null,
    parcelDescription: 'Parcel',
    parcelSize: 'SMALL',
    parcelInstructions: null,
    paymentMethod: 'ECOCASH',
    serviceClass: 'FLEXIBLE',
    currency: 'ZWG',
  });
  assert.equal(zig.currency, 'ZWG');
  const zigPrepared = prepareBooking(zig);
  assert.equal(zigPrepared.ok, true);
  if (!zigPrepared.ok) return;
  assert.equal(zigPrepared.booking.currency, 'ZWG');
  assert.equal(v2CreateBody(zigPrepared.booking, '99.00').currency, 'ZWG');
  assert.notEqual(quoteIdentity(zigPrepared.booking.pinKey, 'FLEXIBLE', 'USD'), quoteIdentity(zigPrepared.booking.pinKey, 'FLEXIBLE', 'ZWG'));
});

test('the booking sheet grows only while the keyboard covers the page', () => {
  assert.equal(keyboardViewportInset(800, 800, 0), 0);
  assert.equal(keyboardViewportInset(800, 470, 0), 330);
  assert.equal(keyboardViewportInset(800, 490, 20), 290);
  assert.equal(keyboardViewportInset(800, 900, 0), 0);
});

test('recovery opens a completed booking and does not send another', async () => {
  const saved = new Map<string, string>();
  const input = recoveryInput(saved);
  saved.set('attempt', JSON.stringify({ fingerprint: 'same-trip', key: 'stored-key', uncertain: true }));
  let sent = 0;
  const recovery = await recoverStoredBooking({
    ...input,
    lookup: async () => ({ state: 'completed', deliveryId: 'delivery-1' }),
    abandon: async () => { throw new Error('abandon was called'); },
  });
  assert.deepEqual(recovery, { action: 'open', deliveryId: 'delivery-1' });
  assert.equal(sent, 0);
  assert.equal(JSON.parse(saved.get('attempt') ?? '').deliveryId, 'delivery-1');
});

test('recovery abandons an absent attempt before clearing it', async () => {
  const saved = new Map<string, string>();
  const input = recoveryInput(saved);
  saved.set('attempt', JSON.stringify({ fingerprint: 'same-trip', key: 'stored-key', uncertain: true }));
  const recovery = await recoverStoredBooking({
    ...input,
    lookup: async () => ({ state: 'absent', deliveryId: null }),
    abandon: async () => ({ state: 'abandoned', deliveryId: null }),
  });
  assert.deepEqual(recovery, { action: 'cleared', message: BOOKING_RECOVERY_CLEARED });
  assert.equal(saved.has('attempt'), false);
});

test('recovery keeps the key when abandonment or status fails', async () => {
  const saved = new Map<string, string>();
  const input = recoveryInput(saved);
  saved.set('attempt', JSON.stringify({ fingerprint: 'same-trip', key: 'stored-key', uncertain: true }));
  const statusFailed = await recoverStoredBooking({
    ...input,
    lookup: async () => { throw new Error('offline'); },
    abandon: async () => ({ state: 'abandoned', deliveryId: null }),
  });
  assert.deepEqual(statusFailed, { action: 'kept', message: BOOKING_RECOVERY_KEPT });
  assert.equal(JSON.parse(saved.get('attempt') ?? '').key, 'stored-key');
  const abandonFailed = await recoverStoredBooking({
    ...input,
    lookup: async () => ({ state: 'absent', deliveryId: null }),
    abandon: async () => { throw new Error('offline'); },
  });
  assert.deepEqual(abandonFailed, { action: 'kept', message: BOOKING_RECOVERY_KEPT });
  assert.equal(saved.has('attempt'), true);
});

test('recovery leaves an in-progress booking in place', async () => {
  const saved = new Map<string, string>();
  const input = recoveryInput(saved);
  saved.set('attempt', JSON.stringify({ fingerprint: 'same-trip', key: 'stored-key', uncertain: true }));
  const recovery = await recoverStoredBooking({
    ...input,
    lookup: async () => ({ state: 'in_progress', deliveryId: null }),
    abandon: async () => { throw new Error('abandon was called'); },
  });
  assert.deepEqual(recovery, { action: 'in_progress', message: BOOKING_RECOVERY_IN_PROGRESS });
  assert.equal(JSON.parse(saved.get('attempt') ?? '').key, 'stored-key');
});

test('recovery ignores a stale response after the account or key changes', async () => {
  const saved = new Map<string, string>();
  const input = recoveryInput(saved);
  saved.set('attempt', JSON.stringify({ fingerprint: 'same-trip', key: 'stored-key', uncertain: true }));
  let account: string | null = 'account-a';
  const recovery = await recoverStoredBooking({
    ...input,
    activeAccount: () => account,
    lookup: async () => {
      account = 'account-b';
      return { state: 'failed', deliveryId: null };
    },
    abandon: async () => ({ state: 'abandoned', deliveryId: null }),
  });
  assert.equal(recovery.action, 'kept');
  assert.equal(JSON.parse(saved.get('attempt') ?? '').key, 'stored-key');
});

test('concurrent tabs recover one uncertain attempt without sending a booking', async () => {
  const saved = new Map<string, string>();
  const input = recoveryInput(saved);
  saved.set('attempt', JSON.stringify({ fingerprint: 'same-trip', key: 'stored-key', uncertain: true }));
  let abandons = 0;
  const [first, second] = await Promise.all([
    recoverStoredBooking({
      ...input,
      lookup: async () => ({ state: 'absent', deliveryId: null }),
      abandon: async () => { abandons += 1; return { state: 'abandoned', deliveryId: null }; },
    }),
    recoverStoredBooking({
      ...input,
      lookup: async () => ({ state: 'absent', deliveryId: null }),
      abandon: async () => { abandons += 1; return { state: 'abandoned', deliveryId: null }; },
    }),
  ]);
  assert.equal(first.action, 'cleared');
  assert.equal(second.action, 'none');
  assert.equal(abandons, 1);
  assert.equal(saved.has('attempt'), false);
});

test('a terminated booking is recovered from the dispatched key without another delivery', async () => {
  const saved = new Map<string, string>();
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let entered: () => void = () => undefined;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const input = bookingInput(saved, () => 'dispatched-key');
  const hung = runCustomerBooking({
    ...input,
    send: async () => { entered(); await hold; return 'delivery-hung'; },
  });
  await started;
  const persisted = JSON.parse(saved.get('attempt') ?? '{}') as { key?: string; dispatched?: boolean; uncertain?: boolean; deliveryId?: string };
  assert.equal(persisted.key, 'dispatched-key');
  assert.equal(persisted.dispatched, true);
  assert.equal(persisted.uncertain, undefined);
  assert.equal(persisted.deliveryId, undefined);
  const reloaded = new Map<string, string>([['attempt', saved.get('attempt') ?? '']]);
  const blocked = await runCustomerBooking({
    ...bookingInput(reloaded, () => 'replacement-key'),
    fingerprint: 'different-trip',
    lock: serialLock(),
    memory: new Map(),
    send: async () => { throw new Error('a second booking was sent'); },
  });
  assert.deepEqual(blocked, { action: 'blocked', message: BOOKING_UNFINISHED });
  const completed = await recoverStoredBooking({
    ...recoveryInput(reloaded),
    lock: serialLock(),
    memory: new Map(),
    lookup: async () => ({ state: 'completed', deliveryId: 'delivery-finished' }),
    abandon: async () => { throw new Error('completed booking was abandoned'); },
  });
  assert.deepEqual(completed, { action: 'open', deliveryId: 'delivery-finished' });
  const absentSaved = new Map<string, string>([['attempt', JSON.stringify({ fingerprint: 'same-trip', key: 'dispatched-key', dispatched: true })]]);
  const cleared = await recoverStoredBooking({
    ...recoveryInput(absentSaved),
    lookup: async () => ({ state: 'absent', deliveryId: null }),
    abandon: async () => ({ state: 'abandoned', deliveryId: null }),
  });
  assert.deepEqual(cleared, { action: 'cleared', message: BOOKING_RECOVERY_CLEARED });
  assert.equal(absentSaved.has('attempt'), false);
  const next = await runCustomerBooking({
    ...bookingInput(absentSaved, () => 'fresh-key'),
    fingerprint: 'different-trip',
    send: async (key) => key,
  });
  assert.deepEqual(next, { action: 'created', deliveryId: 'fresh-key' });
  release();
  await hung;
});

test('an in-progress booking can be checked and cleared after the server releases it', async () => {
  const saved = new Map<string, string>([['attempt', JSON.stringify({ fingerprint: 'same-trip', key: 'live-key' })]]);
  const waiting = await recoverStoredBooking({
    ...recoveryInput(saved),
    lookup: async () => ({ state: 'in_progress', deliveryId: null }),
    abandon: async () => { throw new Error('live booking was abandoned'); },
  });
  assert.deepEqual(waiting, { action: 'in_progress', message: BOOKING_RECOVERY_IN_PROGRESS });
  assert.equal(JSON.parse(saved.get('attempt') ?? '').key, 'live-key');
  const cleared = await recoverStoredBooking({
    ...recoveryInput(saved),
    lookup: async () => ({ state: 'abandoned', deliveryId: null }),
    abandon: async () => { throw new Error('status already abandoned'); },
  });
  assert.deepEqual(cleared, { action: 'cleared', message: BOOKING_RECOVERY_CLEARED });
  assert.equal(saved.has('attempt'), false);
});

test('Deliveries cannot abandon a booking that another tab is still sending', async () => {
  const saved = new Map<string, string>();
  const lock = serialLock();
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let entered: () => void = () => undefined;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  let abandons = 0;
  const booking = runCustomerBooking({
    ...bookingInput(saved, () => 'tab-key'),
    lock,
    send: async () => { entered(); await hold; return 'delivery-tab'; },
  });
  await started;
  const recovery = recoverStoredBooking({
    ...recoveryInput(saved),
    lock,
    lookup: async () => { throw new Error('recovery ran while the booking lock was held'); },
    abandon: async () => { abandons += 1; return { state: 'abandoned', deliveryId: null }; },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(abandons, 0);
  assert.equal(JSON.parse(saved.get('attempt') ?? '').dispatched, true);
  release();
  const created = await booking;
  const settled = await recovery;
  assert.equal(created.action, 'created');
  assert.equal(settled.action, 'none');
  assert.equal(abandons, 0);
  assert.equal(JSON.parse(saved.get('attempt') ?? '').deliveryId, 'delivery-tab');
});

test('an abandoned booking response clears the stored attempt', async () => {
  const saved = new Map<string, string>();
  const result = await runCustomerBooking({
    ...bookingInput(saved, () => 'same-key'),
    send: async () => {
      throw Object.assign(new Error('This booking attempt was abandoned'), { status: 409 });
    },
  });
  assert.equal(result.action, 'failed');
  assert.equal(bookingAttemptRejected(result.action === 'failed' ? result.error : null), true);
  assert.equal(saved.has('attempt'), false);
});

function recoveryInput(saved: Map<string, string>) {
  return {
    accountId: 'account-a',
    storage: mapStorage(saved),
    lock: serialLock(),
    memory: new Map<string, string>(),
    storageKey: 'attempt',
  };
}

function bookingInput(saved: Map<string, string>, createKey: () => string) {
  return {
    accountId: 'account-a',
    fingerprint: 'same-trip',
    now: 1_000,
    createKey,
    storage: mapStorage(saved),
    lock: serialLock(),
    memory: new Map<string, string>(),
    storageKey: 'attempt',
  };
}

function serialLock(): BookingLock {
  let chain = Promise.resolve();
  return {
    exclusive<T>(_name: string, run: () => Promise<T>): Promise<T> {
      const result = chain.then(run, run);
      chain = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}

test('empty autocomplete still resolves a reliable typed address and rejects substitutes', async () => {
  const netherlands = { ...emptyStop(), address: 'Damrak 1, Amsterdam', landmark: 'Blue gate' };
  const steps: string[] = [];
  const geocoded = await resolveTypedAddress({
    stop: netherlands,
    addressNow: () => netherlands.address,
    search: async () => { steps.push('autocomplete'); return []; },
    resolve: async () => { steps.push('details'); return { label: 'Unused', latitude: '0', longitude: '0' }; },
    textSearch: async () => { steps.push('text'); return { places: [], complete: true }; },
    geocode: async () => { steps.push('geocode'); return { latitude: '52.3731000', longitude: '4.8922000' }; },
  });
  assert.deepEqual(steps, ['autocomplete', 'text', 'geocode']);
  assert.equal(geocoded.status, 'ready');
  if (geocoded.status !== 'ready') return;
  assert.equal(geocoded.stop.latitude, '52.3731000');
  assert.equal(geocoded.stop.longitude, '4.8922000');
  assert.equal(geocoded.stop.coordinateSource, 'DEVICE_GEOCODER');
  assert.equal(geocoded.stop.landmark, 'Blue gate');
  assert.equal(geocoded.stop.address, 'Damrak 1, Amsterdam');

  const zimbabwe = { ...emptyStop(), address: 'Mufakose 1 High School' };
  let geocodes = 0;
  const named = await resolveTypedAddress({
    stop: zimbabwe,
    addressNow: () => zimbabwe.address,
    search: async () => [],
    resolve: async () => { throw new Error('details should not run'); },
    textSearch: async () => ({
      places: [{
        label: 'Mufakose 1 High School, Harare',
        latitude: '-17.8733577',
        longitude: '30.9299016',
        placeId: 'place-mufakose-1',
        types: ['school', 'point_of_interest', 'establishment'],
      }],
      complete: true,
    }),
    geocode: async () => { geocodes += 1; return { latitude: '-17.8000000', longitude: '31.0000000' }; },
  });
  assert.equal(named.status, 'ready');
  assert.equal(geocodes, 0);
  if (named.status !== 'ready') return;
  assert.equal(named.stop.placeId, 'place-mufakose-1');
  assert.equal(named.stop.latitude, '-17.8733577');
  assert.equal(named.stop.coordinateSource, 'GOOGLE_PLACES');

  const missed = await resolveTypedAddress({
    stop: netherlands,
    addressNow: () => netherlands.address,
    search: async () => [],
    resolve: async () => ({ label: 'Nearby shop', latitude: '52.3700000', longitude: '4.8900000' }),
    textSearch: async () => ({ places: [], complete: true }),
    geocode: async () => null,
  });
  assert.equal(missed.status, 'failed');
  assert.equal(ADDRESS_NOT_LOCATED, 'Address not found. Check and try again.');
  assert.equal(selectAutomaticPlace([]).status, 'unresolved');
  assert.equal(acceptSearchResult(1, 2, [{ label: 'Damrak' }]), null);
  assert.equal(cachedAddressSuggestions('Damrak 1', 'Damrak 1', ['Damrak 1, Amsterdam'], false).length, 1);
  assert.equal(cachedAddressSuggestions('Damrak 1', 'Damrak 1', [], false).length, 0);
  assert.equal(cachedAddressSuggestions('Damrak 1', 'Rokin 1', ['Rokin'], false).length, 0);
  assert.equal(cachedAddressSuggestions('Damrak 1', 'Damrak 1', ['Damrak 1, Amsterdam'], true).length, 0);
});

function rooftop(latitude: number, longitude: number) {
  return { latitude, longitude, locationType: 'ROOFTOP' };
}

function interpolated(latitude: number, longitude: number) {
  return { latitude, longitude, locationType: 'RANGE_INTERPOLATED' };
}

function geometricCenter(latitude: number, longitude: number, span: number) {
  return {
    latitude,
    longitude,
    locationType: 'GEOMETRIC_CENTER',
    north: latitude + span,
    south: latitude - span,
    east: longitude + span,
    west: longitude - span,
  };
}

function mapStorage(saved: Map<string, string>) {
  return {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value); },
    removeItem: (key: string) => { saved.delete(key); },
  };
}

 test('selected numbered street survives a street-only place details label', () => {
  const place = { label: 'Mungongoma Road, Mufakose', suburb: 'Mufakose' };
  assert.equal(selectedAddressLabel('66 Mungongoma Road, Mufakose', place), '66 Mungongoma Road, Mufakose');
  assert.equal(selectedAddressLabel('66 Mungongoma Road, Mufakose', { ...place, label: '66 Mungongoma Road, Mufakose' }), '66 Mungongoma Road, Mufakose');
  assert.equal(selectedAddressLabel('Mungongoma Road, Mufakose', place), 'Mungongoma Road, Mufakose');
  assert.equal(selectedAddressLabel('66 Other Road, Mufakose', place), 'Mungongoma Road, Mufakose');
  assert.equal(selectedAddressLabel('66 Mungongoma Road, Mufakose', { ...place, label: '68 Mungongoma Road, Mufakose' }), '68 Mungongoma Road, Mufakose');
});

test('only an enabled development account sends correlated GPS readings and corrections', async () => {
  const saved = ['location'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const events: Record<string, unknown>[] = [];
  const token = async () => 'test';
  try {
    let until = Date.now() + 60000;
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://riders.co.zw' } });
    assert.equal(startGpsTrace(token, until), undefined);
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://dev.riders.co.zw' } });
    replaceFetch(async (url, init) => {
      if (String(url) === '/customers/me') return Response.json({
        id: 'one', name: 'Test Customer', phone: '+31000000000', kind: 'INDIVIDUAL',
        address: 'Example Road', contactName: null, marketplaceEnabled: true, gpsTraceUntil: until,
      });
      if (String(url) === '/customers/me/places/gps-trace') events.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 204 });
    });
    assert.equal(startGpsTrace(token), undefined);
    const trace = (await pendingGpsTrace(token))!;
    assert.ok(trace?.id);
    for (const accuracy of [80, 12]) {
      const fix = { coords: { latitude: 1, longitude: 2, accuracy }, timestamp: 123 } as GeolocationPosition;
      trace.fix('reading', fix);
      if (accuracy === 12) trace.fix('selected', fix);
    }
    const before = { ...emptyStop(), address: '1Z Road', latitude: '1', longitude: '2', contactPhone: 'private' };
    trace.correction(before, { address: '3 Road' });
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.deepEqual(events.map(event => event.stage), ['reading', 'reading', 'selected', 'correction']);
    assert.ok(events.every(event => event.id === trace.id));
    assert.equal(events[2].accuracy, 12);
    assert.equal(events[2].timestamp, 123);
    assert.equal(events[3].previousAddress, '1Z Road');
    assert.equal(events[3].latitude, events[3].previousLatitude);
    assert.equal(JSON.stringify(events).includes('private'), false);
    until = Date.now() - 1;
    assert.equal(startGpsTrace(token, until), undefined);
  } finally {
    replaceFetch(null);
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('GPS observation reports the actual candidate without changing the existing selection', () => {
  for (const order of [['1Z', '3', '14'], ['3', '14', '1Z'], ['14', '1Z', '3']]) {
    const results = ['', ...order].map(number => ({
      formatted_address: (number + ' Example Road').trim(),
      address_components: [{ long_name: 'Example Road', types: ['route'] }],
    }));
    let observed;
    const outcome = reverseGeocodeOutcome('OK', results, value => { observed = value; });
    assert.deepEqual(outcome, reverseGeocodeOutcome('OK', results));
    assert.deepEqual(observed, { index: 1, reason: 'first-number-on-first-route', source: 'formatted_address', number: order[0] });
  }
});

test('a GPS label correction keeps the pin and a chosen place replaces it', async () => {
  const point = { latitude: '-17.8000000', longitude: '31.0000000' };
  const detected = applyGpsLocation(emptyStop(), point, { display: 'Chiremba Crescent', fullAddress: 'Chiremba Crescent, Harare' }, 12);
  const house = gpsLabelCorrection(detected, '3 Chiremba Crescent');
  assert.equal(house?.latitude, point.latitude);
  assert.equal(house?.longitude, point.longitude);
  assert.equal(house?.coordinateSource, 'DEVICE_GEOCODER');
  assert.equal(house?.resolvedAddress, '');
  assert.equal(house?.precision, 'exact');
  const street = gpsLabelCorrection({ ...detected, ...house }, 'Hurungwe Crescent');
  assert.equal(street?.address, 'Hurungwe Crescent');
  assert.equal(street?.latitude, point.latitude);
  const uncertain = applyGpsLocation(emptyStop(), point, { display: 'Chiremba Crescent', fullAddress: 'Chiremba Crescent' }, 80);
  assert.equal(uncertain.precision, 'area');
  assert.equal(uncertain.approximate, true);
  assert.equal(gpsLabelCorrection(uncertain, 'Hurungwe Crescent')?.latitude, point.latitude);
  assert.equal(gpsLabelCorrection(uncertain, '   '), null);
  const geocoded = applyManualPoint({ ...emptyStop(), address: 'Chiremba Crescent' }, point);
  assert.equal(gpsLabelCorrection(geocoded, 'Hurungwe Crescent'), null);
  const corrected = replaceBookingStop(emptyBookingDraft(), 'pickup', { ...detected, contactName: 'Tariro Moyo', contactPhone: '771234567', ...street });
  const dropoff = replaceBookingStop(corrected, 'dropoff', {
    ...detected,
    address: '4 Jason Moyo',
    contactName: 'Linda Moyo',
    contactPhone: '772222222',
  });
  let searches = 0;
  const kept = await resolveTypedAddress({
    stop: dropoff.pickup,
    addressNow: () => dropoff.pickup.address,
    search: async () => { searches += 1; return []; },
    resolve: async () => { throw new Error('should not resolve'); },
    geocode: async () => { throw new Error('should not geocode'); },
  });
  assert.equal(searches, 0);
  assert.equal(kept.status, 'ready');
  const prepared = prepareBooking(dropoff);
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  const body = v2CreateBody(prepared.booking, '4.50');
  assert.equal(body.pickup.latitude, Number(point.latitude));
  assert.equal(body.pickup.longitude, Number(point.longitude));
  assert.equal(body.pickup.address, 'Hurungwe Crescent');
  assert.equal(body.dropoff.latitude, Number(point.latitude));
  const chosen = replaceBookingStop(dropoff, 'pickup', {
    address: 'Borrowdale Road',
    latitude: '-17.7600000',
    longitude: '31.0900000',
    coordinateSource: 'GOOGLE_PLACES',
    placeId: 'ChIJborrowdale',
    precision: 'exact',
  });
  assert.equal(chosen.pickup.latitude, '-17.7600000');
  assert.notEqual(chosen.pickup.coordinateSource, 'DEVICE_GEOCODER');
  const saved = stopFromSavedAddress(chosen.pickup, {
    id: 'home', label: 'HOME', customLabel: null, address: 'Saved road', latitude: '-17.7000000', longitude: '31.1000000',
    placeId: null, coordinateSource: 'DEVICE_GEOCODER', contactName: 'Tariro Moyo', contactPhone: '+263771234567', isDefaultPickup: false,
  });
  assert.equal(saved.latitude, '-17.7000000');
  assert.equal(saved.coordinateSource, 'DEVICE_GEOCODER');
  const reused = bookingSaveBody({
    address: saved.address, latitude: Number(saved.latitude), longitude: Number(saved.longitude),
    contactName: saved.contactName, contactPhone: saved.contactPhone, placeId: saved.placeId, coordinateSource: 'DEVICE_GEOCODER',
  }, { label: 'HOME', customLabel: null });
  assert.equal(reused.latitude, '-17.7000000');
  assert.equal(automaticGpsMayApply({ addressEdited: true, pickup: chosen.pickup }), false);
  assert.equal(chooseCustomerAccuracy(80, null), 80);
  assert.equal(chooseCustomerAccuracy(80, 40), 40);
  assert.equal(chooseCustomerAccuracy(40, 90), 40);
});
