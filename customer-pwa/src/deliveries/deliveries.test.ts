import assert from 'node:assert/strict';
import test from 'node:test';
import { moneyLabel as bookingMoneyLabel } from '../booking/quote.ts';
import { showsCustomerStopHints, visibleStopHint } from './stopHint.ts';
import {
  ACTIVE_LIST_STATUSES,
  HISTORY_FILTERS,
  HISTORY_LIST_STATUSES,
  historyStatuses,
  customerDeliveryListPath,
  currencyMark,
  deliveryCanSearchAgain,
  deliveryCardAddress,
  deliveryCardStatusLabel,
  deliveryContentKind,
  deliveryDistanceLabel,
  deliveryGroup,
  cancelledDeliveryCopy,
  deliveryOutcomeSupport,
  deliveryOutcomeTitle,
  deliveryWhenLabel,
  moneyLabel,
  paymentBadge,
  readCustomerDeliveryPage,
  shortDeliveryReference,
  sortDeliveries,
  type CustomerDelivery,
} from './rules.ts';

function delivery(overrides: Partial<CustomerDelivery> = {}): CustomerDelivery {
  return {
    id: 'delivery-1',
    status: 'SEARCHING',
    createdAt: '2026-11-13T08:00:00.000Z',
    pickupAddress: '12 Samora Machel Avenue, Harare, Zimbabwe',
    dropoffAddress: '4 Jason Moyo Street, Harare, Zimbabwe',
    serviceClass: null,
    deliverBy: null,
    currency: 'USD',
    suggestedPrice: '3.00',
    offeredPrice: '4.50',
    distanceMeters: 1200,
    parcelDescription: 'Parcel',
    openBidCount: 0,
    ...overrides,
  };
}

test('active and history use the native status groups', () => {
  assert.equal(deliveryGroup('SEARCHING'), 'active');
  assert.equal(deliveryGroup('DELIVERED'), 'history');
  assert.equal(deliveryGroup('CANCELLED'), 'history');
  assert.ok(ACTIVE_LIST_STATUSES.includes('NO_RIDER_FOUND'));
  assert.equal(ACTIVE_LIST_STATUSES.includes('DELIVERED'), false);
});

test('customer stop hints stay visible for active and retryable deliveries, not finished deliveries', () => {
  for (const status of ACTIVE_LIST_STATUSES) assert.equal(showsCustomerStopHints(status), true, status);
  for (const status of HISTORY_LIST_STATUSES) assert.equal(showsCustomerStopHints(status), false, status);
  assert.equal(showsCustomerStopHints('NO_RIDER_FOUND'), true);
  assert.equal(visibleStopHint('  '), null);
  assert.equal(visibleStopHint('OPPOSITE OK'), 'Opposite OK');
});

test('card status, search again, content, and address follow the native rules', () => {
  assert.equal(deliveryCardStatusLabel(delivery({ status: 'CREATED', serviceClass: 'FLEXIBLE' })), 'Waiting for offers');
  assert.equal(deliveryCardStatusLabel(delivery({ status: 'CREATED', serviceClass: 'EXPRESS', openBidCount: 2 })), '2 offers received');
  assert.equal(deliveryCardStatusLabel(delivery({ status: 'COLLECTED' })), 'In transit');
  assert.equal(deliveryCanSearchAgain(delivery({ status: 'NO_RIDER_FOUND', serviceClass: 'EXPRESS', deliverBy: null })), true);
  assert.equal(deliveryCanSearchAgain(delivery({ status: 'NO_RIDER_FOUND', serviceClass: null })), false);
  assert.equal(deliveryContentKind('documents'), 'document');
  assert.equal(deliveryContentKind('food'), 'food');
  for (const suffix of ['Zimbabwe', 'Netherlands', 'The Netherlands', 'Nederland']) {
    assert.equal(deliveryCardAddress('66A Mungongoma Road, Mufakose, ' + suffix), '66A Mungongoma Rd, Mufakose');
  }
  assert.equal(deliveryCardAddress('12 Samora Machel Avenue, Harare, Zimbabwe'), '12 Samora Machel Ave');
  assert.equal(shortDeliveryReference('delivery-1'), '#VERY1');
  assert.equal(deliveryOutcomeTitle('PICKED_UP'), 'In transit');
  assert.equal(deliveryOutcomeTitle('CANCELLED'), 'Cancelled');
  assert.match(deliveryOutcomeSupport('NO_RIDER_FOUND'), /No rider was available/);
  assert.equal(deliveryDistanceLabel(850), '850 m');
  assert.equal(deliveryDistanceLabel(1200), '1.2 km');
  assert.equal(moneyLabel('USD', '4.50'), '$4.50');
  assert.equal(moneyLabel('USD', '20.00'), '$20');
  assert.equal(moneyLabel('USD', '20.05'), '$20.05');
  assert.equal(moneyLabel('ZWG', '21.00'), 'ZiG21');
  assert.equal(moneyLabel('ZWG', '4.50'), 'ZiG4.50');
  assert.equal(paymentBadge('CASH'), 'Cash');
  assert.equal(paymentBadge('ECOCASH'), 'EcoCash');
  assert.equal(paymentBadge(null), null);
  assert.equal(paymentBadge('ZIPIT'), null);
  assert.equal(paymentBadge(''), null);
  const when = deliveryWhenLabel('2026-11-13T08:05:00.000Z');
  assert.match(when, /13 Nov 2026 • \d{2}:\d{2}/);
});

test('formats booking and delivery amounts without changing their precision or sign', () => {
  assert.equal(currencyMark('USD'), '$');
  assert.equal(currencyMark('ZWG'), 'ZiG');
  assert.equal(moneyLabel('USD', '0.00'), '$0');
  assert.equal(moneyLabel('ZWG', '0'), 'ZiG0');
  assert.equal(moneyLabel('USD', '10.5'), '$10.50');
  assert.equal(moneyLabel('USD', '-10.50'), '−$10.50');
  assert.equal(moneyLabel('ZWG', '+100.50'), '+ZiG100.50');
  assert.equal(moneyLabel('ZWG', '-100.00'), '−ZiG100');
  assert.equal(moneyLabel('ZWG', '12345678901234567890.123'), 'ZiG12345678901234567890.123');
  assert.equal(bookingMoneyLabel('10.00'), '$10');
  assert.equal(bookingMoneyLabel('100.50', 'ZWG'), 'ZiG100.50');
});

test('cancelled deliveries name the actor and only rebook before pickup', () => {
  const rider = cancelledDeliveryCopy({ actor: 'RIDER', reason: 'BREAKDOWN', afterPickup: false });
  assert.equal(rider.title, 'Rider cancelled');
  assert.equal(rider.support, 'The rider cancelled. Create a new request to find another rider.');
  assert.equal(rider.bookAgain, true);
  assert.equal(rider.contactSupport, false);
  const collected = cancelledDeliveryCopy({ actor: 'RIDER', reason: 'BREAKDOWN', afterPickup: true });
  assert.match(collected.support, /after collecting the parcel/);
  assert.match(collected.support, /Contact support/);
  assert.equal(collected.bookAgain, false);
  assert.equal(collected.contactSupport, true);
  const customer = cancelledDeliveryCopy({ actor: 'CUSTOMER', reason: null, afterPickup: false });
  assert.equal(customer.title, 'Cancelled');
  assert.equal(customer.support, 'This delivery was cancelled.');
  assert.equal(customer.bookAgain, false);
  assert.equal(deliveryGroup('CANCELLED'), 'history');
});

test('deliveries sort by newest date and read the list payload', () => {
  const older = delivery({ id: 'a', createdAt: '2026-11-12T08:00:00.000Z' });
  const newer = delivery({ id: 'b', createdAt: '2026-11-13T08:00:00.000Z' });
  assert.deepEqual(sortDeliveries([older, newer], 'newest').map((item) => item.id), ['b', 'a']);
  const page = readCustomerDeliveryPage({
    data: [{
      id: 'delivery-1',
      reference: 'R-1',
      status: 'SEARCHING',
      createdAt: '2026-11-13T08:00:00.000Z',
      pickup: { address: 'Pickup' },
      dropoff: { address: 'Dropoff' },
      currency: 'USD',
      suggestedPrice: '3.00',
      offeredPrice: null,
      distanceMeters: 10,
      parcel: { description: 'Food' },
      openBidCount: 0,
    }],
    pagination: { page: 1, totalPages: 2 },
  });
  assert.equal(page.deliveries[0]?.parcelDescription, 'Food');
  assert.equal(page.totalPages, 2);
  assert.throws(() => readCustomerDeliveryPage({ data: [], pagination: { page: 1 } }), /unavailable/);
});


test('history filters request only the selected final states across pages', () => {
  assert.deepEqual(HISTORY_FILTERS.map((item) => item.menu), ['All', 'Delivered', 'Cancelled', 'Failed']);
  assert.deepEqual(historyStatuses('all'), HISTORY_LIST_STATUSES);
  for (const filter of HISTORY_FILTERS) {
    const statuses = historyStatuses(filter.id);
    for (const page of [1, 2]) {
      const url = new URL(customerDeliveryListPath(page, statuses), 'https://example.test');
      assert.deepEqual(url.searchParams.getAll('status'), filter.id === 'all' ? [...HISTORY_LIST_STATUSES] : [filter.id]);
      assert.equal(url.searchParams.get('page'), String(page));
      assert.equal(url.searchParams.get('limit'), '20');
    }
  }
});
